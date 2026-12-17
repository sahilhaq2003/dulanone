/**
 * Target management building blocks: status colours, progress bars, the
 * create / edit modals (with monthly → weekly → daily planning) and the target
 * detail panel (breakdown, history, manual achievements).
 */
import { ReactNode, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, CheckCircle2, Info, Pause, Pencil, Play, Plus, RotateCcw, Split, Trash2, X } from 'lucide-react';
import { get, post, put, del } from '@/lib/api';
import { Badge, Button, Card, Confirm, EmptyState, ErrorState, Field, Input, Modal, Select, Sheet, Skeleton, Textarea } from '@/components/ui';
import { cn, fmtDate, num, today } from '@/lib/utils';

/* ------------------------------------------------------------------ types */

export type Status = 'completed' | 'on_track' | 'at_risk' | 'behind' | 'not_started';
export interface Evaluated {
  id: number; name: string; description: string | null; kpiId: number; kpi: string; kpiKey: string; categoryId: number; category: string; categoryColor: string | null;
  unit: string; source: string; direction: 'higher' | 'lower'; calcMethod: 'auto' | 'manual'; assigneeType: string; userId: number | null; teamId: number | null; departmentId: number | null; campaignId: number | null;
  assignee: string; periodType: string; recurring: boolean; priority: string; lifecycle: string; parentId: number | null; familyId: number; isOverride: boolean;
  start: string; end: string; target: number; achieved: number; pending: number; records: number;
  status: Status; pct: number; remaining: number; expected: number; expectedPct: number; totalDays: number; elapsedDays: number; remainingDays: number; requiredPerDay: number | null; ended: boolean;
}
export interface Kpi { id: number; key: string; categoryId: number; name: string; description: string | null; unit: string; source: string; aggregation: string; direction: string; active: boolean; isSystem: boolean; position: number }
export interface Category { id: number; key: string | null; name: string; description: string | null; color: string | null; active: boolean; isSystem: boolean; position: number; kpis: Kpi[] }
export interface Meta {
  me: { id: number; departmentId: number | null };
  permissions: { manage: boolean; manageScope: string | null; approve: boolean; configure: boolean; export: boolean };
  settings: { workdays: number[]; dayStartHour: number; dayEndHour: number; onTrackPct: number; atRiskPct: number };
  categories: Category[]; sources: { key: string; label: string; description: string; unit: string; aggregation: string }[];
  teams: { id: number; name: string; description: string | null; leaderId: number | null; departmentId: number | null; active: boolean; memberIds: number[] }[];
  departments: { id: number; name: string }[]; users: { id: number; name: string; departmentId: number | null; designation: string | null }[]; campaigns: { id: number; name: string; status: string }[];
  statusLabels: Record<Status, string>; priorities: string[]; lifecycle: string[];
}

export const useMeta = () => useQuery({ queryKey: ['targets', 'meta'], queryFn: () => get<{ data: Meta }>('/targets/meta').then((r) => r.data), staleTime: 60_000 });

/* ------------------------------------------------------------------ status & formatting */

export const STATUS: Record<Status, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral'; bar: string; dot: string }> = {
  completed: { label: 'Completed', tone: 'success', bar: 'bg-success', dot: 'bg-success' },
  on_track: { label: 'On track', tone: 'success', bar: 'bg-success', dot: 'bg-success' },
  at_risk: { label: 'At risk', tone: 'warning', bar: 'bg-warning', dot: 'bg-warning' },
  behind: { label: 'Behind schedule', tone: 'danger', bar: 'bg-danger', dot: 'bg-danger' },
  not_started: { label: 'Not started', tone: 'neutral', bar: 'bg-subtle/50', dot: 'bg-subtle/60' },
};
export const statusLabel = (e: Pick<Evaluated, 'status' | 'ended'>) => (e.status === 'behind' && e.ended ? 'Missed' : STATUS[e.status].label);
export const StatusBadge = ({ e }: { e: Pick<Evaluated, 'status' | 'ended'> }) => <Badge tone={STATUS[e.status].tone}>{statusLabel(e)}</Badge>;
export const fmtValue = (v: number | null | undefined, unit: string) => (v == null ? '—' : unit === 'count' ? num(v, 1) : unit === 'LKR' ? `LKR ${num(v, 2)}` : `${num(v, 2)} ${unit}`);
export const periodLabel: Record<string, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', custom: 'Custom range' };
export const priorityTone = (p: string) => (p === 'Critical' ? 'danger' : p === 'High' ? 'warning' : p === 'Low' ? 'neutral' : 'primary') as 'danger' | 'warning' | 'neutral' | 'primary';

/** Progress bar with a marker where progress should be by now (expected pace). */
export function ProgressBar({ e, className }: { e: Pick<Evaluated, 'pct' | 'status' | 'expectedPct' | 'direction' | 'ended' | 'name'>; className?: string }) {
  const fill = Math.max(0, Math.min(100, e.pct));
  const showPace = e.direction === 'higher' && !e.ended && e.status !== 'completed' && e.expectedPct > 0 && e.expectedPct < 100;
  return (
    <div className={cn('relative h-2.5 w-full overflow-visible rounded-full bg-muted', className)} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fill)} aria-label={`${e.name}: ${e.pct}% achieved`}>
      <div className={cn('h-full rounded-full transition-[width] duration-500', STATUS[e.status].bar)} style={{ width: `${fill}%` }} />
      {showPace && <span className="absolute -top-0.5 h-3.5 w-0.5 rounded bg-fg/60" style={{ left: `calc(${e.expectedPct}% - 1px)` }} title={`Expected by now: ${e.expectedPct}%`} aria-hidden />}
    </div>
  );
}

/** Compact KPI card with progress (used in all dashboards). */
export function TargetCard({ e, onOpen }: { e: Evaluated; onOpen: (id: number) => void }) {
  return (
    <button onClick={() => onOpen(e.id)} className={cn('group flex w-full flex-col gap-2 rounded-lg border border-border bg-surface p-3.5 text-left transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md', e.status === 'behind' && 'border-l-4 border-l-danger', e.status === 'at_risk' && 'border-l-4 border-l-warning')}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wide text-subtle"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: e.categoryColor ?? 'rgb(var(--primary))' }} aria-hidden />{e.category}</p>
          <p className="truncate font-medium">{e.name}</p>
          <p className="truncate text-xs text-subtle">{e.assignee}{e.recurring ? ` · repeats ${e.periodType}` : ''}</p>
        </div>
        <StatusBadge e={e} />
      </div>
      <div className="flex items-baseline justify-between gap-2">
        <p className="text-lg font-semibold tabular">{fmtValue(e.achieved, e.unit)} <span className="text-sm font-normal text-subtle">/ {fmtValue(e.target, e.unit)}</span></p>
        <p className="text-sm font-semibold tabular">{num(e.pct, 1)}%</p>
      </div>
      <ProgressBar e={e} />
      <div className="grid grid-cols-3 gap-2 text-[11px] text-subtle">
        <span>Remaining<br /><b className="text-fg tabular">{e.direction === 'lower' ? '—' : fmtValue(e.remaining, e.unit)}</b></span>
        <span>Needed / day<br /><b className="text-fg tabular">{e.requiredPerDay == null ? '—' : fmtValue(e.requiredPerDay, e.unit)}</b></span>
        <span>Deadline<br /><b className="text-fg">{fmtDate(e.end)}</b></span>
      </div>
      {e.pending > 0 && <p className="text-[11px] text-warning">{fmtValue(e.pending, e.unit)} awaiting verification</p>}
    </button>
  );
}

/* ------------------------------------------------------------------ create target */

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export { WEEKDAYS };

export function PeoplePicker({ users, value, onChange }: { users: Meta['users']; value: number[]; onChange: (v: number[]) => void }) {
  const [q, setQ] = useState('');
  const shown = users.filter((u) => u.name.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="rounded-md border border-border">
      <div className="flex items-center gap-2 border-b border-border p-2"><Input placeholder="Search employees…" value={q} onChange={(e) => setQ(e.target.value)} className="h-8" />{value.length > 0 && <Badge tone="primary">{value.length} selected</Badge>}</div>
      <ul className="max-h-44 overflow-y-auto p-1">
        {shown.length ? shown.map((u) => (
          <li key={u.id}><label className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted">
            <input type="checkbox" checked={value.includes(u.id)} onChange={(e) => onChange(e.target.checked ? [...value, u.id] : value.filter((x) => x !== u.id))} />
            <span className="flex-1 truncate">{u.name}</span>{u.designation && <span className="truncate text-xs text-subtle">{u.designation}</span>}
          </label></li>
        )) : <li className="px-2 py-3 text-sm text-subtle">No employees in your scope match.</li>}
      </ul>
    </div>
  );
}

export function TargetFormModal({ open, onOpenChange, meta, preset }: { open: boolean; onOpenChange: (o: boolean) => void; meta: Meta; preset?: { userId?: number } }) {
  const qc = useQueryClient();
  const firstCat = meta.categories.find((c) => c.active && c.kpis.some((k) => k.active));
  const blank = () => ({
    categoryId: String(firstCat?.id ?? ''), kpiId: String(firstCat?.kpis.find((k) => k.active)?.id ?? ''), name: '', description: '', assigneeType: 'user', userIds: preset?.userId ? [preset.userId] : ([] as number[]),
    teamId: '', departmentId: '', campaignId: '', targetValue: '', periodType: 'monthly', recurring: false, startDate: `${today().slice(0, 7)}-01`, endDate: '', priority: 'Medium', weekly: false, daily: false,
  });
  const [f, setF] = useState(blank);
  useEffect(() => { if (open) setF(blank()); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<ReturnType<typeof blank>>) => setF((x) => ({ ...x, ...p }));
  const cat = meta.categories.find((c) => String(c.id) === f.categoryId);
  const kpi = cat?.kpis.find((k) => String(k.id) === f.kpiId);
  const canSplit = !f.recurring && f.periodType !== 'daily' && kpi?.direction !== 'lower';
  const splitting = canSplit && (f.weekly || f.daily);
  const value = Number(f.targetValue);
  const preview = useQuery({
    queryKey: ['targets', 'plan', value, f.periodType, f.startDate, f.endDate, kpi?.unit],
    queryFn: () => post<{ data: { startDate: string; endDate: string; workingDays: number; weekly: { start: string; end: string; workingDays: number; value: number }[]; daily: unknown[] } }>('/targets/plan-preview', { targetValue: value, periodType: f.periodType, startDate: f.startDate, endDate: f.endDate || null, currency: kpi?.unit !== 'count' }).then((r) => r.data),
    enabled: open && splitting && value > 0 && !!f.startDate && (f.periodType !== 'custom' || !!f.endDate),
  });
  const save = useMutation({
    mutationFn: () => post('/targets', {
      name: f.name || undefined, description: f.description || null, kpiId: Number(f.kpiId), assigneeType: f.assigneeType, userIds: f.userIds, teamId: f.teamId ? Number(f.teamId) : null, departmentId: f.departmentId ? Number(f.departmentId) : null,
      campaignId: f.campaignId ? Number(f.campaignId) : null, targetValue: value, periodType: f.periodType, recurring: f.recurring, startDate: f.startDate, endDate: f.endDate || null, priority: f.priority,
      distribute: { weekly: splitting && f.weekly, daily: splitting && f.daily },
    }),
    onSuccess: () => { toast.success(f.assigneeType === 'user' && f.userIds.length > 1 ? `${f.userIds.length} targets created` : 'Target created'); qc.invalidateQueries({ queryKey: ['targets'] }); onOpenChange(false); },
    onError: (e: Error) => toast.error(e.message),
  });
  const valid = !!kpi && value >= 0 && f.targetValue !== '' && !!f.startDate && (f.assigneeType !== 'user' || f.userIds.length > 0) && (f.assigneeType !== 'team' || !!f.teamId) && (f.assigneeType !== 'department' || !!f.departmentId) && (f.periodType !== 'custom' || !!f.endDate);
  const all = meta.permissions.manageScope === 'all';
  return (
    <Modal open={open} onOpenChange={onOpenChange} wide title="New target" description="Achievements of automatic KPIs update from CRM records; manual KPIs are recorded by the team and verified by a manager."
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={save.isPending} disabled={!valid} onClick={() => save.mutate()}>Create target</Button></>}>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Category" required><Select value={f.categoryId} onChange={(e) => { const c = meta.categories.find((x) => String(x.id) === e.target.value); set({ categoryId: e.target.value, kpiId: String(c?.kpis.find((k) => k.active)?.id ?? '') }); }}>
          {meta.categories.filter((c) => c.active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select></Field>
        <Field label="KPI" required help={kpi ? (kpi.source === 'manual' ? 'Recorded manually, verified by a manager.' : 'Measured automatically from CRM records.') : undefined}><Select value={f.kpiId} onChange={(e) => set({ kpiId: e.target.value })}>
          {cat?.kpis.filter((k) => k.active).map((k) => <option key={k.id} value={k.id}>{k.name}{k.source === 'manual' ? ' (manual)' : ''}</option>)}
        </Select></Field>
        <Field label="Target name" help="Leave blank to use the KPI name."><Input value={f.name} maxLength={190} onChange={(e) => set({ name: e.target.value })} placeholder={kpi?.name} /></Field>
        <Field label={kpi?.direction === 'lower' ? 'Maximum allowed' : 'Target quantity / value'} required help={kpi ? `Unit: ${kpi.unit}${kpi.direction === 'lower' ? ' · lower is better' : ''}` : undefined}><Input type="number" min={0} step={kpi?.unit === 'count' ? 1 : 0.01} value={f.targetValue} onChange={(e) => set({ targetValue: e.target.value })} /></Field>
        <Field label="Assign to" required><Select value={f.assigneeType} onChange={(e) => set({ assigneeType: e.target.value })}>
          <option value="user">Employee(s)</option><option value="team">Team</option>{(all || meta.permissions.manageScope === 'department') && <option value="department">Department</option>}{all && <option value="company">Whole company</option>}
        </Select></Field>
        <Field label="Campaign" help="Optional: count only this campaign’s records."><Select value={f.campaignId} onChange={(e) => set({ campaignId: e.target.value })}><option value="">All campaigns</option>{meta.campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        {f.assigneeType === 'user' && <div className="md:col-span-2"><Field label="Employees" required help="One target is created per employee."><PeoplePicker users={meta.users} value={f.userIds} onChange={(v) => set({ userIds: v })} /></Field></div>}
        {f.assigneeType === 'team' && <Field label="Team" required><Select value={f.teamId} onChange={(e) => set({ teamId: e.target.value })}><option value="">Choose…</option>{meta.teams.filter((t) => t.active).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>}
        {f.assigneeType === 'department' && <Field label="Department" required><Select value={f.departmentId} onChange={(e) => set({ departmentId: e.target.value })}><option value="">Choose…</option>{meta.departments.filter((d) => all || d.id === meta.me.departmentId).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>}
        <Field label="Period" required><Select value={f.periodType} onChange={(e) => set({ periodType: e.target.value, recurring: e.target.value === 'custom' ? false : f.recurring })}>
          <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="custom">Custom date range</option>
        </Select></Field>
        <Field label="Priority"><Select value={f.priority} onChange={(e) => set({ priority: e.target.value })}>{meta.priorities.map((p) => <option key={p}>{p}</option>)}</Select></Field>
        {f.periodType !== 'custom' && (
          <label className="flex items-start gap-2 rounded-md border border-border p-3 text-sm md:col-span-2">
            <input type="checkbox" className="mt-0.5" checked={f.recurring} onChange={(e) => set({ recurring: e.target.checked })} />
            <span><b>Recurring</b> — repeats every {f.periodType === 'daily' ? 'day' : f.periodType === 'weekly' ? 'week' : 'month'} from the start date{f.recurring ? ' until the end date (leave empty to repeat indefinitely)' : ''}. Each period is measured on its own.</span>
          </label>
        )}
        <Field label={f.recurring ? 'Starts on' : 'Start date'} required help={!f.recurring && f.periodType !== 'custom' ? `Covers the ${f.periodType === 'daily' ? 'day' : f.periodType === 'weekly' ? 'week (Mon–Sun)' : 'month'} containing this date.` : undefined}><Input type="date" value={f.startDate} onChange={(e) => set({ startDate: e.target.value })} /></Field>
        <Field label={f.recurring ? 'Repeat until (optional)' : f.periodType === 'custom' ? 'Deadline' : 'Deadline (optional)'} required={f.periodType === 'custom'}><Input type="date" value={f.endDate} min={f.startDate} onChange={(e) => set({ endDate: e.target.value })} /></Field>
        <div className="md:col-span-2"><Field label="Description"><Textarea value={f.description} maxLength={4000} onChange={(e) => set({ description: e.target.value })} placeholder="What counts, how to achieve it, anything the team should know." className="min-h-[64px]" /></Field></div>
        {canSplit && (
          <div className="rounded-md border border-border bg-muted/30 p-3 md:col-span-2">
            <p className="flex items-center gap-1.5 text-sm font-medium"><Split className="h-4 w-4" />Break down by working days</p>
            <p className="mb-2 text-xs text-subtle">Creates linked {f.periodType === 'weekly' ? 'daily' : 'weekly and/or daily'} targets. Each measures only its own dates, so nothing is counted twice. You can override any of them later.</p>
            <div className="flex flex-wrap gap-4 text-sm">
              {f.periodType !== 'weekly' && <label className="flex items-center gap-2"><input type="checkbox" checked={f.weekly} onChange={(e) => set({ weekly: e.target.checked })} />Weekly targets</label>}
              <label className="flex items-center gap-2"><input type="checkbox" checked={f.daily} onChange={(e) => set({ daily: e.target.checked })} />Daily targets</label>
            </div>
            {splitting && (preview.isFetching ? <Skeleton className="mt-2 h-10" /> : preview.data ? (
              <div className="mt-2 text-xs">
                <p><b>{preview.data.workingDays}</b> working days ({fmtDate(preview.data.startDate)} – {fmtDate(preview.data.endDate)}){f.daily && preview.data.workingDays ? <> · about <b>{fmtValue(value / preview.data.workingDays, kpi?.unit ?? 'count')}</b> per day</> : null}</p>
                {f.weekly && <div className="mt-1 flex flex-wrap gap-1.5">{preview.data.weekly.map((w) => <span key={w.start} className="rounded bg-surface px-2 py-1 tabular ring-1 ring-border">{fmtDate(w.start)}: <b>{fmtValue(w.value, kpi?.unit ?? 'count')}</b> <span className="text-subtle">({w.workingDays}d)</span></span>)}</div>}
              </div>
            ) : preview.error ? <p className="mt-2 text-xs text-danger">{(preview.error as Error).message}</p> : null)}
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ edit target */

function EditTargetModal({ open, onOpenChange, t, meta }: { open: boolean; onOpenChange: (o: boolean) => void; t: Evaluated; meta: Meta }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ name: t.name, description: t.description ?? '', targetValue: String(t.target), priority: t.priority, campaignId: t.campaignId ? String(t.campaignId) : '', endDate: t.parentId ? '' : t.end });
  useEffect(() => { if (open) setF({ name: t.name, description: t.description ?? '', targetValue: String(t.target), priority: t.priority, campaignId: t.campaignId ? String(t.campaignId) : '', endDate: t.parentId ? '' : t.end }); }, [open, t]);
  const save = useMutation({
    mutationFn: () => put(`/targets/${t.id}`, { name: f.name, description: f.description || null, targetValue: Number(f.targetValue), priority: f.priority, campaignId: f.campaignId ? Number(f.campaignId) : null, ...(!t.parentId && !t.recurring && f.endDate !== t.end ? { endDate: f.endDate } : {}) }),
    onSuccess: () => { toast.success('Target updated'); qc.invalidateQueries({ queryKey: ['targets'] }); onOpenChange(false); },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Edit target" description={t.parentId ? 'Changing this value marks it as a manual override; the other periods are re-balanced so the parent total stays the same.' : 'Changing the value re-spreads it over any weekly/daily breakdown (manual overrides are kept).'}
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={save.isPending} disabled={f.name.trim().length < 2 || f.targetValue === ''} onClick={() => save.mutate()}>Save</Button></>}>
      <div className="grid gap-3">
        <Field label="Name" required><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Target" required><Input type="number" min={0} value={f.targetValue} onChange={(e) => setF({ ...f, targetValue: e.target.value })} /></Field>
          <Field label="Priority"><Select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{meta.priorities.map((p) => <option key={p}>{p}</option>)}</Select></Field>
          <Field label="Campaign"><Select value={f.campaignId} onChange={(e) => setF({ ...f, campaignId: e.target.value })}><option value="">All campaigns</option>{meta.campaigns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          {!t.parentId && !t.recurring && <Field label="Deadline"><Input type="date" value={f.endDate} min={t.start} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field>}
        </div>
        <Field label="Description"><Textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ detail */

interface Detail {
  target: Evaluated; instances: Evaluated[]; children: Evaluated[]; parent: { id: number; name: string; periodType: string } | null; familyId: number; childrenTotal: number | null;
  members: { id: number; name: string }[] | null; permissions: { manage: boolean; record: boolean; approve: boolean };
  kpi: { id: number; name: string; source: string; sourceDescription: string; aggregation: string; direction: string; unit: string };
}
interface Entry { id: number; userId: number; user: string | null; entryDate: string; value: number; reference: string | null; note: string | null; evidenceUrl: string | null; status: string; recordedBy: string | null; reviewedBy: string | null; reviewNote: string | null; canReview: boolean; target: { name: string } }

const Stat = ({ label, value, tone }: { label: string; value: ReactNode; tone?: string }) => <div className="rounded-md border border-border p-2.5"><p className="text-[11px] text-subtle">{label}</p><p className={cn('font-semibold tabular', tone)}>{value}</p></div>;

export function TargetDetailSheet({ id, onClose, meta, onOpen }: { id: number | null; onClose: () => void; meta: Meta; onOpen: (id: number) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['targets', 'detail', id], queryFn: () => get<{ data: Detail }>(`/targets/${id}`).then((r) => r.data), enabled: !!id });
  const entries = useQuery({ queryKey: ['targets', 'entries', 'family', id], queryFn: () => get<{ data: Entry[] }>('/targets/entries', { targetId: id, status: 'all' }).then((r) => r.data), enabled: !!id && q.data?.kpi.source === 'manual' });
  const [edit, setEdit] = useState(false);
  const [confirm, setConfirm] = useState<null | 'delete' | 'archive'>(null);
  const [split, setSplit] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['targets'] });
  const act = useMutation({
    mutationFn: (body: Record<string, unknown>) => put(`/targets/${id}`, body),
    onSuccess: () => { toast.success('Saved'); refresh(); }, onError: (e: Error) => toast.error(e.message),
  });
  const d = q.data;
  const t = d?.target;
  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()} title={t?.name ?? 'Target'} width="max-w-2xl">
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !d || !t ? <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-40" /></div> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge e={t} /><Badge tone={priorityTone(t.priority)}>{t.priority} priority</Badge><Badge>{periodLabel[t.periodType]}{t.recurring ? ' · recurring' : ''}</Badge>
            {t.lifecycle !== 'Active' && <Badge tone="warning">{t.lifecycle}</Badge>}{t.isOverride && <Badge tone="accent">Manual override</Badge>}
          </div>
          <div className="text-sm text-subtle">
            <p><b className="text-fg">{t.kpi}</b> · {t.category} · {t.assignee}</p>
            <p>{fmtDate(t.start)} – {fmtDate(t.end)} · {t.totalDays} working days{d.parent ? <> · part of <button className="text-primary hover:underline" onClick={() => onOpen(d.parent!.id)}>{d.parent.name}</button></> : null}</p>
            {t.description && <p className="mt-1 whitespace-pre-line text-fg">{t.description}</p>}
          </div>
          <Card>
            <div className="flex items-baseline justify-between"><p className="text-2xl font-semibold tabular">{fmtValue(t.achieved, t.unit)} <span className="text-base font-normal text-subtle">of {fmtValue(t.target, t.unit)}</span></p><p className="text-xl font-semibold tabular">{num(t.pct, 1)}%</p></div>
            <ProgressBar e={t} className="mt-3" />
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Stat label="Remaining" value={t.direction === 'lower' ? '—' : fmtValue(t.remaining, t.unit)} />
              <Stat label="Expected by now" value={t.direction === 'lower' ? `≤ ${fmtValue(t.target, t.unit)}` : fmtValue(t.expected, t.unit)} />
              <Stat label="Needed per working day" value={t.requiredPerDay == null ? '—' : fmtValue(t.requiredPerDay, t.unit)} tone={t.status === 'behind' ? 'text-danger' : undefined} />
              <Stat label="Working days left" value={`${t.remainingDays} of ${t.totalDays}`} />
            </div>
            <p className="mt-3 flex gap-1.5 text-xs text-subtle"><Info className="h-3.5 w-3.5 shrink-0" />{d.kpi.sourceDescription} Status compares progress with the share of working time elapsed ({t.expectedPct}%), not completion alone.</p>
            {t.pending > 0 && <p className="mt-1 text-xs text-warning">{fmtValue(t.pending, t.unit)} recorded and awaiting verification (not counted yet).</p>}
          </Card>

          {d.permissions.manage && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => setEdit(true)}><Pencil className="h-4 w-4" />Edit</Button>
              {!t.parentId && !t.recurring && t.periodType !== 'daily' && t.direction === 'higher' && <Button size="sm" variant="outline" onClick={() => setSplit(true)}><Split className="h-4 w-4" />{d.children.length ? 'Rebuild breakdown' : 'Break down'}</Button>}
              {t.isOverride && <Button size="sm" variant="outline" onClick={() => act.mutate({ clearOverride: true })}><RotateCcw className="h-4 w-4" />Use calculated value</Button>}
              {!t.parentId && (t.lifecycle === 'Active' ? <Button size="sm" variant="outline" onClick={() => act.mutate({ status: 'Paused' })}><Pause className="h-4 w-4" />Pause</Button> : <Button size="sm" variant="outline" onClick={() => act.mutate({ status: 'Active' })}><Play className="h-4 w-4" />Reactivate</Button>)}
              {!t.parentId && t.lifecycle !== 'Archived' && <Button size="sm" variant="outline" onClick={() => setConfirm('archive')}><Archive className="h-4 w-4" />Archive</Button>}
              <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirm('delete')}><Trash2 className="h-4 w-4" />Delete</Button>
            </div>
          )}

          {d.children.length > 0 && (
            <Card title={`Breakdown (${d.children.length})`} description={d.childrenTotal !== null && Math.abs(d.childrenTotal - t.target) > 0.001 ? `Children add up to ${fmtValue(d.childrenTotal, t.unit)}, not ${fmtValue(t.target, t.unit)} — every period is overridden.` : 'Linked targets: each counts only its own dates.'}>
              <ul className="divide-y divide-border">{d.children.map((c) => (
                <li key={c.id}><button onClick={() => onOpen(c.id)} className="flex w-full items-center gap-3 py-2 text-left text-sm hover:bg-muted/30">
                  <span className={cn('h-2 w-2 shrink-0 rounded-full', STATUS[c.status].dot)} aria-hidden />
                  <span className="w-28 shrink-0">{c.periodType === 'weekly' ? `Week ${fmtDate(c.start)}` : fmtDate(c.start)}</span>
                  <ProgressBar e={c} className="flex-1" />
                  <span className="w-28 shrink-0 text-right tabular">{fmtValue(c.achieved, c.unit)} / {fmtValue(c.target, c.unit)}{c.isOverride ? ' *' : ''}</span>
                </button></li>
              ))}</ul>
              {d.children.some((c) => c.isOverride) && <p className="mt-1 text-[11px] text-subtle">* manual override</p>}
            </Card>
          )}

          {d.instances.length > 1 && (
            <Card title="Previous periods">
              <ul className="divide-y divide-border">{d.instances.map((i) => (
                <li key={i.start} className="flex items-center gap-3 py-2 text-sm"><span className="w-40 shrink-0">{fmtDate(i.start)} – {fmtDate(i.end)}</span><ProgressBar e={i} className="flex-1" /><span className="w-24 text-right tabular">{fmtValue(i.achieved, i.unit)} / {fmtValue(i.target, i.unit)}</span><StatusBadge e={i} /></li>
              ))}</ul>
            </Card>
          )}

          {d.kpi.source === 'manual' && <ManualEntries d={d} entries={entries.data} loading={entries.isLoading} meta={meta} />}

          <EditTargetModal open={edit} onOpenChange={setEdit} t={t} meta={meta} />
          <SplitModal open={split} onOpenChange={setSplit} t={t} hasChildren={d.children.length > 0} />
          <Confirm open={confirm === 'archive'} onOpenChange={(o) => !o && setConfirm(null)} title="Archive target?" body="Archived targets disappear from dashboards but keep their history and verified achievements." confirmLabel="Archive"
            onConfirm={async () => { await put(`/targets/${t.id}`, { status: 'Archived' }); toast.success('Archived'); refresh(); onClose(); }} />
          <Confirm open={confirm === 'delete'} onOpenChange={(o) => !o && setConfirm(null)} danger title="Delete target?" confirmLabel="Delete"
            body={t.parentId ? 'This period is removed and its value is re-spread over the remaining periods.' : 'The target and its breakdown are deleted. If verified achievements exist, it is archived instead so history is kept.'}
            onConfirm={async () => { const r = await del<{ archived?: boolean }>(`/targets/${t.id}`); toast.success(r?.archived ? 'Archived (it has verified achievements)' : 'Deleted'); refresh(); onClose(); }} />
        </div>
      )}
    </Sheet>
  );
}

function SplitModal({ open, onOpenChange, t, hasChildren }: { open: boolean; onOpenChange: (o: boolean) => void; t: Evaluated; hasChildren: boolean }) {
  const qc = useQueryClient();
  const [lv, setLv] = useState({ weekly: t.periodType !== 'weekly', daily: false });
  const run = useMutation({ mutationFn: () => post<{ data: { workingDays: number } }>(`/targets/${t.id}/distribute`, lv), onSuccess: (r) => { toast.success(`Spread over ${r.data.workingDays} working days`); qc.invalidateQueries({ queryKey: ['targets'] }); onOpenChange(false); }, onError: (e: Error) => toast.error(e.message) });
  return (
    <Modal open={open} onOpenChange={onOpenChange} title="Break down by working days" description={hasChildren ? 'The current breakdown (including overrides) is replaced. Recorded achievements are kept.' : 'Linked targets are created; each measures only its own dates.'}
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={run.isPending} disabled={!lv.weekly && !lv.daily} onClick={() => run.mutate()}>{hasChildren ? 'Rebuild' : 'Create'}</Button></>}>
      <div className="space-y-2 text-sm">
        {t.periodType !== 'weekly' && <label className="flex items-center gap-2"><input type="checkbox" checked={lv.weekly} onChange={(e) => setLv({ ...lv, weekly: e.target.checked })} />Weekly targets</label>}
        <label className="flex items-center gap-2"><input type="checkbox" checked={lv.daily} onChange={(e) => setLv({ ...lv, daily: e.target.checked })} />Daily targets</label>
        <p className="text-xs text-subtle">{fmtValue(t.target, t.unit)} over {t.totalDays} working days ≈ {fmtValue(t.totalDays ? t.target / t.totalDays : 0, t.unit)} per day.</p>
      </div>
    </Modal>
  );
}

function ManualEntries({ d, entries, loading, meta }: { d: Detail; entries?: Entry[]; loading: boolean; meta: Meta }) {
  const qc = useQueryClient();
  const t = d.target;
  const [f, setF] = useState({ value: '', entryDate: today() < t.end ? today() : t.end, reference: '', note: '', evidenceUrl: '', userId: '' });
  const others = useMemo(() => (d.permissions.manage ? d.members?.filter((m) => m.id !== meta.me.id) ?? [] : []), [d, meta.me.id]);
  const add = useMutation({
    mutationFn: () => post<{ data: { status: string } }>(`/targets/${t.id}/entries`, { value: Number(f.value), entryDate: f.entryDate, reference: f.reference || undefined, note: f.note || undefined, evidenceUrl: f.evidenceUrl || undefined, userId: f.userId ? Number(f.userId) : undefined }),
    onSuccess: (r) => { toast.success(r.data.status === 'Approved' ? 'Recorded and verified' : 'Recorded — waiting for manager verification'); setF({ ...f, value: '', reference: '', note: '', evidenceUrl: '' }); qc.invalidateQueries({ queryKey: ['targets'] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const withdraw = useMutation({ mutationFn: (id: number) => del(`/targets/entries/${id}`), onSuccess: () => { toast.success('Removed'); qc.invalidateQueries({ queryKey: ['targets'] }); }, onError: (e: Error) => toast.error(e.message) });
  return (
    <Card title="Recorded achievements" description={d.kpi.aggregation === 'latest' ? 'The latest verified value in the period counts.' : 'Verified entries are added up. A reference (e.g. invoice or client) can be used only once, so nothing is counted twice.'}>
      {d.permissions.record && (
        <div className="mb-4 grid gap-2 rounded-md bg-muted/30 p-3 sm:grid-cols-2">
          <Field label="Value" required><Input type="number" min={0} step="any" value={f.value} onChange={(e) => setF({ ...f, value: e.target.value })} /></Field>
          <Field label="Date" required><Input type="date" value={f.entryDate} max={today()} min={t.start} onChange={(e) => setF({ ...f, entryDate: e.target.value })} /></Field>
          <Field label="Reference (optional, must be unique)"><Input value={f.reference} maxLength={120} onChange={(e) => setF({ ...f, reference: e.target.value })} placeholder="e.g. client or document no." /></Field>
          <Field label="Evidence link (optional)"><Input value={f.evidenceUrl} onChange={(e) => setF({ ...f, evidenceUrl: e.target.value })} placeholder="https://…" /></Field>
          {others.length > 0 && <Field label="On behalf of"><Select value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}><option value="">Myself</option>{others.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>}
          <div className="sm:col-span-2"><Field label="Note"><Input value={f.note} maxLength={2000} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field></div>
          <div className="sm:col-span-2"><Button size="sm" loading={add.isPending} disabled={f.value === '' || !f.entryDate} onClick={() => add.mutate()}><Plus className="h-4 w-4" />Record achievement</Button></div>
        </div>
      )}
      {loading ? <Skeleton className="h-16" /> : !entries?.length ? <p className="text-sm text-subtle">Nothing recorded yet.</p> : (
        <ul className="divide-y divide-border">{entries.map((e) => (
          <li key={e.id} className="flex items-start justify-between gap-3 py-2 text-sm">
            <div className="min-w-0">
              <p><b className="tabular">{fmtValue(e.value, t.unit)}</b> · {fmtDate(e.entryDate)} · {e.user}{e.reference ? <span className="text-subtle"> · ref {e.reference}</span> : null}</p>
              {e.note && <p className="text-xs text-subtle">{e.note}</p>}
              {e.evidenceUrl && <a className="text-xs text-primary hover:underline" href={e.evidenceUrl} target="_blank" rel="noreferrer noopener">Evidence</a>}
              {e.reviewNote && <p className="text-xs text-subtle">Review: {e.reviewNote}{e.reviewedBy ? ` (${e.reviewedBy})` : ''}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-1"><Badge tone={e.status === 'Approved' ? 'success' : e.status === 'Rejected' ? 'danger' : 'warning'}>{e.status === 'Approved' ? 'Verified' : e.status}</Badge>
              {e.status === 'Pending' && <Button size="icon" variant="ghost" aria-label="Withdraw entry" onClick={() => withdraw.mutate(e.id)}><X className="h-4 w-4" /></Button>}</div>
          </li>
        ))}</ul>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ approvals list */

export function ApprovalsPanel() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('Pending');
  const q = useQuery({ queryKey: ['targets', 'entries', status], queryFn: () => get<{ data: Entry[] }>('/targets/entries', { status }).then((r) => r.data) });
  const [reject, setReject] = useState<Entry | null>(null);
  const review = useMutation({
    mutationFn: ({ id, decision, note }: { id: number; decision: 'approve' | 'reject'; note?: string }) => post(`/targets/entries/${id}/review`, { decision, note }),
    onSuccess: (_r, v) => { toast.success(v.decision === 'approve' ? 'Verified' : 'Rejected'); qc.invalidateQueries({ queryKey: ['targets'] }); }, onError: (e: Error) => toast.error(e.message),
  });
  return (
    <Card title="Manual achievements" description="Verify achievements recorded for manual KPIs. Only verified entries count toward targets. You cannot verify your own." actions={<Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status filter" className="w-36"><option>Pending</option><option>Approved</option><option>Rejected</option><option value="all">All</option></Select>}>
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="h-32" /> : !q.data?.length ? <EmptyState icon={<CheckCircle2 className="h-8 w-8" />} title={status === 'Pending' ? 'Nothing waiting for verification' : 'No entries'} /> : (
        <div className="overflow-x-auto"><table className="w-full text-sm">
          <thead className="text-xs text-subtle"><tr>{['Employee', 'Target', 'Date', 'Value', 'Details', 'Status', ''].map((h) => <th key={h} className="px-2 py-1.5 text-left font-medium">{h}</th>)}</tr></thead>
          <tbody>{q.data.map((e) => (
            <tr key={e.id} className="border-t border-border align-top">
              <td className="px-2 py-2">{e.user}{e.recordedBy && e.recordedBy !== e.user ? <span className="block text-xs text-subtle">by {e.recordedBy}</span> : null}</td>
              <td className="px-2 py-2">{e.target.name}</td><td className="px-2 py-2">{fmtDate(e.entryDate)}</td><td className="px-2 py-2 tabular">{num(e.value, 2)}</td>
              <td className="max-w-xs px-2 py-2 text-xs">{e.reference && <p>Ref: {e.reference}</p>}{e.note && <p className="text-subtle">{e.note}</p>}{e.evidenceUrl && <a className="text-primary hover:underline" href={e.evidenceUrl} target="_blank" rel="noreferrer noopener">Evidence</a>}</td>
              <td className="px-2 py-2"><Badge tone={e.status === 'Approved' ? 'success' : e.status === 'Rejected' ? 'danger' : 'warning'}>{e.status === 'Approved' ? 'Verified' : e.status}</Badge>{e.reviewNote && <p className="text-xs text-subtle">{e.reviewNote}</p>}</td>
              <td className="whitespace-nowrap px-2 py-2 text-right">{e.canReview && <><Button size="sm" onClick={() => review.mutate({ id: e.id, decision: 'approve' })}>Verify</Button> <Button size="sm" variant="outline" onClick={() => setReject(e)}>Reject</Button></>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      <Confirm open={!!reject} onOpenChange={(o) => !o && setReject(null)} danger requireReason title="Reject achievement?" body={`${reject?.user ?? ''} — ${reject?.target.name ?? ''}: ${reject?.value ?? ''}. The employee is told why.`} confirmLabel="Reject"
        onConfirm={async (note) => { await review.mutateAsync({ id: reject!.id, decision: 'reject', note }); }} />
    </Card>
  );
}

