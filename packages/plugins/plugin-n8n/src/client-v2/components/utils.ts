// SPDX-License-Identifier: Apache-2.0

export function getApiErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === 'object' && err !== null) {
    const maybe = err as {
      response?: { data?: { errors?: Array<{ message?: string }> } };
      message?: string;
    };
    return maybe.response?.data?.errors?.[0]?.message || maybe.message || fallback;
  }
  return fallback;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  return `${(ms / 60000).toFixed(1)}m`;
}

export function formatVersionLabel(ver?: string | null): string {
  const clean = typeof ver === 'string' ? ver.trim().replace(/^v+/i, '') : '';
  return clean ? `v${clean}` : '';
}

export function unwrapListPayload<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === 'object' && raw !== null) {
    const rec = raw as { data?: unknown; rows?: unknown };
    if (Array.isArray(rec.data)) return rec.data as T[];
    if (Array.isArray(rec.rows)) return rec.rows as T[];
    if (typeof rec.data === 'object' && rec.data !== null) {
      const inner = rec.data as { data?: unknown; rows?: unknown };
      if (Array.isArray(inner.data)) return inner.data as T[];
      if (Array.isArray(inner.rows)) return inner.rows as T[];
    }
  }
  return [];
}
