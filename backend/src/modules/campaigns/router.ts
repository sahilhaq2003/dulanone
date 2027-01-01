/**
 * Sales campaigns and the 14-Day Free Digital Marketing Trial.
 *
 * One Campaigns module: campaign list → selected campaign (overview, leads,
 * trials, packages & scripts, calendar, settings). It reuses the existing
 * leads, clients, meetings, sales calls, projects/tasks, subscriptions,
 * invoices, files, notifications and audit log — no parallel client or
 * accounting records. Every state change is validated server-side, logged on
 * the lead/client timeline and written to the audit log.
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  isMainStage, REFERENCE_PREFIXES, LEAD_CAMPAIGN_STATUSES, CLOSED_LEAD_STATUSES, leadStatusNeedsReason, nextContactAction, campaignAcceptsIntake,
  trialDay, decisionDeadline, trialSchedule, fallbackFinalCheck, activationBlockers, paymentUsd, MIN_TRIAL_AD_BUDGET_USD, DEFAULT_DELIVERABLES, DELIVERABLE_STATUSES, REEL_OPTIONS,
  followUpAnyTimeToday, CLOSED_TRIAL_STATUSES, CLOSURE_REASONS, REPORT_METRICS, effectiveTrialStatus, addDays, Deliverable,
} from '@dulan/domain';
import { prisma, route, intParam, notFound, badRequest, conflict, forbidden, unprocessable, dateOnly, ymd, Prisma, AppError } from '../../lib/core.js';
import { audit, activity, nextNumber, notify, usersWithPermission } from '../../lib/services.js';
import { currentUser, can, assertCan, staffOnly, scope, AuthUser } from '../../middleware/auth.js';
import { resourceDef, scopeWhere } from '../resources/router.js';
import { createProject } from '../projects/service.js';
import { notifyOwnerChange } from '../leads/service.js';
import { awardWin, recordAssignment, recordStageChange, reopenStage, startLead, syncFollowUp } from '../sales/service.js';
import { findDuplicates, todayLocal, trialWhere, seesAllTrials, userNames, contactConfig, syncTrialStatus, campaignAccessWhere, canOpenCampaign } from './service.js';

export const campaignsRouter = Router();
campaignsRouter.use(['/campaigns', '/campaign-leads', '/trials', '/campaign-proposals'], staffOnly);
const leadDef = resourceDef('leads');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.string().regex(/^\d+(\.\d{1,2})?$/);
const TRIAL_PREFIX = 'DP-TRL';

const LEAD_SELECT = {
  id: true, referenceNo: true, name: true, contactPerson: true, phone: true, email: true, source: true, salesTrack: true, campaignId: true, campaignStatus: true, statusReason: true,
  ownerId: true, budget: true, businessType: true, jobTitle: true, marketingGoal: true, screeningNotes: true, metaLeadId: true, intakeData: true, industryId: true, clientId: true,
  introSentAt: true, infoPackSentAt: true, respondedAt: true, callBookedAt: true, lastCallAt: true, lastCallOutcome: true, nextFollowUpAt: true, createdAt: true, updatedAt: true,
  trial: { select: { id: true, status: true, referenceNo: true } },
} satisfies Prisma.LeadSelect;

/** Pipeline stage that mirrors a campaign status, so the Sales Pipeline board stays consistent. */
const STAGE_FOR_STATUS: Record<string, string> = {
  New: 'new', 'Contact requested': 'contacted', 'Information sent': 'awaiting_response', 'Call booked': 'meeting', Qualified: 'interested',
  'Awaiting agreement / payment': 'agreement_pending', 'Ready to start': 'free_trial', 'Trial enrolled': 'free_trial', Won: 'won', 'Not interested': 'not_interested', Disqualified: 'lost',
};
/** Outreach statuses describe campaign progress only. They never move a lead through New, Contacted or the follow-up stages, which need call evidence. */
const OUTREACH_STATUSES = ['New', 'Contact requested', 'Information sent', 'Call booked', 'Qualified'];
async function stageFor(tx: Prisma.TransactionClient, status: string, lead?: { id: number; stageId: number; legacyContact: boolean }): Promise<number | undefined> {
  const key = STAGE_FOR_STATUS[status];
  if (!key) return undefined;
  if (lead && OUTREACH_STATUSES.includes(status)) {
    const current = await tx.pipelineStage.findUnique({ where: { id: lead.stageId } });
    if (current?.isLost) return (await reopenStage(tx, lead)).id;
    if (!current || isMainStage(current.key) || isMainStage(key)) return undefined;
  }
  return (await tx.pipelineStage.findFirst({ where: { key } }))?.id;
}

const LOCKED_MSG = 'This campaign is locked. Ask a super admin for access.';
async function loadCampaign(u: AuthUser, id: number) {
  const c = await prisma.salesCampaign.findUnique({ where: { id } });
  if (!c) throw notFound('Campaign not found.');
  if (!(await canOpenCampaign(u, c))) throw forbidden(LOCKED_MSG);
  return c;
}
async function loadLead(u: AuthUser, id: number, perm = 'leads.view') {
  const lead = await prisma.lead.findFirst({ where: { AND: [{ id }, scopeWhere(leadDef, u, perm)] }, include: { campaign: true } });
  if (!lead) throw notFound();
  if (!lead.campaignId || !lead.campaign) throw badRequest('This lead is not part of a campaign.');
  if (!(await canOpenCampaign(u, lead.campaign))) throw forbidden(LOCKED_MSG);
  return lead as typeof lead & { campaign: NonNullable<typeof lead.campaign> };
}
async function loadTrial(u: AuthUser, id: number) {
  const t = await prisma.trialEnrollment.findFirst({ where: { AND: [{ id }, trialWhere(u)] }, include: { campaign: true, lead: true, client: true, milestones: { orderBy: [{ dueDate: 'asc' }, { id: 'asc' }] } } });
  if (!t) throw notFound('Trial not found.');
  return t;
}
/** trials.manage with 'own' scope may act only on trials they own. */
function assertTrialManage(u: AuthUser, t: { salesOwnerId: number | null; marketingOwnerId: number | null; producerId: number | null; lead: { ownerId: number | null } }) {
  const s = scope(u, 'trials.manage');
  if (!s) throw forbidden();
  if (s === 'all') return;
  if (![t.salesOwnerId, t.marketingOwnerId, t.producerId, t.lead.ownerId].includes(u.id)) throw forbidden('Only the trial’s owners can change it.');
}
const withNext = <T extends Parameters<typeof nextContactAction>[0]>(l: T, settings: unknown) => ({ ...l, next: nextContactAction(l, new Date(), contactConfig(settings)) });
const uniq = <T,>(a: T[]) => [...new Set(a)];

// ------------------------------------------------------------------ campaigns
campaignsRouter.get('/campaigns', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'campaigns.view');
  const campaigns = await prisma.salesCampaign.findMany({ where: { AND: [req.query.archived === 'true' ? {} : { status: { not: 'Archived' } }, campaignAccessWhere(u)] }, orderBy: [{ status: 'asc' }, { startDate: 'desc' }] });
  const leadScope = scopeWhere(leadDef, u);
  const [leadCounts, trialCounts, paid] = await Promise.all([
    prisma.lead.groupBy({ by: ['campaignId'], where: { AND: [leadScope, { archived: false, campaignId: { in: campaigns.map((c) => c.id) } }] }, _count: { _all: true } }),
    prisma.trialEnrollment.groupBy({ by: ['campaignId', 'status'], where: { AND: [trialWhere(u), { campaignId: { in: campaigns.map((c) => c.id) } }] }, _count: { _all: true } }),
    prisma.trialEnrollment.groupBy({ by: ['campaignId'], where: { AND: [trialWhere(u), { status: 'Paid active' }] }, _sum: { conversionFee: true } }),
  ]);
  const names = await userNames(campaigns.map((c) => c.ownerId));
  res.json({
    data: campaigns.map((c) => {
      const t = trialCounts.filter((x) => x.campaignId === c.id);
      const count = (s: string[]) => t.filter((x) => s.includes(x.status)).reduce((a, x) => a + x._count._all, 0);
      return {
        ...c, ownerName: c.ownerId ? names[c.ownerId] : null, canManageAccess: u.isAdmin, acceptsIntake: campaignAcceptsIntake({ status: c.status, startDate: ymd(c.startDate), endDate: ymd(c.endDate) }, todayLocal()),
        kpis: { leads: leadCounts.find((x) => x.campaignId === c.id)?._count._all ?? 0, activeTrials: count(['Trial active']), decisionPending: count(['Trial completed', 'Decision pending', 'Paid agreement / payment pending']), paid: count(['Paid active']), revenue: String(paid.find((x) => x.campaignId === c.id)?._sum.conversionFee ?? 0) },
      };
    }),
  });
}));

campaignsRouter.get('/campaigns/:id/overview', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'campaigns.view');
  const c = await loadCampaign(u, intParam(req.params.id));
  const today = todayLocal();
  const leads = await prisma.lead.findMany({ where: { AND: [scopeWhere(leadDef, u), { campaignId: c.id, archived: false }] }, select: { ...LEAD_SELECT, trial: false } });
  const trials = await prisma.trialEnrollment.findMany({ where: { AND: [trialWhere(u), { campaignId: c.id }] }, select: { id: true, status: true, startDate: true, paymentStatus: true, conversionGroup: true, conversionFee: true, closureReason: true, salesOwnerId: true } });
  const withStatus = trials.map((t) => ({ ...t, status: effectiveTrialStatus({ status: t.status, startDate: ymd(t.startDate) }, today) }));
  const overdueMilestones = await prisma.trialMilestone.count({ where: { status: 'Pending', dueDate: { lt: dateOnly(today) }, trial: { AND: [trialWhere(u), { campaignId: c.id, status: { notIn: [...CLOSED_TRIAL_STATUSES] } }] } } });
  const byStatus: Record<string, number> = {};
  for (const l of leads) byStatus[l.campaignStatus ?? 'New'] = (byStatus[l.campaignStatus ?? 'New'] ?? 0) + 1;
  const trialsBy: Record<string, number> = {};
  for (const t of withStatus) trialsBy[t.status] = (trialsBy[t.status] ?? 0) + 1;
  const closure: Record<string, number> = {};
  for (const t of withStatus.filter((x) => x.status.startsWith('Closed'))) closure[t.closureReason ?? 'Unspecified'] = (closure[t.closureReason ?? 'Unspecified'] ?? 0) + 1;
  const cfg = contactConfig(c.settings);
  const overdueActions = leads.filter((l) => nextContactAction(l, new Date(), cfg).overdue).length;
  const paid = withStatus.filter((t) => t.status === 'Paid active');
  // Workload per owner (leads open + active trials).
  const owners = await userNames([...leads.map((l) => l.ownerId), ...trials.map((t) => t.salesOwnerId)]);
  const workload = Object.entries(owners).map(([id, name]) => ({
    userId: Number(id), name,
    openLeads: leads.filter((l) => l.ownerId === Number(id) && !CLOSED_LEAD_STATUSES.includes(l.campaignStatus ?? '') && !['Won', 'Trial enrolled'].includes(l.campaignStatus ?? '')).length,
    overdue: leads.filter((l) => l.ownerId === Number(id) && nextContactAction(l, new Date(), cfg).overdue).length,
    activeTrials: withStatus.filter((t) => t.salesOwnerId === Number(id) && t.status === 'Trial active').length,
  })).sort((a, b) => b.openLeads - a.openLeads);
  res.json({
    data: {
      campaign: { ...c, canManageAccess: u.isAdmin, canManageProposals: canManageProposals(u), acceptsIntake: campaignAcceptsIntake({ status: c.status, startDate: ymd(c.startDate), endDate: ymd(c.endDate) }, today) },
      kpis: {
        leads: leads.length, responded: leads.filter((l) => l.respondedAt || l.callBookedAt || l.lastCallOutcome === 'Answered' || l.lastCallOutcome === 'Interested').length,
        disqualified: byStatus.Disqualified ?? 0, notInterested: byStatus['Not interested'] ?? 0, waitingList: byStatus['Waiting list'] ?? 0, qualified: (byStatus.Qualified ?? 0) + (byStatus['Awaiting agreement / payment'] ?? 0) + (byStatus['Ready to start'] ?? 0),
        overdueActions, pendingStart: trialsBy['Pending start'] ?? 0, pendingPayments: trials.filter((t) => t.paymentStatus === 'Submitted').length, activeTrials: trialsBy['Trial active'] ?? 0,
        decisionPending: (trialsBy['Trial completed'] ?? 0) + (trialsBy['Decision pending'] ?? 0), paymentPending: trialsBy['Paid agreement / payment pending'] ?? 0,
        conversionsA: paid.filter((t) => t.conversionGroup === 'A').length, conversionsB: paid.filter((t) => t.conversionGroup === 'B').length,
        revenue: String(paid.reduce((a, t) => a + Number(t.conversionFee ?? 0), 0)), overdueMilestones, capacity: c.trialCapacity, closed: withStatus.filter((t) => t.status.startsWith('Closed')).length,
      },
      leadsByStatus: LEAD_CAMPAIGN_STATUSES.map((s) => ({ status: s, count: byStatus[s] ?? 0 })),
      trialsByStatus: Object.entries(trialsBy).map(([status, count]) => ({ status, count })),
      closureReasons: Object.entries(closure).map(([reason, count]) => ({ reason, count })),
      workload,
    },
  });
}));

campaignsRouter.put('/campaigns/:id/packages', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'campaigns.manage');
  const c = await loadCampaign(u, intParam(req.params.id));
  const items = z.array(z.object({ packageId: z.number().int().positive(), offerGroup: z.enum(['A', 'B']).nullish() })).max(60).parse(req.body.items);
  await prisma.$transaction(async (tx) => {
    await tx.campaignPackage.deleteMany({ where: { campaignId: c.id } });
    for (const [i, it] of uniq(items.map((x) => x.packageId)).map((pid) => items.find((x) => x.packageId === pid)!).entries()) await tx.campaignPackage.create({ data: { campaignId: c.id, packageId: it.packageId, offerGroup: it.offerGroup ?? null, position: i } });
    await audit(tx, u.id, 'campaigns.packages', 'sales-campaigns', c.id, items, req.ip);
  });
  res.json({ ok: true });
}));

/** Packages, templates and add-ons a sales rep needs for this campaign (read-only for reps). */
campaignsRouter.get('/campaigns/:id/resources', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'campaigns.view');
  const c = await loadCampaign(u, intParam(req.params.id));
  const links = await prisma.campaignPackage.findMany({ where: { campaignId: c.id }, orderBy: { position: 'asc' } });
  const packages = await prisma.servicePackage.findMany({ where: { id: { in: links.map((l) => l.packageId) } } });
  const templates = await prisma.messageTemplate.findMany({ where: { active: true, category: c.kind === 'trial' ? { in: ['trial', 'sales'] } : { in: ['sales', 'general'] } }, orderBy: [{ category: 'asc' }, { id: 'asc' }] });
  const program = await prisma.trainingProgram.findFirst({ where: { status: 'Active' }, orderBy: { id: 'asc' }, select: { id: true, title: true } });
  res.json({
    data: {
      packages: links.map((l) => ({ ...packages.find((p) => p.id === l.packageId), offerGroup: l.offerGroup })).filter((p) => p.id),
      templates, addOns: String((c.settings as { addOns?: string } | null)?.addOns ?? '').split('\n').filter(Boolean), training: program,
    },
  });
}));

// ------------------------------------------------------------------ campaign leads
campaignsRouter.get('/campaigns/:id/leads', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'campaigns.view');
  const c = await loadCampaign(u, intParam(req.params.id));
  const q = z.object({ status: z.string().max(40).optional(), owner: z.string().optional(), q: z.string().max(80).optional(), track: z.enum(['inbound', 'outbound']).optional() }).parse(req.query);
  const where: Prisma.LeadWhereInput[] = [scopeWhere(leadDef, u) as Prisma.LeadWhereInput, { campaignId: c.id, archived: false }];
  if (q.status) where.push(q.status === 'New' ? { OR: [{ campaignStatus: 'New' }, { campaignStatus: null }] } : { campaignStatus: q.status });
  if (q.owner === 'me') where.push({ ownerId: u.id });
  else if (q.owner === 'none') where.push({ ownerId: null });
  else if (q.owner) where.push({ ownerId: Number(q.owner) });
  if (q.track) where.push({ salesTrack: q.track });
  if (q.q) where.push({ OR: [{ name: { contains: q.q } }, { contactPerson: { contains: q.q } }, { phone: { contains: q.q } }, { email: { contains: q.q } }, { referenceNo: { contains: q.q } }] });
  const rows = await prisma.lead.findMany({ where: { AND: where }, select: LEAD_SELECT, orderBy: { createdAt: 'desc' }, take: 1000 });
  const names = await userNames(rows.map((r) => r.ownerId));
  const out = rows.map((r) => ({ ...withNext(r, c.settings), ownerName: r.ownerId ? names[r.ownerId] : null }));
  // Overdue first, then by due time.
  out.sort((a, b) => Number(b.next.overdue) - Number(a.next.overdue) || (a.next.dueAt ? +a.next.dueAt : Infinity) - (b.next.dueAt ? +b.next.dueAt : Infinity));
  res.json({ data: out });
}));

const intakeSchema = z.object({
  name: z.string().trim().min(2).max(190), contactPerson: z.string().trim().max(190).nullish(), phone: z.string().trim().max(40).nullish(), email: z.string().trim().email().max(190).nullish().or(z.literal('')),
  jobTitle: z.string().max(120).nullish(), businessType: z.string().max(120).nullish(), marketingGoal: z.string().max(4000).nullish(), budget: money.nullish().or(z.literal('')),
  industryId: z.number().int().positive().nullish(), salesTrack: z.enum(['inbound', 'outbound']).default('inbound'),
  source: z.enum(['Facebook', 'Instagram', 'Website', 'Referral', 'Cold call', 'WhatsApp', 'Event', 'Import', 'Other']).nullish(),
  metaLeadId: z.string().trim().max(80).nullish(), screeningNotes: z.string().max(4000).nullish(), ownerId: z.number().int().positive().nullish(),
  intakeData: z.record(z.string().max(120), z.string().max(2000)).nullish(),
  linkLeadId: z.number().int().positive().nullish(), linkClientId: z.number().int().positive().nullish(), ignoreDuplicates: z.boolean().optional(),
});

export { findDuplicates };

campaignsRouter.post('/campaigns/:id/leads/check', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'leads.create');
  const b = z.object({ name: z.string().max(190).default(''), phone: z.string().max(40).nullish(), email: z.string().max(190).nullish() }).parse(req.body);
  res.json({ data: await findDuplicates(b) });
}));

campaignsRouter.post('/campaigns/:id/leads', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'leads.create');
  const c = await loadCampaign(u, intParam(req.params.id));
  const b = intakeSchema.parse(req.body);
  if (!campaignAcceptsIntake({ status: c.status, startDate: ymd(c.startDate), endDate: ymd(c.endDate) }, todayLocal()) && !can(u, 'campaigns.manage')) throw unprocessable(`“${c.name}” is not accepting new leads (status ${c.status}${c.endDate ? `, ended ${ymd(c.endDate)}` : ''}). Existing leads and trials remain actionable.`);
  const ownerId = b.ownerId ?? u.id;
  if (ownerId !== u.id && !can(u, 'campaigns.manage') && !can(u, 'sales.deals.manage')) throw forbidden('Only managers can assign leads to someone else.');

  // Idempotent Meta import: the Meta lead ID identifies the application.
  if (b.metaLeadId) {
    const existing = await prisma.lead.findUnique({ where: { metaLeadId: b.metaLeadId }, select: { id: true, referenceNo: true, campaignId: true } });
    if (existing) { res.status(200).json({ data: existing, duplicate: true, message: `Meta lead ${b.metaLeadId} was already imported as ${existing.referenceNo}.` }); return; }
  }

  // Link to an existing lead instead of duplicating it.
  if (b.linkLeadId) {
    const existing = await prisma.lead.findUnique({ where: { id: b.linkLeadId } });
    if (!existing) throw notFound('Lead to link not found.');
    const history = Array.isArray((existing.intakeData as Record<string, unknown> | null)?.campaignHistory) ? ((existing.intakeData as Record<string, unknown>).campaignHistory as unknown[]) : [];
    const updated = await prisma.$transaction(async (tx) => {
      const r = await tx.lead.update({
        where: { id: existing.id },
        data: {
          campaignId: c.id, campaignStatus: existing.campaignId === c.id ? existing.campaignStatus : existing.campaignStatus && !CLOSED_LEAD_STATUSES.includes(existing.campaignStatus) ? existing.campaignStatus : 'New',
          salesTrack: existing.salesTrack ?? b.salesTrack, metaLeadId: existing.metaLeadId ?? b.metaLeadId ?? undefined, screeningNotes: [existing.screeningNotes, b.screeningNotes].filter(Boolean).join('\n\n') || null,
          intakeData: { ...((existing.intakeData as object | null) ?? {}), ...(b.intakeData ?? {}), campaignHistory: [...history, { campaignId: existing.campaignId, linkedTo: c.id, at: new Date().toISOString(), by: u.id }] } as Prisma.InputJsonValue,
        },
      });
      await activity(tx, 'lead', existing.id, u.id, `Linked to campaign “${c.name}” (duplicate application — existing record kept)`, 'campaign');
      await audit(tx, u.id, 'campaigns.lead_linked', 'leads', existing.id, { campaignId: c.id, previousCampaignId: existing.campaignId }, req.ip);
      return r;
    });
    if (existing.ownerId && existing.ownerId !== u.id) await notify({ userIds: [existing.ownerId], type: 'lead.duplicate', title: `Your lead applied again: ${existing.name}`, body: `Linked to ${c.name} by ${u.name}. Check ownership with your manager if needed.`, entityType: 'lead', entityId: existing.id, link: `/campaigns/${c.id}?tab=leads&lead=${existing.id}` });
    res.status(200).json({ data: updated, linked: true });
    return;
  }

  if (!b.ignoreDuplicates || !can(u, 'campaigns.manage')) {
    const dup = await findDuplicates(b);
    const clientMatch = b.linkClientId ? dup.clients.filter((x) => x.id !== b.linkClientId) : dup.clients;
    if (dup.leads.length || clientMatch.length) throw conflict('Possible duplicate: a lead or client with the same phone, email or business name already exists. Link to it instead of creating a new record.');
  }
  const created = await prisma.$transaction(async (tx) => {
    const stage = (await tx.pipelineStage.findFirst({ where: { key: 'new' } })) ?? (await tx.pipelineStage.findFirst({ orderBy: { position: 'asc' } }));
    if (!stage) throw badRequest('Set up pipeline stages first.');
    const lead = await tx.lead.create({
      data: {
        referenceNo: await nextNumber(tx, 'lead', REFERENCE_PREFIXES.lead), name: b.name, contactPerson: b.contactPerson || null, phone: b.phone || null, email: b.email || null,
        jobTitle: b.jobTitle || null, businessType: b.businessType || null, marketingGoal: b.marketingGoal || null, budget: b.budget || null, industryId: b.industryId ?? null,
        source: b.source ?? (b.metaLeadId ? 'Facebook' : b.salesTrack === 'outbound' ? 'Cold call' : 'Other'), salesTrack: b.salesTrack, metaLeadId: b.metaLeadId || null,
        screeningNotes: b.screeningNotes || null, intakeData: (b.intakeData ?? undefined) as Prisma.InputJsonValue | undefined, ownerId, createdById: u.id, stageId: stage.id, campaignId: c.id, campaignStatus: 'New',
        clientId: b.linkClientId ?? null, nextFollowUpAt: followUpAnyTimeToday(),
      },
    });
    await activity(tx, 'lead', lead.id, u.id, `Admitted to campaign “${c.name}” (${b.salesTrack})${b.screeningNotes ? ` — screening: ${b.screeningNotes}` : ''}`, 'campaign');
    await startLead(tx, lead, u.id, 'campaign');
    await audit(tx, u.id, 'campaigns.lead_created', 'leads', lead.id, { campaignId: c.id, ownerId }, req.ip);
    return lead;
  });
  await notify({ userIds: [ownerId].filter((x) => x !== u.id), type: 'lead.assigned', title: `New ${b.salesTrack} lead: ${created.name}`, body: c.kind === 'trial' ? 'Send the WhatsApp introduction now and log it.' : 'Make first contact and log it.', entityType: 'lead', entityId: created.id, link: `/campaigns/${c.id}?tab=leads&lead=${created.id}` });
  res.status(201).json({ data: created });
}));

const contactSchema = z.object({
  event: z.enum(['intro_sent', 'info_pack_sent', 'response', 'call', 'call_booked', 'note']),
  outcome: z.enum(['Answered', 'No answer', 'Reschedule', 'Declined', 'Interested']).optional(),
  at: z.string().datetime({ offset: true }).optional(), callAt: z.string().datetime({ offset: true }).optional(), channel: z.enum(['whatsapp', 'email', 'phone', 'linkedin']).optional(),
  notes: z.string().max(4000).optional(),
});
const CALL_OUTCOME: Record<string, string> = { Answered: 'Connected', 'No answer': 'No answer', Reschedule: 'Follow-up', Declined: 'Not interested', Interested: 'Interested' };

campaignsRouter.post('/campaign-leads/:id/contact', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await loadLead(u, intParam(req.params.id), 'leads.edit');
  const b = contactSchema.parse(req.body);
  const at = b.at ? new Date(b.at) : new Date();
  if (at.getTime() > Date.now() + 5 * 60_000) throw badRequest('A contact cannot be logged in the future. Use “Book call” for upcoming calls.');
  const closed = CLOSED_LEAD_STATUSES.includes(lead.campaignStatus ?? '');
  if (closed && !['response', 'note'].includes(b.event)) throw unprocessable(`The lead is “${lead.campaignStatus}”. Outreach has stopped — ask a manager to reopen it if the client replied.`);
  const data: Prisma.LeadUpdateInput = {};
  let status = lead.campaignStatus ?? 'New';
  let text = '';
  switch (b.event) {
    case 'intro_sent':
      data.introSentAt = at; if (status === 'New') status = 'Contact requested'; text = 'WhatsApp introduction sent'; break;
    case 'info_pack_sent':
      if (!lead.introSentAt) data.introSentAt = at;
      data.infoPackSentAt = at; if (['New', 'Contact requested'].includes(status)) status = 'Information sent'; text = 'Information pack sent (trial structure, Package A, proof of work, call invitation)'; break;
    case 'response':
      data.respondedAt = at; text = closed ? `Client replied after being marked “${lead.campaignStatus}” — manager may reopen` : 'Client replied — no-response sequence stopped'; break;
    case 'call_booked': {
      if (!b.callAt) throw badRequest('Choose the call date and time.');
      const callAt = new Date(b.callAt);
      data.callBookedAt = callAt; data.respondedAt = lead.respondedAt ?? at; data.nextFollowUpAt = callAt; status = ['Qualified', 'Awaiting agreement / payment', 'Ready to start'].includes(status) ? status : 'Call booked';
      text = `Call booked for ${callAt.toISOString()}`; break;
    }
    case 'call': {
      if (!b.outcome) throw badRequest('Record the call outcome.');
      data.lastCallAt = at; data.lastCallOutcome = b.outcome;
      if (b.outcome !== 'No answer') data.respondedAt = lead.respondedAt ?? at;
      if (b.outcome === 'Reschedule') { if (!b.callAt) throw badRequest('Choose the rescheduled call time.'); data.callBookedAt = new Date(b.callAt); data.nextFollowUpAt = new Date(b.callAt); status = 'Call booked'; }
      else data.callBookedAt = null;
      if (b.outcome === 'Declined') { if (!b.notes?.trim()) throw badRequest('Record why the client declined.'); status = 'Not interested'; data.statusReason = b.notes; }
      if (b.outcome === 'Interested' && !['Awaiting agreement / payment', 'Ready to start'].includes(status)) status = 'Qualified';
      text = `Call — ${b.outcome}`; break;
    }
    case 'note': if (!b.notes?.trim()) throw badRequest('Write the note.'); text = 'Note'; break;
  }
  data.campaignStatus = status;
  const after = { ...lead, ...data } as Parameters<typeof nextContactAction>[0];
  const next = nextContactAction({ ...after, campaignStatus: status }, new Date(), contactConfig(lead.campaign.settings));
  // A note never changes the follow-up. A next step that is already possible but not late is due any time today.
  if (data.nextFollowUpAt === undefined && b.event !== 'note') data.nextFollowUpAt = next.dueAt && next.dueAt <= new Date() && !next.overdue ? followUpAnyTimeToday() : next.dueAt;
  const updated = await prisma.$transaction(async (tx) => {
    if (status !== lead.campaignStatus) { const sid = await stageFor(tx, status, lead); if (sid) data.stage = { connect: { id: sid } }; if (status === 'Not interested') { data.lostReason = b.notes; data.lostAt = dateOnly(todayLocal()); } }
    const r = await tx.lead.update({ where: { id: lead.id }, data });
    await recordStageChange(tx, { leadId: lead.id, from: lead.stageId, to: r.stageId, userId: u.id, source: 'campaign', reason: b.notes });
    await syncFollowUp(tx, lead.id, u.id);
    await activity(tx, 'lead', lead.id, u.id, `${text}${b.notes ? `: ${b.notes}` : ''}`, b.event === 'call' ? 'call' : b.channel === 'email' ? 'email' : b.event === 'note' ? 'note' : 'whatsapp', { event: b.event, outcome: b.outcome });
    if (['intro_sent', 'info_pack_sent'].includes(b.event) && b.channel !== 'email') await tx.leadCommunication.create({ data: { leadId: lead.id, researchId: null, campaignId: lead.campaignId, userId: u.id, method: 'whatsapp', status: 'confirmed', sentAt: at, notes: text } });
    if (b.event === 'call') await tx.salesCall.create({ data: { leadId: lead.id, userId: u.id, callAt: at, outcome: CALL_OUTCOME[b.outcome!], notes: b.notes ?? null } });
    if (b.event === 'call_booked' || (b.event === 'call' && b.outcome === 'Reschedule')) {
      const startAt = new Date(b.callAt!);
      await tx.meeting.create({ data: { title: `Call: ${lead.name}`, leadId: lead.id, clientId: lead.clientId, organizerId: lead.ownerId ?? u.id, startAt, endAt: new Date(startAt.getTime() + 30 * 60_000), location: lead.phone ?? undefined, notes: b.notes ?? null } });
    }
    await audit(tx, u.id, `campaigns.contact.${b.event}`, 'leads', lead.id, { outcome: b.outcome, status }, req.ip);
    return r;
  });
  res.json({ data: { ...updated, next } });
}));

campaignsRouter.post('/campaign-leads/:id/status', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await loadLead(u, intParam(req.params.id), 'leads.edit');
  const b = z.object({ status: z.enum(LEAD_CAMPAIGN_STATUSES), reason: z.string().max(4000).optional() }).parse(req.body);
  if (['Trial enrolled', 'Won'].includes(b.status)) throw badRequest('This status is set automatically by trial enrolment or paid conversion.');
  if (leadStatusNeedsReason(b.status) && (b.reason ?? '').trim().length < 3) throw badRequest(`Record a reason for “${b.status}”.`);
  const from = lead.campaignStatus ?? 'New';
  if (['Trial enrolled', 'Won'].includes(from)) throw unprocessable('The lead is already enrolled or won; manage it from the trial record.');
  if (CLOSED_LEAD_STATUSES.includes(from) && !CLOSED_LEAD_STATUSES.includes(b.status) && !can(u, 'campaigns.manage') && !can(u, 'trials.close')) throw forbidden('Only a manager can reopen a closed lead.');
  // Trial applicants are disqualified for no response only after a logged call attempt (screening reasons excepted).
  if (b.status === 'Disqualified' && lead.campaign.kind === 'trial' && !lead.lastCallAt && !/screen|suitab|duplicate|fake|spam|budget/i.test(b.reason ?? '')) throw unprocessable('Log the final call attempt before disqualifying for no response (or give a screening reason).');
  const updated = await prisma.$transaction(async (tx) => {
    const data: Prisma.LeadUpdateInput = { campaignStatus: b.status, statusReason: b.reason ?? null };
    const sid = await stageFor(tx, b.status, lead);
    if (sid) data.stage = { connect: { id: sid } };
    if (['lost', 'not_interested'].includes(STAGE_FOR_STATUS[b.status] ?? '')) { data.lostReason = b.reason; data.lostAt = dateOnly(todayLocal()); data.nextFollowUpAt = null; }
    if (CLOSED_LEAD_STATUSES.includes(from) && !CLOSED_LEAD_STATUSES.includes(b.status)) { data.lostReason = null; data.lostAt = null; }
    const r = await tx.lead.update({ where: { id: lead.id }, data });
    await recordStageChange(tx, { leadId: lead.id, from: lead.stageId, to: r.stageId, userId: u.id, source: 'campaign', reason: b.reason });
    await syncFollowUp(tx, lead.id, u.id);
    await activity(tx, 'lead', lead.id, u.id, `Campaign status: ${from} → ${b.status}${b.reason ? ` — ${b.reason}` : ''}`, 'stage');
    await audit(tx, u.id, 'campaigns.lead_status', 'leads', lead.id, { from, to: b.status, reason: b.reason }, req.ip);
    return r;
  });
  res.json({ data: updated });
}));

// ------------------------------------------------------------------ lead ownership (single and bulk)
const BULK_REASSIGN_MAX = 1000;
const canReassignLeads = (u: AuthUser, bulk = false) => can(u, 'campaigns.manage') || can(u, bulk ? 'leads.reassign_bulk' : 'leads.reassign');

/** The new owner must be active staff who can work this campaign (campaigns.view, and access if it is locked). */
async function assignableOwner(c: { id: number; locked: boolean; ownerId: number | null }, ownerId: number) {
  const owner = await prisma.user.findFirst({ where: { id: ownerId, active: true, kind: 'STAFF' }, select: { id: true, name: true, role: { select: { permissions: { select: { permission: true } } } } } });
  if (!owner) throw badRequest('Choose an active staff member.');
  const perms = owner.role.permissions.map((p) => p.permission);
  const admin = perms.includes('*');
  if (!admin && !perms.includes('campaigns.view')) throw unprocessable(`${owner.name} cannot open campaigns. Choose a user with access to Campaigns.`);
  if (c.locked && !admin && c.ownerId !== owner.id && !(await prisma.campaignAccess.count({ where: { campaignId: c.id, userId: owner.id } }))) throw unprocessable(`This campaign is locked and ${owner.name} has no access to it. Grant access first.`);
  return { id: owner.id, name: owner.name };
}

/**
 * Moves one lead to a new owner. Lead details, status, deadlines, next action,
 * campaign, call/WhatsApp history and past meetings are untouched; the open
 * follow-up work that belongs to the owner moves with it: the trial's sales
 * ownership and calls still to come that the previous owner organised. The
 * owner check makes concurrent changes fail instead of overwriting them.
 */
async function transferLeadOwnership(tx: Prisma.TransactionClient, lead: { id: number; ownerId: number | null }, owner: { id: number; name: string }, by: AuthUser, reason: string | null, ip: string | undefined, bulk?: { count: number }) {
  const moved = await tx.lead.updateMany({ where: { id: lead.id, ownerId: lead.ownerId }, data: { ownerId: owner.id, assignedAt: new Date() } });
  if (moved.count !== 1) throw new AppError(409, 'OWNER_CHANGED', 'A selected lead changed owner while you were reassigning. Refresh and try again.', { leadIds: [lead.id] });
  await recordAssignment(tx, { leadId: lead.id, from: lead.ownerId, to: owner.id, by: by.id, reason, bulk: !!bulk });
  const trials = lead.ownerId == null ? { count: 0 } : await tx.trialEnrollment.updateMany({ where: { leadId: lead.id, salesOwnerId: lead.ownerId }, data: { salesOwnerId: owner.id } });
  const calls = lead.ownerId == null ? { count: 0 } : await tx.meeting.updateMany({ where: { leadId: lead.id, organizerId: lead.ownerId, startAt: { gte: new Date() } }, data: { organizerId: owner.id } });
  await activity(tx, 'lead', lead.id, by.id, `Reassigned to ${owner.name}${bulk ? ` (bulk reassignment of ${bulk.count} leads)` : ''}${reason ? `: ${reason}` : ''}`, 'assignment', { from: lead.ownerId, to: owner.id, bulk: !!bulk });
  await audit(tx, by.id, 'campaigns.lead_assign', 'leads', lead.id, { from: lead.ownerId, to: owner.id, by: by.id, at: new Date().toISOString(), reason, bulk: !!bulk, movedTrials: trials.count, movedCalls: calls.count }, ip);
  return { trials: trials.count, calls: calls.count };
}

campaignsRouter.post('/campaign-leads/:id/assign', route(async (req, res) => {
  const u = currentUser(req);
  if (!canReassignLeads(u)) throw forbidden('You do not have permission to reassign leads.');
  const lead = await loadLead(u, intParam(req.params.id));
  const b = z.object({ ownerId: z.number().int().positive(), reason: z.string().trim().min(3).max(2000) }).parse(req.body);
  const owner = await assignableOwner(lead.campaign, b.ownerId);
  if (owner.id === lead.ownerId) throw badRequest(`${owner.name} already owns this lead.`);
  await prisma.$transaction((tx) => transferLeadOwnership(tx, lead, owner, u, b.reason, req.ip));
  await notifyOwnerChange(lead, lead.ownerId, owner.id, u, b.reason);
  res.json({ ok: true });
}));

/**
 * Bulk reassignment from the campaign leads table. The client sends each
 * selected lead with the owner it showed; if any owner changed since, nothing
 * is saved (409 OWNER_CHANGED lists them) so the user can review. All leads
 * move in one transaction: either every lead is reassigned or none is.
 */
campaignsRouter.post('/campaigns/:id/leads/reassign', route(async (req, res) => {
  const u = currentUser(req);
  if (!canReassignLeads(u, true)) throw forbidden('You do not have permission to reassign leads.');
  const c = await loadCampaign(u, intParam(req.params.id));
  const b = z.object({
    leads: z.array(z.object({ id: z.number().int().positive(), ownerId: z.number().int().positive().nullable() })).min(1, 'Select at least one lead.').max(BULK_REASSIGN_MAX, `Reassign at most ${BULK_REASSIGN_MAX} leads at a time.`),
    ownerId: z.number().int().positive(), reason: z.string().trim().max(2000).optional(),
  }).parse(req.body);
  const owner = await assignableOwner(c, b.ownerId);
  const expected = new Map(b.leads.map((l) => [l.id, l.ownerId]));
  const leads = await prisma.lead.findMany({ where: { AND: [scopeWhere(leadDef, u, 'leads.view') as Prisma.LeadWhereInput, { id: { in: [...expected.keys()] }, campaignId: c.id, archived: false }] }, select: { id: true, name: true, ownerId: true } });
  if (leads.length !== expected.size) throw notFound(`${expected.size - leads.length} of the selected leads are no longer in this campaign or not visible to you. Refresh and select again.`);
  const changed = leads.filter((l) => l.ownerId !== expected.get(l.id));
  if (changed.length) throw new AppError(409, 'OWNER_CHANGED', `${changed.length === 1 ? `“${changed[0].name}” has` : `${changed.length} leads have`} changed owner since you selected ${changed.length === 1 ? 'it' : 'them'}. Review the refreshed list and confirm again.`, { leadIds: changed.map((l) => l.id) });
  const toMove = leads.filter((l) => l.ownerId !== owner.id);
  const reason = b.reason || null;
  const totals = { trials: 0, calls: 0 };
  if (toMove.length) {
    await prisma.$transaction(async (tx) => {
      for (const l of toMove) {
        const r = await transferLeadOwnership(tx, l, owner, u, reason, req.ip, { count: toMove.length });
        totals.trials += r.trials; totals.calls += r.calls;
      }
      await audit(tx, u.id, 'campaigns.leads_bulk_assign', 'sales-campaigns', c.id, { to: owner.id, leads: toMove.map((l) => ({ id: l.id, from: l.ownerId })), reason, ...totals }, req.ip);
    }, { timeout: 60_000 });
    // One summary notification per person instead of one per lead.
    const link = `/campaigns/${c.id}?tab=leads`;
    const names = (ls: typeof toMove) => `${ls.slice(0, 3).map((l) => l.name).join(', ')}${ls.length > 3 ? ` and ${ls.length - 3} more` : ''}`;
    if (owner.id !== u.id) await notify({ userIds: [owner.id], type: toMove.some((l) => l.ownerId) ? 'lead.reassigned' : 'lead.assigned', title: toMove.length === 1 ? `Lead assigned to you: ${toMove[0].name}` : `${toMove.length} leads assigned to you in ${c.name}`, body: `${names(toMove)}. Reassigned by ${u.name}${reason ? `: ${reason}` : '.'}`, entityType: 'lead', entityId: toMove.length === 1 ? toMove[0].id : undefined, link: toMove.length === 1 ? `${link}&lead=${toMove[0].id}` : link });
    const byPrev = new Map<number, typeof toMove>();
    for (const l of toMove) if (l.ownerId && l.ownerId !== u.id) byPrev.set(l.ownerId, [...(byPrev.get(l.ownerId) ?? []), l]);
    for (const [prev, ls] of byPrev) await notify({ userIds: [prev], type: 'lead.reassigned', title: `${ls.length === 1 ? `${ls[0].name} was` : `${ls.length} of your leads were`} reassigned to ${owner.name}`, body: `${names(ls)} in ${c.name}. By ${u.name}${reason ? `: ${reason}` : '.'}`, link });
  }
  res.json({ data: { reassigned: toMove.length, skipped: leads.length - toMove.length, owner, ...totals } });
}));

// ------------------------------------------------------------------ trials
campaignsRouter.get('/campaigns/:id/trials', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'campaigns.view');
  const c = await loadCampaign(u, intParam(req.params.id));
  const today = todayLocal();
  const rows = await prisma.trialEnrollment.findMany({ where: { AND: [trialWhere(u), { campaignId: c.id }] }, include: { lead: { select: { name: true, contactPerson: true, phone: true } }, milestones: { where: { status: 'Pending' }, orderBy: { dueDate: 'asc' }, take: 1 } }, orderBy: { createdAt: 'desc' } });
  const names = await userNames(rows.flatMap((r) => [r.salesOwnerId, r.marketingOwnerId]));
  res.json({
    data: rows.map((r) => ({
      id: r.id, referenceNo: r.referenceNo, status: effectiveTrialStatus({ status: r.status, startDate: ymd(r.startDate) }, today), lead: r.lead, leadId: r.leadId, clientId: r.clientId,
      startDate: ymd(r.startDate), day14: r.startDate ? trialDay(ymd(r.startDate)!, 14) : null, decisionDeadline: ymd(r.decisionDeadline), paymentStatus: r.paymentStatus,
      salesOwner: r.salesOwnerId ? names[r.salesOwnerId] : null, marketingOwner: r.marketingOwnerId ? names[r.marketingOwnerId] : null,
      nextMilestone: r.milestones[0] ? { label: r.milestones[0].label, dueDate: ymd(r.milestones[0].dueDate), overdue: ymd(r.milestones[0].dueDate)! < today } : null,
      deliveredCount: ((r.deliverables as Deliverable[] | null) ?? []).filter((d) => d.status === 'Published').length, deliverableCount: ((r.deliverables as Deliverable[] | null) ?? []).length,
      conversionGroup: r.conversionGroup, closureReason: r.closureReason,
    })),
  });
}));

campaignsRouter.post('/campaigns/:id/trials', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'trials.manage');
  const c = await loadCampaign(u, intParam(req.params.id));
  if (c.kind !== 'trial') throw badRequest('Trials can only be created in a trial campaign.');
  const b = z.object({ leadId: z.number().int().positive() }).parse(req.body);
  const lead = await prisma.lead.findFirst({ where: { AND: [{ id: b.leadId }, scopeWhere(leadDef, u, 'leads.edit')] }, include: { trial: true, convertedClient: true } });
  if (!lead || lead.campaignId !== c.id) throw notFound('Lead not found in this campaign.');
  if (scope(u, 'trials.manage') !== 'all' && lead.ownerId !== u.id) throw forbidden('Only the lead owner or a manager can enrol this lead.');
  if (lead.trial) { res.json({ data: lead.trial, existing: true }); return; }
  if (!['Qualified', 'Awaiting agreement / payment', 'Ready to start'].includes(lead.campaignStatus ?? '')) throw unprocessable('Qualify the lead first (status Qualified, Awaiting agreement / payment or Ready to start).');
  const trial = await prisma.$transaction(async (tx) => {
    let clientId = lead.clientId ?? lead.convertedClient?.id ?? null;
    if (!clientId) {
      const client = await tx.client.create({
        data: {
          referenceNo: await nextNumber(tx, 'client', REFERENCE_PREFIXES.client), name: lead.name, industryId: lead.industryId, email: lead.email, phone: lead.phone, budget: lead.budget,
          requirements: lead.marketingGoal ?? lead.requirements, accountManagerId: lead.ownerId ?? u.id, sourceLeadId: lead.id, status: 'Trial', notes: `14-day trial client from campaign “${c.name}”. Not a paying client until paid activation.`,
          contacts: lead.contactPerson ? { create: { name: lead.contactPerson, role: lead.jobTitle, email: lead.email, phone: lead.phone, isPrimary: true, isApprover: true } } : undefined,
        },
      });
      clientId = client.id;
      await activity(tx, 'client', client.id, u.id, `Approved client (trial only) created from lead ${lead.referenceNo}`, 'trial');
    }
    const t = await tx.trialEnrollment.create({
      data: { referenceNo: await nextNumber(tx, 'trial', TRIAL_PREFIX), campaignId: c.id, leadId: lead.id, clientId, salesOwnerId: lead.ownerId ?? u.id, deliverables: DEFAULT_DELIVERABLES as unknown as Prisma.InputJsonValue, createdById: u.id, agreementVersion: 'Trial agreement v1 (2 pages)' },
    });
    await tx.lead.update({ where: { id: lead.id }, data: { clientId, campaignStatus: lead.campaignStatus === 'Qualified' ? 'Awaiting agreement / payment' : lead.campaignStatus } });
    await activity(tx, 'lead', lead.id, u.id, `Trial ${t.referenceNo} opened — collect the signed agreement and the ad budget`, 'trial');
    await audit(tx, u.id, 'trials.created', 'trial', t.id, { leadId: lead.id, clientId }, req.ip);
    return t;
  });
  res.status(201).json({ data: trial });
}));

campaignsRouter.get('/trials/:id', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'campaigns.view');
  let t = await loadTrial(u, intParam(req.params.id));
  const today = todayLocal();
  const status = await syncTrialStatus(prisma, t, today);
  if (status !== t.status) t = await loadTrial(u, t.id);
  const [agreementFiles, activeTrials, packages, invoices] = await Promise.all([
    prisma.fileObject.count({ where: { entityType: 'trial', entityId: t.id, deletedAt: null } }),
    prisma.trialEnrollment.count({ where: { campaignId: t.campaignId, status: 'Trial active', id: { not: t.id } } }),
    prisma.campaignPackage.findMany({ where: { campaignId: t.campaignId }, orderBy: { position: 'asc' } }),
    t.clientId ? prisma.invoice.findMany({ where: { clientId: t.clientId, status: { not: 'VOID' } }, select: { id: true, number: true, total: true, status: true, issueDate: true }, orderBy: { issueDate: 'desc' }, take: 20 }) : [],
  ]);
  const pkgRows = await prisma.servicePackage.findMany({ where: { id: { in: packages.map((p) => p.packageId) } }, select: { id: true, name: true, price: true, tier: true, kind: true } });
  const names = await userNames([t.salesOwnerId, t.marketingOwnerId, t.producerId, t.financeReviewerId, t.paymentVerifiedById, t.activatedById, t.closureApprovedById, ...t.milestones.map((m) => m.completedById)]);
  const blockers = t.status === 'Pending start' ? activationBlockers({
    status: t.status, agreementRef: t.agreementRef, agreementSignedAt: ymd(t.agreementSignedAt), agreementFiles, paymentStatus: t.paymentStatus, verifiedUsd: t.verifiedUsd == null ? null : Number(t.verifiedUsd),
    startDate: ymd(t.startDate), salesOwnerId: t.salesOwnerId, marketingOwnerId: t.marketingOwnerId, producerId: t.producerId, financeReviewerId: t.financeReviewerId,
    accountOwnership: t.accountOwnership, assetsReady: t.assetsReady, activeTrials, capacity: t.campaign.trialCapacity, capacityOverride: t.capacityOverride,
  }) : [];
  const start = ymd(t.startDate);
  res.json({
    data: {
      ...t, startDate: start, names, agreementFiles, blockers, activeTrials,
      dates: start ? { day1: start, day7: trialDay(start, 7), day12: trialDay(start, 12), day14: trialDay(start, 14), day15: trialDay(start, 15), deadline: decisionDeadline(start), today } : null,
      schedulePreview: start && t.status === 'Pending start' ? trialSchedule(start) : null,
      packages: packages.map((p) => ({ ...pkgRows.find((r) => r.id === p.packageId), offerGroup: p.offerGroup })).filter((p) => p.id),
      invoices, permissions: { manage: can(u, 'trials.manage'), verifyPayment: can(u, 'trials.verify_payment'), close: can(u, 'trials.close'), overrideCapacity: can(u, 'campaigns.manage') || can(u, 'trials.close') },
      constants: { deliverableStatuses: DELIVERABLE_STATUSES, reelOptions: REEL_OPTIONS, closureReasons: CLOSURE_REASONS, reportMetrics: REPORT_METRICS, minUsd: MIN_TRIAL_AD_BUDGET_USD },
    },
  });
}));

const deliverableSchema = z.object({
  id: z.string().max(40), kind: z.enum(['post', 'reel']), title: z.string().max(190), dueDay: z.number().int().min(1).max(14), status: z.enum(DELIVERABLE_STATUSES),
  reelOption: z.enum(REEL_OPTIONS).nullish(), publishedUrl: z.string().url().max(500).nullish().or(z.literal('')), approvalEvidence: z.string().max(1000).nullish(), producer: z.string().max(120).nullish(), scheduledAt: z.string().max(40).nullish(),
});
const trialUpdate = z.object({
  agreementRef: z.string().max(120).nullish(), agreementVersion: z.string().max(40).nullish(), agreementSignedAt: isoDate.nullish(),
  accountOwnership: z.enum(['client', 'company']).nullish(), pageIds: z.string().max(2000).nullish(), accessStatus: z.string().max(60).nullish(), assetsReady: z.boolean().optional(),
  startDate: isoDate.nullish(), salesOwnerId: z.number().int().positive().nullish(), marketingOwnerId: z.number().int().positive().nullish(), producerId: z.number().int().positive().nullish(), financeReviewerId: z.number().int().positive().nullish(),
  capacityOverride: z.boolean().optional(), capacityOverrideReason: z.string().max(2000).nullish(),
  deliverables: z.array(deliverableSchema).max(30).optional(), adSpendUsd: money.nullish(),
  interestLevel: z.enum(['Hot', 'Warm', 'Cold', 'Unknown']).nullish(), preferredPackageId: z.number().int().positive().nullish(), responseNotes: z.string().max(4000).nullish(),
}).strict();

campaignsRouter.put('/trials/:id', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadTrial(u, intParam(req.params.id));
  assertTrialManage(u, t);
  const b = trialUpdate.parse(req.body);
  if (CLOSED_TRIAL_STATUSES.includes(t.status) && Object.keys(b).some((k) => !['responseNotes', 'adSpendUsd'].includes(k))) throw unprocessable('This trial is closed; only notes and the final ad spend can be updated.');
  if (b.startDate !== undefined && ymd(t.startDate) !== b.startDate && t.status !== 'Pending start') throw unprocessable('The start date is fixed once the trial is active (signed dates are never silently changed).');
  if (b.startDate && b.startDate < todayLocal() && t.status === 'Pending start') throw badRequest('The start date cannot be in the past.');
  if (b.capacityOverride !== undefined && b.capacityOverride !== t.capacityOverride) {
    if (!can(u, 'campaigns.manage') && !can(u, 'trials.close')) throw forbidden('Only a manager can override trial capacity.');
    if (b.capacityOverride && (b.capacityOverrideReason ?? '').trim().length < 3) throw badRequest('Record the reason for the capacity override.');
  }
  for (const id of [b.salesOwnerId, b.marketingOwnerId, b.producerId, b.financeReviewerId]) if (id && !(await prisma.user.findFirst({ where: { id, active: true, kind: 'STAFF' }, select: { id: true } }))) throw badRequest('Choose active staff members.');
  if (b.deliverables) for (const d of b.deliverables) if (d.status === 'Published' && !d.publishedUrl) throw badRequest(`Add the published URL for “${d.title}”.`);
  const data: Prisma.TrialEnrollmentUpdateInput = {
    ...b, agreementSignedAt: b.agreementSignedAt === undefined ? undefined : b.agreementSignedAt ? dateOnly(b.agreementSignedAt) : null,
    startDate: b.startDate === undefined ? undefined : b.startDate ? dateOnly(b.startDate) : null,
    decisionDeadline: b.startDate === undefined ? undefined : b.startDate ? dateOnly(decisionDeadline(b.startDate)) : null,
    deliverables: b.deliverables as unknown as Prisma.InputJsonValue | undefined, adReconciledAt: b.adSpendUsd ? new Date() : undefined,
  };
  const updated = await prisma.$transaction(async (tx) => {
    const r = await tx.trialEnrollment.update({ where: { id: t.id }, data });
    await audit(tx, u.id, 'trials.updated', 'trial', t.id, Object.fromEntries(Object.entries(b).map(([k, v]) => [k, k === 'deliverables' ? '(updated)' : v])), req.ip);
    if (b.startDate !== undefined && b.startDate !== ymd(t.startDate)) await activity(tx, 'client', t.clientId!, u.id, `Trial start date set to ${b.startDate} (decision deadline ${b.startDate ? decisionDeadline(b.startDate) : '—'})`, 'trial');
    return r;
  });
  res.json({ data: updated });
}));

campaignsRouter.post('/trials/:id/payment', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadTrial(u, intParam(req.params.id));
  assertTrialManage(u, t);
  if (t.status !== 'Pending start') throw unprocessable('The advertising budget is recorded before the trial starts.');
  if (t.paymentStatus === 'Verified') throw conflict('Finance already verified this payment.');
  const b = z.object({ currency: z.enum(['USD', 'LKR']), amount: money, fxRate: z.string().regex(/^\d+(\.\d{1,6})?$/).nullish(), paymentRef: z.string().trim().min(2).max(120), paymentDate: isoDate, notes: z.string().max(2000).nullish() }).parse(req.body);
  if (b.currency === 'LKR' && !b.fxRate) throw badRequest('Enter the agreed USD→LKR exchange rate for an LKR payment.');
  await prisma.$transaction(async (tx) => {
    await tx.trialEnrollment.update({ where: { id: t.id }, data: { paidCurrency: b.currency, paidAmount: b.amount, fxRate: b.fxRate ?? null, paymentRef: b.paymentRef, paymentDate: dateOnly(b.paymentDate), paymentNotes: b.notes ?? null, paymentStatus: 'Submitted', verifiedUsd: null, paymentVerifiedAt: null, paymentVerifiedById: null } });
    await activity(tx, 'client', t.clientId!, u.id, `Trial ad budget submitted for verification: ${b.currency} ${b.amount} (ref ${b.paymentRef})`, 'payment');
    await audit(tx, u.id, 'trials.payment_submitted', 'trial', t.id, b, req.ip);
  });
  const finance = t.financeReviewerId ? [t.financeReviewerId] : await usersWithPermission('trials.verify_payment');
  await notify({ userIds: finance, type: 'trial.payment', title: `Verify trial ad budget: ${t.lead.name}`, body: `${b.currency} ${b.amount}, ref ${b.paymentRef}. Do not mark as received until the funds are confirmed.`, entityType: 'trial', entityId: t.id, link: `/trials/${t.id}` });
  res.json({ ok: true });
}));

campaignsRouter.post('/trials/:id/payment/review', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'trials.verify_payment', 'Only Finance can verify trial payments.');
  const t = await loadTrial(u, intParam(req.params.id));
  const b = z.object({ decision: z.enum(['verify', 'reject']), notes: z.string().max(2000).optional() }).parse(req.body);
  if (t.paymentStatus !== 'Submitted') throw unprocessable('There is no submitted payment to review.');
  if (b.decision === 'reject' && (b.notes ?? '').trim().length < 3) throw badRequest('Record why the payment proof was rejected.');
  const usd = paymentUsd({ currency: t.paidCurrency, amount: t.paidAmount == null ? null : Number(t.paidAmount), fxRate: t.fxRate == null ? null : Number(t.fxRate) });
  if (b.decision === 'verify' && usd == null) throw unprocessable(`The payment has no exchange rate.`);
  await prisma.$transaction(async (tx) => {
    await tx.trialEnrollment.update({ where: { id: t.id }, data: b.decision === 'verify' ? { paymentStatus: 'Verified', verifiedUsd: String(usd), paymentVerifiedAt: new Date(), paymentVerifiedById: u.id, paymentNotes: b.notes ?? t.paymentNotes } : { paymentStatus: 'Rejected', paymentNotes: b.notes } });
    await activity(tx, 'client', t.clientId!, u.id, b.decision === 'verify' ? `Finance verified the trial ad budget (USD ${usd})` : `Finance rejected the trial payment proof: ${b.notes}`, 'payment');
    await audit(tx, u.id, `trials.payment_${b.decision}`, 'trial', t.id, { usd, notes: b.notes }, req.ip);
  });
  await notify({ userIds: [t.salesOwnerId], type: 'trial.payment', title: `Trial ad budget ${b.decision === 'verify' ? 'verified' : 'rejected'}: ${t.lead.name}`, body: b.notes ?? '', entityType: 'trial', entityId: t.id, link: `/trials/${t.id}` });
  res.json({ ok: true });
}));

campaignsRouter.post('/trials/:id/activate', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadTrial(u, intParam(req.params.id));
  assertTrialManage(u, t);
  const [agreementFiles, activeTrials] = await Promise.all([
    prisma.fileObject.count({ where: { entityType: 'trial', entityId: t.id, deletedAt: null } }),
    prisma.trialEnrollment.count({ where: { campaignId: t.campaignId, status: 'Trial active' } }),
  ]);
  const start = ymd(t.startDate);
  const blockers = activationBlockers({
    status: t.status, agreementRef: t.agreementRef, agreementSignedAt: ymd(t.agreementSignedAt), agreementFiles, paymentStatus: t.paymentStatus, verifiedUsd: t.verifiedUsd == null ? null : Number(t.verifiedUsd),
    startDate: start, salesOwnerId: t.salesOwnerId, marketingOwnerId: t.marketingOwnerId, producerId: t.producerId, financeReviewerId: t.financeReviewerId,
    accountOwnership: t.accountOwnership, assetsReady: t.assetsReady, activeTrials, capacity: t.campaign.trialCapacity, capacityOverride: t.capacityOverride,
  });
  if (blockers.length) throw unprocessable('The trial cannot start yet.', { blockers });
  if (start! > todayLocal()) throw unprocessable(`Activate on the confirmed start date (${start}). The clock never starts on registration or payment alone.`);
  const schedule = trialSchedule(start!);
  const deliverables = ((t.deliverables as Deliverable[] | null) ?? DEFAULT_DELIVERABLES);
  const out = await prisma.$transaction(async (tx) => {
    // Re-check inside the transaction so a double click cannot activate twice.
    const fresh = await tx.trialEnrollment.findUnique({ where: { id: t.id }, select: { status: true } });
    if (fresh?.status !== 'Pending start') throw conflict('This trial was already activated.');
    const project = await createProject(tx, {
      name: `${t.lead.name} — 14-day trial`, projectType: 'social_media', clientId: t.clientId, managerId: t.marketingOwnerId, startDate: start!, dueDate: trialDay(start!, 15),
      description: `Complimentary 14-day trial (${t.referenceNo}). Facebook and Instagram only: 4 promotional posts, 2 reels, research, strategy and Meta ads management. All free services stop at the end of Day 14 (${trialDay(start!, 14)}).`,
      memberIds: [t.producerId, t.salesOwnerId, t.marketingOwnerId].filter(Boolean) as number[], priority: 'HIGH',
    }, u.id);
    const tasks: { title: string; day: number; assignee: number | null; description?: string }[] = [
      { title: 'Business & competitor research, audience targeting', day: 1, assignee: t.marketingOwnerId },
      { title: 'Marketing strategy — internal approval', day: 1, assignee: t.marketingOwnerId },
      { title: 'Launch Meta ads (Facebook & Instagram)', day: 1, assignee: t.marketingOwnerId, description: `Verified budget USD ${t.verifiedUsd}. Standard allocation USD 10 per week × 2.` },
      ...deliverables.map((d) => ({ title: `${d.title} (${d.kind === 'reel' ? 'reel' : 'post'})`, day: d.dueDay, assignee: t.producerId, description: 'Brief → draft → internal review → client approval (log evidence) → scheduled → published (add URL in the trial record).' })),
      { title: 'Week-one insights report', day: 7, assignee: t.marketingOwnerId },
      { title: 'STOP all free posting, reels and ad management (end of Day 14)', day: 14, assignee: t.marketingOwnerId },
      { title: 'Full final insights report — send to client', day: 15, assignee: t.marketingOwnerId },
    ];
    for (const task of tasks) {
      const created = await tx.task.create({ data: { title: task.title, description: task.description, projectId: project.id, dueDate: dateOnly(trialDay(start!, task.day)), startDate: dateOnly(start!), priority: task.day >= 14 ? 'URGENT' : 'NORMAL', createdById: u.id, status: 'To do' } });
      if (task.assignee) await tx.taskAssignee.create({ data: { taskId: created.id, userId: task.assignee } });
    }
    await tx.trialMilestone.createMany({ data: schedule.map((m) => ({ trialId: t.id, key: m.key, label: m.label, owner: m.owner, dueDate: dateOnly(m.dueDate), template: m.template, isReport: !!m.report, description: m.description })), skipDuplicates: true });
    const r = await tx.trialEnrollment.update({ where: { id: t.id }, data: { status: 'Trial active', activatedAt: new Date(), activatedById: u.id, decisionDeadline: dateOnly(decisionDeadline(start!)), projectId: project.id } });
    const sid = await stageFor(tx, 'Trial enrolled');
    await tx.lead.update({ where: { id: t.leadId }, data: { campaignStatus: 'Trial enrolled', ...(sid ? { stageId: sid } : {}), nextFollowUpAt: null } });
    if (sid) await recordStageChange(tx, { leadId: t.leadId, from: t.lead.stageId, to: sid, userId: u.id, source: 'trial' });
    await syncFollowUp(tx, t.leadId, u.id);
    await activity(tx, 'client', t.clientId!, u.id, `Trial ${t.referenceNo} activated: Day 1 ${start}, Day 14 ${trialDay(start!, 14)}, Day 15 report ${trialDay(start!, 15)}, decision deadline ${decisionDeadline(start!)}`, 'trial');
    await audit(tx, u.id, 'trials.activated', 'trial', t.id, { start, agreementRef: t.agreementRef, agreementVersion: t.agreementVersion, verifiedUsd: String(t.verifiedUsd), paymentRef: t.paymentRef, projectId: project.id, capacityOverride: t.capacityOverride }, req.ip);
    return r;
  });
  await notify({ userIds: [t.salesOwnerId, t.marketingOwnerId, t.producerId, t.financeReviewerId].filter((x) => x !== u.id), type: 'trial.activated', title: `Trial started: ${t.lead.name}`, body: `Day 1 is ${start}. Free services end on ${trialDay(start!, 14)}.`, entityType: 'trial', entityId: t.id, link: `/trials/${t.id}` });
  res.json({ data: out });
}));

const metricValue = z.union([z.number().finite(), z.null()]);
campaignsRouter.post('/trials/:id/milestones/:key', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadTrial(u, intParam(req.params.id));
  assertTrialManage(u, t);
  const m = t.milestones.find((x) => x.key === req.params.key);
  if (!m) throw notFound('Milestone not found.');
  const b = z.object({ action: z.enum(['done', 'skip', 'reopen']), evidence: z.string().max(4000).optional(), data: z.record(z.enum(REPORT_METRICS), metricValue).optional(), periodFrom: isoDate.optional(), periodTo: isoDate.optional() }).parse(req.body);
  if (b.action !== 'reopen' && (b.evidence ?? '').trim().length < 3) throw badRequest(b.action === 'skip' ? 'Record why this step was skipped.' : 'Record the evidence (what was sent, when and how; attach the PDF under Files).');
  if (b.action === 'skip' && m.key === 'day15_report') throw unprocessable('The Day 15 final report is sent to every client, including non-responders. A delay is an escalation, not a skip.');
  if (b.action === 'skip' && m.key === 'day14_stop') throw unprocessable('Free services must stop at the end of Day 14.');
  if (b.action === 'reopen' && !can(u, 'trials.close') && !can(u, 'campaigns.manage')) throw forbidden('Only a manager can reopen a completed step.');
  await prisma.$transaction(async (tx) => {
    await tx.trialMilestone.update({
      where: { id: m.id },
      data: b.action === 'reopen' ? { status: 'Pending', completedAt: null, completedById: null } : {
        status: b.action === 'done' ? 'Done' : 'Skipped', completedAt: new Date(), completedById: u.id, evidence: b.evidence,
        data: m.isReport && b.data ? ({ ...b.data, periodFrom: b.periodFrom, periodTo: b.periodTo } as Prisma.InputJsonValue) : undefined,
      },
    });
    await activity(tx, 'client', t.clientId!, u.id, `${m.label}: ${b.action === 'done' ? 'completed' : b.action === 'skip' ? 'skipped' : 'reopened'}${b.evidence ? ` — ${b.evidence}` : ''}`, 'trial');
    await audit(tx, u.id, `trials.milestone_${b.action}`, 'trial', t.id, { key: m.key, evidence: b.evidence, data: b.data }, req.ip);
  });
  res.json({ ok: true });
}));

campaignsRouter.post('/trials/:id/conversion', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadTrial(u, intParam(req.params.id));
  assertTrialManage(u, t);
  const status = effectiveTrialStatus({ status: t.status, startDate: ymd(t.startDate) }, todayLocal());
  if (!['Trial active', 'Trial completed', 'Decision pending', 'Fallback offer sent', 'Closure review'].includes(status)) throw unprocessable(`A paid conversion cannot be requested while the trial is “${status}”.`);
  const b = z.object({ packageId: z.number().int().positive(), fee: money, adBudget: money.nullish(), startDate: isoDate, scope: z.string().max(4000).nullish(), acceptanceRef: z.string().trim().min(2).max(120), meetingNotes: z.string().max(4000).nullish() }).parse(req.body);
  const link = await prisma.campaignPackage.findUnique({ where: { campaignId_packageId: { campaignId: t.campaignId, packageId: b.packageId } } });
  const pkg = await prisma.servicePackage.findUnique({ where: { id: b.packageId } });
  if (!pkg) throw badRequest('Package not found.');
  const group = link?.offerGroup ?? (pkg.kind === 'custom' ? 'C' : null);
  if (!group) throw badRequest('Choose a Package A or Package B offer linked to this campaign, or a custom package.');
  if (group === 'B' && !['Fallback offer sent', 'Closure review'].includes(status) && !can(u, 'campaigns.manage')) throw unprocessable('Package B is offered after the decision period as a fallback — send the fallback offer first.');
  if (pkg.kind === 'custom') {
    const q = await prisma.quotation.findFirst({ where: { clientId: t.clientId, number: b.acceptanceRef, status: 'Accepted' } });
    if (!q) throw unprocessable('A custom package needs an accepted quotation for this client — enter its number as the acceptance reference.');
  }
  await prisma.$transaction(async (tx) => {
    await tx.trialEnrollment.update({ where: { id: t.id }, data: { status: 'Paid agreement / payment pending', conversionPackageId: pkg.id, conversionGroup: group, conversionFee: b.fee, conversionAdBudget: b.adBudget ?? null, conversionStartDate: dateOnly(b.startDate), conversionScope: b.scope ?? pkg.features, conversionRef: b.acceptanceRef, conversionRequestedAt: new Date(), responseNotes: b.meetingNotes ?? t.responseNotes } });
    await activity(tx, 'client', t.clientId!, u.id, `Paid continuation accepted: ${pkg.name} (group ${group}), fee LKR ${b.fee}${b.adBudget ? ` + ads LKR ${b.adBudget}` : ''}, start ${b.startDate}. Awaiting invoice and verified payment.`, 'trial');
    await audit(tx, u.id, 'trials.conversion_requested', 'trial', t.id, { ...b, group, priceVersion: pkg.priceVersion, listPrice: String(pkg.price) }, req.ip);
  });
  await notify({ userIds: t.financeReviewerId ? [t.financeReviewerId] : await usersWithPermission('trials.verify_payment'), type: 'trial.conversion', title: `Invoice & verify payment: ${t.lead.name}`, body: `${pkg.name} — LKR ${b.fee}. Create the invoice in Finance, then activate the paid cycle from the trial record once paid.`, entityType: 'trial', entityId: t.id, link: `/trials/${t.id}` });
  res.json({ ok: true });
}));

campaignsRouter.post('/trials/:id/conversion/activate', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'trials.verify_payment', 'Only Finance can activate a paid conversion after verifying payment.');
  const t = await loadTrial(u, intParam(req.params.id));
  if (t.status !== 'Paid agreement / payment pending') throw unprocessable('Record the client’s paid acceptance first.');
  const b = z.object({ invoiceId: z.number().int().positive(), acceptPartial: z.boolean().optional(), notes: z.string().max(2000).optional() }).parse(req.body);
  const inv = await prisma.invoice.findFirst({ where: { id: b.invoiceId, clientId: t.clientId! } });
  if (!inv) throw badRequest('Choose an invoice issued to this client.');
  if (inv.status !== 'PAID' && !(inv.status === 'PARTIAL' && b.acceptPartial && (b.notes ?? '').trim().length >= 3)) throw unprocessable(inv.status === 'PARTIAL' ? 'The invoice is only partly paid. Tick “accept partial payment” and record the agreed terms to continue.' : 'The invoice is not paid yet. A verbal yes or a payment reference is not activation.');
  if (await prisma.trialEnrollment.findFirst({ where: { conversionInvoiceId: inv.id, id: { not: t.id } } })) throw conflict('That invoice is already linked to another conversion.');
  const pkg = await prisma.servicePackage.findUnique({ where: { id: t.conversionPackageId! } });
  const start = ymd(t.conversionStartDate)!;
  const cycleDays = t.conversionGroup === 'A' ? 28 : 30;
  const out = await prisma.$transaction(async (tx) => {
    const fresh = await tx.trialEnrollment.findUnique({ where: { id: t.id }, select: { status: true } });
    if (fresh?.status !== 'Paid agreement / payment pending') throw conflict('This conversion was already activated.');
    const sub = await tx.clientSubscription.create({ data: { clientId: t.clientId!, packageId: pkg!.id, billingCycle: 'monthly', price: t.conversionFee ?? pkg!.price, startDate: dateOnly(start), renewalDate: dateOnly(addDays(start, cycleDays)), status: 'Active', amendments: { source: 'trial', trialId: t.id, group: t.conversionGroup, priceVersion: pkg!.priceVersion, scope: t.conversionScope, adBudget: t.conversionAdBudget ? String(t.conversionAdBudget) : null } } });
    await tx.invoice.update({ where: { id: inv.id }, data: { subscriptionId: inv.subscriptionId ?? sub.id } });
    const project = await createProject(tx, {
      name: `${t.lead.name} — ${pkg!.name} (cycle 1)`, projectType: 'social_media', clientId: t.clientId, managerId: t.marketingOwnerId, packageId: pkg!.id, subscriptionId: sub.id, startDate: start, dueDate: addDays(start, cycleDays - 1),
      contractValue: String(t.conversionFee ?? pkg!.price), budget: String(t.conversionFee ?? pkg!.price), scope: t.conversionScope, memberIds: [t.producerId, t.salesOwnerId].filter(Boolean) as number[],
      description: `Paid ${t.conversionGroup === 'A' ? 'four-week' : 'monthly'} cycle after trial ${t.referenceNo}.`,
    }, u.id);
    const handover = await tx.task.create({ data: { title: 'Hand over permitted Facebook/Instagram access & dedicated credentials; record evidence', description: 'After verified paid arrangement only. Never disclose company master credentials. Attach handover evidence.', projectId: project.id, dueDate: dateOnly(addDays(start, 3)), priority: 'HIGH', createdById: u.id } });
    if (t.marketingOwnerId) await tx.taskAssignee.create({ data: { taskId: handover.id, userId: t.marketingOwnerId } });
    await tx.trialMilestone.updateMany({ where: { trialId: t.id, status: 'Pending' }, data: { status: 'Cancelled' } });
    await tx.client.update({ where: { id: t.clientId! }, data: { status: 'Active', billingType: 'Recurring' } });
    const won = await stageFor(tx, 'Won');
    await tx.lead.update({ where: { id: t.leadId }, data: { campaignStatus: 'Won', ...(won ? { stageId: won } : {}), nextFollowUpAt: null } });
    if (won) await recordStageChange(tx, { leadId: t.leadId, from: t.lead.stageId, to: won, userId: u.id, source: 'trial' });
    const deal = await tx.salesDeal.create({ data: { title: `${t.lead.name} — ${pkg!.name}`, leadId: t.leadId, clientId: t.clientId, ownerUserId: t.salesOwnerId ?? u.id, projectId: project.id, value: t.conversionFee ?? pkg!.price, probability: 100, status: 'Won', closedAt: new Date() } });
    // A trial converts only after finance verified the conversion payment.
    await awardWin(tx, t.leadId, { dealId: deal.id, clientId: t.clientId, value: deal.value, criterion: 'payment_verified', actorId: u.id });
    const r = await tx.trialEnrollment.update({ where: { id: t.id }, data: { status: 'Paid active', convertedAt: new Date(), conversionInvoiceId: inv.id, paidProjectId: project.id } });
    await activity(tx, 'client', t.clientId!, u.id, `Paid client: ${pkg!.name} from ${start} (invoice ${inv.number}). Same client record continues.`, 'trial');
    await audit(tx, u.id, 'trials.converted', 'trial', t.id, { invoice: inv.number, invoiceStatus: inv.status, subscriptionId: sub.id, projectId: project.id, notes: b.notes }, req.ip);
    return r;
  });
  await notify({ userIds: [t.salesOwnerId, t.marketingOwnerId, t.producerId], type: 'trial.converted', title: `Converted to paid: ${t.lead.name}`, body: `${pkg!.name} starts ${start}.`, entityType: 'trial', entityId: t.id, link: `/trials/${t.id}` });
  res.json({ data: out });
}));

campaignsRouter.post('/trials/:id/fallback', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadTrial(u, intParam(req.params.id));
  assertTrialManage(u, t);
  const b = z.object({ evidence: z.string().trim().min(3).max(4000), early: z.boolean().optional() }).parse(req.body);
  const today = todayLocal();
  const status = effectiveTrialStatus({ status: t.status, startDate: ymd(t.startDate) }, today);
  if (status !== 'Decision pending') throw unprocessable(`The fallback offer is sent when the decision period has ended without a decision (now “${status}”).`);
  if (t.decisionDeadline && today <= ymd(t.decisionDeadline)! && !(b.early && can(u, 'campaigns.manage'))) throw unprocessable(`The decision deadline is ${ymd(t.decisionDeadline)}. Package B is offered after it, not as an early discount.`);
  const days = Number((t.campaign.settings as { fallbackFinalCheckDays?: number } | null)?.fallbackFinalCheckDays ?? 3);
  const check = fallbackFinalCheck(today, days);
  await prisma.$transaction(async (tx) => {
    await tx.trialEnrollment.update({ where: { id: t.id }, data: { status: 'Fallback offer sent', fallbackSentAt: new Date() } });
    await tx.trialMilestone.updateMany({ where: { trialId: t.id, key: { in: ['decision_checkin', 'decision_deadline'] }, status: 'Pending' }, data: { status: 'Done', completedAt: new Date(), completedById: u.id, evidence: `Fallback offer sent: ${b.evidence}` } });
    await tx.trialMilestone.createMany({ data: [{ trialId: t.id, key: check.key, label: check.label, owner: check.owner, dueDate: dateOnly(check.dueDate), template: check.template, description: check.description }], skipDuplicates: true });
    await activity(tx, 'client', t.clientId!, u.id, `Fallback offer sent (Package A + Package B / custom): ${b.evidence}`, 'trial');
    await audit(tx, u.id, 'trials.fallback_sent', 'trial', t.id, { evidence: b.evidence, finalCheck: check.dueDate }, req.ip);
  });
  res.json({ ok: true });
}));

campaignsRouter.post('/trials/:id/closure/request', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadTrial(u, intParam(req.params.id));
  assertTrialManage(u, t);
  const b = z.object({ reason: z.enum(CLOSURE_REASONS), notes: z.string().trim().min(3).max(4000) }).parse(req.body);
  const status = effectiveTrialStatus({ status: t.status, startDate: ymd(t.startDate) }, todayLocal());
  const explicitDecline = b.reason !== 'No response';
  if (!['Fallback offer sent', 'Decision pending', 'Trial completed', 'Pending start'].includes(status)) throw unprocessable(`Closure cannot be requested while the trial is “${status}”.`);
  if (status === 'Decision pending' && !explicitDecline) throw unprocessable('For no response, send the fallback offer after the deadline first; explicit declines can close directly.');
  await prisma.$transaction(async (tx) => {
    await tx.trialEnrollment.update({ where: { id: t.id }, data: { status: 'Closure review', closureRequestedAt: new Date(), closureReason: b.reason, closureNotes: b.notes } });
    await activity(tx, 'client', t.clientId!, u.id, `Closure requested (${b.reason}): ${b.notes}`, 'trial');
    await audit(tx, u.id, 'trials.closure_requested', 'trial', t.id, b, req.ip);
  });
  await notify({ userIds: await usersWithPermission('trials.close'), type: 'trial.closure', title: `Approve trial closure: ${t.lead.name}`, body: `${b.reason} — ${b.notes}`, entityType: 'trial', entityId: t.id, link: `/trials/${t.id}` });
  res.json({ ok: true });
}));

campaignsRouter.post('/trials/:id/closure/decide', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'trials.close', 'Only management can approve a trial closure.');
  const t = await loadTrial(u, intParam(req.params.id));
  if (t.status !== 'Closure review') throw unprocessable('No closure is waiting for approval.');
  const b = z.object({ decision: z.enum(['approve', 'reject']), accountAction: z.string().max(4000).optional(), finalNoticeSentOn: isoDate.optional(), notes: z.string().max(4000).optional(), adSpendUsd: money.optional() }).parse(req.body);
  if (b.decision === 'approve') {
    if (!b.accountAction || b.accountAction.trim().length < 3) throw badRequest('Record the account action (client-owned accounts: remove company access only; company-owned trial resources: action taken under the agreement).');
    if (!b.finalNoticeSentOn) throw badRequest('Record the date the final notice was sent.');
  } else if ((b.notes ?? '').trim().length < 3) throw badRequest('Record why the closure was rejected.');
  await prisma.$transaction(async (tx) => {
    if (b.decision === 'approve') {
      const closed = t.closureReason === 'No response' ? 'Closed - no response' : 'Closed - declined';
      await tx.trialEnrollment.update({ where: { id: t.id }, data: { status: closed, closedAt: new Date(), closureApprovedById: u.id, accountAction: b.accountAction, finalNoticeAt: dateOnly(b.finalNoticeSentOn!), adSpendUsd: b.adSpendUsd ?? t.adSpendUsd, adReconciledAt: b.adSpendUsd ? new Date() : t.adReconciledAt, closureNotes: [t.closureNotes, b.notes].filter(Boolean).join('\n') } });
      await tx.trialMilestone.updateMany({ where: { trialId: t.id, status: 'Pending' }, data: { status: 'Cancelled' } });
      if (t.projectId) {
        await tx.task.updateMany({ where: { projectId: t.projectId, status: { notIn: ['Done'] } }, data: { status: 'Done', completedAt: new Date() } });
        await tx.project.update({ where: { id: t.projectId }, data: { status: 'Closed' } });
      }
      const activeSubs = t.clientId ? await tx.clientSubscription.count({ where: { clientId: t.clientId, status: 'Active' } }) : 0;
      if (t.clientId && !activeSubs && t.client?.status === 'Trial') await tx.client.update({ where: { id: t.clientId }, data: { status: 'Former' } });
      const lost = await stageFor(tx, 'Not interested');
      await tx.lead.update({ where: { id: t.leadId }, data: { campaignStatus: 'Not interested', statusReason: `Trial closed — ${t.closureReason}`, lostReason: `Trial closed — ${t.closureReason}: ${t.closureNotes ?? ''}`.slice(0, 2000), lostAt: dateOnly(todayLocal()), ...(lost ? { stageId: lost } : {}), nextFollowUpAt: null } });
      if (lost) await recordStageChange(tx, { leadId: t.leadId, from: t.lead.stageId, to: lost, userId: u.id, source: 'trial', reason: t.closureReason });
      await activity(tx, 'client', t.clientId!, u.id, `Trial closed (${t.closureReason}). Final notice ${b.finalNoticeSentOn}. Account action: ${b.accountAction}. No automatic deletion; records archived.`, 'trial');
    } else {
      await tx.trialEnrollment.update({ where: { id: t.id }, data: { status: 'Decision pending', closureNotes: [t.closureNotes, `Closure rejected: ${b.notes}`].filter(Boolean).join('\n') } });
      await activity(tx, 'client', t.clientId!, u.id, `Closure rejected: ${b.notes}`, 'trial');
    }
    await audit(tx, u.id, `trials.closure_${b.decision}`, 'trial', t.id, b, req.ip);
  });
  await notify({ userIds: [t.salesOwnerId], type: 'trial.closure', title: `Trial closure ${b.decision === 'approve' ? 'approved' : 'rejected'}: ${t.lead.name}`, body: b.notes ?? b.accountAction ?? '', entityType: 'trial', entityId: t.id, link: `/trials/${t.id}` });
  res.json({ ok: true });
}));

/** Administrators only: remove a trial record (milestones go with it; the lead, client and projects are kept). */
campaignsRouter.delete('/trials/:id', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'admin.delete', 'Only an administrator can delete a trial record.');
  const t = await loadTrial(u, intParam(req.params.id));
  if (t.status === 'Paid active') throw unprocessable('This trial converted to a paid client — keep it as the conversion record.');
  await prisma.$transaction(async (tx) => {
    await tx.fileObject.updateMany({ where: { entityType: 'trial', entityId: t.id }, data: { deletedAt: new Date() } });
    await tx.trialEnrollment.delete({ where: { id: t.id } });
    if (t.lead.campaignStatus === 'Trial enrolled' || t.lead.campaignStatus === 'Awaiting agreement / payment') await tx.lead.update({ where: { id: t.leadId }, data: { campaignStatus: 'Qualified' } });
    await activity(tx, 'lead', t.leadId, u.id, `Trial ${t.referenceNo} deleted by an administrator`, 'trial');
    await audit(tx, u.id, 'trials.deleted', 'trial', t.id, { snapshot: { ...t, milestones: t.milestones.length } }, req.ip);
  });
  res.status(204).end();
}));

campaignsRouter.post('/trials/:id/reopen', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'trials.close', 'Only management can reopen a closed trial.');
  const t = await loadTrial(u, intParam(req.params.id));
  if (!t.status.startsWith('Closed')) throw unprocessable('Only closed trials can be reopened.');
  const b = z.object({ notes: z.string().trim().min(3).max(4000) }).parse(req.body);
  await prisma.$transaction(async (tx) => {
    await tx.trialEnrollment.update({ where: { id: t.id }, data: { status: 'Decision pending', closedAt: null } });
    await tx.lead.update({ where: { id: t.leadId }, data: { campaignStatus: 'Trial enrolled', statusReason: null } });
    await activity(tx, 'client', t.clientId!, u.id, `Late reply — trial record reopened for a paid agreement (no free trial restart): ${b.notes}`, 'trial');
    await audit(tx, u.id, 'trials.reopened', 'trial', t.id, b, req.ip);
  });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ calendar
campaignsRouter.get('/campaigns/:id/calendar', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'campaigns.view');
  const c = await loadCampaign(u, intParam(req.params.id));
  const today = todayLocal();
  const q = z.object({ from: isoDate.default(addDays(today, -7)), to: isoDate.default(addDays(today, 30)) }).parse(req.query);
  const [milestones, leads] = await Promise.all([
    prisma.trialMilestone.findMany({ where: { dueDate: { gte: dateOnly(q.from), lte: dateOnly(q.to) }, trial: { AND: [trialWhere(u), { campaignId: c.id }] } }, include: { trial: { select: { id: true, referenceNo: true, salesOwnerId: true, marketingOwnerId: true, lead: { select: { name: true } } } } }, orderBy: { dueDate: 'asc' } }),
    prisma.lead.findMany({ where: { AND: [scopeWhere(leadDef, u), { campaignId: c.id, archived: false }] }, select: LEAD_SELECT }),
  ]);
  const names = await userNames([...leads.map((l) => l.ownerId), ...milestones.flatMap((m) => [m.trial.salesOwnerId, m.trial.marketingOwnerId])]);
  const events = [
    ...milestones.map((m) => ({ id: `m${m.id}`, kind: 'milestone', date: ymd(m.dueDate)!, title: m.label, subject: m.trial.lead.name, status: m.status, overdue: m.status === 'Pending' && ymd(m.dueDate)! < today, link: `/trials/${m.trial.id}`, owner: names[(m.owner === 'marketing' ? m.trial.marketingOwnerId : m.trial.salesOwnerId) ?? 0] ?? null })),
    ...leads.map((l) => withNext(l, c.settings)).filter((l) => l.next.dueAt && l.next.key !== 'none').map((l) => {
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(l.next.dueAt!);
      return { id: `l${l.id}`, kind: l.next.key === 'follow_up_call' ? 'call' : 'outreach', date: date < q.from && l.next.overdue ? today : date, title: l.next.label, subject: l.name, status: l.next.overdue ? 'Overdue' : 'Pending', overdue: l.next.overdue, link: `/campaigns/${c.id}?tab=leads&lead=${l.id}`, owner: l.ownerId ? names[l.ownerId] : null };
    }).filter((e) => e.date >= q.from && e.date <= q.to),
  ].sort((a, b) => a.date.localeCompare(b.date) || Number(b.overdue) - Number(a.overdue));
  res.json({ data: events, range: q });
}));

/** Lead detail for the campaign workspace drawer (timeline included). */
campaignsRouter.get('/campaign-leads/:id', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await loadLead(u, intParam(req.params.id));
  const full = await prisma.lead.findUnique({ where: { id: lead.id }, select: LEAD_SELECT });
  const timeline = await prisma.activity.findMany({ where: { entityType: 'lead', entityId: lead.id }, include: { user: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 100 });
  const names = await userNames([lead.ownerId]);
  res.json({ data: { ...withNext(full!, lead.campaign.settings), ownerName: lead.ownerId ? names[lead.ownerId] : null, campaign: { id: lead.campaign.id, name: lead.campaign.name, kind: lead.campaign.kind }, timeline: timeline.map((a) => ({ id: a.id, at: a.createdAt, kind: a.kind, body: a.body, user: a.user?.name ?? 'System' })), canManage: canReassignLeads(u), canReopen: can(u, 'campaigns.manage') || can(u, 'trials.close') } });
}));

export { seesAllTrials };

// ------------------------------------------------------------------ campaign lock & access (super admin)
function assertSuperAdmin(u: AuthUser) { if (!u.isAdmin || u.kind === 'CLIENT') throw forbidden('Only a super admin can lock campaigns and choose who has access.'); }

campaignsRouter.get('/campaigns/:id/access', route(async (req, res) => {
  const u = currentUser(req);
  assertSuperAdmin(u);
  const c = await loadCampaign(u, intParam(req.params.id));
  const [users, granted] = await Promise.all([
    prisma.user.findMany({ where: { active: true, kind: { not: 'CLIENT' } }, select: { id: true, name: true, email: true, role: { select: { name: true } } }, orderBy: { name: 'asc' } }),
    prisma.campaignAccess.findMany({ where: { campaignId: c.id }, select: { userId: true } }),
  ]);
  const ids = new Set(granted.map((g) => g.userId));
  res.json({ data: { locked: c.locked, ownerId: c.ownerId, users: users.map((x) => ({ id: x.id, name: x.name, email: x.email, role: x.role?.name ?? null, hasAccess: ids.has(x.id) })) } });
}));

campaignsRouter.put('/campaigns/:id/access', route(async (req, res) => {
  const u = currentUser(req);
  assertSuperAdmin(u);
  const c = await loadCampaign(u, intParam(req.params.id));
  const b = z.object({ locked: z.boolean(), userIds: z.array(z.number().int().positive()).max(1000) }).parse(req.body);
  const valid = (await prisma.user.findMany({ where: { id: { in: uniq(b.userIds) }, active: true, kind: { not: 'CLIENT' } }, select: { id: true } })).map((x) => x.id);
  const before = new Set((await prisma.campaignAccess.findMany({ where: { campaignId: c.id }, select: { userId: true } })).map((g) => g.userId));
  await prisma.$transaction(async (tx) => {
    await tx.salesCampaign.update({ where: { id: c.id }, data: { locked: b.locked } });
    await tx.campaignAccess.deleteMany({ where: { campaignId: c.id, userId: { notIn: valid } } });
    const added = valid.filter((id) => !before.has(id));
    if (added.length) await tx.campaignAccess.createMany({ data: added.map((userId) => ({ campaignId: c.id, userId })), skipDuplicates: true });
    await audit(tx, u.id, 'campaigns.access', 'sales-campaigns', c.id, { locked: b.locked, userIds: valid }, req.ip);
  });
  const added = valid.filter((id) => !before.has(id) && id !== u.id);
  if (b.locked && added.length) await notify({ userIds: added, type: 'campaign.access', title: `Campaign access: ${c.name}`, body: `${u.name} gave you access to the locked campaign ${c.code}.`, entityType: 'sales-campaigns', entityId: c.id, link: `/campaigns/${c.id}` });
  res.json({ data: { locked: b.locked, users: valid.length } });
}));

// ------------------------------------------------------------------ package proposals (Packages & scripts tab)
const canManageProposals = (u: AuthUser) => u.kind !== 'CLIENT' && (u.isAdmin || can(u, 'campaigns.manage'));
function assertManageProposals(u: AuthUser) { if (!canManageProposals(u)) throw forbidden('Only campaign managers and super admins can change package proposals.'); }

/** File access for proposal documents: campaign viewers read; campaign managers upload/delete. */
export async function canAccessCampaignProposal(u: AuthUser, id: number, write = false): Promise<boolean> {
  if (u.kind === 'CLIENT' || !can(u, 'campaigns.view') || (write && !canManageProposals(u))) return false;
  const pr = await prisma.campaignProposal.findUnique({ where: { id }, select: { campaign: { select: { id: true, locked: true, ownerId: true } } } });
  return !!pr && canOpenCampaign(u, pr.campaign);
}

async function loadProposal(u: AuthUser, id: number) {
  const pr = await prisma.campaignProposal.findUnique({ where: { id } });
  if (!pr) throw notFound('Proposal not found.');
  await loadCampaign(u, pr.campaignId);
  return pr;
}

campaignsRouter.get('/campaigns/:id/proposals', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'campaigns.view');
  const c = await loadCampaign(u, intParam(req.params.id));
  const rows = await prisma.campaignProposal.findMany({ where: { campaignId: c.id }, orderBy: [{ position: 'asc' }, { createdAt: 'desc' }] });
  const [files, pkgs] = await Promise.all([
    rows.length ? prisma.fileObject.findMany({ where: { entityType: 'campaign_proposal', entityId: { in: rows.map((r) => r.id) }, deletedAt: null }, select: { id: true, entityId: true, filename: true, mime: true, sizeBytes: true, createdAt: true }, orderBy: { createdAt: 'asc' } }) : [],
    prisma.servicePackage.findMany({ where: { id: { in: rows.map((r) => r.packageId).filter((x): x is number => !!x) } }, select: { id: true, name: true, code: true } }),
  ]);
  const names = await userNames(rows.map((r) => r.createdById));
  res.json({ data: rows.map((r) => ({ ...r, createdBy: r.createdById ? names[r.createdById] ?? null : null, package: pkgs.find((p) => p.id === r.packageId) ?? null, files: files.filter((f) => f.entityId === r.id) })), canManage: canManageProposals(u) });
}));

const proposalBody = z.object({ title: z.string().trim().min(2).max(190), description: z.string().max(8000).nullish(), packageId: z.number().int().positive().nullish(), position: z.number().int().min(0).max(9999).optional() });

campaignsRouter.post('/campaigns/:id/proposals', route(async (req, res) => {
  const u = currentUser(req);
  assertManageProposals(u);
  const c = await loadCampaign(u, intParam(req.params.id));
  const b = proposalBody.parse(req.body);
  const pr = await prisma.campaignProposal.create({ data: { campaignId: c.id, title: b.title, description: b.description || null, packageId: b.packageId ?? null, position: b.position ?? 0, createdById: u.id } });
  await audit(prisma, u.id, 'campaigns.proposal_created', 'sales-campaigns', c.id, { proposalId: pr.id, title: pr.title }, req.ip);
  res.status(201).json({ data: pr });
}));

campaignsRouter.put('/campaign-proposals/:id', route(async (req, res) => {
  const u = currentUser(req);
  assertManageProposals(u);
  const pr = await loadProposal(u, intParam(req.params.id));
  const b = proposalBody.parse(req.body);
  const saved = await prisma.campaignProposal.update({ where: { id: pr.id }, data: { title: b.title, description: b.description || null, packageId: b.packageId ?? null, ...(b.position !== undefined ? { position: b.position } : {}) } });
  await audit(prisma, u.id, 'campaigns.proposal_updated', 'sales-campaigns', pr.campaignId, { proposalId: pr.id, title: saved.title }, req.ip);
  res.json({ data: saved });
}));

campaignsRouter.delete('/campaign-proposals/:id', route(async (req, res) => {
  const u = currentUser(req);
  assertManageProposals(u);
  const pr = await loadProposal(u, intParam(req.params.id));
  await prisma.$transaction(async (tx) => {
    await tx.fileObject.updateMany({ where: { entityType: 'campaign_proposal', entityId: pr.id, deletedAt: null }, data: { deletedAt: new Date() } });
    await tx.campaignProposal.delete({ where: { id: pr.id } });
    await audit(tx, u.id, 'campaigns.proposal_deleted', 'sales-campaigns', pr.campaignId, { proposalId: pr.id, title: pr.title }, req.ip);
  });
  res.status(204).end();
}));
