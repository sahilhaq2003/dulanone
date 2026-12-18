import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  trialDay, decisionDeadline, trialSchedule, trialDayNumber, effectiveTrialStatus, activationBlockers, paymentUsd, nextContactAction, campaignAcceptsIntake, fallbackFinalCheck, leadStatusNeedsReason,
  modulesForTrack, moduleStates, scoreQuiz, parseQuiz, trainingDueDate, dayOpensOn, progressPct,
  DEFAULT_DELIVERABLES, ActivationFacts, GRANT_UPGRADES, DEFAULT_ROLES, PERMISSIONS,
} from '../src/index.js';

test('trial dates: workflow spec example (start 8 Dec)', () => {
  assert.equal(trialDay('2026-12-08', 1), '2026-12-08');
  assert.equal(trialDay('2026-12-08', 14), '2026-12-21');
  assert.equal(trialDay('2026-12-08', 15), '2026-12-22');
  assert.equal(decisionDeadline('2026-12-08'), '2026-12-29');
});

test('trial dates: development spec example T07 (start 10 Dec)', () => {
  assert.equal(trialDay('2026-12-10', 7), '2026-12-16');
  assert.equal(trialDay('2026-12-10', 13), '2026-12-22');
  assert.equal(trialDay('2026-12-10', 14), '2026-12-23');
  assert.equal(trialDay('2026-12-10', 15), '2026-12-24');
  assert.equal(decisionDeadline('2026-12-10'), '2026-12-31');
  assert.equal(trialDayNumber('2026-12-10', '2026-12-23'), 14);
});

test('trial schedule: Day 7/12/14/15/deadline milestones, unique keys, across month end', () => {
  const s = trialSchedule('2026-12-25');
  const by = Object.fromEntries(s.map((m) => [m.key, m.dueDate]));
  assert.equal(by.day7_report, '2026-12-31');
  assert.equal(by.day12_reminder, '2027-01-05');
  assert.equal(by.day14_stop, '2027-01-07');
  assert.equal(by.day15_report, '2027-01-08');
  assert.equal(by.decision_deadline, decisionDeadline('2026-12-25'));
  assert.equal(new Set(s.map((m) => m.key)).size, s.length);
  assert.equal(fallbackFinalCheck('2027-01-16').dueDate, '2027-01-19');
});

test('trial deliverables: 4 posts + 2 reels inside the 14 days', () => {
  assert.equal(DEFAULT_DELIVERABLES.filter((d) => d.kind === 'post').length, 4);
  assert.equal(DEFAULT_DELIVERABLES.filter((d) => d.kind === 'reel').length, 2);
  assert.ok(DEFAULT_DELIVERABLES.every((d) => d.dueDay >= 1 && d.dueDay <= 14));
});

test('trial status: completes after Day 14 and enters the decision period on Day 15, never backwards', () => {
  const t = { status: 'Trial active', startDate: '2026-12-08' };
  assert.equal(effectiveTrialStatus(t, '2026-12-21'), 'Trial active');
  assert.equal(effectiveTrialStatus(t, '2026-12-22'), 'Decision pending');
  assert.equal(effectiveTrialStatus({ status: 'Paid agreement / payment pending', startDate: '2026-12-08' }, '2026-12-30'), 'Paid agreement / payment pending');
  assert.equal(effectiveTrialStatus({ status: 'Pending start', startDate: '2026-12-08' }, '2026-12-30'), 'Pending start');
});

test('activation gates: missing agreement or unverified ad budget blocks the start (acceptance test 03)', () => {
  const ok: ActivationFacts = { status: 'Pending start', agreementRef: 'AG-1', agreementSignedAt: '2026-12-07', agreementFiles: 1, paymentStatus: 'Verified', verifiedUsd: 20, startDate: '2026-12-08', salesOwnerId: 1, marketingOwnerId: 2, producerId: 3, financeReviewerId: 4, accountOwnership: 'client', assetsReady: true, activeTrials: 0, capacity: 5 };
  assert.deepEqual(activationBlockers(ok), []);
  assert.equal(activationBlockers({ ...ok, agreementFiles: 0 }).length, 1);
  assert.equal(activationBlockers({ ...ok, paymentStatus: 'Submitted' }).length, 1);
  assert.deepEqual(activationBlockers({ ...ok, verifiedUsd: 10 }), []); // no minimum budget
  assert.equal(activationBlockers({ ...ok, activeTrials: 5 }).length, 1);
  assert.deepEqual(activationBlockers({ ...ok, activeTrials: 5, capacityOverride: true }), []);
  assert.ok(activationBlockers({ ...ok, status: 'Trial active' }).length > 0);
});

test('payment: LKR needs the agreed exchange rate', () => {
  assert.equal(paymentUsd({ currency: 'USD', amount: 20 }), 20);
  assert.equal(paymentUsd({ currency: 'LKR', amount: 6000, fxRate: 300 }), 20);
  assert.equal(paymentUsd({ currency: 'LKR', amount: 6000 }), null);
});

test('contact sequence: T0 intro, +1 day pack, +2 days after the pack a call, reply pauses (acceptance test 02)', () => {
  const t0 = new Date('2026-12-08T04:00:00Z');
  const h = (n: number) => new Date(t0.getTime() + n * 3_600_000);
  assert.equal(nextContactAction({ createdAt: t0 }, h(1)).key, 'send_intro');
  assert.equal(nextContactAction({ createdAt: t0 }, h(5)).overdue, true);
  const intro = { createdAt: t0, introSentAt: h(1), campaignStatus: 'Contact requested' };
  const pack = nextContactAction(intro, h(10));
  assert.equal(pack.key, 'send_info_pack');
  assert.equal(pack.overdue, false);
  assert.equal(nextContactAction(intro, h(30)).overdue, true);
  // No pack logged → stays on the pack step instead of advancing to a call.
  assert.equal(nextContactAction(intro, h(200)).key, 'send_info_pack');
  // 2 days measured from the actual pack send time (sent late, at +60h).
  const sent = { ...intro, infoPackSentAt: h(60), campaignStatus: 'Information sent' };
  const call = nextContactAction(sent, h(70));
  assert.equal(call.key, 'call');
  assert.equal(call.dueAt!.toISOString(), h(108).toISOString());
  assert.equal(nextContactAction({ ...sent, lastCallAt: h(110), lastCallOutcome: 'No answer' }, h(111)).key, 'disqualify_or_retry');
  // A reply cancels the no-response sequence.
  assert.equal(nextContactAction({ ...sent, respondedAt: h(61) }, h(200)).overdue, false);
  assert.equal(nextContactAction({ ...sent, campaignStatus: 'Disqualified' }, h(200)).key, 'none');
});

test('campaign intake window and lead reasons', () => {
  const c = { status: 'Active', startDate: '2026-12-06', endDate: '2027-02-28' };
  assert.equal(campaignAcceptsIntake(c, '2026-12-08'), true);
  assert.equal(campaignAcceptsIntake(c, '2027-03-01'), false);
  assert.equal(campaignAcceptsIntake({ ...c, status: 'Paused' }, '2026-12-08'), false);
  assert.equal(leadStatusNeedsReason('Disqualified'), true);
  assert.equal(leadStatusNeedsReason('Qualified'), false);
});

test('training: day-by-day unlocking, order, quiz scoring', () => {
  const mods = [
    { id: 1, day: 1, position: 1, track: 'all' }, { id: 2, day: 1, position: 2, track: 'all' }, { id: 3, day: 2, position: 1, track: 'inbound' },
    { id: 4, day: 2, position: 1, track: 'outbound' }, { id: 5, day: 3, position: 1, track: 'all' },
  ];
  const inbound = modulesForTrack(mods, 'inbound');
  assert.deepEqual(inbound.map((m) => m.id), [1, 2, 3, 5]);
  let s = moduleStates(inbound, new Set(), '2026-12-08', '2026-12-08');
  assert.equal(s.get(1), 'open');
  assert.equal(s.get(2), 'locked_order');
  s = moduleStates(inbound, new Set([1, 2]), '2026-12-08', '2026-12-08');
  assert.equal(s.get(3), 'locked_date');
  s = moduleStates(inbound, new Set([1, 2]), '2026-12-08', '2026-12-09');
  assert.equal(s.get(3), 'open');
  assert.equal(s.get(5), 'locked_order');
  assert.equal(dayOpensOn('2026-12-08', 3), '2026-12-10');
  assert.equal(trainingDueDate('2026-12-08', 5), '2026-12-12');
  const quiz = parseQuiz([{ q: 'a', choices: ['x', 'y'], correct: 1 }, { q: 'b', choices: ['x', 'y'], correct: 0 }, { bad: true }]);
  assert.equal(quiz.length, 2);
  assert.equal(scoreQuiz(quiz, [1, 0]), 100);
  assert.equal(scoreQuiz(quiz, [1, 1]), 50);
  assert.equal(scoreQuiz(quiz, [1]), 50);
  assert.equal(progressPct(4, 1), 25);
});

test('grant upgrades only reference known roles and permissions', () => {
  const roles = new Set(DEFAULT_ROLES.map((r) => r.key));
  for (const up of GRANT_UPGRADES) for (const [role, grants] of Object.entries(up.grants)) {
    assert.ok(roles.has(role), role);
    for (const g of grants) assert.ok((Array.isArray(g) ? g[0] : g) in PERMISSIONS, String(g));
  }
});
