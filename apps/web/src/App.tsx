import { useEffect, useState } from 'react';
import {
  BOARD_NAME,
  DEMO_ACCOUNTS,
  DISTRICTS,
  EXAM_TITLE,
  PORTAL_NAME,
  type DemoAccount,
  type Role,
} from '@pariksha/contracts';
import { apiFetch, formatIst } from './api';

interface SessionState {
  token: string;
  userId: string;
  role: Role;
  candidateId?: string;
  hubId?: string;
  departmentId?: string;
  label: string;
}

export function App() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [activeNav, setActiveNav] = useState<'HOME' | 'VERIFY'>('HOME');
  const [announcement, setAnnouncement] = useState<string>('');
  const [selectedDemoId, setSelectedDemoId] = useState<string>(DEMO_ACCOUNTS[0].userId);

  async function loginAs(userId: string) {
    const res = await apiFetch<{ token: string; session: SessionState }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
    if (res.ok) {
      const acc = DEMO_ACCOUNTS.find((a) => a.userId === userId);
      setSession({
        ...res.data.session,
        token: res.data.token,
        label: acc?.label || userId,
      });
      setActiveNav('HOME');
      setAnnouncement(`Signed in as ${acc?.label || userId}`);
    } else {
      setAnnouncement('Unable to sign in. Check that admissions service is running.');
    }
  }

  return (
    <div>
      <header className="global-nav">
        <div className="global-nav-inner">
          <div className="brand-mark">
            <span>{PORTAL_NAME}</span>
            <span className="brand-sub">{BOARD_NAME}</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-utility"
              onClick={() => setActiveNav(activeNav === 'VERIFY' ? 'HOME' : 'VERIFY')}
            >
              {activeNav === 'VERIFY' ? 'Back to Portal' : 'Public Verifier'}
            </button>
            <label htmlFor="demo-login-select" style={{ color: '#cccccc', fontSize: 12, fontWeight: 400 }}>
              Fixture account
            </label>
            <select
              id="demo-login-select"
              value={selectedDemoId}
              onChange={(e) => setSelectedDemoId(e.target.value)}
              style={{ width: 'auto', padding: '5px 10px', fontSize: 13, borderRadius: 8 }}
            >
              {DEMO_ACCOUNTS.map((acc: DemoAccount) => (
                <option key={acc.userId} value={acc.userId}>
                  {acc.label}
                </option>
              ))}
            </select>
            <button type="button" className="btn-utility" onClick={() => void loginAs(selectedDemoId)}>
              Sign in
            </button>
          </div>
        </div>
      </header>

      <nav className="sub-nav" aria-label="Workspace navigation">
        <div className="sub-nav-inner">
          <h1 className="sub-nav-title">
            {activeNav === 'VERIFY'
              ? 'Public Card & Selection Verifier'
              : session
                ? session.role === 'CANDIDATE'
                  ? `Candidate Portal · ${session.candidateId}`
                  : `Staff Workspace · ${session.role}`
                : EXAM_TITLE}
          </h1>
          <div className="sub-nav-links">
            <span className="muted tabular">All times in IST</span>
            {session && (
              <span className="status-tag">
                Role: {session.role}
                {session.candidateId ? ` (${session.candidateId})` : ''}
                {session.hubId ? ` (${session.hubId})` : ''}
                {session.departmentId ? ` (${session.departmentId})` : ''}
              </span>
            )}
            {session && (
              <button type="button" className="btn-pearl" onClick={() => setSession(null)}>
                Sign out
              </button>
            )}
          </div>
        </div>
      </nav>

      <div className="sr-only" aria-live="polite" style={{ position: 'absolute', left: -9999 }}>
        {announcement}
      </div>

      {activeNav === 'VERIFY' ? (
        <PublicVerifierView />
      ) : !session ? (
        <LandingView onLogin={loginAs} onOpenVerifier={() => setActiveNav('VERIFY')} />
      ) : session.role === 'CANDIDATE' ? (
        <CandidatePortal session={session} announce={setAnnouncement} />
      ) : (
        <StaffWorkspace session={session} announce={setAnnouncement} />
      )}

      <footer className="footer">
        <div className="container" style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <span>
            {PORTAL_NAME} · {BOARD_NAME} (Fictional demonstration dataset · Local simulated gateways)
          </span>
          <span>Scheduled Result Window: 20 Dec 2026, 05:00 PM IST</span>
        </div>
      </footer>
    </div>
  );
}

function LandingView({
  onLogin,
  onOpenVerifier,
}: {
  onLogin: (userId: string) => void;
  onOpenVerifier: () => void;
}) {
  const [releaseStatus, setReleaseStatus] = useState<{
    published?: boolean;
    status?: string;
    message?: string;
    currentRevisionNumber?: number;
    publishedAt?: string;
    scheduledReleaseIst?: string;
  } | null>(null);

  useEffect(() => {
    void apiFetch<typeof releaseStatus>('/api/results/status').then((r) => {
      if (r.ok) setReleaseStatus(r.data);
    });
  }, []);

  return (
    <main>
      <section className="page-section page-section--white">
        <div className="container">
          <h1>{EXAM_TITLE}</h1>
          <p className="muted" style={{ maxWidth: 720 }}>
            Official candidate and operations portal for the Saptagiri State Recruitment Board. Select a local
            fixture account below to inspect the candidate journey, seating allocation, scan review, answer key
            revisions, or public QR verification.
          </p>

          <div className="status-banner" style={{ marginTop: 24 }}>
            <div>
              <strong>Public Result Status:</strong>{' '}
              {releaseStatus?.published
                ? `Revision ${releaseStatus.currentRevisionNumber} published on ${formatIst(releaseStatus.publishedAt)}.`
                : releaseStatus?.message || 'Results are awaiting publication gate verification.'}
            </div>
            <button type="button" className="btn-pill btn-pill--secondary" onClick={onOpenVerifier}>
              Verify Card or Selection QR
            </button>
          </div>
        </div>
      </section>

      <section className="page-section page-section--parchment">
        <div className="container">
          <h2>Local Fixture Accounts</h2>
          <div className="card-grid">
            {DEMO_ACCOUNTS.map((acc) => (
              <div key={acc.userId} className="utility-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span className="status-tag">{acc.role}</span>
                  <span className="muted tabular">{acc.candidateId || acc.hubId || acc.departmentId || ''}</span>
                </div>
                <h3>{acc.label}</h3>
                <p className="muted" style={{ marginBottom: 16 }}>
                  {acc.description}
                </p>
                <button type="button" className="btn-pill" onClick={() => onLogin(acc.userId)}>
                  Open as {acc.role}
                </button>
              </div>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}

function CandidatePortal({
  session,
  announce,
}: {
  session: SessionState;
  announce: (msg: string) => void;
}) {
  const candidateId = session.candidateId!;
  const [loading, setLoading] = useState(true);
  const [appData, setAppData] = useState<{
    application?: {
      candidate_id: string;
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
    };
    payment?: {
      purpose_ref: string;
      state: string;
      amount_paise: number;
      receipt_no: string | null;
      captured_at: string | null;
      reconcile_note: string | null;
    } | null;
    waiver?: { waiver_id: string; reason: string; approved_at: string } | null;
  } | null>(null);

  const [cardData, setCardData] = useState<{
    status: string;
    message: string;
    allocation?: {
      centre_name: string;
      centre_id: string;
      district: string;
      shift_id: string;
      seat_label: string;
      floor: number;
      scribe_allocated: boolean;
      assignment_version: number;
    } | null;
    card?: {
      cardId: string;
      issuanceVersion: number;
      photoVersion: number;
      qrToken: string;
      issuedAt?: string;
      downloadReady: boolean;
    } | null;
    exception?: { reason_code: string; reason_detail: string } | null;
  } | null>(null);

  const [resultData, setResultData] = useState<{
    revisionNumber?: number;
    publishedAt?: string;
    revisionReason?: string;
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
  } | null>(null);

  const [resultUnavailableMsg, setResultUnavailableMsg] = useState<string>('');
  const [objections, setObjections] = useState<Array<Record<string, unknown>>>([]);
  const [objQuestion, setObjQuestion] = useState(5);
  const [objSuggestion, setObjSuggestion] = useState('B');
  const [objRationale, setObjRationale] = useState('Textual answer key discrepancy in Question 5.');
  const [actionMsg, setActionMsg] = useState<string>('');

  // Editable preferences form for unpaid/draft or updates
  const [pref1, setPref1] = useState<string>(DISTRICTS[0]);
  const [pref2, setPref2] = useState<string>(DISTRICTS[1]);
  const [pref3, setPref3] = useState<string>(DISTRICTS[2]);

  async function loadAll() {
    setLoading(true);
    const [aRes, cRes, rRes, oRes] = await Promise.all([
      apiFetch<NonNullable<typeof appData>>(`/api/applications/${candidateId}`, { token: session.token }),
      apiFetch<NonNullable<typeof cardData>>(`/api/cards/${candidateId}`, { token: session.token }),
      apiFetch<NonNullable<typeof resultData> & { error?: { message: string } }>(
        `/api/results/candidate/${candidateId}`,
        { token: session.token }
      ),
      apiFetch<{ objections: Array<Record<string, unknown>> }>('/api/objections', { token: session.token }),
    ]);

    if (aRes.ok && aRes.data.application) {
      setAppData(aRes.data);
      setPref1(aRes.data.application.pref_1);
      setPref2(aRes.data.application.pref_2);
      setPref3(aRes.data.application.pref_3);
    } else {
      setAppData(null);
    }

    if (cRes.ok) setCardData(cRes.data);
    if (rRes.ok) {
      setResultData(rRes.data);
      setResultUnavailableMsg('');
    } else {
      setResultData(null);
      setResultUnavailableMsg(rRes.data?.error?.message || 'Results are not yet published.');
    }
    if (oRes.ok) setObjections(oRes.data.objections || []);
    setLoading(false);
  }

  useEffect(() => {
    void loadAll();
  }, [candidateId]);

  async function handleSavePreferences() {
    const a = appData?.application;
    if (!a) return;
    const res = await apiFetch('/api/applications', {
      method: 'POST',
      token: session.token,
      body: JSON.stringify({
        candidateId,
        fullName: a.full_name,
        dateOfBirth: a.date_of_birth,
        districtPreferences: [pref1, pref2, pref3],
        needsGroundFloor: a.needs_ground_floor,
        needsScribe: a.needs_scribe,
      }),
    });
    if (res.ok) {
      setActionMsg('District preferences saved.');
      announce('District preferences saved.');
      await loadAll();
    } else {
      setActionMsg('Failed to save preferences (ensure 3 distinct districts).');
    }
  }

  async function handleUploadPhoto() {
    const res = await apiFetch<{ photoVersion: number }>(`/api/applications/${candidateId}/photo`, {
      method: 'POST',
      token: session.token,
      body: JSON.stringify({}),
    });
    if (res.ok) {
      setActionMsg(`Photo updated to version v${res.data.photoVersion}. Urgent card reissue triggered if allocated.`);
      announce(`Photo updated to v${res.data.photoVersion}`);
      await loadAll();
    }
  }

  async function handlePayFee() {
    const res = await apiFetch<{ status?: string; message?: string; error?: { message: string } }>(
      `/api/applications/${candidateId}/pay`,
      { method: 'POST', token: session.token, body: JSON.stringify({}) }
    );
    const msg = res.data?.message || res.data?.error?.message || 'Payment request processed.';
    setActionMsg(msg);
    announce(msg);
    await loadAll();
  }

  async function handleReconcilePayment() {
    if (!appData?.payment?.purpose_ref) return;
    const res = await apiFetch<{ message?: string }>(
      `/api/payments/${encodeURIComponent(appData.payment.purpose_ref)}/reconcile`,
      { method: 'POST', token: session.token, body: JSON.stringify({}) }
    );
    const msg = res.data?.message || 'Payment reconciliation checked.';
    setActionMsg(msg);
    announce(msg);
    await loadAll();
  }

  async function handleSubmitObjection() {
    const res = await apiFetch<{ error?: { message: string } }>('/api/objections', {
      method: 'POST',
      token: session.token,
      body: JSON.stringify({
        candidateId,
        shiftId: cardData?.allocation?.shift_id || 'SHIFT-1',
        paperId:
          cardData?.allocation?.shift_id === 'SHIFT-2'
            ? 'PAPER-S2'
            : cardData?.allocation?.shift_id === 'SHIFT-3'
              ? 'PAPER-S3'
              : 'PAPER-S1',
        questionNumber: objQuestion,
        provisionalKeyVersion: 1,
        suggestedAnswer: objSuggestion,
        rationale: objRationale,
      }),
    });
    if (res.ok) {
      setActionMsg(`Objection submitted for Question ${objQuestion} (₹100 fee captured).`);
      await loadAll();
    } else {
      setActionMsg(res.data?.error?.message || 'Objection submission failed.');
    }
  }

  if (loading) {
    return (
      <section className="page-section page-section--white">
        <div className="container">
          <p>Loading candidate record...</p>
        </div>
      </section>
    );
  }

  const app = appData?.application;
  const payment = appData?.payment;
  const waiver = appData?.waiver;

  // Single clear status banner + next action
  let bannerClass = 'status-banner';
  let statusHeading = 'Application in Draft';
  let statusBody = 'Upload an eligible photo and complete the ₹500 fee payment.';

  if (waiver) {
    bannerClass = 'status-banner status-banner--ok';
    statusHeading = 'Verified Full Fee Waiver Applied';
    statusBody = 'Your application is eligible under an approved fee waiver.';
  } else if (payment?.state === 'PENDING' || payment?.state === 'UNDER_REVIEW') {
    bannerClass = 'status-banner status-banner--warn';
    statusHeading = 'Payment Verification Pending';
    statusBody = 'We are checking your payment. Please do not pay again.';
  } else if (payment?.state === 'CAPTURED') {
    bannerClass = 'status-banner status-banner--ok';
    statusHeading = 'Payment Received';
    statusBody = 'Payment received. Your application is complete.';
  }

  const paymentUnresolved = payment?.state === 'PENDING' || payment?.state === 'UNDER_REVIEW';
  const paymentPaidOrWaived = payment?.state === 'CAPTURED' || Boolean(waiver);

  return (
    <main>
      <section className="page-section page-section--white">
        <div className="container">
          {actionMsg && (
            <div className="status-banner" style={{ marginBottom: 16 }}>
              <span>{actionMsg}</span>
              <button type="button" className="btn-pearl" onClick={() => setActionMsg('')}>
                Dismiss
              </button>
            </div>
          )}

          <div className={bannerClass} style={{ marginBottom: 24 }}>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, textTransform: 'uppercase', marginBottom: 4 }}>
                Current Status · {statusHeading}
              </div>
              <div style={{ fontSize: 20, fontWeight: 600 }}>{statusBody}</div>
              {cardData && (
                <div style={{ marginTop: 6, fontSize: 15 }}>
                  Admit card status: <strong>{cardData.message}</strong>
                </div>
              )}
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {!paymentPaidOrWaived && !paymentUnresolved && (
                <button type="button" className="btn-pill" onClick={handlePayFee} disabled={(app?.photo_version || 0) < 1}>
                  Pay ₹500 Exam Fee
                </button>
              )}
              {paymentUnresolved && (
                <button type="button" className="btn-pill" onClick={handleReconcilePayment}>
                  Check Payment Status
                </button>
              )}
              {cardData?.card?.downloadReady && (
                <a
                  className="btn-pill"
                  href={`/api/cards/${candidateId}/download?token=${encodeURIComponent(session.token)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  Download Admit Card PDF (v{cardData.card.issuanceVersion})
                </a>
              )}
            </div>
          </div>

          <div className="card-grid">
            <div className="utility-card">
              <h2>Application & Preferences</h2>
              {app ? (
                <div>
                  <div className="kv-list" style={{ marginBottom: 16 }}>
                    <span className="kv-key">Candidate ID</span>
                    <span className="tabular">{app.candidate_id}</span>
                    <span className="kv-key">Full Name</span>
                    <span>{app.full_name}</span>
                    <span className="kv-key">Photo Version</span>
                    <span className="tabular">v{app.photo_version}</span>
                    <span className="kv-key">Accommodation</span>
                    <span>
                      {app.needs_ground_floor ? 'Ground floor required' : 'Standard floor'} ·{' '}
                      {app.needs_scribe ? 'Scribe approved' : 'No scribe'}
                    </span>
                    <span className="kv-key">Submitted</span>
                    <span className="tabular">{formatIst(app.submitted_at)}</span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginBottom: 12 }}>
                    {[
                      ['Pref 1', pref1, setPref1],
                      ['Pref 2', pref2, setPref2],
                      ['Pref 3', pref3, setPref3],
                    ].map(([lbl, val, setter]) => (
                      <div key={String(lbl)} className="form-row" style={{ marginBottom: 0 }}>
                        <label>{String(lbl)}</label>
                        <select
                          value={String(val)}
                          onChange={(e) => (setter as (v: string) => void)(e.target.value)}
                        >
                          {DISTRICTS.map((d) => (
                            <option key={d} value={d}>
                              {d}
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button type="button" className="btn-pearl" onClick={handleSavePreferences}>
                      Save District Preferences
                    </button>
                    <button type="button" className="btn-pearl" onClick={handleUploadPhoto}>
                      Upload New Photo Version
                    </button>
                  </div>
                </div>
              ) : (
                <p className="muted">No application record found for {candidateId}.</p>
              )}
            </div>

            <div className="utility-card">
              <h2>Fee Receipt & Admit Card</h2>
              <div className="kv-list" style={{ marginBottom: 16 }}>
                <span className="kv-key">Payment State</span>
                <span>
                  <span className={`status-tag ${payment?.state === 'CAPTURED' || waiver ? 'status-tag--ok' : paymentUnresolved ? 'status-tag--warn' : ''}`}>
                    {waiver ? 'WAIVED' : payment?.state || 'UNPAID'}
                  </span>
                </span>
                <span className="kv-key">Receipt Reference</span>
                <span className="tabular">{payment?.receipt_no || waiver?.waiver_id || 'Pending'}</span>
                <span className="kv-key">Exam Centre</span>
                <span>
                  {cardData?.allocation
                    ? `${cardData.allocation.centre_name} (${cardData.allocation.district})`
                    : 'Not allotted yet'}
                </span>
                <span className="kv-key">Shift & Seat</span>
                <span className="tabular">
                  {cardData?.allocation
                    ? `${cardData.allocation.shift_id} · Seat ${cardData.allocation.seat_label} (Floor ${cardData.allocation.floor})`
                    : 'Pending'}
                </span>
                <span className="kv-key">QR Reference</span>
                <span className="tabular">{cardData?.card?.qrToken || 'Pending issuance'}</span>
              </div>
              {cardData?.exception && (
                <div className="status-banner status-banner--err">
                  <div>
                    <strong>Placement Exception ({cardData.exception.reason_code}):</strong>{' '}
                    {cardData.exception.reason_detail}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="page-section page-section--parchment">
        <div className="container">
          <h2>Published Result & Explanation</h2>
          {resultData ? (
            <div className="card-grid">
              <div className="utility-card">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
                  <span className="status-tag status-tag--ok">Revision {resultData.revisionNumber}</span>
                  <span className="muted tabular">{formatIst(resultData.publishedAt)}</span>
                </div>
                <div className="kv-list">
                  <span className="kv-key">Normalised Mark</span>
                  <span className="tabular" style={{ fontSize: 24, fontWeight: 600 }}>
                    {resultData.normalisedMarks?.toFixed(2)}
                  </span>
                  <span className="kv-key">Raw Mark</span>
                  <span className="tabular">{resultData.rawMarks?.toFixed(2)} / 150.00</span>
                  <span className="kv-key">State Merit Rank</span>
                  <span className="tabular">#{resultData.rank}</span>
                  <span className="kv-key">Wrong Answers</span>
                  <span className="tabular">{resultData.wrongCount}</span>
                  <span className="kv-key">Post Allocation</span>
                  <span>
                    {resultData.selectedPostId
                      ? `${resultData.selectedPostId} (${resultData.selectedDepartmentId}) · Token: ${resultData.selectionToken}`
                      : 'Outside current vacancy cut-off'}
                  </span>
                </div>
              </div>

              <div className="utility-card">
                <h3>Why did my marks change?</h3>
                <p style={{ marginTop: 0 }}>{resultData.explanation}</p>
                {resultData.priorNormalisedMarks !== null && resultData.priorNormalisedMarks !== undefined && (
                  <div className="kv-list" style={{ marginBottom: 12 }}>
                    <span className="kv-key">Prior Raw → Current</span>
                    <span className="tabular">
                      {resultData.priorRawMarks?.toFixed(2)} → {resultData.rawMarks?.toFixed(2)}
                    </span>
                    <span className="kv-key">Prior Norm → Current</span>
                    <span className="tabular">
                      {resultData.priorNormalisedMarks?.toFixed(2)} → {resultData.normalisedMarks?.toFixed(2)}
                    </span>
                    <span className="kv-key">Affected Questions</span>
                    <span className="tabular">
                      {resultData.affectedQuestions && resultData.affectedQuestions.length > 0
                        ? resultData.affectedQuestions.map((q) => `Q${q}`).join(', ')
                        : 'Shift normalisation update only'}
                    </span>
                  </div>
                )}
                {resultData.timeline && resultData.timeline.length > 1 && (
                  <div className="muted">
                    <strong>Revision history:</strong>{' '}
                    {resultData.timeline
                      .map((t) => `Rev ${t.revisionNumber}: ${t.normalisedMarks.toFixed(2)} (Rank #${t.rank})`)
                      .join(' · ')}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="utility-card">
              <p className="muted" style={{ margin: 0 }}>
                {resultUnavailableMsg || 'No published results available yet.'}
              </p>
            </div>
          )}
        </div>
      </section>

      <section className="page-section page-section--white">
        <div className="container">
          <h2>Answer Key Objections (₹100 per question)</h2>
          <div className="card-grid">
            <div className="utility-card">
              <h3>Submit Objection</h3>
              <div className="form-row">
                <label htmlFor="obj-q">Question Number (1–150)</label>
                <input
                  id="obj-q"
                  type="number"
                  min={1}
                  max={150}
                  value={objQuestion}
                  onChange={(e) => setObjQuestion(Number(e.target.value))}
                />
              </div>
              <div className="form-row">
                <label htmlFor="obj-ans">Suggested Correct Option</label>
                <select id="obj-ans" value={objSuggestion} onChange={(e) => setObjSuggestion(e.target.value)}>
                  <option value="A">A</option>
                  <option value="B">B</option>
                  <option value="C">C</option>
                  <option value="D">D</option>
                  <option value="DROPPED">Drop Question</option>
                </select>
              </div>
              <div className="form-row">
                <label htmlFor="obj-rat">Academic Rationale</label>
                <input
                  id="obj-rat"
                  type="text"
                  value={objRationale}
                  onChange={(e) => setObjRationale(e.target.value)}
                />
              </div>
              <button type="button" className="btn-pill" onClick={handleSubmitObjection}>
                Submit Objection & Pay ₹100
              </button>
            </div>

            <div className="utility-card">
              <h3>Your Submitted Objections</h3>
              {objections.length === 0 ? (
                <p className="muted">No objections filed yet.</p>
              ) : (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Question</th>
                        <th>Decision</th>
                        <th>Refund</th>
                      </tr>
                    </thead>
                    <tbody>
                      {objections.map((o) => (
                        <tr key={String(o.objection_id)}>
                          <td className="tabular">
                            {String(o.paper_id)} Q{String(o.question_number)} (Key v{String(o.provisional_key_version)})
                          </td>
                          <td>
                            <span className="status-tag">{String(o.adjudication_status)}</span>
                            <div className="muted">{String(o.adjudicator_reason || '')}</div>
                          </td>
                          <td>{String(o.refund_status)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}

function StaffWorkspace({
  session,
  announce,
}: {
  session: SessionState;
  announce: (msg: string) => void;
}) {
  const defaultTab =
    session.role === 'SCAN_HUB' || session.role === 'REVIEWER'
      ? 'SCANS'
      : session.role === 'EXPERT' || session.role === 'PUBLISHER' || session.role === 'DEPARTMENT'
        ? 'SCORING'
        : session.role === 'HELPDESK'
          ? 'HELPDESK'
          : 'ALLOCATION';

  const [tab, setTab] = useState<'APPLICANTS' | 'ALLOCATION' | 'SCANS' | 'SCORING' | 'HELPDESK'>(defaultTab);
  const [apps, setApps] = useState<Array<Record<string, unknown>>>([]);
  const [allocOverview, setAllocOverview] = useState<Record<string, unknown> | null>(null);
  const [scansOverview, setScansOverview] = useState<Record<string, unknown> | null>(null);
  const [scoringOverview, setScoringOverview] = useState<Record<string, unknown> | null>(null);
  const [deptUpdates, setDeptUpdates] = useState<Array<Record<string, unknown>>>([]);
  const [feedback, setFeedback] = useState<string>('');
  const [cancelReason, setCancelReason] = useState('District collectorate requisitioned hall for emergency relief');
  const [pubReason, setPubReason] = useState('Final verified revision release');
  const [helpCandidateId, setHelpCandidateId] = useState('CAND-1001');
  const [helpInfo, setHelpInfo] = useState<Record<string, unknown> | null>(null);
  const [traceId, setTraceId] = useState('');
  const [traceResult, setTraceResult] = useState<unknown>(null);

  async function refresh() {
    if (['CONTROLLER', 'HELPDESK', 'PUBLISHER'].includes(session.role)) {
      const a = await apiFetch<{ applications: Array<Record<string, unknown>> }>('/api/applications', {
        token: session.token,
      });
      if (a.ok) setApps(a.data.applications || []);

      const al = await apiFetch<Record<string, unknown>>('/api/allocation/overview', { token: session.token });
      if (al.ok) setAllocOverview(al.data);
    }
    if (['SCAN_HUB', 'REVIEWER', 'CONTROLLER', 'PUBLISHER'].includes(session.role)) {
      const sc = await apiFetch<Record<string, unknown>>('/api/scans/overview', { token: session.token });
      if (sc.ok) setScansOverview(sc.data);
    }
    if (['EXPERT', 'PUBLISHER', 'CONTROLLER', 'REVIEWER', 'HELPDESK'].includes(session.role)) {
      const so = await apiFetch<Record<string, unknown>>('/api/scoring/overview', { token: session.token });
      if (so.ok) setScoringOverview(so.data);
    }
    if (session.role === 'DEPARTMENT' && session.departmentId) {
      const du = await apiFetch<{ updates: Array<Record<string, unknown>> }>(
        `/api/departments/${session.departmentId}/updates?cursor=0`,
        { token: session.token }
      );
      if (du.ok) setDeptUpdates(du.data.updates || []);
    }
  }

  useEffect(() => {
    void refresh();
  }, [session.userId]);

  async function runControllerAction(url: string, body: unknown, okMsg: string) {
    const res = await apiFetch<{ error?: { message: string } }>(url, {
      method: 'POST',
      token: session.token,
      body: JSON.stringify(body),
    });
    const msg = res.ok ? okMsg : res.data?.error?.message || `Action failed (${res.status})`;
    setFeedback(msg);
    announce(msg);
    await refresh();
  }

  async function inspectHelpdeskCandidate() {
    const [a, c, r] = await Promise.all([
      apiFetch(`/api/applications/${helpCandidateId}`, { token: session.token }),
      apiFetch(`/api/cards/${helpCandidateId}`, { token: session.token }),
      apiFetch(`/api/results/candidate/${helpCandidateId}`, { token: session.token }),
    ]);
    setHelpInfo({
      application: a.ok ? a.data : { error: a.data },
      card: c.ok ? c.data : { error: c.data },
      result: r.ok ? r.data : { error: r.data },
    });
  }

  async function lookupTrace() {
    if (!traceId.trim()) return;
    const [adm, alloc, sco] = await Promise.all([
      apiFetch(`/api/applications/../trace/${encodeURIComponent(traceId)}`, { token: session.token }).catch(() => null),
      apiFetch(`/api/allocation/../trace/${encodeURIComponent(traceId)}`, { token: session.token }).catch(() => null),
      apiFetch(`/api/scoring/../trace/${encodeURIComponent(traceId)}`, { token: session.token }).catch(() => null),
    ]);
    setTraceResult({ adm, alloc, sco });
  }

  const cardStats = (allocOverview?.cardStats as Record<string, number>) || {};
  const gate = (scoringOverview?.gate as { ready: boolean; holdReasons: string[]; acceptedSheetCount: number }) || null;
  const reviews = (scansOverview?.reviews as Array<Record<string, unknown>>) || [];
  const batches = (scansOverview?.batches as Array<Record<string, unknown>>) || [];

  return (
    <main className="page-section page-section--white">
      <div className="container">
        {feedback && (
          <div className="status-banner" style={{ marginBottom: 16 }}>
            <span>{feedback}</span>
            <button type="button" className="btn-pearl" onClick={() => setFeedback('')}>
              Dismiss
            </button>
          </div>
        )}

        <div className="tabs-bar" role="tablist">
          {(['APPLICANTS', 'ALLOCATION', 'SCANS', 'SCORING', 'HELPDESK'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              className={`btn-pearl ${tab === t ? 'btn-pearl--active' : ''}`}
              onClick={() => setTab(t)}
            >
              {t === 'APPLICANTS'
                ? 'Applicants & Money'
                : t === 'ALLOCATION'
                  ? 'Allocation & Cards'
                  : t === 'SCANS'
                    ? 'Scans & Review'
                    : t === 'SCORING'
                      ? 'Keys, Release & Depts'
                      : 'Helpdesk & Trace'}
            </button>
          ))}
          <button type="button" className="btn-pearl" onClick={() => void refresh()}>
            Refresh Queues
          </button>
        </div>

        {tab === 'APPLICANTS' && (
          <div className="utility-card">
            <h2>Applicant Ledger ({apps.length})</h2>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Candidate</th>
                    <th>District Preferences</th>
                    <th>Accommodation</th>
                    <th>Status</th>
                    <th>Payment</th>
                  </tr>
                </thead>
                <tbody>
                  {apps.map((a) => (
                    <tr key={String(a.candidateId)}>
                      <td className="tabular">
                        <strong>{String(a.candidateId)}</strong> · {String(a.fullName)}
                      </td>
                      <td>{(a.districtPreferences as string[]).join(' → ')}</td>
                      <td>
                        {a.needsGroundFloor ? 'Ground floor ' : ''}
                        {a.needsScribe ? 'Scribe' : !a.needsGroundFloor ? 'None' : ''}
                      </td>
                      <td>
                        <span className="status-tag">{String(a.status)}</span>
                      </td>
                      <td>{String(a.paymentState)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'ALLOCATION' && (
          <div>
            <div className="card-grid" style={{ marginBottom: 20 }}>
              <div className="utility-card">
                <h3>Allocation & Bulk Cards</h3>
                <div className="kv-list" style={{ marginBottom: 14 }}>
                  <span className="kv-key">Eligible Candidates</span>
                  <span className="tabular">{String(allocOverview?.eligibleCount ?? 0)}</span>
                  <span className="kv-key">Active Assigned</span>
                  <span className="tabular">{String(allocOverview?.assignedCount ?? 0)}</span>
                  <span className="kv-key">Exceptions</span>
                  <span className="tabular">{String(allocOverview?.exceptionCount ?? 0)}</span>
                  <span className="kv-key">Cards Issued / Queued</span>
                  <span className="tabular">
                    {cardStats.ISSUED || 0} issued · {cardStats.QUEUED || 0} waiting · {cardStats.SUPERSEDED || 0} superseded
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn-pearl"
                    onClick={() => runControllerAction('/api/allocation/freeze-snapshot', {}, 'Snapshot frozen.')}
                  >
                    1. Freeze Input Snapshot
                  </button>
                  <button
                    type="button"
                    className="btn-pill"
                    onClick={() => runControllerAction('/api/allocation/run', {}, 'Allocation executed.')}
                  >
                    2. Run Deterministic Allocation
                  </button>
                  <button
                    type="button"
                    className="btn-pill btn-pill--secondary"
                    onClick={() =>
                      runControllerAction('/api/allocation/cards/authorise', {}, 'Card generation jobs enqueued.')
                    }
                  >
                    3. Authorise Card Issue
                  </button>
                </div>
              </div>

              <div className="utility-card">
                <h3>Centres & Emergency Cancellation</h3>
                <div className="form-row">
                  <label htmlFor="cancel-reason">Mandatory Cancellation Reason</label>
                  <input
                    id="cancel-reason"
                    type="text"
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                  />
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Centre</th>
                        <th>District</th>
                        <th>Status</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {((allocOverview?.centres as Array<Record<string, unknown>>) || []).map((c) => (
                        <tr key={String(c.centre_id)}>
                          <td className="tabular">
                            {String(c.centre_id)} · {String(c.name)}
                          </td>
                          <td>{String(c.district)}</td>
                          <td>{c.cancelled ? 'CANCELLED' : 'ACTIVE'}</td>
                          <td>
                            {!c.cancelled && session.role === 'CONTROLLER' && (
                              <button
                                type="button"
                                className="btn-pearl"
                                onClick={() =>
                                  runControllerAction(
                                    `/api/allocation/centres/${String(c.centre_id)}/cancel`,
                                    { reason: cancelReason },
                                    `Centre ${String(c.centre_id)} cancelled with targeted reissue.`
                                  )
                                }
                              >
                                Cancel & Reissue
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === 'SCANS' && (
          <div className="card-grid">
            <div className="utility-card">
              <h3>Scan Batches ({batches.length})</h3>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Batch ID</th>
                      <th>Hub</th>
                      <th>Parts</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {batches.map((b) => (
                      <tr key={String(b.batch_id)}>
                        <td className="tabular">{String(b.batch_id)}</td>
                        <td>{String(b.hub_id)}</td>
                        <td className="tabular">{String(b.total_parts)}</td>
                        <td>
                          <span className="status-tag">{String(b.status)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="utility-card">
              <h3>Quarantine & Sheet Review ({reviews.filter((r) => r.status === 'PENDING').length} pending)</h3>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Review ID</th>
                      <th>Candidate / Issue</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reviews.map((r) => (
                      <tr key={String(r.review_id)}>
                        <td className="tabular">{String(r.review_id)}</td>
                        <td>
                          <strong>{String(r.candidate_id || 'Unknown')}</strong> · {String(r.issue_type)}
                          <div className="muted">{String(r.detail)}</div>
                        </td>
                        <td>{String(r.status)}</td>
                        <td>
                          {r.status === 'PENDING' && ['REVIEWER', 'CONTROLLER'].includes(session.role) && (
                            <button
                              type="button"
                              className="btn-pearl"
                              onClick={() =>
                                runControllerAction(
                                  `/api/reviews/${String(r.review_id)}/resolve`,
                                  {
                                    decision: 'ACCEPT',
                                    reason: 'Manually verified original scan image in review queue.',
                                  },
                                  `Resolved ${String(r.review_id)}`
                                )
                              }
                            >
                              Resolve & Accept
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {tab === 'SCORING' && (
          <div className="card-grid">
            <div className="utility-card">
              <h3>Publication Completeness Gate</h3>
              {gate ? (
                <div>
                  <div className={`status-banner ${gate.ready ? 'status-banner--ok' : 'status-banner--warn'}`} style={{ marginBottom: 14 }}>
                    <div>
                      <strong>{gate.ready ? 'Gate Ready to Publish' : 'Publication Held'}</strong>
                      <div>Accepted sheets: {gate.acceptedSheetCount}</div>
                      {!gate.ready && (
                        <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                          {gate.holdReasons.map((h) => (
                            <li key={h}>{h}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                  <div className="form-row">
                    <label htmlFor="pub-reason">Public Revision Reason</label>
                    <input
                      id="pub-reason"
                      type="text"
                      value={pubReason}
                      onChange={(e) => setPubReason(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="btn-pill"
                      onClick={() =>
                        runControllerAction(
                          '/api/publication/release',
                          { reason: pubReason },
                          'Result revision published.'
                        )
                      }
                    >
                      Publish Revision
                    </button>
                    <button
                      type="button"
                      className="btn-pearl"
                      onClick={() =>
                        runControllerAction('/api/notifications/dispatch', {}, 'Notifications dispatched.')
                      }
                    >
                      Send Result Notifications
                    </button>
                  </div>
                </div>
              ) : (
                <p className="muted">Switch to Publisher, Expert, or Controller to view release gates.</p>
              )}
            </div>

            <div className="utility-card">
              <h3>Published Revisions & Department Updates</h3>
              {((scoringOverview?.revisions as Array<Record<string, unknown>>) || []).map((rev) => (
                <div key={String(rev.revision_number)} style={{ padding: '10px 0', borderBottom: '1px solid var(--hairline)' }}>
                  <strong>Revision {String(rev.revision_number)}</strong> · {String(rev.reason)}
                  <div className="muted tabular">
                    Published {formatIst(String(rev.published_at))} · Digest {String(rev.merit_digest).slice(0, 12)}...
                  </div>
                </div>
              ))}
              {deptUpdates.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <h4>Department Cursor Feed ({session.departmentId})</h4>
                  {deptUpdates.map((u) => (
                    <div key={String(u.eventId)} className="muted tabular">
                      Seq #{String(u.seqId)} · Rev {String(u.revisionNumber)} · {String(u.eventId)}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'HELPDESK' && (
          <div className="card-grid">
            <div className="utility-card">
              <h3>Helpdesk Candidate Lookup</h3>
              <p className="muted">
                Restricted view: shows status and score explanation without unrestricted photo downloads or finance controls.
              </p>
              <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                <input
                  type="text"
                  value={helpCandidateId}
                  onChange={(e) => setHelpCandidateId(e.target.value)}
                  aria-label="Candidate ID"
                />
                <button type="button" className="btn-pill" onClick={inspectHelpdeskCandidate}>
                  Lookup
                </button>
              </div>
              {helpInfo && (
                <pre style={{ fontSize: 12, overflow: 'auto', background: 'var(--canvas-parchment)', padding: 12, borderRadius: 8 }}>
                  {JSON.stringify(helpInfo, null, 2)}
                </pre>
              )}
            </div>

            <div className="utility-card">
              <h3>Correlation ID Trace</h3>
              <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                <input
                  type="text"
                  placeholder="corr-..."
                  value={traceId}
                  onChange={(e) => setTraceId(e.target.value)}
                  aria-label="Correlation ID"
                />
                <button type="button" className="btn-pearl" onClick={lookupTrace}>
                  Trace
                </button>
              </div>
              {traceResult !== null && (
                <pre style={{ fontSize: 12, overflow: 'auto', background: 'var(--canvas-parchment)', padding: 12, borderRadius: 8 }}>
                  {JSON.stringify(traceResult, null, 2)}
                </pre>
              )}
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

function PublicVerifierView() {
  const [qrToken, setQrToken] = useState('');
  const [selToken, setSelToken] = useState('');
  const [qrRes, setQrRes] = useState<Record<string, unknown> | null>(null);
  const [selRes, setSelRes] = useState<Record<string, unknown> | null>(null);

  async function verifyQr() {
    if (!qrToken.trim()) return;
    const r = await apiFetch<Record<string, unknown>>(`/api/public/verify/${encodeURIComponent(qrToken.trim())}`);
    setQrRes(r.data);
  }

  async function verifySelection() {
    if (!selToken.trim()) return;
    const r = await apiFetch<Record<string, unknown>>(`/api/public/selection/${encodeURIComponent(selToken.trim())}`);
    setSelRes(r.data);
  }

  return (
    <main className="page-section page-section--white">
      <div className="container">
        <p className="muted" style={{ maxWidth: 680 }}>
          Verify whether an admit card QR token or department selection token is current under active server state.
          Personal details are never exposed on public verification routes.
        </p>
        <div className="card-grid" style={{ marginTop: 20 }}>
          <div className="utility-card">
            <h2>Admit Card QR Verification</h2>
            <div className="form-row">
              <label htmlFor="qr-input">Opaque QR Reference</label>
              <input
                id="qr-input"
                type="text"
                placeholder="QR-..."
                value={qrToken}
                onChange={(e) => setQrToken(e.target.value)}
              />
            </div>
            <button type="button" className="btn-pill" onClick={verifyQr}>
              Verify Admit Card
            </button>
            {qrRes && (
              <div className={`status-banner ${qrRes.valid ? 'status-banner--ok' : 'status-banner--err'}`} style={{ marginTop: 16 }}>
                <div>
                  <strong>{String(qrRes.status)}</strong> — {String(qrRes.message)}
                  {Boolean(qrRes.centreName) && (
                    <div className="muted">
                      Centre: {String(qrRes.centreName)} · {String(qrRes.shiftName)}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="utility-card">
            <h2>Selection Record Verification</h2>
            <div className="form-row">
              <label htmlFor="sel-input">Opaque Selection Reference</label>
              <input
                id="sel-input"
                type="text"
                placeholder="SEL-..."
                value={selToken}
                onChange={(e) => setSelToken(e.target.value)}
              />
            </div>
            <button type="button" className="btn-pill" onClick={verifySelection}>
              Verify Selection
            </button>
            {selRes && (
              <div className={`status-banner ${selRes.valid ? 'status-banner--ok' : 'status-banner--err'}`} style={{ marginTop: 16 }}>
                <div>
                  <strong>{String(selRes.status)}</strong> — {String(selRes.message)}
                  {Boolean(selRes.postId) && (
                    <div className="muted">
                      Post: {String(selRes.postId)} · Department: {String(selRes.departmentId)} · Revision{' '}
                      {String(selRes.revisionNumber)}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}
