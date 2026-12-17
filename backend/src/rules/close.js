import { beginChange, refuse, itemLabel, isId, isActiveRun, RUN_STATES } from './model.js';

// Where every item of a run is right now. `balanced` is the invariant "claimed = everything accounted for".
export function runBalance(state, runId) {
  const r = state.runs[runId];
  const volunteer = state.meta.volunteers[r.volunteerId]?.name ?? r.volunteerId;
  const parts = [
    `delivered ${r.delivered}`,
    `returned ${r.returned}`,
    `released ${r.released}`,
    `still reserved ${r.reserved}`,
    `still with ${volunteer} ${r.carried}`,
  ];
  return {
    claimed: r.claimed,
    delivered: r.delivered,
    returned: r.returned,
    released: r.released,
    reserved: r.reserved,
    carried: r.carried,
    balanced: r.claimed === r.delivered + r.returned + r.released + r.reserved + r.carried,
    text: `Claimed ${r.claimed} = ${parts.join(' + ')}`,
  };
}

// THE SIGNATURE RULE: a run cannot be closed until every item is accounted for.
// Closed means: nothing reserved, nothing carried, no handover open. Nothing is ever written off or balanced
// out: if items are missing, the run simply stays open.
// command: { type: 'CLOSE', runId }
export function close(state, command) {
  const { runId } = command;
  if (!isId(runId)) return refuse(400, 'BAD_INPUT', 'runId is required.');

  const run = state.runs[runId];
  if (!run) return refuse(404, 'NOT_FOUND', `Unknown run "${runId}".`);
  if (!isActiveRun(run)) return refuse(409, 'RUN_NOT_ACTIVE', `This run is already ${run.state.toLowerCase()}.`);

  const label = itemLabel(run.itemType);
  const volunteer = state.meta.volunteers[run.volunteerId]?.name ?? run.volunteerId;
  const point = state.meta.points[run.sourcePointId]?.name ?? run.sourcePointId;

  const problems = [];
  if (run.carried > 0) problems.push(`${run.carried} ${label} still with ${volunteer}.`);
  if (run.reserved > 0) problems.push(`${run.reserved} ${label} still reserved at ${point}, not yet picked up by ${volunteer}.`);
  if (run.openHandoverNo !== null) problems.push(`Handover ${run.openHandoverNo} is still open.`);

  if (problems.length > 0) {
    const holdsItems = run.carried > 0 || run.reserved > 0;
    return refuse(409, holdsItems ? 'NOT_ACCOUNTED' : 'HANDOVER_OPEN', `Cannot close: ${problems.join(' ')}`);
  }

  const change = beginChange(state);
  change.draft.runs[runId].state = RUN_STATES.CLOSED;
  change.touch('runs', runId);
  return change.done();
}
