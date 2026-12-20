# ParikshaHub — Saptagiri State Recruitment Board

ParikshaHub is a multi-service exam administration system built for the fictional **Saptagiri State Recruitment Board** (~3,200 posts, ~9 lakh applicants, 30 districts, 3 shifts over 2 days). It prevents duplicate fee charges, seat oversubscription, stale admit card photos, partial answer key revisions, result-day outages, and duplicate or silent notification failures through strict service boundaries, transactional outbox/inbox guarantees, versioned projections, and independently scalable workers.

## Prerequisites & Environment

- **Node.js** `>= 20` and **pnpm** `>= 9` (for standalone local fallback — ephemeral dev signing keys are generated under `.local-data/.dev-keys.json` automatically; no secrets in Git)
- **Docker + Docker Compose** (optional, for PostgreSQL 16, Redis 7, RabbitMQ 3, and MinIO mode)
- **Compose / External Environment**: copy `.env.example` to `.env` (`cp .env.example .env`) and set database passwords/signing keys before running `docker compose up --build`. Local `pnpm start` works with no `.env` file.

## One-Command Clean Start

### Option A: Standalone Local Fallback (Node 20+ and pnpm, no Docker required)

```bash
pnpm install
pnpm start
```

This single command starts all local processes (`local-infra`, `admissions-payments`, `allocation-cards`, `scans-scoring`, `results-reader`, `simulators`, `cards-worker`, `scoring-worker`, and the Vite React portal), runs repeatable SQL migrations for each service's isolated database, seeds fictional Saptagiri demo fixtures idempotently, and opens the portal at:

- **Web Portal**: http://localhost:5173
- **Admissions & Payments API**: http://127.0.0.1:4001
- **Allocation & Cards API**: http://127.0.0.1:4002
- **Scans, Scoring & Publication API**: http://127.0.0.1:4003
- **Results Reader API (Read-Only)**: http://127.0.0.1:4004
- **Simulators & Fault Hub**: http://127.0.0.1:4005

### Option B: Docker Compose (PostgreSQL 16, Redis 7, RabbitMQ 3, MinIO)

```bash
docker compose up --build
```

Compose starts PostgreSQL (4 isolated DBs/users via `docker/init-db.sh` using credentials from `.env`), Redis, RabbitMQ, MinIO, readiness-checked `minio-init`, all services, both worker pools, an idempotent one-shot `seed` container (`pnpm start:seed`), and the web portal on `http://localhost:5173`.

To run the required scenarios against the live Compose stack on a machine with Docker:

```bash
docker compose up --build -d
COMPOSE_MODE=true pnpm scenario 1 2 4 7 10
```

> On PowerShell: `$env:COMPOSE_MODE="true"; pnpm scenario 1 2 4 7 10`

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

> **Port Note**: Stop `pnpm start` (`Ctrl+C`) before running `pnpm scenario` / `pnpm loadtest` / `pnpm evidence` in local mode so ports `4001–4007`, `4090` do not conflict.

- **Typecheck all 14 workspace packages**: `pnpm -r typecheck`
- **Unit & Generated Action Invariant Suite**: `pnpm test`
- **Frontend Production Build**: `pnpm --filter @pariksha/web build`
- **Required & Best Additional Fault Scenarios (1, 2, 4, 7, 10, 11, 12, 19)**: `pnpm scenario`
- **Full 19-Scenario Fault Suite**: `pnpm scenario:all`
- **Single Scenario (e.g., Scenario 4 or Scenario 19)**: `pnpm scenario 4`
- **Measured Result Lookup Load Test (Cold & Warm Cache)**: `pnpm loadtest`
- **Regenerate Machine Evidence Artifacts**: `pnpm evidence`

## Portal Areas & Demo Walkthrough

The web portal (`http://localhost:5173`, or next free port such as `5174` if `5173` is already occupied on your machine) separates three areas:

1. **Public Exam Website (`/`, `/notification`, `/help`, `/verify`)**: Announces **Saptagiri Combined State Services Examination 2026**, live registration status driven by the server clock (default reproducible demo time: `12 Jan 2027, 10:30 am IST`), dates (`05 Jan 2027` to `25 Jan 2027`), ₹500 fee / waiver rules, dated notices, and anonymous QR verification.
2. **Private Candidate Portal (`/signup`, `/signin`, `/portal`, `/portal/profile`, `/portal/apply`, `/portal/pay`, `/portal/card`, `/portal/result`)**: Local email-and-password accounts (`scrypt` hashed, server-side `auth_sessions` + `HttpOnly` cookies, strict candidate isolation), prefilled profile, duplicate-safe application with a 30-second server-stored local demo review deadline, simulated ₹500 fee flow, board-driven centre allocation & admit card PDF download, and official published results.
3. **Technical Scenario Lab & Role Console (`/technical-demo`, `/technical-demo/<id>`)**: Lists all 19 scenarios with assertions and machine-generated evidence, reviewer clock controls (`Open window`, `Before opening`, `After closing`, `+30s`), cross-service correlation ID tracing, and all 10 fixture staff/candidate logins.

### End-to-End Walkthrough Steps (Fresh Account or Fixture Account)

**Option 1 — Fresh candidate email/password journey through board jobs:**

1. Start locally: `pnpm start` and open the printed `Web Portal` URL.
2. Click **Apply for this exam** → **Create account** (email & password only).
3. Complete your details (or save via **Profile**), attach an optional photo or keep the sample placeholder, review, and click **Submit application**. Refresh or sign out during the 30-second local demo review to confirm the server deadline does not restart.
4. Once status becomes **Accepted for fee payment**, open **Fee payment** → click **Pay ₹500 (Simulated)**.
5. Open `/technical-demo?tab=console` → sign in as **Kalyani Nair (`staff-controller`)** → **Allocation & Cards** tab → run **1. Freeze Input Snapshot**, **2. Run Deterministic Allocation**, then **3. Authorise Card Issue**. Return to `/portal/card` to download your official admit card PDF.
6. In **Scans & Review** tab (or via `pnpm demo:scan <CANDIDATE_ID>`), ingest the candidate's simulated OMR sheet, then sign in as **Vikramaditya Sen (`staff-publisher`)** → **Keys, Release & Depts** → **Publish Revision**. Refresh `/portal/result` to read your published marks and merit rank.

**Option 2 — Fixture quick walkthrough (`cand-user-02` Meera Deshmukh):**
Open `/technical-demo?tab=console`, sign in as `Meera Deshmukh (CAND-1002)`, pay ₹500, run Controller allocation + card issue, run `pnpm demo:scan CAND-1002`, and publish Revision 3.

### Worker Kill & Recovery (`pnpm scenario 4`)

Stop `pnpm start` with `Ctrl+C` (frees ports `4001–4090`), then run:

```bash
pnpm scenario 4
```

Inspect `docs/evidence/scenario-4-transcript.md` showing `cards-worker` killed mid-batch with cards still `QUEUED` and completing cleanly with unique current cards after restart.

## Local Demo Fixture Accounts

Select any account in the portal top bar (active only when `ENABLE_DEMO_LOGIN=true`):

| User ID | Role | Scope / Purpose |
|---|---|---|
| `cand-user-01` | `CANDIDATE` | `CAND-1001` (Aarav Kulkarni — seeded full journey through Rev 2 key correction) |
| `cand-user-02` | `CANDIDATE` | `CAND-1002` (Meera Deshmukh — starts `UNPAID` for the single-candidate walkthrough) |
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
- [PARIKSHAHUB_BUILD_AUDIT.md](PARIKSHAHUB_BUILD_AUDIT.md) — Honest technical handover audit
- [docs/evidence/scenario-4-transcript.md](docs/evidence/scenario-4-transcript.md) — Software-generated worker kill & recovery transcript
- [docs/evidence/candidate-score-comparison.md](docs/evidence/candidate-score-comparison.md) — Software-generated seeded score revision comparison
- [docs/evidence/load-test-report.md](docs/evidence/load-test-report.md) — Measured local result lookup load test output
