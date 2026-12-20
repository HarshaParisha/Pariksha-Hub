import { useState } from 'react';
import { BOARD_NAME, DEMO_ACCOUNTS, PORTAL_NAME, type DemoAccount } from '@pariksha/contracts';
import { apiFetch } from '../api';
import { createDemoFixtureSession } from '../demo-store';
import { BrandCrest, LockIcon } from './Icons';

export interface CandidateProfile {
  userId: string;
  candidateId: string;
  email: string;
  fullName: string;
  dateOfBirth: string;
  phone: string;
  addressLine: string;
  districtPreferences: [string, string, string] | string[];
  needsGroundFloor: boolean;
  needsScribe: boolean;
  updatedAt?: string;
}

export interface CandidateSessionPayload {
  token: string;
  session: {
    userId: string;
    role: 'CANDIDATE';
    candidateId: string;
    sessionId?: string;
    email?: string;
  };
  profile: CandidateProfile;
}

interface AuthPageProps {
  mode: 'signin' | 'signup';
  nextPath?: string | null;
  onAuthenticated: (payload: CandidateSessionPayload, nextPath?: string | null) => void;
  onDemoRoleLogin: (userId: string, nextPath?: string | null) => void;
  onNavigate: (path: string) => void;
}

const CANDIDATE_DEMO_EMAILS: Record<string, string> = {
  'cand-user-01': 'aarav.kulkarni@example.test',
  'cand-user-02': 'meera.deshmukh@example.test',
  'cand-user-03': 'karthik.rao@example.test',
};

export function AuthPage({ mode, nextPath, onAuthenticated, onDemoRoleLogin, onNavigate }: AuthPageProps) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [busyRoleId, setBusyRoleId] = useState<string | null>(null);

  const candidateDemos = DEMO_ACCOUNTS.filter((a) => a.role === 'CANDIDATE');
  const staffDemos = DEMO_ACCOUNTS.filter((a) => a.role !== 'CANDIDATE');

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (mode === 'signup' && fullName.trim().length < 2) {
      setError('Enter your full name.');
      return;
    }
    if (!email.trim() || !email.includes('@')) {
      setError('Enter a valid email address.');
      return;
    }
    if (mode === 'signup' && password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (mode === 'signin' && !password) {
      setError('Enter your password.');
      return;
    }

    setBusy(true);
    const endpoint = mode === 'signup' ? '/api/auth/register' : '/api/auth/signin';
    const body =
      mode === 'signup'
        ? { fullName: fullName.trim(), email: email.trim(), password }
        : { email: email.trim(), password };
    const res = await apiFetch<CandidateSessionPayload & { error?: { message?: string } }>(endpoint, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    setBusy(false);

    if (!res.ok) {
      setError(
        res.data?.error?.message ||
          'Unable to continue. You can also sign in immediately using any demo role on the right.'
      );
      return;
    }
    onAuthenticated(res.data, nextPath);
  }

  async function handleQuickRole(acc: DemoAccount) {
    setError('');
    setBusyRoleId(acc.userId);

    if (acc.role === 'CANDIDATE') {
      const res = await apiFetch<{
        token: string;
        session: CandidateSessionPayload['session'];
        profile?: CandidateProfile | null;
      }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ userId: acc.userId }),
      });

      if (res.ok && res.data.session?.candidateId) {
        let profile = res.data.profile || null;
        if (!profile) {
          const profRes = await apiFetch<{ profile?: CandidateProfile }>('/api/profile', {
            token: res.data.token,
          });
          if (profRes.ok && profRes.data.profile) {
            profile = profRes.data.profile;
          }
        }
        if (!profile) {
          const localSeed = createDemoFixtureSession(acc.userId);
          profile = localSeed?.profile || {
            userId: acc.userId,
            candidateId: acc.candidateId || 'CAND-1001',
            email: CANDIDATE_DEMO_EMAILS[acc.userId] || `${acc.userId}@example.test`,
            fullName: acc.label.split(' (')[0],
            dateOfBirth: '1999-04-12',
            phone: '',
            addressLine: '',
            districtPreferences: ['', '', ''],
            needsGroundFloor: false,
            needsScribe: false,
          };
        }
        setBusyRoleId(null);
        onAuthenticated(
          {
            token: res.data.token,
            session: {
              userId: acc.userId,
              role: 'CANDIDATE',
              candidateId: res.data.session.candidateId,
              email: profile.email,
            },
            profile,
          },
          nextPath || '/portal'
        );
        return;
      }

      // Clean browser-demo fallback when backend API is unavailable on stateless hosting
      const fallback = createDemoFixtureSession(acc.userId);
      setBusyRoleId(null);
      if (fallback && fallback.profile) {
        onAuthenticated(
          {
            token: fallback.token,
            session: {
              userId: fallback.session.userId,
              role: 'CANDIDATE',
              candidateId: fallback.session.candidateId!,
              email: fallback.profile.email,
            },
            profile: fallback.profile,
          },
          nextPath || '/portal'
        );
      }
      return;
    }

    setBusyRoleId(null);
    onDemoRoleLogin(acc.userId, '/technical-demo?tab=console');
  }

  const nextQuery = nextPath ? `?next=${encodeURIComponent(nextPath)}` : '';

  function go(event: React.MouseEvent<HTMLAnchorElement>, path: string) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate(path);
  }

  return (
    <div className="ph-site ph-auth-page">
      <header className="ph-subbar">
        <div className="ph-wrap ph-subbar-inner">
          <a href="/" className="ph-brand" onClick={(e) => go(e, '/')}>
            <BrandCrest />
            <span className="ph-brand-name">{PORTAL_NAME}</span>
          </a>
          <nav className="ph-subbar-nav" aria-label="Authentication navigation">
            <a href="/" onClick={(e) => go(e, '/')}>Home</a>
            <a href="/help" onClick={(e) => go(e, '/help')}>Candidate help</a>
            <a href="/verify" onClick={(e) => go(e, '/verify')}>Verify card</a>
          </nav>
        </div>
      </header>

      <main className="ph-auth-main ph-auth-main--wide">
        <div className="ph-auth-layout">
          <div className="ph-auth-card">
            <div className="ph-auth-head">
              <span className="ph-auth-icon" aria-hidden="true"><LockIcon size={16} /></span>
              <h1>{mode === 'signup' ? 'Create candidate account' : 'Sign in to ParikshaHub'}</h1>
              <p>
                {mode === 'signup'
                  ? 'Register with an email address and password, or jump straight into a fictional demo role.'
                  : 'Sign in with email and password, or use any one-click demo credential to explore a profile.'}
              </p>
            </div>

            {error && (
              <div className="ph-alert ph-alert--err" role="alert">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="ph-form" noValidate>
              {mode === 'signup' && (
                <div className="ph-field">
                  <label htmlFor="auth-fullname">Full name</label>
                  <input
                    id="auth-fullname"
                    type="text"
                    autoComplete="name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="For example, Ananya Nair"
                    required
                  />
                </div>
              )}

              <div className="ph-field">
                <label htmlFor="auth-email">Email address</label>
                <input
                  id="auth-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.test"
                  required
                />
              </div>

              <div className="ph-field">
                <label htmlFor="auth-password">Password</label>
                <input
                  id="auth-password"
                  type="password"
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'signup' ? 'At least 8 characters' : 'Enter your password'}
                  required
                />
              </div>

              <button type="submit" className="ph-btn-primary ph-btn-full" disabled={busy}>
                {busy
                  ? mode === 'signup' ? 'Creating account...' : 'Signing in...'
                  : mode === 'signup' ? 'Create account' : 'Sign in'}
              </button>
            </form>

            <p className="ph-auth-switch">
              {mode === 'signup' ? (
                <>
                  Already have an account?{' '}
                  <a href={`/signin${nextQuery}`} onClick={(e) => go(e, `/signin${nextQuery}`)}>Sign in</a>
                </>
              ) : (
                <>
                  New to ParikshaHub?{' '}
                  <a href={`/signup${nextQuery}`} onClick={(e) => go(e, `/signup${nextQuery}`)}>Create account</a>
                </>
              )}
            </p>

            <p className="ph-auth-note">
              Fictional accounts only for the {BOARD_NAME} assessment. Passwords are stored locally as salted scrypt hashes.
            </p>
          </div>

          <section className="ph-demo-roles-card" aria-label="One-click demo roles and credentials">
            <div className="ph-demo-roles-head">
              <span className="ph-inline-tag">One-click demo access</span>
              <h2>Sign in by role</h2>
              <p>
                No password required for seeded fictional fixtures. Pick a candidate profile or board role to inspect the workspace immediately.
              </p>
            </div>

            <div className="ph-role-group">
              <h3>Candidate profiles</h3>
              <div className="ph-role-list">
                {candidateDemos.map((acc) => (
                  <button
                    key={acc.userId}
                    type="button"
                    className="ph-role-btn"
                    disabled={busyRoleId !== null}
                    onClick={() => void handleQuickRole(acc)}
                  >
                    <span className="ph-role-btn-top">
                      <strong>{acc.label.split(' (')[0]}</strong>
                      <span className="ph-role-chip">{acc.candidateId}</span>
                    </span>
                    <span className="ph-role-meta">{acc.label.split(' (')[1]?.replace(/\)$/, '') || acc.role}</span>
                    <span className="ph-role-cred">
                      ID: <code>{acc.userId}</code> · {CANDIDATE_DEMO_EMAILS[acc.userId]}
                    </span>
                    <span className="ph-role-action">
                      {busyRoleId === acc.userId ? 'Signing in...' : 'Open candidate profile →'}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="ph-role-group">
              <h3>Board &amp; staff roles</h3>
              <div className="ph-role-grid">
                {staffDemos.map((acc) => (
                  <button
                    key={acc.userId}
                    type="button"
                    className="ph-role-btn ph-role-btn--compact"
                    disabled={busyRoleId !== null}
                    onClick={() => void handleQuickRole(acc)}
                  >
                    <span className="ph-role-btn-top">
                      <strong>{acc.label.split(' (')[0]}</strong>
                      <span className="ph-role-chip">{acc.role}</span>
                    </span>
                    <span className="ph-role-cred"><code>{acc.userId}</code></span>
                  </button>
                ))}
              </div>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
