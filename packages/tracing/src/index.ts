import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const REDACTED_KEYS = new Set([
  'dateOfBirth',
  'dob',
  'answers',
  'photoBytes',
  'photoBase64',
  'password',
  'token',
  'secret',
  'phone',
  'email',
  'fullName',
  'pdfBytes',
]);

export function redactPii(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    if (value.length > 20) {
      return `[Array(${value.length})]`;
    }
    return value.map((item) => redactPii(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACTED_KEYS.has(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactPii(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export interface TraceEntry {
  timestamp: string;
  service: string;
  correlationId: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  meta?: unknown;
}

export class ServiceTelemetry {
  private readonly counters = new Map<string, number>();
  private readonly recentTraces: TraceEntry[] = [];
  private readonly maxTraces = 400;

  constructor(public readonly serviceName: string) {}

  inc(metric: string, by = 1): void {
    this.counters.set(metric, (this.counters.get(metric) ?? 0) + by);
  }

  getCounters(): Record<string, number> {
    return Object.fromEntries(this.counters.entries());
  }

  log(
    level: 'info' | 'warn' | 'error',
    correlationId: string,
    message: string,
    meta?: Record<string, unknown>
  ): void {
    const sanitized = meta ? redactPii(meta) : undefined;
    const entry: TraceEntry = {
      timestamp: new Date().toISOString(),
      service: this.serviceName,
      correlationId,
      level,
      message,
      meta: sanitized,
    };
    this.recentTraces.push(entry);
    if (this.recentTraces.length > this.maxTraces) {
      this.recentTraces.shift();
    }
    if (process.env.QUIET_LOGS !== 'true') {
      process.stdout.write(`${JSON.stringify(entry)}\n`);
    }
  }

  getTracesByCorrelation(correlationId: string): TraceEntry[] {
    return this.recentTraces.filter((t) => t.correlationId === correlationId);
  }

  getRecentTraces(limit = 50): TraceEntry[] {
    return this.recentTraces.slice(-limit);
  }
}

declare global {
  namespace Express {
    interface Request {
      correlationId: string;
    }
  }
}

export function correlationMiddleware(telemetry: ServiceTelemetry) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.header('x-correlation-id');
    const correlationId =
      incoming && incoming.trim().length > 0 ? incoming.trim() : `corr-${crypto.randomUUID()}`;
    req.correlationId = correlationId;
    res.setHeader('x-correlation-id', correlationId);
    const start = Date.now();
    res.on('finish', () => {
      telemetry.inc(`http.${req.method}.${res.statusCode}`);
      telemetry.log('info', correlationId, `${req.method} ${req.path} -> ${res.statusCode}`, {
        durationMs: Date.now() - start,
      });
    });
    next();
  };
}
