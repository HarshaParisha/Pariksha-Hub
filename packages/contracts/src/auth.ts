import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEMO_ACCOUNTS, type Role } from './constants.js';

const cachedEphemeralKeys = new Map<string, string>();

function findDevKeysPath(): string | null {
  if (typeof process === 'undefined' || !process.cwd) return null;
  if (process.env.LOCAL_DATA_DIR) {
    return path.resolve(process.env.LOCAL_DATA_DIR, '.dev-keys.json');
  }
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    if (fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))) {
      return path.join(dir, '.local-data', '.dev-keys.json');
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Resolves a signing or internal key from environment variables.
 * In local non-production mode (when env is unset), generates or reads
 * an ephemeral key under `.local-data/.dev-keys.json` so no hardcoded
 * secret literals live in source control.
 */
export function resolveRuntimeKey(envName: string): string {
  const fromEnv = process.env[envName];
  if (fromEnv && fromEnv.trim().length > 0) return fromEnv.trim();

  const cached = cachedEphemeralKeys.get(envName);
  if (cached) return cached;

  if (process.env.INFRA_MODE !== 'external') {
    const devKeysFile = findDevKeysPath();
    if (devKeysFile && fs.existsSync(devKeysFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(devKeysFile, 'utf8')) as Record<string, string>;
        if (parsed[envName]) {
          cachedEphemeralKeys.set(envName, parsed[envName]);
          return parsed[envName];
        }
      } catch {
        // Ignore corrupt file and fall back to process-scoped key
      }
    }
  }

  const generated = crypto.randomBytes(32).toString('hex');
  cachedEphemeralKeys.set(envName, generated);
  return generated;
}

export interface AuthSession {
  userId: string;
  role: Role;
  candidateId?: string;
  hubId?: string;
  departmentId?: string;
  sessionId?: string;
  email?: string;
  issuedAt: number;
  expiresAt: number;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  try {
    const [scheme, salt, hexKey] = storedHash.split('$');
    if (scheme !== 'scrypt' || !salt || !hexKey) return false;
    const expected = Buffer.from(hexKey, 'hex');
    const derived = await new Promise<Buffer>((resolve, reject) => {
      crypto.scrypt(password, salt, expected.length, (err, key) => {
        if (err) reject(err);
        else resolve(key);
      });
    });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

function getSecret(): string {
  return resolveRuntimeKey('AUTH_TOKEN_SECRET');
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

export function buildServiceUrl(baseUrl: string, pathname: string): string {
  return new URL(pathname, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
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

function getDownloadSecret(): string {
  return resolveRuntimeKey('DOWNLOAD_HMAC_SECRET');
}

export function signScopedDownloadToken(candidateId: string, purpose: string, ttlSeconds = 120): string {
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
  const body = Buffer.from(JSON.stringify({ candidateId, purpose, expiresAt }), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getDownloadSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyScopedDownloadToken(
  token: string,
  expectedCandidateId: string,
  expectedPurpose: string
): boolean {
  try {
    const [body, sig] = token.split('.');
    if (!body || !sig) return false;
    const expected = crypto.createHmac('sha256', getDownloadSecret()).update(body).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      candidateId?: string;
      purpose?: string;
      expiresAt?: number;
    };
    if (parsed.candidateId !== expectedCandidateId || parsed.purpose !== expectedPurpose) return false;
    if (typeof parsed.expiresAt !== 'number' || parsed.expiresAt < Math.floor(Date.now() / 1000)) return false;
    return true;
  } catch {
    return false;
  }
}
