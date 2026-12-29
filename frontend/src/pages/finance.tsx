import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Trash2, FileDown, Link2, Eye, Pencil, Send } from 'lucide-react';
import { api, get, post, put, download, newRequestKey, Paged } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { Badge, Button, Card, Confirm, DataTable, EmptyState, ErrorState, Field, Input, Kpi, Modal, PageHeader, SearchableSelect, Select, SelectOption, Skeleton, TabsBar, TabPanel, Textarea, statusTone } from '@/components/ui';
import { RefSelect } from '@/modules/resources/ResourceForm';
import { ResourceListPage, RecordDeleteButtons } from '@/modules/resources/ResourcePages';
import { AccountSelect, LineItemsEditor, LineItem, CUSTOM_CREATE } from '@/modules/resources/customCreate';
import { FilesPanel } from '@/modules/shared/FilesPanel';
import { addDays, fmtDate, money, today, titleCase } from '@/lib/utils';

export function FinanceHome() {
  const { can } = useAuth();
  const [from] = useState(addDays(today(), -365));
  const s = useQuery({ queryKey: ['fin-summary'], queryFn: () => get<{ data: any }>('/finance/summary', { from, to: today() }) });
  const [journal, setJournal] = useState(false);
  const [closeOpen, setCloseOpen] = useState(false);
  const [through, setThrough] = useState(addDays(`${today().slice(0, 7)}-01`, -1));
  return (
    <div className="space-y-4">
      <PageHeader title="Accounting" description="Double-entry ledger in LKR. Every posting balances; closed periods are locked." actions={<>{can('finance.journals.post') && <Button onClick={() => setJournal(true)}><Plus className="h-4 w-4" />Journal entry</Button>}{can('finance.periods.close') && <Button variant="outline" onClick={() => setCloseOpen(true)}>Close period</Button>}</>} />
      {s.data && <div className="grid gap-3 sm:grid-cols-3"><Kpi label="Outstanding receivables" value={money(s.data.data.outstanding)} hint={`${s.data.data.overdueCount} overdue`} /><Kpi label="Income (12 months)" value={money(s.data.data.months.reduce((a: number, m: any) => a + Number(m.income), 0))} /><Kpi label="Profit (12 months)" value={money(s.data.data.months.reduce((a: number, m: any) => a + Number(m.profit), 0))} /></div>}
      <TabsBar value="journals" onChange={() => undefined} tabs={[{ value: 'journals', label: 'Journals' }]}>
        <TabPanel value="journals"><ResourceListPage resourceKey="journals" embedded /></TabPanel>
      </TabsBar>
      <div className="grid gap-4 lg:grid-cols-2"><Card title="Chart of accounts"><ResourceListPage resourceKey="accounts" embedded /></Card><Card title="Suppliers"><ResourceListPage resourceKey="suppliers" embedded /></Card></div>
      <JournalDialog open={journal} onOpenChange={setJournal} />
      <Modal open={closeOpen} onOpenChange={setCloseOpen} title="Close accounting period" description="No postings will be allowed on or before this date. This cannot be reopened from the application." footer={<Button variant="danger" onClick={async () => { try { await post('/finance/periods/close', { through }); toast.success(`Books closed through ${through}`); setCloseOpen(false); } catch (e) { toast.error((e as Error).message); } }}>Close books</Button>}>
        <Field label="Close books through"><Input type="date" value={through} onChange={(e) => setThrough(e.target.value)} /></Field>
      </Modal>
    </div>
  );
}

function JournalDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ date: today(), description: '', reference: '' });
  const [lines, setLines] = useState([{ account: '', debit: '', credit: '' }, { account: '', debit: '', credit: '' }]);
  const [key, setKey] = useState(newRequestKey);
  const d = lines.reduce((a, l) => a + Math.round(Number(l.debit || 0) * 100), 0), c = lines.reduce((a, l) => a + Math.round(Number(l.credit || 0) * 100), 0);
  return (
    <Modal open={open} onOpenChange={onOpenChange} wide title="Journal entry" footer={<Button disabled={d !== c || d === 0} onClick={async () => {
      try { await post('/finance/journals', { ...f, lines: lines.filter((l) => l.account).map((l) => ({ account: l.account, debit: l.debit || '0', credit: l.credit || '0' })), requestKey: key }); toast.success('Journal posted'); setKey(newRequestKey()); onOpenChange(false); qc.invalidateQueries({ queryKey: ['r', 'journals'] }); } catch (e) { toast.error((e as Error).message); }
    }}>Post journal</Button>}>
      <div className="grid gap-3 sm:grid-cols-3"><Field label="Date"><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field><Field label="Reference"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field><div className="sm:col-span-3"><Field label="Description" required><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div></div>
      <div className="mt-3 space-y-2">{lines.map((l, i) => <div key={i} className="grid grid-cols-12 gap-2"><div className="col-span-6"><AccountSelect value={l.account} onChange={(v) => setLines(lines.map((x, k) => (k === i ? { ...x, account: v } : x)))} /></div><Input className="col-span-2" placeholder="Debit" aria-label="Debit" inputMode="decimal" value={l.debit} onChange={(e) => setLines(lines.map((x, k) => (k === i ? { ...x, debit: e.target.value, credit: e.target.value ? '' : x.credit } : x)))} /><Input className="col-span-2" placeholder="Credit" aria-label="Credit" inputMode="decimal" value={l.credit} onChange={(e) => setLines(lines.map((x, k) => (k === i ? { ...x, credit: e.target.value, debit: e.target.value ? '' : x.debit } : x)))} /><Button variant="ghost" size="icon" aria-label="Remove line" disabled={lines.length <= 2} onClick={() => setLines(lines.filter((_, k) => k !== i))}><Trash2 className="h-4 w-4" /></Button></div>)}</div>
      <div className="mt-2 flex items-center justify-between text-sm"><Button variant="outline" size="sm" onClick={() => setLines([...lines, { account: '', debit: '', credit: '' }])}>Add line</Button><span className={d === c ? 'text-success' : 'text-danger'}>Debits {money(d / 100)} · Credits {money(c / 100)} {d === c ? '✓ balanced' : '— must balance'}</span></div>
    </Modal>
  );
}

export function JournalDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['journal', id], queryFn: () => get<{ data: any }>(`/finance/journals/${id}`) });
  const [rev, setRev] = useState(false);
  if (q.isError) return <ErrorState error={q.error} />;
  if (!q.data) return <Skeleton className="h-64" />;
  const j = q.data.data;
  return (
    <div className="max-w-4xl space-y-4">
      <PageHeader title={`Journal ${j.number ?? j.id}`} description={`${fmtDate(j.entryDate)} · ${titleCase(j.kind)} · by ${j.createdBy.name}`} breadcrumbs={<Link to="/finance" className="text-xs text-subtle hover:underline">Accounting</Link>} actions={can('finance.journals.post') && !j.reversedBy && !j.reversalOfId && j.kind === 'journal' && <Button variant="outline" onClick={() => setRev(true)}>Reverse</Button>} />
      <Card><p className="text-sm">{j.description}</p>{j.reversedBy && <p className="mt-1 text-sm text-warning">Reversed by {j.reversedBy.number}</p>}{j.reversalOf && <p className="mt-1 text-sm">Reversal of <Link className="text-primary" to={`/finance/journals/${j.reversalOf.id}`}>{j.reversalOf.number}</Link></p>}</Card>
      <DataTable rows={j.lines} columns={[{ key: 'account', header: 'Account', cell: (l) => `${l.account.code} · ${l.account.name}` }, { key: 'debit', header: 'Debit', align: 'right', cell: (l) => (Number(l.debit) ? money(l.debit) : '') }, { key: 'credit', header: 'Credit', align: 'right', cell: (l) => (Number(l.credit) ? money(l.credit) : '') }, { key: 'memo', header: 'Memo', cell: (l) => l.memo ?? '' }]} />
      <Card title="Supporting documents"><FilesPanel entityType="journal" entityId={j.id} /></Card>
      <Confirm open={rev} onOpenChange={setRev} requireReason title="Reverse this journal?" body="A new reversing journal is posted (in the current open period if the original period is closed). The original stays unchanged." confirmLabel="Post reversal" onConfirm={async (reason) => { await post(`/finance/journals/${j.id}/reverse`, { reason }); toast.success('Reversal posted'); q.refetch(); }} />
    </div>
  );
}

export function InvoicesPage() {
  const nav = useNavigate();
  const { can } = useAuth();
  return <div><PageHeader title="Invoices" actions={can('finance.invoices.manage') && <Button onClick={() => nav('/finance/invoices/new')}><Plus className="h-4 w-4" />New invoice</Button>} /><ResourceListPage resourceKey="invoices" embedded /></div>;
}

type Billing = { name: string; registrationNo: string; address: string; contactName: string; contactDesignation: string; phone: string; phone2: string; email: string; reference: string; tin: string; vat: string };
const BILLING_FIELDS: { key: keyof Billing; label: string; multiline?: boolean }[] = [
  { key: 'name', label: 'Company name' }, { key: 'registrationNo', label: 'Registration no.' }, { key: 'address', label: 'Billing address', multiline: true },
  { key: 'contactName', label: 'Contact person' }, { key: 'contactDesignation', label: 'Designation' }, { key: 'phone', label: 'Primary telephone' }, { key: 'phone2', label: 'Secondary telephone' },
  { key: 'email', label: 'Email' }, { key: 'reference', label: 'Client reference no.' }, { key: 'tin', label: 'TIN' }, { key: 'vat', label: 'VAT no.' },
];

/** Bill To: filled from the client profile and the chosen billing contact; any field can be overridden for this invoice. */
function BillToPanel({ clientId, contactId, setContactId, overrides, setOverrides }: { clientId: number; contactId: number | null; setContactId: (id: number | null) => void; overrides: Partial<Billing>; setOverrides: (o: Partial<Billing>) => void }) {
  const q = useQuery({ queryKey: ['client-billing', clientId, contactId], queryFn: () => get<{ data: { billing: Billing & { contactId: number | null }; contacts: { id: number; name: string; role: string | null; isPrimary: boolean; isBilling: boolean }[] } }>(`/finance/clients/${clientId}/billing`, { contactId: contactId ?? undefined }) });
  const [editing, setEditing] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const { can } = useAuth();
  const qc = useQueryClient();
  if (q.isError) return <ErrorState error={q.error} />;
  if (!q.data) return <Skeleton className="h-28" />;
  const { billing, contacts } = q.data.data;
  const value = (k: keyof Billing) => overrides[k] ?? billing[k] ?? '';
  const shown = BILLING_FIELDS.filter((f) => value(f.key).trim());
  const profileKeys = ['address', 'registrationNo', 'phone', 'phone2', 'email', 'tin', 'vat'] as const;
  const toProfile = Object.fromEntries(profileKeys.filter((k) => overrides[k] !== undefined && overrides[k] !== billing[k]).map((k) => [k, overrides[k]]));
  const saveToProfile = async () => {
    setSavingProfile(true);
    try {
      await put(`/finance/clients/${clientId}/billing`, toProfile);
      const rest = { ...overrides };
      for (const k of Object.keys(toProfile)) delete rest[k as keyof Billing];
      setOverrides(rest);
      await qc.invalidateQueries({ queryKey: ['client-billing', clientId] });
      toast.success('Saved to the client profile. Future invoices fill these in automatically.');
    } catch (e) { toast.error((e as Error).message); } finally { setSavingProfile(false); }
  };
  const noAddress = !billing.address?.trim();
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="text-xs font-semibold uppercase tracking-wide text-subtle">Bill to</p>
        {contacts.length > 0 && (
          <Select className="ml-auto h-8 w-auto text-xs" aria-label="Billing contact" value={contactId ?? billing.contactId ?? ''} onChange={(e) => setContactId(e.target.value ? Number(e.target.value) : null)}>
            {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}{c.role ? ` · ${c.role}` : ''}{c.isBilling ? ' (billing)' : c.isPrimary ? ' (primary)' : ''}</option>)}
          </Select>
        )}
        <Button variant="ghost" size="sm" className={contacts.length ? '' : 'ml-auto'} onClick={() => setEditing((v) => !v)}>{editing ? 'Done' : 'Edit for this invoice'}</Button>
      </div>
      {editing ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {BILLING_FIELDS.map((f) => (
            <div key={f.key} className={f.multiline ? 'sm:col-span-2' : ''}>
              <Field label={f.label} help={overrides[f.key] !== undefined ? 'Changed for this invoice only' : undefined}>
                {f.multiline
                  ? <Textarea rows={3} value={value(f.key)} onChange={(e) => setOverrides({ ...overrides, [f.key]: e.target.value })} />
                  : <Input value={value(f.key)} onChange={(e) => setOverrides({ ...overrides, [f.key]: e.target.value })} />}
              </Field>
            </div>
          ))}
          {Object.keys(overrides).length > 0 && <div className="sm:col-span-2"><Button variant="outline" size="sm" onClick={() => setOverrides({})}>Use the client profile again</Button></div>}
        </div>
      ) : (<>
        {noAddress && !editing && (
          <div className="mb-3 rounded-md border border-warning/40 bg-warning/5 p-2">
            <Field label="Client address" help="This client has no address yet. Type it here; it prints under Bill To on this invoice.">
              <Textarea rows={3} placeholder="Building / street, city, country (one per line)" value={overrides.address ?? ''} onChange={(e) => setOverrides({ ...overrides, address: e.target.value })} />
            </Field>
          </div>
        )}
        <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[150px_1fr]">
          {shown.filter((f) => !(noAddress && f.key === 'address')).map((f) => <div key={f.key} className="contents"><dt className="text-subtle">{f.label}</dt><dd className="whitespace-pre-line break-words">{value(f.key)}{overrides[f.key] !== undefined && <span className="ml-1 text-[11px] text-warning">(edited)</span>}</dd></div>)}
          {!shown.length && <p className="text-sm text-subtle">No billing details on the client profile yet.</p>}
        </dl>
      </>)}
      {Object.keys(toProfile).length > 0 && can('clients.edit') && (
        <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-muted/50 p-2 text-xs">
          <span className="text-subtle">Changed here: {Object.keys(toProfile).map((k) => BILLING_FIELDS.find((f) => f.key === k)?.label.toLowerCase()).join(', ')}.</span>
          <Button size="sm" variant="outline" className="ml-auto" loading={savingProfile} onClick={saveToProfile}>Save to client profile</Button>
        </div>
      )}
      <p className="mt-2 text-[11px] text-subtle">Empty fields are left off the invoice. The details are saved with the invoice when it is issued, so later profile changes do not alter it.</p>
    </div>
  );
}

const blankForm = () => ({ clientId: null as number | null, projectId: null as number | null, billingItemId: null as number | null, issueDate: today(), dueDate: addDays(today(), 7), description: '', paymentTerms: '', servicePeriod: '', projectRef: '', currency: 'LKR', fxRate: '1', discount: '0', revenueAccount: '' });

/** New invoice, or edit a Draft / Pro Forma (route /finance/invoices/:id/edit). */
export function NewInvoicePage() {
  const nav = useNavigate();
  const { id } = useParams();
  const editId = id ? Number(id) : null;
  const [sp] = useSearchParams();
  const [f, setF] = useState(() => ({ ...blankForm(), clientId: sp.get('clientId') ? Number(sp.get('clientId')) : null, billingItemId: sp.get('billingItemId') ? Number(sp.get('billingItemId')) : null }));
  const [items, setItems] = useState<LineItem[]>([{ description: '', quantity: '1', unitPrice: '', discount: '0', kind: 'service' }]);
  const [contactId, setContactId] = useState<number | null>(null);
  const [overrides, setOverrides] = useState<Partial<Billing>>({});
  const [key] = useState(newRequestKey);
  const [busy, setBusy] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(!editId);
  const existing = useQuery({ queryKey: ['invoice', String(editId)], enabled: !!editId, queryFn: () => get<{ data: any }>(`/finance/invoices/${editId}`) });
  const refs = useQuery({ queryKey: ['finance-references', f.clientId], queryFn: () => get<{ data: SelectOption[] }>('/finance/references', { clientId: f.clientId ?? undefined }), staleTime: 60_000 });
  useEffect(() => {
    const inv = existing.data?.data;
    if (!inv || loaded) return;
    const d = inv.details?.draft;
    if (d) {
      setF({ ...blankForm(), ...d, projectId: d.projectId ?? null, billingItemId: d.billingItemId ?? null, revenueAccount: d.revenueAccount ?? '', paymentTerms: d.paymentTerms ?? '', servicePeriod: d.servicePeriod ?? '', projectRef: d.projectRef ?? '' });
      setItems(d.items.map((i: any) => ({ ...i, taxRate: i.taxRate ?? '', accountCode: i.accountCode ?? null })));
      setContactId(d.contactId ?? null);
      setOverrides(d.billing ?? {});
    }
    setLoaded(true);
  }, [existing.data, loaded]);
  const status = existing.data?.data?.status as string | undefined;
  if (editId && existing.isError) return <ErrorState error={existing.error} />;
  if (editId && (!loaded || !existing.data)) return <Skeleton className="h-96" />;
  if (editId && status && status !== 'DRAFT' && status !== 'PRO_FORMA') return <EmptyState title="Issued invoices cannot be edited" body="Void the invoice and issue a new one." />;

  const payload = (mode: 'DRAFT' | 'PRO_FORMA' | 'ISSUED') => ({
    ...f, mode, revenueAccount: f.revenueAccount || undefined, projectId: f.projectId ?? undefined, billingItemId: f.billingItemId ?? undefined,
    items: items.map((i) => ({ ...i, unitPrice: i.unitPrice.trim().replace(/,/g, ''), discount: (i.discount || '0').trim().replace(/,/g, ''), quantity: i.quantity.trim(), taxRate: i.taxRate || undefined, kind: i.kind ?? 'service', accountCode: i.kind === 'ad_funds' ? null : i.accountCode || null })),
    contactId: contactId ?? undefined, billing: Object.keys(overrides).length ? overrides : undefined, requestKey: key,
  });
  const run = async (label: string, fn: () => Promise<void>) => { setBusy(label); try { await fn(); } catch (e) { toast.error((e as Error).message); } finally { setBusy(null); } };
  // Open the tab during the click: browsers block window.open() called after an await.
  const preview = () => {
    const w = window.open('', '_blank');
    return run('preview', async () => {
      try {
        const res = await api<Response>('/finance/invoices/preview-pdf', { method: 'POST', body: payload(status === 'PRO_FORMA' ? 'PRO_FORMA' : editId ? 'DRAFT' : 'ISSUED'), raw: true });
        const url = URL.createObjectURL(await res.blob());
        if (w) w.location.href = url;
        else { const a = document.createElement('a'); a.href = url; a.download = 'invoice-preview.pdf'; a.click(); }
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } catch (e) { w?.close(); throw e; }
    });
  };
  const save = (mode: 'DRAFT' | 'PRO_FORMA') => run(mode, async () => {
    const r = editId ? await put<{ data: { id: number; number: string } }>(`/finance/invoices/${editId}`, payload(mode)) : await post<{ data: { id: number; number: string } }>('/finance/invoices', payload(mode));
    toast.success(`${mode === 'DRAFT' ? 'Draft' : 'Pro forma'} ${r.data.number} saved. Nothing was posted to the ledger.`);
    nav(`/finance/invoices/${r.data.id}`);
  });
  const issue = () => run('issue', async () => {
    if (!window.confirm('Issue this invoice? It gets the next invoice number and is posted to the ledger. It can then only be voided, not edited.')) return;
    let invId = editId;
    if (editId) { await put(`/finance/invoices/${editId}`, payload(status === 'PRO_FORMA' ? 'PRO_FORMA' : 'DRAFT')); await post(`/finance/invoices/${editId}/issue`, { requestKey: key }); }
    else invId = (await post<{ data: { id: number } }>('/finance/invoices', payload('ISSUED'))).data.id;
    toast.success('Invoice issued and posted');
    nav(`/finance/invoices/${invId}`);
  });
  const missing = [
    !f.clientId && 'choose a client',
    f.description.trim().length < 3 && 'enter a description (at least 3 characters)',
    items.some((i) => !i.description.trim()) && 'give every line a description',
    items.some((i) => i.unitPrice.trim() === '' || !/^\d+(\.\d{1,2})?$/.test(i.unitPrice.trim().replace(/,/g, ''))) && 'enter a unit price on every line (numbers only, e.g. 15000.00)',
    items.some((i) => !/^\d+(\.\d{1,3})?$/.test(i.quantity.trim())) && 'enter a valid quantity on every line',
  ].filter(Boolean) as string[];
  /** Buttons stay clickable; when something is missing they say what instead of silently doing nothing. */
  const guard = (fn: () => void) => () => { if (busy) return; if (missing.length) { toast.error(`Before saving, ${missing.join(', ')}.`); return; } fn(); };
  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader title={editId ? `Edit ${existing.data?.data?.number ?? 'invoice'}` : 'New invoice'} description={editId ? (status === 'PRO_FORMA' ? 'Pro forma invoice · not posted' : 'Draft · not posted') : undefined} breadcrumbs={<Link to="/finance/invoices" className="text-xs text-subtle hover:underline">Invoices</Link>} />
      <Card>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Client" required><RefSelect resource="clients" value={f.clientId} onChange={(v) => { setF({ ...f, clientId: v, projectId: null }); setContactId(null); setOverrides({}); }} /></Field>
          <Field label="Project"><RefSelect resource="projects" value={f.projectId} onChange={(v) => setF({ ...f, projectId: v })} /></Field>
          <Field label="Default revenue account" help="Used for service lines without their own account"><AccountSelect type="INCOME" value={f.revenueAccount} onChange={(v) => setF({ ...f, revenueAccount: v })} /></Field>
          <Field label="Issue date"><Input type="date" value={f.issueDate} onChange={(e) => setF({ ...f, issueDate: e.target.value })} /></Field>
          <Field label="Due date"><Input type="date" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} /></Field>
          <Field label="Currency / rate" help="LKR per unit of foreign currency"><div className="flex gap-1"><Input value={f.currency} maxLength={3} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase(), fxRate: e.target.value.toUpperCase() === 'LKR' ? '1' : f.fxRate })} className="w-20" /><Input value={f.fxRate} disabled={f.currency === 'LKR'} onChange={(e) => setF({ ...f, fxRate: e.target.value })} /></div></Field>
          {f.clientId && <div className="sm:col-span-3"><BillToPanel clientId={f.clientId} contactId={contactId} setContactId={(c) => { setContactId(c); }} overrides={overrides} setOverrides={setOverrides} /></div>}
          <div className="sm:col-span-3"><Field label="Description" required><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
          <Field label="Service period"><Input value={f.servicePeriod} onChange={(e) => setF({ ...f, servicePeriod: e.target.value })} /></Field>
          <Field label="Agreement / project ref" help="Pick a project, trial or contract reference, or type your own"><SearchableSelect creatable value={f.projectRef} onChange={(v) => setF({ ...f, projectRef: v })} placeholder="Select reference…" searchPlaceholder="Search or type a reference…" loading={refs.isLoading} options={refs.data?.data ?? []} /></Field>
          <Field label="Overall discount"><Input inputMode="decimal" value={f.discount} onChange={(e) => setF({ ...f, discount: e.target.value })} /></Field>
        </div>
        <div className="mt-4"><LineItemsEditor items={items} onChange={setItems} allocation={{ defaultAccountLabel: f.revenueAccount ? `default revenue account ${f.revenueAccount}` : 'the default revenue account' }} /></div>
        <div className="mt-3"><Field label="Payment terms" help="Several paragraphs are fine: the PDF grows the section and moves bank details down."><Textarea rows={4} value={f.paymentTerms} onChange={(e) => setF({ ...f, paymentTerms: e.target.value })} /></Field></div>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <p className="mr-auto text-xs text-subtle">Drafts and pro formas are not posted to the ledger and keep the invoice number sequence untouched until issued.</p>
          {missing.length > 0 && <p className="w-full text-right text-xs text-warning">To continue: {missing.join(' · ')}</p>}
          <Button variant="ghost" loading={busy === 'preview'} disabled={!!busy} onClick={guard(preview)}><Eye className="h-4 w-4" />Preview PDF</Button>
          <Button variant="outline" loading={busy === 'DRAFT'} disabled={!!busy} onClick={guard(() => save('DRAFT'))}>Save draft</Button>
          <Button variant="outline" loading={busy === 'PRO_FORMA'} disabled={!!busy} onClick={guard(() => save('PRO_FORMA'))}>Save as pro forma</Button>
          <Button loading={busy === 'issue'} disabled={!!busy} onClick={guard(issue)}>Issue invoice</Button>
        </div>
      </Card>
    </div>
  );
}

export function InvoiceDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ['invoice', id], queryFn: () => get<{ data: any }>(`/finance/invoices/${id}`) });
  const [pay, setPay] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [r, setR] = useState({ amount: '', date: today(), bankAccount: '', reference: '', method: 'Bank transfer' });
  const [key, setKey] = useState(newRequestKey);
  const [link, setLink] = useState('');
  const [review, setReview] = useState<any>(null);
  const qc = useQueryClient();
  if (q.isError) return <ErrorState error={q.error} />;
  if (!q.data) return <Skeleton className="h-96" />;
  const inv = q.data.data;
  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader title={`Invoice ${inv.number}`} description={<>{inv.client.name} · issued {fmtDate(inv.issueDate)} · due {fmtDate(inv.dueDate)} · <Badge tone={statusTone(inv.status)}>{inv.status}</Badge> <Badge tone={/pending/.test(inv.paymentStage) ? 'warning' : /rejected/.test(inv.paymentStage) ? 'danger' : 'neutral'}>{inv.paymentStage}</Badge></>} breadcrumbs={<Link to="/finance/invoices" className="text-xs text-subtle hover:underline">Invoices</Link>}
        actions={<>
          {(inv.status === 'DRAFT' || inv.status === 'PRO_FORMA') && <RecordDeleteButtons resource="invoices" record={inv} after="/finance/invoices" />}
          {can('finance.invoices.manage') && (inv.status === 'DRAFT' || inv.status === 'PRO_FORMA') && <Button variant="outline" onClick={() => nav(`/finance/invoices/${inv.id}/edit`)}><Pencil className="h-4 w-4" />Edit</Button>}
          {can('finance.invoices.manage') && (inv.status === 'DRAFT' || inv.status === 'PRO_FORMA') && <Button onClick={async () => { if (!window.confirm('Issue this invoice? It gets the next invoice number and is posted to the ledger.')) return; try { const x = await post<{ data: { number: string } }>(`/finance/invoices/${inv.id}/issue`, { requestKey: key }); setKey(newRequestKey()); toast.success(`Issued as ${x.data.number}`); q.refetch(); } catch (e) { toast.error((e as Error).message); } }}><Send className="h-4 w-4" />Issue invoice</Button>}
          <Button variant="outline" onClick={() => download(`/finance/invoices/${inv.id}/pdf`, undefined, true)}><FileDown className="h-4 w-4" />PDF</Button>
          {can('finance.invoices.manage') && ['ISSUED', 'PARTIAL', 'PAID'].includes(inv.status) && <Button variant="outline" onClick={async () => { const x = await post<{ data: { url: string } }>(`/finance/invoices/${inv.id}/link`); setLink(x.data.url); }}><Link2 className="h-4 w-4" />Payment link</Button>}
          {can('finance.receipts.manage') && ['ISSUED', 'PARTIAL'].includes(inv.status) && <Button onClick={() => { setR({ ...r, amount: inv.balance }); setPay(true); }}>Record payment</Button>}
          {can('finance.invoices.manage') && can('finance.receipts.manage') && ['PARTIAL', 'PAID'].includes(inv.status) && Number(inv.paid) > 0 && <RefundVoid inv={inv} onDone={() => q.refetch()} />}
          {can('finance.invoices.manage') && ['ISSUED', 'PARTIAL', 'PAID'].includes(inv.status) && <Button variant="outline" className="text-danger" onClick={() => setVoidOpen(true)}>Void</Button>}
        </>} />
      {link && <Card><p className="text-sm">Share this link with the client (valid 30 days): <code className="break-all">{link}</code></p></Card>}
      <div className="grid gap-3 sm:grid-cols-4"><Kpi label="Total" value={money(inv.total)} /><Kpi label="Paid" value={money(inv.paid)} tone="success" /><Kpi label="Balance" value={money(inv.balance)} tone={Number(inv.balance) > 0 ? 'warning' : undefined} /><Kpi label="VAT" value={money(inv.taxAmount)} /></div>
      {(inv.status === 'DRAFT' || inv.status === 'PRO_FORMA') && <Card><p className="text-sm text-warning">{inv.status === 'DRAFT' ? 'Draft' : 'Pro forma'} — not posted to the ledger. Payments can be recorded after it is issued.</p></Card>}
      <InvoiceBillTo inv={inv} canEdit={can('finance.invoices.manage') && inv.status !== 'VOID'} onSaved={() => q.refetch()} />
      <DataTable rows={inv.items} columns={[{ key: 'description', header: 'Description' }, { key: 'account', header: 'Account', cell: (i) => i.kind === 'ad_funds' ? <Badge tone="info">Client ad funds</Badge> : (i.accountCode ?? '') }, { key: 'quantity', header: 'Qty', align: 'right', cell: (i) => Number(i.quantity) }, { key: 'unitPrice', header: 'Unit price', align: 'right', cell: (i) => money(i.unitPrice) }, { key: 'discount', header: 'Discount', align: 'right', cell: (i) => money(i.discount) }, { key: 'lineTotal', header: 'Total', align: 'right', cell: (i) => money(i.lineTotal) }]} />
      <Card title="Receipts"><DataTable rows={inv.receipts} columns={[{ key: 'receivedDate', header: 'Date', cell: (x) => fmtDate(x.receivedDate) }, { key: 'amount', header: 'Amount', align: 'right', cell: (x) => money(x.amount) }, { key: 'reference', header: 'Reference', cell: (x) => x.reference ?? '' }, { key: 'void', header: '', cell: (x) => x.voidJournalId ? <Badge tone="danger">{x.refunded ? 'Refunded' : 'Voided'}</Badge> : can('finance.receipts.manage') && <VoidReceipt id={x.id} onDone={() => q.refetch()} /> }]} empty={<EmptyState title="No payments recorded" />} /></Card>
      {inv.submissions.length > 0 && <Card title="Client payment confirmations"><DataTable rows={inv.submissions} columns={[{ key: 'createdAt', header: 'Received', cell: (s) => fmtDate(s.createdAt) }, { key: 'payer', header: 'Payer' }, { key: 'amount', header: 'Amount', align: 'right', cell: (s) => money(s.amount) }, { key: 'reference', header: 'Reference' }, { key: 'verifiedAmount', header: 'Verified', align: 'right', cell: (s) => (s.verifiedAmount ? money(s.verifiedAmount) : '—') }, { key: 'status', header: 'Status', cell: (s) => <span><Badge tone={statusTone(s.status)}>{s.status}</Badge>{s.reviewedAt && <span className="block text-xs text-subtle">{fmtDate(s.reviewedAt)}{s.reviewedBy ? ` by ${s.reviewedBy}` : ''}{s.reviewNote ? ` · ${s.reviewNote}` : ''}</span>}</span> }, { key: 'a', header: '', cell: (s) => s.status === 'Pending' && can('finance.receipts.manage') && <Button size="sm" onClick={() => setReview(s)}>Review</Button> }]} /></Card>}
      <Card title="Attachments"><FilesPanel entityType="invoice" entityId={inv.id} /></Card>
      <Modal open={pay} onOpenChange={setPay} title="Record payment" footer={<Button onClick={async () => { try { await post(`/finance/invoices/${inv.id}/receipts`, { ...r, requestKey: key }); toast.success('Payment recorded'); setKey(newRequestKey()); setPay(false); q.refetch(); } catch (e) { toast.error((e as Error).message); } }}>Save</Button>}>
        <div className="grid gap-3 sm:grid-cols-2"><Field label="Amount" help={`Balance ${money(inv.balance)}`}><Input inputMode="decimal" value={r.amount} onChange={(e) => setR({ ...r, amount: e.target.value })} /></Field><Field label="Date"><Input type="date" value={r.date} onChange={(e) => setR({ ...r, date: e.target.value })} /></Field><Field label="Received into"><AccountSelect bank value={r.bankAccount} onChange={(v) => setR({ ...r, bankAccount: v })} /></Field><Field label="Method"><Select value={r.method} onChange={(e) => setR({ ...r, method: e.target.value })}>{['Bank transfer', 'Cash', 'Cheque', 'Card', 'Online', 'Other'].map((m) => <option key={m}>{m}</option>)}</Select></Field><div className="sm:col-span-2"><Field label="Bank reference" help="Used to prevent recording the same payment twice."><Input value={r.reference} onChange={(e) => setR({ ...r, reference: e.target.value })} /></Field></div></div>
      </Modal>
      {review && <SlipReview slip={review} onClose={() => setReview(null)} onDone={() => { setReview(null); void q.refetch(); void qc.invalidateQueries({ queryKey: ['payment-slips'] }); }} />}
      <Confirm open={voidOpen} onOpenChange={setVoidOpen} danger requireReason title="Void this invoice?" body="A reversing journal is posted. Receipts must be voided first. If you paid the client back, use Refund & void instead." confirmLabel="Void invoice" onConfirm={async (reason) => { await post(`/finance/invoices/${inv.id}/void`, { reason }); toast.success('Invoice voided'); q.refetch(); }} />
    </div>
  );
}
/** Bill To snapshot on the invoice, with an explicit (audited) way to change it. */
function InvoiceBillTo({ inv, canEdit, onSaved }: { inv: any; canEdit: boolean; onSaved: () => void }) {
  const snap = (inv.details?.clientSnapshot ?? {}) as Partial<Billing>;
  const [open, setOpen] = useState(false);
  const [vals, setVals] = useState<Partial<Billing>>({});
  const issued = !['DRAFT', 'PRO_FORMA'].includes(inv.status);
  const shown = BILLING_FIELDS.filter((f) => String(snap[f.key] ?? '').trim());
  return (
    <Card title="Bill to" actions={canEdit && <><Button size="sm" variant="ghost" onClick={() => { setVals(Object.fromEntries(BILLING_FIELDS.map((f) => [f.key, String(snap[f.key] ?? '')]))); setOpen(true); }}>Edit</Button>{issued && <Button size="sm" variant="ghost" onClick={async () => { if (!window.confirm('Replace the billing details on this issued invoice with the client\'s current profile? Amounts and the ledger are not changed.')) return; try { await post(`/finance/invoices/${inv.id}/billing`, { refreshFromClient: true }); toast.success('Billing details updated from the client profile'); onSaved(); } catch (e) { toast.error((e as Error).message); } }}>Refresh from client</Button>}</>}>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[150px_1fr]">
        {shown.map((f) => <div key={f.key} className="contents"><dt className="text-subtle">{f.label}</dt><dd className="whitespace-pre-line break-words">{String(snap[f.key])}</dd></div>)}
        {!shown.length && <p className="text-sm text-subtle">{inv.client?.name}</p>}
      </dl>
      {issued && <p className="mt-2 text-[11px] text-subtle">Saved when the invoice was issued. Client profile changes do not alter it.</p>}
      <Modal open={open} onOpenChange={setOpen} wide title="Billing details on this invoice" description="Only the Bill To section of this invoice changes. The change is recorded in the audit log." footer={<Button onClick={async () => { try { await post(`/finance/invoices/${inv.id}/billing`, { billing: vals }); toast.success('Billing details saved'); setOpen(false); onSaved(); } catch (e) { toast.error((e as Error).message); } }}>Save</Button>}>
        <div className="grid gap-2 sm:grid-cols-2">{BILLING_FIELDS.map((f) => <div key={f.key} className={f.multiline ? 'sm:col-span-2' : ''}><Field label={f.label}>{f.multiline ? <Textarea rows={3} value={vals[f.key] ?? ''} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} /> : <Input value={vals[f.key] ?? ''} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} />}</Field></div>)}</div>
      </Modal>
    </Card>
  );
}

/** Full refund + void in one step, from a company account or from someone's personal account. */
function RefundVoid({ inv, onDone }: { inv: any; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [f, setF] = useState({ source: 'company', paidFrom: '', date: today(), reference: '', reason: '' });
  const personal = f.source === 'personal';
  const submit = async () => {
    setBusy(true); setError('');
    try {
      await post(`/finance/invoices/${inv.id}/refund-void`, { date: f.date, paidFrom: f.paidFrom, reference: f.reference || undefined, reason: f.reason });
      toast.success('Refund recorded and invoice voided');
      setOpen(false);
      onDone();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <>
      <Button variant="outline" className="text-danger" onClick={() => { setError(''); setOpen(true); }}>Refund & void</Button>
      <Modal open={open} onOpenChange={setOpen} title="Refund and void this invoice?" description={`Records a full refund of ${money(inv.paid)} and cancels the invoice. This cannot be undone, and it does not transfer any money.`} footer={<><Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button><Button variant="danger" loading={busy} disabled={!f.paidFrom || !f.date || f.reason.trim().length < 3} onClick={submit}>Refund & void</Button></>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Refund paid from"><Select value={f.source} onChange={(e) => setF({ ...f, source: e.target.value, paidFrom: '' })}><option value="company">Company bank / cash account</option><option value="personal">Someone's personal account</option></Select></Field>
          {personal
            ? <Field label="Company now owes" required help={'Liability account, e.g. "Due to Director". If it is not listed, add it in Accounting → Chart of accounts.'}><AccountSelect key="personal" type="LIABILITY" bank={false} value={f.paidFrom} onChange={(v) => setF({ ...f, paidFrom: v })} /></Field>
            : <Field label="Account" required><AccountSelect key="company" bank value={f.paidFrom} onChange={(v) => setF({ ...f, paidFrom: v })} /></Field>}
          <Field label="Refund date" required><Input type="date" max={today()} value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Transfer reference"><Input maxLength={190} value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
          <div className="sm:col-span-2"><Field label="Reason" required><Textarea maxLength={500} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field></div>
        </div>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      </Modal>
    </>
  );
}

function VoidReceipt({ id, onDone }: { id: number; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return <><Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Void</Button><Confirm open={open} onOpenChange={setOpen} danger requireReason title="Void receipt?" body="A reversing journal is posted and the invoice balance is restored." onConfirm={async (reason) => { await post(`/finance/receipts/${id}/void`, { reason }); onDone(); }} /></>;
}

const PAYMENT_METHODS = ['Bank transfer', 'Cash', 'Cheque', 'Card', 'Online', 'Other'];
/** Finance verifies a client's slip. Only "Verify" posts money, and only the amount that arrived. */
function SlipReview({ slip, onClose, onDone }: { slip: any; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ amount: String(slip.amount), date: String(slip.paymentDate).slice(0, 10), bankAccount: '', method: 'Bank transfer', note: '' });
  const [requestKey] = useState(newRequestKey);
  const [busy, setBusy] = useState<'' | 'accept' | 'reject'>('');
  const differs = Number(f.amount) !== Number(slip.amount), noted = f.note.trim().length >= 3;
  async function decide(decision: 'accept' | 'reject') {
    setBusy(decision);
    try {
      await post(`/finance/payment-submissions/${slip.id}/review`, decision === 'reject' ? { decision, note: f.note.trim() } : { decision, ...f, note: f.note.trim() || undefined, requestKey });
      toast.success(decision === 'accept' ? 'Payment verified and receipt recorded' : 'Payment slip rejected'); onDone();
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(''); }
  }
  return (
    <Modal open onOpenChange={(o) => !o && onClose()} title="Verify client payment" description="Nothing is added to the bank until you verify."
      footer={<><Button variant="outline" className="text-danger" loading={busy === 'reject'} disabled={!!busy || !noted} onClick={() => decide('reject')}>Reject slip</Button><Button loading={busy === 'accept'} disabled={!!busy || !f.bankAccount || !(Number(f.amount) > 0) || (differs && !noted)} onClick={() => decide('accept')}>Verify & record receipt</Button></>}>
      <div className="space-y-3 text-sm">
        <p>{slip.payer} reports {money(slip.amount)} paid on {fmtDate(slip.paymentDate)} (ref {slip.reference}). Check the slip in the invoice attachments and your bank statement.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Verified amount" htmlFor="slip-amount" help="The amount that actually arrived."><Input id="slip-amount" inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Payment date" htmlFor="slip-date"><Input id="slip-date" type="date" value={f.date} max={today()} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
          <Field label="Received into"><AccountSelect bank value={f.bankAccount} onChange={(v) => setF({ ...f, bankAccount: v })} /></Field>
          <Field label="Method" htmlFor="slip-method"><Select id="slip-method" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{PAYMENT_METHODS.map((m) => <option key={m}>{m}</option>)}</Select></Field>
        </div>
        <Field label="Note" htmlFor="slip-note" help={differs ? 'Required: explain why the amount differs from the slip.' : 'Required when you reject the slip.'}><Input id="slip-note" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}
function PendingSlips() {
  const { can } = useAuth();
  const q = useQuery({ queryKey: ['payment-slips'], queryFn: () => get<{ data: any[] }>('/finance/payment-submissions', { status: 'Pending' }), enabled: can('finance.view') });
  if (q.isError) return <ErrorState error={q.error} retry={() => q.refetch()} />;
  if (!q.data) return null;
  return <Card title={`Client slips waiting for verification (${q.data.data.length})`} description="Open the invoice to check the slip and verify or reject it." className="mb-6">{!q.data.data.length ? <p className="text-sm text-subtle">Nothing to verify.</p> : <ul className="divide-y divide-border">{q.data.data.map((s) => <li key={s.id}><Link to={`/finance/invoices/${s.invoice.id}`} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm hover:bg-muted/30"><span><b className="font-medium">{s.invoice.number}</b> · {s.invoice.client.name}<span className="block text-xs text-subtle">{s.payer} · ref {s.reference} · sent {fmtDate(s.createdAt)}</span></span><span className="tabular">{money(s.amount)}</span></Link></li>)}</ul>}</Card>;
}

export function PaymentsPage() {
  return <div><PageHeader title="Payments" description="Client slips to verify, and payment advices for team fees and contractor payments." /><PendingSlips /><ResourceListPage resourceKey="team-payments" embedded /><div className="mt-6"><h2 className="mb-2 font-semibold">Billing schedules</h2><ResourceListPage resourceKey="billing-schedules" embedded /></div></div>;
}

export function ExpensesPage() {
  const [sp] = useSearchParams();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(sp.get('new') === '1');
  const [pay, setPay] = useState<any>(null);
  const Create = CUSTOM_CREATE.expenses;
  const approved = useQuery({ queryKey: ['expenses-unpaid'], queryFn: () => get<Paged<any>>('/r/expenses', { status: 'APPROVED', pageSize: 100 }), enabled: can('finance.journals.post') });
  return (
    <div className="space-y-4">
      <PageHeader title="Expenses & claims" actions={<Button onClick={() => setOpen(true)}><Plus className="h-4 w-4" />Submit expense</Button>} />
      <ResourceListPage resourceKey="expenses" embedded />
      {can('finance.journals.post') && <Card title="Approved and unpaid">{!approved.data?.data.filter((e) => e.paymentStatus === 'unpaid').length ? <EmptyState title="Nothing to pay" /> : <ul className="text-sm">{approved.data.data.filter((e) => e.paymentStatus === 'unpaid').map((e) => <li key={e.id} className="flex justify-between border-b border-border py-1.5 last:border-0"><span>{fmtDate(e.expenseDate)} · {e.description}</span><span className="flex items-center gap-2">{money(e.amount)}<Button size="sm" onClick={() => setPay({ id: e.id, date: today(), bankAccount: '', reference: '', key: newRequestKey() })}>Pay</Button></span></li>)}</ul>}</Card>}
      <Modal open={open} onOpenChange={setOpen} title="Submit expense or claim" wide><Create onDone={() => { setOpen(false); qc.invalidateQueries({ queryKey: ['r', 'expenses'] }); }} /></Modal>
      <Modal open={!!pay} onOpenChange={(o) => !o && setPay(null)} title="Pay expense" footer={<Button onClick={async () => { try { await post(`/finance/expenses/${pay.id}/pay`, { date: pay.date, bankAccount: pay.bankAccount, reference: pay.reference, requestKey: pay.key }); toast.success('Paid'); setPay(null); approved.refetch(); } catch (e) { toast.error((e as Error).message); } }}>Record payment</Button>}>
        {pay && <div className="grid gap-3 sm:grid-cols-2"><Field label="Date"><Input type="date" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} /></Field><Field label="Paid from"><AccountSelect bank value={pay.bankAccount} onChange={(v) => setPay({ ...pay, bankAccount: v })} /></Field><div className="sm:col-span-2"><Field label="Reference"><Input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} /></Field></div></div>}
      </Modal>
    </div>
  );
}

export function PayrollPage() {
  const { can } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [pay, setPay] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const mine = useQuery({ queryKey: ['my-payslips'], queryFn: () => get<{ data: any[] }>('/finance/payroll/mine') });
  const list = useQuery({ queryKey: ['payslips'], queryFn: () => get<Paged<any>>('/r/payslips', { pageSize: 100 }), enabled: can('finance.payroll.view') });
  const emps = useQuery({ queryKey: ['employees-payroll'], queryFn: () => get<Paged<{ id: number; name: string; employmentType: string }>>('/r/employees', { pageSize: 200 }), enabled: can('finance.payroll.view') });
  const empById = (id: number) => emps.data?.data.find((e) => e.id === id);
  const [f, setF] = useState({ employeeId: null as number | null, period: today().slice(0, 7), date: today(), base: '', allowances: '0', commission: '0', epfEarnings: '', apit: '0', deductions: '0' });
  const [key, setKey] = useState(newRequestKey);

  const selectedEmp = f.employeeId ? empById(f.employeeId) : undefined;
  const isContractor = !!selectedEmp && ['CONTRACT', 'FREELANCE', 'Contractor'].includes(selectedEmp.employmentType);
  const numVal = (s: string) => { const n = Number(String(s || '0').replace(/,/g, '')); return Number.isFinite(n) && n >= 0 ? n : 0; };
  const gross = numVal(f.base) + numVal(f.allowances) + numVal(f.commission);
  const epfBase = numVal(f.epfEarnings);
  const epfEmp = Math.round(epfBase * 8) / 100;
  const epfEr = Math.round(epfBase * 12) / 100;
  const etfEr = Math.round(epfBase * 3) / 100;
  const net = gross - epfEmp - numVal(f.apit) - numVal(f.deductions);

  return (
    <div className="space-y-4">
      <PageHeader
        title="Payroll"
        description="EPF/ETF percentages come from settings; APIT is entered from the current tax tables. Contractors are paid through Team Payments."
        actions={can('finance.payroll.manage') && <Button onClick={() => setOpen(true)}>Run payroll</Button>}
      />
      {can('finance.payroll.view') ? (
        <DataTable
          rows={list.data?.data ?? []}
          loading={list.isLoading}
          columns={[
            { key: 'period', header: 'Period' },
            { key: 'employeeId', header: 'Employee', cell: (p) => empById(p.employeeId)?.name ?? `#${p.employeeId}` },
            { key: 'gross', header: 'Gross', align: 'right', cell: (p) => money(p.gross) },
            { key: 'net', header: 'Net', align: 'right', cell: (p) => money(p.net) },
            { key: 'status', header: 'Status', cell: (p) => <Badge tone={statusTone(p.status)}>{p.status}</Badge> },
            {
              key: 'a',
              header: '',
              align: 'right',
              cell: (p) =>
                p.status === 'Posted' &&
                can('finance.payroll.manage') && (
                  <Button
                    size="sm"
                    onClick={() =>
                      setPay({
                        id: p.id,
                        employeeName: empById(p.employeeId)?.name ?? `#${p.employeeId}`,
                        period: p.period,
                        net: p.net,
                        date: today(),
                        bankAccount: '',
                        reference: '',
                        key: newRequestKey(),
                      })
                    }
                  >
                    Pay
                  </Button>
                ),
            },
          ]}
          empty={<EmptyState title="No payroll yet" />}
        />
      ) : (
        <Card title="My payslips">
          {!mine.data?.data.length ? (
            <EmptyState title="No payslips" />
          ) : (
            mine.data.data.map((p) => (
              <p key={p.id} className="text-sm">
                {p.period}: net {money(p.net)} ({p.status})
              </p>
            ))
          )}
        </Card>
      )}

      <Modal
        open={open}
        onOpenChange={setOpen}
        title="Run payroll"
        wide
        footer={
          <Button
            loading={busy}
            disabled={!f.employeeId || isContractor || gross <= 0 || net < 0}
            onClick={async () => {
              setBusy(true);
              try {
                await post('/finance/payroll', {
                  employeeId: f.employeeId,
                  period: f.period,
                  date: f.date,
                  base: f.base || '0',
                  allowances: f.allowances || '0',
                  commission: f.commission || '0',
                  epfEarnings: f.epfEarnings || '0',
                  apit: f.apit || '0',
                  deductions: f.deductions || '0',
                  requestKey: key,
                });
                toast.success('Payroll posted');
                setKey(newRequestKey());
                setF({ employeeId: null, period: today().slice(0, 7), date: today(), base: '', allowances: '0', commission: '0', epfEarnings: '', apit: '0', deductions: '0' });
                setOpen(false);
                list.refetch();
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Post payroll
          </Button>
        }
      >
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Employee" required>
              <SearchableSelect
                placeholder="Select employee…"
                searchPlaceholder="Search employee…"
                value={f.employeeId ? String(f.employeeId) : ''}
                onChange={(v) => setF({ ...f, employeeId: v ? Number(v) : null })}
                loading={emps.isLoading}
                options={(emps.data?.data ?? []).map((e) => ({
                  value: String(e.id),
                  label: e.name,
                  hint: titleCase(e.employmentType),
                }))}
              />
            </Field>
            <Field label="Period (YYYY-MM)" required>
              <Input type="month" value={f.period} onChange={(e) => setF({ ...f, period: e.target.value })} />
            </Field>
            <Field label="Posting date" required>
              <Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
            </Field>
            {(['base', 'allowances', 'commission', 'epfEarnings', 'apit', 'deductions'] as const).map((k) => (
              <Field key={k} label={titleCase(k === 'epfEarnings' ? 'EPF-liable earnings' : k === 'apit' ? 'APIT' : k)} required={k === 'base'}>
                <Input inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} placeholder="0.00" />
              </Field>
            ))}
          </div>

          {isContractor && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3.5 py-2.5 text-sm">
              <span>
                <strong>{selectedEmp?.name}</strong> is set as <strong>{titleCase(selectedEmp?.employmentType ?? '')}</strong>. Contractors and freelancers are paid under Team Payments (or update their Employment Type in Employees).
              </span>
              <Button size="sm" variant="outline" onClick={() => { setOpen(false); nav('/finance/team-payments'); }}>
                Open Team Payments →
              </Button>
            </div>
          )}

          {gross > 0 && !isContractor && (
            <div className="grid gap-2 rounded-lg border border-border bg-muted/40 p-3 text-xs sm:grid-cols-4">
              <div><span className="text-subtle">Gross</span><p className="font-semibold tabular">{money(gross)}</p></div>
              <div><span className="text-subtle">EPF (Emp 8% / Er 12%)</span><p className="font-semibold tabular">{money(epfEmp)} / {money(epfEr)}</p></div>
              <div><span className="text-subtle">ETF (Er 3%)</span><p className="font-semibold tabular">{money(etfEr)}</p></div>
              <div><span className="text-subtle">Estimated Net Pay</span><p className={`text-sm font-semibold tabular ${net < 0 ? 'text-danger' : 'text-success'}`}>{money(net)}</p></div>
            </div>
          )}
        </div>
      </Modal>

      <Modal
        open={!!pay}
        onOpenChange={(o) => !o && setPay(null)}
        title="Pay salary"
        description={pay ? `${pay.employeeName} · ${pay.period} · Net ${money(pay.net)}` : undefined}
        footer={
          <Button
            loading={busy}
            disabled={!pay?.bankAccount}
            onClick={async () => {
              setBusy(true);
              try {
                await post(`/finance/payroll/${pay.id}/pay`, { date: pay.date, bankAccount: pay.bankAccount, reference: pay.reference || undefined, requestKey: pay.key });
                toast.success('Salary payment recorded');
                setPay(null);
                list.refetch();
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Record payment
          </Button>
        }
      >
        {pay && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Date" required>
              <Input type="date" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} />
            </Field>
            <Field label="Bank" required>
              <AccountSelect bank value={pay.bankAccount} onChange={(v) => setPay({ ...pay, bankAccount: v })} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Reference">
                <Input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} placeholder="Bank transfer reference / slip no." />
              </Field>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export function TeamPaymentsPage() {
  const [tab, setTab] = useState('fees');
  const [open, setOpen] = useState(false);
  const [pay, setPay] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState(newRequestKey);
  const [f, setF] = useState({ employeeId: null as number | null, projectId: null as number | null, title: '', kind: 'Retainer', gross: '', date: today(), notes: '' });

  const emps = useQuery({ queryKey: ['employees-lookup'], queryFn: () => get<Paged<{ id: number; name: string }>>('/r/employees', { pageSize: 200 }) });
  const fees = useQuery({ queryKey: ['team-fees'], queryFn: () => get<Paged<any>>('/r/team-fees', { pageSize: 100 }) });
  const advices = useQuery({ queryKey: ['team-payments'], queryFn: () => get<Paged<any>>('/r/team-payments', { pageSize: 100 }) });
  const empName = (id: number) => emps.data?.data.find((e) => e.id === id)?.name ?? `#${id}`;

  const refresh = () => { fees.refetch(); advices.refetch(); };

  return (
    <div className="space-y-4">
      <PageHeader
        title="Team payments"
        description="Record contractor/freelancer fees and issue payment advices. Each payment posts automatically to the ledger."
        actions={<Button onClick={() => setOpen(true)}>New team fee</Button>}
      />
      <TabsBar
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'fees', label: `Team fees (${fees.data?.data.length ?? 0})` },
          { value: 'advices', label: `Payment advices (${advices.data?.data.length ?? 0})` },
        ]}
      >
        <TabPanel value="fees">
          <DataTable
            loading={fees.isLoading}
            rows={fees.data?.data ?? []}
            columns={[
              { key: 'employeeId', header: 'Payee', cell: (r) => empName(r.employeeId) },
              { key: 'title', header: 'Title' },
              { key: 'kind', header: 'Kind' },
              { key: 'gross', header: 'Amount', align: 'right', cell: (r) => money(r.gross) },
              { key: 'status', header: 'Status', cell: (r) => <Badge tone={statusTone(r.status)}>{r.status}</Badge> },
              {
                key: 'a',
                header: '',
                align: 'right',
                cell: (r) =>
                  !['Paid', 'Voided'].includes(r.status) && (
                    <Button
                      size="sm"
                      onClick={() =>
                        setPay({
                          id: r.id,
                          title: r.title,
                          payee: empName(r.employeeId),
                          amount: String(r.gross),
                          date: today(),
                          bankAccount: '',
                          method: 'Bank transfer',
                          reference: '',
                          key: newRequestKey(),
                        })
                      }
                    >
                      Pay
                    </Button>
                  ),
              },
            ]}
            empty={<EmptyState title="No team fees yet" body="Click 'New team fee' to record a contractor or freelancer fee, then pay it." />}
          />
        </TabPanel>
        <TabPanel value="advices">
          <DataTable
            loading={advices.isLoading}
            rows={advices.data?.data ?? []}
            columns={[
              { key: 'number', header: 'Number' },
              { key: 'employeeId', header: 'Payee', cell: (r) => empName(r.employeeId) },
              { key: 'kind', header: 'Kind' },
              { key: 'paymentDate', header: 'Date', cell: (r) => fmtDate(r.paymentDate) },
              { key: 'amount', header: 'Amount', align: 'right', cell: (r) => money(r.amount) },
            ]}
            empty={<EmptyState title="No payment advices yet" />}
          />
        </TabPanel>
      </TabsBar>

      <Modal
        open={open}
        onOpenChange={setOpen}
        title="New team fee"
        description="Creates an approved fee payable for a contractor or freelancer so you can issue a payment advice."
        wide
        footer={
          <Button
            loading={busy}
            disabled={!f.employeeId || !f.title.trim() || !f.gross}
            onClick={async () => {
              setBusy(true);
              try {
                await post('/finance/team-fees', {
                  employeeId: f.employeeId,
                  projectId: f.projectId,
                  title: f.title.trim(),
                  kind: f.kind,
                  gross: f.gross,
                  date: f.date,
                  notes: f.notes.trim() || undefined,
                  requestKey: key,
                });
                toast.success('Team fee recorded — click Pay to issue payment advice');
                setKey(newRequestKey());
                setF({ employeeId: null, projectId: null, title: '', kind: 'Retainer', gross: '', date: today(), notes: '' });
                setOpen(false);
                refresh();
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Save fee
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Contractor / employee" required>
            <RefSelect resource="employees" value={f.employeeId} onChange={(v) => setF({ ...f, employeeId: v })} />
          </Field>
          <Field label="Project (optional)">
            <RefSelect resource="projects" value={f.projectId} onChange={(v) => setF({ ...f, projectId: v })} placeholder="None" />
          </Field>
          <Field label="Title" required>
            <Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} placeholder="e.g. December 2026 Monthly Fee" />
          </Field>
          <Field label="Kind">
            <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
              {['Retainer', 'Fee', 'Commission', 'Milestone', 'Bonus'].map((k) => (
                <option key={k} value={k}>{k}</option>
              ))}
            </Select>
          </Field>
          <Field label="Amount (LKR)" required>
            <Input inputMode="decimal" value={f.gross} onChange={(e) => setF({ ...f, gross: e.target.value })} placeholder="0.00" />
          </Field>
          <Field label="Date" required>
            <Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          </Field>
          <div className="sm:col-span-2">
            <Field label="Notes">
              <Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />
            </Field>
          </div>
        </div>
      </Modal>

      <Modal
        open={!!pay}
        onOpenChange={(o) => !o && setPay(null)}
        title="Pay team fee"
        description={pay ? `${pay.payee} — ${pay.title}` : undefined}
        footer={
          <Button
            loading={busy}
            disabled={!pay?.bankAccount || !pay?.amount}
            onClick={async () => {
              setBusy(true);
              try {
                await post(`/finance/team-fees/${pay.id}/pay`, {
                  amount: pay.amount,
                  date: pay.date,
                  bankAccount: pay.bankAccount,
                  method: pay.method,
                  reference: pay.reference || undefined,
                  requestKey: pay.key,
                });
                toast.success('Payment advice issued');
                setPay(null);
                refresh();
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Issue payment
          </Button>
        }
      >
        {pay && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Amount (LKR)" required>
              <Input inputMode="decimal" value={pay.amount} onChange={(e) => setPay({ ...pay, amount: e.target.value })} />
            </Field>
            <Field label="Payment date" required>
              <Input type="date" value={pay.date} onChange={(e) => setPay({ ...pay, date: e.target.value })} />
            </Field>
            <Field label="Paid from bank / cash" required>
              <AccountSelect bank value={pay.bankAccount} onChange={(v) => setPay({ ...pay, bankAccount: v })} />
            </Field>
            <Field label="Method">
              <Select value={pay.method} onChange={(e) => setPay({ ...pay, method: e.target.value })}>
                {['Bank transfer', 'Cash', 'Cheque'].map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </Select>
            </Field>
            <div className="sm:col-span-2">
              <Field label="Reference">
                <Input value={pay.reference} onChange={(e) => setPay({ ...pay, reference: e.target.value })} placeholder="Bank transfer reference / slip no." />
              </Field>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export function FinancialReports() {
  const [report, setReport] = useState('profit-loss');
  const [f, setF] = useState({ from: `${today().slice(0, 4)}-01-01`, to: today() });
  const q = useQuery({ queryKey: ['fin-report', report, f], queryFn: () => get<{ data: any[]; totals?: any }>(`/finance/reports/${report}`, f) });
  return (
    <div className="space-y-4">
      <PageHeader title="Financial reports" actions={<><Select value={report} onChange={(e) => setReport(e.target.value)} className="w-auto" aria-label="Report"><option value="profit-loss">Profit & loss</option><option value="balance-sheet">Balance sheet</option><option value="trial-balance">Trial balance</option><option value="ar-aging">Receivables ageing</option><option value="cash">Cash & bank</option></Select>{report === 'profit-loss' && <Input type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} className="w-auto" aria-label="From" />}<Input type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} className="w-auto" aria-label="To" /></>} />
      {q.isError ? <ErrorState error={q.error} /> : report === 'ar-aging' ? (
        <DataTable loading={q.isLoading} rows={q.data?.data ?? []} columns={[{ key: 'number', header: 'Invoice' }, { key: 'client', header: 'Client' }, { key: 'dueDate', header: 'Due', cell: (r) => fmtDate(r.dueDate) }, { key: 'bucket', header: 'Bucket', cell: (r) => <Badge tone={r.bucket === 'current' ? 'neutral' : 'danger'}>{r.bucket}</Badge> }, { key: 'balance', header: 'Balance', align: 'right', cell: (r) => money(r.balance) }]} />
      ) : (
        <>
          <DataTable loading={q.isLoading} rows={q.data?.data ?? []} columns={[{ key: 'code', header: 'Code' }, { key: 'name', header: 'Account' }, { key: 'type', header: 'Type', cell: (r) => titleCase(r.type) }, { key: 'debit', header: 'Debit', align: 'right', cell: (r) => (Number(r.debit) ? money(r.debit) : '') }, { key: 'credit', header: 'Credit', align: 'right', cell: (r) => (Number(r.credit) ? money(r.credit) : '') }]} />
          {q.data?.totals && <Card><dl className="grid gap-2 sm:grid-cols-3">{Object.entries(q.data.totals).map(([k, v]) => <div key={k}><dt className="text-xs text-subtle">{titleCase(k.replace(/([A-Z])/g, ' $1'))}</dt><dd className="font-semibold tabular">{money(v)}</dd></div>)}</dl></Card>}
        </>
      )}
    </div>
  );
}
