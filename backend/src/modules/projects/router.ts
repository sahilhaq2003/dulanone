import { Router } from 'express';
import { z } from 'zod';
import { assertTransition, wouldCreateCycle, blockedBy, projectFinance, riskScore, REFERENCE_PREFIXES } from '@dulan/domain';
import { prisma, route, intParam, notFound, forbidden, badRequest, dateOnly, dec, toDec, ymd } from '../../lib/core.js';
import { audit, activity, notify, nextNumber } from '../../lib/services.js';
import { AuthUser, currentUser, can, assertCan, staffOnly } from '../../middleware/auth.js';
import { resourceDef, scopeWhere } from '../resources/router.js';
import { createProject, recalcProject } from './service.js';
import { getWorkflow } from '../../lib/workflows.js';
import { createApproval, registerApprovalEffects } from '../approvals/service.js';

export const projectsRouter = Router();
projectsRouter.use(['/projects', '/tasks', '/milestones', '/change-requests'], staffOnly);

const projectDef = resourceDef('projects');
const taskDef = resourceDef('tasks');

async function loadProject(u: AuthUser, id: number, perm = 'projects.view') {
  const p = await prisma.project.findFirst({ where: { AND: [{ id }, scopeWhere(projectDef, u, perm)] } });
  if (!p) throw notFound('Project not found.');
  return p;
}
async function loadTask(u: AuthUser, id: number, perm = 'projects.view') {
  const t = await prisma.task.findFirst({ where: { AND: [{ id }, scopeWhere(taskDef, u, perm)] }, include: { assignees: true } });
  if (!t) throw notFound('Task not found.');
  return t;
}

const createSchema = z.object({
  name: z.string().trim().min(2).max(190),
  projectType: z.enum(['website', 'software', 'business_system', 'social_media', 'digital_marketing', 'automation', 'internal', 'custom']),
  clientId: z.number().int().positive().nullish(), managerId: z.number().int().positive().nullish(), departmentId: z.number().int().positive().nullish(),
  packageId: z.number().int().positive().nullish(), templateId: z.number().int().positive().nullish(), proposalId: z.number().int().positive().nullish(),
  description: z.string().max(20000).nullish(), objectives: z.string().max(20000).nullish(), scope: z.string().max(20000).nullish(), acceptanceCriteria: z.string().max(20000).nullish(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  contractValue: z.string().regex(/^\d+(\.\d{1,2})?$/).nullish().transform((v) => v ?? undefined), budget: z.string().regex(/^\d+(\.\d{1,2})?$/).nullish().transform((v) => v ?? undefined), estimatedHours: z.union([z.string(), z.number()]).nullish().transform((v) => (v == null || v === '' ? undefined : String(v))),
  priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).nullish().transform((v) => v ?? undefined), memberIds: z.array(z.number().int().positive()).max(100).optional(),
});

projectsRouter.post('/projects', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'projects.create');
  const body = createSchema.parse(req.body);
  if ((body.contractValue || body.budget) && !can(u, 'projects.finance.view')) throw forbidden('You cannot set project financial values.');
  const p = await prisma.$transaction(async (tx) => {
    const project = await createProject(tx, body, u.id);
    await audit(tx, u.id, 'projects.created', 'projects', project.id, body, req.ip);
    return project;
  }, { timeout: 30000 });
  res.status(201).json({ data: p });
}));

projectsRouter.get('/projects/:id/overview', route(async (req, res) => {
  const u = currentUser(req);
  const p = await loadProject(u, intParam(req.params.id));
  const [members, milestones, taskStats, risks, changes, checklist, client] = await Promise.all([
    prisma.projectMember.findMany({ where: { projectId: p.id }, include: { user: { select: { id: true, name: true, email: true } } } }),
    prisma.milestone.findMany({ where: { projectId: p.id }, orderBy: [{ position: 'asc' }, { dueDate: 'asc' }] }),
    prisma.task.groupBy({ by: ['status'], where: { projectId: p.id, archived: false, parentId: null }, _count: true }),
    prisma.projectRisk.findMany({ where: { projectId: p.id, status: { in: ['Open', 'Mitigating'] } } }),
    prisma.changeRequest.findMany({ where: { projectId: p.id }, orderBy: { createdAt: 'desc' } }),
    prisma.projectChecklistItem.findMany({ where: { projectId: p.id } }),
    p.clientId ? prisma.client.findUnique({ where: { id: p.clientId }, select: { id: true, name: true, referenceNo: true } }) : null,
  ]);
  const overdue = await prisma.task.count({ where: { projectId: p.id, archived: false, status: { not: 'Done' }, dueDate: { lt: dateOnly(new Date().toISOString().slice(0, 10)) } } });
  const safe = can(u, 'projects.finance.view') ? p : { ...p, contractValue: undefined, budget: undefined };
  res.json({ data: { project: safe, client, members, milestones, taskStats, overdue, risks: risks.map((r) => ({ ...r, ...riskScore(r.severity, r.probability) })), changeRequests: changes, checklist } });
}));

/** Gantt / timeline data: tasks with dates and dependencies. */
projectsRouter.get('/projects/:id/timeline', route(async (req, res) => {
  const u = currentUser(req);
  const p = await loadProject(u, intParam(req.params.id));
  const tasks = await prisma.task.findMany({
    where: { projectId: p.id, archived: false }, orderBy: [{ startDate: 'asc' }, { position: 'asc' }],
    select: { id: true, title: true, status: true, startDate: true, dueDate: true, completionPct: true, parentId: true, milestoneId: true, estimatedHours: true, actualMinutes: true, assignees: { select: { userId: true, user: { select: { name: true } } } }, dependencies: { select: { dependsOnId: true } } },
  });
  const milestones = await prisma.milestone.findMany({ where: { projectId: p.id }, select: { id: true, name: true, dueDate: true, status: true } });
  res.json({ data: { project: { id: p.id, name: p.name, startDate: ymd(p.startDate), dueDate: ymd(p.dueDate) }, tasks, milestones } });
}));

/** Project finance; labour cost is a management estimate from approved time × rates (not a ledger posting). */
projectsRouter.get('/projects/:id/finance', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'projects.finance.view');
  const p = await loadProject(u, intParam(req.params.id), 'projects.finance.view');
  const [invoices, receipts, expenses, entries, ads] = await Promise.all([
    prisma.invoice.findMany({ where: { projectId: p.id, status: { notIn: ['VOID', 'DRAFT', 'PRO_FORMA'] } }, select: { total: true } }),
    prisma.receipt.findMany({ where: { invoice: { projectId: p.id }, voidJournalId: null }, select: { amount: true } }),
    prisma.expense.findMany({ where: { projectId: p.id, status: 'APPROVED' }, select: { amount: true, isLabour: true, kind: true } }),
    prisma.timeEntry.findMany({ where: { projectId: p.id, status: 'STOPPED' }, select: { costAmount: true, durationMinutes: true, billable: true } }),
    prisma.adMetric.findMany({ where: { adCampaign: { campaign: { projectId: p.id } } }, select: { spend: true } }),
  ]);
  const f = projectFinance({
    contractValue: dec(p.contractValue), budget: dec(p.budget), estimatedExpenses: 0,
    expenses: expenses.map((e) => ({ amount: dec(e.amount), isLabour: e.isLabour, kind: e.kind })),
    labourCost: entries.reduce((a, e) => a + dec(e.costAmount), 0), advertisingSpend: ads.reduce((a, m) => a + dec(m.spend), 0),
    invoiced: invoices.reduce((a, i) => a + dec(i.total), 0), received: receipts.reduce((a, r) => a + dec(r.amount), 0),
  });
  const out = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, toDec(v)]));
  const hours = entries.reduce((a, e) => a + e.durationMinutes, 0) / 60;
  res.json({ data: { ...out, hours: Math.round(hours * 100) / 100, estimatedHours: Number(p.estimatedHours), entriesWithoutRate: entries.filter((e) => e.costAmount == null).length } });
}));

// ------------------------------------------------------------------ tasks
const taskSchema = z.object({
  title: z.string().trim().min(1).max(255), projectId: z.number().int().positive().nullish(), parentId: z.number().int().positive().nullish(), milestoneId: z.number().int().positive().nullish(),
  contentItemId: z.number().int().positive().nullish(), description: z.string().max(20000).nullish(), priority: z.enum(['LOW', 'NORMAL', 'HIGH', 'URGENT']).nullish(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(), estimatedHours: z.coerce.number().min(0).max(10000).nullish(),
  weight: z.number().int().min(1).max(100).nullish(), requiresApproval: z.boolean().nullish(), recurrenceRule: z.enum(['daily', 'weekly', 'monthly']).nullish(),
  assigneeIds: z.array(z.number().int().positive()).max(20).default([]), reviewerIds: z.array(z.number().int().positive()).max(10).default([]), tags: z.array(z.string().max(40)).max(20).nullish(),
  boardColumn: z.string().max(120).nullish(), checklist: z.array(z.object({ text: z.string().max(255), done: z.boolean() })).max(100).optional(),
});

projectsRouter.post('/tasks', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'projects.tasks.edit');
  const body = taskSchema.parse(req.body);
  if (body.projectId) await loadProject(u, body.projectId, 'projects.tasks.edit');
  const task = await prisma.$transaction(async (tx) => {
    const referenceNo = await nextNumber(tx, 'task', REFERENCE_PREFIXES.task);
    const t = await tx.task.create({
      data: {
        referenceNo, title: body.title, projectId: body.projectId ?? null, parentId: body.parentId ?? null, milestoneId: body.milestoneId ?? null, contentItemId: body.contentItemId ?? null,
        description: body.description, priority: body.priority ?? 'NORMAL', startDate: body.startDate ? dateOnly(body.startDate) : null, dueDate: body.dueDate ? dateOnly(body.dueDate) : null,
        estimatedHours: String(body.estimatedHours ?? 0), weight: body.weight ?? 1, requiresApproval: !!body.requiresApproval, recurrenceRule: body.recurrenceRule ?? null,
        tags: body.tags ?? [], boardColumn: body.boardColumn ?? null, checklist: body.checklist ?? [], createdById: u.id,
      },
    });
    for (const id of new Set(body.assigneeIds)) await tx.taskAssignee.create({ data: { taskId: t.id, userId: id, role: 'assignee' } });
    for (const id of new Set(body.reviewerIds)) await tx.taskAssignee.create({ data: { taskId: t.id, userId: id, role: 'reviewer' } });
    if (t.projectId) await recalcProject(tx, t.projectId);
    await notify({ userIds: body.assigneeIds.filter((x) => x !== u.id), type: 'task.assigned', title: `New task: ${t.title}`, body: t.dueDate ? `Due ${ymd(t.dueDate)}` : 'No due date', entityType: 'task', entityId: t.id, link: `/tasks/${t.id}` }, tx);
    await audit(tx, u.id, 'tasks.created', 'tasks', t.id, body, req.ip);
    return t;
  });
  res.status(201).json({ data: task });
}));

projectsRouter.get('/tasks/:id/detail', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadTask(u, intParam(req.params.id));
  const [full, comments, activityRows, timeAgg] = await Promise.all([
    prisma.task.findUnique({ where: { id: t.id }, include: { assignees: { include: { user: { select: { id: true, name: true } } } }, subtasks: { where: { archived: false }, select: { id: true, title: true, status: true } }, dependencies: { include: { dependsOn: { select: { id: true, title: true, status: true } } } }, project: { select: { id: true, name: true } }, milestone: { select: { id: true, name: true } } } }),
    prisma.comment.findMany({ where: { entityType: 'task', entityId: t.id, deletedAt: null }, include: { user: { select: { id: true, name: true } } }, orderBy: { createdAt: 'asc' } }),
    prisma.activity.findMany({ where: { entityType: 'task', entityId: t.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
    prisma.timeEntry.aggregate({ where: { taskId: t.id, status: 'STOPPED' }, _sum: { durationMinutes: true } }),
  ]);
  res.json({ data: { ...full, comments, activity: activityRows, trackedMinutes: timeAgg._sum.durationMinutes ?? 0 } });
}));

/** Kanban move / status change, validated against the task workflow and dependencies. */
projectsRouter.post('/tasks/:id/move', route(async (req, res) => {
  const u = currentUser(req);
  const body = z.object({ status: z.string().optional(), boardColumn: z.string().max(120).nullish(), position: z.number().int().min(0).optional(), comment: z.string().max(2000).optional() }).parse(req.body);
  const t = await loadTask(u, intParam(req.params.id), 'projects.tasks.edit');
  const data: Record<string, unknown> = {};
  if (body.status && body.status !== t.status) {
    assertTransition(await getWorkflow('task'), t.status, body.status, { can: (p) => can(u, p), comment: body.comment });
    if (['In progress', 'Done'].includes(body.status)) {
      const deps = await prisma.taskDependency.findMany({ where: { taskId: t.id }, include: { dependsOn: { select: { status: true, title: true } } } });
      if (blockedBy(deps.map((d) => d.dependsOn.status))) throw badRequest(`Blocked by: ${deps.filter((d) => d.dependsOn.status !== 'Done').map((d) => d.dependsOn.title).join(', ')}`);
    }
    if (body.status === 'Done' && t.requiresApproval && !t.assignees.some((a) => a.role === 'reviewer' && a.userId === u.id) && !can(u, 'projects.tasks.complete'))
      throw forbidden('This task needs reviewer approval before it can be completed.');
    data.status = body.status;
    data.completedAt = body.status === 'Done' ? new Date() : null;
    if (body.status === 'Done') data.completionPct = 100;
  }
  if (body.boardColumn !== undefined) data.boardColumn = body.boardColumn;
  if (body.position !== undefined) data.position = body.position;
  const updated = await prisma.$transaction(async (tx) => {
    const r = await tx.task.update({ where: { id: t.id }, data });
    if (data.status) {
      await activity(tx, 'task', t.id, u.id, `Status changed from ${t.status} to ${data.status}${body.comment ? `: ${body.comment}` : ''}`, 'status');
      if (t.projectId) await recalcProject(tx, t.projectId);
      if (data.status === 'In review') {
        const reviewers = t.assignees.filter((a) => a.role === 'reviewer').map((a) => a.userId);
        await notify({ userIds: reviewers, type: 'task.review', title: `Review requested: ${t.title}`, body: `${u.name} submitted the task for review.`, entityType: 'task', entityId: t.id, link: `/tasks/${t.id}` }, tx);
      }
    }
    await audit(tx, u.id, 'tasks.moved', 'tasks', t.id, data, req.ip);
    return r;
  });
  res.json({ data: updated });
}));

projectsRouter.put('/tasks/:id/assignees', route(async (req, res) => {
  const u = currentUser(req);
  const body = z.object({ assigneeIds: z.array(z.number().int().positive()).max(20), reviewerIds: z.array(z.number().int().positive()).max(10).default([]) }).parse(req.body);
  const t = await loadTask(u, intParam(req.params.id), 'projects.tasks.edit');
  await prisma.$transaction(async (tx) => {
    await tx.taskAssignee.deleteMany({ where: { taskId: t.id } });
    for (const id of new Set(body.assigneeIds)) await tx.taskAssignee.create({ data: { taskId: t.id, userId: id, role: 'assignee' } });
    for (const id of new Set(body.reviewerIds)) await tx.taskAssignee.create({ data: { taskId: t.id, userId: id, role: 'reviewer' } });
    const added = body.assigneeIds.filter((id) => !t.assignees.some((a) => a.userId === id));
    await notify({ userIds: added, type: 'task.assigned', title: `Task assigned: ${t.title}`, body: `Assigned by ${u.name}`, entityType: 'task', entityId: t.id, link: `/tasks/${t.id}` }, tx);
    await activity(tx, 'task', t.id, u.id, 'Assignees updated', 'assign', body);
    await audit(tx, u.id, 'tasks.reassigned', 'tasks', t.id, body, req.ip);
  });
  res.json({ ok: true });
}));

projectsRouter.post('/tasks/:id/dependencies', route(async (req, res) => {
  const u = currentUser(req);
  const { dependsOnId } = z.object({ dependsOnId: z.number().int().positive() }).parse(req.body);
  const t = await loadTask(u, intParam(req.params.id), 'projects.tasks.edit');
  const other = await loadTask(u, dependsOnId);
  if (other.projectId !== t.projectId) throw badRequest('Dependencies must be within the same project.');
  const edges = await prisma.taskDependency.findMany({ where: { task: { projectId: t.projectId } }, select: { taskId: true, dependsOnId: true } });
  if (wouldCreateCycle(edges, t.id, dependsOnId)) throw badRequest('That dependency would create a loop.');
  await prisma.taskDependency.create({ data: { taskId: t.id, dependsOnId } });
  res.status(201).json({ ok: true });
}));
projectsRouter.delete('/tasks/:id/dependencies/:dep', route(async (req, res) => {
  const u = currentUser(req);
  const t = await loadTask(u, intParam(req.params.id), 'projects.tasks.edit');
  await prisma.taskDependency.deleteMany({ where: { taskId: t.id, dependsOnId: intParam(req.params.dep) } });
  res.status(204).end();
}));

/** Comments with @mentions (user ids) on tasks. */
projectsRouter.post('/tasks/:id/comments', route(async (req, res) => {
  const u = currentUser(req);
  const body = z.object({ body: z.string().trim().min(1).max(10000), mentions: z.array(z.number().int().positive()).max(20).default([]) }).parse(req.body);
  const t = await loadTask(u, intParam(req.params.id));
  const c = await prisma.$transaction(async (tx) => {
    const c = await tx.comment.create({ data: { entityType: 'task', entityId: t.id, userId: u.id, body: body.body, mentions: body.mentions } });
    const watchers = [...t.assignees.map((a) => a.userId), ...body.mentions].filter((id) => id !== u.id);
    await notify({ userIds: watchers, type: body.mentions.length ? 'mention' : 'task.comment', title: `${u.name} commented on ${t.title}`, body: body.body.slice(0, 300), entityType: 'task', entityId: t.id, link: `/tasks/${t.id}` }, tx);
    return c;
  });
  res.status(201).json({ data: c });
}));

/** The signed-in user's tasks (personal workspace). */
projectsRouter.get('/tasks/mine', route(async (req, res) => {
  const u = currentUser(req);
  const rows = await prisma.task.findMany({
    where: { archived: false, status: { not: 'Done' }, assignees: { some: { userId: u.id } } },
    include: { project: { select: { id: true, name: true } } }, orderBy: [{ dueDate: 'asc' }, { priority: 'desc' }], take: 200,
  });
  res.json({ data: rows });
}));

/** Board/list data for many projects at once (portfolio & kanban). */
projectsRouter.get('/tasks/board', route(async (req, res) => {
  const u = currentUser(req);
  const projectId = req.query.projectId ? intParam(req.query.projectId, 'projectId') : undefined;
  const where = { AND: [scopeWhere(taskDef, u), { archived: false, parentId: null }, projectId ? { projectId } : {}, req.query.assignee === 'me' ? { assignees: { some: { userId: u.id } } } : {}] };
  const rows = await prisma.task.findMany({ where, include: { assignees: { select: { userId: true, role: true, user: { select: { name: true } } } }, project: { select: { id: true, name: true } } }, orderBy: [{ position: 'asc' }, { dueDate: 'asc' }], take: 1000 });
  res.json({ data: rows });
}));

// ------------------------------------------------------------------ milestones & change requests
projectsRouter.post('/milestones/:id/complete', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'projects.edit');
  const m = await prisma.milestone.findUnique({ where: { id: intParam(req.params.id) }, include: { project: true } });
  if (!m) throw notFound();
  await loadProject(u, m.projectId, 'projects.edit');
  const result = await prisma.$transaction(async (tx) => {
    if (m.requiresApproval) {
      const clientUsers = m.project.clientId ? (await tx.user.findMany({ where: { clientId: m.project.clientId, active: true }, select: { id: true } })).map((x) => x.id) : [];
      await tx.milestone.update({ where: { id: m.id }, data: { status: 'Awaiting approval' } });
      return createApproval(tx, { type: 'milestone', entityType: 'milestone', entityId: m.id, title: `${m.project.name}: ${m.name}`, requestedById: u.id, clientUserIds: clientUsers });
    }
    await tx.milestone.update({ where: { id: m.id }, data: { status: 'Completed', completedAt: new Date() } });
    await recalcProject(tx, m.projectId);
    return null;
  });
  res.json({ data: { approval: result } });
}));

registerApprovalEffects('milestone', {
  onApproved: async (tx, r, actor) => {
    const m = await tx.milestone.update({ where: { id: r.entityId }, data: { status: 'Completed', completedAt: new Date(), approvedById: actor.id } });
    await recalcProject(tx, m.projectId);
    if (m.paymentAmount && dec(m.paymentAmount) > 0) {
      const finance = await tx.user.findMany({ where: { active: true, role: { key: { in: ['finance_officer', 'super_admin'] } } }, select: { id: true } });
      await notify({ userIds: finance.map((f) => f.id), type: 'invoice.due', title: `Milestone payment ready to invoice`, body: `${m.name}: LKR ${m.paymentAmount}`, entityType: 'milestone', entityId: m.id, link: `/projects/${m.projectId}` }, tx);
    }
  },
  onRejected: async (tx, r) => { await tx.milestone.update({ where: { id: r.entityId }, data: { status: 'In progress' } }); },
});

projectsRouter.post('/change-requests/:id/submit', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'projects.changes.manage');
  const cr = await prisma.changeRequest.findUnique({ where: { id: intParam(req.params.id) }, include: { project: true } });
  if (!cr) throw notFound();
  await loadProject(u, cr.projectId);
  const clientUsers = cr.project.clientId ? (await prisma.user.findMany({ where: { clientId: cr.project.clientId, active: true }, select: { id: true } })).map((x) => x.id) : [];
  const a = await prisma.$transaction((tx) => createApproval(tx, { type: 'change_request', entityType: 'change_request', entityId: cr.id, title: `${cr.project.name}: ${cr.title}`, summary: `Cost LKR ${cr.estimatedCost}, +${cr.estimatedHours}h, deadline +${cr.deadlineImpactDays} day(s)`, requestedById: u.id, clientUserIds: clientUsers }));
  res.json({ data: a });
}));

registerApprovalEffects('change_request', {
  onStageApproved: async (tx, r) => { await tx.changeRequest.update({ where: { id: r.entityId }, data: { internalStatus: 'APPROVED' } }); },
  onApproved: async (tx, r, actor) => {
    const cr = await tx.changeRequest.update({ where: { id: r.entityId }, data: { internalStatus: 'APPROVED', clientStatus: 'APPROVED' } });
    const p = await tx.project.findUniqueOrThrow({ where: { id: cr.projectId } });
    // Approved scope changes update the plan and commercial values through this single workflow.
    await tx.project.update({
      where: { id: p.id },
      data: {
        contractValue: toDec(dec(p.contractValue) + dec(cr.estimatedCost)), estimatedHours: String(Number(p.estimatedHours) + Number(cr.estimatedHours)),
        dueDate: p.dueDate && cr.deadlineImpactDays ? new Date(p.dueDate.getTime() + cr.deadlineImpactDays * 86400_000) : p.dueDate,
        scope: [p.scope, `Change approved (${new Date().toISOString().slice(0, 10)}): ${cr.additionalScope ?? cr.title}`].filter(Boolean).join('\n\n'),
      },
    });
    await activity(tx, 'project', p.id, actor.id, `Change request approved: ${cr.title}`, 'change');
  },
  onRejected: async (tx, r) => { await tx.changeRequest.update({ where: { id: r.entityId }, data: { internalStatus: 'REJECTED' } }); },
});

projectsRouter.post('/projects/:id/close', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'projects.edit');
  const p = await loadProject(u, intParam(req.params.id), 'projects.edit');
  const open = await prisma.projectChecklistItem.count({ where: { projectId: p.id, kind: 'handover', done: false } });
  const { force, review } = z.object({ force: z.boolean().default(false), review: z.string().max(10000).optional() }).parse(req.body ?? {});
  if (open && !force) throw badRequest(`${open} handover checklist item(s) are still open.`);
  await prisma.$transaction(async (tx) => {
    await tx.project.update({ where: { id: p.id }, data: { status: 'Closed', closedAt: new Date() } });
    if (review) await tx.comment.create({ data: { entityType: 'project', entityId: p.id, userId: u.id, body: `Post-project review:\n${review}` } });
    await audit(tx, u.id, 'projects.closed', 'projects', p.id, { forced: force && open > 0 }, req.ip);
  });
  res.json({ ok: true });
}));
