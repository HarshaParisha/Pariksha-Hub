# ParikshaHub — Saptagiri State Recruitment Board

ParikshaHub is a multi-service exam administration system built for the fictional **Saptagiri State Recruitment Board** (~3,200 posts, ~9 lakh applicants, 30 districts, 3 shifts over 2 days). It prevents duplicate fee charges, seat oversubscription, stale admit card photos, partial answer key revisions, result-day outages, and duplicate or silent notification failures through strict service boundaries, transactional outbox/inbox guarantees, versioned projections, and independently scalable workers.

## One-Command Clean Start

### Standalone Local Mode (Node 20+ and pnpm, no Docker required)

```bash
pnpm install
pnpm start
```

This single command starts all 8 isolated processes (`local-infra`, `admissions-payments`, `allocation-cards`, `scans-scoring`, `results-reader`, `simulators`, `cards-worker`, `scoring-worker`, and the Vite React portal), runs repeatable SQL migrations for each service's isolated PostgreSQL database, seeds fictional Saptagiri fixtures, and opens the portal at:

- **Web Portal**: http://localhost:5173
- **Admissions & Payments API**: http://127.0.0.1:4001
- **Allocation & Cards API**: http://127.0.0.1:4002
- **Scans, Scoring & Publication API**: http://127.0.0.1:4003
- **Results Reader API (Read-Only)**: http://127.0.0.1:4004
- **Simulators & Fault Hub**: http://127.0.0.1:4005

### Docker Compose Mode (PostgreSQL 16, Redis 7, RabbitMQ 3, MinIO)

```bash
docker compose up --build
```

## Scaling or Stopping Workers

In Docker Compose:

```bash
# Scale worker types independently
docker compose up --scale cards-worker=3 --scale scoring-worker=4 -d

# Stop scoring while keeping published results live (Scenario 12)
docker compose stop scans-scoring scoring-worker
```

In standalone local mode, individual worker instances can be started with `CARDS_WORKER_PORT` / `SCORING_WORKER_PORT` and `WORKER_ID`, or exercised via the scenario runner (`pnpm scenario 4`, `pnpm scenario 11`, `pnpm scenario 12`), which kills and restarts real OS worker processes.

## Verification Commands

- **Typecheck all 14 workspace packages**: `pnpm -r typecheck`
- **Unit & Generated Action Invariant Suite**: `pnpm test`
- **Required & Best Additional Fault Scenarios (1, 2, 4, 7, 10, 11, 12)**: `pnpm scenario`
- **Full 18-Scenario Fault Suite**: `pnpm scenario:all`
- **Single Scenario (e.g., Scenario 4)**: `pnpm scenario 4`
- **Measured Result Lookup Load Test (Cold & Warm Cache)**: `pnpm loadtest`
- **Regenerate Machine Evidence Artifacts**: `pnpm evidence`

## Local Demo Fixture Accounts

Select any account directly in the top bar of the web portal (or call `POST /api/auth/login` with `userId`):

| User ID | Role | Scope / Purpose |
|---|---|---|
| `cand-user-01` | `CANDIDATE` | `CAND-1001` (Aarav Kulkarni — full journey through Rev 2 correction explanation) |
| `cand-user-02` | `CANDIDATE` | `CAND-1002` (Meera Deshmukh — unpaid draft for testing payment & preferences) |
| `cand-user-03` | `CANDIDATE` | `CAND-1003` (Karthik Rao — ground floor + scribe accommodation with fee waiver) |
| `staff-controller` | `CONTROLLER` | Freezes snapshots, runs seat allocation, cancels centres, authorises cards |
| `staff-scanhub-1` | `SCAN_HUB` | `HUB-01` batch uploads and resumable part status |
| `staff-reviewer` | `REVIEWER` | Resolves quarantined/unreadable sheets with explicit reason |
| `staff-expert` | `EXPERT` | Publishes provisional/final answer keys, adjudicates objections |
| `staff-publisher` | `PUBLISHER` | Inspects release gates, publishes numbered revisions |
| `staff-helpdesk` | `HELPDESK` | Restricted candidate status & score explanation lookup |
| `dept-rev-officer` | `DEPARTMENT` | `DEPT-REV` signed selection delivery & cursor recovery |

## Document Index

- [docs/solution.md](docs/solution.md) — Architecture, derived rules, assumptions, fault decisions, scenario matrix & AI assistance disclosure
- [docs/openapi.yaml](docs/openapi.yaml) — HTTP interface specification across all services
- [docs/events.md](docs/events.md) — Event & queue catalogue, versioning and replay contracts
- [docs/operations.md](docs/operations.md) — Local & Compose setup, backlog monitoring, back pressure, replay and sizing estimate
- [docs/evidence/scenario-4-transcript.md](docs/evidence/scenario-4-transcript.md) — Software-generated worker kill & recovery transcript
- [docs/evidence/candidate-score-comparison.md](docs/evidence/candidate-score-comparison.md) — Software-generated seeded score revision comparison
- [docs/evidence/load-test-report.md](docs/evidence/load-test-report.md) — Measured local result lookup load test output
