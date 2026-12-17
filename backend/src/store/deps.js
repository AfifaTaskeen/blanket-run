import { sortKey, stockKey, handoverKey, isActiveRun } from '../rules/model.js';

// READ DEPENDENCIES. A rule decides using more items than it changes. Example: correcting a handover count
// changes only the handover, but the decision also read the run (is the handover still open? which
// instruction version?). If someone changed the run in the meantime, our decision is based on old facts.
// So the store ALSO requires every item the decision read to be unchanged ("version still the same") when it
// saves. This function lists those items for each command, from the state we loaded.
// Listing too many is safe (an unneeded conflict only causes a retry). Listing too few is a bug, which the
// test "dependency list is complete" checks by running every rule on ONLY these items.
export function dependencyKeys(state, command) {
  const keys = new Set();
  const add = (collection, id) => {
    // Absent items are listed too: "this does not exist" is also something the decision read.
    if (typeof id === 'string' && id.length > 0) keys.add(sortKey[collection](id));
  };
  const addRun = (runId) => {
    add('runs', runId);
    const run = state.runs[runId];
    if (!run) return;
    add('stock', stockKey(run.sourcePointId, run.itemType));
    if (run.destination) add('needs', run.destination);
  };

  switch (command.type) {
    case 'INTAKE':
      add('stock', stockKey(command.pointId, command.itemType));
      break;
    case 'CLAIM': {
      add('runs', command.runId);
      add('needs', command.needId);
      const need = state.needs[command.needId];
      if (need) add('stock', stockKey(command.sourcePointId, need.itemType));
      break;
    }
    case 'RELEASE':
    case 'ACK':
    case 'CLOSE':
      addRun(command.runId);
      break;
    case 'REPORT':
      addRun(command.runId);
      add('handovers', handoverKey(command.runId, command.handoverNo));
      add('needs', command.needId);
      break;
    case 'REDIRECT':
      addRun(command.runId);
      add('needs', command.destination);
      break;
    case 'CHANGE_NEED':
      add('needs', command.needId);
      // the rule looks at every run heading to this request
      for (const run of Object.values(state.runs)) {
        if (run.destination === command.needId && isActiveRun(run)) add('runs', run.id);
      }
      break;
    default:
      break;
  }
  return [...keys];
}

// The smallest state that contains only the dependency items (plus the unchanging meta). Used by tests.
export function restrictState(state, keys) {
  const small = { meta: state.meta, stock: {}, needs: {}, runs: {}, handovers: {} };
  for (const collection of ['stock', 'needs', 'runs', 'handovers']) {
    for (const id of Object.keys(state[collection])) {
      if (keys.includes(sortKey[collection](id))) small[collection][id] = state[collection][id];
    }
  }
  return small;
}
