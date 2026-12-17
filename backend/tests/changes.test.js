import { describe, it, expect } from 'vitest';
import { apply } from '../src/rules/apply.js';
import { checkInvariants } from '../src/rules/invariants.js';
import { runBalance } from '../src/rules/close.js';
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

const claimed = () => applyAll(makeState(), intake('P1', 'BLANKET', 20), claimCmd('R1', 'V1', 'N1', 'P1', 20));
const carrying = () => applyAll(claimed(), ...bothReport('R1', 1, 'PICKUP', 20));
const ok = (state, command) => {
  const r = apply(state, command);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r;
};

describe('shelter changes its request', () => {
  it('lowering a request below what is on the way makes openNeed negative (surplus) and raises the run instruction', () => {
    const s = carrying();
    const r = ok(s, changeNeedCmd('N1', 8, s.needs.N1.version));
    expect(r.state.needs.N1).toMatchObject({ requested: 8, delivered: 0, incoming: 20, openNeed: -12 });
    expect(r.state.runs.R1).toMatchObject({ instructionVersion: 2, ackedVersion: 1 }); // "Volunteer hasn't seen this"
    expect(Object.keys(r.touched).sort()).toEqual(['NEED#N1', 'RUN#R1']);
    expect(checkInvariants(r.state)).toEqual([]);
  });

  it('raising a request raises openNeed and also bumps the instruction', () => {
    const s = carrying();
    const r = ok(s, changeNeedCmd('N1', 30, s.needs.N1.version));
    expect(r.state.needs.N1).toMatchObject({ requested: 30, openNeed: 10 });
    expect(r.state.runs.R1.instructionVersion).toBe(2);
  });

  it('only runs still heading to that request with items are affected', () => {
    let s = applyAll(makeState(), intake('P1', 'BLANKET', 40), claimCmd('R1', 'V1', 'N1', 'P1', 10), claimCmd('R2', 'V2', 'N2', 'P1', 10), claimCmd('R3', 'V2', 'N1', 'P1', 10));
    s = applyAll(s, releaseCmd('R3', 10)); // R3 cancelled
    const r = ok(s, changeNeedCmd('N1', 5, s.needs.N1.version));
    expect(r.state.runs.R1.instructionVersion).toBe(2);
    expect(r.state.runs.R2.instructionVersion).toBe(1); // different request
    expect(r.state.runs.R3.instructionVersion).toBe(1); // cancelled
  });

  it('a fully delivered run is not affected (nothing left to be told)', () => {
    const s = applyAll(carrying(), ...bothReport('R1', 2, 'DELIVERY', 20, { needId: 'N1' }));
    const r = ok(s, changeNeedCmd('N1', 5, s.needs.N1.version));
    expect(r.state.runs.R1.instructionVersion).toBe(1);
  });

  it('refuses a stale expectedVersion with plain English and changes nothing', () => {
    const s = deepFreeze(carrying());
    const r = apply(s, changeNeedCmd('N1', 8, s.needs.N1.version - 1));
    expect(r).toMatchObject({ ok: false, status: 409, code: 'STALE_VERSION' });
    expect(r.message).toContain('Reload and try again');
  });

  it('a claim by a volunteer makes the shelter\'s view stale (version rises)', () => {
    const s = applyAll(makeState(), intake('P1', 'BLANKET', 20));
    const seen = s.needs.N1.version;
    const after = applyAll(s, claimCmd('R1', 'V1', 'N1', 'P1', 5));
    expect(apply(after, changeNeedCmd('N1', 8, seen))).toMatchObject({ code: 'STALE_VERSION' });
  });

  it('setting the same number is a no-op; 0 is allowed; bad input and unknown ids are refused', () => {
    const s = carrying();
    expect(ok(s, changeNeedCmd('N1', 20, s.needs.N1.version)).touched).toEqual({});
    expect(ok(s, changeNeedCmd('N1', 0, s.needs.N1.version)).state.needs.N1.openNeed).toBe(-20);
    for (const bad of [-1, 1.5, '8', 10001, null]) {
      expect(apply(s, changeNeedCmd('N1', bad, s.needs.N1.version))).toMatchObject({ status: 400 });
    }
    expect(apply(s, changeNeedCmd('N9', 8, 1))).toMatchObject({ status: 404 });
    expect(apply(s, changeNeedCmd('N1', 8, 0))).toMatchObject({ status: 400 });
  });

  it('new claims are blocked while the request is in surplus', () => {
    const s = applyAll(carrying(), intake('P1', 'BLANKET', 10));
    const lowered = ok(s, changeNeedCmd('N1', 8, s.needs.N1.version)).state;
    expect(apply(lowered, claimCmd('R2', 'V2', 'N1', 'P1', 1))).toMatchObject({ code: 'NEED_TOO_LOW' });
  });
});

describe('"Got it" acknowledgements', () => {
  const lowered = () => {
    const s = carrying();
    return ok(s, changeNeedCmd('N1', 8, s.needs.N1.version)).state;
  };

  it('acknowledging the current version sets ackedVersion', () => {
    const r = ok(lowered(), ackCmd('R1', 2));
    expect(r.state.runs.R1).toMatchObject({ instructionVersion: 2, ackedVersion: 2 });
    expect(Object.keys(r.touched)).toEqual(['RUN#R1']);
  });

  it('acknowledging an out-of-date version is refused and says what is current', () => {
    const r = apply(lowered(), ackCmd('R1', 1));
    expect(r).toMatchObject({ ok: false, status: 409, code: 'STALE_VERSION' });
    expect(r.message).toContain('version 2');
  });

  it('acknowledging twice is a no-op; a version from the future is refused', () => {
    const acked = ok(lowered(), ackCmd('R1', 2)).state;
    expect(ok(acked, ackCmd('R1', 2)).touched).toEqual({});
    expect(apply(acked, ackCmd('R1', 3))).toMatchObject({ code: 'STALE_VERSION' });
  });

  it('is refused for finished or unknown runs and bad input', () => {
    const cancelled = applyAll(claimed(), releaseCmd('R1', 20));
    expect(apply(cancelled, ackCmd('R1', 1))).toMatchObject({ code: 'RUN_NOT_ACTIVE' });
    expect(apply(claimed(), ackCmd('R9', 1))).toMatchObject({ status: 404 });
    expect(apply(claimed(), ackCmd('R1', 0))).toMatchObject({ status: 400 });
  });
});

describe('redirect and ordering a return', () => {
  // 20 carried, 8 delivered to N1, so 12 are carried and the instruction is old.
  const afterPartialDelivery = () => {
    const s0 = carrying();
    const s1 = ok(s0, changeNeedCmd('N1', 8, s0.needs.N1.version)).state;
    return applyAll(s1, ...bothReport('R1', 2, 'DELIVERY', 8, { needId: 'N1' }));
  };

  it('redirect changes the destination and the two requests, moves no stock and raises the instruction', () => {
    const s = afterPartialDelivery();
    const stockBefore = structuredClone(s.stock);
    const r = ok(s, redirectCmd('R1', 'N2', s.runs.R1.version));
    expect(r.state.runs.R1).toMatchObject({ destination: 'N2', carried: 12, instructionVersion: 3 });
    expect(r.state.needs.N1).toMatchObject({ incoming: 0, openNeed: 0, delivered: 8, requested: 8 });
    expect(r.state.needs.N2).toMatchObject({ incoming: 12, openNeed: 3 });
    // Only versions change on stock; no bucket moves. (Nothing even touches stock.)
    expect(Object.keys(r.touched).sort()).toEqual(['NEED#N1', 'NEED#N2', 'RUN#R1']);
    expect(r.state.stock).toEqual(stockBefore);
    expect(checkInvariants(r.state)).toEqual([]);
  });

  it('redirecting does NOT complete a delivery: the run still cannot close until a handover confirms', () => {
    const s = afterPartialDelivery();
    const redirected = ok(s, redirectCmd('R1', 'N2', s.runs.R1.version)).state;
    expect(apply(redirected, closeCmd('R1'))).toMatchObject({ ok: false, code: 'NOT_ACCOUNTED' });
  });

  it('ordering a return = redirect to COLLECTION: old request is freed, nothing moves', () => {
    const s = afterPartialDelivery();
    const r = ok(s, redirectCmd('R1', 'COLLECTION', s.runs.R1.version));
    expect(r.state.runs.R1).toMatchObject({ destination: 'COLLECTION', carried: 12 });
    expect(r.state.needs.N1).toMatchObject({ incoming: 0, openNeed: 0 });
    expect(r.state.stock['P1#BLANKET'].available).toBe(0);
    expect(checkInvariants(r.state)).toEqual([]);
  });

  it('after a return is ordered and confirmed, the items are available again and the run can close', () => {
    const s = afterPartialDelivery();
    const ordered = ok(s, redirectCmd('R1', 'COLLECTION', s.runs.R1.version)).state;
    const returned = applyAll(ordered, ...bothReport('R1', 3, 'RETURN', 12));
    expect(returned.stock['P1#BLANKET']).toMatchObject({ available: 12, carried: 0, delivered: 8 });
    expect(returned.runs.R1).toMatchObject({ carried: 0, returned: 12, delivered: 8 });
    expect(returned.needs.N1).toMatchObject({ incoming: 0, openNeed: 0 }); // not needed any more
    expect(ok(returned, closeCmd('R1')).state.runs.R1.state).toBe('CLOSED');
  });

  it('a run sent back to the collection point can be redirected to a shelter again', () => {
    const s = afterPartialDelivery();
    const back = ok(s, redirectCmd('R1', 'COLLECTION', s.runs.R1.version)).state;
    const again = ok(back, redirectCmd('R1', 'N2', back.runs.R1.version)).state;
    expect(again.needs.N2).toMatchObject({ incoming: 12, openNeed: 3 });
    expect(checkInvariants(again)).toEqual([]);
  });

  it('a delivery to the redirected shelter after COLLECTION was ordered still balances (destination is not a need)', () => {
    const s = afterPartialDelivery();
    const back = ok(s, redirectCmd('R1', 'COLLECTION', s.runs.R1.version)).state;
    const delivered = applyAll(back, ...bothReport('R1', 3, 'DELIVERY', 5, { needId: 'N2' }));
    expect(delivered.needs.N2).toMatchObject({ delivered: 5, openNeed: 10 });
    expect(checkInvariants(delivered)).toEqual([]);
  });

  it.each([
    ['while items are still reserved (pickup not done)', () => claimed(), 'NOT_REDIRECTABLE'],
    ['when nothing is carried', () => applyAll(carrying(), ...bothReport('R1', 2, 'DELIVERY', 20, { needId: 'N1' })), 'NOT_REDIRECTABLE'],
  ])('is refused %s', (_n, make, code) => {
    const s = make();
    expect(apply(s, redirectCmd('R1', 'N2', s.runs.R1.version))).toMatchObject({ ok: false, status: 409, code });
  });

  it('is refused after a PARTIAL pickup: 8 carried but 12 still reserved (nothing may be left behind)', () => {
    const s = applyAll(claimed(), ...bothReport('R1', 1, 'PICKUP', 8));
    expect(s.runs.R1).toMatchObject({ reserved: 12, carried: 8 });
    const r = apply(s, redirectCmd('R1', 'COLLECTION', s.runs.R1.version));
    expect(r).toMatchObject({ ok: false, status: 409, code: 'NOT_REDIRECTABLE' });
    expect(r.message).toBe('12 blankets are still waiting to be picked up. Finish the pickup or release them first.');
    // After releasing the rest, the 8 carried can be redirected.
    const released = applyAll(s, releaseCmd('R1', 12));
    expect(apply(released, redirectCmd('R1', 'COLLECTION', released.runs.R1.version)).ok).toBe(true);
  });

  it('is refused while a handover is open', () => {
    const s = applyAll(carrying(), reportCmd('R1', 2, 'DELIVERY', 'giver', 8, { needId: 'N1' }));
    expect(apply(s, redirectCmd('R1', 'N2', s.runs.R1.version))).toMatchObject({ code: 'HANDOVER_OPEN' });
  });

  it('is refused with a stale run version', () => {
    const s = carrying();
    expect(apply(s, redirectCmd('R1', 'N2', s.runs.R1.version - 1))).toMatchObject({ code: 'STALE_VERSION' });
  });

  it('is refused to a request that needs less than the run carries, or of another item type, or to the same place', () => {
    const s = carrying(); // 20 carried
    expect(apply(s, redirectCmd('R1', 'N2', s.runs.R1.version))).toMatchObject({ code: 'NEED_TOO_LOW' }); // N2 needs 15
    expect(apply(s, redirectCmd('R1', 'N3', s.runs.R1.version))).toMatchObject({ code: 'ITEM_MISMATCH' });
    expect(apply(s, redirectCmd('R1', 'N1', s.runs.R1.version))).toMatchObject({ code: 'SAME_DESTINATION' });
    expect(apply(s, redirectCmd('R1', 'N9', s.runs.R1.version))).toMatchObject({ status: 404 });
  });

  it('is refused for finished runs and bad input', () => {
    const closed = ok(applyAll(carrying(), ...bothReport('R1', 2, 'DELIVERY', 20, { needId: 'N1' })), closeCmd('R1')).state;
    expect(apply(closed, redirectCmd('R1', 'COLLECTION', closed.runs.R1.version))).toMatchObject({ code: 'RUN_NOT_ACTIVE' });
    expect(apply(carrying(), redirectCmd('R1', '', 1))).toMatchObject({ status: 400 });
    expect(apply(carrying(), redirectCmd('R1', 'N2', 0))).toMatchObject({ status: 400 });
  });

  it('works for jackets at the second collection point', () => {
    let s = applyAll(makeState(), intake('P2', 'JACKET', 10), claimCmd('R5', 'V2', 'N3', 'P2', 10), ...bothReport('R5', 1, 'PICKUP', 10));
    s = ok(s, redirectCmd('R5', 'N4', s.runs.R5.version)).state;
    expect(s.needs.N3).toMatchObject({ incoming: 0, openNeed: 10 });
    expect(s.needs.N4).toMatchObject({ incoming: 10, openNeed: 0 });
    expect(checkInvariants(s)).toEqual([]);
  });
});

describe('the closing rule (the signature rule)', () => {
  it('refuses with a plain-English reason while items are still carried', () => {
    const r = apply(carrying(), closeCmd('R1'));
    expect(r).toMatchObject({ ok: false, status: 409, code: 'NOT_ACCOUNTED' });
    expect(r.message).toBe('Cannot close: 20 blankets still with Asha.');
  });

  it('refuses while items are reserved but not picked up', () => {
    const r = apply(claimed(), closeCmd('R1'));
    expect(r).toMatchObject({ code: 'NOT_ACCOUNTED' });
    expect(r.message).toBe('Cannot close: 20 blankets still reserved at North Hub, not yet picked up by Asha.');
  });

  it('refuses while a handover is open, even with nothing left to carry', () => {
    const s = applyAll(carrying(), ...bothReport('R1', 2, 'DELIVERY', 20, { needId: 'N1' }), reportCmd('R1', 3, 'RETURN', 'giver', 0));
    expect(apply(s, closeCmd('R1'))).toMatchObject({ ok: false, code: 'HANDOVER_OPEN' });
  });

  it('refuses when both items and an open handover remain, mentioning both', () => {
    const s = applyAll(carrying(), reportCmd('R1', 2, 'DELIVERY', 'giver', 8, { needId: 'N1' }));
    const r = apply(s, closeCmd('R1'));
    expect(r).toMatchObject({ code: 'NOT_ACCOUNTED' });
    expect(r.message).toBe('Cannot close: 20 blankets still with Asha. Handover 2 is still open.');
  });

  it('a disputed handover keeps the run open', () => {
    const s = applyAll(carrying(), reportCmd('R1', 2, 'DELIVERY', 'giver', 10, { needId: 'N1' }), reportCmd('R1', 2, 'DELIVERY', 'receiver', 8, { needId: 'N1' }));
    expect(apply(s, closeCmd('R1'))).toMatchObject({ ok: false });
    expect(s.runs.R1).toMatchObject({ carried: 20, delivered: 0 });
  });

  it('closes when everything is delivered, and then holds nothing', () => {
    const s = applyAll(carrying(), ...bothReport('R1', 2, 'DELIVERY', 20, { needId: 'N1' }));
    const r = ok(s, closeCmd('R1'));
    expect(r.state.runs.R1).toMatchObject({ state: 'CLOSED', reserved: 0, carried: 0, delivered: 20, openHandoverNo: null });
    expect(checkInvariants(r.state)).toEqual([]);
  });

  it('closes after a mix of delivery, return and release', () => {
    let s = applyAll(claimed(), ...bothReport('R1', 1, 'PICKUP', 15), releaseCmd('R1', 5));
    s = applyAll(s, ...bothReport('R1', 2, 'DELIVERY', 9, { needId: 'N1' }), ...bothReport('R1', 3, 'RETURN', 6));
    expect(runBalance(s, 'R1')).toMatchObject({ claimed: 20, delivered: 9, returned: 6, released: 5, balanced: true });
    expect(ok(s, closeCmd('R1')).state.runs.R1.state).toBe('CLOSED');
  });

  it('a closed run cannot be closed again, and reports on it are flagged and ignored', () => {
    const closed = ok(applyAll(carrying(), ...bothReport('R1', 2, 'DELIVERY', 20, { needId: 'N1' })), closeCmd('R1')).state;
    expect(apply(closed, closeCmd('R1'))).toMatchObject({ code: 'RUN_NOT_ACTIVE' });
    const late = ok(closed, reportCmd('R1', 3, 'RETURN', 'giver', 5));
    expect(late.flags).toEqual(['RUN_CLOSED']);
    expect(late.state).toBe(closed);
  });

  it('there is no way to close a run with missing items by "writing them off"', () => {
    // 12 items never come back: the run stays open forever; no command balances them away.
    const s = applyAll(carrying(), ...bothReport('R1', 2, 'DELIVERY', 8, { needId: 'N1' }));
    expect(apply(s, closeCmd('R1'))).toMatchObject({ ok: false });
    expect(runBalance(s, 'R1').text).toBe('Claimed 20 = delivered 8 + returned 0 + released 0 + still reserved 0 + still with Asha 12');
  });

  it('unknown run and bad input', () => {
    expect(apply(carrying(), closeCmd('R9'))).toMatchObject({ status: 404 });
    expect(apply(carrying(), closeCmd(''))).toMatchObject({ status: 400 });
  });
});

describe('JOURNEY 1: the normal delivery, claim to close', () => {
  it('log 20, shelter A asks 20, claim 20, pickup 20/20, delivery 20/20, close', () => {
    let s = makeState(); // Shelter A (N1) asks for 20 blankets
    const steps = [
      intake('P1', 'BLANKET', 20),
      claimCmd('R1', 'V1', 'N1', 'P1', 20),
      ...bothReport('R1', 1, 'PICKUP', 20),
      ...bothReport('R1', 2, 'DELIVERY', 20, { needId: 'N1' }),
      closeCmd('R1'),
    ];
    for (const step of steps) {
      s = ok(s, step).state;
      expect(checkInvariants(s)).toEqual([]);
    }
    expect(s.runs.R1).toMatchObject({ state: 'CLOSED', claimed: 20, delivered: 20, carried: 0, reserved: 0 });
    expect(s.stock['P1#BLANKET']).toMatchObject({ received: 20, available: 0, delivered: 20 });
    expect(s.needs.N1).toMatchObject({ requested: 20, delivered: 20, incoming: 0, openNeed: 0 });
  });
});

describe('JOURNEY 2: failed delivery recovered (the "Still on the Scooter" story)', () => {
  it('follows the ten steps from the specification exactly', () => {
    // Setup: shelter A (N1) wants 20, shelter B (N2) wants 15. 20 blankets are logged and claimed by Asha.
    let s = applyAll(makeState(), intake('P1', 'BLANKET', 20), claimCmd('R1', 'V1', 'N1', 'P1', 20), ...bothReport('R1', 1, 'PICKUP', 20));

    // 1. The volunteer carries 20 and goes offline (she last saw instruction version 1).
    expect(s.runs.R1).toMatchObject({ carried: 20, instructionVersion: 1, ackedVersion: 1 });

    // 2. Shelter A lowers its need to 8. The screen shows "Volunteer hasn't seen this" (acked 1 < instruction 2).
    s = ok(s, changeNeedCmd('N1', 8, s.needs.N1.version)).state;
    expect(s.runs.R1.instructionVersion).toBe(2);
    expect(s.runs.R1.ackedVersion).toBeLessThan(s.runs.R1.instructionVersion);
    expect(s.needs.N1.openNeed).toBe(-12); // 12 are surplus on the scooter

    // 3. The shelter reports receiving 8: WAITING.
    let r = ok(s, reportCmd('R1', 2, 'DELIVERY', 'receiver', 8, { needId: 'N1', seenVersion: 2 }));
    expect(r.response.status).toBe('WAITING');
    s = r.state;

    // 4. and 5. The offline volunteer entered 10 by mistake (from instruction 1). On reconnect it is sent:
    //    recorded, marked stale, DISPUTED (10 vs 8), carried stays 20.
    r = ok(s, reportCmd('R1', 2, 'DELIVERY', 'giver', 10, { needId: 'N1', seenVersion: 1 }));
    expect(r.response).toMatchObject({ status: 'DISPUTED', giverQty: 10, receiverQty: 8, staleInstruction: true, currentVersion: 2 });
    expect(r.state.runs.R1.carried).toBe(20);
    s = r.state;

    // 6. The volunteer recounts and reports 8: delivered 8, carried 12.
    r = ok(s, reportCmd('R1', 2, 'DELIVERY', 'giver', 8, { needId: 'N1', seenVersion: 2 }));
    expect(r.response).toMatchObject({ status: 'CONFIRMED', confirmedQty: 8 });
    s = r.state;
    expect(s.runs.R1).toMatchObject({ delivered: 8, carried: 12 });

    // 7. Close is refused: "12 still with the volunteer".
    expect(apply(s, closeCmd('R1')).message).toBe('Cannot close: 12 blankets still with Asha.');

    // 8. The coordinator redirects to shelter B. Close is still refused.
    s = ok(s, redirectCmd('R1', 'N2', s.runs.R1.version)).state;
    expect(s.runs.R1).toMatchObject({ destination: 'N2', carried: 12, delivered: 8 });
    expect(apply(s, closeCmd('R1'))).toMatchObject({ ok: false, code: 'NOT_ACCOUNTED' });

    // 9. The volunteer and shelter B both report 12.
    s = applyAll(s, ...bothReport('R1', 3, 'DELIVERY', 12, { needId: 'N2', seenVersion: 3 }));

    // 10. Close succeeds. Shelter B still needs 3. Totals balance.
    s = ok(s, closeCmd('R1')).state;
    expect(s.runs.R1).toMatchObject({ state: 'CLOSED', claimed: 20, delivered: 20, carried: 0, reserved: 0 });
    expect(s.needs.N2).toMatchObject({ requested: 15, delivered: 12, incoming: 0, openNeed: 3 });
    expect(s.needs.N1).toMatchObject({ requested: 8, delivered: 8, incoming: 0, openNeed: 0 });
    expect(s.stock['P1#BLANKET']).toMatchObject({ received: 20, available: 0, reserved: 0, carried: 0, delivered: 20 });
    expect(runBalance(s, 'R1')).toMatchObject({ balanced: true, delivered: 20 });
    expect(checkInvariants(s)).toEqual([]);

    // Superseded report is still in the history of handover 2.
    expect(s.handovers['R1#2'].history).toMatchObject([{ side: 'giver', qty: 10, stale: true }]);
  });

  it('the volunteer saying "Got it" after the change clears the not-seen state', () => {
    const s0 = carrying();
    const s1 = ok(s0, changeNeedCmd('N1', 8, s0.needs.N1.version)).state;
    const s2 = ok(s1, ackCmd('R1', 2)).state;
    expect(s2.runs.R1.ackedVersion).toBe(s2.runs.R1.instructionVersion);
  });
});

describe('concurrency: items each command touches', () => {
  it('a need change and a claim from the same snapshot collide on the request: one must re-read', () => {
    const snap = deepFreeze(applyAll(makeState(), intake('P1', 'BLANKET', 20)));
    const change = ok(snap, changeNeedCmd('N1', 10, snap.needs.N1.version));
    const claim = ok(snap, claimCmd('R1', 'V1', 'N1', 'P1', 15));
    expect(change.touched['NEED#N1']).toBe(claim.touched['NEED#N1']);
    // If the change saves first, the claim re-reads and is refused (the request now only wants 10).
    expect(apply(change.state, claimCmd('R1', 'V1', 'N1', 'P1', 15))).toMatchObject({ code: 'NEED_TOO_LOW' });
    // If the claim saves first, the shelter's change re-reads and is refused as stale; it must look again.
    expect(apply(claim.state, changeNeedCmd('N1', 10, snap.needs.N1.version))).toMatchObject({ code: 'STALE_VERSION' });
  });

  it('two coordinators redirecting the same run collide on the run; the second is refused as stale', () => {
    const snap = deepFreeze(applyAll(carrying(), ...bothReport('R1', 2, 'DELIVERY', 8, { needId: 'N1' })));
    const v = snap.runs.R1.version;
    const a = ok(snap, redirectCmd('R1', 'N2', v));
    const b = ok(snap, redirectCmd('R1', 'COLLECTION', v));
    expect(a.touched['RUN#R1']).toBe(b.touched['RUN#R1']);
    expect(apply(a.state, redirectCmd('R1', 'COLLECTION', v))).toMatchObject({ code: 'STALE_VERSION' });
  });
});
