/**
 * Sales & marketing targets: periods, working days, pacing status and
 * distribution of a monthly target into weekly and daily targets.
 * Pure functions shared by the API (calculations) and the web app (labels).
 */
import { addDays, isoWeekday } from './time.js';

export type TargetPeriod = 'daily' | 'weekly' | 'monthly' | 'custom';
export type TargetStatus = 'completed' | 'on_track' | 'at_risk' | 'behind' | 'not_started';
export type TargetDirection = 'higher' | 'lower';

export const TARGET_PERIODS: TargetPeriod[] = ['daily', 'weekly', 'monthly', 'custom'];
export const TARGET_PRIORITIES = ['Low', 'Medium', 'High', 'Critical'] as const;
export const TARGET_LIFECYCLE = ['Active', 'Paused', 'Cancelled', 'Archived'] as const;
export const TARGET_STATUS_LABEL: Record<TargetStatus, string> = { completed: 'Completed', on_track: 'On track', at_risk: 'At risk', behind: 'Behind schedule', not_started: 'Not started' };

/** Calendar window of a period that contains `date` (weeks run Monday–Sunday). */
export function periodWindow(period: Exclude<TargetPeriod, 'custom'>, date: string): { start: string; end: string } {
  if (period === 'daily') return { start: date, end: date };
  if (period === 'weekly') {
    const start = addDays(date, 1 - isoWeekday(date));
    return { start, end: addDays(start, 6) };
  }
  const start = `${date.slice(0, 7)}-01`;
  const next = new Date(`${start}T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { start, end: addDays(next.toISOString().slice(0, 10), -1) };
}

/** Moves a reference date by whole periods (for the dashboard's ← → navigation). */
export function shiftPeriod(period: Exclude<TargetPeriod, 'custom'>, date: string, steps: number): string {
  if (period === 'daily') return addDays(date, steps);
  if (period === 'weekly') return addDays(date, steps * 7);
  const d = new Date(`${date.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + steps);
  return d.toISOString().slice(0, 10);
}

export interface WorkCalendar { workdays: number[]; holidays: Set<string> | string[] }
const holidaySet = (c: WorkCalendar) => (c.holidays instanceof Set ? c.holidays : new Set(c.holidays));

export function isWorkingDay(date: string, cal: WorkCalendar): boolean {
  return cal.workdays.includes(isoWeekday(date)) && !holidaySet(cal).has(date);
}

/** Working days from start to end inclusive. */
export function workingDays(start: string, end: string, cal: WorkCalendar): string[] {
  const out: string[] = [];
  const hs = holidaySet(cal);
  for (let d = start, i = 0; d <= end && i < 1200; d = addDays(d, 1), i++) if (cal.workdays.includes(isoWeekday(d)) && !hs.has(d)) out.push(d);
  return out;
}

/**
 * Working time elapsed in [start, end] as of `today` + `dayFraction` (0–1 of
 * today's business hours already passed). Days before today count fully.
 */
export function elapsedWorkingDays(start: string, end: string, today: string, dayFraction: number, cal: WorkCalendar): number {
  if (today < start) return 0;
  const days = workingDays(start, end, cal);
  if (today > end) return days.length;
  const before = days.filter((d) => d < today).length;
  return before + (days.includes(today) ? Math.max(0, Math.min(1, dayFraction)) : 0);
}

/** Share of today's business hours already passed (local hour as a decimal, e.g. 13.5). */
export function businessDayFraction(localHour: number, startHour = 9, endHour = 17): number {
  if (endHour <= startHour) return localHour >= endHour ? 1 : 0;
  return Math.max(0, Math.min(1, (localHour - startHour) / (endHour - startHour)));
}

export interface ProgressInput {
  target: number;
  achieved: number;
  start: string;
  end: string;
  today: string;
  dayFraction: number;
  calendar: WorkCalendar;
  direction?: TargetDirection;
  /** Pace thresholds as ratios of expected progress (defaults 0.9 and 0.7). */
  onTrackRatio?: number;
  atRiskRatio?: number;
}
export interface ProgressResult {
  status: TargetStatus;
  pct: number;
  remaining: number;
  expected: number;
  expectedPct: number;
  totalDays: number;
  elapsedDays: number;
  remainingDays: number;
  requiredPerDay: number | null;
  ended: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Status from elapsed working days and expected progress, not completion
 * alone: a target at 40% halfway through the month is behind, while 40% on
 * day 3 of 20 is on track.
 */
export function evaluateProgress(p: ProgressInput): ProgressResult {
  const direction = p.direction ?? 'higher';
  const onTrack = p.onTrackRatio ?? 0.9;
  const atRisk = p.atRiskRatio ?? 0.7;
  const days = workingDays(p.start, p.end, p.calendar);
  const totalDays = days.length;
  const elapsed = elapsedWorkingDays(p.start, p.end, p.today, p.dayFraction, p.calendar);
  const ended = p.today > p.end;
  const notYet = p.today < p.start;
  // Remaining working days, counting today only while part of it is left.
  const remainingDays = ended ? 0 : notYet ? totalDays : days.filter((d) => d > p.today).length + (days.includes(p.today) && p.dayFraction < 1 ? 1 : 0);
  const pct = p.target > 0 ? round2((p.achieved / p.target) * 100) : p.achieved > 0 ? 100 : 0;

  if (direction === 'lower') {
    // Ceiling targets (pending follow-ups, cost per lead): stay at or under the limit.
    const remaining = round2(Math.max(0, p.target - p.achieved));
    let status: TargetStatus;
    if (notYet) status = 'not_started';
    else if (p.achieved <= p.target) status = ended ? 'completed' : 'on_track';
    else status = p.achieved <= p.target * 1.1 && !ended ? 'at_risk' : 'behind';
    return { status, pct, remaining, expected: p.target, expectedPct: 100, totalDays, elapsedDays: round2(elapsed), remainingDays, requiredPerDay: null, ended };
  }

  const remaining = round2(Math.max(0, p.target - p.achieved));
  const share = totalDays ? elapsed / totalDays : ended ? 1 : 0;
  const expected = round2(p.target * share);
  let status: TargetStatus;
  if (p.achieved >= p.target && p.target > 0) status = 'completed';
  else if (notYet) status = 'not_started';
  else if (p.achieved <= 0 && expected < 1 && !ended) status = 'not_started';
  else if (ended) status = 'behind';
  else {
    const ratio = expected > 0 ? p.achieved / expected : 1;
    status = ratio >= onTrack ? 'on_track' : ratio >= atRisk ? 'at_risk' : 'behind';
  }
  const requiredPerDay = status === 'completed' ? 0 : remainingDays > 0 ? round2(remaining / remainingDays) : null;
  return { status, pct, remaining, expected, expectedPct: round2(share * 100), totalDays, elapsedDays: round2(elapsed), remainingDays, requiredPerDay, ended };
}

/**
 * Splits `total` across buckets by weight with the largest-remainder method so
 * the parts add up exactly to the total (whole units, or cents when decimals=2).
 */
export function distribute(total: number, weights: number[], decimals = 0): number[] {
  const scale = 10 ** decimals;
  const units = Math.round(total * scale);
  const sum = weights.reduce((a, w) => a + w, 0);
  if (!weights.length) return [];
  if (sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (units * w) / sum);
  const floor = raw.map(Math.floor);
  let left = units - floor.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (const o of order) { if (left <= 0) break; floor[o.i] += 1; left -= 1; }
  return floor.map((v) => v / scale);
}

export interface PlanBucket { start: string; end: string; workingDays: number; value: number }
/**
 * Monthly (or custom) plan: weekly buckets (Mon–Sun, clipped to the range) and
 * daily buckets for each working day, weighted by working days.
 */
export function planDistribution(total: number, start: string, end: string, cal: WorkCalendar, decimals = 0): { weekly: PlanBucket[]; daily: PlanBucket[]; workingDays: number } {
  const days = workingDays(start, end, cal);
  const daily = distribute(total, days.map(() => 1), decimals).map((value, i) => ({ start: days[i]!, end: days[i]!, workingDays: 1, value }));
  const weeks: { start: string; end: string; days: string[] }[] = [];
  for (let d = start; d <= end;) {
    const wEnd = addDays(d, 7 - isoWeekday(d));
    const e = wEnd < end ? wEnd : end;
    weeks.push({ start: d, end: e, days: days.filter((x) => x >= d && x <= e) });
    d = addDays(e, 1);
  }
  const withDays = weeks.filter((w) => w.days.length);
  // Weekly values are the sum of their daily values, so the three levels always agree.
  const weekly = withDays.map((w) => ({ start: w.start, end: w.end, workingDays: w.days.length, value: Math.round(daily.filter((x) => x.start >= w.start && x.start <= w.end).reduce((a, x) => a + x.value, 0) * 10 ** decimals) / 10 ** decimals }));
  return { weekly, daily, workingDays: days.length };
}

/** Conversion between consecutive funnel stages (null when the earlier stage is empty). */
export function funnelRates(counts: number[]): (number | null)[] {
  return counts.map((c, i) => (i === 0 ? null : counts[i - 1] ? Math.round((c / counts[i - 1]!) * 1000) / 10 : null));
}

/** The furthest funnel stage index reached, given evidence flags in stage order. Later evidence implies earlier stages. */
export function furthestStage(flags: boolean[]): number {
  for (let i = flags.length - 1; i >= 0; i--) if (flags[i]) return i;
  return 0;
}

export interface AchievementEvent { key: string; userId: number | null; value: number; campaignId: number | null }
/**
 * Achievement from source events: filters by the target's people (null =
 * everyone) and campaign, then counts each event key once. Keys identify the
 * business fact ("lead 42", "call 7"), so repeats never inflate a target.
 */
export function aggregateEvents(events: AchievementEvent[], userIds: Set<number> | null, campaignId: number | null, mode: 'count' | 'sum'): { value: number; records: number } {
  const seen = new Map<string, number>();
  for (const e of events) {
    if (userIds && (e.userId == null || !userIds.has(e.userId))) continue;
    if (campaignId && e.campaignId !== campaignId) continue;
    if (!seen.has(e.key)) seen.set(e.key, e.value);
  }
  const value = mode === 'count' ? seen.size : [...seen.values()].reduce((a, v) => a + v, 0);
  return { value: Math.round(value * 100) / 100, records: seen.size };
}
