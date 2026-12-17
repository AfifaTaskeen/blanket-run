import { describe, it, expect } from 'vitest';
import { apply } from '../src/rules/apply.js';
import { checkInvariants } from '../src/rules/invariants.js';
import {
  makeState,
  deepFreeze,
  applyAll,
  intake,
  claimCmd,
  releaseCmd,
  reportCmd,
  bothReport,
} from './fixtures.js';

// 20 blankets at North Hub; Asha (V1) has claimed all 20 for Shelter A (N1). Nothing picked up yet.
const claimed = () => applyAll(makeState(), intake('P1', 'BLANKET', 20), claimCmd('R1', 'V1', 'N1', 'P1', 20));
// Same, and all 20 have been picked up (confirmed).
const carrying = () => applyAll(claimed(), ...bothReport('R1', 1, 'PICKUP', 20));

const stockOf = (s) => s.stock['P1#BLANKET'];
const expectOk = (state, command) => {
  const r = apply(state, command);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r;
};

describe('pickup', () => {
  it('one report is WAITING and moves nothing', () => {
    const before = claimed();
    const r = expectOk(before, reportCmd('R1', 1, 'PICKUP', 'giver', 20));
    expect(r.response).toMatchObject({ status: 'WAITING', giverQty: 20, receiverQty: null, handoverNo: 1 });
    expect(stockOf(r.state)).toMatchObject({ reserved: 20, carried: 0 });
    expect(r.state.runs.R1).toMatchObject({ reserved: 20, carried: 0, openHandoverNo: 1, nextHandoverNo: 2, state: 'CLAIMED' });
  });

  it('two equal reports confirm, in either order, and move reserved to carried', () => {
    for (const [first, second] of [['giver', 'receiver'], ['receiver', 'giver']]) {
      const s = applyAll(claimed(), reportCmd('R1', 1, 'PICKUP', first, 20));
      const r = expectOk(s, reportCmd('R1', 1, 'PICKUP', second, 20));
      expect(r.response).toMatchObject({ status: 'CONFIRMED', confirmedQty: 20 });
      expect(stockOf(r.state)).toMatchObject({ available: 0, reserved: 0, carried: 20, delivered: 0, received: 20 });
      expect(r.state.runs.R1).toMatchObject({ reserved: 0, carried: 20, openHandoverNo: null, state: 'CARRYING' });
      expect(r.state.needs.N1).toMatchObject({ incoming: 20, openNeed: 0 }); // still on its way to the shelter
    }
  });

  it('a partial pickup leaves the rest reserved, and a second pickup is handover number 2', () => {
    const s = applyAll(claimed(), ...bothReport('R1', 1, 'PICKUP', 8));
    expect(s.runs.R1).toMatchObject({ reserved: 12, carried: 8, state: 'CARRYING', nextHandoverNo: 2 });
    const s2 = applyAll(s, ...bothReport('R1', 2, 'PICKUP', 12));
    expect(s2.runs.R1).toMatchObject({ reserved: 0, carried: 20, nextHandoverNo: 3 });
    expect(checkInvariants(s2)).toEqual([]);
  });

  it('different counts (10 vs 8) are DISPUTED: both kept, nothing moves', () => {
    const s = applyAll(claimed(), reportCmd('R1', 1, 'PICKUP', 'giver', 10));
    const r = expectOk(s, reportCmd('R1', 1, 'PICKUP', 'receiver', 8));
    expect(r.response).toMatchObject({ status: 'DISPUTED', reason: 'QTY_DIFFERENT', giverQty: 10, receiverQty: 8 });
    expect(stockOf(r.state)).toMatchObject({ reserved: 20, carried: 0 });
    expect(r.state.runs.R1).toMatchObject({ reserved: 20, carried: 0, openHandoverNo: 1 });
  });

  it('equal counts above what the run holds are DISPUTED, not confirmed', () => {
    const s = applyAll(claimed(), reportCmd('R1', 1, 'PICKUP', 'giver', 25));
    const r = expectOk(s, reportCmd('R1', 1, 'PICKUP', 'receiver', 25));
    expect(r.response).toMatchObject({ status: 'DISPUTED', reason: 'QTY_EXCEEDS_LEDGER' });
    expect(stockOf(r.state)).toMatchObject({ reserved: 20, carried: 0 });
  });
});

describe('delivery', () => {
  it('delivering 8 of 20 leaves 12 carried and the run open', () => {
    const r = expectOk(
      applyAll(carrying(), reportCmd('R1', 2, 'DELIVERY', 'giver', 8, { needId: 'N1' })),
      reportCmd('R1', 2, 'DELIVERY', 'receiver', 8, { needId: 'N1' })
    );
    expect(r.response.status).toBe('CONFIRMED');
    expect(stockOf(r.state)).toMatchObject({ carried: 12, delivered: 8, available: 0 });
    expect(r.state.runs.R1).toMatchObject({ carried: 12, delivered: 8, state: 'CARRYING', openHandoverNo: null });
    expect(r.state.needs.N1).toMatchObject({ requested: 20, delivered: 8, incoming: 12, openNeed: 0 });
  });

  it('delivery 10 (volunteer, by mistake) vs 8 (shelter) is DISPUTED and carried stays 20', () => {
    const s = applyAll(carrying(), reportCmd('R1', 2, 'DELIVERY', 'receiver', 8, { needId: 'N1' }));
    const r = expectOk(s, reportCmd('R1', 2, 'DELIVERY', 'giver', 10, { needId: 'N1' }));
    expect(r.response).toMatchObject({ status: 'DISPUTED', giverQty: 10, receiverQty: 8 });
    expect(r.state.runs.R1).toMatchObject({ carried: 20, delivered: 0 });
    expect(r.state.needs.N1).toMatchObject({ delivered: 0, incoming: 20 });
  });

  it('a recount ends the dispute: volunteer corrects to 8, delivered 8, carried 12, old report kept in history', () => {
    let s = applyAll(
      carrying(),
      reportCmd('R1', 2, 'DELIVERY', 'receiver', 8, { needId: 'N1' }),
      reportCmd('R1', 2, 'DELIVERY', 'giver', 10, { needId: 'N1' })
    );
    const r = expectOk(s, reportCmd('R1', 2, 'DELIVERY', 'giver', 8, { needId: 'N1' }));
    expect(r.response).toMatchObject({ status: 'CONFIRMED', confirmedQty: 8 });
    expect(r.state.runs.R1).toMatchObject({ carried: 12, delivered: 8 });
    const h = r.state.handovers['R1#2'];
    expect(h.history).toHaveLength(1);
    expect(h.history[0]).toMatchObject({ side: 'giver', qty: 10 });
    expect(h.giverReport.qty).toBe(8);
    expect(h.status).toBe('CONFIRMED');
  });

  it('either side can recount several times while disputed; every superseded report is kept', () => {
    let s = applyAll(
      carrying(),
      reportCmd('R1', 2, 'DELIVERY', 'giver', 10, { needId: 'N1' }),
      reportCmd('R1', 2, 'DELIVERY', 'receiver', 8, { needId: 'N1' }), // DISPUTED
      reportCmd('R1', 2, 'DELIVERY', 'giver', 9, { needId: 'N1' }), // still DISPUTED
      reportCmd('R1', 2, 'DELIVERY', 'receiver', 7, { needId: 'N1' }) // still DISPUTED
    );
    expect(s.handovers['R1#2'].status).toBe('DISPUTED');
    expect(s.handovers['R1#2'].history.map((x) => `${x.side}:${x.qty}`)).toEqual(['giver:10', 'receiver:8']); // in the order they were replaced
    s = applyAll(s, reportCmd('R1', 2, 'DELIVERY', 'giver', 7, { needId: 'N1' }));
    expect(s.handovers['R1#2'].status).toBe('CONFIRMED');
    expect(s.runs.R1).toMatchObject({ carried: 13, delivered: 7 });
  });

  it('delivering to a different request of the same item type adjusts BOTH requests correctly', () => {
    // Run heads to N1 (needs 20) but 8 are handed to Shelter B's blanket request N2 (needs 15).
    const s = applyAll(
      carrying(),
      ...bothReport('R1', 2, 'DELIVERY', 8, { needId: 'N2' })
    );
    expect(s.needs.N1).toMatchObject({ requested: 20, delivered: 0, incoming: 12, openNeed: 8 }); // 8 no longer expected
    expect(s.needs.N2).toMatchObject({ requested: 15, delivered: 8, incoming: 0, openNeed: 7 });
    expect(checkInvariants(s)).toEqual([]);
  });

  it('refuses a delivery for a request of the other item type', () => {
    const r = apply(carrying(), reportCmd('R1', 2, 'DELIVERY', 'giver', 5, { needId: 'N3' }));
    expect(r).toMatchObject({ ok: false, status: 409, code: 'ITEM_MISMATCH' });
  });

  it('requires needId for deliveries, forbids it for pickups and returns, and checks it exists', () => {
    expect(apply(carrying(), reportCmd('R1', 2, 'DELIVERY', 'giver', 5))).toMatchObject({ status: 400 });
    expect(apply(carrying(), reportCmd('R1', 2, 'DELIVERY', 'giver', 5, { needId: 'N9' }))).toMatchObject({ status: 404 });
    expect(apply(claimed(), reportCmd('R1', 1, 'PICKUP', 'giver', 5, { needId: 'N1' }))).toMatchObject({ status: 400 });
    expect(apply(carrying(), reportCmd('R1', 2, 'RETURN', 'giver', 5, { needId: 'N1' }))).toMatchObject({ status: 400 });
  });

  it('cannot deliver more than is carried: equal counts of 25 with 20 carried are DISPUTED', () => {
    const r = expectOk(
      applyAll(carrying(), reportCmd('R1', 2, 'DELIVERY', 'giver', 25, { needId: 'N1' })),
      reportCmd('R1', 2, 'DELIVERY', 'receiver', 25, { needId: 'N1' })
    );
    expect(r.response).toMatchObject({ status: 'DISPUTED', reason: 'QTY_EXCEEDS_LEDGER' });
    expect(r.state.runs.R1).toMatchObject({ carried: 20, delivered: 0 });
  });

  it('delivering everything leaves the run CARRYING with nothing carried (closing comes in Chunk 1E)', () => {
    const s = applyAll(carrying(), ...bothReport('R1', 2, 'DELIVERY', 20, { needId: 'N1' }));
    expect(s.runs.R1).toMatchObject({ carried: 0, delivered: 20, state: 'CARRYING' });
    expect(s.needs.N1).toMatchObject({ delivered: 20, incoming: 0, openNeed: 0 });
    expect(checkInvariants(s)).toEqual([]);
  });
});

describe('return', () => {
  it('a confirmed return puts items back at the source point and frees the shelter request', () => {
    const s = applyAll(carrying(), ...bothReport('R1', 2, 'DELIVERY', 8, { needId: 'N1' }), ...bothReport('R1', 3, 'RETURN', 12));
    expect(stockOf(s)).toMatchObject({ available: 12, carried: 0, delivered: 8, received: 20 });
    expect(s.runs.R1).toMatchObject({ carried: 0, delivered: 8, returned: 12 });
    expect(s.needs.N1).toMatchObject({ delivered: 8, incoming: 0, openNeed: 12 }); // 12 are still wanted
    expect(checkInvariants(s)).toEqual([]);
  });

  it('returned items can be claimed again by someone else', () => {
    const s = applyAll(carrying(), ...bothReport('R1', 2, 'RETURN', 20));
    expect(apply(s, claimCmd('R2', 'V2', 'N1', 'P1', 20)).ok).toBe(true);
  });
});

describe('withdrawing, zero counts and repeated taps', () => {
  it('a reporter can withdraw to 0 before the other side answers; the old count stays in history', () => {
    const r = expectOk(applyAll(claimed(), reportCmd('R1', 1, 'PICKUP', 'giver', 8)), reportCmd('R1', 1, 'PICKUP', 'giver', 0));
    expect(r.response).toMatchObject({ status: 'WAITING', giverQty: 0 });
    expect(r.state.handovers['R1#1'].history).toMatchObject([{ side: 'giver', qty: 8 }]);
  });

  it('if both report 0 the handover confirms with zero movement and the number is used up', () => {
    const before = claimed();
    const s = applyAll(before, ...bothReport('R1', 1, 'PICKUP', 0));
    expect(s.handovers['R1#1']).toMatchObject({ status: 'CONFIRMED', confirmedQty: 0 });
    expect(s.runs.R1).toMatchObject({ reserved: 20, carried: 0, openHandoverNo: null, nextHandoverNo: 2, state: 'CLAIMED' });
    expect(stockOf(s)).toMatchObject({ reserved: 20, carried: 0 });
  });

  it('the same number again (a double tap) does nothing and creates no history', () => {
    const s = applyAll(claimed(), reportCmd('R1', 1, 'PICKUP', 'giver', 10));
    const r = expectOk(s, reportCmd('R1', 1, 'PICKUP', 'giver', 10));
    expect(r.touched).toEqual({});
    expect(r.state).toEqual(s);
    expect(r.response.status).toBe('WAITING');
    expect(r.state.handovers['R1#1'].history).toEqual([]);
  });
});

describe('handover numbers', () => {
  it('a finished handover number is refused with HANDOVER_CLOSED (a late double tap cannot restart it)', () => {
    const s = applyAll(claimed(), ...bothReport('R1', 1, 'PICKUP', 20));
    expect(apply(s, reportCmd('R1', 1, 'PICKUP', 'giver', 20))).toMatchObject({ ok: false, status: 409, code: 'HANDOVER_CLOSED' });
  });

  it('while handover 1 is open, number 2 is refused with HANDOVER_OPEN', () => {
    const s = applyAll(claimed(), reportCmd('R1', 1, 'PICKUP', 'giver', 20));
    expect(apply(s, reportCmd('R1', 2, 'PICKUP', 'giver', 5))).toMatchObject({ ok: false, status: 409, code: 'HANDOVER_OPEN' });
  });

  it('skipping ahead when none is open is a 400, and number 0 is a 400', () => {
    expect(apply(claimed(), reportCmd('R1', 3, 'PICKUP', 'giver', 5))).toMatchObject({ ok: false, status: 400 });
    expect(apply(claimed(), reportCmd('R1', 0, 'PICKUP', 'giver', 5))).toMatchObject({ ok: false, status: 400 });
  });

  it('a report that describes a different handover than the open one is refused', () => {
    const s = applyAll(carrying(), reportCmd('R1', 2, 'DELIVERY', 'giver', 8, { needId: 'N1' }));
    expect(apply(s, reportCmd('R1', 2, 'RETURN', 'receiver', 8))).toMatchObject({ ok: false, code: 'HANDOVER_MISMATCH' });
    expect(apply(s, reportCmd('R1', 2, 'DELIVERY', 'receiver', 8, { needId: 'N2' }))).toMatchObject({ ok: false, code: 'HANDOVER_MISMATCH' });
  });

  it('only one handover is open per run, so release is refused while one is open and works after it settles', () => {
    const s = applyAll(claimed(), reportCmd('R1', 1, 'PICKUP', 'giver', 8));
    expect(apply(s, releaseCmd('R1', 5))).toMatchObject({ ok: false, code: 'HANDOVER_OPEN' });
    const settled = applyAll(s, reportCmd('R1', 1, 'PICKUP', 'receiver', 8));
    expect(apply(settled, releaseCmd('R1', 12)).ok).toBe(true);
    expect(apply(settled, releaseCmd('R1', 13))).toMatchObject({ code: 'QTY_EXCEEDS_RESERVED' });
  });
});

describe('stale instructions are recorded, never rejected', () => {
  it('a report from an old instruction is kept, marked stale, and the response says what is current', () => {
    const s = structuredClone(carrying());
    s.runs.R1.instructionVersion = 2; // Chunk 1E will raise this when a need changes; here we set it by hand
    s.runs.R1.ackedVersion = 1;
    const withShelter = applyAll(s, reportCmd('R1', 2, 'DELIVERY', 'receiver', 8, { needId: 'N1', seenVersion: 2 }));
    const r = expectOk(withShelter, reportCmd('R1', 2, 'DELIVERY', 'giver', 10, { needId: 'N1', seenVersion: 1 }));
    expect(r.response).toEqual({
      status: 'DISPUTED',
      handoverNo: 2,
      giverQty: 10,
      receiverQty: 8,
      confirmedQty: null,
      reason: 'QTY_DIFFERENT',
      staleInstruction: true,
      currentVersion: 2,
    });
    expect(r.state.handovers['R1#2'].giverReport).toMatchObject({ qty: 10, seenVersion: 1, stale: true });
    expect(r.state.handovers['R1#2'].receiverReport.stale).toBe(false);
    expect(r.state.runs.R1.carried).toBe(20);
  });

  it('a report claiming a newer version than exists is a 400', () => {
    expect(apply(claimed(), reportCmd('R1', 1, 'PICKUP', 'giver', 5, { seenVersion: 2 }))).toMatchObject({ status: 400 });
  });
});

describe('finished runs', () => {
  it('a report on a cancelled run is flagged, moves nothing and is not an error', () => {
    const cancelled = applyAll(claimed(), releaseCmd('R1', 20));
    const r = expectOk(cancelled, reportCmd('R1', 1, 'PICKUP', 'giver', 20));
    expect(r.flags).toEqual(['RUN_CLOSED']);
    expect(r.touched).toEqual({});
    expect(r.state).toBe(cancelled);
    expect(r.response.status).toBe('IGNORED_RUN_CLOSED');
  });
});

describe('bad input and unknown things', () => {
  it.each([
    ['negative count', { qty: -1 }],
    ['fractional count', { qty: 1.5 }],
    ['text count', { qty: '5' }],
    ['huge count', { qty: 10001 }],
    ['bad side', { side: 'volunteer' }],
    ['bad type', { handoverType: 'THEFT' }],
    ['bad number', { handoverNo: 'one' }],
    ['bad seenVersion', { seenVersion: 0 }],
  ])('refuses %s with 400', (_name, patch) => {
    const r = apply(claimed(), { ...reportCmd('R1', 1, 'PICKUP', 'giver', 5), ...patch });
    expect(r).toMatchObject({ ok: false, status: 400, code: 'BAD_INPUT' });
  });

  it('refuses an unknown run with 404', () => {
    expect(apply(claimed(), reportCmd('R9', 1, 'PICKUP', 'giver', 5))).toMatchObject({ status: 404 });
  });
});

describe('concurrency and purity', () => {
  it('two people opening the same handover from the same snapshot collide on the same items (the store lets one save)', () => {
    const snapshot = deepFreeze(claimed());
    const a = expectOk(snapshot, reportCmd('R1', 1, 'PICKUP', 'giver', 20));
    const b = expectOk(snapshot, reportCmd('R1', 1, 'PICKUP', 'receiver', 20));
    expect(a.touched['HANDOVER#R1#1']).toBe(1); // both want to CREATE it: the database says "must not exist yet"
    expect(b.touched['HANDOVER#R1#1']).toBe(1);
    expect(a.touched['RUN#R1']).toBe(snapshot.runs.R1.version + 1); // and both rewrite the run from the same version
    expect(b.touched['RUN#R1']).toBe(a.touched['RUN#R1']);
  });

  it('two reports on an open handover from the same snapshot both want the same handover version', () => {
    const snapshot = deepFreeze(applyAll(carrying(), reportCmd('R1', 2, 'DELIVERY', 'giver', 8, { needId: 'N1' })));
    const a = expectOk(snapshot, reportCmd('R1', 2, 'DELIVERY', 'receiver', 8, { needId: 'N1' }));
    const b = expectOk(snapshot, reportCmd('R1', 2, 'DELIVERY', 'giver', 0, { needId: 'N1' }));
    expect(a.touched['HANDOVER#R1#2']).toBe(snapshot.handovers['R1#2'].version + 1);
    expect(b.touched['HANDOVER#R1#2']).toBe(a.touched['HANDOVER#R1#2']);
  });

  it('settling a handover reports every item it changed, and leaves unrelated items alone', () => {
    const s = applyAll(makeState(), intake('P1', 'BLANKET', 20), intake('P2', 'BLANKET', 20), claimCmd('R1', 'V1', 'N1', 'P1', 20), reportCmd('R1', 1, 'PICKUP', 'giver', 20));
    const r = expectOk(s, reportCmd('R1', 1, 'PICKUP', 'receiver', 20));
    expect(Object.keys(r.touched).sort()).toEqual(['HANDOVER#R1#1', 'RUN#R1', 'STOCK#P1#BLANKET']);
    expect(r.state.stock['P2#BLANKET'].version).toBe(1);
  });

  it('never changes the state it is given', () => {
    const before = deepFreeze(carrying());
    expect(() => apply(before, reportCmd('R1', 2, 'DELIVERY', 'giver', 8, { needId: 'N1' }))).not.toThrow();
    expect(() => apply(before, reportCmd('R1', 2, 'DELIVERY', 'giver', 8, { needId: 'N9' }))).not.toThrow();
  });

  it('works for jackets and for the second collection point', () => {
    let s = applyAll(makeState(), intake('P2', 'JACKET', 10), claimCmd('R7', 'V2', 'N4', 'P2', 10));
    s = applyAll(s, ...bothReport('R7', 1, 'PICKUP', 10), ...bothReport('R7', 2, 'DELIVERY', 6, { needId: 'N4' }), ...bothReport('R7', 3, 'RETURN', 4));
    expect(s.stock['P2#JACKET']).toMatchObject({ received: 10, available: 4, delivered: 6, carried: 0 });
    expect(s.needs.N4).toMatchObject({ delivered: 6, openNeed: 4, incoming: 0 });
    expect(checkInvariants(s)).toEqual([]);
  });
});

describe('invariants hold after every step of the failed-delivery recovery (as far as Chunk 1D goes)', () => {
  it('claim 20, pick up 20, shelter says 8, volunteer says 10, recount, deliver 8, 12 remain carried', () => {
    const steps = [
      intake('P1', 'BLANKET', 20),
      claimCmd('R1', 'V1', 'N1', 'P1', 20),
      reportCmd('R1', 1, 'PICKUP', 'giver', 20),
      reportCmd('R1', 1, 'PICKUP', 'receiver', 20),
      reportCmd('R1', 2, 'DELIVERY', 'receiver', 8, { needId: 'N1' }),
      reportCmd('R1', 2, 'DELIVERY', 'giver', 10, { needId: 'N1' }),
      reportCmd('R1', 2, 'DELIVERY', 'giver', 8, { needId: 'N1' }),
    ];
    let s = makeState();
    for (const step of steps) {
      s = expectOk(s, step).state;
      expect(checkInvariants(s)).toEqual([]);
    }
    expect(s.runs.R1).toMatchObject({ carried: 12, delivered: 8, openHandoverNo: null });
  });
});

