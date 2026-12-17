import { describe, it, expect } from 'vitest';
import { checkInvariants } from '../src/rules/invariants.js';
import { makeState, applyAll, intake, claimCmd } from './fixtures.js';

// These tests prove the checker can actually FAIL. A checker that never complains would be useless.
const good = () => applyAll(makeState(), intake('P1', 'BLANKET', 20), claimCmd('R1', 'V1', 'N1', 'P1', 12));

function corrupt(change) {
  const s = structuredClone(good());
  change(s);
  return checkInvariants(s);
}

describe('checkInvariants', () => {
  it('accepts a valid state and an empty state', () => {
    expect(checkInvariants(good())).toEqual([]);
    expect(checkInvariants(makeState())).toEqual([]);
  });

  it('1: stock that does not add up', () => {
    const p = corrupt((s) => (s.stock['P1#BLANKET'].available += 1));
    expect(p.join('|')).toMatch(/received 20 != available 9/);
  });

  it('2: negative bucket', () => {
    const p = corrupt((s) => {
      s.stock['P1#BLANKET'].available = -1;
      s.stock['P1#BLANKET'].received = 19;
    });
    expect(p.join('|')).toMatch(/available is -1/);
  });

  it('2: fractional bucket', () => {
    expect(corrupt((s) => (s.runs.R1.reserved = 12.5)).join('|')).toMatch(/reserved is 12.5/);
  });

  it('3: stock and runs disagree', () => {
    const p = corrupt((s) => {
      s.stock['P1#BLANKET'].reserved -= 2;
      s.stock['P1#BLANKET'].available += 2;
    });
    expect(p.join('|')).toMatch(/reserved is 10 but the runs add up to 12/);
  });

  it('4: run that loses items', () => {
    expect(corrupt((s) => (s.runs.R1.claimed = 13)).join('|')).toMatch(/claimed 13 != reserved 12/);
  });

  it('5: wrong openNeed', () => {
    expect(corrupt((s) => (s.needs.N1.openNeed = 9)).join('|')).toMatch(/openNeed 9 != requested 20/);
  });

  it('5: wrong incoming', () => {
    const p = corrupt((s) => {
      s.needs.N1.incoming = 5;
      s.needs.N1.openNeed = 15;
    });
    expect(p.join('|')).toMatch(/incoming is 5 but runs heading there hold 12/);
  });

  it('6: a closed run that still holds items, or has an open handover', () => {
    expect(corrupt((s) => (s.runs.R1.state = 'CLOSED')).join('|')).toMatch(/CLOSED but still holds items/);
    const p = corrupt((s) => {
      s.runs.R1.state = 'CANCELLED';
      s.runs.R1.openHandoverNo = 1;
    });
    expect(p.join('|')).toMatch(/open handover/);
  });

  it('allows a negative openNeed (surplus on the way) when the formula holds', () => {
    const s = structuredClone(good());
    s.needs.N1.requested = 8; // shelter lowered its request below what is on the way
    s.needs.N1.openNeed = 8 - 0 - 12;
    expect(checkInvariants(s)).toEqual([]);
  });
});
