/**
 * Automatic achievement sources. Each source reads existing CRM / sales /
 * finance records for a date window and returns events with a stable key.
 * Counting distinct keys per target window is what prevents double counting:
 * a lead contacted three times by two people is still one "lead contacted".
 * Nothing here writes to the CRM: achievements update the moment the CRM
 * record exists, and history is available for any past period.
 */
import { prisma, dateOnly } from '../../lib/core.js';
import { addDays, aggregateEvents, FAILED_CALL_OUTCOMES } from '@dulan/domain';

export interface MetricEvent { key: string; userId: number | null; at: Date; value: number; leadId: number | null; campaignId: number | null }
export interface MetricWindow { start: string; end: string; from: Date; to: Date }
export interface SourceDef { key: string; label: string; description: string; unit: 'count' | 'currency'; aggregation: 'count' | 'sum'; fetch: (w: MetricWindow) => Promise<MetricEvent[]> }

/** Local (Asia/Colombo) calendar window → instants; `to` is exclusive. */
export const metricWindow = (start: string, end: string): MetricWindow => ({ start, end, from: new Date(`${start}T00:00:00+05:30`), to: new Date(`${addDays(end, 1)}T00:00:00+05:30`) });

/** The outcome filters of the sales dashboards, so both modules agree on what an answered call is. */
const FAILED_CALL = FAILED_CALL_OUTCOMES;
const STAGE_LOG_ACTIONS = ['leads.stage', 'campaigns.lead_status'];

async function leadInfo(ids: (number | null | undefined)[]): Promise<Map<number, { ownerId: number | null; campaignId: number | null }>> {
  const uniq = [...new Set(ids.filter((x): x is number => !!x))];
  const out = new Map<number, { ownerId: number | null; campaignId: number | null }>();
  for (let i = 0; i < uniq.length; i += 2000) {
    const rows = await prisma.lead.findMany({ where: { id: { in: uniq.slice(i, i + 2000) } }, select: { id: true, ownerId: true, campaignId: true } });
    for (const r of rows) out.set(r.id, { ownerId: r.ownerId, campaignId: r.campaignId });
  }
  return out;
}

/** Contact events: logged calls, emails and WhatsApp/other channel messages on leads. */
async function contactEvents(w: MetricWindow) {
  const [calls, emails, msgs] = await Promise.all([
    prisma.salesCall.findMany({ where: { voidedAt: null, callAt: { gte: w.from, lt: w.to }, leadId: { not: null } }, select: { id: true, userId: true, leadId: true, callAt: true } }),
    prisma.leadEmailActivity.findMany({ where: { sentAt: { gte: w.from, lt: w.to }, leadId: { not: null } }, select: { id: true, userId: true, leadId: true, sentAt: true } }),
    prisma.activity.findMany({ where: { entityType: 'lead', kind: 'whatsapp', createdAt: { gte: w.from, lt: w.to } }, select: { id: true, userId: true, entityId: true, createdAt: true } }),
  ]);
  return [
    ...calls.map((c) => ({ id: `c${c.id}`, userId: c.userId, leadId: c.leadId!, at: c.callAt })),
    ...emails.map((e) => ({ id: `e${e.id}`, userId: e.userId, leadId: e.leadId!, at: e.sentAt })),
    ...msgs.map((m) => ({ id: `w${m.id}`, userId: m.userId, leadId: m.entityId, at: m.createdAt })),
  ];
}

/** Leads moved into one of the given pipeline stages (or campaign statuses) in the window, credited to whoever moved them. */
async function stageMoves(w: MetricWindow, stageKeys: string[], statuses: string[], contactOutcome?: string) {
  const stages = await prisma.pipelineStage.findMany({ where: { key: { in: stageKeys } }, select: { id: true } });
  const stageIds = new Set(stages.map((s) => s.id));
  const rows = await prisma.auditLog.findMany({
    where: { entityType: 'leads', createdAt: { gte: w.from, lt: w.to }, OR: [{ action: { in: STAGE_LOG_ACTIONS } }, ...(contactOutcome ? [{ action: { startsWith: 'campaigns.contact.' } }] : [])] },
    select: { userId: true, entityId: true, action: true, details: true, createdAt: true },
  });
  const out: { userId: number | null; leadId: number; at: Date }[] = [];
  for (const r of rows) {
    const d = (r.details ?? {}) as Record<string, unknown>;
    const hit = r.action === 'leads.stage' ? stageIds.has(Number(d.to)) : r.action === 'campaigns.lead_status' ? statuses.includes(String(d.to)) : d.outcome === contactOutcome;
    if (hit && r.entityId) out.push({ userId: r.userId, leadId: Number(r.entityId), at: r.createdAt });
  }
  return out;
}

const withLeads = async <T extends { leadId: number | null }>(rows: T[], map: (r: T, lead: { ownerId: number | null; campaignId: number | null } | undefined) => MetricEvent) => {
  const info = await leadInfo(rows.map((r) => r.leadId));
  return rows.map((r) => map(r, r.leadId ? info.get(r.leadId) : undefined));
};

export const SOURCES: SourceDef[] = [
  // ------------------------------------------------------------ lead research
  {
    key: 'research.identified', label: 'Leads identified (research records created)', unit: 'count', aggregation: 'count',
    description: 'Lead research records created by the researcher in the period.',
    fetch: async (w) => (await prisma.leadResearch.findMany({ where: { createdAt: { gte: w.from, lt: w.to } }, select: { id: true, researcherId: true, createdAt: true, campaignId: true, lead: { select: { id: true } } } }))
      .map((r) => ({ key: `r${r.id}`, userId: r.researcherId, at: r.createdAt, value: 1, leadId: r.lead?.id ?? null, campaignId: r.campaignId })),
  },
  {
    key: 'research.verified', label: 'Valid research leads', unit: 'count', aggregation: 'count',
    description: 'Research records the researcher completed with every mandatory detail and source URL in the period. Each record counts once.',
    fetch: async (w) => (await prisma.leadResearch.findMany({ where: { submittedAt: { gte: w.from, lt: w.to }, status: { not: 'Draft' } }, select: { id: true, researcherId: true, submittedAt: true, campaignId: true } }))
      .map((r) => ({ key: `r${r.id}`, userId: r.researcherId, at: r.submittedAt!, value: 1, leadId: null, campaignId: r.campaignId })),
  },
  {
    key: 'research.qualified', label: 'Qualified leads (assigned to sales)', unit: 'count', aggregation: 'count',
    description: 'Researched leads first assigned to a salesperson in the period (approved ones under the former approval process), credited to the researcher.',
    fetch: async (w) => {
      const select = { id: true, researcherId: true, approvedAt: true, campaignId: true, lead: { select: { id: true } } } as const;
      const [approved, moved] = await Promise.all([
        prisma.leadResearch.findMany({ where: { approvedAt: { gte: w.from, lt: w.to } }, select }),
        prisma.leadResearch.findMany({ where: { approvedAt: null, lead: { assignments: { some: { assignedAt: { gte: w.from, lt: w.to } } } } }, select: { ...select, lead: { select: { id: true, assignments: { orderBy: { assignedAt: 'asc' }, take: 1, select: { assignedAt: true } } } } } }),
      ]);
      return [...approved.map((r) => ({ r, at: r.approvedAt! })), ...moved.map((r) => ({ r, at: r.lead!.assignments[0]!.assignedAt })).filter((x) => x.at >= w.from && x.at < w.to)]
        .map(({ r, at }) => ({ key: `r${r.id}`, userId: r.researcherId, at, value: 1, leadId: r.lead?.id ?? null, campaignId: r.campaignId }));
    },
  },
  {
    key: 'research.uploaded', label: 'Leads uploaded to CRM', unit: 'count', aggregation: 'count',
    description: 'New CRM lead records created from the researcher’s research when it is assigned (linking to an existing lead does not count).',
    fetch: async (w) => (await prisma.lead.findMany({ where: { createdAt: { gte: w.from, lt: w.to }, researchId: { not: null } }, select: { id: true, createdAt: true, campaignId: true, research: { select: { researcherId: true } } } }))
      .map((l) => ({ key: `l${l.id}`, userId: l.research?.researcherId ?? null, at: l.createdAt, value: 1, leadId: l.id, campaignId: l.campaignId })),
  },
  // ------------------------------------------------------------ sales performance events (same records as the sales dashboards)
  {
    key: 'sales.first_contacts', label: 'New contacts (first successful contact)', unit: 'count', aggregation: 'count',
    description: 'Leads contacted successfully for the first time with a completed calling form and call evidence. Each lead counts once ever.',
    fetch: async (w) => (await prisma.leadContactEvent.findMany({ where: { voidedAt: null, contactedAt: { gte: w.from, lt: w.to } } })).map((e) => ({ key: `e${e.id}`, userId: e.userId, at: e.contactedAt, value: 1, leadId: e.leadId, campaignId: e.campaignId })),
  },
  {
    key: 'sales.follow_up_activities', label: 'Completed follow-up activities', unit: 'count', aggregation: 'count',
    description: 'Follow-up calls with outcome, evidence, customer response, meeting status and next action.',
    fetch: async (w) => withLeads(await prisma.salesCall.findMany({ where: { voidedAt: null, purpose: 'follow_up', validatedAt: { gte: w.from, lt: w.to } }, select: { id: true, userId: true, leadId: true, validatedAt: true } }),
      (c, l) => ({ key: `c${c.id}`, userId: c.userId, at: c.validatedAt!, value: 1, leadId: c.leadId, campaignId: l?.campaignId ?? null })),
  },
  {
    key: 'sales.wins', label: 'Won leads (validated)', unit: 'count', aggregation: 'count',
    description: 'Leads won under the configured winning rule. Each lead counts once.',
    fetch: async (w) => (await prisma.leadWinEvent.findMany({ where: { voidedAt: null, wonAt: { gte: w.from, lt: w.to } } })).map((e) => ({ key: `w${e.id}`, userId: e.userId, at: e.wonAt, value: 1, leadId: e.leadId, campaignId: e.campaignId })),
  },
  // ------------------------------------------------------------ outreach
  {
    key: 'outreach.contacted', label: 'Leads contacted', unit: 'count', aggregation: 'count',
    description: 'Distinct leads contacted by call, email or WhatsApp in the period. Each lead counts once per period however many times it was contacted.',
    fetch: async (w) => withLeads(await contactEvents(w), (e, l) => ({ key: `lead${e.leadId}`, userId: e.userId, at: e.at, value: 1, leadId: e.leadId, campaignId: l?.campaignId ?? null })),
  },
  {
    key: 'outreach.calls', label: 'Outbound calls completed', unit: 'count', aggregation: 'count',
    description: 'Sales calls logged against leads in the period.',
    fetch: async (w) => withLeads(await prisma.salesCall.findMany({ where: { voidedAt: null, callAt: { gte: w.from, lt: w.to }, leadId: { not: null } }, select: { id: true, userId: true, leadId: true, callAt: true } }),
      (c, l) => ({ key: `c${c.id}`, userId: c.userId, at: c.callAt, value: 1, leadId: c.leadId, campaignId: l?.campaignId ?? null })),
  },
  {
    key: 'outreach.successful_calls', label: 'Successful calls', unit: 'count', aggregation: 'count',
    description: 'Logged calls where the customer was reached (not “No answer”, “Busy” or “Invalid number”).',
    fetch: async (w) => withLeads(await prisma.salesCall.findMany({ where: { voidedAt: null, callAt: { gte: w.from, lt: w.to }, leadId: { not: null }, outcome: { notIn: FAILED_CALL, not: null } }, select: { id: true, userId: true, leadId: true, callAt: true } }),
      (c, l) => ({ key: `c${c.id}`, userId: c.userId, at: c.callAt, value: 1, leadId: c.leadId, campaignId: l?.campaignId ?? null })),
  },
  {
    key: 'outreach.whatsapp', label: 'WhatsApp messages sent', unit: 'count', aggregation: 'count',
    description: 'WhatsApp / messaging outreach logged on leads in the period.',
    fetch: async (w) => withLeads((await prisma.activity.findMany({ where: { entityType: 'lead', kind: 'whatsapp', createdAt: { gte: w.from, lt: w.to } }, select: { id: true, userId: true, entityId: true, createdAt: true } })).map((m) => ({ ...m, leadId: m.entityId })),
      (m, l) => ({ key: `w${m.id}`, userId: m.userId, at: m.createdAt, value: 1, leadId: m.leadId, campaignId: l?.campaignId ?? null })),
  },
  {
    key: 'outreach.followups', label: 'Follow-ups completed', unit: 'count', aggregation: 'count',
    description: 'Contacts with a lead that had already been contacted before. Counted once per lead per day.',
    fetch: async (w) => {
      const events = await contactEvents(w);
      const ids = [...new Set(events.map((e) => e.leadId))];
      const first = new Map<number, number>();
      const take = (leadId: number | null, at: Date | null | undefined) => { if (leadId && at) first.set(leadId, Math.min(first.get(leadId) ?? Infinity, at.getTime())); };
      for (let i = 0; i < ids.length; i += 2000) {
        const chunk = ids.slice(i, i + 2000);
        const [c, e, m] = await Promise.all([
          prisma.salesCall.groupBy({ by: ['leadId'], where: { voidedAt: null, leadId: { in: chunk } }, _min: { callAt: true } }),
          prisma.leadEmailActivity.groupBy({ by: ['leadId'], where: { leadId: { in: chunk } }, _min: { sentAt: true } }),
          prisma.activity.groupBy({ by: ['entityId'], where: { entityType: 'lead', kind: 'whatsapp', entityId: { in: chunk } }, _min: { createdAt: true } }),
        ]);
        c.forEach((r) => take(r.leadId, r._min.callAt)); e.forEach((r) => take(r.leadId, r._min.sentAt)); m.forEach((r) => take(r.entityId, r._min.createdAt));
      }
      const later = events.filter((e) => e.at.getTime() > (first.get(e.leadId) ?? Infinity));
      return withLeads(later, (e, l) => ({ key: `fu${e.leadId}:${new Date(e.at.getTime() + 330 * 60_000).toISOString().slice(0, 10)}`, userId: e.userId, at: e.at, value: 1, leadId: e.leadId, campaignId: l?.campaignId ?? null }));
    },
  },
  {
    key: 'outreach.pending_followups', label: 'Pending follow-ups (keep under)', unit: 'count', aggregation: 'count',
    description: 'Open leads whose follow-up fell due in the period and is still not done. A ceiling: lower is better.',
    fetch: async (w) => {
      const closed = await prisma.pipelineStage.findMany({ where: { OR: [{ isWon: true }, { isLost: true }] }, select: { id: true } });
      const until = new Date(Math.min(w.to.getTime(), Date.now()));
      const rows = await prisma.lead.findMany({ where: { archived: false, nextFollowUpAt: { gte: w.from, lt: until }, stageId: { notIn: closed.map((s) => s.id) } }, select: { id: true, ownerId: true, nextFollowUpAt: true, campaignId: true } });
      return rows.map((l) => ({ key: `lead${l.id}`, userId: l.ownerId, at: l.nextFollowUpAt!, value: 1, leadId: l.id, campaignId: l.campaignId }));
    },
  },
  // ------------------------------------------------------------ conversion
  {
    key: 'conversion.interested', label: 'Interested leads', unit: 'count', aggregation: 'count',
    description: 'Distinct leads that became interested in the period: an “Interested” call outcome or a move to the Interested / Qualified stage.',
    fetch: async (w) => {
      const [calls, moves] = await Promise.all([
        prisma.salesCall.findMany({ where: { callAt: { gte: w.from, lt: w.to }, outcome: 'Interested', leadId: { not: null } }, select: { userId: true, leadId: true, callAt: true } }),
        stageMoves(w, ['interested', 'requirements'], ['Qualified'], 'Interested'),
      ]);
      return withLeads([...calls.map((c) => ({ userId: c.userId, leadId: c.leadId, at: c.callAt })), ...moves], (e, l) => ({ key: `lead${e.leadId}`, userId: e.userId, at: e.at, value: 1, leadId: e.leadId, campaignId: l?.campaignId ?? null }));
    },
  },
  {
    key: 'conversion.meetings_scheduled', label: 'Meetings scheduled', unit: 'count', aggregation: 'count',
    description: 'Customer meetings booked with leads in the period (booked phone calls are counted as calls, not meetings).',
    fetch: async (w) => withLeads(await prisma.meeting.findMany({ where: { createdAt: { gte: w.from, lt: w.to }, leadId: { not: null }, NOT: { title: { startsWith: 'Call:' } } }, select: { id: true, organizerId: true, leadId: true, createdAt: true } }),
      (m, l) => ({ key: `m${m.id}`, userId: m.organizerId, at: m.createdAt, value: 1, leadId: m.leadId, campaignId: l?.campaignId ?? null })),
  },
  {
    key: 'conversion.meetings_completed', label: 'Meetings completed', unit: 'count', aggregation: 'count',
    description: 'Customer meetings with leads that took place (ended) in the period.',
    fetch: async (w) => withLeads(await prisma.meeting.findMany({ where: { endAt: { gte: w.from, lt: new Date(Math.min(w.to.getTime(), Date.now())) }, leadId: { not: null }, NOT: { title: { startsWith: 'Call:' } } }, select: { id: true, organizerId: true, leadId: true, endAt: true } }),
      (m, l) => ({ key: `m${m.id}`, userId: m.organizerId, at: m.endAt, value: 1, leadId: m.leadId, campaignId: l?.campaignId ?? null })),
  },
  {
    key: 'conversion.proposals', label: 'Proposals sent', unit: 'count', aggregation: 'count',
    description: 'Proposals (not drafts) created in the period, credited to the lead owner or the client’s account manager.',
    fetch: async (w) => (await prisma.proposal.findMany({ where: { createdAt: { gte: w.from, lt: w.to }, status: { not: 'Draft' } }, select: { id: true, createdAt: true, leadId: true, lead: { select: { ownerId: true, campaignId: true } }, client: { select: { accountManagerId: true } } } }))
      .map((p) => ({ key: `p${p.id}`, userId: p.lead?.ownerId ?? p.client?.accountManagerId ?? null, at: p.createdAt, value: 1, leadId: p.leadId, campaignId: p.lead?.campaignId ?? null })),
  },
  {
    key: 'conversion.quotations', label: 'Quotations sent', unit: 'count', aggregation: 'count',
    description: 'Quotations (not drafts) created in the period, credited to their author.',
    fetch: async (w) => withLeads(await prisma.quotation.findMany({ where: { createdAt: { gte: w.from, lt: w.to }, status: { not: 'Draft' } }, select: { id: true, createdById: true, leadId: true, createdAt: true } }),
      (q, l) => ({ key: `q${q.id}`, userId: q.createdById ?? l?.ownerId ?? null, at: q.createdAt, value: 1, leadId: q.leadId, campaignId: l?.campaignId ?? null })),
  },
  {
    key: 'conversion.trials', label: 'Free trials confirmed', unit: 'count', aggregation: 'count',
    description: '14-day trials activated (agreement signed and ad budget verified) in the period, credited to the sales owner.',
    fetch: async (w) => (await prisma.trialEnrollment.findMany({ where: { activatedAt: { gte: w.from, lt: w.to } }, select: { id: true, salesOwnerId: true, leadId: true, campaignId: true, activatedAt: true } }))
      .map((t) => ({ key: `t${t.id}`, userId: t.salesOwnerId, at: t.activatedAt!, value: 1, leadId: t.leadId, campaignId: t.campaignId })),
  },
  {
    key: 'conversion.new_clients', label: 'New clients acquired', unit: 'count', aggregation: 'count',
    description: 'Distinct clients with a first won deal in the period (paid conversions from the pipeline or from trials).',
    fetch: async (w) => {
      const deals = await prisma.salesDeal.findMany({ where: { status: 'Won', closedAt: { gte: w.from, lt: w.to }, clientId: { not: null } }, select: { id: true, clientId: true, ownerUserId: true, leadId: true, closedAt: true } });
      const ids = [...new Set(deals.map((d) => d.clientId!))];
      const earlier = ids.length ? await prisma.salesDeal.findMany({ where: { status: 'Won', clientId: { in: ids }, closedAt: { lt: w.from } }, select: { clientId: true } }) : [];
      const returning = new Set(earlier.map((d) => d.clientId));
      return withLeads(deals.filter((d) => !returning.has(d.clientId)), (d, l) => ({ key: `client${d.clientId}`, userId: d.ownerUserId, at: d.closedAt!, value: 1, leadId: d.leadId, campaignId: l?.campaignId ?? null }));
    },
  },
  {
    key: 'conversion.deals_closed', label: 'Deals closed (won)', unit: 'count', aggregation: 'count',
    description: 'Won deals closed in the period (pipeline conversions and paid trial conversions).',
    fetch: async (w) => withLeads(await prisma.salesDeal.findMany({ where: { status: 'Won', closedAt: { gte: w.from, lt: w.to } }, select: { id: true, ownerUserId: true, leadId: true, closedAt: true } }),
      (d, l) => ({ key: `d${d.id}`, userId: d.ownerUserId, at: d.closedAt!, value: 1, leadId: d.leadId, campaignId: l?.campaignId ?? null })),
  },
  {
    key: 'conversion.revenue', label: 'Sales revenue generated (won deal value)', unit: 'currency', aggregation: 'sum',
    description: 'Total value (LKR) of deals won in the period.',
    fetch: async (w) => withLeads(await prisma.salesDeal.findMany({ where: { status: 'Won', closedAt: { gte: w.from, lt: w.to } }, select: { id: true, ownerUserId: true, leadId: true, closedAt: true, value: true } }),
      (d, l) => ({ key: `d${d.id}`, userId: d.ownerUserId, at: d.closedAt!, value: Number(d.value), leadId: d.leadId, campaignId: l?.campaignId ?? null })),
  },
  {
    key: 'finance.payments', label: 'Payments received', unit: 'currency', aggregation: 'sum',
    description: 'Customer receipts (not voided) dated in the period, credited to the client’s account manager.',
    fetch: async (w) => (await prisma.receipt.findMany({ where: { receivedDate: { gte: dateOnly(w.start), lte: dateOnly(w.end) }, voidJournalId: null }, select: { id: true, amount: true, receivedDate: true, invoice: { select: { client: { select: { accountManagerId: true, sourceLeadId: true } } } } } }))
      .map((r) => ({ key: `rc${r.id}`, userId: r.invoice.client.accountManagerId, at: r.receivedDate, value: Number(r.amount), leadId: r.invoice.client.sourceLeadId, campaignId: null })),
  },
  // ------------------------------------------------------------ digital marketing
  {
    key: 'marketing.inbound', label: 'Inbound enquiries generated', unit: 'count', aggregation: 'count',
    description: 'Inbound leads (Meta lead forms, campaign intake and other inbound sources) created in the period.',
    fetch: async (w) => (await prisma.lead.findMany({ where: { createdAt: { gte: w.from, lt: w.to }, researchId: null, OR: [{ salesTrack: 'inbound' }, { metaLeadId: { not: null } }, { campaignId: { not: null }, salesTrack: null }] }, select: { id: true, ownerId: true, createdAt: true, campaignId: true } }))
      .map((l) => ({ key: `l${l.id}`, userId: l.ownerId, at: l.createdAt, value: 1, leadId: l.id, campaignId: l.campaignId })),
  },
  {
    key: 'marketing.campaign_leads', label: 'Campaign leads generated', unit: 'count', aggregation: 'count',
    description: 'Leads created in the period that belong to a sales campaign.',
    fetch: async (w) => (await prisma.lead.findMany({ where: { createdAt: { gte: w.from, lt: w.to }, campaignId: { not: null } }, select: { id: true, ownerId: true, createdAt: true, campaignId: true } }))
      .map((l) => ({ key: `l${l.id}`, userId: l.ownerId, at: l.createdAt, value: 1, leadId: l.id, campaignId: l.campaignId })),
  },
  {
    key: 'marketing.qualified', label: 'Qualified marketing leads', unit: 'count', aggregation: 'count',
    description: 'Distinct campaign leads that became Qualified / Interested in the period.',
    fetch: async (w) => {
      const moves = await stageMoves(w, ['interested', 'requirements'], ['Qualified'], 'Interested');
      return (await withLeads(moves, (e, l) => ({ key: `lead${e.leadId}`, userId: e.userId, at: e.at, value: 1, leadId: e.leadId, campaignId: l?.campaignId ?? null }))).filter((e) => e.campaignId);
    },
  },
  {
    key: 'marketing.conversions', label: 'Campaign conversions', unit: 'count', aggregation: 'count',
    description: 'Distinct campaign leads with a won deal in the period.',
    fetch: async (w) => (await withLeads(await prisma.salesDeal.findMany({ where: { status: 'Won', closedAt: { gte: w.from, lt: w.to }, leadId: { not: null } }, select: { ownerUserId: true, leadId: true, closedAt: true } }),
      (d, l) => ({ key: `lead${d.leadId}`, userId: d.ownerUserId, at: d.closedAt!, value: 1, leadId: d.leadId, campaignId: l?.campaignId ?? null }))).filter((e) => e.campaignId),
  },
];

export const SOURCE_BY_KEY = new Map(SOURCES.map((s) => [s.key, s]));

/** Per-request cache: every target sharing a source and window reuses one query. */
export class SourceCache {
  private cache = new Map<string, Promise<MetricEvent[]>>();
  events(source: string, start: string, end: string): Promise<MetricEvent[]> {
    const def = SOURCE_BY_KEY.get(source);
    if (!def) return Promise.resolve([]);
    const k = `${source}|${start}|${end}`;
    let p = this.cache.get(k);
    if (!p) { p = def.fetch(metricWindow(start, end)); this.cache.set(k, p); }
    return p;
  }
}

/** Distinct-key aggregation (see aggregateEvents in @dulan/domain). */
export const aggregate = (events: MetricEvent[], userIds: Set<number> | null, campaignId: number | null, mode: 'count' | 'sum') => aggregateEvents(events, userIds, campaignId, mode);
