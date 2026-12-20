export interface Clock {
  now(): Date;
  nowIso(): string;
  epochMs(): number;
  sync?(force?: boolean): Promise<void>;
}

export class SystemClock implements Clock {
  private readonly offsetMs: number;
  constructor(baseIso?: string) {
    this.offsetMs = baseIso ? new Date(baseIso).getTime() - Date.now() : 0;
  }
  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }
  nowIso(): string {
    return this.now().toISOString();
  }
  epochMs(): number {
    return Date.now() + this.offsetMs;
  }
}

export class FixedClock implements Clock {
  private currentMs: number;
  constructor(initial: Date | string | number) {
    this.currentMs = typeof initial === 'number' ? initial : new Date(initial).getTime();
  }
  now(): Date {
    return new Date(this.currentMs);
  }
  nowIso(): string {
    return new Date(this.currentMs).toISOString();
  }
  epochMs(): number {
    return this.currentMs;
  }
  advanceMs(ms: number): void {
    this.currentMs += ms;
  }
  set(date: Date | string | number): void {
    this.currentMs = typeof date === 'number' ? date : new Date(date).getTime();
  }
}

export class ControlledClusterClock implements Clock {
  private offsetMs = 0;
  private fixedOverrideMs: number | null = null;
  private lastFetchAt = 0;

  constructor(private readonly infraUrl: string) {}

  now(): Date {
    return new Date(this.epochMs());
  }

  nowIso(): string {
    return this.now().toISOString();
  }

  epochMs(): number {
    if (this.fixedOverrideMs !== null) {
      return this.fixedOverrideMs;
    }
    return Date.now() + this.offsetMs;
  }

  async sync(force = false): Promise<void> {
    if (process.env.ENABLE_TEST_CONTROLS !== 'true') return;
    const nowReal = Date.now();
    if (!force && nowReal - this.lastFetchAt < 250) return;
    this.lastFetchAt = nowReal;
    try {
      const clockUrl = new URL('/internal/clock', this.infraUrl.endsWith('/') ? this.infraUrl : `${this.infraUrl}/`).toString();
      const res = await fetch(clockUrl, {
        signal: AbortSignal.timeout(800),
      });
      if (!res.ok) return;
      const data = (await res.json()) as { offsetMs?: number; fixedIso?: string | null };
      this.offsetMs = typeof data.offsetMs === 'number' ? data.offsetMs : 0;
      this.fixedOverrideMs = data.fixedIso ? new Date(data.fixedIso).getTime() : null;
    } catch {
      // Fall back silently to current known offset if infra is temporarily unreachable
    }
  }
}

export function createServiceClock(): Clock {
  if (process.env.ENABLE_TEST_CONTROLS === 'true' && process.env.LOCAL_INFRA_URL) {
    return new ControlledClusterClock(process.env.LOCAL_INFRA_URL);
  }
  return new SystemClock(process.env.DEFAULT_DEMO_CLOCK_ISO || '2027-01-12T10:30:00+05:30');
}

export function formatIst(date: Date | string): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  const formatted = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(d);
  return `${formatted} IST`;
}
