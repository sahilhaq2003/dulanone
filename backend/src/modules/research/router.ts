/**
 * Lead research → approval → sales pipeline.
 *
 * The Lead Research Executive researches a business, sends and records the
 * introductory email (replies optional), recommends the communication method
 * and submits. Any user holding `leads.approve` (role-based — e.g. Marketing
 * Manager, Director, Super Admin) can approve independently, reject or request
 * corrections. Approval creates exactly one pipeline lead (or links an existing
 * one) in a transaction, moves the email history onto it, assigns the chosen
 * employee and records who approved, when and why.
 */
import { Router } from 'express';
import { z } from 'zod';
import { COMMUNICATION_METHODS, COMMUNICATION_STATUSES, followUpAnyTimeToday, REFERENCE_PREFIXES, RESEARCH_SERVICES, EMAIL_REPLY_STATUSES } from '@dulan/domain';
import { prisma, route, intParam, notFound, badRequest, forbidden, unprocessable, conflict, Prisma } from '../../lib/core.js';
import { audit, activity, nextNumber, notify, usersWithPermission, emitToUser } from '../../lib/services.js';
import { currentUser, can, scope, staffOnly, AuthUser, invalidatePrincipal } from '../../middleware/auth.js';
import { communicationHistory, communicationSummaries, notifyOwnerChange, recordCommunication } from '../leads/service.js';
import { findDuplicates, userNames, campaignAccessWhere } from '../campaigns/service.js';

export const researchRouter = Router();
researchRouter.use('/research', staffOnly);

const txt = (max = 8000) => z.string().max(max).nullish();
const url = z.string().trim().max(500).nullish();
const isApprover = (u: AuthUser) => can(u, 'leads.approve');
const isReviewer = (u: AuthUser) => isApprover(u) || can(u, 'research.review');
function assertAccess(u: AuthUser) { if (!can(u, 'research.prospects') && !isReviewer(u)) throw forbidden(); }
const EDITABLE = ['Draft', 'Corrections Requested'];

async function load(u: AuthUser, id: number) {
  assertAccess(u);
  const r = await prisma.leadResearch.findUnique({ where: { id }, include: { emails: { orderBy: { sentAt: 'asc' } }, lead: { select: { id: true, referenceNo: true, ownerId: true, stage: { select: { name: true } } } } } });
  if (!r || (r.researcherId !== u.id && !isReviewer(u))) throw notFound('Research not found.');
  return r;
}

/** File access for research attachments and email evidence. */
export async function canAccessResearchFile(u: AuthUser, entityType: string, entityId: number, write = false): Promise<boolean> {
  if (u.kind === 'CLIENT') return false;
  let research: { researcherId: number; status: string; lead: { ownerId: number | null } | null } | null = null;
  let leadOwner: number | null = null;
  if (entityType === 'lead_research') research = await prisma.leadResearch.findUnique({ where: { id: entityId }, select: { researcherId: true, status: true, lead: { select: { ownerId: true } } } });
  else {
    const e = await prisma.leadEmailActivity.findUnique({ where: { id: entityId }, select: { userId: true, research: { select: { researcherId: true, status: true, lead: { select: { ownerId: true } } } }, lead: { select: { ownerId: true } } } });
    if (!e) return false;
    research = e.research;
    leadOwner = e.lead?.ownerId ?? null;
    if (write && e.userId === u.id) return true;
  }
  if (isReviewer(u)) return true;
  if (research?.researcherId === u.id) return !write || EDITABLE.includes(research.status) || entityType === 'email_activity';
  const owner = leadOwner ?? research?.lead?.ownerId ?? null;
  if (owner === u.id) return true;
  // Staff who can see every lead (e.g. sales managers) may view the evidence, not change it.
  return !write && scope(u, 'leads.view') === 'all';
}

researchRouter.get('/research', route(async (req, res) => {
  const u = currentUser(req);
  assertAccess(u);
  const q = z.object({ scope: z.enum(['mine', 'all']).default('mine'), status: z.string().max(30).optional(), researcher: z.coerce.number().int().optional(), q: z.string().max(80).optional(), page: z.coerce.number().int().min(1).default(1),
    campaign: z.string().regex(/^(none|\d+)$/).optional(), priority: z.enum(['High', 'Medium', 'Low']).optional(), assignedTo: z.string().regex(/^(none|\d+)$/).optional(),
    comm: z.enum(['whatsapp', 'email', 'contact_form', 'none']).optional(), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(Object.fromEntries(Object.entries(req.query).filter(([, v]) => v !== '')));
  const all = q.scope === 'all' && isReviewer(u);
  const where: Prisma.LeadResearchWhereInput[] = [all ? (q.researcher ? { researcherId: q.researcher } : {}) : { researcherId: u.id }];
  if (q.status) where.push({ status: q.status });
  if (q.campaign) where.push({ campaignId: q.campaign === 'none' ? null : Number(q.campaign) });
  if (q.priority) where.push({ priority: q.priority });
  // The lead's current owner counts, so the filter stays right after a reassignment.
  if (q.assignedTo) where.push(q.assignedTo === 'none' ? { OR: [{ lead: null }, { lead: { ownerId: null } }] } : { lead: { ownerId: Number(q.assignedTo) } });
  if (q.from) where.push({ createdAt: { gte: new Date(`${q.from}T00:00:00+05:30`) } });
  if (q.to) where.push({ createdAt: { lt: new Date(new Date(`${q.to}T00:00:00+05:30`).getTime() + 86_400_000) } });
  const confirmed = (method: string) => ({ communications: { some: { method, status: 'confirmed' } } });
  if (q.comm === 'email') where.push({ emails: { some: {} } });
  else if (q.comm === 'none') where.push({ emails: { none: {} }, communications: { none: { status: 'confirmed' } } });
  else if (q.comm) where.push(confirmed(q.comm));
  if (q.q) where.push({ OR: [{ companyName: { contains: q.q } }, { industry: { contains: q.q } }, { contactPerson: { contains: q.q } }, { referenceNo: { contains: q.q } }, { email: { contains: q.q } }, { phone: { contains: q.q } }] });
  const pageSize = 30;
  const [rows, total, counts] = await Promise.all([
    prisma.leadResearch.findMany({ where: { AND: where }, include: { _count: { select: { emails: true } }, lead: { select: { id: true, referenceNo: true, ownerId: true } } }, orderBy: { updatedAt: 'desc' }, skip: (q.page - 1) * pageSize, take: pageSize }),
    prisma.leadResearch.count({ where: { AND: where } }),
    prisma.leadResearch.groupBy({ by: ['status'], where: all ? (q.researcher ? { researcherId: q.researcher } : {}) : { researcherId: u.id }, _count: { _all: true } }),
  ]);
  const [names, comm, campaigns] = await Promise.all([
    userNames(rows.flatMap((r) => [r.researcherId, r.assignedToId, r.approvedById, r.lead?.ownerId])), communicationSummaries('researchId', rows.map((r) => r.id)),
    prisma.salesCampaign.findMany({ where: campaignAccessWhere(u), select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  const campaignName = new Map(campaigns.map((c) => [c.id, c.name]));
  res.json({
    data: rows.map((r) => ({ id: r.id, referenceNo: r.referenceNo, companyName: r.companyName, industry: r.industry, contactPerson: r.contactPerson, status: r.status, priority: r.priority, recommendedMethod: r.recommendedMethod, finalMethod: r.finalMethod, services: r.services, emails: r._count.emails, submittedAt: r.submittedAt, updatedAt: r.updatedAt, researcher: names[r.researcherId] ?? null, comm: comm.get(r.id), campaign: r.campaignId ? campaignName.get(r.campaignId) ?? 'Restricted campaign' : null, assignedTo: (r.lead?.ownerId ?? r.assignedToId) ? names[(r.lead?.ownerId ?? r.assignedToId)!] : null, approvedBy: r.approvedById ? names[r.approvedById] : null, lead: r.lead })),
    campaigns, total, page: q.page, pages: Math.ceil(total / pageSize),
    counts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])), approver: isApprover(u), reviewer: isReviewer(u),
  });
}));

// ------------------------------------------------------------------ lead approvers (super admin)
/**
 * Super admins choose which roles may approve researched leads. Turning a role
 * on grants `leads.approve` plus `research.review` (needed to open submissions);
 * turning it off removes `leads.approve` only. Same effect as the Roles screen.
 */
const NON_APPROVER_ROLES = ['super_admin', 'client'];
function assertSuperAdmin(u: AuthUser) { if (!u.isAdmin || u.kind === 'CLIENT') throw forbidden('Only a super admin can choose lead approvers.'); }

researchRouter.get('/research/approvers', route(async (req, res) => {
  assertSuperAdmin(currentUser(req));
  const roles = await prisma.role.findMany({
    where: { key: { notIn: NON_APPROVER_ROLES } },
    include: { permissions: { where: { permission: { in: ['leads.approve', '*'] } } }, users: { where: { active: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } } },
    orderBy: { name: 'asc' },
  });
  res.json({ data: roles.map((r) => ({ id: r.id, key: r.key, name: r.name, canApprove: r.permissions.length > 0, users: r.users })) });
}));

researchRouter.put('/research/approvers/:roleId', route(async (req, res) => {
  const u = currentUser(req);
  assertSuperAdmin(u);
  const b = z.object({ canApprove: z.boolean() }).parse(req.body);
  const role = await prisma.role.findUnique({ where: { id: intParam(req.params.roleId) }, include: { users: { select: { id: true } } } });
  if (!role) throw notFound('Role not found.');
  if (NON_APPROVER_ROLES.includes(role.key)) throw badRequest(role.key === 'super_admin' ? 'Super admins can always approve.' : 'Client portal users cannot approve leads.');
  if (b.canApprove) {
    await prisma.$transaction(['leads.approve', 'research.review'].map((permission) =>
      prisma.rolePermission.upsert({ where: { roleId_permission: { roleId: role.id, permission } }, create: { roleId: role.id, permission, scope: 'all' }, update: {} })));
  } else {
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id, permission: 'leads.approve' } });
  }
  role.users.forEach((x) => { invalidatePrincipal(x.id); emitToUser(x.id, 'permissions:changed', { roleId: role.id }); });
  await audit(prisma, u.id, b.canApprove ? 'research.approver_added' : 'research.approver_removed', 'role', role.id, { role: role.key }, req.ip);
  res.json({ ok: true });
}));

researchRouter.post('/research', route(async (req, res) => {
  const u = currentUser(req);
  if (!can(u, 'research.prospects') && !isReviewer(u)) throw forbidden();
  const b = z.object({ companyName: z.string().trim().max(190).optional() }).parse(req.body);
  const r = await prisma.$transaction(async (tx) => {
    const row = await tx.leadResearch.create({ data: { referenceNo: await nextNumber(tx, 'research', 'DP-RS'), researcherId: u.id, companyName: b.companyName || 'New research' } });
    await audit(tx, u.id, 'research.created', 'lead_research', row.id, { companyName: row.companyName }, req.ip);
    return row;
  });
  res.status(201).json({ data: r });
}));

researchRouter.get('/research/:id', route(async (req, res) => {
  const u = currentUser(req);
  const r = await load(u, intParam(req.params.id));
  const [files, emailFiles, campaigns] = await Promise.all([
    prisma.fileObject.findMany({ where: { entityType: 'lead_research', entityId: r.id, deletedAt: null }, select: { id: true, filename: true, mime: true, sizeBytes: true, createdAt: true } }),
    prisma.fileObject.findMany({ where: { entityType: 'email_activity', entityId: { in: r.emails.map((e) => e.id) }, deletedAt: null }, select: { id: true, entityId: true, filename: true, sizeBytes: true } }),
    prisma.salesCampaign.findMany({ where: { AND: [{ status: 'Active', kind: 'industry' }, campaignAccessWhere(u)] }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  const names = await userNames([r.researcherId, r.assignedToId, r.approvedById, r.reviewedById, ...r.emails.map((e) => e.userId)]);
  const dup = EDITABLE.includes(r.status) || r.status === 'Pending Approval' ? await findDuplicates({ name: r.companyName, phone: r.phone, email: r.email }) : { leads: [], clients: [] };
  const own = r.researcherId === u.id;
  const [communications, summary] = await Promise.all([communicationHistory({ researchId: r.id }), communicationSummaries('researchId', [r.id])]);
  // Keep the saved campaign selectable even when it is no longer active.
  if (r.campaignId && !campaigns.some((c) => c.id === r.campaignId)) {
    const c = await prisma.salesCampaign.findFirst({ where: { AND: [{ id: r.campaignId }, campaignAccessWhere(u)] }, select: { id: true, name: true } });
    campaigns.push(c ?? { id: r.campaignId, name: 'Restricted campaign' });
  }
  res.json({
    data: {
      ...r, files, names, campaigns, duplicates: dup, communications, comm: summary.get(r.id),
      emails: r.emails.map((e) => ({ ...e, user: e.userId ? names[e.userId] : null, files: emailFiles.filter((f) => f.entityId === e.id) })),
      can: { edit: own && EDITABLE.includes(r.status), submit: own && EDITABLE.includes(r.status), approve: isApprover(u) && r.status === 'Pending Approval' && (!own || u.isAdmin), addEmail: (own || isReviewer(u)) && r.status !== 'Rejected', remove: (own && r.status === 'Draft') || can(u, 'admin.delete') },
    },
  });
}));

const fields = z.object({
  campaignId: z.number().int().positive().nullish(), companyName: z.string().trim().min(1).max(190).optional(), industry: txt(120), businessType: txt(120), address: txt(1000),
  contactPerson: txt(190), designation: txt(120), phone: txt(60), whatsapp: txt(60), email: z.string().trim().email().max(190).nullish().or(z.literal('')), website: url, facebook: url, instagram: url, linkedin: url,
  description: txt(), digitalPresence: txt(), problems: txt(), opportunities: txt(), competitors: txt(), findings: txt(),
  services: z.array(z.enum(RESEARCH_SERVICES)).max(8).optional(), priority: z.enum(['High', 'Medium', 'Low']).optional(),
  recommendedMethod: z.enum(['email', 'outbound']).nullish(), methodReason: txt(4000),
}).strict();

researchRouter.put('/research/:id', route(async (req, res) => {
  const u = currentUser(req);
  const r = await load(u, intParam(req.params.id));
  if (r.researcherId !== u.id) throw forbidden('Only the researcher can edit this research.');
  if (!EDITABLE.includes(r.status)) throw unprocessable(r.status === 'Pending Approval' ? 'This research is waiting for approval and cannot be changed.' : `This research is ${r.status.toLowerCase()} and cannot be changed.`);
  const b = fields.parse(req.body);
  const updated = await prisma.leadResearch.update({ where: { id: r.id }, data: { ...b, email: b.email === '' ? null : b.email, services: b.services as Prisma.InputJsonValue | undefined } });
  res.json({ data: updated });
}));

researchRouter.delete('/research/:id', route(async (req, res) => {
  const u = currentUser(req);
  const r = await load(u, intParam(req.params.id));
  const admin = can(u, 'admin.delete');
  if (!admin && (r.researcherId !== u.id || r.status !== 'Draft')) throw unprocessable('Only your own drafts can be deleted.');
  await prisma.$transaction(async (tx) => {
    // Emails that already belong to a lead stay on the lead (only the link to the research is cleared).
    const ownEmails = r.emails.filter((e) => !e.leadId).map((e) => e.id);
    await tx.fileObject.updateMany({ where: { OR: [{ entityType: 'lead_research', entityId: r.id }, { entityType: 'email_activity', entityId: { in: ownEmails } }] }, data: { deletedAt: new Date() } });
    await tx.leadEmailActivity.deleteMany({ where: { id: { in: ownEmails } } });
    await tx.leadCommunication.deleteMany({ where: { researchId: r.id, leadId: null } });
    if (r.lead) await activity(tx, 'lead', r.lead.id, u.id, `Research ${r.referenceNo} was deleted by an administrator; the lead and its history are kept.`, 'research');
    await tx.leadResearch.delete({ where: { id: r.id } });
    await audit(tx, u.id, 'research.deleted', 'lead_research', r.id, { companyName: r.companyName }, req.ip);
  });
  res.status(204).end();
}));

// ------------------------------------------------------------------ email communication
export const emailSchema = z.object({
  recipient: z.string().trim().email().max(190), subject: z.string().trim().min(1).max(255), content: z.string().max(20000).nullish(), sentAt: z.string().datetime({ offset: true }),
  replyStatus: z.enum(EMAIL_REPLY_STATUSES).default('Awaiting Response'), replyContent: z.string().max(20000).nullish(), replyAt: z.string().datetime({ offset: true }).nullish(),
  outcome: z.string().max(40).nullish(), followUpDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), remarks: z.string().max(4000).nullish(),
});
export function emailData(b: z.infer<typeof emailSchema>) {
  if (new Date(b.sentAt).getTime() > Date.now() + 5 * 60_000) throw badRequest('The sent date cannot be in the future.');
  if (b.replyStatus === 'Replied' && !b.replyContent?.trim()) throw badRequest('Paste or summarise the customer’s reply.');
  if (b.replyAt && new Date(b.replyAt) < new Date(b.sentAt)) throw badRequest('The reply date cannot be before the email was sent.');
  return { recipient: b.recipient, subject: b.subject, content: b.content ?? null, sentAt: new Date(b.sentAt), replyStatus: b.replyStatus, replyContent: b.replyStatus === 'Replied' ? b.replyContent ?? null : b.replyContent ?? null, replyAt: b.replyAt ? new Date(b.replyAt) : null, outcome: b.outcome ?? null, followUpDate: b.followUpDate ? new Date(`${b.followUpDate}T00:00:00.000Z`) : null, remarks: b.remarks ?? null };
}

researchRouter.post('/research/:id/emails', route(async (req, res) => {
  const u = currentUser(req);
  const r = await load(u, intParam(req.params.id));
  if (r.researcherId !== u.id && !isReviewer(u)) throw forbidden();
  if (r.status === 'Rejected') throw unprocessable('This research was rejected.');
  const data = emailData(emailSchema.parse(req.body));
  const e = await prisma.$transaction(async (tx) => {
    const row = await tx.leadEmailActivity.create({ data: { ...data, researchId: r.id, leadId: r.lead?.id ?? null, userId: u.id } });
    if (r.lead) await activity(tx, 'lead', r.lead.id, u.id, `Email sent to ${data.recipient}: “${data.subject}” — reply: ${data.replyStatus}`, 'email', { emailActivityId: row.id });
    await audit(tx, u.id, 'research.email_added', 'lead_research', r.id, { emailId: row.id, subject: data.subject }, req.ip);
    return row;
  });
  res.status(201).json({ data: e });
}));

researchRouter.put('/research/:id/emails/:emailId', route(async (req, res) => {
  const u = currentUser(req);
  const r = await load(u, intParam(req.params.id));
  const e = r.emails.find((x) => x.id === intParam(req.params.emailId, 'emailId'));
  if (!e) throw notFound();
  if (e.userId !== u.id && !isReviewer(u)) throw forbidden('Only the sender can update this email record.');
  const data = emailData(emailSchema.parse(req.body));
  const updated = await prisma.leadEmailActivity.update({ where: { id: e.id }, data });
  await audit(prisma, u.id, 'research.email_updated', 'lead_research', r.id, { emailId: e.id, replyStatus: data.replyStatus }, req.ip);
  res.json({ data: updated });
}));

researchRouter.delete('/research/:id/emails/:emailId', route(async (req, res) => {
  const u = currentUser(req);
  const r = await load(u, intParam(req.params.id));
  const e = r.emails.find((x) => x.id === intParam(req.params.emailId, 'emailId'));
  if (!e) throw notFound();
  if (e.userId !== u.id || !EDITABLE.includes(r.status)) throw unprocessable('Email records are kept once the research is submitted.');
  await prisma.$transaction([prisma.fileObject.updateMany({ where: { entityType: 'email_activity', entityId: e.id }, data: { deletedAt: new Date() } }), prisma.leadEmailActivity.delete({ where: { id: e.id } })]);
  res.status(204).end();
}));

/** WhatsApp / email / contact form recorded by the employee. After approval the record belongs to the lead as well. */
researchRouter.post('/research/:id/communications', route(async (req, res) => {
  const u = currentUser(req);
  const r = await load(u, intParam(req.params.id));
  if (r.researcherId !== u.id && !isReviewer(u)) throw forbidden();
  if (r.status === 'Rejected') throw unprocessable('This research was rejected.');
  const b = z.object({ method: z.enum(COMMUNICATION_METHODS), status: z.enum(COMMUNICATION_STATUSES).default('confirmed'), notes: z.string().trim().max(2000).nullish() }).parse(req.body);
  const out = await recordCommunication({ leadId: r.lead?.id ?? null, researchId: r.id, campaignId: r.campaignId }, u, { ...b, recipient: r.email });
  if (!out.duplicate) await audit(prisma, u.id, 'research.communication_added', 'lead_research', r.id, { method: b.method, status: b.status }, req.ip);
  res.status(out.duplicate ? 200 : 201).json({ data: out });
}));

// ------------------------------------------------------------------ submit & approval
function submitProblems(r: Awaited<ReturnType<typeof load>>): string[] {
  const p: string[] = [];
  if (!r.companyName || r.companyName === 'New research') p.push('Company name');
  if (!r.industry?.trim()) p.push('Industry');
  if (!r.contactPerson?.trim()) p.push('Contact person');
  if (!r.phone?.trim() && !r.whatsapp?.trim()) p.push('Phone or WhatsApp number');
  if ((r.description ?? '').trim().length < 10) p.push('Business description');
  if ((r.problems ?? '').trim().length < 10) p.push('Identified business problems');
  if ((r.findings ?? '').trim().length < 10) p.push('Research findings');
  if (!Array.isArray(r.services) || !(r.services as unknown[]).length) p.push('At least one recommended service');
  if (!r.recommendedMethod) p.push('Recommended communication method');
  if ((r.methodReason ?? '').trim().length < 5) p.push('Reason for the recommended communication method');
  return p;
}

researchRouter.post('/research/:id/submit', route(async (req, res) => {
  const u = currentUser(req);
  const r = await load(u, intParam(req.params.id));
  if (r.researcherId !== u.id) throw forbidden('Only the researcher can submit this research.');
  if (!EDITABLE.includes(r.status)) throw unprocessable(`This research is already ${r.status.toLowerCase()}.`);
  const missing = submitProblems(r);
  if (missing.length) throw unprocessable(`Complete these before submitting: ${missing.join('; ')}.`, { missing });
  const done = await prisma.leadResearch.updateMany({ where: { id: r.id, status: { in: EDITABLE } }, data: { status: 'Pending Approval', submittedAt: new Date() } });
  if (!done.count) throw conflict('This research was already submitted.');
  await audit(prisma, u.id, 'research.submitted', 'lead_research', r.id, { companyName: r.companyName }, req.ip);
  await notify({ userIds: (await usersWithPermission('leads.approve')).filter((x) => x !== u.id), type: 'research.submitted', title: `Lead to approve: ${r.companyName}`, body: `${r.referenceNo} by ${u.name} · ${r.priority} priority · recommends ${r.recommendedMethod === 'email' ? 'email communication' : 'the outbound team'}.`, entityType: 'lead_research', entityId: r.id, link: `/research/${r.id}` });
  res.json({ ok: true });
}));

researchRouter.post('/research/:id/review', route(async (req, res) => {
  const u = currentUser(req);
  if (!isApprover(u)) throw forbidden('Only a lead approver can review submissions.');
  const r = await load(u, intParam(req.params.id));
  const b = z.object({
    decision: z.enum(['approve', 'reject', 'corrections']), remarks: z.string().max(4000).optional(),
    finalMethod: z.enum(['email', 'outbound']).optional(), assignedToId: z.number().int().positive().optional(), priority: z.enum(['High', 'Medium', 'Low']).optional(),
    initialProbability: z.number().int().min(0).max(99).optional(), campaignId: z.number().int().positive().nullish(),
  }).parse(req.body);
  if (r.status !== 'Pending Approval') throw unprocessable(r.status === 'Approved' ? 'This lead was already approved.' : 'This research is not waiting for approval.');
  if (r.researcherId === u.id && !u.isAdmin) throw forbidden('You cannot approve your own research.');
  if ((b.remarks ?? '').trim().length < 3) throw badRequest(b.decision === 'approve' ? 'Add approval remarks.' : b.decision === 'reject' ? 'Record why the lead is rejected.' : 'Explain what needs to be corrected.');

  if (b.decision !== 'approve') {
    const status = b.decision === 'reject' ? 'Rejected' : 'Corrections Requested';
    const done = await prisma.leadResearch.updateMany({ where: { id: r.id, status: 'Pending Approval' }, data: { status, reviewedById: u.id, reviewedAt: new Date(), reviewNotes: b.remarks } });
    if (!done.count) throw conflict('Another approver already reviewed this lead.');
    await audit(prisma, u.id, `research.${b.decision === 'reject' ? 'rejected' : 'corrections_requested'}`, 'lead_research', r.id, { remarks: b.remarks }, req.ip);
    await notify({ userIds: [r.researcherId], type: b.decision === 'reject' ? 'research.rejected' : 'research.corrections', title: b.decision === 'reject' ? `Lead rejected: ${r.companyName}` : `Corrections requested: ${r.companyName}`, body: b.remarks!, entityType: 'lead_research', entityId: r.id, link: `/research/${r.id}` });
    res.json({ ok: true });
    return;
  }

  if (!b.finalMethod || !b.assignedToId || !b.priority || b.initialProbability === undefined) throw badRequest('Choose the final communication method, responsible employee, priority and initial conversion probability.');
  const assignee = await prisma.user.findFirst({ where: { id: b.assignedToId, active: true, kind: 'STAFF' }, select: { id: true, name: true } });
  if (!assignee) throw badRequest('Choose an active employee.');
  const dup = await findDuplicates({ name: r.companyName, phone: r.phone ?? r.whatsapp, email: r.email });
  const existing = dup.leads.find((l) => l.id);

  let previousOwner: number | null = null;
  const campaignId = (b.campaignId !== undefined ? b.campaignId : r.campaignId) ?? null;
  const result = await prisma.$transaction(async (tx) => {
    // Claim the approval first: a second approver (or a double click) fails here, so no duplicate lead.
    const claim = await tx.leadResearch.updateMany({ where: { id: r.id, status: 'Pending Approval' }, data: { status: 'Approved', approvedById: u.id, approvedAt: new Date(), approvalRemarks: b.remarks, finalMethod: b.finalMethod, assignedToId: assignee.id, priority: b.priority, initialProbability: b.initialProbability, reviewedById: u.id, reviewedAt: new Date(), campaignId } });
    if (!claim.count) throw conflict('Another approver already reviewed this lead.');
    const services = ((r.services as string[] | null) ?? []).join(', ');
    const researchSummary = [
      r.description && `Business: ${r.description}`, r.digitalPresence && `Digital presence: ${r.digitalPresence}`, r.problems && `Problems: ${r.problems}`,
      r.opportunities && `Opportunities: ${r.opportunities}`, r.competitors && `Competitors: ${r.competitors}`, r.findings && `Findings: ${r.findings}`,
    ].filter(Boolean).join('\n\n');
    const stage = await tx.pipelineStage.findFirst({ where: { key: 'new' } }) ?? await tx.pipelineStage.findFirst({ orderBy: { position: 'asc' } });
    if (!stage) throw badRequest('Set up pipeline stages first.');
    let leadId: number;
    let linked = false;
    const target = existing ? await tx.lead.findUnique({ where: { id: existing.id }, include: { stage: { select: { isLost: true } } } }) : null;
    if (target) {
      linked = true;
      previousOwner = target.ownerId;
      const intake = (target.intakeData ?? {}) as Record<string, unknown>;
      leadId = target.id;
      await tx.lead.update({ where: { id: leadId }, data: { researchId: target.researchId ?? r.id, archived: false, ...(target.stage.isLost ? { stageId: stage.id, lostAt: null } : {}), ownerId: assignee.id, assignedAt: new Date(), commMethod: b.finalMethod, priority: b.priority, approvedById: u.id, approvedAt: new Date(), approvalRemarks: b.remarks, winProbability: b.initialProbability, salesTrack: b.finalMethod === 'outbound' ? 'outbound' : 'inbound',
        // Research fills the gaps; details already on the lead are kept.
        campaignId: target.campaignId ?? campaignId, contactPerson: target.contactPerson ?? r.contactPerson, jobTitle: target.jobTitle ?? r.designation, phone: target.phone ?? r.phone ?? r.whatsapp, email: target.email ?? r.email,
        screeningNotes: [target.screeningNotes, researchSummary].filter(Boolean).join('\n\n') || null, nextFollowUpAt: target.nextFollowUpAt ?? followUpAnyTimeToday(),
        intakeData: { ...intake, ...Object.fromEntries(Object.entries({ researchRef: r.referenceNo, whatsapp: r.whatsapp, website: r.website, address: r.address }).filter(([k, v]) => v && !intake[k])) } as Prisma.InputJsonValue } });
      await activity(tx, 'lead', leadId, u.id, `Approved research ${r.referenceNo} linked to this existing lead (no duplicate created${target.archived || target.stage.isLost ? '; the lead was reopened' : ''}). Assigned to ${assignee.name}.`, 'research');
    } else {
      const industry = r.industry ? await tx.industry.findFirst({ where: { name: r.industry } }) : null;
      const lead = await tx.lead.create({
        data: {
          referenceNo: await nextNumber(tx, 'lead', REFERENCE_PREFIXES.lead), name: r.companyName, contactPerson: r.contactPerson, jobTitle: r.designation, phone: r.phone ?? r.whatsapp, email: r.email,
          businessType: r.businessType ?? r.industry, industryId: industry?.id ?? null, source: 'Other', salesTrack: b.finalMethod === 'outbound' ? 'outbound' : 'inbound', campaignId,
          stageId: stage.id, ownerId: assignee.id, assignedAt: new Date(), commMethod: b.finalMethod, priority: b.priority, winProbability: b.initialProbability, researchId: r.id,
          approvedById: u.id, approvedAt: new Date(), approvalRemarks: b.remarks, requirements: r.opportunities, screeningNotes: researchSummary || null, nextFollowUpAt: followUpAnyTimeToday(),
          clientId: dup.clients[0]?.id ?? null, notes: r.methodReason ? `Researcher recommends ${r.recommendedMethod === 'email' ? 'email communication' : 'the outbound team'}: ${r.methodReason}` : null,
          intakeData: { researchRef: r.referenceNo, industry: r.industry ?? '', address: r.address ?? '', whatsapp: r.whatsapp ?? '', website: r.website ?? '', facebook: r.facebook ?? '', instagram: r.instagram ?? '', linkedin: r.linkedin ?? '', services } as Prisma.InputJsonValue,
        },
      });
      leadId = lead.id;
      await activity(tx, 'lead', leadId, u.id, `Lead created from approved research ${r.referenceNo} (researched by researcher #${r.researcherId}). Assigned to ${assignee.name}; communication: ${b.finalMethod === 'email' ? 'email' : 'outbound phone'}.`, 'research');
    }
    // One shared communication history: research emails now belong to the lead too.
    await tx.leadEmailActivity.updateMany({ where: { researchId: r.id }, data: { leadId } });
    await tx.leadCommunication.updateMany({ where: { researchId: r.id }, data: { leadId } });
    await tx.leadProbabilityChange.create({ data: { leadId, fromPct: null, toPct: b.initialProbability!, reason: `Initial probability set at approval: ${b.remarks}`, userId: u.id } });
    await audit(tx, u.id, 'research.approved', 'lead_research', r.id, { leadId, linked, assignedToId: assignee.id, finalMethod: b.finalMethod, priority: b.priority, initialProbability: b.initialProbability }, req.ip);
    return { lead: await tx.lead.findUniqueOrThrow({ where: { id: leadId }, select: { id: true, referenceNo: true } }), linked };
  }, {
    // Approval intentionally performs the claim, lead creation/linking, history
    // transfer and audit writes atomically. On a remote production database
    // that can exceed Prisma's 5-second interactive transaction default.
    maxWait: 10_000,
    timeout: 30_000,
  });
  if (previousOwner && previousOwner !== assignee.id) await notifyOwnerChange({ id: result.lead.id, name: r.companyName }, previousOwner, assignee.id, { id: assignee.id, name: u.name }, `Assigned by ${u.name} after research approval.`);
  await notify({ userIds: [assignee.id], type: 'lead.assigned', title: `New lead assigned: ${r.companyName}`, body: `${result.lead.referenceNo} · ${b.priority} priority · ${b.finalMethod === 'email' ? 'continue by email' : 'contact by phone'}. ${b.remarks}`, entityType: 'lead', entityId: result.lead.id, link: `/sales/leads/${result.lead.id}` });
  if (assignee.id !== r.researcherId) await notify({ userIds: [r.researcherId], type: 'research.approved', title: `Lead approved: ${r.companyName}`, body: `${result.lead.referenceNo} assigned to ${assignee.name}.`, entityType: 'lead_research', entityId: r.id, link: `/research/${r.id}` });
  res.json({ data: result });
}));

// ------------------------------------------------------------------ research documents
/**
 * Researchers upload research documents (files + notes) and assign them to a
 * colleague. The uploader and the assignee see them; super admins and roles
 * with `research.documents.view` see all of them, and `research.documents.manage`
 * also lets a role upload and change or delete any of them.
 */
researchRouter.use('/research-documents', staffOnly);
export const RESEARCH_DOC_CATEGORIES = ['Market research', 'Competitor analysis', 'Lead research', 'Content research', 'Client research', 'Other'] as const;

type ResearchDocAccess = { uploadedById: number; assignedToId: number | null; deletedAt: Date | null };
const manageDocs = (u: AuthUser) => u.kind !== 'CLIENT' && (u.isAdmin || can(u, 'research.documents.manage'));
const seeAllDocs = (u: AuthUser) => manageDocs(u) || (u.kind !== 'CLIENT' && can(u, 'research.documents.view'));
const canSeeDoc = (u: AuthUser, d: ResearchDocAccess) => u.kind !== 'CLIENT' && !d.deletedAt && (seeAllDocs(u) || d.uploadedById === u.id || d.assignedToId === u.id);
const canEditDoc = (u: AuthUser, d: ResearchDocAccess) => u.kind !== 'CLIENT' && !d.deletedAt && (manageDocs(u) || (d.uploadedById === u.id && can(u, 'research.prospects')));
const canUploadDocs = (u: AuthUser) => manageDocs(u);

/** File access for research document files (files router). Assignees may view, not change. */
export async function canAccessResearchDocument(u: AuthUser, id: number, write = false): Promise<boolean> {
  const d = await prisma.researchDocument.findUnique({ where: { id }, select: { uploadedById: true, assignedToId: true, deletedAt: true } });
  return !!d && (write ? canEditDoc(u, d) : canSeeDoc(u, d));
}

async function loadDoc(u: AuthUser, id: number) {
  const d = await prisma.researchDocument.findUnique({ where: { id } });
  if (!d || !canSeeDoc(u, d)) throw notFound('Research document not found.');
  return d;
}

async function notifyAssignee(u: AuthUser, d: { id: number; title: string; category: string | null; assignedToId: number | null }) {
  if (!d.assignedToId || d.assignedToId === u.id) return;
  await notify({ userIds: [d.assignedToId], type: 'research.document', title: `Research document for you: ${d.title}`, body: `${u.name} shared a research document${d.category ? ` (${d.category})` : ''} with you. Open your dashboard to view it.`, entityType: 'research_document', entityId: d.id, link: '/?doc=' + d.id });
}

researchRouter.get('/research-documents', route(async (req, res) => {
  const u = currentUser(req);
  const q = z.object({ box: z.enum(['uploaded', 'assigned', 'all']).default('assigned'), q: z.string().max(80).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
  if (q.box === 'all' && !seeAllDocs(u)) throw forbidden('You do not have permission to see every research document.');
  const where: Prisma.ResearchDocumentWhereInput[] = [{ deletedAt: null }, q.box === 'uploaded' ? { uploadedById: u.id } : q.box === 'assigned' ? { assignedToId: u.id } : {}];
  if (q.q) where.push({ OR: [{ title: { contains: q.q } }, { notes: { contains: q.q } }, { category: { contains: q.q } }] });
  const [rows, total, unseen] = await Promise.all([
    prisma.researchDocument.findMany({ where: { AND: where }, orderBy: { createdAt: 'desc' }, take: q.limit }),
    prisma.researchDocument.count({ where: { AND: where } }),
    prisma.researchDocument.count({ where: { deletedAt: null, assignedToId: u.id, viewedAt: null } }),
  ]);
  const files = rows.length ? await prisma.fileObject.findMany({ where: { entityType: 'research_document', entityId: { in: rows.map((r) => r.id) }, deletedAt: null }, select: { id: true, entityId: true, filename: true, mime: true, sizeBytes: true, createdAt: true }, orderBy: { createdAt: 'asc' } }) : [];
  const names = await userNames(rows.flatMap((r) => [r.uploadedById, r.assignedToId]));
  res.json({
    data: rows.map((r) => ({ ...r, uploadedBy: names[r.uploadedById] ?? null, assignedTo: r.assignedToId ? names[r.assignedToId] ?? null : null, files: files.filter((f) => f.entityId === r.id), canEdit: canEditDoc(u, r), isNew: r.assignedToId === u.id && !r.viewedAt })),
    total, unseen, canUpload: canUploadDocs(u), seeAll: seeAllDocs(u), categories: RESEARCH_DOC_CATEGORIES,
  });
}));

const docBody = z.object({ title: z.string().trim().min(2).max(190), category: z.string().trim().max(40).nullish(), notes: z.string().max(8000).nullish(), assignedToId: z.number().int().positive().nullish() });
async function assertAssignee(id: number | null | undefined) {
  if (!id) return;
  const a = await prisma.user.findUnique({ where: { id }, select: { active: true, kind: true } });
  if (!a?.active || a.kind === 'CLIENT') throw badRequest('Choose an active staff member to assign the document to.');
}

researchRouter.post('/research-documents', route(async (req, res) => {
  const u = currentUser(req);
  if (!canUploadDocs(u)) throw forbidden('You cannot upload research documents.');
  const b = docBody.parse(req.body);
  await assertAssignee(b.assignedToId);
  const d = await prisma.researchDocument.create({ data: { title: b.title, category: b.category || null, notes: b.notes || null, assignedToId: b.assignedToId ?? null, uploadedById: u.id } });
  await audit(prisma, u.id, 'research_document.created', 'research_document', d.id, { title: d.title, assignedToId: d.assignedToId }, req.ip);
  res.status(201).json({ data: d });
}));

/** Called by the client once the files are uploaded, so the assignee is notified with the files in place. */
researchRouter.post('/research-documents/:id/share', route(async (req, res) => {
  const u = currentUser(req);
  const d = await loadDoc(u, intParam(req.params.id));
  if (!canEditDoc(u, d)) throw forbidden();
  await notifyAssignee(u, d);
  res.json({ ok: true });
}));

researchRouter.put('/research-documents/:id', route(async (req, res) => {
  const u = currentUser(req);
  const d = await loadDoc(u, intParam(req.params.id));
  if (!canEditDoc(u, d)) throw forbidden('You do not have permission to change this document.');
  const b = docBody.parse(req.body);
  await assertAssignee(b.assignedToId);
  const reassigned = (b.assignedToId ?? null) !== d.assignedToId;
  const saved = await prisma.researchDocument.update({ where: { id: d.id }, data: { title: b.title, category: b.category || null, notes: b.notes || null, assignedToId: b.assignedToId ?? null, ...(reassigned ? { viewedAt: null } : {}) } });
  await audit(prisma, u.id, 'research_document.updated', 'research_document', d.id, { assignedToId: saved.assignedToId }, req.ip);
  if (reassigned) await notifyAssignee(u, saved);
  res.json({ data: saved });
}));

researchRouter.post('/research-documents/:id/viewed', route(async (req, res) => {
  const u = currentUser(req);
  const d = await loadDoc(u, intParam(req.params.id));
  if (d.assignedToId === u.id && !d.viewedAt) await prisma.researchDocument.update({ where: { id: d.id }, data: { viewedAt: new Date() } });
  res.json({ ok: true });
}));

researchRouter.delete('/research-documents/:id', route(async (req, res) => {
  const u = currentUser(req);
  const d = await loadDoc(u, intParam(req.params.id));
  if (!canEditDoc(u, d)) throw forbidden('You do not have permission to delete this document.');
  await prisma.researchDocument.update({ where: { id: d.id }, data: { deletedAt: new Date() } });
  await audit(prisma, u.id, 'research_document.deleted', 'research_document', d.id, { title: d.title }, req.ip);
  res.status(204).end();
}));
