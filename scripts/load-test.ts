import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SHIFTS, signAuthToken } from '@pariksha/contracts';
import { ClusterManager } from './cluster-manager.js';
import { buildCandidateAnswers, buildKeyItems } from './seed-fixtures.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const INFRA_URL = 'http://127.0.0.1:4090';
const SCORING_URL = 'http://127.0.0.1:4003';
const RESULTS_URL = 'http://127.0.0.1:4004';
const SIMULATORS_URL = 'http://127.0.0.1:4005';

export interface LoadPhaseMetrics {
  phase: 'COLD_CACHE' | 'WARM_CACHE';
  concurrency: number;
  durationSeconds: number;
  totalRequests: number;
  successCount: number;
  errorCount: number;
  rps: number;
  p50Ms: number;
  p95Ms: number;
  p99Ms: number;
}

export interface LoadTestReport {
  measuredAt: string;
  hardware: {
    platform: string;
    arch: string;
    cpuModel: string;
    cpuCores: number;
    totalMemoryGb: number;
    nodeVersion: string;
  };
  datasetSizeCandidates: number;
  phases: LoadPhaseMetrics[];
  bottleneckNote: string;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

async function runPhase(
  phase: 'COLD_CACHE' | 'WARM_CACHE',
  candidateIds: string[],
  tokens: string[],
  concurrency: number,
  durationMs: number
): Promise<LoadPhaseMetrics> {
  const latencies: number[] = [];
  let successCount = 0;
  let errorCount = 0;
  const endAt = Date.now() + durationMs;

  const workers = Array.from({ length: concurrency }, (_, wIdx) =>
    (async () => {
      let i = wIdx;
      while (Date.now() < endAt) {
        const idx = i % candidateIds.length;
        i++;
        const t0 = performance.now();
        try {
          const res = await fetch(`${RESULTS_URL}/api/results/candidate/${candidateIds[idx]}`, {
            headers: { authorization: `Bearer ${tokens[idx]}` },
          });
          await res.arrayBuffer();
          const dt = performance.now() - t0;
          latencies.push(dt);
          if (res.ok) successCount++;
          else errorCount++;
        } catch {
          latencies.push(performance.now() - t0);
          errorCount++;
        }
      }
    })()
  );

  const actualStart = Date.now();
  await Promise.all(workers);
  const elapsedSec = (Date.now() - actualStart) / 1000;
  latencies.sort((a, b) => a - b);

  return {
    phase,
    concurrency,
    durationSeconds: Number(elapsedSec.toFixed(2)),
    totalRequests: successCount + errorCount,
    successCount,
    errorCount,
    rps: Number(((successCount + errorCount) / elapsedSec).toFixed(1)),
    p50Ms: percentile(latencies, 50),
    p95Ms: percentile(latencies, 95),
    p99Ms: percentile(latencies, 99),
  };
}

export async function executeLoadTest(): Promise<LoadTestReport> {
  const dataDir = path.join(rootDir, '.local-data/load-test');
  fs.rmSync(dataDir, { recursive: true, force: true });
  const cluster = new ClusterManager(rootDir, { LOCAL_DATA_DIR: dataDir });

  try {
    await cluster.startCoreCluster({ includeWeb: false, quiet: true, dataDir });
    await cluster.resetAllState();
    const sysToken = signAuthToken({ userId: 'load-sys', role: 'SYSTEM' });

    const datasetCount = 30;
    const cands = Array.from({ length: datasetCount }, (_, i) => {
      const sh = SHIFTS[i % 3];
      return {
        id: `CAND-LOAD-${String(i + 1).padStart(3, '0')}`,
        shift: sh.shiftId,
        paper: sh.paperId,
        dob: '1999-01-01',
        ans: buildCandidateAnswers(i % 3, [i + 1]),
      };
    });

    await fetch(`${SCORING_URL}/api/scoring/roster`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${sysToken}` },
      body: JSON.stringify({ candidates: cands.map((c) => ({ candidateId: c.id, fullName: c.id, dateOfBirth: c.dob })) }),
    });
    for (const sh of SHIFTS) {
      await fetch(`${SCORING_URL}/api/keys`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${sysToken}` },
        body: JSON.stringify({ paperId: sh.paperId, stage: 'FINAL', items: buildKeyItems(), reason: 'Load test key' }),
      });
    }

    const bundleItems = [];
    for (const c of cands) {
      const gRes = await fetch(`${SIMULATORS_URL}/internal/scans/generate-sheet`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ candidateId: c.id, shiftId: c.shift, paperId: c.paper, answers: c.ans }),
      });
      const g = (await gRes.json()) as { contentBase64: string };
      bundleItems.push({ candidateId: c.id, shiftId: c.shift, paperId: c.paper, contentBase64: g.contentBase64 });
    }

    const bundle = Buffer.from(JSON.stringify(bundleItems), 'utf8');
    const sha = crypto.createHash('sha256').update(bundle).digest('hex');
    await fetch(`${SCORING_URL}/api/scans/batches`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${sysToken}` },
      body: JSON.stringify({ batchId: 'BATCH-LOAD', hubId: 'HUB-01', declaredSize: bundle.length, declaredSha256: sha, totalParts: 1, manifest: [] }),
    });
    await fetch(`${SCORING_URL}/api/scans/batches/BATCH-LOAD/parts/0`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${sysToken}` },
      body: JSON.stringify({ contentBase64: bundle.toString('base64'), sha256: sha }),
    });
    await fetch(`${SCORING_URL}/api/scans/batches/BATCH-LOAD/commit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${sysToken}` },
      body: '{}',
    });

    // Wait for scoring + publication readiness
    for (let i = 0; i < 80; i++) {
      const gRes = await fetch(`${SCORING_URL}/api/publication/gate`, { headers: { authorization: `Bearer ${sysToken}` } });
      const g = (await gRes.json()) as { ready: boolean };
      if (g.ready) break;
      await new Promise((r) => setTimeout(r, 200));
    }

    await fetch(`${SCORING_URL}/api/publication/release`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${sysToken}` },
      body: JSON.stringify({ reason: 'Load test publication' }),
    });

    for (let i = 0; i < 50; i++) {
      const st = (await (await fetch(`${RESULTS_URL}/api/results/status`)).json()) as { currentRevisionNumber?: number };
      if (st.currentRevisionNumber === 1) break;
      await new Promise((r) => setTimeout(r, 150));
    }

    const candIds = cands.map((c) => c.id);
    const tokens = candIds.map((id) => signAuthToken({ userId: `u-${id}`, role: 'CANDIDATE', candidateId: id }));

    // Cold cache phase (flush cache first, short burst across all 30 candidates)
    await fetch(`${INFRA_URL}/cache/reset`, { method: 'POST' });
    const cold = await runPhase('COLD_CACHE', candIds, tokens, 16, 4000);

    // Warm cache phase (same keys now cached in local-infra/Redis)
    const warm = await runPhase('WARM_CACHE', candIds, tokens, 32, 6000);

    const cpus = os.cpus();
    return {
      measuredAt: new Date().toISOString(),
      hardware: {
        platform: os.platform(),
        arch: os.arch(),
        cpuModel: cpus[0]?.model || 'unknown',
        cpuCores: cpus.length,
        totalMemoryGb: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
        nodeVersion: process.version,
      },
      datasetSizeCandidates: datasetCount,
      phases: [cold, warm],
      bottleneckNote:
        'Single-node results-reader HTTP process and local-infra HTTP cache roundtrip dominate tail latency at higher concurrency; scaling results-reader replicas behind a load balancer with local Redis reduces this directly.',
    };
  } finally {
    await cluster.stopAll();
  }
}

if (process.argv[1]?.endsWith('load-test.ts')) {
  executeLoadTest()
    .then((report) => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
