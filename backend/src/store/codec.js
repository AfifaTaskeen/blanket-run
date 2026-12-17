import { COLLECTION_PREFIX, META_SK, pk } from './keys.js';

// Turn the rows of one session partition into the plain `state` object the rules work on, and back.
const BOOKKEEPING = ['PK', 'SK', 'expiresAt'];

export function stateFromItems(rows) {
  const state = { meta: null, stock: {}, needs: {}, runs: {}, handovers: {} };
  let expiresAt = null;
  const versions = {}; // sort key -> version, for every state item we loaded
  for (const row of rows) {
    if (row.SK === META_SK) {
      state.meta = { points: row.points, shelters: row.shelters, volunteers: row.volunteers };
      expiresAt = row.expiresAt;
      continue;
    }
    const prefix = Object.keys(COLLECTION_PREFIX).find((p) => row.SK.startsWith(p));
    if (!prefix) continue; // request records (REQ#...) are not part of the state
    const item = { ...row };
    for (const field of BOOKKEEPING) delete item[field];
    state[COLLECTION_PREFIX[prefix]][row.SK.slice(prefix.length)] = item;
    versions[row.SK] = item.version;
  }
  return { state: state.meta ? state : null, expiresAt, versions };
}

// A state item -> one table row. `expiresAt` is the session's expiry (epoch seconds) so DynamoDB's TTL
// removes everything of a session together.
export function rowFor(sessionId, sk, item, expiresAt) {
  return { PK: pk(sessionId), SK: sk, ...item, expiresAt };
}

// Read the item stored under a sort key out of a state (stock/needs/runs/handovers).
export function itemAt(state, sk) {
  const prefix = Object.keys(COLLECTION_PREFIX).find((p) => sk.startsWith(p));
  return state[COLLECTION_PREFIX[prefix]][sk.slice(prefix.length)];
}
