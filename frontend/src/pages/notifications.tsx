/** Notification centre: the signed-in user's own notifications with saved filters. */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, CheckCheck, Megaphone, RotateCcw } from 'lucide-react';
import { NOTIFICATION_CATEGORIES, NOTIFICATION_PRIORITIES, notificationCategory } from '@dulan/domain';
import { get, newRequestKey, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { usePersistentState } from '@/lib/usePersistentState';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, Modal, PageHeader, Pagination, Select, Skeleton, Textarea } from '@/components/ui';
import { cn, fmtDateTime, titleCase } from '@/lib/utils';

type Row = { id: number; type: string; title: string; body: string; link: string | null; readAt: string | null; createdAt: string; priority: string; category: string };
type Page = { data: Row[]; unread: number; unreadBy: Record<string, number>; total: number; page: number; pages: number };
type Pref = { type: string; inApp: boolean; email: boolean };
const NO_FILTERS = { category: '', state: '', priority: '', from: '', to: '' };
const categoryLabel = (key: string) => NOTIFICATION_CATEGORIES.find((c) => c.key === key)?.label ?? 'General';

export function NotificationsPage() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const { can } = useAuth();
  const [f, setF] = usePersistentState('notifications', NO_FILTERS);
  const [page, setPage] = useState(1);
  const patch = (next: Partial<typeof NO_FILTERS>) => { setPage(1); setF((x) => ({ ...x, ...next })); };
  const q = useQuery({ queryKey: ['notifications', 'all', f, page], queryFn: () => get<Page>('/notifications', { ...f, page, limit: 50 }), placeholderData: keepPreviousData });
  const [showPrefs, setShowPrefs] = useState(false);
  const [announce, setAnnounce] = useState(false);
  const active = Object.values(f).some(Boolean);
  const d = q.data;
  async function read(body: { ids?: number[]; all?: boolean; category?: string }) {
    try { await post('/notifications/read', body); await qc.invalidateQueries({ queryKey: ['notifications'] }); } catch (e) { toast.error((e as Error).message); }
  }
  const open = (n: Row) => { if (!n.readAt) void read({ ids: [n.id] }); if (n.link) nav(n.link); };
  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title="Notifications" description={`${d?.unread ?? 0} unread`} actions={<>
        {can('notifications.announce') && <Button onClick={() => setAnnounce(true)}><Megaphone className="h-4 w-4" />New announcement</Button>}
        <Button variant="outline" onClick={() => setShowPrefs(true)}>Preferences</Button>
        <Button variant="outline" disabled={!d?.unread} onClick={() => read({ all: true, category: f.category || undefined })}><CheckCheck className="h-4 w-4" />{f.category ? `Mark ${categoryLabel(f.category)} read` : 'Mark all read'}</Button>
      </>} />
      <div className="flex flex-wrap items-center gap-2">
        <Select className="w-auto" aria-label="Category" value={f.category} onChange={(e) => patch({ category: e.target.value })}><option value="">All categories</option>{NOTIFICATION_CATEGORIES.map((c) => <option key={c.key} value={c.key}>{c.label}{d?.unreadBy?.[c.key] ? ` (${d.unreadBy[c.key]} unread)` : ''}</option>)}</Select>
        <Select className="w-auto" aria-label="Read status" value={f.state} onChange={(e) => patch({ state: e.target.value })}><option value="">Read and unread</option><option value="unread">Unread</option><option value="read">Read</option></Select>
        <Select className="w-auto" aria-label="Priority" value={f.priority} onChange={(e) => patch({ priority: e.target.value })}><option value="">All priorities</option>{NOTIFICATION_PRIORITIES.map((p) => <option key={p} value={p}>{titleCase(p)}</option>)}</Select>
        <span className="flex items-center gap-1 text-xs text-subtle"><Input type="date" className="w-auto" aria-label="From date" value={f.from} max={f.to || undefined} onChange={(e) => patch({ from: e.target.value })} />–<Input type="date" className="w-auto" aria-label="To date" value={f.to} min={f.from || undefined} onChange={(e) => patch({ to: e.target.value })} /></span>
        {active && <Button variant="ghost" size="sm" onClick={() => patch(NO_FILTERS)}><RotateCcw className="h-4 w-4" />Reset filters</Button>}
      </div>
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !d ? <Skeleton className="h-64" /> : (
        <Card>{!d.data.length ? <EmptyState title={active ? 'Nothing matches these filters' : 'No notifications'} /> : <ul className="divide-y divide-border">{d.data.map((n) => (
          <li key={n.id} className={cn('flex items-start gap-3 py-2.5', n.readAt && 'opacity-70')}>
            <span className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', n.readAt ? 'bg-transparent' : 'bg-primary')} aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <button type="button" onClick={() => open(n)} className={cn('text-left text-sm hover:underline', !n.readAt && 'font-medium')}>{n.title}{!n.readAt && <span className="sr-only"> (unread)</span>}</button>
                <Badge>{categoryLabel(n.category)}</Badge>{n.priority === 'high' && <Badge tone="danger">High</Badge>}
              </div>
              <p className="whitespace-pre-wrap break-words text-sm text-subtle">{n.body}</p>
              <p className="text-xs text-subtle">{fmtDateTime(n.createdAt)}</p>
            </div>
            {!n.readAt && <Button size="icon" variant="ghost" aria-label={`Mark “${n.title}” as read`} onClick={() => read({ ids: [n.id] })}><Check className="h-4 w-4" /></Button>}
          </li>
        ))}</ul>}</Card>
      )}
      {d && <Pagination page={page} pages={d.pages} onPage={setPage} />}
      {showPrefs && <Preferences onClose={() => setShowPrefs(false)} />}
      {announce && <Announcement onClose={() => setAnnounce(false)} />}
    </div>
  );
}

function Preferences({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const prefs = useQuery({ queryKey: ['notification-prefs'], queryFn: () => get<{ data: Pref[] }>('/notifications/preferences') });
  const [changes, setChanges] = useState<Record<string, Partial<Pref>>>({});
  const [busy, setBusy] = useState(false);
  const rows = (prefs.data?.data ?? []).map((p) => ({ ...p, ...changes[p.type] }));
  const set = (type: string, next: Partial<Pref>) => setChanges((c) => ({ ...c, [type]: { ...c[type], ...next } }));
  async function save() {
    setBusy(true);
    try { await put('/notifications/preferences', { preferences: rows.map(({ type, inApp, email }) => ({ type, inApp, email })) }); await qc.invalidateQueries({ queryKey: ['notification-prefs'] }); toast.success('Preferences saved'); onClose(); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title="Notification preferences" footer={<Button loading={busy} disabled={!prefs.data} onClick={save}>Save</Button>}>
      {prefs.isError ? <ErrorState error={prefs.error} retry={() => prefs.refetch()} /> : <table className="w-full text-sm"><thead className="text-xs text-subtle"><tr><th className="text-left">Event</th><th>In-app</th><th>Email</th></tr></thead><tbody>{rows.map((p) => (
        <tr key={p.type} className="border-t border-border"><td className="py-1.5">{titleCase(p.type.replace(/[._]/g, ' '))}<span className="block text-xs text-subtle">{categoryLabel(notificationCategory(p.type))}</span></td>
          <td className="text-center"><input type="checkbox" checked={p.inApp} onChange={(e) => set(p.type, { inApp: e.target.checked })} aria-label={`${p.type} in-app`} /></td>
          <td className="text-center"><input type="checkbox" checked={p.email} onChange={(e) => set(p.type, { email: e.target.checked })} aria-label={`${p.type} email`} /></td></tr>
      ))}</tbody></table>}
    </Modal>
  );
}

function Announcement({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const roles = useQuery({ queryKey: ['announcement-roles'], queryFn: () => get<{ data: { id: number; name: string }[] }>('/notifications/announcement-roles') });
  const [f, setF] = useState({ title: '', body: '', priority: 'normal', roleIds: [] as number[] });
  const [requestKey] = useState(newRequestKey);
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    try { const r = await post<{ data: { recipients: number } }>('/notifications/announcements', { ...f, requestKey }); toast.success(`Announcement sent to ${r.data.recipients} people`); await qc.invalidateQueries({ queryKey: ['notifications'] }); onClose(); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title="Management announcement" description="Sent to all active staff, or only to the roles you choose."
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={f.title.trim().length < 3 || f.body.trim().length < 3} onClick={send}>Send announcement</Button></>}>
      <div className="space-y-3">
        <Field label="Title" required htmlFor="ann-title"><Input id="ann-title" maxLength={190} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Message" required htmlFor="ann-body"><Textarea id="ann-body" maxLength={4000} value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} /></Field>
        <Field label="Priority" htmlFor="ann-priority"><Select id="ann-priority" value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{NOTIFICATION_PRIORITIES.map((p) => <option key={p} value={p}>{titleCase(p)}</option>)}</Select></Field>
        <fieldset><legend className="text-xs font-medium text-subtle">Roles (none selected = all staff)</legend><div className="mt-1 grid gap-1 sm:grid-cols-2">{(roles.data?.data ?? []).map((r) => <label key={r.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.roleIds.includes(r.id)} onChange={(e) => setF({ ...f, roleIds: e.target.checked ? [...f.roleIds, r.id] : f.roleIds.filter((x) => x !== r.id) })} />{r.name}</label>)}</div></fieldset>
      </div>
    </Modal>
  );
}
