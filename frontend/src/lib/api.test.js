import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient, ApiError, newIdempotencyKey } from './api.js';

const reply = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  headers: { get: (name) => headers[name.toLowerCase()] ?? null },
});

// A fake fetch that plays back a script of answers and records every request it sees.
function scripted(answers) {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, ...init });
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetchImpl, seen };
}
const client = (answers, extra = {}) => {
  const s = scripted(answers);
  return { ...createClient({ baseUrl: 'https://api.test', fetchImpl: s.fetchImpl, sleep: async () => {}, random: () => 0.5, ...extra }), seen: s.seen };
};

test('uncertain outcomes (no answer, any 5xx, throttle) are flagged so the SAME key is reused; definite answers are not', async () => {
  const cases = [[new TypeError('x'), true], [reply(500, { ok: false, error: { code: 'INTERNAL', message: 'x' } }), true], [reply(502, { message: 'Bad Gateway' }), true], [reply(409, { ok: false, error: { code: 'NOT_ACCOUNTED', message: 'x' } }), false], [reply(403, { ok: false, error: { code: 'FORBIDDEN', message: 'x' } }), false], [reply(422, { ok: false, error: { code: 'IDEMPOTENCY_MISMATCH', message: 'x' } }), false], [reply(429, { ok: false, error: { code: 'DAILY_LIMIT', message: 'x' } }), false]];
  for (const [answer, uncertain] of cases) {
    const c = client(Array.from({ length: 6 }, () => answer));
    await assert.rejects(() => c.call({ method: 'POST', path: '/runs', token: 't', body: {}, idempotencyKey: 'key-123456789', maxAttempts: 2 }), (e) => e.uncertain === uncertain, `${answer.status ?? 'network'}`);
  }
});

test('a good answer is returned as is, with the token in the Authorization header', async () => {
  const c = client([reply(200, { ok: true, you: { role: 'coordinator' } })]);
  const data = await c.call({ path: '/state', token: 'br_secret' });
  assert.equal(data.you.role, 'coordinator');
  assert.equal(c.seen[0].headers.Authorization, 'Bearer br_secret');
  assert.equal(c.seen[0].url, 'https://api.test/state');
});

test('503 then success is retried, and the retry carries the SAME key and the SAME body', async () => {
  const c = client([reply(503, { message: 'Service Unavailable' }), reply(429, { message: 'Too Many Requests' }), reply(201, { ok: true, runId: 'R1' })]);
  const data = await c.call({ method: 'POST', path: '/runs', token: 't', body: { needId: 'N1', qty: 5 }, idempotencyKey: 'key-123456789' });
  assert.equal(data.runId, 'R1');
  assert.equal(c.seen.length, 3);
  for (const request of c.seen) {
    assert.equal(request.headers['Idempotency-Key'], 'key-123456789');
    assert.equal(request.body, c.seen[0].body);
  }
});

test('a network error is retried', async () => {
  const c = client([new TypeError('Failed to fetch'), reply(200, { ok: true })]);
  await c.call({ path: '/state', token: 't' });
  assert.equal(c.seen.length, 2);
});

test('a business refusal (409) is final: one request, an ApiError with the code, no retry', async () => {
  const c = client([reply(409, { ok: false, error: { code: 'NOT_ACCOUNTED', message: 'Cannot close: 12 blankets still with Asha.' } })]);
  await assert.rejects(
    () => c.call({ method: 'POST', path: '/runs/R1/close', token: 't', idempotencyKey: 'key-123456789' }),
    (e) => e instanceof ApiError && e.status === 409 && e.code === 'NOT_ACCOUNTED' && e.busy === false && /12 blankets/.test(e.message),
  );
  assert.equal(c.seen.length, 1);
});

test('persistent 503 gives up after the bounded number of attempts and is flagged busy', async () => {
  const c = client(Array.from({ length: 10 }, () => reply(503, { message: 'Service Unavailable' })));
  await assert.rejects(
    () => c.call({ path: '/state', token: 't', maxAttempts: 4 }),
    (e) => e.busy === true && e.status === 503 && e.attempts === 4,
  );
  assert.equal(c.seen.length, 4);
});

test('a daily-limit 429 from our API is not retried', async () => {
  const c = client([reply(429, { ok: false, error: { code: 'DAILY_LIMIT', message: 'limit' } })]);
  await assert.rejects(() => c.call({ method: 'POST', path: '/sessions' }), (e) => e.code === 'DAILY_LIMIT' && e.busy === false);
  assert.equal(c.seen.length, 1);
});

test('a 401 tells the app the session ended, once, and is not retried', async () => {
  const c = client([reply(401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Link expired' } })]);
  let told = 0;
  c.onSessionExpired(() => (told += 1));
  await assert.rejects(() => c.call({ path: '/state', token: 'old' }), (e) => e.status === 401);
  assert.equal(told, 1);
  assert.equal(c.seen.length, 1);
});

test('a write without an idempotency key is refused before anything is sent', async () => {
  const c = client([]);
  await assert.rejects(() => c.call({ method: 'POST', path: '/intake', token: 't', body: {} }), /idempotencyKey/);
  assert.equal(c.seen.length, 0);
});

test('a replayed refusal keeps its replayed flag', async () => {
  const c = client([reply(409, { ok: false, replayed: true, error: { code: 'NEED_TOO_LOW', message: 'x' } })]);
  await assert.rejects(
    () => c.call({ method: 'POST', path: '/runs', token: 't', body: {}, idempotencyKey: 'key-123456789' }),
    (e) => e.replayed === true,
  );
});

test('without a configured backend the client says so instead of guessing', async () => {
  const c = createClient({ baseUrl: undefined });
  await assert.rejects(() => c.call({ path: '/state' }), (e) => e.code === 'NOT_CONFIGURED');
});

test('idempotency keys fit the documented 8 to 100 character rule', () => {
  const key = newIdempotencyKey();
  assert.ok(key.length >= 8 && key.length <= 100);
  assert.match(key, /^[A-Za-z0-9_-]+$/);
});
