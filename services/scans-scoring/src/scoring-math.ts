import crypto from 'node:crypto';
import {
  MARKS_BLANK_UNITS,
  MARKS_CORRECT_UNITS,
  MARKS_DROPPED_UNITS,
  MARKS_WRONG_UNITS,
  QUESTIONS_PER_PAPER,
} from '@pariksha/contracts';

export interface KeyQuestionItem {
  questionNumber: number; // 1..150
  correctChoices: string[]; // e.g. ['A'] or ['A', 'C']
  dropped: boolean;
}

export interface QuestionOutcome {
  questionNumber: number;
  marked: string | null;
  units: number;
  outcome: 'CORRECT' | 'WRONG' | 'BLANK' | 'DROPPED' | 'DOUBLE_MARKED_INVALID';
}

export interface SheetScoreComputation {
  rawUnits: number;
  rawMarks: number;
  wrongCount: number;
  outcomes: QuestionOutcome[];
}

/**
 * Quarter-mark integer scoring over 150 questions.
 * - Dropped question: +4 units (+1.00) for everyone; does not count as wrong.
 * - Blank (null/''): 0 units.
 * - Double-marked ('MULTI'): treated as invalid response (-1 unit, increments wrongCount).
 * - Correct choice in key.correctChoices: +4 units.
 * - Incorrect choice: -1 unit, increments wrongCount.
 */
export function scoreSheetDeterministic(
  answers: Array<string | null>,
  keyItems: KeyQuestionItem[]
): SheetScoreComputation {
  if (answers.length !== QUESTIONS_PER_PAPER) {
    throw new Error(`Expected ${QUESTIONS_PER_PAPER} answers, got ${answers.length}`);
  }
  const keyMap = new Map<number, KeyQuestionItem>(keyItems.map((k) => [k.questionNumber, k]));
  let rawUnits = 0;
  let wrongCount = 0;
  const outcomes: QuestionOutcome[] = [];

  for (let i = 0; i < QUESTIONS_PER_PAPER; i++) {
    const qNum = i + 1;
    const marked = answers[i] ?? null;
    const k = keyMap.get(qNum);
    if (!k) {
      throw new Error(`Missing answer key item for Q${qNum}`);
    }

    if (k.dropped) {
      rawUnits += MARKS_DROPPED_UNITS;
      outcomes.push({ questionNumber: qNum, marked, units: MARKS_DROPPED_UNITS, outcome: 'DROPPED' });
      continue;
    }

    if (marked === null || marked === '') {
      rawUnits += MARKS_BLANK_UNITS;
      outcomes.push({ questionNumber: qNum, marked: null, units: MARKS_BLANK_UNITS, outcome: 'BLANK' });
      continue;
    }

    if (marked === 'MULTI') {
      rawUnits += MARKS_WRONG_UNITS;
      wrongCount += 1;
      outcomes.push({
        questionNumber: qNum,
        marked,
        units: MARKS_WRONG_UNITS,
        outcome: 'DOUBLE_MARKED_INVALID',
      });
      continue;
    }

    if (k.correctChoices.includes(marked)) {
      rawUnits += MARKS_CORRECT_UNITS;
      outcomes.push({ questionNumber: qNum, marked, units: MARKS_CORRECT_UNITS, outcome: 'CORRECT' });
    } else {
      rawUnits += MARKS_WRONG_UNITS;
      wrongCount += 1;
      outcomes.push({ questionNumber: qNum, marked, units: MARKS_WRONG_UNITS, outcome: 'WRONG' });
    }
  }

  return {
    rawUnits,
    rawMarks: rawUnits / 4,
    wrongCount,
    outcomes,
  };
}

export interface ShiftStats {
  shiftId: string;
  count: number;
  mean: number;
  stdDev: number;
}

export interface NormalisedCandidateInput {
  candidateId: string;
  fullName: string;
  dateOfBirth: string;
  shiftId: string;
  paperId: string;
  rawUnits: number;
  wrongCount: number;
  outcomes: QuestionOutcome[];
}

export interface NormalisedCandidateResult {
  candidateId: string;
  fullName: string;
  shiftId: string;
  paperId: string;
  rawUnits: number;
  rawMarks: number;
  wrongCount: number;
  normalisedMarks: number;
  rank: number;
}

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function populationMeanAndStd(values: number[]): { mean: number; stdDev: number } {
  if (values.length === 0) return { mean: 0, stdDev: 0 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return { mean, stdDev: Math.sqrt(variance) };
}

/**
 * Normalises raw marks across all shifts using population mean & population standard deviation.
 * Zero-variance shift fallback: assigns overallMean.
 * Ranking tie-break:
 * 1. Published normalisedMarks DESC
 * 2. Fewer wrongCount ASC
 * 3. Earlier dateOfBirth ASC (YYYY-MM-DD)
 * 4. candidateId ASC (final deterministic tie-breaker)
 */
export function computeNormalisedMerit(inputs: NormalisedCandidateInput[]): {
  statsByShift: Record<string, ShiftStats>;
  overallMean: number;
  overallStdDev: number;
  ranked: NormalisedCandidateResult[];
  meritDigest: string;
} {
  const byShift = new Map<string, number[]>();
  const allRawMarks: number[] = [];

  for (const item of inputs) {
    const rawMarks = item.rawUnits / 4;
    allRawMarks.push(rawMarks);
    const arr = byShift.get(item.shiftId) || [];
    arr.push(rawMarks);
    byShift.set(item.shiftId, arr);
  }

  const overall = populationMeanAndStd(allRawMarks);
  const statsByShift: Record<string, ShiftStats> = {};
  for (const [shiftId, vals] of byShift.entries()) {
    const s = populationMeanAndStd(vals);
    statsByShift[shiftId] = {
      shiftId,
      count: vals.length,
      mean: s.mean,
      stdDev: s.stdDev,
    };
  }

  const computed = inputs.map((item) => {
    const rawMarks = item.rawUnits / 4;
    const s = statsByShift[item.shiftId];
    const norm =
      !s || s.stdDev === 0
        ? overall.mean
        : ((rawMarks - s.mean) / s.stdDev) * overall.stdDev + overall.mean;
    return {
      ...item,
      rawMarks,
      normalisedMarks: round2(norm),
    };
  });

  computed.sort((a, b) => {
    if (b.normalisedMarks !== a.normalisedMarks) return b.normalisedMarks - a.normalisedMarks;
    if (a.wrongCount !== b.wrongCount) return a.wrongCount - b.wrongCount;
    if (a.dateOfBirth !== b.dateOfBirth) return a.dateOfBirth.localeCompare(b.dateOfBirth);
    return a.candidateId.localeCompare(b.candidateId);
  });

  const ranked: NormalisedCandidateResult[] = computed.map((c, idx) => ({
    candidateId: c.candidateId,
    fullName: c.fullName,
    shiftId: c.shiftId,
    paperId: c.paperId,
    rawUnits: c.rawUnits,
    rawMarks: c.rawMarks,
    wrongCount: c.wrongCount,
    normalisedMarks: c.normalisedMarks,
    rank: idx + 1,
  }));

  const meritDigest = crypto
    .createHash('sha256')
    .update(
      JSON.stringify(
        ranked.map((r) => `${r.rank}:${r.candidateId}:${r.rawUnits}:${r.normalisedMarks}`)
      )
    )
    .digest('hex');

  return {
    statsByShift,
    overallMean: overall.mean,
    overallStdDev: overall.stdDev,
    ranked,
    meritDigest,
  };
}
