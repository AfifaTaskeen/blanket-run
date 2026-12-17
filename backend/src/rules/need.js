import { beginChange, refuse, isId, isActiveRun, MAX_QTY } from './model.js';

// A shelter changes how many items it wants.
// command: { type: 'CHANGE_NEED', needId, requested, expectedVersion }
// expectedVersion is the request's version the shelter's screen was showing. If someone else changed the
// request in the meantime (a claim, a delivery), the shelter must look again before changing it.
export function changeNeed(state, command) {
  const { needId, requested, expectedVersion } = command;

  if (!isId(needId)) return refuse(400, 'BAD_INPUT', 'A shelter request is required.');
  if (!Number.isInteger(requested) || requested < 0 || requested > MAX_QTY) {
    return refuse(400, 'BAD_INPUT', `Requested quantity must be a whole number from 0 to ${MAX_QTY}.`);
  }
  if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
    return refuse(400, 'BAD_INPUT', 'expectedVersion must be a whole number from 1.');
  }

  const need = state.needs[needId];
  if (!need) return refuse(404, 'NOT_FOUND', `Unknown shelter request "${needId}".`);
  if (need.version !== expectedVersion) {
    return refuse(409, 'STALE_VERSION', `This request has changed since you loaded it (you saw version ${expectedVersion}, it is now ${need.version}). Reload and try again.`);
  }
  if (requested === need.requested) return { ok: true, state, touched: {} }; // nothing to change

  const change = beginChange(state);
  const { draft } = change;
  const draftNeed = draft.needs[needId];

  // openNeed = requested - delivered - incoming, so changing `requested` moves openNeed by the same amount.
  // It can go negative: that means more items are on the way than the shelter now wants (surplus).
  draftNeed.openNeed += requested - draftNeed.requested;
  draftNeed.requested = requested;
  change.touch('needs', needId);

  // Volunteers still heading here with items now have an outdated instruction.
  for (const run of Object.values(draft.runs)) {
    if (run.destination === needId && isActiveRun(run) && run.reserved + run.carried > 0) {
      change.raiseInstruction(run.id);
    }
  }
  return change.done();
}

// The volunteer says "Got it" to the run's current instruction.
// command: { type: 'ACK', runId, instructionVersion }
export function acknowledge(state, command) {
  const { runId, instructionVersion } = command;

  if (!isId(runId)) return refuse(400, 'BAD_INPUT', 'runId is required.');
  if (!Number.isInteger(instructionVersion) || instructionVersion < 1) {
    return refuse(400, 'BAD_INPUT', 'instructionVersion must be a whole number from 1.');
  }
  const run = state.runs[runId];
  if (!run) return refuse(404, 'NOT_FOUND', `Unknown run "${runId}".`);
  if (!isActiveRun(run)) return refuse(409, 'RUN_NOT_ACTIVE', `This run is already ${run.state.toLowerCase()}.`);
  if (instructionVersion !== run.instructionVersion) {
    return refuse(409, 'STALE_VERSION', `A newer instruction exists (version ${run.instructionVersion}, you acknowledged ${instructionVersion}). Reload to see it.`);
  }
  if (run.ackedVersion === instructionVersion) return { ok: true, state, touched: {} }; // already acknowledged

  const change = beginChange(state);
  change.draft.runs[runId].ackedVersion = instructionVersion;
  change.touch('runs', runId);
  return change.done();
}
