/**
 * Target management service: default catalogue, working calendar, record
 * scopes (who sees / manages / approves what) and target evaluation.
 */
import { evaluateProgress, periodWindow, businessDayFraction, localDate, addDays, ProgressResult, TargetPeriod, WorkCalendar } from '@dulan/domain';
import { prisma, Prisma, ymd, forbidden } from '../../lib/core.js';
import { getSetting, setSetting, notify, NotifyInput } from '../../lib/services.js';
import { can, scope, AuthUser } from '../../middleware/auth.js';
import { SOURCE_BY_KEY, SourceCache, aggregate } from './sources.js';

export const TZ = 'Asia/Colombo';
export const todayLocal = () => localDate(new Date(), TZ);
export const localHour = (d = new Date()) => { const l = new Date(d.getTime() + 330 * 60_000); return l.getUTCHours() + l.getUTCMinutes() / 60; };

// ------------------------------------------------------------------ default catalogue
type KpiSeed = { key: string; name: string; source: string; unit?: string; aggregation?: string; direction?: string; description?: string };
export const DEFAULT_CATALOG: { key: string; name: string; color: string; description: string; kpis: KpiSeed[] }[] = [
  { key: 'lead_research', name: 'Lead Research', color: '#5369dc', description: 'Finding, verifying and qualifying new prospects.', kpis: [
    { key: 'new_leads_identified', name: 'New leads identified', source: 'research.identified' },
    { key: 'verified_leads', name: 'Verified leads collected', source: 'research.verified' },
    { key: 'qualified_leads', name: 'Qualified leads generated', source: 'research.qualified' },
    { key: 'leads_uploaded', name: 'Leads uploaded to CRM', source: 'research.uploaded' },
  ] },
  { key: 'sales_outreach', name: 'Sales Outreach', color: '#28a696', description: 'Contacting leads and following up.', kpis: [
    { key: 'leads_contacted', name: 'Leads contacted', source: 'outreach.contacted' },
    { key: 'outbound_calls', name: 'Outbound calls completed', source: 'outreach.calls' },
    { key: 'successful_calls', name: 'Successful calls', source: 'outreach.successful_calls' },
    { key: 'whatsapp_messages', name: 'WhatsApp messages sent', source: 'outreach.whatsapp' },
    { key: 'followups_completed', name: 'Follow-ups completed', source: 'outreach.followups' },
    { key: 'pending_followups', name: 'Pending follow-ups (maximum)', source: 'outreach.pending_followups', direction: 'lower' },
  ] },
  { key: 'sales_conversion', name: 'Sales Conversion', color: '#c4800e', description: 'Turning interest into clients and revenue.', kpis: [
    { key: 'interested_leads', name: 'Interested leads', source: 'conversion.interested' },
    { key: 'meetings_scheduled', name: 'Meetings scheduled', source: 'conversion.meetings_scheduled' },
    { key: 'meetings_completed', name: 'Meetings completed', source: 'conversion.meetings_completed' },
    { key: 'proposals_sent', name: 'Proposals sent', source: 'conversion.proposals' },
    { key: 'quotations_sent', name: 'Quotations sent', source: 'conversion.quotations' },
    { key: 'free_trials', name: 'Free trials confirmed', source: 'conversion.trials' },
    { key: 'new_clients', name: 'New clients acquired', source: 'conversion.new_clients' },
    { key: 'deals_closed', name: 'Deals closed', source: 'conversion.deals_closed' },
    { key: 'sales_revenue', name: 'Sales revenue generated', source: 'conversion.revenue', unit: 'LKR' },
    { key: 'payments_received', name: 'Payments received', source: 'finance.payments', unit: 'LKR' },
  ] },
  { key: 'digital_marketing', name: 'Digital Marketing', color: '#a64bd6', description: 'Generating and qualifying inbound demand.', kpis: [
    { key: 'inbound_enquiries', name: 'Inbound enquiries generated', source: 'marketing.inbound' },
    { key: 'campaign_leads', name: 'Campaign leads generated', source: 'marketing.campaign_leads' },
    { key: 'qualified_marketing_leads', name: 'Qualified marketing leads', source: 'marketing.qualified' },
    { key: 'cost_per_lead', name: 'Cost per lead', source: 'manual', unit: 'LKR', aggregation: 'latest', direction: 'lower', description: 'Record the period’s cost per lead (ad spend ÷ leads). Lower is better.' },
    { key: 'campaign_conversions', name: 'Campaign conversions', source: 'marketing.conversions' },
  ] },
];

let ensured = false;
/** Creates the default categories and KPIs once (also run by the seed). Never overwrites administrators’ edits. */
export async function ensureDefaults(): Promise<void> {
  if (ensured) return;
  const flag = 'seed.targets.catalog.v1';
  if (await prisma.setting.findUnique({ where: { key: flag } })) { ensured = true; return; }
  for (const [ci, c] of DEFAULT_CATALOG.entries()) {
    const cat = await prisma.targetCategory.upsert({ where: { key: c.key }, create: { key: c.key, name: c.name, color: c.color, description: c.description, position: ci + 1, isSystem: true }, update: {} });
    for (const [ki, k] of c.kpis.entries()) {
      const src = SOURCE_BY_KEY.get(k.source);
      await prisma.targetKpi.upsert({
        where: { key: k.key },
        create: { key: k.key, categoryId: cat.id, name: k.name, source: k.source, unit: k.unit ?? (src?.unit === 'currency' ? 'LKR' : 'count'), aggregation: k.aggregation ?? (src?.aggregation ?? 'sum'), direction: k.direction ?? 'higher', description: k.description ?? src?.description ?? null, position: ki + 1, isSystem: true },
        update: {},
      });
    }
  }
  await prisma.setting.upsert({ where: { key: flag }, create: { key: flag, value: new Date().toISOString() }, update: {} });
  ensured = true;
}

/** KPIs added after the first catalogue. Each is offered once; an administrator who removes it keeps it removed. */
const LATER_KPIS = [
  { key: 'new_contacts', name: 'New contacts', source: 'sales.first_contacts', beside: 'outreach.contacted' },
  { key: 'valid_follow_ups', name: 'Completed follow-up activities', source: 'sales.follow_up_activities', beside: 'outreach.followups' },
  { key: 'validated_wins', name: 'Won leads (validated)', source: 'sales.wins', beside: 'conversion.deals_closed' },
];
export async function ensureSalesKpis(): Promise<void> {
  const flag = 'seed.targets.catalog.v2';
  if (await prisma.setting.findUnique({ where: { key: flag } })) return;
  for (const k of LATER_KPIS) {
    const next = await prisma.targetKpi.findFirst({ where: { source: k.beside }, select: { categoryId: true } });
    if (!next) continue;
    await prisma.targetKpi.upsert({ where: { key: k.key }, create: { key: k.key, categoryId: next.categoryId, name: k.name, source: k.source, unit: 'count', aggregation: 'count', direction: 'higher' }, update: {} });
  }
  await prisma.setting.upsert({ where: { key: flag }, create: { key: flag, value: new Date().toISOString() }, update: {} });
}

// ------------------------------------------------------------------ settings & calendar
export interface TargetSettings { workdays: number[]; dayStartHour: number; dayEndHour: number; onTrackPct: number; atRiskPct: number }
export async function targetSettings(): Promise<TargetSettings> {
  const days = (await getSetting('targets.workdays', '1,2,3,4,5')).split(',').map(Number).filter((n) => n >= 1 && n <= 7);
  return {
    workdays: days.length ? days : [1, 2, 3, 4, 5],
    dayStartHour: Number(await getSetting('targets.dayStartHour', '9')) || 9,
    dayEndHour: Number(await getSetting('targets.dayEndHour', '17')) || 17,
    onTrackPct: Number(await getSetting('targets.onTrackPct', '90')) || 90,
    atRiskPct: Number(await getSetting('targets.atRiskPct', '70')) || 70,
  };
}
export async function saveTargetSettings(s: TargetSettings): Promise<void> {
  await setSetting('targets.workdays', [...new Set(s.workdays)].sort().join(','));
  await setSetting('targets.dayStartHour', String(s.dayStartHour));
  await setSetting('targets.dayEndHour', String(s.dayEndHour));
  await setSetting('targets.onTrackPct', String(s.onTrackPct));
  await setSetting('targets.atRiskPct', String(s.atRiskPct));
}
export async function workCalendar(from: string, to: string, s?: TargetSettings): Promise<WorkCalendar> {
  const settings = s ?? (await targetSettings());
  const holidays = await prisma.holiday.findMany({ where: { date: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${to}T00:00:00Z`) } }, select: { date: true } });
  return { workdays: settings.workdays, holidays: new Set(holidays.map((h) => ymd(h.date)!)) };
}

// ------------------------------------------------------------------ scopes
const assigneeInclude = { kpi: { include: { category: true } }, team: { select: { id: true, name: true, leaderId: true, departmentId: true } } } satisfies Prisma.TargetInclude;
export type TargetRow = Prisma.TargetGetPayload<{ include: typeof assigneeInclude }>;
export const targetInclude = assigneeInclude;

export async function departmentUserIds(departmentId: number | null | undefined): Promise<number[]> {
  if (!departmentId) return [];
  return (await prisma.employee.findMany({ where: { departmentId, userId: { not: null }, archived: false }, select: { userId: true } })).map((e) => e.userId!);
}

/** Users whose work a manager may see (null = everyone). */
export async function managedUserIds(u: AuthUser, permission = 'targets.manage'): Promise<number[] | null> {
  const s = scope(u, permission);
  if (!s) return [u.id];
  if (s === 'all') return null;
  const ids = new Set<number>([u.id, ...u.teamUserIds]);
  if (s === 'department') (await departmentUserIds(u.departmentId)).forEach((x) => ids.add(x));
  const led = await prisma.targetTeam.findMany({ where: { leaderId: u.id }, select: { members: { select: { userId: true } } } });
  led.forEach((t) => t.members.forEach((m) => ids.add(m.userId)));
  return [...ids];
}

/** Targets the user can see: their own (personal, team, department, company) plus everything in their management scope. */
export async function visibleTargetWhere(u: AuthUser): Promise<Prisma.TargetWhereInput> {
  const s = scope(u, 'targets.manage');
  if (u.isAdmin || s === 'all') return {};
  const own: Prisma.TargetWhereInput[] = [
    { assigneeType: 'user', userId: u.id },
    { assigneeType: 'team', team: { members: { some: { userId: u.id } } } },
    { assigneeType: 'company' },
    { createdById: u.id },
  ];
  if (u.departmentId) own.push({ assigneeType: 'department', departmentId: u.departmentId });
  if (s) {
    const users = (await managedUserIds(u)) ?? [];
    own.push({ assigneeType: 'user', userId: { in: users } }, { assigneeType: 'team', team: { leaderId: u.id } });
    if (s === 'department' && u.departmentId) own.push({ assigneeType: 'team', team: { departmentId: u.departmentId } });
  }
  return { OR: own };
}

/** Can the user create/edit a target with this assignment? (server-side, never only the UI) */
export async function assertCanAssign(u: AuthUser, a: { assigneeType: string; userId?: number | null; teamId?: number | null; departmentId?: number | null }): Promise<void> {
  if (!can(u, 'targets.manage')) throw forbidden('Only managers can set targets.');
  const s = scope(u, 'targets.manage');
  if (u.isAdmin || s === 'all') return;
  if (a.assigneeType === 'company') throw forbidden('Company-wide targets need company-wide target permission.');
  if (a.assigneeType === 'department') { if (s === 'department' && a.departmentId === u.departmentId) return; throw forbidden('You can only set targets for your own department.'); }
  if (a.assigneeType === 'team') {
    const t = a.teamId ? await prisma.targetTeam.findUnique({ where: { id: a.teamId }, select: { leaderId: true, departmentId: true } }) : null;
    if (t && (t.leaderId === u.id || (s === 'department' && t.departmentId && t.departmentId === u.departmentId))) return;
    throw forbidden('You can only set targets for teams you lead or that belong to your department.');
  }
  const users = (await managedUserIds(u)) ?? [];
  if (!a.userId || !users.includes(a.userId)) throw forbidden('You can only set targets for people in your team or department.');
}

export async function assertCanManageTarget(u: AuthUser, t: { assigneeType: string; userId: number | null; teamId: number | null; departmentId: number | null; createdById: number | null }): Promise<void> {
  if (!can(u, 'targets.manage')) throw forbidden('Only managers can change targets.');
  if (t.createdById === u.id && scope(u, 'targets.manage') === 'all') return;
  await assertCanAssign(u, t);
}

// ------------------------------------------------------------------ assignee resolution
export class AssigneeResolver {
  private teams = new Map<number, Promise<number[]>>();
  private depts = new Map<number, Promise<number[]>>();
  /** Users whose achievements count toward the target (null = everyone). */
  async users(t: { assigneeType: string; userId: number | null; teamId: number | null; departmentId: number | null }): Promise<number[] | null> {
    if (t.assigneeType === 'company') return null;
    if (t.assigneeType === 'user') return t.userId ? [t.userId] : [];
    if (t.assigneeType === 'team') {
      if (!t.teamId) return [];
      let p = this.teams.get(t.teamId);
      if (!p) { p = prisma.targetTeamMember.findMany({ where: { teamId: t.teamId }, select: { userId: true } }).then((r) => r.map((x) => x.userId)); this.teams.set(t.teamId, p); }
      return p;
    }
    if (!t.departmentId) return [];
    let p = this.depts.get(t.departmentId);
    if (!p) { p = departmentUserIds(t.departmentId); this.depts.set(t.departmentId, p); }
    return p;
  }
}

// ------------------------------------------------------------------ evaluation
export interface Evaluated extends ProgressResult {
  id: number; name: string; description: string | null; kpiId: number; kpi: string; kpiKey: string; categoryId: number; category: string; categoryColor: string | null;
  unit: string; source: string; direction: string; calcMethod: string; assigneeType: string; userId: number | null; teamId: number | null; departmentId: number | null; campaignId: number | null;
  assignee: string; periodType: string; recurring: boolean; priority: string; lifecycle: string; parentId: number | null; familyId: number; isOverride: boolean;
  start: string; end: string; target: number; achieved: number; pending: number; records: number;
}

/** The window of a target for a reference date (recurring targets repeat every period). Null when inactive on that date. */
export function instanceWindow(t: { periodType: string; recurring: boolean; startDate: Date; endDate: Date | null }, refDate: string): { start: string; end: string } | null {
  const s = ymd(t.startDate)!;
  const e = t.endDate ? ymd(t.endDate)! : null;
  if (t.recurring && t.periodType !== 'custom') {
    if (refDate < s || (e && refDate > e)) return null;
    const w = periodWindow(t.periodType as Exclude<TargetPeriod, 'custom'>, refDate);
    return { start: w.start < s ? s : w.start, end: e && w.end > e ? e : w.end };
  }
  return { start: s, end: e ?? s };
}

export interface EvalContext { cache: SourceCache; resolver: AssigneeResolver; settings: TargetSettings; calendar: WorkCalendar; today: string; hour: number; names: Map<string, string> }

export async function evalContext(rangeFrom: string, rangeTo: string): Promise<EvalContext> {
  const settings = await targetSettings();
  const today = todayLocal();
  const from = rangeFrom < today ? rangeFrom : today;
  const to = rangeTo > today ? rangeTo : today;
  return { cache: new SourceCache(), resolver: new AssigneeResolver(), settings, calendar: await workCalendar(addDays(from, -40), addDays(to, 40), settings), today, hour: localHour(), names: new Map() };
}

export async function assigneeNames(rows: { assigneeType: string; userId: number | null; teamId: number | null; departmentId: number | null; team?: { name: string } | null }[]): Promise<Map<string, string>> {
  const userIds = [...new Set(rows.map((r) => r.userId).filter((x): x is number => !!x))];
  const deptIds = [...new Set(rows.map((r) => r.departmentId).filter((x): x is number => !!x))];
  const [users, depts] = await Promise.all([
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [],
    deptIds.length ? prisma.department.findMany({ where: { id: { in: deptIds } }, select: { id: true, name: true } }) : [],
  ]);
  const m = new Map<string, string>();
  users.forEach((u) => m.set(`u${u.id}`, u.name));
  depts.forEach((d) => m.set(`d${d.id}`, d.name));
  return m;
}
const assigneeLabel = (t: TargetRow, names: Map<string, string>) =>
  t.assigneeType === 'company' ? 'Whole company' : t.assigneeType === 'team' ? `Team: ${t.team?.name ?? '—'}` : t.assigneeType === 'department' ? `Dept: ${names.get(`d${t.departmentId}`) ?? '—'}` : names.get(`u${t.userId}`) ?? '—';

/** Achieved value of a KPI for a set of users in a window (automatic source or approved manual entries). */
export async function measure(ctx: EvalContext, kpi: { source: string; aggregation: string }, familyIds: number[] | null, users: number[] | null, campaignId: number | null, start: string, end: string): Promise<{ achieved: number; pending: number; records: number }> {
  if (kpi.source !== 'manual') {
    const def = SOURCE_BY_KEY.get(kpi.source);
    if (!def) return { achieved: 0, pending: 0, records: 0 };
    const r = aggregate(await ctx.cache.events(kpi.source, start, end), users ? new Set(users) : null, campaignId, def.aggregation);
    return { achieved: r.value, pending: 0, records: r.records };
  }
  const where: Prisma.TargetEntryWhereInput = { entryDate: { gte: new Date(`${start}T00:00:00Z`), lte: new Date(`${end}T00:00:00Z`) }, status: { in: ['Approved', 'Pending'] } };
  if (familyIds) where.familyId = { in: familyIds };
  if (users) where.userId = { in: users };
  const entries = await prisma.targetEntry.findMany({ where, select: { value: true, status: true, entryDate: true, id: true }, orderBy: [{ entryDate: 'asc' }, { id: 'asc' }] });
  const approved = entries.filter((e) => e.status === 'Approved');
  const pend = entries.filter((e) => e.status === 'Pending');
  const total = (rows: typeof entries) => (kpi.aggregation === 'latest' ? (rows.length ? Number(rows[rows.length - 1]!.value) : 0) : rows.reduce((a, e) => a + Number(e.value), 0));
  return { achieved: Math.round(total(approved) * 100) / 100, pending: Math.round(total(pend) * 100) / 100, records: approved.length };
}

export async function evaluate(ctx: EvalContext, t: TargetRow, window: { start: string; end: string }): Promise<Evaluated> {
  const users = await ctx.resolver.users(t);
  const familyId = t.familyId ?? t.id;
  const m = await measure(ctx, t.kpi, [familyId], t.assigneeType === 'company' ? null : users, t.campaignId, window.start, window.end);
  const target = Number(t.targetValue);
  const progress = evaluateProgress({
    target, achieved: m.achieved, start: window.start, end: window.end, today: ctx.today, calendar: ctx.calendar, direction: t.kpi.direction === 'lower' ? 'lower' : 'higher',
    dayFraction: businessDayFraction(ctx.hour, ctx.settings.dayStartHour, ctx.settings.dayEndHour), onTrackRatio: ctx.settings.onTrackPct / 100, atRiskRatio: ctx.settings.atRiskPct / 100,
  });
  return {
    ...progress, id: t.id, name: t.name, description: t.description, kpiId: t.kpiId, kpi: t.kpi.name, kpiKey: t.kpi.key, categoryId: t.kpi.categoryId, category: t.kpi.category.name, categoryColor: t.kpi.category.color,
    unit: t.unit ?? t.kpi.unit, source: t.kpi.source, direction: t.kpi.direction, calcMethod: t.kpi.source === 'manual' ? 'manual' : 'auto', assigneeType: t.assigneeType, userId: t.userId, teamId: t.teamId, departmentId: t.departmentId,
    campaignId: t.campaignId, assignee: assigneeLabel(t, ctx.names), periodType: t.periodType, recurring: t.recurring, priority: t.priority, lifecycle: t.status, parentId: t.parentId, familyId, isOverride: t.isOverride,
    start: window.start, end: window.end, target, achieved: m.achieved, pending: m.pending, records: m.records,
  };
}

/** Evaluates many targets for a reference date (inactive instances are skipped). */
export async function evaluateAll(ctx: EvalContext, rows: TargetRow[], refDate: string, overlap?: { start: string; end: string }): Promise<Evaluated[]> {
  (await assigneeNames(rows)).forEach((v, k) => ctx.names.set(k, v));
  const out: Evaluated[] = [];
  await Promise.all(rows.map(async (t) => {
    const w = instanceWindow(t, refDate);
    if (!w) return;
    if (overlap && (w.end < overlap.start || w.start > overlap.end)) return;
    out.push(await evaluate(ctx, t, w));
  }));
  const rank: Record<string, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };
  return out.sort((a, b) => (rank[a.priority] ?? 9) - (rank[b.priority] ?? 9) || a.name.localeCompare(b.name));
}

/** Users who are notified about a target (its assignees; the company-wide audience is the creator only). */
export async function audience(t: { assigneeType: string; userId: number | null; teamId: number | null; departmentId: number | null }): Promise<number[]> {
  return (await new AssigneeResolver().users(t)) ?? [];
}

/**
 * notify() for target alerts, skipping people who already have this alert.
 * (notify() also deduplicates, but through a unique-key error that Prisma logs;
 * dashboards re-check completions on every load, so skip those quietly.)
 */
export async function notifyOnce(n: NotifyInput & { dedupeKey: string }): Promise<void> {
  const ids = [...new Set(n.userIds.filter((x): x is number => !!x))];
  if (!ids.length) return;
  const have = new Set((await prisma.notification.findMany({ where: { dedupeKey: n.dedupeKey, userId: { in: ids } }, select: { userId: true } })).map((r) => r.userId));
  const left = ids.filter((x) => !have.has(x));
  if (left.length) await notify({ ...n, userIds: left });
}

/** Completion notification (once per target window). */
export async function notifyCompleted(rows: Evaluated[], creators: Map<number, number | null>): Promise<void> {
  for (const e of rows.filter((x) => x.status === 'completed' && !x.ended && x.direction !== 'lower')) {
    const users = [...(await audience(e)), creators.get(e.id)];
    await notifyOnce({ userIds: users, type: 'target.completed', title: `Target achieved: ${e.name}`, body: `${e.achieved} of ${e.target} ${e.unit === 'count' ? '' : e.unit} (${e.start} – ${e.end}).`.replace(/\s+/g, ' '), entityType: 'target', entityId: e.id, link: `/targets?target=${e.id}`, dedupeKey: `target-done-${e.id}-${e.start}` }).catch(() => undefined);
  }
}
