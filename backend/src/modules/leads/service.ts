/**
 * Lead rules shared by research, pipeline, campaigns, generic record editing
 * and the worker: overdue follow-ups, outreach records, assignment alerts and
 * the individual overdue emails.
 */
import {
  CommunicationMethod, CommunicationSummary, COMMUNICATION_LABELS, COMMUNICATION_REPEAT_MS, followUpState, followUpAnyTimeToday, overdueDuration, overdueFollowUpEmail, reminderNumber,
} from '@dulan/domain';
import { prisma, Tx, Prisma, badRequest, logger } from '../../lib/core.js';
import { activity, getSetting, notify, queueEmail } from '../../lib/services.js';
import { AuthUser, can } from '../../middleware/auth.js';
import { env } from '../../config/env.js';
import { userNames } from '../campaigns/service.js';

type Db = Tx | typeof prisma;

// ------------------------------------------------------------------ follow-ups
/** Prisma filter matching followUpState() === 'overdue'. A day without a time is due until the end of that day. */
export const overdueWhere = (now = new Date()): Prisma.LeadWhereInput => ({ nextFollowUpAt: { lte: now, not: followUpAnyTimeToday(now) } });
export const isOverdue = (l: { nextFollowUpAt: Date | null }, now = new Date()): boolean => followUpState(l, now) === 'overdue';

/** Local (Sri Lanka) date and time for texts. */
export const localDateTime = (d: Date) => new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Colombo' }).format(d);

/** Tell the responsible employee when somebody else schedules a follow-up for them. */
export async function notifyNewFollowUp(lead: { id: number; name: string; ownerId: number | null }, at: Date, actorId: number, db: Db = prisma): Promise<void> {
  if (!lead.ownerId || lead.ownerId === actorId) return;
  const when = at.getTime() % 86_400_000 === 0 ? at.toISOString().slice(0, 10) : localDateTime(at);
  await notify({ userIds: [lead.ownerId], type: 'lead.followup_new', title: `New follow-up: ${lead.name}`, body: `Scheduled for ${when}.`, entityType: 'lead', entityId: lead.id, link: `/sales/leads/${lead.id}`, dedupeKey: `lead-fu-new-${lead.id}-${lead.ownerId}-${at.getTime()}` }, db);
}

// ------------------------------------------------------------------ assignment
/** Assigning a lead without a salesperson and changing the salesperson are separate permissions. */
export const canAssignLeads = (u: AuthUser, current: number | null = null) => can(u, current ? 'leads.reassign' : 'leads.assign');

/** Notify the new owner and the previous owner (never the person who made the change). */
export async function notifyOwnerChange(lead: { id: number; name: string }, from: number | null, to: number | null, actor: { id: number; name: string }, detail: string, db: Db = prisma): Promise<void> {
  if (from === to) return;
  const base = { entityType: 'lead', entityId: lead.id };
  if (to && to !== actor.id) await notify({ ...base, userIds: [to], type: from ? 'lead.reassigned' : 'lead.assigned', title: `${from ? 'Lead reassigned to you' : 'Lead assigned to you'}: ${lead.name}`, body: detail || `By ${actor.name}.`, link: `/sales/leads/${lead.id}` }, db);
  if (from && from !== actor.id) {
    const name = to ? (await userNames([to]))[to] ?? 'another employee' : 'nobody (unassigned)';
    // No link: the previous owner may no longer be allowed to open the lead.
    await notify({ ...base, userIds: [from], type: 'lead.reassigned', title: `${lead.name} was reassigned to ${name}`, body: detail || `By ${actor.name}.` }, db);
  }
}

// ------------------------------------------------------------------ outreach records
const LOCK = { lead: (tx: Tx, id: number) => tx.$queryRaw`SELECT id FROM leads WHERE id = ${id} FOR UPDATE`, research: (tx: Tx, id: number) => tx.$queryRaw`SELECT id FROM lead_research WHERE id = ${id} FOR UPDATE` };

export interface CommunicationInput { method: CommunicationMethod; status: 'opened' | 'confirmed'; notes?: string | null; recipient?: string | null }
/**
 * Records one outreach action for a lead and/or its research. These are the
 * employee's own confirmations, not verified delivery. Emails go into the
 * existing email log; WhatsApp and contact forms into lead_communications.
 * The row lock makes repeated clicks return the first record.
 */
export async function recordCommunication(at: { leadId: number | null; researchId: number | null; campaignId: number | null }, u: AuthUser, b: CommunicationInput): Promise<{ id: number; duplicate: boolean }> {
  if (b.method === 'email' && b.status === 'opened') throw badRequest('Record an email after it was sent.');
  return prisma.$transaction(async (tx) => {
    if (at.leadId) await LOCK.lead(tx, at.leadId); else if (at.researchId) await LOCK.research(tx, at.researchId);
    const now = new Date();
    const where = at.leadId ? { leadId: at.leadId } : { researchId: at.researchId };
    const recent = { ...where, userId: u.id, createdAt: { gte: new Date(now.getTime() - COMMUNICATION_REPEAT_MS) } };
    const label = COMMUNICATION_LABELS[b.method];
    const log = (meta: object) => (at.leadId && b.status === 'confirmed' ? activity(tx, 'lead', at.leadId, u.id, `${label.sent}${b.notes ? `: ${b.notes}` : ''}`, b.method, meta) : undefined);
    if (b.method === 'email') {
      const dup = await tx.leadEmailActivity.findFirst({ where: recent, select: { id: true } });
      if (dup) return { id: dup.id, duplicate: true };
      const row = await tx.leadEmailActivity.create({ data: { leadId: at.leadId, researchId: at.researchId, userId: u.id, recipient: b.recipient || null, subject: 'Email sent (details not added)', sentAt: now, remarks: b.notes || null } });
      await log({ emailActivityId: row.id });
      return { id: row.id, duplicate: false };
    }
    const dup = await tx.leadCommunication.findFirst({ where: { ...recent, method: b.method, status: b.status }, select: { id: true } });
    if (dup) return { id: dup.id, duplicate: true };
    const row = await tx.leadCommunication.create({ data: { ...at, userId: u.id, method: b.method, status: b.status, sentAt: now, notes: b.notes || null } });
    await log({ communicationId: row.id });
    return { id: row.id, duplicate: false };
  });
}

const emptySummary = (): CommunicationSummary => ({ whatsapp: null, email: null, contact_form: null });
/** Latest confirmed outreach per method, for many leads or research records at once. */
export async function communicationSummaries(by: 'leadId' | 'researchId', ids: number[]): Promise<Map<number, CommunicationSummary>> {
  const out = new Map<number, CommunicationSummary>(ids.map((id) => [id, emptySummary()]));
  if (!ids.length) return out;
  const list = Prisma.join(ids);
  const col = by === 'leadId' ? Prisma.sql`leadId` : Prisma.sql`researchId`;
  const rows = await prisma.$queryRaw<{ id: number; method: CommunicationMethod; at: Date }[]>`
    SELECT ${col} AS id, method, MAX(sentAt) AS at FROM lead_communications WHERE status = 'confirmed' AND ${col} IN (${list}) GROUP BY ${col}, method
    UNION ALL SELECT ${col} AS id, 'email' AS method, MAX(sentAt) AS at FROM lead_email_activities WHERE ${col} IN (${list}) GROUP BY ${col}`;
  for (const r of rows) out.get(Number(r.id))![r.method] = new Date(r.at).toISOString();
  return out;
}

export interface CommunicationEntry { id: string; method: CommunicationMethod; status: string; at: Date; user: string | null; campaign: string | null; notes: string | null }
/** Complete outreach history (WhatsApp, email and contact form) of a lead or research record, newest first. */
export async function communicationHistory(where: { leadId: number } | { researchId: number }): Promise<CommunicationEntry[]> {
  const [rows, emails] = await Promise.all([
    prisma.leadCommunication.findMany({ where, orderBy: { sentAt: 'desc' }, take: 300 }),
    prisma.leadEmailActivity.findMany({ where, orderBy: { sentAt: 'desc' }, take: 300, select: { id: true, sentAt: true, userId: true, subject: true, recipient: true, replyStatus: true, remarks: true } }),
  ]);
  const [names, campaigns] = await Promise.all([
    userNames([...rows, ...emails].map((r) => r.userId)),
    prisma.salesCampaign.findMany({ where: { id: { in: rows.map((r) => r.campaignId).filter((x): x is number => !!x) } }, select: { id: true, name: true, locked: true } }),
  ]);
  const campaign = new Map(campaigns.map((c) => [c.id, c.locked ? 'Restricted campaign' : c.name]));
  return [
    ...rows.map((r) => ({ id: `c${r.id}`, method: r.method as CommunicationMethod, status: r.status, at: r.sentAt, user: r.userId ? names[r.userId] ?? null : null, campaign: r.campaignId ? campaign.get(r.campaignId) ?? null : null, notes: r.notes })),
    ...emails.map((e) => ({ id: `e${e.id}`, method: 'email' as const, status: 'confirmed', at: e.sentAt, user: e.userId ? names[e.userId] ?? null : null, campaign: null, notes: [e.recipient && `To ${e.recipient}`, e.subject, e.replyStatus, e.remarks].filter(Boolean).join(' · ') })),
  ].sort((a, b) => +b.at - +a.at);
}

// ------------------------------------------------------------------ overdue warnings
/** Emails queued per run, so a large backlog is spread out instead of hitting the mail server at once. */
const EMAILS_PER_RUN = 50;

/**
 * Every few minutes: one in-app warning and one email per overdue lead to its
 * responsible employee, repeated at the configured interval until the
 * follow-up is completed, cancelled or rescheduled. The key contains the lead,
 * the scheduled time, the owner and the reminder number, so repeated checks
 * and parallel workers never send the same warning twice.
 */
export async function overdueFollowUpSweep(now = new Date()): Promise<{ overdue: number; notified: number; emails: number }> {
  const number = async (key: string, fallback: number) => { const n = Number(await getSetting(key, String(fallback))); return Number.isFinite(n) && n >= 0 ? n : fallback; };
  const emailsOn = (await getSetting('sales.followups.overdueEmails', 'true')) !== 'false';
  const everyHours = Math.max(1, await number('sales.followups.reminderHours', 24));
  const max = await number('sales.followups.maxReminders', 0);
  const leads = await prisma.lead.findMany({
    where: { archived: false, stage: { isWon: false, isLost: false }, owner: { active: true }, ...overdueWhere(now) },
    select: { id: true, name: true, contactPerson: true, nextFollowUpAt: true, stage: { select: { name: true } }, owner: { select: { id: true, name: true, email: true } }, campaign: { select: { name: true } } },
    orderBy: { nextFollowUpAt: 'asc' },
  });
  const due = leads.map((l) => ({ ...l, at: l.nextFollowUpAt!, user: l.owner!, key: `lead-overdue-${l.id}-${Math.floor(l.nextFollowUpAt!.getTime() / 1000)}-${l.owner!.id}-${reminderNumber(l.nextFollowUpAt!, now, everyHours, max)}` }));
  const keys = due.map((d) => d.key);
  const [told, mailed] = await Promise.all([
    prisma.notification.findMany({ where: { dedupeKey: { in: keys } }, select: { dedupeKey: true } }),
    emailsOn ? prisma.emailOutbox.findMany({ where: { eventKey: { in: keys } }, select: { eventKey: true } }) : [],
  ]);
  const hasNotice = new Set(told.map((x) => x.dedupeKey)), hasEmail = new Set(mailed.map((x) => x.eventKey));
  let notified = 0, emails = 0;
  for (const d of due) {
    // One bad record must not stop the warnings for the others.
    try {
      if (!hasNotice.has(d.key)) {
        await notify({ userIds: [d.user.id], type: 'lead.followup_overdue', title: `Overdue follow-up: ${d.name}`, body: `Overdue by ${overdueDuration(d.at, now)}. Complete, cancel or reschedule it.`, entityType: 'lead', entityId: d.id, link: `/sales/leads/${d.id}`, dedupeKey: d.key, noEmail: true });
        notified++;
      }
      if (emailsOn && !hasEmail.has(d.key) && emails < EMAILS_PER_RUN) {
        const m = overdueFollowUpEmail({ employee: d.user.name, businessName: d.name, contactPerson: d.contactPerson, campaign: d.campaign?.name, followUpAt: d.at, status: d.stage.name, url: `${env.APP_ORIGIN.split(',')[0]!.trim()}/sales/leads/${d.id}` }, now);
        await queueEmail(prisma, d.key, d.user.email, m.subject, m.body, { leadId: d.id, followUpAt: d.at });
        emails++;
      }
    } catch (e) { logger.error({ leadId: d.id, err: (e as Error).message }, 'Overdue follow-up warning failed'); }
  }
  return { overdue: due.length, notified, emails };
}

/** Why a queued overdue warning should no longer be sent, or null when it still applies. */
export async function staleOverdueEmail(m: { leadId: number | null; followUpAt: Date | null; recipient: string }): Promise<string | null> {
  if (!m.leadId || !m.followUpAt) return null;
  const l = await prisma.lead.findUnique({ where: { id: m.leadId }, select: { archived: true, nextFollowUpAt: true, stage: { select: { isWon: true, isLost: true } }, owner: { select: { email: true, active: true } } } });
  if (!l || l.archived || l.stage.isWon || l.stage.isLost) return 'The lead is closed.';
  if (l.nextFollowUpAt?.getTime() !== m.followUpAt.getTime()) return 'The follow-up was completed, cancelled or rescheduled.';
  if (!l.owner?.active || l.owner.email !== m.recipient) return 'The lead was reassigned.';
  return null;
}
