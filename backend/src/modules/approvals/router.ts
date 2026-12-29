import { Router } from 'express';
import { z } from 'zod';
import { APPROVAL_TYPES } from '@dulan/domain';
import { prisma, route, intParam, notFound, forbidden, paged, pageQuery } from '../../lib/core.js';
import { currentUser, requirePermission } from '../../middleware/auth.js';
import { decideApproval, canDecideApproval, inboxWhere, createApproval } from './service.js';

export const approvalsRouter = Router();
approvalsRouter.use(requirePermission('approvals.view', 'portal.access'));

const include = { requestedBy: { select: { id: true, name: true } }, steps: { orderBy: [{ stage: 'asc' as const }, { id: 'asc' as const }], include: { assignee: { select: { id: true, name: true } } } } };

approvalsRouter.get('/', route(async (req, res) => {
  const u = currentUser(req);
  const q = pageQuery.parse(req.query);
  const box = String(req.query.box ?? 'inbox');
  const type = req.query.type ? String(req.query.type) : undefined;
  let where: Record<string, unknown>;
  if (box === 'inbox') where = inboxWhere(u);
  else if (box === 'mine') where = { requestedById: u.id };
  else if (box === 'all' && u.isAdmin) where = {};
  else where = { OR: [{ requestedById: u.id }, { steps: { some: { OR: [{ assigneeId: u.id }, { decidedById: u.id }] } } }] };
  if (type) where = { AND: [where, { type }] };
  const rows = await prisma.approvalRequest.findMany({ where, include, orderBy: { createdAt: 'desc' }, take: 500 });
  // Only steps of the current stage make a request actionable.
  const filtered = box === 'inbox' ? rows.filter((r) => r.steps.some((s) => s.stage === r.currentStage && s.decision === 'PENDING' && (s.assigneeId === u.id || (!s.assigneeId && (s.roleKey === u.roleKey || (u.isAdmin && u.kind !== 'CLIENT')))))) : rows;
  const page = filtered.slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
  res.json({ ...paged(page, filtered.length, q.page, q.pageSize), types: APPROVAL_TYPES });
}));

approvalsRouter.get('/:id', route(async (req, res) => {
  const u = currentUser(req);
  const r = await prisma.approvalRequest.findUnique({ where: { id: intParam(req.params.id) }, include });
  if (!r) throw notFound();
  const involved = r.requestedById === u.id || r.steps.some((s) => s.assigneeId === u.id || s.decidedById === u.id || (!s.assigneeId && s.roleKey === u.roleKey)) || (u.isAdmin && u.kind !== 'CLIENT');
  const canDecide = await canDecideApproval(prisma, u, r);
  if (!involved && !canDecide) throw forbidden();
  const [comments, files] = await Promise.all([
    prisma.comment.findMany({ where: { entityType: 'approval', entityId: r.id, deletedAt: null, ...(u.kind === 'CLIENT' ? { isInternal: false } : {}) }, include: { user: { select: { id: true, name: true } } }, orderBy: { createdAt: 'asc' } }),
    prisma.fileObject.findMany({ where: { entityType: 'approval', entityId: r.id, deletedAt: null }, select: { id: true, filename: true, mime: true, sizeBytes: true, createdAt: true } }),
  ]);
  res.json({ data: { ...r, canDecide, comments, files } });
}));

approvalsRouter.post('/:id/decision', route(async (req, res) => {
  const u = currentUser(req);
  const body = z.object({ decision: z.enum(['APPROVED', 'REJECTED', 'CHANGES_REQUESTED']), comment: z.string().max(5000).optional() }).parse(req.body);
  const r = await decideApproval(intParam(req.params.id), u, body.decision, body.comment);
  res.json({ data: r });
}));

approvalsRouter.post('/:id/comments', route(async (req, res) => {
  const u = currentUser(req);
  const { body } = z.object({ body: z.string().trim().min(1).max(5000) }).parse(req.body);
  const r = await prisma.approvalRequest.findUnique({ where: { id: intParam(req.params.id) }, include: { steps: true } });
  if (!r) throw notFound();
  if (r.requestedById !== u.id && !r.steps.some((s) => s.assigneeId === u.id || s.roleKey === u.roleKey) && !u.isAdmin) throw forbidden();
  const c = await prisma.comment.create({ data: { entityType: 'approval', entityId: r.id, userId: u.id, body, isInternal: u.kind !== 'CLIENT' ? Boolean(req.body.internal) : false } });
  res.status(201).json({ data: c });
}));

/** Generic requests that have no other home (purchase requests, marketing budgets). */
approvalsRouter.post('/requests', route(async (req, res) => {
  const u = currentUser(req);
  if (u.kind === 'CLIENT') throw forbidden();
  const body = z.object({ type: z.enum(['purchase', 'marketing_budget']), title: z.string().min(3).max(255), summary: z.string().max(5000).optional(), amount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional() }).parse(req.body);
  const managerUserId = (await prisma.user.findUnique({ where: { id: u.id }, select: { managerId: true } }))?.managerId ?? null;
  const r = await prisma.$transaction((tx) => createApproval(tx, { type: body.type, entityType: 'request', entityId: 0, title: body.title, summary: [body.summary, body.amount ? `Amount: LKR ${body.amount}` : null].filter(Boolean).join('\n'), requestedById: u.id, managerUserId, standalone: true }));
  res.status(201).json({ data: r });
}));
