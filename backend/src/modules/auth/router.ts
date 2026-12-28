/**
 * Authentication: login (with optional TOTP), refresh-token rotation with reuse
 * detection, logout, password reset, MFA enrolment, session revocation.
 * Refresh tokens are random, stored only as SHA-256 hashes, sent in an
 * httpOnly SameSite=Strict cookie scoped to /api/auth.
 */
import { Router, Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { env, isProd } from '../../config/env.js';
import { prisma, route, unauthorized, badRequest, AppError, logger } from '../../lib/core.js';
import { sha256, randomToken, verifyTotp, newTotpSecret, otpauthUrl, encrypt, decrypt } from '../../lib/security.js';
import { audit, queueEmail } from '../../lib/services.js';
import { authenticate, signAccessToken, currentUser, invalidatePrincipal, loadPrincipal } from '../../middleware/auth.js';

export const authRouter = Router();
const COOKIE = 'dulan_rt';
const cookieOpts = { httpOnly: true, secure: isProd, sameSite: 'strict' as const, path: '/api/auth' };

const strongPassword = z.string().min(12, 'Use at least 12 characters.').max(200)
  .refine((p) => /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p), 'Use upper- and lower-case letters and a number.');

/** bcrypt; legacy PHP $2y$ hashes are the same algorithm with a different prefix. */
export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  if (!/^\$2[aby]\$/.test(hash)) return false;
  return bcrypt.compare(plain, hash.replace(/^\$2y\$/, '$2b$'));
}
export const hashPassword = (plain: string) => bcrypt.hash(plain, env.BCRYPT_COST);

const lastIssuedHash = new WeakMap<Response, string>();

async function issueSession(res: Response, req: Request, user: { id: number; sessionVersion: number }, familyId = randomToken(16)) {
  const refresh = randomToken(48);
  await prisma.refreshToken.create({
    data: { userId: user.id, tokenHash: sha256(refresh), familyId, expiresAt: new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86400_000), userAgent: req.get('user-agent')?.slice(0, 255), ip: req.ip },
  });
  res.cookie(COOKIE, refresh, { ...cookieOpts, maxAge: env.REFRESH_TOKEN_TTL_DAYS * 86400_000 });
  lastIssuedHash.set(res, sha256(refresh));
  return { accessToken: signAccessToken(user), expiresIn: env.ACCESS_TOKEN_TTL_MINUTES * 60 };
}

async function throttled(keys: string[]): Promise<boolean> {
  const since = new Date(Date.now() - 15 * 60_000);
  for (const k of keys) {
    const n = await prisma.loginAttempt.count({ where: { attemptKey: k, success: false, createdAt: { gt: since } } });
    if (n >= 10) return true;
  }
  return false;
}

authRouter.post('/login', route(async (req, res) => {
  const body = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200), otp: z.string().optional() }).parse(req.body);
  const keys = [sha256(`e:${body.email}`), sha256(`i:${req.ip}`)];
  if (await throttled(keys)) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Try again in 15 minutes.');
  const user = await prisma.user.findUnique({ where: { email: body.email } });
  const ok = !!user && user.active && !(user.lockedUntil && user.lockedUntil > new Date()) && (await verifyPassword(body.password, user.passwordHash));
  if (!ok || !user) {
    await prisma.loginAttempt.createMany({ data: keys.map((attemptKey) => ({ attemptKey })) });
    await audit(prisma, user?.id ?? null, 'auth.login_failed', 'user', user?.id ?? null, { email: body.email }, req.ip);
    throw unauthorized('Email or password is incorrect.');
  }
  if (user.mustResetPassword) throw new AppError(403, 'PASSWORD_RESET_REQUIRED', 'Set a new password using the link sent to your email.');
  if (user.mfaEnabled) {
    if (!body.otp) return res.status(200).json({ mfaRequired: true });
    if (!user.mfaSecret || !verifyTotp(decrypt(user.mfaSecret, env.DATA_ENCRYPTION_KEY), body.otp)) {
      await prisma.loginAttempt.createMany({ data: keys.map((attemptKey) => ({ attemptKey })) });
      throw unauthorized('The authentication code is incorrect.');
    }
  }
  // Upgrade legacy $2y$ / low-cost hashes transparently.
  const rounds = Number(user.passwordHash.split('$')[2]);
  if (user.passwordHash.startsWith('$2y$') || rounds < env.BCRYPT_COST) {
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(body.password) } });
  }
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date(), failedLoginCount: 0 } });
  await prisma.loginAttempt.create({ data: { attemptKey: keys[0], success: true } });
  await audit(prisma, user.id, 'auth.login', 'user', user.id, null, req.ip);
  res.json(await issueSession(res, req, user));
}));

authRouter.post('/refresh', route(async (req, res) => {
  // CSRF defence in depth: SameSite=Strict cookie + custom header that cross-site forms cannot send.
  if (req.get('x-requested-with') !== 'dulan-one') throw unauthorized();
  const token = req.cookies?.[COOKIE];
  if (!token) throw unauthorized();
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!row) throw unauthorized();
  if (row.revokedAt && row.replacedBy && Date.now() - row.revokedAt.getTime() < 15_000) {
    // Another tab rotated this token a moment ago; the browser already holds the new cookie.
    // Tokens revoked by logout or a security event have no replacement and get no grace period.
    throw new AppError(409, 'REFRESH_RACE', 'Session refreshed in another tab. Retry.');
  }
  if (row.revokedAt) {
    // Reuse of a rotated token: assume theft, revoke the whole family.
    await prisma.refreshToken.updateMany({ where: { familyId: row.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    await audit(prisma, row.userId, 'auth.refresh_reuse_detected', 'user', row.userId, { familyId: row.familyId }, req.ip);
    res.clearCookie(COOKIE, cookieOpts);
    throw unauthorized('Your session was ended for security reasons. Sign in again.');
  }
  if (row.expiresAt < new Date() || !row.user.active) throw unauthorized();
  const session = await issueSession(res, req, row.user, row.familyId);
  await prisma.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date(), replacedBy: lastIssuedHash.get(res) ?? null } });
  res.json(session);
}));

authRouter.post('/logout', route(async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (token) await prisma.refreshToken.updateMany({ where: { tokenHash: sha256(token), revokedAt: null }, data: { revokedAt: new Date() } });
  res.clearCookie(COOKIE, cookieOpts);
  res.status(204).end();
}));

authRouter.get('/me', authenticate, route(async (req, res) => {
  const u = currentUser(req);
  const pref = await prisma.userPreference.findUnique({ where: { userId: u.id } });
  res.json({
    data: {
      id: u.id, name: u.name, email: u.email, kind: u.kind, role: u.roleKey, clientId: u.clientId, departmentId: u.departmentId, employeeId: u.employeeId,
      permissions: u.grants, isAdmin: u.isAdmin, preferences: pref ?? { theme: 'system', sidebar: 'expanded', dashboard: null },
    },
  });
}));

authRouter.put('/me/preferences', authenticate, route(async (req, res) => {
  const u = currentUser(req);
  const body = z.object({ theme: z.enum(['light', 'dark', 'system']).optional(), sidebar: z.enum(['expanded', 'collapsed']).optional(), dashboard: z.record(z.any()).optional() }).parse(req.body);
  const pref = await prisma.userPreference.upsert({ where: { userId: u.id }, create: { userId: u.id, ...body }, update: body });
  res.json({ data: pref });
}));

authRouter.post('/password/change', authenticate, route(async (req, res) => {
  const u = currentUser(req);
  const body = z.object({ current: z.string(), next: strongPassword }).parse(req.body);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
  if (!(await verifyPassword(body.current, user.passwordHash))) throw badRequest('Current password is incorrect.');
  await prisma.$transaction([
    prisma.user.update({ where: { id: u.id }, data: { passwordHash: await hashPassword(body.next), sessionVersion: { increment: 1 } } }),
    prisma.refreshToken.updateMany({ where: { userId: u.id, revokedAt: null }, data: { revokedAt: new Date() } }),
  ]);
  invalidatePrincipal(u.id);
  await audit(prisma, u.id, 'auth.password_changed', 'user', u.id, null, req.ip);
  const fresh = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
  res.json(await issueSession(res, req, fresh));
}));

/** Always responds 202 so the endpoint cannot be used to discover accounts. */
authRouter.post('/password/forgot', route(async (req, res) => {
  const { email } = z.object({ email: z.string().trim().toLowerCase().email() }).parse(req.body);
  const user = await prisma.user.findUnique({ where: { email } });
  if (user?.active) await createPasswordToken(user.id, user.email, 'reset');
  res.status(202).json({ ok: true });
}));

export async function createPasswordToken(userId: number, email: string, purpose: 'reset' | 'invite'): Promise<string> {
  const token = randomToken(32);
  await prisma.passwordResetToken.create({ data: { userId, tokenHash: sha256(token), purpose, expiresAt: new Date(Date.now() + (purpose === 'invite' ? 72 : 1) * 3600_000) } });
  const link = `${env.APP_ORIGIN.split(',')[0]}/reset-password?token=${token}`;
  await queueEmail(prisma, `pw-${purpose}-${sha256(token).slice(0, 16)}`, email, purpose === 'invite' ? 'Your Dulan One account' : 'Reset your Dulan One password',
    `${purpose === 'invite' ? 'An account was created for you.' : 'A password reset was requested.'}\n\nSet your password: ${link}\n\nThis link expires in ${purpose === 'invite' ? '72 hours' : '1 hour'}.`);
  if (!env.SMTP_HOST) logger.warn({ email, purpose }, 'SMTP not configured: password link queued in email_outbox only');
  return link;
}

authRouter.post('/password/reset', route(async (req, res) => {
  const body = z.object({ token: z.string().min(20), password: strongPassword }).parse(req.body);
  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash: sha256(body.token) } });
  if (!row || row.usedAt || row.expiresAt < new Date()) throw badRequest('This link is invalid or has expired.');
  await prisma.$transaction([
    prisma.passwordResetToken.update({ where: { id: row.id }, data: { usedAt: new Date() } }),
    prisma.user.update({ where: { id: row.userId }, data: { passwordHash: await hashPassword(body.password), mustResetPassword: false, emailVerifiedAt: new Date(), sessionVersion: { increment: 1 } } }),
    prisma.refreshToken.updateMany({ where: { userId: row.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
  ]);
  invalidatePrincipal(row.userId);
  await audit(prisma, row.userId, 'auth.password_reset', 'user', row.userId, null, req.ip);
  res.json({ ok: true });
}));

authRouter.post('/mfa/setup', authenticate, route(async (req, res) => {
  const u = currentUser(req);
  const secret = newTotpSecret();
  await prisma.user.update({ where: { id: u.id }, data: { mfaSecret: encrypt(secret, env.DATA_ENCRYPTION_KEY), mfaEnabled: false } });
  res.json({ data: { secret, otpauthUrl: otpauthUrl(secret, u.email) } });
}));
authRouter.post('/mfa/enable', authenticate, route(async (req, res) => {
  const u = currentUser(req);
  const { code } = z.object({ code: z.string().regex(/^\d{6}$/) }).parse(req.body);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
  if (!user.mfaSecret || !verifyTotp(decrypt(user.mfaSecret, env.DATA_ENCRYPTION_KEY), code)) throw badRequest('The code is incorrect.');
  await prisma.user.update({ where: { id: u.id }, data: { mfaEnabled: true } });
  await audit(prisma, u.id, 'auth.mfa_enabled', 'user', u.id, null, req.ip);
  res.json({ ok: true });
}));
authRouter.post('/mfa/disable', authenticate, route(async (req, res) => {
  const u = currentUser(req);
  const { password } = z.object({ password: z.string() }).parse(req.body);
  const user = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
  if (!(await verifyPassword(password, user.passwordHash))) throw badRequest('Password is incorrect.');
  await prisma.user.update({ where: { id: u.id }, data: { mfaEnabled: false, mfaSecret: null } });
  await audit(prisma, u.id, 'auth.mfa_disabled', 'user', u.id, null, req.ip);
  res.json({ ok: true });
}));

authRouter.post('/sessions/revoke-others', authenticate, route(async (req, res) => {
  const u = currentUser(req);
  await prisma.$transaction([
    prisma.user.update({ where: { id: u.id }, data: { sessionVersion: { increment: 1 } } }),
    prisma.refreshToken.updateMany({ where: { userId: u.id, revokedAt: null }, data: { revokedAt: new Date() } }),
  ]);
  invalidatePrincipal(u.id);
  const fresh = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
  await loadPrincipal(fresh.id, fresh.sessionVersion);
  res.json(await issueSession(res, req, fresh));
}));
