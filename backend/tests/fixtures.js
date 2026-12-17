import { createState } from '../src/rules/model.js';
import { apply } from '../src/rules/apply.js';

// Small test world. These are TEST fixtures, not the demo seed data (that is proposed in Chunk 2A).
export function makeState() {
  return createState({
    points: {
      P1: { name: 'North Hub', area: 'North' },
      P2: { name: 'South Hub', area: 'South' },
    },
    shelters: {
      S1: { name: 'Shelter A', area: 'North' },
      S2: { name: 'Shelter B', area: 'South' },
    },
    volunteers: {
      V1: { name: 'Asha' },
      V2: { name: 'Ravi' },
    },
    needs: [
      { id: 'N1', shelterId: 'S1', itemType: 'BLANKET', requested: 20 },
      { id: 'N2', shelterId: 'S2', itemType: 'BLANKET', requested: 15 },
      { id: 'N3', shelterId: 'S1', itemType: 'JACKET', requested: 10 },
      { id: 'N4', shelterId: 'S2', itemType: 'JACKET', requested: 10 },
    ],
  });
}

// Freezes a state deeply, so any rule that tries to change its input throws an error in the test.
export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

// Apply commands one after another and require every one to succeed. Returns the final state.
export function applyAll(state, ...commands) {
  let current = state;
  for (const command of commands) {
    const result = apply(current, command);
    if (!result.ok) throw new Error(`Expected success but got ${result.code}: ${result.message}`);
    current = result.state;
  }
  return current;
}

export const intake = (pointId, itemType, qty) => ({ type: 'INTAKE', pointId, itemType, qty });
export const claimCmd = (runId, volunteerId, needId, sourcePointId, qty) => ({
  type: 'CLAIM',
  runId,
  volunteerId,
  needId,
  sourcePointId,
  qty,
});
export const releaseCmd = (runId, qty) => ({ type: 'RELEASE', runId, qty });

export const changeNeedCmd = (needId, requested, expectedVersion) => ({ type: 'CHANGE_NEED', needId, requested, expectedVersion });
export const ackCmd = (runId, instructionVersion) => ({ type: 'ACK', runId, instructionVersion });
export const redirectCmd = (runId, destination, expectedVersion) => ({ type: 'REDIRECT', runId, destination, expectedVersion });
export const closeCmd = (runId) => ({ type: 'CLOSE', runId });

// A handover report. `side` is 'giver' or 'receiver' (the API layer will work that out from the caller's token).
export const reportCmd = (runId, handoverNo, handoverType, side, qty, extra = {}) => ({
  type: 'REPORT',
  runId,
  handoverNo,
  handoverType,
  side,
  qty,
  seenVersion: 1,
  at: 'T',
  ...extra,
});

// Both sides report the same count, so the handover confirms.
export const bothReport = (runId, no, handoverType, qty, extra = {}) => [
  reportCmd(runId, no, handoverType, 'giver', qty, extra),
  reportCmd(runId, no, handoverType, 'receiver', qty, extra),
];
