/** Express application factory (no network listeners here, so tests can import it). */
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { pinoHttp } from 'pino-http';
import { z } from 'zod';
import { env, origins } from './config/env.js';
import { prisma, logger, errorHandler, route, notFound } from './lib/core.js';
import { randomToken, encrypt } from './lib/security.js';
import { audit } from './lib/services.js';
import { authenticate, requirePermission, currentUser } from './middleware/auth.js';
import { authRouter } from './modules/auth/router.js';
import { resourcesRouter } from './modules/resources/router.js';
import { approvalsRouter } from './modules/approvals/router.js';
import { filesRouter } from './modules/files/router.js';
import { projectsRouter } from './modules/projects/router.js';
import { timeRouter } from './modules/time/router.js';
import { socialRouter } from './modules/social/router.js';
import { financeRouter } from './modules/finance/router.js';
import { crmRouter } from './modules/crm/router.js';
import { clientServicesRouter } from './modules/crm/serviceCycles.js';
import { dashboardRouter } from './modules/dashboard/router.js';
import { reportsRouter } from './modules/reports/router.js';
import { commsRouter } from './modules/comms/router.js';
import { adminRouter } from './modules/admin/router.js';
import { portalRouter } from './modules/portal/router.js';
import { publicRouter, googleState } from './modules/public/router.js';
import { campaignsRouter } from './modules/campaigns/router.js';
import { trainingRouter } from './modules/training/router.js';
import { researchRouter } from './modules/research/router.js';
import { pipelineRouter } from './modules/pipeline/router.js';
import { salesRouter } from './modules/sales/router.js';
import { salespersonLeadsRouter } from './modules/sales/salespersonLeads.js';
import { targetsRouter } from './modules/targets/router.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (env.TRUST_PROXY) app.set('trust proxy', 1);

  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } }, // API only; the SPA sets its own CSP
    crossOriginResourcePolicy: { policy: 'same-site' },
    hsts: env.NODE_ENV === 'production' ? { maxAge: 31536000, includeSubDomains: true } : false,
  }));
  app.use(cors({ origin: (o, cb) => cb(null, !o || origins.includes(o)), credentials: true, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'] }));
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/api/health' }, customProps: () => ({}) }));
  app.use(cookieParser());

  const limiter = (windowMs: number, max: number) => rateLimit({ windowMs, max, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please wait and try again.' } } });

  // Health checks (no auth): liveness and DB readiness.
  app.get('/api/health', (_req, res) => res.json({ status: 'ok', uptime: Math.round(process.uptime()) }));
  app.get('/api/health/ready', route(async (_req, res) => {
    const started = Date.now();
    await prisma.$queryRaw`SELECT 1`;
    const pending = await prisma.job.count({ where: { status: { in: ['PENDING', 'FAILED'] }, runAt: { lt: new Date(Date.now() - 10 * 60_000) } } });
    res.json({ status: 'ready', dbLatencyMs: Date.now() - started, backlog: pending });
  }));

  // Public endpoints mounted before the JSON parser (the n8n callback verifies the raw body).
  app.use(['/api/public', '/api/integrations/n8n', '/api/integrations/google/callback'], limiter(60_000, 60));
  app.use('/api', publicRouter);

  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  // Session checks run on every page load and an office often shares one IP address, so they get
  // their own, higher limit. Sign-in and password endpoints keep the strict one.
  const strictAuth = limiter(15 * 60_000, 300), sessionChecks = limiter(15 * 60_000, 3000);
  app.use('/api/auth', (req, res, next) => (['/refresh', '/me'].includes(req.path) ? sessionChecks : strictAuth)(req, res, next), authRouter);
  app.use('/api', limiter(60_000, 600), authenticate);
  // Basic API timing for performance monitoring.
  app.use('/api', (req, res, next) => {
    const t = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - t) / 1e6;
      if (ms > 1500) logger.warn({ path: req.path, method: req.method, ms: Math.round(ms) }, 'Slow request');
    });
    next();
  });
  app.use('/api', resourcesRouter);
  app.use('/api/approvals', approvalsRouter);
  app.use('/api/files', filesRouter);
  app.use('/api', projectsRouter, timeRouter, socialRouter, financeRouter, salesRouter, salespersonLeadsRouter, crmRouter, clientServicesRouter, campaignsRouter, trainingRouter, researchRouter, pipelineRouter, targetsRouter, dashboardRouter, reportsRouter, commsRouter, adminRouter, portalRouter);

  /** Connect a social account token (encrypted at rest, never returned). */
  app.put('/api/social/accounts/:id/token', requirePermission('admin.integrations'), route(async (req, res) => {
    const u = currentUser(req);
    const b = z.object({ accessToken: z.string().min(20).max(4000), expiresAt: z.string().optional() }).parse(req.body);
    const acc = await prisma.socialAccount.update({ where: { id: Number(req.params.id) }, data: { tokenCipher: encrypt(b.accessToken, env.DATA_ENCRYPTION_KEY), tokenExpiresAt: b.expiresAt ? new Date(b.expiresAt) : null, publishMode: 'api' } });
    await audit(prisma, u.id, 'integration.social_token_set', 'social_account', acc.id, null, req.ip);
    res.json({ ok: true });
  }));
  app.get('/api/integrations/google/start', requirePermission('admin.integrations'), (req, res) => {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_REDIRECT_URI) { res.status(400).json({ error: { code: 'NOT_CONFIGURED', message: 'Google OAuth is not configured.' } }); return; }
    const state = randomToken(24);
    googleState.set(state, currentUser(req).id);
    setTimeout(() => googleState.delete(state), 10 * 60_000).unref();
    res.json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: env.GOOGLE_REDIRECT_URI, response_type: 'code', access_type: 'offline', prompt: 'consent', scope: 'https://www.googleapis.com/auth/calendar.events', state })}` });
  });

  app.use('/api', (_req, _res, next) => next(notFound('Unknown API endpoint.')));
  app.use(errorHandler);
  return app;
}
