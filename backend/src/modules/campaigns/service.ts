/**
 * Campaign & trial services shared by the API router, the file-access check
 * and the background worker.
 */
import { contactKeys, followUpState, effectiveTrialStatus, nextContactAction, localDate, CLOSED_TRIAL_STATUSES, CLOSED_LEAD_STATUSES, ContactConfig, DEFAULT_CONTACT_CONFIG, trialDay, addDays } from '@dulan/domain';
import { prisma, Prisma, Tx, ymd, dateOnly } from '../../lib/core.js';
import { notify, usersWithPermission, audit } from '../../lib/services.js';
import { AuthUser, can, scope } from '../../middleware/auth.js';

export const TZ = 'Asia/Colombo';
export const todayLocal = () => localDate(new Date(), TZ);

/** Whether the user sees every trial (managers, finance) or only those they are assigned to. */
export function seesAllTrials(u: AuthUser): boolean {
  return scope(u, 'trials.manage') === 'all' || can(u, 'trials.verify_payment') || can(u, 'trials.close') || can(u, 'campaigns.manage');
}
/**
 * Campaign lock: a locked campaign is open only to super admins, its owner and
 * the users a super admin granted access. Prisma filter on SalesCampaign.
 */
export function campaignAccessWhere(u: AuthUser): Record<string, unknown> {
  if (u.isAdmin && u.kind !== 'CLIENT') return {};
  return { OR: [{ locked: false }, { ownerId: u.id }, { access: { some: { userId: u.id } } }] };
}
export async function canOpenCampaign(u: AuthUser, c: { id: number; locked: boolean; ownerId: number | null }): Promise<boolean> {
  if (!c.locked || (u.isAdmin && u.kind !== 'CLIENT') || c.ownerId === u.id) return true;
  return (await prisma.campaignAccess.count({ where: { campaignId: c.id, userId: u.id } })) > 0;
}

/** Prisma filter for the trials a user may see (never trials of a campaign locked to them). */
export function trialWhere(u: AuthUser): Record<string, unknown> {
  const lock = u.isAdmin ? [] : [{ campaign: campaignAccessWhere(u) }];
  if (seesAllTrials(u)) return lock.length ? { AND: lock } : {};
  return { AND: [...lock, { OR: [{ salesOwnerId: u.id }, { marketingOwnerId: u.id }, { producerId: u.id }, { financeReviewerId: u.id }, { lead: { ownerId: u.id } }] }] };
}
export async function canAccessTrial(u: AuthUser, id: number, write = false): Promise<boolean> {
  if (u.kind === 'CLIENT' || !can(u, 'campaigns.view')) return false;
  if (write && !can(u, 'trials.manage') && !can(u, 'trials.verify_payment')) return false;
  return !!(await prisma.trialEnrollment.findFirst({ where: { AND: [{ id }, trialWhere(u)] }, select: { id: true } }));
}

/** Likely duplicates across leads and clients by normalised phone/email and exact business name. */
export async function findDuplicates(b: { name: string; phone?: string | null; email?: string | null }) {
  const keys = contactKeys({ email: b.email || null, phone: b.phone });
  const email = keys.find((k) => k.startsWith('e:'))?.slice(2);
  const phone9 = keys.find((k) => k.startsWith('p:'))?.slice(2);
  const leadIds = new Set<number>();
  const clientIds = new Set<number>();
  if (phone9) {
    for (const r of await prisma.$queryRaw<{ id: number }[]>`SELECT id FROM leads WHERE phone IS NOT NULL AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 9) = ${phone9} LIMIT 20`) leadIds.add(Number(r.id));
    for (const r of await prisma.$queryRaw<{ id: number }[]>`SELECT id FROM clients WHERE phone IS NOT NULL AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 9) = ${phone9} LIMIT 20`) clientIds.add(Number(r.id));
  }
  const or: Prisma.LeadWhereInput[] = [{ name: b.name }];
  if (email) or.push({ email });
  for (const l of await prisma.lead.findMany({ where: { OR: or }, select: { id: true }, take: 20 })) leadIds.add(l.id);
  const cor: Prisma.ClientWhereInput[] = [{ name: b.name }];
  if (email) cor.push({ email });
  for (const cl of await prisma.client.findMany({ where: { OR: cor }, select: { id: true }, take: 20 })) clientIds.add(cl.id);
  const [leads, clients] = await Promise.all([
    prisma.lead.findMany({ where: { id: { in: [...leadIds] } }, select: { id: true, referenceNo: true, name: true, phone: true, email: true, campaignId: true, ownerId: true, owner: { select: { name: true } }, campaign: { select: { name: true } } } }),
    prisma.client.findMany({ where: { id: { in: [...clientIds] } }, select: { id: true, referenceNo: true, name: true, phone: true, email: true, status: true } }),
  ]);
  return { leads, clients };
}

export async function userNames(ids: (number | null | undefined)[]): Promise<Record<number, string>> {
  const list = [...new Set(ids.filter((x): x is number => !!x))];
  if (!list.length) return {};
  const rows = await prisma.user.findMany({ where: { id: { in: list } }, select: { id: true, name: true } });
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}

export function contactConfig(settings: unknown): ContactConfig {
  const c = (settings as { contact?: Partial<ContactConfig> } | null)?.contact ?? {};
  return { infoPackAfterDays: Number(c.infoPackAfterDays ?? DEFAULT_CONTACT_CONFIG.infoPackAfterDays), callAfterInfoPackDays: Number(c.callAfterInfoPackDays ?? DEFAULT_CONTACT_CONFIG.callAfterInfoPackDays) };
}

/** Persist the time-driven trial status (end of Day 14 → completed, Day 15 → decision pending). */
export async function syncTrialStatus(db: Tx | typeof prisma, t: { id: number; status: string; startDate: Date | null }, today = todayLocal()): Promise<string> {
  const next = effectiveTrialStatus({ status: t.status, startDate: ymd(t.startDate) }, today);
  if (next !== t.status) {
    await db.trialEnrollment.update({ where: { id: t.id }, data: { status: next } });
    await audit(db, null, 'trials.status_auto', 'trial', t.id, { from: t.status, to: next });
  }
  return next;
}

/** Person accountable for a milestone owner role on a trial. */
export async function milestoneRecipients(t: { salesOwnerId: number | null; marketingOwnerId: number | null; financeReviewerId: number | null; campaign: { ownerId: number | null } }, owner: string): Promise<number[]> {
  if (owner === 'sales') return [t.salesOwnerId].filter(Boolean) as number[];
  if (owner === 'marketing') return [t.marketingOwnerId].filter(Boolean) as number[];
  if (owner === 'finance') return [t.financeReviewerId].filter(Boolean) as number[];
  const managers = t.campaign.ownerId ? [t.campaign.ownerId] : await usersWithPermission('trials.close');
  return [...managers, t.salesOwnerId].filter(Boolean) as number[];
}

/**
 * Daily sweep for campaigns: keeps trial statuses current, reminds owners of
 * trial milestones due today or overdue, of overdue lead outreach and of
 * overdue training. Notifications are de-duplicated per day.
 */
export async function campaignSweep(): Promise<{ trials: number; milestones: number; leads: number; training: number }> {
  const today = todayLocal();
  const trials = await prisma.trialEnrollment.findMany({ where: { status: { notIn: [...CLOSED_TRIAL_STATUSES] } }, include: { campaign: { select: { ownerId: true } }, lead: { select: { name: true } } } });
  for (const t of trials) await syncTrialStatus(prisma, t, today);

  const due = await prisma.trialMilestone.findMany({ where: { status: 'Pending', dueDate: { lte: dateOnly(today) }, trial: { status: { notIn: [...CLOSED_TRIAL_STATUSES] } } }, include: { trial: { include: { campaign: { select: { ownerId: true } }, lead: { select: { name: true } } } } } });
  for (const m of due) {
    const overdue = ymd(m.dueDate)! < today;
    await notify({ userIds: await milestoneRecipients(m.trial, m.owner), type: overdue ? 'trial.milestone_overdue' : 'trial.milestone_due', title: `${overdue ? 'Overdue' : 'Due today'}: ${m.label}`, body: `${m.trial.lead.name} (${m.trial.referenceNo})`, entityType: 'trial', entityId: m.trialId, link: `/trials/${m.trialId}`, dedupeKey: `trial-ms-${m.id}-${today}` });
  }

  const leads = await prisma.lead.findMany({ where: { archived: false, campaignId: { not: null }, OR: [{ campaignStatus: null }, { campaignStatus: { notIn: [...CLOSED_LEAD_STATUSES, 'Trial enrolled', 'Won'] } }] }, include: { campaign: { select: { settings: true, kind: true } } }, take: 5000 });
  let leadReminders = 0;
  for (const l of leads) {
    // A passed follow-up date already has its own warning (leads/service.ts overdueFollowUpSweep).
    if (l.nextFollowUpAt && followUpState(l) === 'overdue') continue;
    const a = nextContactAction(l, new Date(), contactConfig(l.campaign?.settings));
    if (!a.overdue || !l.ownerId) continue;
    leadReminders++;
    await notify({ userIds: [l.ownerId], type: 'lead.followup_overdue', title: `Follow-up overdue: ${l.name}`, body: a.label, entityType: 'lead', entityId: l.id, link: `/campaigns/${l.campaignId}?tab=leads&lead=${l.id}`, dedupeKey: `lead-next-${l.id}-${today}` });
  }

  const late = await prisma.trainingEnrollment.findMany({ where: { status: { in: ['Assigned', 'In progress', 'Changes requested'] }, dueDate: { lt: dateOnly(today) } }, include: { program: { select: { title: true } } } });
  for (const e of late) await notify({ userIds: [e.userId, e.assignedById], type: 'training.overdue', title: `Training overdue: ${e.program.title}`, body: `Was due ${ymd(e.dueDate)}.`, entityType: 'training', entityId: e.id, link: `/training/${e.id}`, dedupeKey: `training-late-${e.id}-${today}` });

  return { trials: trials.length, milestones: due.length, leads: leadReminders, training: late.length };
}

export { trialDay, addDays };
