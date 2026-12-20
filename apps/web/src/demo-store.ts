import {
  DEFAULT_DEMO_CLOCK_ISO,
  DEFAULT_EXAM_ID,
  DEMO_ACCOUNTS,
  DISTRICTS,
  EXAM_FEE_PAISE,
  EXAM_SCHEDULE,
  SHIFTS,
  type Role,
} from '@pariksha/contracts';

export const DEMO_TOKEN_PREFIX = 'demo-browser:';
const STORE_KEY = 'pariksha_browser_demo_v1';

interface StoredDemoCandidate {
  userId: string;
  candidateId: string;
  email: string;
  password: string;
  fullName: string;
  dateOfBirth: string;
  phone: string;
  addressLine: string;
  districtPreferences: [string, string, string];
  needsGroundFloor: boolean;
  needsScribe: boolean;
  application: {
    candidate_id: string;
    exam_id: string;
    full_name: string;
    date_of_birth: string;
    pref_1: string;
    pref_2: string;
    pref_3: string;
    needs_ground_floor: boolean;
    needs_scribe: boolean;
    photo_version: number;
    status: string;
    eligibility_source: string | null;
    submitted_at: string;
    reference_no: string;
    review_status: 'UNDER_REVIEW' | 'ACCEPTED';
    review_deadline_at: string | null;
    review_note: string | null;
  } | null;
  payment: {
    purpose_ref: string;
    state: 'UNPAID' | 'PENDING' | 'CAPTURED' | 'FAILED' | 'UNDER_REVIEW';
    amount_paise: number;
    receipt_no: string | null;
    captured_at: string | null;
    reconcile_note: string | null;
  } | null;
  waiver: {
    waiver_id: string;
    reason: string;
    approved_at: string;
  } | null;
  card: {
    status: string;
    message: string;
    allocation: {
      centre_name: string;
      centre_id: string;
      district: string;
      shift_id: string;
      shift_name: string;
      exam_date: string;
      start_time_ist: string;
      end_time_ist: string;
      seat_label: string;
      floor: number;
      scribe_allocated: boolean;
      assignment_version: number;
    } | null;
    card: {
      cardId: string;
      issuanceVersion: number;
      photoVersion: number;
      qrToken: string;
      issuedAt: string;
      downloadReady: boolean;
      downloadToken?: string;
    } | null;
  };
  result: {
    revisionNumber: number;
    publishedAt: string;
    revisionReason: string;
    isDemoSeed: boolean;
    rawMarks: number;
    normalisedMarks: number;
    rank: number;
    wrongCount: number;
    priorRawMarks: number | null;
    priorNormalisedMarks: number | null;
    explanation: string;
    affectedQuestions: number[];
    selectedPostId: string | null;
    selectedDepartmentId: string | null;
    selectionToken: string | null;
    timeline: Array<{
      revisionNumber: number;
      rawMarks: number;
      normalisedMarks: number;
      rank: number;
      explanation: string;
    }>;
  } | null;
  objections: Array<Record<string, unknown>>;
}

interface BrowserDemoState {
  candidates: Record<string, StoredDemoCandidate>;
  activeCandidateId: string | null;
}

function buildInitialState(): BrowserDemoState {
  const issuedAt = '2027-01-12T05:00:00.000Z';
  const shift1 = SHIFTS[0];
  const shift2 = SHIFTS[1];

  return {
    activeCandidateId: null,
    candidates: {
      'CAND-1001': {
        userId: 'cand-user-01',
        candidateId: 'CAND-1001',
        email: 'aarav.kulkarni@example.test',
        password: 'demo',
        fullName: 'Aarav Kulkarni',
        dateOfBirth: '1999-04-12',
        phone: '9000010001',
        addressLine: '14 Lakeview Road, Saptagiri Urban',
        districtPreferences: [DISTRICTS[0], DISTRICTS[1], DISTRICTS[2]],
        needsGroundFloor: false,
        needsScribe: false,
        application: {
          candidate_id: 'CAND-1001',
          exam_id: DEFAULT_EXAM_ID,
          full_name: 'Aarav Kulkarni',
          date_of_birth: '1999-04-12',
          pref_1: DISTRICTS[0],
          pref_2: DISTRICTS[1],
          pref_3: DISTRICTS[2],
          needs_ground_floor: false,
          needs_scribe: false,
          photo_version: 1,
          status: 'ELIGIBLE',
          eligibility_source: 'PAYMENT',
          submitted_at: '2027-01-06T03:30:00.000Z',
          reference_no: 'SSRB-2026-CAND1001',
          review_status: 'ACCEPTED',
          review_deadline_at: null,
          review_note: 'Verified in browser preview demo.',
        },
        payment: {
          purpose_ref: `FEE:${DEFAULT_EXAM_ID}:CAND-1001`,
          state: 'CAPTURED',
          amount_paise: EXAM_FEE_PAISE,
          receipt_no: 'SSRB-RCPT-DEMO1001',
          captured_at: '2027-01-06T03:34:00.000Z',
          reconcile_note: 'Simulated payment confirmed once.',
        },
        waiver: null,
        card: {
          status: 'READY',
          message: 'Admit card issued (demo preview).',
          allocation: {
            centre_name: 'Government Polytechnic Saptagiri',
            centre_id: 'CENTRE-SGU-01',
            district: DISTRICTS[0],
            shift_id: shift1.shiftId,
            shift_name: shift1.name,
            exam_date: shift1.examDate,
            start_time_ist: shift1.startTimeIst,
            end_time_ist: shift1.endTimeIst,
            seat_label: 'F1-4 (Floor 1)',
            floor: 1,
            scribe_allocated: false,
            assignment_version: 1,
          },
          card: {
            cardId: 'CARD-DEMO-1001',
            issuanceVersion: 1,
            photoVersion: 1,
            qrToken: 'QR-DEMO1001AARAV7F9A',
            issuedAt,
            downloadReady: false,
          },
        },
        result: {
          revisionNumber: 2,
          publishedAt: '2027-01-12T05:00:00.000Z',
          revisionReason: 'Demo fixture Revision 2: Q5 corrected to B and Q12 dropped in Shift 1',
          isDemoSeed: true,
          rawMarks: 129.0,
          normalisedMarks: 131.49,
          rank: 1,
          wrongCount: 0,
          priorRawMarks: 126.5,
          priorNormalisedMarks: 127.47,
          explanation:
            'Key updated for SHIFT-1 (PAPER-S1 v1 to v2); changed/dropped questions: 5, 12. Raw marks changed from 126.50 to 129.00. Normalised marks updated from 127.47 to 131.49 due to recomputed shift statistics across all shifts.',
          affectedQuestions: [5, 12],
          selectedPostId: 'POST-REV-01',
          selectedDepartmentId: 'DEPT-REV',
          selectionToken: 'SEL-DEMO1001REV2',
          timeline: [
            {
              revisionNumber: 2,
              rawMarks: 129.0,
              normalisedMarks: 131.49,
              rank: 1,
              explanation: 'Key updated for SHIFT-1 (PAPER-S1 v1 to v2); changed/dropped questions: 5, 12.',
            },
            {
              revisionNumber: 1,
              rawMarks: 126.5,
              normalisedMarks: 127.47,
              rank: 5,
              explanation: 'Initial published score under Revision 1.',
            },
          ],
        },
        objections: [],
      },
      'CAND-1002': {
        userId: 'cand-user-02',
        candidateId: 'CAND-1002',
        email: 'meera.deshmukh@example.test',
        password: 'demo',
        fullName: 'Meera Deshmukh',
        dateOfBirth: '2000-08-21',
        phone: '9000010002',
        addressLine: '22 Hillcrest Colony, Chandragiri',
        districtPreferences: [DISTRICTS[0], DISTRICTS[1], DISTRICTS[2]],
        needsGroundFloor: false,
        needsScribe: false,
        application: {
          candidate_id: 'CAND-1002',
          exam_id: DEFAULT_EXAM_ID,
          full_name: 'Meera Deshmukh',
          date_of_birth: '2000-08-21',
          pref_1: DISTRICTS[0],
          pref_2: DISTRICTS[1],
          pref_3: DISTRICTS[2],
          needs_ground_floor: false,
          needs_scribe: false,
          photo_version: 1,
          status: 'DRAFT',
          eligibility_source: null,
          submitted_at: '2027-01-07T04:05:00.000Z',
          reference_no: 'SSRB-2026-CAND1002',
          review_status: 'ACCEPTED',
          review_deadline_at: null,
          review_note: 'Accepted for simulated fee payment.',
        },
        payment: {
          purpose_ref: `FEE:${DEFAULT_EXAM_ID}:CAND-1002`,
          state: 'UNPAID',
          amount_paise: EXAM_FEE_PAISE,
          receipt_no: null,
          captured_at: null,
          reconcile_note: null,
        },
        waiver: null,
        card: {
          status: 'NOT_ELIGIBLE',
          message: 'Complete fee payment to qualify for centre allocation.',
          allocation: null,
          card: null,
        },
        result: null,
        objections: [],
      },
      'CAND-1003': {
        userId: 'cand-user-03',
        candidateId: 'CAND-1003',
        email: 'karthik.rao@example.test',
        password: 'demo',
        fullName: 'Karthik Rao',
        dateOfBirth: '1998-02-14',
        phone: '9000010003',
        addressLine: '9 Banyan Street, Narmadapura',
        districtPreferences: [DISTRICTS[0], DISTRICTS[1], DISTRICTS[2]],
        needsGroundFloor: true,
        needsScribe: true,
        application: {
          candidate_id: 'CAND-1003',
          exam_id: DEFAULT_EXAM_ID,
          full_name: 'Karthik Rao',
          date_of_birth: '1998-02-14',
          pref_1: DISTRICTS[0],
          pref_2: DISTRICTS[1],
          pref_3: DISTRICTS[2],
          needs_ground_floor: true,
          needs_scribe: true,
          photo_version: 1,
          status: 'ELIGIBLE',
          eligibility_source: 'WAIVER',
          submitted_at: '2027-01-06T03:40:00.000Z',
          reference_no: 'SSRB-2026-CAND1003',
          review_status: 'ACCEPTED',
          review_deadline_at: null,
          review_note: 'Approved full fee waiver with ground-floor and scribe accommodation.',
        },
        payment: null,
        waiver: {
          waiver_id: 'WVR-DEMO-1003',
          reason: 'Board-approved full fee exemption (PwBD accommodation fixture).',
          approved_at: '2027-01-06T03:42:00.000Z',
        },
        card: {
          status: 'READY',
          message: 'Admit card issued with ground-floor and scribe support (demo preview).',
          allocation: {
            centre_name: 'Government Polytechnic Saptagiri',
            centre_id: 'CENTRE-SGU-01',
            district: DISTRICTS[0],
            shift_id: shift2.shiftId,
            shift_name: shift2.name,
            exam_date: shift2.examDate,
            start_time_ist: shift2.startTimeIst,
            end_time_ist: shift2.endTimeIst,
            seat_label: 'GF-1 (Ground Floor)',
            floor: 0,
            scribe_allocated: true,
            assignment_version: 1,
          },
          card: {
            cardId: 'CARD-DEMO-1003',
            issuanceVersion: 1,
            photoVersion: 1,
            qrToken: 'QR-DEMO1003KARTHIK4C',
            issuedAt,
            downloadReady: false,
          },
        },
        result: {
          revisionNumber: 2,
          publishedAt: '2027-01-12T05:00:00.000Z',
          revisionReason: 'Demo fixture Revision 2',
          isDemoSeed: true,
          rawMarks: 121.0,
          normalisedMarks: 123.15,
          rank: 4,
          wrongCount: 2,
          priorRawMarks: null,
          priorNormalisedMarks: null,
          explanation: 'Published score under Revision 2.',
          affectedQuestions: [],
          selectedPostId: 'POST-PWD-01',
          selectedDepartmentId: 'DEPT-PWD',
          selectionToken: 'SEL-DEMO1003REV2',
          timeline: [
            {
              revisionNumber: 2,
              rawMarks: 121.0,
              normalisedMarks: 123.15,
              rank: 4,
              explanation: 'Published score under Revision 2.',
            },
          ],
        },
        objections: [],
      },
    },
  };
}

function loadState(): BrowserDemoState {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return JSON.parse(raw) as BrowserDemoState;
  } catch {
    // ignore storage parse failure
  }
  const init = buildInitialState();
  saveState(init);
  return init;
}

function saveState(state: BrowserDemoState) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

export function isDemoBrowserToken(token?: string | null): boolean {
  return Boolean(token && token.startsWith(DEMO_TOKEN_PREFIX));
}

export function buildDemoExamPayload() {
  return {
    serverNowIso: DEFAULT_DEMO_CLOCK_ISO,
    serverNowIst: '12 Jan 2027, 10:30 am IST',
    exams: [
      {
        examId: EXAM_SCHEDULE.examId,
        title: EXAM_SCHEDULE.title,
        boardName: EXAM_SCHEDULE.boardName,
        shortDescription: EXAM_SCHEDULE.shortDescription,
        examModeDescription: EXAM_SCHEDULE.examModeDescription,
        vacanciesApprox: EXAM_SCHEDULE.vacanciesApprox,
        feePaise: EXAM_SCHEDULE.feePaise,
        feeDisplay: EXAM_SCHEDULE.feeDisplay,
        waiverSummary: EXAM_SCHEDULE.waiverSummary,
        eligibilityRules: EXAM_SCHEDULE.eligibilityRules,
        registrationOpensAt: EXAM_SCHEDULE.registrationOpensAt,
        registrationOpensIst: '05 Jan 2027, 10:00 am IST',
        registrationClosesAt: EXAM_SCHEDULE.registrationClosesAt,
        registrationClosesIst: '25 Jan 2027, 11:59 pm IST',
        feeDeadlineAt: EXAM_SCHEDULE.feeDeadlineAt,
        feeDeadlineIst: '27 Jan 2027, 11:59 pm IST',
        examWindowSummary: EXAM_SCHEDULE.examWindowSummary,
        admitCardReleaseNote: EXAM_SCHEDULE.admitCardReleaseNote,
        resultReleaseNote: EXAM_SCHEDULE.resultReleaseNote,
        shifts: [...SHIFTS],
        districts: [...DISTRICTS],
        registrationState: 'OPEN',
        registrationLabel: 'Registration open',
        isSimulatedDemo: true,
        reviewDurationSeconds: 30,
        notices: [
          {
            date: '05 Jan 2027, 10:00 am IST',
            title: 'Online registration open for Saptagiri Combined State Services Examination 2026',
            detail: 'Applications close on 25 Jan 2027 at 11:59 pm IST. Fee payment deadline is 27 Jan 2027 at 11:59 pm IST.',
          },
          {
            date: '12 Jan 2027, 10:30 am IST',
            title: 'Browser preview demo mode active',
            detail: 'Select any fictional candidate or staff role from Sign in to explore the portal without external database setup.',
          },
        ],
      },
    ],
  };
}

export function buildDemoReleaseStatus() {
  return {
    published: true,
    status: 'PUBLISHED',
    currentRevisionNumber: 2,
    publishedAt: '2027-01-12T05:00:00.000Z',
    isDemoSeed: true,
    message: 'Demo preview Revision 2 available for seeded candidate fixtures.',
  };
}

function makeProfile(c: StoredDemoCandidate) {
  return {
    userId: c.userId,
    candidateId: c.candidateId,
    email: c.email,
    fullName: c.fullName,
    dateOfBirth: c.dateOfBirth,
    phone: c.phone,
    addressLine: c.addressLine,
    districtPreferences: c.districtPreferences,
    needsGroundFloor: c.needsGroundFloor,
    needsScribe: c.needsScribe,
  };
}

export function createDemoFixtureSession(userId: string) {
  const acc = DEMO_ACCOUNTS.find((a) => a.userId === userId);
  if (!acc) return null;
  const token = `${DEMO_TOKEN_PREFIX}${acc.userId}`;
  const state = loadState();
  let profile = null;
  if (acc.role === 'CANDIDATE' && acc.candidateId && state.candidates[acc.candidateId]) {
    state.activeCandidateId = acc.candidateId;
    saveState(state);
    profile = makeProfile(state.candidates[acc.candidateId]);
  }
  return {
    token,
    session: {
      userId: acc.userId,
      role: acc.role as Role,
      candidateId: acc.candidateId,
      hubId: acc.hubId,
      departmentId: acc.departmentId,
      email: profile?.email,
      label: acc.label,
    },
    profile,
  };
}

function parseBody(options: RequestInit): Record<string, unknown> {
  if (!options.body || typeof options.body !== 'string') return {};
  try {
    return JSON.parse(options.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function handleDemoFallback<T>(
  url: string,
  options: RequestInit & { token?: string } = {}
): { ok: boolean; status: number; data: T } | null {
  const method = (options.method || 'GET').toUpperCase();
  const path = url.split('?')[0];
  const body = parseBody(options);
  const state = loadState();

  const resolveCandidateFromToken = (): StoredDemoCandidate | null => {
    const tok = options.token || '';
    if (isDemoBrowserToken(tok)) {
      const uid = tok.slice(DEMO_TOKEN_PREFIX.length);
      const found = Object.values(state.candidates).find((c) => c.userId === uid);
      if (found) return found;
    }
    if (state.activeCandidateId && state.candidates[state.activeCandidateId]) {
      return state.candidates[state.activeCandidateId];
    }
    return null;
  };

  if (path === '/api/exams' && method === 'GET') {
    return { ok: true, status: 200, data: buildDemoExamPayload() as T };
  }
  if (path === '/api/results/status' && method === 'GET') {
    return { ok: true, status: 200, data: buildDemoReleaseStatus() as T };
  }

  if (path === '/api/auth/login' && method === 'POST') {
    const created = createDemoFixtureSession(String(body.userId || ''));
    if (!created) {
      return { ok: false, status: 401, data: { error: { message: 'Unknown demo role.' } } as T };
    }
    return { ok: true, status: 200, data: created as T };
  }

  if (path === '/api/auth/register' && method === 'POST') {
    const fullName = String(body.fullName || '').trim();
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (fullName.length < 2 || !email.includes('@') || password.length < 8) {
      return {
        ok: false,
        status: 400,
        data: { error: { message: 'Enter your name, a valid email address, and a password of at least 8 characters.' } } as T,
      };
    }
    const existing = Object.values(state.candidates).find((c) => c.email === email);
    if (existing) {
      state.activeCandidateId = existing.candidateId;
      saveState(state);
      return {
        ok: true,
        status: 200,
        data: {
          token: `${DEMO_TOKEN_PREFIX}${existing.userId}`,
          session: { userId: existing.userId, role: 'CANDIDATE', candidateId: existing.candidateId, email: existing.email },
          profile: makeProfile(existing),
        } as T,
      };
    }
    const idSuffix = Math.random().toString(16).slice(2, 6).toUpperCase();
    const candidateId = `CAND-DEMO-${idSuffix}`;
    const userId = `usr-demo-${idSuffix.toLowerCase()}`;
    const created: StoredDemoCandidate = {
      userId,
      candidateId,
      email,
      password,
      fullName,
      dateOfBirth: '1999-01-01',
      phone: '',
      addressLine: '',
      districtPreferences: [DISTRICTS[0], DISTRICTS[1], DISTRICTS[2]],
      needsGroundFloor: false,
      needsScribe: false,
      application: null,
      payment: null,
      waiver: null,
      card: {
        status: 'NOT_ELIGIBLE',
        message: 'Submit your application and complete fee payment to become eligible.',
        allocation: null,
        card: null,
      },
      result: null,
      objections: [],
    };
    state.candidates[candidateId] = created;
    state.activeCandidateId = candidateId;
    saveState(state);
    return {
      ok: true,
      status: 201,
      data: {
        token: `${DEMO_TOKEN_PREFIX}${userId}`,
        session: { userId, role: 'CANDIDATE', candidateId, email },
        profile: makeProfile(created),
      } as T,
    };
  }

  if (path === '/api/auth/signin' && method === 'POST') {
    const email = String(body.email || '').trim().toLowerCase();
    const match = Object.values(state.candidates).find((c) => c.email === email || c.userId === email || c.candidateId.toLowerCase() === email);
    if (!match) {
      return {
        ok: false,
        status: 401,
        data: { error: { message: 'Account not found in demo preview. Choose one of the demo role cards below to sign in.' } } as T,
      };
    }
    state.activeCandidateId = match.candidateId;
    saveState(state);
    return {
      ok: true,
      status: 200,
      data: {
        token: `${DEMO_TOKEN_PREFIX}${match.userId}`,
        session: { userId: match.userId, role: 'CANDIDATE', candidateId: match.candidateId, email: match.email },
        profile: makeProfile(match),
      } as T,
    };
  }

  if (path === '/api/auth/signout' && method === 'POST') {
    state.activeCandidateId = null;
    saveState(state);
    return { ok: true, status: 200, data: { ok: true } as T };
  }

  if (path === '/api/auth/me' && method === 'GET') {
    const cand = resolveCandidateFromToken();
    if (!cand) return { ok: false, status: 401, data: {} as T };
    return {
      ok: true,
      status: 200,
      data: {
        session: { userId: cand.userId, role: 'CANDIDATE', candidateId: cand.candidateId, email: cand.email },
        profile: makeProfile(cand),
      } as T,
    };
  }

  if (path === '/api/profile') {
    const cand = resolveCandidateFromToken();
    if (!cand) return { ok: false, status: 401, data: {} as T };
    if (method === 'PUT' || method === 'PATCH') {
      if (typeof body.fullName === 'string') cand.fullName = body.fullName.trim();
      if (typeof body.dateOfBirth === 'string') cand.dateOfBirth = body.dateOfBirth;
      if (typeof body.phone === 'string') cand.phone = body.phone;
      if (typeof body.addressLine === 'string') cand.addressLine = body.addressLine;
      if (Array.isArray(body.districtPreferences) && body.districtPreferences.length === 3) {
        cand.districtPreferences = body.districtPreferences as [string, string, string];
      }
      if (typeof body.needsGroundFloor === 'boolean') cand.needsGroundFloor = body.needsGroundFloor;
      if (typeof body.needsScribe === 'boolean') cand.needsScribe = body.needsScribe;
      saveState(state);
    }
    return { ok: true, status: 200, data: { profile: makeProfile(cand) } as T };
  }

  if (path === '/api/applications/submit' && method === 'POST') {
    const cand = resolveCandidateFromToken();
    if (!cand) return { ok: false, status: 401, data: {} as T };
    const prefs = Array.isArray(body.districtPreferences)
      ? (body.districtPreferences as [string, string, string])
      : cand.districtPreferences;
    const refNo = cand.application?.reference_no || `SSRB-2026-${cand.candidateId.slice(-6)}`;
    cand.fullName = String(body.fullName || cand.fullName);
    cand.dateOfBirth = String(body.dateOfBirth || cand.dateOfBirth);
    cand.districtPreferences = prefs;
    cand.needsGroundFloor = Boolean(body.needsGroundFloor);
    cand.needsScribe = Boolean(body.needsScribe);
    const deadlineIso = new Date(Date.now() + 30_000).toISOString();
    cand.application = {
      candidate_id: cand.candidateId,
      exam_id: DEFAULT_EXAM_ID,
      full_name: cand.fullName,
      date_of_birth: cand.dateOfBirth,
      pref_1: prefs[0],
      pref_2: prefs[1],
      pref_3: prefs[2],
      needs_ground_floor: cand.needsGroundFloor,
      needs_scribe: cand.needsScribe,
      photo_version: 1,
      status: 'DRAFT',
      eligibility_source: null,
      submitted_at: new Date().toISOString(),
      reference_no: refNo,
      review_status: 'UNDER_REVIEW',
      review_deadline_at: deadlineIso,
      review_note: 'Local 30-second simulated verification review.',
    };
    cand.payment = {
      purpose_ref: `FEE:${DEFAULT_EXAM_ID}:${cand.candidateId}`,
      state: 'UNPAID',
      amount_paise: EXAM_FEE_PAISE,
      receipt_no: null,
      captured_at: null,
      reconcile_note: null,
    };
    saveState(state);
    return { ok: true, status: 201, data: { application: cand.application, referenceNo: refNo } as T };
  }

  const appMatch = path.match(/^\/api\/applications\/([^/]+)$/);
  if (appMatch && method === 'GET') {
    const cid = decodeURIComponent(appMatch[1]);
    const cand = state.candidates[cid] || resolveCandidateFromToken();
    if (!cand || !cand.application) return { ok: false, status: 404, data: { error: { message: 'No application yet.' } } as T };
    if (cand.application.review_status === 'UNDER_REVIEW' && cand.application.review_deadline_at) {
      if (Date.now() >= Date.parse(cand.application.review_deadline_at)) {
        cand.application.review_status = 'ACCEPTED';
        cand.application.review_deadline_at = null;
        cand.application.review_note = 'Accepted for fee payment (browser demo).';
        saveState(state);
      }
    }
    return {
      ok: true,
      status: 200,
      data: {
        application: cand.application,
        review: {
          reviewStatus: cand.application.review_status,
          reviewDeadlineAt: cand.application.review_deadline_at,
          reviewRemainingSeconds: cand.application.review_deadline_at
            ? Math.max(0, Math.ceil((Date.parse(cand.application.review_deadline_at) - Date.now()) / 1000))
            : 0,
          serverNowIso: new Date().toISOString(),
          referenceNo: cand.application.reference_no,
          reviewNote: cand.application.review_note,
        },
        payment: cand.payment,
        waiver: cand.waiver,
      } as T,
    };
  }

  const payMatch = path.match(/^\/api\/applications\/([^/]+)\/pay$/);
  if (payMatch && method === 'POST') {
    const cid = decodeURIComponent(payMatch[1]);
    const cand = state.candidates[cid] || resolveCandidateFromToken();
    if (!cand || !cand.application) return { ok: false, status: 404, data: {} as T };
    const receipt = cand.payment?.receipt_no || `SSRB-RCPT-${cand.candidateId.slice(-6)}`;
    cand.payment = {
      purpose_ref: `FEE:${DEFAULT_EXAM_ID}:${cand.candidateId}`,
      state: 'CAPTURED',
      amount_paise: EXAM_FEE_PAISE,
      receipt_no: receipt,
      captured_at: new Date().toISOString(),
      reconcile_note: 'Simulated payment confirmed once (browser demo).',
    };
    cand.application.status = 'ELIGIBLE';
    cand.application.eligibility_source = 'PAYMENT';
    cand.card = {
      status: 'WAITING_ALLOCATION',
      message: 'Fee confirmed. In local/Compose mode, run Examination Controller allocation to issue your seat & PDF.',
      allocation: null,
      card: null,
    };
    saveState(state);
    return { ok: true, status: 200, data: { status: 'CAPTURED', payment: cand.payment, receiptNo: receipt } as T };
  }

  const cardMatch = path.match(/^\/api\/cards\/([^/]+)$/);
  if (cardMatch && method === 'GET') {
    const cid = decodeURIComponent(cardMatch[1]);
    const cand = state.candidates[cid] || resolveCandidateFromToken();
    if (!cand) return { ok: false, status: 404, data: {} as T };
    return { ok: true, status: 200, data: cand.card as T };
  }

  const resMatch = path.match(/^\/api\/results\/candidate\/([^/]+)$/);
  if (resMatch && method === 'GET') {
    const cid = decodeURIComponent(resMatch[1]);
    const cand = state.candidates[cid] || resolveCandidateFromToken();
    if (!cand || !cand.result) {
      return { ok: false, status: 404, data: { error: { message: 'Result not yet published for this candidate.' } } as T };
    }
    return { ok: true, status: 200, data: cand.result as T };
  }

  if (path === '/api/objections' && method === 'GET') {
    const cand = resolveCandidateFromToken();
    return { ok: true, status: 200, data: { objections: cand?.objections || [] } as T };
  }

  const qrMatch = path.match(/^\/api\/public\/verify\/([^/]+)$/);
  if (qrMatch && method === 'GET') {
    const tok = decodeURIComponent(qrMatch[1]);
    const found = Object.values(state.candidates).find((c) => c.card?.card?.qrToken === tok);
    if (!found || !found.card.allocation) {
      return { ok: true, status: 200, data: { valid: false, status: 'NOT_FOUND', message: 'Token not found.' } as T };
    }
    return {
      ok: true,
      status: 200,
      data: {
        valid: true,
        status: 'CURRENT',
        centreName: found.card.allocation.centre_name,
        shiftLabel: found.card.allocation.shift_name,
        message: 'Admit card is current and valid (demo preview). No personal details exposed.',
      } as T,
    };
  }

  return null;
}
