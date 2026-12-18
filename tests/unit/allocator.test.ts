import { describe, expect, it } from 'vitest';
import {
  computeDeterministicAllocation,
  type AllocCandidateInput,
  type AllocSeatInput,
} from '../../services/allocation-cards/src/allocator.js';

function makeSeats(): AllocSeatInput[] {
  return [
    {
      seatId: 'C1-S1-ACC-1',
      centreId: 'C1',
      centreName: 'Centre One',
      district: 'Saptagiri Urban',
      shiftId: 'SHIFT-1',
      seatLabel: 'GF-SCR-1',
      floor: 0,
      isGroundFloor: true,
      supportsScribe: true,
      isAccessiblePool: true,
      centreCancelled: false,
    },
    {
      seatId: 'C1-S1-GEN-1',
      centreId: 'C1',
      centreName: 'Centre One',
      district: 'Saptagiri Urban',
      shiftId: 'SHIFT-1',
      seatLabel: 'F1-1',
      floor: 1,
      isGroundFloor: false,
      supportsScribe: false,
      isAccessiblePool: false,
      centreCancelled: false,
    },
  ];
}

describe('computeDeterministicAllocation', () => {
  it('protects accessible seats from general candidates submitted earlier', () => {
    const candidates: AllocCandidateInput[] = [
      {
        candidateId: 'GEN-EARLY',
        fullName: 'General Early',
        pref1: 'Saptagiri Urban',
        pref2: 'Chandragiri',
        pref3: 'Narmadapura',
        needsGroundFloor: false,
        needsScribe: false,
        submittedAt: '2026-11-01T08:00:00Z',
      },
      {
        candidateId: 'ACC-LATER',
        fullName: 'Accessible Later',
        pref1: 'Saptagiri Urban',
        pref2: 'Chandragiri',
        pref3: 'Narmadapura',
        needsGroundFloor: true,
        needsScribe: true,
        submittedAt: '2026-11-01T10:00:00Z',
      },
    ];

    const plan = computeDeterministicAllocation(candidates, makeSeats());
    expect(plan.exceptions).toHaveLength(0);
    expect(plan.assignments).toHaveLength(2);

    const acc = plan.assignments.find((a) => a.candidateId === 'ACC-LATER')!;
    const gen = plan.assignments.find((a) => a.candidateId === 'GEN-EARLY')!;
    expect(acc.seatId).toBe('C1-S1-ACC-1');
    expect(acc.floor).toBe(0);
    expect(acc.scribeAllocated).toBe(true);
    expect(gen.seatId).toBe('C1-S1-GEN-1');
  });

  it('produces identical ordered mapping and digest across replays', () => {
    const candidates: AllocCandidateInput[] = [
      {
        candidateId: 'C-2',
        fullName: 'Two',
        pref1: 'Saptagiri Urban',
        pref2: 'Chandragiri',
        pref3: 'Narmadapura',
        needsGroundFloor: false,
        needsScribe: false,
        submittedAt: '2026-11-01T09:00:00Z',
      },
      {
        candidateId: 'C-1',
        fullName: 'One',
        pref1: 'Saptagiri Urban',
        pref2: 'Chandragiri',
        pref3: 'Narmadapura',
        needsGroundFloor: true,
        needsScribe: false,
        submittedAt: '2026-11-01T09:00:00Z',
      },
    ];

    const seats = makeSeats();
    const run1 = computeDeterministicAllocation(candidates, seats);
    const run2 = computeDeterministicAllocation([...candidates].reverse(), [...seats].reverse());
    expect(run1.assignmentDigest).toBe(run2.assignmentDigest);
    expect(run1.assignments).toEqual(run2.assignments);
  });

  it('records explicit exception when capacity or accessibility is insufficient', () => {
    const candidates: AllocCandidateInput[] = [
      {
        candidateId: 'ACC-1',
        fullName: 'Acc One',
        pref1: 'Saptagiri Urban',
        pref2: 'Chandragiri',
        pref3: 'Narmadapura',
        needsGroundFloor: true,
        needsScribe: true,
        submittedAt: '2026-11-01T08:00:00Z',
      },
      {
        candidateId: 'ACC-2',
        fullName: 'Acc Two',
        pref1: 'Saptagiri Urban',
        pref2: 'Chandragiri',
        pref3: 'Narmadapura',
        needsGroundFloor: true,
        needsScribe: true,
        submittedAt: '2026-11-01T09:00:00Z',
      },
    ];

    const plan = computeDeterministicAllocation(candidates, makeSeats());
    expect(plan.assignments).toHaveLength(1);
    expect(plan.exceptions).toHaveLength(1);
    expect(plan.exceptions[0].candidateId).toBe('ACC-2');
    expect(plan.exceptions[0].reasonCode).toBe('INSUFFICIENT_ACCESSIBLE_CAPACITY');
  });
});
