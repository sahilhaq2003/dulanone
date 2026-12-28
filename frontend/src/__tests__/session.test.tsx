import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider, useAuth } from '@/lib/auth';
import { api, refreshSession, setToken } from '@/lib/api';

const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
const me = { id: 1, name: 'Nimal', kind: 'STAFF', permissions: [] };
let refresh: () => Response;
let profile: () => Response;
const calls: string[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  profile = () => reply(200, { data: me });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    return url.endsWith('/auth/refresh') ? refresh() : profile();
  }));
});
afterEach(() => { cleanup(); setToken(null); vi.unstubAllGlobals(); vi.useRealTimers(); });

const Probe = () => { const a = useAuth(); return <p>{a.loading ? 'loading' : a.me ? `in:${a.me.name}` : a.unavailable ? 'unavailable' : 'login'}</p>; };
const start = () => render(<QueryClientProvider client={new QueryClient()}><AuthProvider><Probe /></AuthProvider></QueryClientProvider>);
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('restoring a session', () => {
  it.each([409, 500, 502, 503])('recovers from a temporary %i without showing the login page', async (status) => {
    let n = 0;
    refresh = () => (n++ < 2 ? reply(status) : reply(200, { accessToken: 't' }));
    start();
    await wait(5000);
    expect(screen.getByText('in:Nimal')).toBeTruthy();
  });

  it('shows the login page at once when the server rejects the session', async () => {
    refresh = () => reply(401);
    start();
    await wait(0);
    expect(screen.getByText('login')).toBeTruthy();
    expect(calls).toHaveLength(1);
  });

  it('waits and reconnects when offline', async () => {
    refresh = () => { throw new TypeError('Failed to fetch'); };
    start();
    await wait(5000);
    expect(screen.getByText('unavailable')).toBeTruthy();
    refresh = () => reply(200, { accessToken: 't' });
    await act(async () => { window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('in:Nimal')).toBeTruthy();
  });

  it('does not sign out when loading the profile fails temporarily', async () => {
    refresh = () => reply(200, { accessToken: 't' });
    profile = () => reply(503);
    start();
    await wait(0);
    expect(screen.getByText('unavailable')).toBeTruthy();
    profile = () => reply(200, { data: me });
    await wait(10_000);
    expect(screen.getByText('in:Nimal')).toBeTruthy();
  });

  it('does not hammer a rate-limited server', async () => {
    refresh = () => reply(429);
    await expect(refreshSession()).rejects.toMatchObject({ code: 'SESSION_UNAVAILABLE' });
    expect(calls).toHaveLength(1);
  });

  it('renews an expired token when loading the profile', async () => {
    let n = 0;
    refresh = () => reply(200, { accessToken: 'new' });
    profile = () => (n++ ? reply(200, { data: me }) : reply(401));
    await expect(api('/auth/me')).resolves.toEqual({ data: me });
  });
});