import { describe, it, expect } from 'vitest';
import { apply } from '../src/rules/apply.js';
import { checkInvariants } from '../src/rules/invariants.js';
import { makeState, deepFreeze, applyAll, intake, claimCmd, releaseCmd } from './fixtures.js';

const withStock = (...extra) => applyAll(makeState(), intake('P1', 'BLANKET', 20), ...extra);

describe('intake', () => {
  it('adds received and available at that point and item only', () => {
    const r = apply(makeState(), intake('P1', 'BLANKET', 20));
    expect(r.ok).toBe(true);
    expect(r.state.stock['P1#BLANKET']).toMatchObject({ received: 20, available: 20, reserved: 0, carried: 0, delivered: 0 });
    expect(Object.keys(r.state.stock)).toEqual(['P1#BLANKET']);
  });

  it('adds to an existing line and raises its version', () => {
    const s = applyAll(makeState(), intake('P1', 'BLANKET', 20), intake('P1', 'BLANKET', 5));
    expect(s.stock['P1#BLANKET']).toMatchObject({ received: 25, available: 25, version: 2 });
  });

  it('keeps blankets, jackets and both points separate', () => {
    const s = applyAll(makeState(), intake('P1', 'BLANKET', 20), intake('P1', 'JACKET', 7), intake('P2', 'BLANKET', 3));
    expect(s.stock['P1#BLANKET'].available).toBe(20);
    expect(s.stock['P1#JACKET'].available).toBe(7);
    expect(s.stock['P2#BLANKET'].available).toBe(3);
    expect(s.stock['P2#JACKET']).toBeUndefined();
  });

  it.each([0, -1, 1.5, '5', null, undefined, 10001, NaN])('refuses qty %s', (qty) => {
    const r = apply(makeState(), intake('P1', 'BLANKET', qty));
    expect(r).toMatchObject({ ok: false, status: 400, code: 'BAD_INPUT' });
  });

  it('refuses unknown item types and unknown points', () => {
    expect(apply(makeState(), intake('P1', 'SOCKS', 5))).toMatchObject({ ok: false, status: 400 });
    expect(apply(makeState(), intake('P9', 'BLANKET', 5))).toMatchObject({ ok: false, status: 404 });
  });
});

describe('claim', () => {
  it('moves available to reserved, updates the request and creates a run', () => {
    const before = withStock();
    const r = apply(before, claimCmd('R1', 'V1', 'N1', 'P1', 20));
    expect(r.ok).toBe(true);
    expect(r.state.stock['P1#BLANKET']).toMatchObject({ available: 0, reserved: 20, received: 20 });
    expect(r.state.needs.N1).toMatchObject({ requested: 20, incoming: 20, openNeed: 0 });
    expect(r.state.runs.R1).toMatchObject({
      volunteerId: 'V1',
      sourcePointId: 'P1',
      itemType: 'BLANKET',
      destination: 'N1',
      claimed: 20,
      reserved: 20,
      carried: 0,
      state: 'CLAIMED',
      instructionVersion: 1,
      openHandoverNo: null,
    });
    expect(checkInvariants(r.state)).toEqual([]);
  });

  it('allows a partial claim and leaves the rest claimable', () => {
    const s = withStock(claimCmd('R1', 'V1', 'N1', 'P1', 8));
    expect(s.stock['P1#BLANKET']).toMatchObject({ available: 12, reserved: 8 });
    expect(s.needs.N1).toMatchObject({ incoming: 8, openNeed: 12 });
    const second = apply(s, claimCmd('R2', 'V2', 'N1', 'P1', 12));
    expect(second.ok).toBe(true);
    expect(second.state.needs.N1.openNeed).toBe(0);
  });

  it('refuses over-claiming stock, with a plain-English message, and changes nothing', () => {
    const before = deepFreeze(withStock());
    const r = apply(before, claimCmd('R1', 'V1', 'N1', 'P1', 21));
    expect(r).toMatchObject({ ok: false, status: 409, code: 'INSUFFICIENT_STOCK' });
    expect(r.message).toBe('Only 20 blankets available at North Hub; you asked for 21.');
  });

  it('refuses claiming more than the shelter still needs, even when stock is plentiful', () => {
    const s = applyAll(makeState(), intake('P2', 'BLANKET', 50));
    const r = apply(s, claimCmd('R1', 'V1', 'N2', 'P2', 16)); // N2 needs only 15
    expect(r).toMatchObject({ ok: false, status: 409, code: 'NEED_TOO_LOW' });
    expect(r.message).toBe('Shelter B still needs only 15 blankets; you asked for 16.');
  });

  it('treats a point with no stock record as zero available', () => {
    const r = apply(makeState(), claimCmd('R1', 'V1', 'N1', 'P1', 1));
    expect(r).toMatchObject({ ok: false, code: 'INSUFFICIENT_STOCK' });
  });

  it('a jacket request cannot draw down blanket stock', () => {
    const s = withStock(); // 20 blankets at P1, no jackets
    const r = apply(s, claimCmd('R1', 'V1', 'N3', 'P1', 5)); // N3 is a JACKET request
    expect(r).toMatchObject({ ok: false, code: 'INSUFFICIENT_STOCK' });
    expect(r.message).toContain('jackets');
  });

  it('works for jackets, and the other point is untouched', () => {
    const s = applyAll(makeState(), intake('P1', 'BLANKET', 20), intake('P2', 'JACKET', 10), claimCmd('R1', 'V2', 'N4', 'P2', 10));
    expect(s.stock['P2#JACKET']).toMatchObject({ available: 0, reserved: 10 });
    expect(s.stock['P1#BLANKET']).toMatchObject({ available: 20, reserved: 0, version: 1 });
    expect(s.runs.R1.itemType).toBe('JACKET');
  });

  it('refuses unknown request, point or volunteer, bad input and a reused run id', () => {
    const s = withStock(claimCmd('R1', 'V1', 'N1', 'P1', 5));
    expect(apply(s, claimCmd('R2', 'V1', 'N9', 'P1', 1))).toMatchObject({ status: 404 });
    expect(apply(s, claimCmd('R2', 'V1', 'N1', 'P9', 1))).toMatchObject({ status: 404 });
    expect(apply(s, claimCmd('R2', 'V9', 'N1', 'P1', 1))).toMatchObject({ status: 404 });
    expect(apply(s, claimCmd('R2', 'V1', 'N1', 'P1', 0))).toMatchObject({ status: 400 });
    expect(apply(s, claimCmd('', 'V1', 'N1', 'P1', 1))).toMatchObject({ status: 400 });
    expect(apply(s, claimCmd('R1', 'V1', 'N1', 'P1', 1))).toMatchObject({ status: 409, code: 'DUPLICATE_RUN' });
  });

  it('never changes the state it is given', () => {
    const before = deepFreeze(withStock());
    expect(() => apply(before, claimCmd('R1', 'V1', 'N1', 'P1', 5))).not.toThrow();
    expect(() => apply(before, claimCmd('R1', 'V1', 'N1', 'P1', 99))).not.toThrow();
  });
});

describe('two volunteers, the last 20 items', () => {
  it('the second claim is refused once it re-reads the state', () => {
    const start = withStock();
    const first = apply(start, claimCmd('R1', 'V1', 'N1', 'P1', 20));
    expect(first.ok).toBe(true);
    // The loser re-reads the state (which now includes the winner's claim) and tries again.
    const second = apply(first.state, claimCmd('R2', 'V2', 'N1', 'P1', 20));
    expect(second).toMatchObject({ ok: false, code: 'INSUFFICIENT_STOCK' });
    expect(first.state.stock['P1#BLANKET'].reserved).toBe(20);
  });

  it('if both start from the SAME snapshot, both want the same item version: the store must let only one save', () => {
    const snapshot = deepFreeze(withStock());
    const a = apply(snapshot, claimCmd('R1', 'V1', 'N1', 'P1', 20));
    const b = apply(snapshot, claimCmd('R2', 'V2', 'N1', 'P1', 20));
    // The rules alone cannot see each other, so both look fine...
    expect(a.ok && b.ok).toBe(true);
    // ...but both rewrite the same stock line and need from the same old version. In Chunk 2A the database
    // saves each with "version must still be N". The first save succeeds; the second fails and re-reads.
    expect(a.touched['STOCK#P1#BLANKET']).toBe(snapshot.stock['P1#BLANKET'].version + 1);
    expect(b.touched['STOCK#P1#BLANKET']).toBe(a.touched['STOCK#P1#BLANKET']);
    expect(a.touched['NEED#N1']).toBe(b.touched['NEED#N1']);
  });

  it('reports which items changed, with new versions, and leaves other items alone', () => {
    const s = applyAll(makeState(), intake('P1', 'BLANKET', 20), intake('P2', 'BLANKET', 20));
    const r = apply(s, claimCmd('R1', 'V1', 'N1', 'P1', 5));
    expect(Object.keys(r.touched).sort()).toEqual(['NEED#N1', 'RUN#R1', 'STOCK#P1#BLANKET']);
    expect(r.state.stock['P2#BLANKET'].version).toBe(1);
    expect(r.state.needs.N2.version).toBe(1);
  });
});

describe('release', () => {
  it('returns part of a reservation to available and restores the request', () => {
    const s = withStock(claimCmd('R1', 'V1', 'N1', 'P1', 20), releaseCmd('R1', 5));
    expect(s.stock['P1#BLANKET']).toMatchObject({ available: 5, reserved: 15 });
    expect(s.needs.N1).toMatchObject({ incoming: 15, openNeed: 5 });
    expect(s.runs.R1).toMatchObject({ reserved: 15, released: 5, state: 'CLAIMED' });
  });

  it('cancels the run when everything is released', () => {
    const s = withStock(claimCmd('R1', 'V1', 'N1', 'P1', 20), releaseCmd('R1', 20));
    expect(s.runs.R1).toMatchObject({ reserved: 0, released: 20, state: 'CANCELLED' });
    expect(s.stock['P1#BLANKET']).toMatchObject({ available: 20, reserved: 0 });
    expect(s.needs.N1).toMatchObject({ incoming: 0, openNeed: 20 });
  });

  it('lets someone else claim the released items', () => {
    const s = withStock(claimCmd('R1', 'V1', 'N1', 'P1', 20), releaseCmd('R1', 20));
    expect(apply(s, claimCmd('R2', 'V2', 'N1', 'P1', 20)).ok).toBe(true);
  });

  it('refuses releasing more than is reserved', () => {
    const s = withStock(claimCmd('R1', 'V1', 'N1', 'P1', 10));
    expect(apply(s, releaseCmd('R1', 11))).toMatchObject({ ok: false, status: 409, code: 'QTY_EXCEEDS_RESERVED' });
  });

  it('refuses releasing from a cancelled run', () => {
    const s = withStock(claimCmd('R1', 'V1', 'N1', 'P1', 10), releaseCmd('R1', 10));
    expect(apply(s, releaseCmd('R1', 1))).toMatchObject({ ok: false, code: 'RUN_NOT_ACTIVE' });
  });

  it('refuses while a handover is open', () => {
    const s = structuredClone(withStock(claimCmd('R1', 'V1', 'N1', 'P1', 10)));
    s.runs.R1.openHandoverNo = 1; // Chunk 1D will create real handovers; this simulates one being open
    expect(apply(s, releaseCmd('R1', 1))).toMatchObject({ ok: false, code: 'HANDOVER_OPEN' });
  });

  it('refuses unknown runs and bad input', () => {
    const s = withStock();
    expect(apply(s, releaseCmd('R9', 1))).toMatchObject({ status: 404 });
    expect(apply(s, releaseCmd('R1', 0))).toMatchObject({ status: 400 });
    expect(apply(s, { type: 'DANCE' })).toMatchObject({ status: 400, code: 'BAD_INPUT' });
  });
});

describe('invariants hold after every step of a mixed scenario', () => {
  it('intake, claims at both points, partial claims, releases', () => {
    const commands = [
      intake('P1', 'BLANKET', 20),
      intake('P1', 'JACKET', 12),
      intake('P2', 'BLANKET', 30),
      intake('P2', 'JACKET', 9),
      claimCmd('R1', 'V1', 'N1', 'P1', 20),
      claimCmd('R2', 'V2', 'N2', 'P2', 15),
      claimCmd('R3', 'V1', 'N3', 'P1', 4),
      claimCmd('R4', 'V2', 'N4', 'P2', 9),
      releaseCmd('R1', 6),
      releaseCmd('R4', 9),
      claimCmd('R5', 'V2', 'N1', 'P2', 6),
    ];
    let state = makeState();
    for (const command of commands) {
      const r = apply(state, command);
      expect(r.ok, `${command.type} ${JSON.stringify(command)}`).toBe(true);
      expect(checkInvariants(r.state)).toEqual([]);
      state = r.state;
    }
    expect(state.needs.N1).toMatchObject({ incoming: 20, openNeed: 0 });
  });
});

// A small seeded random test (no extra library). Chunk 1E adds fast-check and many more actions.
describe('random sequences of intake, claim and release', () => {
  function makeRandom(seed) {
    let x = seed >>> 0;
    return () => {
      x = (x * 1664525 + 1013904223) >>> 0; // simple repeatable generator
      return x / 2 ** 32;
    };
  }

  it('keeps every invariant true over 300 sequences of 40 commands', () => {
    const itemTypes = ['BLANKET', 'JACKET'];
    for (let seed = 1; seed <= 300; seed++) {
      const rand = makeRandom(seed);
      const pick = (arr) => arr[Math.floor(rand() * arr.length)];
      const qty = () => 1 + Math.floor(rand() * 25);
      let state = makeState();
      let runCounter = 0;

      for (let step = 0; step < 40; step++) {
        const kind = pick(['INTAKE', 'CLAIM', 'CLAIM', 'RELEASE']);
        let command;
        if (kind === 'INTAKE') command = intake(pick(['P1', 'P2']), pick(itemTypes), qty());
        else if (kind === 'CLAIM') command = claimCmd(`R${++runCounter}`, pick(['V1', 'V2']), pick(['N1', 'N2', 'N3', 'N4']), pick(['P1', 'P2']), qty());
        else command = releaseCmd(pick([`R${Math.max(1, runCounter)}`, `R${1 + Math.floor(rand() * Math.max(1, runCounter))}`]), qty());

        const r = apply(state, command); // apply() itself throws if an invariant breaks
        if (r.ok) state = r.state;
        expect(checkInvariants(state), `seed ${seed} step ${step}`).toEqual([]);
      }
    }
  });
});
