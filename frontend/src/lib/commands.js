// One builder per API call: the single place where the screens' intentions become { method, path, body }.
// The shapes are the contract in docs/API.md. Screens never build URLs by hand.

const enc = encodeURIComponent;

export const intake = ({ pointId, itemType, qty }) => ({ method: 'POST', path: '/intake', body: { pointId, itemType, qty } });

export const changeNeed = (need, requested) => ({ method: 'PATCH', path: `/needs/${enc(need.id)}`, body: { requested, expectedVersion: need.version } });

export const claim = ({ needId, sourcePointId, qty }) => ({ method: 'POST', path: '/runs', body: { needId, sourcePointId, qty } });

export const acknowledge = (run) => ({ method: 'POST', path: `/runs/${enc(run.id)}/ack`, body: { instructionVersion: run.instructionVersion } });

// plan comes from handoverPlan(); seenVersion is the instruction version the person is looking at right now.
export const reportCount = (run, plan, qty) => ({
  method: 'PUT',
  path: `/runs/${enc(run.id)}/handovers/${plan.no}/report`,
  body: {
    handoverType: plan.type,
    qty,
    seenVersion: run.instructionVersion,
    ...(plan.type === 'DELIVERY' ? { needId: plan.needId } : {}),
  },
});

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
