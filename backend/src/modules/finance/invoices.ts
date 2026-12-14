/**
 * Invoice workflow: Draft → (Pro Forma) → Issued.
 *
 *  - Draft and Pro Forma invoices are saved with their own number series
 *    (DP-DRF / DP-PF) and never post to the ledger. They can be edited,
 *    previewed as PDF and deleted.
 *  - Issuing takes the next DP-INV number (the existing sequence), posts one
 *    journal (idempotent request key, row lock, unique journal per invoice) and
 *    freezes a snapshot of the client's billing details and our bank details.
 *    Later client profile changes never alter an issued invoice; an admin can
 *    refresh the snapshot explicitly, which is audited.
 *  - Every line can be allocated to its own ledger account: a revenue account
 *    or "client-funded advertising", which is a liability (money held to spend
 *    on the client's ads), not revenue.
 */
import { z } from 'zod';
import { calculateInvoice, invoiceAllocationPosting, convertToBase, toMinor, REFERENCE_PREFIXES, type InvoiceTotals } from '@dulan/domain';
import { Tx, badRequest, conflict, notFound, toDec, dateOnly } from '../../lib/core.js';
import { audit, notify, nextNumber, getSetting, usersWithPermission } from '../../lib/services.js';
import { AuthUser } from '../../middleware/auth.js';
import { postJournal, accountMap, configuredAccounts } from './ledger.js';

const money = z.union([z.string(), z.number()]).transform((v) => toMinor(String(v)));
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optText = (max: number) => z.string().max(max).optional();

/** Invoice-specific Bill To values. A key that is present (even empty) replaces the client's value. */
export const billingOverrideSchema = z.object({
  name: optText(190), registrationNo: optText(60), address: optText(1000), contactName: optText(160), contactDesignation: optText(120),
  phone: optText(40), phone2: optText(40), email: optText(190), reference: optText(60), tin: optText(40), vat: optText(40),
}).strict();
export type BillingOverride = z.infer<typeof billingOverrideSchema>;
export type ClientSnapshot = Required<{ [K in keyof BillingOverride]: string }> & { referenceNo: string; contactId: number | null; capturedAt: string };

export const invoiceSchema = z.object({
  mode: z.enum(['ISSUED', 'DRAFT', 'PRO_FORMA']).default('ISSUED'),
  clientId: z.number().int().positive(), projectId: z.number().int().positive().nullish(), milestoneId: z.number().int().positive().nullish(), subscriptionId: z.number().int().positive().nullish(), billingItemId: z.number().int().positive().nullish(),
  issueDate: isoDate, dueDate: isoDate, description: z.string().trim().min(3).max(5000), currency: z.string().length(3).default('LKR'), fxRate: z.string().regex(/^\d{1,6}(\.\d{1,6})?$/).default('1'),
  items: z.array(z.object({
    description: z.string().trim().min(1).max(255), quantity: z.string().regex(/^\d{1,6}(\.\d{1,3})?$/), unitPrice: money, discount: money.default('0'),
    taxRate: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/).optional(), serviceId: z.number().int().positive().nullish(),
    /** service = revenue (accountCode or the invoice's revenue account); ad_funds = client-funded advertising (liability). */
    kind: z.enum(['service', 'ad_funds']).default('service'), accountCode: z.string().max(20).nullish(),
  })).min(1).max(100),
  discount: money.default('0'), revenueAccount: z.string().max(20).optional(), paymentTerms: z.string().max(5000).optional(), servicePeriod: z.string().max(190).optional(), projectRef: z.string().max(120).optional(),
  contactId: z.number().int().positive().nullish(), billing: billingOverrideSchema.optional(),
  requestKey: z.string().regex(/^[a-zA-Z0-9-]{16,64}$/, 'Missing request key.').optional(),
});
export type InvoiceInput = z.infer<typeof invoiceSchema>;

const s = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

/** Client billing details (client profile + chosen billing contact), with invoice overrides applied. */
export async function clientBilling(tx: Tx, clientId: number, contactId?: number | null, overrides?: BillingOverride): Promise<ClientSnapshot> {
  const client = await tx.client.findUnique({ where: { id: clientId }, include: { contacts: { orderBy: { id: 'asc' } } } });
  if (!client) throw badRequest('Client not found.');
  const contact = contactId
    ? client.contacts.find((c) => c.id === contactId)
    : client.contacts.find((c) => c.isBilling) ?? client.contacts.find((c) => c.isPrimary) ?? client.contacts[0];
  if (contactId && !contact) throw badRequest('That contact does not belong to this client.');
  const phone = s(contact?.phone) || s(client.phone);
  const phone2Raw = s(contact?.phone2) || s(client.phone2) || (contact?.phone && client.phone ? s(client.phone) : '');
  const base: ClientSnapshot = {
    name: s(client.name), registrationNo: s(client.registrationNo), address: s(client.billingAddress) || s(client.address),
    contactName: s(contact?.name), contactDesignation: s(contact?.role), phone, phone2: phone2Raw && phone2Raw !== phone ? phone2Raw : '',
    email: s(client.billingEmail) || s(contact?.email) || s(client.email), reference: s(client.referenceNo), tin: s(client.tin), vat: s(client.vatNumber),
    referenceNo: s(client.referenceNo), contactId: contact?.id ?? null, capturedAt: new Date().toISOString(),
  };
  for (const [k, v] of Object.entries(overrides ?? {})) if (v !== undefined) (base as Record<string, unknown>)[k] = s(v);
  return base;
}

/** Our bank details from System Settings. */
export async function bankSnapshot() {
  return { beneficiary: await getSetting('invoice.bank.beneficiary', ''), bank: await getSetting('invoice.bank.name', ''), branch: await getSetting('invoice.bank.branch', ''), account: await getSetting('invoice.bank.account', ''), swift: await getSetting('invoice.bank.swift', '') };
}

interface Prepared { totals: InvoiceTotals; allocations: { account: string; amount: number }[]; baseNet: number; baseTax: number; itemRows: any[] }

/** Validates and prices an invoice; resolves each line's ledger account. Nothing is written except a missing ad-funds account. */
async function prepare(tx: Tx, b: InvoiceInput, opts: { createAdAccount: boolean }): Promise<Prepared> {
  if (b.dueDate < b.issueDate) throw badRequest('Due date must be on or after the invoice date.');
  if (b.projectId) {
    const p = await tx.project.findUnique({ where: { id: b.projectId } });
    if (!p || p.clientId !== b.clientId) throw badRequest('Project belongs to a different client.');
  }
  if (b.items.some((i) => i.taxRate && Number(i.taxRate) > 0) && (await getSetting('tax.vatEnabled', '0')) !== '1') throw badRequest('VAT is disabled until the VAT registration is configured in settings.');
  const t = calculateInvoice(b.items.map((i) => ({ ...i, discount: i.discount })), b.discount);
  const acc = await configuredAccounts();
  const { refs } = await accountMap(tx);
  const revenue = b.revenueAccount || acc.revenue;
  const accounts = b.items.map((i, n) => {
    if (i.kind === 'ad_funds') return acc.clientAdFunds;
    const code = i.accountCode || revenue;
    if (refs.get(code)?.type !== 'INCOME' || !refs.get(code)?.active) throw badRequest(`Line ${n + 1}: choose an active revenue (income) account.`);
    return code;
  });
  if (b.items.some((i) => i.kind === 'ad_funds')) {
    const ref = refs.get(acc.clientAdFunds);
    if (!ref) {
      if (!opts.createAdAccount) { /* created on issue */ } else await tx.account.create({ data: { code: acc.clientAdFunds, name: 'Client advertising funds held', type: 'LIABILITY', details: 'Created automatically for client-funded advertising on invoices' } });
    } else if (ref.type !== 'LIABILITY' || !ref.active) throw badRequest(`Account ${acc.clientAdFunds} (client advertising funds) must be an active liability account. Change it under System settings → finance.accounts.clientAdFunds.`);
  }
  const baseNet = convertToBase(t.net, b.currency, b.fxRate);
  const baseTax = convertToBase(t.tax, b.currency, b.fxRate);
  // Per-line amounts in LKR; the last line takes the rounding difference so lines add up to the posted net.
  const taxable = t.lines.map((l) => l.total - l.tax);
  let rest = baseNet;
  const allocations = taxable.map((v, i) => {
    const amt = i === taxable.length - 1 ? rest : convertToBase(v, b.currency, b.fxRate);
    rest -= amt;
    return { account: accounts[i]!, amount: amt };
  });
  const itemRows = t.lines.map((l, i) => ({ description: l.description, quantity: l.quantity, unitPrice: toDec(l.unitPrice), discount: toDec(l.discount ?? 0), taxRate: l.taxRate ?? '0', taxAmount: toDec(l.tax), lineTotal: toDec(l.total), serviceId: l.serviceId ?? null, kind: b.items[i]!.kind, accountCode: b.items[i]!.kind === 'ad_funds' ? acc.clientAdFunds : (b.items[i]!.accountCode || null) }));
  return { totals: t, allocations, baseNet, baseTax, itemRows };
}

const amounts = (p: Prepared, b: InvoiceInput) => ({
  originalAmount: toDec(p.totals.total), subtotal: toDec(p.baseNet + convertToBase(p.totals.discount, b.currency, b.fxRate)),
  discount: toDec(convertToBase(p.totals.discount, b.currency, b.fxRate)), taxAmount: toDec(p.baseTax), total: toDec(p.baseNet + p.baseTax),
});
const header = (b: InvoiceInput) => ({
  clientId: b.clientId, projectId: b.projectId ?? null, milestoneId: b.milestoneId ?? null, subscriptionId: b.subscriptionId ?? null, billingItemId: b.billingItemId ?? null,
  issueDate: dateOnly(b.issueDate), dueDate: dateOnly(b.dueDate), description: b.description, currency: b.currency, fxRate: b.fxRate,
  paymentTerms: b.paymentTerms ?? null, servicePeriod: b.servicePeriod ?? null, projectRef: b.projectRef ?? null,
});
/** What a draft keeps so it can be edited and issued later (no request key). */
const draftPayload = (b: InvoiceInput) => { const rest = { ...b }; delete rest.requestKey; delete (rest as Partial<InvoiceInput>).mode; return { ...rest, items: rest.items.map((i) => ({ ...i, unitPrice: (i.unitPrice / 100).toFixed(2), discount: (i.discount / 100).toFixed(2) })), discount: (rest.discount / 100).toFixed(2) }; };

/** Saves a Draft or Pro Forma (no ledger posting). */
export async function saveDraft(tx: Tx, u: AuthUser, b: InvoiceInput, existingId?: number) {
  if (b.mode === 'ISSUED') throw badRequest('Use issue to post an invoice.');
  const p = await prepare(tx, b, { createAdAccount: false });
  const snapshot = await clientBilling(tx, b.clientId, b.contactId, b.billing);
  const details = { clientSnapshot: snapshot, draft: draftPayload(b) };
  if (existingId) {
    await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${existingId} FOR UPDATE`;
    const cur = await tx.invoice.findUnique({ where: { id: existingId } });
    if (!cur) throw notFound();
    if (cur.status !== 'DRAFT' && cur.status !== 'PRO_FORMA') throw conflict('Only draft and pro forma invoices can be edited. Issued invoices are voided and re-issued.');
    let number = cur.number;
    if (b.mode === 'PRO_FORMA' && cur.status === 'DRAFT') number = await nextNumber(tx, 'proforma', `${REFERENCE_PREFIXES.invoice.replace('INV', 'PF')}`, Number(b.issueDate.slice(0, 4)));
    await tx.invoiceItem.deleteMany({ where: { invoiceId: cur.id } });
    const inv = await tx.invoice.update({ where: { id: cur.id }, data: { ...header(b), ...amounts(p, b), number, status: b.mode, details: { ...(cur.details as object ?? {}), ...details }, items: { create: p.itemRows } } });
    await audit(tx, u.id, 'invoice.draft_saved', 'invoice', inv.id, { number, mode: b.mode });
    return inv;
  }
  const number = b.mode === 'PRO_FORMA'
    ? await nextNumber(tx, 'proforma', REFERENCE_PREFIXES.invoice.replace('INV', 'PF'), Number(b.issueDate.slice(0, 4)))
    : await nextNumber(tx, 'invoice-draft', REFERENCE_PREFIXES.invoice.replace('INV', 'DRF'), Number(b.issueDate.slice(0, 4)));
  const inv = await tx.invoice.create({ data: { ...header(b), ...amounts(p, b), number, status: b.mode, details, items: { create: p.itemRows } } });
  await audit(tx, u.id, 'invoice.draft_saved', 'invoice', inv.id, { number, mode: b.mode });
  return inv;
}

/** Issues a new invoice, or a saved draft / pro forma (existingId): takes the next invoice number and posts the journal once. */
export async function issueInvoice(tx: Tx, u: AuthUser, b: InvoiceInput, existingId?: number) {
  if (!b.requestKey) throw badRequest('Missing request key.');
  let cur: Awaited<ReturnType<typeof tx.invoice.findUnique>> = null;
  if (existingId) {
    await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${existingId} FOR UPDATE`;
    cur = await tx.invoice.findUnique({ where: { id: existingId } });
    if (!cur) throw notFound();
    if (cur.status !== 'DRAFT' && cur.status !== 'PRO_FORMA') throw conflict(`Invoice ${cur.number} is already issued.`);
    if (cur.journalId) throw conflict('This invoice is already posted.');
  }
  const p = await prepare(tx, b, { createAdAccount: true });
  const acc = await configuredAccounts();
  const number = await nextNumber(tx, 'invoice', REFERENCE_PREFIXES.invoice, Number(b.issueDate.slice(0, 4)));
  if (await tx.invoice.findUnique({ where: { number } })) throw conflict(`Invoice number ${number} already exists. Check the invoice number sequence.`);
  const j = await postJournal(tx, {
    date: b.issueDate, description: `${number} — ${b.description}`.slice(0, 2000), reference: number, kind: 'invoice',
    lines: invoiceAllocationPosting({ allocations: p.allocations, tax: p.baseTax, projectId: b.projectId ?? null, clientId: b.clientId }, acc),
    userId: u.id, clientId: b.clientId, currency: b.currency, originalAmount: p.totals.total, fxRate: b.fxRate, requestKey: b.requestKey, sourceType: 'invoice',
  });
  const previous = { ...((cur?.details as Record<string, unknown> | null) ?? {}) };
  delete previous.draft;
  const details = {
    ...previous,
    clientSnapshot: await clientBilling(tx, b.clientId, b.contactId, b.billing),
    bankSnapshot: await bankSnapshot(),
    ...(cur ? { issuedFrom: { number: cur.number, status: cur.status } } : {}),
  };
  const data = { ...header(b), ...amounts(p, b), number, status: 'ISSUED' as const, journalId: j.id, details };
  let inv;
  if (cur) {
    await tx.invoiceItem.deleteMany({ where: { invoiceId: cur.id } });
    inv = await tx.invoice.update({ where: { id: cur.id }, data: { ...data, items: { create: p.itemRows } } });
  } else {
    inv = await tx.invoice.create({ data: { ...data, items: { create: p.itemRows } } });
  }
  await tx.journal.update({ where: { id: j.id }, data: { sourceId: inv.id } });
  const client = await tx.client.findUnique({ where: { id: b.clientId }, select: { name: true } });
  await audit(tx, u.id, 'invoice.issued', 'invoice', inv.id, { number, from: cur?.number ?? null, journal: j.number });
  await notify({ userIds: await usersWithPermission('finance.invoices.manage', tx), type: 'invoice.created', title: `Invoice ${number} issued`, body: `${client?.name ?? ''} — LKR ${inv.total}`, entityType: 'invoice', entityId: inv.id, link: `/finance/invoices/${inv.id}`, dedupeKey: `invoice-created-${inv.id}` }, tx);
  return inv;
}

/** The saved draft payload of a Draft / Pro Forma invoice, parsed back into an input. */
export function draftInput(inv: { details: unknown; status: string }): InvoiceInput {
  const d = (inv.details as { draft?: unknown } | null)?.draft;
  if (!d) throw badRequest('This invoice has no saved draft data. Create it again.');
  return invoiceSchema.parse({ ...(d as object), mode: inv.status });
}

/** An unsaved invoice shaped like a saved one, for "Preview PDF" before saving or issuing. */
export async function previewInvoice(tx: Tx, b: InvoiceInput) {
  const p = await prepare(tx, b, { createAdAccount: false });
  const a = amounts(p, b);
  return {
    number: b.mode === 'ISSUED' ? 'PREVIEW' : b.mode === 'PRO_FORMA' ? 'PRO FORMA (PREVIEW)' : 'DRAFT (PREVIEW)', status: b.mode === 'ISSUED' ? 'PREVIEW' : b.mode,
    ...header(b), ...a, items: p.itemRows, paid: '0.00', balance: String(a.total),
    details: { clientSnapshot: await clientBilling(tx, b.clientId, b.contactId, b.billing) },
  };
}
