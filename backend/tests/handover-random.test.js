import { describe, it, expect } from 'vitest';
import { apply } from '../src/rules/apply.js';
import { checkInvariants } from '../src/rules/invariants.js';
import { makeState, intake, claimCmd, releaseCmd, reportCmd } from './fixtures.js';

// Seeded random sequences of intake, claim, release and every kind of handover report, including wrong counts,
// recounts, wrong handover numbers and reports on the wrong item type. A small hand-written generator (no extra
// library); Chunk 1E adds fast-check. The generator aims at REAL runs and plausible counts so that most commands
// do something; coverage is measured and asserted below so the test cannot quietly turn into "everything refused".
function makeRandom(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x * 1664525 + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

function nextCommand(state, rand, step, nextRunId) {
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const between = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const runIds = Object.keys(state.runs);
  const roll = rand();

  if (step < 4 || roll < 0.12) return intake(pick(['P1', 'P2']), pick(['BLANKET', 'JACKET']), between(5, 30));
  if (runIds.length === 0 || roll < 0.3) {
    return claimCmd(nextRunId(), pick(['V1', 'V2']), pick(['N1', 'N2', 'N3', 'N4']), pick(['P1', 'P2']), between(1, 12));
  }
  if (roll < 0.34) return releaseCmd(pick(runIds), between(1, 8));

  const runId = pick(runIds);
  const run = state.runs[runId];

  // Choose the handover type the run could plausibly do next (and sometimes a silly one).
  let type;
  if (rand() < 0.1) type = pick(['PICKUP', 'DELIVERY', 'RETURN']);
  else if (run.reserved > 0 && rand() < 0.6) type = 'PICKUP';
  else type = pick(['DELIVERY', 'DELIVERY', 'RETURN']);

  // Usually use the right handover number, sometimes a wrong one.
  const goodNo = run.openHandoverNo ?? run.nextHandoverNo;
  const no = rand() < 0.9 ? goodNo : Math.max(1, goodNo + pick([-1, 1, 2]));

  // An open handover fixes the type and request, so mostly describe it correctly.
  const open = run.openHandoverNo !== null ? state.handovers[`${runId}#${run.openHandoverNo}`] : null;
  if (open && rand() < 0.9) type = open.type;

  let needId;
  if (type === 'DELIVERY') {
    if (open && open.type === 'DELIVERY' && rand() < 0.9) needId = open.needId;
    else {
      const sameItem = Object.values(state.needs).filter((n) => n.itemType === run.itemType).map((n) => n.id);
      needId = rand() < 0.9 ? pick(sameItem) : pick(['N1', 'N2', 'N3', 'N4']);
    }
  }

  // Counts: often match what the other side said, otherwise the bucket size, a partial amount or a wrong number.
  const bucket = type === 'PICKUP' ? run.reserved : run.carried;
  const side = pick(['giver', 'receiver']);
  const otherReport = open ? (side === 'giver' ? open.receiverReport : open.giverReport) : null;
  let qty;
  if (otherReport && rand() < 0.7) qty = otherReport.qty;
  else qty = pick([bucket, bucket, between(0, bucket), between(0, bucket + 5), 0]);

  return reportCmd(runId, no, type, side, qty, { ...(needId ? { needId } : {}), seenVersion: 1 });
}

describe('random sequences including handovers', () => {
  it('keeps every invariant true over 300 sequences of 80 commands, conserves stock, and really exercises handovers', () => {
    const seen = { ok: 0, refused: 0, confirmedPickup: 0, confirmedDelivery: 0, confirmedReturn: 0, zeroConfirmed: 0, disputed: 0, recounted: 0, partialDelivery: 0, closedRunFlag: 0 };

    for (let seed = 1; seed <= 300; seed++) {
      const rand = makeRandom(seed * 7919);
      let counter = 0;
      const nextRunId = () => `R${++counter}`;
      let state = makeState();
      let totalReceived = 0;

      for (let step = 0; step < 80; step++) {
        const command = nextCommand(state, rand, step, nextRunId);
        const before = state;
        const result = apply(state, command); // apply() itself throws if any invariant breaks

        if (!result.ok) {
          seen.refused++;
          expect(result.state).toBeUndefined();
        } else {
          seen.ok++;
          state = result.state;
          if (command.type === 'INTAKE') totalReceived += command.qty;
          if (result.flags) seen.closedRunFlag++;
          if (command.type === 'REPORT' && result.response) {
            const r = result.response;
            if (r.status === 'DISPUTED') seen.disputed++;
            if (r.status === 'CONFIRMED' && r.confirmedQty === 0) seen.zeroConfirmed++;
            if (r.status === 'CONFIRMED' && r.confirmedQty > 0) {
              if (command.handoverType === 'PICKUP') seen.confirmedPickup++;
              if (command.handoverType === 'RETURN') seen.confirmedReturn++;
              if (command.handoverType === 'DELIVERY') {
                seen.confirmedDelivery++;
                if (r.confirmedQty < before.runs[command.runId].carried) seen.partialDelivery++;
              }
              const h = state.handovers[`${command.runId}#${r.handoverNo}`];
              if (h.history.length > 0) seen.recounted++;
            }
          }
        }
        expect(checkInvariants(state), `seed ${seed} step ${step}: ${JSON.stringify(command)}`).toEqual([]);
      }

      // Conservation: every item ever logged is in exactly one stock bucket.
      const sum = Object.values(state.stock).reduce((t, s) => t + s.available + s.reserved + s.carried + s.delivered, 0);
      expect(sum, `seed ${seed}`).toBe(totalReceived);
    }

    // The test must actually have done interesting things (these floors are far below what it really does).
    expect(seen.confirmedPickup).toBeGreaterThan(300);
    expect(seen.confirmedDelivery).toBeGreaterThan(200);
    expect(seen.confirmedReturn).toBeGreaterThan(50);
    expect(seen.disputed).toBeGreaterThan(200);
    expect(seen.recounted).toBeGreaterThan(20);
    expect(seen.partialDelivery).toBeGreaterThan(50);
    expect(seen.ok).toBeGreaterThan(seen.refused * 0.5);
    console.log('random handover coverage:', JSON.stringify(seen));
  }, 60_000); // about 10 s: it re-checks every invariant after each of 24,000 commands
});
