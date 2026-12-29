import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Play, Pause, Square, Coffee, LogIn, LogOut } from 'lucide-react';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid } from 'recharts';
import { get, post, del } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, Confirm, DataTable, EmptyState, Field, Input, Kpi, Modal, PageHeader, Select, Skeleton, statusTone } from '@/components/ui';
import { RefSelect } from '@/modules/resources/ResourceForm';
import { ResourceListPage } from '@/modules/resources/ResourcePages';
import { CUSTOM_CREATE } from '@/modules/resources/customCreate';
import { addDays, duration, fmtDate, fmtDateTime, hours, today, toLocalInput, fromLocalInput, titleCase } from '@/lib/utils';

export function TimerPage() {
  const qc = useQueryClient();
  const timer = useQuery({ queryKey: ['timer'], queryFn: () => get<{ data: any }>('/time/timer'), refetchInterval: 30_000 });
  const [link, setLink] = useState({ taskId: null as number | null, projectId: null as number | null, contentItemId: null as number | null, description: '', billable: true });
  const [, force] = useState(0);
  useEffect(() => { const t = setInterval(() => force((x) => x + 1), 1000); return () => clearInterval(t); }, []);
  const range = { from: addDays(today(), -6), to: today() };
  const entries = useQuery({ queryKey: ['entries', range], queryFn: () => get<{ data: any[]; summary: any }>('/time/entries', range) });
  const [manual, setManual] = useState(false);
  const t = timer.data?.data;
  // Elapsed comes from the server; we only add seconds since the last fetch.
  const elapsed = t ? t.elapsedSeconds + (t.status === 'RUNNING' ? Math.floor((Date.now() - timer.dataUpdatedAt) / 1000) : 0) : 0;
  const act = async (path: string, body?: Record<string, unknown>) => { try { await post(path, body); qc.invalidateQueries({ queryKey: ['timer'] }); qc.invalidateQueries({ queryKey: ['entries'] }); } catch (e) { toast.error((e as Error).message); } };
  return (
    <div className="space-y-4">
      <PageHeader title="My timer" description="Times are recorded on the server, so refreshing or closing the browser never loses time." actions={<Button variant="outline" onClick={() => setManual(true)}>Add manual entry</Button>} />
      <Card>
        {t ? (
          <div className="flex flex-wrap items-center gap-4">
            <div><p className="text-4xl font-semibold tabular" aria-live="polite">{duration(elapsed)}</p><p className="text-sm text-subtle">{t.task?.title ?? t.project?.name ?? t.description ?? 'Untitled'} · <Badge tone={t.status === 'RUNNING' ? 'success' : 'warning'}>{titleCase(t.status)}</Badge></p></div>
            <div className="ml-auto flex gap-2">
              {t.status === 'RUNNING' ? <Button variant="outline" onClick={() => act('/time/timer/pause')}><Pause className="h-4 w-4" />Pause</Button> : <Button variant="outline" onClick={() => act('/time/timer/resume')}><Play className="h-4 w-4" />Resume</Button>}
              <Button variant="danger" onClick={() => act('/time/timer/stop')}><Square className="h-4 w-4" />Stop</Button>
            </div>
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-4">
            <Field label="Task"><RefSelect resource="tasks" value={link.taskId} onChange={(v) => setLink({ ...link, taskId: v })} /></Field>
            <Field label="Project (if no task)"><RefSelect resource="projects" value={link.projectId} onChange={(v) => setLink({ ...link, projectId: v })} /></Field>
            <Field label="Content item"><RefSelect resource="content-items" value={link.contentItemId} onChange={(v) => setLink({ ...link, contentItemId: v })} /></Field>
            <Field label="Description"><Input value={link.description} onChange={(e) => setLink({ ...link, description: e.target.value })} /></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={link.billable} onChange={(e) => setLink({ ...link, billable: e.target.checked })} />Billable</label>
            <div className="sm:col-span-3 flex justify-end"><Button onClick={() => act('/time/timer/start', link)}><Play className="h-4 w-4" />Start timer</Button></div>
          </div>
        )}
      </Card>
      <div className="grid gap-3 sm:grid-cols-4">
        <Kpi label="Last 7 days" value={entries.data ? hours(entries.data.summary.total) : '…'} />
        <Kpi label="Billable" value={entries.data ? hours(entries.data.summary.billable) : '…'} />
        <Kpi label="Non-billable" value={entries.data ? hours(entries.data.summary.nonBillable) : '…'} />
        <Kpi label="Overtime" value={entries.data ? hours(entries.data.summary.overtime) : '…'} />
      </div>
      <DataTable loading={entries.isLoading} rows={entries.data?.data ?? []} columns={[
        { key: 'startedAt', header: 'Start', cell: (e) => fmtDateTime(e.startedAt) },
        { key: 'what', header: 'Work', cell: (e) => e.task?.title ?? e.project?.name ?? e.description ?? '—' },
        { key: 'client', header: 'Client', cell: (e) => e.client?.name ?? 'Internal' },
        { key: 'durationMinutes', header: 'Duration', align: 'right', cell: (e) => hours(e.durationMinutes) },
        { key: 'billable', header: 'Billable', cell: (e) => (e.billable ? 'Yes' : 'No') },
        { key: 'source', header: 'Source', cell: (e) => <Badge>{titleCase(e.source)}</Badge> },
        { key: 'locked', header: '', cell: (e) => e.locked ? <Badge tone="warning">Locked</Badge> : e.status === 'STOPPED' ? <Button size="sm" variant="ghost" onClick={async () => { await del(`/time/entries/${e.id}`); qc.invalidateQueries({ queryKey: ['entries'] }); }}>Delete</Button> : null },
      ]} empty={<EmptyState title="No time recorded in the last 7 days" />} />
      <ManualEntry open={manual} onOpenChange={setManual} onDone={() => qc.invalidateQueries({ queryKey: ['entries'] })} />
    </div>
  );
}

function ManualEntry({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [f, setF] = useState({ startedAt: toLocalInput(new Date(Date.now() - 3600_000).toISOString()), endedAt: toLocalInput(new Date().toISOString()), taskId: null as number | null, projectId: null as number | null, description: '', billable: true, overtime: false });
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Manual time entry" footer={<Button onClick={async () => { try { await post('/time/entries', { ...f, startedAt: fromLocalInput(f.startedAt), endedAt: fromLocalInput(f.endedAt) }); toast.success('Saved'); onOpenChange(false); onDone(); } catch (e) { toast.error((e as Error).message); } }}>Save entry</Button>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Start"><Input type="datetime-local" value={f.startedAt} onChange={(e) => setF({ ...f, startedAt: e.target.value })} /></Field>
        <Field label="End"><Input type="datetime-local" value={f.endedAt} onChange={(e) => setF({ ...f, endedAt: e.target.value })} /></Field>
        <Field label="Task"><RefSelect resource="tasks" value={f.taskId} onChange={(v) => setF({ ...f, taskId: v })} /></Field>
        <Field label="Project"><RefSelect resource="projects" value={f.projectId} onChange={(v) => setF({ ...f, projectId: v })} /></Field>
        <div className="sm:col-span-2"><Field label="Description"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.billable} onChange={(e) => setF({ ...f, billable: e.target.checked })} />Billable</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.overtime} onChange={(e) => setF({ ...f, overtime: e.target.checked })} />Overtime</label>
      </div>
    </Modal>
  );
}

export function TimesheetsPage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [type, setType] = useState('weekly');
  const [date, setDate] = useState(today());
  const q = useQuery({ queryKey: ['timesheet', type, date], queryFn: () => get<{ data: any }>('/time/timesheets/current', { type, date }) });
  const review = useQuery({ queryKey: ['timesheet-review'], queryFn: () => get<{ data: any[] }>('/time/timesheets/review'), enabled: can('time.approve') });
  const [corr, setCorr] = useState<any>(null);
  const [reason, setReason] = useState('');
  const ts = q.data?.data;
  const chart = ts ? Object.entries(ts.summary.byDay as Record<string, number>).sort().map(([d, m]) => ({ day: d.slice(5), hours: Math.round((m / 60) * 10) / 10 })) : [];
  return (
    <div className="space-y-4">
      <PageHeader title="Timesheets" actions={<><Select value={type} onChange={(e) => setType(e.target.value)} className="w-auto" aria-label="Period"><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></Select><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} className="w-auto" aria-label="Date" /></>} />
      {!ts ? <Skeleton className="h-60" /> : (
        <>
          <Card title={`${titleCase(ts.periodType)} timesheet ${fmtDate(ts.periodStart)} – ${fmtDate(ts.periodEnd)}`} actions={<span className="flex items-center gap-2"><Badge tone={statusTone(ts.status)}>{titleCase(ts.status)}</Badge>{['DRAFT', 'REJECTED', 'CORRECTION_REQUESTED'].includes(ts.status) && <Button size="sm" onClick={async () => { try { await post(`/time/timesheets/${ts.id}/submit`); toast.success('Submitted for approval'); qc.invalidateQueries({ queryKey: ['timesheet'] }); } catch (e) { toast.error((e as Error).message); } }}>Submit</Button>}</span>}>
            <div className="grid gap-3 sm:grid-cols-4"><Kpi label="Total" value={hours(ts.summary.total)} /><Kpi label="Billable" value={hours(ts.summary.billable)} /><Kpi label="Non-billable" value={hours(ts.summary.nonBillable)} /><Kpi label="Overtime" value={hours(ts.summary.overtime)} /></div>
            {ts.reviewNote && <p className="mt-3 rounded bg-warning/10 p-2 text-sm">Reviewer note: {ts.reviewNote}</p>}
            {chart.length > 0 && <div className="mt-4"><ResponsiveContainer width="100%" height={180}><BarChart data={chart}><CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" /><XAxis dataKey="day" fontSize={11} /><YAxis fontSize={11} /><Tooltip /><Bar dataKey="hours" fill="rgb(var(--primary))" radius={[3, 3, 0, 0]} /></BarChart></ResponsiveContainer></div>}
          </Card>
          <DataTable rows={ts.entries} columns={[{ key: 'startedAt', header: 'Start', cell: (e) => fmtDateTime(e.startedAt) }, { key: 'description', header: 'Description', cell: (e) => e.description ?? '—' }, { key: 'durationMinutes', header: 'Duration', align: 'right', cell: (e) => hours(e.durationMinutes) }, { key: 'billable', header: 'Billable', cell: (e) => (e.billable ? 'Yes' : 'No') }, { key: 'c', header: '', cell: (e) => e.locked ? <Button size="sm" variant="outline" onClick={() => setCorr(e)}>Request correction</Button> : null }]} empty={<EmptyState title="No time in this period" />} />
        </>
      )}
      {can('time.approve') && <Card title="Team timesheets awaiting review">{!review.data?.data.length ? <EmptyState title="Nothing to review" /> : <ul className="text-sm">{review.data.data.map((r) => <li key={r.id} className="flex justify-between border-b border-border py-1.5 last:border-0"><span>{r.user.name} · {fmtDate(r.periodStart)} – {fmtDate(r.periodEnd)} · {hours(r.totalMinutes)}</span><Link to="/approvals?type=timesheet" className="text-primary hover:underline">Review</Link></li>)}</ul>}</Card>}
      <Modal open={!!corr} onOpenChange={(o) => !o && setCorr(null)} title="Request a time correction" footer={<Button disabled={reason.trim().length < 5} onClick={async () => { const s = (document.getElementById('cs') as HTMLInputElement).value, e = (document.getElementById('ce') as HTMLInputElement).value; try { await post(`/time/entries/${corr.id}/corrections`, { reason, startedAt: fromLocalInput(s), endedAt: fromLocalInput(e) }); toast.success('Correction requested'); setCorr(null); setReason(''); } catch (err) { toast.error((err as Error).message); } }}>Submit</Button>}>
        {corr && <div className="grid gap-3 sm:grid-cols-2"><Field label="Correct start"><Input id="cs" type="datetime-local" defaultValue={toLocalInput(corr.startedAt)} /></Field><Field label="Correct end"><Input id="ce" type="datetime-local" defaultValue={toLocalInput(corr.endedAt)} /></Field><div className="sm:col-span-2"><Field label="Reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field></div><p className="text-xs text-subtle sm:col-span-2">Approved time is never edited silently. Your manager approves the correction and both values stay in the audit log.</p></div>}
      </Modal>
    </div>
  );
}

export function WorkloadPage() {
  const [range, setRange] = useState({ from: today(), to: addDays(today(), 13), departmentId: null as number | null });
  const q = useQuery({ queryKey: ['workload', range], queryFn: () => get<{ data: any[] }>('/time/workload', range) });
  const [reassign, setReassign] = useState<any>(null);
  const [to, setTo] = useState<number | null>(null);
  return (
    <div className="space-y-4">
      <PageHeader title="Team workload" description="Allocated = remaining estimates of open tasks due in the period. Available = schedule minus holidays and approved leave." actions={<><Input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} className="w-auto" aria-label="From" /><Input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} className="w-auto" aria-label="To" /><div className="w-56"><RefSelect resource="departments" value={range.departmentId} onChange={(v) => setRange({ ...range, departmentId: v })} placeholder="All departments" /></div></>} />
      {q.isLoading ? <Skeleton className="h-80" /> : !q.data?.data.length ? <EmptyState title="No employees with user accounts in scope" /> : (
        <div className="grid gap-3 lg:grid-cols-2">
          {q.data.data.map((r) => (
            <Card key={r.employeeId} title={<span>{r.name} <span className="text-xs font-normal text-subtle">{r.department}</span></span>} actions={<Badge tone={r.band === 'over' ? 'danger' : r.band === 'under' ? 'warning' : 'success'}>{r.band === 'over' ? 'Over-allocated' : r.band === 'under' ? 'Under-utilised' : 'Balanced'}</Badge>}>
              <div className="mb-2 flex justify-between text-xs text-subtle"><span>Allocated {hours(r.allocatedMinutes)} of {hours(r.availableMinutes)} available</span><span>Actual {hours(r.actualMinutes)}</span></div>
              <div className="h-2.5 rounded bg-muted"><div className={`h-2.5 rounded ${r.band === 'over' ? 'bg-danger' : 'bg-primary'}`} style={{ width: `${Math.min(100, r.allocationPct ?? 0)}%` }} /></div>
              <p className="mt-2 text-xs text-subtle">{r.openTasks} open · {r.overdueTasks} overdue · {r.leaveDays} leave day(s)</p>
              <ul className="mt-2 space-y-1 text-sm">{r.upcoming.map((t: any) => <li key={t.id} className="flex justify-between"><Link to={`/tasks/${t.id}`} className="truncate hover:underline">{t.title}</Link><span className="flex items-center gap-2 text-xs text-subtle">{fmtDate(t.dueDate)}<button className="text-primary hover:underline" onClick={() => setReassign({ task: t, from: r.userId })}>Reassign</button></span></li>)}</ul>
            </Card>
          ))}
        </div>
      )}
      <Modal open={!!reassign} onOpenChange={(o) => !o && setReassign(null)} title={`Reassign: ${reassign?.task.title ?? ''}`} footer={<Button disabled={!to} onClick={async () => { const d = await get<{ data: any }>(`/tasks/${reassign.task.id}/detail`); const keep = d.data.assignees.filter((a: any) => a.role === 'assignee' && a.userId !== reassign.from).map((a: any) => a.userId); const { put } = await import('@/lib/api'); await put(`/tasks/${reassign.task.id}/assignees`, { assigneeIds: [...keep, to], reviewerIds: d.data.assignees.filter((a: any) => a.role === 'reviewer').map((a: any) => a.userId) }); toast.success('Reassigned'); setReassign(null); q.refetch(); }}>Reassign</Button>}>
        <Field label="New assignee"><RefSelect resource="users" value={to} onChange={setTo} /></Field>
      </Modal>
    </div>
  );
}

/**
 * Minutes worked on an attendance record: clock-in to clock-out (or now, while
 * still clocked in) minus breaks. Closed records use the stored break total;
 * open ones add up the breaks so far, including one that is still running.
 */
export function workedMinutes(r: { clockInAt: string; clockOutAt?: string | null; breakMinutes?: number; breaks?: { startedAt: string; endedAt?: string | null }[] }, now = Date.now()): number {
  const end = r.clockOutAt ? new Date(r.clockOutAt).getTime() : now;
  const breakMs = r.clockOutAt ? (r.breakMinutes ?? 0) * 60_000 : (r.breaks ?? []).reduce((n, b) => n + Math.max(0, (b.endedAt ? new Date(b.endedAt).getTime() : now) - new Date(b.startedAt).getTime()), 0);
  return Math.max(0, Math.floor((end - new Date(r.clockInAt).getTime() - breakMs) / 60_000));
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PERIODS: Record<string, string> = {
  today: 'Today', yesterday: 'Yesterday', thisWeek: 'This week', lastWeek: 'Last week', last7: 'Last 7 days', thisMonth: 'This month', lastMonth: 'Last month',
  last30: 'Last 30 days', last90: 'Last 90 days', thisYear: 'This year', lastYear: 'Last year', month: 'Specific month…', year: 'Specific year…', custom: 'Custom range…',
};
const lastDayOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const pad = (n: number) => String(n).padStart(2, '0');

/** Resolves a period filter to an inclusive from/to range of Colombo dates plus a human label. */
export function attendanceRange(f: { period: string; month: number; year: number; from: string; to: string }, t = today()): { from: string; to: string; label: string } {
  const [ty, tm] = [Number(t.slice(0, 4)), Number(t.slice(5, 7))];
  const monday = addDays(t, 1 - (((new Date(`${t}T00:00:00Z`).getUTCDay() + 6) % 7) + 1));
  const monthRange = (y: number, m: number) => ({ from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(lastDayOfMonth(y, m))}`, label: `${MONTHS[m - 1]} ${y}` });
  switch (f.period) {
    case 'today': return { from: t, to: t, label: 'Today' };
    case 'yesterday': return { from: addDays(t, -1), to: addDays(t, -1), label: 'Yesterday' };
    case 'thisWeek': return { from: monday, to: t, label: 'This week' };
    case 'lastWeek': return { from: addDays(monday, -7), to: addDays(monday, -1), label: 'Last week' };
    case 'last7': return { from: addDays(t, -6), to: t, label: 'Last 7 days' };
    case 'thisMonth': return { ...monthRange(ty, tm), to: t };
    case 'lastMonth': return tm === 1 ? monthRange(ty - 1, 12) : monthRange(ty, tm - 1);
    case 'last90': return { from: addDays(t, -89), to: t, label: 'Last 90 days' };
    case 'thisYear': return { from: `${ty}-01-01`, to: t, label: String(ty) };
    case 'lastYear': return { from: `${ty - 1}-01-01`, to: `${ty - 1}-12-31`, label: String(ty - 1) };
    case 'month': return monthRange(f.year, f.month);
    case 'year': return { from: `${f.year}-01-01`, to: `${f.year}-12-31`, label: String(f.year) };
    case 'custom': return f.from && f.to && f.from <= f.to ? { from: f.from, to: f.to, label: `${fmtDate(f.from)} – ${fmtDate(f.to)}` } : { from: addDays(t, -29), to: t, label: 'Last 30 days' };
    default: return { from: addDays(t, -29), to: t, label: 'Last 30 days' };
  }
}

export function AttendancePage() {
  const { can } = useAuth();
  const qc = useQueryClient();
  const manage = can('attendance.manage');
  const teamView = manage || can('time.view_team');
  const todayQ = useQuery({ queryKey: ['attendance-today'], queryFn: () => get<{ data: any }>('/time/attendance/today'), refetchInterval: 60_000 });
  const t0 = today();
  const blank = { period: 'last30', month: Number(t0.slice(5, 7)), year: Number(t0.slice(0, 4)), from: addDays(t0, -29), to: t0, userId: null as number | null, departmentId: null as number | null, status: '', source: '', search: '' };
  const [f, setF] = useState(blank);
  const set = (p: Partial<typeof blank>) => setF((x) => ({ ...x, ...p }));
  const r = attendanceRange(f);
  const params: Record<string, string | number> = { from: r.from, to: r.to };
  if (f.userId) params.userId = f.userId;
  if (f.departmentId) params.departmentId = f.departmentId;
  if (f.status) params.status = f.status;
  if (f.source) params.source = f.source;
  const list = useQuery({ queryKey: ['attendance', params], queryFn: () => get<{ data: any[] }>('/time/attendance', params) });
  const a = todayQ.data?.data;
  const openBreak = a?.breaks?.find((b: any) => !b.endedAt);
  const term = f.search.trim().toLowerCase();
  const rows = (list.data?.data ?? []).filter((x) => !term || x.user.name.toLowerCase().includes(term) || (x.user.employee?.department?.name ?? '').toLowerCase().includes(term));
  const years = Array.from({ length: 8 }, (_, i) => Number(t0.slice(0, 4)) - i);
  const filtered = f.period !== 'last30' || f.userId || f.departmentId || f.status || f.source || f.search;
  const totals = Object.values(rows.reduce<Record<number, { id: number; name: string; minutes: number; days: Set<string> }>>((m, r) => {
    const t = (m[r.user.id] ??= { id: r.user.id, name: r.user.name, minutes: 0, days: new Set() });
    t.minutes += workedMinutes(r); t.days.add(String(r.workDate).slice(0, 10));
    return m;
  }, {})).sort((x, y) => y.minutes - x.minutes);
  const allMinutes = totals.reduce((n, t) => n + t.minutes, 0);
  const act = async (x: string) => { try { await post(`/time/attendance/${x}`); qc.invalidateQueries({ queryKey: ['attendance-today'] }); qc.invalidateQueries({ queryKey: ['attendance'] }); qc.invalidateQueries({ queryKey: ['me-dashboard'] }); } catch (e) { toast.error((e as Error).message); } };
  return (
    <div className="space-y-4">
      <PageHeader title="Attendance" description={`${manage ? 'All employees' : 'Your attendance'} · ${r.label} (${fmtDate(r.from)} – ${fmtDate(r.to)})`} />
      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm">{a && <span className="mr-2 font-semibold">Worked today: {hours(workedMinutes(a))}</span>}{!a ? 'Not clocked in today.' : a.clockOutAt ? `${a.autoClockedOut ? 'Automatically clocked out' : 'Clocked out'} at ${fmtDateTime(a.clockOutAt)}.` : `Clocked in at ${fmtDateTime(a.clockInAt)}${openBreak ? ' · on a break' : ''}.`}</p>
          <div className="ml-auto flex gap-2">
            {(!a || a.clockOutAt) && <Button onClick={() => act('clock-in')}><LogIn className="h-4 w-4" />Clock in</Button>}
            {a && !a.clockOutAt && (openBreak ? <Button variant="outline" onClick={() => act('break-end')}><Coffee className="h-4 w-4" />End break</Button> : <Button variant="outline" onClick={() => act('break-start')}><Coffee className="h-4 w-4" />Start break</Button>)}
            {a && !a.clockOutAt && <Button variant="danger" onClick={() => act('clock-out')}><LogOut className="h-4 w-4" />Clock out</Button>}
          </div>
        </div>
      </Card>
      <Card title="Filters" actions={filtered ? <Button size="sm" variant="ghost" onClick={() => setF(blank)}>Reset filters</Button> : undefined}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Period"><Select value={f.period} onChange={(e) => set({ period: e.target.value })} aria-label="Period">{Object.entries(PERIODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          {f.period === 'month' && <Field label="Month"><Select value={f.month} onChange={(e) => set({ month: Number(e.target.value) })} aria-label="Month">{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select></Field>}
          {(f.period === 'month' || f.period === 'year') && <Field label="Year"><Select value={f.year} onChange={(e) => set({ year: Number(e.target.value) })} aria-label="Year">{years.map((y) => <option key={y} value={y}>{y}</option>)}</Select></Field>}
          {f.period === 'custom' && <Field label="From"><Input type="date" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} /></Field>}
          {f.period === 'custom' && <Field label="To"><Input type="date" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} /></Field>}
          {teamView && <Field label="Employee"><RefSelect resource="users" value={f.userId} onChange={(v) => set({ userId: v })} placeholder="All employees" /></Field>}
          {manage && <Field label="Department"><RefSelect resource="departments" value={f.departmentId} onChange={(v) => set({ departmentId: v })} placeholder="All departments" /></Field>}
          <Field label="Status"><Select value={f.status} onChange={(e) => set({ status: e.target.value })} aria-label="Status"><option value="">All</option><option value="open">Clocked in (open)</option><option value="closed">Clocked out</option><option value="manual">Clocked out by employee</option><option value="auto">Automatically clocked out</option></Select></Field>
          <Field label="Source"><Select value={f.source} onChange={(e) => set({ source: e.target.value })} aria-label="Source"><option value="">All</option><option value="web">Web</option><option value="sales_shift">Sales shift (imported)</option></Select></Field>
          {teamView && <Field label="Search"><Input value={f.search} onChange={(e) => set({ search: e.target.value })} placeholder="Name or department" /></Field>}
        </div>
        <p className="mt-2 text-xs text-subtle">{rows.length} record(s) · {fmtDate(r.from)} – {fmtDate(r.to)}{rows.length >= 5000 ? ' · showing the first 5,000; narrow the filters to see the rest' : ''}</p>
      </Card>
      {totals.length > 0 && (totals.length === 1 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Kpi label={`Worked (${r.label})`} value={hours(totals[0].minutes)} hint={`${totals[0].days.size} day(s) attended`} />
          <Kpi label="Average per day" value={hours(Math.floor(totals[0].minutes / Math.max(1, totals[0].days.size)))} hint="Excluding breaks" />
          <Kpi label="Auto clock-outs" value={rows.filter((x) => x.autoClockedOut).length} hint="Idle or end-of-day" />
        </div>
      ) : (
        <Card title="Worked hours by employee" description={`${r.label}, excluding breaks · ${hours(allMinutes)} in total`}>
          <DataTable rows={totals} columns={[{ key: 'name', header: 'Employee', cell: (t) => t.name }, { key: 'days', header: 'Days attended', align: 'right', cell: (t) => t.days.size }, { key: 'minutes', header: 'Worked hours', align: 'right', cell: (t) => <span className="font-medium tabular">{hours(t.minutes)}</span> }, { key: 'avg', header: 'Average per day', align: 'right', cell: (t) => hours(Math.floor(t.minutes / Math.max(1, t.days.size))) }]} />
        </Card>
      ))}
      <DataTable loading={list.isLoading} rows={rows} columns={[{ key: 'user', header: 'Employee', cell: (r) => r.user.name }, { key: 'workDate', header: 'Date', cell: (r) => fmtDate(r.workDate) }, { key: 'clockInAt', header: 'In', cell: (r) => fmtDateTime(r.clockInAt) }, { key: 'clockOutAt', header: 'Out', cell: (r) => r.clockOutAt ? <span>{fmtDateTime(r.clockOutAt)}{r.autoClockedOut && <Badge tone="warning" className="ml-1">Auto</Badge>}</span> : '—' }, { key: 'breakMinutes', header: 'Breaks', align: 'right', cell: (r) => `${r.clockOutAt ? r.breakMinutes : Math.floor((r.breaks ?? []).reduce((n: number, b: any) => n + ((b.endedAt ? new Date(b.endedAt).getTime() : Date.now()) - new Date(b.startedAt).getTime()), 0) / 60_000)} min` }, { key: 'worked', header: 'Worked', align: 'right', cell: (r) => <span className="font-medium tabular">{hours(workedMinutes(r))}{!r.clockOutAt && <Badge tone="info" className="ml-1">so far</Badge>}</span> }, { key: 'source', header: 'Source', cell: (r) => <Badge>{r.source}</Badge> }]} />
    </div>
  );
}

/** Pending leave the user may decide, with Accept / Reject. Hidden when there is nothing to review. */
function LeaveToReview() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['leave-to-review'], queryFn: () => get<{ data: any[] }>('/time/leave/to-review') });
  const [busy, setBusy] = useState<number | null>(null);
  const [rejecting, setRejecting] = useState<any>(null);
  const rows = q.data?.data ?? [];
  async function decide(l: any, decision: 'APPROVED' | 'REJECTED', comment?: string) {
    await post(`/approvals/${l.approvalId}/decision`, { decision, comment });
    toast.success(decision === 'APPROVED' ? 'Leave accepted' : 'Leave rejected');
    for (const queryKey of [['leave-to-review'], ['leave-balances'], ['r', 'leave-requests'], ['approvals'], ['approval', String(l.approvalId)]]) qc.invalidateQueries({ queryKey });
  }
  async function accept(l: any) {
    setBusy(l.id);
    try { await decide(l, 'APPROVED'); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  }
  if (q.isError) return <Card title="Leave requests to review"><p role="alert" className="text-sm text-danger">{(q.error as Error).message}</p></Card>;
  if (!rows.length) return null;
  return (
    <Card title="Leave requests to review" description="Earliest start date first">
      <ul className="divide-y divide-border">
        {rows.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div className="min-w-0 text-sm">
              <Link to={`/approvals/${l.approvalId}`} className="font-medium hover:underline">{l.employee.name}</Link>
              <p className="text-xs text-subtle">{l.leaveType.name} · {fmtDate(l.startDate)} – {fmtDate(l.endDate)} · {Number(l.days)} day(s)</p>
              {l.reason && <p className="mt-1 whitespace-pre-line">{l.reason}</p>}
            </div>
            <div className="flex gap-2">
              <Button size="sm" loading={busy === l.id} disabled={busy !== null} onClick={() => accept(l)}>Accept</Button>
              <Button size="sm" variant="danger" disabled={busy !== null} onClick={() => setRejecting(l)}>Reject</Button>
            </div>
          </li>
        ))}
      </ul>
      <Confirm key={rejecting?.id ?? 'none'} open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)} danger requireReason confirmLabel="Reject leave" title="Reject this leave request?" body={rejecting ? `${rejecting.employee.name} will be told, with your reason.` : ''} onConfirm={(reason) => decide(rejecting, 'REJECTED', reason)} />
    </Card>
  );
}

export function LeavePage() {
  const [sp] = useSearchParams();
  const qc = useQueryClient();
  const balances = useQuery({ queryKey: ['leave-balances'], queryFn: () => get<{ data: any[] }>('/time/leave/balances') });
  const [open, setOpen] = useState(sp.get('new') === '1');
  const Create = CUSTOM_CREATE['leave-requests'];
  return (
    <div className="space-y-4">
      <PageHeader title="Leave" actions={<Button onClick={() => setOpen(true)}>Request leave</Button>} />
      <div className="grid gap-3 sm:grid-cols-4">{balances.data?.data.map((b) => <Kpi key={b.leaveTypeId} label={b.name} value={b.entitlement ? `${b.remaining} / ${b.entitlement}` : `${b.used} used`} hint={b.entitlement ? 'remaining / entitlement' : 'Entitlement not configured'} />)}</div>
      <LeaveToReview />
      <ResourceListPage resourceKey="leave-requests" embedded />
      <Modal open={open} onOpenChange={setOpen} title="Request leave"><Create onDone={() => { setOpen(false); qc.invalidateQueries({ queryKey: ['r', 'leave-requests'] }); qc.invalidateQueries({ queryKey: ['leave-to-review'] }); }} /></Modal>
    </div>
  );
}
