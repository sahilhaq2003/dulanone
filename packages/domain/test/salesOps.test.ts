import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as d from '../src/index.js';

const research = { companyName: 'City Hotel', industry: 'Hotels', businessType: 'Hotel', city: 'Kandy', phone: '081 222 3344', services: ['Website'], researchNotes: 'Busy hotel without a booking page.', sourcePlatform: 'Google Maps', sourceUrls: ['https://maps.google.com/?cid=1'] };
const fields = (x: { field: string }[]) => x.map((i) => i.field);

test('research needs the mandatory details and a real source URL', () => {
  assert.deepEqual(d.researchIssues(research), []);
  assert.deepEqual(fields(d.researchIssues({ ...research, sourceUrls: [] })), ['sourceUrls']);
  assert.equal(d.researchIssues({ ...research, sourceUrls: [] })[0]!.message, 'Source URL is required.');
  for (const bad of ['maps', 'ftp://x.lk', 'javascript:alert(1)', 'https://localhost', 'https://a b.lk']) assert.equal(d.isValidSourceUrl(bad), false, bad);
  assert.equal(d.safeUrl('javascript:alert(1)'), null);
  assert.equal(d.safeUrl('example.lk'), 'https://example.lk');
});

test('duplicates: phone formats, source links and branches', () => {
  const a = { name: 'City Hotel (Pvt) Ltd', phone: '077 123 4567', city: 'Kandy' };
  assert.equal(d.compareBusinesses(a, { name: 'Other', phone: '+94771234567' })!.strength, 'confirmed');
  assert.equal(d.compareBusinesses(a, { name: 'The City Hotel', phone: '0112223344', city: 'kandy' })!.strength, 'confirmed');
  assert.equal(d.compareBusinesses(a, { name: 'City Hotel', phone: '0112223344', city: 'Galle' })!.strength, 'possible');
  assert.equal(d.compareBusinesses(a, { name: 'Sea View', phone: '0112223344' }), null);
  assert.equal(d.urlKey('https://www.x.lk/a/?utm_source=f'), d.urlKey('http://x.lk/a'));
  assert.equal(d.domainKey('https://facebook.com/shop'), null);
});

test('stages follow the main order', () => {
  assert.deepEqual(d.nextStages('new'), ['contacted', 'lost']);
  assert.ok(!d.nextStages('contacted').includes('follow_up_2'));
  assert.deepEqual(d.nextStages('won'), []);
  assert.equal(d.newLeadState(null), 'Not contacted');
  assert.equal(d.newLeadState('Line busy'), 'Line busy');
  assert.equal(d.newLeadState('Unreachable'), 'Temporarily unreachable');
});

test('stage clock: limits, warning day and working days', () => {
  const at = (stageKey: string, hours: number, more = {}) => d.stageClock({ stageKey, enteredAt: new Date(Date.UTC(2027, 0, 4)), assigned: true, ...more }, new Date(Date.UTC(2027, 0, 4) + hours * 3_600_000)).state;
  assert.equal(at('new', 23), 'ok');
  assert.equal(at('new', 25), 'approaching');
  assert.equal(at('new', 48), 'exceeded');
  assert.equal(at('follow_up_2', 47), 'ok');
  assert.equal(at('follow_up_2', 72), 'exceeded');
  assert.equal(at('won', 900), 'none');
  assert.equal(at('new', 900, { assigned: false }), 'none');
  // Friday + 2 working days = Tuesday.
  const friday = { stageKey: 'new', enteredAt: new Date(Date.UTC(2027, 0, 8)), assigned: true, mode: 'working' as const, calendar: { workdays: [1, 2, 3, 4, 5], holidays: [] } as unknown as d.WorkCalendar };
  assert.equal(d.stageClock(friday, new Date(Date.UTC(2027, 0, 11))).state, 'approaching');
  assert.equal(d.stageClock(friday, new Date(Date.UTC(2027, 0, 12, 1))).state, 'exceeded');
});

test('answered calls need a duration and a screenshot; a failed call needs neither for evidence', () => {
  assert.deepEqual(d.callEvidenceIssues({ outcome: 'Answered' }).map((i) => i.message), ['Call duration is required.', 'Call screenshot is required.']);
  assert.deepEqual(d.callEvidenceIssues({ outcome: 'Line busy' }), []);
  assert.deepEqual(fields(d.callEvidenceIssues({ outcome: 'Answered', durationSeconds: 20, hasScreenshot: true }, 30)), ['durationSeconds']);
});

const visibleAnswers = (over: d.CallingFormData = {}) => { const a: d.CallingFormData = { ...over }; for (let i = 0; i < 5; i++) for (const s of d.CALLING_FORM) for (const f of s.fields) if (f.required && d.callingFieldVisible(f, a) && !a[f.key]) a[f.key] = f.type === 'select' ? f.options![0] : f.type === 'money' ? '45000' : f.type === 'date' ? '2027-01-10' : f.undisclosed ? 'Not Disclosed' : 'Answer'; return a; };
test('calling form: honest “not disclosed” answers complete it; Package B only after Package A is rejected', () => {
  const ok = visibleAnswers();
  assert.deepEqual(d.callingFormIssues(ok), []);
  assert.deepEqual(fields(d.callingFormIssues({ ...ok, nextFollowUpDate: '' })), ['nextFollowUpDate']);
  const b = d.CALLING_FORM.flatMap((s) => s.fields).find((f) => f.key === 'packageBId')!;
  assert.equal(d.callingFieldVisible(b, { ...ok, packageBOffered: 'Yes' }), false);
  assert.equal(d.callingFieldVisible(b, { ...ok, packageAResponse: 'Rejected', packageBOffered: 'Yes' }), true);
  assert.ok(fields(d.callingFormIssues({ ...ok, packageAResponse: 'Rejected' })).includes('packageARejection'));
});

test('first contact: New, own lead, answered call with evidence, complete form', () => {
  const ok = { stageKey: 'new', ownerId: 1, actorId: 1, call: { outcome: 'Answered', durationSeconds: 60, hasScreenshot: true }, form: visibleAnswers() };
  assert.deepEqual(d.firstContactIssues(ok), []);
  assert.deepEqual(fields(d.firstContactIssues({ ...ok, actorId: 2 })), ['owner']);
  assert.deepEqual(fields(d.firstContactIssues({ ...ok, call: { outcome: 'Not answered' } })), ['call']);
  assert.deepEqual(fields(d.firstContactIssues({ ...ok, form: null })), ['form']);
});

test('follow-ups: reason for no meeting, next step and, in Follow-up 02, package and objections', () => {
  const ok = { outcome: 'Answered', durationSeconds: 60, hasScreenshot: true, customerResponse: 'Will decide', meetingStatus: 'Meeting arranged', nextAction: 'Visit', nextFollowUpDate: '2027-01-10' };
  assert.deepEqual(d.followUpIssues(ok), []);
  assert.deepEqual(fields(d.followUpIssues({ ...ok, meetingStatus: 'Not arranged' })), ['noMeetingReason']);
  assert.deepEqual(fields(d.followUpIssues({ ...ok, nextFollowUpDate: null })), ['nextFollowUpDate']);
  assert.deepEqual(fields(d.secondFollowUpIssues(ok)), ['packageStatus', 'objections']);
});

test('lost needs a category and a real explanation', () => {
  assert.deepEqual(fields(d.lostIssues({})), ['lostCategory', 'lostReason']);
  assert.deepEqual(fields(d.lostIssues({ lostCategory: 'Budget limitation', lostReason: 'Budget limitation' })), ['lostReason']);
  assert.deepEqual(d.lostIssues({ lostCategory: 'Budget limitation', lostReason: 'Owner postponed the project to June' }), []);
  const gone = { lostCategory: 'Unreachable after required contact attempts', lostReason: 'Phone off on every attempt' };
  assert.equal(d.lostIssues(gone, 2, 3).length, 1);
  assert.equal(d.lostIssues(gone, 3, 3).length, 0);
});

test('an invoice or an unchecked slip is never a win', () => {
  assert.equal(d.commercialStage({ invoiced: true, proposalAccepted: true }), 'Invoice created');
  assert.equal(d.commercialStage({ invoiced: true, slipPending: true }), 'Payment pending');
  assert.equal(d.commercialStage({ verifiedPayment: true }), 'Payment verified');
  assert.equal(d.commercialStage({ won: true }), 'Won');
});

test('targets: planned amounts, progress and verdicts', () => {
  const t = d.TARGET_PRESETS.acquisition;
  assert.equal(d.plannedTarget(t, 'daily', 1), 20);
  assert.equal(d.plannedTarget(t, 'daily', 0), 0);
  assert.equal(d.plannedTarget(t, 'weekly', 5), 100);
  assert.equal(d.plannedTarget(t, 'monthly', 22), 500);
  assert.deepEqual(d.progressOf(20, 18), { target: 20, actual: 18, remaining: 2, variance: -2, pct: 90 });
  assert.equal(d.progressOf(0, 3).pct, null);
  assert.equal(d.remainingText(2, 'contact'), 'Two contacts remaining.');
  assert.equal(d.remainingText(1, 'contact'), 'One contact remaining.');
  const day = { date: '2027-01-05', today: '2027-01-05', hour: 15, endHour: 18, target: 20, actual: 19 };
  assert.equal(d.dayVerdict(day), 'in_progress');
  assert.equal(d.dayVerdict({ ...day, hour: 18 }), 'missed');
  assert.equal(d.dayVerdict({ ...day, hour: 18, actual: 20 }), 'met');
  assert.equal(d.dayVerdict({ ...day, target: 0 }), 'off');
  assert.equal(d.expectedByNow(100, ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08'], '2027-01-06', false), 40);
});
