import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import {
  CURRENCY,
  QUESTIONS_PER_PAPER,
  SHIFTS,
  buildServiceUrl,
  resolveRuntimeKey,
  signAuthToken,
  signHmacPayload,
  verifyHmacPayload,
  formatError,
} from '@pariksha/contracts';
import { createServiceClock } from '@pariksha/clock';
import { ServiceTelemetry, correlationMiddleware } from '@pariksha/tracing';
import { requireTestControls } from '@pariksha/infra';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../../..');
const PORT = Number(process.env.SIMULATORS_PORT || 4005);
const WEBHOOK_SECRET = resolveRuntimeKey('WEBHOOK_HMAC_SECRET');
const DEPT_SECRET = resolveRuntimeKey('DEPT_HMAC_SECRET');
const getRequestOrigin = (req?: express.Request): string => {
  if (process.env.PUBLIC_ORIGIN) return process.env.PUBLIC_ORIGIN;
  if (req) {
    const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (host) return `${proto}://${host}`;
  }
  return '';
};
const getAdmissionsUrl = (req?: express.Request) =>
  process.env.ADMISSIONS_URL || getRequestOrigin(req) || 'http://127.0.0.1:4001';
const getAllocationUrl = () => process.env.ALLOCATION_URL || 'http://127.0.0.1:4002';
const getScoringUrl = (req?: express.Request) =>
  process.env.SCORING_URL || getRequestOrigin(req) || 'http://127.0.0.1:4003';
const getLocalInfraUrl = () => process.env.LOCAL_INFRA_URL || 'http://127.0.0.1:4090';

const clock = createServiceClock();
const telemetry = new ServiceTelemetry('simulators');

export interface GatewayFaultSwitches {
  timeoutOnConfirm: boolean;
  duplicateCallback: boolean;
  contradictoryStatus: boolean;
  forceFail: boolean;
  refundFail: boolean;
}

export interface MessagingFaultSwitches {
  smsRateLimitPerSec: number;
  smsSilentDropEveryN: number; // 0 = disabled, N = drop every Nth SMS silently
  whatsappFallbackEnabled: boolean;
}

export interface DepartmentFaultSwitches {
  outage: boolean;
}

const gatewayFaults: GatewayFaultSwitches = {
  timeoutOnConfirm: false,
  duplicateCallback: false,
  contradictoryStatus: false,
  forceFail: false,
  refundFail: false,
};

const messagingFaults: MessagingFaultSwitches = {
  smsRateLimitPerSec: 100,
  smsSilentDropEveryN: 0,
  whatsappFallbackEnabled: true,
};

const departmentFaults: DepartmentFaultSwitches = {
  outage: false,
};

interface GatewayCapture {
  providerRef: string;
  purposeRef: string;
  idempotencyKey: string;
  amountPaise: number;
  currency: string;
  status: 'CAPTURED' | 'FAILED';
  capturedAt: string;
  refundedPaise: number;
  callbackUrl: string;
  refunds: Array<{
    refundRef: string;
    refundIdempotencyKey: string;
    objectionId: string;
    amountPaise: number;
    refundedAt: string;
  }>;
}

const capturesByPurpose = new Map<string, GatewayCapture>();
const capturesByIdemKey = new Map<string, GatewayCapture>();
const refundsByIdemKey = new Map<string, GatewayCapture['refunds'][number]>();

interface DeliveryRecord {
  id: string;
  channel: 'SMS' | 'WHATSAPP';
  providerIdempotencyKey: string;
  candidateId: string;
  revisionNumber: number;
  status: 'ACCEPTED' | 'RATE_LIMITED' | 'SILENTLY_DROPPED_SIMULATED';
  providerAckId: string | null;
  attemptedAt: string;
  note: string;
}

const notificationLedger: DeliveryRecord[] = [];
const notifByIdemKey = new Map<string, DeliveryRecord>();
let smsAttemptsInCurrentSec = 0;
let smsWindowSec = 0;
let smsCounter = 0;

interface DeptReceivedEvent {
  eventId: string;
  revisionNumber: number;
  departmentId: string;
  occurredAt: string;
  receivedAt: string;
  payload: unknown;
}

const deptReceived = new Map<string, DeptReceivedEvent>();

async function deliverGatewayCallback(capture: GatewayCapture, correlationId: string, callbackEventId?: string) {
  await clock.sync?.(true);
  const evtId = callbackEventId || `gw-cb-${crypto.randomUUID()}`;
  const body = {
    callbackEventId: evtId,
    providerRef: capture.providerRef,
    purposeRef: capture.purposeRef,
    idempotencyKey: capture.idempotencyKey,
    amountPaise: capture.amountPaise,
    currency: capture.currency,
    status: capture.status,
    occurredAt: clock.nowIso(),
  };
  const raw = JSON.stringify(body);
  const signature = signHmacPayload(raw, WEBHOOK_SECRET);
  const res = await fetch(capture.callbackUrl || buildServiceUrl(getAdmissionsUrl(), '/api/payments/webhook'), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-gateway-signature': signature,
      'x-correlation-id': correlationId,
    },
    body: raw,
  });
  return { status: res.status, callbackEventId: evtId, body: await res.json().catch(() => null) };
}

const app: express.Express = express();
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(correlationMiddleware(telemetry));
// Align Vercel Services public rewrite (/api/demo/*) with local Vite proxy (/api/demo/* -> /internal/demo/*)
app.use((req, _res, next) => {
  if (req.url === '/api/demo' || req.url.startsWith('/api/demo/')) {
    req.url = `/internal/demo${req.url.slice('/api/demo'.length)}`;
  }
  next();
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'simulators' });
});

// Fault control endpoints (strictly gated by ENABLE_TEST_CONTROLS=true)
app.get('/internal/faults', requireTestControls, (_req, res) => {
  res.json({ gatewayFaults, messagingFaults, departmentFaults });
});

app.post('/internal/faults/gateway', requireTestControls, (req, res) => {
  Object.assign(gatewayFaults, req.body || {});
  res.json({ ok: true, gatewayFaults });
});

app.post('/internal/faults/messaging', requireTestControls, (req, res) => {
  Object.assign(messagingFaults, req.body || {});
  res.json({ ok: true, messagingFaults });
});

app.post('/internal/faults/department', requireTestControls, (req, res) => {
  Object.assign(departmentFaults, req.body || {});
  res.json({ ok: true, departmentFaults });
});

app.post('/internal/reset', requireTestControls, (_req, res) => {
  gatewayFaults.timeoutOnConfirm = false;
  gatewayFaults.duplicateCallback = false;
  gatewayFaults.contradictoryStatus = false;
  gatewayFaults.forceFail = false;
  gatewayFaults.refundFail = false;
  messagingFaults.smsRateLimitPerSec = 100;
  messagingFaults.smsSilentDropEveryN = 0;
  messagingFaults.whatsappFallbackEnabled = true;
  departmentFaults.outage = false;
  capturesByPurpose.clear();
  capturesByIdemKey.clear();
  refundsByIdemKey.clear();
  notificationLedger.length = 0;
  notifByIdemKey.clear();
  deptReceived.clear();
  smsAttemptsInCurrentSec = 0;
  smsCounter = 0;
  res.json({ ok: true });
});

// Payment Gateway Simulator API
app.post('/gateway/payments', async (req, res) => {
  await clock.sync?.(true);
  const { purposeRef, idempotencyKey, amountPaise, currency = CURRENCY, callbackUrl } = req.body as {
    purposeRef: string;
    idempotencyKey: string;
    amountPaise: number;
    currency?: string;
    callbackUrl?: string;
  };

  if (!purposeRef || !idempotencyKey || !amountPaise) {
    res.status(400).json(formatError('BAD_REQUEST', 'Missing required payment fields', req.correlationId));
    return;
  }

  const existingByPurpose = capturesByPurpose.get(purposeRef);
  if (existingByPurpose && existingByPurpose.status === 'CAPTURED') {
    if (gatewayFaults.timeoutOnConfirm) {
      res.status(504).json(formatError('GATEWAY_TIMEOUT', 'Simulated gateway response timeout after capture', req.correlationId));
      return;
    }
    res.json({
      providerRef: existingByPurpose.providerRef,
      purposeRef: existingByPurpose.purposeRef,
      status: existingByPurpose.status,
      amountPaise: existingByPurpose.amountPaise,
      currency: existingByPurpose.currency,
      idempotentReplay: true,
    });
    return;
  }

  const existingByKey = capturesByIdemKey.get(idempotencyKey);
  if (existingByKey) {
    res.json({
      providerRef: existingByKey.providerRef,
      purposeRef: existingByKey.purposeRef,
      status: existingByKey.status,
      amountPaise: existingByKey.amountPaise,
      currency: existingByKey.currency,
      idempotentReplay: true,
    });
    return;
  }

  const status: 'CAPTURED' | 'FAILED' = gatewayFaults.forceFail ? 'FAILED' : 'CAPTURED';
  const capture: GatewayCapture = {
    providerRef: `PGW-${crypto.randomUUID().slice(0, 12).toUpperCase()}`,
    purposeRef,
    idempotencyKey,
    amountPaise,
    currency,
    status,
    capturedAt: clock.nowIso(),
    refundedPaise: 0,
    callbackUrl: callbackUrl || buildServiceUrl(getAdmissionsUrl(req), '/api/payments/webhook'),
    refunds: [],
  };
  capturesByPurpose.set(purposeRef, capture);
  capturesByIdemKey.set(idempotencyKey, capture);
  telemetry.log('info', req.correlationId, `Gateway recorded ${status} for ${purposeRef}`, {
    providerRef: capture.providerRef,
    amountPaise,
  });

  if (gatewayFaults.timeoutOnConfirm) {
    // Debit actually succeeded in gateway, but HTTP response timed out!
    res.status(504).json(
      formatError('GATEWAY_TIMEOUT', 'Simulated gateway response timeout; status unresolved', req.correlationId)
    );
    return;
  }

  // Deliver callback (plus duplicate if configured)
  const cb1 = await deliverGatewayCallback(capture, req.correlationId);
  if (gatewayFaults.duplicateCallback) {
    await deliverGatewayCallback(capture, req.correlationId, cb1.callbackEventId);
  }

  res.json({
    providerRef: capture.providerRef,
    purposeRef: capture.purposeRef,
    status: capture.status,
    amountPaise: capture.amountPaise,
    currency: capture.currency,
  });
});

app.get('/gateway/payments/status/:purposeRef', async (req, res) => {
  await clock.sync?.(true);
  const capture = capturesByPurpose.get(req.params.purposeRef);
  if (!capture) {
    res.status(404).json({ purposeRef: req.params.purposeRef, status: 'NOT_FOUND' });
    return;
  }
  if (gatewayFaults.contradictoryStatus) {
    res.json({
      providerRef: capture.providerRef,
      purposeRef: capture.purposeRef,
      status: 'FAILED',
      note: 'Simulated contradictory status query response (settled capture exists in reconciliation ledger)',
      settledCaptureStatus: capture.status,
    });
    return;
  }
  res.json({
    providerRef: capture.providerRef,
    purposeRef: capture.purposeRef,
    status: capture.status,
    amountPaise: capture.amountPaise,
    currency: capture.currency,
    capturedAt: capture.capturedAt,
  });
});

app.post('/internal/gateway/deliver-callback', requireTestControls, async (req, res) => {
  const { purposeRef, callbackEventId, overrideStatus } = req.body as {
    purposeRef: string;
    callbackEventId?: string;
    overrideStatus?: 'CAPTURED' | 'FAILED';
  };
  const capture = capturesByPurpose.get(purposeRef);
  if (!capture) {
    res.status(404).json(formatError('NOT_FOUND', `No capture for ${purposeRef}`, req.correlationId));
    return;
  }
  const effective = overrideStatus ? { ...capture, status: overrideStatus } : capture;
  const result = await deliverGatewayCallback(effective, req.correlationId, callbackEventId);
  res.json(result);
});

app.get('/internal/gateway/captures', requireTestControls, (_req, res) => {
  res.json({
    captures: Array.from(capturesByPurpose.values()),
  });
});

app.post('/gateway/refunds', async (req, res) => {
  await clock.sync?.(true);
  const { purposeRef, refundIdempotencyKey, amountPaise, objectionId } = req.body as {
    purposeRef: string;
    refundIdempotencyKey: string;
    amountPaise: number;
    objectionId: string;
  };
  if (gatewayFaults.refundFail) {
    res.status(503).json(formatError('REFUND_PROVIDER_UNAVAILABLE', 'Simulated refund provider error', req.correlationId));
    return;
  }
  const existing = refundsByIdemKey.get(refundIdempotencyKey);
  if (existing) {
    res.json({ ...existing, idempotentReplay: true });
    return;
  }
  const capture = capturesByPurpose.get(purposeRef);
  if (!capture || capture.status !== 'CAPTURED') {
    res.status(404).json(formatError('CAPTURE_NOT_FOUND', 'Original capture not found', req.correlationId));
    return;
  }
  if (capture.refundedPaise + amountPaise > capture.amountPaise) {
    res.status(409).json(
      formatError('REFUND_EXCEEDS_CAPTURE', 'Refund amount exceeds original captured amount', req.correlationId)
    );
    return;
  }
  const refundRecord = {
    refundRef: `RFND-${crypto.randomUUID().slice(0, 10).toUpperCase()}`,
    refundIdempotencyKey,
    objectionId,
    amountPaise,
    refundedAt: clock.nowIso(),
  };
  capture.refundedPaise += amountPaise;
  capture.refunds.push(refundRecord);
  refundsByIdemKey.set(refundIdempotencyKey, refundRecord);
  res.json(refundRecord);
});

// SMS & WhatsApp Simulator API
app.post('/messaging/send', async (req, res) => {
  await clock.sync?.(true);
  const { channel, providerIdempotencyKey, candidateId, revisionNumber, message } = req.body as {
    channel: 'SMS' | 'WHATSAPP';
    providerIdempotencyKey: string;
    candidateId: string;
    revisionNumber: number;
    message: string;
  };
  const existing = notifByIdemKey.get(providerIdempotencyKey);
  if (existing) {
    res.json({ ...existing, idempotentReplay: true });
    return;
  }

  if (channel === 'SMS') {
    const currentSec = Math.floor(Date.now() / 1000);
    if (currentSec !== smsWindowSec) {
      smsWindowSec = currentSec;
      smsAttemptsInCurrentSec = 0;
    }
    smsAttemptsInCurrentSec += 1;
    smsCounter += 1;

    if (smsAttemptsInCurrentSec > messagingFaults.smsRateLimitPerSec) {
      const rec: DeliveryRecord = {
        id: `msg-${crypto.randomUUID().slice(0, 10)}`,
        channel: 'SMS',
        providerIdempotencyKey,
        candidateId,
        revisionNumber,
        status: 'RATE_LIMITED',
        providerAckId: null,
        attemptedAt: clock.nowIso(),
        note: `Exceeded SMS cap (${messagingFaults.smsRateLimitPerSec}/s)`,
      };
      // Do not cache RATE_LIMITED in idempotency map so fallback/retry can proceed if needed
      notificationLedger.push(rec);
      res.status(429).json(rec);
      return;
    }

    const silentDrop =
      messagingFaults.smsSilentDropEveryN > 0 && smsCounter % messagingFaults.smsSilentDropEveryN === 0;
    const rec: DeliveryRecord = {
      id: `msg-${crypto.randomUUID().slice(0, 10)}`,
      channel: 'SMS',
      providerIdempotencyKey,
      candidateId,
      revisionNumber,
      status: silentDrop ? 'SILENTLY_DROPPED_SIMULATED' : 'ACCEPTED',
      providerAckId: `SMS-ACK-${crypto.randomUUID().slice(0, 8)}`, // Provider still returns ack on silent drop!
      attemptedAt: clock.nowIso(),
      note: silentDrop
        ? 'Provider returned HTTP 202 ack but silently dropped message (unprovable delivery)'
        : `Accepted (${message.length} chars)`,
    };
    notifByIdemKey.set(providerIdempotencyKey, rec);
    notificationLedger.push(rec);
    // Simulate honest provider API returning 202 Accepted with ack ID even when silent drop occurred downstream
    res.status(202).json({
      providerAckId: rec.providerAckId,
      status: 'ACCEPTED',
      channel: 'SMS',
      providerIdempotencyKey,
    });
    return;
  }

  // WHATSAPP fallback channel
  if (!messagingFaults.whatsappFallbackEnabled) {
    res.status(503).json(formatError('WHATSAPP_DISABLED', 'Simulated WhatsApp channel disabled', req.correlationId));
    return;
  }
  const rec: DeliveryRecord = {
    id: `msg-${crypto.randomUUID().slice(0, 10)}`,
    channel: 'WHATSAPP',
    providerIdempotencyKey,
    candidateId,
    revisionNumber,
    status: 'ACCEPTED',
    providerAckId: `WA-ACK-${crypto.randomUUID().slice(0, 8)}`,
    attemptedAt: clock.nowIso(),
    note: `WhatsApp delivered (${message.length} chars)`,
  };
  notifByIdemKey.set(providerIdempotencyKey, rec);
  notificationLedger.push(rec);
  res.status(202).json({
    providerAckId: rec.providerAckId,
    status: 'ACCEPTED',
    channel: 'WHATSAPP',
    providerIdempotencyKey,
  });
});

app.get('/internal/notifications/ledger', requireTestControls, (_req, res) => {
  res.json({
    records: notificationLedger,
    summary: {
      total: notificationLedger.length,
      smsAccepted: notificationLedger.filter((r) => r.channel === 'SMS' && r.status === 'ACCEPTED').length,
      smsRateLimited: notificationLedger.filter((r) => r.status === 'RATE_LIMITED').length,
      smsSilentlyDropped: notificationLedger.filter((r) => r.status === 'SILENTLY_DROPPED_SIMULATED').length,
      whatsappAccepted: notificationLedger.filter((r) => r.channel === 'WHATSAPP' && r.status === 'ACCEPTED').length,
    },
  });
});

// Department Webhook Receiver Simulator
app.post('/department/:departmentId/webhook', (req, res) => {
  if (departmentFaults.outage) {
    res.status(503).json(formatError('DEPARTMENT_UNAVAILABLE', 'Simulated department receiver outage', req.correlationId));
    return;
  }
  const signature = req.header('x-dept-signature') || '';
  const raw = JSON.stringify(req.body);
  if (!verifyHmacPayload(raw, signature, DEPT_SECRET)) {
    res.status(401).json(formatError('INVALID_SIGNATURE', 'HMAC signature verification failed', req.correlationId));
    return;
  }
  const body = req.body as {
    eventId: string;
    revisionNumber: number;
    departmentId: string;
    occurredAt: string;
    selections: unknown[];
  };
  if (body.departmentId !== req.params.departmentId) {
    res.status(403).json(formatError('WRONG_DEPARTMENT_SCOPE', 'Event department scope mismatch', req.correlationId));
    return;
  }
  if (deptReceived.has(body.eventId)) {
    res.json({ ok: true, deduplicated: true, eventId: body.eventId });
    return;
  }
  deptReceived.set(body.eventId, {
    eventId: body.eventId,
    revisionNumber: body.revisionNumber,
    departmentId: body.departmentId,
    occurredAt: body.occurredAt,
    receivedAt: clock.nowIso(),
    payload: body,
  });
  res.json({ ok: true, deduplicated: false, eventId: body.eventId });
});

app.get('/internal/department/received', requireTestControls, (_req, res) => {
  res.json({ events: Array.from(deptReceived.values()) });
});

// Synthetic Scan Generator Helper (produces deterministic OMR sheet JSON payloads + simulated extraction)
app.post('/internal/scans/generate-sheet', requireTestControls, (req, res) => {
  const {
    candidateId,
    shiftId,
    paperId,
    answers,
    corrupt = false,
    unreadable = false,
  } = req.body as {
    candidateId: string;
    shiftId: string;
    paperId: string;
    answers?: Array<string | null>;
    corrupt?: boolean;
    unreadable?: boolean;
  };
  const finalAnswers =
    answers && answers.length === QUESTIONS_PER_PAPER
      ? answers
      : Array.from({ length: QUESTIONS_PER_PAPER }, (_, idx) => ['A', 'B', 'C', 'D'][idx % 4]);

  const sheetPayload = {
    format: 'SSRB-OMR-SCAN-V1',
    extractionMode: 'SIMULATED_OMR_V1',
    candidateId,
    shiftId,
    paperId,
    unreadable,
    simulatedAnswers: unreadable ? null : finalAnswers,
    generatedAt: clock.nowIso(),
  };
  const buf = corrupt
    ? Buffer.from('CORRUPT_BINARY_NOISE_%%%_UNPARSEABLE', 'utf8')
    : Buffer.from(JSON.stringify(sheetPayload), 'utf8');
  const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
  res.json({
    sizeBytes: buf.length,
    sha256,
    contentBase64: buf.toString('base64'),
  });
});

// Keep SCORING_URL referenced for optional simulator-initiated recovery checks
app.post('/internal/department/recover', requireTestControls, async (req, res) => {
  const { departmentId, cursor = 0, token } = req.body as {
    departmentId: string;
    cursor?: number;
    token: string;
  };
  const pullRes = await fetch(buildServiceUrl(getScoringUrl(req), `/api/departments/${departmentId}/updates?cursor=${cursor}`), {
    headers: { authorization: `Bearer ${token}`, 'x-correlation-id': req.correlationId },
  });
  const data = (await pullRes.json()) as { updates?: DeptReceivedEvent[] };
  let applied = 0;
  for (const upd of data.updates || []) {
    if (!deptReceived.has(upd.eventId)) {
      deptReceived.set(upd.eventId, { ...upd, receivedAt: clock.nowIso() });
      applied += 1;
    }
  }
  res.json({ ok: pullRes.ok, pulled: (data.updates || []).length, applied });
});

// Reviewer-only helpers (enabled only when ENABLE_TEST_CONTROLS=true)
app.get('/internal/demo/evidence', requireTestControls, (_req, res) => {
  const dir = path.join(REPO_ROOT, 'docs', 'evidence');
  const files = [
    'scenario-4-transcript.md',
    'candidate-score-comparison.md',
    'scenario-19-prerelease.md',
    'load-test-report.md',
  ];
  const entries = files
    .map((name) => {
      const full = path.join(dir, name);
      if (!fs.existsSync(full)) return null;
      return { name, content: fs.readFileSync(full, 'utf8') };
    })
    .filter(Boolean);
  res.json({ files: entries });
});

app.get('/internal/demo/clock', requireTestControls, async (_req, res) => {
  try {
    const r = await fetch(buildServiceUrl(getLocalInfraUrl(), '/internal/clock'), { signal: AbortSignal.timeout(1500) });
    if (!r.ok) {
      res.json({ controlled: false, nowIso: clock.nowIso() });
      return;
    }
    const data = await r.json();
    res.json({ controlled: true, ...(data as Record<string, unknown>) });
  } catch {
    res.json({ controlled: false, nowIso: clock.nowIso() });
  }
});

app.post('/internal/demo/clock', requireTestControls, async (req, res) => {
  const action = req.body?.action as string | undefined;
  try {
    if (action === 'advance') {
      const ms = Number(req.body?.ms || 30_000);
      const r = await fetch(buildServiceUrl(getLocalInfraUrl(), '/internal/clock/advance'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ms }),
      });
      res.status(r.status).json(await r.json());
      return;
    }
    const r = await fetch(buildServiceUrl(getLocalInfraUrl(), '/internal/clock/set'), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(req.body || { reset: true }),
    });
    res.status(r.status).json(await r.json());
  } catch {
    res.status(503).json(formatError('CLOCK_UNAVAILABLE', 'Local controlled clock endpoint unavailable in this runtime.', req.correlationId));
  }
});

app.get('/internal/demo/trace/:correlationId', requireTestControls, async (req, res) => {
  const correlationId = String(req.params.correlationId);
  const sysTok = signAuthToken({ userId: 'demo-trace-reader', role: 'SYSTEM' });
  const headers = { authorization: `Bearer ${sysTok}`, 'x-correlation-id': req.correlationId };
  const [adm, alloc, scr] = await Promise.all([
    fetch(buildServiceUrl(getAdmissionsUrl(req), `/api/trace/${encodeURIComponent(correlationId)}`), { headers }).then((r) => r.json()).catch(() => ({ traces: [] })),
    fetch(buildServiceUrl(getAllocationUrl(), `/api/trace/${encodeURIComponent(correlationId)}`), { headers }).then((r) => r.json()).catch(() => ({ traces: [] })),
    fetch(buildServiceUrl(getScoringUrl(req), `/api/trace/${encodeURIComponent(correlationId)}`), { headers }).then((r) => r.json()).catch(() => ({ traces: [] })),
  ]);
  res.json({
    correlationId,
    services: [adm, alloc, scr],
  });
});

app.post('/internal/demo/scan-candidate', requireTestControls, async (req, res) => {
  const candidateId = String(req.body?.candidateId || '').trim();
  if (!candidateId) {
    res.status(400).json(formatError('CANDIDATE_REQUIRED', 'Specify candidateId to generate and ingest a sample OMR sheet.', req.correlationId));
    return;
  }
  const sysTok = signAuthToken({ userId: 'demo-scan-helper', role: 'SYSTEM' });
  const hubTok = signAuthToken({ userId: 'staff-scanhub-1', role: 'SCAN_HUB', hubId: 'HUB-01' });

  const cardRes = await fetch(buildServiceUrl(getAllocationUrl(), `/api/cards/${encodeURIComponent(candidateId)}`), {
    headers: { authorization: `Bearer ${sysTok}`, 'x-correlation-id': req.correlationId },
  });
  const cardData = (await cardRes.json().catch(() => ({}))) as { allocation?: { shift_id: string } | null };
  if (!cardData.allocation) {
    res.status(409).json(formatError('NO_ALLOCATION', `Candidate ${candidateId} has no active seat allocation yet. Run Controller allocation first.`, req.correlationId));
    return;
  }
  const shift = SHIFTS.find((s) => s.shiftId === cardData.allocation!.shift_id) || SHIFTS[0];
  const answers = Array.from({ length: QUESTIONS_PER_PAPER }, (_, i) => {
    const qNum = i + 1;
    const base = ['A', 'B', 'C', 'D'][i % 4];
    if (qNum === 4 || qNum === 9) return base === 'A' ? 'B' : 'A';
    return qNum % 7 === 0 ? null : base;
  });
  const sheetPayload = {
    format: 'SSRB-OMR-SCAN-V1',
    extractionMode: 'SIMULATED_OMR_V1',
    candidateId,
    shiftId: shift.shiftId,
    paperId: shift.paperId,
    unreadable: false,
    simulatedAnswers: answers,
    generatedAt: clock.nowIso(),
  };
  const sheetB64 = Buffer.from(JSON.stringify(sheetPayload), 'utf8').toString('base64');
  const bundle = Buffer.from(
    JSON.stringify([{ candidateId, shiftId: shift.shiftId, paperId: shift.paperId, contentBase64: sheetB64 }]),
    'utf8'
  );
  const sha = crypto.createHash('sha256').update(bundle).digest('hex');
  const batchId = `BATCH-DEMO-${candidateId}-${Date.now()}`;

  const h = { 'content-type': 'application/json', authorization: `Bearer ${hubTok}`, 'x-correlation-id': req.correlationId };
  const b1 = await fetch(buildServiceUrl(getScoringUrl(req), '/api/scans/batches'), {
    method: 'POST',
    headers: h,
    body: JSON.stringify({
      batchId,
      hubId: 'HUB-01',
      declaredSize: bundle.length,
      declaredSha256: sha,
      totalParts: 1,
      manifest: [{ candidateId, shiftId: shift.shiftId, paperId: shift.paperId }],
    }),
  });
  if (!b1.ok) {
    res.status(b1.status).json(await b1.json());
    return;
  }
  const b2 = await fetch(buildServiceUrl(getScoringUrl(req), `/api/scans/batches/${batchId}/parts/0`), {
    method: 'PUT',
    headers: h,
    body: JSON.stringify({ contentBase64: bundle.toString('base64'), sha256: sha }),
  });
  if (!b2.ok) {
    res.status(b2.status).json(await b2.json());
    return;
  }
  const b3 = await fetch(buildServiceUrl(getScoringUrl(req), `/api/scans/batches/${batchId}/commit`), {
    method: 'POST',
    headers: h,
    body: JSON.stringify({}),
  });
  res.status(b3.status).json({
    ok: b3.ok,
    candidateId,
    batchId,
    shiftId: shift.shiftId,
    paperId: shift.paperId,
    correlationId: req.correlationId,
    commit: await b3.json().catch(() => ({})),
  });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    process.stdout.write(`simulators listening on http://127.0.0.1:${PORT}\n`);
  });
}

export default app;
