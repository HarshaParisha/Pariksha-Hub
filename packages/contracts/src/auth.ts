import crypto from 'node:crypto';
import { DEMO_ACCOUNTS, type Role } from './constants.js';

export interface AuthSession {
  userId: string;
  role: Role;
  candidateId?: string;
  hubId?: string;
  departmentId?: string;
  issuedAt: number;
  expiresAt: number;
}

function getSecret(): string {
  return process.env.AUTH_TOKEN_SECRET || 'local-dev-auth-signing-key-change-me';
}

export function signAuthToken(session: Omit<AuthSession, 'issuedAt' | 'expiresAt'>, ttlSeconds = 86400): string {
  const now = Math.floor(Date.now() / 1000);
  const full: AuthSession = {
    ...session,
    issuedAt: now,
    expiresAt: now + ttlSeconds,
  };
  const body = Buffer.from(JSON.stringify(full), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyAuthToken(token: string): AuthSession | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [body, sig] = parts;
    if (!body || !sig) return null;
    const expected = crypto.createHmac('sha256', getSecret()).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as AuthSession;
    if (!parsed.userId || !parsed.role) return null;
    if (typeof parsed.expiresAt === 'number' && parsed.expiresAt < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function issueDemoToken(userId: string): { token: string; session: AuthSession } | null {
  const acc = DEMO_ACCOUNTS.find((a) => a.userId === userId);
  if (!acc) return null;
  const token = signAuthToken({
    userId: acc.userId,
    role: acc.role,
    candidateId: acc.candidateId,
    hubId: acc.hubId,
    departmentId: acc.departmentId,
  });
  const session = verifyAuthToken(token)!;
  return { token, session };
}

export function signHmacPayload(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

export function verifyHmacPayload(payload: string, signature: string, secret: string): boolean {
  try {
    const expected = signHmacPayload(payload, secret);
    const a = Buffer.from(signature, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
