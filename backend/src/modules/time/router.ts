/**
 * Time management: server-side timers (segments), manual entries, attendance,
 * timesheets with approval and period locking, correction requests with audit
 * trail, workload and labour cost. Approved time is never silently modified.
 */
import { Router } from 'express';
import { z } from 'zod';
import {
  segmentSeconds, secondsToMinutes, timerTransition, findOverlaps, validateManualEntry, periodRange, summarize, rateOn, costForMinutes, localDate,
  availableMinutes, utilisationPct, workloadBand, timesheetTransition, PeriodType, addDays, isoWeekday, scopeFor,
} from '@dulan/domain';
import { prisma, Tx, route, intParam, notFound, forbidden, badRequest, conflict, dateOnly, ymd, toDec } from '../../lib/core.js';
import { audit, getSetting, queueEmail } from '../../lib/services.js';
import { AuthUser, currentUser, can, assertCan, staffOnly } from '../../middleware/auth.js';
import { canDecideApproval, createApproval, registerApprovalEffects } from '../approvals/service.js';
import { recalcTaskTime } from '../projects/service.js';
import { attendanceWorkDate } from './attendance.js';

export const timeRouter = Router();
timeRouter.use('/time', staffOnly);
const TZ = 'Asia/Colombo';

async function allowOverlap(): Promise<boolean> {
  return (await getSetting('time.allowOverlappingEntries', 'false')) === 'true';
}

/** Fills cost/bill amounts from the effective-dated labour rate on the entry's local date. */
async function costEntry(tx: Tx, entry: { id: number; userId: number; startedAt: Date; durationMinutes: number; overtime: boolean; billable: boolean }) {
  const emp = await tx.employee.findUnique({ where: { userId: entry.userId }, include: { labourRates: true } });
  if (!emp) return;
  const day = localDate(entry.startedAt, TZ);
  const r = rateOn(emp.labourRates.map((x) => ({ effectiveFrom: ymd(x.effectiveFrom)!, hourlyCost: String(x.hourlyCost), billingRate: x.billingRate ? String(x.billingRate) : null, overtimeMultiplier: String(x.overtimeMultiplier) })), day);
  if (!r) return;
  const mult = entry.overtime ? r.overtimeMultiplier ?? '1' : '1';
  await tx.timeEntry.update({
    where: { id: entry.id },
    data: { costAmount: toDec(costForMinutes(entry.durationMinutes, r.hourlyCost, mult)), billAmount: entry.billable && r.billingRate ? toDec(costForMinutes(entry.durationMinutes, r.billingRate)) : null },
  });
}

/** Resolves client/project/department links from a task or content item so time is attributed once, consistently. */
async function resolveLinks(tx: Tx, u: AuthUser, input: { taskId?: number | null; projectId?: number | null; contentItemId?: number | null; clientId?: number | null; campaignId?: number | null }) {
  const out: Record<string, number | null> = { taskId: input.taskId ?? null, projectId: input.projectId ?? null, contentItemId: input.contentItemId ?? null, clientId: input.clientId ?? null, campaignId: input.campaignId ?? null, departmentId: u.departmentId };
  if (out.taskId) {
    const t = await tx.task.findUnique({ where: { id: out.taskId }, include: { assignees: true, project: { include: { members: true } } } });
    if (!t) throw badRequest('Task not found.');
    const involved = t.assignees.some((a) => a.userId === u.id) || t.project?.members.some((m) => m.userId === u.id) || can(u, 'time.view_team');
    if (!involved) throw forbidden('You are not assigned to this task.');
    out.projectId = t.projectId; out.contentItemId = out.contentItemId ?? t.contentItemId;
    if (t.project) { out.clientId = t.project.clientId; out.departmentId = t.project.departmentId ?? out.departmentId; }
  }
  if (out.contentItemId) {
    const c = await tx.contentItem.findUnique({ where: { id: out.contentItemId } });
    if (!c) throw badRequest('Content item not found.');
    out.clientId = c.clientId; out.campaignId = out.campaignId ?? c.campaignId; out.projectId = out.projectId ?? c.projectId;
  }
  if (out.projectId && !out.clientId) out.clientId = (await tx.project.findUnique({ where: { id: out.projectId }, select: { clientId: true } }))?.clientId ?? null;
  return out;
}

async function assertNotLocked(tx: Tx, userId: number, at: Date) {
  const day = localDate(at, TZ);
  const locked = await tx.timesheet.findFirst({ where: { userId, status: { in: ['SUBMITTED', 'APPROVED'] }, periodStart: { lte: dateOnly(day) }, periodEnd: { gte: dateOnly(day) } } });
  if (locked) throw conflict(`The ${locked.periodType} timesheet covering ${day} is ${locked.status.toLowerCase()}. Request a correction instead.`);
}

const linkSchema = { taskId: z.number().int().positive().nullish(), projectId: z.number().int().positive().nullish(), contentItemId: z.number().int().positive().nullish(), clientId: z.number().int().positive().nullish(), campaignId: z.number().int().positive().nullish() };

// ------------------------------------------------------------------ timer
timeRouter.get('/time/timer', route(async (req, res) => {
  const u = currentUser(req);
  const t = await prisma.timeEntry.findFirst({ where: { userId: u.id, status: { in: ['RUNNING', 'PAUSED'] } }, include: { segments: true, task: { select: { id: true, title: true } }, project: { select: { id: true, name: true } }, client: { select: { id: true, name: true } } } });
  // Elapsed is computed on the server; the browser only animates between polls.
  res.json({ data: t ? { ...t, elapsedSeconds: segmentSeconds(t.segments), serverTime: new Date().toISOString() } : null });
}));

timeRouter.post('/time/timer/start', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'time.track');
  const body = z.object({ ...linkSchema, description: z.string().max(2000).optional(), billable: z.boolean().default(true) }).parse(req.body);
  const entry = await prisma.$transaction(async (tx) => {
    // Lock this user's row to serialise concurrent start requests (double clicks, two tabs).
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${u.id} FOR UPDATE`;
    const active = await tx.timeEntry.findFirst({ where: { userId: u.id, status: { in: ['RUNNING', 'PAUSED'] } } });
    if (active) throw conflict('A timer is already active. Stop it before starting another.');
    const now = new Date();
    await assertNotLocked(tx, u.id, now);
    const links = await resolveLinks(tx, u, body);
    const e = await tx.timeEntry.create({ data: { userId: u.id, ...links, description: body.description, billable: body.billable, source: 'TIMER', status: 'RUNNING', startedAt: now } });
    await tx.timeSegment.create({ data: { timeEntryId: e.id, startedAt: now } });
    return e;
  });
  res.status(201).json({ data: entry });
}));

timeRouter.post('/time/timer/:action', route(async (req, res) => {
  const u = currentUser(req);
  const action = z.enum(['pause', 'resume', 'stop']).parse(req.params.action);
  const out = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${u.id} FOR UPDATE`;
    const e = await tx.timeEntry.findFirst({ where: { userId: u.id, status: { in: ['RUNNING', 'PAUSED'] } }, include: { segments: true } });
    if (!e) throw notFound('No active timer.');
    const next = timerTransition(e.status, action);
    const now = new Date();
    const open = e.segments.find((s) => !s.endedAt);
    if (open && (action === 'pause' || action === 'stop')) await tx.timeSegment.update({ where: { id: open.id }, data: { endedAt: now } });
    if (action === 'resume') await tx.timeSegment.create({ data: { timeEntryId: e.id, startedAt: now } });
    const segments = await tx.timeSegment.findMany({ where: { timeEntryId: e.id } });
    const minutes = secondsToMinutes(segmentSeconds(segments, now));
    const data: Record<string, unknown> = { status: next, durationMinutes: minutes };
    if (next === 'STOPPED') {
      if (minutes < 1) {
        // Discard accidental sub-minute timers rather than storing zero-length work.
        await tx.timeEntry.delete({ where: { id: e.id } });
        return { discarded: true };
      }
      data.endedAt = now;
      if (!(await allowOverlap())) {
        const others = await tx.timeEntry.findMany({ where: { userId: u.id, id: { not: e.id }, status: 'STOPPED', startedAt: { lt: now }, endedAt: { gt: e.startedAt } }, select: { id: true, startedAt: true, endedAt: true } });
        if (findOverlaps({ id: e.id, start: e.startedAt, end: now }, others.map((o) => ({ id: o.id, start: o.startedAt, end: o.endedAt })), now).length)
          throw conflict('This timer overlaps a manual entry recorded for the same period. Adjust that entry first.');
      }
    }
    const updated = await tx.timeEntry.update({ where: { id: e.id }, data });
    if (next === 'STOPPED') {
      await costEntry(tx, updated);
      if (updated.taskId) await recalcTaskTime(tx, updated.taskId);
    }
    return updated;
  });
  res.json({ data: out });
}));

// ------------------------------------------------------------------ manual entries
const manualSchema = z.object({ ...linkSchema, startedAt: z.string(), endedAt: z.string(), description: z.string().max(2000).optional(), billable: z.boolean().default(true), overtime: z.boolean().default(false) });

timeRouter.post('/time/entries', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'time.track');
  const body = manualSchema.parse(req.body);
  const start = new Date(body.startedAt), end = new Date(body.endedAt);
  const minutes = validateManualEntry(start, end);
  const e = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${u.id} FOR UPDATE`;
    await assertNotLocked(tx, u.id, start);
    if (!(await allowOverlap())) {
      const others = await tx.timeEntry.findMany({ where: { userId: u.id, startedAt: { lt: end }, OR: [{ endedAt: null }, { endedAt: { gt: start } }] }, select: { id: true, startedAt: true, endedAt: true } });
      if (findOverlaps({ start, end }, others.map((o) => ({ id: o.id, start: o.startedAt, end: o.endedAt }))).length) throw conflict('This entry overlaps time you have already recorded.');
    }
    const links = await resolveLinks(tx, u, body);
    const row = await tx.timeEntry.create({ data: { userId: u.id, ...links, description: body.description, billable: body.billable, overtime: body.overtime, source: 'MANUAL', status: 'STOPPED', startedAt: start, endedAt: end, durationMinutes: minutes } });
    await tx.timeSegment.create({ data: { timeEntryId: row.id, startedAt: start, endedAt: end } });
    await costEntry(tx, row);
    if (row.taskId) await recalcTaskTime(tx, row.taskId);
    await audit(tx, u.id, 'time.manual_entry', 'time_entry', row.id, { minutes, start, end }, req.ip);
    return row;
  });
  res.status(201).json({ data: e });
}));

timeRouter.get('/time/entries', route(async (req, res) => {
  const u = currentUser(req);
  const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), userId: z.coerce.number().int().optional(), projectId: z.coerce.number().int().optional(), clientId: z.coerce.number().int().optional() }).parse(req.query);
  const userId = q.userId ?? u.id;
  if (userId !== u.id) await assertCanSeeUserTime(u, userId);
  const rows = await prisma.timeEntry.findMany({
    where: { userId, projectId: q.projectId, clientId: q.clientId, startedAt: { gte: new Date(`${q.from}T00:00:00+05:30`), lt: new Date(`${addDays(q.to, 1)}T00:00:00+05:30`) } },
    include: { task: { select: { id: true, title: true } }, project: { select: { id: true, name: true } }, client: { select: { id: true, name: true } } }, orderBy: { startedAt: 'desc' }, take: 2000,
  });
  const showCost = can(u, 'time.rates.manage');
  res.json({ data: rows.map((r) => (showCost ? r : { ...r, costAmount: undefined, billAmount: undefined })), summary: summarize(rows) });
}));

timeRouter.patch('/time/entries/:id', route(async (req, res) => {
  const u = currentUser(req);
  const e = await prisma.timeEntry.findUnique({ where: { id: intParam(req.params.id) } });
  if (!e || e.userId !== u.id) throw notFound();
  if (e.locked) throw conflict('This entry belongs to a submitted or approved timesheet. Request a correction.');
  const body = manualSchema.partial().parse(req.body);
  const start = body.startedAt ? new Date(body.startedAt) : e.startedAt;
  const end = body.endedAt ? new Date(body.endedAt) : e.endedAt ?? new Date();
  const minutes = e.status === 'STOPPED' ? validateManualEntry(start, end) : e.durationMinutes;
  const updated = await prisma.$transaction(async (tx) => {
    await assertNotLocked(tx, u.id, start);
    const links = body.taskId !== undefined || body.projectId !== undefined || body.contentItemId !== undefined ? await resolveLinks(tx, u, { ...e, ...body }) : {};
    const r = await tx.timeEntry.update({ where: { id: e.id }, data: { ...links, description: body.description, billable: body.billable, overtime: body.overtime, startedAt: start, endedAt: e.status === 'STOPPED' ? end : null, durationMinutes: minutes } });
    if (e.status === 'STOPPED') {
      await tx.timeSegment.deleteMany({ where: { timeEntryId: e.id } });
      await tx.timeSegment.create({ data: { timeEntryId: e.id, startedAt: start, endedAt: end } });
      await costEntry(tx, r);
    }
    for (const tid of new Set([e.taskId, r.taskId])) if (tid) await recalcTaskTime(tx, tid);
    await audit(tx, u.id, 'time.entry_updated', 'time_entry', e.id, { before: { start: e.startedAt, end: e.endedAt, minutes: e.durationMinutes }, after: { start, end, minutes } }, req.ip);
    return r;
  });
  res.json({ data: updated });
}));

timeRouter.delete('/time/entries/:id', route(async (req, res) => {
  const u = currentUser(req);
  const e = await prisma.timeEntry.findUnique({ where: { id: intParam(req.params.id) } });
  if (!e || e.userId !== u.id) throw notFound();
  if (e.locked) throw conflict('Approved or submitted time cannot be deleted.');
  await prisma.$transaction(async (tx) => {
    await tx.timeEntry.delete({ where: { id: e.id } });
    if (e.taskId) await recalcTaskTime(tx, e.taskId);
    await audit(tx, u.id, 'time.entry_deleted', 'time_entry', e.id, { start: e.startedAt, minutes: e.durationMinutes }, req.ip);
  });
  res.status(204).end();
}));

// ------------------------------------------------------------------ attendance
timeRouter.get('/time/attendance/today', route(async (req, res) => {
  const u = currentUser(req);
  const today = localDate(new Date(), TZ);
  const row = await prisma.attendanceRecord.findFirst({ where: { userId: u.id, OR: [{ clockOutAt: null }, { workDate: dateOnly(today) }] }, include: { breaks: true }, orderBy: { clockInAt: 'desc' } });
  res.json({ data: row, serverTime: new Date().toISOString() });
}));

timeRouter.post('/time/attendance/heartbeat', route(async (req, res) => {
  const u = currentUser(req);
  const now = new Date();
  const updated = await prisma.attendanceRecord.updateMany({ where: { userId: u.id, clockOutAt: null }, data: { lastActivityAt: now } });
  res.json({ active: updated.count > 0, serverTime: now.toISOString() });
}));

timeRouter.post('/time/attendance/:action', route(async (req, res) => {
  const u = currentUser(req);
  const action = z.enum(['clock-in', 'clock-out', 'break-start', 'break-end']).parse(req.params.action);
  const now = new Date();
  const out = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${u.id} FOR UPDATE`;
    const open = await tx.attendanceRecord.findFirst({ where: { userId: u.id, clockOutAt: null }, include: { breaks: true }, orderBy: { clockInAt: 'desc' } });
    if (action === 'clock-in') {
      if (open) throw conflict('You are already clocked in.');
      return tx.attendanceRecord.create({ data: { userId: u.id, workDate: dateOnly(attendanceWorkDate(now)), clockInAt: now, lastActivityAt: now, source: 'web' } });
    }
    if (!open) throw conflict('You are not clocked in.');
    const openBreak = open.breaks.find((b) => !b.endedAt);
    if (action === 'break-start') { if (openBreak) throw conflict('A break is already running.'); await tx.attendanceBreak.create({ data: { attendanceId: open.id, startedAt: now } }); await tx.attendanceRecord.update({ where: { id: open.id }, data: { lastActivityAt: now } }); }
    if (action === 'break-end') { if (!openBreak) throw conflict('No break is running.'); await tx.attendanceBreak.update({ where: { id: openBreak.id }, data: { endedAt: now } }); await tx.attendanceRecord.update({ where: { id: open.id }, data: { lastActivityAt: now } }); }
    if (action === 'clock-out') {
      if (openBreak) await tx.attendanceBreak.update({ where: { id: openBreak.id }, data: { endedAt: now } });
      const breaks = await tx.attendanceBreak.findMany({ where: { attendanceId: open.id } });
      const breakMinutes = Math.round(breaks.reduce((a, b) => a + ((b.endedAt ?? now).getTime() - b.startedAt.getTime()), 0) / 60000);
      return tx.attendanceRecord.update({ where: { id: open.id }, data: { clockOutAt: now, lastActivityAt: now, breakMinutes, autoClockedOut: false } });
    }
    return tx.attendanceRecord.findUnique({ where: { id: open.id }, include: { breaks: true } });
  });
  res.json({ data: out });
}));

timeRouter.get('/time/attendance', route(async (req, res) => {
  const u = currentUser(req);
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const q = z.object({
    from: day, to: day, userId: z.coerce.number().int().optional(), departmentId: z.coerce.number().int().optional(),
    status: z.enum(['open', 'closed', 'auto', 'manual']).optional(), source: z.string().max(20).optional(),
  }).parse(req.query);
  if (q.to < q.from) throw badRequest('The end date must be on or after the start date.');
  if (q.userId && q.userId !== u.id && !can(u, 'attendance.manage')) await assertCanSeeUserTime(u, q.userId);
  const manage = can(u, 'attendance.manage');
  const statusWhere = q.status === 'open' ? { clockOutAt: null } : q.status === 'closed' ? { clockOutAt: { not: null } } : q.status === 'auto' ? { autoClockedOut: true } : q.status === 'manual' ? { clockOutAt: { not: null }, autoClockedOut: false } : {};
  const rows = await prisma.attendanceRecord.findMany({
    where: {
      userId: q.userId ?? (manage ? undefined : u.id), workDate: { gte: dateOnly(q.from), lte: dateOnly(q.to) },
      ...(manage && q.departmentId ? { user: { employee: { departmentId: q.departmentId } } } : {}),
      ...(q.source ? { source: q.source } : {}), ...statusWhere,
    },
    include: { user: { select: { id: true, name: true, employee: { select: { department: { select: { id: true, name: true } } } } } }, breaks: true }, orderBy: { clockInAt: 'desc' }, take: 5000,
  });
  res.json({ data: rows });
}));

// ------------------------------------------------------------------ timesheets
async function assertCanSeeUserTime(u: AuthUser, userId: number) {
  if (!can(u, 'time.view_team')) throw forbidden();
  if (u.isAdmin || scopeFor(u, 'time.view_team') === 'all') return;
  const target = await prisma.user.findUnique({ where: { id: userId }, include: { employee: true } });
  if (!target) throw notFound();
  const sameDept = u.departmentId && target.employee?.departmentId === u.departmentId;
  if (target.managerId !== u.id && !sameDept) throw forbidden('This person is not in your team.');
}

async function buildTimesheet(tx: Tx, userId: number, type: PeriodType, date: string) {
  const { start, end } = periodRange(date, type);
  let ts = await tx.timesheet.findUnique({ where: { userId_periodType_periodStart: { userId, periodType: type, periodStart: dateOnly(start) } } });
  if (!ts) ts = await tx.timesheet.create({ data: { userId, periodType: type, periodStart: dateOnly(start), periodEnd: dateOnly(end) } });
  const entries = await tx.timeEntry.findMany({ where: { userId, status: 'STOPPED', startedAt: { gte: new Date(`${start}T00:00:00+05:30`), lt: new Date(`${addDays(end, 1)}T00:00:00+05:30`) } } });
  const sched = await tx.workSchedule.findFirst({ where: { employee: { userId } }, orderBy: { effectiveFrom: 'desc' } });
  const s = summarize(entries, sched?.dailyMinutes ?? 480, TZ);
  return { ts, entries, summary: s };
}

timeRouter.get('/time/timesheets/current', route(async (req, res) => {
  const u = currentUser(req);
  const q = z.object({ type: z.enum(['daily', 'weekly', 'monthly']).default('weekly'), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), userId: z.coerce.number().int().optional() }).parse(req.query);
  const userId = q.userId ?? u.id;
  if (userId !== u.id) await assertCanSeeUserTime(u, userId);
  const r = await prisma.$transaction((tx) => buildTimesheet(tx, userId, q.type, q.date ?? localDate(new Date(), TZ)));
  res.json({ data: { ...r.ts, summary: r.summary, entries: r.entries.map((e) => (can(u, 'time.rates.manage') ? e : { ...e, costAmount: undefined, billAmount: undefined })) } });
}));

timeRouter.post('/time/timesheets/:id/submit', route(async (req, res) => {
  const u = currentUser(req);
  const ts = await prisma.timesheet.findUnique({ where: { id: intParam(req.params.id) } });
  if (!ts || ts.userId !== u.id) throw notFound();
  const status = timesheetTransition(ts.status, 'submit');
  const r = await prisma.$transaction(async (tx) => {
    const running = await tx.timeEntry.count({ where: { userId: u.id, status: { in: ['RUNNING', 'PAUSED'] } } });
    if (running) throw badRequest('Stop your running timer before submitting.');
    const { entries, summary } = await buildTimesheet(tx, u.id, ts.periodType as PeriodType, ymd(ts.periodStart)!);
    await tx.timeEntry.updateMany({ where: { id: { in: entries.map((e) => e.id) } }, data: { timesheetId: ts.id, locked: true } });
    const updated = await tx.timesheet.update({ where: { id: ts.id }, data: { status: status as 'SUBMITTED', submittedAt: new Date(), totalMinutes: summary.total, billableMinutes: summary.billable, overtimeMinutes: summary.overtime } });
    const managerUserId = (await tx.user.findUnique({ where: { id: u.id }, select: { managerId: true } }))?.managerId ?? null;
    await createApproval(tx, { type: 'timesheet', entityType: 'timesheet', entityId: ts.id, title: `${u.name} — ${ts.periodType} timesheet ${ymd(ts.periodStart)} to ${ymd(ts.periodEnd)} (${(summary.total / 60).toFixed(1)}h)`, requestedById: u.id, managerUserId });
    return updated;
  });
  res.json({ data: r });
}));

/** Correction of approved/submitted time: never edited in place, always via an approved correction. */
timeRouter.post('/time/entries/:id/corrections', route(async (req, res) => {
  const u = currentUser(req);
  const e = await prisma.timeEntry.findUnique({ where: { id: intParam(req.params.id) } });
  if (!e || e.userId !== u.id) throw notFound();
  if (!e.locked) throw badRequest('This entry is not locked; edit it directly.');
  const body = z.object({ reason: z.string().trim().min(5).max(2000), startedAt: z.string(), endedAt: z.string() }).parse(req.body);
  const start = new Date(body.startedAt), end = new Date(body.endedAt);
  const minutes = validateManualEntry(start, end);
  const c = await prisma.$transaction(async (tx) => {
    const c = await tx.timeCorrection.create({ data: { timeEntryId: e.id, requestedById: u.id, reason: body.reason, before: { startedAt: e.startedAt, endedAt: e.endedAt, durationMinutes: e.durationMinutes }, after: { startedAt: start, endedAt: end, durationMinutes: minutes } } });
    const managerUserId = (await tx.user.findUnique({ where: { id: u.id }, select: { managerId: true } }))?.managerId ?? null;
    await createApproval(tx, { type: 'timesheet', entityType: 'time_correction', entityId: c.id, title: `Time correction by ${u.name}: ${e.durationMinutes} → ${minutes} min`, summary: body.reason, requestedById: u.id, managerUserId });
    return c;
  });
  res.status(201).json({ data: c });
}));

// Timesheets and time corrections share the 'timesheet' approval policy; dispatch on entityType.
registerApprovalEffects('timesheet', {
  onApproved: async (tx, r, actor) => {
    if (r.entityType === 'time_correction') {
      const c = await tx.timeCorrection.update({ where: { id: r.entityId }, data: { status: 'APPROVED', decidedById: actor.id, decidedAt: new Date() } });
      const after = c.after as { startedAt: string; endedAt: string; durationMinutes: number };
      const e = await tx.timeEntry.update({ where: { id: c.timeEntryId }, data: { startedAt: new Date(after.startedAt), endedAt: new Date(after.endedAt), durationMinutes: after.durationMinutes } });
      await tx.timeSegment.deleteMany({ where: { timeEntryId: e.id } });
      await tx.timeSegment.create({ data: { timeEntryId: e.id, startedAt: new Date(after.startedAt), endedAt: new Date(after.endedAt) } });
      await costEntry(tx, e);
      if (e.taskId) await recalcTaskTime(tx, e.taskId);
      if (e.timesheetId) {
        const sum = await tx.timeEntry.aggregate({ where: { timesheetId: e.timesheetId }, _sum: { durationMinutes: true } });
        await tx.timesheet.update({ where: { id: e.timesheetId }, data: { totalMinutes: sum._sum.durationMinutes ?? 0 } });
      }
      await audit(tx, actor.id, 'time.correction_applied', 'time_entry', e.id, { correctionId: c.id, before: c.before, after: c.after });
      return;
    }
    await tx.timesheet.update({ where: { id: r.entityId }, data: { status: 'APPROVED', reviewedById: actor.id, reviewedAt: new Date() } });
  },
  onRejected: async (tx, r, actor, decision, comment) => {
    if (r.entityType === 'time_correction') {
      await tx.timeCorrection.update({ where: { id: r.entityId }, data: { status: 'REJECTED', decidedById: actor.id, decidedAt: new Date() } });
      return;
    }
    await tx.timesheet.update({ where: { id: r.entityId }, data: { status: decision === 'REJECTED' ? 'REJECTED' : 'CORRECTION_REQUESTED', reviewedById: actor.id, reviewedAt: new Date(), reviewNote: comment } });
    await tx.timeEntry.updateMany({ where: { timesheetId: r.entityId }, data: { locked: false } });
  },
});

timeRouter.get('/time/timesheets/review', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'time.approve');
  const rows = await prisma.timesheet.findMany({ where: { status: 'SUBMITTED', ...(u.isAdmin ? {} : { user: { OR: [{ managerId: u.id }, ...(u.departmentId ? [{ employee: { departmentId: u.departmentId } }] : [])] } }) }, include: { user: { select: { id: true, name: true } } }, orderBy: { submittedAt: 'asc' } });
  res.json({ data: rows });
}));

// ------------------------------------------------------------------ workload & reports
timeRouter.get('/time/workload', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'time.view_team');
  const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), departmentId: z.coerce.number().int().optional() }).parse(req.query);
  const holidays = new Set((await prisma.holiday.findMany({ where: { date: { gte: dateOnly(q.from), lte: dateOnly(q.to) } } })).map((h) => ymd(h.date)!));
  const employees = await prisma.employee.findMany({
    where: { archived: false, userId: { not: null }, departmentId: q.departmentId, ...(u.isAdmin || scopeFor(u, 'time.view_team') === 'all' ? {} : { OR: [{ user: { managerId: u.id } }, ...(u.departmentId ? [{ departmentId: u.departmentId }] : [])] }) },
    include: { schedules: { orderBy: { effectiveFrom: 'desc' }, take: 1 }, leaveRequests: { where: { status: 'APPROVED', startDate: { lte: dateOnly(q.to) }, endDate: { gte: dateOnly(q.from) } } }, department: { select: { name: true } } },
  });
  const out = [];
  for (const e of employees) {
    const sched = e.schedules[0];
    const leave = new Set<string>();
    for (const l of e.leaveRequests) for (let d = ymd(l.startDate)!; d <= ymd(l.endDate)!; d = addDays(d, 1)) leave.add(d);
    const avail = availableMinutes(q.from, q.to, { weekdays: (sched?.weekdays as number[]) ?? [1, 2, 3, 4, 5], dailyMinutes: sched?.dailyMinutes ?? 480 }, holidays, leave);
    const [tasks, actual] = await Promise.all([
      prisma.task.findMany({ where: { archived: false, status: { not: 'Done' }, assignees: { some: { userId: e.userId!, role: 'assignee' } } }, select: { id: true, title: true, dueDate: true, estimatedHours: true, actualMinutes: true, startDate: true } }),
      prisma.timeEntry.aggregate({ where: { userId: e.userId!, status: 'STOPPED', startedAt: { gte: new Date(`${q.from}T00:00:00+05:30`), lt: new Date(`${addDays(q.to, 1)}T00:00:00+05:30`) } }, _sum: { durationMinutes: true } }),
    ]);
    // Allocation: remaining estimate of tasks due within (or before the end of) the period.
    const allocated = tasks.filter((t) => !t.dueDate || ymd(t.dueDate)! <= q.to).reduce((a, t) => a + Math.max(0, Number(t.estimatedHours) * 60 - t.actualMinutes), 0);
    const today = localDate(new Date(), TZ);
    out.push({
      employeeId: e.id, userId: e.userId, name: e.name, department: e.department?.name ?? null, availableMinutes: avail, allocatedMinutes: Math.round(allocated), actualMinutes: actual._sum.durationMinutes ?? 0,
      utilisationPct: utilisationPct(actual._sum.durationMinutes ?? 0, avail), allocationPct: utilisationPct(allocated, avail), band: workloadBand(allocated, avail),
      openTasks: tasks.length, overdueTasks: tasks.filter((t) => t.dueDate && ymd(t.dueDate)! < today).length, upcoming: tasks.filter((t) => t.dueDate && ymd(t.dueDate)! >= today).sort((a, b) => (a.dueDate! < b.dueDate! ? -1 : 1)).slice(0, 5),
      leaveDays: leave.size,
    });
  }
  res.json({ data: out });
}));

timeRouter.get('/time/reports/summary', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'time.reports');
  const q = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), groupBy: z.enum(['user', 'project', 'client', 'department', 'week', 'month']).default('user') }).parse(req.query);
  const entries = await prisma.timeEntry.findMany({
    where: { status: 'STOPPED', startedAt: { gte: new Date(`${q.from}T00:00:00+05:30`), lt: new Date(`${addDays(q.to, 1)}T00:00:00+05:30`) } },
    select: { userId: true, projectId: true, clientId: true, departmentId: true, startedAt: true, durationMinutes: true, billable: true, overtime: true, costAmount: true, user: { select: { name: true } }, project: { select: { name: true } }, client: { select: { name: true } }, department: { select: { name: true } } },
  });
  const groups = new Map<string, { key: string; label: string; minutes: number; billable: number; overtime: number; cost: number }>();
  for (const e of entries) {
    const day = localDate(e.startedAt, TZ);
    const [key, label] = q.groupBy === 'user' ? [String(e.userId), e.user.name] : q.groupBy === 'project' ? [String(e.projectId ?? 0), e.project?.name ?? 'No project'] : q.groupBy === 'client' ? [String(e.clientId ?? 0), e.client?.name ?? 'Internal'] : q.groupBy === 'department' ? [String(e.departmentId ?? 0), e.department?.name ?? 'Unassigned'] : q.groupBy === 'week' ? [addDays(day, 1 - isoWeekday(day)), `Week of ${addDays(day, 1 - isoWeekday(day))}`] : [day.slice(0, 7), day.slice(0, 7)];
    const g = groups.get(key) ?? { key, label, minutes: 0, billable: 0, overtime: 0, cost: 0 };
    g.minutes += e.durationMinutes; if (e.billable) g.billable += e.durationMinutes; if (e.overtime) g.overtime += e.durationMinutes;
    g.cost += e.costAmount ? Math.round(Number(e.costAmount) * 100) : 0;
    groups.set(key, g);
  }
  const showCost = can(u, 'time.rates.manage');
  // Completion & deadline achievement (not hours alone) for a balanced view of performance.
  const done = await prisma.task.findMany({ where: { completedAt: { gte: new Date(`${q.from}T00:00:00+05:30`), lt: new Date(`${addDays(q.to, 1)}T00:00:00+05:30`) } }, select: { dueDate: true, completedAt: true, estimatedHours: true, actualMinutes: true } });
  const onTime = done.filter((t) => !t.dueDate || ymd(t.completedAt)! <= ymd(t.dueDate)!).length;
  res.json({
    data: [...groups.values()].sort((a, b) => b.minutes - a.minutes).map((g) => ({ ...g, cost: showCost ? toDec(g.cost) : undefined })),
    tasks: { completed: done.length, onTimePct: done.length ? Math.round((onTime / done.length) * 1000) / 10 : null, estimatedHours: done.reduce((a, t) => a + Number(t.estimatedHours), 0), actualHours: Math.round(done.reduce((a, t) => a + t.actualMinutes, 0) / 6) / 10 },
    note: 'Hours are one input. Review quality, complexity, approved leave and delivered work alongside these figures.',
  });
}));

// ------------------------------------------------------------------ leave
timeRouter.post('/time/leave', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'leave.request');
  if (!u.employeeId) throw badRequest('Your user account is not linked to an employee profile.');
  const body = z.object({ leaveTypeId: z.number().int().positive(), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), halfDay: z.boolean().default(false), reason: z.string().max(2000).optional() }).parse(req.body);
  if (body.endDate < body.startDate) throw badRequest('End date must be on or after the start date.');
  const holidays = new Set((await prisma.holiday.findMany({ where: { date: { gte: dateOnly(body.startDate), lte: dateOnly(body.endDate) } } })).map((h) => ymd(h.date)!));
  const sched = await prisma.workSchedule.findFirst({ where: { employeeId: u.employeeId }, orderBy: { effectiveFrom: 'desc' } });
  const days = availableMinutes(body.startDate, body.endDate, { weekdays: (sched?.weekdays as number[]) ?? [1, 2, 3, 4, 5], dailyMinutes: 1 }, holidays);
  if (!days) throw badRequest('The selected dates contain no working days.');
  const lr = await prisma.$transaction(async (tx) => {
    const overlap = await tx.leaveRequest.findFirst({ where: { employeeId: u.employeeId!, status: { in: ['PENDING', 'APPROVED'] }, startDate: { lte: dateOnly(body.endDate) }, endDate: { gte: dateOnly(body.startDate) } } });
    if (overlap) throw conflict('You already have leave requested for these dates.');
    const lr = await tx.leaveRequest.create({ data: { employeeId: u.employeeId!, leaveTypeId: body.leaveTypeId, startDate: dateOnly(body.startDate), endDate: dateOnly(body.endDate), days: body.halfDay && days === 1 ? '0.5' : String(days), reason: body.reason } });
    const managerUserId = (await tx.user.findUnique({ where: { id: u.id }, select: { managerId: true } }))?.managerId ?? null;
    const a = await createApproval(tx, { type: 'leave', entityType: 'leave_request', entityId: lr.id, title: `${u.name}: leave ${body.startDate} → ${body.endDate} (${lr.days} day(s))`, summary: body.reason, requestedById: u.id, managerUserId });
    await tx.leaveRequest.update({ where: { id: lr.id }, data: { approvalId: a.id } });
    return lr;
  });
  res.status(201).json({ data: lr });
}));
registerApprovalEffects('leave', {
  onApproved: async (tx, r, actor) => {
    const lr = await tx.leaveRequest.update({ where: { id: r.entityId }, data: { status: 'APPROVED' }, include: { leaveType: true, employee: { include: { user: { select: { id: true, email: true, active: true } } } } } });
    const { employee } = lr;
    const to = employee.user ? (employee.user.active ? employee.user.email : null) : employee.email;
    if (!to) return;
    // Employees who turned on email for approval decisions already get one from notify().
    if (employee.user && (await tx.notificationPreference.findUnique({ where: { userId_type: { userId: employee.user.id, type: 'approval.decided' } } }))?.email) return;
    const from = ymd(lr.startDate), until = ymd(lr.endDate);
    await queueEmail(tx, `leave-approved-${lr.id}`, to, 'Your leave request has been accepted',
      `Hello ${employee.name},\n\nYour leave request has been accepted by ${actor.name}.\n\nLeave type: ${lr.leaveType.name}\nDates: ${from === until ? from : `${from} to ${until}`}\nDays: ${Number(lr.days)}\n\nDulan One`);
  },
  onRejected: async (tx, r) => { await tx.leaveRequest.update({ where: { id: r.entityId }, data: { status: 'REJECTED' } }); },
});

/** Pending leave requests the current user can accept or reject. */
timeRouter.get('/time/leave/to-review', route(async (req, res) => {
  const u = currentUser(req);
  const pending = await prisma.leaveRequest.findMany({
    where: { status: 'PENDING', approvalId: { not: null } }, orderBy: { startDate: 'asc' },
    select: { id: true, startDate: true, endDate: true, days: true, reason: true, approvalId: true, employee: { select: { name: true } }, leaveType: { select: { name: true } } },
  });
  const approvals = new Map((await prisma.approvalRequest.findMany({ where: { id: { in: pending.map((l) => l.approvalId!) } }, include: { steps: true } })).map((a) => [a.id, a]));
  const data = [];
  for (const l of pending) {
    const a = approvals.get(l.approvalId!);
    if (a && await canDecideApproval(prisma, u, a)) data.push(l);
  }
  res.json({ data });
}));

timeRouter.get('/time/leave/balances', route(async (req, res) => {
  const u = currentUser(req);
  if (!u.employeeId) return res.json({ data: [] });
  const year = new Date().getFullYear();
  const [types, taken] = await Promise.all([
    prisma.leaveType.findMany({ where: { active: true } }),
    prisma.leaveRequest.groupBy({ by: ['leaveTypeId'], where: { employeeId: u.employeeId, status: 'APPROVED', startDate: { gte: dateOnly(`${year}-01-01`), lte: dateOnly(`${year}-12-31`) } }, _sum: { days: true } }),
  ]);
  res.json({ data: types.map((t) => { const used = Number(taken.find((x) => x.leaveTypeId === t.id)?._sum.days ?? 0); return { leaveTypeId: t.id, name: t.name, entitlement: Number(t.annualDays), used, remaining: Number(t.annualDays) - used }; }) });
}));

