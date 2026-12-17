import { describe, it, expect } from 'vitest';
import { checkInvariants } from '../src/rules/invariants.js';
import { makeState, applyAll, intake, claimCmd, reportCmd, bothReport } from './fixtures.js';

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

  describe('handover bookkeeping', () => {
    const withHandover = () =>
      applyAll(
        makeState(),
        intake('P1', 'BLANKET', 20),
        claimCmd('R1', 'V1', 'N1', 'P1', 20),
        ...bothReport('R1', 1, 'PICKUP', 20),
        reportCmd('R1', 2, 'DELIVERY', 'giver', 8, { needId: 'N1' })
      );
    const corruptH = (change) => {
      const s = structuredClone(withHandover());
      change(s);
      return checkInvariants(s).join('|');
    };

    it('accepts the valid state', () => {
      expect(checkInvariants(withHandover())).toEqual([]);
    });

    it('run says a handover is open but none is', () => {
      expect(corruptH((s) => (s.runs.R1.openHandoverNo = 3))).toMatch(/openHandoverNo is 3 but the open handover is 2/);
    });

    it('an open handover the run does not know about, and two open handovers', () => {
      expect(corruptH((s) => (s.runs.R1.openHandoverNo = null))).toMatch(/openHandoverNo is null but the open handover is 2/);
      expect(
        corruptH((s) => {
          s.handovers['R1#3'] = { ...structuredClone(s.handovers['R1#2']), id: 'R1#3', no: 3 };
        })
      ).toMatch(/2 open handovers/);
    });

    it('a WAITING handover with no report, a DISPUTED one with one report', () => {
      expect(corruptH((s) => (s.handovers['R1#2'].giverReport = null))).toMatch(/WAITING but has 0 reports/);
      expect(corruptH((s) => (s.handovers['R1#2'].status = 'DISPUTED'))).toMatch(/DISPUTED but has 1 reports/);
    });

    it('a CONFIRMED handover whose counts disagree', () => {
      expect(corruptH((s) => (s.handovers['R1#1'].receiverReport.qty = 19))).toMatch(/CONFIRMED but the counts are 20, 19/);
    });

    it('handover numbering gaps and a wrong nextHandoverNo', () => {
      expect(corruptH((s) => (s.runs.R1.nextHandoverNo = 5))).toMatch(/nextHandoverNo is 5 but 2 handovers exist/);
    });

    it('7: stock moved without a confirmed handover (run buckets not explained by handovers)', () => {
      const p = corruptH((s) => {
        // pretend 3 more items were delivered, keeping the stock and need arithmetic consistent
        s.runs.R1.carried -= 3;
        s.runs.R1.delivered += 3;
        s.stock['P1#BLANKET'].carried -= 3;
        s.stock['P1#BLANKET'].delivered += 3;
      });
      expect(p).toMatch(/delivered is 3 but confirmed deliveries add up to 0/);
      expect(p).toMatch(/carried is 17 but pickups 20/);
    });
  });

  it('allows a negative openNeed (surplus on the way) when the formula holds', () => {
    const s = structuredClone(good());
    s.needs.N1.requested = 8; // shelter lowered its request below what is on the way
    s.needs.N1.openNeed = 8 - 0 - 12;
    expect(checkInvariants(s)).toEqual([]);
  });
});
