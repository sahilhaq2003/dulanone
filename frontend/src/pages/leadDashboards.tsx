/** The personal “My leads” dashboard for every employee who owns leads. */
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, Clock, Gauge, Sparkles, TrendingUp, Trophy, Users2 } from 'lucide-react';
import { get } from '@/lib/api';
import { Badge, Card, ErrorState, Kpi, PageHeader, Skeleton } from '@/components/ui';
import { cn, fmtDateTime } from '@/lib/utils';
import { FollowUpBadge } from '@/modules/leads/LeadParts';

const pct = (v: number | null | undefined) => (v == null ? '—' : `${v}%`);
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
