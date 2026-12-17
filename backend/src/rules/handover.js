import {
  beginChange,
  refuse,
  stockKey,
  handoverKey,
  itemLabel,
  isId,
  MAX_QTY,
  RUN_STATES,
  HANDOVER_TYPES,
  HANDOVER_STATUS,
} from './model.js';

// A handover is two people independently counting the same items. Nothing moves until BOTH counts agree.
//   PICKUP:   coordinator (giver) -> volunteer (receiver),  moves reserved -> carried
//   DELIVERY: volunteer (giver)   -> shelter (receiver),    moves carried  -> delivered
//   RETURN:   volunteer (giver)   -> coordinator (receiver), moves carried  -> available at the source point
// The "ledger" is how many items the run holds in the bucket being handed over.
const LEDGER_BUCKET = { PICKUP: 'reserved', DELIVERY: 'carried', RETURN: 'carried' };
const SIDES = ['giver', 'receiver'];
const reportField = (side) => (side === 'giver' ? 'giverReport' : 'receiverReport');

const summary = (h, run, staleThisReport) => ({
  status: h.status,
  handoverNo: h.no,
  giverQty: h.giverReport?.qty ?? null,
  receiverQty: h.receiverReport?.qty ?? null,
  confirmedQty: h.confirmedQty,
  reason: h.reason,
  staleInstruction: staleThisReport,
  currentVersion: run.instructionVersion,
});

// One person reports their count.
// command: { type: 'REPORT', runId, handoverNo, handoverType, side: 'giver'|'receiver', qty, seenVersion, needId?, at? }
// `side` is decided by the API layer from the caller's token (never from the request body); `at` is the
// time, supplied by the caller so these rules stay repeatable.
export function report(state, command) {
  const { runId, handoverNo, handoverType, side, qty, seenVersion } = command;
  const needId = command.needId ?? null;
  const at = command.at ?? null;

  // ---- 1. Shape of the request (400) ----
  if (!isId(runId)) return refuse(400, 'BAD_INPUT', 'runId is required.');
  if (!Number.isInteger(handoverNo) || handoverNo < 1) return refuse(400, 'BAD_INPUT', 'Handover number must be a whole number from 1.');
  if (!HANDOVER_TYPES.includes(handoverType)) return refuse(400, 'BAD_INPUT', `Handover type must be one of: ${HANDOVER_TYPES.join(', ')}.`);
  if (!SIDES.includes(side)) return refuse(400, 'BAD_INPUT', 'Side must be "giver" or "receiver".');
  if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QTY) return refuse(400, 'BAD_INPUT', `Count must be a whole number from 0 to ${MAX_QTY}.`);
  if (!Number.isInteger(seenVersion) || seenVersion < 1) return refuse(400, 'BAD_INPUT', 'seenVersion must be a whole number from 1.');
  if (at !== null && typeof at !== 'string') return refuse(400, 'BAD_INPUT', 'Time must be text.');

  const run = state.runs[runId];
  if (!run) return refuse(404, 'NOT_FOUND', `Unknown run "${runId}".`);

  if (handoverType === 'DELIVERY') {
    if (!isId(needId)) return refuse(400, 'BAD_INPUT', 'A delivery must say which shelter request it is for (needId).');
    const need = state.needs[needId];
    if (!need) return refuse(404, 'NOT_FOUND', `Unknown shelter request "${needId}".`);
    if (need.itemType !== run.itemType) {
      return refuse(409, 'ITEM_MISMATCH', `This run carries ${itemLabel(run.itemType)}, but that request is for ${itemLabel(need.itemType)}.`);
    }
  } else if (needId !== null) {
    return refuse(400, 'BAD_INPUT', 'needId only applies to deliveries.');
  }

  if (seenVersion > run.instructionVersion) {
    return refuse(400, 'BAD_INPUT', `seenVersion ${seenVersion} is newer than the run's instruction version ${run.instructionVersion}.`);
  }
  // An old instruction never causes a refusal: the count is a physical fact. It is recorded and marked stale.
  const stale = seenVersion < run.instructionVersion;

  // ---- 2. A finished run: log and flag, move nothing ----
  if (run.state === RUN_STATES.CLOSED || run.state === RUN_STATES.CANCELLED) {
    return {
      ok: true,
      state,
      touched: {},
      flags: ['RUN_CLOSED'],
      response: {
        status: 'IGNORED_RUN_CLOSED',
        handoverNo: handoverNo,
        giverQty: null,
        receiverQty: null,
        confirmedQty: null,
        reason: null,
        staleInstruction: stale,
        currentVersion: run.instructionVersion,
      },
    };
  }

  // ---- 3. Which handover number is this? (stops a double tap from starting a new handover) ----
  const open = run.openHandoverNo;
  if (open !== null) {
    if (handoverNo < open) return refuse(409, 'HANDOVER_CLOSED', `Handover ${handoverNo} is already finished. The open one is number ${open}.`);
    if (handoverNo > open) return refuse(409, 'HANDOVER_OPEN', `Finish handover ${open} before starting number ${handoverNo}.`);
  } else {
    if (handoverNo < run.nextHandoverNo) {
      return refuse(409, 'HANDOVER_CLOSED', `Handover ${handoverNo} is already finished. A new one would be number ${run.nextHandoverNo}.`);
    }
    if (handoverNo > run.nextHandoverNo) {
      return refuse(400, 'BAD_INPUT', `The next handover for this run is number ${run.nextHandoverNo}, not ${handoverNo}.`);
    }
  }

  const newReport = { qty, at, seenVersion, stale };
  const id = handoverKey(runId, handoverNo);
  const change = beginChange(state);
  const { draft } = change;

  // ---- 4a. First report: open a new handover ----
  if (open === null) {
    const handover = {
      id,
      runId,
      no: handoverNo,
      type: handoverType,
      needId,
      giverReport: null,
      receiverReport: null,
      status: HANDOVER_STATUS.WAITING,
      reason: null,
      confirmedQty: null,
      history: [],
    };
    handover[reportField(side)] = newReport;
    change.create('handovers', id, handover);

    draft.runs[runId].openHandoverNo = handoverNo;
    draft.runs[runId].nextHandoverNo = handoverNo + 1;
    change.touch('runs', runId); // two people opening the same handover at once collide on this item
    return { ...change.done(), response: summary(draft.handovers[id], draft.runs[runId], stale) };
  }

  // ---- 4b. A report on the open handover ----
  const existing = state.handovers[id];
  if (existing.type !== handoverType || existing.needId !== needId) {
    return refuse(
      409,
      'HANDOVER_MISMATCH',
      `Handover ${handoverNo} is an open ${existing.type.toLowerCase()}${existing.needId ? ` for ${existing.needId}` : ''}; your report says something different.`
    );
  }

  const field = reportField(side);
  const previous = existing[field];

  if (previous && previous.qty === qty) {
    // Same number again (for example a second tap): nothing to do.
    return { ok: true, state, touched: {}, response: summary(existing, run, stale) };
  }
  // Otherwise this is a correction (or the first report from this side). While the handover is WAITING or
  // DISPUTED a reporter may change their count to any number (0 withdraws it). The old report moves to
  // history. A CONFIRMED handover never gets here: it has no open number, so it is refused above.

  const handover = draft.handovers[id];
  if (previous) handover.history.push({ side, ...previous }); // superseded reports stay in history
  handover[field] = newReport;
  change.touch('handovers', id);

  const giver = handover.giverReport;
  const receiver = handover.receiverReport;
  const draftRun = draft.runs[runId];

  if (!giver || !receiver) {
    handover.status = HANDOVER_STATUS.WAITING; // only reachable by withdrawing
    handover.reason = null;
  } else if (giver.qty !== receiver.qty) {
    handover.status = HANDOVER_STATUS.DISPUTED;
    handover.reason = 'QTY_DIFFERENT';
  } else if (giver.qty > draftRun[LEDGER_BUCKET[handover.type]]) {
    handover.status = HANDOVER_STATUS.DISPUTED;
    handover.reason = 'QTY_EXCEEDS_LEDGER'; // both say the same number, but the run does not hold that many
  } else {
    handover.status = HANDOVER_STATUS.CONFIRMED;
    handover.reason = null;
    handover.confirmedQty = giver.qty;
    settle(change, handover);
  }

  return { ...change.done(), response: summary(handover, draftRun, stale) };
}

// Both counts agree: now, and only now, stock moves. All changes happen on the private copy.
function settle(change, handover) {
  const { draft } = change;
  const q = handover.confirmedQty;
  const run = draft.runs[handover.runId];
  const stockId = stockKey(run.sourcePointId, run.itemType);
  const stock = draft.stock[stockId];

  run.openHandoverNo = null;
  change.touch('runs', handover.runId);

  if (q === 0) return; // both counted zero: the handover is closed with no movement

  change.touch('stock', stockId);
  const destination = draft.needs[run.destination]; // undefined when the run is heading back to a collection point

  if (handover.type === 'PICKUP') {
    stock.reserved -= q;
    stock.carried += q;
    run.reserved -= q;
    run.carried += q;
    run.state = RUN_STATES.CARRYING;
    // The shelter request does not change: "incoming" counts reserved + carried, and both are still on the way.
  } else if (handover.type === 'DELIVERY') {
    stock.carried -= q;
    stock.delivered += q;
    run.carried -= q;
    run.delivered += q;
    // The run's destination (D) no longer expects these items...
    if (destination) {
      destination.incoming -= q;
      destination.openNeed += q;
      change.touch('needs', run.destination);
    }
    // ...and the request they were handed to (A, usually the same as D) has now received them.
    const received = draft.needs[handover.needId];
    received.delivered += q;
    received.openNeed -= q;
    change.touch('needs', handover.needId);
  } else {
    // RETURN
    stock.carried -= q;
    stock.available += q;
    run.carried -= q;
    run.returned += q;
    if (destination) {
      destination.incoming -= q;
      destination.openNeed += q;
      change.touch('needs', run.destination);
    }
  }
}
