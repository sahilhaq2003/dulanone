/** Leads, follow-ups, overdue emails, notifications and slip verification against an ISOLATED test database. */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';

const TEST_DB = process.env.TEST_DATABASE_URL;
const run = TEST_DB && !/dulanpro_dp1|prod/i.test(TEST_DB) ? describe : describe.skip;
const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('../../integrations/index.js', async (orig) => ({ ...(await orig<object>()), sendEmail }));

run('Leads, follow-ups and payments (integration)', () => {
  let request: typeof import('supertest');
  let app: import('express').Express;
  let prisma: typeof import('../../lib/core.js').prisma;
  let worker: typeof import('../../jobs/worker.js');
  let leads: typeof import('../../modules/leads/service.js');
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const key = () => crypto.randomBytes(16).toString('hex');
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });
  const http = () => request(app);
  const drain = async () => { while (await worker.runOnce()) { /* next job */ } };
  const lead = (id: number) => prisma.lead.findUniqueOrThrow({ where: { id } });
  const mk = async (data: Record<string, unknown>) => prisma.lead.create({ data: { referenceNo: `T-${key().slice(0, 10)}`, name: `Lead ${key().slice(0, 6)}`, stageId: 1, ...data } as never });
  const ago = (h: number) => new Date(Date.now() - h * 3_600_000);

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB;
    process.env.NODE_ENV = 'test';
    process.env.JWT_ACCESS_SECRET ??= crypto.randomBytes(48).toString('base64url');
    process.env.DATA_ENCRYPTION_KEY ??= crypto.randomBytes(32).toString('base64');
    process.env.STORAGE_DIR = './storage-test';
    process.env.JOBS_IN_PROCESS = 'false';
    execSync('npx prisma migrate reset --force --skip-seed', { env: { ...process.env, DATABASE_URL: TEST_DB }, stdio: 'ignore' });
    request = (await import('supertest')).default;
    ({ prisma } = await import('../../lib/core.js'));
    await (await import('../../seed/seed.js')).seed();
    const { hashPassword } = await import('../../modules/auth/router.js');
    const { roleId } = await import('@dulan/domain');
    const pw = await hashPassword('Test-Password-123');
    for (const [name, role] of [['admin', 'super_admin'], ['mm', 'marketing_manager'], ['ops', 'operations_manager'], ['sales1', 'sales_executive'], ['sales2', 'sales_executive'], ['researcher', 'research_executive'], ['finance', 'finance_officer']] as const) {
      ids[name] = (await prisma.user.create({ data: { name, email: `${name}@test.local`, passwordHash: pw, roleId: roleId(role) } })).id;
    }
    await prisma.account.createMany({ data: [{ code: '1010', name: 'Bank', type: 'ASSET', isBank: true }, { code: '1100', name: 'Receivable', type: 'ASSET' }, { code: '2000', name: 'Payable', type: 'LIABILITY' }, { code: '2200', name: 'Output VAT', type: 'LIABILITY' }, { code: '4000', name: 'Revenue', type: 'INCOME' }] });
    ids.client = (await prisma.client.create({ data: { referenceNo: 'DP-CL-T-9', name: 'Paying client', status: 'Active' } })).id;
    ids.campaign = (await prisma.salesCampaign.create({ data: { code: 'T-HOTEL', name: 'Hotel outreach', status: 'Active' } })).id;
    ids.locked = (await prisma.salesCampaign.create({ data: { code: 'T-LOCK', name: 'Secret plan', status: 'Active', locked: true } })).id;
    app = (await import('../../app.js')).createApp();
    worker = await import('../../jobs/worker.js');
    leads = await import('../../modules/leads/service.js');
    for (const who of ['admin', 'mm', 'ops', 'sales1', 'sales2', 'researcher', 'finance']) tokens[who] = (await http().post('/api/auth/login').send({ email: `${who}@test.local`, password: 'Test-Password-123' })).body.accessToken;
  }, 120_000);
  afterAll(async () => { await prisma?.$disconnect(); });

  it('researched lead: campaign, outreach and assignment reach the pipeline once, with history', async () => {
    const id = (await http().post('/api/research').set(as('researcher')).send({})).body.data.id;
    await http().put(`/api/research/${id}`).set(as('researcher')).send({ campaignId: ids.campaign, companyName: 'Sun Hotel', industry: 'Tourism', businessType: 'Hotel', city: 'Galle', contactPerson: 'Owner', phone: '0771112223', email: 'hello@sunhotel.test', website: 'https://sunhotel.test', services: ['Social Media Marketing'], researchNotes: 'Small hotel without online booking.', sourcePlatform: 'Google Maps', sourceUrls: ['https://maps.example.test/sun-hotel'], priority: 'High' });
    const send = (method: string, status = 'confirmed') => http().post(`/api/research/${id}/communications`).set(as('researcher')).send({ method, status });
    // Opening WhatsApp is not the same as sending a message.
    expect((await send('whatsapp', 'opened')).status).toBe(201);
    expect((await http().get(`/api/research/${id}`).set(as('researcher'))).body.data.comm.whatsapp).toBeNull();
    // Five clicks at once give one record.
    const clicks = await Promise.all(Array.from({ length: 5 }, () => send('whatsapp')));
    expect(clicks.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await prisma.leadCommunication.count({ where: { researchId: id, status: 'confirmed' } })).toBe(1);
    expect((await send('email')).status).toBe(201);
    expect((await send('contact_form')).status).toBe(201);
    expect((await http().post(`/api/research/${id}/submit`).set(as('researcher'))).status).toBe(200);

    const listed = await http().get('/api/research').set(as('mm')).query({ scope: 'all', campaign: ids.campaign, comm: 'contact_form', assignedTo: 'none', status: '' });
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0]).toMatchObject({ campaign: 'Hotel outreach', companyName: 'Sun Hotel' });
    expect((await http().get('/api/research').set(as('mm')).query({ scope: 'all', comm: 'none' })).body.data).toHaveLength(0);

    const ok = await http().post('/api/research/assign').set(as('mm')).send({ ids: [id], ownerId: ids.sales1 });
    expect(ok.status).toBe(200);
    ids.lead = ok.body.data.leads[0].leadId;
    const row = (await http().get('/api/sales/pipeline').set(as('sales1'))).body.data.leads.find((l: { id: number }) => l.id === ids.lead);
    expect(row).toMatchObject({ name: 'Sun Hotel', campaign: { id: ids.campaign, name: 'Hotel outreach' }, priority: 'High', owner: { id: ids.sales1 } });
    for (const m of ['whatsapp', 'email', 'contact_form']) expect(row.comm[m]).toBeTruthy();
    // A new lead is due today, not overdue the moment it is assigned.
    expect(leads.isOverdue(await lead(ids.lead))).toBe(false);
    const profile = (await http().get(`/api/sales/leads/${ids.lead}/profile`).set(as('sales1'))).body.data;
    expect(profile.communications).toHaveLength(4);
    expect(profile.research.website).toBe('https://sunhotel.test');
    expect(await prisma.notification.count({ where: { userId: ids.sales1, type: 'lead.assigned', entityId: ids.lead } })).toBe(1);
  });

  it('research for a business already in the pipeline updates that lead instead of adding one', async () => {
    const id = (await http().post('/api/research').set(as('researcher')).send({})).body.data.id;
    await http().put(`/api/research/${id}`).set(as('researcher')).send({ companyName: 'Sun Hotel', industry: 'Tourism', businessType: 'Hotel', city: 'Galle', phone: '0771112223', services: ['Social Media Marketing'], researchNotes: 'Same hotel found on Facebook.', sourcePlatform: 'Facebook', sourceUrls: ['https://facebook.example.test/sun-hotel'] });
    expect((await http().post(`/api/research/${id}/submit`).set(as('researcher'))).body.error.code).toBe('DUPLICATE_BUSINESS');
    // Records from before the duplicate check are already active: assigning them uses the existing lead.
    await prisma.leadResearch.update({ where: { id }, data: { status: 'Active', legacy: true } });
    const r = await http().post('/api/research/assign').set(as('mm')).send({ ids: [id], ownerId: ids.sales1 });
    expect(r.body.data.leads[0]).toMatchObject({ linked: true, leadId: ids.lead });
    expect(await prisma.lead.count({ where: { name: 'Sun Hotel' } })).toBe(1);
    expect((await lead(ids.lead)).campaignId).toBe(ids.campaign);
  });

  it('reassigning keeps campaign and history, moves access and alerts both people', async () => {
    const before = await prisma.activity.count({ where: { entityType: 'lead', entityId: ids.lead } });
    expect((await http().post(`/api/sales/leads/${ids.lead}/reassign`).set(as('sales1')).send({ ownerId: ids.sales2, commMethod: 'outbound', reason: 'Not allowed' })).status).toBe(403);
    expect((await http().patch(`/api/r/leads/${ids.lead}`).set(as('sales1')).send({ ownerId: ids.sales2 })).status).toBe(403);
    expect((await http().post(`/api/sales/leads/${ids.lead}/reassign`).set(as('mm')).send({ ownerId: ids.sales2, commMethod: 'outbound', reason: 'Region change' })).status).toBe(200);
    expect(await lead(ids.lead)).toMatchObject({ ownerId: ids.sales2, campaignId: ids.campaign });
    expect(await prisma.activity.count({ where: { entityType: 'lead', entityId: ids.lead } })).toBe(before + 1);
    expect((await http().get(`/api/sales/leads/${ids.lead}/profile`).set(as('sales1'))).status).toBe(404);
    expect((await http().get(`/api/sales/leads/${ids.lead}/profile`).set(as('sales2'))).body.data.communications).toHaveLength(4);
    for (const who of ['sales1', 'sales2']) expect(await prisma.notification.count({ where: { userId: ids[who], type: 'lead.reassigned', entityId: ids.lead } })).toBe(1);
  });

  it('hides the name of a locked campaign from people without access', async () => {
    const l = await mk({ ownerId: ids.sales1, campaignId: ids.locked });
    const row = (await http().get('/api/sales/pipeline').set(as('sales1'))).body.data.leads.find((x: { id: number }) => x.id === l.id);
    expect(row.campaign.name).toBe('Restricted campaign');
    await mk({ ownerId: ids.sales1, campaignId: ids.campaign });
    const colours = (await http().get('/api/sales/lead-campaigns').set(as('sales1')).query({ ids: `${ids.locked},${ids.campaign}` })).body.data;
    expect(colours).toEqual([{ id: ids.campaign, name: 'Hotel outreach', color: null }]);
    const free = await mk({ ownerId: ids.sales1 });
    expect((await http().get('/api/sales/pipeline').set(as('sales1'))).body.data.leads.find((x: { id: number }) => x.id === free.id).campaign).toBeNull();
  });

  it('refuses a duplicate lead unless the user confirms', async () => {
    const body = { name: 'Another name', stageId: 1, phone: '+94 77 111 2223' };
    const r = await http().post('/api/r/leads').set(as('sales1')).send(body);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('DUPLICATE_LEAD');
    expect((await http().post('/api/r/leads?allowDuplicate=1').set(as('sales1')).send(body)).status).toBe(201);
  });

  it('follow-ups: schedule, notify, complete once, cancel with a reason', async () => {
    const l = await mk({ ownerId: ids.sales1 });
    const act = (who: string, body: object) => http().post(`/api/sales/leads/${l.id}/follow-up`).set(as(who)).send(body);
    const at = new Date(Date.now() + 3_600_000).toISOString();
    expect((await act('mm', { action: 'schedule', at: ago(1).toISOString() })).status).toBe(400);
    expect((await act('sales2', { action: 'schedule', at })).status).toBe(404);
    expect((await act('mm', { action: 'schedule', at })).status).toBe(200);
    expect(await prisma.notification.count({ where: { userId: ids.sales1, type: 'lead.followup_new', entityId: l.id } })).toBe(1);
    const done = await Promise.all([act('sales1', { action: 'complete' }), act('sales1', { action: 'complete' })]);
    expect(done.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await lead(l.id)).toMatchObject({ nextFollowUpAt: null, followUpStatus: 'completed', followUpClosedById: ids.sales1 });
    await act('sales1', { action: 'schedule', at });
    expect((await act('sales1', { action: 'cancel' })).status).toBe(400);
    expect((await act('sales1', { action: 'cancel', note: 'Client closed' })).status).toBe(200);
    expect((await lead(l.id)).followUpStatus).toBe('cancelled');
  });

  it('sends one email per overdue lead, never twice, and stops once handled', async () => {
    await prisma.lead.updateMany({ data: { nextFollowUpAt: null } });
    await drain();
    sendEmail.mockReset().mockResolvedValue('sent');
    const [a, b, c] = [await mk({ name: 'Overdue A', ownerId: ids.sales1, nextFollowUpAt: ago(2), campaignId: ids.campaign, contactPerson: 'Ms A' }), await mk({ name: 'Overdue B', ownerId: ids.sales1, nextFollowUpAt: ago(3) }), await mk({ name: 'Overdue C', ownerId: ids.sales2, nextFollowUpAt: ago(1) })];
    await mk({ name: 'Later', ownerId: ids.sales1, nextFollowUpAt: ago(-2) });
    await Promise.all([leads.overdueFollowUpSweep(), leads.overdueFollowUpSweep()]);
    await leads.overdueFollowUpSweep();
    // C is finished between the check and the sending.
    await http().post(`/api/sales/leads/${c.id}/follow-up`).set(as('sales2')).send({ action: 'complete' });
    await drain();
    const calls = sendEmail.mock.calls.map(([to, subject]) => [to, subject]).sort();
    expect(calls).toEqual([['sales1@test.local', 'Overdue Client Follow-up – Overdue A'], ['sales1@test.local', 'Overdue Client Follow-up – Overdue B']]);
    expect(sendEmail.mock.calls.find((x) => x[1].endsWith('A'))![2]).toMatch(new RegExp(`Dear sales1,[\\s\\S]*Contact Person: Ms A[\\s\\S]*Related Campaign: Hotel outreach[\\s\\S]*Overdue Duration: 2 hours[\\s\\S]*/sales/leads/${a.id}`));
    expect((await prisma.emailOutbox.findFirstOrThrow({ where: { leadId: c.id } })).status).toBe('cancelled');
    expect(await prisma.notification.count({ where: { type: 'lead.followup_overdue', entityId: { in: [a.id, b.id] } } })).toBe(2);
    // Next reminder after the configured interval; a rescheduled lead is left alone.
    await http().post(`/api/sales/leads/${b.id}/follow-up`).set(as('sales1')).send({ action: 'schedule', at: ago(-72).toISOString() });
    await leads.overdueFollowUpSweep(new Date(Date.now() + 24 * 3_600_000));
    const again = await prisma.emailOutbox.findMany({ where: { leadId: { in: [a.id, b.id] } } });
    expect(again.filter((m) => m.leadId === a.id)).toHaveLength(2);
    expect(again.filter((m) => m.leadId === b.id)).toHaveLength(1);
    const dash = (await http().get('/api/sales/my-leads').set(as('sales1'))).body.data;
    expect(dash.overdue.map((l: { id: number }) => l.id)).toEqual([a.id]);
  });

  it('a failed email is recorded, retried and never marked as sent', async () => {
    await drain();
    sendEmail.mockReset().mockRejectedValue(new Error('SMTP refused'));
    const l = await mk({ name: 'Mail fails', ownerId: ids.sales1, nextFollowUpAt: ago(1) });
    await leads.overdueFollowUpSweep();
    const get = () => prisma.emailOutbox.findFirstOrThrow({ where: { leadId: l.id } });
    const retryNow = () => prisma.job.updateMany({ where: { status: 'FAILED' }, data: { runAt: ago(1) } });
    await drain();
    expect(await get()).toMatchObject({ status: 'retrying', attempts: 1, lastError: 'SMTP refused', sentAt: null });
    for (let i = 0; i < 4; i++) { await retryNow(); await drain(); }
    expect(await get()).toMatchObject({ status: 'failed', attempts: 5, sentAt: null });
    sendEmail.mockReset().mockResolvedValue('skipped');
    const s = await mk({ ownerId: ids.sales1, nextFollowUpAt: ago(1) });
    await leads.overdueFollowUpSweep(); await drain();
    expect(await prisma.emailOutbox.findFirstOrThrow({ where: { leadId: s.id } })).toMatchObject({ status: 'skipped', sentAt: null });
  });

  it('notification centre: own notifications only, filters, unread counts and announcements', async () => {
    const list = (who: string, q: object = {}) => http().get('/api/notifications').set(as(who)).query(q);
    const overdue = await list('sales1', { category: 'followup_overdue', state: 'unread', priority: 'high' });
    expect(overdue.body.data.length).toBeGreaterThan(0);
    expect(overdue.body.data.every((n: { type: string; userId: number }) => n.type === 'lead.followup_overdue' && n.userId === ids.sales1)).toBe(true);
    expect(overdue.body.unreadBy.followup_overdue).toBe(overdue.body.total);
    expect((await list('sales1', { category: 'nope' })).status).toBe(400);
    expect((await list('sales1', { from: '2020-01-01', to: '2020-01-02' })).body.total).toBe(0);
    // Another user's notification cannot be marked as read.
    await http().post('/api/notifications/read').set(as('sales2')).send({ ids: [overdue.body.data[0].id] });
    expect((await list('sales1', { category: 'followup_overdue', state: 'unread' })).body.total).toBe(overdue.body.total);
    await http().post('/api/notifications/read').set(as('sales1')).send({ all: true, category: 'followup_overdue' });
    const after = await list('sales1');
    expect(after.body.unreadBy.followup_overdue ?? 0).toBe(0);
    expect(after.body.unread).toBeGreaterThan(0);

    const body = { title: 'Office closed', body: 'Friday is a holiday.', priority: 'high', requestKey: key() };
    expect((await http().post('/api/notifications/announcements').set(as('sales1')).send(body)).status).toBe(403);
    for (let i = 0; i < 2; i++) expect((await http().post('/api/notifications/announcements').set(as('ops')).send(body)).status).toBe(201);
    expect((await list('researcher', { category: 'announcement' })).body.total).toBe(1);
  });

  it('invoices reach the bank only after a slip is verified: partial, rejected and double review', async () => {
    const bank = async () => { const s = await prisma.journalLine.aggregate({ where: { account: { code: '1010' } }, _sum: { debit: true, credit: true } }); return Number(s._sum.debit ?? 0) - Number(s._sum.credit ?? 0); };
    const issue = '2026-12-01';
    const inv = (await http().post('/api/finance/invoices').set(as('finance')).send({ clientId: ids.client, issueDate: issue, dueDate: '2026-12-20', description: 'Work', items: [{ description: 'Service', quantity: '1', unitPrice: '1000' }], requestKey: key() })).body.data;
    expect(await bank()).toBe(0);
    const token = (await http().post(`/api/finance/invoices/${inv.id}/link`).set(as('finance'))).body.data.url.split('/pay/')[1];
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const slip = (reference: string, amount: string) => http().post(`/api/public/invoices/${token}/proof`).field({ amount, paymentDate: '2026-12-05', reference, payer: 'Client', email: 'client@test.local' }).attach('file', png, 'slip.png');
    const pending = async () => (await http().get('/api/finance/payment-submissions').set(as('finance'))).body.data as { id: number; reference: string }[];
    const review = (id: number, body: object, who = 'finance') => http().post(`/api/finance/payment-submissions/${id}/review`).set(as(who)).send(body);
    const detail = async () => (await http().get(`/api/finance/invoices/${inv.id}`).set(as('finance'))).body.data;

    expect((await slip('REF-1', '400')).status).toBe(201);
    expect(await bank()).toBe(0);
    expect((await detail()).paymentStage).toMatch(/verification pending/);
    const [first] = await pending();
    expect((await review(first!.id, { decision: 'accept', bankAccount: '1010', requestKey: key() }, 'sales1')).status).toBe(403);
    expect((await review(first!.id, { decision: 'reject' })).status).toBe(400);
    expect((await review(first!.id, { decision: 'reject', note: 'Unreadable slip' })).status).toBe(200);
    expect(await bank()).toBe(0);
    expect(await detail()).toMatchObject({ status: 'ISSUED', balance: '1000.00', paymentStage: 'Slip rejected – awaiting payment' });

    // The same payment can be sent again after a rejection; finance records what actually arrived.
    expect((await slip('REF-1', '400')).status).toBe(201);
    expect((await slip('REF-1', '400')).status).toBe(200);
    const [second] = await pending();
    expect((await review(second!.id, { decision: 'accept', amount: '390', bankAccount: '1010', requestKey: key() })).status).toBe(400);
    const both = await Promise.all([1, 2].map(() => review(second!.id, { decision: 'accept', amount: '390', method: 'Online', note: 'Bank fee', bankAccount: '1010', requestKey: key() })));
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await bank()).toBe(390);
    expect(await detail()).toMatchObject({ status: 'PARTIAL', balance: '610.00' });
    expect((await detail()).submissions[0]).toMatchObject({ status: 'Accepted', amount: '400', verifiedAmount: '390', method: 'Online', reviewedBy: 'finance' });
    expect(await prisma.receipt.count({ where: { invoiceId: inv.id } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: { in: ['payment.verified', 'payment.rejected'] }, entityId: String(inv.id) } })).toBe(2);
    expect((await slip('REF-2', '610')).status).toBe(201);
    expect((await review((await pending())[0]!.id, { decision: 'accept', bankAccount: '1010', requestKey: key() })).status).toBe(200);
    expect(await bank()).toBe(1000);
    expect(await detail()).toMatchObject({ status: 'PAID', balance: '0.00', paymentStage: 'Payment verified' });
  });
});
