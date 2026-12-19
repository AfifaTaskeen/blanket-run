import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lastConfirmedLocation, placementFor, recommend, suggestionLine, RANKING, URGENCY_NOTE } from './redistribute.js';
import { DEMO_LAYOUT, positionOf, straightLineKm } from './layout.js';
import { describeRun } from './runs.js';

// A frozen copy of the data shape GET /state returns. Freezing proves the engine never changes what it is given.
const freeze = (x) => structuredClone(x);
const deepFreeze = (o) => { Object.values(o).forEach((v) => v && typeof v === 'object' && deepFreeze(v)); return Object.freeze(o); };

const need = (id, shelterId, shelterName, itemType, requested, { delivered = 0, incoming = 0 } = {}) =>
  ({ id, shelterId, shelterName, itemType, requested, delivered, incoming, openNeed: requested - delivered - incoming });

// The recovery story after Shelter A took 8 of Asha's 20: she still carries 12, heading to a request that now wants none.
function recoveryWorld(overrides = {}) {
  const needs = [
    need('N1', 'S1', 'Shelter A', 'BLANKET', 8, { delivered: 8, incoming: 12 }), // openNeed -12
    need('N2', 'S2', 'Shelter B', 'BLANKET', 15),
    need('N3', 'S1', 'Shelter A', 'JACKET', 10),
    need('N4', 'S2', 'Shelter B', 'JACKET', 10),
  ];
  const run = { id: 'R1', itemType: 'BLANKET', destination: 'N1', carried: 12, reserved: 0, openHandoverNo: null, state: 'CARRYING', volunteerName: 'Asha', sourcePointId: 'P1', sourcePointName: 'North Hub', ackedVersion: 2, instructionVersion: 2, nextHandoverNo: 3 };
  const handovers = [
    { id: 'R1#1', runId: 'R1', no: 1, type: 'PICKUP', status: 'CONFIRMED', needId: null },
    { id: 'R1#2', runId: 'R1', no: 2, type: 'DELIVERY', status: 'CONFIRMED', needId: 'N1' },
  ];
  return { run, needs, handovers, ...overrides };
}
const rec = (w, qty = w.run.carried, layout) => recommend({ run: w.run, qty, needs: w.needs, handovers: w.handovers, layout });

// ---- layout ----
test('distance is a straight line in km rounded to 0.1, and a missing position gives no distance', () => {
  assert.equal(straightLineKm({ x: 0, y: 0 }, { x: 3, y: 4 }), 5);
  assert.equal(straightLineKm({ x: 7, y: 8 }, { x: 9, y: 3 }), 5.4); // sqrt(29) = 5.385…
  assert.equal(straightLineKm(null, { x: 1, y: 1 }), null);
  assert.equal(positionOf('shelter', 'S99'), null);
  assert.deepEqual(positionOf('point', 'P1'), DEMO_LAYOUT.points.P1);
});

// ---- the headline scenario ----
test('Shelter A took 8 of 20: the 12 left are recommended to Shelter B, which can take all of them', () => {
  const r = rec(recoveryWorld());
  assert.equal(r.qty, 12);
  assert.equal(r.candidates.length, 1);
  const [b] = r.candidates;
  assert.equal(b.needId, 'N2');
  assert.equal(b.openNeed, 15);
  assert.equal(b.leftover, 3);
  assert.equal(b.distanceKm, 5.4);
  assert.equal(r.origin.name, 'Shelter A'); // the last CONFIRMED handover was the delivery at Shelter A
  assert.match(b.reasons[0], /Needs 15 blankets, so all 12 fit\. It would still need 3/);
  assert.match(b.reasons[1], /5\.4 km in a straight line from Shelter A/);
  assert.match(b.reasons[2], /only request that can take all 12/);
});

test('eligibility mirrors the server: same item, a different request, and room for the WHOLE load', () => {
  const r = rec(recoveryWorld());
  const why = Object.fromEntries(r.excluded.map((e) => [e.needId, e.reason]));
  assert.match(why.N1, /heading now/);
  assert.match(why.N3, /jackets, not blankets/);
  assert.match(why.N4, /jackets, not blankets/);
});

test('a request with too little room is not eligible, even if it needs some', () => {
  const w = recoveryWorld();
  w.needs[1] = need('N2', 'S2', 'Shelter B', 'BLANKET', 5); // wants 5, load is 12
  const r = rec(w);
  assert.equal(r.candidates.length, 0);
  assert.match(r.excluded.find((e) => e.needId === 'N2').reason, /Needs only 5, and 12 must go together/);
});

test('a request that needs nothing more says so', () => {
  const w = recoveryWorld();
  w.needs[1] = need('N2', 'S2', 'Shelter B', 'BLANKET', 15, { delivered: 15 });
  assert.match(rec(w).excluded.find((e) => e.needId === 'N2').reason, /Needs no more blankets/);
});

test('the wrong item type is never recommended, however big the need', () => {
  const w = recoveryWorld();
  w.needs[1] = need('N2', 'S2', 'Shelter B', 'JACKET', 500);
  assert.equal(rec(w).candidates.length, 0);
});

test('with no eligible shelter the answer is the existing return workflow', () => {
  const w = recoveryWorld();
  w.needs = w.needs.filter((n) => n.id !== 'N2');
  const r = rec(w);
  assert.equal(r.candidates.length, 0);
  assert.deepEqual(r.fallback, { destination: 'COLLECTION', pointName: 'North Hub' });
});

// ---- ranking ----
function threeShelters() {
  const w = recoveryWorld();
  w.needs.push(need('N5', 'S3', 'Shelter C', 'BLANKET', 20), need('N6', 'S4', 'Shelter D', 'BLANKET', 13));
  const layout = { points: DEMO_LAYOUT.points, shelters: { ...DEMO_LAYOUT.shelters, S3: { x: 7, y: 7 }, S4: { x: 7, y: 6 } } };
  return { w, layout };
}

test('the NEAREST eligible request ranks first, from where the last handover was confirmed', () => {
  const { w, layout } = threeShelters(); // from Shelter A (7,8): C is 1.0 km, D is 2.0 km, B is 5.4 km
  const r = rec(w, 12, layout);
  assert.deepEqual(r.candidates.map((c) => [c.needId, c.distanceKm]), [['N5', 1], ['N6', 2], ['N2', 5.4]]);
  assert.match(r.candidates[0].reasons[2], /Ranked first\. Shelter C is 1\.0 km nearer than Shelter D\./);
  assert.match(r.candidates[1].reasons[2], /Ranked 2\. Shelter C is 1\.0 km nearer than Shelter D\./);
  assert.match(r.candidates[2].reasons[2], /Ranked 3\. Shelter D is 3\.4 km nearer than Shelter B\./);
});

test('equal distance falls back to the closest fit', () => {
  const { w, layout } = threeShelters();
  layout.shelters.S3 = { x: 7, y: 6 }; // C and D now equally far (2.0 km)
  const r = rec(w, 12, layout);
  assert.deepEqual(r.candidates.slice(0, 2).map((c) => [c.needId, c.leftover]), [['N6', 1], ['N5', 8]]); // D needs 13: leaves 1
  assert.match(r.candidates[0].reasons[2], /left needing 1; Shelter C would be left needing 8/);
});

test('equal distance and equal fit falls back to the request id, so the order never wobbles', () => {
  const w = recoveryWorld();
  w.needs.unshift(need('N9', 'S2', 'Shelter B', 'BLANKET', 15)); // a second identical request, listed FIRST on purpose:
  // sorting is stable, so without the id rule the later-listed N2 could not beat it
  const r = rec(w);
  assert.deepEqual(r.candidates.map((c) => c.needId), ['N2', 'N9']);
  assert.match(r.candidates[0].reasons[2], /request id breaks the tie/);
});

test('input order does not change the result', () => {
  const { w, layout } = threeShelters();
  const forwards = rec(w, 12, layout);
  const backwards = rec({ ...w, needs: [...w.needs].reverse() }, 12, layout);
  assert.deepEqual(backwards.candidates, forwards.candidates);
  assert.deepEqual(rec(w, 12, layout), forwards); // and asking twice gives the same answer
});

test('a request with no position ranks below ones with a distance, and says why', () => {
  const { w, layout } = threeShelters();
  delete layout.shelters.S3; // Shelter C has no known position
  const r = rec(w, 12, layout);
  assert.deepEqual(r.candidates.map((c) => c.needId), ['N6', 'N2', 'N5']);
  const c = r.candidates.at(-1);
  assert.equal(c.distanceKm, null);
  assert.match(c.reasons[1], /no position on the demo layout/);
  assert.match(c.reasons[2], /has a known distance; Shelter C has none/);
});

test('with no confirmed handover there is no distance, and the fit decides', () => {
  const w = recoveryWorld();
  w.handovers = [];
  w.needs.push(need('N7', 'S3', 'Shelter C', 'BLANKET', 12)); // exact fit
  const r = rec(w);
  assert.equal(r.origin, null);
  assert.deepEqual(r.candidates.map((c) => c.needId), ['N7', 'N2']);
  assert.equal(r.candidates[0].distanceKm, null);
  assert.match(r.candidates[0].reasons[0], /complete the request/);
  assert.match(r.candidates[0].reasons[1], /no handover has been confirmed yet/);
});

test('the ranking policy is a plain list, and urgency is stated as unused', () => {
  assert.deepEqual(RANKING.map((c) => c.key), ['distance', 'fit', 'id']);
  assert.match(URGENCY_NOTE, /not used/);
  assert.equal(rec(recoveryWorld()).urgencyNote, URGENCY_NOTE);
});

// ---- demand changes before approval ----
test('if the shelter lowers its request before approval, the next calculation drops it', () => {
  const w = recoveryWorld();
  assert.equal(rec(w).candidates.length, 1);
  w.needs[1] = need('N2', 'S2', 'Shelter B', 'BLANKET', 15, { delivered: 4 }); // 11 open, load is 12: no longer fits
  const after = rec(w);
  assert.equal(after.candidates.length, 0);
  assert.match(after.excluded.find((e) => e.needId === 'N2').reason, /Needs only 11/);
});

test('if another run is sent to the same request first, its room shrinks and the recommendation moves on', () => {
  const w = recoveryWorld();
  w.needs[1] = need('N2', 'S2', 'Shelter B', 'BLANKET', 15, { incoming: 5 }); // someone else took 5
  assert.equal(rec(w).candidates.length, 0);
});

// ---- never mutates ----
test('the engine never changes what it is given', () => {
  const w = deepFreeze(freeze(recoveryWorld()));
  assert.doesNotThrow(() => recommend({ run: w.run, qty: 12, needs: w.needs, handovers: w.handovers }));
});

// ---- where the run last was ----
test('the last location is the last CONFIRMED handover: a delivery names the shelter, a pickup the centre', () => {
  const w = recoveryWorld();
  assert.deepEqual(lastConfirmedLocation(w.run, w.handovers, w.needs), { kind: 'shelter', id: 'S1', name: 'Shelter A' });
  assert.deepEqual(lastConfirmedLocation(w.run, w.handovers.slice(0, 1), w.needs), { kind: 'point', id: 'P1', name: 'North Hub' });
  assert.equal(lastConfirmedLocation(w.run, [], w.needs), null);
});

test('an unconfirmed or disputed handover is not a location', () => {
  const w = recoveryWorld();
  const handovers = [w.handovers[0], { ...w.handovers[1], status: 'DISPUTED' }];
  assert.deepEqual(lastConfirmedLocation(w.run, handovers, w.needs), { kind: 'point', id: 'P1', name: 'North Hub' });
});

test('another run\'s handovers are ignored', () => {
  const w = recoveryWorld();
  const handovers = [...w.handovers, { id: 'R2#3', runId: 'R2', no: 3, type: 'DELIVERY', status: 'CONFIRMED', needId: 'N2' }];
  assert.equal(lastConfirmedLocation(w.run, handovers, w.needs).id, 'S1');
});

// ---- when does the coordinator get a recommendation? ----
test('placement: surplus with nothing in the way can be placed now; a pending delivery gives a preview of the rest', () => {
  const w = recoveryWorld();
  const now = describeRun(w.run, { needs: w.needs, handovers: w.handovers });
  assert.equal(now.stage, 'surplus');
  assert.deepEqual(placementFor(w.run, now), { mode: 'now', qty: 12 });

  // Before the delivery of 8 is confirmed: carries 20, Shelter A wants 8 of them.
  const early = { ...w.run, carried: 20, instructionVersion: 2, ackedVersion: 2 };
  const earlyNeeds = [need('N1', 'S1', 'Shelter A', 'BLANKET', 8, { incoming: 20 }), ...w.needs.slice(1)];
  const desc = describeRun(early, { needs: earlyNeeds, handovers: [w.handovers[0]] });
  assert.equal(desc.stage, 'delivery');
  assert.deepEqual(placementFor(early, desc), { mode: 'preview', qty: 12 });
});

test('placement: an ordinary on-time delivery, a return, a dispute or a closed run needs no recommendation', () => {
  const w = recoveryWorld();
  const ordinary = { ...w.run, carried: 8 };
  const ordNeeds = [need('N1', 'S1', 'Shelter A', 'BLANKET', 20, { incoming: 8 }), ...w.needs.slice(1)];
  assert.equal(placementFor(ordinary, describeRun(ordinary, { needs: ordNeeds, handovers: [w.handovers[0]] })), null);
  const returning = { ...w.run, destination: 'COLLECTION' };
  assert.equal(placementFor(returning, describeRun(returning, { needs: w.needs, handovers: w.handovers })), null);
  const closed = { ...w.run, state: 'CLOSED', carried: 0 };
  assert.equal(placementFor(closed, describeRun(closed, { needs: w.needs, handovers: w.handovers })), null);
});

test('inventory is conserved by the advice: the quantity placed is exactly what the run carries, never split', () => {
  const w = recoveryWorld();
  const placement = placementFor(w.run, describeRun(w.run, { needs: w.needs, handovers: w.handovers }));
  const r = rec(w, placement.qty);
  for (const c of r.candidates) assert.ok(c.openNeed >= w.run.carried, 'every candidate takes the whole load');
  assert.equal(r.qty, w.run.carried);
});

test('the list-row sentence names the top suggestion, or the return when nothing fits', () => {
  assert.equal(suggestionLine(rec(recoveryWorld())), 'Shelter B can take all 12, about 5.4 km away.');
  const w = recoveryWorld();
  w.needs = w.needs.filter((n) => n.id !== 'N2');
  assert.equal(suggestionLine(rec(w)), 'No shelter can take all 12. A return to North Hub is the option.');
  w.handovers = [];
  w.needs.push(need('N2', 'S2', 'Shelter B', 'BLANKET', 15));
  assert.equal(suggestionLine(rec(w)), 'Shelter B can take all 12.');
});
