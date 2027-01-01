/** Automatic sales and research reports, built from the same records as the dashboards. */
import { addDays, localYmd, pctOf } from '@dulan/domain';
import { prisma } from '../../lib/core.js';
import { Column } from '../../lib/exports.js';
import { AuthUser } from '../../middleware/auth.js';
import { userNames } from '../campaigns/service.js';
import { collect, duplicatesPrevented, Filter, loadPeople, managementDashboard, missedTargets, PerformanceContext, Rec, records, salesFinance, visibleUserIds } from './performance.js';

interface Range { from: string; to: string }
interface SalesReport { title: string; permission: string; columns: Column[]; run: (f: Range, u: AuthUser) => Promise<Record<string, unknown>[]> }
const c = (key: string, label: string, type?: Column['type']): Column => ({ key, label, ...(type ? { type } : {}) });
const n = (key: string, label: string) => c(key, label, 'number');
const when = (d: Date | string | null | undefined) => (d ? new Date(new Date(d).getTime() + 330 * 60_000).toISOString().slice(0, 16).replace('T', ' ') : '');
const base = (f: Range, u: AuthUser): Filter => ({ from: f.from, to: f.to, users: visibleUserIds(u) });
const P = 'sales.performance.view';
const at = (rows: Rec[], user: number, day?: string) => rows.filter((r) => r.userId === user && (!day || localYmd(r.at!) === day)).length;
async function context(f: Range, u: AuthUser) { const v = visibleUserIds(u), people = await loadPeople(v ? { id: { in: v } } : {}); return { people, ctx: await PerformanceContext.load(people, f.from, f.to) }; }
const days = (f: Range) => { const out: string[] = []; for (let d = f.from; d <= f.to && out.length < 800; d = addDays(d, 1)) out.push(d); return out; };
async function listed(rows: Rec[], extra: (r: Rec) => Record<string, unknown> = () => ({})) { const names = await userNames(rows.map((r) => r.userId)); return rows.map((r) => ({ ref: r.ref, lead: r.title, employee: r.userId ? names[r.userId] : '', at: when(r.at), industry: r.industry ?? '', detail: r.detail ?? '', ...extra(r) })); }

const periodReport = (period: 'weekly' | 'monthly'): SalesReport => ({
  title: `${period === 'weekly' ? 'Weekly' : 'Monthly'} employee performance`, permission: P,
  columns: [c('start', 'From'), c('end', 'To'), c('employee', 'Employee'), c('employeeNo', 'Employee ID'), c('type', 'Target'), n('workingDays', 'Working days'), n('target', 'Planned'), n('actual', 'Actual'), n('variance', 'Variance'), n('pct', '%'), n('wins', 'Won'), n('winTarget', 'Won target')],
  run: async (f, u) => {
    const { people, ctx } = await context(f, u), seen = new Map<string, { start: string; end: string; date: string }>();
    // Whole weeks or months that touch the chosen dates.
    for (const d of days(f)) { const w = ctx.planned(people[0]!, 'research', period, d); if (!seen.has(w.start)) seen.set(w.start, { start: w.start, end: w.end, date: d }); }
    const windows = [...seen.values()];
    if (!windows.length) return [];
    const r = await collect(['research_valid', 'contacts', 'won'], { ...base(f, u), from: windows[0]!.start, to: windows[windows.length - 1]!.end }), out = [];
    for (const w of windows) for (const p of people) for (const type of ['research', 'acquisition'] as const) {
      const inW = (rows: Rec[]) => rows.filter((x) => x.userId === p.id && localYmd(x.at!) >= w.start && localYmd(x.at!) <= w.end).length;
      const plan = ctx.planned(p, type, period, w.date), actual = inW(type === 'research' ? r.research_valid : r.contacts), wins = type === 'acquisition' ? inW(r.won) : 0;
      if (plan.target || actual || wins) out.push({ start: w.start, end: w.end, employee: p.name, employeeNo: p.employeeNo ?? '', type: type === 'research' ? 'Lead research' : 'Customer acquisition', workingDays: plan.workingDays, target: plan.target, actual, variance: actual - plan.target, pct: pctOf(actual, plan.target) ?? '', wins: type === 'acquisition' ? wins : '', winTarget: type === 'acquisition' && period === 'monthly' ? ctx.plannedWins(p, w.date) : '' });
    }
    return out;
  },
});
const dimension = (title: string, pick: 'campaigns' | 'industries', label: string): SalesReport => ({ title, permission: P, columns: [c('name', label), n('contacts', 'New contacts'), n('won', 'Won'), n('lost', 'Lost'), n('conversion', 'Conversion %')], run: async (f, u) => (await managementDashboard(u, f))[pick].map((x) => ({ ...x, conversion: x.conversion ?? '' })) });
const LISTED = [c('ref', 'Lead ID'), c('lead', 'Business name'), c('employee', 'Employee'), c('at', 'Date'), c('industry', 'Industry')];

export const SALES_REPORTS: Record<string, SalesReport> = {
  'daily-lead-research': {
    title: 'Daily lead research', permission: P, columns: [c('date', 'Date'), c('employee', 'Employee'), c('employeeNo', 'Employee ID'), n('target', 'Target'), n('valid', 'Valid leads'), n('remaining', 'Remaining'), n('pct', '%'), n('assigned', 'Assigned'), n('unassigned', 'Unassigned'), n('duplicates', 'Duplicates prevented')],
    run: async (f, u) => {
      const { people, ctx } = await context(f, u), b = base(f, u), r = await collect(['research_valid', 'research_assigned'], b), dup = await duplicatesPrevented(b), out = [];
      for (const date of days(f).filter((d) => d <= ctx.today)) for (const p of people) {
        const target = ctx.planned(p, 'research', 'daily', date).target, valid = at(r.research_valid, p.id, date), assigned = at(r.research_assigned, p.id, date), duplicates = dup.filter((d) => d.userId === p.id && localYmd(d.at) === date).length;
        if (target || valid || duplicates) out.push({ date, employee: p.name, employeeNo: p.employeeNo ?? '', target, valid, remaining: Math.max(0, target - valid), pct: pctOf(valid, target) ?? '', assigned, unassigned: valid - assigned, duplicates });
      }
      return out;
    },
  },
  'daily-customer-acquisition': {
    title: 'Daily customer acquisition', permission: P, columns: [c('date', 'Date'), c('employee', 'Employee'), c('employeeNo', 'Employee ID'), n('target', 'Target'), n('contacted', 'New contacts'), n('remaining', 'Remaining'), n('pct', '%'), n('calls', 'Call attempts'), n('answered', 'Answered'), n('unanswered', 'Unanswered'), n('minutes', 'Call minutes'), n('followUpsDue', 'Follow-ups due'), n('followUpsDone', 'Follow-ups completed'), n('meetings', 'Meetings arranged'), n('won', 'Won'), n('lost', 'Lost')],
    run: async (f, u) => {
      const { people, ctx } = await context(f, u), b = base(f, u), r = await collect(['contacts', 'calls', 'calls_answered', 'calls_unanswered', 'follow_ups_due', 'follow_ups_completed', 'won', 'lost'], b), out = [];
      const arranged = await prisma.meeting.findMany({ where: { createdAt: { gte: new Date(`${f.from}T00:00:00+05:30`), lt: new Date(`${addDays(f.to, 1)}T00:00:00+05:30`) }, leadId: { not: null }, NOT: { title: { startsWith: 'Call:' } } }, select: { organizerId: true, createdAt: true } });
      for (const date of days(f).filter((d) => d <= ctx.today)) for (const p of people) {
        const target = ctx.planned(p, 'acquisition', 'daily', date).target, contacted = at(r.contacts, p.id, date), calls = r.calls.filter((x) => x.userId === p.id && localYmd(x.at!) === date), due = at(r.follow_ups_due, p.id, date), won = at(r.won, p.id, date), lost = at(r.lost, p.id, date);
        if (target || contacted || calls.length || due || won || lost) out.push({ date, employee: p.name, employeeNo: p.employeeNo ?? '', target, contacted, remaining: Math.max(0, target - contacted), pct: pctOf(contacted, target) ?? '', calls: calls.length, answered: at(r.calls_answered, p.id, date), unanswered: at(r.calls_unanswered, p.id, date), minutes: Math.round(calls.reduce((s, x) => s + (x.value ?? 0), 0) / 6) / 10, followUpsDue: due, followUpsDone: at(r.follow_ups_completed, p.id, date), meetings: arranged.filter((m) => m.organizerId === p.id && localYmd(m.createdAt) === date).length, won, lost });
      }
      return out;
    },
  },
  'weekly-employee-performance': periodReport('weekly'), 'monthly-employee-performance': periodReport('monthly'),
  'missed-targets': { title: 'Missed daily targets', permission: P, columns: [c('date', 'Date'), c('employee', 'Employee'), c('employeeNo', 'Employee ID'), c('type', 'Target'), n('target', 'Planned'), n('actual', 'Actual'), n('shortfall', 'Shortfall'), n('pct', '%')], run: async (f, u) => missedTargets((await context(f, u)).people, f.from, f.to) as never },
  'lead-assignments': {
    title: 'Lead assignments', permission: P, columns: [c('at', 'Date'), c('ref', 'Lead ID'), c('lead', 'Business name'), c('from', 'From'), c('to', 'To'), c('by', 'Assigned by'), c('kind', 'Type'), c('reason', 'Reason')],
    run: async (f, u) => {
      const v = visibleUserIds(u), rows = await prisma.leadAssignment.findMany({ where: { assignedAt: { gte: new Date(`${f.from}T00:00:00+05:30`), lt: new Date(`${addDays(f.to, 1)}T00:00:00+05:30`) }, ...(v ? { OR: [{ toUserId: { in: v } }, { fromUserId: { in: v } }] } : {}) }, include: { lead: { select: { referenceNo: true, name: true } } }, orderBy: { assignedAt: 'desc' } });
      const names = await userNames(rows.flatMap((r) => [r.fromUserId, r.toUserId, r.byUserId])), who = (id: number | null) => (id ? names[id] ?? '' : '');
      return rows.map((r) => ({ at: when(r.assignedAt), ref: r.lead.referenceNo, lead: r.lead.name, from: who(r.fromUserId), to: who(r.toUserId), by: who(r.byUserId), kind: `${r.bulk ? 'Bulk ' : ''}${r.fromUserId ? 'reassignment' : 'assignment'}`, reason: r.reason ?? '' }));
    },
  },
  'overdue-leads': { title: 'Leads over the permitted stage duration', permission: P, columns: [...LISTED, c('detail', 'Stage')], run: async (f, u) => listed(await records('overdue_leads', base(f, u))) },
  'follow-up-completion': {
    title: 'Follow-up completion', permission: P, columns: [c('employee', 'Employee'), n('due', 'Due'), n('completed', 'Completed'), n('pending', 'Pending'), n('overdue', 'Overdue'), n('moved', 'Moved after due'), n('pct', 'Completion %')],
    run: async (f, u) => {
      const r = await collect(['follow_ups_due', 'follow_ups_completed', 'follow_ups_pending', 'follow_ups_overdue', 'follow_ups_missed'], base(f, u)), ids = [...new Set(r.follow_ups_due.map((x) => x.userId))], names = await userNames(ids);
      return ids.map((id) => { const k = (rows: Rec[]) => rows.filter((x) => x.userId === id).length, done = k(r.follow_ups_completed), late = k(r.follow_ups_overdue), moved = k(r.follow_ups_missed); return { employee: id ? names[id] : 'Unassigned', due: k(r.follow_ups_due), completed: done, pending: k(r.follow_ups_pending), overdue: late, moved, pct: pctOf(done, done + late + moved) ?? '' }; });
    },
  },
  'won-leads': { title: 'Won leads', permission: P, columns: [...LISTED, c('value', 'Confirmed value (LKR)', 'money')], run: async (f, u) => listed(await records('won', base(f, u)), (r) => ({ value: (r.value ?? 0).toFixed(2) })) },
  'lost-leads': {
    title: 'Lost leads', permission: P, columns: [...LISTED, c('detail', 'Reason'), c('explanation', 'Explanation'), c('fromStage', 'Previous stage')],
    run: async (f, u) => { const rows = await records('lost', base(f, u)), ev = new Map((await prisma.leadLostEvent.findMany({ where: { id: { in: rows.map((r) => Number(r.id.slice(1))) } }, select: { id: true, explanation: true, fromStage: true } })).map((e) => [`x${e.id}`, e])); return listed(rows, (r) => ({ explanation: ev.get(r.id)?.explanation ?? '', fromStage: ev.get(r.id)?.fromStage ?? '' })); },
  },
  'campaign-performance': dimension('Campaign performance', 'campaigns', 'Campaign'), 'industry-performance': dimension('Industry performance', 'industries', 'Industry'),
  'sales-department': {
    title: 'Sales department performance', permission: P, columns: [c('metric', 'Measure'), c('basis', 'Basis'), c('value', 'Value')],
    run: async (f, u) => {
      const d = await managementDashboard(u, f), money = Object.entries({ potential: 'Potential deal value (open leads)', quoted: 'Quoted', confirmed: 'Confirmed orders', invoiced: 'Invoiced', paymentPending: 'Payments waiting for verification', verified: 'Verified payments', refunded: 'Refunded', outstanding: 'Outstanding balance', recognised: 'Recognised revenue (ledger)' });
      return [
        ...Object.entries(d.counts).map(([k, v]) => ({ metric: d.definitions[k]!.label, basis: d.definitions[k]!.kind === 'now' ? 'Now' : 'In the period', value: v })), { metric: 'Conversion (won ÷ new contacts of the period)', basis: 'In the period', value: d.conversion.rate == null ? '' : `${d.conversion.rate}%` },
        ...money.map(([k, label]) => ({ metric: label, basis: 'LKR, sales customers', value: (d.finance as Record<string, string>)[k] })),
      ];
    },
  },
  'research-recap': {
    title: 'Monthly research recap', permission: P, columns: [c('month', 'Month'), c('employee', 'Employee'), n('valid', 'Valid leads'), c('areas', 'Areas covered'), c('industries', 'Industries'), c('observations', 'Observations'), c('challenges', 'Challenges'), c('outstanding', 'Outstanding locations'), c('opportunities', 'Opportunities'), c('recommendations', 'Recommendations')],
    run: async (f, u) => {
      const v = visibleUserIds(u), rows = await prisma.researchRecap.findMany({ where: { month: { gte: f.from.slice(0, 7), lte: f.to.slice(0, 7) }, ...(v ? { userId: { in: v } } : {}) }, orderBy: { month: 'desc' } }), names = await userNames(rows.map((r) => r.userId)), out = [];
      for (const r of rows) { const valid = await records('research_valid', { from: `${r.month}-01`, to: addDays(`${addDays(`${r.month}-28`, 4).slice(0, 7)}-01`, -1), users: [r.userId] }); out.push({ ...r, employee: names[r.userId], valid: valid.length, industries: [...new Set(valid.map((x) => x.industry).filter(Boolean))].join(', ') }); }
      return out;
    },
  },
  'sales-finance': { title: 'Sales finance reconciliation', permission: 'finance.reports', columns: [c('scope', 'Scope'), ...['quoted:Quoted', 'confirmed:Confirmed orders', 'invoiced:Invoiced', 'paymentPending:Payments to verify', 'verified:Verified payments', 'refunded:Refunded', 'outstanding:Outstanding', 'recognised:Recognised revenue'].map((x) => { const [k, l] = x.split(':'); return c(k!, l!, 'money'); })], run: async (f) => { const all = { ...f, users: null }; return [{ scope: 'Customers from sales leads', ...(await salesFinance(all)) }, { scope: 'All customers', ...(await salesFinance(all, true)) }]; } },
};
