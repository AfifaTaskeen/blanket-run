import { stockKey, RUN_STATES } from './model.js';

const isWhole = (n) => Number.isInteger(n);
const isNonNegativeWhole = (n) => Number.isInteger(n) && n >= 0;

const STOCK_FIELDS = ['received', 'available', 'reserved', 'carried', 'delivered'];
const RUN_FIELDS = ['claimed', 'reserved', 'carried', 'delivered', 'returned', 'released'];
const NEED_FIELDS = ['requested', 'delivered', 'incoming'];

// Returns a list of plain-English violations. An empty list means every invariant holds.
// There is deliberately no "unexplained" bucket: if something does not add up, that is a bug.
export function checkInvariants(state) {
  const problems = [];

  // 1 and 2 (stock): no negative or fractional buckets, and received = available + reserved + carried + delivered.
  for (const [key, s] of Object.entries(state.stock)) {
    for (const f of STOCK_FIELDS) {
      if (!isNonNegativeWhole(s[f])) problems.push(`stock ${key}: ${f} is ${s[f]} (must be a whole number >= 0)`);
    }
    if (s.received !== s.available + s.reserved + s.carried + s.delivered) {
      problems.push(
        `stock ${key}: received ${s.received} != available ${s.available} + reserved ${s.reserved} + carried ${s.carried} + delivered ${s.delivered}`
      );
    }
  }

  // Add up what the runs say, per stock line and per shelter request.
  const runTotals = {}; // stockKey -> { reserved, carried, delivered }
  const incomingByNeed = {}; // needId -> reserved + carried of runs heading there

  for (const [id, r] of Object.entries(state.runs)) {
    // 2 (runs): no negative or fractional buckets.
    for (const f of RUN_FIELDS) {
      if (!isNonNegativeWhole(r[f])) problems.push(`run ${id}: ${f} is ${r[f]} (must be a whole number >= 0)`);
    }
    // 4: every claimed item is somewhere.
    if (r.claimed !== r.reserved + r.carried + r.delivered + r.returned + r.released) {
      problems.push(
        `run ${id}: claimed ${r.claimed} != reserved ${r.reserved} + carried ${r.carried} + delivered ${r.delivered} + returned ${r.returned} + released ${r.released}`
      );
    }
    // 6: a finished run holds nothing and has no open handover.
    if (r.state === RUN_STATES.CLOSED || r.state === RUN_STATES.CANCELLED) {
      if (r.reserved !== 0 || r.carried !== 0) problems.push(`run ${id} is ${r.state} but still holds items`);
      if (r.openHandoverNo !== null) problems.push(`run ${id} is ${r.state} but has an open handover`);
    }

    const key = stockKey(r.sourcePointId, r.itemType);
    const t = (runTotals[key] ??= { reserved: 0, carried: 0, delivered: 0 });
    t.reserved += r.reserved;
    t.carried += r.carried;
    t.delivered += r.delivered;

    if (state.needs[r.destination]) {
      incomingByNeed[r.destination] = (incomingByNeed[r.destination] ?? 0) + r.reserved + r.carried;
    }
  }

  // 3: stock reserved / carried / delivered equal the sums across runs.
  for (const key of new Set([...Object.keys(state.stock), ...Object.keys(runTotals)])) {
    const s = state.stock[key];
    const t = runTotals[key] ?? { reserved: 0, carried: 0, delivered: 0 };
    if (!s) {
      problems.push(`runs refer to stock ${key} which does not exist`);
      continue;
    }
    for (const f of ['reserved', 'carried', 'delivered']) {
      if (s[f] !== t[f]) problems.push(`stock ${key}: ${f} is ${s[f]} but the runs add up to ${t[f]}`);
    }
  }

  // 5: per request, openNeed = requested - delivered - incoming (negative means surplus on the way),
  //    and incoming = reserved + carried of runs heading there.
  for (const [id, n] of Object.entries(state.needs)) {
    for (const f of NEED_FIELDS) {
      if (!isNonNegativeWhole(n[f])) problems.push(`need ${id}: ${f} is ${n[f]} (must be a whole number >= 0)`);
    }
    if (!isWhole(n.openNeed)) problems.push(`need ${id}: openNeed is ${n.openNeed} (must be a whole number)`);
    if (n.openNeed !== n.requested - n.delivered - n.incoming) {
      problems.push(
        `need ${id}: openNeed ${n.openNeed} != requested ${n.requested} - delivered ${n.delivered} - incoming ${n.incoming}`
      );
    }
    const expectedIncoming = incomingByNeed[id] ?? 0;
    if (n.incoming !== expectedIncoming) {
      problems.push(`need ${id}: incoming is ${n.incoming} but runs heading there hold ${expectedIncoming}`);
    }
  }

  return problems;
}
