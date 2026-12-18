/**
 * Sales campaigns and the 14-Day Free Digital Marketing Trial.
 *
 * Pure rules shared by the API and the web app (and unit tested):
 *  - campaign and lead statuses,
 *  - the conditional contact sequence for screened Meta applicants
 *    (T0 WhatsApp → +1 day information pack → +2 days call → disqualify),
 *  - trial dates (Day N = start + N−1 calendar days, decision deadline =
 *    Day 15 + 7), milestones, activation gates and status changes.
 *
 * All calendar-day maths uses YYYY-MM-DD strings in Asia/Colombo.
 */
import { addDays } from './time.js';

// ------------------------------------------------------------------ campaigns
export const CAMPAIGN_STATUSES = ['Draft', 'Active', 'Paused', 'Ended', 'Archived'] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
export const CAMPAIGN_KINDS = ['industry', 'trial'] as const;
export const CAMPAIGN_CHANNELS = ['Meta lead form', 'WhatsApp', 'Inbound phone', 'Inbound email', 'Outbound phone', 'Email', 'LinkedIn', 'Manual import', 'Referral'] as const;
export const SALES_TRACKS = ['inbound', 'outbound'] as const;
export type SalesTrack = (typeof SALES_TRACKS)[number];

/** New intake is accepted only while a campaign is active and inside its dates; existing work stays actionable. */
export function campaignAcceptsIntake(c: { status: string; startDate?: string | null; endDate?: string | null }, today: string): boolean {
  if (c.status !== 'Active') return false;
  if (c.startDate && today < c.startDate) return false;
  if (c.endDate && today > c.endDate) return false;
  return true;
}

// ------------------------------------------------------------------ campaign lead statuses
export const LEAD_CAMPAIGN_STATUSES = [
  'New', 'Contact requested', 'Information sent', 'Call booked', 'Qualified', 'Awaiting agreement / payment', 'Ready to start',
  'Trial enrolled', 'Won', 'Not interested', 'Disqualified', 'Waiting list',
] as const;
export type LeadCampaignStatus = (typeof LEAD_CAMPAIGN_STATUSES)[number];
/** Outcomes that stop outreach and require a reason. */
export const CLOSED_LEAD_STATUSES: readonly string[] = ['Not interested', 'Disqualified', 'Waiting list'];
export const leadStatusNeedsReason = (s: string) => CLOSED_LEAD_STATUSES.includes(s);

export interface ContactState {
  campaignStatus?: string | null;
  createdAt: Date | string;
  introSentAt?: Date | string | null;
  infoPackSentAt?: Date | string | null;
  respondedAt?: Date | string | null;
  callBookedAt?: Date | string | null;
  lastCallAt?: Date | string | null;
  lastCallOutcome?: string | null;
}
export interface ContactConfig { infoPackAfterDays: number; callAfterInfoPackDays: number }
export const DEFAULT_CONTACT_CONFIG: ContactConfig = { infoPackAfterDays: 1, callAfterInfoPackDays: 2 };

export type ContactActionKey = 'send_intro' | 'send_info_pack' | 'call' | 'disqualify_or_retry' | 'follow_up_call' | 'qualify' | 'none';
export interface ContactAction { key: ContactActionKey; label: string; dueAt: Date | null; overdue: boolean; template?: string }

const asDate = (v: Date | string | null | undefined) => (v == null ? null : v instanceof Date ? v : new Date(v));
const plusDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/**
 * The next required outreach step for a screened applicant. A reply or a
 * booked call pauses the no-response sequence. The 2-day wait is measured
 * from the actual information-pack send time; if no send was logged the step
 * stays on "send information pack" (and turns overdue) instead of advancing.
 */
export function nextContactAction(s: ContactState, now: Date, cfg: ContactConfig = DEFAULT_CONTACT_CONFIG): ContactAction {
  const status = s.campaignStatus ?? 'New';
  const done = (key: ContactActionKey, label: string): ContactAction => ({ key, label, dueAt: null, overdue: false });
  if (CLOSED_LEAD_STATUSES.includes(status) || ['Trial enrolled', 'Won', 'Ready to start'].includes(status)) return done('none', 'No outreach pending');
  if (status === 'Qualified' || status === 'Awaiting agreement / payment') return done('qualify', 'Send agreement and collect the verified ad budget');
  const booked = asDate(s.callBookedAt);
  if (booked) return { key: 'follow_up_call', label: 'Booked call — log the outcome', dueAt: booked, overdue: booked < now };
  if (asDate(s.respondedAt)) return done('follow_up_call', 'Client replied — agree a call time and log it');
  const intro = asDate(s.introSentAt);
  const created = asDate(s.createdAt)!;
  if (!intro) return { key: 'send_intro', label: 'Send the WhatsApp introduction', dueAt: created, overdue: now.getTime() - created.getTime() > 4 * 3_600_000, template: 'Trial · Initial WhatsApp' };
  const pack = asDate(s.infoPackSentAt);
  if (!pack) {
    const due = plusDays(intro, cfg.infoPackAfterDays);
    return { key: 'send_info_pack', label: 'No reply — send the information pack', dueAt: due, overdue: due < now, template: 'Trial · Information pack' };
  }
  const callDue = plusDays(pack, cfg.callAfterInfoPackDays);
  const call = asDate(s.lastCallAt);
  if (!call || call < pack) return { key: 'call', label: 'No reply to the information pack — call the applicant', dueAt: callDue, overdue: callDue < now };
  if (s.lastCallOutcome === 'No answer') return { key: 'disqualify_or_retry', label: 'Final call unanswered — mark Disqualified (no response) or reschedule', dueAt: call, overdue: false };
  return done('follow_up_call', 'Call made — record the next step');
}

// ------------------------------------------------------------------ trial dates
/** Day N of a trial (Day 1 = confirmed start date). */
export const trialDay = (start: string, n: number): string => addDays(start, n - 1);
/** Decision deadline: Day 15 + 7 calendar days (end of that local day). */
export const decisionDeadline = (start: string): string => addDays(trialDay(start, 15), 7);
/** Day number of `date` within the trial (may be ≤ 0 before the start or > 14 after it). */
export const trialDayNumber = (start: string, date: string): number => Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;

export interface MilestoneDef { key: string; label: string; day: number; owner: 'sales' | 'marketing' | 'finance' | 'manager'; template?: string; report?: boolean; description: string }
/** Milestones from the signed agreement's schedule. `day` is the trial day (decision items are relative to Day 15). */
export const TRIAL_MILESTONES: MilestoneDef[] = [
  { key: 'day1_start', label: 'Day 1 — activate, welcome and launch', day: 1, owner: 'sales', template: 'Trial · Day 1 welcome', description: 'Send the welcome / start confirmation, publish or schedule the first content and launch the Meta ads.' },
  { key: 'week1_content', label: 'Week 1 content — 2 posts + 1 reel', day: 6, owner: 'marketing', description: 'Create, approve and publish the week-one content; monitor ads and spend.' },
  { key: 'day7_report', label: 'Day 7 — week-one report + Package A', day: 7, owner: 'sales', template: 'Trial · Day 7', report: true, description: 'Send the first-week insights report, the week-complete message and the Package A prices/PDF. Ask for feedback.' },
  { key: 'day12_reminder', label: 'Day 12 — upcoming-expiry reminder', day: 12, owner: 'sales', template: 'Trial · Day 12', description: 'Remind the client the trial ends soon, resend Package A and invite a discussion about next steps.' },
  { key: 'week2_content', label: 'Week 2 content — 2 posts + 1 reel', day: 13, owner: 'marketing', description: 'Deliver the remaining content, optimise advertising and prepare the final report.' },
  { key: 'day14_stop', label: 'End of Day 14 — stop all free services', day: 14, owner: 'marketing', template: 'Trial · Day 14', description: 'Stop free posting, reels and ad delivery/management; cancel future free publishing; reconcile spend; send the completion message and ask for a meeting time.' },
  { key: 'day15_report', label: 'Day 15 — full final report (every client)', day: 15, owner: 'marketing', template: 'Trial · Day 15', report: true, description: 'Send the full insights report to every client, including non-responders, with the paid options and the decision deadline.' },
  { key: 'decision_checkin', label: 'Decision check-in (Day 15 + 3)', day: 18, owner: 'sales', description: 'Proposed check-in: ask for the decision or selected package. If accepted, move to paid agreement and payment.' },
  { key: 'decision_deadline', label: 'Decision deadline (Day 15 + 7)', day: 22, owner: 'manager', template: 'Trial · Fallback offer', description: 'If no confirmed continuation: present Package B / custom alternative and start the closure review. No free work resumes.' },
];
export const REPORT_METRICS = ['reach', 'impressions', 'engagement', 'followersChange', 'enquiries', 'adSpendUsd', 'costPerLead'] as const;

export interface ScheduledMilestone { key: string; label: string; dueDate: string; owner: MilestoneDef['owner']; template?: string; report?: boolean; description: string }
export function trialSchedule(start: string, defs: MilestoneDef[] = TRIAL_MILESTONES): ScheduledMilestone[] {
  return defs.map((m) => ({ key: m.key, label: m.label, dueDate: trialDay(start, m.day), owner: m.owner, template: m.template, report: m.report, description: m.description }));
}
/** Extra milestone created when the fallback offer is sent (configurable, proposed default 3 days). */
export const fallbackFinalCheck = (sentOn: string, days = 3): ScheduledMilestone => ({ key: 'fallback_final_check', label: `Final check (${days} days after fallback offer)`, dueDate: addDays(sentOn, days), owner: 'manager', template: 'Trial · Final notice', description: 'If still no response or an explicit decline, request closure approval and issue the final termination notice.' });

/** Default included deliverables: 4 promotional posts + 2 reels, spread over the two weeks. */
export interface Deliverable { id: string; kind: 'post' | 'reel'; title: string; dueDay: number; status: string; reelOption?: string; publishedUrl?: string; approvalEvidence?: string; contentItemId?: number }
export const DELIVERABLE_STATUSES = ['Brief', 'Draft', 'Internal review', 'Client approval', 'Scheduled', 'Published'] as const;
export const REEL_OPTIONS = ['AI-generated video', 'Client footage + AI voice-over', 'Client-recorded presenter video'] as const;
export const DEFAULT_DELIVERABLES: Deliverable[] = [
  { id: 'post-1', kind: 'post', title: 'Promotional post 1', dueDay: 3, status: 'Brief' },
  { id: 'post-2', kind: 'post', title: 'Promotional post 2', dueDay: 5, status: 'Brief' },
  { id: 'reel-1', kind: 'reel', title: 'Promotional reel 1', dueDay: 6, status: 'Brief' },
  { id: 'post-3', kind: 'post', title: 'Promotional post 3', dueDay: 9, status: 'Brief' },
  { id: 'post-4', kind: 'post', title: 'Promotional post 4', dueDay: 11, status: 'Brief' },
  { id: 'reel-2', kind: 'reel', title: 'Promotional reel 2', dueDay: 13, status: 'Brief' },
];

// ------------------------------------------------------------------ trial statuses
export const TRIAL_STATUSES = [
  'Pending start', 'Trial active', 'Trial completed', 'Decision pending', 'Paid agreement / payment pending', 'Paid active',
  'Fallback offer sent', 'Closure review', 'Closed - declined', 'Closed - no response',
] as const;
export type TrialStatus = (typeof TRIAL_STATUSES)[number];
export const CLOSED_TRIAL_STATUSES: readonly string[] = ['Paid active', 'Closed - declined', 'Closed - no response'];
export const PAYMENT_STATUSES = ['Not received', 'Submitted', 'Verified', 'Rejected'] as const;
export const MIN_TRIAL_AD_BUDGET_USD = 0;

/**
 * Time-driven status: the trial ends at the end of Day 14 whatever the client
 * says, and the decision period starts on Day 15. Manual statuses that come
 * later in the lifecycle are never moved backwards.
 */
export function effectiveTrialStatus(t: { status: string; startDate?: string | null }, today: string): string {
  if (!t.startDate) return t.status;
  if (t.status === 'Trial active' || t.status === 'Trial completed') {
    if (today >= trialDay(t.startDate, 15)) return 'Decision pending';
    if (today > trialDay(t.startDate, 14)) return 'Trial completed';
  }
  return t.status;
}

export interface ActivationFacts {
  status: string;
  agreementRef?: string | null;
  agreementSignedAt?: string | null;
  agreementFiles: number;
  paymentStatus?: string | null;
  verifiedUsd?: number | null;
  startDate?: string | null;
  salesOwnerId?: number | null;
  marketingOwnerId?: number | null;
  producerId?: number | null;
  financeReviewerId?: number | null;
  accountOwnership?: string | null;
  assetsReady?: boolean | null;
  activeTrials: number;
  capacity?: number | null;
  capacityOverride?: boolean | null;
}
/** Every unmet activation gate, in plain words. An empty list means the trial may start. */
export function activationBlockers(f: ActivationFacts): string[] {
  const out: string[] = [];
  if (f.status !== 'Pending start') out.push(`The trial is already "${f.status}".`);
  if (!f.agreementFiles) out.push('Upload the signed trial agreement.');
  if (!f.agreementRef?.trim() || !f.agreementSignedAt) out.push('Record the agreement reference and signature date.');
  if (f.paymentStatus !== 'Verified') out.push('Finance must verify the advertising budget.');
  if (!f.startDate) out.push('Confirm the official start date.');
  if (!f.salesOwnerId || !f.marketingOwnerId || !f.producerId || !f.financeReviewerId) out.push('Assign the sales owner, marketing owner, content producer and finance reviewer.');
  if (!f.accountOwnership) out.push('Record whether the Facebook/Instagram accounts are client-owned or designated company-owned trial resources.');
  if (!f.assetsReady) out.push('Confirm business details, branding, footage and authorised page access are collected.');
  if (f.capacity != null && f.activeTrials >= f.capacity && !f.capacityOverride) out.push(`Trial capacity (${f.capacity}) is full — add to the waiting list or record an authorised override.`);
  return out;
}

/** USD value of a recorded advertising payment (LKR needs the agreed exchange rate). */
export function paymentUsd(p: { currency?: string | null; amount?: number | null; fxRate?: number | null }): number | null {
  if (p.amount == null) return null;
  if (!p.currency || p.currency === 'USD') return p.amount;
  if (!p.fxRate || p.fxRate <= 0) return null;
  return Math.round((p.amount / p.fxRate) * 100) / 100;
}

export const CLOSURE_REASONS = ['Declined', 'No response', 'Budget', 'Chose a competitor', 'Not a good fit', 'Other'] as const;
