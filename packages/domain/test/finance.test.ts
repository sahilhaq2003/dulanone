import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  toMinor, fromMinor, formatMinor, percentOf, multiply, allocate, convertToBase, MoneyError,
  validateJournal, calculateInvoice, invoicePosting, receiptPosting, refundPosting, outstanding, invoiceStatus, reversalLines, trialBalance, profitAndLoss, assertBalanced,
  calculatePayroll, payrollPosting, AccountingError, AccountRef,
} from '../src/index.js';

const accounts = new Map<string, AccountRef>([
  ['1010', { code: '1010', type: 'ASSET', isBank: true, active: true }],
  ['1100', { code: '1100', type: 'ASSET', isBank: false, active: true }],
  ['2200', { code: '2200', type: 'LIABILITY', isBank: false, active: true }],
  ['4000', { code: '4000', type: 'INCOME', isBank: false, active: true }],
  ['4020', { code: '4020', type: 'INCOME', isBank: false, active: true }],
  ['5100', { code: '5100', type: 'EXPENSE', isBank: false, active: true }],
  ['9999', { code: '9999', type: 'EXPENSE', isBank: false, active: false }],
]);

test('money: parse and format exactly', () => {
  assert.equal(toMinor('1,234.5'), 123450);
  assert.equal(toMinor(0.1 + 0.2), 30);
  assert.equal(toMinor('50000'), 5000000);
  assert.equal(fromMinor(123450), '1234.50');
  assert.equal(fromMinor(-5), '-0.05');
  assert.equal(formatMinor(5000000, 'LKR'), 'LKR 50,000.00');
  assert.throws(() => toMinor('1.234'), MoneyError);
  assert.throws(() => toMinor('-1'), MoneyError);
  assert.throws(() => toMinor('abc'), MoneyError);
  assert.equal(toMinor('-1', { allowNegative: true }), -100);
});

test('money: percentages round half away from zero like legacy PHP round()', () => {
  assert.equal(percentOf(1050, '18'), 189); // 1.89
  assert.equal(percentOf(25, '10'), 3); // 2.5 → 3
  assert.equal(percentOf(4000000, '8'), 320000);
  assert.equal(multiply(333, '1.5'), 500); // 499.5 → 500
});

test('money: allocate never loses a cent', () => {
  const parts = allocate(5000000, [40, 30, 30]);
  assert.deepEqual(parts, [2000000, 1500000, 1500000]);
  const odd = allocate(100, [1, 1, 1]);
  assert.equal(odd.reduce((a, b) => a + b, 0), 100);
  assert.deepEqual(odd, [34, 33, 33]);
});

test('money: currency conversion follows legacy rules', () => {
  assert.equal(convertToBase(10000, 'USD', '300.5'), 3005000);
  assert.throws(() => convertToBase(100, 'LKR', '2'));
  assert.throws(() => convertToBase(100, 'usd', '1'));
});

test('journal validation enforces balanced double entry', () => {
  const ok = validateJournal([{ account: '1010', debit: 1000, credit: 0 }, { account: '4000', debit: 0, credit: 1000 }], accounts, { entryDate: '2026-12-01', description: 'Sale' });
  assert.equal(ok.total, 1000);
  assert.throws(() => validateJournal([{ account: '1010', debit: 1000, credit: 0 }, { account: '4000', debit: 0, credit: 999 }], accounts, { entryDate: '2026-12-01', description: 'x' }), /balance/);
  assert.throws(() => validateJournal([{ account: '1010', debit: 1000, credit: 0 }, { account: '1010', debit: 0, credit: 1000 }], accounts, { entryDate: '2026-12-01', description: 'x' }), /two different/);
  assert.throws(() => validateJournal([{ account: '1010', debit: 10, credit: 10 }, { account: '4000', debit: 0, credit: 0 }], accounts, { entryDate: '2026-12-01', description: 'x' }), /either a debit or a credit/);
  assert.throws(() => validateJournal([{ account: '9999', debit: 10, credit: 0 }, { account: '4000', debit: 0, credit: 10 }], accounts, { entryDate: '2026-12-01', description: 'x' }), /active/);
  assert.throws(() => validateJournal([{ account: '1010', debit: 10, credit: 0 }, { account: '4000', debit: 0, credit: 10 }], accounts, { entryDate: '2026-11-30', closedThrough: '2026-11-30', description: 'x' }), /closed/);
  assert.throws(() => validateJournal([{ account: '1010', debit: 10, credit: 0 }, { account: '4000', debit: 0, credit: 10 }], accounts, { entryDate: '2026-12-01', description: '  ' }), /description/);
});

test('invoice: quantity, discounts and VAT', () => {
  const t = calculateInvoice([
    { description: 'Social media cycle', quantity: '1', unitPrice: 5000000 },
    { description: 'Extra posts', quantity: '3', unitPrice: 250000, discount: 50000 },
  ], 100000);
  assert.equal(t.subtotal, 5700000);
  assert.equal(t.net, 5600000);
  assert.equal(t.tax, 0);
  assert.equal(t.total, 5600000);

  const vat = calculateInvoice([{ description: 'Website', quantity: '1', unitPrice: 10000000, taxRate: '18' }]);
  assert.equal(vat.tax, 1800000);
  assert.equal(vat.total, 11800000);

  const fractional = calculateInvoice([{ description: 'Hours', quantity: '2.125', unitPrice: 400000 }]);
  assert.equal(fractional.total, 850000);
  assert.throws(() => calculateInvoice([{ description: 'x', quantity: '0', unitPrice: 100 }]), AccountingError);
  assert.throws(() => calculateInvoice([{ description: 'x', quantity: '1', unitPrice: 100 }], 100), /Discount/);
});

test('invoice posting and receipt rules balance', () => {
  const lines = invoicePosting({ net: 2000000, tax: 360000, revenueAccount: '4020' });
  assertBalanced(lines);
  assert.deepEqual(lines.map((l) => l.account), ['1100', '4020', '2200']);
  const r = receiptPosting({ amount: 1500000, bankAccount: accounts.get('1010'), date: '2026-11-27', invoiceIssueDate: '2026-11-22', balance: 1500000 });
  assertBalanced(r);
  assert.throws(() => receiptPosting({ amount: 1500001, bankAccount: accounts.get('1010'), date: '2026-11-27', invoiceIssueDate: '2026-11-22', balance: 1500000 }), /exceed/);
  assert.throws(() => receiptPosting({ amount: 100, bankAccount: accounts.get('1100'), date: '2026-11-27', invoiceIssueDate: '2026-11-22', balance: 1500000 }), /bank/);
  assert.throws(() => receiptPosting({ amount: 100, bankAccount: accounts.get('1010'), date: '2026-11-01', invoiceIssueDate: '2026-11-22', balance: 1500000 }), /predate/);
});

test('outstanding balance and status ignore voided receipts', () => {
  const total = 5000000;
  const receipts = [{ amount: 2000000 }, { amount: 1500000 }, { amount: 999, voided: true }];
  assert.equal(outstanding(total, receipts), 1500000);
  assert.equal(invoiceStatus(total, 3500000, false), 'PARTIAL');
  assert.equal(invoiceStatus(total, 5000000, false), 'PAID');
  assert.equal(invoiceStatus(total, 0, false), 'ISSUED');
  assert.equal(invoiceStatus(total, 0, true), 'VOID');
});

test('reversal lines cancel the original in the trial balance', () => {
  const orig = invoicePosting({ net: 1000, tax: 0 });
  const tb = trialBalance([...orig, ...reversalLines(orig)].map((l) => ({ account: l.account, debit: l.debit, credit: l.credit })));
  for (const v of tb.values()) assert.equal(v, 0);
});

test('refund: bank or personal account, then void, leaves only the money movement', () => {
  const refs = new Map(accounts);
  refs.set('1020', { code: '1020', type: 'ASSET', isBank: true, active: true });
  refs.set('2400', { code: '2400', type: 'LIABILITY', isBank: false, active: true });
  const invoice = invoicePosting({ net: 1000, tax: 180 });
  const receipt = receiptPosting({ amount: 1180, bankAccount: refs.get('1010'), date: '2026-11-27', invoiceIssueDate: '2026-11-22', balance: 1180 });
  const refund = (code: string, date = '2026-12-20') => refundPosting({ receiptLines: receipt, paidFrom: refs.get(code), date, receivedDate: '2026-11-27' }, refs);
  const after = (code: string) => trialBalance([...invoice, ...receipt, ...refund(code), ...reversalLines(invoice)]);

  assertBalanced(refund('2400'));
  const personal = after('2400');
  assert.equal(personal.get('1010'), 1180); // the company still holds the client's money
  assert.equal(personal.get('2400'), -1180); // and owes it to the person who refunded
  for (const code of ['1100', '4000', '2200']) assert.equal(personal.get(code), 0);
  assert.equal(after('1010').get('1010'), 0);
  assert.equal(after('1020').get('1020'), -1180); // refunded from another company account

  assert.throws(() => refund('4000'), /Choose the bank account/);
  assert.throws(() => refund('nope'), /Choose the bank account/);
  assert.throws(() => refund('2200'), /reserved/);
  assert.throws(() => refund('2400', '2026-11-26'), /before the payment/);
});

test('profit and loss from balances', () => {
  const tb = trialBalance([
    { account: '1010', debit: 5000, credit: 0 }, { account: '4000', debit: 0, credit: 5000 },
    { account: '5100', debit: 1200, credit: 0 }, { account: '1010', debit: 0, credit: 1200 },
  ]);
  const types = new Map([...accounts].map(([k, v]) => [k, v.type]));
  assert.deepEqual(profitAndLoss(tb, types), { income: 5000, expenses: 1200, profit: 3800 });
});

test('payroll: EPF/ETF from settings and a balanced posting', () => {
  const r = calculatePayroll({ base: 10000000, allowances: 500000, commission: 200000, epfEarnings: 10000000, apit: 0, deductions: 0, employmentType: 'FULL_TIME', period: '2026-11' }, { epfEmployeePct: '8', epfEmployerPct: '12', etfEmployerPct: '3' });
  assert.equal(r.gross, 10700000);
  assert.equal(r.epfEmployee, 800000);
  assert.equal(r.epfEmployer, 1200000);
  assert.equal(r.etfEmployer, 300000);
  assert.equal(r.net, 9900000);
  assertBalanced(payrollPosting(r));
  assert.throws(() => calculatePayroll({ base: 1, employmentType: 'CONTRACT', period: '2026-11' }, { epfEmployeePct: '8', epfEmployerPct: '12', etfEmployerPct: '3' }), /contractors/);
  assert.throws(() => calculatePayroll({ base: 100, epfEarnings: 200, employmentType: 'FULL_TIME', period: '2026-11' }, { epfEmployeePct: '8', epfEmployerPct: '12', etfEmployerPct: '3' }), /EPF/);
  assert.throws(() => calculatePayroll({ base: 100, employmentType: 'FULL_TIME', period: '2026-13' }, { epfEmployeePct: '8', epfEmployerPct: '12', etfEmployerPct: '3' }), /period/);
});
