/**
 * Sales & marketing target management API.
 *
 * Permissions (enforced here, the web app only mirrors them):
 *   targets.view       own targets, record authorised manual achievements
 *   targets.manage     create / assign / monitor targets within the role's scope (team / department / all)
 *   targets.approve    verify manual achievements within scope (never one's own)
 *   targets.configure  categories, KPIs, teams, working days and thresholds
 */
import { Router } from 'express';
import { z } from 'zod';
import { periodWindow, planDistribution, distribute, workingDays, funnelRates, furthestStage, addDays, TARGET_PRIORITIES, TARGET_LIFECYCLE, TARGET_STATUS_LABEL, TargetStatus } from '@dulan/domain';
import { prisma, Prisma, route, intParam, notFound, badRequest, forbidden, conflict, dateOnly, ymd, Tx } from '../../lib/core.js';
import { audit, notify, usersWithPermission } from '../../lib/services.js';
import { sendExport, Column } from '../../lib/exports.js';
import { currentUser, can, scope, staffOnly, loadPrincipal, AuthUser } from '../../middleware/auth.js';
import { campaignAccessWhere } from '../campaigns/service.js';
import { SOURCES, SOURCE_BY_KEY } from './sources.js';
import {
  ensureDefaults, targetSettings, saveTargetSettings, workCalendar, visibleTargetWhere, managedUserIds, assertCanAssign, assertCanManageTarget, evalContext, evaluateAll, evaluate,
  instanceWindow, measure, notifyCompleted, notifyOnce, audience, targetInclude, TargetRow, Evaluated, EvalContext, todayLocal, departmentUserIds,
} from './service.js';

export const targetsRouter = Router();
targetsRouter.use('/targets', staffOnly, (req, _res, next) => {
  if (!can(currentUser(req), 'targets.view')) return next(forbidden('Your role does not include targets.'));
  ensureDefaults().then(() => next(), next);
});

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const optId = z.coerce.number().int().positive().optional();
const VIEWS = ['daily', 'weekly', 'monthly', 'custom'] as const;
const filterSchema = z.object({
  view: z.enum(VIEWS).default('monthly'), date: isoDate.optional(), userId: optId, teamId: optId, departmentId: optId, campaignId: optId, categoryId: optId,
  status: z.enum(['completed', 'on_track', 'at_risk', 'behind', 'not_started']).optional(), lifecycle: z.enum(['Active', 'Paused', 'Cancelled', 'Archived', 'all']).default('Active'),
});
type Filters = z.infer<typeof filterSchema>;
const pctCap = (e: Evaluated) => Math.min(100, e.pct);
const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);

function viewWindow(view: (typeof VIEWS)[number], date: string) {
  return periodWindow(view === 'custom' ? 'monthly' : view, date);
}

/** Prisma filter for the dashboard filters (always combined with the caller's visibility). */
/** Targets whose dates touch [start, end] (recurring targets have an open or later end). Keeps queries small as history grows. */
const activeIn = (start: string, end: string): Prisma.TargetWhereInput => ({ startDate: { lte: dateOnly(end) }, OR: [{ endDate: null }, { endDate: { gte: dateOnly(start) } }] });

async function filterWhere(u: AuthUser, f: Filters, date: string): Promise<Prisma.TargetWhereInput> {
  const w = viewWindow(f.view, date);
  const and: Prisma.TargetWhereInput[] = [await visibleTargetWhere(u), { periodType: f.view }, activeIn(w.start, w.end)];
  if (f.lifecycle !== 'all') and.push({ status: f.lifecycle });
  if (f.categoryId) and.push({ kpi: { categoryId: f.categoryId } });
  if (f.campaignId) and.push({ campaignId: f.campaignId });
  if (f.userId) and.push({ OR: [{ assigneeType: 'user', userId: f.userId }, { assigneeType: 'team', team: { members: { some: { userId: f.userId } } } }] });
  if (f.teamId) {
    const members = (await prisma.targetTeamMember.findMany({ where: { teamId: f.teamId }, select: { userId: true } })).map((m) => m.userId);
    and.push({ OR: [{ assigneeType: 'team', teamId: f.teamId }, { assigneeType: 'user', userId: { in: members } }] });
  }
  if (f.departmentId) {
    const users = await departmentUserIds(f.departmentId);
    and.push({ OR: [{ assigneeType: 'department', departmentId: f.departmentId }, { assigneeType: 'user', userId: { in: users } }, { assigneeType: 'team', team: { departmentId: f.departmentId } }] });
  }
  return { AND: and };
}

async function loadEvaluated(u: AuthUser, f: Filters, date: string, ctx?: EvalContext) {
  const w = viewWindow(f.view, date);
  const c = ctx ?? (await evalContext(w.start, w.end));
  const rows = await prisma.target.findMany({ where: await filterWhere(u, f, date), include: targetInclude, take: 2000 });
  let list = await evaluateAll(c, rows, date, w);
  if (f.status) list = list.filter((e) => e.status === f.status);
  return { list, window: w, rows, ctx: c };
}

function summarise(list: Evaluated[]) {
  const by = (s: TargetStatus) => list.filter((e) => e.status === s).length;
  const categories = new Map<string, { category: string; color: string | null; targets: number; pcts: number[]; completed: number }>();
  for (const e of list) {
    const c = categories.get(e.category) ?? { category: e.category, color: e.categoryColor, targets: 0, pcts: [], completed: 0 };
    c.targets++; c.pcts.push(pctCap(e)); if (e.status === 'completed') c.completed++;
    categories.set(e.category, c);
  }
  return {
    total: list.length, completed: by('completed'), onTrack: by('on_track'), atRisk: by('at_risk'), behind: by('behind'), notStarted: by('not_started'),
    avgPct: avg(list.map(pctCap)), pendingApprovals: list.filter((e) => e.pending > 0).length,
    categories: [...categories.values()].map((c) => ({ category: c.category, color: c.color, targets: c.targets, completed: c.completed, avgPct: avg(c.pcts) })),
  };
}

// ------------------------------------------------------------------ meta
targetsRouter.get('/targets/meta', route(async (req, res) => {
  const u = currentUser(req);
  const managed = await managedUserIds(u);
  const [settings, categories, teams, departments, users, campaigns] = await Promise.all([
    targetSettings(),
    prisma.targetCategory.findMany({ orderBy: [{ position: 'asc' }, { name: 'asc' }], include: { kpis: { orderBy: [{ position: 'asc' }, { name: 'asc' }] } } }),
    prisma.targetTeam.findMany({ orderBy: { name: 'asc' }, include: { members: { select: { userId: true } } } }),
    prisma.department.findMany({ where: { active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
    prisma.user.findMany({ where: { active: true, kind: 'STAFF', ...(managed ? { id: { in: managed } } : {}) }, orderBy: { name: 'asc' }, select: { id: true, name: true, employee: { select: { departmentId: true, designation: true } } } }),
    prisma.salesCampaign.findMany({ where: campaignAccessWhere(u) as Prisma.SalesCampaignWhereInput, orderBy: { createdAt: 'desc' }, select: { id: true, name: true, status: true }, take: 300 }),
  ]);
  res.json({
    data: {
      me: { id: u.id, departmentId: u.departmentId },
      permissions: { manage: can(u, 'targets.manage'), manageScope: scope(u, 'targets.manage'), approve: can(u, 'targets.approve'), configure: can(u, 'targets.configure'), export: can(u, 'targets.manage') || can(u, 'reports.export') },
      settings, categories, sources: SOURCES.map((s) => ({ key: s.key, label: s.label, description: s.description, unit: s.unit, aggregation: s.aggregation })),
      teams: teams.map((t) => ({ id: t.id, name: t.name, description: t.description, leaderId: t.leaderId, departmentId: t.departmentId, active: t.active, memberIds: t.members.map((m) => m.userId) })),
      departments, users: users.map((x) => ({ id: x.id, name: x.name, departmentId: x.employee?.departmentId ?? null, designation: x.employee?.designation ?? null })), campaigns,
      statusLabels: TARGET_STATUS_LABEL, priorities: TARGET_PRIORITIES, lifecycle: TARGET_LIFECYCLE,
    },
  });
}));

// ------------------------------------------------------------------ dashboard
targetsRouter.get('/targets/dashboard', route(async (req, res) => {
  const u = currentUser(req);
  const f = filterSchema.parse(req.query);
  const date = f.date ?? todayLocal();
  const { list, window, rows } = await loadEvaluated(u, f, date);
  await notifyCompleted(list, new Map(rows.map((r) => [r.id, r.createdById])));
  res.json({ data: { period: { ...window, view: f.view, date, today: todayLocal() }, summary: summarise(list), targets: list } });
}));

// ------------------------------------------------------------------ my targets
targetsRouter.get('/targets/me', route(async (req, res) => {
  const u = currentUser(req);
  const date = isoDate.optional().parse(req.query.date) ?? todayLocal();
  const month = periodWindow('monthly', date), week = periodWindow('weekly', date);
  // A week can straddle two months, so look across both windows.
  const span = activeIn(week.start < month.start ? week.start : month.start, week.end > month.end ? week.end : month.end);
  const own: Prisma.TargetWhereInput = { status: 'Active', AND: [span], OR: [{ assigneeType: 'user', userId: u.id }, { assigneeType: 'team', team: { members: { some: { userId: u.id } } } }, ...(u.departmentId ? [{ assigneeType: 'department', departmentId: u.departmentId }] : []), { assigneeType: 'company' }] };
  const ctx = await evalContext(month.start, month.end);
  const rows = await prisma.target.findMany({ where: own, include: targetInclude, take: 1000 });
  const out: Record<string, Evaluated[]> = {};
  for (const p of ['daily', 'weekly', 'monthly', 'custom'] as const) {
    const w = periodWindow(p === 'custom' ? 'monthly' : p, date);
    out[p] = await evaluateAll(ctx, rows.filter((r) => r.periodType === p), date, w);
  }
  const all = Object.values(out).flat();
  await notifyCompleted(all, new Map(rows.map((r) => [r.id, r.createdById])));
  const severity: Record<string, number> = { behind: 0, at_risk: 1, not_started: 2, on_track: 3, completed: 4 };
  const pr: Record<string, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };
  const priorities = all.filter((e) => e.status !== 'completed' && !e.ended && e.direction === 'higher' && (e.requiredPerDay ?? 0) > 0)
    .sort((a, b) => severity[a.status]! - severity[b.status]! || pr[a.priority]! - pr[b.priority]! || a.end.localeCompare(b.end)).slice(0, 8)
    .map((e) => ({ id: e.id, name: e.name, kpi: e.kpi, status: e.status, priority: e.priority, todayTarget: e.periodType === 'daily' ? e.remaining : e.requiredPerDay, unit: e.unit, end: e.end, periodType: e.periodType }));
  const closed = (await prisma.pipelineStage.findMany({ where: { OR: [{ isWon: true }, { isLost: true }] }, select: { id: true } })).map((s) => s.id);
  const endToday = new Date(`${addDays(todayLocal(), 1)}T00:00:00+05:30`), startToday = new Date(`${todayLocal()}T00:00:00+05:30`);
  const followUps = await prisma.lead.findMany({ where: { ownerId: u.id, archived: false, nextFollowUpAt: { lt: endToday }, stageId: { notIn: closed } }, select: { id: true, name: true, referenceNo: true, nextFollowUpAt: true, priority: true }, orderBy: { nextFollowUpAt: 'asc' }, take: 50 });
  const entries = await prisma.targetEntry.findMany({ where: { userId: u.id }, orderBy: { createdAt: 'desc' }, take: 20, include: { target: { select: { name: true } } } });
  res.json({
    data: {
      date, ...out, priorities,
      followUps: { overdue: followUps.filter((l) => l.nextFollowUpAt! < startToday).length, today: followUps.filter((l) => l.nextFollowUpAt! >= startToday).length, list: followUps.slice(0, 12) },
      summary: summarise(all), entries: entries.map((e) => ({ id: e.id, target: e.target.name, entryDate: ymd(e.entryDate), value: Number(e.value), status: e.status, reviewNote: e.reviewNote, note: e.note })),
    },
  });
}));

// ------------------------------------------------------------------ performance (managers)
targetsRouter.get('/targets/performance', route(async (req, res) => {
  const u = currentUser(req);
  if (!can(u, 'targets.manage')) throw forbidden('Only managers can compare employees.');
  const f = filterSchema.parse(req.query);
  const date = f.date ?? todayLocal();
  const scopeIds = await managedUserIds(u);
  const { list, ctx } = await loadEvaluated(u, { ...f, userId: undefined }, date);
  const users = new Map<number, Evaluated[]>();
  for (const e of list) if (e.assigneeType === 'user' && e.userId && (!scopeIds || scopeIds.includes(e.userId)) && (!f.userId || e.userId === f.userId)) users.set(e.userId, [...(users.get(e.userId) ?? []), e]);
  const names = await prisma.user.findMany({ where: { id: { in: [...users.keys()] } }, select: { id: true, name: true, employee: { select: { designation: true, department: { select: { name: true } } } } } });
  const atRisk = ctx.settings.atRiskPct / 100;
  const rows = [...users.entries()].map(([userId, es]) => {
    const n = names.find((x) => x.id === userId);
    const paced = es.filter((e) => e.direction === 'higher' && e.expected > 0);
    const pace = paced.length ? Math.round((paced.reduce((a, e) => a + Math.min(1.5, e.achieved / e.expected), 0) / paced.length) * 100) : null;
    const behind = es.filter((e) => e.status === 'behind').length;
    return {
      userId, name: n?.name ?? `User #${userId}`, designation: n?.employee?.designation ?? null, department: n?.employee?.department?.name ?? null,
      targets: es.length, completed: es.filter((e) => e.status === 'completed').length, onTrack: es.filter((e) => e.status === 'on_track').length, atRisk: es.filter((e) => e.status === 'at_risk').length, behind,
      notStarted: es.filter((e) => e.status === 'not_started').length, avgPct: avg(es.map(pctCap)), pacePct: pace,
      needsSupport: behind >= 2 || (pace !== null && pace < atRisk * 100),
    };
  }).sort((a, b) => (b.avgPct ?? 0) - (a.avgPct ?? 0));
  res.json({ data: { period: { ...viewWindow(f.view, date), view: f.view, date }, rows } });
}));

// ------------------------------------------------------------------ history
targetsRouter.get('/targets/history', route(async (req, res) => {
  const u = currentUser(req);
  const q = z.object({ userId: optId, months: z.coerce.number().int().min(2).max(12).default(6) }).parse(req.query);
  const userId = q.userId ?? u.id;
  if (userId !== u.id) {
    const ids = await managedUserIds(u);
    if (!can(u, 'targets.manage') || (ids && !ids.includes(userId))) throw forbidden('You can only see the history of people you manage.');
  }
  const today = todayLocal();
  const first = periodWindow('monthly', addDays(`${today.slice(0, 7)}-01`, -31 * (q.months - 1))).start;
  const ctx = await evalContext(first, today);
  const rows = await prisma.target.findMany({ where: { assigneeType: 'user', userId, periodType: { in: ['monthly', 'weekly'] }, status: { in: ['Active', 'Paused', 'Archived'] } }, include: targetInclude });
  const out = [];
  for (let i = q.months - 1; i >= 0; i--) {
    const d = new Date(`${today.slice(0, 7)}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - i);
    const m = periodWindow('monthly', d.toISOString().slice(0, 10));
    const monthly = await evaluateAll(ctx, rows.filter((r) => r.periodType === 'monthly'), m.start, m);
    // Weekly targets: every week instance that starts in the month.
    const weekly: Evaluated[] = [];
    for (let w = periodWindow('weekly', m.start).start; w <= m.end; w = addDays(w, 7)) if (w >= m.start && w <= today) weekly.push(...(await evaluateAll(ctx, rows.filter((r) => r.periodType === 'weekly'), w, { start: w, end: addDays(w, 6) })));
    const all = [...monthly, ...weekly];
    out.push({ month: m.start.slice(0, 7), targets: all.length, completed: all.filter((e) => e.status === 'completed').length, avgPct: avg(all.map(pctCap)), monthlyAvgPct: avg(monthly.map(pctCap)), weeklyAvgPct: avg(weekly.map(pctCap)) });
  }
  res.json({ data: { userId, months: out } });
}));

// ------------------------------------------------------------------ funnel
const FUNNEL = ['New leads', 'Qualified leads', 'Contacted leads', 'Interested leads', 'Meetings', 'Proposals', 'Closed deals'] as const;
const STAGE_RANK: Record<string, number> = { contacted: 2, awaiting_response: 2, follow_up: 2, interested: 3, requirements: 3, meeting: 4, free_trial: 5, proposal: 5, negotiation: 5, agreement_pending: 5, payment_pending: 5, won: 6 };
const STATUS_RANK: Record<string, number> = { 'Contact requested': 2, 'Information sent': 2, 'Call booked': 2, Qualified: 3, 'Awaiting agreement / payment': 5, 'Ready to start': 5, 'Trial enrolled': 5, Won: 6 };

async function scopedUsers(u: AuthUser, q: { userId?: number; teamId?: number; departmentId?: number }): Promise<number[] | null> {
  const allowed = can(u, 'targets.manage') ? await managedUserIds(u) : [u.id];
  let wanted: number[] | null = null;
  if (q.userId) wanted = [q.userId];
  else if (q.teamId) wanted = (await prisma.targetTeamMember.findMany({ where: { teamId: q.teamId }, select: { userId: true } })).map((m) => m.userId);
  else if (q.departmentId) wanted = await departmentUserIds(q.departmentId);
  if (!allowed) return wanted;
  return wanted ? wanted.filter((x) => allowed.includes(x)) : allowed;
}

targetsRouter.get('/targets/funnel', route(async (req, res) => {
  const u = currentUser(req);
  const t = todayLocal();
  const q = z.object({ from: isoDate.default(`${t.slice(0, 7)}-01`), to: isoDate.default(t), userId: optId, teamId: optId, departmentId: optId, campaignId: optId }).parse(req.query);
  if (q.from > q.to) throw badRequest('“From” must be before “To”.');
  const users = await scopedUsers(u, q);
  const where: Prisma.LeadWhereInput = { archived: false, createdAt: { gte: new Date(`${q.from}T00:00:00+05:30`), lt: new Date(`${addDays(q.to, 1)}T00:00:00+05:30`) } };
  if (users) where.ownerId = { in: users };
  if (q.campaignId) where.campaignId = q.campaignId;
  const leads = await prisma.lead.findMany({ where, select: { id: true, ownerId: true, approvedAt: true, introSentAt: true, lastCallAt: true, campaignStatus: true, stage: { select: { key: true } } }, take: 20000 });
  const ids = leads.map((l) => l.id);
  const sets = { contacted: new Set<number>(), interested: new Set<number>(), meeting: new Set<number>(), proposal: new Set<number>(), closed: new Set<number>() };
  const rankFromLog = new Map<number, number>();
  for (let i = 0; i < ids.length; i += 2000) {
    const chunk = ids.slice(i, i + 2000);
    const [calls, emails, msgs, meetings, proposals, quotes, trials, deals, logs, stages] = await Promise.all([
      prisma.salesCall.findMany({ where: { leadId: { in: chunk } }, select: { leadId: true, outcome: true } }),
      prisma.leadEmailActivity.findMany({ where: { leadId: { in: chunk } }, select: { leadId: true } }),
      prisma.activity.findMany({ where: { entityType: 'lead', kind: 'whatsapp', entityId: { in: chunk } }, select: { entityId: true } }),
      prisma.meeting.findMany({ where: { leadId: { in: chunk }, NOT: { title: { startsWith: 'Call:' } } }, select: { leadId: true } }),
      prisma.proposal.findMany({ where: { leadId: { in: chunk }, status: { not: 'Draft' } }, select: { leadId: true } }),
      prisma.quotation.findMany({ where: { leadId: { in: chunk }, status: { not: 'Draft' } }, select: { leadId: true } }),
      prisma.trialEnrollment.findMany({ where: { leadId: { in: chunk } }, select: { leadId: true } }),
      prisma.salesDeal.findMany({ where: { leadId: { in: chunk }, status: 'Won' }, select: { leadId: true } }),
      prisma.auditLog.findMany({ where: { entityType: 'leads', entityId: { in: chunk.map(String) }, action: { in: ['leads.stage', 'campaigns.lead_status'] } }, select: { entityId: true, action: true, details: true } }),
      prisma.pipelineStage.findMany({ select: { id: true, key: true } }),
    ]);
    calls.forEach((c) => { sets.contacted.add(c.leadId!); if (c.outcome === 'Interested') sets.interested.add(c.leadId!); });
    emails.forEach((e) => sets.contacted.add(e.leadId!)); msgs.forEach((m) => sets.contacted.add(m.entityId));
    meetings.forEach((m) => sets.meeting.add(m.leadId!));
    [...proposals, ...quotes, ...trials].forEach((p) => sets.proposal.add(p.leadId!));
    deals.forEach((d) => sets.closed.add(d.leadId!));
    const keyOf = new Map(stages.map((s) => [s.id, s.key]));
    for (const l of logs) {
      const d = (l.details ?? {}) as Record<string, unknown>;
      const r = l.action === 'leads.stage' ? STAGE_RANK[keyOf.get(Number(d.to)) ?? ''] : STATUS_RANK[String(d.to)];
      if (r) rankFromLog.set(Number(l.entityId), Math.max(rankFromLog.get(Number(l.entityId)) ?? 0, r));
    }
  }
  const counts = FUNNEL.map(() => 0);
  for (const l of leads) {
    const logged = Math.max(rankFromLog.get(l.id) ?? 0, STAGE_RANK[l.stage.key] ?? 0, STATUS_RANK[l.campaignStatus ?? ''] ?? 0);
    const flags = [
      true,
      !!(l.approvedAt || l.ownerId),
      sets.contacted.has(l.id) || !!l.introSentAt || !!l.lastCallAt || logged >= 2,
      sets.interested.has(l.id) || logged >= 3,
      sets.meeting.has(l.id) || logged >= 4,
      sets.proposal.has(l.id) || logged >= 5,
      sets.closed.has(l.id) || logged >= 6,
    ];
    const reached = furthestStage(flags);
    for (let i = 0; i <= reached; i++) counts[i]!++;
  }
  const rates = funnelRates(counts);
  res.json({
    data: {
      cohort: { from: q.from, to: q.to, leads: leads.length },
      stages: FUNNEL.map((label, i) => ({ label, count: counts[i], rateFromPrevious: rates[i], rateFromStart: counts[0] ? Math.round(((counts[i] ?? 0) / counts[0]) * 1000) / 10 : null })),
      definitions: {
        cohort: 'Leads created between the selected dates (owner and campaign filters applied). Each lead is counted at the furthest stage it has reached so far, and in every earlier stage.',
        'Qualified leads': 'Approved from lead research, or assigned to a sales owner.',
        'Contacted leads': 'Any logged call, email or WhatsApp message, or a move to a contacted stage.',
        'Interested leads': 'An “Interested” call outcome or a move to Interested / Qualified.',
        Meetings: 'A customer meeting booked (booked phone calls excluded) or the Meeting stage.',
        Proposals: 'A proposal or quotation sent, a trial, or a proposal / negotiation / agreement stage.',
        'Closed deals': 'A won deal (paid conversion).',
      },
    },
  });
}));

// ------------------------------------------------------------------ period comparison
targetsRouter.get('/targets/compare', route(async (req, res) => {
  const u = currentUser(req);
  const q = z.object({ aFrom: isoDate, aTo: isoDate, bFrom: isoDate, bTo: isoDate, userId: optId, teamId: optId, departmentId: optId, campaignId: optId, categoryId: optId }).parse(req.query);
  if (q.aFrom > q.aTo || q.bFrom > q.bTo) throw badRequest('Each period must start before it ends.');
  const users = await scopedUsers(u, q);
  const lo = q.aFrom < q.bFrom ? q.aFrom : q.bFrom, hi = q.aTo > q.bTo ? q.aTo : q.bTo;
  const ctx = await evalContext(lo, hi);
  const kpis = await prisma.targetKpi.findMany({ where: { active: true, ...(q.categoryId ? { categoryId: q.categoryId } : {}) }, include: { category: true }, orderBy: [{ category: { position: 'asc' } }, { position: 'asc' }] });
  const rows = [];
  for (const k of kpis) {
    const families = k.source === 'manual' ? (await prisma.target.findMany({ where: { kpiId: k.id }, select: { id: true, familyId: true } })).map((t) => t.familyId ?? t.id) : null;
    if (families && !families.length) continue;
    const [a, b] = await Promise.all([measure(ctx, k, families, users, q.campaignId ?? null, q.aFrom, q.aTo), measure(ctx, k, families, users, q.campaignId ?? null, q.bFrom, q.bTo)]);
    rows.push({ kpiId: k.id, kpi: k.name, category: k.category.name, unit: k.unit, direction: k.direction, a: a.achieved, b: b.achieved, change: a.achieved ? Math.round(((b.achieved - a.achieved) / a.achieved) * 1000) / 10 : null });
  }
  res.json({ data: { a: { from: q.aFrom, to: q.aTo }, b: { from: q.bFrom, to: q.bTo }, rows } });
}));

// ------------------------------------------------------------------ export
targetsRouter.get('/targets/export', route(async (req, res) => {
  const u = currentUser(req);
  if (!can(u, 'targets.manage') && !can(u, 'reports.export')) throw forbidden('Exporting needs report export permission.');
  const type = z.enum(['targets', 'performance']).default('targets').parse(req.query.type);
  const format = z.enum(['xlsx', 'pdf', 'csv']).default('xlsx').parse(req.query.format);
  const f = filterSchema.parse(req.query);
  const date = f.date ?? todayLocal();
  const w = viewWindow(f.view, date);
  const sub = `${f.view[0]!.toUpperCase()}${f.view.slice(1)} view · ${w.start} to ${w.end} · generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  if (type === 'performance') {
    if (!can(u, 'targets.manage')) throw forbidden();
    const { list } = await loadEvaluated(u, f, date);
    const scopeIds = await managedUserIds(u);
    const by = new Map<string, Evaluated[]>();
    for (const e of list) if (e.assigneeType === 'user' && e.userId && (!scopeIds || scopeIds.includes(e.userId))) by.set(e.assignee, [...(by.get(e.assignee) ?? []), e]);
    const rows = [...by.entries()].map(([name, es]) => ({ name, targets: es.length, completed: es.filter((e) => e.status === 'completed').length, onTrack: es.filter((e) => e.status === 'on_track').length, atRisk: es.filter((e) => e.status === 'at_risk').length, behind: es.filter((e) => e.status === 'behind').length, avgPct: avg(es.map(pctCap)) }));
    const cols: Column[] = [{ key: 'name', label: 'Employee' }, { key: 'targets', label: 'Targets', type: 'number' }, { key: 'completed', label: 'Completed', type: 'number' }, { key: 'onTrack', label: 'On track', type: 'number' }, { key: 'atRisk', label: 'At risk', type: 'number' }, { key: 'behind', label: 'Behind', type: 'number' }, { key: 'avgPct', label: 'Avg completion %', type: 'number' }];
    await audit(prisma, u.id, 'targets.exported', 'targets', null, { type, format, view: f.view, date }, req.ip);
    return sendExport(res, format, `employee-performance_${w.start}_${w.end}`, 'Employee target performance', sub, cols, rows);
  }
  const { list } = await loadEvaluated(u, f, date);
  const rows = list.map((e) => ({ name: e.name, category: e.category, kpi: e.kpi, assignee: e.assignee, period: `${e.start} – ${e.end}`, target: e.target, achieved: e.achieved, remaining: e.remaining, pct: e.pct, status: TARGET_STATUS_LABEL[e.status], requiredPerDay: e.requiredPerDay ?? '', priority: e.priority, deadline: e.end, unit: e.unit }));
  const cols: Column[] = [
    { key: 'name', label: 'Target' }, { key: 'category', label: 'Category' }, { key: 'assignee', label: 'Assigned to' }, { key: 'period', label: 'Period' }, { key: 'target', label: 'Target', type: 'number' },
    { key: 'achieved', label: 'Achieved', type: 'number' }, { key: 'remaining', label: 'Remaining', type: 'number' }, { key: 'pct', label: '%', type: 'number' }, { key: 'status', label: 'Status' }, { key: 'requiredPerDay', label: 'Needed / day', type: 'number' }, { key: 'priority', label: 'Priority' },
  ];
  await audit(prisma, u.id, 'targets.exported', 'targets', null, { type, format, view: f.view, date }, req.ip);
  await sendExport(res, format, `targets_${f.view}_${w.start}_${w.end}`, 'Sales & marketing targets', sub, cols, rows);
}));

// ------------------------------------------------------------------ planning
const createSchema = z.object({
  name: z.string().trim().max(190).optional(), description: z.string().max(4000).nullish(), kpiId: z.number().int().positive(),
  assigneeType: z.enum(['user', 'team', 'department', 'company']), userIds: z.array(z.number().int().positive()).max(50).default([]), teamId: z.number().int().positive().nullish(), departmentId: z.number().int().positive().nullish(),
  campaignId: z.number().int().positive().nullish(), targetValue: z.number().min(0).max(1e12), unit: z.string().trim().max(30).nullish(),
  periodType: z.enum(VIEWS), recurring: z.boolean().default(false), startDate: isoDate, endDate: isoDate.nullish(), priority: z.enum(TARGET_PRIORITIES).default('Medium'),
  distribute: z.object({ weekly: z.boolean().default(false), daily: z.boolean().default(false) }).default({}),
});

function normaliseWindow(b: { periodType: string; recurring: boolean; startDate: string; endDate?: string | null }): { startDate: string; endDate: string | null } {
  if (b.recurring && b.periodType !== 'custom') {
    if (b.endDate && b.endDate < b.startDate) throw badRequest('The recurrence end date must be after the start date.');
    return { startDate: b.startDate, endDate: b.endDate ?? null };
  }
  if (b.periodType === 'custom') {
    if (!b.endDate) throw badRequest('Choose the deadline for a custom date range.');
    if (b.endDate < b.startDate) throw badRequest('The deadline must be on or after the start date.');
    return { startDate: b.startDate, endDate: b.endDate };
  }
  // One-time daily / weekly / monthly targets cover the whole period containing the start date (deadline may shorten it).
  const w = periodWindow(b.periodType as 'daily' | 'weekly' | 'monthly', b.startDate);
  const end = b.endDate && b.endDate >= b.startDate && b.endDate <= w.end ? b.endDate : w.end;
  return { startDate: b.startDate, endDate: end };
}

/** Creates weekly and/or daily child targets for a one-time parent, weighted by working days. */
async function createBreakdown(tx: Tx, parent: { id: number; familyId: number | null; name: string; kpiId: number; assigneeType: string; userId: number | null; teamId: number | null; departmentId: number | null; campaignId: number | null; unit: string | null; priority: string; createdById: number | null; startDate: string; endDate: string; value: number; periodType: string }, levels: { weekly: boolean; daily: boolean }, currency: boolean) {
  const cal = await workCalendar(parent.startDate, parent.endDate);
  const decimals = currency ? 2 : 0;
  const plan = planDistribution(parent.value, parent.startDate, parent.endDate, cal, decimals);
  if (!plan.workingDays) throw badRequest('There are no working days in this period to distribute the target over.');
  const base = { kpiId: parent.kpiId, assigneeType: parent.assigneeType, userId: parent.userId, teamId: parent.teamId, departmentId: parent.departmentId, campaignId: parent.campaignId, unit: parent.unit, priority: parent.priority, createdById: parent.createdById, familyId: parent.familyId ?? parent.id, recurring: false };
  const weekly = levels.weekly && parent.periodType !== 'weekly';
  const weekIds = new Map<string, number>();
  if (weekly) for (const w of plan.weekly) {
    const c = await tx.target.create({ data: { ...base, name: `${parent.name} — week of ${w.start}`, periodType: 'weekly', startDate: dateOnly(w.start), endDate: dateOnly(w.end), targetValue: String(w.value), parentId: parent.id } });
    weekIds.set(w.start, c.id);
  }
  if (levels.daily) for (const d of plan.daily) {
    const week = weekly ? plan.weekly.find((w) => d.start >= w.start && d.start <= w.end) : undefined;
    await tx.target.create({ data: { ...base, name: `${parent.name} — ${d.start}`, periodType: 'daily', startDate: dateOnly(d.start), endDate: dateOnly(d.start), targetValue: String(d.value), parentId: week ? weekIds.get(week.start)! : parent.id } });
  }
  return plan;
}

/** Re-spreads a parent's value over its non-overridden children (overrides stay fixed), recursively. */
async function rebalance(tx: Tx, parentId: number): Promise<void> {
  const parent = await tx.target.findUnique({ where: { id: parentId }, include: { children: true, kpi: { select: { unit: true } } } });
  if (!parent || !parent.children.length) return;
  const fixed = parent.children.filter((c) => c.isOverride);
  const free = parent.children.filter((c) => !c.isOverride).sort((a, b) => +a.startDate - +b.startDate);
  if (free.length) {
    const cal = await workCalendar(ymd(parent.startDate)!, ymd(parent.endDate ?? parent.startDate)!);
    const left = Math.max(0, Number(parent.targetValue) - fixed.reduce((a, c) => a + Number(c.targetValue), 0));
    const weights = free.map((c) => Math.max(0, workingDays(ymd(c.startDate)!, ymd(c.endDate ?? c.startDate)!, cal).length));
    const values = distribute(left, weights.some((x) => x > 0) ? weights : free.map(() => 1), (parent.unit ?? parent.kpi.unit) === 'count' ? 0 : 2);
    for (const [i, c] of free.entries()) if (Number(c.targetValue) !== values[i]) await tx.target.update({ where: { id: c.id }, data: { targetValue: String(values[i]) } });
  }
  for (const c of parent.children) await rebalance(tx, c.id);
}

targetsRouter.post('/targets/plan-preview', route(async (req, res) => {
  const u = currentUser(req);
  if (!can(u, 'targets.manage')) throw forbidden();
  const b = z.object({ targetValue: z.number().min(0), periodType: z.enum(VIEWS), startDate: isoDate, endDate: isoDate.nullish(), currency: z.boolean().default(false) }).parse(req.body);
  const w = normaliseWindow({ ...b, recurring: false });
  const cal = await workCalendar(w.startDate, w.endDate!);
  res.json({ data: { ...w, ...planDistribution(b.targetValue, w.startDate, w.endDate!, cal, b.currency ? 2 : 0) } });
}));

targetsRouter.post('/targets', route(async (req, res) => {
  const u = currentUser(req);
  const b = createSchema.parse(req.body);
  const kpi = await prisma.targetKpi.findUnique({ where: { id: b.kpiId } });
  if (!kpi || !kpi.active) throw badRequest('Choose an active KPI.');
  if (b.targetValue <= 0 && kpi.direction !== 'lower') throw badRequest('The target must be greater than zero.');
  const assignees = b.assigneeType === 'user' ? [...new Set(b.userIds)].map((userId) => ({ userId, teamId: null, departmentId: null })) : [{ userId: null, teamId: b.assigneeType === 'team' ? b.teamId ?? null : null, departmentId: b.assigneeType === 'department' ? b.departmentId ?? null : null }];
  if (b.assigneeType === 'user' && !assignees.length) throw badRequest('Choose at least one employee.');
  if (b.assigneeType === 'team' && !b.teamId) throw badRequest('Choose the team.');
  if (b.assigneeType === 'department' && !b.departmentId) throw badRequest('Choose the department.');
  for (const a of assignees) await assertCanAssign(u, { assigneeType: b.assigneeType, ...a });
  if (b.assigneeType === 'user') {
    const ok = await prisma.user.count({ where: { id: { in: b.userIds }, active: true, kind: 'STAFF' } });
    if (ok !== assignees.length) throw badRequest('Every assignee must be an active staff member.');
  }
  const w = normaliseWindow(b);
  const breakdown = !b.recurring && (b.distribute.weekly || b.distribute.daily);
  if (breakdown && b.periodType === 'daily') throw badRequest('A daily target cannot be split further.');
  if (breakdown && kpi.direction === 'lower') throw badRequest('Ceiling targets (lower is better) are not split into weekly or daily targets.');
  const name = b.name?.trim() || kpi.name;
  const created = await prisma.$transaction(async (tx) => {
    const ids: number[] = [];
    for (const a of assignees) {
      const t = await tx.target.create({ data: { name, description: b.description ?? null, kpiId: kpi.id, assigneeType: b.assigneeType, ...a, campaignId: b.campaignId ?? null, targetValue: String(b.targetValue), unit: b.unit || null, periodType: b.periodType, recurring: b.recurring && b.periodType !== 'custom', startDate: dateOnly(w.startDate), endDate: w.endDate ? dateOnly(w.endDate) : null, priority: b.priority, calcMethod: kpi.source === 'manual' ? 'manual' : 'auto', createdById: u.id } });
      await tx.target.update({ where: { id: t.id }, data: { familyId: t.id } });
      if (breakdown) await createBreakdown(tx, { ...t, familyId: t.id, startDate: w.startDate, endDate: w.endDate!, value: b.targetValue }, b.distribute, kpi.unit !== 'count');
      await audit(tx, u.id, 'targets.created', 'target', t.id, { name, kpi: kpi.key, assigneeType: b.assigneeType, ...a, value: b.targetValue, periodType: b.periodType, recurring: b.recurring, window: w, breakdown: breakdown ? b.distribute : null }, req.ip);
      ids.push(t.id);
    }
    return ids;
  }, { timeout: 60_000 });
  for (const [i, id] of created.entries()) {
    const users = (await audience({ assigneeType: b.assigneeType, ...assignees[i]! })).filter((x) => x !== u.id);
    await notify({ userIds: users, type: 'target.assigned', title: `New target: ${name}`, body: `${b.targetValue} ${kpi.unit === 'count' ? '' : kpi.unit} · ${b.recurring ? `every ${b.periodType.replace('ly', '').replace('dai', 'day')}` : `${w.startDate} – ${w.endDate}`} · priority ${b.priority}`.replace(/\s+/g, ' '), entityType: 'target', entityId: id, link: `/targets?target=${id}`, dedupeKey: `target-assigned-${id}` });
  }
  res.status(201).json({ data: { ids: created } });
}));

async function loadVisible(u: AuthUser, id: number) {
  const t = await prisma.target.findFirst({ where: { AND: [{ id }, await visibleTargetWhere(u)] }, include: targetInclude });
  if (!t) throw notFound('Target not found.');
  return t;
}

targetsRouter.get('/targets/entries', route(async (req, res) => {
  const u = currentUser(req);
  const q = z.object({ status: z.enum(['Pending', 'Approved', 'Rejected', 'all']).default('Pending'), targetId: optId }).parse(req.query);
  const where: Prisma.TargetEntryWhereInput = q.status === 'all' ? {} : { status: q.status };
  if (q.targetId) { const t = await loadVisible(u, q.targetId); where.familyId = t.familyId ?? t.id; }
  else if (can(u, 'targets.approve')) { const ids = await managedUserIds(u, 'targets.approve'); if (ids) where.userId = { in: ids }; }
  else where.userId = u.id;
  const rows = await prisma.targetEntry.findMany({ where, orderBy: { createdAt: 'desc' }, take: 300, include: { target: { select: { id: true, name: true, kpi: { select: { name: true, unit: true } } } } } });
  const names = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(rows.flatMap((r) => [r.userId, r.recordedById, r.reviewedById].filter((x): x is number => !!x)))] } }, select: { id: true, name: true } })).map((x) => [x.id, x.name]));
  res.json({ data: rows.map((r) => ({ ...r, value: Number(r.value), entryDate: ymd(r.entryDate), user: names.get(r.userId) ?? null, recordedBy: names.get(r.recordedById) ?? null, reviewedBy: r.reviewedById ? names.get(r.reviewedById) ?? null : null, canReview: r.status === 'Pending' && can(u, 'targets.approve') && (r.userId !== u.id || u.isAdmin) })) });
}));

targetsRouter.post('/targets/entries/:id/review', route(async (req, res) => {
  const u = currentUser(req);
  if (!can(u, 'targets.approve')) throw forbidden('Only approvers can verify achievements.');
  const b = z.object({ decision: z.enum(['approve', 'reject']), note: z.string().trim().max(2000).optional() }).parse(req.body);
  const e = await prisma.targetEntry.findUnique({ where: { id: intParam(req.params.id) }, include: { target: { select: { name: true } } } });
  if (!e) throw notFound();
  if (e.status !== 'Pending') throw conflict('This entry was already reviewed.');
  if (e.userId === u.id && !u.isAdmin) throw forbidden('You cannot verify your own achievement.');
  const ids = await managedUserIds(u, 'targets.approve');
  if (ids && !ids.includes(e.userId)) throw forbidden('This person is outside your approval scope.');
  if (b.decision === 'reject' && (b.note ?? '').length < 3) throw badRequest('Give a reason for rejecting.');
  // Conditional update: two approvers clicking at once cannot both review it.
  const r = await prisma.targetEntry.updateMany({ where: { id: e.id, status: 'Pending' }, data: { status: b.decision === 'approve' ? 'Approved' : 'Rejected', reviewedById: u.id, reviewedAt: new Date(), reviewNote: b.note ?? null } });
  if (!r.count) throw conflict('This entry was already reviewed.');
  await audit(prisma, u.id, `targets.entry_${b.decision}d`, 'target_entry', e.id, { targetId: e.targetId, value: String(e.value), note: b.note }, req.ip);
  await notify({ userIds: [e.userId, e.recordedById].filter((x) => x !== u.id), type: 'target.entry_reviewed', title: `Achievement ${b.decision === 'approve' ? 'verified' : 'rejected'}: ${e.target.name}`, body: `${String(e.value)} on ${ymd(e.entryDate)}${b.note ? ` — ${b.note}` : ''}`, entityType: 'target', entityId: e.targetId, link: `/targets?target=${e.targetId}` });
  res.json({ ok: true });
}));

targetsRouter.delete('/targets/entries/:id', route(async (req, res) => {
  const u = currentUser(req);
  const e = await prisma.targetEntry.findUnique({ where: { id: intParam(req.params.id) } });
  if (!e) throw notFound();
  const own = e.recordedById === u.id && e.status === 'Pending';
  const ids = can(u, 'targets.approve') ? await managedUserIds(u, 'targets.approve') : [];
  if (!own && !(can(u, 'targets.approve') && (!ids || ids.includes(e.userId)))) throw forbidden('You can only withdraw your own pending entries.');
  await prisma.targetEntry.delete({ where: { id: e.id } });
  await audit(prisma, u.id, 'targets.entry_deleted', 'target_entry', e.id, { snapshot: { ...e, value: String(e.value) } }, req.ip);
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ configuration
const assertConfigure = (u: AuthUser) => { if (!can(u, 'targets.configure')) throw forbidden('Only administrators can configure targets.'); };
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'kpi';

targetsRouter.put('/targets/settings', route(async (req, res) => {
  const u = currentUser(req);
  assertConfigure(u);
  const b = z.object({ workdays: z.array(z.number().int().min(1).max(7)).min(1).max(7), dayStartHour: z.number().min(0).max(23), dayEndHour: z.number().min(1).max(24), onTrackPct: z.number().min(50).max(100), atRiskPct: z.number().min(10).max(100) }).parse(req.body);
  if (b.dayEndHour <= b.dayStartHour) throw badRequest('The working day must end after it starts.');
  if (b.atRiskPct >= b.onTrackPct) throw badRequest('The “at risk” threshold must be below the “on track” threshold.');
  await saveTargetSettings(b);
  await audit(prisma, u.id, 'targets.settings', 'settings', 'targets', b, req.ip);
  res.json({ ok: true });
}));

const categorySchema = z.object({ name: z.string().trim().min(2).max(120), description: z.string().max(2000).nullish(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullish(), position: z.number().int().min(0).max(999).optional(), active: z.boolean().optional() });
targetsRouter.post('/targets/categories', route(async (req, res) => {
  const u = currentUser(req); assertConfigure(u);
  const b = categorySchema.parse(req.body);
  const c = await prisma.targetCategory.create({ data: { ...b, position: b.position ?? (await prisma.targetCategory.count()) + 1 } });
  await audit(prisma, u.id, 'targets.category_created', 'target_category', c.id, b, req.ip);
  res.status(201).json({ data: c });
}));
targetsRouter.put('/targets/categories/:id', route(async (req, res) => {
  const u = currentUser(req); assertConfigure(u);
  const b = categorySchema.partial().parse(req.body);
  const c = await prisma.targetCategory.update({ where: { id: intParam(req.params.id) }, data: b });
  await audit(prisma, u.id, 'targets.category_updated', 'target_category', c.id, b, req.ip);
  res.json({ data: c });
}));
targetsRouter.delete('/targets/categories/:id', route(async (req, res) => {
  const u = currentUser(req); assertConfigure(u);
  const id = intParam(req.params.id);
  const used = await prisma.targetKpi.count({ where: { categoryId: id } });
  if (used) { await prisma.targetCategory.update({ where: { id }, data: { active: false } }); await audit(prisma, u.id, 'targets.category_deactivated', 'target_category', id, null, req.ip); return res.json({ ok: true, deactivated: true }); }
  await prisma.targetCategory.delete({ where: { id } });
  await audit(prisma, u.id, 'targets.category_deleted', 'target_category', id, null, req.ip);
  res.json({ ok: true });
}));

const kpiSchema = z.object({
  categoryId: z.number().int().positive(), name: z.string().trim().min(2).max(160), description: z.string().max(2000).nullish(), unit: z.string().trim().min(1).max(30).default('count'),
  source: z.string().max(60).default('manual'), aggregation: z.enum(['sum', 'latest']).default('sum'), direction: z.enum(['higher', 'lower']).default('higher'), position: z.number().int().min(0).max(999).optional(), active: z.boolean().optional(),
});
function kpiData(b: Partial<z.infer<typeof kpiSchema>>) {
  if (b.source && b.source !== 'manual' && !SOURCE_BY_KEY.has(b.source)) throw badRequest('Unknown data source.');
  const src = b.source && b.source !== 'manual' ? SOURCE_BY_KEY.get(b.source)! : null;
  return { ...b, ...(src ? { aggregation: src.aggregation } : {}) };
}
targetsRouter.post('/targets/kpis', route(async (req, res) => {
  const u = currentUser(req); assertConfigure(u);
  const b = kpiSchema.parse(req.body);
  let key = slug(b.name);
  if (await prisma.targetKpi.findUnique({ where: { key } })) key = `${key}_${Date.now().toString(36)}`;
  const k = await prisma.targetKpi.create({ data: { ...kpiData(b), key, position: b.position ?? (await prisma.targetKpi.count({ where: { categoryId: b.categoryId } })) + 1 } as Prisma.TargetKpiUncheckedCreateInput });
  await audit(prisma, u.id, 'targets.kpi_created', 'target_kpi', k.id, b, req.ip);
  res.status(201).json({ data: k });
}));
targetsRouter.put('/targets/kpis/:id', route(async (req, res) => {
  const u = currentUser(req); assertConfigure(u);
  const id = intParam(req.params.id);
  const b = kpiSchema.partial().parse(req.body);
  const before = await prisma.targetKpi.findUnique({ where: { id } });
  if (!before) throw notFound();
  if (b.source && b.source !== before.source && (await prisma.target.count({ where: { kpiId: id } }))) throw conflict('This KPI already has targets; create a new KPI instead of changing its data source.');
  const k = await prisma.targetKpi.update({ where: { id }, data: kpiData(b) as Prisma.TargetKpiUncheckedUpdateInput });
  await audit(prisma, u.id, 'targets.kpi_updated', 'target_kpi', id, b, req.ip);
  res.json({ data: k });
}));
targetsRouter.delete('/targets/kpis/:id', route(async (req, res) => {
  const u = currentUser(req); assertConfigure(u);
  const id = intParam(req.params.id);
  if (await prisma.target.count({ where: { kpiId: id } })) { await prisma.targetKpi.update({ where: { id }, data: { active: false } }); await audit(prisma, u.id, 'targets.kpi_deactivated', 'target_kpi', id, null, req.ip); return res.json({ ok: true, deactivated: true }); }
  await prisma.targetKpi.delete({ where: { id } });
  await audit(prisma, u.id, 'targets.kpi_deleted', 'target_kpi', id, null, req.ip);
  res.json({ ok: true });
}));

const teamSchema = z.object({ name: z.string().trim().min(2).max(120), description: z.string().max(2000).nullish(), leaderId: z.number().int().positive().nullish(), departmentId: z.number().int().positive().nullish(), active: z.boolean().optional(), memberIds: z.array(z.number().int().positive()).max(200).default([]) });
const assertTeams = (u: AuthUser) => { if (!can(u, 'targets.configure') && scope(u, 'targets.manage') !== 'all') throw forbidden('Only administrators can manage teams.'); };
targetsRouter.post('/targets/teams', route(async (req, res) => {
  const u = currentUser(req); assertTeams(u);
  const { memberIds, ...b } = teamSchema.parse(req.body);
  const t = await prisma.targetTeam.create({ data: { ...b, members: { create: [...new Set(memberIds)].map((userId) => ({ userId })) } } });
  await audit(prisma, u.id, 'targets.team_created', 'target_team', t.id, { ...b, memberIds }, req.ip);
  res.status(201).json({ data: t });
}));
targetsRouter.put('/targets/teams/:id', route(async (req, res) => {
  const u = currentUser(req); assertTeams(u);
  const id = intParam(req.params.id);
  const { memberIds, ...b } = teamSchema.partial().parse(req.body);
  await prisma.$transaction(async (tx) => {
    await tx.targetTeam.update({ where: { id }, data: b });
    if (memberIds) { await tx.targetTeamMember.deleteMany({ where: { teamId: id } }); await tx.targetTeamMember.createMany({ data: [...new Set(memberIds)].map((userId) => ({ teamId: id, userId })) }); }
    await audit(tx, u.id, 'targets.team_updated', 'target_team', id, { ...b, memberIds }, req.ip);
  });
  res.json({ ok: true });
}));
targetsRouter.delete('/targets/teams/:id', route(async (req, res) => {
  const u = currentUser(req); assertTeams(u);
  const id = intParam(req.params.id);
  if (await prisma.target.count({ where: { teamId: id, status: 'Active' } })) throw conflict('This team has active targets. Archive them or deactivate the team instead.');
  await prisma.targetTeam.delete({ where: { id } });
  await audit(prisma, u.id, 'targets.team_deleted', 'target_team', id, null, req.ip);
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ single target (keep after the static /targets/* routes)
targetsRouter.get('/targets/:id', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadVisible(u, intParam(req.params.id));
  const date = isoDate.optional().parse(req.query.date) ?? todayLocal();
  const ref = instanceWindow(t, date) ? date : (ymd(t.endDate) && ymd(t.endDate)! < date ? ymd(t.endDate)! : ymd(t.startDate)!);
  const w = instanceWindow(t, ref)!;
  const ctx = await evalContext(addDays(w.start, -200), w.end);
  const [current] = await evaluateAll(ctx, [t], ref);
  // Recurring targets: the last six period instances.
  const instances: Evaluated[] = [];
  if (t.recurring) {
    let d = ref;
    for (let i = 0; i < 6; i++) {
      const iw = instanceWindow(t, d);
      if (!iw) break;
      instances.push(await evaluate(ctx, t, iw));
      d = addDays(iw.start, -1);
    }
  }
  const children = await prisma.target.findMany({ where: { parentId: t.id }, include: targetInclude, orderBy: { startDate: 'asc' } });
  const childEval = await Promise.all(children.map((c) => evaluate(ctx, c, instanceWindow(c, ymd(c.startDate)!)!)));
  const parent = t.parentId ? await prisma.target.findUnique({ where: { id: t.parentId }, select: { id: true, name: true, periodType: true } }) : null;
  const users = await ctx.resolver.users(t);
  const manage = await assertCanManageTarget(u, t).then(() => true, () => false);
  const familyId = t.familyId ?? t.id;
  const canRecord = t.kpi.source === 'manual' && t.status === 'Active' && (t.assigneeType === 'company' ? manage : !!users?.includes(u.id) || manage);
  res.json({
    data: {
      target: current, instances, children: childEval, parent, familyId, createdById: t.createdById,
      childrenTotal: children.length ? children.reduce((a, c) => a + Number(c.targetValue), 0) : null,
      members: users ? (await prisma.user.findMany({ where: { id: { in: users } }, select: { id: true, name: true } })) : null,
      permissions: { manage, record: canRecord, approve: can(u, 'targets.approve') },
      kpi: { id: t.kpi.id, name: t.kpi.name, source: t.kpi.source, sourceDescription: t.kpi.source === 'manual' ? 'Recorded manually and verified by a manager.' : SOURCE_BY_KEY.get(t.kpi.source)?.description ?? '', aggregation: t.kpi.aggregation, direction: t.kpi.direction, unit: t.kpi.unit },
    },
  });
}));

const updateSchema = z.object({
  name: z.string().trim().min(2).max(190).optional(), description: z.string().max(4000).nullish(), targetValue: z.number().min(0).max(1e12).optional(), priority: z.enum(TARGET_PRIORITIES).optional(),
  status: z.enum(TARGET_LIFECYCLE).optional(), campaignId: z.number().int().positive().nullish(), unit: z.string().trim().max(30).nullish(), endDate: isoDate.nullish(), clearOverride: z.boolean().optional(),
});
targetsRouter.put('/targets/:id', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadVisible(u, intParam(req.params.id));
  await assertCanManageTarget(u, t);
  const b = updateSchema.parse(req.body);
  const data: Prisma.TargetUncheckedUpdateInput = {};
  if (b.name !== undefined) data.name = b.name;
  if (b.description !== undefined) data.description = b.description;
  if (b.priority) data.priority = b.priority;
  if (b.status) data.status = b.status;
  if (b.unit !== undefined) data.unit = b.unit || null;
  if (b.campaignId !== undefined) data.campaignId = b.campaignId;
  if (b.endDate !== undefined) {
    if (t.parentId) throw badRequest('Change the dates on the parent target.');
    if (b.endDate && b.endDate < ymd(t.startDate)!) throw badRequest('The deadline must be on or after the start date.');
    if (!b.endDate && !t.recurring) throw badRequest('A one-time target needs a deadline.');
    if (b.endDate && !t.recurring && (await prisma.target.count({ where: { parentId: t.id } }))) throw badRequest('Remove the weekly/daily breakdown before changing the deadline.');
    data.endDate = b.endDate ? dateOnly(b.endDate) : null;
  }
  const valueChanged = b.targetValue !== undefined && b.targetValue !== Number(t.targetValue);
  if (valueChanged) { data.targetValue = String(b.targetValue); if (t.parentId) data.isOverride = true; }
  if (b.clearOverride && t.parentId) data.isOverride = false;
  await prisma.$transaction(async (tx) => {
    await tx.target.update({ where: { id: t.id }, data });
    // Keep the family consistent: lifecycle and shared fields flow down; values re-spread around overrides.
    const shared: Prisma.TargetUncheckedUpdateManyInput = {};
    if (b.status) shared.status = b.status;
    if (b.priority) shared.priority = b.priority;
    if (b.campaignId !== undefined) shared.campaignId = b.campaignId;
    if (Object.keys(shared).length) await tx.target.updateMany({ where: { familyId: t.familyId ?? t.id, id: { not: t.id }, ...(t.parentId ? { parentId: t.id } : {}) }, data: shared });
    if (valueChanged || b.clearOverride) await rebalance(tx, t.parentId ?? t.id);
    await audit(tx, u.id, 'targets.updated', 'target', t.id, { before: { value: String(t.targetValue), status: t.status, priority: t.priority, endDate: ymd(t.endDate) }, changes: b }, req.ip);
  }, { timeout: 60_000 });
  res.json({ ok: true });
}));

targetsRouter.post('/targets/:id/distribute', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadVisible(u, intParam(req.params.id));
  await assertCanManageTarget(u, t);
  const b = z.object({ weekly: z.boolean().default(false), daily: z.boolean().default(false) }).parse(req.body);
  if (t.recurring) throw badRequest('Recurring targets already repeat every period; set a daily or weekly recurring target instead.');
  if (t.parentId) throw badRequest('Split the top-level target.');
  if (t.periodType === 'daily') throw badRequest('A daily target cannot be split further.');
  if (t.kpi.direction === 'lower') throw badRequest('Ceiling targets are not split.');
  if (!b.weekly && !b.daily) throw badRequest('Choose weekly and/or daily targets.');
  const plan = await prisma.$transaction(async (tx) => {
    // Rebuild the breakdown. Manual achievements belong to the family, so none are lost.
    await tx.target.deleteMany({ where: { familyId: t.familyId ?? t.id, id: { not: t.id }, periodType: 'daily' } });
    await tx.target.deleteMany({ where: { familyId: t.familyId ?? t.id, id: { not: t.id } } });
    const p = await createBreakdown(tx, { ...t, startDate: ymd(t.startDate)!, endDate: ymd(t.endDate ?? t.startDate)!, value: Number(t.targetValue) }, b, (t.unit ?? t.kpi.unit) !== 'count');
    await audit(tx, u.id, 'targets.distributed', 'target', t.id, { ...b, workingDays: p.workingDays }, req.ip);
    return p;
  }, { timeout: 60_000 });
  res.json({ data: plan });
}));

targetsRouter.delete('/targets/:id', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadVisible(u, intParam(req.params.id));
  await assertCanManageTarget(u, t);
  const familyId = t.familyId ?? t.id;
  const hasEntries = !t.parentId && (await prisma.targetEntry.count({ where: { familyId, status: 'Approved' } }));
  if (hasEntries) {
    // Verified achievements are history: archive instead of deleting.
    await prisma.target.updateMany({ where: { familyId }, data: { status: 'Archived' } });
    await audit(prisma, u.id, 'targets.archived', 'target', t.id, { reason: 'has verified achievements' }, req.ip);
    return res.json({ ok: true, archived: true });
  }
  await prisma.$transaction(async (tx) => {
    if (!t.parentId) { await tx.targetEntry.deleteMany({ where: { familyId } }); await tx.target.deleteMany({ where: { familyId, periodType: 'daily', id: { not: t.id } } }); await tx.target.deleteMany({ where: { familyId, id: { not: t.id } } }); }
    await tx.target.delete({ where: { id: t.id } });
    if (t.parentId) await rebalance(tx, t.parentId);
    await audit(tx, u.id, 'targets.deleted', 'target', t.id, { snapshot: { ...t, targetValue: String(t.targetValue), kpi: t.kpi.key } }, req.ip);
  });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ manual achievements
targetsRouter.post('/targets/:id/entries', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadVisible(u, intParam(req.params.id));
  const b = z.object({ value: z.number().min(0).max(1e12), entryDate: isoDate, reference: z.string().trim().max(120).optional(), note: z.string().trim().max(2000).optional(), evidenceUrl: z.union([z.literal(''), z.string().trim().url().max(500).refine((v) => /^https:\/\//i.test(v), 'Use an https:// link.')]).optional(), userId: optId }).parse(req.body);
  if (t.kpi.source !== 'manual') throw badRequest('This KPI is measured automatically from CRM records; record the activity in the CRM instead.');
  if (t.status !== 'Active') throw badRequest('This target is not active.');
  if (b.entryDate > todayLocal()) throw badRequest('Achievements cannot be recorded for a future date.');
  const familyId = t.familyId ?? t.id;
  const root = familyId === t.id ? t : await prisma.target.findUniqueOrThrow({ where: { id: familyId } });
  if (b.entryDate < ymd(root.startDate)! || (root.endDate && b.entryDate > ymd(root.endDate)!)) throw badRequest(`The date must be within the target period (${ymd(root.startDate)} – ${ymd(root.endDate) ?? 'open'}).`);
  const userId = b.userId ?? u.id;
  const users = await audience(t);
  const manage = await assertCanManageTarget(u, t).then(() => true, () => false);
  if (userId !== u.id && !manage) throw forbidden('Only a manager can record an achievement for someone else.');
  if (t.assigneeType !== 'company' && !users.includes(userId)) throw forbidden('That person is not assigned to this target.');
  if (t.assigneeType === 'company' && !manage) throw forbidden('Company targets are recorded by managers.');
  const approverIds = can(u, 'targets.approve') ? await managedUserIds(u, 'targets.approve') : [];
  const autoApprove = userId !== u.id && can(u, 'targets.approve') && (!approverIds || approverIds.includes(userId));
  const dupMsg = 'An achievement with this reference was already recorded for this target — it would be counted twice.';
  if (b.reference && (await prisma.targetEntry.findUnique({ where: { familyId_reference: { familyId, reference: b.reference } }, select: { id: true } }))) throw conflict(dupMsg);
  try {
    const e = await prisma.targetEntry.create({ data: { targetId: familyId, familyId, userId, entryDate: dateOnly(b.entryDate), value: String(b.value), reference: b.reference || null, note: b.note || null, evidenceUrl: b.evidenceUrl || null, status: autoApprove ? 'Approved' : 'Pending', recordedById: u.id, ...(autoApprove ? { reviewedById: u.id, reviewedAt: new Date(), reviewNote: 'Recorded and verified by manager' } : {}) } });
    await audit(prisma, u.id, 'targets.entry_recorded', 'target_entry', e.id, { targetId: t.id, familyId, userId, value: b.value, entryDate: b.entryDate, autoApprove }, req.ip);
    if (!autoApprove) {
      const owner = await prisma.user.findUnique({ where: { id: userId }, select: { managerId: true, name: true } });
      const approvers = (await usersWithPermission('targets.approve')).filter((x) => x !== userId);
      const to = owner?.managerId && approvers.includes(owner.managerId) ? [owner.managerId] : approvers;
      await notify({ userIds: to, type: 'target.approval_pending', title: `Achievement to verify: ${t.name}`, body: `${owner?.name ?? 'An employee'} recorded ${b.value} on ${b.entryDate}${b.note ? ` — ${b.note.slice(0, 200)}` : ''}.`, entityType: 'target', entityId: t.id, link: '/targets?tab=approvals', dedupeKey: `target-entry-${e.id}` });
    }
    res.status(201).json({ data: { id: e.id, status: e.status } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw conflict(dupMsg);
    throw err;
  }
}));

// ------------------------------------------------------------------ daily sweep (called by the job worker)
export async function targetSweep(): Promise<{ evaluated: number; behind: number; due: number; approvals: number; followUpDigests: number }> {
  await ensureDefaults();
  const today = todayLocal();
  const ctx = await evalContext(addDays(today, -40), addDays(today, 40));
  // Only targets running today: ended targets need no alerts, and this keeps the sweep fast as history grows.
  const rows: TargetRow[] = await prisma.target.findMany({ where: { status: 'Active', ...activeIn(today, today) }, include: targetInclude, take: 5000 });
  const list = await evaluateAll(ctx, rows, today, { start: today, end: today });
  const creators = new Map(rows.map((r) => [r.id, r.createdById]));
  await notifyCompleted(list, creators);
  const working = ctx.calendar.workdays.includes(((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 1);
  const week = periodWindow('weekly', today).start;
  let behind = 0, due = 0;
  for (const e of list) {
    if (e.periodType === 'daily' || e.status === 'completed') continue;
    const people = [...(await audience(e)), creators.get(e.id)];
    if (working && e.status === 'behind' && !e.ended) {
      behind++;
      await notifyOnce({ userIds: people, type: 'target.behind', title: `Behind schedule: ${e.name}`, body: `${e.achieved} of ${e.target} (${e.pct}%) — expected about ${Math.round(e.expected)} by now. Needed: ${e.requiredPerDay ?? '—'} per working day until ${e.end}.`, entityType: 'target', entityId: e.id, link: `/targets?target=${e.id}`, dedupeKey: `target-behind-${e.id}-${week}` });
    }
    const daysLeft = (Date.parse(e.end) - Date.parse(today)) / 86_400_000;
    if (daysLeft >= 0 && daysLeft <= 2 && e.direction === 'higher') {
      due++;
      await notifyOnce({ userIds: people, type: 'target.deadline', title: `Target deadline ${daysLeft === 0 ? 'today' : `in ${daysLeft} day${daysLeft === 1 ? '' : 's'}`}: ${e.name}`, body: `${e.achieved} of ${e.target} achieved; ${e.remaining} remaining.`, entityType: 'target', entityId: e.id, link: `/targets?target=${e.id}`, dedupeKey: `target-due-${e.id}-${e.end}` });
    }
  }
  // Achievements waiting more than a day for verification.
  const stale = await prisma.targetEntry.findMany({ where: { status: 'Pending', createdAt: { lt: new Date(Date.now() - 86_400_000) } }, select: { userId: true } });
  let approvals = 0;
  if (stale.length) {
    const approvers = await usersWithPermission('targets.approve');
    const owners = await prisma.user.findMany({ where: { id: { in: [...new Set(stale.map((s) => s.userId))] } }, select: { id: true, managerId: true } });
    const count = new Map<number, number>();
    for (const s of stale) {
      const m = owners.find((o) => o.id === s.userId)?.managerId;
      for (const a of m && approvers.includes(m) ? [m] : approvers) if (a !== s.userId) count.set(a, (count.get(a) ?? 0) + 1);
    }
    for (const [a, n] of count) { approvals++; await notifyOnce({ userIds: [a], type: 'target.approval_pending', title: `${n} target achievement${n === 1 ? '' : 's'} waiting for verification`, body: 'Recorded more than a day ago. Verify or reject them in Targets → Approvals.', link: '/targets?tab=approvals', dedupeKey: `target-approvals-${a}-${today}` }); }
  }
  // Managers: one digest of their team's overdue follow-ups (employees already get one per lead).
  const closed = (await prisma.pipelineStage.findMany({ where: { OR: [{ isWon: true }, { isLost: true }] }, select: { id: true } })).map((s) => s.id);
  const overdue = await prisma.lead.groupBy({ by: ['ownerId'], where: { archived: false, ownerId: { not: null }, nextFollowUpAt: { lt: new Date(`${today}T00:00:00+05:30`) }, stageId: { notIn: closed } }, _count: { _all: true } });
  let followUpDigests = 0;
  if (overdue.length) {
    const managers = await prisma.user.findMany({ where: { active: true, kind: 'STAFF', role: { permissions: { some: { permission: { in: ['targets.manage', 'sales.targets.manage', '*'] } } } } }, select: { id: true, sessionVersion: true } });
    for (const m of managers) {
      const p = await loadPrincipal(m.id, m.sessionVersion);
      if (!p) continue;
      const ids = await managedUserIds(p);
      const n = overdue.filter((o) => o.ownerId !== m.id && (!ids || ids.includes(o.ownerId!))).reduce((a, o) => a + o._count._all, 0);
      if (!n) continue;
      followUpDigests++;
      await notifyOnce({ userIds: [m.id], type: 'lead.followup_overdue', title: `Your team has ${n} overdue follow-up${n === 1 ? '' : 's'}`, body: 'See who needs support in Targets → Team performance.', link: '/targets?tab=team', dedupeKey: `target-fu-digest-${m.id}-${today}` });
    }
  }
  return { evaluated: list.length, behind, due, approvals, followUpDigests };
}
