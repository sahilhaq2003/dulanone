/**
 * Invoice PDF (pdfkit), drawn from the invoice template edited under
 * System Settings → Invoice template. Company, bank and footer text come from
 * settings; client details come from the invoice's billing snapshot; layout
 * comes from the template (or the built-in default).
 *
 * Where each block lands is decided by layoutInvoice (packages/domain,
 * invoiceTemplate.ts) using pdfkit's own font metrics: text boxes grow to fit,
 * blocks below them move down, and content continues on new pages. This file
 * only draws the result.
 */
import PDFDocument from 'pdfkit';
import {
  DEFAULT_INVOICE_TEMPLATE, SAMPLE_INVOICE_CONTEXT, PAGE, InvoiceTemplate, InvoiceRenderContext, TemplateBlock, ItemsBlock, TotalsBlock, TextBlock, invoiceTemplateSchema,
  LayoutMeasurer, PlacedBlock, layoutInvoice, upgradeInvoiceTemplate, itemsColumns, itemsRowMinHeight, itemsRowPadding, totalsRows, totalsRowHeight, ITEMS_CELL_PAD,
} from '@dulan/domain';
import { prisma, notFound, logger } from '../../lib/core.js';
import { getSetting } from '../../lib/services.js';
import { storage } from '../files/router.js';

export const TEMPLATE_SETTING = 'invoice.template';
const fmt = (v: unknown) => Number(v ?? 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateText = (v: unknown) => (v ? new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(String(v))) : '');
/** Never print "null" / "undefined": anything not a real value becomes ''. */
const str = (v: unknown) => (v === null || v === undefined ? '' : String(v).trim());

const FONTS: Record<InvoiceTemplate['font'], [string, string, string, string]> = {
  Helvetica: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'],
  Times: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'],
  Courier: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'],
};
const fontFor = (t: InvoiceTemplate, bold?: boolean, italic?: boolean) => FONTS[t.font][(bold ? 1 : 0) + (italic ? 2 : 0)]!;

/** The saved template, or the built-in default if none is saved or it no longer validates. */
export async function loadInvoiceTemplate(): Promise<{ template: InvoiceTemplate; isDefault: boolean }> {
  const raw = await getSetting(TEMPLATE_SETTING, '');
  if (!raw) return { template: DEFAULT_INVOICE_TEMPLATE, isDefault: true };
  try {
    return { template: upgradeInvoiceTemplate(invoiceTemplateSchema.parse(JSON.parse(raw))), isDefault: false };
  } catch (e) {
    logger.warn({ err: e }, 'Saved invoice template is invalid; using the default');
    return { template: DEFAULT_INVOICE_TEMPLATE, isDefault: true };
  }
}

/** Invoice with client, items and paid/balance, as the PDF needs it. */
export async function loadInvoiceForPdf(id: number) {
  const inv = await prisma.invoice.findUnique({ where: { id }, include: { client: { select: { id: true, name: true, email: true } }, items: true, receipts: true } });
  if (!inv) throw notFound();
  const paid = inv.receipts.filter((r) => !r.voidJournalId).reduce((a, r) => a + Number(r.amount), 0);
  return { ...inv, paid: paid.toFixed(2), balance: (Number(inv.total) - paid).toFixed(2) };
}

/** Everything a template can show, as display strings. */
export async function buildInvoiceContext(inv: any): Promise<InvoiceRenderContext> {
  const s = async (k: string) => str(await getSetting(k, ''));
  const snap = (inv.details?.clientSnapshot ?? {}) as Record<string, unknown>;
  const bankSnap = (inv.details?.bankSnapshot ?? {}) as Record<string, unknown>;
  const currency = inv.currency ?? 'LKR';
  // Totals are stored in LKR; a foreign-currency invoice prints its own currency, worked out from its lines.
  const fx = Number(inv.fxRate ?? 1) || 1;
  const foreign = currency !== 'LKR' && fx !== 1 && (inv.items ?? []).length > 0;
  let discount = Number(inv.discount ?? 0), tax = Number(inv.taxAmount ?? 0);
  let amt = { subtotal: Number(inv.subtotal ?? 0), total: Number(inv.total ?? 0), paid: Number(inv.paid ?? 0), balance: Number(inv.balance ?? 0) };
  if (foreign) {
    const items = inv.items as any[];
    const gross = items.reduce((a, it) => a + Number(it.quantity) * Number(it.unitPrice) - Number(it.discount ?? 0), 0);
    const lineTotals = items.reduce((a, it) => a + Number(it.lineTotal), 0);
    tax = items.reduce((a, it) => a + Number(it.taxAmount ?? 0), 0);
    discount = Math.max(0, Math.round((gross - (lineTotals - tax)) * 100) / 100);
    const total = Number(inv.originalAmount ?? lineTotals);
    const paid = Math.round((amt.paid / fx) * 100) / 100;
    amt = { subtotal: gross, total, paid, balance: Math.max(0, Math.round((total - paid) * 100) / 100) };
    if (Number(inv.balance ?? 0) <= 0) amt.balance = 0;
  }
  inv = { ...inv, subtotal: amt.subtotal, total: amt.total, paid: amt.paid, balance: amt.balance };
  const pick = (v: unknown, fallback: string) => (str(v) || fallback);
  return {
    currency,
    fields: {
      'company.name': await getSetting('company.name', 'Company'), 'company.tagline': await s('company.tagline'), 'company.address': await s('company.address'),
      'company.registrationNo': await s('company.registrationNo'),
      'company.phone': await s('company.phone'), 'company.email': await s('company.email'), 'company.website': await s('company.website'),
      'company.tin': await s('company.tin'), 'company.vat': await s('tax.vatNumber'),
      'invoice.title': invoiceTitle(inv), 'invoice.number': str(inv.number), 'invoice.issueDate': dateText(inv.issueDate),
      'invoice.dueDate': dateText(inv.dueDate), 'invoice.reference': str(inv.projectRef), 'invoice.servicePeriod': str(inv.servicePeriod),
      'invoice.status': inv.status ? String(inv.status).charAt(0) + String(inv.status).slice(1).toLowerCase().replace('_', ' ') : '', 'invoice.currency': currency,
      'invoice.paymentTerms': str(inv.paymentTerms), 'invoice.notes': str(inv.notes), 'invoice.footer': await getSetting('invoice.footer', 'Thank you for your business.'),
      'client.name': pick(snap.name, str(inv.client?.name)), 'client.registrationNo': str(snap.registrationNo), 'client.address': str(snap.address),
      'client.contactName': str(snap.contactName), 'client.contactDesignation': str(snap.contactDesignation),
      'client.phone': str(snap.phone), 'client.phone2': str(snap.phone2),
      'client.email': pick(snap.email, str(inv.client?.email)), 'client.reference': str(snap.reference) || str(snap.referenceNo),
      'client.tin': str(snap.tin), 'client.vat': str(snap.vat),
      'invoice.totalLkr': currency !== 'LKR' ? `LKR ${fmt(Number(inv.originalAmount ?? 0) * fx)}` : '',
      'invoice.subtotal': fmt(inv.subtotal), 'invoice.discount': discount ? fmt(discount) : '', 'invoice.tax': tax ? fmt(tax) : '',
      'invoice.total': fmt(inv.total), 'invoice.paid': fmt(inv.paid), 'invoice.balance': fmt(inv.balance),
      ...amountHeading(inv),
      'bank.beneficiary': pick(bankSnap.beneficiary, await s('invoice.bank.beneficiary')), 'bank.name': pick(bankSnap.bank, await s('invoice.bank.name')),
      'bank.branch': pick(bankSnap.branch, await s('invoice.bank.branch')), 'bank.account': pick(bankSnap.account, await s('invoice.bank.account')), 'bank.swift': pick(bankSnap.swift, await s('invoice.bank.swift')),
    },
    items: (inv.items ?? []).map((it: any) => ({ description: str(it.description), quantity: String(Number(it.quantity ?? 0)), unitPrice: fmt(it.unitPrice), amount: fmt(it.lineTotal) })),
    totals: { subtotal: fmt(inv.subtotal), discount: discount ? fmt(discount) : null, tax: tax ? fmt(tax) : null, total: fmt(inv.total), paid: fmt(inv.paid), balance: fmt(inv.balance) },
  };
}

/** The headline amount: what is still to pay, or the total once nothing is. */
function amountHeading(inv: any): Record<string, string> {
  if (inv.status === 'VOID') return { 'invoice.amountLabel': 'VOID - NO PAYMENT DUE', 'invoice.amountDue': '' };
  if (inv.status === 'PAID') return { 'invoice.amountLabel': 'PAID IN FULL', 'invoice.amountDue': fmt(inv.total) };
  return { 'invoice.amountLabel': 'AMOUNT DUE', 'invoice.amountDue': fmt(inv.balance) };
}

function invoiceTitle(inv: any): string {
  if (inv.status === 'VOID') return 'INVOICE (VOID)';
  if (inv.status === 'PRO_FORMA') return 'PRO FORMA INVOICE';
  if (inv.status === 'DRAFT') return 'DRAFT INVOICE';
  return 'INVOICE';
}

/** Sample invoice for the editor, but with the company's real details, bank account and footer. */
export async function sampleInvoiceContext(): Promise<InvoiceRenderContext> {
  const real = await buildInvoiceContext({ items: [] });
  const fields = { ...SAMPLE_INVOICE_CONTEXT.fields };
  for (const [k, v] of Object.entries(real.fields)) if ((k.startsWith('company.') || k.startsWith('bank.') || k === 'invoice.footer') && v) fields[k] = v;
  return { ...SAMPLE_INVOICE_CONTEXT, fields };
}

/** Image bytes for an image block (PNG/JPEG uploaded to the template). */
async function templateImage(fileId: number): Promise<Buffer | null> {
  const f = await prisma.fileObject.findFirst({ where: { id: fileId, entityType: 'invoice_template', deletedAt: null } });
  if (!f || !/^image\/(png|jpeg)$/.test(f.mime)) return null;
  try { return await (await storage(f.storage === 's3' ? 's3' : 'local')).get(f.storageKey); } catch { return null; }
}

type Doc = PDFKit.PDFDocument;

/** pdfkit's own metrics, so the layout wraps and breaks exactly as the PDF prints. */
function pdfMeasurer(doc: Doc, t: InvoiceTemplate): LayoutMeasurer {
  return {
    textWidth: (b, s) => doc.font(fontFor(t, b.bold, b.italic)).fontSize(b.fontSize).widthOfString(s, { characterSpacing: b.letterSpacing ?? 0 }),
    lineHeight: (b) => doc.font(fontFor(t, b.bold, b.italic)).fontSize(b.fontSize).currentLineHeight(true),
    itemRowHeight: (b, it) => {
      const cols = itemsColumns(b);
      doc.font(fontFor(t)).fontSize(b.fontSize);
      const descH = doc.heightOfString(it.description || ' ', { width: cols[0]!.w - ITEMS_CELL_PAD * 2 });
      return Math.max(itemsRowMinHeight(b), descH + itemsRowPadding(b) * 2);
    },
  };
}

function drawTextSegment(doc: Doc, t: InvoiceTemplate, p: Extract<PlacedBlock, { kind: 'text' }>) {
  const b = p.block;
  const pad = b.padding ?? 0;
  if (b.background) doc.rect(b.x, p.y, b.w, p.h).fill(b.background);
  const cs = b.letterSpacing ?? 0;
  doc.font(fontFor(t, b.bold, b.italic)).fontSize(b.fontSize).fillColor(b.color);
  const inner = Math.max(1, b.w - pad * 2);
  p.lines.forEach((line, i) => {
    if (!line) return;
    const lw = doc.widthOfString(line, { characterSpacing: cs });
    const dx = b.align === 'right' ? inner - lw : b.align === 'center' ? (inner - lw) / 2 : 0;
    doc.text(line, b.x + pad + Math.max(0, dx), p.y + pad + i * p.lineHeight, { lineBreak: false, characterSpacing: cs });
  });
}

async function drawBlock(doc: Doc, t: InvoiceTemplate, b: Exclude<TemplateBlock, TextBlock | ItemsBlock>, y: number, h: number, ctx: InvoiceRenderContext) {
  switch (b.type) {
    case 'rect': {
      if (!b.fill && !(b.stroke && b.strokeWidth)) return;
      doc.save();
      if (b.radius) doc.roundedRect(b.x, y, b.w, h, b.radius); else doc.rect(b.x, y, b.w, h);
      if (b.fill && b.stroke && b.strokeWidth) doc.lineWidth(b.strokeWidth).fillAndStroke(b.fill, b.stroke);
      else if (b.fill) doc.fill(b.fill);
      else doc.lineWidth(b.strokeWidth).stroke(b.stroke!);
      doc.restore();
      return;
    }
    case 'line': {
      doc.save().lineWidth(b.thickness).strokeColor(b.color);
      if (b.w >= b.h) doc.moveTo(b.x, y + b.h / 2).lineTo(b.x + b.w, y + b.h / 2); else doc.moveTo(b.x + b.w / 2, y).lineTo(b.x + b.w / 2, y + b.h);
      doc.stroke().restore();
      return;
    }
    case 'image': {
      if (!b.fileId) return;
      const img = await templateImage(b.fileId);
      if (!img) return;
      try {
        if (b.fit === 'cover') { doc.save().rect(b.x, y, b.w, b.h).clip(); doc.image(img, b.x, y, { cover: [b.w, b.h], align: 'center', valign: 'center' }); doc.restore(); }
        else doc.image(img, b.x, y, { fit: [b.w, b.h], align: 'center', valign: 'center' });
      } catch (e) { logger.warn({ err: e, fileId: b.fileId }, 'Invoice template image could not be drawn'); }
      return;
    }
    case 'totals': return drawTotals(doc, t, b, y, ctx);
  }
}

function drawTotals(doc: Doc, t: InvoiceTemplate, b: TotalsBlock, y: number, ctx: InvoiceRenderContext) {
  const rh = totalsRowHeight(b);
  const labelW = b.w * 0.55;
  for (const r of totalsRows(b, ctx.totals, ctx.currency)) {
    if (r.key === 'total') doc.save().moveTo(b.x, y).lineTo(b.x + b.w, y).lineWidth(0.75).strokeColor(b.accent).stroke().restore();
    if (r.highlight) doc.rect(b.x, y + 1, b.w, rh - 2).fill(b.accent);
    const color = r.highlight ? '#ffffff' : b.color;
    doc.font(fontFor(t, r.strong)).fontSize(b.fontSize).fillColor(color);
    const ty = y + (rh - doc.currentLineHeight(true)) / 2 + 1; // capitals and digits sit high in the line box
    doc.text(r.label, b.x + 6, ty, { width: labelW - 6, align: 'right', lineBreak: false });
    doc.text(r.value, b.x + labelW, ty, { width: b.w - labelW - 6, align: 'right', lineBreak: false });
    y += rh;
  }
}

function drawItemsPart(doc: Doc, t: InvoiceTemplate, p: Extract<PlacedBlock, { kind: 'header' | 'row' | 'empty' }>, ctx: InvoiceRenderContext) {
  const b = p.block;
  const cols = itemsColumns(b);
  const pad = ITEMS_CELL_PAD;
  if (p.kind === 'header') {
    doc.rect(b.x, p.y, b.w, p.h).fill(b.headerBg);
    doc.font(fontFor(t, true)).fontSize(b.fontSize).fillColor(b.headerColor);
    const ty = p.y + (p.h - doc.currentLineHeight(true)) / 2 + 1;
    for (const c of cols) doc.text(c.key === 'amount' ? `${b.labels.amount} (${ctx.currency})` : b.labels[c.key], b.x + c.x + pad, ty, { width: c.w - pad * 2, align: c.align, lineBreak: false });
    return;
  }
  if (p.kind === 'empty') { doc.font(fontFor(t, false, true)).fontSize(b.fontSize).fillColor(b.textColor).text('No items', b.x + pad, p.y + itemsRowPadding(b), { lineBreak: false }); return; }
  const it = ctx.items[p.index]!;
  if (b.stripe && p.index % 2 === 1) doc.rect(b.x, p.y, b.w, p.h).fill(b.stripe);
  doc.fillColor(b.textColor).font(fontFor(t)).fontSize(b.fontSize);
  for (const c of cols) doc.text(it[c.key], b.x + c.x + pad, p.y + itemsRowPadding(b), { width: c.w - pad * 2, align: c.align, height: p.h });
  doc.save().moveTo(b.x, p.y + p.h).lineTo(b.x + b.w, p.y + p.h).lineWidth(0.5).strokeColor(b.borderColor).stroke().restore();
}

/** Where every block lands for one invoice: the same layout the PDF prints. */
export function invoiceLayout(t: InvoiceTemplate, ctx: InvoiceRenderContext) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 0, bottom: 0, left: 0, right: 0 } });
  const l = layoutInvoice(t, ctx, pdfMeasurer(doc, t));
  doc.end();
  return l;
}

export async function renderInvoicePdf(inv: any, opts: { template?: InvoiceTemplate; context?: InvoiceRenderContext } = {}): Promise<Buffer> {
  const t = opts.template ?? (await loadInvoiceTemplate()).template;
  const ctx = opts.context ?? (await buildInvoiceContext(inv));
  const doc = new PDFDocument({ size: 'A4', bufferPages: true, margins: { top: 0, bottom: 0, left: 0, right: 0 }, info: { Title: `Invoice ${ctx.fields['invoice.number'] ?? ''}`, Author: ctx.fields['company.name'] ?? '' } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const layout = layoutInvoice(t, ctx, pdfMeasurer(doc, t));
  for (let i = 1; i < layout.pages; i++) doc.addPage();
  for (const p of layout.placed) {
    doc.switchToPage(p.page);
    if (p.kind === 'text') drawTextSegment(doc, t, p);
    else if (p.kind === 'block') await drawBlock(doc, t, p.block, p.y, p.h, ctx);
    else drawItemsPart(doc, t, p, ctx);
  }
  if (layout.pages > 1) {
    for (let i = 0; i < layout.pages; i++) {
      doc.switchToPage(i);
      doc.font(fontFor(t)).fontSize(7).fillColor('#8a94a6').text(`Page ${i + 1} of ${layout.pages}`, PAGE.width - PAGE.margin - 100, PAGE.height - 22, { width: 100, align: 'right', lineBreak: false });
    }
  }
  doc.flushPages();
  doc.end();
  return done;
}
