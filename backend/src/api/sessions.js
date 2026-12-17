import { randomBytes } from 'node:crypto';
import { DEMO_WORLD, seedRows } from '../store/seed.js';
import { newToken, tokenKey, ROLES } from './auth.js';

export const DEFAULT_DAILY_SESSION_CAP = 300;
const LIMIT_LIFETIME_SECONDS = 3 * 24 * 60 * 60;

const day = (nowSeconds) => new Date(nowSeconds * 1000).toISOString().slice(0, 10);

// One link per role: the coordinator, each shelter, each volunteer.
export function rolesOf(world = DEMO_WORLD) {
  return [
    { role: ROLES.COORDINATOR, subject: null, label: 'Coordinator' },
    ...Object.entries(world.shelters).map(([id, s]) => ({ role: ROLES.SHELTER, subject: id, label: s.name })),
    ...Object.entries(world.volunteers).map(([id, v]) => ({ role: ROLES.VOLUNTEER, subject: id, label: v.name })),
  ];
}

// Create a brand-new, isolated demo session in ONE transaction:
//   - a counter item that stops more than `dailyCap` sessions per day (cost and abuse limit),
//   - the session's seed data, and
//   - one token item per role (hash only).
// Returns the plain tokens ONCE; they are never stored or logged.
export async function createSession({ db, nowSeconds, random = randomBytes, dailyCap = DEFAULT_DAILY_SESSION_CAP, world = DEMO_WORLD }) {
  const sessionId = `s${random(12).toString('hex')}`;
  const rows = seedRows(sessionId, nowSeconds, world);
  const expiresAt = rows[0].expiresAt;

  const links = rolesOf(world).map((spec) => ({ ...spec, token: newToken(random) }));
  const tokenRows = links.map((l) => ({ ...tokenKey(l.token), sessionId, role: l.role, subject: l.subject, expiresAt }));

  const items = [
    {
      Update: {
        TableName: db.tableName,
        Key: { PK: `LIMIT#SESSIONS#${day(nowSeconds)}`, SK: 'COUNT' },
        UpdateExpression: 'SET #e = :exp ADD #n :one',
        ConditionExpression: 'attribute_not_exists(#n) OR #n < :max',
        ExpressionAttributeNames: { '#n': 'n', '#e': 'expiresAt' },
        ExpressionAttributeValues: { ':one': 1, ':max': dailyCap, ':exp': nowSeconds + LIMIT_LIFETIME_SECONDS },
      },
    },
    ...[...rows, ...tokenRows].map((Item) => ({
      Put: { TableName: db.tableName, Item, ConditionExpression: 'attribute_not_exists(PK)' },
    })),
  ];

  try {
    await db.transactWrite({ TransactItems: items });
  } catch (error) {
    if (error?.name === 'TransactionCanceledException' && error.CancellationReasons?.[0]?.Code === 'ConditionalCheckFailed') {
      return { ok: false, status: 429, code: 'DAILY_LIMIT', message: 'Today\'s demo limit has been reached. Please try again tomorrow.' };
    }
    throw error;
  }
  return { ok: true, sessionId, expiresAt, links };
}
