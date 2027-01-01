import { createContext, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DndContext, DragEndEvent, DragStartEvent, DragOverlay, useDraggable, useDroppable, MouseSensor, TouchSensor, KeyboardSensor, useSensor, useSensors,
  pointerWithin, rectIntersection, CollisionDetection, Announcements,
} from '@dnd-kit/core';
import {
  AlertTriangle, ArrowRight, CalendarClock, ChevronsLeftRight, ChevronsRightLeft, ExternalLink, GripVertical, LayoutGrid, List, Mail, Megaphone, MessageSquareText, MoreHorizontal, Percent, Phone, Plus,
  Search, Target, TrendingUp, Trophy, Upload, UserX, X, XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { RESOURCE_MAP, COMMUNICATION_LABELS, COMMUNICATION_METHODS, FOLLOW_UP_LABELS, FOLLOW_UP_STATES, followUpState, matchesCommunication } from '@dulan/domain';
import { get, post, Paged } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { usePersistentState } from '@/lib/usePersistentState';
import { CommBadges, FollowUpBadge, recordOutreach } from '@/modules/leads/LeadParts';
import { LostDialog } from '@/modules/sales/LeadSales';
import { IssueList, issuesOf, StageClockBadge } from '@/modules/sales/parts';
import { Badge, Button, Card, DropdownMenu, EmptyState, ErrorState, Field, Input, Kpi, Modal, PageHeader, SearchableSelect, Select, SelectOption, Skeleton, TabsBar, TabPanel, DataTable, statusTone } from '@/components/ui';
import { ResourceForm, RefSelect } from '@/modules/resources/ResourceForm';
import { RecordDeleteButtons } from '@/modules/resources/ResourcePages';
import { FilesPanel } from '@/modules/shared/FilesPanel';
import { ClientServicesPanel } from './clientServices';
import { campaignColor, campaignRowStyle, tint } from '@/lib/campaignColor';
import { cn, money, fmtDate, fmtDateTime, localDay, today, titleCase } from '@/lib/utils';

/* ------------------------------------------------------------------ pipeline board */

const initials = (name?: string) => (name ?? '?').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '?';
const compactMoney = (v: number) => (v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 1000 ? `${Math.round(v / 1000)}k` : String(Math.round(v)));
const stageAccent = (s: any) => (s.isWon ? 'border-t-success' : s.isLost ? 'border-t-danger' : 'border-t-primary');

/** `term` must already be trimmed and lower-case. Used by the toolbar search and each stage's own search. */
const matchesLead = (l: any, term: string) => !term || [l.name, l.referenceNo, l.contactPerson, l.email, l.phone].some((v) => v && String(v).toLowerCase().includes(term));

/** Stages a lead may move to. The server applies the same order and the requirements of each stage. */
const movesFrom = (stage: any, stages: any[]) => stages.filter((s) => s.id !== stage?.id && (!stage?.next || stage.next.includes(s.key)));

/** Which lead is being dragged and from which stage, so every column can react. */
const DragState = createContext<{ leadId: number | null; fromStageId: number | null }>({ leadId: null, fromStageId: null });

/** Prefer the column under the pointer; fall back to overlap (keyboard dragging, gaps between columns). */
const pipelineCollision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : rectIntersection(args);
};

function LeadCardBody({ lead, stage, stages, onMove, dragging }: { lead: any; stage?: any; stages: any[]; onMove?: (lead: any, stageId: number) => void; dragging?: boolean }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const closed = !!stage?.isWon || !!stage?.isLost;
  const prob = lead.winProbability ?? stage?.probability ?? 0;
  const overdue = !closed && followUpState(lead) === 'overdue';
  const color = lead.campaign ? campaignColor(lead.campaign) : null;
  const edge = color ? tint(color, 0.45) : undefined;
  // Same look as the campaign's own card. An overdue lead keeps its red left edge.
  const campaignStyle = color ? {
    borderTopColor: edge, borderRightColor: edge, borderBottomColor: edge, ...(overdue ? {} : { borderLeftColor: edge }),
    backgroundImage: `linear-gradient(135deg, ${tint(color, 0.16)} 0%, ${tint(color, 0.06)} 100%)`,
  } : undefined;
  return (
    <div style={campaignStyle} className={cn('group relative overflow-hidden rounded-lg border border-border bg-surface p-3 pl-4 text-sm shadow-sm transition-[box-shadow,border-color] duration-150 hover:border-primary/40 hover:shadow-md', overdue && 'border-l-4 border-l-danger', dragging && 'rotate-[1.5deg] scale-[1.02] cursor-grabbing border-primary/60 shadow-2xl ring-2 ring-primary/70')}>
      {color && <span className="absolute inset-x-0 top-0 h-1" style={{ backgroundColor: color }} aria-hidden />}
      <GripVertical className={cn('absolute left-0.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle/60 transition-opacity', dragging ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')} aria-hidden />
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link to={`/sales/leads/${lead.id}`} className="block truncate font-medium hover:text-primary hover:underline" onPointerDown={(e) => e.stopPropagation()}>{lead.name}</Link>
          <p className="truncate text-xs text-subtle">{lead.contactPerson ? `${lead.contactPerson} · ` : ''}{lead.referenceNo}</p>
        </div>
        {onMove && (
          <div onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
            <DropdownMenu
              trigger={<button className="rounded p-1 text-subtle opacity-60 hover:bg-muted hover:text-fg group-hover:opacity-100" aria-label={`Actions for ${lead.name}`}><MoreHorizontal className="h-4 w-4" /></button>}
              items={[
                { label: 'Open lead', icon: <ExternalLink className="h-4 w-4" />, onSelect: () => nav(`/sales/leads/${lead.id}`) },
                ...(lead.phone ? [{ label: `Call ${lead.phone}`, icon: <Phone className="h-4 w-4" />, onSelect: () => { window.location.href = `tel:${lead.phone}`; } }] : []),
                ...(lead.email ? [{ label: 'Send email', icon: <Mail className="h-4 w-4" />, onSelect: () => { window.location.href = `mailto:${lead.email}`; } }] : []),
                'sep' as const,
                ...COMMUNICATION_METHODS.map((m) => ({ label: `Record: ${COMMUNICATION_LABELS[m].sent}`, icon: <MessageSquareText className="h-4 w-4" />, onSelect: () => { void recordOutreach(`/sales/leads/${lead.id}`, m).then(() => qc.invalidateQueries({ queryKey: ['pipeline'] })).catch((e: Error) => toast.error(e.message)); } })),
                'sep' as const,
                ...movesFrom(stage, stages).map((s) => ({ label: `Move to ${s.name}`, icon: <ArrowRight className={cn('h-4 w-4', s.isWon && 'text-success', s.isLost && 'text-danger')} />, danger: !!s.isLost, onSelect: () => onMove(lead, s.id) })),
              ]}
            />
          </div>
        )}
      </div>
      {lead.campaign && <p className="mt-1 flex items-center gap-1 truncate text-xs font-medium" title={`Campaign: ${lead.campaign.name}`}><Megaphone className="h-3 w-3 shrink-0" style={{ color: color! }} aria-hidden /><span className="truncate">{lead.campaign.name}</span></p>}
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="font-semibold tabular">{lead.budget ? money(lead.budget) : <span className="font-normal text-subtle">No value</span>}</span>
        {!stage?.isWon && !stage?.isLost && <span className="text-xs text-subtle" title="Chance of winning">{prob}%</span>}
      </div>
      {(lead.contactState || ['approaching', 'exceeded'].includes(lead.clock?.state)) && <div className="mt-2 flex flex-wrap items-center gap-1">{lead.contactState && <Badge>{lead.contactState}</Badge>}<StageClockBadge clock={lead.clock} /></div>}
      <div className="mt-2 flex items-center justify-between gap-2 text-xs">
        <FollowUpBadge lead={lead} closed={closed} />
        <CommBadges comm={lead.comm} />
      </div>
      <div className="mt-2 flex items-center gap-1.5 text-xs text-subtle">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-semibold text-primary" title={lead.owner?.name ?? 'Unassigned'}>{lead.owner ? initials(lead.owner.name) : '—'}</span>
        <span className="truncate">{lead.owner?.name ?? 'Unassigned'}</span>
        {lead.priority && <span className="ml-auto shrink-0"><Badge tone={lead.priority === 'High' ? 'danger' : lead.priority === 'Medium' ? 'warning' : 'neutral'}>{lead.priority}</Badge></span>}
      </div>
    </div>
  );
}

function LeadCard({ lead, stage, stages, onMove }: { lead: any; stage: any; stages: any[]; onMove: (lead: any, stageId: number) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: lead.id, data: { stageId: lead.stageId } });
  return (
    <div ref={setNodeRef} {...listeners} {...attributes} aria-roledescription="Draggable lead" className={cn('relative cursor-grab touch-manipulation select-none rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-primary', isDragging && 'cursor-grabbing')}>
      {/* Keep the card's space while it is being dragged, shown as a dashed placeholder. */}
      <div className={cn(isDragging && 'invisible')}><LeadCardBody lead={lead} stage={stage} stages={stages} onMove={onMove} /></div>
      {isDragging && <div className="absolute inset-0 rounded-lg border-2 border-dashed border-primary/40 bg-primary/5" aria-hidden />}
    </div>
  );
}

function StageColumn({ stage, leads: stageLeads, stages, onMove, collapsed, onToggle }: { stage: any; leads: any[]; stages: any[]; onMove: (lead: any, stageId: number) => void; collapsed: boolean; onToggle: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `stage-${stage.id}`, data: { stageName: stage.name } });
  const drag = useContext(DragState);
  const dragging = drag.leadId !== null;
  const isSource = dragging && drag.fromStageId === stage.id;
  const target = isOver && !isSource; // a real move will happen if dropped here
  const [search, setSearch] = useState('');
  const term = search.trim().toLowerCase();
  const leads = stageLeads.filter((l) => matchesLead(l, term));
  const total = leads.reduce((a, l) => a + Number(l.budget ?? 0), 0);
  if (collapsed) {
    return (
      <button ref={setNodeRef} onClick={onToggle} className={cn('flex h-full w-11 shrink-0 flex-col items-center gap-2 rounded-lg border-t-4 bg-muted/60 py-3 text-xs font-semibold text-subtle transition-all duration-150 hover:bg-muted', stageAccent(stage), dragging && !isSource && 'outline-dashed outline-2 outline-offset-[-2px] outline-primary/30', target && 'bg-primary/10 text-primary outline outline-primary')} aria-label={`Expand ${stage.name} (${stageLeads.length})`}>
        <ChevronsLeftRight className="h-4 w-4" aria-hidden />
        <span className="rounded-full bg-surface px-1.5">{stageLeads.length}</span>
        <span className="[writing-mode:vertical-rl]">{stage.name}</span>
      </button>
    );
  }
  return (
    <div ref={setNodeRef} className={cn('flex h-full w-72 shrink-0 flex-col rounded-lg border-t-4 bg-muted/60 transition-all duration-150', stageAccent(stage), dragging && !isSource && 'outline-dashed outline-2 outline-offset-[-2px] outline-primary/25', target && 'bg-primary/[0.07] outline outline-primary shadow-inner')} aria-label={`${stage.name} column`}>
      <div className="flex items-start justify-between gap-2 px-3 pb-2 pt-2.5">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-semibold">
            {stage.isWon && <Trophy className="h-3.5 w-3.5 text-success" aria-hidden />}{stage.isLost && <XCircle className="h-3.5 w-3.5 text-danger" aria-hidden />}
            <span className="truncate">{stage.name}</span>
            <span className="rounded-full bg-surface px-1.5 text-xs font-medium text-subtle">{term ? `${leads.length} of ${stageLeads.length}` : leads.length}</span>
          </p>
          <p className="text-xs text-subtle">{total ? `LKR ${compactMoney(total)}` : 'No value'}{!stage.isWon && !stage.isLost && ` · ${stage.probability}% likely`}</p>
        </div>
        <button onClick={onToggle} className="rounded p-1 text-subtle hover:bg-surface hover:text-fg" aria-label={`Collapse ${stage.name}`} title="Collapse column"><ChevronsRightLeft className="h-4 w-4" /></button>
      </div>
      <div className="relative px-2 pb-2">
        <Search className="pointer-events-none absolute left-4 top-2 h-4 w-4 text-subtle" aria-hidden />
        <Input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setSearch(''); }} placeholder="Search this stage…" className="h-8 px-8 text-xs" aria-label={`Search in ${stage.name}`} />
        {search && <button type="button" onClick={() => setSearch('')} className="absolute right-3.5 top-1.5 rounded p-0.5 text-subtle hover:bg-muted hover:text-fg" aria-label={`Clear search in ${stage.name}`}><X className="h-4 w-4" /></button>}
      </div>
      <div className="scrollbar-thin min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-2">
        {target && <div className="flex items-center justify-center gap-1.5 rounded-lg border-2 border-dashed border-primary bg-surface/70 px-3 py-3 text-xs font-medium text-primary"><ArrowRight className="h-3.5 w-3.5" aria-hidden />Move to {stage.name}</div>}
        {leads.map((l) => <LeadCard key={l.id} lead={l} stage={stage} stages={stages} onMove={onMove} />)}
        {!leads.length && !target && <div className="rounded-lg border-2 border-dashed border-border px-3 py-6 text-center text-xs text-subtle">{dragging && !isSource ? 'Drop here' : term && stageLeads.length ? 'No matching deals' : 'No deals in this stage'}</div>}
      </div>
    </div>
  );
}

/** CSV lead import: upload → preview with duplicate flags → confirm (only "new" rows are created). */
function LeadImportModal({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [preview, setPreview] = useState<{ token: string; rows: any[]; summary: { total: number; new: number; duplicates: number; errors: number } } | null>(null);
  const [busy, setBusy] = useState(false);
  const close = (o: boolean) => { if (!o) setPreview(null); onOpenChange(o); };
  async function upload(file: File) {
    const fd = new FormData();
    fd.append('file', file);
    setBusy(true);
    try { setPreview((await post<{ data: NonNullable<typeof preview> }>('/sales/leads/import/preview', fd)).data); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }
  async function confirm() {
    if (!preview) return;
    setBusy(true);
    try {
      const r = await post<{ data: { created: number } }>('/sales/leads/import/confirm', { token: preview.token });
      toast.success(`${r.data.created} lead(s) imported.`);
      qc.invalidateQueries({ queryKey: ['pipeline'] });
      close(false);
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  }
  const tone = (st: string) => (st === 'new' ? 'success' : st === 'error' ? 'danger' : 'warning');
  return (
    <Modal open={open} onOpenChange={close} wide title="Import leads from CSV" description="Columns: name (required), contact, phone, email, source, notes. Up to 1,000 rows. Duplicates of existing leads are skipped."
      footer={preview ? <><Button variant="outline" onClick={() => setPreview(null)}>Choose another file</Button><Button loading={busy} disabled={!preview.summary.new} onClick={confirm}>Import {preview.summary.new} new lead(s)</Button></> : undefined}>
      {!preview ? (
        <Field label="CSV file"><Input type="file" accept=".csv,text/csv" disabled={busy} onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} /></Field>
      ) : (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-4"><Kpi label="Rows" value={preview.summary.total} /><Kpi label="New" value={preview.summary.new} tone="success" /><Kpi label="Duplicates" value={preview.summary.duplicates} tone="warning" /><Kpi label="Errors" value={preview.summary.errors} tone="danger" /></div>
          <div className="max-h-80 overflow-y-auto">
            <DataTable rows={preview.rows.map((r) => ({ ...r, id: r.line }))} columns={[
              { key: 'line', header: 'Line' },
              { key: 'name', header: 'Name' },
              { key: 'email', header: 'Email', cell: (r: any) => r.email ?? '—' },
              { key: 'phone', header: 'Phone', cell: (r: any) => r.phone ?? '—' },
              { key: 'status', header: 'Result', cell: (r: any) => <Badge tone={tone(r.status)}>{r.error ?? titleCase(String(r.status).replace(/_/g, ' '))}</Badge> },
            ]} />
          </div>
        </div>
      )}
    </Modal>
  );
}

const NO_FILTERS = { q: '', campaign: 'all', owner: 'all', stage: 'all', followUp: 'all', comm: 'all', priority: 'all', source: 'all', from: '', to: '' };
const FilterSelect = ({ label, value, onChange, options, all }: { label: string; value: string; onChange: (v: string) => void; options: SelectOption[]; all: string }) => (
  <div className="w-48" role="group" aria-label={label}><SearchableSelect value={value === 'all' ? '' : value} onChange={(v) => onChange(v || 'all')} options={options} placeholder={all} searchPlaceholder={`Search ${label.toLowerCase()}…`} /></div>
);

type PipelineData = { data: { stages: any[]; leads: any[] }; metrics: any };

export function PipelinePage() {
  const qc = useQueryClient();
  const nav = useNavigate();
  const { can, me } = useAuth();
  const q = useQuery({ queryKey: ['pipeline'], queryFn: () => get<PipelineData>('/sales/pipeline') });
  // Mouse: start after a small move so clicks still open the lead. Touch: press and hold briefly,
  // so a normal swipe still scrolls the board on phones and tablets.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const [lost, setLost] = useState<{ lead: any; stageId: number } | null>(null);
  const [won, setWon] = useState<any>(null);
  const [blocked, setBlocked] = useState<{ lead: any; stage: string; issues: string[] } | null>(null);
  const [importing, setImporting] = useState(false);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [view, setView] = useState<'board' | 'list'>(() => (localStorage.getItem('pipeline.view') as 'list') ?? 'board');
  const [f, setF] = usePersistentState('pipeline', NO_FILTERS);
  const patch = (next: Partial<typeof NO_FILTERS>) => setF((x) => ({ ...x, ...next }));
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set(JSON.parse(localStorage.getItem('pipeline.collapsed') ?? '[]') as number[]));

  const switchView = (v: 'board' | 'list') => { setView(v); localStorage.setItem('pipeline.view', v); };
  const toggleCollapse = (id: number) => setCollapsed((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); localStorage.setItem('pipeline.collapsed', JSON.stringify([...n])); return n; });

  /** Move instantly on screen, then save; roll back if the server refuses. */
  async function move(leadId: number, stageId: number) {
    const prev = qc.getQueryData<PipelineData>(['pipeline']);
    const stage = prev?.data.stages.find((s) => s.id === stageId);
    if (prev) qc.setQueryData<PipelineData>(['pipeline'], { ...prev, data: { ...prev.data, leads: prev.data.leads.map((l) => (l.id === leadId ? { ...l, stageId } : l)) } });
    try {
      await post(`/sales/leads/${leadId}/stage`, { stageId });
      toast.success(`Moved to ${stage?.name ?? 'stage'}`);
    } catch (e) {
      if (prev) qc.setQueryData(['pipeline'], prev);
      setBlocked({ lead: prev?.data.leads.find((l) => l.id === leadId), stage: stage?.name ?? 'the stage', issues: issuesOf(e) });
    } finally {
      qc.invalidateQueries({ queryKey: ['pipeline'] });
    }
  }
  function requestMove(lead: any, stageId: number) {
    const stage = q.data?.data.stages.find((s) => s.id === stageId);
    if (!stage || lead.stageId === stageId) return;
    const from = q.data?.data.stages.find((s) => s.id === lead.stageId);
    if (!movesFrom(from, [stage]).length) return setBlocked({ lead, stage: stage.name, issues: [from?.isWon || from?.isLost ? 'This lead is closed. A manager can correct it from the lead page.' : `A lead in ${from?.name} cannot move directly to ${stage.name}.`] });
    if (stage.isWon) return setWon(lead);
    if (stage.isLost) return setLost({ lead, stageId });
    void move(lead.id, stageId);
  }
  const stageName = (id?: string | number) => q.data?.data.stages.find((s) => `stage-${s.id}` === String(id))?.name ?? 'a stage';
  const leadName = (id: string | number) => q.data?.data.leads.find((l) => l.id === Number(id))?.name ?? 'Lead';
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${leadName(active.id)}. Use the arrow keys to choose a stage, Space to drop, Escape to cancel.`,
    onDragOver: ({ active, over }) => (over ? `${leadName(active.id)} is over ${stageName(over.id)}.` : `${leadName(active.id)} is not over a stage.`),
    onDragEnd: ({ active, over }) => (over ? `${leadName(active.id)} dropped on ${stageName(over.id)}.` : `${leadName(active.id)} dropped. No change.`),
    onDragCancel: ({ active }) => `Moving ${leadName(active.id)} was cancelled.`,
  };
  function onDragEnd(e: DragEndEvent) {
    setActiveId(null);
    if (!e.over) return;
    const stageId = Number(String(e.over.id).replace('stage-', ''));
    const lead = q.data?.data.leads.find((l) => l.id === e.active.id);
    if (lead) requestMove(lead, stageId);
  }

  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return <div className="space-y-3"><Skeleton className="h-12" /><div className="grid gap-3 sm:grid-cols-5">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-24" />)}</div><div className="flex gap-3">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-96 w-72" />)}</div></div>;

  const { stages, leads } = q.data.data;
  const m = q.data.metrics;
  const stageOf = (l: any) => stages.find((s) => s.id === l.stageId);
  const isClosed = (l: any) => { const s = stageOf(l); return !!s && (s.isWon || s.isLost); };
  // Overdue and upcoming dates only matter while the deal is open.
  const stateOf = (l: any) => { const st = followUpState(l); return isClosed(l) && ['overdue', 'today', 'upcoming'].includes(st) ? null : st; };
  const count = (list: any[], of: (l: any) => { id: number; name: string } | null) => { const m = new Map<number, { name: string; n: number }>(); for (const l of list) { const x = of(l); if (x) m.set(x.id, { name: x.name, n: (m.get(x.id)?.n ?? 0) + 1 }); } return [...m].sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, v]) => ({ value: String(id), label: `${v.name} (${v.n})` })); };
  const keep = (options: SelectOption[], value: string) => (value === 'all' || options.some((o) => o.value === value) ? options : [...options, { value, label: 'Saved choice (0)' }]);
  const campaignOptions = keep([{ value: 'none', label: `No campaign (${leads.filter((l) => !l.campaign).length})` }, ...count(leads, (l) => l.campaign)], f.campaign);
  const ownerOptions = keep([{ value: 'me', label: 'My leads' }, { value: 'none', label: `Unassigned (${leads.filter((l) => !l.owner).length})` }, ...count(leads, (l) => l.owner)], f.owner);
  const sources = [...new Set([...leads.map((l) => l.source).filter(Boolean), ...(f.source === 'all' ? [] : [f.source])])].sort() as string[];
  const term = f.q.trim().toLowerCase();
  const added = (l: any) => localDay(l.createdAt);
  const filtered = leads.filter((l) =>
    matchesLead(l, term) &&
    (f.campaign === 'all' || (f.campaign === 'none' ? !l.campaign : String(l.campaign?.id) === f.campaign)) &&
    (f.owner === 'all' || (f.owner === 'me' ? l.owner?.id === me?.id : f.owner === 'none' ? !l.owner : String(l.owner?.id) === f.owner)) &&
    (f.stage === 'all' || String(l.stageId) === f.stage) && (f.source === 'all' || l.source === f.source) &&
    (f.priority === 'all' || (f.priority === 'none' ? !l.priority : l.priority === f.priority)) &&
    (f.followUp === 'all' || stateOf(l) === f.followUp) && (!l.comm || matchesCommunication(l.comm, f.comm)) &&
    (!f.from || added(l) >= f.from) && (!f.to || added(l) <= f.to));
  const openLeads = leads.filter((l) => { const s = stageOf(l); return s && !s.isWon && !s.isLost; });
  const totalOpen = openLeads.reduce((a, l) => a + Number(l.budget ?? 0), 0);
  const overdueCount = openLeads.filter((l) => stateOf(l) === 'overdue').length;
  const dueToday = openLeads.filter((l) => stateOf(l) === 'today').length;
  const overdueOnly = f.followUp === 'overdue';
  const filtersActive = (Object.keys(NO_FILTERS) as (keyof typeof NO_FILTERS)[]).some((k) => f[k] !== NO_FILTERS[k]);
  const clearFilters = () => setF(NO_FILTERS);
  const activeLead = activeId !== null ? leads.find((l) => l.id === activeId) : null;

  return (
    <div className="flex h-full flex-col gap-4">
      <PageHeader
        title="Sales pipeline"
        description="Track every deal from first contact to signed client. Drag a card or use its ⋯ menu to move it."
        actions={<>
          {can('leads.import') && <Button variant="outline" onClick={() => setImporting(true)}><Upload className="h-4 w-4" aria-hidden />Import CSV</Button>}
          {can('leads.create') && <Link to="/r/leads?new=1"><Button><Plus className="h-4 w-4" aria-hidden />New lead</Button></Link>}
        </>}
      />
      <LeadImportModal open={importing} onOpenChange={setImporting} />

      {/* Headline figures */}
      <div className="stagger-children grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Kpi icon={<Target />} label="Open deals" value={m.openLeads} hint={`LKR ${compactMoney(totalOpen)} total value`} info="Leads that are not yet won or lost." />
        <Kpi icon={<TrendingUp />} label="Expected revenue" value={money(m.weightedValue)} hint="Value × chance of winning" info="Each open deal's value multiplied by its win probability, then added up." />
        <Kpi icon={<Trophy />} label="Won / lost" value={<><span className="text-success">{m.won}</span><span className="text-subtle"> / </span><span className="text-danger">{m.lost}</span></>} hint="All time" />
        <Kpi icon={<Percent />} label="Win rate" value={m.conversionPct === null ? '—' : `${m.conversionPct}%`} tone={m.conversionPct !== null && m.conversionPct >= 30 ? 'success' : undefined} hint="Won out of all closed deals" />
        <Kpi icon={<CalendarClock />} label="Follow-ups overdue" value={overdueCount} tone={overdueCount ? 'danger' : 'success'} hint={dueToday ? `${dueToday} due today` : overdueCount ? 'Click to show them' : 'All on time'} onClick={overdueCount ? () => patch({ followUp: 'overdue' }) : undefined} />
      </div>

      {/* Toolbar */}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2">
        <div className="relative min-w-[200px] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input value={f.q} onChange={(e) => patch({ q: e.target.value })} placeholder="Search name, contact, ref…" className="pl-8" aria-label="Search leads" />
        </div>
        <FilterSelect label="Campaign" value={f.campaign} onChange={(campaign) => patch({ campaign })} options={campaignOptions} all={`All campaigns (${leads.length})`} />
        <FilterSelect label="Assigned employee" value={f.owner} onChange={(owner) => patch({ owner })} options={ownerOptions} all="All employees" />
        <Select value={f.stage} onChange={(e) => patch({ stage: e.target.value })} className="w-auto" aria-label="Lead status"><option value="all">All statuses</option>{stages.map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}</Select>
        <Select value={f.followUp} onChange={(e) => patch({ followUp: e.target.value })} className="w-auto" aria-label="Follow-up status"><option value="all">All follow-ups</option>{FOLLOW_UP_STATES.map((s) => <option key={s} value={s}>{FOLLOW_UP_LABELS[s]}</option>)}</Select>
        <Select value={f.comm} onChange={(e) => patch({ comm: e.target.value })} className="w-auto" aria-label="Communication status"><option value="all">All communication</option>{COMMUNICATION_METHODS.map((m) => <option key={m} value={m}>{COMMUNICATION_LABELS[m].sent}</option>)}{COMMUNICATION_METHODS.map((m) => <option key={`no_${m}`} value={`no_${m}`}>No {COMMUNICATION_LABELS[m].short} recorded</option>)}<option value="none">Nothing recorded</option></Select>
        <Select value={f.priority} onChange={(e) => patch({ priority: e.target.value })} className="w-auto" aria-label="Priority"><option value="all">All priorities</option>{['High', 'Medium', 'Low'].map((x) => <option key={x}>{x}</option>)}<option value="none">No priority</option></Select>
        {sources.length > 0 && <Select value={f.source} onChange={(e) => patch({ source: e.target.value })} className="w-auto" aria-label="Source"><option value="all">All sources</option>{sources.map((s) => <option key={s} value={s}>{s}</option>)}</Select>}
        <span className="flex items-center gap-1 text-xs text-subtle">Added<Input type="date" value={f.from} max={f.to || undefined} onChange={(e) => patch({ from: e.target.value })} className="w-auto" aria-label="Added from" />–<Input type="date" value={f.to} min={f.from || undefined} onChange={(e) => patch({ to: e.target.value })} className="w-auto" aria-label="Added to" /></span>
        <Button variant={overdueOnly ? 'secondary' : 'ghost'} size="sm" onClick={() => patch({ followUp: overdueOnly ? 'all' : 'overdue' })} aria-pressed={overdueOnly}><AlertTriangle className={cn('h-4 w-4', overdueOnly && 'text-danger')} aria-hidden />Overdue follow-ups</Button>
        <Button variant={f.owner === 'none' ? 'secondary' : 'ghost'} size="sm" onClick={() => patch({ owner: f.owner === 'none' ? 'all' : 'none' })} aria-pressed={f.owner === 'none'}><UserX className="h-4 w-4" aria-hidden />Unassigned</Button>
        {filtersActive && <Button variant="ghost" size="sm" onClick={clearFilters}><X className="h-4 w-4" aria-hidden />Reset filters</Button>}
        <div className="ml-auto flex items-center gap-2">
          {filtersActive && <span className="text-xs text-subtle">{filtered.length} of {leads.length} leads</span>}
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5" role="group" aria-label="View">
            {([['board', 'Board', LayoutGrid], ['list', 'List', List]] as const).map(([k, label, Icon]) => (
              <button key={k} onClick={() => switchView(k)} aria-pressed={view === k} className={cn('inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors', view === k ? 'bg-surface text-fg shadow-sm' : 'text-subtle hover:text-fg')}><Icon className="h-3.5 w-3.5" aria-hidden />{label}</button>
            ))}
          </div>
        </div>
      </div>

      {!leads.length ? (
        <Card><EmptyState icon={<Target className="h-8 w-8" />} title="Your pipeline is empty" body="Add your first lead or import a list from a spreadsheet to start tracking deals." action={<div className="flex gap-2">{can('leads.import') && <Button variant="outline" onClick={() => setImporting(true)}>Import CSV</Button>}{can('leads.create') && <Link to="/r/leads?new=1"><Button>New lead</Button></Link>}</div>} /></Card>
      ) : view === 'board' ? (
        <DndContext sensors={sensors} collisionDetection={pipelineCollision} accessibility={{ announcements }}
          onDragStart={(e: DragStartEvent) => setActiveId(Number(e.active.id))} onDragCancel={() => setActiveId(null)} onDragEnd={onDragEnd}>
          <DragState.Provider value={{ leadId: activeId, fromStageId: activeLead?.stageId ?? null }}>
            {/* Fixed board height: columns scroll on their own instead of stretching the page. */}
            <div className={cn('scrollbar-thin flex h-[calc(100vh-19rem)] min-h-[460px] gap-3 overflow-x-auto pb-2', activeId !== null && 'cursor-grabbing select-none')}>
              {stages.filter((s) => s.main !== false || leads.some((l) => l.stageId === s.id)).map((s) => <StageColumn key={s.id} stage={s} stages={stages} onMove={requestMove} collapsed={collapsed.has(s.id)} onToggle={() => toggleCollapse(s.id)} leads={filtered.filter((l) => l.stageId === s.id)} />)}
            </div>
          </DragState.Provider>
          {/* Rendered on <body> so no transformed ancestor can offset the preview from the pointer.
              17rem = column width (18rem) minus its padding, so the preview matches the card exactly. */}
          {createPortal(
            <DragOverlay dropAnimation={null} zIndex={60}>{activeLead ? <div className="w-[17rem]"><LeadCardBody lead={activeLead} stage={stageOf(activeLead)} stages={stages} dragging /></div> : null}</DragOverlay>,
            document.body,
          )}
        </DndContext>
      ) : (
        <DataTable
          rows={[...filtered].sort((a, b) => (stageOf(a)?.position ?? 0) - (stageOf(b)?.position ?? 0) || Number(b.budget ?? 0) - Number(a.budget ?? 0))}
          onRowClick={(l: any) => nav(`/sales/leads/${l.id}`)}
          rowStyle={(l: any) => (l.campaign ? campaignRowStyle(campaignColor(l.campaign)) : undefined)}
          empty={<EmptyState title="No leads match these filters" action={<Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>} />}
          columns={[
            { key: 'name', header: 'Lead', cell: (l: any) => <div className="min-w-0"><p className="truncate font-medium">{l.name}</p><p className="truncate text-xs text-subtle">{l.contactPerson ? `${l.contactPerson} · ` : ''}{l.referenceNo}</p></div> },
            { key: 'stage', header: 'Stage', cell: (l: any) => (
              <span onClick={(e) => e.stopPropagation()}>
                <Select value={l.stageId} onChange={(e) => requestMove(l, Number(e.target.value))} className="h-8 w-auto py-0 text-xs" aria-label={`Stage for ${l.name}`}>
                  {stages.filter((s) => s.id === l.stageId || movesFrom(stageOf(l), [s]).length).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </span>
            ) },
            { key: 'budget', header: 'Value', align: 'right', cell: (l: any) => <span className="font-medium tabular">{l.budget ? money(l.budget) : '—'}</span> },
            { key: 'prob', header: 'Chance', align: 'right', cell: (l: any) => { const s = stageOf(l); return s?.isWon || s?.isLost ? <Badge tone={s.isWon ? 'success' : 'danger'}>{s.isWon ? 'Won' : 'Lost'}</Badge> : <span className="tabular text-subtle">{l.winProbability ?? s?.probability ?? 0}%</span>; } },
            { key: 'followup', header: 'Next follow-up', cell: (l: any) => <FollowUpBadge lead={l} closed={isClosed(l)} /> },
            { key: 'campaign', header: 'Campaign', cell: (l: any) => l.campaign?.name ?? <span className="text-subtle">No campaign</span> },
            { key: 'comm', header: 'Outreach', cell: (l: any) => <CommBadges comm={l.comm} /> },
            { key: 'owner', header: 'Owner', cell: (l: any) => l.owner?.name ?? <span className="text-subtle">Unassigned</span> },
            { key: 'source', header: 'Source', cell: (l: any) => l.source ?? <span className="text-subtle">—</span> },
            { key: 'contact', header: '', cell: (l: any) => (
              <span className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                {l.phone && <a href={`tel:${l.phone}`} className="rounded p-1.5 text-subtle hover:bg-muted hover:text-fg" aria-label={`Call ${l.name}`} title={l.phone}><Phone className="h-4 w-4" /></a>}
                {l.email && <a href={`mailto:${l.email}`} className="rounded p-1.5 text-subtle hover:bg-muted hover:text-fg" aria-label={`Email ${l.name}`} title={l.email}><Mail className="h-4 w-4" /></a>}
              </span>
            ) },
          ]}
        />
      )}

      <LostDialog open={!!lost} onOpenChange={(o) => !o && setLost(null)} lead={lost?.lead ?? null} onDone={() => { setLost(null); qc.invalidateQueries({ queryKey: ['pipeline'] }); }} />
      <Modal open={!!blocked} onOpenChange={(o) => !o && setBlocked(null)} title={`${blocked?.lead?.name ?? 'Lead'} stays where it is`} footer={<><Button variant="outline" onClick={() => setBlocked(null)}>Close</Button>{blocked?.lead && <Button onClick={() => { const id = blocked.lead.id; setBlocked(null); nav(`/sales/leads/${id}`); }}>Open lead</Button>}</>}>
        <IssueList issues={blocked?.issues ?? []} title={`Needed for ${blocked?.stage ?? ''}`} />
      </Modal>
      <Modal open={!!won} onOpenChange={(o) => !o && setWon(null)} title="Great — a won deal!" description={won ? `To mark ${won.name} as won, convert it from the lead page. This creates the client, project and billing in one step.` : undefined}
        footer={<><Button variant="outline" onClick={() => setWon(null)}>Not now</Button><Button onClick={() => { const id = won.id; setWon(null); nav(`/sales/leads/${id}`); }}><Trophy className="h-4 w-4" aria-hidden />Open lead to convert</Button></>}>
        <p className="text-sm text-subtle">You'll find the <span className="font-medium text-fg">Convert won deal</span> button at the top of the lead page.</p>
      </Modal>
    </div>
  );
}

export function LeadDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const qc = useQueryClient();
  const nav = useNavigate();
  const lead = useQuery({ queryKey: ['r', 'leads', 'one', id], queryFn: () => get<{ data: any }>(`/r/leads/${id}`) });
  const [tab, setTab] = useState('details');
  const [note, setNote] = useState({ kind: 'call', body: '', nextFollowUpAt: '' });
  const [convert, setConvert] = useState(false);
  if (lead.isLoading) return <Skeleton className="h-96" />;
  if (lead.isError) return <ErrorState error={lead.error} />;
  const l = lead.data!.data;
  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader title={l.name} description={`${l.referenceNo} · ${l.contactPerson ?? ''} ${l.phone ?? ''}`} breadcrumbs={<Link to="/r/leads" className="text-xs text-subtle hover:underline">Leads</Link>}
        actions={<>{l.clientId ? <Link to={`/clients/${l.clientId}`}><Button variant="outline">Open client</Button></Link> : can('sales.deals.manage') && <Button onClick={() => setConvert(true)}>Convert won deal</Button>}</>} />
      <TabsBar value={tab} onChange={setTab} tabs={[{ value: 'details', label: 'Details' }, { value: 'activity', label: 'Calls & follow-ups' }, { value: 'files', label: 'Files' }]}>
        <TabPanel value="details"><Card><ResourceForm def={RESOURCE_MAP.leads} record={l} onSaved={() => qc.invalidateQueries({ queryKey: ['r', 'leads'] })} /></Card></TabPanel>
        <TabPanel value="activity">
          <Card title="Log an interaction">
            <form className="grid gap-3 sm:grid-cols-4" onSubmit={async (e) => { e.preventDefault(); await post(`/sales/leads/${id}/activities`, { ...note, nextFollowUpAt: note.nextFollowUpAt ? new Date(`${note.nextFollowUpAt}T09:00:00+05:30`).toISOString() : undefined }); toast.success('Logged'); setNote({ kind: 'call', body: '', nextFollowUpAt: '' }); qc.invalidateQueries({ queryKey: ['lead-activity', id] }); }}>
              <Select value={note.kind} onChange={(e) => setNote({ ...note, kind: e.target.value })} aria-label="Type">{['call', 'meeting', 'email', 'whatsapp', 'note'].map((k) => <option key={k}>{k}</option>)}</Select>
              <Input className="sm:col-span-2" placeholder="What happened?" value={note.body} onChange={(e) => setNote({ ...note, body: e.target.value })} />
              <Input type="date" aria-label="Next follow-up" value={note.nextFollowUpAt} onChange={(e) => setNote({ ...note, nextFollowUpAt: e.target.value })} />
              <div className="sm:col-span-4"><Button type="submit" disabled={!note.body.trim()}>Save</Button></div>
            </form>
          </Card>
          <div className="mt-4"><LeadTimeline leadId={Number(id)} /></div>
        </TabPanel>
        <TabPanel value="files"><Card><FilesPanel entityType="lead" entityId={Number(id)} /></Card></TabPanel>
      </TabsBar>
      <ConvertDialog open={convert} onOpenChange={setConvert} lead={l} onDone={(r) => nav(`/projects/${r.projectId}`)} />
    </div>
  );
}

function LeadTimeline({ leadId }: { leadId: number }) {
  const q = useQuery({ queryKey: ['lead-activity', String(leadId)], queryFn: () => get<{ data: { id: string; at: string; kind: string; body: string; user: string }[] }>(`/sales/leads/${leadId}/activities`) });
  if (q.isLoading) return <Skeleton className="h-32" />;
  if (!q.data?.data.length) return <EmptyState title="No interactions recorded yet" />;
  return <Card title="History"><ol className="space-y-2">{q.data.data.map((a) => <li key={a.id} className="border-l-2 border-border pl-3 text-sm"><span className="text-xs text-subtle">{fmtDateTime(a.at)} · {a.user} · {a.kind}</span><p className="whitespace-pre-line">{a.body}</p></li>)}</ol></Card>;
}

export function ConvertDialog({ open, onOpenChange, lead, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; lead: any; onDone: (r: { projectId: number }) => void }) {
  const templates = useQuery({ queryKey: ['templates'], queryFn: () => get<Paged<any>>('/r/project-templates'), enabled: open });
  const [f, setF] = useState({ packageId: lead.packageId as number | null, price: lead.budget ? String(Number(lead.budget)) : '', billingCycle: 'monthly', startDate: today(), projectType: 'social_media', templateId: null as number | null, managerId: null as number | null });
  const [rows, setRows] = useState([{ label: 'Advance', dueDate: today(), percent: 40 }, { label: 'Second instalment', dueDate: today(), percent: 30 }, { label: 'Final instalment', dueDate: today(), percent: 30 }]);
  const [plan, setPlan] = useState(true);
  const [busy, setBusy] = useState(false);
  return (
    <Modal open={open} onOpenChange={onOpenChange} wide title="Convert won deal" description="Creates the client, package subscription, project (from template) and billing schedule in one step." footer={<Button loading={busy} onClick={async () => {
      setBusy(true);
      try { const r = await post<{ data: { projectId: number; awaitingPayment: boolean } }>(`/sales/leads/${lead.id}/convert`, { ...f, templateId: f.templateId ?? undefined, managerId: f.managerId ?? undefined, packageId: f.packageId ?? undefined, instalments: plan ? rows : [] }); toast.success(r.data.awaitingPayment ? 'Client, project and billing created. The win counts when Finance verifies the payment.' : 'Client, project and billing created'); onDone(r.data); }
      catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
    }}>Convert</Button>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Service package"><RefSelect resource="packages" value={f.packageId} onChange={(v) => setF({ ...f, packageId: v })} /></Field>
        <Field label="Agreed price (LKR)" required><Input inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} /></Field>
        <Field label="Billing cycle"><Select value={f.billingCycle} onChange={(e) => setF({ ...f, billingCycle: e.target.value })}>{['one-time', 'weekly', 'monthly', 'quarterly', 'yearly'].map((b) => <option key={b}>{b}</option>)}</Select></Field>
        <Field label="Start date"><Input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></Field>
        <Field label="Project type"><Select value={f.projectType} onChange={(e) => setF({ ...f, projectType: e.target.value })}>{['website', 'software', 'business_system', 'social_media', 'digital_marketing', 'automation', 'custom'].map((p) => <option key={p} value={p}>{titleCase(p)}</option>)}</Select></Field>
        <Field label="Project template"><Select value={f.templateId ?? ''} onChange={(e) => setF({ ...f, templateId: e.target.value ? Number(e.target.value) : null })}><option value="">No template</option>{templates.data?.data.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
        <Field label="Project manager"><RefSelect resource="users" value={f.managerId} onChange={(v) => setF({ ...f, managerId: v })} /></Field>
      </div>
      <label className="mt-4 flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={plan} onChange={(e) => setPlan(e.target.checked)} />Create a billing schedule</label>
      {plan && <div className="mt-2 space-y-2">{rows.map((r, i) => <div key={i} className="grid grid-cols-6 gap-2"><Input className="col-span-3" value={r.label} aria-label="Label" onChange={(e) => setRows(rows.map((x, k) => k === i ? { ...x, label: e.target.value } : x))} /><Input type="date" className="col-span-2" aria-label="Due" value={r.dueDate} onChange={(e) => setRows(rows.map((x, k) => k === i ? { ...x, dueDate: e.target.value } : x))} /><Input type="number" aria-label="Percent" value={r.percent} onChange={(e) => setRows(rows.map((x, k) => k === i ? { ...x, percent: Number(e.target.value) } : x))} /></div>)}
        <p className="text-xs text-subtle">Total {rows.reduce((a, r) => a + r.percent, 0)}% (must be 100%). Invoices are issued from the schedule by Finance.</p></div>}
    </Modal>
  );
}

export function ClientWorkspace() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['client-ws', id], queryFn: () => get<{ data: any }>(`/clients/${id}/workspace`) });
  const [tab, setTab] = useState('overview');
  const [invite, setInvite] = useState({ name: '', email: '' });
  if (q.isError) return <ErrorState error={q.error} />;
  if (!q.data) return <Skeleton className="h-96" />;
  const d = q.data.data;
  return (
    <div className="space-y-4">
      <PageHeader title={d.client.name} description={`${d.client.referenceNo} · ${d.client.industry?.name ?? 'No industry'} · Account manager: ${d.client.accountManager?.name ?? '—'}`} breadcrumbs={<Link to="/r/clients" className="text-xs text-subtle hover:underline">Clients</Link>} actions={<RecordDeleteButtons resource="clients" record={d.client} after="/r/clients" />} />
      <div className="grid gap-3 sm:grid-cols-4">
        <Kpi label="Active projects" value={d.projects.filter((p: any) => !['Completed', 'Closed', 'Cancelled'].includes(p.status)).length} />
        <Kpi label="Upcoming content" value={d.content.upcoming.length} />
        <Kpi label="Hours tracked" value={d.trackedHours} />
        {d.outstanding !== null && <Kpi label="Outstanding" value={money(d.outstanding)} tone={Number(d.outstanding) > 0 ? 'warning' : undefined} />}
      </div>
      <TabsBar value={tab} onChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, { value: 'projects', label: 'Projects' }, { value: 'services', label: 'Services' }, { value: 'content', label: 'Content' }, ...(d.outstanding !== null ? [{ value: 'invoices', label: 'Invoices & payments' }] : []), { value: 'contacts', label: 'Contacts' }, { value: 'meetings', label: 'Meetings' }, { value: 'files', label: 'Files' }, { value: 'timeline', label: 'Timeline' }, { value: 'edit', label: 'Edit' }]}>
        <TabPanel value="overview"><div className="grid gap-4 lg:grid-cols-2">
          <Card title="Contact"><dl className="grid grid-cols-2 gap-2 text-sm"><dt className="text-subtle">Email</dt><dd>{d.client.email ?? '—'}</dd><dt className="text-subtle">Phone</dt><dd>{d.client.phone ?? '—'}</dd><dt className="text-subtle">Website</dt><dd>{d.client.website ?? '—'}</dd><dt className="text-subtle">Billing</dt><dd>{d.client.billingType ?? '—'}</dd></dl>{d.client.socialProfiles.map((s: any) => <a key={s.id} href={s.url} target="_blank" rel="noopener noreferrer" className="mr-2 text-sm text-primary hover:underline">{s.platform}</a>)}</Card>
          <Card title="Pending approvals">{!d.pendingApprovals.length ? <EmptyState title="Nothing pending" /> : <ul className="text-sm">{d.pendingApprovals.map((a: any) => <li key={a.id}><Link to={`/approvals/${a.id}`} className="hover:underline">{a.title}</Link></li>)}</ul>}</Card>
          <Card title="Requirements & notes"><p className="whitespace-pre-line text-sm">{d.client.requirements ?? '—'}</p><p className="mt-2 whitespace-pre-line text-sm text-subtle">{d.client.notes}</p></Card>
          {d.client.socialProfile && <Card title="Social media profile"><p className="text-sm">{d.client.socialProfile.businessDescription}</p><p className="mt-1 text-xs text-subtle">Audience: {d.client.socialProfile.targetAudience}</p></Card>}
        </div></TabPanel>
        <TabPanel value="projects"><DataTable rows={d.projects} onRowClick={(r: any) => nav(`/projects/${r.id}`)} columns={[{ key: 'referenceNo', header: 'ID' }, { key: 'name', header: 'Project' }, { key: 'status', header: 'Status', cell: (r: any) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> }, { key: 'progress', header: 'Progress', align: 'right', cell: (r: any) => `${Number(r.progress)}%` }, { key: 'dueDate', header: 'Deadline', cell: (r: any) => fmtDate(r.dueDate) }]} /></TabPanel>
        <TabPanel value="services"><ClientServicesPanel clientId={Number(id)} /></TabPanel>
        <TabPanel value="content"><Card><ul className="text-sm">{d.content.upcoming.map((c: any) => <li key={c.id} className="flex justify-between border-b border-border py-1.5 last:border-0"><Link to={`/social/content/${c.id}`} className="hover:underline">{c.title}</Link><span className="text-subtle">{fmtDateTime(c.publishAt)} · {titleCase(c.statusKey)}</span></li>)}</ul>{!d.content.upcoming.length && <EmptyState title="No scheduled content" />}</Card></TabPanel>
        <TabPanel value="invoices"><DataTable rows={d.invoices} onRowClick={(r: any) => nav(`/finance/invoices/${r.id}`)} columns={[{ key: 'number', header: 'Invoice' }, { key: 'issueDate', header: 'Issued', cell: (r: any) => fmtDate(r.issueDate) }, { key: 'total', header: 'Total', align: 'right', cell: (r: any) => money(r.total) }, { key: 'paid', header: 'Paid', align: 'right', cell: (r: any) => money(r.paid) }, { key: 'balance', header: 'Balance', align: 'right', cell: (r: any) => money(r.balance) }, { key: 'status', header: 'Status', cell: (r: any) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> }]} /></TabPanel>
        <TabPanel value="contacts">
          <Card title="Contact persons">{d.client.contacts.map((c: any) => <p key={c.id} className="text-sm">{c.name} · {c.role ?? ''} · {c.email ?? ''} {c.isApprover && <Badge tone="accent">Approver</Badge>}</p>)}</Card>
          {can('admin.users') && <Card title="Invite to client portal" className="mt-4"><form className="flex flex-wrap gap-2" onSubmit={async (e) => { e.preventDefault(); try { await post(`/clients/${id}/portal-users`, invite); toast.success('Invitation sent'); setInvite({ name: '', email: '' }); } catch (err) { toast.error((err as Error).message); } }}><Input placeholder="Name" value={invite.name} onChange={(e) => setInvite({ ...invite, name: e.target.value })} className="max-w-xs" /><Input type="email" placeholder="Email" value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} className="max-w-xs" /><Button type="submit">Send invite</Button></form><p className="mt-2 text-xs text-subtle">Portal users see only this client's projects, content for review, approvals and invoices.</p></Card>}
        </TabPanel>
        <TabPanel value="meetings"><DataTable rows={d.meetings} columns={[{ key: 'title', header: 'Meeting' }, { key: 'startAt', header: 'When', cell: (r: any) => fmtDateTime(r.startAt) }, { key: 'notes', header: 'Minutes', cell: (r: any) => (r.notes ?? '').slice(0, 120) }]} /></TabPanel>
        <TabPanel value="files"><Card><FilesPanel entityType="client" entityId={Number(id)} /></Card></TabPanel>
        <TabPanel value="timeline"><Card>{!d.timeline.length ? <EmptyState title="No activity yet" /> : <ol className="space-y-2">{d.timeline.map((a: any) => <li key={a.id} className="border-l-2 border-border pl-3 text-sm"><span className="text-xs text-subtle">{fmtDateTime(a.createdAt)} · {a.user?.name ?? 'System'} · {a.kind}</span><p className="whitespace-pre-line">{a.body}</p></li>)}</ol>}</Card></TabPanel>
        <TabPanel value="edit"><Card><ResourceForm def={RESOURCE_MAP.clients} record={d.client} onSaved={() => qc.invalidateQueries({ queryKey: ['client-ws', id] })} /></Card></TabPanel>
      </TabsBar>
    </div>
  );
}
