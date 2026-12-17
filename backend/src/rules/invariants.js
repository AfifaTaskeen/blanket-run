import { stockKey, RUN_STATES, COLLECTION } from './model.js';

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
    // Instructions: versions are whole numbers, a volunteer cannot have acknowledged a future version, and the
    // run is heading to a real shelter request or back to its collection point.
    if (!Number.isInteger(r.instructionVersion) || r.instructionVersion < 1) {
      problems.push(`run ${id}: instructionVersion is ${r.instructionVersion} (must be a whole number from 1)`);
    }
    if (!Number.isInteger(r.ackedVersion) || r.ackedVersion < 0 || r.ackedVersion > r.instructionVersion) {
      problems.push(`run ${id}: ackedVersion ${r.ackedVersion} is not between 0 and instructionVersion ${r.instructionVersion}`);
    }
    if (r.destination !== COLLECTION && !state.needs[r.destination]) {
      problems.push(`run ${id}: destination "${r.destination}" is neither a shelter request nor ${COLLECTION}`);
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

  // Handover bookkeeping (supports 6, and a seventh check below):
  //  - at most one open (WAITING/DISPUTED) handover per run, and it is exactly the run's openHandoverNo;
  //  - WAITING has one report, DISPUTED has two, CONFIRMED has two equal reports matching confirmedQty;
  //  - handover numbers run 1..n with no gaps, and the run's nextHandoverNo is n + 1.
  const handoversByRun = {};
  for (const [id, h] of Object.entries(state.handovers ?? {})) {
    const run = state.runs[h.runId];
    if (!run) {
      problems.push(`handover ${id} belongs to run ${h.runId}, which does not exist`);
      continue;
    }
    (handoversByRun[h.runId] ??= []).push(h);

    const reports = [h.giverReport, h.receiverReport].filter(Boolean).length;
    if (h.status === 'WAITING' && reports !== 1) problems.push(`handover ${id} is WAITING but has ${reports} reports`);
    if (h.status === 'DISPUTED' && reports !== 2) problems.push(`handover ${id} is DISPUTED but has ${reports} reports`);
    if (h.status === 'CONFIRMED') {
      const g = h.giverReport?.qty;
      const r = h.receiverReport?.qty;
      if (g === undefined || g !== r || g !== h.confirmedQty) {
        problems.push(`handover ${id} is CONFIRMED but the counts are ${g}, ${r} and confirmedQty ${h.confirmedQty}`);
      }
    }
  }
  for (const [id, r] of Object.entries(state.runs)) {
    const list = handoversByRun[id] ?? [];
    const openOnes = list.filter((h) => h.status !== 'CONFIRMED');
    if (openOnes.length > 1) problems.push(`run ${id} has ${openOnes.length} open handovers (only one is allowed)`);
    const openNo = openOnes[0]?.no ?? null;
    if (r.openHandoverNo !== openNo) problems.push(`run ${id}: openHandoverNo is ${r.openHandoverNo} but the open handover is ${openNo}`);
    const numbers = list.map((h) => h.no).sort((a, b) => a - b);
    if (numbers.some((n, i) => n !== i + 1)) problems.push(`run ${id}: handover numbers ${numbers.join(',')} have a gap`);
    if (r.nextHandoverNo !== list.length + 1) problems.push(`run ${id}: nextHandoverNo is ${r.nextHandoverNo} but ${list.length} handovers exist`);

    // 7 (extra check): the run's buckets are explained by its CONFIRMED handovers, so stock can only have moved
    // through a confirmed handover. carried = picked up - delivered - returned.
    const total = (type) => list.filter((h) => h.status === 'CONFIRMED' && h.type === type).reduce((sum, h) => sum + h.confirmedQty, 0);
    const pickedUp = total('PICKUP');
    const delivered = total('DELIVERY');
    const returned = total('RETURN');
    if (r.delivered !== delivered) problems.push(`run ${id}: delivered is ${r.delivered} but confirmed deliveries add up to ${delivered}`);
    if (r.returned !== returned) problems.push(`run ${id}: returned is ${r.returned} but confirmed returns add up to ${returned}`);
    if (r.carried !== pickedUp - delivered - returned) {
      problems.push(`run ${id}: carried is ${r.carried} but pickups ${pickedUp} - deliveries ${delivered} - returns ${returned} = ${pickedUp - delivered - returned}`);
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
