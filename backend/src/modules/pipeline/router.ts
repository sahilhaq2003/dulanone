/**
 * Sales pipeline — customer profile, email & call activities, conversion
 * probability (with history), meetings, follow-ups, reassignment, and the
 * management / employee lead dashboards. Every lead read or write goes through
 * the lead record scope (own / team / all) of the caller's role.
 */
import { Router } from 'express';
import { z } from 'zod';
import { CALL_OUTCOMES, COMMUNICATION_METHODS, COMMUNICATION_STATUSES, followUpAnyTimeToday, followUpState, localDate, addDays } from '@dulan/domain';
import { prisma, route, intParam, notFound, badRequest, conflict, forbidden, unprocessable, dateOnly, ymd, Prisma } from '../../lib/core.js';
import { audit, activity, notify, usersWithPermission } from '../../lib/services.js';
import { currentUser, can, staffOnly, AuthUser } from '../../middleware/auth.js';
import { resourceDef, scopeWhere } from '../resources/router.js';
import { userNames } from '../campaigns/service.js';
import { emailSchema, emailData } from '../research/router.js';
import { communicationHistory, communicationSummaries, isOverdue, localDateTime, notifyNewFollowUp, notifyOwnerChange, recordCommunication } from '../leads/service.js';

export const pipelineRouter = Router();
pipelineRouter.use('/sales', staffOnly);
const leadDef = resourceDef('leads');
const TZ = 'Asia/Colombo';
const today = () => localDate(new Date(), TZ);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

async function scopedLead(u: AuthUser, id: number, perm: 'leads.view' | 'leads.edit' = 'leads.view') {
  if (!can(u, perm)) throw forbidden();
  const lead = await prisma.lead.findFirst({ where: { AND: [{ id }, scopeWhere(leadDef, u, perm)] }, include: { stage: true } });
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
  const names = await userNames([lead.ownerId, lead.followUpClosedById, lead.approvedById, research?.researcherId, ...emails.map((e) => e.userId), ...calls.map((c) => c.userId), ...meetings.map((m) => m.organizerId), ...probability.map((p) => p.userId), ...timeline.map((t) => t.userId)]);
  const owner = lead.ownerId === u.id;
  const canEdit = can(u, 'leads.edit') && !!(await prisma.lead.findFirst({ where: { AND: [{ id: lead.id }, scopeWhere(leadDef, u, 'leads.edit')] }, select: { id: true } }));
  res.json({
    data: {
      lead: { ...lead, nextFollowUpAt: lead.nextFollowUpAt }, stages, campaign, names, communications, comm: summary.get(lead.id), reminders,
      research: research ? { ...research, files: researchFiles } : null,
      emails: emails.map((e) => ({ ...e, user: e.userId ? names[e.userId] : null, files: emailFiles.filter((f) => f.entityId === e.id) })),
      calls: calls.map((c) => ({ ...c, user: names[c.userId] ?? null, files: callFiles.filter((f) => f.entityId === c.id) })),
      meetings: meetings.map((m) => ({ ...m, organizer: names[m.organizerId] ?? null })),
      proposals, probability: probability.map((p) => ({ ...p, user: p.userId ? names[p.userId] : null })),
      timeline: timeline.map((t) => ({ id: t.id, at: t.createdAt, kind: t.kind, body: t.body, user: t.userId ? names[t.userId] : 'System' })),
      can: { edit: canEdit, reassign: can(u, 'leads.approve'), convert: can(u, 'sales.deals.manage'), isOwner: owner, logCall: canEdit, logEmail: canEdit },
      callOutcomes: CALL_OUTCOMES,
    },
  });
}));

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

pipelineRouter.delete('/sales/leads/:id/calls/:callId', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await scopedLead(u, intParam(req.params.id), 'leads.edit');
  const c = await prisma.salesCall.findFirst({ where: { id: intParam(req.params.callId, 'callId'), leadId: lead.id } });
  if (!c) throw notFound();
  if (c.userId !== u.id && !can(u, 'admin.delete') && !can(u, 'sales.calls.review')) throw forbidden('Only the caller, a sales reviewer or an administrator can delete this call record.');
  await prisma.$transaction(async (tx) => {
    await tx.salesCall.delete({ where: { id: c.id } });
    await activity(tx, 'lead', lead.id, u.id, `Call record of ${c.callAt.toISOString().slice(0, 16).replace('T', ' ')} (${c.outcome ?? '—'}) deleted`, 'call');
    await audit(tx, u.id, 'leads.call_deleted', 'leads', lead.id, { snapshot: c }, req.ip);
  });
  res.status(204).end();
}));

const callSchema = z.object({
  callAt: z.string().datetime({ offset: true }), contactPerson: z.string().max(190).nullish(), duration: z.number().int().min(0).max(600).default(0), outcome: z.enum(CALL_OUTCOMES),
  customerResponse: z.string().max(4000).nullish(), requirements: z.string().max(4000).nullish(), objections: z.string().max(4000).nullish(), followUpDate: isoDate.nullish(), remarks: z.string().max(4000).nullish(),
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
  const b = callSchema.parse(req.body);
  if (new Date(b.callAt).getTime() > Date.now() + 5 * 60_000) throw badRequest('The call time cannot be in the future.');
  const call = await prisma.$transaction(async (tx) => {
    const row = await tx.salesCall.create({ data: { leadId: lead.id, userId: u.id, callAt: new Date(b.callAt), duration: b.duration, outcome: b.outcome, contactPerson: b.contactPerson, customerResponse: b.customerResponse, requirements: b.requirements, objections: b.objections, followUpDate: b.followUpDate ? dateOnly(b.followUpDate) : null, remarks: b.remarks, recordingUrl: b.recordingUrl || null, recordingConfirmed: b.recordingConfirmed, notes: [b.customerResponse, b.remarks].filter(Boolean).join(' — ') || null } });
    const data: Prisma.LeadUpdateInput = { lastCallAt: new Date(b.callAt), lastCallOutcome: b.outcome };
    if (b.followUpDate) data.nextFollowUpAt = dateOnly(b.followUpDate); // replaces the follow-up this call was for
    if (b.requirements?.trim()) data.requirements = [lead.requirements, `${ymd(new Date(b.callAt))}: ${b.requirements}`].filter(Boolean).join('\n');
    await tx.lead.update({ where: { id: lead.id }, data });
    await activity(tx, 'lead', lead.id, u.id, `Call (${b.duration} min) — ${b.outcome}${b.contactPerson ? ` with ${b.contactPerson}` : ''}${b.customerResponse ? `: ${b.customerResponse}` : ''}${b.objections ? ` · Objections: ${b.objections}` : ''}${b.recordingConfirmed ? ' · Recording added to OneDrive' : ''}`, 'call', { salesCallId: row.id });
    return row;
  });
  if (b.followUpDate) await notifyNewFollowUp(lead, dateOnly(b.followUpDate), u.id);
  res.status(201).json({ data: call });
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
  if (b.priority !== undefined && b.priority !== lead.priority && !can(u, 'leads.approve')) throw forbidden('Only an approver can change the priority.');
  const data: Prisma.LeadUpdateInput = {};
  if (b.requirements !== undefined) data.requirements = b.requirements;
  if (b.nextFollowUpAt !== undefined) data.nextFollowUpAt = b.nextFollowUpAt ? new Date(`${b.nextFollowUpAt}T03:30:00.000Z`) : null;
  if (b.nextFollowUpAt === null && lead.nextFollowUpAt) Object.assign(data, { followUpStatus: 'cancelled', lastFollowUpAt: lead.nextFollowUpAt, followUpClosedAt: new Date(), followUpClosedById: u.id });
  if (b.priority !== undefined) data.priority = b.priority;
  await prisma.$transaction(async (tx) => {
    await tx.lead.update({ where: { id: lead.id }, data });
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
  if (!can(u, 'leads.approve')) throw forbidden('Only a lead approver can reassign leads.');
  const lead = await scopedLead(u, intParam(req.params.id));
  const b = z.object({ ownerId: z.number().int().positive(), commMethod: z.enum(['email', 'outbound']), reason: z.string().trim().min(3).max(2000) }).parse(req.body);
  const owner = await prisma.user.findFirst({ where: { id: b.ownerId, active: true, kind: 'STAFF' }, select: { id: true, name: true } });
  if (!owner) throw badRequest('Choose an active employee.');
  if (owner.id === lead.ownerId && b.commMethod === lead.commMethod) throw badRequest('Nothing changes — choose another employee or communication method.');
  const names = await userNames([lead.ownerId]);
  await prisma.$transaction(async (tx) => {
    await tx.lead.update({ where: { id: lead.id }, data: { ownerId: owner.id, commMethod: b.commMethod, assignedAt: new Date(), salesTrack: b.commMethod === 'outbound' ? 'outbound' : 'inbound' } });
    await activity(tx, 'lead', lead.id, u.id, `Reassigned ${lead.ownerId ? names[lead.ownerId] : 'unassigned'} (${lead.commMethod ?? '—'}) → ${owner.name} (${b.commMethod === 'email' ? 'email communication' : 'outbound calling'}): ${b.reason}`, 'assignment', { from: lead.ownerId, to: owner.id });
    await audit(tx, u.id, 'leads.reassigned', 'leads', lead.id, { from: lead.ownerId, to: owner.id, fromMethod: lead.commMethod, toMethod: b.commMethod, reason: b.reason }, req.ip);
  });
  const how = `${b.commMethod === 'email' ? 'Continue by email' : 'Contact by phone'} — ${b.reason}`;
  await notifyOwnerChange(lead, lead.ownerId, owner.id, u, how);
  if (owner.id === lead.ownerId && owner.id !== u.id) await notify({ userIds: [owner.id], type: 'lead.reassigned', title: `Communication method changed: ${lead.name}`, body: how, entityType: 'lead', entityId: lead.id, link: `/sales/leads/${lead.id}` });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ dashboards
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);

pipelineRouter.get('/sales/lead-management', route(async (req, res) => {
  const u = currentUser(req);
  if (!can(u, 'leads.approve') && !can(u, 'research.review')) throw forbidden();
  const t = today();
  const q = z.object({ from: isoDate.default(`${t.slice(0, 7)}-01`), to: isoDate.default(t) }).parse(req.query);
  if (q.from > q.to) throw badRequest('“From” must be on or before “To”.');
  const from = new Date(`${q.from}T00:00:00+05:30`), to = new Date(`${addDays(q.to, 1)}T00:00:00+05:30`);
  const inPeriod = { gte: from, lt: to };
  const [researched, pending, approved, rejected, stages] = await Promise.all([
    prisma.leadResearch.count({ where: { createdAt: inPeriod } }),
    prisma.leadResearch.count({ where: { status: 'Pending Approval' } }),
    prisma.leadResearch.findMany({ where: { status: 'Approved', approvedAt: inPeriod }, select: { id: true, industry: true, finalMethod: true, assignedToId: true, lead: { select: { id: true, ownerId: true, winProbability: true, stage: { select: { isWon: true, isLost: true } } } } } }),
    prisma.leadResearch.count({ where: { status: 'Rejected', reviewedAt: inPeriod } }),
    prisma.pipelineStage.findMany({ select: { id: true, isWon: true, isLost: true } }),
  ]);
  const won = stages.filter((s) => s.isWon).map((s) => s.id), lost = stages.filter((s) => s.isLost).map((s) => s.id);
  // Active pipeline (all leads, any source) — point-in-time.
  const active = await prisma.lead.findMany({ where: { archived: false, stageId: { notIn: [...won, ...lost] } }, select: { id: true, ownerId: true, winProbability: true, nextFollowUpAt: true, commMethod: true, businessType: true } });
  const cohort = approved.map((a) => a.lead).filter(Boolean) as NonNullable<(typeof approved)[number]['lead']>[];
  const converted = cohort.filter((l) => l.stage.isWon).length;
  const lostCount = cohort.filter((l) => l.stage.isLost).length;
  const owners = await userNames([...new Set([...active.map((l) => l.ownerId), ...cohort.map((l) => l.ownerId)])]);
  const employee = Object.entries(owners).map(([id, name]) => {
    const n = Number(id);
    const mine = active.filter((l) => l.ownerId === n);
    const assigned = cohort.filter((l) => l.ownerId === n);
    const probs = mine.map((l) => l.winProbability).filter((x): x is number => x != null);
    return { userId: n, name, activeLeads: mine.length, overdue: mine.filter((l) => isOverdue(l)).length, approvedAssigned: assigned.length, converted: assigned.filter((l) => l.stage.isWon).length, conversionRate: pct(assigned.filter((l) => l.stage.isWon).length, assigned.length), avgProbability: probs.length ? Math.round(probs.reduce((a, b) => a + b, 0) / probs.length) : null };
  }).sort((a, b) => b.activeLeads - a.activeLeads);
  const industries = new Map<string, { industry: string; approved: number; converted: number }>();
  for (const a of approved) { const k = a.industry || 'Unspecified'; const row = industries.get(k) ?? { industry: k, approved: 0, converted: 0 }; row.approved++; if (a.lead?.stage.isWon) row.converted++; industries.set(k, row); }
  const probs = active.map((l) => l.winProbability).filter((x): x is number => x != null);
  res.json({
    data: {
      period: q,
      kpis: {
        researched, pending, approved: approved.length, rejected,
        emailLeads: active.filter((l) => l.commMethod === 'email').length, outboundLeads: active.filter((l) => l.commMethod === 'outbound').length,
        activeLeads: active.length, highProbability: active.filter((l) => (l.winProbability ?? 0) >= 70).length,
        converted, lost: lostCount, pendingFollowUps: active.filter((l) => l.nextFollowUpAt && !isOverdue(l)).length,
        overdueFollowUps: active.filter((l) => isOverdue(l)).length,
        avgProbability: probs.length ? Math.round(probs.reduce((a, b) => a + b, 0) / probs.length) : null, conversionRate: pct(converted, approved.length),
      },
      employee, industries: [...industries.values()].map((r) => ({ ...r, conversionRate: pct(r.converted, r.approved) })).sort((a, b) => b.approved - a.approved),
      definitions: {
        conversionRate: 'Converted ÷ approved × 100, for leads approved in the selected period (converted = currently in the Converted stage).',
        active: 'Active, follow-up, method and probability figures are the current pipeline across all leads (not limited to the period).',
      },
    },
  });
}));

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

/** Notify approvers and the owner when a customer is converted. */
export async function notifyConverted(leadId: number, actorId: number) {
  const lead = await prisma.lead.findUnique({ where: { id: leadId }, select: { name: true, ownerId: true } });
  if (!lead) return;
  await notify({ userIds: [...(await usersWithPermission('leads.approve')), lead.ownerId].filter((x) => x && x !== actorId), type: 'lead.converted', title: `Customer converted: ${lead.name}`, body: 'The lead reached the Converted stage.', entityType: 'lead', entityId: leadId, link: `/sales/leads/${leadId}` });
}
