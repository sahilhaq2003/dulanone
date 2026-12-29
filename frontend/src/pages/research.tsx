/**
 * Lead research → optional email activity → recommended method → submit for approval.
 * Approvers (role permission `leads.approve`) approve / reject / request
 * corrections; approval creates the pipeline lead automatically.
 */
import { ReactNode, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery, useQueryClient, QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, BookOpen, CheckCircle2, ChevronDown, ChevronRight, Download, FileSearch, Mail, Megaphone, Package, Paperclip, Pencil, Phone, Plus, Search, Send, ShieldCheck, Trash2, Upload, UserCheck, XCircle } from 'lucide-react';
import { RESEARCH_SERVICES, EMAIL_REPLY_STATUSES, COMMUNICATION_LABELS, COMMUNICATION_METHODS } from '@dulan/domain';
import { api, get, post, put, del, download, ApiError } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, Confirm, EmptyState, ErrorState, Field, Input, Kpi, Modal, PageHeader, SearchableSelect, Select, Skeleton, Textarea, statusTone } from '@/components/ui';
import { RefSelect } from '@/modules/resources/ResourceForm';
import { cn, fmtDate, fmtDateTime, toLocalInput, fromLocalInput } from '@/lib/utils';
import { usePersistentState } from '@/lib/usePersistentState';
import { CommBadges, OutreachActions, OutreachHistory } from '@/modules/leads/LeadParts';
import { ProbabilityInput } from './leadProfile';
import { ResearchDocuments } from './researchDocuments';

const errMsg = (e: unknown) => (e instanceof ApiError && (e.details as { missing?: string[] })?.missing ? `Complete before submitting: ${(e.details as { missing: string[] }).missing.join(' · ')}` : (e as Error).message);
const STATUS_TONE = (s: string) => (s === 'Pending Approval' || s === 'Corrections Requested' ? 'warning' : statusTone(s));
const STATUS_HELP: Record<string, string> = {
  Draft: 'Research the business, add any available contact activity, choose the recommended communication method, then submit for approval.',
  'Pending Approval': 'Waiting for an approver. The lead is created in the sales pipeline automatically when it is approved.',
  'Corrections Requested': 'An approver asked for corrections — update the research and submit again.',
  Approved: 'Approved — the lead is in the sales pipeline and assigned.',
  Rejected: 'Rejected — no further outreach for this business.',
};
const METHOD_LABEL: Record<string, string> = { email: 'Continue email communication (Lead Research Team)', outbound: 'Forward to Outbound Team (telephone)' };

/* ------------------------------------------------------------------ guide */

const GUIDE_STEPS: { title: string; text: string }[] = [
  { title: 'Create a research record', text: 'Click “Create new lead”. One record per business — the system warns you if the business already exists in DP ONE.' },
  { title: 'Business information', text: 'Enter the company, industry, contact person and a phone or WhatsApp number. Add an email address only when one is available, together with the website and social links you checked.' },
  { title: 'Business research', text: 'Describe the business, its current digital presence, the problems you observed, the opportunities, competitors and your verified findings. Tick the services that fit and set the priority.' },
  { title: 'Record email activity when available', text: 'This step is optional. If you send an email, record the recipient, subject, full text, time and attachments. No reply yet? Choose “Awaiting Response”.' },
  { title: 'Recommend the communication method', text: 'Option A keeps the lead with the Lead Research Team by email; Option B forwards it to the Outbound Team for phone calls. Explain why — the approver makes the final decision.' },
  { title: 'Submit for approval', text: 'The approvers are notified. They approve, reject or request corrections. On approval the lead is created in the sales pipeline automatically and assigned — nothing is typed twice.' },
  { title: 'After approval', text: 'If the lead is assigned to you for email communication, manage it under “My Leads”: record every email and reply, update the follow-up date and the conversion probability.' },
];
const STATUS_GUIDE: [string, string][] = [
  ['Draft', 'Still being researched — only you can see and edit it.'],
  ['Pending Approval', 'Submitted and locked while an approver reviews it.'],
  ['Corrections Requested', 'Returned to you with notes — fix and submit again.'],
  ['Approved', 'Lead created in the sales pipeline and assigned.'],
  ['Rejected', 'Not suitable — the reason is shown on the record.'],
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
      {open && (
        <div className="grid gap-4 border-t border-primary/15 p-4 lg:grid-cols-3">
          <ol className="space-y-3 lg:col-span-2">{GUIDE_STEPS.map((g, i) => (
            <li key={g.title} className="flex gap-3"><span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-fg">{i + 1}</span><span><span className="block text-sm font-medium">{g.title}</span><span className="block text-xs leading-relaxed text-subtle">{g.text}</span></span></li>
          ))}</ol>
          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-subtle">What the statuses mean</p>
            <ul className="space-y-2">{STATUS_GUIDE.map(([st, text]) => <li key={st} className="text-xs"><Badge tone={STATUS_TONE(st)}>{st}</Badge><span className="mt-0.5 block text-subtle">{text}</span></li>)}</ul>
            <p className="mt-3 rounded-md bg-surface p-2 text-xs text-subtle"><b className="text-fg">Good research</b> is specific and verifiable: what you saw, where, and when. Never invent contact details or claims, and stop contacting anyone who opts out.</p>
          </div>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ list / dashboard */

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

/** Super admins choose which roles may approve researched leads (e.g. Marketing Manager). */
function LeadApprovers() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<number | null>(null);
  const q = useQuery({ queryKey: ['research-approvers'], queryFn: () => get<{ data: { id: number; name: string; canApprove: boolean; users: { id: number; name: string }[] }[] }>('/research/approvers'), enabled: open });
  async function toggle(id: number, canApprove: boolean, name: string) {
    setBusy(id);
    try { await put(`/research/approvers/${id}`, { canApprove }); toast.success(canApprove ? `${name} can now approve leads` : `${name} can no longer approve leads`); await qc.invalidateQueries({ queryKey: ['research-approvers'] }); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(null); }
  }
  const roles = q.data?.data ?? [];
  const on = roles.filter((r) => r.canApprove);
  return (
    <Card title="Lead approvers" actions={<Button size="sm" variant="outline" onClick={() => setOpen(!open)}>{open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}{open ? 'Hide' : 'Manage'}</Button>}>
      <p className="text-sm text-subtle">Choose which roles can approve, reject or return researched leads. Super admins can always approve. Everyone in a chosen role is notified of new submissions.</p>
      {open && (q.isError ? <ErrorState error={q.error} retry={() => q.refetch()} /> : q.isLoading ? <Skeleton className="mt-3 h-40" /> : (
        <>
          <p className="mt-3 text-xs text-subtle">{on.length ? `Approvers now: Super Administrator, ${on.map((r) => r.name).join(', ')}` : 'Only super admins can approve right now.'}</p>
          <ul className="mt-2 divide-y divide-border">{roles.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0"><span className="flex items-center gap-2 text-sm font-medium">{r.name}{r.canApprove && <Badge tone="success"><UserCheck className="h-3 w-3" />Approver</Badge>}</span>
                <span className="block truncate text-xs text-subtle">{r.users.length ? r.users.map((x) => x.name).join(', ') : 'No active users in this role'}</span></span>
              <Button size="sm" variant={r.canApprove ? 'outline' : 'primary'} loading={busy === r.id} onClick={() => toggle(r.id, !r.canApprove, r.name)}>{r.canApprove ? 'Remove' : 'Allow approval'}</Button>
            </li>
          ))}</ul>
        </>
      ))}
    </Card>
  );
}

const NO_RESEARCH_FILTERS = { scope: 'mine', status: '', q: '', campaign: '', priority: '', comm: '', assignedTo: '', from: '', to: '' };
export function ResearchHome({ embedded }: { embedded?: boolean }) {
  const { me } = useAuth();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();
  const [f, setF] = usePersistentState('research', NO_RESEARCH_FILTERS);
  const [page, setPage] = useState(1);
  const setFilter = (next: Partial<typeof NO_RESEARCH_FILTERS>) => { setPage(1); setF((x) => ({ ...x, ...next })); };
  // A link such as ?scope=all&status=Pending Approval opens that view once; after that the saved filters apply.
  useEffect(() => {
    const scope = sp.get('scope'), status = sp.get('status');
    if (scope === null && status === null) return;
    setFilter({ ...NO_RESEARCH_FILTERS, scope: scope === 'all' ? 'all' : 'mine', status: status ?? '' });
    const rest = new URLSearchParams(sp); rest.delete('scope'); rest.delete('status');
    setSp(rest, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sp]);
  const { scope, status, q } = f;
  const filtersActive = (Object.keys(NO_RESEARCH_FILTERS) as (keyof typeof NO_RESEARCH_FILTERS)[]).some((k) => k !== 'scope' && f[k] !== '');
  const list = useQuery({ queryKey: ['research', f, page], queryFn: () => get<{ data: any[]; campaigns: { id: number; name: string }[]; counts: Record<string, number>; approver: boolean; reviewer: boolean; total: number; pages: number }>('/research', { ...f, page }), placeholderData: keepPreviousData });
  const [busy, setBusy] = useState(false);
  const d = list.data;
  const create = async () => { setBusy(true); try { const r = await post<{ data: { id: number } }>('/research', {}); nav(`/research/${r.data.id}`); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } };
  const c = d?.counts ?? {};
  const hour = new Date().getHours();
  return (
    <div className="space-y-4">
      <PageHeader title={embedded ? `${hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}, ${me?.name.split(' ')[0] ?? ''}` : 'Lead research'}
        description="Research potential customers, record any available contact activity, recommend the communication method and submit for approval."
        actions={<Button loading={busy} onClick={create}><Plus className="h-4 w-4" />Create new lead</Button>} />
      <ResearchGuide />
      <SalesResources />
      <ResearchDocuments mode="researcher" />
      {me?.isAdmin && <LeadApprovers />}
      {d?.reviewer && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant={scope === 'mine' ? 'primary' : 'outline'} onClick={() => setFilter({ scope: 'mine' })}>My research</Button>
          <Button size="sm" variant={scope === 'all' && !status ? 'primary' : 'outline'} onClick={() => setFilter({ scope: 'all', status: '' })}>All research</Button>
          <Button size="sm" variant={scope === 'all' && status === 'Pending Approval' ? 'primary' : 'outline'} onClick={() => setFilter({ scope: 'all', status: 'Pending Approval' })}><ShieldCheck className="h-4 w-4" />Pending approval</Button>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi label="Drafts" value={c.Draft ?? 0} info="Research you have started but not yet submitted." icon={<Pencil />} onClick={() => setFilter({ status: 'Draft' })} />
        <Kpi label="Pending approval" value={c['Pending Approval'] ?? 0} info="Submitted and waiting for an approver’s decision." tone={c['Pending Approval'] ? 'warning' : undefined} icon={<ShieldCheck />} onClick={() => setFilter({ status: 'Pending Approval' })} />
        <Kpi label="Corrections requested" value={c['Corrections Requested'] ?? 0} info="Returned by an approver — open it, read the note and resubmit." tone={c['Corrections Requested'] ? 'warning' : undefined} icon={<AlertTriangle />} onClick={() => setFilter({ status: 'Corrections Requested' })} />
        <Kpi label="Approved" value={c.Approved ?? 0} info="Approved and created as a lead in the sales pipeline." tone="success" icon={<CheckCircle2 />} onClick={() => setFilter({ status: 'Approved' })} />
        <Kpi label="Rejected" value={c.Rejected ?? 0} info="Not taken forward — the reason is on the record." icon={<XCircle />} onClick={() => setFilter({ status: 'Rejected' })} />
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative sm:w-80"><Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-subtle" /><Input className="pl-8" placeholder="Search company, contact, email, phone…" value={q} onChange={(e) => setFilter({ q: e.target.value })} /></div>
        <Select className="sm:w-56" aria-label="Status" value={status} onChange={(e) => setFilter({ status: e.target.value })}><option value="">All statuses</option>{['Draft', 'Pending Approval', 'Corrections Requested', 'Approved', 'Rejected'].map((s) => <option key={s}>{s}</option>)}</Select>
        <div className="sm:w-52"><SearchableSelect value={f.campaign} onChange={(campaign) => setFilter({ campaign })} placeholder="All campaigns" searchPlaceholder="Search campaign…" options={[{ value: 'none', label: 'No campaign' }, ...(d?.campaigns ?? []).map((x) => ({ value: String(x.id), label: x.name }))]} /></div>
        <Select className="sm:w-auto" aria-label="Priority" value={f.priority} onChange={(e) => setFilter({ priority: e.target.value })}><option value="">All priorities</option>{['High', 'Medium', 'Low'].map((x) => <option key={x}>{x}</option>)}</Select>
        <Select className="sm:w-auto" aria-label="Communication status" value={f.comm} onChange={(e) => setFilter({ comm: e.target.value })}><option value="">All communication</option>{COMMUNICATION_METHODS.map((m) => <option key={m} value={m}>{COMMUNICATION_LABELS[m].sent}</option>)}<option value="none">Nothing recorded</option></Select>
        <Button size="sm" variant={f.assignedTo === 'none' ? 'secondary' : 'ghost'} aria-pressed={f.assignedTo === 'none'} onClick={() => setFilter({ assignedTo: f.assignedTo === 'none' ? '' : 'none' })}>Unassigned</Button>
        {d?.reviewer && f.assignedTo !== 'none' && <div className="sm:w-48"><RefSelect resource="users" placeholder="Assigned to anyone" value={Number(f.assignedTo) || null} onChange={(v) => setFilter({ assignedTo: v ? String(v) : '' })} /></div>}
        <span className="flex items-center gap-1 text-xs text-subtle">Added<Input type="date" className="w-auto" aria-label="Added from" value={f.from} max={f.to || undefined} onChange={(e) => setFilter({ from: e.target.value })} />–<Input type="date" className="w-auto" aria-label="Added to" value={f.to} min={f.from || undefined} onChange={(e) => setFilter({ to: e.target.value })} /></span>
        {filtersActive && <Button size="sm" variant="ghost" onClick={() => setFilter({ ...NO_RESEARCH_FILTERS, scope })}><XCircle className="h-4 w-4" />Reset filters</Button>}
      </div>
      {list.isError ? <ErrorState error={list.error} retry={() => list.refetch()} /> : list.isLoading ? <Skeleton className="h-48" /> : !d?.data.length ? (
        <EmptyState icon={<FileSearch className="h-8 w-8" />} title={filtersActive ? 'Nothing matches' : 'No research yet'} body={filtersActive ? 'Try other filters.' : 'Use “Create new lead” — one record per business.'} />
      ) : (
        <>
          <div className="hidden overflow-x-auto rounded-lg border border-border bg-surface md:block">
            <table className="w-full text-sm">
              <thead className="border-b border-border bg-muted/50 text-xs text-subtle"><tr>{['Company', 'Status', 'Priority', 'Method', 'Campaign', 'Outreach', scope === 'all' ? 'Researcher' : 'Updated', 'Lead'].map((h) => <th key={h} className="px-3 py-2 text-left font-medium">{h}</th>)}</tr></thead>
              <tbody>{d.data.map((r) => (
                <tr key={r.id} className="cursor-pointer border-b border-border last:border-0 hover:bg-muted/40" onClick={() => nav(`/research/${r.id}`)}>
                  <td className="px-3 py-2.5"><p className="font-medium">{r.companyName}</p><p className="text-xs text-subtle">{r.referenceNo} · {[r.industry, r.contactPerson].filter(Boolean).join(' · ')}</p></td>
                  <td className="px-3 py-2.5"><Badge tone={STATUS_TONE(r.status)}>{r.status}</Badge></td>
                  <td className="px-3 py-2.5"><Badge tone={r.priority === 'High' ? 'danger' : r.priority === 'Medium' ? 'warning' : 'neutral'}>{r.priority}</Badge></td>
                  <td className="px-3 py-2.5 text-xs">{(r.finalMethod ?? r.recommendedMethod) === 'email' ? <span className="inline-flex items-center gap-1"><Mail className="h-3.5 w-3.5" />Email</span> : (r.finalMethod ?? r.recommendedMethod) === 'outbound' ? <span className="inline-flex items-center gap-1"><Phone className="h-3.5 w-3.5" />Outbound</span> : '—'}{r.finalMethod && <span className="block text-subtle">final</span>}</td>
                  <td className="px-3 py-2.5 text-xs">{r.campaign ?? <span className="text-subtle">No campaign</span>}</td>
                  <td className="px-3 py-2.5"><CommBadges comm={r.comm} /></td>
                  <td className="px-3 py-2.5 text-xs">{scope === 'all' ? r.researcher : fmtDate(r.updatedAt)}</td>
                  <td className="px-3 py-2.5 text-xs">{r.lead ? <span>{r.lead.referenceNo}<span className="block text-subtle">{r.assignedTo}</span></span> : '—'}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="space-y-2 md:hidden">{d.data.map((r) => (
            <Link key={r.id} to={`/research/${r.id}`} className="block rounded-lg border border-border bg-surface p-3 text-sm">
              <div className="flex items-start justify-between gap-2"><p className="font-medium">{r.companyName}</p><Badge tone={STATUS_TONE(r.status)}>{r.status}</Badge></div>
              <p className="mt-0.5 text-xs text-subtle">{r.referenceNo} · {r.priority} · {r.emails} email(s){r.lead ? ` · ${r.lead.referenceNo}` : ''}</p>
            </Link>
          ))}</div>
          {d.pages > 1 && <div className="flex items-center justify-end gap-2 text-sm"><Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button><span className="text-subtle">Page {page} of {d.pages}</span><Button size="sm" variant="outline" disabled={page >= d.pages} onClick={() => setPage(page + 1)}>Next</Button></div>}
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ form */

type F = Record<string, any>;
const KEYS = ['companyName', 'industry', 'businessType', 'address', 'contactPerson', 'designation', 'phone', 'whatsapp', 'email', 'website', 'facebook', 'instagram', 'linkedin', 'description', 'digitalPresence', 'problems', 'opportunities', 'competitors', 'findings', 'services', 'priority', 'recommendedMethod', 'methodReason', 'campaignId'] as const;
const pick = (r: F): F => Object.fromEntries(KEYS.map((k) => [k, r[k] ?? (k === 'services' ? [] : k === 'campaignId' || k === 'recommendedMethod' ? null : '')]));

function Section({ title, step, children, defaultOpen = true, done, guide }: { title: string; step: string; children: ReactNode; defaultOpen?: boolean; done?: boolean; guide?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="rounded-lg border border-border bg-surface">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left">
        <span className="flex items-center gap-2 text-base font-semibold"><span className={cn('flex h-6 w-6 items-center justify-center rounded-full text-xs', done ? 'bg-success text-white' : 'bg-primary/10 text-primary')}>{done ? '✓' : step}</span>{title}</span>
        <ChevronDown className={cn('h-4 w-4 text-subtle transition-transform', open && 'rotate-180')} />
      </button>
      {open && <div className="border-t border-border p-4">{guide && <p className="mb-4 flex gap-2 rounded-md bg-muted/50 p-2.5 text-xs leading-relaxed text-subtle"><BookOpen className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" /><span>{guide}</span></p>}{children}</div>}
    </section>
  );
}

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

export function ResearchForm() {
  const { id } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['research', 'detail', id], queryFn: () => get<{ data: any }>(`/research/${id}`) });
  const r = q.data?.data;
  const [f, setF] = useState<F | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (r && !dirty) setF(pick(r)); }, [r]); // eslint-disable-line react-hooks/exhaustive-deps
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!r || !f) return <div className="space-y-3"><Skeleton className="h-10 w-80" /><Skeleton className="h-64" /></div>;
  const ro = !r.can.edit;
  const set = (k: string, v: unknown) => { setF((x) => ({ ...x!, [k]: v })); setDirty(true); };
  const T = (k: string, label: string, o: { area?: boolean; type?: string; required?: boolean; placeholder?: string; help?: string; wide?: boolean } = {}) => (
    <div className={o.wide ? 'sm:col-span-2' : undefined}>
      <Field label={label} required={o.required} help={o.help}>
        {o.area ? <Textarea value={f[k] ?? ''} disabled={ro} placeholder={o.placeholder} onChange={(e) => set(k, e.target.value)} className="min-h-[80px]" />
          : <Input type={o.type ?? 'text'} value={f[k] ?? ''} disabled={ro} placeholder={o.placeholder} onChange={(e) => set(k, e.target.value)} />}
      </Field>
    </div>
  );
  async function save(quiet = false) {
    const body: F = { ...f, campaignId: f?.campaignId ?? null };
    for (const k of Object.keys(body)) if (typeof body[k] === 'string' && body[k] === '' && k !== 'companyName') body[k] = null;
    if (!String(body.companyName ?? '').trim()) body.companyName = 'New research';
    await put(`/research/${r.id}`, body);
    setDirty(false);
    if (!quiet) toast.success('Saved');
  }
  const run = async (fn: () => Promise<unknown>, ok: string) => { setBusy(true); try { await fn(); toast.success(ok); setDirty(false); await q.refetch(); } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); } };
  async function uploadAttachments(list: FileList | null) {
    if (!list?.length) return;
    const fd = new FormData(); fd.set('entityType', 'lead_research'); fd.set('entityId', String(r.id)); Array.from(list).forEach((x) => fd.append('files', x));
    await run(() => api('/files', { method: 'POST', body: fd }), 'Attachment uploaded');
    if (fileRef.current) fileRef.current.value = '';
  }
  const businessDone = !!(f.companyName && f.companyName !== 'New research' && f.industry && f.contactPerson && (f.phone || f.whatsapp));
  const researchDone = !!(f.description && f.problems && f.findings && f.services?.length);
  return (
    <div className="space-y-4">
      <PageHeader
        breadcrumbs={<Link to="/research" className="text-xs text-subtle hover:text-primary">Lead research</Link>}
        title={<span className="flex flex-wrap items-center gap-2">{r.companyName}<Badge tone={STATUS_TONE(r.status)}>{r.status}</Badge></span>}
        description={`${r.referenceNo} · researcher ${r.names[r.researcherId] ?? '—'} · created ${fmtDate(r.createdAt)}${r.submittedAt ? ` · submitted ${fmtDateTime(r.submittedAt)}` : ''}`}
        actions={<div className="flex flex-wrap gap-2">
          {r.can.remove && <Button variant="outline" size="sm" onClick={() => setConfirmDelete(true)}><Trash2 className="h-4 w-4" />{r.status === 'Draft' ? 'Delete draft' : 'Delete'}</Button>}
          {r.can.edit && <Button variant="outline" size="sm" loading={busy} disabled={!dirty} onClick={() => run(() => save(true), 'Saved')}>Save draft</Button>}
          {r.can.submit && <Button size="sm" loading={busy} onClick={() => run(async () => { if (dirty) await save(true); await post(`/research/${r.id}/submit`); }, 'Submitted for approval — approvers notified')}><Send className="h-4 w-4" />Submit for approval</Button>}
          {r.can.approve && <Button size="sm" onClick={() => setReview(true)}><ShieldCheck className="h-4 w-4" />Review & decide</Button>}
          {r.lead && <Link to={`/sales/leads/${r.lead.id}`}><Button size="sm" variant="outline">Open lead {r.lead.referenceNo}</Button></Link>}
        </div>}
      />
      <div className={cn('flex items-start gap-2 rounded-lg border p-3 text-sm', r.status === 'Approved' ? 'border-success/40 bg-success/5' : r.status === 'Rejected' ? 'border-danger/40 bg-danger/5' : r.status === 'Draft' ? 'border-primary/30 bg-primary/5' : 'border-warning/40 bg-warning/5')}>
        {r.status === 'Approved' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" /> : r.status === 'Rejected' ? <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />}
        <div>
          <p>{STATUS_HELP[r.status]}</p>
          {r.reviewNotes && r.status !== 'Approved' && <p className="mt-1"><b>{r.status === 'Rejected' ? 'Reason' : 'Approver note'}:</b> {r.reviewNotes} <span className="text-xs text-subtle">— {r.names[r.reviewedById] ?? ''} {fmtDateTime(r.reviewedAt)}</span></p>}
          {r.status === 'Approved' && <p className="mt-1 text-xs">Approved by <b>{r.names[r.approvedById]}</b> on {fmtDateTime(r.approvedAt)} · assigned to <b>{r.names[r.assignedToId]}</b> · {METHOD_LABEL[r.finalMethod]} · {r.priority} priority · initial probability {r.initialProbability}%{r.approvalRemarks ? ` · “${r.approvalRemarks}”` : ''}</p>}
        </div>
      </div>
      {(r.duplicates?.leads.length > 0 || r.duplicates?.clients.length > 0) && r.status !== 'Approved' && (
        <div className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"><p className="flex items-center gap-1.5 font-medium text-warning"><AlertTriangle className="h-4 w-4" />Possible duplicate</p>
          <p className="mt-0.5 text-xs">{r.duplicates.leads.map((l: any) => `Lead ${l.referenceNo} “${l.name}”${l.owner ? ` (owner ${l.owner.name})` : ''}`).concat(r.duplicates.clients.map((c: any) => `Client ${c.referenceNo} “${c.name}”`)).join(' · ')}. On approval the existing lead is linked instead of creating a new one.</p></div>
      )}
      {dirty && <p className="text-xs text-warning">Unsaved changes</p>}

      <Section step="1" title="Business information" done={businessDone} guide="Who the customer is and how to reach them. Use the business’s public details only. Company, industry, contact person and a phone or WhatsApp number are required. Email is optional. The system checks for existing leads and clients with the same name, phone or email.">
        <div className="grid gap-3 sm:grid-cols-2">
          {T('companyName', 'Company name', { required: true })}
          {T('industry', 'Industry', { required: true, placeholder: 'e.g. Hardware, Tourism, Retail' })}
          {T('businessType', 'Business type', { placeholder: 'e.g. Retail shop, Hotel, Distributor' })}
          {T('contactPerson', 'Contact person', { required: true })}
          {T('designation', 'Designation')}
          {T('email', 'Email address (optional)', { type: 'email' })}
          {T('phone', 'Phone number', { type: 'tel', help: 'Phone or WhatsApp is required.' })}
          {T('whatsapp', 'WhatsApp number', { type: 'tel' })}
          {T('address', 'Business address', { area: true, wide: true })}
          {T('website', 'Website URL', { type: 'url', placeholder: 'https://' })}
          {T('facebook', 'Facebook URL', { type: 'url' })}
          {T('instagram', 'Instagram URL', { type: 'url' })}
          {T('linkedin', 'LinkedIn URL', { type: 'url' })}
          <Field label="Campaign (optional)"><Select value={f.campaignId ?? ''} disabled={ro} onChange={(e) => set('campaignId', e.target.value ? Number(e.target.value) : null)}><option value="">No campaign</option>{r.campaigns.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        </div>
      </Section>

      <Section step="2" title="Business research" done={researchDone} guide="Your evidence for why this business needs us. Separate what you verified from assumptions. Describe the problems you actually observed (e.g. no website, inactive Facebook page, poor reviews) and the opportunity. Tick every service that fits and set the priority: High = clear need and reachable decision-maker. Attach screenshots or PDFs as proof.">
        <div className="grid gap-3 sm:grid-cols-2">
          {T('description', 'Business description', { area: true, required: true, wide: true })}
          {T('digitalPresence', 'Existing digital presence', { area: true, wide: true, placeholder: 'Website, social pages, Google Maps, reviews, activity…' })}
          {T('problems', 'Identified business problems', { area: true, required: true })}
          {T('opportunities', 'Potential business opportunities', { area: true })}
          {T('competitors', 'Competitor information', { area: true })}
          {T('findings', 'Research findings', { area: true, required: true, placeholder: 'Verified observations and sources. Mark anything not verified.' })}
          <div className="sm:col-span-2">
            <p className="mb-1.5 text-xs font-medium text-subtle">Recommended services <span className="text-danger">*</span></p>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{RESEARCH_SERVICES.map((s) => {
              const on = (f.services ?? []).includes(s);
              return <label key={s} className={cn('flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors', on ? 'border-primary bg-primary/5 text-primary' : 'border-border hover:bg-muted/50', ro && 'cursor-default opacity-80')}><input type="checkbox" checked={on} disabled={ro} onChange={() => set('services', on ? f.services.filter((x: string) => x !== s) : [...(f.services ?? []), s])} />{s}</label>;
            })}</div>
          </div>
          <Field label="Lead priority" required><Select value={f.priority || 'Medium'} disabled={ro} onChange={(e) => set('priority', e.target.value)}>{['High', 'Medium', 'Low'].map((p) => <option key={p}>{p}</option>)}</Select></Field>
          <div>
            <p className="mb-1 text-xs font-medium text-subtle">Supporting attachments</p>
            {!ro && <><input ref={fileRef} type="file" multiple className="sr-only" accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.txt,.csv" onChange={(e) => uploadAttachments(e.target.files)} /><Button type="button" size="sm" variant="outline" onClick={() => fileRef.current?.click()}><Upload className="h-4 w-4" />Upload files</Button></>}
            <div className="mt-2 flex flex-wrap gap-1.5">{r.files.map((fl: any) => <FileChip key={fl.id} f={fl} />)}{!r.files.length && <span className="text-xs text-subtle">No attachments</span>}</div>
          </div>
        </div>
      </Section>

      <Section step="3" title="Customer communication (optional)" done={r.communications.some((x: any) => x.status === 'confirmed')} guide="Record a WhatsApp message, email or contact form only after you have sent it. An email is not required to submit this research. If you send one, record it here exactly as sent, with the sent time and any attachment (screenshot or .eml/PDF). If the customer has not replied, keep “Awaiting Response”. When a reply arrives, update the reply status, content and date. Add a new record for every further email so the full history is kept.">
        <div className="mb-4 space-y-3 rounded-lg border border-border p-3">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">First contact<CommBadges comm={r.comm} /></p>
          {r.can.addEmail && <OutreachActions basePath={`/research/${r.id}`} whatsapp={f.whatsapp || f.phone} comm={r.comm} onChange={() => q.refetch()} />}
          <OutreachHistory rows={r.communications} />
        </div>
        <EmailActivities emails={r.emails} canAdd={r.can.addEmail} basePath={`/research/${r.id}/emails`} defaultRecipient={f.email} onChange={() => q.refetch()} />
      </Section>

      <Section step="4" title="Recommended communication method" done={!!f.recommendedMethod && (f.methodReason ?? '').length >= 5} guide="Your recommendation for how this customer should be handled next. Choose email if the customer is responsive by email or prefers it; choose the Outbound Team if a phone conversation is the better next step. Always explain why. The approver decides the final method and the responsible employee.">
        <fieldset disabled={ro} className="space-y-2">
          <legend className="sr-only">Recommended communication method</legend>
          {(['email', 'outbound'] as const).map((m) => (
            <label key={m} className={cn('flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm transition-colors', f.recommendedMethod === m ? 'border-primary bg-primary/5' : 'border-border hover:bg-muted/40')}>
              <input type="radio" name="method" className="mt-1" checked={f.recommendedMethod === m} onChange={() => set('recommendedMethod', m)} />
              <span><b>{m === 'email' ? 'Option A — Continue email communication' : 'Option B — Forward to Outbound Team'}</b><span className="block text-xs text-subtle">{m === 'email' ? 'The Lead Research Team keeps managing this lead by email.' : 'The Outbound Sales Team contacts the customer by telephone.'}</span></span>
            </label>
          ))}
          <Field label="Reason for this recommendation" required><Textarea value={f.methodReason ?? ''} onChange={(e) => set('methodReason', e.target.value)} placeholder="e.g. Customer replied asking for a call / prefers email / decision-maker reachable by phone" /></Field>
          <p className="text-xs text-subtle">This is a recommendation — the approver makes the final assignment.</p>
        </fieldset>
      </Section>

      <ReviewModal open={review} onOpenChange={setReview} r={r} onDone={() => { setReview(false); q.refetch(); }} />
      <Confirm open={confirmDelete} onOpenChange={setConfirmDelete} title={r.status === 'Draft' ? 'Delete this draft?' : 'Delete this research record?'} body={r.status === 'Draft' ? 'The draft, its email records and attachments are deleted.' : 'The research record and its attachments are deleted. If it became a lead, the lead and its email history are kept. A copy stays in the Activity Log.'} danger confirmLabel="Delete" onConfirm={async () => { await del(`/research/${r.id}`); toast.success(r.status === 'Draft' ? 'Draft deleted' : 'Research deleted'); nav('/research'); dropResearchFromCache(qc, r.id); }} />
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

/* ------------------------------------------------------------------ approval */

function ReviewModal({ open, onOpenChange, r, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; r: any; onDone: () => void }) {
  const [decision, setDecision] = useState<'approve' | 'corrections' | 'reject'>('approve');
  const [f, setF] = useState({ finalMethod: r.recommendedMethod ?? 'outbound', assignedToId: null as number | null, priority: r.priority ?? 'Medium', initialProbability: 10, remarks: '', campaignId: r.campaignId as number | null });
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try {
      const res = await post<{ data?: { lead: { referenceNo: string }; linked: boolean } }>(`/research/${r.id}/review`, decision === 'approve' ? { decision, ...f, assignedToId: f.assignedToId ?? undefined } : { decision, remarks: f.remarks });
      toast.success(decision === 'approve' ? `Approved — ${res.data?.linked ? 'linked to existing' : 'created'} lead ${res.data?.lead.referenceNo}; employee notified` : decision === 'reject' ? 'Lead rejected' : 'Corrections requested');
      onDone();
    } catch (e) { toast.error(errMsg(e)); } finally { setBusy(false); }
  }
  return (
    <Modal open={open} onOpenChange={onOpenChange} title={`Review: ${r.companyName}`} description="Either approver can decide. Approval creates the sales pipeline lead and notifies the responsible employee." wide
      footer={<><Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant={decision === 'reject' ? 'danger' : 'primary'} loading={busy} disabled={f.remarks.trim().length < 3 || (decision === 'approve' && !f.assignedToId)} onClick={submit}>{decision === 'approve' ? 'Approve & create lead' : decision === 'reject' ? 'Reject' : 'Request corrections'}</Button></>}>
      <div className="mb-4 grid grid-cols-3 gap-2">{([['approve', 'Approve', CheckCircle2], ['corrections', 'Request corrections', Pencil], ['reject', 'Reject', XCircle]] as const).map(([v, l, I]) => (
        <button key={v} type="button" onClick={() => setDecision(v)} className={cn('flex flex-col items-center gap-1 rounded-lg border p-3 text-sm transition-colors', decision === v ? (v === 'reject' ? 'border-danger bg-danger/5 text-danger' : 'border-primary bg-primary/5 text-primary') : 'border-border hover:bg-muted/40')}><I className="h-5 w-5" />{l}</button>
      ))}</div>
      <div className="mb-3 rounded-md bg-muted/40 p-3 text-xs">
        <p><b>Researcher recommends:</b> {METHOD_LABEL[r.recommendedMethod] ?? '—'}{r.methodReason ? ` — ${r.methodReason}` : ''}</p>
        <p className="mt-1"><b>Services:</b> {(r.services ?? []).join(', ') || '—'} · <b>Emails recorded:</b> {r.emails.length} ({r.emails.filter((x: any) => x.replyStatus === 'Replied').length} replied)</p>
      </div>
      {decision === 'approve' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Final communication method" required><Select value={f.finalMethod} onChange={(e) => setF({ ...f, finalMethod: e.target.value })}><option value="email">Email — Lead Research Team</option><option value="outbound">Telephone — Outbound Sales Team</option></Select></Field>
          <Field label="Responsible employee" required><RefSelect resource="users" value={f.assignedToId} onChange={(v) => setF({ ...f, assignedToId: v })} placeholder="Choose employee…" /></Field>
          <Field label="Lead priority" required><Select value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })}>{['High', 'Medium', 'Low'].map((p) => <option key={p}>{p}</option>)}</Select></Field>
          <Field label="Campaign"><Select value={f.campaignId ?? ''} onChange={(e) => setF({ ...f, campaignId: e.target.value ? Number(e.target.value) : null })}><option value="">No campaign</option>{r.campaigns.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <div className="sm:col-span-2"><ProbabilityInput value={f.initialProbability} max={99} onChange={(v) => setF({ ...f, initialProbability: v })} label="Initial conversion probability" /></div>
          <div className="sm:col-span-2"><Field label="Approval remarks" required><Textarea value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} /></Field></div>
        </div>
      ) : (
        <Field label={decision === 'reject' ? 'Reason for rejection' : 'What needs to be corrected?'} required><Textarea value={f.remarks} onChange={(e) => setF({ ...f, remarks: e.target.value })} /></Field>
      )}
    </Modal>
  );
}
