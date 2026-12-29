/**
 * Invoice template: a page of positioned blocks, edited on a canvas in
 * System Settings and rendered to PDF by the API. Shared by both sides so the
 * canvas and the PDF agree on fields, defaults and validation.
 *
 * Units are PDF points (1/72 inch). The page is A4: 595.28 × 841.89 pt.
 */
import { z } from 'zod';

export const PAGE = { width: 595.28, height: 841.89, margin: 40 } as const;
export const TEMPLATE_FONTS = ['Helvetica', 'Times', 'Courier'] as const;
export type TemplateFont = (typeof TEMPLATE_FONTS)[number];

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a #rrggbb colour');
const base = {
  id: z.string().min(1).max(40),
  x: z.number().min(-PAGE.width).max(PAGE.width * 2),
  y: z.number().min(-PAGE.height).max(PAGE.height * 2),
  w: z.number().min(4).max(PAGE.width * 2),
  h: z.number().min(1).max(PAGE.height * 2),
  locked: z.boolean().optional(),
  /** Below the items table: stay at this exact spot on the last page instead of moving with the table. */
  pinned: z.boolean().optional(),
  /** Above the items table: stay at this exact spot on the first page instead of moving down when text above it grows. */
  fixed: z.boolean().optional(),
  /** Print this block only when this field has a value (e.g. the "PAYMENT TERMS" heading only when there are terms). */
  showIf: z.string().max(60).optional(),
  name: z.string().max(60).optional(),
};

export const textBlockSchema = z.object({
  ...base, type: z.literal('text'),
  text: z.string().max(4000),
  fontSize: z.number().min(5).max(72),
  bold: z.boolean().optional(), italic: z.boolean().optional(),
  color, align: z.enum(['left', 'center', 'right']),
  background: color.nullable().optional(),
  padding: z.number().min(0).max(40).optional(),
  uppercase: z.boolean().optional(),
  letterSpacing: z.number().min(0).max(10).optional(),
  /** Grow the box to fit its text (default on). Off: the box keeps its designed height. */
  autoHeight: z.boolean().optional(),
});
export const imageBlockSchema = z.object({ ...base, type: z.literal('image'), fileId: z.number().int().positive().nullable(), fit: z.enum(['contain', 'cover']) });
export const rectBlockSchema = z.object({ ...base, type: z.literal('rect'), fill: color.nullable(), stroke: color.nullable(), strokeWidth: z.number().min(0).max(20), radius: z.number().min(0).max(100) });
export const lineBlockSchema = z.object({ ...base, type: z.literal('line'), color, thickness: z.number().min(0.25).max(20) });
export const itemsBlockSchema = z.object({
  ...base, type: z.literal('items'),
  fontSize: z.number().min(6).max(16),
  /** Space above and below the text of each line (default 5). */
  rowPadding: z.number().min(2).max(20).optional(),
  headerBg: color, headerColor: color, textColor: color, borderColor: color,
  stripe: color.nullable(),
  labels: z.object({ description: z.string().max(40), quantity: z.string().max(40), unitPrice: z.string().max(40), amount: z.string().max(40) }),
  showQuantity: z.boolean(), showUnitPrice: z.boolean(),
});
export const totalsBlockSchema = z.object({
  ...base, type: z.literal('totals'),
  fontSize: z.number().min(6).max(18),
  color, accent: color,
  highlightBalance: z.boolean(),
  labels: z.object({ subtotal: z.string().max(40), discount: z.string().max(40), tax: z.string().max(40), total: z.string().max(40), paid: z.string().max(40), balance: z.string().max(40) }),
  showPaid: z.boolean(),
});

export const blockSchema = z.discriminatedUnion('type', [textBlockSchema, imageBlockSchema, rectBlockSchema, lineBlockSchema, itemsBlockSchema, totalsBlockSchema]);
export const invoiceTemplateSchema = z.object({
  version: z.literal(1),
  font: z.enum(TEMPLATE_FONTS),
  accent: color,
  blocks: z.array(blockSchema).max(120),
}).superRefine((t, ctx) => {
  if (t.blocks.filter((b) => b.type === 'items').length !== 1) ctx.addIssue({ code: 'custom', message: 'The template needs exactly one items table.' });
  if (t.blocks.filter((b) => b.type === 'totals').length > 1) ctx.addIssue({ code: 'custom', message: 'Only one totals block is allowed.' });
  if (new Set(t.blocks.map((b) => b.id)).size !== t.blocks.length) ctx.addIssue({ code: 'custom', message: 'Block ids must be unique.' });
});

export type TextBlock = z.infer<typeof textBlockSchema>;
export type ImageBlock = z.infer<typeof imageBlockSchema>;
export type RectBlock = z.infer<typeof rectBlockSchema>;
export type LineBlock = z.infer<typeof lineBlockSchema>;
export type ItemsBlock = z.infer<typeof itemsBlockSchema>;
export type TotalsBlock = z.infer<typeof totalsBlockSchema>;
export type TemplateBlock = z.infer<typeof blockSchema>;
export type InvoiceTemplate = z.infer<typeof invoiceTemplateSchema>;

/** Merge fields available in text blocks, written as {{key}}. */
export const INVOICE_FIELDS: { key: string; label: string; group: string }[] = [
  { key: 'company.name', label: 'Company name', group: 'Company' },
  { key: 'company.tagline', label: 'Tagline', group: 'Company' },
  { key: 'company.address', label: 'Address', group: 'Company' },
  { key: 'company.registrationNo', label: 'Registration no.', group: 'Company' },
  { key: 'company.phone', label: 'Phone', group: 'Company' },
  { key: 'company.email', label: 'Email', group: 'Company' },
  { key: 'company.website', label: 'Website', group: 'Company' },
  { key: 'company.tin', label: 'TIN', group: 'Company' },
  { key: 'company.vat', label: 'VAT number', group: 'Company' },
  { key: 'invoice.title', label: 'Title (INVOICE / VOID)', group: 'Invoice' },
  { key: 'invoice.number', label: 'Invoice number', group: 'Invoice' },
  { key: 'invoice.issueDate', label: 'Issue date', group: 'Invoice' },
  { key: 'invoice.dueDate', label: 'Due date', group: 'Invoice' },
  { key: 'invoice.reference', label: 'Project reference', group: 'Invoice' },
  { key: 'invoice.servicePeriod', label: 'Service period', group: 'Invoice' },
  { key: 'invoice.status', label: 'Status', group: 'Invoice' },
  { key: 'invoice.currency', label: 'Currency', group: 'Invoice' },
  { key: 'invoice.paymentTerms', label: 'Payment terms', group: 'Invoice' },
  { key: 'invoice.notes', label: 'Notes', group: 'Invoice' },
  { key: 'invoice.footer', label: 'Footer text (settings)', group: 'Invoice' },
  { key: 'client.name', label: 'Company name', group: 'Client' },
  { key: 'client.registrationNo', label: 'Registration no.', group: 'Client' },
  { key: 'client.address', label: 'Billing address', group: 'Client' },
  { key: 'client.contactName', label: 'Contact person', group: 'Client' },
  { key: 'client.contactDesignation', label: 'Designation', group: 'Client' },
  { key: 'client.phone', label: 'Primary telephone', group: 'Client' },
  { key: 'client.phone2', label: 'Secondary telephone', group: 'Client' },
  { key: 'client.email', label: 'Email', group: 'Client' },
  { key: 'client.reference', label: 'Client reference no.', group: 'Client' },
  { key: 'client.tin', label: 'Client TIN', group: 'Client' },
  { key: 'client.vat', label: 'Client VAT number', group: 'Client' },
  { key: 'invoice.subtotal', label: 'Subtotal', group: 'Amounts' },
  { key: 'invoice.discount', label: 'Discount', group: 'Amounts' },
  { key: 'invoice.tax', label: 'Tax (VAT)', group: 'Amounts' },
  { key: 'invoice.total', label: 'Total', group: 'Amounts' },
  { key: 'invoice.totalLkr', label: 'Total in LKR (foreign-currency invoices)', group: 'Amounts' },
  { key: 'invoice.paid', label: 'Paid', group: 'Amounts' },
  { key: 'invoice.balance', label: 'Balance due', group: 'Amounts' },
  { key: 'invoice.amountLabel', label: 'Amount heading (AMOUNT DUE / PAID IN FULL)', group: 'Amounts' },
  { key: 'invoice.amountDue', label: 'Amount for that heading', group: 'Amounts' },
  { key: 'bank.beneficiary', label: 'Beneficiary', group: 'Bank' },
  { key: 'bank.name', label: 'Bank', group: 'Bank' },
  { key: 'bank.branch', label: 'Branch', group: 'Bank' },
  { key: 'bank.account', label: 'Account number', group: 'Bank' },
  { key: 'bank.swift', label: 'SWIFT', group: 'Bank' },
];

/** Data a template is rendered with (built by the API from an invoice). */
export interface InvoiceRenderContext {
  fields: Record<string, string>;
  currency: string;
  items: { description: string; quantity: string; unitPrice: string; amount: string }[];
  totals: { subtotal: string; discount: string | null; tax: string | null; total: string; paid: string; balance: string };
}

const FIELD_RE = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;
/**
 * Replaces {{fields}}. Empty values never leave blank labels behind:
 *  - a line whose fields are all empty is dropped ("TIN {{client.tin}}" disappears without a TIN);
 *  - punctuation between two fields is dropped when either side is empty
 *    ("Tel: {{phone}} / {{phone2}}" → "Tel: 011 234 5678");
 *  - a label between two fields belongs to the field after it
 *    ("TIN: {{tin}}  VAT: {{vat}}" → "VAT: 1234" when there is no TIN).
 * Values with several lines (addresses) stay several lines.
 */
export function fillTemplateText(text: string, fields: Record<string, string>): string {
  const val = (k: string) => String(fields[k] ?? '').replace(/\r/g, '').trim();
  return text.split('\n').flatMap((line) => {
    const parts = line.split(FIELD_RE); // [lit0, key1, lit1, key2, …, litN]
    if (parts.length === 1) return [line];
    const keys = parts.filter((_, i) => i % 2 === 1);
    const lits = parts.filter((_, i) => i % 2 === 0);
    const vals = keys.map(val);
    if (vals.every((v) => !v)) return [];
    const isLabel = (s: string) => /[\p{L}\p{N}]/u.test(s);
    const labelled = lits.slice(1, -1).some(isLabel);
    let out = !vals[0] && labelled ? '' : lits[0]!;
    let any = !!vals[0];
    out += vals[0];
    for (let i = 1; i < keys.length; i++) {
      const lit = lits[i]!, v = vals[i]!;
      if (v) out += any ? lit : isLabel(lit) ? lit.trimStart() : '';
      out += v;
      any ||= !!v;
    }
    out += lits[lits.length - 1];
    return [out.trimEnd()];
  }).join('\n');
}

/**
 * Whether a "show only if" condition holds: a field key has a value, or
 * "group.*" means any field of that group has one (e.g. "bank.*": any bank detail).
 */
export function fieldHasValue(fields: Record<string, string>, key: string): boolean {
  if (key.endsWith('.*')) { const prefix = key.slice(0, -1); return Object.entries(fields).some(([k, v]) => k.startsWith(prefix) && !!String(v ?? '').trim()); }
  return !!String(fields[key] ?? '').trim();
}

/** A block is "below the table" (moves with it) if it starts under the table's designed bottom edge. */
export const isBelowTable = (b: TemplateBlock, items: ItemsBlock) => b.type !== 'items' && b.y >= items.y + items.h - 0.5;

/** The built-in design before the corporate one. Saved copies of it move to the new design (see upgradeInvoiceTemplate). */
export const CLASSIC_INVOICE_TEMPLATE: InvoiceTemplate = {
  version: 1,
  font: 'Helvetica',
  accent: '#5369dc',
  blocks: [
    { id: 'band', type: 'rect', name: 'Header band', x: 0, y: 0, w: PAGE.width, h: 8, fill: '#5369dc', stroke: null, strokeWidth: 0, radius: 0, locked: false },
    { id: 'logo', type: 'image', name: 'Company logo', x: 40, y: 36, w: 58, h: 58, fileId: null, fit: 'contain' },
    { id: 'company', type: 'text', name: 'Company name', x: 108, y: 40, w: 225, h: 24, text: '{{company.name}}', fontSize: 18, bold: true, color: '#111d34', align: 'left' },
    { id: 'companyInfo', type: 'text', name: 'Company details', x: 108, y: 66, w: 225, h: 70, text: '{{company.tagline}}\n{{company.address}}\nReg. No. {{company.registrationNo}}\n{{company.phone}}  {{company.email}}\n{{company.website}}\nTIN {{company.tin}}  VAT {{company.vat}}', fontSize: 8.5, color: '#5b6678', align: 'left' },
    { id: 'title', type: 'text', name: 'Title', x: 335, y: 38, w: 220, h: 30, text: '{{invoice.title}}', fontSize: 24, bold: true, color: '#111d34', align: 'right', letterSpacing: 1 },
    { id: 'meta', type: 'text', name: 'Invoice details', x: 335, y: 72, w: 220, h: 56, text: 'No. {{invoice.number}}\nIssued {{invoice.issueDate}}\nDue {{invoice.dueDate}}\nRef {{invoice.reference}}', fontSize: 9, color: '#5b6678', align: 'right' },
    { id: 'billToLabel', type: 'text', name: 'Bill to label', x: 40, y: 158, w: 200, h: 14, text: 'BILL TO', fontSize: 8, bold: true, color: '#5369dc', align: 'left', letterSpacing: 1 },
    { id: 'billTo', type: 'text', name: 'Client', x: 40, y: 174, w: 280, h: 48, text: '{{client.name}}\nReg. No. {{client.registrationNo}}\n{{client.address}}\nAttn: {{client.contactName}}, {{client.contactDesignation}}\nTel: {{client.phone}} / {{client.phone2}}\n{{client.email}}\nClient ref: {{client.reference}}\nTIN: {{client.tin}}  VAT: {{client.vat}}', fontSize: 10, color: '#1c2b42', align: 'left' },
    { id: 'period', type: 'text', name: 'Service period', x: 335, y: 174, w: 220, h: 14, text: 'Service period: {{invoice.servicePeriod}}', fontSize: 9, color: '#5b6678', align: 'right' },
    { id: 'items', type: 'items', name: 'Items table', x: 40, y: 240, w: 515.28, h: 120, fontSize: 9, headerBg: '#eef1f7', headerColor: '#111d34', textColor: '#1c2b42', borderColor: '#e4e9f1', stripe: null, labels: { description: 'Description', quantity: 'Qty', unitPrice: 'Unit price', amount: 'Amount' }, showQuantity: true, showUnitPrice: true },
    { id: 'totals', type: 'totals', name: 'Totals', x: 335, y: 372, w: 220.28, h: 110, fontSize: 9.5, color: '#1c2b42', accent: '#5369dc', highlightBalance: true, labels: { subtotal: 'Subtotal', discount: 'Discount', tax: 'VAT', total: 'Total', paid: 'Paid', balance: 'Balance due' }, showPaid: true },
    { id: 'termsLabel', type: 'text', name: 'Payment terms label', x: 40, y: 500, w: 250, h: 14, text: 'PAYMENT TERMS', fontSize: 8, bold: true, color: '#5369dc', align: 'left', letterSpacing: 1, showIf: 'invoice.paymentTerms' },
    { id: 'terms', type: 'text', name: 'Payment terms', x: 40, y: 516, w: 515, h: 30, text: '{{invoice.paymentTerms}}', fontSize: 9, color: '#1c2b42', align: 'left', showIf: 'invoice.paymentTerms' },
    { id: 'bankLabel', type: 'text', name: 'Bank details label', x: 40, y: 556, w: 250, h: 14, text: 'BANK DETAILS', fontSize: 8, bold: true, color: '#5369dc', align: 'left', letterSpacing: 1, showIf: 'bank.*' },
    { id: 'bank', type: 'text', name: 'Bank details', x: 40, y: 572, w: 300, h: 66, text: 'Beneficiary: {{bank.beneficiary}}\nBank: {{bank.name}}\nBranch: {{bank.branch}}\nAccount: {{bank.account}}\nSWIFT: {{bank.swift}}', fontSize: 9, color: '#1c2b42', align: 'left' },
    { id: 'footerLine', type: 'line', name: 'Footer line', x: 40, y: 790, w: 515.28, h: 1, color: '#e4e9f1', thickness: 0.75, pinned: true },
    { id: 'footer', type: 'text', name: 'Footer', x: 40, y: 798, w: 515.28, h: 14, text: '{{invoice.footer}}', fontSize: 8, color: '#5b6678', align: 'center', pinned: true },
  ],
};

const NAVY = '#12234a', BLUE = '#1d4ed8', INK = '#1c2b42', MUTED = '#5b6678', PANEL = '#f3f6fc';
const metaPair = (id: string, name: string, x: number, label: string, field: string): TemplateBlock[] => [
  { id: `${id}Label`, type: 'text', name: `${name} label`, x, y: 222, w: 122, h: 11, text: label, fontSize: 7, bold: true, color: MUTED, align: 'left', letterSpacing: 0.8, showIf: field },
  { id, type: 'text', name, x, y: 235, w: 122, h: 13, text: `{{${field}}}`, fontSize: 9.5, bold: true, color: INK, align: 'left' },
];

/** The built-in corporate design: letterhead, title bar with the amount due, client, items, payment panel beside the totals. */
export const DEFAULT_INVOICE_TEMPLATE: InvoiceTemplate = {
  version: 1,
  font: 'Helvetica',
  accent: BLUE,
  blocks: [
    { id: 'band', type: 'rect', name: 'Header band', x: 0, y: 0, w: PAGE.width, h: 10, fill: NAVY, stroke: null, strokeWidth: 0, radius: 0 },
    { id: 'bandAccent', type: 'rect', name: 'Header band accent', x: 0, y: 0, w: 150, h: 10, fill: BLUE, stroke: null, strokeWidth: 0, radius: 0 },
    // On the right, so an invoice without a logo has no gap in its letterhead.
    { id: 'logo', type: 'image', name: 'Company logo', x: 487.28, y: 32, w: 68, h: 68, fileId: null, fit: 'contain' },
    { id: 'company', type: 'text', name: 'Company name', x: 40, y: 34, w: 420, h: 24, text: '{{company.name}}', fontSize: 20, bold: true, color: NAVY, align: 'left' },
    { id: 'tagline', type: 'text', name: 'Tagline', x: 40, y: 59, w: 420, h: 12, text: '{{company.tagline}}', fontSize: 9, color: BLUE, align: 'left' },
    { id: 'companyInfo', type: 'text', name: 'Company details', x: 40, y: 76, w: 420, h: 46, text: '{{company.address}}\n{{company.phone}}  |  {{company.email}}  |  {{company.website}}\nReg. No. {{company.registrationNo}}    TIN {{company.tin}}    VAT {{company.vat}}', fontSize: 8.5, color: MUTED, align: 'left' },
    { id: 'titleBar', type: 'rect', name: 'Title bar', x: 40, y: 138, w: 515.28, h: 66, fill: NAVY, stroke: null, strokeWidth: 0, radius: 6 },
    { id: 'title', type: 'text', name: 'Title', x: 58, y: 153, w: 270, h: 24, text: '{{invoice.title}}', fontSize: 20, bold: true, color: '#ffffff', align: 'left', letterSpacing: 1 },
    { id: 'number', type: 'text', name: 'Invoice number', x: 58, y: 180, w: 270, h: 14, text: 'No. {{invoice.number}}', fontSize: 10, color: '#c7d3ee', align: 'left' },
    { id: 'amountLabel', type: 'text', name: 'Amount due label', x: 337, y: 154, w: 200, h: 11, text: '{{invoice.amountLabel}}', fontSize: 8, bold: true, color: '#c7d3ee', align: 'right', letterSpacing: 0.8 },
    { id: 'amountDue', type: 'text', name: 'Amount due', x: 337, y: 169, w: 200, h: 24, text: '{{invoice.currency}} {{invoice.amountDue}}', fontSize: 19, bold: true, color: '#ffffff', align: 'right', showIf: 'invoice.amountDue' },
    ...metaPair('issued', 'Issue date', 40, 'ISSUE DATE', 'invoice.issueDate'),
    ...metaPair('due', 'Due date', 171, 'DUE DATE', 'invoice.dueDate'),
    ...metaPair('period', 'Service period', 302, 'SERVICE PERIOD', 'invoice.servicePeriod'),
    ...metaPair('ref', 'Project reference', 433, 'REFERENCE', 'invoice.reference'),
    { id: 'metaLine', type: 'line', name: 'Divider', x: 40, y: 257, w: 515.28, h: 1, color: '#dbe3f1', thickness: 0.75 },
    { id: 'billToLabel', type: 'text', name: 'Bill to label', x: 40, y: 270, w: 200, h: 12, text: 'BILLED TO', fontSize: 8, bold: true, color: BLUE, align: 'left', letterSpacing: 1 },
    { id: 'clientName', type: 'text', name: 'Client name', x: 40, y: 284, w: 515.28, h: 16, text: '{{client.name}}', fontSize: 13, bold: true, color: NAVY, align: 'left' },
    { id: 'billTo', type: 'text', name: 'Client address', x: 40, y: 303, w: 250, h: 36, text: '{{client.address}}\nAttn: {{client.contactName}}, {{client.contactDesignation}}\nReg. No. {{client.registrationNo}}', fontSize: 9, color: INK, align: 'left' },
    { id: 'clientContact', type: 'text', name: 'Client contact', x: 302, y: 303, w: 253.28, h: 36, text: 'Tel: {{client.phone}} / {{client.phone2}}\n{{client.email}}\nClient ref: {{client.reference}}\nTIN: {{client.tin}}  VAT: {{client.vat}}', fontSize: 9, color: INK, align: 'left' },
    { id: 'items', type: 'items', name: 'Items table', x: 40, y: 356, w: 515.28, h: 110, fontSize: 9.5, rowPadding: 8, headerBg: NAVY, headerColor: '#ffffff', textColor: INK, borderColor: '#dbe3f1', stripe: '#f7f9fd', labels: { description: 'Description', quantity: 'Qty', unitPrice: 'Unit price', amount: 'Amount' }, showQuantity: true, showUnitPrice: true },
    { id: 'totals', type: 'totals', name: 'Totals', x: 325, y: 482, w: 230.28, h: 100, fontSize: 10.5, color: INK, accent: BLUE, highlightBalance: true, labels: { subtotal: 'Subtotal', discount: 'Discount', tax: 'VAT', total: 'Total', paid: 'Paid', balance: 'Balance due' }, showPaid: true },
    { id: 'bankLabel', type: 'text', name: 'Bank details label', x: 40, y: 482, w: 260, h: 14, text: 'HOW TO PAY', fontSize: 8, bold: true, color: BLUE, align: 'left', letterSpacing: 1, showIf: 'bank.*' },
    { id: 'bank', type: 'text', name: 'Bank details', x: 40, y: 498, w: 260, h: 84, text: 'Account name: {{bank.beneficiary}}\nAccount no: {{bank.account}}\nBank: {{bank.name}}\nBranch: {{bank.branch}}\nSWIFT: {{bank.swift}}\nPayment reference: {{invoice.number}}', fontSize: 9, color: INK, align: 'left', background: PANEL, padding: 10, showIf: 'bank.*' },
    { id: 'termsLabel', type: 'text', name: 'Payment terms label', x: 40, y: 600, w: 250, h: 14, text: 'PAYMENT TERMS', fontSize: 8, bold: true, color: BLUE, align: 'left', letterSpacing: 1, showIf: 'invoice.paymentTerms' },
    { id: 'terms', type: 'text', name: 'Payment terms', x: 40, y: 615, w: 515.28, h: 24, text: '{{invoice.paymentTerms}}', fontSize: 9, color: INK, align: 'left', showIf: 'invoice.paymentTerms' },
    { id: 'footerLine', type: 'line', name: 'Footer line', x: 40, y: 778, w: 515.28, h: 1, color: '#dbe3f1', thickness: 0.75, pinned: true },
    { id: 'footer', type: 'text', name: 'Footer', x: 40, y: 787, w: 515.28, h: 13, text: '{{invoice.footer}}', fontSize: 10, bold: true, color: NAVY, align: 'center', pinned: true },
    { id: 'footerContact', type: 'text', name: 'Footer contact', x: 40, y: 803, w: 515.28, h: 11, text: 'Questions about this invoice? {{company.phone}}  |  {{company.email}}', fontSize: 8, color: MUTED, align: 'center', pinned: true },
    { id: 'footerBand', type: 'rect', name: 'Footer band', x: 0, y: 833.89, w: PAGE.width, h: 8, fill: NAVY, stroke: null, strokeWidth: 0, radius: 0, pinned: true },
  ],
};

/** Sample data for the editor when no invoice exists yet. */
export const SAMPLE_INVOICE_CONTEXT: InvoiceRenderContext = {
  currency: 'LKR',
  fields: {
    'company.name': 'Your Company (Pvt) Ltd', 'company.tagline': 'Software · Marketing · Design', 'company.address': '123 Main Street, Colombo 03', 'company.phone': '+94 11 234 5678',
    'company.email': 'accounts@example.com', 'company.website': 'www.example.com', 'company.tin': '123456789', 'company.vat': '',
    'invoice.title': 'INVOICE', 'invoice.number': 'INV-2026-0001', 'invoice.issueDate': '07 Dec 2026', 'invoice.dueDate': '21 Dec 2026', 'invoice.reference': 'PRJ-0042',
    'invoice.servicePeriod': 'December 2026', 'invoice.status': 'Issued', 'invoice.currency': 'LKR', 'invoice.paymentTerms': 'Payment due within 14 days of the invoice date.', 'invoice.notes': '',
    'invoice.footer': 'Thank you for your business.', 'client.name': 'Sample Client (Pvt) Ltd', 'client.registrationNo': 'PV 00123456', 'client.address': '45 Lake Road\nKandy', 'client.contactName': 'Nimal Perera', 'client.contactDesignation': 'Finance Manager',
    'client.phone': '+94 81 222 3344', 'client.phone2': '', 'client.reference': 'DP-CL-2026-1001', 'client.tin': '', 'client.vat': '', 'client.email': 'finance@client.example',
    'invoice.subtotal': '150,000.00', 'invoice.discount': '', 'invoice.tax': '', 'invoice.total': '150,000.00', 'invoice.paid': '50,000.00', 'invoice.balance': '100,000.00',
    'invoice.amountLabel': 'AMOUNT DUE', 'invoice.amountDue': '100,000.00',
    'bank.beneficiary': 'Your Company (Pvt) Ltd', 'bank.name': 'Commercial Bank', 'bank.branch': 'Colombo', 'bank.account': '1000 2345 6789', 'bank.swift': 'CCEYLKLX',
  },
  items: [
    { description: 'Social media management (monthly)', quantity: '1', unitPrice: '75,000.00', amount: '75,000.00' },
    { description: 'Website maintenance', quantity: '1', unitPrice: '45,000.00', amount: '45,000.00' },
    { description: 'Ad creatives (set of 6)', quantity: '6', unitPrice: '5,000.00', amount: '30,000.00' },
  ],
  totals: { subtotal: '150,000.00', discount: null, tax: null, total: '150,000.00', paid: '50,000.00', balance: '100,000.00' },
};

/** Column layout of the items table, shared by canvas and PDF. Returns [x offset, width, align] per visible column. */
export function itemsColumns(b: ItemsBlock): { key: 'description' | 'quantity' | 'unitPrice' | 'amount'; x: number; w: number; align: 'left' | 'right' }[] {
  const qtyW = b.showQuantity ? Math.max(36, b.w * 0.1) : 0;
  const unitW = b.showUnitPrice ? Math.max(64, b.w * 0.18) : 0;
  const amtW = Math.max(76, b.w * 0.22);
  const descW = b.w - qtyW - unitW - amtW;
  const cols: { key: 'description' | 'quantity' | 'unitPrice' | 'amount'; x: number; w: number; align: 'left' | 'right' }[] = [{ key: 'description', x: 0, w: descW, align: 'left' }];
  let x = descW;
  if (b.showQuantity) { cols.push({ key: 'quantity', x, w: qtyW, align: 'right' }); x += qtyW; }
  if (b.showUnitPrice) { cols.push({ key: 'unitPrice', x, w: unitW, align: 'right' }); x += unitW; }
  cols.push({ key: 'amount', x, w: amtW, align: 'right' });
  return cols;
}
export const ITEMS_CELL_PAD = 6;
export const itemsHeaderHeight = (b: ItemsBlock) => b.fontSize + 12;
export const itemsRowPadding = (b: ItemsBlock) => b.rowPadding ?? 5;
export const itemsRowMinHeight = (b: ItemsBlock) => b.fontSize + itemsRowPadding(b) * 2;
export const totalsRowHeight = (b: TotalsBlock) => b.fontSize * 1.9;
/** Visible totals rows (discount/tax only when non-zero), shared by canvas and PDF. */
export function totalsRows(b: TotalsBlock, t: InvoiceRenderContext['totals'], currency: string) {
  const rows: { key: string; label: string; value: string; strong?: boolean; highlight?: boolean }[] = [{ key: 'subtotal', label: b.labels.subtotal, value: t.subtotal }];
  if (t.discount) rows.push({ key: 'discount', label: b.labels.discount, value: `-${t.discount}` });
  if (t.tax) rows.push({ key: 'tax', label: b.labels.tax, value: t.tax });
  rows.push({ key: 'total', label: `${b.labels.total} (${currency})`, value: t.total, strong: true });
  if (b.showPaid) rows.push({ key: 'paid', label: b.labels.paid, value: t.paid });
  rows.push({ key: 'balance', label: b.labels.balance, value: t.balance, strong: true, highlight: b.highlightBalance });
  return rows;
}
/** Approximate line height used by pdfkit for the standard fonts (ascender − descender + gap). */
export const LINE_HEIGHT = 1.16;

/* ------------------------------------------------------------------ flowing layout
 *
 * One layout engine for the PDF (and anything that wants to show the PDF's
 * exact page breaks). The template is a design; the layout is where each block
 * really lands for one invoice:
 *
 *  - Text boxes grow to fit their text (unless "grow to fit" is off).
 *  - When a block grows, every flowing block that starts below it moves down by
 *    the same amount, so the designed spacing between sections is kept and
 *    nothing overlaps (payment terms never run into bank details).
 *  - The items table grows with its lines; blocks below it move with it, up or down.
 *  - Content that does not fit on the page continues on the next page: the
 *    items table repeats its header; long text is split between lines; other
 *    blocks move to the next page whole.
 *  - "Fixed" blocks above the table stay exactly where they were placed on the
 *    first page; "pinned" blocks below the table stay exactly where they were
 *    placed on the last page, and flowing content never runs into them.
 */

/** Font metrics the layout needs; the PDF renderer supplies pdfkit's own. */
export interface LayoutMeasurer {
  /** Width of one line of a text block's text (font, size and letter spacing included). */
  textWidth(b: TextBlock, s: string): number;
  /** Line advance of a text block (pdfkit: currentLineHeight(true)). */
  lineHeight(b: TextBlock): number;
  /** Height of one items-table row. */
  itemRowHeight(b: ItemsBlock, item: InvoiceRenderContext['items'][number]): number;
}

export type PlacedBlock =
  | { kind: 'text'; block: TextBlock; page: number; y: number; h: number; lines: string[]; lineHeight: number }
  | { kind: 'block'; block: Exclude<TemplateBlock, TextBlock | ItemsBlock>; page: number; y: number; h: number }
  | { kind: 'header'; block: ItemsBlock; page: number; y: number; h: number }
  | { kind: 'row'; block: ItemsBlock; page: number; y: number; h: number; index: number }
  | { kind: 'empty'; block: ItemsBlock; page: number; y: number; h: number };

export interface InvoiceLayout {
  pages: number;
  /** In template (layer) order; a block split across pages appears once per page. */
  placed: PlacedBlock[];
}

/** Text a text block prints for an invoice (fields filled, uppercase applied). */
export function blockText(b: TextBlock, fields: Record<string, string>): string {
  const text = fillTemplateText(b.text, fields);
  return b.uppercase ? text.toUpperCase() : text;
}

/**
 * Greedy word wrap. Paragraph breaks are kept; words longer than the width are
 * broken between characters; trailing blank lines are dropped.
 */
export function wrapText(text: string, maxWidth: number, width: (s: string) => number): string[] {
  const out: string[] = [];
  const breakWord = (word: string): string[] => {
    const parts: string[] = [];
    let cur = '';
    for (const ch of word) {
      if (cur && width(cur + ch) > maxWidth) { parts.push(cur); cur = ch; } else cur += ch;
    }
    if (cur) parts.push(cur);
    return parts;
  };
  for (const para of text.replace(/\r/g, '').split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    const tokens = para.split(/(?<=\s)(?=\S)/);
    let line = '';
    for (const tok of tokens) {
      const cand = line + tok;
      if (width(cand.trimEnd()) <= maxWidth) { line = cand; continue; }
      if (line.trim()) out.push(line.trimEnd());
      if (width(tok.trimEnd()) <= maxWidth) { line = tok; continue; }
      const pieces = breakWord(tok.trimEnd());
      out.push(...pieces.slice(0, -1));
      line = (pieces[pieces.length - 1] ?? '') + (/\s$/.test(tok) ? ' ' : '');
    }
    out.push(line.trimEnd());
  }
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out;
}

const EPS = 0.01;

export function layoutInvoice(t: InvoiceTemplate, ctx: InvoiceRenderContext, m: LayoutMeasurer): InvoiceLayout {
  const items = t.blocks.find((b): b is ItemsBlock => b.type === 'items')!;
  const below = (b: TemplateBlock) => isBelowTable(b, items);
  const pinned = t.blocks.filter((b) => below(b) && b.pinned);
  const isFixed = (b: TemplateBlock) => b.type !== 'items' && (below(b) ? !!b.pinned : !!b.fixed);
  /** Flowing content stops here on every page (above the pinned footer). */
  const bottomLimit = pinned.length ? Math.min(...pinned.map((b) => b.y)) - 8 : PAGE.height - PAGE.margin;
  const pageTop = PAGE.margin;

  const segs = new Map<string, PlacedBlock[]>();
  const add = (p: PlacedBlock) => { const l = segs.get(p.block.id) ?? []; l.push(p); segs.set(p.block.id, l); };
  const ends = new Map<string, { page: number; y: number }>();
  let lastPage = 0;

  const textInfo = (b: TextBlock) => {
    const pad = b.padding ?? 0;
    const lines = wrapText(blockText(b, ctx.fields), Math.max(1, b.w - pad * 2), (s) => m.textWidth(b, s));
    const lh = m.lineHeight(b);
    const content = lines.length ? pad * 2 + lines.length * lh : 0;
    return { pad, lines, lh, h: b.autoHeight === false ? b.h : Math.max(b.h, content) };
  };
  const fixedHeight = (b: Exclude<TemplateBlock, TextBlock | ItemsBlock>) =>
    b.type === 'totals' ? totalsRows(b, ctx.totals, ctx.currency).length * totalsRowHeight(b) : b.h;

  // Where a block may run to: designed spots past the limit are kept as long as the block has not moved.
  const limitFor = (b: TemplateBlock, page: number, y: number) => (page === 0 && y <= b.y + EPS ? Math.max(bottomLimit, b.y + b.h) : bottomLimit);
  const atPageTop = (page: number, y: number) => page > 0 && y <= pageTop + EPS;
  const later = (a: { page: number; y: number }, b: { page: number; y: number }) => a.page > b.page || (a.page === b.page && a.y > b.y + EPS);

  const hidden = (b: TemplateBlock) => !!b.showIf && !fieldHasValue(ctx.fields, b.showIf);
  /** a is above c and pushes it: same side of the items table, or a is the table and c is below it. */
  const pushes = (a: TemplateBlock, c: TemplateBlock) => (a === items ? below(c) : c !== items && below(a) === below(c) && a.y + a.h <= c.y + 0.5) || (c === items && !below(a) && a.y + a.h <= items.y + 0.5);
  const flowing = t.blocks.filter((b) => !isFixed(b)).sort((a, b) => a.y - b.y || a.x - b.x);
  const done: TemplateBlock[] = [];
  for (const b of flowing) {
    // Start: the designed spot, moved by the blocks directly above it (keeping the designed gap).
    // A block above another block above b is reached through that one, so totals, not the table, decide where the payment terms start.
    const zone = below(b);
    const preds = done.filter((a) => pushes(a, b));
    const direct = preds.filter((a) => !preds.some((c) => c !== a && pushes(a, c)));
    let pos: { page: number; y: number } | null = null;
    for (const a of direct) {
      const e = ends.get(a.id)!;
      const cand = { page: e.page, y: e.y + Math.max(0, b.y - (a.y + a.h)) };
      if (!pos || later(cand, pos)) pos = cand;
    }
    pos ??= { page: 0, y: b.y };
    // Above the table nothing moves up.
    if (!zone && pos.page === 0 && pos.y < b.y) pos = { page: 0, y: b.y };
    if (hidden(b)) { ends.set(b.id, pos); done.push(b); continue; } // takes no room

    if (b.type === 'items') {
      const headerH = itemsHeaderHeight(b);
      const rowHs = ctx.items.map((it) => m.itemRowHeight(b, it));
      const firstH = headerH + (rowHs[0] ?? itemsRowMinHeight(b));
      if (pos.y + firstH > limitFor(b, pos.page, pos.y) && !atPageTop(pos.page, pos.y)) pos = { page: pos.page + 1, y: pageTop };
      add({ kind: 'header', block: b, page: pos.page, y: pos.y, h: headerH });
      let y = pos.y + headerH, page = pos.page;
      rowHs.forEach((rh, index) => {
        if (y + rh > bottomLimit + EPS && !(page > 0 && y <= pageTop + headerH + EPS)) {
          page += 1;
          add({ kind: 'header', block: b, page, y: pageTop, h: headerH });
          y = pageTop + headerH;
        }
        add({ kind: 'row', block: b, page, y, h: rh, index });
        y += rh;
      });
      if (!rowHs.length) { add({ kind: 'empty', block: b, page, y, h: itemsRowMinHeight(b) }); y += itemsRowMinHeight(b); }
      ends.set(b.id, { page, y });
      lastPage = Math.max(lastPage, page);
    } else if (b.type === 'text') {
      const ti = textInfo(b);
      let { page, y } = pos;
      if (b.autoHeight === false || y + ti.h <= limitFor(b, page, y) + EPS || !ti.lines.length) {
        if (y + ti.h > limitFor(b, page, y) + EPS && !atPageTop(page, y)) { page += 1; y = pageTop; }
        add({ kind: 'text', block: b, page, y, h: ti.h, lines: ti.lines, lineHeight: ti.lh });
        y += ti.h;
      } else {
        // Split between lines; keep at least two lines together on a page.
        let rest = ti.lines, first = true;
        for (;;) {
          const lim = limitFor(b, page, y);
          const fit = Math.floor((lim - y - ti.pad * 2 + EPS) / ti.lh);
          if (fit >= rest.length) {
            const h = first ? Math.max(b.h, ti.pad * 2 + rest.length * ti.lh) : ti.pad * 2 + rest.length * ti.lh;
            add({ kind: 'text', block: b, page, y, h, lines: rest, lineHeight: ti.lh });
            y += h;
            break;
          }
          const take = fit >= Math.min(2, rest.length) ? fit : atPageTop(page, y) ? Math.max(1, fit) : 0;
          if (take > 0) {
            const h = ti.pad * 2 + take * ti.lh;
            add({ kind: 'text', block: b, page, y, h, lines: rest.slice(0, take), lineHeight: ti.lh });
            rest = rest.slice(take);
            first = false;
          }
          page += 1; y = pageTop;
        }
      }
      ends.set(b.id, { page, y });
      lastPage = Math.max(lastPage, page);
    } else {
      const h = fixedHeight(b);
      let { page, y } = pos;
      if (y + h > limitFor(b, page, y) + EPS && !atPageTop(page, y)) { page += 1; y = pageTop; }
      add({ kind: 'block', block: b, page, y, h });
      ends.set(b.id, { page, y: y + h });
      lastPage = Math.max(lastPage, page);
    }
    done.push(b);
  }

  for (const b of t.blocks) {
    if (!isFixed(b) || b.type === 'items' || hidden(b)) continue;
    const page = below(b) ? lastPage : 0;
    if (b.type === 'text') { const ti = textInfo(b); add({ kind: 'text', block: b, page, y: b.y, h: ti.h, lines: ti.lines, lineHeight: ti.lh }); }
    else add({ kind: 'block', block: b, page, y: b.y, h: fixedHeight(b) });
  }

  return { pages: lastPage + 1, placed: t.blocks.flatMap((b) => segs.get(b.id) ?? []) };
}

/** Rough metrics (no font files) for tests and quick estimates. */
export const APPROX_MEASURER: LayoutMeasurer = {
  textWidth: (b, s) => s.length * b.fontSize * 0.5 + (b.letterSpacing ?? 0) * Math.max(0, s.length - 1),
  lineHeight: (b) => b.fontSize * LINE_HEIGHT,
  itemRowHeight: (b) => itemsRowMinHeight(b),
};

/** Texts of the earlier built-in template, upgraded in saved templates as long as the admin has not changed them. */
const LEGACY_TEXT_UPGRADES: Record<string, string> = {
  '{{client.name}}\n{{client.address}}\nTIN {{client.tin}}': (CLASSIC_INVOICE_TEMPLATE.blocks.find((b) => b.id === 'billTo') as TextBlock).text,
  '{{company.tagline}}\n{{company.address}}\n{{company.phone}}  {{company.email}}\n{{company.website}}\nTIN {{company.tin}}\nVAT {{company.vat}}': (CLASSIC_INVOICE_TEMPLATE.blocks.find((b) => b.id === 'companyInfo') as TextBlock).text,
};
const LEGACY_SHOW_IF: Record<string, string> = { 'PAYMENT TERMS': 'invoice.paymentTerms', '{{invoice.paymentTerms}}': 'invoice.paymentTerms', 'BANK DETAILS': 'bank.*', '{{invoice.notes}}': 'invoice.notes' };

/** The built-in design with the given logo in its logo box. */
export function defaultTemplateWithLogo(fileId: number | null): InvoiceTemplate {
  return { ...DEFAULT_INVOICE_TEMPLATE, blocks: DEFAULT_INVOICE_TEMPLATE.blocks.map((b) => (b.id === 'logo' && b.type === 'image' ? { ...b, fileId } : b)) };
}
/** The uploaded logo of a template, if any. */
export function templateLogo(t: InvoiceTemplate): number | null {
  const b = t.blocks.find((x) => x.id === 'logo');
  return b?.type === 'image' ? b.fileId : null;
}
/** Comparable form of a design: key order, unset options and the uploaded logo do not count. */
const fingerprint = (t: InvoiceTemplate) => JSON.stringify({ ...t, blocks: t.blocks.map((b) => (b.id === 'logo' && b.type === 'image' ? { ...b, fileId: null } : b)) },
  (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined && x !== false).sort(([a], [b]) => (a < b ? -1 : 1))) : v));

/**
 * Brings a saved template up to date without touching anything the admin changed.
 * A saved copy of the earlier built-in design (at most a logo added) becomes the current built-in design.
 */
export function upgradeInvoiceTemplate(saved: InvoiceTemplate): InvoiceTemplate {
  const t = upgradeTexts(saved);
  return fingerprint(t) === fingerprint(CLASSIC_INVOICE_TEMPLATE) ? defaultTemplateWithLogo(templateLogo(t)) : t;
}
function upgradeTexts(t: InvoiceTemplate): InvoiceTemplate {
  return {
    ...t,
    blocks: t.blocks.map((b) => {
      if (b.type !== 'text') return b;
      const text = LEGACY_TEXT_UPGRADES[b.text] ?? b.text;
      // The bank heading once depended on the account number alone and vanished when only other bank lines were set.
      const showIf = b.showIf === 'bank.account' && b.text.trim().toUpperCase() === 'BANK DETAILS' ? 'bank.*' : b.showIf ?? LEGACY_SHOW_IF[b.text.trim()];
      return text === b.text && showIf === b.showIf ? b : { ...b, text, ...(showIf ? { showIf } : {}) };
    }),
  };
}
