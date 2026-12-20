import crypto from 'node:crypto';
import { SHIFTS, signAuthToken } from '@pariksha/contracts';
import { api, buildCandidateAnswers } from './seed-fixtures.js';

const ALLOCATION_URL = process.env.ALLOCATION_URL || 'http://127.0.0.1:4002';
const SCORING_URL = process.env.SCORING_URL || 'http://127.0.0.1:4003';
const SIMULATORS_URL = process.env.SIMULATORS_URL || 'http://127.0.0.1:4005';

async function main() {
  const candidateId = process.argv[2] || 'CAND-1002';
  const sysToken = signAuthToken({ userId: 'demo-scan-helper', role: 'SYSTEM' });
  const hubToken = signAuthToken({ userId: 'staff-scanhub-1', role: 'SCAN_HUB', hubId: 'HUB-01' });

  const cardInfo = (await api(`${ALLOCATION_URL}/api/cards/${candidateId}`, 'GET', undefined, sysToken)) as {
    allocation?: { shift_id: string } | null;
  };
  if (!cardInfo.allocation) {
    throw new Error(`Candidate ${candidateId} has no active seat allocation yet. Run allocation in the portal first.`);
  }
  const shift = SHIFTS.find((s) => s.shiftId === cardInfo.allocation!.shift_id) || SHIFTS[0];
  const answers = buildCandidateAnswers(1, [4, 9]);

  const gen = (await api(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', {
    candidateId,
    shiftId: shift.shiftId,
    paperId: shift.paperId,
    answers,
  })) as { contentBase64: string };

  const bundle = Buffer.from(
    JSON.stringify([{ candidateId, shiftId: shift.shiftId, paperId: shift.paperId, contentBase64: gen.contentBase64 }]),
    'utf8'
  );
  const sha = crypto.createHash('sha256').update(bundle).digest('hex');
  const batchId = `BATCH-DEMO-${candidateId}`;

  await api(
    `${SCORING_URL}/api/scans/batches`,
    'POST',
    {
      batchId,
      hubId: 'HUB-01',
      declaredSize: bundle.length,
      declaredSha256: sha,
      totalParts: 1,
      manifest: [{ candidateId, shiftId: shift.shiftId, paperId: shift.paperId }],
    },
    hubToken
  );
  await api(
    `${SCORING_URL}/api/scans/batches/${batchId}/parts/0`,
    'PUT',
    { contentBase64: bundle.toString('base64'), sha256: sha },
    hubToken
  );
  await api(`${SCORING_URL}/api/scans/batches/${batchId}/commit`, 'POST', {}, hubToken);

  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const [scansOv, gate] = await Promise.all([
      api(`${SCORING_URL}/api/scans/overview`, 'GET', undefined, sysToken) as Promise<{
        sheets: Array<{ candidate_id: string }>;
      }>,
      api(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, sysToken) as Promise<{
        ready: boolean;
        holdReasons: string[];
      }>,
    ]);
    if (scansOv.sheets.some((s) => s.candidate_id === candidateId) && gate.ready) {
      process.stdout.write(`Scan uploaded and scored for ${candidateId} (${shift.shiftId} / ${shift.paperId}). Publication gate is ready.\n`);
      return;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for scoring completion');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
