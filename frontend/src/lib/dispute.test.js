import { test } from 'node:test';
import assert from 'node:assert/strict';
import { disputeSummary, timelineOf, describeRun, partyName } from './runs.js';

const needs = [
  { id: 'N1', shelterName: 'Shelter A', itemType: 'BLANKET' },
  { id: 'N2', shelterName: 'Shelter B', itemType: 'BLANKET' },
];
const run = (over = {}) => ({
  id: 'R1', state: 'CARRYING', itemType: 'BLANKET', volunteerName: 'Asha', sourcePointName: 'North Hub', destination: 'N1', version: 5,
  claimed: 20, reserved: 0, carried: 20, delivered: 0, returned: 0, released: 0,
  instructionVersion: 2, ackedVersion: 2, openHandoverNo: 2, nextHandoverNo: 3, ...over,
});
const rep = (qty) => ({ qty, at: null, seenVersion: 2, stale: false });
const handover = (over = {}) => ({ id: 'R1#2', runId: 'R1', no: 2, type: 'DELIVERY', needId: 'N1', status: 'DISPUTED', reason: 'QTY_DIFFERENT', giverReport: rep(8), receiverReport: rep(7), confirmedQty: null, history: [], ...over });
const HIDDEN = { qty: null, hidden: true };

test('a dispute shows both counts, who gave each, and the difference', () => {
  const d = disputeSummary(handover(), run(), needs, 'shelter');
  assert.deepEqual(d.rows.map((r) => [r.who, r.qty, r.did]), [['Asha', 8, 'handed over'], ['Shelter A', 7, 'received']]);
  assert.equal(d.diff, 1);
  assert.equal(d.exceeds, false);
  assert.match(d.why, /1 blanket apart/);
  assert.match(d.nothingMoved, /No stock has moved/);
});

test('the viewer sees which row is theirs, and only a party can recount', () => {
  const asShelter = disputeSummary(handover(), run(), needs, 'shelter');
  assert.deepEqual(asShelter.rows.map((r) => r.you), [false, true]);
  assert.equal(asShelter.canRecount, true);
  const asVolunteer = disputeSummary(handover(), run(), needs, 'volunteer');
  assert.deepEqual(asVolunteer.rows.map((r) => r.you), [true, false]);
  const asCoordinator = disputeSummary(handover(), run(), needs, 'coordinator'); // a bystander on deliveries
  assert.equal(asCoordinator.canRecount, false);
  assert.deepEqual(asCoordinator.rows.map((r) => r.you), [false, false]);
});

test('on a pickup the coordinator is a party and may recount', () => {
  const d = disputeSummary(handover({ type: 'PICKUP', needId: null, giverReport: rep(20), receiverReport: rep(18) }), run({ reserved: 20, carried: 0 }), needs, 'coordinator');
  assert.equal(d.canRecount, true);
  assert.equal(d.rows[0].who, 'The coordinator (North Hub)');
  assert.equal(d.rows[0].you, true);
  assert.equal(d.diff, 2);
});

test('equal counts can still be disputed when the ledger holds fewer, and the card says so', () => {
  const d = disputeSummary(handover({ reason: 'QTY_EXCEEDS_LEDGER', giverReport: rep(15), receiverReport: rep(15) }), run({ carried: 12 }), needs, 'volunteer');
  assert.equal(d.exceeds, true);
  assert.match(d.why, /Both sides counted 15, but the ledger shows only 12 blankets/);
});

test('NEVER shows a lone count: no summary unless both sides have reported', () => {
  assert.equal(disputeSummary(handover({ status: 'WAITING', giverReport: rep(8), receiverReport: null }), run(), needs, 'volunteer'), null);
  assert.equal(disputeSummary(handover({ status: 'WAITING', giverReport: HIDDEN, receiverReport: null }), run(), needs, 'shelter'), null);
  // even a (wrongly) disputed handover with one hidden side shows nothing
  assert.equal(disputeSummary(handover({ giverReport: HIDDEN }), run(), needs, 'shelter'), null);
  assert.equal(disputeSummary(handover({ status: 'CONFIRMED', confirmedQty: 8, receiverReport: rep(8) }), run(), needs, 'shelter'), null);
  assert.equal(disputeSummary(null, run(), needs, 'shelter'), null);
});

test('the timeline uses plain words for a dispute, with no raw code', () => {
  const events = timelineOf(run(), [handover()], needs);
  const e = events.find((x) => x.key === 'R1#2');
  assert.equal(e.state, 'block');
  assert.equal(e.title, 'Delivery to Shelter A: counts differ');
  assert.equal(e.detail, 'Asha counted 8, Shelter A counted 7. Nothing has moved; waiting for a recount.');
  assert.doesNotMatch(JSON.stringify(events), /QTY_DIFFERENT|QTY_EXCEEDS_LEDGER/);
});

test('the timeline explains a ledger dispute without the code', () => {
  const events = timelineOf(run({ carried: 12 }), [handover({ reason: 'QTY_EXCEEDS_LEDGER', giverReport: rep(15), receiverReport: rep(15) })], needs);
  const e = events.find((x) => x.key === 'R1#2');
  assert.match(e.detail, /Both sides counted 15, but the ledger shows only 12/);
  assert.doesNotMatch(e.detail, /QTY_/);
});

test('a confirmed handover after a recount shows the replaced count', () => {
  const h = handover({ status: 'CONFIRMED', reason: null, confirmedQty: 8, receiverReport: rep(8), history: [{ side: 'receiver', qty: 7 }] });
  const e = timelineOf(run({ carried: 12, delivered: 8, openHandoverNo: null }), [h], needs).find((x) => x.key === 'R1#2');
  assert.equal(e.state, 'done');
  assert.equal(e.title, 'Delivery to Shelter A confirmed: 8');
  assert.equal(e.detail, 'Both counts matched after a recount. Replaced: Shelter A 7.');
});

test('a plain confirmation says both counts matched', () => {
  const h = handover({ status: 'CONFIRMED', reason: null, confirmedQty: 8, receiverReport: rep(8) });
  assert.equal(timelineOf(run(), [h], needs).find((x) => x.key === 'R1#2').detail, 'Both counts matched.');
});

test('a waiting handover says who has counted but never the number', () => {
  for (const g of [rep(8), HIDDEN]) {
    const h = handover({ status: 'WAITING', reason: null, giverReport: g, receiverReport: null });
    const e = timelineOf(run(), [h], needs).find((x) => x.key === 'R1#2');
    assert.equal(e.detail, 'Asha has counted. Waiting for Shelter A.');
    assert.doesNotMatch(JSON.stringify(e), /\b8\b/);
  }
  const pickup = handover({ type: 'PICKUP', needId: null, status: 'WAITING', reason: null, giverReport: null, receiverReport: HIDDEN });
  assert.equal(timelineOf(run({ reserved: 20, carried: 0 }), [pickup], needs).find((x) => x.key === 'R1#2').detail, 'Asha has counted. Waiting for the coordinator (North Hub).');
});

test('the headline for a ledger dispute does not claim the counts differ', () => {
  const h = handover({ reason: 'QTY_EXCEEDS_LEDGER', giverReport: rep(15), receiverReport: rep(15) });
  assert.match(describeRun(run({ carried: 12 }), { needs, handovers: [h] }).headline, /does not fit the ledger/);
  assert.match(describeRun(run(), { needs, handovers: [handover()] }).headline, /counts differ/);
});

test('party names', () => {
  const h = handover();
  assert.equal(partyName('giver', h, run(), needs), 'Asha');
  assert.equal(partyName('receiver', h, run(), needs), 'Shelter A');
});
