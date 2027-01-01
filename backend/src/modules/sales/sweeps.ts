/** Scheduled sales warnings. Every message has a key, so a repeated run never sends it twice. */
import { expectedByNow, localYmd, periodWindow, remainingText, stageClock } from '@dulan/domain';
import { logger, prisma } from '../../lib/core.js';
import { notify, usersWithPermission } from '../../lib/services.js';
import { confirmPaidWins, reconcileFollowUps, salesSettings } from './service.js';
import { loadPeople, PerformanceContext, records, stageCalendar } from './performance.js';

const plural = (n: number, a: string, b: string) => `${n} ${n === 1 ? a : b}`;

/** Leads close to or over the permitted stage duration. The timer itself never moves a lead. */
export async function stageDurationSweep(now = new Date()): Promise<{ approaching: number; exceeded: number }> {
  const [s, calendar, leads] = await Promise.all([
    salesSettings(), stageCalendar(),
    prisma.lead.findMany({ where: { archived: false, ownerId: { not: null }, stageEnteredAt: { not: null }, stage: { isWon: false, isLost: false } }, select: { id: true, name: true, ownerId: true, stageEnteredAt: true, stage: { select: { key: true, name: true } }, owner: { select: { name: true, active: true } } } }),
  ]);
  const due = leads.map((l) => ({ l, c: stageClock({ stageKey: l.stage.key, enteredAt: l.stageEnteredAt, assigned: true, limits: s.limits, mode: s.dayMode, calendar }, now) })).filter(({ c }) => c.state === 'approaching' || c.state === 'exceeded');
  const key = (x: (typeof due)[number]) => `stage-${x.c.state}-${x.l.id}-${x.l.stageEnteredAt!.getTime()}-${x.l.ownerId}`;
  const told = new Set((await prisma.notification.findMany({ where: { dedupeKey: { in: due.map(key) } }, select: { dedupeKey: true } })).map((n) => n.dedupeKey));
  const fresh = due.filter((x) => !told.has(key(x)));
  for (const x of fresh) if (x.l.owner?.active) await notify({
    userIds: [x.l.ownerId], type: x.c.state === 'exceeded' ? 'sales.warning.stage' : 'sales.warning.stage_soon', title: x.c.state === 'exceeded' ? `Stage duration exceeded: ${x.l.name}` : `Stage duration ends soon: ${x.l.name}`,
    body: x.c.state === 'exceeded' ? `This lead has exceeded its permitted stage duration (${x.l.stage.name}, ${x.c.limitDays} days).` : `${x.l.stage.name} allows ${x.c.limitDays} days. Record the next step in time.`, entityType: 'lead', entityId: x.l.id, link: `/sales/leads/${x.l.id}`, dedupeKey: key(x),
  });
  // Management gets one summary a day instead of a message per lead.
  const exceeded = due.filter((x) => x.c.state === 'exceeded');
  if (exceeded.length) {
    const by = new Map<string, number>();
    for (const x of exceeded) by.set(x.l.owner?.name ?? 'Unassigned', (by.get(x.l.owner?.name ?? 'Unassigned') ?? 0) + 1);
    await notify({ userIds: await usersWithPermission('sales.performance.view'), type: 'sales.warning.stage_summary', title: `${plural(exceeded.length, 'lead has', 'leads have')} exceeded the permitted stage duration`, body: [...by].map(([n, c]) => `${n}: ${c}`).join(', ').slice(0, 1000), link: '/sales/performance?metric=overdue_leads', dedupeKey: `stage-summary-${localYmd(now)}` });
  }
  return { approaching: due.length - exceeded.length, exceeded: exceeded.length };
}

/** afternoon: what is still open today. evening: final result, only after the working period has ended. */
export async function targetWarningSweep(kind: 'afternoon' | 'evening', now = new Date()): Promise<{ notified: number }> {
  const people = await loadPeople({ active: true }), today = localYmd(now), ctx = await PerformanceContext.load(people, today, today, now);
  let notified = 0;
  const missed: string[] = [];
  for (const p of people) for (const type of ctx.types(p, today)) {
    try {
      const unit = type === 'research' ? ['valid lead', 'valid leads'] as const : ['new contact', 'new contacts'] as const;
      const link = `/sales/performance/me?type=${type}`;
      const week = periodWindow('weekly', today), month = periodWindow('monthly', today);
      const rows = await records(type === 'research' ? 'research_valid' : 'contacts', { from: week.start < month.start ? week.start : month.start, to: today, users: [p.id] });
      const done = (from: string) => rows.filter((r) => localYmd(r.at!) >= from).length;
      const target = ctx.planned(p, type, 'daily', today).target, actual = done(today);
      if (!target) continue;
      const send = async (key: string, t: string, title: string, body: string) => { await notify({ userIds: [p.id], type: t, title, body, link, dedupeKey: `target-${key}-${type}-${today}` }); notified++; };
      if (kind === 'afternoon') { if (actual < target) await send('remaining', 'sales.warning.daily', 'Daily target is incomplete', remainingText(target - actual, unit[0], unit[1])); continue; }
      if (!ctx.dayFinished) continue;
      if (actual < target) { await send('missed', 'sales.warning.missed', 'Daily target missed', `${actual} of ${target} ${unit[1]} today.`); missed.push(`${p.name}: ${actual}/${target} ${unit[1]}`); }
      for (const period of ['weekly', 'monthly'] as const) {
        const w = ctx.planned(p, type, period, today), days = ctx.workdaysIn(p, w.start, w.end), got = done(w.start), expected = expectedByNow(w.target, days, today, true);
        // Once a week and month: on the last working day, and for the month also at its half-way point.
        const last = days[days.length - 1] === today, half = period === 'monthly' && days[Math.floor(days.length / 2) - 1] === today;
        if (got < expected && (last || half)) await send(period, 'sales.warning.period', `${period === 'weekly' ? 'Weekly' : 'Monthly'} progress is below plan`, `${got} of ${expected} ${unit[1]} expected by now (target ${w.target}).`);
      }
      const wins = type === 'acquisition' ? ctx.plannedWins(p, today) : 0;
      if (wins) {
        const days = ctx.workdaysIn(p, month.start, month.end), won = (await records('won', { from: month.start, to: today, users: [p.id] })).length, expected = expectedByNow(wins, days, today, true);
        if (won < expected && (days[days.length - 1] === today || days[Math.floor(days.length / 2) - 1] === today)) await send('wins', 'sales.warning.period', 'Monthly winning target is below plan', `${won} of ${expected} wins expected by now (target ${wins}).`);
      }
    } catch (e) { logger.error({ userId: p.id, err: (e as Error).message }, 'Target warning failed'); }
  }
  if (missed.length) await notify({ userIds: await usersWithPermission('sales.performance.view'), type: 'sales.warning.missed_summary', title: `${plural(missed.length, 'daily target', 'daily targets')} missed today`, body: missed.join('; ').slice(0, 1000), link: '/sales/performance?tab=missed', dedupeKey: `target-missed-summary-${today}` });
  return { notified };
}

/** Repairs and payment confirmations that other modules may have triggered. */
export async function salesUpkeep(): Promise<{ followUps: number; wins: number }> { return { followUps: await reconcileFollowUps(), wins: await confirmPaidWins() }; }
