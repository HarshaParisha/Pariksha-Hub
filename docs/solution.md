# ParikshaHub — Architecture & Engineering Solution

## 1. Architecture Diagram

```mermaid
flowchart LR
  Web["React + Vite Portal (5173)"] --> Adm["Admissions & Payments (4001)"]
  Web --> Alloc["Allocation & Cards (4002)"]
  Web --> Scor["Scans, Scoring & Publication (4003)"]
  Web --> Res["Results Reader - Read Only (4004)"]

  Adm --- AdmDB[("admissions_db")]
  Alloc --- AllocDB[("allocation_db")]
  Scor --- ScorDB[("scoring_db")]
  Res --- ResDB[("results_projection_db")]

  Adm -- "Outbox -> ApplicationEligible / PhotoUpdated" --> Broker["RabbitMQ / LocalBroker"]
  Broker --> Alloc
  Broker --> Scor
  Alloc -- "cards.generate / cards.reissue.urgent" --> Broker
  Broker --> CW["Cards Worker (4006)"]
  CW --> S3[("S3 / MinIO Object Store")]
  CW -- "Atomic Version Fence Commit" --> Alloc

  Scor -- "scans.intake / scoring.compute" --> Broker
  Broker --> SW["Scoring Worker (4007)"]
  SW --> S3
  SW -- "Score & Intake Commit" --> Scor
  Scor -- "RevisionPublished" --> Broker
  Broker -- "results.projection" --> Res
  Res --- Cache[("Redis / LocalCache")]

  Adm <-- "HMAC Webhooks & Refunds" --> Sim["Simulators (4005)"]
  Scor -- "SMS / WhatsApp & Dept HMAC" --> Sim
```

## 2. Service Boundaries & Broker Choices

- **Strict Database Ownership**: Each service (`admissions-payments`, `allocation-cards`, `scans-scoring`, `results-reader`) connects exclusively to its own PostgreSQL database (`admissions_db`, `allocation_db`, `scoring_db`, `results_projection_db`) with separate credentials in `docker/init-db.sql` and separate PGlite instances in standalone local mode (`INFRA_MODE=local`). No service queries another service's tables.
- **Shared Packages Discipline**: Shared packages (`@pariksha/contracts`, `@pariksha/clock`, `@pariksha/tracing`, `@pariksha/infra`) hold only schemas/auth/errors, the controllable test clock, PII-redacting tracing, and DB/broker/outbox/inbox adapters — domain allocation and scoring logic live strictly inside their owning services and workers.
- **Transactional Outbox + Inbox**: Business mutations and `outbox_events` rows commit in the same database transaction. An outbox relay publishes to the broker and records confirmation. Consumers insert into `inbox_events` inside their transaction before acknowledging, enforcing `aggregate_versions` monotonicity and recording stale events in `stale_or_conflicting_events`.
- **Separate Queues & Urgent Isolation**: `cards.reissue.urgent` (photo updates, centre cancellations) runs a separate consumer (`prefetch=4`) from bulk `cards.generate` (`prefetch=2`). `scans.intake` (`prefetch=2`) is decoupled from `scoring.compute` (`prefetch=2`).
- **Runtime Independence of Results Serving**: `results-reader` serves exclusively from `results_projection_db` + cache keyed by `(revisionNumber, candidateId)`. Stopping `scans-scoring` and `scoring-worker` leaves live result lookups and public selection checks completely operational (Scenario 12).

## 3. Derived Rules, Demo Assumptions & Conflict Decisions

1. **Seat Allocation Policy (`services/allocation-cards/src/allocator.ts`)**:
   - *Demo assumption*: Candidates requiring accommodation (`needsGroundFloor` or `needsScribe`) are placed in Pass 1 ordered by `(submittedAt, candidateId)`, trying preference ranks `1 -> 2 -> 3` and breaking district ties deterministically by `(shiftId, centreId, seatId)`.
   - *Accessible pool protection*: General candidates (Pass 2) never consume seats marked `is_accessible_pool = true`, preventing early general applicants from exhausting ground-floor or scribe inventory needed by later accessible applicants.
   - *Unassignable candidates*: Placed in `allocation_exceptions` with an explicit reason (`INSUFFICIENT_ACCESSIBLE_CAPACITY` or `INSUFFICIENT_DISTRICT_CAPACITY`) and never marked allocated.
2. **Scoring & Normalisation (`services/scans-scoring/src/scoring-math.ts`)**:
   - 150 questions per shift in integer quarter-mark units: correct `+4`, wrong `-1`, blank `0`, dropped `+4` for all candidates (not counted as wrong). Multiple-choice keys accept any listed option.
   - *Double-marked individual sheets (`MULTI`)*: Treated as invalid response (`-1` unit, increments `wrongCount`), distinct from multiple valid choices in the answer key.
   - *Normalisation*: Calculated over all accepted & present sheets across shifts using **population standard deviation** (`N` denominator). Zero-variance shift fallback returns `overallMean`. Published values round to 2 decimal places (`round2`).
   - *Ranking tie-breaker*: `normalisedMarks DESC`, `wrongCount ASC`, `dateOfBirth ASC`, and final deterministic tie-breaker `candidateId ASC`.
3. **Synthetic Post Selection (`services/scans-scoring/src/index.ts`)**:
   - *Demo assumption*: Synthetic vacancies across 4 fictional departments (`DEPT-REV`, `DEPT-PWD`, `DEPT-EDU`, `DEPT-HLT`) are assigned sequentially by overall published merit rank within each revision, tagged with opaque `selectionToken` references.
4. **Payment & Refund Rules**:
   - One durable `purpose_ref` (`FEE:<examId>:<candidateId>` or `OBJ:<examId>:<candidateId>:<paperId>:Q<n>`) and server-derived `idempotency_key`. Unresolved (`PENDING` / `UNDER_REVIEW`) and `CAPTURED` purposes block new debit attempts (`409`). Contradictory gateway callback vs status query evidence places the purpose `UNDER_REVIEW` without authorising a second charge.
   - Verified full fee waivers (`fee_waivers`) are mutually exclusive with payment and never call the gateway.
5. **Fictional Exam Calendar, Eligibility Rules & Reproducible Local Clock (`packages/contracts/src/constants.ts`)**:
   - Because the assessment brief specifies the ₹500 fee, waiver existence, 30 districts, and 3-shift written OMR paper format without giving exam registration dates or age/waiver categories, `EXAM_SCHEDULE` defines one shared configuration: registration `05 Jan 2027 10:00 IST` to `25 Jan 2027 23:59 IST`, fee deadline `27 Jan 2027 23:59 IST`, written shifts `13–14 Feb 2027`, minimum age `18` as of `2027-01-01`, and approved waiver eligibility for SC/ST/PwBD/EWS applicants (fictional demo rules).
   - `DEFAULT_DEMO_CLOCK_ISO = '2027-01-12T10:30:00+05:30'` keeps local and Compose evaluations inside the open registration window regardless of calendar review date while ticking forward in real time so server-stored review deadlines work accurately and reviewers can inject `Before opening` / `After closing` window checks.
   - Upheld objection refunds (`₹100`) use a separate `refund_idempotency_key` tied to the original capture + objection and enforce `SUM(refunds) <= capturedAmount`.
5. **Dual Local/Compose Runtime**:
   - Docker is not installed on the local development host used for verification (`INFRA_MODE=local` runs real multi-process Node services + `@electric-sql/pglite` PostgreSQL + `local-infra` broker/cache/S3). Full `docker-compose.yml` + `docker/init-db.sql` for Postgres 16, Redis 7, RabbitMQ 3, and MinIO are included for Compose environments.

## 4. Scenario Verification Matrix

All 19 scenarios run against the live multi-process cluster via `pnpm scenario:all` (or individually via `pnpm scenario <id>`).

| ID | Tier | Scenario | Gate / Invariant Verified | Status |
|---:|---|---|---|---|
| 1 | Required | Timeout capture + duplicate callback (1h clock advance) + contradictory status | Gateway captures == ledger captures == 1; no second debit | PASS |
| 2 | Required | Repeatable capacity-safe allocation & accessibility protection | Replay digest match; 0 seat/cand collisions; overflow retained in exceptions | PASS |
| 3 | Strong | Centre cancellation with impact preview & targeted reissue | Unaffected cards unchanged; moved candidate gets urgent reissue; old QR `SUPERSEDED` | PASS |
| 4 | Required | `cards-worker` killed (`SIGKILL`) mid-batch & restarted | Full eligible cardinality (8/8) & 1 current valid PDF per candidate | PASS |
| 5 | Strong | Updated photo jumps urgent queue (`cards.reissue.urgent`) | New card reflects `photoVersion: 2`; old QR `SUPERSEDED` | PASS |
| 6 | Strong | Download admit card while issuance in flight | Returns `202 PREPARING` while queued, then valid `%PDF` once ready | PASS |
| 7 | Required | Interrupted scan upload resumes confirmed parts & deduplicates batch | Resumed from `ackedParts=[0]`; duplicate upload yields 1 logical sheet & 1 score | PASS |
| 8 | Strong | Unreadable sheet routed to review while valid sheets proceed | Publication blocked until review resolved with reason; original image preserved | PASS |
| 9 | Strong | Idempotent upheld ₹100 objection refund | Replayed refund returns original provider ref; 1 ledger refund entry | PASS |
| 10 | Required | Revised key (changed + dropped item), cross-shift rescore & normalisation | Independent math gate matches raw units, shift stats, norm marks, ranks & explanation | PASS |
| 11 | Best Add. | `scoring-worker` killed (`SIGKILL`) mid-rescoring (`6/24`) & recovered | Lease expiry re-queues remaining jobs; rescore run completes `24/24` | PASS |
| 12 | Best Add. | Serve released results while `scans-scoring` & `scoring-worker` stopped | `results-reader` serves Rev 1 consistently & enforces `403` scope isolation | PASS |
| 13 | Strong | SMS rate limit overflow, silent drop & WhatsApp fallback | Rate cap triggers WhatsApp fallback; silent drop recorded honestly | PASS |
| 14 | Strong | Corrected revision during department `503` outage + cursor recovery | Cursor recovery pulls missed HMAC-signed updates idempotently; scope enforced | PASS |
| 15 | Strong | Late attendance `ABSENT` holds sheet; stale attendance version ignored | Sheet held (`ATTENDANCE_ABSENT_HOLD`), gate blocked; stale v1 ignored | PASS |
| 16 | Strong | Corrupt scan payload isolated inside mixed batch | Corrupt sheet quarantined (`CORRUPT`) without halting valid sheet | PASS |
| 17 | Strong | Coexisting v1/v2 `ApplicationEligible` events & stale version rejection | Both schemas consumed; stale aggregate version logged in `stale_or_conflicting_events` | PASS |
| 18 | Strong | Deleted merit projection rebuilt from durable publication history | `results_projection_db` wiped and replayed with identical `meritDigest` | PASS |
| 19 | Required | Controlled-clock pre-release gate, staged correction & missing-key block | Drafts hidden from API/cache/depts before scheduled time; old Rev 1 preserved during Rev 2 hold; provisional key blocked at release time | PASS |

## 5. Known Limits

- **SMS Silent Loss**: As modelled in Scenario 13, if an upstream SMS provider returns HTTP `202` acknowledgement and silently drops a message downstream, delivery to the handset cannot be proven from provider ack alone. ParikshaHub records `provider_ack_id` honestly, mitigates capacity caps via simulated WhatsApp fallback, and treats the authenticated portal as the source of truth.
- **Simulated OMR & External Gateways**: Optical sheet recognition is simulated via embedded `SIMULATED_OMR_V1` payloads alongside binary sheet artifacts; payment, SMS/WhatsApp, and department receivers are local simulators.
- **Docker Compose vs Local Host**: This workstation lacks Docker Desktop, so all runtime tests executed in `INFRA_MODE=local` (separate OS processes, isolated PGlite Postgres databases, and `local-infra` broker/cache/S3). The `docker-compose.yml` stack was validated by configuration review and TypeScript compilation, not executed against a Docker daemon on this machine. Note the crash-durability distinction: in local mode, `PGlite` snapshots to disk every 15s (`SIGKILL` loses up to 15s of local DB writes), whereas PostgreSQL commits WAL per transaction; RabbitMQ durable retry confirmation (`<queue>.retry` confirmed before `ack`) is verified by unit tests (`tests/unit/security-and-retry.test.ts`), not against a live RabbitMQ daemon on this host.
- **Single-Host Throughput**: Measured local load test (`docs/evidence/load-test-report.md`: see latest measurements on a 12-core laptop) demonstrates local functional correctness rather than national 20-lakh/hour capacity.

## 6. Development Assistance Disclosure

AI coding assistance (Antigravity / Gemini) was used during implementation to scaffold the TypeScript monorepo services, Drizzle/SQL migrations, React portal, scenario runner, and documentation. Every unit test, generated-action property invariant test, 19-scenario fault-injection suite, load test, and production frontend build was executed directly against the running codebase, with independent mathematical verification checks in Scenario 10 and the invariant suite verifying correctness rather than trusting generated code uninspected.
