/**
 * Lead research, customer acquisition and sales performance rules. Pure
 * functions shared by the API (which enforces them), the worker (warnings) and
 * the web app (the same messages before sending). Nothing here knows an
 * employee by name: people are linked through user ids and target records.
 */
import { addDays } from './time.js';
import { isWorkingDay, WorkCalendar } from './targets.js';

export interface Issue { field: string; message: string }
const issue = (field: string, message: string): Issue => ({ field, message });
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : v == null ? '' : String(v).trim());

// ------------------------------------------------------------------ pipeline stages
/** The six main stages. Other stages are operational (campaigns, trials, agreements) and never drive a target. */
export const MAIN_STAGES = ['new', 'contacted', 'follow_up_1', 'follow_up_2', 'won', 'lost'] as const;
export type MainStage = (typeof MAIN_STAGES)[number];
export const isMainStage = (key: string): key is MainStage => (MAIN_STAGES as readonly string[]).includes(key);

/** Stages a salesperson may move a lead to. Won is reached only through the conversion, Contacted only with a valid first contact. */
export function nextStages(key: string): MainStage[] {
  switch (key) {
    case 'new': return ['contacted', 'lost'];
    case 'contacted': return ['follow_up_1', 'lost', 'won'];
    case 'follow_up_1': return ['follow_up_2', 'lost', 'won'];
    case 'follow_up_2': return ['lost', 'won'];
    case 'won': case 'lost': case 'not_interested': return [];
    // Operational stages (meeting, proposal, trial …) rejoin the main pipeline through a follow-up or an outcome.
    default: return ['follow_up_1', 'follow_up_2', 'lost', 'won'];
  }
}

// ------------------------------------------------------------------ stage duration
export const DEFAULT_STAGE_LIMITS: Record<string, number> = { new: 2, contacted: 2, follow_up_1: 2, follow_up_2: 3 };
export type DayMode = 'calendar' | 'working';
export type ClockState = 'none' | 'ok' | 'approaching' | 'exceeded';
export interface StageClock { state: ClockState; limitDays: number | null; dueAt: string | null; daysInStage: number | null; overdueDays: number }
const DAY = 86_400_000;
const OFFSET = 330 * 60_000;
export const localYmd = (d: Date | string | number): string => new Date(new Date(d).getTime() + OFFSET).toISOString().slice(0, 10);

/**
 * How long a lead has been in its stage against the limit. Counting starts on
 * stage entry; edits and notes do not change it. `working` mode skips days off
 * and holidays. "Approaching" is the last 24 hours before the limit.
 */
export function stageClock(p: { stageKey: string; enteredAt: Date | string | null | undefined; assigned: boolean; limits?: Record<string, number>; mode?: DayMode; calendar?: WorkCalendar }, now = new Date()): StageClock {
  const limit = (p.limits ?? DEFAULT_STAGE_LIMITS)[p.stageKey] ?? null;
  if (!p.enteredAt || !p.assigned) return { state: 'none', limitDays: limit, dueAt: null, daysInStage: null, overdueDays: 0 };
  const start = new Date(p.enteredAt).getTime();
  const daysInStage = Math.max(0, Math.floor((now.getTime() - start) / DAY));
  if (!limit) return { state: 'none', limitDays: null, dueAt: null, daysInStage, overdueDays: 0 };
  let due = start + limit * DAY;
  if (p.mode === 'working' && p.calendar) {
    let left = limit, day = localYmd(start), steps = 0;
    while (left > 0 && steps++ < 400) { day = addDays(day, 1); if (isWorkingDay(day, p.calendar)) left--; }
    due = new Date(`${day}T00:00:00.000Z`).getTime() - OFFSET + ((start + OFFSET) % DAY);
  }
  const t = now.getTime();
  const state: ClockState = t >= due ? 'exceeded' : t >= due - DAY ? 'approaching' : 'ok';
  return { state, limitDays: limit, dueAt: new Date(due).toISOString(), daysInStage, overdueDays: t >= due ? Math.floor((t - due) / DAY) : 0 };
}

// ------------------------------------------------------------------ lead research
export const SOURCE_PLATFORMS = ['Google Maps', 'Google Search', 'Official website', 'Facebook', 'Instagram', 'Booking platform', 'Business directory', 'Other public source'] as const;
export const OPPORTUNITY_FLAGS = ['No website found', 'Outdated website', 'No active social media presence found', 'Inactive social media', 'Limited product information', 'No direct online booking facility found', 'Limited online visibility', 'Further assessment required'] as const;
export const PLACEHOLDER_NAME = 'New research';

/** A public http(s) address with a real host name. */
export function isValidSourceUrl(v: unknown): boolean {
  const s = text(v);
  if (!s || s.length > 1000 || /\s/.test(s)) return false;
  try {
    const u = new URL(s);
    return (u.protocol === 'https:' || u.protocol === 'http:') && /^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(u.hostname);
  } catch { return false; }
}
/** Only web links may be rendered as links (a stored "javascript:" value must never become clickable). */
export const safeUrl = (v: unknown): string | null => { const s = text(v); const full = s && !/^[a-z][a-z0-9+.-]*:/i.test(s) ? `https://${s}` : s; return isValidSourceUrl(full) ? full : null; };

export interface ResearchFacts {
  companyName?: string | null; industry?: string | null; businessType?: string | null; city?: string | null; phone?: string | null; email?: string | null; researchNotes?: string | null;
  services?: unknown; sourcePlatform?: string | null; sourceUrls?: unknown;
}
export const stringList = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);

/** Everything that stops a research lead from being valid. An empty list means it can be saved and counted. */
export function researchIssues(r: ResearchFacts): Issue[] {
  const out: Issue[] = [];
  const need = (field: keyof ResearchFacts, label: string) => { if (!text(r[field])) out.push(issue(field, `${label} is required.`)); };
  if (!text(r.companyName) || text(r.companyName) === PLACEHOLDER_NAME) out.push(issue('companyName', 'Business name is required.'));
  need('industry', 'Industry'); need('businessType', 'Business type'); need('city', 'City or area'); need('phone', 'Phone number');
  if (text(r.phone) && !phoneKey(r.phone)) out.push(issue('phone', 'Enter a valid phone number.'));
  if (text(r.email) && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(text(r.email))) out.push(issue('email', 'Enter a valid email address.'));
  if (!stringList(r.services).length) out.push(issue('services', 'Choose at least one recommended service.'));
  if (text(r.researchNotes).length < 15) out.push(issue('researchNotes', 'Research notes are required (2–3 sentences: what the business does, what you observed and why it is a potential customer).'));
  need('sourcePlatform', 'Source platform');
  const urls = stringList(r.sourceUrls);
  if (!urls.length) out.push(issue('sourceUrls', 'Source URL is required.'));
  else if (urls.some((u) => !isValidSourceUrl(u))) out.push(issue('sourceUrls', 'Source URL is not valid. Use the full address, for example https://maps.google.com/…'));
  return out;
}

// ------------------------------------------------------------------ duplicate detection
/** Last 9 digits, so 077 123 4567, +94 77 123 4567 and 0094771234567 are the same number. */
export function phoneKey(v: string | null | undefined): string | null {
  const d = (v ?? '').replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : null;
}
export const emailKey = (v: string | null | undefined): string | null => text(v).toLowerCase() || null;
/** Hosts shared by many businesses: the same host says nothing about the same business. */
const SHARED_HOSTS = /(^|\.)(facebook|instagram|linkedin|google|goo|youtube|youtu|twitter|x|tiktok|booking|agoda|tripadvisor|airbnb|expedia|wa|whatsapp|blogspot|wordpress|wixsite|business|linktr|ikman|rainbowpages|bit)\.[a-z.]+$/i;
export function domainKey(v: string | null | undefined): string | null {
  const s = safeUrl(v);
  if (!s) return null;
  const host = new URL(s).hostname.toLowerCase().replace(/^www\./, '');
  return SHARED_HOSTS.test(host) ? null : host;
}
export function nameKey(v: string | null | undefined): string | null {
  const s = text(v).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, ' and ').replace(/\b(pvt|private|ltd|limited|plc|llc|inc|co|company|the)\b/g, ' ').replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
  return s ? s.slice(0, 190) : null;
}
/** Comparable form of a source link: no scheme, www, tracking parameters, fragment or trailing slash. */
export function urlKey(v: string | null | undefined): string | null {
  const s = safeUrl(v);
  if (!s) return null;
  const u = new URL(s);
  const q = [...u.searchParams].filter(([k]) => !/^(utm_|fbclid|gclid|igsh|ref$|mibextid|entry$|g_ep$)/i.test(k)).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => `${k}=${x}`).join('&');
  const path = u.pathname.replace(/\/+$/, '');
  // A bare shared host ("https://www.google.com") identifies no business.
  if (!path && !q && SHARED_HOSTS.test(u.hostname)) return null;
  return `${u.hostname.toLowerCase().replace(/^www\./, '')}${path}${q ? `?${q}` : ''}`.slice(0, 500);
}

export interface BusinessFacts { name?: string | null; phone?: string | null; whatsapp?: string | null; email?: string | null; website?: string | null; city?: string | null; address?: string | null; sourceUrls?: string[] }
export type MatchStrength = 'confirmed' | 'possible';
/**
 * Compares two businesses. A shared phone, WhatsApp, email, own web domain or
 * source link confirms a duplicate; the same name in the same place does too.
 * The same name alone is only a possible match (there are many "City Hotel"s).
 */
export function compareBusinesses(a: BusinessFacts, b: BusinessFacts): { strength: MatchStrength; reasons: string[] } | null {
  const reasons: string[] = [];
  const phones = (x: BusinessFacts) => [phoneKey(x.phone), phoneKey(x.whatsapp)].filter((v): v is string => !!v);
  const bPhones = phones(b);
  if (phones(a).some((p) => bPhones.includes(p))) reasons.push('same phone or WhatsApp number');
  if (emailKey(a.email) && emailKey(a.email) === emailKey(b.email)) reasons.push('same email');
  if (domainKey(a.website) && domainKey(a.website) === domainKey(b.website)) reasons.push('same website');
  const urls = new Set((b.sourceUrls ?? []).map(urlKey).filter(Boolean));
  if ((a.sourceUrls ?? []).some((u) => { const k = urlKey(u); return k && urls.has(k); })) reasons.push('same source URL');
  const sameName = !!nameKey(a.name) && nameKey(a.name) === nameKey(b.name);
  const place = nameKey(a.city);
  const samePlace = !!place && (place === nameKey(b.city) || ` ${nameKey(b.address) ?? ''} `.includes(` ${place} `));
  if (reasons.length) return { strength: 'confirmed', reasons: sameName ? ['same business name', ...reasons] : reasons };
  if (sameName && samePlace) return { strength: 'confirmed', reasons: ['same business name and location'] };
  return sameName ? { strength: 'possible', reasons: ['same business name'] } : null;
}

// ------------------------------------------------------------------ calls
export const CALL_ACTIVITY_OUTCOMES = ['Answered', 'Not answered', 'Line busy', 'Phone switched off', 'Unreachable', 'Other'] as const;
/** Every outcome, historical ones included, where the customer was not reached. */
export const FAILED_CALL_OUTCOMES = ['No answer', 'No Answer', 'Busy', 'Invalid Number', 'Not answered', 'Line busy', 'Phone switched off', 'Unreachable', 'Other'];
/** What a lead in New shows; an attempted call never changes the stage. */
export function newLeadState(lastOutcome: string | null | undefined): string {
  switch (lastOutcome) {
    case null: case undefined: case '': return 'Not contacted';
    case 'Not answered': case 'No answer': case 'No Answer': return 'Call not answered';
    case 'Line busy': case 'Busy': return 'Line busy';
    case 'Phone switched off': return 'Phone switched off';
    case 'Unreachable': case 'Invalid Number': return 'Temporarily unreachable';
    case 'Answered': return 'Answered – complete the calling form';
    default: return lastOutcome;
  }
}
export const MEETING_STATUSES = ['Meeting arranged', 'Not arranged'] as const;
export const PACKAGE_DISCUSSION = ['Package A discussed', 'Package A and B discussed', 'Not discussed yet', 'Not applicable'] as const;

export interface CallFacts {
  outcome?: string | null; durationSeconds?: number | null; hasScreenshot?: boolean; customerResponse?: string | null; meetingStatus?: string | null; noMeetingReason?: string | null;
  nextAction?: string | null; nextFollowUpDate?: string | null; packageStatus?: string | null; objections?: string | null;
}
/** Evidence every answered call needs. No minimum duration is applied unless management sets one. */
export function callEvidenceIssues(c: CallFacts, minSeconds = 0): Issue[] {
  const out: Issue[] = [];
  if (c.outcome !== 'Answered') return out;
  if (!c.durationSeconds || c.durationSeconds <= 0) out.push(issue('durationSeconds', 'Call duration is required.'));
  else if (minSeconds > 0 && c.durationSeconds < minSeconds) out.push(issue('durationSeconds', `The call must last at least ${minSeconds} seconds.`));
  if (!c.hasScreenshot) out.push(issue('screenshot', 'Call screenshot is required.'));
  return out;
}
/** A follow-up is complete when the attempt, the result and the next step are recorded. */
export function followUpIssues(c: CallFacts, minSeconds = 0): Issue[] {
  const out = callEvidenceIssues(c, minSeconds);
  if (c.outcome !== 'Answered' && !c.hasScreenshot) out.push(issue('screenshot', 'Call screenshot is required.'));
  if (!text(c.outcome)) out.push(issue('outcome', 'Call outcome is required.'));
  if (c.outcome === 'Answered') {
    if (!text(c.customerResponse)) out.push(issue('customerResponse', 'Customer response is required.'));
    if (!text(c.meetingStatus)) out.push(issue('meetingStatus', 'Record whether a meeting was arranged.'));
    else if (c.meetingStatus !== 'Meeting arranged' && !text(c.noMeetingReason)) out.push(issue('noMeetingReason', 'Record the actual reason no meeting was arranged.'));
  }
  if (!text(c.nextAction)) out.push(issue('nextAction', 'Next action is required.'));
  if (!text(c.nextFollowUpDate)) out.push(issue('nextFollowUpDate', 'Follow-up date is required.'));
  return out;
}
/** Follow-up 02 also needs the package discussion and the objections heard so far. */
export function secondFollowUpIssues(c: CallFacts, minSeconds = 0): Issue[] {
  const out = followUpIssues(c, minSeconds);
  if (!text(c.packageStatus)) out.push(issue('packageStatus', 'Record the package discussion status.'));
  if (c.outcome === 'Answered' && !text(c.objections)) out.push(issue('objections', 'Record the customer’s objections (or “None”).'));
  return out;
}

// ------------------------------------------------------------------ customer calling form
/** Honest answers when the customer gives no information. They complete a question; nobody is pushed to invent an answer. */
export const UNDISCLOSED = ['Not Disclosed', 'Customer Declined to Answer', 'Not Applicable'] as const;
export interface CallingField { key: string; label: string; type: 'text' | 'textarea' | 'select' | 'service' | 'package' | 'money' | 'date'; required?: boolean; options?: readonly string[]; hint?: string; showIf?: { key: string; in: string[] }; undisclosed?: boolean }
export interface CallingSection { key: string; title: string; note?: string; fields: CallingField[] }
const PACKAGE_RESPONSES = ['Accepted', 'Considering', 'Rejected'] as const;
/**
 * The customer acquisition calling form. It is data: management's detailed
 * form is added by editing this list; the screen and the validation follow.
 */
export const CALLING_FORM: CallingSection[] = [
  { key: 'business', title: 'A. Business structure and current situation', fields: [
    { key: 'decisionMaker', label: 'Decision-maker name', type: 'text', required: true, undisclosed: true, hint: 'Who makes the decision about marketing and systems?' },
    { key: 'businessName', label: 'Business name', type: 'text', required: true },
    { key: 'industry', label: 'Industry', type: 'text', required: true },
    { key: 'businessStructure', label: 'Business structure', type: 'textarea', required: true, undisclosed: true, hint: 'How is the business organised — owner-run, partners, branches, number of staff?' },
    { key: 'businessSituation', label: 'Current situation', type: 'textarea', required: true, undisclosed: true, hint: 'How is the business doing at the moment?' },
    { key: 'challenges', label: 'Current challenges', type: 'textarea', required: true, undisclosed: true, hint: 'What is the biggest difficulty you face today?' },
    { key: 'operationalMethods', label: 'Existing operational methods', type: 'textarea', required: true, undisclosed: true, hint: 'How do you manage orders, bookings, stock or customers now?' },
  ] },
  { key: 'market', title: 'B. Products, services and target audience', fields: [
    { key: 'mainProducts', label: 'Main products or services', type: 'textarea', required: true, undisclosed: true, hint: 'What do you sell most?' },
    { key: 'customerSegments', label: 'Customer segments', type: 'textarea', required: true, undisclosed: true, hint: 'Who are your regular customers?' },
    { key: 'targetAudience', label: 'Target audience', type: 'textarea', required: true, undisclosed: true, hint: 'Which customers would you like more of?' },
    { key: 'targetAreas', label: 'Areas served', type: 'text', required: true, undisclosed: true, hint: 'Which areas do your customers come from?' },
    { key: 'acquisitionMethods', label: 'How customers find them now', type: 'textarea', required: true, undisclosed: true, hint: 'How do new customers find you today?' },
  ] },
  { key: 'competitors', title: 'C. Competitors', note: 'Confirm these with the customer; do not guess.', fields: [
    { key: 'competitors', label: 'Main competitors', type: 'textarea', required: true, undisclosed: true, hint: 'Who do you consider your main competitors?' },
    { key: 'competitorLocations', label: 'Competitor locations', type: 'text', required: true, undisclosed: true },
    { key: 'competitiveChallenges', label: 'Competitive challenges', type: 'textarea', required: true, undisclosed: true, hint: 'What do they do that makes it difficult for you?' },
    { key: 'customerAdvantages', label: 'The customer’s advantages', type: 'textarea', required: true, undisclosed: true, hint: 'Why do customers choose you?' },
  ] },
  { key: 'offer', title: 'D. Requirements, packages and budget', note: 'Present Package A first. Offer Package B only after Package A is rejected and it suits the customer.', fields: [
    { key: 'requirements', label: 'Customer requirements', type: 'textarea', required: true, undisclosed: true },
    { key: 'recommendedService', label: 'Recommended service', type: 'service', required: true },
    { key: 'packageAOffered', label: 'Package A offered', type: 'select', options: ['Yes', 'No'], required: true },
    { key: 'packageANotOfferedReason', label: 'Why Package A was not offered', type: 'text', required: true, showIf: { key: 'packageAOffered', in: ['No'] } },
    { key: 'packageAId', label: 'Package A', type: 'package', required: true, showIf: { key: 'packageAOffered', in: ['Yes'] } },
    { key: 'packageAPrice', label: 'Package A price (LKR)', type: 'money', required: true, showIf: { key: 'packageAOffered', in: ['Yes'] } },
    { key: 'packageAResponse', label: 'Response to Package A', type: 'select', options: PACKAGE_RESPONSES, required: true, showIf: { key: 'packageAOffered', in: ['Yes'] } },
    { key: 'packageARejection', label: 'Why Package A was rejected', type: 'textarea', required: true, undisclosed: true, showIf: { key: 'packageAResponse', in: ['Rejected'] } },
    { key: 'packageBOffered', label: 'Package B offered', type: 'select', options: ['Yes', 'No'], required: true, showIf: { key: 'packageAResponse', in: ['Rejected'] } },
    { key: 'packageBId', label: 'Package B', type: 'package', required: true, showIf: { key: 'packageBOffered', in: ['Yes'] } },
    { key: 'packageBPrice', label: 'Package B price (LKR)', type: 'money', required: true, showIf: { key: 'packageBOffered', in: ['Yes'] } },
    { key: 'packageBResponse', label: 'Response to Package B', type: 'select', options: PACKAGE_RESPONSES, required: true, showIf: { key: 'packageBOffered', in: ['Yes'] } },
    { key: 'budget', label: 'Budget', type: 'text', required: true, undisclosed: true, hint: 'Record a figure only if the customer gives one.' },
    { key: 'budgetConcerns', label: 'Budget concerns', type: 'textarea' },
    { key: 'otherObjections', label: 'Other objections', type: 'textarea' },
  ] },
  { key: 'outcome', title: 'E. Call outcome and next action', note: 'The call outcome, duration and screenshot come from the recorded call.', fields: [
    { key: 'interestLevel', label: 'Interest level', type: 'select', options: ['High', 'Medium', 'Low', 'Not interested'], required: true },
    { key: 'rejectionReason', label: 'Rejection reason', type: 'textarea', required: true, undisclosed: true, showIf: { key: 'interestLevel', in: ['Not interested'] } },
    { key: 'budgetMainReason', label: 'Is budget the main reason?', type: 'select', options: ['Yes', 'No', ...UNDISCLOSED], required: true, showIf: { key: 'interestLevel', in: ['Not interested'] } },
    { key: 'meetingStatus', label: 'Meeting', type: 'select', options: MEETING_STATUSES, required: true },
    { key: 'nextAction', label: 'Next action', type: 'text', required: true },
    { key: 'nextFollowUpDate', label: 'Next follow-up date', type: 'date', required: true, showIf: { key: 'interestLevel', in: ['High', 'Medium', 'Low'] } },
    { key: 'notes', label: 'Notes', type: 'textarea' },
  ] },
];
export type CallingFormData = Record<string, string | null | undefined>;
/** A question applies when its condition does, all the way up the chain. */
export function callingFieldVisible(f: CallingField, d: CallingFormData): boolean {
  if (!f.showIf) return true;
  const parent = CALLING_FORM.flatMap((s) => s.fields).find((x) => x.key === f.showIf!.key);
  return f.showIf.in.includes(text(d[f.showIf.key])) && (!parent || callingFieldVisible(parent, d));
}
export function callingFormIssues(d: CallingFormData): Issue[] {
  const out: Issue[] = [];
  for (const s of CALLING_FORM) for (const f of s.fields) {
    if (!callingFieldVisible(f, d)) continue;
    const v = text(d[f.key]);
    if (!v) { if (f.required) out.push(issue(f.key, f.type === 'date' ? 'Follow-up date is required.' : `${f.label} is required.`)); continue; }
    if (f.type === 'select' && !f.options!.includes(v)) out.push(issue(f.key, `Choose a valid answer for “${f.label}”.`));
    if (f.type === 'money' && !/^\d+(\.\d{1,2})?$/.test(v)) out.push(issue(f.key, `${f.label} must be an amount.`));
    if (f.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) out.push(issue(f.key, `${f.label} must be a date.`));
  }
  return out;
}

// ------------------------------------------------------------------ moving to Contacted / Follow-up
export interface FirstContactFacts { stageKey: string; ownerId: number | null; actorId: number; call: CallFacts | null; form: CallingFormData | null; minSeconds?: number }
/** Every condition of a successful new contact. The first message is the one shown. */
export function firstContactIssues(f: FirstContactFacts): Issue[] {
  const out: Issue[] = [];
  if (f.stageKey !== 'new') out.push(issue('stage', 'The lead must be in New before the first successful contact.'));
  if (!f.ownerId) out.push(issue('owner', 'The lead must be assigned to a salesperson first.'));
  else if (f.ownerId !== f.actorId) out.push(issue('owner', 'Only the assigned salesperson can complete the first contact.'));
  if (!f.call || f.call.outcome !== 'Answered') out.push(issue('call', 'An answered call is required before moving to Contacted.'));
  else out.push(...callEvidenceIssues(f.call, f.minSeconds));
  const missing = callingFormIssues(f.form ?? {});
  if (missing.length) out.push(issue('form', !Object.keys(f.form ?? {}).length ? 'Customer calling form is incomplete. No answers are saved yet.' : `Customer calling form is incomplete. ${missing.slice(0, 4).map((m) => m.message).join(' ')}${missing.length > 4 ? ` And ${missing.length - 4} more.` : ''}`));
  return out;
}

// ------------------------------------------------------------------ lost
export const LOST_CATEGORIES = ['Budget limitation', 'Pricing objection', 'Existing service provider', 'No current requirement', 'Competitor selected', 'Missing required features', 'Business closed', 'Project cancelled', 'Unreachable after required contact attempts', 'Other'] as const;
export interface LostFacts { lostCategory?: string | null; lostReason?: string | null; budgetMainConcern?: string | null; finalOutcome?: string | null }
export function lostIssues(d: LostFacts, attempts = 0, requiredAttempts = 3): Issue[] {
  const out: Issue[] = [];
  const cat = text(d.lostCategory), why = text(d.lostReason);
  if (!cat) out.push(issue('lostCategory', 'A Lost reason must be provided.'));
  else if (!(LOST_CATEGORIES as readonly string[]).includes(cat)) out.push(issue('lostCategory', 'Choose a valid Lost reason.'));
  if (why.length < 10 || why.toLowerCase() === cat.toLowerCase()) out.push(issue('lostReason', 'Explain in your own words why the lead was lost (the category alone is not enough).'));
  if (cat === 'Unreachable after required contact attempts' && attempts < requiredAttempts) out.push(issue('lostCategory', `Record at least ${requiredAttempts} call attempts first (${attempts} recorded).`));
  return out;
}

// ------------------------------------------------------------------ winning
/** deal_confirmed: management converts the deal. payment_verified: finance must also verify a payment. */
export const WON_CRITERIA = ['deal_confirmed', 'payment_verified'] as const;
export type WonCriterion = (typeof WON_CRITERIA)[number];
export const COMMERCIAL_STAGES = ['Open', 'Customer interested', 'Verbally confirmed', 'Proposal accepted', 'Invoice created', 'Payment pending', 'Payment verified', 'Won'] as const;
/** Where the sale stands commercially. Separate from the pipeline stage, so an invoice is never mistaken for a win or for revenue. */
export function commercialStage(f: { won?: boolean; interested?: boolean; verballyConfirmed?: boolean; proposalAccepted?: boolean; invoiced?: boolean; slipPending?: boolean; verifiedPayment?: boolean }): (typeof COMMERCIAL_STAGES)[number] {
  if (f.won) return 'Won';
  if (f.verifiedPayment) return 'Payment verified';
  if (f.slipPending) return 'Payment pending';
  if (f.invoiced) return 'Invoice created';
  if (f.proposalAccepted) return 'Proposal accepted';
  if (f.verballyConfirmed) return 'Verbally confirmed';
  return f.interested ? 'Customer interested' : 'Open';
}

// ------------------------------------------------------------------ employee targets
export const SALES_TARGET_TYPES = { research: 'Lead research', acquisition: 'Customer acquisition' } as const;
export type SalesTargetType = keyof typeof SALES_TARGET_TYPES;
export interface SalesTargetValues { daily: number; weekly: number | null; monthly: number | null; workingDays: number | null; monthlyWins: number | null; followUpPct: number }
/** Starting values offered when management sets a target; always editable. */
export const TARGET_PRESETS: Record<SalesTargetType, SalesTargetValues> = {
  research: { daily: 30, weekly: null, monthly: 720, workingDays: null, monthlyWins: null, followUpPct: 0 },
  acquisition: { daily: 20, weekly: null, monthly: 500, workingDays: 25, monthlyWins: 50, followUpPct: 100 },
};
/**
 * Planned amount for a period. Daily: zero on a day off. Weekly: the working
 * days actually allocated × the daily target. Monthly: the agreed monthly
 * figure, else daily × agreed working days, else daily × calendar working days.
 */
export function plannedTarget(t: Pick<SalesTargetValues, 'daily' | 'weekly' | 'monthly' | 'workingDays'>, period: 'daily' | 'weekly' | 'monthly', days: number): number {
  if (period === 'daily') return days ? t.daily : 0;
  if (period === 'weekly') return t.weekly ?? t.daily * days;
  return t.monthly ?? t.daily * (t.workingDays ?? days);
}
export const pctOf = (actual: number, target: number): number | null => (target > 0 ? Math.round((actual / target) * 1000) / 10 : null);
export const progressOf = (target: number, actual: number) => ({ target, actual, remaining: Math.max(0, target - actual), variance: actual - target, pct: pctOf(actual, target) });

const NUMBER_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
export const remainingText = (n: number, singular: string, plural = `${singular}s`): string => `${NUMBER_WORDS[n] ?? n} ${n === 1 ? singular : plural} remaining.`;

/** A day is judged only when its working period is over; before that the target is "in progress". */
export function dayVerdict(p: { date: string; today: string; hour: number; endHour: number; target: number; actual: number }): 'off' | 'met' | 'in_progress' | 'missed' | 'upcoming' {
  if (!p.target) return 'off';
  if (p.date > p.today) return 'upcoming';
  if (p.actual >= p.target) return 'met';
  return p.date === p.today && p.hour < p.endHour ? 'in_progress' : 'missed';
}

/** Expected amount so far (finished working days only) for the "below plan" warning. */
export function expectedByNow(target: number, workdays: string[], today: string, todayFinished: boolean): number {
  if (!workdays.length) return 0;
  return Math.round((target * workdays.filter((d) => d < today || (d === today && todayFinished)).length) / workdays.length);
}
