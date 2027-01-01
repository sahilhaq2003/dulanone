/** Sales performance, employee targets, plans, recaps and sales rules. All figures are computed in performance.ts. */
import { Router } from 'express';
import { z } from 'zod';
import { addDays, DEFAULT_STAGE_LIMITS, followUpDeadline, MAIN_STAGES, periodWindow, SALES_TARGET_TYPES, SalesTargetType, stringList, TARGET_PRESETS, WON_CRITERIA } from '@dulan/domain';
import { badRequest, dateOnly, forbidden, intParam, notFound, prisma, Prisma, route, ymd } from '../../lib/core.js';
import { audit, notify, setSetting, usersWithPermission } from '../../lib/services.js';
import { assertCan, AuthUser, can, currentUser, scope, staffOnly } from '../../middleware/auth.js';
import { campaignAccessWhere, todayLocal, userNames } from '../campaigns/service.js';
import { acquisitionDashboard, carryForward, dayRange, loadPeople, managementDashboard, Metric, missedTargets, PerformanceContext, Person, planActuals, RECORDS, records, researchDashboard, visibleUserIds, warnings } from './performance.js';
import { canAssign, SALES_SETTING_KEYS, salesSettings, stageLimitKey } from './service.js';

const TARGET_TYPES = Object.keys(SALES_TARGET_TYPES) as [SalesTargetType, ...SalesTargetType[]];
export const salesRouter = Router();
salesRouter.use('/sales', staffOnly);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const rangeQuery = z.object({ from: isoDate.optional(), to: isoDate.optional(), campaignId: z.coerce.number().int().positive().optional(), userId: z.coerce.number().int().positive().optional() });
function parseRange(q: unknown) {
  const b = rangeQuery.parse(Object.fromEntries(Object.entries(q as Record<string, unknown>).filter(([, v]) => v !== ''))), today = todayLocal();
  const from = b.from ?? today, to = b.to ?? (b.from && b.from > today ? b.from : today);
  if (from > to) throw badRequest('The start date must be before the end date.');
  if (addDays(from, 800) < to) throw badRequest('Choose a period of at most two years.');
  return { ...b, from, to };
}
const assertVisible = (u: AuthUser, id: number) => { const v = visibleUserIds(u); if (v && !v.includes(id)) throw forbidden('You can only open your own performance.'); };
async function person(id: number): Promise<Person> { const [p] = await loadPeople({ id }); if (!p) throw notFound('Employee not found.'); return p; }
/** Employees whose targets the user may set: everyone, or the direct team. */
function assertTargets(u: AuthUser, ids: number[]) {
  assertCan(u, 'sales.targets.manage', 'You do not have permission to manage employee targets.');
  if (scope(u, 'sales.targets.manage') !== 'all' && !u.isAdmin && ids.some((i) => !u.teamUserIds.includes(i))) throw forbidden('You can only manage the targets of your own team.');
}

// ------------------------------------------------------------------ performance
salesRouter.get('/sales/performance/people', route(async (req, res) => {
  const u = currentUser(req), v = visibleUserIds(u), people = await loadPeople({ active: true, ...(v ? { id: { in: v } } : {}) }), t = todayLocal(), ctx = await PerformanceContext.load(people, t, t);
  const campaigns = await prisma.salesCampaign.findMany({ where: campaignAccessWhere(u), select: { id: true, name: true }, orderBy: { name: 'asc' } });
  res.json({ campaigns, data: people.map((p) => ({ id: p.id, name: p.name, employeeNo: p.employeeNo, types: ctx.types(p, t) })), me: u.id, can: { management: can(u, 'sales.performance.view'), targets: can(u, 'sales.targets.manage'), settings: can(u, 'sales.settings.manage') } });
}));
salesRouter.get('/sales/performance/employee/:id', route(async (req, res) => {
  const u = currentUser(req), id = intParam(req.params.id);
  assertVisible(u, id);
  const q = parseRange(req.query), type = z.enum(TARGET_TYPES).parse(req.query.type), date = isoDate.optional().parse(req.query.date || undefined) ?? (q.to > todayLocal() ? todayLocal() : q.to);
  res.json({ data: await (type === 'research' ? researchDashboard : acquisitionDashboard)(await person(id), q.from, q.to, date, q.campaignId) });
}));
salesRouter.get('/sales/performance/management', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'sales.performance.view');
  const q = parseRange(req.query);
  if (q.userId) assertVisible(u, q.userId);
  res.json({ data: await managementDashboard(u, q) });
}));
/** The records behind one counter, from the same query the counter uses. */
salesRouter.get('/sales/performance/records', route(async (req, res) => {
  const u = currentUser(req), q = parseRange(req.query);
  const metric = z.enum(Object.keys(RECORDS) as [Metric, ...Metric[]]).parse(req.query.metric), industry = z.string().max(190).optional().parse(req.query.industry || undefined), page = z.coerce.number().int().min(1).default(1).parse(req.query.page || undefined);
  if (q.userId) assertVisible(u, q.userId); else if (!can(u, 'sales.performance.view')) throw forbidden();
  const rows = await records(metric, { from: q.from, to: q.to, users: q.userId ? [q.userId] : visibleUserIds(u), campaignId: q.campaignId, industry });
  const shown = rows.slice((page - 1) * 50, page * 50), names = await userNames(shown.map((r) => r.userId));
  res.json({ data: shown.map((r) => ({ ...r, user: r.userId ? names[r.userId] : null })), label: RECORDS[metric].label, kind: RECORDS[metric].kind, total: rows.length, page, pages: Math.max(1, Math.ceil(rows.length / 50)) });
}));
salesRouter.get('/sales/performance/missed', route(async (req, res) => {
  const u = currentUser(req), q = parseRange(req.query), v = visibleUserIds(u);
  if (q.userId) assertVisible(u, q.userId);
  res.json({ data: await missedTargets(await loadPeople(q.userId ? { id: q.userId } : v ? { id: { in: v } } : {}), q.from, q.to) });
}));
salesRouter.get('/sales/performance/warnings', route(async (req, res) => {
  const u = currentUser(req), p = await person(u.id), t = todayLocal(), ctx = await PerformanceContext.load([p], t, t);
  res.json({ data: (await Promise.all(ctx.types(p, t).map(async (type) => (await warnings(ctx, p, type)).map((w) => ({ ...w, type }))))).flat() });
}));

/** Scheduled follow-ups with their status; overdue ones first. Own follow-ups, or everybody's with the performance permission. */
salesRouter.get('/sales/follow-ups', route(async (req, res) => {
  const u = currentUser(req), q = parseRange({ from: '2000-01-01', to: '2001-01-01', ...req.query, ...(req.query.from ? {} : { from: undefined }), ...(req.query.to ? {} : { to: undefined }) });
  const b = z.object({ status: z.enum(['overdue', 'pending', 'completed', 'rescheduled', 'cancelled', 'closed', '']).default('overdue'), type: z.enum(['first', 'second', 'other', '']).default(''), page: z.coerce.number().int().min(1).default(1) }).parse({ status: req.query.status, type: req.query.type, page: req.query.page || undefined });
  const v = visibleUserIds(u), ranged = !!(req.query.from || req.query.to);
  if (q.userId) assertVisible(u, q.userId);
  const key = { first: ['contacted', 'follow_up_1'], second: ['follow_up_2'] } as const;
  const where: Prisma.LeadFollowUpWhereInput = {
    userId: q.userId ?? (v ? { in: v } : undefined), ...(b.status ? { status: b.status === 'overdue' ? 'pending' : b.status } : {}), ...(ranged ? { dueAt: dayRange(req.query.from ? q.from : '2000-01-01', req.query.to ? q.to : '2100-01-01') } : {}),
    lead: { campaignId: q.campaignId, ...(b.type === 'other' ? { stage: { key: { notIn: [...MAIN_STAGES] } } } : b.type ? { stage: { key: { in: [...key[b.type]] } } } : {}) },
  };
  const now = new Date();
  const rows = (await prisma.leadFollowUp.findMany({ where, include: { lead: { select: { id: true, name: true, referenceNo: true, phone: true, campaignId: true, stage: { select: { name: true } } } } }, orderBy: { dueAt: 'asc' }, take: 5000 }))
    .map((f) => ({ ...f, overdue: f.status === 'pending' && followUpDeadline(f.dueAt) <= now })).filter((f) => b.status !== 'overdue' || f.overdue).filter((f) => b.status !== 'pending' || !f.overdue);
  const shown = rows.slice((b.page - 1) * 50, b.page * 50), names = await userNames(shown.map((r) => r.userId));
  const [campaigns, notices, emails] = await Promise.all([
    prisma.salesCampaign.findMany({ where: campaignAccessWhere(u), select: { id: true, name: true } }),
    prisma.notification.findMany({ where: { type: 'lead.followup_overdue', entityId: { in: shown.map((r) => r.leadId) } }, select: { entityId: true, createdAt: true, title: true } }),
    prisma.emailOutbox.findMany({ where: { leadId: { in: shown.map((r) => r.leadId) }, followUpAt: { not: null } }, select: { leadId: true, followUpAt: true, status: true, createdAt: true, sentAt: true } }),
  ]);
  const cname = new Map(campaigns.map((c) => [c.id, c.name]));
  res.json({
    data: shown.map((r) => ({
      id: r.id, leadId: r.leadId, lead: r.lead.name, ref: r.lead.referenceNo, phone: r.lead.phone, stage: r.lead.stage.name, campaign: r.lead.campaignId ? cname.get(r.lead.campaignId) ?? 'Restricted campaign' : null, user: r.userId ? names[r.userId] : null, dueAt: r.dueAt, status: r.overdue ? 'overdue' : r.status, closedAt: r.closedAt,
      notices: [...notices.filter((n) => n.entityId === r.leadId && n.createdAt >= r.dueAt).map((n) => ({ at: n.createdAt, how: 'In-app' })), ...emails.filter((e) => e.leadId === r.leadId && e.followUpAt!.getTime() === r.dueAt.getTime()).map((e) => ({ at: e.sentAt ?? e.createdAt, how: `Email (${e.status})` }))],
    })), total: rows.length, page: b.page, pages: Math.max(1, Math.ceil(rows.length / 50)), campaigns,
  });
}));

/** Employees who can work on sales leads, for the assignment dialogs. */
salesRouter.get('/sales/salespeople', route(async (req, res) => {
  const u = currentUser(req);
  if (![[false, false], [true, false], [false, true], [true, true]].some(([bulk, re]) => canAssign(u, bulk!, re!))) throw forbidden();
  const has = (...p: string[]) => ({ role: { permissions: { some: { permission: { in: [...p, '*'] } } } } });
  res.json({ data: await prisma.user.findMany({ where: { active: true, kind: 'STAFF', AND: [has('leads.view', 'sales.leads.view_all', 'sales.leads.view_employee'), has('leads.edit')] }, select: { id: true, name: true }, orderBy: { name: 'asc' } }) });
}));

// ------------------------------------------------------------------ targets
const amount = z.number().int().min(0).max(100_000);
salesRouter.get('/sales/targets', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'sales.targets.manage');
  const all = u.isAdmin || scope(u, 'sales.targets.manage') === 'all';
  const [rows, people, roles, departments] = await Promise.all([
    prisma.salesTargetSetting.findMany({ where: all ? {} : { userId: { in: u.teamUserIds } }, orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }] }), loadPeople({ active: true, ...(all ? {} : { id: { in: u.teamUserIds } }) }),
    prisma.role.findMany({ select: { key: true, name: true }, orderBy: { name: 'asc' } }), prisma.department.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  const names = await userNames([...rows.flatMap((r) => [r.userId, r.createdById])]), t = todayLocal(), ctx = await PerformanceContext.load(people, t, t);
  const inForce = new Set(people.flatMap((p) => TARGET_TYPES.map((type) => ctx.target(p, type, t)?.id)));
  const who = (r: (typeof rows)[number]) => (r.userId ? names[r.userId] : r.roleKey ? `Role: ${roles.find((x) => x.key === r.roleKey)?.name ?? r.roleKey}` : `Department: ${departments.find((x) => x.id === r.departmentId)?.name ?? r.departmentId}`);
  res.json({ data: rows.map((r) => ({ ...r, effectiveFrom: ymd(r.effectiveFrom), appliesTo: who(r), createdBy: r.createdById ? names[r.createdById] : null, inForce: inForce.has(r.id) })), people, roles: all ? roles : [], departments: all ? departments : [], presets: TARGET_PRESETS });
}));
/** A change is always a new record from its effective date; earlier settings stay, so past reports keep the target of their time. */
salesRouter.post('/sales/targets', route(async (req, res) => {
  const u = currentUser(req);
  const b = z.object({
    type: z.enum(TARGET_TYPES), userId: z.number().int().positive().nullish(), roleKey: z.string().max(60).nullish(), departmentId: z.number().int().positive().nullish(), effectiveFrom: isoDate, active: z.boolean().default(true),
    daily: amount, weekly: amount.nullish(), monthly: amount.nullish(), workingDays: z.number().int().min(1).max(31).nullish(), monthlyWins: amount.nullish(), followUpPct: z.number().int().min(0).max(100).default(100), reason: z.string().trim().max(2000).nullish(),
  }).parse(req.body);
  if ([b.userId, b.roleKey, b.departmentId].filter(Boolean).length !== 1) throw badRequest('Choose one employee, one role or one department.');
  if (b.userId) { await person(b.userId); assertTargets(u, [b.userId]); } else if (!u.isAdmin && scope(u, 'sales.targets.manage') !== 'all') throw forbidden('You can only set targets for employees of your team.'); else assertTargets(u, []);
  if (b.active && !b.daily) throw badRequest('Enter the daily target.');
  const same = { type: b.type, userId: b.userId ?? null, roleKey: b.roleKey ?? null, departmentId: b.departmentId ?? null }, before = await prisma.salesTargetSetting.findFirst({ where: same, orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }] });
  if ((before || b.effectiveFrom < todayLocal()) && (b.reason ?? '').length < 3) throw badRequest(before ? 'Record the reason for changing this target.' : 'Record the reason for a target that starts in the past.');
  const row = await prisma.$transaction(async (tx) => {
    const r = await tx.salesTargetSetting.create({ data: { ...b, effectiveFrom: dateOnly(b.effectiveFrom), createdById: u.id } });
    await audit(tx, u.id, 'sales.target_set', 'sales_target', r.id, { ...b, previous: before ? { id: before.id, daily: before.daily, weekly: before.weekly, monthly: before.monthly, monthlyWins: before.monthlyWins, workingDays: before.workingDays, effectiveFrom: ymd(before.effectiveFrom) } : null }, req.ip);
    return r;
  });
  if (b.userId && b.userId !== u.id) await notify({ userIds: [b.userId], type: 'target.assigned', title: 'Your sales target was updated', body: b.active ? `${b.daily} a day from ${b.effectiveFrom}.` : `No target from ${b.effectiveFrom}.`, link: `/sales/performance/me?type=${b.type}` });
  res.status(201).json({ data: row });
}));

// ------------------------------------------------------------------ plans
const planQuery = z.object({ userId: z.coerce.number().int().positive(), period: z.enum(['weekly', 'monthly']), date: isoDate });
salesRouter.get('/sales/plans', route(async (req, res) => {
  const u = currentUser(req), q = planQuery.parse(req.query);
  assertVisible(u, q.userId);
  const p = await person(q.userId), w = periodWindow(q.period, q.date), ctx = await PerformanceContext.load([p], w.start, w.end), plan = ctx.plan(p, q.period, w.start);
  const days = ctx.workdaysIn(p, w.start, w.end), types = ctx.types(p, w.end < ctx.today ? w.end : q.date);
  const [actual, carry, campaigns, industries] = await Promise.all([planActuals(p, w.start, w.end), carryForward(p, w.start), prisma.salesCampaign.findMany({ where: campaignAccessWhere(u), select: { id: true, name: true }, orderBy: { name: 'asc' } }), prisma.industry.findMany({ select: { name: true }, orderBy: { name: 'asc' } })]);
  const planned = { research: types.includes('research') ? ctx.planned(p, 'research', q.period, q.date).target : plan?.researchTarget ?? 0, contacts: types.includes('acquisition') ? ctx.planned(p, 'acquisition', q.period, q.date).target : plan?.contactTarget ?? 0, wins: q.period === 'monthly' ? ctx.plannedWins(p, q.date) : plan?.winTarget ?? 0, followUps: plan?.followUpTarget ?? actual.followUpsDue, meetings: plan?.meetingTarget ?? 0, revenue: Number(plan?.revenueTarget ?? 0) };
  const row = (key: string, label: string, target: number, done: number, unit = 'count') => ({ key, label, unit, planned: target, actual: done, remaining: Math.max(0, target - done), variance: Math.round((done - target) * 100) / 100, pct: target ? Math.round((done / target) * 1000) / 10 : null });
  res.json({ data: {
    period: { type: q.period, ...w, workingDays: plan?.workingDays ?? days.length, calendarWorkingDays: days.length }, person: { id: p.id, name: p.name }, plan: plan ? { ...plan, industries: stringList(plan.industries), campaignIds: Array.isArray(plan.campaignIds) ? plan.campaignIds : [], revenueTarget: plan.revenueTarget ? String(plan.revenueTarget) : null } : null,
    lines: [row('research', 'Research leads', planned.research, actual.research), row('contacts', 'New contacts', planned.contacts, actual.contacts), row('wins', 'Won leads', planned.wins, actual.wins), row('followUps', 'Follow-ups completed', planned.followUps, actual.followUps), row('meetings', 'Meetings arranged', planned.meetings, actual.meetings), row('revenue', 'Verified revenue (LKR)', planned.revenue, Number(actual.revenue), 'money')].filter((l) => l.planned || l.actual),
    carry, options: { campaigns, industries: industries.map((i) => i.name) }, canEdit: can(u, 'sales.targets.manage') && (u.isAdmin || scope(u, 'sales.targets.manage') === 'all' || u.teamUserIds.includes(p.id)),
  } });
}));
salesRouter.put('/sales/plans', route(async (req, res) => {
  const u = currentUser(req);
  const b = planQuery.extend({ userId: z.number().int().positive(), workingDays: z.number().int().min(0).max(31).nullish(), researchTarget: amount.nullish(), contactTarget: amount.nullish(), winTarget: amount.nullish(), revenueTarget: z.string().regex(/^\d+(\.\d{1,2})?$/).nullish(), followUpTarget: amount.nullish(), meetingTarget: amount.nullish(), industries: z.array(z.string().max(120)).max(50).default([]), campaignIds: z.array(z.number().int().positive()).max(50).default([]), activities: z.string().max(5000).nullish(), carryForward: z.string().max(5000).nullish() }).parse(req.body);
  assertTargets(u, [b.userId]);
  await person(b.userId);
  const { period, date, userId, ...data } = b, w = periodWindow(period, date), key = { userId, periodType: period, periodStart: dateOnly(w.start) };
  const saved = await prisma.$transaction(async (tx) => {
    const before = await tx.salesPlan.findUnique({ where: { userId_periodType_periodStart: key } });
    const r = await tx.salesPlan.upsert({ where: { userId_periodType_periodStart: key }, create: { ...key, ...data, periodEnd: dateOnly(w.end), createdById: u.id }, update: data });
    await audit(tx, u.id, before ? 'sales.plan_updated' : 'sales.plan_created', 'sales_plan', r.id, { userId, period, start: w.start, before, after: data }, req.ip);
    return r;
  });
  if (userId !== u.id) await notify({ userIds: [userId], type: 'target.assigned', title: `Your ${period} sales plan was updated`, body: `${w.start} to ${w.end}`, link: '/sales/plans' });
  res.json({ data: saved });
}));

// ------------------------------------------------------------------ monthly research recap
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
salesRouter.get('/sales/recaps/:userId/:month', route(async (req, res) => {
  const u = currentUser(req), id = intParam(req.params.userId, 'userId'), m = month.parse(req.params.month);
  assertVisible(u, id);
  const w = periodWindow('monthly', `${m}-01`), t = todayLocal();
  const [recap, figures] = await Promise.all([prisma.researchRecap.findUnique({ where: { userId_month: { userId: id, month: m } } }), researchDashboard(await person(id), w.start, w.end, w.end < t ? w.end : w.start > t ? w.start : t)]);
  res.json({ data: { recap, figures, canEdit: id === u.id } });
}));
salesRouter.put('/sales/recaps/:month', route(async (req, res) => {
  const u = currentUser(req), m = month.parse(req.params.month);
  if (!can(u, 'research.create')) throw forbidden();
  const text = z.string().max(5000).nullish();
  const b = z.object({ areas: text, observations: text, challenges: text, outstanding: text, opportunities: text, recommendations: text }).strict().parse(req.body);
  const r = await prisma.researchRecap.upsert({ where: { userId_month: { userId: u.id, month: m } }, create: { userId: u.id, month: m, ...b }, update: b });
  await audit(prisma, u.id, 'research.recap_saved', 'research_recap', r.id, { month: m }, req.ip);
  await notify({ userIds: (await usersWithPermission('sales.performance.view')).filter((x) => x !== u.id), type: 'research.recap', title: `Monthly research recap: ${u.name}`, body: m, link: `/sales/recap?user=${u.id}&month=${m}`, dedupeKey: `research-recap-${u.id}-${m}` });
  res.json({ data: r });
}));

// ------------------------------------------------------------------ sales rules
salesRouter.get('/sales/settings', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'sales.settings.manage');
  const staff = await loadPeople({ active: true });
  res.json({ data: await salesSettings(), people: staff.map((p) => ({ id: p.id, name: p.name })) });
}));
salesRouter.put('/sales/settings', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'sales.settings.manage');
  const b = z.object({
    limits: z.object(Object.fromEntries(Object.keys(DEFAULT_STAGE_LIMITS).map((k) => [k, z.number().min(1).max(365)]))).strict(), dayMode: z.enum(['calendar', 'working']), minCallSeconds: z.number().int().min(0).max(3600), requiredAttempts: z.number().int().min(0).max(50), wonCriterion: z.enum(WON_CRITERIA), lostRecipients: z.array(z.number().int().positive()).max(50),
  }).strict().parse(req.body);
  const before = await salesSettings();
  if (b.lostRecipients.length !== (await prisma.user.count({ where: { id: { in: b.lostRecipients }, kind: 'STAFF' } }))) throw badRequest('Choose existing staff members as recipients.');
  await prisma.$transaction(async (tx) => {
    for (const [k, v] of Object.entries(b.limits)) await setSetting(stageLimitKey(k), String(v), tx);
    for (const k of ['dayMode', 'minCallSeconds', 'requiredAttempts', 'wonCriterion'] as const) await setSetting(SALES_SETTING_KEYS[k], String(b[k]), tx);
    await setSetting(SALES_SETTING_KEYS.lostRecipients, b.lostRecipients.join(','), tx);
    await audit(tx, u.id, 'sales.settings_updated', 'settings', null, { before, after: b }, req.ip);
  });
  res.json({ data: await salesSettings() });
}));
