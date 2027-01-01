/**
 * Lead follow-ups, outreach records, notification categories and invoice
 * payment stages. Pure rules shared by the API, the worker and the web app so
 * every screen shows the same status.
 */
const DAY_MS = 86_400_000;
const COLOMBO_OFFSET_MS = 330 * 60_000;

// ------------------------------------------------------------------ follow-ups
export const FOLLOW_UP_STATES = ['none', 'upcoming', 'today', 'overdue', 'completed', 'cancelled'] as const;
export type FollowUpState = (typeof FOLLOW_UP_STATES)[number];
export const FOLLOW_UP_LABELS: Record<FollowUpState, string> = { none: 'Not scheduled', upcoming: 'Upcoming', today: 'Due today', overdue: 'Overdue', completed: 'Completed', cancelled: 'Cancelled' };

const toDate = (v: Date | string) => (v instanceof Date ? v : new Date(v));
const localDay = (d: Date) => new Date(d.getTime() + COLOMBO_OFFSET_MS).toISOString().slice(0, 10);

/** Calls and emails store a follow-up day without a time (midnight UTC). */
export const isDateOnlyFollowUp = (at: Date | string): boolean => toDate(at).getTime() % DAY_MS === 0;

/** The moment a follow-up becomes overdue: its exact time, or the end of that day in Sri Lanka when only a day was chosen. */
export function followUpDeadline(at: Date | string): Date {
  const d = toDate(at);
  return isDateOnlyFollowUp(d) ? new Date(d.getTime() + DAY_MS - COLOMBO_OFFSET_MS) : d;
}

/** The "today, no exact time" value for a new follow-up. */
export const followUpAnyTimeToday = (now = new Date()): Date => new Date(`${localDay(now)}T00:00:00.000Z`);

export interface FollowUpFacts { nextFollowUpAt?: Date | string | null; followUpStatus?: string | null }
/** A scheduled date always wins; the stored result (completed / cancelled) only applies when nothing is scheduled. */
export function followUpState(l: FollowUpFacts, now = new Date()): FollowUpState {
  if (!l.nextFollowUpAt) return l.followUpStatus === 'completed' || l.followUpStatus === 'cancelled' ? l.followUpStatus : 'none';
  const at = toDate(l.nextFollowUpAt);
  if (followUpDeadline(at) <= now) return 'overdue';
  return localDay(at) === localDay(now) ? 'today' : 'upcoming';
}

/** Readable duration since the deadline, e.g. "2 days 3 hours". */
export function overdueDuration(at: Date | string, now = new Date()): string {
  const minutes = Math.max(0, Math.floor((now.getTime() - followUpDeadline(at).getTime()) / 60_000));
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), mins = minutes % 60;
  if (days) return hours ? `${unit(days, 'day')} ${unit(hours, 'hour')}` : unit(days, 'day');
  if (hours) return mins ? `${unit(hours, 'hour')} ${unit(mins, 'minute')}` : unit(hours, 'hour');
  return mins ? unit(mins, 'minute') : 'less than a minute';
}

/** Which reminder is due (0 = first warning), given how often reminders repeat. maxReminders 0 = until it is handled. */
export function reminderNumber(at: Date | string, now: Date, everyHours: number, maxReminders = 0): number {
  const n = Math.max(0, Math.floor((now.getTime() - followUpDeadline(at).getTime()) / (Math.max(1, everyHours) * 3_600_000)));
  return maxReminders > 0 ? Math.min(n, maxReminders - 1) : n;
}

export interface OverdueEmailFacts { employee: string; businessName: string; contactPerson?: string | null; campaign?: string | null; followUpAt: Date; status: string; url: string }
export function overdueFollowUpEmail(f: OverdueEmailFacts, now = new Date()): { subject: string; body: string } {
  const at = isDateOnlyFollowUp(f.followUpAt)
    ? new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(f.followUpAt)
    : new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Colombo' }).format(f.followUpAt);
  const business = f.businessName.replace(/\s+/g, ' ').trim();
  return {
    subject: `Overdue Client Follow-up – ${business}`,
    body: `Dear ${f.employee},

The following client follow-up is overdue and requires your immediate attention.

- Business Name: ${business}
- Contact Person: ${f.contactPerson?.trim() || 'Not recorded'}
- Related Campaign: ${f.campaign?.trim() || 'Not linked to a campaign'}
- Scheduled Follow-up: ${at}
- Overdue Duration: ${overdueDuration(f.followUpAt, now)}
- Current Status: ${f.status}

Please complete the follow-up and update the client record in the system.

View Lead: ${f.url}

Dulan Progiciel
Automated Management Notification`,
  };
}

// ------------------------------------------------------------------ outreach records
export const COMMUNICATION_METHODS = ['whatsapp', 'email', 'contact_form'] as const;
export type CommunicationMethod = (typeof COMMUNICATION_METHODS)[number];
export const COMMUNICATION_LABELS: Record<CommunicationMethod, { sent: string; short: string }> = {
  whatsapp: { sent: 'WhatsApp message sent', short: 'WhatsApp' }, email: { sent: 'Email sent', short: 'Email' }, contact_form: { sent: 'Contact form submitted', short: 'Contact form' },
};
/** "opened" = the chat was opened; "confirmed" = the employee confirmed they sent it. Neither proves delivery. */
export const COMMUNICATION_STATUSES = ['opened', 'confirmed'] as const;
/** Repeated clicks inside this window are treated as the same action. */
export const COMMUNICATION_REPEAT_MS = 2 * 60_000;
export type CommunicationSummary = Record<CommunicationMethod, string | null>;
export const matchesCommunication = (c: CommunicationSummary, filter: string): boolean => {
  if (!filter || filter === 'all') return true;
  if (filter === 'none') return COMMUNICATION_METHODS.every((m) => !c[m]);
  if (filter.startsWith('no_')) return !c[filter.slice(3) as CommunicationMethod];
  return !!c[filter as CommunicationMethod];
};

// ------------------------------------------------------------------ notifications
export const NOTIFICATION_PRIORITIES = ['high', 'normal', 'low'] as const;
export type NotificationPriority = (typeof NOTIFICATION_PRIORITIES)[number];
/** Types ending in ".*" match every type with that prefix. "general" is everything not listed. */
export const NOTIFICATION_CATEGORIES: { key: string; label: string; types: string[] }[] = [
  { key: 'lead_assigned', label: 'Lead assigned', types: ['lead.assigned'] },
  { key: 'lead_reassigned', label: 'Lead reassigned', types: ['lead.reassigned'] },
  { key: 'followup_new', label: 'New follow-up', types: ['lead.followup_new'] },
  { key: 'followup_upcoming', label: 'Upcoming follow-up', types: ['lead.followup_due'] },
  { key: 'followup_overdue', label: 'Overdue follow-up', types: ['lead.followup_overdue'] },
  { key: 'sales_warning', label: 'Sales & research warnings', types: ['sales.warning.*'] },
  { key: 'lead_lost', label: 'Lead lost', types: ['lead.lost'] },
  { key: 'campaign', label: 'Campaign updates', types: ['campaign.*', 'trial.*'] },
  { key: 'invoice_created', label: 'Invoice created', types: ['invoice.created'] },
  { key: 'payment_submitted', label: 'Payment submitted', types: ['payment.submitted'] },
  { key: 'payment_verified', label: 'Payment verified', types: ['payment.verified'] },
  { key: 'payment_rejected', label: 'Payment rejected', types: ['payment.rejected'] },
  { key: 'announcement', label: 'Management announcements', types: ['announcement.*'] },
  { key: 'general', label: 'General system notifications', types: [] },
];
export function notificationCategory(type: string): string {
  return NOTIFICATION_CATEGORIES.find((c) => c.types.some((t) => (t.endsWith('.*') ? type.startsWith(t.slice(0, -1)) : t === type)))?.key ?? 'general';
}
const HIGH_PRIORITY_TYPES = ['lead.followup_overdue', 'sales.warning.missed', 'sales.warning.stage', 'payment.rejected', 'payment.outstanding', 'task.overdue', 'trial.milestone_overdue', 'publish.failed'];
export const defaultNotificationPriority = (type: string): NotificationPriority => (HIGH_PRIORITY_TYPES.includes(type) ? 'high' : 'normal');

// ------------------------------------------------------------------ invoice payment stage
/** Where an invoice stands between creation and verified payment. The ledger status stays the source of truth. */
export function paymentStage(i: { status: string; pendingSlips?: number; lastSlipRejected?: boolean }): string {
  if (i.status === 'VOID') return 'Cancelled';
  if (i.status === 'DRAFT' || i.status === 'PRO_FORMA') return 'Created – not issued';
  if (i.status === 'PAID') return 'Payment verified';
  if (i.pendingSlips) return 'Slip submitted – verification pending';
  if (i.lastSlipRejected) return 'Slip rejected – awaiting payment';
  return i.status === 'PARTIAL' ? 'Partly paid – awaiting balance' : 'Issued – awaiting payment';
}
