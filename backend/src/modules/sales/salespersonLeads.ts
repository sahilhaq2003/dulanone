/** Super administrator: every lead of one salesperson, on screen and as a CSV, Excel or PDF report. */
import { Router } from 'express';
import { z } from 'zod';
import { addDays, localYmd, stringList } from '@dulan/domain';
import { badRequest, forbidden, notFound, prisma, Prisma, route } from '../../lib/core.js';
import { Column, sendExport } from '../../lib/exports.js';
import { audit } from '../../lib/services.js';
import { AuthUser, currentUser, staffOnly } from '../../middleware/auth.js';
import { dayRange } from './performance.js';

export const salespersonLeadsRouter = Router();
/** Customer contact details in bulk: no role permission opens this, only the super administrator. */
function superAdmin(u: AuthUser) { if (!u.isAdmin) throw forbidden('Only a super administrator can open the leads report of a salesperson.'); }

const COLUMNS: Column[] = [
  { key: 'ref', label: 'Lead ID' }, { key: 'name', label: 'Business name' }, { key: 'contactPerson', label: 'Contact person' }, { key: 'phone', label: 'Phone' }, { key: 'whatsapp', label: 'WhatsApp' }, { key: 'email', label: 'Email' },
  { key: 'industry', label: 'Industry' }, { key: 'location', label: 'Location' }, { key: 'campaign', label: 'Campaign' }, { key: 'source', label: 'Source' }, { key: 'sourceUrls', label: 'Source URL' }, { key: 'services', label: 'Services' },
  { key: 'stage', label: 'Stage' }, { key: 'priority', label: 'Priority' }, { key: 'probability', label: 'Probability %', type: 'number' }, { key: 'budget', label: 'Budget (LKR)', type: 'money' },
  { key: 'added', label: 'Added' }, { key: 'assigned', label: 'Assigned' }, { key: 'calls', label: 'Calls', type: 'number' }, { key: 'lastCall', label: 'Last call' }, { key: 'lastOutcome', label: 'Last call result' }, { key: 'nextFollowUp', label: 'Next follow-up' },
  { key: 'lostReason', label: 'Lost reason' }, { key: 'archived', label: 'Archived' },
];
/** A page is too narrow for every column. */
const PDF_KEYS = ['ref', 'name', 'contactPerson', 'phone', 'campaign', 'stage', 'priority', 'assigned', 'lastCall', 'nextFollowUp'];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const querySchema = z.object({
  userId: z.coerce.number().int().positive(), stageId: z.coerce.number().int().positive().optional(), from: day.optional(), to: day.optional(), archived: z.enum(['true', 'false']).default('false'),
  page: z.coerce.number().int().min(1).default(1), format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json'),
});
const SELECT = {
  id: true, referenceNo: true, name: true, contactPerson: true, phone: true, email: true, businessType: true, source: true, selectedServices: true, priority: true, winProbability: true, budget: true, createdAt: true, assignedAt: true,
  lastCallAt: true, lastCallOutcome: true, nextFollowUpAt: true, lostCategory: true, lostReason: true, archived: true, industry: { select: { name: true } }, campaign: { select: { name: true } }, stage: { select: { name: true, isLost: true } },
  research: { select: { whatsapp: true, industry: true, city: true, sourceUrls: true, services: true } }, _count: { select: { salesCalls: { where: { voidedAt: null } } } },
} satisfies Prisma.LeadSelect;
const date = (d: Date | null) => (d ? localYmd(d) : '');
const toRow = (l: Prisma.LeadGetPayload<{ select: typeof SELECT }>) => {
  const own = stringList(l.selectedServices);
  return {
    id: l.id, ref: l.referenceNo, name: l.name, contactPerson: l.contactPerson ?? '', phone: l.phone ?? '', whatsapp: l.research?.whatsapp ?? '', email: l.email ?? '', industry: l.industry?.name ?? l.research?.industry ?? l.businessType ?? '', location: l.research?.city ?? '',
    campaign: l.campaign?.name ?? '', source: l.source ?? '', sourceUrls: stringList(l.research?.sourceUrls).join(' '), services: (own.length ? own : stringList(l.research?.services)).join(', '), stage: l.stage.name, priority: l.priority ?? '', probability: l.winProbability, budget: l.budget?.toFixed(2) ?? '',
    added: date(l.createdAt), assigned: date(l.assignedAt), calls: l._count.salesCalls, lastCall: date(l.lastCallAt), lastOutcome: l.lastCallOutcome ?? '', nextFollowUp: date(l.nextFollowUpAt),
    lostReason: l.stage.isLost ? [l.lostCategory, l.lostReason].filter(Boolean).join(': ') : '', archived: l.archived ? 'Yes' : '',
  };
};

/** Everyone who has leads now, former employees included. */
salespersonLeadsRouter.get('/sales/salesperson-leads/people', staffOnly, route(async (req, res) => {
  superAdmin(currentUser(req));
  const counts = await prisma.lead.groupBy({ by: ['ownerId'], where: { ownerId: { not: null }, archived: false }, _count: { _all: true } });
  const any = await prisma.lead.groupBy({ by: ['ownerId'], where: { ownerId: { not: null } } });
  const [users, stages] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: any.map((x) => x.ownerId!) } }, select: { id: true, name: true, active: true }, orderBy: { name: 'asc' } }),
    prisma.pipelineStage.findMany({ select: { id: true, name: true }, orderBy: { position: 'asc' } }),
  ]);
  res.json({ data: users.map((p) => ({ ...p, leads: counts.find((x) => x.ownerId === p.id)?._count._all ?? 0 })), stages });
}));

salespersonLeadsRouter.get('/sales/salesperson-leads', staffOnly, route(async (req, res) => {
  const u = currentUser(req);
  superAdmin(u);
  const q = querySchema.parse(Object.fromEntries(Object.entries(req.query).filter(([, v]) => v !== '')));
  if (q.from && q.to && q.from > q.to) throw badRequest('The start date must be before the end date.');
  const person = await prisma.user.findUnique({ where: { id: q.userId }, select: { id: true, name: true } });
  if (!person) throw notFound('Employee not found.');
  const where: Prisma.LeadWhereInput = { ownerId: person.id, ...(q.archived === 'true' ? {} : { archived: false }), ...(q.from || q.to ? { createdAt: dayRange(q.from ?? '2000-01-01', q.to ?? addDays(localYmd(new Date()), 1)) } : {}) };
  const filtered: Prisma.LeadWhereInput = { ...where, stageId: q.stageId };
  if (q.format === 'json') {
    const [rows, total, byStage] = await Promise.all([
      prisma.lead.findMany({ where: filtered, select: SELECT, orderBy: { id: 'desc' }, skip: (q.page - 1) * 50, take: 50 }), prisma.lead.count({ where: filtered }),
      prisma.lead.groupBy({ by: ['stageId'], where, _count: { _all: true } }),
    ]);
    return res.json({ data: rows.map(toRow), total, page: q.page, pages: Math.max(1, Math.ceil(total / 50)), stages: byStage.map((s) => ({ stageId: s.stageId, count: s._count._all })) });
  }
  const rows = (await prisma.lead.findMany({ where: filtered, select: SELECT, orderBy: { id: 'desc' } })).map(toRow);
  const stage = q.stageId ? await prisma.pipelineStage.findUnique({ where: { id: q.stageId }, select: { name: true } }) : null;
  await audit(prisma, u.id, 'report.exported', 'report', 'salesperson-leads', { format: q.format, userId: person.id, stageId: q.stageId, from: q.from, to: q.to, archived: q.archived === 'true', rows: rows.length }, req.ip);
  const period = q.from || q.to ? `added ${q.from ?? 'from the start'} to ${q.to ?? 'today'}` : 'all dates';
  await sendExport(res, q.format, `leads-${person.name}-${localYmd(new Date())}`, `Leads of ${person.name}`, `${rows.length} ${rows.length === 1 ? 'lead' : 'leads'} · ${stage?.name ?? 'all stages'} · ${period}${q.archived === 'true' ? ' · archived leads included' : ''} · generated ${localYmd(new Date())}`, q.format === 'pdf' ? COLUMNS.filter((c) => PDF_KEYS.includes(c.key)) : COLUMNS, rows);
}));
