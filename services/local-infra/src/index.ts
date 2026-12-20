import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import { DEFAULT_DEMO_CLOCK_ISO, QUEUE_BINDINGS, type EventEnvelope } from '@pariksha/contracts';

const PORT = Number(process.env.LOCAL_INFRA_PORT || 4090);
const DATA_DIR = path.resolve(process.env.LOCAL_DATA_DIR || '.local-data');
const S3_DIR = path.join(DATA_DIR, 's3');
const BROKER_FILE = path.join(DATA_DIR, 'broker-state.json');

fs.mkdirSync(S3_DIR, { recursive: true });

interface QueuedItem {
  deliveryId: string;
  queue: string;
  routingKey: string;
  envelope: EventEnvelope;
  attempts: number;
  enqueuedAt: string;
  availableAtMs: number;
  leasedBy: string | null;
  leaseExpiresAtMs: number;
}

interface BrokerState {
  bindings: Record<string, string[]>;
  queues: Record<string, QueuedItem[]>;
  dlqs: Record<string, QueuedItem[]>;
}

const brokerState: BrokerState = {
  bindings: { ...QUEUE_BINDINGS },
  queues: {},
  dlqs: {},
};

function ensureQueue(q: string): void {
  if (!brokerState.queues[q]) brokerState.queues[q] = [];
  if (!brokerState.dlqs[q]) brokerState.dlqs[q] = [];
}

for (const q of Object.keys(QUEUE_BINDINGS)) {
  ensureQueue(q);
}

// Restore broker state across local-infra restarts if persisted
if (fs.existsSync(BROKER_FILE)) {
  try {
    const saved = JSON.parse(fs.readFileSync(BROKER_FILE, 'utf8')) as BrokerState;
    Object.assign(brokerState.bindings, saved.bindings || {});
    for (const [q, items] of Object.entries(saved.queues || {})) {
      brokerState.queues[q] = items.map((i) => ({ ...i, leasedBy: null, leaseExpiresAtMs: 0 }));
    }
    for (const [q, items] of Object.entries(saved.dlqs || {})) {
      brokerState.dlqs[q] = items;
    }
  } catch {
    // Start clean if state file is malformed
  }
}

let persistQueued = false;
function persistBroker(): void {
  if (persistQueued) return;
  persistQueued = true;
  setTimeout(() => {
    persistQueued = false;
    try {
      fs.writeFileSync(BROKER_FILE, JSON.stringify(brokerState), 'utf8');
    } catch {
      // Ignore transient write error
    }
  }, 50);
}

function topicMatches(pattern: string, routingKey: string): boolean {
  if (pattern === routingKey) return true;
  const pParts = pattern.split('.');
  const rParts = routingKey.split('.');
  for (let i = 0; i < pParts.length; i++) {
    if (pParts[i] === '#') return true;
    if (i >= rParts.length) return false;
    if (pParts[i] !== '*' && pParts[i] !== rParts[i]) return false;
  }
  return pParts.length === rParts.length;
}

// Reclaim expired leases periodically (handles killed worker SIGKILL recovery)
setInterval(() => {
  const now = Date.now();
  let changed = false;
  for (const items of Object.values(brokerState.queues)) {
    for (const item of items) {
      if (item.leasedBy && item.leaseExpiresAtMs > 0 && item.leaseExpiresAtMs <= now) {
        item.leasedBy = null;
        item.leaseExpiresAtMs = 0;
        changed = true;
      }
    }
  }
  if (changed) persistBroker();
}, 300);

// In-memory cache with TTL
const cacheMap = new Map<string, { value: string; expiresAtMs: number }>();

// Controlled clock state: default to reproducible open-window local demo date while advancing in real time
function getDefaultOffsetMs(): number {
  const iso = process.env.DEFAULT_DEMO_CLOCK_ISO || DEFAULT_DEMO_CLOCK_ISO;
  return new Date(iso).getTime() - Date.now();
}
let clockOffsetMs = getDefaultOffsetMs();
let fixedClockIso: string | null = null;

const app: express.Express = express();
app.use(cors());

// Raw binary routes for S3-compatible local store before JSON middleware
function extractPathKey(req: express.Request): string {
  return decodeURIComponent(req.path.replace(/^\/+/, ''));
}

app.use('/s3', express.raw({ type: '*/*', limit: '25mb' }), (req, res, next) => {
  const key = extractPathKey(req);
  if (!key) {
    next();
    return;
  }
  const safeKey = key.replace(/\.\./g, '_');
  const fullPath = path.join(S3_DIR, safeKey);

  if (req.method === 'PUT') {
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '');
    fs.writeFileSync(fullPath, buf);
    const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
    const meta = {
      key: safeKey,
      size: buf.length,
      sha256,
      contentType: req.header('content-type') || 'application/octet-stream',
    };
    fs.writeFileSync(`${fullPath}.meta.json`, JSON.stringify(meta), 'utf8');
    res.status(200).json(meta);
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!fs.existsSync(fullPath)) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    const metaPath = `${fullPath}.meta.json`;
    const meta = fs.existsSync(metaPath)
      ? (JSON.parse(fs.readFileSync(metaPath, 'utf8')) as {
          contentType: string;
          sha256: string;
          size: number;
        })
      : { contentType: 'application/octet-stream', sha256: '', size: fs.statSync(fullPath).size };
    res.setHeader('content-type', meta.contentType);
    res.setHeader('x-object-sha256', meta.sha256);
    res.setHeader('content-length', String(meta.size));
    if (req.method === 'HEAD') {
      res.status(200).end();
      return;
    }
    res.sendFile(fullPath);
    return;
  }

  if (req.method === 'DELETE') {
    if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
    if (fs.existsSync(`${fullPath}.meta.json`)) fs.unlinkSync(`${fullPath}.meta.json`);
    res.status(204).end();
    return;
  }

  next();
});

app.use(express.json({ limit: '10mb' }));

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'local-infra' });
});

// Controlled test clock endpoints (only active when ENABLE_TEST_CONTROLS=true)
app.get('/internal/clock', (_req, res) => {
  const effectiveMs = fixedClockIso ? new Date(fixedClockIso).getTime() : Date.now() + clockOffsetMs;
  res.json({
    offsetMs: clockOffsetMs,
    fixedIso: fixedClockIso,
    nowIso: new Date(effectiveMs).toISOString(),
  });
});

app.post('/internal/clock/advance', (req, res) => {
  if (process.env.ENABLE_TEST_CONTROLS !== 'true') {
    res.status(404).json({ error: 'Not available' });
    return;
  }
  const ms = Number(req.body?.ms || 0);
  if (fixedClockIso) {
    fixedClockIso = new Date(new Date(fixedClockIso).getTime() + ms).toISOString();
  } else {
    clockOffsetMs += ms;
  }
  const effectiveMs = fixedClockIso ? new Date(fixedClockIso).getTime() : Date.now() + clockOffsetMs;
  res.json({ offsetMs: clockOffsetMs, fixedIso: fixedClockIso, nowIso: new Date(effectiveMs).toISOString() });
});

app.post('/internal/clock/set', (req, res) => {
  if (process.env.ENABLE_TEST_CONTROLS !== 'true') {
    res.status(404).json({ error: 'Not available' });
    return;
  }
  if (req.body?.reset) {
    clockOffsetMs = getDefaultOffsetMs();
    fixedClockIso = null;
  } else if (typeof req.body?.demoBaseIso === 'string') {
    clockOffsetMs = new Date(req.body.demoBaseIso).getTime() - Date.now();
    fixedClockIso = null;
  } else if (typeof req.body?.fixedIso === 'string') {
    fixedClockIso = req.body.fixedIso;
  }
  const effectiveMs = fixedClockIso ? new Date(fixedClockIso).getTime() : Date.now() + clockOffsetMs;
  res.json({ offsetMs: clockOffsetMs, fixedIso: fixedClockIso, nowIso: new Date(effectiveMs).toISOString() });
});

// Broker endpoints
app.post('/broker/topology', (req, res) => {
  const bindings = (req.body?.bindings || {}) as Record<string, string[]>;
  for (const [q, keys] of Object.entries(bindings)) {
    ensureQueue(q);
    brokerState.bindings[q] = keys;
  }
  persistBroker();
  res.json({ ok: true });
});

app.post('/broker/publish', (req, res) => {
  const { routingKey, envelope } = req.body as { routingKey: string; envelope: EventEnvelope };
  const messageId = `lbrk-${crypto.randomUUID()}`;
  let matched = 0;
  for (const [queue, patterns] of Object.entries(brokerState.bindings)) {
    if (patterns.some((p) => topicMatches(p, routingKey))) {
      ensureQueue(queue);
      brokerState.queues[queue].push({
        deliveryId: `dlv-${crypto.randomUUID()}`,
        queue,
        routingKey,
        envelope,
        attempts: 0,
        enqueuedAt: new Date().toISOString(),
        availableAtMs: Date.now(),
        leasedBy: null,
        leaseExpiresAtMs: 0,
      });
      matched += 1;
    }
  }
  persistBroker();
  res.json({ messageId, matchedQueues: matched });
});

app.post('/broker/pull', (req, res) => {
  const { queue, consumerId, maxMessages = 1, leaseMs = 2500 } = req.body as {
    queue: string;
    consumerId: string;
    maxMessages?: number;
    leaseMs?: number;
  };
  ensureQueue(queue);
  const now = Date.now();
  const picked: QueuedItem[] = [];
  for (const item of brokerState.queues[queue]) {
    if (picked.length >= maxMessages) break;
    if (!item.leasedBy && item.availableAtMs <= now) {
      item.leasedBy = consumerId;
      item.leaseExpiresAtMs = now + leaseMs;
      item.attempts += 1;
      picked.push(item);
    }
  }
  if (picked.length > 0) persistBroker();
  res.json({
    messages: picked.map((i) => ({
      deliveryId: i.deliveryId,
      queue: i.queue,
      routingKey: i.routingKey,
      envelope: i.envelope,
      attempts: i.attempts,
      enqueuedAt: i.enqueuedAt,
    })),
  });
});

app.post('/broker/heartbeat', (req, res) => {
  const { consumerId, deliveryIds = [], leaseMs = 2500 } = req.body as {
    consumerId: string;
    deliveryIds: string[];
    leaseMs?: number;
  };
  const now = Date.now();
  const idSet = new Set(deliveryIds);
  for (const items of Object.values(brokerState.queues)) {
    for (const item of items) {
      if (idSet.has(item.deliveryId) && item.leasedBy === consumerId) {
        item.leaseExpiresAtMs = now + leaseMs;
      }
    }
  }
  res.json({ ok: true });
});

app.post('/broker/ack', (req, res) => {
  const { deliveryId } = req.body as { deliveryId: string };
  for (const [q, items] of Object.entries(brokerState.queues)) {
    const idx = items.findIndex((i) => i.deliveryId === deliveryId);
    if (idx !== -1) {
      items.splice(idx, 1);
      persistBroker();
      res.json({ ok: true, queue: q });
      return;
    }
  }
  res.json({ ok: false });
});

app.post('/broker/nack', (req, res) => {
  const { deliveryId, maxRetries = 4, retryDelayMs = 400 } = req.body as {
    deliveryId: string;
    maxRetries?: number;
    retryDelayMs?: number;
  };
  for (const [q, items] of Object.entries(brokerState.queues)) {
    const idx = items.findIndex((i) => i.deliveryId === deliveryId);
    if (idx !== -1) {
      const item = items[idx];
      if (item.attempts >= maxRetries) {
        items.splice(idx, 1);
        ensureQueue(q);
        item.leasedBy = null;
        item.leaseExpiresAtMs = 0;
        brokerState.dlqs[q].push(item);
      } else {
        item.leasedBy = null;
        item.leaseExpiresAtMs = 0;
        item.availableAtMs = Date.now() + retryDelayMs * item.attempts;
      }
      persistBroker();
      res.json({ ok: true });
      return;
    }
  }
  res.json({ ok: false });
});

app.get('/broker/stats/:queue', (req, res) => {
  const q = req.params.queue;
  ensureQueue(q);
  const items = brokerState.queues[q];
  const now = Date.now();
  const readyCount = items.filter((i) => !i.leasedBy).length;
  const inFlightCount = items.filter((i) => Boolean(i.leasedBy)).length;
  const oldestAgeMs =
    items.length > 0 ? Math.max(...items.map((i) => now - new Date(i.enqueuedAt).getTime())) : 0;
  res.json({
    queue: q,
    readyCount,
    inFlightCount,
    dlqCount: brokerState.dlqs[q].length,
    oldestAgeMs,
  });
});

app.get('/broker/stats', (_req, res) => {
  const now = Date.now();
  const summary = Object.keys(brokerState.queues).map((q) => {
    const items = brokerState.queues[q];
    return {
      queue: q,
      readyCount: items.filter((i) => !i.leasedBy).length,
      inFlightCount: items.filter((i) => Boolean(i.leasedBy)).length,
      dlqCount: (brokerState.dlqs[q] || []).length,
      oldestAgeMs:
        items.length > 0 ? Math.max(...items.map((i) => now - new Date(i.enqueuedAt).getTime())) : 0,
    };
  });
  res.json({ queues: summary });
});

app.post('/broker/reset', (_req, res) => {
  for (const q of Object.keys(brokerState.queues)) {
    brokerState.queues[q] = [];
    brokerState.dlqs[q] = [];
  }
  persistBroker();
  res.json({ ok: true });
});

// Cache endpoints
app.post('/cache/reset', (_req, res) => {
  cacheMap.clear();
  res.json({ ok: true });
});

app.use('/cache', (req, res, next) => {
  const key = extractPathKey(req);
  if (!key) {
    next();
    return;
  }
  if (req.method === 'GET') {
    const hit = cacheMap.get(key);
    if (!hit || hit.expiresAtMs < Date.now()) {
      cacheMap.delete(key);
      res.status(404).json({ value: null });
      return;
    }
    res.json({ value: hit.value });
    return;
  }
  if (req.method === 'PUT') {
    const ttlSeconds = Number(req.body?.ttlSeconds || 300);
    cacheMap.set(key, {
      value: String(req.body?.value ?? ''),
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
    res.json({ ok: true });
    return;
  }
  if (req.method === 'DELETE') {
    cacheMap.delete(key);
    res.status(204).end();
    return;
  }
  next();
});

app.use('/cache-prefix', (req, res, next) => {
  if (req.method !== 'DELETE') {
    next();
    return;
  }
  const prefix = extractPathKey(req);
  for (const k of cacheMap.keys()) {
    if (k.startsWith(prefix)) cacheMap.delete(k);
  }
  res.status(204).end();
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    process.stdout.write(`local-infra listening on http://127.0.0.1:${PORT}\n`);
  });
}

export default app;
