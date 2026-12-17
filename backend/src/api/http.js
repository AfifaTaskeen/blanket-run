// One consistent shape for every answer.
//   success: { ok: true, ...data }
//   failure: { ok: false, error: { code, message } }     (plain-English message, never a stack trace)
const HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store', // answers are per person and change quickly
  'x-content-type-options': 'nosniff',
};

export const send = (statusCode, body) => ({ statusCode, headers: HEADERS, body: JSON.stringify(body) });

export const success = (statusCode, data) => send(statusCode, { ok: true, ...data });

export const failure = (statusCode, code, message, extra = {}) => send(statusCode, { ok: false, error: { code, message }, ...extra });

// A refusal object from the rules or the store -> an HTTP answer with the same status, code and message.
export const fromRefusal = (refusal) =>
  failure(refusal.status, refusal.code, refusal.message, refusal.replayed ? { replayed: true } : {});
