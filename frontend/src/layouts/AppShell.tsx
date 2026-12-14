import { Suspense, lazy, useEffect, useState, useRef } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { io } from 'socket.io-client';
import { toast } from 'sonner';
import { ArrowLeft, Bell, ExternalLink, MessageSquare, X, Menu as MenuIcon, PanelLeftClose, PanelLeftOpen, Plus, Search, Sun, Moon, Monitor, LogOut, KeyRound, Timer as TimerIcon } from 'lucide-react';
import { NAVIGATION, PORTAL_NAVIGATION, allowed } from '@/routes/navigation';
import { useAuth } from '@/lib/auth';
import { get, post, put, getToken, onTokenChange, API_ORIGIN } from '@/lib/api';
import { cn, fmtDateTime, duration } from '@/lib/utils';
import { Button, DropdownMenu, Input, Skeleton } from '@/components/ui';
import { ClockInPrompt } from '@/components/ClockInPrompt';
import { playSignOut } from '@/lib/authTransition';

type Theme = 'light' | 'dark' | 'system';
// Chat code loads only when the panel is first opened.
const ChatWorkspace = lazy(async () => ({ default: (await import('@/pages/company')).ChatWorkspace }));
function applyTheme(t: Theme) {
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  try { localStorage.setItem('theme', t); } catch { /* storage unavailable */ }
}

export function AppShell() {
  const { me, can, logout, reload: reloadMe } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const qc = useQueryClient();
  const [collapsed, setCollapsed] = useState(me?.preferences.sidebar === 'collapsed');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [theme, setTheme] = useState<Theme>(((): Theme => { try { return (localStorage.getItem('theme') as Theme) || 'system'; } catch { return 'system'; } })());
  const groups = me?.kind === 'CLIENT' ? PORTAL_NAVIGATION : NAVIGATION;
  // Internal chat docks on the right of every page (full screen on phones). Open/closed is remembered.
  const chatAllowed = me?.kind !== 'CLIENT' && can('chat.use');
  const [chatOpen, setChatOpenState] = useState(() => { try { return localStorage.getItem('chatPanel') === 'open'; } catch { return false; } });
  const [chatThread, setChatThread] = useState<number | null>(null);
  const setChatOpen = (o: boolean) => { setChatOpenState(o); try { localStorage.setItem('chatPanel', o ? 'open' : 'closed'); } catch { /* storage unavailable */ } };
  const onChatPage = loc.pathname === '/chat' || loc.pathname.startsWith('/chat/');
  const chatThreads = useQuery({ queryKey: ['chat', 'threads'], queryFn: () => get<{ data: { unread: number }[] }>('/chat/threads'), enabled: chatAllowed, refetchInterval: 60_000 });
  const chatUnread = (chatThreads.data?.data ?? []).reduce((a, t) => a + (t.unread ?? 0), 0);
  const panelVisible = chatAllowed && chatOpen && !onChatPage;

  useEffect(() => { applyTheme(theme); }, [theme]);
  useEffect(() => setMobileOpen(false), [loc.pathname]);

  // Real-time notifications & chat events.
  useEffect(() => {
    let socket = io(API_ORIGIN || undefined, { path: '/api/realtime', auth: { token: getToken() }, transports: ['websocket'] });
    const wire = () => {
      socket.on('notification', (n: { title: string; body: string; type?: string }) => { qc.invalidateQueries({ queryKey: ['notifications'] }); if (n.type === 'attendance.auto_clock_out') { qc.invalidateQueries({ queryKey: ['attendance-today'] }); qc.invalidateQueries({ queryKey: ['me-dashboard'] }); } toast(n.title, { description: n.body }); });
      socket.on('chat:message', () => qc.invalidateQueries({ queryKey: ['chat'] }));
      socket.on('chat:update', () => qc.invalidateQueries({ queryKey: ['chat'] }));
      socket.on('chat:reaction', () => qc.invalidateQueries({ queryKey: ['chat', 'messages'] }));
      // An administrator changed this user's role or its permissions: reload them without a sign-out.
      socket.on('permissions:changed', () => { void reloadMe().then(() => qc.invalidateQueries()); toast.success('Your access has been updated'); });
    };
    wire();
    const off = onTokenChange((t) => { socket.disconnect(); if (t) { socket = io(API_ORIGIN || undefined, { path: '/api/realtime', auth: { token: t }, transports: ['websocket'] }); wire(); } });
    return () => { off(); socket.disconnect(); };
  }, [qc, reloadMe]);

  // Backup for missed push events: re-check permissions when the tab comes back after a minute or more.
  useEffect(() => {
    let hiddenAt = 0;
    const onVis = () => {
      if (document.visibilityState === 'hidden') hiddenAt = Date.now();
      else if (hiddenAt && Date.now() - hiddenAt > 60_000) void reloadMe();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [reloadMe]);

  const notifications = useQuery({ queryKey: ['notifications', 'bell'], queryFn: () => get<{ data: { id: number; title: string; body: string; link: string | null; readAt: string | null; createdAt: string }[]; unread: number }>('/notifications', { limit: 15 }), refetchInterval: 60_000 });
  const timer = useQuery({ queryKey: ['timer'], queryFn: () => get<{ data: { elapsedSeconds: number; status: string; serverTime: string } | null }>('/time/timer'), enabled: me?.kind !== 'CLIENT' && can('time.track'), refetchInterval: 60_000 });
  const attendance = useQuery({ queryKey: ['attendance-today'], queryFn: () => get<{ data: { id: number; workDate: string; clockOutAt: string | null } | null }>('/time/attendance/today'), enabled: me?.kind !== 'CLIENT' && can('time.track'), refetchInterval: 60_000 });
  const lastInteraction = useRef(Date.now());
  const [navQuery, setNavQuery] = useState('');
  const navSearchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const active = attendance.data?.data && !attendance.data.data.clockOutAt;
    if (!active) return;
    const markActive = () => { lastInteraction.current = Date.now(); };
    const events: (keyof WindowEventMap)[] = ['pointerdown', 'keydown', 'touchstart', 'scroll'];
    events.forEach((event) => window.addEventListener(event, markActive, { passive: true }));
    const heartbeat = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastInteraction.current < 90_000) post('/time/attendance/heartbeat').catch(() => undefined);
    };
    heartbeat();
    const interval = window.setInterval(heartbeat, 30_000);
    return () => { window.clearInterval(interval); events.forEach((event) => window.removeEventListener(event, markActive)); };
  }, [attendance.data?.data]);
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  const timerShown = timer.data?.data ? timer.data.data.elapsedSeconds + (timer.data.data.status === 'RUNNING' ? Math.floor((Date.now() - (timer.dataUpdatedAt || Date.now())) / 1000) : 0) : null;
  void tick;

  const toggleSidebar = () => { const next = !collapsed; setCollapsed(next); put('/auth/me/preferences', { sidebar: next ? 'collapsed' : 'expanded' }).catch(() => undefined); };

  // Pick at most ONE active sidebar item (handles query-string routes & nested paths like /finance/payroll vs /finance).
  const visibleItems = groups.flatMap((g) => g.items.filter((i) => allowed(i, can)));
  const activeNavTo = (() => {
    const full = `${loc.pathname}${loc.search}`;
    const exact = visibleItems.find((i) => i.to === full);
    if (exact) return exact.to;
    let best: string | null = null;
    for (const i of visibleItems) {
      if (i.to.includes('?')) continue;
      if (i.to === '/') {
        if (loc.pathname === '/' && !best) best = '/';
        continue;
      }
      if (loc.pathname === i.to || loc.pathname.startsWith(`${i.to}/`)) {
        if (!best || i.to.length > best.length) best = i.to;
      }
    }
    return best;
  })();

  // Side-panel menu search: filters items (and whole sections by name) as you type.
  const term = navQuery.trim().toLowerCase();
  const navGroups = groups.map((g) => {
    const items = g.items.filter((i) => allowed(i, can));
    return { ...g, items: !term || g.label.toLowerCase().includes(term) ? items : items.filter((i) => i.label.toLowerCase().includes(term)) };
  }).filter((g) => g.items.length);
  const highlight = (label: string) => {
    const at = term ? label.toLowerCase().indexOf(term) : -1;
    if (at < 0) return label;
    return <>{label.slice(0, at)}<mark className="rounded-sm bg-primary/40 px-0.5 text-white">{label.slice(at, at + term.length)}</mark>{label.slice(at + term.length)}</>;
  };
  const openFirstMatch = () => {
    const first = navGroups[0]?.items[0];
    if (!first) return;
    if (first.to === '/chat' && chatAllowed && !onChatPage) setChatOpen(true); else nav(first.to);
    setNavQuery(''); setMobileOpen(false);
  };

  const sidebar = (
    <nav aria-label="Main" className="flex h-full flex-col">
      <Link to={me?.kind === 'CLIENT' ? '/portal' : '/'} className="flex h-14 items-center gap-2 border-b border-white/10 px-4">
        <img src={`${import.meta.env.BASE_URL}logo-mark.png`} alt="" className="h-7 w-7 rounded" />
        {!collapsed && <span className="font-semibold tracking-tight text-white">Dulan One</span>}
      </Link>
      <div className="px-2 pt-3">
        {collapsed ? (
          <button type="button" title="Search menu" aria-label="Search menu" onClick={() => { toggleSidebar(); window.setTimeout(() => navSearchRef.current?.focus(), 320); }} className="flex w-full justify-center rounded-md py-1.5 text-white/70 transition-colors hover:bg-white/10 hover:text-white">
            <Search className="h-4 w-4" aria-hidden />
          </button>
        ) : (
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/45" aria-hidden />
            <input
              ref={navSearchRef}
              type="search"
              value={navQuery}
              onChange={(e) => setNavQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); openFirstMatch(); } else if (e.key === 'Escape') { setNavQuery(''); e.currentTarget.blur(); } }}
              placeholder="Search menu…"
              aria-label="Search menu"
              className="h-8 w-full rounded-md border border-white/10 bg-white/[0.07] pl-8 pr-7 text-sm text-white placeholder:text-white/40 transition-colors focus:border-primary/60 focus:bg-white/[0.12] focus:outline-none focus:ring-2 focus:ring-primary/30 [&::-webkit-search-cancel-button]:hidden"
            />
            {navQuery && <button type="button" aria-label="Clear menu search" onClick={() => { setNavQuery(''); navSearchRef.current?.focus(); }} className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-white/50 hover:bg-white/10 hover:text-white"><X className="h-3.5 w-3.5" /></button>}
          </div>
        )}
      </div>
      <div className="scrollbar-none flex-1 overflow-y-auto px-2 py-3">
        {term && !navGroups.length && <p className="px-2 py-6 text-center text-xs text-white/50">No menu items match “{navQuery.trim()}”.</p>}
        {navGroups.map((g) => {
          const items = g.items;
          if (!items.length) return null;
          return (
            <div key={g.label} className="mb-4">
              {!collapsed && <p className="px-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-white/40">{g.label}</p>}
              {items.map((i) => {
                const active = i.to === activeNavTo || (i.to === '/chat' && panelVisible);
                if (i.to === '/chat' && chatAllowed && !onChatPage) {
                  return (
                    <button key={i.to} type="button" title={collapsed ? i.label : undefined} aria-pressed={panelVisible} onClick={() => { setChatOpen(!chatOpen); setMobileOpen(false); }} className={cn('group relative flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm text-white/70 transition-all duration-150 hover:bg-white/10 hover:text-white', active && 'bg-white/15 font-medium text-white shadow-sm', collapsed && 'justify-center')}>
                      {active && !collapsed && <span aria-hidden className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-primary" />}
                      <i.icon className="h-4 w-4 shrink-0" aria-hidden />
                      {!collapsed && <span className="truncate">{highlight(i.label)}</span>}
                      {chatUnread > 0 && <span className={cn('rounded-full bg-primary px-1.5 text-[10px] leading-4 text-white', collapsed ? 'absolute right-1 top-0.5' : 'ml-auto')}>{chatUnread > 99 ? '99+' : chatUnread}</span>}
                    </button>
                  );
                }
                return (
                  <NavLink key={i.to} to={i.to} onClick={() => setNavQuery('')} title={collapsed ? i.label : undefined} aria-current={active ? 'page' : undefined} className={cn('group relative flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-white/70 transition-all duration-150 hover:bg-white/10 hover:text-white', active && 'bg-white/15 font-medium text-white shadow-sm', collapsed && 'justify-center')}>
                    {active && !collapsed && <span aria-hidden className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full bg-primary" />}
                    <i.icon className="h-4 w-4 shrink-0 transition-transform duration-150 group-hover:scale-105" aria-hidden />
                    {!collapsed && <span className="truncate">{highlight(i.label)}</span>}
                  </NavLink>
                );
              })}
            </div>
          );
        })}
      </div>
    </nav>
  );

  return (
    <div className="flex h-full overflow-hidden">
      <aside className={cn('hidden shrink-0 bg-navy transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] md:block', collapsed ? 'w-16' : 'w-64')}>{sidebar}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="animate-fade-in absolute inset-0 bg-navy/60 backdrop-blur-[1px]" onClick={() => setMobileOpen(false)} />
          <aside className="animate-slide-in-left relative h-full w-72 bg-navy shadow-2xl">{sidebar}</aside>
        </div>
      )}
      <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Subtle top navigation progress shimmer on route transitions */}
        <div
          key={`progress-${loc.pathname}`}
          aria-hidden="true"
          className="animate-nav-progress pointer-events-none absolute inset-x-0 top-0 z-30 h-[2px] bg-gradient-to-r from-primary via-accent to-primary"
        />
        <header className="flex h-14 items-center gap-2 border-b border-border bg-surface px-3">
          <Button variant="ghost" size="icon" className="md:hidden" aria-label="Open menu" onClick={() => setMobileOpen(true)}><MenuIcon className="h-5 w-5" /></Button>
          <Button variant="ghost" size="icon" className="hidden md:inline-flex" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleSidebar}>{collapsed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}</Button>
          {me?.kind !== 'CLIENT' && <GlobalSearch />}
          <div className="ml-auto flex items-center gap-1">
            {timerShown !== null && <Link to="/time/timer" className="mr-1 hidden items-center gap-1 rounded-md bg-accent/10 px-2 py-1 text-xs font-medium text-accent sm:flex"><TimerIcon className="h-3.5 w-3.5" />{duration(timerShown)}</Link>}
            {me?.kind !== 'CLIENT' && <DropdownMenu trigger={<Button variant="outline" size="sm" aria-label="Quick create"><Plus className="h-4 w-4" /><span className="hidden sm:inline">Create</span></Button>} items={[
              ...(can('leads.create') ? [{ label: 'Lead', onSelect: () => nav('/r/leads?new=1') }] : []),
              ...(can('clients.create') ? [{ label: 'Client', onSelect: () => nav('/r/clients?new=1') }] : []),
              ...(can('projects.create') ? [{ label: 'Project', onSelect: () => nav('/projects?new=1') }] : []),
              ...(can('projects.tasks.edit') ? [{ label: 'Task', onSelect: () => nav('/tasks?new=1') }] : []),
              ...(can('social.content.create') ? [{ label: 'Content item', onSelect: () => nav('/social/calendar?new=1') }] : []),
              ...(can('finance.invoices.manage') ? [{ label: 'Invoice', onSelect: () => nav('/finance/invoices/new') }] : []),
              ...(can('finance.expenses.submit') ? [{ label: 'Expense / claim', onSelect: () => nav('/finance/expenses?new=1') }] : []),
              ...(can('leave.request') ? [{ label: 'Leave request', onSelect: () => nav('/time/leave?new=1') }] : []),
            ]} />}
            {chatAllowed && !onChatPage && <Button variant="ghost" size="icon" className={cn('relative', panelVisible && 'bg-muted')} aria-label={`Internal chat${chatUnread ? `, ${chatUnread} unread` : ''}`} aria-pressed={panelVisible} onClick={() => setChatOpen(!chatOpen)}><MessageSquare className="h-4 w-4" />{chatUnread > 0 && <span className="absolute right-1 top-1 min-w-[16px] rounded-full bg-primary px-1 text-[10px] leading-4 text-white">{chatUnread > 99 ? '99+' : chatUnread}</span>}</Button>}
            <DropdownMenu trigger={<Button variant="ghost" size="icon" aria-label="Theme">{theme === 'dark' ? <Moon className="h-4 w-4" /> : theme === 'light' ? <Sun className="h-4 w-4" /> : <Monitor className="h-4 w-4" />}</Button>} items={(['light', 'dark', 'system'] as Theme[]).map((t) => ({ label: t[0].toUpperCase() + t.slice(1), onSelect: () => { setTheme(t); put('/auth/me/preferences', { theme: t }).catch(() => undefined); } }))} />
            <DropdownMenu trigger={<Button variant="ghost" size="icon" aria-label={`Notifications${notifications.data?.unread ? `, ${notifications.data.unread} unread` : ''}`} className="relative"><Bell className="h-4 w-4" />{!!notifications.data?.unread && <span className="absolute right-1 top-1 min-w-[16px] rounded-full bg-danger px-1 text-[10px] leading-4 text-white">{notifications.data.unread > 99 ? '99+' : notifications.data.unread}</span>}</Button>} items={[
              ...(notifications.data?.data ?? []).slice(0, 8).map((n) => ({ label: <span className={cn('block max-w-[280px]', !n.readAt && 'font-medium')}><span className="block truncate">{n.title}</span><span className="block truncate text-xs text-subtle">{fmtDateTime(n.createdAt)} · {n.body}</span></span>, onSelect: () => { post('/notifications/read', { ids: [n.id] }).then(() => qc.invalidateQueries({ queryKey: ['notifications'] })); if (n.link) nav(n.link); } })),
              'sep' as const,
              { label: 'Mark all as read', onSelect: () => post('/notifications/read', { all: true }).then(() => qc.invalidateQueries({ queryKey: ['notifications'] })) },
              { label: 'All notifications', onSelect: () => nav('/notifications') },
            ]} />
            <DropdownMenu trigger={<button className="ml-1 flex h-8 w-8 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-fg" aria-label="Account menu">{me?.name.split(' ').map((s) => s[0]).slice(0, 2).join('')}</button>} items={[
              { label: <span><span className="block font-medium">{me?.name}</span><span className="text-xs text-subtle">{me?.email}</span></span>, onSelect: () => nav('/account') },
              { label: 'Security & password', icon: <KeyRound className="h-4 w-4" />, onSelect: () => nav('/account') },
              'sep',
              { label: 'Sign out', icon: <LogOut className="h-4 w-4" />, onSelect: () => { void playSignOut(logout, () => nav('/login')); } },
            ]} />
          </div>
        </header>
        <main className="min-w-0 flex-1 overflow-y-auto p-4 md:p-6">
          <Suspense
            fallback={
              <div className="space-y-4">
                <Skeleton className="h-8 w-56" />
                <div className="grid gap-3 sm:grid-cols-4">
                  <Skeleton className="h-24" />
                  <Skeleton className="h-24" />
                  <Skeleton className="h-24" />
                  <Skeleton className="h-24" />
                </div>
                <Skeleton className="h-64" />
              </div>
            }
          >
            <div key={loc.pathname} className="animate-page-enter">
              <BackButton />
              <Outlet />
            </div>
          </Suspense>
        </main>
      </div>
      {me && me.kind !== 'CLIENT' && can('time.track') && <ClockInPrompt name={me.name} attendance={attendance.data?.data ?? null} loaded={attendance.isSuccess} />}
      {panelVisible && (
        <div className="fixed inset-0 z-40 flex justify-end lg:static lg:inset-auto lg:z-auto lg:flex-none">
          <div className="animate-fade-in absolute inset-0 bg-navy/40 lg:hidden" onClick={() => setChatOpen(false)} aria-hidden />
          <aside aria-label="Internal chat" className="animate-slide-in-right relative flex h-full w-full flex-col border-l border-border bg-surface shadow-2xl sm:w-[400px] lg:w-[360px] lg:shadow-none xl:w-[400px]">
            <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3">
              <MessageSquare className="h-4 w-4 text-primary" aria-hidden />
              <p className="flex-1 truncate text-sm font-semibold">Internal chat</p>
              <Button variant="ghost" size="icon" aria-label="Open chat full page" onClick={() => nav(chatThread ? `/chat/${chatThread}` : '/chat')}><ExternalLink className="h-4 w-4" /></Button>
              <Button variant="ghost" size="icon" aria-label="Close chat" onClick={() => setChatOpen(false)}><X className="h-4 w-4" /></Button>
            </div>
            <div className="min-h-0 flex-1">
              <Suspense fallback={<div className="space-y-2 p-3"><Skeleton className="h-10" /><Skeleton className="h-10" /><Skeleton className="h-10" /></div>}>
                <ChatWorkspace compact threadId={chatThread} onSelect={setChatThread} />
              </Suspense>
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}

function GlobalSearch() {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const ref = useRef<HTMLInputElement>(null);
  const r = useQuery({ queryKey: ['search', q], queryFn: () => get<{ data: { type: string; id: number; label: string; link: string }[] }>('/search', { q }), enabled: q.trim().length >= 2 });
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); ref.current?.focus(); } };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  return (
    <div className="relative w-full max-w-md">
      <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-subtle" aria-hidden />
      <Input ref={ref} value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder="Search clients, projects, tasks…  (Ctrl K)" className="pl-8" aria-label="Global search" role="combobox" aria-expanded={open} />
      {open && q.length >= 2 && (
        <div className="absolute z-30 mt-1 w-full rounded-md border border-border bg-surface p-1 shadow-lg" role="listbox">
          {r.isLoading ? <p className="p-2 text-sm text-subtle">Searching…</p> : !r.data?.data.length ? <p className="p-2 text-sm text-subtle">No results</p> : r.data.data.map((x) => (
            <button key={`${x.type}-${x.id}`} role="option" aria-selected="false" className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-muted" onMouseDown={() => { nav(x.link); setQ(''); }}>
              <span className="truncate">{x.label}</span><span className="text-xs capitalize text-subtle">{x.type}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Back button on every page except the home dashboards: returns to the previous
 * page, or to the parent page when there is no in-app history (opened from a link).
 */
/** Parent paths that are not pages themselves → the list page to go back to. */
const BACK_PARENT: Record<string, string> = {
  'sales/leads': '/r/leads', clients: '/r/clients', trials: '/campaigns', 'social/content': '/social', 'finance/journals': '/finance', 'portal/content': '/portal',
};
const NO_INDEX = new Set(['r', 'time', 'admin', 'sales']);

function BackButton() {
  const loc = useLocation();
  const nav = useNavigate();
  if (['/', '/portal', '/chat'].includes(loc.pathname) || loc.pathname.startsWith('/chat/')) return null;
  const goBack = () => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) { nav(-1); return; }
    const parent = loc.pathname.split('/').filter(Boolean).slice(0, -1).join('/');
    nav(BACK_PARENT[parent] ?? (parent && !NO_INDEX.has(parent) ? `/${parent}` : '/'));
  };
  return (
    <button type="button" onClick={goBack} className="mb-3 inline-flex items-center gap-1.5 rounded-md px-2 py-1 -ml-2 text-sm font-medium text-subtle transition-colors hover:bg-muted hover:text-fg">
      <ArrowLeft className="h-4 w-4" aria-hidden />Back
    </button>
  );
}
