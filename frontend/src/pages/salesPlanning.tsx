/** Targets and rules, weekly and monthly plans, and the monthly research recap. */
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Save } from 'lucide-react';
import { SALES_TARGET_TYPES, SalesTargetType } from '@dulan/domain';
import { get, post, put } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, ErrorState, Field, Input, Modal, PageHeader, SearchableSelect, Select, Skeleton, Textarea } from '@/components/ui';
import { addDays, fmtDate, money, today } from '@/lib/utils';
import { IssueList, issuesOf, pctText, SimpleTable } from '@/modules/sales/parts';
import { usePeople } from './salesPerformance';

const numOrNull = (v: string) => (v.trim() === '' ? null : Number(v));
const str = (v: unknown) => (v == null ? '' : String(v));

/* ------------------------------------------------------------------ targets */

export function SalesTargetsPage() {
  const { can } = useAuth();
  return (
    <div className="space-y-4">
      <PageHeader title="Sales targets and rules" description="Targets apply from their effective date. Earlier periods keep the target that was valid then." />
      {can('sales.targets.manage') && <Targets />}
      {can('sales.settings.manage') && <Rules />}
      {!can('sales.targets.manage') && !can('sales.settings.manage') && <p className="text-sm text-subtle">Your role does not include sales targets.</p>}
    </div>
  );
}
interface TargetData { data: any[]; people: { id: number; name: string; employeeNo: string | null }[]; roles: { key: string; name: string }[]; departments: { id: number; name: string }[]; presets: Record<SalesTargetType, Record<string, number | null>> }
function Targets() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['sales-targets'], queryFn: () => get<TargetData>('/sales/targets') });
  const [edit, setEdit] = useState<any>(null);
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64" />;
  return (
    <Card title="Employee targets" description="An employee target overrides a role target, and a role target overrides a department target." actions={<Button size="sm" onClick={() => setEdit({})}><Plus className="h-4 w-4" />Set target</Button>}>
      <SimpleTable empty="No targets yet. Set the first one to start measuring." cols={['Applies to', 'Type', 'From', 'Day', 'Week', 'Month', 'Working days', 'Wins / month', 'Follow-ups', 'Status', 'Set by', '']} rows={q.data.data.map((r) => [r.appliesTo, SALES_TARGET_TYPES[r.type as SalesTargetType], fmtDate(r.effectiveFrom), r.daily, r.weekly ?? 'By working days', r.monthly ?? 'By working days', r.workingDays ?? 'Calendar', r.monthlyWins ?? '—', r.type === 'acquisition' ? `${r.followUpPct}%` : '—', <Badge key="s" tone={r.inForce && r.active ? 'success' : 'neutral'}>{!r.active ? 'Ended' : r.effectiveFrom > today() ? 'Planned' : r.inForce ? 'In force' : 'Earlier'}</Badge>, <span key="b" className="text-xs">{r.createdBy ?? '—'}{r.reason ? <span className="block text-subtle">{r.reason}</span> : null}</span>, <Button key="e" size="sm" variant="ghost" onClick={() => setEdit(r)}>Change</Button>])} />
      {edit && <TargetForm start={edit} d={q.data} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); q.refetch(); qc.invalidateQueries({ queryKey: ['sales-performance'] }); }} />}
    </Card>
  );
}
function TargetForm({ start, d, onClose, onSaved }: { start: any; d: TargetData; onClose: () => void; onSaved: () => void }) {
  const change = !!start.id;
  const preset = (type: SalesTargetType) => Object.fromEntries(Object.entries(d.presets[type]).map(([k, v]) => [k, str(v)])) as Record<string, string>;
  const values = change ? Object.fromEntries(['daily', 'weekly', 'monthly', 'workingDays', 'monthlyWins', 'followUpPct'].map((k) => [k, str(start[k])])) : preset('acquisition');
  const [f, setF] = useState<Record<string, string>>({ type: start.type ?? 'acquisition', kind: start.roleKey ? 'role' : start.departmentId ? 'department' : 'user', who: str(start.userId ?? start.roleKey ?? start.departmentId), effectiveFrom: today(), active: 'yes', reason: '', ...values });
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  const set = (p: Record<string, string>) => setF((x) => ({ ...x, ...p }));
  const number = (k: string, label: string, help?: string, required?: boolean) => <Field label={label} help={help} required={required} htmlFor={`t-${k}`}><Input id={`t-${k}`} type="number" min={0} value={f[k]} onChange={(e) => set({ [k]: e.target.value })} /></Field>;
  const options = f.kind === 'user' ? d.people.map((p) => ({ value: String(p.id), label: `${p.name}${p.employeeNo ? ` (${p.employeeNo})` : ''}` })) : f.kind === 'role' ? d.roles.map((r) => ({ value: r.key, label: r.name })) : d.departments.map((x) => ({ value: String(x.id), label: x.name }));
  const acquisition = f.type === 'acquisition';
  async function save() {
    setBusy(true); setIssues([]);
    try {
      await post('/sales/targets', { type: f.type, userId: f.kind === 'user' ? Number(f.who) || null : null, roleKey: f.kind === 'role' ? f.who || null : null, departmentId: f.kind === 'department' ? Number(f.who) || null : null, effectiveFrom: f.effectiveFrom, active: f.active === 'yes', daily: Number(f.daily) || 0, weekly: numOrNull(f.weekly!), monthly: numOrNull(f.monthly!), workingDays: numOrNull(f.workingDays!), monthlyWins: acquisition ? numOrNull(f.monthlyWins!) : null, followUpPct: acquisition ? Number(f.followUpPct) || 0 : 0, reason: f.reason!.trim() || null });
      toast.success('Target saved'); onSaved();
    } catch (e) { setIssues(issuesOf(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} wide title={change ? 'Change target' : 'Set target'} description="Saved as a new record from the effective date; the earlier target stays in the history." footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={busy} disabled={!f.who} onClick={save}>Save target</Button></>}>
      <div className="grid gap-3 sm:grid-cols-3">
        {issues.length > 0 && <div className="sm:col-span-3"><IssueList issues={issues} title="The target was not saved" /></div>}
        <Field label="Target type" required htmlFor="t-type"><Select id="t-type" disabled={change} value={f.type} onChange={(e) => set({ type: e.target.value, ...preset(e.target.value as SalesTargetType) })}>{Object.entries(SALES_TARGET_TYPES).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label="Applies to" required htmlFor="t-kind"><Select id="t-kind" disabled={change} value={f.kind} onChange={(e) => set({ kind: e.target.value, who: '' })}><option value="user">One employee</option>{d.roles.length > 0 && <option value="role">A role</option>}{d.departments.length > 0 && <option value="department">A department</option>}</Select></Field>
        <Field label={f.kind === 'user' ? 'Employee' : f.kind === 'role' ? 'Role' : 'Department'} required htmlFor="t-who"><SearchableSelect id="t-who" disabled={change} value={f.who!} onChange={(who) => set({ who })} options={options} /></Field>
        <Field label="Effective from" required htmlFor="t-from"><Input id="t-from" type="date" value={f.effectiveFrom} onChange={(e) => set({ effectiveFrom: e.target.value })} /></Field>
        <Field label="Status" htmlFor="t-active"><Select id="t-active" value={f.active} onChange={(e) => set({ active: e.target.value })}><option value="yes">Active</option><option value="no">End the target</option></Select></Field>
        {number('daily', 'Daily target', undefined, true)}{number('weekly', 'Weekly target', 'Empty: daily × working days of the week.')}{number('monthly', 'Monthly target', 'Empty: daily × working days.')}{number('workingDays', 'Working days per month', 'Empty: from the work calendar.')}
        {acquisition && number('monthlyWins', 'Winning target per month')}{acquisition && number('followUpPct', 'Follow-up completion %')}
        <div className="sm:col-span-3"><Field label="Reason" required={change} htmlFor="t-reason"><Textarea id="t-reason" className="min-h-[56px]" value={f.reason} onChange={(e) => set({ reason: e.target.value })} /></Field></div>
      </div>
    </Modal>
  );
}

const STAGES: [string, string][] = [['new', 'New'], ['contacted', 'Contacted'], ['follow_up_1', 'Follow-up 01'], ['follow_up_2', 'Follow-up 02']];
function Rules() {
  const q = useQuery({ queryKey: ['sales-settings'], queryFn: () => get<{ data: any; people: { id: number; name: string }[] }>('/sales/settings') });
  const [f, setF] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (q.data) { const { limits, dayMode, minCallSeconds, requiredAttempts, wonCriterion, lostRecipients } = q.data.data; setF({ limits, dayMode, minCallSeconds, requiredAttempts, wonCriterion, lostRecipients }); } }, [q.data]);
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!f) return <Skeleton className="h-64" />;
  const set = (p: object) => setF((x: any) => ({ ...x, ...p }));
  const name = (id: number) => q.data!.people.find((p) => p.id === id)?.name ?? `User ${id}`;
  return (
    <Card title="Sales rules" description="Changes are kept in the audit log." actions={<Button size="sm" loading={busy} onClick={async () => { setBusy(true); try { await put('/sales/settings', f); toast.success('Sales rules saved'); q.refetch(); } catch (e) { toast.error(issuesOf(e).join(' ')); } finally { setBusy(false); } }}><Save className="h-4 w-4" />Save rules</Button>}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {STAGES.map(([k, l]) => <Field key={k} label={`${l}: days allowed`} htmlFor={`s-${k}`}><Input id={`s-${k}`} type="number" min={1} value={f.limits[k]} onChange={(e) => set({ limits: { ...f.limits, [k]: Number(e.target.value) } })} /></Field>)}
        <Field label="Days are counted as" htmlFor="s-mode"><Select id="s-mode" value={f.dayMode} onChange={(e) => set({ dayMode: e.target.value })}><option value="calendar">Calendar days</option><option value="working">Working days</option></Select></Field>
        <Field label="Minimum call length (seconds)" help="0: no minimum" htmlFor="s-min"><Input id="s-min" type="number" min={0} value={f.minCallSeconds} onChange={(e) => set({ minCallSeconds: Number(e.target.value) })} /></Field>
        <Field label="Attempts before “unreachable”" htmlFor="s-att"><Input id="s-att" type="number" min={0} value={f.requiredAttempts} onChange={(e) => set({ requiredAttempts: Number(e.target.value) })} /></Field>
        <Field label="A lead counts as won when" htmlFor="s-won"><Select id="s-won" value={f.wonCriterion} onChange={(e) => set({ wonCriterion: e.target.value })}><option value="deal_confirmed">A manager converts the deal</option><option value="payment_verified">Finance has verified a payment</option></Select></Field>
      </div>
      <div className="mt-4 max-w-xl"><Field label="Lost lead emails go to" htmlFor="s-lost" help="Each person also gets an in-app notification."><SearchableSelect id="s-lost" value="" placeholder="Add a recipient" onChange={(v) => v && set({ lostRecipients: [...new Set([...f.lostRecipients, Number(v)])] })} options={q.data!.people.filter((p) => !f.lostRecipients.includes(p.id)).map((p) => ({ value: String(p.id), label: p.name }))} /></Field>
        <div className="mt-2 flex flex-wrap gap-1.5">{f.lostRecipients.length ? f.lostRecipients.map((id: number) => <button key={id} type="button" aria-label={`Remove ${name(id)}`} className="rounded-full border border-border px-2 py-0.5 text-xs hover:bg-muted" onClick={() => set({ lostRecipients: f.lostRecipients.filter((x: number) => x !== id) })}>{name(id)} ×</button>) : <span className="text-xs text-warning">No recipients yet: no Lost email is sent.</span>}</div></div>
    </Card>
  );
}

/* ------------------------------------------------------------------ plans */

export function SalesPlansPage() {
  const { me } = useAuth();
  const [sp, setSp] = useSearchParams();
  const people = usePeople();
  const id = Number(sp.get('user')) || me!.id, period = sp.get('period') === 'monthly' ? 'monthly' : 'weekly';
  const [date, setDate] = useState(today());
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: ['sales-performance', 'plan', id, period, date], queryFn: () => get<{ data: any }>('/sales/plans', { userId: id, period, date }) });
  const d = q.data?.data;
  const patch = (k: string, v: string) => { const n = new URLSearchParams(sp); n.set(k, v); setSp(n, { replace: true }); };
  const show = (v: number, unit: string) => (unit === 'money' ? money(v) : v);
  return (
    <div className="space-y-4">
      <PageHeader title="Sales plans" description="Planned and actual results. Unfinished work from earlier periods is listed separately and never added to the new target." actions={d?.canEdit && <Button onClick={() => setEditing(true)}>{d.plan ? 'Edit plan' : 'Create plan'}</Button>} />
      <div className="flex flex-wrap items-center gap-2">
        {(people.data?.data.length ?? 0) > 1 && <div className="w-56" role="group" aria-label="Employee"><SearchableSelect clearable={false} value={String(id)} onChange={(v) => v && patch('user', v)} options={people.data!.data.map((p) => ({ value: String(p.id), label: p.name }))} /></div>}
        {(['weekly', 'monthly'] as const).map((p) => <Button key={p} size="sm" variant={p === period ? 'primary' : 'outline'} aria-pressed={p === period} onClick={() => patch('period', p)}>{p === 'weekly' ? 'Week' : 'Month'}</Button>)}
        <Input type="date" className="w-auto" aria-label="Date in the period" value={date} onChange={(e) => e.target.value && setDate(e.target.value)} />
        {d && <><Button size="sm" variant="ghost" onClick={() => setDate(addDays(d.period.start, -1))}>Previous</Button><Button size="sm" variant="ghost" onClick={() => setDate(addDays(d.period.end, 1))}>Next</Button></>}
      </div>
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !d ? <Skeleton className="h-64" /> : <>
        <Card title={`${d.person.name}: ${fmtDate(d.period.start)} – ${fmtDate(d.period.end)}`} description={`${d.period.workingDays} working days planned${d.period.workingDays !== d.period.calendarWorkingDays ? ` (${d.period.calendarWorkingDays} in the work calendar)` : ''}`}>
          <SimpleTable empty="No target or plan for this period." cols={['', 'Planned', 'Actual', 'Remaining', 'Variance', 'Reached']} rows={d.lines.map((l: any) => [l.label, show(l.planned, l.unit), show(l.actual, l.unit), show(l.remaining, l.unit), <span key="v">{l.variance > 0 ? '+' : ''}{show(l.variance, l.unit)}</span>, pctText(l.pct)])} />
          {d.plan && <div className="mt-3 space-y-2 text-sm">{d.plan.industries.length > 0 && <p><b>Industries:</b> {d.plan.industries.join(', ')}</p>}{d.plan.campaignIds.length > 0 && <p><b>Campaigns:</b> {d.plan.campaignIds.map((c: number) => d.options.campaigns.find((x: any) => x.id === c)?.name ?? 'Restricted campaign').join(', ')}</p>}{d.plan.activities && <p className="whitespace-pre-wrap"><b>Planned activities:</b> {d.plan.activities}</p>}{d.plan.carryForward && <p className="whitespace-pre-wrap"><b>Carry-forward notes:</b> {d.plan.carryForward}</p>}</div>}
        </Card>
        <Card title="Carried forward" description="Open work from before this period, with its original dates.">
          {d.carry.gaps.length > 0 && <div className="mb-3"><SimpleTable cols={['Earlier target', 'Period', 'Planned', 'Actual', 'Short by']} rows={d.carry.gaps.map((g: any) => [SALES_TARGET_TYPES[g.type as SalesTargetType], `${fmtDate(g.start)} – ${fmtDate(g.end)}`, g.target, g.actual, g.remaining])} /></div>}
          {!d.carry.groups.length ? <p className="text-sm text-subtle">No open work from earlier periods.</p> : <div className="space-y-2">{d.carry.groups.map((g: any) => <details key={g.key} className="rounded-md border border-border p-2 text-sm"><summary className="cursor-pointer font-medium">{g.label} ({g.items.length})</summary><ul className="mt-2 divide-y divide-border">{g.items.slice(0, 100).map((i: any) => <li key={i.id} className="flex flex-wrap justify-between gap-2 py-1"><Link className="text-primary hover:underline" to={i.leadId ? `/sales/leads/${i.leadId}` : `/research/${i.researchId}`}>{i.title}</Link><span className="text-xs text-subtle">{[i.ref, i.detail, i.at && fmtDate(i.at)].filter(Boolean).join(' · ')}</span></li>)}</ul>{g.items.length > 100 && <p className="text-xs text-subtle">And {g.items.length - 100} more.</p>}</details>)}</div>}
        </Card>
        {editing && <PlanForm d={d} userId={id} period={period} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); q.refetch(); }} />}
      </>}
    </div>
  );
}
function PlanForm({ d, userId, period, onClose, onSaved }: { d: any; userId: number; period: string; onClose: () => void; onSaved: () => void }) {
  const NUM: [string, string][] = [['workingDays', 'Working days'], ['researchTarget', 'Research leads'], ['contactTarget', 'New contacts'], ['followUpTarget', 'Follow-ups'], ['meetingTarget', 'Meetings'], ['winTarget', 'Won leads']];
  const p = d.plan ?? {};
  const [f, setF] = useState<Record<string, string>>({ ...Object.fromEntries(NUM.map(([k]) => [k, str(p[k])])), revenueTarget: str(p.revenueTarget), activities: str(p.activities), carryForward: str(p.carryForward) });
  const [industries, setIndustries] = useState<string[]>(p.industries ?? []);
  const [campaignIds, setCampaigns] = useState<number[]>(p.campaignIds ?? []);
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  const set = (k: string) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const chips = <T,>(list: T[], remove: (v: T) => void, name: (v: T) => string) => <div className="mt-1 flex flex-wrap gap-1">{list.map((v) => <button key={String(v)} type="button" aria-label={`Remove ${name(v)}`} className="rounded-full border border-border px-2 py-0.5 text-xs" onClick={() => remove(v)}>{name(v)} ×</button>)}</div>;
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} wide title="Plan" description="Leave a target empty to use the employee’s standing target." footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={async () => {
      setBusy(true); setIssues([]);
      try { await put('/sales/plans', { userId, period, date: d.period.start, ...Object.fromEntries(NUM.map(([k]) => [k, numOrNull(f[k]!)])), revenueTarget: f.revenueTarget!.trim() || null, activities: f.activities || null, carryForward: f.carryForward || null, industries, campaignIds }); toast.success('Plan saved'); onSaved(); } catch (e) { setIssues(issuesOf(e)); } finally { setBusy(false); }
    }}>Save plan</Button></>}>
      <div className="grid gap-3 sm:grid-cols-3">
        {issues.length > 0 && <div className="sm:col-span-3"><IssueList issues={issues} title="The plan was not saved" /></div>}
        {NUM.map(([k, l]) => <Field key={k} label={l} htmlFor={`p-${k}`}><Input id={`p-${k}`} type="number" min={0} value={f[k]} onChange={set(k)} /></Field>)}
        <Field label="Verified revenue (LKR)" htmlFor="p-rev"><Input id="p-rev" inputMode="decimal" value={f.revenueTarget} onChange={set('revenueTarget')} /></Field>
        <Field label="Industries" htmlFor="p-ind"><SearchableSelect id="p-ind" value="" placeholder="Add industry" onChange={(v) => v && setIndustries([...new Set([...industries, v])])} options={d.options.industries.filter((x: string) => !industries.includes(x)).map((x: string) => ({ value: x, label: x }))} />{chips(industries, (v) => setIndustries(industries.filter((x) => x !== v)), (v) => v)}</Field>
        <Field label="Campaigns" htmlFor="p-camp"><SearchableSelect id="p-camp" value="" placeholder="Add campaign" onChange={(v) => v && setCampaigns([...new Set([...campaignIds, Number(v)])])} options={d.options.campaigns.filter((x: any) => !campaignIds.includes(x.id)).map((x: any) => ({ value: String(x.id), label: x.name }))} />{chips(campaignIds, (v) => setCampaigns(campaignIds.filter((x) => x !== v)), (v) => d.options.campaigns.find((x: any) => x.id === v)?.name ?? String(v))}</Field>
        <div className="sm:col-span-3"><Field label="Planned activities" htmlFor="p-act"><Textarea id="p-act" value={f.activities} onChange={set('activities')} /></Field></div>
        <div className="sm:col-span-3"><Field label="Carry-forward notes" htmlFor="p-carry"><Textarea id="p-carry" value={f.carryForward} onChange={set('carryForward')} /></Field></div>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ monthly research recap */

const RECAP: [string, string][] = [['areas', 'Areas and industries covered'], ['observations', 'Market observations'], ['challenges', 'Challenges'], ['outstanding', 'Outstanding work'], ['opportunities', 'Opportunities'], ['recommendations', 'Recommendations']];
export function ResearchRecapPage() {
  const { me } = useAuth();
  const [sp, setSp] = useSearchParams();
  const user = Number(sp.get('user')) || me!.id, asked = sp.get('month') ?? '', month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : today().slice(0, 7);
  return (
    <div className="space-y-4">
      <PageHeader title="Monthly research recap" description="The figures are automatic. Add only what the numbers cannot show." actions={<Input type="month" className="w-auto" aria-label="Month" value={month} onChange={(e) => e.target.value && setSp({ user: String(user), month: e.target.value }, { replace: true })} />} />
      <Recap key={`${user}-${month}`} user={user} month={month} />
    </div>
  );
}
function Recap({ user, month }: { user: number; month: string }) {
  const q = useQuery({ queryKey: ['sales-recap', user, month], queryFn: () => get<{ data: any }>(`/sales/recaps/${user}/${month}`) });
  const [f, setF] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const d = q.data?.data;
  useEffect(() => { if (d && !f) setF(Object.fromEntries(RECAP.map(([k]) => [k, d.recap?.[k] ?? '']))); }, [d]); // eslint-disable-line react-hooks/exhaustive-deps
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!d || !f) return <Skeleton className="h-64" />;
  const x = d.figures, m = x.periods.find((p: any) => p.period === 'monthly');
  return <>
    <Card title={x.person.name}><SimpleTable cols={['', 'Result']} rows={[['Valid research leads', `${m.actual} of ${m.target} (${pctText(m.pct)})`], ['Remaining', m.remaining], ['Assigned', x.counts.research_assigned ?? 0], ['Unassigned', x.counts.research_unassigned ?? 0], ['Duplicates prevented', x.counts.duplicates_prevented ?? 0], ['With source URL', pctText(x.completion.sourceUrl)], ['Mandatory information', pctText(x.completion.mandatory)], ['Top industries', x.industries.slice(0, 5).map((i: any) => `${i.name} (${i.count})`).join(', ') || '—'], ['Top locations', x.locations.slice(0, 5).map((i: any) => `${i.name} (${i.count})`).join(', ') || '—']]} /></Card>
    <Card title="Notes"><div className="grid gap-3 md:grid-cols-2">{RECAP.map(([k, l]) => <Field key={k} label={l} htmlFor={`rc-${k}`}><Textarea id={`rc-${k}`} disabled={!d.canEdit} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></Field>)}</div>
      {d.canEdit && <Button className="mt-3" loading={busy} onClick={async () => { setBusy(true); try { await put(`/sales/recaps/${month}`, Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v || null]))); toast.success('Recap saved'); q.refetch(); } catch (e) { toast.error(issuesOf(e).join(' ')); } finally { setBusy(false); } }}>Save recap</Button>}</Card>
  </>;
}
