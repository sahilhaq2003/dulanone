import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followUpState, followUpDeadline, followUpAnyTimeToday, overdueDuration, reminderNumber, overdueFollowUpEmail, matchesCommunication, notificationCategory, paymentStage } from '../src/index.js';

// 2026-12-29 14:30 in Sri Lanka
const now = new Date('2026-12-29T09:00:00.000Z');

test('a follow-up with a time is overdue as soon as that time passes', () => {
  assert.equal(followUpState({ nextFollowUpAt: '2026-12-29T08:59:00.000Z' }, now), 'overdue');
  assert.equal(followUpState({ nextFollowUpAt: '2026-12-29T09:01:00.000Z' }, now), 'today');
  assert.equal(followUpState({ nextFollowUpAt: '2026-12-29T19:00:00.000Z' }, now), 'upcoming', '00:30 the next day in Sri Lanka');
});

test('a follow-up saved as a day only is due until the end of that day in Sri Lanka', () => {
  const today = followUpAnyTimeToday(now);
  assert.equal(today.toISOString(), '2026-12-29T00:00:00.000Z');
  assert.equal(followUpState({ nextFollowUpAt: today }, now), 'today');
  assert.equal(followUpDeadline(today).toISOString(), '2026-12-29T18:30:00.000Z');
  assert.equal(followUpState({ nextFollowUpAt: today }, new Date('2026-12-29T18:30:00.000Z')), 'overdue');
  assert.equal(followUpAnyTimeToday(new Date('2026-12-29T18:30:00.000Z')).toISOString(), '2026-12-30T00:00:00.000Z');
});

test('completed and cancelled apply only while nothing new is scheduled', () => {
  assert.equal(followUpState({ nextFollowUpAt: null }, now), 'none');
  assert.equal(followUpState({ nextFollowUpAt: null, followUpStatus: 'completed' }, now), 'completed');
  assert.equal(followUpState({ nextFollowUpAt: null, followUpStatus: 'cancelled' }, now), 'cancelled');
  assert.equal(followUpState({ nextFollowUpAt: '2027-01-05T04:00:00.000Z', followUpStatus: 'completed' }, now), 'upcoming');
});

test('overdue duration and reminder number', () => {
  assert.equal(overdueDuration('2026-12-27T06:00:00.000Z', now), '2 days 3 hours');
  assert.equal(overdueDuration('2026-12-29T08:15:00.000Z', now), '45 minutes');
  assert.equal(reminderNumber('2026-12-29T08:00:00.000Z', now, 24), 0);
  assert.equal(reminderNumber('2026-12-27T08:00:00.000Z', now, 24), 2);
  assert.equal(reminderNumber('2026-11-01T08:00:00.000Z', now, 24, 3), 2, 'capped by the maximum');
});

test('overdue email uses the agreed subject and wording', () => {
  const m = overdueFollowUpEmail({ employee: 'Test Rep', businessName: 'Sun\nHotel', contactPerson: null, campaign: null, followUpAt: new Date('2026-12-28T04:30:00.000Z'), status: 'Contacted', url: 'https://x/sales/leads/5' }, now);
  assert.equal(m.subject, 'Overdue Client Follow-up – Sun Hotel');
  for (const line of ['Dear Test Rep,', '- Contact Person: Not recorded', '- Related Campaign: Not linked to a campaign', '- Overdue Duration: 1 day 4 hours', '- Current Status: Contacted', 'View Lead: https://x/sales/leads/5', 'Automated Management Notification']) assert.ok(m.body.includes(line), line);
  assert.match(m.body, /Scheduled Follow-up: 28 Dec 2026,? (at )?10:00 am/i);
});

test('communication filter, notification categories and payment stages', () => {
  const c = { whatsapp: '2026-12-29', email: null, contact_form: null };
  assert.equal(matchesCommunication(c, 'whatsapp'), true);
  assert.equal(matchesCommunication(c, 'no_email'), true);
  assert.equal(matchesCommunication(c, 'none'), false);
  assert.equal(notificationCategory('trial.milestone_due'), 'campaign');
  assert.equal(notificationCategory('lead.followup_overdue'), 'followup_overdue');
  assert.equal(notificationCategory('task.assigned'), 'general');
  assert.equal(paymentStage({ status: 'ISSUED' }), 'Issued – awaiting payment');
  assert.equal(paymentStage({ status: 'PARTIAL', pendingSlips: 1 }), 'Slip submitted – verification pending');
  assert.equal(paymentStage({ status: 'ISSUED', lastSlipRejected: true }), 'Slip rejected – awaiting payment');
  assert.equal(paymentStage({ status: 'PAID' }), 'Payment verified');
});
