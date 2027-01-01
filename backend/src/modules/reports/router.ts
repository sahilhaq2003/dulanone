/**
 * Reporting centre. Each report declares its permission, columns and query;
 * every report can be exported as CSV, Excel or PDF with the same filters.
 */
import { Router } from 'express';
import { z } from 'zod';
import { addDays, outstanding, conversionRate, aggregateKpis } from '@dulan/domain';
import { prisma, route, notFound, dec, toDec, dateOnly, ymd } from '../../lib/core.js';
import { sendExport, Column } from '../../lib/exports.js';
import { audit } from '../../lib/services.js';
import { AuthUser, currentUser, can, assertCan, staffOnly } from '../../middleware/auth.js';
import { SALES_REPORTS } from '../sales/reports.js';
import { buildClientReport } from '../social/router.js';

export const reportsRouter = Router();
reportsRouter.use('/reports', staffOnly);

interface Filters { from: string; to: string; clientId?: number; projectId?: number; departmentId?: number; compareFrom?: string; compareTo?: string }
interface ReportDef { title: string; permission: string; columns: Column[]; run: (f: Filters, u: AuthUser) => Promise<Record<string, unknown>[]> }
const range = (f: Filters) => ({ gte: new Date(`${f.from}T00:00:00+05:30`), lt: new Date(`${addDays(f.to, 1)}T00:00:00+05:30`) });
const dateRange = (f: Filters) => ({ gte: dateOnly(f.from), lte: dateOnly(f.to) });

async function plByDimension(f: Filters, dim: 'clientId' | 'projectId') {
  const lines = await prisma.journalLine.findMany({ where: { journal: { entryDate: dateRange(f) }, account: { type: { in: ['INCOME', 'EXPENSE'] } }, [dim]: { not: null } }, select: { [dim]: true, debit: true, credit: true, account: { select: { type: true } } } as never });
  const m = new Map<number, { revenue: number; expenses: number }>();
  for (const l of lines as unknown as { clientId?: number; projectId?: number; debit: unknown; credit: unknown; account: { type: string } }[]) {
    const k = (l[dim] as number)!;
    const r = m.get(k) ?? { revenue: 0, expenses: 0 };
    if (l.account.type === 'INCOME') r.revenue += dec(l.credit as never) - dec(l.debit as never); else r.expenses += dec(l.debit as never) - dec(l.credit as never);
    m.set(k, r);
  }
  return m;
}

const REPORTS: Record<string, ReportDef> = {
  revenue: {
    title: 'Revenue by month', permission: 'finance.reports', columns: [{ key: 'month', label: 'Month' }, { key: 'revenue', label: 'Revenue (LKR)', type: 'money' }, { key: 'invoices', label: 'Invoices', type: 'number' }],
    run: async (f) => {
      const inv = await prisma.invoice.findMany({ where: { issueDate: dateRange(f), status: { notIn: ['VOID', 'DRAFT', 'PRO_FORMA'] }, clientId: f.clientId }, select: { issueDate: true, total: true } });
      const m = new Map<string, { revenue: number; invoices: number }>();
      for (const i of inv) { const k = ymd(i.issueDate)!.slice(0, 7); const r = m.get(k) ?? { revenue: 0, invoices: 0 }; r.revenue += dec(i.total); r.invoices++; m.set(k, r); }
      return [...m].sort().map(([month, v]) => ({ month, revenue: toDec(v.revenue), invoices: v.invoices }));
    },
  },
  expenses: {
    title: 'Expenses by account', permission: 'finance.reports', columns: [{ key: 'code', label: 'Account' }, { key: 'name', label: 'Name' }, { key: 'amount', label: 'Amount (LKR)', type: 'money' }],
    run: async (f) => {
      const lines = await prisma.journalLine.findMany({ where: { journal: { entryDate: dateRange(f) }, account: { type: 'EXPENSE' } }, select: { debit: true, credit: true, account: { select: { code: true, name: true } } } });
      const m = new Map<string, { name: string; amount: number }>();
      for (const l of lines) { const r = m.get(l.account.code) ?? { name: l.account.name, amount: 0 }; r.amount += dec(l.debit) - dec(l.credit); m.set(l.account.code, r); }
      return [...m].sort().map(([code, v]) => ({ code, name: v.name, amount: toDec(v.amount) }));
    },
  },
  'client-profitability': {
    title: 'Client profitability (ledger)', permission: 'finance.reports', columns: [{ key: 'client', label: 'Client' }, { key: 'revenue', label: 'Revenue', type: 'money' }, { key: 'directCosts', label: 'Direct costs', type: 'money' }, { key: 'labourEstimate', label: 'Labour (estimate)', type: 'money' }, { key: 'margin', label: 'Margin', type: 'money' }, { key: 'hours', label: 'Hours', type: 'number' }],
    run: async (f) => {
      const pl = await plByDimension(f, 'clientId');
      const time = await prisma.timeEntry.groupBy({ by: ['clientId'], where: { status: 'STOPPED', startedAt: range(f), clientId: { not: null } }, _sum: { durationMinutes: true, costAmount: true } });
      const ids = [...new Set([...pl.keys(), ...time.map((t) => t.clientId!)])];
      const clients = await prisma.client.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
      return ids.map((id) => {
        const p = pl.get(id) ?? { revenue: 0, expenses: 0 };
        const t = time.find((x) => x.clientId === id);
        const labour = dec(t?._sum.costAmount ?? 0);
        return { client: clients.find((c) => c.id === id)?.name ?? `#${id}`, revenue: toDec(p.revenue), directCosts: toDec(p.expenses), labourEstimate: toDec(labour), margin: toDec(p.revenue - p.expenses - labour), hours: Math.round(((t?._sum.durationMinutes ?? 0) / 60) * 10) / 10 };
      }).sort((a, b) => dec(b.margin) - dec(a.margin));
    },
  },
  'project-progress': {
    title: 'Project progress', permission: 'projects.view', columns: [{ key: 'referenceNo', label: 'Project ID' }, { key: 'name', label: 'Project' }, { key: 'client', label: 'Client' }, { key: 'status', label: 'Status' }, { key: 'progress', label: 'Progress %', type: 'number' }, { key: 'dueDate', label: 'Deadline', type: 'date' }, { key: 'openTasks', label: 'Open tasks', type: 'number' }, { key: 'overdueTasks', label: 'Overdue', type: 'number' }],
    run: async (f) => {
      const today = dateOnly(new Date().toISOString().slice(0, 10));
      const ps = await prisma.project.findMany({ where: { archived: false, clientId: f.clientId, departmentId: f.departmentId }, include: { client: { select: { name: true } }, _count: { select: { tasks: { where: { status: { not: 'Done' }, archived: false } } } } } });
      const overdue = await prisma.task.groupBy({ by: ['projectId'], where: { status: { not: 'Done' }, archived: false, dueDate: { lt: today } }, _count: true });
      return ps.map((p) => ({ referenceNo: p.referenceNo, name: p.name, client: p.client?.name ?? '', status: p.status, progress: Number(p.progress), dueDate: ymd(p.dueDate), openTasks: p._count.tasks, overdueTasks: overdue.find((o) => o.projectId === p.id)?._count ?? 0 }));
    },
  },
  'project-cost': {
    title: 'Project cost & budget', permission: 'projects.finance.view', columns: [{ key: 'name', label: 'Project' }, { key: 'contractValue', label: 'Contract value', type: 'money' }, { key: 'budget', label: 'Budget', type: 'money' }, { key: 'ledgerCosts', label: 'Ledger costs', type: 'money' }, { key: 'labourEstimate', label: 'Labour (estimate)', type: 'money' }, { key: 'variance', label: 'Budget variance', type: 'money' }, { key: 'hours', label: 'Hours', type: 'number' }, { key: 'estimatedHours', label: 'Est. hours', type: 'number' }],
    run: async (f) => {
      const pl = await plByDimension({ ...f, from: '2000-01-01' }, 'projectId');
      const ps = await prisma.project.findMany({ where: { archived: false, clientId: f.clientId }, select: { id: true, name: true, contractValue: true, budget: true, estimatedHours: true } });
      const time = await prisma.timeEntry.groupBy({ by: ['projectId'], where: { status: 'STOPPED', projectId: { in: ps.map((p) => p.id) } }, _sum: { durationMinutes: true, costAmount: true } });
      return ps.map((p) => { const c = pl.get(p.id)?.expenses ?? 0; const t = time.find((x) => x.projectId === p.id); const lab = dec(t?._sum.costAmount ?? 0); return { name: p.name, contractValue: String(p.contractValue), budget: String(p.budget), ledgerCosts: toDec(c), labourEstimate: toDec(lab), variance: toDec(dec(p.budget) - c - lab), hours: Math.round(((t?._sum.durationMinutes ?? 0) / 60) * 10) / 10, estimatedHours: Number(p.estimatedHours) }; });
    },
  },
  'time-utilisation': {
    title: 'Time utilisation by employee', permission: 'time.reports', columns: [{ key: 'name', label: 'Employee' }, { key: 'hours', label: 'Hours', type: 'number' }, { key: 'billableHours', label: 'Billable', type: 'number' }, { key: 'billablePct', label: 'Billable %', type: 'number' }, { key: 'overtimeHours', label: 'Overtime', type: 'number' }, { key: 'tasksCompleted', label: 'Tasks completed', type: 'number' }],
    run: async (f) => {
      const rows = await prisma.timeEntry.groupBy({ by: ['userId', 'billable', 'overtime'], where: { status: 'STOPPED', startedAt: range(f), departmentId: f.departmentId }, _sum: { durationMinutes: true } });
      const users = await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, name: true } });
      return Promise.all(users.map(async (us) => {
        const mine = rows.filter((r) => r.userId === us.id);
        const t = mine.reduce((a, r) => a + (r._sum.durationMinutes ?? 0), 0);
        const b = mine.filter((r) => r.billable).reduce((a, r) => a + (r._sum.durationMinutes ?? 0), 0);
        const o = mine.filter((r) => r.overtime).reduce((a, r) => a + (r._sum.durationMinutes ?? 0), 0);
        const done = await prisma.task.count({ where: { assignees: { some: { userId: us.id } }, completedAt: range(f) } });
        return { name: us.name, hours: Math.round((t / 60) * 10) / 10, billableHours: Math.round((b / 60) * 10) / 10, billablePct: t ? Math.round((b / t) * 1000) / 10 : null, overtimeHours: Math.round((o / 60) * 10) / 10, tasksCompleted: done };
      }));
    },
  },
  'sales-conversion': {
    title: 'Sales conversion by source', permission: 'sales.pipeline.view', columns: [{ key: 'source', label: 'Source' }, { key: 'leads', label: 'Leads', type: 'number' }, { key: 'won', label: 'Won', type: 'number' }, { key: 'lost', label: 'Lost', type: 'number' }, { key: 'conversionPct', label: 'Conversion %', type: 'number' }],
    run: async (f) => {
      const leads = await prisma.lead.findMany({ where: { createdAt: range(f) }, select: { source: true, stage: { select: { isWon: true, isLost: true } }, lostReason: true } });
      const m = new Map<string, { leads: number; won: number; lost: number }>();
      for (const l of leads) { const k = l.source ?? 'Unknown'; const r = m.get(k) ?? { leads: 0, won: 0, lost: 0 }; r.leads++; if (l.stage.isWon) r.won++; if (l.stage.isLost) r.lost++; m.set(k, r); }
      return [...m].map(([source, v]) => ({ source, ...v, conversionPct: conversionRate(v.won, v.won + v.lost) }));
    },
  },
  'lost-reasons': {
    title: 'Lost deal reasons', permission: 'sales.pipeline.view', columns: [{ key: 'reason', label: 'Reason' }, { key: 'count', label: 'Deals', type: 'number' }],
    run: async (f) => {
      const leads = await prisma.lead.findMany({ where: { stage: { isLost: true }, updatedAt: range(f) }, select: { lostReason: true } });
      const m = new Map<string, number>();
      for (const l of leads) m.set((l.lostReason ?? 'Not recorded').slice(0, 120), (m.get((l.lostReason ?? 'Not recorded').slice(0, 120)) ?? 0) + 1);
      return [...m].sort((a, b) => b[1] - a[1]).map(([reason, count]) => ({ reason, count }));
    },
  },
  'social-performance': {
    title: 'Social media & advertising performance', permission: 'social.view', columns: [{ key: 'client', label: 'Client' }, { key: 'published', label: 'Published', type: 'number' }, { key: 'spend', label: 'Ad spend', type: 'money' }, { key: 'reach', label: 'Reach', type: 'number' }, { key: 'impressions', label: 'Impressions', type: 'number' }, { key: 'clicks', label: 'Clicks', type: 'number' }, { key: 'ctr', label: 'CTR %', type: 'number' }, { key: 'leads', label: 'Leads', type: 'number' }, { key: 'sources', label: 'Data sources' }],
    run: async (f) => {
      const clients = await prisma.client.findMany({ where: { id: f.clientId, OR: [{ contentItems: { some: {} } }, { adCampaigns: { some: {} } }] }, select: { id: true, name: true } });
      return Promise.all(clients.map(async (c) => {
        const [published, metrics] = await Promise.all([
          prisma.contentItem.count({ where: { clientId: c.id, publishedAt: range(f) } }),
          prisma.adMetric.findMany({ where: { date: dateRange(f), OR: [{ adCampaign: { clientId: c.id } }, { contentItem: { clientId: c.id } }] } }),
        ]);
        const k = aggregateKpis(metrics.map((m) => ({ ...m, spend: dec(m.spend), revenue: m.revenue == null ? null : dec(m.revenue) })));
        return { client: c.name, published, spend: toDec(k.spend), reach: k.reach, impressions: k.impressions, clicks: k.clicks, ctr: k.ctr, leads: k.leads + k.whatsapp, sources: `manual ${k.sources.MANUAL} · API ${k.sources.API} · est. ${k.sources.ESTIMATED}` };
      }));
    },
  },
  'department-performance': {
    title: 'Department performance', permission: 'reports.view', columns: [{ key: 'department', label: 'Department' }, { key: 'activeProjects', label: 'Active projects', type: 'number' }, { key: 'tasksCompleted', label: 'Tasks completed', type: 'number' }, { key: 'onTimePct', label: 'On-time %', type: 'number' }, { key: 'hours', label: 'Hours', type: 'number' }],
    run: async (f) => {
      const depts = await prisma.department.findMany({ where: { active: true } });
      return Promise.all(depts.map(async (d) => {
        const done = await prisma.task.findMany({ where: { project: { departmentId: d.id }, completedAt: range(f) }, select: { dueDate: true, completedAt: true } });
        const onTime = done.filter((t) => !t.dueDate || ymd(t.completedAt)! <= ymd(t.dueDate)!).length;
        const hours = await prisma.timeEntry.aggregate({ where: { departmentId: d.id, status: 'STOPPED', startedAt: range(f) }, _sum: { durationMinutes: true } });
        return { department: d.name, activeProjects: await prisma.project.count({ where: { departmentId: d.id, archived: false, status: { in: ['Planning', 'In progress'] } } }), tasksCompleted: done.length, onTimePct: done.length ? Math.round((onTime / done.length) * 1000) / 10 : null, hours: Math.round(((hours._sum.durationMinutes ?? 0) / 60) * 10) / 10 };
      }));
    },
  },
  'package-performance': {
    title: 'Service package performance', permission: 'reports.view', columns: [{ key: 'package', label: 'Package' }, { key: 'activeClients', label: 'Active clients', type: 'number' }, { key: 'subscriptions', label: 'Subscriptions', type: 'number' }, { key: 'recurringValue', label: 'Active recurring value', type: 'money' }, { key: 'projects', label: 'Projects', type: 'number' }],
    run: async () => {
      const pk = await prisma.servicePackage.findMany({ include: { subscriptions: true, _count: { select: { projects: true } } } });
      return pk.filter((p) => p.subscriptions.length || p._count.projects).map((p) => ({ package: p.name, activeClients: new Set(p.subscriptions.filter((s) => s.status === 'Active').map((s) => s.clientId)).size, subscriptions: p.subscriptions.length, recurringValue: toDec(p.subscriptions.filter((s) => s.status === 'Active' && s.billingCycle !== 'one-time').reduce((a, s) => a + dec(s.price), 0)), projects: p._count.projects }));
    },
  },
  'receivables': {
    title: 'Outstanding receivables', permission: 'finance.view', columns: [{ key: 'number', label: 'Invoice' }, { key: 'client', label: 'Client' }, { key: 'issueDate', label: 'Issued', type: 'date' }, { key: 'dueDate', label: 'Due', type: 'date' }, { key: 'total', label: 'Total', type: 'money' }, { key: 'balance', label: 'Balance', type: 'money' }],
    run: async (f) => {
      const inv = await prisma.invoice.findMany({ where: { status: { in: ['ISSUED', 'PARTIAL'] }, clientId: f.clientId }, include: { receipts: true, client: { select: { name: true } } }, orderBy: { dueDate: 'asc' } });
      return inv.map((i) => ({ number: i.number, client: i.client.name, issueDate: ymd(i.issueDate), dueDate: ymd(i.dueDate), total: String(i.total), balance: toDec(outstanding(dec(i.total), i.receipts.map((r) => ({ amount: dec(r.amount), voided: !!r.voidJournalId })))) }));
    },
  },
  ...SALES_REPORTS,
};

reportsRouter.get('/reports', route(async (req, res) => {
  const u = currentUser(req);
  res.json({ data: Object.entries(REPORTS).filter(([, r]) => can(u, r.permission)).map(([key, r]) => ({ key, title: r.title, columns: r.columns })) });
}));

reportsRouter.get('/reports/:key', route(async (req, res) => {
  const u = currentUser(req);
  const def = REPORTS[req.params.key];
  if (!def) throw notFound('Unknown report.');
  assertCan(u, def.permission);
  const today = new Date().toISOString().slice(0, 10);
  const f = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(`${today.slice(0, 4)}-01-01`), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default(today), clientId: z.coerce.number().int().optional(), projectId: z.coerce.number().int().optional(), departmentId: z.coerce.number().int().optional(), compareFrom: z.string().optional(), compareTo: z.string().optional(), format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json') }).parse(req.query);
  if (f.format !== 'json') assertCan(u, 'reports.export');
  const rows = await def.run(f, u);
  const comparison = f.compareFrom && f.compareTo ? await def.run({ ...f, from: f.compareFrom, to: f.compareTo }, u) : null;
  if (f.format !== 'json') await audit(prisma, u.id, 'report.exported', 'report', req.params.key, { format: f.format, from: f.from, to: f.to }, req.ip);
  if (f.format === 'json') return res.json({ data: rows, comparison, columns: def.columns, title: def.title, period: { from: f.from, to: f.to } });
  await sendExport(res, f.format, `${req.params.key}-${f.from}-${f.to}`, def.title, `Period ${f.from} to ${f.to} · generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`, def.columns, rows);
}));

/** Monthly social client report export (PDF / Excel). */
reportsRouter.get('/reports/client-monthly/:clientId/:month', route(async (req, res) => {
  const u = currentUser(req);
  assertCan(u, 'social.reports.manage');
  const month = z.string().regex(/^\d{4}-\d{2}$/).parse(req.params.month);
  const clientId = Number(req.params.clientId);
  const saved = await prisma.clientReport.findUnique({ where: { clientId_month: { clientId, month } } });
  const r = (saved?.snapshot as Awaited<ReturnType<typeof buildClientReport>> | undefined) ?? (await buildClientReport(clientId, month));
  const format = z.enum(['pdf', 'xlsx', 'json']).default('pdf').parse(req.query.format);
  const rows: Record<string, unknown>[] = [
    ...r.deliverables.map((d) => ({ section: 'Deliverables', item: d.name, value: `${d.delivered} of ${d.planned} delivered (${d.remaining} remaining)` })),
    ...r.published.map((p) => ({ section: 'Published content', item: p.title, value: `${p.type}${p.url ? ` · ${p.url}` : ''}` })),
    ...r.bestPerforming.map((b) => ({ section: 'Best performing', item: b.title, value: `Engagement ${b.engagement} · reach ${b.reach}` })),
    { section: 'Advertising', item: 'Spend (LKR)', value: r.advertising.spend },
    ...Object.entries({ Reach: r.kpis.reach, Impressions: r.kpis.impressions, Engagement: r.kpis.engagement, Clicks: r.kpis.clicks, 'CTR %': r.kpis.ctr ?? 'n/a', 'CPC (LKR)': r.kpis.cpc ?? 'n/a', 'CPM (LKR)': r.kpis.cpm ?? 'n/a', Leads: r.kpis.leads, 'WhatsApp enquiries': r.kpis.whatsapp, 'Cost per lead (LKR)': r.kpis.costPerLead ?? 'n/a', ROAS: r.kpis.roas ?? 'n/a (no verified revenue)' }).map(([k, v]) => ({ section: 'Campaign performance', item: k, value: v })),
    { section: 'Compared with', item: r.comparison.previousMonth, value: `Spend ${r.comparison.spend} · reach ${r.comparison.reach} · clicks ${r.comparison.clicks} · leads ${r.comparison.leads}` },
    ...(saved?.recommendations ? [{ section: 'Recommendations', item: '', value: saved.recommendations }] : []),
    ...(saved?.nextStrategy ? [{ section: "Next month's strategy", item: '', value: saved.nextStrategy }] : []),
    { section: 'Data note', item: '', value: r.dataNote },
  ];
  await sendExport(res, format, `${r.client.name}-${month}-report`, `${r.client.name} — monthly report ${month}`, r.dataNote, [{ key: 'section', label: 'Section' }, { key: 'item', label: 'Item' }, { key: 'value', label: 'Value' }], rows);
}));
