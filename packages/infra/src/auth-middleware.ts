import type { NextFunction, Request, Response } from 'express';
import { formatError, verifyAuthToken, type AuthSession, type Role } from '@pariksha/contracts';

declare global {
  namespace Express {
    interface Request {
      session?: AuthSession;
    }
  }
}

export function extractBearer(req: Request): string | null {
  const auth = req.header('authorization');
  if (!auth) return null;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearer(req) || (typeof req.query.token === 'string' ? req.query.token : null);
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
