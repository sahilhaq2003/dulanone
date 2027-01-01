/**
 * CRM & sales: lead → client conversion (one transaction creates the client,
 * package subscription, project with task plan and billing schedule, reusing
 * the lead's data so nothing is typed twice), quotations, lead import with
 * duplicate detection, client workspace and timeline, pipeline board.
 */
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { REFERENCE_PREFIXES, contactKeys, isMainStage, LOST_CATEGORIES, newLeadState, nextStages, stageClock, calculateInvoice, toMinor, allocate, weightedPipeline, conversionRate, stageId } from '@dulan/domain';
import { prisma, route, intParam, notFound, badRequest, conflict, forbidden, unprocessable, dec, toDec, dateOnly } from '../../lib/core.js';
import { audit, activity, nextNumber, notify } from '../../lib/services.js';
import { sha256, randomToken } from '../../lib/security.js';
import { campaignAccessWhere } from '../campaigns/service.js';
import { awardWin, lockLead, moveStage, recordStageChange, salesSettings, startLead, syncFollowUp } from '../sales/service.js';
import { stageCalendar } from '../sales/performance.js';
import { communicationSummaries, notifyNewFollowUp } from '../leads/service.js';
import { currentUser, can, assertCan, staffOnly } from '../../middleware/auth.js';
import { resourceDef, scopeWhere } from '../resources/router.js';
import { createProject } from '../projects/service.js';
import { notifyConverted } from '../pipeline/router.js';
import { renderPackagePdf } from './packagePdf.js';
import { canViewPackage } from '../files/router.js';

export const crmRouter = Router();
crmRouter.use(['/sales', '/subscriptions', '/packages', '/clients'], staffOnly);
const leadDef = resourceDef('leads');
const clientDef = resourceDef('clients');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

crmRouter.get('/sales/pipeline', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'sales.pipeline.view');
  const [stages, leads] = await Promise.all([
    prisma.pipelineStage.findMany({ orderBy: { position: 'asc' } }),
    prisma.lead.findMany({ where: { AND: [scopeWhere(leadDef, u), { archived: false }] }, select: { id: true, name: true, referenceNo: true, stageId: true, budget: true, winProbability: true, nextFollowUpAt: true, followUpStatus: true, priority: true, campaignId: true, introSentAt: true, assignedAt: true, createdAt: true, stageEnteredAt: true, lastCallOutcome: true, legacy: true, owner: { select: { id: true, name: true } }, source: true, contactPerson: true, phone: true, email: true, updatedAt: true }, orderBy: { updatedAt: 'desc' }, take: 2000 }),
  ]);
  const settings = await salesSettings();
  const calendar = settings.dayMode === 'working' ? await stageCalendar() : undefined;
  const keyOf = new Map(stages.map((s) => [s.id, s.key]));
  const [comm, campaigns] = await Promise.all([
    communicationSummaries('leadId', leads.map((l) => l.id)),
    // Names of locked campaigns stay hidden from people without access.
    prisma.salesCampaign.findMany({ where: { AND: [{ id: { in: [...new Set(leads.map((l) => l.campaignId).filter((x): x is number => !!x))] } }, campaignAccessWhere(u)] }, select: { id: true, name: true, color: true }, orderBy: { name: 'asc' } }),
  ]);
  const campaignById = new Map(campaigns.map((c) => [c.id, c]));
  const open = leads.filter((l) => !stages.find((s) => s.id === l.stageId)?.isWon && !stages.find((s) => s.id === l.stageId)?.isLost);
  const value = weightedPipeline(open.map((l) => ({ value: dec(l.budget), probability: l.winProbability ?? stages.find((s) => s.id === l.stageId)?.probability ?? 0 })));
  const won = leads.filter((l) => stages.find((s) => s.id === l.stageId)?.isWon).length;
  const lost = leads.filter((l) => stages.find((s) => s.id === l.stageId)?.isLost).length;
  const rows = leads.map(({ introSentAt, ...l }) => {
    const c = comm.get(l.id)!;
    // Introductions logged before outreach records existed.
    const key = keyOf.get(l.stageId) ?? '';
    return { ...l, clock: stageClock({ stageKey: key, enteredAt: l.stageEnteredAt, assigned: !!l.owner, limits: settings.limits, mode: settings.dayMode, calendar }), contactState: key === 'new' ? newLeadState(l.lastCallOutcome) : null, campaign: l.campaignId ? campaignById.get(l.campaignId) ?? { id: l.campaignId, name: 'Restricted campaign', color: null } : null, comm: { ...c, whatsapp: c.whatsapp ?? introSentAt?.toISOString() ?? null } };
  });
  res.json({ data: { stages: stages.map((s) => ({ ...s, main: isMainStage(s.key), next: nextStages(s.key) })), leads: rows, lostCategories: LOST_CATEGORIES, canCorrect: can(u, 'sales.corrections.manage') }, metrics: { weightedValue: toDec(value), openLeads: open.length, won, lost, conversionPct: conversionRate(won, won + lost) } });
}));

/** Every stage change goes through moveStage: allowed order, call evidence, calling form and Lost reason are checked there. */
crmRouter.post('/sales/leads/:id/stage', route(async (req, res) => {
  const u = currentUser(req);
  const b = z.object({
    stageId: z.number().int().positive().optional(), stageKey: z.string().max(40).optional(), note: z.string().max(2000).optional(), correction: z.boolean().optional(),
    lostCategory: z.string().max(60).optional(), lostReason: z.string().max(4000).optional(), budgetMainConcern: z.string().max(40).optional(), finalOutcome: z.string().max(500).optional(), customerResponse: z.string().max(2000).optional(),
  }).refine((v) => v.stageId || v.stageKey, 'Choose the stage.').parse(req.body);
  const lead = await prisma.lead.findFirst({ where: { AND: [{ id: intParam(req.params.id) }, scopeWhere(leadDef, u, 'leads.edit')] }, select: { id: true } });
  if (!lead) throw notFound();
  const stage = await prisma.pipelineStage.findFirst({ where: b.stageId ? { id: b.stageId } : { key: b.stageKey } });
  if (!stage) throw badRequest('Unknown stage.');
  const r = await moveStage(u, lead.id, { ...b, toKey: stage.key, details: b.customerResponse ? { customerResponse: b.customerResponse } : undefined }, req.ip);
  res.json({ data: { ...(await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })), ...r } });
}));

crmRouter.post('/sales/leads/:id/activities', route(async (req, res) => {
  const u = currentUser(req);
  const b = z.object({ kind: z.enum(['call', 'meeting', 'email', 'whatsapp', 'note']), body: z.string().trim().min(1).max(5000), nextFollowUpAt: z.string().nullish() }).parse(req.body);
  const lead = await prisma.lead.findFirst({ where: { AND: [{ id: intParam(req.params.id) }, scopeWhere(leadDef, u)] } });
  if (!lead) throw notFound();
  await prisma.$transaction(async (tx) => {
    await activity(tx, 'lead', lead.id, u.id, b.body, b.kind);
    if (b.nextFollowUpAt !== undefined) await tx.lead.update({ where: { id: lead.id }, data: { nextFollowUpAt: b.nextFollowUpAt ? new Date(b.nextFollowUpAt) : null } });
    if (b.nextFollowUpAt !== undefined) await syncFollowUp(tx, lead.id, u.id);
  });
  if (b.nextFollowUpAt) await notifyNewFollowUp(lead, new Date(b.nextFollowUpAt), u.id);
  res.status(201).json({ ok: true });
}));

crmRouter.get('/sales/leads/:id/activities', route(async (req, res) => {
  const u = currentUser(req);
  const lead = await prisma.lead.findFirst({ where: { AND: [{ id: intParam(req.params.id) }, scopeWhere(leadDef, u)] }, select: { id: true } });
  if (!lead) throw notFound();
  const [rows, calls] = await Promise.all([
    prisma.activity.findMany({ where: { entityType: 'lead', entityId: lead.id }, include: { user: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 200 }),
    prisma.salesCall.findMany({ where: { leadId: lead.id }, include: { user: { select: { name: true } } }, orderBy: { callAt: 'desc' }, take: 100 }),
  ]);
  res.json({ data: [...rows.map((a) => ({ id: `a${a.id}`, at: a.createdAt, kind: a.kind, body: a.body, user: a.user?.name ?? 'System' })), ...calls.map((c) => ({ id: `c${c.id}`, at: c.callAt, kind: 'call', body: [c.outcome, c.notes].filter(Boolean).join(' — '), user: c.user.name }))].sort((a, b) => +new Date(b.at) - +new Date(a.at)) });
}));

/**
 * Won deal conversion. Everything is created in one transaction and linked:
 * lead → client (+ primary contact) → subscription to the package → project
 * from template (tasks, milestones) → billing schedule. Re-running is blocked.
 */
const convertSchema = z.object({
  packageId: z.number().int().positive().nullish(), price: z.string().regex(/^\d+(\.\d{1,2})?$/), billingCycle: z.enum(['one-time', 'weekly', 'monthly', 'quarterly', 'yearly']),
  startDate: isoDate, projectName: z.string().min(3).max(190).optional(), projectType: z.enum(['website', 'software', 'business_system', 'social_media', 'digital_marketing', 'automation', 'custom']),
  templateId: z.number().int().positive().nullish(), managerId: z.number().int().positive().nullish(), memberIds: z.array(z.number().int().positive()).max(30).default([]),
  instalments: z.array(z.object({ label: z.string().min(1).max(190), dueDate: isoDate, percent: z.number().positive().max(100) })).max(24).default([]),
  existingClientId: z.number().int().positive().nullish(), dealValue: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
});
crmRouter.post('/sales/leads/:id/convert', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'sales.deals.manage');
  const b = convertSchema.parse(req.body);
  if (b.instalments.length && Math.abs(b.instalments.reduce((a, i) => a + i.percent, 0) - 100) > 0.001) throw badRequest('Instalments must add up to 100%.');
  const lead = await prisma.lead.findFirst({ where: { AND: [{ id: intParam(req.params.id) }, scopeWhere(leadDef, u, 'leads.edit')] }, include: { convertedClient: true } });
  if (!lead) throw notFound();
  if (lead.convertedClient) throw conflict(`This lead was already converted to client ${lead.convertedClient.referenceNo}.`);
  const { wonCriterion } = await salesSettings();
  const waitForPayment = wonCriterion === 'payment_verified';
  const out = await prisma.$transaction(async (tx) => {
    // Lock first: a double click or a second manager finds the finished conversion instead of repeating it.
    const fresh = await lockLead(tx, lead.id);
    if (fresh.stage.isWon || (await tx.salesDeal.count({ where: { leadId: lead.id, status: { in: ['Won', 'Payment pending'] } } }))) throw conflict('This lead was already converted.');
    if (fresh.stage.key === 'new') throw unprocessable('Record the first successful contact before converting this lead.');
    if (fresh.stage.isLost) throw conflict('This lead is lost. Reopen it before converting.');
    const wonStage = await tx.pipelineStage.findFirst({ where: { key: waitForPayment ? 'payment_pending' : 'won' } });
    let clientId = b.existingClientId ?? null;
    if (!clientId) {
      const client = await tx.client.create({
        data: {
          referenceNo: await nextNumber(tx, 'client', REFERENCE_PREFIXES.client), name: lead.name, industryId: lead.industryId, email: lead.email, phone: lead.phone, budget: lead.budget,
          requirements: lead.requirements, accountManagerId: lead.ownerId ?? u.id, sourceLeadId: lead.id, status: 'Active', billingType: b.billingCycle === 'one-time' ? 'One-time' : 'Recurring', notes: lead.notes,
          contacts: lead.contactPerson ? { create: { name: lead.contactPerson, email: lead.email, phone: lead.phone, isPrimary: true, isApprover: true } } : undefined,
        },
      });
      clientId = client.id;
    }
    const subscription = b.packageId ? await tx.clientSubscription.create({ data: { clientId, packageId: b.packageId, billingCycle: b.billingCycle, price: b.price, startDate: dateOnly(b.startDate), renewalDate: b.billingCycle === 'one-time' ? null : dateOnly(nextRenewal(b.startDate, b.billingCycle)), status: 'Active' } }) : null;
    const project = await createProject(tx, { name: b.projectName ?? `${lead.name} — ${b.projectType.replace('_', ' ')}`, projectType: b.projectType, clientId, managerId: b.managerId ?? u.id, packageId: b.packageId, subscriptionId: subscription?.id, templateId: b.templateId, startDate: b.startDate, contractValue: b.dealValue ?? b.price, budget: b.dealValue ?? b.price, memberIds: b.memberIds, description: lead.requirements }, u.id);
    let scheduleId: number | null = null;
    if (b.instalments.length) {
      const amounts = allocate(toMinor(b.dealValue ?? b.price), b.instalments.map((i) => Math.round(i.percent * 1000)));
      const s = await tx.billingSchedule.create({ data: { title: `${lead.name} — payment plan`, clientId, projectId: project.id, basis: b.dealValue ?? b.price, items: { create: b.instalments.map((i, k) => ({ label: i.label, dueDate: dateOnly(i.dueDate), amount: toDec(amounts[k]), position: k + 1 })) } } });
      scheduleId = s.id;
    }
    // With "payment verified" as the winning rule the deal waits for finance; otherwise management's conversion is the win.
    const pct = waitForPayment ? 95 : 100, toId = wonStage?.id ?? stageId(waitForPayment ? 'payment_pending' : 'won');
    const deal = await tx.salesDeal.create({ data: { title: `${lead.name} — ${waitForPayment ? 'confirmed, payment pending' : 'won'}`, leadId: lead.id, clientId, ownerUserId: fresh.ownerId ?? u.id, projectId: project.id, value: b.dealValue ?? b.price, probability: pct, status: waitForPayment ? 'Payment pending' : 'Won', closedAt: waitForPayment ? null : new Date() } });
    await tx.lead.update({ where: { id: lead.id }, data: { stageId: toId, clientId, winProbability: pct, ...(waitForPayment ? {} : { nextFollowUpAt: null }) } });
    await recordStageChange(tx, { leadId: lead.id, from: fresh.stageId, to: toId, userId: u.id, source: 'conversion' });
    if (!waitForPayment) await awardWin(tx, lead.id, { dealId: deal.id, clientId, value: deal.value, criterion: 'deal_confirmed', actorId: u.id });
    if (lead.winProbability !== pct) await tx.leadProbabilityChange.create({ data: { leadId: lead.id, fromPct: lead.winProbability, toPct: pct, reason: waitForPayment ? 'Deal confirmed; waiting for finance to verify the payment.' : 'Converted: agreement recorded (client, package, project and billing created).', userId: u.id } });
    await activity(tx, 'lead', lead.id, u.id, `${waitForPayment ? 'Deal confirmed, payment pending' : 'Won and converted'}: client #${clientId}, project ${project.referenceNo}`, 'conversion');
    await audit(tx, u.id, 'sales.converted', 'leads', lead.id, { clientId, projectId: project.id, subscriptionId: subscription?.id, scheduleId }, req.ip);
    await notify({ userIds: await financeUsers(tx), type: 'sales.won', title: `${waitForPayment ? 'Deal confirmed, payment pending' : 'Deal won'}: ${lead.name}`, body: `Project ${project.referenceNo} created${scheduleId ? ' with a billing schedule' : ''}.`, entityType: 'project', entityId: project.id, link: `/projects/${project.id}` }, tx);
    return { clientId, projectId: project.id, subscriptionId: subscription?.id ?? null, billingScheduleId: scheduleId, awaitingPayment: waitForPayment };
  }, { timeout: 60000 });
  if (!waitForPayment) await notifyConverted(lead.id, u.id);
  res.status(201).json({ data: out });
}));
async function financeUsers(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0]) {
  return (await tx.user.findMany({ where: { active: true, role: { permissions: { some: { permission: { in: ['finance.invoices.manage', '*'] } } } } }, select: { id: true } })).map((x) => x.id);
}
function nextRenewal(start: string, cycle: string): string {
  const d = new Date(`${start}T00:00:00Z`);
  if (cycle === 'weekly') d.setUTCDate(d.getUTCDate() + 7);
  if (cycle === 'monthly') d.setUTCMonth(d.getUTCMonth() + 1);
  if (cycle === 'quarterly') d.setUTCMonth(d.getUTCMonth() + 3);
  if (cycle === 'yearly') d.setUTCFullYear(d.getUTCFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

/** Package renewal / upgrade: the old subscription is closed and linked to the new one. */
crmRouter.post('/subscriptions/:id/:action', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'packages.manage');
  const action = z.enum(['renew', 'upgrade', 'cancel', 'amend']).parse(req.params.action);
  const sub = await prisma.clientSubscription.findUnique({ where: { id: intParam(req.params.id) } });
  if (!sub) throw notFound();
  const b = z.object({ packageId: z.number().int().positive().optional(), price: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(), startDate: isoDate.optional(), note: z.string().max(2000).optional() }).parse(req.body ?? {});
  const out = await prisma.$transaction(async (tx) => {
    if (action === 'cancel') return tx.clientSubscription.update({ where: { id: sub.id }, data: { status: 'Cancelled', endDate: dateOnly(b.startDate ?? new Date().toISOString().slice(0, 10)) } });
    if (action === 'amend') return tx.clientSubscription.update({ where: { id: sub.id }, data: { price: b.price ?? sub.price, amendments: [...((sub.amendments as unknown[]) ?? []), { at: new Date().toISOString(), by: u.id, note: b.note, price: b.price }] as never } });
    const start = b.startDate ?? (sub.renewalDate ? sub.renewalDate.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10));
    await tx.clientSubscription.update({ where: { id: sub.id }, data: { status: action === 'upgrade' ? 'Upgraded' : 'Expired', endDate: dateOnly(start) } });
    return tx.clientSubscription.create({ data: { clientId: sub.clientId, packageId: b.packageId ?? sub.packageId, billingCycle: sub.billingCycle, price: b.price ?? sub.price, startDate: dateOnly(start), renewalDate: sub.billingCycle === 'one-time' ? null : dateOnly(nextRenewal(start, sub.billingCycle)), replacesId: sub.id, autoRenew: sub.autoRenew } });
  });
  await audit(prisma, u.id, `subscription.${action}`, 'subscription', sub.id, b, req.ip);
  res.json({ data: out });
}));

// ------------------------------------------------------------------ quotations
const quoteSchema = z.object({
  title: z.string().min(3).max(190), leadId: z.number().int().positive().nullish(), clientId: z.number().int().positive().nullish(), packageId: z.number().int().positive().nullish(), validUntil: isoDate.nullish(), terms: z.string().max(10000).optional(),
  items: z.array(z.object({ description: z.string().min(1).max(255), quantity: z.string().regex(/^\d{1,6}(\.\d{1,3})?$/), unitPrice: z.string().regex(/^\d+(\.\d{1,2})?$/), discount: z.string().regex(/^\d+(\.\d{1,2})?$/).default('0'), taxRate: z.string().regex(/^\d{1,2}(\.\d{1,2})?$/).optional(), serviceId: z.number().int().positive().nullish() })).min(1).max(100),
  discount: z.string().regex(/^\d+(\.\d{1,2})?$/).default('0'),
});
crmRouter.post('/sales/quotations', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'quotations.manage');
  const b = quoteSchema.parse(req.body);
  if (!b.leadId && !b.clientId) throw badRequest('Choose a lead or a client.');
  const t = calculateInvoice(b.items.map((i) => ({ ...i, unitPrice: toMinor(i.unitPrice), discount: toMinor(i.discount) })), toMinor(b.discount));
  const q = await prisma.$transaction(async (tx) => {
    const number = await nextNumber(tx, 'quotation', REFERENCE_PREFIXES.quotation);
    return tx.quotation.create({ data: { number, title: b.title, leadId: b.leadId ?? null, clientId: b.clientId ?? null, packageId: b.packageId ?? null, validUntil: b.validUntil ? dateOnly(b.validUntil) : null, terms: b.terms, subtotal: toDec(t.subtotal), discount: toDec(t.discount), taxAmount: toDec(t.tax), total: toDec(t.total), createdById: u.id, items: { create: t.lines.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: toDec(l.unitPrice), discount: toDec(l.discount ?? 0), taxRate: l.taxRate ?? '0', lineTotal: toDec(l.total), serviceId: l.serviceId ?? null })) } }, include: { items: true } });
  });
  await audit(prisma, u.id, 'quotations.created', 'quotations', q.id, { number: q.number, total: q.total }, req.ip);
  res.status(201).json({ data: q });
}));
crmRouter.get('/sales/quotations/:id', route(async (req, res) => {
  assertCan(currentUser(req), 'quotations.manage');
  const q = await prisma.quotation.findUnique({ where: { id: intParam(req.params.id) }, include: { items: true, lead: { select: { id: true, name: true } }, client: { select: { id: true, name: true } } } });
  if (!q) throw notFound();
  res.json({ data: q });
}));

/** Package builder: replace a package's service lines. */
crmRouter.put('/packages/:id/items', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'packages.manage');
  const items = z.array(z.object({ serviceId: z.number().int().positive(), quantity: z.string().regex(/^\d{1,6}(\.\d{1,3})?$/).default('1'), unitPrice: z.string().regex(/^\d+(\.\d{1,2})?$/).nullish(), isAddon: z.boolean().default(false) })).max(100).parse(req.body.items);
  const id = intParam(req.params.id);
  await prisma.$transaction(async (tx) => {
    await tx.servicePackageItem.deleteMany({ where: { packageId: id } });
    for (const it of items) await tx.servicePackageItem.create({ data: { packageId: id, ...it, unitPrice: it.unitPrice ?? null } });
    await audit(tx, u.id, 'packages.items_updated', 'packages', id, items, req.ip);
  });
  res.json({ data: await prisma.servicePackage.findUnique({ where: { id }, include: { items: { include: { service: true } } } }) });
}));
crmRouter.get('/packages/:id/full', route(async (req, res) => {
  assertCan(currentUser(req), 'services.view');
  const p = await prisma.servicePackage.findUnique({ where: { id: intParam(req.params.id) }, include: { items: { include: { service: { include: { category: true } } } }, industry: true } });
  if (!p) throw notFound();
  const computed = p.items.reduce((a, i) => a + Math.round(dec(i.unitPrice ?? i.service.standardPrice) * Number(i.quantity)), 0);
  res.json({ data: { ...p, itemsTotal: toDec(computed), netPrice: toDec(dec(p.price) - dec(p.discount)) } });
}));

/** Client-ready package brochure PDF built from the package's details. */
crmRouter.get('/packages/:id/pdf', route(async (req, res) => {
  const id = intParam(req.params.id);
  if (!(await canViewPackage(currentUser(req), id))) throw forbidden('You do not have access to this package.');
  const { pdf, filename } = await renderPackagePdf(id);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.end(pdf);
}));

/** Name and colour of the campaigns on a page of leads (?ids=1,2), so the lead list can tint rows by campaign. */
crmRouter.get('/sales/lead-campaigns', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, leadDef.permissions.view);
  const ids = String(req.query.ids ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 100);
  // Only campaigns of leads this person can see; locked campaigns stay hidden without access.
  const used = ids.length ? await prisma.lead.findMany({ where: { AND: [scopeWhere(leadDef, u), { campaignId: { in: ids } }] }, select: { campaignId: true }, distinct: ['campaignId'] }) : [];
  const data = used.length ? await prisma.salesCampaign.findMany({ where: { AND: [{ id: { in: used.map((l) => l.campaignId!) } }, campaignAccessWhere(u)] }, select: { id: true, name: true, color: true } }) : [];
  res.json({ data });
}));

/** Every package's campaigns (name and colour) so the package list can tint rows by campaign. */
crmRouter.get('/packages/campaign-links', route(async (req, res) => {
  assertCan(currentUser(req), 'services.view');
  const links = await prisma.campaignPackage.findMany({
    where: { campaign: { status: { not: 'Archived' } } },
    include: { campaign: { select: { id: true, code: true, name: true, color: true } } },
    orderBy: [{ campaignId: 'asc' }, { position: 'asc' }],
  });
  res.json({ data: links.map((l) => ({ packageId: l.packageId, ...l.campaign })) });
}));

/** Who may link packages to campaigns: campaign managers or package managers. */
const canLinkCampaigns = (u: ReturnType<typeof currentUser>) => can(u, 'campaigns.manage') || can(u, 'packages.manage');

/** Campaigns this package is offered in, plus the campaigns it could be added to. */
crmRouter.get('/packages/:id/campaigns', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'services.view');
  const id = intParam(req.params.id);
  if (!(await prisma.servicePackage.findUnique({ where: { id }, select: { id: true } }))) throw notFound();
  const links = await prisma.campaignPackage.findMany({ where: { packageId: id }, include: { campaign: { select: { id: true, code: true, name: true, status: true, kind: true, color: true } } } });
  const canEdit = canLinkCampaigns(u);
  const available = canEdit
    ? await prisma.salesCampaign.findMany({ where: { AND: [{ status: { notIn: ['Archived', 'Deleted'] } }, campaignAccessWhere(u)] }, select: { id: true, code: true, name: true, status: true, kind: true, color: true }, orderBy: { createdAt: 'desc' }, take: 300 })
    : [];
  res.json({ data: { linked: links.map((l) => ({ ...l.campaign, offerGroup: l.offerGroup })), available, canEdit } });
}));

/** Replace the set of campaigns this package is offered in (other packages in those campaigns are untouched). */
crmRouter.put('/packages/:id/campaigns', route(async (req, res) => {
  const u = currentUser(req);
  if (!canLinkCampaigns(u)) throw forbidden('You cannot change campaign packages.');
  const id = intParam(req.params.id);
  const campaignIds = [...new Set(z.array(z.number().int().positive()).max(100).parse(req.body.campaignIds))];
  if (!(await prisma.servicePackage.findUnique({ where: { id }, select: { id: true } }))) throw notFound();
  const found = await prisma.salesCampaign.count({ where: { id: { in: campaignIds } } });
  if (found !== campaignIds.length) throw badRequest('One or more campaigns no longer exist.');
  await prisma.$transaction(async (tx) => {
    const current = await tx.campaignPackage.findMany({ where: { packageId: id }, select: { campaignId: true } });
    const had = new Set(current.map((c) => c.campaignId));
    const removed = [...had].filter((c) => !campaignIds.includes(c));
    const added = campaignIds.filter((c) => !had.has(c));
    if (removed.length) await tx.campaignPackage.deleteMany({ where: { packageId: id, campaignId: { in: removed } } });
    for (const campaignId of added) {
      const last = await tx.campaignPackage.aggregate({ where: { campaignId }, _max: { position: true } });
      await tx.campaignPackage.create({ data: { campaignId, packageId: id, position: (last._max.position ?? -1) + 1 } });
    }
    await audit(tx, u.id, 'packages.campaigns_updated', 'packages', id, { added, removed }, req.ip);
  });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ lead import (CSV) with duplicate detection
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024 } });
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim()));
}
crmRouter.post('/sales/leads/import/preview', upload.single('file'), route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'leads.import');
  if (!req.file) throw badRequest('Choose a CSV file.');
  const rows = parseCsv(req.file.buffer.toString('utf8').replace(/^﻿/, ''));
  if (rows.length < 2) throw badRequest('The file has no data rows.');
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const col = (n: string[]) => header.findIndex((h) => n.includes(h));
  const idx = { name: col(['name', 'business', 'business name', 'company']), contact: col(['contact', 'contact person']), phone: col(['phone', 'telephone', 'mobile']), email: col(['email']), source: col(['source']), notes: col(['notes', 'note']) };
  if (idx.name < 0) throw badRequest('A "name" column is required.');
  const existing = await prisma.lead.findMany({ select: { id: true, email: true, phone: true, name: true } });
  const known = new Map<string, number>();
  for (const l of existing) for (const k of contactKeys(l)) known.set(k, l.id);
  const seen = new Set<string>();
  const parsed = rows.slice(1, 1001).map((r, i) => {
    const rec = { line: i + 2, name: r[idx.name]?.trim() ?? '', contactPerson: r[idx.contact]?.trim() || null, phone: r[idx.phone]?.trim() || null, email: r[idx.email]?.trim().toLowerCase() || null, source: r[idx.source]?.trim() || 'Import', notes: r[idx.notes]?.trim() || null };
    const keys = contactKeys(rec);
    const dupOf = keys.map((k) => known.get(k)).find(Boolean) ?? null;
    const dupInFile = keys.some((k) => seen.has(k));
    keys.forEach((k) => seen.add(k));
    const error = !rec.name ? 'Name is required.' : rec.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(rec.email) ? 'Invalid email.' : null;
    return { ...rec, status: error ? 'error' : dupOf ? 'duplicate' : dupInFile ? 'duplicate_in_file' : 'new', duplicateOf: dupOf, error };
  });
  const token = randomToken(32);
  await prisma.leadImportBatch.create({ data: { token: sha256(token), userId: u.id, payload: parsed as never, expiresAt: new Date(Date.now() + 3600_000) } });
  res.json({ data: { token, rows: parsed, summary: { total: parsed.length, new: parsed.filter((p) => p.status === 'new').length, duplicates: parsed.filter((p) => p.status !== 'new' && p.status !== 'error').length, errors: parsed.filter((p) => p.status === 'error').length } } });
}));
crmRouter.post('/sales/leads/import/confirm', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'leads.import');
  const { token } = z.object({ token: z.string().min(20) }).parse(req.body);
  const batch = await prisma.leadImportBatch.findUnique({ where: { token: sha256(token) } });
  if (!batch || batch.userId !== u.id || batch.expiresAt < new Date()) throw badRequest('This import preview has expired. Upload the file again.');
  if (batch.result) throw conflict('This import was already confirmed.');
  const rows = (batch.payload as { status: string; name: string; contactPerson: string | null; phone: string | null; email: string | null; source: string; notes: string | null }[]).filter((r) => r.status === 'new');
  const created = await prisma.$transaction(async (tx) => {
    const ids: number[] = [];
    for (const r of rows) {
      const lead = await tx.lead.create({ data: { referenceNo: await nextNumber(tx, 'lead', REFERENCE_PREFIXES.lead), name: r.name, contactPerson: r.contactPerson, phone: r.phone, email: r.email, source: r.source, notes: r.notes, stageId: stageId('new'), ownerId: u.id, createdById: u.id, assignedAt: new Date() } });
      await startLead(tx, lead, u.id, 'import');
      ids.push(lead.id);
    }
    await tx.leadImportBatch.update({ where: { id: batch.id }, data: { result: { created: ids } as never } });
    return ids;
  }, { timeout: 120000 });
  await audit(prisma, u.id, 'leads.imported', 'leads', null, { count: created.length }, req.ip);
  res.json({ data: { created: created.length } });
}));

// ------------------------------------------------------------------ client workspace
crmRouter.get('/clients/:id/workspace', route(async (req, res) => {
  const u = currentUser(req);
  const client = await prisma.client.findFirst({ where: { AND: [{ id: intParam(req.params.id) }, scopeWhere(clientDef, u)] }, include: { industry: true, accountManager: { select: { id: true, name: true } }, contacts: true, socialProfiles: true, socialProfile: true } });
  if (!client) throw notFound();
  const finance = can(u, 'finance.view');
  const [subscriptions, projects, contentCounts, upcoming, invoices, meetings, timeAgg, files, timeline, approvals] = await Promise.all([
    prisma.clientSubscription.findMany({ where: { clientId: client.id }, include: { package: { select: { id: true, name: true, code: true } } }, orderBy: { startDate: 'desc' } }),
    prisma.project.findMany({ where: { clientId: client.id, archived: false }, select: { id: true, referenceNo: true, name: true, status: true, progress: true, dueDate: true, projectType: true }, orderBy: { createdAt: 'desc' } }),
    prisma.contentItem.groupBy({ by: ['statusKey'], where: { clientId: client.id, archived: false }, _count: true }),
    prisma.contentItem.findMany({ where: { clientId: client.id, archived: false, publishAt: { gte: new Date() } }, select: { id: true, title: true, publishAt: true, statusKey: true }, orderBy: { publishAt: 'asc' }, take: 10 }),
    finance ? prisma.invoice.findMany({ where: { clientId: client.id }, select: { id: true, number: true, issueDate: true, dueDate: true, total: true, status: true, receipts: { select: { amount: true, voidJournalId: true, receivedDate: true } } }, orderBy: { issueDate: 'desc' } }) : Promise.resolve([]),
    prisma.meeting.findMany({ where: { clientId: client.id }, orderBy: { startAt: 'desc' }, take: 20 }),
    prisma.timeEntry.aggregate({ where: { clientId: client.id, status: 'STOPPED' }, _sum: { durationMinutes: true } }),
    prisma.fileObject.findMany({ where: { entityType: 'client', entityId: client.id, deletedAt: null }, select: { id: true, filename: true, mime: true, createdAt: true } }),
    prisma.activity.findMany({ where: { OR: [{ entityType: 'client', entityId: client.id }, ...(client.sourceLeadId ? [{ entityType: 'lead', entityId: client.sourceLeadId }] : [])] }, include: { user: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 100 }),
    prisma.approvalRequest.findMany({ where: { status: 'PENDING', OR: [{ entityType: 'content_item', entityId: { in: (await prisma.contentItem.findMany({ where: { clientId: client.id }, select: { id: true } })).map((c) => c.id) } }] }, select: { id: true, title: true, type: true, createdAt: true } }),
  ]);
  const invoiceRows = invoices.map((i) => { const paid = i.receipts.filter((r) => !r.voidJournalId).reduce((a, r) => a + dec(r.amount), 0); return { ...i, paid: toDec(paid), balance: toDec(dec(i.total) - paid) }; });
  res.json({
    data: {
      client, subscriptions, projects, content: { byStatus: contentCounts, upcoming }, invoices: invoiceRows, outstanding: finance ? toDec(invoiceRows.filter((i) => i.status !== 'VOID').reduce((a, i) => a + dec(i.balance), 0)) : null,
      meetings, trackedHours: Math.round(((timeAgg._sum.durationMinutes ?? 0) / 60) * 10) / 10, files, timeline, pendingApprovals: approvals,
    },
  });
}));

/** Invite a client contact to the restricted client portal. */
crmRouter.post('/clients/:id/portal-users', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'admin.users');
  const b = z.object({ name: z.string().min(2).max(160), email: z.string().trim().toLowerCase().email() }).parse(req.body);
  const client = await prisma.client.findUnique({ where: { id: intParam(req.params.id) } });
  if (!client) throw notFound();
  const role = await prisma.role.findUniqueOrThrow({ where: { key: 'client' } });
  const { createPasswordToken } = await import('../auth/router.js');
  const user = await prisma.user.create({ data: { name: b.name, email: b.email, passwordHash: '!', mustResetPassword: false, kind: 'CLIENT', roleId: role.id, clientId: client.id } });
  await createPasswordToken(user.id, user.email, 'invite');
  await audit(prisma, u.id, 'portal.user_invited', 'client', client.id, { userId: user.id, email: b.email }, req.ip);
  res.status(201).json({ data: { id: user.id, email: user.email } });
}));
