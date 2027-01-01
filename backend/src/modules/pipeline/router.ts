/**
 * Sales pipeline — customer profile, email & call activities, conversion
 * probability (with history), meetings, follow-ups, reassignment and the
 * employee lead dashboard (performance figures live in modules/sales). Every lead read or write goes through
 * the lead record scope (own / team / all) of the caller's role.
 */
import { Router } from 'express';
import { z } from 'zod';
import { CALL_ACTIVITY_OUTCOMES, CALLING_FORM, callEvidenceIssues, callingFormIssues, commercialStage, LOST_CATEGORIES, MEETING_STATUSES, newLeadState, nextStages, PACKAGE_DISCUSSION, stageClock, stringList, COMMUNICATION_METHODS, COMMUNICATION_STATUSES, followUpAnyTimeToday, followUpState, localDate, addDays } from '@dulan/domain';
import { prisma, route, intParam, notFound, badRequest, conflict, forbidden, unprocessable, AppError, Prisma } from '../../lib/core.js';
import { audit, activity, notify, usersWithPermission } from '../../lib/services.js';
import { currentUser, can, staffOnly, AuthUser } from '../../middleware/auth.js';
import { resourceDef, scopeWhere } from '../resources/router.js';
import { userNames } from '../campaigns/service.js';
import { emailSchema, emailData } from '../research/router.js';
import { communicationHistory, communicationSummaries, isOverdue, localDateTime, notifyNewFollowUp, notifyOwnerChange, recordCommunication } from '../leads/service.js';
import { assertAssign, callFacts, canAssign, leadFailure, notifyAssignments, reassignLead, recordCall, salesperson, salesSettings, saveQualification, stageReadiness, syncFollowUp, voidCall, voidEvent } from '../sales/service.js';
import { stageCalendar } from '../sales/performance.js';

export const pipelineRouter = Router();
pipelineRouter.use('/sales', staffOnly);
const leadDef = resourceDef('leads');
const TZ = 'Asia/Colombo';
const today = () => localDate(new Date(), TZ);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

async function scopedLead(u: AuthUser, id: number, perm: 'leads.view' | 'leads.edit' = 'leads.view') {
  if (!can(u, perm)) throw forbidden();
  const lead = await prisma.lead.findFirst({ where: { AND: [{ id }, scopeWhere(leadDef, u, perm)] }, include: { stage: true, industry: { select: { name: true } } } });
  if (!lead) throw notFound('Lead not found.');
  return lead;
}

// ------------------------------------------------------------------ profile
pipelineRouter.get('/sales/leads/:id/profile', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id));
  const [research, emails, calls, meetings, proposals, probability, timeline, stages, campaign] = await Promise.all([
    lead.researchId ? prisma.leadResearch.findUnique({ where: { id: lead.researchId } }) : null,
    prisma.leadEmailActivity.findMany({ where: { leadId: lead.id }, orderBy: { sentAt: 'desc' } }),
    prisma.salesCall.findMany({ where: { leadId: lead.id }, orderBy: { callAt: 'desc' } }),
    prisma.meeting.findMany({ where: { leadId: lead.id }, orderBy: { startAt: 'desc' } }),
    prisma.proposal.findMany({ where: { leadId: lead.id }, select: { id: true, referenceNo: true, name: true, amount: true, status: true, validUntil: true, createdAt: true }, orderBy: { createdAt: 'desc' } }),
    prisma.leadProbabilityChange.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: 'desc' } }),
    prisma.activity.findMany({ where: { entityType: 'lead', entityId: lead.id }, orderBy: { createdAt: 'desc' }, take: 200 }),
    prisma.pipelineStage.findMany({ orderBy: { position: 'asc' } }),
    lead.campaignId ? prisma.salesCampaign.findUnique({ where: { id: lead.campaignId }, select: { id: true, name: true } }) : null,
  ]);
  const [emailFiles, researchFiles, callFiles] = await Promise.all([
    prisma.fileObject.findMany({ where: { entityType: 'email_activity', entityId: { in: emails.map((e) => e.id) }, deletedAt: null }, select: { id: true, entityId: true, filename: true, sizeBytes: true } }),
    research ? prisma.fileObject.findMany({ where: { entityType: 'lead_research', entityId: research.id, deletedAt: null }, select: { id: true, filename: true, sizeBytes: true, createdAt: true } }) : [],
    calls.length ? prisma.fileObject.findMany({ where: { entityType: 'sales_call', entityId: { in: calls.map((c) => c.id) }, deletedAt: null }, select: { id: true, entityId: true, filename: true, mime: true, sizeBytes: true } }) : [],
  ]);
  const [communications, summary, reminders] = await Promise.all([
    communicationHistory({ leadId: lead.id }), communicationSummaries('leadId', [lead.id]),
    prisma.emailOutbox.findMany({ where: { leadId: lead.id }, select: { id: true, recipient: true, subject: true, status: true, attempts: true, lastError: true, sentAt: true, createdAt: true, followUpAt: true }, orderBy: { createdAt: 'desc' }, take: 50 }),
  ]);
  const [qualification, contact, win, lostEvents, history, assignments, followUps, settings, packages, quotes, commercial, readiness] = await Promise.all([
    prisma.leadQualification.findUnique({ where: { leadId: lead.id } }), prisma.leadContactEvent.findUnique({ where: { leadId: lead.id } }), prisma.leadWinEvent.findUnique({ where: { leadId: lead.id } }),
    prisma.leadLostEvent.findMany({ where: { leadId: lead.id }, orderBy: { lostAt: 'desc' } }), prisma.leadStageHistory.findMany({ where: { leadId: lead.id }, orderBy: { enteredAt: 'desc' } }), prisma.leadAssignment.findMany({ where: { leadId: lead.id }, orderBy: { assignedAt: 'desc' } }),
    prisma.leadFollowUp.findMany({ where: { leadId: lead.id }, orderBy: { dueAt: 'desc' }, take: 50 }), salesSettings(),
    prisma.servicePackage.findMany({ where: { status: 'Published' }, select: { id: true, name: true, price: true }, orderBy: { name: 'asc' } }), prisma.quotation.count({ where: { leadId: lead.id, status: 'Accepted' } }), commercialFacts(lead), stageReadiness(u, lead.id),
  ]);
  const calendar = settings.dayMode === 'working' ? await stageCalendar() : undefined;
  const names = await userNames([...history.flatMap((h) => [h.userId, h.ownerId]), ...assignments.flatMap((a) => [a.fromUserId, a.toUserId, a.byUserId]), contact?.userId, win?.userId, qualification?.completedById, lead.assignedById, ...calls.map((c) => c.voidedById), lead.ownerId, lead.followUpClosedById, lead.approvedById, research?.researcherId, ...emails.map((e) => e.userId), ...calls.map((c) => c.userId), ...meetings.map((m) => m.organizerId), ...probability.map((p) => p.userId), ...timeline.map((t) => t.userId)]);
  const owner = lead.ownerId === u.id;
  const canEdit = can(u, 'leads.edit') && !!(await prisma.lead.findFirst({ where: { AND: [{ id: lead.id }, scopeWhere(leadDef, u, 'leads.edit')] }, select: { id: true } }));
  res.json({
    data: {
      lead: { ...lead, nextFollowUpAt: lead.nextFollowUpAt }, stages, campaign, names, communications, comm: summary.get(lead.id), reminders,
      research: research ? { ...research, urlKeys: undefined, sourceUrls: stringList(research.sourceUrls), profileUrls: stringList(research.profileUrls), opportunityFlags: stringList(research.opportunityFlags), services: stringList(research.services), files: researchFiles } : null,
      clock: stageClock({ stageKey: lead.stage.key, enteredAt: lead.stageEnteredAt, assigned: !!lead.ownerId, limits: settings.limits, mode: settings.dayMode, calendar }),
      contactState: lead.stage.key === 'new' ? newLeadState(lead.lastCallOutcome) : null, nextStages: nextStages(lead.stage.key), readiness, commercialStage: commercialStage({ ...commercial, won: lead.stage.isWon, interested: ['High', 'Medium'].includes(String((qualification?.data as Record<string, string> | null)?.interestLevel)), proposalAccepted: quotes > 0 || proposals.some((p) => p.status === 'Accepted'), verballyConfirmed: (lead.winProbability ?? 0) >= 90 }),
      qualification: qualification ? { data: qualification.data, completedAt: qualification.completedAt, completedBy: qualification.completedById ? names[qualification.completedById] : null, updatedAt: qualification.updatedAt, issues: callingFormIssues(qualification.data as Record<string, string>) } : null,
      callingForm: CALLING_FORM, packages: packages.map((p) => ({ ...p, price: String(p.price) })), lostCategories: LOST_CATEGORIES, meetingStatuses: MEETING_STATUSES, packageStatuses: PACKAGE_DISCUSSION,
      contactEvent: contact && !contact.voidedAt ? { at: contact.contactedAt, user: names[contact.userId] ?? null } : null, winEvent: win && !win.voidedAt ? { at: win.wonAt, user: win.userId ? names[win.userId] : null, value: String(win.value) } : null,
      lostEvents, stageHistory: history.map((h) => ({ id: h.id, at: h.enteredAt, from: stages.find((s) => s.key === h.fromKey)?.name ?? null, to: stages.find((s) => s.key === h.toKey)?.name ?? h.toKey, by: h.userId ? names[h.userId] : 'System', owner: h.ownerId ? names[h.ownerId] : null, reason: h.reason, source: h.source })),
      assignments: assignments.map((a) => ({ id: a.id, at: a.assignedAt, from: a.fromUserId ? names[a.fromUserId] : null, to: a.toUserId ? names[a.toUserId] : null, by: a.byUserId ? names[a.byUserId] : null, reason: a.reason, bulk: a.bulk })), followUps,
      emails: emails.map((e) => ({ ...e, user: e.userId ? names[e.userId] : null, files: emailFiles.filter((f) => f.entityId === e.id) })),
      calls: calls.map((c) => { const files = callFiles.filter((f) => f.entityId === c.id); return { ...c, user: names[c.userId] ?? null, voidedBy: c.voidedById ? names[c.voidedById] : null, files, missing: c.voidedAt || !c.purpose ? [] : callEvidenceIssues(callFacts(c, files.some((f) => f.mime.startsWith('image/'))), settings.minCallSeconds).map((i) => i.message) }; }),
      meetings: meetings.map((m) => ({ ...m, organizer: names[m.organizerId] ?? null })),
      proposals, probability: probability.map((p) => ({ ...p, user: p.userId ? names[p.userId] : null })),
      timeline: timeline.map((t) => ({ id: t.id, at: t.createdAt, kind: t.kind, body: t.body, user: t.userId ? names[t.userId] : 'System' })),
      can: { edit: canEdit, reassign: canAssign(u, false, !!lead.ownerId), correct: can(u, 'sales.corrections.manage'), prioritise: can(u, 'leads.assign') || can(u, 'leads.reassign'), convert: can(u, 'sales.deals.manage'), isOwner: owner, logCall: canEdit, logEmail: canEdit },
      callOutcomes: CALL_ACTIVITY_OUTCOMES,
    },
  });
}));

/** Invoice and payment facts of the customer this lead became. An issued invoice or an unchecked slip is shown as what it is. */
async function commercialFacts(lead: { clientId: number | null }) {
  if (!lead.clientId) return { invoiced: false, slipPending: false, verifiedPayment: false };
  const [invoiced, slip, paid] = await Promise.all([
    prisma.invoice.count({ where: { clientId: lead.clientId, status: { in: ['ISSUED', 'PARTIAL', 'PAID'] } } }), prisma.paymentSubmission.count({ where: { status: 'Pending', invoice: { clientId: lead.clientId } } }),
    prisma.receipt.count({ where: { voidJournalId: null, invoice: { clientId: lead.clientId, status: { not: 'VOID' } } } }),
  ]);
  return { invoiced: invoiced > 0, slipPending: slip > 0, verifiedPayment: paid > 0 };
}

// ------------------------------------------------------------------ outreach & follow-ups
/** WhatsApp / email / contact form, recorded by the employee (not verified delivery). */
export const communicationSchema = z.object({ method: z.enum(COMMUNICATION_METHODS), status: z.enum(COMMUNICATION_STATUSES).default('confirmed'), notes: z.string().trim().max(2000).nullish() });
pipelineRouter.post('/sales/leads/:id/communications', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const b = communicationSchema.parse(req.body);
  const r = await recordCommunication({ leadId: lead.id, researchId: lead.researchId, campaignId: lead.campaignId }, u, { ...b, recipient: lead.email });
  res.status(r.duplicate ? 200 : 201).json({ data: r });
}));

/** Schedule, complete or cancel the lead's follow-up. Completing can schedule the next one in the same step. */
pipelineRouter.post('/sales/leads/:id/follow-up', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const b = z.object({ action: z.enum(['schedule', 'complete', 'cancel']), at: z.string().datetime({ offset: true }).nullish(), note: z.string().trim().max(2000).nullish() }).parse(req.body);
  if (lead.stage.isWon || lead.stage.isLost) throw unprocessable('This lead is closed. Reopen it before changing the follow-up.');
  const at = b.at ? new Date(b.at) : null;
  if (at && at <= new Date()) throw badRequest('Choose a follow-up time in the future.');
  if (b.action === 'schedule' && !at) throw badRequest('Choose the follow-up date and time.');
  if (b.action !== 'schedule' && !lead.nextFollowUpAt) throw unprocessable('There is no scheduled follow-up.');
  if (b.action === 'cancel' && (b.note ?? '').length < 3) throw badRequest('Record why the follow-up is cancelled.');
  const closing = b.action !== 'schedule';
  const next = b.action === 'cancel' ? null : at;
  await prisma.$transaction(async (tx) => {
    // The date check makes a double click, or two people closing the same follow-up, count once.
    const done = await tx.lead.updateMany({ where: { id: lead.id, nextFollowUpAt: lead.nextFollowUpAt }, data: { nextFollowUpAt: next, ...(closing ? { followUpStatus: b.action === 'complete' ? 'completed' : 'cancelled', lastFollowUpAt: lead.nextFollowUpAt, followUpClosedAt: new Date(), followUpClosedById: u.id } : {}) } });
    if (!done.count) throw conflict('This follow-up was just changed by someone else. Refresh and try again.');
    const text = b.action === 'complete' ? 'Follow-up completed' : b.action === 'cancel' ? 'Follow-up cancelled' : `Follow-up ${lead.nextFollowUpAt ? 'rescheduled' : 'scheduled'} for ${localDateTime(at!)}`;
    await syncFollowUp(tx, lead.id, u.id);
    await activity(tx, 'lead', lead.id, u.id, `${text}${b.note ? `: ${b.note}` : ''}${b.action === 'complete' && next ? ` · next follow-up ${localDateTime(next)}` : ''}`, 'followup', { action: b.action, from: lead.nextFollowUpAt, to: next });
    await audit(tx, u.id, `leads.followup_${b.action}`, 'leads', lead.id, { from: lead.nextFollowUpAt, to: next, note: b.note }, req.ip);
  });
  if (next) await notifyNewFollowUp(lead, next, u.id);
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ activities
pipelineRouter.post('/sales/leads/:id/emails', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const data = emailData(emailSchema.parse(req.body));
  const e = await prisma.$transaction(async (tx) => {
    const row = await tx.leadEmailActivity.create({ data: { ...data, leadId: lead.id, researchId: lead.researchId, userId: u.id } });
    await activity(tx, 'lead', lead.id, u.id, `Email to ${data.recipient}: “${data.subject}” — ${data.replyStatus}${data.replyContent ? `. Reply: ${data.replyContent.slice(0, 300)}` : ''}`, 'email', { emailActivityId: row.id });
    if (data.followUpDate) await tx.lead.update({ where: { id: lead.id }, data: { nextFollowUpAt: data.followUpDate } });
    return row;
  });
  if (data.followUpDate) await notifyNewFollowUp(lead, data.followUpDate, u.id);
  res.status(201).json({ data: e });
}));

pipelineRouter.put('/sales/leads/:id/emails/:emailId', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const e = await prisma.leadEmailActivity.findFirst({ where: { id: intParam(req.params.emailId, 'emailId'), leadId: lead.id } });
  if (!e) throw notFound();
  const data = emailData(emailSchema.parse(req.body));
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.leadEmailActivity.update({ where: { id: e.id }, data });
    if (data.replyStatus !== e.replyStatus) await activity(tx, 'lead', lead.id, u.id, `Email “${data.subject}”: reply status ${e.replyStatus} → ${data.replyStatus}${data.replyContent ? `. ${data.replyContent.slice(0, 300)}` : ''}`, 'email', { emailActivityId: e.id });
    if (data.followUpDate) await tx.lead.update({ where: { id: lead.id }, data: { nextFollowUpAt: data.followUpDate } });
    return row;
  });
  res.json({ data: updated });
}));

pipelineRouter.delete('/sales/leads/:id/emails/:emailId', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const e = await prisma.leadEmailActivity.findFirst({ where: { id: intParam(req.params.emailId, 'emailId'), leadId: lead.id } });
  if (!e) throw notFound();
  if (e.userId !== u.id && !can(u, 'admin.delete')) throw forbidden('Only the sender or an administrator can delete this email record.');
  await prisma.$transaction(async (tx) => {
    await tx.fileObject.updateMany({ where: { entityType: 'email_activity', entityId: e.id }, data: { deletedAt: new Date() } });
    await tx.leadEmailActivity.delete({ where: { id: e.id } });
    await activity(tx, 'lead', lead.id, u.id, `Email record “${e.subject}” deleted`, 'email');
    await audit(tx, u.id, 'leads.email_deleted', 'leads', lead.id, { snapshot: e }, req.ip);
  });
  res.status(204).end();
}));

/** Calls are never erased: a wrong record is voided with a reason and stays in the history. */
pipelineRouter.delete('/sales/leads/:id/calls/:callId', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const b = z.object({ reason: z.string().trim().min(3).max(2000) }).safeParse({ reason: req.body?.reason ?? req.query.reason });
  if (!b.success) throw badRequest('Record why this call is removed.');
  await voidCall(u, lead.id, intParam(req.params.callId, 'callId'), b.data.reason, req.ip);
  res.status(204).end();
}));

const callSchema = z.object({
  callAt: z.string().datetime({ offset: true }), contactNumber: z.string().trim().max(40).nullish(), contactPerson: z.string().max(190).nullish(), duration: z.number().int().min(0).max(600).optional(), durationSeconds: z.number().int().min(0).max(36_000).optional(), outcome: z.enum(CALL_ACTIVITY_OUTCOMES),
  customerResponse: z.string().max(4000).nullish(), requirements: z.string().max(4000).nullish(), objections: z.string().max(4000).nullish(), followUpDate: isoDate.nullish(), remarks: z.string().max(4000).nullish(),
  meetingStatus: z.enum(MEETING_STATUSES).nullish(), noMeetingReason: z.string().max(2000).nullish(), packageStatus: z.enum(PACKAGE_DISCUSSION).nullish(), nextAction: z.string().trim().max(500).nullish(), requestKey: z.string().max(64).nullish(),
  recordingUrl: z.union([z.literal(''), z.string().trim().max(500).url('Enter the full OneDrive link (https://…).').refine((v) => v.toLowerCase().startsWith('https://'), 'The recording link must start with https://')]).nullish(),
  recordingConfirmed: z.boolean().default(false),
});

/** File access for call evidence: anyone who can see the lead views; the caller, a sales reviewer or an admin changes. */
export async function canAccessSalesCall(u: AuthUser, id: number, write = false): Promise<boolean> {
  if (u.kind === 'CLIENT') return false;
  const c = await prisma.salesCall.findUnique({ where: { id }, select: { userId: true, leadId: true } });
  if (!c?.leadId) return !!c && (c.userId === u.id || u.isAdmin);
  const perm = write ? 'leads.edit' : 'leads.view';
  if (!can(u, perm) || !(await prisma.lead.findFirst({ where: { AND: [{ id: c.leadId }, scopeWhere(leadDef, u, perm)] }, select: { id: true } }))) return false;
  return !write || c.userId === u.id || u.isAdmin || can(u, 'sales.calls.review');
}
pipelineRouter.post('/sales/leads/:id/calls', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const { duration, ...b } = callSchema.parse(req.body);
  if (b.outcome === 'Other' && !b.remarks?.trim() && !b.customerResponse?.trim()) throw badRequest('Describe what happened on the call.');
  const call = await recordCall(u, lead.id, { ...b, callAt: new Date(b.callAt), durationSeconds: b.durationSeconds ?? (duration ?? 0) * 60 });
  res.status(201).json({ data: call });
}));

/** The customer calling form. It can be saved unfinished; it must be complete before the lead moves to Contacted. */
pipelineRouter.put('/sales/leads/:id/qualification', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const keys = CALLING_FORM.flatMap((s) => s.fields.map((x) => x.key)) as [string, ...string[]];
  const b = z.object({ data: z.record(z.enum(keys), z.string().max(4000).nullish()) }).parse(req.body);
  res.json({ data: await saveQualification(u, lead.id, b.data, req.ip) });
}));

/** Authorised corrections of a counted contact or win. */
pipelineRouter.post('/sales/leads/:id/void', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id));
  const b = z.object({ kind: z.enum(['contact', 'win']), reason: z.string().trim().min(5, 'Explain the correction.').max(2000) }).parse(req.body);
  await voidEvent(u, b.kind, lead.id, b.reason, req.ip);
  res.json({ ok: true });
}));

pipelineRouter.post('/sales/leads/:id/probability', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const b = z.object({ value: z.number().int().min(0).max(100), reason: z.string().trim().min(5, 'Explain the change (at least a few words).').max(2000) }).parse(req.body);
  if (b.value === (lead.winProbability ?? null)) throw badRequest('The probability is unchanged.');
  if (b.value === 100 && !lead.stage.isWon) throw unprocessable('100% is set only when the customer is converted (paid agreement and payment confirmed). Use the Convert action.');
  if (lead.stage.isWon && b.value < 100) throw unprocessable('This customer is converted; the probability stays at 100%.');
  await prisma.$transaction(async (tx) => {
    await tx.lead.update({ where: { id: lead.id }, data: { winProbability: b.value } });
    await tx.leadProbabilityChange.create({ data: { leadId: lead.id, fromPct: lead.winProbability, toPct: b.value, reason: b.reason, userId: u.id } });
    await activity(tx, 'lead', lead.id, u.id, `Conversion probability ${lead.winProbability ?? '—'}% → ${b.value}%: ${b.reason}`, 'probability');
  });
  res.json({ ok: true });
}));

pipelineRouter.put('/sales/leads/:id/details', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const b = z.object({ requirements: z.string().max(8000).nullish(), nextFollowUpAt: isoDate.nullish(), priority: z.enum(['High', 'Medium', 'Low']).nullish() }).strict().parse(req.body);
  if (b.priority !== undefined && b.priority !== lead.priority && !can(u, 'leads.assign') && !can(u, 'leads.reassign')) throw forbidden('Only a manager who assigns leads can change the priority.');
  const data: Prisma.LeadUpdateInput = {};
  if (b.requirements !== undefined) data.requirements = b.requirements;
  if (b.nextFollowUpAt !== undefined) data.nextFollowUpAt = b.nextFollowUpAt ? new Date(`${b.nextFollowUpAt}T03:30:00.000Z`) : null;
  if (b.nextFollowUpAt === null && lead.nextFollowUpAt) Object.assign(data, { followUpStatus: 'cancelled', lastFollowUpAt: lead.nextFollowUpAt, followUpClosedAt: new Date(), followUpClosedById: u.id });
  if (b.priority !== undefined) data.priority = b.priority;
  await prisma.$transaction(async (tx) => {
    await tx.lead.update({ where: { id: lead.id }, data });
    if (b.nextFollowUpAt !== undefined) await syncFollowUp(tx, lead.id, u.id);
    const parts = [b.requirements !== undefined && 'requirements updated', b.nextFollowUpAt !== undefined && `next follow-up ${b.nextFollowUpAt ?? 'cleared'}`, b.priority !== undefined && b.priority !== lead.priority && `priority ${lead.priority ?? '—'} → ${b.priority}`].filter(Boolean);
    if (parts.length) await activity(tx, 'lead', lead.id, u.id, `Lead ${parts.join(', ')}`, 'update');
  });
  res.json({ ok: true });
}));

pipelineRouter.post('/sales/leads/:id/meetings', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const b = z.object({ title: z.string().trim().min(2).max(190), startAt: z.string().datetime({ offset: true }), minutes: z.number().int().min(15).max(480).default(60), location: z.string().max(255).nullish(), notes: z.string().max(4000).nullish() }).parse(req.body);
  const startAt = new Date(b.startAt);
  const m = await prisma.$transaction(async (tx) => {
    const row = await tx.meeting.create({ data: { title: b.title, leadId: lead.id, clientId: lead.clientId, organizerId: u.id, startAt, endAt: new Date(startAt.getTime() + b.minutes * 60_000), location: b.location, notes: b.notes, attendees: lead.ownerId && lead.ownerId !== u.id ? { create: { userId: lead.ownerId } } : undefined } });
    await tx.lead.update({ where: { id: lead.id }, data: { nextFollowUpAt: startAt } });
    await activity(tx, 'lead', lead.id, u.id, `Meeting scheduled: ${b.title} on ${startAt.toISOString()}`, 'meeting', { meetingId: row.id });
    return row;
  });
  if (lead.ownerId && lead.ownerId !== u.id) await notify({ userIds: [lead.ownerId], type: 'meeting.upcoming', title: `Meeting scheduled: ${lead.name}`, body: `${b.title} — ${startAt.toISOString()}`, entityType: 'lead', entityId: lead.id, link: `/sales/leads/${lead.id}` });
  res.status(201).json({ data: m });
}));

pipelineRouter.post('/sales/leads/:id/reassign', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id));
  assertAssign(u, false, !!lead.ownerId);
  const b = z.object({ ownerId: z.number().int().positive(), commMethod: z.enum(['email', 'outbound']).optional(), reason: z.string().trim().min(3).max(2000) }).parse(req.body);
  const owner = await salesperson(b.ownerId);
  if (owner.id === lead.ownerId && (!b.commMethod || b.commMethod === lead.commMethod)) throw badRequest('Nothing changes — choose another employee or communication method.');
  const r = await reassignLead(u, lead.id, owner, { reason: b.reason, commMethod: b.commMethod }, req.ip);
  const how = `${b.commMethod ? `${b.commMethod === 'email' ? 'Continue by email' : 'Contact by phone'} — ` : ''}${b.reason}`;
  await notifyOwnerChange(lead, r.from, owner.id, u, how);
  if (owner.id === r.from && owner.id !== u.id) await notify({ userIds: [owner.id], type: 'lead.reassigned', title: `Communication method changed: ${lead.name}`, body: how, entityType: 'lead', entityId: lead.id, link: `/sales/leads/${lead.id}` });
  res.json({ ok: true });
}));

/** Many leads to one salesperson. Each lead keeps its stage, history, calling form and follow-ups. */
pipelineRouter.post('/sales/leads/bulk-reassign', route(async (req, res) => {
  const u = currentUser(req);
  const b = z.object({ leads: z.array(z.object({ id: z.number().int().positive(), ownerId: z.number().int().positive().nullable() })).min(1).max(1000), ownerId: z.number().int().positive(), reason: z.string().trim().min(3).max(2000) }).parse(req.body);
  const rows = [...new Map(b.leads.map((l) => [l.id, l])).values()];
  assertAssign(u, rows.length > 1, true);
  const owner = await salesperson(b.ownerId);
  const found = await prisma.lead.findMany({ where: { AND: [{ id: { in: rows.map((r) => r.id) } }, scopeWhere(leadDef, u)] }, select: { id: true, ownerId: true, name: true } });
  if (found.length !== rows.length) throw notFound('Some of the selected leads no longer exist or are not visible to you. Refresh and try again.');
  const moved = found.filter((l) => rows.find((r) => r.id === l.id)!.ownerId !== l.ownerId);
  if (moved.length) throw new AppError(409, 'OWNER_CHANGED', `${moved.length} selected lead(s) changed salesperson in the meantime (${moved.slice(0, 3).map((l) => l.name).join(', ')}). Refresh and try again; nothing was changed.`, { leadIds: moved.map((l) => l.id) });
  const done: { id: number; name: string; from: number | null }[] = [];
  const failed: { id: number; message: string }[] = [];
  for (const l of found) {
    try { const r = await reassignLead(u, l.id, owner, { reason: b.reason, bulk: true }, req.ip); if (r.changed) done.push({ id: l.id, name: l.name, from: r.from }); }
    catch (e) { const problem = leadFailure(e, l.name, { leadId: l.id }); if (found.length === 1) throw problem; failed.push({ id: l.id, message: problem.message }); }
  }
  await notifyAssignments(u, owner, done, b.reason);
  res.json({ data: { reassigned: done.length, unchanged: found.length - done.length - failed.length, failed } });
}));

// ------------------------------------------------------------------ dashboards
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

pipelineRouter.get('/sales/my-leads', route(async (req, res) => {
  const u = currentUser(req);
  if (!can(u, 'leads.view')) throw forbidden();
  const dueToday = (l: { nextFollowUpAt: Date | null }) => followUpState(l) === 'today';
  const leads = await prisma.lead.findMany({ where: { ownerId: u.id, archived: false }, select: { id: true, referenceNo: true, name: true, contactPerson: true, phone: true, priority: true, commMethod: true, winProbability: true, nextFollowUpAt: true, assignedAt: true, updatedAt: true, stage: { select: { name: true, isWon: true, isLost: true } } }, orderBy: { updatedAt: 'desc' }, take: 500 });
  const open = leads.filter((l) => !l.stage.isWon && !l.stage.isLost);
  const ids = leads.map((l) => l.id);
  const [meetings, recent] = await Promise.all([
    prisma.meeting.findMany({ where: { startAt: { gte: new Date(), lte: new Date(Date.now() + 14 * 86400_000) }, OR: [{ organizerId: u.id }, { attendees: { some: { userId: u.id } } }, { leadId: { in: ids } }] }, select: { id: true, title: true, startAt: true, location: true, leadId: true }, orderBy: { startAt: 'asc' }, take: 20 }),
    prisma.activity.findMany({ where: { entityType: 'lead', entityId: { in: ids } }, orderBy: { createdAt: 'desc' }, take: 15 }),
  ]);
  const probs = open.map((l) => l.winProbability).filter((x): x is number => x != null);
  const assignedTotal = leads.filter((l) => l.assignedAt).length;
  const convertedMine = leads.filter((l) => l.stage.isWon).length;
  const leadName = new Map(leads.map((l) => [l.id, l.name]));
  res.json({
    data: {
      kpis: { assigned: open.length, newAssignments: open.filter((l) => l.assignedAt && l.assignedAt > new Date(Date.now() - 7 * 86400_000)).length, today: open.filter(dueToday).length, overdue: open.filter((l) => isOverdue(l)).length, avgProbability: probs.length ? Math.round(probs.reduce((a, b) => a + b, 0) / probs.length) : null, converted: convertedMine, conversionRate: pct(convertedMine, assignedTotal || leads.length) },
      newAssignments: open.filter((l) => l.assignedAt && l.assignedAt > new Date(Date.now() - 7 * 86400_000)),
      todayFollowUps: open.filter(dueToday),
      overdue: open.filter((l) => isOverdue(l)).sort((a, b) => +a.nextFollowUpAt! - +b.nextFollowUpAt!),
      highPriority: open.filter((l) => l.priority === 'High'),
      meetings: meetings.map((m) => ({ ...m, leadName: m.leadId ? leadName.get(m.leadId) ?? null : null })),
      recent: recent.map((a) => ({ id: a.id, at: a.createdAt, kind: a.kind, body: a.body, leadId: a.entityId, leadName: leadName.get(a.entityId) ?? '' })),
      leads: open,
    },
  });
}));

/** Daily reminder of the follow-ups due today. Overdue ones are handled by overdueFollowUpSweep every few minutes. */
export async function followUpSweep(): Promise<number> {
  const t = today();
  const endToday = new Date(`${addDays(t, 1)}T00:00:00+05:30`);
  const stages = await prisma.pipelineStage.findMany({ where: { OR: [{ isWon: true }, { isLost: true }] }, select: { id: true } });
  const leads = await prisma.lead.findMany({ where: { archived: false, ownerId: { not: null }, nextFollowUpAt: { gte: followUpAnyTimeToday(), lt: endToday }, stageId: { notIn: stages.map((s) => s.id) } }, select: { id: true, name: true, ownerId: true, nextFollowUpAt: true }, take: 5000 });
  for (const l of leads) {
    if (isOverdue(l)) continue;
    await notify({ userIds: [l.ownerId], type: 'lead.followup_due', title: `Follow-up today: ${l.name}`, body: 'Contact the customer today and record the outcome.', entityType: 'lead', entityId: l.id, link: `/sales/leads/${l.id}`, dedupeKey: `lead-fu-${l.id}-${t}` });
  }
  return leads.length;
}

/** Notify sales management and the owner when a customer is converted. */
export async function notifyConverted(leadId: number, actorId: number) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { name: true, ownerId: true } });
  if (!lead) return;
  await notify({ userIds: [...(await usersWithPermission('sales.performance.view')), lead.ownerId].filter((x) => x && x !== actorId), type: 'lead.converted', title: `Customer converted: ${lead.name}`, body: 'The lead was won and converted to a customer.', entityType: 'lead', entityId: leadId, link: `/sales/leads/${leadId}` });
}
