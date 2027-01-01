/**
 * Finance & accounting: journals, invoices, receipts (with duplicate payment
 * protection), expenses & claims with approval, payroll, billing schedules,
 * payment portal review, period close and financial reports.
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  paymentStage, receiptPosting, refundPosting, invoiceStatus, outstanding, calculatePayroll, payrollPosting, trialBalance, profitAndLoss, allocate, toMinor, debit, credit, AccountType, REFERENCE_PREFIXES,
} from '@dulan/domain';
import { prisma, logger, Tx, route, intParam, notFound, badRequest, conflict, forbidden, dec, toDec, dateOnly, ymd } from '../../lib/core.js';
import { audit, notify, nextNumber, getSetting, setSetting, usersWithPermission } from '../../lib/services.js';
import { sha256, randomToken } from '../../lib/security.js';
import { AuthUser, currentUser, can, assertCan, staffOnly, requirePermission } from '../../middleware/auth.js';
import { postJournal, reverseJournal, accountMap, configuredAccounts, financeLock } from './ledger.js';
import { createApproval, registerApprovalEffects } from '../approvals/service.js';
import { renderInvoicePdf } from './pdf.js';
import { invoiceSchema, issueInvoice, saveDraft, draftInput, previewInvoice, clientBilling, billingOverrideSchema } from './invoices.js';
import { onInvoicePayment } from '../crm/serviceCycles.js';
import { userNames } from '../campaigns/service.js';
import { confirmPaidWins } from '../sales/service.js';

export const financeRouter = Router();
financeRouter.use('/finance', staffOnly);
const money = z.union([z.string(), z.number()]).transform((v) => toMinor(String(v)));
const optMoney = z.union([z.string(), z.number(), z.null(), z.undefined()]).transform((v) => toMinor(v === null || v === undefined || String(v).trim() === '' ? '0' : String(v)));
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const today = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10); // Asia/Colombo date
const rk = z.string().regex(/^[a-zA-Z0-9-]{16,64}$/, 'Missing request key.');

// ------------------------------------------------------------------ journals
financeRouter.post('/finance/journals', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.journals.post');
  const b = z.object({ date: isoDate, description: z.string().trim().min(3).max(2000), reference: z.string().max(190).optional(), lines: z.array(z.object({ account: z.string().max(20), debit: money.default('0'), credit: money.default('0'), projectId: z.number().int().positive().nullish(), clientId: z.number().int().positive().nullish(), memo: z.string().max(255).optional() })).min(2).max(100), supplierId: z.number().int().positive().nullish(), requestKey: rk }).parse(req.body);
  const j = await prisma.$transaction((tx) => postJournal(tx, { ...b, kind: 'journal', userId: u.id, supplierId: b.supplierId ?? null }));
  res.status(201).json({ data: j });
}));

financeRouter.get('/finance/journals/:id', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.view');
  const j = await prisma.journal.findUnique({ where: { id: intParam(req.params.id) }, include: { lines: { include: { account: { select: { code: true, name: true } } } }, reversedBy: { select: { id: true, number: true } }, reversalOf: { select: { id: true, number: true } }, createdBy: { select: { name: true } } } });
  if (!j) throw notFound();
  const files = await prisma.fileObject.findMany({ where: { entityType: 'journal', entityId: j.id, deletedAt: null }, select: { id: true, filename: true, mime: true } });
  res.json({ data: { ...j, files } });
}));

financeRouter.post('/finance/journals/:id/reverse', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.journals.post');
  const { reason, date } = z.object({ reason: z.string().trim().min(3).max(500), date: isoDate.optional() }).parse(req.body);
  const id = intParam(req.params.id);
  const j = await prisma.journal.findUnique({ where: { id } });
  if (!j) throw notFound();
  if (['invoice', 'receipt', 'payroll', 'salary_payment', 'team_payment', 'expense'].includes(j.kind)) throw badRequest(`Reverse this ${j.kind.replace('_', ' ')} from its own screen so linked records stay consistent.`);
  const r = await prisma.$transaction((tx) => reverseJournal(tx, id, u.id, reason, date));
  res.status(201).json({ data: r });
}));

// ------------------------------------------------------------------ invoices
/** Create an invoice: mode ISSUED posts it now; DRAFT / PRO_FORMA saves it without posting. */
financeRouter.post('/finance/invoices', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.invoices.manage');
  const b = invoiceSchema.parse(req.body);
  const inv = await prisma.$transaction(async (tx) => {
    if (b.billingItemId) {
      const item = await tx.billingScheduleItem.findUnique({ where: { id: b.billingItemId }, include: { invoice: true } });
      if (!item) throw badRequest('Billing schedule item not found.');
      if (item.invoice) throw conflict(`This instalment is already invoiced (${item.invoice.number}).`);
    }
    return b.mode === 'ISSUED' ? issueInvoice(tx, u, b) : saveDraft(tx, u, b);
  });
  res.status(201).json({ data: inv });
}));

/** Edit a Draft / Pro Forma (mode may switch between the two). */
financeRouter.put('/finance/invoices/:id', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.invoices.manage');
  const b = invoiceSchema.parse(req.body);
  const inv = await prisma.$transaction((tx) => saveDraft(tx, u, { ...b, mode: b.mode === 'ISSUED' ? 'DRAFT' : b.mode }, intParam(req.params.id)));
  res.json({ data: inv });
}));

/** Issue a saved Draft / Pro Forma: next invoice number, one journal, billing snapshot frozen. */
financeRouter.post('/finance/invoices/:id/issue', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.invoices.manage');
  const { requestKey } = z.object({ requestKey: rk }).parse(req.body);
  const id = intParam(req.params.id);
  const inv = await prisma.$transaction(async (tx) => {
    const cur = await tx.invoice.findUnique({ where: { id } });
    if (!cur) throw notFound();
    if (cur.status !== 'DRAFT' && cur.status !== 'PRO_FORMA') throw conflict(`Invoice ${cur.number} is already issued.`);
    return issueInvoice(tx, u, { ...draftInput(cur), mode: 'ISSUED', requestKey }, id);
  });
  res.json({ data: inv });
}));

/** PDF of an unsaved invoice form, before saving or issuing. */
financeRouter.post('/finance/invoices/preview-pdf', route(async (req, res) => {
  assertCan(currentUser(req), 'finance.invoices.manage');
  const b = invoiceSchema.parse(req.body);
  const inv = await prisma.$transaction((tx) => previewInvoice(tx, b));
  const pdf = await renderInvoicePdf(inv);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'inline; filename="invoice-preview.pdf"');
  res.setHeader('Cache-Control', 'no-store');
  res.end(pdf);
}));

/** A client's billing details and contacts, to fill the invoice form's Bill To. */
/**
 * Save billing details typed on the invoice form back to the client profile (e.g. a missing address),
 * so the next invoice is filled in automatically. Issued invoices keep their own snapshot.
 */
financeRouter.put('/finance/clients/:id/billing', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.invoices.manage');
  if (!can(u, 'clients.edit')) throw forbidden('You need permission to edit clients to update the client profile.');
  const b = billingOverrideSchema.parse(req.body);
  const id = intParam(req.params.id);
  const out = await prisma.$transaction(async (tx) => {
    const c = await tx.client.findUnique({ where: { id } });
    if (!c) throw notFound();
    const t = (v?: string) => (v === undefined ? undefined : v.trim() || null);
    const data: Record<string, string | null | undefined> = {
      registrationNo: t(b.registrationNo), tin: t(b.tin), vatNumber: t(b.vat), phone2: t(b.phone2), billingEmail: t(b.email),
      ...(b.phone !== undefined && !c.phone ? { phone: t(b.phone) } : {}),
    };
    // A client without a registered address gets it there; otherwise it becomes the billing address.
    if (b.address !== undefined) { if (!c.address?.trim()) data.address = t(b.address); else data.billingAddress = t(b.address) === c.address.trim() ? null : t(b.address); }
    for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
    if (!Object.keys(data).length) throw badRequest('Nothing to save to the client profile.');
    await tx.client.update({ where: { id }, data });
    await audit(tx, u.id, 'client.billing_updated_from_invoice', 'client', id, { fields: Object.keys(data) });
    return clientBilling(tx, id);
  });
  res.json({ data: out });
}));

financeRouter.get('/finance/clients/:id/billing', route(async (req, res) => {
  assertCan(currentUser(req), 'finance.invoices.manage');
  const id = intParam(req.params.id);
  const { contactId } = z.object({ contactId: z.coerce.number().int().positive().optional() }).parse(req.query);
  const contacts = await prisma.clientContact.findMany({ where: { clientId: id }, select: { id: true, name: true, role: true, email: true, phone: true, phone2: true, isPrimary: true, isBilling: true }, orderBy: { id: 'asc' } });
  const billing = await prisma.$transaction((tx) => clientBilling(tx, id, contactId));
  res.json({ data: { billing, contacts } });
}));

/** Agreement / project references for the invoice form's picker: projects, trial agreements and contracts (of one client when given). */
financeRouter.get('/finance/references', route(async (req, res) => {
  assertCan(currentUser(req), 'finance.invoices.manage');
  const { clientId } = z.object({ clientId: z.coerce.number().int().positive().optional() }).parse(req.query);
  const where = clientId ? { clientId } : {};
  const [projects, trials, contracts] = await Promise.all([
    prisma.project.findMany({ where, select: { referenceNo: true, name: true }, orderBy: { id: 'desc' }, take: 200 }),
    prisma.trialEnrollment.findMany({ where, select: { referenceNo: true, agreementRef: true }, orderBy: { id: 'desc' }, take: 200 }),
    prisma.contract.findMany({ where: { ...where, evidenceRef: { not: null } }, select: { evidenceRef: true, title: true }, orderBy: { id: 'desc' }, take: 200 }),
  ]);
  const out = new Map<string, { value: string; label: string; hint: string }>();
  const add = (value: string | null | undefined, label: string, hint: string) => { const v = value?.trim(); if (v && !out.has(v)) out.set(v, { value: v, label, hint }); };
  for (const p of projects) add(p.referenceNo, `${p.referenceNo} · ${p.name}`, 'Project');
  for (const t of trials) { add(t.agreementRef, t.agreementRef ?? '', 'Trial agreement'); add(t.referenceNo, t.referenceNo, 'Trial'); }
  for (const c of contracts) add(c.evidenceRef, `${c.evidenceRef} · ${c.title}`, 'Contract');
  res.json({ data: [...out.values()] });
}));

/**
 * Replace the Bill To snapshot of an invoice (choose another contact or correct a detail).
 * Issued invoices never change by themselves when the client profile changes; this is the explicit, audited way.
 */
financeRouter.post('/finance/invoices/:id/billing', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.invoices.manage');
  const b = z.object({ contactId: z.number().int().positive().nullish(), billing: billingOverrideSchema.optional(), refreshFromClient: z.boolean().default(false) }).parse(req.body);
  const id = intParam(req.params.id);
  const inv = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${id} FOR UPDATE`;
    const cur = await tx.invoice.findUnique({ where: { id } });
    if (!cur) throw notFound();
    if (cur.status === 'VOID') throw conflict('Voided invoices cannot be changed.');
    const details = (cur.details as Record<string, any> | null) ?? {};
    const old = (details.clientSnapshot ?? {}) as Record<string, string>;
    const keep: Record<string, string> = {};
    if (!b.refreshFromClient) for (const k of Object.keys(billingOverrideSchema.shape)) if (k in old) keep[k] = String(old[k] ?? '');
    const snapshot = await clientBilling(tx, cur.clientId, b.contactId ?? undefined, { ...(b.contactId ? {} : keep), ...b.billing });
    const draft = details.draft ? { ...details.draft, contactId: b.contactId ?? details.draft.contactId ?? null, billing: { ...(details.draft.billing ?? {}), ...b.billing } } : undefined;
    await audit(tx, u.id, 'invoice.billing_updated', 'invoice', id, { before: old, after: snapshot });
    return tx.invoice.update({ where: { id }, data: { details: { ...details, clientSnapshot: snapshot, ...(draft ? { draft } : {}) } } });
  });
  res.json({ data: inv });
}));

async function invoiceWithBalance(id: number) {
  const inv = await prisma.invoice.findUnique({ where: { id }, include: { client: { select: { id: true, name: true, referenceNo: true, email: true } }, project: { select: { id: true, name: true } }, items: true, receipts: { orderBy: { receivedDate: 'asc' } }, submissions: { orderBy: { createdAt: 'desc' } }, links: { where: { revoked: false }, select: { id: true, expiresAt: true, createdAt: true } } } });
  if (!inv) throw notFound();
  const paid = inv.receipts.filter((r) => !r.voidJournalId).reduce((a, r) => a + dec(r.amount), 0);
  const voidIds = inv.receipts.flatMap((r) => (r.voidJournalId ? [r.voidJournalId] : []));
  const refundIds = new Set(voidIds.length ? (await prisma.journal.findMany({ where: { id: { in: voidIds }, kind: 'refund' }, select: { id: true } })).map((j) => j.id) : []);
  const reviewers = await userNames(inv.submissions.map((s) => s.reviewedById));
  const last = inv.submissions[0];
  const stage = paymentStage({ status: inv.status, pendingSlips: inv.submissions.filter((s) => s.status === 'Pending').length, lastSlipRejected: last?.status === 'Rejected' });
  return { ...inv, paymentStage: stage, submissions: inv.submissions.map((s) => ({ ...s, reviewedBy: s.reviewedById ? reviewers[s.reviewedById] ?? null : null })), receipts: inv.receipts.map((r) => ({ ...r, refunded: !!r.voidJournalId && refundIds.has(r.voidJournalId) })), paid: toDec(paid), balance: toDec(outstanding(dec(inv.total), inv.receipts.map((r) => ({ amount: dec(r.amount), voided: !!r.voidJournalId })))) };
}

financeRouter.get('/finance/invoices/:id', route(async (req, res) => {
  assertCan(currentUser(req), 'finance.view');
  res.json({ data: await invoiceWithBalance(intParam(req.params.id)) });
}));

financeRouter.get('/finance/invoices/:id/pdf', route(async (req, res) => {
  assertCan(currentUser(req), 'finance.view');
  const inv = await invoiceWithBalance(intParam(req.params.id));
  // Drafts and pro formas show the client's current details; issued invoices keep their frozen snapshot.
  if (inv.status === 'DRAFT' || inv.status === 'PRO_FORMA') {
    const d = ((inv.details as Record<string, any> | null) ?? {});
    const snap = await prisma.$transaction((tx) => clientBilling(tx, inv.clientId, d.draft?.contactId ?? null, d.draft?.billing));
    (inv as any).details = { ...d, clientSnapshot: snap };
  }
  const pdf = await renderInvoicePdf(inv);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${inv.number}.pdf"`);
  res.end(pdf);
}));

financeRouter.post('/finance/invoices/:id/void', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.invoices.manage');
  const { reason } = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body);
  const id = intParam(req.params.id);
  const r = await prisma.$transaction(async (tx) => {
    await financeLock(tx);
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id }, include: { receipts: true } });
    if (inv.status === 'VOID') throw conflict('Invoice already voided.');
    if (inv.status === 'DRAFT' || inv.status === 'PRO_FORMA' || !inv.journalId) throw badRequest('Drafts and pro forma invoices are not posted; delete them instead of voiding.');
    if (inv.receipts.some((x) => !x.voidJournalId)) throw badRequest('Void the receipts on this invoice first.');
    const rev = await reverseJournal(tx, inv.journalId!, u.id, `Invoice ${inv.number} voided: ${reason}`);
    return tx.invoice.update({ where: { id }, data: { status: 'VOID', voidJournalId: rev.id, billingItemId: null } });
  });
  res.json({ data: r });
}));

/**
 * Full refund and void in one step. Each live receipt gets a refund journal (Dr receivable /
 * Cr the account that paid the client back), then the invoice is reversed, all on the refund
 * date. Unlike voiding a receipt, the original payment stays in the bank on its own date.
 */
financeRouter.post('/finance/invoices/:id/refund-void', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.invoices.manage');
  assertCan(u, 'finance.receipts.manage');
  const b = z.object({ date: isoDate, paidFrom: z.string().min(1).max(20), reference: z.string().trim().max(190).optional(), reason: z.string().trim().min(3).max(500) }).parse(req.body);
  if (b.date > today()) throw badRequest('The refund date cannot be in the future.');
  const id = intParam(req.params.id);
  const r = await prisma.$transaction(async (tx) => {
    await financeLock(tx);
    await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${id} FOR UPDATE`;
    const inv = await tx.invoice.findUnique({ where: { id }, include: { receipts: true } });
    if (!inv) throw notFound();
    if (inv.status === 'VOID') throw conflict('Invoice already voided.');
    if (!inv.journalId) throw badRequest('Drafts and pro forma invoices are not posted; delete them instead of voiding.');
    const live = inv.receipts.filter((x) => !x.voidJournalId);
    if (!live.length) throw badRequest('There is no payment to refund on this invoice. Use Void instead.');
    if (b.date < ymd(inv.issueDate)!) throw badRequest('The refund cannot be dated before the invoice.');
    const { refs } = await accountMap(tx);
    const acc = await configuredAccounts();
    for (const rc of live) {
      const orig = await tx.journal.findUniqueOrThrow({ where: { id: rc.journalId }, include: { lines: { include: { account: true } }, reversedBy: true } });
      if (orig.reversedBy) throw conflict(`The payment journal ${orig.number ?? orig.id} has already been reversed.`);
      const lines = refundPosting({
        receiptLines: orig.lines.map((l) => ({ account: l.account.code, debit: dec(l.debit), credit: dec(l.credit), projectId: l.projectId, clientId: l.clientId })),
        paidFrom: refs.get(b.paidFrom), date: b.date, receivedDate: ymd(rc.receivedDate)!,
      }, refs, acc);
      const j = await postJournal(tx, { date: b.date, description: `Refund — ${inv.number}: ${b.reason}`, reference: b.reference, kind: 'refund', lines, userId: u.id, clientId: inv.clientId, reversalOfId: orig.id, sourceType: 'invoice', sourceId: inv.id });
      await tx.receipt.update({ where: { id: rc.id }, data: { voidJournalId: j.id } });
    }
    const rev = await reverseJournal(tx, inv.journalId, u.id, `Invoice ${inv.number} refunded and voided: ${b.reason}`, b.date);
    const refunded = toDec(live.reduce((a, x) => a + dec(x.amount), 0));
    await audit(tx, u.id, 'invoice.refunded_voided', 'invoice', id, { ...b, refunded }, req.ip);
    return tx.invoice.update({ where: { id }, data: { status: 'VOID', voidJournalId: rev.id, billingItemId: null } });
  });
  res.json({ data: r });
}));

/** Receipt with row lock on the invoice: concurrent or double submissions cannot overpay. */
const PAYMENT_METHODS = ['Bank transfer', 'Cash', 'Cheque', 'Card', 'Online', 'Other'] as const;
export async function recordReceipt(tx: Tx, u: AuthUser, invoiceId: number, b: { amount: number; date: string; bankAccount: string; reference?: string; method?: string; requestKey: string; submissionId?: number }) {
  await financeLock(tx);
  await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${invoiceId} FOR UPDATE`;
  const inv = await tx.invoice.findUnique({ where: { id: invoiceId }, include: { receipts: true } });
  if (!inv || inv.status === 'VOID') throw badRequest('Invoice not found or voided.');
  if (inv.status === 'DRAFT' || inv.status === 'PRO_FORMA') throw badRequest('Issue this invoice before recording payments.');
  if (b.reference) {
    const dup = inv.receipts.find((r) => !r.voidJournalId && r.reference && r.reference === b.reference);
    if (dup) throw conflict(`A receipt with reference "${b.reference}" is already recorded on this invoice.`);
  }
  const balance = outstanding(dec(inv.total), inv.receipts.map((r) => ({ amount: dec(r.amount), voided: !!r.voidJournalId })));
  const { refs } = await accountMap(tx);
  const acc = await configuredAccounts();
  const lines = receiptPosting({ amount: b.amount, bankAccount: refs.get(b.bankAccount), date: b.date, invoiceIssueDate: ymd(inv.issueDate)!, balance, clientId: inv.clientId, projectId: inv.projectId }, acc);
  const j = await postJournal(tx, { date: b.date, description: `Payment — ${inv.number}`, reference: b.reference, kind: 'receipt', lines, userId: u.id, clientId: inv.clientId, requestKey: b.requestKey, sourceType: 'invoice', sourceId: inv.id });
  const receipt = await tx.receipt.create({ data: { invoiceId: inv.id, journalId: j.id, amount: toDec(b.amount), receivedDate: dateOnly(b.date), method: b.method, reference: b.reference, bankAccountCode: b.bankAccount, submissionId: b.submissionId ?? null } });
  const paid = dec(inv.total) - balance + b.amount;
  await tx.invoice.update({ where: { id: inv.id }, data: { status: invoiceStatus(dec(inv.total), paid, false) } });
  // A payment against a service cycle's invoice satisfies its payment condition (pending project starts).
  await onInvoicePayment(tx, inv.id, u.id);
  return receipt;
}

/** A verified payment may complete a sale. The receipt stands even if this fails; the background check repeats it. */
async function paymentsChanged(): Promise<void> {
  try { await confirmPaidWins(); } catch (e) { logger.error({ err: (e as Error).message }, 'Confirming paid wins failed'); }
}

financeRouter.post('/finance/invoices/:id/receipts', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.receipts.manage');
  const b = z.object({ amount: money, date: isoDate, bankAccount: z.string().max(20), reference: z.string().max(190).optional(), method: z.enum(PAYMENT_METHODS).optional(), requestKey: rk }).parse(req.body);
  const r = await prisma.$transaction((tx) => recordReceipt(tx, u, intParam(req.params.id), b));
  await paymentsChanged();
  res.status(201).json({ data: r });
}));

financeRouter.post('/finance/receipts/:id/void', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.receipts.manage');
  const { reason } = z.object({ reason: z.string().trim().min(3).max(500) }).parse(req.body);
  const id = intParam(req.params.id);
  const r = await prisma.$transaction(async (tx) => {
    const rc = await tx.receipt.findUniqueOrThrow({ where: { id }, include: { invoice: { include: { receipts: true } } } });
    if (rc.voidJournalId) throw conflict('Receipt already voided.');
    const rev = await reverseJournal(tx, rc.journalId, u.id, `Receipt voided: ${reason}`);
    await tx.receipt.update({ where: { id }, data: { voidJournalId: rev.id } });
    const paid = rc.invoice.receipts.filter((x) => !x.voidJournalId && x.id !== id).reduce((a, x) => a + dec(x.amount), 0);
    return tx.invoice.update({ where: { id: rc.invoiceId }, data: { status: invoiceStatus(dec(rc.invoice.total), paid, false) } });
  });
  res.json({ data: r });
}));

// ------------------------------------------------------------------ payment portal (staff side)
financeRouter.post('/finance/invoices/:id/link', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.invoices.manage');
  const inv = await prisma.invoice.findUnique({ where: { id: intParam(req.params.id) } });
  if (!inv || inv.status === 'VOID') throw notFound();
  if (inv.status === 'DRAFT' || inv.status === 'PRO_FORMA') throw badRequest('Issue this invoice before sending a payment link.');
  const token = randomToken(32);
  await prisma.invoiceLink.create({ data: { invoiceId: inv.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 30 * 86400_000) } });
  await audit(prisma, u.id, 'invoice.link_created', 'invoice', inv.id, null, req.ip);
  res.status(201).json({ data: { url: `${(process.env.APP_ORIGIN ?? '').split(',')[0]}/pay/${token}`, expiresInDays: 30 } });
}));
financeRouter.post('/finance/invoice-links/:id/revoke', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.invoices.manage');
  await prisma.invoiceLink.update({ where: { id: intParam(req.params.id) }, data: { revoked: true } });
  res.json({ ok: true });
}));
/** Slips clients sent. Nothing is posted to cash or bank until finance verifies one. */
financeRouter.get('/finance/payment-submissions', route(async (req, res) => {
  assertCan(currentUser(req), 'finance.view');
  const { status } = z.object({ status: z.enum(['Pending', 'Accepted', 'Rejected']).default('Pending') }).parse(req.query);
  const rows = await prisma.paymentSubmission.findMany({ where: { status }, include: { invoice: { select: { id: true, number: true, client: { select: { name: true } } } } }, orderBy: { createdAt: status === 'Pending' ? 'asc' : 'desc' }, take: 200 });
  res.json({ data: rows });
}));
financeRouter.post('/finance/payment-submissions/:id/review', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.receipts.manage');
  const b = z.object({ decision: z.enum(['accept', 'reject']), note: z.string().trim().max(2000).optional(), bankAccount: z.string().max(20).optional(), requestKey: rk.optional(), amount: money.optional(), date: isoDate.optional(), method: z.enum(PAYMENT_METHODS).default('Bank transfer') }).parse(req.body);
  if (b.decision === 'reject' && (b.note ?? '').length < 3) throw badRequest('Record why the payment slip is rejected.');
  const id = intParam(req.params.id);
  const out = await prisma.$transaction(async (tx) => {
    // Lock the slip so two reviewers (or a double click) cannot both post it.
    await tx.$queryRaw`SELECT id FROM payment_submissions WHERE id = ${id} FOR UPDATE`;
    const s = await tx.paymentSubmission.findUniqueOrThrow({ where: { id }, include: { invoice: { select: { number: true, client: { select: { name: true, accountManagerId: true } } } } } });
    if (s.status !== 'Pending') throw conflict('This submission has already been reviewed.');
    // The verified amount is what actually arrived; the client's own figure stays on the slip.
    const verified = b.amount ?? dec(s.amount);
    if (b.decision === 'accept') {
      if (verified <= 0) throw badRequest('Enter the amount that was received.');
      if (verified !== dec(s.amount) && (b.note ?? '').length < 3) throw badRequest('Explain why the verified amount differs from the slip.');
      if (!b.bankAccount || !b.requestKey) throw badRequest('Choose the bank account the money was received into.');
      await recordReceipt(tx, u, s.invoiceId, { amount: verified, date: b.date ?? ymd(s.paymentDate)!, bankAccount: b.bankAccount, reference: s.reference, method: b.method, requestKey: b.requestKey, submissionId: s.id });
    }
    const accepted = b.decision === 'accept';
    const row = await tx.paymentSubmission.update({ where: { id: s.id }, data: { status: accepted ? 'Accepted' : 'Rejected', ...(accepted ? { verifiedAmount: toDec(verified), method: b.method } : {}), reviewNote: b.note, reviewedById: u.id, reviewedAt: new Date() } });
    await audit(tx, u.id, accepted ? 'payment.verified' : 'payment.rejected', 'invoice', s.invoiceId, { submissionId: s.id, claimed: s.amount, verified: accepted ? toDec(verified) : null, reference: s.reference, bankAccount: accepted ? b.bankAccount : null, note: b.note }, req.ip);
    const people = [...(await usersWithPermission('finance.invoices.manage', tx)), ...(await usersWithPermission('finance.receipts.manage', tx)), s.invoice.client.accountManagerId].filter((x) => x !== u.id);
    await notify({ userIds: people, type: accepted ? 'payment.verified' : 'payment.rejected', title: `Payment ${accepted ? 'verified' : 'rejected'}: ${s.invoice.number}`, body: accepted ? `${s.invoice.client.name} · LKR ${toDec(verified)} · ref ${s.reference}. Verified by ${u.name}.` : `${s.invoice.client.name} · ref ${s.reference}. ${b.note}`, entityType: 'invoice', entityId: s.invoiceId, link: `/finance/invoices/${s.invoiceId}`, dedupeKey: `slip-${s.id}-${b.decision}` }, tx);
    return row;
  });
  if (b.decision === 'accept') await paymentsChanged();
  res.json({ data: out });
}));

// ------------------------------------------------------------------ billing schedules
financeRouter.post('/finance/billing-schedules', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.invoices.manage');
  const b = z.object({ title: z.string().min(3).max(190), clientId: z.number().int().positive(), projectId: z.number().int().positive().nullish(), basis: money, reason: z.string().max(2000).optional(), rows: z.array(z.object({ label: z.string().min(1).max(190), dueDate: isoDate, percent: z.number().positive().max(100) })).min(1).max(60) }).parse(req.body);
  const pct = b.rows.reduce((a, r) => a + r.percent, 0);
  if (Math.abs(pct - 100) > 0.001) throw badRequest(`Instalments add up to ${pct}%, not 100%.`);
  const amounts = allocate(b.basis, b.rows.map((r) => Math.round(r.percent * 1000)));
  const s = await prisma.billingSchedule.create({ data: { title: b.title, clientId: b.clientId, projectId: b.projectId ?? null, basis: toDec(b.basis), reason: b.reason, items: { create: b.rows.map((r, i) => ({ label: r.label, dueDate: dateOnly(r.dueDate), amount: toDec(amounts[i]), position: i + 1 })) } }, include: { items: true } });
  await audit(prisma, u.id, 'billing_schedule.created', 'billing_schedule', s.id, b, req.ip);
  res.status(201).json({ data: s });
}));
financeRouter.get('/finance/billing-schedules/:id', route(async (req, res) => {
  assertCan(currentUser(req), 'finance.view');
  const s = await prisma.billingSchedule.findUnique({ where: { id: intParam(req.params.id) }, include: { items: { include: { invoice: { select: { id: true, number: true, status: true, total: true } } }, orderBy: { position: 'asc' } }, client: { select: { name: true } }, project: { select: { name: true } } } });
  if (!s) throw notFound();
  res.json({ data: s });
}));

// ------------------------------------------------------------------ expenses & claims
financeRouter.post('/finance/expenses', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.expenses.submit');
  const b = z.object({ kind: z.enum(['expense', 'claim', 'contractor', 'advertising', 'purchase']), expenseDate: isoDate, description: z.string().trim().min(3).max(2000), accountCode: z.string().max(20), supplierId: z.number().int().positive().nullish(), projectId: z.number().int().positive().nullish(), clientId: z.number().int().positive().nullish(), amount: money, taxAmount: money.default('0'), isLabour: z.boolean().default(false), requestKey: rk }).parse(req.body);
  const out = await prisma.$transaction(async (tx) => {
    const acc = await tx.account.findUnique({ where: { code: b.accountCode } });
    if (!acc || acc.type !== 'EXPENSE' || !acc.active) throw badRequest('Choose an active expense account.');
    if (await tx.expense.findUnique({ where: { requestKey: b.requestKey } })) throw conflict('This expense was already submitted.');
    const e = await tx.expense.create({ data: { kind: b.kind, expenseDate: dateOnly(b.expenseDate), description: b.description, accountId: acc.id, supplierId: b.supplierId ?? null, projectId: b.projectId ?? null, clientId: b.clientId ?? null, employeeId: u.employeeId, amount: toDec(b.amount), taxAmount: toDec(b.taxAmount), isLabour: b.isLabour, submittedById: u.id, requestKey: b.requestKey } });
    const managerUserId = (await tx.user.findUnique({ where: { id: u.id }, select: { managerId: true } }))?.managerId ?? null;
    await createApproval(tx, { type: 'expense', entityType: 'expense', entityId: e.id, title: `${b.kind === 'claim' ? 'Claim' : 'Expense'}: ${b.description.slice(0, 120)} — LKR ${toDec(b.amount)}`, requestedById: u.id, managerUserId });
    return e;
  });
  res.status(201).json({ data: out });
}));

registerApprovalEffects('expense', {
  /** Approved expenses accrue: Dr expense / Cr accounts payable (claims: Cr payable to employee). */
  onApproved: async (tx, r, actor) => {
    const e = await tx.expense.findUniqueOrThrow({ where: { id: r.entityId }, include: { account: true } });
    if (e.journalId) return;
    const acc = await configuredAccounts();
    const total = dec(e.amount) + dec(e.taxAmount);
    const j = await postJournal(tx, { date: ymd(e.expenseDate)!, description: `${e.kind === 'claim' ? 'Employee claim' : 'Expense'}: ${e.description}`, kind: 'expense', lines: [debit(e.account.code, total, { projectId: e.projectId, clientId: e.clientId }), credit(acc.payable, total)], userId: actor.id, supplierId: e.supplierId, employeeId: e.employeeId, sourceType: 'expense', sourceId: e.id });
    await tx.expense.update({ where: { id: e.id }, data: { status: 'APPROVED', journalId: j.id } });
  },
  onRejected: async (tx, r) => { await tx.expense.update({ where: { id: r.entityId }, data: { status: 'REJECTED' } }); },
});

financeRouter.post('/finance/expenses/:id/pay', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.journals.post');
  const b = z.object({ date: isoDate, bankAccount: z.string().max(20), reference: z.string().max(190).optional(), requestKey: rk }).parse(req.body);
  const out = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM expenses WHERE id = ${intParam(req.params.id)} FOR UPDATE`;
    const e = await tx.expense.findUniqueOrThrow({ where: { id: intParam(req.params.id) } });
    if (e.status !== 'APPROVED' || !e.journalId) throw badRequest('Only approved expenses can be paid.');
    if (e.paidJournalId) throw conflict('This expense is already paid.');
    const { refs } = await accountMap(tx);
    if (!refs.get(b.bankAccount)?.isBank) throw badRequest('Choose a cash / bank account.');
    const acc = await configuredAccounts();
    const total = dec(e.amount) + dec(e.taxAmount);
    const j = await postJournal(tx, { date: b.date, description: `Payment of expense #${e.id}: ${e.description}`, reference: b.reference, kind: 'expense_payment', lines: [debit(acc.payable, total), credit(b.bankAccount, total)], userId: u.id, supplierId: e.supplierId, employeeId: e.employeeId, requestKey: b.requestKey, sourceType: 'expense', sourceId: e.id });
    return tx.expense.update({ where: { id: e.id }, data: { paymentStatus: 'paid', paidJournalId: j.id } });
  });
  res.json({ data: out });
}));

// ------------------------------------------------------------------ payroll
financeRouter.post('/finance/payroll', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.payroll.manage');
  const b = z.object({ employeeId: z.number().int().positive(), period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), date: isoDate, base: money, allowances: optMoney, commission: optMoney, epfEarnings: optMoney, apit: optMoney, deductions: optMoney, requestKey: rk }).parse(req.body);
  const out = await prisma.$transaction(async (tx) => {
    const emp = await tx.employee.findUnique({ where: { id: b.employeeId } });
    if (!emp) throw badRequest('Employee not found.');
    const live = await tx.payslip.findFirst({ where: { employeeId: emp.id, period: b.period, voidJournalId: null } });
    if (live) throw conflict('Payroll already exists for this employee and period.');
    const r = calculatePayroll({ ...b, employmentType: emp.employmentType }, { epfEmployeePct: await getSetting('payroll.epfEmployeePct', '8'), epfEmployerPct: await getSetting('payroll.epfEmployerPct', '12'), etfEmployerPct: await getSetting('payroll.etfEmployerPct', '3') });
    const j = await postJournal(tx, { date: b.date, description: `Payroll ${b.period} — ${emp.name}`, kind: 'payroll', lines: payrollPosting(r, await configuredAccounts()), userId: u.id, employeeId: emp.id, requestKey: b.requestKey, sourceType: 'payslip' });
    const rev = ((await tx.payslip.aggregate({ where: { employeeId: emp.id, period: b.period }, _max: { revision: true } }))._max.revision ?? 0) + 1;
    const p = await tx.payslip.create({ data: { employeeId: emp.id, period: b.period, revision: rev, base: toDec(r.base), allowances: toDec(r.allowances), commission: toDec(r.commission), gross: toDec(r.gross), epfEarnings: toDec(r.epfEarnings), epfEmployee: toDec(r.epfEmployee), epfEmployer: toDec(r.epfEmployer), etfEmployer: toDec(r.etfEmployer), apit: toDec(r.apit), deductions: toDec(r.deductions), net: toDec(r.net), journalId: j.id } });
    if (emp.userId) await notify({ userIds: [emp.userId], type: 'payroll.posted', title: 'Payroll posted', body: `Payroll ${b.period} net pay: LKR ${toDec(r.net)}`, entityType: 'payslip', entityId: p.id }, tx);
    return p;
  });
  res.status(201).json({ data: out });
}));

financeRouter.post('/finance/payroll/:id/pay', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.payroll.manage');
  const b = z.object({ date: isoDate, bankAccount: z.string().max(20), reference: z.string().max(190).optional(), requestKey: rk }).parse(req.body);
  const out = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM payslips WHERE id = ${intParam(req.params.id)} FOR UPDATE`;
    const p = await tx.payslip.findUniqueOrThrow({ where: { id: intParam(req.params.id) }, include: { employee: true } });
    if (p.paidJournalId || p.voidJournalId) throw conflict('Payroll not found or already paid.');
    const { refs } = await accountMap(tx);
    if (!refs.get(b.bankAccount)?.isBank) throw badRequest('Choose a bank account.');
    const orig = await tx.journal.findUniqueOrThrow({ where: { id: p.journalId } });
    if (b.date < ymd(orig.entryDate)!) throw badRequest('Salary payment cannot predate payroll.');
    const acc = await configuredAccounts();
    const j = await postJournal(tx, { date: b.date, description: `Salary payment — ${p.employee.name} ${p.period}`, reference: b.reference, kind: 'salary_payment', lines: [debit(acc.salariesPayable, dec(p.net)), credit(b.bankAccount, dec(p.net))], userId: u.id, employeeId: p.employeeId, requestKey: b.requestKey, sourceType: 'payslip', sourceId: p.id });
    return tx.payslip.update({ where: { id: p.id }, data: { paidJournalId: j.id, status: 'Paid' } });
  });
  res.json({ data: out });
}));

financeRouter.get('/finance/payroll/mine', route(async (req, res) => {
  const u = currentUser(req);
  if (!u.employeeId) return res.json({ data: [] });
  res.json({ data: await prisma.payslip.findMany({ where: { employeeId: u.employeeId, voidJournalId: null }, orderBy: { period: 'desc' } }) });
}));

// ------------------------------------------------------------------ cheques
financeRouter.post('/finance/cheques', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.cheques.manage');
  const b = z.object({ bankAccountCode: z.string().max(20), number: z.string().min(1).max(30), payee: z.string().min(2).max(190), issueDate: isoDate, chequeDate: isoDate, purpose: z.enum(['supplier', 'payroll', 'team_payment', 'other']), amount: money, requestKey: rk }).parse(req.body);
  const c = await prisma.cheque.create({ data: { ...b, issueDate: dateOnly(b.issueDate), chequeDate: dateOnly(b.chequeDate), amount: toDec(b.amount), status: 'Issued' } });
  await audit(prisma, u.id, 'cheque.issued', 'cheque', c.id, { number: b.number, amount: toDec(b.amount) }, req.ip);
  res.status(201).json({ data: c });
}));
financeRouter.post('/finance/cheques/:id/status', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.cheques.manage');
  const { status, date, requestKey } = z.object({ status: z.enum(['Presented', 'Cleared', 'Bounced', 'Cancelled']), date: isoDate.optional(), requestKey: rk.optional() }).parse(req.body);
  const out = await prisma.$transaction(async (tx) => {
    const c = await tx.cheque.findUniqueOrThrow({ where: { id: intParam(req.params.id) } });
    const allowed: Record<string, string[]> = { Issued: ['Presented', 'Cancelled'], Presented: ['Cleared', 'Bounced'], Bounced: ['Presented', 'Cancelled'] };
    if (!allowed[c.status]?.includes(status)) throw badRequest(`A ${c.status.toLowerCase()} cheque cannot be marked ${status.toLowerCase()}.`);
    let journalId = c.journalId;
    if (status === 'Cleared' && !journalId) {
      // Cleared cheques settle accounts payable from the bank account.
      const acc = await configuredAccounts();
      const j = await postJournal(tx, { date: date ?? today(), description: `Cheque ${c.number} cleared — ${c.payee}`, reference: c.number, kind: 'cheque', lines: [debit(acc.payable, dec(c.amount)), credit(c.bankAccountCode, dec(c.amount))], userId: u.id, requestKey: requestKey, sourceType: 'cheque', sourceId: c.id });
      journalId = j.id;
    }
    return tx.cheque.update({ where: { id: c.id }, data: { status, journalId } });
  });
  res.json({ data: out });
}));

// ------------------------------------------------------------------ team fees & payment advices
financeRouter.post('/finance/team-fees', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.team_payments.manage');
  const b = z.object({ employeeId: z.number().int().positive(), projectId: z.number().int().positive().nullish(), title: z.string().min(3).max(190), kind: z.string().min(2).max(40), gross: money, date: isoDate, expenseAccount: z.string().default('5010'), payableAccount: z.string().default('2350'), notes: z.string().max(2000).optional(), requestKey: rk }).parse(req.body);
  const fee = await prisma.$transaction(async (tx) => {
    const j = await postJournal(tx, { date: b.date, description: `Team fee: ${b.title}`, kind: 'team_fee', lines: [debit(b.expenseAccount, b.gross, { projectId: b.projectId ?? null }), credit(b.payableAccount, b.gross)], userId: u.id, employeeId: b.employeeId, requestKey: b.requestKey, sourceType: 'team_fee' });
    return tx.teamFee.create({ data: { employeeId: b.employeeId, projectId: b.projectId ?? null, title: b.title, kind: b.kind, gross: toDec(b.gross), basis: toDec(b.gross), expenseAccount: b.expenseAccount, payableAccount: b.payableAccount, feeDate: dateOnly(b.date), notes: b.notes, status: 'Approved', journalId: j.id } });
  });
  res.status(201).json({ data: fee });
}));
financeRouter.post('/finance/team-fees/:id/pay', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.team_payments.manage');
  const b = z.object({ amount: money, date: isoDate, bankAccount: z.string().max(20), method: z.string().max(30).optional(), reference: z.string().max(190).optional(), requestKey: rk }).parse(req.body);
  const out = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM team_fees WHERE id = ${intParam(req.params.id)} FOR UPDATE`;
    const fee = await tx.teamFee.findUniqueOrThrow({ where: { id: intParam(req.params.id) }, include: { payments: true } });
    if (fee.status === 'Voided') throw badRequest('Fee is voided.');
    const paid = fee.payments.filter((p) => !p.voidJournalId).reduce((a, p) => a + dec(p.amount), 0);
    if (b.amount <= 0 || paid + b.amount > dec(fee.gross)) throw badRequest(`Payment exceeds the remaining balance of LKR ${toDec(dec(fee.gross) - paid)}.`);
    const number = await nextNumber(tx, 'advice', REFERENCE_PREFIXES.advice, Number(b.date.slice(0, 4)));
    const j = await postJournal(tx, { date: b.date, description: `Payment advice ${number} — ${fee.title}`, reference: b.reference, kind: 'team_payment', lines: [debit(fee.payableAccount, b.amount), credit(b.bankAccount, b.amount)], userId: u.id, employeeId: fee.employeeId, requestKey: b.requestKey, sourceType: 'team_fee', sourceId: fee.id });
    const p = await tx.teamPayment.create({ data: { number, employeeId: fee.employeeId, feeId: fee.id, projectId: fee.projectId, kind: 'Payment', paymentDate: dateOnly(b.date), amount: toDec(b.amount), clearedAmount: toDec(b.amount), journalId: j.id, method: b.method, reference: b.reference, requestKey: b.requestKey } });
    if (paid + b.amount === dec(fee.gross)) await tx.teamFee.update({ where: { id: fee.id }, data: { status: 'Paid' } });
    return p;
  });
  res.status(201).json({ data: out });
}));

// ------------------------------------------------------------------ periods & reports
financeRouter.post('/finance/periods/close', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.periods.close');
  const { through } = z.object({ through: isoDate }).parse(req.body);
  await prisma.$transaction(async (tx) => {
    const current = await financeLock(tx);
    if (current && through < current) throw badRequest(`Books are already closed through ${current}; periods cannot be reopened here.`);
    if (through >= today()) throw badRequest('You can only close past dates.');
    await setSetting('finance.closedThrough', through, tx);
    await audit(tx, u.id, 'finance.period_closed', 'settings', 'finance.closedThrough', { from: current, to: through }, req.ip);
  });
  res.json({ ok: true, closedThrough: through });
}));

async function ledgerLines(from?: string, to?: string) {
  return prisma.journalLine.findMany({ where: { journal: { entryDate: { gte: from ? dateOnly(from) : undefined, lte: to ? dateOnly(to) : undefined } } }, select: { debit: true, credit: true, account: { select: { code: true, name: true, type: true, isBank: true } } } });
}

financeRouter.get('/finance/reports/:report', requirePermission('finance.reports', 'finance.view'), route(async (req, res) => {
  const report = z.enum(['trial-balance', 'profit-loss', 'balance-sheet', 'ar-aging', 'cash']).parse(req.params.report);
  const q = z.object({ from: isoDate.optional(), to: isoDate.default(today()) }).parse(req.query);
  if (report === 'ar-aging') {
    const invs = await prisma.invoice.findMany({ where: { status: { in: ['ISSUED', 'PARTIAL'] }, issueDate: { lte: dateOnly(q.to) } }, include: { receipts: true, client: { select: { name: true } } } });
    const rows = invs.map((i) => {
      const bal = outstanding(dec(i.total), i.receipts.filter((r) => ymd(r.receivedDate)! <= q.to).map((r) => ({ amount: dec(r.amount), voided: !!r.voidJournalId })));
      const days = Math.floor((Date.parse(q.to) - i.dueDate.getTime()) / 86400_000);
      return { invoiceId: i.id, number: i.number, client: i.client.name, dueDate: ymd(i.dueDate), balance: toDec(bal), daysOverdue: Math.max(0, days), bucket: days <= 0 ? 'current' : days <= 30 ? '1-30' : days <= 60 ? '31-60' : days <= 90 ? '61-90' : '90+' };
    }).filter((r) => dec(r.balance) > 0);
    return res.json({ data: rows, asOf: q.to });
  }
  const lines = await ledgerLines(report === 'profit-loss' ? q.from : undefined, q.to);
  const tb = trialBalance(lines.map((l) => ({ account: l.account.code, debit: dec(l.debit), credit: dec(l.credit) })));
  const meta = new Map(lines.map((l) => [l.account.code, l.account]));
  const types = new Map([...meta].map(([k, v]) => [k, v.type as AccountType]));
  const rows = [...tb].sort(([a], [b]) => a.localeCompare(b)).map(([code, bal]) => ({ code, name: meta.get(code)!.name, type: meta.get(code)!.type, debit: toDec(bal > 0 ? bal : 0), credit: toDec(bal < 0 ? -bal : 0), balance: toDec(bal) }));
  if (report === 'trial-balance') return res.json({ data: rows, totals: { debit: toDec(rows.reduce((a, r) => a + dec(r.debit), 0)), credit: toDec(rows.reduce((a, r) => a + dec(r.credit), 0)) }, asOf: q.to });
  if (report === 'profit-loss') {
    const pl = profitAndLoss(tb, types);
    return res.json({ data: rows.filter((r) => ['INCOME', 'EXPENSE'].includes(r.type)), totals: { income: toDec(pl.income), expenses: toDec(pl.expenses), profit: toDec(pl.profit) }, from: q.from ?? null, to: q.to });
  }
  if (report === 'cash') {
    const cash = rows.filter((r) => meta.get(r.code)?.isBank);
    return res.json({ data: cash, totals: { cash: toDec(cash.reduce((a, r) => a + dec(r.balance), 0)) }, asOf: q.to });
  }
  // balance sheet: retained earnings = cumulative P&L
  const pl = profitAndLoss(tb, types);
  const sum = (t: string, sign = 1) => rows.filter((r) => r.type === t).reduce((a, r) => a + sign * dec(r.balance), 0);
  return res.json({ data: rows.filter((r) => ['ASSET', 'LIABILITY', 'EQUITY'].includes(r.type)), totals: { assets: toDec(sum('ASSET')), liabilities: toDec(sum('LIABILITY', -1)), equity: toDec(sum('EQUITY', -1)), currentEarnings: toDec(pl.profit), check: toDec(sum('ASSET') - sum('LIABILITY', -1) - sum('EQUITY', -1) - pl.profit) }, asOf: q.to });
}));

financeRouter.get('/finance/summary', route(async (req, res) => {
  const u = currentUser(req);
  if (!can(u, 'finance.view') && !can(u, 'dashboard.finance')) throw forbidden();
  const q = z.object({ from: isoDate, to: isoDate }).parse(req.query);
  const lines = await prisma.journalLine.findMany({ where: { journal: { entryDate: { gte: dateOnly(q.from), lte: dateOnly(q.to) } }, account: { type: { in: ['INCOME', 'EXPENSE'] } } }, select: { debit: true, credit: true, account: { select: { type: true } }, journal: { select: { entryDate: true } } } });
  const byMonth = new Map<string, { income: number; expenses: number }>();
  for (const l of lines) {
    const m = ymd(l.journal.entryDate)!.slice(0, 7);
    const row = byMonth.get(m) ?? { income: 0, expenses: 0 };
    if (l.account.type === 'INCOME') row.income += dec(l.credit) - dec(l.debit); else row.expenses += dec(l.debit) - dec(l.credit);
    byMonth.set(m, row);
  }
  const open = await prisma.invoice.findMany({ where: { status: { in: ['ISSUED', 'PARTIAL'] } }, include: { receipts: true } });
  const outstandingTotal = open.reduce((a, i) => a + outstanding(dec(i.total), i.receipts.map((r) => ({ amount: dec(r.amount), voided: !!r.voidJournalId }))), 0);
  const overdue = open.filter((i) => ymd(i.dueDate)! < today());
  res.json({ data: { months: [...byMonth].sort().map(([month, v]) => ({ month, income: toDec(v.income), expenses: toDec(v.expenses), profit: toDec(v.income - v.expenses) })), outstanding: toDec(outstandingTotal), overdueCount: overdue.length } });
}));

