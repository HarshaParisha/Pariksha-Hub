import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { formatError, verifyAuthToken, type AuthSession, type Role } from '@pariksha/contracts';

declare global {
  namespace Express {
    interface Request {
      session?: AuthSession;
    }
  }
}

export function extractCookie(req: Request, name: string): string | null {
  const header = req.header('cookie');
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function extractBearer(req: Request): string | null {
  const auth = req.header('authorization');
  if (auth) {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1].trim();
  }
  return extractCookie(req, 'ph_session');
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearer(req);
  if (!token) {
    res.status(401).json(formatError('UNAUTHORISED', 'Authentication token required.', req.correlationId));
    return;
  }
  const session = verifyAuthToken(token);
  if (!session) {
    res.status(401).json(formatError('INVALID_TOKEN', 'Invalid or expired authentication token.', req.correlationId));
    return;
  }
  req.session = session;
  next();
}

export function requireRole(...allowedRoles: Role[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.session) {
      res.status(401).json(formatError('UNAUTHORISED', 'Authentication required.', req.correlationId));
      return;
    }
    if (!allowedRoles.includes(req.session.role)) {
      res.status(403).json(
        formatError(
          'FORBIDDEN',
          `Role ${req.session.role} is not permitted for this operation.`,
          req.correlationId
        )
      );
      return;
    }
    next();
  };
}

export function requireTestControls(req: Request, res: Response, next: NextFunction): void {
  if (process.env.ENABLE_TEST_CONTROLS !== 'true') {
    res.status(404).json(formatError('NOT_FOUND', 'Route not available.', req.correlationId));
    return;
  }
  next();
}

export function requireDemoLogin(req: Request, res: Response, next: NextFunction): void {
  if (process.env.ENABLE_DEMO_LOGIN !== 'true') {
    res.status(404).json(formatError('NOT_FOUND', 'Demo fixture login is disabled in this environment.', req.correlationId));
    return;
  }
  next();
}

export function getInternalServiceSecret(): string {
  return process.env.INTERNAL_SERVICE_SECRET || 'local-dev-internal-service-secret';
}

export function requireInternalAuth(req: Request, res: Response, next: NextFunction): void {
  const provided = req.header('x-internal-service-key') || '';
  const expected = getInternalServiceSecret();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (!provided || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(401).json(formatError('INTERNAL_UNAUTHORISED', 'Valid internal service key required.', req.correlationId));
    return;
  }
  next();
}
