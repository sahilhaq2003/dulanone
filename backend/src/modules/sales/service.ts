/**
 * Lead lifecycle: duplicate detection, assignment, call evidence, stage
 * changes, first contacts, wins and losses. Every router that changes a lead's
 * stage or owner goes through here, so a rule cannot be bypassed from another
 * screen and each business event is recorded exactly once.
 */
import {
  BusinessFacts, CallFacts, CallingFormData, compareBusinesses, DEFAULT_STAGE_LIMITS, DayMode, domainKey, emailKey, firstContactIssues, followUpIssues, secondFollowUpIssues, Issue, lostIssues, LostFacts, MAIN_STAGES,
  MatchStrength, nameKey, nextStages, phoneKey, REFERENCE_PREFIXES, researchIssues, stringList, urlKey, WON_CRITERIA, WonCriterion, callingFormIssues,
} from '@dulan/domain';
import { prisma, Prisma, Tx, AppError, badRequest, conflict, forbidden, notFound, unprocessable, dateOnly, logger } from '../../lib/core.js';
import { activity, audit, getSetting, nextNumber, notify, queueEmail } from '../../lib/services.js';
import { AuthUser, can, scope } from '../../middleware/auth.js';
import { env } from '../../config/env.js';
import { todayLocal, userNames } from '../campaigns/service.js';
import { notifyNewFollowUp, notifyOwnerChange } from '../leads/service.js';

type Db = Tx | typeof prisma;
export const TX_OPTIONS = { maxWait: 10_000, timeout: 30_000 };
const json = (v: unknown) => v as Prisma.InputJsonValue;

/** One readable message, plus every problem for the form to mark. */
export const rejectIssues = (issues: Issue[], code = 'INCOMPLETE'): void => {
  if (issues.length) throw new AppError(422, code, issues.map((i) => i.message).join(' '), { issues });
};

// ------------------------------------------------------------------ settings
export interface SalesSettings { limits: Record<string, number>; dayMode: DayMode; minCallSeconds: number; requiredAttempts: number; wonCriterion: WonCriterion; lostRecipients: number[] }
export const SALES_SETTING_KEYS = { dayMode: 'sales.stageLimit.mode', minCallSeconds: 'sales.calls.minSeconds', requiredAttempts: 'sales.lost.requiredAttempts', wonCriterion: 'sales.wonCriterion', lostRecipients: 'sales.lostEmail.userIds' } as const;
export const stageLimitKey = (k: string) => `sales.stageLimit.${k}`;
export async function salesSettings(db: Db = prisma): Promise<SalesSettings> {
  const num = async (key: string, fallback: number) => { const n = Number(await getSetting(key, String(fallback), db)); return Number.isFinite(n) && n >= 0 ? n : fallback; };
  const limits: Record<string, number> = {};
  for (const [k, d] of Object.entries(DEFAULT_STAGE_LIMITS)) limits[k] = await num(stageLimitKey(k), d);
  const won = await getSetting(SALES_SETTING_KEYS.wonCriterion, 'deal_confirmed', db);
  return {
    limits, dayMode: (await getSetting(SALES_SETTING_KEYS.dayMode, 'calendar', db)) === 'working' ? 'working' : 'calendar',
    minCallSeconds: await num(SALES_SETTING_KEYS.minCallSeconds, 0), requiredAttempts: await num(SALES_SETTING_KEYS.requiredAttempts, 3),
    wonCriterion: (WON_CRITERIA as readonly string[]).includes(won) ? (won as WonCriterion) : 'deal_confirmed',
    lostRecipients: (await getSetting(SALES_SETTING_KEYS.lostRecipients, '', db)).split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0),
  };
}

// ------------------------------------------------------------------ duplicates
export interface DuplicateMatch { kind: 'research' | 'lead' | 'client'; id: number; referenceNo: string; name: string; location: string | null; owner: string | null; status: string; strength: MatchStrength; reasons: string[]; leadId: number | null }
export const researchKeys = (r: BusinessFacts) => ({
  nameKey: nameKey(r.name), phoneKey: phoneKey(r.phone), whatsappKey: phoneKey(r.whatsapp), emailKey: emailKey(r.email), domainKey: domainKey(r.website),
  urlKeys: (r.sourceUrls ?? []).map(urlKey).filter(Boolean).join('\n') || null,
});
const likeEscape = (s: string) => s.replace(/[\\%_]/g, '\\$&');

/**
 * Looks for the same business in research records, pipeline and historical
 * leads, and customers. The database narrows the candidates; compareBusinesses
 * decides, so the strength of a match is the same everywhere.
 */
export async function businessDuplicates(b: BusinessFacts, opts: { researchId?: number; leadId?: number } = {}, db: Db = prisma): Promise<DuplicateMatch[]> {
  const k = researchKeys(b);
  const phones = [...new Set([k.phoneKey, k.whatsappKey].filter((x): x is string => !!x))];
  const word = (k.nameKey ?? '').split(' ').sort((x, y) => y.length - x.length)[0] ?? '';
  const urls = k.urlKeys?.split('\n') ?? [];
  const researchOr: Prisma.LeadResearchWhereInput[] = [];
  if (phones.length) researchOr.push({ phoneKey: { in: phones } }, { whatsappKey: { in: phones } });
  if (k.emailKey) researchOr.push({ emailKey: k.emailKey });
  if (k.domainKey) researchOr.push({ domainKey: k.domainKey });
  if (k.nameKey) researchOr.push({ nameKey: k.nameKey });
  for (const u of urls) researchOr.push({ urlKeys: { contains: u } });

  const leadIds = new Set<number>(), clientIds = new Set<number>();
  const collect = (set: Set<number>, rows: { id: number | bigint }[]) => rows.forEach((r) => set.add(Number(r.id)));
  if (phones.length) {
    const list = Prisma.join(phones);
    collect(leadIds, await db.$queryRaw`SELECT id FROM leads WHERE (phone IS NOT NULL AND RIGHT(REGEXP_REPLACE(phone, '[^0-9]', ''), 9) IN (${list})) OR RIGHT(REGEXP_REPLACE(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(intakeData, '$.whatsapp')), ''), '[^0-9]', ''), 9) IN (${list}) LIMIT 50`);
    collect(clientIds, await db.$queryRaw`SELECT id FROM clients WHERE RIGHT(REGEXP_REPLACE(COALESCE(phone, ''), '[^0-9]', ''), 9) IN (${list}) OR RIGHT(REGEXP_REPLACE(COALESCE(phone2, ''), '[^0-9]', ''), 9) IN (${list}) LIMIT 50`);
  }
  if (k.domainKey) {
    const like = `%${likeEscape(k.domainKey)}%`;
    collect(leadIds, await db.$queryRaw`SELECT id FROM leads WHERE JSON_UNQUOTE(JSON_EXTRACT(intakeData, '$.website')) LIKE ${like} LIMIT 50`);
    collect(clientIds, await db.$queryRaw`SELECT id FROM clients WHERE website LIKE ${like} LIMIT 50`);
  }
  if (k.emailKey) {
    collect(leadIds, await db.lead.findMany({ where: { email: k.emailKey }, select: { id: true }, take: 50 }));
    collect(clientIds, await db.client.findMany({ where: { OR: [{ email: k.emailKey }, { billingEmail: k.emailKey }] }, select: { id: true }, take: 50 }));
  }
  if (word) {
    collect(leadIds, await db.lead.findMany({ where: { name: { contains: word } }, select: { id: true }, orderBy: { id: 'desc' }, take: 300 }));
    collect(clientIds, await db.client.findMany({ where: { name: { contains: word } }, select: { id: true }, orderBy: { id: 'desc' }, take: 300 }));
  }
  const [research, leads, clients] = await Promise.all([
    researchOr.length ? db.leadResearch.findMany({ where: { AND: [{ status: { not: 'Draft' } }, { OR: researchOr }], ...(opts.researchId ? { id: { not: opts.researchId } } : {}) }, select: { id: true, referenceNo: true, companyName: true, phone: true, whatsapp: true, email: true, website: true, city: true, address: true, sourceUrls: true, researcherId: true, linkedLeadId: true, lead: { select: { id: true } } }, take: 50 }) : [],
    leadIds.size ? db.lead.findMany({ where: { id: { in: [...leadIds] } }, select: { id: true, referenceNo: true, name: true, phone: true, email: true, intakeData: true, ownerId: true, researchId: true, stage: { select: { name: true } }, research: { select: { city: true, address: true, website: true, whatsapp: true } } } }) : [],
    clientIds.size ? db.client.findMany({ where: { id: { in: [...clientIds] } }, select: { id: true, referenceNo: true, name: true, phone: true, phone2: true, email: true, website: true, address: true, status: true, accountManagerId: true } }) : [],
  ]);
  const names = await userNames([...research.map((r) => r.researcherId), ...leads.map((l) => l.ownerId), ...clients.map((c) => c.accountManagerId)]);
  const out: DuplicateMatch[] = [];
  for (const r of research) {
    const m = compareBusinesses(b, { ...r, name: r.companyName, sourceUrls: stringList(r.sourceUrls) });
    if (m) out.push({ kind: 'research', id: r.id, referenceNo: r.referenceNo, name: r.companyName, location: r.city ?? r.address, owner: names[r.researcherId] ?? null, status: 'Lead research', ...m, leadId: r.lead?.id ?? r.linkedLeadId });
  }
  const shownLeads = new Set(out.map((m) => m.leadId));
  for (const l of leads) {
    if (l.id === opts.leadId || shownLeads.has(l.id) || (opts.researchId && l.researchId === opts.researchId)) continue;
    const i = (l.intakeData ?? {}) as Record<string, string>;
    const m = compareBusinesses(b, { name: l.name, phone: l.phone, whatsapp: i.whatsapp ?? l.research?.whatsapp, email: l.email, website: i.website ?? l.research?.website, city: l.research?.city ?? i.city, address: l.research?.address ?? i.address });
    if (m) out.push({ kind: 'lead', id: l.id, referenceNo: l.referenceNo, name: l.name, location: l.research?.city ?? i.city ?? i.address ?? null, owner: l.ownerId ? names[l.ownerId] ?? null : null, status: l.stage.name, ...m, leadId: l.id });
  }
  for (const c of clients) {
    const m = compareBusinesses(b, { name: c.name, phone: c.phone, whatsapp: c.phone2, email: c.email, website: c.website, address: c.address });
    if (m) out.push({ kind: 'client', id: c.id, referenceNo: c.referenceNo, name: c.name, location: c.address, owner: c.accountManagerId ? names[c.accountManagerId] ?? null : null, status: `Customer (${c.status})`, ...m, leadId: null });
  }
  return out.sort((a, z) => Number(z.strength === 'confirmed') - Number(a.strength === 'confirmed')).slice(0, 20);
}

// ------------------------------------------------------------------ stage changes
const LEAD_FOR_UPDATE = { stage: true, campaign: { select: { name: true } }, industry: { select: { name: true } }, research: { select: { industry: true } } } satisfies Prisma.LeadInclude;
export type LockedLead = Prisma.LeadGetPayload<{ include: typeof LEAD_FOR_UPDATE }>;
/** Locks the lead row first: two people (or a double click) act one after the other on fresh data. */
export async function lockLead(tx: Tx, id: number): Promise<LockedLead> {
  await tx.$queryRaw`SELECT id FROM leads WHERE id = ${id} FOR UPDATE`;
  const lead = await tx.lead.findUnique({ where: { id }, include: LEAD_FOR_UPDATE });
  if (!lead) throw notFound('Lead not found.');
  return lead;
}
const industryOf = (l: LockedLead) => l.industry?.name ?? l.research?.industry ?? l.businessType ?? null;

interface StageRef { id: number; key: string; name: string; isWon: boolean; isLost: boolean }
export async function stageByKey(db: Db, key: string): Promise<StageRef> {
  const s = await db.pipelineStage.findUnique({ where: { key } });
  if (!s) throw badRequest(`The pipeline stage “${key}” does not exist. Run the database seed.`);
  return s;
}

/**
 * Writes the stage history and restarts the stage timer. The caller has set
 * (or is setting) the stage itself. Does nothing when the stage is unchanged,
 * so repeated requests add no history.
 */
export async function recordStageChange(tx: Tx, p: { leadId: number; from: number | null; to: number; userId: number | null; source: string; reason?: string | null; at?: Date }): Promise<boolean> {
  if (p.from === p.to) return false;
  const at = p.at ?? new Date();
  const stages = new Map((await tx.pipelineStage.findMany({ where: { id: { in: [p.from ?? 0, p.to] } } })).map((s) => [s.id, s]));
  const from = p.from ? stages.get(p.from) : undefined, to = stages.get(p.to)!;
  const lead = await tx.lead.update({ where: { id: p.leadId }, data: { stageEnteredAt: at }, include: LEAD_FOR_UPDATE });
  await tx.leadStageHistory.create({ data: { leadId: p.leadId, fromKey: from?.key ?? null, toKey: to.key, userId: p.userId, ownerId: lead.ownerId, source: p.source, reason: p.reason || null, enteredAt: at } });
  if (from?.isLost && !to.isLost) await tx.lead.update({ where: { id: p.leadId }, data: { lostCategory: null, lostDetails: Prisma.DbNull } });
  if (from?.isLost && !to.isLost) await tx.leadLostEvent.updateMany({ where: { leadId: p.leadId, reopenedAt: null }, data: { reopenedAt: at } });
  if (to.isLost && !from?.isLost) await recordLost(tx, lead, { userId: p.userId, fromKey: from?.key ?? 'new', at });
  if (to.isWon || to.isLost) await closeFollowUps(tx, p.leadId, 'cancelled', p.userId, `Lead ${to.isWon ? 'won' : 'lost'}`);
  return true;
}

/** First history entry and assignment of a lead created outside research (sales form, campaign, import). */
export async function startLead(tx: Tx, lead: { id: number; stageId: number; ownerId: number | null }, userId: number | null, source: string): Promise<void> {
  const at = new Date();
  const stage = await tx.pipelineStage.findUniqueOrThrow({ where: { id: lead.stageId }, select: { key: true } });
  await tx.leadStageHistory.create({ data: { leadId: lead.id, toKey: stage.key, userId, ownerId: lead.ownerId, source, enteredAt: at } });
  await tx.lead.update({ where: { id: lead.id }, data: { stageEnteredAt: lead.ownerId ? at : null, assignedById: lead.ownerId ? userId : null } });
  if (lead.ownerId) await tx.leadAssignment.create({ data: { leadId: lead.id, toUserId: lead.ownerId, byUserId: userId, assignedAt: at } });
}

/** A lead that was already contacted returns to Contacted, never to New, so no second "new contact" is possible. */
export async function reopenStage(db: Db, lead: { id: number; legacyContact: boolean }): Promise<StageRef> {
  const contacted = lead.legacyContact || !!(await db.leadContactEvent.findFirst({ where: { leadId: lead.id, voidedAt: null }, select: { id: true } }));
  return stageByKey(db, contacted ? 'contacted' : 'new');
}

// ------------------------------------------------------------------ follow-up history
export async function closeFollowUps(tx: Tx, leadId: number, status: 'completed' | 'cancelled' | 'rescheduled' | 'closed', userId: number | null, note?: string | null, callId?: number | null): Promise<void> {
  await tx.leadFollowUp.updateMany({ where: { leadId, status: 'pending' }, data: { status, closedAt: new Date(), closedById: userId, note: note ?? undefined, callId: callId ?? undefined } });
}
/** Keeps one pending entry equal to leads.nextFollowUpAt. Leads in New wait for a first contact, not a follow-up. */
export async function syncFollowUp(tx: Tx, leadId: number, userId: number | null = null): Promise<void> {
  const lead = await tx.lead.findUnique({ where: { id: leadId }, select: { nextFollowUpAt: true, followUpStatus: true, ownerId: true, archived: true, stage: { select: { key: true, isWon: true, isLost: true } } } });
  if (!lead) return;
  const at = lead.stage.key === 'new' || lead.stage.isWon || lead.stage.isLost || lead.archived ? null : lead.nextFollowUpAt;
  const open = await tx.leadFollowUp.findFirst({ where: { leadId, status: 'pending' }, orderBy: { id: 'desc' } });
  if (open && at && open.dueAt.getTime() === at.getTime()) {
    if (open.userId !== lead.ownerId) await tx.leadFollowUp.update({ where: { id: open.id }, data: { userId: lead.ownerId } });
    return;
  }
  if (open) await closeFollowUps(tx, leadId, at ? 'rescheduled' : lead.followUpStatus === 'completed' ? 'closed' : 'cancelled', userId);
  if (at) await tx.leadFollowUp.create({ data: { leadId, userId: lead.ownerId, dueAt: at } });
}
/** Picks up follow-up dates changed on other screens (campaigns, meetings, emails, the generic form). */
export async function reconcileFollowUps(): Promise<number> {
  const rows = await prisma.$queryRaw<{ id: number }[]>`
    SELECT l.id FROM leads l JOIN pipeline_stages s ON s.id = l.stageId
    LEFT JOIN lead_follow_ups f ON f.leadId = l.id AND f.status = 'pending'
    WHERE (f.id IS NULL AND l.nextFollowUpAt IS NOT NULL AND l.archived = 0 AND s.\`key\` <> 'new' AND s.isWon = 0 AND s.isLost = 0)
       OR (f.id IS NOT NULL AND (l.nextFollowUpAt IS NULL OR l.nextFollowUpAt <> f.dueAt OR NOT (f.userId <=> l.ownerId) OR l.archived = 1 OR s.\`key\` = 'new' OR s.isWon = 1 OR s.isLost = 1))
    LIMIT 2000`;
  for (const r of rows) await prisma.$transaction(async (tx) => { await lockLead(tx, Number(r.id)); await syncFollowUp(tx, Number(r.id)); });
  return rows.length;
}

// ------------------------------------------------------------------ assignment
export async function salesperson(id: number): Promise<{ id: number; name: string }> {
  const owner = await prisma.user.findFirst({ where: { id, active: true, kind: 'STAFF' }, select: { id: true, name: true, role: { select: { permissions: { select: { permission: true } } } } } });
  if (!owner) throw badRequest('Choose an active employee.');
  const perms = owner.role.permissions.map((p) => p.permission);
  if (!perms.some((p) => ['*', 'leads.view', 'sales.leads.view_all', 'sales.leads.view_employee'].includes(p)) || !perms.some((p) => ['*', 'leads.edit'].includes(p))) throw unprocessable(`${owner.name} cannot work on sales leads. Choose an employee with access to the Sales Pipeline.`);
  return { id: owner.id, name: owner.name };
}
export async function recordAssignment(tx: Tx, p: { leadId: number; from: number | null; to: number | null; by: number | null; reason?: string | null; bulk?: boolean }): Promise<void> {
  if (p.from === p.to) return;
  await tx.leadAssignment.create({ data: { leadId: p.leadId, fromUserId: p.from, toUserId: p.to, byUserId: p.by, reason: p.reason || null, bulk: !!p.bulk, assignedAt: new Date() } });
  const lead = await tx.lead.findUniqueOrThrow({ where: { id: p.leadId }, select: { stageEnteredAt: true } });
  // The New timer starts on the first assignment; a reassignment never restarts it.
  await tx.lead.update({ where: { id: p.leadId }, data: { assignedById: p.by, ...(!p.from || !lead.stageEnteredAt ? { stageEnteredAt: new Date() } : {}) } });
  await tx.leadFollowUp.updateMany({ where: { leadId: p.leadId, status: 'pending' }, data: { userId: p.to } });
}

/** What to tell the user when one lead of a request fails. An unexpected error is logged; each lead is its own transaction, so nothing of that lead was saved. */
export function leadFailure(e: unknown, name: string, about: object): AppError {
  if (e instanceof AppError) return e;
  logger.error({ err: e, ...about }, 'Lead assignment failed');
  return new AppError(500, 'ASSIGN_FAILED', `${name} could not be assigned because of a technical problem. Nothing was changed for this lead.`);
}
/** A TEXT column holds 65,535 bytes; old research can have several long notes that are joined into one. */
const fitText = (s: string) => { const b = Buffer.from(s); return b.length <= 65_000 ? s : `${b.subarray(0, 65_000).toString('utf8').replace(/\uFFFD+$/, '')}…`; };

export interface AssignInput { researchId: number; ownerId: number; reason?: string | null; bulk?: boolean }
export interface AssignResult { researchId: number; leadId: number; referenceNo: string; linked: boolean; repeated: boolean; name: string }
/**
 * Assigns one research lead: creates its pipeline lead in New (or links the
 * lead that already exists for this business). Repeating the request for the
 * same person returns the first result.
 */
export async function assignResearch(u: AuthUser, i: AssignInput, owner: { id: number; name: string }, ip?: string): Promise<AssignResult> {
  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM lead_research WHERE id = ${i.researchId} FOR UPDATE`;
    const r = await tx.leadResearch.findUnique({ where: { id: i.researchId }, include: { lead: { select: { id: true, referenceNo: true, ownerId: true } }, linkedLead: { select: { id: true, referenceNo: true, ownerId: true } } } });
    if (!r) throw notFound('Research lead not found.');
    if (r.status === 'Draft') throw unprocessable(`${r.companyName} is still a draft. Complete the research first.`);
    if (r.status !== 'Active') throw unprocessable(`${r.companyName} was rejected under the former approval process and cannot be assigned.`);
    const current = r.lead ?? r.linkedLead;
    if (current?.ownerId) {
      if (current.ownerId === owner.id) return { researchId: r.id, leadId: current.id, referenceNo: current.referenceNo, linked: false, repeated: true, name: r.companyName };
      throw new AppError(409, 'ALREADY_ASSIGNED', `${r.companyName} is already assigned. Use Reassign to change the salesperson.`);
    }
    // Older research was saved before duplicates were checked, so look once more unless someone authorised a separate record.
    const match = current ? null : r.duplicateById ? null : (await businessDuplicates({ name: r.companyName, phone: r.phone, whatsapp: r.whatsapp, email: r.email, website: r.website, city: r.city, address: r.address, sourceUrls: stringList(r.sourceUrls) }, { researchId: r.id }, tx)).find((m) => m.strength === 'confirmed' && m.leadId);
    const existingId = current?.id ?? match?.leadId ?? null;
    const now = new Date();
    let leadId: number, referenceNo: string;
    if (existingId) {
      const lead = await lockLead(tx, existingId);
      if (lead.ownerId && lead.ownerId !== owner.id) throw new AppError(409, 'ALREADY_ASSIGNED', `${r.companyName} already exists as ${lead.referenceNo} with another salesperson. Use Reassign on that lead.`);
      if (lead.stage.isWon) throw unprocessable(`${r.companyName} is already a won customer (${lead.referenceNo}).`);
      const intake = (lead.intakeData ?? {}) as Record<string, unknown>;
      // Research fills the gaps; details, stage and history already on the lead are kept.
      await tx.lead.update({ where: { id: lead.id }, data: { ownerId: owner.id, archived: false, ...(lead.ownerId ? {} : { assignedAt: now }), ...(lead.researchId ? {} : { researchId: r.id }), priority: lead.priority ?? r.priority, campaignId: lead.campaignId ?? r.campaignId, contactPerson: lead.contactPerson ?? r.contactPerson, phone: lead.phone ?? r.phone, email: lead.email ?? r.email, intakeData: json({ ...leadIntake(r), ...intake }) } });
      if (lead.researchId && lead.researchId !== r.id) await tx.leadResearch.update({ where: { id: r.id }, data: { linkedLeadId: lead.id } });
      if (lead.stage.isLost) { const to = await reopenStage(tx, lead); await tx.lead.update({ where: { id: lead.id }, data: { stageId: to.id, lostAt: null } }); await recordStageChange(tx, { leadId: lead.id, from: lead.stageId, to: to.id, userId: u.id, source: 'assignment', reason: 'Researched and assigned again' }); }
      await recordAssignment(tx, { leadId: lead.id, from: lead.ownerId, to: owner.id, by: u.id, reason: i.reason, bulk: i.bulk });
      await activity(tx, 'lead', lead.id, u.id, `Research ${r.referenceNo} linked to this existing lead (no duplicate created). Assigned to ${owner.name}.`, 'assignment', { from: lead.ownerId, to: owner.id });
      leadId = lead.id; referenceNo = lead.referenceNo;
    } else {
      const stage = await stageByKey(tx, 'new');
      const industry = r.industry ? await tx.industry.findFirst({ where: { name: r.industry }, select: { id: true } }) : null;
      const client = (await businessDuplicates({ name: r.companyName, phone: r.phone, whatsapp: r.whatsapp, email: r.email, website: r.website }, { researchId: r.id }, tx)).find((m) => m.kind === 'client' && m.strength === 'confirmed');
      const lead = await tx.lead.create({ data: {
        referenceNo: await nextNumber(tx, 'lead', REFERENCE_PREFIXES.lead), name: r.companyName, contactPerson: r.contactPerson, jobTitle: r.designation, phone: r.phone ?? r.whatsapp, email: r.email, businessType: r.businessType ?? r.industry, industryId: industry?.id ?? null,
        source: 'Lead research', salesTrack: 'outbound', commMethod: 'outbound', campaignId: r.campaignId, campaignStatus: r.campaignId ? 'New' : null, stageId: stage.id, stageEnteredAt: now, ownerId: owner.id, assignedAt: now, assignedById: u.id, createdById: r.researcherId, priority: r.priority, winProbability: 10, researchId: r.id,
        selectedServices: r.services ?? undefined, screeningNotes: r.researchNotes ?? (fitText([r.description, r.problems, r.findings].filter(Boolean).join('\n\n')) || null), clientId: client?.id ?? null, intakeData: json(leadIntake(r)),
      } });
      await tx.leadStageHistory.create({ data: { leadId: lead.id, toKey: 'new', userId: u.id, ownerId: owner.id, source: 'assignment', enteredAt: now } });
      await tx.leadAssignment.create({ data: { leadId: lead.id, toUserId: owner.id, byUserId: u.id, bulk: !!i.bulk, reason: i.reason || null, assignedAt: now } });
      await activity(tx, 'lead', lead.id, u.id, `Lead created from research ${r.referenceNo} and assigned to ${owner.name}${i.bulk ? ' (bulk assignment)' : ''}.`, 'assignment', { from: null, to: owner.id });
      leadId = lead.id; referenceNo = lead.referenceNo;
    }
    // One shared history: earlier emails and messages from research belong to the lead too.
    await tx.leadEmailActivity.updateMany({ where: { researchId: r.id, leadId: null }, data: { leadId } });
    await tx.leadCommunication.updateMany({ where: { researchId: r.id, leadId: null }, data: { leadId } });
    await tx.leadResearch.update({ where: { id: r.id }, data: { assignedToId: owner.id } });
    await audit(tx, u.id, 'research.assigned', 'lead_research', r.id, { leadId, from: null, to: owner.id, bulk: !!i.bulk, linked: !!existingId, reason: i.reason }, ip);
    return { researchId: r.id, leadId, referenceNo, linked: !!existingId, repeated: false, name: r.companyName };
  }, TX_OPTIONS);
  return result;
}
type ResearchRow = Prisma.LeadResearchGetPayload<object>;
const leadIntake = (r: ResearchRow) => Object.fromEntries(Object.entries({ researchRef: r.referenceNo, industry: r.industry, city: r.city, district: r.district, address: r.address, whatsapp: r.whatsapp, website: r.website, facebook: r.facebook, instagram: r.instagram, linkedin: r.linkedin, services: stringList(r.services).join(', ') }).filter(([, v]) => v)) as Record<string, string>;

/** Changes the salesperson and nothing else: stage, timer, history, calling form and scheduled work stay as they are. */
export async function reassignLead(u: AuthUser, leadId: number, owner: { id: number; name: string }, o: { reason: string; bulk?: boolean; commMethod?: 'email' | 'outbound' }, ip?: string): Promise<{ lead: { id: number; name: string }; from: number | null; changed: boolean }> {
  return prisma.$transaction(async (tx) => {
    const lead = await lockLead(tx, leadId);
    const ownerChanged = lead.ownerId !== owner.id, methodChanged = !!o.commMethod && o.commMethod !== lead.commMethod;
    if (!ownerChanged && !methodChanged) return { lead, from: lead.ownerId, changed: false };
    const names = await userNames([lead.ownerId]);
    await tx.lead.update({ where: { id: lead.id }, data: { ownerId: owner.id, ...(ownerChanged ? { assignedAt: new Date() } : {}), ...(o.commMethod ? { commMethod: o.commMethod, salesTrack: o.commMethod === 'outbound' ? 'outbound' : 'inbound' } : {}) } });
    if (ownerChanged) {
      await recordAssignment(tx, { leadId: lead.id, from: lead.ownerId, to: owner.id, by: u.id, reason: o.reason, bulk: o.bulk });
      if (lead.ownerId) {
        await tx.trialEnrollment.updateMany({ where: { leadId: lead.id, salesOwnerId: lead.ownerId }, data: { salesOwnerId: owner.id } });
        await tx.meeting.updateMany({ where: { leadId: lead.id, organizerId: lead.ownerId, startAt: { gte: new Date() } }, data: { organizerId: owner.id } });
      }
    }
    await activity(tx, 'lead', lead.id, u.id, `Reassigned ${lead.ownerId ? names[lead.ownerId] : 'unassigned'} → ${owner.name}${o.bulk ? ' (bulk reassignment)' : ''}: ${o.reason}`, 'assignment', { from: lead.ownerId, to: owner.id });
    await audit(tx, u.id, 'leads.reassigned', 'leads', lead.id, { from: lead.ownerId, to: owner.id, fromMethod: lead.commMethod, toMethod: o.commMethod ?? lead.commMethod, reason: o.reason, bulk: !!o.bulk }, ip);
    return { lead, from: lead.ownerId, changed: ownerChanged };
  }, TX_OPTIONS);
}
/** One message per person for a bulk action instead of one per lead. */
export async function notifyAssignments(u: AuthUser, owner: { id: number; name: string }, done: { id: number; name: string; from: number | null }[], detail: string): Promise<void> {
  if (!done.length) return;
  if (done.length === 1) { await notifyOwnerChange(done[0]!, done[0]!.from, owner.id, u, detail); return; }
  const list = (rows: typeof done) => `${rows.slice(0, 5).map((d) => d.name).join(', ')}${rows.length > 5 ? ` and ${rows.length - 5} more` : ''}.`;
  if (owner.id !== u.id) await notify({ userIds: [owner.id], type: 'lead.assigned', title: `${done.length} leads assigned to you`, body: `${list(done)}${detail ? ` ${detail}` : ''}`, entityType: 'lead', link: '/sales/pipeline' });
  const previous = new Map<number, typeof done>();
  for (const d of done) if (d.from && d.from !== owner.id && d.from !== u.id) previous.set(d.from, [...(previous.get(d.from) ?? []), d]);
  for (const [id, rows] of previous) await notify({ userIds: [id], type: 'lead.reassigned', title: `${rows.length} of your leads were reassigned to ${owner.name}`, body: list(rows), entityType: 'lead' });
}

// ------------------------------------------------------------------ calls and evidence
const FOLLOW_UP_PURPOSE = 'follow_up';
export async function screenshotIds(db: Db, callIds: number[]): Promise<Set<number>> {
  if (!callIds.length) return new Set();
  return new Set((await db.fileObject.findMany({ where: { entityType: 'sales_call', entityId: { in: callIds }, mime: { startsWith: 'image/' }, deletedAt: null }, select: { entityId: true } })).map((f) => f.entityId!));
}
/** Evidence of a call that counts (first contact or completed follow-up) cannot be removed. */
export async function callEvidenceLocked(callId: number): Promise<boolean> {
  return !!(await prisma.salesCall.findFirst({ where: { id: callId, voidedAt: null, validatedAt: { not: null } }, select: { id: true } }));
}
type CallRow = Prisma.SalesCallGetPayload<object>;
export const callFacts = (c: CallRow, hasScreenshot: boolean): CallFacts => ({
  outcome: c.outcome, durationSeconds: c.durationSeconds ?? (c.duration ? c.duration * 60 : null), hasScreenshot, customerResponse: c.customerResponse, meetingStatus: c.meetingStatus, noMeetingReason: c.noMeetingReason,
  nextAction: c.nextAction, nextFollowUpDate: c.followUpDate?.toISOString().slice(0, 10) ?? null, packageStatus: c.packageStatus, objections: c.objections,
});

/**
 * Re-checks a follow-up call after it is saved and after its screenshot is
 * uploaded. Once complete it closes the scheduled follow-up it was made for and
 * is counted once; it never becomes a new contact.
 */
export async function validateFollowUpCall(tx: Tx, callId: number): Promise<Issue[]> {
  const call = await tx.salesCall.findUnique({ where: { id: callId } });
  if (!call?.leadId || call.purpose !== FOLLOW_UP_PURPOSE || call.voidedAt || call.validatedAt) return [];
  const s = await salesSettings(tx);
  const issues = followUpIssues(callFacts(call, (await screenshotIds(tx, [call.id])).has(call.id)), s.minCallSeconds);
  if (issues.length) return issues;
  const lead = await lockLead(tx, call.leadId);
  const claimed = await tx.salesCall.updateMany({ where: { id: call.id, validatedAt: null }, data: { validatedAt: new Date() } });
  if (!claimed.count) return [];
  const open = await tx.leadFollowUp.findFirst({ where: { leadId: lead.id, status: 'pending', createdAt: { lte: call.createdAt } } });
  if (open) await closeFollowUps(tx, lead.id, 'completed', call.userId, null, call.id);
  if (!lead.stage.isWon && !lead.stage.isLost && call.followUpDate) {
    await tx.lead.update({ where: { id: lead.id }, data: { nextFollowUpAt: call.followUpDate, lastFollowUpAt: lead.nextFollowUpAt ?? undefined, followUpStatus: 'completed', followUpClosedAt: new Date(), followUpClosedById: call.userId } });
    await syncFollowUp(tx, lead.id, call.userId);
  }
  return [];
}

export interface CallInput {
  callAt: Date; outcome: string; durationSeconds: number; contactNumber?: string | null; contactPerson?: string | null; customerResponse?: string | null; requirements?: string | null; objections?: string | null; followUpDate?: string | null; remarks?: string | null;
  recordingUrl?: string | null; recordingConfirmed?: boolean; meetingStatus?: string | null; noMeetingReason?: string | null; packageStatus?: string | null; nextAction?: string | null; requestKey?: string | null;
}
/** Every attempt is its own record; earlier calls are never overwritten. The stage does not change here. */
export async function recordCall(u: AuthUser, leadId: number, b: CallInput): Promise<CallRow & { issues: Issue[] }> {
  if (b.callAt.getTime() > Date.now() + 5 * 60_000) throw badRequest('The call time cannot be in the future.');
  const out = await prisma.$transaction(async (tx) => {
    const lead = await lockLead(tx, leadId);
    if (b.requestKey) {
      const same = await tx.salesCall.findFirst({ where: { leadId, userId: u.id, data: { path: '$.requestKey', equals: b.requestKey } } });
      if (same) return { ...same, issues: [] as Issue[], repeated: true, ownerId: lead.ownerId, name: lead.name };
    }
    const followDate = b.followUpDate ? dateOnly(b.followUpDate) : null;
    const purpose = lead.stage.key === 'new' ? 'first_contact' : lead.stage.isWon || lead.stage.isLost ? 'other' : FOLLOW_UP_PURPOSE;
    const row = await tx.salesCall.create({ data: {
      leadId, userId: u.id, callAt: b.callAt, duration: Math.ceil(b.durationSeconds / 60), durationSeconds: b.durationSeconds, outcome: b.outcome, contactNumber: b.contactNumber || lead.phone, contactPerson: b.contactPerson, customerResponse: b.customerResponse, requirements: b.requirements,
      objections: b.objections, followUpDate: followDate, remarks: b.remarks, recordingUrl: b.recordingUrl || null, recordingConfirmed: !!b.recordingConfirmed, notes: [b.customerResponse, b.remarks].filter(Boolean).join(' — ') || null,
      purpose, stageKey: lead.stage.key, meetingStatus: b.meetingStatus, noMeetingReason: b.noMeetingReason, packageStatus: b.packageStatus, nextAction: b.nextAction, data: b.requestKey ? { requestKey: b.requestKey } : undefined,
    } });
    const data: Prisma.LeadUpdateInput = {};
    // A call entered later must not replace the result of a more recent one.
    if (!lead.lastCallAt || lead.lastCallAt <= b.callAt) { data.lastCallAt = b.callAt; data.lastCallOutcome = b.outcome; }
    if (b.requirements?.trim()) data.requirements = [lead.requirements, `${b.callAt.toISOString().slice(0, 10)}: ${b.requirements}`].filter(Boolean).join('\n');
    // In New the date is simply the next attempt. Later, the follow-up moves on once its evidence is complete.
    if (followDate && purpose === 'first_contact') data.nextFollowUpAt = followDate;
    if (Object.keys(data).length) await tx.lead.update({ where: { id: lead.id }, data });
    const length = `${Math.floor(b.durationSeconds / 60)}:${String(b.durationSeconds % 60).padStart(2, '0')}`;
    await activity(tx, 'lead', lead.id, u.id, `Call (${length}) — ${b.outcome}${b.contactPerson ? ` with ${b.contactPerson}` : ''}${b.customerResponse ? `: ${b.customerResponse}` : ''}${b.objections ? ` · Objections: ${b.objections}` : ''}${b.nextAction ? ` · Next: ${b.nextAction}` : ''}${b.recordingConfirmed ? ' · Recording added to OneDrive' : ''}`, 'call', { salesCallId: row.id });
    await audit(tx, u.id, 'leads.call_logged', 'leads', lead.id, { callId: row.id, outcome: b.outcome, durationSeconds: b.durationSeconds, purpose });
    return { ...row, issues: [] as Issue[], repeated: false, ownerId: lead.ownerId, name: lead.name };
  }, TX_OPTIONS);
  if (!out.repeated && b.followUpDate) await notifyNewFollowUp({ id: leadId, name: out.name, ownerId: out.ownerId }, dateOnly(b.followUpDate), u.id);
  out.issues = await prisma.$transaction((tx) => validateFollowUpCall(tx, out.id), TX_OPTIONS);
  return out;
}

/** Calls are evidence: a mistake is marked void with a reason, never erased. */
export async function voidCall(u: AuthUser, leadId: number, callId: number, reason: string, ip?: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockLead(tx, leadId);
    const call = await tx.salesCall.findFirst({ where: { id: callId, leadId } });
    if (!call) throw notFound();
    if (call.voidedAt) return;
    const counted = !!call.validatedAt || !!(await tx.leadContactEvent.findFirst({ where: { callId, voidedAt: null } }));
    const manager = can(u, 'sales.corrections.manage') || can(u, 'sales.calls.review') || can(u, 'admin.delete');
    if (!manager && (call.userId !== u.id || counted)) throw forbidden(counted ? 'This call already counts toward a target. Ask a manager to correct it.' : 'Only the caller or a manager can remove this call record.');
    if (await tx.leadContactEvent.findFirst({ where: { callId, voidedAt: null } })) throw unprocessable('This call is the evidence for the first contact. Void that contact first.');
    await tx.salesCall.update({ where: { id: callId }, data: { voidedAt: new Date(), voidedById: u.id, voidReason: reason } });
    if (call.validatedAt) await tx.leadFollowUp.updateMany({ where: { callId }, data: { status: 'closed', callId: null, note: `Call voided: ${reason}` } });
    await activity(tx, 'lead', leadId, u.id, `Call record of ${call.callAt.toISOString().slice(0, 16).replace('T', ' ')} UTC (${call.outcome ?? '—'}) voided: ${reason}`, 'call');
    await audit(tx, u.id, 'leads.call_voided', 'leads', leadId, { callId, outcome: call.outcome, counted, reason }, ip);
  }, TX_OPTIONS);
}

// ------------------------------------------------------------------ calling form
export async function saveQualification(u: AuthUser, leadId: number, data: CallingFormData, ip?: string): Promise<{ issues: Issue[]; completedAt: Date | null }> {
  return prisma.$transaction(async (tx) => {
    const lead = await lockLead(tx, leadId);
    const before = await tx.leadQualification.findUnique({ where: { leadId } });
    const issues = callingFormIssues(data);
    // After the first contact the form is the record of that conversation: it may be improved, not emptied.
    if (before?.completedAt && issues.length) rejectIssues([{ field: 'form', message: 'The completed calling form cannot be made incomplete.' }, ...issues]);
    const completedAt = issues.length ? null : before?.completedAt ?? new Date();
    const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v != null && String(v).trim() !== ''));
    await tx.leadQualification.upsert({ where: { leadId }, create: { leadId, data: json(clean), completedAt, completedById: completedAt ? u.id : null, updatedById: u.id }, update: { data: json(clean), completedAt, completedById: before?.completedById ?? (completedAt ? u.id : null), updatedById: u.id } });
    const old = (before?.data ?? {}) as Record<string, unknown>;
    const changed = Object.fromEntries([...new Set([...Object.keys(old), ...Object.keys(clean)])].filter((k) => old[k] !== clean[k]).map((k) => [k, { from: old[k] ?? null, to: clean[k] ?? null }]));
    if (Object.keys(changed).length) await audit(tx, u.id, 'leads.calling_form', 'leads', leadId, { completed: !!completedAt, changed }, ip);
    if (completedAt && !before?.completedAt) await activity(tx, 'lead', lead.id, u.id, 'Customer calling form completed', 'qualification');
    return { issues, completedAt };
  }, TX_OPTIONS);
}

// ------------------------------------------------------------------ moving between stages
/** The call closest to complete in the current stage. Answered calls come first, so the message names what is missing from them and not that nobody answered. */
async function bestCall(tx: Tx, lead: LockedLead, test: (c: CallFacts) => Issue[]): Promise<{ call: CallRow; facts: CallFacts } | null> {
  const calls = await tx.salesCall.findMany({ where: { leadId: lead.id, voidedAt: null, stageKey: lead.stage.key, ...(lead.stageEnteredAt && lead.stage.key !== 'new' ? { createdAt: { gte: lead.stageEnteredAt } } : {}) }, orderBy: { callAt: 'desc' }, take: 50 });
  const shots = await screenshotIds(tx, calls.map((c) => c.id));
  const rows = calls.map((call) => ({ call, facts: callFacts(call, shots.has(call.id)) })).map((r) => ({ ...r, left: test(r.facts).length }));
  return rows.sort((a, b) => Number(a.left > 0) - Number(b.left > 0) || Number(b.facts.outcome === 'Answered') - Number(a.facts.outcome === 'Answered') || a.left - b.left || +b.call.callAt - +a.call.callAt)[0] ?? null;
}

/** Everything still missing for the next stages, for the checklist on the lead page. */
export async function stageReadiness(u: AuthUser, leadId: number): Promise<Record<string, Issue[]>> {
  return prisma.$transaction(async (tx) => {
    const lead = await tx.lead.findUniqueOrThrow({ where: { id: leadId }, include: LEAD_FOR_UPDATE });
    const out: Record<string, Issue[]> = {};
    for (const key of nextStages(lead.stage.key)) if (['contacted', 'follow_up_1', 'follow_up_2'].includes(key)) out[key] = (await evidenceFor(tx, u, lead, key)).issues;
    return out;
  });
}
async function evidenceFor(tx: Tx, u: AuthUser, lead: LockedLead, toKey: string): Promise<{ issues: Issue[]; call: CallRow | null }> {
  const s = await salesSettings(tx);
  if (toKey === 'contacted') {
    const form = await tx.leadQualification.findUnique({ where: { leadId: lead.id } });
    const check = (call: CallFacts | null) => firstContactIssues({ stageKey: lead.stage.key, ownerId: lead.ownerId, actorId: u.id, call, form: (form?.data ?? null) as CallingFormData | null, minSeconds: s.minCallSeconds });
    const best = await bestCall(tx, lead, check);
    // The person who made the call is the person credited.
    if (best && best.facts.outcome === 'Answered' && best.call.userId !== lead.ownerId) return { issues: [{ field: 'call', message: 'The answered call must be made by the assigned salesperson.' }], call: null };
    return { issues: check(best?.facts ?? null), call: best?.call ?? null };
  }
  const check = (c: CallFacts) => (toKey === 'follow_up_2' ? secondFollowUpIssues : followUpIssues)(c, s.minCallSeconds);
  const best = await bestCall(tx, lead, check);
  return best ? { issues: check(best.facts), call: best.call } : { issues: [{ field: 'call', message: 'Record the follow-up call first.' }], call: null };
}

export interface MoveInput extends LostFacts { toKey: string; note?: string | null; correction?: boolean; details?: Record<string, unknown> }
/** The only way a person changes a stage. Moving to the current stage does nothing. */
export async function moveStage(u: AuthUser, leadId: number, b: MoveInput, ip?: string): Promise<{ changed: boolean; stage: string; firstContact: boolean }> {
  const out = await prisma.$transaction(async (tx) => {
    const lead = await lockLead(tx, leadId);
    if (lead.stage.key === b.toKey) return { changed: false, stage: lead.stage.name, firstContact: false, lostEventId: null };
    const to = await stageByKey(tx, b.toKey);
    if (to.isWon) throw badRequest('Use “Convert won deal” so the client, project and billing are created together.');
    const allowed = (nextStages(lead.stage.key) as string[]).includes(to.key);
    let corrected = false;
    if (!allowed) {
      const canCorrect = can(u, 'sales.corrections.manage');
      if (!canCorrect) throw unprocessable(lead.stage.isWon || lead.stage.isLost ? 'This lead is closed. Ask a manager to reopen it.' : `A lead in ${lead.stage.name} cannot move to ${to.name}.`);
      if (!(MAIN_STAGES as readonly string[]).includes(to.key)) throw unprocessable(`${to.name} is set by its own process, not by hand.`);
      if (lead.stage.isWon) throw unprocessable('A won lead is corrected by voiding the win.');
      if (!b.correction || (b.note ?? '').trim().length < 5) throw unprocessable(`A lead in ${lead.stage.name} normally cannot move to ${to.name}. Record the reason to make an authorised correction.`);
      corrected = true;
    }
    const now = new Date();
    const data: Prisma.LeadUpdateInput = { stage: { connect: { id: to.id } } };
    let firstContact = false;
    if (to.isLost) {
      const s = await salesSettings(tx);
      rejectIssues(lostIssues(b, await tx.salesCall.count({ where: { leadId: lead.id, voidedAt: null } }), s.requiredAttempts), 'LOST_REASON');
      const form = ((await tx.leadQualification.findUnique({ where: { leadId: lead.id } }))?.data ?? {}) as Record<string, string>;
      const pick = (k: string) => form[k] ?? undefined;
      Object.assign(data, { lostCategory: b.lostCategory, lostReason: b.lostReason!.trim(), lostAt: dateOnly(todayLocal()), nextFollowUpAt: null, lostDetails: json({ ...b.details, packageAOffered: pick('packageAOffered'), packageAId: pick('packageAId'), packageAPrice: pick('packageAPrice'), packageAResponse: pick('packageAResponse'), packageBOffered: pick('packageBOffered'), packageBId: pick('packageBId'), packageBPrice: pick('packageBPrice'), packageBResponse: pick('packageBResponse'), budgetMainConcern: b.budgetMainConcern ?? pick('budgetMainReason'), finalOutcome: b.finalOutcome }) });
      if (lead.nextFollowUpAt) Object.assign(data, { followUpStatus: 'cancelled', lastFollowUpAt: lead.nextFollowUpAt, followUpClosedAt: now, followUpClosedById: u.id });
    } else {
      if (lead.stage.isLost) data.lostAt = null;
      if (!corrected) {
        const { issues, call } = await evidenceFor(tx, u, lead, to.key);
        rejectIssues(issues, 'STAGE_REQUIREMENTS');
        if (to.key === 'contacted') {
          firstContact = await creditFirstContact(tx, lead, call!, now);
          const next = ((await tx.leadQualification.findUnique({ where: { leadId: lead.id } }))!.data as Record<string, string>).nextFollowUpDate;
          data.nextFollowUpAt = next ? dateOnly(next) : call!.followUpDate ?? null;
          await tx.salesCall.update({ where: { id: call!.id }, data: { validatedAt: now } });
        }
      }
      // Going back to New would allow a second "first contact".
      if (to.key === 'new' && (await reopenStage(tx, lead)).key !== 'new') throw unprocessable('This customer was already contacted, so the lead cannot return to New. Move it to Contacted instead.');
    }
    await tx.lead.update({ where: { id: lead.id }, data });
    await recordStageChange(tx, { leadId: lead.id, from: lead.stageId, to: to.id, userId: u.id, source: corrected ? 'correction' : 'pipeline', reason: to.isLost ? b.lostReason : b.note, at: now });
    await syncFollowUp(tx, lead.id, u.id);
    await activity(tx, 'lead', lead.id, u.id, `Stage ${lead.stage.name} → ${to.name}${corrected ? ' (authorised correction)' : ''}${to.isLost ? ` — ${b.lostCategory}: ${b.lostReason}` : b.note ? `: ${b.note}` : ''}`, 'stage');
    await audit(tx, u.id, 'leads.stage', 'leads', lead.id, { from: lead.stageId, to: to.id, fromKey: lead.stage.key, toKey: to.key, correction: corrected || undefined, reason: b.note ?? b.lostReason, firstContact: firstContact || undefined }, ip);
    const ev = to.isLost ? await tx.leadLostEvent.findFirst({ where: { leadId: lead.id, reopenedAt: null }, orderBy: { id: 'desc' }, select: { id: true } }) : null;
    return { changed: true, stage: to.name, firstContact, lostEventId: ev?.id ?? null };
  }, TX_OPTIONS);
  if (out.lostEventId) await sendLostNotices(out.lostEventId).catch((e) => logger.error({ err: (e as Error).message, leadId }, 'Lost notice failed'));
  return { changed: out.changed, stage: out.stage, firstContact: out.firstContact };
}

/** Once per lead, for ever. A voided event is the only one that can be earned again. */
async function creditFirstContact(tx: Tx, lead: LockedLead, call: CallRow, at: Date): Promise<boolean> {
  if (lead.legacyContact) return false;
  const old = await tx.leadContactEvent.findUnique({ where: { leadId: lead.id } });
  if (old && !old.voidedAt) return false;
  const data = { leadName: lead.name, userId: lead.ownerId!, campaignId: lead.campaignId, industry: industryOf(lead), callId: call.id, contactedAt: at, voidedAt: null, voidedById: null, voidReason: null };
  await tx.leadContactEvent.upsert({ where: { leadId: lead.id }, create: { ...data, leadId: lead.id }, update: data });
  await audit(tx, lead.ownerId, 'sales.first_contact', 'leads', lead.id, { callId: call.id, salesperson: lead.ownerId, restoredFromVoid: !!old });
  return true;
}

// ------------------------------------------------------------------ lost
async function recordLost(tx: Tx, lead: LockedLead, p: { userId: number | null; fromKey: string; at: Date }): Promise<void> {
  await tx.leadLostEvent.create({ data: {
    leadId: lead.id, leadName: lead.name, userId: p.userId, ownerId: lead.ownerId, campaignId: lead.campaignId, industry: industryOf(lead), fromStage: p.fromKey,
    // Campaign and trial closures carry a written reason but no category of their own.
    category: lead.lostCategory ?? 'Other', explanation: lead.lostReason || lead.statusReason || 'No explanation recorded', details: lead.lostDetails ?? undefined, lostAt: p.at,
  } });
}

const money = (v: unknown) => (v == null || v === '' ? null : `LKR ${Number(v).toLocaleString('en-LK', { minimumFractionDigits: 2 })}`);
/** In-app notice and email to the configured group. The event id is the key, so refreshes and repeats send nothing new. */
export async function sendLostNotices(eventId: number): Promise<void> {
  const claimed = await prisma.leadLostEvent.updateMany({ where: { id: eventId, emailedAt: null }, data: { emailedAt: new Date() } });
  if (!claimed.count) return;
  const e = await prisma.leadLostEvent.findUniqueOrThrow({ where: { id: eventId }, include: { lead: { select: { id: true, referenceNo: true, budget: true, selectedServices: true, research: { select: { services: true } }, qualification: { select: { data: true } } } } } });
  const { lostRecipients } = await salesSettings();
  if (!lostRecipients.length || !e.lead) return;
  const users = await prisma.user.findMany({ where: { id: { in: lostRecipients }, active: true, kind: 'STAFF' }, select: { id: true, name: true, email: true, role: { select: { permissions: { select: { permission: true, scope: true } } } } } });
  const d = (e.details ?? {}) as Record<string, string | undefined>;
  const form = (e.lead.qualification?.data ?? {}) as Record<string, string>;
  const ids = [d.packageAId, d.packageBId].map(Number).filter(Boolean);
  const [packages, campaign, stage, names] = await Promise.all([
    prisma.servicePackage.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }), e.campaignId ? prisma.salesCampaign.findUnique({ where: { id: e.campaignId }, select: { name: true, locked: true } }) : null,
    prisma.pipelineStage.findUnique({ where: { key: e.fromStage }, select: { name: true } }), userNames([e.ownerId, e.userId]),
  ]);
  const pkg = (id?: string) => packages.find((p) => p.id === Number(id))?.name;
  const offered = [d.packageAOffered === 'Yes' && `Package A: ${pkg(d.packageAId) ?? '—'} ${money(d.packageAPrice) ?? ''} (${d.packageAResponse ?? 'no response recorded'})`, d.packageBOffered === 'Yes' && `Package B: ${pkg(d.packageBId) ?? '—'} ${money(d.packageBPrice) ?? ''} (${d.packageBResponse ?? 'no response recorded'})`].filter(Boolean).join('; ') || 'None recorded';
  const link = `${env.APP_ORIGIN.split(',')[0]!.trim()}/sales/leads/${e.lead.id}`;
  const when = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Colombo' }).format(e.lostAt);
  for (const r of users) {
    // Commercial details only go to people who may open every sales lead.
    const full = r.role.permissions.some((p) => p.permission === '*' || (['leads.view', 'sales.leads.view_all'].includes(p.permission) && p.scope === 'all'));
    const lines = [
      ['Business name', e.leadName], ['Lead ID', e.lead.referenceNo], ['Industry', e.industry], ['Campaign', campaign ? (campaign.locked && !full ? 'Restricted campaign' : campaign.name) : null], ['Salesperson', e.ownerId ? names[e.ownerId] : null], ['Previous stage', stage?.name ?? e.fromStage],
      ['Recommended service', form.recommendedService ?? (stringList(e.lead.research?.services ?? e.lead.selectedServices).join(', ') || null)],
      ...(full ? [['Packages offered', offered], ['Potential value', money(d.packageAPrice ?? e.lead.budget)]] : []),
      ['Lost reason', e.category], ...(full ? [['Explanation', e.explanation]] : []), ['Date and time', when], ['View lead', link],
    ] as [string, string | null | undefined][];
    await notify({ userIds: [r.id], type: 'lead.lost', title: `Lead lost: ${e.leadName}`, body: `${e.category}${full ? ` — ${e.explanation}` : ''}`.slice(0, 1000), entityType: 'lead', entityId: e.lead.id, link: `/sales/leads/${e.lead.id}`, dedupeKey: `lead-lost-${e.id}`, noEmail: true });
    await queueEmail(prisma, `lead-lost-${e.id}-${r.id}`, r.email, `Lead lost: ${e.leadName.replace(/\s+/g, ' ')}`, `Dear ${r.name},\n\nA sales lead was marked as Lost.\n\n${lines.map(([k, v]) => `- ${k}: ${v || 'Not recorded'}`).join('\n')}\n\nDulan Progiciel\nAutomated Management Notification`, { leadId: e.lead.id });
  }
}

// ------------------------------------------------------------------ won
/** Records the win once per lead and credits the salesperson responsible at that moment. */
export async function awardWin(tx: Tx, leadId: number, p: { dealId: number | null; clientId: number | null; value: string | number | Prisma.Decimal; criterion: string; actorId: number | null }): Promise<boolean> {
  const lead = await lockLead(tx, leadId);
  const old = await tx.leadWinEvent.findUnique({ where: { leadId } });
  if (old && !old.voidedAt) return false;
  const data = { leadName: lead.name, userId: lead.ownerId, dealId: p.dealId, clientId: p.clientId, campaignId: lead.campaignId, industry: industryOf(lead), value: p.value, criterion: p.criterion, wonAt: new Date(), voidedAt: null, voidedById: null, voidReason: null };
  await tx.leadWinEvent.upsert({ where: { leadId }, create: { ...data, leadId }, update: data });
  await audit(tx, p.actorId, 'sales.win_recorded', 'leads', leadId, { salesperson: lead.ownerId, dealId: p.dealId, value: String(p.value), criterion: p.criterion });
  return true;
}

/**
 * When management requires a verified payment: a converted lead waits in
 * Payment Pending until finance has recorded a receipt for that customer.
 * A submitted slip or an issued invoice is not enough.
 */
export async function confirmPaidWins(): Promise<number> {
  const deals = await prisma.salesDeal.findMany({ where: { status: 'Payment pending', leadId: { not: null }, clientId: { not: null } }, select: { id: true, leadId: true, clientId: true, projectId: true, value: true, createdAt: true } });
  let won = 0;
  for (const d of deals) {
    const paid = await prisma.receipt.findFirst({ where: { voidJournalId: null, createdAt: { gte: d.createdAt }, invoice: { clientId: d.clientId!, status: { not: 'VOID' }, OR: [{ projectId: d.projectId }, { projectId: null }] } }, select: { id: true } });
    if (!paid) continue;
    const lead = await prisma.$transaction(async (tx) => {
      const l = await lockLead(tx, d.leadId!);
      const claim = await tx.salesDeal.updateMany({ where: { id: d.id, status: 'Payment pending' }, data: { status: 'Won', closedAt: new Date(), probability: 100 } });
      if (!claim.count) return null;
      const to = await stageByKey(tx, 'won');
      await tx.lead.update({ where: { id: l.id }, data: { stageId: to.id, winProbability: 100, nextFollowUpAt: null } });
      await awardWin(tx, l.id, { dealId: d.id, clientId: d.clientId, value: d.value, criterion: 'payment_verified', actorId: null });
      await recordStageChange(tx, { leadId: l.id, from: l.stageId, to: to.id, userId: null, source: 'payment', reason: 'Payment verified by finance' });
      await activity(tx, 'lead', l.id, null, 'Won: finance verified the payment', 'conversion');
      return l;
    }, TX_OPTIONS);
    if (!lead) continue;
    won++;
    await notify({ userIds: [lead.ownerId], type: 'lead.converted', title: `Won: ${lead.name}`, body: 'Finance verified the payment.', entityType: 'lead', entityId: lead.id, link: `/sales/leads/${lead.id}`, dedupeKey: `lead-won-${d.id}` });
  }
  return won;
}

// ------------------------------------------------------------------ authorised corrections
export async function voidEvent(u: AuthUser, kind: 'contact' | 'win', leadId: number, reason: string, ip?: string): Promise<void> {
  if (!can(u, 'sales.corrections.manage')) throw forbidden('Only an authorised manager can correct recorded achievements.');
  await prisma.$transaction(async (tx) => {
    const lead = await lockLead(tx, leadId);
    const data = { voidedAt: new Date(), voidedById: u.id, voidReason: reason };
    const done = kind === 'contact' ? await tx.leadContactEvent.updateMany({ where: { leadId, voidedAt: null }, data }) : await tx.leadWinEvent.updateMany({ where: { leadId, voidedAt: null }, data });
    if (!done.count) throw conflict(kind === 'contact' ? 'There is no counted contact for this lead.' : 'There is no counted win for this lead.');
    const backTo = await stageByKey(tx, kind === 'contact' ? 'new' : 'follow_up_2');
    if (kind === 'contact' ? lead.stage.key === 'contacted' : lead.stage.isWon) {
      await tx.lead.update({ where: { id: leadId }, data: { stageId: backTo.id } });
      await recordStageChange(tx, { leadId, from: lead.stageId, to: backTo.id, userId: u.id, source: 'correction', reason });
      if (kind === 'win') await tx.salesDeal.updateMany({ where: { leadId, status: 'Won' }, data: { status: 'Cancelled', lostReason: `Win voided: ${reason}` } });
    }
    await activity(tx, 'lead', leadId, u.id, `${kind === 'contact' ? 'Counted contact' : 'Win'} voided by a manager: ${reason}`, 'correction');
    await audit(tx, u.id, kind === 'contact' ? 'sales.contact_voided' : 'sales.win_voided', 'leads', leadId, { reason, salesperson: lead.ownerId, fromStage: lead.stage.key }, ip);
  }, TX_OPTIONS);
}

// ------------------------------------------------------------------ research helpers
export const canViewAllResearch = (u: AuthUser) => can(u, 'research.view') || can(u, 'leads.assign');
export const canAssign = (u: AuthUser, bulk: boolean, reassign: boolean) => can(u, `leads.${reassign ? 'reassign' : 'assign'}${bulk ? '_bulk' : ''}`);
export const assertAssign = (u: AuthUser, bulk: boolean, reassign: boolean) => { if (!canAssign(u, bulk, reassign)) throw forbidden(`You do not have permission to ${bulk ? 'bulk ' : ''}${reassign ? 'reassign' : 'assign'} leads.`); };
export { researchIssues, scope };
