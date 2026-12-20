import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import {
  DEFAULT_EXAM_ID,
  DEPARTMENTS,
  QUEUES,
  SHIFTS,
  buildServiceUrl,
  formatError,
  resolveRuntimeKey,
  signHmacPayload,
  parseApplicationEligibleEvent,
} from '@pariksha/contracts';
import { createServiceClock } from '@pariksha/clock';
import { ServiceTelemetry, correlationMiddleware } from '@pariksha/tracing';
import {
  OutboxRelay,
  buildEnvelope,
  createBrokerClient,
  createObjectStoreClient,
  createServiceDb,
  enqueueOutbox,
  processInboxIdempotently,
  requireAuth,
  requireInternalAuth,
  requireRole,
  requireTestControls,
  type SqlExecutor,
} from '@pariksha/infra';
import {
  computeNormalisedMerit,
  scoreSheetDeterministic,
  type KeyQuestionItem,
  type QuestionOutcome,
} from './scoring-math.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.SCORING_PORT || 4003);
const getSimulatorsUrl = () => process.env.SIMULATORS_URL || 'http://127.0.0.1:4005';
const DEPT_SECRET = resolveRuntimeKey('DEPT_HMAC_SECRET');

const clock = createServiceClock();
const telemetry = new ServiceTelemetry('scans-scoring');

const db = await createServiceDb({
  serviceName: 'scans-scoring',
  databaseUrl: process.env.SCORING_DATABASE_URL,
});
await db.runMigrations(path.resolve(__dirname, '../migrations'));

const broker = createBrokerClient();
await broker.assertTopology().catch(() => undefined);
const objectStore = createObjectStoreClient();
const outboxRelay = new OutboxRelay(db, broker, telemetry);
if (!process.env.VERCEL) {
  outboxRelay.start(200);
}

// Consume admissions eligible roster so scans-scoring has DOB & name locally without querying admissions_db
if (!process.env.VERCEL) {
await broker.consume(
  QUEUES.ADMISSIONS_EVENTS,
  async (msg) => {
    if (msg.envelope.eventType === 'ApplicationEligible') {
      const p = parseApplicationEligibleEvent(msg.envelope.payload);
      await processInboxIdempotently(db, telemetry, msg.envelope, 'roster_candidate', async (tx) => {
        await tx.query(
          `INSERT INTO candidate_roster (candidate_id, full_name, date_of_birth)
           VALUES ($1,$2,$3)
           ON CONFLICT (candidate_id) DO UPDATE SET full_name = EXCLUDED.full_name, date_of_birth = EXCLUDED.date_of_birth`,
          [p.candidateId, p.fullName, p.dateOfBirth]
        );
      });
    }
  },
  { prefetch: 4, consumerId: 'scans-scoring-roster' }
);
}

async function getLatestKeyMap(exec: SqlExecutor = db) {
  const keys = await exec.query<{
    paper_id: string;
    key_version: number;
    stage: string;
    items_json: KeyQuestionItem[];
    reason: string;
    created_at: string;
  }>(`SELECT * FROM answer_keys ORDER BY paper_id ASC, key_version DESC`);
  const latest = new Map<string, (typeof keys.rows)[number]>();
  for (const row of keys.rows) {
    if (!latest.has(row.paper_id)) {
      latest.set(row.paper_id, row);
    }
  }
  return latest;
}

async function computeReleaseGate(scheduledReleaseAt?: string | null) {
  await clock.sync?.();
  const holdReasons: string[] = [];

  const pendingReviews = await db.query<{ c: string }>(
    `SELECT COUNT(*)::text AS c FROM sheet_reviews WHERE status = 'PENDING'`
  );
  const reviewCount = Number(pendingReviews.rows[0]?.c || 0);
  if (reviewCount > 0) {
    holdReasons.push(`${reviewCount} sheet${reviewCount === 1 ? '' : 's'} still need review.`);
  }

  const quarantinedBatches = await db.query<{ c: string }>(
    `SELECT COUNT(*)::text AS c FROM scan_batches WHERE status = 'QUARANTINED'`
  );
  const qBatchCount = Number(quarantinedBatches.rows[0]?.c || 0);
  if (qBatchCount > 0) {
    holdReasons.push(`${qBatchCount} scan batch${qBatchCount === 1 ? ' is' : 'es are'} quarantined.`);
  }

  const intakeBatches = await db.query<{ c: string }>(
    `SELECT COUNT(*)::text AS c FROM scan_batches WHERE status = 'QUEUED_FOR_INTAKE'`
  );
  const intakeCount = Number(intakeBatches.rows[0]?.c || 0);
  if (intakeCount > 0) {
    holdReasons.push(`${intakeCount} scan batch${intakeCount === 1 ? ' is' : 'es are'} still in intake processing.`);
  }

  const heldSheets = await db.query<{ c: string }>(
    `SELECT COUNT(*)::text AS c FROM logical_sheets WHERE status = 'HELD_ATTENDANCE'`
  );
  const heldCount = Number(heldSheets.rows[0]?.c || 0);
  if (heldCount > 0) {
    holdReasons.push(`${heldCount} sheet${heldCount === 1 ? '' : 's'} withheld for attendance conflict.`);
  }

  const pendingJobs = await db.query<{ c: string }>(
    `SELECT COUNT(*)::text AS c FROM scoring_jobs WHERE status = 'PENDING'`
  );
  const pendingJobCount = Number(pendingJobs.rows[0]?.c || 0);
  if (pendingJobCount > 0) {
    holdReasons.push(`${pendingJobCount} scoring job${pendingJobCount === 1 ? '' : 's'} still pending.`);
  }

  const runningRescores = await db.query<{ c: string }>(
    `SELECT COUNT(*)::text AS c FROM rescore_runs WHERE status = 'RUNNING'`
  );
  if (Number(runningRescores.rows[0]?.c || 0) > 0) {
    holdReasons.push('A key revision rescoring run is still in progress.');
  }

  const sheets = await db.query<{
    logical_sheet_id: string;
    candidate_id: string;
    shift_id: string;
    paper_id: string;
    extraction_version: number;
  }>(`SELECT logical_sheet_id, candidate_id, shift_id, paper_id, extraction_version FROM logical_sheets WHERE status IN ('ACCEPTED', 'RESOLVED')`);

  if (sheets.rows.length === 0) {
    holdReasons.push('No accepted answer sheets are ready for publication.');
  }

  const latestKeys = await getLatestKeyMap();
  const usedPapers = new Set(sheets.rows.map((s) => s.paper_id));
  for (const paperId of usedPapers) {
    const k = latestKeys.get(paperId);
    if (!k) {
      holdReasons.push(`No answer key registered for ${paperId}.`);
    } else if (k.stage !== 'FINAL') {
      holdReasons.push(`Answer key for ${paperId} (v${k.key_version}) is still PROVISIONAL, not FINAL.`);
    }
  }

  // Verify every accepted sheet has a score under the latest key version
  let missingScores = 0;
  for (const s of sheets.rows) {
    const k = latestKeys.get(s.paper_id);
    if (!k) continue;
    const sc = await db.query(
      `SELECT score_id FROM score_records WHERE logical_sheet_id = $1 AND key_version = $2 AND extraction_version = $3`,
      [s.logical_sheet_id, k.key_version, s.extraction_version]
    );
    if (sc.rows.length === 0) missingScores++;
  }
  if (missingScores > 0) {
    holdReasons.push(`${missingScores} accepted sheet${missingScores === 1 ? '' : 's'} not yet scored against final keys.`);
  }

  if (scheduledReleaseAt && clock.epochMs() < new Date(scheduledReleaseAt).getTime()) {
    holdReasons.push(`Scheduled release time (${scheduledReleaseAt}) has not been reached.`);
  }

  return {
    ready: holdReasons.length === 0,
    holdReasons,
    acceptedSheetCount: sheets.rows.length,
    pendingReviewCount: reviewCount,
    pendingJobCount,
  };
}

const app: express.Express = express();
app.use(cors());
app.use(express.json({ limit: '25mb' }));
app.use(correlationMiddleware(telemetry));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'scans-scoring' });
});

// Candidate roster registration helper (for seeded/direct runs)
app.post('/api/scoring/roster', requireAuth, requireRole('CONTROLLER', 'SYSTEM'), async (req, res) => {
  const candidates = (req.body?.candidates || []) as Array<{
    candidateId: string;
    fullName: string;
    dateOfBirth: string;
  }>;
  await db.transaction(async (tx) => {
    for (const c of candidates) {
      await tx.query(
        `INSERT INTO candidate_roster (candidate_id, full_name, date_of_birth)
         VALUES ($1,$2,$3) ON CONFLICT (candidate_id) DO UPDATE SET full_name = EXCLUDED.full_name, date_of_birth = EXCLUDED.date_of_birth`,
        [c.candidateId, c.fullName, c.dateOfBirth]
      );
    }
  });
  res.json({ ok: true, count: candidates.length });
});

// Scan batch registration, chunked upload, status & commit (Scenario 7)
app.post('/api/scans/batches', requireAuth, requireRole('SCAN_HUB', 'CONTROLLER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const { batchId, hubId, declaredSize, declaredSha256, totalParts, manifest } = req.body as {
    batchId: string;
    hubId: string;
    declaredSize: number;
    declaredSha256: string;
    totalParts: number;
    manifest: Array<{ candidateId: string; shiftId: string; paperId: string }>;
  };

  if (req.session!.role === 'SCAN_HUB' && req.session!.hubId !== hubId) {
    res.status(403).json(formatError('FORBIDDEN', 'Hub may only manage its own batches', req.correlationId));
    return;
  }

  const existing = await db.query<{ batch_id: string; declared_sha256: string; status: string }>(
    `SELECT batch_id, declared_sha256, status FROM scan_batches WHERE batch_id = $1`,
    [batchId]
  );

  if (existing.rows.length > 0) {
    const b = existing.rows[0];
    if (b.declared_sha256 !== declaredSha256) {
      // Conflicting digest under the same batch ID -> quarantine!
      await db.query(
        `UPDATE scan_batches SET status = 'QUARANTINED', quarantine_reason = $2 WHERE batch_id = $1`,
        [batchId, `Conflicting batch digest: existing=${b.declared_sha256}, incoming=${declaredSha256}`]
      );
      res.status(409).json(
        formatError('BATCH_DIGEST_CONFLICT', 'Conflicting digest under existing batch ID; quarantined for review.', req.correlationId)
      );
      return;
    }
    const parts = await db.query<{ part_index: number; byte_size: number; sha256: string }>(
      `SELECT part_index, byte_size, sha256 FROM scan_batch_parts WHERE batch_id = $1 ORDER BY part_index ASC`,
      [batchId]
    );
    res.json({
      batchId,
      status: b.status,
      resumed: true,
      ackedParts: parts.rows.map((p) => p.part_index),
      ackedBytes: parts.rows.reduce((s, p) => s + p.byte_size, 0),
    });
    return;
  }

  await db.query(
    `INSERT INTO scan_batches (batch_id, hub_id, declared_size, declared_sha256, total_parts, manifest_json, status, created_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,'UPLOADING',$7)`,
    [batchId, hubId, declaredSize, declaredSha256, totalParts, JSON.stringify(manifest || []), clock.nowIso()]
  );

  res.status(201).json({
    batchId,
    status: 'UPLOADING',
    ackedParts: [],
    ackedBytes: 0,
  });
});

app.get('/api/scans/batches/:batchId/status', requireAuth, requireRole('SCAN_HUB', 'CONTROLLER', 'REVIEWER', 'PUBLISHER', 'SYSTEM'), async (req, res) => {
  const bRes = await db.query<{
    batch_id: string;
    hub_id: string;
    declared_size: number;
    declared_sha256: string;
    total_parts: number;
    status: string;
    quarantine_reason: string | null;
    run_id: string | null;
  }>(`SELECT * FROM scan_batches WHERE batch_id = $1`, [req.params.batchId]);
  if (bRes.rows.length === 0) {
    res.status(404).json(formatError('NOT_FOUND', 'Batch not found', req.correlationId));
    return;
  }
  const b = bRes.rows[0];
  if (req.session!.role === 'SCAN_HUB' && req.session!.hubId !== b.hub_id) {
    res.status(403).json(formatError('FORBIDDEN', 'Cannot view another hub batch', req.correlationId));
    return;
  }
  const parts = await db.query<{ part_index: number; byte_size: number; sha256: string }>(
    `SELECT part_index, byte_size, sha256 FROM scan_batch_parts WHERE batch_id = $1 ORDER BY part_index ASC`,
    [b.batch_id]
  );
  res.json({
    batchId: b.batch_id,
    hubId: b.hub_id,
    status: b.status,
    quarantineReason: b.quarantine_reason,
    runId: b.run_id,
    totalParts: b.total_parts,
    declaredSize: b.declared_size,
    ackedParts: parts.rows.map((p) => p.part_index),
    ackedBytes: parts.rows.reduce((s, p) => s + p.byte_size, 0),
  });
});

app.put('/api/scans/batches/:batchId/parts/:partIndex', requireAuth, requireRole('SCAN_HUB', 'CONTROLLER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const batchId = req.params.batchId;
  const partIndex = Number(req.params.partIndex);
  const { contentBase64, sha256 } = req.body as { contentBase64: string; sha256: string };

  const bRes = await db.query<{ hub_id: string; status: string }>(`SELECT hub_id, status FROM scan_batches WHERE batch_id = $1`, [batchId]);
  if (bRes.rows.length === 0) {
    res.status(404).json(formatError('NOT_FOUND', 'Batch not found', req.correlationId));
    return;
  }
  if (req.session!.role === 'SCAN_HUB' && req.session!.hubId !== bRes.rows[0].hub_id) {
    res.status(403).json(formatError('FORBIDDEN', 'Cannot upload to another hub batch', req.correlationId));
    return;
  }

  const buf = Buffer.from(contentBase64, 'base64');
  const actualSha = crypto.createHash('sha256').update(buf).digest('hex');
  if (sha256 && actualSha !== sha256) {
    res.status(400).json(formatError('PART_CHECKSUM_MISMATCH', 'Uploaded part SHA-256 mismatch', req.correlationId));
    return;
  }

  const key = `scans/${bRes.rows[0].hub_id}/${batchId}/part-${partIndex}.bin`;
  await objectStore.putObject(key, buf, 'application/octet-stream');

  await db.query(
    `INSERT INTO scan_batch_parts (batch_id, part_index, byte_size, sha256, object_key, uploaded_at)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (batch_id, part_index) DO UPDATE SET byte_size = EXCLUDED.byte_size, sha256 = EXCLUDED.sha256, object_key = EXCLUDED.object_key`,
    [batchId, partIndex, buf.length, actualSha, key, clock.nowIso()]
  );

  res.json({ batchId, partIndex, byteSize: buf.length, sha256: actualSha, acknowledged: true });
});

app.post('/api/scans/batches/:batchId/commit', requireAuth, requireRole('SCAN_HUB', 'CONTROLLER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const batchId = String(req.params.batchId);
  const bRes = await db.query<{
    batch_id: string;
    hub_id: string;
    declared_size: number;
    declared_sha256: string;
    total_parts: number;
    status: string;
    run_id: string | null;
  }>(`SELECT * FROM scan_batches WHERE batch_id = $1`, [batchId]);
  if (bRes.rows.length === 0) {
    res.status(404).json(formatError('NOT_FOUND', 'Batch not found', req.correlationId));
    return;
  }
  const batch = bRes.rows[0];
  if (req.session!.role === 'SCAN_HUB' && req.session!.hubId !== batch.hub_id) {
    res.status(403).json(formatError('FORBIDDEN', 'Cannot commit another hub batch', req.correlationId));
    return;
  }
  if (batch.status === 'ACCEPTED') {
    res.json({ batchId, status: 'ACCEPTED', runId: batch.run_id, idempotentReplay: true });
    return;
  }
  if (batch.status === 'QUARANTINED') {
    res.status(409).json(formatError('BATCH_QUARANTINED', 'Batch is quarantined and cannot be committed', req.correlationId));
    return;
  }

  const parts = await db.query<{ part_index: number; object_key: string }>(
    `SELECT part_index, object_key FROM scan_batch_parts WHERE batch_id = $1 ORDER BY part_index ASC`,
    [batchId]
  );
  if (parts.rows.length !== batch.total_parts) {
    res.status(409).json(
      formatError(
        'INCOMPLETE_PARTS',
        `Missing parts: uploaded ${parts.rows.length} of ${batch.total_parts}`,
        req.correlationId,
        { ackedParts: parts.rows.map((p) => p.part_index) }
      )
    );
    return;
  }

  const runId = batch.run_id || `INTAKE-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  await db.transaction(async (tx) => {
    await tx.query(`UPDATE scan_batches SET status = 'QUEUED_FOR_INTAKE', run_id = $2 WHERE batch_id = $1`, [
      batchId,
      runId,
    ]);
    await enqueueOutbox(
      tx,
      'scans.intake',
      buildEnvelope({
        eventType: 'ScanBatchCommitRequested',
        producer: 'scans-scoring',
        aggregateId: batchId,
        aggregateVersion: 1,
        correlationId: req.correlationId,
        clock,
        payload: { batchId, hubId: batch.hub_id, runId },
      })
    );
  });

  await outboxRelay.flushOnce();
  res.status(202).json({ batchId, status: 'QUEUED_FOR_INTAKE', runId });
});

app.get('/api/scans/overview', requireAuth, requireRole('SCAN_HUB', 'REVIEWER', 'CONTROLLER', 'PUBLISHER', 'SYSTEM'), async (req, res) => {
  const batches =
    req.session!.role === 'SCAN_HUB'
      ? await db.query(`SELECT * FROM scan_batches WHERE hub_id = $1 ORDER BY created_at DESC`, [req.session!.hubId])
      : await db.query(`SELECT * FROM scan_batches ORDER BY created_at DESC`);
  const reviews = await db.query(`SELECT * FROM sheet_reviews ORDER BY created_at DESC`);
  const sheets = await db.query(`SELECT logical_sheet_id, candidate_id, shift_id, paper_id, batch_id, hub_id, image_sha256, status, accepted_at FROM logical_sheets ORDER BY accepted_at DESC`);
  res.json({ batches: batches.rows, reviews: reviews.rows, sheets: sheets.rows });
});

// Internal endpoint for scoring-worker to fetch batch parts & commit intake results
app.get('/internal/scans/batches/:batchId/bundle', requireInternalAuth, async (req, res) => {
  const bRes = await db.query(`SELECT * FROM scan_batches WHERE batch_id = $1`, [req.params.batchId]);
  if (bRes.rows.length === 0) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  const parts = await db.query(`SELECT * FROM scan_batch_parts WHERE batch_id = $1 ORDER BY part_index ASC`, [
    req.params.batchId,
  ]);
  res.json({ batch: bRes.rows[0], parts: parts.rows });
});

app.post('/internal/scans/batches/:batchId/intake-result', requireInternalAuth, async (req, res) => {
  await clock.sync?.();
  const batchId = req.params.batchId;
  const {
    status,
    quarantineReason,
    assembledObjectKey,
    items,
  } = req.body as {
    status: 'ACCEPTED' | 'QUARANTINED';
    quarantineReason?: string;
    assembledObjectKey?: string;
    items: Array<{
      candidateId: string;
      shiftId: string;
      paperId: string;
      imageObjectKey: string;
      imageSha256: string;
      answers: Array<string | null> | null;
      issueType?: 'UNREADABLE' | 'CORRUPT';
      issueDetail?: string;
    }>;
  };

  const bRes = await db.query<{ hub_id: string }>(`SELECT hub_id FROM scan_batches WHERE batch_id = $1`, [batchId]);
  if (bRes.rows.length === 0) {
    res.status(404).json({ error: 'Batch not found' });
    return;
  }
  const hubId = bRes.rows[0].hub_id;
  const latestKeys = await getLatestKeyMap();

  await db.transaction(async (tx) => {
    if (status === 'QUARANTINED') {
      await tx.query(
        `UPDATE scan_batches SET status = 'QUARANTINED', quarantine_reason = $2 WHERE batch_id = $1`,
        [batchId, quarantineReason || 'Assembled batch digest mismatch']
      );
      return;
    }

    await tx.query(
      `UPDATE scan_batches SET status = 'ACCEPTED', assembled_object_key = $2, accepted_at = $3 WHERE batch_id = $1`,
      [batchId, assembledObjectKey || null, clock.nowIso()]
    );

    for (const item of items) {
      if (item.issueType) {
        await tx.query(
          `INSERT INTO sheet_reviews (
            review_id, batch_id, hub_id, candidate_id, shift_id, paper_id, issue_type,
            original_object_key, image_sha256, detail, status, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'PENDING',$11)`,
          [
            `REV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
            batchId,
            hubId,
            item.candidateId,
            item.shiftId,
            item.paperId,
            item.issueType,
            item.imageObjectKey,
            item.imageSha256,
            item.issueDetail || `Sheet flagged as ${item.issueType}`,
            clock.nowIso(),
          ]
        );
        continue;
      }

      // Check same bytes claimed under a different candidate
      const sameBytesOtherCand = await tx.query<{ candidate_id: string }>(
        `SELECT candidate_id FROM logical_sheets WHERE image_sha256 = $1 AND candidate_id <> $2 LIMIT 1`,
        [item.imageSha256, item.candidateId]
      );
      if (sameBytesOtherCand.rows.length > 0) {
        await tx.query(
          `INSERT INTO sheet_reviews (
            review_id, batch_id, hub_id, candidate_id, shift_id, paper_id, issue_type,
            original_object_key, image_sha256, detail, status, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,'IDENTITY_CONFLICT',$7,$8,$9,'PENDING',$10)`,
          [
            `REV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
            batchId,
            hubId,
            item.candidateId,
            item.shiftId,
            item.paperId,
            item.imageObjectKey,
            item.imageSha256,
            `Identical scan bytes already recorded for ${sameBytesOtherCand.rows[0].candidate_id}`,
            clock.nowIso(),
          ]
        );
        continue;
      }

      // Check existing logical sheet for (candidateId, shiftId, paperId)
      const existingSheet = await tx.query<{ logical_sheet_id: string; image_sha256: string }>(
        `SELECT logical_sheet_id, image_sha256 FROM logical_sheets WHERE candidate_id = $1 AND shift_id = $2 AND paper_id = $3`,
        [item.candidateId, item.shiftId, item.paperId]
      );
      if (existingSheet.rows.length > 0) {
        const ex = existingSheet.rows[0];
        if (ex.image_sha256 === item.imageSha256) {
          // Repeated file from another batch/hub: deduplicate silently without creating a second scoring job!
          telemetry.inc('scans.duplicate_sheet_deduplicated');
          continue;
        }
        // Conflicting digest for same logical sheet -> quarantine for review!
        await tx.query(
          `INSERT INTO sheet_reviews (
            review_id, batch_id, hub_id, candidate_id, shift_id, paper_id, issue_type,
            original_object_key, image_sha256, detail, status, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,'CONFLICT_DIGEST',$7,$8,$9,'PENDING',$10)`,
          [
            `REV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
            batchId,
            hubId,
            item.candidateId,
            item.shiftId,
            item.paperId,
            item.imageObjectKey,
            item.imageSha256,
            `Conflicting sheet digest: existing=${ex.image_sha256}, incoming=${item.imageSha256}`,
            clock.nowIso(),
          ]
        );
        continue;
      }

      // Check attendance
      const att = await tx.query<{ status: string }>(
        `SELECT status FROM attendance_records WHERE candidate_id = $1 AND shift_id = $2`,
        [item.candidateId, item.shiftId]
      );
      const isAbsent = att.rows[0]?.status === 'ABSENT';
      const logicalSheetId = `SHEET-${item.candidateId}-${item.shiftId}`;
      const sheetStatus = isAbsent ? 'HELD_ATTENDANCE' : 'ACCEPTED';

      await tx.query(
        `INSERT INTO logical_sheets (
          logical_sheet_id, candidate_id, shift_id, paper_id, batch_id, hub_id,
          image_object_key, image_sha256, extraction_version, answers_json, status, accepted_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9::jsonb,$10,$11)`,
        [
          logicalSheetId,
          item.candidateId,
          item.shiftId,
          item.paperId,
          batchId,
          hubId,
          item.imageObjectKey,
          item.imageSha256,
          JSON.stringify(item.answers || []),
          sheetStatus,
          clock.nowIso(),
        ]
      );

      if (isAbsent) {
        await tx.query(
          `INSERT INTO sheet_reviews (
            review_id, batch_id, hub_id, candidate_id, shift_id, paper_id, issue_type,
            original_object_key, image_sha256, detail, status, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,'ATTENDANCE_ABSENT_HOLD',$7,$8,$9,'PENDING',$10)`,
          [
            `REV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
            batchId,
            hubId,
            item.candidateId,
            item.shiftId,
            item.paperId,
            item.imageObjectKey,
            item.imageSha256,
            `Attendance record marks ${item.candidateId} ABSENT in ${item.shiftId}; scoring withheld.`,
            clock.nowIso(),
          ]
        );
        continue;
      }

      const key = latestKeys.get(item.paperId);
      if (key) {
        const jobId = `sjob-${logicalSheetId}-k${key.key_version}`;
        await tx.query(
          `INSERT INTO scoring_jobs (job_id, logical_sheet_id, candidate_id, shift_id, paper_id, key_version, status)
           VALUES ($1,$2,$3,$4,$5,$6,'PENDING') ON CONFLICT (job_id) DO NOTHING`,
          [jobId, logicalSheetId, item.candidateId, item.shiftId, item.paperId, key.key_version]
        );
        await enqueueOutbox(
          tx,
          'scoring.compute',
          buildEnvelope({
            eventType: 'SheetAccepted',
            producer: 'scans-scoring',
            aggregateId: logicalSheetId,
            aggregateVersion: 1,
            correlationId: req.correlationId,
            clock,
            payload: {
              jobId,
              logicalSheetId,
              candidateId: item.candidateId,
              shiftId: item.shiftId,
              paperId: item.paperId,
              keyVersion: key.key_version,
              extractionVersion: 1,
              scoringAlgorithmVersion: 1,
            },
          })
        );
      }
    }
  });

  await outboxRelay.flushOnce();
  res.json({ ok: true });
});

// Sheet review resolution (Reviewer role)
app.post('/api/reviews/:reviewId/resolve', requireAuth, requireRole('REVIEWER', 'CONTROLLER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const { decision, reason, answers } = req.body as {
    decision: 'ACCEPT' | 'REJECT';
    reason: string;
    answers?: Array<string | null>;
  };
  if (!reason?.trim() || !['ACCEPT', 'REJECT'].includes(decision)) {
    res.status(400).json(formatError('VALIDATION_ERROR', 'Decision (ACCEPT/REJECT) and reason are required', req.correlationId));
    return;
  }

  const revRes = await db.query<{
    review_id: string;
    batch_id: string;
    hub_id: string;
    candidate_id: string;
    shift_id: string;
    paper_id: string;
    original_object_key: string;
    image_sha256: string;
    status: string;
  }>(`SELECT * FROM sheet_reviews WHERE review_id = $1`, [req.params.reviewId]);
  if (revRes.rows.length === 0) {
    res.status(404).json(formatError('NOT_FOUND', 'Review item not found', req.correlationId));
    return;
  }
  const rev = revRes.rows[0];
  const latestKeys = await getLatestKeyMap();

  await db.transaction(async (tx) => {
    await tx.query(
      `UPDATE sheet_reviews
       SET status = $2, resolved_by = $3, resolution_reason = $4, resolved_at = $5
       WHERE review_id = $1`,
      [
        rev.review_id,
        decision === 'ACCEPT' ? 'RESOLVED_ACCEPTED' : 'RESOLVED_REJECTED',
        req.session!.userId,
        reason.trim(),
        clock.nowIso(),
      ]
    );

    if (decision === 'ACCEPT' && rev.candidate_id && rev.shift_id && rev.paper_id) {
      const logicalSheetId = `SHEET-${rev.candidate_id}-${rev.shift_id}`;
      const existing = await tx.query<{ extraction_version: number; answers_json: Array<string | null> }>(
        `SELECT extraction_version, answers_json FROM logical_sheets WHERE logical_sheet_id = $1`,
        [logicalSheetId]
      );
      const nextExtVer = (existing.rows[0]?.extraction_version ?? 0) + 1;
      const finalAnswers = answers || existing.rows[0]?.answers_json || Array(150).fill(null);

      await tx.query(
        `INSERT INTO logical_sheets (
          logical_sheet_id, candidate_id, shift_id, paper_id, batch_id, hub_id,
          image_object_key, image_sha256, extraction_version, answers_json, status, accepted_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,'RESOLVED',$11)
        ON CONFLICT (candidate_id, shift_id, paper_id) DO UPDATE SET
          extraction_version = $9, answers_json = $10::jsonb, status = 'RESOLVED'`,
        [
          logicalSheetId,
          rev.candidate_id,
          rev.shift_id,
          rev.paper_id,
          rev.batch_id,
          rev.hub_id,
          rev.original_object_key,
          rev.image_sha256,
          nextExtVer,
          JSON.stringify(finalAnswers),
          clock.nowIso(),
        ]
      );

      const key = latestKeys.get(rev.paper_id);
      if (key) {
        const jobId = `sjob-${logicalSheetId}-e${nextExtVer}-k${key.key_version}`;
        await tx.query(
          `INSERT INTO scoring_jobs (job_id, logical_sheet_id, candidate_id, shift_id, paper_id, key_version, status)
           VALUES ($1,$2,$3,$4,$5,$6,'PENDING') ON CONFLICT (job_id) DO NOTHING`,
          [jobId, logicalSheetId, rev.candidate_id, rev.shift_id, rev.paper_id, key.key_version]
        );
        await enqueueOutbox(
          tx,
          'scoring.compute',
          buildEnvelope({
            eventType: 'SheetAccepted',
            producer: 'scans-scoring',
            aggregateId: logicalSheetId,
            aggregateVersion: nextExtVer,
            correlationId: req.correlationId,
            clock,
            payload: {
              jobId,
              logicalSheetId,
              candidateId: rev.candidate_id,
              shiftId: rev.shift_id,
              paperId: rev.paper_id,
              keyVersion: key.key_version,
              extractionVersion: nextExtVer,
              scoringAlgorithmVersion: 1,
            },
          })
        );
      }
    }
  });

  await outboxRelay.flushOnce();
  res.json({ ok: true, reviewId: rev.review_id, decision });
});

// Versioned attendance updates (Scenario 15)
app.post('/api/attendance', requireAuth, requireRole('CONTROLLER', 'SCAN_HUB', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const { candidateId, shiftId, attendanceVersion, status } = req.body as {
    candidateId: string;
    shiftId: string;
    attendanceVersion: number;
    status: 'PRESENT' | 'ABSENT';
  };

  const out = await db.transaction(async (tx) => {
    const curr = await tx.query<{ attendance_version: number; status: string }>(
      `SELECT attendance_version, status FROM attendance_records WHERE candidate_id = $1 AND shift_id = $2`,
      [candidateId, shiftId]
    );
    if (curr.rows.length > 0 && attendanceVersion <= curr.rows[0].attendance_version) {
      telemetry.inc('attendance.stale_ignored');
      return { ignoredStale: true, currentVersion: curr.rows[0].attendance_version };
    }

    await tx.query(
      `INSERT INTO attendance_records (candidate_id, shift_id, attendance_version, status, updated_at)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (candidate_id, shift_id) DO UPDATE SET attendance_version = $3, status = $4, updated_at = $5`,
      [candidateId, shiftId, attendanceVersion, status, clock.nowIso()]
    );

    if (status === 'ABSENT') {
      const sheetRes = await tx.query<{
        logical_sheet_id: string;
        batch_id: string;
        hub_id: string;
        paper_id: string;
        image_object_key: string;
        image_sha256: string;
      }>(`SELECT * FROM logical_sheets WHERE candidate_id = $1 AND shift_id = $2`, [candidateId, shiftId]);

      if (sheetRes.rows.length > 0) {
        const s = sheetRes.rows[0];
        await tx.query(`UPDATE logical_sheets SET status = 'HELD_ATTENDANCE' WHERE logical_sheet_id = $1`, [
          s.logical_sheet_id,
        ]);
        await tx.query(
          `INSERT INTO sheet_reviews (
            review_id, batch_id, hub_id, candidate_id, shift_id, paper_id, issue_type,
            original_object_key, image_sha256, detail, status, created_at
          ) VALUES ($1,$2,$3,$4,$5,$6,'ATTENDANCE_ABSENT_HOLD',$7,$8,$9,'PENDING',$10)`,
          [
            `REV-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
            s.batch_id,
            s.hub_id,
            candidateId,
            shiftId,
            s.paper_id,
            s.image_object_key,
            s.image_sha256,
            `Late attendance v${attendanceVersion} marked ${candidateId} ABSENT; scoring withheld pending resolution.`,
            clock.nowIso(),
          ]
        );
      }
    }
    return { ignoredStale: false, attendanceVersion, status };
  });

  res.json(out);
});

// Answer keys management + automatic rescoring job dispatch (Scenario 10 & 11)
app.post('/api/keys', requireAuth, requireRole('EXPERT', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const { paperId, stage, items, reason } = req.body as {
    paperId: string;
    stage: 'PROVISIONAL' | 'FINAL';
    items: KeyQuestionItem[];
    reason: string;
  };
  if (!paperId || !Array.isArray(items) || items.length !== 150 || !reason?.trim()) {
    res.status(400).json(formatError('VALIDATION_ERROR', 'Provide paperId, 150 key items, stage and reason', req.correlationId));
    return;
  }

  const out = await db.transaction(async (tx) => {
    const maxV = await tx.query<{ max_v: number | null }>(
      `SELECT MAX(key_version) AS max_v FROM answer_keys WHERE paper_id = $1`,
      [paperId]
    );
    const keyVersion = (maxV.rows[0]?.max_v ?? 0) + 1;
    await tx.query(
      `INSERT INTO answer_keys (paper_id, key_version, stage, items_json, reason, created_by, created_at)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)`,
      [paperId, keyVersion, stage, JSON.stringify(items), reason.trim(), req.session!.userId, clock.nowIso()]
    );

    // Queue rescoring for all accepted/resolved sheets of this paperId
    const sheets = await tx.query<{
      logical_sheet_id: string;
      candidate_id: string;
      shift_id: string;
      paper_id: string;
      extraction_version: number;
    }>(
      `SELECT logical_sheet_id, candidate_id, shift_id, paper_id, extraction_version
       FROM logical_sheets WHERE paper_id = $1 AND status IN ('ACCEPTED', 'RESOLVED')
       ORDER BY candidate_id ASC`,
      [paperId]
    );

    const runId = `RESCORE-${paperId}-K${keyVersion}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
    if (sheets.rows.length > 0) {
      await tx.query(
        `INSERT INTO rescore_runs (run_id, paper_id, key_version, total_jobs, completed_jobs, status, created_at)
         VALUES ($1,$2,$3,$4,0,'RUNNING',$5)`,
        [runId, paperId, keyVersion, sheets.rows.length, clock.nowIso()]
      );

      for (const s of sheets.rows) {
        const jobId = `sjob-${s.logical_sheet_id}-e${s.extraction_version}-k${keyVersion}`;
        await tx.query(
          `INSERT INTO scoring_jobs (job_id, run_id, logical_sheet_id, candidate_id, shift_id, paper_id, key_version, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'PENDING') ON CONFLICT (job_id) DO NOTHING`,
          [jobId, runId, s.logical_sheet_id, s.candidate_id, s.shift_id, s.paper_id, keyVersion]
        );
        await enqueueOutbox(
          tx,
          'scoring.compute',
          buildEnvelope({
            eventType: 'RescoreRequested',
            producer: 'scans-scoring',
            aggregateId: s.logical_sheet_id,
            aggregateVersion: keyVersion,
            correlationId: req.correlationId,
            clock,
            payload: {
              jobId,
              runId,
              logicalSheetId: s.logical_sheet_id,
              candidateId: s.candidate_id,
              shiftId: s.shift_id,
              paperId: s.paper_id,
              keyVersion,
              extractionVersion: s.extraction_version,
              scoringAlgorithmVersion: 1,
            },
          })
        );
      }
    }

    return { paperId, keyVersion, stage, rescoreRunId: sheets.rows.length > 0 ? runId : null, jobsQueued: sheets.rows.length };
  });

  await outboxRelay.flushOnce();
  res.status(201).json(out);
});

app.get('/api/keys', requireAuth, requireRole('EXPERT', 'PUBLISHER', 'CONTROLLER', 'HELPDESK', 'SYSTEM'), async (_req, res) => {
  const rows = await db.query(
    `SELECT paper_id, key_version, stage, reason, created_by, created_at, items_json FROM answer_keys ORDER BY paper_id ASC, key_version DESC`
  );
  res.json({ keys: rows.rows });
});

// Internal scoring worker endpoints
app.get('/internal/scoring/job-data', requireInternalAuth, async (req, res) => {
  const logicalSheetId = String(req.query.logicalSheetId || '');
  const paperId = String(req.query.paperId || '');
  const keyVersion = Number(req.query.keyVersion || 0);

  const sheetRes = await db.query<{
    logical_sheet_id: string;
    candidate_id: string;
    shift_id: string;
    paper_id: string;
    extraction_version: number;
    answers_json: Array<string | null>;
    status: string;
  }>(`SELECT * FROM logical_sheets WHERE logical_sheet_id = $1`, [logicalSheetId]);
  const keyRes = await db.query<{ items_json: KeyQuestionItem[] }>(
    `SELECT items_json FROM answer_keys WHERE paper_id = $1 AND key_version = $2`,
    [paperId, keyVersion]
  );

  if (sheetRes.rows.length === 0 || keyRes.rows.length === 0) {
    res.status(404).json({ error: 'Sheet or key not found' });
    return;
  }
  res.json({ sheet: sheetRes.rows[0], keyItems: keyRes.rows[0].items_json });
});

app.post('/internal/scoring/commit', requireInternalAuth, async (req, res) => {
  await clock.sync?.();
  const {
    jobId,
    runId,
    logicalSheetId,
    candidateId,
    shiftId,
    paperId,
    extractionVersion,
    keyVersion,
    scoringAlgorithmVersion,
    rawUnits,
    wrongCount,
    outcomes,
  } = req.body as {
    jobId: string;
    runId?: string;
    logicalSheetId: string;
    candidateId: string;
    shiftId: string;
    paperId: string;
    extractionVersion: number;
    keyVersion: number;
    scoringAlgorithmVersion: number;
    rawUnits: number;
    wrongCount: number;
    outcomes: QuestionOutcome[];
  };

  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO score_records (
        score_id, logical_sheet_id, candidate_id, shift_id, paper_id,
        extraction_version, key_version, scoring_algorithm_version,
        raw_units, wrong_count, question_outcomes_json, computed_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
      ON CONFLICT (logical_sheet_id, extraction_version, paper_id, key_version, scoring_algorithm_version) DO NOTHING`,
      [
        `SCR-${crypto.randomUUID().slice(0, 10).toUpperCase()}`,
        logicalSheetId,
        candidateId,
        shiftId,
        paperId,
        extractionVersion,
        keyVersion,
        scoringAlgorithmVersion,
        rawUnits,
        wrongCount,
        JSON.stringify(outcomes),
        clock.nowIso(),
      ]
    );

    const jobUpd = await tx.query<{ status: string }>(
      `UPDATE scoring_jobs SET status = 'COMPLETED', completed_at = $2
       WHERE job_id = $1 AND status <> 'COMPLETED' RETURNING status`,
      [jobId, clock.nowIso()]
    );

    if (runId && jobUpd.rows.length > 0) {
      await tx.query(
        `UPDATE rescore_runs
         SET completed_jobs = (SELECT COUNT(*) FROM scoring_jobs WHERE run_id = $1 AND status = 'COMPLETED')
         WHERE run_id = $1`,
        [runId]
      );
      await tx.query(
        `UPDATE rescore_runs
         SET status = 'COMPLETED', completed_at = $2
         WHERE run_id = $1 AND completed_jobs >= total_jobs`,
        [runId, clock.nowIso()]
      );
    }
  });

  res.json({ ok: true });
});

app.get('/api/scoring/overview', requireAuth, requireRole('EXPERT', 'PUBLISHER', 'CONTROLLER', 'REVIEWER', 'HELPDESK', 'SYSTEM'), async (_req, res) => {
  const sched =
    (
      await db.query<{ scheduled_release_at: string | null; label: string; is_demo_seed: boolean }>(
        `SELECT * FROM publication_schedule WHERE exam_id = $1`,
        [DEFAULT_EXAM_ID]
      )
    ).rows[0] || null;
  const gate = await computeReleaseGate(sched?.scheduled_release_at || null);
  const rescoreRuns = await db.query(`SELECT * FROM rescore_runs ORDER BY created_at DESC LIMIT 10`);
  const revisions = await db.query(
    `SELECT revision_number, revision_id, status, reason, scheduled_release_at, published_at, is_demo_seed, merit_digest, overall_mean, overall_std_dev, stats_json, key_versions_json
     FROM result_revisions ORDER BY revision_number DESC`
  );
  const holds = await db.query(`SELECT * FROM publication_holds ORDER BY attempted_at DESC LIMIT 10`);
  const notifications = await db.query(`SELECT channel, status, COUNT(*)::text AS count FROM notification_intents GROUP BY channel, status`);
  const deptUpdates = await db.query(`SELECT department_id, delivery_status, COUNT(*)::text AS count FROM department_updates GROUP BY department_id, delivery_status`);
  res.json({
    gate,
    schedule: sched,
    rescoreRuns: rescoreRuns.rows,
    revisions: revisions.rows,
    holds: holds.rows,
    notifications: notifications.rows,
    departmentDeliveries: deptUpdates.rows,
  });
});

// Publication schedule, stage & release (Scenarios 10, 12, 13, 14, 18, 19)
app.get('/api/publication/gate', requireAuth, requireRole('PUBLISHER', 'CONTROLLER', 'EXPERT', 'SYSTEM'), async (req, res) => {
  const sched = (await db.query<{ scheduled_release_at: string | null }>(`SELECT scheduled_release_at FROM publication_schedule WHERE exam_id = $1`, [DEFAULT_EXAM_ID])).rows[0];
  const scheduledReleaseAt =
    typeof req.query.scheduledReleaseAt === 'string'
      ? req.query.scheduledReleaseAt
      : sched?.scheduled_release_at || null;
  const gate = await computeReleaseGate(scheduledReleaseAt);
  res.json({ ...gate, scheduledReleaseAt });
});

app.post('/api/publication/schedule', requireAuth, requireRole('PUBLISHER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.(true);
  const { scheduledReleaseAt, label = '', isDemoSeed = false } = req.body as {
    scheduledReleaseAt: string | null;
    label?: string;
    isDemoSeed?: boolean;
  };
  const nowIso = clock.nowIso();
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO publication_schedule (exam_id, scheduled_release_at, label, is_demo_seed, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (exam_id) DO UPDATE SET
         scheduled_release_at = EXCLUDED.scheduled_release_at,
         label = EXCLUDED.label,
         is_demo_seed = EXCLUDED.is_demo_seed,
         updated_by = EXCLUDED.updated_by,
         updated_at = EXCLUDED.updated_at`,
      [DEFAULT_EXAM_ID, scheduledReleaseAt, label, isDemoSeed, req.session!.userId, nowIso]
    );
    await enqueueOutbox(
      tx,
      'scoring.schedule.updated',
      buildEnvelope({
        eventType: 'PublicationScheduleUpdated',
        producer: 'scans-scoring',
        aggregateId: DEFAULT_EXAM_ID,
        aggregateVersion: Math.floor(clock.epochMs() / 1000),
        correlationId: req.correlationId,
        clock,
        payload: {
          examId: DEFAULT_EXAM_ID,
          scheduledReleaseAt,
          label,
          isDemoSeed,
          updatedAt: nowIso,
        },
      })
    );
  });
  await outboxRelay.flushOnce();
  res.json({ ok: true, scheduledReleaseAt, label, isDemoSeed });
});

async function computeCandidateSnapshotTx(tx: SqlExecutor, prevRev: { revision_number: number; key_versions_json: Record<string, number>; results_json: Array<{ candidateId: string; rawUnits: number; normalisedMarks: number }> } | null, nextRevNum: number, revisionId: string) {
  const latestKeys = await getLatestKeyMap(tx);
  const sheets = (
    await tx.query<{
      logical_sheet_id: string;
      candidate_id: string;
      shift_id: string;
      paper_id: string;
      extraction_version: number;
    }>(
      `SELECT logical_sheet_id, candidate_id, shift_id, paper_id, extraction_version
       FROM logical_sheets WHERE status IN ('ACCEPTED', 'RESOLVED') ORDER BY candidate_id ASC`
    )
  ).rows;

  const rosterRows = (await tx.query<{ candidate_id: string; full_name: string; date_of_birth: string }>(`SELECT * FROM candidate_roster`)).rows;
  const rosterMap = new Map(rosterRows.map((r) => [r.candidate_id, r]));

  const meritInputs = [];
  for (const s of sheets) {
    const k = latestKeys.get(s.paper_id)!;
    const sc = (
      await tx.query<{
        raw_units: number;
        wrong_count: number;
        question_outcomes_json: QuestionOutcome[];
      }>(
        `SELECT raw_units, wrong_count, question_outcomes_json
         FROM score_records WHERE logical_sheet_id = $1 AND key_version = $2 AND extraction_version = $3`,
        [s.logical_sheet_id, k.key_version, s.extraction_version]
      )
    ).rows[0];
    const r = rosterMap.get(s.candidate_id);
    meritInputs.push({
      candidateId: s.candidate_id,
      fullName: r?.full_name || s.candidate_id,
      dateOfBirth: r?.date_of_birth || '2000-01-01',
      shiftId: s.shift_id,
      paperId: s.paper_id,
      rawUnits: sc.raw_units,
      wrongCount: sc.wrong_count,
      outcomes: sc.question_outcomes_json,
    });
  }

  const merit = computeNormalisedMerit(meritInputs);
  const prevMap = new Map((prevRev?.results_json || []).map((r) => [r.candidateId, r]));

  const keyVersionsByShift: Record<string, number> = {};
  for (const sh of SHIFTS) {
    const k = latestKeys.get(sh.paperId);
    if (k) keyVersionsByShift[sh.shiftId] = k.key_version;
  }

  const postSlots: Array<{ departmentId: string; postId: string }> = [];
  for (const d of DEPARTMENTS) {
    for (let v = 0; v < d.vacancies; v++) {
      postSlots.push({ departmentId: d.departmentId, postId: d.posts[v % d.posts.length] });
    }
  }

  const outcomeMap = new Map(meritInputs.map((m) => [m.candidateId, m.outcomes]));
  const finalResults = [];
  for (let idx = 0; idx < merit.ranked.length; idx++) {
    const entry = merit.ranked[idx];
    const prev = prevMap.get(entry.candidateId) || null;
    const slot = idx < postSlots.length ? postSlots[idx] : null;
    const selectionToken = slot
      ? `SEL-${crypto
          .createHash('sha256')
          .update(`${revisionId}:${entry.candidateId}:${slot.postId}`)
          .digest('hex')
          .slice(0, 16)
          .toUpperCase()}`
      : null;

    let explanation = `Initial published score under Revision ${nextRevNum}.`;
    const affectedQuestions: number[] = [];

    if (prev) {
      const shiftMeta = SHIFTS.find((s) => s.shiftId === entry.shiftId)!;
      const prevKeyVer = prevRev!.key_versions_json[entry.shiftId];
      const currKeyVer = keyVersionsByShift[entry.shiftId];
      if (prevKeyVer && currKeyVer && prevKeyVer !== currKeyVer) {
        const oldKeyRow = (
          await tx.query<{ items_json: KeyQuestionItem[] }>(
            `SELECT items_json FROM answer_keys WHERE paper_id = $1 AND key_version = $2`,
            [shiftMeta.paperId, prevKeyVer]
          )
        ).rows[0];
        const newKeyRow = latestKeys.get(shiftMeta.paperId)!;
        if (oldKeyRow && newKeyRow) {
          for (let q = 0; q < 150; q++) {
            const o = oldKeyRow.items_json[q];
            const n = newKeyRow.items_json[q];
            if (
              o.dropped !== n.dropped ||
              JSON.stringify(o.correctChoices) !== JSON.stringify(n.correctChoices)
            ) {
              affectedQuestions.push(o.questionNumber);
            }
          }
        }
      }
      const rawChanged = prev.rawUnits !== entry.rawUnits;
      const normChanged = prev.normalisedMarks !== entry.normalisedMarks;
      const parts: string[] = [];
      if (affectedQuestions.length > 0) {
        parts.push(
          `Key updated for ${entry.shiftId} (${entry.paperId} v${prevKeyVer} -> v${currKeyVer}); changed/dropped question(s): ${affectedQuestions.join(', ')}.`
        );
      }
      if (rawChanged) {
        parts.push(`Raw marks changed from ${prev.rawUnits / 4} to ${entry.rawMarks}.`);
      } else {
        parts.push(`Raw marks remained ${entry.rawMarks}.`);
      }
      if (normChanged) {
        parts.push(
          `Normalised marks updated from ${prev.normalisedMarks} to ${entry.normalisedMarks} due to recomputed shift statistics across all shifts.`
        );
      }
      explanation = parts.join(' ');
    }

    const outcomes = outcomeMap.get(entry.candidateId) || [];
    finalResults.push({
      ...entry,
      priorRawUnits: prev ? prev.rawUnits : null,
      priorNormalisedMarks: prev ? prev.normalisedMarks : null,
      explanation,
      affectedQuestions,
      selectedPostId: slot?.postId || null,
      selectedDepartmentId: slot?.departmentId || null,
      selectionToken,
      droppedCount: outcomes.filter((o) => o.outcome === 'DROPPED').length,
    });
  }

  return { merit, keyVersionsByShift, finalResults };
}

app.post('/api/publication/stage', requireAuth, requireRole('PUBLISHER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.(true);
  const { reason, scheduledReleaseAt, isDemoSeed = false } = req.body as {
    reason: string;
    scheduledReleaseAt?: string;
    isDemoSeed?: boolean;
  };
  if (!reason?.trim()) {
    res.status(400).json(formatError('REASON_REQUIRED', 'Staging a revision requires a public reason', req.correlationId));
    return;
  }

  // Completeness check (ignoring scheduledReleaseAt because staging prepares the revision before release time)
  const gate = await computeReleaseGate(null);
  if (!gate.ready) {
    res.status(409).json(
      formatError('STAGE_BLOCKED', 'Cannot stage an incomplete revision.', req.correlationId, {
        holdReasons: gate.holdReasons,
      })
    );
    return;
  }

  const staged = await db.transaction(async (tx) => {
    const prevRev = (
      await tx.query<{
        revision_number: number;
        key_versions_json: Record<string, number>;
        results_json: Array<{ candidateId: string; rawUnits: number; normalisedMarks: number }>;
      }>(`SELECT revision_number, key_versions_json, results_json FROM result_revisions WHERE status = 'PUBLISHED' ORDER BY revision_number DESC LIMIT 1`)
    ).rows[0] || null;
    const nextRevNum = (prevRev?.revision_number ?? 0) + 1;
    const revisionId = `REV-${DEFAULT_EXAM_ID}-R${nextRevNum}`;

    const { merit, keyVersionsByShift, finalResults } = await computeCandidateSnapshotTx(
      tx,
      prevRev,
      nextRevNum,
      revisionId
    );

    const effectiveSchedule = scheduledReleaseAt || null;
    await tx.query(
      `INSERT INTO result_revisions (
        revision_number, revision_id, exam_id, status, reason, scheduled_release_at,
        published_at, published_by, is_demo_seed, key_versions_json, stats_json, overall_mean, overall_std_dev, merit_digest, results_json
      ) VALUES ($1,$2,$3,'STAGED',$4,$5,NULL,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13::jsonb)
      ON CONFLICT (revision_number) DO UPDATE SET
        reason = EXCLUDED.reason,
        scheduled_release_at = EXCLUDED.scheduled_release_at,
        is_demo_seed = EXCLUDED.is_demo_seed,
        key_versions_json = EXCLUDED.key_versions_json,
        stats_json = EXCLUDED.stats_json,
        overall_mean = EXCLUDED.overall_mean,
        overall_std_dev = EXCLUDED.overall_std_dev,
        merit_digest = EXCLUDED.merit_digest,
        results_json = EXCLUDED.results_json
      WHERE result_revisions.status = 'STAGED'`,
      [
        nextRevNum,
        revisionId,
        DEFAULT_EXAM_ID,
        reason.trim(),
        effectiveSchedule,
        req.session!.userId,
        isDemoSeed,
        JSON.stringify(keyVersionsByShift),
        JSON.stringify(merit.statsByShift),
        merit.overallMean,
        merit.overallStdDev,
        merit.meritDigest,
        JSON.stringify(finalResults),
      ]
    );

    if (effectiveSchedule) {
      const nowIso = clock.nowIso();
      await tx.query(
        `INSERT INTO publication_schedule (exam_id, scheduled_release_at, label, is_demo_seed, updated_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (exam_id) DO UPDATE SET
           scheduled_release_at = EXCLUDED.scheduled_release_at,
           label = EXCLUDED.label,
           is_demo_seed = EXCLUDED.is_demo_seed,
           updated_by = EXCLUDED.updated_by,
           updated_at = EXCLUDED.updated_at`,
        [DEFAULT_EXAM_ID, effectiveSchedule, reason.trim(), isDemoSeed, req.session!.userId, nowIso]
      );
      await enqueueOutbox(
        tx,
        'scoring.schedule.updated',
        buildEnvelope({
          eventType: 'PublicationScheduleUpdated',
          producer: 'scans-scoring',
          aggregateId: DEFAULT_EXAM_ID,
          aggregateVersion: Math.floor(clock.epochMs() / 1000),
          correlationId: req.correlationId,
          clock,
          payload: {
            examId: DEFAULT_EXAM_ID,
            scheduledReleaseAt: effectiveSchedule,
            label: reason.trim(),
            isDemoSeed,
            updatedAt: nowIso,
          },
        })
      );
    }

    return {
      revisionNumber: nextRevNum,
      revisionId,
      status: 'STAGED',
      scheduledReleaseAt: effectiveSchedule,
      meritDigest: merit.meritDigest,
      candidateCount: finalResults.length,
    };
  });

  await outboxRelay.flushOnce();
  res.status(201).json(staged);
});

app.post('/api/publication/release', requireAuth, requireRole('PUBLISHER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.(true);
  const { reason, scheduledReleaseAt, isDemoSeed = false } = req.body as {
    reason: string;
    scheduledReleaseAt?: string;
    isDemoSeed?: boolean;
  };
  if (!reason?.trim()) {
    res.status(400).json(formatError('REASON_REQUIRED', 'Publication or correction requires a public reason', req.correlationId));
    return;
  }

  const schedRow = (
    await db.query<{ scheduled_release_at: string | null; is_demo_seed: boolean }>(
      `SELECT scheduled_release_at, is_demo_seed FROM publication_schedule WHERE exam_id = $1`,
      [DEFAULT_EXAM_ID]
    )
  ).rows[0];
  const effectiveScheduledAt = scheduledReleaseAt ?? schedRow?.scheduled_release_at ?? null;
  const effectiveDemoFlag = Boolean(isDemoSeed || schedRow?.is_demo_seed);

  const gate = await computeReleaseGate(effectiveScheduledAt);
  if (!gate.ready) {
    await db.query(
      `INSERT INTO publication_holds (hold_id, attempted_at, reasons_json) VALUES ($1,$2,$3::jsonb)`,
      [`HOLD-${crypto.randomUUID().slice(0, 8).toUpperCase()}`, clock.nowIso(), JSON.stringify(gate.holdReasons)]
    );
    res.status(409).json(
      formatError('RELEASE_GATE_BLOCKED', 'Release blocked by completeness/time gate.', req.correlationId, {
        holdReasons: gate.holdReasons,
      })
    );
    return;
  }

  const published = await db.transaction(async (tx) => {
    const latestKeys = await getLatestKeyMap(tx);
    const prevRev = (
      await tx.query<{
        revision_number: number;
        key_versions_json: Record<string, number>;
        results_json: Array<{ candidateId: string; rawUnits: number; normalisedMarks: number }>;
      }>(`SELECT revision_number, key_versions_json, results_json FROM result_revisions WHERE status = 'PUBLISHED' ORDER BY revision_number DESC LIMIT 1`)
    ).rows[0] || null;
    const nextRevNum = (prevRev?.revision_number ?? 0) + 1;
    const revisionId = `REV-${DEFAULT_EXAM_ID}-R${nextRevNum}`;

    const keyVersionsByShift: Record<string, number> = {};
    for (const sh of SHIFTS) {
      const k = latestKeys.get(sh.paperId);
      if (k) keyVersionsByShift[sh.shiftId] = k.key_version;
    }

    // Check if an identical complete STAGED revision exists for nextRevNum
    const stagedRow = (
      await tx.query<{
        revision_number: number;
        revision_id: string;
        key_versions_json: Record<string, number>;
        stats_json: Record<string, { shiftId: string; count: number; mean: number; stdDev: number }>;
        overall_mean: number;
        overall_std_dev: number;
        merit_digest: string;
        results_json: Array<{
          candidateId: string;
          fullName: string;
          shiftId: string;
          paperId: string;
          rawUnits: number;
          rawMarks: number;
          wrongCount: number;
          normalisedMarks: number;
          rank: number;
          priorRawUnits: number | null;
          priorNormalisedMarks: number | null;
          explanation: string;
          affectedQuestions: number[];
          selectedPostId: string | null;
          selectedDepartmentId: string | null;
          selectionToken: string | null;
        }>;
      }>(`SELECT * FROM result_revisions WHERE revision_number = $1 AND status = 'STAGED'`, [nextRevNum])
    ).rows[0];

    const publishedAt = clock.nowIso();
    let finalStats: Record<string, { shiftId: string; count: number; mean: number; stdDev: number }>;
    let finalOverallMean: number;
    let finalOverallStdDev: number;
    let finalDigest: string;
    let finalResults: typeof stagedRow.results_json;

    if (stagedRow && JSON.stringify(stagedRow.key_versions_json) === JSON.stringify(keyVersionsByShift)) {
      // Promote the exact staged snapshot
      finalStats = stagedRow.stats_json;
      finalOverallMean = stagedRow.overall_mean;
      finalOverallStdDev = stagedRow.overall_std_dev;
      finalDigest = stagedRow.merit_digest;
      finalResults = stagedRow.results_json;

      await tx.query(
        `UPDATE result_revisions
         SET status = 'PUBLISHED', reason = $2, scheduled_release_at = $3, published_at = $4, published_by = $5, is_demo_seed = $6
         WHERE revision_number = $1`,
        [nextRevNum, reason.trim(), effectiveScheduledAt || publishedAt, publishedAt, req.session!.userId, effectiveDemoFlag]
      );
    } else {
      const computed = await computeCandidateSnapshotTx(tx, prevRev, nextRevNum, revisionId);
      finalStats = computed.merit.statsByShift;
      finalOverallMean = computed.merit.overallMean;
      finalOverallStdDev = computed.merit.overallStdDev;
      finalDigest = computed.merit.meritDigest;
      finalResults = computed.finalResults;

      await tx.query(
        `INSERT INTO result_revisions (
          revision_number, revision_id, exam_id, status, reason, scheduled_release_at,
          published_at, published_by, is_demo_seed, key_versions_json, stats_json, overall_mean, overall_std_dev, merit_digest, results_json
        ) VALUES ($1,$2,$3,'PUBLISHED',$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11,$12,$13,$14::jsonb)
        ON CONFLICT (revision_number) DO UPDATE SET
          status = 'PUBLISHED', reason = EXCLUDED.reason, scheduled_release_at = EXCLUDED.scheduled_release_at,
          published_at = EXCLUDED.published_at, published_by = EXCLUDED.published_by, is_demo_seed = EXCLUDED.is_demo_seed,
          key_versions_json = EXCLUDED.key_versions_json, stats_json = EXCLUDED.stats_json,
          overall_mean = EXCLUDED.overall_mean, overall_std_dev = EXCLUDED.overall_std_dev,
          merit_digest = EXCLUDED.merit_digest, results_json = EXCLUDED.results_json`,
        [
          nextRevNum,
          revisionId,
          DEFAULT_EXAM_ID,
          reason.trim(),
          effectiveScheduledAt || publishedAt,
          publishedAt,
          req.session!.userId,
          effectiveDemoFlag,
          JSON.stringify(keyVersionsByShift),
          JSON.stringify(finalStats),
          finalOverallMean,
          finalOverallStdDev,
          finalDigest,
          JSON.stringify(finalResults),
        ]
      );
    }

    // Clear active future schedule once published so next correction uses explicit schedule if set
    await tx.query(`DELETE FROM publication_schedule WHERE exam_id = $1`, [DEFAULT_EXAM_ID]);

    // Enqueue RevisionPublished for results-reader projection
    await enqueueOutbox(
      tx,
      'scoring.revision.published',
      buildEnvelope({
        eventType: 'RevisionPublished',
        producer: 'scans-scoring',
        aggregateId: DEFAULT_EXAM_ID,
        aggregateVersion: nextRevNum,
        correlationId: req.correlationId,
        clock,
        payload: {
          revisionNumber: nextRevNum,
          revisionId,
          examId: DEFAULT_EXAM_ID,
          publishedAt,
          reason: reason.trim(),
          keyVersionsByShift,
          statisticsByShift: finalStats,
          overallMean: finalOverallMean,
          overallStdDev: finalOverallStdDev,
          isDemoSeed: effectiveDemoFlag,
          meritDigest: finalDigest,
          results: finalResults,
        },
      })
    );

    // Create Department updates (one per department)
    for (const dept of DEPARTMENTS) {
      const deptSelections = finalResults
        .filter((r) => r.selectedDepartmentId === dept.departmentId)
        .map((r) => ({
          candidateId: r.candidateId,
          postId: r.selectedPostId,
          rank: r.rank,
          normalisedMarks: r.normalisedMarks,
          selectionToken: r.selectionToken,
        }));
      const evtId = `dept-${dept.departmentId}-rev${nextRevNum}`;
      const payload = {
        eventId: evtId,
        revisionNumber: nextRevNum,
        departmentId: dept.departmentId,
        occurredAt: publishedAt,
        selections: deptSelections,
      };
      await tx.query(
        `INSERT INTO department_updates (event_id, department_id, revision_number, occurred_at, payload_json, delivery_status)
         VALUES ($1,$2,$3,$4,$5::jsonb,'PENDING')`,
        [evtId, dept.departmentId, nextRevNum, publishedAt, JSON.stringify(payload)]
      );
    }

    return {
      revisionNumber: nextRevNum,
      revisionId,
      publishedAt,
      isDemoSeed: effectiveDemoFlag,
      meritDigest: finalDigest,
      candidateCount: finalResults.length,
      statsByShift: finalStats,
      overallMean: finalOverallMean,
      overallStdDev: finalOverallStdDev,
      results: finalResults,
    };
  });

  await outboxRelay.flushOnce();
  await deliverPendingDepartmentUpdates(req.correlationId).catch(() => undefined);

  res.status(201).json(published);
});

async function deliverPendingDepartmentUpdates(correlationId: string) {
  await clock.sync?.();
  const pending = await db.query<{
    seq_id: number;
    event_id: string;
    department_id: string;
    payload_json: Record<string, unknown>;
  }>(`SELECT seq_id, event_id, department_id, payload_json FROM department_updates WHERE delivery_status <> 'DELIVERED' ORDER BY seq_id ASC`);

  for (const row of pending.rows) {
    const raw = JSON.stringify(row.payload_json);
    const sig = signHmacPayload(raw, DEPT_SECRET);
    try {
      const res = await fetch(buildServiceUrl(getSimulatorsUrl(), `/department/${row.department_id}/webhook`), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-dept-signature': sig,
          'x-correlation-id': correlationId,
        },
        body: raw,
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) {
        await db.query(
          `UPDATE department_updates SET delivery_status = 'DELIVERED', attempts = attempts + 1, delivered_at = $2 WHERE seq_id = $1`,
          [row.seq_id, clock.nowIso()]
        );
      } else {
        await db.query(
          `UPDATE department_updates SET delivery_status = 'RETRYING', attempts = attempts + 1, last_error = $2 WHERE seq_id = $1`,
          [row.seq_id, `HTTP ${res.status}`]
        );
      }
    } catch (err) {
      await db.query(
        `UPDATE department_updates SET delivery_status = 'RETRYING', attempts = attempts + 1, last_error = $2 WHERE seq_id = $1`,
        [row.seq_id, err instanceof Error ? err.message : 'Network error']
      );
    }
  }
}

app.post('/api/departments/retry-delivery', requireAuth, requireRole('PUBLISHER', 'CONTROLLER', 'SYSTEM'), async (req, res) => {
  await deliverPendingDepartmentUpdates(req.correlationId);
  const rows = await db.query(`SELECT seq_id, event_id, department_id, revision_number, delivery_status, attempts, last_error, delivered_at FROM department_updates ORDER BY seq_id ASC`);
  res.json({ updates: rows.rows });
});

app.get('/api/departments/:departmentId/updates', requireAuth, requireRole('DEPARTMENT', 'PUBLISHER', 'SYSTEM'), async (req, res) => {
  const deptId = req.params.departmentId;
  if (req.session!.role === 'DEPARTMENT' && req.session!.departmentId !== deptId) {
    res.status(403).json(formatError('FORBIDDEN', 'Department may only pull its own authorised post updates', req.correlationId));
    return;
  }
  const cursor = Number(req.query.cursor || 0);
  const rows = await db.query<{
    seq_id: number;
    event_id: string;
    revision_number: number;
    department_id: string;
    occurred_at: string;
    payload_json: Record<string, unknown>;
  }>(
    `SELECT seq_id, event_id, revision_number, department_id, occurred_at, payload_json
     FROM department_updates WHERE department_id = $1 AND seq_id > $2 ORDER BY seq_id ASC`,
    [deptId, cursor]
  );
  const nextCursor = rows.rows.length > 0 ? rows.rows[rows.rows.length - 1].seq_id : cursor;
  res.json({
    departmentId: deptId,
    cursor,
    nextCursor,
    updates: rows.rows.map((r) => ({
      seqId: r.seq_id,
      eventId: r.event_id,
      revisionNumber: r.revision_number,
      departmentId: r.department_id,
      occurredAt: r.occurred_at,
      payload: r.payload_json,
    })),
  });
});

// Notification dispatch with SMS cap + WhatsApp fallback (Scenario 13)
app.post('/api/notifications/dispatch', requireAuth, requireRole('PUBLISHER', 'CONTROLLER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const revNum = req.body?.revisionNumber ? Number(req.body.revisionNumber) : null;
  const revRes = revNum
    ? await db.query<{ revision_number: number; results_json: Array<{ candidateId: string; normalisedMarks: number }> }>(
        `SELECT revision_number, results_json FROM result_revisions WHERE revision_number = $1`,
        [revNum]
      )
    : await db.query<{ revision_number: number; results_json: Array<{ candidateId: string; normalisedMarks: number }> }>(
        `SELECT revision_number, results_json FROM result_revisions WHERE status = 'PUBLISHED' ORDER BY revision_number DESC LIMIT 1`
      );

  if (revRes.rows.length === 0) {
    res.status(404).json(formatError('NO_PUBLISHED_REVISION', 'No published revision found', req.correlationId));
    return;
  }
  const rev = revRes.rows[0];
  let smsAccepted = 0;
  let whatsappFallback = 0;

  for (const r of rev.results_json) {
    const smsKey = `NOTIF:${rev.revision_number}:${r.candidateId}:SMS`;
    const existing = await db.query(`SELECT intent_id FROM notification_intents WHERE provider_idempotency_key = $1`, [smsKey]);
    if (existing.rows.length > 0) continue;

    const msgText = `ParikshaHub: Result Revision ${rev.revision_number} published. Normalised score: ${r.normalisedMarks}.`;
    const smsRes = await fetch(buildServiceUrl(getSimulatorsUrl(), '/messaging/send'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': req.correlationId },
      body: JSON.stringify({
        channel: 'SMS',
        providerIdempotencyKey: smsKey,
        candidateId: r.candidateId,
        revisionNumber: rev.revision_number,
        message: msgText,
      }),
    });

    if (smsRes.ok) {
      const ack = (await smsRes.json()) as { providerAckId: string };
      await db.query(
        `INSERT INTO notification_intents (intent_id, candidate_id, revision_number, channel, provider_idempotency_key, status, provider_ack_id, note, updated_at)
         VALUES ($1,$2,$3,'SMS',$4,'ACCEPTED',$5,$6,$7) ON CONFLICT DO NOTHING`,
        [
          `NTF-${crypto.randomUUID().slice(0, 8)}`,
          r.candidateId,
          rev.revision_number,
          smsKey,
          ack.providerAckId,
          'Provider accepted SMS (note: ack alone does not prove handset receipt)',
          clock.nowIso(),
        ]
      );
      smsAccepted++;
      continue;
    }

    // Rate-limited (429) or failed -> fall back to WhatsApp channel!
    const waKey = `NOTIF:${rev.revision_number}:${r.candidateId}:WHATSAPP`;
    const waRes = await fetch(buildServiceUrl(getSimulatorsUrl(), '/messaging/send'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': req.correlationId },
      body: JSON.stringify({
        channel: 'WHATSAPP',
        providerIdempotencyKey: waKey,
        candidateId: r.candidateId,
        revisionNumber: rev.revision_number,
        message: msgText,
      }),
    });
    const waBody = (await waRes.json().catch(() => ({}))) as { providerAckId?: string };
    await db.query(
      `INSERT INTO notification_intents (intent_id, candidate_id, revision_number, channel, provider_idempotency_key, status, provider_ack_id, note, updated_at)
       VALUES ($1,$2,$3,'WHATSAPP',$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,
      [
        `NTF-${crypto.randomUUID().slice(0, 8)}`,
        r.candidateId,
        rev.revision_number,
        waKey,
        waRes.ok ? 'FALLBACK_WHATSAPP' : 'FAILED',
        waBody.providerAckId || null,
        `SMS rate limited (${smsRes.status}); routed via simulated WhatsApp channel`,
        clock.nowIso(),
      ]
    );
    if (waRes.ok) whatsappFallback++;
  }

  res.json({ revisionNumber: rev.revision_number, total: rev.results_json.length, smsAccepted, whatsappFallback });
});

// Replay endpoint for Scenario 18 (rebuild results-reader projection from durable published history)
app.get('/internal/publication/history', requireInternalAuth, async (_req, res) => {
  const rows = await db.query(
    `SELECT revision_number, revision_id, exam_id, published_at, reason, is_demo_seed, key_versions_json, stats_json, overall_mean, overall_std_dev, merit_digest, results_json
     FROM result_revisions WHERE status = 'PUBLISHED' ORDER BY revision_number ASC`
  );
  res.json({ revisions: rows.rows });
});

app.get('/api/trace/:correlationId', requireAuth, async (req, res) => {
  res.json({
    service: 'scans-scoring',
    traces: telemetry.getTracesByCorrelation(String(req.params.correlationId)),
    counters: telemetry.getCounters(),
  });
});

app.post('/internal/test/reset', requireTestControls, async (_req, res) => {
  await db.transaction(async (tx) => {
    await tx.query(`DELETE FROM department_updates`);
    await tx.query(`DELETE FROM notification_intents`);
    await tx.query(`DELETE FROM publication_holds`);
    await tx.query(`DELETE FROM publication_schedule`);
    await tx.query(`DELETE FROM result_revisions`);
    await tx.query(`DELETE FROM scoring_jobs`);
    await tx.query(`DELETE FROM rescore_runs`);
    await tx.query(`DELETE FROM score_records`);
    await tx.query(`DELETE FROM answer_keys`);
    await tx.query(`DELETE FROM attendance_records`);
    await tx.query(`DELETE FROM sheet_reviews`);
    await tx.query(`DELETE FROM logical_sheets`);
    await tx.query(`DELETE FROM scan_batch_parts`);
    await tx.query(`DELETE FROM scan_batches`);
    await tx.query(`DELETE FROM candidate_roster`);
    await tx.query(`DELETE FROM outbox_events`);
    await tx.query(`DELETE FROM inbox_events`);
    await tx.query(`DELETE FROM aggregate_versions`);
    await tx.query(`DELETE FROM stale_or_conflicting_events`);
  });
  res.json({ ok: true });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    process.stdout.write(`scans-scoring listening on http://127.0.0.1:${PORT}\n`);
  });
}

export default app;
