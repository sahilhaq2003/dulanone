/**
 * Background jobs on MySQL (no Redis required). Jobs are claimed with
 * SELECT … FOR UPDATE SKIP LOCKED, so several workers never run the same job;
 * unique keys prevent duplicate enqueueing; failures retry with back-off and
 * end as DEAD after maxAttempts. A scheduler enqueues periodic sweeps with
 * time-bucketed unique keys so each sweep runs once per period.
 */
import { campaignSweep } from '../modules/campaigns/service.js';
import { followUpSweep } from '../modules/pipeline/router.js';
import { overdueFollowUpSweep, staleOverdueEmail } from '../modules/leads/service.js';
import os from 'node:os';
import { retryDelayMs, canPublish, localDate, addDays } from '@dulan/domain';
import { prisma, logger, Prisma, dateOnly, ymd } from '../lib/core.js';
import { notify, enqueueJob, usersWithPermission, audit } from '../lib/services.js';
import { sendEmail, claudeComplete, triggerN8n, metaPublish, signedMediaToken, recordRun, googleCalendarInsert } from '../integrations/index.js';
import { env } from '../config/env.js';
import { currentContentHash, markPublishedIfComplete } from '../modules/social/router.js';
import { attendanceIdleSweep } from '../modules/time/attendance.js';
import { targetSweep } from '../modules/targets/router.js';
import { salesUpkeep, stageDurationSweep, targetWarningSweep } from '../modules/sales/sweeps.js';
import { targetSettings } from '../modules/targets/service.js';

type Handler = (payload: Record<string, any>, lastAttempt: boolean) => Promise<void>;
const WORKER = `${os.hostname()}-${process.pid}`;
const TZ = 'Asia/Colombo';

const handlers: Record<string, Handler> = {
  async 'email.send'({ eventKey }, lastAttempt) {
    const m = await prisma.emailOutbox.findUnique({ where: { eventKey } });
    if (!m || m.status === 'sent' || m.status === 'cancelled') return;
    const stale = await staleOverdueEmail(m);
    if (stale) { await prisma.emailOutbox.update({ where: { id: m.id }, data: { status: 'cancelled', lastError: stale } }); return; }
    let r: 'sent' | 'skipped';
    try { r = await sendEmail(m.recipient, m.subject, m.body); }
    catch (e) {
      // Keep the failure on the email itself; the job retries with back-off until its last attempt.
      await prisma.emailOutbox.update({ where: { id: m.id }, data: { status: lastAttempt ? 'failed' : 'retrying', attempts: { increment: 1 }, lastError: (e as Error).message.slice(0, 250) } });
      throw e;
    }
    await prisma.emailOutbox.update({ where: { id: m.id }, data: { status: r, attempts: { increment: 1 }, sentAt: r === 'sent' ? new Date() : null, lastError: r === 'sent' ? null : 'Email sending is not configured.' } });
  },

  async 'social.publish'({ publishJobId }) {
    // Claim the job row; a second worker or a duplicate enqueue sees PUBLISHING/PUBLISHED and stops.
    const claimed = await prisma.publishJob.updateMany({ where: { id: publishJobId, status: { in: ['QUEUED', 'FAILED'] } }, data: { status: 'PUBLISHING', attempts: { increment: 1 } } });
    if (!claimed.count) return;
    const job = await prisma.publishJob.findUniqueOrThrow({ where: { id: publishJobId }, include: { contentItem: { include: { versions: { orderBy: { version: 'desc' }, take: 1 } } }, socialAccount: true } });
    const blocked = canPublish({ statusKey: job.contentItem.statusKey, approvalHash: job.contentItem.approvalHash, currentHash: await currentContentHash(prisma, job.contentItemId) }, { approvalHash: job.approvalHash, status: 'QUEUED' });
    if (blocked) {
      await prisma.publishJob.update({ where: { id: job.id }, data: { status: 'CANCELLED', lastError: blocked } });
      return;
    }
    try {
      if (!job.socialAccount) throw new Error('No connected account for this platform.');
      const fileIds = (job.contentItem.versions[0]?.assetFileIds as number[] | null) ?? [];
      const files = await prisma.fileObject.findMany({ where: { id: { in: fileIds }, deletedAt: null } });
      const base = (env.API_PUBLIC_URL ?? '').replace(/\/$/, '');
      if (!base) throw new Error('API_PUBLIC_URL must be set so Meta can fetch approved media.');
      const url = (id: number) => `${base}/api/public/media/${signedMediaToken(id)}`;
      const caption = [job.contentItem.caption, job.contentItem.hashtags].filter(Boolean).join('\n\n');
      const video = files.find((f) => f.mime.startsWith('video/'));
      const r = await metaPublish(job.socialAccount, { caption, imageUrls: files.filter((f) => f.mime.startsWith('image/')).map((f) => url(f.id)), videoUrl: video ? url(video.id) : null });
      await prisma.$transaction(async (tx) => {
        await tx.publishJob.update({ where: { id: job.id }, data: { status: 'PUBLISHED', externalPostId: r.externalId, postUrl: r.url, publishedAt: new Date(), lastError: null } });
        await markPublishedIfComplete(tx, job.contentItemId, r.url);
      });
      await recordRun('meta', 'publish', 'ok', { entityType: 'content_item', entityId: job.contentItemId, externalId: r.externalId });
      await notify({ userIds: await usersWithPermission('social.publish'), type: 'publish.succeeded', title: `Published to ${job.platform}`, body: job.contentItem.title, entityType: 'content_item', entityId: job.contentItemId, link: `/social/content/${job.contentItemId}`, dedupeKey: `published-${job.id}` });
    } catch (e) {
      const msg = (e as Error).message;
      const final = job.attempts >= 3;
      await prisma.publishJob.update({ where: { id: job.id }, data: { status: 'FAILED', lastError: msg } });
      await recordRun('meta', 'publish', 'error', { entityType: 'content_item', entityId: job.contentItemId, error: msg });
      if (!final) await enqueueJob(prisma, 'social.publish', { publishJobId: job.id }, { runAt: new Date(Date.now() + retryDelayMs(job.attempts)), uniqueKey: `publish:${job.id}:retry:${job.attempts}` });
      else await notify({ userIds: await usersWithPermission('social.publish'), type: 'publish.failed', title: `Publishing failed: ${job.contentItem.title}`, body: `${job.platform}: ${msg}`, entityType: 'content_item', entityId: job.contentItemId, link: '/social/publishing', dedupeKey: `publish-failed-${job.id}` });
    }
  },

  async 'social.manual_reminder'({ publishJobId }) {
    const job = await prisma.publishJob.findUnique({ where: { id: publishJobId }, include: { contentItem: true } });
    if (!job || job.status !== 'MANUAL_PENDING') return;
    await notify({ userIds: await usersWithPermission('social.publish'), type: 'deadline.upcoming', title: `Manual post due: ${job.contentItem.title}`, body: `${job.platform} at ${job.scheduledAt.toISOString()}. Publish it, then confirm with the post URL.`, entityType: 'content_item', entityId: job.contentItemId, link: '/social/publishing', dedupeKey: `manual-${job.id}-${job.scheduledAt.getTime()}` });
  },

  async 'ai.claude'({ generationId }) {
    const g = await prisma.aiGeneration.update({ where: { id: generationId }, data: { status: 'running', attempts: { increment: 1 } } });
    const tpl = g.promptKey ? await prisma.promptTemplate.findUnique({ where: { key: g.promptKey } }) : null;
    const input = g.input as Record<string, any>;
    const system = 'You are a senior social media strategist and copywriter for a Sri Lankan digital agency. Write clear, accurate, brand-safe marketing text. Never invent statistics, prices, testimonials or claims that are not in the brief. Output plain text.';
    const context = JSON.stringify({ client: input.client, content: input.content, research: input.research }, null, 2);
    const prompt = tpl ? tpl.template.replace(/\{\{(\w+)\}\}/g, (_m, k) => String(k === 'context' ? context : input[k] ?? input.client?.[k] ?? input.content?.[k] ?? '')) : `Task: ${g.purpose}${input.purpose === 'design_prompt' ? ' (write a detailed prompt for a separate image-generation service; do not claim to create images)' : ''}.\nProduce ${input.variants ?? 1} option(s).\nAdditional instructions: ${input.instructions ?? 'none'}\n\nContext:\n${context}`;
    try {
      const r = await claudeComplete(system, prompt, 2000);
      await prisma.aiGeneration.update({ where: { id: g.id }, data: { status: 'succeeded', output: r.text, model: r.model, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costUsd: r.costUsd, error: null } });
      await notify({ userIds: [g.createdById], type: 'ai.completed', title: `AI ${g.purpose} ready for review`, body: 'Review and edit before applying.', entityType: 'content_item', entityId: g.contentItemId ?? undefined, link: g.contentItemId ? `/social/content/${g.contentItemId}` : '/social/ai' });
    } catch (e) {
      await prisma.aiGeneration.update({ where: { id: g.id }, data: { status: 'failed', error: (e as Error).message } });
      throw e;
    }
  },

  async 'ai.n8n'({ generationId }) {
    const g = await prisma.aiGeneration.update({ where: { id: generationId }, data: { status: 'running', attempts: { increment: 1 } } });
    const base = (env.API_PUBLIC_URL ?? '').replace(/\/$/, '');
    try {
      const r = await triggerN8n({ generationId: g.id, purpose: g.purpose, promptKey: g.promptKey, input: g.input, callbackUrl: `${base}/api/integrations/n8n/callback`, callbackToken: g.callbackToken });
      if (r.executionId) await prisma.aiGeneration.update({ where: { id: g.id }, data: { n8nExecutionId: String(r.executionId) } });
    } catch (e) {
      await prisma.aiGeneration.update({ where: { id: g.id }, data: { status: 'failed', error: (e as Error).message } });
      throw e;
    }
  },

  async 'calendar.sync'({ meetingId }) {
    const m = await prisma.meeting.findUnique({ where: { id: meetingId }, include: { attendees: { include: { user: { select: { email: true } } } } } });
    if (!m || m.googleEventId) return;
    const id = await googleCalendarInsert({ summary: m.title, description: m.notes ?? undefined, start: m.startAt, end: m.endAt, attendees: m.attendees.map((a) => a.user.email) });
    if (id) await prisma.meeting.update({ where: { id: m.id }, data: { googleEventId: id } });
  },

  /** Targets: completions, behind-schedule and deadline alerts, approval reminders, follow-up digests (own job so a failure never blocks the main sweep). */
  async 'targets.sweep'() {
    const r = await targetSweep();
    await audit(prisma, null, 'jobs.targets_sweep', 'system', localDate(new Date(), TZ), r);
  },

  /** Sales and research target warnings: what is open in the afternoon, the result after the working day. */
  async 'sales.targets'({ kind }) {
    const r = await targetWarningSweep(kind === 'evening' ? 'evening' : 'afternoon');
    await audit(prisma, null, 'jobs.sales_targets', 'system', localDate(new Date(), TZ), { kind, ...r });
  },

  /** Daily sweep: deadlines, overdue tasks, invoices, renewals, unsubmitted timesheets, recurring tasks, escalations. */
  async 'sweep.daily'() {
    const today = localDate(new Date(), TZ);
    const d = dateOnly(today);
    const tomorrow = dateOnly(addDays(today, 1));
    const dueSoon = await prisma.task.findMany({ where: { archived: false, status: { not: 'Done' }, dueDate: { gte: d, lte: tomorrow } }, include: { assignees: true } });
    for (const t of dueSoon) await notify({ userIds: t.assignees.map((a) => a.userId), type: 'deadline.upcoming', title: `Due ${ymd(t.dueDate) === today ? 'today' : 'tomorrow'}: ${t.title}`, body: 'Task deadline approaching.', entityType: 'task', entityId: t.id, link: `/tasks/${t.id}`, dedupeKey: `due-${t.id}-${today}` });
    const overdue = await prisma.task.findMany({ where: { archived: false, status: { not: 'Done' }, dueDate: { lt: d } }, include: { assignees: true, project: { select: { managerId: true } } } });
    for (const t of overdue) await notify({ userIds: [...t.assignees.map((a) => a.userId), t.project?.managerId], type: 'task.overdue', title: `Overdue: ${t.title}`, body: `Was due ${ymd(t.dueDate)}.`, entityType: 'task', entityId: t.id, link: `/tasks/${t.id}`, dedupeKey: `overdue-${t.id}-${today}` });
    const late = await prisma.project.findMany({ where: { archived: false, status: { in: ['Planning', 'In progress'] }, dueDate: { lt: d } } });
    for (const p of late) await notify({ userIds: [p.managerId], type: 'project.delay', title: `Project past deadline: ${p.name}`, body: `Deadline was ${ymd(p.dueDate)}; progress ${p.progress}%.`, entityType: 'project', entityId: p.id, link: `/projects/${p.id}`, dedupeKey: `project-late-${p.id}-${today}` });
    const finance = await usersWithPermission('finance.invoices.manage');
    const invoices = await prisma.invoice.findMany({ where: { status: { in: ['ISSUED', 'PARTIAL'] }, dueDate: { lte: dateOnly(addDays(today, 3)) } }, include: { client: { select: { name: true, accountManagerId: true } } } });
    for (const i of invoices) await notify({ userIds: [...finance, i.client.accountManagerId], type: ymd(i.dueDate)! < today ? 'payment.outstanding' : 'invoice.due', title: `${ymd(i.dueDate)! < today ? 'Overdue' : 'Due soon'}: ${i.number}`, body: `${i.client.name} — LKR ${i.total} due ${ymd(i.dueDate)}`, entityType: 'invoice', entityId: i.id, link: `/finance/invoices/${i.id}`, dedupeKey: `inv-${i.id}-${today}` });
    const renewals = await prisma.clientSubscription.findMany({ where: { status: 'Active', renewalDate: { gte: d, lte: dateOnly(addDays(today, 7)) } }, include: { client: { select: { name: true, accountManagerId: true } }, package: { select: { name: true } } } });
    for (const s of renewals) await notify({ userIds: [s.client.accountManagerId, ...finance], type: 'service.renewal', title: `Renewal due: ${s.client.name}`, body: `${s.package.name} renews ${ymd(s.renewalDate)}. Confirm with the client before invoicing.`, entityType: 'subscription', entityId: s.id, dedupeKey: `renewal-${s.id}-${ymd(s.renewalDate)}` });
    const meetings = await prisma.meeting.findMany({ where: { startAt: { gte: new Date(), lte: new Date(Date.now() + 86400_000) } }, include: { attendees: true } });
    for (const m of meetings) await notify({ userIds: [m.organizerId, ...m.attendees.map((a) => a.userId)], type: 'meeting.upcoming', title: `Meeting: ${m.title}`, body: m.startAt.toISOString(), entityType: 'meeting', entityId: m.id, dedupeKey: `meeting-${m.id}` });
    // Timesheet reminder on Mondays for last week's sheet.
    if (new Date(`${today}T00:00:00Z`).getUTCDay() === 1) {
      const lastWeek = addDays(today, -7);
      const staff = await prisma.user.findMany({ where: { active: true, kind: 'STAFF', timeEntries: { some: { startedAt: { gte: new Date(`${lastWeek}T00:00:00+05:30`) } } } }, select: { id: true } });
      for (const s of staff) {
        const ts = await prisma.timesheet.findFirst({ where: { userId: s.id, periodType: 'weekly', periodStart: dateOnly(lastWeek), status: { in: ['SUBMITTED', 'APPROVED'] } } });
        if (!ts) await notify({ userIds: [s.id], type: 'timesheet.unsubmitted', title: 'Submit last week’s timesheet', body: `Week starting ${lastWeek}.`, link: '/time/timesheets', dedupeKey: `ts-${s.id}-${lastWeek}` });
      }
    }
    // Recurring tasks: create the next occurrence when the current one is done.
    const recurring = await prisma.task.findMany({ where: { recurrenceRule: { not: null }, status: 'Done', archived: false }, include: { assignees: true } });
    for (const t of recurring) {
      const step = t.recurrenceRule === 'daily' ? 1 : t.recurrenceRule === 'weekly' ? 7 : 30;
      const nextDue = t.dueDate ? addDays(ymd(t.dueDate)!, step) : addDays(today, step);
      const key = `recur-${t.id}-${nextDue}`;
      if (await prisma.activity.findFirst({ where: { entityType: 'task', entityId: t.id, kind: 'recurrence', body: key } })) continue;
      await prisma.$transaction(async (tx) => {
        const n = await tx.task.create({ data: { title: t.title, projectId: t.projectId, description: t.description, priority: t.priority, dueDate: dateOnly(nextDue), estimatedHours: t.estimatedHours, recurrenceRule: t.recurrenceRule, tags: t.tags ?? undefined, createdById: t.createdById } });
        for (const a of t.assignees) await tx.taskAssignee.create({ data: { taskId: n.id, userId: a.userId, role: a.role } });
        await tx.task.update({ where: { id: t.id }, data: { recurrenceRule: null } });
        await tx.activity.create({ data: { entityType: 'task', entityId: t.id, kind: 'recurrence', body: key } });
      });
    }
    // Escalations for approvals waiting past their due time.
    const rules = await prisma.escalationRule.findMany({ where: { active: true, eventType: 'approval_overdue' } });
    for (const rule of rules) {
      const overdueApprovals = await prisma.approvalRequest.findMany({ where: { status: 'PENDING', dueAt: { lt: new Date(Date.now() - rule.afterMinutes * 60_000) } }, include: { requestedBy: { select: { managerId: true } } } });
      const targets = rule.notifyRoleKey ? (await prisma.user.findMany({ where: { active: true, role: { key: rule.notifyRoleKey } }, select: { id: true } })).map((x) => x.id) : [];
      for (const a of overdueApprovals) await notify({ userIds: [...targets, rule.notifyManager ? a.requestedBy.managerId : null], type: 'approval.pending', title: `Escalated: ${a.title}`, body: `Waiting since ${a.createdAt.toISOString().slice(0, 10)}.`, entityType: 'approval', entityId: a.id, link: `/approvals/${a.id}`, dedupeKey: `escalate-${a.id}-${today}` });
    }
    // Budget warnings
    const ads = await prisma.adCampaign.findMany({ where: { status: 'Active' }, include: { metrics: { select: { spend: true } } } });
    for (const c of ads) {
      const spent = c.metrics.reduce((a, m) => a + Number(m.spend), 0);
      if (Number(c.allocated) > 0 && spent / Number(c.allocated) >= 0.85) await notify({ userIds: await usersWithPermission('social.ads.manage'), type: 'budget.warning', title: `Ad budget ${spent > Number(c.allocated) ? 'exceeded' : 'at 85%'}: ${c.name}`, body: `Spent LKR ${spent.toFixed(2)} of ${c.allocated}.`, entityType: 'ad_campaign', entityId: c.id, dedupeKey: `budget-${c.id}-${today}` });
    }
    // Campaigns: trial statuses and milestones, overdue lead outreach, overdue training.
    const campaigns = await campaignSweep();
    const followUps = await followUpSweep();
    await audit(prisma, null, 'jobs.daily_sweep', 'system', today, { dueSoon: dueSoon.length, overdue: overdue.length, invoices: invoices.length, renewals: renewals.length, campaigns, followUps });
  },
};

async function claimNext(): Promise<{ id: number; type: string; payload: Prisma.JsonValue; attempts: number; maxAttempts: number } | null> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: number }[]>`SELECT id FROM jobs WHERE status IN ('PENDING','FAILED') AND runAt <= UTC_TIMESTAMP(3) ORDER BY runAt LIMIT 1 FOR UPDATE SKIP LOCKED`;
    if (!rows.length) return null;
    return tx.job.update({ where: { id: Number(rows[0].id) }, data: { status: 'RUNNING', lockedBy: WORKER, lockedAt: new Date(), attempts: { increment: 1 } } });
  });
}

export async function runOnce(): Promise<boolean> {
  const job = await claimNext();
  if (!job) return false;
  const h = handlers[job.type];
  try {
    if (!h) throw new Error(`No handler for job type ${job.type}`);
    await h((job.payload ?? {}) as Record<string, any>, job.attempts >= job.maxAttempts);
    await prisma.job.update({ where: { id: job.id }, data: { status: 'SUCCEEDED', finishedAt: new Date(), lastError: null } });
  } catch (e) {
    const dead = job.attempts >= job.maxAttempts;
    await prisma.job.update({ where: { id: job.id }, data: { status: dead ? 'DEAD' : 'FAILED', lastError: (e as Error).stack?.slice(0, 4000) ?? String(e), runAt: new Date(Date.now() + retryDelayMs(job.attempts)) } });
    logger.warn({ jobId: job.id, type: job.type, err: (e as Error).message, dead }, 'Job failed');
  }
  return true;
}

/** Releases jobs left RUNNING by a crashed worker. */
async function recoverStale() {
  await prisma.job.updateMany({ where: { status: 'RUNNING', lockedAt: { lt: new Date(Date.now() - 15 * 60_000) } }, data: { status: 'FAILED', lastError: 'Worker stopped while running; retrying.' } });
}

let lastAttendanceSweepMinute = '';
let nextOverdueSweep = 0;
async function schedule() {
  const now = new Date();
  const local = new Date(now.getTime() + 330 * 60_000);
  // Daily sweep once per local day after 07:00 Asia/Colombo.
  if (local.getUTCHours() >= 7) await enqueueJob(prisma, 'sweep.daily', {}, { uniqueKey: `sweep.daily:${local.toISOString().slice(0, 10)}` });
  // Target alerts once per local day after 09:30, when the working day has started.
  if (local.getUTCHours() * 60 + local.getUTCMinutes() >= 570) await enqueueJob(prisma, 'targets.sweep', {}, { uniqueKey: `targets.sweep:${local.toISOString().slice(0, 10)}` });
  // Target warnings: two hours before the working day ends, and after it has ended.
  const { dayEndHour } = await targetSettings(), hour = local.getUTCHours() + local.getUTCMinutes() / 60, localDay = local.toISOString().slice(0, 10);
  if (hour >= dayEndHour - 2 && hour < dayEndHour) await enqueueJob(prisma, 'sales.targets', { kind: 'afternoon' }, { uniqueKey: `sales.targets:afternoon:${localDay}` });
  if (hour >= dayEndHour) await enqueueJob(prisma, 'sales.targets', { kind: 'evening' }, { uniqueKey: `sales.targets:evening:${localDay}` });
  // Row locking makes this safe when more than one worker runs the sweep.
  const minute = now.toISOString().slice(0, 16);
  if (minute !== lastAttendanceSweepMinute) {
    lastAttendanceSweepMinute = minute;
    await attendanceIdleSweep(now);
  }
  // Overdue follow-ups are checked every 5 minutes (unique keys prevent repeats). A failure must not hold up other jobs.
  if (now.getTime() >= nextOverdueSweep) {
    nextOverdueSweep = now.getTime() + 5 * 60_000;
    try { await overdueFollowUpSweep(now); } catch (e) { logger.error({ err: (e as Error).message }, 'Overdue follow-up check failed'); }
    try { await salesUpkeep(); await stageDurationSweep(now); } catch (e) { logger.error({ err: (e as Error).message }, 'Sales check failed'); }
  }
}

let stopping = false;
export function startWorker(): () => void {
  let timer: NodeJS.Timeout;
  const loop = async () => {
    if (stopping) return;
    try {
      await recoverStale();
      await schedule();
      for (let i = 0; i < 20 && (await runOnce()); i++) { /* drain a batch */ }
    } catch (e) { logger.error({ e }, 'Worker loop error'); }
    timer = setTimeout(loop, 5000);
  };
  timer = setTimeout(loop, 1000);
  logger.info({ worker: WORKER }, 'Background job worker started');
  return () => { stopping = true; clearTimeout(timer); };
}

if (process.argv[1]?.endsWith('worker.ts') || process.argv[1]?.endsWith('worker.js')) {
  startWorker();
}
