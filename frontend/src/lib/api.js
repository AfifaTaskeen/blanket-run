// The ONE place the app talks to the backend. Screens call the small functions at the bottom; they never use fetch.
//
// Rules this file enforces (see docs/API.md for the contract):
//  - Every change (POST/PUT/PATCH) needs an Idempotency-Key. The caller makes one key per INTENTION (newIdempotencyKey)
//    and the SAME key and the SAME serialised body are reused on every retry, so a retry can never act twice.
//  - Busy-system answers (network error, 429, 502, 503, 504) are retried with backoff and jitter, a bounded number
//    of times. Business refusals (400, 403, 404, 409, 422) are final and are never retried.
//  - A 401 means the link is missing, wrong or expired: we tell the app once (onSessionExpired) and stop.
import { isRetryable, parseRetryAfter, withRetry } from './retry.js';

export class ApiError extends Error {
  constructor({ status, code, message, replayed = false, busy = false, attempts = 1 }) {
    super(message);
    this.name = 'ApiError';
    this.status = status; // 0 = no answer at all
    this.code = code;
    this.replayed = replayed;
    this.busy = busy; // true = still busy/offline after all retries (not a business refusal)
    this.attempts = attempts;
    // Did the change MAYBE happen? Yes when we got no answer, a 5xx (the server may have committed before failing),
    // or a throttle. No when the server gave a definite answer (a refusal like 400/403/404/409/422, or the daily limit).
    // Only a definite answer may start a new Idempotency-Key; an uncertain one must retry with the SAME key and body.
    this.uncertain = status === 0 || status >= 500 || (status === 429 && code !== 'DAILY_LIMIT');
  }
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const REQUEST_TIMEOUT_MS = 15_000;

export function newIdempotencyKey(random = () => crypto.randomUUID()) {
  return `ui-${random()}`; // 3 + 36 characters: inside the API's 8 to 100 rule
}

export function createClient({ baseUrl, fetchImpl = (...a) => globalThis.fetch(...a), sleep, random, retryBaseMs = 400 } = {}) {
  let expiredHandler = null;

  async function call({ method = 'GET', path, token, body, idempotencyKey, signal, onRetry, maxAttempts = 5, expectSession = true }) {
    if (!baseUrl) throw new ApiError({ status: 0, code: 'NOT_CONFIGURED', message: 'The app is not connected to a backend (VITE_API_URL is not set).' });
    const isWrite = WRITE_METHODS.has(method);
    if (isWrite && path !== '/sessions' && !idempotencyKey) throw new Error(`${method} ${path} needs an idempotencyKey`);

    // Built once, reused by every attempt: same key, same bytes.
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) headers['Content-Type'] = 'application/json';

    const attempt = async () => {
      const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
      const attemptSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let response;
      try {
        response = await fetchImpl(`${baseUrl}${path}`, { method, headers, body: payload, signal: attemptSignal });
      } catch (error) {
        if (signal?.aborted) throw error; // the screen went away: stop, do not retry
        return { done: false, reason: 'network', failure: { status: 0, code: 'NETWORK', message: 'Could not reach the server. Check your connection.' } };
      }

      let data = null;
      try {
        data = await response.json();
      } catch {
        /* an empty or non-JSON body: handled below */
      }
      if (response.ok && data?.ok !== false) return { done: true, data };

      // Our API sends { ok:false, error:{code,message} }. API Gateway itself sends { message } for 429/503.
      const failure = {
        status: response.status,
        code: data?.error?.code ?? (response.status === 429 ? 'THROTTLED' : response.status === 503 ? 'UNAVAILABLE' : `HTTP_${response.status}`),
        message: data?.error?.message ?? data?.message ?? `The server answered ${response.status}.`,
        replayed: Boolean(data?.replayed),
      };
      if (isRetryable({ status: failure.status, code: failure.code })) {
        return { done: false, reason: String(failure.status), retryAfterMs: parseRetryAfter(response.headers?.get?.('retry-after')), failure };
      }
      return { done: true, failure };
    };

    const outcome = await withRetry(attempt, { maxAttempts, sleep, random, signal, baseMs: retryBaseMs, onRetry });
    if (outcome.failure) {
      if (outcome.failure.status === 401 && expectSession) expiredHandler?.();
      throw new ApiError({ ...outcome.failure, busy: !outcome.done, attempts: outcome.attempts });
    }
    return outcome.data;
  }

  return { call, onSessionExpired: (fn) => { expiredHandler = fn; } };
}

// ---- The app's client, wired to the deployed API --------------------------------------------------------------
const client = createClient({ baseUrl: import.meta.env?.VITE_API_URL?.replace(/\/$/, '') });
export const onSessionExpired = client.onSessionExpired;
export const apiConfigured = Boolean(import.meta.env?.VITE_API_URL);

export const getHealth = ({ signal } = {}) => client.call({ path: '/health', signal, maxAttempts: 2, expectSession: false });

// POST /sessions: no token, no key. Retried only a couple of times (a repeat just makes one more fictional demo).
export const createSession = ({ signal, onRetry } = {}) =>
  client.call({ method: 'POST', path: '/sessions', signal, onRetry, maxAttempts: 3, expectSession: false });

// expectSession:false is for a session that is NOT the app's own (the guided demo): a 401 there must never end the explore session.
export const getState = ({ token, signal, expectSession } = {}) => client.call({ path: '/state', token, signal, maxAttempts: 3, ...(expectSession === false ? { expectSession: false } : {}) });

// For later chunks: one generic write helper so every workflow gets the same safe retry behaviour.
// maxAttempts: the sync engine asks for fewer inside a background round, because it has its own, longer waits.
export const sendCommand = ({ method, path, token, body, idempotencyKey, signal, onRetry, maxAttempts, expectSession }) =>
  client.call({ method, path, token, body, idempotencyKey, signal, onRetry, ...(maxAttempts ? { maxAttempts } : {}), ...(expectSession === false ? { expectSession: false } : {}) });
