/** Administration: users, roles & permissions, settings, workflows, approval policies, integrations, audit log. */
import { Router } from 'express';
import { z } from 'zod';
import { PERMISSIONS, validateWorkflow, DEFAULT_POLICIES, APPROVAL_TYPES, DEFAULT_INVOICE_TEMPLATE, invoiceTemplateSchema } from '@dulan/domain';
import { TEMPLATE_SETTING, loadInvoiceTemplate, buildInvoiceContext, loadInvoiceForPdf, renderInvoicePdf, sampleInvoiceContext } from '../finance/pdf.js';
import { env } from '../../config/env.js';
import { prisma, route, intParam, notFound, badRequest, forbidden, pageQuery, paged, Prisma } from '../../lib/core.js';
import { audit, setSetting, clearSettingsCache, emitToUser } from '../../lib/services.js';
import { encrypt } from '../../lib/security.js';
import { currentUser, requirePermission, invalidatePrincipal, staffOnly } from '../../middleware/auth.js';
import { createPasswordToken } from '../auth/router.js';
import { integrationStatus, testIntegration } from '../../integrations/index.js';
import { clearWorkflowCache } from '../../lib/workflows.js';

export const adminRouter = Router();
adminRouter.use('/admin', staffOnly);

// ------------------------------------------------------------------ users
adminRouter.post('/admin/users', requirePermission('admin.users'), route(async (req, res) => {
  const u = currentUser(req);
  const b = z.object({ name: z.string().trim().min(2).max(160), email: z.string().trim().toLowerCase().email(), roleId: z.number().int().positive(), managerId: z.number().int().positive().nullish(), kind: z.enum(['STAFF', 'CONTRACTOR']).default('STAFF'), employeeId: z.number().int().positive().optional() }).parse(req.body);
  const role = await prisma.role.findUnique({ where: { id: b.roleId } });
  if (!role) throw badRequest('Role not found.');
  if (role.key === 'super_admin' && !u.isAdmin) throw forbidden('Only a super administrator can create another super administrator.');
  if (role.key === 'client') throw badRequest('Invite client portal users from the client workspace.');
  const user = await prisma.$transaction(async (tx) => {
    // No default password: the user sets one through a single-use invitation link.
    const created = await tx.user.create({ data: { name: b.name, email: b.email, passwordHash: '!', kind: b.kind, roleId: b.roleId, managerId: b.managerId ?? null } });
    if (b.employeeId) await tx.employee.update({ where: { id: b.employeeId }, data: { userId: created.id } });
    await audit(tx, u.id, 'admin.user_created', 'user', created.id, { email: b.email, role: role.key }, req.ip);
    return created;
  });
  const link = await createPasswordToken(user.id, user.email, 'invite');
  res.status(201).json({ data: { id: user.id, email: user.email }, inviteLink: env.SMTP_HOST ? undefined : link });
}));

adminRouter.patch('/admin/users/:id', requirePermission('admin.users'), route(async (req, res) => {
  const u = currentUser(req);
  const id = intParam(req.params.id);
  const b = z.object({ name: z.string().trim().min(2).max(160).optional(), roleId: z.number().int().positive().optional(), managerId: z.number().int().positive().nullish(), active: z.boolean().optional() }).parse(req.body);
  const before = await prisma.user.findUnique({ where: { id }, include: { role: true } });
  if (!before) throw notFound();
  if (id === u.id && (b.active === false || (b.roleId && b.roleId !== before.roleId))) throw badRequest('You cannot deactivate or change the role of your own account.');
  if (b.roleId) {
    const role = await prisma.role.findUniqueOrThrow({ where: { id: b.roleId } });
    if ((role.key === 'super_admin' || before.role.key === 'super_admin') && !u.isAdmin) throw forbidden();
  }
  const updated = await prisma.user.update({ where: { id }, data: { ...b, sessionVersion: b.active === false || b.roleId ? { increment: 1 } : undefined } });
  if (b.active === false) await prisma.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
  invalidatePrincipal(id);
  if (b.roleId || b.active !== undefined) emitToUser(id, 'permissions:changed', {});
  await audit(prisma, u.id, 'admin.user_updated', 'user', id, b, req.ip);
  res.json({ data: { id: updated.id, name: updated.name, active: updated.active, roleId: updated.roleId } });
}));

adminRouter.post('/admin/users/:id/reset-password', requirePermission('admin.users'), route(async (req, res) => {
  const u = currentUser(req);
  const user = await prisma.user.findUnique({ where: { id: intParam(req.params.id) } });
  if (!user) throw notFound();
  await prisma.user.update({ where: { id: user.id }, data: { sessionVersion: { increment: 1 } } });
  await prisma.refreshToken.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } });
  invalidatePrincipal(user.id);
  const link = await createPasswordToken(user.id, user.email, 'reset');
  await audit(prisma, u.id, 'admin.password_reset_sent', 'user', user.id, null, req.ip);
  res.json({ ok: true, resetLink: env.SMTP_HOST ? undefined : link });
}));

// ------------------------------------------------------------------ roles
adminRouter.get('/admin/permissions', requirePermission('admin.roles'), route(async (_req, res) => {
  res.json({ data: Object.entries(PERMISSIONS).map(([key, label]) => ({ key, label, module: key.split('.')[0] })) });
}));
adminRouter.get('/admin/roles', requirePermission('admin.roles'), route(async (_req, res) => {
  res.json({ data: await prisma.role.findMany({ include: { permissions: true, _count: { select: { users: true } } }, orderBy: { name: 'asc' } }) });
}));
const grantsSchema = z.array(z.object({ permission: z.string().refine((p) => p === '*' || p in PERMISSIONS, 'Unknown permission'), scope: z.enum(['all', 'department', 'team', 'assigned', 'own']) })).max(200);
adminRouter.post('/admin/roles', requirePermission('admin.roles'), route(async (req, res) => {
  const u = currentUser(req);
  const b = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{2,60}$/), name: z.string().min(2).max(120), description: z.string().max(2000).optional(), grants: grantsSchema }).parse(req.body);
  if (b.grants.some((g) => g.permission === '*') && !u.isAdmin) throw forbidden();
  const role = await prisma.role.create({ data: { key: b.key, name: b.name, description: b.description, permissions: { create: b.grants } } });
  await audit(prisma, u.id, 'admin.role_created', 'role', role.id, b, req.ip);
  res.status(201).json({ data: role });
}));
adminRouter.put('/admin/roles/:id', requirePermission('admin.roles'), route(async (req, res) => {
  const u = currentUser(req);
  const id = intParam(req.params.id);
  const b = z.object({ name: z.string().min(2).max(120).optional(), description: z.string().max(2000).nullish(), grants: grantsSchema }).parse(req.body);
  const role = await prisma.role.findUnique({ where: { id }, include: { permissions: true, users: { select: { id: true } } } });
  if (!role) throw notFound();
  if (role.key === 'super_admin') throw badRequest('The super administrator role always has every permission.');
  if (b.grants.some((g) => g.permission === '*') && !u.isAdmin) throw forbidden();
  if (role.key === 'client' && b.grants.some((g) => !['portal.access', 'social.content.client_review', 'approvals.view'].includes(g.permission))) throw badRequest('The client role can only hold portal permissions.');
  await prisma.$transaction([
    prisma.rolePermission.deleteMany({ where: { roleId: id } }),
    prisma.role.update({ where: { id }, data: { name: b.name, description: b.description, permissions: { create: b.grants } } }),
  ]);
  // Signed-in users of this role pick up the change at once (their browser reloads its permissions).
  role.users.forEach((x) => { invalidatePrincipal(x.id); emitToUser(x.id, 'permissions:changed', { roleId: id }); });
  await audit(prisma, u.id, 'admin.role_updated', 'role', id, { before: role.permissions.map((p) => `${p.permission}:${p.scope}`), after: b.grants.map((g) => `${g.permission}:${g.scope}`) }, req.ip);
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ invoice template (canvas editor)
adminRouter.get('/admin/invoice-template', requirePermission('admin.settings'), route(async (_req, res) => {
  const { template, isDefault } = await loadInvoiceTemplate();
  res.json({ data: template, isDefault, default: DEFAULT_INVOICE_TEMPLATE });
}));
adminRouter.put('/admin/invoice-template', requirePermission('admin.settings'), route(async (req, res) => {
  const u = currentUser(req);
  const template = invoiceTemplateSchema.parse(req.body.template);
  const json = JSON.stringify(template);
  if (json.length > 60_000) throw badRequest('The template is too large. Remove some blocks.');
  await prisma.$transaction(async (tx) => { await setSetting(TEMPLATE_SETTING, json, tx); await audit(tx, u.id, 'admin.invoice_template_saved', 'settings', null, { blocks: template.blocks.length }, req.ip); });
  clearSettingsCache();
  res.json({ data: template, isDefault: false });
}));
adminRouter.delete('/admin/invoice-template', requirePermission('admin.settings'), route(async (req, res) => {
  const u = currentUser(req);
  await prisma.setting.deleteMany({ where: { key: TEMPLATE_SETTING } });
  await audit(prisma, u.id, 'admin.invoice_template_reset', 'settings', null, {}, req.ip);
  clearSettingsCache();
  res.json({ data: DEFAULT_INVOICE_TEMPLATE, isDefault: true });
}));
/** Recent invoices to preview the template with. */
adminRouter.get('/admin/invoice-template/invoices', requirePermission('admin.settings'), route(async (req, res) => {
  const { q } = z.object({ q: z.string().trim().max(100).optional() }).parse(req.query);
  const where = q ? { OR: [{ number: { contains: q } }, { client: { name: { contains: q } } }] } : {};
  const rows = await prisma.invoice.findMany({ where, orderBy: { id: 'desc' }, take: 25, select: { id: true, number: true, total: true, client: { select: { name: true } }, _count: { select: { items: true } } } });
  res.json({ data: rows.map((r) => ({ id: r.id, number: r.number, total: String(r.total), client: r.client?.name ?? '', items: r._count.items })) });
}));
/** The exact strings the PDF would print, so the canvas shows real data. */
adminRouter.get('/admin/invoice-template/context', requirePermission('admin.settings'), route(async (req, res) => {
  const { invoiceId } = z.object({ invoiceId: z.coerce.number().int().positive().optional() }).parse(req.query);
  if (!invoiceId) {
    return void res.json({ data: await sampleInvoiceContext() });
  }
  res.json({ data: await buildInvoiceContext(await loadInvoiceForPdf(invoiceId)) });
}));
/** Renders an unsaved template to PDF ("Download test PDF"). */
adminRouter.post('/admin/invoice-template/preview', requirePermission('admin.settings'), route(async (req, res) => {
  const b = z.object({ template: z.unknown(), invoiceId: z.number().int().positive().nullish() }).parse(req.body);
  const template = invoiceTemplateSchema.parse(b.template);
  const context = b.invoiceId ? await buildInvoiceContext(await loadInvoiceForPdf(b.invoiceId)) : await sampleInvoiceContext();
  const pdf = await renderInvoicePdf(null, { template, context });
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', 'inline; filename="invoice-template-preview.pdf"');
  res.setHeader('Cache-Control', 'no-store');
  res.end(pdf);
}));

// ------------------------------------------------------------------ settings (non-secret, whitelisted prefixes)
const SETTING_PREFIXES = ['company.', 'invoice.', 'tax.', 'payroll.', 'finance.accounts.', 'system.', 'sales.', 'time.', 'social.', 'notifications.'];
adminRouter.get('/admin/settings', requirePermission('admin.settings'), route(async (_req, res) => {
  const rows = await prisma.setting.findMany({ where: { isSecret: false }, orderBy: { key: 'asc' } });
  res.json({ data: rows.filter((r) => !r.key.startsWith('legacy.') && r.key !== TEMPLATE_SETTING), legacy: rows.filter((r) => r.key.startsWith('legacy.')).map((r) => ({ key: r.key, value: r.value })) });
}));
adminRouter.put('/admin/settings', requirePermission('admin.settings'), route(async (req, res) => {
  const u = currentUser(req);
  const items = z.array(z.object({ key: z.string().max(100), value: z.string().max(20000) })).max(100).parse(req.body.settings);
  for (const it of items) {
    if (!SETTING_PREFIXES.some((p) => it.key.startsWith(p))) throw badRequest(`Setting ${it.key} cannot be changed here.`);
    if (it.key === 'finance.closedThrough') throw badRequest('Use Finance → Close period.');
    if (it.key === TEMPLATE_SETTING) throw badRequest('Edit the invoice template in its editor.');
  }
  await prisma.$transaction(async (tx) => { for (const it of items) await setSetting(it.key, it.value, tx); await audit(tx, u.id, 'admin.settings_updated', 'settings', null, items, req.ip); });
  clearSettingsCache();
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ workflows & approval policies
adminRouter.get('/admin/workflows', requirePermission('admin.workflows'), route(async (_req, res) => {
  res.json({ data: await prisma.workflow.findMany({ include: { states: { orderBy: { position: 'asc' } }, transitions: true } }) });
}));
adminRouter.put('/admin/workflows/:key', requirePermission('admin.workflows'), route(async (req, res) => {
  const u = currentUser(req);
  const b = z.object({
    states: z.array(z.object({ key: z.string().regex(/^[a-zA-Z0-9_ ]{2,40}$/), label: z.string().min(1).max(80), category: z.enum(['backlog', 'active', 'review', 'client', 'ready', 'done']), initial: z.boolean().optional(), terminal: z.boolean().optional() })).min(2).max(40),
    transitions: z.array(z.object({ from: z.string(), to: z.string(), permission: z.string().refine((p) => p in PERMISSIONS), requiresComment: z.boolean().optional() })).max(200),
  }).parse(req.body);
  const wf = await prisma.workflow.findUnique({ where: { key: req.params.key } });
  if (!wf) throw notFound();
  if (wf.key === 'social_content') {
    // Safety: the publishing gate cannot be configured away.
    const bad = b.transitions.find((t) => t.to === 'scheduled' && t.from !== 'ready_to_schedule');
    if (bad || !b.states.some((s) => s.key === 'client_approved')) throw badRequest('Content must pass approval before it can be scheduled.');
  }
  const problems = validateWorkflow({ key: wf.key, entityType: wf.entityType, name: wf.name, states: b.states, transitions: b.transitions });
  if (problems.length) throw badRequest('Workflow is invalid.', problems);
  await prisma.$transaction([
    prisma.workflowTransition.deleteMany({ where: { workflowId: wf.id } }),
    prisma.workflowState.deleteMany({ where: { workflowId: wf.id } }),
    prisma.workflowState.createMany({ data: b.states.map((s, i) => ({ workflowId: wf.id, key: s.key, label: s.label, position: i + 1, category: s.category, isInitial: !!s.initial, isTerminal: !!s.terminal })) }),
    prisma.workflowTransition.createMany({ data: b.transitions.map((t) => ({ workflowId: wf.id, fromKey: t.from, toKey: t.to, permission: t.permission, requiresComment: !!t.requiresComment })) }),
  ]);
  clearWorkflowCache();
  await audit(prisma, u.id, 'admin.workflow_updated', 'workflow', wf.id, b, req.ip);
  res.json({ ok: true });
}));
adminRouter.get('/admin/approval-policies', requirePermission('admin.workflows'), route(async (_req, res) => {
  const db = await prisma.approvalPolicy.findMany({ include: { stages: { orderBy: { position: 'asc' } } } });
  res.json({ data: Object.entries(APPROVAL_TYPES).map(([type, name]) => db.find((p) => p.type === type) ?? { type, name, active: true, stages: DEFAULT_POLICIES[type as keyof typeof DEFAULT_POLICIES], isDefault: true }) });
}));
adminRouter.put('/admin/approval-policies/:type', requirePermission('admin.workflows'), route(async (req, res) => {
  const u = currentUser(req);
  const type = z.enum(Object.keys(APPROVAL_TYPES) as [string, ...string[]]).parse(req.params.type);
  const b = z.object({ active: z.boolean().default(true), stages: z.array(z.object({ name: z.string().min(2).max(120), roleKey: z.string().max(80).nullish(), userId: z.number().int().positive().nullish(), useManager: z.boolean().default(false), useClient: z.boolean().default(false), dueHours: z.number().int().min(1).max(720).default(48) })).min(1).max(6) }).parse(req.body);
  await prisma.$transaction(async (tx) => {
    const p = await tx.approvalPolicy.upsert({ where: { type }, create: { type, name: APPROVAL_TYPES[type as keyof typeof APPROVAL_TYPES], active: b.active }, update: { active: b.active } });
    await tx.approvalPolicyStage.deleteMany({ where: { policyId: p.id } });
    await tx.approvalPolicyStage.createMany({ data: b.stages.map((s, i) => ({ policyId: p.id, position: i + 1, ...s, roleKey: s.roleKey ?? null, userId: s.userId ?? null })) });
    await audit(tx, u.id, 'admin.approval_policy_updated', 'approval_policy', p.id, b, req.ip);
  });
  res.json({ ok: true });
}));

// ------------------------------------------------------------------ integrations
adminRouter.get('/admin/integrations', requirePermission('admin.integrations'), route(async (_req, res) => {
  res.json({ data: await integrationStatus() });
}));
adminRouter.put('/admin/integrations/:provider', requirePermission('admin.integrations'), route(async (req, res) => {
  const u = currentUser(req);
  const provider = z.enum(['meta', 'n8n', 'anthropic', 'email', 'google_calendar', 'storage']).parse(req.params.provider);
  const b = z.object({ enabled: z.boolean(), config: z.record(z.union([z.string().max(500), z.number(), z.boolean()])).default({}), secrets: z.record(z.string().max(4000)).optional() }).parse(req.body);
  await prisma.integrationSetting.upsert({
    where: { provider },
    create: { provider, enabled: b.enabled, config: b.config, secretBlob: b.secrets ? encrypt(JSON.stringify(b.secrets), env.DATA_ENCRYPTION_KEY) : null },
    update: { enabled: b.enabled, config: b.config, ...(b.secrets ? { secretBlob: encrypt(JSON.stringify(b.secrets), env.DATA_ENCRYPTION_KEY) } : {}) },
  });
  await audit(prisma, u.id, 'admin.integration_updated', 'integration', provider, { enabled: b.enabled, config: b.config, secretsChanged: !!b.secrets }, req.ip);
  res.json({ ok: true });
}));
adminRouter.post('/admin/integrations/:provider/test', requirePermission('admin.integrations'), route(async (req, res) => {
  res.json({ data: await testIntegration(req.params.provider) });
}));
adminRouter.get('/admin/integration-runs', requirePermission('admin.integrations'), route(async (req, res) => {
  const q = pageQuery.parse(req.query);
  const [rows, total] = await Promise.all([prisma.integrationRun.findMany({ orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: { id: true, provider: true, operation: true, entityType: true, entityId: true, status: true, error: true, durationMs: true, createdAt: true } }), prisma.integrationRun.count()]);
  res.json(paged(rows, total, q.page, q.pageSize));
}));

// ------------------------------------------------------------------ audit log & jobs
adminRouter.get('/admin/audit', requirePermission('admin.audit'), route(async (req, res) => {
  const q = pageQuery.parse(req.query);
  const f = z.object({ entityType: z.string().optional(), entityId: z.string().optional(), userId: z.coerce.number().int().optional(), action: z.string().optional(), kind: z.enum(['created', 'updated', 'deleted', 'archived', 'restored']).optional(), from: z.string().optional(), to: z.string().optional() }).parse(req.query);
  const and: Prisma.AuditLogWhereInput[] = [];
  if (f.action) and.push({ action: { contains: f.action } });
  if (f.kind) and.push({ action: { endsWith: `.${f.kind}` } });
  if (q.q) and.push({ OR: [{ action: { contains: q.q } }, { entityType: { contains: q.q } }, { entityId: q.q }, { user: { name: { contains: q.q } } }] });
  const where: Prisma.AuditLogWhereInput = { entityType: f.entityType || undefined, entityId: f.entityId || undefined, userId: f.userId, AND: and, createdAt: { gte: f.from ? new Date(f.from) : undefined, lte: f.to ? new Date(`${f.to}T23:59:59Z`) : undefined } };
  const [rows, total] = await Promise.all([prisma.auditLog.findMany({ where, include: { user: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }), prisma.auditLog.count({ where })]);
  res.json(paged(rows, total, q.page, q.pageSize));
}));
/** Filter options for the activity log: modules (entity types) and people who have acted. */
adminRouter.get('/admin/audit/facets', requirePermission('admin.audit'), route(async (_req, res) => {
  const [types, users] = await Promise.all([
    prisma.auditLog.groupBy({ by: ['entityType'], _count: true, orderBy: { entityType: 'asc' } }),
    prisma.user.findMany({ where: { auditLogs: { some: {} } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  res.json({ data: { entityTypes: types.map((t) => ({ value: t.entityType, count: t._count })), users } });
}));
adminRouter.get('/admin/jobs', requirePermission('admin.settings'), route(async (_req, res) => {
  const [counts, failed] = await Promise.all([prisma.job.groupBy({ by: ['status'], _count: true }), prisma.job.findMany({ where: { status: { in: ['FAILED', 'DEAD'] } }, orderBy: { createdAt: 'desc' }, take: 50 })]);
  res.json({ data: { counts, failed } });
}));
adminRouter.post('/admin/jobs/:id/retry', requirePermission('admin.settings'), route(async (req, res) => {
  await prisma.job.update({ where: { id: intParam(req.params.id) }, data: { status: 'PENDING', runAt: new Date(), attempts: 0, lastError: null } });
  res.json({ ok: true });
}));
