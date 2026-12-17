import { createState, stockKey, sortKey } from '../rules/model.js';
import { apply } from '../rules/apply.js';
import { pk, META_SK, SESSION_LIFETIME_SECONDS } from './keys.js';
import { rowFor } from './codec.js';

// The demo world. Everything here is FICTIONAL and exists only to make the demo meaningful.
// Quantities are chosen so the two story journeys work: Shelter A first asks for 20 blankets (then lowers it
// to 8), and Shelter B asks for 15, which is enough room to take the 12 left over.
export const DEMO_WORLD = Object.freeze({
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
  intake: [
    { pointId: 'P1', itemType: 'BLANKET', qty: 40 },
    { pointId: 'P1', itemType: 'JACKET', qty: 15 },
    { pointId: 'P2', itemType: 'BLANKET', qty: 25 },
    { pointId: 'P2', itemType: 'JACKET', qty: 20 },
  ],
});

// The starting state, built with the real rules (so the demo data obeys every invariant by construction).
export function demoState(world = DEMO_WORLD) {
  let state = createState({ points: world.points, shelters: world.shelters, volunteers: world.volunteers, needs: world.needs });
  for (const entry of world.intake) {
    const result = apply(state, { type: 'INTAKE', ...entry });
    if (!result.ok) throw new Error(`Seed data refused: ${result.message}`);
    state = result.state;
  }
  return state;
}

// All rows for a brand-new session.
export function seedRows(sessionId, nowSeconds, world = DEMO_WORLD) {
  const state = demoState(world);
  const expiresAt = nowSeconds + SESSION_LIFETIME_SECONDS;
  const rows = [{ PK: pk(sessionId), SK: META_SK, points: state.meta.points, shelters: state.meta.shelters, volunteers: state.meta.volunteers, expiresAt }];
  for (const collection of ['stock', 'needs']) {
    for (const [id, item] of Object.entries(state[collection])) rows.push(rowFor(sessionId, sortKey[collection](id), item, expiresAt));
  }
  return rows;
}

// Create a session: every row is written in one transaction, and only if none exists yet.
export async function seedSession(db, sessionId, nowSeconds, world = DEMO_WORLD) {
  const rows = seedRows(sessionId, nowSeconds, world);
  await db.transactWrite({
    TransactItems: rows.map((Item) => ({ Put: { TableName: db.tableName, Item, ConditionExpression: 'attribute_not_exists(PK)' } })),
  });
  return { sessionId, expiresAt: rows[0].expiresAt, rows: rows.length };
}

export { stockKey };
