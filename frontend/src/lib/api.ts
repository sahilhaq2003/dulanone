/**
 * API client. The access token lives only in memory (never localStorage);
 * the refresh token is an httpOnly cookie the browser sends to /api/auth only.
 * Concurrent 401s share one refresh request.
 */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

/** API origin, e.g. https://dp1-api.example.com. Empty = same origin (dev proxy / nginx). */
export const API_ORIGIN = (import.meta.env.VITE_API_ORIGIN as string | undefined)?.replace(/\/$/, '') ?? '';
const API = `${API_ORIGIN}/api`;

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
const listeners = new Set<(t: string | null) => void>();
export const getToken = () => accessToken;
export const setToken = (t: string | null) => { accessToken = t; listeners.forEach((l) => l(t)); };
export const onTokenChange = (fn: (t: string | null) => void) => { listeners.add(fn); return () => listeners.delete(fn); };

const RETRY_DELAYS = [400, 1000, 2000];
/** Statuses that say nothing about whether the session is valid (another tab, rate limit, restart). */
const isTemporary = (status: number) => status === 408 || status === 409 || status === 429 || status >= 500;

async function requestRefresh(): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    let status = 0; // 0 = no answer (offline, DNS, TLS, timeout)
    try {
      const r = await fetch(`${API}/auth/refresh`, { method: 'POST', credentials: 'include', headers: { 'X-Requested-With': 'dulan-one' }, signal: AbortSignal.timeout?.(15_000) });
      if (r.ok) { setToken((await r.json()).accessToken); return true; }
      status = r.status;
    } catch { /* no usable answer: temporary */ }
    if (status !== 0 && !isTemporary(status)) { setToken(null); return false; }
    // Retrying straight away would only prolong a rate limit.
    if (status === 429 || attempt >= RETRY_DELAYS.length) throw new ApiError(status, 'SESSION_UNAVAILABLE', 'Cannot reach the server right now. Please try again in a moment.');
    await new Promise((res) => setTimeout(res, RETRY_DELAYS[attempt]));
  }
}

/**
 * true = signed in, false = the server says there is no valid session.
 * Throws when that could not be determined, so a network blip is never mistaken for a sign-out.
 * Tabs take turns (Web Locks), so each one uses the newest refresh cookie.
 */
export async function refreshSession(): Promise<boolean> {
  refreshing ??= (async () => (navigator.locks ? await navigator.locks.request('dulan-session-refresh', requestRefresh) : await requestRefresh()))()
    .finally(() => { refreshing = null; });
  return refreshing;
}type Body = Record<string, unknown> | unknown[] | FormData | undefined;
export interface RequestOptions { method?: string; body?: Body; query?: Record<string, unknown>; signal?: AbortSignal; raw?: boolean }

function qs(query?: Record<string, unknown>): string {
  if (!query) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export async function api<T = unknown>(path: string, opts: RequestOptions = {}, retried = false): Promise<T> {
  const isForm = opts.body instanceof FormData;
  const res = await fetch(`${API}${path}${qs(opts.query)}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    credentials: 'include',
    signal: opts.signal,
    headers: { ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}), ...(isForm || !opts.body ? {} : { 'Content-Type': 'application/json' }), 'X-Requested-With': 'dulan-one' },
    body: isForm ? (opts.body as FormData) : opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && !retried && (path === '/auth/me' || !path.startsWith('/auth/'))) {
    if (await refreshSession()) return api<T>(path, opts, true);
  }
  if (opts.raw) {
    if (!res.ok) throw new ApiError(res.status, 'DOWNLOAD_FAILED', 'Download failed.');
    return res as unknown as T;
  }
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = json.error ?? {};
    throw new ApiError(res.status, e.code ?? 'ERROR', e.message ?? `Request failed (${res.status})`, e.details);
  }
  return json as T;
}

export const get = <T>(path: string, query?: Record<string, unknown>) => api<T>(path, { query });
export const post = <T>(path: string, body?: Body) => api<T>(path, { method: 'POST', body: body ?? {} });
export const put = <T>(path: string, body?: Body) => api<T>(path, { method: 'PUT', body: body ?? {} });
export const patch = <T>(path: string, body?: Body) => api<T>(path, { method: 'PATCH', body: body ?? {} });
export const del = <T>(path: string) => api<T>(path, { method: 'DELETE' });

/** Downloads an authenticated file (PDF/Excel/CSV) without exposing tokens in URLs. */
export async function download(path: string, query?: Record<string, unknown>, open = false) {
  const res = await api<Response>(path, { query, raw: true });
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  if (open) window.open(url, '_blank', 'noopener');
  else {
    const name = /filename\*?=(?:UTF-8'')?"?([^";]+)/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'download';
    const a = document.createElement('a');
    a.href = url; a.download = decodeURIComponent(name); a.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Unique key for idempotent financial submissions (sent once per form). */
export const newRequestKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

export interface Paged<T> { data: T[]; total: number; page: number; pageSize: number; pages: number }
