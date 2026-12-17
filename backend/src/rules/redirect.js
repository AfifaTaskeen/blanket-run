import { beginChange, refuse, itemLabel, isId, isActiveRun, COLLECTION } from './model.js';

// The coordinator sends everything a run is carrying somewhere else: to another shelter request, or back to
// the collection point (that is how a return is ordered). NO STOCK MOVES. Only a confirmed handover moves stock:
// a redirect only changes where the items are expected to go.
// command: { type: 'REDIRECT', runId, destination: <needId> | 'COLLECTION', expectedVersion }
// expectedVersion is the RUN's version the coordinator's screen showed, so they cannot redirect using an
// out-of-date count of what is being carried.
export function redirect(state, command) {
  const { runId, destination, expectedVersion } = command;

  if (!isId(runId)) return refuse(400, 'BAD_INPUT', 'runId is required.');
  if (!isId(destination)) return refuse(400, 'BAD_INPUT', `destination must be a shelter request or ${COLLECTION}.`);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return refuse(400, 'BAD_INPUT', 'expectedVersion must be a whole number from 1.');
  }

  const run = state.runs[runId];
  if (!run) return refuse(404, 'NOT_FOUND', `Unknown run "${runId}".`);
  if (!isActiveRun(run)) return refuse(409, 'RUN_NOT_ACTIVE', `This run is already ${run.state.toLowerCase()}.`);
  if (run.version !== expectedVersion) {
    return refuse(409, 'STALE_VERSION', `This run has changed since you loaded it (you saw version ${expectedVersion}, it is now ${run.version}). Reload and try again.`);
  }
  if (run.openHandoverNo !== null) {
    return refuse(409, 'HANDOVER_OPEN', `Settle handover ${run.openHandoverNo} before changing where this run is going.`);
  }
  if (run.reserved > 0) {
    return refuse(409, 'NOT_REDIRECTABLE', `${run.reserved} ${itemLabel(run.itemType)} are still waiting to be picked up. Finish the pickup or release them first.`);
  }
  if (run.carried === 0) {
    return refuse(409, 'NOT_REDIRECTABLE', 'Nothing is being carried, so there is nothing to redirect.');
  }
  if (destination === run.destination) {
    return refuse(409, 'SAME_DESTINATION', 'The run is already heading there.');
  }

  const toCollection = destination === COLLECTION;
  if (!toCollection) {
    const target = state.needs[destination];
    if (!target) return refuse(404, 'NOT_FOUND', `Unknown shelter request "${destination}".`);
    if (target.itemType !== run.itemType) {
      return refuse(409, 'ITEM_MISMATCH', `This run carries ${itemLabel(run.itemType)}, but that request is for ${itemLabel(target.itemType)}.`);
    }
    if (target.openNeed < run.carried) {
      return refuse(409, 'NEED_TOO_LOW', `That request still needs only ${Math.max(target.openNeed, 0)} ${itemLabel(run.itemType)}; this run carries ${run.carried}.`);
    }
  }

  const change = beginChange(state);
  const { draft } = change;
  const carried = run.carried;

  const old = draft.needs[run.destination]; // undefined if the run was already heading to a collection point
  if (old) {
    old.incoming -= carried;
    old.openNeed += carried;
    change.touch('needs', run.destination);
  }
  if (!toCollection) {
    draft.needs[destination].incoming += carried;
    draft.needs[destination].openNeed -= carried;
    change.touch('needs', destination);
  }

  draft.runs[runId].destination = destination;
  change.raiseInstruction(runId); // the volunteer must say "Got it" to the new plan
  return change.done();
}
