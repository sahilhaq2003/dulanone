/**
 * Lead research → assignment → sales pipeline.
 *
 * A researcher records a business with its sources. The server checks the
 * mandatory details and looks for the same business before saving; the lead is
 * then immediately available for assignment. There is no approval: assigning a
 * lead is the only step that puts it in the Sales Pipeline. Records from the
 * former approval process keep their approval information.
 */
import { Router } from 'express';
import { z } from 'zod';
import { COMMUNICATION_METHODS, COMMUNICATION_STATUSES, RESEARCH_SERVICES, EMAIL_REPLY_STATUSES, SOURCE_PLATFORMS, OPPORTUNITY_FLAGS, MAIN_STAGES, PLACEHOLDER_NAME, researchIssues, stringList, addDays } from '@dulan/domain';
import { prisma, route, intParam, notFound, badRequest, forbidden, unprocessable, AppError, Prisma, Tx } from '../../lib/core.js';
import { audit, activity, diff, nextNumber, notify } from '../../lib/services.js';
import { currentUser, can, scope, staffOnly, AuthUser } from '../../middleware/auth.js';
import { communicationHistory, communicationSummaries, recordCommunication } from '../leads/service.js';
import { userNames, campaignAccessWhere } from '../campaigns/service.js';
import { assertAssign, assignResearch, AssignResult, businessDuplicates, canAssign, canViewAllResearch, DuplicateMatch, leadFailure, notifyAssignments, rejectIssues, researchKeys, salesperson, TX_OPTIONS } from '../sales/service.js';

export const researchRouter = Router();
researchRouter.use('/research', staffOnly);

const txt = (max = 8000) => z.string().max(max).nullish();
const url = z.string().trim().max(500).nullish();
const isReviewer = (u: AuthUser) => canViewAllResearch(u) || can(u, 'leads.approve');
function assertAccess(u: AuthUser) { if (!can(u, 'research.prospects') && !can(u, 'research.create') && !isReviewer(u)) throw forbidden(); }

const LEAD_INFO = { select: { id: true, referenceNo: true, ownerId: true, assignedAt: true, assignedById: true, stage: { select: { key: true, name: true } } } } as const;
async function load(u: AuthUser, id: number) {
  assertAccess(u);
  const r = await prisma.leadResearch.findUnique({ where: { id }, include: { emails: { orderBy: { sentAt: 'asc' } }, lead: LEAD_INFO, linkedLead: LEAD_INFO } });
  if (!r || (r.researcherId !== u.id && !isReviewer(u))) throw notFound('Research not found.');
  return r;
}
type Loaded = Awaited<ReturnType<typeof load>>;
const leadOf = (r: Pick<Loaded, 'lead' | 'linkedLead'>) => r.lead ?? r.linkedLead;
const canEditResearch = (u: AuthUser, r: { researcherId: number; status: string }) => r.status !== 'Rejected' && ((r.researcherId === u.id && can(u, 'research.create')) || can(u, 'research.edit'));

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
  if (research?.researcherId === u.id) return !write || canEditResearch(u, research) || entityType === 'email_activity';
  const owner = leadOwner ?? research?.lead?.ownerId ?? null;
  if (owner === u.id) return true;
  // Staff who can see every lead (e.g. sales managers) may view the evidence, not change it.
  return !write && scope(u, 'leads.view') === 'all';
}

// ------------------------------------------------------------------ list (research dashboard)
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const listQuery = z.object({
  scope: z.enum(['mine', 'all']).default('mine'), status: z.enum(['unassigned', 'assigned', 'draft', 'rejected']).optional(), researcher: z.coerce.number().int().optional(), industry: z.string().max(120).optional(), location: z.string().max(80).optional(),
  campaign: z.string().regex(/^(none|\d+)$/).optional(), service: z.string().max(120).optional(), priority: z.enum(['High', 'Medium', 'Low']).optional(), assignedTo: z.string().regex(/^(none|\d+)$/).optional(), stage: z.string().max(40).optional(),
  comm: z.enum(['whatsapp', 'email', 'contact_form', 'none']).optional(), from: isoDate.optional(), to: isoDate.optional(), q: z.string().max(80).optional(), page: z.coerce.number().int().min(1).default(1), idsOnly: z.enum(['1']).optional(),
});
const assignedWhere: Prisma.LeadResearchWhereInput = { OR: [{ lead: { ownerId: { not: null } } }, { linkedLead: { ownerId: { not: null } } }] };
const eitherLead = (w: Prisma.LeadWhereInput): Prisma.LeadResearchWhereInput => ({ OR: [{ lead: w }, { lead: null, linkedLead: w }] });

researchRouter.get('/research', route(async (req, res) => {
  const u = currentUser(req);
  assertAccess(u);
  const q = listQuery.parse(Object.fromEntries(Object.entries(req.query).filter(([, v]) => v !== '')));
  const all = q.scope === 'all' && isReviewer(u);
  const who: Prisma.LeadResearchWhereInput = all ? (q.researcher ? { researcherId: q.researcher } : {}) : { researcherId: u.id };
  const status: Record<string, Prisma.LeadResearchWhereInput> = { draft: { status: 'Draft' }, rejected: { status: 'Rejected' }, assigned: { AND: [{ status: 'Active' }, assignedWhere] }, unassigned: { status: 'Active', NOT: assignedWhere } };
  // Other people's drafts are unfinished work and stay with the researcher.
  const where: Prisma.LeadResearchWhereInput[] = [who, q.status ? status[q.status]! : all ? { OR: [{ status: 'Active' }, { status: 'Draft', researcherId: u.id }] } : { status: { not: 'Rejected' } }];
  if (q.industry) where.push({ industry: q.industry });
  if (q.location) where.push({ OR: [{ city: { contains: q.location } }, { district: { contains: q.location } }, { address: { contains: q.location } }] });
  if (q.campaign) where.push({ campaignId: q.campaign === 'none' ? null : Number(q.campaign) });
  if (q.service) where.push({ services: { array_contains: q.service } });
  if (q.priority) where.push({ priority: q.priority });
  // The lead's current salesperson and stage count, so the filters stay right after a reassignment.
  if (q.assignedTo) where.push(q.assignedTo === 'none' ? { NOT: assignedWhere } : eitherLead({ ownerId: Number(q.assignedTo) }));
  if (q.stage) where.push(eitherLead({ stage: { key: q.stage } }));
  const day = (s: string) => new Date(`${s}T00:00:00+05:30`);
  // Research date: when the record became complete; older records and drafts use the creation date.
  if (q.from || q.to) { const r = { ...(q.from ? { gte: day(q.from) } : {}), ...(q.to ? { lt: day(addDays(q.to, 1)) } : {}) }; where.push({ OR: [{ validAt: r }, { validAt: null, createdAt: r }] }); }
  const confirmed = (method: string) => ({ communications: { some: { method, status: 'confirmed' } } });
  if (q.comm === 'email') where.push({ emails: { some: {} } });
  else if (q.comm === 'none') where.push({ emails: { none: {} }, communications: { none: { status: 'confirmed' } } });
  else if (q.comm) where.push(confirmed(q.comm));
  if (q.q) where.push({ OR: ['companyName', 'industry', 'contactPerson', 'referenceNo', 'email', 'phone', 'city'].map((f) => ({ [f]: { contains: q.q } })) });
  if (q.idsOnly) {
    // "Select everything that matches the filters" for bulk assignment and reassignment.
    const rows = await prisma.leadResearch.findMany({ where: { AND: [...where, { status: 'Active' }] }, select: { id: true, companyName: true, lead: { select: { id: true, ownerId: true } }, linkedLead: { select: { id: true, ownerId: true } } }, orderBy: { id: 'desc' }, take: 1001 });
    res.json({ data: rows.slice(0, 1000).map((r) => ({ id: r.id, companyName: r.companyName, leadId: (r.lead ?? r.linkedLead)?.id ?? null, ownerId: (r.lead ?? r.linkedLead)?.ownerId ?? null })), truncated: rows.length > 1000 });
    return;
  }
  const pageSize = 30;
  const [rows, total, drafts, active, assigned] = await Promise.all([
    prisma.leadResearch.findMany({ where: { AND: where }, include: { lead: LEAD_INFO, linkedLead: LEAD_INFO }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * pageSize, take: pageSize }),
    prisma.leadResearch.count({ where: { AND: where } }),
    prisma.leadResearch.count({ where: { ...(all ? { researcherId: u.id } : who), status: 'Draft' } }),
    prisma.leadResearch.count({ where: { ...who, status: 'Active' } }), prisma.leadResearch.count({ where: { AND: [who, status.assigned!] } }),
  ]);
  const [names, comm, campaigns] = await Promise.all([
    userNames(rows.flatMap((r) => [r.researcherId, leadOf(r)?.ownerId, leadOf(r)?.assignedById])), communicationSummaries('researchId', rows.map((r) => r.id)),
    prisma.salesCampaign.findMany({ where: campaignAccessWhere(u), select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  const campaignName = new Map(campaigns.map((c) => [c.id, c.name]));
  res.json({
    data: rows.map((r) => {
      const l = leadOf(r);
      return {
        id: r.id, referenceNo: r.referenceNo, companyName: r.companyName, industry: r.industry, businessType: r.businessType, city: r.city, district: r.district, address: r.address, phone: r.phone, services: stringList(r.services), sourcePlatform: r.sourcePlatform, sourceUrls: stringList(r.sourceUrls), priority: r.priority,
        status: r.status, assignment: r.status !== 'Active' ? null : l?.ownerId ? 'Assigned' : 'Unassigned', legacy: r.legacy, legacyStatus: r.legacyStatus, researchedAt: r.validAt ?? r.createdAt, researcher: names[r.researcherId] ?? null, researcherId: r.researcherId, comm: comm.get(r.id),
        campaign: r.campaignId ? campaignName.get(r.campaignId) ?? 'Restricted campaign' : null, leadId: l?.id ?? null, leadRef: l?.referenceNo ?? null, ownerId: l?.ownerId ?? null, assignedTo: l?.ownerId ? names[l.ownerId] ?? null : null, assignedAt: l?.ownerId ? l.assignedAt : null, assignedBy: l?.assignedById ? names[l.assignedById] ?? null : null, stage: l?.stage.name ?? null,
      };
    }),
    campaigns, total, page: q.page, pages: Math.ceil(total / pageSize), counts: { drafts, total: active, assigned, unassigned: active - assigned }, reviewer: isReviewer(u),
    can: { create: can(u, 'research.create'), assign: canAssign(u, false, false), bulkAssign: canAssign(u, true, false), reassign: canAssign(u, false, true), bulkReassign: canAssign(u, true, true) },
  });
}));

/** Services recommended in research come from the service catalogue (plus the values older records use). */
async function serviceOptions(): Promise<string[]> {
  const rows = await prisma.service.findMany({ where: { status: 'Active' }, select: { name: true }, orderBy: { name: 'asc' } });
  return [...new Set([...rows.map((r) => r.name), ...RESEARCH_SERVICES])];
}
async function staffWith(...permissions: string[]) {
  return prisma.user.findMany({ where: { active: true, kind: 'STAFF', AND: permissions.map((p) => ({ role: { permissions: { some: { permission: { in: [p, '*'] } } } } })) }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
}
researchRouter.get('/research/options', route(async (req, res) => {
  const u = currentUser(req);
  assertAccess(u);
  const assigns = canAssign(u, false, false) || canAssign(u, true, false) || canAssign(u, false, true) || canAssign(u, true, true);
  const [industries, used, services, campaigns, salespeople, researchers, stages] = await Promise.all([
    prisma.industry.findMany({ select: { name: true }, orderBy: { name: 'asc' } }), prisma.leadResearch.groupBy({ by: ['industry'], where: { industry: { not: null } } }), serviceOptions(),
    prisma.salesCampaign.findMany({ where: { AND: [{ status: 'Active' }, campaignAccessWhere(u)] }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    assigns || isReviewer(u) ? staffWith('sales.pipeline.view', 'leads.edit') : [], isReviewer(u) ? staffWith('research.prospects') : [], prisma.pipelineStage.findMany({ where: { key: { in: [...MAIN_STAGES] } }, select: { key: true, name: true }, orderBy: { position: 'asc' } }),
  ]);
  res.json({ data: { industries: [...new Set([...industries.map((i) => i.name), ...used.map((x) => x.industry!)])].filter(Boolean).sort(), services, campaigns, salespeople, researchers, stages, platforms: SOURCE_PLATFORMS, opportunities: OPPORTUNITY_FLAGS } });
}));

// ------------------------------------------------------------------ create and edit
const fields = z.object({
  campaignId: z.number().int().positive().nullish(), companyName: z.string().trim().max(190).optional(), industry: txt(120), businessType: txt(120), city: txt(120), district: txt(60), address: txt(1000),
  contactPerson: txt(190), phone: txt(60), whatsapp: txt(60), email: z.string().trim().max(190).nullish(), website: url, facebook: url, instagram: url, linkedin: url, profileUrls: z.array(z.string().trim().max(500)).max(10).optional(),
  opportunityFlags: z.array(z.enum(OPPORTUNITY_FLAGS)).max(OPPORTUNITY_FLAGS.length).optional(), services: z.array(z.string().trim().min(1).max(190)).max(20).optional(), researchNotes: txt(2000),
  sourcePlatform: z.enum(SOURCE_PLATFORMS).nullish().or(z.literal('')), sourceUrls: z.array(z.string().trim().max(1000)).max(15).optional(), priority: z.enum(['High', 'Medium', 'Low']).optional(),
}).strict();
const control = z.object({ submit: z.boolean().optional(), acknowledgeDuplicates: z.boolean().optional(), duplicateReason: z.string().trim().max(2000).optional() });
const fullBody = fields.merge(control).strict();
type Fields = z.infer<typeof fields>;

async function prepare(b: Fields, known: string[] = []): Promise<Prisma.LeadResearchUncheckedUpdateInput> {
  if (b.services) {
    const ok = new Set([...(await serviceOptions()), ...known]);
    const bad = b.services.filter((s) => !ok.has(s));
    if (bad.length) throw badRequest(`Unknown service: ${bad.join(', ')}.`);
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(b)) if (v !== undefined) clean[k] = Array.isArray(v) ? [...new Set(v.filter((x) => x !== ''))] : typeof v === 'string' ? v.trim() || null : v;
  if (b.companyName !== undefined) clean.companyName = b.companyName || PLACEHOLDER_NAME;
  return clean as Prisma.LeadResearchUncheckedUpdateInput;
}
const factsOf = (r: { companyName: string; phone: string | null; whatsapp: string | null; email: string | null; website: string | null; city: string | null; address: string | null; sourceUrls: unknown }) => ({ name: r.companyName === PLACEHOLDER_NAME ? null : r.companyName, phone: r.phone, whatsapp: r.whatsapp, email: r.email, website: r.website, city: r.city, address: r.address, sourceUrls: stringList(r.sourceUrls) });

/** What a researcher may see about a match: enough to recognise it, not another salesperson's customer details. */
const publicMatch = (m: DuplicateMatch) => ({ kind: m.kind, referenceNo: m.referenceNo, name: m.name, location: m.location, owner: m.owner, status: m.status, strength: m.strength, reasons: m.reasons });

/** One submission at a time, so the same business sent twice at once is caught by the second check. */
const submissionLock = (tx: Tx) => tx.$queryRaw`SELECT \`key\` FROM settings WHERE \`key\` = 'lock.research.submit' FOR UPDATE`;

/**
 * Makes a record a valid research lead: required details, then duplicates.
 * validAt is written once and is the only thing a research target counts.
 */
async function submitResearch(u: AuthUser, id: number, c: z.infer<typeof control>, ip?: string, change?: Prisma.LeadResearchUncheckedUpdateInput): Promise<{ id: number; referenceNo: string }> {
  const blocked: { error: AppError; key: string; matches: DuplicateMatch[] }[] = [];
  const out = await prisma.$transaction(async (tx) => {
    await submissionLock(tx);
    const r = change ? await tx.leadResearch.update({ where: { id }, data: change }) : await tx.leadResearch.findUniqueOrThrow({ where: { id } });
    if (r.status !== 'Draft') return r;
    rejectIssues(researchIssues(r), 'RESEARCH_INCOMPLETE');
    const facts = factsOf(r), keys = researchKeys(facts);
    const matches = await businessDuplicates(facts, { researchId: r.id }, tx);
    const confirmed = matches.filter((m) => m.strength === 'confirmed');
    const fail = (code: string, message: string) => { const error = new AppError(409, code, message, { matches: matches.map(publicMatch), canOverride: can(u, 'research.duplicates.resolve') }); blocked.push({ error, key: keys.phoneKey ?? keys.nameKey ?? String(r.id), matches }); throw error; };
    if (confirmed.length && !(c.duplicateReason && c.duplicateReason.length >= 5)) fail('DUPLICATE_BUSINESS', `Potential duplicate business found: ${confirmed[0]!.referenceNo} “${confirmed[0]!.name}” (${confirmed[0]!.reasons.join(', ')}).`);
    if (confirmed.length && !can(u, 'research.duplicates.resolve')) throw forbidden('Only an authorised manager can save a business that already exists.');
    if (!confirmed.length && matches.length && !c.acknowledgeDuplicates && !c.duplicateReason) fail('POSSIBLE_DUPLICATE', 'A business with the same name already exists. Check that this is a different business before saving.');
    const now = new Date();
    await tx.leadResearch.update({ where: { id: r.id }, data: { ...keys, status: 'Active', validAt: r.validAt ?? now, submittedAt: r.submittedAt ?? now, ...(confirmed.length ? { duplicateReason: c.duplicateReason, duplicateById: u.id } : {}) } });
    await audit(tx, u.id, confirmed.length ? 'research.duplicate_authorised' : 'research.submitted', 'lead_research', r.id, { companyName: r.companyName, ...(confirmed.length ? { reason: c.duplicateReason, matches: confirmed.map((m) => m.referenceNo) } : {}) }, ip);
    return r;
  }, TX_OPTIONS).catch(async (e) => {
    // Written outside the rolled-back transaction; the key keeps repeated attempts for one business a single prevented duplicate.
    for (const b of blocked) if (b.error === e && b.error.code === 'DUPLICATE_BUSINESS') await audit(prisma, u.id, 'research.duplicate_blocked', 'lead_research', id, { key: b.key, matches: b.matches.slice(0, 5).map((m) => m.referenceNo) }, ip);
    throw e;
  });
  return { id: out.id, referenceNo: out.referenceNo };
}

researchRouter.post('/research/duplicates', route(async (req, res) => {
  const u = currentUser(req);
  assertAccess(u);
  const b = z.object({ id: z.number().int().positive().optional(), name: z.string().max(190).nullish(), phone: z.string().max(60).nullish(), whatsapp: z.string().max(60).nullish(), email: z.string().max(190).nullish(), website: z.string().max(500).nullish(), city: z.string().max(120).nullish(), address: z.string().max(1000).nullish(), sourceUrls: z.array(z.string().max(1000)).max(15).optional() }).parse(req.body);
  res.json({ data: (await businessDuplicates(b, { researchId: b.id })).map(publicMatch), canOverride: can(u, 'research.duplicates.resolve') });
}));

researchRouter.post('/research', route(async (req, res) => {
  const u = currentUser(req);
  if (!can(u, 'research.create')) throw forbidden('You do not have permission to create research leads.');
  const { submit, acknowledgeDuplicates, duplicateReason, ...b } = fullBody.parse(req.body);
  const data = await prepare(b);
  const draft = { ...data, companyName: (data.companyName as string | undefined) ?? PLACEHOLDER_NAME };
  // A new lead is checked before anything is written: an invalid or duplicate entry leaves no record behind unless it is saved as a draft.
  if (submit) rejectIssues(researchIssues(draft as never), 'RESEARCH_INCOMPLETE');
  const r = await prisma.$transaction(async (tx) => {
    const row = await tx.leadResearch.create({ data: { ...(draft as Prisma.LeadResearchUncheckedCreateInput), referenceNo: await nextNumber(tx, 'research', 'DP-RS'), researcherId: u.id, status: 'Draft' } });
    await audit(tx, u.id, 'research.created', 'lead_research', row.id, { companyName: row.companyName }, req.ip);
    return row;
  });
  if (submit) {
    try { await submitResearch(u, r.id, { acknowledgeDuplicates, duplicateReason }, req.ip); }
    catch (e) { await prisma.leadResearch.deleteMany({ where: { id: r.id, status: 'Draft' } }); throw e; }
  }
  res.status(201).json({ data: await prisma.leadResearch.findUniqueOrThrow({ where: { id: r.id } }) });
}));

researchRouter.get('/research/:id', route(async (req, res) => {
  const u = currentUser(req);
  const r = await load(u, intParam(req.params.id));
  const lead = leadOf(r);
  const [files, emailFiles, campaigns, assignments, communications, summary, services] = await Promise.all([
    prisma.fileObject.findMany({ where: { entityType: 'lead_research', entityId: r.id, deletedAt: null }, select: { id: true, filename: true, mime: true, sizeBytes: true, createdAt: true } }),
    prisma.fileObject.findMany({ where: { entityType: 'email_activity', entityId: { in: r.emails.map((e) => e.id) }, deletedAt: null }, select: { id: true, entityId: true, filename: true, sizeBytes: true } }),
    prisma.salesCampaign.findMany({ where: { AND: [{ status: 'Active' }, campaignAccessWhere(u)] }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    lead ? prisma.leadAssignment.findMany({ where: { leadId: lead.id }, orderBy: { assignedAt: 'desc' } }) : [],
    communicationHistory({ researchId: r.id }), communicationSummaries('researchId', [r.id]), serviceOptions(),
  ]);
  const employee = await prisma.employee.findUnique({ where: { userId: r.researcherId }, select: { employeeNo: true } });
  const names = await userNames([r.researcherId, lead?.ownerId, lead?.assignedById, r.approvedById, r.reviewedById, r.duplicateById, ...r.emails.map((e) => e.userId), ...assignments.flatMap((a) => [a.fromUserId, a.toUserId, a.byUserId])]);
  // Keep the saved campaign selectable even when it is no longer active.
  if (r.campaignId && !campaigns.some((c) => c.id === r.campaignId)) {
    const c = await prisma.salesCampaign.findFirst({ where: { AND: [{ id: r.campaignId }, campaignAccessWhere(u)] }, select: { id: true, name: true } });
    campaigns.push(c ?? { id: r.campaignId, name: 'Restricted campaign' });
  }
  res.json({
    data: {
      ...r, lead, linkedLead: undefined, urlKeys: undefined, files, names, campaigns, serviceOptions: services, communications, comm: summary.get(r.id), employeeNo: employee?.employeeNo ?? null, assignment: r.status !== 'Active' ? null : lead?.ownerId ? 'Assigned' : 'Unassigned',
      issues: r.status === 'Draft' ? researchIssues(r) : [], assignments: assignments.map((a) => ({ id: a.id, at: a.assignedAt, from: a.fromUserId ? names[a.fromUserId] : null, to: a.toUserId ? names[a.toUserId] : null, by: a.byUserId ? names[a.byUserId] : null, reason: a.reason, bulk: a.bulk })),
      emails: r.emails.map((e) => ({ ...e, user: e.userId ? names[e.userId] : null, files: emailFiles.filter((f) => f.entityId === e.id) })),
      can: { edit: canEditResearch(u, r), remove: (r.researcherId === u.id && r.status === 'Draft') || can(u, 'admin.delete'), assign: r.status === 'Active' && !lead?.ownerId && (canAssign(u, false, false)), reassign: !!lead?.ownerId && canAssign(u, false, true), openLead: !!lead && (lead.ownerId === u.id || scope(u, 'leads.view') === 'all') },
    },
  });
}));

researchRouter.put('/research/:id', route(async (req, res) => {
  const u = currentUser(req);
  const r = await load(u, intParam(req.params.id));
  if (!canEditResearch(u, r)) throw r.status === 'Rejected' ? unprocessable('This research was rejected under the former approval process and is kept as a historical record.') : forbidden('You do not have permission to edit this research.');
  const { submit, acknowledgeDuplicates, duplicateReason, ...b } = fullBody.parse(req.body);
  const data = await prepare(b, stringList(r.services));
  if (r.status === 'Draft' && submit) {
    await submitResearch(u, r.id, { acknowledgeDuplicates, duplicateReason }, req.ip, data);
  } else {
    const next = { ...r, ...data } as Loaded;
    if (r.status === 'Active' && !r.legacy) {
      // A saved lead stays complete; its sources cannot be removed after assignment.
      rejectIssues(researchIssues(next), 'RESEARCH_INCOMPLETE');
      const before = researchKeys(factsOf(r)), after = researchKeys(factsOf(next));
      if (JSON.stringify(before) !== JSON.stringify(after) && !r.duplicateById) {
        const own = leadOf(r)?.id;
        const hit = (await businessDuplicates(factsOf(next), { researchId: r.id, leadId: own })).find((m) => m.strength === 'confirmed' && (!own || m.leadId !== own));
        if (hit) throw new AppError(409, 'DUPLICATE_BUSINESS', `Potential duplicate business found: ${hit.referenceNo} “${hit.name}” (${hit.reasons.join(', ')}).`, { matches: [publicMatch(hit)] });
      }
    }
    await prisma.$transaction(async (tx) => {
      await tx.leadResearch.update({ where: { id: r.id }, data: { ...data, ...researchKeys(factsOf(next)) } });
      // Drafts are saved often; only changes to a lead others may use are audited.
      if (r.status === 'Active') await audit(tx, u.id, 'research.updated', 'lead_research', r.id, diff(r as never, data as never), req.ip);
    });
  }
  res.json({ data: await prisma.leadResearch.findUniqueOrThrow({ where: { id: r.id } }) });
}));

researchRouter.post('/research/:id/submit', route(async (req, res) => {
  const u = currentUser(req);
  const r = await load(u, intParam(req.params.id));
  if (!canEditResearch(u, r)) throw forbidden('You do not have permission to edit this research.');
  await submitResearch(u, r.id, control.parse(req.body ?? {}), req.ip);
  res.json({ ok: true });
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
    await audit(tx, u.id, 'research.deleted', 'lead_research', r.id, { companyName: r.companyName, researcherId: r.researcherId, validAt: r.validAt }, req.ip);
  });
  res.status(204).end();
}));

// ------------------------------------------------------------------ assignment
/** One or many research leads to one salesperson. Each lead is its own transaction; the answer says what happened to every one. */
researchRouter.post('/research/assign', route(async (req, res) => {
  const u = currentUser(req);
  const b = z.object({ ids: z.array(z.number().int().positive()).min(1).max(1000), ownerId: z.number().int().positive(), reason: z.string().trim().max(2000).optional() }).parse(req.body);
  const ids = [...new Set(b.ids)], bulk = ids.length > 1;
  assertAssign(u, bulk, false);
  const owner = await salesperson(b.ownerId);
  const done: AssignResult[] = [], failed: { id: number; message: string }[] = [];
  for (const id of ids) {
    try { done.push(await assignResearch(u, { researchId: id, ownerId: owner.id, reason: b.reason, bulk }, owner, req.ip)); }
    catch (e) {
      const r = await prisma.leadResearch.findUnique({ where: { id }, select: { companyName: true } });
      const problem = leadFailure(e, r?.companyName ?? 'This lead', { researchId: id });
      if (!bulk) throw problem;
      failed.push({ id, message: problem.message });
    }
  }
  const fresh = done.filter((d) => !d.repeated);
  await notifyAssignments(u, owner, fresh.map((d) => ({ id: d.leadId, name: d.name, from: null })), b.reason ?? '');
  // Research stays with its author, who sees that it moved on.
  const authors = await prisma.leadResearch.groupBy({ by: ['researcherId'], where: { id: { in: fresh.map((d) => d.researchId) } }, _count: { _all: true } });
  for (const a of authors) if (a.researcherId !== u.id && a.researcherId !== owner.id) await notify({ userIds: [a.researcherId], type: 'research.assigned', title: `${a._count._all} of your research leads assigned`, body: `Assigned to ${owner.name}.`, entityType: 'lead_research', link: '/research' });
  res.json({ data: { assigned: fresh.length, repeated: done.length - fresh.length, failed, leads: done } });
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
  if (e.userId !== u.id || r.status !== 'Draft') throw unprocessable('Email records are kept once the research is saved as a lead.');
  await prisma.$transaction([prisma.fileObject.updateMany({ where: { entityType: 'email_activity', entityId: e.id }, data: { deletedAt: new Date() } }), prisma.leadEmailActivity.delete({ where: { id: e.id } })]);
  res.status(204).end();
}));

/** WhatsApp / email / contact form recorded by the employee. After assignment the record belongs to the lead as well. */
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
