import crypto from 'node:crypto';
import type { EventEnvelope } from '@pariksha/contracts';
import type { Clock } from '@pariksha/clock';
import type { ServiceTelemetry } from '@pariksha/tracing';
import type { BrokerClient } from './broker.js';
import type { ServiceDb, SqlExecutor } from './db.js';

export const OUTBOX_INBOX_SQL = `
CREATE TABLE IF NOT EXISTS outbox_events (
  event_id TEXT PRIMARY KEY,
  routing_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  schema_version INTEGER NOT NULL,
  producer TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  aggregate_version INTEGER NOT NULL,
  correlation_id TEXT NOT NULL,
  causation_id TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ NULL,
  broker_message_id TEXT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_outbox_unpublished ON outbox_events (created_at) WHERE published_at IS NULL;

CREATE TABLE IF NOT EXISTS inbox_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  aggregate_version INTEGER NOT NULL,
  correlation_id TEXT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS aggregate_versions (
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  last_version INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (aggregate_type, aggregate_id)
);

CREATE TABLE IF NOT EXISTS stale_or_conflicting_events (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  incoming_version INTEGER NOT NULL,
  current_version INTEGER NOT NULL,
  reason TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

export async function enqueueOutbox<T extends Record<string, unknown>>(
  tx: SqlExecutor,
  routingKey: string,
  envelope: EventEnvelope<T>
): Promise<void> {
  await tx.query(
    `INSERT INTO outbox_events (
      event_id, routing_key, event_type, schema_version, producer,
      aggregate_id, aggregate_version, correlation_id, causation_id,
      occurred_at, payload_json
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)`,
    [
      envelope.eventId,
      routingKey,
      envelope.eventType,
      envelope.schemaVersion,
      envelope.producer,
      envelope.aggregateId,
      envelope.aggregateVersion,
      envelope.correlationId,
      envelope.causationId,
      envelope.occurredAt,
      JSON.stringify(envelope.payload),
    ]
  );
}

export function buildEnvelope<T extends Record<string, unknown>>(params: {
  eventType: string;
  schemaVersion?: number;
  producer: string;
  aggregateId: string;
  aggregateVersion: number;
  correlationId: string;
  causationId?: string;
  clock: Clock;
  payload: T;
  eventId?: string;
}): EventEnvelope<T> {
  const eventId = params.eventId || `evt-${crypto.randomUUID()}`;
  return {
    eventId,
    eventType: params.eventType,
    schemaVersion: params.schemaVersion ?? 1,
    occurredAt: params.clock.nowIso(),
    producer: params.producer,
    aggregateId: params.aggregateId,
    aggregateVersion: params.aggregateVersion,
    correlationId: params.correlationId,
    causationId: params.causationId || eventId,
    payload: params.payload,
  };
}

export class OutboxRelay {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly db: ServiceDb,
    private readonly broker: BrokerClient,
    private readonly telemetry: ServiceTelemetry
  ) {}

  start(intervalMs = 200): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.flushOnce();
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async flushOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let count = 0;
    try {
      const pending = await this.db.query<{
        event_id: string;
        routing_key: string;
        event_type: string;
        schema_version: number;
        producer: string;
        aggregate_id: string;
        aggregate_version: number;
        correlation_id: string;
        causation_id: string;
        occurred_at: string;
        payload_json: Record<string, unknown>;
      }>(
        `SELECT * FROM outbox_events WHERE published_at IS NULL ORDER BY created_at ASC LIMIT 50`
      );

      for (const row of pending.rows) {
        try {
          const envelope: EventEnvelope = {
            eventId: row.event_id,
            eventType: row.event_type,
            schemaVersion: row.schema_version,
            occurredAt: row.occurred_at,
            producer: row.producer,
            aggregateId: row.aggregate_id,
            aggregateVersion: row.aggregate_version,
            correlationId: row.correlation_id,
            causationId: row.causation_id,
            payload: row.payload_json,
          };
          const msgId = await this.broker.publish(row.routing_key, envelope);
          await this.db.query(
            `UPDATE outbox_events SET published_at = NOW(), broker_message_id = $2, attempts = attempts + 1 WHERE event_id = $1`,
            [row.event_id, msgId]
          );
          this.telemetry.inc('outbox.published');
          count += 1;
        } catch (err) {
          await this.db.query(
            `UPDATE outbox_events SET attempts = attempts + 1 WHERE event_id = $1`,
            [row.event_id]
          );
          this.telemetry.inc('outbox.publish_error');
          this.telemetry.log('warn', row.correlation_id, `Outbox publish failed for ${row.event_type}`, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    } finally {
      this.running = false;
    }
    return count;
  }
}

export async function processInboxIdempotently(
  db: ServiceDb,
  telemetry: ServiceTelemetry,
  envelope: EventEnvelope,
  aggregateType: string | null,
  handler: (tx: SqlExecutor) => Promise<void>
): Promise<'processed' | 'duplicate' | 'stale'> {
  return db.transaction(async (tx) => {
    const inserted = await tx.query<{ event_id: string }>(
      `INSERT INTO inbox_events (event_id, event_type, aggregate_id, aggregate_version, correlation_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [
        envelope.eventId,
        envelope.eventType,
        envelope.aggregateId,
        envelope.aggregateVersion,
        envelope.correlationId,
      ]
    );

    if (inserted.rows.length === 0) {
      telemetry.inc('inbox.duplicate_suppressed');
      telemetry.log('info', envelope.correlationId, `Duplicate event suppressed: ${envelope.eventType}`, {
        eventId: envelope.eventId,
      });
      return 'duplicate';
    }

    if (aggregateType) {
      const current = await tx.query<{ last_version: number }>(
        `SELECT last_version FROM aggregate_versions WHERE aggregate_type = $1 AND aggregate_id = $2`,
        [aggregateType, envelope.aggregateId]
      );
      const currentVersion = current.rows[0]?.last_version ?? 0;
      if (envelope.aggregateVersion <= currentVersion) {
        telemetry.inc('inbox.stale_suppressed');
        await tx.query(
          `INSERT INTO stale_or_conflicting_events (id, event_id, event_type, aggregate_id, incoming_version, current_version, reason, payload_json)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
          [
            `stale-${crypto.randomUUID()}`,
            envelope.eventId,
            envelope.eventType,
            envelope.aggregateId,
            envelope.aggregateVersion,
            currentVersion,
            'stale_aggregate_version',
            JSON.stringify(envelope.payload),
          ]
        );
        return 'stale';
      }
      await tx.query(
        `INSERT INTO aggregate_versions (aggregate_type, aggregate_id, last_version, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (aggregate_type, aggregate_id) DO UPDATE SET last_version = $3, updated_at = NOW()`,
        [aggregateType, envelope.aggregateId, envelope.aggregateVersion]
      );
    }

    await handler(tx);
    telemetry.inc('inbox.processed');
    return 'processed';
  });
}
