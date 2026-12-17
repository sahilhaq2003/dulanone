import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  periodWindow, shiftPeriod, workingDays, elapsedWorkingDays, businessDayFraction, evaluateProgress, distribute, planDistribution, funnelRates, furthestStage,
  scopeFor, expandGrants, DEFAULT_ROLES, GRANT_UPGRADES, PERMISSIONS,
} from '../src/index.js';

const cal = { workdays: [1, 2, 3, 4, 5], holidays: [] as string[] };

test('period windows: Monday–Sunday weeks and calendar months', () => {
  assert.deepEqual(periodWindow('weekly', '2026-12-17'), { start: '2026-12-14', end: '2026-12-20' });
  assert.deepEqual(periodWindow('weekly', '2026-12-20'), { start: '2026-12-14', end: '2026-12-20' }); // Sunday
  assert.deepEqual(periodWindow('monthly', '2026-02-10'), { start: '2026-02-01', end: '2026-02-28' });
  assert.deepEqual(periodWindow('monthly', '2028-02-10'), { start: '2028-02-01', end: '2028-02-29' });
  assert.deepEqual(periodWindow('daily', '2026-12-17'), { start: '2026-12-17', end: '2026-12-17' });
  assert.equal(shiftPeriod('monthly', '2026-12-31', 1), '2027-01-01');
  assert.equal(shiftPeriod('weekly', '2026-12-17', -1), '2026-12-10');
});

test('working days skip weekends and holidays', () => {
  assert.equal(workingDays('2026-12-01', '2026-12-31', cal).length, 23);
  assert.equal(workingDays('2026-12-01', '2026-12-31', { workdays: [1, 2, 3, 4, 5], holidays: ['2026-12-25'] }).length, 22);
  assert.equal(workingDays('2026-12-01', '2026-12-31', { workdays: [1, 2, 3, 4, 5, 6], holidays: [] }).length, 27);
  // Wed 17 Dec at 13:00 (half the 9–17 day): 12 full days before + 0.5
  assert.equal(elapsedWorkingDays('2026-12-01', '2026-12-31', '2026-12-17', businessDayFraction(13), cal), 12.5);
  assert.equal(elapsedWorkingDays('2026-12-01', '2026-12-31', '2026-11-30', 1, cal), 0);
  assert.equal(elapsedWorkingDays('2026-12-01', '2026-12-31', '2027-01-05', 0, cal), 23);
});

test('spec example: 400 leads over 20 working days → 100 per 5-day week, 20 per day', () => {
  // March 2027 (Mon 1 – Fri 26 has 20 working days if we stop at the 26th)
  const plan = planDistribution(400, '2027-03-01', '2027-03-26', cal);
  assert.equal(plan.workingDays, 20);
  assert.deepEqual(plan.weekly.map((w) => w.value), [100, 100, 100, 100]);
  assert.ok(plan.daily.every((d) => d.value === 20));
  assert.equal(plan.daily.reduce((a, d) => a + d.value, 0), 400);
});

test('distribution always adds up exactly (largest remainder), also for partial weeks and money', () => {
  const plan = planDistribution(400, '2026-12-01', '2026-12-31', cal); // 23 working days, 5 partial/full weeks
  assert.equal(plan.daily.reduce((a, d) => a + d.value, 0), 400);
  assert.equal(plan.weekly.reduce((a, w) => a + w.value, 0), 400);
  assert.equal(plan.weekly[0]!.start, '2026-12-01');
  assert.equal(plan.weekly.at(-1)!.end, '2026-12-31');
  assert.deepEqual(distribute(10, [1, 1, 1]), [4, 3, 3]);
  assert.deepEqual(distribute(100, [1, 1, 1], 2), [33.34, 33.33, 33.33]);
  assert.deepEqual(distribute(5, [0, 0]), [0, 0]);
});

test('status uses expected progress from elapsed working days, not completion % alone', () => {
  const base = { target: 400, start: '2026-12-01', end: '2026-12-31', calendar: cal, dayFraction: 0 };
  // 40% done with ~52% of working time elapsed (12 of 23 days) → 0.77 of pace → at risk
  const mid = evaluateProgress({ ...base, achieved: 160, today: '2026-12-17' });
  assert.equal(mid.status, 'at_risk');
  assert.equal(mid.remaining, 240);
  assert.equal(mid.remainingDays, 11);
  assert.equal(mid.requiredPerDay, 21.82);
  // The same 40% after 3 days is far ahead → on track
  assert.equal(evaluateProgress({ ...base, achieved: 160, today: '2026-12-04' }).status, 'on_track');
  // 20% halfway → behind
  assert.equal(evaluateProgress({ ...base, achieved: 80, today: '2026-12-17' }).status, 'behind');
  // Done → completed, needs nothing more
  const done = evaluateProgress({ ...base, achieved: 410, today: '2026-12-17' });
  assert.equal(done.status, 'completed');
  assert.equal(done.requiredPerDay, 0);
  assert.equal(done.pct, 102.5);
  // Not started: before the period, or nothing expected yet
  assert.equal(evaluateProgress({ ...base, achieved: 0, today: '2026-11-30' }).status, 'not_started');
  assert.equal(evaluateProgress({ ...base, achieved: 0, today: '2026-12-01', dayFraction: 0 }).status, 'not_started');
  // Ended without reaching the target → behind, nothing left to plan
  const missed = evaluateProgress({ ...base, achieved: 300, today: '2027-01-02' });
  assert.equal(missed.status, 'behind');
  assert.equal(missed.ended, true);
  assert.equal(missed.requiredPerDay, null);
});

test('daily target pacing during the working day', () => {
  const d = { target: 20, start: '2026-12-17', end: '2026-12-17', today: '2026-12-17', calendar: cal };
  assert.equal(evaluateProgress({ ...d, achieved: 0, dayFraction: businessDayFraction(9.1) }).status, 'not_started');
  assert.equal(evaluateProgress({ ...d, achieved: 10, dayFraction: businessDayFraction(13) }).status, 'on_track');
  assert.equal(evaluateProgress({ ...d, achieved: 3, dayFraction: businessDayFraction(16) }).status, 'behind');
  assert.equal(evaluateProgress({ ...d, achieved: 10, dayFraction: businessDayFraction(13) }).requiredPerDay, 10);
});

test('ceiling targets (lower is better)', () => {
  const c = { target: 5, start: '2026-12-01', end: '2026-12-31', today: '2026-12-17', calendar: cal, dayFraction: 0.5, direction: 'lower' as const };
  assert.equal(evaluateProgress({ ...c, achieved: 3 }).status, 'on_track');
  assert.equal(evaluateProgress({ ...c, achieved: 9 }).status, 'behind');
  assert.equal(evaluateProgress({ ...c, achieved: 3, today: '2027-01-01' }).status, 'completed');
});

test('funnel conversion rates and furthest stage', () => {
  assert.deepEqual(funnelRates([100, 50, 25, 0, 0]), [null, 50, 50, 0, null]);
  assert.equal(furthestStage([true, true, false, true, false]), 3);
  assert.equal(furthestStage([true, false, false]), 0);
});

test('target permissions: viewers, managers by scope, sales.targets.manage implies targets.manage', () => {
  assert.ok(PERMISSIONS['targets.manage'] && PERMISSIONS['targets.view'] && PERMISSIONS['targets.approve'] && PERMISSIONS['targets.configure']);
  const up = GRANT_UPGRADES.find((g) => g.id === '2026-12-targets')!;
  assert.ok(up.grants.sales_executive!.includes('targets.view'));
  assert.ok(!up.grants.sales_executive!.includes('targets.manage'));
  assert.deepEqual(up.grants.department_manager!.find((g) => Array.isArray(g) && g[0] === 'targets.manage'), ['targets.manage', 'department']);
  // The existing Sales Manager role (sales.targets.manage) can manage targets even before the upgrade runs.
  const sm = expandGrants(DEFAULT_ROLES.find((r) => r.key === 'sales_manager')!);
  assert.equal(scopeFor({ id: 1, grants: sm }, 'targets.manage'), 'all');
  assert.equal(scopeFor({ id: 1, grants: sm }, 'targets.view'), 'all');
  const se = expandGrants(DEFAULT_ROLES.find((r) => r.key === 'sales_executive')!);
  assert.equal(scopeFor({ id: 2, grants: [...se, { permission: 'targets.view', scope: 'all' }] }, 'targets.manage'), null);
  assert.equal(scopeFor({ id: 3, kind: 'CLIENT', grants: [{ permission: 'portal.access', scope: 'all' }] }, 'targets.view'), null);
});

test('duplicate prevention: each business fact counts once per target window', async () => {
  const { aggregateEvents } = await import('../src/index.js');
  const ev = [
    { key: 'lead42', userId: 1, value: 1, campaignId: 7 }, // lead 42 called by user 1
    { key: 'lead42', userId: 1, value: 1, campaignId: 7 }, // …and emailed later the same period
    { key: 'lead42', userId: 2, value: 1, campaignId: 7 }, // …and contacted by user 2
    { key: 'lead43', userId: 2, value: 1, campaignId: null },
    { key: 'lead44', userId: null, value: 1, campaignId: null },
  ];
  assert.deepEqual(aggregateEvents(ev, new Set([1]), null, 'count'), { value: 1, records: 1 });
  assert.deepEqual(aggregateEvents(ev, new Set([2]), null, 'count'), { value: 2, records: 2 });
  assert.deepEqual(aggregateEvents(ev, new Set([1, 2]), null, 'count'), { value: 2, records: 2 }); // team: lead 42 once
  assert.deepEqual(aggregateEvents(ev, null, null, 'count'), { value: 3, records: 3 }); // company incl. unowned
  assert.deepEqual(aggregateEvents(ev, null, 7, 'count'), { value: 1, records: 1 }); // campaign filter
  const money = [{ key: 'd1', userId: 1, value: 1500.5, campaignId: null }, { key: 'd1', userId: 1, value: 1500.5, campaignId: null }, { key: 'd2', userId: 1, value: 499.5, campaignId: null }];
  assert.equal(aggregateEvents(money, new Set([1]), null, 'sum').value, 2000);
});
