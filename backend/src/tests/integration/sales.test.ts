/** Sales department workflow: research → assignment → pipeline → targets, against an ISOLATED test database. Scenario numbers follow docs/reports. */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import { addDays, CALLING_FORM, localYmd, periodWindow } from '@dulan/domain';

const TEST_DB = process.env.TEST_DATABASE_URL;
const run = TEST_DB && !/dulanpro_dp1|prod/i.test(TEST_DB) ? describe : describe.skip;
const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('../../integrations/index.js', async (orig) => ({ ...(await orig<object>()), sendEmail }));
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

run('Sales department workflow (integration)', () => {
  let request: typeof import('supertest');
  let app: import('express').Express;
  let prisma: typeof import('../../lib/core.js').prisma;
  let sweeps: typeof import('../../modules/sales/sweeps.js');
  let perf: typeof import('../../modules/sales/performance.js');
  let svc: typeof import('../../modules/sales/service.js');
  let worker: typeof import('../../jobs/worker.js');
  const tokens: Record<string, string> = {}, ids: Record<string, number> = {};
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const http = () => request(app);
  const today = localYmd(new Date()), key = () => crypto.randomBytes(16).toString('hex');
  const lead = (id: number) => prisma.lead.findUniqueOrThrow({ where: { id }, include: { stage: true } });
  const drain = async () => { while (await worker.runOnce()) { /* next job */ } };
  let n = 0;
  const business = (over: object = {}) => { n++; return { companyName: `Business ${key().slice(0, 12)}`, industry: 'Retail', businessType: 'Shop', city: 'Galle', phone: `0711${String(100000 + n)}`, services: ['Social Media Marketing'], researchNotes: 'No website; active Facebook page.', sourcePlatform: 'Google Maps', sourceUrls: [`https://maps.example.test/place/${key()}`], priority: 'High', submit: true, ...over }; };
  const research = (over: object = {}, who = 'researcher') => http().post('/api/research').set(as(who)).send(business(over));
  const assign = (list: number[], ownerId: number, who = 'sm') => http().post('/api/research/assign').set(as(who)).send({ ids: list, ownerId });
  const assigned = async (ownerId = ids.sachini!, over: object = {}) => { const r = await research(over); expect(r.status).toBe(201); const a = await assign([r.body.data.id], ownerId); expect(a.status).toBe(200); return { research: r.body.data.id as number, id: a.body.data.leads[0].leadId as number }; };
  const call = (id: number, over: object = {}, who = 'sachini') => http().post(`/api/sales/leads/${id}/calls`).set(as(who)).send({ callAt: new Date().toISOString(), outcome: 'Answered', durationSeconds: 125, customerResponse: 'Interested in a page redesign', ...over });
  const shot = (callId: number, who = 'sachini') => http().post('/api/files').set(as(who)).field('entityType', 'sales_call').field('entityId', String(callId)).attach('files', PNG, 'call.png');
  const move = (id: number, stageKey: string, over: object = {}, who = 'sachini') => http().post(`/api/sales/leads/${id}/stage`).set(as(who)).send({ stageKey, ...over });
  const answers = (over: Record<string, string> = {}) => ({ ...Object.fromEntries(CALLING_FORM.flatMap((s) => s.fields).filter((f) => f.required && !f.showIf).map((f) => [f.key, f.type === 'select' ? f.options![0]! : f.undisclosed ? 'Not Disclosed' : 'Answer'])), packageAOffered: 'Yes', packageAId: String(ids.package), packageAPrice: '45000', packageAResponse: 'Considering', interestLevel: 'High', meetingStatus: 'Not arranged', nextAction: 'Call again', nextFollowUpDate: addDays(today, 2), ...over });
  const form = (id: number, data: object = answers(), who = 'sachini') => http().put(`/api/sales/leads/${id}/qualification`).set(as(who)).send({ data });
  /** The complete first contact. */
  const contacted = async (id: number, who = 'sachini') => { expect((await form(id, answers(), who)).body.data.issues).toEqual([]); const c = await call(id, {}, who); expect(c.status).toBe(201); expect((await shot(c.body.data.id, who)).status).toBe(201); const m = await move(id, 'contacted', {}, who); expect(m.body.error?.message).toBeUndefined(); expect((await prisma.leadContactEvent.findUnique({ where: { leadId: id } }))?.industry ?? 'Retail').toBe('Retail'); return m; };
  const followUpCall = async (id: number, over: object = {}, who = 'sachini') => { const c = await call(id, { meetingStatus: 'Not arranged', noMeetingReason: 'Owner is abroad until next week', nextAction: 'Send the proposal', followUpDate: addDays(today, 1), ...over }, who); expect(c.status).toBe(201); await shot(c.body.data.id, who); return c.body.data.id as number; };
  const dash = async (type: string, user: number, who = 'sm', q: object = {}) => (await http().get(`/api/sales/performance/employee/${user}`).set(as(who)).query({ type, from: today, to: today, ...q })).body.data;
  const contacts = (leadId: number) => prisma.leadContactEvent.count({ where: { leadId, voidedAt: null } });

  beforeAll(async () => {
    Object.assign(process.env, { DATABASE_URL: TEST_DB, NODE_ENV: 'test', STORAGE_DIR: './storage-test', JOBS_IN_PROCESS: 'false' });
    process.env.JWT_ACCESS_SECRET ??= crypto.randomBytes(48).toString('base64url');
    process.env.DATA_ENCRYPTION_KEY ??= crypto.randomBytes(32).toString('base64');
    execSync('npx prisma migrate reset --force --skip-seed', { env: { ...process.env, DATABASE_URL: TEST_DB }, stdio: 'ignore' });
    request = (await import('supertest')).default;
    ({ prisma } = await import('../../lib/core.js'));
    await (await import('../../seed/seed.js')).seed();
    const { hashPassword } = await import('../../modules/auth/router.js');
    const { roleId } = await import('@dulan/domain');
    const pw = await hashPassword('Test-Password-123'), who = [['admin', 'super_admin'], ['sm', 'sales_manager'], ['sachini', 'sales_executive'], ['sales2', 'sales_executive'], ['researcher', 'research_executive'], ['finance', 'finance_officer']] as const;
    for (const [name, role] of who) ids[name] = (await prisma.user.create({ data: { name, email: `${name}@test.local`, passwordHash: pw, roleId: roleId(role) } })).id;
    ids.package = (await prisma.servicePackage.create({ data: { name: 'Starter', price: '45000', status: 'Published' } as never })).id;
    await prisma.account.createMany({ data: [{ code: '1010', name: 'Bank', type: 'ASSET', isBank: true }, { code: '1100', name: 'Receivable', type: 'ASSET' }, { code: '2000', name: 'Payable', type: 'LIABILITY' }, { code: '2200', name: 'Output VAT', type: 'LIABILITY' }, { code: '4000', name: 'Revenue', type: 'INCOME' }] });
    // Every day is a working day, so the results do not depend on the weekday the tests run on.
    await prisma.setting.upsert({ where: { key: 'targets.workdays' }, create: { key: 'targets.workdays', value: '1,2,3,4,5,6,7' }, update: { value: '1,2,3,4,5,6,7' } });
    app = (await import('../../app.js')).createApp();
    sweeps = await import('../../modules/sales/sweeps.js'); perf = await import('../../modules/sales/performance.js'); svc = await import('../../modules/sales/service.js'); worker = await import('../../jobs/worker.js');
    sendEmail.mockResolvedValue('sent');
    for (const [name] of who) tokens[name] = (await http().post('/api/auth/login').send({ email: `${name}@test.local`, password: 'Test-Password-123' })).body.accessToken;
  }, 120_000);
  afterAll(async () => { await prisma?.$disconnect(); });

  it('1-3: a valid lead needs no approval, is visible at once and is not a sales task before assignment', async () => {
    const r = await research();
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ status: 'Active', researcherId: ids.researcher });
    expect(r.body.data.validAt).toBeTruthy();
    const row = (await http().get('/api/research').set(as('sm')).query({ scope: 'all', status: 'unassigned' })).body.data.find((x: { id: number }) => x.id === r.body.data.id);
    expect(row).toMatchObject({ assignment: 'Unassigned', stage: null, assignedTo: null });
    expect(await prisma.lead.count({ where: { researchId: r.body.data.id } })).toBe(0);
    expect((await http().get('/api/sales/pipeline').set(as('sachini'))).body.data.leads).toHaveLength(0);
    for (const gone of ['review', 'approvers']) expect((await http().post(`/api/research/${r.body.data.id}/${gone}`).set(as('sm')).send({ decision: 'approve' })).status).toBe(404);
  });

  it('4-5: a missing source URL and a duplicate are refused and leave nothing behind', async () => {
    const before = await prisma.leadResearch.count();
    const no = await research({ sourceUrls: [] });
    expect(no.status).toBe(422);
    expect(no.body.error.message).toContain('Source URL is required.');
    expect((await research({ sourceUrls: ['not a link'] })).status).toBe(422);
    const a = await research({ phone: '0779998887' });
    for (let i = 0; i < 2; i++) {
      const d = await research({ companyName: 'Completely different name', phone: '+94 77 999 8887' });
      expect(d.status).toBe(409);
      expect(d.body.error).toMatchObject({ code: 'DUPLICATE_BUSINESS' });
      expect(d.body.error.message).toContain('Potential duplicate business found');
    }
    // Same name in the same town is the same business; the name alone only asks for a check.
    expect((await research({ companyName: a.body.data.companyName })).body.error.code).toBe('DUPLICATE_BUSINESS');
    const same = await research({ companyName: a.body.data.companyName, city: 'Jaffna' });
    expect(same.body.error.code).toBe('POSSIBLE_DUPLICATE');
    expect((await research({ companyName: a.body.data.companyName, acknowledgeDuplicates: true, city: 'Jaffna' })).status).toBe(201);
    expect(await prisma.leadResearch.count()).toBe(before + 2);
    // A researcher cannot approve an exception; a manager can, with a reason.
    expect((await research({ phone: '0779998887', duplicateReason: 'Separate branch in Kandy' })).status).toBe(403);
    expect((await research({ phone: '0779998887', duplicateReason: 'Separate branch in Kandy' }, 'admin')).status).toBe(201);
    expect((await dash('research', ids.researcher!)).counts.duplicates_prevented).toBe(2);
    // The same new business sent twice at the same moment is saved once.
    const twin = business();
    const two = await Promise.all([1, 2].map(() => http().post('/api/research').set(as('researcher')).send(twin)));
    expect(two.map((x) => x.status).sort()).toEqual([201, 409]);
    const warn = await http().post('/api/research/duplicates').set(as('researcher')).send({ phone: '0779998887' });
    expect(warn.body.data[0]).toMatchObject({ strength: 'confirmed', kind: 'research' });
  });

  it('6-10: single and bulk assignment start in New; reassignment keeps stage, history and follow-up', async () => {
    const before = (await dash('research', ids.researcher!)).periods[0].actual;
    const rs = await Promise.all([1, 2, 3].map(() => research()));
    const list = rs.map((r) => r.body.data.id as number);
    expect((await assign(list, ids.sachini!, 'sachini')).status).toBe(403);
    const one = await assign([list[0]!], ids.sachini!);
    const again = await assign([list[0]!], ids.sachini!);
    expect([one.body.data.assigned, again.body.data.assigned, again.body.data.repeated]).toEqual([1, 0, 1]);
    const bulk = await assign(list.slice(1), ids.sachini!);
    expect(bulk.body.data).toMatchObject({ assigned: 2, failed: [] });
    for (const id of list) {
      const l = await prisma.lead.findUniqueOrThrow({ where: { researchId: id }, include: { stage: true, assignments: true, stageHistory: true } });
      expect(l).toMatchObject({ ownerId: ids.sachini, assignedById: ids.sm, stage: { key: 'new', name: 'New' } });
      expect([l.assignments.length, l.stageHistory.length]).toEqual([1, 1]);
    }
    expect(await prisma.notification.count({ where: { userId: ids.sachini, type: 'lead.assigned' } })).toBeGreaterThan(0);
    // Three leads were added; assigning them added nothing.
    expect((await dash('research', ids.researcher!)).periods[0].actual).toBe(before + 3);
    const row = (await http().get('/api/research').set(as('sm')).query({ scope: 'all', assignedTo: ids.sachini })).body.data[0];
    expect(row).toMatchObject({ assignment: 'Assigned', assignedTo: 'sachini', stage: 'New', assignedBy: 'sm' });

    const { id } = { id: one.body.data.leads[0].leadId as number };
    await contacted(id);
    await move(id, 'follow_up_1', {}, 'sachini');
    const was = await lead(id);
    const re = await http().post('/api/sales/leads/bulk-reassign').set(as('sm')).send({ leads: [{ id, ownerId: ids.sachini }], ownerId: ids.sales2, reason: 'Area change' });
    expect(re.body.data).toMatchObject({ reassigned: 1 });
    const now = await lead(id);
    expect(now).toMatchObject({ ownerId: ids.sales2, stageId: was.stageId, nextFollowUpAt: was.nextFollowUpAt, stageEnteredAt: was.stageEnteredAt });
    const p = (await http().get(`/api/sales/leads/${id}/profile`).set(as('sales2'))).body.data;
    expect(p.calls).toHaveLength(1);
    expect(p.qualification.data.packageAPrice).toBe('45000');
    expect(p.research.sourceUrls).toHaveLength(1);
    expect(p.assignments).toHaveLength(2);
    // The achievement stays with the person who earned it.
    expect((await prisma.leadContactEvent.findUniqueOrThrow({ where: { leadId: id } })).userId).toBe(ids.sachini);
    expect((await http().get(`/api/sales/leads/${id}/profile`).set(as('sachini'))).status).toBe(404);
  });

  it('11-15: attempts stay in New; Contacted needs the form, a screenshot and a duration', async () => {
    const { id } = await assigned();
    for (const [outcome, state] of [['Not answered', 'Call not answered'], ['Line busy', 'Line busy']]) {
      expect((await call(id, { outcome, durationSeconds: 0, customerResponse: null })).status).toBe(201);
      expect((await http().get(`/api/sales/leads/${id}/profile`).set(as('sachini'))).body.data.contactState).toBe(state);
    }
    expect((await lead(id)).stage.key).toBe('new');
    expect((await move(id, 'contacted')).body.error.message).toContain('An answered call is required before moving to Contacted.');
    const c = await call(id, { durationSeconds: 0 });
    const details = async () => JSON.stringify((await move(id, 'contacted')).body.error);
    let m = await details();
    for (const text of ['Call duration is required.', 'Call screenshot is required.', 'Customer calling form is incomplete.']) expect(m).toContain(text);
    const ok = await call(id);
    await form(id);
    m = await details();
    expect(m).toContain('Call screenshot is required.');
    expect(m).not.toContain('calling form is incomplete');
    expect(await contacts(id)).toBe(0);
    const d = await dash('acquisition', ids.sachini!);
    expect(d.counts.missing_evidence).toBeGreaterThanOrEqual(2);
    // A document is not a screenshot, and someone else's call cannot receive one.
    expect((await http().post('/api/files').set(as('sachini')).field('entityType', 'sales_call').field('entityId', String(ok.body.data.id)).attach('files', Buffer.from('%PDF-1.4 test'), 'a.pdf')).status).toBe(400);
    expect((await shot(ok.body.data.id, 'sales2')).status).toBeGreaterThanOrEqual(400);
    expect((await shot(ok.body.data.id)).status).toBe(201);
    // Two clicks at once still count one contact.
    const both = await Promise.all([move(id, 'contacted'), move(id, 'contacted')]);
    expect(both.every((r) => r.status === 200)).toBe(true);
    expect(await contacts(id)).toBe(1);
    expect(await prisma.leadStageHistory.count({ where: { leadId: id, toKey: 'contacted' } })).toBe(1);
    const file = await prisma.fileObject.findFirstOrThrow({ where: { entityType: 'sales_call', entityId: ok.body.data.id } });
    expect((await http().delete(`/api/files/${file.id}`).set(as('sachini'))).status).toBe(400);
    expect(c.status).toBe(201);
  });

  it('16-19: a lead counts once for ever; follow-up stages need their own evidence', async () => {
    const { id } = await assigned();
    await contacted(id);
    const before = (await dash('acquisition', ids.sachini!)).counts;
    for (let i = 0; i < 3; i++) await call(id);
    let after = (await dash('acquisition', ids.sachini!)).counts;
    expect([after.contacts - before.contacts, after.calls - before.calls]).toEqual([0, 3]);
    expect((await move(id, 'follow_up_2')).status).toBe(422);
    expect((await move(id, 'follow_up_1')).status).toBe(422);
    const f1 = await followUpCall(id);
    expect((await move(id, 'follow_up_1')).status).toBe(200);
    expect((await prisma.salesCall.findUniqueOrThrow({ where: { id: f1 } })).validatedAt).toBeTruthy();
    // The call used for Follow-up 01 cannot be used again for Follow-up 02.
    expect((await move(id, 'follow_up_2')).status).toBe(422);
    await followUpCall(id, { meetingStatus: 'Meeting arranged', noMeetingReason: null });
    expect(JSON.stringify((await move(id, 'follow_up_2')).body)).toContain('package discussion');
    await followUpCall(id, { packageStatus: 'Package A discussed', objections: 'Price' });
    expect((await move(id, 'follow_up_2')).status).toBe(200);
    after = (await dash('acquisition', ids.sachini!)).counts;
    expect(after.contacts).toBe(before.contacts);
    expect(after.follow_up_activities - before.follow_up_activities).toBeGreaterThanOrEqual(3);
    // Moved back by a manager and contacted again: still one contact.
    expect((await move(id, 'contacted', { correction: true, note: 'Entered by mistake' })).status).toBe(422);
    expect((await move(id, 'contacted', { correction: true, note: 'Entered by mistake' }, 'sm')).status).toBe(200);
    expect((await move(id, 'new', { correction: true, note: 'Start again please' }, 'sm')).status).toBe(422);
    expect(await contacts(id)).toBe(1);
  });

  it('20-21: stage duration warnings start at assignment, are sent once and never move the lead', async () => {
    const r = await research(), { id } = await assigned();
    await prisma.lead.update({ where: { id }, data: { stageEnteredAt: new Date(Date.now() - 3 * 86_400_000) } });
    await prisma.leadResearch.update({ where: { id: r.body.data.id }, data: { createdAt: new Date(Date.now() - 30 * 86_400_000) } });
    await sweeps.stageDurationSweep(); await sweeps.stageDurationSweep();
    expect(await prisma.notification.count({ where: { userId: ids.sachini, type: 'sales.warning.stage', entityId: id } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: ids.sm, type: 'sales.warning.stage_summary' } })).toBe(1);
    // Editing does not restart the timer.
    await http().patch(`/api/sales/leads/${id}/details`).set(as('sachini')).send({ requirements: 'Needs a shop page' });
    const card = (await http().get('/api/sales/pipeline').set(as('sachini'))).body.data.leads.find((l: { id: number }) => l.id === id);
    expect(card.clock).toMatchObject({ state: 'exceeded', overdueDays: 1 });
    expect((await lead(id)).stage.key).toBe('new');
    const list = await http().get('/api/sales/performance/records').set(as('sm')).query({ metric: 'overdue_leads' });
    expect(list.body.data.some((x: { leadId: number }) => x.leadId === id)).toBe(true);
    // Overdue follow-up: shown in the list with its notices.
    const late = await assigned();
    await contacted(late.id);
    await prisma.lead.update({ where: { id: late.id }, data: { nextFollowUpAt: new Date(Date.now() - 2 * 86_400_000) } });
    await sweeps.salesUpkeep();
    await (await import('../../modules/leads/service.js')).overdueFollowUpSweep();
    const over = (await http().get('/api/sales/follow-ups').set(as('sachini')).query({ status: 'overdue' })).body.data;
    expect(over.find((x: { leadId: number }) => x.leadId === late.id)).toMatchObject({ status: 'overdue', user: 'sachini' });
    expect(over.find((x: { leadId: number }) => x.leadId === late.id).notices.length).toBe(2);
    expect((await http().get('/api/sales/follow-ups').set(as('sachini')).query({ userId: ids.sales2 })).status).toBe(403);
  });

  it('22-23: Lost needs a category and an explanation, and sends one email per recipient', async () => {
    const settings = (await http().get('/api/sales/settings').set(as('sm'))).body.data;
    expect((await http().get('/api/sales/settings').set(as('sachini'))).status).toBe(403);
    expect((await http().put('/api/sales/settings').set(as('sm')).send({ ...settings, lostRecipients: [ids.sm] })).status).toBe(200);
    (await import('../../lib/services.js')).clearSettingsCache();
    await drain(); sendEmail.mockClear();
    const { id } = await assigned();
    await contacted(id);
    expect((await move(id, 'lost')).body.error.message).toContain('A Lost reason must be provided.');
    expect((await move(id, 'lost', { lostCategory: 'Budget limitation', lostReason: 'Budget' })).status).toBe(422);
    expect((await move(id, 'lost', { lostCategory: 'Unreachable after required contact attempts', lostReason: 'Nobody picks up the phone any more' })).status).toBe(422);
    const body = { lostCategory: 'Budget limitation', lostReason: 'The owner has frozen all spending until June.' };
    await Promise.all([move(id, 'lost', body), move(id, 'lost', body)]);
    await drain();
    const mails = sendEmail.mock.calls.filter((c) => String(c[1]).startsWith('Lead lost'));
    expect(mails).toHaveLength(1);
    expect(mails[0]![0]).toBe('sm@test.local');
    for (const t of ['Budget limitation', 'frozen all spending', 'Package A: Starter', 'Contacted', `/sales/leads/${id}`]) expect(mails[0]![2]).toContain(t);
    expect(await prisma.leadLostEvent.count({ where: { leadId: id } })).toBe(1);
    expect((await lead(id))).toMatchObject({ lostCategory: 'Budget limitation', nextFollowUpAt: null });
  });

  it('24, 38: a conversion counts one win; invoices and slips are not revenue', async () => {
    const { id } = await assigned();
    const wide = { from: addDays(today, -1), to: today }, get = async () => (await http().get('/api/sales/performance/management').set(as('admin')).query(wide)).body.data;
    const start = await get();
    await contacted(id);
    expect((await move(id, 'won')).status).toBe(400);
    const service = await prisma.service.findFirst();
    const convert = () => http().post(`/api/sales/leads/${id}/convert`).set(as('admin')).send({ packageId: ids.package, price: '45000', billingCycle: 'monthly', startDate: today, projectName: 'Win project', projectType: 'social_media', serviceId: service?.id, createInvoice: false });
    const first = await convert();
    expect(first.body.error?.message).toBeUndefined();
    expect((await convert()).status).toBeGreaterThanOrEqual(400);
    const won = await get();
    expect(won.counts.won - start.counts.won).toBe(1);
    expect(await prisma.leadWinEvent.findUniqueOrThrow({ where: { leadId: id } })).toMatchObject({ userId: ids.sachini });
    const clientId = (await lead(id)).clientId!;
    const inv = (await http().post('/api/finance/invoices').set(as('finance')).send({ clientId, issueDate: today, dueDate: addDays(today, 10), description: 'Work', items: [{ description: 'Service', quantity: '1', unitPrice: '45000' }], requestKey: key() })).body.data;
    let f = (await get()).finance;
    expect([f.invoiced, f.verified, f.outstanding]).toEqual(['45000.00', '0.00', '45000.00']);
    await http().post(`/api/finance/invoices/${inv.id}/receipts`).set(as('finance')).send({ amount: '20000', date: today, bankAccount: '1010', requestKey: key() });
    f = (await get()).finance;
    expect([f.invoiced, f.verified, f.outstanding, f.recognised]).toEqual(['45000.00', '20000.00', '25000.00', '45000.00']);
    const receipts = await prisma.receipt.aggregate({ where: { voidJournalId: null, invoice: { clientId } }, _sum: { amount: true } });
    expect(Number(f.verified)).toBe(Number(receipts._sum.amount));
    // Later purchases are transactions, not another win.
    expect((await get()).counts.won).toBe(won.counts.won);
  });

  it('24b: with "payment verified" as the rule the win waits for finance', async () => {
    const s = (await http().get('/api/sales/settings').set(as('sm'))).body.data;
    await http().put('/api/sales/settings').set(as('sm')).send({ ...s, wonCriterion: 'payment_verified' });
    (await import('../../lib/services.js')).clearSettingsCache();
    const { id } = await assigned();
    await contacted(id);
    const c = await http().post(`/api/sales/leads/${id}/convert`).set(as('admin')).send({ packageId: ids.package, price: '30000', billingCycle: 'monthly', startDate: today, projectName: 'Pending project', projectType: 'social_media' });
    expect(c.body.error?.message).toBeUndefined();
    expect((await lead(id)).stage.key).toBe('payment_pending');
    expect(await prisma.leadWinEvent.count({ where: { leadId: id } })).toBe(0);
    const clientId = (await lead(id)).clientId!;
    const inv = (await http().post('/api/finance/invoices').set(as('finance')).send({ clientId, issueDate: today, dueDate: addDays(today, 10), description: 'Work', items: [{ description: 'Service', quantity: '1', unitPrice: '30000' }], requestKey: key() })).body.data;
    await svc.confirmPaidWins();
    expect((await lead(id)).stage.key).toBe('payment_pending');
    await http().post(`/api/finance/invoices/${inv.id}/receipts`).set(as('finance')).send({ amount: '30000', date: today, bankAccount: '1010', requestKey: key() });
    expect((await lead(id)).stage.key).toBe('won');
    await svc.confirmPaidWins();
    expect(await prisma.leadWinEvent.count({ where: { leadId: id } })).toBe(1);
    await http().put('/api/sales/settings').set(as('sm')).send({ ...s, wonCriterion: 'deal_confirmed' });
    (await import('../../lib/services.js')).clearSettingsCache();
  });

  it('25-32: targets of 20 a day and 500 a month, 30 and 720 for research, with dated history', async () => {
    const set = (body: object, who = 'sm') => http().post('/api/sales/targets').set(as(who)).send({ effectiveFrom: today, ...body });
    expect((await set({ type: 'acquisition', userId: ids.sachini, daily: 20 }, 'sachini')).status).toBe(403);
    expect((await set({ type: 'acquisition', userId: ids.sachini, daily: 20, monthly: 500, workingDays: 25, monthlyWins: 50 })).status).toBe(201);
    expect((await set({ type: 'research', userId: ids.researcher, daily: 30, monthly: 720 })).status).toBe(201);
    // The targets start today, so this week plans only the days from today on.
    const left = Math.round((Date.parse(periodWindow('weekly', today).end) - Date.parse(today)) / 86_400_000) + 1;
    const a = await dash('acquisition', ids.sachini!), r = await dash('research', ids.researcher!);
    expect(a.periods.map((p: { target: number }) => p.target)).toEqual([20, 20 * left, 500]);
    expect(a.wins.target).toBe(50);
    expect(r.periods.map((p: { target: number }) => p.target)).toEqual([30, 30 * left, 720]);
    for (const p of a.periods) expect(p.remaining).toBe(Math.max(0, p.target - p.actual));
    expect(a.periods[0].actual).toBe(await prisma.leadContactEvent.count({ where: { userId: ids.sachini, voidedAt: null } }));
    expect(a.warnings.map((w: { message: string }) => w.message).join(' ')).toMatch(/Daily target is incomplete|target was missed/);
    // No setting before today: yesterday has no target and cannot be missed.
    expect((await http().get('/api/sales/performance/missed').set(as('sm')).query({ from: addDays(today, -5), to: addDays(today, -1) })).body.data).toEqual([]);
    // 25 working days × 20 without an explicit monthly figure.
    expect((await set({ type: 'acquisition', userId: ids.sales2, daily: 20, workingDays: 25, effectiveFrom: addDays(today, -10), reason: 'Agreed last week' })).status).toBe(201);
    expect((await dash('acquisition', ids.sales2!)).periods[2].target).toBe(500);
    // A later change leaves the past alone.
    expect((await set({ type: 'acquisition', userId: ids.sales2, daily: 5 })).status).toBe(400);
    expect((await set({ type: 'acquisition', userId: ids.sales2, daily: 5, reason: 'Part time from today' })).status).toBe(201);
    const people = await perf.loadPeople({ id: ids.sales2 }), ctx = await perf.PerformanceContext.load(people, addDays(today, -10), today);
    expect([addDays(today, -1), today].map((d) => ctx.planned(people[0]!, 'acquisition', 'daily', d).target)).toEqual([20, 5]);
    const missed = (await http().get('/api/sales/performance/missed').set(as('sm')).query({ from: addDays(today, -3), to: addDays(today, -1), userId: ids.sales2 })).body.data;
    expect(missed).toHaveLength(3);
    expect(missed[0]).toMatchObject({ target: 20, shortfall: 20 });
    // A holiday removes the target of that day.
    await prisma.holiday.create({ data: { date: new Date(`${addDays(today, -2)}T00:00:00Z`), name: 'Poya' } });
    expect((await http().get('/api/sales/performance/missed').set(as('sm')).query({ from: addDays(today, -3), to: addDays(today, -1), userId: ids.sales2 })).body.data).toHaveLength(2);
    // End-of-day warning: nothing final before the working day ends, once afterwards.
    const noon = new Date(`${today}T12:00:00+05:30`), night = new Date(`${today}T20:00:00+05:30`);
    await sweeps.targetWarningSweep('evening', noon);
    expect(await prisma.notification.count({ where: { type: 'sales.warning.missed' } })).toBe(0);
    await sweeps.targetWarningSweep('evening', night); await sweeps.targetWarningSweep('evening', night);
    expect(await prisma.notification.count({ where: { type: 'sales.warning.missed', userId: ids.sachini } })).toBe(1);
    expect(await prisma.notification.count({ where: { type: 'sales.warning.missed_summary', userId: ids.sm } })).toBe(1);
  });

  it('33-35: individual permissions are enforced by the server', async () => {
    const r1 = await research(), r2 = await research();
    const role = await prisma.role.create({ data: { key: 'coordinator', name: 'Coordinator' } });
    await prisma.rolePermission.createMany({ data: [{ roleId: role.id, permission: 'research.view', scope: 'all' }, { roleId: role.id, permission: 'leads.assign', scope: 'all' }] });
    const before = await prisma.user.findUniqueOrThrow({ where: { id: ids.finance } });
    await prisma.user.update({ where: { id: ids.finance }, data: { roleId: role.id } });
    const { invalidatePrincipal } = await import('../../middleware/auth.js');
    const login = async () => { invalidatePrincipal(ids.finance!); tokens.finance = (await http().post('/api/auth/login').send({ email: 'finance@test.local', password: 'Test-Password-123' })).body.accessToken; };
    await login();
    expect((await assign([r1.body.data.id, r2.body.data.id], ids.sachini!, 'finance')).status).toBe(403);
    const ok = await assign([r1.body.data.id], ids.sachini!, 'finance');
    expect(ok.status).toBe(200);
    expect((await http().post('/api/sales/leads/bulk-reassign').set(as('finance')).send({ leads: [{ id: ok.body.data.leads[0].leadId, ownerId: ids.sachini }], ownerId: ids.sales2, reason: 'Not allowed' })).status).toBe(403);
    expect((await http().post('/api/research').set(as('finance')).send(business())).status).toBe(403);
    expect((await http().get('/api/sales/performance/management').set(as('finance'))).status).toBe(403);
    await prisma.user.update({ where: { id: ids.finance }, data: { roleId: before.roleId } });
    await login();
    // Own figures only, own leads only, and no way round the stage rules.
    expect((await http().get(`/api/sales/performance/employee/${ids.sales2}`).set(as('sachini')).query({ type: 'acquisition' })).status).toBe(403);
    expect((await http().get('/api/sales/performance/records').set(as('sachini')).query({ metric: 'contacts' })).status).toBe(403);
    const { id } = await assigned(), stage = await prisma.pipelineStage.findUniqueOrThrow({ where: { key: 'contacted' } });
    expect((await http().patch(`/api/r/leads/${id}`).set(as('sachini')).send({ stageId: stage.id })).status).toBe(422);
    expect((await http().post('/api/r/leads').set(as('sachini')).send({ name: 'Skips New', stageId: stage.id })).status).toBe(400);
  });

  it('36-37, 40: every counter equals its records, the database and the reports, whatever is repeated', async () => {
    const q = { from: addDays(today, -1), to: today };
    const d = (await http().get('/api/sales/performance/management').set(as('sm')).query(q)).body.data;
    for (const metric of Object.keys(d.counts)) {
      const r = await http().get('/api/sales/performance/records').set(as('sm')).query({ metric, ...q });
      expect([metric, r.body.total]).toEqual([metric, d.counts[metric]]);
    }
    expect(d.counts.contacts).toBe(await prisma.leadContactEvent.count({ where: { voidedAt: null } }));
    expect(d.counts.research_total).toBe(await prisma.leadResearch.count({ where: { status: 'Active' } }));
    expect(d.counts.research_total).toBe(d.counts.research_all_assigned + d.counts.research_pool);
    expect(d.counts.pipeline_open).toBe(d.counts.stage_new + d.counts.stage_contacted + d.counts.stage_follow_up_1 + d.counts.stage_follow_up_2 + d.counts.stage_operational);
    expect(d.counts.calls).toBe(d.counts.calls_answered + d.counts.calls_unanswered);
    expect(d.employees.reduce((s: number, e: { contacts: number }) => s + e.contacts, 0)).toBe(d.counts.contacts);
    expect((await http().get('/api/sales/performance/records').set(as('sm')).query({ metric: 'contacts', from: '2020-01-01', to: '2020-01-31' })).body.total).toBe(0);
    const reports = (await http().get('/api/reports').set(as('sm'))).body.data.map((r: { key: string }) => r.key) as string[];
    const wanted = ['daily-lead-research', 'daily-customer-acquisition', 'weekly-employee-performance', 'monthly-employee-performance', 'lead-assignments', 'overdue-leads', 'follow-up-completion', 'won-leads', 'lost-leads', 'campaign-performance', 'industry-performance', 'sales-department', 'missed-targets', 'research-recap'];
    expect(reports).toEqual(expect.arrayContaining(wanted));
    for (const k of wanted) expect([k, (await http().get(`/api/reports/${k}`).set(as('sm')).query(q)).status]).toEqual([k, 200]);
    const daily = (await http().get('/api/reports/daily-customer-acquisition').set(as('sm')).query(q)).body.data;
    expect(daily.reduce((s: number, x: { contacted: number }) => s + x.contacted, 0)).toBe(d.counts.contacts);
    const month = periodWindow('monthly', today), monthly = (await http().get('/api/reports/monthly-employee-performance').set(as('sm')).query({ from: month.start, to: month.end })).body.data;
    expect(monthly.find((x: { employee: string; type: string }) => x.employee === 'sachini' && x.type === 'Customer acquisition')).toMatchObject({ target: 500, winTarget: 50 });
  });

  it('salesperson leads report: super administrator only, all leads of one person, same rows in every format', async () => {
    const url = '/api/sales/salesperson-leads', read = (q: object, who = 'admin') => http().get(url).set(as(who)).query({ userId: ids.sachini, by: 'assigned', ...q });
    for (const who of ['sm', 'sachini', 'researcher']) { expect((await read({}, who)).status).toBe(403); expect((await read({ format: 'csv' }, who)).status).toBe(403); expect((await http().get(`${url}/people`).set(as(who))).status).toBe(403); }
    const where = { ownerId: ids.sachini!, archived: false }, mine = await prisma.lead.findMany({ where, include: { stage: true }, orderBy: { id: 'desc' } });
    expect(mine.length).toBeGreaterThan(0);
    const all = (await read({})).body;
    expect([all.total, all.stages.reduce((a: number, s: { count: number }) => a + s.count, 0)]).toEqual([mine.length, mine.length]);
    expect(all.data.map((r: { id: number }) => r.id)).toEqual(mine.slice(0, 50).map((l) => l.id));
    expect((await http().get(`${url}/people`).set(as('admin'))).body.data.find((p: { id: number }) => p.id === ids.sachini).leads.assigned).toBe(mine.length);
    const stageId = mine[0]!.stageId, inStage = mine.filter((l) => l.stageId === stageId).length;
    expect((await read({ stageId })).body.total).toBe(inStage);
    expect((await read({ to: '2020-01-01' })).body.total).toBe(0);
    expect((await read({ from: today, to: today })).body.total).toBe(mine.filter((l) => localYmd(l.createdAt) === today).length);
    expect((await read({ from: today, to: '2020-01-01' })).status).toBe(400);
    const csv = await read({ format: 'csv' }), refs = mine.map((l) => l.referenceNo);
    expect(csv.headers['content-disposition']).toMatch(/leads-sachini-.*\.csv/);
    for (const r of refs) expect(csv.text).toContain(r);
    const other = await prisma.lead.findFirst({ where: { ownerId: { not: ids.sachini! } } });
    if (other) expect(csv.text).not.toContain(other.referenceNo);
    for (const [format, magic] of [['xlsx', 'PK'], ['pdf', '%PDF']] as const) { const r = await read({ format }).buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (x: Buffer) => b.push(x)); res.on('end', () => cb(null, Buffer.concat(b))); }); expect([r.status, (r.body as Buffer).subarray(0, magic.length).toString()]).toEqual([200, magic]); }
    // Created by: a lead Sachini added for a colleague, and leads that came from research.
    const added = await http().post('/api/r/leads').set(as('sachini')).send({ name: `Own find ${key().slice(0, 8)}`, phone: '0719876543', stageId: mine[0]!.stageId });
    expect(added.status).toBe(201); await prisma.lead.update({ where: { id: added.body.data.id }, data: { ownerId: ids.sales2 } });
    const list = async (q: object) => (await read(q)).body, idsOf = (b: { data: { id: number }[] }) => b.data.map((r) => r.id);
    expect((await list({ by: 'created' })).data).toMatchObject([{ id: added.body.data.id, createdBy: 'sachini', owner: 'sales2' }]);
    expect((await list({})).total).toBe(mine.length);
    expect((await list({ by: 'any' })).total).toBe(mine.length + 1);
    expect(idsOf(await list({ by: undefined }))).toContain(added.body.data.id);
    // Everything the researcher added: pipeline leads once, and research that never reached the pipeline.
    const open = await research(), draft = await http().post('/api/research').set(as('researcher')).send({ companyName: `Draft ${key().slice(0, 8)}`, submit: false }); expect([open.status, draft.status]).toEqual([201, 201]);
    const raw = (d: object) => prisma.leadResearch.create({ data: { referenceNo: `RS-${key().slice(0, 8)}`, researcherId: ids.researcher!, companyName: `R ${key().slice(0, 8)}`, ...d } as never });
    const rejected = await raw({ status: 'Rejected' }), linked = await raw({ status: 'Active', linkedLeadId: added.body.data.id }), ownLead = await prisma.lead.findFirstOrThrow({ where: { createdById: ids.researcher, archived: false } }), twice = await raw({ status: 'Active', linkedLeadId: ownLead.id });
    const mineR = (q: object = {}) => list({ by: 'created', userId: ids.researcher, ...q }), found = await mineR();
    const [pipeline, loose] = await Promise.all([prisma.lead.count({ where: { createdById: ids.researcher, archived: false } }), prisma.leadResearch.count({ where: { researcherId: ids.researcher, lead: null } })]);
    // "twice" belongs to a lead that is in the list already.
    expect(found.total).toBe(pipeline + loose - 1); expect(found.stages.reduce((a: number, s: { count: number }) => a + s.count, 0)).toBe(found.total);
    for (const [stage, id, label] of [['unassigned', open.body.data.id, 'Not assigned yet'], ['draft', draft.body.data.id, 'Research draft'], ['rejected', rejected.id, 'Rejected'], ['linked', linked.id, `Linked to ${added.body.data.referenceNo}`]] as const) {
      const part = await mineR({ stageId: stage }); expect(part.data.find((r: { id: number }) => r.id === id)).toMatchObject({ kind: 'research', stage: label, createdBy: 'researcher' }); expect(part.total).toBe(found.stages.find((s: { id: string }) => s.id === stage).count);
    }
    expect((await mineR({ stageId: 'linked' })).data.map((r: { id: number }) => r.id)).not.toContain(twice.id);
    const full = (await read({ by: 'created', userId: ids.researcher, format: 'csv' })).text; for (const ref of [open.body.data.referenceNo, rejected.referenceNo, ownLead.referenceNo]) expect(full.split(ref)).toHaveLength(2);
    expect((await list({ userId: ids.researcher })).stages.some((s: { id: string }) => s.id === 'unassigned')).toBe(false);
    const counts = (await http().get(`${url}/people`).set(as('admin'))).body.data.find((p: { id: number }) => p.id === ids.researcher).leads;
    expect(counts).toMatchObject({ created: found.total, any: (await list({ by: 'any', userId: ids.researcher })).total });
    await prisma.leadResearch.deleteMany({ where: { id: { in: [rejected.id, linked.id, twice.id] } } });
    expect((await http().get(`${url}/people`).set(as('admin'))).body.data.find((p: { id: number }) => p.id === ids.sachini).leads).toEqual({ any: mine.length + 1, assigned: mine.length, created: 1 });
    // Campaign filter, in the list and in the download.
    const camp = await prisma.salesCampaign.findFirstOrThrow(), tagged = mine[1]!, before = tagged.campaignId;
    await prisma.lead.update({ where: { id: tagged.id }, data: { campaignId: camp.id } });
    const now = await prisma.lead.findMany({ where }), inCamp = now.filter((l) => l.campaignId === camp.id);
    const byCamp = await list({ campaign: camp.id });
    expect([byCamp.total, byCamp.stages.reduce((a: number, s: { count: number }) => a + s.count, 0)]).toEqual([inCamp.length, inCamp.length]); expect(idsOf(byCamp)).toContain(tagged.id);
    expect((await list({ campaign: 'none' })).total).toBe(now.filter((l) => l.campaignId === null).length);
    const sheet = (await read({ campaign: camp.id, format: 'csv' })).text; expect(sheet).toContain(tagged.referenceNo); expect(sheet.trim().split('\n')).toHaveLength(inCamp.length + 1);
    expect((await read({ campaign: 'x' })).status).toBe(422);
    await prisma.lead.update({ where: { id: tagged.id }, data: { campaignId: before } });
    const hidden = await assigned(); await prisma.lead.update({ where: { id: hidden.id }, data: { archived: true } });
    expect([(await read({})).body.total, (await read({ archived: 'true' })).body.total]).toEqual([mine.length, mine.length + (await prisma.lead.count({ where: { ownerId: ids.sachini!, archived: true } }))]);
    expect(await prisma.auditLog.count({ where: { action: 'report.exported', entityId: 'salesperson-leads', userId: ids.admin } })).toBe(5);
  });

  it('bulk assignment: several phone numbers fit, long old notes fit, and one broken lead never stops the others', async () => {
    const raw = (d: object) => prisma.leadResearch.create({ data: { referenceNo: `RS-${key().slice(0, 8)}`, researcherId: ids.researcher!, companyName: `Bulk ${key().slice(0, 13)}`, status: 'Active', ...d } as never });
    const phones = '077 123 4567 / 071 234 5678 / 011 234 5678 / 0812 345 678', first = await raw({}), long = await raw({ phone: phones }), wa = await raw({ whatsapp: phones });
    const old = await raw({ description: 'අ'.repeat(8000), problems: 'අ'.repeat(8000), findings: 'අ'.repeat(8000) }), last = await raw({});
    const r = await assign([first.id, long.id, wa.id, old.id, last.id], ids.sachini!);
    expect([r.status, r.body.data?.assigned, r.body.data?.failed]).toEqual([200, 5, []]);
    expect((await prisma.lead.findUniqueOrThrow({ where: { researchId: long.id } })).phone).toBe(phones);
    // A campaign that no longer exists makes the database refuse the middle lead.
    const a = await raw({}), broken = await raw({ campaignId: 99999999 }), z = await raw({}), part = await assign([a.id, broken.id, z.id], ids.sachini!);
    expect([part.status, part.body.data.assigned]).toEqual([200, 2]);
    expect(part.body.data.failed).toEqual([{ id: broken.id, message: expect.stringContaining(`${broken.companyName} could not be assigned`) }]);
    expect(await prisma.lead.count({ where: { researchId: { in: [a.id, z.id] }, ownerId: ids.sachini } })).toBe(2); expect(await prisma.lead.count({ where: { researchId: broken.id } })).toBe(0);
    expect((await assign([broken.id], ids.sachini!)).body.error.message).toContain(broken.companyName);
  });

  it('39: legacy records stay open and readable and never create a new contact', async () => {
    const stage = await prisma.pipelineStage.findUniqueOrThrow({ where: { key: 'contacted' } });
    const old = await prisma.lead.create({ data: { referenceNo: 'OLD-1', name: 'Old customer', stageId: stage.id, ownerId: ids.sachini, legacy: true, legacyContact: true, stageEnteredAt: new Date() } });
    await prisma.leadResearch.create({ data: { referenceNo: 'OLD-RS-1', researcherId: ids.researcher!, companyName: 'Old research', status: 'Active', legacy: true, legacyStatus: 'Approved', approvedById: ids.sm, approvedAt: new Date('2026-01-01'), description: 'Old description' } });
    const r = (await http().get('/api/research').set(as('sm')).query({ scope: 'all', q: 'OLD-RS-1' })).body.data[0];
    expect(r).toMatchObject({ legacy: true, legacyStatus: 'Approved' });
    expect((await http().get(`/api/research/${r.id}`).set(as('sm'))).body.data).toMatchObject({ description: 'Old description', approvedById: ids.sm });
    await followUpCall(old.id);
    expect((await move(old.id, 'follow_up_1')).status).toBe(200);
    expect(await contacts(old.id)).toBe(0);
  });

  it('T15, T35-T37: corrections, plans, carry-forward and the monthly recap', async () => {
    const { id } = await assigned();
    await contacted(id);
    const before = (await dash('acquisition', ids.sachini!)).counts.contacts;
    const wrong = { kind: 'contact', reason: 'Wrong number was called' };
    expect((await http().post(`/api/sales/leads/${id}/void`).set(as('sachini')).send(wrong)).status).toBe(403);
    expect((await http().post(`/api/sales/leads/${id}/void`).set(as('sm')).send(wrong)).status).toBe(200);
    expect((await dash('acquisition', ids.sachini!)).counts.contacts).toBe(before - 1);
    expect(await prisma.auditLog.count({ where: { action: 'sales.contact_voided', entityId: String(id) } })).toBe(1);
    const plan = { userId: ids.sachini, period: 'monthly', date: today, workingDays: 22, contactTarget: 440, winTarget: 44, revenueTarget: '1000000', industries: ['Retail'] };
    expect((await http().put('/api/sales/plans').set(as('sachini')).send(plan)).status).toBe(403);
    expect((await http().put('/api/sales/plans').set(as('sm')).send(plan)).status).toBe(200);
    const view = (await http().get('/api/sales/plans').set(as('sachini')).query({ userId: ids.sachini, period: 'monthly', date: today })).body.data;
    expect(view.lines.find((l: { key: string }) => l.key === 'contacts')).toMatchObject({ planned: 440, actual: before - 1 });
    expect(view.canEdit).toBe(false);
    expect((await dash('acquisition', ids.sachini!)).periods[2].target).toBe(440);
    const next = (await http().get('/api/sales/plans').set(as('sm')).query({ userId: ids.sachini, period: 'monthly', date: addDays(periodWindow('monthly', today).end, 1) })).body.data;
    expect(next.carry.groups.map((g: { key: string }) => g.key)).toContain('uncontacted');
    expect(next.lines.find((l: { key: string }) => l.key === 'contacts')).toMatchObject({ planned: 500, actual: 0 });
    expect((await http().put(`/api/sales/recaps/${today.slice(0, 7)}`).set(as('researcher')).send({ observations: 'Many cafés without a menu page' })).status).toBe(200);
    const recap = (await http().get(`/api/sales/recaps/${ids.researcher}/${today.slice(0, 7)}`).set(as('sm'))).body.data;
    expect(recap.recap.observations).toContain('cafés');
    expect(recap.figures.periods[2].actual).toBe(await prisma.leadResearch.count({ where: { researcherId: ids.researcher, validAt: { not: null } } }));
  });
});
