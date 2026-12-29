/** Generic list and detail pages for any resource in the shared registry. */
import { useState, useEffect } from 'react';
import { useParams, useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Download, Archive, Paperclip, Trash2, RotateCcw } from 'lucide-react';
import { RESOURCE_MAP, ResourceDef, FieldDef } from '@dulan/domain';
import { get, del, post, download, Paged } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, Confirm, DataTable, EmptyState, ErrorState, Input, Modal, PageHeader, Pagination, Select, Sheet, Skeleton, statusTone, ColumnDef } from '@/components/ui';
import { money, fmtDate, fmtDateTime, titleCase } from '@/lib/utils';
import { usePersistentState } from '@/lib/usePersistentState';
import { ResourceForm, RefSelect } from './ResourceForm';
import { FilesPanel } from '@/modules/shared/FilesPanel';
import { PackageCampaigns } from './PackageCampaigns';
import { DocumentTile } from '@/modules/shared/DocumentTile';
import { campaignColor, campaignRowStyle, tint } from '@/lib/campaignColor';
import { CUSTOM_CREATE } from './customCreate';

/** Custom detail routes for resources that have richer workspaces. */
export const DETAIL_ROUTES: Record<string, (id: number) => string> = {
  clients: (id) => `/clients/${id}`, leads: (id) => `/sales/leads/${id}`, projects: (id) => `/projects/${id}`, tasks: (id) => `/tasks/${id}`,
  'content-items': (id) => `/social/content/${id}`, invoices: (id) => `/finance/invoices/${id}`, journals: (id) => `/finance/journals/${id}`,
};

export function useRefLabels(def: ResourceDef, rows: Record<string, unknown>[]) {
  const refFields = def.fields.filter((f) => f.type === 'ref' && f.list);
  return useQuery({
    queryKey: ['ref-labels', def.key, rows.map((r) => r.id).join(',')],
    enabled: rows.length > 0 && refFields.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const out: Record<string, Record<number, string>> = {};
      for (const f of refFields) {
        const ids = [...new Set(rows.map((r) => r[f.name]).filter(Boolean))] as number[];
        if (!ids.length) continue;
        const r = await get<{ data: { id: number; label: string }[] }>(`/lookup/${f.ref!.resource}`, { ids: ids.join(',') }).catch(() => ({ data: [] }));
        out[f.name] = Object.fromEntries(r.data.map((x) => [x.id, x.label]));
      }
      return out;
    },
  });
}

export function renderValue(f: FieldDef, v: unknown, labels?: Record<number, string>) {
  if (v === null || v === undefined || v === '') return <span className="text-subtle">—</span>;
  switch (f.type) {
    case 'money': return <span className="tabular">{money(v)}</span>;
    case 'date': return fmtDate(v);
    case 'datetime': return fmtDateTime(v);
    case 'boolean': return v ? 'Yes' : 'No';
    case 'percent': return `${Number(v)}%`;
    case 'ref': return labels?.[v as number] ?? `#${v}`;
    case 'tags': return Array.isArray(v) ? <span className="flex flex-wrap gap-1">{(v as string[]).map((t) => <Badge key={String(t)}>{String(t)}</Badge>)}</span> : String(v);
    case 'url': return <a href={String(v)} target="_blank" rel="noopener noreferrer" className="text-primary underline-offset-2 hover:underline" onClick={(e) => e.stopPropagation()}>{String(v).replace(/^https?:\/\//, '').slice(0, 40)}</a>;
    case 'select': return /status|stage|kind|priority/i.test(f.name) ? <Badge tone={statusTone(String(v))}>{titleCase(String(v))}</Badge> : titleCase(String(v));
    case 'json': return <code className="text-xs">{JSON.stringify(v).slice(0, 60)}</code>;
    default: return String(v).length > 80 ? `${String(v).slice(0, 80)}…` : String(v);
  }
}

const NO_FILTERS: Record<string, string> = {};
export function ResourceListPage({ resourceKey, embedded, presetFilters, title }: { resourceKey?: string; embedded?: boolean; presetFilters?: Record<string, unknown>; title?: string }) {
  const params = useParams();
  const key = resourceKey ?? params.resource!;
  const def = RESOURCE_MAP[key];
  const { can } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [sp, setSp] = useSearchParams();
  const [page, setPage] = useState(1);
  // Lists inside another record (presetFilters) start clean; full lists remember their filters.
  const saved = presetFilters ? null : `list:${key}`;
  const [q, setQ] = usePersistentState(saved && `${saved}:q`, '');
  const [filters, setFilters] = usePersistentState<Record<string, string>>(saved, NO_FILTERS);
  const [sort, setSort] = useState<{ field: string; dir: 'asc' | 'desc' } | undefined>(def?.defaultSort);
  const [editing, setEditing] = useState<Record<string, unknown> | null>(null);
  const [creating, setCreating] = useState(!embedded && sp.get('new') === '1');
  const [showArchived, setShowArchived] = useState(false);
  useEffect(() => { setPage(1); }, [key, q, filters, showArchived]);
  useEffect(() => { setShowArchived(false); }, [key]);
  const query = { page, pageSize: 25, q: q || undefined, sort: sort?.field, dir: sort?.dir, ...presetFilters, ...filters, archived: showArchived ? 'only' : undefined };
  const list = useQuery({ queryKey: ['r', key, query], queryFn: () => get<Paged<Record<string, unknown>>>(`/r/${key}`, query), enabled: !!def, placeholderData: keepPreviousData });
  const labels = useRefLabels(def, list.data?.data ?? []);
  // Packages: tint each row with the colour of the campaign it is offered in.
  const isPackages = key === 'packages';
  const pkgLinks = useQuery({ queryKey: ['package-campaign-links'], queryFn: () => get<{ data: { packageId: number; id: number; code: string; name: string; color: string | null }[] }>('/packages/campaign-links'), enabled: isPackages && !!def && can(def.permissions.view), staleTime: 30_000 });
  const campaignsByPackage = new Map<number, { id: number; name: string; color: string }[]>();
  for (const l of pkgLinks.data?.data ?? []) campaignsByPackage.set(l.packageId, [...(campaignsByPackage.get(l.packageId) ?? []), { id: l.id, name: l.name, color: campaignColor(l) }]);
  // Leads: tint each row with the colour of its campaign.
  const isLeads = key === 'leads';
  const leadCampaignIds = isLeads ? [...new Set((list.data?.data ?? []).map((r) => r.campaignId as number | null).filter((x): x is number => !!x))].sort((a, b) => a - b).join(',') : '';
  const leadCampaigns = useQuery({ queryKey: ['lead-campaigns', leadCampaignIds], queryFn: () => get<{ data: { id: number; name: string; color: string | null }[] }>('/sales/lead-campaigns', { ids: leadCampaignIds }), enabled: !!leadCampaignIds, staleTime: 30_000, placeholderData: keepPreviousData });
  const leadCampaign = (r: Record<string, unknown>) => {
    // Wait for the saved colours, so rows do not flash a different one first.
    if (!r.campaignId || !leadCampaigns.data) return null;
    const c = leadCampaigns.data.data.find((x) => x.id === r.campaignId) ?? { id: r.campaignId as number, name: 'Restricted campaign', color: null };
    return { name: c.name, color: campaignColor(c) };
  };
  if (!def) return <EmptyState title="Unknown section" />;
  if (!can(def.permissions.view)) return <EmptyState title="No access" body="You do not have permission to view this section." />;

  const listFields = def.fields.filter((f) => f.list && (!f.sensitive || can(f.sensitive)));
  const columns: ColumnDef<Record<string, unknown>>[] = listFields.map((f) => ({ key: f.name, header: f.label, sortable: f.type !== 'ref' && f.type !== 'tags', align: f.type === 'money' ? 'right' : undefined, cell: (r) => renderValue(f, r[f.name], labels.data?.[f.name]) }));
  if (isPackages) columns.splice(2, 0, {
    key: '_campaigns', header: 'Campaigns',
    cell: (r) => {
      const cs = campaignsByPackage.get(r.id as number);
      if (!cs?.length) return <span className="text-subtle">—</span>;
      return <span className="flex flex-wrap gap-1">{cs.map((c) => <span key={c.id} className="inline-flex max-w-[14rem] items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium" style={{ borderColor: tint(c.color, 0.35), backgroundColor: tint(c.color, 0.12), color: c.color }}><span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: c.color }} /><span className="truncate">{c.name}</span></span>)}</span>;
    },
  });
  if (isLeads) columns.splice(2, 0, {
    key: '_campaign', header: 'Campaign',
    cell: (r) => {
      const c = leadCampaign(r);
      return c ? <span className="flex max-w-[14rem] items-center gap-1.5" title={c.name}><span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: c.color }} aria-hidden /><span className="truncate">{c.name}</span></span> : <span className="text-subtle">—</span>;
    },
  });
  const rowStyle = isLeads ? (r: Record<string, unknown>) => {
    const c = leadCampaign(r);
    return c ? campaignRowStyle(c.color) : undefined;
  } : isPackages ? (r: Record<string, unknown>) => {
    const c = campaignsByPackage.get(r.id as number)?.[0];
    return c ? campaignRowStyle(c.color) : undefined;
  } : undefined;
  const Custom = CUSTOM_CREATE[key];
  const canCreate = !!def.permissions.create && can(def.permissions.create) && (!def.readOnly || !!Custom) && (def.key !== 'quotations' || !!Custom);
  const filterFields = def.fields.filter((f) => f.filter && f.type === 'select');
  // Leads can also be filtered by campaign and owner.
  const refFilters = key === 'leads' && !presetFilters ? def.fields.filter((f) => f.filter && ['campaignId', 'ownerId'].includes(f.name) && (f.name !== 'campaignId' || can('campaigns.view'))) : [];
  const filtersActive = !!q || Object.values(filters).some(Boolean);
  const open = (r: Record<string, unknown>) => (DETAIL_ROUTES[key] && !showArchived ? nav(DETAIL_ROUTES[key](r.id as number)) : setEditing(r));
  const canSeeArchived = (def.softDelete === 'archived' || def.softDelete === 'active' || def.softDelete === 'statusArchived') && (can('admin.delete') || (!!def.permissions.delete && can(def.permissions.delete)));

  return (
    <div>
      {!embedded && <PageHeader title={title ?? def.plural} description={`${list.data?.total ?? '…'} record(s)`} actions={<>
        {can('reports.export') && <Button variant="outline" size="sm" onClick={() => exportCsv(def, list.data?.data ?? [], labels.data)}><Download className="h-4 w-4" />CSV</Button>}
        {canCreate && <Button onClick={() => setCreating(true)}><Plus className="h-4 w-4" />New {def.label.toLowerCase()}</Button>}
      </>} />}
      <div className="mb-3 flex flex-wrap gap-2">
        {def.search.length > 0 && <Input placeholder={`Search ${def.plural.toLowerCase()}…`} value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" aria-label="Search" />}
        {filterFields.map((f) => (
          <Select key={f.name} value={filters[f.name] ?? ''} onChange={(e) => setFilters((x) => ({ ...x, [f.name]: e.target.value }))} className="w-auto" aria-label={f.label}>
            <option value="">All {f.label.toLowerCase()}</option>
            {f.options!.filter(Boolean).map((o) => <option key={o} value={o}>{titleCase(o)}</option>)}
          </Select>
        ))}
        {refFilters.map((f) => <div key={f.name} className="w-48"><RefSelect resource={f.ref!.resource} value={Number(filters[f.name]) || null} onChange={(v) => setFilters((x) => ({ ...x, [f.name]: v ? String(v) : '' }))} placeholder={`All ${f.label.toLowerCase()}s`} /></div>)}
        {filtersActive && <Button variant="ghost" size="sm" onClick={() => { setQ(''); setFilters({}); }}><RotateCcw className="h-4 w-4" />Reset filters</Button>}
        {canSeeArchived && <Button variant={showArchived ? 'primary' : 'outline'} size="sm" onClick={() => setShowArchived((a) => !a)}><Trash2 className="h-4 w-4" />{showArchived ? 'Showing recycle bin' : 'Recycle bin'}</Button>}
        {embedded && canCreate && <Button size="sm" className="ml-auto" onClick={() => setCreating(true)}><Plus className="h-4 w-4" />Add</Button>}
      </div>
      {list.isError ? <ErrorState error={list.error} retry={() => list.refetch()} /> : (
        <DataTable columns={columns} rows={list.data?.data ?? []} loading={list.isLoading} onRowClick={open} rowStyle={rowStyle} sort={sort} onSort={(field) => setSort((s) => ({ field, dir: s?.field === field && s.dir === 'asc' ? 'desc' : 'asc' }))}
          empty={showArchived ? <EmptyState title="The recycle bin is empty" /> : <EmptyState title={`No ${def.plural.toLowerCase()} yet`} action={canCreate ? <Button size="sm" onClick={() => setCreating(true)}>Create the first one</Button> : undefined} />} />
      )}
      <div className="mt-3 flex justify-end"><Pagination page={page} pages={list.data?.pages ?? 1} onPage={setPage} /></div>
      <Modal open={creating} onOpenChange={(o) => { setCreating(o); if (!o && sp.get('new')) { sp.delete('new'); setSp(sp); } }} title={`New ${def.label.toLowerCase()}`} wide>
        {Custom ? <Custom onDone={() => { setCreating(false); qc.invalidateQueries({ queryKey: ['r', key] }); }} /> : <ResourceForm def={def} presets={presetFilters} onCancel={() => setCreating(false)} onSaved={(r) => { setCreating(false); qc.invalidateQueries({ queryKey: ['r', key] }); if (DETAIL_ROUTES[key] && r.id) nav(DETAIL_ROUTES[key](r.id as number)); else if (key === 'packages' && r.id) { toast.success(`Package ${r.code ?? ''} created. Add documents or connect it to a campaign.`); setEditing(r); } }} />}
      </Modal>
      <Sheet open={!!editing} onOpenChange={(o) => !o && setEditing(null)} title={editing ? `${def.label} ${editing.referenceNo ?? editing.number ?? editing.code ?? `#${editing.id ?? ''}`}` : ''} width="max-w-2xl">
        {editing && <RecordPanel def={def} record={editing} onChanged={() => { qc.invalidateQueries({ queryKey: ['r', key] }); qc.invalidateQueries({ queryKey: ['package-campaign-links'] }); setEditing(null); }} />}
      </Sheet>
    </div>
  );
}

function RecordPanel({ def, record, onChanged }: { def: ResourceDef; record: Record<string, unknown>; onChanged: () => void }) {
  const { can } = useAuth();
  const editable = !def.readOnly && def.permissions.edit && can(def.permissions.edit);
  const entityType = { clients: 'client', leads: 'lead', employees: 'employee', research: 'research', suppliers: 'supplier', 'marketing-plans': 'marketing_plan', 'social-profiles': 'social_profile', proposals: 'proposal', packages: 'package' }[def.key];
  const isPackage = def.key === 'packages';
  return (
    <div className="space-y-6">
      {editable ? <ResourceForm def={def} record={record} onSaved={onChanged} /> : (
        <dl className="grid gap-3 sm:grid-cols-2">{def.fields.filter((f) => !f.sensitive || can(f.sensitive)).map((f) => <div key={f.name}><dt className="text-xs text-subtle">{f.label}</dt><dd className="text-sm">{renderValue(f, record[f.name])}</dd></div>)}</dl>
      )}
      {entityType && <Card title={<span className="flex items-center gap-1.5"><Paperclip className="h-4 w-4" />{isPackage ? 'Package documents' : 'Files'}</span>} description={isPackage ? (editable ? 'Download a formatted package PDF, or upload brochures, price sheets and terms for everyone with catalogue access.' : 'Download the formatted package PDF and any uploaded brochures, price sheets or terms.') : undefined}><FilesPanel entityType={entityType} entityId={record.id as number} readOnly={!editable} leading={isPackage ? (preview) => (
        <DocumentTile featured name="Package brochure" filename="brochure.pdf" mime="application/pdf" meta={`PDF · ${String(record.code ?? record.name ?? '')} · generated from the package details`}
          onPreview={() => preview({ title: `${String(record.name ?? 'Package')} — package brochure`, path: `/packages/${record.id}/pdf`, mime: 'application/pdf' })}
          onDownload={() => download(`/packages/${record.id}/pdf`).catch((e) => toast.error((e as Error).message))} />
      ) : undefined} /></Card>}
      {isPackage && <PackageCampaigns packageId={record.id as number} />}
      <DeleteActions def={def} record={record} onChanged={onChanged} />
    </div>
  );
}

/** What else a permanent delete takes care of, shown in the confirmation (mirrors the server). */
const CONNECTED_NOTE: Record<string, string> = {
  packages: 'It is removed from every campaign that offers it, and its documents go with it. A package used by a client subscription cannot be deleted — set it to Inactive instead.',
  leads: 'Its calls, emails, trial records and lead-only meetings are removed too; a client created from it, and its proposals and deals, are kept.',
  clients: 'Its contacts, subscriptions, content, campaigns, social accounts and draft invoices are removed and its portal logins are disabled. A client with issued, paid or voided invoices or ledger entries is kept (accounting records) — use the recycle bin for those.',
  users: 'If this person has work history (time, timesheets, payroll, invoices), their login and personal details are removed and the history stays under “Deleted user”.',
  projects: 'Its tasks, milestones, risks and checklist are removed; invoices and time entries are kept and simply unlinked.',
  tasks: 'Its sub-tasks and assignments are removed; logged time is kept and unlinked.',
  'content-items': 'Its versions, assignments and publishing jobs are removed.',
  'sales-campaigns': 'Its trial records and package links are removed; its leads are kept and simply unlinked from the campaign.',
};

/**
 * Recycle bin / restore / permanent delete. With the resource's delete permission a record
 * is moved to the recycle bin (or deleted, for resources without a bin); administrators holding
 * `admin.delete` can restore binned records and delete any record permanently.
 * The server still enforces the business rules (e.g. posted ledger records are reversed, not erased).
 */
export function DeleteActions({ def, record, onChanged, compact }: { def: ResourceDef; record: Record<string, unknown>; onChanged: () => void; compact?: boolean }) {
  const { can } = useAuth();
  const [dlg, setDlg] = useState<'bin' | 'permanent' | null>(null);
  const [busy, setBusy] = useState(false);
  const admin = can('admin.delete');
  const hasPerm = !def.readOnly && !!def.permissions.delete && can(def.permissions.delete);
  const binnable = def.softDelete === 'archived' || def.softDelete === 'active' || def.softDelete === 'statusArchived';
  const inBin = (def.softDelete === 'archived' && record.archived === true) || (def.softDelete === 'active' && record.active === false) || (def.softDelete === 'statusArchived' && record.status === 'Archived');
  const canSoft = !!def.softDelete && !inBin && (hasPerm || admin);
  const canRestore = binnable && inBin && (hasPerm || admin);
  const canHardDelete = admin || (!def.softDelete && hasPerm);
  if (!canSoft && !canHardDelete && !canRestore) return null;
  const label = def.label.toLowerCase();
  const connected = CONNECTED_NOTE[def.key];
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    try { await fn(); toast.success(msg); onChanged(); } catch (e) { toast.error((e as Error).message); throw e; }
  };
  return (
    <div className={compact ? 'flex flex-wrap gap-2' : 'flex flex-wrap gap-2 border-t border-border pt-4'}>
      {canRestore && <Button size={compact ? 'sm' : 'md'} variant="outline" loading={busy} onClick={async () => { setBusy(true); try { await run(() => post(`/r/${def.key}/${record.id}/restore`), 'Restored'); } catch { /* toast shown */ } finally { setBusy(false); } }}><RotateCcw className="h-4 w-4" />Restore</Button>}
      {canSoft && <Button size={compact ? 'sm' : 'md'} variant="outline" className="text-danger" onClick={() => setDlg('bin')}>{binnable ? <Trash2 className="h-4 w-4" /> : <Archive className="h-4 w-4" />}{binnable ? 'Move to recycle bin' : 'Mark inactive'}</Button>}
      {canHardDelete && <Button size={compact ? 'sm' : 'md'} variant="outline" className="text-danger" onClick={() => setDlg('permanent')}><Trash2 className="h-4 w-4" />{def.softDelete ? 'Delete forever' : 'Delete'}</Button>}
      <Confirm open={dlg === 'bin'} onOpenChange={(o) => !o && setDlg(null)} danger confirmLabel={binnable ? 'Move to recycle bin' : 'Mark inactive'} title={binnable ? `Move this ${label} to the recycle bin?` : `Mark this ${label} inactive?`} body={binnable ? 'It is hidden from lists but keeps its history. It can be restored from the recycle bin.' : 'It stays on record but is marked inactive.'} onConfirm={() => run(() => del(`/r/${def.key}/${record.id}`), binnable ? 'Moved to the recycle bin' : 'Marked inactive')} />
      <Confirm open={dlg === 'permanent'} onOpenChange={(o) => !o && setDlg(null)} danger confirmLabel="Delete forever" title={`Permanently delete this ${label}?`} body={`The ${label} and its attached files are removed for good. Dependent details go with it; records that must be kept (such as invoices or ledger entries) block the delete. A read-only copy stays in the Activity Log. ${connected ? ` ${connected}` : ''} This cannot be undone.`} onConfirm={() => run(() => del(`/r/${def.key}/${record.id}${def.softDelete ? '?permanent=true' : ''}`), 'Deleted permanently')} />
    </div>
  );
}

/** Recycle-bin / delete buttons for a custom detail page header; goes to `after` once the record is gone. */
export function RecordDeleteButtons({ resource, record, after }: { resource: string; record: Record<string, unknown>; after: string }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const def = RESOURCE_MAP[resource];
  if (!def) return null;
  return <DeleteActions compact def={def} record={record} onChanged={() => { qc.invalidateQueries({ queryKey: ['r', resource] }); qc.invalidateQueries({ queryKey: ['recycle-bin'] }); nav(after); }} />;
}

/** Standalone detail page for resources without a custom workspace (/r/:resource/:id). */
export function ResourceDetailPage() {
  const { resource, id } = useParams();
  const def = RESOURCE_MAP[resource!];
  const nav = useNavigate();
  const r = useQuery({ queryKey: ['r', resource, 'one', id], queryFn: () => get<{ data: Record<string, unknown> }>(`/r/${resource}/${id}`), enabled: !!def });
  if (!def) return <EmptyState title="Unknown section" />;
  return (
    <div className="max-w-4xl">
      <PageHeader title={`${def.label} ${(r.data?.data.referenceNo ?? r.data?.data.name ?? r.data?.data.title ?? '') as string}`} breadcrumbs={<Link to={`/r/${resource}`} className="text-xs text-subtle hover:underline">{def.plural}</Link>} />
      {r.isLoading ? <Skeleton className="h-64" /> : r.isError ? <ErrorState error={r.error} /> : <Card><RecordPanel def={def} record={r.data!.data} onChanged={() => nav(`/r/${resource}`)} /></Card>}
    </div>
  );
}

function exportCsv(def: ResourceDef, rows: Record<string, unknown>[], labels?: Record<string, Record<number, string>>) {
  const fields = def.fields.filter((f) => f.list);
  const cell = (v: unknown) => { let s = v == null ? '' : String(v); if (/^[=+\-@]/.test(s) && !/^-?\d/.test(s)) s = `'${s}`; return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [fields.map((f) => cell(f.label)).join(','), ...rows.map((r) => fields.map((f) => cell(f.type === 'ref' ? labels?.[f.name]?.[r[f.name] as number] ?? r[f.name] : Array.isArray(r[f.name]) ? (r[f.name] as string[]).join('; ') : r[f.name])).join(','))].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' }));
  a.download = `${def.key}-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
}
