import { describe, it, expect } from 'vitest';
import { apply } from '../src/rules/apply.js';
import { checkInvariants } from '../src/rules/invariants.js';
import { makeState, deepFreeze, applyAll, intake, claimCmd, reportCmd, bothReport } from './fixtures.js';

// 20 blankets claimed by Asha for Shelter A; all 20 picked up. Delivery handover number is 2.
const carrying = () =>
  applyAll(makeState(), intake('P1', 'BLANKET', 20), claimCmd('R1', 'V1', 'N1', 'P1', 20), ...bothReport('R1', 1, 'PICKUP', 20));
const deliver = (side, qty, extra = {}) => reportCmd('R1', 2, 'DELIVERY', side, qty, { needId: 'N1', ...extra });
const ok = (state, command) => {
  const r = apply(state, command);
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r;
};
const handover = (state) => state.handovers['R1#2'];

describe('correcting a report while the handover is WAITING', () => {
  it('lets the reporter change to a different non-zero number; the old one goes to history', () => {
    const s = applyAll(carrying(), deliver('giver', 10));
    const r = ok(s, deliver('giver', 8));
    expect(r.response).toMatchObject({ status: 'WAITING', giverQty: 8, receiverQty: null });
    expect(handover(r.state).giverReport.qty).toBe(8);
    expect(handover(r.state).history).toMatchObject([{ side: 'giver', qty: 10 }]);
    // Nothing moved.
    expect(r.state.runs.R1).toMatchObject({ carried: 20, delivered: 0, openHandoverNo: 2 });
    expect(checkInvariants(r.state)).toEqual([]);
  });

  it('raises the handover version on every correction, but touches nothing else', () => {
    const s = applyAll(carrying(), deliver('giver', 10));
    const v = handover(s).version;
    const r = ok(s, deliver('giver', 8));
    expect(r.touched).toEqual({ 'HANDOVER#R1#2': v + 1 });
    const r2 = ok(r.state, deliver('giver', 9));
    expect(r2.touched).toEqual({ 'HANDOVER#R1#2': v + 2 });
    expect(r2.state.runs.R1.version).toBe(s.runs.R1.version); // the run is untouched by a correction
  });

  it('keeps every earlier report, in the order they were replaced, over several corrections', () => {
    const s = applyAll(carrying(), deliver('giver', 10), deliver('giver', 9), deliver('giver', 0), deliver('giver', 12));
    expect(handover(s).history.map((x) => x.qty)).toEqual([10, 9, 0]);
    expect(handover(s).giverReport.qty).toBe(12);
    expect(handover(s).status).toBe('WAITING');
  });

  it('a corrected count can then match the other side and confirm', () => {
    const s = applyAll(carrying(), deliver('giver', 10), deliver('giver', 8));
    const r = ok(s, deliver('receiver', 8));
    expect(r.response).toMatchObject({ status: 'CONFIRMED', confirmedQty: 8 });
    expect(r.state.runs.R1).toMatchObject({ carried: 12, delivered: 8, openHandoverNo: null });
    expect(handover(r.state).history).toMatchObject([{ side: 'giver', qty: 10 }]);
    expect(checkInvariants(r.state)).toEqual([]);
  });

  it('a corrected count that still differs from the other side leads to DISPUTED, nothing moving', () => {
    const s = applyAll(carrying(), deliver('giver', 10), deliver('giver', 9));
    const r = ok(s, deliver('receiver', 8));
    expect(r.response).toMatchObject({ status: 'DISPUTED', giverQty: 9, receiverQty: 8 });
    expect(r.state.runs.R1).toMatchObject({ carried: 20, delivered: 0 });
  });

  it('the receiver can correct before the giver answers too', () => {
    const s = applyAll(carrying(), deliver('receiver', 6), deliver('receiver', 8));
    expect(handover(s).receiverReport.qty).toBe(8);
    expect(handover(s).history).toMatchObject([{ side: 'receiver', qty: 6 }]);
    expect(ok(s, deliver('giver', 8)).response.status).toBe('CONFIRMED');
  });

  it('a correction can be marked stale independently of the first report', () => {
    const s0 = structuredClone(carrying());
    s0.runs.R1.instructionVersion = 2; // set by hand; Chunk 1E will raise it when a need changes
    const s = applyAll(s0, deliver('giver', 10, { seenVersion: 1 }));
    const r = ok(s, deliver('giver', 8, { seenVersion: 2 }));
    expect(r.response.staleInstruction).toBe(false);
    expect(handover(r.state).giverReport.stale).toBe(false);
    expect(handover(r.state).history[0]).toMatchObject({ qty: 10, stale: true });
  });

  it('works for pickups and returns as well', () => {
    const p = applyAll(
      applyAll(makeState(), intake('P1', 'BLANKET', 20), claimCmd('R1', 'V1', 'N1', 'P1', 20)),
      reportCmd('R1', 1, 'PICKUP', 'receiver', 15),
      reportCmd('R1', 1, 'PICKUP', 'receiver', 20),
      reportCmd('R1', 1, 'PICKUP', 'giver', 20)
    );
    expect(p.runs.R1).toMatchObject({ carried: 20, reserved: 0 });
    const ret = applyAll(carrying(), reportCmd('R1', 2, 'RETURN', 'giver', 5), reportCmd('R1', 2, 'RETURN', 'giver', 7), reportCmd('R1', 2, 'RETURN', 'receiver', 7));
    expect(ret.runs.R1).toMatchObject({ carried: 13, returned: 7 });
    expect(checkInvariants(ret)).toEqual([]);
  });
});

describe('duplicate reports', () => {
  it('the same count from the same side again changes nothing: no version bump, no history', () => {
    const s = applyAll(carrying(), deliver('giver', 10));
    const r = ok(s, deliver('giver', 10));
    expect(r.touched).toEqual({});
    expect(r.state).toEqual(s);
    expect(handover(r.state).history).toEqual([]);
  });

  it('a duplicate of an earlier, already-corrected number is a normal correction, not a no-op', () => {
    const s = applyAll(carrying(), deliver('giver', 10), deliver('giver', 8));
    const r = ok(s, deliver('giver', 10));
    expect(handover(r.state).giverReport.qty).toBe(10);
    expect(handover(r.state).history.map((x) => x.qty)).toEqual([10, 8]);
  });

  it('a repeated report while DISPUTED with the same count is a no-op', () => {
    const s = applyAll(carrying(), deliver('giver', 10), deliver('receiver', 8));
    const r = ok(s, deliver('giver', 10));
    expect(r.touched).toEqual({});
    expect(r.response.status).toBe('DISPUTED');
  });

  it('a repeated opening report from the same side (double tap) does not start a second handover', () => {
    const s = applyAll(carrying(), deliver('giver', 10));
    const r = ok(s, deliver('giver', 10));
    expect(Object.keys(r.state.handovers)).toEqual(['R1#1', 'R1#2']);
    expect(r.state.runs.R1.nextHandoverNo).toBe(3);
  });
});

describe('confirmed handovers are immutable', () => {
  const confirmed = () => applyAll(carrying(), deliver('giver', 8), deliver('receiver', 8));

  it.each([
    ['the same count', 'giver', 8],
    ['a different count', 'giver', 10],
    ['a withdrawal to 0', 'receiver', 0],
    ['a correction by the receiver', 'receiver', 7],
  ])('refuses %s after confirmation with HANDOVER_CLOSED and changes nothing', (_name, side, qty) => {
    const before = deepFreeze(confirmed());
    const r = apply(before, deliver(side, qty));
    expect(r).toMatchObject({ ok: false, status: 409, code: 'HANDOVER_CLOSED' });
    expect(before.runs.R1).toMatchObject({ carried: 12, delivered: 8 });
    expect(handover(before).status).toBe('CONFIRMED');
    expect(handover(before).confirmedQty).toBe(8);
  });

  it('a confirmed handover keeps its reports and history exactly as they were', () => {
    const s = applyAll(carrying(), deliver('giver', 10), deliver('giver', 8), deliver('receiver', 8));
    const snapshot = structuredClone(handover(s));
    apply(s, deliver('giver', 99)); // refused
    expect(handover(s)).toEqual(snapshot);
  });

  it('after confirmation the next report must use the next number (3) and opens a new handover', () => {
    const s = confirmed();
    expect(apply(s, deliver('giver', 5, {}))).toMatchObject({ code: 'HANDOVER_CLOSED' });
    const r = ok(s, reportCmd('R1', 3, 'DELIVERY', 'giver', 5, { needId: 'N1' }));
    expect(r.state.runs.R1.openHandoverNo).toBe(3);
    expect(handover(r.state).status).toBe('CONFIRMED');
  });
});

describe('competing reports from the same snapshot (what the Chunk 2A store has to resolve)', () => {
  // Giver reported 10 earlier and the handover is WAITING. At the same moment:
  //   A: the receiver reports 10  (would CONFIRM)
  //   B: the giver corrects to 8  (a correction)
  // Both read the same stored version, so both want to save "handover version + 1". The database lets one save.
  const snapshot = () => deepFreeze(applyAll(carrying(), deliver('giver', 10)));

  it('both compute from the same version, so they collide on the same item', () => {
    const snap = snapshot();
    const a = ok(snap, deliver('receiver', 10));
    const b = ok(snap, deliver('giver', 8));
    expect(a.response.status).toBe('CONFIRMED');
    expect(b.response.status).toBe('WAITING');
    expect(a.touched['HANDOVER#R1#2']).toBe(handover(snap).version + 1);
    expect(b.touched['HANDOVER#R1#2']).toBe(a.touched['HANDOVER#R1#2']);
    // The confirmation also rewrites the run and stock, so it conflicts with other work on them as well.
    expect(a.touched['RUN#R1']).toBeDefined();
    expect(b.touched['RUN#R1']).toBeUndefined();
  });

  it('if the CONFIRMATION saves first, the loser re-reads and its correction is refused: 10 delivered, immutable', () => {
    const snap = snapshot();
    const winner = ok(snap, deliver('receiver', 10));
    const loser = apply(winner.state, deliver('giver', 8)); // the loser re-reads the new state and retries
    expect(loser).toMatchObject({ ok: false, status: 409, code: 'HANDOVER_CLOSED' });
    expect(winner.state.runs.R1).toMatchObject({ carried: 10, delivered: 10 });
    expect(checkInvariants(winner.state)).toEqual([]);
  });

  it('if the CORRECTION saves first, the loser re-reads and its report becomes a DISPUTE: nothing moves', () => {
    const snap = snapshot();
    const winner = ok(snap, deliver('giver', 8));
    const loser = ok(winner.state, deliver('receiver', 10)); // re-read: giver says 8 now
    expect(loser.response).toMatchObject({ status: 'DISPUTED', giverQty: 8, receiverQty: 10 });
    expect(loser.state.runs.R1).toMatchObject({ carried: 20, delivered: 0 });
    expect(checkInvariants(loser.state)).toEqual([]);
  });

  it('either order, the invariants hold and no item is created or lost', () => {
    const snap = snapshot();
    for (const [first, second] of [
      [deliver('receiver', 10), deliver('giver', 8)],
      [deliver('giver', 8), deliver('receiver', 10)],
    ]) {
      let s = ok(snap, first).state;
      const r = apply(s, second);
      if (r.ok) s = r.state;
      expect(checkInvariants(s)).toEqual([]);
      const stock = s.stock['P1#BLANKET'];
      expect(stock.available + stock.reserved + stock.carried + stock.delivered).toBe(stock.received);
    }
  });

  it('two receivers-side corrections racing: both want the same version, the loser re-reads and corrects again', () => {
    const snap = deepFreeze(applyAll(carrying(), deliver('receiver', 5)));
    const a = ok(snap, deliver('receiver', 6));
    const b = ok(snap, deliver('receiver', 7));
    expect(a.touched['HANDOVER#R1#2']).toBe(b.touched['HANDOVER#R1#2']);
    const retried = ok(a.state, deliver('receiver', 7)); // the loser's retry after re-reading
    expect(handover(retried.state).history.map((x) => x.qty)).toEqual([5, 6]);
    expect(handover(retried.state).receiverReport.qty).toBe(7);
  });
});
