import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { isDeepStrictEqual } from 'node:util';
import { apply } from '../src/rules/apply.js';
import { checkInvariants } from '../src/rules/invariants.js';
import { sortKey } from '../src/rules/model.js';
import {
  makeState,
  deepFreeze,
  applyAll,
  intake,
  claimCmd,
  releaseCmd,
  reportCmd,
  bothReport,
  changeNeedCmd,
  ackCmd,
  redirectCmd,
  closeCmd,
} from './fixtures.js';

// Property-based tests (fast-check). Instead of hand-picked examples, fast-check generates many random
// command sequences and checks properties that must ALWAYS hold. If one fails it shrinks the input to a
// small counterexample. A fixed seed keeps runs repeatable; set FC_SEED=<number> to try other random runs.
// These run on the pure rules, so they do NOT prove anything about DynamoDB or AWS behaviour.
const SEED = process.env.FC_SEED ? Number(process.env.FC_SEED) : 20261217;
const NUM_RUNS = process.env.FC_RUNS ? Number(process.env.FC_RUNS) : 400;

const must = (condition, message) => {
  if (!condition) throw new Error(message);
};
const isActive = (run) => run.state === 'CLAIMED' || run.state === 'CARRYING';
const COLLECTIONS = [
  ['stock', sortKey.stock],
  ['needs', sortKey.needs],
  ['runs', sortKey.runs],
  ['handovers', sortKey.handovers],
];

// ---- turning a list of random integers into plausible commands against the CURRENT state ----
function makeStream(ints) {
  let i = 0;
  return () => ints[i++ % ints.length] / 2 ** 31;
}

function nextCommand(state, rand, step, newRunId) {
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const runIds = Object.keys(state.runs);
  const roll = rand();

  if (step < 3 || roll < 0.08) return intake(pick(['P1', 'P2']), pick(['BLANKET', 'JACKET']), between(5, 30));
  if (runIds.length === 0 || roll < 0.2) {
    return claimCmd(newRunId(), pick(['V1', 'V2']), pick(['N1', 'N2', 'N3', 'N4']), pick(['P1', 'P2']), between(1, 12));
  }
  if (roll < 0.23) return releaseCmd(pick(runIds), between(1, 8));

  if (roll < 0.31) {
    const need = state.needs[pick(['N1', 'N2', 'N3', 'N4'])];
    const expected = rand() < 0.9 ? need.version : Math.max(1, need.version - 1); // sometimes an out-of-date view
    return changeNeedCmd(need.id, between(0, 25), expected);
  }
  if (roll < 0.37) {
    const run = state.runs[pick(runIds)];
    return ackCmd(run.id, rand() < 0.85 ? run.instructionVersion : between(1, run.instructionVersion + 1));
  }
  if (roll < 0.45) {
    // Mostly aim at a run that can really be redirected, and at a request that can really take it.
    const movable = Object.values(state.runs).filter((r) => isActive(r) && r.reserved === 0 && r.carried > 0 && r.openHandoverNo === null);
    const run = movable.length && rand() < 0.85 ? pick(movable) : state.runs[pick(runIds)];
    const roomy = Object.values(state.needs).filter((n) => n.itemType === run.itemType && n.openNeed >= run.carried && n.id !== run.destination);
    let destination;
    if (rand() < 0.25) destination = 'COLLECTION';
    else destination = roomy.length && rand() < 0.8 ? pick(roomy).id : pick(['N1', 'N2', 'N3', 'N4']);
    const expected = rand() < 0.9 ? run.version : Math.max(1, run.version - 1);
    return redirectCmd(run.id, destination, expected);
  }
  if (roll < 0.51) {
    const closable = Object.values(state.runs).filter((r) => isActive(r) && r.reserved === 0 && r.carried === 0);
    return closeCmd(closable.length && rand() < 0.5 ? pick(closable).id : pick(runIds));
  }

  // A handover report (the most common command).
  const run = state.runs[pick(runIds)];
  let type;
  if (rand() < 0.08) type = pick(['PICKUP', 'DELIVERY', 'RETURN']);
  else if (run.reserved > 0 && rand() < 0.6) type = 'PICKUP';
  else type = pick(['DELIVERY', 'DELIVERY', 'RETURN']);

  const goodNo = run.openHandoverNo ?? run.nextHandoverNo;
  const no = rand() < 0.92 ? goodNo : Math.max(1, goodNo + pick([-1, 1, 2]));
  const open = run.openHandoverNo !== null ? state.handovers[`${run.id}#${run.openHandoverNo}`] : null;
  if (open && rand() < 0.92) type = open.type;

  let needId;
  if (type === 'DELIVERY') {
    if (open && open.type === 'DELIVERY' && rand() < 0.9) needId = open.needId;
    else {
      const sameItem = Object.values(state.needs).filter((n) => n.itemType === run.itemType).map((n) => n.id);
      needId = rand() < 0.92 ? pick(sameItem) : pick(['N1', 'N2', 'N3', 'N4']);
    }
  }

  const side = pick(['giver', 'receiver']);
  const bucket = type === 'PICKUP' ? run.reserved : run.carried;
  const otherReport = open ? (side === 'giver' ? open.receiverReport : open.giverReport) : null;
  // Often a PARTIAL count, so runs end up with some items carried and some still reserved.
  const qty = otherReport && rand() < 0.7 ? otherReport.qty : pick([bucket, between(0, bucket), between(1, Math.max(1, Math.ceil(bucket / 2))), between(0, bucket + 5), 0]);
  const seenVersion = rand() < 0.7 ? run.instructionVersion : between(1, run.instructionVersion);
  return reportCmd(run.id, no, type, side, qty, { ...(needId ? { needId } : {}), seenVersion, at: 'T' });
}

// ---- properties checked after every single command ----

// Every item a command says it touched went up by exactly one version; every other item is unchanged.
function checkTouchedIsHonest(prev, next, touched) {
  const claimed = new Set();
  for (const [collection, toSortKey] of COLLECTIONS) {
    for (const id of Object.keys(prev[collection])) must(id in next[collection], `${collection} ${id} disappeared`);
    for (const [id, item] of Object.entries(next[collection])) {
      const key = toSortKey(id);
      const old = prev[collection][id];
      if (key in touched) {
        claimed.add(key);
        const expectedVersion = old ? old.version + 1 : 1;
        must(item.version === expectedVersion && touched[key] === expectedVersion, `${key}: version ${item.version}/${touched[key]}, expected ${expectedVersion}`);
      } else {
        must(old && isDeepStrictEqual(old, item), `${key} changed but was not reported as touched`);
      }
    }
  }
  for (const key of Object.keys(touched)) must(claimed.has(key), `${key} reported as touched but not found`);
}

function checkPrinciples(prev, next, command, result) {
  // Stock only moves through intake, claim, release or a confirmed (non-zero) handover.
  const moved = !isDeepStrictEqual(prev.stock, next.stock);
  if (moved) {
    const confirmed = command.type === 'REPORT' && result.response?.status === 'CONFIRMED' && result.response.confirmedQty > 0;
    must(['INTAKE', 'CLAIM', 'RELEASE'].includes(command.type) || confirmed, `stock changed by ${command.type} without a confirmed handover`);
  }
  // Changing a request, acknowledging, redirecting and closing never touch stock at all.
  if (['CHANGE_NEED', 'ACK', 'REDIRECT', 'CLOSE'].includes(command.type)) {
    must(isDeepStrictEqual(prev.stock, next.stock), `${command.type} changed stock`);
  }
  for (const [id, run] of Object.entries(next.runs)) {
    const old = prev.runs[id];
    if (!old) continue;
    must(run.claimed === old.claimed, `run ${id}: claimed changed`);
    must(run.instructionVersion >= old.instructionVersion, `run ${id}: instructionVersion went down`);
    must(run.ackedVersion >= old.ackedVersion, `run ${id}: ackedVersion went down`);
    must(run.version >= old.version, `run ${id}: version went down`);
    if (!isActive(old)) must(isDeepStrictEqual(old, run), `finished run ${id} changed`); // CLOSED / CANCELLED stay as they are
    if (command.type === 'REDIRECT' && command.runId === id && result.ok) {
      must(run.carried === old.carried && run.delivered === old.delivered && run.returned === old.returned, `REDIRECT moved items of run ${id}`);
    }
  }
  for (const [id, need] of Object.entries(next.needs)) {
    if (command.type !== 'CHANGE_NEED') must(need.requested === prev.needs[id].requested, `need ${id}: requested changed by ${command.type}`);
  }
  for (const [id, line] of Object.entries(next.stock)) {
    const old = prev.stock[id];
    if (command.type !== 'INTAKE' && old) must(line.received === old.received, `stock ${id}: received changed by ${command.type}`);
  }
  // A CONFIRMED handover never changes again.
  for (const [id, h] of Object.entries(prev.handovers)) {
    if (h.status === 'CONFIRMED') must(isDeepStrictEqual(h, next.handovers[id]), `confirmed handover ${id} changed`);
  }
}

// THE SIGNATURE RULE as a property: for every run in every reachable state, CLOSE is accepted exactly when
// nothing is reserved, nothing is carried, no handover is open and the run is still active.
function checkClosingRule(state) {
  for (const run of Object.values(state.runs)) {
    const shouldClose = isActive(run) && run.reserved === 0 && run.carried === 0 && run.openHandoverNo === null;
    const result = apply(state, closeCmd(run.id));
    must(result.ok === shouldClose, `CLOSE on ${run.id} (reserved ${run.reserved}, carried ${run.carried}, open ${run.openHandoverNo}, ${run.state}) gave ok=${result.ok}`);
    if (result.ok) must(result.state.runs[run.id].state === 'CLOSED', 'accepted CLOSE did not close the run');
  }
}

// The redirect rule as a property: for every run and every possible destination (using the run's CURRENT
// version, so staleness is not the reason), REDIRECT is accepted exactly when the rules say it may be:
// the run is active, nothing is reserved, something is carried, no handover is open, the destination is
// different, and a shelter destination wants the same item type and still needs at least what is carried.
function checkRedirectRule(state) {
  for (const run of Object.values(state.runs)) {
    for (const destination of ['N1', 'N2', 'N3', 'N4', 'COLLECTION']) {
      const need = state.needs[destination];
      const targetOk = destination === 'COLLECTION' || (need.itemType === run.itemType && need.openNeed >= run.carried);
      const shouldAccept =
        isActive(run) && run.reserved === 0 && run.carried > 0 && run.openHandoverNo === null && destination !== run.destination && targetOk;
      const result = apply(state, redirectCmd(run.id, destination, run.version));
      must(
        result.ok === shouldAccept,
        `REDIRECT ${run.id} -> ${destination} (reserved ${run.reserved}, carried ${run.carried}, open ${run.openHandoverNo}, from ${run.destination}, ${run.state}) gave ok=${result.ok}, expected ${shouldAccept}`
      );
    }
  }
}

function newCoverage() {
  return {
    commands: 0, accepted: 0, refused: 0, noops: 0,
    claims: 0, releases: 0, needChanges: 0, surplusCreated: 0, acks: 0, redirects: 0, returnOrders: 0,
    closesAccepted: 0, closesRefusedNotAccounted: 0, closesRefusedHandoverOpen: 0,
    confirmedPickups: 0, confirmedDeliveries: 0, confirmedReturns: 0, disputes: 0, staleReports: 0, closedRunReports: 0,
  };
}

function runSequence(ints, cov) {
  const rand = makeStream(ints);
  let counter = 0;
  const newRunId = () => `R${++counter}`;
  let state = deepFreeze(makeState());
  let totalReceived = 0;

  for (let step = 0; step < 100; step++) {
    const command = nextCommand(state, rand, step, newRunId);
    const result = apply(state, command); // apply() throws if any invariant breaks
    cov.commands++;

    if (!result.ok) {
      cov.refused++;
      must(result.state === undefined && result.status >= 400 && result.status <= 409 && result.message.length > 0, `bad refusal ${JSON.stringify(result)}`);
      if (command.type === 'CLOSE' && result.code === 'NOT_ACCOUNTED') cov.closesRefusedNotAccounted++;
      if (command.type === 'CLOSE' && result.code === 'HANDOVER_OPEN') cov.closesRefusedHandoverOpen++;
    } else {
      cov.accepted++;
      const next = deepFreeze(result.state); // any later attempt to change it would throw
      checkTouchedIsHonest(state, next, result.touched);
      checkPrinciples(state, next, command, result);
      must(checkInvariants(next).length === 0, `invariants broken after ${JSON.stringify(command)}`);
      if (Object.keys(result.touched).length === 0) cov.noops++;

      if (command.type === 'INTAKE') totalReceived += command.qty;
      if (command.type === 'CLAIM') cov.claims++;
      if (command.type === 'RELEASE') cov.releases++;
      if (command.type === 'CHANGE_NEED' && Object.keys(result.touched).length) {
        cov.needChanges++;
        if (next.needs[command.needId].openNeed < 0) cov.surplusCreated++;
      }
      if (command.type === 'ACK' && Object.keys(result.touched).length) cov.acks++;
      if (command.type === 'REDIRECT') (command.destination === 'COLLECTION' ? cov.returnOrders++ : cov.redirects++);
      if (command.type === 'CLOSE') cov.closesAccepted++;
      if (command.type === 'REPORT' && result.response) {
        const r = result.response;
        if (r.status === 'DISPUTED') cov.disputes++;
        if (r.staleInstruction) cov.staleReports++;
        if (r.status === 'IGNORED_RUN_CLOSED') cov.closedRunReports++;
        if (r.status === 'CONFIRMED' && r.confirmedQty > 0) {
          if (command.handoverType === 'PICKUP') cov.confirmedPickups++;
          if (command.handoverType === 'DELIVERY') cov.confirmedDeliveries++;
          if (command.handoverType === 'RETURN') cov.confirmedReturns++;
        }
      }
      state = next;
    }
    checkClosingRule(state);
    checkRedirectRule(state);
  }

  // Conservation: every item ever logged is still in exactly one stock bucket.
  const sum = Object.values(state.stock).reduce((t, s) => t + s.available + s.reserved + s.carried + s.delivered, 0);
  must(sum === totalReceived, `conservation: buckets hold ${sum} but ${totalReceived} were received`);
  // And every run that ended did so by the rules.
  for (const run of Object.values(state.runs)) {
    if (run.state === 'CLOSED') {
      must(run.claimed === run.delivered + run.returned + run.released, `closed run ${run.id} does not balance`);
    }
  }
}

describe('property: random command sequences over every rule', () => {
  it(`invariants, honest version tracking, "only handovers move stock", immutability and the closing rule hold (seed ${SEED}, ${NUM_RUNS} sequences)`, () => {
    const cov = newCoverage();
    const entropy = fc.array(fc.integer({ min: 0, max: 2 ** 31 - 1 }), { minLength: 200, maxLength: 900 });
    fc.assert(
      fc.property(entropy, (ints) => {
        runSequence(ints, cov);
      }),
      { numRuns: NUM_RUNS, seed: SEED }
    );

    console.log('property coverage:', JSON.stringify(cov));
    // The generator must really have exercised the interesting paths (floors are far below the real numbers).
    expect(cov.accepted).toBeGreaterThan(cov.refused * 0.4);
    expect(cov.claims).toBeGreaterThan(500);
    expect(cov.needChanges).toBeGreaterThan(300);
    expect(cov.surplusCreated).toBeGreaterThan(50);
    expect(cov.acks).toBeGreaterThan(100);
    expect(cov.redirects).toBeGreaterThan(30);
    expect(cov.returnOrders).toBeGreaterThan(10);
    expect(cov.confirmedPickups).toBeGreaterThan(300);
    expect(cov.confirmedDeliveries).toBeGreaterThan(100);
    expect(cov.confirmedReturns).toBeGreaterThan(20);
    expect(cov.disputes).toBeGreaterThan(100);
    expect(cov.staleReports).toBeGreaterThan(50);
    expect(cov.closesAccepted).toBeGreaterThan(50);
    expect(cov.closesRefusedNotAccounted).toBeGreaterThan(50);
  }, 240_000);
});

describe('property: claim is accepted exactly when stock and the request allow it', () => {
  it('for any stock, request and quantity', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 60 }), fc.integer({ min: 0, max: 60 }), fc.integer({ min: 1, max: 80 }), (stock, requested, qty) => {
        let s = makeState();
        if (stock > 0) s = applyAll(s, intake('P1', 'BLANKET', stock));
        s = structuredClone(s);
        s.needs.N1.requested = requested;
        s.needs.N1.openNeed = requested;
        const r = apply(s, claimCmd('R1', 'V1', 'N1', 'P1', qty));
        expect(r.ok).toBe(qty <= stock && qty <= requested);
        if (!r.ok) expect(['INSUFFICIENT_STOCK', 'NEED_TOO_LOW']).toContain(r.code);
      }),
      { numRuns: 500, seed: SEED }
    );
  });
});

describe('property: a run cannot close until every claimed item is accounted for', () => {
  it('for any split of the claimed items into deliveries and returns, close is refused until the last item is settled', () => {
    const step = fc.tuple(fc.constantFrom('DELIVERY', 'RETURN'), fc.double({ min: 0, max: 1, noNaN: true }));
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20 }), fc.array(step, { minLength: 0, maxLength: 8 }), (claimed, steps) => {
        let s = applyAll(makeState(), intake('P1', 'BLANKET', 20), claimCmd('R1', 'V1', 'N1', 'P1', claimed), ...bothReport('R1', 1, 'PICKUP', claimed));
        let no = 2;
        for (const [type, fraction] of steps) {
          const remaining = s.runs.R1.carried;
          const qty = Math.min(remaining, Math.floor(fraction * (remaining + 1))); // 0..remaining
          s = applyAll(s, ...bothReport('R1', no++, type, qty, type === 'DELIVERY' ? { needId: 'N1' } : {}));
          const closeResult = apply(s, closeCmd('R1'));
          expect(closeResult.ok).toBe(s.runs.R1.carried === 0); // closes exactly when nothing is left
          if (!closeResult.ok) expect(closeResult.message).toBe(`Cannot close: ${s.runs.R1.carried} blankets still with Asha.`);
          expect(checkInvariants(s)).toEqual([]);
        }
        // Settle whatever is left with one last return, then the run must be closable and balanced.
        const left = s.runs.R1.carried;
        s = applyAll(s, ...bothReport('R1', no, 'RETURN', left));
        const closed = apply(s, closeCmd('R1'));
        expect(closed.ok).toBe(true);
        const run = closed.state.runs.R1;
        expect(run.claimed).toBe(run.delivered + run.returned + run.released);
      }),
      { numRuns: 300, seed: SEED }
    );
  });
});
