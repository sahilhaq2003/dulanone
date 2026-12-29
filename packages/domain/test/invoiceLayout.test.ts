import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CLASSIC_INVOICE_TEMPLATE, DEFAULT_INVOICE_TEMPLATE, SAMPLE_INVOICE_CONTEXT, APPROX_MEASURER, layoutInvoice, wrapText, invoiceTemplateSchema, PAGE, fillTemplateText, invoiceAllocationPosting, upgradeInvoiceTemplate,
  type InvoiceRenderContext, type PlacedBlock,
} from '../src/index.js';

const ctxWith = (patch: Record<string, string>, items = SAMPLE_INVOICE_CONTEXT.items): InvoiceRenderContext =>
  ({ ...SAMPLE_INVOICE_CONTEXT, items, fields: { ...SAMPLE_INVOICE_CONTEXT.fields, ...patch } });
const segs = (l: { placed: PlacedBlock[] }, id: string) => l.placed.filter((p) => p.block.id === id);
const first = (l: { placed: PlacedBlock[] }, id: string) => segs(l, id)[0]!;
/** Two placed rectangles on the same page must not overlap vertically when their columns overlap. */
function assertNoOverlap(l: { placed: PlacedBlock[] }) {
  const boxes = l.placed.filter((p) => !p.block.pinned && !(p.kind === 'block' && p.block.type === 'rect'));
  for (const a of boxes) for (const b of boxes) {
    if (a === b || a.page !== b.page || a.block.id === b.block.id) continue;
    const hOverlap = a.block.x < b.block.x + b.block.w && b.block.x < a.block.x + a.block.w;
    const vOverlap = a.y < b.y + b.h - 0.01 && b.y < a.y + a.h - 0.01;
    if (hOverlap && vOverlap && a.block.type !== 'items' && b.block.type !== 'items') assert.fail(`${a.block.id} overlaps ${b.block.id} on page ${a.page + 1}`);
  }
}

test('fillTemplateText: empty optional fields leave no blank labels or separators', () => {
  const f = { a: 'Nimal', b: '', p1: '011', p2: '077', tin: '', vat: '123', addr: 'Line 1\nLine 2', none: '', u: 'undefined' };
  assert.equal(fillTemplateText('Attn: {{a}}, {{b}}', f), 'Attn: Nimal');
  assert.equal(fillTemplateText('Attn: {{b}}, {{a}}', f), 'Attn: Nimal');
  assert.equal(fillTemplateText('Tel: {{p1}} / {{p2}}', f), 'Tel: 011 / 077');
  assert.equal(fillTemplateText('Tel: {{none}} / {{p2}}', f), 'Tel: 077');
  assert.equal(fillTemplateText('TIN: {{tin}}  VAT: {{vat}}', f), 'VAT: 123');
  assert.equal(fillTemplateText('TIN: {{vat}}  VAT: {{tin}}', f), 'TIN: 123');
  assert.equal(fillTemplateText('X\nTIN {{tin}}\nY', f), 'X\nY');
  assert.equal(fillTemplateText('{{addr}}', f), 'Line 1\nLine 2');
  assert.equal(fillTemplateText('Reg {{missing}}', f), '');
});

test('wrapText: paragraphs, wrapping and long words', () => {
  const w = (s: string) => s.length;
  assert.deepEqual(wrapText('aaa bbb ccc', 7, w), ['aaa bbb', 'ccc']);
  assert.deepEqual(wrapText('one\n\ntwo\n', 10, w), ['one', '', 'two']);
  assert.deepEqual(wrapText('abcdefghij', 4, w), ['abcd', 'efgh', 'ij']);
});

test('layout: short payment terms keep the designed positions', () => {
  const l = layoutInvoice(CLASSIC_INVOICE_TEMPLATE, SAMPLE_INVOICE_CONTEXT, APPROX_MEASURER);
  assert.equal(l.pages, 1);
  assertNoOverlap(l);
});

test('layout: long payment terms push bank details down instead of overlapping', () => {
  const terms = Array.from({ length: 6 }, (_, i) => `Paragraph ${i + 1}: payment is due within 14 days of the invoice date; late payments attract interest at 2% per month.`).join('\n');
  const l = layoutInvoice(CLASSIC_INVOICE_TEMPLATE, ctxWith({ 'invoice.paymentTerms': terms }), APPROX_MEASURER);
  const t = first(l, 'terms'), bank = first(l, 'bankLabel');
  assert.ok(t.h > 30, 'terms box grew');
  assert.ok(bank.page > t.page || bank.y >= t.y + t.h, 'bank details start below the terms');
  assertNoOverlap(l);
});

test('layout: many lines and very long terms flow onto more pages, footer stays pinned', () => {
  const items = Array.from({ length: 60 }, (_, i) => ({ description: `Line ${i + 1}`, quantity: '1', unitPrice: '1,000.00', amount: '1,000.00' }));
  const terms = 'Long terms. '.repeat(600);
  const l = layoutInvoice(CLASSIC_INVOICE_TEMPLATE, ctxWith({ 'invoice.paymentTerms': terms }, items), APPROX_MEASURER);
  assert.ok(l.pages >= 3);
  assert.equal(segs(l, 'items').filter((p) => p.kind === 'header').length >= 2, true, 'header repeated');
  assert.ok(segs(l, 'terms').length >= 2, 'terms split across pages');
  const footer = first(l, 'footer');
  assert.equal(footer.page, l.pages - 1);
  const limit = footer.y - 8;
  for (const p of l.placed) if (!p.block.pinned) assert.ok(p.y + p.h <= Math.max(limit, p.block.y + p.block.h) + 0.5, `${p.block.id} runs into the footer`);
  for (const p of l.placed) if (p.page > 0 && !p.block.pinned) assert.ok(p.y >= PAGE.margin - 0.01, 'continuation pages keep the top margin');
  assertNoOverlap(l);
});

test('layout: a multi-line client address pushes the items table down', () => {
  const addr = '12th Floor, Example Towers\n45 Galle Road\nColombo 03\nWestern Province\nSri Lanka';
  const l = layoutInvoice(CLASSIC_INVOICE_TEMPLATE, ctxWith({ 'client.address': addr, 'client.name': 'Michmerli Pharma Ceylon Holdings Private Limited' }), APPROX_MEASURER);
  const bill = first(l, 'billTo'), header = first(l, 'items');
  assert.ok(header.y >= bill.y + bill.h, 'table starts below the client block');
  assertNoOverlap(l);
});

test('posting: each line credits its own account; ad funds go to a liability', () => {
  const lines = invoiceAllocationPosting({ allocations: [{ account: '4020', amount: 5000 }, { account: '2160', amount: 20000 }, { account: '4020', amount: 1000 }], tax: 900, clientId: 1 });
  assert.deepEqual(lines.map((l) => [l.account, l.debit, l.credit]), [['1100', 26900, 0], ['4020', 0, 6000], ['2160', 0, 20000], ['2200', 0, 900]]);
});

test('layout: fixed blocks stay put; old templates still validate', () => {
  const t = invoiceTemplateSchema.parse({ ...CLASSIC_INVOICE_TEMPLATE, blocks: CLASSIC_INVOICE_TEMPLATE.blocks.map((b) => (b.id === 'period' ? { ...b, fixed: true } : b)) });
  const l = layoutInvoice(t, ctxWith({ 'invoice.number': 'X', 'client.address': 'a\nb\nc\nd\ne\nf' }), APPROX_MEASURER);
  assert.equal(first(l, 'period').y, 174);
});

test('layout: headings of empty sections are hidden and take no room; sections follow the totals closely', () => {
  const withTerms = layoutInvoice(CLASSIC_INVOICE_TEMPLATE, SAMPLE_INVOICE_CONTEXT, APPROX_MEASURER);
  const none = layoutInvoice(CLASSIC_INVOICE_TEMPLATE, ctxWith({ 'invoice.paymentTerms': '' }), APPROX_MEASURER);
  assert.equal(segs(none, 'termsLabel').length, 0);
  assert.ok(first(none, 'bankLabel').y < first(withTerms, 'bankLabel').y);
  const totals = first(withTerms, 'totals'), label = first(withTerms, 'termsLabel');
  assert.ok(label.y - (totals.y + totals.h) <= 20, 'payment terms start right after the totals');
  assertNoOverlap(none);
});

test('saved templates: untouched old default texts are upgraded, custom texts are kept', () => {
  const old = { ...CLASSIC_INVOICE_TEMPLATE, blocks: CLASSIC_INVOICE_TEMPLATE.blocks.map((b) => (b.id === 'billTo' ? { ...b, text: '{{client.name}}\n{{client.address}}\nTIN {{client.tin}}' } : b.id === 'termsLabel' ? { ...b, showIf: undefined } : b.id === 'bank' ? { ...b, text: 'My bank {{bank.account}}' } : b)) };
  const up = upgradeInvoiceTemplate(old as typeof CLASSIC_INVOICE_TEMPLATE);
  const get = (id: string) => up.blocks.find((b) => b.id === id) as { text: string; showIf?: string };
  assert.match(get('billTo').text, /client\.contactName/);
  assert.equal(get('termsLabel').showIf, 'invoice.paymentTerms');
  assert.equal(get('bank').text, 'My bank {{bank.account}}');
});

test('bank heading shows when any bank detail is set, even without an account number', () => {
  const l = layoutInvoice(CLASSIC_INVOICE_TEMPLATE, ctxWith({ 'bank.account': '' }), APPROX_MEASURER);
  assert.equal(segs(l, 'bankLabel').length, 1);
  const none = layoutInvoice(CLASSIC_INVOICE_TEMPLATE, ctxWith({ 'bank.account': '', 'bank.name': '', 'bank.branch': '', 'bank.beneficiary': '', 'bank.swift': '' }), APPROX_MEASURER);
  assert.equal(segs(none, 'bankLabel').length, 0);
  const saved = { ...CLASSIC_INVOICE_TEMPLATE, blocks: CLASSIC_INVOICE_TEMPLATE.blocks.map((b) => (b.id === 'bankLabel' ? { ...b, showIf: 'bank.account' } : b)) };
  assert.equal((upgradeInvoiceTemplate(saved).blocks.find((b) => b.id === 'bankLabel') as { showIf?: string }).showIf, 'bank.*');
});

test('corporate design: valid, one page for a normal invoice, nothing overlaps with long or missing details', () => {
  invoiceTemplateSchema.parse(DEFAULT_INVOICE_TEMPLATE);
  const addr = '12th Floor, Example Towers\n45 Galle Road\nColombo 03\nWestern Province\nSri Lanka';
  const empty = Object.fromEntries(Object.keys(SAMPLE_INVOICE_CONTEXT.fields).map((k) => [k, '']));
  for (const ctx of [SAMPLE_INVOICE_CONTEXT, ctxWith({ 'client.address': addr, 'company.address': addr, 'client.name': 'Example Holdings Private Limited '.repeat(4), 'bank.beneficiary': 'Long beneficiary name '.repeat(5) }), ctxWith({ ...empty, 'invoice.amountDue': '0.00' })]) {
    const l = layoutInvoice(DEFAULT_INVOICE_TEMPLATE, ctx, APPROX_MEASURER);
    assert.equal(l.pages, 1);
    assertNoOverlap(l);
    const bar = first(l, 'titleBar'), items = first(l, 'items');
    for (const id of ['title', 'number', 'amountLabel', 'amountDue']) assert.ok(first(l, id).y >= bar.y && first(l, id).y + first(l, id).h <= bar.y + bar.h, `${id} stays inside the title bar`);
    assert.ok(items.y >= first(l, 'billTo').y + first(l, 'billTo').h && items.y >= first(l, 'clientContact').y + first(l, 'clientContact').h);
  }
});

test('corporate design: many lines continue on new pages above the footer', () => {
  const items = Array.from({ length: 60 }, (_, i) => ({ description: `Line ${i + 1}`, quantity: '1', unitPrice: '1,000.00', amount: '1,000.00' }));
  const l = layoutInvoice(DEFAULT_INVOICE_TEMPLATE, ctxWith({}, items), APPROX_MEASURER);
  assert.ok(l.pages >= 2);
  assert.equal(segs(l, 'items').filter((p) => p.kind === 'row').length, 60);
  assertNoOverlap(l);
  const footer = first(l, 'footerLine');
  for (const p of l.placed) if (!p.block.pinned) assert.ok(p.y + p.h <= footer.y, `${p.block.id} runs into the footer`);
});

test('saved copies of the earlier built-in design get the new one and keep their logo; edited designs are kept', () => {
  const logo = (id: number) => invoiceTemplateSchema.parse({ ...CLASSIC_INVOICE_TEMPLATE, blocks: CLASSIC_INVOICE_TEMPLATE.blocks.map((b) => (b.id === 'logo' ? { ...b, fileId: id } : b)) });
  const up = upgradeInvoiceTemplate(logo(7));
  assert.equal((up.blocks.find((b) => b.id === 'logo') as { fileId: number }).fileId, 7);
  assert.ok(up.blocks.some((b) => b.id === 'titleBar'));
  const edited = { ...logo(7), accent: '#ff0000' };
  assert.deepEqual(upgradeInvoiceTemplate(edited), edited);
});
