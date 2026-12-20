import { z } from 'zod';

export const EventEnvelopeSchema = z.object({
  eventId: z.string().min(1),
  eventType: z.string().min(1),
  schemaVersion: z.number().int().min(1),
  occurredAt: z.string().min(1),
  producer: z.string().min(1),
  aggregateId: z.string().min(1),
  aggregateVersion: z.number().int().min(1),
  correlationId: z.string().min(1),
  causationId: z.string().min(1),
  payload: z.record(z.unknown()),
});

export type EventEnvelope<T extends Record<string, unknown> = Record<string, unknown>> = {
  eventId: string;
  eventType: string;
  schemaVersion: number;
  occurredAt: string;
  producer: string;
  aggregateId: string;
  aggregateVersion: number;
  correlationId: string;
  causationId: string;
  payload: T;
};

export const ApplicationEligiblePayloadV1 = z.object({
  candidateId: z.string(),
  examId: z.string(),
  fullName: z.string(),
  dateOfBirth: z.string(),
  districtPreferences: z.tuple([z.string(), z.string(), z.string()]),
  needsGroundFloor: z.boolean(),
  needsScribe: z.boolean(),
  photoVersion: z.number().int(),
  photoObjectKey: z.string(),
  submittedAt: z.string(),
  eligibilitySource: z.enum(['PAYMENT', 'WAIVER']),
});

export const ApplicationEligiblePayloadV2 = ApplicationEligiblePayloadV1.extend({
  categoryCode: z.string().default('GEN'),
});

export const PhotoUpdatedPayloadV1 = z.object({
  candidateId: z.string(),
  examId: z.string(),
  photoVersion: z.number().int(),
  photoObjectKey: z.string(),
  photoSha256: z.string(),
  updatedAt: z.string(),
});

export const SeatAssignedPayloadV1 = z.object({
  candidateId: z.string(),
  examId: z.string(),
  runId: z.string(),
  assignmentVersion: z.number().int(),
  centreId: z.string(),
  centreName: z.string(),
  district: z.string(),
  shiftId: z.string(),
  seatId: z.string(),
  seatLabel: z.string(),
  floor: z.number().int(),
  scribeAllocated: z.boolean(),
  urgent: z.boolean().default(false),
  reason: z.string().optional(),
});

export const CardGenerationJobPayloadV1 = z.object({
  jobId: z.string(),
  candidateId: z.string(),
  examId: z.string(),
  fullName: z.string(),
  assignmentVersion: z.number().int(),
  photoVersion: z.number().int(),
  photoObjectKey: z.string(),
  issuanceVersion: z.number().int(),
  centreId: z.string(),
  centreName: z.string(),
  district: z.string(),
  shiftId: z.string(),
  seatLabel: z.string(),
  floor: z.number().int(),
  scribeAllocated: z.boolean(),
  qrToken: z.string(),
  urgent: z.boolean(),
});

export const SheetAcceptedPayloadV1 = z.object({
  logicalSheetId: z.string(),
  batchId: z.string(),
  hubId: z.string(),
  candidateId: z.string(),
  shiftId: z.string(),
  paperId: z.string(),
  imageObjectKey: z.string(),
  imageSha256: z.string(),
  extractionVersion: z.number().int(),
  answers: z.array(z.string().nullable()), // length 150, e.g. 'A'|'B'|'C'|'D'|'MULTI'|null
  acceptedAt: z.string(),
});

export const ScoringJobPayloadV1 = z.object({
  jobId: z.string(),
  logicalSheetId: z.string(),
  candidateId: z.string(),
  shiftId: z.string(),
  paperId: z.string(),
  keyVersion: z.number().int(),
  extractionVersion: z.number().int(),
  scoringAlgorithmVersion: z.number().int(),
  revisionDraftId: z.string().optional(),
});

export const RevisionPublishedPayloadV1 = z.object({
  revisionNumber: z.number().int(),
  revisionId: z.string(),
  examId: z.string(),
  publishedAt: z.string(),
  reason: z.string(),
  keyVersionsByShift: z.record(z.number().int()),
  statisticsByShift: z.record(
    z.object({
      shiftId: z.string(),
      count: z.number().int(),
      mean: z.number(),
      stdDev: z.number(),
    })
  ),
  overallMean: z.number(),
  overallStdDev: z.number(),
  isDemoSeed: z.boolean().optional(),
  results: z.array(
    z.object({
      candidateId: z.string(),
      fullName: z.string(),
      shiftId: z.string(),
      paperId: z.string(),
      rawUnits: z.number().int(),
      rawMarks: z.number(),
      wrongCount: z.number().int(),
      normalisedMarks: z.number(),
      rank: z.number().int(),
      priorRawUnits: z.number().int().nullable(),
      priorNormalisedMarks: z.number().nullable(),
      explanation: z.string(),
      affectedQuestions: z.array(z.number().int()),
      selectedPostId: z.string().nullable(),
      selectedDepartmentId: z.string().nullable(),
      selectionToken: z.string().nullable(),
    })
  ),
});

export function parseApplicationEligibleEvent(payload: Record<string, unknown>) {
  // Backward & forward compatible consumer: supports v1 and v2 payloads (Scenario 17)
  const v2 = ApplicationEligiblePayloadV2.safeParse(payload);
  if (v2.success) return v2.data;
  return ApplicationEligiblePayloadV1.parse(payload);
}
