/** Shared pieces of the sales performance screens: messages, meters, tables and the salesperson picker. */
import { ReactNode, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, Info, TimerOff } from 'lucide-react';
import { ApiError, get, post } from '@/lib/api';
import { Badge, Button, Field, Input, Modal, SearchableSelect, Textarea } from '@/components/ui';
import { addDays, cn, today } from '@/lib/utils';

/** Every missing requirement of a refused action, not only the first. */
export function issuesOf(e: unknown): string[] {
  const list = e instanceof ApiError ? (e.details as { issues?: { message: string }[] } | undefined)?.issues : undefined;
  return list?.length ? list.map((i) => i.message) : [(e as Error).message];
}
export function IssueList({ issues, title = 'Before you continue' }: { issues: string[]; title?: string }) {
  if (!issues.length) return null;
  return (
    <div role="alert" className="rounded-md border border-danger/30 bg-danger/5 p-3 text-sm">
      <p className="flex items-center gap-1.5 font-medium text-danger"><AlertTriangle className="h-4 w-4" aria-hidden />{title}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-6">{issues.map((m) => <li key={m}>{m}</li>)}</ul>
    </div>
  );
}

export const pctText = (v: number | null | undefined) => (v == null ? '—' : `${v}%`);
/** Progress toward a target. The numbers are always written out; the bar is only support. */
export function Meter({ label, actual, target, pct, remaining, over, hint, onClick }: { label: string; actual: number; target: number; pct: number | null; remaining: number; over?: number; hint?: ReactNode; onClick?: () => void }) {
  const done = target > 0 && actual >= target;
  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <div className="flex items-baseline justify-between gap-2"><p className="text-sm font-medium">{label}</p><span className="text-xs text-subtle">{target ? pctText(pct) : 'No target'}</span></div>
      <p className="mt-1 text-2xl font-semibold tabular">{onClick ? <button type="button" onClick={onClick} className="hover:underline" aria-label={`Show records: ${label}`}>{actual}</button> : actual}<span className="text-sm font-normal text-subtle"> of {target}</span></p>
      <div className="mt-2 h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round(pct ?? 0))}><div className="h-2 rounded-full bg-primary" style={{ width: `${Math.min(100, pct ?? 0)}%` }} /></div>
      <p className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-subtle">{done ? <span className="inline-flex items-center gap-1 text-success"><CheckCircle2 className="h-3.5 w-3.5" aria-hidden />Target reached{over ? ` · ${over} over` : ''}</span> : target ? <span>{remaining} remaining</span> : null}{hint && <span>{hint}</span>}</p>
    </div>
  );
}

export interface WarningRow { key: string; severity: 'info' | 'warning' | 'danger'; message: string; link?: string }
export function Warnings({ rows }: { rows: WarningRow[] }) {
  if (!rows.length) return <p className="flex items-center gap-1.5 rounded-lg border border-success/30 bg-success/5 p-3 text-sm"><CheckCircle2 className="h-4 w-4 text-success" aria-hidden />Nothing needs attention.</p>;
  return <ul className="space-y-1.5">{rows.map((w) => {
    const Icon = w.severity === 'info' ? Info : AlertTriangle;
    return <li key={w.key + w.message} className={cn('flex items-start gap-2 rounded-lg border p-2.5 text-sm', w.severity === 'danger' ? 'border-danger/30 bg-danger/5' : w.severity === 'warning' ? 'border-warning/30 bg-warning/5' : 'border-border bg-surface')}>
      <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', w.severity === 'danger' ? 'text-danger' : w.severity === 'warning' ? 'text-warning' : 'text-primary')} aria-hidden /><span className="min-w-0 flex-1">{w.message}</span>{w.link && <Link to={w.link} className="shrink-0 text-xs text-primary hover:underline">Open</Link>}</li>;
  })}</ul>;
}

export function SimpleTable({ cols, rows, empty = 'Nothing in this period.' }: { cols: string[]; rows: ReactNode[][]; empty?: string }) {
  if (!rows.length) return <p className="text-sm text-subtle">{empty}</p>;
  return (
    <div className="overflow-x-auto"><table className="w-full text-sm">
      <thead className="text-xs text-subtle"><tr>{cols.map((c) => <th key={c} scope="col" className="whitespace-nowrap px-2 py-1.5 text-left font-medium">{c}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-border">{r.map((c, j) => <td key={j} className={cn('px-2 py-1.5', j > 0 && 'tabular')}>{c}</td>)}</tr>)}</tbody>
    </table></div>
  );
}

/** Time left in the current stage. */
export function StageClockBadge({ clock }: { clock?: { state: string; daysInStage: number; overdueDays: number; limitDays?: number | null } | null }) {
  if (!clock || clock.state === 'none' || clock.state === 'ok') return null;
  const over = clock.state === 'exceeded';
  return <span title={over ? 'This lead has exceeded its permitted stage duration.' : 'The permitted stage duration ends within a day.'} className={cn('inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-xs font-medium', over ? 'bg-danger/10 text-danger' : 'bg-warning/10 text-warning')}><TimerOff className="h-3 w-3" aria-hidden />{over ? `Stage overdue${clock.overdueDays ? ` ${clock.overdueDays}d` : ''}` : 'Stage ends soon'}</span>;
}

export interface Range { from: string; to: string }
const monday = (d: string) => { const x = new Date(`${d}T00:00:00Z`).getUTCDay(); return addDays(d, x === 0 ? -6 : 1 - x); };
const monthEnd = (d: string) => addDays(`${addDays(`${d.slice(0, 7)}-28`, 4).slice(0, 7)}-01`, -1);
export const ranges = (t = today()): [string, Range][] => [['Today', { from: t, to: t }], ['This week', { from: monday(t), to: addDays(monday(t), 6) }], ['This month', { from: `${t.slice(0, 7)}-01`, to: monthEnd(t) }], ['Last month', (() => { const e = addDays(`${t.slice(0, 7)}-01`, -1); return { from: `${e.slice(0, 7)}-01`, to: e }; })()]];
export function RangePicker({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {ranges().map(([label, r]) => <Button key={label} size="sm" variant={r.from === value.from && r.to === value.to ? 'primary' : 'outline'} aria-pressed={r.from === value.from && r.to === value.to} onClick={() => onChange(r)}>{label}</Button>)}
      <span className="flex items-center gap-1 text-xs text-subtle"><Input type="date" className="w-auto" aria-label="From date" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ from: e.target.value, to: e.target.value > value.to ? e.target.value : value.to })} />–<Input type="date" className="w-auto" aria-label="To date" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ from: e.target.value < value.from ? e.target.value : value.from, to: e.target.value })} /></span>
    </div>
  );
}

export function SalespersonSelect({ value, onChange, id }: { value: string; onChange: (v: string) => void; id?: string }) {
  const q = useQuery({ queryKey: ['salespeople'], queryFn: () => get<{ data: { id: number; name: string }[] }>('/sales/salespeople') });
  return <SearchableSelect id={id} value={value} onChange={onChange} loading={q.isLoading} placeholder="Choose a salesperson" searchPlaceholder="Search employee…" options={(q.data?.data ?? []).map((u) => ({ value: String(u.id), label: u.name }))} />;
}

export interface Selected { researchId?: number; leadId: number | null; ownerId: number | null; name: string }
/** Assign new research leads and reassign existing ones in one step. Reassigned leads keep their stage and history. */
export function AssignDialog({ rows, open, onOpenChange, onDone }: { rows: Selected[]; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [owner, setOwner] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  const fresh = rows.filter((r) => !r.ownerId && r.researchId), moving = rows.filter((r) => r.ownerId && r.leadId);
  async function save() {
    setBusy(true); setIssues([]);
    const problems: string[] = [];
    let assigned = 0, moved = 0;
    try {
      if (fresh.length) { const r = (await post<{ data: { assigned: number; failed: { message: string }[] } }>('/research/assign', { ids: fresh.map((x) => x.researchId), ownerId: Number(owner), reason: reason.trim() || undefined })).data; assigned = r.assigned; problems.push(...r.failed.map((f) => f.message)); }
      if (moving.length) { const r = (await post<{ data: { reassigned: number; failed: { message: string }[] } }>('/sales/leads/bulk-reassign', { leads: moving.map((x) => ({ id: x.leadId, ownerId: x.ownerId })), ownerId: Number(owner), reason: reason.trim() })).data; moved = r.reassigned; problems.push(...r.failed.map((f) => f.message)); }
    } catch (e) { problems.push(...issuesOf(e)); }
    setBusy(false);
    if (assigned || moved) toast.success([assigned && `${assigned} assigned`, moved && `${moved} reassigned`].filter(Boolean).join(', '));
    if (assigned || moved || !problems.length) onDone();
    if (problems.length) setIssues([...new Set(problems)].slice(0, 12)); else { setReason(''); setOwner(''); onOpenChange(false); }
  }
  return (
    <Modal open={open} onOpenChange={(o) => { if (!o) setIssues([]); onOpenChange(o); }} title={moving.length && !fresh.length ? 'Reassign leads' : 'Assign leads'}
      description={[fresh.length && `${fresh.length} new lead${fresh.length === 1 ? '' : 's'} will appear in the salesperson’s pipeline under New.`, moving.length && `${moving.length} lead${moving.length === 1 ? '' : 's'} will change salesperson and keep stage, history and follow-ups.`].filter(Boolean).join(' ')}
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} disabled={!owner || (moving.length > 0 && reason.trim().length < 3)} onClick={save}>{moving.length && !fresh.length ? 'Reassign' : 'Assign'}</Button></>}>
      <div className="space-y-3">
        {rows.length <= 6 && <p className="flex flex-wrap gap-1">{rows.map((r) => <Badge key={`${r.researchId}-${r.leadId}`}>{r.name}</Badge>)}</p>}
        <Field label="Salesperson" required htmlFor="assign-owner"><SalespersonSelect id="assign-owner" value={owner} onChange={setOwner} /></Field>
        <Field label={moving.length ? 'Reason' : 'Note (optional)'} required={moving.length > 0} htmlFor="assign-reason"><Textarea id="assign-reason" className="min-h-[60px]" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <IssueList issues={issues} title="Some leads were not changed" />
      </div>
    </Modal>
  );
}
