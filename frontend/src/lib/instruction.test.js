import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describeRun, explainClaimRefusal, volunteerWords } from './runs.js';

const shelterA = (over = {}) => ({ id: 'N1', shelterName: 'Shelter A', itemType: 'BLANKET', requested: 8, delivered: 0, incoming: 20, openNeed: -12, ...over });
const run = (over = {}) => ({
  id: 'R1', state: 'CARRYING', itemType: 'BLANKET', volunteerName: 'Asha', sourcePointName: 'North Hub', destination: 'N1', version: 5,
  claimed: 20, reserved: 0, carried: 20, delivered: 0, returned: 0, released: 0,
  instructionVersion: 2, ackedVersion: 2, openHandoverNo: null, nextHandoverNo: 2, ...over,
});
const words = (r, needs) => volunteerWords(describeRun(r, { needs, handovers: [] }), r);

// ---- surplus instructions ----
test('carrying 20 when the shelter now wants 8: deliver 8, keep the other 12 until the coordinator decides', () => {
  const w = words(run(), [shelterA()]);
  assert.equal(w.headline, 'Deliver 8 blankets to Shelter A');
  assert.equal(w.detail, 'Keep the remaining 12 blankets with you until the coordinator issues a redirect or return instruction.');
});

test('the numbers are calculated from the live state, not hard-coded', () => {
  const w = words(run({ carried: 30 }), [shelterA({ requested: 11, incoming: 30 })]);
  assert.equal(w.headline, 'Deliver 11 blankets to Shelter A');
  assert.match(w.detail, /remaining 19 blankets/);
});

test('after a partial delivery the instruction is recalculated: nothing more to deliver, keep what is left', () => {
  // 8 delivered; the shelter's request (8) is met, 12 are still carried.
  const w = words(run({ carried: 12, delivered: 8 }), [shelterA({ delivered: 8, incoming: 12 })]);
  assert.equal(w.headline, 'Keep 12 blankets with you');
  assert.match(w.detail, /Shelter A no longer needs them\. Keep them with you until the coordinator issues a redirect or return instruction\./);
});

test('a smaller surplus after a smaller change, and singular wording for one item', () => {
  const a = words(run(), [shelterA({ requested: 15, incoming: 20 })]);
  assert.equal(a.headline, 'Deliver 15 blankets to Shelter A');
  assert.match(a.detail, /remaining 5 blankets/);
  const b = words(run({ carried: 9 }), [shelterA({ requested: 8, incoming: 9 })]);
  assert.match(b.detail, /remaining 1 blanket with you/);
});

test('other volunteers heading to the same shelter are taken into account', () => {
  // The shelter wants 8 in total and another run already holds 5 of it, so Asha is only needed for 3.
  const w = words(run(), [shelterA({ requested: 8, incoming: 25 })]);
  assert.equal(w.headline, 'Deliver 3 blankets to Shelter A');
  assert.match(w.detail, /remaining 17 blankets/);
});

test('no surplus, no extra words: a normal delivery, a return order and a plan that matches', () => {
  assert.equal(words(run(), [shelterA({ requested: 20, incoming: 20 })]), null);
  assert.equal(words(run({ destination: 'COLLECTION', carried: 12 }), [shelterA()]), null);
  assert.equal(words(run({ carried: 0, reserved: 0, delivered: 20 }), [shelterA({ delivered: 20, incoming: 0, requested: 20 })]), null);
});

// ---- why a claim was refused ----
const seen = { id: 'N1', shelterName: 'Shelter A', itemType: 'BLANKET', requested: 20, delivered: 0, incoming: 0, openNeed: 20 };
const tooLow = { status: 409, code: 'NEED_TOO_LOW', message: 'Shelter A still needs only 0 blankets; you asked for 20.' };

test('someone else took all of it: say so, say nothing was reserved, say there is nothing left', () => {
  const e = explainClaimRefusal(tooLow, seen, { ...seen, incoming: 20, openNeed: 0 });
  assert.equal(e.title, 'Someone else got there first.');
  assert.match(e.body, /Another volunteer has already claimed all of the blankets Shelter A needed\./);
  assert.match(e.body, /Nothing was reserved for you\./);
  assert.match(e.body, /Shelter A needs no more blankets right now\./);
});

test('someone else took part of it: say how much is still open', () => {
  const e = explainClaimRefusal(tooLow, seen, { ...seen, incoming: 12, openNeed: 8 });
  assert.match(e.body, /already claimed part of the blankets/);
  assert.match(e.body, /still needs 8, so you can claim up to 8/);
});

test('the shelter lowered its request: say that instead, with the new number', () => {
  const e = explainClaimRefusal(tooLow, seen, { ...seen, requested: 5, openNeed: 5 });
  assert.equal(e.title, 'The request changed.');
  assert.match(e.body, /Shelter A lowered its request to 5 blankets while you were claiming/);
  assert.doesNotMatch(e.body, /another volunteer/i);
  assert.match(e.body, /up to 5/);
});

test('when the request cannot be found any more it is still explained, not blamed on the shelter', () => {
  const e = explainClaimRefusal(tooLow, seen, null);
  assert.match(e.body, /Another volunteer has already claimed all of/);
});

test('any other refusal keeps the server\'s own words and still says nothing was reserved', () => {
  const e = explainClaimRefusal({ status: 409, code: 'INSUFFICIENT_STOCK', message: 'Only 3 blankets available at North Hub; you asked for 10.' }, seen, seen);
  assert.equal(e.title, 'Your claim was not made.');
  assert.match(e.body, /^Only 3 blankets available at North Hub; you asked for 10\. Nothing was reserved for you\.$/);
});

// ---- regression: the van icon path was invalid ("M" written twice) ----
test('the icon file never writes an extra "M" in front of circle(), which already starts with one', () => {
  const source = readFileSync(new URL('../components/Icon.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /M\$\{circle\(/);
});
