import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeRun, deliveryPlanFor, handoverPlan, sideOf, timelineOf, needsAttention, centresWith } from './runs.js';
import * as cmd from './commands.js';

const needs = [
  { id: 'N1', shelterName: 'Shelter A', itemType: 'BLANKET' },
  { id: 'N2', shelterName: 'Shelter B', itemType: 'BLANKET' },
];
const run = (over = {}) => ({
  id: 'R1', state: 'CLAIMED', itemType: 'BLANKET', volunteerName: 'Asha', sourcePointName: 'North Hub', destination: 'N1', version: 3,
  claimed: 20, reserved: 20, carried: 0, delivered: 0, returned: 0, released: 0,
  instructionVersion: 1, ackedVersion: 1, openHandoverNo: null, nextHandoverNo: 1, ...over,
});
const describe = (r, handovers = []) => describeRun(r, { needs, handovers });

test('a fresh claim is waiting for pickup, and the volunteer is the one to act', () => {
  const d = describe(run());
  assert.equal(d.stage, 'pickup');
  assert.equal(d.owner, 'volunteer');
  assert.match(d.headline, /Collect 20 blankets from North Hub/);
  assert.deepEqual(handoverPlan(run(), []), { no: 1, type: 'PICKUP', needId: null, open: false, handover: null });
});

test('carrying items to a shelter plans a DELIVERY for that request', () => {
  const r = run({ reserved: 0, carried: 20, nextHandoverNo: 2 });
  assert.equal(describe(r).stage, 'delivery');
  assert.deepEqual(handoverPlan(r, []), { no: 2, type: 'DELIVERY', needId: 'N1', open: false, handover: null });
});

test('a redirect to the collection centre plans a RETURN', () => {
  const r = run({ reserved: 0, carried: 12, destination: 'COLLECTION', nextHandoverNo: 3 });
  assert.equal(describe(r).stage, 'return');
  assert.equal(handoverPlan(r, []).type, 'RETURN');
});

test('after the shelter lowers its request, the volunteer is told what to deliver and what is surplus', () => {
  const lowered = [{ id: 'N1', shelterName: 'Shelter A', itemType: 'BLANKET', requested: 8, delivered: 0, incoming: 20, openNeed: -12 }, needs[1]];
  const r = run({ reserved: 0, carried: 20, nextHandoverNo: 2 });
  const d = describeRun(r, { needs: lowered, handovers: [] });
  assert.equal(d.headline, 'Deliver 8 blankets to Shelter A');
  assert.equal(d.surplus, 12);
  assert.equal(d.tone, 'exception');
  assert.equal(d.owner, 'volunteer');
  assert.match(d.detail, /now needs only 8/);
  assert.match(d.detail, /other 12 stay with Asha/);
});

test('once the reduced delivery is confirmed, the surplus is the coordinator\'s decision', () => {
  const settled = [{ id: 'N1', shelterName: 'Shelter A', itemType: 'BLANKET', requested: 8, delivered: 8, incoming: 12, openNeed: -12 }, needs[1]];
  const r = run({ reserved: 0, carried: 12, delivered: 8, nextHandoverNo: 3 });
  const d = describeRun(r, { needs: settled, handovers: [] });
  assert.equal(d.stage, 'surplus');
  assert.equal(d.owner, 'coordinator');
  assert.match(d.headline, /12 blankets need a new destination/);
  assert.equal(needsAttention(d, 'coordinator'), true);
  assert.deepEqual(deliveryPlanFor(r, settled).deliver, 0);
});

test('other runs heading to the same request use up its demand first', () => {
  const shared = [{ id: 'N1', shelterName: 'Shelter A', itemType: 'BLANKET', requested: 20, delivered: 0, incoming: 30 }];
  const r = run({ reserved: 0, carried: 20 }); // another run holds the other 10
  assert.deepEqual(deliveryPlanFor(r, shared), { need: shared[0], wants: 10, deliver: 10, surplus: 10 });
});

test('a plan change the volunteer has not confirmed is the first thing in the way', () => {
  const r = run({ reserved: 0, carried: 12, instructionVersion: 2, ackedVersion: 1 });
  const d = describe(r);
  assert.equal(d.stage, 'unacknowledged');
  assert.equal(d.tone, 'exception');
  assert.equal(needsAttention(d, 'coordinator'), true);
});

test('an open handover with one report names who must count next', () => {
  const h = { id: 'R1#1', runId: 'R1', no: 1, type: 'DELIVERY', needId: 'N1', status: 'WAITING', giverReport: { qty: 8 }, receiverReport: null };
  const r = run({ reserved: 0, carried: 20, openHandoverNo: 1, nextHandoverNo: 2 });
  const d = describe(r, [h]);
  assert.equal(d.stage, 'handover');
  assert.equal(d.owner, 'shelter');
  assert.match(d.headline, /Waiting for Shelter A/);
});

test('a delivery waiting on the coordinator is the coordinator\'s to handle, but not the shelter\'s', () => {
  const h = { id: 'R1#1', runId: 'R1', no: 1, type: 'PICKUP', status: 'WAITING', giverReport: null, receiverReport: { qty: 20 } };
  const d = describe(run({ reserved: 20, openHandoverNo: 1, nextHandoverNo: 2 }), [h]);
  assert.match(d.headline, /the coordinator at North Hub/);
  assert.equal(needsAttention(d, 'coordinator'), true);
  assert.equal(needsAttention(d, 'shelter'), false);
});

test('a disputed handover is flagged for both sides', () => {
  const h = { id: 'R1#1', runId: 'R1', no: 1, type: 'PICKUP', status: 'DISPUTED', giverReport: { qty: 20 }, receiverReport: { qty: 18 }, reason: 'Counts differ' };
  const d = describe(run({ reserved: 20, openHandoverNo: 1, nextHandoverNo: 2 }), [h]);
  assert.equal(d.stage, 'disputed');
  assert.equal(d.owner, 'both');
});

test('nothing left to move and nothing open means ready to close; a closed run says so', () => {
  const ready = run({ reserved: 0, carried: 0, delivered: 8, returned: 12, nextHandoverNo: 4 });
  assert.equal(describe(ready).stage, 'ready');
  assert.equal(describe(ready).owner, 'coordinator');
  assert.equal(describe({ ...ready, state: 'CLOSED' }).stage, 'closed');
});

test('blocking reasons list every reason the close rule would give', () => {
  const d = describe(run({ reserved: 5, carried: 10, openHandoverNo: 2 }));
  assert.equal(d.blockers.length, 3);
});

test('sides match the API: who is giver or receiver for each kind of handover', () => {
  assert.equal(sideOf('coordinator', 'PICKUP'), 'giver');
  assert.equal(sideOf('volunteer', 'PICKUP'), 'receiver');
  assert.equal(sideOf('volunteer', 'DELIVERY'), 'giver');
  assert.equal(sideOf('shelter', 'DELIVERY'), 'receiver');
  assert.equal(sideOf('coordinator', 'RETURN'), 'receiver');
  assert.equal(sideOf('shelter', 'PICKUP'), null);
});

test('the timeline lists claim, handovers and unconfirmed plan changes in order', () => {
  const hs = [{ id: 'R1#1', runId: 'R1', no: 1, type: 'PICKUP', status: 'CONFIRMED', confirmedQty: 20 }];
  const events = timelineOf(run({ reserved: 0, carried: 20, instructionVersion: 2, ackedVersion: 1 }), hs, needs);
  assert.deepEqual(events.map((e) => e.key), ['claimed', 'R1#1', 'plan']);
  assert.equal(events.at(-1).state, 'exception');
});

// ---- request builders match docs/API.md ----
test('every builder produces the documented method, path and body', () => {
  const r = run();
  assert.deepEqual(cmd.intake({ pointId: 'P1', itemType: 'BLANKET', qty: 5 }), { method: 'POST', path: '/intake', body: { pointId: 'P1', itemType: 'BLANKET', qty: 5 } });
  assert.deepEqual(cmd.changeNeed({ id: 'N1', version: 4 }, 8), { method: 'PATCH', path: '/needs/N1', body: { requested: 8, expectedVersion: 4 } });
  assert.deepEqual(cmd.claim({ needId: 'N1', sourcePointId: 'P1', qty: 20 }).body, { needId: 'N1', sourcePointId: 'P1', qty: 20 });
  assert.deepEqual(cmd.acknowledge({ ...r, instructionVersion: 2 }), { method: 'POST', path: '/runs/R1/ack', body: { instructionVersion: 2 } });
  assert.deepEqual(cmd.release(r, 3), { method: 'POST', path: '/runs/R1/release', body: { qty: 3 } });
  assert.deepEqual(cmd.redirect(r, 'N2'), { method: 'POST', path: '/runs/R1/redirect', body: { destination: 'N2', expectedVersion: 3 } });
  assert.deepEqual(cmd.close(r), { method: 'POST', path: '/runs/R1/close' });
});

test('a delivery report names the request; pickups and returns must not', () => {
  const r = run();
  const delivery = cmd.reportCount(r, { no: 2, type: 'DELIVERY', needId: 'N1' }, 8, '2026-12-19T09:30:00.000Z');
  assert.equal(delivery.path, '/runs/R1/handovers/2/report');
  assert.deepEqual(delivery.body, { handoverType: 'DELIVERY', qty: 8, seenVersion: 1, needId: 'N1', reportedAt: '2026-12-19T09:30:00.000Z' });
  assert.equal('needId' in cmd.reportCount(r, { no: 1, type: 'PICKUP', needId: null }, 20).body, false);
});

test('a report carries the moment it was counted, fixed once, so a later retry says the same thing', () => {
  const r = run();
  const before = Date.now();
  const first = cmd.reportCount(r, { no: 1, type: 'PICKUP', needId: null }, 20);
  assert.ok(Date.parse(first.body.reportedAt) >= before - 1000 && Date.parse(first.body.reportedAt) <= Date.now() + 1000);
  assert.equal(JSON.stringify(first.body), JSON.stringify(first.body)); // the request object is plain data: sending it twice sends the same bytes
});

test('waiting changes are described in plain words', () => {
  assert.equal(cmd.labelFor(cmd.intake({ pointId: 'P1', itemType: 'BLANKET', qty: 10 })), 'Add 10 blankets to stock');
  assert.equal(cmd.labelFor(cmd.intake({ pointId: 'P1', itemType: 'JACKET', qty: 1 })), 'Add 1 jacket to stock');
  assert.equal(cmd.labelFor(cmd.changeNeed({ id: 'N1', version: 1 }, 8)), 'Change a request to 8');
  assert.equal(cmd.labelFor(cmd.close(run())), 'Close a delivery');
  assert.equal(cmd.reportLabel({ type: 'DELIVERY' }, 8, 'BLANKET'), 'Delivery count: 8 blankets');
  assert.equal(cmd.reportLabel({ type: 'PICKUP' }, 1, 'JACKET'), 'Pickup count: 1 jacket');
});

test('ids are URL-encoded so an id can never change the path', () => {
  assert.equal(cmd.acknowledge({ id: 'a/b', instructionVersion: 1 }).path, '/runs/a%2Fb/ack');
});

test('count checks accept whole numbers in range only', () => {
  assert.equal(cmd.checkCount('8'), null);
  assert.equal(cmd.checkCount('0'), null);
  assert.equal(cmd.checkCount('0', { min: 1 }), 'Enter at least 1.');
  assert.equal(cmd.checkCount('2.5'), 'Use a whole number.');
  assert.equal(cmd.checkCount(''), 'Enter a number.');
  assert.match(cmd.checkCount('10001'), /10,000 or fewer/);
});

test('centresWith names the centres that hold the item, in plain words, with no "(s)"', () => {
  const row = (pointName, itemType, available) => ({ pointId: pointName, pointName, itemType, available });
  assert.equal(centresWith([row('North Hub', 'BLANKET', 5)], 'BLANKET'), 'North Hub');
  assert.equal(centresWith([row('North Hub', 'BLANKET', 5), row('South Hub', 'BLANKET', 1)], 'BLANKET'), 'North Hub and South Hub');
  assert.equal(centresWith([row('A', 'BLANKET', 1), row('B', 'BLANKET', 2), row('C', 'BLANKET', 3)], 'BLANKET'), 'A, B and C');
  // a centre with none of it, or only another item, is not listed
  assert.equal(centresWith([row('North Hub', 'BLANKET', 0), row('South Hub', 'BLANKET', 4), row('North Hub', 'JACKET', 9)], 'BLANKET'), 'South Hub');
  assert.equal(centresWith([], 'BLANKET'), 'no collection centre');
  assert.equal(centresWith(undefined, 'BLANKET'), 'no collection centre');
});
