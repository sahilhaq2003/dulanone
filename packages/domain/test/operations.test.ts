import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  segmentSeconds, timerTransition, findOverlaps, validateManualEntry, localDate, periodRange, summarize, rateOn, costForMinutes, availableMinutes, workloadBand, timesheetTransition, timesheetEditable,
  SOCIAL_CONTENT_WORKFLOW, TASK_WORKFLOW, assertTransition, nextStates, validateWorkflow, approvalPayload, WorkflowError,
  DEFAULT_ROLES, expandGrants, scopeFor, can, canAccessRecord, LEGACY_ROLE_MAP, PERMISSIONS,
  projectProgress, taskProgress, planFromTemplate, wouldCreateCycle, projectFinance, addWorkingDays, riskScore,
  suggestContentItems, aggregateKpis, budgetStatus, canPublish, retryDelayMs,
  decide, DEFAULT_POLICIES, ApprovalError,
  mapLegacyStage, formatReference, weightedPipeline, contactKeys,
  RESOURCES, RESOURCE_MAP, buildSchema,
} from '../src/index.js';

const at = (s: string) => new Date(s);

test('timer: segments survive pause/resume and use server timestamps', () => {
  const segs = [{ startedAt: at('2026-12-07T03:00:00Z'), endedAt: at('2026-12-07T04:00:00Z') }, { startedAt: at('2026-12-07T04:30:00Z'), endedAt: null }];
  assert.equal(segmentSeconds(segs, at('2026-12-07T05:00:00Z')), 5400);
  assert.equal(timerTransition('RUNNING', 'pause'), 'PAUSED');
  assert.equal(timerTransition('PAUSED', 'resume'), 'RUNNING');
  assert.equal(timerTransition('PAUSED', 'stop'), 'STOPPED');
  assert.throws(() => timerTransition('STOPPED', 'resume'));
  assert.throws(() => timerTransition('RUNNING', 'resume'));
});

test('time: overlap detection and manual entry validation', () => {
  const existing = [{ id: 1, start: at('2026-12-07T03:00:00Z'), end: at('2026-12-07T05:00:00Z') }, { id: 2, start: at('2026-12-07T06:00:00Z'), end: null }];
  const now = at('2026-12-07T08:00:00Z');
  assert.equal(findOverlaps({ start: at('2026-12-07T05:00:00Z'), end: at('2026-12-07T06:00:00Z') }, existing, now).length, 0);
  assert.deepEqual(findOverlaps({ start: at('2026-12-07T04:00:00Z'), end: at('2026-12-07T05:30:00Z') }, existing, now).map((e) => e.id), [1]);
  assert.deepEqual(findOverlaps({ start: at('2026-12-07T07:00:00Z'), end: at('2026-12-07T07:30:00Z') }, existing, now).map((e) => e.id), [2]);
  assert.equal(validateManualEntry(at('2026-12-07T03:00:00Z'), at('2026-12-07T05:15:00Z'), now), 135);
  assert.throws(() => validateManualEntry(at('2026-12-07T05:00:00Z'), at('2026-12-07T04:00:00Z'), now));
  assert.throws(() => validateManualEntry(at('2026-12-07T07:00:00Z'), at('2026-12-07T09:00:00Z'), now), /future/);
});

test('time: Colombo local dates, periods, overtime and cost', () => {
  assert.equal(localDate(at('2026-12-06T19:00:00Z')), '2026-12-07'); // 00:30 next day in UTC+5:30
  assert.deepEqual(periodRange('2026-12-09', 'weekly'), { start: '2026-12-07', end: '2026-12-13' });
  assert.deepEqual(periodRange('2026-02-11', 'monthly'), { start: '2026-02-01', end: '2026-02-28' });
  const s = summarize([
    { startedAt: at('2026-12-07T03:00:00Z'), durationMinutes: 300, billable: true },
    { startedAt: at('2026-12-07T09:00:00Z'), durationMinutes: 240, billable: false },
    { startedAt: at('2026-12-08T03:00:00Z'), durationMinutes: 120, billable: true },
  ]);
  assert.equal(s.total, 660);
  assert.equal(s.billable, 420);
  assert.equal(s.overtime, 60);
  const rates = [{ effectiveFrom: '2026-01-01', hourlyCost: '1000' }, { effectiveFrom: '2026-12-01', hourlyCost: '1200' }];
  assert.equal(rateOn(rates, '2026-11-30')!.hourlyCost, '1000');
  assert.equal(rateOn(rates, '2026-12-01')!.hourlyCost, '1200');
  assert.equal(rateOn(rates, '2025-12-31'), null);
  assert.equal(costForMinutes(120, '1200'), 240000); // LKR 2,400.00
  assert.equal(costForMinutes(90, '1000', '1.5'), 225000);
});

test('time: availability, workload bands and timesheet locking', () => {
  const mins = availableMinutes('2026-12-07', '2026-12-13', { weekdays: [1, 2, 3, 4, 5], dailyMinutes: 480 }, new Set(['2026-12-08']), new Set(['2026-12-09']));
  assert.equal(mins, 3 * 480);
  assert.equal(workloadBand(1000, 2400), 'under');
  assert.equal(workloadBand(2000, 2400), 'balanced');
  assert.equal(workloadBand(3000, 2400), 'over');
  assert.equal(timesheetTransition('DRAFT', 'submit'), 'SUBMITTED');
  assert.equal(timesheetTransition('SUBMITTED', 'approve'), 'APPROVED');
  assert.throws(() => timesheetTransition('APPROVED', 'approve'));
  assert.throws(() => timesheetTransition('DRAFT', 'approve'));
  assert.equal(timesheetEditable('APPROVED'), false);
  assert.equal(timesheetEditable('CORRECTION_REQUESTED'), true);
});

test('workflow: default definitions are valid and enforce permissions', () => {
  assert.deepEqual(validateWorkflow(SOCIAL_CONTENT_WORKFLOW), []);
  assert.deepEqual(validateWorkflow(TASK_WORKFLOW), []);
  assert.equal(SOCIAL_CONTENT_WORKFLOW.states.length, 17);
  const designer = (p: string) => ['social.content.edit'].includes(p);
  assert.ok(assertTransition(SOCIAL_CONTENT_WORKFLOW, 'production', 'internal_review', { can: designer }));
  assert.throws(() => assertTransition(SOCIAL_CONTENT_WORKFLOW, 'internal_review', 'internal_approved', { can: designer }), (e: WorkflowError) => e.code === 'FORBIDDEN');
  assert.throws(() => assertTransition(SOCIAL_CONTENT_WORKFLOW, 'requested', 'published', { can: () => true }), (e: WorkflowError) => e.code === 'INVALID_TRANSITION');
  assert.throws(() => assertTransition(SOCIAL_CONTENT_WORKFLOW, 'client_review', 'client_revision', { can: () => true }), (e: WorkflowError) => e.code === 'COMMENT_REQUIRED');
  assert.throws(() => assertTransition(SOCIAL_CONTENT_WORKFLOW, 'ready_to_schedule', 'scheduled', { can: () => true, guards: { scheduled: () => 'No approval' } }), (e: WorkflowError) => e.code === 'GUARD');
  assert.deepEqual(nextStates(SOCIAL_CONTENT_WORKFLOW, 'internal_review', designer).map((s) => s.key), []);
  // there is no path from requested to published that skips client approval
  const t = SOCIAL_CONTENT_WORKFLOW.transitions;
  assert.ok(!t.some((x) => x.to === 'scheduled' && x.from !== 'ready_to_schedule'));
  assert.ok(!t.some((x) => x.to === 'ready_to_schedule' && x.from !== 'client_approved' && x.from !== 'scheduled'));
});

test('workflow: approval payload ignores order and schedule changes but not caption', () => {
  const a = approvalPayload({ caption: 'Hi', platforms: ['instagram', 'facebook'], publishAt: '2026-12-10T04:00:00Z' });
  const b = approvalPayload({ caption: 'Hi', platforms: ['facebook', 'instagram'], publishAt: '2026-12-11T04:00:00Z' });
  const c = approvalPayload({ caption: 'Hi!', platforms: ['facebook', 'instagram'] });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('rbac: role defaults, scopes and record-level checks', () => {
  assert.equal(DEFAULT_ROLES.length, 20);
  for (const key of Object.values(LEGACY_ROLE_MAP)) assert.ok(DEFAULT_ROLES.find((r) => r.key === key), key);
  for (const r of DEFAULT_ROLES) for (const g of expandGrants(r)) assert.ok(g.permission === '*' || g.permission in PERMISSIONS, `${r.key}: ${g.permission}`);
  const role = (k: string) => expandGrants(DEFAULT_ROLES.find((r) => r.key === k)!);
  const admin = { id: 1, grants: role('super_admin') };
  const sales = { id: 3, grants: role('sales_executive') };
  const client = { id: 9, kind: 'CLIENT' as const, clientId: 42, grants: role('client') };
  const dev = { id: 4, departmentId: 2, grants: role('software_developer') };
  assert.ok(can(admin, 'finance.journals.post'));
  assert.equal(can(sales, 'finance.view'), false);
  assert.equal(scopeFor(sales, 'leads.view'), 'own');
  assert.ok(canAccessRecord(sales, 'leads.view', { ownerIds: [3] }));
  assert.equal(canAccessRecord(sales, 'leads.view', { ownerIds: [2] }), false);
  assert.equal(scopeFor(dev, 'projects.view'), 'assigned');
  assert.ok(canAccessRecord(dev, 'projects.view', { ownerIds: [1], assigneeIds: [4] }));
  assert.equal(canAccessRecord(dev, 'projects.view', { ownerIds: [1], assigneeIds: [2] }), false);
  assert.ok(canAccessRecord(client, 'portal.access', { clientId: 42 }));
  assert.equal(canAccessRecord(client, 'portal.access', { clientId: 43 }), false);
  assert.equal(can(client, 'chat.use'), false);
  const hr = { id: 5, grants: role('hr_officer') };
  assert.ok(can(hr, 'employees.private'));
  assert.equal(can({ id: 6, grants: role('employee') }, 'employees.private'), false);
});

test('projects: weighted progress, template planning and dependency cycles', () => {
  const tasks = [
    { status: 'Done', weight: 3, milestoneId: 1 }, { status: 'To do', weight: 1, milestoneId: 1 },
    { status: 'In progress', weight: 1, completionPct: 50, milestoneId: 2 }, { status: 'Done', weight: 1, parentId: 99 },
  ];
  assert.equal(taskProgress(tasks), 70); // (3*100 + 0 + 50)/5
  assert.equal(projectProgress(tasks, [{ id: 1, weight: 1, status: 'Pending' }, { id: 2, weight: 1, status: 'Pending' }]), 62.5);
  assert.equal(projectProgress(tasks, [{ id: 1, weight: 1, status: 'Completed' }, { id: 2, weight: 3, status: 'Pending' }]), 62.5);
  assert.equal(addWorkingDays('2026-12-11', 1), '2026-12-14'); // Fri + 1 → Mon
  const plan = planFromTemplate([{ position: 1, title: 'A', offsetDays: 0, durationDays: 2, estimatedHours: 4, weight: 1, isMilestone: false }, { position: 2, title: 'B', offsetDays: 2, durationDays: 1, estimatedHours: '2', weight: 1, isMilestone: true }], '2026-12-12');
  assert.deepEqual(plan.map((p) => [p.startDate, p.dueDate]), [['2026-12-14', '2026-12-15'], ['2026-12-16', '2026-12-16']]);
  const edges = [{ taskId: 2, dependsOnId: 1 }, { taskId: 3, dependsOnId: 2 }];
  assert.ok(wouldCreateCycle(edges, 1, 3));
  assert.equal(wouldCreateCycle(edges, 3, 1), false);
  assert.ok(wouldCreateCycle(edges, 4, 4));
  assert.equal(riskScore(5, 4).level, 'critical');
});

test('projects: finance excludes labour expenses to avoid double counting', () => {
  const pf = projectFinance({
    contractValue: 5000000, budget: 3000000, estimatedExpenses: 1000000,
    expenses: [{ amount: 200000, isLabour: false, kind: 'expense' }, { amount: 400000, isLabour: true, kind: 'expense' }, { amount: 2000000, isLabour: false, kind: 'contractor' }],
    labourCost: 500000, advertisingSpend: 1000000, invoiced: 3500000, received: 3500000,
  });
  assert.equal(pf.actualExpenses, 200000);
  assert.equal(pf.contractorCosts, 2000000);
  assert.equal(pf.totalCost, 3700000);
  assert.equal(pf.outstanding, 0);
  assert.equal(pf.recordedProfit, -200000);
  assert.equal(pf.budgetVariance, -700000);
});

test('social: deliverable suggestions, KPIs never invented, publish guard', () => {
  const items = suggestContentItems([{ contentTypeKey: 'static_post', name: 'Static post', quantity: 12 }, { contentTypeKey: 'reel', name: 'Reel', quantity: 4 }, { contentTypeKey: 'monthly_report', name: 'Monthly report', quantity: 1 }], '2026-12-01', 28, 'Metro');
  assert.equal(items.length, 17);
  assert.equal(items.at(-1)!.contentTypeKey, 'monthly_report');
  assert.equal(items.at(-1)!.suggestedDate, '2026-12-28');
  assert.ok(items.every((i) => i.suggestedDate >= '2026-12-01' && i.suggestedDate <= '2026-12-28'));
  const k = aggregateKpis([{ spend: 100000, impressions: 20000, clicks: 200, leads: 4, whatsapp: 1, source: 'MANUAL' }, { spend: 50000, impressions: 0, clicks: 0, source: 'API' }]);
  assert.equal(k.ctr, 1);
  assert.equal(k.cpc, 750);
  assert.equal(k.costPerLead, 30000);
  assert.equal(k.roas, null);
  assert.deepEqual(k.sources, { MANUAL: 1, API: 1, ESTIMATED: 0 });
  const none = aggregateKpis([]);
  assert.equal(none.ctr, null);
  assert.equal(budgetStatus({ allocated: 100, spent: 90, fundingSource: 'client' }).warning, 'near');
  assert.equal(budgetStatus({ allocated: 100, spent: 120, fundingSource: 'client' }).remaining, -20);
  assert.equal(canPublish({ statusKey: 'scheduled', approvalHash: 'a', currentHash: 'a' }, { approvalHash: 'a', status: 'QUEUED' }), null);
  assert.match(canPublish({ statusKey: 'scheduled', approvalHash: 'a', currentHash: 'b' }, { approvalHash: 'a', status: 'QUEUED' })!, /changed/);
  assert.match(canPublish({ statusKey: 'client_review', approvalHash: 'a', currentHash: 'a' }, { approvalHash: 'a', status: 'QUEUED' })!, /schedulable/);
  assert.match(canPublish({ statusKey: 'scheduled', approvalHash: 'a', currentHash: 'a' }, { approvalHash: 'a', status: 'PUBLISHED' })!, /published/);
  assert.equal(retryDelayMs(1), 60000);
  assert.equal(retryDelayMs(20), 6 * 3600000);
});

test('approvals: multi-stage progression, no self-approval, reasons required', () => {
  const base = { status: 'PENDING' as const, currentStage: 1, totalStages: 2, requestedById: 10, steps: [{ stage: 1, assigneeId: 20, roleKey: null, decision: 'PENDING' as const }, { stage: 2, assigneeId: null, roleKey: 'finance_officer', decision: 'PENDING' as const }] };
  assert.throws(() => decide(base, { id: 10, roleKeys: [] }, 'APPROVED'), /own request/);
  assert.throws(() => decide(base, { id: 21, roleKeys: [] }, 'APPROVED'), ApprovalError);
  assert.equal(decide(base, { id: 21, roleKeys: [], isReviewer: true }, 'APPROVED').currentStage, 2);
  assert.throws(() => decide(base, { id: 10, roleKeys: [], isReviewer: true }, 'APPROVED'), /own request/);
  const s1 = decide(base, { id: 20, roleKeys: [] }, 'APPROVED');
  assert.equal(s1.currentStage, 2);
  assert.equal(s1.status, 'PENDING');
  assert.throws(() => decide(s1, { id: 30, roleKeys: ['finance_officer'] }, 'REJECTED'), /reason/);
  const s2 = decide(s1, { id: 30, roleKeys: ['finance_officer'] }, 'APPROVED');
  assert.equal(s2.status, 'APPROVED');
  assert.throws(() => decide(s2, { id: 30, roleKeys: ['finance_officer'] }, 'APPROVED'), /no longer pending/);
  assert.ok(Object.keys(DEFAULT_POLICIES).length >= 10);
});

test('sales helpers', () => {
  assert.equal(mapLegacyStage('Follow-up 2'), 'qualification');
  assert.equal(mapLegacyStage('Won'), 'won');
  assert.equal(mapLegacyStage('Unknown'), 'new');
  assert.equal(formatReference('DP-INV', 2026, 1003), 'DP-INV-2026-1003');
  assert.equal(weightedPipeline([{ value: 100000, probability: 50 }, { value: 50000, probability: 10 }]), 55000);
  assert.deepEqual(contactKeys({ email: ' A@B.lk ', phone: '077 000 0001' }), ['e:a@b.lk', 'p:770000001']);
});

test('resources: every reference points at a defined resource; schemas validate', () => {
  const keys = new Set(RESOURCES.map((r) => r.key));
  assert.equal(keys.size, RESOURCES.length, 'duplicate resource keys');
  for (const r of RESOURCES) {
    for (const fd of r.fields) if (fd.type === 'ref') assert.ok(keys.has(fd.ref!.resource), `${r.key}.${fd.name} → ${fd.ref!.resource}`);
    for (const p of Object.values(r.permissions)) if (p) assert.ok(p in PERMISSIONS, `${r.key}: ${p}`);
  }
  const create = buildSchema(RESOURCE_MAP.clients, 'create');
  assert.equal(create.safeParse({ name: 'Acme', email: 'bad' }).success, false);
  const ok = create.safeParse({ name: 'Acme', email: '', budget: '50,000', industryId: '3', status: 'Active' });
  assert.ok(ok.success);
  assert.equal((ok as { data: Record<string, unknown> }).data.email, null);
  assert.equal((ok as { data: Record<string, unknown> }).data.budget, '50000');
  assert.equal(create.safeParse({ name: 'Acme', referenceNo: 'X' }).success, false, 'read-only field rejected');
  assert.equal(create.safeParse({}).success, false);
  assert.ok(buildSchema(RESOURCE_MAP.clients, 'update').safeParse({}).success);

  const packageFields = Object.fromEntries(RESOURCE_MAP.packages.fields.map((f) => [f.name, f]));
  assert.equal(packageFields.billingCycle.default, 'one-time');
  assert.equal(packageFields.priceType.default, 'Fixed');
  assert.equal(packageFields.price.default, '0');
  assert.equal(packageFields.discount.default, '0');
});

test('managing packages or services implies seeing the catalogue', () => {
  const base = { id: 9, kind: 'STAFF' as const };
  assert.equal(can({ ...base, grants: [{ permission: 'packages.manage', scope: 'all' }] }, 'services.view'), true);
  assert.equal(can({ ...base, grants: [{ permission: 'services.manage', scope: 'all' }] }, 'services.view'), true);
  assert.equal(can({ ...base, grants: [{ permission: 'research.prospects', scope: 'all' }] }, 'services.view'), false);
  // The implication only widens catalogue viewing; it does not grant management.
  assert.equal(can({ ...base, grants: [{ permission: 'services.view', scope: 'all' }] }, 'packages.manage'), false);
  // Clients never gain catalogue access through it beyond their own scope.
  assert.equal(scopeFor({ id: 1, kind: 'CLIENT', grants: [{ permission: 'packages.manage', scope: 'all' }] }, 'services.view'), 'own');
});
