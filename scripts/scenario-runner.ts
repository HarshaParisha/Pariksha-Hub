import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_EXAM_ID,
  DISTRICTS,
  QUESTIONS_PER_PAPER,
  SHIFTS,
  signAuthToken,
} from '@pariksha/contracts';
import { ClusterManager } from './cluster-manager.js';
import { buildCandidateAnswers, buildKeyItems } from './seed-fixtures.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

const INFRA_URL = 'http://127.0.0.1:4090';
const ADMISSIONS_URL = 'http://127.0.0.1:4001';
const ALLOCATION_URL = 'http://127.0.0.1:4002';
const SCORING_URL = 'http://127.0.0.1:4003';
const RESULTS_URL = 'http://127.0.0.1:4004';
const SIMULATORS_URL = 'http://127.0.0.1:4005';

export interface ScenarioReport {
  scenarioId: number;
  title: string;
  tier: 'REQUIRED' | 'BEST_ADDITIONAL' | 'STRONG_TIER';
  seed: number;
  injectedFault: string;
  correlationIds: string[];
  observedState: Record<string, unknown>;
  assertions: Array<{ name: string; passed: boolean; detail: string }>;
  verdict: 'PASS' | 'FAIL';
  durationMs: number;
  transcript?: Array<{ at: string; event: string; detail?: unknown }>;
}

function sysToken(role: 'SYSTEM' | 'CONTROLLER' | 'REVIEWER' | 'EXPERT' | 'PUBLISHER' | 'CANDIDATE' | 'SCAN_HUB' | 'HELPDESK' | 'DEPARTMENT' = 'SYSTEM', extra: Record<string, string> = {}) {
  return signAuthToken({
    userId: `scen-${role.toLowerCase()}`,
    role,
    ...extra,
  });
}

async function reqJson<T = Record<string, unknown>>(
  url: string,
  method = 'GET',
  body?: unknown,
  token?: string,
  correlationId?: string
): Promise<{ ok: boolean; status: number; data: T }> {
  const res = await fetch(url, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(correlationId ? { 'x-correlation-id': correlationId } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { ok: res.ok, status: res.status, data };
}

function assertCheck(
  list: ScenarioReport['assertions'],
  name: string,
  cond: boolean,
  detail: string
) {
  list.push({ name, passed: cond, detail });
  if (!cond) {
    throw new Error(`Assertion failed [${name}]: ${detail}`);
  }
}

async function waitUntil(fn: () => Promise<boolean>, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await fn().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out after ${timeoutMs}ms`);
}

async function createAndPayCandidate(
  candidateId: string,
  opts: {
    name?: string;
    dob?: string;
    prefs?: [string, string, string];
    gf?: boolean;
    scr?: boolean;
    submittedAt?: string;
    waiver?: boolean;
    corrId?: string;
  } = {}
) {
  const token = sysToken('SYSTEM');
  const corr = opts.corrId || `corr-${candidateId}`;
  await reqJson(
    `${ADMISSIONS_URL}/api/applications`,
    'POST',
    {
      candidateId,
      examId: DEFAULT_EXAM_ID,
      fullName: opts.name || `Candidate ${candidateId}`,
      dateOfBirth: opts.dob || '1999-05-15',
      districtPreferences: opts.prefs || [DISTRICTS[0], DISTRICTS[1], DISTRICTS[2]],
      needsGroundFloor: opts.gf ?? false,
      needsScribe: opts.scr ?? false,
      submittedAt: opts.submittedAt || '2026-11-01T09:00:00+05:30',
    },
    token,
    corr
  );
  await reqJson(`${ADMISSIONS_URL}/api/applications/${candidateId}/photo`, 'POST', {}, token, corr);
  if (opts.waiver) {
    await reqJson(
      `${ADMISSIONS_URL}/api/applications/${candidateId}/waiver`,
      'POST',
      { reason: 'Verified scenario waiver' },
      token,
      corr
    );
  } else {
    await reqJson(`${ADMISSIONS_URL}/api/applications/${candidateId}/pay`, 'POST', {}, token, corr);
  }
}

async function setupStandardCentres(
  centres = [
    { centreId: 'C-SGU-1', name: 'Saptagiri Main', district: DISTRICTS[0], groundSeatsPerShift: 4, upperSeatsPerShift: 8, scribeSeatsPerShift: 2 },
    { centreId: 'C-CHG-2', name: 'Chandragiri Hall', district: DISTRICTS[1], groundSeatsPerShift: 4, upperSeatsPerShift: 8, scribeSeatsPerShift: 2 },
    { centreId: 'C-NRM-3', name: 'Narmadapura College', district: DISTRICTS[2], groundSeatsPerShift: 4, upperSeatsPerShift: 8, scribeSeatsPerShift: 2 },
  ]
) {
  await reqJson(`${ALLOCATION_URL}/api/allocation/centres`, 'POST', { centres }, sysToken());
}

async function runScenario(id: number, cluster: ClusterManager): Promise<ScenarioReport> {
  const start = Date.now();
  const assertions: ScenarioReport['assertions'] = [];
  const correlationIds: string[] = [];
  const transcript: ScenarioReport['transcript'] = [];
  let observedState: Record<string, unknown> = {};
  const token = sysToken('SYSTEM');

  await cluster.resetAllState();

  const wrap = async (
    title: string,
    tier: ScenarioReport['tier'],
    seed: number,
    injectedFault: string,
    fn: () => Promise<void>
  ): Promise<ScenarioReport> => {
    try {
      await fn();
      return {
        scenarioId: id,
        title,
        tier,
        seed,
        injectedFault,
        correlationIds,
        observedState,
        assertions,
        verdict: 'PASS',
        durationMs: Date.now() - start,
        transcript: transcript.length > 0 ? transcript : undefined,
      };
    } catch (err) {
      return {
        scenarioId: id,
        title,
        tier,
        seed,
        injectedFault,
        correlationIds,
        observedState: { ...observedState, error: err instanceof Error ? err.message : String(err) },
        assertions,
        verdict: 'FAIL',
        durationMs: Date.now() - start,
        transcript: transcript.length > 0 ? transcript : undefined,
      };
    }
  };

  switch (id) {
    case 1:
      return wrap(
        'Duplicate payment confirmation after timeout & contradictory status',
        'REQUIRED',
        1001,
        'gateway.timeoutOnConfirm + duplicateCallback after 1h clock advance + contradictoryStatus',
        async () => {
          const corr1 = 'corr-s1-timeout';
          const corr2 = 'corr-s1-contradict';
          correlationIds.push(corr1, corr2);

          await reqJson(
            `${ADMISSIONS_URL}/api/applications`,
            'POST',
            {
              candidateId: 'CAND-S1-A',
              fullName: 'Aarav S1',
              dateOfBirth: '1999-01-01',
              districtPreferences: [DISTRICTS[0], DISTRICTS[1], DISTRICTS[2]],
              needsGroundFloor: false,
              needsScribe: false,
            },
            token,
            corr1
          );
          await reqJson(`${ADMISSIONS_URL}/api/applications/CAND-S1-A/photo`, 'POST', {}, token, corr1);

          // Fault 1: timeout on confirm while gateway actually captured
          await reqJson(`${SIMULATORS_URL}/internal/faults/gateway`, 'POST', { timeoutOnConfirm: true });
          const payRes = await reqJson(`${ADMISSIONS_URL}/api/applications/CAND-S1-A/pay`, 'POST', {}, token, corr1);
          assertCheck(assertions, 'timeout_returns_pending', payRes.status === 202 && payRes.data.status === 'PENDING', `Got ${payRes.status}`);

          // Verify second pay attempt is blocked while unresolved
          const retryPay = await reqJson(`${ADMISSIONS_URL}/api/applications/CAND-S1-A/pay`, 'POST', {}, token, corr1);
          assertCheck(assertions, 'second_attempt_blocked', retryPay.status === 409, `Got ${retryPay.status}`);

          // Deliver callback #1 now
          const purposeRef = `FEE:${DEFAULT_EXAM_ID}:CAND-S1-A`;
          const cb1 = await reqJson(`${SIMULATORS_URL}/internal/gateway/deliver-callback`, 'POST', { purposeRef });
          assertCheck(assertions, 'callback_1_accepted', cb1.ok, `Status ${cb1.status}`);

          // Advance controlled clock by 1 hour (in local mode) and deliver duplicate callback #2
          if (!cluster.isComposeMode) {
            await reqJson(`${INFRA_URL}/internal/clock/advance`, 'POST', { ms: 3600_000 });
          }
          const cbEventId = String((cb1.data as { callbackEventId: string }).callbackEventId);
          await reqJson(`${SIMULATORS_URL}/internal/gateway/deliver-callback`, 'POST', {
            purposeRef,
            callbackEventId: cbEventId,
          });

          // Case 2: Contradictory evidence on CAND-S1-B -> stays UNDER_REVIEW without second debit
          await reqJson(`${SIMULATORS_URL}/internal/faults/gateway`, 'POST', { timeoutOnConfirm: true, contradictoryStatus: true });
          await reqJson(
            `${ADMISSIONS_URL}/api/applications`,
            'POST',
            {
              candidateId: 'CAND-S1-B',
              fullName: 'Meera S1B',
              dateOfBirth: '2000-02-02',
              districtPreferences: [DISTRICTS[0], DISTRICTS[1], DISTRICTS[2]],
              needsGroundFloor: false,
              needsScribe: false,
            },
            token,
            corr2
          );
          await reqJson(`${ADMISSIONS_URL}/api/applications/CAND-S1-B/photo`, 'POST', {}, token, corr2);
          await reqJson(`${ADMISSIONS_URL}/api/applications/CAND-S1-B/pay`, 'POST', {}, token, corr2);
          const pB = `FEE:${DEFAULT_EXAM_ID}:CAND-S1-B`;
          await reqJson(`${SIMULATORS_URL}/internal/gateway/deliver-callback`, 'POST', { purposeRef: pB, overrideStatus: 'CAPTURED' });
          // Send late contradictory status query while ensuring CAND-S1-B if not captured or testing another under_review:
          // Actually callback captured CAND-S1-B; let's test CAND-S1-C where status query fails first, callback disagrees!
          await reqJson(
            `${ADMISSIONS_URL}/api/applications`,
            'POST',
            {
              candidateId: 'CAND-S1-C',
              fullName: 'Kiran S1C',
              dateOfBirth: '2000-03-03',
              districtPreferences: [DISTRICTS[0], DISTRICTS[1], DISTRICTS[2]],
              needsGroundFloor: false,
              needsScribe: false,
            },
            token,
            corr2
          );
          await reqJson(`${ADMISSIONS_URL}/api/applications/CAND-S1-C/photo`, 'POST', {}, token, corr2);
          await reqJson(`${ADMISSIONS_URL}/api/applications/CAND-S1-C/pay`, 'POST', {}, token, corr2);
          const pC = `FEE:${DEFAULT_EXAM_ID}:CAND-S1-C`;
          // Reconcile gets contradictory FAILED status, then callback says CAPTURED, wait:
          // First reconcile puts STATUS_QUERY=FAILED in evidence, let's verify state doesn't allow another debit:
          await reqJson(`${ADMISSIONS_URL}/api/payments/${encodeURIComponent(pC)}/reconcile`, 'POST', {}, token, corr2);
          const payBlockedC = await reqJson(`${ADMISSIONS_URL}/api/applications/CAND-S1-C/pay`, 'POST', {}, token, corr2);
          assertCheck(assertions, 'unresolved_c_blocks_second_debit', payBlockedC.status === 409, `Got ${payBlockedC.status}`);

          // Gate: Compare gateway captures vs applicant ledger entries for CAND-S1-A
          const gw = (await reqJson<{ captures: Array<{ purposeRef: string; status: string }> }>(`${SIMULATORS_URL}/internal/gateway/captures`)).data;
          const led = (await reqJson<{ ledger: Array<{ purpose_ref: string; entry_type: string }> }>(`${ADMISSIONS_URL}/api/internal/ledger`, 'GET', undefined, token)).data;
          const gwA = gw.captures.filter((c) => c.purposeRef === purposeRef && c.status === 'CAPTURED');
          const ledA = led.ledger.filter((l) => l.purpose_ref === purposeRef && l.entry_type === 'CAPTURE');
          assertCheck(assertions, 'one_gw_capture_one_ledger_capture', gwA.length === 1 && ledA.length === 1, `gw=${gwA.length}, ledger=${ledA.length}`);

          await waitUntil(async () => {
            const ov = await reqJson<{ eligibleCount: number }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token);
            return ov.data.eligibleCount >= 2;
          });
          observedState = { gwCaptures: gw.captures.length, ledgerEntries: led.ledger.length };
        }
      );

    case 2:
      return wrap(
        'Repeatable capacity-safe allocation with accessibility constraints',
        'REQUIRED',
        2002,
        'Accessible seat pool contention + overflow candidate',
        async () => {
          correlationIds.push('corr-s2-alloc');
          await setupStandardCentres([
            { centreId: 'C-SGU-1', name: 'Saptagiri Tiny', district: DISTRICTS[0], groundSeatsPerShift: 0, upperSeatsPerShift: 1, scribeSeatsPerShift: 1, shifts: ['SHIFT-1'] },
          ]);

          // General candidate submitted EARLIER than accessible candidate, plus 1 overflow accessible candidate
          await createAndPayCandidate('CAND-S2-GEN', { gf: false, scr: false, submittedAt: '2026-11-01T08:00:00Z', corrId: 'corr-s2-alloc' });
          await createAndPayCandidate('CAND-S2-ACC1', { gf: true, scr: true, submittedAt: '2026-11-01T09:00:00Z', corrId: 'corr-s2-alloc' });
          await createAndPayCandidate('CAND-S2-ACC2', { gf: true, scr: true, submittedAt: '2026-11-01T10:00:00Z', corrId: 'corr-s2-alloc' });

          await waitUntil(async () => {
            const ov = await reqJson<{ eligibleCount: number }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token);
            return ov.data.eligibleCount === 3;
          });

          const snap = await reqJson<{ snapshotId: string }>(`${ALLOCATION_URL}/api/allocation/freeze-snapshot`, 'POST', {}, token);
          const dry1 = await reqJson<{ assignmentDigest: string; assignedCount: number; exceptionCount: number }>(
            `${ALLOCATION_URL}/api/allocation/run`,
            'POST',
            { snapshotId: snap.data.snapshotId, dryRun: true },
            token
          );
          const runAct = await reqJson<{
            assignmentDigest: string;
            assignedCount: number;
            exceptionCount: number;
            exceptions: Array<{ candidateId: string; reasonCode: string }>;
          }>(`${ALLOCATION_URL}/api/allocation/run`, 'POST', { snapshotId: snap.data.snapshotId }, token);

          assertCheck(assertions, 'repeatable_digest_match', dry1.data.assignmentDigest === runAct.data.assignmentDigest, 'Digests match');
          assertCheck(assertions, 'accessible_protected_overflow_retained', runAct.data.assignedCount === 2 && runAct.data.exceptionCount === 1, `assigned=${runAct.data.assignedCount}, exc=${runAct.data.exceptionCount}`);
          assertCheck(assertions, 'exception_specific_reason', runAct.data.exceptions[0].candidateId === 'CAND-S2-ACC2' && runAct.data.exceptions[0].reasonCode === 'INSUFFICIENT_ACCESSIBLE_CAPACITY', runAct.data.exceptions[0].reasonCode);

          const ov = (await reqJson<{ assignments: Array<{ candidate_id: string; floor: number; scribe_allocated: boolean; shift_id: string; seat_id: string }> }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data;
          const acc1 = ov.assignments.find((a) => a.candidate_id === 'CAND-S2-ACC1')!;
          assertCheck(assertions, 'acc_on_ground_floor_with_scribe', acc1.floor === 0 && acc1.scribe_allocated, `floor=${acc1.floor}`);
          observedState = { digest: runAct.data.assignmentDigest, assigned: ov.assignments.length, exceptions: runAct.data.exceptions };
        }
      );

    case 3:
      return wrap(
        'Centre cancellation with impact preview & targeted reissue',
        'STRONG_TIER',
        3003,
        'Cancel centre C-SGU-1 after card issuance',
        async () => {
          correlationIds.push('corr-s3-cancel');
          await setupStandardCentres();
          await createAndPayCandidate('CAND-S3-A', { prefs: [DISTRICTS[0], DISTRICTS[1], DISTRICTS[2]], corrId: 'corr-s3-cancel' });
          await createAndPayCandidate('CAND-S3-B', { prefs: [DISTRICTS[1], DISTRICTS[2], DISTRICTS[0]], corrId: 'corr-s3-cancel' });

          await waitUntil(async () => (await reqJson<{ eligibleCount: number }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data.eligibleCount === 2);
          await reqJson(`${ALLOCATION_URL}/api/allocation/freeze-snapshot`, 'POST', {}, token);
          await reqJson(`${ALLOCATION_URL}/api/allocation/run`, 'POST', {}, token);
          await reqJson(`${ALLOCATION_URL}/api/allocation/cards/authorise`, 'POST', {}, token);

          await waitUntil(async () => ((await reqJson<{ cardStats: Record<string, number> }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data.cardStats.ISSUED || 0) === 2);
          const beforeA = (await reqJson<{ card: { qrToken: string; issuanceVersion: number } }>(`${ALLOCATION_URL}/api/cards/CAND-S3-A`, 'GET', undefined, token)).data;
          const beforeB = (await reqJson<{ card: { qrToken: string; issuanceVersion: number } }>(`${ALLOCATION_URL}/api/cards/CAND-S3-B`, 'GET', undefined, token)).data;

          const preview = (await reqJson<{ affectedCount: number; replaceableCount: number }>(`${ALLOCATION_URL}/api/allocation/centres/C-SGU-1/preview-cancel`, 'POST', {}, token)).data;
          assertCheck(assertions, 'preview_counts', preview.affectedCount === 1 && preview.replaceableCount === 1, JSON.stringify(preview));

          await reqJson(`${ALLOCATION_URL}/api/allocation/centres/C-SGU-1/cancel`, 'POST', { reason: 'Structural roof repair' }, token);
          await waitUntil(async () => {
            const cA = (await reqJson<{ card?: { issuanceVersion: number; downloadReady: boolean } }>(`${ALLOCATION_URL}/api/cards/CAND-S3-A`, 'GET', undefined, token)).data;
            return Boolean(cA.card?.downloadReady && cA.card.issuanceVersion === 2);
          });

          const afterB = (await reqJson<{ card: { issuanceVersion: number } }>(`${ALLOCATION_URL}/api/cards/CAND-S3-B`, 'GET', undefined, token)).data;
          assertCheck(assertions, 'unaffected_card_unchanged', afterB.card.issuanceVersion === beforeB.card.issuanceVersion, `B version=${afterB.card.issuanceVersion}`);

          const oldQr = (await reqJson<{ valid: boolean; status: string }>(`${ALLOCATION_URL}/api/public/verify/${beforeA.card.qrToken}`)).data;
          assertCheck(assertions, 'old_qr_invalidated', !oldQr.valid && oldQr.status === 'SUPERSEDED', JSON.stringify(oldQr));
          observedState = { preview, oldQrStatus: oldQr.status };
        }
      );

    case 4:
      return wrap(
        'Worker killed (SIGKILL) during bulk card creation & restarted',
        'REQUIRED',
        4004,
        'SIGKILL cards-worker mid-batch, then restart',
        async () => {
          correlationIds.push('corr-s4-kill');
          transcript.push({ at: new Date().toISOString(), event: 'setup_start', detail: 'Creating 8 eligible candidates' });
          await setupStandardCentres();
          for (let i = 1; i <= 8; i++) {
            await createAndPayCandidate(`CAND-S4-${i}`, { corrId: 'corr-s4-kill' });
          }
          await waitUntil(async () => (await reqJson<{ eligibleCount: number }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data.eligibleCount === 8);
          await reqJson(`${ALLOCATION_URL}/api/allocation/freeze-snapshot`, 'POST', {}, token);
          await reqJson(`${ALLOCATION_URL}/api/allocation/run`, 'POST', {}, token);

          // Authorise cards and wait for at least 1 to commit before killing worker
          await reqJson(`${ALLOCATION_URL}/api/allocation/cards/authorise`, 'POST', {}, token);
          await waitUntil(async () => ((await reqJson<{ cardStats: Record<string, number> }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data.cardStats.ISSUED || 0) >= 1);

          const midState = (await reqJson<{ cardStats: Record<string, number> }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data;
          const killInfo = await cluster.killProcess('cards-worker');
          transcript.push({ at: killInfo.killedAt, event: 'worker_killed', detail: { worker: 'cards-worker', pid: killInfo.pid, midCardStats: midState.cardStats } });

          // Restart cards-worker
          await cluster.startWorker('cards-worker', { quiet: true });
          transcript.push({ at: new Date().toISOString(), event: 'worker_restarted', detail: { worker: 'cards-worker' } });

          await waitUntil(async () => ((await reqJson<{ cardStats: Record<string, number> }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data.cardStats.ISSUED || 0) === 8, 25_000);

          const finalCards = (await reqJson<{ cards: Array<{ candidate_id: string; is_current: boolean; status: string }> }>(`${ALLOCATION_URL}/api/allocation/cards`, 'GET', undefined, token)).data;
          const currentCards = finalCards.cards.filter((c) => c.is_current && c.status === 'ISSUED');
          const uniqueCandidates = new Set(currentCards.map((c) => c.candidate_id));
          assertCheck(assertions, 'full_eligible_cardinality', currentCards.length === 8 && uniqueCandidates.size === 8, `current=${currentCards.length}, unique=${uniqueCandidates.size}`);
          transcript.push({ at: new Date().toISOString(), event: 'recovery_verified', detail: { issuedCount: currentCards.length } });
          observedState = { midIssued: midState.cardStats.ISSUED || 0, finalIssued: currentCards.length };
        }
      );

    case 5:
      return wrap(
        'Updated photo jumps urgent queue and supersedes previous card',
        'STRONG_TIER',
        5005,
        'PhotoUpdated event triggers cards.reissue.urgent',
        async () => {
          correlationIds.push('corr-s5-photo');
          await setupStandardCentres();
          await createAndPayCandidate('CAND-S5-1', { corrId: 'corr-s5-photo' });
          await waitUntil(async () => (await reqJson<{ eligibleCount: number }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data.eligibleCount === 1);
          await reqJson(`${ALLOCATION_URL}/api/allocation/freeze-snapshot`, 'POST', {}, token);
          await reqJson(`${ALLOCATION_URL}/api/allocation/run`, 'POST', {}, token);
          await reqJson(`${ALLOCATION_URL}/api/allocation/cards/authorise`, 'POST', {}, token);
          await waitUntil(async () => ((await reqJson<{ cardStats: Record<string, number> }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data.cardStats.ISSUED || 0) === 1);

          const oldCard = (await reqJson<{ card: { qrToken: string; photoVersion: number } }>(`${ALLOCATION_URL}/api/cards/CAND-S5-1`, 'GET', undefined, token)).data.card;
          await reqJson(`${ADMISSIONS_URL}/api/applications/CAND-S5-1/photo`, 'POST', {}, token, 'corr-s5-photo');

          await waitUntil(async () => {
            const c = (await reqJson<{ card?: { photoVersion: number; downloadReady: boolean } }>(`${ALLOCATION_URL}/api/cards/CAND-S5-1`, 'GET', undefined, token)).data;
            return Boolean(c.card?.downloadReady && c.card.photoVersion === 2);
          });
          const oldVerify = (await reqJson<{ valid: boolean; status: string }>(`${ALLOCATION_URL}/api/public/verify/${oldCard.qrToken}`)).data;
          assertCheck(assertions, 'old_card_superseded_by_photo', !oldVerify.valid && oldVerify.status === 'SUPERSEDED', JSON.stringify(oldVerify));
          observedState = { oldPhotoVersion: oldCard.photoVersion, newPhotoVersion: 2 };
        }
      );

    case 6:
      return wrap(
        'Download card while issuance runs returns clear preparing state then PDF',
        'STRONG_TIER',
        6006,
        'Download attempted while cards-worker temporarily stopped',
        async () => {
          correlationIds.push('corr-s6-dl');
          await setupStandardCentres();
          await createAndPayCandidate('CAND-S6-1', { corrId: 'corr-s6-dl' });
          await waitUntil(async () => (await reqJson<{ eligibleCount: number }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data.eligibleCount === 1);
          await reqJson(`${ALLOCATION_URL}/api/allocation/freeze-snapshot`, 'POST', {}, token);
          await reqJson(`${ALLOCATION_URL}/api/allocation/run`, 'POST', {}, token);

          // Pause worker briefly to inspect in-flight state deterministically
          await cluster.killProcess('cards-worker');
          await reqJson(`${ALLOCATION_URL}/api/allocation/cards/authorise`, 'POST', {}, token);

          const dlWhileQueued = await fetch(`${ALLOCATION_URL}/api/cards/CAND-S6-1/download`, {
            headers: { authorization: `Bearer ${token}` },
          });
          assertCheck(assertions, 'preparing_status_202', dlWhileQueued.status === 202, `Got ${dlWhileQueued.status}`);

          await cluster.startWorker('cards-worker', { quiet: true });
          await waitUntil(async () => ((await reqJson<{ cardStats: Record<string, number> }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data.cardStats.ISSUED || 0) === 1);

          const dlReady = await fetch(`${ALLOCATION_URL}/api/cards/CAND-S6-1/download`, {
            headers: { authorization: `Bearer ${token}` },
          });
          const buf = Buffer.from(await dlReady.arrayBuffer());
          assertCheck(assertions, 'pdf_delivered', dlReady.status === 200 && buf.subarray(0, 4).toString('utf8') === '%PDF', `status=${dlReady.status}, bytes=${buf.length}`);
          observedState = { preparingStatus: 202, pdfBytes: buf.length };
        }
      );

    case 7:
      return wrap(
        'Interrupted scan upload resumes confirmed parts & deduplicates duplicate batch',
        'REQUIRED',
        7007,
        'Interrupted upload after part 0 + duplicate upload from second batch',
        async () => {
          correlationIds.push('corr-s7-scan');
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems(), reason: 'Final key S1' }, token);

          const gen = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', {
            candidateId: 'CAND-S7-1',
            shiftId: 'SHIFT-1',
            paperId: 'PAPER-S1',
            answers: buildCandidateAnswers(0),
          })).data;

          const bundle = Buffer.from(JSON.stringify([{ candidateId: 'CAND-S7-1', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', contentBase64: gen.contentBase64 }]), 'utf8');
          const declaredSha = crypto.createHash('sha256').update(bundle).digest('hex');
          const p0 = bundle.subarray(0, Math.floor(bundle.length / 2));
          const p1 = bundle.subarray(Math.floor(bundle.length / 2));

          // Upload part 0 only, then simulate connection interruption
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', {
            batchId: 'BATCH-S7-1',
            hubId: 'HUB-01',
            declaredSize: bundle.length,
            declaredSha256: declaredSha,
            totalParts: 2,
            manifest: [{ candidateId: 'CAND-S7-1', shiftId: 'SHIFT-1', paperId: 'PAPER-S1' }],
          }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S7-1/parts/0`, 'PUT', {
            contentBase64: p0.toString('base64'),
            sha256: crypto.createHash('sha256').update(p0).digest('hex'),
          }, token);

          // Resume session queries server-confirmed parts
          const statusRes = (await reqJson<{ ackedParts: number[]; ackedBytes: number }>(`${SCORING_URL}/api/scans/batches/BATCH-S7-1/status`, 'GET', undefined, token)).data;
          assertCheck(assertions, 'server_confirmed_part_0_only', statusRes.ackedParts.length === 1 && statusRes.ackedParts[0] === 0 && statusRes.ackedBytes === p0.length, JSON.stringify(statusRes));

          // Upload remaining part 1 & commit
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S7-1/parts/1`, 'PUT', {
            contentBase64: p1.toString('base64'),
            sha256: crypto.createHash('sha256').update(p1).digest('hex'),
          }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S7-1/commit`, 'POST', {}, token);

          // Submit identical sheet inside a SECOND batch (BATCH-S7-DUP) from HUB-02
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', {
            batchId: 'BATCH-S7-DUP',
            hubId: 'HUB-02',
            declaredSize: bundle.length,
            declaredSha256: declaredSha,
            totalParts: 1,
            manifest: [{ candidateId: 'CAND-S7-1', shiftId: 'SHIFT-1', paperId: 'PAPER-S1' }],
          }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S7-DUP/parts/0`, 'PUT', {
            contentBase64: bundle.toString('base64'),
            sha256: declaredSha,
          }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S7-DUP/commit`, 'POST', {}, token);

          await waitUntil(async () => {
            const gate = (await reqJson<{ ready: boolean; acceptedSheetCount: number }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data;
            return gate.ready && gate.acceptedSheetCount === 1;
          });

          const ov = (await reqJson<{ sheets: unknown[] }>(`${SCORING_URL}/api/scans/overview`, 'GET', undefined, token)).data;
          assertCheck(assertions, 'single_logical_sheet_accepted', ov.sheets.length === 1, `sheets=${ov.sheets.length}`);
          observedState = { resumedBytes: p0.length, totalBytes: bundle.length, logicalSheets: ov.sheets.length };
        }
      );

    case 8:
      return wrap(
        'Unreadable sheet routed to review queue while other candidates proceed',
        'STRONG_TIER',
        8008,
        'Unreadable OMR sheet in batch alongside readable sheet',
        async () => {
          correlationIds.push('corr-s8-review');
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems(), reason: 'Final key S1' }, token);

          const good = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', {
            candidateId: 'CAND-S8-GOOD',
            shiftId: 'SHIFT-1',
            paperId: 'PAPER-S1',
            answers: buildCandidateAnswers(0),
          })).data;
          const bad = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', {
            candidateId: 'CAND-S8-BAD',
            shiftId: 'SHIFT-1',
            paperId: 'PAPER-S1',
            unreadable: true,
          })).data;

          const bundle = Buffer.from(
            JSON.stringify([
              { candidateId: 'CAND-S8-GOOD', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', contentBase64: good.contentBase64 },
              { candidateId: 'CAND-S8-BAD', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', contentBase64: bad.contentBase64 },
            ]),
            'utf8'
          );
          const sha = crypto.createHash('sha256').update(bundle).digest('hex');
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', { batchId: 'BATCH-S8', hubId: 'HUB-01', declaredSize: bundle.length, declaredSha256: sha, totalParts: 1, manifest: [] }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S8/parts/0`, 'PUT', { contentBase64: bundle.toString('base64'), sha256: sha }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S8/commit`, 'POST', {}, token);

          await waitUntil(async () => {
            const ov = (await reqJson<{ reviews: Array<{ status: string }>; sheets: unknown[] }>(`${SCORING_URL}/api/scans/overview`, 'GET', undefined, token)).data;
            return ov.sheets.length === 1 && ov.reviews.length === 1;
          });

          const gateBlocked = (await reqJson<{ ready: boolean; holdReasons: string[] }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data;
          assertCheck(assertions, 'gate_blocked_by_pending_review', !gateBlocked.ready && gateBlocked.holdReasons.some((h) => h.includes('need review')), JSON.stringify(gateBlocked.holdReasons));

          const ov = (await reqJson<{ reviews: Array<{ review_id: string }> }>(`${SCORING_URL}/api/scans/overview`, 'GET', undefined, token)).data;
          await reqJson(
            `${SCORING_URL}/api/reviews/${ov.reviews[0].review_id}/resolve`,
            'POST',
            { decision: 'ACCEPT', reason: 'Verified visual bubbles manually', answers: buildCandidateAnswers(1) },
            sysToken('REVIEWER')
          );

          await waitUntil(async () => (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready);
          observedState = { holdReasonsBeforeResolve: gateBlocked.holdReasons };
        }
      );

    case 9:
      return wrap(
        'Idempotent upheld ₹100 objection refund',
        'STRONG_TIER',
        9009,
        'Replay refund call for upheld objection',
        async () => {
          correlationIds.push('corr-s9-refund');
          await createAndPayCandidate('CAND-S9-1', { corrId: 'corr-s9-refund' });
          const objRes = await reqJson<{ objection: { objection_id: string } }>(
            `${ADMISSIONS_URL}/api/objections`,
            'POST',
            {
              candidateId: 'CAND-S9-1',
              shiftId: 'SHIFT-1',
              paperId: 'PAPER-S1',
              questionNumber: 5,
              provisionalKeyVersion: 1,
              suggestedAnswer: 'B',
              rationale: 'Option B verified in standard text',
            },
            token
          );
          const objId = objRes.data.objection.objection_id;
          await reqJson(`${ADMISSIONS_URL}/api/objections/${objId}/adjudicate`, 'POST', { decision: 'UPHELD', reason: 'Confirmed ambiguity' }, sysToken('EXPERT'));

          const r1 = await reqJson<{ refundProviderRef: string }>(`${ADMISSIONS_URL}/api/objections/${objId}/refund`, 'POST', {}, token);
          const r2 = await reqJson<{ refundProviderRef: string; idempotentReplay?: boolean }>(`${ADMISSIONS_URL}/api/objections/${objId}/refund`, 'POST', {}, token);
          assertCheck(assertions, 'idempotent_refund_ref', r1.data.refundProviderRef === r2.data.refundProviderRef && Boolean(r2.data.idempotentReplay), JSON.stringify(r2.data));

          const led = (await reqJson<{ ledger: Array<{ entry_type: string; amount_paise: number }> }>(`${ADMISSIONS_URL}/api/internal/ledger`, 'GET', undefined, token)).data;
          const objRefunds = led.ledger.filter((l) => l.entry_type === 'REFUND');
          assertCheck(assertions, 'single_refund_ledger_entry', objRefunds.length === 1 && objRefunds[0].amount_paise === 10000, `refunds=${objRefunds.length}`);
          observedState = { refundRef: r1.data.refundProviderRef };
        }
      );

    case 10:
      return wrap(
        'Revised answer key, rescoring across shifts, new normalisation & explanation',
        'REQUIRED',
        1010,
        'Key revision (Q5 -> B, Q12 dropped) on Shift 1 after Revision 1',
        async () => {
          correlationIds.push('corr-s10-norm');
          const cands = [
            { id: 'CAND-S10-1', shift: 'SHIFT-1', paper: 'PAPER-S1', dob: '1999-01-01', ans: buildCandidateAnswers(0, [5, 12]) },
            { id: 'CAND-S10-2', shift: 'SHIFT-1', paper: 'PAPER-S1', dob: '1999-02-01', ans: buildCandidateAnswers(1, [2, 3]) },
            { id: 'CAND-S10-3', shift: 'SHIFT-2', paper: 'PAPER-S2', dob: '1999-03-01', ans: buildCandidateAnswers(2, [4]) },
            { id: 'CAND-S10-4', shift: 'SHIFT-2', paper: 'PAPER-S2', dob: '1999-04-01', ans: buildCandidateAnswers(3, [6, 8, 9]) },
            { id: 'CAND-S10-5', shift: 'SHIFT-3', paper: 'PAPER-S3', dob: '1999-05-01', ans: buildCandidateAnswers(0, [1]) },
            { id: 'CAND-S10-6', shift: 'SHIFT-3', paper: 'PAPER-S3', dob: '1999-06-01', ans: buildCandidateAnswers(1, [10, 11]) },
          ];
          // Give CAND-S10-1 option 'B' on Q5 so revising Q5->B & dropping Q12 alters CAND-S10-1's score!
          cands[0].ans[4] = 'B';
          cands[0].ans[11] = 'A';

          await reqJson(`${SCORING_URL}/api/scoring/roster`, 'POST', { candidates: cands.map((c) => ({ candidateId: c.id, fullName: c.id, dateOfBirth: c.dob })) }, token);
          for (const sh of SHIFTS) {
            await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: sh.paperId, stage: 'FINAL', items: buildKeyItems(), reason: 'Initial final key' }, token);
          }

          const bundleItems = [];
          for (const c of cands) {
            const g = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', { candidateId: c.id, shiftId: c.shift, paperId: c.paper, answers: c.ans })).data;
            bundleItems.push({ candidateId: c.id, shiftId: c.shift, paperId: c.paper, contentBase64: g.contentBase64 });
          }
          const bundle = Buffer.from(JSON.stringify(bundleItems), 'utf8');
          const sha = crypto.createHash('sha256').update(bundle).digest('hex');
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', { batchId: 'BATCH-S10', hubId: 'HUB-01', declaredSize: bundle.length, declaredSha256: sha, totalParts: 1, manifest: [] }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S10/parts/0`, 'PUT', { contentBase64: bundle.toString('base64'), sha256: sha }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S10/commit`, 'POST', {}, token);

          await waitUntil(async () => (await reqJson<{ ready: boolean; acceptedSheetCount: number }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready);
          await reqJson(`${SCORING_URL}/api/publication/release`, 'POST', { reason: 'Initial Revision 1' }, token);
          await waitUntil(async () => (await reqJson<{ currentRevisionNumber?: number }>(`${RESULTS_URL}/api/results/status`)).data.currentRevisionNumber === 1);

          // Revise key for PAPER-S1: Q5->B, Q12 dropped
          const key2Items = buildKeyItems({ 5: { correctChoices: ['B'] }, 12: { dropped: true } });
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: key2Items, reason: 'Q5->B, Q12 dropped' }, token);
          await waitUntil(async () => (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready);

          const pub2 = (await reqJson<{
            revisionNumber: number;
            results: Array<{ candidateId: string; rawUnits: number; rawMarks: number; normalisedMarks: number; rank: number; explanation: string; affectedQuestions: number[] }>;
            statsByShift: Record<string, { mean: number; stdDev: number }>;
            overallMean: number;
            overallStdDev: number;
          }>(`${SCORING_URL}/api/publication/release`, 'POST', { reason: 'Revision 2 key correction' }, token)).data;

          // INDEPENDENT VERIFICATION (Gate): compute raw scores, shift stats, normalisation & ranks from scratch
          const key1 = buildKeyItems();
          const indepRaw = cands.map((c) => {
            const k = c.paper === 'PAPER-S1' ? key2Items : key1;
            let units = 0;
            for (let q = 0; q < QUESTIONS_PER_PAPER; q++) {
              if (k[q].dropped) units += 4;
              else if (c.ans[q] === null) units += 0;
              else if (k[q].correctChoices.includes(c.ans[q]!)) units += 4;
              else units -= 1;
            }
            return { ...c, units, raw: units / 4 };
          });
          const overallMean = indepRaw.reduce((s, r) => s + r.raw, 0) / indepRaw.length;
          const overallStd = Math.sqrt(indepRaw.reduce((s, r) => s + (r.raw - overallMean) ** 2, 0) / indepRaw.length);

          for (const c of indepRaw) {
            const shRows = indepRaw.filter((x) => x.shift === c.shift);
            const shMean = shRows.reduce((s, r) => s + r.raw, 0) / shRows.length;
            const shStd = Math.sqrt(shRows.reduce((s, r) => s + (r.raw - shMean) ** 2, 0) / shRows.length);
            const expectedNorm = Math.round((((shStd === 0 ? overallMean : ((c.raw - shMean) / shStd) * overallStd + overallMean)) + Number.EPSILON) * 100) / 100;
            const got = pub2.results.find((r) => r.candidateId === c.id)!;
            assertCheck(assertions, `indep_raw_${c.id}`, got.rawUnits === c.units, `got=${got.rawUnits}, exp=${c.units}`);
            assertCheck(assertions, `indep_norm_${c.id}`, Math.abs(got.normalisedMarks - expectedNorm) < 0.001, `got=${got.normalisedMarks}, exp=${expectedNorm}`);
          }

          await waitUntil(async () => (await reqJson<{ currentRevisionNumber?: number }>(`${RESULTS_URL}/api/results/status`)).data.currentRevisionNumber === 2);
          const cand1View = (await reqJson<{ explanation: string; affectedQuestions: number[]; priorRawMarks: number; rawMarks: number }>(`${RESULTS_URL}/api/results/candidate/CAND-S10-1`, 'GET', undefined, token)).data;
          assertCheck(assertions, 'candidate_explanation_present', cand1View.affectedQuestions.includes(5) && cand1View.affectedQuestions.includes(12) && cand1View.rawMarks > cand1View.priorRawMarks, JSON.stringify(cand1View));
          observedState = { cand1View, overallMean, overallStd };
        }
      );

    case 11:
      return wrap(
        'Kill scoring-worker (SIGKILL) during rescoring and recover',
        'BEST_ADDITIONAL',
        1111,
        'SIGKILL scoring-worker mid-rescoring run',
        async () => {
          correlationIds.push('corr-s11-kill-score');
          const cands = Array.from({ length: 24 }, (_, i) => ({
            id: `CAND-S11-${i + 1}`,
            shift: 'SHIFT-1',
            paper: 'PAPER-S1',
            dob: '1999-01-01',
            ans: buildCandidateAnswers(i % 3),
          }));
          await reqJson(`${SCORING_URL}/api/scoring/roster`, 'POST', { candidates: cands.map((c) => ({ candidateId: c.id, fullName: c.id, dateOfBirth: c.dob })) }, token);
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems(), reason: 'Initial' }, token);

          const bundleItems = [];
          for (const c of cands) {
            const g = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', { candidateId: c.id, shiftId: c.shift, paperId: c.paper, answers: c.ans })).data;
            bundleItems.push({ candidateId: c.id, shiftId: c.shift, paperId: c.paper, contentBase64: g.contentBase64 });
          }
          const bundle = Buffer.from(JSON.stringify(bundleItems), 'utf8');
          const sha = crypto.createHash('sha256').update(bundle).digest('hex');
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', { batchId: 'BATCH-S11', hubId: 'HUB-01', declaredSize: bundle.length, declaredSha256: sha, totalParts: 1, manifest: [] }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S11/parts/0`, 'PUT', { contentBase64: bundle.toString('base64'), sha256: sha }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S11/commit`, 'POST', {}, token);

          await waitUntil(async () => (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready, 20_000);

          // Trigger key revision -> 24 rescore jobs, kill scoring-worker mid-flight once >=1 job commits, then restart
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems({ 1: { dropped: true } }), reason: 'Drop Q1' }, token);
          await waitUntil(async () => {
            const ovMid = (await reqJson<{ rescoreRuns: Array<{ completed_jobs: number }> }>(`${SCORING_URL}/api/scoring/overview`, 'GET', undefined, token)).data;
            return (ovMid.rescoreRuns[0]?.completed_jobs || 0) >= 1;
          }, 10_000);
          const midOv = (await reqJson<{ rescoreRuns: Array<{ completed_jobs: number; total_jobs: number; status: string }> }>(`${SCORING_URL}/api/scoring/overview`, 'GET', undefined, token)).data;
          const kill = await cluster.killProcess('scoring-worker');
          transcript.push({
            at: kill.killedAt,
            event: 'scoring_worker_killed',
            detail: { pid: kill.pid, midRescoreRun: midOv.rescoreRuns[0] },
          });
          assertCheck(
            assertions,
            'killed_mid_rescoring',
            (midOv.rescoreRuns[0]?.completed_jobs || 0) < 24,
            `midCompleted=${midOv.rescoreRuns[0]?.completed_jobs}/24`
          );

          await cluster.startWorker('scoring-worker', { quiet: true });
          transcript.push({ at: new Date().toISOString(), event: 'scoring_worker_restarted' });

          await waitUntil(async () => (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready, 25_000);
          const ov = (await reqJson<{ rescoreRuns: Array<{ status: string; completed_jobs: number; total_jobs: number }> }>(`${SCORING_URL}/api/scoring/overview`, 'GET', undefined, token)).data;
          assertCheck(assertions, 'rescore_run_completed', ov.rescoreRuns[0].status === 'COMPLETED' && ov.rescoreRuns[0].completed_jobs === 24, JSON.stringify(ov.rescoreRuns[0]));
          observedState = { midCompleted: midOv.rescoreRuns[0]?.completed_jobs, rescoreRun: ov.rescoreRuns[0] };
        }
      );

    case 12:
      return wrap(
        'Serve released results consistently while scoring service & worker are stopped',
        'BEST_ADDITIONAL',
        1212,
        'Kill scans-scoring and scoring-worker after publication',
        async () => {
          correlationIds.push('corr-s12-read-only');
          await reqJson(`${SCORING_URL}/api/scoring/roster`, 'POST', { candidates: [{ candidateId: 'CAND-S12-1', fullName: 'Aarav S12', dateOfBirth: '1999-01-01' }] }, token);
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems(), reason: 'Final S1' }, token);
          const g = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', { candidateId: 'CAND-S12-1', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', answers: buildCandidateAnswers(0) })).data;
          const bundle = Buffer.from(JSON.stringify([{ candidateId: 'CAND-S12-1', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', contentBase64: g.contentBase64 }]), 'utf8');
          const sha = crypto.createHash('sha256').update(bundle).digest('hex');
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', { batchId: 'BATCH-S12', hubId: 'HUB-01', declaredSize: bundle.length, declaredSha256: sha, totalParts: 1, manifest: [] }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S12/parts/0`, 'PUT', { contentBase64: bundle.toString('base64'), sha256: sha }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S12/commit`, 'POST', {}, token);
          await waitUntil(async () => (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready);
          await reqJson(`${SCORING_URL}/api/publication/release`, 'POST', { reason: 'Published before scoring shutdown' }, token);
          await waitUntil(async () => (await reqJson<{ currentRevisionNumber?: number }>(`${RESULTS_URL}/api/results/status`)).data.currentRevisionNumber === 1);

          // Stop BOTH scans-scoring and scoring-worker
          await cluster.killProcess('scoring-worker');
          await cluster.killProcess('scans-scoring');

          const candToken = sysToken('CANDIDATE', { candidateId: 'CAND-S12-1' });
          const resWhileDown = await reqJson<{ revisionNumber: number; candidateId: string }>(`${RESULTS_URL}/api/results/candidate/CAND-S12-1`, 'GET', undefined, candToken);
          const otherCandForbidden = await reqJson(`${RESULTS_URL}/api/results/candidate/CAND-S12-OTHER`, 'GET', undefined, candToken);
          assertCheck(assertions, 'results_served_with_scoring_stopped', resWhileDown.ok && resWhileDown.data.revisionNumber === 1, `status=${resWhileDown.status}`);
          assertCheck(assertions, 'privacy_enforced_when_scoring_stopped', otherCandForbidden.status === 403, `status=${otherCandForbidden.status}`);

          // Restart scans-scoring and scoring-worker for subsequent scenarios
          await cluster.startProcess({ name: 'scans-scoring', cwd: path.join(rootDir, 'services/scans-scoring'), command: 'tsx', args: ['src/index.ts'], healthUrl: `${SCORING_URL}/health` }, true);
          await cluster.startWorker('scoring-worker', { quiet: true });
          observedState = { servedWithScoringDown: resWhileDown.data };
        }
      );

    case 13:
      return wrap(
        'SMS rate limit overflow, simulated silent loss, and WhatsApp fallback',
        'STRONG_TIER',
        1313,
        'smsRateLimitPerSec=2 + smsSilentDropEveryN=2',
        async () => {
          correlationIds.push('corr-s13-notif');
          await reqJson(`${SIMULATORS_URL}/internal/faults/messaging`, 'POST', { smsRateLimitPerSec: 2, smsSilentDropEveryN: 2, whatsappFallbackEnabled: true });

          const cands = Array.from({ length: 6 }, (_, i) => ({ id: `CAND-S13-${i + 1}`, shift: 'SHIFT-1', paper: 'PAPER-S1', dob: '1999-01-01', ans: buildCandidateAnswers(i % 3) }));
          await reqJson(`${SCORING_URL}/api/scoring/roster`, 'POST', { candidates: cands.map((c) => ({ candidateId: c.id, fullName: c.id, dateOfBirth: c.dob })) }, token);
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems(), reason: 'Final' }, token);
          const bundleItems = [];
          for (const c of cands) {
            const g = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', { candidateId: c.id, shiftId: c.shift, paperId: c.paper, answers: c.ans })).data;
            bundleItems.push({ candidateId: c.id, shiftId: c.shift, paperId: c.paper, contentBase64: g.contentBase64 });
          }
          const bundle = Buffer.from(JSON.stringify(bundleItems), 'utf8');
          const sha = crypto.createHash('sha256').update(bundle).digest('hex');
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', { batchId: 'BATCH-S13', hubId: 'HUB-01', declaredSize: bundle.length, declaredSha256: sha, totalParts: 1, manifest: [] }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S13/parts/0`, 'PUT', { contentBase64: bundle.toString('base64'), sha256: sha }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S13/commit`, 'POST', {}, token);
          await waitUntil(async () => (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready);
          await reqJson(`${SCORING_URL}/api/publication/release`, 'POST', { reason: 'Pub for notification test' }, token);

          const disp = (await reqJson<{ smsAccepted: number; whatsappFallback: number }>(`${SCORING_URL}/api/notifications/dispatch`, 'POST', {}, token)).data;
          const ledger = (await reqJson<{ summary: { smsRateLimited: number; smsSilentlyDropped: number; whatsappAccepted: number } }>(`${SIMULATORS_URL}/internal/notifications/ledger`)).data;
          assertCheck(assertions, 'rate_limit_triggered_fallback', disp.whatsappFallback > 0 && ledger.summary.smsRateLimited > 0, JSON.stringify({ disp, summary: ledger.summary }));
          assertCheck(assertions, 'silent_drop_recorded_honestly', ledger.summary.smsSilentlyDropped > 0, JSON.stringify(ledger.summary));
          observedState = { disp, summary: ledger.summary };
        }
      );

    case 14:
      return wrap(
        'Corrected published revision during department outage + cursor recovery',
        'STRONG_TIER',
        1414,
        'departmentFaults.outage = true during publication',
        async () => {
          correlationIds.push('corr-s14-dept');
          await reqJson(`${SIMULATORS_URL}/internal/faults/department`, 'POST', { outage: true });

          await reqJson(`${SCORING_URL}/api/scoring/roster`, 'POST', { candidates: [{ candidateId: 'CAND-S14-1', fullName: 'Aarav S14', dateOfBirth: '1999-01-01' }] }, token);
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems(), reason: 'Final' }, token);
          const g = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', { candidateId: 'CAND-S14-1', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', answers: buildCandidateAnswers(0) })).data;
          const bundle = Buffer.from(JSON.stringify([{ candidateId: 'CAND-S14-1', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', contentBase64: g.contentBase64 }]), 'utf8');
          const sha = crypto.createHash('sha256').update(bundle).digest('hex');
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', { batchId: 'BATCH-S14', hubId: 'HUB-01', declaredSize: bundle.length, declaredSha256: sha, totalParts: 1, manifest: [] }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S14/parts/0`, 'PUT', { contentBase64: bundle.toString('base64'), sha256: sha }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S14/commit`, 'POST', {}, token);
          await waitUntil(async () => (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready);
          await reqJson(`${SCORING_URL}/api/publication/release`, 'POST', { reason: 'Pub during dept outage' }, token);

          // Recover missed updates via cursor once department recovers
          await reqJson(`${SIMULATORS_URL}/internal/faults/department`, 'POST', { outage: false });
          const deptToken = sysToken('DEPARTMENT', { departmentId: 'DEPT-REV' });
          const otherDeptDenied = await reqJson(`${SCORING_URL}/api/departments/DEPT-PWD/updates?cursor=0`, 'GET', undefined, deptToken);
          assertCheck(assertions, 'department_scope_enforced', otherDeptDenied.status === 403, `status=${otherDeptDenied.status}`);

          const rec1 = (await reqJson<{ pulled: number; applied: number }>(`${SIMULATORS_URL}/internal/department/recover`, 'POST', { departmentId: 'DEPT-REV', cursor: 0, token: deptToken })).data;
          const rec2 = (await reqJson<{ pulled: number; applied: number }>(`${SIMULATORS_URL}/internal/department/recover`, 'POST', { departmentId: 'DEPT-REV', cursor: 0, token: deptToken })).data;
          assertCheck(assertions, 'cursor_recovery_idempotent', rec1.applied >= 1 && rec2.applied === 0, JSON.stringify({ rec1, rec2 }));
          observedState = { rec1, rec2 };
        }
      );

    case 15:
      return wrap(
        'Late versioned attendance ABSENT holds sheet and ignores stale version',
        'STRONG_TIER',
        1515,
        'Late ABSENT attendance v2 after sheet upload, plus stale v1',
        async () => {
          correlationIds.push('corr-s15-att');
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems(), reason: 'Final' }, token);
          const g = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', { candidateId: 'CAND-S15-1', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', answers: buildCandidateAnswers(0) })).data;
          const bundle = Buffer.from(JSON.stringify([{ candidateId: 'CAND-S15-1', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', contentBase64: g.contentBase64 }]), 'utf8');
          const sha = crypto.createHash('sha256').update(bundle).digest('hex');
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', { batchId: 'BATCH-S15', hubId: 'HUB-01', declaredSize: bundle.length, declaredSha256: sha, totalParts: 1, manifest: [] }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S15/parts/0`, 'PUT', { contentBase64: bundle.toString('base64'), sha256: sha }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S15/commit`, 'POST', {}, token);
          await waitUntil(async () => (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready);

          await reqJson(`${SCORING_URL}/api/attendance`, 'POST', { candidateId: 'CAND-S15-1', shiftId: 'SHIFT-1', attendanceVersion: 2, status: 'ABSENT' }, token);
          const stale = (await reqJson<{ ignoredStale: boolean }>(`${SCORING_URL}/api/attendance`, 'POST', { candidateId: 'CAND-S15-1', shiftId: 'SHIFT-1', attendanceVersion: 1, status: 'PRESENT' }, token)).data;
          assertCheck(assertions, 'stale_attendance_ignored', stale.ignoredStale === true, JSON.stringify(stale));

          const gate = (await reqJson<{ ready: boolean; holdReasons: string[] }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data;
          assertCheck(assertions, 'late_absent_holds_publication', !gate.ready, JSON.stringify(gate.holdReasons));
          observedState = { holdReasons: gate.holdReasons };
        }
      );

    case 16:
      return wrap(
        'Corrupt scan payload isolated without blocking valid sheets',
        'STRONG_TIER',
        1616,
        'Corrupt bytes inside batch alongside valid sheet',
        async () => {
          correlationIds.push('corr-s16-corrupt');
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems(), reason: 'Final' }, token);
          const valid = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', { candidateId: 'CAND-S16-OK', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', answers: buildCandidateAnswers(0) })).data;
          const corrupt = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', { candidateId: 'CAND-S16-BAD', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', corrupt: true })).data;
          const bundle = Buffer.from(
            JSON.stringify([
              { candidateId: 'CAND-S16-OK', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', contentBase64: valid.contentBase64 },
              { candidateId: 'CAND-S16-BAD', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', contentBase64: corrupt.contentBase64 },
            ]),
            'utf8'
          );
          const sha = crypto.createHash('sha256').update(bundle).digest('hex');
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', { batchId: 'BATCH-S16', hubId: 'HUB-01', declaredSize: bundle.length, declaredSha256: sha, totalParts: 1, manifest: [] }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S16/parts/0`, 'PUT', { contentBase64: bundle.toString('base64'), sha256: sha }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S16/commit`, 'POST', {}, token);

          await waitUntil(async () => {
            const ov = (await reqJson<{ sheets: unknown[]; reviews: Array<{ issue_type: string }> }>(`${SCORING_URL}/api/scans/overview`, 'GET', undefined, token)).data;
            return ov.sheets.length === 1 && ov.reviews.some((r) => r.issue_type === 'CORRUPT');
          });
          const ov = (await reqJson<{ sheets: unknown[]; reviews: Array<{ issue_type: string }> }>(`${SCORING_URL}/api/scans/overview`, 'GET', undefined, token)).data;
          assertCheck(assertions, 'corrupt_isolated_valid_accepted', ov.sheets.length === 1 && ov.reviews[0].issue_type === 'CORRUPT', JSON.stringify(ov));
          observedState = { acceptedSheets: ov.sheets.length, corruptQuarantined: ov.reviews.length };
        }
      );

    case 17:
      return wrap(
        'Old (v1) and new (v2) event versions coexist & stale aggregate version rejected',
        'STRONG_TIER',
        1717,
        'Direct publish of ApplicationEligible v1 then stale v1 after v2',
        async () => {
          correlationIds.push('corr-s17-ver');
          // Publish v2 event first
          await reqJson(`${INFRA_URL}/broker/publish`, 'POST', {
            routingKey: 'admissions.application.eligible',
            envelope: {
              eventId: 'evt-s17-v2',
              eventType: 'ApplicationEligible',
              schemaVersion: 2,
              occurredAt: new Date().toISOString(),
              producer: 'test',
              aggregateId: 'CAND-S17-1',
              aggregateVersion: 3,
              correlationId: 'corr-s17-ver',
              causationId: 'evt-s17-v2',
              payload: {
                candidateId: 'CAND-S17-1',
                examId: DEFAULT_EXAM_ID,
                fullName: 'V2 Candidate',
                dateOfBirth: '1999-01-01',
                districtPreferences: [DISTRICTS[0], DISTRICTS[1], DISTRICTS[2]],
                needsGroundFloor: false,
                needsScribe: false,
                photoVersion: 2,
                photoObjectKey: 'photos/CAND-S17-1/v2.bin',
                submittedAt: '2026-11-01T09:00:00Z',
                eligibilitySource: 'PAYMENT',
                categoryCode: 'OBC',
              },
            },
          });
          await waitUntil(async () => (await reqJson<{ eligibleCount: number }>(`${ALLOCATION_URL}/api/allocation/overview`, 'GET', undefined, token)).data.eligibleCount === 1);

          // Now publish stale v1 event with lower aggregateVersion=1
          await reqJson(`${INFRA_URL}/broker/publish`, 'POST', {
            routingKey: 'admissions.application.eligible',
            envelope: {
              eventId: 'evt-s17-v1-stale',
              eventType: 'ApplicationEligible',
              schemaVersion: 1,
              occurredAt: new Date().toISOString(),
              producer: 'test',
              aggregateId: 'CAND-S17-1',
              aggregateVersion: 1,
              correlationId: 'corr-s17-ver',
              causationId: 'evt-s17-v1-stale',
              payload: {
                candidateId: 'CAND-S17-1',
                examId: DEFAULT_EXAM_ID,
                fullName: 'Stale V1',
                dateOfBirth: '1999-01-01',
                districtPreferences: [DISTRICTS[2], DISTRICTS[1], DISTRICTS[0]],
                needsGroundFloor: false,
                needsScribe: false,
                photoVersion: 1,
                photoObjectKey: 'photos/CAND-S17-1/v1.bin',
                submittedAt: '2026-11-01T09:00:00Z',
                eligibilitySource: 'PAYMENT',
              },
            },
          });
          await new Promise((r) => setTimeout(r, 400));
          const trace = (await reqJson<{ counters: Record<string, number> }>(`${ALLOCATION_URL}/api/trace/corr-s17-ver`, 'GET', undefined, token)).data;
          assertCheck(assertions, 'stale_event_suppressed', (trace.counters['inbox.stale_suppressed'] || 0) >= 1, JSON.stringify(trace.counters));
          observedState = { counters: trace.counters };
        }
      );

    case 18:
      return wrap(
        'Deleted merit projection rebuilt from durable history with identical digest',
        'STRONG_TIER',
        1818,
        'Wipe results_projection_db and replay from publication history',
        async () => {
          correlationIds.push('corr-s18-replay');
          await reqJson(`${SCORING_URL}/api/scoring/roster`, 'POST', { candidates: [{ candidateId: 'CAND-S18-1', fullName: 'Aarav S18', dateOfBirth: '1999-01-01' }] }, token);
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems(), reason: 'Final' }, token);
          const g = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', { candidateId: 'CAND-S18-1', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', answers: buildCandidateAnswers(0) })).data;
          const bundle = Buffer.from(JSON.stringify([{ candidateId: 'CAND-S18-1', shiftId: 'SHIFT-1', paperId: 'PAPER-S1', contentBase64: g.contentBase64 }]), 'utf8');
          const sha = crypto.createHash('sha256').update(bundle).digest('hex');
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', { batchId: 'BATCH-S18', hubId: 'HUB-01', declaredSize: bundle.length, declaredSha256: sha, totalParts: 1, manifest: [] }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S18/parts/0`, 'PUT', { contentBase64: bundle.toString('base64'), sha256: sha }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S18/commit`, 'POST', {}, token);
          await waitUntil(async () => (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready);
          await reqJson(`${SCORING_URL}/api/publication/release`, 'POST', { reason: 'Initial pub' }, token);
          await waitUntil(async () => (await reqJson<{ currentRevisionNumber?: number }>(`${RESULTS_URL}/api/results/status`)).data.currentRevisionNumber === 1);

          const before = (await reqJson<{ meritDigest: string }>(`${RESULTS_URL}/api/results/status`)).data;
          await reqJson(`${RESULTS_URL}/internal/test/wipe-projection`, 'POST');
          const duringWipe = (await reqJson<{ published: boolean }>(`${RESULTS_URL}/api/results/status`)).data;
          assertCheck(assertions, 'projection_wiped', duringWipe.published === false, JSON.stringify(duringWipe));

          const replayed = (await reqJson<{ latestMeritDigest: string }>(`${RESULTS_URL}/api/results/replay`, 'POST', {}, token)).data;
          assertCheck(assertions, 'rebuilt_digest_identical', replayed.latestMeritDigest === before.meritDigest, `before=${before.meritDigest}, rebuilt=${replayed.latestMeritDigest}`);
          observedState = { digestBefore: before.meritDigest, digestAfter: replayed.latestMeritDigest };
        }
      );

    case 19:
      return wrap(
        'Controlled-clock pre-release gate blocks drafts, holds old correction, and blocks incomplete keys at release time',
        'REQUIRED',
        1919,
        'Future scheduledReleaseAt before/after clock advance + missing final key at scheduled time',
        async () => {
          correlationIds.push('corr-s19-prerelease');
          if (cluster.isComposeMode) {
            throw new Error('Scenario 19 requires controlled clock (run in local mode without COMPOSE_MODE=true)');
          }

          // Start controlled clock at 19 Dec 2026 10:00 IST
          await reqJson(`${INFRA_URL}/internal/clock/set`, 'POST', { fixedIso: '2026-12-19T10:00:00+05:30' });

          const cands = [
            { id: 'CAND-S19-1', shift: 'SHIFT-1', paper: 'PAPER-S1', dob: '1999-01-01', ans: buildCandidateAnswers(0, [5]) },
            { id: 'CAND-S19-2', shift: 'SHIFT-2', paper: 'PAPER-S2', dob: '1999-02-01', ans: buildCandidateAnswers(1, [2]) },
          ];
          cands[0].ans[4] = 'B'; // Q5 marked B

          await reqJson(`${SCORING_URL}/api/scoring/roster`, 'POST', { candidates: cands.map((c) => ({ candidateId: c.id, fullName: c.id, dateOfBirth: c.dob })) }, token);
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems(), reason: 'Final S1' }, token);
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S2', stage: 'FINAL', items: buildKeyItems(), reason: 'Final S2' }, token);

          const bundleItems = [];
          for (const c of cands) {
            const g = (await reqJson<{ contentBase64: string }>(`${SIMULATORS_URL}/internal/scans/generate-sheet`, 'POST', { candidateId: c.id, shiftId: c.shift, paperId: c.paper, answers: c.ans })).data;
            bundleItems.push({ candidateId: c.id, shiftId: c.shift, paperId: c.paper, contentBase64: g.contentBase64 });
          }
          const bundle = Buffer.from(JSON.stringify(bundleItems), 'utf8');
          const sha = crypto.createHash('sha256').update(bundle).digest('hex');
          await reqJson(`${SCORING_URL}/api/scans/batches`, 'POST', { batchId: 'BATCH-S19', hubId: 'HUB-01', declaredSize: bundle.length, declaredSha256: sha, totalParts: 1, manifest: [] }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S19/parts/0`, 'PUT', { contentBase64: bundle.toString('base64'), sha256: sha }, token);
          await reqJson(`${SCORING_URL}/api/scans/batches/BATCH-S19/commit`, 'POST', {}, token);

          await waitUntil(async () => {
            const g = (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data;
            return g.ready;
          });

          // 1. Stage complete Revision 1 scheduled in the future (20 Dec 2026 17:00 IST)
          const rev1Schedule = '2026-12-20T17:00:00+05:30';
          const staged1 = (await reqJson<{ revisionNumber: number; meritDigest: string }>(
            `${SCORING_URL}/api/publication/stage`,
            'POST',
            { reason: 'Scheduled Revision 1', scheduledReleaseAt: rev1Schedule },
            token
          )).data;

          // Wait for schedule projection update
          await waitUntil(async () => {
            const st = (await reqJson<{ scheduledReleaseAt: string | null }>(`${RESULTS_URL}/api/results/status`)).data;
            return st.scheduledReleaseAt === rev1Schedule;
          });

          // 2. Before scheduled time: candidate, department, status & repeated cache checks must NOT expose draft
          const earlyRelease = await reqJson<{ error?: { code: string } }>(`${SCORING_URL}/api/publication/release`, 'POST', { reason: 'Premature release' }, token);
          assertCheck(assertions, 'release_blocked_before_time', earlyRelease.status === 409, `status=${earlyRelease.status}`);

          const candToken1 = sysToken('CANDIDATE', { candidateId: 'CAND-S19-1' });
          const deptToken = sysToken('DEPARTMENT', { departmentId: 'DEPT-REV' });
          const candBefore1 = await reqJson(`${RESULTS_URL}/api/results/candidate/CAND-S19-1`, 'GET', undefined, candToken1);
          const candBefore2 = await reqJson(`${RESULTS_URL}/api/results/candidate/CAND-S19-1`, 'GET', undefined, candToken1);
          const deptBefore = (await reqJson<{ updates: unknown[] }>(`${SCORING_URL}/api/departments/DEPT-REV/updates?cursor=0`, 'GET', undefined, deptToken)).data;
          const statusBefore = (await reqJson<{ published: boolean; scheduledReleaseAt: string | null }>(`${RESULTS_URL}/api/results/status`)).data;

          assertCheck(assertions, 'candidate_blocked_before_release', candBefore1.status === 404 && candBefore2.status === 404, `s1=${candBefore1.status}, s2=${candBefore2.status}`);
          assertCheck(assertions, 'department_empty_before_release', deptBefore.updates.length === 0, `updates=${deptBefore.updates.length}`);
          assertCheck(assertions, 'status_unpublished_with_schedule', statusBefore.published === false && statusBefore.scheduledReleaseAt === rev1Schedule, JSON.stringify(statusBefore));

          // 3. Advance clock past scheduled time -> release exact complete Revision 1
          await reqJson(`${INFRA_URL}/internal/clock/set`, 'POST', { fixedIso: '2026-12-20T17:05:00+05:30' });
          const rel1 = await reqJson<{ revisionNumber: number; meritDigest: string }>(`${SCORING_URL}/api/publication/release`, 'POST', { reason: 'Scheduled Revision 1 released' }, token);
          assertCheck(assertions, 'released_exact_staged_revision', rel1.status === 201 && rel1.data.meritDigest === staged1.meritDigest, JSON.stringify(rel1.data));

          await waitUntil(async () => (await reqJson<{ currentRevisionNumber?: number }>(`${RESULTS_URL}/api/results/status`)).data.currentRevisionNumber === 1);
          const candAtRelease = await reqJson<{ revisionNumber: number; rawMarks: number }>(`${RESULTS_URL}/api/results/candidate/CAND-S19-1`, 'GET', undefined, candToken1);
          const deptAtRelease = (await reqJson<{ updates: Array<{ revisionNumber: number }> }>(`${SCORING_URL}/api/departments/DEPT-REV/updates?cursor=0`, 'GET', undefined, deptToken)).data;
          assertCheck(assertions, 'candidate_and_dept_see_rev1', candAtRelease.ok && candAtRelease.data.revisionNumber === 1 && deptAtRelease.updates.length === 1, JSON.stringify({ cand: candAtRelease.data, deptCount: deptAtRelease.updates.length }));

          // 4. Stage Revision 2 correction for future (21 Dec 2026 17:00 IST) -> Rev 1 must stay visible until Rev 2 release
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems({ 5: { correctChoices: ['B'] } }), reason: 'Q5->B' }, token);
          await waitUntil(async () => (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready);

          const rev2Schedule = '2026-12-21T17:00:00+05:30';
          await reqJson(`${SCORING_URL}/api/publication/stage`, 'POST', { reason: 'Scheduled Revision 2', scheduledReleaseAt: rev2Schedule }, token);

          // Warm cache and re-check while Rev 2 is staged in future
          const candDuringRev2Hold = await reqJson<{ revisionNumber: number }>(`${RESULTS_URL}/api/results/candidate/CAND-S19-1`, 'GET', undefined, candToken1);
          const deptDuringRev2Hold = (await reqJson<{ updates: Array<{ revisionNumber: number }> }>(`${SCORING_URL}/api/departments/DEPT-REV/updates?cursor=0`, 'GET', undefined, deptToken)).data;
          assertCheck(assertions, 'old_rev1_remains_visible_during_rev2_hold', candDuringRev2Hold.data.revisionNumber === 1 && deptDuringRev2Hold.updates.every((u) => u.revisionNumber === 1), `rev=${candDuringRev2Hold.data.revisionNumber}`);

          // 5. Missing FINAL key at or after scheduled time still blocks publication!
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'PROVISIONAL', items: buildKeyItems({ 5: { correctChoices: ['B'] } }), reason: 'Unfinalised key' }, token);
          await reqJson(`${INFRA_URL}/internal/clock/set`, 'POST', { fixedIso: '2026-12-21T17:10:00+05:30' });

          const blockedAtTime = await reqJson<{ error?: { details?: { holdReasons?: string[] } } }>(`${SCORING_URL}/api/publication/release`, 'POST', { reason: 'Attempt with provisional key at release time' }, token);
          assertCheck(assertions, 'scheduled_time_still_blocks_without_final_key', blockedAtTime.status === 409, `status=${blockedAtTime.status}`);

          const candStillRev1 = await reqJson<{ revisionNumber: number }>(`${RESULTS_URL}/api/results/candidate/CAND-S19-1`, 'GET', undefined, candToken1);
          assertCheck(assertions, 'old_rev1_preserved_after_blocked_attempt', candStillRev1.data.revisionNumber === 1, `rev=${candStillRev1.data.revisionNumber}`);

          // Finalise key, wait for rescore, release Rev 2 cleanly
          await reqJson(`${SCORING_URL}/api/keys`, 'POST', { paperId: 'PAPER-S1', stage: 'FINAL', items: buildKeyItems({ 5: { correctChoices: ['B'] } }), reason: 'Final key v4' }, token);
          await waitUntil(async () => (await reqJson<{ ready: boolean }>(`${SCORING_URL}/api/publication/gate`, 'GET', undefined, token)).data.ready);
          const rel2 = await reqJson<{ revisionNumber: number }>(`${SCORING_URL}/api/publication/release`, 'POST', { reason: 'Revision 2 final release' }, token);
          assertCheck(assertions, 'rev2_released_once_complete', rel2.status === 201 && rel2.data.revisionNumber === 2, JSON.stringify(rel2.data));

          await waitUntil(async () => (await reqJson<{ currentRevisionNumber?: number }>(`${RESULTS_URL}/api/results/status`)).data.currentRevisionNumber === 2);
          const candFinal = await reqJson<{ revisionNumber: number; rawMarks: number }>(`${RESULTS_URL}/api/results/candidate/CAND-S19-1`, 'GET', undefined, candToken1);
          assertCheck(assertions, 'cand_sees_rev2_after_release', candFinal.data.revisionNumber === 2 && candFinal.data.rawMarks > candAtRelease.data.rawMarks, JSON.stringify(candFinal.data));

          observedState = { rev1Marks: candAtRelease.data.rawMarks, rev2Marks: candFinal.data.rawMarks, blockedHoldReasons: blockedAtTime.data.error?.details?.holdReasons };
        }
      );

    default:
      throw new Error(`Unknown scenario ID ${id}`);
  }
}

export async function runScenariosCli(ids: number[]): Promise<ScenarioReport[]> {
  const dataDir = path.join(rootDir, '.local-data/scenario-run');
  fs.rmSync(dataDir, { recursive: true, force: true });
  const cluster = new ClusterManager(rootDir, { LOCAL_DATA_DIR: dataDir });

  try {
    process.stdout.write(`Starting isolated ParikshaHub test cluster...\n`);
    await cluster.startCoreCluster({ includeWeb: false, quiet: true, dataDir });

    const reports: ScenarioReport[] = [];
    for (const id of ids) {
      process.stdout.write(`Running Scenario ${id}... `);
      const rep = await runScenario(id, cluster);
      reports.push(rep);
      process.stdout.write(`${rep.verdict} (${rep.durationMs}ms) — ${rep.title}\n`);
      if (rep.verdict === 'FAIL') {
        process.stdout.write(`  Details: ${JSON.stringify(rep.observedState)}\n`);
      }
    }
    return reports;
  } finally {
    await cluster.stopAll();
  }
}

const isMain = process.argv[1]?.endsWith('scenario-runner.ts');
if (isMain) {
  const args = process.argv.slice(2);
  const allIds = Array.from({ length: 19 }, (_, i) => i + 1);
  const requiredIds = [1, 2, 4, 7, 10, 11, 12, 19];
  let selected: number[] = requiredIds;

  if (args.includes('--all')) {
    selected = allIds;
  } else {
    const nums = args.map((a) => Number(a)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 19);
    if (nums.length > 0) selected = nums;
  }

  runScenariosCli(selected)
    .then((reports) => {
      const failed = reports.filter((r) => r.verdict === 'FAIL');
      process.stdout.write(`\nSummary: ${reports.length - failed.length}/${reports.length} scenarios PASSED.\n`);
      if (failed.length > 0) process.exit(1);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
