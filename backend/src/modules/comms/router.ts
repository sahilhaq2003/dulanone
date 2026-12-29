/** Notifications (in-app + preferences) and internal chat (REST + Socket.IO push). */
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { NOTIFICATION_CATEGORIES, NOTIFICATION_PRIORITIES, notificationCategory } from '@dulan/domain';
import { env } from '../../config/env.js';
import { prisma, Prisma, route, intParam, notFound, forbidden, badRequest } from '../../lib/core.js';
import { audit, emitToUser, notify } from '../../lib/services.js';
import { requestKey as newKey } from '../../lib/security.js';
import { currentUser, can, assertCan, staffOnly } from '../../middleware/auth.js';
import { saveFile } from '../files/router.js';

export const commsRouter = Router();

// ------------------------------------------------------------------ notifications
/** Everything here is limited to the signed-in user's own notifications. */
const typeWhere = (types: string[]): Prisma.NotificationWhereInput[] => types.map((t) => ({ type: t.endsWith('.*') ? { startsWith: t.slice(0, -1) } : t }));
function categoryWhere(key: string): Prisma.NotificationWhereInput {
  const c = NOTIFICATION_CATEGORIES.find((x) => x.key === key);
  if (!c) throw badRequest('Unknown notification category.');
  return c.types.length ? { OR: typeWhere(c.types) } : { NOT: { OR: typeWhere(NOTIFICATION_CATEGORIES.flatMap((x) => x.types)) } };
}
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
commsRouter.get('/notifications', route(async (req, res) => {
  const u = currentUser(req);
  const q = z.object({
    unread: z.enum(['true', 'false']).optional(), state: z.enum(['unread', 'read']).optional(), category: z.string().max(40).optional(), priority: z.enum(NOTIFICATION_PRIORITIES).optional(),
    from: day.optional(), to: day.optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(200).default(50),
  }).parse(Object.fromEntries(Object.entries(req.query).filter(([, v]) => v !== '')));
  const and: Prisma.NotificationWhereInput[] = [{ userId: u.id }];
  if (q.unread === 'true' || q.state === 'unread') and.push({ readAt: null });
  if (q.state === 'read') and.push({ readAt: { not: null } });
  if (q.category) and.push(categoryWhere(q.category));
  if (q.priority) and.push({ priority: q.priority });
  if (q.from) and.push({ createdAt: { gte: new Date(`${q.from}T00:00:00+05:30`) } });
  if (q.to) and.push({ createdAt: { lt: new Date(new Date(`${q.to}T00:00:00+05:30`).getTime() + 86_400_000) } });
  const where = { AND: and };
  const [rows, total, byType] = await Promise.all([
    prisma.notification.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.limit, take: q.limit }),
    prisma.notification.count({ where }),
    prisma.notification.groupBy({ by: ['type'], where: { userId: u.id, readAt: null }, _count: { _all: true } }),
  ]);
  const unreadBy: Record<string, number> = {};
  for (const t of byType) { const k = notificationCategory(t.type); unreadBy[k] = (unreadBy[k] ?? 0) + t._count._all; }
  res.json({ data: rows.map((n) => ({ ...n, category: notificationCategory(n.type) })), unread: byType.reduce((a, t) => a + t._count._all, 0), unreadBy, total, page: q.page, pages: Math.max(1, Math.ceil(total / q.limit)) });
}));

/** A management announcement to all active staff, or to the chosen roles. */
commsRouter.post('/notifications/announcements', staffOnly, route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'notifications.announce');
  const b = z.object({ title: z.string().trim().min(3).max(190), body: z.string().trim().min(3).max(4000), priority: z.enum(NOTIFICATION_PRIORITIES).default('normal'), roleIds: z.array(z.number().int().positive()).max(50).default([]), requestKey: z.string().min(16).max(64) }).parse(req.body);
  const people = await prisma.user.findMany({ where: { active: true, kind: 'STAFF', ...(b.roleIds.length ? { roleId: { in: b.roleIds } } : {}) }, select: { id: true } });
  if (!people.length) throw badRequest('Nobody matches the chosen roles.');
  await notify({ userIds: people.map((p) => p.id), type: 'announcement.management', title: b.title, body: b.body, priority: b.priority, dedupeKey: `announce-${u.id}-${b.requestKey}` });
  await audit(prisma, u.id, 'notifications.announced', 'notification', null, { title: b.title, priority: b.priority, roleIds: b.roleIds, recipients: people.length }, req.ip);
  res.status(201).json({ data: { recipients: people.length } });
}));
commsRouter.get('/notifications/announcement-roles', staffOnly, route(async (req, res) => {
  assertCan(currentUser(req), 'notifications.announce');
  res.json({ data: await prisma.role.findMany({ where: { users: { some: { active: true, kind: 'STAFF' } } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }) });
}));
commsRouter.post('/notifications/read', route(async (req, res) => {
  const u = currentUser(req);
  const { ids, all, category } = z.object({ ids: z.array(z.number().int()).max(500).optional(), all: z.boolean().optional(), category: z.string().max(40).optional() }).parse(req.body);
  await prisma.notification.updateMany({ where: { userId: u.id, readAt: null, ...(all ? (category ? { AND: [categoryWhere(category)] } : {}) : { id: { in: ids ?? [] } }) }, data: { readAt: new Date() } });
  res.json({ ok: true });
}));
const NOTIFICATION_TYPES = ['task.assigned', 'task.review', 'task.comment', 'mention', 'deadline.upcoming', 'task.overdue', 'approval.pending', 'approval.decided', 'client.feedback', 'project.delay', 'budget.warning', 'publish.failed', 'publish.succeeded', 'invoice.due', 'invoice.created', 'payment.outstanding', 'meeting.upcoming', 'service.renewal', 'timesheet.unsubmitted', 'payroll.posted', 'sales.won', 'lead.assigned', 'lead.reassigned', 'lead.followup_new', 'lead.followup_due', 'payment.submitted', 'payment.verified', 'payment.rejected', 'announcement.management'];
commsRouter.get('/notifications/preferences', route(async (req, res) => {
  const u = currentUser(req);
  const prefs = await prisma.notificationPreference.findMany({ where: { userId: u.id } });
  res.json({ data: NOTIFICATION_TYPES.map((type) => prefs.find((p) => p.type === type) ?? { type, inApp: true, email: false }) });
}));
commsRouter.put('/notifications/preferences', route(async (req, res) => {
  const u = currentUser(req);
  const items = z.array(z.object({ type: z.enum(NOTIFICATION_TYPES as [string, ...string[]]), inApp: z.boolean(), email: z.boolean() })).max(50).parse(req.body.preferences);
  await prisma.$transaction(items.map((p) => prisma.notificationPreference.upsert({ where: { userId_type: { userId: u.id, type: p.type } }, create: { userId: u.id, ...p }, update: p })));
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ chat (staff only; clients can never reach internal conversations)
const chat = Router();
chat.use(staffOnly, (req, _res, next) => (can(req.user!, 'chat.use') ? next() : next(forbidden())));
commsRouter.use('/chat', chat);

async function membership(threadId: number, userId: number) {
  const m = await prisma.chatMember.findUnique({ where: { threadId_userId: { threadId, userId } } });
  if (!m) throw forbidden('You are not a member of this conversation.');
  return m;
}
/** Not "deleted for me" by this user. */
const visibleTo = (userId: number) => ({ hiddenFor: { none: { userId } } });
const FILE_FIELDS = { id: true, filename: true, mime: true, sizeBytes: true } as const;
/** Attachments of these messages (deleted files left out). */
async function attachments(ids: number[]) {
  if (!ids.length) return new Map<number, { id: number; filename: string; mime: string; sizeBytes: number }[]>();
  const files = await prisma.fileObject.findMany({ where: { entityType: 'chat_message', entityId: { in: ids }, deletedAt: null }, select: { ...FILE_FIELDS, entityId: true }, orderBy: { id: 'asc' } });
  const map = new Map<number, { id: number; filename: string; mime: string; sizeBytes: number }[]>();
  for (const { entityId, ...f } of files) map.set(entityId!, [...(map.get(entityId!) ?? []), f]);
  return map;
}
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 10 } });

async function broadcast(threadId: number, event: string, payload: unknown) {
  const members = await prisma.chatMember.findMany({ where: { threadId }, select: { userId: true } });
  for (const m of members) emitToUser(m.userId, event, payload);
}

chat.get('/threads', route(async (req, res) => {
  const u = currentUser(req);
  const threads = await prisma.chatThread.findMany({
    where: { members: { some: { userId: u.id } } },
    include: { members: { include: { user: { select: { id: true, name: true } } } }, messages: { where: visibleTo(u.id), orderBy: { id: 'desc' }, take: 1, select: { id: true, body: true, createdAt: true, userId: true, deletedAt: true, fileIds: true } }, project: { select: { name: true } }, department: { select: { name: true } }, client: { select: { name: true } } },
    orderBy: { updatedAt: 'desc' },
  });
  const out = await Promise.all(threads.map(async (t) => {
    const me = t.members.find((m) => m.userId === u.id)!;
    const unread = await prisma.chatMessage.count({ where: { threadId: t.id, id: { gt: me.lastReadId }, userId: { not: u.id }, deletedAt: null, ...visibleTo(u.id) } });
    const title = t.kind === 'direct' ? t.members.find((m) => m.userId !== u.id)?.user.name ?? 'Direct message' : t.title || t.project?.name || t.department?.name || t.client?.name || 'Conversation';
    const lastMsg = t.messages[0];
    const last = lastMsg ? { ...lastMsg, body: lastMsg.deletedAt ? 'Message deleted' : lastMsg.body || (Array.isArray(lastMsg.fileIds) && lastMsg.fileIds.length ? '📎 Attachment' : '') } : null;
    return { id: t.id, kind: t.kind, title, members: t.members.map((m) => m.user), last, unread };
  }));
  res.json({ data: out });
}));

chat.post('/threads', route(async (req, res) => {
  const u = currentUser(req);
  const b = z.object({ kind: z.enum(['direct', 'group', 'department', 'project', 'client']), title: z.string().max(160).default(''), memberIds: z.array(z.number().int().positive()).max(200).default([]), departmentId: z.number().int().positive().optional(), projectId: z.number().int().positive().optional(), clientId: z.number().int().positive().optional() }).parse(req.body);
  let memberIds = [...new Set([u.id, ...b.memberIds])];
  if (b.kind === 'direct') {
    if (memberIds.length !== 2) throw badRequest('A direct message has exactly two people.');
    const key = [...memberIds].sort((a, x) => a - x).join(':');
    const existing = await prisma.chatThread.findUnique({ where: { directKey: key } });
    if (existing) return res.json({ data: existing });
    const t = await prisma.chatThread.create({ data: { kind: 'direct', title: '', directKey: key, createdById: u.id, members: { create: memberIds.map((userId) => ({ userId })) } } });
    return res.status(201).json({ data: t });
  }
  if (b.kind === 'department' && b.departmentId) memberIds = [...new Set([...memberIds, ...(await prisma.employee.findMany({ where: { departmentId: b.departmentId, userId: { not: null } }, select: { userId: true } })).map((e) => e.userId!)])];
  if (b.kind === 'project' && b.projectId) memberIds = [...new Set([...memberIds, ...(await prisma.projectMember.findMany({ where: { projectId: b.projectId } })).map((m) => m.userId)])];
  // Client channels are internal discussions about a client: staff only.
  const staff = await prisma.user.findMany({ where: { id: { in: memberIds }, kind: { not: 'CLIENT' }, active: true }, select: { id: true } });
  const t = await prisma.chatThread.create({ data: { kind: b.kind, title: b.title, departmentId: b.departmentId, projectId: b.projectId, clientId: b.clientId, createdById: u.id, members: { create: staff.map((s) => ({ userId: s.id, role: s.id === u.id ? 'owner' : 'member' })) } } });
  res.status(201).json({ data: t });
}));

chat.get('/threads/:id/messages', route(async (req, res) => {
  const u = currentUser(req);
  const threadId = intParam(req.params.id);
  await membership(threadId, u.id);
  const before = req.query.before ? intParam(req.query.before, 'before') : undefined;
  const rows = await prisma.chatMessage.findMany({ where: { threadId, id: before ? { lt: before } : undefined, ...visibleTo(u.id) }, include: { user: { select: { id: true, name: true } }, reactions: true }, orderBy: { id: 'desc' }, take: 50 });
  const files = await attachments(rows.filter((m) => !m.deletedAt).map((m) => m.id));
  res.json({ data: rows.reverse().map((m) => (m.deletedAt ? { ...m, body: '', reactions: [], files: [] } : { ...m, files: files.get(m.id) ?? [] })) });
}));

/** Upload attachments (documents, images) for a message being written; they are linked when the message is sent. */
chat.post('/threads/:id/attachments', upload.array('files', 10), route(async (req, res) => {
  const u = currentUser(req);
  const threadId = intParam(req.params.id);
  await membership(threadId, u.id);
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!files.length) throw badRequest('Choose at least one file.');
  const saved = [];
  for (const f of files) saved.push(await saveFile(u, f, 'chat_message', null));
  res.status(201).json({ data: saved.map((f) => ({ id: f.id, filename: f.filename, mime: f.mime, sizeBytes: f.sizeBytes })) });
}));

chat.post('/threads/:id/messages', route(async (req, res) => {
  const u = currentUser(req);
  const threadId = intParam(req.params.id);
  await membership(threadId, u.id);
  const b = z.object({ body: z.string().trim().max(8000).default(''), replyToId: z.number().int().positive().optional(), taskId: z.number().int().positive().optional(), mentions: z.array(z.number().int().positive()).max(20).default([]), fileIds: z.array(z.number().int().positive()).max(10).default([]), requestKey: z.string().regex(/^[a-zA-Z0-9-]{16,64}$/).default(() => newKey()) }).parse(req.body);
  const existing = await prisma.chatMessage.findUnique({ where: { requestKey: b.requestKey } });
  if (existing) return res.json({ data: existing });
  // Only the sender's own, not yet sent uploads can be attached.
  const own = b.fileIds.length ? await prisma.fileObject.findMany({ where: { id: { in: b.fileIds }, entityType: 'chat_message', entityId: null, uploadedById: u.id, deletedAt: null }, select: FILE_FIELDS }) : [];
  if (!b.body && !own.length) throw badRequest('Write a message or attach a file.');
  const created = await prisma.chatMessage.create({ data: { threadId, userId: u.id, body: b.body, replyToId: b.replyToId, taskId: b.taskId, mentions: b.mentions, fileIds: own.map((f) => f.id), requestKey: b.requestKey }, include: { user: { select: { id: true, name: true } }, reactions: true } });
  if (own.length) await prisma.fileObject.updateMany({ where: { id: { in: own.map((f) => f.id) } }, data: { entityId: created.id } });
  const m = { ...created, files: own };
  await prisma.chatThread.update({ where: { id: threadId }, data: { updatedAt: new Date() } });
  await prisma.chatMember.update({ where: { threadId_userId: { threadId, userId: u.id } }, data: { lastReadId: m.id } });
  await broadcast(threadId, 'chat:message', m);
  if (b.mentions.length) await notify({ userIds: b.mentions.filter((x) => x !== u.id), type: 'mention', title: `${u.name} mentioned you`, body: (b.body || 'Sent an attachment').slice(0, 200), entityType: 'chat_thread', entityId: threadId, link: `/chat/${threadId}` });
  res.status(201).json({ data: m });
}));

/** Edit (sender only) or delete for everyone (sender only; the message shows as "deleted" and its files are removed). */
chat.patch('/messages/:id', route(async (req, res) => {
  const u = currentUser(req);
  const m = await prisma.chatMessage.findUnique({ where: { id: intParam(req.params.id) } });
  if (!m) throw notFound();
  await membership(m.threadId, u.id);
  if (m.userId !== u.id) throw forbidden('You can only edit or delete your own messages for everyone. Use "Delete for me" instead.');
  if (m.deletedAt) throw badRequest('This message was already deleted.');
  const { body, delete: del } = z.object({ body: z.string().trim().max(8000).optional(), delete: z.boolean().optional() }).parse(req.body);
  if (!del) {
    if (body === undefined) throw badRequest('Nothing to change.');
    const hasFiles = await prisma.fileObject.count({ where: { entityType: 'chat_message', entityId: m.id, deletedAt: null } });
    if (!body && !hasFiles) throw badRequest('A message cannot be empty. Delete it instead.');
  }
  const updated = await prisma.chatMessage.update({ where: { id: m.id }, data: del ? { deletedAt: new Date(), body: '' } : { body, editedAt: new Date() } });
  if (del) {
    await prisma.fileObject.updateMany({ where: { entityType: 'chat_message', entityId: m.id, deletedAt: null }, data: { deletedAt: new Date() } });
    await prisma.chatReaction.deleteMany({ where: { messageId: m.id } });
  }
  await broadcast(m.threadId, 'chat:update', del ? { ...updated, files: [] } : updated);
  res.json({ data: updated });
}));
/** Delete for me: hides the message only for this user. */
chat.post('/messages/:id/hide', route(async (req, res) => {
  const u = currentUser(req);
  const m = await prisma.chatMessage.findUnique({ where: { id: intParam(req.params.id) } });
  if (!m) throw notFound();
  await membership(m.threadId, u.id);
  await prisma.chatMessageHidden.upsert({ where: { messageId_userId: { messageId: m.id, userId: u.id } }, create: { messageId: m.id, userId: u.id }, update: {} });
  res.json({ ok: true });
}));

chat.post('/messages/:id/reactions', route(async (req, res) => {
  const u = currentUser(req);
  const { emoji } = z.object({ emoji: z.string().min(1).max(20) }).parse(req.body);
  const m = await prisma.chatMessage.findUnique({ where: { id: intParam(req.params.id) } });
  if (!m) throw notFound();
  await membership(m.threadId, u.id);
  const key = { messageId_userId_emoji: { messageId: m.id, userId: u.id, emoji } };
  const had = await prisma.chatReaction.findUnique({ where: key });
  if (had) await prisma.chatReaction.delete({ where: key }); else await prisma.chatReaction.create({ data: { messageId: m.id, userId: u.id, emoji } });
  await broadcast(m.threadId, 'chat:reaction', { messageId: m.id, userId: u.id, emoji, on: !had });
  res.json({ ok: true });
}));

chat.post('/threads/:id/read', route(async (req, res) => {
  const u = currentUser(req);
  const threadId = intParam(req.params.id);
  await membership(threadId, u.id);
  const last = await prisma.chatMessage.findFirst({ where: { threadId }, orderBy: { id: 'desc' }, select: { id: true } });
  await prisma.chatMember.update({ where: { threadId_userId: { threadId, userId: u.id } }, data: { lastReadId: last?.id ?? 0 } });
  res.json({ ok: true });
}));

chat.get('/search', route(async (req, res) => {
  const u = currentUser(req);
  const q = z.string().trim().min(2).max(80).parse(req.query.q);
  const rows = await prisma.chatMessage.findMany({ where: { deletedAt: null, body: { contains: q }, ...visibleTo(u.id), thread: { members: { some: { userId: u.id } } } }, include: { user: { select: { name: true } } }, orderBy: { id: 'desc' }, take: 50 });
  res.json({ data: rows });
}));
