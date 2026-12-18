import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isRetryable, backoffDelay, parseRetryAfter, withRetry } from './retry.js';

test('retries network errors, 429, 502, 503 and 504', () => {
  assert.equal(isRetryable({ networkError: true }), true);
  for (const status of [429, 502, 503, 504]) assert.equal(isRetryable({ status }), true, String(status));
});

test('never retries permanent refusals or client mistakes', () => {
  for (const status of [200, 400, 401, 403, 404, 409, 413, 422, 500]) assert.equal(isRetryable({ status }), false, String(status));
});

test('a daily-limit 429 is final, not retried', () => {
  assert.equal(isRetryable({ status: 429, code: 'DAILY_LIMIT' }), false);
});

test('backoff grows, stays inside the jitter window and respects the cap', () => {
  assert.equal(backoffDelay(1, { baseMs: 400, random: () => 0 }), 200);
  assert.equal(backoffDelay(1, { baseMs: 400, random: () => 1 }), 400);
  assert.equal(backoffDelay(3, { baseMs: 400, random: () => 1 }), 1600);
  assert.equal(backoffDelay(10, { baseMs: 400, capMs: 8000, random: () => 1 }), 8000);
  assert.equal(backoffDelay(10, { baseMs: 400, capMs: 8000, random: () => 0 }), 4000);
});

test('parses Retry-After seconds and dates, ignores junk', () => {
  assert.equal(parseRetryAfter('2'), 2000);
  assert.equal(parseRetryAfter(null), null);
  assert.equal(parseRetryAfter('soon'), null);
  assert.equal(parseRetryAfter(new Date(10_000).toUTCString(), 4_000), 6000);
});

test('withRetry stops at the first finished outcome', async () => {
  let calls = 0;
  const out = await withRetry(async () => ({ done: true, value: ++calls }), { sleep: async () => {} });
  assert.equal(out.value, 1);
  assert.equal(out.attempts, 1);
});

test('withRetry retries until success and reports each wait', async () => {
  const waits = [];
  const seen = [];
  const out = await withRetry(async (n) => (n < 3 ? { done: false, reason: 'busy' } : { done: true, value: 'ok' }), {
    sleep: async (ms) => waits.push(ms),
    random: () => 1,
    baseMs: 100,
    onRetry: (info) => seen.push(info.nextAttempt),
  });
  assert.equal(out.value, 'ok');
  assert.equal(out.attempts, 3);
  assert.deepEqual(waits, [100, 200]);
  assert.deepEqual(seen, [2, 3]);
});

test('withRetry gives up after maxAttempts and returns the last outcome', async () => {
  let calls = 0;
  const out = await withRetry(async () => ({ done: false, reason: `try ${++calls}` }), { maxAttempts: 4, sleep: async () => {} });
  assert.equal(calls, 4);
  assert.equal(out.done, false);
  assert.equal(out.reason, 'try 4');
});

test('a server Retry-After hint beats our own guess but is capped', async () => {
  const waits = [];
  await withRetry(async (n) => (n < 3 ? { done: false, retryAfterMs: n === 1 ? 1500 : 60_000 } : { done: true }), {
    sleep: async (ms) => waits.push(ms),
    capMs: 8000,
  });
  assert.deepEqual(waits, [1500, 8000]);
});
