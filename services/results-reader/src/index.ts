import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import {
  DEFAULT_EXAM_ID,
  QUEUES,
  RevisionPublishedPayloadV1,
  buildServiceUrl,
  formatError,
} from '@pariksha/contracts';
import { formatIst } from '@pariksha/clock';
import { ServiceTelemetry, correlationMiddleware } from '@pariksha/tracing';
import {
  createBrokerClient,
  createCacheClient,
  createServiceDb,
  getInternalServiceSecret,
  processInboxIdempotently,
  requireAuth,
  requireRole,
  requireTestControls,
  type SqlExecutor,
} from '@pariksha/infra';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.RESULTS_PORT || 4004);
const getScoringUrl = () => process.env.SCORING_URL || 'http://127.0.0.1:4003';

const telemetry = new ServiceTelemetry('results-reader');
const db = await createServiceDb({
  serviceName: 'results-reader',
  databaseUrl: process.env.RESULTS_DATABASE_URL,
});
await db.runMigrations(path.resolve(__dirname, '../migrations'));

const broker = createBrokerClient();
await broker.assertTopology().catch(() => undefined);
const cache = createCacheClient();

type PublishedPayload = ReturnType<typeof RevisionPublishedPayloadV1.parse> & {
  meritDigest?: string;
};

async function applyRevisionProjectionTx(tx: SqlExecutor, p: PublishedPayload) {
  const digest =
    p.meritDigest ||
    crypto
      .createHash('sha256')
      .update(JSON.stringify(p.results.map((r) => `${r.rank}:${r.candidateId}:${r.rawUnits}:${r.normalisedMarks}`)))
      .digest('hex');

  await tx.query(
    `INSERT INTO published_revisions (
      revision_number, revision_id, exam_id, published_at, reason,
      key_versions_json, statistics_json, overall_mean, overall_std_dev, merit_digest, is_demo_seed
    ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,$11)
    ON CONFLICT (revision_number) DO NOTHING`,
    [
      p.revisionNumber,
      p.revisionId,
      p.examId,
      p.publishedAt,
      p.reason,
      JSON.stringify(p.keyVersionsByShift),
      JSON.stringify(p.statisticsByShift),
      p.overallMean,
      p.overallStdDev,
      digest,
      Boolean(p.isDemoSeed),
    ]
  );

  for (const r of p.results) {
    await tx.query(
      `INSERT INTO candidate_results (
        revision_number, candidate_id, full_name, shift_id, paper_id,
        raw_units, raw_marks, wrong_count, normalised_marks, rank,
        prior_raw_units, prior_normalised_marks, explanation, affected_questions_json,
        selected_post_id, selected_department_id, selection_token
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17)
      ON CONFLICT (revision_number, candidate_id) DO NOTHING`,
      [
        p.revisionNumber,
        r.candidateId,
        r.fullName,
        r.shiftId,
        r.paperId,
        r.rawUnits,
        r.rawMarks,
        r.wrongCount,
        r.normalisedMarks,
        r.rank,
        r.priorRawUnits,
        r.priorNormalisedMarks,
        r.explanation,
        JSON.stringify(r.affectedQuestions),
        r.selectedPostId,
        r.selectedDepartmentId,
        r.selectionToken,
      ]
    );
  }

  await tx.query(
    `INSERT INTO publication_pointer (exam_id, current_revision_number, revision_id, published_at, reason, merit_digest, is_demo_seed)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (exam_id) DO UPDATE SET
       current_revision_number = GREATEST(publication_pointer.current_revision_number, EXCLUDED.current_revision_number),
       revision_id = CASE WHEN EXCLUDED.current_revision_number >= publication_pointer.current_revision_number THEN EXCLUDED.revision_id ELSE publication_pointer.revision_id END,
       published_at = CASE WHEN EXCLUDED.current_revision_number >= publication_pointer.current_revision_number THEN EXCLUDED.published_at ELSE publication_pointer.published_at END,
       reason = CASE WHEN EXCLUDED.current_revision_number >= publication_pointer.current_revision_number THEN EXCLUDED.reason ELSE publication_pointer.reason END,
       merit_digest = CASE WHEN EXCLUDED.current_revision_number >= publication_pointer.current_revision_number THEN EXCLUDED.merit_digest ELSE publication_pointer.merit_digest END,
       is_demo_seed = CASE WHEN EXCLUDED.current_revision_number >= publication_pointer.current_revision_number THEN EXCLUDED.is_demo_seed ELSE publication_pointer.is_demo_seed END`,
    [p.examId, p.revisionNumber, p.revisionId, p.publishedAt, p.reason, digest, Boolean(p.isDemoSeed)]
  );

  await tx.query(`DELETE FROM publication_schedule WHERE exam_id = $1`, [p.examId]);

  return digest;
}

if (!process.env.VERCEL) {
await broker.consume(
  QUEUES.RESULTS_PROJECTION,
  async (msg) => {
    if (msg.envelope.eventType === 'RevisionPublished') {
      const parsed = RevisionPublishedPayloadV1.parse(msg.envelope.payload);
      const digestFromMsg = (msg.envelope.payload as { meritDigest?: string }).meritDigest;
      await processInboxIdempotently(db, telemetry, msg.envelope, 'result_publication', async (tx) => {
        await applyRevisionProjectionTx(tx, { ...parsed, meritDigest: digestFromMsg });
      });
      await cache.delByPrefix('res:');
      return;
    }

    if (msg.envelope.eventType === 'PublicationScheduleUpdated') {
      const p = msg.envelope.payload as {
        examId: string;
        scheduledReleaseAt: string | null;
        label?: string;
        isDemoSeed?: boolean;
        updatedAt: string;
      };
      await processInboxIdempotently(db, telemetry, msg.envelope, null, async (tx) => {
        await tx.query(
          `INSERT INTO publication_schedule (exam_id, scheduled_release_at, label, is_demo_seed, updated_at)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (exam_id) DO UPDATE SET
             scheduled_release_at = EXCLUDED.scheduled_release_at,
             label = EXCLUDED.label,
             is_demo_seed = EXCLUDED.is_demo_seed,
             updated_at = EXCLUDED.updated_at`,
          [p.examId || DEFAULT_EXAM_ID, p.scheduledReleaseAt, p.label || '', Boolean(p.isDemoSeed), p.updatedAt]
        );
      });
      await cache.del('res:status').catch(() => undefined);
    }
  },
  { prefetch: 1, consumerId: 'results-reader-projection' }
);
}

const app: express.Express = express();
app.use(cors());
app.use(express.json());
app.use(correlationMiddleware(telemetry));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'results-reader' });
});

app.get('/api/results/status', async (_req, res) => {
  const cached = await cache.get('res:status').catch(() => null);
  if (cached) {
    res.json(JSON.parse(cached));
    return;
  }

  const ptr = (
    await db.query<{
      exam_id: string;
      current_revision_number: number;
      revision_id: string;
      published_at: string;
      reason: string;
      merit_digest: string;
      is_demo_seed: boolean;
    }>(`SELECT * FROM publication_pointer WHERE exam_id = $1`, [DEFAULT_EXAM_ID])
  ).rows[0];

  const sched = (
    await db.query<{
      scheduled_release_at: string | null;
      label: string;
      is_demo_seed: boolean;
    }>(`SELECT scheduled_release_at, label, is_demo_seed FROM publication_schedule WHERE exam_id = $1`, [
      DEFAULT_EXAM_ID,
    ])
  ).rows[0];

  if (!ptr) {
    const schedIso = sched?.scheduled_release_at || process.env.DEFAULT_SCHEDULED_RELEASE_AT || null;
    res.json({
      published: false,
      status: 'AWAITING_PUBLICATION',
      message: 'Results are not yet published. Publication is gated on full verification and final keys.',
      scheduledReleaseAt: schedIso,
      scheduledReleaseIst: schedIso ? formatIst(schedIso) : null,
      scheduleLabel: sched?.label || null,
      isDemoSeed: Boolean(sched?.is_demo_seed),
    });
    return;
  }

  const rev = (
    await db.query(`SELECT * FROM published_revisions WHERE revision_number = $1`, [ptr.current_revision_number])
  ).rows[0];

  const payload = {
    published: true,
    status: 'PUBLISHED',
    currentRevisionNumber: ptr.current_revision_number,
    revisionId: ptr.revision_id,
    publishedAt: ptr.published_at,
    scheduledReleaseAt: sched?.scheduled_release_at || null,
    scheduledReleaseIst: sched?.scheduled_release_at ? formatIst(sched.scheduled_release_at) : null,
    reason: ptr.reason,
    isDemoSeed: Boolean(ptr.is_demo_seed || rev?.is_demo_seed),
    meritDigest: ptr.merit_digest,
    statisticsByShift: rev?.statistics_json || {},
    overallMean: rev?.overall_mean || 0,
    overallStdDev: rev?.overall_std_dev || 0,
    keyVersionsByShift: rev?.key_versions_json || {},
  };

  await cache.set('res:status', JSON.stringify(payload), 60).catch(() => undefined);
  res.json(payload);
});

app.get(
  '/api/results/candidate/:candidateId',
  requireAuth,
  requireRole('CANDIDATE', 'HELPDESK', 'PUBLISHER', 'CONTROLLER', 'SYSTEM'),
  async (req, res) => {
    const candidateId = req.params.candidateId;
    if (req.session!.role === 'CANDIDATE' && req.session!.candidateId !== candidateId) {
      res.status(403).json(formatError('FORBIDDEN', 'Candidates may only access their own result', req.correlationId));
      return;
    }

    const ptr = (
      await db.query<{ current_revision_number: number }>(
        `SELECT current_revision_number FROM publication_pointer WHERE exam_id = $1`,
        [DEFAULT_EXAM_ID]
      )
    ).rows[0];

    if (!ptr) {
      res.status(404).json(
        formatError(
          'RESULTS_NOT_PUBLISHED',
          'Results are not published yet. Accuracy gates are still in progress or awaiting scheduled release.',
          req.correlationId
        )
      );
      return;
    }

    const cacheKey = `res:rev:${ptr.current_revision_number}:cand:${candidateId}`;
    const cached = await cache.get(cacheKey).catch(() => null);
    if (cached) {
      telemetry.inc('results.cache_hit');
      res.json(JSON.parse(cached));
      return;
    }

    telemetry.inc('results.cache_miss');
    const historyRows = (
      await db.query<{
        revision_number: number;
        candidate_id: string;
        full_name: string;
        shift_id: string;
        paper_id: string;
        raw_units: number;
        raw_marks: number;
        wrong_count: number;
        normalised_marks: number;
        rank: number;
        prior_raw_units: number | null;
        prior_normalised_marks: number | null;
        explanation: string;
        affected_questions_json: number[];
        selected_post_id: string | null;
        selected_department_id: string | null;
        selection_token: string | null;
      }>(
        `SELECT * FROM candidate_results WHERE candidate_id = $1 AND revision_number <= $2 ORDER BY revision_number DESC`,
        [candidateId, ptr.current_revision_number]
      )
    ).rows;

    if (historyRows.length === 0) {
      res.status(404).json(formatError('RESULT_NOT_FOUND', 'No published result for this candidate', req.correlationId));
      return;
    }

    const current = historyRows[0];
    const revMeta = (
      await db.query<{
        published_at: string;
        reason: string;
        is_demo_seed: boolean;
        statistics_json: unknown;
        key_versions_json: unknown;
      }>(
        `SELECT published_at, reason, is_demo_seed, statistics_json, key_versions_json FROM published_revisions WHERE revision_number = $1`,
        [current.revision_number]
      )
    ).rows[0];

    const response = {
      revisionNumber: current.revision_number,
      publishedAt: revMeta?.published_at,
      revisionReason: revMeta?.reason,
      isDemoSeed: Boolean(revMeta?.is_demo_seed),
      candidateId: current.candidate_id,
      fullName: current.full_name,
      shiftId: current.shift_id,
      paperId: current.paper_id,
      rawUnits: current.raw_units,
      rawMarks: current.raw_marks,
      wrongCount: current.wrong_count,
      normalisedMarks: current.normalised_marks,
      rank: current.rank,
      priorRawMarks: current.prior_raw_units !== null ? current.prior_raw_units / 4 : null,
      priorNormalisedMarks: current.prior_normalised_marks,
      explanation: current.explanation,
      affectedQuestions: current.affected_questions_json,
      selectedPostId: current.selected_post_id,
      selectedDepartmentId: current.selected_department_id,
      selectionToken: current.selection_token,
      timeline: historyRows.map((h) => ({
        revisionNumber: h.revision_number,
        rawMarks: h.raw_marks,
        normalisedMarks: h.normalised_marks,
        rank: h.rank,
        explanation: h.explanation,
        affectedQuestions: h.affected_questions_json,
      })),
    };

    await cache.set(cacheKey, JSON.stringify(response), 120).catch(() => undefined);
    res.json(response);
  }
);

// Public opaque selection token verification (zero PII exposed)
app.get('/api/public/selection/:selectionToken', async (req, res) => {
  const ptr = (
    await db.query<{ current_revision_number: number }>(
      `SELECT current_revision_number FROM publication_pointer WHERE exam_id = $1`,
      [DEFAULT_EXAM_ID]
    )
  ).rows[0];

  const row = (
    await db.query<{
      revision_number: number;
      selected_post_id: string | null;
      selected_department_id: string | null;
      rank: number;
    }>(
      `SELECT revision_number, selected_post_id, selected_department_id, rank FROM candidate_results WHERE selection_token = $1 ORDER BY revision_number DESC LIMIT 1`,
      [req.params.selectionToken]
    )
  ).rows[0];

  if (!row || !ptr) {
    res.json({ valid: false, status: 'UNKNOWN', message: 'Selection reference not found.' });
    return;
  }
  const isCurrent = row.revision_number === ptr.current_revision_number;
  res.json({
    valid: isCurrent,
    status: isCurrent ? 'CURRENT' : 'SUPERSEDED',
    revisionNumber: row.revision_number,
    currentRevisionNumber: ptr.current_revision_number,
    postId: row.selected_post_id,
    departmentId: row.selected_department_id,
    rank: row.rank,
    message: isCurrent
      ? 'Selection record is current under the active published revision.'
      : 'This selection belongs to a superseded revision.',
  });
});

// Scenario 18: Wipe & Replay projection from durable history
app.post('/internal/test/wipe-projection', requireTestControls, async (_req, res) => {
  await db.transaction(async (tx) => {
    await tx.query(`DELETE FROM candidate_results`);
    await tx.query(`DELETE FROM published_revisions`);
    await tx.query(`DELETE FROM publication_pointer`);
    await tx.query(`DELETE FROM inbox_events`);
    await tx.query(`DELETE FROM aggregate_versions`);
  });
  await cache.delByPrefix('res:').catch(() => undefined);
  res.json({ ok: true, wiped: true });
});

app.post('/api/results/replay', requireAuth, requireRole('PUBLISHER', 'CONTROLLER', 'SYSTEM'), async (req, res) => {
  const histRes = await fetch(buildServiceUrl(getScoringUrl(), '/internal/publication/history'), {
    headers: {
      'x-correlation-id': req.correlationId,
      'x-internal-service-key': getInternalServiceSecret(),
    },
  });
  if (!histRes.ok) {
    res.status(503).json(formatError('HISTORY_UNAVAILABLE', 'Could not fetch publication history', req.correlationId));
    return;
  }
  const { revisions } = (await histRes.json()) as {
    revisions: Array<{
      revision_number: number;
      revision_id: string;
      exam_id: string;
      published_at: string;
      reason: string;
      is_demo_seed?: boolean;
      key_versions_json: Record<string, number>;
      stats_json: Record<string, { shiftId: string; count: number; mean: number; stdDev: number }>;
      overall_mean: number;
      overall_std_dev: number;
      merit_digest: string;
      results_json: PublishedPayload['results'];
    }>;
  };

  let lastDigest: string | null = null;
  await db.transaction(async (tx) => {
    for (const r of revisions) {
      lastDigest = await applyRevisionProjectionTx(tx, {
        revisionNumber: r.revision_number,
        revisionId: r.revision_id,
        examId: r.exam_id,
        publishedAt: r.published_at,
        reason: r.reason,
        isDemoSeed: Boolean(r.is_demo_seed),
        keyVersionsByShift: r.key_versions_json,
        statisticsByShift: r.stats_json,
        overallMean: r.overall_mean,
        overallStdDev: r.overall_std_dev,
        meritDigest: r.merit_digest,
        results: r.results_json,
      });
    }
  });

  await cache.delByPrefix('res:').catch(() => undefined);
  res.json({
    replayedRevisions: revisions.length,
    latestMeritDigest: lastDigest,
  });
});

app.post('/internal/test/reset', requireTestControls, async (_req, res) => {
  await db.transaction(async (tx) => {
    await tx.query(`DELETE FROM candidate_results`);
    await tx.query(`DELETE FROM published_revisions`);
    await tx.query(`DELETE FROM publication_pointer`);
    await tx.query(`DELETE FROM publication_schedule`);
    await tx.query(`DELETE FROM outbox_events`);
    await tx.query(`DELETE FROM inbox_events`);
    await tx.query(`DELETE FROM aggregate_versions`);
    await tx.query(`DELETE FROM stale_or_conflicting_events`);
  });
  await cache.delByPrefix('res:').catch(() => undefined);
  res.json({ ok: true });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    process.stdout.write(`results-reader listening on http://127.0.0.1:${PORT}\n`);
  });
}

export default app;
