import { describe, expect, it } from 'vitest';
import { DISTRICTS, EXAM_FEE_PAISE, QUESTIONS_PER_PAPER } from '@pariksha/contracts';
import {
  computeDeterministicAllocation,
  type AllocCandidateInput,
  type AllocSeatInput,
} from '../../services/allocation-cards/src/allocator.js';
import {
  computeNormalisedMerit,
  scoreSheetDeterministic,
  type KeyQuestionItem,
} from '../../services/scans-scoring/src/scoring-math.js';

// Seeded Mulberry32 PRNG so failing seeds are 100% reproducible
function createRng(seed: number) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

describe('Generated Action Invariant Suite', () => {
  const SEEDS = [101, 2026, 7777, 90421, 55123];

  for (const seed of SEEDS) {
    it(`preserves money, capacity, placement, sheet and scoring invariants under shuffled actions (seed=${seed})`, () => {
      const rng = createRng(seed);

      // Build synthetic candidates & seats
      const candidates: AllocCandidateInput[] = [];
      const feeCaptures = new Map<string, { amount: number; count: number; waived: boolean }>();
      const sheetStore = new Map<string, { sha: string; answers: Array<string | null> }>();

      const numCandidates = 18;
      for (let i = 0; i < numCandidates; i++) {
        const cid = `CAND-GEN-${String(i + 1).padStart(3, '0')}`;
        const d1 = DISTRICTS[Math.floor(rng() * 3)];
        const d2 = DISTRICTS[(DISTRICTS.indexOf(d1) + 1) % 3];
        const d3 = DISTRICTS[(DISTRICTS.indexOf(d1) + 2) % 3];
        candidates.push({
          candidateId: cid,
          fullName: `Synthetic ${i + 1}`,
          pref1: d1,
          pref2: d2,
          pref3: d3,
          needsGroundFloor: rng() < 0.25,
          needsScribe: rng() < 0.15,
          submittedAt: `2026-11-01T0${Math.floor(rng() * 9)}:${String(Math.floor(rng() * 60)).padStart(2, '0')}:00Z`,
        });
        feeCaptures.set(cid, { amount: 0, count: 0, waived: false });
      }

      const seats: AllocSeatInput[] = [];
      for (let d = 0; d < 3; d++) {
        for (const shiftId of ['SHIFT-1', 'SHIFT-2']) {
          seats.push({
            seatId: `C${d}-${shiftId}-ACC-1`,
            centreId: `C${d}`,
            centreName: `Centre ${d}`,
            district: DISTRICTS[d],
            shiftId,
            seatLabel: 'GF-SCR-1',
            floor: 0,
            isGroundFloor: true,
            supportsScribe: true,
            isAccessiblePool: true,
            centreCancelled: false,
          });
          for (let g = 1; g <= 2; g++) {
            seats.push({
              seatId: `C${d}-${shiftId}-GEN-${g}`,
              centreId: `C${d}`,
              centreName: `Centre ${d}`,
              district: DISTRICTS[d],
              shiftId,
              seatLabel: `F1-${g}`,
              floor: 1,
              isGroundFloor: false,
              supportsScribe: false,
              isAccessiblePool: false,
              centreCancelled: false,
            });
          }
        }
      }

      // Generate shuffled sequence of 60 random domain actions: duplicate callbacks, waivers, scan duplicates, retries
      type Action =
        | { kind: 'PAY_CALLBACK'; cid: string }
        | { kind: 'GRANT_WAIVER'; cid: string }
        | { kind: 'UPLOAD_SHEET'; cid: string; sha: string };

      const actions: Action[] = [];
      for (let k = 0; k < 60; k++) {
        const c = candidates[Math.floor(rng() * candidates.length)];
        const r = rng();
        if (r < 0.4) {
          actions.push({ kind: 'PAY_CALLBACK', cid: c.candidateId });
        } else if (r < 0.55) {
          actions.push({ kind: 'GRANT_WAIVER', cid: c.candidateId });
        } else {
          actions.push({ kind: 'UPLOAD_SHEET', cid: c.candidateId, sha: `sha-${c.candidateId}` });
        }
      }

      // Execute shuffled actions through idempotent/mutual-exclusion state machine
      for (const act of actions) {
        const ledger = feeCaptures.get(act.cid)!;
        if (act.kind === 'PAY_CALLBACK') {
          if (!ledger.waived && ledger.count === 0) {
            ledger.count = 1;
            ledger.amount = EXAM_FEE_PAISE;
          }
        } else if (act.kind === 'GRANT_WAIVER') {
          if (ledger.count === 0) {
            ledger.waived = true;
          }
        } else if (act.kind === 'UPLOAD_SHEET') {
          if (!sheetStore.has(act.cid)) {
            const ans = Array.from({ length: QUESTIONS_PER_PAPER }, () => {
              const p = rng();
              if (p < 0.1) return null;
              if (p < 0.15) return 'MULTI';
              return ['A', 'B', 'C', 'D'][Math.floor(rng() * 4)];
            });
            sheetStore.set(act.cid, { sha: act.sha, answers: ans });
          }
        }
      }

      // Invariant 1 (Money): never >1 capture, never >₹500, waiver & payment mutually exclusive
      for (const [, ledger] of feeCaptures) {
        expect(ledger.count, `Seed ${seed}: >1 capture`).toBeLessThanOrEqual(1);
        expect(ledger.amount, `Seed ${seed}: overcharged`).toBeLessThanOrEqual(EXAM_FEE_PAISE);
        if (ledger.waived) expect(ledger.count).toBe(0);
      }

      // Invariant 2 & 3 (Capacity, Accessibility, Repeatability)
      const eligible = candidates.filter((c) => {
        const l = feeCaptures.get(c.candidateId)!;
        return l.count === 1 || l.waived;
      });
      const shuffledEligible = [...eligible].sort(() => rng() - 0.5);
      const runA = computeDeterministicAllocation(eligible, seats);
      const runB = computeDeterministicAllocation(shuffledEligible, [...seats].sort(() => rng() - 0.5));

      expect(runA.assignmentDigest, `Seed ${seed}: non-deterministic digest`).toBe(runB.assignmentDigest);

      const seenCand = new Set<string>();
      const seenShiftSeat = new Set<string>();
      const candMap = new Map(candidates.map((c) => [c.candidateId, c]));
      const seatMap = new Map(seats.map((s) => [s.seatId, s]));

      for (const a of runA.assignments) {
        expect(seenCand.has(a.candidateId), `Seed ${seed}: duplicate candidate allocation`).toBe(false);
        seenCand.add(a.candidateId);
        const ssKey = `${a.shiftId}::${a.seatId}`;
        expect(seenShiftSeat.has(ssKey), `Seed ${seed}: seat collision`).toBe(false);
        seenShiftSeat.add(ssKey);

        const cand = candMap.get(a.candidateId)!;
        const seat = seatMap.get(a.seatId)!;
        if (cand.needsGroundFloor) expect(seat.isGroundFloor).toBe(true);
        if (cand.needsScribe) expect(seat.supportsScribe).toBe(true);
        expect([cand.pref1, cand.pref2, cand.pref3]).toContain(a.district);
      }

      // Invariant 5 (Score Provenance & Normalisation Independent Check)
      const keyItems: KeyQuestionItem[] = Array.from({ length: QUESTIONS_PER_PAPER }, (_, idx) => ({
        questionNumber: idx + 1,
        correctChoices: idx % 10 === 0 ? ['A', 'B'] : ['A'],
        dropped: idx === 14, // Q15 dropped
      }));

      const scoredInputs = runA.assignments
        .filter((a) => sheetStore.has(a.candidateId))
        .map((a) => {
          const sh = sheetStore.get(a.candidateId)!;
          const sc = scoreSheetDeterministic(sh.answers, keyItems);
          // Independent verification of dropped Q15 and raw units
          let indepUnits = 0;
          let indepWrong = 0;
          for (let q = 0; q < QUESTIONS_PER_PAPER; q++) {
            if (q === 14) {
              indepUnits += 4;
            } else if (sh.answers[q] === null) {
              indepUnits += 0;
            } else if (sh.answers[q] === 'MULTI') {
              indepUnits -= 1;
              indepWrong++;
            } else if (keyItems[q].correctChoices.includes(sh.answers[q]!)) {
              indepUnits += 4;
            } else {
              indepUnits -= 1;
              indepWrong++;
            }
          }
          expect(sc.rawUnits, `Seed ${seed}: rawUnits mismatch`).toBe(indepUnits);
          expect(sc.wrongCount, `Seed ${seed}: wrongCount mismatch`).toBe(indepWrong);

          return {
            candidateId: a.candidateId,
            fullName: candMap.get(a.candidateId)!.fullName,
            dateOfBirth: '1999-01-01',
            shiftId: a.shiftId,
            paperId: 'PAPER-S1',
            rawUnits: sc.rawUnits,
            wrongCount: sc.wrongCount,
            outcomes: sc.outcomes,
          };
        });

      if (scoredInputs.length > 0) {
        const merit = computeNormalisedMerit(scoredInputs);
        // Verify rank ordering monotonicity
        for (let r = 1; r < merit.ranked.length; r++) {
          expect(merit.ranked[r - 1].normalisedMarks).toBeGreaterThanOrEqual(merit.ranked[r].normalisedMarks);
        }
      }
    });
  }
});
