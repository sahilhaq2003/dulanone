import { createContext, useCallback, useContext, useEffect, useMemo, useState, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { scopeFor, Grant } from '@dulan/domain';
import { api, post, refreshSession, setToken, ApiError } from './api';

export const JUST_LOGGED_IN_KEY = 'dp-just-logged-in';
const SESSION_SEEN_KEY = 'dp-session-seen';

export interface Me {
  id: number; name: string; email: string; kind: 'STAFF' | 'CLIENT' | 'CONTRACTOR'; role: string; clientId: number | null; departmentId: number | null; employeeId: number | null;
  permissions: Grant[]; isAdmin: boolean; preferences: { theme: string; sidebar: string; dashboard: unknown };
}
interface AuthState {
  me: Me | null; loading: boolean;
  /** The saved session could not be checked (server unreachable); it is retried automatically. */
  unavailable: boolean;
  retry: () => void;
  login: (email: string, password: string, otp?: string) => Promise<'ok' | 'mfa'>;
  logout: () => Promise<void>;
  can: (permission: string) => boolean;
  reload: () => Promise<void>;
}
const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const qc = useQueryClient();
  /** Signs out only when the server rejects the session; other errors are thrown. */
  const loadMe = useCallback(async () => {
    try { setMe((await api<{ data: Me }>('/auth/me')).data); }
    catch (e) { if (e instanceof ApiError && (e.status === 401 || e.status === 403)) setMe(null); else throw e; }
  }, []);
  const reload = useCallback(() => loadMe().catch(() => undefined), [loadMe]); // keep the current user on a temporary error
  const restore = useCallback(async () => {
    try {
      if (await refreshSession()) {
        // Reopening the app with a saved session (common on phones) counts as a sign-in
        // once per tab/app session; reloads within the same tab do not.
        try { if (!sessionStorage.getItem(SESSION_SEEN_KEY)) sessionStorage.setItem(JUST_LOGGED_IN_KEY, '1'); } catch { /* storage unavailable */ }
        await loadMe();
      }
      try { sessionStorage.setItem(SESSION_SEEN_KEY, '1'); } catch { /* storage unavailable */ }
      setUnavailable(false);
    } catch { setUnavailable(true); } finally { setLoading(false); }
  }, [loadMe]);
  useEffect(() => { void restore(); }, [restore]);
  useEffect(() => {
    if (!unavailable) return;
    const again = () => { void restore(); };
    const timer = setInterval(again, 10_000);
    window.addEventListener('online', again);
    return () => { clearInterval(timer); window.removeEventListener('online', again); };
  }, [unavailable, restore]);
  const retry = useCallback(() => { setLoading(true); void restore(); }, [restore]);  const login = useCallback(async (email: string, password: string, otp?: string) => {
    const r = await post<{ accessToken?: string; mfaRequired?: boolean }>('/auth/login', { email, password, otp });
    if (r.mfaRequired) return 'mfa' as const;
    if (!r.accessToken) throw new ApiError(500, 'LOGIN', 'Login failed.');
    setToken(r.accessToken);
    // Marks a fresh sign-in so employees are asked to clock in (see ClockInPrompt).
    try { sessionStorage.setItem(JUST_LOGGED_IN_KEY, '1'); } catch { /* storage unavailable */ }
    await loadMe();
    setUnavailable(false);
    return 'ok' as const;
  }, [loadMe]);
  const logout = useCallback(async () => {
    await post('/auth/logout').catch(() => undefined);
    setToken(null); setMe(null); qc.clear();
  }, [qc]);
  // UI permission checks mirror the server; the server always re-checks.
  const can = useCallback((p: string) => !!me && scopeFor({ id: me.id, kind: me.kind, grants: me.permissions }, p) !== null, [me]);
  const value = useMemo(() => ({ me, loading, unavailable, retry, login, logout, can, reload }), [me, loading, unavailable, retry, login, logout, can, reload]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth outside AuthProvider');
  return v;
}
