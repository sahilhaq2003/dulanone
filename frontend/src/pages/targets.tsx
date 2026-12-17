/**
 * Sales & Marketing Target Management: personal targets, the daily / weekly /
 * monthly dashboards, team performance, the sales funnel, verification of
 * manual achievements, period comparison reports and configuration.
 */
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Legend, Cell, PieChart, Pie, LineChart, Line, ReferenceLine } from 'recharts';
import { toast } from 'sonner';
import {
  AlertTriangle, CalendarClock, CheckCircle2, ChevronLeft, ChevronRight, CircleDashed, Download, Filter, Goal, Pencil, Plus, Settings2, Trash2, TrendingUp, Trophy, Users2,
} from 'lucide-react';
import { periodWindow, shiftPeriod } from '@dulan/domain';
import { get, post, put, del, download } from '@/lib/api';
import { Badge, Button, Card, DropdownMenu, EmptyState, ErrorState, Field, Input, Kpi, Modal, PageHeader, Select, Sheet, Skeleton, TabPanel, TabsBar, Textarea } from '@/components/ui';
import { cn, fmtDate, num, today, addDays } from '@/lib/utils';
import { ApprovalsPanel, Evaluated, Meta, PeoplePicker, STATUS, Status, StatusBadge, TargetCard, TargetDetailSheet, TargetFormModal, WEEKDAYS, fmtValue, priorityTone, ProgressBar, useMeta } from './targetParts';

type View = 'daily' | 'weekly' | 'monthly' | 'custom';
const VIEW_LABEL: Record<View, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', custom: 'Custom ranges' };
const axis = { fontSize: 11, stroke: 'rgb(var(--subtle))' };
const pct = (v: number | null | undefined) => (v == null ? '—' : `${num(v, 1)}%`);
const STATUS_COLOR: Record<Status, string> = { completed: 'rgb(var(--success))', on_track: 'rgb(var(--accent))', at_risk: 'rgb(var(--warning))', behind: 'rgb(var(--danger))', not_started: 'rgb(var(--subtle))' };

function windowLabel(view: View, date: string) {
  const w = periodWindow(view === 'custom' ? 'monthly' : view, date);
  if (view === 'daily') return new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${date}T00:00:00Z`));
  if (view === 'weekly') return `Week of ${fmtDate(w.start)} – ${fmtDate(w.end)}`;
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' }).format(new Date(`${w.start}T00:00:00Z`)) + (view === 'custom' ? ' (custom ranges overlapping)' : '');
}

/* ------------------------------------------------------------------ page */

export function TargetsPage() {
  const meta = useMeta();
  const [sp, setSp] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const m = meta.data;
  const tabs = useMemo(() => {
    if (!m) return [];
    const t = [{ value: 'my', label: 'My targets' }, { value: 'dashboard', label: 'Target dashboard' }];
    if (m.permissions.manage) t.push({ value: 'team', label: 'Team performance' });
    t.push({ value: 'funnel', label: 'Sales funnel' });
    if (m.permissions.approve) t.push({ value: 'approvals', label: 'Approvals' });
    t.push({ value: 'reports', label: 'Reports' });
    if (m.permissions.configure || m.permissions.manageScope === 'all') t.push({ value: 'setup', label: 'Setup' });
    return t;
  }, [m]);
  const tab = tabs.some((t) => t.value === sp.get('tab')) ? sp.get('tab')! : m?.permissions.manage ? 'dashboard' : 'my';
  const openId = Number(sp.get('target')) || null;
  const setParam = (k: string, v: string | null) => { const n = new URLSearchParams(sp); if (v) n.set(k, v); else n.delete(k); setSp(n, { replace: k === 'target' }); };
  const open = (id: number) => setParam('target', String(id));

  if (meta.isError) return <ErrorState error={meta.error} retry={() => meta.refetch()} />;
  if (!m) return <div className="space-y-4"><Skeleton className="h-10 w-72" /><Skeleton className="h-28" /><Skeleton className="h-96" /></div>;
  return (
    <div className="space-y-4">
      <PageHeader title="Sales & marketing targets" description="Daily, weekly and monthly targets with progress measured automatically from CRM activity."
        actions={m.permissions.manage && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" />New target</Button>} />
      <TabsBar tabs={tabs} value={tab} onChange={(v) => setParam('tab', v)}>
        <TabPanel value="my"><MyTargets meta={m} onOpen={open} /></TabPanel>
        <TabPanel value="dashboard"><TargetDashboard meta={m} onOpen={open} onCreate={() => setCreating(true)} /></TabPanel>
        {m.permissions.manage && <TabPanel value="team"><TeamPerformance meta={m} /></TabPanel>}
        <TabPanel value="funnel"><SalesFunnel meta={m} /></TabPanel>
        {m.permissions.approve && <TabPanel value="approvals"><ApprovalsPanel /></TabPanel>}
        <TabPanel value="reports"><Reports meta={m} /></TabPanel>
        {(m.permissions.configure || m.permissions.manageScope === 'all') && <TabPanel value="setup"><Setup meta={m} /></TabPanel>}
      </TabsBar>
      {m.permissions.manage && <TargetFormModal open={creating} onOpenChange={setCreating} meta={m} />}
      <TargetDetailSheet id={openId} onClose={() => setParam('target', null)} meta={m} onOpen={open} />
    </div>
  );
}

/* ------------------------------------------------------------------ shared filters */

interface FilterState { userId: string; teamId: string; departmentId: string; campaignId: string; categoryId: string; status: string }
const noFilters: FilterState = { userId: '', teamId: '', departmentId: '', campaignId: '', categoryId: '', status: '' };

function PeriodBar({ view, setView, date, setDate, views = ['daily', 'weekly', 'monthly', 'custom'] }: { view: View; setView: (v: View) => void; date: string; setDate: (d: string) => void; views?: View[] }) {
  const step = view === 'custom' ? 'monthly' : view;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex rounded-md border border-border bg-surface p-0.5" role="tablist" aria-label="Period">
        {views.map((v) => <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)} className={cn('rounded px-3 py-1.5 text-xs font-medium transition-colors', view === v ? 'bg-primary text-primary-fg' : 'text-subtle hover:text-fg')}>{VIEW_LABEL[v]}</button>)}
      </div>
      <div className="flex items-center gap-1">
        <Button size="icon" variant="outline" aria-label="Previous period" onClick={() => setDate(shiftPeriod(step, date, -1))}><ChevronLeft className="h-4 w-4" /></Button>
        <Input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="w-[150px]" aria-label="Reference date" />
        <Button size="icon" variant="outline" aria-label="Next period" onClick={() => setDate(shiftPeriod(step, date, 1))}><ChevronRight className="h-4 w-4" /></Button>
        <Button size="sm" variant="ghost" onClick={() => setDate(today())}>Today</Button>
      </div>
      <p className="text-sm font-medium sm:ml-auto">{windowLabel(view, date)}</p>
    </div>
  );
}

function FilterBar({ meta, f, setF, people = true, status = true }: { meta: Meta; f: FilterState; setF: (f: FilterState) => void; people?: boolean; status?: boolean }) {
  const active = Object.values(f).filter(Boolean).length;
  return (
    <div className="flex flex-wrap items-end gap-2">
      {people && meta.permissions.manage && <>
        <Field label="Employee"><Select value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })} className="w-44"><option value="">Everyone</option>{meta.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
        <Field label="Team"><Select value={f.teamId} onChange={(e) => setF({ ...f, teamId: e.target.value })} className="w-40"><option value="">All teams</option>{meta.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
        <Field label="Department"><Select value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })} className="w-40"><option value="">All departments</option>{meta.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
      </>}
      <Field label="Campaign"><Select value={f.campaignId} onChange={(e) => setF({ ...f, campaignId: e.target.value })} className="w-44"><option value="">All campaigns</option>{meta.campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <Field label="Category"><Select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })} className="w-40"><option value="">All categories</option>{meta.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      {status && <Field label="Status"><Select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} className="w-40"><option value="">Any status</option>{(Object.keys(STATUS) as Status[]).map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}</Select></Field>}
      {active > 0 && <Button size="sm" variant="ghost" onClick={() => setF(noFilters)}>Clear filters ({active})</Button>}
    </div>
  );
}

function SummaryCards({ s }: { s: { total: number; completed: number; onTrack: number; atRisk: number; behind: number; notStarted: number; avgPct: number | null } }) {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Kpi label="Targets" value={s.total} icon={<Goal />} />
      <Kpi label="Average completion" value={pct(s.avgPct)} icon={<TrendingUp />} info="Average achievement across targets (each capped at 100%)." />
      <Kpi label="Completed" value={s.completed} tone={s.completed ? 'success' : undefined} icon={<Trophy />} />
      <Kpi label="On track" value={s.onTrack} tone={s.onTrack ? 'success' : undefined} icon={<CheckCircle2 />} />
      <Kpi label="At risk" value={s.atRisk} tone={s.atRisk ? 'warning' : undefined} icon={<AlertTriangle />} info="Below the expected pace for the working days elapsed." />
      <Kpi label="Behind / not started" value={`${s.behind} / ${s.notStarted}`} tone={s.behind ? 'danger' : undefined} icon={<CircleDashed />} />
    </div>
  );
}

const Legend2 = () => (
  <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-subtle">
    {(['completed', 'at_risk', 'behind', 'not_started'] as Status[]).map((s) => <span key={s} className="inline-flex items-center gap-1.5"><span className={cn('h-2.5 w-2.5 rounded-full', STATUS[s].dot)} />{s === 'completed' ? 'Completed / on track' : STATUS[s].label}</span>)}
    <span className="inline-flex items-center gap-1.5"><span className="h-3 w-0.5 bg-fg/60" />Expected by now (working days elapsed)</span>
  </p>
);

/* ------------------------------------------------------------------ dashboard */

interface DashboardData { period: { start: string; end: string; view: View; date: string }; summary: { total: number; completed: number; onTrack: number; atRisk: number; behind: number; notStarted: number; avgPct: number | null; categories: { category: string; color: string | null; targets: number; completed: number; avgPct: number | null }[] }; targets: Evaluated[] }

function TargetDashboard({ meta, onOpen, onCreate }: { meta: Meta; onOpen: (id: number) => void; onCreate: () => void }) {
  const [view, setView] = useState<View>('monthly');
  const [date, setDate] = useState(today());
  const [f, setF] = useState<FilterState>(noFilters);
  const [layout, setLayout] = useState<'cards' | 'table'>('cards');
  const query = { view, date, ...f };
  const q = useQuery({ queryKey: ['targets', 'dashboard', query], queryFn: () => get<{ data: DashboardData }>('/targets/dashboard', query).then((r) => r.data) });
  const d = q.data;
  const donut = d ? (Object.keys(STATUS) as Status[]).map((s) => ({ name: STATUS[s].label, value: d.targets.filter((t) => t.status === s).length, s })).filter((x) => x.value) : [];
  return (
    <div className="space-y-4">
      <Card><div className="space-y-3"><PeriodBar view={view} setView={setView} date={date} setDate={setDate} /><FilterBar meta={meta} f={f} setF={setF} /></div></Card>
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !d ? <><Skeleton className="h-24" /><Skeleton className="h-80" /></> : (
        <>
          <SummaryCards s={d.summary} />
          {d.targets.length > 0 && (
            <div className="grid gap-4 lg:grid-cols-3">
              <Card title="Completion by category" className="lg:col-span-2">
                <div className="h-56"><ResponsiveContainer><BarChart data={d.summary.categories} margin={{ left: -10 }}><CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" vertical={false} /><XAxis dataKey="category" tick={axis} /><YAxis tick={axis} domain={[0, 100]} unit="%" /><Tooltip formatter={(v: number) => `${v}%`} /><Bar dataKey="avgPct" name="Avg completion" radius={[4, 4, 0, 0]}>{d.summary.categories.map((c) => <Cell key={c.category} fill={c.color ?? 'rgb(var(--primary))'} />)}</Bar></BarChart></ResponsiveContainer></div>
              </Card>
              <Card title="Status">
                <div className="h-56"><ResponsiveContainer><PieChart><Pie data={donut} dataKey="value" nameKey="name" innerRadius={50} outerRadius={80} paddingAngle={2}>{donut.map((x) => <Cell key={x.s} fill={STATUS_COLOR[x.s]} />)}</Pie><Tooltip /><Legend iconSize={8} wrapperStyle={{ fontSize: 11 }} /></PieChart></ResponsiveContainer></div>
              </Card>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Legend2 />
            <div className="flex items-center gap-2">
              <div className="inline-flex rounded-md border border-border p-0.5 text-xs">{(['cards', 'table'] as const).map((l) => <button key={l} onClick={() => setLayout(l)} className={cn('rounded px-2.5 py-1 capitalize', layout === l ? 'bg-muted font-medium' : 'text-subtle')}>{l}</button>)}</div>
              {meta.permissions.export && <ExportMenu query={query} />}
            </div>
          </div>
          {!d.targets.length ? <Card><EmptyState icon={<Goal className="h-8 w-8" />} title={`No ${VIEW_LABEL[view].toLowerCase()} targets for this period`} body="Change the period or filters, or create a target." action={meta.permissions.manage ? <Button size="sm" onClick={onCreate}><Plus className="h-4 w-4" />New target</Button> : undefined} /></Card>
            : layout === 'cards' ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{d.targets.map((t) => <TargetCard key={t.id} e={t} onOpen={onOpen} />)}</div>
            : <TargetTable rows={d.targets} onOpen={onOpen} />}
        </>
      )}
    </div>
  );
}

function ExportMenu({ query, performance }: { query: Record<string, unknown>; performance?: boolean }) {
  const run = (format: string) => download('/targets/export', { ...query, format, type: performance ? 'performance' : 'targets' }).catch((e: Error) => toast.error(e.message));
  return <DropdownMenu trigger={<Button size="sm" variant="outline"><Download className="h-4 w-4" />Export</Button>} items={[{ label: 'Excel (.xlsx)', onSelect: () => run('xlsx') }, { label: 'PDF', onSelect: () => run('pdf') }, { label: 'CSV', onSelect: () => run('csv') }]} />;
}

function TargetTable({ rows, onOpen }: { rows: Evaluated[]; onOpen: (id: number) => void }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-surface">
      <table className="w-full text-sm">
        <thead className="border-b border-border bg-muted/50 text-xs text-subtle"><tr>{['Target', 'Assigned to', 'Target', 'Achieved', 'Remaining', 'Progress', 'Status', 'Needed / day', 'Deadline'].map((h, i) => <th key={i} className={cn('whitespace-nowrap px-3 py-2 text-left font-medium', [2, 3, 4, 7].includes(i) && 'text-right')}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((e) => (
          <tr key={e.id} onClick={() => onOpen(e.id)} className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/40">
            <td className="px-3 py-2"><p className="font-medium">{e.name}</p><p className="text-xs text-subtle"><span className="mr-1 inline-block h-2 w-2 rounded-full" style={{ background: e.categoryColor ?? 'rgb(var(--primary))' }} />{e.category}{e.priority !== 'Medium' && <Badge tone={priorityTone(e.priority)} className="ml-1.5">{e.priority}</Badge>}</p></td>
            <td className="px-3 py-2">{e.assignee}</td>
            <td className="px-3 py-2 text-right tabular">{fmtValue(e.target, e.unit)}</td>
            <td className="px-3 py-2 text-right tabular">{fmtValue(e.achieved, e.unit)}</td>
            <td className="px-3 py-2 text-right tabular">{e.direction === 'lower' ? '—' : fmtValue(e.remaining, e.unit)}</td>
            <td className="min-w-[140px] px-3 py-2"><div className="flex items-center gap-2"><ProgressBar e={e} /><span className="w-12 text-right text-xs tabular">{num(e.pct, 0)}%</span></div></td>
            <td className="px-3 py-2"><StatusBadge e={e} /></td>
            <td className="px-3 py-2 text-right tabular">{e.requiredPerDay == null ? '—' : fmtValue(e.requiredPerDay, e.unit)}</td>
            <td className="whitespace-nowrap px-3 py-2">{fmtDate(e.end)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------------ my targets */

interface MyData {
  date: string; daily: Evaluated[]; weekly: Evaluated[]; monthly: Evaluated[]; custom: Evaluated[];
  priorities: { id: number; name: string; kpi: string; status: Status; priority: string; todayTarget: number | null; unit: string; end: string; periodType: string }[];
  followUps: { overdue: number; today: number; list: { id: number; name: string; referenceNo: string; nextFollowUpAt: string; priority: string | null }[] };
  summary: { total: number; completed: number; onTrack: number; atRisk: number; behind: number; notStarted: number; avgPct: number | null };
  entries: { id: number; target: string; entryDate: string; value: number; status: string; reviewNote: string | null }[];
}

function MyTargets({ meta, onOpen }: { meta: Meta; onOpen: (id: number) => void }) {
  const [date, setDate] = useState(today());
  const q = useQuery({ queryKey: ['targets', 'me', date], queryFn: () => get<{ data: MyData }>('/targets/me', { date }).then((r) => r.data) });
  const d = q.data;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2"><Input type="date" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} className="w-[150px]" aria-label="Date" /><Button size="sm" variant="ghost" onClick={() => setDate(today())}>Today</Button><span className="text-sm text-subtle">Targets for {fmtDate(date)}</span></div>
      {!d ? <><Skeleton className="h-24" /><Skeleton className="h-64" /></> : (
        <>
          <SummaryCards s={d.summary} />
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Today’s priorities" description="Where to focus to stay on pace (needed per working day).">
              {!d.priorities.length ? <p className="text-sm text-subtle">Nothing urgent — every target is completed or on pace.</p> : (
                <ul className="divide-y divide-border">{d.priorities.map((p) => (
                  <li key={p.id}><button onClick={() => onOpen(p.id)} className="flex w-full items-center justify-between gap-3 py-2 text-left text-sm hover:bg-muted/30">
                    <span className="min-w-0"><span className="block truncate font-medium">{p.name}</span><span className="text-xs text-subtle">{p.periodType} · due {fmtDate(p.end)}</span></span>
                    <span className="flex shrink-0 items-center gap-2"><span className="text-right"><b className="tabular">{fmtValue(p.todayTarget, p.unit)}</b><span className="block text-[11px] text-subtle">today</span></span><Badge tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Badge></span>
                  </button></li>
                ))}</ul>
              )}
            </Card>
            <Card title="Pending follow-ups" description={`${d.followUps.overdue} overdue · ${d.followUps.today} due today`} className={cn(d.followUps.overdue > 0 && 'border-danger/40')} actions={<Link to="/sales/my-leads" className="text-xs text-primary hover:underline">My leads</Link>}>
              {!d.followUps.list.length ? <p className="text-sm text-subtle">No follow-ups due.</p> : (
                <ul className="divide-y divide-border">{d.followUps.list.map((l) => (
                  <li key={l.id}><Link to={`/sales/leads/${l.id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:bg-muted/30">
                    <span className="min-w-0 truncate"><b className="font-medium">{l.name}</b> <span className="text-xs text-subtle">{l.referenceNo}</span></span>
                    <span className={cn('shrink-0 text-xs', l.nextFollowUpAt.slice(0, 10) < today() ? 'text-danger' : 'text-subtle')}><CalendarClock className="mr-1 inline h-3.5 w-3.5" />{fmtDate(l.nextFollowUpAt)}</span>
                  </Link></li>
                ))}</ul>
              )}
            </Card>
          </div>
          <Legend2 />
          {(['daily', 'weekly', 'monthly', 'custom'] as const).map((p) => (
            <section key={p}>
              <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-subtle">My {VIEW_LABEL[p].toLowerCase()} targets ({d[p].length})</h2>
              {!d[p].length ? <p className="rounded-lg border border-dashed border-border p-4 text-sm text-subtle">No {VIEW_LABEL[p].toLowerCase()} targets.</p> : <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{d[p].map((t) => <TargetCard key={t.id} e={t} onOpen={onOpen} />)}</div>}
            </section>
          ))}
          <div className="grid gap-4 lg:grid-cols-2">
            <HistoryCard userId={meta.me.id} title="My performance history" />
            <Card title="My recorded achievements">
              {!d.entries.length ? <p className="text-sm text-subtle">You have not recorded any manual achievements.</p> : (
                <ul className="divide-y divide-border">{d.entries.map((e) => (
                  <li key={e.id} className="flex items-center justify-between gap-2 py-2 text-sm"><span className="min-w-0"><span className="block truncate">{e.target}</span><span className="text-xs text-subtle">{fmtDate(e.entryDate)} · {num(e.value, 2)}{e.reviewNote ? ` · ${e.reviewNote}` : ''}</span></span><Badge tone={e.status === 'Approved' ? 'success' : e.status === 'Rejected' ? 'danger' : 'warning'}>{e.status === 'Approved' ? 'Verified' : e.status}</Badge></li>
                ))}</ul>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function HistoryCard({ userId, title }: { userId: number; title: string }) {
  const q = useQuery({ queryKey: ['targets', 'history', userId], queryFn: () => get<{ data: { months: { month: string; targets: number; completed: number; avgPct: number | null; monthlyAvgPct: number | null; weeklyAvgPct: number | null }[] } }>('/targets/history', { userId, months: 6 }).then((r) => r.data) });
  const rows = q.data?.months.map((m) => ({ ...m, label: new Intl.DateTimeFormat('en-GB', { month: 'short', year: '2-digit' }).format(new Date(`${m.month}-01T00:00:00Z`)) })) ?? [];
  return (
    <Card title={title} description="Average completion of monthly and weekly targets (each capped at 100%).">
      {q.isError ? <ErrorState error={q.error} /> : q.isLoading ? <Skeleton className="h-56" /> : !rows.some((r) => r.targets) ? <p className="text-sm text-subtle">No monthly or weekly targets in the last six months.</p> : (
        <>
          <div className="h-56"><ResponsiveContainer><LineChart data={rows} margin={{ left: -15, right: 8 }}><CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" /><XAxis dataKey="label" tick={axis} /><YAxis tick={axis} domain={[0, 100]} unit="%" /><Tooltip formatter={(v: number) => (v == null ? '—' : `${v}%`)} /><Legend iconSize={8} wrapperStyle={{ fontSize: 11 }} /><ReferenceLine y={100} stroke="rgb(var(--success))" strokeDasharray="4 4" />
            <Line dataKey="monthlyAvgPct" name="Monthly targets" stroke="rgb(var(--primary))" strokeWidth={2} connectNulls dot={{ r: 3 }} /><Line dataKey="weeklyAvgPct" name="Weekly targets" stroke="rgb(var(--accent))" strokeWidth={2} connectNulls dot={{ r: 3 }} /></LineChart></ResponsiveContainer></div>
          <p className="mt-1 text-xs text-subtle">{rows.map((r) => `${r.label}: ${r.completed}/${r.targets} completed`).join(' · ')}</p>
        </>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ team performance */

interface PerfRow { userId: number; name: string; designation: string | null; department: string | null; targets: number; completed: number; onTrack: number; atRisk: number; behind: number; notStarted: number; avgPct: number | null; pacePct: number | null; needsSupport: boolean }

function TeamPerformance({ meta }: { meta: Meta }) {
  const [view, setView] = useState<View>('monthly');
  const [date, setDate] = useState(today());
  const [f, setF] = useState<FilterState>(noFilters);
  const [person, setPerson] = useState<PerfRow | null>(null);
  const [assign, setAssign] = useState<number | null>(null);
  const query = { view, date, ...f, status: undefined };
  const q = useQuery({ queryKey: ['targets', 'performance', query], queryFn: () => get<{ data: { rows: PerfRow[] } }>('/targets/performance', query).then((r) => r.data) });
  const rows = q.data?.rows ?? [];
  const support = rows.filter((r) => r.needsSupport);
  return (
    <div className="space-y-4">
      <Card><div className="space-y-3"><PeriodBar view={view} setView={setView} date={date} setDate={setDate} /><FilterBar meta={meta} f={f} setF={setF} status={false} /></div></Card>
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-80" /> : !rows.length ? <Card><EmptyState icon={<Users2 className="h-8 w-8" />} title="No individual targets in this period" body="Assign targets to employees to compare their performance." /></Card> : (
        <>
          {support.length > 0 && (
            <Card className="border-danger/40" title={<span className="flex items-center gap-1.5 text-danger"><AlertTriangle className="h-4 w-4" />Needs support ({support.length})</span>} description={`Two or more targets behind, or average pace below ${meta.settings.atRiskPct}% of expected.`}>
              <div className="flex flex-wrap gap-2">{support.map((r) => <button key={r.userId} onClick={() => setPerson(r)} className="rounded-full border border-danger/30 bg-danger/5 px-3 py-1 text-sm hover:bg-danger/10">{r.name} · {pct(r.pacePct)} of pace · {r.behind} behind</button>)}</div>
            </Card>
          )}
          <Card title="Average completion by employee" actions={<ExportMenu query={query} performance />}>
            <div className="h-64"><ResponsiveContainer><BarChart data={rows.slice(0, 20)} margin={{ left: -15 }}><CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" vertical={false} /><XAxis dataKey="name" tick={axis} interval={0} angle={-15} textAnchor="end" height={50} /><YAxis tick={axis} domain={[0, 100]} unit="%" /><Tooltip formatter={(v: number) => `${v}%`} /><Legend iconSize={8} wrapperStyle={{ fontSize: 11 }} />
              <Bar dataKey="avgPct" name="Avg completion" radius={[4, 4, 0, 0]}>{rows.slice(0, 20).map((r) => <Cell key={r.userId} fill={r.needsSupport ? 'rgb(var(--danger))' : 'rgb(var(--primary))'} />)}</Bar><Bar dataKey="pacePct" name="Pace vs expected" fill="rgb(var(--accent))" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>
          </Card>
          <div className="overflow-x-auto rounded-lg border border-border bg-surface">
            <table className="w-full text-sm">
              <thead className="border-b border-border bg-muted/50 text-xs text-subtle"><tr>{['Employee', 'Targets', 'Completed', 'On track', 'At risk', 'Behind', 'Not started', 'Avg completion', 'Pace', ''].map((h, i) => <th key={i} className={cn('whitespace-nowrap px-3 py-2 font-medium', i ? 'text-right' : 'text-left')}>{h}</th>)}</tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.userId} className="border-b border-border last:border-0 hover:bg-muted/40">
                  <td className="px-3 py-2"><button className="text-left font-medium hover:text-primary" onClick={() => setPerson(r)}>{r.name}</button><p className="text-xs text-subtle">{[r.designation, r.department].filter(Boolean).join(' · ')}</p></td>
                  <td className="px-3 py-2 text-right tabular">{r.targets}</td><td className="px-3 py-2 text-right tabular text-success">{r.completed}</td><td className="px-3 py-2 text-right tabular">{r.onTrack}</td>
                  <td className={cn('px-3 py-2 text-right tabular', r.atRisk && 'text-warning')}>{r.atRisk}</td><td className={cn('px-3 py-2 text-right tabular', r.behind && 'text-danger')}>{r.behind}</td><td className="px-3 py-2 text-right tabular">{r.notStarted}</td>
                  <td className="px-3 py-2 text-right tabular font-medium">{pct(r.avgPct)}</td><td className="px-3 py-2 text-right tabular">{pct(r.pacePct)}</td>
                  <td className="px-3 py-2 text-right">{r.needsSupport ? <Badge tone="danger">Needs support</Badge> : <Badge tone="success">OK</Badge>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <p className="text-xs text-subtle">Pace = achieved ÷ expected-by-now for each target (based on working days elapsed), averaged. 100% means exactly on schedule.</p>
        </>
      )}
      <Sheet open={!!person} onOpenChange={(o) => !o && setPerson(null)} title={person?.name ?? ''}>
        {person && <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2 text-center text-sm">{[['Avg completion', pct(person.avgPct)], ['Pace', pct(person.pacePct)], ['Behind', person.behind]].map(([l, v]) => <div key={String(l)} className="rounded-md border border-border p-2"><p className="text-xs text-subtle">{l}</p><p className="font-semibold">{v}</p></div>)}</div>
          <HistoryCard userId={person.userId} title="Performance history" />
          <Button size="sm" onClick={() => setAssign(person.userId)}><Plus className="h-4 w-4" />Assign a target to {person.name.split(' ')[0]}</Button>
        </div>}
      </Sheet>
      <TargetFormModal open={assign !== null} onOpenChange={(o) => !o && setAssign(null)} meta={meta} preset={{ userId: assign ?? undefined }} />
    </div>
  );
}

/* ------------------------------------------------------------------ funnel */

interface FunnelData { cohort: { from: string; to: string; leads: number }; stages: { label: string; count: number; rateFromPrevious: number | null; rateFromStart: number | null }[]; definitions: Record<string, string> }

function SalesFunnel({ meta }: { meta: Meta }) {
  const t = today();
  const [range, setRange] = useState({ from: `${t.slice(0, 7)}-01`, to: t });
  const [f, setF] = useState<FilterState>(noFilters);
  const query = { ...range, userId: f.userId, teamId: f.teamId, departmentId: f.departmentId, campaignId: f.campaignId };
  const q = useQuery({ queryKey: ['targets', 'funnel', query], queryFn: () => get<{ data: FunnelData }>('/targets/funnel', query).then((r) => r.data) });
  const d = q.data;
  const max = d?.stages[0]?.count || 1;
  const presets: [string, () => { from: string; to: string }][] = [
    ['This month', () => ({ from: `${t.slice(0, 7)}-01`, to: t })], ['Last month', () => { const w = periodWindow('monthly', shiftPeriod('monthly', t, -1)); return { from: w.start, to: w.end }; }],
    ['Last 90 days', () => ({ from: addDays(t, -89), to: t })], ['This year', () => ({ from: `${t.slice(0, 4)}-01-01`, to: t })],
  ];
  return (
    <div className="space-y-4">
      <Card>
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Leads created from"><Input type="date" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
            <Field label="To"><Input type="date" value={range.to} min={range.from} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
            <div className="flex flex-wrap gap-1.5">{presets.map(([l, fn]) => <Button key={l} size="sm" variant="outline" onClick={() => setRange(fn())}>{l}</Button>)}</div>
          </div>
          <FilterBar meta={meta} f={f} setF={setF} status={false} />
        </div>
      </Card>
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !d ? <Skeleton className="h-96" /> : !d.cohort.leads ? <Card><EmptyState icon={<Filter className="h-8 w-8" />} title="No leads created in this period" body="Widen the dates or clear the filters." /></Card> : (
        <div className="grid gap-4 xl:grid-cols-3">
          <Card title="Sales funnel" description={`Cohort: ${num(d.cohort.leads)} leads created ${fmtDate(d.cohort.from)} – ${fmtDate(d.cohort.to)}`} className="xl:col-span-2">
            <ol className="space-y-1.5" aria-label="Funnel stages">
              {d.stages.map((s, i) => (
                <li key={s.label}>
                  {i > 0 && <p className="py-0.5 text-center text-[11px] text-subtle">↓ {s.rateFromPrevious == null ? '—' : `${s.rateFromPrevious}%`} convert</p>}
                  <div className="mx-auto flex items-center justify-between gap-3 rounded-md px-3 py-2.5 text-sm text-white transition-all" style={{ width: `${Math.max(28, (s.count / max) * 100)}%`, background: `rgb(var(--primary) / ${1 - i * 0.11})` }}>
                    <span className="truncate font-medium">{s.label}</span><span className="shrink-0 tabular"><b>{num(s.count)}</b>{i > 0 && <span className="ml-1.5 text-white/80">({pct(s.rateFromStart)})</span>}</span>
                  </div>
                </li>
              ))}
            </ol>
          </Card>
          <Card title="How stages are counted">
            <dl className="space-y-2 text-xs">{Object.entries(d.definitions).map(([k, v]) => <div key={k}><dt className="font-medium">{k === 'cohort' ? 'Cohort' : k}</dt><dd className="text-subtle">{v}</dd></div>)}</dl>
          </Card>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ reports */

function Reports({ meta }: { meta: Meta }) {
  const t = today();
  const thisM = periodWindow('monthly', t), lastM = periodWindow('monthly', shiftPeriod('monthly', t, -1));
  const [p, setP] = useState({ aFrom: lastM.start, aTo: lastM.end, bFrom: thisM.start, bTo: t });
  const [f, setF] = useState<FilterState>(noFilters);
  const query = { ...p, userId: f.userId, teamId: f.teamId, departmentId: f.departmentId, campaignId: f.campaignId, categoryId: f.categoryId };
  const q = useQuery({ queryKey: ['targets', 'compare', query], queryFn: () => get<{ data: { rows: { kpiId: number; kpi: string; category: string; unit: string; direction: string; a: number; b: number; change: number | null }[] } }>('/targets/compare', query).then((r) => r.data) });
  const presets: [string, () => typeof p][] = [
    ['Last month vs this month', () => ({ aFrom: lastM.start, aTo: lastM.end, bFrom: thisM.start, bTo: t })],
    ['Last week vs this week', () => { const a = periodWindow('weekly', addDays(t, -7)), b = periodWindow('weekly', t); return { aFrom: a.start, aTo: a.end, bFrom: b.start, bTo: t }; }],
    ['Same month last year', () => { const a = periodWindow('monthly', shiftPeriod('monthly', t, -12)); return { aFrom: a.start, aTo: a.end, bFrom: thisM.start, bTo: thisM.end }; }],
  ];
  const [exp, setExp] = useState<{ view: View; date: string }>({ view: 'monthly', date: t });
  return (
    <div className="space-y-4">
      {meta.permissions.export && (
        <Card title="Export performance reports" description="Excel or PDF of target progress or employee performance for a period (current filters below apply).">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Period"><Select value={exp.view} onChange={(e) => setExp({ ...exp, view: e.target.value as View })} className="w-36">{(Object.keys(VIEW_LABEL) as View[]).map((v) => <option key={v} value={v}>{VIEW_LABEL[v]}</option>)}</Select></Field>
            <Field label="Containing date"><Input type="date" value={exp.date} onChange={(e) => setExp({ ...exp, date: e.target.value })} /></Field>
            <ExportMenu query={{ ...exp, userId: f.userId, teamId: f.teamId, departmentId: f.departmentId, campaignId: f.campaignId, categoryId: f.categoryId }} />
            {meta.permissions.manage && <ExportMenu query={{ ...exp, teamId: f.teamId, departmentId: f.departmentId, campaignId: f.campaignId, categoryId: f.categoryId }} performance />}
            <span className="text-xs text-subtle">First menu: targets · second: employee performance</span>
          </div>
        </Card>
      )}
      <Card title="Compare periods" description="Actual results per KPI in two periods (measured from CRM records; manual KPIs from verified entries). Targets are not needed for this comparison.">
        <div className="space-y-3">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Period A from"><Input type="date" value={p.aFrom} onChange={(e) => setP({ ...p, aFrom: e.target.value })} /></Field>
            <Field label="to"><Input type="date" value={p.aTo} onChange={(e) => setP({ ...p, aTo: e.target.value })} /></Field>
            <Field label="Period B from"><Input type="date" value={p.bFrom} onChange={(e) => setP({ ...p, bFrom: e.target.value })} /></Field>
            <Field label="to"><Input type="date" value={p.bTo} onChange={(e) => setP({ ...p, bTo: e.target.value })} /></Field>
          </div>
          <div className="flex flex-wrap gap-1.5">{presets.map(([l, fn]) => <Button key={l} size="sm" variant="outline" onClick={() => setP(fn())}>{l}</Button>)}</div>
          <FilterBar meta={meta} f={f} setF={setF} status={false} />
        </div>
      </Card>
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !q.data ? <Skeleton className="h-80" /> : (
        <div className="overflow-x-auto rounded-lg border border-border bg-surface">
          <table className="w-full text-sm">
            <thead className="border-b border-border bg-muted/50 text-xs text-subtle"><tr><th className="px-3 py-2 text-left font-medium">KPI</th><th className="px-3 py-2 text-right font-medium">A: {fmtDate(p.aFrom)} – {fmtDate(p.aTo)}</th><th className="px-3 py-2 text-right font-medium">B: {fmtDate(p.bFrom)} – {fmtDate(p.bTo)}</th><th className="px-3 py-2 text-right font-medium">Change</th></tr></thead>
            <tbody>{q.data.rows.map((r) => {
              const good = r.change == null ? null : r.direction === 'lower' ? r.change < 0 : r.change > 0;
              return (
                <tr key={r.kpiId} className="border-b border-border last:border-0">
                  <td className="px-3 py-2"><p className="font-medium">{r.kpi}</p><p className="text-xs text-subtle">{r.category}</p></td>
                  <td className="px-3 py-2 text-right tabular">{fmtValue(r.a, r.unit)}</td><td className="px-3 py-2 text-right tabular">{fmtValue(r.b, r.unit)}</td>
                  <td className={cn('px-3 py-2 text-right tabular font-medium', good === true && 'text-success', good === false && r.change !== 0 && 'text-danger')}>{r.change == null ? (r.b ? 'new' : '—') : `${r.change > 0 ? '+' : ''}${r.change}%`}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ setup */

function Setup({ meta }: { meta: Meta }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['targets'] });
  const [cat, setCat] = useState<Partial<Meta['categories'][number]> | null>(null);
  const [kpi, setKpi] = useState<Partial<Meta['categories'][number]['kpis'][number]> | null>(null);
  const [team, setTeam] = useState<Partial<Meta['teams'][number]> | null>(null);
  const [s, setS] = useState(meta.settings);
  const saveSettings = useMutation({ mutationFn: () => put('/targets/settings', s), onSuccess: () => { toast.success('Settings saved'); refresh(); }, onError: (e: Error) => toast.error(e.message) });
  const remove = async (path: string, label: string) => {
    try { const r = await del<{ deactivated?: boolean }>(path); toast.success(r?.deactivated ? `${label} is in use, so it was deactivated` : `${label} deleted`); refresh(); } catch (e) { toast.error((e as Error).message); }
  };
  const srcLabel = (k: string) => (k === 'manual' ? 'Manual entry' : meta.sources.find((x) => x.key === k)?.label ?? k);
  return (
    <div className="space-y-4">
      {meta.permissions.configure && (
        <Card title="Categories and KPIs" description="Automatic KPIs read CRM records; manual KPIs are recorded by staff and verified by managers. KPIs with targets are deactivated rather than deleted." actions={<Button size="sm" onClick={() => setCat({ name: '', color: '#5369dc' })}><Plus className="h-4 w-4" />Category</Button>}>
          <div className="space-y-4">{meta.categories.map((c) => (
            <section key={c.id} className={cn('rounded-lg border border-border', !c.active && 'opacity-60')}>
              <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
                <p className="flex items-center gap-2 font-medium"><span className="h-3 w-3 rounded-full" style={{ background: c.color ?? 'rgb(var(--primary))' }} />{c.name}{!c.active && <Badge>Inactive</Badge>}{c.isSystem && <Badge tone="primary">Default</Badge>}</p>
                <div className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => setKpi({ categoryId: c.id, source: 'manual', unit: 'count', aggregation: 'sum', direction: 'higher', active: true })}><Plus className="h-4 w-4" />KPI</Button><Button size="icon" variant="ghost" aria-label="Edit category" onClick={() => setCat(c)}><Pencil className="h-4 w-4" /></Button><Button size="icon" variant="ghost" aria-label="Delete category" onClick={() => remove(`/targets/categories/${c.id}`, 'Category')}><Trash2 className="h-4 w-4" /></Button></div>
              </header>
              <ul className="divide-y divide-border">{c.kpis.map((k) => (
                <li key={k.id} className={cn('flex items-center justify-between gap-2 px-3 py-2 text-sm', !k.active && 'opacity-60')}>
                  <span className="min-w-0"><span className="block truncate">{k.name}{!k.active && ' (inactive)'}</span><span className="text-xs text-subtle">{srcLabel(k.source)} · {k.unit}{k.direction === 'lower' ? ' · lower is better' : ''}{k.source === 'manual' && k.aggregation === 'latest' ? ' · latest value' : ''}</span></span>
                  <span className="flex shrink-0 gap-1"><Button size="icon" variant="ghost" aria-label={`Edit ${k.name}`} onClick={() => setKpi(k)}><Pencil className="h-4 w-4" /></Button><Button size="icon" variant="ghost" aria-label={`Delete ${k.name}`} onClick={() => remove(`/targets/kpis/${k.id}`, 'KPI')}><Trash2 className="h-4 w-4" /></Button></span>
                </li>
              ))}{!c.kpis.length && <li className="px-3 py-2 text-sm text-subtle">No KPIs yet.</li>}</ul>
            </section>
          ))}</div>
        </Card>
      )}
      <Card title="Teams" description="Group employees for team targets and filters. Team targets count each team member’s work once." actions={<Button size="sm" onClick={() => setTeam({ name: '', memberIds: [], active: true })}><Plus className="h-4 w-4" />Team</Button>}>
        {!meta.teams.length ? <EmptyState icon={<Users2 className="h-8 w-8" />} title="No teams yet" body="Create sales or marketing teams to set shared targets." /> : (
          <ul className="divide-y divide-border">{meta.teams.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2 py-2 text-sm">
              <span className="min-w-0"><span className="block font-medium">{t.name}{!t.active && ' (inactive)'}</span><span className="text-xs text-subtle">{t.memberIds.length} member{t.memberIds.length === 1 ? '' : 's'}{t.leaderId ? ` · lead: ${meta.users.find((u) => u.id === t.leaderId)?.name ?? '—'}` : ''}{t.departmentId ? ` · ${meta.departments.find((d) => d.id === t.departmentId)?.name ?? ''}` : ''}</span></span>
              <span className="flex shrink-0 gap-1"><Button size="icon" variant="ghost" aria-label={`Edit ${t.name}`} onClick={() => setTeam(t)}><Pencil className="h-4 w-4" /></Button><Button size="icon" variant="ghost" aria-label={`Delete ${t.name}`} onClick={() => remove(`/targets/teams/${t.id}`, 'Team')}><Trash2 className="h-4 w-4" /></Button></span>
            </li>
          ))}</ul>
        )}
      </Card>
      {meta.permissions.configure && (
        <Card title={<span className="flex items-center gap-1.5"><Settings2 className="h-4 w-4" />Working days and status thresholds</span>} description="Used to split targets by working days and to judge pace. Public holidays come from the company holiday calendar.">
          <div className="space-y-3">
            <Field label="Working days"><div className="flex flex-wrap gap-1.5">{WEEKDAYS.map((d, i) => { const n = i + 1; const on = s.workdays.includes(n); return <button key={d} type="button" aria-pressed={on} onClick={() => setS({ ...s, workdays: on ? s.workdays.filter((x) => x !== n) : [...s.workdays, n].sort() })} className={cn('rounded-md border px-3 py-1.5 text-xs font-medium', on ? 'border-primary bg-primary text-primary-fg' : 'border-border text-subtle')}>{d}</button>; })}</div></Field>
            <div className="grid gap-3 sm:grid-cols-4">
              <Field label="Working day starts (hour)"><Input type="number" min={0} max={23} value={s.dayStartHour} onChange={(e) => setS({ ...s, dayStartHour: Number(e.target.value) })} /></Field>
              <Field label="Working day ends (hour)"><Input type="number" min={1} max={24} value={s.dayEndHour} onChange={(e) => setS({ ...s, dayEndHour: Number(e.target.value) })} /></Field>
              <Field label="On track at ≥ % of expected" help="Green"><Input type="number" min={50} max={100} value={s.onTrackPct} onChange={(e) => setS({ ...s, onTrackPct: Number(e.target.value) })} /></Field>
              <Field label="At risk at ≥ % of expected" help="Amber; below is red"><Input type="number" min={10} max={100} value={s.atRiskPct} onChange={(e) => setS({ ...s, atRiskPct: Number(e.target.value) })} /></Field>
            </div>
            <Button size="sm" loading={saveSettings.isPending} disabled={!s.workdays.length} onClick={() => saveSettings.mutate()}>Save settings</Button>
          </div>
        </Card>
      )}
      <CategoryModal value={cat} onClose={() => setCat(null)} onSaved={refresh} />
      <KpiModal value={kpi} onClose={() => setKpi(null)} onSaved={refresh} meta={meta} />
      <TeamModal value={team} onClose={() => setTeam(null)} onSaved={refresh} meta={meta} />
    </div>
  );
}

function useSave(onSaved: () => void, onClose: () => void) {
  return useMutation({ mutationFn: ({ path, body, method }: { path: string; body: Record<string, unknown>; method: 'post' | 'put' }) => (method === 'post' ? post(path, body) : put(path, body)), onSuccess: () => { toast.success('Saved'); onSaved(); onClose(); }, onError: (e: Error) => toast.error(e.message) });
}

function CategoryModal({ value, onClose, onSaved }: { value: Partial<Meta['categories'][number]> | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: '', description: '', color: '#5369dc', active: true });
  const save = useSave(onSaved, onClose);
  const [last, setLast] = useState<typeof value>(null);
  if (value !== last) { setLast(value); if (value) setF({ name: value.name ?? '', description: value.description ?? '', color: value.color ?? '#5369dc', active: value.active ?? true }); }
  return (
    <Modal open={!!value} onOpenChange={(o) => !o && onClose()} title={value?.id ? 'Edit category' : 'New category'} footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={f.name.trim().length < 2} onClick={() => save.mutate({ path: value?.id ? `/targets/categories/${value.id}` : '/targets/categories', method: value?.id ? 'put' : 'post', body: { ...f, description: f.description || null } })}>Save</Button></>}>
      <div className="grid gap-3">
        <Field label="Name" required><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Description"><Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <div className="flex items-center gap-4"><Field label="Colour"><input type="color" value={f.color} onChange={(e) => setF({ ...f, color: e.target.value })} className="h-9 w-16 rounded border border-border" /></Field>{value?.id && <label className="mt-5 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />Active</label>}</div>
      </div>
    </Modal>
  );
}

function KpiModal({ value, onClose, onSaved, meta }: { value: Partial<Meta['categories'][number]['kpis'][number]> | null; onClose: () => void; onSaved: () => void; meta: Meta }) {
  const [f, setF] = useState({ categoryId: '', name: '', description: '', unit: 'count', source: 'manual', aggregation: 'sum', direction: 'higher', active: true });
  const save = useSave(onSaved, onClose);
  const [last, setLast] = useState<typeof value>(null);
  if (value !== last) { setLast(value); if (value) setF({ categoryId: String(value.categoryId ?? ''), name: value.name ?? '', description: value.description ?? '', unit: value.unit ?? 'count', source: value.source ?? 'manual', aggregation: value.aggregation ?? 'sum', direction: value.direction ?? 'higher', active: value.active ?? true }); }
  const src = meta.sources.find((s) => s.key === f.source);
  return (
    <Modal open={!!value} onOpenChange={(o) => !o && onClose()} title={value?.id ? 'Edit KPI' : 'New KPI'} wide
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={f.name.trim().length < 2 || !f.categoryId} onClick={() => save.mutate({ path: value?.id ? `/targets/kpis/${value.id}` : '/targets/kpis', method: value?.id ? 'put' : 'post', body: { ...f, categoryId: Number(f.categoryId), description: f.description || null } })}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" required><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Category" required><Select value={f.categoryId} onChange={(e) => setF({ ...f, categoryId: e.target.value })}>{meta.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <div className="sm:col-span-2"><Field label="How is it measured?" help={f.source === 'manual' ? 'Staff record achievements; a manager verifies them.' : src?.description}>
          <Select value={f.source} onChange={(e) => { const s2 = meta.sources.find((x) => x.key === e.target.value); setF({ ...f, source: e.target.value, unit: s2 ? (s2.unit === 'currency' ? 'LKR' : 'count') : f.unit }); }}>
            <option value="manual">Manual entry (verified by a manager)</option>{meta.sources.map((s2) => <option key={s2.key} value={s2.key}>Automatic: {s2.label}</option>)}
          </Select></Field></div>
        <Field label="Unit" help="“count”, “LKR”, “%”, “hours”…"><Input value={f.unit} maxLength={30} onChange={(e) => setF({ ...f, unit: e.target.value })} /></Field>
        <Field label="Better when"><Select value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}><option value="higher">Higher (reach the target)</option><option value="lower">Lower (stay under a ceiling)</option></Select></Field>
        {f.source === 'manual' && <Field label="Combine entries by"><Select value={f.aggregation} onChange={(e) => setF({ ...f, aggregation: e.target.value })}><option value="sum">Adding them up</option><option value="latest">Latest value (rates, ratios)</option></Select></Field>}
        {value?.id && <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />Active</label>}
        <div className="sm:col-span-2"><Field label="Description"><Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
      </div>
    </Modal>
  );
}

function TeamModal({ value, onClose, onSaved, meta }: { value: Partial<Meta['teams'][number]> | null; onClose: () => void; onSaved: () => void; meta: Meta }) {
  const [f, setF] = useState({ name: '', description: '', leaderId: '', departmentId: '', active: true, memberIds: [] as number[] });
  const save = useSave(onSaved, onClose);
  const [last, setLast] = useState<typeof value>(null);
  if (value !== last) { setLast(value); if (value) setF({ name: value.name ?? '', description: value.description ?? '', leaderId: value.leaderId ? String(value.leaderId) : '', departmentId: value.departmentId ? String(value.departmentId) : '', active: value.active ?? true, memberIds: value.memberIds ?? [] }); }
  return (
    <Modal open={!!value} onOpenChange={(o) => !o && onClose()} title={value?.id ? 'Edit team' : 'New team'} wide
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={save.isPending} disabled={f.name.trim().length < 2} onClick={() => save.mutate({ path: value?.id ? `/targets/teams/${value.id}` : '/targets/teams', method: value?.id ? 'put' : 'post', body: { ...f, description: f.description || null, leaderId: f.leaderId ? Number(f.leaderId) : null, departmentId: f.departmentId ? Number(f.departmentId) : null } })}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" required><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Team lead" help="Team leads with target permission manage this team’s targets."><Select value={f.leaderId} onChange={(e) => setF({ ...f, leaderId: e.target.value })}><option value="">None</option>{meta.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</Select></Field>
        <Field label="Department"><Select value={f.departmentId} onChange={(e) => setF({ ...f, departmentId: e.target.value })}><option value="">None</option>{meta.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
        {value?.id && <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} />Active</label>}
        <div className="sm:col-span-2"><Field label="Members"><PeoplePicker users={meta.users} value={f.memberIds} onChange={(v) => setF({ ...f, memberIds: v })} /></Field></div>
        <div className="sm:col-span-2"><Field label="Description"><Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} className="min-h-[60px]" /></Field></div>
      </div>
    </Modal>
  );
}

