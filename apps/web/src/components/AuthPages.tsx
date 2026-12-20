import { useState } from 'react';
import { BOARD_NAME, PORTAL_NAME } from '@pariksha/contracts';
import { apiFetch } from '../api';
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
  onNavigate: (path: string) => void;
}

export function AuthPage({ mode, nextPath, onAuthenticated, onNavigate }: AuthPageProps) {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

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
    const body = mode === 'signup' ? { fullName: fullName.trim(), email: email.trim(), password } : { email: email.trim(), password };
    const res = await apiFetch<CandidateSessionPayload & { error?: { message?: string } }>(endpoint, {
      method: 'POST',
      body: JSON.stringify(body),
    });
    setBusy(false);

    if (!res.ok) {
      setError(res.data?.error?.message || 'Unable to continue. Please check your details and try again.');
      return;
    }
    onAuthenticated(res.data, nextPath);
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
          </nav>
        </div>
      </header>

      <main className="ph-auth-main">
        <div className="ph-auth-card">
          <div className="ph-auth-head">
            <span className="ph-auth-icon" aria-hidden="true"><LockIcon size={16} /></span>
            <h1>{mode === 'signup' ? 'Create candidate account' : 'Sign in to ParikshaHub'}</h1>
            <p>
              {mode === 'signup'
                ? 'Register with an email address and password to manage your exam application.'
                : 'Use your registered email address and password to view your dashboard.'}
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
                placeholder="name@example.com"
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
            Local candidate accounts for the {BOARD_NAME} assessment. Passwords are stored securely as salted scrypt hashes. Please use fictional details.
          </p>
        </div>
      </main>
    </div>
  );
}
