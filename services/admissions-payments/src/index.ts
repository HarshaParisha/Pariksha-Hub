import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { z } from 'zod';
import {
  CURRENCY,
  DEFAULT_EXAM_ID,
  DEMO_ACCOUNTS,
  DISTRICTS,
  EXAM_FEE_PAISE,
  OBJECTION_FEE_PAISE,
  formatError,
  issueDemoToken,
  verifyHmacPayload,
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
  requireAuth,
  requireRole,
  requireTestControls,
  type SqlExecutor,
} from '@pariksha/infra';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.ADMISSIONS_PORT || 4001);
const SIMULATORS_URL = process.env.SIMULATORS_URL || 'http://127.0.0.1:4005';
const ADMISSIONS_URL = process.env.ADMISSIONS_URL || `http://127.0.0.1:${PORT}`;
const WEBHOOK_SECRET = process.env.WEBHOOK_HMAC_SECRET || 'local-dev-webhook-hmac-key-change-me';

const clock = createServiceClock();
const telemetry = new ServiceTelemetry('admissions-payments');

const db = await createServiceDb({
  serviceName: 'admissions-payments',
  databaseUrl: process.env.ADMISSIONS_DATABASE_URL,
});
await db.runMigrations(path.resolve(__dirname, '../migrations'));

const broker = createBrokerClient();
await broker.assertTopology().catch(() => undefined);
const objectStore = createObjectStoreClient();
const outboxRelay = new OutboxRelay(db, broker, telemetry);
outboxRelay.start(200);

interface ApplicationRow {
  candidate_id: string;
  user_id: string;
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
  photo_sha256: string;
  status: 'DRAFT' | 'ELIGIBLE';
  eligibility_source: 'PAYMENT' | 'WAIVER' | null;
  version: number;
  submitted_at: string;
}

interface PaymentPurposeRow {
  purpose_ref: string;
  candidate_id: string;
  purpose_type: 'EXAM_FEE' | 'OBJECTION_FEE';
  amount_paise: number;
  currency: string;
  idempotency_key: string;
  state: 'UNPAID' | 'PENDING' | 'CAPTURED' | 'FAILED' | 'UNDER_REVIEW';
  provider_ref: string | null;
  receipt_no: string | null;
  captured_at: string | null;
  reconcile_note: string | null;
}

function buildEligibleEnvelope(appRow: ApplicationRow, source: 'PAYMENT' | 'WAIVER', correlationId: string) {
  return buildEnvelope({
    eventType: 'ApplicationEligible',
    schemaVersion: 2,
    producer: 'admissions-payments',
    aggregateId: appRow.candidate_id,
    aggregateVersion: appRow.version,
    correlationId,
    clock,
    payload: {
      candidateId: appRow.candidate_id,
      examId: appRow.exam_id,
      fullName: appRow.full_name,
      dateOfBirth: appRow.date_of_birth,
      districtPreferences: [appRow.pref_1, appRow.pref_2, appRow.pref_3] as [string, string, string],
      needsGroundFloor: appRow.needs_ground_floor,
      needsScribe: appRow.needs_scribe,
      photoVersion: appRow.photo_version,
      photoObjectKey: appRow.photo_object_key,
      submittedAt: appRow.submitted_at,
      eligibilitySource: source,
      categoryCode: 'GEN',
    },
  });
}

async function applyPaymentCaptureTx(
  tx: SqlExecutor,
  params: {
    purposeRef: string;
    providerRef: string;
    amountPaise: number;
    currency: string;
    callbackEventId: string | null;
    correlationId: string;
    idempotencyKey: string;
  }
): Promise<{ alreadyCaptured: boolean; becameEligible: boolean; purpose: PaymentPurposeRow }> {
  const purpRes = await tx.query<PaymentPurposeRow>(
    `SELECT * FROM payment_purposes WHERE purpose_ref = $1`,
    [params.purposeRef]
  );
  if (purpRes.rows.length === 0) {
    throw new Error(`Unknown payment purpose ${params.purposeRef}`);
  }
  const purpose = purpRes.rows[0];

  if (purpose.amount_paise !== params.amountPaise || purpose.currency !== params.currency) {
    throw new Error(
      `Amount/currency mismatch for ${params.purposeRef}: expected ${purpose.amount_paise} ${purpose.currency}, got ${params.amountPaise} ${params.currency}`
    );
  }

  // Domain deduplication: unique index uniq_capture_per_purpose guarantees at most 1 CAPTURE entry per purpose_ref
  const ledgerRes = await tx.query<{ id: string }>(
    `INSERT INTO payment_ledger (
      id, purpose_ref, candidate_id, entry_type, amount_paise,
      provider_ref, callback_event_id, idempotency_key, correlation_id, recorded_at
    ) VALUES ($1,$2,$3,'CAPTURE',$4,$5,$6,$7,$8,$9)
    ON CONFLICT DO NOTHING
    RETURNING id`,
    [
      `led-${crypto.randomUUID()}`,
      params.purposeRef,
      purpose.candidate_id,
      params.amountPaise,
      params.providerRef,
      params.callbackEventId,
      params.idempotencyKey,
      params.correlationId,
      clock.nowIso(),
    ]
  );

  if (ledgerRes.rows.length === 0) {
    telemetry.inc('payments.duplicate_capture_suppressed');
    return { alreadyCaptured: true, becameEligible: false, purpose };
  }

  const receiptNo = `SSRB-RCPT-${crypto.createHash('sha256').update(params.purposeRef).digest('hex').slice(0, 8).toUpperCase()}`;
  const capturedAt = clock.nowIso();

  await tx.query(
    `UPDATE payment_purposes
     SET state = 'CAPTURED', provider_ref = $2, receipt_no = $3, captured_at = $4,
         reconcile_note = 'Captured and reconciled cleanly.', updated_at = NOW()
     WHERE purpose_ref = $1`,
    [params.purposeRef, params.providerRef, receiptNo, capturedAt]
  );

  let becameEligible = false;
  if (purpose.purpose_type === 'EXAM_FEE') {
    const appRes = await tx.query<ApplicationRow>(
      `SELECT * FROM applications WHERE candidate_id = $1`,
      [purpose.candidate_id]
    );
    if (appRes.rows.length > 0) {
      const app = appRes.rows[0];
      if (app.status !== 'ELIGIBLE') {
        const nextVersion = app.version + 1;
        const updatedAppRes = await tx.query<ApplicationRow>(
          `UPDATE applications
           SET status = 'ELIGIBLE', eligibility_source = 'PAYMENT', version = $2, updated_at = NOW()
           WHERE candidate_id = $1
           RETURNING *`,
          [app.candidate_id, nextVersion]
        );
        const updatedApp = updatedAppRes.rows[0];
        if (updatedApp.photo_version >= 1) {
          await enqueueOutbox(
            tx,
            'admissions.application.eligible',
            buildEligibleEnvelope(updatedApp, 'PAYMENT', params.correlationId)
          );
        }
        becameEligible = true;
      }
    }
  }

  const updatedPurpose = (
    await tx.query<PaymentPurposeRow>(`SELECT * FROM payment_purposes WHERE purpose_ref = $1`, [
      params.purposeRef,
    ])
  ).rows[0];

  return { alreadyCaptured: false, becameEligible, purpose: updatedPurpose };
}

function makeDefaultPhotoBytes(candidateId: string, version: number): Buffer {
  // Deterministic minimal valid SVG/PNG-like photo artifact for seeded/demo candidates
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="300"><rect width="240" height="300" fill="#f5f5f7"/><rect x="20" y="20" width="200" height="260" fill="#ffffff" stroke="#1d1d1f" stroke-width="2"/><text x="120" y="140" font-family="sans-serif" font-size="16" text-anchor="middle" fill="#1d1d1f">${candidateId}</text><text x="120" y="170" font-family="sans-serif" font-size="13" text-anchor="middle" fill="#0066cc">Photo v${version}</text></svg>`;
  return Buffer.from(svg, 'utf8');
}

const app = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(correlationMiddleware(telemetry));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'admissions-payments' });
});

app.get('/api/auth/demo-accounts', (_req, res) => {
  res.json({ accounts: DEMO_ACCOUNTS });
});

app.post('/api/auth/login', (req, res) => {
  const userId = String(req.body?.userId || '');
  const issued = issueDemoToken(userId);
  if (!issued) {
    res.status(401).json(formatError('INVALID_ACCOUNT', 'Unknown demo fixture userId', req.correlationId));
    return;
  }
  res.json(issued);
});

const ApplicationInputSchema = z.object({
  candidateId: z.string().min(3),
  examId: z.string().default(DEFAULT_EXAM_ID),
  fullName: z.string().min(2),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  districtPreferences: z.tuple([z.string(), z.string(), z.string()]),
  needsGroundFloor: z.boolean().default(false),
  needsScribe: z.boolean().default(false),
  submittedAt: z.string().optional(),
});

app.post('/api/applications', requireAuth, requireRole('CANDIDATE', 'CONTROLLER', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const parsed = ApplicationInputSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json(formatError('VALIDATION_ERROR', 'Invalid application payload', req.correlationId, parsed.error.flatten()));
    return;
  }
  const input = parsed.data;
  if (req.session!.role === 'CANDIDATE' && req.session!.candidateId !== input.candidateId) {
    res.status(403).json(formatError('FORBIDDEN', 'Cannot modify another candidate application', req.correlationId));
    return;
  }
  const uniquePrefs = new Set(input.districtPreferences);
  if (uniquePrefs.size !== 3 || !input.districtPreferences.every((d) => (DISTRICTS as readonly string[]).includes(d))) {
    res.status(400).json(formatError('INVALID_PREFERENCES', 'Choose three distinct valid Saptagiri districts', req.correlationId));
    return;
  }

  const submittedAt = input.submittedAt || clock.nowIso();
  const result = await db.transaction(async (tx) => {
    const existing = await tx.query<ApplicationRow>(
      `SELECT * FROM applications WHERE candidate_id = $1`,
      [input.candidateId]
    );
    if (existing.rows.length === 0) {
      const inserted = await tx.query<ApplicationRow>(
        `INSERT INTO applications (
          candidate_id, user_id, exam_id, full_name, date_of_birth,
          pref_1, pref_2, pref_3, needs_ground_floor, needs_scribe, submitted_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
        RETURNING *`,
        [
          input.candidateId,
          req.session!.userId,
          input.examId,
          input.fullName,
          input.dateOfBirth,
          input.districtPreferences[0],
          input.districtPreferences[1],
          input.districtPreferences[2],
          input.needsGroundFloor,
          input.needsScribe,
          submittedAt,
        ]
      );
      return inserted.rows[0];
    }

    const curr = existing.rows[0];
    const nextVersion = curr.version + 1;
    const updated = await tx.query<ApplicationRow>(
      `UPDATE applications
       SET full_name = $2, date_of_birth = $3, pref_1 = $4, pref_2 = $5, pref_3 = $6,
           needs_ground_floor = $7, needs_scribe = $8, version = $9, updated_at = NOW()
       WHERE candidate_id = $1
       RETURNING *`,
      [
        input.candidateId,
        input.fullName,
        input.dateOfBirth,
        input.districtPreferences[0],
        input.districtPreferences[1],
        input.districtPreferences[2],
        input.needsGroundFloor,
        input.needsScribe,
        nextVersion,
      ]
    );
    return updated.rows[0];
  });

  res.status(201).json({ application: result });
});

app.get('/api/applications', requireAuth, requireRole('CONTROLLER', 'HELPDESK', 'PUBLISHER', 'SYSTEM'), async (_req, res) => {
  const apps = await db.query<ApplicationRow>(`SELECT * FROM applications ORDER BY submitted_at ASC`);
  const purposes = await db.query<PaymentPurposeRow>(`SELECT * FROM payment_purposes WHERE purpose_type = 'EXAM_FEE'`);
  const purposeByCand = new Map(purposes.rows.map((p) => [p.candidate_id, p]));
  res.json({
    applications: apps.rows.map((a) => ({
      candidateId: a.candidate_id,
      fullName: a.full_name,
      districtPreferences: [a.pref_1, a.pref_2, a.pref_3],
      needsGroundFloor: a.needs_ground_floor,
      needsScribe: a.needs_scribe,
      photoVersion: a.photo_version,
      status: a.status,
      eligibilitySource: a.eligibility_source,
      paymentState: purposeByCand.get(a.candidate_id)?.state || (a.eligibility_source === 'WAIVER' ? 'WAIVED' : 'UNPAID'),
      submittedAt: a.submitted_at,
    })),
  });
});

app.get(
  '/api/applications/:candidateId',
  requireAuth,
  requireRole('CANDIDATE', 'CONTROLLER', 'HELPDESK', 'SYSTEM'),
  async (req, res) => {
    const candidateId = req.params.candidateId;
    if (req.session!.role === 'CANDIDATE' && req.session!.candidateId !== candidateId) {
      res.status(403).json(formatError('FORBIDDEN', 'Candidates may only view their own application', req.correlationId));
      return;
    }
    const appRes = await db.query<ApplicationRow>(`SELECT * FROM applications WHERE candidate_id = $1`, [candidateId]);
    if (appRes.rows.length === 0) {
      res.status(404).json(formatError('NOT_FOUND', 'Application not found', req.correlationId));
      return;
    }
    const application = appRes.rows[0];
    const purposeRef = `FEE:${application.exam_id}:${candidateId}`;
    const purposeRes = await db.query<PaymentPurposeRow>(`SELECT * FROM payment_purposes WHERE purpose_ref = $1`, [
      purposeRef,
    ]);
    const waiverRes = await db.query(`SELECT * FROM fee_waivers WHERE candidate_id = $1`, [candidateId]);

    if (req.session!.role === 'HELPDESK') {
      // Helpdesk sees necessary candidate status, NOT unrestricted photo downloads or finance controls
      res.json({
        application: {
          candidateId: application.candidate_id,
          fullName: application.full_name,
          status: application.status,
          eligibilitySource: application.eligibility_source,
          districtPreferences: [application.pref_1, application.pref_2, application.pref_3],
          needsGroundFloor: application.needs_ground_floor,
          needsScribe: application.needs_scribe,
          photoVersion: application.photo_version,
          submittedAt: application.submitted_at,
        },
        paymentStatus: purposeRes.rows[0]?.state || (waiverRes.rows[0] ? 'WAIVED' : 'UNPAID'),
      });
      return;
    }

    res.json({
      application,
      payment: purposeRes.rows[0] || null,
      waiver: waiverRes.rows[0] || null,
    });
  }
);

app.post(
  '/api/applications/:candidateId/photo',
  requireAuth,
  requireRole('CANDIDATE', 'CONTROLLER', 'SYSTEM'),
  async (req, res) => {
    await clock.sync?.();
    const candidateId = String(req.params.candidateId);
    if (req.session!.role === 'CANDIDATE' && req.session!.candidateId !== candidateId) {
      res.status(403).json(formatError('FORBIDDEN', 'Cannot upload photo for another candidate', req.correlationId));
      return;
    }
    const appRes = await db.query<ApplicationRow>(`SELECT * FROM applications WHERE candidate_id = $1`, [candidateId]);
    if (appRes.rows.length === 0) {
      res.status(404).json(formatError('NOT_FOUND', 'Application not found', req.correlationId));
      return;
    }
    const curr = appRes.rows[0];
    const nextPhotoVersion = curr.photo_version + 1;
    const rawBase64 = typeof req.body?.photoBase64 === 'string' ? req.body.photoBase64 : '';
    const buf = rawBase64
      ? Buffer.from(rawBase64, 'base64')
      : makeDefaultPhotoBytes(candidateId, nextPhotoVersion);

    if (buf.length > 2 * 1024 * 1024) {
      res.status(413).json(formatError('FILE_TOO_LARGE', 'Photo must be <= 2 MB', req.correlationId));
      return;
    }

    const contentType = typeof req.body?.contentType === 'string' ? req.body.contentType : 'image/svg+xml';
    const objectKey = `photos/${candidateId}/v${nextPhotoVersion}.bin`;
    const stored = await objectStore.putObject(objectKey, buf, contentType);

    const updated = await db.transaction(async (tx) => {
      const nextVersion = curr.version + 1;
      const uRes = await tx.query<ApplicationRow>(
        `UPDATE applications
         SET photo_version = $2, photo_object_key = $3, photo_sha256 = $4, version = $5, updated_at = NOW()
         WHERE candidate_id = $1
         RETURNING *`,
        [candidateId, nextPhotoVersion, objectKey, stored.sha256, nextVersion]
      );
      const u = uRes.rows[0];

      if (u.status === 'ELIGIBLE') {
        if (curr.photo_version === 0) {
          // First photo uploaded after payment/waiver -> now eligible for card/allocation
          await enqueueOutbox(
            tx,
            'admissions.application.eligible',
            buildEligibleEnvelope(u, u.eligibility_source || 'PAYMENT', req.correlationId)
          );
        } else {
          await enqueueOutbox(
            tx,
            'admissions.photo.updated',
            buildEnvelope({
              eventType: 'PhotoUpdated',
              producer: 'admissions-payments',
              aggregateId: candidateId,
              aggregateVersion: u.version,
              correlationId: req.correlationId,
              clock,
              payload: {
                candidateId,
                examId: u.exam_id,
                photoVersion: u.photo_version,
                photoObjectKey: u.photo_object_key,
                photoSha256: u.photo_sha256,
                updatedAt: clock.nowIso(),
              },
            })
          );
        }
      }
      return u;
    });

    await outboxRelay.flushOnce();
    res.json({
      photoVersion: updated.photo_version,
      photoObjectKey: updated.photo_object_key,
      photoSha256: updated.photo_sha256,
    });
  }
);

app.get(
  '/api/applications/:candidateId/photo',
  requireAuth,
  requireRole('CANDIDATE', 'CONTROLLER', 'SYSTEM'),
  async (req, res) => {
    const candidateId = req.params.candidateId;
    if (req.session!.role === 'CANDIDATE' && req.session!.candidateId !== candidateId) {
      res.status(403).json(formatError('FORBIDDEN', 'Cannot access another candidate photo', req.correlationId));
      return;
    }
    const appRes = await db.query<ApplicationRow>(`SELECT * FROM applications WHERE candidate_id = $1`, [candidateId]);
    if (appRes.rows.length === 0 || !appRes.rows[0].photo_object_key) {
      res.status(404).json(formatError('NOT_FOUND', 'Photo not found', req.correlationId));
      return;
    }
    const obj = await objectStore.getObject(appRes.rows[0].photo_object_key);
    if (!obj) {
      res.status(404).json(formatError('NOT_FOUND', 'Photo bytes missing from store', req.correlationId));
      return;
    }
    res.setHeader('content-type', obj.contentType);
    res.setHeader('x-photo-version', String(appRes.rows[0].photo_version));
    res.send(obj.body);
  }
);

app.post(
  '/api/applications/:candidateId/waiver',
  requireAuth,
  requireRole('CONTROLLER', 'SYSTEM'),
  async (req, res) => {
    await clock.sync?.();
    const candidateId = String(req.params.candidateId);
    const reason = String(req.body?.reason || '').trim();
    if (!reason) {
      res.status(400).json(formatError('REASON_REQUIRED', 'Waiver approval requires an explicit reason', req.correlationId));
      return;
    }

    const out = await db.transaction(async (tx) => {
      const appRes = await tx.query<ApplicationRow>(`SELECT * FROM applications WHERE candidate_id = $1`, [
        candidateId,
      ]);
      if (appRes.rows.length === 0) {
        return { error: { status: 404, code: 'NOT_FOUND', message: 'Application not found' } };
      }
      const application = appRes.rows[0];
      const purposeRef = `FEE:${application.exam_id}:${candidateId}`;
      const payRes = await tx.query<PaymentPurposeRow>(
        `SELECT * FROM payment_purposes WHERE purpose_ref = $1`,
        [purposeRef]
      );
      if (payRes.rows.length > 0 && ['PENDING', 'CAPTURED', 'UNDER_REVIEW'].includes(payRes.rows[0].state)) {
        return {
          error: {
            status: 409,
            code: 'WAIVER_MUTUALLY_EXCLUSIVE',
            message: 'Verified full waiver is mutually exclusive with an active or captured payment.',
          },
        };
      }

      const waiverId = `WVR-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      await tx.query(
        `INSERT INTO fee_waivers (waiver_id, candidate_id, exam_id, reason, approved_by, approved_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (candidate_id) DO NOTHING`,
        [waiverId, candidateId, application.exam_id, reason, req.session!.userId, clock.nowIso()]
      );

      let updated = application;
      if (application.status !== 'ELIGIBLE') {
        const uRes = await tx.query<ApplicationRow>(
          `UPDATE applications
           SET status = 'ELIGIBLE', eligibility_source = 'WAIVER', version = $2, updated_at = NOW()
           WHERE candidate_id = $1
           RETURNING *`,
          [candidateId, application.version + 1]
        );
        updated = uRes.rows[0];
        if (updated.photo_version >= 1) {
          await enqueueOutbox(
            tx,
            'admissions.application.eligible',
            buildEligibleEnvelope(updated, 'WAIVER', req.correlationId)
          );
        }
      }
      return { waiverId, application: updated };
    });

    if ('error' in out && out.error) {
      res.status(out.error.status).json(formatError(out.error.code, out.error.message, req.correlationId));
      return;
    }
    await outboxRelay.flushOnce();
    res.json(out);
  }
);

app.post(
  '/api/applications/:candidateId/pay',
  requireAuth,
  requireRole('CANDIDATE', 'SYSTEM'),
  async (req, res) => {
    await clock.sync?.();
    const candidateId = String(req.params.candidateId);
    if (req.session!.role === 'CANDIDATE' && req.session!.candidateId !== candidateId) {
      res.status(403).json(formatError('FORBIDDEN', 'Cannot initiate payment for another candidate', req.correlationId));
      return;
    }

    const prep = await db.transaction(async (tx) => {
      const appRes = await tx.query<ApplicationRow>(`SELECT * FROM applications WHERE candidate_id = $1`, [
        candidateId,
      ]);
      if (appRes.rows.length === 0) {
        return { error: { status: 404, code: 'NOT_FOUND', message: 'Application not found' } };
      }
      const application = appRes.rows[0];
      if (application.photo_version < 1) {
        return {
          error: {
            status: 400,
            code: 'PHOTO_REQUIRED',
            message: 'Upload an eligible photograph before paying the examination fee.',
          },
        };
      }
      const waiver = await tx.query(`SELECT * FROM fee_waivers WHERE candidate_id = $1`, [candidateId]);
      if (waiver.rows.length > 0) {
        return {
          error: {
            status: 409,
            code: 'WAIVED_APPLICATION',
            message: 'Verified full waiver already applies; gateway payment is not permitted.',
          },
        };
      }

      const purposeRef = `FEE:${application.exam_id}:${candidateId}`;
      const existingRes = await tx.query<PaymentPurposeRow>(
        `SELECT * FROM payment_purposes WHERE purpose_ref = $1`,
        [purposeRef]
      );
      if (existingRes.rows.length > 0) {
        const p = existingRes.rows[0];
        if (p.state === 'PENDING' || p.state === 'UNDER_REVIEW') {
          return {
            error: {
              status: 409,
              code: 'PAYMENT_UNRESOLVED',
              message:
                'We are checking your payment. Please do not pay again while provider status is unresolved.',
              details: { purposeRef, state: p.state },
            },
          };
        }
        if (p.state === 'CAPTURED') {
          return {
            error: {
              status: 409,
              code: 'ALREADY_CAPTURED',
              message: 'Payment has already been received for this application.',
              details: { purposeRef, receiptNo: p.receipt_no },
            },
          };
        }
        // Only definitively FAILED allows retry with same purpose (or new key on closed failure)
        const updated = await tx.query<PaymentPurposeRow>(
          `UPDATE payment_purposes SET state = 'PENDING', updated_at = NOW() WHERE purpose_ref = $1 RETURNING *`,
          [purposeRef]
        );
        return { purpose: updated.rows[0] };
      }

      const idemKey = `IDEM-${crypto.createHash('sha256').update(purposeRef).digest('hex').slice(0, 16)}`;
      const inserted = await tx.query<PaymentPurposeRow>(
        `INSERT INTO payment_purposes (purpose_ref, candidate_id, purpose_type, amount_paise, currency, idempotency_key, state)
         VALUES ($1,$2,'EXAM_FEE',$3,$4,$5,'PENDING')
         RETURNING *`,
        [purposeRef, candidateId, EXAM_FEE_PAISE, CURRENCY, idemKey]
      );
      return { purpose: inserted.rows[0] };
    });

    if ('error' in prep && prep.error) {
      res
        .status(prep.error.status)
        .json(formatError(prep.error.code, prep.error.message, req.correlationId, prep.error.details));
      return;
    }

    const purpose = prep.purpose!;
    try {
      const gwRes = await fetch(`${SIMULATORS_URL}/gateway/payments`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-correlation-id': req.correlationId,
        },
        body: JSON.stringify({
          purposeRef: purpose.purpose_ref,
          idempotencyKey: purpose.idempotency_key,
          amountPaise: purpose.amount_paise,
          currency: purpose.currency,
          callbackUrl: `${ADMISSIONS_URL}/api/payments/webhook`,
        }),
        signal: AbortSignal.timeout(4000),
      });

      if (!gwRes.ok) {
        // Timed out / 504 -> stay PENDING! Never mark FAILED on timeout.
        await db.query(
          `UPDATE payment_purposes SET reconcile_note = $2, updated_at = NOW() WHERE purpose_ref = $1 AND state = 'PENDING'`,
          [
            purpose.purpose_ref,
            `Gateway returned HTTP ${gwRes.status}; awaiting callback or status reconciliation.`,
          ]
        );
        res.status(202).json({
          status: 'PENDING',
          purposeRef: purpose.purpose_ref,
          message: 'We are checking your payment. Please do not pay again.',
        });
        return;
      }

      const gwBody = (await gwRes.json()) as {
        providerRef: string;
        status: 'CAPTURED' | 'FAILED';
        amountPaise: number;
        currency: string;
      };
      if (gwBody.status === 'FAILED') {
        await db.query(
          `UPDATE payment_purposes SET state = 'FAILED', provider_ref = $2, reconcile_note = 'Provider returned definitive failure', updated_at = NOW()
           WHERE purpose_ref = $1 AND state <> 'CAPTURED'`,
          [purpose.purpose_ref, gwBody.providerRef]
        );
        res.status(402).json(formatError('PAYMENT_FAILED', 'Payment declined by provider', req.correlationId));
        return;
      }

      // If synchronous response returned CAPTURED, record capture idempotently (webhook may also arrive)
      const cap = await db.transaction((tx) =>
        applyPaymentCaptureTx(tx, {
          purposeRef: purpose.purpose_ref,
          providerRef: gwBody.providerRef,
          amountPaise: gwBody.amountPaise,
          currency: gwBody.currency,
          callbackEventId: null,
          correlationId: req.correlationId,
          idempotencyKey: purpose.idempotency_key,
        })
      );
      await outboxRelay.flushOnce();
      res.json({
        status: 'CAPTURED',
        purposeRef: purpose.purpose_ref,
        receiptNo: cap.purpose.receipt_no,
        message: 'Payment received. Your application is complete.',
      });
    } catch {
      await db.query(
        `UPDATE payment_purposes SET reconcile_note = 'Network timeout contacting payment provider; status unresolved.', updated_at = NOW()
         WHERE purpose_ref = $1 AND state = 'PENDING'`,
        [purpose.purpose_ref]
      );
      res.status(202).json({
        status: 'PENDING',
        purposeRef: purpose.purpose_ref,
        message: 'We are checking your payment. Please do not pay again.',
      });
    }
  }
);

app.post('/api/payments/webhook', async (req, res) => {
  await clock.sync?.();
  const signature = req.header('x-gateway-signature') || '';
  const raw = JSON.stringify(req.body);
  if (!verifyHmacPayload(raw, signature, WEBHOOK_SECRET)) {
    res.status(401).json(formatError('INVALID_SIGNATURE', 'Gateway webhook signature mismatch', req.correlationId));
    return;
  }

  const body = req.body as {
    callbackEventId: string;
    providerRef: string;
    purposeRef: string;
    idempotencyKey: string;
    amountPaise: number;
    currency: string;
    status: 'CAPTURED' | 'FAILED';
  };

  const result = await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO payment_evidence (id, purpose_ref, source, observed_status, provider_ref, raw_json, recorded_at)
       VALUES ($1,$2,'CALLBACK',$3,$4,$5::jsonb,$6)`,
      [
        `evd-${crypto.randomUUID()}`,
        body.purposeRef,
        body.status,
        body.providerRef,
        raw,
        clock.nowIso(),
      ]
    );

    // Check callback_event_id deduplication
    const seenCb = await tx.query(`SELECT id FROM payment_ledger WHERE callback_event_id = $1`, [
      body.callbackEventId,
    ]);
    if (seenCb.rows.length > 0) {
      telemetry.inc('payments.duplicate_callback_suppressed');
      return { deduplicated: true, status: 'CAPTURED' };
    }

    const purpRes = await tx.query<PaymentPurposeRow>(
      `SELECT * FROM payment_purposes WHERE purpose_ref = $1`,
      [body.purposeRef]
    );
    if (purpRes.rows.length === 0) {
      return { notFound: true };
    }
    const purpose = purpRes.rows[0];

    // Never turn a CAPTURED payment back into UNPAID or FAILED
    if (purpose.state === 'CAPTURED') {
      telemetry.inc('payments.late_callback_ignored');
      return { deduplicated: true, status: 'CAPTURED', note: 'Already captured; late callback ignored' };
    }

    if (body.status === 'CAPTURED') {
      const cap = await applyPaymentCaptureTx(tx, {
        purposeRef: body.purposeRef,
        providerRef: body.providerRef,
        amountPaise: body.amountPaise,
        currency: body.currency,
        callbackEventId: body.callbackEventId,
        correlationId: req.correlationId,
        idempotencyKey: `${purpose.idempotency_key}:cb`,
      });
      return { deduplicated: cap.alreadyCaptured, status: 'CAPTURED', receiptNo: cap.purpose.receipt_no };
    }

    await tx.query(
      `UPDATE payment_purposes SET state = 'FAILED', provider_ref = $2, reconcile_note = 'Gateway callback reported failure', updated_at = NOW()
       WHERE purpose_ref = $1 AND state <> 'CAPTURED'`,
      [body.purposeRef, body.providerRef]
    );
    return { deduplicated: false, status: 'FAILED' };
  });

  if ('notFound' in result) {
    res.status(404).json(formatError('UNKNOWN_PURPOSE', 'Payment purpose not found', req.correlationId));
    return;
  }

  await outboxRelay.flushOnce();
  res.json({ ok: true, ...result });
});

app.post('/api/payments/:purposeRef/reconcile', requireAuth, async (req, res) => {
  await clock.sync?.();
  const purposeRef = decodeURIComponent(String(req.params.purposeRef));
  const purpRes = await db.query<PaymentPurposeRow>(`SELECT * FROM payment_purposes WHERE purpose_ref = $1`, [
    purposeRef,
  ]);
  if (purpRes.rows.length === 0) {
    res.status(404).json(formatError('NOT_FOUND', 'Payment purpose not found', req.correlationId));
    return;
  }
  const purpose = purpRes.rows[0];
  if (req.session!.role === 'CANDIDATE' && req.session!.candidateId !== purpose.candidate_id) {
    res.status(403).json(formatError('FORBIDDEN', 'Cannot reconcile another candidate payment', req.correlationId));
    return;
  }
  if (purpose.state === 'CAPTURED') {
    res.json({ status: 'CAPTURED', purpose, note: 'Already settled' });
    return;
  }

  const statusRes = await fetch(
    `${SIMULATORS_URL}/gateway/payments/status/${encodeURIComponent(purposeRef)}`,
    { headers: { 'x-correlation-id': req.correlationId } }
  );
  const gwStatus = (await statusRes.json()) as {
    status: string;
    providerRef?: string;
    amountPaise?: number;
    currency?: string;
    settledCaptureStatus?: string;
  };

  const out = await db.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO payment_evidence (id, purpose_ref, source, observed_status, provider_ref, raw_json, recorded_at)
       VALUES ($1,$2,'STATUS_QUERY',$3,$4,$5::jsonb,$6)`,
      [
        `evd-${crypto.randomUUID()}`,
        purposeRef,
        gwStatus.status,
        gwStatus.providerRef || null,
        JSON.stringify(gwStatus),
        clock.nowIso(),
      ]
    );

    const evidenceRows = await tx.query<{ source: string; observed_status: string }>(
      `SELECT source, observed_status FROM payment_evidence WHERE purpose_ref = $1`,
      [purposeRef]
    );
    const statuses = new Set(evidenceRows.rows.map((r) => r.observed_status));
    if (statuses.has('CAPTURED') && (statuses.has('FAILED') || gwStatus.status === 'FAILED')) {
      // Contradictory evidence: do NOT authorise another debit; place UNDER_REVIEW cleanly
      const updated = await tx.query<PaymentPurposeRow>(
        `UPDATE payment_purposes
         SET state = 'UNDER_REVIEW',
             reconcile_note = 'Contradictory gateway callback and status query evidence recorded; awaiting settlement check without another debit.',
             updated_at = NOW()
         WHERE purpose_ref = $1 AND state <> 'CAPTURED'
         RETURNING *`,
        [purposeRef]
      );
      return {
        status: updated.rows[0]?.state || purpose.state,
        purpose: updated.rows[0] || purpose,
        contradictory: true,
        message: 'We are checking your payment with the bank. Please do not pay again.',
      };
    }

    if (gwStatus.status === 'CAPTURED' && gwStatus.providerRef) {
      const cap = await applyPaymentCaptureTx(tx, {
        purposeRef,
        providerRef: gwStatus.providerRef,
        amountPaise: gwStatus.amountPaise || purpose.amount_paise,
        currency: gwStatus.currency || purpose.currency,
        callbackEventId: null,
        correlationId: req.correlationId,
        idempotencyKey: `${purpose.idempotency_key}:reconcile`,
      });
      return {
        status: 'CAPTURED',
        purpose: cap.purpose,
        contradictory: false,
        message: 'Payment received. Your application is complete.',
      };
    }

    return {
      status: purpose.state,
      purpose,
      contradictory: false,
      message: 'Payment status still unresolved; please check again shortly without paying twice.',
    };
  });

  await outboxRelay.flushOnce();
  res.json(out);
});

// Objections & ₹100 Fee + Separate Auditable Refund
const ObjectionSchema = z.object({
  candidateId: z.string(),
  examId: z.string().default(DEFAULT_EXAM_ID),
  shiftId: z.string(),
  paperId: z.string(),
  questionNumber: z.number().int().min(1).max(150),
  provisionalKeyVersion: z.number().int().min(1),
  suggestedAnswer: z.string().min(1),
  rationale: z.string().min(3),
  closingAt: z.string().default('2026-12-25T17:00:00+05:30'),
});

app.post('/api/objections', requireAuth, requireRole('CANDIDATE', 'SYSTEM'), async (req, res) => {
  await clock.sync?.();
  const parsed = ObjectionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json(formatError('VALIDATION_ERROR', 'Invalid objection payload', req.correlationId, parsed.error.flatten()));
    return;
  }
  const input = parsed.data;
  if (req.session!.role === 'CANDIDATE' && req.session!.candidateId !== input.candidateId) {
    res.status(403).json(formatError('FORBIDDEN', 'Cannot submit objection for another candidate', req.correlationId));
    return;
  }
  if (clock.epochMs() > new Date(input.closingAt).getTime()) {
    res.status(409).json(formatError('OBJECTION_WINDOW_CLOSED', 'Objection closing time has passed', req.correlationId));
    return;
  }

  const purposeRef = `OBJ:${input.examId}:${input.candidateId}:${input.paperId}:Q${input.questionNumber}`;
  const idemKey = `IDEM-${crypto.createHash('sha256').update(purposeRef).digest('hex').slice(0, 16)}`;

  // Ensure payment purpose row exists before calling gateway
  await db.transaction(async (tx) => {
    const existing = await tx.query(`SELECT purpose_ref FROM payment_purposes WHERE purpose_ref = $1`, [purposeRef]);
    if (existing.rows.length === 0) {
      await tx.query(
        `INSERT INTO payment_purposes (purpose_ref, candidate_id, purpose_type, amount_paise, currency, idempotency_key, state)
         VALUES ($1,$2,'OBJECTION_FEE',$3,$4,$5,'PENDING')`,
        [purposeRef, input.candidateId, OBJECTION_FEE_PAISE, CURRENCY, idemKey]
      );
    }
  });

  const gwRes = await fetch(`${SIMULATORS_URL}/gateway/payments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-correlation-id': req.correlationId },
    body: JSON.stringify({
      purposeRef,
      idempotencyKey: idemKey,
      amountPaise: OBJECTION_FEE_PAISE,
      currency: CURRENCY,
      callbackUrl: `${ADMISSIONS_URL}/api/payments/webhook`,
    }),
  });
  if (!gwRes.ok) {
    res.status(202).json({ status: 'PENDING', purposeRef, message: 'Objection payment pending confirmation.' });
    return;
  }
  const gwBody = (await gwRes.json()) as { providerRef: string; amountPaise: number; currency: string };

  const objectionId = `OBJ-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const objRow = await db.transaction(async (tx) => {
    await applyPaymentCaptureTx(tx, {
      purposeRef,
      providerRef: gwBody.providerRef,
      amountPaise: gwBody.amountPaise,
      currency: gwBody.currency,
      callbackEventId: null,
      correlationId: req.correlationId,
      idempotencyKey: idemKey,
    });
    const inserted = await tx.query(
      `INSERT INTO objections (
        objection_id, candidate_id, exam_id, shift_id, paper_id, question_number,
        provisional_key_version, suggested_answer, rationale, closing_at, payment_purpose_ref, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      RETURNING *`,
      [
        objectionId,
        input.candidateId,
        input.examId,
        input.shiftId,
        input.paperId,
        input.questionNumber,
        input.provisionalKeyVersion,
        input.suggestedAnswer,
        input.rationale,
        input.closingAt,
        purposeRef,
        clock.nowIso(),
      ]
    );
    return inserted.rows[0];
  });

  res.status(201).json({ objection: objRow });
});

app.get('/api/objections', requireAuth, async (req, res) => {
  if (req.session!.role === 'CANDIDATE') {
    const rows = await db.query(`SELECT * FROM objections WHERE candidate_id = $1 ORDER BY created_at DESC`, [
      req.session!.candidateId,
    ]);
    res.json({ objections: rows.rows });
    return;
  }
  if (!['EXPERT', 'CONTROLLER', 'PUBLISHER', 'SYSTEM'].includes(req.session!.role)) {
    res.status(403).json(formatError('FORBIDDEN', 'Role cannot inspect objections', req.correlationId));
    return;
  }
  const rows = await db.query(`SELECT * FROM objections ORDER BY created_at DESC`);
  res.json({ objections: rows.rows });
});

app.post(
  '/api/objections/:objectionId/adjudicate',
  requireAuth,
  requireRole('EXPERT', 'SYSTEM'),
  async (req, res) => {
    await clock.sync?.();
    const { decision, reason } = req.body as { decision: 'UPHELD' | 'REJECTED'; reason: string };
    if (!['UPHELD', 'REJECTED'].includes(decision) || !reason?.trim()) {
      res.status(400).json(formatError('VALIDATION_ERROR', 'Decision (UPHELD/REJECTED) and reason are required', req.correlationId));
      return;
    }
    const updated = await db.query(
      `UPDATE objections
       SET adjudication_status = $2, adjudicator_reason = $3, adjudicated_by = $4, adjudicated_at = $5
       WHERE objection_id = $1
       RETURNING *`,
      [req.params.objectionId, decision, reason.trim(), req.session!.userId, clock.nowIso()]
    );
    if (updated.rows.length === 0) {
      res.status(404).json(formatError('NOT_FOUND', 'Objection not found', req.correlationId));
      return;
    }
    res.json({ objection: updated.rows[0] });
  }
);

app.post(
  '/api/objections/:objectionId/refund',
  requireAuth,
  requireRole('EXPERT', 'CONTROLLER', 'SYSTEM'),
  async (req, res) => {
    await clock.sync?.();
    const objRes = await db.query<{
      objection_id: string;
      candidate_id: string;
      adjudication_status: string;
      payment_purpose_ref: string;
      refund_status: string;
      refund_idempotency_key: string | null;
      refund_provider_ref: string | null;
    }>(`SELECT * FROM objections WHERE objection_id = $1`, [req.params.objectionId]);

    if (objRes.rows.length === 0) {
      res.status(404).json(formatError('NOT_FOUND', 'Objection not found', req.correlationId));
      return;
    }
    const obj = objRes.rows[0];
    if (obj.adjudication_status !== 'UPHELD') {
      res.status(409).json(formatError('NOT_UPHELD', 'Only upheld objections are eligible for refund', req.correlationId));
      return;
    }
    if (obj.refund_status === 'REFUNDED') {
      res.json({
        objection: obj,
        idempotentReplay: true,
        refundProviderRef: obj.refund_provider_ref,
      });
      return;
    }

    const purpRes = await db.query<PaymentPurposeRow>(
      `SELECT * FROM payment_purposes WHERE purpose_ref = $1`,
      [obj.payment_purpose_ref]
    );
    const capture = purpRes.rows[0];
    if (!capture || capture.state !== 'CAPTURED') {
      res.status(409).json(formatError('NO_CAPTURE', 'No captured objection fee found', req.correlationId));
      return;
    }

    // Check total refunded never exceeds captured
    const sumRes = await db.query<{ total: string }>(
      `SELECT COALESCE(SUM(amount_paise), 0)::text AS total FROM payment_ledger WHERE purpose_ref = $1 AND entry_type = 'REFUND'`,
      [obj.payment_purpose_ref]
    );
    const alreadyRefunded = Number(sumRes.rows[0]?.total || 0);
    if (alreadyRefunded + OBJECTION_FEE_PAISE > capture.amount_paise) {
      res.status(409).json(formatError('REFUND_EXCEEDS_CAPTURE', 'Refund would exceed captured amount', req.correlationId));
      return;
    }

    const refundIdemKey = obj.refund_idempotency_key || `RFND-${capture.provider_ref}-${obj.objection_id}`;
    await db.query(`UPDATE objections SET refund_idempotency_key = $2 WHERE objection_id = $1`, [
      obj.objection_id,
      refundIdemKey,
    ]);

    const gwRes = await fetch(`${SIMULATORS_URL}/gateway/refunds`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-correlation-id': req.correlationId },
      body: JSON.stringify({
        purposeRef: obj.payment_purpose_ref,
        refundIdempotencyKey: refundIdemKey,
        amountPaise: OBJECTION_FEE_PAISE,
        objectionId: obj.objection_id,
      }),
    });
    if (!gwRes.ok) {
      const errBody = await gwRes.json().catch(() => ({}));
      res.status(gwRes.status).json(errBody);
      return;
    }
    const gwRefund = (await gwRes.json()) as { refundRef: string };

    const updatedObj = await db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO payment_ledger (
          id, purpose_ref, candidate_id, entry_type, amount_paise,
          provider_ref, callback_event_id, idempotency_key, correlation_id, recorded_at
        ) VALUES ($1,$2,$3,'REFUND',$4,$5,NULL,$6,$7,$8)
        ON CONFLICT (idempotency_key) DO NOTHING`,
        [
          `led-${crypto.randomUUID()}`,
          obj.payment_purpose_ref,
          obj.candidate_id,
          OBJECTION_FEE_PAISE,
          gwRefund.refundRef,
          refundIdemKey,
          req.correlationId,
          clock.nowIso(),
        ]
      );
      const u = await tx.query(
        `UPDATE objections SET refund_status = 'REFUNDED', refund_provider_ref = $2 WHERE objection_id = $1 RETURNING *`,
        [obj.objection_id, gwRefund.refundRef]
      );
      return u.rows[0];
    });

    res.json({ objection: updatedObj, refundProviderRef: gwRefund.refundRef });
  }
);

app.get('/api/internal/ledger', requireAuth, requireRole('CONTROLLER', 'SYSTEM'), async (_req, res) => {
  const purposes = await db.query(`SELECT * FROM payment_purposes ORDER BY created_at ASC`);
  const ledger = await db.query(`SELECT * FROM payment_ledger ORDER BY recorded_at ASC`);
  const evidence = await db.query(`SELECT * FROM payment_evidence ORDER BY recorded_at ASC`);
  res.json({ purposes: purposes.rows, ledger: ledger.rows, evidence: evidence.rows });
});

app.get('/api/trace/:correlationId', requireAuth, async (req, res) => {
  res.json({
    service: 'admissions-payments',
    traces: telemetry.getTracesByCorrelation(String(req.params.correlationId)),
    counters: telemetry.getCounters(),
  });
});

app.post('/internal/test/reset', requireTestControls, async (_req, res) => {
  await db.transaction(async (tx) => {
    await tx.query(`DELETE FROM objections`);
    await tx.query(`DELETE FROM fee_waivers`);
    await tx.query(`DELETE FROM payment_evidence`);
    await tx.query(`DELETE FROM payment_ledger`);
    await tx.query(`DELETE FROM payment_purposes`);
    await tx.query(`DELETE FROM applications`);
    await tx.query(`DELETE FROM outbox_events`);
    await tx.query(`DELETE FROM inbox_events`);
    await tx.query(`DELETE FROM aggregate_versions`);
    await tx.query(`DELETE FROM stale_or_conflicting_events`);
  });
  res.json({ ok: true });
});

app.listen(PORT, () => {
  process.stdout.write(`admissions-payments listening on http://127.0.0.1:${PORT}\n`);
});
