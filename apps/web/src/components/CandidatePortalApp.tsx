import { useEffect, useMemo, useRef, useState } from 'react';
import { BOARD_NAME, DEFAULT_EXAM_ID, DISTRICTS, EXAM_TITLE, PORTAL_NAME } from '@pariksha/contracts';
import { apiFetch, formatIst } from '../api';
import { isDemoBrowserToken } from '../demo-store';
import type { ExamInfo } from '../types/exam';
import type { CandidateProfile } from './AuthPages';
import {
  ArrowRightIcon,
  AwardCheckIcon,
  BrandCrest,
  CheckCircleIcon,
  ClockIcon,
  FileTextIcon,
  HomeIcon,
  ReceiptIcon,
  TicketIcon,
  UserIcon,
} from './Icons';

export interface CandidatePortalSession {
  token: string;
  userId: string;
  candidateId: string;
  email?: string;
}

interface ApplicationResponse {
  application?: {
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
    reference_no?: string | null;
    review_status?: 'UNDER_REVIEW' | 'ACCEPTED' | 'ACTION_REQUIRED';
    review_deadline_at?: string | null;
    review_note?: string | null;
  };
  review?: {
    reviewStatus: 'UNDER_REVIEW' | 'ACCEPTED' | 'ACTION_REQUIRED';
    reviewDeadlineAt: string | null;
    reviewRemainingSeconds: number;
    serverNowIso: string;
    referenceNo: string;
    reviewNote: string | null;
  };
  payment?: {
    purpose_ref: string;
    state: 'UNPAID' | 'PENDING' | 'CAPTURED' | 'FAILED' | 'UNDER_REVIEW';
    amount_paise: number;
    receipt_no: string | null;
    captured_at: string | null;
    reconcile_note: string | null;
  } | null;
  waiver?: {
    waiver_id: string;
    reason: string;
    approved_at: string;
  } | null;
}

interface CardResponse {
  status: string;
  message: string;
  allocation?: {
    centre_name: string;
    centre_id: string;
    district: string;
    shift_id: string;
    shift_name?: string;
    exam_date?: string | null;
    start_time_ist?: string | null;
    end_time_ist?: string | null;
    seat_label: string;
    floor: number;
    scribe_allocated: boolean;
    assignment_version: number;
  } | null;
  card?: {
    cardId: string;
    issuanceVersion: number;
    photoVersion: number;
    qrToken?: string;
    issuedAt?: string;
    downloadReady: boolean;
    downloadToken?: string;
  } | null;
  exception?: { reason_code: string; reason_detail: string } | null;
}

interface ResultResponse {
  revisionNumber?: number;
  publishedAt?: string;
  revisionReason?: string;
  isDemoSeed?: boolean;
  rawMarks?: number;
  normalisedMarks?: number;
  rank?: number;
  wrongCount?: number;
  priorRawMarks?: number | null;
  priorNormalisedMarks?: number | null;
  explanation?: string;
  affectedQuestions?: number[];
  selectedPostId?: string | null;
  selectedDepartmentId?: string | null;
  selectionToken?: string | null;
  timeline?: Array<{
    revisionNumber: number;
    rawMarks: number;
    normalisedMarks: number;
    rank: number;
    explanation: string;
  }>;
}

interface CandidatePortalAppProps {
  session: CandidatePortalSession;
  initialProfile: CandidateProfile | null;
  subRoute: 'dashboard' | 'profile' | 'apply' | 'pay' | 'card' | 'result';
  onNavigate: (path: string) => void;
  onSignOut: () => void;
  announce: (msg: string) => void;
}

export function CandidatePortalApp({
  session,
  initialProfile,
  subRoute,
  onNavigate,
  onSignOut,
  announce,
}: CandidatePortalAppProps) {
  const [profile, setProfile] = useState<CandidateProfile | null>(initialProfile);
  const [appData, setAppData] = useState<ApplicationResponse | null>(null);
  const [cardData, setCardData] = useState<CardResponse | null>(null);
  const [resultData, setResultData] = useState<ResultResponse | null>(null);
  const [resultMsg, setResultMsg] = useState('');
  const [objections, setObjections] = useState<Array<Record<string, unknown>>>([]);
  const [exams, setExams] = useState<ExamInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const candidateId = session.candidateId;

  async function refreshAll(silent = false) {
    if (!silent) setLoading(true);
    const [pRes, eRes, aRes, cRes, rRes, oRes] = await Promise.all([
      apiFetch<{ profile: CandidateProfile }>('/api/profile', { token: session.token }),
      apiFetch<{ exams: ExamInfo[] }>('/api/exams'),
      apiFetch<ApplicationResponse>(`/api/applications/${candidateId}`, { token: session.token }),
      apiFetch<CardResponse>(`/api/cards/${candidateId}`, { token: session.token }),
      apiFetch<ResultResponse & { error?: { message: string } }>(`/api/results/candidate/${candidateId}`, { token: session.token }),
      apiFetch<{ objections: Array<Record<string, unknown>> }>('/api/objections', { token: session.token }),
    ]);

    if (pRes.ok && pRes.data.profile) setProfile(pRes.data.profile);
    if (eRes.ok && eRes.data.exams) setExams(eRes.data.exams);

    if (aRes.ok && aRes.data.application) {
      setAppData(aRes.data);
      if (aRes.data.review?.serverNowIso) {
        const srv = Date.parse(aRes.data.review.serverNowIso);
        if (Number.isFinite(srv)) setClockOffsetMs(srv - Date.now());
      }
    } else if (aRes.status === 404) {
      setAppData(null);
    }

    if (cRes.ok) setCardData(cRes.data);
    if (rRes.ok) {
      setResultData(rRes.data);
      setResultMsg('');
    } else {
      setResultData(null);
      setResultMsg(rRes.data?.error?.message || 'Result not yet published.');
    }
    if (oRes.ok) setObjections(oRes.data.objections || []);
    if (!silent) setLoading(false);
  }

  useEffect(() => {
    void refreshAll(false);
  }, [candidateId]);

  const reviewStatus = appData?.review?.reviewStatus || appData?.application?.review_status;
  const reviewDeadlineMs = appData?.review?.reviewDeadlineAt
    ? Date.parse(appData.review.reviewDeadlineAt)
    : appData?.application?.review_deadline_at
      ? Date.parse(appData.application.review_deadline_at)
      : null;

  const reviewRemainingSeconds = useMemo(() => {
    if (reviewStatus !== 'UNDER_REVIEW' || !reviewDeadlineMs || !Number.isFinite(reviewDeadlineMs)) return 0;
    return Math.max(0, Math.ceil((reviewDeadlineMs - (nowMs + clockOffsetMs)) / 1000));
  }, [reviewStatus, reviewDeadlineMs, nowMs, clockOffsetMs]);

  const triggeredReconcileRef = useRef(false);
  useEffect(() => {
    if (reviewStatus !== 'UNDER_REVIEW') {
      triggeredReconcileRef.current = false;
      return;
    }
    const tick = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(tick);
  }, [reviewStatus]);

  useEffect(() => {
    if (reviewStatus === 'UNDER_REVIEW' && reviewRemainingSeconds === 0 && !triggeredReconcileRef.current) {
      triggeredReconcileRef.current = true;
      void refreshAll(true);
    }
  }, [reviewStatus, reviewRemainingSeconds]);

  // Poll softly only while card PDF is being generated by worker
  useEffect(() => {
    if (cardData?.status !== 'PREPARING') return;
    const t = window.setInterval(() => {
      void apiFetch<CardResponse>(`/api/cards/${candidateId}`, { token: session.token }).then((r) => {
        if (r.ok) setCardData(r.data);
      });
    }, 1500);
    return () => window.clearInterval(t);
  }, [cardData?.status, candidateId, session.token]);

  const navItems = [
    { key: 'dashboard', label: 'Dashboard', href: '/portal', icon: HomeIcon },
    { key: 'profile', label: 'Profile', href: '/portal/profile', icon: UserIcon },
    { key: 'apply', label: 'Application', href: '/portal/apply', icon: FileTextIcon },
    { key: 'pay', label: 'Fee payment', href: '/portal/pay', icon: ReceiptIcon },
    { key: 'card', label: 'Centre & admit card', href: '/portal/card', icon: TicketIcon },
    { key: 'result', label: 'Result', href: '/portal/result', icon: AwardCheckIcon },
  ] as const;

  function go(e: React.MouseEvent<HTMLAnchorElement>, path: string) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    setNotice(null);
    onNavigate(path);
  }

  return (
    <div className="ph-portal-shell">
      <aside className="ph-portal-rail" aria-label="Candidate portal navigation">
        <div className="ph-rail-top">
          <a href="/" className="ph-brand" onClick={(e) => go(e, '/')}>
            <BrandCrest />
            <span className="ph-brand-name">{PORTAL_NAME}</span>
          </a>
          <div className="ph-rail-user">
            <strong>{profile?.fullName || appData?.application?.full_name || 'Candidate'}</strong>
            <span>{session.email || candidateId}</span>
            <small>ID: {candidateId}</small>
          </div>
        </div>

        <nav className="ph-rail-nav">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = subRoute === item.key;
            return (
              <a
                key={item.key}
                href={item.href}
                className={`ph-rail-link ${active ? 'ph-rail-link--active' : ''}`}
                onClick={(e) => go(e, item.href)}
              >
                <Icon size={16} />
                <span>{item.label}</span>
              </a>
            );
          })}
        </nav>

        <div className="ph-rail-foot">
          <a href="/help" className="ph-rail-subtle" onClick={(e) => go(e, '/help')}>
            Candidate help
          </a>
          <button type="button" className="ph-rail-signout" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      </aside>

      <div className="ph-portal-main">
        <header className="ph-portal-topbar">
          <div>
            <span className="ph-portal-exam">{EXAM_TITLE}</span>
          </div>
          <div className="ph-portal-topbar-right">
            <span className="ph-chip-id">{candidateId}</span>
            <button type="button" className="ph-btn-ghost-sm" onClick={onSignOut}>
              Sign out
            </button>
          </div>
        </header>

        <nav className="ph-portal-mobilenav" aria-label="Mobile portal tabs">
          {navItems.map((item) => (
            <a
              key={item.key}
              href={item.href}
              className={`ph-mobile-tab ${subRoute === item.key ? 'ph-mobile-tab--active' : ''}`}
              onClick={(e) => go(e, item.href)}
            >
              {item.label}
            </a>
          ))}
        </nav>

        <main className="ph-portal-content">
          {isDemoBrowserToken(session.token) && (
            <div className="ph-alert ph-alert--warn" role="status">
              <span>
                Browser preview demo mode: using local fictional fixture data because the backend database is not connected in this hosted preview.
              </span>
            </div>
          )}
          {notice && (
            <div className={`ph-alert ph-alert--${notice.kind}`} role="status">
              <span>{notice.text}</span>
              <button type="button" className="ph-alert-close" onClick={() => setNotice(null)}>
                Dismiss
              </button>
            </div>
          )}

          {loading ? (
            <div className="ph-panel">
              <p style={{ margin: 0, color: '#586575' }}>Loading your candidate records...</p>
            </div>
          ) : subRoute === 'dashboard' ? (
            <DashboardScreen
              profile={profile}
              appData={appData}
              cardData={cardData}
              resultData={resultData}
              reviewRemainingSeconds={reviewRemainingSeconds}
              onNavigate={onNavigate}
            />
          ) : subRoute === 'profile' ? (
            <ProfileScreen
              token={session.token}
              profile={profile}
              onSaved={(p) => {
                setProfile(p);
                setNotice({ kind: 'ok', text: 'Profile details saved. They will prefill your application form.' });
                announce('Profile details saved.');
              }}
              onError={(msg) => setNotice({ kind: 'err', text: msg })}
            />
          ) : subRoute === 'apply' ? (
            <ApplyScreen
              token={session.token}
              profile={profile}
              exams={exams}
              appData={appData}
              reviewRemainingSeconds={reviewRemainingSeconds}
              onSubmitted={async (msg) => {
                setNotice({ kind: 'ok', text: msg });
                announce(msg);
                await refreshAll(true);
              }}
              onError={(msg) => setNotice({ kind: 'err', text: msg })}
              onNavigate={onNavigate}
              onRefresh={() => void refreshAll(true)}
            />
          ) : subRoute === 'pay' ? (
            <PayScreen
              token={session.token}
              candidateId={candidateId}
              appData={appData}
              reviewRemainingSeconds={reviewRemainingSeconds}
              onUpdated={async (kind, text) => {
                setNotice({ kind, text });
                announce(text);
                await refreshAll(true);
              }}
              onNavigate={onNavigate}
            />
          ) : subRoute === 'card' ? (
            <CardScreen
              token={session.token}
              candidateId={candidateId}
              appData={appData}
              cardData={cardData}
              onUpdated={async (kind, text) => {
                setNotice({ kind, text });
                announce(text);
                await refreshAll(true);
              }}
              onNavigate={onNavigate}
            />
          ) : (
            <ResultScreen
              token={session.token}
              candidateId={candidateId}
              cardData={cardData}
              resultData={resultData}
              resultMsg={resultMsg}
              objections={objections}
              onUpdated={async (kind, text) => {
                setNotice({ kind, text });
                announce(text);
                await refreshAll(true);
              }}
            />
          )}
        </main>
      </div>
    </div>
  );
}

function DashboardScreen({
  profile,
  appData,
  cardData,
  resultData,
  reviewRemainingSeconds,
  onNavigate,
}: {
  profile: CandidateProfile | null;
  appData: ApplicationResponse | null;
  cardData: CardResponse | null;
  resultData: ResultResponse | null;
  reviewRemainingSeconds: number;
  onNavigate: (path: string) => void;
}) {
  const app = appData?.application;
  const reviewStatus = appData?.review?.reviewStatus || app?.review_status;
  const payment = appData?.payment;
  const waiver = appData?.waiver;
  const paidOrWaived = payment?.state === 'CAPTURED' || Boolean(waiver);
  const paymentPending = payment?.state === 'PENDING' || payment?.state === 'UNDER_REVIEW';

  let nextTitle = 'Apply for Saptagiri Combined State Services Examination 2026';
  let nextDesc = 'Review or complete your personal details, three district preferences and photograph to submit your application.';
  let nextAction = 'Open application';
  let nextHref = '/portal/apply';
  let nextTone: 'default' | 'ok' | 'warn' = 'default';

  if (app && reviewStatus === 'UNDER_REVIEW') {
    nextTitle = 'Application under local demo review';
    nextDesc = `Validating your submitted details. About ${reviewRemainingSeconds} second${reviewRemainingSeconds === 1 ? '' : 's'} remaining on the server review deadline.`;
    nextAction = 'View review status';
    nextHref = '/portal/apply';
    nextTone = 'warn';
  } else if (app && reviewStatus === 'ACTION_REQUIRED') {
    nextTitle = 'Application needs attention';
    nextDesc = appData?.review?.reviewNote || 'Review your details before proceeding to fee payment.';
    nextAction = 'Open application';
    nextHref = '/portal/apply';
    nextTone = 'warn';
  } else if (app && !paidOrWaived && paymentPending) {
    nextTitle = "We're checking your payment";
    nextDesc = 'Please do not pay again while the gateway confirmation is unresolved.';
    nextAction = 'Check payment status';
    nextHref = '/portal/pay';
    nextTone = 'warn';
  } else if (app && !paidOrWaived) {
    nextTitle = 'Accepted for fee payment';
    nextDesc = 'Your application is accepted. Complete the simulated ₹500 examination fee to qualify for centre allocation.';
    nextAction = 'Pay ₹500 fee';
    nextHref = '/portal/pay';
  } else if (paidOrWaived && !cardData?.allocation) {
    nextTitle = 'Awaiting board centre allocation';
    nextDesc = 'Your fee is confirmed. The Examination Controller assigns centres and authorises admit cards in batch runs.';
    nextAction = 'View centre & card status';
    nextHref = '/portal/card';
  } else if (cardData?.status === 'PREPARING') {
    nextTitle = 'Your admit card is being prepared';
    nextDesc = 'Your seat has been assigned. The admit card PDF is generating in the background.';
    nextAction = 'View card status';
    nextHref = '/portal/card';
    nextTone = 'warn';
  } else if (cardData?.status === 'READY' && !resultData) {
    nextTitle = 'Your admit card is ready';
    nextDesc = 'Download your current admit card PDF before the examination. Results will appear once published.';
    nextAction = 'View admit card';
    nextHref = '/portal/card';
    nextTone = 'ok';
  } else if (resultData) {
    nextTitle = 'Your result has been published';
    nextDesc = `Revision ${resultData.revisionNumber} is live. View your normalised marks, rank and any change explanation.`;
    nextAction = 'View result';
    nextHref = '/portal/result';
    nextTone = 'ok';
  }

  return (
    <div className="ph-stack">
      <div>
        <h1 className="ph-portal-h1">Welcome{profile?.fullName ? `, ${profile.fullName}` : ''}</h1>
        <p className="ph-portal-sub">
          Track each stage of your {BOARD_NAME} examination application from one place.
        </p>
      </div>

      <section className={`ph-next-card ph-next-card--${nextTone}`} aria-label="Recommended next action">
        <div className="ph-next-copy">
          <span className="ph-next-label">Next step</span>
          <h2>{nextTitle}</h2>
          <p>{nextDesc}</p>
        </div>
        <button type="button" className="ph-btn-primary" onClick={() => onNavigate(nextHref)}>
          {nextAction}
          <ArrowRightIcon size={15} />
        </button>
      </section>

      <div className="ph-status-list">
        <div className="ph-status-row" onClick={() => onNavigate('/portal/apply')}>
          <div>
            <strong>1. Application</strong>
            <span>
              {!app
                ? 'Not submitted yet'
                : reviewStatus === 'UNDER_REVIEW'
                  ? `Under review (${reviewRemainingSeconds}s remaining)`
                  : reviewStatus === 'ACTION_REQUIRED'
                    ? 'Action required'
                    : `Accepted (${appData?.review?.referenceNo || app.reference_no || app.candidate_id})`}
            </span>
          </div>
          <span className={`ph-badge ${reviewStatus === 'ACCEPTED' ? 'ph-badge--ok' : reviewStatus === 'UNDER_REVIEW' ? 'ph-badge--warn' : ''}`}>
            {!app ? 'Not started' : reviewStatus === 'UNDER_REVIEW' ? 'In review' : reviewStatus === 'ACTION_REQUIRED' ? 'Needs fix' : 'Accepted'}
          </span>
        </div>

        <div className="ph-status-row" onClick={() => onNavigate('/portal/pay')}>
          <div>
            <strong>2. Examination fee</strong>
            <span>
              {waiver
                ? 'Full fee waiver approved'
                : payment?.state === 'CAPTURED'
                  ? `Confirmed (Receipt ${payment.receipt_no})`
                  : paymentPending
                    ? "We're checking your payment"
                    : '₹500 simulated payment'}
            </span>
          </div>
          <span className={`ph-badge ${paidOrWaived ? 'ph-badge--ok' : paymentPending ? 'ph-badge--warn' : ''}`}>
            {waiver ? 'Waived' : payment?.state === 'CAPTURED' ? 'Paid' : paymentPending ? 'Pending' : 'Unpaid'}
          </span>
        </div>

        <div className="ph-status-row" onClick={() => onNavigate('/portal/card')}>
          <div>
            <strong>3. Exam centre and admit card</strong>
            <span>
              {cardData?.status === 'READY'
                ? `${cardData.allocation?.centre_name}, ${cardData.allocation?.shift_name || cardData.allocation?.shift_id}`
                : cardData?.status === 'PREPARING'
                  ? 'Seat assigned, preparing PDF'
                  : 'Pending allocation'}
            </span>
          </div>
          <span className={`ph-badge ${cardData?.status === 'READY' ? 'ph-badge--ok' : cardData?.status === 'PREPARING' ? 'ph-badge--warn' : ''}`}>
            {cardData?.status === 'READY' ? 'Ready' : cardData?.status === 'PREPARING' ? 'Preparing' : 'Waiting'}
          </span>
        </div>

        <div className="ph-status-row" onClick={() => onNavigate('/portal/result')}>
          <div>
            <strong>4. Published result</strong>
            <span>
              {resultData
                ? `Revision ${resultData.revisionNumber}, Normalised ${resultData.normalisedMarks?.toFixed(2)}`
                : 'Result not yet published'}
            </span>
          </div>
          <span className={`ph-badge ${resultData ? 'ph-badge--ok' : ''}`}>
            {resultData ? 'Published' : 'Not published'}
          </span>
        </div>
      </div>
    </div>
  );
}

function ProfileScreen({
  token,
  profile,
  onSaved,
  onError,
}: {
  token: string;
  profile: CandidateProfile | null;
  onSaved: (p: CandidateProfile) => void;
  onError: (msg: string) => void;
}) {
  const [fullName, setFullName] = useState(profile?.fullName || '');
  const [dob, setDob] = useState(profile?.dateOfBirth || '2000-01-15');
  const [phone, setPhone] = useState(profile?.phone || '');
  const [address, setAddress] = useState(profile?.addressLine || '');
  const [pref1, setPref1] = useState(profile?.districtPreferences?.[0] || DISTRICTS[0]);
  const [pref2, setPref2] = useState(profile?.districtPreferences?.[1] || DISTRICTS[1]);
  const [pref3, setPref3] = useState(profile?.districtPreferences?.[2] || DISTRICTS[2]);
  const [needsGroundFloor, setNeedsGroundFloor] = useState(Boolean(profile?.needsGroundFloor));
  const [needsScribe, setNeedsScribe] = useState(Boolean(profile?.needsScribe));
  const [saving, setSaving] = useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (new Set([pref1, pref2, pref3]).size !== 3) {
      onError('Choose three distinct districts.');
      return;
    }
    setSaving(true);
    const res = await apiFetch<{ profile: CandidateProfile; error?: { message?: string } }>('/api/profile', {
      method: 'PUT',
      token,
      body: JSON.stringify({
        fullName: fullName.trim(),
        dateOfBirth: dob,
        phone: phone.trim(),
        addressLine: address.trim(),
        districtPreferences: [pref1, pref2, pref3],
        needsGroundFloor,
        needsScribe,
      }),
    });
    setSaving(false);
    if (!res.ok) {
      onError(res.data?.error?.message || 'Unable to save profile.');
      return;
    }
    onSaved(res.data.profile);
  }

  return (
    <div className="ph-stack">
      <div>
        <h1 className="ph-portal-h1">Your profile</h1>
        <p className="ph-portal-sub">
          These details automatically prefill your examination application form.
        </p>
      </div>

      <form className="ph-panel ph-form" onSubmit={save}>
        <div className="ph-form-grid">
          <div className="ph-field">
            <label htmlFor="prof-name">Full name</label>
            <input id="prof-name" type="text" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
          </div>
          <div className="ph-field">
            <label htmlFor="prof-dob">Date of birth</label>
            <input id="prof-dob" type="date" value={dob} onChange={(e) => setDob(e.target.value)} required />
          </div>
          <div className="ph-field">
            <label htmlFor="prof-phone">Mobile number (optional)</label>
            <input id="prof-phone" type="text" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="10-digit fictional number" />
          </div>
          <div className="ph-field">
            <label htmlFor="prof-email">Account email</label>
            <input id="prof-email" type="text" value={profile?.email || ''} disabled />
          </div>
        </div>

        <div className="ph-field">
          <label htmlFor="prof-addr">Correspondence address (optional)</label>
          <input id="prof-addr" type="text" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="House no, street, city" />
        </div>

        <div className="ph-form-grid-3">
          {([
            ['First district choice', pref1, setPref1, 'prof-p1'],
            ['Second district choice', pref2, setPref2, 'prof-p2'],
            ['Third district choice', pref3, setPref3, 'prof-p3'],
          ] as const).map(([label, val, setter, id]) => (
            <div className="ph-field" key={id}>
              <label htmlFor={id}>{label}</label>
              <select id={id} value={val} onChange={(e) => setter(e.target.value)}>
                {DISTRICTS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
          ))}
        </div>

        <div className="ph-check-row">
          <label className="ph-check">
            <input type="checkbox" checked={needsGroundFloor} onChange={(e) => setNeedsGroundFloor(e.target.checked)} />
            <span>I need a ground-floor seat</span>
          </label>
          <label className="ph-check">
            <input type="checkbox" checked={needsScribe} onChange={(e) => setNeedsScribe(e.target.checked)} />
            <span>I need scribe assistance</span>
          </label>
        </div>

        <div>
          <button type="submit" className="ph-btn-primary" disabled={saving}>
            {saving ? 'Saving profile...' : 'Save profile'}
          </button>
        </div>
      </form>
    </div>
  );
}

function ApplyScreen({
  token,
  profile,
  exams,
  appData,
  reviewRemainingSeconds,
  onSubmitted,
  onError,
  onNavigate,
  onRefresh,
}: {
  token: string;
  profile: CandidateProfile | null;
  exams: ExamInfo[];
  appData: ApplicationResponse | null;
  reviewRemainingSeconds: number;
  onSubmitted: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
  onNavigate: (path: string) => void;
  onRefresh: () => void;
}) {
  const [examId, setExamId] = useState(exams[0]?.examId || DEFAULT_EXAM_ID);
  const [fullName, setFullName] = useState(profile?.fullName || '');
  const [dob, setDob] = useState(profile?.dateOfBirth || '2000-01-15');
  const [pref1, setPref1] = useState(profile?.districtPreferences?.[0] || DISTRICTS[0]);
  const [pref2, setPref2] = useState(profile?.districtPreferences?.[1] || DISTRICTS[1]);
  const [pref3, setPref3] = useState(profile?.districtPreferences?.[2] || DISTRICTS[2]);
  const [needsGroundFloor, setNeedsGroundFloor] = useState(Boolean(profile?.needsGroundFloor));
  const [needsScribe, setNeedsScribe] = useState(Boolean(profile?.needsScribe));
  const [photoBase64, setPhotoBase64] = useState<string>('');
  const [photoType, setPhotoType] = useState<string>('');
  const [photoLabel, setPhotoLabel] = useState<string>('Using generated sample photograph placeholder');
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const app = appData?.application;
  const reviewStatus = appData?.review?.reviewStatus || app?.review_status;

  function handlePhotoFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      onError('Photograph must be 2 MB or smaller.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      if (idx !== -1) {
        setPhotoBase64(result.slice(idx + 1));
        setPhotoType(file.type || 'image/png');
        setPhotoLabel(`Selected file: ${file.name}`);
      }
    };
    reader.readAsDataURL(file);
  }

  async function submitApplication(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    if (!fullName.trim() || fullName.trim().length < 2) {
      onError('Enter your full name.');
      return;
    }
    if (new Set([pref1, pref2, pref3]).size !== 3) {
      onError('Choose three distinct districts.');
      return;
    }
    if (!confirmed) {
      onError('Please confirm that you have reviewed your details before submitting.');
      return;
    }
    setSubmitting(true);
    const res = await apiFetch<{ message?: string; error?: { message?: string } }>('/api/applications/submit', {
      method: 'POST',
      token,
      body: JSON.stringify({
        examId,
        fullName: fullName.trim(),
        dateOfBirth: dob,
        districtPreferences: [pref1, pref2, pref3],
        needsGroundFloor,
        needsScribe,
        ...(photoBase64 ? { photoBase64, photoContentType: photoType } : {}),
      }),
    });
    setSubmitting(false);
    if (!res.ok) {
      onError(res.data?.error?.message || 'Unable to submit application.');
      return;
    }
    await onSubmitted(res.data?.message || 'Application submitted.');
  }

  if (app) {
    const refNo = appData?.review?.referenceNo || app.reference_no || app.candidate_id;
    return (
      <div className="ph-stack">
        <div>
          <h1 className="ph-portal-h1">Your application</h1>
          <p className="ph-portal-sub">Reference number: <strong>{refNo}</strong></p>
        </div>

        {reviewStatus === 'UNDER_REVIEW' ? (
          <div className="ph-next-card ph-next-card--warn">
            <div className="ph-next-copy">
              <span className="ph-next-label"><ClockIcon size={14} /> Local demo review (30 seconds)</span>
              <h2>Application under review</h2>
              <p>
                Time remaining: <strong>{reviewRemainingSeconds} second{reviewRemainingSeconds === 1 ? '' : 's'}</strong>.
                This deadline is stored on the server, so refreshing or signing out does not restart it. Eligibility is verified server-side after validation finishes.
              </p>
            </div>
            <button type="button" className="ph-btn-outline" onClick={onRefresh}>
              Refresh status
            </button>
          </div>
        ) : reviewStatus === 'ACTION_REQUIRED' ? (
          <div className="ph-next-card ph-next-card--warn">
            <div className="ph-next-copy">
              <span className="ph-next-label">Action required</span>
              <h2>Application details need correction</h2>
              <p>{appData?.review?.reviewNote || 'Check your profile details and contact support.'}</p>
            </div>
          </div>
        ) : (
          <div className="ph-next-card ph-next-card--ok">
            <div className="ph-next-copy">
              <span className="ph-next-label"><CheckCircleIcon size={14} /> Review complete</span>
              <h2>Accepted for fee payment</h2>
              <p>All application details passed validation. You can now proceed to the examination fee step.</p>
            </div>
            <button type="button" className="ph-btn-primary" onClick={() => onNavigate('/portal/pay')}>
              Proceed to fee payment
              <ArrowRightIcon size={15} />
            </button>
          </div>
        )}

        <div className="ph-panel">
          <h2 className="ph-panel-h2">Submitted details</h2>
          <dl className="ph-dl">
            <dt>Reference number</dt><dd>{refNo}</dd>
            <dt>Examination</dt><dd>{EXAM_TITLE}</dd>
            <dt>Full name</dt><dd>{app.full_name}</dd>
            <dt>Date of birth</dt><dd>{app.date_of_birth}</dd>
            <dt>District preferences</dt><dd>{app.pref_1}, {app.pref_2}, {app.pref_3}</dd>
            <dt>Accessibility</dt>
            <dd>
              {app.needs_ground_floor ? 'Ground floor requested' : 'Standard floor'},{' '}
              {app.needs_scribe ? 'Scribe requested' : 'No scribe'}
            </dd>
            <dt>Photograph version</dt><dd>Version {app.photo_version}</dd>
            <dt>Submitted at</dt><dd>{formatIst(app.submitted_at)}</dd>
          </dl>
        </div>
      </div>
    );
  }

  return (
    <div className="ph-stack">
      <div>
        <h1 className="ph-portal-h1">Apply for examination</h1>
        <p className="ph-portal-sub">
          {exams[0]?.registrationState === 'OPEN'
            ? `Registration is open until ${exams[0].registrationClosesIst}. Details from your profile prefill below; review and submit once.`
            : exams[0]
              ? `${exams[0].registrationLabel} (${exams[0].registrationOpensIst} to ${exams[0].registrationClosesIst}).`
              : 'Details from your profile are prefilled below.'}
        </p>
      </div>

      <form className="ph-panel ph-form" onSubmit={submitApplication}>
        <div className="ph-field">
          <label htmlFor="app-exam">Selected examination</label>
          <select id="app-exam" value={examId} onChange={(e) => setExamId(e.target.value)}>
            {(exams.length > 0 ? exams : [{ examId: DEFAULT_EXAM_ID, title: EXAM_TITLE, feeDisplay: '₹500' }]).map((ex) => (
              <option key={ex.examId} value={ex.examId}>
                {ex.title} (Fee: {ex.feeDisplay}, simulated)
              </option>
            ))}
          </select>
        </div>

        <div className="ph-form-grid">
          <div className="ph-field">
            <label htmlFor="app-name">Full name</label>
            <input id="app-name" type="text" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
          </div>
          <div className="ph-field">
            <label htmlFor="app-dob">Date of birth</label>
            <input id="app-dob" type="date" value={dob} onChange={(e) => setDob(e.target.value)} required />
          </div>
        </div>

        <div className="ph-form-grid-3">
          {([
            ['First district choice', pref1, setPref1, 'app-p1'],
            ['Second district choice', pref2, setPref2, 'app-p2'],
            ['Third district choice', pref3, setPref3, 'app-p3'],
          ] as const).map(([label, val, setter, id]) => (
            <div className="ph-field" key={id}>
              <label htmlFor={id}>{label}</label>
              <select id={id} value={val} onChange={(e) => setter(e.target.value)}>
                {DISTRICTS.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            </div>
          ))}
        </div>

        <div className="ph-check-row">
          <label className="ph-check">
            <input type="checkbox" checked={needsGroundFloor} onChange={(e) => setNeedsGroundFloor(e.target.checked)} />
            <span>Ground-floor seat required</span>
          </label>
          <label className="ph-check">
            <input type="checkbox" checked={needsScribe} onChange={(e) => setNeedsScribe(e.target.checked)} />
            <span>Scribe assistance required</span>
          </label>
        </div>

        <div className="ph-field">
          <label htmlFor="app-photo">Candidate photograph (optional, up to 2 MB)</label>
          <input id="app-photo" type="file" accept="image/png,image/jpeg,image/svg+xml" onChange={handlePhotoFile} />
          <small className="ph-hint">{photoLabel}</small>
        </div>

        <label className="ph-check ph-confirm-box">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span>I have reviewed these details and understand this starts a 30-second simulated verification review.</span>
        </label>

        <div>
          <button type="submit" className="ph-btn-primary" disabled={submitting}>
            {submitting ? 'Submitting...' : 'Submit application'}
          </button>
        </div>
      </form>
    </div>
  );
}

function PayScreen({
  token,
  candidateId,
  appData,
  reviewRemainingSeconds,
  onUpdated,
  onNavigate,
}: {
  token: string;
  candidateId: string;
  appData: ApplicationResponse | null;
  reviewRemainingSeconds: number;
  onUpdated: (kind: 'ok' | 'warn' | 'err', text: string) => Promise<void>;
  onNavigate: (path: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const app = appData?.application;
  const reviewStatus = appData?.review?.reviewStatus || app?.review_status;
  const payment = appData?.payment;
  const waiver = appData?.waiver;

  async function pay() {
    if (busy) return;
    setBusy(true);
    const res = await apiFetch<{ status?: string; message?: string; error?: { message?: string } }>(
      `/api/applications/${candidateId}/pay`,
      { method: 'POST', token, body: JSON.stringify({}) }
    );
    setBusy(false);
    if (res.status === 202) {
      await onUpdated('warn', res.data?.message || "We're checking your payment. Please do not pay again.");
      return;
    }
    if (!res.ok) {
      await onUpdated(res.status === 409 ? 'warn' : 'err', res.data?.error?.message || res.data?.message || 'Payment could not be completed.');
      return;
    }
    await onUpdated('ok', res.data?.message || 'Payment received.');
  }

  async function checkStatus() {
    if (!payment?.purpose_ref || busy) return;
    setBusy(true);
    const res = await apiFetch<{ message?: string; status?: string }>(
      `/api/payments/${encodeURIComponent(payment.purpose_ref)}/reconcile`,
      { method: 'POST', token, body: JSON.stringify({}) }
    );
    setBusy(false);
    await onUpdated(res.data?.status === 'CAPTURED' ? 'ok' : 'warn', res.data?.message || 'Payment status checked.');
  }

  const paid = payment?.state === 'CAPTURED' || Boolean(waiver);
  const pending = payment?.state === 'PENDING' || payment?.state === 'UNDER_REVIEW';

  return (
    <div className="ph-stack">
      <div>
        <h1 className="ph-portal-h1">Examination fee</h1>
        <p className="ph-portal-sub">
          <span className="ph-inline-tag">Simulated payment</span> No real money or card details are collected here.
        </p>
      </div>

      {!app ? (
        <div className="ph-panel">
          <p style={{ marginTop: 0 }}>Submit your application before paying the fee.</p>
          <button type="button" className="ph-btn-primary" onClick={() => onNavigate('/portal/apply')}>
            Go to application
          </button>
        </div>
      ) : reviewStatus === 'UNDER_REVIEW' ? (
        <div className="ph-next-card ph-next-card--warn">
          <div className="ph-next-copy">
            <span className="ph-next-label">Waiting for review</span>
            <h2>Fee payment is locked during review</h2>
            <p>
              About {reviewRemainingSeconds} second{reviewRemainingSeconds === 1 ? '' : 's'} remaining. Payment opens automatically once your application is accepted.
            </p>
          </div>
          <button type="button" className="ph-btn-outline" onClick={() => onNavigate('/portal/apply')}>
            View review status
          </button>
        </div>
      ) : paid ? (
        <div className="ph-next-card ph-next-card--ok">
          <div className="ph-next-copy">
            <span className="ph-next-label"><CheckCircleIcon size={14} /> Confirmed</span>
            <h2>{waiver ? 'Approved full fee waiver recorded' : 'Simulated payment received'}</h2>
            <p>
              {waiver
                ? `Waiver reference ${waiver.waiver_id}. No payment is required.`
                : `Receipt ${payment?.receipt_no || 'recorded'} for ₹500. Duplicate callbacks or retries cannot charge this application twice.`}
            </p>
          </div>
          <button type="button" className="ph-btn-primary" onClick={() => onNavigate('/portal/card')}>
            Go to centre & admit card
            <ArrowRightIcon size={15} />
          </button>
        </div>
      ) : pending ? (
        <div className="ph-next-card ph-next-card--warn">
          <div className="ph-next-copy">
            <span className="ph-next-label">Payment pending</span>
            <h2>We're checking your payment</h2>
            <p>
              Please do not pay again while the gateway confirmation is unresolved. Use the button below to reconcile the existing payment reference.
            </p>
          </div>
          <button type="button" className="ph-btn-primary" onClick={checkStatus} disabled={busy}>
            {busy ? 'Checking...' : 'Check payment status'}
          </button>
        </div>
      ) : (
        <div className="ph-panel">
          <h2 className="ph-panel-h2">Pay ₹500 examination fee</h2>
          <p style={{ color: '#425060', marginTop: 0 }}>
            One durable payment reference is tied to this application. Retries or timeouts never authorise a second debit while status is unresolved.
          </p>
          {payment?.state === 'FAILED' && (
            <div className="ph-alert ph-alert--err" style={{ marginBottom: 16 }}>
              Previous simulated attempt was declined. You may safely retry with the same payment reference.
            </div>
          )}
          <dl className="ph-dl" style={{ marginBottom: 20 }}>
            <dt>Application reference</dt><dd>{appData?.review?.referenceNo || app.reference_no || app.candidate_id}</dd>
            <dt>Amount</dt><dd>₹500 (Simulated payment)</dd>
            <dt>Status</dt><dd>{payment?.state || 'UNPAID'}</dd>
          </dl>
          <button type="button" className="ph-btn-primary" onClick={pay} disabled={busy}>
            {busy ? 'Processing simulated payment...' : 'Pay ₹500 (Simulated)'}
          </button>
        </div>
      )}
    </div>
  );
}

function CardScreen({
  candidateId,
  appData,
  cardData,
  onUpdated,
  onNavigate,
}: {
  token: string;
  candidateId: string;
  appData: ApplicationResponse | null;
  cardData: CardResponse | null;
  onUpdated: (kind: 'ok' | 'warn' | 'err', text: string) => Promise<void>;
  onNavigate: (path: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const paidOrWaived = appData?.payment?.state === 'CAPTURED' || Boolean(appData?.waiver);

  async function refreshStatus() {
    if (busy) return;
    setBusy(true);
    await onUpdated('ok', 'Checked latest centre allocation and admit card status from server.');
    setBusy(false);
  }

  return (
    <div className="ph-stack">
      <div>
        <h1 className="ph-portal-h1">Exam centre and admit card</h1>
        <p className="ph-portal-sub">
          Centre allocation is executed by the board based on district preference, application time, capacity and accessibility needs. Admit cards generate asynchronously afterwards.
        </p>
      </div>

      {!paidOrWaived ? (
        <div className="ph-panel">
          <p style={{ marginTop: 0 }}>Complete your examination fee payment first. Once your fee is confirmed, your eligible application enters the Examination Controller allocation batch.</p>
          <button type="button" className="ph-btn-primary" onClick={() => onNavigate('/portal/pay')}>
            Go to fee payment
          </button>
        </div>
      ) : cardData?.status === 'EXCEPTION' && cardData.exception ? (
        <div className="ph-next-card ph-next-card--warn">
          <div className="ph-next-copy">
            <span className="ph-next-label">Placement exception</span>
            <h2>Seat assignment requires controller review</h2>
            <p>
              {cardData.exception.reason_detail} ({cardData.exception.reason_code})
            </p>
          </div>
          <button type="button" className="ph-btn-outline" onClick={refreshStatus} disabled={busy}>
            Refresh status
          </button>
        </div>
      ) : !cardData?.allocation ? (
        <div className="ph-next-card ph-next-card--warn">
          <div className="ph-next-copy">
            <span className="ph-next-label">Waiting for board allocation</span>
            <h2>Your fee is confirmed; centre allocation has not run yet</h2>
            <p>
              The Examination Controller allocates exam centres by district preference and submission timestamp, then authorises admit card generation. Refresh here once the board publishes seat allotments.
            </p>
          </div>
          <button type="button" className="ph-btn-outline" onClick={refreshStatus} disabled={busy}>
            {busy ? 'Checking...' : 'Refresh status'}
          </button>
        </div>
      ) : (
        <div className="ph-stack">
          <div className={`ph-next-card ${cardData.card?.downloadReady ? 'ph-next-card--ok' : 'ph-next-card--warn'}`}>
            <div className="ph-next-copy">
              <span className="ph-next-label">
                {cardData.card?.downloadReady ? 'Admit card ready' : cardData.status === 'ALLOCATED_PENDING_AUTHORISATION' ? 'Seat assigned' : 'Generating PDF'}
              </span>
              <h2>{cardData.allocation.centre_name}</h2>
              <p>
                {cardData.allocation.district}. {cardData.allocation.shift_name || cardData.allocation.shift_id}
                {cardData.allocation.exam_date ? ` on ${cardData.allocation.exam_date}` : ''}
                {cardData.allocation.start_time_ist ? ` (${cardData.allocation.start_time_ist} to ${cardData.allocation.end_time_ist})` : ''}.
              </p>
            </div>
            {cardData.card?.downloadReady && cardData.card.downloadToken ? (
              <a
                className="ph-btn-primary"
                href={`/api/cards/${candidateId}/download?dl=${encodeURIComponent(cardData.card.downloadToken)}`}
                target="_blank"
                rel="noreferrer"
              >
                Download Admit Card PDF
              </a>
            ) : (
              <button type="button" className="ph-btn-outline" onClick={refreshStatus} disabled={busy}>
                Refresh status
              </button>
            )}
          </div>

          <div className="ph-panel">
            <h2 className="ph-panel-h2">Seat and card details</h2>
            <dl className="ph-dl">
              <dt>Centre</dt><dd>{cardData.allocation.centre_name} ({cardData.allocation.district})</dd>
              <dt>Date</dt><dd>{cardData.allocation.exam_date || 'See shift schedule'}</dd>
              <dt>Session</dt>
              <dd>
                {cardData.allocation.shift_name || cardData.allocation.shift_id}
                {cardData.allocation.start_time_ist ? ` (${cardData.allocation.start_time_ist} to ${cardData.allocation.end_time_ist})` : ''}
              </dd>
              <dt>Seat number</dt><dd>{cardData.allocation.seat_label} (Floor {cardData.allocation.floor})</dd>
              <dt>Scribe support</dt><dd>{cardData.allocation.scribe_allocated ? 'Allocated' : 'Not requested'}</dd>
              <dt>Card version</dt><dd>{cardData.card ? `v${cardData.card.issuanceVersion}` : 'Awaiting card issue'}</dd>
              <dt>QR verification code</dt><dd>{cardData.card?.qrToken || 'Available once issued'}</dd>
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}

function ResultScreen({
  token,
  candidateId,
  cardData,
  resultData,
  resultMsg,
  objections,
  onUpdated,
}: {
  token: string;
  candidateId: string;
  cardData: CardResponse | null;
  resultData: ResultResponse | null;
  resultMsg: string;
  objections: Array<Record<string, unknown>>;
  onUpdated: (kind: 'ok' | 'warn' | 'err', text: string) => Promise<void>;
}) {
  const [questionNo, setQuestionNo] = useState(5);
  const [suggestedAnswer, setSuggestedAnswer] = useState('B');
  const [rationale, setRationale] = useState('Answer key discrepancy submitted during review.');
  const [busy, setBusy] = useState(false);

  async function submitObjection(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const shiftId = cardData?.allocation?.shift_id || 'SHIFT-1';
    const paperId = shiftId === 'SHIFT-2' ? 'PAPER-S2' : shiftId === 'SHIFT-3' ? 'PAPER-S3' : 'PAPER-S1';
    const res = await apiFetch<{ error?: { message?: string } }>('/api/objections', {
      method: 'POST',
      token,
      body: JSON.stringify({
        candidateId,
        shiftId,
        paperId,
        questionNumber: questionNo,
        provisionalKeyVersion: 1,
        suggestedAnswer,
        rationale,
      }),
    });
    setBusy(false);
    if (!res.ok) {
      await onUpdated('err', res.data?.error?.message || 'Unable to submit objection.');
      return;
    }
    await onUpdated('ok', `Objection submitted for question ${questionNo} (₹100 simulated fee).`);
  }

  return (
    <div className="ph-stack">
      <div>
        <h1 className="ph-portal-h1">Result</h1>
        <p className="ph-portal-sub">
          <span className="ph-inline-tag">Sample result</span> Only one complete published revision is shown at a time.
        </p>
      </div>

      {!resultData ? (
        <div className="ph-panel">
          <h2 className="ph-panel-h2">Result not yet published</h2>
          <p style={{ color: '#425060', marginBottom: 8 }}>
            {resultMsg || 'Your official result is not yet published.'}
          </p>
          <p style={{ color: '#586676', fontSize: 14, marginBottom: 0 }}>
            Result publication schedule: <strong>To be announced</strong> (official results appear only after your paper OMR sheet is scanned, scored against the final key and released as a complete revision).
          </p>
        </div>
      ) : (
        <div className="ph-stack">
          <div className="ph-panel">
            <div className="ph-result-top">
              <span className="ph-badge ph-badge--ok">Published Revision {resultData.revisionNumber}</span>
              <span style={{ fontSize: 13.5, color: '#586575' }}>{formatIst(resultData.publishedAt)}</span>
            </div>
            <dl className="ph-dl" style={{ marginTop: 14 }}>
              <dt>Normalised mark</dt><dd><strong>{resultData.normalisedMarks?.toFixed(2)}</strong></dd>
              <dt>Raw mark</dt><dd>{resultData.rawMarks?.toFixed(2)} / 150.00</dd>
              <dt>Merit rank</dt><dd>#{resultData.rank}</dd>
              <dt>Wrong answers</dt><dd>{resultData.wrongCount}</dd>
              <dt>Selection status</dt>
              <dd>
                {resultData.selectedPostId
                  ? `${resultData.selectedPostId} (${resultData.selectedDepartmentId})`
                  : 'Outside current vacancy cut-off'}
              </dd>
            </dl>
          </div>

          <div className="ph-panel">
            <h2 className="ph-panel-h2">Why did my marks change?</h2>
            <p style={{ color: '#334152', marginTop: 0 }}>{resultData.explanation}</p>
            {resultData.priorNormalisedMarks !== null && resultData.priorNormalisedMarks !== undefined && (
              <dl className="ph-dl">
                <dt>Previous to current raw</dt>
                <dd>{resultData.priorRawMarks?.toFixed(2)} to {resultData.rawMarks?.toFixed(2)}</dd>
                <dt>Previous to current normalised</dt>
                <dd>{resultData.priorNormalisedMarks?.toFixed(2)} to {resultData.normalisedMarks?.toFixed(2)}</dd>
                <dt>Affected questions</dt>
                <dd>
                  {resultData.affectedQuestions && resultData.affectedQuestions.length > 0
                    ? resultData.affectedQuestions.map((q) => `Q${q}`).join(', ')
                    : 'Shift normalisation statistics update'}
                </dd>
              </dl>
            )}
          </div>

          <form className="ph-panel ph-form" onSubmit={submitObjection}>
            <h2 className="ph-panel-h2">Raise an answer key objection (₹100 simulated fee)</h2>
            <div className="ph-form-grid">
              <div className="ph-field">
                <label htmlFor="res-q">Question number (1 to 150)</label>
                <input id="res-q" type="number" min={1} max={150} value={questionNo} onChange={(e) => setQuestionNo(Number(e.target.value))} />
              </div>
              <div className="ph-field">
                <label htmlFor="res-ans">Suggested answer</label>
                <select id="res-ans" value={suggestedAnswer} onChange={(e) => setSuggestedAnswer(e.target.value)}>
                  <option value="A">Option A</option>
                  <option value="B">Option B</option>
                  <option value="C">Option C</option>
                  <option value="D">Option D</option>
                </select>
              </div>
            </div>
            <div className="ph-field">
              <label htmlFor="res-reason">Reason</label>
              <input id="res-reason" type="text" value={rationale} onChange={(e) => setRationale(e.target.value)} required />
            </div>
            <div>
              <button type="submit" className="ph-btn-outline" disabled={busy}>
                {busy ? 'Submitting...' : 'Submit simulated objection'}
              </button>
            </div>
            {objections.length > 0 && (
              <p className="ph-hint" style={{ marginTop: 10 }}>
                {objections.length} objection{objections.length === 1 ? '' : 's'} filed under this account.
              </p>
            )}
          </form>
        </div>
      )}
    </div>
  );
}
