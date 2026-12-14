/** Create forms for records whose creation runs a domain workflow (posting, approvals, numbering with line items). */
import { useState, ComponentType } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, Trash2 } from 'lucide-react';
import { get, post, newRequestKey } from '@/lib/api';
import { Button, Field, Input, SearchableSelect, Select, Textarea } from '@/components/ui';
import { RefSelect } from './ResourceForm';
import { today, money } from '@/lib/utils';

type Props = { onDone: () => void };
const useAccounts = (type?: string, bank?: boolean) => useQuery({ queryKey: ['accounts', type, bank], queryFn: async () => (await get<{ data: { id: number; code: string; name: string; type: string; isBank: boolean }[] }>('/r/accounts', { pageSize: 200 })).data.filter((a) => (!type || a.type === type) && (bank === undefined || a.isBank === bank)) });

export function AccountSelect({ value, onChange, type, bank, id }: { value: string; onChange: (v: string) => void; type?: string; bank?: boolean; id?: string }) {
  const a = useAccounts(type, bank);
  return (
    <SearchableSelect
      id={id}
      value={value}
      onChange={onChange}
      placeholder="Select account…"
      searchPlaceholder="Search code or account name…"
      loading={a.isLoading}
      options={(a.data ?? []).map((x) => ({ value: x.code, label: `${x.code} · ${x.name}`, hint: x.type }))}
    />
  );
}

function ExpenseCreate({ onDone }: Props) {
  const [f, setF] = useState({ kind: 'expense', expenseDate: today(), description: '', accountCode: '', amount: '', taxAmount: '0', projectId: null as number | null, supplierId: null as number | null, isLabour: false });
  const [key] = useState(newRequestKey);
  const [busy, setBusy] = useState(false);
  return (
    <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await post('/finance/expenses', { ...f, requestKey: key }); toast.success('Submitted for approval'); onDone(); } catch (err) { toast.error((err as Error).message); } finally { setBusy(false); } }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Kind"><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{['expense', 'claim', 'contractor', 'advertising', 'purchase'].map((k) => <option key={k}>{k}</option>)}</Select></Field>
        <Field label="Date" required><Input type="date" value={f.expenseDate} onChange={(e) => setF({ ...f, expenseDate: e.target.value })} /></Field>
        <div className="sm:col-span-2"><Field label="Description" required><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field></div>
        <Field label="Expense account" required><AccountSelect type="EXPENSE" value={f.accountCode} onChange={(v) => setF({ ...f, accountCode: v })} /></Field>
        <Field label="Amount (LKR)" required><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Project (optional)"><RefSelect resource="projects" value={f.projectId} onChange={(v) => setF({ ...f, projectId: v })} /></Field>
        <Field label="Supplier (optional)"><RefSelect resource="suppliers" value={f.supplierId} onChange={(v) => setF({ ...f, supplierId: v })} /></Field>
        <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={f.isLabour} onChange={(e) => setF({ ...f, isLabour: e.target.checked })} />Labour / payroll cost (excluded from project costs to avoid double counting)</label>
      </div>
      <p className="text-xs text-subtle">Attach the receipt from the expense record after submission. Approval follows the expense policy (manager, then finance).</p>
      <div className="flex justify-end"><Button type="submit" loading={busy}>Submit for approval</Button></div>
    </form>
  );
}

function LeaveCreate({ onDone }: Props) {
  const types = useQuery({ queryKey: ['leave-types'], queryFn: () => get<{ data: { id: number; name: string }[] }>('/r/leave-types') });
  const [f, setF] = useState({ leaveTypeId: 0, startDate: today(), endDate: today(), halfDay: false, reason: '' });
  const [busy, setBusy] = useState(false);
  return (
    <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await post('/time/leave', f); toast.success('Leave requested'); onDone(); } catch (err) { toast.error((err as Error).message); } finally { setBusy(false); } }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Leave type" required><Select value={f.leaveTypeId || ''} onChange={(e) => setF({ ...f, leaveTypeId: Number(e.target.value) })}><option value="">Select…</option>{types.data?.data.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</Select></Field>
        <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.halfDay} onChange={(e) => setF({ ...f, halfDay: e.target.checked })} />Half day</label>
        <Field label="From" required><Input type="date" value={f.startDate} onChange={(e) => setF({ ...f, startDate: e.target.value })} /></Field>
        <Field label="To" required><Input type="date" value={f.endDate} onChange={(e) => setF({ ...f, endDate: e.target.value })} /></Field>
        <div className="sm:col-span-2"><Field label="Reason"><Textarea value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field></div>
      </div>
      <div className="flex justify-end"><Button type="submit" loading={busy}>Request leave</Button></div>
    </form>
  );
}

function ChequeCreate({ onDone }: Props) {
  const [f, setF] = useState({ bankAccountCode: '', number: '', payee: '', issueDate: today(), chequeDate: today(), purpose: 'supplier', amount: '' });
  const [key] = useState(newRequestKey);
  const [busy, setBusy] = useState(false);
  return (
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await post('/finance/cheques', { ...f, requestKey: key }); toast.success('Cheque recorded'); onDone(); } catch (err) { toast.error((err as Error).message); } finally { setBusy(false); } }}>
      <Field label="Bank account" required><AccountSelect bank value={f.bankAccountCode} onChange={(v) => setF({ ...f, bankAccountCode: v })} /></Field>
      <Field label="Cheque number" required><Input value={f.number} onChange={(e) => setF({ ...f, number: e.target.value })} /></Field>
      <Field label="Payee" required><Input value={f.payee} onChange={(e) => setF({ ...f, payee: e.target.value })} /></Field>
      <Field label="Amount (LKR)" required><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
      <Field label="Issue date"><Input type="date" value={f.issueDate} onChange={(e) => setF({ ...f, issueDate: e.target.value })} /></Field>
      <Field label="Cheque date"><Input type="date" value={f.chequeDate} onChange={(e) => setF({ ...f, chequeDate: e.target.value })} /></Field>
      <Field label="Purpose"><Select value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })}>{['supplier', 'payroll', 'team_payment', 'other'].map((p) => <option key={p}>{p}</option>)}</Select></Field>
      <div className="flex items-end justify-end"><Button type="submit" loading={busy}>Record cheque</Button></div>
    </form>
  );
}

export interface LineItem { description: string; quantity: string; unitPrice: string; discount: string; taxRate?: string; serviceId?: number | null; kind?: 'service' | 'ad_funds'; accountCode?: string | null }
/** Line editor. With `allocation`, each line also chooses its ledger account (revenue account or client-funded advertising). */
export function LineItemsEditor({ items, onChange, allocation }: { items: LineItem[]; onChange: (i: LineItem[]) => void; allocation?: { defaultAccountLabel: string } }) {
  const set = (i: number, patch: Partial<LineItem>) => onChange(items.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const total = items.reduce((a, l) => a + Math.max(0, Number(l.quantity || 0) * Number(l.unitPrice || 0) - Number(l.discount || 0)), 0);
  return (
    <div className="space-y-2">
      {items.map((l, i) => (
        <div key={i} className="grid grid-cols-12 gap-2">
          <Input className="col-span-12 sm:col-span-5" placeholder="Description" aria-label="Description" value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
          <Input className="col-span-3 sm:col-span-1" placeholder="Qty" aria-label="Quantity" inputMode="decimal" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} />
          <Input className="col-span-4 sm:col-span-2" placeholder="Unit price" aria-label="Unit price" inputMode="decimal" value={l.unitPrice} onChange={(e) => set(i, { unitPrice: e.target.value })} />
          <Input className="col-span-3 sm:col-span-2" placeholder="Discount" aria-label="Discount" inputMode="decimal" value={l.discount} onChange={(e) => set(i, { discount: e.target.value })} />
          <Input className="col-span-2 sm:col-span-1" placeholder="VAT %" aria-label="VAT %" value={l.taxRate ?? ''} onChange={(e) => set(i, { taxRate: e.target.value })} />
          <Button type="button" variant="ghost" size="icon" className="col-span-12 sm:col-span-1" aria-label="Remove line" onClick={() => onChange(items.filter((_, k) => k !== i))} disabled={items.length === 1}><Trash2 className="h-4 w-4" /></Button>
          {allocation && (
            <div className="col-span-12 -mt-1 mb-1 grid grid-cols-12 gap-2 border-b border-border/60 pb-2">
              <Select className="col-span-12 sm:col-span-5" aria-label="Line type" value={l.kind ?? 'service'} onChange={(e) => set(i, { kind: e.target.value as LineItem['kind'], accountCode: e.target.value === 'ad_funds' ? null : l.accountCode })}>
                <option value="service">Service revenue</option>
                <option value="ad_funds">Client-funded advertising (held for ad spend, not revenue)</option>
              </Select>
              <div className="col-span-12 sm:col-span-7">
                {(l.kind ?? 'service') === 'service'
                  ? <AccountSelect type="INCOME" value={l.accountCode ?? ''} onChange={(v) => set(i, { accountCode: v || null })} />
                  : <p className="pt-2 text-xs text-subtle">Posted to the client advertising funds liability account.</p>}
                {(l.kind ?? 'service') === 'service' && !l.accountCode && <p className="mt-0.5 text-[11px] text-subtle">Empty: {allocation.defaultAccountLabel}</p>}
              </div>
            </div>
          )}
        </div>
      ))}
      <div className="flex items-center justify-between">
        <Button type="button" variant="outline" size="sm" onClick={() => onChange([...items, { description: '', quantity: '1', unitPrice: '', discount: '0' }])}><Plus className="h-4 w-4" />Add line</Button>
        <span className="text-sm">Lines total (before VAT): <strong className="tabular">{money(total)}</strong></span>
      </div>
    </div>
  );
}

function QuotationCreate({ onDone }: Props) {
  const [f, setF] = useState({ title: '', leadId: null as number | null, clientId: null as number | null, validUntil: '', terms: '', discount: '0' });
  const [items, setItems] = useState<LineItem[]>([{ description: '', quantity: '1', unitPrice: '', discount: '0' }]);
  const [busy, setBusy] = useState(false);
  return (
    <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); setBusy(true); try { await post('/sales/quotations', { ...f, validUntil: f.validUntil || null, items: items.map((i) => ({ ...i, taxRate: i.taxRate || undefined })) }); toast.success('Quotation created'); onDone(); } catch (err) { toast.error((err as Error).message); } finally { setBusy(false); } }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label="Title" required><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field></div>
        <Field label="Lead"><RefSelect resource="leads" value={f.leadId} onChange={(v) => setF({ ...f, leadId: v })} /></Field>
        <Field label="Client"><RefSelect resource="clients" value={f.clientId} onChange={(v) => setF({ ...f, clientId: v })} /></Field>
        <Field label="Valid until"><Input type="date" value={f.validUntil} onChange={(e) => setF({ ...f, validUntil: e.target.value })} /></Field>
        <Field label="Overall discount (LKR)"><Input inputMode="decimal" value={f.discount} onChange={(e) => setF({ ...f, discount: e.target.value })} /></Field>
      </div>
      <LineItemsEditor items={items} onChange={setItems} />
      <Field label="Terms"><Textarea value={f.terms} onChange={(e) => setF({ ...f, terms: e.target.value })} /></Field>
      <div className="flex justify-end"><Button type="submit" loading={busy}>Create quotation</Button></div>
    </form>
  );
}

export const CUSTOM_CREATE: Record<string, ComponentType<Props>> = { expenses: ExpenseCreate, 'leave-requests': LeaveCreate, cheques: ChequeCreate, quotations: QuotationCreate };
