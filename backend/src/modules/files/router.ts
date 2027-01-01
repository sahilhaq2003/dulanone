/**
 * Private file storage. Files are never served from a public directory: every
 * download re-checks that the user can see the record the file belongs to.
 * Uploads are size-limited, magic-byte sniffed, renamed to random keys and
 * hashed. Local disk by default; S3-compatible storage optional.
 */
import { Router } from 'express';
import multer from 'multer';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { prisma, route, intParam, notFound, forbidden, badRequest } from '../../lib/core.js';
import { sha256, randomToken, sniffUpload, safeFilename } from '../../lib/security.js';
import { audit, notify } from '../../lib/services.js';
import { AuthUser, currentUser, can } from '../../middleware/auth.js';
import { resourceDef, scopeWhere } from '../resources/router.js';
import { canAccessTrial } from '../campaigns/service.js';
import { canAccessCampaignProposal } from '../campaigns/router.js';
import { canAccessSalesCall } from '../pipeline/router.js';
import { canAccessResearchFile, canAccessResearchDocument } from '../research/router.js';
import { canAccessSubscriptionFile } from '../crm/serviceCycles.js';
import { callEvidenceLocked, validateFollowUpCall, TX_OPTIONS } from '../sales/service.js';

// ------------------------------------------------------------------ storage driver
export interface Storage { put(key: string, data: Buffer, mime: string): Promise<void>; get(key: string): Promise<Buffer>; }
const local: Storage = {
  async put(key, data) {
    const p = path.resolve(env.STORAGE_DIR, key);
    if (!p.startsWith(path.resolve(env.STORAGE_DIR))) throw badRequest('Invalid storage key.');
    await fs.mkdir(path.dirname(p), { recursive: true, mode: 0o700 });
    await fs.writeFile(p, data, { mode: 0o600 });
  },
  async get(key) {
    const p = path.resolve(env.STORAGE_DIR, key);
    if (!p.startsWith(path.resolve(env.STORAGE_DIR))) throw notFound();
    return fs.readFile(p);
  },
};
let s3: Storage | null = null;
async function s3Storage(): Promise<Storage> {
  if (s3) return s3;
  // Optional dependency: npm install @aws-sdk/client-s3 when STORAGE_DRIVER=s3.
  const mod = '@aws-sdk/client-s3';
  const { S3Client, PutObjectCommand, GetObjectCommand } = await import(mod);
  const client = new S3Client({ region: env.S3_REGION, endpoint: env.S3_ENDPOINT, forcePathStyle: !!env.S3_ENDPOINT, credentials: { accessKeyId: env.S3_ACCESS_KEY_ID!, secretAccessKey: env.S3_SECRET_ACCESS_KEY! } });
  s3 = {
    async put(key, data, mime) { await client.send(new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: key, Body: data, ContentType: mime, ServerSideEncryption: 'AES256' })); },
    async get(key) { const r = await client.send(new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: key })); return Buffer.from(await r.Body.transformToByteArray()); },
  };
  return s3;
}
export const storage = async (driver = env.STORAGE_DRIVER): Promise<Storage> => (driver === 's3' ? s3Storage() : local);

// ------------------------------------------------------------------ authorization
const ENTITY_RESOURCE: Record<string, string> = {
  client: 'clients', lead: 'leads', proposal: 'proposals', project: 'projects', task: 'tasks', content_item: 'content-items', employee: 'employees',
  journal: 'journals', invoice: 'invoices', expense: 'expenses', research: 'research', supplier: 'suppliers', marketing_plan: 'marketing-plans', social_profile: 'social-profiles',
  // Package documents: anyone who can view the catalogue downloads; package managers upload.
  package: 'packages',
};

/**
 * Read access to a package (its brochure PDF and documents): catalogue access, or campaign access
 * when the package is offered in a live campaign (campaign pages already show its details).
 */
export async function canViewPackage(u: AuthUser, packageId: number): Promise<boolean> {
  if (u.kind === 'CLIENT') return false;
  if (can(u, 'services.view')) return true;
  if (!can(u, 'campaigns.view')) return false;
  return (await prisma.campaignPackage.count({ where: { packageId, campaign: { status: { not: 'Archived' } } } })) > 0;
}

/** Files assigned to a single user (Documents page → My documents). entityId is the user's id. */
export const USER_DOCUMENT = 'user_document';
const isSuperAdmin = (u: AuthUser) => u.isAdmin && u.kind !== 'CLIENT';

/** User ids a folder is assigned to (folders.memberIds). */
const memberList = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => Number.isInteger(x)) : []);
async function folderMembers(folderId: number): Promise<number[]> {
  const f = await prisma.folder.findUnique({ where: { id: folderId }, select: { memberIds: true, status: true } });
  return f && f.status !== 'Trashed' ? memberList(f.memberIds) : [];
}

export async function canAccessEntity(u: AuthUser, entityType: string, entityId: number | null, write = false): Promise<boolean> {
  if (entityType === 'package' && !write) return !!entityId && canViewPackage(u, entityId);
  if (entityType === 'user_avatar') return u.kind !== 'CLIENT' || entityId === u.id;
  // Company folders: super admins see them all; a folder assigned to users is theirs to use too.
  if (entityType === 'orphan') return isSuperAdmin(u);
  if (entityType === 'folder') return isSuperAdmin(u) || (!!entityId && u.kind !== 'CLIENT' && (await folderMembers(entityId)).includes(u.id));
  // Documents assigned to one user: super admins manage them; the assignee views them.
  if (entityType === USER_DOCUMENT) return isSuperAdmin(u) || (!write && u.kind !== 'CLIENT' && entityId === u.id);
  if (entityType === 'cheque') return can(u, 'finance.cheques.manage');
  // Service cycle agreements (client profile → Services).
  if (entityType === 'subscription') return !!entityId && canAccessSubscriptionFile(u, entityId, write);
  // Sales call evidence: call duration screenshots and recordings.
  if (entityType === 'sales_call') return !!entityId && canAccessSalesCall(u, entityId, write);
  // Campaign package proposals (Packages & scripts tab).
  if (entityType === 'campaign_proposal') return !!entityId && canAccessCampaignProposal(u, entityId, write);
  // 14-day trial: signed agreement, payment proof, reports and closure evidence.
  if (entityType === 'trial') return !!entityId && canAccessTrial(u, entityId, write);
  // Research documents: uploader and super admins manage; the assignee views.
  if (entityType === 'research_document') return !!entityId && canAccessResearchDocument(u, entityId, write);
  // Lead research attachments and email evidence (screenshots, .eml, PDFs).
  if (entityType === 'lead_research' || entityType === 'email_activity') return !!entityId && canAccessResearchFile(u, entityType, entityId, write);
  // Logos and images used by the invoice template (System Settings → Invoice template).
  if (entityType === 'invoice_template') return write ? can(u, 'admin.settings') : can(u, 'admin.settings') || can(u, 'finance.view');
  if (entityType === 'approval') {
    if (!entityId) return false;
    const r = await prisma.approvalRequest.findUnique({ where: { id: entityId }, include: { steps: true } });
    return !!r && (r.requestedById === u.id || r.steps.some((s) => s.assigneeId === u.id || s.roleKey === u.roleKey) || (u.isAdmin && u.kind !== 'CLIENT'));
  }
  if (entityType === 'chat_message') {
    if (!entityId) return false;
    const m = await prisma.chatMessage.findUnique({ where: { id: entityId }, select: { thread: { select: { members: { where: { userId: u.id } } } } } });
    return !!m?.thread.members.length;
  }
  const key = ENTITY_RESOURCE[entityType];
  if (!key || !entityId) return false;
  const def = resourceDef(key);
  const perm = write ? def.permissions.edit ?? def.permissions.view : def.permissions.view;
  if (!can(u, perm)) return false;
  const d = (prisma as unknown as Record<string, any>)[def.model];
  return !!(await d.findFirst({ where: { AND: [{ id: entityId }, scopeWhere(def, u, perm)] }, select: { id: true } }));
}

// ------------------------------------------------------------------ routes
export const filesRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 10 } });

/** Record types that may hold HTML files (package proposals). */
const HTML_ENTITIES = new Set(['campaign_proposal']);

export async function saveFile(u: AuthUser, file: { buffer: Buffer; originalname: string }, entityType: string, entityId: number | null, opts: { folderId?: number | null; visibility?: string } = {}) {
  const filename = safeFilename(file.originalname);
  const mime = sniffUpload(file.buffer, filename, { allowHtml: HTML_ENTITIES.has(entityType) });
  if (!mime) throw badRequest(`"${filename}" is not an allowed file type (images, PDF, MP4/WebM video, MP3/M4A/WAV/OGG audio, Office documents, CSV/TXT).`);
  const key = `${entityType}/${new Date().toISOString().slice(0, 7)}/${randomToken(24)}`;
  await (await storage()).put(key, file.buffer, mime);
  return prisma.fileObject.create({ data: { entityType, entityId, folderId: opts.folderId ?? null, filename, storageKey: key, storage: env.STORAGE_DRIVER, mime, sizeBytes: file.buffer.length, sha256: sha256(file.buffer), visibility: opts.visibility ?? 'internal', uploadedById: u.id } });
}

filesRouter.post('/', upload.array('files', 10), route(async (req, res) => {
  const u = currentUser(req);
  const body = z.object({ entityType: z.string().regex(/^[a-z_]+$/), entityId: z.coerce.number().int().positive().optional(), folderId: z.coerce.number().int().positive().optional() }).parse(req.body);
  if (!(await canAccessEntity(u, body.entityType, body.entityId ?? null, true))) throw forbidden('You cannot attach files to this record.');
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!files.length) throw badRequest('Choose at least one file.');
  const saved = [];
  // Call evidence: a screenshot of the call log, or a recording.
  if (body.entityType === 'sales_call' && files.some((f) => !/^(image|audio|video)\//.test(sniffUpload(f.buffer, safeFilename(f.originalname), {}) ?? ''))) throw badRequest('Attach the call screenshot as an image (PNG, JPG or WebP).');
  for (const f of files) saved.push(await saveFile(u, f, body.entityType, body.entityId ?? null, { folderId: body.folderId, visibility: u.kind === 'CLIENT' ? 'client' : 'internal' }));
  await audit(prisma, u.id, 'file.uploaded', body.entityType, body.entityId ?? null, { files: saved.map((s) => ({ id: s.id, name: s.filename, size: s.sizeBytes })) }, req.ip);
  if (body.entityType === 'sales_call' && body.entityId) await prisma.$transaction((tx) => validateFollowUpCall(tx, body.entityId!), TX_OPTIONS);
  if (body.entityType === USER_DOCUMENT && body.entityId) await notifyAssigned(u, body.entityId, saved.map((s) => s.filename));
  res.status(201).json({ data: saved.map(({ storageKey: _k, ...rest }) => rest) });
}));

filesRouter.get('/', route(async (req, res) => {
  const u = currentUser(req);
  const q = z.object({ entityType: z.string(), entityId: z.coerce.number().int().optional(), folderId: z.coerce.number().int().optional() }).parse(req.query);
  if (!(await canAccessEntity(u, q.entityType, q.entityId ?? null))) throw forbidden();
  const rows = await prisma.fileObject.findMany({
    where: { entityType: q.entityType, entityId: q.entityId, folderId: q.folderId, deletedAt: null, ...(u.kind === 'CLIENT' ? { visibility: { in: ['client', 'shared'] } } : {}) },
    select: { id: true, filename: true, mime: true, sizeBytes: true, createdAt: true, visibility: true, uploadedBy: { select: { id: true, name: true } } }, orderBy: { createdAt: 'desc' },
  });
  res.json({ data: rows });
}));

// ------------------------------------------------------------------ assigned folders
/** Folders: super admins get every folder (with its users); everyone else gets the folders assigned to them. */
filesRouter.get('/folders', route(async (req, res) => {
  const u = currentUser(req);
  if (u.kind === 'CLIENT') throw forbidden();
  const admin = isSuperAdmin(u);
  const rows = await prisma.folder.findMany({ where: { status: { not: 'Trashed' } }, select: { id: true, title: true, parentId: true, scope: true, memberIds: true, createdAt: true }, orderBy: { title: 'asc' } });
  const list = rows.map((f) => ({ ...f, memberIds: memberList(f.memberIds) })).filter((f) => admin || f.memberIds.includes(u.id));
  const ids = [...new Set(list.flatMap((f) => f.memberIds))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const byId = new Map(users.map((x) => [x.id, x]));
  res.json({ data: list.map((f) => ({ ...f, members: f.memberIds.map((id) => byId.get(id)).filter(Boolean) })), isAdmin: admin });
}));

const folderBody = z.object({ title: z.string().trim().min(1).max(190), parentId: z.number().int().positive().nullish(), memberIds: z.array(z.number().int().positive()).max(200).default([]) });

async function staffIds(ids: number[]) {
  const ok = await prisma.user.findMany({ where: { id: { in: [...new Set(ids)] }, kind: { not: 'CLIENT' } }, select: { id: true } });
  return ok.map((x) => x.id);
}

async function notifyFolder(u: AuthUser, folder: { id: number; title: string }, userIds: number[]) {
  const to = userIds.filter((id) => id !== u.id);
  if (!to.length) return;
  await notify({ userIds: to, type: 'documents.folder_assigned', title: `Folder shared with you: ${folder.title}`, body: `${u.name} gave you access to the folder "${folder.title}". Open Documents to use it.`, entityType: 'folder', entityId: folder.id, link: '/documents' });
}

filesRouter.post('/folders', route(async (req, res) => {
  const u = currentUser(req);
  if (!isSuperAdmin(u)) throw forbidden('Only a super administrator can create folders.');
  const b = folderBody.parse(req.body);
  const memberIds = await staffIds(b.memberIds);
  const folder = await prisma.folder.create({ data: { title: b.title, parentId: b.parentId ?? null, scope: memberIds.length ? 'Private' : 'Company', memberIds } });
  await audit(prisma, u.id, 'folder.created', 'folder', folder.id, { title: folder.title, memberIds }, req.ip);
  await notifyFolder(u, folder, memberIds);
  res.status(201).json({ data: folder });
}));

filesRouter.patch('/folders/:id', route(async (req, res) => {
  const u = currentUser(req);
  if (!isSuperAdmin(u)) throw forbidden('Only a super administrator can change folders.');
  const id = intParam(req.params.id);
  const before = await prisma.folder.findUnique({ where: { id } });
  if (!before) throw notFound();
  const b = folderBody.partial().parse(req.body);
  const memberIds = b.memberIds ? await staffIds(b.memberIds) : undefined;
  const folder = await prisma.folder.update({ where: { id }, data: { ...(b.title ? { title: b.title } : {}), ...(memberIds ? { memberIds, scope: memberIds.length ? 'Private' : 'Company' } : {}) } });
  if (memberIds) {
    const old = memberList(before.memberIds);
    await audit(prisma, u.id, 'folder.members_changed', 'folder', id, { before: old, after: memberIds }, req.ip);
    await notifyFolder(u, folder, memberIds.filter((x) => !old.includes(x)));
  }
  res.json({ data: folder });
}));

filesRouter.delete('/folders/:id', route(async (req, res) => {
  const u = currentUser(req);
  if (!isSuperAdmin(u)) throw forbidden('Only a super administrator can delete folders.');
  const id = intParam(req.params.id);
  const f = await prisma.folder.update({ where: { id }, data: { status: 'Trashed' } }).catch(() => { throw notFound(); });
  await audit(prisma, u.id, 'folder.trashed', 'folder', id, { title: f.title }, req.ip);
  res.status(204).end();
}));

/** Assigned documents: super admins see every assignment (optionally one user's); everyone else sees their own. */
filesRouter.get('/user-documents', route(async (req, res) => {
  const u = currentUser(req);
  if (u.kind === 'CLIENT') throw forbidden();
  const q = z.object({ userId: z.coerce.number().int().positive().optional() }).parse(req.query);
  const admin = isSuperAdmin(u);
  const userId = admin ? q.userId : u.id;
  const rows = await prisma.fileObject.findMany({
    where: { entityType: USER_DOCUMENT, deletedAt: null, ...(userId ? { entityId: userId } : {}) },
    select: { id: true, entityId: true, filename: true, mime: true, sizeBytes: true, createdAt: true, uploadedBy: { select: { id: true, name: true } } },
    orderBy: { createdAt: 'desc' }, take: 500,
  });
  const ids = [...new Set(rows.map((r) => r.entityId).filter((x): x is number => !!x))];
  const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [];
  const byId = new Map(users.map((x) => [x.id, x]));
  res.json({ data: rows.map((r) => ({ ...r, assignedTo: r.entityId ? byId.get(r.entityId) ?? null : null })), isAdmin: admin });
}));

/**
 * Assign a document to a user (super admins). An assigned document moves to the new user;
 * a company folder document is copied, so the folder keeps its original.
 */
filesRouter.post('/:id/assign', route(async (req, res) => {
  const u = currentUser(req);
  if (!isSuperAdmin(u)) throw forbidden('Only a super administrator can assign documents.');
  const { userId } = z.object({ userId: z.coerce.number().int().positive() }).parse(req.body);
  const f = await prisma.fileObject.findUnique({ where: { id: intParam(req.params.id) } });
  if (!f || f.deletedAt) throw notFound();
  const target = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, kind: true } });
  if (!target || target.kind === 'CLIENT') throw badRequest('Choose a staff user.');
  let saved;
  if (f.entityType === USER_DOCUMENT) {
    saved = await prisma.fileObject.update({ where: { id: f.id }, data: { entityId: userId } });
  } else if (f.entityType === 'folder' || f.entityType === 'orphan') {
    let data: Buffer;
    try { data = await (await storage(f.storage === 's3' ? 's3' : 'local')).get(f.storageKey); } catch { throw notFound('File content is missing from storage.'); }
    saved = await saveFile(u, { buffer: data, originalname: f.filename }, USER_DOCUMENT, userId);
  } else throw badRequest('Only company folder documents can be assigned.');
  await audit(prisma, u.id, 'file.assigned', USER_DOCUMENT, userId, { fileId: saved.id, sourceFileId: f.id, name: saved.filename }, req.ip);
  await notifyAssigned(u, userId, [saved.filename]);
  res.json({ data: { id: saved.id } });
}));

async function notifyAssigned(u: AuthUser, userId: number, names: string[]) {
  if (userId === u.id || !names.length) return;
  await notify({ userIds: [userId], type: 'documents.assigned', title: names.length === 1 ? `Document for you: ${names[0]}` : `${names.length} documents for you`, body: `${u.name} assigned ${names.length === 1 ? 'a document' : 'documents'} to you. Open Documents to view.`, entityType: USER_DOCUMENT, entityId: userId, link: '/documents' });
}

filesRouter.get('/:id/download', route(async (req, res) => {
  const u = currentUser(req);
  const f = await prisma.fileObject.findUnique({ where: { id: intParam(req.params.id) } });
  if (!f || f.deletedAt) throw notFound();
  if (u.kind === 'CLIENT' && !['client', 'shared'].includes(f.visibility) && f.entityType !== 'content_item') throw forbidden();
  if (!(await canAccessEntity(u, f.entityType, f.entityId))) throw forbidden();
  let data: Buffer;
  try {
    data = await (await storage(f.storage === 's3' ? 's3' : 'local')).get(f.storageKey);
  } catch {
    throw notFound(f.storage === 'legacy' ? 'This legacy file has not been copied into the new storage yet (see DATABASE_MIGRATION_GUIDE.md → Files).' : 'File content is missing from storage.');
  }
  const inline = req.query.inline === '1' && /^(image|video)\/|application\/pdf/.test(f.mime);
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Content-Length', String(data.length));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.filename)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(data);
}));

filesRouter.delete('/:id', route(async (req, res) => {
  const u = currentUser(req);
  const f = await prisma.fileObject.findUnique({ where: { id: intParam(req.params.id) } });
  if (!f || f.deletedAt) throw notFound();
  if (f.uploadedById !== u.id && !(await canAccessEntity(u, f.entityType, f.entityId, true))) throw forbidden();
  if (f.entityType === 'sales_call' && f.entityId && (await callEvidenceLocked(f.entityId))) throw badRequest('This file is the evidence of a counted call and cannot be deleted. Ask a manager to void the call if it is wrong.');
  await prisma.fileObject.update({ where: { id: f.id }, data: { deletedAt: new Date() } });
  await audit(prisma, u.id, 'file.deleted', f.entityType, f.entityId, { fileId: f.id, name: f.filename }, req.ip);
  res.status(204).end();
}));
