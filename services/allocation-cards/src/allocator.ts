import crypto from 'node:crypto';

export interface AllocCandidateInput {
  candidateId: string;
  fullName: string;
  pref1: string;
  pref2: string;
  pref3: string;
  needsGroundFloor: boolean;
  needsScribe: boolean;
  submittedAt: string;
}

export interface AllocSeatInput {
  seatId: string;
  centreId: string;
  centreName: string;
  district: string;
  shiftId: string;
  seatLabel: string;
  floor: number;
  isGroundFloor: boolean;
  supportsScribe: boolean;
  isAccessiblePool: boolean;
  centreCancelled: boolean;
}

export interface PlannedAssignment {
  candidateId: string;
  centreId: string;
  centreName: string;
  district: string;
  shiftId: string;
  seatId: string;
  seatLabel: string;
  floor: number;
  scribeAllocated: boolean;
  preferenceRankMatched: number;
}

export interface PlannedException {
  candidateId: string;
  reasonCode: string;
  reasonDetail: string;
  needsGroundFloor: boolean;
  needsScribe: boolean;
  pref1: string;
  pref2: string;
  pref3: string;
}

export interface AllocationPlanResult {
  assignments: PlannedAssignment[];
  exceptions: PlannedException[];
  assignmentDigest: string;
}

/**
 * Deterministic, capacity-safe, accommodation-protecting seat allocator.
 * Rules (documented in docs/solution.md):
 * 1. Only seats from non-cancelled centres are eligible.
 * 2. Pass 1 allocates candidates requiring ground floor or scribe, ordered by (submittedAt, candidateId).
 *    Preference ranks 1 -> 2 -> 3 are tried in order; ties within a district break by (shiftId, centreId, seatId).
 * 3. Pass 2 allocates general candidates, strictly excluding reserved accessible-pool seats
 *    so general candidates can never consume the only seat satisfying an accommodation need.
 * 4. Identical frozen inputs always produce an identical ordered mapping and SHA-256 digest.
 */
export function computeDeterministicAllocation(
  candidates: AllocCandidateInput[],
  seats: AllocSeatInput[],
  alreadyOccupiedSeatKeys: Set<string> = new Set()
): AllocationPlanResult {
  const activeSeats = seats
    .filter((s) => !s.centreCancelled && !alreadyOccupiedSeatKeys.has(`${s.shiftId}::${s.seatId}`))
    .sort((a, b) => {
      if (a.shiftId !== b.shiftId) return a.shiftId.localeCompare(b.shiftId);
      if (a.centreId !== b.centreId) return a.centreId.localeCompare(b.centreId);
      return a.seatId.localeCompare(b.seatId);
    });

  const usedSeatKeys = new Set<string>(alreadyOccupiedSeatKeys);
  const assignments: PlannedAssignment[] = [];
  const exceptions: PlannedException[] = [];

  const sortCands = (list: AllocCandidateInput[]) =>
    [...list].sort((a, b) => {
      if (a.submittedAt !== b.submittedAt) return a.submittedAt.localeCompare(b.submittedAt);
      return a.candidateId.localeCompare(b.candidateId);
    });

  const accommodationCands = sortCands(candidates.filter((c) => c.needsGroundFloor || c.needsScribe));
  const generalCands = sortCands(candidates.filter((c) => !c.needsGroundFloor && !c.needsScribe));

  const tryPlace = (cand: AllocCandidateInput, allowAccessiblePoolOnly: boolean) => {
    const prefs = [cand.pref1, cand.pref2, cand.pref3];
    for (let rankIdx = 0; rankIdx < prefs.length; rankIdx++) {
      const district = prefs[rankIdx];
      const match = activeSeats.find((seat) => {
        const key = `${seat.shiftId}::${seat.seatId}`;
        if (usedSeatKeys.has(key)) return false;
        if (seat.district !== district) return false;
        if (allowAccessiblePoolOnly) {
          if (cand.needsGroundFloor && !seat.isGroundFloor) return false;
          if (cand.needsScribe && !seat.supportsScribe) return false;
          return true;
        } else {
          // General pass: never consume a reserved accessible-pool seat
          return !seat.isAccessiblePool;
        }
      });

      if (match) {
        usedSeatKeys.add(`${match.shiftId}::${match.seatId}`);
        assignments.push({
          candidateId: cand.candidateId,
          centreId: match.centreId,
          centreName: match.centreName,
          district: match.district,
          shiftId: match.shiftId,
          seatId: match.seatId,
          seatLabel: match.seatLabel,
          floor: match.floor,
          scribeAllocated: cand.needsScribe,
          preferenceRankMatched: rankIdx + 1,
        });
        return;
      }
    }

    const reasonCode =
      cand.needsGroundFloor || cand.needsScribe
        ? 'INSUFFICIENT_ACCESSIBLE_CAPACITY'
        : 'INSUFFICIENT_DISTRICT_CAPACITY';
    const reasonDetail =
      cand.needsGroundFloor || cand.needsScribe
        ? `No unallocated seat matching accessibility needs (groundFloor=${cand.needsGroundFloor}, scribe=${cand.needsScribe}) in preferred districts [${prefs.join(', ')}].`
        : `No unallocated general seat available in preferred districts [${prefs.join(', ')}].`;

    exceptions.push({
      candidateId: cand.candidateId,
      reasonCode,
      reasonDetail,
      needsGroundFloor: cand.needsGroundFloor,
      needsScribe: cand.needsScribe,
      pref1: cand.pref1,
      pref2: cand.pref2,
      pref3: cand.pref3,
    });
  };

  for (const cand of accommodationCands) {
    tryPlace(cand, true);
  }
  for (const cand of generalCands) {
    tryPlace(cand, false);
  }

  assignments.sort((a, b) => a.candidateId.localeCompare(b.candidateId));
  exceptions.sort((a, b) => a.candidateId.localeCompare(b.candidateId));

  const digestPayload = JSON.stringify({
    assignments: assignments.map((a) => `${a.candidateId}:${a.shiftId}:${a.centreId}:${a.seatId}`),
    exceptions: exceptions.map((e) => `${e.candidateId}:${e.reasonCode}`),
  });
  const assignmentDigest = crypto.createHash('sha256').update(digestPayload).digest('hex');

  return { assignments, exceptions, assignmentDigest };
}
