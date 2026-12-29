/**
 * Role dashboards. "/" opens the dashboard that fits the signed-in user's job
 * (accounts, sales, marketing, projects, HR, leadership or personal), and a
 * switcher lets people open any other dashboard their permissions allow.
 */
import { ReactNode } from 'react';
import { Festive, FestiveMark, festiveGreeting } from '@/components/Festive';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Legend, Cell, PieChart, Pie } from 'recharts';
import {
  Landmark, Target, Megaphone, FolderKanban, Users, Building2, UserCircle, Receipt, Banknote, Wallet, TrendingUp, CreditCard, ScrollText, BarChart3, HandCoins,
  AlertTriangle, CheckSquare, Clock, CalendarClock, Phone, Trophy, FileText, Upload, Palette, CalendarPlus, CalendarDays, Rocket, ListPlus, FolderPlus, ShieldAlert,
  ClipboardList, Fingerprint, UserPlus, Plane, Gauge, Send, ListChecks, Briefcase, PartyPopper, LucideIcon,
} from 'lucide-react';
import { get } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Card, EmptyState, ErrorState, Kpi, PageHeader, SectionTitle, Skeleton, statusTone } from '@/components/ui';
import { cn, money, fmtDate, fmtDateTime, titleCase } from '@/lib/utils';
import { ResearchHome } from './research';
import { AttentionPanel, Alert, CompanyDashboard, KpiGrid, MyWorkspace, QuickAction, QuickActions, ViewAll, firstName, greeting, plural } from './dashboard';

/* ------------------------------------------------------------- registry */

type Kind = 'finance' | 'sales' | 'marketing' | 'projects' | 'hr' | 'company' | 'workspace' | 'research';
const DASHBOARDS: { kind: Kind; label: string; title: string; icon: LucideIcon; permission: string }[] = [
  { kind: 'company', label: 'Company overview', title: 'Company overview', icon: Building2, permission: 'dashboard.view' },
  { kind: 'finance', label: 'Accounts', title: 'Accounts dashboard', icon: Landmark, permission: 'finance.view' },
  { kind: 'sales', label: 'Sales', title: 'Sales dashboard', icon: Target, permission: 'sales.pipeline.view' },
  { kind: 'marketing', label: 'Marketing', title: 'Marketing & content dashboard', icon: Megaphone, permission: 'social.view' },
  { kind: 'projects', label: 'Projects', title: 'Projects dashboard', icon: FolderKanban, permission: 'projects.view' },
  { kind: 'hr', label: 'People & HR', title: 'People & HR dashboard', icon: Users, permission: 'employees.view' },
  { kind: 'workspace', label: 'My workspace', title: 'My workspace', icon: UserCircle, permission: 'time.track' },
  { kind: 'research', label: 'Research', title: 'Research dashboard', icon: Target, permission: 'research.prospects' },
];

/** Which dashboard each built-in role lands on. Custom roles fall back to their permissions. */
export const ROLE_DASHBOARD: Record<string, Kind> = {
  super_admin: 'company', director: 'company', operations_manager: 'company',
  finance_officer: 'finance',
  sales_manager: 'sales', sales_executive: 'sales',
  marketing_manager: 'marketing', account_manager: 'marketing', research_executive: 'research', graphic_designer: 'marketing', content_creator: 'marketing', video_editor: 'marketing',
  project_manager: 'projects', department_manager: 'projects',
  hr_officer: 'hr',
  employee: 'workspace', software_developer: 'workspace', intern: 'workspace', external_contractor: 'workspace',
};
const FALLBACK_ORDER: Kind[] = ['finance', 'sales', 'projects', 'hr', 'marketing', 'research', 'workspace', 'company'];

export function defaultDashboard(role: string | undefined, can: (p: string) => boolean): Kind {
  const mapped = role ? ROLE_DASHBOARD[role] : undefined;
  const ok = (k: Kind) => can(DASHBOARDS.find((d) => d.kind === k)!.permission);
  if (mapped && ok(mapped)) return mapped;
  return FALLBACK_ORDER.find(ok) ?? 'company';
}

export function HomeDashboard() {
  const { me, can } = useAuth();
  const [sp, setSp] = useSearchParams();
  const available = DASHBOARDS.filter((d) => can(d.permission));
  const mine = defaultDashboard(me?.role, can);
  const requested = sp.get('view') as Kind | null;
  const current = requested && available.some((d) => d.kind === requested) ? requested : mine;
  const select = (k: Kind) => { if (k === mine) sp.delete('view'); else sp.set('view', k); setSp(sp, { replace: true }); };
  return (
    <div className="space-y-4">
      {available.length > 1 && (
        <nav className="scrollbar-none -mx-1 flex gap-1 overflow-x-auto px-1" aria-label="Dashboards">
          {[...available].sort((a, b) => (a.kind === mine ? -1 : b.kind === mine ? 1 : 0)).map((d) => (
            <button key={d.kind} onClick={() => select(d.kind)} aria-current={current === d.kind ? 'page' : undefined}
              className={cn('inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors', current === d.kind ? 'border-primary bg-primary text-primary-fg shadow-sm' : 'border-border bg-surface text-subtle hover:border-primary/40 hover:text-fg')}>
              <d.icon className="h-3.5 w-3.5" aria-hidden />{d.label}{d.kind === mine && <span className={cn('rounded-full px-1.5 text-[10px]', current === d.kind ? 'bg-white/20' : 'bg-muted')}>Mine</span>}
            </button>
          ))}
        </nav>
      )}
      {current === 'research' ? <ResearchHome embedded /> : current === 'company' ? <CompanyDashboard /> : current === 'workspace' ? <MyWorkspace /> : current === 'finance' ? <FinanceDashboard /> : current === 'sales' ? <SalesDashboard /> : current === 'marketing' ? <MarketingDashboard /> : current === 'projects' ? <ProjectsDashboard /> : <HrDashboard />}
    </div>
  );
}

/* --------------------------------------------------------------- shared */

function useRoleData(kind: Kind) {
  return useQuery({ queryKey: ['role-dashboard', kind], queryFn: () => get<{ data: any }>(`/dashboard/role/${kind}`) });
}
function Header({ kind, subtitle }: { kind: Kind; subtitle: string }) {
  const { me } = useAuth();
  const d = DASHBOARDS.find((x) => x.kind === kind)!;
  return <Festive><PageHeader title={<>{festiveGreeting(greeting())}{me?.name ? `, ${firstName(me.name)}` : ''}<FestiveMark /></>} description={<><span className="font-medium text-fg">{d.title}</span> · {subtitle}</>} /></Festive>;
}
function Shell({ q, children }: { q: ReturnType<typeof useRoleData>; children: (d: any) => ReactNode }) {
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <div className="space-y-3"><Skeleton className="h-14" /><div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-28" />)}</div><Skeleton className="h-72" /></div>;
  return <>{children(q.data.data)}</>;
}
const kShort = (v: number) => (Math.abs(v) >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : Math.abs(v) >= 1000 ? `${Math.round(v / 1000)}k` : String(v));
const axis = { fontSize: 11, stroke: 'rgb(var(--subtle))' };
const ListRow = ({ to, title, sub, right }: { to?: string; title: ReactNode; sub?: ReactNode; right?: ReactNode }) => (
  <li className="flex items-center justify-between gap-3 py-2 text-sm">
    <div className="min-w-0">{to ? <Link to={to} className="block truncate font-medium hover:underline">{title}</Link> : <p className="truncate font-medium">{title}</p>}{sub && <p className="truncate text-xs text-subtle">{sub}</p>}</div>
    {right && <div className="flex shrink-0 items-center gap-2 text-xs">{right}</div>}
  </li>
);
const Empty = ({ title, ok }: { title: string; ok?: boolean }) => <EmptyState icon={ok ? <PartyPopper className="h-8 w-8 text-success" /> : undefined} title={title} />;

/* -------------------------------------------------------------- finance */

export function FinanceDashboard() {
  const nav = useNavigate();
  const q = useRoleData('finance');
  const actions: QuickAction[] = [
    { label: 'Create invoice', description: 'Bill a client', to: '/finance/invoices/new', icon: Receipt, permission: 'finance.invoices.manage' },
    { label: 'Record payment', description: 'Receipt from a client', to: '/finance/payments', icon: CreditCard, permission: 'finance.receipts.manage' },
    { label: 'Expenses', description: 'Approve and pay', to: '/finance/expenses', icon: Banknote, permission: 'finance.expenses.submit' },
    { label: 'Cheques', description: 'Issue or clear', to: '/r/cheques', icon: ScrollText, permission: 'finance.cheques.manage' },
    { label: 'Payroll', description: 'Run monthly pay', to: '/finance/payroll', icon: HandCoins, permission: 'finance.payroll.view' },
    { label: 'Journals & ledger', description: 'Accounting home', to: '/finance', icon: Landmark, permission: 'finance.view' },
    { label: 'Financial reports', description: 'P&L, balance sheet', to: '/finance/reports', icon: BarChart3, permission: 'finance.reports' },
  ];
  return (
    <div className="space-y-6">
      <Header kind="finance" subtitle="Money in, money out and what's owed." />
      <QuickActions actions={actions} />
      <Shell q={q}>{(d) => {
        const alerts: Alert[] = [];
        if (d.overdueCount) alerts.push({ text: `${plural(d.overdueCount, 'invoice')} overdue · ${money(d.overdueAmount)}`, to: '/finance/invoices', tone: 'danger' });
        if (d.pendingExpenses.count) alerts.push({ text: `${plural(d.pendingExpenses.count, 'expense')} awaiting approval`, to: '/finance/expenses', tone: 'warning' });
        if (d.unpaidExpenses.count) alerts.push({ text: `${plural(d.unpaidExpenses.count, 'approved expense')} to pay`, to: '/finance/expenses', tone: 'warning' });
        if (d.paymentSubmissions) alerts.push({ text: `${plural(d.paymentSubmissions, 'client payment confirmation')} to verify`, to: '/finance/invoices', tone: 'warning' });
        if (d.cheques.length) alerts.push({ text: `${plural(d.cheques.length, 'cheque')} due within 14 days`, to: '/r/cheques', tone: 'warning' });
        return (<>
          <AttentionPanel alerts={alerts} />
          <section className="space-y-2">
            <SectionTitle icon={<Wallet />} title="This month" description="From the first of the month to today." />
            <KpiGrid>
              <Kpi icon={<TrendingUp />} label="Cash collected" value={money(d.collectedThisMonth)} tone="success" hint={`${plural(d.receiptsThisMonth, 'receipt')}`} info="Payments received from clients this month (voided receipts excluded)." onClick={() => nav('/finance/payments')} />
              <Kpi icon={<Receipt />} label="Invoiced" value={money(d.invoicedThisMonth)} hint={`${plural(d.invoicesThisMonth, 'invoice')} issued`} onClick={() => nav('/finance/invoices')} />
              <Kpi icon={<Wallet />} label="Owed to us" value={money(d.receivable)} hint="All unpaid invoice balances" info="Total balance clients still owe on issued and part-paid invoices." onClick={() => nav('/finance/invoices')} />
              <Kpi icon={<AlertTriangle />} label="Overdue" value={money(d.overdueAmount)} tone={d.overdueCount ? 'danger' : 'success'} hint={d.overdueCount ? `${plural(d.overdueCount, 'invoice')} past due` : 'Nothing overdue'} onClick={() => nav('/finance/invoices')} />
              <Kpi icon={<CheckSquare />} label="Expenses to approve" value={d.pendingExpenses.count} tone={d.pendingExpenses.count ? 'warning' : undefined} hint={money(d.pendingExpenses.amount)} onClick={() => nav('/finance/expenses')} />
              <Kpi icon={<Banknote />} label="Expenses to pay" value={d.unpaidExpenses.count} tone={d.unpaidExpenses.count ? 'warning' : undefined} hint={money(d.unpaidExpenses.amount)} info="Approved expenses and claims that haven't been paid out yet." onClick={() => nav('/finance/expenses')} />
            </KpiGrid>
          </section>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Cash flow" description="Collected from clients vs approved expenses, last 6 months">
              <ResponsiveContainer width="100%" height={240}><BarChart data={d.cashFlow}><CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" vertical={false} /><XAxis dataKey="month" {...axis} /><YAxis {...axis} tickFormatter={kShort} /><Tooltip formatter={(v: number) => money(v)} cursor={{ fill: 'rgb(var(--muted))' }} /><Legend /><Bar name="Collected" dataKey="collected" fill="rgb(var(--success))" radius={[3, 3, 0, 0]} /><Bar name="Spent" dataKey="spent" fill="rgb(var(--danger))" radius={[3, 3, 0, 0]} /></BarChart></ResponsiveContainer>
            </Card>
            <Card title="Who owes us, by age" description="Unpaid balances grouped by how late they are">
              <ResponsiveContainer width="100%" height={240}><BarChart data={d.ageing} layout="vertical"><XAxis type="number" {...axis} tickFormatter={kShort} /><YAxis type="category" dataKey="label" width={90} {...axis} /><Tooltip formatter={(v: number) => [money(v), 'Balance']} cursor={{ fill: 'rgb(var(--muted))' }} /><Bar dataKey="amount" radius={[0, 3, 3, 0]}>{d.ageing.map((_: unknown, i: number) => <Cell key={i} fill={['rgb(var(--success))', 'rgb(var(--warning))', 'rgb(var(--warning))', 'rgb(var(--danger))', 'rgb(var(--danger))'][i]} />)}</Bar></BarChart></ResponsiveContainer>
            </Card>
            <Card title="Biggest overdue invoices" description="Chase these first" actions={<ViewAll to="/finance/invoices" />}>
              {!d.overdueInvoices.length ? <Empty ok title="No overdue invoices" /> : <ul className="divide-y divide-border">{d.overdueInvoices.map((i: any) => <ListRow key={i.id} to={`/finance/invoices/${i.id}`} title={i.client} sub={`${i.number} · due ${fmtDate(i.dueDate)}`} right={<><Badge tone={i.daysLate > 60 ? 'danger' : 'warning'}>{i.daysLate}d late</Badge><span className="font-semibold tabular">{money(i.balance)}</span></>} />)}</ul>}
            </Card>
            <Card title="Latest payments received" actions={<ViewAll to="/finance/payments" />}>
              {!d.recentReceipts.length ? <Empty title="No payments recorded yet" /> : <ul className="divide-y divide-border">{d.recentReceipts.map((r: any) => <ListRow key={r.id} to={`/finance/invoices/${r.invoice.id}`} title={r.invoice.client?.name} sub={`${r.invoice.number}${r.method ? ` · ${r.method}` : ''}`} right={<><span className="text-subtle">{fmtDate(r.receivedDate)}</span><span className="font-semibold tabular text-success">{money(r.amount)}</span></>} />)}</ul>}
            </Card>
            {d.cheques.length > 0 && <Card title="Cheques due soon" description="Issued cheques dated within 14 days" actions={<ViewAll to="/r/cheques" />}><ul className="divide-y divide-border">{d.cheques.map((c: any) => <ListRow key={c.id} to={`/r/cheques/${c.id}`} title={c.payee} sub={`Cheque ${c.number}`} right={<><span className="text-subtle">{fmtDate(c.chequeDate)}</span><span className="font-semibold tabular">{money(c.amount)}</span></>} />)}</ul></Card>}
          </div>
        </>);
      }}</Shell>
    </div>
  );
}

/* ---------------------------------------------------------------- sales */

export function SalesDashboard() {
  const nav = useNavigate();
  const q = useRoleData('sales');
  const actions: QuickAction[] = [
    { label: 'New lead', description: 'Capture an enquiry', to: '/r/leads?new=1', icon: Target, permission: 'leads.create' },
    { label: 'Pipeline', description: 'Move deals forward', to: '/sales/pipeline', icon: TrendingUp, permission: 'sales.pipeline.view' },
    { label: 'New quotation', description: 'Price a job', to: '/r/quotations?new=1', icon: FileText, permission: 'quotations.manage' },
    { label: 'New proposal', description: 'Send a proposal', to: '/r/proposals?new=1', icon: Send, permission: 'proposals.manage' },
    { label: 'Book a meeting', description: 'With a client or lead', to: '/r/meetings?new=1', icon: CalendarPlus, permission: 'clients.view' },
    { label: 'Import leads', description: 'From a spreadsheet', to: '/sales/pipeline', icon: Upload, permission: 'leads.import' },
    { label: 'Clients', description: 'Customer list', to: '/r/clients', icon: Building2, permission: 'clients.view' },
  ];
  return (
    <div className="space-y-6">
      <Header kind="sales" subtitle="Your deals, follow-ups and targets." />
      <QuickActions actions={actions} />
      <Shell q={q}>{(d) => {
        const alerts: Alert[] = [];
        if (d.overdueFollowUps) alerts.push({ text: `${plural(d.overdueFollowUps, 'follow-up')} overdue`, to: '/sales/pipeline', tone: 'danger' });
        if (d.todayFollowUps) alerts.push({ text: `${plural(d.todayFollowUps, 'follow-up')} due today`, to: '/sales/pipeline', tone: 'warning' });
        return (<>
          <AttentionPanel alerts={alerts} />
          {d.target && (
            <Card>
              <div className="flex flex-wrap items-end justify-between gap-2"><div><p className="text-xs font-medium text-subtle">Revenue target this period</p><p className="text-lg font-semibold tabular">{money(d.target.achieved)} <span className="text-sm font-normal text-subtle">of {money(d.target.target)}</span></p></div><span className={cn('text-2xl font-semibold tabular', (d.target.pct ?? 0) >= 100 ? 'text-success' : 'text-primary')}>{d.target.pct ?? 0}%</span></div>
              <div className="mt-2 h-3 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={d.target.pct ?? 0} aria-valuemin={0} aria-valuemax={100}><div className={cn('h-3 rounded-full transition-[width] duration-700', (d.target.pct ?? 0) >= 100 ? 'bg-success' : 'bg-primary')} style={{ width: `${Math.min(d.target.pct ?? 0, 100)}%` }} /></div>
            </Card>
          )}
          <section className="space-y-2">
            <SectionTitle icon={<Target />} title={d.scope === 'team' ? 'Team performance' : 'My performance'} description="Open pipeline is live; other figures are for this month." />
            <KpiGrid>
              <Kpi icon={<Target />} label="Open deals" value={d.openLeads} hint={`${d.newLeadsThisMonth} new this month`} onClick={() => nav('/sales/pipeline')} />
              <Kpi icon={<Wallet />} label="Pipeline value" value={money(d.pipelineValue)} hint={`Expected ${money(d.weightedValue)}`} info="Expected = each deal's value × its chance of winning." onClick={() => nav('/sales/pipeline')} />
              <Kpi icon={<Trophy />} label="Won this month" value={d.wonThisMonth.count} tone={d.wonThisMonth.count ? 'success' : undefined} hint={money(d.wonThisMonth.value)} />
              <Kpi icon={<Phone />} label="Calls logged" value={d.callsThisMonth} hint="This month" />
            </KpiGrid>
          </section>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Follow-ups to do" description="Overdue and due today — oldest first" actions={<ViewAll to="/sales/pipeline" label="Pipeline" />}>
              {!d.followUps.length ? <Empty ok title="No follow-ups due. You're on top of it!" /> : <ul className="divide-y divide-border">{d.followUps.map((l: any) => <ListRow key={l.id} to={`/sales/leads/${l.id}`} title={l.name} sub={`${l.contactPerson ? `${l.contactPerson} · ` : ''}${l.stage}`} right={<>{l.phone && <a href={`tel:${l.phone}`} className="rounded p-1 text-subtle hover:bg-muted hover:text-fg" aria-label={`Call ${l.name}`}><Phone className="h-4 w-4" /></a>}<Badge tone={l.followUpDate < new Date().toISOString().slice(0, 10) ? 'danger' : 'warning'}>{fmtDate(l.followUpDate)}</Badge></>} />)}</ul>}
            </Card>
            <Card title="Deals by stage" description="How many deals sit at each step">
              <ResponsiveContainer width="100%" height={260}><BarChart data={d.funnel} layout="vertical"><XAxis type="number" allowDecimals={false} {...axis} /><YAxis type="category" dataKey="stage" width={110} {...axis} /><Tooltip formatter={(v: number, n: string) => (n === 'count' ? [v, 'Deals'] : [money(v), 'Value'])} cursor={{ fill: 'rgb(var(--muted))' }} /><Bar dataKey="count" fill="rgb(var(--primary))" radius={[0, 3, 3, 0]} /></BarChart></ResponsiveContainer>
            </Card>
            {d.quotations.length > 0 && <Card title="Open quotations" description="Draft or sent, soonest expiry first" actions={<ViewAll to="/r/quotations" />}><ul className="divide-y divide-border">{d.quotations.map((x: any) => <ListRow key={x.id} to={`/r/quotations/${x.id}`} title={x.title} sub={`${x.number}${x.validUntil ? ` · valid until ${fmtDate(x.validUntil)}` : ''}`} right={<><Badge tone={statusTone(x.status)}>{x.status}</Badge><span className="font-semibold tabular">{money(x.total)}</span></>} />)}</ul></Card>}
          </div>
        </>);
      }}</Shell>
    </div>
  );
}

/* ------------------------------------------------------------ marketing */

const STATUS_COLORS = ['rgb(var(--primary))', 'rgb(var(--accent))', 'rgb(var(--warning))', 'rgb(var(--success))', 'rgb(var(--danger))', 'rgb(var(--subtle))'];
export function MarketingDashboard() {
  const nav = useNavigate();
  const q = useRoleData('marketing');
  const actions: QuickAction[] = [
    { label: 'Plan content', description: 'Add to the calendar', to: '/social/calendar?new=1', icon: CalendarPlus, permission: 'social.content.create' },
    { label: 'Content calendar', description: "What's going out", to: '/social/calendar', icon: CalendarDays, permission: 'social.view' },
    { label: 'Creative studio', description: 'All content items', to: '/r/content-items', icon: Palette, permission: 'social.view' },
    { label: 'Review content', description: 'Approve drafts', to: '/approvals?type=social_post', icon: CheckSquare, permission: 'social.content.approve' },
    { label: 'Campaigns', description: 'Plan and track', to: '/r/campaigns', icon: Rocket, permission: 'social.view' },
    { label: 'Posting reminders', description: 'Publishing queue', to: '/social/publishing', icon: Send, permission: 'social.view' },
    { label: 'Client reports', description: 'Analytics', to: '/social/reports', icon: BarChart3, permission: 'social.reports.manage' },
  ];
  return (
    <div className="space-y-6">
      <Header kind="marketing" subtitle="Content in production, reviews and what's publishing next." />
      <QuickActions actions={actions} />
      <Shell q={q}>{(d) => {
        const alerts: Alert[] = [];
        if (d.overdueCount) alerts.push({ text: `${plural(d.overdueCount, 'content item')} past internal deadline`, to: '/r/content-items', tone: 'danger' });
        if (d.failedPublishing) alerts.push({ text: `${plural(d.failedPublishing, 'post')} failed to publish`, to: '/social/publishing', tone: 'danger' });
        if (d.awaitingReview) alerts.push({ text: `${plural(d.awaitingReview, 'item')} awaiting review`, to: '/approvals?type=social_post', tone: 'warning' });
        return (<>
          <AttentionPanel alerts={alerts} />
          <KpiGrid>
            <Kpi icon={<Palette />} label="Assigned to me" value={d.mine.length} hint="Not yet published" />
            <Kpi icon={<CalendarClock />} label="Due this week" value={d.dueThisWeek} hint="Internal deadlines, next 7 days" onClick={() => nav('/social/calendar')} />
            <Kpi icon={<ClipboardList />} label="Awaiting review" value={d.awaitingReview} tone={d.awaitingReview ? 'warning' : undefined} hint="Internal or client" onClick={() => nav('/approvals?type=social_post')} />
            <Kpi icon={<Send />} label="Published this month" value={d.publishedThisMonth} tone={d.publishedThisMonth ? 'success' : undefined} hint={`${plural(d.activeCampaigns, 'active campaign')}`} />
          </KpiGrid>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="My content work" description="Soonest deadline first" actions={<ViewAll to="/r/content-items" />}>
              {!d.mine.length ? <Empty ok title="Nothing assigned to you right now" /> : <ul className="divide-y divide-border">{d.mine.map((c: any) => <ListRow key={c.id} to={`/social/content/${c.id}`} title={c.title} sub={c.client?.name} right={<><Badge tone={statusTone(c.statusKey)}>{titleCase(c.statusKey.replace(/_/g, ' '))}</Badge>{c.internalDeadline && <span className="text-subtle">{fmtDate(c.internalDeadline)}</span>}</>} />)}</ul>}
            </Card>
            <Card title="Content by stage" description="Where all live content currently sits">
              {!d.byStatus.length ? <Empty title="No content yet" /> : (
                <div className="flex flex-col items-center gap-4 sm:flex-row">
                  <ResponsiveContainer width="100%" height={200} className="max-w-[220px]"><PieChart><Pie data={d.byStatus} dataKey="count" nameKey="status" innerRadius={50} outerRadius={85} paddingAngle={2}>{d.byStatus.map((_: unknown, i: number) => <Cell key={i} fill={STATUS_COLORS[i % STATUS_COLORS.length]} />)}</Pie><Tooltip formatter={(v: number, n: string) => [v, titleCase(String(n).replace(/_/g, ' '))]} /></PieChart></ResponsiveContainer>
                  <ul className="w-full space-y-1 text-sm">{d.byStatus.map((s: any, i: number) => <li key={s.status} className="flex items-center justify-between gap-2"><span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-full" style={{ background: STATUS_COLORS[i % STATUS_COLORS.length] }} />{titleCase(s.status.replace(/_/g, ' '))}</span><span className="font-medium tabular">{s.count}</span></li>)}</ul>
                </div>
              )}
            </Card>
            <Card title="Publishing in the next 7 days" actions={<ViewAll to="/social/calendar" label="Calendar" />}>
              {!d.scheduled.length ? <Empty title="Nothing scheduled this week" /> : <ul className="divide-y divide-border">{d.scheduled.map((c: any) => <ListRow key={c.id} to={`/social/content/${c.id}`} title={c.title} sub={c.client?.name} right={<span className="text-subtle">{fmtDateTime(c.publishAt)}</span>} />)}</ul>}
            </Card>
            {d.overdue.length > 0 && <Card title="Behind schedule" description="Past internal deadline" className="border-danger/35"><ul className="divide-y divide-border">{d.overdue.map((c: any) => <ListRow key={c.id} to={`/social/content/${c.id}`} title={c.title} sub={c.client?.name} right={<Badge tone="danger">{fmtDate(c.internalDeadline)}</Badge>} />)}</ul></Card>}
          </div>
        </>);
      }}</Shell>
    </div>
  );
}

/* ------------------------------------------------------------- projects */

const HEALTH: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral'; color: string }> = {
  on_track: { label: 'On track', tone: 'success', color: 'rgb(var(--success))' },
  at_risk: { label: 'At risk', tone: 'warning', color: 'rgb(var(--warning))' },
  late: { label: 'Late', tone: 'danger', color: 'rgb(var(--danger))' },
  on_hold: { label: 'On hold', tone: 'neutral', color: 'rgb(var(--subtle))' },
};
export function ProjectsDashboard() {
  const nav = useNavigate();
  const q = useRoleData('projects');
  const actions: QuickAction[] = [
    { label: 'New project', description: 'Start a project', to: '/projects?new=1', icon: FolderPlus, permission: 'projects.create' },
    { label: 'Add task', description: 'Assign work', to: '/tasks?new=1', icon: ListPlus, permission: 'projects.tasks.edit' },
    { label: 'All tasks', description: 'Board and list', to: '/tasks', icon: ListChecks, permission: 'projects.view' },
    { label: 'Team workload', description: "Who's busy", to: '/time/workload', icon: Gauge, permission: 'time.view_team' },
    { label: 'Approve timesheets', description: 'Weekly hours', to: '/time/timesheets', icon: ClipboardList, permission: 'time.approve' },
    { label: 'Approvals', description: 'Review requests', to: '/approvals', icon: CheckSquare, permission: 'approvals.view' },
    { label: 'Project reports', description: 'Progress and cost', to: '/reports?group=projects', icon: BarChart3, permission: 'reports.view' },
  ];
  return (
    <div className="space-y-6">
      <Header kind="projects" subtitle="Delivery health, deadlines and your team's workload." />
      <QuickActions actions={actions} />
      <Shell q={q}>{(d) => {
        const alerts: Alert[] = [];
        if (d.lateProjects) alerts.push({ text: `${plural(d.lateProjects, 'project')} past due date`, to: '/projects?overdue=1', tone: 'danger' });
        if (d.overdueTasks) alerts.push({ text: `${plural(d.overdueTasks, 'task')} overdue`, to: '/tasks', tone: 'danger' });
        if (d.atRiskProjects) alerts.push({ text: `${plural(d.atRiskProjects, 'project')} at risk of slipping`, to: '/projects', tone: 'warning' });
        if (d.timesheetsToApprove) alerts.push({ text: `${plural(d.timesheetsToApprove, 'timesheet')} to approve`, to: '/time/timesheets', tone: 'warning' });
        return (<>
          <AttentionPanel alerts={alerts} />
          <KpiGrid>
            <Kpi icon={<FolderKanban />} label="Active projects" value={d.activeProjects} hint={`${d.lateProjects} late · ${d.atRiskProjects} at risk`} onClick={() => nav('/projects')} />
            <Kpi icon={<AlertTriangle />} label="Overdue tasks" value={d.overdueTasks} tone={d.overdueTasks ? 'danger' : 'success'} hint={`${d.tasksDueThisWeek} due in the next 7 days`} onClick={() => nav('/tasks')} />
            <Kpi icon={<CheckSquare />} label="Tasks completed" value={d.completedThisMonth} tone={d.completedThisMonth ? 'success' : undefined} hint="This month" />
            {d.teamHoursThisWeek !== null ? <Kpi icon={<Clock />} label="Team hours" value={d.teamHoursThisWeek} hint="Last 7 days" onClick={() => nav('/time/workload')} /> : <Kpi icon={<ShieldAlert />} label="Open risks" value={d.openRisks} tone={d.openRisks ? 'warning' : undefined} />}
          </KpiGrid>
          <div className="grid gap-4 lg:grid-cols-3">
            <Card title="Project health" description="At risk = due within 14 days and under 70% done">
              <ResponsiveContainer width="100%" height={180}><PieChart><Pie data={d.health.filter((h: any) => h.count)} dataKey="count" nameKey="health" innerRadius={45} outerRadius={75} paddingAngle={2}>{d.health.filter((h: any) => h.count).map((h: any) => <Cell key={h.health} fill={HEALTH[h.health]!.color} />)}</Pie><Tooltip formatter={(v: number, n: string) => [v, HEALTH[n]?.label ?? n]} /></PieChart></ResponsiveContainer>
              <ul className="mt-2 grid grid-cols-2 gap-1 text-xs">{d.health.map((h: any) => <li key={h.health} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full" style={{ background: HEALTH[h.health]!.color }} />{HEALTH[h.health]!.label}<span className="ml-auto font-semibold tabular">{h.count}</span></li>)}</ul>
            </Card>
            <Card title="Projects needing attention" description="Late and at-risk projects first" className="lg:col-span-2" actions={<ViewAll to="/projects" />}>
              {!d.projects.length ? <EmptyState title="No active projects" /> : <ul className="space-y-3">{d.projects.map((p: any) => {
                const pct = Math.round(Number(p.progress) || 0);
                const h = HEALTH[p.health]!;
                return (
                  <li key={p.id}>
                    <div className="flex items-center justify-between gap-2 text-sm"><Link to={`/projects/${p.id}`} className="min-w-0 truncate font-medium hover:underline">{p.name}<span className="ml-2 text-xs font-normal text-subtle">{p.client?.name}</span></Link><span className="flex shrink-0 items-center gap-2 text-xs"><Badge tone={h.tone}>{h.label}</Badge><span className="tabular text-subtle">{p.daysLeft === null ? 'No due date' : p.daysLeft < 0 ? `${-p.daysLeft}d late` : `${p.daysLeft}d left`}</span></span></div>
                    <div className="mt-1 flex items-center gap-2"><div className="h-2 flex-1 overflow-hidden rounded bg-muted"><div className="h-2 rounded transition-[width] duration-700" style={{ width: `${Math.min(pct, 100)}%`, background: h.color }} /></div><span className="w-9 text-right text-xs font-semibold tabular">{pct}%</span></div>
                  </li>
                );
              })}</ul>}
            </Card>
            <Card title="Overdue tasks" description="Oldest first" className="lg:col-span-3" actions={<ViewAll to="/tasks" />}>
              {!d.overdueTaskList.length ? <Empty ok title="No overdue tasks" /> : <ul className="divide-y divide-border">{d.overdueTaskList.map((t: any) => <ListRow key={t.id} to={`/tasks/${t.id}`} title={t.title} sub={`${t.project?.name ?? 'No project'} · ${t.assignees.map((a: any) => a.user.name).join(', ') || 'Unassigned'}`} right={<>{t.priority !== 'NORMAL' && <Badge tone={t.priority === 'URGENT' || t.priority === 'HIGH' ? 'danger' : 'neutral'}>{titleCase(t.priority)}</Badge>}<Badge tone="danger">{fmtDate(t.dueDate)}</Badge></>} />)}</ul>}
            </Card>
          </div>
        </>);
      }}</Shell>
    </div>
  );
}

/* ------------------------------------------------------------------- HR */

export function HrDashboard() {
  const nav = useNavigate();
  const q = useRoleData('hr');
  const actions: QuickAction[] = [
    { label: 'Add employee', description: 'New team member', to: '/r/employees?new=1', icon: UserPlus, permission: 'employees.manage' },
    { label: 'Employees', description: 'Staff directory', to: '/r/employees', icon: Briefcase, permission: 'employees.view' },
    { label: 'Leave', description: 'Requests and balances', to: '/time/leave', icon: Plane, permission: 'leave.request' },
    { label: 'Attendance', description: 'Clock-ins today', to: '/time/attendance', icon: Fingerprint, permission: 'time.track' },
    { label: 'Work schedules', description: 'Working patterns', to: '/r/work-schedules', icon: CalendarClock, permission: 'time.view_team' },
    { label: 'Approvals', description: 'Leave and more', to: '/approvals', icon: CheckSquare, permission: 'approvals.view' },
    { label: 'Payroll', description: 'Monthly pay', to: '/finance/payroll', icon: HandCoins, permission: 'finance.payroll.view' },
  ];
  return (
    <div className="space-y-6">
      <Header kind="hr" subtitle="Who's in, who's away and what needs HR action." />
      <QuickActions actions={actions} />
      <Shell q={q}>{(d) => {
        const alerts: Alert[] = [];
        if (d.pendingLeaveCount) alerts.push({ text: `${plural(d.pendingLeaveCount, 'leave request')} to review`, to: '/time/leave', tone: 'warning' });
        if (d.probation.length) alerts.push({ text: `${plural(d.probation.length, 'probation')} ending within 30 days`, to: '/r/employees', tone: 'warning' });
        if (d.timesheetsToApprove) alerts.push({ text: `${plural(d.timesheetsToApprove, 'timesheet')} to approve`, to: '/time/timesheets', tone: 'warning' });
        const absentOrUnknown = Math.max(d.headcount - d.clockedInToday - d.onLeaveToday.length, 0);
        return (<>
          <AttentionPanel alerts={alerts} />
          <KpiGrid>
            <Kpi icon={<Users />} label="Headcount" value={d.headcount} hint={`${d.byDepartment.length} departments`} onClick={() => nav('/r/employees')} />
            <Kpi icon={<Fingerprint />} label="Clocked in today" value={d.clockedInToday} tone="success" hint={`${absentOrUnknown} not clocked in`} onClick={() => nav('/time/attendance')} />
            <Kpi icon={<Plane />} label="On leave today" value={d.onLeaveToday.length} hint="Approved leave" />
            <Kpi icon={<CheckSquare />} label="Leave to approve" value={d.pendingLeaveCount} tone={d.pendingLeaveCount ? 'warning' : undefined} onClick={() => nav('/time/leave')} />
          </KpiGrid>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Team by department" actions={<ViewAll to="/r/departments" label="Departments" />}>
              {!d.byDepartment.length ? <EmptyState title="No employees yet" /> : <ResponsiveContainer width="100%" height={Math.max(160, d.byDepartment.length * 32)}><BarChart data={d.byDepartment} layout="vertical"><XAxis type="number" allowDecimals={false} {...axis} /><YAxis type="category" dataKey="department" width={130} {...axis} /><Tooltip formatter={(v: number) => [v, 'People']} cursor={{ fill: 'rgb(var(--muted))' }} /><Bar dataKey="count" fill="rgb(var(--accent))" radius={[0, 3, 3, 0]} /></BarChart></ResponsiveContainer>}
            </Card>
            <Card title="Leave requests waiting" description="Earliest start date first" actions={<ViewAll to="/time/leave" />}>
              {!d.pendingLeave.length ? <Empty ok title="No leave requests waiting" /> : <ul className="divide-y divide-border">{d.pendingLeave.map((l: any) => <ListRow key={l.id} to={l.approvalId ? `/approvals/${l.approvalId}` : '/approvals'} title={l.employee.name} sub={`${l.leaveType.name} · ${Number(l.days)} day(s)`} right={<span className="text-subtle">{fmtDate(l.startDate)} – {fmtDate(l.endDate)}</span>} />)}</ul>}
            </Card>
            <Card title="Away today">
              {!d.onLeaveToday.length ? <Empty ok title="Everyone's in today" /> : <ul className="divide-y divide-border">{d.onLeaveToday.map((l: any) => <ListRow key={l.id} title={l.employee.name} sub={l.leaveType.name} right={<span className="text-subtle">Back after {fmtDate(l.endDate)}</span>} />)}</ul>}
            </Card>
            <Card title="Coming up" description="New joiners, probation reviews and holidays">
              {!d.joiners.length && !d.probation.length && !d.holidays.length ? <EmptyState title="Nothing coming up" /> : (
                <ul className="divide-y divide-border">
                  {d.joiners.map((e: any) => <ListRow key={`j${e.id}`} to={`/r/employees/${e.id}`} title={e.name} sub={`Joining · ${e.designation ?? e.department?.name ?? ''}`} right={<Badge tone="success">{fmtDate(e.startDate)}</Badge>} />)}
                  {d.probation.map((e: any) => <ListRow key={`p${e.id}`} to={`/r/employees/${e.id}`} title={e.name} sub={`Probation ends · ${e.designation ?? ''}`} right={<Badge tone="warning">{fmtDate(e.probationEnd)}</Badge>} />)}
                  {d.holidays.map((h: any) => <ListRow key={`h${h.id}`} title={h.name} sub="Public holiday" right={<Badge tone="primary">{fmtDate(h.date)}</Badge>} />)}
                </ul>
              )}
            </Card>
          </div>
        </>);
      }}</Shell>
    </div>
  );
}
