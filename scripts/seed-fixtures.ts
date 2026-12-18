import crypto from 'node:crypto';
import {
  DEFAULT_EXAM_ID,
  DISTRICTS,
  QUESTIONS_PER_PAPER,
  SHIFTS,
  signAuthToken,
} from '@pariksha/contracts';

const ADMISSIONS_URL = process.env.ADMISSIONS_URL || 'http://127.0.0.1:4001';
const ALLOCATION_URL = process.env.ALLOCATION_URL || 'http://127.0.0.1:4002';
const SCORING_URL = process.env.SCORING_URL || 'http://127.0.0.1:4003';
const RESULTS_URL = process.env.RESULTS_URL || 'http://127.0.0.1:4004';
const SIMULATORS_URL = process.env.SIMULATORS_URL || 'http://127.0.0.1:4005';

export function buildSystemToken(): string {
  return signAuthToken({ userId: 'seed-system', role: 'SYSTEM' });
}

export async function api(url: string, method: string, body?: unknown, token?: string) {
  const res = await fetch(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(`${method} ${url} failed (${res.status}): ${JSON.stringify(data)}`);
  }
  return data;
}

export function buildKeyItems(overrides: Record<number, { correctChoices?: string[]; dropped?: boolean }> = {}) {
  return Array.from({ length: QUESTIONS_PER_PAPER }, (_, i) => {
    const qNum = i + 1;
    const baseChoice = ['A', 'B', 'C', 'D'][i % 4];
    const ov = overrides[qNum];
    return {
      questionNumber: qNum,
      correctChoices: ov?.correctChoices || [baseChoice],
      dropped: ov?.dropped || false,
    };
  });
}

export function buildCandidateAnswers(shiftIndex: number, missIndices: number[] = [], multiIndices: number[] = []) {
  return Array.from({ length: QUESTIONS_PER_PAPER }, (_, i) => {
    const qNum = i + 1;
    if (multiIndices.includes(qNum)) return 'MULTI';
    const base = ['A', 'B', 'C', 'D'][i % 4];
    if (missIndices.includes(qNum)) {
      return base === 'A' ? 'B' : 'A';
    }
    // Slight deterministic variation per candidate
    return qNum % (7 + shiftIndex) === 0 ? null : base;
  });
}

export async function seedFullDemoFixtures() {
  const token = buildSystemToken();

  // 1. Create fictional centres across districts
  await api(
    `${ALLOCATION_URL}/api/allocation/centres`,
    'POST',
    {
      centres: [
        {
          centreId: 'CENTRE-SGU-01',
          name: 'Government Polytechnic Saptagiri',
          district: DISTRICTS[0],
          groundSeatsPerShift: 4,
          upperSeatsPerShift: 10,
          scribeSeatsPerShift: 2,
        },
        {
          centreId: 'CENTRE-CHG-02',
          name: 'Chandragiri Collegiate High School',
          district: DISTRICTS[1],
          groundSeatsPerShift: 3,
          upperSeatsPerShift: 10,
          scribeSeatsPerShift: 2,
        },
        {
          centreId: 'CENTRE-NRM-03',
          name: 'Narmadapura Science College',
          district: DISTRICTS[2],
          groundSeatsPerShift: 3,
          upperSeatsPerShift: 10,
          scribeSeatsPerShift: 2,
        },
      ],
    },
    token
  );

  // 2. Create 12 fictional candidates
  const candidates = [
    { id: 'CAND-1001', name: 'Aarav Kulkarni', dob: '1999-04-12', p: [0, 1, 2], gf: false, scr: false, pay: 'PAID', t: '2026-11-01T09:00:00+05:30' },
    { id: 'CAND-1002', name: 'Meera Deshmukh', dob: '2000-08-21', p: [0, 1, 2], gf: false, scr: false, pay: 'UNPAID', t: '2026-11-01T09:05:00+05:30' },
    { id: 'CAND-1003', name: 'Karthik Rao', dob: '1998-02-14', p: [0, 1, 2], gf: true, scr: true, pay: 'WAIVER', t: '2026-11-01T09:10:00+05:30' },
    { id: 'CAND-1004', name: 'Priya Nair', dob: '1999-11-03', p: [1, 0, 2], gf: false, scr: false, pay: 'PAID', t: '2026-11-01T09:15:00+05:30' },
    { id: 'CAND-1005', name: 'Rohan Joshi', dob: '2001-01-19', p: [1, 2, 0], gf: false, scr: false, pay: 'PAID', t: '2026-11-01T09:20:00+05:30' },
    { id: 'CAND-1006', name: 'Sneha Reddy', dob: '1999-07-09', p: [2, 0, 1], gf: false, scr: false, pay: 'PAID', t: '2026-11-01T09:25:00+05:30' },
    { id: 'CAND-1007', name: 'Vikram Menon', dob: '1997-12-30', p: [2, 1, 0], gf: true, scr: false, pay: 'PAID', t: '2026-11-01T09:30:00+05:30' },
    { id: 'CAND-1008', name: 'Anjali Sharma', dob: '2000-03-25', p: [0, 2, 1], gf: false, scr: false, pay: 'PAID', t: '2026-11-01T09:35:00+05:30' },
    { id: 'CAND-1009', name: 'Devendra Verma', dob: '1998-06-17', p: [1, 0, 2], gf: false, scr: false, pay: 'PAID', t: '2026-11-01T09:40:00+05:30' },
    { id: 'CAND-1010', name: 'Kavita Iyer', dob: '2001-05-08', p: [2, 0, 1], gf: false, scr: false, pay: 'PAID', t: '2026-11-01T09:45:00+05:30' },
  ];

  for (const c of candidates) {
    await api(
      `${ADMISSIONS_URL}/api/applications`,
      'POST',
      {
        candidateId: c.id,
        examId: DEFAULT_EXAM_ID,
        fullName: c.name,
        dateOfBirth: c.dob,
        districtPreferences: [DISTRICTS[c.p[0]], DISTRICTS[c.p[1]], DISTRICTS[c.p[2]]],
        needsGroundFloor: c.gf,
        needsScribe: c.scr,
        submittedAt: c.t,
      },
      token
    );
    await api(`${ADMISSIONS_URL}/api/applications/${c.id}/photo`, 'POST', {}, token);

    if (c.pay === 'PAID') {
      await api(`${ADMISSIONS_URL}/api/applications/${c.id}/pay`, 'POST', {}, token);
    } else if (c.pay === 'WAIVER') {
      await api(
        `${ADMISSIONS_URL}/api/applications/${c.id}/waiver`,
        'POST',
        { reason: 'Verified PwBD full fee exemption' },
        token
      );
    }
  }

  // Wait for outbox -> allocation eligible_candidates sync
  await waitUntil(async () => {
    const ov = (await api(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)) as {
      eligibleCount: number;
    };
    return ov.eligibleCount >= 9;
  }, 15_000);

  // 3. Freeze snapshot, run deterministic allocation, authorise card issue
  await api(`${ALLOCATION_URL}/api/allocation/freeze-snapshot`, 'POST', {}, token);
  const allocRes = (await api(`${ALLOCATION_URL}/api/allocation/run`, 'POST', {}, token)) as {
    assignedCount: number;
  };
  await api(`${ALLOCATION_URL}/api/allocation/cards/authorise`, 'POST', {}, token);

  await waitUntil(async () => {
    const ov = (await api(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)) as {
      cardStats: Record<string, number>;
    };
    return (ov.cardStats.ISSUED || 0) >= allocRes.assignedCount;
  }, 20_000);

  // 4. Register provisional answer keys for all 3 shifts
  for (const sh of SHIFTS) {
    await api(
      `${SCORING_URL}/api/keys`,
      'POST',
      {
        paperId: sh.paperId,
        stage: 'FINAL',
        items: buildKeyItems({}),
        reason: `Initial final key for ${sh.shiftId}`,
      },
      token
    );
  }

  // 5. Upload simulated OMR batch for allocated candidates across shifts
  const ov = (await api(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)) as {
    assignments: Array<{ candidate_id: string; shift_id: string }>;
  };

  const bundleItems = [];
  for (let idx = 0; idx < ov.assignments.length; idx++) {
    const a = ov.assignments[idx];
    const sh = SHIFTS.find((s) => s.shiftId === a.shift_id) || SHIFTS[0];
    const answers = buildCandidateAnswers(
      idx,
      a.candidate_id === 'CAND-1001' ? [5, 12] : [idx + 2, idx + 4],
      a.candidate_id === 'CAND-1001' ? [18] : []
    );
    // Make CAND-1001 mark 'B' on Q5 so Revision 2 (changing Q5 from A -> B, dropping Q12) visibly improves CAND-1001's mark!
    if (a.candidate_id === 'CAND-1001') {
      answers[4] = 'B'; // Q5
      answers[11] = 'A'; // Q12 (key has D)
    }

    const gen = (await api(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', {
      candidateId: a.candidate_id,
      shiftId: sh.shiftId,
      paperId: sh.paperId,
      answers,
    })) as { contentBase64: string };

    bundleItems.push({
      candidateId: a.candidate_id,
      shiftId: sh.shiftId,
      paperId: sh.paperId,
      contentBase64: gen.contentBase64,
    });
  }

  const bundleBuf = Buffer.from(JSON.stringify(bundleItems), 'utf8');
  const declaredSha = crypto.createHash('sha256').update(bundleBuf).digest('hex');
  const batchId = 'BATCH-DEMO-01';
  const part1 = bundleBuf.subarray(0, Math.floor(bundleBuf.length / 2));
  const part2 = bundleBuf.subarray(Math.floor(bundleBuf.length / 2));

  await api(
    `${SCORING_URL}/api/scans/batches`,
    'POST',
    {
      batchId,
      hubId: 'HUB-01',
      declaredSize: bundleBuf.length,
      declaredSha256: declaredSha,
      totalParts: 2,
      manifest: bundleItems.map((b) => ({
        candidateId: b.candidateId,
        shiftId: b.shiftId,
        paperId: b.paperId,
      })),
    },
    token
  );
  await api(
    `${SCORING_URL}/api/scans/batches/${batchId}/parts/0`,
    'PUT',
    {
      contentBase64: part1.toString('base64'),
      sha256: crypto.createHash('sha256').update(part1).digest('hex'),
    },
    token
  );
  await api(
    `${SCORING_URL}/api/scans/batches/${batchId}/parts/1`,
    'PUT',
    {
      contentBase64: part2.toString('base64'),
      sha256: crypto.createHash('sha256').update(part2).digest('hex'),
    },
    token
  );
  await api(`${SCORING_URL}/api/scans/batches/${batchId}/commit`, 'POST', {}, token);

  await waitUntil(async () => {
    const gate = (await api(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)) as {
      ready: boolean;
      acceptedSheetCount: number;
    };
    return gate.ready && gate.acceptedSheetCount >= ov.assignments.length;
  }, 20_000);

  // Publish Revision 1
  await api(
    `${SCORING_URL}/api/publication/release`,
    'POST',
    { reason: 'Initial verified publication across all shifts' },
    token
  );

  // Wait for projection, then apply a seeded key correction on PAPER-S1 (Q5 -> B, Q12 dropped) and publish Revision 2!
  await waitUntil(async () => {
    const st = (await api(`${RESULTS_URL}/api/results/status`, 'GET')) as { currentRevisionNumber?: number };
    return st.currentRevisionNumber === 1;
  }, 10_000);

  await api(
    `${SCORING_URL}/api/keys`,
    'POST',
    {
      paperId: 'PAPER-S1',
      stage: 'FINAL',
      items: buildKeyItems({ 5: { correctChoices: ['B'] }, 12: { dropped: true } }),
      reason: 'Expert committee upheld Q5 option B and dropped ambiguous Q12',
    },
    token
  );

  await waitUntil(async () => {
    const gate = (await api(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)) as {
      ready: boolean;
    };
    return gate.ready;
  }, 15_000);

  await api(
    `${SCORING_URL}/api/publication/release`,
    'POST',
    { reason: 'Revision 2: Q5 corrected to B and Q12 dropped in Shift 1' },
    token
  );

  await waitUntil(async () => {
    const st = (await api(`${RESULTS_URL}/api/results/status`, 'GET')) as { currentRevisionNumber?: number };
    return st.currentRevisionNumber === 2;
  }, 10_000);
}

async function waitUntil(fn: () => Promise<boolean>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Condition did not complete within ${timeoutMs}ms`);
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('seed-fixtures.ts')) {
  seedFullDemoFixtures()
    .then(() => {
      process.stdout.write('Demo fixtures seeded successfully.\n');
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
