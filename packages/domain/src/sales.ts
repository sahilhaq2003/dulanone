/** Sales pipeline, numbering and conversion helpers. */
/**
 * Sales pipeline. The array order is FIXED (deterministic IDs used by the
 * legacy migration and seeds: id = index + 1); new stages are appended.
 * `position` is the display order; `retired` stages are folded into another
 * stage by the seed (`mergeInto`) and removed when empty.
 */
export interface PipelineStageDef { key: string; name: string; probability: number; position: number; isWon?: boolean; isLost?: boolean; legacy?: string[]; retired?: boolean; mergeInto?: string }
export const DEFAULT_PIPELINE: PipelineStageDef[] = [
  { key: 'new', name: 'New', probability: 10, position: 1, legacy: ['New'] },
  { key: 'research', name: 'Research', probability: 10, position: 90, retired: true, mergeInto: 'new' },
  { key: 'contacted', name: 'Contacted', probability: 20, position: 2, legacy: ['Contacted'] },
  { key: 'qualification', name: 'Qualification', probability: 40, position: 91, retired: true, mergeInto: 'interested', legacy: ['Follow-up 1', 'Follow-up 2', 'Follow-up 3'] },
  { key: 'meeting', name: 'Meeting Scheduled', probability: 60, position: 8 },
  { key: 'proposal', name: 'Proposal Sent', probability: 70, position: 11 },
  { key: 'negotiation', name: 'Negotiation', probability: 80, position: 12 },
  { key: 'won', name: 'Won', probability: 100, position: 15, isWon: true, legacy: ['Won'] },
  { key: 'lost', name: 'Lost', probability: 0, position: 17, isLost: true, legacy: ['Lost'] },
  { key: 'awaiting_response', name: 'Awaiting Response', probability: 20, position: 5 },
  { key: 'interested', name: 'Interested', probability: 40, position: 6 },
  { key: 'follow_up', name: 'Follow-up Required', probability: 30, position: 7 },
  { key: 'requirements', name: 'Requirements Collected', probability: 50, position: 9 },
  { key: 'free_trial', name: 'Free Trial', probability: 70, position: 10 },
  { key: 'agreement_pending', name: 'Agreement Pending', probability: 95, position: 13 },
  { key: 'payment_pending', name: 'Payment Pending', probability: 95, position: 14 },
  { key: 'not_interested', name: 'Not Interested', probability: 0, position: 16, isLost: true },
  { key: 'follow_up_1', name: 'Follow-up 01', probability: 40, position: 3 },
  { key: 'follow_up_2', name: 'Follow-up 02', probability: 60, position: 4 },
];

/** Suggested conversion probability per customer situation (guidance only; the owner decides with a reason). */
export const PROBABILITY_GUIDE: { pct: number; label: string }[] = [
  { pct: 0, label: 'Lost or not interested' }, { pct: 10, label: 'Newly assigned lead' }, { pct: 20, label: 'Initial contact completed' },
  { pct: 30, label: 'Customer responded' }, { pct: 40, label: 'Customer showed interest' }, { pct: 50, label: 'Requirements discussed' },
  { pct: 60, label: 'Meeting completed' }, { pct: 70, label: 'Trial or proposal discussion' }, { pct: 80, label: 'Active negotiation' },
  { pct: 90, label: 'Customer verbally confirmed' }, { pct: 95, label: 'Agreement or payment pending' }, { pct: 100, label: 'Successfully converted' },
];

/** Lead research options shared by the API and the web app. */
export const RESEARCH_SERVICES = ['Social Media Marketing', 'Website Development', 'Business Management System', 'POS System', 'Inventory Management System', 'Custom Software Development', 'Digital Marketing Consultation', 'Other Services'] as const;
/** Draft and Active are in use; Rejected remains only on records from the former approval process. */
export const RESEARCH_STATUSES = ['Draft', 'Active', 'Rejected'] as const;
export const COMM_METHODS = { email: 'Email communication (Lead Research Team)', outbound: 'Telephone (Outbound Sales Team)' } as const;
export const EMAIL_REPLY_STATUSES = ['Awaiting Response', 'Replied', 'No Response', 'Bounced'] as const;
export const CALL_OUTCOMES = ['Answered', 'No Answer', 'Busy', 'Interested', 'Not Interested', 'Call Back Requested', 'Meeting Requested', 'Invalid Number'] as const;


/** Legacy free-text stage → new pipeline key. Follow-up stages are kept as a lead tag. */
export function mapLegacyStage(stage: string): string {
  return DEFAULT_PIPELINE.find((s) => s.legacy?.includes(stage))?.key ?? 'new';
}

/** Reference number format used by the legacy system: DP-INV-2026-1000. */
export function formatReference(prefix: string, year: number, seq: number, width = 4): string {
  return `${prefix}-${year}-${String(seq).padStart(width, '0')}`;
}

export const REFERENCE_PREFIXES = {
  invoice: 'DP-INV', client: 'DP-CL', lead: 'DP-LD', project: 'DP-PRJ', proposal: 'DP-PROP', task: 'DP-TSK', quotation: 'DP-QT', journal: 'DP-JV', advice: 'DP-PA', employee: 'DP-EMP',
} as const;

/** Weighted pipeline value: Σ value × probability. */
export function weightedPipeline(deals: { value: number; probability: number }[]): number {
  return Math.round(deals.reduce((a, d) => a + (d.value * Math.max(0, Math.min(100, d.probability))) / 100, 0));
}

export function conversionRate(won: number, closed: number): number | null {
  return closed ? Math.round((won / closed) * 1000) / 10 : null;
}

/** Normalise phone/email to a contact key for duplicate lead detection (legacy contact_keys). */
export function contactKeys(c: { email?: string | null; phone?: string | null }): string[] {
  const keys: string[] = [];
  if (c.email?.trim()) keys.push(`e:${c.email.trim().toLowerCase()}`);
  const digits = (c.phone ?? '').replace(/\D/g, '');
  if (digits.length >= 9) keys.push(`p:${digits.slice(-9)}`);
  return keys;
}
