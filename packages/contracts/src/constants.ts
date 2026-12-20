export const BOARD_NAME = 'Saptagiri State Recruitment Board';
export const PORTAL_NAME = 'ParikshaHub';
export const DEFAULT_EXAM_ID = 'SSRB-CET-2026';
export const EXAM_TITLE = 'Saptagiri Combined State Services Examination 2026';

export const EXAM_FEE_PAISE = 50000; // ₹500
export const OBJECTION_FEE_PAISE = 10000; // ₹100
export const CURRENCY = 'INR';

// Single authoritative fictional exam schedule & eligibility rules (demo assumptions)
export const DEFAULT_DEMO_CLOCK_ISO = '2027-01-12T10:30:00+05:30';

export const EXAM_SCHEDULE = {
  examId: DEFAULT_EXAM_ID,
  title: EXAM_TITLE,
  boardName: BOARD_NAME,
  shortDescription:
    'Combined written recruitment examination for around 3,200 Group B and Group C posts across 30 districts of Saptagiri.',
  examModeDescription:
    'Offline written examination conducted on paper OMR answer sheets across three shifts over two days.',
  vacanciesApprox: '3,200 posts across 40 recruiting departments (fictional demo scale)',
  feeDisplay: '₹500',
  feePaise: EXAM_FEE_PAISE,
  waiverSummary:
    'Full ₹500 fee waiver is available for eligible applicants with a board-approved fee waiver.',
  eligibilityRules: {
    minimumAgeYears: 18,
    maximumAgeYears: 38,
    ageReferenceDate: '2027-01-01',
    qualification:
      'Bachelor degree in any discipline from a recognised university (fictional demo eligibility rule).',
    waiverEligibility:
      'Full ₹500 fee exemption applies to candidates holding an approved board fee waiver for SC, ST, PwBD, or economically weaker categories (fictional demo rule).',
  },
  registrationOpensAt: '2027-01-05T10:00:00+05:30',
  registrationClosesAt: '2027-01-25T23:59:00+05:30',
  feeDeadlineAt: '2027-01-27T23:59:00+05:30',
  examWindowSummary: '13 Feb 2027 and 14 Feb 2027 (3 written OMR shifts)',
  admitCardReleaseNote: 'To be announced (issued after Examination Controller runs centre allocation)',
  resultReleaseNote: 'To be announced (published only after final answer key and shift normalisation are complete)',
} as const;

export const QUESTIONS_PER_PAPER = 150;
export const MARKS_CORRECT_UNITS = 4; // +1.00 mark in quarter-mark units
export const MARKS_WRONG_UNITS = -1; // -0.25 mark in quarter-mark units
export const MARKS_BLANK_UNITS = 0;
export const MARKS_DROPPED_UNITS = 4; // +1.00 mark for everyone

export const SMS_RATE_LIMIT_PER_SEC = 100;
export const SMS_WINDOW_30M_MAX = 180_000;

export const ROLES = [
  'CANDIDATE',
  'CONTROLLER',
  'SCAN_HUB',
  'REVIEWER',
  'EXPERT',
  'PUBLISHER',
  'HELPDESK',
  'DEPARTMENT',
  'SYSTEM',
] as const;

export type Role = (typeof ROLES)[number];

export const SHIFTS = [
  {
    shiftId: 'SHIFT-1',
    name: 'Day 1 · Morning Shift',
    examDate: '2027-02-13',
    startTimeIst: '09:30 IST',
    endTimeIst: '12:00 IST',
    paperId: 'PAPER-S1',
  },
  {
    shiftId: 'SHIFT-2',
    name: 'Day 1 · Afternoon Shift',
    examDate: '2027-02-13',
    startTimeIst: '14:30 IST',
    endTimeIst: '17:00 IST',
    paperId: 'PAPER-S2',
  },
  {
    shiftId: 'SHIFT-3',
    name: 'Day 2 · Morning Shift',
    examDate: '2027-02-14',
    startTimeIst: '09:30 IST',
    endTimeIst: '12:00 IST',
    paperId: 'PAPER-S3',
  },
] as const;

export const DISTRICTS = [
  'Saptagiri Urban',
  'Chandragiri',
  'Narmadapura',
  'Vindhya Nagar',
  'Kaveri Delta',
  'Godavari West',
  'Godavari East',
  'Tungabhadra',
  'Sahyadri North',
  'Sahyadri South',
  'Deccan Plateau',
  'Malwa Ridge',
  'Satpura Hills',
  'Konkan Coast',
  'Coromandel East',
  'Palakkad Gap',
  'Chotanagpur',
  'Bundelkhand',
  'Baghelkhand',
  'Mewar Plains',
  'Marwar West',
  'Kutch Basin',
  'Saurashtra',
  'Doab Central',
  'Rohilkhand',
  'Awadh North',
  'Mithila',
  'Magadh',
  'Kamrup Valley',
  'Barak East',
] as const;

export const DEPARTMENTS = [
  {
    departmentId: 'DEPT-REV',
    name: 'Department of Revenue & Land Records',
    posts: ['POST-REV-01', 'POST-REV-02'],
    vacancies: 4,
  },
  {
    departmentId: 'DEPT-PWD',
    name: 'Public Works & Rural Infrastructure',
    posts: ['POST-PWD-01'],
    vacancies: 3,
  },
  {
    departmentId: 'DEPT-EDU',
    name: 'Department of School Education',
    posts: ['POST-EDU-01'],
    vacancies: 3,
  },
  {
    departmentId: 'DEPT-HLT',
    name: 'Department of Health & Family Welfare',
    posts: ['POST-HLT-01'],
    vacancies: 2,
  },
] as const;

export const QUEUES = {
  ADMISSIONS_EVENTS: 'admissions.events',
  ALLOCATION_EVENTS: 'allocation.events',
  CARDS_GENERATE: 'cards.generate',
  CARDS_REISSUE_URGENT: 'cards.reissue.urgent',
  SCANS_INTAKE: 'scans.intake',
  SCORING_COMPUTE: 'scoring.compute',
  RESULTS_PROJECTION: 'results.projection',
  NOTIFICATIONS_DISPATCH: 'notifications.dispatch',
  DEPARTMENT_DELIVERY: 'department.delivery',
} as const;

export const QUEUE_BINDINGS: Record<string, string[]> = {
  [QUEUES.ADMISSIONS_EVENTS]: ['admissions.#'],
  [QUEUES.ALLOCATION_EVENTS]: ['admissions.application.eligible', 'admissions.photo.updated'],
  [QUEUES.CARDS_GENERATE]: ['cards.generate'],
  [QUEUES.CARDS_REISSUE_URGENT]: ['cards.reissue.urgent'],
  [QUEUES.SCANS_INTAKE]: ['scans.intake'],
  [QUEUES.SCORING_COMPUTE]: ['scoring.compute'],
  [QUEUES.RESULTS_PROJECTION]: ['scoring.revision.published', 'scoring.schedule.updated'],
  [QUEUES.NOTIFICATIONS_DISPATCH]: ['notifications.dispatch'],
  [QUEUES.DEPARTMENT_DELIVERY]: ['department.delivery'],
};

export interface DemoAccount {
  userId: string;
  label: string;
  role: Role;
  candidateId?: string;
  hubId?: string;
  departmentId?: string;
  description: string;
}

export const DEMO_ACCOUNTS: DemoAccount[] = [
  {
    userId: 'cand-user-01',
    label: 'Aarav Kulkarni (Candidate · Paid)',
    role: 'CANDIDATE',
    candidateId: 'CAND-1001',
    description: 'Primary candidate fixture with full journey through results & correction explanation',
  },
  {
    userId: 'cand-user-02',
    label: 'Meera Deshmukh (Candidate · Pending/Unpaid)',
    role: 'CANDIDATE',
    candidateId: 'CAND-1002',
    description: 'Candidate fixture for testing fee payment, timeout reconciliation and district preferences',
  },
  {
    userId: 'cand-user-03',
    label: 'Karthik Rao (Candidate · Ground Floor + Scribe)',
    role: 'CANDIDATE',
    candidateId: 'CAND-1003',
    description: 'Candidate fixture requiring ground-floor and scribe accessibility accommodation',
  },
  {
    userId: 'staff-controller',
    label: 'Kalyani Nair (Examination Controller)',
    role: 'CONTROLLER',
    description: 'Freezes allocation inputs, runs placement, handles centre cancellations, authorises cards',
  },
  {
    userId: 'staff-scanhub-1',
    label: 'Hub-01 Saptagiri (Scanning Hub)',
    role: 'SCAN_HUB',
    hubId: 'HUB-01',
    description: 'Uploads and resumes scan batches for Hub-01',
  },
  {
    userId: 'staff-reviewer',
    label: 'Raghavendra Iyer (Sheet Reviewer)',
    role: 'REVIEWER',
    description: 'Resolves unreadable, corrupt or conflicted OMR sheets in quarantine',
  },
  {
    userId: 'staff-expert',
    label: 'Prof. Sunita Menon (Subject Expert)',
    role: 'EXPERT',
    description: 'Manages provisional & final answer keys, drops items, adjudicates objections',
  },
  {
    userId: 'staff-publisher',
    label: 'Vikramaditya Sen (Board Publisher)',
    role: 'PUBLISHER',
    description: 'Reviews release gates, sets release schedule, publishes numbered result revisions',
  },
  {
    userId: 'staff-helpdesk',
    label: 'Ananya Verma (Helpdesk Officer)',
    role: 'HELPDESK',
    description: 'Views candidate application/card status and score explanation without unrestricted media/finance',
  },
  {
    userId: 'dept-rev-officer',
    label: 'Revenue Department Receiver',
    role: 'DEPARTMENT',
    departmentId: 'DEPT-REV',
    description: 'Receives signed selection updates and cursor recovery for Revenue posts only',
  },
];
