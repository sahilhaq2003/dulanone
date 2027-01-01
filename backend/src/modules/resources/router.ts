/**
 * Generic, permission-checked CRUD for every resource in @dulan/domain RESOURCES.
 *   GET    /api/r/:resource           list (search, filters, sort, server-side pagination)
 *   GET    /api/r/:resource/:id       read
 *   POST   /api/r/:resource           create   (unless the resource is created via a domain endpoint)
 *   PATCH  /api/r/:resource/:id       update
 *   DELETE /api/r/:resource/:id       archive (soft delete) where supported
 *   GET    /api/lookup/:resource?q=   id/label pairs for pickers
 * Record-level access is enforced in the Prisma `where` clause, so list results
 * and direct ID access are filtered identically.
 */
import { Router } from 'express';
import { RESOURCE_MAP, ResourceDef, buildSchema, FieldDef, REFERENCE_PREFIXES } from '@dulan/domain';
import { prisma, route, notFound, forbidden, badRequest, pageQuery, paged, intParam, Prisma, unprocessable, AppError } from '../../lib/core.js';
import { audit, diff, nextNumber, enqueueJob, activity } from '../../lib/services.js';
import { canAssignLeads, notifyNewFollowUp, notifyOwnerChange } from '../leads/service.js';
import { findDuplicates } from '../campaigns/service.js';
import { recordAssignment, startLead, syncFollowUp } from '../sales/service.js';
import { AuthUser, can, scope, currentUser, invalidatePrincipal } from '../../middleware/auth.js';

const delegate = (def: ResourceDef) => (prisma as unknown as Record<string, any>)[def.model];

export function resourceDef(key: string): ResourceDef {
  const def = RESOURCE_MAP[key];
  if (!def) throw notFound('Unknown resource.');
  return def;
}

const PROJECT_CHILDREN = ['tasks', 'milestones', 'content-items', 'project-risks', 'change-requests', 'project-checklist'];

/** Prisma where-clause implementing the user's record scope for this resource. */
export function scopeWhere(def: ResourceDef, u: AuthUser, permission = def.permissions.view): Record<string, unknown> {
  const base = baseScopeWhere(def, u, permission);
  // Locked sales campaigns: only super admins, the owner and users granted access (see campaigns/service.ts).
  if (def.key === 'sales-campaigns' && !u.isAdmin) return { AND: [base, { OR: [{ locked: false }, { ownerId: u.id }, { access: { some: { userId: u.id } } }] }] };
  return base;
}
function baseScopeWhere(def: ResourceDef, u: AuthUser, permission: string): Record<string, unknown> {
  const s = scope(u, permission);
  if (!s) throw forbidden();
  const projectChild = PROJECT_CHILDREN.includes(def.key);
  const rule = def.scope ?? (projectChild ? {} : undefined);
  if (u.kind === 'CLIENT') {
    if (!rule?.client || !u.clientId) return { id: -1 };
    return { [rule.client]: u.clientId };
  }
  if (s === 'all' || !rule) return {};
  const mine: Record<string, unknown>[] = (rule.owner ?? []).map((f) => ({ [f]: u.id }));
  const assigned: Record<string, unknown>[] = rule.assigneeRelation ? [{ [rule.assigneeRelation.relation]: { some: { [rule.assigneeRelation.userField]: u.id } } }] : [];
  // Members of a project can see all of its tasks, milestones and content.
  if (projectChild) assigned.push({ project: { members: { some: { userId: u.id } } } });
  let or: Record<string, unknown>[] = [];
  if (s === 'own') or = mine;
  if (s === 'assigned') or = [...mine, ...assigned];
  if (s === 'team') {
    const team = u.teamUserIds;
    or = [...mine, ...assigned, ...(rule.owner ?? []).map((f) => ({ [f]: { in: team } }))];
    if (rule.assigneeRelation) or.push({ [rule.assigneeRelation.relation]: { some: { [rule.assigneeRelation.userField]: { in: team } } } });
  }
  if (s === 'department') {
    or = [...mine, ...assigned];
    if (rule.department && u.departmentId) or.push({ [rule.department]: u.departmentId });
  }
  return or.length ? { OR: or } : { id: -1 };
}

function softDeleteWhere(def: ResourceDef, includeArchived: boolean | 'only'): Record<string, unknown> {
  if (includeArchived === 'only') return def.softDelete === 'archived' ? { archived: true } : def.softDelete === 'active' ? { active: false } : def.softDelete === 'statusArchived' ? { status: 'Archived' } : { id: -1 };
  if (includeArchived || !def.softDelete) return {};
  if (def.softDelete === 'archived') return { archived: false };
  if (def.softDelete === 'active') return { active: true };
  if (def.softDelete === 'statusArchived') return { status: { not: 'Archived' } };
  return {};
}

/** Remove fields the user may not see. */
export function redact(def: ResourceDef, u: AuthUser, row: Record<string, unknown>): Record<string, unknown> {
  const out = { ...row };
  for (const f of def.fields) if (f.sensitive && !can(u, f.sensitive)) delete out[f.name];
  delete out.passwordHash; delete out.mfaSecret; delete out.tokenCipher; delete out.secretBlob; delete out.callbackToken;
  return out;
}

function toPrismaData(def: ResourceDef, data: Record<string, unknown>, u: AuthUser): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(data)) {
    const fd = def.fields.find((x) => x.name === k);
    if (!fd) continue;
    if (fd.sensitive && !can(u, fd.sensitive)) throw forbidden(`You cannot change ${fd.label}.`);
    // A cleared form control is represented as null. For fields with an
    // application default, null means "reset to the default" rather than an
    // explicit database NULL (which would fail for non-nullable columns).
    out[k] = v === null && fd.default !== undefined ? fd.default : convert(fd, v);
  }
  return out;
}
function convert(fd: FieldDef, v: unknown): unknown {
  if (v === null || v === undefined) return v;
  if (fd.type === 'date') return new Date(`${v}T00:00:00.000Z`);
  if (fd.type === 'datetime') return new Date(String(v));
  return v;
}

const REF_PREFIX: Record<string, [string, string]> = {
  clients: ['client', REFERENCE_PREFIXES.client], leads: ['lead', REFERENCE_PREFIXES.lead], proposals: ['proposal', REFERENCE_PREFIXES.proposal],
  projects: ['project', REFERENCE_PREFIXES.project], tasks: ['task', REFERENCE_PREFIXES.task], quotations: ['quotation', REFERENCE_PREFIXES.quotation],
};

/**
 * Next employee ID in the company format DP-EMP-0001 (no year). The counter row
 * is locked for the transaction; on first use it starts after the highest
 * existing DP-EMP number so imported employees are never duplicated.
 */
export async function nextEmployeeNo(tx: Prisma.TransactionClient): Promise<string> {
  const name = 'employee-no';
  const rows = await tx.$queryRaw<{ nextValue: number }[]>`SELECT nextValue FROM number_sequences WHERE name = ${name} FOR UPDATE`;
  let value: number;
  if (rows.length) value = Number(rows[0]!.nextValue);
  else {
    const max = await tx.$queryRaw<{ m: number | bigint | null }[]>`SELECT MAX(CAST(SUBSTRING(employeeNo, 8) AS UNSIGNED)) AS m FROM employees WHERE employeeNo LIKE 'DP-EMP-%'`;
    value = Number(max[0]?.m ?? 0) + 1;
    await tx.numberSequence.create({ data: { name, nextValue: value } });
  }
  const format = (n: number) => `DP-EMP-${String(n).padStart(4, '0')}`;
  // Skip any number already taken (e.g. typed by hand before auto-numbering).
  while (await tx.employee.findUnique({ where: { employeeNo: format(value) }, select: { id: true } })) value++;
  await tx.numberSequence.update({ where: { name }, data: { nextValue: value + 1 } });
  return format(value);
}

/** Side effects after generic creates (kept small; domain workflows have their own endpoints). */
const AFTER_CREATE: Record<string, (tx: any, row: Record<string, any>, u: AuthUser) => Promise<void>> = {
  meetings: async (tx, row) => { await enqueueJob(tx, 'calendar.sync', { meetingId: row.id }, { uniqueKey: `calendar:${row.id}` }); },
  'social-profiles': async (tx, row, u) => { await activity(tx, 'client', row.clientId, u.id, 'Social media onboarding started', 'onboarding'); },
};

// ------------------------------------------------------------------ leads edited through the generic form
const ASSIGN_DENIED = 'You do not have permission to assign a lead to someone else.';
async function checkNewLead(u: AuthUser, data: Record<string, any>, allowDuplicate: boolean) {
  if (data.ownerId && data.ownerId !== u.id && !canAssignLeads(u)) throw forbidden(ASSIGN_DENIED);
  if (data.ownerId) data.assignedAt = new Date();
  // A lead always starts in New; later stages need their own evidence.
  const first = await prisma.pipelineStage.findUnique({ where: { key: 'new' }, select: { id: true } });
  if (first && data.stageId !== first.id) throw badRequest('A new lead starts in the New stage.');
  delete data.lostReason;
  if (allowDuplicate) return;
  const dup = await findDuplicates({ name: data.name, phone: data.phone, email: data.email });
  if (dup.leads.length) {
    const list = dup.leads.slice(0, 3).map((l) => `${l.referenceNo} “${l.name}”${l.owner ? ` (${l.owner.name})` : ''}`).join(', ');
    throw new AppError(409, 'DUPLICATE_LEAD', `A lead with the same phone, email or business name already exists: ${list}.`, { leads: dup.leads.map((l) => ({ id: l.id, referenceNo: l.referenceNo })) });
  }
}
function prepareLeadUpdate(u: AuthUser, before: Record<string, any>, data: Record<string, any>) {
  // The stage has rules, evidence and a history of its own.
  if (data.stageId !== undefined && data.stageId !== before.stageId) throw unprocessable('Change the stage from the Sales Pipeline or the lead page, where the required call details are checked.');
  if (data.lostReason !== undefined && (data.lostReason ?? null) !== (before.lostReason ?? null)) throw unprocessable('The Lost reason is recorded when the lead is moved to Lost.');
  if (data.ownerId !== undefined && data.ownerId !== before.ownerId) {
    if (!canAssignLeads(u, before.ownerId)) throw forbidden(ASSIGN_DENIED);
    data.assignedAt = data.ownerId ? new Date() : null;
  }
  // Clearing the date in the form cancels the follow-up; it does not disappear without a trace.
  if (data.nextFollowUpAt === null && before.nextFollowUpAt) Object.assign(data, { followUpStatus: 'cancelled', lastFollowUpAt: before.nextFollowUpAt, followUpClosedAt: new Date(), followUpClosedById: u.id });
}
async function leadChanged(before: Record<string, any> | null, after: Record<string, any>, u: AuthUser) {
  const lead = { id: after.id as number, name: after.name as string, ownerId: after.ownerId as number | null };
  if (before && before.ownerId !== after.ownerId) await activity(prisma, 'lead', lead.id, u.id, after.ownerId ? 'Lead reassigned' : 'Lead unassigned', 'assignment', { from: before.ownerId, to: after.ownerId });
  await notifyOwnerChange(lead, before?.ownerId ?? null, lead.ownerId, u, '');
  const at = after.nextFollowUpAt as Date | null;
  if (at && at > new Date() && before?.nextFollowUpAt?.getTime() !== at.getTime()) await notifyNewFollowUp(lead, at, u.id);
}

export const resourcesRouter = Router();

resourcesRouter.get('/r/:resource', route(async (req, res) => {
  const u = currentUser(req);
  const def = resourceDef(req.params.resource);
  const q = pageQuery.parse(req.query);
  const where: Record<string, unknown>[] = [scopeWhere(def, u), softDeleteWhere(def, req.query.archived === 'only' ? 'only' : req.query.archived === 'true')];
  if (q.q && def.search.length) where.push({ OR: def.search.map((f) => ({ [f]: { contains: q.q } })) });
  for (const f of def.fields) {
    const raw = req.query[f.name];
    if (raw === undefined || raw === '' || !(f.filter || f.type === 'ref')) continue;
    if (f.type === 'ref' || f.type === 'number') where.push({ [f.name]: Number(raw) });
    else if (f.type === 'boolean') where.push({ [f.name]: raw === 'true' });
    else where.push({ [f.name]: String(raw) });
  }
  const sortField = q.sort && (def.fields.some((f) => f.name === q.sort) || ['createdAt', 'updatedAt', 'id'].includes(q.sort)) ? q.sort : def.defaultSort?.field ?? 'id';
  const orderBy = { [sortField]: q.dir ?? def.defaultSort?.dir ?? 'desc' };
  const d = delegate(def);
  const [rows, total] = await Promise.all([
    d.findMany({ where: { AND: where }, orderBy, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
    d.count({ where: { AND: where } }),
  ]);
  res.json(paged(rows.map((r: Record<string, unknown>) => redact(def, u, r)), total, q.page, q.pageSize));
}));

resourcesRouter.get('/r/:resource/:id', route(async (req, res) => {
  const u = currentUser(req);
  const def = resourceDef(req.params.resource);
  const id = intParam(req.params.id);
  const idField = def.model === 'employeePrivate' ? 'employeeId' : 'id';
  const row = await delegate(def).findFirst({ where: { AND: [{ [idField]: id }, scopeWhere(def, u)] } });
  if (!row) throw notFound();
  res.json({ data: redact(def, u, row) });
}));

resourcesRouter.post('/r/:resource', route(async (req, res) => {
  const u = currentUser(req);
  const def = resourceDef(req.params.resource);
  if (def.readOnly || !def.permissions.create) throw forbidden('Records of this type are created through their own workflow.');
  if (def.createVia && def.createVia !== `/r/${def.key}`) throw badRequest(`Create ${def.plural.toLowerCase()} via ${def.createVia}.`);
  if (!can(u, def.permissions.create)) throw forbidden();
  const input = buildSchema(def, 'create').parse(req.body);
  const data = toPrismaData(def, input, u);
  if (def.stampUser && data[def.stampUser] == null) data[def.stampUser] = u.id;
  if (u.kind === 'CLIENT') throw forbidden();
  if (def.key === 'leads') data.createdById = u.id;
  if (def.key === 'leads') await checkNewLead(u, data, req.query.allowDuplicate === '1');
  const created = await prisma.$transaction(async (tx) => {
    if (def.key === 'employees') data.employeeNo = await nextEmployeeNo(tx);
    if (def.key === 'packages') data.code = await nextNumber(tx, 'package', 'PKG');
    if (REF_PREFIX[def.key] && def.fields.some((f) => f.name === 'referenceNo')) {
      const [kind, prefix] = REF_PREFIX[def.key];
      data.referenceNo = await nextNumber(tx, kind, prefix);
    }
    const row = await (tx as unknown as Record<string, any>)[def.model].create({ data });
    await audit(tx, u.id, `${def.key}.created`, def.key, row.id ?? row.employeeId, diff(null, data), req.ip);
    await AFTER_CREATE[def.key]?.(tx, row, u);
    if (def.key === 'leads') await startLead(tx, row, u.id, 'manual');
    return row;
  });
  if (def.key === 'leads') await leadChanged(null, created, u);
  res.status(201).json({ data: redact(def, u, created) });
}));

resourcesRouter.patch('/r/:resource/:id', route(async (req, res) => {
  const u = currentUser(req);
  const def = resourceDef(req.params.resource);
  if (def.readOnly || !def.permissions.edit) throw forbidden('These records change only through their workflow.');
  if (!can(u, def.permissions.edit)) throw forbidden();
  const id = intParam(req.params.id);
  const idField = def.model === 'employeePrivate' ? 'employeeId' : 'id';
  const input = buildSchema(def, 'update').parse(req.body);
  const data = toPrismaData(def, input, u);
  let previous: Record<string, any> | null = null;
  const updated = await prisma.$transaction(async (tx) => {
    const t = (tx as unknown as Record<string, any>)[def.model];
    const before = await t.findFirst({ where: { AND: [{ [idField]: id }, scopeWhere(def, u, def.permissions.edit)] } });
    if (!before) {
      if (def.model === 'employeePrivate') {
        const row = await t.create({ data: { ...data, employeeId: id } });
        await audit(tx, u.id, `${def.key}.created`, def.key, id, { fields: Object.keys(data) }, req.ip);
        return row;
      }
      throw notFound();
    }
    previous = before;
    if (def.key === 'leads') prepareLeadUpdate(u, before, data);
    // Versioned records: a changed message body or package price is a new version (agreed terms keep the old snapshot).
    if (def.key === 'message-templates' && data.body !== undefined && data.body !== before.body) data.version = (before.version ?? 1) + 1;
    if (def.key === 'packages' && data.price !== undefined && String(data.price) !== String(before.price)) data.priceVersion = new Date().toISOString().slice(0, 10);
    // Packages created before codes were automatic get one the next time they are saved.
    if (def.key === 'packages' && !before.code) data.code = await nextNumber(tx, 'package', 'PKG');
    const row = await t.update({ where: { [idField]: id }, data });
    // Sensitive resources are audited without values.
    const details = def.model === 'employeePrivate' ? { fields: Object.keys(data) } : diff(before, data);
    await audit(tx, u.id, `${def.key}.updated`, def.key, id, details, req.ip);
    if (def.key === 'leads') {
      await recordAssignment(tx, { leadId: id, from: before.ownerId, to: row.ownerId, by: u.id });
      await syncFollowUp(tx, id, u.id);
    }
    return row;
  });
  if (def.key === 'leads') await leadChanged(previous, updated, u);
  res.json({ data: redact(def, u, updated) });
}));

/** File entity type used for each resource, so files go with a permanently deleted record. */
const FILE_ENTITY: Record<string, string> = {
  clients: 'client', leads: 'lead', projects: 'project', tasks: 'task', 'content-items': 'content_item', employees: 'employee', invoices: 'invoice', expenses: 'expense',
  research: 'research', suppliers: 'supplier', 'marketing-plans': 'marketing_plan', 'social-profiles': 'social_profile', proposals: 'proposal', journals: 'journal', cheques: 'cheque',
  packages: 'package',
};

/**
 * Extra rules checked before a delete. Returning a message blocks the delete
 * with that explanation — e.g. posted accounting records are reversed, never
 * erased, so the ledger always balances.
 */
type DeleteRule = (tx: any, row: Record<string, any>, u: AuthUser, permanent: boolean) => Promise<string | null>;
const DELETE_RULES: Record<string, DeleteRule> = {
  users: async (tx, row, u) => {
    if (row.id === u.id) return 'You cannot delete your own account.';
    const isAdmin = await tx.rolePermission.findFirst({ where: { roleId: row.roleId, permission: '*' } });
    const others = await tx.user.count({ where: { active: true, id: { not: row.id }, role: { permissions: { some: { permission: '*' } } } } });
    return isAdmin && !others ? 'This is the last active administrator — create another administrator first.' : null;
  },
  roles: async (tx, row) => (row.isSystem ? 'Built-in roles cannot be deleted (you can edit their permissions).' : (await tx.user.count({ where: { roleId: row.id } })) ? 'Move the users in this role to another role first.' : null),
  journals: async () => 'Posted journals are never deleted — post a reversing journal instead.',
  payslips: async () => 'Posted payslips are reversed through payroll, not deleted, so the ledger stays correct.',
  'team-payments': async () => 'Payment advices are cancelled from Team Payments so the related fees and ledger stay correct.',
  invoices: async (_tx, row) => (row.status === 'DRAFT' || row.status === 'PRO_FORMA' ? null : 'Issued invoices are voided, not deleted (open the invoice → Void). This keeps the ledger and receipts correct.'),
  expenses: async (_tx, row) => (row.journalId ? 'This expense is posted to the ledger — reject or reverse it instead of deleting.' : null),
  cheques: async (_tx, row) => (row.journalId ? 'This cheque is posted to the ledger — cancel or bounce it instead of deleting.' : null),
  'team-fees': async (_tx, row) => (row.journalId ? 'This fee is posted to the ledger — it cannot be deleted.' : null),
  'billing-schedules': async (tx, row) => ((await tx.invoice.count({ where: { billingItem: { scheduleId: row.id } } })) ? 'Invoices were already raised from this schedule — void them first.' : null),
  'financial-periods': async (_tx, row) => (row.status === 'closed' ? 'Closed financial periods cannot be deleted.' : null),
  accounts: async (tx, row, _u, permanent) => (permanent && (await tx.journalLine.count({ where: { accountId: row.id } })) ? 'This account has ledger entries — keep it deactivated instead.' : null),
  clients: async (tx, row, _u, permanent) => {
    if (!permanent) return null;
    // Draft invoices are deleted with the client; issued, paid or voided invoices and ledger journals are tax/accounting records.
    const [inv, jnl] = await Promise.all([tx.invoice.count({ where: { clientId: row.id, status: { notIn: ['DRAFT', 'PRO_FORMA'] } } }), tx.journal.count({ where: { clientId: row.id } })]);
    return inv || jnl ? `This client has ${inv} issued/paid/voided invoice(s) and ${jnl} ledger journal(s). Those are accounting and tax records and are never erased, so this client cannot be deleted permanently — move it to the recycle bin instead (it disappears from every list).` : null;
  },
};

/** Sign a set of users out everywhere and disable them. */
async function disableUsers(tx: any, ids: number[]) {
  if (!ids.length) return;
  await tx.user.updateMany({ where: { id: { in: ids } }, data: { active: false, sessionVersion: { increment: 1 } } });
  await tx.refreshToken.updateMany({ where: { userId: { in: ids }, revokedAt: null }, data: { revokedAt: new Date() } });
}

/**
 * Connected records handled automatically.
 *  - archive: runs when a record goes to the recycle bin; what it returns is stored in the
 *    audit entry so that restore can undo exactly that (e.g. re-enable the same portal users).
 *  - restore: undoes the archive side effects.
 *  - purge: runs just before a permanent delete and removes the record's own activity
 *    (calls, emails, trials …) that the database would otherwise leave orphaned or block on.
 * Everything else follows the database rules: dependent details cascade, optional links are cleared.
 * Returned `userIds` are signed out of the in-memory session cache after the transaction.
 */
type Effects = { removed?: string[]; disabledUsers?: number[]; previousStatus?: string };
const CONNECTED: Record<string, {
  archive?: (tx: any, row: Record<string, any>) => Promise<Effects>;
  restore?: (tx: any, row: Record<string, any>, archived: Effects) => Promise<void>;
  purge?: (tx: any, row: Record<string, any>) => Promise<Effects>;
}> = {
  clients: {
    // Portal logins of a binned or deleted client stop working at once.
    archive: async (tx, row) => {
      const users = (await tx.user.findMany({ where: { clientId: row.id, kind: 'CLIENT', active: true }, select: { id: true } })).map((x: { id: number }) => x.id);
      await disableUsers(tx, users);
      return { disabledUsers: users, removed: users.length ? [`${users.length} client portal login(s) disabled`] : [] };
    },
    restore: async (tx, _row, archived) => {
      if (archived.disabledUsers?.length) await tx.user.updateMany({ where: { id: { in: archived.disabledUsers } }, data: { active: true } });
    },
    purge: async (tx, row) => {
      const users = (await tx.user.findMany({ where: { clientId: row.id, kind: 'CLIENT' }, select: { id: true } })).map((x: { id: number }) => x.id);
      await disableUsers(tx, users);
      const drafts = await tx.invoice.deleteMany({ where: { clientId: row.id, status: { in: ['DRAFT', 'PRO_FORMA'] } } }); // items cascade
      const removed = [...(users.length ? [`${users.length} client portal login(s) disabled`] : []), ...(drafts.count ? [`${drafts.count} draft invoice(s)`] : [])];
      return { disabledUsers: users, removed };
    },
  },
  leads: {
    purge: async (tx, row) => {
      const removed: string[] = [];
      const trials = await tx.trialEnrollment.findMany({ where: { leadId: row.id }, select: { id: true } });
      if (trials.length) {
        await tx.fileObject.updateMany({ where: { entityType: 'trial', entityId: { in: trials.map((x: { id: number }) => x.id) }, deletedAt: null }, data: { deletedAt: new Date() } });
        await tx.trialEnrollment.deleteMany({ where: { leadId: row.id } }); // milestones cascade
        removed.push(`${trials.length} trial record(s)`);
      }
      const emails = await tx.leadEmailActivity.findMany({ where: { leadId: row.id }, select: { id: true } });
      if (emails.length) {
        await tx.fileObject.updateMany({ where: { entityType: 'email_activity', entityId: { in: emails.map((x: { id: number }) => x.id) }, deletedAt: null }, data: { deletedAt: new Date() } });
        await tx.leadEmailActivity.deleteMany({ where: { leadId: row.id } });
        removed.push(`${emails.length} email record(s)`);
      }
      const sent = await tx.leadCommunication.deleteMany({ where: { leadId: row.id } });
      if (sent.count) removed.push(`${sent.count} WhatsApp / contact form record(s)`);
      const calls = await tx.salesCall.deleteMany({ where: { leadId: row.id } });
      if (calls.count) removed.push(`${calls.count} call record(s)`);
      // Meetings that belong only to this lead go with it; meetings shared with a client stay.
      const meetings = await tx.meeting.deleteMany({ where: { leadId: row.id, clientId: null } });
      if (meetings.count) removed.push(`${meetings.count} meeting(s)`);
      return { removed };
    },
  },
  packages: {
    // Campaign links point at the package by id only (no FK), so remove them with it.
    purge: async (tx, row) => {
      const links = await tx.campaignPackage.deleteMany({ where: { packageId: row.id } });
      return { removed: links.count ? [`unlinked from ${links.count} campaign(s)`] : [] };
    },
  },
  'sales-campaigns': {
    // Trials belong to the campaign and go with it; leads are customer records and are only unlinked.
    purge: async (tx, row) => {
      const trials = (await tx.trialEnrollment.findMany({ where: { campaignId: row.id }, select: { id: true } })).map((x: { id: number }) => x.id);
      if (trials.length) {
        await tx.fileObject.updateMany({ where: { entityType: 'trial', entityId: { in: trials } , deletedAt: null }, data: { deletedAt: new Date() } });
        await tx.trialEnrollment.deleteMany({ where: { campaignId: row.id } });
      }
      const leads = await tx.lead.count({ where: { campaignId: row.id } });
      return { removed: [...(trials.length ? [`${trials.length} trial record(s)`] : []), ...(leads ? [`${leads} lead(s) kept and unlinked from the campaign`] : [])] };
    },
  },
  projects: {
    purge: async (tx, row) => {
      // Tasks cascade in the database; their files and timeline entries go too.
      const tasks = (await tx.task.findMany({ where: { projectId: row.id }, select: { id: true } })).map((x: { id: number }) => x.id);
      if (tasks.length) {
        await tx.fileObject.updateMany({ where: { entityType: 'task', entityId: { in: tasks }, deletedAt: null }, data: { deletedAt: new Date() } });
        await tx.activity.deleteMany({ where: { entityType: 'task', entityId: { in: tasks } } });
      }
      return { removed: tasks.length ? [`${tasks.length} task(s)`] : [] };
    },
  },
};

resourcesRouter.delete('/r/:resource/:id', route(async (req, res) => {
  const u = currentUser(req);
  const def = resourceDef(req.params.resource);
  const permanent = req.query.permanent === 'true';
  const adminDelete = can(u, 'admin.delete');
  const perm = def.permissions.delete;
  const allowed = (perm && !def.readOnly && can(u, perm)) || adminDelete;
  if (!allowed) throw forbidden(perm ? 'You do not have permission to delete this.' : 'Only an administrator can delete these records.');
  if (permanent && !adminDelete) throw forbidden('Only an administrator can delete records permanently.');
  const id = intParam(req.params.id);
  const idField = def.model === 'employeePrivate' ? 'employeeId' : 'id';
  const soft = !!def.softDelete && !permanent;
  let effects: Effects = {};
  try {
  await prisma.$transaction(async (tx) => {
    const t = (tx as unknown as Record<string, any>)[def.model];
    const before = await t.findFirst({ where: { AND: [{ [idField]: id }, adminDelete ? {} : scopeWhere(def, u, perm!)] } });
    if (!before) throw notFound();
    const blocked = await DELETE_RULES[def.key]?.(tx, before, u, !soft);
    if (blocked) throw unprocessable(blocked);
    const already = (def.softDelete === 'archived' && before.archived) || (def.softDelete === 'active' && before.active === false) || (def.softDelete === 'statusArchived' && before.status === 'Archived');
    if (soft && !already) effects = (await CONNECTED[def.key]?.archive?.(tx, before)) ?? {};
    if (soft && def.softDelete === 'archived') await t.update({ where: { id }, data: { archived: true } });
    else if (soft && def.softDelete === 'active') await t.update({ where: { id }, data: { active: false } });
    else if (soft && def.softDelete === 'status') await t.update({ where: { id }, data: { status: 'Inactive' } });
    else if (soft && def.softDelete === 'statusArchived') {
      if (!already) effects = { ...effects, previousStatus: before.status };
      await t.update({ where: { id }, data: { status: 'Archived' } });
    }
    else {
      effects = (await CONNECTED[def.key]?.purge?.(tx, before)) ?? {};
      try {
        // Related rows follow the database rules: dependent details are removed, optional links are cleared,
        // and anything that must not be orphaned (e.g. a client's invoices) blocks the delete.
        await t.delete({ where: { [idField]: id } });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && (e.code === 'P2003' || e.code === 'P2014')) {
          if (def.key === 'users') throw new UserHasHistory();
          throw unprocessable(`This ${def.label.toLowerCase()} is still used by other records (for example invoices, journals or history) and cannot be removed permanently.${def.softDelete ? ' Archive it instead — it stays out of lists but keeps its history.' : ''}`);
        }
        throw e;
      }
      const entity = FILE_ENTITY[def.key];
      if (entity) {
        // The record's files, timeline and notifications go with it (the audit log keeps a copy).
        await tx.fileObject.updateMany({ where: { entityType: entity, entityId: id, deletedAt: null }, data: { deletedAt: new Date() } });
        await tx.activity.deleteMany({ where: { entityType: entity, entityId: id } });
        await tx.notification.deleteMany({ where: { entityType: entity, entityId: id } });
      }
    }
    // A disabled user is signed out everywhere at once (a deleted one has no sessions left).
    if (def.key === 'users' && soft) {
      await tx.user.update({ where: { id }, data: { sessionVersion: { increment: 1 } } });
      await tx.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    }
    await audit(tx, u.id, `${def.key}.${soft ? 'archived' : 'deleted'}`, def.key, id, { snapshot: stripSecrets(before), permanent: !soft, ...effects }, req.ip);
  });
  } catch (e) {
    if (!(e instanceof UserHasHistory)) throw e;
    await anonymizeUser(id, u.id, req.ip);
  }
  if (def.key === 'users') invalidatePrincipal(id);
  for (const uid of effects.disabledUsers ?? []) invalidatePrincipal(uid);
  res.status(204).end();
}));

/** Thrown when a user cannot be hard-deleted because their work history references them. */
class UserHasHistory extends Error {}

/**
 * "Delete" for a user who has work history (time entries, timesheets, payroll, invoices …):
 * the person is removed — login, name, email, MFA, avatar, preferences and sessions — while the
 * history they created stays in the books under "Deleted user #id", so totals and audits still add up.
 */
async function anonymizeUser(id: number, actorId: number, ip?: string) {
  await prisma.$transaction(async (tx) => {
    const before = await tx.user.findUniqueOrThrow({ where: { id } });
    await tx.refreshToken.deleteMany({ where: { userId: id } });
    await tx.userPreference.deleteMany({ where: { userId: id } });
    await tx.user.update({
      where: { id },
      data: {
        name: `Deleted user #${id}`, email: `deleted-${id}-${Date.now()}@deleted.invalid`, passwordHash: `!${crypto.randomUUID()}`, mustResetPassword: false,
        active: false, mfaEnabled: false, mfaSecret: null, avatarFileId: null, clientId: null, managerId: null, emailVerifiedAt: null, lastLoginAt: null, sessionVersion: { increment: 1 },
      },
    });
    await tx.user.updateMany({ where: { managerId: id }, data: { managerId: null } });
    await audit(tx, actorId, 'users.deleted', 'users', id, { snapshot: stripSecrets(before), permanent: true, anonymized: true, removed: ['personal details and login removed; work history kept as "Deleted user"'] }, ip);
  });
}

/** Keep secrets (password hashes, tokens) out of the delete snapshot stored in the activity log. */
const stripSecrets = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([k]) => !/password|token|secret|otp/i.test(k)));

/** Undo an archive / deactivation. */
resourcesRouter.post('/r/:resource/:id/restore', route(async (req, res) => {
  const u = currentUser(req);
  const def = resourceDef(req.params.resource);
  if (!def.softDelete || def.softDelete === 'status') throw badRequest('These records cannot be restored.');
  const adminDelete = can(u, 'admin.delete');
  if (!adminDelete && !(def.permissions.delete && can(u, def.permissions.delete))) throw forbidden();
  const id = intParam(req.params.id);
  await prisma.$transaction(async (tx) => {
    const t = (tx as unknown as Record<string, any>)[def.model];
    const before = await t.findFirst({ where: { AND: [{ id }, adminDelete ? {} : scopeWhere(def, u, def.permissions.delete!)] } });
    if (!before) throw notFound();
    // The latest archive entry says what the archive switched off (e.g. portal logins, the previous status).
    const last = await tx.auditLog.findFirst({ where: { entityType: def.key, entityId: String(id), action: `${def.key}.archived` }, orderBy: { createdAt: 'desc' } });
    const archived = (last?.details ?? {}) as Effects;
    await t.update({ where: { id }, data: def.softDelete === 'archived' ? { archived: false } : def.softDelete === 'statusArchived' ? { status: archived.previousStatus && archived.previousStatus !== 'Archived' ? archived.previousStatus : 'Ended' } : { active: true } });
    await CONNECTED[def.key]?.restore?.(tx, before, archived);
    await audit(tx, u.id, `${def.key}.restored`, def.key, id, null, req.ip);
  });
  res.json({ ok: true });
}));

const LABEL_FIELD: Record<string, string> = { users: 'name', employees: 'name', accounts: 'name', invoices: 'number', journals: 'number', 'pipeline-stages': 'name', 'marketing-plans': 'month', 'content-items': 'title', tasks: 'title', 'project-risks': 'title', folders: 'title', courses: 'title', policies: 'title', holidays: 'name', 'ad-campaigns': 'name', 'tax-rates': 'name' };

resourcesRouter.get('/lookup/:resource', route(async (req, res) => {
  const u = currentUser(req);
  const def = resourceDef(req.params.resource);
  const label = LABEL_FIELD[def.key] ?? (def.fields.find((f) => f.name === 'name') ? 'name' : def.fields.find((f) => f.name === 'title') ? 'title' : 'id');
  const q = String(req.query.q ?? '').slice(0, 80);
  const idsParam = String(req.query.ids ?? '').split(',').map(Number).filter((n) => n > 0).slice(0, 100);
  // Staff can pick colleagues for assignment without admin rights; only id/name are returned.
  const where: Record<string, unknown>[] = def.key === 'users' && u.kind !== 'CLIENT' ? [{ active: true, kind: { not: 'CLIENT' } }] : [scopeWhere(def, u), softDeleteWhere(def, false)];
  if (q && label !== 'id') where.push({ [label]: { contains: q } });
  if (idsParam.length) where.push({ id: { in: idsParam } });
  const rows = await delegate(def).findMany({ where: { AND: where }, select: { id: true, [label]: true }, orderBy: { [label]: 'asc' }, take: 50 });
  res.json({ data: rows.map((r: Record<string, unknown>) => ({ id: r.id, label: String(r[label] ?? r.id) })) });
}));

/* ───────────────────────── Recycle bin ─────────────────────────
 * Records moved to the bin are archived (or deactivated) rows; they keep
 * their history and can be restored or deleted forever from here.
 */
const BIN_LABEL_FIELDS = ['name', 'title', 'companyName', 'subject', 'number', 'referenceNo', 'month'];
const binResources = () => Object.values(RESOURCE_MAP).filter((d) => d.softDelete === 'archived' || d.softDelete === 'active' || d.softDelete === 'statusArchived');
const binLabel = (def: ResourceDef, row: Record<string, any>) => {
  const f = LABEL_FIELD[def.key] ?? BIN_LABEL_FIELDS.find((n) => def.fields.some((x) => x.name === n) && row[n]);
  const main = f && row[f] ? String(row[f]) : `#${row.id}`;
  return row.referenceNo && f !== 'referenceNo' ? `${main} (${row.referenceNo})` : main;
};

resourcesRouter.get('/recycle-bin', route(async (req, res) => {
  const u = currentUser(req);
  if (!can(u, 'admin.delete')) throw forbidden('Only an administrator can open the recycle bin.');
  const data = await Promise.all(binResources().map(async (def) => {
    const t = (prisma as unknown as Record<string, any>)[def.model];
    return { key: def.key, label: def.label, plural: def.plural, count: await t.count({ where: softDeleteWhere(def, 'only') }) };
  }));
  res.json({ data: data.filter((d) => d.count > 0), total: data.reduce((n, d) => n + d.count, 0) });
}));

resourcesRouter.get('/recycle-bin/:resource', route(async (req, res) => {
  const u = currentUser(req);
  if (!can(u, 'admin.delete')) throw forbidden('Only an administrator can open the recycle bin.');
  const def = resourceDef(req.params.resource);
  if (!binResources().includes(def)) throw badRequest('This section has no recycle bin.');
  const q = pageQuery.parse(req.query);
  const t = (prisma as unknown as Record<string, any>)[def.model];
  const where = softDeleteWhere(def, 'only');
  const [rows, total] = await Promise.all([t.findMany({ where, orderBy: { id: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }), t.count({ where })]);
  // Who moved each record to the bin, and when (latest archive entry in the audit log).
  const logs = rows.length ? await prisma.auditLog.findMany({ where: { entityType: def.key, action: `${def.key}.archived`, entityId: { in: rows.map((r: any) => String(r.id)) } }, orderBy: { createdAt: 'desc' }, include: { user: { select: { name: true } } } }) : [];
  const data = rows.map((r: any) => {
    const log = logs.find((l) => l.entityId === String(r.id));
    return { id: r.id, label: binLabel(def, r), deletedAt: log?.createdAt ?? r.updatedAt ?? null, deletedBy: log?.user?.name ?? null };
  });
  res.json(paged(data, total, q.page, q.pageSize));
}));
