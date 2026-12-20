import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import {
  DEFAULT_EXAM_ID,
  QUEUES,
  SHIFTS,
  formatError,
  parseApplicationEligibleEvent,
  PhotoUpdatedPayloadV1,
  signScopedDownloadToken,
  verifyScopedDownloadToken,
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
import { computeDeterministicAllocation, type AllocCandidateInput, type AllocSeatInput } from './allocator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ALLOCATION_PORT || 4002);

const clock = createServiceClock();
const telemetry = new ServiceTelemetry('allocation-cards');

const db = await createServiceDb({
  serviceName: 'allocation-cards',
  databaseUrl: process.env.ALLOCATION_DATABASE_URL,
});
await db.runMigrations(path.resolve(__dirname, '../migrations'));

const broker = createBrokerClient();
await broker.assertTopology().catch(() => undefined);
const objectStore = createObjectStoreClient();
const outboxRelay = new OutboxRelay(db, broker, telemetry);
if (!process.env.VERCEL) {
  outboxRelay.start(200);
}

interface EligibleCandidateRow {
  candidate_id: string;
  exam_id: string;
  full_name: string;
  date_of_birth: string;
  pref_1: string;
  pref_2: string;
  pref_3: string;
  needs_ground_floor: boolean;
  needs_scribe: boolean;
  photo_version: number;
  photo_object_key: string;
  submitted_at: string;
  source_version: number;
}

interface ActiveAllocationRow {
  candidate_id: string;
  run_id: string;
  assignment_version: number;
  centre_id: string;
  centre_name: string;
  district: string;
  shift_id: string;
  seat_id: string;
  seat_label: string;
  floor: number;
  scribe_allocated: boolean;
  preference_rank_matched: number;
  assigned_at: string;
}

interface AdmitCardRow {
  card_id: string;
  job_id: string;
  candidate_id: string;
  exam_id: string;
  assignment_version: number;
  photo_version: number;
  issuance_version: number;
  qr_token: string;
  pdf_object_key: string | null;
  pdf_sha256: string | null;
  status: 'QUEUED' | 'ISSUED' | 'SUPERSEDED' | 'STALE_IGNORED' | 'FAILED';
  is_current: boolean;
  urgent: boolean;
  created_at: string;
  issued_at: string | null;
}

async function enqueueCardGenerationTx(
  tx: SqlExecutor,
  params: {
    alloc: ActiveAllocationRow;
    cand: EligibleCandidateRow;
    urgent: boolean;
    correlationId: string;
  }
) {
  const maxIssuanceRes = await tx.query<{ max_v: number | null }>(
    `SELECT MAX(issuance_version) AS max_v FROM admit_cards WHERE candidate_id = $1`,
    [params.cand.candidate_id]
  );
  const issuanceVersion = (maxIssuanceRes.rows[0]?.max_v ?? 0) + 1;
  const cardId = `CARD-${params.cand.candidate_id}-V${issuanceVersion}`;
  const jobId = `cjob-${params.cand.candidate_id}-a${params.alloc.assignment_version}-p${params.cand.photo_version}-i${issuanceVersion}`;
  const qrToken = `QR-${crypto
    .createHash('sha256')
    .update(`${cardId}:${crypto.randomUUID()}`)
    .digest('hex')
    .slice(0, 20)
    .toUpperCase()}`;

  // Supersede previous current card immediately when new assignment/photo triggers reissue
  await tx.query(
    `UPDATE admit_cards SET is_current = FALSE, status = CASE WHEN status = 'ISSUED' THEN 'SUPERSEDED' ELSE status END
     WHERE candidate_id = $1 AND is_current = TRUE`,
    [params.cand.candidate_id]
  );

  await tx.query(
    `INSERT INTO admit_cards (
      card_id, job_id, candidate_id, exam_id, assignment_version, photo_version,
      issuance_version, qr_token, status, is_current, urgent, created_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'QUEUED',FALSE,$9,$10)`,
    [
      cardId,
      jobId,
      params.cand.candidate_id,
      params.cand.exam_id,
      params.alloc.assignment_version,
      params.cand.photo_version,
      issuanceVersion,
      qrToken,
      params.urgent,
      clock.nowIso(),
    ]
  );

  const routingKey = params.urgent ? 'cards.reissue.urgent' : 'cards.generate';
  await enqueueOutbox(
    tx,
    routingKey,
    buildEnvelope({
      eventType: params.urgent ? 'CardReissueUrgent' : 'CardGenerationRequested',
      producer: 'allocation-cards',
      aggregateId: params.cand.candidate_id,
      aggregateVersion: issuanceVersion,
      correlationId: params.correlationId,
      clock,
      payload: {
        jobId,
        candidateId: params.cand.candidate_id,
        examId: params.cand.exam_id,
        fullName: params.cand.full_name,
        assignmentVersion: params.alloc.assignment_version,
        photoVersion: params.cand.photo_version,
        photoObjectKey: params.cand.photo_object_key,
        issuanceVersion,
        centreId: params.alloc.centre_id,
        centreName: params.alloc.centre_name,
        district: params.alloc.district,
        shiftId: params.alloc.shift_id,
        seatLabel: params.alloc.seat_label,
        floor: params.alloc.floor,
        scribeAllocated: params.alloc.scribe_allocated,
        qrToken,
        urgent: params.urgent,
      },
    })
  );

  return { cardId, jobId, qrToken, issuanceVersion };
}

// Consume ApplicationEligible & PhotoUpdated from admissions-payments
if (!process.env.VERCEL) {
await broker.consume(
  QUEUES.ALLOCATION_EVENTS,
  async (msg) => {
    const env = msg.envelope;
    if (env.eventType === 'ApplicationEligible') {
      const p = parseApplicationEligibleEvent(env.payload);
      await processInboxIdempotently(db, telemetry, env, 'candidate_eligibility', async (tx) => {
        await tx.query(
          `INSERT INTO eligible_candidates (
            candidate_id, exam_id, full_name, date_of_birth, pref_1, pref_2, pref_3,
            needs_ground_floor, needs_scribe, photo_version, photo_object_key, submitted_at, source_version
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
          ON CONFLICT (candidate_id) DO UPDATE SET
            pref_1 = EXCLUDED.pref_1, pref_2 = EXCLUDED.pref_2, pref_3 = EXCLUDED.pref_3,
            needs_ground_floor = EXCLUDED.needs_ground_floor, needs_scribe = EXCLUDED.needs_scribe,
            photo_version = GREATEST(eligible_candidates.photo_version, EXCLUDED.photo_version),
            photo_object_key = CASE WHEN EXCLUDED.photo_version >= eligible_candidates.photo_version THEN EXCLUDED.photo_object_key ELSE eligible_candidates.photo_object_key END,
            source_version = EXCLUDED.source_version, updated_at = NOW()`,
          [
            p.candidateId,
            p.examId,
            p.fullName,
            p.dateOfBirth,
            p.districtPreferences[0],
            p.districtPreferences[1],
            p.districtPreferences[2],
            p.needsGroundFloor,
            p.needsScribe,
            p.photoVersion,
            p.photoObjectKey,
            p.submittedAt,
            env.aggregateVersion,
          ]
        );
      });
      return;
    }

    if (env.eventType === 'PhotoUpdated') {
      const p = PhotoUpdatedPayloadV1.parse(env.payload);
      await processInboxIdempotently(db, telemetry, env, 'candidate_eligibility', async (tx) => {
        const res = await tx.query<EligibleCandidateRow>(
          `UPDATE eligible_candidates
           SET photo_version = $2, photo_object_key = $3, source_version = $4, updated_at = NOW()
           WHERE candidate_id = $1 AND photo_version < $2
           RETURNING *`,
          [p.candidateId, p.photoVersion, p.photoObjectKey, env.aggregateVersion]
        );
        if (res.rows.length > 0) {
          const cand = res.rows[0];
          const allocRes = await tx.query<ActiveAllocationRow>(
            `SELECT * FROM active_allocations WHERE candidate_id = $1`,
            [p.candidateId]
          );
          if (allocRes.rows.length > 0) {
            await enqueueCardGenerationTx(tx, {
              alloc: allocRes.rows[0],
              cand,
              urgent: true,
              correlationId: env.correlationId,
            });
          }
        }
      });
      await outboxRelay.flushOnce();
    }
  },
  { prefetch: 4, consumerId: 'allocation-cards-inbox' }
);
}

const app: express.Express = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(correlationMiddleware(telemetry));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'allocation-cards' });
});

// Centre & seat inventory management
app.post('/api/allocation/centres', requireAuth, requireRole('CONTROLLER', 'SYSTEM'), async (req, res) => {
  const { centres } = req.body as {
    centres: Array<{
      centreId: string;
      name: string;
      district: string;
      groundSeatsPerShift: number;
      upperSeatsPerShift: number;
      scribeSeatsPerShift: number;
      shifts?: string[];
    }>;
  };
  if (!Array.isArray(centres) || centres.length === 0) {
    res.status(400).json(formatError('VALIDATION_ERROR', 'Provide centres array', req.correlationId));
    return;
  }

  let seatsCreated = 0;
  await db.transaction(async (tx) => {
    for (const c of centres) {
      await tx.query(
        `INSERT INTO centres (centre_id, name, district, cancelled) VALUES ($1,$2,$3,FALSE)
         ON CONFLICT (centre_id) DO UPDATE SET name = EXCLUDED.name, district = EXCLUDED.district`,
        [c.centreId, c.name, c.district]
      );
      const shiftIds = c.shifts && c.shifts.length > 0 ? c.shifts : SHIFTS.map((s) => s.shiftId);
      for (const shiftId of shiftIds) {
        let idx = 1;
        // Accessible ground-floor + scribe seats (reserved accessible pool)
        for (let i = 0; i < c.scribeSeatsPerShift; i++) {
          const seatId = `${c.centreId}-${shiftId}-ACC-${String(idx).padStart(3, '0')}`;
          await tx.query(
            `INSERT INTO seats (seat_id, centre_id, shift_id, seat_label, floor, is_ground_floor, supports_scribe, is_accessible_pool)
             VALUES ($1,$2,$3,$4,0,TRUE,TRUE,TRUE) ON CONFLICT (seat_id) DO NOTHING`,
            [seatId, c.centreId, shiftId, `GF-SCR-${idx}`]
          );
          idx++;
          seatsCreated++;
        }
        // Ground-floor accessible seats (without dedicated scribe)
        for (let i = 0; i < c.groundSeatsPerShift; i++) {
          const seatId = `${c.centreId}-${shiftId}-GF-${String(idx).padStart(3, '0')}`;
          await tx.query(
            `INSERT INTO seats (seat_id, centre_id, shift_id, seat_label, floor, is_ground_floor, supports_scribe, is_accessible_pool)
             VALUES ($1,$2,$3,$4,0,TRUE,FALSE,TRUE) ON CONFLICT (seat_id) DO NOTHING`,
            [seatId, c.centreId, shiftId, `GF-${idx}`]
          );
          idx++;
          seatsCreated++;
        }
        // General upper-floor seats
        for (let i = 0; i < c.upperSeatsPerShift; i++) {
          const seatId = `${c.centreId}-${shiftId}-GEN-${String(idx).padStart(3, '0')}`;
          await tx.query(
            `INSERT INTO seats (seat_id, centre_id, shift_id, seat_label, floor, is_ground_floor, supports_scribe, is_accessible_pool)
             VALUES ($1,$2,$3,$4,1,FALSE,FALSE,FALSE) ON CONFLICT (seat_id) DO NOTHING`,
            [seatId, c.centreId, shiftId, `F1-${idx}`]
          );
          idx++;
          seatsCreated++;
        }
      }
    }
  });

  res.status(201).json({ ok: true, centresCount: centres.length, seatsCreated });
});

app.get('/api/allocation/overview', requireAuth, requireRole('CONTROLLER', 'HELPDESK', 'PUBLISHER', 'SYSTEM'), async (_req, res) => {
  const centres = await db.query(`SELECT * FROM centres ORDER BY centre_id ASC`);
  const seatCounts = await db.query<{ centre_id: string; total: string; accessible: string }>(
    `SELECT centre_id, COUNT(*)::text AS total, SUM(CASE WHEN is_accessible_pool THEN 1 ELSE 0 END)::text AS accessible
     FROM seats GROUP BY centre_id`
  );
  const eligibleCount = await db.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM eligible_candidates`);
  const allocs = await db.query<ActiveAllocationRow>(`SELECT * FROM active_allocations ORDER BY candidate_id ASC`);
  const exceptions = await db.query(`SELECT * FROM allocation_exceptions ORDER BY candidate_id ASC`);
  const runs = await db.query(`SELECT * FROM allocation_runs ORDER BY created_at DESC LIMIT 10`);
  const snapshots = await db.query(`SELECT snapshot_id, exam_id, frozen_at, candidate_count, seat_count, input_digest FROM allocation_snapshots ORDER BY created_seq DESC LIMIT 10`);
  const cardStats = await db.query<{ status: string; c: string }>(
    `SELECT status, COUNT(*)::text AS c FROM admit_cards GROUP BY status`
  );

  const countMap = new Map(seatCounts.rows.map((r) => [r.centre_id, r]));
  res.json({
    eligibleCount: Number(eligibleCount.rows[0]?.c || 0),
    assignedCount: allocs.rows.length,
    exceptionCount: exceptions.rows.length,
    centres: centres.rows.map((c: Record<string, unknown>) => ({
      ...c,
      seatTotal: Number(countMap.get(String(c.centre_id))?.total || 0),
      accessibleSeatTotal: Number(countMap.get(String(c.centre_id))?.accessible || 0),
    })),
    assignments: allocs.rows,
    exceptions: exceptions.rows,
    runs: runs.rows,
    snapshots: snapshots.rows,
    cardStats: Object.fromEntries(cardStats.rows.map((r) => [r.status, Number(r.c)])),
  });
});

app.post('/api/allocation/freeze-snapshot', requireAuth, requireRole('CONTROLLER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const cands = await db.query<EligibleCandidateRow>(
    `SELECT * FROM eligible_candidates ORDER BY submitted_at ASC, candidate_id ASC`
  );
  const seats = await db.query<AllocSeatInput & { centre_name: string; centre_cancelled: boolean }>(
    `SELECT s.seat_id AS "seatId", s.centre_id AS "centreId", c.name AS "centreName", c.district,
            s.shift_id AS "shiftId", s.seat_label AS "seatLabel", s.floor,
            s.is_ground_floor AS "isGroundFloor", s.supports_scribe AS "supportsScribe",
            s.is_accessible_pool AS "isAccessiblePool", c.cancelled AS "centreCancelled"
     FROM seats s JOIN centres c ON c.centre_id = s.centre_id
     ORDER BY s.shift_id ASC, s.centre_id ASC, s.seat_id ASC`
  );

  const inputs = {
    candidates: cands.rows.map((c) => ({
      candidateId: c.candidate_id,
      fullName: c.full_name,
      pref1: c.pref_1,
      pref2: c.pref_2,
      pref3: c.pref_3,
      needsGroundFloor: c.needs_ground_floor,
      needsScribe: c.needs_scribe,
      submittedAt: c.submitted_at,
    })),
    seats: seats.rows,
  };
  const inputDigest = crypto.createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
  const snapshotId = `SNAP-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

  await db.query(
    `INSERT INTO allocation_snapshots (snapshot_id, exam_id, frozen_at, frozen_by, candidate_count, seat_count, inputs_json, input_digest)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
    [
      snapshotId,
      DEFAULT_EXAM_ID,
      clock.nowIso(),
      req.session!.userId,
      inputs.candidates.length,
      inputs.seats.length,
      JSON.stringify(inputs),
      inputDigest,
    ]
  );

  res.status(201).json({
    snapshotId,
    candidateCount: inputs.candidates.length,
    seatCount: inputs.seats.length,
    inputDigest,
  });
});

app.post('/api/allocation/run', requireAuth, requireRole('CONTROLLER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const snapshotId = String(req.body?.snapshotId || '');
  const dryRun = Boolean(req.body?.dryRun);

  let snapRow: { snapshot_id: string; inputs_json: { candidates: AllocCandidateInput[]; seats: AllocSeatInput[] } } | null = null;
  if (snapshotId) {
    const r = await db.query<{ snapshot_id: string; inputs_json: { candidates: AllocCandidateInput[]; seats: AllocSeatInput[] } }>(
      `SELECT snapshot_id, inputs_json FROM allocation_snapshots WHERE snapshot_id = $1`,
      [snapshotId]
    );
    snapRow = r.rows[0] || null;
  } else {
    const r = await db.query<{ snapshot_id: string; inputs_json: { candidates: AllocCandidateInput[]; seats: AllocSeatInput[] } }>(
      `SELECT snapshot_id, inputs_json FROM allocation_snapshots ORDER BY created_seq DESC LIMIT 1`
    );
    snapRow = r.rows[0] || null;
  }

  if (!snapRow) {
    res.status(400).json(formatError('NO_SNAPSHOT', 'Freeze an allocation input snapshot before running allocation', req.correlationId));
    return;
  }

  const plan = computeDeterministicAllocation(snapRow.inputs_json.candidates, snapRow.inputs_json.seats);
  const runId = `RUN-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;

  if (dryRun) {
    res.json({
      runId,
      snapshotId: snapRow.snapshot_id,
      dryRun: true,
      assignedCount: plan.assignments.length,
      exceptionCount: plan.exceptions.length,
      assignmentDigest: plan.assignmentDigest,
      assignments: plan.assignments,
      exceptions: plan.exceptions,
    });
    return;
  }

  const nowIso = clock.nowIso();
  await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO allocation_runs (run_id, snapshot_id, status, assigned_count, exception_count, assignment_digest, created_at, activated_at)
       VALUES ($1,$2,'ACTIVATED',$3,$4,$5,$6,$6)`,
      [runId, snapRow!.snapshot_id, plan.assignments.length, plan.exceptions.length, plan.assignmentDigest, nowIso]
    );

    await tx.query(`DELETE FROM active_allocations`);
    await tx.query(`DELETE FROM allocation_exceptions`);

    for (const a of plan.assignments) {
      await tx.query(
        `INSERT INTO active_allocations (
          candidate_id, run_id, assignment_version, centre_id, centre_name, district,
          shift_id, seat_id, seat_label, floor, scribe_allocated, preference_rank_matched, assigned_at
        ) VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          a.candidateId,
          runId,
          a.centreId,
          a.centreName,
          a.district,
          a.shiftId,
          a.seatId,
          a.seatLabel,
          a.floor,
          a.scribeAllocated,
          a.preferenceRankMatched,
          nowIso,
        ]
      );
      await enqueueOutbox(
        tx,
        'allocation.seat.assigned',
        buildEnvelope({
          eventType: 'SeatAssigned',
          producer: 'allocation-cards',
          aggregateId: a.candidateId,
          aggregateVersion: 1,
          correlationId: req.correlationId,
          clock,
          payload: {
            candidateId: a.candidateId,
            examId: DEFAULT_EXAM_ID,
            runId,
            assignmentVersion: 1,
            centreId: a.centreId,
            centreName: a.centreName,
            district: a.district,
            shiftId: a.shiftId,
            seatId: a.seatId,
            seatLabel: a.seatLabel,
            floor: a.floor,
            scribeAllocated: a.scribeAllocated,
            urgent: false,
          },
        })
      );
    }

    for (const ex of plan.exceptions) {
      await tx.query(
        `INSERT INTO allocation_exceptions (
          candidate_id, run_id, reason_code, reason_detail,
          needs_ground_floor, needs_scribe, pref_1, pref_2, pref_3, recorded_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          ex.candidateId,
          runId,
          ex.reasonCode,
          ex.reasonDetail,
          ex.needsGroundFloor,
          ex.needsScribe,
          ex.pref1,
          ex.pref2,
          ex.pref3,
          nowIso,
        ]
      );
    }
  });

  await outboxRelay.flushOnce();
  res.json({
    runId,
    snapshotId: snapRow.snapshot_id,
    assignedCount: plan.assignments.length,
    exceptionCount: plan.exceptions.length,
    assignmentDigest: plan.assignmentDigest,
    exceptions: plan.exceptions,
  });
});

// Centre cancellation preview & targeted replacement (Scenario 3)
app.post(
  '/api/allocation/centres/:centreId/preview-cancel',
  requireAuth,
  requireRole('CONTROLLER', 'SYSTEM'),
  async (req, res) => {
    const centreId = req.params.centreId;
    const affectedAllocs = await db.query<ActiveAllocationRow>(
      `SELECT * FROM active_allocations WHERE centre_id = $1 ORDER BY candidate_id ASC`,
      [centreId]
    );
    const unaffectedAllocs = await db.query<ActiveAllocationRow>(
      `SELECT * FROM active_allocations WHERE centre_id <> $1`,
      [centreId]
    );
    const occupiedKeys = new Set(unaffectedAllocs.rows.map((a) => `${a.shift_id}::${a.seat_id}`));

    const affectedIds = affectedAllocs.rows.map((a) => a.candidate_id);
    const cands =
      affectedIds.length > 0
        ? (
            await db.query<EligibleCandidateRow>(
              `SELECT * FROM eligible_candidates WHERE candidate_id = ANY($1::text[])`,
              [affectedIds]
            )
          ).rows
        : [];
    const seats = (
      await db.query<AllocSeatInput>(
        `SELECT s.seat_id AS "seatId", s.centre_id AS "centreId", c.name AS "centreName", c.district,
                s.shift_id AS "shiftId", s.seat_label AS "seatLabel", s.floor,
                s.is_ground_floor AS "isGroundFloor", s.supports_scribe AS "supportsScribe",
                s.is_accessible_pool AS "isAccessiblePool",
                (c.cancelled OR c.centre_id = $1) AS "centreCancelled"
         FROM seats s JOIN centres c ON c.centre_id = s.centre_id`,
        [centreId]
      )
    ).rows;

    const plan = computeDeterministicAllocation(
      cands.map((c) => ({
        candidateId: c.candidate_id,
        fullName: c.full_name,
        pref1: c.pref_1,
        pref2: c.pref_2,
        pref3: c.pref_3,
        needsGroundFloor: c.needs_ground_floor,
        needsScribe: c.needs_scribe,
        submittedAt: c.submitted_at,
      })),
      seats,
      occupiedKeys
    );

    res.json({
      centreId,
      affectedCount: affectedAllocs.rows.length,
      unaffectedCount: unaffectedAllocs.rows.length,
      replaceableCount: plan.assignments.length,
      displacedUnassignedCount: plan.exceptions.length,
      replacements: plan.assignments,
      displacedExceptions: plan.exceptions,
    });
  }
);

app.post(
  '/api/allocation/centres/:centreId/cancel',
  requireAuth,
  requireRole('CONTROLLER', 'SYSTEM'),
  async (req, res) => {
    await clock.sync?.();
    const centreId = req.params.centreId;
    const reason = String(req.body?.reason || '').trim();
    if (!reason) {
      res.status(400).json(formatError('REASON_REQUIRED', 'Centre cancellation requires an explicit reason', req.correlationId));
      return;
    }

    const result = await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE centres SET cancelled = TRUE, cancelled_reason = $2, cancelled_at = $3 WHERE centre_id = $1`,
        [centreId, reason, clock.nowIso()]
      );

      const affectedAllocs = await tx.query<ActiveAllocationRow>(
        `SELECT * FROM active_allocations WHERE centre_id = $1 ORDER BY candidate_id ASC`,
        [centreId]
      );
      const unaffectedAllocs = await tx.query<ActiveAllocationRow>(
        `SELECT * FROM active_allocations WHERE centre_id <> $1`,
        [centreId]
      );
      const occupiedKeys = new Set(unaffectedAllocs.rows.map((a) => `${a.shift_id}::${a.seat_id}`));
      const affectedIds = affectedAllocs.rows.map((a) => a.candidate_id);

      const cands =
        affectedIds.length > 0
          ? (
              await tx.query<EligibleCandidateRow>(
                `SELECT * FROM eligible_candidates WHERE candidate_id = ANY($1::text[])`,
                [affectedIds]
              )
            ).rows
          : [];
      const candMap = new Map(cands.map((c) => [c.candidate_id, c]));
      const oldAllocMap = new Map(affectedAllocs.rows.map((a) => [a.candidate_id, a]));

      const seats = (
        await tx.query<AllocSeatInput>(
          `SELECT s.seat_id AS "seatId", s.centre_id AS "centreId", c.name AS "centreName", c.district,
                  s.shift_id AS "shiftId", s.seat_label AS "seatLabel", s.floor,
                  s.is_ground_floor AS "isGroundFloor", s.supports_scribe AS "supportsScribe",
                  s.is_accessible_pool AS "isAccessiblePool", c.cancelled AS "centreCancelled"
           FROM seats s JOIN centres c ON c.centre_id = s.centre_id`
        )
      ).rows;

      const plan = computeDeterministicAllocation(
        cands.map((c) => ({
          candidateId: c.candidate_id,
          fullName: c.full_name,
          pref1: c.pref_1,
          pref2: c.pref_2,
          pref3: c.pref_3,
          needsGroundFloor: c.needs_ground_floor,
          needsScribe: c.needs_scribe,
          submittedAt: c.submitted_at,
        })),
        seats,
        occupiedKeys
      );

      // Remove only affected allocations; unaffected stay intact!
      await tx.query(`DELETE FROM active_allocations WHERE centre_id = $1`, [centreId]);

      const nowIso = clock.nowIso();
      let reissuedCount = 0;

      for (const a of plan.assignments) {
        const old = oldAllocMap.get(a.candidateId)!;
        const nextVersion = old.assignment_version + 1;
        const inserted = (
          await tx.query<ActiveAllocationRow>(
            `INSERT INTO active_allocations (
              candidate_id, run_id, assignment_version, centre_id, centre_name, district,
              shift_id, seat_id, seat_label, floor, scribe_allocated, preference_rank_matched, assigned_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
            [
              a.candidateId,
              old.run_id,
              nextVersion,
              a.centreId,
              a.centreName,
              a.district,
              a.shiftId,
              a.seatId,
              a.seatLabel,
              a.floor,
              a.scribeAllocated,
              a.preferenceRankMatched,
              nowIso,
            ]
          )
        ).rows[0];

        const cand = candMap.get(a.candidateId)!;
        await enqueueCardGenerationTx(tx, {
          alloc: inserted,
          cand,
          urgent: true,
          correlationId: req.correlationId,
        });
        reissuedCount++;
      }

      for (const ex of plan.exceptions) {
        // Supersede any old card for displaced candidate who could not be placed
        await tx.query(
          `UPDATE admit_cards SET is_current = FALSE, status = CASE WHEN status = 'ISSUED' THEN 'SUPERSEDED' ELSE status END
           WHERE candidate_id = $1 AND is_current = TRUE`,
          [ex.candidateId]
        );
        await tx.query(
          `INSERT INTO allocation_exceptions (
            candidate_id, run_id, reason_code, reason_detail,
            needs_ground_floor, needs_scribe, pref_1, pref_2, pref_3, recorded_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
          ON CONFLICT (candidate_id) DO UPDATE SET reason_code = EXCLUDED.reason_code, reason_detail = EXCLUDED.reason_detail, recorded_at = EXCLUDED.recorded_at`,
          [
            ex.candidateId,
            `CANCEL-${centreId}`,
            'CENTRE_CANCELLED_NO_REPLACEMENT',
            `Previous centre ${centreId} cancelled (${reason}). ${ex.reasonDetail}`,
            ex.needsGroundFloor,
            ex.needsScribe,
            ex.pref1,
            ex.pref2,
            ex.pref3,
            nowIso,
          ]
        );
      }

      return {
        centreId,
        reason,
        unaffectedRetained: unaffectedAllocs.rows.length,
        reassignedAndReissued: reissuedCount,
        displacedUnassigned: plan.exceptions.length,
      };
    });

    await outboxRelay.flushOnce();
    res.json(result);
  }
);

// Authorise bulk card generation
app.post('/api/allocation/cards/authorise', requireAuth, requireRole('CONTROLLER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const urgent = Boolean(req.body?.urgent);
  const enqueued: Array<{ candidateId: string; cardId: string; jobId: string }> = [];

  await db.transaction(async (tx) => {
    const allocs = await tx.query<ActiveAllocationRow>(`SELECT * FROM active_allocations ORDER BY candidate_id ASC`);
    const cands = await tx.query<EligibleCandidateRow>(`SELECT * FROM eligible_candidates`);
    const candMap = new Map(cands.rows.map((c) => [c.candidate_id, c]));

    for (const alloc of allocs.rows) {
      const cand = candMap.get(alloc.candidate_id);
      if (!cand) continue;

      const existingCurrent = await tx.query<AdmitCardRow>(
        `SELECT * FROM admit_cards
         WHERE candidate_id = $1 AND assignment_version = $2 AND photo_version = $3
           AND status IN ('QUEUED', 'ISSUED')`,
        [cand.candidate_id, alloc.assignment_version, cand.photo_version]
      );
      if (existingCurrent.rows.length > 0) continue;

      const created = await enqueueCardGenerationTx(tx, {
        alloc,
        cand,
        urgent,
        correlationId: req.correlationId,
      });
      enqueued.push({ candidateId: cand.candidate_id, cardId: created.cardId, jobId: created.jobId });
    }
  });

  await outboxRelay.flushOnce();
  res.status(202).json({
    enqueuedCount: enqueued.length,
    jobs: enqueued,
  });
});

// Internal worker commit endpoint for cards-worker (atomic version fence)
app.post('/internal/cards/commit', requireInternalAuth, async (req, res) => {
  await clock.sync?.();
  const { jobId, candidateId, assignmentVersion, photoVersion, pdfObjectKey, pdfSha256 } = req.body as {
    jobId: string;
    candidateId: string;
    assignmentVersion: number;
    photoVersion: number;
    pdfObjectKey: string;
    pdfSha256: string;
  };

  const out = await db.transaction(async (tx) => {
    const candRes = await tx.query<EligibleCandidateRow>(
      `SELECT * FROM eligible_candidates WHERE candidate_id = $1`,
      [candidateId]
    );
    const allocRes = await tx.query<ActiveAllocationRow>(
      `SELECT * FROM active_allocations WHERE candidate_id = $1`,
      [candidateId]
    );
    const cardRes = await tx.query<AdmitCardRow>(`SELECT * FROM admit_cards WHERE job_id = $1`, [jobId]);
    if (cardRes.rows.length === 0) {
      return { status: 'UNKNOWN_JOB' };
    }
    const card = cardRes.rows[0];
    if (card.status === 'ISSUED' && card.is_current) {
      return { status: 'ALREADY_ISSUED', card };
    }

    const cand = candRes.rows[0];
    const alloc = allocRes.rows[0];
    if (!cand || !alloc || alloc.assignment_version !== assignmentVersion || cand.photo_version !== photoVersion) {
      await tx.query(`UPDATE admit_cards SET status = 'STALE_IGNORED', is_current = FALSE WHERE job_id = $1`, [
        jobId,
      ]);
      telemetry.inc('cards.stale_job_ignored');
      return { status: 'STALE_IGNORED' };
    }

    // Supersede any previously issued card atomically before marking new card current
    await tx.query(
      `UPDATE admit_cards SET is_current = FALSE, status = CASE WHEN status = 'ISSUED' THEN 'SUPERSEDED' ELSE status END
       WHERE candidate_id = $1 AND job_id <> $2 AND is_current = TRUE`,
      [candidateId, jobId]
    );

    const updated = (
      await tx.query<AdmitCardRow>(
        `UPDATE admit_cards
         SET status = 'ISSUED', is_current = TRUE, pdf_object_key = $2, pdf_sha256 = $3, issued_at = $4
         WHERE job_id = $1
         RETURNING *`,
        [jobId, pdfObjectKey, pdfSha256, clock.nowIso()]
      )
    ).rows[0];

    await enqueueOutbox(
      tx,
      'allocation.card.issued',
      buildEnvelope({
        eventType: 'AdmitCardIssued',
        producer: 'allocation-cards',
        aggregateId: candidateId,
        aggregateVersion: updated.issuance_version,
        correlationId: req.correlationId,
        clock,
        payload: {
          cardId: updated.card_id,
          candidateId,
          assignmentVersion,
          photoVersion,
          issuanceVersion: updated.issuance_version,
          qrToken: updated.qr_token,
        },
      })
    );

    return { status: 'ISSUED', card: updated };
  });

  await outboxRelay.flushOnce();
  res.json(out);
});

function enrichAllocation(alloc?: ActiveAllocationRow | null) {
  if (!alloc) return null;
  const shiftMeta = SHIFTS.find((s) => s.shiftId === alloc.shift_id);
  return {
    ...alloc,
    shift_name: shiftMeta?.name || alloc.shift_id,
    exam_date: shiftMeta?.examDate || null,
    start_time_ist: shiftMeta?.startTimeIst || null,
    end_time_ist: shiftMeta?.endTimeIst || null,
  };
}

// Candidate / Helpdesk / Controller card & seat status
app.get('/api/cards/:candidateId', requireAuth, requireRole('CANDIDATE', 'CONTROLLER', 'HELPDESK', 'SYSTEM'), async (req, res) => {
  const candidateId = req.params.candidateId;
  if (req.session!.role === 'CANDIDATE' && req.session!.candidateId !== candidateId) {
    res.status(403).json(formatError('FORBIDDEN', 'Cannot view another candidate admit card status', req.correlationId));
    return;
  }

  const alloc = (
    await db.query<ActiveAllocationRow>(`SELECT * FROM active_allocations WHERE candidate_id = $1`, [candidateId])
  ).rows[0];
  const exception = (
    await db.query(`SELECT * FROM allocation_exceptions WHERE candidate_id = $1`, [candidateId])
  ).rows[0];
  const currentCard = (
    await db.query<AdmitCardRow>(
      `SELECT * FROM admit_cards WHERE candidate_id = $1 AND is_current = TRUE`,
      [candidateId]
    )
  ).rows[0];
  const latestCard = (
    await db.query<AdmitCardRow>(
      `SELECT * FROM admit_cards WHERE candidate_id = $1 ORDER BY issuance_version DESC LIMIT 1`,
      [candidateId]
    )
  ).rows[0];

  if (currentCard) {
    const canDownload = req.session!.role !== 'HELPDESK';
    res.json({
      status: 'READY',
      message: 'Your admit card is ready for download.',
      allocation: enrichAllocation(alloc),
      card: {
        cardId: currentCard.card_id,
        issuanceVersion: currentCard.issuance_version,
        assignmentVersion: currentCard.assignment_version,
        photoVersion: currentCard.photo_version,
        qrToken: currentCard.qr_token,
        issuedAt: currentCard.issued_at,
        downloadReady: true,
        downloadToken: canDownload ? signScopedDownloadToken(String(candidateId), 'CARD_PDF', 120) : undefined,
      },
    });
    return;
  }

  if (latestCard && latestCard.status === 'QUEUED') {
    res.json({
      status: 'PREPARING',
      message: 'Your admit card is being prepared.',
      allocation: enrichAllocation(alloc),
      card: {
        cardId: latestCard.card_id,
        issuanceVersion: latestCard.issuance_version,
        assignmentVersion: latestCard.assignment_version,
        photoVersion: latestCard.photo_version,
        downloadReady: false,
      },
    });
    return;
  }

  if (exception) {
    res.json({
      status: 'EXCEPTION',
      message: 'Seat assignment requires controller resolution.',
      allocation: null,
      exception,
      card: null,
    });
    return;
  }

  res.json({
    status: alloc ? 'ALLOCATED_PENDING_AUTHORISATION' : 'NOT_ALLOCATED',
    message: alloc ? 'Seat allotted; waiting for card issuance authorisation.' : 'Seat allocation not yet run.',
    allocation: enrichAllocation(alloc),
    card: null,
  });
});

app.get('/api/cards/:candidateId/download', async (req, res) => {
  const candidateId = String(req.params.candidateId);
  const dlToken = typeof req.query.dl === 'string' ? req.query.dl : null;
  if (dlToken) {
    if (!verifyScopedDownloadToken(dlToken, candidateId, 'CARD_PDF')) {
      res.status(401).json(formatError('INVALID_DOWNLOAD_TOKEN', 'Scoped download link is invalid or expired.', req.correlationId));
      return;
    }
  } else {
    // Fall back to standard Authorization: Bearer verification
    let authPassed = false;
    requireAuth(req, res, () => {
      authPassed = true;
    });
    if (!authPassed) return;
    if (!['CANDIDATE', 'CONTROLLER', 'SYSTEM'].includes(req.session!.role)) {
      res.status(403).json(formatError('FORBIDDEN', `Role ${req.session!.role} cannot download admit cards.`, req.correlationId));
      return;
    }
    if (req.session!.role === 'CANDIDATE' && req.session!.candidateId !== candidateId) {
      res.status(403).json(formatError('FORBIDDEN', 'Cannot download another candidate admit card', req.correlationId));
      return;
    }
  }

    const currentCard = (
      await db.query<AdmitCardRow>(
        `SELECT * FROM admit_cards WHERE candidate_id = $1 AND is_current = TRUE AND status = 'ISSUED'`,
        [candidateId]
      )
    ).rows[0];

    if (!currentCard || !currentCard.pdf_object_key) {
      const queued = (
        await db.query<AdmitCardRow>(
          `SELECT * FROM admit_cards WHERE candidate_id = $1 AND status = 'QUEUED' ORDER BY issuance_version DESC LIMIT 1`,
          [candidateId]
        )
      ).rows[0];
      if (queued) {
        res.status(202).json({
          status: 'PREPARING',
          message: 'Your admit card is being prepared. Download will be available once generation completes.',
        });
        return;
      }
      res.status(404).json(formatError('CARD_NOT_READY', 'No issued current admit card found', req.correlationId));
      return;
    }

    const pdfObj = await objectStore.getObject(currentCard.pdf_object_key);
    if (!pdfObj) {
      res.status(503).json(formatError('PDF_MISSING', 'Admit card PDF temporarily unavailable', req.correlationId));
      return;
    }

    res.setHeader('content-type', 'application/pdf');
    res.setHeader('content-disposition', `attachment; filename="ParikshaHub-${candidateId}-v${currentCard.issuance_version}.pdf"`);
    res.setHeader('x-card-version', String(currentCard.issuance_version));
    res.send(pdfObj.body);
  }
);

// Public opaque QR verifier (zero PII exposed)
app.get('/api/public/verify/:qrToken', async (req, res) => {
  const token = req.params.qrToken;
  const card = (
    await db.query<AdmitCardRow>(`SELECT * FROM admit_cards WHERE qr_token = $1`, [token])
  ).rows[0];

  if (!card) {
    res.json({
      valid: false,
      status: 'UNKNOWN',
      message: 'Verification reference not found.',
    });
    return;
  }

  if (!card.is_current || card.status !== 'ISSUED') {
    res.json({
      valid: false,
      status: 'SUPERSEDED',
      examId: card.exam_id,
      issuanceVersion: card.issuance_version,
      message: 'This admit card has been superseded or invalidated. Only the latest issued card is valid.',
    });
    return;
  }

  const alloc = (
    await db.query<ActiveAllocationRow>(`SELECT * FROM active_allocations WHERE candidate_id = $1`, [
      card.candidate_id,
    ])
  ).rows[0];
  const shiftMeta = SHIFTS.find((s) => s.shiftId === alloc?.shift_id);

  res.json({
    valid: true,
    status: 'CURRENT',
    examId: card.exam_id,
    issuanceVersion: card.issuance_version,
    centreName: alloc?.centre_name || null,
    district: alloc?.district || null,
    shiftName: shiftMeta?.name || alloc?.shift_id || null,
    examDate: shiftMeta?.examDate || null,
    message: 'Admit card is current and valid for admission to the examination hall.',
  });
});

app.get('/api/allocation/cards', requireAuth, requireRole('CONTROLLER', 'SYSTEM'), async (_req, res) => {
  const cards = await db.query<AdmitCardRow>(`SELECT * FROM admit_cards ORDER BY created_at DESC LIMIT 200`);
  res.json({ cards: cards.rows });
});

app.get('/api/trace/:correlationId', requireAuth, async (req, res) => {
  res.json({
    service: 'allocation-cards',
    traces: telemetry.getTracesByCorrelation(String(req.params.correlationId)),
    counters: telemetry.getCounters(),
  });
});

app.post('/internal/test/reset', requireTestControls, async (_req, res) => {
  await db.transaction(async (tx) => {
    await tx.query(`DELETE FROM admit_cards`);
    await tx.query(`DELETE FROM allocation_exceptions`);
    await tx.query(`DELETE FROM active_allocations`);
    await tx.query(`DELETE FROM allocation_runs`);
    await tx.query(`DELETE FROM allocation_snapshots`);
    await tx.query(`DELETE FROM seats`);
    await tx.query(`DELETE FROM centres`);
    await tx.query(`DELETE FROM eligible_candidates`);
    await tx.query(`DELETE FROM outbox_events`);
    await tx.query(`DELETE FROM inbox_events`);
    await tx.query(`DELETE FROM aggregate_versions`);
    await tx.query(`DELETE FROM stale_or_conflicting_events`);
  });
  res.json({ ok: true });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    process.stdout.write(`allocation-cards listening on http://127.0.0.1:${PORT}\n`);
  });
}

export default app;
