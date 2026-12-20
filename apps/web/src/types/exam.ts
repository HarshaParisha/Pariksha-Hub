export interface ExamInfo {
  examId: string;
  title: string;
  boardName: string;
  shortDescription: string;
  examModeDescription: string;
  vacanciesApprox: string;
  feeDisplay: string;
  feePaise: number;
  waiverSummary: string;
  eligibilityRules: {
    minimumAgeYears: number;
    maximumAgeYears: number;
    ageReferenceDate: string;
    qualification: string;
    waiverEligibility: string;
  };
  registrationOpensAt: string;
  registrationClosesAt: string;
  feeDeadlineAt: string;
  registrationState: 'OPEN' | 'OPENING_SOON' | 'CLOSED';
  registrationLabel: string;
  registrationOpensIst: string;
  registrationClosesIst: string;
  feeDeadlineIst: string;
  examWindowSummary: string;
  admitCardReleaseNote: string;
  resultReleaseNote: string;
  shifts: Array<{
    shiftId: string;
    name: string;
    examDate: string;
    startTimeIst: string;
    endTimeIst: string;
    paperId: string;
  }>;
  districts: string[];
  notices: Array<{
    date: string;
    title: string;
    detail: string;
  }>;
  isSimulatedDemo?: boolean;
  reviewDurationSeconds?: number;
}

export interface ExamsApiPayload {
  serverNowIso: string;
  serverNowIst: string;
  exams: ExamInfo[];
}

export interface ReleaseStatusPayload {
  published?: boolean;
  status?: string;
  message?: string;
  currentRevisionNumber?: number;
  publishedAt?: string;
  scheduledReleaseAt?: string | null;
  scheduledReleaseIst?: string | null;
  isDemoSeed?: boolean;
}
