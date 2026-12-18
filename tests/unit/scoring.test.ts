import { describe, expect, it } from 'vitest';
import { QUESTIONS_PER_PAPER } from '@pariksha/contracts';
import {
  computeNormalisedMerit,
  scoreSheetDeterministic,
  type KeyQuestionItem,
} from '../../services/scans-scoring/src/scoring-math.js';

function makeKey(overrides: Record<number, Partial<KeyQuestionItem>> = {}): KeyQuestionItem[] {
  return Array.from({ length: QUESTIONS_PER_PAPER }, (_, i) => ({
    questionNumber: i + 1,
    correctChoices: ['A'],
    dropped: false,
    ...(overrides[i + 1] || {}),
  }));
}

describe('scoreSheetDeterministic & computeNormalisedMerit', () => {
  it('scores +4 correct, -1 wrong, 0 blank, +4 dropped without wrongCount, and -1 double-marked MULTI', () => {
    const key = makeKey({
      2: { correctChoices: ['A', 'C'] }, // multiple correct choices in key
      3: { dropped: true },
    });
    const answers: Array<string | null> = Array(QUESTIONS_PER_PAPER).fill('A');
    answers[1] = 'C'; // Q2: valid multiple-key choice -> +4
    answers[2] = 'D'; // Q3: dropped -> +4 regardless, NOT wrong
    answers[3] = null; // Q4: blank -> 0
    answers[4] = 'MULTI'; // Q5: double-marked sheet -> -1, wrongCount + 1
    answers[5] = 'B'; // Q6: wrong -> -1, wrongCount + 1

    const res = scoreSheetDeterministic(answers, key);
    // 145 * 4 + 4 (Q2) + 4 (Q3) + 0 (Q4) - 1 (Q5) - 1 (Q6) = 147*4 - 2 = 586 units
    expect(res.rawUnits).toBe(147 * 4 - 2);
    expect(res.rawMarks).toBe((147 * 4 - 2) / 4);
    expect(res.wrongCount).toBe(2);
    expect(res.outcomes[2].outcome).toBe('DROPPED');
    expect(res.outcomes[4].outcome).toBe('DOUBLE_MARKED_INVALID');
  });

  it('normalises across shifts with population stdDev, handles zero variance, and applies deterministic tie-break', () => {
    const merit = computeNormalisedMerit([
      {
        candidateId: 'C1',
        fullName: 'C1',
        dateOfBirth: '2000-05-01',
        shiftId: 'SHIFT-1',
        paperId: 'PAPER-S1',
        rawUnits: 400, // 100.00
        wrongCount: 4,
        outcomes: [],
      },
      {
        candidateId: 'C2',
        fullName: 'C2',
        dateOfBirth: '1998-05-01',
        shiftId: 'SHIFT-1',
        paperId: 'PAPER-S1',
        rawUnits: 400, // 100.00
        wrongCount: 4,
        outcomes: [],
      },
      {
        candidateId: 'C3',
        fullName: 'C3',
        dateOfBirth: '2001-01-01',
        shiftId: 'SHIFT-2',
        paperId: 'PAPER-S2',
        rawUnits: 320, // 80.00
        wrongCount: 2,
        outcomes: [],
      },
      {
        candidateId: 'C4',
        fullName: 'C4',
        dateOfBirth: '2001-02-01',
        shiftId: 'SHIFT-2',
        paperId: 'PAPER-S2',
        rawUnits: 480, // 120.00
        wrongCount: 1,
        outcomes: [],
      },
    ]);

    // SHIFT-1 has zero variance -> fallback to overallMean (100.00)
    expect(merit.statsByShift['SHIFT-1'].stdDev).toBe(0);
    expect(merit.overallMean).toBe(100);
    // C2 has earlier DOB than C1 with identical normalised marks and wrongCount -> ranks ahead of C1
    const c1 = merit.ranked.find((r) => r.candidateId === 'C1')!;
    const c2 = merit.ranked.find((r) => r.candidateId === 'C2')!;
    expect(c1.normalisedMarks).toBe(100);
    expect(c2.rank).toBeLessThan(c1.rank);
  });
});
