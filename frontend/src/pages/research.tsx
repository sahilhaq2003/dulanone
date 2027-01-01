/**
 * Lead research. One short form per business; the server checks the mandatory
 * details and looks for duplicates, and a saved lead can be assigned at once.
 * There is no approval step. Records from the former approval process keep
 * their information and show it as history.
 */
import { KeyboardEvent, ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient, QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, BookOpen, ChevronDown, ChevronRight, Download, ExternalLink, FileSearch, Megaphone, Package, Paperclip, Pencil, Plus, Search, Trash2, Upload, UserCheck, Users2, X, XCircle } from 'lucide-react';
import { EMAIL_REPLY_STATUSES, isValidSourceUrl, PLACEHOLDER_NAME, researchIssues, safeUrl } from '@dulan/domain';
import { api, get, post, put, del, download, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, Confirm, EmptyState, ErrorState, Field, Input, Kpi, Modal, PageHeader, Pagination, SearchableSelect, Select, Skeleton, Textarea } from '@/components/ui';
import { cn, fmtDate, fmtDateTime, toLocalInput, fromLocalInput } from '@/lib/utils';
import { usePersistentState } from '@/lib/usePersistentState';
import { OutreachHistory } from '@/modules/leads/LeadParts';
import { AssignDialog, IssueList, issuesOf, Selected } from '@/modules/sales/parts';
import { ResearchDocuments } from './researchDocuments';

const errMsg = (e: unknown) => issuesOf(e).join(' ');
const priorityTone = (p: string) => (p === 'High' ? 'danger' : p === 'Medium' ? 'warning' : 'neutral') as 'danger' | 'warning' | 'neutral';

/* ------------------------------------------------------------------ guide */

const GUIDE_STEPS: { title: string; text: string }[] = [
  { title: 'Business and contact', text: 'Name, industry, business type, city and a telephone number. Tick “same as phone” when the number is also on WhatsApp. Leave a field empty when the business does not publish it; never invent details.' },
  { title: 'Digital presence', text: 'Paste the website and profile links you opened, tick what you observed, choose the services that fit and write two or three sentences for the salesperson.' },
  { title: 'Source', text: 'Every lead needs the link where you found the business. Add more links if you used several. Without a valid source URL the lead stays a draft and does not count.' },
  { title: 'Save the lead', text: 'The system checks for the same business first. A saved lead counts toward your target and is ready to be assigned to a salesperson straight away. No approval is needed.' },
];
export function ResearchGuide() {
  const [open, setOpen] = useState(() => { try { return localStorage.getItem('researchGuide') !== 'closed'; } catch { return true; } });
  const toggle = () => { const n = !open; setOpen(n); try { localStorage.setItem('researchGuide', n ? 'open' : 'closed'); } catch { /* storage unavailable */ } };
  return (
    <section className="rounded-lg border border-primary/25 bg-primary/[0.04]">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left">
        <span className="flex items-center gap-2 text-sm font-semibold"><BookOpen className="h-4 w-4 text-primary" />How lead research works</span>
        <span className="flex items-center gap-1 text-xs text-primary">{open ? 'Hide guide' : 'Show guide'}<ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} /></span>
      </button>
      {open && <ol className="grid gap-3 border-t border-primary/15 p-4 md:grid-cols-2">{GUIDE_STEPS.map((g, i) => (
        <li key={g.title} className="flex gap-3"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-fg">{i + 1}</span><span><span className="block text-sm font-medium">{g.title}</span><span className="block text-xs text-subtle">{g.text}</span></span></li>
      ))}</ol>}
    </section>
  );
}

/** Shortcuts to the package catalogue and campaigns, shown when the role has been given access. */
function SalesResources() {
  const { can } = useAuth();
  const links = [
    can('services.view') && { to: '/r/packages', icon: Package, title: 'Service packages', body: 'Prices, features, brochures and documents to download' },
    can('campaigns.view') && { to: '/campaigns', icon: Megaphone, title: 'Campaigns', body: 'Campaign packages, scripts and approved message templates' },
  ].filter(Boolean) as { to: string; icon: typeof Package; title: string; body: string }[];
  if (!links.length) return null;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {links.map((l) => (
        <Link key={l.to} to={l.to} className="group flex items-center gap-3 rounded-lg border border-border bg-surface p-3 transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-sm">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><l.icon className="h-5 w-5" aria-hidden /></span>
          <span className="min-w-0 flex-1"><span className="block text-sm font-semibold group-hover:text-primary">{l.title}</span><span className="block truncate text-xs text-subtle">{l.body}</span></span>
          <ChevronRight className="h-4 w-4 shrink-0 text-subtle transition-transform group-hover:translate-x-0.5" aria-hidden />
        </Link>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ list / dashboard */

interface Options { industries: string[]; services: string[]; campaigns: { id: number; name: string }[]; salespeople: { id: number; name: string }[]; researchers: { id: number; name: string }[]; stages: { key: string; name: string }[]; platforms: string[]; opportunities: string[] }
const useOptions = () => useQuery({ queryKey: ['research-options'], queryFn: () => get<{ data: Options }>('/research/options'), staleTime: 300_000 });
interface ListData { data: any[]; counts: { drafts: number; total: number; assigned: number; unassigned: number }; campaigns: { id: number; name: string }[]; reviewer: boolean; total: number; page: number; pages: number; can: { create: boolean; assign: boolean; bulkAssign: boolean; reassign: boolean; bulkReassign: boolean } }

const NO_RESEARCH_FILTERS = { scope: 'mine', status: '', q: '', researcher: '', industry: '', location: '', campaign: '', service: '', priority: '', assignedTo: '', stage: '', from: '', to: '' };
export function ResearchHome({ embedded }: { embedded?: boolean }) {
  const { me } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const [f, setF] = usePersistentState('research-leads', NO_RESEARCH_FILTERS);
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Map<number, Selected>>(new Map());
  const [assigning, setAssigning] = useState<Selected[] | null>(null);
  const [picking, setPicking] = useState(false);
  const setFilter = (next: Partial<typeof NO_RESEARCH_FILTERS>) => { setPage(1); setSelected(new Map()); setF((x) => ({ ...x, ...next })); };
  // A link such as ?scope=all&status=unassigned opens that view once; after that the saved filters apply.
  useEffect(() => {
    const scope = sp.get('scope'), status = sp.get('status');
    if (scope === null && status === null) return;
    setFilter({ ...NO_RESEARCH_FILTERS, scope: scope === 'all' ? 'all' : 'mine', status: ['draft', 'assigned', 'unassigned', 'rejected'].includes(status ?? '') ? status! : '' });
    const rest = new URLSearchParams(sp); rest.delete('scope'); rest.delete('status');
    setSp(rest, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sp]);
  const list = useQuery({ queryKey: ['research', f, page], queryFn: () => get<ListData>('/research', { ...f, page }), placeholderData: keepPreviousData });
  const o = useOptions().data?.data;
  const d = list.data, all = f.scope === 'all', c = d?.counts;
  const canSelect = !!d && Object.entries(d.can).some(([k, v]) => k !== 'create' && v);
  const allowed = (rows: Selected[]) => { const fresh = rows.filter((r) => !r.ownerId).length, moving = rows.length - fresh; return !!d && rows.length > 0 && (!fresh || (fresh > 1 ? d.can.bulkAssign : d.can.assign)) && (!moving || (moving > 1 ? d.can.bulkReassign : d.can.reassign)); };
  const pickable = (r: any) => r.status === 'Active';
  const toSel = (r: any): Selected => ({ researchId: r.id, leadId: r.leadId, ownerId: r.ownerId, name: r.companyName });
  const toggle = (r: any) => setSelected((m) => { const n = new Map(m); if (n.has(r.id)) n.delete(r.id); else n.set(r.id, toSel(r)); return n; });
  const visible = (d?.data ?? []).filter(pickable), allVisible = visible.length > 0 && visible.every((r) => selected.has(r.id));
  const toggleVisible = () => setSelected((m) => { const n = new Map(m); for (const r of visible) if (allVisible) n.delete(r.id); else n.set(r.id, toSel(r)); return n; });
  async function selectFiltered() {
    setPicking(true);
    try {
      const r = await get<{ data: { id: number; companyName: string; leadId: number | null; ownerId: number | null }[]; truncated: boolean }>('/research', { ...f, idsOnly: '1' });
      setSelected(new Map(r.data.map((x) => [x.id, { researchId: x.id, leadId: x.leadId, ownerId: x.ownerId, name: x.companyName }])));
      if (r.truncated) toast.info('The first 1,000 matching leads are selected.');
    } catch (e) { toast.error(errMsg(e)); } finally { setPicking(false); }
  }
  const filtersActive = (Object.keys(NO_RESEARCH_FILTERS) as (keyof typeof NO_RESEARCH_FILTERS)[]).some((k) => k !== 'scope' && f[k] !== '');
  const hour = new Date().getHours(), rows = [...selected.values()];
  const pick = (key: keyof typeof NO_RESEARCH_FILTERS, label: string, options: { value: string; label: string }[], placeholder: string) => <div className="w-full sm:w-44" role="group" aria-label={label}><SearchableSelect value={f[key]} onChange={(v) => setFilter({ [key]: v })} options={options} placeholder={placeholder} searchPlaceholder={`Search ${label.toLowerCase()}…`} /></div>;
  const names = (xs?: { id: number; name: string }[]) => (xs ?? []).map((x) => ({ value: String(x.id), label: x.name })), words = (xs?: string[]) => (xs ?? []).map((x) => ({ value: x, label: x }));
  return (
    <div className="space-y-4">
      <PageHeader title={embedded ? `${hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}, ${me?.name.split(' ')[0] ?? ''}` : 'Lead research'} description="Record potential customers with their source. A saved lead is ready for assignment immediately."
        actions={<div className="flex flex-wrap gap-2"><Link to="/sales/performance/me?type=research"><Button variant="outline">My targets</Button></Link>{d?.can.create && <Button onClick={() => nav('/research/new')}><Plus className="h-4 w-4" />Add research lead</Button>}</div>} />
      {!all && <><ResearchGuide /><SalesResources /><ResearchDocuments mode="researcher" /></>}
      {d?.reviewer && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={!all ? 'primary' : 'outline'} aria-pressed={!all} onClick={() => setFilter({ scope: 'mine' })}>My research</Button>
          <Button size="sm" variant={all ? 'primary' : 'outline'} aria-pressed={all} onClick={() => setFilter({ scope: 'all' })}>All research</Button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label="Researched leads" value={c?.total ?? '—'} icon={<FileSearch />} onClick={() => setFilter({ status: '' })} info="Complete leads with a source URL." />
        <Kpi label="Unassigned" value={c?.unassigned ?? '—'} tone={c?.unassigned ? 'warning' : undefined} icon={<Users2 />} onClick={() => setFilter({ status: 'unassigned' })} />
        <Kpi label="Assigned" value={c?.assigned ?? '—'} tone="success" icon={<UserCheck />} onClick={() => setFilter({ status: 'assigned' })} />
        <Kpi label={all ? 'My drafts' : 'Incomplete drafts'} value={c?.drafts ?? '—'} icon={<Pencil />} onClick={() => setFilter({ scope: 'mine', status: 'draft' })} info="Drafts do not count toward the target." />
      </div>
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-2">
        <div className="relative w-full sm:w-64"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-subtle" /><Input className="pl-8" aria-label="Search research" placeholder="Search business, ID, phone, email…" value={f.q} onChange={(e) => setFilter({ q: e.target.value })} /></div>
        <Select className="w-auto" aria-label="Assignment status" value={f.status} onChange={(e) => setFilter({ status: e.target.value })}><option value="">All statuses</option><option value="unassigned">Unassigned</option><option value="assigned">Assigned</option><option value="draft">Drafts</option><option value="rejected">Rejected (history)</option></Select>
        {all && pick('researcher', 'Researcher', names(o?.researchers), 'All researchers')}
        {pick('industry', 'Industry', words(o?.industries), 'All industries')}
        <Input className="w-36" aria-label="Location" placeholder="Location" value={f.location} onChange={(e) => setFilter({ location: e.target.value })} />
        {pick('campaign', 'Campaign', [{ value: 'none', label: 'No campaign' }, ...names(d?.campaigns)], 'All campaigns')}
        {pick('service', 'Recommended service', words(o?.services), 'All services')}
        <Select className="w-auto" aria-label="Priority" value={f.priority} onChange={(e) => setFilter({ priority: e.target.value })}><option value="">All priorities</option>{['High', 'Medium', 'Low'].map((x) => <option key={x}>{x}</option>)}</Select>
        {!!o?.salespeople.length && pick('assignedTo', 'Assigned employee', names(o.salespeople), 'All salespeople')}
        <Select className="w-auto" aria-label="Sales stage" value={f.stage} onChange={(e) => setFilter({ stage: e.target.value })}><option value="">All sales stages</option>{(o?.stages ?? []).map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}</Select>
        <span className="flex items-center gap-1 text-xs text-subtle">Research date<Input type="date" className="w-auto" aria-label="Research date from" value={f.from} max={f.to || undefined} onChange={(e) => setFilter({ from: e.target.value })} />–<Input type="date" className="w-auto" aria-label="Research date to" value={f.to} min={f.from || undefined} onChange={(e) => setFilter({ to: e.target.value })} /></span>
        {filtersActive && <Button size="sm" variant="ghost" onClick={() => setFilter({ ...NO_RESEARCH_FILTERS, scope: f.scope })}><XCircle className="h-4 w-4" />Reset filters</Button>}
      </div>
      {canSelect && !!d?.data.length && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="inline-flex items-center gap-2"><input type="checkbox" className="h-4 w-4" checked={allVisible} disabled={!visible.length} onChange={toggleVisible} />Select all on this page</label>
          <Button size="sm" variant="ghost" loading={picking} onClick={selectFiltered}>Select all that match the filters</Button>
          {rows.length > 0 && <><Badge tone="primary">{rows.length} selected</Badge><Button size="sm" disabled={!allowed(rows)} onClick={() => setAssigning(rows)}><UserCheck className="h-4 w-4" />{rows.every((r) => r.ownerId) ? 'Reassign' : 'Assign'}</Button><Button size="sm" variant="ghost" onClick={() => setSelected(new Map())}>Clear selection</Button>{!allowed(rows) && <span className="text-xs text-subtle">Your role does not allow this selection.</span>}</>}
        </div>
      )}
      {list.isError ? <ErrorState error={list.error} retry={() => list.refetch()} /> : list.isLoading ? <Skeleton className="h-48" /> : !d?.data.length ? (
        <EmptyState icon={<FileSearch className="h-8 w-8" />} title={filtersActive ? 'Nothing matches' : 'No research yet'} body={filtersActive ? 'Try other filters.' : 'Use “Add research lead”: one record per business.'} />
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-lg border border-border bg-surface md:block">
            <table className="w-full text-sm">
              <thead className="border-b border-border bg-muted/50 text-xs text-subtle"><tr>{canSelect && <th className="w-8 px-3 py-2"><span className="sr-only">Select</span></th>}{['Business', 'Assignment', 'Sales stage', 'Priority', 'Industry / type', 'Location', 'Phone', 'Recommended services', 'Source', 'Campaign', 'Researcher', 'Research date'].map((h) => <th key={h} scope="col" className="whitespace-nowrap px-3 py-2 text-left font-medium">{h}</th>)}</tr></thead>
              <tbody>{d.data.map((r) => (
                <tr key={r.id} className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/40" onClick={() => nav(`/research/${r.id}`)}>
                  {canSelect && <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}><input type="checkbox" className="h-4 w-4" aria-label={`Select ${r.companyName}`} disabled={!pickable(r)} checked={selected.has(r.id)} onChange={() => toggle(r)} /></td>}
                  <td className="min-w-[180px] px-3 py-2.5"><Link to={`/research/${r.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{r.companyName}</Link><p className="text-xs text-subtle">{r.referenceNo}{r.legacy ? ' · legacy record' : ''}</p></td>
                  <td className="px-3 py-2.5 text-xs"><AssignmentBadge r={r} />{r.assignedTo && <span className="mt-0.5 block text-subtle">{r.assignedTo}{r.assignedAt ? ` · ${fmtDate(r.assignedAt)}` : ''}</span>}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-xs">{r.stage ?? '—'}</td>
                  <td className="px-3 py-2.5"><Badge tone={priorityTone(r.priority)}>{r.priority}</Badge></td>
                  <td className="px-3 py-2.5 text-xs">{r.industry ?? '—'}<span className="block text-subtle">{r.businessType}</span></td>
                  <td className="px-3 py-2.5 text-xs">{[r.city, r.district].filter(Boolean).join(', ') || '—'}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-xs">{r.phone ?? '—'}</td>
                  <td className="max-w-[200px] px-3 py-2.5 text-xs">{r.services.join(', ') || '—'}</td>
                  <td className="px-3 py-2.5 text-xs">{r.sourcePlatform ?? '—'}<SourceLinks urls={r.sourceUrls} short /></td>
                  <td className="px-3 py-2.5 text-xs">{r.campaign ?? '—'}</td>
                  <td className="px-3 py-2.5 text-xs">{r.researcher}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-xs">{fmtDate(r.researchedAt)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="space-y-2 md:hidden">{d.data.map((r) => (
            <div key={r.id} className="flex items-start gap-3 rounded-lg border border-border bg-surface p-3 text-sm">
              {canSelect && <input type="checkbox" className="mt-1 h-4 w-4" aria-label={`Select ${r.companyName}`} disabled={!pickable(r)} checked={selected.has(r.id)} onChange={() => toggle(r)} />}
              <Link to={`/research/${r.id}`} className="min-w-0 flex-1"><span className="flex items-start justify-between gap-2"><b className="font-medium">{r.companyName}</b><AssignmentBadge r={r} /></span>
                <span className="mt-0.5 block text-xs text-subtle">{[r.referenceNo, r.industry, r.city, r.assignedTo, r.stage].filter(Boolean).join(' · ')}</span></Link>
            </div>
          ))}</div>
          <Pagination page={page} pages={d.pages} onPage={setPage} />
        </>
      )}
      <AssignDialog rows={assigning ?? []} open={!!assigning} onOpenChange={(x) => !x && setAssigning(null)} onDone={() => { setSelected(new Map()); for (const k of ['research', 'pipeline', 'my-leads', 'sales-performance']) void qc.invalidateQueries({ queryKey: [k] }); }} />
    </div>
  );
}
const AssignmentBadge = ({ r }: { r: { status: string; assignment: string | null } }) => <Badge tone={r.assignment === 'Assigned' ? 'success' : r.assignment === 'Unassigned' ? 'warning' : r.status === 'Rejected' ? 'danger' : 'neutral'}>{r.assignment ?? r.status}</Badge>;
/** Saved links open only when they are plain http(s) addresses. */
export function SourceLinks({ urls, short }: { urls: string[]; short?: boolean }) {
  const list = (short ? urls.slice(0, 1) : urls).map((x) => ({ x, href: safeUrl(x) }));
  return <>{list.map(({ x, href }) => (href ? <a key={x} href={href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className={cn('flex items-center gap-1 text-primary hover:underline', short && 'text-xs')}><span className="truncate" style={{ maxWidth: short ? 150 : undefined }}>{x.replace(/^https?:\/\/(www\.)?/, '')}</span><ExternalLink className="h-3 w-3 shrink-0" aria-hidden /></a> : <span key={x} className="block break-words text-subtle">{x}</span>))}{short && urls.length > 1 && <span className="text-subtle">+{urls.length - 1} more</span>}</>;
}

/* ------------------------------------------------------------------ form */

/**
 * After a delete: take the record out of every cached research list at once (no reload, no stale row),
 * forget its detail query, then refresh lists and counts in the background.
 */
function dropResearchFromCache(qc: QueryClient, id: number) {
  // Deferred so the detail page has unmounted and does not refetch a record that no longer exists.
  window.setTimeout(() => qc.removeQueries({ queryKey: ['research', 'detail', String(id)] }), 0);
  const isList = (key: readonly unknown[]) => key[0] === 'research' && key[1] !== 'detail';
  qc.setQueriesData<{ data: { id: number }[]; total?: number }>({ predicate: (q) => isList(q.queryKey) }, (old) =>
    old && Array.isArray(old.data) ? { ...old, data: old.data.filter((x) => x.id !== id), total: typeof old.total === 'number' ? Math.max(0, old.total - 1) : old.total } : old);
  void qc.invalidateQueries({ predicate: (q) => isList(q.queryKey) || q.queryKey[0] === 'me-dashboard' || q.queryKey[0] === 'role-dashboard' });
}
type F = Record<string, any>;
const TEXT = ['companyName', 'industry', 'businessType', 'city', 'district', 'address', 'phone', 'whatsapp', 'contactPerson', 'email', 'website', 'facebook', 'instagram', 'researchNotes', 'sourcePlatform'] as const;
const blank = (keep: F = {}): F => ({ ...Object.fromEntries(TEXT.map((k) => [k, ''])), profileUrls: [], opportunityFlags: [], services: [], sourceUrls: [''], campaignId: null, priority: 'Medium', ...keep });
const fromRecord = (r: any): F => ({ ...Object.fromEntries(TEXT.map((k) => [k, r[k] ?? ''])), companyName: r.companyName === PLACEHOLDER_NAME ? '' : r.companyName, profileUrls: r.profileUrls ?? [], opportunityFlags: r.opportunityFlags ?? [], services: r.services ?? [], sourceUrls: r.sourceUrls?.length ? r.sourceUrls : [''], campaignId: r.campaignId, priority: r.priority });
const toBody = (f: F) => ({ ...f, profileUrls: f.profileUrls.filter((x: string) => x.trim()), sourceUrls: f.sourceUrls.filter((x: string) => x.trim()) });
interface Match { kind: string; referenceNo: string; name: string; location: string | null; owner: string | null; status: string; strength: 'confirmed' | 'possible'; reasons: string[] }

export function ResearchForm() {
  const { id } = useParams();
  // Changing between records (or to a new one) starts with a clean form.
  return <ResearchEditor key={id} id={id!} />;
}
function ResearchEditor({ id }: { id: string }) {
  const isNew = id === 'new';
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['research', 'detail', id], queryFn: () => get<{ data: any }>(`/research/${id}`), enabled: !isNew });
  const r = q.data?.data;
  const options = useOptions();
  const o = options.data?.data;
  const [f, setF] = useState<F | null>(isNew ? blank() : null);
  const [same, setSame] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [editing, setEditing] = useState(isNew);
  const [busy, setBusy] = useState('');
  const [tried, setTried] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [matches, setMatches] = useState<Match[]>([]);
  const [dup, setDup] = useState<{ matches: Match[]; confirmed: boolean; canOverride: boolean; again: boolean } | null>(null);
  const [dupReason, setDupReason] = useState('');
  const [assign, setAssign] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { if (r && !dirty) { const x = fromRecord(r); setF(x); setSame(!!x.phone && x.phone === x.whatsapp); if (r.status === 'Draft' && r.can.edit) setEditing(true); } }, [r]); // eslint-disable-line react-hooks/exhaustive-deps
  // The same business is looked up while typing, so a duplicate shows before the rest of the form is filled in.
  const probe = JSON.stringify(f && editing ? [f.companyName, f.phone, same ? f.phone : f.whatsapp, f.email, f.website, f.city, f.sourceUrls] : null);
  useEffect(() => {
    if (!f || !editing || !(f.companyName.trim().length > 2 || f.phone.replace(/\D/g, '').length > 8)) { setMatches([]); return; }
    let live = true;
    const t = setTimeout(() => { post<{ data: Match[] }>('/research/duplicates', { id: isNew ? undefined : Number(id), name: f.companyName, phone: f.phone, whatsapp: same ? f.phone : f.whatsapp, email: f.email, website: f.website, city: f.city, address: f.address, sourceUrls: f.sourceUrls.filter((x: string) => x.trim()) }).then((x) => live && setMatches(x.data)).catch(() => undefined); }, 600);
    return () => { live = false; clearTimeout(t); };
  }, [probe]); // eslint-disable-line react-hooks/exhaustive-deps
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!f || (!isNew && !r)) return <div className="space-y-3"><Skeleton className="h-10 w-80" /><Skeleton className="h-64" /></div>;
  const set = (patch: F) => { setF((x) => ({ ...x!, ...patch })); setDirty(true); };
  const body = { ...toBody(f), whatsapp: same ? f.phone : f.whatsapp };
  const issues = researchIssues(body as never), errorOf = (k: string) => (tried ? issues.find((i) => i.field === k)?.message : undefined);
  const active = r?.status === 'Active';

  async function save(submit: boolean, again = false, extra: F = {}) {
    setProblems([]);
    if (submit || active) { setTried(true); if (issues.length) { setProblems(issues.map((i) => i.message)); return; } }
    setBusy(again ? 'again' : submit ? 'save' : 'draft');
    try {
      const payload = { ...body, submit, ...extra };
      const saved = isNew ? await post<{ data: { id: number; referenceNo: string } }>('/research', payload) : await put<{ data: { id: number; referenceNo: string } }>(`/research/${id}`, payload);
      setDirty(false); setDup(null); setDupReason('');
      toast.success(submit ? `${saved.data.referenceNo} saved and ready for assignment` : active ? 'Changes saved' : 'Draft saved. It does not count until it is complete.');
      void qc.invalidateQueries({ predicate: (x) => (x.queryKey[0] === 'research' && x.queryKey[1] !== 'detail') || x.queryKey[0] === 'sales-performance' });
      if (again) {
        // The next business usually comes from the same search: keep area, campaign and source platform.
        if (!isNew) { nav('/research/new'); return; }
        setF(blank({ industry: f!.industry, city: f!.city, district: f!.district, campaignId: f!.campaignId, sourcePlatform: f!.sourcePlatform })); setSame(false); setTried(false); setMatches([]); first.current?.focus(); window.scrollTo({ top: 0 });
      } else if (isNew) nav(`/research/${saved.data.id}`, { replace: true });
      else { if (active || submit) setEditing(false); await q.refetch(); }
    } catch (e) {
      const d = e instanceof ApiError ? (e.details as { matches?: Match[]; canOverride?: boolean } | undefined) : undefined;
      if (d?.matches && submit) setDup({ matches: d.matches, confirmed: (e as ApiError).code === 'DUPLICATE_BUSINESS', canOverride: !!d.canOverride, again });
      else setProblems(issuesOf(e));
    } finally { setBusy(''); }
  }
  const text = (k: (typeof TEXT)[number], label: string, x: { required?: boolean; type?: string; placeholder?: string; list?: string; help?: string } = {}) => (
    <Field label={label} required={x.required} htmlFor={`r-${k}`} error={errorOf(k)} help={x.help}><Input id={`r-${k}`} ref={k === 'companyName' ? first : undefined} type={x.type ?? 'text'} list={x.list} autoFocus={isNew && k === 'companyName'} placeholder={x.placeholder} value={f[k]} onChange={(e) => set({ [k]: e.target.value })} /></Field>
  );
  const toggleIn = (k: string, v: string) => set({ [k]: f[k].includes(v) ? f[k].filter((x: string) => x !== v) : [...f[k], v] });
  const actions = editing && (
    <div className="flex flex-wrap items-center gap-2">
      {active ? <><Button loading={busy === 'draft'} onClick={() => save(false)}>Save changes</Button><Button variant="outline" onClick={() => { setF(fromRecord(r)); setDirty(false); setEditing(false); setProblems([]); }}>Cancel</Button></>
        : <><Button loading={busy === 'save'} disabled={!!busy} onClick={() => save(true)}>Save lead</Button><Button variant="outline" loading={busy === 'again'} disabled={!!busy} onClick={() => save(true, true)}><Plus className="h-4 w-4" />Save and add another</Button><Button variant="ghost" loading={busy === 'draft'} disabled={!!busy} onClick={() => save(false)}>Save as draft</Button></>}
    </div>
  );
  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <PageHeader breadcrumbs={<Link to="/research" className="text-xs text-subtle hover:text-primary">Lead research</Link>} title={isNew ? 'New research lead' : <span className="flex flex-wrap items-center gap-2">{r.companyName}<AssignmentBadge r={r} />{r.legacy && <Badge>Legacy record</Badge>}</span>}
        description={isNew ? 'Required fields are marked with *. Research ID, your name and the date are added automatically.' : `${r.referenceNo} · ${r.names[r.researcherId] ?? ''}${r.employeeNo ? ` (${r.employeeNo})` : ''} · created ${fmtDateTime(r.createdAt)}${r.validAt ? ` · completed ${fmtDateTime(r.validAt)}` : ''}`}
        actions={!isNew && <div className="flex flex-wrap gap-2">
          {r.can.openLead && <Link to={`/sales/leads/${r.lead.id}`}><Button size="sm" variant="outline">Open sales lead</Button></Link>}
          {(r.can.assign || r.can.reassign) && <Button size="sm" onClick={() => setAssign(true)}><UserCheck className="h-4 w-4" />{r.can.reassign ? 'Reassign' : 'Assign'}</Button>}
          {r.can.edit && !editing && <Button size="sm" variant="outline" onClick={() => setEditing(true)}><Pencil className="h-4 w-4" />Edit</Button>}
          {r.can.remove && <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirmDelete(true)}><Trash2 className="h-4 w-4" />Delete</Button>}
        </div>} />
      {editing ? (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(!active); }}>
          <IssueList issues={problems} title="The lead was not saved" />
          <Card title="1. Business and contact">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {text('companyName', 'Business name', { required: true })}{text('industry', 'Industry', { required: true, list: 'r-industries' })}{text('businessType', 'Business type', { required: true, placeholder: 'Restaurant, clinic, shop…' })}
              {text('city', 'City / area', { required: true })}{text('district', 'District')}{text('address', 'Address')}
              {text('phone', 'Phone', { required: true, type: 'tel' })}
              <Field label="WhatsApp" htmlFor="r-whatsapp"><Input id="r-whatsapp" type="tel" value={same ? f.phone : f.whatsapp} disabled={same} onChange={(e) => set({ whatsapp: e.target.value })} /><label className="mt-1 flex items-center gap-1.5 text-xs text-subtle"><input type="checkbox" checked={same} onChange={(e) => { setSame(e.target.checked); setDirty(true); }} />Same as phone</label></Field>
              {text('contactPerson', 'Contact person')}{text('email', 'Email', { type: 'email' })}
            </div>
            <datalist id="r-industries">{o?.industries.map((x) => <option key={x} value={x} />)}</datalist>
            {matches.length > 0 && <div className="mt-3 rounded-md border border-warning/40 bg-warning/5 p-3 text-sm"><p className="mb-1 flex items-center gap-1.5 font-medium text-warning"><AlertTriangle className="h-4 w-4" aria-hidden />Potential duplicate business found.</p><MatchList matches={matches} /></div>}
          </Card>
          <Card title="2. Digital presence">
            <div className="grid gap-3 sm:grid-cols-3">{text('website', 'Website', { placeholder: 'https://…' })}{text('facebook', 'Facebook page')}{text('instagram', 'Instagram')}</div>
            <UrlList label="Other profile links" values={f.profileUrls} onChange={(v) => set({ profileUrls: v })} />
            <Choices legend="What you observed" options={o?.opportunities ?? []} value={f.opportunityFlags} onToggle={(v) => toggleIn('opportunityFlags', v)} />
            <Choices legend="Recommended services" required error={errorOf('services')} options={[...new Set([...(o?.services ?? []), ...f.services])]} value={f.services} onToggle={(v) => toggleIn('services', v)} />
            <div className="mt-3"><Field label="Short research notes" required htmlFor="r-notes" help="Two or three sentences the salesperson can use on the first call." error={errorOf('researchNotes')}><Textarea id="r-notes" className="min-h-[70px]" maxLength={2000} value={f.researchNotes} onChange={(e) => set({ researchNotes: e.target.value })} /></Field></div>
          </Card>
          <Card title="3. Source and campaign">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Source platform" required error={errorOf('sourcePlatform')}><Select aria-label="Source platform" value={f.sourcePlatform} onChange={(e) => set({ sourcePlatform: e.target.value })}><option value="">Choose…</option>{(o?.platforms ?? []).map((x) => <option key={x}>{x}</option>)}</Select></Field>
              <Field label="Related campaign"><SearchableSelect value={f.campaignId ? String(f.campaignId) : ''} onChange={(v) => set({ campaignId: v ? Number(v) : null })} placeholder="No campaign" options={(r?.campaigns ?? o?.campaigns ?? []).map((x: { id: number; name: string }) => ({ value: String(x.id), label: x.name }))} /></Field>
              <Field label="Lead priority"><Select aria-label="Lead priority" value={f.priority} onChange={(e) => set({ priority: e.target.value })}>{['High', 'Medium', 'Low'].map((x) => <option key={x}>{x}</option>)}</Select></Field>
            </div>
            <UrlList label="Source URLs" required values={f.sourceUrls} onChange={(v) => set({ sourceUrls: v.length ? v : [''] })} error={errorOf('sourceUrls')} />
          </Card>
          <div className="sticky bottom-0 z-10 -mx-1 border-t border-border bg-bg/95 px-1 py-3 backdrop-blur">{actions}</div>
        </form>
      ) : <ResearchView r={r} />}
      {!isNew && <History r={r} onChange={() => void q.refetch()} />}
      <Modal open={!!dup} onOpenChange={(x) => !x && setDup(null)} title="Potential duplicate business found" description={dup?.confirmed ? 'This business already exists in the system. A duplicate does not count toward the target.' : 'A business with the same name exists. Is this a different business?'}
        footer={<><Button variant="outline" onClick={() => setDup(null)}>Back to the form</Button>{dup && !dup.confirmed && <Button loading={!!busy} onClick={() => save(true, dup.again, { acknowledgeDuplicates: true })}>Different business, save it</Button>}{dup?.confirmed && dup.canOverride && <Button loading={!!busy} disabled={dupReason.trim().length < 5} onClick={() => save(true, dup.again, { duplicateReason: dupReason.trim() })}>Save as a separate lead</Button>}</>}>
        <div className="space-y-3"><MatchList matches={dup?.matches ?? []} />
          {dup?.confirmed && (dup.canOverride ? <Field label="Why is this a separate lead?" required htmlFor="dup-reason"><Textarea id="dup-reason" placeholder="e.g. Separate branch with its own manager" value={dupReason} onChange={(e) => setDupReason(e.target.value)} /></Field> : <p className="text-sm text-subtle">If it is a separate branch or company, save it as a draft and ask a manager to confirm it.</p>)}</div>
      </Modal>
      {r && <AssignDialog open={assign} onOpenChange={setAssign} rows={[{ researchId: r.id, leadId: r.lead?.id ?? null, ownerId: r.lead?.ownerId ?? null, name: r.companyName }]} onDone={() => { void q.refetch(); void qc.invalidateQueries({ queryKey: ['pipeline'] }); }} />}
      {r && <Confirm open={confirmDelete} onOpenChange={setConfirmDelete} danger confirmLabel="Delete" title="Delete this research?" body={r.lead ? 'The research record is removed. The sales lead and its history are kept.' : 'The record is removed from the research list.'} onConfirm={async () => { await del(`/research/${r.id}`); toast.success('Research deleted'); dropResearchFromCache(qc, r.id); nav('/research'); }} />}
    </div>
  );
}

const KIND: Record<string, string> = { research: 'Research', lead: 'Sales lead', client: 'Customer' };
const MatchList = ({ matches }: { matches: Match[] }) => <ul className="space-y-1 text-sm">{matches.map((m) => <li key={m.kind + m.referenceNo} className="flex flex-wrap items-center gap-x-2"><Badge tone={m.strength === 'confirmed' ? 'danger' : 'warning'}>{KIND[m.kind] ?? m.kind}</Badge><b className="font-medium">{m.name}</b><span className="text-xs text-subtle">{[m.referenceNo, m.location, m.status, m.owner].filter(Boolean).join(' · ')} ({m.reasons.join(', ')})</span></li>)}</ul>;
function Choices({ legend, options, value, onToggle, required, error }: { legend: string; options: string[]; value: string[]; onToggle: (v: string) => void; required?: boolean; error?: string }) {
  return <fieldset className="mt-3"><legend className="text-xs font-medium text-subtle">{legend}{required && <span className="text-danger"> *</span>}</legend>
    <div className="mt-1 flex flex-wrap gap-1.5">{options.map((x) => <label key={x} className={cn('inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs', value.includes(x) ? 'border-primary bg-primary/10' : 'border-border')}><input type="checkbox" checked={value.includes(x)} onChange={() => onToggle(x)} />{x}</label>)}</div>{error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}</fieldset>;
}
function UrlList({ label, values, onChange, required, error }: { label: string; values: string[]; onChange: (v: string[]) => void; required?: boolean; error?: string }) {
  const rows = values.length ? values : [];
  const enter = (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); onChange([...rows, '']); } };
  return <div className="mt-3 space-y-1.5"><p className="text-xs font-medium text-subtle">{label}{required && <span className="text-danger"> *</span>}</p>
    {rows.map((v, i) => { const bad = v.trim() !== '' && !isValidSourceUrl(v); return <div key={i}><div className="flex gap-2"><Input aria-label={`${label} ${i + 1}`} aria-invalid={bad} placeholder="https://…" value={v} onKeyDown={enter} onChange={(e) => onChange(rows.map((x, j) => (j === i ? e.target.value : x)))} />{(rows.length > 1 || !required) && <Button type="button" size="icon" variant="ghost" aria-label={`Remove link ${i + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}><X className="h-4 w-4" /></Button>}</div>{bad && <p className="text-xs text-warning">Enter the full link, starting with https://</p>}</div>; })}
    <Button type="button" size="sm" variant="ghost" onClick={() => onChange([...rows, ''])}><Plus className="h-4 w-4" />Add link</Button>{error && <p role="alert" className="text-xs text-danger">{error}</p>}</div>;
}
const Row = ({ k, v }: { k: string; v?: ReactNode }) => <div><dt className="text-xs text-subtle">{k}</dt><dd className="break-words text-sm">{v || '—'}</dd></div>;
/** Everything the researcher recorded. Also shown to the salesperson on the lead page. */
export function ResearchFacts({ r }: { r: any }) {
  const link = (x?: string | null) => (x ? <SourceLinks urls={[x]} /> : null);
  return (
    <div className="space-y-3">
      <dl className="grid gap-3 sm:grid-cols-3"><Row k="Industry" v={r.industry} /><Row k="Business type" v={r.businessType} /><Row k="Location" v={[r.city, r.district].filter(Boolean).join(', ')} /><Row k="Address" v={r.address} /><Row k="Phone" v={r.phone} /><Row k="WhatsApp" v={r.whatsapp} /><Row k="Contact person" v={r.contactPerson} /><Row k="Email" v={r.email} /><Row k="Priority" v={r.priority} /><Row k="Website" v={link(r.website)} /><Row k="Facebook" v={link(r.facebook)} /><Row k="Instagram" v={link(r.instagram)} />{r.profileUrls?.length > 0 && <Row k="Other profiles" v={<SourceLinks urls={r.profileUrls} />} />}<Row k="Source platform" v={r.sourcePlatform} /><Row k="Source URLs" v={r.sourceUrls?.length ? <SourceLinks urls={r.sourceUrls} /> : 'Not recorded (legacy record)'} /></dl>
      {r.opportunityFlags?.length > 0 && <div><p className="text-xs text-subtle">Observed</p><p className="mt-1 flex flex-wrap gap-1">{r.opportunityFlags.map((x: string) => <Badge key={x} tone="warning">{x}</Badge>)}</p></div>}
      <div><p className="text-xs text-subtle">Recommended services</p><p className="mt-1 flex flex-wrap gap-1">{(r.services ?? []).map((x: string) => <Badge key={x} tone="primary">{x}</Badge>)}</p></div>
      {r.researchNotes && <div><p className="text-xs text-subtle">Research notes</p><p className="whitespace-pre-wrap text-sm">{r.researchNotes}</p></div>}
    </div>
  );
}
const ResearchView = ({ r }: { r: any }) => <Card title="Research">{<ResearchFacts r={r} />}<p className="mt-3 text-xs text-subtle">Campaign: {r.campaigns.find((c: any) => c.id === r.campaignId)?.name ?? 'None'}</p></Card>;

const OLD_TEXT: [string, string][] = [['description', 'Business description'], ['digitalPresence', 'Digital presence'], ['problems', 'Business problems'], ['opportunities', 'Opportunities'], ['competitors', 'Competitors'], ['findings', 'Findings'], ['methodReason', 'Recommended communication'], ['approvalRemarks', 'Approval remarks'], ['reviewRemarks', 'Review remarks']];
function History({ r, onChange }: { r: any; onChange: () => void }) {
  const old = OLD_TEXT.filter(([k]) => r[k]);
  const formerly = r.legacyStatus && r.legacyStatus !== 'Draft';
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {r.assignment && <Card title="Assignment" className="lg:col-span-2">{r.lead?.ownerId ? <p className="text-sm">{r.names[r.lead.ownerId]} · {r.lead.stage.name}{r.lead.assignedAt ? ` · since ${fmtDateTime(r.lead.assignedAt)}` : ''}</p> : <p className="text-sm text-subtle">Not assigned yet.</p>}
        {r.assignments.length > 0 && <ul className="mt-2 divide-y divide-border text-sm">{r.assignments.map((a: any) => <li key={a.id} className="py-1.5">{a.from ? `${a.from} → ${a.to ?? 'Unassigned'}` : `Assigned to ${a.to}`}<span className="text-xs text-subtle"> · {fmtDateTime(a.at)}{a.by ? ` by ${a.by}` : ''}{a.reason ? ` · ${a.reason}` : ''}</span></li>)}</ul>}</Card>}
      {r.duplicateReason && <Card title="Authorised as a separate lead" className="lg:col-span-2"><p className="text-sm">{r.duplicateReason}<span className="text-xs text-subtle"> · {r.names[r.duplicateById]}</span></p></Card>}
      {(old.length > 0 || formerly) && <Card title="Earlier research and approval" description="Recorded before the approval step was removed. Kept as history." className="lg:col-span-2">
        {formerly && <p className="mb-2 text-sm">Former status: <Badge>{r.legacyStatus}</Badge>{r.approvedAt ? ` Approved ${fmtDateTime(r.approvedAt)}${r.approvedById ? ` by ${r.names[r.approvedById]}` : ''}.` : ''}</p>}
        <dl className="grid gap-3 sm:grid-cols-2">{old.map(([k, label]) => <div key={k}><dt className="text-xs font-semibold text-subtle">{label}</dt><dd className="whitespace-pre-wrap break-words text-sm">{r[k]}</dd></div>)}</dl></Card>}
      {r.communications.length > 0 && <Card title="Earlier communication"><OutreachHistory rows={r.communications} /></Card>}
      {r.emails.length > 0 && <Card title="Earlier emails"><EmailActivities emails={r.emails} canAdd={false} basePath={`/research/${r.id}/emails`} onChange={onChange} canDelete={() => false} /></Card>}
      {r.files.length > 0 && <Card title="Attachments"><div className="flex flex-wrap gap-1.5">{r.files.map((x: any) => <FileChip key={x.id} f={x} />)}</div></Card>}
    </div>
  );
}

export function FileChip({ f }: { f: { id: number; filename: string } }) {
  return <button type="button" onClick={() => download(`/files/${f.id}/download`, undefined, true)} className="inline-flex max-w-[240px] items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs hover:bg-muted"><Paperclip className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{f.filename}</span><Download className="h-3 w-3 shrink-0 text-subtle" /></button>;
}

/* ------------------------------------------------------------------ email activities (shared with the lead profile) */

const emptyEmail = (recipient = '') => ({ recipient, subject: '', content: '', sentAt: toLocalInput(new Date().toISOString()), replyStatus: 'Awaiting Response', replyContent: '', replyAt: '', outcome: '', followUpDate: '', remarks: '' });
export function EmailActivities({ emails, canAdd, basePath, defaultRecipient, onChange, canDelete }: { emails: any[]; canAdd: boolean; basePath: string; defaultRecipient?: string; onChange: () => void; canDelete?: (email: any) => boolean }) {
  const [open, setOpen] = useState(false);
  const [removing, setRemoving] = useState<any | null>(null);
  const [edit, setEdit] = useState<any | null>(null);
  const [e, setE] = useState(emptyEmail(defaultRecipient));
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const start = (x?: any) => {
    setEdit(x ?? null);
    setE(x ? { recipient: x.recipient ?? '', subject: x.subject, content: x.content ?? '', sentAt: toLocalInput(x.sentAt), replyStatus: x.replyStatus, replyContent: x.replyContent ?? '', replyAt: x.replyAt ? toLocalInput(x.replyAt) : '', outcome: x.outcome ?? '', followUpDate: x.followUpDate ? String(x.followUpDate).slice(0, 10) : '', remarks: x.remarks ?? '' } : emptyEmail(defaultRecipient));
    setFiles([]); setOpen(true);
  };
  async function save() {
    setBusy(true);
    try {
      const body = { ...e, sentAt: fromLocalInput(e.sentAt), replyAt: e.replyAt ? fromLocalInput(e.replyAt) : null, content: e.content || null, replyContent: e.replyContent || null, outcome: e.outcome || null, followUpDate: e.followUpDate || null, remarks: e.remarks || null };
      const saved = edit ? await put<{ data: { id: number } }>(`${basePath}/${edit.id}`, body) : await post<{ data: { id: number } }>(basePath, body);
      if (files.length) { const fd = new FormData(); fd.set('entityType', 'email_activity'); fd.set('entityId', String(saved.data.id)); files.forEach((x) => fd.append('files', x)); await api('/files', { method: 'POST', body: fd }); }
      toast.success(edit ? 'Email record updated' : 'Email recorded'); setOpen(false); onChange();
    } catch (err) { toast.error(errMsg(err)); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-2">
      {canAdd && <Button size="sm" onClick={() => start()}><Plus className="h-4 w-4" />Add email activity</Button>}
      {!emails.length ? <div className="rounded-lg border border-dashed border-border p-4 text-center text-sm text-subtle">No emails recorded yet.</div> : emails.map((x) => (
        <article key={x.id} className="rounded-lg border border-border p-3 text-sm">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0"><p className="font-medium">{x.subject}</p><p className="text-xs text-subtle">To {x.recipient ?? '—'} · sent {fmtDateTime(x.sentAt)}{x.user ? ` by ${x.user}` : ''}</p></div>
            <div className="flex shrink-0 items-center gap-1"><Badge tone={x.replyStatus === 'Replied' ? 'success' : x.replyStatus === 'Awaiting Response' ? 'warning' : 'neutral'}>{x.replyStatus}</Badge>{canAdd && <Button size="icon" variant="ghost" aria-label="Edit email record" onClick={() => start(x)}><Pencil className="h-4 w-4" /></Button>}{canDelete?.(x) && <Button size="icon" variant="ghost" className="text-danger" aria-label="Delete email record" onClick={() => setRemoving(x)}><Trash2 className="h-4 w-4" /></Button>}</div>
          </div>
          {x.content && <p className="mt-2 whitespace-pre-wrap break-words rounded bg-muted/40 p-2 text-xs">{x.content}</p>}
          {x.replyContent && <div className="mt-2 rounded border-l-4 border-l-success bg-success/5 p-2 text-xs"><p className="font-medium">Customer reply {x.replyAt ? `· ${fmtDateTime(x.replyAt)}` : ''}</p><p className="whitespace-pre-wrap break-words">{x.replyContent}</p></div>}
          {(x.remarks || x.followUpDate || x.outcome) && <p className="mt-1 text-xs text-subtle">{[x.outcome && `Outcome: ${x.outcome}`, x.followUpDate && `Follow-up ${fmtDate(x.followUpDate)}`, x.remarks].filter(Boolean).join(' · ')}</p>}
          {x.files?.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{x.files.map((fl: any) => <FileChip key={fl.id} f={fl} />)}</div>}
        </article>
      ))}
      <Modal open={open} onOpenChange={setOpen} title={edit ? 'Update email record' : 'Add email activity'} wide footer={<><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button loading={busy} disabled={!e.recipient || !e.subject.trim()} onClick={save}>Save</Button></>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Recipient email" required><Input type="email" value={e.recipient} onChange={(v) => setE({ ...e, recipient: v.target.value })} /></Field>
          <Field label="Sent date & time" required><Input type="datetime-local" value={e.sentAt} onChange={(v) => setE({ ...e, sentAt: v.target.value })} /></Field>
          <div className="sm:col-span-2"><Field label="Email subject" required><Input value={e.subject} onChange={(v) => setE({ ...e, subject: v.target.value })} /></Field></div>
          <div className="sm:col-span-2"><Field label="Complete email content"><Textarea value={e.content} onChange={(v) => setE({ ...e, content: v.target.value })} className="min-h-[120px]" /></Field></div>
          <Field label="Customer reply status"><Select value={e.replyStatus} onChange={(v) => setE({ ...e, replyStatus: v.target.value })}>{EMAIL_REPLY_STATUSES.map((s) => <option key={s}>{s}</option>)}</Select></Field>
          <Field label="Customer reply date"><Input type="datetime-local" value={e.replyAt} disabled={e.replyStatus !== 'Replied'} onChange={(v) => setE({ ...e, replyAt: v.target.value })} /></Field>
          {e.replyStatus === 'Replied' && <div className="sm:col-span-2"><Field label="Customer reply content" required><Textarea value={e.replyContent} onChange={(v) => setE({ ...e, replyContent: v.target.value })} /></Field></div>}
          <Field label="Communication outcome"><Select value={e.outcome} onChange={(v) => setE({ ...e, outcome: v.target.value })}><option value="">—</option>{['Interested', 'Requested information', 'Meeting requested', 'Asked to call', 'Not interested', 'Opt-out'].map((s) => <option key={s}>{s}</option>)}</Select></Field>
          <Field label="Next follow-up date"><Input type="date" value={e.followUpDate} onChange={(v) => setE({ ...e, followUpDate: v.target.value })} /></Field>
          <div className="sm:col-span-2"><Field label="Additional remarks"><Textarea value={e.remarks} className="min-h-[60px]" onChange={(v) => setE({ ...e, remarks: v.target.value })} /></Field></div>
          <div className="sm:col-span-2">
            <input ref={fileRef} type="file" multiple className="sr-only" accept="image/*,.pdf,.eml,.msg,.txt,.doc,.docx" onChange={(v) => setFiles(Array.from(v.target.files ?? []))} />
            <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}><Upload className="h-4 w-4" />Attach email file / screenshot</Button>
            {files.length > 0 && <p className="mt-1 text-xs text-subtle">{files.map((x) => x.name).join(', ')}</p>}
          </div>
        </div>
      </Modal>
      <Confirm open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} danger confirmLabel="Delete" title="Delete this email record?" body={`“${removing?.subject ?? ''}” and its attachments are removed from the history. A copy stays in the Activity Log.`}
        onConfirm={async () => { try { await del(`${basePath}/${removing.id}`); toast.success('Email record deleted'); onChange(); } catch (err) { toast.error(errMsg(err)); throw err; } }} />
    </div>
  );
}

