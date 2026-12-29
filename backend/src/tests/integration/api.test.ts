/**
 * End-to-end API tests against an ISOLATED MySQL test database.
 *   TEST_DATABASE_URL=mysql://.../dulan_one_v2_test npm test
 * The database is reset at the start. Never point this at a real database.
 * Without TEST_DATABASE_URL the suite is skipped (and reported as skipped).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execSync } from 'node:child_process';
import crypto from 'node:crypto';

const TEST_DB = process.env.TEST_DATABASE_URL;
const run = TEST_DB && !/dulanpro_dp1|prod/i.test(TEST_DB) ? describe : describe.skip;

run('Dulan One API (integration)', () => {
  let request: typeof import('supertest');
  let app: import('express').Express;
  let prisma: typeof import('../../lib/core.js').prisma;
  const tokens: Record<string, string> = {};
  const ids: Record<string, number> = {};
  const key = () => crypto.randomBytes(16).toString('hex');
  const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });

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
    const { seed } = await import('../../seed/seed.js');
    await seed();
    const { hashPassword } = await import('../../modules/auth/router.js');
    const { roleId } = await import('@dulan/domain');
    const pw = await hashPassword('Test-Password-123');
    const mk = async (name: string, role: string, extra: Record<string, unknown> = {}) => (await prisma.user.create({ data: { name, email: `${name}@test.local`, passwordHash: pw, roleId: roleId(role), ...extra } })).id;
    ids.admin = await mk('admin', 'super_admin');
    ids.mm = await mk('mm', 'marketing_manager');
    ids.sales1 = await mk('sales1', 'sales_executive');
    ids.sales2 = await mk('sales2', 'sales_executive');
    ids.designer = await mk('designer', 'graphic_designer', { managerId: ids.mm });
    ids.finance = await mk('finance', 'finance_officer');
    await prisma.account.createMany({ data: [{ code: '1010', name: 'Bank', type: 'ASSET', isBank: true }, { code: '1100', name: 'Receivable', type: 'ASSET' }, { code: '2000', name: 'Payable', type: 'LIABILITY' }, { code: '2200', name: 'Output VAT', type: 'LIABILITY' }, { code: '4000', name: 'Revenue', type: 'INCOME' }, { code: '5200', name: 'Software', type: 'EXPENSE' }] });
    const client = await prisma.client.create({ data: { referenceNo: 'DP-CL-T-1', name: 'Client One', status: 'Active', accountManagerId: ids.mm } });
    const other = await prisma.client.create({ data: { referenceNo: 'DP-CL-T-2', name: 'Client Two', status: 'Active' } });
    ids.client = client.id; ids.otherClient = other.id;
    ids.portal = await mk('portal', 'client', { kind: 'CLIENT', clientId: client.id });
    app = (await import('../../app.js')).createApp();
    for (const who of ['admin', 'mm', 'sales1', 'sales2', 'designer', 'finance', 'portal']) {
      const r = await request(app).post('/api/auth/login').send({ email: `${who}@test.local`, password: 'Test-Password-123' });
      expect(r.status).toBe(200);
      tokens[who] = r.body.accessToken;
    }
  }, 120_000);

  afterAll(async () => { await prisma?.$disconnect(); });

  it('rejects bad credentials and unauthenticated calls', async () => {
    expect((await request(app).post('/api/auth/login').send({ email: 'admin@test.local', password: 'wrong' })).status).toBe(401);
    expect((await request(app).get('/api/r/clients')).status).toBe(401);
    expect((await request(app).get('/api/r/clients').set('Authorization', 'Bearer forged.token.value')).status).toBe(401);
  });

  it('refresh tokens rotate and reuse revokes the session family', async () => {
    const login = await request(app).post('/api/auth/login').send({ email: 'mm@test.local', password: 'Test-Password-123' });
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    const first = await request(app).post('/api/auth/refresh').set('Cookie', cookie).set('X-Requested-With', 'dulan-one');
    expect(first.status).toBe(200);
    await new Promise((r) => setTimeout(r, 16_000)); // outside the multi-tab grace window
    const reuse = await request(app).post('/api/auth/refresh').set('Cookie', cookie).set('X-Requested-With', 'dulan-one');
    expect(reuse.status).toBe(401);
    const rotated = first.headers['set-cookie'][0].split(';')[0];
    expect((await request(app).post('/api/auth/refresh').set('Cookie', rotated).set('X-Requested-With', 'dulan-one')).status).toBe(401);
    expect((await request(app).post('/api/auth/refresh').set('Cookie', rotated)).status).toBe(401); // missing CSRF header
  }, 40_000);

  it('enforces permissions on the server, not only in the UI', async () => {
    expect((await request(app).get('/api/finance/reports/trial-balance').set(as('designer'))).status).toBe(403);
    expect((await request(app).post('/api/finance/journals').set(as('sales1')).send({})).status).toBe(403);
    expect((await request(app).get('/api/admin/audit').set(as('mm'))).status).toBe(403);
    expect((await request(app).get('/api/r/employee-private').set(as('sales1'))).status).toBe(403);
  });

  it('applies record-level scope: sales executives see only their own leads', async () => {
    const a = await request(app).post('/api/r/leads').set(as('sales1')).send({ name: 'Lead of sales1', stageId: 1 });
    expect(a.status).toBe(201);
    const b = await request(app).post('/api/r/leads').set(as('sales2')).send({ name: 'Lead of sales2', stageId: 1 });
    const list = await request(app).get('/api/r/leads').set(as('sales1'));
    expect(list.body.data.map((l: { id: number }) => l.id)).toEqual([a.body.data.id]);
    expect((await request(app).get(`/api/r/leads/${b.body.data.id}`).set(as('sales1'))).status).toBe(404);
    expect((await request(app).patch(`/api/r/leads/${b.body.data.id}`).set(as('sales1')).send({ notes: 'x' })).status).toBe(404);
  });

  it('creates a service package when defaulted non-null fields are blank', async () => {
    const r = await request(app).post('/api/r/packages').set(as('admin')).send({
      name: 'Package with blank defaults',
      billingCycle: null,
      priceType: null,
      price: null,
      discount: null,
      deliverables: [
        { contentTypeKey: 'static_post', quantity: 10 },
        { contentTypeKey: 'reel', quantity: 4 },
      ],
      status: 'Active',
    });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({
      name: 'Package with blank defaults',
      billingCycle: 'one-time',
      priceType: 'Fixed',
      price: '0',
      discount: '0',
      deliverables: [
        { contentTypeKey: 'static_post', quantity: 10 },
        { contentTypeKey: 'reel', quantity: 4 },
      ],
    });
    expect(r.body.data.code).toMatch(/^PKG-\d{4}-\d{4}$/);
  });

  it('packages get an automatic code, shared documents and campaign links', async () => {
    const a = await request(app).post('/api/r/packages').set(as('admin')).send({ name: 'Code A' });
    const b = await request(app).post('/api/r/packages').set(as('admin')).send({ name: 'Code B' });
    expect(a.status).toBe(201);
    expect(a.body.data.code).toMatch(/^PKG-\d{4}-\d{4}$/);
    expect(b.body.data.code).not.toBe(a.body.data.code);
    // The code is system-assigned and cannot be typed in.
    expect((await request(app).post('/api/r/packages').set(as('admin')).send({ name: 'Manual', code: 'X-1' })).status).toBe(422);
    const pkgId = a.body.data.id as number;

    // Package managers upload documents; anyone with catalogue access downloads them.
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF');
    const up = await request(app).post('/api/files').set(as('admin')).field('entityType', 'package').field('entityId', String(pkgId)).attach('files', pdf, 'brochure.pdf');
    expect(up.status).toBe(201);
    expect((await request(app).post('/api/files').set(as('designer')).field('entityType', 'package').field('entityId', String(pkgId)).attach('files', pdf, 'x.pdf')).status).toBe(403);
    const list = await request(app).get('/api/files').query({ entityType: 'package', entityId: pkgId }).set(as('designer'));
    expect(list.status).toBe(200);
    expect(list.body.data.map((f: { filename: string }) => f.filename)).toContain('brochure.pdf');
    expect((await request(app).get(`/api/files/${up.body.data[0].id}/download`).set(as('designer'))).status).toBe(200);
    // Formatted package brochure PDF.
    const pdfRes = await request(app).get(`/api/packages/${pkgId}/pdf`).set(as('designer')).buffer(true);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(pdfRes.headers['content-disposition']).toContain(`${a.body.data.code}.pdf`);

    // Connect the package to campaigns from the package side.
    const camp = await prisma.salesCampaign.create({ data: { code: 'T-PKG-LINK', name: 'Package link campaign', status: 'Active' } });
    expect((await request(app).put(`/api/packages/${pkgId}/campaigns`).set(as('designer')).send({ campaignIds: [camp.id] })).status).toBe(403);
    expect((await request(app).put(`/api/packages/${pkgId}/campaigns`).set(as('admin')).send({ campaignIds: [camp.id] })).status).toBe(200);
    const linked = await request(app).get(`/api/packages/${pkgId}/campaigns`).set(as('designer'));
    expect(linked.body.data.linked.map((c: { id: number }) => c.id)).toEqual([camp.id]);
    expect(linked.body.data.canEdit).toBe(false);
    const res = await request(app).get(`/api/campaigns/${camp.id}/resources`).set(as('admin'));
    expect(res.body.data.packages.map((p: { id: number }) => p.id)).toContain(pkgId);
    expect((await request(app).put(`/api/packages/${pkgId}/campaigns`).set(as('admin')).send({ campaignIds: [] })).status).toBe(200);
    expect(await prisma.campaignPackage.count({ where: { packageId: pkgId } })).toBe(0);
  });

  it('submits lead research without an email address or email activity', async () => {
    const created = await request(app).post('/api/research').set(as('admin')).send({});
    expect(created.status).toBe(201);
    const researchId = created.body.data.id;
    const updated = await request(app).put(`/api/research/${researchId}`).set(as('admin')).send({
      companyName: 'Phone-only prospect',
      industry: 'Retail',
      contactPerson: 'Store Manager',
      phone: '0771234567',
      description: 'A retail business requiring a stronger digital presence.',
      problems: 'The business has no active social media marketing presence.',
      findings: 'The public business listing confirms the phone contact and location.',
      services: ['Social Media Marketing'],
      priority: 'Medium',
      recommendedMethod: 'outbound',
      methodReason: 'Only a telephone contact is currently available.',
    });
    expect(updated.status).toBe(200);
    const submitted = await request(app).post(`/api/research/${researchId}/submit`).set(as('admin')).send({});
    expect(submitted.status).toBe(200);
    expect(submitted.body).toEqual({ ok: true });
  });

  it('isolates client portal users from other clients and internal data', async () => {
    // Portal users have no access to staff records at all; the portal overview shows only their own client.
    expect((await request(app).get('/api/r/clients').set(as('portal'))).status).toBe(403);
    expect((await request(app).get(`/api/r/clients/${ids.otherClient}`).set(as('portal'))).status).toBe(403);
    expect((await request(app).get('/api/portal/overview').set(as('portal'))).body.data.client.id).toBe(ids.client);
    expect((await request(app).get('/api/chat/threads').set(as('portal'))).status).toBe(403);
    expect((await request(app).get('/api/projects/1/overview').set(as('portal'))).status).toBe(403);
    expect((await request(app).get('/api/portal/overview').set(as('portal'))).status).toBe(200);
    expect((await request(app).get('/api/portal/overview').set(as('mm'))).status).toBe(403);
  });

  it('treats SQL-like input as data', async () => {
    const r = await request(app).get('/api/r/clients').query({ q: "x' OR 1=1; DROP TABLE clients; --" }).set(as('admin'));
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(0);
    expect(await prisma.client.count()).toBeGreaterThan(0);
  });

  it('rejects disguised uploads', async () => {
    const r = await request(app).post('/api/files').set(as('admin')).field('entityType', 'client').field('entityId', String(ids.client)).attach('files', Buffer.from('MZ\x90\x00 executable'), 'invoice.pdf');
    expect(r.status).toBe(400);
  });

  it('invoices balance, receipts cannot overpay or duplicate', async () => {
    const inv = await request(app).post('/api/finance/invoices').set(as('finance')).send({ clientId: ids.client, issueDate: '2026-12-01', dueDate: '2026-12-10', description: 'Cycle 1', items: [{ description: 'Social media', quantity: '1', unitPrice: '50000' }], requestKey: key() });
    expect(inv.status).toBe(201);
    expect(inv.body.data.total).toBe('50000');
    const k = key();
    const r1 = await request(app).post(`/api/finance/invoices/${inv.body.data.id}/receipts`).set(as('finance')).send({ amount: '20000', date: '2026-12-02', bankAccount: '1010', reference: 'TRX-1', requestKey: k });
    expect(r1.status).toBe(201);
    expect((await request(app).post(`/api/finance/invoices/${inv.body.data.id}/receipts`).set(as('finance')).send({ amount: '20000', date: '2026-12-02', bankAccount: '1010', reference: 'TRX-1', requestKey: k })).status).toBe(409);
    expect((await request(app).post(`/api/finance/invoices/${inv.body.data.id}/receipts`).set(as('finance')).send({ amount: '30000.01', date: '2026-12-03', bankAccount: '1010', requestKey: key() })).status).toBe(422);
    const tb = await request(app).get('/api/finance/reports/trial-balance').set(as('finance'));
    expect(tb.body.totals.debit).toBe(tb.body.totals.credit);
    const detail = await request(app).get(`/api/finance/invoices/${inv.body.data.id}`).set(as('finance'));
    expect(detail.body.data.balance).toBe('30000.00');
    expect(detail.body.data.status).toBe('PARTIAL');
  });

  it('refund & void: a refund paid personally leaves the bank intact and credits the due-to account', async () => {
    await prisma.account.create({ data: { code: '2400', name: 'Due to Director', type: 'LIABILITY' } });
    const inv = await request(app).post('/api/finance/invoices').set(as('finance')).send({ clientId: ids.client, issueDate: '2026-12-01', dueDate: '2026-12-10', description: 'Refunded cycle', items: [{ description: 'Social media', quantity: '1', unitPrice: '1000' }], requestKey: key() });
    const id = inv.body.data.id;
    const refund = (body: object) => request(app).post(`/api/finance/invoices/${id}/refund-void`).set(as('finance')).send({ date: '2026-12-05', paidFrom: '2400', reason: 'Client left', ...body });
    expect((await refund({})).status).toBe(400); // nothing paid yet
    for (const amount of ['400', '600']) expect((await request(app).post(`/api/finance/invoices/${id}/receipts`).set(as('finance')).send({ amount, date: '2026-12-02', bankAccount: '1010', requestKey: key() })).status).toBe(201);
    expect((await refund({ paidFrom: '4000' })).status).toBe(422);
    expect((await refund({ date: '2026-12-01' })).status).toBe(422);
    expect((await refund({})).status).toBe(200);
    expect((await refund({})).status).toBe(409);
    const detail = (await request(app).get(`/api/finance/invoices/${id}`).set(as('finance'))).body.data;
    expect(detail.status).toBe('VOID');
    expect(detail.receipts.every((r: { refunded: boolean }) => r.refunded)).toBe(true);
    const due = await prisma.journalLine.aggregate({ where: { account: { code: '2400' } }, _sum: { credit: true, debit: true } });
    expect(Number(due._sum.credit) - Number(due._sum.debit)).toBe(1000);
    const tb = await request(app).get('/api/finance/reports/trial-balance').set(as('finance'));
    expect(tb.body.totals.debit).toBe(tb.body.totals.credit);
  });

  it('timers run on server time, block a second timer and lock submitted time', async () => {
    expect((await request(app).post('/api/time/timer/start').set(as('designer')).send({ description: 'Design' })).status).toBe(201);
    expect((await request(app).post('/api/time/timer/start').set(as('designer')).send({})).status).toBe(409);
    expect((await request(app).post('/api/time/timer/pause').set(as('designer'))).status).toBe(200);
    expect((await request(app).post('/api/time/timer/pause').set(as('designer'))).status).toBe(422);
    await request(app).post('/api/time/timer/stop').set(as('designer'));
    const start = new Date(Date.now() - 3 * 3600_000), end = new Date(Date.now() - 3600_000);
    const m = await request(app).post('/api/time/entries').set(as('designer')).send({ startedAt: start.toISOString(), endedAt: end.toISOString(), description: 'Manual' });
    expect(m.status).toBe(201);
    expect((await request(app).post('/api/time/entries').set(as('designer')).send({ startedAt: new Date(start.getTime() + 600_000).toISOString(), endedAt: end.toISOString() })).status).toBe(409);
    const ts = await request(app).get('/api/time/timesheets/current').set(as('designer'));
    expect((await request(app).post(`/api/time/timesheets/${ts.body.data.id}/submit`).set(as('designer'))).status).toBe(200);
    expect((await request(app).patch(`/api/time/entries/${m.body.data.id}`).set(as('designer')).send({ description: 'edited' })).status).toBe(409);
    const inbox = await request(app).get('/api/approvals').set(as('mm'));
    expect(inbox.body.data.some((r: { type: string }) => r.type === 'timesheet')).toBe(true);
  });

  it('automatically clocks out idle attendance and notifies the employee and admins', async () => {
    const clocked = await request(app).post('/api/time/attendance/clock-in').set(as('designer')).send({});
    expect(clocked.status).toBe(200);
    expect((await request(app).post('/api/time/attendance/heartbeat').set(as('designer')).send({})).status).toBe(200);
    const attendanceId = clocked.body.data.id as number;
    const { attendanceIdleSweep } = await import('../../modules/time/attendance.js');
    // A running break pauses the idle timer.
    expect((await request(app).post('/api/time/attendance/break-start').set(as('designer')).send({})).status).toBe(200);
    await prisma.attendanceRecord.update({ where: { id: attendanceId }, data: { lastActivityAt: new Date(Date.now() - 45 * 60_000) } });
    expect(await attendanceIdleSweep(new Date())).toBe(0);
    expect((await request(app).post('/api/time/attendance/break-end').set(as('designer')).send({})).status).toBe(200);
    const now = new Date();
    await prisma.attendanceRecord.update({ where: { id: attendanceId }, data: { lastActivityAt: new Date(now.getTime() - 21 * 60_000) } });
    expect(await attendanceIdleSweep(now)).toBe(1);
    const attendance = await prisma.attendanceRecord.findUniqueOrThrow({ where: { id: attendanceId } });
    expect(attendance.autoClockedOut).toBe(true);
    expect(attendance.clockOutAt).not.toBeNull();
    expect(await prisma.notification.count({ where: { userId: ids.designer, type: 'attendance.auto_clock_out', entityId: attendanceId } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: ids.admin, type: 'attendance.auto_clock_out', entityId: attendanceId } })).toBe(1);
  });

  it('leave: HR can accept and reject requests assigned to a manager; others cannot', async () => {
    const { hashPassword } = await import('../../modules/auth/router.js');
    const { roleId } = await import('@dulan/domain');
    const hr = await prisma.user.create({ data: { name: 'hr', email: 'hr@test.local', passwordHash: await hashPassword('Test-Password-123'), roleId: roleId('hr_officer') } });
    tokens.hr = (await request(app).post('/api/auth/login').send({ email: 'hr@test.local', password: 'Test-Password-123' })).body.accessToken;
    const type = await prisma.leaveType.create({ data: { name: 'Test leave', annualDays: 14 } });
    const mkLeave = async (userId: number, managerId: number, day: string) => {
      const e = await prisma.employee.upsert({ where: { userId }, update: {}, create: { userId, employeeNo: `T-${userId}`, name: `Emp ${userId}` } });
      const { createApproval } = await import('../../modules/approvals/service.js');
      return prisma.$transaction(async (tx) => {
        const lr = await tx.leaveRequest.create({ data: { employeeId: e.id, leaveTypeId: type.id, startDate: new Date(day), endDate: new Date(day), days: 1 } });
        const a = await createApproval(tx, { type: 'leave', entityType: 'leave_request', entityId: lr.id, title: 'Leave', requestedById: userId, managerUserId: managerId });
        return tx.leaveRequest.update({ where: { id: lr.id }, data: { approvalId: a.id } });
      });
    };
    const a = await mkLeave(ids.designer, ids.mm, '2027-03-01');
    const b = await mkLeave(ids.designer, ids.mm, '2027-03-02');
    const own = await mkLeave(hr.id, ids.mm, '2027-03-03');
    const review = async (who: string) => (await request(app).get('/api/time/leave/to-review').set(as(who))).body.data.map((l: { id: number }) => l.id);
    expect(await review('hr')).toEqual([a.id, b.id]);
    expect(await review('mm')).toEqual([a.id, b.id, own.id]);
    expect(await review('admin')).toEqual([a.id, b.id, own.id]);
    expect(await review('sales1')).toEqual([]);
    const decideAs = (who: string, id: number | null, body: object) => request(app).post(`/api/approvals/${id}/decision`).set(as(who)).send(body);
    expect((await request(app).get(`/api/approvals/${a.approvalId}`).set(as('hr'))).body.data.canDecide).toBe(true);
    expect((await decideAs('sales1', a.approvalId, { decision: 'APPROVED' })).status).toBeGreaterThanOrEqual(400);
    expect((await decideAs('hr', own.approvalId, { decision: 'APPROVED' })).status).toBeGreaterThanOrEqual(400);
    expect((await decideAs('hr', a.approvalId, { decision: 'APPROVED' })).status).toBe(200);
    expect((await decideAs('hr', b.approvalId, { decision: 'REJECTED', comment: 'Busy week' })).status).toBe(200);
    expect((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('APPROVED');
    expect((await prisma.leaveRequest.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('REJECTED');
    // The employee is emailed once, for the accepted request only.
    const mails = await prisma.emailOutbox.findMany({ where: { eventKey: { startsWith: 'leave-approved-' } } });
    expect(mails.map((m) => [m.eventKey, m.recipient])).toEqual([[`leave-approved-${a.id}`, 'designer@test.local']]);
    expect(mails[0].body).toContain('2027-03-01');
    expect(await prisma.job.count({ where: { uniqueKey: `email:leave-approved-${a.id}` } })).toBe(1);
  });

  it('content cannot be scheduled before approval and edits after approval revoke it', async () => {
    const c = await request(app).post('/api/social/content').set(as('mm')).send({ title: 'Post 1', clientId: ids.otherClient, contentTypeId: 1, platforms: ['facebook'], caption: 'Hello', assignees: [{ userId: ids.designer, role: 'designer' }] });
    expect(c.status).toBe(201);
    const id = c.body.data.id;
    expect((await request(app).post(`/api/social/content/${id}/schedule`).set(as('mm')).send({ scheduledAt: new Date(Date.now() + 86400_000).toISOString() })).status).toBe(400);
    for (const to of ['concept', 'copywriting', 'production', 'internal_review']) expect((await request(app).post(`/api/social/content/${id}/transition`).set(as('designer')).send({ to })).status).toBe(200);
    expect((await request(app).post(`/api/social/content/${id}/transition`).set(as('designer')).send({ to: 'client_approved' })).status).toBe(400);
    const appr = (await request(app).get('/api/approvals').set(as('mm'))).body.data.find((r: { entityId: number; type: string }) => r.type === 'social_post' && r.entityId === id);
    expect((await request(app).post(`/api/approvals/${appr.id}/decision`).set(as('mm')).send({ decision: 'APPROVED' })).status).toBe(200);
    // Client Two has no portal user, so approval is internal; record the client's decision explicitly.
    expect((await request(app).post(`/api/social/content/${id}/transition`).set(as('mm')).send({ to: 'client_review' })).status).toBe(200);
    expect((await request(app).post(`/api/social/content/${id}/client-decision`).set(as('mm')).send({ decision: 'APPROVED', comment: 'Approved by email', contactName: 'Client Two owner' })).status).toBe(200);
    const s = await request(app).post(`/api/social/content/${id}/schedule`).set(as('mm')).send({ scheduledAt: new Date(Date.now() + 86400_000).toISOString() });
    expect(s.status).toBe(200);
    expect(s.body.data[0].status).toBe('MANUAL_PENDING');
    expect((await request(app).patch(`/api/social/content/${id}`).set(as('mm')).send({ caption: 'Changed after approval' })).status).toBe(200);
    const after = await request(app).get(`/api/social/content/${id}`).set(as('mm'));
    expect(after.body.data.approvalValid).toBe(false);
    expect(after.body.data.statusKey).toBe('internal_revision');
    expect(after.body.data.publishJobs[0].status).toBe('CANCELLED');
  });

  it('dashboard figures come from the database', async () => {
    const d = await request(app).get('/api/dashboard/company').query({ from: '2026-12-01', to: '2026-12-31' }).set(as('admin'));
    expect(d.status).toBe(200);
    expect(d.body.data.finance.revenue).toBe('50000.00');
    expect(d.body.data.kpis.activeClients).toBe(2);
    const limited = await request(app).get('/api/dashboard/company').set(as('designer'));
    expect(limited.body.data.finance).toBeNull();
  });
  it('recycle bin: archive, restore and permanent delete are admin-controlled and logged', async () => {
    const c = await prisma.client.create({ data: { referenceNo: 'DP-CL-T-BIN', name: 'Binned Client', status: 'Active' } });
    // Non-administrators cannot open the bin or delete permanently.
    expect((await request(app).get('/api/recycle-bin').set(as('sales1'))).status).toBe(403);
    expect((await request(app).delete(`/api/r/clients/${c.id}?permanent=true`).set(as('mm'))).status).toBe(403);
    // Move to the bin: hidden from the list, shown in the bin with who deleted it.
    expect((await request(app).delete(`/api/r/clients/${c.id}`).set(as('admin'))).status).toBe(204);
    const list = await request(app).get('/api/r/clients').set(as('admin')).query({ pageSize: 200 });
    expect(list.body.data.some((x: { id: number }) => x.id === c.id)).toBe(false);
    const summary = await request(app).get('/api/recycle-bin').set(as('admin'));
    expect(summary.status).toBe(200);
    expect(summary.body.data.find((x: { key: string }) => x.key === 'clients')?.count).toBeGreaterThan(0);
    const bin = await request(app).get('/api/recycle-bin/clients').set(as('admin'));
    const row = bin.body.data.find((x: { id: number }) => x.id === c.id);
    expect(row).toMatchObject({ deletedBy: 'admin' });
    expect(row.label).toContain('Binned Client');
    // Restore brings it back.
    expect((await request(app).post(`/api/r/clients/${c.id}/restore`).set(as('admin'))).status).toBe(200);
    expect((await prisma.client.findUnique({ where: { id: c.id } }))?.archived).toBe(false);
    // Permanent delete removes the row but keeps a copy in the activity log.
    expect((await request(app).delete(`/api/r/clients/${c.id}?permanent=true`).set(as('admin'))).status).toBe(204);
    expect(await prisma.client.findUnique({ where: { id: c.id } })).toBeNull();
    const log = await request(app).get('/api/admin/audit').set(as('admin')).query({ entityType: 'clients', entityId: String(c.id) });
    expect(log.body.data.map((l: { action: string }) => l.action)).toEqual(expect.arrayContaining(['clients.archived', 'clients.restored', 'clients.deleted']));
    expect(log.body.data.find((l: { action: string }) => l.action === 'clients.deleted').details.snapshot.name).toBe('Binned Client');
  });

  it('delete guards: own account, ledger records and secrets in snapshots', async () => {
    expect((await request(app).delete(`/api/r/users/${ids.admin}?permanent=true`).set(as('admin'))).status).toBe(422);
    const u = await prisma.user.create({ data: { name: 'Temp User', email: 'temp@test.local', passwordHash: 'secret-hash', roleId: (await prisma.user.findUniqueOrThrow({ where: { id: ids.sales1 } })).roleId } });
    expect((await request(app).delete(`/api/r/users/${u.id}?permanent=true`).set(as('admin'))).status).toBe(204);
    const entry = await prisma.auditLog.findFirst({ where: { action: 'users.deleted', entityId: String(u.id) } });
    expect(JSON.stringify(entry?.details)).not.toContain('secret-hash');
    expect((entry?.details as { snapshot: { name: string } }).snapshot.name).toBe('Temp User');
    // Roles: built-in roles are kept; a custom role with no users can be deleted.
    const sys = await prisma.role.findFirstOrThrow({ where: { isSystem: true } });
    expect((await request(app).delete(`/api/r/roles/${sys.id}?permanent=true`).set(as('admin'))).status).toBe(422);
    const custom = await prisma.role.create({ data: { key: 'temp_role', name: 'Temp role', permissions: { create: [{ permission: 'dashboard.view', scope: 'all' }] } } });
    expect((await request(app).delete(`/api/r/roles/${custom.id}?permanent=true`).set(as('admin'))).status).toBe(204);
    expect(await prisma.rolePermission.count({ where: { roleId: custom.id } })).toBe(0);
    // Disabling a user through the generic delete signs them out at once.
    const before = await prisma.user.findUniqueOrThrow({ where: { id: ids.sales2 } });
    expect((await request(app).delete(`/api/r/users/${ids.sales2}`).set(as('admin'))).status).toBe(204);
    expect((await request(app).get('/api/auth/me').set(as('sales2'))).status).toBe(401);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids.sales2 } })).sessionVersion).toBe(before.sessionVersion + 1);
    expect((await request(app).post(`/api/r/users/${ids.sales2}/restore`).set(as('admin'))).status).toBe(200);
    // A user with work history is "deleted" by removing the person; the history stays.
    const entries = await prisma.timeEntry.count({ where: { userId: ids.designer } });
    expect(entries).toBeGreaterThan(0);
    expect((await request(app).delete(`/api/r/users/${ids.designer}?permanent=true`).set(as('admin'))).status).toBe(204);
    const gone = await prisma.user.findUniqueOrThrow({ where: { id: ids.designer } });
    expect(gone).toMatchObject({ name: `Deleted user #${ids.designer}`, active: false, mfaSecret: null });
    expect(gone.email).toMatch(/@deleted\.invalid$/);
    expect(await prisma.timeEntry.count({ where: { userId: ids.designer } })).toBe(entries);
    expect((await request(app).post('/api/auth/login').send({ email: 'designer@test.local', password: 'Test-Password-123' })).status).toBe(401);
    const j = await prisma.journal.findFirst();
    if (j) expect((await request(app).delete(`/api/r/journals/${j.id}?permanent=true`).set(as('admin'))).status).toBe(422);
  });

  it('deleting a lead removes its own calls and emails; binning a client disables its portal logins until restored', async () => {
    const lead = await request(app).post('/api/r/leads').set(as('admin')).send({ name: 'Lead to purge', stageId: 1 });
    expect(lead.status).toBe(201);
    const leadId = lead.body.data.id;
    await prisma.salesCall.create({ data: { userId: ids.admin, leadId, callAt: new Date(), outcome: 'Interested' } });
    await prisma.leadEmailActivity.create({ data: { userId: ids.admin, leadId, subject: 'Intro', sentAt: new Date() } });
    await prisma.activity.create({ data: { entityType: 'lead', entityId: leadId, body: 'note', kind: 'event' } });
    expect((await request(app).delete(`/api/r/leads/${leadId}?permanent=true`).set(as('admin'))).status).toBe(204);
    expect(await prisma.lead.findUnique({ where: { id: leadId } })).toBeNull();
    expect(await prisma.salesCall.count({ where: { leadId } })).toBe(0);
    expect(await prisma.leadEmailActivity.count({ where: { leadId } })).toBe(0);
    expect(await prisma.activity.count({ where: { entityType: 'lead', entityId: leadId } })).toBe(0);
    const entry = await prisma.auditLog.findFirst({ where: { action: 'leads.deleted', entityId: String(leadId) } });
    expect((entry?.details as { removed: string[] }).removed).toEqual(expect.arrayContaining(['1 email record(s)', '1 call record(s)']));

    // Client One has the portal user: binning it signs the portal user out; restoring re-enables them.
    expect((await request(app).delete(`/api/r/clients/${ids.client}`).set(as('admin'))).status).toBe(204);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids.portal } })).active).toBe(false);
    expect((await request(app).get('/api/auth/me').set(as('portal'))).status).toBe(401);
    expect((await request(app).post(`/api/r/clients/${ids.client}/restore`).set(as('admin'))).status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids.portal } })).active).toBe(true);
    // A client with invoices cannot be deleted permanently (financial records are kept).
    if (await prisma.invoice.count({ where: { clientId: ids.otherClient } })) {
      const r = await request(app).delete(`/api/r/clients/${ids.otherClient}?permanent=true`).set(as('admin'));
      expect(r.status).toBe(422);
    }
  });

  it('campaigns: recycle bin restores the previous status; delete forever keeps the leads', async () => {
    const camp = await prisma.salesCampaign.create({ data: { code: 'T-BIN-1', name: 'Bin campaign', status: 'Active' } });
    const lead = await prisma.lead.create({ data: { referenceNo: 'DP-LD-T-CAMP', name: 'Campaign lead', stageId: 1, campaignId: camp.id } });
    expect((await request(app).delete(`/api/r/sales-campaigns/${camp.id}`).set(as('admin'))).status).toBe(204);
    expect((await prisma.salesCampaign.findUniqueOrThrow({ where: { id: camp.id } })).status).toBe('Archived');
    const bin = await request(app).get('/api/recycle-bin/sales-campaigns').set(as('admin'));
    expect(bin.body.data.some((x: { id: number }) => x.id === camp.id)).toBe(true);
    expect((await request(app).post(`/api/r/sales-campaigns/${camp.id}/restore`).set(as('admin'))).status).toBe(200);
    expect((await prisma.salesCampaign.findUniqueOrThrow({ where: { id: camp.id } })).status).toBe('Active');
    expect((await request(app).delete(`/api/r/sales-campaigns/${camp.id}?permanent=true`).set(as('mm'))).status).toBe(403);
    expect((await request(app).delete(`/api/r/sales-campaigns/${camp.id}?permanent=true`).set(as('admin'))).status).toBe(204);
    expect(await prisma.salesCampaign.findUnique({ where: { id: camp.id } })).toBeNull();
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).campaignId).toBeNull();
  });

  it('activity log filters by kind, module and person; restricted to auditors', async () => {
    expect((await request(app).get('/api/admin/audit').set(as('sales1'))).status).toBe(403);
    const facets = await request(app).get('/api/admin/audit/facets').set(as('admin'));
    expect(facets.status).toBe(200);
    expect(facets.body.data.entityTypes.some((t: { value: string }) => t.value === 'clients')).toBe(true);
    expect(facets.body.data.users.some((x: { id: number }) => x.id === ids.admin)).toBe(true);
    const deleted = await request(app).get('/api/admin/audit').set(as('admin')).query({ kind: 'deleted', userId: ids.admin });
    expect(deleted.body.total).toBeGreaterThan(0);
    expect(deleted.body.data.every((l: { action: string; userId: number }) => l.action.endsWith('.deleted') && l.userId === ids.admin)).toBe(true);
    const search = await request(app).get('/api/admin/audit').set(as('admin')).query({ q: 'clients' });
    expect(search.body.total).toBeGreaterThan(0);
  });
});

