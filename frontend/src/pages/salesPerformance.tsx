/**
 * Sales and research performance. Every figure comes from recorded work; there
 * is nothing to fill in. Each counter opens the records it was counted from.
 */
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CheckCircle2, FileText, FileWarning, Goal, Handshake, ListChecks, Percent, Phone, PhoneMissed, PhoneOutgoing, SearchCheck, Timer, Trophy, UserCheck, Users2, XCircle } from 'lucide-react';
import { SALES_TARGET_TYPES, SalesTargetType } from '@dulan/domain';
import { get } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, EmptyState, ErrorState, Input, Kpi, Modal, PageHeader, Pagination, SearchableSelect, SectionTitle, Select, Skeleton, TabPanel, TabsBar } from '@/components/ui';
import { duration, fmtDate, fmtDateTime, money, today } from '@/lib/utils';
import { usePersistentState } from '@/lib/usePersistentState';
import { Meter, pctText, Range, RangePicker, ranges, SimpleTable, Warnings } from '@/modules/sales/parts';

const PERIOD: Record<string, string> = { daily: 'Today', weekly: 'This week', monthly: 'This month' };
interface People { data: { id: number; name: string; employeeNo: string | null; types: SalesTargetType[] }[]; campaigns: { id: number; name: string }[]; me: number; can: { management: boolean; targets: boolean; settings: boolean } }
export const usePeople = () => useQuery({ queryKey: ['sales-performance', 'people'], queryFn: () => get<People>('/sales/performance/people') });
const CampaignPick = ({ value, onChange }: { value: string; onChange: (v: string) => void }) => { const q = usePeople(); return <div className="w-52" role="group" aria-label="Campaign"><SearchableSelect value={value} onChange={onChange} placeholder="All campaigns" options={(q.data?.campaigns ?? []).map((c) => ({ value: String(c.id), label: c.name }))} /></div>; };

/* ------------------------------------------------------------------ records behind a counter */

interface Drill { metric: string; title?: string; userId?: number; industry?: string; from: string; to: string; campaignId?: string }
function DrillDown({ drill, onClose }: { drill: Drill | null; onClose: () => void }) {
  return <Modal open={!!drill} onOpenChange={(o) => !o && onClose()} title={drill?.title ?? 'Records'} wide>{drill && <DrillList key={JSON.stringify(drill)} drill={drill} />}</Modal>;
}
function DrillList({ drill }: { drill: Drill }) {
  const [page, setPage] = useState(1);
  const query: Record<string, unknown> = { ...drill, title: undefined };
  const q = useQuery({ queryKey: ['sales-performance', 'records', drill, page], queryFn: () => get<{ data: any[]; label: string; kind: 'period' | 'now'; total: number; pages: number }>('/sales/performance/records', { ...query, page }), placeholderData: keepPreviousData });
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-48" />;
  return (
    <div className="space-y-3">
      <p className="text-sm text-subtle"><b className="text-fg">{q.data.total}</b> {q.data.label.toLowerCase()} · {q.data.kind === 'now' ? 'as of now' : `${fmtDate(drill.from)} – ${fmtDate(drill.to)}`}</p>
      <SimpleTable empty="No records." cols={['Record', 'Date', 'Employee', 'Details']} rows={q.data.data.map((r) => {
        const to = r.leadId ? `/sales/leads/${r.leadId}` : r.researchId ? `/research/${r.researchId}` : null;
        return [<span key="t">{to ? <Link to={to} className="font-medium text-primary hover:underline">{r.title}</Link> : r.title}<span className="block text-xs text-subtle">{r.ref}</span></span>, r.at ? fmtDateTime(r.at) : '—', r.user ?? '—', r.detail ?? '—'];
      })} />
      <Pagination page={page} pages={q.data.pages} onPage={setPage} />
    </div>
  );
}

/* ------------------------------------------------------------------ one employee */

const STATUS: Record<string, { label: string; tone: 'success' | 'danger' | 'primary' | 'neutral' }> = { met: { label: 'Target met', tone: 'success' }, missed: { label: 'Missed', tone: 'danger' }, in_progress: { label: 'In progress', tone: 'primary' }, off: { label: 'Day off', tone: 'neutral' }, upcoming: { label: 'Upcoming', tone: 'neutral' } };
const COUNT_ICON: Record<string, [string, JSX.Element, ('danger' | 'warning' | 'success')?]> = {
  calls: ['Call attempts', <PhoneOutgoing />], calls_answered: ['Answered calls', <Phone />], calls_unanswered: ['Unanswered calls', <PhoneMissed />], follow_ups_due: ['Follow-ups due', <CalendarClock />], follow_ups_completed: ['Follow-ups completed', <CheckCircle2 />], follow_ups_pending: ['Follow-ups pending', <CalendarClock />], follow_ups_all_overdue: ['Follow-ups overdue', <AlertTriangle />, 'danger'],
  meetings: ['Meetings arranged', <Handshake />], won: ['Won', <Trophy />, 'success'], lost: ['Lost', <XCircle />], overdue_leads: ['Overdue leads', <Timer />, 'danger'], incomplete_forms: ['Incomplete forms', <FileWarning />, 'warning'], missing_evidence: ['Missing call evidence', <FileWarning />, 'warning'],
};
export function MyPerformancePage() {
  const [sp, setSp] = useSearchParams();
  const people = usePeople();
  const { me } = useAuth();
  const id = Number(sp.get('user')) || me!.id;
  const person = people.data?.data.find((p) => p.id === id);
  const asked = sp.get('type') as SalesTargetType | null;
  const type: SalesTargetType = asked && asked in SALES_TARGET_TYPES ? asked : person?.types[0] ?? 'acquisition';
  const [range, setRange] = useState<Range>(ranges()[2]![1]);
  const [date, setDate] = useState(today());
  const [campaign, setCampaign] = useState('');
  const [drill, setDrill] = useState<Drill | null>(null);
  const q = useQuery({ queryKey: ['sales-performance', 'employee', id, type, range, date, campaign], queryFn: () => get<{ data: any }>(`/sales/performance/employee/${id}`, { type, ...range, date, campaignId: campaign }), placeholderData: keepPreviousData, refetchInterval: 120_000 });
  const d = q.data?.data.type === type ? q.data.data : undefined;
  const patch = (k: string, v: string) => { const n = new URLSearchParams(sp); n.set(k, v); setSp(n, { replace: true }); };
  const open = (metric: string, title?: string, r: Range = range) => setDrill({ metric, title, userId: id, ...r, campaignId: campaign });
  const main = type === 'research' ? 'research_valid' : 'contacts', noun = type === 'research' ? 'Valid research leads' : 'New contacts';
  return (
    <div className="space-y-4">
      <PageHeader title={id === me?.id ? 'My performance' : person?.name ?? 'Employee performance'} description={`${SALES_TARGET_TYPES[type]}. Calculated from recorded work; no daily report is needed.`}
        actions={<div className="flex flex-wrap gap-2"><Link to={`/sales/plans?user=${id}`}><Button variant="outline">Plan</Button></Link>{type === 'research' && <Link to={`/sales/recap?user=${id}&month=${range.to.slice(0, 7)}`}><Button variant="outline">Monthly recap</Button></Link>}</div>} />
      <div className="flex flex-wrap items-center gap-2">
        {(people.data?.data.length ?? 0) > 1 && <div className="w-56" role="group" aria-label="Employee"><SearchableSelect clearable={false} value={String(id)} onChange={(v) => v && patch('user', v)} options={people.data!.data.map((p) => ({ value: String(p.id), label: p.name }))} /></div>}
        {(Object.keys(SALES_TARGET_TYPES) as SalesTargetType[]).map((t) => <Button key={t} size="sm" variant={t === type ? 'primary' : 'outline'} aria-pressed={t === type} onClick={() => patch('type', t)}>{SALES_TARGET_TYPES[t]}</Button>)}
      </div>
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !d ? <Skeleton className="h-96" /> : <>
        {!d.hasTarget && <p className="rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm">No {SALES_TARGET_TYPES[type].toLowerCase()} target is set for this employee. A manager can set one under Sales targets.</p>}
        <SectionTitle title="Targets" />
        <label className="flex items-center gap-2 text-xs text-subtle">Target date<Input type="date" className="w-auto" value={date} max={today()} onChange={(e) => e.target.value && setDate(e.target.value)} /></label>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {d.periods.map((p: any) => <Meter key={p.period} label={`${date === today() ? PERIOD[p.period] : { daily: fmtDate(date), weekly: 'That week', monthly: 'That month' }[p.period as 'daily']}: ${noun.toLowerCase()}`} {...p} over={Math.max(0, p.actual - p.target)} onClick={() => open(main, noun, { from: p.start, to: p.end })} hint={p.period === 'daily' ? (p.target ? null : 'Day off') : <>{p.workingDays} working days{!p.ended && p.expected > p.actual ? ` · ${p.expected} expected by now` : ''}</>} />)}
          {type === 'acquisition' && d.wins && <Meter label="Won leads this month" {...d.wins} />}
        </div>
        <Card title="Needs attention"><Warnings rows={d.warnings} /></Card>
        <SectionTitle title="Results" />
        <div className="flex flex-wrap items-center gap-2"><RangePicker value={range} onChange={setRange} /><CampaignPick value={campaign} onChange={setCampaign} /></div>
        {type === 'acquisition' ? <AcquisitionResults d={d} open={open} /> : <ResearchResults d={d} open={open} />}
        <Card title="Day by day"><SimpleTable cols={['Date', 'Target', noun, 'Result']} rows={d.history.map((h: any) => [fmtDate(h.date), h.target || '—', h.actual ? <button key="a" type="button" className="text-primary hover:underline" onClick={() => open(main, `${noun}, ${fmtDate(h.date)}`, { from: h.date, to: h.date })}>{h.actual}</button> : 0, <Badge key="s" tone={STATUS[h.status]?.tone ?? 'neutral'}>{STATUS[h.status]?.label ?? h.status}</Badge>])} /></Card>
      </>}
      <DrillDown drill={drill} onClose={() => setDrill(null)} />
    </div>
  );
}
type Open = (metric: string, title?: string) => void;
function AcquisitionResults({ d, open }: { d: any; open: Open }) {
  return <>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Kpi label="New contacts" value={d.counts.contacts} icon={<UserCheck />} onClick={() => open('contacts', 'New contacts')} info="Leads moved from New to Contacted with an answered call, screenshot and complete form. Each lead counts once." />
      {Object.entries(COUNT_ICON).filter(([k]) => d.counts[k] !== undefined).map(([k, [label, icon, tone]]) => <Kpi key={k} label={label} value={d.counts[k]} icon={icon} tone={d.counts[k] ? tone : undefined} onClick={() => open(k, label)} />)}
      <Kpi label="Total call time" value={duration(d.duration.totalSeconds)} icon={<Timer />} hint={`Average ${duration(Math.round(d.duration.averageSeconds ?? 0))} · longest ${duration(d.duration.longestSeconds ?? 0)}`} />
      <Kpi label="Follow-up completion" value={pctText(d.followUpCompletion)} icon={<ListChecks />} hint={`Target ${d.followUpTargetPct}%`} tone={d.followUpCompletion != null && d.followUpCompletion < d.followUpTargetPct ? 'warning' : undefined} />
      <Kpi label="Conversion rate" value={pctText(d.conversion.rate)} icon={<Percent />} info="Won in the period ÷ new contacts in the period." hint={`${d.conversion.fromThisPeriod} won from this period’s contacts · ${d.conversion.fromEarlier} from earlier contacts`} />
      <Kpi label="Conversion of these contacts" value={pctText(d.conversion.cohortRate)} icon={<Percent />} info="Of the leads first contacted in the period, how many are won so far." />
    </div>
    <div className="grid gap-4 xl:grid-cols-2"><Conversion title="By campaign" rows={d.campaigns} /><Conversion title="By industry" rows={d.industries} /><Card title="Lost reasons"><SimpleTable cols={['Reason', 'Leads']} rows={d.lostReasons.map((x: any) => [x.name, x.count])} /></Card></div>
  </>;
}
function ResearchResults({ d, open }: { d: any; open: Open }) {
  const k = (m: string, label: string, icon: JSX.Element, tone?: 'danger' | 'warning' | 'success') => d.counts[m] !== undefined && <Kpi key={m} label={label} value={d.counts[m]} icon={icon} tone={d.counts[m] ? tone : undefined} onClick={m === 'duplicates_prevented' ? undefined : () => open(m, label)} />;
  return <>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {k('research_valid', 'Valid research leads', <SearchCheck />)}{k('research_assigned', 'Assigned', <UserCheck />, 'success')}{k('research_unassigned', 'Unassigned', <Users2 />, 'warning')}{k('research_drafts', 'Incomplete drafts', <FileText />, 'warning')}{k('duplicates_prevented', 'Duplicates prevented', <FileWarning />)}
      <Kpi label="With source URL" value={pctText(d.completion.sourceUrl)} icon={<Percent />} tone={d.completion.sourceUrl != null && d.completion.sourceUrl < 100 ? 'warning' : undefined} /><Kpi label="Mandatory information" value={pctText(d.completion.mandatory)} icon={<Percent />} tone={d.completion.mandatory != null && d.completion.mandatory < 100 ? 'warning' : undefined} />
    </div>
    <div className="grid gap-4 xl:grid-cols-3">{([['By industry', d.industries], ['By location', d.locations], ['By campaign', d.campaigns]] as const).map(([t, rows]) => <Card key={t} title={t}><SimpleTable cols={['Name', 'Leads']} rows={rows.map((x: any) => [x.name, x.count])} /></Card>)}</div>
  </>;
}
const Conversion = ({ title, rows, onIndustry }: { title: string; rows: any[]; onIndustry?: (name: string) => void }) => <Card title={title}><SimpleTable cols={['Name', 'Contacts', 'Won', 'Lost', 'Conversion']} rows={rows.map((x) => [onIndustry ? <button key="n" type="button" className="text-left text-primary hover:underline" onClick={() => onIndustry(x.name)}>{x.name}</button> : x.name, x.contacts, x.won, x.lost, pctText(x.conversion)])} /></Card>;

/* ------------------------------------------------------------------ management */

const GROUPS: [string, string[]][] = [
  ['Lead research', ['research_valid', 'research_unassigned', 'research_assigned', 'research_total', 'research_all_assigned', 'research_pool']],
  ['Pipeline now', ['pipeline_open', 'stage_new', 'stage_contacted', 'stage_follow_up_1', 'stage_follow_up_2', 'stage_operational', 'stage_won', 'stage_lost']],
  ['Work in the period', ['contacts', 'calls', 'calls_answered', 'calls_unanswered', 'follow_up_activities', 'meetings', 'won', 'lost']],
  ['Needs attention', ['follow_ups_pending', 'follow_ups_all_overdue', 'follow_ups_missed', 'overdue_leads', 'incomplete_forms', 'missing_evidence']],
];
const TABS = ['overview', 'missed'];
export function SalesPerformancePage() {
  const [sp, setSp] = useSearchParams();
  const people = usePeople();
  const [f, setF] = usePersistentState('sales-performance', { campaignId: '', userId: '' });
  const [range, setRange] = useState<Range>(ranges()[2]![1]);
  const tab = TABS.includes(sp.get('tab') ?? '') ? sp.get('tab')! : 'overview';
  const linked = sp.get('metric');
  const query = { ...range, ...f };
  const q = useQuery({ queryKey: ['sales-performance', 'management', query], queryFn: () => get<{ data: any }>('/sales/performance/management', query), placeholderData: keepPreviousData });
  const d = q.data?.data;
  const [drill, setDrill] = useState<Drill | null>(null);
  const open = (metric: string, extra: Partial<Drill> = {}) => setDrill({ metric, title: d?.definitions[metric]?.label, ...range, campaignId: f.campaignId, userId: Number(f.userId) || undefined, ...extra });
  const close = () => { setDrill(null); if (linked) { const n = new URLSearchParams(sp); n.delete('metric'); setSp(n, { replace: true }); } };
  const shown = drill ?? (linked && d?.definitions[linked] ? { metric: linked, title: d.definitions[linked].label, ...range } : null);
  return (
    <div className="space-y-4">
      <PageHeader title="Sales performance" description="Research, customer acquisition and results. Select a figure to see its records."
        actions={<div className="flex flex-wrap gap-2">{(people.data?.can.targets || people.data?.can.settings) && <Link to="/sales/targets"><Button variant="outline"><Goal className="h-4 w-4" />Targets and rules</Button></Link>}<Link to="/reports?group=sales"><Button variant="outline">Reports</Button></Link></div>} />
      <div className="flex flex-wrap items-center gap-2"><RangePicker value={range} onChange={setRange} /><CampaignPick value={f.campaignId} onChange={(campaignId) => setF((x) => ({ ...x, campaignId }))} />
        <div className="w-52" role="group" aria-label="Employee"><SearchableSelect value={f.userId} onChange={(userId) => setF((x) => ({ ...x, userId }))} placeholder="All employees" options={(people.data?.data ?? []).map((p) => ({ value: String(p.id), label: p.name }))} /></div></div>
      <TabsBar value={tab} onChange={(v) => setSp(v === 'overview' ? {} : { tab: v }, { replace: true })} tabs={[{ value: 'overview', label: 'Overview' }, { value: 'missed', label: 'Missed daily targets' }]}>
        <TabPanel value="overview">{q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !d ? <Skeleton className="h-96" /> : <div className="space-y-5">
          {GROUPS.map(([title, keys]) => <section key={title} className="space-y-2"><SectionTitle title={title} /><div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">{keys.filter((k) => d.counts[k] !== undefined && (k !== 'stage_operational' || d.counts[k])).map((k) => <Kpi key={k} label={d.definitions[k].label} value={d.counts[k]} hint={d.definitions[k].kind === 'now' && title !== 'Pipeline now' ? 'As of now' : undefined} tone={title === 'Needs attention' && d.counts[k] && k !== 'follow_ups_pending' ? 'warning' : undefined} onClick={() => open(k)} />)}</div></section>)}
          <Card title="Employees" description={`Daily, weekly and monthly targets on ${fmtDate(range.to > today() ? today() : range.to)}; other columns for the selected period.`}><SimpleTable empty="No sales or research activity." cols={['Employee', 'Day', 'Week', 'Month', 'Wins (month)', 'Research', 'Contacts', 'Calls', 'Follow-ups', 'Overdue', 'Meetings', 'Won', 'Lost', 'Conversion']} rows={d.employees.map((e: any) => {
            const cell = (i: number) => e.targets.length ? e.targets.map((t: any) => <span key={t.type} className="block whitespace-nowrap" title={SALES_TARGET_TYPES[t.type as SalesTargetType]}>{t.periods[i].actual} / {t.periods[i].target} <span className="text-xs text-subtle">{pctText(t.periods[i].pct)}</span></span>) : '—';
            const win = e.targets.find((t: any) => t.wins)?.wins, go = (m: string, v: number) => (v ? <button type="button" className="text-primary hover:underline" aria-label={`${v} ${d.definitions[m].label}, ${e.name}`} onClick={() => open(m, { userId: e.userId, title: `${d.definitions[m].label}: ${e.name}` })}>{v}</button> : 0);
            return [<Link key="n" to={`/sales/performance/me?user=${e.userId}&type=${e.types[0] ?? 'acquisition'}`} className="font-medium hover:underline">{e.name}</Link>, cell(0), cell(1), cell(2), win ? `${win.actual} / ${win.target}` : '—', go('research_valid', e.research), go('contacts', e.contacts), go('calls', e.calls), go('follow_up_activities', e.followUps), go('follow_ups_all_overdue', e.followUpsOverdue), go('meetings', e.meetings), go('won', e.won), go('lost', e.lost), pctText(e.conversion)];
          })} /></Card>
          <div className="grid gap-4 xl:grid-cols-2">
            <Card title={`Forecast for ${d.forecast.month}`} description={`At the pace of ${d.forecast.passedDays} of ${d.forecast.workingDays} working days. An estimate, not a result.`}><SimpleTable cols={['', 'So far', 'Expected by month end']} rows={([['Research leads', d.forecast.research], ['New contacts', d.forecast.contacts], ['Won leads', d.forecast.won]] as const).map(([n, x]) => [n, x.actual, x.forecast ?? 'Too early'])} /></Card>
            <Card title="Conversion" description="Won in the period ÷ new contacts in the period."><p className="text-2xl font-semibold tabular">{pctText(d.conversion.rate)}</p><p className="mt-1 text-sm text-subtle">{d.conversion.fromThisPeriod} won from contacts of this period, {d.conversion.fromEarlier} from earlier contacts{d.conversion.withoutRecordedContact ? `, ${d.conversion.withoutRecordedContact} without a recorded contact` : ''}. Of this period’s contacts, {pctText(d.conversion.cohortRate)} are won so far.</p></Card>
            <Conversion title="By campaign" rows={d.campaigns} /><Conversion title="By industry" rows={d.industries} onIndustry={(industry) => open('contacts', { industry, title: `New contacts: ${industry}` })} />
            <Card title="Lost reasons"><SimpleTable cols={['Reason', 'Leads']} rows={d.lostReasons.map((x: any) => [x.name, x.count])} /></Card>
            <Finance title="Sales values" f={d.finance} />{d.companyFinance && <Finance title="Company values (all customers)" f={d.companyFinance} />}
          </div>
        </div>}</TabPanel>
        <TabPanel value="missed"><Missed range={range} userId={f.userId} onDay={(x) => setDrill({ metric: x.type === 'research' ? 'research_valid' : 'contacts', userId: x.userId, from: x.date, to: x.date, title: `${x.employee}, ${fmtDate(x.date)}` })} /></TabPanel>
      </TabsBar>
      <DrillDown drill={shown} onClose={close} />
    </div>
  );
}
const MONEY: [string, string, string][] = [['potential', 'Potential value', 'Budgets of open leads'], ['quoted', 'Quoted', 'Sent or accepted quotations'], ['confirmed', 'Confirmed sales', 'Value of won deals'], ['invoiced', 'Invoiced', 'Issued invoices, not yet revenue'], ['paymentPending', 'Payment pending', 'Slips waiting for finance'], ['verified', 'Payments verified', 'Receipts recorded by finance'], ['refunded', 'Refunded', ''], ['outstanding', 'Outstanding', 'Invoiced and not paid'], ['recognised', 'Recognised revenue', 'Verified payments less refunds']];
const Finance = ({ title, f }: { title: string; f: any }) => <Card title={title} description="Each value is separate; they are never added together."><SimpleTable cols={['Value', 'LKR']} rows={MONEY.filter(([k]) => f[k] !== undefined).map(([k, label, note]) => [<span key={k}>{label}{note && <span className="block text-xs text-subtle">{note}</span>}</span>, money(f[k])])} /></Card>;
function Missed({ range, userId, onDay }: { range: Range; userId: string; onDay: (x: any) => void }) {
  const q = useQuery({ queryKey: ['sales-performance', 'missed', range, userId], queryFn: () => get<{ data: any[] }>('/sales/performance/missed', { ...range, userId }) });
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-48" />;
  return <Card title={`Missed daily targets (${q.data.data.length})`} description="Working days whose working hours are over. Leave, holidays and days off are not counted."><SimpleTable empty="No daily target was missed in this period." cols={['Date', 'Employee', 'Target', 'Planned', 'Actual', 'Short by', 'Reached']} rows={q.data.data.map((x) => [fmtDate(x.date), `${x.employee}${x.employeeNo ? ` (${x.employeeNo})` : ''}`, SALES_TARGET_TYPES[x.type as SalesTargetType], x.target, x.actual ? <button key="a" type="button" className="text-primary hover:underline" onClick={() => onDay(x)}>{x.actual}</button> : 0, x.shortfall, pctText(x.pct)])} /></Card>;
}

/* ------------------------------------------------------------------ follow-ups */

const NO_FOLLOW = { status: 'overdue', type: '', userId: '', campaignId: '', from: '', to: '' };
export function FollowUpsPage() {
  const people = usePeople();
  const [f, setF] = usePersistentState('follow-ups', NO_FOLLOW);
  const [page, setPage] = useState(1);
  const set = (p: Partial<typeof NO_FOLLOW>) => { setPage(1); setF((x) => ({ ...x, ...p })); };
  const q = useQuery({ queryKey: ['follow-ups', f, page], queryFn: () => get<{ data: any[]; total: number; pages: number; campaigns: { id: number; name: string }[] }>('/sales/follow-ups', { ...f, page }), placeholderData: keepPreviousData });
  const d = q.data;
  const changed = (Object.keys(NO_FOLLOW) as (keyof typeof NO_FOLLOW)[]).some((k) => f[k] !== NO_FOLLOW[k]);
  return (
    <div className="space-y-4">
      <PageHeader title="Follow-ups" description="Scheduled follow-ups with their status. Record the call on the lead to complete one." />
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2">
        <Select className="w-auto" aria-label="Status" value={f.status} onChange={(e) => set({ status: e.target.value })}>{[['overdue', 'Overdue'], ['pending', 'Pending'], ['completed', 'Completed'], ['rescheduled', 'Rescheduled'], ['cancelled', 'Cancelled'], ['closed', 'Closed with the lead'], ['', 'All']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
        <Select className="w-auto" aria-label="Follow-up type" value={f.type} onChange={(e) => set({ type: e.target.value })}><option value="">All types</option><option value="first">Follow-up 01</option><option value="second">Follow-up 02</option><option value="other">Other</option></Select>
        {(people.data?.data.length ?? 0) > 1 && <div className="w-52" role="group" aria-label="Employee"><SearchableSelect value={f.userId} onChange={(userId) => set({ userId })} placeholder="All employees" options={people.data!.data.map((p) => ({ value: String(p.id), label: p.name }))} /></div>}
        <div className="w-52" role="group" aria-label="Campaign"><SearchableSelect value={f.campaignId} onChange={(campaignId) => set({ campaignId })} placeholder="All campaigns" options={(d?.campaigns ?? []).map((c) => ({ value: String(c.id), label: c.name }))} /></div>
        <span className="flex items-center gap-1 text-xs text-subtle">Due<Input type="date" className="w-auto" aria-label="Due from" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} />–<Input type="date" className="w-auto" aria-label="Due to" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} /></span>
        {changed && <Button size="sm" variant="ghost" onClick={() => set(NO_FOLLOW)}>Reset filters</Button>}
      </div>
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !d ? <Skeleton className="h-64" /> : !d.data.length ? <EmptyState icon={<CalendarClock className="h-8 w-8" />} title={f.status === 'overdue' ? 'No overdue follow-ups' : 'No follow-ups match'} /> : <Card title={`${d.total} follow-up${d.total === 1 ? '' : 's'}`}>
        <SimpleTable cols={['Lead', 'Due', 'Status', 'Stage', 'Salesperson', 'Campaign', 'Reminders sent']} rows={d.data.map((r) => [<span key="l"><Link to={`/sales/leads/${r.leadId}`} className="font-medium text-primary hover:underline">{r.lead}</Link><span className="block text-xs text-subtle">{r.ref}{r.phone ? ` · ${r.phone}` : ''}</span></span>, fmtDate(r.dueAt), <Badge key="s" tone={r.status === 'overdue' ? 'danger' : r.status === 'completed' ? 'success' : 'neutral'}>{r.status}</Badge>, r.stage, r.user ?? '—', r.campaign ?? '—', r.notices.length ? <span key="n" className="text-xs">{r.notices.slice(0, 3).map((n: any) => `${n.how} ${fmtDateTime(n.at)}`).join(', ')}</span> : '—'])} />
        <Pagination page={page} pages={d.pages} onPage={setPage} /></Card>}
    </div>
  );
}
