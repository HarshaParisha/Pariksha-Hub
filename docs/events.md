# ParikshaHub Event & Queue Catalogue

All inter-service and worker communication uses durable transactional outbox emission paired with broker transport (RabbitMQ topic exchange `pariksha.events` in `INFRA_MODE=external`, or `services/local-infra` durable lease-based broker in `INFRA_MODE=local`).

## Envelope Contract

Every event conforms to `EventEnvelopeSchema` (`packages/contracts/src/events.ts`):

- `eventId`: Immutable unique identifier (`evt-...`), used as primary key in `inbox_events` for consumer deduplication.
- `eventType`: Domain event name.
- `schemaVersion`: Positive integer (`1`, `2`, ...).
- `occurredAt`: ISO-8601 timestamp from the service `Clock` abstraction.
- `producer`: Owning service identifier.
- `aggregateId`: Owning entity identifier (e.g., `candidateId`, `batchId`, `logicalSheetId`, `examId`).
- `aggregateVersion`: Monotonically increasing integer version for freshness checks.
- `correlationId`: End-to-end trace identifier propagated across HTTP and broker boundaries.
- `causationId`: Triggering request or event ID.
- `payload`: Minimal domain payload (no arbitrary raw binary blobs).

## Schema Evolution & Coexistence

1. **Additive Changes (Non-Breaking)**: New optional or defaulted fields are added in-place or via a bumped `schemaVersion` (e.g., `ApplicationEligible` v1 → v2 adds `categoryCode` defaulting to `'GEN'`). Consumers use `parseApplicationEligibleEvent()` so v1 and v2 producers/consumers coexist cleanly without downtime (verified in Scenario 17).
2. **Breaking Changes**: Introduce a new `eventType` or versioned routing key alongside a dual-publish transition window until all consumers are upgraded.
3. **Freshness & Stale Event Handling**: Consumers check `aggregate_versions(aggregate_type, aggregate_id)`. Events with `aggregateVersion <= last_version` are never silently applied; they are recorded in `stale_or_conflicting_events` with reason `stale_aggregate_version` and counted under `inbox.stale_suppressed`.

## Event & Queue Matrix

| Event / Job | Routing Key | Queue | Owner / Producer | Consumers | Schema Ver | Replay Contract | Retry & DLQ Behaviour |
|---|---|---|---|---|---|---|---|
| `ApplicationEligible` | `admissions.application.eligible` | `allocation.events`, `admissions.events` | `admissions-payments` | `allocation-cards`, `scans-scoring` (roster) | v1, v2 | Idempotent upsert into `eligible_candidates` / `candidate_roster` via `inbox_events` + `aggregate_versions` | Prefetch 4; retry with exponential backoff up to 4 attempts, then `<queue>.dlq` |
| `PhotoUpdated` | `admissions.photo.updated` | `allocation.events` | `admissions-payments` | `allocation-cards` | v1 | Monotonic `photo_version` update; enqueues `CardReissueUrgent` if allocated | Prefetch 4; inbox deduplicated; stale photo versions suppressed |
| `SeatAssigned` | `allocation.seat.assigned` | `allocation.events` (audit) | `allocation-cards` | Audit / downstream hooks | v1 | Immutable per `runId` & `assignmentVersion` | Outbox confirmed delivery |
| `CardGenerationRequested` | `cards.generate` | `cards.generate` | `allocation-cards` | `cards-worker` (normal pool) | v1 | Safe to replay: `allocation-cards` atomic version fence ignores stale `(assignmentVersion, photoVersion)` | Prefetch 2; lease 2.5s (heartbeat 0.6s); 5 retries -> `cards.generate.dlq` |
| `CardReissueUrgent` | `cards.reissue.urgent` | `cards.reissue.urgent` | `allocation-cards` | `cards-worker` (dedicated urgent consumer) | v1 | Dedicated prefetch 4 urgent lane; supersedes previous `qrToken` atomically on commit | Prefetch 4; 5 retries -> `cards.reissue.urgent.dlq` |
| `AdmitCardIssued` | `allocation.card.issued` | `allocation.events` | `allocation-cards` | Audit / notification observers | v1 | Idempotent by `cardId` & `issuanceVersion` | Outbox confirmed |
| `ScanBatchCommitRequested` | `scans.intake` | `scans.intake` | `scans-scoring` | `scoring-worker` (intake queue) | v1 | Verifies assembled parts SHA-256; idempotent batch `ACCEPTED` / `QUARANTINED` | Prefetch 2; 4 retries -> `scans.intake.dlq` |
| `SheetAccepted` | `scoring.compute` | `scoring.compute` | `scans-scoring` | `scoring-worker` (scoring queue) | v1 | Unique score key `(logical_sheet_id, extraction_version, paper_id, key_version, scoring_algorithm_version)` | Prefetch 2; 5 retries -> `scoring.compute.dlq` |
| `RescoreRequested` | `scoring.compute` | `scoring.compute` | `scans-scoring` | `scoring-worker` (scoring queue) | v1 | Recomputes raw units & question outcomes; `rescore_runs` tracks completion cardinality | Prefetch 2; crash-safe lease recovery (Scenario 11) |
| `RevisionPublished` | `scoring.revision.published` | `results.projection` | `scans-scoring` | `results-reader` | v1 | Monotonic `publication_pointer` update + cache invalidation; full rebuild via `/api/results/replay` | Prefetch 1; durable `.retry` queue confirmed before ack; inbox deduplicated (Scenario 18) |
| `PublicationScheduleUpdated` | `scoring.schedule.updated` | `results.projection` | `scans-scoring` | `results-reader` | v1 | Idempotent upsert of `publication_schedule` without exposing any draft marks | Prefetch 1; invalidates `res:status` cache only (Scenario 19) |
