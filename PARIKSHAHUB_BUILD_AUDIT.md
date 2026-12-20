# ParikshaHub Technical Build Audit

**Repository Head Inspected:** `0516e091e3ac6bae37fcd7533e10538a9cf4d78e` (`0516e09` on `master`, clean working tree at audit start)  
**Audit Scope:** Static inspection of source, migrations, scripts, and web UI plus existing test/scenario/load-test outputs on disk (`docs/evidence/*`, `task-343.log`). No application files were modified or reset during this audit.

---

## 1. What Was Built & End-to-End Candidate Walkthrough

### Commit & Service Inventory

Inspected commit: `0516e091e3ac6bae37fcd7533e10538a9cf4d78e` (`test,docs: add invariant tests, 18-scenario fault runner, load test, evidence, and documentation`).

| Process / Package | Port | Owned Store | Responsibilities & Communication |
|---|---:|---|---|
| `services/admissions-payments` | `4001` | `admissions_db` (`migrations/0001_init.sql`, `0002_outbox.sql`) | Fixture auth, applications, 3 district preferences, accommodation flags, photo upload to S3, ₹500 fee purposes & ledger, HMAC webhook ingestion, waivers, ₹100 objections & refunds. Polls `outbox_events` every `200ms` (`OutboxRelay`) and publishes `admissions.application.eligible` / `admissions.photo.updated`. |
| `services/allocation-cards` | `4002` | `allocation_db` | Consumes `allocation.events` (`ApplicationEligible`, `PhotoUpdated`) via `inbox_events`; owns centres, shift seats, frozen snapshots, deterministic allocator, `active_allocations`, exceptions, `admit_cards`, scoped PDF downloads, and public QR verification. Emits `cards.generate`, `cards.reissue.urgent`, `allocation.seat.assigned`, `allocation.card.issued`. |
| `services/scans-scoring` | `4003` | `scoring_db` | Consumes `admissions.events` (`candidate_roster`); owns chunked `scan_batches` / `scan_batch_parts`, `logical_sheets`, `sheet_reviews`, `attendance_records`, `answer_keys`, `score_records`, `rescore_runs`, `scoring_jobs`, `result_revisions`, `publication_holds`, `notification_intents`, and `department_updates`. Emits `scans.intake`, `scoring.compute`, `scoring.revision.published`. |
| `services/results-reader` | `4004` | `results_projection_db` + Cache | Consumes `results.projection` (`RevisionPublished`); owns read-only `publication_pointer`, `published_revisions`, `candidate_results`. Serves status, candidate results/diffs, public selection tokens, and `/api/results/replay`. Runtime-independent of `scans-scoring` and `scoring-worker`. |
| `workers/cards-worker` | `4006` | Stateless (calls `allocation-cards` + S3) | Separate consumers on `cards.reissue.urgent` (`prefetch=4`) and `cards.generate` (`prefetch=2`). Renders A4 PDF (`pdf-lib`) + opaque QR PNG (`qrcode`), uploads to S3, commits via `POST /internal/cards/commit`. |
| `workers/scoring-worker` | `4007` | Stateless (calls `scans-scoring` + S3) | Separate consumers on `scans.intake` (`prefetch=2`) and `scoring.compute` (`prefetch=2`). Assembles/verifies SHA-256 scan bundles, scores 150 questions in quarter-mark integers, commits via `/internal/scans/batches/:id/intake-result` and `/internal/scoring/commit`. |
| `services/simulators` | `4005` | In-memory ledgers | Simulated payment gateway (captures, refunds, timeouts, duplicate/contradictory callbacks), synthetic OMR bundle generator (`SIMULATED_OMR_V1`), rate-limited SMS + WhatsApp fallback, and HMAC-verifying department webhook receiver. |
| `services/local-infra` | `4090` | `.local-data/s3`, `broker-state.json`, in-memory cache/clock | Local mode (`INFRA_MODE=local`) HTTP broker with 2.5s consumer leases, S3-compatible file store, TTL cache, and controlled test clock (`/internal/clock*`). Replaced by Postgres 16, Redis 7, RabbitMQ 3, and MinIO in `docker-compose.yml`. |
| `apps/web` | `5173` | Browser state | React 19 + Vite portal proxying `/api/*` prefixes to `4001–4004` (`apps/web/vite.config.ts`). |

Shared packages (`packages/contracts`, `packages/clock`, `packages/tracing`, `packages/infra`) contain schemas, auth, clock, PII-redacting telemetry, and DB/broker/outbox/inbox adapters (`docs/solution.md`, `packages/infra/src/`).

### Demo Candidate Walkthrough (`CAND-1001` — Aarav Kulkarni)

`CAND-1001` is created by `scripts/seed-fixtures.ts` (`lines 102–311`) during `pnpm start` (or manually via UI/API). Tracing each step:

1. **Application & Photo (`CANDIDATE` / `SYSTEM`)**
   - **UI Role**: Candidate `cand-user-01` (`CAND-1001`) views/edits preferences in `CandidatePortal` (`apps/web/src/App.tsx:314–763`).
   - **API & Code Path**: `POST /api/applications` -> `services/admissions-payments/src/index.ts:251–329` inserts into `applications` (`status='DRAFT'`, `version=1`). `POST /api/applications/CAND-1001/photo` (`lines 400–486`) writes `photos/CAND-1001/v1.bin` to `ObjectStoreClient` and sets `photo_version=1, version=2`.
2. **Fee Payment (`₹500`)**
   - **UI Role**: Candidate clicks `Pay ₹500 Exam Fee` (`App.tsx:524`, disabled unless `photo_version >= 1`).
   - **API & Code Path**: `POST /api/applications/CAND-1001/pay` (`services/admissions-payments/src/index.ts:588–764`) creates purpose `FEE:SSRB-CET-2026:CAND-1001` with deterministic `idempotency_key`, calls `POST http://127.0.0.1:4005/gateway/payments` (`services/simulators/src/index.ts:190–277`), which captures `50000` paise and fires signed `POST /api/payments/webhook` (`admissions-payments/src/index.ts:766–849`). `applyPaymentCaptureTx` (`lines 124–223`) inserts `CAPTURE` in `payment_ledger` (guarded by `uniq_capture_per_purpose`), updates `applications.status='ELIGIBLE'` (`version=3`), and writes `ApplicationEligible` (v2) to `outbox_events` (`routing_key='admissions.application.eligible'`).
   - **Event & Queues**: `OutboxRelay` publishes to topic exchange / local broker -> bound to `allocation.events` and `admissions.events` (`packages/contracts/src/constants.ts:129–139`). `allocation-cards` (`services/allocation-cards/src/index.ts:197–256`) upserts `eligible_candidates`; `scans-scoring` (`services/scans-scoring/src/index.ts:54–73`) upserts `candidate_roster`.
3. **Seat Allocation (`CONTROLLER`)**
   - **UI Role**: `staff-controller` -> `Allocation & Cards` tab -> `1. Freeze Input Snapshot` -> `2. Run Deterministic Allocation` (`App.tsx:959–972`).
   - **API & Code Path**: `POST /api/allocation/freeze-snapshot` (`allocation-cards/src/index.ts:363–408`) snapshots candidates/seats into `allocation_snapshots`. `POST /api/allocation/run` (`lines 410–517`) runs `computeDeterministicAllocation` (`services/allocation-cards/src/allocator.ts:54–163`): Pass 1 places accessible candidates; Pass 2 places general candidate `CAND-1001` (`submittedAt: 2026-11-01T09:00:00+05:30`, `pref1='Saptagiri Urban'`) into the first non-accessible seat in `CENTRE-SGU-01`, `SHIFT-1`, `FLOOR 1` (`active_allocations`) and writes `SeatAssigned` (`allocation.seat.assigned`) to `outbox_events`.
4. **Admit Card Issuance (`CONTROLLER` -> `cards-worker` -> `CANDIDATE`)**
   - **UI Role**: `staff-controller` clicks `3. Authorise Card Issue` (`App.tsx:973–981`); candidate clicks `Download Admit Card PDF` (`App.tsx:502–510`).
   - **API, Event & Queue**: `POST /api/allocation/cards/authorise` (`allocation-cards/src/index.ts:747–785`) inserts `CARD-CAND-1001-V1` (`QUEUED`, opaque `qr_token: QR-...`) in `admit_cards` and enqueues `CardGenerationRequested` on queue `cards.generate`. `workers/cards-worker/src/index.ts:90–145` renders PDF + QR, uploads `cards/CAND-1001/a1_p1_i1.pdf`, and posts `POST /internal/cards/commit` (`allocation-cards/src/index.ts:788–863`), which atomically checks `assignment_version` and `photo_version` and sets `status='ISSUED', is_current=true` plus outbox `AdmitCardIssued`.
5. **Scan Batch Upload & Scoring (`SCAN_HUB` -> `scoring-worker`)**
   - **Code Path (CLI/API seeded; no UI upload form)**: `seed-fixtures.ts:186–257` generates a simulated OMR sheet (`CAND-1001` has Q5=`B`, Q12=`A`, Q18=`MULTI`, and every 7th question blank) and uploads `BATCH-DEMO-01` in 2 parts (`POST /api/scans/batches`, `PUT .../parts/0..1`, `POST .../commit` at `scans-scoring/src/index.ts:216–420`). `ScanBatchCommitRequested` enters queue `scans.intake` -> `scoring-worker` (`workers/scoring-worker/src/index.ts:75–160`) verifies assembled SHA-256 and posts `/internal/scans/batches/BATCH-DEMO-01/intake-result` (`scans-scoring/src/index.ts:446–660`), creating `SHEET-CAND-1001-SHIFT-1` and enqueuing `SheetAccepted` on `scoring.compute`. `scoring-worker` (`lines 162–217`) scores 150 questions against `PAPER-S1` key v1 and commits to `POST /internal/scoring/commit` (`scans-scoring/src/index.ts:969–1046`).
6. **Publication, Revision 2 Correction & Final Result (`PUBLISHER` -> `results-reader` -> `CANDIDATE`)**
   - **UI Role**: `staff-publisher` on `Keys, Release & Depts` tab (`App.tsx:1079–1139`); `CAND-1001` views result & `"Why did my marks change?"` (`App.tsx:614–683`).
   - **API, Event & Queue**: `POST /api/publication/release` (`scans-scoring/src/index.ts:1071–1350`) runs `computeReleaseGate` (`lines 93–185`), calls `computeNormalisedMerit` (`scoring-math.ts:119–185`), writes `result_revisions`, and emits `RevisionPublished` on `results.projection`. `results-reader` (`services/results-reader/src/index.ts:127–139`) updates `published_revisions`, `candidate_results`, and `publication_pointer`, and clears cache `res:*`. Next, `seed-fixtures.ts:281–305` posts `PAPER-S1` key v2 (Q5→`B`, Q12→`dropped`), triggering `RescoreRequested` on `scoring.compute`, then publishes Revision 2. `CAND-1001` fetches `GET /api/results/candidate/CAND-1001` (`results-reader/src/index.ts:191–291`) to see updated marks and explanation.

---

## 2. What Works in the Browser (Role-by-Role Matrix)

Demo fixtures seed 10 candidates (`CAND-1001`..`CAND-1010`; note `seed-fixtures.ts:100` comment says "12", array has 10) and 3 centres.

| Role / Fixture User | Working Clickable Actions in Browser | Fixture / Simulated / Partially Wired / CLI-Only |
|---|---|---|
| **Candidate (Paid + Changed Score)**: `cand-user-01` (`CAND-1001`, Aarav Kulkarni) | Save 3 distinct district preferences (`Save District Preferences`); upload new photo version (`Upload New Photo Version`, triggers urgent reissue); view receipt, seat, QR ref, and download admit card PDF; view Revision 2 score, rank, post allocation, and *"Why did my marks change?"* panel (`Q5, Q12`); submit ₹100 objection (`Submit Objection & Pay ₹100`). | **Fixture data**: application, seat, Rev 1→Rev 2 score. **Simulated**: photo upload creates a deterministic SVG (`makeDefaultPhotoBytes` if no file base64 sent); ₹100 objection gateway payment. |
| **Candidate (Unpaid)**: `cand-user-02` (`CAND-1002`, Meera Deshmukh) | Shows `Payment State: UNPAID`, `Exam Centre: Not allotted yet`; can edit preferences, upload new photo, and click `Pay ₹500 Exam Fee` (calls simulator, immediately captures `₹500` and sets `ELIGIBLE`). | **Note**: Starts `UNPAID`, **not** `PENDING`. Browser UI cannot trigger a payment gateway timeout — `PENDING` / `"We are checking your payment. Please do not pay again."` + `Check Payment Status` button only appear if `timeoutOnConfirm` is enabled via `POST /internal/faults/gateway` on port `4005`. |
| **Candidate (Accessibility + Waiver)**: `cand-user-03` (`CAND-1003`, Karthik Rao) | Shows `Ground floor required · Scribe approved`, `Verified Full Fee Waiver Applied` (`WAIVED`), ground-floor scribe seat (`GF-SCR-*`), PDF download, and Rev 2 result. | `CAND-1007` (Vikram Menon) also has `needsGroundFloor: true` (no login account in `DEMO_ACCOUNTS`, visible in Staff list). |
| **Controller**: `staff-controller` (Kalyani Nair) | View applicant ledger (`Applicants & Money` tab); view allocation counts, centres, cards stats; click `1. Freeze Input Snapshot`, `2. Run Deterministic Allocation`, `3. Authorise Card Issue`, `Cancel & Reissue` on any active centre with mandatory reason (`Allocation & Cards` tab); view batches/reviews (`Scans & Review`). | **Partially wired / CLI-only**: Cannot create centres, grant fee waivers, preview dry-run allocation, or preview centre cancellation impact (`preview-cancel` endpoint exists, unused in UI). `Helpdesk & Trace` tab trace lookup is **broken** in UI (see Risk #3). |
| **Scan Hub**: `staff-scanhub-1` (`HUB-01`) | Opens `Scans & Review` tab; views `HUB-01` scan batches and quarantine/review table. | **CLI/API-only**: Cannot upload scan batches or parts or resume interrupted uploads from the browser. |
| **Reviewer**: `staff-reviewer` (Raghavendra Iyer) | Opens `Scans & Review` tab; sees pending review count and clicks `Resolve & Accept` on `PENDING` items. | **Partially wired**: Hardcodes `decision: 'ACCEPT'` and static reason `'Manually verified visual bubbles manually'` (`App.tsx:1058–1063`); cannot reject, edit OMR answers, or inspect original image bytes in UI. |
| **Subject Expert**: `staff-expert` (Prof. Sunita Menon) | Opens `Keys, Release & Depts` tab; views publication gate and published revisions. | **CLI/API-only**: Browser has no UI to view/publish 150-question answer keys (`POST /api/keys`), view objections, adjudicate (`UPHELD`/`REJECTED`), or trigger ₹100 refunds. |
| **Publisher**: `staff-publisher` (Vikramaditya Sen) | Inspects `Publication Completeness Gate` (accepted count + hold reasons), edits `Public Revision Reason`, clicks `Publish Revision` and `Send Result Notifications`. | **Partially wired**: Cannot specify future `scheduledReleaseAt` in UI, cannot trigger `POST /api/departments/retry-delivery` or `POST /api/results/replay`, and sees no notification delivery breakdown in UI. |
| **Helpdesk**: `staff-helpdesk` (Ananya Verma) | Opens `Helpdesk & Trace` tab; enters a Candidate ID (default `CAND-1001`) and clicks `Lookup` to view JSON application summary, card status, and result explanation. | **Broken feature**: `Correlation ID Trace` (`lookupTrace` at `App.tsx:851–859`) calls `/api/applications/../trace/...` which normalizes to `/api/trace/:id`, a path missing from `apps/web/vite.config.ts` proxy, so it hits Vite's HTML fallback. |
| **Department**: `dept-rev-officer` (`DEPT-REV`) | Opens `Keys, Release & Depts` tab; sees `Department Cursor Feed (DEPT-REV)` list (`Seq #`, `Rev`, `eventId`). | **Partially wired**: Cannot pull with custom cursor, trigger simulator recovery, or inspect selection payloads in UI. |
| **Public Verifier** (no login) | Click `Public Verifier` in top bar; paste `QR-...` token (`Verify Admit Card`) or `SEL-...` token (`Verify Selection`); displays `CURRENT`, `SUPERSEDED`, or `UNKNOWN` without PII. | Real server check against `allocation-cards` (`4002`) and `results-reader` (`4004`). |

---

## 3. What "18/18 Passed" Proves

### Executed Suites on Commit `0516e09`

All checks below ran after the final edit (recorded in `task-343.log`, `docs/evidence/*.json`, and commit `0516e09`), in **`INFRA_MODE=local` only**:
- `pnpm -r typecheck` — 14 workspace projects: **PASS**
- `pnpm test` (`vitest run`) — 3 files, 10 tests (`allocator.test.ts` [3], `scoring.test.ts` [2], `generated-actions.test.ts` [5 seeds: `101, 2026, 7777, 90421, 55123`]): **PASS** (`2.49s`)
- `pnpm --filter @pariksha/web build` — `tsc && vite build`: **PASS** (`2.36s`)
- `pnpm scenario:all` — **18/18 scenarios PASSED** (`task-343.log:59–82`)
- `pnpm evidence` — ran Scenarios `4, 10, 11` + load test (`docs/evidence/*`)

### Full 18-Scenario Matrix (Commit `0516e09`, `INFRA_MODE=local`)

Every scenario runs via `pnpm scenario <id>` (or `pnpm scenario:all` for all 18) against real spawned OS processes (`local-infra`, 4 services, 2 workers, simulators) with an isolated `.local-data/scenario-run` directory.

| ID | Trigger & Fault Injected | Core Assertion Verified | Command | Duration (`task-343.log`) | Evidence Path |
|---:|---|---|---|---|---|
| 1 | `timeoutOnConfirm=true` on `CAND-S1-A` pay; duplicate callback after 1h clock advance; `contradictoryStatus=true` on `CAND-S1-C` | `202 PENDING`; 2nd pay `409`; `gwCaptures === ledgerCaptures === 1`; contradictory `CAND-S1-C` blocks 2nd debit (`409`) | `pnpm scenario 1` | `1166ms` | `scripts/scenario-runner.ts:193–300` |
| 2 | `CAND-S2-GEN` (earlier `08:00`) vs `CAND-S2-ACC1` (`09:00`, GF+Scribe) vs `CAND-S2-ACC2` (`10:00`, overflow) on 1-acc/1-gen tiny centre | `dryRun` digest === activated digest; `assigned=2, exc=1`; `ACC1` on floor 0 w/ scribe; `ACC2` in `INSUFFICIENT_ACCESSIBLE_CAPACITY` | `pnpm scenario 2` | `1196ms` | `scripts/scenario-runner.ts:302–347` |
| 3 | Cancel `C-SGU-1` after issuing cards for `CAND-S3-A` & `CAND-S3-B` | Preview shows `affected=1, replaceable=1`; `B` keeps `issuanceVersion=1`; `A` gets `v2`; `A` old QR returns `SUPERSEDED` (`valid: false`) | `pnpm scenario 3` | `2194ms` | `scripts/scenario-runner.ts:349–395` |
| 4 | Authorise 8 cards; wait until `ISSUED >= 1`; `taskkill` `cards-worker`; restart `cards-worker` | `midIssued=3, QUEUED=5` at kill (`docs/evidence`); restarted worker completes `issuedCount=8`, `unique=8` | `pnpm scenario 4` | `12103ms` (`9841ms` in evidence run) | `docs/evidence/scenario-4-transcript.json` |
| 5 | Upload photo v2 for allocated `CAND-S5-1` | Triggers `cards.reissue.urgent`; new card `photoVersion=2`; old QR `SUPERSEDED` | `pnpm scenario 5` | `1979ms` | `scripts/scenario-runner.ts:435–460` |
| 6 | Kill `cards-worker`, authorise card, request download, restart `cards-worker` | Download while queued returns `202`; after restart returns `200` with `%PDF` header | `pnpm scenario 6` | `9192ms` | `scripts/scenario-runner.ts:462–490` |
| 7 | Upload part 0 only of `BATCH-S7-1`, query status, upload part 1, then send duplicate sheet in `BATCH-S7-DUP` from `HUB-02` | `ackedParts=[0]` & `ackedBytes=part0.length`; final `logical_sheets.length === 1` and gate `acceptedSheetCount === 1` | `pnpm scenario 7` | `935ms` | `scripts/scenario-runner.ts:492–563` |
| 8 | Upload batch with valid sheet + `unreadable: true` sheet; check gate; resolve via `REVIEWER` | Gate holds (`"need review"`) while valid sheet is accepted; resolving unblocks gate | `pnpm scenario 8` | `933ms` | `scripts/scenario-runner.ts:565–621` |
| 9 | Submit ₹100 objection, `EXPERT` upholds, call `POST .../refund` twice | Same `refundProviderRef`, `idempotentReplay: true`, 1 `REFUND` (`10000` paise) in ledger | `pnpm scenario 9` | `424ms` | `scripts/scenario-runner.ts:623–655` |
| 10 | 6 candidates across 3 shifts; publish Rev 1; revise `PAPER-S1` (Q5→B, Q12 dropped); publish Rev 2 | Independent math matches all 6 `rawUnits` & `normalisedMarks`; `CAND-S10-1` shows Q5, Q12 & diff | `pnpm scenario 10` | `2036ms` (`2198ms` in evidence run) | `docs/evidence/candidate-score-comparison.json` |
| 11 | 24 sheets on `PAPER-S1`; revise key; wait `completed_jobs >= 1`; kill `scoring-worker`; restart | `midCompleted=6/24` (`RUNNING`) at kill; restarted worker finishes `24/24` (`COMPLETED`) | `pnpm scenario 11` | `9160ms` (`8204ms` in evidence run) | `docs/evidence/scenario-4-transcript.json` |
| 12 | Publish Rev 1; kill `scoring-worker` and `scans-scoring`; query `results-reader`; restart scoring | `CANDIDATE` gets `200` (`revisionNumber=1`); wrong candidate gets `403` while scoring is stopped | `pnpm scenario 12` | `12697ms` | `scripts/scenario-runner.ts:791–836` |
| 13 | Set `smsRateLimitPerSec=2, smsSilentDropEveryN=2`; dispatch 6 results | `whatsappFallback > 0`, `smsRateLimited > 0`, `smsSilentlyDropped > 0` recorded in ledger | `pnpm scenario 13` | `1639ms` | `scripts/scenario-runner.ts:838–877` |
| 14 | Set `departmentFaults.outage=true`; publish; recover `DEPT-REV` via cursor; test `DEPT-PWD` scope | `DEPT-PWD` gets `403`; cursor pull applies updates once, 2nd pull `applied=0` | `pnpm scenario 14` | `966ms` | `scripts/scenario-runner.ts:879–915` |
| 15 | Accept sheet; send `attendanceVersion=2 ABSENT`; send stale `v1 PRESENT` | `v1` returns `ignoredStale=true`; `v2 ABSENT` blocks publication gate | `pnpm scenario 15` | `574ms` | `scripts/scenario-runner.ts:917–944` |
| 16 | Batch with 1 valid sheet + 1 `corrupt: true` sheet | 1 valid sheet accepted; 1 `CORRUPT` review queued without halting batch | `pnpm scenario 16` | `393ms` | `scripts/scenario-runner.ts:946–977` |
| 17 | Publish `ApplicationEligible` `schemaVersion=2, aggregateVersion=3`, then `v1, aggregateVersion=1` | `v2` accepted (`eligibleCount=1`); stale `v1` suppressed (`inbox.stale_suppressed >= 1`) | `pnpm scenario 17` | `692ms` | `scripts/scenario-runner.ts:979–1040` |
| 18 | Publish Rev 1; wipe `results_projection_db`; replay via `POST /api/results/replay` | Wiped `status` returns `published: false`; rebuilt `latestMeritDigest === meritDigest` before wipe | `pnpm scenario 18` | `870ms` | `scripts/scenario-runner.ts:1042–1077` |

### Key Before-and-After Outputs (Scenarios 1, 2, 4, 7, 10, 11)

- **Scenario 1** (`scripts/scenario-runner.ts:221–298`):
  - *Before callback*: `POST /pay` under `timeoutOnConfirm=true` returned HTTP `202` (`status: 'PENDING'`); retry `POST /pay` returned HTTP `409` (`PAYMENT_UNRESOLVED`).
  - *After callback #1 + 1h clock advance (`+3600000ms`) + duplicate callback #2*: `gw.captures` for `CAND-S1-A` = `1` (`CAPTURED`), `payment_ledger` `CAPTURE` rows = `1`, `eligibleCount >= 2` (includes `CAND-S1-B`). On `CAND-S1-C` (`contradictoryStatus=true`), reconcile recorded conflicting `FAILED` status evidence and subsequent `POST /pay` still returned `409`.
- **Scenario 2** (`scripts/scenario-runner.ts:310–345`):
  - *Input*: 1 centre (`C-SGU-1`, 1 accessible GF+Scribe seat, 1 general F1 seat), 3 eligible candidates (`GEN` at `08:00`, `ACC1` GF+Scribe at `09:00`, `ACC2` GF+Scribe at `10:00`).
  - *Dry-run vs Activated Run*: Identical SHA-256 `assignmentDigest`; `assignedCount=2, exceptionCount=1`; `ACC1` assigned `floor=0, scribe_allocated=true`; `ACC2` retained in `allocation_exceptions` (`INSUFFICIENT_ACCESSIBLE_CAPACITY`).
- **Scenario 4** (`docs/evidence/scenario-4-transcript.json:2–56`):
  - *Before kill (`13:44:41.394Z`)*: `pid: 27808` killed via `taskkill`; `midCardStats: {"ISSUED": 3, "QUEUED": 5}`.
  - *After restart (`13:44:47.788Z` → `13:44:47.814Z`)*: `issuedCount: 8`, `assertions: [{"name": "full_eligible_cardinality", "passed": true, "detail": "current=8, unique=8"}]`.
- **Scenario 7** (`scripts/scenario-runner.ts:515–562`):
  - *After interrupted upload (part 0 only)*: `GET /api/scans/batches/BATCH-S7-1/status` returned `ackedParts: [0]`, `ackedBytes: p0.length` (first half of bundle).
  - *After resume (part 1) + duplicate `BATCH-S7-DUP` from `HUB-02`*: `logical_sheets` count = `1`, `gate.acceptedSheetCount` = `1`.
- **Scenario 10** (`docs/evidence/candidate-score-comparison.json:10–58`):
  - *`CAND-S10-1` Revision 1 → Revision 2*:
    - Revision 1: `rawMarks: 126.5`, `normalisedMarks: 127.47`, `rank: 5`, `affectedQuestions: []`
    - Revision 2: `rawMarks: 129` (`516` units), `normalisedMarks: 131.49`, `rank: 1`, `affectedQuestions: [5, 12]`, `explanation`: `"Key updated for SHIFT-1 (PAPER-S1 v1 -> v2); changed/dropped question(s): 5, 12. Raw marks changed from 126.5 to 129. Normalised marks updated from 127.47 to 131.49 due to recomputed shift statistics across all shifts."`
- **Scenario 11** (`docs/evidence/scenario-4-transcript.json:58–117`):
  - *Before kill (`13:44:53.572Z`)*: `pid: 42612` killed; `midRescoreRun`: `{"run_id": "RESCORE-PAPER-S1-K2-C3CC91", "total_jobs": 24, "completed_jobs": 6, "status": "RUNNING", "completed_at": null}`.
  - *After restart (`13:44:57.791Z` → `13:44:58.048Z`)*: `completed_jobs: 24, total_jobs: 24, status: "COMPLETED"`.

### Verification Classification

- **Verified (on commit `0516e09`, `INFRA_MODE=local`)**: Typechecks (`14/14`), Vitest unit & generated invariants (`10/10`), Vite production build, all 18 scenarios (`18/18`), load test (`docs/evidence/load-test-report.json`), and local cluster startup (`pnpm start`).
- **Implemented but Unverified**:
  - `docker-compose.yml`, `docker/Dockerfile.service`, `docker/init-db.sql`, `pg` Pool (`INFRA_MODE=external`), `RabbitMqBrokerClient`, `RedisCacheClient`, `S3ObjectStoreClient` (Docker is not installed on this machine).
  - `scheduledReleaseAt` future time-gate (`scans-scoring/src/index.ts:174–176`): coded, never exercised in any test/scenario.
  - Drizzle ORM query usage: `ServiceDb.drizzle` is instantiated (`packages/infra/src/db.ts:51,95`) while all queries use raw SQL strings (`db.query` / `tx.query`).
  - `apps/web` `Helpdesk` trace lookup button (broken by missing Vite proxy rule for `/api/trace`).
- **Not Implemented**:
  - Real OCR/OMR image parsing (simulated via JSON payload `SIMULATED_OMR_V1`), real payment/SMS/WhatsApp/department integrations, browser UIs for Scan Hub batch upload, Subject Expert key editor / objection adjudication / refund trigger, and automated seeding in `docker-compose.yml`.

---

## 4. Date Discrepancy (18 Dec 7:27 PM vs 20 Dec 5 PM IST) & Pre-Release Isolation

### Why the Two Dates Differ

1. **Why Revision 2 shows 18 December ~7:27 pm**: When `pnpm start` launches on `2026-12-18` (system local time `~19:27 IST`), `scripts/start-cluster.ts:18–20` runs `seedFullDemoFixtures()`. `scripts/seed-fixtures.ts:268–305` calls `POST /api/publication/release` **without** a `scheduledReleaseAt` field. In `services/scans-scoring/src/index.ts:1267`, `scheduledReleaseAt || publishedAt` defaults to `clock.nowIso()` (the live `SystemClock` on 18 Dec 2026 ~19:27 IST because `ENABLE_TEST_CONTROLS` test clock was not advanced). That is **seeded data running against the current wall-clock time**, not a release-gate bypass.
2. **Why the footer says `20 Dec 2026, 05:00 PM IST`**: In `apps/web/src/App.tsx:135`, the footer renders a **hardcoded static string**:
   ```tsx
   <span>Scheduled Result Window: 20 Dec 2026, 05:00 PM IST</span>
   ```
   (And `services/results-reader/src/index.ts:164` also hardcodes `scheduledReleaseIst: '20 Dec 2026, 05:00 PM IST'` when `!ptr`.) It is a **stale static footer string**, not read from any release schedule table or revision record.

### Pre-Release Evidence & Gaps

- **What code prevents pre-release leaks**:
  - `services/results-reader/src/index.ts:160–167, 202–217`: `GET /api/results/status` returns `published: false` and `GET /api/results/candidate/:candidateId` returns `404 RESULTS_NOT_PUBLISHED` whenever `publication_pointer` has no row (`!ptr`). Drafts/scores live only in `scoring_db`; `results_projection_db` receives data only after `RevisionPublished` is emitted inside `POST /api/publication/release` *after* `computeReleaseGate` passes (`scans-scoring/src/index.ts:1086–1280`).
  - `department_updates` rows are only inserted inside the same post-gate transaction (`scans-scoring/src/index.ts:1307–1330`).
- **What is actually proven vs unverified**:
  - **Proven**: Scenario 8 proves pending reviews block `GET /api/publication/gate` (`ready: false`); Scenario 15 proves late `ABSENT` attendance blocks `gate`; Scenario 18 proves `GET /api/results/status` returns `published: false` when `publication_pointer` is empty.
  - **Gap — NOT directly tested**: No automated test called `GET /api/results/candidate/:id`, `GET /api/departments/:id/updates`, or checked warm cache keys while a publication was held/blocked (`409 RELEASE_GATE_BLOCKED`), and no test exercised a future `scheduledReleaseAt` timestamp (`scans-scoring/src/index.ts:174`) before/after advancing the test clock.

---

## 5. Clean-Clone Runnability & Local vs Compose Parity

### Commands Run vs Not Run

- **Actually ran & passed**: `pnpm install`, `pnpm -r typecheck`, `pnpm test`, `pnpm --filter @pariksha/web build`, `pnpm start` (used during development/screenshots), `pnpm scenario:all`, `pnpm evidence` (includes `load-test.ts`).
- **Never ran (Docker not installed on this host)**: `docker compose up --build`, `docker/init-db.sql`, `docker/Dockerfile.service`, `INFRA_MODE=external` paths (`pg.Pool`, `RabbitMqBrokerClient`, `RedisCacheClient`, `S3ObjectStoreClient`).

### `pnpm start` (`INFRA_MODE=local`) vs `docker compose up --build` (`INFRA_MODE=external`)

| Component | `pnpm start` (`local` mode) | `docker compose up --build` (`external` mode) | Behavioral Differences & Risks |
|---|---|---|---|
| **Database** | `@electric-sql/pglite` (`memory://`) per service (`packages/infra/src/db.ts:82–172`), dumped to `.local-data/pg/<service>/pgdata.tar` every **15s** or on `close()` | PostgreSQL 16-alpine (`docker-compose.yml:2–15`) with 4 separate DBs/users (`docker/init-db.sql`) | PGlite `NodeFS` hung on Windows Node 26 during testing, so `memory://` + 15s tar snapshots were used. A `SIGKILL` of a service loses up to 15s of local DB commits (real Postgres flushes WAL per commit). Also `PGlite` runs inside a single serialized JS mutex (`withLock`), whereas `pg.Pool` runs concurrent connections (`max: 16`). |
| **Broker** | `services/local-infra` HTTP pull + 2.5s lease + 0.6s heartbeat (`broker-state.json`) | RabbitMQ 3-management (`amqplib` ConfirmChannel + topic exchange `pariksha.events` + `*.dlq`) | **Important difference**: In `RabbitMqBrokerClient` (`packages/infra/src/broker.ts:266–272`), retry uses in-memory `setTimeout(..., 400)` before `ch.sendToQueue` + `ch.ack(raw)` — a crash during that 400ms timer drops the retry. `LocalBrokerClient` persists retry `availableAtMs` in `local-infra`. |
| **Cache** | `local-infra` in-memory `Map` (`cacheMap`) | Redis 7-alpine (`ioredis`) | `local-infra` cache is wiped on `local-infra` restart and is single-process HTTP; `RedisCacheClient.delByPrefix` uses `redis.keys(prefix + '*')` (`packages/infra/src/cache.ts:74`), which blocks Redis at large key counts (`SCAN` not used). |
| **Object Store** | `local-infra` filesystem under `.local-data/s3` | MinIO (`@aws-sdk/client-s3`) | `local-infra` stores `.meta.json` sidecar files directly on disk; MinIO requires `minio-init` (`sleep 4; mc mb -p local/pariksha-hub-artifacts`, `docker-compose.yml:41–54`) which has a race if MinIO takes >4s to boot. |
| **Seed & Startup** | `scripts/start-cluster.ts` auto-runs `seedFullDemoFixtures()` if unpublished | **No seed container or command in `docker-compose.yml`** | A clean `docker compose up --build` starts **empty** databases; reviewer must run `seed-fixtures.ts` separately (pointing env URLs or inside network). Furthermore, `docker/Dockerfile.service` sets `CMD ["pnpm", "start"]` which runs `vite --port 5173 --host` for `web`, and Vite's `esbuild` build script was flagged by pnpm (`Ignored build scripts: esbuild`) during install though `vite build` still succeeded. |

---

## 6. Top Submission Risks & Load Test Analysis

### Prioritized Risks

1. **Docker Compose path is unverified and unseeded (`HIGH`)**: Neither `docker compose up --build` nor `RabbitMqBrokerClient`/`RedisCacheClient`/`pg.Pool`/`S3ObjectStoreClient` executed on this machine. Compose starts empty DBs without a seed step (`docker-compose.yml`), and `RabbitMqBrokerClient` uses an in-memory `setTimeout` retry (`broker.ts:266`).
2. **`scheduledReleaseAt` time-gate and pre-release endpoint isolation are untested (`HIGH`)**: `computeReleaseGate(scheduledReleaseAt)` (`scans-scoring/src/index.ts:174`) is never exercised in `scenario-runner.ts` or Vitest. Likewise, no test asserts `404`/`403` on `/api/results/candidate/:id` or `/api/departments/:id/updates` *specifically while a gate hold is active*, and `apps/web/src/App.tsx:135` hardcodes the `20 Dec 2026` footer regardless of clock/schedule.
3. **UI gaps & broken Helpdesk trace proxy (`MEDIUM-HIGH`)**: `apps/web/src/App.tsx:853–857` calls `/api/*/../trace/:id` (resolving to `/api/trace/:id`), which is missing from `apps/web/vite.config.ts:13–32`, returning Vite HTML instead of service traces. Additionally, Scan Hub upload, Subject Expert key/objection/refund flows, and Controller waiver/dry-run/preview-cancel have no browser UI.
4. **Auth & internal endpoint hardening (`MEDIUM`)**:
   - `packages/infra/src/auth-middleware.ts:20` accepts `?token=` query parameters on all authenticated endpoints (done for `<a href=".../download?token=...">`), exposing bearer tokens in URLs/history.
   - `POST /api/auth/login` allows passwordless token minting for any `DEMO_ACCOUNTS` userId, and fallback HMAC secrets are hardcoded defaults (`packages/contracts/src/auth.ts:15`).
   - Worker commit/bundle routes (`/internal/cards/commit`, `/internal/scans/batches/:id/intake-result`, `/internal/scoring/*`) have no internal auth/HMAC check (only test reset/fault routes use `requireTestControls`).
5. **Notification retry durability & SMS silent loss (`MEDIUM`)**:
   - `POST /api/notifications/dispatch` (`scans-scoring/src/index.ts:1438–1523`) runs synchronously in the HTTP handler instead of a durable queue (`NOTIFICATIONS_DISPATCH` is bound in `QUEUE_BINDINGS` but has no worker consumer); a crash mid-loop leaves remaining candidates unnotified until manually re-triggered.
   - Per Page 09/Scenario 13, simulated SMS silent drops after HTTP `202` acknowledgement cannot be detected or proven delivered from provider ack alone.
6. **Payment synchronous + webhook race & PGlite durability (`LOW-MEDIUM`)**:
   - If `POST /pay` receives a synchronous `CAPTURED` response (`admissions-payments/src/index.ts:731`) concurrently with an arriving webhook, `uniq_capture_per_purpose` prevents double ledger rows, though a concurrent `applyPaymentCaptureTx` failure on unique conflict could throw a 500 instead of returning `200` if `ON CONFLICT DO NOTHING` isn't reached first (actually `INSERT ... ON CONFLICT DO NOTHING` handles it safely inside `applyPaymentCaptureTx:144`).
   - Local `PGlite` persists via 15s tar snapshots (`db.ts:127`), so `SIGKILL` of a stateful service in local mode loses up to 15s of writes (Docker/Postgres does not have this limitation).

### Measured Result Lookup Load Test (`docs/evidence/load-test-report.json`)

- **Command**: `pnpm loadtest` (or `pnpm evidence`, calling `scripts/load-test.ts`)
- **Dataset**: 30 synthetic candidates (`CAND-LOAD-001`..`CAND-LOAD-030`) evenly across 3 shifts (`SHIFT-1`, `SHIFT-2`, `SHIFT-3`), 1 published revision.
- **Hardware**: 12th Gen Intel(R) Core(TM) i5-1235U, 12 cores, 15.7 GB RAM, `win32/x64`, Node `v26.5.0`.
- **Measured Results**:
  - **Cold Cache** (cache flushed prior, `concurrency=16`, `4.12s`): `630` reqs, `0` errors, `153.0` RPS, `p50=83.80 ms`, `p95=211.55 ms`, `p99=438.84 ms`.
  - **Warm Cache** (`concurrency=32`, `6.08s`): `1,259` reqs, `0` errors, `207.1` RPS, `p50=151.85 ms`, `p95=181.25 ms`, `p99=285.94 ms`.
- **Are Cold and Warm Runs Directly Comparable?**: **No — only partially.** Concurrency doubled from `16` (Cold) to `32` (Warm) and duration differed (`4.12s` vs `6.08s`), which explains why `p50` rose (`83.8ms -> 151.85ms`, queueing on the single Node event loop + local-infra HTTP cache hop) even as RPS (`153 -> 207.1`) and `p95` (`211.55 -> 181.25ms`) improved. This is a 30-candidate laptop benchmark, not a proof of 20 lakh/hour production capacity.

---

## 7. Three-Minute Demo Script, Handover Gaps & Reviewer Q&A

### Exact 3-Minute Demo Path

**Part A — One Candidate Journey in Browser (`~90s`)**:
1. Run `pnpm start` and open `http://localhost:5173`.
2. In the top bar `Fixture account` dropdown, choose **`Meera Deshmukh (Candidate · Pending/Unpaid)`** (`cand-user-02`) → click **`Sign in`**. Show `UNPAID` status and click **`Pay ₹500 Exam Fee`** → banner updates to **`Payment received. Your application is complete.`**
3. Switch `Fixture account` to **`Aarav Kulkarni (Candidate · Paid)`** (`cand-user-01`) → **`Sign in`**. Show `Payment Received`, `CENTRE-SGU-01` / `SHIFT-1`, `Download Admit Card PDF (v1)`, **`Normalised Mark`**, **`State Merit Rank`**, and the **`Why did my marks change?`** panel comparing Revision 1 vs Revision 2 (`Q5, Q12`).
4. Click **`Public Verifier`** in the black header → paste `QR-...` from Aarav's card → **`Verify Admit Card`** (shows `CURRENT` with zero candidate PII).

**Part B — Live Worker Kill & Recovery (`~60s`)**:
5. In a terminal, run the live `cards-worker` kill-and-restart proof (ensure no cluster port conflict first by stopping `pnpm start` via `Ctrl+C`, then run):
   ```bash
   pnpm scenario 4
   ```
   Show the terminal printing `Running Scenario 4... PASS`, then open `docs/evidence/scenario-4-transcript.md` to highlight `midCardStats: {"ISSUED": 3, "QUEUED": 5}` at `SIGKILL` (`pid`) and `issuedCount: 8` (`unique=8`) after worker restart.

### Still Missing Before Handover / Submission

- Push clean git repository (`master` at `0516e09` is local-only; no remote configured) to a public GitHub repo and verify anonymous private-window access.
- Record and upload the `<= 3 minute` walkthrough video (not present in repo).
- Verify `docker compose up --build` on a host with Docker Desktop (plus decide whether to add a one-shot seed step for Compose reviewers).
- Fill in the submission form (public repo URL, video link, short design answers, `Not deployed` for live URL, owner's résumé PDF) before the 20 December, 5:00 PM IST cutoff.

### Five Likely Reviewer Questions (Code-Backed Answers)

1. **Why does your `pnpm start` work without Docker when the brief specifies Postgres, Redis, RabbitMQ, and MinIO?**
   - `packages/infra` switches via `INFRA_MODE`: `external` uses `pg.Pool`, `ioredis`, `amqplib`, and `@aws-sdk/client-s3` (`docker-compose.yml`), while `local` uses isolated per-service `@electric-sql/pglite` instances and `services/local-infra` (HTTP broker with 2.5s leases, TTL cache, disk S3 store) so the multi-process suite runs on laptops without Docker. Docker Compose itself has not been executed on this host yet.
2. **How do you guarantee a payment timeout or duplicate bank callback never charges or qualifies a candidate twice?**
   - `services/admissions-payments/src/index.ts` creates one deterministic `purpose_ref` (`FEE:<exam>:<candidate>`) and server `idempotency_key`, blocks `POST /pay` with `409` while `PENDING`/`UNDER_REVIEW`/`CAPTURED`, deduplicates webhooks by `callback_event_id` and unique DB index `uniq_capture_per_purpose`, and never transitions `CAPTURED` back to `UNPAID`/`FAILED`.
3. **If a general candidate applied earlier than a ground-floor/scribe candidate, can they steal the last accessible seat?**
   - No. `computeDeterministicAllocation` (`services/allocation-cards/src/allocator.ts`) runs Pass 1 for accommodation candidates first and strictly excludes `is_accessible_pool = true` seats during Pass 2 for general candidates. Unplaceable candidates enter `allocation_exceptions` rather than silent overflow.
4. **What stops an in-flight PDF job with an old photo from overwriting a newly reissued admit card?**
   - `POST /internal/cards/commit` (`services/allocation-cards/src/index.ts`) runs a DB transaction checking that `job.assignmentVersion === active_allocations.assignment_version` and `job.photoVersion === eligible_candidates.photo_version`. Any mismatched job is marked `STALE_IGNORED` instead of `is_current = true`.
5. **How do you prove `results-reader` keeps serving if scoring crashes or stops, and that a key change updates all shifts fairly?**
   - `results-reader` (`services/results-reader/src/index.ts`) reads solely from `results_projection_db` and cache, populated via `RevisionPublished` events; Scenario 12 kills `scans-scoring` and `scoring-worker` and still receives `200 OK` results. Scenario 10 independently recomputes all 6 raw quarter-mark scores, cross-shift population means/standard deviations, normalised marks, ranks, and `CAND-S10-1`'s diff explanation.
