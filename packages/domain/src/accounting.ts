/**
 * Double-entry accounting rules, ported from the legacy accounting.php and
 * tightened. Pure functions: callers load accounts / settings and persist.
 */
import { Minor, sum, percentOf, MoneyError } from './money.js';

export type AccountType = 'ASSET' | 'LIABILITY' | 'EQUITY' | 'INCOME' | 'EXPENSE';
export interface AccountRef {
  code: string;
  type: AccountType;
  isBank: boolean;
  active: boolean;
}
export interface PostingLine {
  account: string; // account code
  debit: Minor;
  credit: Minor;
  projectId?: number | null;
  clientId?: number | null;
  memo?: string;
}

export class AccountingError extends Error {}

/** Default account codes (from the legacy chart of accounts). Configurable via settings. */
export const DEFAULT_ACCOUNTS = {
  receivable: '1100',
  revenue: '4000',
  outputVat: '2200',
  salaryExpense: '5100',
  commissionExpense: '5110',
  epfEmployerExpense: '5120',
  etfEmployerExpense: '5130',
  salariesPayable: '2300',
  epfPayable: '2310',
  etfPayable: '2320',
  apitPayable: '2330',
  payable: '2000',
  /** Liability: advertising money clients pay us to spend on their behalf (not revenue). */
  clientAdFunds: '2160',
} as const;
export type AccountMap = { -readonly [K in keyof typeof DEFAULT_ACCOUNTS]: string };

export const debit = (account: string, amount: Minor, extra: Partial<PostingLine> = {}): PostingLine => ({ account, debit: amount, credit: 0, ...extra });
export const credit = (account: string, amount: Minor, extra: Partial<PostingLine> = {}): PostingLine => ({ account, debit: 0, credit: amount, ...extra });

/**
 * Validates a journal exactly as the legacy postJournal() did:
 *  - 2..100 lines, each line has either a debit or a credit (positive integer)
 *  - at least two distinct active accounts
 *  - total debits === total credits > 0
 *  - posting date is after the closed-through date
 */
export function validateJournal(
  lines: PostingLine[],
  accounts: Map<string, AccountRef>,
  opts: { entryDate: string; closedThrough?: string | null; description: string },
): { total: Minor } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(opts.entryDate)) throw new AccountingError('Enter a valid posting date.');
  if (opts.closedThrough && opts.entryDate <= opts.closedThrough)
    throw new AccountingError('This accounting period is closed. Choose an open posting date.');
  if (!opts.description.trim()) throw new AccountingError('A transaction description is required.');
  if (lines.length < 2 || lines.length > 100) throw new AccountingError('Use 2–100 journal lines.');
  for (const l of lines) {
    const a = accounts.get(l.account);
    if (!a || !a.active) throw new AccountingError(`Account ${l.account} is not an active account.`);
    if (!Number.isSafeInteger(l.debit) || !Number.isSafeInteger(l.credit) || l.debit < 0 || l.credit < 0 || (l.debit > 0) === (l.credit > 0))
      throw new AccountingError('Each line needs either a debit or a credit.');
  }
  if (new Set(lines.map((l) => l.account)).size < 2) throw new AccountingError('Use at least two different ledger accounts.');
  const d = sum(lines.map((l) => l.debit));
  const c = sum(lines.map((l) => l.credit));
  if (d !== c || d <= 0) throw new AccountingError('Journal debits and credits must balance exactly.');
  return { total: d };
}

/** Reversal = same lines with debit/credit swapped. */
export function reversalLines(lines: PostingLine[]): PostingLine[] {
  return lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));
}

export interface InvoiceLineInput {
  description: string;
  quantity: string; // up to 3 decimals
  unitPrice: Minor;
  discount?: Minor;
  taxRate?: string; // percent, e.g. "18"
  serviceId?: number | null;
}
export interface InvoiceLineResult extends InvoiceLineInput {
  gross: Minor;
  net: Minor;
  tax: Minor;
  total: Minor;
}
export interface InvoiceTotals {
  lines: InvoiceLineResult[];
  subtotal: Minor; // after line discounts, before invoice discount
  discount: Minor; // invoice-level discount
  net: Minor;
  tax: Minor;
  total: Minor;
}

/** Quantity × price, line discount, invoice discount (pro-rated for tax), tax. */
export function calculateInvoice(lines: InvoiceLineInput[], invoiceDiscount: Minor = 0): InvoiceTotals {
  if (!lines.length) throw new AccountingError('An invoice needs at least one line.');
  const out: InvoiceLineResult[] = lines.map((l) => {
    if (!/^\d{1,6}(\.\d{1,3})?$/.test(l.quantity) || Number(l.quantity) <= 0)
      throw new AccountingError('Quantity must be positive, with at most 3 decimal places.');
    if (!Number.isSafeInteger(l.unitPrice) || l.unitPrice < 0) throw new AccountingError('Unit price must be zero or positive.');
    const [w, f = ''] = l.quantity.split('.');
    const qtyThousandths = Number(w) * 1000 + Number(f.padEnd(3, '0'));
    const gross = Math.round((l.unitPrice * qtyThousandths) / 1000);
    const discount = l.discount ?? 0;
    if (discount < 0 || discount > gross) throw new AccountingError('Line discount must be between zero and the line amount.');
    const net = gross - discount;
    return { ...l, discount, gross, net, tax: 0, total: net };
  });
  const subtotal = sum(out.map((l) => l.net));
  if (invoiceDiscount < 0 || invoiceDiscount >= subtotal && subtotal > 0) throw new AccountingError('Discount must be non-negative and less than the subtotal.');
  // Pro-rate invoice discount across lines (largest remainder) so tax is correct per line.
  let remaining = invoiceDiscount;
  out.forEach((l, i) => {
    const share = i === out.length - 1 ? remaining : Math.floor((invoiceDiscount * l.net) / (subtotal || 1));
    remaining -= share;
    const taxable = l.net - share;
    l.tax = l.taxRate ? percentOf(taxable, l.taxRate) : 0;
    l.total = taxable + l.tax;
  });
  const net = subtotal - invoiceDiscount;
  const tax = sum(out.map((l) => l.tax));
  if (net <= 0) throw new AccountingError('Invoice amount must be positive.');
  return { lines: out, subtotal, discount: invoiceDiscount, net, tax, total: net + tax };
}

/** Dr Receivable / Cr Revenue (+ Cr Output VAT). */
export function invoicePosting(t: { net: Minor; tax: Minor; revenueAccount?: string; projectId?: number | null; clientId?: number | null }, acc: AccountMap = { ...DEFAULT_ACCOUNTS }): PostingLine[] {
  const tag = { projectId: t.projectId ?? null, clientId: t.clientId ?? null };
  const lines = [debit(acc.receivable, t.net + t.tax, tag), credit(t.revenueAccount ?? acc.revenue, t.net, tag)];
  if (t.tax) lines.push(credit(acc.outputVat, t.tax, tag));
  return lines;
}

/**
 * Dr Receivable (net + tax) / Cr each line's own account (+ Cr Output VAT).
 * Lines on the same account are combined; zero amounts are skipped.
 */
export function invoiceAllocationPosting(t: { allocations: { account: string; amount: Minor }[]; tax: Minor; projectId?: number | null; clientId?: number | null }, acc: AccountMap = { ...DEFAULT_ACCOUNTS }): PostingLine[] {
  const tag = { projectId: t.projectId ?? null, clientId: t.clientId ?? null };
  const byAccount = new Map<string, Minor>();
  for (const a of t.allocations) byAccount.set(a.account, (byAccount.get(a.account) ?? 0) + a.amount);
  const net = sum([...byAccount.values()]);
  const lines = [debit(acc.receivable, net + t.tax, tag)];
  for (const [account, amount] of byAccount) if (amount) lines.push(credit(account, amount, tag));
  if (t.tax) lines.push(credit(acc.outputVat, t.tax, tag));
  return lines;
}

/** Outstanding = total − non-voided receipts. */
export function outstanding(total: Minor, receipts: { amount: Minor; voided?: boolean }[]): Minor {
  return total - sum(receipts.filter((r) => !r.voided).map((r) => r.amount));
}

export type InvoiceStatus = 'DRAFT' | 'PRO_FORMA' | 'ISSUED' | 'PARTIAL' | 'PAID' | 'VOID';
/** Statuses that are real, posted invoices (drafts and pro formas are not in the ledger). */
export const POSTED_INVOICE_STATUSES = ['ISSUED', 'PARTIAL', 'PAID'] as const;

export function invoiceStatus(total: Minor, paid: Minor, voided: boolean): InvoiceStatus {
  if (voided) return 'VOID';
  if (paid <= 0) return 'ISSUED';
  if (paid >= total) return 'PAID';
  return 'PARTIAL';
}

/** Receipt rules from legacy receivePaymentLocked(), plus duplicate protection. */
export function receiptPosting(
  p: { amount: Minor; bankAccount: AccountRef | undefined; date: string; invoiceIssueDate: string; balance: Minor; clientId?: number; projectId?: number | null },
  acc: AccountMap = { ...DEFAULT_ACCOUNTS },
): PostingLine[] {
  if (!p.bankAccount || !p.bankAccount.isBank || !p.bankAccount.active) throw new AccountingError('Choose a cash / bank account.');
  if (p.amount <= 0 || p.amount > p.balance) throw new AccountingError('Receipt must be positive and cannot exceed the outstanding balance.');
  if (p.date < p.invoiceIssueDate) throw new AccountingError('Payment cannot predate the invoice.');
  const tag = { clientId: p.clientId ?? null, projectId: p.projectId ?? null };
  return [debit(p.bankAccount.code, p.amount, tag), credit(acc.receivable, p.amount, tag)];
}

/**
 * Refund of a receipt: Dr Receivable / Cr the account the money was refunded from.
 * That is a cash / bank account, or a liability / equity account when someone paid the
 * client personally (the company then owes them). The original receipt stays in the bank
 * on its own date, so the ledger keeps matching the bank statement.
 */
export function refundPosting(
  p: { receiptLines: PostingLine[]; paidFrom: AccountRef | undefined; date: string; receivedDate: string },
  accounts: Map<string, AccountRef>,
  acc: AccountMap = { ...DEFAULT_ACCOUNTS },
): PostingLine[] {
  const from = p.paidFrom;
  if (!from || !from.active || !(from.isBank || from.type === 'LIABILITY' || from.type === 'EQUITY'))
    throw new AccountingError('Choose the bank account, or the "due to" account of the person, that paid the refund.');
  // System control accounts (payables, VAT, payroll…) have their own workflows.
  if (!from.isBank && Object.values(acc).includes(from.code)) throw new AccountingError(`Account ${from.code} is reserved for another purpose. Choose an account such as "Due to Director".`);
  if (p.date < p.receivedDate) throw new AccountingError('The refund cannot be dated before the payment was received.');
  const isMoney = (l: PostingLine) => !!accounts.get(l.account)?.isBank;
  if (!p.receiptLines.some(isMoney)) throw new AccountingError('This receipt has no cash / bank line, so it cannot be refunded automatically.');
  return reversalLines(p.receiptLines).map((l) => (isMoney(l) ? { ...l, account: from.code } : l));
}

/** Trial balance per account: positive = debit balance. */
export function trialBalance(lines: { account: string; debit: Minor; credit: Minor }[]): Map<string, Minor> {
  const m = new Map<string, Minor>();
  for (const l of lines) m.set(l.account, (m.get(l.account) ?? 0) + l.debit - l.credit);
  return m;
}

/** Profit & loss from balances and account types. Income balances are credit (negative). */
export function profitAndLoss(balances: Map<string, Minor>, types: Map<string, AccountType>): { income: Minor; expenses: Minor; profit: Minor } {
  let income = 0;
  let expenses = 0;
  for (const [code, bal] of balances) {
    const t = types.get(code);
    if (t === 'INCOME') income += -bal;
    if (t === 'EXPENSE') expenses += bal;
  }
  return { income, expenses, profit: income - expenses };
}

export function assertBalanced(lines: { debit: Minor; credit: Minor }[]): void {
  const d = sum(lines.map((l) => l.debit));
  const c = sum(lines.map((l) => l.credit));
  if (d !== c) throw new MoneyError(`Unbalanced: debit ${d} vs credit ${c}`);
}
