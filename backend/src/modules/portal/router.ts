/**
 * Restricted client portal. Client users (kind = CLIENT) see only their own
 * client's projects, content awaiting their review, invoices and approvals.
 * Internal comments, costs, time and staff data are never returned.
 */
import { Router } from 'express';
import { z } from 'zod';
import { outstanding } from '@dulan/domain';
import { prisma, route, intParam, notFound, forbidden, dec, toDec } from '../../lib/core.js';
import { notify } from '../../lib/services.js';
import { currentUser, requirePermission, AuthUser } from '../../middleware/auth.js';
import { renderInvoicePdf } from '../finance/pdf.js';

export const portalRouter = Router();
portalRouter.use('/portal', requirePermission('portal.access'));
const clientOf = (u: AuthUser) => { if (u.kind !== 'CLIENT' || !u.clientId) throw forbidden('The client portal is for client accounts.'); return u.clientId; };

portalRouter.get('/portal/overview', route(async (req, res) => {
  const u = currentUser(req);
  const clientId = clientOf(u);
  const [client, projects, review, invoices, approvals] = await Promise.all([
    prisma.client.findUniqueOrThrow({ where: { id: clientId }, select: { id: true, name: true, referenceNo: true } }),
    prisma.project.findMany({ where: { clientId, archived: false, projectType: { not: 'internal' } }, select: { id: true, referenceNo: true, name: true, status: true, progress: true, startDate: true, dueDate: true, milestones: { select: { id: true, name: true, dueDate: true, status: true }, orderBy: { position: 'asc' } } } }),
    prisma.contentItem.findMany({ where: { clientId, statusKey: 'client_review', archived: false }, select: { id: true, title: true, publishAt: true, platforms: true, clientDeadline: true } }),
    prisma.invoice.findMany({ where: { clientId, status: { notIn: ['DRAFT', 'PRO_FORMA'] } }, select: { id: true, number: true, issueDate: true, dueDate: true, total: true, status: true, receipts: { select: { amount: true, voidJournalId: true } } }, orderBy: { issueDate: 'desc' } }),
    prisma.approvalRequest.findMany({ where: { status: 'PENDING', steps: { some: { assigneeId: u.id, isClient: true, decision: 'PENDING' } } }, select: { id: true, title: true, type: true, createdAt: true, entityType: true, entityId: true } }),
  ]);
  res.json({ data: { client, projects, contentForReview: review, approvals, invoices: invoices.map(({ receipts, ...i }) => ({ ...i, balance: toDec(outstanding(dec(i.total), receipts.map((r) => ({ amount: dec(r.amount), voided: !!r.voidJournalId })))) })) } });
}));

portalRouter.get('/portal/content/:id', route(async (req, res) => {
  const u = currentUser(req);
  const clientId = clientOf(u);
  const c = await prisma.contentItem.findFirst({ where: { id: intParam(req.params.id), clientId }, select: { id: true, title: true, headline: true, caption: true, hashtags: true, callToAction: true, platforms: true, publishAt: true, statusKey: true, version: true, versions: { orderBy: { version: 'desc' }, select: { version: true, assetFileIds: true, createdAt: true, caption: true } } } });
  if (!c) throw notFound();
  const comments = await prisma.comment.findMany({ where: { entityType: 'content_item', entityId: c.id, isInternal: false, deletedAt: null }, include: { user: { select: { name: true } } }, orderBy: { createdAt: 'asc' } });
  const approval = await prisma.approvalRequest.findFirst({ where: { entityType: 'content_item', entityId: c.id, status: 'PENDING', steps: { some: { assigneeId: u.id, isClient: true, decision: 'PENDING' } } }, select: { id: true } });
  const fileIds = (c.versions[0]?.assetFileIds as number[] | null) ?? [];
  const files = await prisma.fileObject.findMany({ where: { id: { in: fileIds }, deletedAt: null }, select: { id: true, filename: true, mime: true } });
  res.json({ data: { ...c, files, comments, approvalId: approval?.id ?? null } });
}));

portalRouter.post('/portal/content/:id/comments', route(async (req, res) => {
  const u = currentUser(req);
  const clientId = clientOf(u);
  const { body } = z.object({ body: z.string().trim().min(1).max(5000) }).parse(req.body);
  const c = await prisma.contentItem.findFirst({ where: { id: intParam(req.params.id), clientId }, include: { assignees: true, client: { select: { accountManagerId: true } } } });
  if (!c) throw notFound();
  const comment = await prisma.comment.create({ data: { entityType: 'content_item', entityId: c.id, userId: u.id, body, isInternal: false } });
  await notify({ userIds: [...c.assignees.map((a) => a.userId), c.client.accountManagerId], type: 'client.feedback', title: `Client feedback: ${c.title}`, body: body.slice(0, 300), entityType: 'content_item', entityId: c.id, link: `/social/content/${c.id}` });
  res.status(201).json({ data: comment });
}));

portalRouter.get('/portal/invoices/:id/pdf', route(async (req, res) => {
  const u = currentUser(req);
  const clientId = clientOf(u);
  const inv = await prisma.invoice.findFirst({ where: { id: intParam(req.params.id), clientId, status: { notIn: ['DRAFT', 'PRO_FORMA'] } }, include: { client: { select: { id: true, name: true } }, items: true, receipts: true } });
  if (!inv) throw notFound();
  const paid = inv.receipts.filter((r) => !r.voidJournalId).reduce((a, r) => a + dec(r.amount), 0);
  const pdf = await renderInvoicePdf({ ...inv, paid: toDec(paid), balance: toDec(dec(inv.total) - paid) });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${inv.number}.pdf"`);
  res.end(pdf);
}));
