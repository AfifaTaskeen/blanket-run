import { ITEM_TYPES, HANDOVER_TYPES, COLLECTION, MAX_QTY } from '../rules/model.js';

// Shape checks for what a caller sends. They run BEFORE anything touches the database, so malformed or
// oversized input can never create a record. (The rules re-check meaning; these check form.)
export const MAX_BODY_BYTES = 4096;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const KEY = /^[A-Za-z0-9_-]{8,100}$/;
const int = (v) => Number.isInteger(v);

const CHECKS = {
  id: (v) => (typeof v === 'string' && ID.test(v) ? null : 'must be a short id (letters, digits, - and _).'),
  itemType: (v) => (ITEM_TYPES.includes(v) ? null : `must be one of: ${ITEM_TYPES.join(', ')}.`),
  qty: (v) => (int(v) && v >= 1 && v <= MAX_QTY ? null : `must be a whole number from 1 to ${MAX_QTY}.`),
  count: (v) => (int(v) && v >= 0 && v <= MAX_QTY ? null : `must be a whole number from 0 to ${MAX_QTY}.`),
  version: (v) => (int(v) && v >= 1 && v <= 1_000_000 ? null : 'must be a whole number from 1.'),
  handoverType: (v) => (HANDOVER_TYPES.includes(v) ? null : `must be one of: ${HANDOVER_TYPES.join(', ')}.`),
  destination: (v) => (v === COLLECTION || (typeof v === 'string' && ID.test(v)) ? null : `must be a shelter request id or ${COLLECTION}.`),
  time: (v) => (typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? null : 'must be an ISO date-time.'),
};

// spec: { required: { field: checkName }, optional: { field: checkName } }
export function checkShape(body, spec) {
  const allowed = { ...spec.required, ...spec.optional };
  for (const field of Object.keys(body)) {
    if (!(field in allowed)) return `Unknown field "${field}".`;
  }
  for (const [field, check] of Object.entries(spec.required)) {
    if (!(field in body)) return `"${field}" is required.`;
    const problem = CHECKS[check](body[field]);
    if (problem) return `"${field}" ${problem}`;
  }
  for (const [field, check] of Object.entries(spec.optional ?? {})) {
    if (!(field in body)) continue;
    const problem = CHECKS[check](body[field]);
    if (problem) return `"${field}" ${problem}`;
  }
  return null;
}

export const isIdempotencyKey = (value) => typeof value === 'string' && KEY.test(value);
export const isId = (value) => typeof value === 'string' && ID.test(value);

// Body text -> a plain object, or a problem. Empty body means {}.
export function parseBody(event) {
  let text = event.body ?? '';
  if (event.isBase64Encoded) text = Buffer.from(text, 'base64').toString('utf8');
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) return { problem: 'TOO_LARGE' };
  if (text.trim() === '') return { value: {} };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { problem: 'The request body must be valid JSON.' };
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { problem: 'The request body must be a JSON object.' };
  return { value: parsed };
}
