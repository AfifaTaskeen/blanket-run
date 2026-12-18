// Bounded retry with exponential backoff and jitter. Pure logic: no fetch, no React, so it is easy to test.
//
// Which failures are worth retrying?
//   - network errors (no answer at all), and
//   - 429 / 502 / 503 / 504: the system is busy, not "no".
// Which are NOT retried? Everything else. A 409 "NOT_ACCOUNTED" is a permanent business refusal: asking again
// with the same data gets the same answer. A 429 DAILY_LIMIT is also final for today.

export const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const FINAL_CODES = new Set(['DAILY_LIMIT']);

export function isRetryable({ networkError = false, status = 0, code = null } = {}) {
  if (networkError) return true;
  if (code && FINAL_CODES.has(code)) return false;
  return RETRYABLE_STATUS.has(status);
}

// "Half jitter": wait between half and all of an exponentially growing ceiling.
// The random part spreads clients out so they do not all come back at the same instant.
export function backoffDelay(attempt, { baseMs = 400, capMs = 8000, random = Math.random } = {}) {
  const ceiling = Math.min(capMs, baseMs * 2 ** (attempt - 1));
  return Math.round(ceiling / 2 + (random() * ceiling) / 2);
}

// Retry-After is in seconds (or an HTTP date). A server hint wins over our own guess, but is capped.
export function parseRetryAfter(value, nowMs = Date.now()) {
  if (value == null || value === '') return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - nowMs);
}

export const defaultSleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

// attempt(n) returns { done: true, ... } when finished (success OR a permanent failure), or
// { done: false, retryAfterMs?, reason } to ask for another go. After maxAttempts the last outcome is returned.
export async function withRetry(attempt, { maxAttempts = 5, baseMs, capMs = 8000, sleep = defaultSleep, random, signal, onRetry } = {}) {
  for (let n = 1; ; n += 1) {
    const outcome = await attempt(n);
    if (outcome.done || n >= maxAttempts) return { ...outcome, attempts: n };
    const delay =
      outcome.retryAfterMs != null ? Math.min(outcome.retryAfterMs, capMs) : backoffDelay(n, { baseMs, capMs, random });
    onRetry?.({ attempt: n, nextAttempt: n + 1, maxAttempts, delayMs: delay, reason: outcome.reason });
    await sleep(delay, signal);
  }
}
