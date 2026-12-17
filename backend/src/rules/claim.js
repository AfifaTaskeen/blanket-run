import {
  beginChange,
  refuse,
  stockKey,
  itemLabel,
  isId,
  isValidQty,
  QTY_MESSAGE,
  RUN_STATES,
} from './model.js';

// Volunteer claims items from a collection point for a shelter's request.
// command: { type: 'CLAIM', runId, volunteerId, needId, sourcePointId, qty }
// runId comes from the caller (the store makes it), so these rules stay pure and repeatable.
export function claim(state, command) {
  const { runId, volunteerId, needId, sourcePointId, qty } = command;

  if (![runId, volunteerId, needId, sourcePointId].every(isId)) {
    return refuse(400, 'BAD_INPUT', 'runId, volunteerId, needId and sourcePointId are required.');
  }
  if (!isValidQty(qty)) return refuse(400, 'BAD_INPUT', QTY_MESSAGE);

  const need = state.needs[needId];
  const point = state.meta.points[sourcePointId];
  if (!need) return refuse(404, 'NOT_FOUND', `Unknown shelter request "${needId}".`);
  if (!point) return refuse(404, 'NOT_FOUND', `Unknown collection point "${sourcePointId}".`);
  if (!state.meta.volunteers[volunteerId]) return refuse(404, 'NOT_FOUND', `Unknown volunteer "${volunteerId}".`);
  if (state.runs[runId]) return refuse(409, 'DUPLICATE_RUN', `Run "${runId}" already exists.`);

  // The item type comes from the shelter's request, so a jacket request can never draw down blanket stock.
  const itemType = need.itemType;
  const label = itemLabel(itemType);
  const key = stockKey(sourcePointId, itemType);
  const available = state.stock[key]?.available ?? 0;

  if (available < qty) {
    return refuse(409, 'INSUFFICIENT_STOCK', `Only ${available} ${label} available at ${point.name}; you asked for ${qty}.`);
  }
  if (need.openNeed < qty) {
    const shelter = state.meta.shelters[need.shelterId];
    return refuse(
      409,
      'NEED_TOO_LOW',
      `${shelter.name} still needs only ${Math.max(need.openNeed, 0)} ${label}; you asked for ${qty}.`
    );
  }

  const change = beginChange(state);
  const { draft } = change;

  draft.stock[key].available -= qty;
  draft.stock[key].reserved += qty;
  change.touch('stock', key);

  draft.needs[needId].incoming += qty;
  draft.needs[needId].openNeed -= qty;
  change.touch('needs', needId);

  change.create('runs', runId, {
    id: runId,
    volunteerId,
    sourcePointId,
    itemType,
    destination: needId,
    claimed: qty,
    reserved: qty,
    carried: 0,
    delivered: 0,
    returned: 0,
    released: 0,
    instructionVersion: 1,
    ackedVersion: 1, // the volunteer chose this request, so they have already seen version 1
    openHandoverNo: null,
    nextHandoverNo: 1,
    state: RUN_STATES.CLAIMED,
  });

  return change.done();
}

// Coordinator hands reserved (not yet picked up) items back to the shelf.
// command: { type: 'RELEASE', runId, qty }
export function release(state, command) {
  const { runId, qty } = command;

  if (!isId(runId)) return refuse(400, 'BAD_INPUT', 'runId is required.');
  if (!isValidQty(qty)) return refuse(400, 'BAD_INPUT', QTY_MESSAGE);

  const run = state.runs[runId];
  if (!run) return refuse(404, 'NOT_FOUND', `Unknown run "${runId}".`);
  if (run.state === RUN_STATES.CLOSED || run.state === RUN_STATES.CANCELLED) {
    return refuse(409, 'RUN_NOT_ACTIVE', `This run is already ${run.state.toLowerCase()}.`);
  }
  if (run.openHandoverNo !== null) {
    return refuse(409, 'HANDOVER_OPEN', 'Finish or settle the open handover before releasing items.');
  }
  if (qty > run.reserved) {
    return refuse(409, 'QTY_EXCEEDS_RESERVED', `Only ${run.reserved} ${itemLabel(run.itemType)} are reserved for this run; you asked to release ${qty}.`);
  }

  const change = beginChange(state);
  const { draft } = change;
  const key = stockKey(run.sourcePointId, run.itemType);

  draft.stock[key].reserved -= qty;
  draft.stock[key].available += qty;
  change.touch('stock', key);

  // While items are still reserved the destination is always a shelter request; the check guards the future.
  const need = draft.needs[run.destination];
  if (need) {
    need.incoming -= qty;
    need.openNeed += qty;
    change.touch('needs', run.destination);
  }

  const draftRun = draft.runs[runId];
  draftRun.reserved -= qty;
  draftRun.released += qty;
  const nothingLeftOrDone =
    draftRun.reserved === 0 && draftRun.carried === 0 && draftRun.delivered === 0 && draftRun.returned === 0;
  if (nothingLeftOrDone) draftRun.state = RUN_STATES.CANCELLED;
  change.touch('runs', runId);

  return change.done();
}
