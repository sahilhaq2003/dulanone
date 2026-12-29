/**
 * Campaigns — one module for every sales campaign. Campaign list → selected
 * campaign with contextual sections (overview, leads, trials, calendar,
 * packages & scripts, settings). Trial-only sections appear only in trial
 * campaigns. Built mobile-first: lists render as cards on small screens.
 */
import { ReactNode, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertTriangle, ArrowRight, CalendarClock, CheckCircle2, ClipboardCopy, Clock, ExternalLink, GraduationCap, MessageCircle, Phone, PhoneCall, Plus, Rocket, Search, Send, Settings2, Target, Trophy, UserCog, Users2, XCircle,
  Lock, Pencil,
} from 'lucide-react';
import { RESOURCE_MAP, LEAD_CAMPAIGN_STATUSES, CLOSED_LEAD_STATUSES } from '@dulan/domain';
import { get, post, put, download, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { whatsappLink } from '@/lib/whatsapp';
import { usePersistentState } from '@/lib/usePersistentState';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Input, Kpi, Modal, PageHeader, Pagination, Select, Sheet, Skeleton, TabsBar, TabPanel, Textarea, statusTone } from '@/components/ui';
import { ResourceForm, RefSelect } from '@/modules/resources/ResourceForm';
import { RecordDeleteButtons } from '@/modules/resources/ResourcePages';
import { cn, money, fmtDate, fmtDateTime, toLocalInput, fromLocalInput, today, addDays } from '@/lib/utils';
import { campaignColor, tint } from '@/lib/campaignColor';
import { FilePreview, PreviewTarget } from '@/modules/shared/FilePreview';
import { DocumentTile, fileSize } from '@/modules/shared/DocumentTile';
import { PackageProposals, CampaignAccessButton } from './campaignExtras';

/* ------------------------------------------------------------------ shared helpers */

export function fillTemplate(body: string, v: Record<string, string | null | undefined>): string {
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => v[k] ?? m);
}
export { whatsappLink };
export async function copyText(text: string, label = 'Copied to clipboard') {
  try { await navigator.clipboard.writeText(text); toast.success(label); } catch { toast.error('Copy failed — select the text and copy it manually.'); }
}
const errMsg = (e: unknown) => (e as Error).message;
const kindLabel = (k: string) => (k === 'trial' ? '14-day trial' : 'Industry campaign');

/** Row checkbox; `indeterminate` shows a partly selected page in the header. */
function SelectBox({ checked, indeterminate, onChange, label }: { checked: boolean; indeterminate?: boolean; onChange: () => void; label: string }) {
  return (
    <input type="checkbox" aria-label={label} checked={checked} onChange={onChange} onClick={(e) => e.stopPropagation()}
      ref={(el) => { if (el) el.indeterminate = !!indeterminate && !checked; }}
      className="h-4 w-4 cursor-pointer rounded border-border accent-[rgb(var(--primary))]" />
  );
}
interface RowSelection<T> { isSelected: (r: T) => boolean; toggle: (r: T) => void; label: (r: T) => string; header: { checked: boolean; indeterminate: boolean; toggle: () => void; label: string } }

function ResponsiveList<T>({ rows, loading, empty, desktop, mobile, onClick, select }: { rows: T[]; loading?: boolean; empty: ReactNode; desktop: { header: string; cell: (r: T) => ReactNode; className?: string }[]; mobile: (r: T) => ReactNode; onClick?: (r: T) => void; select?: RowSelection<T> }) {
  if (loading) return <div className="space-y-2">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-16" />)}</div>;
  if (!rows.length) return <div className="rounded-lg border border-border bg-surface">{empty}</div>;
  return (
    <>
      <div className="hidden overflow-x-auto rounded-lg border border-border bg-surface md:block">
        <table className="w-full text-sm">
          <thead className="border-b border-border bg-muted/50 text-xs text-subtle"><tr>
            {select && <th className="w-8 py-2 pl-3 pr-0 text-left font-medium"><SelectBox {...select.header} onChange={select.header.toggle} /></th>}
            {desktop.map((c) => <th key={c.header} className="whitespace-nowrap px-3 py-2 text-left font-medium">{c.header}</th>)}
          </tr></thead>
          <tbody>{rows.map((r, i) => (
            <tr key={i} onClick={onClick ? () => onClick(r) : undefined} className={cn('border-b border-border last:border-0', onClick && 'cursor-pointer hover:bg-muted/40', select?.isSelected(r) && 'bg-primary/10 hover:bg-primary/15')}>
              {select && <td className="w-8 py-3 pl-3 pr-0 align-top" onClick={(e) => { e.stopPropagation(); select.toggle(r); }}><SelectBox checked={select.isSelected(r)} onChange={() => select.toggle(r)} label={select.label(r)} /></td>}
              {desktop.map((c) => <td key={c.header} className={cn('px-3 py-2.5 align-top', c.className)}>{c.cell(r)}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="space-y-2 md:hidden">
        {select && <label className="flex items-center gap-2 px-1 text-xs text-subtle"><SelectBox {...select.header} onChange={select.header.toggle} />{select.header.label}</label>}
        {rows.map((r, i) => select ? (
          <div key={i} className={cn('flex items-stretch rounded-lg border border-border bg-surface shadow-sm', select.isSelected(r) && 'border-primary/50 bg-primary/10')}>
            <label className="flex shrink-0 items-start py-3 pl-3"><SelectBox checked={select.isSelected(r)} onChange={() => select.toggle(r)} label={select.label(r)} /></label>
            <button type="button" onClick={onClick ? () => onClick(r) : undefined} className="block min-w-0 flex-1 rounded-lg p-3 text-left text-sm active:bg-muted/50">{mobile(r)}</button>
          </div>
        ) : (
          <button key={i} type="button" onClick={onClick ? () => onClick(r) : undefined} className="block w-full rounded-lg border border-border bg-surface p-3 text-left text-sm shadow-sm active:bg-muted/50">{mobile(r)}</button>
        ))}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ campaign list */

export function CampaignsPage() {
  const { can } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [archived, setArchived] = useState(false);
  const q = useQuery({ queryKey: ['campaigns', archived], queryFn: () => get<{ data: any[] }>('/campaigns', { archived }) });
  return (
    <div>
      <PageHeader title="Campaigns" description="Every sales campaign in one place — leads, follow-ups, trials, packages and results."
        actions={<>
          <Button variant="outline" size="sm" onClick={() => setArchived((a) => !a)}>{archived ? 'Hide archived' : 'Show archived'}</Button>
          {can('campaigns.manage') && <Button size="sm" onClick={() => setCreating(true)}><Plus className="h-4 w-4" />New campaign</Button>}
        </>} />
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : q.isLoading ? <div className="grid gap-3 md:grid-cols-2">{[0, 1].map((i) => <Skeleton key={i} className="h-48" />)}</div> : !q.data?.data.length ? (
        <EmptyState icon={<Rocket className="h-8 w-8" />} title="No campaigns yet" body="Create a campaign to start taking leads." />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.data.map((c) => {
            const color = campaignColor(c);
            return (
            <button key={c.id} type="button" onClick={() => nav(`/campaigns/${c.id}`)}
              className="group relative overflow-hidden rounded-xl border bg-surface p-4 pt-5 text-left transition-all hover:-translate-y-0.5 hover:shadow-md"
              style={{ borderColor: tint(color, 0.35), backgroundImage: `linear-gradient(135deg, ${tint(color, 0.1)} 0%, ${tint(color, 0.02)} 55%, transparent 100%)` }}>
              <span className="absolute inset-x-0 top-0 h-1.5" style={{ backgroundColor: color }} aria-hidden />
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-subtle"><span className="h-2.5 w-2.5 shrink-0 rounded-full ring-2 ring-surface" style={{ backgroundColor: color }} aria-hidden />{c.code} · {kindLabel(c.kind)}</p>
                  <h2 className="mt-0.5 truncate text-base font-semibold transition-colors" style={{ ['--campaign' as string]: color }}><span className="group-hover:text-[color:var(--campaign)]">{c.name}</span></h2>
                  <p className="mt-0.5 text-xs text-subtle">{c.startDate ? fmtDate(c.startDate) : 'No start date'} → {c.endDate ? fmtDate(c.endDate) : 'open-ended'}{c.ownerName ? ` · Owner ${c.ownerName}` : ''}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">{c.locked && <Badge tone="warning"><Lock className="mr-1 h-3 w-3" aria-hidden />Locked</Badge>}<Badge tone={statusTone(c.status)}>{c.status}</Badge>{c.status === 'Active' && !c.acceptsIntake && <Badge tone="warning">Intake closed</Badge>}</div>
              </div>
              <div className="mt-4 grid grid-cols-3 gap-2 text-center sm:grid-cols-5">
                <Stat label="Leads" value={c.kpis.leads} />
                {c.kind === 'trial' && <Stat label="Active trials" value={c.kpis.activeTrials} />}
                {c.kind === 'trial' && <Stat label="Deciding" value={c.kpis.decisionPending} />}
                <Stat label="Paid" value={c.kpis.paid} />
                <Stat label="Revenue" value={Number(c.kpis.revenue) ? `${Math.round(Number(c.kpis.revenue) / 1000)}k` : '—'} />
              </div>
            </button>
            );
          })}
        </div>
      )}
      <Modal open={creating} onOpenChange={setCreating} title="New campaign" wide>
        <ResourceForm def={RESOURCE_MAP['sales-campaigns']!} onCancel={() => setCreating(false)} onSaved={(r) => { setCreating(false); qc.invalidateQueries({ queryKey: ['campaigns'] }); nav(`/campaigns/${r.id}?tab=settings`); }} />
      </Modal>
    </div>
  );
}
const Stat = ({ label, value }: { label: string; value: ReactNode }) => <div className="rounded-lg bg-muted/50 px-1 py-2"><p className="text-lg font-semibold tabular">{value}</p><p className="truncate text-[11px] text-subtle">{label}</p></div>;

/* ------------------------------------------------------------------ campaign workspace */

export function CampaignWorkspace() {
  const { id } = useParams();
  const cid = Number(id);
  const [sp, setSp] = useSearchParams();
  const tab = sp.get('tab') ?? 'overview';
  const setTab = (t: string) => { const n = new URLSearchParams(sp); n.set('tab', t); n.delete('lead'); setSp(n, { replace: true }); };
  const ov = useQuery({ queryKey: ['campaign', cid, 'overview'], queryFn: () => get<{ data: any }>(`/campaigns/${cid}/overview`) });
  const c = ov.data?.data.campaign;
  const { can } = useAuth();
  if (ov.isError) return <ErrorState error={ov.error} retry={() => ov.refetch()} />;
  if (!c) return <div className="space-y-3"><Skeleton className="h-10 w-72" /><Skeleton className="h-64" /></div>;
  const trial = c.kind === 'trial';
  const tabs = [
    { value: 'overview', label: 'Overview' },
    { value: 'leads', label: trial ? 'Applications & leads' : 'Leads' },
    ...(trial ? [{ value: 'trials', label: 'Trials' }] : []),
    { value: 'calendar', label: 'Calendar' },
    { value: 'resources', label: 'Packages & scripts' },
    ...(can('campaigns.manage') ? [{ value: 'settings', label: 'Settings' }] : []),
  ];
  return (
    <div>
      <PageHeader
        breadcrumbs={<Link to="/campaigns" className="text-xs text-subtle hover:text-primary">Campaigns</Link>}
        title={<span className="flex flex-wrap items-center gap-2"><span className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: campaignColor(c), boxShadow: `0 0 0 4px ${tint(campaignColor(c), 0.18)}` }} aria-hidden />{c.name}<Badge tone={statusTone(c.status)}>{c.status}</Badge>{c.locked && <Badge tone="warning"><Lock className="mr-1 h-3 w-3" aria-hidden />Locked</Badge>}{!c.acceptsIntake && c.status === 'Active' && <Badge tone="warning">Intake closed</Badge>}</span>}
        description={`${c.code} · ${kindLabel(c.kind)} · ${c.startDate ? fmtDate(c.startDate) : '—'} → ${c.endDate ? fmtDate(c.endDate) : 'open-ended'}`}
        actions={<div className="flex flex-wrap gap-2">
          {c.canManageAccess && <CampaignAccessButton campaign={c} />}
          {can('campaigns.manage') && tab !== 'settings' && <Button size="sm" variant="outline" onClick={() => setTab('settings')}><Pencil className="h-4 w-4" />Edit campaign</Button>}
          <RecordDeleteButtons resource="sales-campaigns" record={c} after="/campaigns" />
        </div>}
      />
      <TabsBar tabs={tabs} value={tab} onChange={setTab}>
        <TabPanel value="overview"><OverviewTab data={ov.data!.data} onTab={setTab} /></TabPanel>
        <TabPanel value="leads"><LeadsTab campaign={c} /></TabPanel>
        {trial && <TabPanel value="trials"><TrialsTab campaignId={cid} /></TabPanel>}
        <TabPanel value="calendar"><CalendarTab campaignId={cid} /></TabPanel>
        <TabPanel value="resources"><ResourcesTab campaign={c} /></TabPanel>
        {can('campaigns.manage') && <TabPanel value="settings"><SettingsTab campaign={c} /></TabPanel>}
      </TabsBar>
    </div>
  );
}

function OverviewTab({ data, onTab }: { data: any; onTab: (t: string) => void }) {
  const k = data.kpis;
  const trial = data.campaign.kind === 'trial';
  const max = Math.max(1, ...data.leadsByStatus.map((s: any) => s.count));
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label={trial ? 'Screened applications' : 'Leads'} value={k.leads} icon={<Target />} onClick={() => onTab('leads')} />
        <Kpi label="Responded" value={k.leads ? `${Math.round((k.responded / k.leads) * 100)}%` : '—'} hint={`${k.responded} of ${k.leads}`} icon={<MessageCircle />} />
        <Kpi label="Overdue follow-ups" value={k.overdueActions} tone={k.overdueActions ? 'danger' : undefined} icon={<AlertTriangle />} onClick={() => onTab('leads')} />
        <Kpi label="Disqualified / not interested" value={k.disqualified + k.notInterested} hint={k.waitingList ? `${k.waitingList} on waiting list` : undefined} icon={<XCircle />} />
        {trial && <Kpi label="Pending start" value={k.pendingStart} hint={k.pendingPayments ? `${k.pendingPayments} payment(s) to verify` : 'Agreement & ad budget'} tone={k.pendingPayments ? 'warning' : undefined} icon={<Clock />} onClick={() => onTab('trials')} />}
        {trial && <Kpi label="Active trials" value={k.activeTrials} hint={k.capacity ? `Capacity ${k.capacity}` : 'No capacity limit set'} icon={<Rocket />} onClick={() => onTab('trials')} />}
        {trial && <Kpi label="Decision pending" value={k.decisionPending + k.paymentPending} hint={k.paymentPending ? `${k.paymentPending} awaiting payment` : undefined} icon={<CalendarClock />} onClick={() => onTab('trials')} />}
        {trial && <Kpi label="Overdue trial steps" value={k.overdueMilestones} tone={k.overdueMilestones ? 'danger' : undefined} icon={<AlertTriangle />} onClick={() => onTab('calendar')} />}
        <Kpi label="Paid conversions" value={k.conversionsA + k.conversionsB} hint={trial ? `Package A ${k.conversionsA} · Package B ${k.conversionsB}` : undefined} tone="success" icon={<Trophy />} />
        <Kpi label="Converted revenue (per cycle)" value={money(k.revenue)} icon={<Trophy />} />
        {trial && <Kpi label="Closed trials" value={k.closed} icon={<XCircle />} />}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Lead pipeline" description="Where every lead in this campaign is right now">
          <div className="space-y-1.5">{data.leadsByStatus.filter((s: any) => s.count || !CLOSED_LEAD_STATUSES.includes(s.status)).map((s: any) => (
            <div key={s.status} className="flex items-center gap-2 text-sm">
              <span className="w-44 shrink-0 truncate text-subtle">{s.status}</span>
              <div className="h-2 flex-1 rounded-full bg-muted"><div className={cn('h-2 rounded-full', CLOSED_LEAD_STATUSES.includes(s.status) ? 'bg-danger/60' : s.status === 'Won' ? 'bg-success' : 'bg-primary')} style={{ width: `${(s.count / max) * 100}%` }} /></div>
              <span className="w-8 text-right tabular">{s.count}</span>
            </div>
          ))}</div>
        </Card>
        <Card title="Team workload" description="Open leads, overdue follow-ups and active trials per owner">
          {!data.workload.length ? <p className="text-sm text-subtle">No assigned leads yet.</p> : (
            <div className="space-y-2">{data.workload.map((w: any) => (
              <div key={w.userId} className="flex items-center justify-between gap-2 rounded-md bg-muted/40 px-3 py-2 text-sm">
                <span className="truncate font-medium">{w.name}</span>
                <span className="flex shrink-0 gap-1.5"><Badge>{w.openLeads} open</Badge>{w.overdue > 0 && <Badge tone="danger">{w.overdue} overdue</Badge>}{trial && <Badge tone="primary">{w.activeTrials} trials</Badge>}</span>
              </div>
            ))}</div>
          )}
        </Card>
        {trial && data.closureReasons.length > 0 && <Card title="Closure reasons">{data.closureReasons.map((r: any) => <div key={r.reason} className="flex justify-between text-sm"><span>{r.reason}</span><span className="tabular">{r.count}</span></div>)}</Card>}
        {(data.campaign.objective || data.campaign.offer) && (
          <Card title="Objective & offer">
            {data.campaign.objective && <p className="text-sm">{data.campaign.objective}</p>}
            {data.campaign.offer && <p className="mt-2 text-sm text-subtle">{data.campaign.offer}</p>}
          </Card>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ leads */

function NextAction({ next, compact }: { next: any; compact?: boolean }) {
  if (!next || next.key === 'none') return <span className="text-xs text-subtle">—</span>;
  return (
    <span className={cn('inline-flex items-start gap-1 text-xs', next.overdue ? 'font-medium text-danger' : 'text-fg')}>
      {next.overdue ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <Clock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-subtle" />}
      <span>{next.label}{!compact && next.dueAt && <span className="block text-[11px] font-normal text-subtle">{next.overdue ? 'was due ' : 'due '}{fmtDateTime(next.dueAt)}</span>}</span>
    </span>
  );
}

/** Snapshot of a selected lead: the owner it showed when selected is sent back so the server can spot ownership changes. */
type PickedLead = { id: number; name: string; referenceNo: string; ownerId: number | null; ownerName: string | null };
const pickLead = (r: any): PickedLead => ({ id: r.id, name: r.name, referenceNo: r.referenceNo, ownerId: r.ownerId ?? null, ownerName: r.ownerName ?? null });
const LEADS_PAGE_SIZE = 50;

const NO_LEAD_FILTERS = { q: '', status: '', owner: '', track: '' };
function LeadsTab({ campaign }: { campaign: any }) {
  const { can } = useAuth();
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const [filters, setFiltersState] = usePersistentState(`campaign-leads:${campaign.id}`, NO_LEAD_FILTERS);
  const [page, setPage] = useState(1);
  const setFilters = (f: typeof filters) => { setFiltersState(f); setPage(1); };
  const [adding, setAdding] = useState(false);
  const [selected, setSelected] = useState<Map<number, PickedLead>>(new Map());
  const [reassigning, setReassigning] = useState(false);
  const canReassign = can('campaigns.manage') || can('sales.deals.manage');
  const leadId = sp.get('lead') ? Number(sp.get('lead')) : null;
  const openLead = (id: number | null) => { const n = new URLSearchParams(sp); if (id) n.set('lead', String(id)); else n.delete('lead'); setSp(n, { replace: true }); };
  const q = useQuery({ queryKey: ['campaign', campaign.id, 'leads', filters], queryFn: () => get<{ data: any[] }>(`/campaigns/${campaign.id}/leads`, filters) });
  const rows = useMemo(() => q.data?.data ?? [], [q.data]);
  const pages = Math.max(1, Math.ceil(rows.length / LEADS_PAGE_SIZE));
  const pageRows = rows.slice((Math.min(page, pages) - 1) * LEADS_PAGE_SIZE, Math.min(page, pages) * LEADS_PAGE_SIZE);
  // Keep the selection in step with the results: leads that no longer match the search/filters drop out.
  useEffect(() => {
    if (!q.data) return;
    setSelected((cur) => {
      if (!cur.size) return cur;
      const ids = new Set(rows.map((r) => r.id));
      const next = new Map([...cur].filter(([id]) => ids.has(id)));
      return next.size === cur.size ? cur : next;
    });
  }, [q.data, rows]);
  const toggle = (r: any) => setSelected((cur) => { const n = new Map(cur); if (n.has(r.id)) n.delete(r.id); else n.set(r.id, pickLead(r)); return n; });
  const pageSelected = pageRows.filter((r) => selected.has(r.id)).length;
  const pageAll = pageRows.length > 0 && pageSelected === pageRows.length;
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const togglePage = () => setSelected((cur) => { const n = new Map(cur); for (const r of pageRows) { if (pageAll) n.delete(r.id); else n.set(r.id, pickLead(r)); } return n; });
  const selectAllFiltered = () => setSelected(new Map(rows.map((r) => [r.id, pickLead(r)])));
  const clearSelection = () => setSelected(new Map());
  const filtered = !!(filters.q || filters.status || filters.owner || filters.track);
  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative sm:w-64"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-subtle" /><Input className="pl-8" placeholder="Search name, phone, email…" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} /></div>
        <div className="grid grid-cols-3 gap-2 sm:flex">
          <Select aria-label="Status" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}><option value="">All statuses</option>{LEAD_CAMPAIGN_STATUSES.map((s) => <option key={s}>{s}</option>)}</Select>
          <Select aria-label="Owner" value={filters.owner} onChange={(e) => setFilters({ ...filters, owner: e.target.value })}><option value="">All owners</option><option value="me">My leads</option><option value="none">Unassigned</option></Select>
          <Select aria-label="Track" value={filters.track} onChange={(e) => setFilters({ ...filters, track: e.target.value })}><option value="">In & outbound</option><option value="inbound">Inbound</option><option value="outbound">Outbound</option></Select>
        </div>
        {filtered && <Button variant="ghost" size="sm" onClick={() => setFilters(NO_LEAD_FILTERS)}><XCircle className="h-4 w-4" />Reset filters</Button>}
        {can('leads.create') && <Button className="sm:ml-auto" onClick={() => setAdding(true)} disabled={!campaign.acceptsIntake && !can('campaigns.manage')}><Plus className="h-4 w-4" />{campaign.kind === 'trial' ? 'Add screened applicant' : 'Add lead'}</Button>}
      </div>
      {campaign.kind === 'trial' && <p className="text-xs text-subtle">Only applicants that passed screening in Meta Leads Center are added here. Sequence: WhatsApp intro now → information pack after 1 day without reply → call 2 days after the pack → disqualify after a logged unanswered final call.</p>}
      {canReassign && selected.size > 0 && (
        <div role="toolbar" aria-label="Selected leads" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm">
          <span className="font-medium tabular">{selected.size} lead{selected.size === 1 ? '' : 's'} selected</span>
          <span className="text-xs text-subtle">
            {allSelected ? `All ${rows.length} ${filtered ? 'matching ' : ''}leads${pages > 1 ? ' across every page' : ''}.`
              : pageAll && pages > 1 ? <>All {pageRows.length} on this page. <button type="button" className="font-medium text-primary hover:underline" onClick={selectAllFiltered}>Select all {rows.length} {filtered ? 'matching' : ''} leads</button></>
              : pageSelected < selected.size ? `${pageSelected} on this page, ${selected.size - pageSelected} on other pages.` : null}
          </span>
          <div className="flex w-full gap-2 sm:ml-auto sm:w-auto">
            <Button size="sm" variant="outline" onClick={clearSelection}><XCircle className="h-4 w-4" />Clear selection</Button>
            <Button size="sm" onClick={() => setReassigning(true)}><UserCog className="h-4 w-4" />Reassign leads</Button>
          </div>
        </div>
      )}
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : (
        <ResponsiveList rows={pageRows} loading={q.isLoading} onClick={(r) => openLead(r.id)}
          select={canReassign ? {
            isSelected: (r) => selected.has(r.id), toggle, label: (r) => `Select ${r.name}`,
            header: { checked: pageAll, indeterminate: pageSelected > 0, toggle: togglePage, label: pages > 1 ? `Select all ${pageRows.length} on this page` : 'Select all' },
          } : undefined}
          empty={<EmptyState title="No leads match" body={filters.q || filters.status ? 'Try clearing the filters.' : 'Add the first lead to this campaign.'} />}
          desktop={[
            { header: 'Lead', cell: (r) => <div><p className="font-medium">{r.name}</p><p className="text-xs text-subtle">{r.referenceNo} · {r.contactPerson ?? '—'}</p></div> },
            { header: 'Contact', cell: (r) => <div className="text-xs"><p>{r.phone ?? '—'}</p><p className="text-subtle">{r.email ?? ''}</p></div> },
            { header: 'Status', cell: (r) => <div className="space-y-1"><Badge tone={statusTone(r.campaignStatus ?? 'New')}>{r.campaignStatus ?? 'New'}</Badge>{r.trial && <p className="text-[11px] text-subtle">Trial {r.trial.status}</p>}</div> },
            { header: 'Next action', cell: (r) => <NextAction next={r.next} /> },
            { header: 'Owner', cell: (r) => <span className="text-xs">{r.ownerName ?? <Badge tone="warning">Unassigned</Badge>}<span className="block capitalize text-subtle">{r.salesTrack ?? ''}</span></span> },
          ]}
          mobile={(r) => (
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2"><p className="font-medium">{r.name}</p><Badge tone={statusTone(r.campaignStatus ?? 'New')}>{r.campaignStatus ?? 'New'}</Badge></div>
              <p className="text-xs text-subtle">{r.contactPerson ?? '—'} · {r.phone ?? 'no phone'} · {r.ownerName ?? 'Unassigned'}</p>
              <NextAction next={r.next} />
            </div>
          )}
        />
      )}
      {pages > 1 && !q.isError && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-subtle">
          <span className="tabular">{(Math.min(page, pages) - 1) * LEADS_PAGE_SIZE + 1}–{Math.min(Math.min(page, pages) * LEADS_PAGE_SIZE, rows.length)} of {rows.length} leads</span>
          <Pagination page={Math.min(page, pages)} pages={pages} onPage={setPage} />
        </div>
      )}
      {canReassign && (
        <BulkReassignModal open={reassigning} onOpenChange={setReassigning} campaign={campaign} leads={[...selected.values()]}
          onConflict={async (ids) => {
            // Someone changed these owners meanwhile: refresh the snapshots so the user sees the current owners before confirming again.
            const fresh = (await q.refetch()).data?.data ?? [];
            setSelected((cur) => { const n = new Map(cur); for (const id of ids) { const r = fresh.find((x) => x.id === id); if (r) n.set(id, pickLead(r)); else n.delete(id); } return n; });
          }}
          onDone={() => {
            clearSelection(); setReassigning(false);
            for (const key of [['campaign', campaign.id], ['campaign-lead'], ['campaigns'], ['role-dashboard'], ['dashboard'], ['pipeline']]) qc.invalidateQueries({ queryKey: key });
          }} />
      )}
      <IntakeModal open={adding} onOpenChange={setAdding} campaign={campaign} onCreated={(id) => { setAdding(false); q.refetch(); openLead(id); }} />
      <LeadDrawer leadId={leadId} campaign={campaign} onClose={() => openLead(null)} onChanged={() => q.refetch()} />
    </div>
  );
}

const EMPTY_INTAKE = { name: '', contactPerson: '', phone: '', email: '', jobTitle: '', businessType: '', marketingGoal: '', budget: '', salesTrack: 'inbound', metaLeadId: '', screeningNotes: '', ownerId: null as number | null, answers: '' };
function IntakeModal({ open, onOpenChange, campaign, onCreated }: { open: boolean; onOpenChange: (o: boolean) => void; campaign: any; onCreated: (id: number) => void }) {
  const { can } = useAuth();
  const [f, setF] = useState({ ...EMPTY_INTAKE, salesTrack: campaign.kind === 'trial' ? 'inbound' : 'outbound' });
  const [dups, setDups] = useState<{ leads: any[]; clients: any[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f, v: unknown) => setF((x) => ({ ...x, [k]: v }));
  async function check() {
    if (!f.name.trim() && !f.phone && !f.email) return;
    try { const r = await post<{ data: { leads: any[]; clients: any[] } }>(`/campaigns/${campaign.id}/leads/check`, { name: f.name, phone: f.phone, email: f.email }); setDups(r.data.leads.length || r.data.clients.length ? r.data : null); } catch { /* best effort */ }
  }
  function intakeAnswers(): Record<string, string> | undefined {
    const out: Record<string, string> = {};
    for (const line of f.answers.split('\n')) { const i = line.indexOf(':'); if (i > 0) out[line.slice(0, i).trim().slice(0, 120)] = line.slice(i + 1).trim(); }
    return Object.keys(out).length ? out : undefined;
  }
  async function submit(extra: Record<string, unknown> = {}) {
    setBusy(true);
    try {
      const r = await post<{ data: any; linked?: boolean; duplicate?: boolean; message?: string }>(`/campaigns/${campaign.id}/leads`, {
        name: f.name, contactPerson: f.contactPerson || null, phone: f.phone || null, email: f.email || null, jobTitle: f.jobTitle || null, businessType: f.businessType || null,
        marketingGoal: f.marketingGoal || null, budget: f.budget || null, salesTrack: f.salesTrack, metaLeadId: f.metaLeadId || null, screeningNotes: f.screeningNotes || null,
        ownerId: f.ownerId, intakeData: intakeAnswers(), source: f.metaLeadId ? 'Facebook' : undefined, ...extra,
      });
      toast.success(r.linked ? 'Linked to the existing lead — no duplicate created' : r.duplicate ? (r.message ?? 'Already imported') : 'Lead added');
      setF({ ...EMPTY_INTAKE }); setDups(null);
      onCreated(r.data.id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) { await check(); toast.error(e.message); } else toast.error(errMsg(e));
    } finally { setBusy(false); }
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={campaign.kind === 'trial' ? 'Add screened applicant' : 'Add lead'} description="We check phone, email and business name so the same business is never entered twice." wide
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button loading={busy} disabled={f.name.trim().length < 2} onClick={() => submit()}>Add lead</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Business name" required><Input value={f.name} onChange={(e) => set('name', e.target.value)} onBlur={check} /></Field>
        <Field label="Contact person"><Input value={f.contactPerson} onChange={(e) => set('contactPerson', e.target.value)} /></Field>
        <Field label="Phone / WhatsApp"><Input inputMode="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} onBlur={check} placeholder="07X XXX XXXX" /></Field>
        <Field label="Email"><Input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} onBlur={check} /></Field>
        <Field label="Job title"><Input value={f.jobTitle} onChange={(e) => set('jobTitle', e.target.value)} /></Field>
        <Field label="Business type"><Input value={f.businessType} onChange={(e) => set('businessType', e.target.value)} placeholder="e.g. Hardware store, villa, bakery" /></Field>
        <Field label="Monthly marketing budget (LKR)"><Input inputMode="decimal" value={f.budget} onChange={(e) => set('budget', e.target.value.replace(/[^\d.]/g, ''))} /></Field>
        <Field label="Sales track"><Select value={f.salesTrack} onChange={(e) => set('salesTrack', e.target.value)}><option value="inbound">Inbound</option><option value="outbound">Outbound</option></Select></Field>
        {campaign.kind === 'trial' && <Field label="Meta lead ID" help="From Meta Leads Center — prevents double imports."><Input value={f.metaLeadId} onChange={(e) => set('metaLeadId', e.target.value)} /></Field>}
        {(can('campaigns.manage') || can('sales.deals.manage')) && <Field label="Sales owner" help="Leave empty to own it yourself."><RefSelect resource="users" value={f.ownerId} onChange={(v) => set('ownerId', v)} /></Field>}
        <div className="sm:col-span-2"><Field label="Marketing goal"><Textarea value={f.marketingGoal} onChange={(e) => set('marketingGoal', e.target.value)} className="min-h-[60px]" /></Field></div>
        <div className="sm:col-span-2"><Field label="Screening notes" help="Why this applicant passed screening (identity, suitability, ability to fund the trial ads)."><Textarea value={f.screeningNotes} onChange={(e) => set('screeningNotes', e.target.value)} className="min-h-[60px]" /></Field></div>
        <div className="sm:col-span-2"><Field label="Form answers (optional)" help="One per line as “Question: answer” — copied from the Meta form."><Textarea value={f.answers} onChange={(e) => set('answers', e.target.value)} className="min-h-[60px]" /></Field></div>
      </div>
      {dups && (
        <div className="mt-4 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm" role="alert">
          <p className="flex items-center gap-1.5 font-medium text-warning"><AlertTriangle className="h-4 w-4" />Possible duplicate</p>
          <p className="mt-0.5 text-xs text-subtle">Link to the existing record instead of creating a new one.</p>
          <div className="mt-2 space-y-1.5">
            {dups.leads.map((l) => (
              <div key={`l${l.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface px-2 py-1.5">
                <span className="min-w-0 text-xs"><b>{l.name}</b> · lead {l.referenceNo} · {l.phone ?? l.email ?? ''}{l.campaign ? ` · ${l.campaign.name}` : ''}{l.owner ? ` · owner ${l.owner.name}` : ''}</span>
                <Button size="sm" variant="outline" loading={busy} onClick={() => submit({ linkLeadId: l.id })}>Link to this lead</Button>
              </div>
            ))}
            {dups.clients.map((c) => (
              <div key={`c${c.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-surface px-2 py-1.5">
                <span className="min-w-0 text-xs"><b>{c.name}</b> · client {c.referenceNo} ({c.status})</span>
                {!dups.leads.length && <Button size="sm" variant="outline" loading={busy} onClick={() => submit({ linkClientId: c.id })}>New lead for this client</Button>}
              </div>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

function BulkReassignModal({ open, onOpenChange, campaign, leads, onConflict, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; campaign: any; leads: PickedLead[]; onConflict: (ids: number[]) => Promise<void>; onDone: () => void }) {
  const [owner, setOwner] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [changedIds, setChangedIds] = useState<number[]>([]);
  const close = () => { if (busy) return; setOwner(null); setReason(''); setChangedIds([]); onOpenChange(false); };
  const owners = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of leads) m.set(l.ownerName ?? 'Unassigned', (m.get(l.ownerName ?? 'Unassigned') ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]);
  }, [leads]);
  const alreadyOwned = owner ? leads.filter((l) => l.ownerId === owner).length : 0;
  const toMove = leads.length - alreadyOwned;
  async function submit() {
    if (busy || !owner || !leads.length || !toMove) return;
    setBusy(true);
    try {
      const r = await post<{ data: { reassigned: number; skipped: number; owner: { name: string }; calls: number; trials: number } }>(`/campaigns/${campaign.id}/leads/reassign`, { leads: leads.map((l) => ({ id: l.id, ownerId: l.ownerId })), ownerId: owner, reason: reason.trim() || undefined });
      const d = r.data;
      const extra = [d.skipped ? `${d.skipped} already theirs` : '', d.calls ? `${d.calls} upcoming call${d.calls === 1 ? '' : 's'} moved` : '', d.trials ? `${d.trials} trial${d.trials === 1 ? '' : 's'} moved` : ''].filter(Boolean).join(' · ');
      toast.success(`${d.reassigned} lead${d.reassigned === 1 ? '' : 's'} reassigned to ${d.owner.name}`, extra ? { description: extra } : undefined);
      setOwner(null); setReason(''); setChangedIds([]);
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'OWNER_CHANGED') {
        const ids = ((e.details as { leadIds?: number[] } | undefined)?.leadIds) ?? [];
        setChangedIds(ids);
        await onConflict(ids);
      }
      toast.error(errMsg(e));
    } finally { setBusy(false); }
  }
  return (
    <Modal open={open} onOpenChange={(o) => !o && close()} title={`Reassign ${leads.length} lead${leads.length === 1 ? '' : 's'}`}
      description="Ownership, upcoming calls and trial sales ownership move to the new owner. Status, next actions, deadlines, call and WhatsApp history stay as they are."
      footer={<><Button variant="outline" onClick={close} disabled={busy}>Cancel</Button><Button loading={busy} disabled={!owner || !leads.length || !toMove || busy} onClick={submit}>Confirm reassignment</Button></>}>
      <div className="space-y-3">
        <div>
          <p className="mb-1 text-xs text-subtle">Current owners</p>
          <div className="flex flex-wrap gap-1.5">{owners.map(([name, n]) => <Badge key={name} tone={name === 'Unassigned' ? 'warning' : 'neutral'}>{name} · {n}</Badge>)}</div>
        </div>
        <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-md border border-border text-sm" aria-label="Selected leads">
          {leads.map((l) => (
            <li key={l.id} className={cn('flex items-center justify-between gap-3 px-3 py-1.5', changedIds.includes(l.id) && 'bg-warning/10')}>
              <span className="min-w-0"><span className="block truncate font-medium">{l.name}</span><span className="text-xs text-subtle">{l.referenceNo}</span></span>
              <span className="shrink-0 text-right text-xs text-subtle">{changedIds.includes(l.id) && <span className="block font-medium text-warning">Owner changed</span>}{l.ownerName ?? 'Unassigned'}</span>
            </li>
          ))}
        </ul>
        <Field label="New owner" required help="Active staff with access to this campaign."><RefSelect resource="users" value={owner} onChange={setOwner} placeholder="Search users…" /></Field>
        {owner && alreadyOwned > 0 && <p className="text-xs text-subtle">{alreadyOwned === leads.length ? 'This user already owns every selected lead. Choose someone else.' : `${alreadyOwned} selected lead${alreadyOwned === 1 ? ' is' : 's are'} already theirs and will be left unchanged.`}</p>}
        <Field label="Reason or internal note"><Textarea value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} placeholder="Optional, e.g. territory change, workload balancing…" /></Field>
      </div>
    </Modal>
  );
}

function LeadDrawer({ leadId, campaign, onClose, onChanged }: { leadId: number | null; campaign: any; onClose: () => void; onChanged: () => void }) {
  const { me, can } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['campaign-lead', leadId], queryFn: () => get<{ data: any }>(`/campaign-leads/${leadId}`), enabled: !!leadId });
  const res = useQuery({ queryKey: ['campaign', campaign.id, 'resources'], queryFn: () => get<{ data: any }>(`/campaigns/${campaign.id}/resources`), enabled: !!leadId });
  const [dialog, setDialog] = useState<null | 'call' | 'book' | 'status' | 'assign' | 'note'>(null);
  const [busy, setBusy] = useState(false);
  const l = q.data?.data;
  const refresh = () => { q.refetch(); onChanged(); for (const key of [['campaign', campaign.id], ['pipeline'], ['my-leads'], ['role-dashboard']]) qc.invalidateQueries({ queryKey: key }); };
  async function act(path: string, body: Record<string, unknown>, ok: string) {
    setBusy(true);
    try { await post(path, body); toast.success(ok); setDialog(null); refresh(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  }
  const tpl = (name?: string) => res.data?.data.templates.find((t: any) => t.name === name);
  const vars = l ? { name: l.contactPerson || l.name, business: l.name, rep: me?.name } : {};
  const closed = l && CLOSED_LEAD_STATUSES.includes(l.campaignStatus ?? '');
  const canEnrol = l && campaign.kind === 'trial' && !l.trial && ['Qualified', 'Awaiting agreement / payment', 'Ready to start'].includes(l.campaignStatus ?? '') && can('trials.manage');
  return (
    <Sheet open={!!leadId} onOpenChange={(o) => !o && onClose()} title={l?.name ?? 'Lead'} width="max-w-2xl">
      {q.isLoading || !l ? <div className="space-y-3"><Skeleton className="h-24" /><Skeleton className="h-40" /></div> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(l.campaignStatus ?? 'New')}>{l.campaignStatus ?? 'New'}</Badge>
            <span className="text-xs text-subtle">{l.referenceNo} · {l.salesTrack ?? '—'} · owner {l.ownerName ?? 'unassigned'}</span>
            <Link to={`/sales/leads/${l.id}`} className="ml-auto inline-flex items-center gap-1 text-xs text-primary hover:underline">Full lead record <ExternalLink className="h-3 w-3" /></Link>
          </div>
          {l.statusReason && <p className="rounded-md bg-muted/60 px-3 py-2 text-xs"><b>Reason:</b> {l.statusReason}</p>}

          <div className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
            <Info label="Contact" value={l.contactPerson} />
            <Info label="Phone" value={l.phone ? <a className="text-primary hover:underline" href={`tel:${l.phone}`}>{l.phone}</a> : null} />
            <Info label="Email" value={l.email ? <a className="text-primary hover:underline" href={`mailto:${l.email}`}>{l.email}</a> : null} />
            <Info label="Business type" value={l.businessType} />
            <Info label="Monthly budget" value={l.budget ? money(l.budget) : null} />
            <Info label="Meta lead ID" value={l.metaLeadId} />
            <div className="sm:col-span-2"><Info label="Marketing goal" value={l.marketingGoal} /></div>
            {l.screeningNotes && <div className="sm:col-span-2"><Info label="Screening notes" value={l.screeningNotes} /></div>}
            {l.intakeData && Object.entries(l.intakeData).filter(([k]) => k !== 'campaignHistory').length > 0 && (
              <div className="sm:col-span-2 rounded-md bg-muted/40 p-2 text-xs">{Object.entries(l.intakeData).filter(([k]) => k !== 'campaignHistory').map(([k, v]) => <p key={k}><b>{k}:</b> {String(v)}</p>)}</div>
            )}
          </div>

          <Card title="Next action" className={cn(l.next?.overdue && 'border-danger/50')}>
            <NextAction next={l.next} />
            {!closed && l.next?.key !== 'none' && (
              <div className="mt-3 flex flex-wrap gap-2">
                {l.next?.template && tpl(l.next.template) && (() => {
                  const text = fillTemplate(tpl(l.next.template).body, vars);
                  const wa = whatsappLink(l.phone, text);
                  return <>
                    {wa && <a href={wa} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#25D366] px-3 text-sm font-medium text-white hover:opacity-90"><MessageCircle className="h-4 w-4" />Open WhatsApp</a>}
                    <Button size="sm" variant="outline" onClick={() => copyText(text, 'Message copied')}><ClipboardCopy className="h-4 w-4" />Copy message</Button>
                  </>;
                })()}
                {!l.introSentAt && <Button size="sm" loading={busy} onClick={() => act(`/campaign-leads/${l.id}/contact`, { event: 'intro_sent' }, 'Intro logged')}><Send className="h-4 w-4" />Intro sent</Button>}
                {l.introSentAt && !l.infoPackSentAt && !l.respondedAt && <Button size="sm" loading={busy} onClick={() => act(`/campaign-leads/${l.id}/contact`, { event: 'info_pack_sent' }, 'Information pack logged')}><Send className="h-4 w-4" />Info pack sent</Button>}
                {!l.respondedAt && <Button size="sm" variant="outline" loading={busy} onClick={() => act(`/campaign-leads/${l.id}/contact`, { event: 'response' }, 'Reply logged — sequence paused')}><CheckCircle2 className="h-4 w-4" />Client replied</Button>}
                <Button size="sm" variant="outline" onClick={() => setDialog('call')}><PhoneCall className="h-4 w-4" />Log call</Button>
                <Button size="sm" variant="outline" onClick={() => setDialog('book')}><CalendarClock className="h-4 w-4" />Book call</Button>
              </div>
            )}
            {closed && l.canReopen && <p className="mt-2 text-xs text-subtle">Outreach stopped. Use “Change status” to reopen if the client replied.</p>}
          </Card>

          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => setDialog('status')}>Change status</Button>
            <Button size="sm" variant="outline" onClick={() => setDialog('note')}>Add note</Button>
            {l.canManage && <Button size="sm" variant="outline" onClick={() => setDialog('assign')}><UserCog className="h-4 w-4" />Reassign</Button>}
            {canEnrol && <Button size="sm" loading={busy} onClick={async () => { setBusy(true); try { const r = await post<{ data: any }>(`/campaigns/${campaign.id}/trials`, { leadId: l.id }); toast.success('Trial record opened'); nav(`/trials/${r.data.id}`); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }}><Rocket className="h-4 w-4" />Start trial onboarding</Button>}
            {l.trial && <Button size="sm" onClick={() => nav(`/trials/${l.trial.id}`)}><Rocket className="h-4 w-4" />Open trial {l.trial.referenceNo}<ArrowRight className="h-4 w-4" /></Button>}
          </div>

          <Card title="Contact history">
            <ol className="space-y-3">{l.timeline.map((a: any) => (
              <li key={a.id} className="border-l-2 border-border pl-3 text-sm"><p>{a.body}</p><p className="text-xs text-subtle">{fmtDateTime(a.at)} · {a.user} · {a.kind}</p></li>
            ))}{!l.timeline.length && <p className="text-sm text-subtle">No activity yet.</p>}</ol>
          </Card>
        </div>
      )}
      {l && <LeadDialogs kind={dialog} lead={l} busy={busy} onClose={() => setDialog(null)} act={act} />}
    </Sheet>
  );
}
const Info = ({ label, value }: { label: string; value: ReactNode }) => <div><p className="text-xs text-subtle">{label}</p><p className="break-words">{value || '—'}</p></div>;

function LeadDialogs({ kind, lead, busy, onClose, act }: { kind: null | 'call' | 'book' | 'status' | 'assign' | 'note'; lead: any; busy: boolean; onClose: () => void; act: (p: string, b: Record<string, unknown>, ok: string) => Promise<void> }) {
  const [outcome, setOutcome] = useState('Answered');
  const [notes, setNotes] = useState('');
  const [when, setWhen] = useState(toLocalInput(new Date(Date.now() + 86400_000).toISOString()));
  const [status, setStatus] = useState(lead.campaignStatus ?? 'New');
  const [owner, setOwner] = useState<number | null>(null);
  const base = `/campaign-leads/${lead.id}`;
  const reset = () => { setNotes(''); onClose(); };
  return (
    <>
      <Modal open={kind === 'call'} onOpenChange={(o) => !o && reset()} title="Log call" footer={<><Button variant="outline" onClick={reset}>Cancel</Button><Button loading={busy} onClick={() => act(`${base}/contact`, { event: 'call', outcome, notes: notes || undefined, callAt: outcome === 'Reschedule' ? fromLocalInput(when) : undefined }, 'Call logged')}>Save</Button></>}>
        <div className="space-y-3">
          <Field label="Outcome"><Select value={outcome} onChange={(e) => setOutcome(e.target.value)}>{['Answered', 'Interested', 'No answer', 'Reschedule', 'Declined'].map((o) => <option key={o}>{o}</option>)}</Select></Field>
          {outcome === 'Reschedule' && <Field label="New call time"><Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field>}
          <Field label={outcome === 'Declined' ? 'Why did they decline?' : 'Notes'} required={outcome === 'Declined'}><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Needs, budget confirmed, objections, next step…" /></Field>
          {outcome === 'Interested' && <p className="text-xs text-subtle">The lead moves to Qualified. Next: send the trial structure, Package A, proof of work and the agreement.</p>}
        </div>
      </Modal>
      <Modal open={kind === 'book'} onOpenChange={(o) => !o && reset()} title="Book a call" description="Adds the call to the calendar and pauses the no-response sequence." footer={<><Button variant="outline" onClick={reset}>Cancel</Button><Button loading={busy} onClick={() => act(`${base}/contact`, { event: 'call_booked', callAt: fromLocalInput(when), notes: notes || undefined }, 'Call booked')}>Book</Button></>}>
        <div className="space-y-3"><Field label="Call time"><Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} /></Field><Field label="Notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field></div>
      </Modal>
      <Modal open={kind === 'status'} onOpenChange={(o) => !o && reset()} title="Change status" footer={<><Button variant="outline" onClick={reset}>Cancel</Button><Button loading={busy} onClick={() => act(`${base}/status`, { status, reason: notes || undefined }, 'Status updated')}>Save</Button></>}>
        <div className="space-y-3">
          <Field label="Status"><Select value={status} onChange={(e) => setStatus(e.target.value)}>{LEAD_CAMPAIGN_STATUSES.filter((s) => !['Trial enrolled', 'Won'].includes(s)).map((s) => <option key={s}>{s}</option>)}</Select></Field>
          <Field label="Reason / supporting note" required={CLOSED_LEAD_STATUSES.includes(status)}><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={status === 'Disqualified' ? 'e.g. No response after final call on …' : ''} /></Field>
        </div>
      </Modal>
      <Modal open={kind === 'assign'} onOpenChange={(o) => !o && reset()} title="Reassign lead" footer={<><Button variant="outline" onClick={reset}>Cancel</Button><Button loading={busy} disabled={!owner || notes.trim().length < 3} onClick={() => act(`${base}/assign`, { ownerId: owner, reason: notes }, 'Lead reassigned')}>Reassign</Button></>}>
        <div className="space-y-3"><Field label="New owner"><RefSelect resource="users" value={owner} onChange={setOwner} /></Field><Field label="Reason" required><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} /></Field></div>
      </Modal>
      <Modal open={kind === 'note'} onOpenChange={(o) => !o && reset()} title="Add note" footer={<><Button variant="outline" onClick={reset}>Cancel</Button><Button loading={busy} disabled={!notes.trim()} onClick={() => act(`${base}/contact`, { event: 'note', notes }, 'Note added')}>Save</Button></>}>
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Modal>
    </>
  );
}

/* ------------------------------------------------------------------ trials list */

function TrialsTab({ campaignId }: { campaignId: number }) {
  const nav = useNavigate();
  const [status, setStatus] = useState('');
  const q = useQuery({ queryKey: ['campaign', campaignId, 'trials'], queryFn: () => get<{ data: any[] }>(`/campaigns/${campaignId}/trials`) });
  const rows = (q.data?.data ?? []).filter((r) => !status || (status === 'open' ? !r.status.startsWith('Closed') && r.status !== 'Paid active' : r.status === status));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select className="w-56" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter trials">
          <option value="">All trials</option><option value="open">Open (not paid / closed)</option>
          {['Pending start', 'Trial active', 'Trial completed', 'Decision pending', 'Paid agreement / payment pending', 'Paid active', 'Fallback offer sent', 'Closure review', 'Closed - declined', 'Closed - no response'].map((s) => <option key={s}>{s}</option>)}
        </Select>
        <p className="text-xs text-subtle">Open a qualified applicant in “Applications & leads” and choose “Start trial onboarding” to add a trial.</p>
      </div>
      {q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : (
        <ResponsiveList rows={rows} loading={q.isLoading} onClick={(r) => nav(`/trials/${r.id}`)} empty={<EmptyState title="No trials" body="Trials appear here once a qualified applicant starts onboarding." />}
          desktop={[
            { header: 'Client', cell: (r) => <div><p className="font-medium">{r.lead.name}</p><p className="text-xs text-subtle">{r.referenceNo} · {r.salesOwner ?? '—'}</p></div> },
            { header: 'Status', cell: (r) => <div className="space-y-1"><Badge tone={statusTone(r.status)}>{r.status}</Badge>{r.status === 'Pending start' && <p className="text-[11px] text-subtle">Payment: {r.paymentStatus}</p>}</div> },
            { header: 'Dates', cell: (r) => r.startDate ? <div className="text-xs"><p>Day 1 {fmtDate(r.startDate)}</p><p className="text-subtle">Day 14 {fmtDate(r.day14)} · deadline {fmtDate(r.decisionDeadline)}</p></div> : <span className="text-xs text-subtle">Not scheduled</span> },
            { header: 'Content', cell: (r) => <span className="text-xs tabular">{r.deliveredCount}/{r.deliverableCount} published</span> },
            { header: 'Next step', cell: (r) => r.nextMilestone ? <span className={cn('text-xs', r.nextMilestone.overdue && 'font-medium text-danger')}>{r.nextMilestone.label}<span className="block text-subtle">{fmtDate(r.nextMilestone.dueDate)}</span></span> : <span className="text-xs text-subtle">—</span> },
          ]}
          mobile={(r) => (
            <div className="space-y-1">
              <div className="flex items-start justify-between gap-2"><p className="font-medium">{r.lead.name}</p><Badge tone={statusTone(r.status)}>{r.status}</Badge></div>
              <p className="text-xs text-subtle">{r.referenceNo} · {r.startDate ? `Day 1 ${fmtDate(r.startDate)} · deadline ${fmtDate(r.decisionDeadline)}` : `Payment ${r.paymentStatus}`}</p>
              {r.nextMilestone && <p className={cn('text-xs', r.nextMilestone.overdue && 'font-medium text-danger')}>Next: {r.nextMilestone.label} ({fmtDate(r.nextMilestone.dueDate)})</p>}
            </div>
          )}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ calendar */

function CalendarTab({ campaignId }: { campaignId: number }) {
  const [from, setFrom] = useState(addDays(today(), -7));
  const to = addDays(from, 37);
  const q = useQuery({ queryKey: ['campaign', campaignId, 'calendar', from], queryFn: () => get<{ data: any[] }>(`/campaigns/${campaignId}/calendar`, { from, to }) });
  const groups = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const e of q.data?.data ?? []) m.set(e.date, [...(m.get(e.date) ?? []), e]);
    return [...m.entries()];
  }, [q.data]);
  const icon = (k: string) => (k === 'milestone' ? <Rocket className="h-4 w-4 text-primary" /> : k === 'call' ? <Phone className="h-4 w-4 text-accent" /> : <MessageCircle className="h-4 w-4 text-subtle" />);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => setFrom(addDays(from, -14))}>← Earlier</Button>
        <Button size="sm" variant="outline" onClick={() => setFrom(addDays(today(), -7))}>Today</Button>
        <Button size="sm" variant="outline" onClick={() => setFrom(addDays(from, 14))}>Later →</Button>
        <span className="text-xs text-subtle">{fmtDate(from)} – {fmtDate(to)} · trial milestones, booked calls and outreach due</span>
      </div>
      {q.isLoading ? <Skeleton className="h-64" /> : !groups.length ? <EmptyState icon={<CalendarClock className="h-8 w-8" />} title="Nothing scheduled in this range" /> : (
        <div className="space-y-4">{groups.map(([date, events]) => (
          <section key={date}>
            <h3 className={cn('sticky top-0 z-10 mb-1.5 bg-bg py-1 text-xs font-semibold uppercase tracking-wide', date === today() ? 'text-primary' : 'text-subtle')}>{date === today() ? 'Today · ' : ''}{new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short' }).format(new Date(`${date}T00:00:00Z`))}</h3>
            <div className="space-y-1.5">{events.map((e) => (
              <Link key={e.id} to={e.link} className={cn('flex items-start gap-2.5 rounded-lg border border-border bg-surface p-2.5 text-sm hover:border-primary/40', e.overdue && 'border-l-4 border-l-danger', e.status === 'Done' && 'opacity-60')}>
                <span className="mt-0.5">{icon(e.kind)}</span>
                <span className="min-w-0 flex-1"><span className="block font-medium">{e.subject}</span><span className="block text-xs text-subtle">{e.title}</span></span>
                <span className="shrink-0 text-right text-xs"><Badge tone={e.overdue ? 'danger' : statusTone(e.status)}>{e.overdue ? 'Overdue' : e.status}</Badge>{e.owner && <span className="mt-0.5 block text-subtle">{e.owner}</span>}</span>
              </Link>
            ))}</div>
          </section>
        ))}</div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ packages & scripts */

function ResourcesTab({ campaign }: { campaign: any }) {
  const { me } = useAuth();
  const q = useQuery({ queryKey: ['campaign', campaign.id, 'resources'], queryFn: () => get<{ data: any }>(`/campaigns/${campaign.id}/resources`) });
  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  const d = q.data!.data;
  const groupA = d.packages.filter((p: any) => p.offerGroup === 'A');
  const groupB = d.packages.filter((p: any) => p.offerGroup === 'B');
  const other = d.packages.filter((p: any) => !p.offerGroup);
  return (
    <div className="space-y-5">
      {d.training && <Link to="/training" className="flex items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm hover:bg-primary/10"><GraduationCap className="h-5 w-5 text-primary" /><span className="flex-1"><b>Sales training & scripts</b><span className="block text-xs text-subtle">{d.training.title} — call scripts, objection handling and the trial rules.</span></span><ArrowRight className="h-4 w-4 text-primary" /></Link>}
      <PackageProposals campaignId={campaign.id} />
      {groupA.length > 0 && <PackageGroup title="Package A — full social media management" note="Standard continuation offer. Four-week cycle; Facebook, Instagram, TikTok and ongoing ad management included; client-funded ad spend is separate. Starter is recommended. Present at the information/call stage, Day 7 and Day 12." packages={groupA} />}
      {groupB.length > 0 && <PackageGroup title="Package B — budget-friendly content (fallback)" note="Only after the one-week decision period, for non-converted trial clients — never as an automatic discount. Does NOT include account management, publishing, ad management or reporting unless approved in writing. Always say “Package B” when quoting." packages={groupB} warn />}
      {Object.entries(other.reduce((acc: Record<string, any[]>, p: any) => { (acc[p.serviceCategory || 'Other packages'] ??= []).push(p); return acc; }, {})).map(([cat, list]) => <PackageGroup key={cat} title={cat} packages={list as any[]} />)}
      {!d.packages.length && <Card><p className="text-sm text-subtle">No packages are linked to this campaign yet. A campaign manager can link them under Settings.</p></Card>}
      <Card title="Approved message templates" description="Copy into WhatsApp or email, attach the approved PDFs, then log the send on the lead or trial.">
        <div className="grid gap-3 lg:grid-cols-2">{d.templates.map((t: any) => {
          const text = fillTemplate(t.body, { rep: me?.name });
          return (
            <div key={t.id} className="flex flex-col rounded-lg border border-border p-3">
              <div className="mb-1.5 flex items-center justify-between gap-2"><p className="text-sm font-medium">{t.name}</p><span className="text-[11px] text-subtle">{t.channel} · v{t.version}</span></div>
              <p className="flex-1 whitespace-pre-wrap text-sm text-subtle">{text}</p>
              <Button size="sm" variant="outline" className="mt-2 self-start" onClick={() => copyText(text, 'Template copied')}><ClipboardCopy className="h-4 w-4" />Copy</Button>
            </div>
          );
        })}</div>
      </Card>
      {d.addOns.length > 0 && <Card title="Optional add-ons (suggested fees)" description="Final scope and fees are confirmed in the quotation."><ul className="grid gap-1 text-sm sm:grid-cols-2">{d.addOns.map((a: string) => <li key={a} className="flex justify-between gap-2 border-b border-border py-1"><span>{a.split(':')[0]}</span><span className="shrink-0 text-subtle">{a.split(':').slice(1).join(':')}</span></li>)}</ul></Card>}
    </div>
  );
}
const CYCLE_LABEL: Record<string, string> = { 'one-time': 'one-time', weekly: 'per week', monthly: 'per four-week cycle', quarterly: 'per quarter', yearly: 'per year' };

/** Package brochure PDF and uploaded documents, each with an in-app preview and a download. */
function PackageFiles({ p, onPreview }: { p: any; onPreview: (t: PreviewTarget) => void }) {
  const docs = useQuery({ queryKey: ['files', 'package', p.id], queryFn: () => get<{ data: { id: number; filename: string; mime: string; sizeBytes: number }[] }>('/files', { entityType: 'package', entityId: p.id }), staleTime: 60_000 });
  const fail = (e: unknown) => toast.error((e as Error).message);
  return (
    <div className="mt-3 space-y-1.5 border-t border-border pt-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-subtle">Documents</p>
      <DocumentTile compact featured name="Package brochure" filename="brochure.pdf" mime="application/pdf" meta={`PDF · ${p.code ?? 'formatted for clients'}`}
        onPreview={() => onPreview({ title: `${p.name}${p.code ? ` (${p.code})` : ''} — package brochure`, path: `/packages/${p.id}/pdf`, mime: 'application/pdf' })}
        onDownload={() => download(`/packages/${p.id}/pdf`).catch(fail)} />
      {docs.data?.data.map((f) => (
        <DocumentTile key={f.id} compact name={f.filename} filename={f.filename} mime={f.mime} meta={fileSize(f.sizeBytes)}
          onPreview={() => onPreview({ title: f.filename, path: `/files/${f.id}/download`, query: { inline: 1 }, mime: f.mime })}
          onDownload={() => download(`/files/${f.id}/download`).catch(fail)} />
      ))}
    </div>
  );
}

function PackageGroup({ title, note, packages, warn }: { title: string; note?: string; packages: any[]; warn?: boolean }) {
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  return (
    <Card title={title} description={note} className={cn(warn && 'border-warning/40')}>
      <FilePreview target={preview} onClose={() => setPreview(null)} />
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{packages.map((p) => (
        <div key={p.id} className={cn('flex flex-col rounded-lg border border-border p-3', /recommended/i.test(p.name) && 'border-primary ring-1 ring-primary/30')}>
          <p className="text-sm font-semibold">{p.name}</p>
          {p.code && <p className="text-[11px] text-subtle">{p.code}</p>}
          <p className="mt-1 text-xl font-semibold tabular">{p.priceType === 'From' ? <span className="mr-1 text-xs font-medium text-subtle">From</span> : null}{money(p.price)}</p>
          <p className="text-[11px] text-subtle">{warn ? 'per month' : CYCLE_LABEL[p.billingCycle] ?? 'per four-week cycle'}{p.priceVersion ? ` · price list ${p.priceVersion}` : ''}</p>
          {p.promoLabel && <p className="mt-0.5 text-[11px] font-semibold text-success">{p.promoLabel}</p>}
          <ul className="mt-2 flex-1 space-y-1 text-xs">{String(p.features ?? '').split('\n').filter(Boolean).slice(0, 8).map((f: string) => <li key={f} className="flex gap-1.5"><CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-success" />{f}</li>)}</ul>
          {p.exclusions && <p className="mt-2 line-clamp-3 text-[11px] text-subtle" title={p.exclusions}>Not included: {p.exclusions}</p>}
          <PackageFiles p={p} onPreview={setPreview} />
        </div>
      ))}</div>
    </Card>
  );
}

/* ------------------------------------------------------------------ settings */

function SettingsTab({ campaign }: { campaign: any }) {
  const qc = useQueryClient();
  const full = useQuery({ queryKey: ['r', 'sales-campaigns', campaign.id], queryFn: () => get<{ data: any }>(`/r/sales-campaigns/${campaign.id}`) });
  const links = useQuery({ queryKey: ['campaign', campaign.id, 'resources'], queryFn: () => get<{ data: any }>(`/campaigns/${campaign.id}/resources`) });
  const pkgs = useQuery({ queryKey: ['r', 'packages', 'all'], queryFn: () => get<{ data: any[] }>('/r/packages', { pageSize: 100 }) });
  const [sel, setSel] = useState<Record<number, string> | null>(null);
  const current = sel ?? Object.fromEntries((links.data?.data.packages ?? []).map((p: any) => [p.id, p.offerGroup ?? '-']));
  const [busy, setBusy] = useState(false);
  return (
    <div className="grid gap-4 xl:grid-cols-2">
      <Card title="Campaign details" description="Dates, targets, owner and status. Ending a campaign stops new intake; existing leads, trials and paid work stay actionable.">
        {full.data ? <ResourceForm def={RESOURCE_MAP['sales-campaigns']!} record={full.data.data} onSaved={() => { toast.success('Campaign saved'); qc.invalidateQueries({ queryKey: ['campaign', campaign.id] }); qc.invalidateQueries({ queryKey: ['campaigns'] }); }} /> : <Skeleton className="h-64" />}
      </Card>
      <Card title="Linked packages" description="Packages sales reps see for this campaign. A = standard continuation, B = fallback. Prices are edited in Service Packages; agreed proposals keep their original price.">
        {pkgs.isLoading || links.isLoading ? <Skeleton className="h-48" /> : (
          <div className="space-y-1.5">
            {(pkgs.data?.data ?? []).filter((p) => p.status !== 'Inactive').map((p) => (
              <label key={p.id} className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50">
                <input type="checkbox" checked={p.id in current} onChange={(e) => { const n = { ...current }; if (e.target.checked) n[p.id] = '-'; else delete n[p.id]; setSel(n); }} />
                <span className="flex-1 truncate">{p.name} <span className="text-xs text-subtle">{money(p.price)}</span></span>
                {p.id in current && <Select className="h-8 w-28" value={current[p.id]} onChange={(e) => setSel({ ...current, [p.id]: e.target.value })}><option value="-">No group</option><option value="A">Group A</option><option value="B">Group B</option></Select>}
              </label>
            ))}
            <Button className="mt-2" loading={busy} disabled={!sel} onClick={async () => { setBusy(true); try { await put(`/campaigns/${campaign.id}/packages`, { items: Object.entries(current).map(([id, g]) => ({ packageId: Number(id), offerGroup: g === '-' ? null : g })) }); toast.success('Packages linked'); setSel(null); links.refetch(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } }}>Save package links</Button>
          </div>
        )}
      </Card>
      <Card title="Templates & training" description="Admin-editable and versioned.">
        <div className="flex flex-wrap gap-2">
          <Link to="/r/message-templates"><Button variant="outline" size="sm"><Settings2 className="h-4 w-4" />Message templates</Button></Link>
          <Link to="/r/packages"><Button variant="outline" size="sm"><Settings2 className="h-4 w-4" />Service packages</Button></Link>
          <Link to="/training?tab=team"><Button variant="outline" size="sm"><Users2 className="h-4 w-4" />Sales training</Button></Link>
        </div>
      </Card>
    </div>
  );
}
