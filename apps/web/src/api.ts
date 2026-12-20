import { handleDemoFallback, isDemoBrowserToken } from './demo-store';

export async function apiFetch<T = unknown>(
  url: string,
  options: RequestInit & { token?: string } = {}
): Promise<{ ok: boolean; status: number; data: T }> {
  // If running in browser demo fallback session, serve consistent demo data directly
  if (isDemoBrowserToken(options.token) && !url.startsWith('/api/auth/login')) {
    const demo = handleDemoFallback<T>(url, options);
    if (demo) return demo;
  }

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (options.token) {
    headers['authorization'] = `Bearer ${options.token}`;
  }

  try {
    const res = await fetch(url, { ...options, headers });
    const ct = res.headers.get('content-type') || '';
    const isJson = ct.includes('application/json');
    const data = isJson ? ((await res.json().catch(() => ({}))) as T) : ({} as T);

    // Only trigger browser demo fallback on backend infrastructure failures (5xx / non-JSON gateway error),
    // never masking genuine 400/401/403/409 JSON validation responses from a live backend.
    if (!res.ok && (res.status >= 500 || !isJson)) {
      const demo = handleDemoFallback<T>(url, options);
      if (demo) return demo;
    }

    return { ok: res.ok, status: res.status, data };
  } catch {
    const demo = handleDemoFallback<T>(url, options);
    if (demo) return demo;
    return { ok: false, status: 0, data: {} as T };
  }
}

export function formatIst(iso?: string | null): string {
  if (!iso) return 'Not available';
  try {
    const d = new Date(iso);
    const str = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(d);
    return `${str} IST`;
  } catch {
    return iso;
  }
}
