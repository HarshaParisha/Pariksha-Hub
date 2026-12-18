# ParikshaHub Operations Runbook

## 1. Local Setup & Verification

### Standalone Local Mode (Zero Docker Required)
1. Install dependencies: `pnpm install`
2. Start the full multi-process cluster + web UI + seed fixtures: `pnpm start`
3. Run unit & generated action invariant tests: `pnpm test`
4. Run required scenarios (`1, 2, 4, 7, 10, 11, 12`): `pnpm scenario`
5. Run all 18 scenarios: `pnpm scenario:all`
6. Run a single scenario (e.g. Scenario 4): `pnpm scenario 4`
7. Run measured result lookup load test: `pnpm loadtest`

### Docker Compose Mode (PostgreSQL, Redis, RabbitMQ, MinIO)
1. Copy `.env.example` to `.env` if customising credentials.
2. Start infrastructure, migrations, services, workers, simulators, and web UI:
   `docker compose up --build`
3. Scale an individual worker type cleanly:
   `docker compose up --scale cards-worker=3 --scale scoring-worker=4 -d`
4. Stop scoring services/workers during live result serving (Scenario 12):
   `docker compose stop scans-scoring scoring-worker`

## 2. Measuring Backlog & Monitoring

Each service exposes `/api/trace/:correlationId` (counters + redacted recent traces) and `local-infra` / RabbitMQ exposes per-queue metrics:
- **Queue depth & oldest message age**: `GET http://127.0.0.1:4090/broker/stats` (local mode) or RabbitMQ Management UI `http://localhost:15672` (Compose mode).
- **Worker health & throughput**: `GET http://127.0.0.1:4006/health` (`cards-worker`), `GET http://127.0.0.1:4007/health` (`scoring-worker`).
- **Outbox backlog**: `SELECT COUNT(*), MIN(created_at) FROM outbox_events WHERE published_at IS NULL;` inside each service DB.
- **Dead-letter queues**: Every queue (`cards.generate`, `cards.reissue.urgent`, `scans.intake`, `scoring.compute`, `results.projection`) routes exhausted retries to `<queue>.dlq`.

## 3. Back Pressure & Resource Isolation

- **Prefetch bounds**: `cards-worker` bounds normal `cards.generate` to `prefetch=2` and gives `cards.reissue.urgent` a separate consumer loop with `prefetch=4`. `scoring-worker` separates `scans.intake` (`prefetch=2`) from `scoring.compute` (`prefetch=2`).
- **Bulk requests**: Batch scan commits (`POST /api/scans/batches/:id/commit`) and card authorisations (`POST /api/allocation/cards/authorise`) return HTTP `202` with a `runId` / job list immediately instead of holding HTTP connections open.
- **Read path isolation**: `results-reader` serves exclusively from `results_projection_db` + Redis cache (`res:rev:<rev>:cand:<id>`), keeping result lookups insulated from scoring, key revisions, and scan ingestion.

## 4. Rotation, Replay & Incident Recovery

- **Secret rotation**: Signing secrets (`AUTH_TOKEN_SECRET`, `WEBHOOK_HMAC_SECRET`, `DEPT_HMAC_SECRET`) are loaded via environment variables. During rotation, accept previous + current keys for webhook verification until simulators/partners roll over.
- **Projection rebuild (Scenario 18)**: If `results_projection_db` is lost or corrupted, invoke `POST /api/results/replay` on `results-reader` to replay immutable `result_revisions` history from `scans-scoring` and verify the resulting `meritDigest`.
- **Department recovery (Scenario 14)**: Departments pull missed signed payloads via `GET /api/departments/:departmentId/updates?cursor=<lastSeqId>`.

## 5. Likely Capacity Bottlenecks at Saptagiri Scale

Design inputs: 9 lakh applicants, 3 shifts, 450 centres, 2 lakh sheets/night, 9 lakh card downloads/48h, 20 lakh result lookups/first hour (~555 req/s sustained, higher in burst minutes).
1. **Result lookup burst (20 lakh/hour)**: Primary bottleneck is uncached DB reads if cache keys miss or expire simultaneously. Mitigation: pre-warm Redis on `RevisionPublished` before switching `publication_pointer`, run multiple stateless `results-reader` replicas behind CDN/load balancer, and keep `results_projection_db` read-only.
2. **Admit card PDF generation (9 lakh in 48h = ~5.2 PDFs/sec average, burst higher)**: PDF rendering + QR PNG generation is CPU-bound. Mitigation: scale `cards-worker` horizontally across nodes while keeping `cards.reissue.urgent` on a dedicated pool.
3. **Nightly OMR batch intake (2 lakh sheets/night)**: Object store PUT + SHA-256 assembly I/O. Mitigation: multipart/chunked uploads directly from hubs with resumable part state (`scan_batch_parts`) and parallel `scans.intake` workers.
4. **SMS 100/sec cap (180,000/30 min)**: SMS alone cannot deliver 9 lakh alerts in 30 minutes. Mitigation: dual-channel dispatch (WhatsApp fallback + in-portal status) and treating notifications as advisory rather than source of truth.

## 6. Correctness Guarantees for Money & Marks

- **Money**: One `purpose_ref` (`FEE:<examId>:<candidateId>` or `OBJ:<examId>:<candidateId>:<paperId>:Q<n>`), server-created `idempotency_key`, unique DB index `uniq_capture_per_purpose`, callback event ID deduplication, and `UNDER_REVIEW` state on contradictory status evidence (never starting a second debit while unresolved).
- **Marks**: Integer quarter-mark units (`+4`, `-1`, `0`, `+4` dropped) stored per `(logical_sheet_id, extraction_version, paper_id, key_version, scoring_algorithm_version)`. Normalisation uses population mean & standard deviation across all shifts in the revision; publication gate blocks partial releases atomically.

## 7. Rough Monthly Production Cost Estimate (Labelled Estimate — Not Incurred)

> **Note**: This is an illustrative architectural sizing estimate for cloud hosting during an active Saptagiri exam cycle (~9 lakh candidates); **no cloud resources were provisioned and ₹0 was spent.**

| Component | Sizing Assumption (Active Exam Month) | Est. Monthly Cost (USD) | Est. Monthly Cost (INR approx.) |
|---|---|---|---|
| Managed PostgreSQL (4 isolated DBs, Multi-AZ) | 8 vCPU, 32 GB RAM, 500 GB SSD | $450 | ₹38,000 |
| Managed Redis (Result cache & burst absorption) | 6 GB memory, replication | $140 | ₹11,800 |
| Managed RabbitMQ / Broker Cluster | 3-node HA small/medium | $180 | ₹15,200 |
| Object Storage (S3/MinIO — photos, PDFs, 2L+ scans) | ~2 TB stored + transfer for 9L PDFs | $160 | ₹13,500 |
| Compute: API Services & `results-reader` Autoscaling | 6–12 container instances (burst on result day) | $380 | ₹32,000 |
| Compute: `cards-worker` & `scoring-worker` Burst Pool | Ephemeral worker nodes during card/scoring windows | $220 | ₹18,500 |
| Load Balancer, TLS, Logs & Monitoring | Standard ingress + metrics retention | $120 | ₹10,000 |
| **Estimated Total (Active Exam Month)** | **Off-peak months scale down workers & read replicas (~40% lower)** | **~$1,650 / mo** | **~₹1,39,000 / mo** |
