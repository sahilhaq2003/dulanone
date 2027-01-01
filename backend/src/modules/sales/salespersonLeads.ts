/**
 * Super administrator: every lead a person is assigned to or added to the system, on screen and as a CSV, Excel or PDF report.
 * A research lead that is not in the pipeline (not assigned, draft, rejected) is listed too; once it is a pipeline lead it is listed once, as that lead.
 */
import { Router } from 'express';
import { z } from 'zod';
import { addDays, localYmd, stringList } from '@dulan/domain';
import { badRequest, forbidden, notFound, prisma, Prisma, route } from '../../lib/core.js';
import { Column, sendExport } from '../../lib/exports.js';
import { audit } from '../../lib/services.js';
import { AuthUser, currentUser, staffOnly } from '../../middleware/auth.js';
import { userNames } from '../campaigns/service.js';
import { dayRange } from './performance.js';

export const salespersonLeadsRouter = Router();
/** Customer contact details in bulk: no role permission opens this, only the super administrator. */
function superAdmin(u: AuthUser) { if (!u.isAdmin) throw forbidden('Only a super administrator can open the leads report of a salesperson.'); }

const COLUMNS: Column[] = [
  { key: 'ref', label: 'Lead ID' }, { key: 'name', label: 'Business name' }, { key: 'contactPerson', label: 'Contact person' }, { key: 'phone', label: 'Phone' }, { key: 'whatsapp', label: 'WhatsApp' }, { key: 'email', label: 'Email' },
  { key: 'industry', label: 'Industry' }, { key: 'location', label: 'Location' }, { key: 'campaign', label: 'Campaign' }, { key: 'source', label: 'Source' }, { key: 'sourceUrls', label: 'Source URL' }, { key: 'services', label: 'Services' },
  { key: 'stage', label: 'Stage' }, { key: 'priority', label: 'Priority' }, { key: 'probability', label: 'Probability %', type: 'number' }, { key: 'budget', label: 'Budget (LKR)', type: 'money' },
  { key: 'owner', label: 'Assigned to' }, { key: 'createdBy', label: 'Created by' }, { key: 'added', label: 'Added' }, { key: 'assigned', label: 'Assigned' }, { key: 'calls', label: 'Calls', type: 'number' }, { key: 'lastCall', label: 'Last call' }, { key: 'lastOutcome', label: 'Last call result' }, { key: 'nextFollowUp', label: 'Next follow-up' },
  { key: 'lostReason', label: 'Lost reason' }, { key: 'archived', label: 'Archived' },
];
/** A page is too narrow for every column. */
const PDF_KEYS = ['ref', 'name', 'contactPerson', 'phone', 'campaign', 'stage', 'owner', 'createdBy', 'assigned', 'nextFollowUp'];
const RELATION = { any: 'assigned to or created by', assigned: 'assigned to', created: 'created by' } as const;
type Relation = keyof typeof RELATION;
const related = (id: number, by: Relation): Prisma.LeadWhereInput => (by === 'assigned' ? { ownerId: id } : by === 'created' ? { createdById: id } : { OR: [{ ownerId: id }, { createdById: id }] });

/** Research leads without a pipeline lead of their own, by what happened to them. */
const RESEARCH = {
  unassigned: { label: 'Not assigned yet', where: { linkedLeadId: null, status: { notIn: ['Draft', 'Rejected'] } } }, draft: { label: 'Research draft', where: { linkedLeadId: null, status: 'Draft' } },
  rejected: { label: 'Rejected', where: { linkedLeadId: null, status: 'Rejected' } }, linked: { label: 'Linked to an existing lead', where: { linkedLeadId: { not: null } } },
} satisfies Record<string, { label: string; where: Prisma.LeadResearchWhereInput }>;
type ResearchKey = keyof typeof RESEARCH;
const RESEARCH_KEYS = Object.keys(RESEARCH) as ResearchKey[];
const isResearchKey = (k: string | undefined): k is ResearchKey => !!k && k in RESEARCH;
/** Research added by the person. Linked research is left out when the existing lead is already in the same list. */
const addedResearch = (id: number, by: Relation): Prisma.LeadResearchWhereInput => ({ researcherId: id, lead: null, OR: [{ linkedLeadId: null }, { NOT: { linkedLead: related(id, by) } }] });

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const querySchema = z.object({
  userId: z.coerce.number().int().positive(), by: z.enum(['any', 'assigned', 'created']).default('any'), stageId: z.string().regex(new RegExp(`^(\\d+|${RESEARCH_KEYS.join('|')})$`)).optional(), campaign: z.string().regex(/^(none|\d+)$/).optional(), from: day.optional(), to: day.optional(), archived: z.enum(['true', 'false']).default('false'),
  page: z.coerce.number().int().min(1).default(1), format: z.enum(['json', 'csv', 'xlsx', 'pdf']).default('json'),
});
const SELECT = {
  id: true, referenceNo: true, name: true, contactPerson: true, phone: true, email: true, businessType: true, source: true, selectedServices: true, priority: true, winProbability: true, budget: true, ownerId: true, createdById: true, createdAt: true, assignedAt: true,
  lastCallAt: true, lastCallOutcome: true, nextFollowUpAt: true, lostCategory: true, lostReason: true, archived: true, industry: { select: { name: true } }, campaign: { select: { name: true } }, stage: { select: { name: true, isLost: true } },
  research: { select: { whatsapp: true, industry: true, city: true, sourceUrls: true, services: true } }, _count: { select: { salesCalls: { where: { voidedAt: null } } } },
} satisfies Prisma.LeadSelect;
const RESEARCH_SELECT = {
  id: true, referenceNo: true, status: true, companyName: true, contactPerson: true, phone: true, whatsapp: true, email: true, industry: true, businessType: true, city: true, campaignId: true, sourcePlatform: true, sourceUrls: true, services: true, priority: true, researcherId: true, createdAt: true, linkedLeadId: true,
  linkedLead: { select: { referenceNo: true, ownerId: true } },
} satisfies Prisma.LeadResearchSelect;
const date = (d: Date | null) => (d ? localYmd(d) : '');
type Found = Prisma.LeadGetPayload<{ select: typeof SELECT }>;
type FoundResearch = Prisma.LeadResearchGetPayload<{ select: typeof RESEARCH_SELECT }>;
/** Loads the listed records and returns them in the order of the keys. */
async function load(keys: { kind: 'lead' | 'research'; id: number }[]) {
  const idsOf = (kind: 'lead' | 'research') => keys.filter((k) => k.kind === kind).map((k) => k.id);
  const [leads, research] = await Promise.all([prisma.lead.findMany({ where: { id: { in: idsOf('lead') } }, select: SELECT }), prisma.leadResearch.findMany({ where: { id: { in: idsOf('research') } }, select: RESEARCH_SELECT })]);
  const [names, campaigns] = await Promise.all([
    userNames([...leads.flatMap((l) => [l.ownerId, l.createdById]), ...research.flatMap((r) => [r.researcherId, r.linkedLead?.ownerId ?? null])]),
    prisma.salesCampaign.findMany({ where: { id: { in: research.map((r) => r.campaignId).filter((x): x is number => x !== null) } }, select: { id: true, name: true } }),
  ]);
  const campaign = new Map(campaigns.map((c) => [c.id, c.name]));
  const rows = new Map<string, ReturnType<typeof toRow> | ReturnType<typeof researchRow>>([...leads.map((l) => [`lead${l.id}`, toRow(l, names)] as const), ...research.map((r) => [`research${r.id}`, researchRow(r, names, campaign)] as const)]);
  return keys.map((k) => rows.get(`${k.kind}${k.id}`)).filter((r) => r !== undefined);
}
const researchRow = (r: FoundResearch, names: Record<number, string>, campaign: Map<number, string>) => ({
  kind: 'research' as const, id: r.id, ref: r.referenceNo, name: r.companyName, contactPerson: r.contactPerson ?? '', phone: r.phone ?? '', whatsapp: r.whatsapp ?? '', email: r.email ?? '', industry: r.industry ?? r.businessType ?? '', location: r.city ?? '',
  campaign: r.campaignId ? campaign.get(r.campaignId) ?? '' : '', source: r.sourcePlatform ?? 'Lead research', sourceUrls: stringList(r.sourceUrls).join(' '), services: stringList(r.services).join(', '),
  stage: r.linkedLead ? `Linked to ${r.linkedLead.referenceNo}` : RESEARCH[r.status === 'Draft' ? 'draft' : r.status === 'Rejected' ? 'rejected' : 'unassigned'].label, priority: r.priority, probability: null, budget: '',
  owner: r.linkedLead?.ownerId ? names[r.linkedLead.ownerId] ?? '' : '', createdBy: names[r.researcherId] ?? '', added: date(r.createdAt), assigned: '', calls: 0, lastCall: '', lastOutcome: '', nextFollowUp: '', lostReason: '', archived: '',
});
const toRow = (l: Found, names: Record<number, string>) => {
  const own = stringList(l.selectedServices);
  return {
    kind: 'lead' as const, id: l.id, ref: l.referenceNo, name: l.name, contactPerson: l.contactPerson ?? '', phone: l.phone ?? '', whatsapp: l.research?.whatsapp ?? '', email: l.email ?? '', industry: l.industry?.name ?? l.research?.industry ?? l.businessType ?? '', location: l.research?.city ?? '',
    campaign: l.campaign?.name ?? '', source: l.source ?? '', sourceUrls: stringList(l.research?.sourceUrls).join(' '), services: (own.length ? own : stringList(l.research?.services)).join(', '), stage: l.stage.name, priority: l.priority ?? '', probability: l.winProbability, budget: l.budget?.toFixed(2) ?? '',
    owner: l.ownerId ? names[l.ownerId] ?? '' : '', createdBy: l.createdById ? names[l.createdById] ?? '' : '', added: date(l.createdAt), assigned: date(l.assignedAt), calls: l._count.salesCalls, lastCall: date(l.lastCallAt), lastOutcome: l.lastCallOutcome ?? '', nextFollowUp: date(l.nextFollowUpAt),
    lostReason: l.stage.isLost ? [l.lostCategory, l.lostReason].filter(Boolean).join(': ') : '', archived: l.archived ? 'Yes' : '',
  };
};

/** Everyone who is assigned to or added a lead, former employees included, with the number of leads for each choice. */
salespersonLeadsRouter.get('/sales/salesperson-leads/people', staffOnly, route(async (req, res) => {
  superAdmin(currentUser(req));
  const pairs = await prisma.lead.groupBy({ by: ['ownerId', 'createdById', 'archived'], _count: { _all: true } });
  const [research, linked] = await Promise.all([
    prisma.leadResearch.groupBy({ by: ['researcherId'], where: { lead: null, linkedLeadId: null }, _count: { _all: true } }),
    prisma.leadResearch.findMany({ where: { lead: null, linkedLeadId: { not: null } }, select: { researcherId: true, linkedLead: { select: { ownerId: true, createdById: true } } } }),
  ]);
  const added = (id: number, by: Relation) => (by === 'assigned' ? 0 : (research.find((r) => r.researcherId === id)?._count._all ?? 0) + linked.filter((r) => r.researcherId === id && r.linkedLead?.createdById !== id && (by === 'created' || r.linkedLead?.ownerId !== id)).length);
  const count = (id: number, by: Relation) => added(id, by) + pairs.filter((p) => !p.archived && ((by !== 'created' && p.ownerId === id) || (by !== 'assigned' && p.createdById === id))).reduce((a, p) => a + p._count._all, 0);
  const ids = [...new Set([...pairs.flatMap((p) => [p.ownerId, p.createdById]), ...research.map((r) => r.researcherId), ...linked.map((r) => r.researcherId)].filter((x): x is number => x !== null))];
  const [users, stages, campaigns] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, active: true }, orderBy: { name: 'asc' } }),
    prisma.pipelineStage.findMany({ select: { id: true, name: true }, orderBy: { position: 'asc' } }),
    prisma.salesCampaign.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
  ]);
  res.json({ data: users.map((p) => ({ ...p, leads: { any: count(p.id, 'any'), assigned: count(p.id, 'assigned'), created: count(p.id, 'created') } })), stages: [...stages.map((s) => ({ id: String(s.id), name: s.name })), ...RESEARCH_KEYS.map((k) => ({ id: k as string, name: RESEARCH[k].label }))], campaigns });
}));

salespersonLeadsRouter.get('/sales/salesperson-leads', staffOnly, route(async (req, res) => {
  const u = currentUser(req);
  superAdmin(u);
  const q = querySchema.parse(Object.fromEntries(Object.entries(req.query).filter(([, v]) => v !== '')));
  if (q.from && q.to && q.from > q.to) throw badRequest('The start date must be before the end date.');
  const person = await prisma.user.findUnique({ where: { id: q.userId }, select: { id: true, name: true } });
  if (!person) throw notFound('Employee not found.');
  const common = { ...(q.campaign ? { campaignId: q.campaign === 'none' ? null : Number(q.campaign) } : {}), ...(q.from || q.to ? { createdAt: dayRange(q.from ?? '2000-01-01', q.to ?? addDays(localYmd(new Date()), 1)) } : {}) };
  const where: Prisma.LeadWhereInput = { ...related(person.id, q.by), ...common, ...(q.archived === 'true' ? {} : { archived: false }) };
  const research: Prisma.LeadResearchWhereInput = { AND: [addedResearch(person.id, q.by), common] };
  const key = { id: true, createdAt: true } as const, researchKey = isResearchKey(q.stageId) ? q.stageId : undefined;
  const [leads, found] = await Promise.all([
    researchKey ? [] : prisma.lead.findMany({ where: { ...where, stageId: q.stageId ? Number(q.stageId) : undefined }, select: key }),
    q.by === 'assigned' || (q.stageId && !researchKey) ? [] : prisma.leadResearch.findMany({ where: researchKey ? { AND: [research, RESEARCH[researchKey].where] } : research, select: key }),
  ]);
  // Both kinds together, newest first.
  const keys = [...leads.map((x) => ({ ...x, kind: 'lead' as const })), ...found.map((x) => ({ ...x, kind: 'research' as const }))].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id);
  if (q.format === 'json') {
    const byStage = await prisma.lead.groupBy({ by: ['stageId'], where, _count: { _all: true } });
    const byResearch = q.by === 'assigned' ? [] : await Promise.all(RESEARCH_KEYS.map(async (k) => ({ id: k as string, count: await prisma.leadResearch.count({ where: { AND: [research, RESEARCH[k].where] } }) })));
    return res.json({ data: await load(keys.slice((q.page - 1) * 50, q.page * 50)), total: keys.length, page: q.page, pages: Math.max(1, Math.ceil(keys.length / 50)), stages: [...byStage.map((s) => ({ id: String(s.stageId), count: s._count._all })), ...byResearch] });
  }
  const rows = await load(keys);
  const stage = researchKey ? { name: RESEARCH[researchKey].label } : q.stageId ? await prisma.pipelineStage.findUnique({ where: { id: Number(q.stageId) }, select: { name: true } }) : null;
  const campaign = q.campaign === 'none' ? 'no campaign' : q.campaign ? (await prisma.salesCampaign.findUnique({ where: { id: Number(q.campaign) }, select: { name: true } }))?.name ?? 'unknown campaign' : 'all campaigns';
  await audit(prisma, u.id, 'report.exported', 'report', 'salesperson-leads', { format: q.format, userId: person.id, by: q.by, stageId: q.stageId, campaign: q.campaign, from: q.from, to: q.to, archived: q.archived === 'true', rows: rows.length }, req.ip);
  const period = q.from || q.to ? `added ${q.from ?? 'from the start'} to ${q.to ?? 'today'}` : 'all dates';
  await sendExport(res, q.format, `leads-${person.name}-${localYmd(new Date())}`, `Leads of ${person.name}`, `${rows.length} ${rows.length === 1 ? 'lead' : 'leads'} ${RELATION[q.by]} ${person.name} · ${stage?.name ?? 'all stages'} · ${campaign} · ${period}${q.archived === 'true' ? ' · archived leads included' : ''} · generated ${localYmd(new Date())}`, q.format === 'pdf' ? COLUMNS.filter((c) => PDF_KEYS.includes(c.key)) : COLUMNS, rows);
}));
