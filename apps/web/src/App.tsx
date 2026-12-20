import { useEffect, useState } from 'react';
import {
  BOARD_NAME,
  DEMO_ACCOUNTS,
  EXAM_TITLE,
  PORTAL_NAME,
  type DemoAccount,
} from '@pariksha/contracts';
import { apiFetch, formatIst } from './api';
import { createDemoFixtureSession } from './demo-store';
import { AuthPage, type CandidateProfile, type CandidateSessionPayload } from './components/AuthPages';
import { CandidatePortalApp, type CandidatePortalSession } from './components/CandidatePortalApp';
import { HelpPage } from './components/HelpPage';
import { HomePage } from './components/HomePage';
import { BrandCrest } from './components/Icons';
import {
  CandidatePortal,
  PublicVerifierView,
  StaffWorkspace,
  type SessionState,
} from './components/LegacyConsole';
import { NotificationPage } from './components/NotificationPage';
import { ScenarioLab } from './components/ScenarioLab';
import type { ExamInfo, ExamsApiPayload, ReleaseStatusPayload } from './types/exam';

type ParsedRoute =
  | { area: 'home' }
  | { area: 'notification' }
  | { area: 'help' }
  | { area: 'verify' }
  | { area: 'signin' }
  | { area: 'signup' }
  | { area: 'portal'; subRoute: 'dashboard' | 'profile' | 'apply' | 'pay' | 'card' | 'result' }
  | { area: 'tech'; scenarioId: number | null; mode: 'lab' | 'console' };

function parseRoute(pathname: string, search: string): ParsedRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/notification') return { area: 'notification' };
  if (clean === '/help') return { area: 'help' };
  if (clean === '/verify') return { area: 'verify' };
  if (clean === '/signin' || clean === '/login' || clean === '/candidate-demo') return { area: 'signin' };
  if (clean === '/signup' || clean === '/register') return { area: 'signup' };
  if (clean === '/portal') return { area: 'portal', subRoute: 'dashboard' };
  if (clean === '/portal/profile') return { area: 'portal', subRoute: 'profile' };
  if (clean === '/portal/apply') return { area: 'portal', subRoute: 'apply' };
  if (clean === '/portal/pay') return { area: 'portal', subRoute: 'pay' };
  if (clean === '/portal/card') return { area: 'portal', subRoute: 'card' };
  if (clean === '/portal/result') return { area: 'portal', subRoute: 'result' };

  if (clean === '/demo' || clean === '/technical-demo') {
    const params = new URLSearchParams(search);
    const mode = params.get('tab') === 'console' ? 'console' : 'lab';
    return { area: 'tech', scenarioId: 4, mode };
  }
  const techMatch = clean.match(/^\/technical-demo\/(\d+)$/);
  if (techMatch) {
    const id = Number(techMatch[1]);
    return { area: 'tech', scenarioId: Number.isFinite(id) && id >= 1 && id <= 19 ? id : 4, mode: 'lab' };
  }
  return { area: 'home' };
}

function getSafeNextPath(search: string): string | null {
  const next = new URLSearchParams(search).get('next');
  if (!next || !next.startsWith('/')) return null;
  if (next.startsWith('//')) return null;
  return next;
}

export function App() {
  const [pathname, setPathname] = useState<string>(() => window.location.pathname);
  const [search, setSearch] = useState<string>(() => window.location.search);
  const [announcement, setAnnouncement] = useState<string>('');

  // Shared public exam & release status from authoritative backend APIs
  const [activeExam, setActiveExam] = useState<ExamInfo | null>(null);
  const [serverNowIst, setServerNowIst] = useState<string>('');
  const [globalReleaseStatus, setGlobalReleaseStatus] = useState<ReleaseStatusPayload | null>(null);

  // Private candidate account session (real email + password, HttpOnly cookie + optional Bearer)
  const [authChecked, setAuthChecked] = useState(false);
  const [candidateSession, setCandidateSession] = useState<CandidatePortalSession | null>(null);
  const [candidateProfile, setCandidateProfile] = useState<CandidateProfile | null>(null);
  const [hasExistingApp, setHasExistingApp] = useState(false);
  const [resumePath, setResumePath] = useState<string>('/portal/apply');

  // Separate technical demo fixture session (kept strictly inside /technical-demo)
  const [demoSession, setDemoSession] = useState<SessionState | null>(null);
  const [demoVerifyOpen, setDemoVerifyOpen] = useState(false);
  const [selectedDemoId, setSelectedDemoId] = useState<string>(DEMO_ACCOUNTS[0].userId);

  const route = parseRoute(pathname, search);

  function navigate(path: string, replace = false) {
    const url = new URL(path, window.location.origin);
    if (replace) {
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    } else {
      window.history.pushState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
    setPathname(url.pathname);
    setSearch(url.search);
    if (url.hash) {
      const targetId = url.hash.slice(1);
      window.setTimeout(() => {
        document.getElementById(targetId)?.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    } else {
      window.scrollTo({ top: 0 });
    }
  }

  useEffect(() => {
    const onPop = () => {
      setPathname(window.location.pathname);
      setSearch(window.location.search);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  async function refreshPublicExamData() {
    const [exRes, relRes] = await Promise.all([
      apiFetch<ExamsApiPayload>('/api/exams'),
      apiFetch<ReleaseStatusPayload>('/api/results/status'),
    ]);
    if (exRes.ok && exRes.data.exams?.length > 0) {
      setActiveExam(exRes.data.exams[0]);
      setServerNowIst(exRes.data.serverNowIst || '');
    }
    if (relRes.ok) {
      setGlobalReleaseStatus(relRes.data);
    }
  }

  async function computeCandidateResumeState(cand: CandidatePortalSession) {
    const [appRes, cardRes, resRes] = await Promise.all([
      apiFetch<{
        application?: { review_status?: string };
        review?: { reviewStatus?: string };
        payment?: { state?: string } | null;
        waiver?: unknown;
      }>(`/api/applications/${cand.candidateId}`, { token: cand.token }),
      apiFetch<{ status?: string }>(`/api/cards/${cand.candidateId}`, { token: cand.token }),
      apiFetch(`/api/results/candidate/${cand.candidateId}`, { token: cand.token }),
    ]);

    if (!appRes.ok || !appRes.data.application) {
      setHasExistingApp(false);
      setResumePath(`/portal/apply?exam=${encodeURIComponent(activeExam?.examId || 'SSRB-CET-2026')}`);
      return;
    }

    setHasExistingApp(true);
    const revStatus = appRes.data.review?.reviewStatus || appRes.data.application.review_status;
    const paid = appRes.data.payment?.state === 'CAPTURED' || Boolean(appRes.data.waiver);

    if (resRes.ok) {
      setResumePath('/portal/result');
    } else if (paid) {
      if (cardRes.ok && cardRes.data.status) {
        setResumePath('/portal/card');
      } else {
        setResumePath('/portal/card');
      }
    } else if (revStatus === 'ACCEPTED') {
      setResumePath('/portal/pay');
    } else {
      setResumePath('/portal/apply');
    }
  }

  // Restore real candidate session cookie on load
  useEffect(() => {
    const storedToken = sessionStorage.getItem('ph_cand_token') || '';
    void apiFetch<{
      session: { userId: string; role: string; candidateId?: string; email?: string };
      profile: CandidateProfile | null;
    }>('/api/auth/me', storedToken ? { token: storedToken } : {}).then(async (res) => {
      if (res.ok && res.data.session?.role === 'CANDIDATE' && res.data.session.candidateId) {
        const s: CandidatePortalSession = {
          token: storedToken,
          userId: res.data.session.userId,
          candidateId: res.data.session.candidateId,
          email: res.data.session.email,
        };
        setCandidateSession(s);
        setCandidateProfile(res.data.profile);
        await computeCandidateResumeState(s);
      } else {
        sessionStorage.removeItem('ph_cand_token');
        setCandidateSession(null);
        setCandidateProfile(null);
        setHasExistingApp(false);
      }
      setAuthChecked(true);
    });
  }, []);

  useEffect(() => {
    void refreshPublicExamData();
    if (candidateSession) {
      void computeCandidateResumeState(candidateSession);
    }
  }, [pathname, demoSession?.userId]);

  // Normalize old /demo or /candidate-demo URLs cleanly
  useEffect(() => {
    const clean = pathname.replace(/\/+$/, '') || '/';
    if (clean === '/demo') {
      navigate('/technical-demo', true);
    } else if (clean === '/candidate-demo') {
      navigate('/signin', true);
    }
  }, [pathname]);

  // Redirect unauthenticated visits to /portal/* -> /signin?next=<requested path>
  useEffect(() => {
    if (authChecked && route.area === 'portal' && !candidateSession) {
      const target = `${pathname}${search}`;
      navigate(`/signin?next=${encodeURIComponent(target)}`, true);
    }
  }, [authChecked, route.area, candidateSession, pathname, search]);

  async function handleCandidateAuthenticated(payload: CandidateSessionPayload, nextPath?: string | null) {
    sessionStorage.setItem('ph_cand_token', payload.token);
    const s: CandidatePortalSession = {
      token: payload.token,
      userId: payload.session.userId,
      candidateId: payload.session.candidateId,
      email: payload.session.email,
    };
    setCandidateSession(s);
    setCandidateProfile(payload.profile);
    await computeCandidateResumeState(s);
    setAnnouncement('Signed in to your candidate portal.');
    navigate(nextPath || '/portal');
  }

  async function handleCandidateSignOut() {
    const token = candidateSession?.token || '';
    await apiFetch('/api/auth/signout', { method: 'POST', token });
    sessionStorage.removeItem('ph_cand_token');
    setCandidateSession(null);
    setCandidateProfile(null);
    setHasExistingApp(false);
    setResumePath('/portal/apply');
    setAnnouncement('Signed out.');
    navigate('/');
  }

  async function loginDemoFixture(userId: string, redirectPath?: string | null) {
    const res = await apiFetch<{ token: string; session: SessionState }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
    const acc = DEMO_ACCOUNTS.find((a) => a.userId === userId);
    if (res.ok && res.data?.session) {
      setDemoSession({
        ...res.data.session,
        token: res.data.token,
        label: acc?.label || userId,
      });
      setDemoVerifyOpen(false);
      setAnnouncement(`Signed in as ${acc?.label || userId}`);
      navigate(redirectPath || '/technical-demo?tab=console');
      return;
    }

    const fallback = createDemoFixtureSession(userId);
    if (fallback) {
      setDemoSession({
        ...fallback.session,
        token: fallback.token,
        label: acc?.label || userId,
      });
      setDemoVerifyOpen(false);
      setAnnouncement(`Signed in to preview demo as ${acc?.label || userId}`);
      navigate(redirectPath || '/technical-demo?tab=console');
    } else {
      setAnnouncement('Unable to sign in. Check that admissions service is running.');
    }
  }

  const isAuthenticated = Boolean(candidateSession);
  const safeNext = getSafeNextPath(search);

  return (
    <>
      <div className="sr-only" aria-live="polite" style={{ position: 'absolute', left: -9999 }}>
        {announcement}
      </div>

      {route.area === 'home' && (
        <HomePage
          exam={activeExam}
          serverNowIst={serverNowIst}
          releaseStatus={globalReleaseStatus}
          isAuthenticated={isAuthenticated}
          hasExistingApplication={hasExistingApp}
          resumePath={resumePath}
          onNavigate={navigate}
        />
      )}

      {route.area === 'notification' && (
        <NotificationPage
          exam={activeExam}
          serverNowIst={serverNowIst}
          isAuthenticated={isAuthenticated}
          hasExistingApplication={hasExistingApp}
          resumePath={resumePath}
          onNavigate={navigate}
        />
      )}

      {route.area === 'help' && (
        <HelpPage isAuthenticated={isAuthenticated} onNavigate={navigate} />
      )}

      {route.area === 'signin' && (
        <AuthPage
          mode="signin"
          nextPath={safeNext}
          onAuthenticated={(p, nxt) => void handleCandidateAuthenticated(p, nxt)}
          onDemoRoleLogin={(uid, nxt) => void loginDemoFixture(uid, nxt)}
          onNavigate={navigate}
        />
      )}

      {route.area === 'signup' && (
        <AuthPage
          mode="signup"
          nextPath={safeNext}
          onAuthenticated={(p, nxt) => void handleCandidateAuthenticated(p, nxt)}
          onDemoRoleLogin={(uid, nxt) => void loginDemoFixture(uid, nxt)}
          onNavigate={navigate}
        />
      )}

      {route.area === 'portal' && (
        !authChecked ? (
          <div className="ph-site" style={{ padding: 48, textAlign: 'center', color: '#586575' }}>
            Checking your session...
          </div>
        ) : candidateSession ? (
          <CandidatePortalApp
            session={candidateSession}
            initialProfile={candidateProfile}
            subRoute={route.subRoute}
            onNavigate={navigate}
            onSignOut={() => void handleCandidateSignOut()}
            announce={setAnnouncement}
          />
        ) : null
      )}

      {route.area === 'verify' && (
        <div className="ph-site" style={{ display: 'flex', flexDirection: 'column', minHeight: '100vh' }}>
          <header className="ph-subbar">
            <div className="ph-wrap ph-subbar-inner">
              <a
                href="/"
                className="ph-brand"
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/');
                }}
              >
                <BrandCrest />
                <span className="ph-brand-name">{PORTAL_NAME}</span>
              </a>
              <nav className="ph-subbar-nav" aria-label="Verification navigation">
                <a href="/" onClick={(e) => { e.preventDefault(); navigate('/'); }}>Home</a>
                <a href="/notification" onClick={(e) => { e.preventDefault(); navigate('/notification'); }}>Notification</a>
                <a href="/help" onClick={(e) => { e.preventDefault(); navigate('/help'); }}>Candidate help</a>
                <a
                  href={isAuthenticated ? resumePath : '/signin'}
                  className="ph-nav-cta"
                  onClick={(e) => { e.preventDefault(); navigate(isAuthenticated ? resumePath : '/signin'); }}
                >
                  {isAuthenticated ? 'Portal' : 'Sign in'}
                </a>
              </nav>
            </div>
          </header>
          <div style={{ flex: 1 }}>
            <PublicVerifierView />
          </div>
          <footer className="ph-footer">
            <div className="ph-wrap ph-footer-bottom" style={{ borderTop: 'none', paddingTop: 0 }}>
              <span>{PORTAL_NAME}, {BOARD_NAME}. Public verification never displays personal details.</span>
              <a href="/technical-demo" className="ph-footer-discreet" onClick={(e) => { e.preventDefault(); navigate('/technical-demo'); }}>
                Technical demo
              </a>
            </div>
          </footer>
        </div>
      )}

      {route.area === 'tech' && (
        <div className="ph-tech-shell">
          <header className="global-nav">
            <div className="global-nav-inner">
              <a
                href="/"
                className="brand-mark"
                style={{ textDecoration: 'none' }}
                onClick={(e) => {
                  e.preventDefault();
                  navigate('/');
                }}
              >
                <span>{PORTAL_NAME}</span>
                <span className="brand-sub">Technical demo</span>
              </a>

              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button type="button" className="btn-utility" onClick={() => navigate('/')}>
                  Public Home
                </button>
                <button
                  type="button"
                  className="btn-utility"
                  onClick={() => navigate('/technical-demo')}
                >
                  Scenario Lab
                </button>
                <button
                  type="button"
                  className="btn-utility"
                  onClick={() => navigate('/technical-demo?tab=console')}
                >
                  Role Console
                </button>
                <select
                  aria-label="Fixture account"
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
                <button type="button" className="btn-utility" onClick={() => void loginDemoFixture(selectedDemoId)}>
                  Sign in fixture
                </button>
              </div>
            </div>
          </header>

          <nav className="sub-nav" aria-label="Technical demo navigation">
            <div className="sub-nav-inner">
              <h1 className="sub-nav-title">
                {route.mode === 'lab'
                  ? 'Technical Scenario Lab'
                  : demoVerifyOpen
                    ? 'Public Card & Selection Verifier'
                    : demoSession
                      ? demoSession.role === 'CANDIDATE'
                        ? `Fixture Candidate (${demoSession.candidateId})`
                        : `Staff Workspace (${demoSession.role})`
                      : 'Role Demo Console'}
              </h1>
              <div className="sub-nav-links">
                <span className="muted tabular">
                  {globalReleaseStatus?.published
                    ? `Rev ${globalReleaseStatus.currentRevisionNumber} published ${formatIst(globalReleaseStatus.publishedAt)}`
                    : globalReleaseStatus?.scheduledReleaseAt
                      ? `Scheduled ${formatIst(globalReleaseStatus.scheduledReleaseAt)}`
                      : 'Release pending'}
                </span>
                {route.mode === 'console' && demoSession && (
                  <button type="button" className="btn-pearl" onClick={() => setDemoSession(null)}>
                    Switch fixture
                  </button>
                )}
              </div>
            </div>
          </nav>

          {route.mode === 'lab' ? (
            <main className="ph-lab-main">
              <div className="ph-wrap">
                <p className="ph-lab-intro">
                  Inspect each of the 19 fault and correctness scenarios individually, control the local cluster clock, or trace correlation IDs across services. Scenario 4 and Scenario 11 run independently of the candidate walkthrough.
                </p>
                <ScenarioLab
                  selectedId={route.scenarioId || 4}
                  onSelectScenario={(id) => navigate(`/technical-demo/${id}`)}
                />
              </div>
            </main>
          ) : demoVerifyOpen ? (
            <PublicVerifierView />
          ) : !demoSession ? (
            <main>
              <section className="page-section page-section--white">
                <div className="container">
                  <div className="status-banner">
                    <div>
                      <strong>{EXAM_TITLE}:</strong>{' '}
                      {globalReleaseStatus?.published
                        ? `Revision ${globalReleaseStatus.currentRevisionNumber} published on ${formatIst(globalReleaseStatus.publishedAt)}${globalReleaseStatus.isDemoSeed ? ' (Demo seed data)' : ''}.`
                        : globalReleaseStatus?.message || 'Results are awaiting publication gate verification.'}
                    </div>
                    <button type="button" className="btn-pill btn-pill--secondary" onClick={() => setDemoVerifyOpen(true)}>
                      Verify Card or Selection QR
                    </button>
                  </div>
                </div>
              </section>

              <section className="page-section page-section--parchment">
                <div className="container">
                  <h2>Local Fixture Accounts</h2>
                  <p className="muted" style={{ marginTop: 0 }}>
                    Use staff roles below (Controller, Scanning Hub, Expert, Publisher) to run board allocation, scan ingestion, answer key revisions and result publication for registered or seeded candidates.
                  </p>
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
                        <button type="button" className="btn-pill" onClick={() => void loginDemoFixture(acc.userId)}>
                          Open as {acc.role}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
            </main>
          ) : demoSession.role === 'CANDIDATE' ? (
            <CandidatePortal session={demoSession} announce={setAnnouncement} />
          ) : (
            <StaffWorkspace session={demoSession} announce={setAnnouncement} />
          )}

          <footer className="footer">
            <div className="container" style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
              <span>{PORTAL_NAME}, {BOARD_NAME} (Technical demonstration console, fictional dataset)</span>
              <a
                href="/"
                style={{ color: '#334152' }}
                onClick={(e) => { e.preventDefault(); navigate('/'); }}
              >
                Return to public home page
              </a>
            </div>
          </footer>
        </div>
      )}
    </>
  );
}
