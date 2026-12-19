// One builder per API call: the single place where the screens' intentions become { method, path, body }.
// The shapes are the contract in docs/API.md. Screens never build URLs by hand.
import { itemWord } from './runs.js';

const enc = encodeURIComponent;

export const intake = ({ pointId, itemType, qty }) => ({ method: 'POST', path: '/intake', body: { pointId, itemType, qty } });

export const changeNeed = (need, requested) => ({ method: 'PATCH', path: `/needs/${enc(need.id)}`, body: { requested, expectedVersion: need.version } });

export const claim = ({ needId, sourcePointId, qty }) => ({ method: 'POST', path: '/runs', body: { needId, sourcePointId, qty } });

export const acknowledge = (run) => ({ method: 'POST', path: `/runs/${enc(run.id)}/ack`, body: { instructionVersion: run.instructionVersion } });

// plan comes from handoverPlan(); seenVersion is the instruction version the person is looking at right now.
// reportedAt is the moment the person counted. It is fixed here, once, so that a report sent minutes later from a
// queue still says when it was counted (the server accepts it only if it is within the last 24 hours).
export const reportCount = (run, plan, qty, reportedAt = new Date().toISOString()) => ({
  method: 'PUT',
  path: `/runs/${enc(run.id)}/handovers/${plan.no}/report`,
  body: {
    handoverType: plan.type,
    qty,
    seenVersion: run.instructionVersion,
    ...(plan.type === 'DELIVERY' ? { needId: plan.needId } : {}),
    reportedAt,
  },
});

// Words for the sync list, so a waiting change is recognisable ("Add 10 blankets to stock"). Built from the request
// itself, in one place, so no screen has to remember to describe its own change.
export function labelFor({ method, path, body }) {
  const items = (type, qty) => `${qty} ${itemWord(type, qty)}`;
  if (path === '/intake') return `Add ${items(body.itemType, body.qty)} to stock`;
  if (path === '/runs') return `Claim ${body.qty} for a delivery`; // callers that know the item pass a fuller label
  if (/\/ack$/.test(path)) return 'Confirm the new plan';
  if (/\/release$/.test(path)) return `Release ${body.qty} reserved to stock`;
  if (/\/redirect$/.test(path)) return 'Redirect a delivery';
  if (/\/close$/.test(path)) return 'Close a delivery';
  if (method === 'PATCH' && path.startsWith('/needs/')) return `Change a request to ${body.requested}`;
  return 'Change';
}

// A handover count in words: "Delivery count: 8 blankets".
export const reportLabel = (plan, qty, itemType) => `${{ PICKUP: 'Pickup', DELIVERY: 'Delivery', RETURN: 'Return' }[plan.type]} count: ${qty} ${itemWord(itemType, qty)}`;

export const release = (run, qty) => ({ method: 'POST', path: `/runs/${enc(run.id)}/release`, body: { qty } });

export const redirect = (run, destination) => ({ method: 'POST', path: `/runs/${enc(run.id)}/redirect`, body: { destination, expectedVersion: run.version } });

export const close = (run) => ({ method: 'POST', path: `/runs/${enc(run.id)}/close` });

// Whole numbers only, in the range the API accepts. Returns a message, or null when fine.
export function checkCount(text, { min = 0, max = 10000 } = {}) {
  if (String(text).trim() === '') return 'Enter a number.';
  const n = Number(text);
  if (!Number.isInteger(n)) return 'Use a whole number.';
  if (n < min) return min === 1 ? 'Enter at least 1.' : `Enter ${min} or more.`;
  if (n > max) return `Enter ${max.toLocaleString('en')} or fewer.`;
  return null;
}
