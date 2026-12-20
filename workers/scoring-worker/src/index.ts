import crypto from 'node:crypto';
import express from 'express';
import {
  MARKS_BLANK_UNITS,
  MARKS_CORRECT_UNITS,
  MARKS_DROPPED_UNITS,
  MARKS_WRONG_UNITS,
  QUEUES,
  QUESTIONS_PER_PAPER,
  ScoringJobPayloadV1,
  buildServiceUrl,
} from '@pariksha/contracts';
import { ServiceTelemetry } from '@pariksha/tracing';
import { createBrokerClient, createObjectStoreClient, getInternalServiceSecret } from '@pariksha/infra';

const PORT = Number(process.env.SCORING_WORKER_PORT || 4007);
const getScoringUrl = () => process.env.SCORING_URL || 'http://127.0.0.1:4003';
const STEP_DELAY_MS = Number(process.env.SCORING_WORKER_STEP_DELAY_MS || 25);
const WORKER_ID = process.env.WORKER_ID || `scoring-worker-${process.pid}`;

const telemetry = new ServiceTelemetry(WORKER_ID);
const broker = createBrokerClient();
await broker.assertTopology().catch(() => undefined);
const objectStore = createObjectStoreClient();

let intakeProcessed = 0;
let scoringProcessed = 0;

interface KeyItem {
  questionNumber: number;
  correctChoices: string[];
  dropped: boolean;
}

function scoreAnswers(answers: Array<string | null>, keyItems: KeyItem[]) {
  if (answers.length !== QUESTIONS_PER_PAPER) {
    throw new Error(`Expected ${QUESTIONS_PER_PAPER} answers, got ${answers.length}`);
  }
  const keyMap = new Map(keyItems.map((k) => [k.questionNumber, k]));
  let rawUnits = 0;
  let wrongCount = 0;
  const outcomes = [];

  for (let i = 0; i < QUESTIONS_PER_PAPER; i++) {
    const qNum = i + 1;
    const marked = answers[i] ?? null;
    const k = keyMap.get(qNum);
    if (!k) throw new Error(`Missing key item Q${qNum}`);

    if (k.dropped) {
      rawUnits += MARKS_DROPPED_UNITS;
      outcomes.push({ questionNumber: qNum, marked, units: MARKS_DROPPED_UNITS, outcome: 'DROPPED' });
    } else if (marked === null || marked === '') {
      rawUnits += MARKS_BLANK_UNITS;
      outcomes.push({ questionNumber: qNum, marked: null, units: MARKS_BLANK_UNITS, outcome: 'BLANK' });
    } else if (marked === 'MULTI') {
      rawUnits += MARKS_WRONG_UNITS;
      wrongCount += 1;
      outcomes.push({ questionNumber: qNum, marked, units: MARKS_WRONG_UNITS, outcome: 'DOUBLE_MARKED_INVALID' });
    } else if (k.correctChoices.includes(marked)) {
      rawUnits += MARKS_CORRECT_UNITS;
      outcomes.push({ questionNumber: qNum, marked, units: MARKS_CORRECT_UNITS, outcome: 'CORRECT' });
    } else {
      rawUnits += MARKS_WRONG_UNITS;
      wrongCount += 1;
      outcomes.push({ questionNumber: qNum, marked, units: MARKS_WRONG_UNITS, outcome: 'WRONG' });
    }
  }
  return { rawUnits, wrongCount, outcomes };
}

if (!process.env.VERCEL) {
// Queue 1: Scan batch intake & verification
await broker.consume(
  QUEUES.SCANS_INTAKE,
  async (msg) => {
    const { batchId, hubId } = msg.envelope.payload as { batchId: string; hubId: string };
    const bundleRes = await fetch(buildServiceUrl(getScoringUrl(), `/internal/scans/batches/${batchId}/bundle`), {
      headers: { 'x-internal-service-key': getInternalServiceSecret() },
    });
    if (!bundleRes.ok) {
      throw new Error(`Failed to fetch batch bundle ${batchId}`);
    }
    const { batch, parts } = (await bundleRes.json()) as {
      batch: { batch_id: string; declared_size: number; declared_sha256: string };
      parts: Array<{ part_index: number; object_key: string }>;
    };

    const buffers: Buffer[] = [];
    for (const p of parts) {
      const obj = await objectStore.getObject(p.object_key);
      if (!obj) throw new Error(`Missing part object ${p.object_key}`);
      buffers.push(obj.body);
    }
    const assembled = Buffer.concat(buffers);
    const actualSha = crypto.createHash('sha256').update(assembled).digest('hex');

    if (assembled.length !== batch.declared_size || actualSha !== batch.declared_sha256) {
      await fetch(buildServiceUrl(getScoringUrl(), `/internal/scans/batches/${batchId}/intake-result`), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-correlation-id': msg.envelope.correlationId,
          'x-internal-service-key': getInternalServiceSecret(),
        },
        body: JSON.stringify({
          status: 'QUARANTINED',
          quarantineReason: `Assembled batch size/digest mismatch (expected ${batch.declared_size}/${batch.declared_sha256}, got ${assembled.length}/${actualSha})`,
          items: [],
        }),
      });
      return;
    }

    const assembledKey = `scans/${hubId}/${batchId}/assembled.json`;
    await objectStore.putObject(assembledKey, assembled, 'application/json');

    const bundleEntries = JSON.parse(assembled.toString('utf8')) as Array<{
      candidateId: string;
      shiftId: string;
      paperId: string;
      contentBase64: string;
    }>;

    const processedItems = [];
    for (let i = 0; i < bundleEntries.length; i++) {
      const entry = bundleEntries[i];
      const sheetBuf = Buffer.from(entry.contentBase64, 'base64');
      const sheetSha = crypto.createHash('sha256').update(sheetBuf).digest('hex');
      const sheetKey = `sheets/${entry.candidateId}/${entry.shiftId}/${batchId}-${i}.json`;
      await objectStore.putObject(sheetKey, sheetBuf, 'application/octet-stream');

      try {
        const parsed = JSON.parse(sheetBuf.toString('utf8')) as {
          unreadable?: boolean;
          simulatedAnswers?: Array<string | null>;
        };
        if (parsed.unreadable || !Array.isArray(parsed.simulatedAnswers)) {
          processedItems.push({
            candidateId: entry.candidateId,
            shiftId: entry.shiftId,
            paperId: entry.paperId,
            imageObjectKey: sheetKey,
            imageSha256: sheetSha,
            answers: null,
            issueType: 'UNREADABLE',
            issueDetail: 'Scanner flagged sheet unreadable; original bytes preserved for manual review.',
          });
        } else {
          processedItems.push({
            candidateId: entry.candidateId,
            shiftId: entry.shiftId,
            paperId: entry.paperId,
            imageObjectKey: sheetKey,
            imageSha256: sheetSha,
            answers: parsed.simulatedAnswers,
          });
        }
      } catch {
        processedItems.push({
          candidateId: entry.candidateId,
          shiftId: entry.shiftId,
          paperId: entry.paperId,
          imageObjectKey: sheetKey,
          imageSha256: sheetSha,
          answers: null,
          issueType: 'CORRUPT',
          issueDetail: 'Corrupt scan payload could not be decoded; quarantined without halting batch.',
        });
      }
    }

    await fetch(buildServiceUrl(getScoringUrl(), `/internal/scans/batches/${batchId}/intake-result`), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-correlation-id': msg.envelope.correlationId,
        'x-internal-service-key': getInternalServiceSecret(),
      },
      body: JSON.stringify({
        status: 'ACCEPTED',
        assembledObjectKey: assembledKey,
        items: processedItems,
      }),
    });

    intakeProcessed += 1;
    telemetry.inc('scans.batches_intaken');
  },
  { prefetch: 2, consumerId: `${WORKER_ID}-intake`, maxRetries: 4, retryDelayMs: 300 }
);

// Queue 2: Sheet scoring & rescoring compute
await broker.consume(
  QUEUES.SCORING_COMPUTE,
  async (msg) => {
    const job = ScoringJobPayloadV1.extend({ runId: ScoringJobPayloadV1.shape.revisionDraftId }).parse(
      msg.envelope.payload
    );
    const runId = (msg.envelope.payload as { runId?: string }).runId;

    if (STEP_DELAY_MS > 0) {
      await new Promise((r) => setTimeout(r, STEP_DELAY_MS));
    }

    const dataRes = await fetch(
      buildServiceUrl(
        getScoringUrl(),
        `/internal/scoring/job-data?logicalSheetId=${encodeURIComponent(job.logicalSheetId)}&paperId=${encodeURIComponent(job.paperId)}&keyVersion=${job.keyVersion}`
      ),
      { headers: { 'x-internal-service-key': getInternalServiceSecret() } }
    );
    if (!dataRes.ok) {
      throw new Error(`Job data fetch failed (${dataRes.status})`);
    }
    const { sheet, keyItems } = (await dataRes.json()) as {
      sheet: { answers_json: Array<string | null>; extraction_version: number };
      keyItems: KeyItem[];
    };

    const computed = scoreAnswers(sheet.answers_json, keyItems);
    const commitRes = await fetch(buildServiceUrl(getScoringUrl(), '/internal/scoring/commit'), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-correlation-id': msg.envelope.correlationId,
        'x-internal-service-key': getInternalServiceSecret(),
      },
      body: JSON.stringify({
        jobId: job.jobId,
        runId,
        logicalSheetId: job.logicalSheetId,
        candidateId: job.candidateId,
        shiftId: job.shiftId,
        paperId: job.paperId,
        extractionVersion: sheet.extraction_version,
        keyVersion: job.keyVersion,
        scoringAlgorithmVersion: job.scoringAlgorithmVersion,
        rawUnits: computed.rawUnits,
        wrongCount: computed.wrongCount,
        outcomes: computed.outcomes,
      }),
    });
    if (!commitRes.ok) {
      throw new Error(`Scoring commit failed (${commitRes.status})`);
    }
    scoringProcessed += 1;
    telemetry.inc('scoring.jobs_completed');
  },
  { prefetch: 2, consumerId: `${WORKER_ID}-scoring`, maxRetries: 5, retryDelayMs: 300 }
);
}

const app: express.Express = express();
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    worker: WORKER_ID,
    intakeProcessed,
    scoringProcessed,
    counters: telemetry.getCounters(),
  });
});

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    process.stdout.write(`${WORKER_ID} listening on http://127.0.0.1:${PORT}\n`);
  });
}

export default app;
