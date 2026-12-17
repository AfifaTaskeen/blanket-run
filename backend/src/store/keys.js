import { createHash } from 'node:crypto';
import { sortKey } from '../rules/model.js';

// How rules' items map onto the ONE DynamoDB table. Every item of one demo session shares a partition key,
// so a session can be read with one query and sessions can never see each other's data.
//   PK = SESSION#<sessionId>
//   SK = META | STOCK#<pointId>#<itemType> | NEED#<id> | RUN#<id> | HANDOVER#<runId>#<no> | REQ#<actorId>#<requestId>
export const pk = (sessionId) => `SESSION#${sessionId}`;
export const META_SK = 'META';
export const reqSk = (actorId, requestId) => `REQ#${actorId}#${requestId}`;

// SK prefix -> the rules' state collection it belongs to.
export const COLLECTION_PREFIX = {
  'STOCK#': 'stock',
  'NEED#': 'needs',
  'RUN#': 'runs',
  'HANDOVER#': 'handovers',
};

export const SESSION_LIFETIME_SECONDS = 24 * 60 * 60;

// Stable text for a value: object keys sorted, so the same data always gives the same hash.
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export const hashPayload = (payload) => createHash('sha256').update(canonicalJson(payload)).digest('hex');

// A run id that is the same every time the SAME request is retried, so a retry after a lost response
// can never create a second run. Different request, actor or session gives a different id.
export function deterministicRunId(sessionId, actorId, requestId) {
  const digest = createHash('sha256').update(`${sessionId}|${actorId}|${requestId}`).digest('hex');
  return `run-${digest.slice(0, 12)}`;
}

export { sortKey };
