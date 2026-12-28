/**
 * Core infrastructure: Prisma client, logger, errors, async route wrapper,
 * validation, pagination and money/date conversions.
 */
import { PrismaClient, Prisma } from '@prisma/client';
import { pino } from 'pino';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { ZodError, ZodTypeAny, z } from 'zod';
import { toMinor, fromMinor, Minor, MoneyError, AccountingError, TimeError, WorkflowError, ApprovalError } from '@dulan/domain';
import { env, isProd } from '../config/env.js';

export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : isProd ? 'info' : 'debug',
  redact: { paths: ['req.headers.authorization', 'req.headers.cookie', '*.password', '*.passwordHash', '*.token', '*.secret'], censor: '[redacted]' },
});

export const prisma = new PrismaClient({ log: isProd ? ['error'] : ['warn', 'error'] });
export type Tx = Prisma.TransactionClient;
export { Prisma };

// ------------------------------------------------------------------ errors
export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}
export const badRequest = (m: string, d?: unknown) => new AppError(400, 'BAD_REQUEST', m, d);
export const unauthorized = (m = 'Sign in to continue.') => new AppError(401, 'UNAUTHENTICATED', m);
export const forbidden = (m = 'You do not have permission for this action.') => new AppError(403, 'FORBIDDEN', m);
export const notFound = (m = 'Not found.') => new AppError(404, 'NOT_FOUND', m);
export const conflict = (m: string) => new AppError(409, 'CONFLICT', m);
export const unprocessable = (m: string, d?: unknown) => new AppError(422, 'UNPROCESSABLE', m, d);

/** By name as well: @dulan/domain may load its own copy of zod, where instanceof fails. */
const isZodError = (err: unknown): err is ZodError => err instanceof ZodError || (err instanceof Error && err.name === 'ZodError' && 'issues' in err);

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if (isZodError(err)) {
    res.status(422).json({ error: { code: 'VALIDATION', message: 'Some fields are invalid.', details: err.flatten() } });
    return;
  }
  if (err instanceof MoneyError || err instanceof AccountingError || err instanceof TimeError || err instanceof ApprovalError) {
    res.status(422).json({ error: { code: 'BUSINESS_RULE', message: err.message } });
    return;
  }
  if (err instanceof WorkflowError) {
    res.status(err.code === 'FORBIDDEN' ? 403 : 422).json({ error: { code: err.code, message: err.message } });
    return;
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') { res.status(409).json({ error: { code: 'DUPLICATE', message: 'A record with the same unique value already exists.', details: err.meta } }); return; }
    if (err.code === 'P2025') { res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Record not found.' } }); return; }
    if (err.code === 'P2003') { res.status(409).json({ error: { code: 'IN_USE', message: 'This record is linked to other records and cannot be changed this way.' } }); return; }
  }
  const e = err as { type?: string; status?: number };
  if (e?.type === 'entity.too.large') { res.status(413).json({ error: { code: 'TOO_LARGE', message: 'Request too large.' } }); return; }
  logger.error({ err, path: req.path }, 'Unhandled error');
  res.status(500).json({ error: { code: 'INTERNAL', message: 'The operation could not be completed. No partial changes were saved.' } });
}

/** Express 4 does not forward rejected promises; wrap every async handler. */
export const route = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { fn(req, res, next).catch(next); };

export function parse<T extends ZodTypeAny>(schema: T, data: unknown): z.infer<T> {
  return schema.parse(data);
}

// ------------------------------------------------------------------ pagination
export const pageQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
  q: z.string().trim().max(120).optional(),
  sort: z.string().regex(/^[a-zA-Z]+$/).optional(),
  dir: z.enum(['asc', 'desc']).optional(),
});
export const paged = <T>(data: T[], total: number, page: number, pageSize: number) => ({ data, total, page, pageSize, pages: Math.ceil(total / pageSize) });

// ------------------------------------------------------------------ conversions
export const dec = (v: Prisma.Decimal | string | number | null | undefined): Minor => (v == null ? 0 : toMinor(String(v), { allowNegative: true }));
export const toDec = (minor: Minor): string => fromMinor(minor);
export const dateOnly = (s: string): Date => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw badRequest('Use YYYY-MM-DD dates.');
  return new Date(`${s}T00:00:00.000Z`);
};
export const ymd = (d: Date | null | undefined): string | null => (d ? d.toISOString().slice(0, 10) : null);
export const intParam = (v: unknown, name = 'id'): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`Invalid ${name}.`);
  return n;
};
