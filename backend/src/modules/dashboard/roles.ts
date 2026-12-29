/**
 * Role dashboards: one focused endpoint per job family (accounts, sales,
 * marketing, projects, HR). Each is gated by the permission that job needs and
 * uses the same record scopes as the rest of the API, so a sales executive only
 * sees their own leads while a sales manager sees the team's.
 */
import { Router } from 'express';
import { outstanding, weightedPipeline, addDays, localDate } from '@dulan/domain';
import { prisma, route, dec, toDec, dateOnly, ymd } from '../../lib/core.js';
import { currentUser, can, assertCan } from '../../middleware/auth.js';
import { resourceDef, scopeWhere } from '../resources/router.js';
import { isOverdue } from '../leads/service.js';

export const roleDashboardRouter = Router();
const TZ = 'Asia/Colombo';
const at = (d: string) => new Date(`${d}T00:00:00+05:30`);
const round1 = (n: number) => Math.round(n * 10) / 10;
function period() {
  const todayStr = localDate(new Date(), TZ);
  const monthStart = `${todayStr.slice(0, 7)}-01`;
  return { todayStr, today: dateOnly(todayStr), monthStart, monthStartAt: at(monthStart), tomorrowAt: at(addDays(todayStr, 1)) };
}
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400_000);
const lastMonths = (todayStr: string, n: number) => {
  const out: string[] = [];
  const [y, m] = todayStr.split('-').map(Number) as [number, number];
  for (let i = n - 1; i >= 0; i--) { const d = new Date(Date.UTC(y, m - 1 - i, 1)); out.push(d.toISOString().slice(0, 7)); }
  return out;
};

/* ----------------------------------------------------------------- accounts */
roleDashboardRouter.get('/dashboard/role/finance', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'finance.view');
  const p = period();
  const months = lastMonths(p.todayStr, 6);
  const sixStart = dateOnly(`${months[0]}-01`);
  const [open, receiptsMonth, issuedMonth, pendingExpenses, unpaidExpenses, cheques, submissions, recentReceipts, receipts6, expenses6] = await Promise.all([
    prisma.invoice.findMany({ where: { status: { in: ['ISSUED', 'PARTIAL'] } }, select: { id: true, number: true, dueDate: true, total: true, client: { select: { id: true, name: true } }, receipts: { select: { amount: true, voidJournalId: true } } } }),
    prisma.receipt.aggregate({ where: { voidJournalId: null, receivedDate: { gte: dateOnly(p.monthStart), lte: p.today } }, _sum: { amount: true }, _count: true }),
    prisma.invoice.aggregate({ where: { status: { in: ['ISSUED', 'PARTIAL', 'PAID'] }, issueDate: { gte: dateOnly(p.monthStart), lte: p.today } }, _sum: { total: true }, _count: true }),
    prisma.expense.aggregate({ where: { status: 'PENDING' }, _sum: { amount: true }, _count: true }),
    prisma.expense.aggregate({ where: { status: 'APPROVED', paymentStatus: 'unpaid' }, _sum: { amount: true }, _count: true }),
    can(u, 'finance.cheques.manage') ? prisma.cheque.findMany({ where: { status: 'Issued', chequeDate: { lte: dateOnly(addDays(p.todayStr, 14)) } }, orderBy: { chequeDate: 'asc' }, take: 8, select: { id: true, number: true, payee: true, chequeDate: true, amount: true } }) : [],
    prisma.paymentSubmission.count({ where: { status: 'Pending' } }),
    prisma.receipt.findMany({ where: { voidJournalId: null }, orderBy: { receivedDate: 'desc' }, take: 6, select: { id: true, amount: true, receivedDate: true, method: true, invoice: { select: { id: true, number: true, client: { select: { name: true } } } } } }),
    prisma.receipt.findMany({ where: { voidJournalId: null, receivedDate: { gte: sixStart } }, select: { amount: true, receivedDate: true } }),
    prisma.expense.findMany({ where: { status: 'APPROVED', expenseDate: { gte: sixStart } }, select: { amount: true, expenseDate: true } }),
  ]);
  const ageing = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90: 0 };
  const overdue: { id: number; number: string; client: string; clientId: number; dueDate: string; daysLate: number; balance: number }[] = [];
  let receivable = 0;
  for (const i of open) {
    const bal = outstanding(dec(i.total), i.receipts.map((r) => ({ amount: dec(r.amount), voided: !!r.voidJournalId })));
    if (bal <= 0) continue;
    receivable += bal;
    const due = ymd(i.dueDate)!;
    const late = daysBetween(due, p.todayStr);
    if (late <= 0) ageing.current += bal; else if (late <= 30) ageing.d1_30 += bal; else if (late <= 60) ageing.d31_60 += bal; else if (late <= 90) ageing.d61_90 += bal; else ageing.d90 += bal;
    if (late > 0) overdue.push({ id: i.id, number: i.number, client: i.client.name, clientId: i.client.id, dueDate: due, daysLate: late, balance: bal });
  }
  overdue.sort((a, b) => b.balance - a.balance);
  const flow = new Map(months.map((m) => [m, { collected: 0, spent: 0 }]));
  for (const r of receipts6) { const f = flow.get(ymd(r.receivedDate)!.slice(0, 7)); if (f) f.collected += dec(r.amount); }
  for (const e of expenses6) { const f = flow.get(ymd(e.expenseDate)!.slice(0, 7)); if (f) f.spent += dec(e.amount); }
  res.json({
    data: {
      collectedThisMonth: toDec(dec(receiptsMonth._sum.amount)), receiptsThisMonth: receiptsMonth._count,
      invoicedThisMonth: toDec(dec(issuedMonth._sum.total)), invoicesThisMonth: issuedMonth._count,
      receivable: toDec(receivable), overdueAmount: toDec(overdue.reduce((a, o) => a + o.balance, 0)), overdueCount: overdue.length,
      pendingExpenses: { count: pendingExpenses._count, amount: toDec(dec(pendingExpenses._sum.amount)) },
      unpaidExpenses: { count: unpaidExpenses._count, amount: toDec(dec(unpaidExpenses._sum.amount)) },
      paymentSubmissions: submissions,
      ageing: [['Not yet due', ageing.current], ['1–30 days', ageing.d1_30], ['31–60 days', ageing.d31_60], ['61–90 days', ageing.d61_90], ['90+ days', ageing.d90]].map(([label, amount]) => ({ label, amount: round1(amount as number) })),
      overdueInvoices: overdue.slice(0, 8).map((o) => ({ ...o, balance: toDec(o.balance) })),
      cheques, recentReceipts,
      cashFlow: [...flow].map(([month, v]) => ({ month, collected: round1(v.collected), spent: round1(v.spent) })),
    },
  });
}));

/* -------------------------------------------------------------------- sales */
roleDashboardRouter.get('/dashboard/role/sales', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'sales.pipeline.view');
  const p = period();
  const leadScope = scopeWhere(resourceDef('leads'), u);
  const team = can(u, 'sales.calls.review');
  const [stages, leads, calls, wonDeals, targets, quotations, newLeads] = await Promise.all([
    prisma.pipelineStage.findMany({ orderBy: { position: 'asc' } }),
    prisma.lead.findMany({ where: { AND: [leadScope, { archived: false }] }, select: { id: true, name: true, referenceNo: true, stageId: true, budget: true, winProbability: true, nextFollowUpAt: true, contactPerson: true, phone: true, owner: { select: { name: true } } } }),
    prisma.salesCall.count({ where: { callAt: { gte: p.monthStartAt }, ...(team ? {} : { userId: u.id }) } }),
    prisma.salesDeal.findMany({ where: { status: 'Won', closedAt: { gte: p.monthStartAt }, ...(team ? {} : { ownerUserId: u.id }) }, select: { value: true } }),
    prisma.salesTarget.findMany({ where: { userId: u.id, periodStart: { lte: p.today }, periodEnd: { gte: p.today } } }),
    can(u, 'quotations.manage') ? prisma.quotation.findMany({ where: { AND: [scopeWhere(resourceDef('quotations'), u), { status: { in: ['Draft', 'Sent'] } }] }, orderBy: { validUntil: 'asc' }, take: 6, select: { id: true, number: true, title: true, total: true, status: true, validUntil: true } }) : [],
    prisma.lead.count({ where: { AND: [leadScope, { createdAt: { gte: p.monthStartAt } }] } }),
  ]);
  const stageById = new Map(stages.map((s) => [s.id, s]));
  const open = leads.filter((l) => { const s = stageById.get(l.stageId); return s && !s.isWon && !s.isLost; });
  const fu = (l: (typeof leads)[number]) => (l.nextFollowUpAt ? localDate(l.nextFollowUpAt, TZ) : null);
  const followUps = open.filter((l) => { const d = fu(l); return d && d <= p.todayStr; }).sort((a, b) => String(fu(a)).localeCompare(String(fu(b))));
  const wonValue = wonDeals.reduce((a, d) => a + dec(d.value), 0);
  const revenueTarget = targets.find((t) => t.metric === 'revenue');
  res.json({
    data: {
      openLeads: open.length, newLeadsThisMonth: newLeads,
      pipelineValue: toDec(open.reduce((a, l) => a + dec(l.budget), 0)),
      weightedValue: toDec(weightedPipeline(open.map((l) => ({ value: dec(l.budget), probability: l.winProbability ?? stageById.get(l.stageId)?.probability ?? 0 })))),
      callsThisMonth: calls, wonThisMonth: { count: wonDeals.length, value: toDec(wonValue) },
      target: revenueTarget ? { target: toDec(dec(revenueTarget.target)), achieved: toDec(wonValue), pct: dec(revenueTarget.target) ? Math.round((wonValue / dec(revenueTarget.target)) * 100) : null } : null,
      overdueFollowUps: followUps.filter((l) => isOverdue(l)).length, todayFollowUps: followUps.filter((l) => !isOverdue(l)).length,
      followUps: followUps.slice(0, 10).map((l) => ({ ...l, followUpDate: fu(l), overdue: isOverdue(l), stage: stageById.get(l.stageId)?.name })),
      funnel: stages.filter((s) => !s.isLost).map((s) => { const ls = leads.filter((l) => l.stageId === s.id); return { stage: s.name, count: ls.length, value: round1(ls.reduce((a, l) => a + dec(l.budget), 0)) }; }),
      quotations, scope: team ? 'team' : 'own',
    },
  });
}));

/* ---------------------------------------------------------------- marketing */
roleDashboardRouter.get('/dashboard/role/marketing', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'social.view');
  const p = period();
  const cw = scopeWhere(resourceDef('content-items'), u);
  const weekEnd = at(addDays(p.todayStr, 7));
  const live = { archived: false, statusKey: { notIn: ['published', 'monitoring', 'completed'] } };
  const sel = { id: true, title: true, statusKey: true, internalDeadline: true, publishAt: true, priority: true, client: { select: { name: true } } } as const;
  const [byStatus, mine, dueThisWeek, overdue, review, scheduled, failed, publishedMonth, campaigns] = await Promise.all([
    prisma.contentItem.groupBy({ by: ['statusKey'], where: { AND: [cw, { archived: false }] }, _count: true }),
    prisma.contentItem.findMany({ where: { AND: [cw, live, { assignees: { some: { userId: u.id } } }] }, orderBy: { internalDeadline: 'asc' }, take: 10, select: sel }),
    prisma.contentItem.count({ where: { AND: [cw, live, { internalDeadline: { gte: at(p.todayStr), lt: weekEnd } }] } }),
    prisma.contentItem.findMany({ where: { AND: [cw, live, { internalDeadline: { lt: at(p.todayStr) } }] }, orderBy: { internalDeadline: 'asc' }, take: 8, select: sel }),
    prisma.contentItem.count({ where: { AND: [cw, { archived: false, statusKey: { in: ['internal_review', 'client_review'] } }] } }),
    prisma.contentItem.findMany({ where: { AND: [cw, { archived: false, statusKey: 'scheduled', publishAt: { gte: new Date(), lt: weekEnd } }] }, orderBy: { publishAt: 'asc' }, take: 8, select: sel }),
    prisma.publishJob.count({ where: { status: 'FAILED' } }),
    prisma.contentItem.count({ where: { AND: [cw, { publishedAt: { gte: p.monthStartAt } }] } }),
    prisma.campaign.count({ where: { status: 'Active' } }),
  ]);
  res.json({ data: { byStatus: byStatus.map((s) => ({ status: s.statusKey, count: s._count })).sort((a, b) => b.count - a.count), mine, dueThisWeek, overdue, overdueCount: overdue.length, awaitingReview: review, scheduled, failedPublishing: failed, publishedThisMonth: publishedMonth, activeCampaigns: campaigns } });
}));

/* ----------------------------------------------------------------- projects */
roleDashboardRouter.get('/dashboard/role/projects', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'projects.view');
  const p = period();
  const ps = scopeWhere(resourceDef('projects'), u);
  const ts = scopeWhere(resourceDef('tasks'), u);
  const active = { archived: false, status: { in: ['Planning', 'In progress', 'On hold'] } };
  const weekStart = at(addDays(p.todayStr, -6));
  const [projects, overdueTasks, overdueTaskCount, dueThisWeek, completedThisMonth, risks, timesheets, hours] = await Promise.all([
    prisma.project.findMany({ where: { AND: [ps, active] }, orderBy: { dueDate: 'asc' }, take: 50, select: { id: true, name: true, referenceNo: true, status: true, progress: true, dueDate: true, client: { select: { name: true } }, manager: { select: { name: true } } } }),
    prisma.task.findMany({ where: { AND: [ts, { archived: false, status: { not: 'Done' }, dueDate: { lt: p.today } }] }, orderBy: { dueDate: 'asc' }, take: 8, select: { id: true, title: true, dueDate: true, priority: true, project: { select: { name: true } }, assignees: { select: { user: { select: { name: true } } } } } }),
    prisma.task.count({ where: { AND: [ts, { archived: false, status: { not: 'Done' }, dueDate: { lt: p.today } }] } }),
    prisma.task.count({ where: { AND: [ts, { archived: false, status: { not: 'Done' }, dueDate: { gte: p.today, lte: dateOnly(addDays(p.todayStr, 7)) } }] } }),
    prisma.task.count({ where: { AND: [ts, { completedAt: { gte: p.monthStartAt } }] } }),
    prisma.projectRisk.count({ where: { status: 'Open', project: ps } }),
    can(u, 'time.approve') ? prisma.timesheet.count({ where: { status: 'SUBMITTED' } }) : null,
    can(u, 'time.view_team') ? prisma.timeEntry.aggregate({ where: { status: 'STOPPED', startedAt: { gte: weekStart }, task: { project: ps } }, _sum: { durationMinutes: true } }) : null,
  ]);
  const withHealth = projects.map((pr) => {
    const due = ymd(pr.dueDate);
    const left = due ? daysBetween(p.todayStr, due) : null;
    const prog = Number(pr.progress);
    const health = left !== null && left < 0 ? 'late' : left !== null && left <= 14 && prog < 70 ? 'at_risk' : pr.status === 'On hold' ? 'on_hold' : 'on_track';
    return { ...pr, daysLeft: left, health };
  });
  const order = { late: 0, at_risk: 1, on_hold: 2, on_track: 3 } as Record<string, number>;
  withHealth.sort((a, b) => order[a.health]! - order[b.health]!);
  res.json({
    data: {
      activeProjects: projects.length, lateProjects: withHealth.filter((x) => x.health === 'late').length, atRiskProjects: withHealth.filter((x) => x.health === 'at_risk').length,
      overdueTasks: overdueTaskCount, tasksDueThisWeek: dueThisWeek, completedThisMonth, openRisks: risks, timesheetsToApprove: timesheets,
      teamHoursThisWeek: hours ? round1((hours._sum.durationMinutes ?? 0) / 60) : null,
      health: ['on_track', 'at_risk', 'late', 'on_hold'].map((h) => ({ health: h, count: withHealth.filter((x) => x.health === h).length })),
      projects: withHealth.slice(0, 10), overdueTaskList: overdueTasks,
    },
  });
}));

/* ----------------------------------------------------------------------- HR */
roleDashboardRouter.get('/dashboard/role/hr', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'employees.view');
  const p = period();
  const es = scopeWhere(resourceDef('employees'), u);
  const activeEmp = { archived: false, endDate: null };
  const [employees, pendingLeave, onLeave, clockedIn, probation, joiners, holidays, timesheets] = await Promise.all([
    prisma.employee.findMany({ where: { AND: [es, activeEmp] }, select: { id: true, employmentType: true, department: { select: { name: true } } } }),
    can(u, 'leave.approve') ? prisma.leaveRequest.findMany({ where: { status: 'PENDING' }, orderBy: { startDate: 'asc' }, take: 8, select: { id: true, startDate: true, endDate: true, days: true, approvalId: true, employee: { select: { name: true } }, leaveType: { select: { name: true } } } }) : [],
    prisma.leaveRequest.findMany({ where: { status: 'APPROVED', startDate: { lte: p.today }, endDate: { gte: p.today } }, select: { id: true, endDate: true, employee: { select: { name: true } }, leaveType: { select: { name: true } } } }),
    prisma.attendanceRecord.count({ where: { workDate: p.today } }),
    prisma.employee.findMany({ where: { AND: [es, activeEmp, { probationEnd: { gte: p.today, lte: dateOnly(addDays(p.todayStr, 30)) } }] }, orderBy: { probationEnd: 'asc' }, take: 6, select: { id: true, name: true, designation: true, probationEnd: true } }),
    prisma.employee.findMany({ where: { AND: [es, { archived: false, startDate: { gte: dateOnly(p.monthStart), lte: dateOnly(addDays(p.todayStr, 30)) } }] }, orderBy: { startDate: 'asc' }, take: 6, select: { id: true, name: true, designation: true, startDate: true, department: { select: { name: true } } } }),
    prisma.holiday.findMany({ where: { date: { gte: p.today } }, orderBy: { date: 'asc' }, take: 5 }),
    can(u, 'time.approve') ? prisma.timesheet.count({ where: { status: 'SUBMITTED' } }) : null,
  ]);
  const byDept = new Map<string, number>();
  for (const e of employees) byDept.set(e.department?.name ?? 'Unassigned', (byDept.get(e.department?.name ?? 'Unassigned') ?? 0) + 1);
  const byType = new Map<string, number>();
  for (const e of employees) byType.set(String(e.employmentType), (byType.get(String(e.employmentType)) ?? 0) + 1);
  res.json({
    data: {
      headcount: employees.length, clockedInToday: clockedIn, onLeaveToday: onLeave, pendingLeave, pendingLeaveCount: pendingLeave.length, timesheetsToApprove: timesheets,
      byDepartment: [...byDept].map(([department, count]) => ({ department, count })).sort((a, b) => b.count - a.count),
      byType: [...byType].map(([type, count]) => ({ type, count })),
      probation, joiners, holidays,
    },
  });
}));
