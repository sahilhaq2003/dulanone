/**
 * Sales and research performance. Nothing here is typed in by hand or stored
 * as a running counter: every figure is the number of rows returned by one of
 * the RECORDS queries, which are also what a drill-down shows, so a counter and
 * its details always agree.
 */
import {
  addDays, callEvidenceIssues, callingFormIssues, dayVerdict, expectedByNow, FAILED_CALL_OUTCOMES, followUpDeadline, isoWeekday, localYmd, outstanding, pctOf, periodWindow, plannedTarget, progressOf, remainingText, researchIssues, SalesTargetType, stageClock, stringList, WorkCalendar,
} from '@dulan/domain';
import { prisma, Prisma, dateOnly, dec, toDec, ymd } from '../../lib/core.js';
import { AuthUser, can, scope } from '../../middleware/auth.js';
import { todayLocal, userNames } from '../campaigns/service.js';
import { targetSettings, workCalendar } from '../targets/service.js';
import { callFacts, salesSettings, screenshotIds } from './service.js';

export type Period = 'daily' | 'weekly' | 'monthly';
const day = (s: string) => new Date(`${s}T00:00:00+05:30`);
export const dayRange = (from: string, to: string) => ({ gte: day(from), lt: day(addDays(to, 1)) });
export const localHour = (now = new Date()) => { const d = new Date(now.getTime() + 330 * 60_000); return d.getUTCHours() + d.getUTCMinutes() / 60; };
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

export async function stageCalendar(): Promise<WorkCalendar> { const t = todayLocal(); return workCalendar(addDays(t, -120), addDays(t, 60)); }

// ------------------------------------------------------------------ people, calendars and targets
export interface Person { id: number; name: string; active: boolean; roleKey: string; departmentId: number | null; employeeId: number | null; employeeNo: string | null }
export async function loadPeople(where: Prisma.UserWhereInput): Promise<Person[]> {
  const rows = await prisma.user.findMany({ where: { kind: 'STAFF', ...where }, select: { id: true, name: true, active: true, role: { select: { key: true } }, employee: { select: { id: true, employeeNo: true, departmentId: true } } }, orderBy: { name: 'asc' } });
  return rows.map((r) => ({ id: r.id, name: r.name, active: r.active, roleKey: r.role.key, departmentId: r.employee?.departmentId ?? null, employeeId: r.employee?.id ?? null, employeeNo: r.employee?.employeeNo ?? null }));
}
/** People whose figures the user may open (null = everyone). Everybody can open their own. */
export function visibleUserIds(u: AuthUser): number[] | null {
  const s = scope(u, 'sales.performance.view');
  if (u.isAdmin || s === 'all') return null;
  return s ? [u.id, ...u.teamUserIds] : [u.id];
}

type TargetRow = Prisma.SalesTargetSettingGetPayload<object>;
type PlanRow = Prisma.SalesPlanGetPayload<object>;
/** Targets, plans and working days of a group of people for a span of dates. */
export class PerformanceContext {
  private constructor(public people: Map<number, Person>, private targets: TargetRow[], private plans: PlanRow[], private workdays: number[], private holidays: Set<string>, private schedules: { employeeId: number; effectiveFrom: Date; weekdays: unknown }[], private leave: { employeeId: number; startDate: Date; endDate: Date }[], public today: string, public hour: number, public endHour: number) {}
  static async load(people: Person[], from: string, to: string, now = new Date()): Promise<PerformanceContext> {
    const today = localYmd(now), a = addDays(from < today ? from : today, -45), z = addDays(to > today ? to : today, 45);
    const emp = people.map((p) => p.employeeId).filter((x): x is number => !!x), ids = people.map((p) => p.id);
    const [settings, targets, plans, holidays, schedules, leave] = await Promise.all([
      targetSettings(), prisma.salesTargetSetting.findMany({ orderBy: [{ effectiveFrom: 'desc' }, { id: 'desc' }] }), prisma.salesPlan.findMany({ where: { userId: { in: ids }, periodStart: { lte: dateOnly(z) }, periodEnd: { gte: dateOnly(a) } } }),
      prisma.holiday.findMany({ where: { date: { gte: dateOnly(a), lte: dateOnly(z) } }, select: { date: true } }), prisma.workSchedule.findMany({ where: { employeeId: { in: emp } }, orderBy: { effectiveFrom: 'desc' }, select: { employeeId: true, effectiveFrom: true, weekdays: true } }),
      // Half-day leave keeps the working day; a full day off removes its target.
      prisma.leaveRequest.findMany({ where: { employeeId: { in: emp }, status: 'APPROVED', days: { gte: 1 }, startDate: { lte: dateOnly(z) }, endDate: { gte: dateOnly(a) } }, select: { employeeId: true, startDate: true, endDate: true } }),
    ]);
    return new PerformanceContext(new Map(people.map((p) => [p.id, p])), targets, plans, settings.workdays, new Set(holidays.map((h) => ymd(h.date)!)), schedules, leave, today, localHour(now), settings.dayEndHour);
  }
  get dayFinished() { return this.hour >= this.endHour; }
  isWorking(p: Person, date: string): boolean {
    if (this.holidays.has(date)) return false;
    if (p.employeeId) {
      if (this.leave.some((l) => l.employeeId === p.employeeId && ymd(l.startDate)! <= date && ymd(l.endDate)! >= date)) return false;
      const s = this.schedules.find((x) => x.employeeId === p.employeeId && ymd(x.effectiveFrom)! <= date);
      if (s && Array.isArray(s.weekdays) && s.weekdays.length) return (s.weekdays as number[]).includes(isoWeekday(date));
    }
    return this.workdays.includes(isoWeekday(date));
  }
  workdaysIn(p: Person, from: string, to: string): string[] {
    const out: string[] = [];
    for (let d = from, i = 0; d <= to && i < 800; d = addDays(d, 1), i++) if (this.isWorking(p, d)) out.push(d);
    return out;
  }
  /** The setting in force on a date: the employee's own, else their role's, else their department's. */
  target(p: Person, type: SalesTargetType, date: string): TargetRow | null {
    const rows = this.targets.filter((t) => t.type === type && ymd(t.effectiveFrom)! <= date);
    const hit = rows.find((t) => t.userId === p.id) ?? rows.find((t) => !t.userId && t.roleKey === p.roleKey) ?? rows.find((t) => !t.userId && !t.roleKey && t.departmentId != null && t.departmentId === p.departmentId);
    return hit?.active ? hit : null;
  }
  types(p: Person, date: string): SalesTargetType[] { return (['research', 'acquisition'] as const).filter((t) => this.target(p, t, date)); }
  plan(p: Person, period: 'weekly' | 'monthly', start: string): PlanRow | null { return this.plans.find((x) => x.userId === p.id && x.periodType === period && ymd(x.periodStart) === start) ?? null; }
  /** Planned amount of valid research leads or new contacts for the period containing `date`. */
  planned(p: Person, type: SalesTargetType, period: Period, date: string): { target: number; workingDays: number; start: string; end: string } {
    const w = periodWindow(period, date), days = this.workdaysIn(p, w.start, w.end);
    // The setting at the end of a finished period (or today) applies, so a later change never alters a past report.
    const t = this.target(p, type, w.end < this.today ? w.end : w.start > this.today ? w.start : date > w.end ? w.end : date);
    if (!t) return { target: 0, workingDays: days.length, ...w };
    if (period === 'daily') return { target: plannedTarget(t, 'daily', days.length), workingDays: days.length, ...w };
    const plan = this.plan(p, period, w.start), fixed = type === 'research' ? plan?.researchTarget : plan?.contactTarget;
    if (fixed != null) return { target: fixed, workingDays: plan!.workingDays ?? days.length, ...w };
    if (plan?.workingDays != null) return { target: t.daily * plan.workingDays, workingDays: plan.workingDays, ...w };
    if (period === 'weekly') return { target: t.weekly ?? sum(days.map((d) => this.target(p, type, d)?.daily ?? 0)), workingDays: days.length, ...w };
    return { target: plannedTarget(t, 'monthly', days.length), workingDays: t.workingDays ?? days.length, ...w };
  }
  /** Any other range: the daily targets of the working days in it. */
  plannedRange(p: Person, type: SalesTargetType, from: string, to: string): number { return sum(this.workdaysIn(p, from, to).map((d) => this.target(p, type, d)?.daily ?? 0)); }
  plannedWins(p: Person, date: string): number { const w = periodWindow('monthly', date); return this.plan(p, 'monthly', w.start)?.winTarget ?? this.target(p, 'acquisition', w.end < this.today ? w.end : date)?.monthlyWins ?? 0; }
}

// ------------------------------------------------------------------ records behind every counter
export interface Filter { from: string; to: string; users: number[] | null; campaignId?: number | null; industry?: string | null }
export interface Rec { id: string; leadId: number | null; researchId?: number | null; ref?: string | null; title: string; userId: number | null; at: Date | null; detail?: string | null; campaignId?: number | null; industry?: string | null; value?: number }
const LEAD = { id: true, referenceNo: true, name: true, campaignId: true, businessType: true, industry: { select: { name: true } }, research: { select: { industry: true } } } as const;
type LeadRef = { id: number; referenceNo: string; name: string; campaignId: number | null; businessType: string | null; industry: { name: string } | null; research: { industry: string | null } | null };
const fromLead = (l: LeadRef | null) => ({ leadId: l?.id ?? null, ref: l?.referenceNo ?? null, title: l?.name ?? 'Deleted lead', campaignId: l?.campaignId ?? null, industry: l?.industry?.name ?? l?.research?.industry ?? l?.businessType ?? null });
const own = (f: Filter) => (f.users ? { in: f.users } : undefined);
const openLead = { archived: false, stage: { isWon: false, isLost: false } } satisfies Prisma.LeadWhereInput;

async function research(f: Filter, where: Prisma.LeadResearchWhereInput): Promise<Rec[]> {
  const rows = await prisma.leadResearch.findMany({ where: { researcherId: own(f), ...where }, select: { id: true, referenceNo: true, companyName: true, researcherId: true, validAt: true, createdAt: true, campaignId: true, industry: true, city: true, lead: { select: { id: true, ownerId: true } }, linkedLead: { select: { id: true, ownerId: true } } }, orderBy: { id: 'desc' } });
  return rows.map((r) => ({ id: `r${r.id}`, leadId: (r.lead ?? r.linkedLead)?.id ?? null, researchId: r.id, ref: r.referenceNo, title: r.companyName, userId: r.researcherId, at: r.validAt ?? r.createdAt, detail: [r.city, (r.lead ?? r.linkedLead)?.ownerId ? 'Assigned' : 'Unassigned'].filter(Boolean).join(' · '), campaignId: r.campaignId, industry: r.industry }));
}
const assigned: Prisma.LeadResearchWhereInput = { OR: [{ lead: { ownerId: { not: null } } }, { linkedLead: { ownerId: { not: null } } }] };
async function calls(f: Filter, where: Prisma.SalesCallWhereInput, label?: string): Promise<Rec[]> {
  const rows = await prisma.salesCall.findMany({ where: { leadId: { not: null }, userId: own(f), voidedAt: null, ...where }, include: { lead: { select: LEAD } }, orderBy: { callAt: 'desc' } });
  return rows.map((c) => ({ id: `c${c.id}`, ...fromLead(c.lead), userId: c.userId, at: c.callAt, detail: label ?? c.outcome, value: c.durationSeconds ?? c.duration * 60 }));
}
async function leads(f: Filter, where: Prisma.LeadWhereInput, at: 'stageEnteredAt' | 'assignedAt' = 'stageEnteredAt'): Promise<Rec[]> {
  const rows = await prisma.lead.findMany({ where: { AND: [{ ownerId: f.users ? { in: f.users } : undefined }, where] }, select: { ...LEAD, ownerId: true, stageEnteredAt: true, assignedAt: true, stage: { select: { name: true } } }, orderBy: { id: 'desc' } });
  return rows.map((l) => ({ id: `l${l.id}`, ...fromLead(l), userId: l.ownerId, at: l[at], detail: l.stage.name }));
}
type FollowUpState = 'due' | 'completed' | 'pending' | 'overdue' | 'missed';
/** Follow-ups scheduled inside the range. Moved before they were due, or cancelled, they were never due. */
async function followUps(f: Filter, want: FollowUpState): Promise<Rec[]> {
  const rows = await prisma.leadFollowUp.findMany({ where: { userId: own(f), dueAt: dayRange(f.from, f.to), status: { not: 'cancelled' } }, include: { lead: { select: LEAD } }, orderBy: { dueAt: 'asc' } });
  const now = new Date();
  const state = (r: (typeof rows)[number]): FollowUpState | null => {
    const late = followUpDeadline(r.dueAt) <= (r.closedAt ?? now);
    if (r.status === 'completed') return 'completed';
    if (r.status === 'pending') return late ? 'overdue' : 'pending';
    return late ? 'missed' : null;
  };
  return rows.map((r) => ({ r, s: state(r) })).filter(({ s }) => s && (want === 'due' || s === want)).map(({ r, s }) => ({ id: `f${r.id}`, ...fromLead(r.lead), userId: r.userId, at: r.dueAt, detail: s }));
}
async function exceeded(f: Filter): Promise<Rec[]> {
  const [s, rows, calendar] = await Promise.all([salesSettings(), prisma.lead.findMany({ where: { ...openLead, ownerId: f.users ? { in: f.users } : { not: null } }, select: { ...LEAD, ownerId: true, stageEnteredAt: true, stage: { select: { key: true, name: true } } } }), stageCalendar()]);
  return rows.map((l) => ({ l, c: stageClock({ stageKey: l.stage.key, enteredAt: l.stageEnteredAt, assigned: true, limits: s.limits, mode: s.dayMode, calendar }) })).filter(({ c }) => c.state === 'exceeded')
    .map(({ l, c }) => ({ id: `l${l.id}`, ...fromLead(l), userId: l.ownerId, at: l.stageEnteredAt, detail: `${l.stage.name}: ${c.daysInStage} days (limit ${c.limitDays})` }));
}
const stageIs = (key: string) => (f: Filter) => leads(f, { archived: false, stage: { key } });

/** period: counted inside the date range. now: the situation at this moment, whatever the range. */
export const RECORDS = {
  research_valid: { label: 'Valid research leads', kind: 'period', run: (f) => research(f, { validAt: dayRange(f.from, f.to) }) },
  research_assigned: { label: 'Researched in the period and assigned', kind: 'period', run: (f) => research(f, { AND: [{ validAt: dayRange(f.from, f.to) }, assigned] }) },
  research_unassigned: { label: 'Researched in the period, not assigned yet', kind: 'period', run: (f) => research(f, { validAt: dayRange(f.from, f.to), NOT: assigned }) },
  research_total: { label: 'Total researched leads', kind: 'now', run: (f) => research(f, { status: 'Active' }) },
  research_all_assigned: { label: 'Assigned research leads', kind: 'now', run: (f) => research(f, { AND: [{ status: 'Active' }, assigned] }) },
  research_pool: { label: 'Unassigned research leads', kind: 'now', run: (f) => research(f, { status: 'Active', NOT: assigned }) },
  research_drafts: { label: 'Incomplete drafts', kind: 'now', run: (f) => research(f, { status: 'Draft' }) },
  pipeline_open: { label: 'Open pipeline leads', kind: 'now', run: (f) => leads(f, openLead) },
  stage_new: { label: 'Currently in New', kind: 'now', run: stageIs('new') },
  stage_contacted: { label: 'Currently in Contacted', kind: 'now', run: stageIs('contacted') },
  stage_follow_up_1: { label: 'Currently in Follow-up 01', kind: 'now', run: stageIs('follow_up_1') },
  stage_follow_up_2: { label: 'Currently in Follow-up 02', kind: 'now', run: stageIs('follow_up_2') },
  stage_operational: { label: 'In campaign, trial or agreement stages', kind: 'now', run: (f) => leads(f, { archived: false, stage: { isWon: false, isLost: false, key: { notIn: ['new', 'contacted', 'follow_up_1', 'follow_up_2'] } } }) },
  stage_won: { label: 'Currently Won', kind: 'now', run: (f) => leads(f, { archived: false, stage: { isWon: true } }) },
  stage_lost: { label: 'Currently Lost', kind: 'now', run: (f) => leads(f, { archived: false, stage: { isLost: true } }) },
  contacts: { label: 'New contacts (first successful contact)', kind: 'period', run: async (f) => (await prisma.leadContactEvent.findMany({ where: { voidedAt: null, userId: own(f), contactedAt: dayRange(f.from, f.to) }, include: { lead: { select: { referenceNo: true } } }, orderBy: { contactedAt: 'desc' } })).map((e) => ({ id: `e${e.id}`, leadId: e.leadId, ref: e.lead?.referenceNo ?? null, title: e.leadName, userId: e.userId, at: e.contactedAt, campaignId: e.campaignId, industry: e.industry })) },
  calls: { label: 'Call attempts', kind: 'period', run: (f) => calls(f, { callAt: dayRange(f.from, f.to) }) },
  calls_answered: { label: 'Answered calls', kind: 'period', run: (f) => calls(f, { callAt: dayRange(f.from, f.to), outcome: { not: null, notIn: FAILED_CALL_OUTCOMES } }) },
  calls_unanswered: { label: 'Unanswered calls', kind: 'period', run: (f) => calls(f, { callAt: dayRange(f.from, f.to), OR: [{ outcome: null }, { outcome: { in: FAILED_CALL_OUTCOMES } }] }) },
  follow_up_activities: { label: 'Completed follow-up activities', kind: 'period', run: (f) => calls(f, { purpose: 'follow_up', validatedAt: dayRange(f.from, f.to) }) },
  follow_ups_due: { label: 'Follow-ups due', kind: 'period', run: (f) => followUps(f, 'due') },
  follow_ups_completed: { label: 'Due follow-ups completed', kind: 'period', run: (f) => followUps(f, 'completed') },
  follow_ups_pending: { label: 'Follow-ups pending', kind: 'period', run: (f) => followUps(f, 'pending') },
  follow_ups_overdue: { label: 'Follow-ups overdue', kind: 'period', run: (f) => followUps(f, 'overdue') },
  follow_ups_missed: { label: 'Follow-ups moved after they were due', kind: 'period', run: (f) => followUps(f, 'missed') },
  follow_ups_all_overdue: { label: 'All overdue follow-ups', kind: 'now', run: (f) => followUps({ ...f, from: '2000-01-01', to: todayLocal() }, 'overdue') },
  meetings: { label: 'Meetings arranged', kind: 'period', run: async (f) => (await prisma.meeting.findMany({ where: { createdAt: dayRange(f.from, f.to), leadId: { not: null }, organizerId: own(f), NOT: { title: { startsWith: 'Call:' } } }, include: { lead: { select: LEAD } }, orderBy: { startAt: 'asc' } })).map((m) => ({ id: `m${m.id}`, ...fromLead(m.lead), userId: m.organizerId, at: m.startAt, detail: m.title })) },
  won: { label: 'Won leads', kind: 'period', run: async (f) => (await prisma.leadWinEvent.findMany({ where: { voidedAt: null, userId: own(f), wonAt: dayRange(f.from, f.to) }, include: { lead: { select: { referenceNo: true } } }, orderBy: { wonAt: 'desc' } })).map((e) => ({ id: `w${e.id}`, leadId: e.leadId, ref: e.lead?.referenceNo ?? null, title: e.leadName, userId: e.userId, at: e.wonAt, campaignId: e.campaignId, industry: e.industry, value: Number(e.value), detail: `LKR ${Number(e.value).toLocaleString('en-LK')}` })) },
  lost: { label: 'Lost leads', kind: 'period', run: async (f) => (await prisma.leadLostEvent.findMany({ where: { ownerId: own(f), lostAt: dayRange(f.from, f.to) }, include: { lead: { select: { referenceNo: true } } }, orderBy: { lostAt: 'desc' } })).map((e) => ({ id: `x${e.id}`, leadId: e.leadId, ref: e.lead?.referenceNo ?? null, title: e.leadName, userId: e.ownerId, at: e.lostAt, campaignId: e.campaignId, industry: e.industry, detail: e.category })) },
  overdue_leads: { label: 'Leads over their stage duration', kind: 'now', run: exceeded },
  incomplete_forms: {
    label: 'Answered calls without a completed calling form', kind: 'now', run: async (f) => {
      const rows = await prisma.lead.findMany({ where: { archived: false, stage: { key: 'new' }, ownerId: f.users ? { in: f.users } : { not: null }, salesCalls: { some: { voidedAt: null, outcome: 'Answered', purpose: 'first_contact' } } }, select: { ...LEAD, ownerId: true, lastCallAt: true, qualification: { select: { data: true } } } });
      return rows.map((l) => ({ l, n: callingFormIssues((l.qualification?.data ?? {}) as Record<string, string>).length })).filter((x) => x.n).map(({ l, n }) => ({ id: `l${l.id}`, ...fromLead(l), userId: l.ownerId, at: l.lastCallAt, detail: `${n} answers missing` }));
    },
  },
  missing_evidence: {
    label: 'Answered calls without duration or screenshot', kind: 'period', run: async (f) => {
      const s = await salesSettings();
      const rows = await prisma.salesCall.findMany({ where: { voidedAt: null, purpose: { not: null }, outcome: 'Answered', leadId: { not: null }, userId: own(f), callAt: dayRange(f.from, f.to) }, include: { lead: { select: LEAD } }, orderBy: { callAt: 'desc' } });
      const shots = await screenshotIds(prisma, rows.map((c) => c.id));
      return rows.map((c) => ({ c, i: callEvidenceIssues(callFacts(c, shots.has(c.id)), s.minCallSeconds) })).filter((x) => x.i.length).map(({ c, i }) => ({ id: `c${c.id}`, ...fromLead(c.lead), userId: c.userId, at: c.callAt, detail: i.map((x) => x.message).join(' ') }));
    },
  },
} satisfies Record<string, { label: string; kind: 'period' | 'now'; run: (f: Filter) => Promise<Rec[]> }>;
export type Metric = keyof typeof RECORDS;
export async function records(metric: Metric, f: Filter): Promise<Rec[]> {
  return (await RECORDS[metric].run(f)).filter((r) => (!f.campaignId || r.campaignId === f.campaignId) && (!f.industry || (r.industry ?? 'Unspecified') === f.industry));
}
export async function collect<M extends Metric>(metrics: readonly M[], f: Filter): Promise<Record<M, Rec[]>> {
  // A few at a time: a dashboard must not occupy every database connection.
  const out = {} as Record<M, Rec[]>;
  for (let i = 0; i < metrics.length; i += 5) await Promise.all(metrics.slice(i, i + 5).map(async (m) => { out[m] = await records(m, f); }));
  return out;
}
const counts = <M extends Metric>(r: Record<M, Rec[]>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, (v as Rec[]).length])) as Record<M, number>;
const inRange = (rows: Rec[], from: string, to: string) => rows.filter((r) => r.at && localYmd(r.at) >= from && localYmd(r.at) <= to);

/** Submissions stopped because the business already existed; repeated attempts for one business count once. */
export async function duplicatesPrevented(f: Filter): Promise<{ userId: number | null; at: Date; key: string }[]> {
  const rows = await prisma.auditLog.findMany({ where: { action: 'research.duplicate_blocked', userId: own(f), createdAt: dayRange(f.from, f.to) }, select: { userId: true, createdAt: true, details: true }, orderBy: { id: 'asc' } });
  const seen = new Map<string, { userId: number | null; at: Date; key: string }>();
  for (const r of rows) { const key = String((r.details as { key?: string } | null)?.key ?? ''); if (!seen.has(`${r.userId}:${key}`)) seen.set(`${r.userId}:${key}`, { userId: r.userId, at: r.createdAt, key }); }
  return [...seen.values()];
}

// ------------------------------------------------------------------ breakdowns
export function groupBy<T>(rows: T[], key: (r: T) => string | null | undefined): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const r of rows) { const k = key(r) || 'Unspecified'; m.set(k, [...(m.get(k) ?? []), r]); }
  return m;
}
const campaignNames = async (ids: (number | null | undefined)[]) => {
  const list = [...new Set(ids.filter((x): x is number => !!x))];
  return new Map((list.length ? await prisma.salesCampaign.findMany({ where: { id: { in: list } }, select: { id: true, name: true, locked: true } }) : []).map((c) => [c.id, c.locked ? `Restricted campaign #${c.id}` : c.name]));
};
/** Contacts, wins and losses side by side, with wins ÷ contacts of the same period. */
function conversionTable(contacts: Rec[], won: Rec[], lost: Rec[], key: (r: Rec) => string | null | undefined) {
  const c = groupBy(contacts, key), w = groupBy(won, key), l = groupBy(lost, key);
  return [...new Set([...c.keys(), ...w.keys(), ...l.keys()])].map((name) => ({ name, contacts: c.get(name)?.length ?? 0, won: w.get(name)?.length ?? 0, lost: l.get(name)?.length ?? 0, conversion: pctOf(w.get(name)?.length ?? 0, c.get(name)?.length ?? 0) })).sort((a, b) => b.contacts - a.contacts || b.won - a.won);
}
/**
 * Wins often come from leads contacted in an earlier month, so two rates are
 * shown: wins of the period ÷ contacts of the period, and how many of the
 * leads contacted in this period have been won so far.
 */
async function conversion(contacts: Rec[], won: Rec[], from: string) {
  const ids = contacts.map((c) => c.leadId).filter((x): x is number => !!x), wonIds = won.map((w) => w.leadId).filter((x): x is number => !!x);
  const [later, first] = await Promise.all([
    ids.length ? prisma.leadWinEvent.count({ where: { leadId: { in: ids }, voidedAt: null } }) : 0, wonIds.length ? prisma.leadContactEvent.findMany({ where: { leadId: { in: wonIds }, voidedAt: null }, select: { contactedAt: true } }) : [],
  ]);
  const same = first.filter((e) => localYmd(e.contactedAt) >= from).length, earlier = first.length - same;
  return { rate: pctOf(won.length, contacts.length), cohortWon: later, cohortRate: pctOf(later, contacts.length), fromThisPeriod: same, fromEarlier: earlier, withoutRecordedContact: won.length - first.length };
}

// ------------------------------------------------------------------ employee dashboards
export interface Warning { key: string; severity: 'info' | 'warning' | 'danger'; message: string; link?: string }
const periodBlock = (ctx: PerformanceContext, p: Person, type: SalesTargetType, period: Period, date: string, rows: Rec[]) => {
  const w = ctx.planned(p, type, period, date);
  const actual = inRange(rows, w.start, w.end).length;
  const days = ctx.workdaysIn(p, w.start, w.end);
  return { period, start: w.start, end: w.end, workingDays: w.workingDays, ...progressOf(w.target, actual), expected: period === 'daily' ? null : expectedByNow(w.target, days, ctx.today, ctx.dayFinished), ended: w.end < ctx.today || (w.end === ctx.today && ctx.dayFinished) };
};
/** One range that covers the chosen range and the day, week and month containing `date`. */
function envelope(from: string, to: string, date: string) {
  const w = periodWindow('weekly', date), m = periodWindow('monthly', date);
  return { from: [from, w.start, m.start].sort()[0]!, to: [to, w.end, m.end].sort().reverse()[0]! };
}

export async function acquisitionDashboard(p: Person, from: string, to: string, date = todayLocal(), campaignId?: number | null) {
  const f: Filter = { from, to, users: [p.id], campaignId }, env = envelope(from, to, date), month = periodWindow('monthly', date);
  const ctx = await PerformanceContext.load([p], env.from, env.to);
  const [all, wonMonth] = [await records('contacts', { ...f, ...env }), await records('won', { ...f, from: month.start, to: month.end })];
  const r = await collect(['contacts', 'calls', 'calls_answered', 'calls_unanswered', 'follow_up_activities', 'follow_ups_due', 'follow_ups_completed', 'follow_ups_pending', 'follow_ups_overdue', 'follow_ups_missed', 'follow_ups_all_overdue', 'meetings', 'won', 'lost', 'incomplete_forms', 'missing_evidence', 'overdue_leads', 'stage_new', 'stage_contacted', 'stage_follow_up_1', 'stage_follow_up_2', 'stage_operational'], f);
  const c = counts(r);
  const seconds = r.calls.map((x) => x.value ?? 0).filter((x) => x > 0), names = await campaignNames([...r.contacts, ...r.won, ...r.lost].map((x) => x.campaignId));
  const settled = c.follow_ups_completed + c.follow_ups_overdue + c.follow_ups_missed;
  const periods = (['daily', 'weekly', 'monthly'] as const).map((k) => periodBlock(ctx, p, 'acquisition', k, date, all));
  const wins = { ...progressOf(ctx.plannedWins(p, date), wonMonth.length), expected: expectedByNow(ctx.plannedWins(p, date), ctx.workdaysIn(p, month.start, month.end), ctx.today, ctx.dayFinished) };
  return {
    person: { id: p.id, name: p.name, employeeNo: p.employeeNo }, type: 'acquisition' as const, hasTarget: !!ctx.target(p, 'acquisition', date), range: { from, to, ...progressOf(ctx.plannedRange(p, 'acquisition', from, to), c.contacts) }, date, periods, wins, counts: c,
    followUpCompletion: pctOf(c.follow_ups_completed, settled), followUpTargetPct: ctx.target(p, 'acquisition', date)?.followUpPct ?? 100,
    duration: { totalSeconds: sum(seconds), averageSeconds: seconds.length ? Math.round(sum(seconds) / seconds.length) : 0, longestSeconds: Math.max(0, ...seconds) },
    conversion: await conversion(r.contacts, r.won, from), lostReasons: [...groupBy(r.lost, (x) => x.detail)].map(([name, x]) => ({ name, count: x.length })).sort((a, b) => b.count - a.count),
    campaigns: conversionTable(r.contacts, r.won, r.lost, (x) => (x.campaignId ? names.get(x.campaignId) : 'No campaign')), industries: conversionTable(r.contacts, r.won, r.lost, (x) => x.industry),
    history: history(ctx, p, 'acquisition', all, date), warnings: await warnings(ctx, p, 'acquisition'),
  };
}

function history(ctx: PerformanceContext, p: Person, type: SalesTargetType, rows: Rec[], date: string) {
  const m = periodWindow('monthly', date), out = [];
  for (let d = m.start; d <= m.end && d <= ctx.today; d = addDays(d, 1)) {
    const target = ctx.planned(p, type, 'daily', d).target, actual = inRange(rows, d, d).length;
    if (target || actual) out.push({ date: d, target, actual, status: dayVerdict({ date: d, today: ctx.today, hour: ctx.hour, endHour: ctx.endHour, target, actual }) });
  }
  return out;
}

export async function researchDashboard(p: Person, from: string, to: string, date = todayLocal(), campaignId?: number | null) {
  const f: Filter = { from, to, users: [p.id], campaignId }, env = envelope(from, to, date);
  const ctx = await PerformanceContext.load([p], env.from, env.to);
  const [all, r, dup] = [await records('research_valid', { ...f, ...env }), await collect(['research_valid', 'research_assigned', 'research_unassigned', 'research_drafts', 'research_pool'], f), await duplicatesPrevented(f)];
  const detail = await prisma.leadResearch.findMany({ where: { id: { in: r.research_valid.map((x) => x.researchId!) } }, select: { industry: true, city: true, sourceUrls: true, companyName: true, businessType: true, phone: true, services: true, researchNotes: true, sourcePlatform: true, email: true } });
  const names = await campaignNames(r.research_valid.map((x) => x.campaignId));
  const table = (m: Map<string, unknown[]>) => [...m].map(([name, x]) => ({ name, count: x.length })).sort((a, b) => b.count - a.count);
  return {
    person: { id: p.id, name: p.name, employeeNo: p.employeeNo }, type: 'research' as const, hasTarget: !!ctx.target(p, 'research', date), range: { from, to, ...progressOf(ctx.plannedRange(p, 'research', from, to), r.research_valid.length) }, date,
    periods: (['daily', 'weekly', 'monthly'] as const).map((k) => periodBlock(ctx, p, 'research', k, date, all)), counts: { ...counts(r), duplicates_prevented: dup.length },
    completion: { sourceUrl: pctOf(detail.filter((d) => stringList(d.sourceUrls).length).length, detail.length), mandatory: pctOf(detail.filter((d) => !researchIssues(d).length).length, detail.length) },
    industries: table(groupBy(detail, (d) => d.industry)), locations: table(groupBy(detail, (d) => d.city)), campaigns: table(groupBy(r.research_valid, (x) => (x.campaignId ? names.get(x.campaignId) : 'No campaign'))),
    history: history(ctx, p, 'research', all, date), warnings: await warnings(ctx, p, 'research'),
  };
}

// ------------------------------------------------------------------ warnings
/** What needs attention now. A day counts as missed only after its working period has ended. */
export async function warnings(ctx: PerformanceContext, p: Person, type: SalesTargetType): Promise<Warning[]> {
  const out: Warning[] = [];
  const t = ctx.today, m = periodWindow('monthly', t), w = periodWindow('weekly', t), from = w.start < m.start ? w.start : m.start;
  const one: Filter = { from, to: t, users: [p.id] };
  const add = (key: string, severity: Warning['severity'], message: string, link?: string) => out.push({ key, severity, message, link });
  const rows = await records(type === 'research' ? 'research_valid' : 'contacts', one);
  const unit = type === 'research' ? ['valid lead', 'valid leads'] : ['new contact', 'new contacts'];
  if (ctx.target(p, type, t)) {
    const d = ctx.planned(p, type, 'daily', t).target, actual = inRange(rows, t, t).length;
    const verdict = dayVerdict({ date: t, today: t, hour: ctx.hour, endHour: ctx.endHour, target: d, actual });
    if (verdict === 'in_progress') add('daily', 'info', `Daily target is incomplete. ${remainingText(d - actual, unit[0]!, unit[1]!)}`);
    if (verdict === 'missed') add('daily_missed', 'danger', `Today’s target was missed: ${actual} of ${d} ${unit[1]}.`);
    for (const period of ['weekly', 'monthly'] as const) {
      const plan = ctx.planned(p, type, period, t), done = inRange(rows, plan.start, plan.end).length, expected = expectedByNow(plan.target, ctx.workdaysIn(p, plan.start, plan.end), t, ctx.dayFinished);
      if (done < expected) add(period, 'warning', `${period === 'weekly' ? 'Weekly' : 'Monthly'} progress is below plan: ${done} of ${expected} expected by now (target ${plan.target}).`);
    }
  }
  if (type === 'research') {
    const drafts = await prisma.leadResearch.findMany({ where: { researcherId: p.id, status: 'Draft' } });
    const issues = drafts.map((d) => researchIssues(d));
    const noUrl = issues.filter((i) => i.some((x) => x.field === 'sourceUrls')).length, other = issues.filter((i) => i.some((x) => x.field !== 'sourceUrls')).length;
    if (noUrl) add('source_urls', 'warning', `${noUrl} draft${noUrl === 1 ? ' has' : 's have'} no valid source URL.`, '/research?status=draft');
    if (other) add('incomplete', 'warning', `${other} draft${other === 1 ? ' is' : 's are'} missing mandatory information.`, '/research?status=draft');
    const dup = (await duplicatesPrevented({ from: t, to: t, users: [p.id] })).length;
    if (dup) add('duplicates', 'info', `${dup} duplicate ${dup === 1 ? 'submission was' : 'submissions were'} prevented today. Duplicates do not count.`);
    return out;
  }
  const winTarget = ctx.plannedWins(p, t);
  if (winTarget) {
    const won = (await records('won', { from: m.start, to: t, users: [p.id] })).length, expected = expectedByNow(winTarget, ctx.workdaysIn(p, m.start, m.end), t, ctx.dayFinished);
    if (won < expected) add('wins', 'warning', `Won leads are below plan: ${won} of ${expected} expected by now (target ${winTarget}).`);
  }
  const r = await collect(['incomplete_forms', 'missing_evidence', 'follow_ups_pending', 'follow_ups_all_overdue', 'overdue_leads'], { from: t, to: t, users: [p.id] });
  const older = await records('missing_evidence', { from: addDays(t, -30), to: t, users: [p.id] });
  const plural = (n: number, a: string, b: string) => `${n} ${n === 1 ? a : b}`;
  if (r.incomplete_forms.length) add('forms', 'warning', `Customer calling form is incomplete for ${plural(r.incomplete_forms.length, 'answered lead', 'answered leads')}.`, r.incomplete_forms.length === 1 ? `/sales/leads/${r.incomplete_forms[0]!.leadId}` : undefined);
  const shot = older.filter((x) => /screenshot/i.test(x.detail ?? '')).length, dur = older.filter((x) => /duration/i.test(x.detail ?? '')).length;
  if (shot) add('screenshot', 'warning', `Call screenshot is required for ${plural(shot, 'answered call', 'answered calls')}.`);
  if (dur) add('duration', 'warning', `Call duration is required for ${plural(dur, 'answered call', 'answered calls')}.`);
  if (r.follow_ups_pending.length) add('pending_follow_ups', 'info', `${plural(r.follow_ups_pending.length, 'follow-up is', 'follow-ups are')} due today.`);
  if (r.follow_ups_all_overdue.length) add('overdue_follow_ups', 'danger', `${plural(r.follow_ups_all_overdue.length, 'follow-up is', 'follow-ups are')} overdue.`);
  if (r.overdue_leads.length) add('stage_duration', 'danger', `${plural(r.overdue_leads.length, 'lead has', 'leads have')} exceeded the permitted stage duration.`);
  return out;
}

/** Finished working days on which a target was not reached, with the target that applied on that day. */
export async function missedTargets(people: Person[], from: string, to: string) {
  if (!people.length) return [];
  const ctx = await PerformanceContext.load(people, from, to), end = to > ctx.today ? ctx.today : to;
  const f: Filter = { from, to: end, users: people.map((p) => p.id) };
  const rows = { research: await records('research_valid', f), acquisition: await records('contacts', f) };
  const tally = (type: SalesTargetType) => { const m = new Map<string, number>(); for (const r of rows[type]) { const k = `${r.userId}:${localYmd(r.at!)}`; m.set(k, (m.get(k) ?? 0) + 1); } return m; };
  const done = { research: tally('research'), acquisition: tally('acquisition') };
  const out: { date: string; userId: number; employee: string; employeeNo: string | null; type: SalesTargetType; target: number; actual: number; shortfall: number; pct: number | null }[] = [];
  for (const p of people) for (const type of ['research', 'acquisition'] as const) for (let d = from; d <= end; d = addDays(d, 1)) {
    const target = ctx.planned(p, type, 'daily', d).target;
    if (!target) continue;
    const actual = done[type].get(`${p.id}:${d}`) ?? 0;
    if (dayVerdict({ date: d, today: ctx.today, hour: ctx.hour, endHour: ctx.endHour, target, actual }) === 'missed') out.push({ date: d, userId: p.id, employee: p.name, employeeNo: p.employeeNo, type, target, actual, shortfall: target - actual, pct: pctOf(actual, target) });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.employee.localeCompare(b.employee));
}

// ------------------------------------------------------------------ money
/**
 * Each value keeps its own meaning. Money counts only as a verified payment
 * (a receipt finance recorded and did not void); invoices and unchecked slips
 * are listed separately and never added to it.
 */
export async function salesFinance(f: Filter, everyCustomer = false) {
  const [deals, sourced] = await Promise.all([
    prisma.salesDeal.findMany({ where: { clientId: { not: null }, status: { in: ['Won', 'Payment pending'] } }, select: { clientId: true, ownerUserId: true, status: true, value: true, createdAt: true }, orderBy: { id: 'asc' } }),
    prisma.client.findMany({ where: { sourceLeadId: { not: null } }, select: { id: true, accountManagerId: true, sourceLead: { select: { ownerId: true } } } }),
  ]);
  const seller = new Map<number, number | null>(sourced.map((c) => [c.id, c.sourceLead?.ownerId ?? c.accountManagerId]));
  for (const d of deals) if (d.ownerUserId) seller.set(d.clientId!, d.ownerUserId);
  const ids = [...seller].filter(([, u]) => !f.users || (u != null && f.users.includes(u))).map(([id]) => id);
  const client = everyCustomer ? undefined : { in: ids }, dates = { gte: dateOnly(f.from), lte: dateOnly(f.to) };
  const [open, quotes, invoices, slips, receipts, refunds, due, income] = await Promise.all([
    prisma.lead.findMany({ where: { ...openLead, ownerId: f.users && !everyCustomer ? { in: f.users } : undefined }, select: { budget: true, qualification: { select: { data: true } } } }),
    prisma.quotation.findMany({ where: { status: { not: 'Draft' }, createdAt: dayRange(f.from, f.to), ...(f.users && !everyCustomer ? { createdById: { in: f.users } } : {}) }, select: { total: true } }),
    prisma.invoice.findMany({ where: { clientId: client, status: { in: ['ISSUED', 'PARTIAL', 'PAID'] }, issueDate: dates }, select: { total: true } }), prisma.paymentSubmission.findMany({ where: { status: 'Pending', invoice: { clientId: client } }, select: { amount: true } }),
    prisma.receipt.findMany({ where: { voidJournalId: null, receivedDate: dates, invoice: { clientId: client } }, select: { amount: true } }),
    prisma.receipt.findMany({ where: { voidJournalId: { not: null }, invoice: { clientId: client } }, select: { amount: true, voidJournalId: true } }),
    prisma.invoice.findMany({ where: { clientId: client, status: { in: ['ISSUED', 'PARTIAL'] } }, select: { total: true, receipts: { select: { amount: true, voidJournalId: true } } } }),
    prisma.journalLine.aggregate({ where: { account: { type: 'INCOME' }, journal: { entryDate: dates }, ...(everyCustomer ? {} : { clientId: { in: ids } }) }, _sum: { debit: true, credit: true } }),
  ]);
  const refundJournals = new Set((await prisma.journal.findMany({ where: { id: { in: refunds.map((r) => r.voidJournalId!) }, kind: 'refund', entryDate: dates }, select: { id: true } })).map((j) => j.id));
  const total = (rows: { amount?: unknown; total?: unknown; value?: unknown }[]) => toDec(sum(rows.map((r) => dec(String(r.amount ?? r.total ?? r.value ?? 0)))));
  const price = (l: (typeof open)[number]) => { const q = (l.qualification?.data ?? {}) as Record<string, string>; const a = q.packageBResponse && q.packageBResponse !== 'Rejected' ? q.packageBPrice : q.packageAPrice; return /^\d+(\.\d{1,2})?$/.test(a ?? '') ? dec(a) : dec(l.budget); };
  return {
    potential: toDec(sum(open.map(price))), quoted: total(quotes), confirmed: total(deals.filter((d) => (everyCustomer || ids.includes(d.clientId!)) && localYmd(d.createdAt) >= f.from && localYmd(d.createdAt) <= f.to)), invoiced: total(invoices), paymentPending: total(slips), verified: total(receipts),
    refunded: total(refunds.filter((r) => refundJournals.has(r.voidJournalId!))), outstanding: toDec(sum(due.map((i) => outstanding(dec(i.total), i.receipts.map((r) => ({ amount: dec(r.amount), voided: !!r.voidJournalId })))))), recognised: toDec(dec(income._sum.credit) - dec(income._sum.debit)),
  };
}

// ------------------------------------------------------------------ management dashboard
export async function managementDashboard(u: AuthUser, q: { from: string; to: string; campaignId?: number | null; userId?: number | null }) {
  const visible = visibleUserIds(u), users = q.userId ? [q.userId] : visible;
  const f: Filter = { from: q.from, to: q.to, users, campaignId: q.campaignId };
  const r = await collect(Object.keys(RECORDS) as Metric[], f);
  const people = (await loadPeople(users ? { id: { in: users } } : {})), ctx = await PerformanceContext.load(people, q.from, q.to);
  const by = (m: Metric, id: number) => r[m].filter((x) => x.userId === id).length;
  const date = q.to > ctx.today ? ctx.today : q.to, month = periodWindow('monthly', date), week = periodWindow('weekly', date);
  const wide: Filter = { ...f, from: week.start < month.start ? week.start : month.start, to: week.end > month.end ? week.end : month.end };
  const base = { research: await records('research_valid', wide), acquisition: await records('contacts', wide) }, wonMonth = await records('won', { ...f, from: month.start, to: month.end });
  const employees = people.map((p) => {
    const types = ctx.types(p, date);
    const row = {
      userId: p.id, name: p.name, employeeNo: p.employeeNo, types, research: by('research_valid', p.id), contacts: by('contacts', p.id), calls: by('calls', p.id), followUps: by('follow_up_activities', p.id), followUpsOverdue: by('follow_ups_all_overdue', p.id), meetings: by('meetings', p.id), won: by('won', p.id), lost: by('lost', p.id), openLeads: by('pipeline_open', p.id), overdueLeads: by('overdue_leads', p.id),
      conversion: pctOf(by('won', p.id), by('contacts', p.id)),
      targets: types.map((type) => ({ type, periods: (['daily', 'weekly', 'monthly'] as const).map((k) => periodBlock(ctx, p, type, k, date, base[type].filter((x) => x.userId === p.id))), wins: type === 'acquisition' ? progressOf(ctx.plannedWins(p, date), wonMonth.filter((x) => x.userId === p.id).length) : null })),
    };
    return row;
  }).filter((e) => e.types.length || e.research || e.contacts || e.calls || e.won || e.lost || e.openLeads);
  const names = await campaignNames([...r.contacts, ...r.won, ...r.lost].map((x) => x.campaignId));
  // Forecast: this month's pace over the company's working days, carried to the end of the month.
  const cal = await workCalendar(month.start, month.end), days: string[] = [];
  for (let d = month.start; d <= month.end; d = addDays(d, 1)) if (cal.workdays.includes(isoWeekday(d)) && !new Set(cal.holidays).has(d)) days.push(d);
  const passed = days.filter((d) => d < ctx.today || (d === ctx.today && ctx.dayFinished)).length, forecast = (n: number) => (passed ? Math.round((n / passed) * days.length) : null);
  const monthRows = { contacts: inRange(base.acquisition, month.start, month.end).length, research: inRange(base.research, month.start, month.end).length };
  const allMoney = can(u, 'finance.view') || can(u, 'dashboard.finance');
  return {
    range: { from: q.from, to: q.to }, counts: counts(r), definitions: Object.fromEntries(Object.entries(RECORDS).map(([k, v]) => [k, { label: v.label, kind: v.kind }])), employees, conversion: await conversion(r.contacts, r.won, q.from),
    campaigns: conversionTable(r.contacts, r.won, r.lost, (x) => (x.campaignId ? names.get(x.campaignId) : 'No campaign')), industries: conversionTable(r.contacts, r.won, r.lost, (x) => x.industry),
    lostReasons: [...groupBy(r.lost, (x) => x.detail)].map(([name, x]) => ({ name, count: x.length })).sort((a, b) => b.count - a.count),
    forecast: { month: month.start.slice(0, 7), workingDays: days.length, passedDays: passed, contacts: { actual: monthRows.contacts, forecast: forecast(monthRows.contacts) }, research: { actual: monthRows.research, forecast: forecast(monthRows.research) }, won: { actual: wonMonth.length, forecast: forecast(wonMonth.length) } },
    finance: await salesFinance(f), companyFinance: allMoney ? await salesFinance(f, true) : null,
  };
}

// ------------------------------------------------------------------ planning
/** Work left from before a period. Listed with its original dates; never counted again and never added to a target. */
export async function carryForward(p: Person, periodStart: string) {
  const before = addDays(periodStart, -1), f: Filter = { from: '2000-01-01', to: before, users: [p.id] };
  const r = await collect(['research_unassigned', 'stage_new', 'follow_ups_pending', 'follow_ups_overdue', 'meetings'], f);
  const old = (x: Rec) => !!x.at && localYmd(x.at) <= before;
  const mine = { ownerId: p.id, ...openLead };
  const [proposals, decisions, payments] = await Promise.all([
    prisma.proposal.findMany({ where: { status: 'Sent', createdAt: { lt: day(periodStart) }, lead: { ownerId: p.id } }, select: { id: true, referenceNo: true, name: true, createdAt: true, leadId: true } }),
    prisma.lead.findMany({ where: { ...mine, stage: { key: 'follow_up_2' }, stageEnteredAt: { lt: day(periodStart) } }, select: { id: true, referenceNo: true, name: true, stageEnteredAt: true } }),
    prisma.salesDeal.findMany({ where: { status: 'Payment pending', ownerUserId: p.id, createdAt: { lt: day(periodStart) } }, select: { id: true, title: true, leadId: true, createdAt: true } }),
  ]);
  const ctx = await PerformanceContext.load([p], addDays(periodStart, -62), periodStart), prev = { month: addDays(`${periodStart.slice(0, 7)}-01`, -1), week: addDays(periodWindow('weekly', periodStart).start, -1) };
  const gaps = [];
  for (const type of ctx.types(p, before)) for (const [period, date] of [['weekly', prev.week], ['monthly', prev.month]] as const) {
    const w = ctx.planned(p, type, period, date), actual = (await records(type === 'research' ? 'research_valid' : 'contacts', { from: w.start, to: w.end, users: [p.id] })).length;
    if (w.target > actual) gaps.push({ type, period, start: w.start, end: w.end, ...progressOf(w.target, actual) });
  }
  const item = (x: Rec) => ({ id: x.id, leadId: x.leadId, researchId: x.researchId ?? null, title: x.title, ref: x.ref, at: x.at, detail: x.detail });
  return {
    groups: [
      { key: 'research_unassigned', label: 'Unassigned research leads', items: r.research_unassigned.map(item) }, { key: 'uncontacted', label: 'Assigned leads not contacted', items: r.stage_new.filter(old).map(item) },
      { key: 'pending_follow_ups', label: 'Pending follow-ups', items: r.follow_ups_pending.map(item) }, { key: 'overdue_follow_ups', label: 'Overdue follow-ups', items: r.follow_ups_overdue.map(item) },
      { key: 'meetings', label: 'Meetings still to take place', items: r.meetings.filter((m) => m.at && m.at > new Date()).map(item) },
      { key: 'proposals', label: 'Proposals waiting for an answer', items: proposals.map((x) => ({ id: `p${x.id}`, leadId: x.leadId, researchId: null, title: x.name, ref: x.referenceNo, at: x.createdAt, detail: 'Sent' })) },
      { key: 'decisions', label: 'Customer decisions pending', items: decisions.map((x) => ({ id: `l${x.id}`, leadId: x.id, researchId: null, title: x.name, ref: x.referenceNo, at: x.stageEnteredAt, detail: 'Follow-up 02' })) },
      { key: 'payments', label: 'Payments pending', items: payments.map((x) => ({ id: `d${x.id}`, leadId: x.leadId, researchId: null, title: x.title, ref: null, at: x.createdAt, detail: 'Payment pending' })) },
    ].filter((g) => g.items.length), gaps,
  };
}

export async function planActuals(p: Person, start: string, end: string) {
  const f: Filter = { from: start, to: end, users: [p.id] };
  const c = counts(await collect(['research_valid', 'contacts', 'won', 'follow_ups_due', 'follow_ups_completed', 'meetings'], f));
  return { research: c.research_valid, contacts: c.contacts, wins: c.won, followUps: c.follow_ups_completed, followUpsDue: c.follow_ups_due, meetings: c.meetings, revenue: (await salesFinance(f)).verified };
}
export { userNames };
