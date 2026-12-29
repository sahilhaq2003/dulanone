/**
 * Unauthenticated endpoints, each protected by its own secret:
 *  - client payment page (hashed, expiring, revocable invoice link) and payment proof upload;
 *  - signed short-lived media URLs for the Meta Graph API;
 *  - n8n callbacks (HMAC-signed);
 *  - Google OAuth callback (state-checked).
 * All are rate limited in app.ts.
 */
import { Router, raw } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { outstanding } from '@dulan/domain';
import { env } from '../../config/env.js';
import { prisma, route, notFound, badRequest, dec, toDec, ymd, dateOnly, logger } from '../../lib/core.js';
import { sha256, sniffUpload, safeFilename, randomToken, encrypt } from '../../lib/security.js';
import { notify, usersWithPermission, audit } from '../../lib/services.js';
import { storage } from '../files/router.js';
import { verifyMediaToken, verifySignature } from '../../integrations/index.js';

export const publicRouter = Router();

async function linkInvoice(token: string) {
  const link = await prisma.invoiceLink.findUnique({ where: { tokenHash: sha256(token) }, include: { invoice: { include: { client: { select: { name: true } }, receipts: true, items: true } } } });
  if (!link || link.revoked || link.expiresAt < new Date() || link.invoice.status === 'VOID') throw notFound('This payment link is invalid or has expired.');
  return link;
}

publicRouter.get('/public/invoices/:token', route(async (req, res) => {
  const { invoice: i } = await linkInvoice(req.params.token);
  const bank = (i.details as { bankSnapshot?: Record<string, string> } | null)?.bankSnapshot ?? {};
  res.json({ data: { number: i.number, client: i.client.name, issueDate: ymd(i.issueDate), dueDate: ymd(i.dueDate), description: i.description, items: i.items.map((x) => ({ description: x.description, quantity: x.quantity, lineTotal: x.lineTotal })), total: i.total, balance: toDec(outstanding(dec(i.total), i.receipts.map((r) => ({ amount: dec(r.amount), voided: !!r.voidJournalId })))), status: i.status, bank, company: (await prisma.setting.findUnique({ where: { key: 'company.name' } }))?.value ?? '' } });
}));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024, files: 1 } });
publicRouter.post('/public/invoices/:token/proof', upload.single('file'), route(async (req, res) => {
  const link = await linkInvoice(req.params.token);
  const b = z.object({ amount: z.string().regex(/^\d+(\.\d{1,2})?$/), paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), reference: z.string().trim().min(2).max(190), payer: z.string().trim().min(2).max(190), email: z.string().trim().email().max(254), note: z.string().max(2000).optional() }).parse(req.body);
  if (!req.file) throw badRequest('Attach the payment slip or transfer confirmation.');
  const filename = safeFilename(req.file.originalname);
  const mime = sniffUpload(req.file.buffer, filename);
  if (!mime || !/^(image\/(png|jpeg|webp)|application\/pdf)$/.test(mime)) throw badRequest('Upload a PNG, JPG, WebP or PDF file.');
  const key = `payment-proof/${new Date().toISOString().slice(0, 7)}/${randomToken(24)}`;
  await (await storage()).put(key, req.file.buffer, mime);
  let requestKey = sha256(`${link.invoiceId}|${b.reference}|${b.amount}|${b.paymentDate}`).slice(0, 64);
  let existing = await prisma.paymentSubmission.findUnique({ where: { requestKey } });
  // A rejected slip may be sent again (for example with a clearer photo); it becomes a new record.
  while (existing?.status === 'Rejected') {
    requestKey = sha256(`${requestKey}|${existing.id}`).slice(0, 64);
    existing = await prisma.paymentSubmission.findUnique({ where: { requestKey } });
  }
  if (existing) return res.status(200).json({ ok: true, message: 'We already received this payment confirmation.' });
  await prisma.$transaction(async (tx) => {
    const s = await tx.paymentSubmission.create({ data: { invoiceId: link.invoiceId, amount: b.amount, paymentDate: dateOnly(b.paymentDate), reference: b.reference, payer: b.payer, clientEmail: b.email, note: b.note, requestKey } });
    const f = await tx.fileObject.create({ data: { entityType: 'invoice', entityId: link.invoiceId, filename, storageKey: key, mime, sizeBytes: req.file!.buffer.length, sha256: sha256(req.file!.buffer), visibility: 'client' } });
    await tx.paymentSubmission.update({ where: { id: s.id }, data: { proofFileId: f.id } });
    await notify({ userIds: await usersWithPermission('finance.receipts.manage', tx), type: 'payment.submitted', title: `Payment proof received: ${link.invoice.number}`, body: `${b.payer} · LKR ${b.amount} · ref ${b.reference}`, entityType: 'invoice', entityId: link.invoiceId, link: `/finance/invoices/${link.invoiceId}` }, tx);
    await audit(tx, null, 'payment.proof_submitted', 'invoice', link.invoiceId, { submissionId: s.id, amount: b.amount }, req.ip);
  });
  res.status(201).json({ ok: true, message: 'Thank you. Our finance team will confirm the payment.' });
}));

/** Signed, expiring media URL used only by the publishing integration. */
publicRouter.get('/public/media/:token', route(async (req, res) => {
  const id = verifyMediaToken(req.params.token);
  if (!id) throw notFound();
  const f = await prisma.fileObject.findUnique({ where: { id } });
  if (!f || f.deletedAt || f.entityType !== 'content_item') throw notFound();
  const data = await (await storage(f.storage === 's3' ? 's3' : 'local')).get(f.storageKey);
  res.setHeader('Content-Type', f.mime);
  res.setHeader('Cache-Control', 'private, max-age=600');
  res.end(data);
}));

/** n8n posts AI results here. Body must be signed with N8N_WEBHOOK_SECRET and carry the generation's callback token. */
publicRouter.post('/integrations/n8n/callback', raw({ type: 'application/json', limit: '2mb' }), route(async (req, res) => {
  const body = (req.body as Buffer).toString('utf8');
  if (!verifySignature(body, req.get('x-dulan-signature'), env.N8N_WEBHOOK_SECRET)) { res.status(401).json({ error: { code: 'BAD_SIGNATURE', message: 'Invalid signature.' } }); return; }
  const p = z.object({ generationId: z.number().int().positive(), callbackToken: z.string().length(64), status: z.enum(['succeeded', 'failed', 'running']), output: z.string().max(200000).optional(), images: z.array(z.object({ url: z.string().url() })).max(8).optional(), executionId: z.string().max(120).optional(), error: z.string().max(5000).optional(), usage: z.object({ inputTokens: z.number().int().optional(), outputTokens: z.number().int().optional(), costUsd: z.number().optional() }).optional() }).parse(JSON.parse(body));
  const g = await prisma.aiGeneration.findUnique({ where: { id: p.generationId } });
  if (!g || g.callbackToken !== p.callbackToken) { res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Unknown generation.' } }); return; }
  const fileIds: number[] = [];
  for (const img of p.images ?? []) {
    try {
      if (!img.url.startsWith('https://')) continue;
      const r = await fetch(img.url, { signal: AbortSignal.timeout(30_000), redirect: 'error' });
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > env.MAX_UPLOAD_MB * 1024 * 1024) continue;
      const name = `ai-${g.id}-${fileIds.length + 1}.${/png/.test(r.headers.get('content-type') ?? '') ? 'png' : 'jpg'}`;
      const mime = sniffUpload(buf, name);
      if (!mime?.startsWith('image/')) continue;
      const key = `content_item/ai/${randomToken(24)}`;
      await (await storage()).put(key, buf, mime);
      const f = await prisma.fileObject.create({ data: { entityType: 'content_item', entityId: g.contentItemId, filename: name, storageKey: key, mime, sizeBytes: buf.length, sha256: sha256(buf), visibility: 'internal', uploadedById: g.createdById } });
      fileIds.push(f.id);
    } catch (e) { logger.warn({ e, url: img.url }, 'AI image download failed'); }
  }
  await prisma.aiGeneration.update({ where: { id: g.id }, data: { status: p.status, output: p.output ?? g.output, outputFileIds: fileIds.length ? fileIds : g.outputFileIds ?? undefined, n8nExecutionId: p.executionId, error: p.error, inputTokens: p.usage?.inputTokens, outputTokens: p.usage?.outputTokens, costUsd: p.usage?.costUsd != null ? p.usage.costUsd.toFixed(4) : undefined } });
  if (p.status !== 'running') await notify({ userIds: [g.createdById], type: 'ai.completed', title: `AI ${g.purpose} ${p.status}`, body: p.error ?? 'Results are ready for review.', entityType: 'content_item', entityId: g.contentItemId ?? undefined, link: g.contentItemId ? `/social/content/${g.contentItemId}` : '/social/ai' });
  res.json({ ok: true });
}));

/** Google OAuth (company calendar). Start: /api/integrations/google/start (admin, see app.ts). */
export const googleState = new Map<string, number>();
publicRouter.get('/integrations/google/callback', route(async (req, res) => {
  const { code, state } = z.object({ code: z.string(), state: z.string() }).parse(req.query);
  const userId = googleState.get(state);
  if (!userId || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REDIRECT_URI) throw badRequest('Invalid or expired authorisation request.');
  googleState.delete(state);
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: env.GOOGLE_REDIRECT_URI, grant_type: 'authorization_code' }) });
  const t = (await r.json()) as { refresh_token?: string; error?: string };
  if (!t.refresh_token) throw badRequest(`Google did not return a refresh token (${t.error ?? 'consent required'}).`);
  await prisma.integrationSetting.upsert({ where: { provider: 'google_calendar' }, create: { provider: 'google_calendar', enabled: true, secretBlob: encrypt(JSON.stringify({ refreshToken: t.refresh_token }), env.DATA_ENCRYPTION_KEY) }, update: { enabled: true, secretBlob: encrypt(JSON.stringify({ refreshToken: t.refresh_token }), env.DATA_ENCRYPTION_KEY) } });
  await audit(prisma, userId, 'integration.google_connected', 'integration', 'google_calendar', null, req.ip);
  res.redirect(`${env.APP_ORIGIN.split(',')[0]}/admin/integrations?google=connected`);
}));
