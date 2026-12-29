/** Cross-cutting services: settings, audit, numbering, notifications, activity, email queue, jobs. */
import { formatReference, defaultNotificationPriority, NotificationPriority } from '@dulan/domain';
import { prisma, Tx, Prisma, logger } from './core.js';

type Db = Tx | typeof prisma;

// ------------------------------------------------------------------ settings
const settingsCache = new Map<string, { value: string; at: number }>();
export async function getSetting(key: string, fallback = '', db: Db = prisma): Promise<string> {
  const c = settingsCache.get(key);
  if (c && Date.now() - c.at < 30_000) return c.value;
  const row = await db.setting.findUnique({ where: { key } });
  const value = row?.value ?? fallback;
  settingsCache.set(key, { value, at: Date.now() });
  return value;
}
export async function setSetting(key: string, value: string, db: Db = prisma): Promise<void> {
  await db.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
  settingsCache.delete(key);
}
export const clearSettingsCache = () => settingsCache.clear();

// ------------------------------------------------------------------ audit
export async function audit(db: Db, userId: number | null, action: string, entityType: string, entityId: number | string | null, details?: unknown, ip?: string): Promise<void> {
  await db.auditLog.create({ data: { userId, action, entityType, entityId: entityId == null ? null : String(entityId), details: (details ?? undefined) as Prisma.InputJsonValue, ip } });
}

/** Shallow diff of two records for audit details (omits unchanged and noisy fields). */
export function diff(before: Record<string, unknown> | null, after: Record<string, unknown>): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const k of Object.keys(after)) {
    if (k === 'updatedAt' || k === 'passwordHash') continue;
    const a = before?.[k];
    const b = after[k];
    if (JSON.stringify(a) !== JSON.stringify(b)) out[k] = { from: a ?? null, to: b ?? null };
  }
  return out;
}

// ------------------------------------------------------------------ reference numbers
/** Reserves the next number atomically (row lock on number_sequences). Must run inside a transaction. */
export async function nextNumber(tx: Tx, kind: keyof typeof import('@dulan/domain').REFERENCE_PREFIXES | string, prefix: string, year = new Date().getFullYear(), start = 1000): Promise<string> {
  const name = `${kind}-${year}`;
  const rows = await tx.$queryRaw<{ nextValue: number }[]>`SELECT nextValue FROM number_sequences WHERE name = ${name} FOR UPDATE`;
  let value: number;
  if (rows.length) {
    value = Number(rows[0].nextValue);
    await tx.numberSequence.update({ where: { name }, data: { nextValue: value + 1 } });
  } else {
    // The legacy system named its counters "record-<kind>s-<year>" (e.g. record-leads-2026) and the
    // migration copied them verbatim. Continue after that counter so new numbers never collide
    // with imported records.
    const legacy = await tx.$queryRaw<{ nextValue: number }[]>`SELECT nextValue FROM number_sequences WHERE name = ${`record-${kind}s-${year}`} FOR UPDATE`;
    value = Math.max(start, legacy.length ? Number(legacy[0]!.nextValue) : start);
    await tx.numberSequence.create({ data: { name, nextValue: value + 1 } });
  }
  return formatReference(prefix, year, value);
}

// ------------------------------------------------------------------ activity & notifications
export async function activity(db: Db, entityType: string, entityId: number, userId: number | null, body: string, kind = 'event', meta?: unknown) {
  await db.activity.create({ data: { entityType, entityId, userId, body, kind, meta: (meta ?? undefined) as Prisma.InputJsonValue } });
}

export interface NotifyInput { userIds: (number | null | undefined)[]; type: string; title: string; body: string; entityType?: string; entityId?: number; link?: string; dedupeKey?: string; priority?: NotificationPriority; /** The caller sends its own email. */ noEmail?: boolean }
let emitter: ((userId: number, event: string, payload: unknown) => void) | null = null;
export const setRealtimeEmitter = (fn: typeof emitter) => { emitter = fn; };
export const emitToUser = (userId: number, event: string, payload: unknown) => emitter?.(userId, event, payload);

/**
 * In-app notification (+ optional email per user preference). Duplicate
 * notifications for the same (user, dedupeKey) are ignored.
 */
export async function notify(n: NotifyInput, db: Db = prisma): Promise<void> {
  const users = [...new Set(n.userIds.filter((x): x is number => !!x))];
  for (const userId of users) {
    try {
      const created = await db.notification.create({ data: { userId, type: n.type, title: n.title.slice(0, 190), body: n.body, entityType: n.entityType, entityId: n.entityId, link: n.link, dedupeKey: n.dedupeKey, priority: n.priority ?? defaultNotificationPriority(n.type) } });
      emitToUser(userId, 'notification', created);
      if (n.noEmail) continue;
      const pref = await db.notificationPreference.findUnique({ where: { userId_type: { userId, type: n.type } } });
      if (pref?.email) {
        const user = await db.user.findUnique({ where: { id: userId }, select: { email: true, active: true } });
        if (user?.active) await queueEmail(db, `notif-${created.id}`, user.email, n.title, n.body);
      }
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue; // dedupe
      throw e;
    }
  }
}

export async function usersWithRole(roleKeys: string[], db: Db = prisma): Promise<number[]> {
  const rows = await db.user.findMany({ where: { active: true, role: { key: { in: roleKeys } } }, select: { id: true } });
  return rows.map((r) => r.id);
}

/** Users holding a permission (or '*') — used to route notifications. */
export async function usersWithPermission(permission: string, db: Db = prisma): Promise<number[]> {
  const rows = await db.user.findMany({ where: { active: true, kind: 'STAFF', role: { permissions: { some: { permission: { in: [permission, '*'] } } } } }, select: { id: true } });
  return rows.map((r) => r.id);
}

// ------------------------------------------------------------------ email & jobs
export async function queueEmail(db: Db, eventKey: string, recipient: string, subject: string, body: string, about: { leadId?: number; followUpAt?: Date } = {}): Promise<void> {
  await db.emailOutbox.upsert({ where: { eventKey }, create: { eventKey, recipient, subject: subject.slice(0, 190), body, ...about }, update: {} });
  await enqueueJob(db, 'email.send', { eventKey }, { uniqueKey: `email:${eventKey}` });
}

export async function enqueueJob(db: Db, type: string, payload: Record<string, unknown>, opts: { runAt?: Date; uniqueKey?: string; maxAttempts?: number } = {}): Promise<void> {
  try {
    await db.job.create({ data: { type, payload: payload as Prisma.InputJsonValue, runAt: opts.runAt ?? new Date(), uniqueKey: opts.uniqueKey, maxAttempts: opts.maxAttempts ?? 5 } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      logger.debug({ uniqueKey: opts.uniqueKey }, 'Job already queued');
      return;
    }
    throw e;
  }
}
