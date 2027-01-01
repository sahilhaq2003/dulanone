/** Super administrator: all leads a salesperson is assigned to or added to the system, with a report download. */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Download, Users2 } from 'lucide-react';
import { toast } from 'sonner';
import { download, get } from '@/lib/api';
import { Badge, Button, Card, EmptyState, ErrorState, Input, PageHeader, Pagination, SearchableSelect, Select, Skeleton } from '@/components/ui';
import { fmtDate } from '@/lib/utils';
import { usePersistentState } from '@/lib/usePersistentState';
import { SimpleTable } from '@/modules/sales/parts';

const NONE = { userId: '', by: 'any', stageId: '', campaign: '', from: '', to: '', archived: false };
const RELATIONS = { any: 'Assigned to or created by', assigned: 'Assigned to', created: 'Created by' } as const;
type Relation = keyof typeof RELATIONS;
interface Row { kind: 'lead' | 'research'; id: number; ref: string; name: string; contactPerson: string; phone: string; campaign: string; stage: string; priority: string; owner: string; createdBy: string; added: string; assigned: string; calls: number; lastCall: string; lastOutcome: string; nextFollowUp: string; archived: string }
interface People { data: { id: number; name: string; active: boolean; leads: Record<Relation, number> }[]; stages: { id: string; name: string }[]; campaigns: { id: number; name: string }[] }
const FORMATS = [['xlsx', 'Excel'], ['csv', 'CSV'], ['pdf', 'PDF']] as const;

export function SalespersonLeadsPage() {
  const [f, setF] = usePersistentState('salesperson-leads', NONE);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState('');
  const set = (p: Partial<typeof NONE>) => { setPage(1); setF((x) => ({ ...x, ...p })); };
  const people = useQuery({ queryKey: ['salesperson-leads', 'people'], queryFn: () => get<People>('/sales/salesperson-leads/people') });
  const q = useQuery({ queryKey: ['salesperson-leads', f, page], queryFn: () => get<{ data: Row[]; total: number; pages: number; stages: { id: string; count: number }[] }>('/sales/salesperson-leads', { ...f, page }), enabled: !!f.userId, placeholderData: keepPreviousData });
  // Filters saved before this choice existed have no value for it.
  const by: Relation = f.by && f.by in RELATIONS ? (f.by as Relation) : 'any';
  const d = f.userId ? q.data : undefined, all = d?.stages.reduce((a, s) => a + s.count, 0) ?? 0;
  const person = people.data?.data.find((p) => String(p.id) === f.userId);
  const changed = !!(by !== 'any' || f.stageId || f.campaign || f.from || f.to || f.archived);
  async function save(format: string) {
    setBusy(format);
    try { await download('/sales/salesperson-leads', { ...f, format }); } catch (e) { toast.error((e as Error).message); } finally { setBusy(''); }
  }
  const chip = (id: string, label: string, count: number) => <Button key={id} size="sm" variant={f.stageId === id ? 'primary' : 'outline'} aria-pressed={f.stageId === id} onClick={() => set({ stageId: id })}>{label} ({count})</Button>;
  return (
    <div className="space-y-4">
      <PageHeader title="Salesperson leads" description="Choose a salesperson to see every lead assigned to them or added by them, including research that is not assigned yet, and download the list."
        actions={<div className="flex flex-wrap gap-2">{FORMATS.map(([k, l]) => <Button key={k} variant="outline" disabled={!d?.total || !!busy} loading={busy === k} onClick={() => save(k)}><Download className="h-4 w-4" />{l}</Button>)}</div>} />
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2">
        <Select className="w-auto" aria-label="Relation to the lead" value={by} onChange={(e) => set({ by: e.target.value, stageId: '' })}>{Object.entries(RELATIONS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
        <div className="w-64" role="group" aria-label="Salesperson"><SearchableSelect value={f.userId} onChange={(userId) => set({ userId, stageId: '' })} loading={people.isLoading} placeholder="Choose a salesperson" searchPlaceholder="Search employee…" options={(people.data?.data ?? []).map((p) => ({ value: String(p.id), label: `${p.name} (${p.leads[by]})${p.active ? '' : ' · inactive'}` }))} /></div>
        <div className="w-56" role="group" aria-label="Campaign"><SearchableSelect value={f.campaign ?? ''} onChange={(campaign) => set({ campaign, stageId: '' })} loading={people.isLoading} placeholder="All campaigns" searchPlaceholder="Search campaign…" options={[{ value: 'none', label: 'No campaign' }, ...(people.data?.campaigns ?? []).map((c) => ({ value: String(c.id), label: c.name }))]} /></div>
        <span className="flex items-center gap-1 text-xs text-subtle">Added<Input type="date" className="w-auto" aria-label="Added from" value={f.from} max={f.to || undefined} onChange={(e) => set({ from: e.target.value })} />–<Input type="date" className="w-auto" aria-label="Added to" value={f.to} min={f.from || undefined} onChange={(e) => set({ to: e.target.value })} /></span>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.archived} onChange={(e) => set({ archived: e.target.checked })} />Include archived</label>
        {changed && <Button size="sm" variant="ghost" onClick={() => set({ ...NONE, userId: f.userId })}>Reset filters</Button>}
      </div>
      {people.isError ? <ErrorState error={people.error} retry={() => people.refetch()} /> : !f.userId ? <EmptyState icon={<Users2 className="h-8 w-8" />} title={people.data && !people.data.data.length ? 'There are no leads yet' : 'Choose a salesperson'} /> : q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : !d ? <Skeleton className="h-64" /> : <>
        <div className="flex flex-wrap gap-2">{chip('', 'All stages', all)}{people.data?.stages.map((s) => ({ ...s, count: d.stages.find((x) => x.id === s.id)?.count ?? 0 })).filter((s) => s.count || f.stageId === s.id).map((s) => chip(s.id, s.name, s.count))}</div>
        <Card title={`${person?.name ?? 'Salesperson'}: ${d.total} ${d.total === 1 ? 'lead' : 'leads'}`} description="The download contains every lead that matches the filters, not only this page.">
          <SimpleTable empty="No leads match the filters." cols={['Lead', 'Contact', 'Campaign', 'Stage', 'Assigned to', 'Created by', 'Assigned', 'Calls', 'Last call', 'Next follow-up']} rows={d.data.map((r) => [
            <span key="l"><Link to={r.kind === 'research' ? `/research/${r.id}` : `/sales/leads/${r.id}`} className="font-medium text-primary hover:underline">{r.name}</Link><span className="block text-xs text-subtle">{r.ref}{r.archived ? ' · archived' : ''}</span></span>,
            <span key="c">{r.contactPerson || '—'}<span className="block text-xs text-subtle">{r.phone}</span></span>, r.campaign || '—', <Badge key="s">{r.stage}</Badge>, r.owner || '—', r.createdBy || '—', r.assigned ? fmtDate(r.assigned) : '—', r.calls,
            r.lastCall ? <span key="o">{fmtDate(r.lastCall)}<span className="block text-xs text-subtle">{r.lastOutcome}</span></span> : '—', r.nextFollowUp ? fmtDate(r.nextFollowUp) : '—',
          ])} />
          <Pagination page={page} pages={d.pages} onPage={setPage} />
        </Card></>}
    </div>
  );
}
