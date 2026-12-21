import { ReactNode, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Legend, LineChart, Line } from 'recharts';
import {
  Maximize2, Target, Building2, FolderPlus, ListPlus, Receipt, Banknote, CalendarPlus, Timer, Plane, CheckSquare, BarChart3, RefreshCw, SlidersHorizontal,
  AlertTriangle, CheckCircle2, FolderKanban, Wallet, TrendingUp, Clock, Megaphone, CalendarClock, Bell, Activity, ChevronRight, ClipboardList, Fingerprint,
  Zap, RotateCcw, ListChecks, Users, LucideIcon, LogIn, LogOut, Coffee, Play, Info,
} from 'lucide-react';
import { get, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { ResearchDocuments } from './researchDocuments';
import { Festive, FestiveMark, festiveGreeting } from '@/components/Festive';
import { Badge, Button, Card, Confirm,EmptyState, ErrorState, Field, Input, Kpi, Modal, PageHeader, SectionTitle, Skeleton, statusTone } from '@/components/ui';
import { RefSelect } from '@/modules/resources/ResourceForm';
import { cn, money, fmtDate, fmtDateTime, today, addDays, titleCase, TZ, hours } from '@/lib/utils';

const WIDGETS: [string, string][] = [['finance-chart', 'Revenue and expenses chart'], ['project-progress', 'Project progress'], ['time-departments', 'Hours by department'], ['department-performance', 'Department performance'], ['deadlines', 'Upcoming deadlines'], ['meetings', 'Upcoming meetings'], ['activity', 'Recent company activity'], ['notifications', 'Important notifications']];
const firstOfMonth = () => `${today().slice(0, 7)}-01`;

/* ------------------------------------------------------------------ helpers */

export function greeting() {
  const h = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: TZ }).format(new Date()));
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}
export const firstName = (name?: string) => (name ?? '').trim().split(/\s+/)[0] ?? '';
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Ready-made date ranges so people don't have to type dates. */
const PERIODS: { key: string; label: string; range: () => { from: string; to: string } }[] = [
  { key: 'month', label: 'This month', range: () => ({ from: firstOfMonth(), to: today() }) },
  { key: '30d', label: 'Last 30 days', range: () => ({ from: addDays(today(), -29), to: today() }) },
  { key: 'quarter', label: 'This quarter', range: () => { const t = today(); const m = Math.floor((Number(t.slice(5, 7)) - 1) / 3) * 3 + 1; return { from: `${t.slice(0, 4)}-${String(m).padStart(2, '0')}-01`, to: t }; } },
  { key: 'year', label: 'This year', range: () => ({ from: `${today().slice(0, 4)}-01-01`, to: today() }) },
];

/* ------------------------------------------------------------ quick actions */

export interface QuickAction { label: string; description: string; to: string; icon: LucideIcon; permission?: string; badge?: number }
const ACTION_TONES = ['bg-primary/10 text-primary', 'bg-accent/10 text-accent', 'bg-success/10 text-success', 'bg-warning/10 text-warning'];

/** Grid of one-click shortcuts. Only actions the user is allowed to perform are shown. */
export function QuickActions({ actions, title = 'Quick actions', description = 'Jump straight into the things you do most often.' }: { actions: QuickAction[]; title?: string; description?: string }) {
  const { can } = useAuth();
  const visible = actions.filter((a) => !a.permission || can(a.permission));
  // The latest research document (super admins only) sits right under the greeting and quick actions.
  if (!visible.length) return <ResearchDocuments mode="dashboard" />;
  return (<>
    <section aria-label={title} className="space-y-2">
      <SectionTitle icon={<Zap />} title={title} description={description} />
      <div className="stagger-children grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {visible.map((a, i) => (
          <Link key={a.to + a.label} to={a.to} className="group relative flex items-center gap-3 rounded-lg border border-border bg-surface p-3 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/45 hover:shadow-md active:translate-y-0">
            <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-transform group-hover:scale-105', ACTION_TONES[i % ACTION_TONES.length])}><a.icon className="h-[18px] w-[18px]" aria-hidden /></span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium">{a.label}</span>
              <span className="block truncate text-xs text-subtle">{a.description}</span>
            </span>
            {!!a.badge && <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[11px] font-semibold text-white" aria-label={`${a.badge} pending`}>{a.badge > 99 ? '99+' : a.badge}</span>}
          </Link>
        ))}
      </div>
    </section>
    <ResearchDocuments mode="dashboard" />
  </>);
}

/* -------------------------------------------------------- attention banner */

export interface Alert { text: string; to: string; tone: 'danger' | 'warning' }
export function AttentionPanel({ alerts }: { alerts: Alert[] }) {
  if (!alerts.length) {
    return (
      <div className="flex items-center gap-3 rounded-lg border border-success/30 bg-success/5 px-4 py-3 text-sm">
        <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-hidden />
        <span><span className="font-medium">All clear.</span> <span className="text-subtle">Nothing needs your attention right now.</span></span>
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-warning/35 bg-warning/5 px-4 py-3" role="status">
      <p className="mb-2 flex items-center gap-2 text-sm font-semibold"><AlertTriangle className="h-4 w-4 text-warning" aria-hidden />Needs your attention</p>
      <ul className="flex flex-wrap gap-2">
        {alerts.map((a) => (
          <li key={a.text}>
            <Link to={a.to} className={cn('inline-flex items-center gap-1 rounded-full border bg-surface px-3 py-1 text-xs font-medium transition-colors hover:bg-muted', a.tone === 'danger' ? 'border-danger/40 text-danger' : 'border-warning/40 text-warning')}>
              {a.text}<ChevronRight className="h-3 w-3" aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

export const ViewAll = ({ to, label = 'View all' }: { to: string; label?: string }) => (
  <Link to={to} className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-primary hover:underline">{label}<ChevronRight className="h-3 w-3" aria-hidden /></Link>
);

export const KpiGrid = ({ children }: { children: ReactNode }) => <div className="stagger-children grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{children}</div>;

/* -------------------------------------------------------- company dashboard */

export function CompanyDashboard() {
  const { can, me } = useAuth();
  const nav = useNavigate();
  const [f, setF] = useState({ from: firstOfMonth(), to: today(), clientId: null as number | null, projectId: null as number | null, departmentId: null as number | null });
  const [expanded, setExpanded] = useState<'finance' | 'time' | null>(null);
  const [showFilters, setShowFilters] = useState(false);
  const q = useQuery({ queryKey: ['dashboard', f], queryFn: () => get<{ data: any }>('/dashboard/company', { ...f }) });
  const widgets = useQuery({ queryKey: ['dashboard-widgets'], queryFn: () => get<{ data: { widgetKey: string; hidden: boolean }[] }>('/dashboard/widgets') });
  const hidden = new Set((widgets.data?.data ?? []).filter((w) => w.hidden).map((w) => w.widgetKey));
  const show = (k: string) => !hidden.has(k);
  const [customise, setCustomise] = useState(false);
  const [draftHidden, setDraftHidden] = useState<Set<string>>(new Set());
  const d = q.data?.data;

  const activePeriod = PERIODS.find((p) => { const r = p.range(); return r.from === f.from && r.to === f.to; })?.key;
  const extraFilters = [f.clientId, f.projectId, f.departmentId].filter((v) => v !== null).length;
  const isDefault = activePeriod === 'month' && extraFilters === 0;
  const reset = () => setF({ from: firstOfMonth(), to: today(), clientId: null, projectId: null, departmentId: null });

  const alerts: Alert[] = [];
  if (d) {
    if (d.kpis.overdueProjects) alerts.push({ text: `${plural(d.kpis.overdueProjects, 'project')} past the due date`, to: '/projects?overdue=1', tone: 'danger' });
    if (d.kpis.pendingApprovals) alerts.push({ text: `${plural(d.kpis.pendingApprovals, 'item')} waiting for your approval`, to: '/approvals', tone: 'warning' });
    if (d.finance?.overdueInvoices) alerts.push({ text: `${plural(d.finance.overdueInvoices, 'invoice')} overdue for payment`, to: '/finance/invoices', tone: 'danger' });
    if (d.social?.failedPublishing) alerts.push({ text: `${plural(d.social.failedPublishing, 'post')} failed to publish`, to: '/social/publishing', tone: 'danger' });
    if (d.social?.awaitingApproval) alerts.push({ text: `${plural(d.social.awaitingApproval, 'content item')} awaiting review`, to: '/approvals?type=social_post', tone: 'warning' });
  }

  const actions: QuickAction[] = [
    { label: 'New lead', description: 'Capture an enquiry', to: '/r/leads?new=1', icon: Target, permission: 'leads.create' },
    { label: 'New client', description: 'Add a customer', to: '/r/clients?new=1', icon: Building2, permission: 'clients.create' },
    { label: 'New project', description: 'Start a project', to: '/projects?new=1', icon: FolderPlus, permission: 'projects.create' },
    { label: 'Add task', description: 'Assign work', to: '/tasks?new=1', icon: ListPlus, permission: 'projects.tasks.edit' },
    { label: 'Create invoice', description: 'Bill a client', to: '/finance/invoices/new', icon: Receipt, permission: 'finance.invoices.manage' },
    { label: 'Record expense', description: 'Submit a claim', to: '/finance/expenses?new=1', icon: Banknote, permission: 'finance.expenses.submit' },
    { label: 'Plan content', description: 'Add to the calendar', to: '/social/calendar?new=1', icon: CalendarPlus, permission: 'social.content.create' },
    { label: 'Start timer', description: 'Track your time', to: '/time/timer', icon: Timer, permission: 'time.track' },
    { label: 'Request leave', description: 'Book time off', to: '/time/leave?new=1', icon: Plane, permission: 'leave.request' },
    { label: 'Approvals', description: 'Review requests', to: '/approvals', icon: CheckSquare, permission: 'approvals.view', badge: d?.kpis.pendingApprovals },
    { label: 'Reports', description: 'Analyse results', to: '/reports', icon: BarChart3, permission: 'reports.view' },
    { label: 'My workspace', description: "Today's to-do list", to: '/me', icon: ListChecks, permission: 'time.track' },
  ];

  const financeChart = d?.finance && (
    <ResponsiveContainer width="100%" height={expanded === 'finance' ? 420 : 240}>
      <BarChart data={d.finance.trend.map((t: any) => ({ month: t.month, Revenue: Number(t.revenue), Expenses: Number(t.expenses) }))}>
        <CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" vertical={false} /><XAxis dataKey="month" fontSize={11} /><YAxis fontSize={11} tickFormatter={(v) => `${(v / 1000).toFixed(0)}k`} /><Tooltip formatter={(v: number) => money(v)} cursor={{ fill: 'rgb(var(--muted))' }} /><Legend />
        <Bar dataKey="Revenue" fill="rgb(var(--primary))" radius={[3, 3, 0, 0]} /><Bar dataKey="Expenses" fill="rgb(var(--accent))" radius={[3, 3, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );

  return (
    <div className="space-y-6">
      <Festive><PageHeader
        title={<>{festiveGreeting(greeting())}{me?.name ? `, ${firstName(me.name)}` : ''}<FestiveMark /></>}
        description={`Here's how the company is doing · ${fmtDate(f.from)} – ${fmtDate(f.to)}`}
        actions={<>
          <Button variant="outline" size="sm" onClick={() => q.refetch()} disabled={q.isFetching} aria-label="Refresh figures"><RefreshCw className={cn('h-4 w-4', q.isFetching && 'animate-spin')} aria-hidden />Refresh</Button>
          <Button variant="outline" size="sm" onClick={() => { setDraftHidden(new Set(hidden)); setCustomise(true); }}><SlidersHorizontal className="h-4 w-4" aria-hidden />Customise</Button>
        </>}
      /></Festive>

      <QuickActions actions={actions} />

      {/* Period + filters */}
      <Card>
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-1 text-xs font-medium text-subtle">Show figures for</span>
          <div className="inline-flex flex-wrap rounded-md border border-border bg-muted/40 p-0.5" role="group" aria-label="Period">
            {PERIODS.map((p) => (
              <button key={p.key} onClick={() => setF({ ...f, ...p.range() })} aria-pressed={activePeriod === p.key} className={cn('rounded px-3 py-1 text-xs font-medium transition-colors', activePeriod === p.key ? 'bg-surface text-fg shadow-sm' : 'text-subtle hover:text-fg')}>{p.label}</button>
            ))}
            {!activePeriod && <span className="rounded bg-surface px-3 py-1 text-xs font-medium shadow-sm">Custom</span>}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {!isDefault && <Button variant="ghost" size="sm" onClick={reset}><RotateCcw className="h-3.5 w-3.5" aria-hidden />Reset</Button>}
            <Button variant={showFilters ? 'secondary' : 'outline'} size="sm" onClick={() => setShowFilters((s) => !s)} aria-expanded={showFilters}>
              <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />More filters{extraFilters > 0 && <Badge tone="primary">{extraFilters}</Badge>}
            </Button>
          </div>
        </div>
        {showFilters && (
          <div className="mt-3 grid gap-3 border-t border-border pt-3 sm:grid-cols-2 lg:grid-cols-5">
            <Field label="From"><Input type="date" value={f.from} max={f.to} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field>
            <Field label="To"><Input type="date" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field>
            {can('clients.view') && <Field label="Client"><RefSelect resource="clients" value={f.clientId} onChange={(v) => setF({ ...f, clientId: v })} placeholder="All clients" /></Field>}
            {can('projects.view') && <Field label="Project"><RefSelect resource="projects" value={f.projectId} onChange={(v) => setF({ ...f, projectId: v })} placeholder="All projects" /></Field>}
            {can('employees.view') && <Field label="Department"><RefSelect resource="departments" value={f.departmentId} onChange={(v) => setF({ ...f, departmentId: v })} placeholder="All departments" /></Field>}
          </div>
        )}
      </Card>

      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !d ? (
        <div className="space-y-3"><Skeleton className="h-14" /><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div></div>
      ) : (
        <>
          <AttentionPanel alerts={alerts} />

          <section className="space-y-2">
            <SectionTitle icon={<FolderKanban />} title="Projects and work" description="Delivery status across the projects you can see." />
            <KpiGrid>
              <Kpi icon={<FolderKanban />} label="Active projects" value={d.kpis.activeProjects} hint="Planning, in progress or on hold" info="Projects that are not yet finished." onClick={() => nav('/projects')} />
              <Kpi icon={<CheckCircle2 />} label="Completed projects" value={d.kpis.completedProjects} tone={d.kpis.completedProjects ? 'success' : undefined} hint="Completed or closed" />
              <Kpi icon={<AlertTriangle />} label="Overdue projects" value={d.kpis.overdueProjects} tone={d.kpis.overdueProjects ? 'danger' : undefined} hint={d.kpis.overdueProjects ? 'Past due date — follow up' : 'Everything on schedule'} info="Unfinished projects whose due date has passed." onClick={() => nav('/projects?overdue=1')} />
              <Kpi icon={<CheckSquare />} label="Waiting for my approval" value={d.kpis.pendingApprovals} tone={d.kpis.pendingApprovals ? 'warning' : undefined} hint={d.kpis.pendingApprovals ? 'Requests need your decision' : 'Nothing to approve'} onClick={() => nav('/approvals')} />
              {d.kpis.activeClients !== null && <Kpi icon={<Users />} label="Active clients" value={d.kpis.activeClients} hint="Customers marked active" onClick={() => nav('/r/clients')} />}
              {d.time && <Kpi icon={<Clock />} label="Hours logged" value={d.time.hours} hint={`${d.time.billableHours} billable (${d.time.hours ? Math.round((d.time.billableHours / d.time.hours) * 100) : 0}%)`} info="Total time recorded by the team in the selected period." onClick={() => nav('/time/workload')} />}
            </KpiGrid>
          </section>

          {d.finance && (
            <section className="space-y-2">
              <SectionTitle icon={<Wallet />} title="Money" description="From posted ledger entries in the selected period." actions={can('finance.reports') ? <ViewAll to="/finance/reports" label="Financial reports" /> : undefined} />
              <KpiGrid>
                <Kpi icon={<TrendingUp />} label="Revenue" value={money(d.finance.revenue)} hint="Money earned" info="Income recorded in the ledger for this period." onClick={() => nav('/finance/reports')} />
                <Kpi icon={<Banknote />} label="Expenses" value={money(d.finance.expenses)} hint="Money spent" info="Expenses recorded in the ledger for this period." onClick={can('finance.expenses.submit') ? () => nav('/finance/expenses') : undefined} />
                <Kpi icon={<Wallet />} label={Number(d.finance.estimatedProfit) < 0 ? 'Estimated loss' : 'Estimated profit'} value={money(d.finance.estimatedProfit)} tone={Number(d.finance.estimatedProfit) < 0 ? 'danger' : 'success'} hint="Revenue minus expenses" />
                <Kpi icon={<Receipt />} label="Unpaid invoices" value={money(d.finance.outstanding)} tone={d.finance.overdueInvoices ? 'warning' : undefined} hint={d.finance.overdueInvoices ? `${plural(d.finance.overdueInvoices, 'invoice')} overdue` : 'None overdue'} info="Amount clients still owe on issued invoices." onClick={() => nav('/finance/invoices')} />
              </KpiGrid>
            </section>
          )}

          {(d.sales || d.social) && (
            <section className="space-y-2">
              <SectionTitle icon={<Megaphone />} title="Sales and marketing" description="Pipeline and social media activity." />
              <KpiGrid>
                {d.sales && <Kpi icon={<Target />} label="Sales pipeline" value={money(d.sales.pipelineValue)} hint={`${plural(d.sales.openLeads, 'open lead')} · likely ${money(d.sales.weightedValue)}`} info="Total budget of open leads. 'Likely' weights each lead by its chance of winning." onClick={() => nav('/sales/pipeline')} />}
                {d.social && <>
                  <Kpi icon={<Megaphone />} label="Active campaigns" value={d.social.activeCampaigns} onClick={() => nav('/r/campaigns')} />
                  <Kpi icon={<CalendarClock />} label="Posts scheduled" value={d.social.scheduledContent} hint="Ready to go out" onClick={() => nav('/social/calendar')} />
                  <Kpi icon={<ClipboardList />} label="Content awaiting review" value={d.social.awaitingApproval} tone={d.social.awaitingApproval ? 'warning' : undefined} hint="Internal or client review" onClick={() => nav('/approvals?type=social_post')} />
                  {d.social.failedPublishing > 0 && <Kpi icon={<AlertTriangle />} label="Failed to publish" value={d.social.failedPublishing} tone="danger" hint="Retry or post manually" onClick={() => nav('/social/publishing')} />}
                </>}
              </KpiGrid>
            </section>
          )}

          <section className="space-y-2">
            <SectionTitle icon={<Activity />} title="Details" description="Charts and lists for a closer look. Hide the ones you don't need with Customise." />
            <div className="stagger-children grid gap-4 lg:grid-cols-2">
              {d.finance && show('finance-chart') && <Card title="Revenue vs expenses" description="Last 12 months — taller blue bars mean a better month" actions={<Button variant="ghost" size="icon" aria-label="Expand chart" onClick={() => setExpanded('finance')}><Maximize2 className="h-4 w-4" /></Button>}>{financeChart}</Card>}
              {show('project-progress') && <Card title="Project progress" description="Active projects, soonest due first" actions={can('projects.view') ? <ViewAll to="/projects" /> : undefined}>
                {!d.projectProgress.length ? <EmptyState title="No active projects" body="New projects will show their progress here." action={can('projects.create') ? <Link to="/projects?new=1"><Button size="sm"><FolderPlus className="h-4 w-4" />New project</Button></Link> : undefined} /> : <ul className="space-y-3">{d.projectProgress.map((p: any) => {
                  const pct = Math.round(Number(p.progress) || 0);
                  const late = p.dueDate && String(p.dueDate).slice(0, 10) < today();
                  return (
                    <li key={p.id}>
                      <Link to={`/projects/${p.id}`} className="flex items-center justify-between gap-2 text-sm hover:underline">
                        <span className="truncate font-medium">{p.name}</span>
                        <span className="flex shrink-0 items-center gap-2 text-xs"><span className="font-semibold tabular">{pct}%</span><span className={late ? 'text-danger' : 'text-subtle'}>{late ? 'Overdue · ' : 'Due '}{fmtDate(p.dueDate)}</span></span>
                      </Link>
                      <div className="mt-1 h-2 overflow-hidden rounded bg-muted" role="progressbar" aria-label={`${p.name} progress`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><div className={cn('h-2 rounded transition-[width] duration-700 ease-out', late ? 'bg-danger' : pct >= 100 ? 'bg-success' : 'bg-primary')} style={{ width: `${Math.min(pct, 100)}%` }} /></div>
                    </li>
                  );
                })}</ul>}
              </Card>}
              {d.time && show('time-departments') && <Card title="Hours by department" description="Where the team's time went this period" actions={<ViewAll to="/time/workload" label="Team workload" />}>{!d.time.byDepartment.length ? <EmptyState title="No time recorded in this period" body="Hours appear here once people stop their timers." /> : <ResponsiveContainer width="100%" height={220}><BarChart data={d.time.byDepartment} layout="vertical"><XAxis type="number" fontSize={11} /><YAxis type="category" dataKey="department" width={140} fontSize={11} /><Tooltip formatter={(v: number) => [`${v} h`, 'Hours']} cursor={{ fill: 'rgb(var(--muted))' }} /><Bar dataKey="hours" fill="rgb(var(--accent))" radius={[0, 3, 3, 0]} /></BarChart></ResponsiveContainer>}</Card>}
              {d.departmentPerformance && show('department-performance') && <Card title="Department performance" description="Red numbers show overdue tasks that need attention"><div className="overflow-x-auto"><table className="w-full text-sm"><thead className="text-xs text-subtle"><tr><th className="pb-1 text-left font-medium">Department</th><th className="pb-1 text-right font-medium">Active projects</th><th className="pb-1 text-right font-medium">Tasks done</th><th className="pb-1 text-right font-medium">Overdue tasks</th></tr></thead><tbody>{d.departmentPerformance.map((r: any) => <tr key={r.department} className="border-t border-border"><td className="py-2">{r.department}</td><td className="text-right tabular">{r.activeProjects}</td><td className="text-right tabular text-success">{r.completed}</td><td className="text-right tabular">{r.overdue ? <Badge tone="danger">{r.overdue}</Badge> : <span className="text-subtle">0</span>}</td></tr>)}</tbody></table></div></Card>}
              {show('deadlines') && <Card title="Upcoming deadlines" description="Tasks due in the next 14 days" actions={can('projects.view') ? <ViewAll to="/tasks" /> : undefined}>{!d.upcomingDeadlines.length ? <EmptyState icon={<CheckCircle2 className="h-8 w-8 text-success" />} title="Nothing due in the next 14 days" /> : <ul className="divide-y divide-border text-sm">{d.upcomingDeadlines.map((t: any) => <li key={t.id} className="flex items-center justify-between gap-2 py-2"><Link to={`/tasks/${t.id}`} className="min-w-0 truncate hover:underline">{t.title}<span className="ml-2 text-xs text-subtle">{t.project?.name}</span></Link><span className="flex shrink-0 items-center gap-2">{t.priority && t.priority !== 'NORMAL' && <Badge tone={statusTone(t.priority === 'URGENT' || t.priority === 'HIGH' ? 'overdue' : 'new')}>{titleCase(t.priority)}</Badge>}<span className="text-xs text-subtle">{fmtDate(t.dueDate)}</span></span></li>)}</ul>}</Card>}
              {show('meetings') && <Card title="Upcoming meetings" description="Meetings you organise or attend" actions={can('clients.view') ? <ViewAll to="/r/meetings" /> : undefined}>{!d.upcomingMeetings.length ? <EmptyState icon={<CalendarClock className="h-8 w-8" />} title="No upcoming meetings" /> : <ul className="divide-y divide-border text-sm">{d.upcomingMeetings.map((m: any) => <li key={m.id} className="flex justify-between gap-2 py-2"><span className="min-w-0 truncate">{m.title}<span className="ml-2 text-xs text-subtle">{m.client?.name}</span></span><span className="shrink-0 text-xs text-subtle">{fmtDateTime(m.startAt)}</span></li>)}</ul>}</Card>}
              {d.recentActivity.length > 0 && show('activity') && <Card title="Recent company activity" description="Latest changes made in the system" actions={can('admin.audit') ? <ViewAll to="/admin/audit" label="Activity log" /> : undefined}><ul className="space-y-1.5 text-sm">{d.recentActivity.map((a: any) => <li key={a.id} className="flex justify-between gap-2"><span className="truncate"><span className="font-medium">{a.user?.name ?? 'System'}</span> · {titleCase(a.action.replace('.', ' '))} <span className="text-subtle">{a.entityType} #{a.entityId}</span></span><span className="shrink-0 text-xs text-subtle">{fmtDateTime(a.createdAt)}</span></li>)}</ul></Card>}
              {show('notifications') && <Card title="Unread notifications" description="Messages and alerts for you" actions={<ViewAll to="/notifications" />}>{!d.notifications.length ? <EmptyState icon={<Bell className="h-8 w-8" />} title="You're all caught up" /> : <ul className="space-y-2 text-sm">{d.notifications.map((n: any) => <li key={n.id}><Link to={n.link ?? '/notifications'} className="font-medium hover:underline">{n.title}</Link><p className="text-xs text-subtle">{n.body}</p></li>)}</ul>}</Card>}
            </div>
          </section>
        </>
      )}
      <Modal open={!!expanded} onOpenChange={(o) => !o && setExpanded(null)} title="Revenue vs expenses" wide>{financeChart}</Modal>
      <Modal open={customise} onOpenChange={setCustomise} title="Customise dashboard" footer={<Button onClick={async () => { await put('/dashboard/widgets', { widgets: WIDGETS.map(([k], i) => ({ widgetKey: k, position: i, hidden: draftHidden.has(k) })) }); setCustomise(false); widgets.refetch(); }}>Save</Button>}>
        <p className="mb-3 text-sm text-subtle">Choose which detail panels appear on your dashboard. Headline figures and quick actions always show.</p>
        <ul className="space-y-2">{WIDGETS.map(([k, label]) => <li key={k}><label className="flex cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-2 text-sm hover:bg-muted"><input type="checkbox" checked={!draftHidden.has(k)} onChange={(e) => { const n = new Set(draftHidden); if (e.target.checked) n.delete(k); else n.add(k); setDraftHidden(n); }} />{label}</label></li>)}</ul>
      </Modal>
    </div>
  );
}

/* ------------------------------------------------------------ my workspace */

type AttendanceToday = { id: number; clockInAt: string; clockOutAt: string | null; autoClockedOut?: boolean; breaks?: { id: number; startedAt: string; endedAt: string | null }[] } | null;

const timeOnly = (v: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: TZ }).format(new Date(v));
const clockFace = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
};

/** Attendance clock: one clear primary action plus a live worked-time readout. */
function ClockCard({ attendance: a, onChanged }: { attendance: AttendanceToday; onChanged: () => unknown }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmOut, setConfirmOut] = useState(false);
  const [now, setNow] = useState(Date.now());
  const clockedIn = !!a && !a.clockOutAt;
  const openBreak = clockedIn ? a!.breaks?.find((b) => !b.endedAt) : undefined;
  useEffect(() => {
    if (!clockedIn) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [clockedIn]);

  const end = a?.clockOutAt ? new Date(a.clockOutAt).getTime() : now;
  const breakMs = (a?.breaks ?? []).reduce((t, b) => t + Math.max(0, (b.endedAt ? new Date(b.endedAt).getTime() : end) - new Date(b.startedAt).getTime()), 0);
  const workedMs = a ? end - new Date(a.clockInAt).getTime() - breakMs : 0;
  const state: 'off' | 'on' | 'break' = !clockedIn ? 'off' : openBreak ? 'break' : 'on';

  const act = async (action: 'clock-in' | 'clock-out' | 'break-start' | 'break-end', message: string) => {
    setBusy(action);
    try {
      await post(`/time/attendance/${action}`);
      toast.success(message);
      await onChanged();
      await Promise.all([qc.invalidateQueries({ queryKey: ['attendance-today'] }), qc.invalidateQueries({ queryKey: ['attendance'] })]);
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  };

  const tone = { on: 'border-success/40', break: 'border-warning/40', off: 'border-border' }[state];
  const pill = {
    on: <span className="inline-flex items-center gap-1.5 rounded-full bg-success/15 px-2.5 py-1 text-xs font-semibold text-success"><span className="relative flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-success" /></span>On the clock</span>,
    break: <span className="inline-flex items-center gap-1.5 rounded-full bg-warning/15 px-2.5 py-1 text-xs font-semibold text-warning"><Coffee className="h-3.5 w-3.5" aria-hidden />On a break</span>,
    off: <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs font-semibold text-subtle"><span className="h-2 w-2 rounded-full bg-subtle/60" />Off the clock</span>,
  }[state];
  const detail = !a
    ? 'You have not clocked in today.'
    : clockedIn
      ? `Started ${timeOnly(a.clockInAt)}${breakMs >= 60_000 ? ` · Breaks ${Math.round(breakMs / 60_000)} min` : ''}${openBreak ? ` · Break since ${timeOnly(openBreak.startedAt)}` : ''}`
      : `${timeOnly(a.clockInAt)} – ${timeOnly(a.clockOutAt!)}${a.autoClockedOut ? ' · Clocked out automatically (no activity)' : ''}`;

  return (
    <section className={cn('overflow-hidden rounded-xl border-2 bg-surface shadow-sm', tone)} aria-label="Attendance">
      <div className="flex flex-col gap-5 p-5 md:flex-row md:items-center md:justify-between">
        <div className="flex min-w-0 items-center gap-4">
          <span className={cn('flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl', state === 'on' ? 'bg-success/15 text-success' : state === 'break' ? 'bg-warning/15 text-warning' : 'bg-primary/10 text-primary')}><Fingerprint className="h-7 w-7" aria-hidden /></span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">{pill}<span className="text-xs text-subtle">Attendance · {fmtDate(new Date().toISOString())}</span></div>
            <p className="mt-1.5 font-mono text-3xl font-semibold tabular-nums tracking-tight" aria-live="off">{clockFace(workedMs)}</p>
            <p className="mt-0.5 truncate text-sm text-subtle">{a ? (clockedIn ? 'Worked today' : 'Worked') : ''}{a ? ' · ' : ''}{detail}</p>
          </div>
        </div>
        <div className="flex w-full flex-col gap-2 sm:flex-row md:w-auto">
          {state === 'off' && (
            <Button className="h-12 w-full px-8 text-base font-semibold shadow-sm sm:w-auto" loading={busy === 'clock-in'} disabled={!!busy} onClick={() => act('clock-in', 'Clocked in. Have a productive day!')}>
              {busy !== 'clock-in' && <LogIn className="h-5 w-5" aria-hidden />}Clock in
            </Button>
          )}
          {state !== 'off' && (
            <>
              <Button variant="outline" className="h-12 w-full px-5 text-base sm:w-auto" loading={busy === 'break-start' || busy === 'break-end'} disabled={!!busy} onClick={() => (openBreak ? act('break-end', 'Welcome back — break ended.') : act('break-start', 'Break started.'))}>
                {!busy && (openBreak ? <Play className="h-5 w-5" aria-hidden /> : <Coffee className="h-5 w-5" aria-hidden />)}{openBreak ? 'End break' : 'Take a break'}
              </Button>
              <Button variant="danger" className="h-12 w-full px-8 text-base font-semibold shadow-sm sm:w-auto" loading={busy === 'clock-out'} disabled={!!busy} onClick={() => setConfirmOut(true)}>
                {busy !== 'clock-out' && <LogOut className="h-5 w-5" aria-hidden />}Clock out
              </Button>
            </>
          )}
        </div>
      </div>
      <div className="flex items-start gap-2 border-t border-border bg-muted/40 px-5 py-2.5 text-xs text-subtle">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
        <span>You are clocked out automatically after 20 minutes without activity in DP ONE (breaks don't count). You and the administrators are notified. <Link to="/time/attendance" className="font-medium text-primary hover:underline">View attendance history</Link></span>
      </div>
      <Confirm
        open={confirmOut}
        onOpenChange={setConfirmOut}
        title="Clock out now?"
        body={`You've worked ${hours(Math.floor(workedMs / 60_000))} today. Clocking out ends your attendance for this session${openBreak ? ' and your current break' : ''}.`}
        confirmLabel="Clock out"
        danger
        onConfirm={() => act('clock-out', 'Clocked out. See you next time!')}
      />
    </section>
  );
}

export function MyWorkspace() {
  const { me, can } = useAuth();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['me-dashboard'], queryFn: () => get<{ data: any }>('/dashboard/me') });
  const d = q.data?.data;
  const TaskList = ({ items, empty }: { items: any[]; empty: string }) => !items.length ? <EmptyState icon={<CheckCircle2 className="h-8 w-8 text-success" />} title={empty} /> : <ul className="divide-y divide-border text-sm">{items.map((t) => <li key={t.id} className="flex items-center justify-between gap-2 py-2"><Link to={`/tasks/${t.id}`} className="min-w-0 truncate hover:underline">{t.title} <span className="text-xs text-subtle">{t.project?.name}</span></Link><span className="flex shrink-0 items-center gap-2"><Badge tone={statusTone(t.priority)}>{titleCase(t.priority)}</Badge><span className="text-xs text-subtle">{fmtDate(t.dueDate)}</span></span></li>)}</ul>;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!d) return <div className="space-y-3"><Skeleton className="h-16" /><Skeleton className="h-20" /><Skeleton className="h-96" /></div>;

  const actions: QuickAction[] = [
    { label: d.timer ? 'Open timer' : 'Start timer', description: d.timer ? `Running: ${d.timer.task?.title ?? 'timer'}` : 'Track your time', to: '/time/timer', icon: Timer, permission: 'time.track' },
    { label: 'Add task', description: 'Create a to-do', to: '/tasks?new=1', icon: ListPlus, permission: 'projects.tasks.edit' },
    { label: 'Timesheets', description: 'Review your hours', to: '/time/timesheets', icon: ClipboardList, permission: 'time.track' },
    { label: 'Attendance', description: 'Clock in or out', to: '/time/attendance', icon: Fingerprint, permission: 'time.track' },
    { label: 'Request leave', description: 'Book time off', to: '/time/leave?new=1', icon: Plane, permission: 'leave.request' },
    { label: 'Record expense', description: 'Submit a claim', to: '/finance/expenses?new=1', icon: Banknote, permission: 'finance.expenses.submit' },
    { label: 'Approvals', description: 'Review requests', to: '/approvals', icon: CheckSquare, permission: 'approvals.view', badge: d.pendingApprovals },
  ];

  const summary = d.overdue.length
    ? `You have ${plural(d.todayTasks.length, 'task')} for today and ${d.overdue.length} overdue — start with the overdue ones.`
    : d.todayTasks.length ? `You have ${plural(d.todayTasks.length, 'task')} for today. Nothing is overdue — nice work.` : 'Nothing scheduled for today and nothing overdue.';

  return (
    <div className="space-y-6">
      <Festive><PageHeader
        title={<>{festiveGreeting(greeting())}{me?.name ? `, ${firstName(me.name)}` : ''}<FestiveMark /></>}
        description={`${fmtDate(d.today)} · ${summary}`}
        actions={<Link to="/time/timer"><Button variant="outline"><Timer className="h-4 w-4" aria-hidden />{d.timer ? 'Open timer' : 'Start timer'}</Button></Link>}
      /></Festive>

      {can('time.track') && <ClockCard attendance={d.attendance} onChanged={() => q.refetch()} />}

      {d.timer && (
        <Link to="/time/timer" className="flex items-center gap-3 rounded-lg border border-primary/35 bg-primary/5 px-4 py-3 text-sm hover:bg-primary/10">
          <span className="relative flex h-2.5 w-2.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" /><span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-primary" /></span>
          <span className="min-w-0 truncate"><span className="font-medium">Timer {d.timer.status === 'PAUSED' ? 'paused' : 'running'}</span>{d.timer.task?.title && <span className="text-subtle"> · {d.timer.task.title}</span>}</span>
          <ChevronRight className="ml-auto h-4 w-4 text-primary" aria-hidden />
        </Link>
      )}

      <QuickActions actions={actions} description="Common things you'll want to do today." />

      <KpiGrid>
        <Kpi icon={<ListChecks />} label="Due today" value={d.todayTasks.length} hint="Tasks to work on today" />
        <Kpi icon={<AlertTriangle />} label="Overdue" value={d.overdue.length} tone={d.overdue.length ? 'danger' : 'success'} hint={d.overdue.length ? 'Past their due date' : 'All caught up'} />
        <Kpi icon={<Clock />} label="Hours (last 7 days)" value={d.last7DaysHours} hint={`${d.completedLast30Days} tasks done in 30 days`} onClick={() => nav('/time/timesheets')} />
        <Kpi icon={<CheckSquare />} label="Waiting for my approval" value={d.pendingApprovals} tone={d.pendingApprovals ? 'warning' : undefined} hint={d.pendingApprovals ? 'Requests need your decision' : 'Nothing to approve'} onClick={() => nav('/approvals')} />
      </KpiGrid>

      <div className="grid gap-4 lg:grid-cols-2">
        {d.overdue.length > 0 && <Card title="Overdue" description="Finish or reschedule these first" className="border-danger/35"><TaskList items={d.overdue} empty="Nothing overdue" /></Card>}
        <Card title="Today's tasks" description="Due today or currently in progress" actions={<ViewAll to="/tasks" />}><TaskList items={d.todayTasks} empty="No tasks scheduled for today" /></Card>
        <Card title="Next 7 days" description="Coming up this week"><TaskList items={d.upcoming} empty="Nothing due this week" /></Card>
        {d.content.length > 0 && <Card title="My content work" description="Social posts assigned to you" actions={<ViewAll to="/social/calendar" label="Calendar" />}><ul className="divide-y divide-border text-sm">{d.content.map((c: any) => <li key={c.id} className="flex justify-between gap-2 py-2"><Link to={`/social/content/${c.id}`} className="min-w-0 truncate hover:underline">{c.title} <span className="text-xs text-subtle">{c.client.name}</span></Link><Badge tone={statusTone(c.statusKey)}>{titleCase(c.statusKey)}</Badge></li>)}</ul></Card>}
        <Card title="Work schedule" description="Your agreed working pattern">{d.schedule ? <p className="text-sm">{d.schedule.workMode} · {(d.schedule.dailyMinutes / 60).toFixed(1)} h/day · {(d.schedule.weekdays as number[]).map((n) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][n % 7]).join(', ')}</p> : <p className="text-sm text-subtle">No schedule recorded. HR can add one under Work Schedules.</p>}<p className="mt-2 text-xs text-subtle">Tasks completed in the last 30 days: <span className="font-medium text-fg">{d.completedLast30Days}</span></p></Card>
      </div>
    </div>
  );
}

export function NotificationsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['notifications', 'all'], queryFn: () => get<{ data: any[]; unread: number }>('/notifications', { limit: 200 }) });
  const prefs = useQuery({ queryKey: ['notification-prefs'], queryFn: () => get<{ data: { type: string; inApp: boolean; email: boolean }[] }>('/notifications/preferences') });
  const [showPrefs, setShowPrefs] = useState(false);
  return (
    <div className="max-w-3xl space-y-4">
      <PageHeader title="Notifications" description={`${q.data?.unread ?? 0} unread`} actions={<><Button variant="outline" onClick={() => setShowPrefs(true)}>Preferences</Button><Button variant="outline" onClick={() => post('/notifications/read', { all: true }).then(() => qc.invalidateQueries({ queryKey: ['notifications'] }))}>Mark all read</Button></>} />
      <Card>{!q.data?.data.length ? <EmptyState title="No notifications" /> : <ul className="divide-y divide-border">{q.data.data.map((n) => <li key={n.id} className={`py-2.5 ${n.readAt ? 'opacity-70' : ''}`}><div className="flex justify-between gap-2"><Link to={n.link ?? '#'} onClick={() => post('/notifications/read', { ids: [n.id] })} className={`text-sm hover:underline ${n.readAt ? '' : 'font-medium'}`}>{n.title}</Link><span className="shrink-0 text-xs text-subtle">{fmtDateTime(n.createdAt)}</span></div><p className="text-sm text-subtle">{n.body}</p></li>)}</ul>}</Card>
      <Modal open={showPrefs} onOpenChange={setShowPrefs} title="Notification preferences" footer={<Button onClick={async () => { await fetchSave(prefs.data?.data ?? []); setShowPrefs(false); }}>Save</Button>}>
        <table className="w-full text-sm"><thead className="text-xs text-subtle"><tr><th className="text-left">Event</th><th>In-app</th><th>Email</th></tr></thead><tbody>{prefs.data?.data.map((p) => <tr key={p.type} className="border-t border-border"><td className="py-1.5">{titleCase(p.type.replace('.', ' '))}</td><td className="text-center"><input type="checkbox" defaultChecked={p.inApp} onChange={(e) => (p.inApp = e.target.checked)} aria-label={`${p.type} in-app`} /></td><td className="text-center"><input type="checkbox" defaultChecked={p.email} onChange={(e) => (p.email = e.target.checked)} aria-label={`${p.type} email`} /></td></tr>)}</tbody></table>
      </Modal>
    </div>
  );
}
async function fetchSave(preferences: { type: string; inApp: boolean; email: boolean }[]) {
  const { put } = await import('@/lib/api');
  await put('/notifications/preferences', { preferences });
}

export function Sparkline({ data, k }: { data: Record<string, number>[]; k: string }) {
  return <ResponsiveContainer width="100%" height={40}><LineChart data={data}><Line type="monotone" dataKey={k} stroke="rgb(var(--primary))" dot={false} strokeWidth={2} /></LineChart></ResponsiveContainer>;
}
