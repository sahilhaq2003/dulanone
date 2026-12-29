/**
 * Lead management dashboard (approvers / reviewers) and the personal
 * “My leads” dashboard for every employee who owns leads.
 */
import { ReactNode, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip, CartesianGrid, Legend } from 'recharts';
import { AlertTriangle, CalendarClock, CheckCircle2, Clock, Download, FileSearch, Gauge, Mail, Phone, ShieldCheck, Sparkles, Target, TrendingUp, Trophy, Users2, XCircle } from 'lucide-react';
import { get } from '@/lib/api';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, Kpi, PageHeader, Skeleton } from '@/components/ui';
import { cn, fmtDate, fmtDateTime, today, addDays } from '@/lib/utils';
import { FollowUpBadge } from '@/modules/leads/LeadParts';

const pct = (v: number | null | undefined) => (v == null ? '—' : `${v}%`);
function exportCsv(name: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]!);
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const blob = new Blob([[cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${name}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
const axis = { fontSize: 11, stroke: 'rgb(var(--subtle))' };

export function LeadManagementDashboard() {
  const t = today();
  const [range, setRange] = useState({ from: `${t.slice(0, 7)}-01`, to: t });
  const q = useQuery({ queryKey: ['lead-management', range], queryFn: () => get<{ data: any }>('/sales/lead-management', range) });
  const presets: [string, () => { from: string; to: string }][] = [
    ['This month', () => ({ from: `${t.slice(0, 7)}-01`, to: t })], ['Last 30 days', () => ({ from: addDays(t, -29), to: t })],
    ['This quarter', () => { const m = Math.floor((Number(t.slice(5, 7)) - 1) / 3) * 3 + 1; return { from: `${t.slice(0, 4)}-${String(m).padStart(2, '0')}-01`, to: t }; }], ['This year', () => ({ from: `${t.slice(0, 4)}-01-01`, to: t })],
  ];
  const d = q.data?.data;
  const k = d?.kpis;
  return (
    <div className="space-y-4">
      <PageHeader title="Lead management" description="Research approvals, pipeline health, follow-ups and conversion — for the selected period."
        actions={<Link to="/research?scope=all&status=Pending%20Approval"><Button size="sm"><ShieldCheck className="h-4 w-4" />Pending approvals{k?.pending ? <Badge tone="warning" className="ml-1">{k.pending}</Badge> : null}</Button></Link>} />
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="From"><Input type="date" value={range.from} max={range.to} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
          <Field label="To"><Input type="date" value={range.to} min={range.from} max={t} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
          <div className="flex flex-wrap gap-1.5">{presets.map(([l, f]) => <Button key={l} size="sm" variant="outline" onClick={() => setRange(f())}>{l}</Button>)}</div>
          <p className="text-xs text-subtle sm:ml-auto">Reporting period: <b className="text-fg">{fmtDate(range.from)} – {fmtDate(range.to)}</b></p>
        </div>
      </Card>
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !d ? <Skeleton className="h-96" /> : (
        <>
          <Group title="Research & approvals (in period)">
            <Kpi label="Total researched leads" value={k.researched} icon={<FileSearch />} />
            <Kpi label="Pending approvals (now)" value={k.pending} tone={k.pending ? 'warning' : undefined} icon={<ShieldCheck />} />
            <Kpi label="Approved leads" value={k.approved} tone="success" icon={<CheckCircle2 />} />
            <Kpi label="Rejected leads" value={k.rejected} icon={<XCircle />} />
          </Group>
          <Group title="Pipeline now (all leads)">
            <Kpi label="Active leads" value={k.activeLeads} icon={<Target />} />
            <Kpi label="Email-based leads" value={k.emailLeads} icon={<Mail />} />
            <Kpi label="Outbound leads" value={k.outboundLeads} icon={<Phone />} />
            <Kpi label="High-probability (≥70%)" value={k.highProbability} tone="success" icon={<Sparkles />} />
            <Kpi label="Pending follow-ups" value={k.pendingFollowUps} icon={<CalendarClock />} />
            <Kpi label="Overdue follow-ups" value={k.overdueFollowUps} tone={k.overdueFollowUps ? 'danger' : undefined} icon={<AlertTriangle />} />
            <Kpi label="Average lead probability" value={pct(k.avgProbability)} icon={<Gauge />} info="Average of the owners’ estimates for active leads. Not a conversion rate." />
          </Group>
          <Group title="Results (leads approved in period)">
            <Kpi label="Converted customers" value={k.converted} tone="success" icon={<Trophy />} />
            <Kpi label="Lost leads" value={k.lost} icon={<XCircle />} />
            <Kpi label="Actual sales conversion rate" value={pct(k.conversionRate)} icon={<TrendingUp />} info={d.definitions.conversionRate} />
          </Group>
          <p className="text-xs text-subtle">{d.definitions.conversionRate} {d.definitions.active}</p>
          <div className="grid gap-4 xl:grid-cols-2">
            <Card title="Employee performance" actions={<Button size="sm" variant="ghost" onClick={() => exportCsv(`employee-performance_${range.from}_${range.to}`, d.employee.map((e: any) => ({ Employee: e.name, 'Active leads': e.activeLeads, 'Overdue follow-ups': e.overdue, 'Approved & assigned (period)': e.approvedAssigned, Converted: e.converted, 'Conversion rate %': e.conversionRate ?? '', 'Avg probability %': e.avgProbability ?? '' })))}><Download className="h-4 w-4" />CSV</Button>}>
              {!d.employee.length ? <EmptyState title="No assigned leads" /> : <>
                <div className="h-64"><ResponsiveContainer><BarChart data={d.employee.slice(0, 10)}><CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" /><XAxis dataKey="name" tick={axis} interval={0} angle={-15} textAnchor="end" height={50} /><YAxis tick={axis} allowDecimals={false} /><Tooltip /><Legend /><Bar dataKey="activeLeads" name="Active" fill="rgb(var(--primary))" radius={[4, 4, 0, 0]} /><Bar dataKey="converted" name="Converted" fill="rgb(var(--success))" radius={[4, 4, 0, 0]} /><Bar dataKey="overdue" name="Overdue" fill="rgb(var(--danger))" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>
                <Table cols={['Employee', 'Active', 'Overdue', 'Assigned (period)', 'Converted', 'Rate', 'Avg prob.']} rows={d.employee.map((e: any) => [e.name, e.activeLeads, e.overdue, e.approvedAssigned, e.converted, pct(e.conversionRate), pct(e.avgProbability)])} />
              </>}
            </Card>
            <Card title="Industry performance (approved in period)" actions={<Button size="sm" variant="ghost" onClick={() => exportCsv(`industry-performance_${range.from}_${range.to}`, d.industries.map((i: any) => ({ Industry: i.industry, Approved: i.approved, Converted: i.converted, 'Conversion rate %': i.conversionRate ?? '' })))}><Download className="h-4 w-4" />CSV</Button>}>
              {!d.industries.length ? <EmptyState title="No approvals in this period" /> : <>
                <div className="h-64"><ResponsiveContainer><BarChart data={d.industries.slice(0, 10)} layout="vertical" margin={{ left: 20 }}><CartesianGrid strokeDasharray="3 3" stroke="rgb(var(--border))" /><XAxis type="number" tick={axis} allowDecimals={false} /><YAxis type="category" dataKey="industry" tick={axis} width={110} /><Tooltip /><Legend /><Bar dataKey="approved" name="Approved" fill="rgb(var(--primary))" radius={[0, 4, 4, 0]} /><Bar dataKey="converted" name="Converted" fill="rgb(var(--success))" radius={[0, 4, 4, 0]} /></BarChart></ResponsiveContainer></div>
                <Table cols={['Industry', 'Approved', 'Converted', 'Rate']} rows={d.industries.map((i: any) => [i.industry, i.approved, i.converted, pct(i.conversionRate)])} />
              </>}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}
const Group = ({ title, children }: { title: string; children: ReactNode }) => <section><h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-subtle">{title}</h2><div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{children}</div></section>;
function Table({ cols, rows }: { cols: string[]; rows: ReactNode[][] }) {
  return <div className="mt-3 overflow-x-auto"><table className="w-full text-sm"><thead className="text-xs text-subtle"><tr>{cols.map((c) => <th key={c} className="px-2 py-1.5 text-left font-medium">{c}</th>)}</tr></thead><tbody>{rows.map((r, i) => <tr key={i} className="border-t border-border">{r.map((c, j) => <td key={j} className="px-2 py-1.5 tabular">{c}</td>)}</tr>)}</tbody></table></div>;
}

/* ------------------------------------------------------------------ my leads */

export function MyLeadsDashboard() {
  const q = useQuery({ queryKey: ['my-leads'], queryFn: () => get<{ data: any }>('/sales/my-leads') });
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const d = q.data?.data;
  return (
    <div className="space-y-4">
      <PageHeader title="My leads" description="Your assigned customers, today’s follow-ups, meetings and recent activity." />
      {!d ? <Skeleton className="h-96" /> : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Kpi label="My assigned leads" value={d.kpis.assigned} icon={<Users2 />} />
            <Kpi label="New assignments (7 days)" value={d.kpis.newAssignments} icon={<Sparkles />} />
            <Kpi label="Today’s follow-ups" value={d.kpis.today} tone={d.kpis.today ? 'warning' : undefined} icon={<CalendarClock />} />
            <Kpi label="Overdue follow-ups" value={d.kpis.overdue} tone={d.kpis.overdue ? 'danger' : undefined} icon={<AlertTriangle />} />
            <Kpi label="Average probability" value={pct(d.kpis.avgProbability)} icon={<Gauge />} info="Average of your estimates for your active leads." />
            <Kpi label="Converted customers" value={d.kpis.converted} tone="success" icon={<Trophy />} />
            <Kpi label="My conversion rate" value={pct(d.kpis.conversionRate)} icon={<TrendingUp />} info="Your converted leads ÷ leads assigned to you." />
            <Kpi label="Upcoming meetings (14 days)" value={d.meetings.length} icon={<Clock />} />
          </div>
          <div className="grid gap-4 xl:grid-cols-2">
            <LeadList title="Overdue follow-ups" rows={d.overdue} empty="Nothing overdue — well done." danger />
            <LeadList title="Today’s follow-ups" rows={d.todayFollowUps} empty="No follow-ups due today." />
            <LeadList title="New assignments" rows={d.newAssignments} empty="No new assignments this week." />
            <LeadList title="High-priority customers" rows={d.highPriority} empty="No high-priority leads." />
            <Card title="Upcoming meetings">{!d.meetings.length ? <p className="text-sm text-subtle">No meetings scheduled.</p> : <ul className="divide-y divide-border">{d.meetings.map((m: any) => <li key={m.id} className="py-2 text-sm"><p className="font-medium">{m.title}</p><p className="text-xs text-subtle">{fmtDateTime(m.startAt)}{m.leadName ? <> · <Link className="text-primary hover:underline" to={`/sales/leads/${m.leadId}`}>{m.leadName}</Link></> : null}</p></li>)}</ul>}</Card>
            <Card title="Recent customer activity">{!d.recent.length ? <p className="text-sm text-subtle">No activity yet.</p> : <ul className="space-y-2">{d.recent.map((a: any) => <li key={a.id} className="border-l-2 border-border pl-3 text-sm"><Link to={`/sales/leads/${a.leadId}`} className="font-medium hover:underline">{a.leadName}</Link><p className="line-clamp-2 text-xs">{a.body}</p><p className="text-[11px] text-subtle">{fmtDateTime(a.at)} · {a.kind}</p></li>)}</ul>}</Card>
          </div>
          <LeadList title="All my active leads" rows={d.leads} empty="No leads assigned to you yet." />
        </>
      )}
    </div>
  );
}
function LeadList({ title, rows, empty, danger }: { title: string; rows: any[]; empty: string; danger?: boolean }) {
  return (
    <Card title={`${title} (${rows.length})`} className={cn(danger && rows.length > 0 && 'border-danger/40')}>
      {!rows.length ? <p className="text-sm text-subtle">{empty}</p> : <ul className="divide-y divide-border">{rows.slice(0, 50).map((l) => (
        <li key={l.id}><Link to={`/sales/leads/${l.id}`} className="flex items-center justify-between gap-3 py-2 text-sm hover:bg-muted/30">
          <span className="min-w-0"><span className="block truncate font-medium">{l.name}</span><span className="block truncate text-xs text-subtle">{l.referenceNo} · {l.stage.name}{l.commMethod ? ` · ${l.commMethod === 'email' ? 'email' : 'phone'}` : ''}</span></span>
          <span className="flex shrink-0 items-center gap-2 text-xs">{l.priority === 'High' && <Badge tone="danger">High</Badge>}<span className="tabular">{pct(l.winProbability)}</span>{l.nextFollowUpAt && <FollowUpBadge lead={l} closed={l.stage?.isWon || l.stage?.isLost} />}</span>
        </Link></li>
      ))}</ul>}
    </Card>
  );
}
