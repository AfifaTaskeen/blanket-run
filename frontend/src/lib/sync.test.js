import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiError } from './api.js';
import { backoffMs, createOutbox, KEEP_SYNCED, MAX_ROUNDS, signatureOf } from './outbox.js';
import { createSyncEngine } from './sync.js';

// A tiny world: fake storage, clock, timers, network and session. Nothing here touches a browser or AWS.
function world({ online = true, tokens = { 'volunteer/V1': 'tok-v1', 'volunteer/V2': 'tok-v2', coordinator: 'tok-c' }, storage = new Map() } = {}) {
  const store = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: (k) => storage.delete(k) };
  const w = { storage, store, online, clock: 1_700_000_000_000, calls: [], script: [], timers: [], tokens, sessionId: 'S1', ids: 0, keys: 0 };
  w.build = () => {
    w.outbox = createOutbox({ storage: store, makeId: () => `e${++w.ids}`, makeKey: () => `ui-key-${++w.keys}`, now: () => w.clock });
    w.engine = createSyncEngine({
      outbox: w.outbox,
      getSession: () => (w.sessionId ? { sessionId: w.sessionId, tokenFor: (actor) => w.tokens[actor] ?? null } : null),
      send: async (call) => {
        w.calls.push(call);
        const step = w.script.shift();
        return step ? step(call) : { ok: true };
      },
      isOnline: () => w.online,
      now: () => w.clock,
      setTimer: (fn, ms) => { const t = { fn, ms }; w.timers.push(t); return t; },
      clearTimer: (t) => { w.timers = w.timers.filter((x) => x !== t); },
      random: () => 0.5,
    });
    return w;
  };
  return w.build();
}

const noAnswer = () => { throw new ApiError({ status: 0, code: 'NETWORK', message: 'Could not reach the server.' }); };
const refuse = (status, code, message) => () => { throw new ApiError({ status, code, message }); };
const ok = (extra = {}) => () => ({ ok: true, ...extra });

const report = (qty, { runId = 'R1', no = 1, seenVersion = 1, reportedAt = '2026-12-19T09:30:00.000Z' } = {}) => ({
  method: 'PUT',
  path: `/runs/${runId}/handovers/${no}/report`,
  body: { handoverType: 'DELIVERY', qty, seenVersion, needId: 'N1', reportedAt },
});
const send = (w, request, over = {}) => w.engine.run({ actor: 'volunteer/V1', request, kind: 'report', label: `Delivery count: ${request.body?.qty}`, ref: { runId: 'R1', no: 1 }, ...over });
const donation = (qty) => ({ method: 'POST', path: '/intake', body: { pointId: 'P1', itemType: 'BLANKET', qty } });

// ---- persistence ----
test('an offline report is written down with its exact request, key, time and plan version, and survives a reload', async () => {
  const w = world({ online: false });
  const req = report(8, { seenVersion: 3, reportedAt: '2026-12-19T09:31:02.000Z' });
  const out = await send(w, req);
  assert.equal(out.status, 'queued');
  assert.equal(w.calls.length, 0, 'nothing is sent while offline');

  w.build(); // "reload": a brand-new outbox and engine over the same storage
  const [e] = w.outbox.snapshot();
  assert.equal(e.state, 'queued');
  assert.deepEqual(e.body, req.body); // same quantity, same seenVersion (3), same reportedAt
  assert.equal(e.path, req.path);
  assert.equal(e.key, 'ui-key-1');
  assert.equal(e.sessionId, 'S1');
  assert.equal(e.actor, 'volunteer/V1');
  assert.ok(e.createdAt);
});

test('a reload in the middle of a send leaves the entry "in doubt" with the same key', () => {
  const storage = new Map([['blanket-run.outbox.v1', JSON.stringify({ v: 1, entries: [{ id: 'x', sessionId: 'S1', actor: 'volunteer/V1', kind: 'report', method: 'PUT', path: '/p', body: {}, key: 'ui-k', state: 'sending', attempts: 0, nextAttemptAt: 0 }] })]]);
  const w = world({ storage });
  const [e] = w.outbox.snapshot();
  assert.equal(e.state, 'queued');
  assert.equal(e.maybeApplied, true);
  assert.equal(e.key, 'ui-k');
});

test('if the browser refuses to store anything, the outbox still works in memory and says so', async () => {
  const w = world({ online: false });
  w.store.setItem = () => { throw new Error('QuotaExceededError'); };
  await send(w, report(5));
  assert.equal(w.outbox.snapshot().length, 1);
  assert.equal(w.outbox.persistent, false);
});

test('damaged stored data is ignored, not trusted', () => {
  const w = world({ storage: new Map([['blanket-run.outbox.v1', '{not json']]) });
  assert.deepEqual(w.outbox.snapshot(), []);
  const w2 = world({ storage: new Map([['blanket-run.outbox.v1', JSON.stringify({ entries: [{ nope: 1 }, null, 7] })]]) });
  assert.deepEqual(w2.outbox.snapshot(), []);
});

// ---- offline and reconnect ----
test('offline: a report waits; any other change is refused up front and nothing is stored', async () => {
  const w = world({ online: false });
  assert.equal((await send(w, report(8))).status, 'queued');
  const write = await w.engine.run({ actor: 'coordinator', request: donation(10), kind: 'write', label: 'Add stock' });
  assert.equal(write.status, 'offline');
  assert.equal(w.outbox.snapshot().length, 1, 'only the report is stored');
  assert.equal(w.calls.length, 0);
});

test('back online: queued reports go oldest first, each with its own key, body and its own workspace token', async () => {
  const w = world({ online: false });
  await send(w, report(8, { no: 1 }), { ref: { runId: 'R1', no: 1 } });
  await w.engine.run({ actor: 'volunteer/V2', request: report(5, { runId: 'R9', no: 2 }), kind: 'report', label: 'x', ref: { runId: 'R9', no: 2 } });
  w.online = true;
  await w.engine.drain({ force: true });
  assert.deepEqual(w.calls.map((c) => c.token), ['tok-v1', 'tok-v2']);
  assert.deepEqual(w.calls.map((c) => c.idempotencyKey), ['ui-key-1', 'ui-key-2']);
  assert.deepEqual(w.calls.map((c) => c.body.qty), [8, 5]);
  assert.deepEqual(w.outbox.snapshot().map((e) => e.state), ['synced', 'synced']);
});

test('the engine tells listeners when something synced in the background, so the screen can reload', async () => {
  const w = world({ online: false });
  await send(w, report(8));
  let heard = 0;
  w.engine.onSynced(() => { heard += 1; });
  w.online = true;
  await w.engine.drain({ force: true });
  assert.equal(heard, 1);
});

// ---- scoping and isolation ----
test('an entry from another demo session is never sent, and neither is one whose workspace has no token here', async () => {
  const w = world({ online: false });
  await send(w, report(8));
  w.sessionId = 'S2'; // a different demo is now open
  w.online = true;
  await w.engine.drain({ force: true });
  assert.equal(w.calls.length, 0);

  w.sessionId = 'S1';
  delete w.tokens['volunteer/V1']; // that workspace's link is not in this session
  await w.engine.drain({ force: true });
  assert.equal(w.calls.length, 0);
});

test('a token is only ever used for its own workspace', async () => {
  const w = world();
  await w.engine.run({ actor: 'volunteer/V2', request: report(3), kind: 'report', label: 'x', ref: { runId: 'R1', no: 1 } });
  assert.equal(w.calls[0].token, 'tok-v2');
  assert.notEqual(w.calls[0].token, 'tok-v1');
});

// ---- lost responses and idempotency ----
test('a lost response is retried with the SAME key and the SAME bytes, and a replay finishes it once', async () => {
  const w = world();
  w.script.push(noAnswer, ok({ replayed: true, response: { staleInstruction: false } }));
  const first = await send(w, report(8));
  assert.equal(first.status, 'uncertain');
  assert.equal(w.outbox.snapshot()[0].maybeApplied, true);

  w.clock += 60_000; // the wait has passed
  await w.engine.drain();
  assert.equal(w.calls.length, 2);
  assert.equal(w.calls[0].idempotencyKey, w.calls[1].idempotencyKey);
  assert.equal(JSON.stringify(w.calls[0].body), JSON.stringify(w.calls[1].body));
  const entries = w.outbox.snapshot();
  assert.equal(entries.length, 1, 'still one intention');
  assert.equal(entries[0].state, 'synced');
  assert.equal(entries[0].replayed, true);
});

test('pressing the same button again while the first is in doubt reuses the entry and its key, even after a reload', async () => {
  const w = world();
  w.script.push(noAnswer);
  await w.engine.run({ actor: 'coordinator', request: donation(10), kind: 'write', label: 'Add 10 blankets' });
  assert.equal(w.outbox.snapshot().length, 1);

  w.build(); // reload: the key must have been written down
  w.script.push(ok());
  const again = await w.engine.run({ actor: 'coordinator', request: donation(10), kind: 'write', label: 'Add 10 blankets' });
  assert.equal(again.status, 'synced');
  assert.equal(w.calls.length, 2);
  assert.equal(w.calls[0].idempotencyKey, w.calls[1].idempotencyKey, 'a second donation was NOT created');
});

test('a different quantity is a different intention with its own key', async () => {
  const w = world();
  w.script.push(noAnswer);
  await w.engine.run({ actor: 'coordinator', request: donation(10), kind: 'write', label: 'a' });
  await w.engine.run({ actor: 'coordinator', request: donation(11), kind: 'write', label: 'b' });
  assert.notEqual(w.calls[0].idempotencyKey, w.calls[1].idempotencyKey);
});

test('after the server has answered, the same request is a NEW intention with a new key', async () => {
  const w = world();
  await w.engine.run({ actor: 'coordinator', request: donation(10), kind: 'write', label: 'a' });
  await w.engine.run({ actor: 'coordinator', request: donation(10), kind: 'write', label: 'a' });
  assert.notEqual(w.calls[0].idempotencyKey, w.calls[1].idempotencyKey);
});

test('the same count pressed twice is one intention even though the button press time differs', async () => {
  const w = world({ online: false });
  await send(w, report(8, { reportedAt: '2026-12-19T09:30:00.000Z' }));
  await send(w, report(8, { reportedAt: '2026-12-19T09:30:05.000Z' }));
  assert.equal(w.outbox.snapshot().length, 1);
  assert.equal(w.outbox.snapshot()[0].body.reportedAt, '2026-12-19T09:30:00.000Z', 'the ORIGINAL time is kept');
  assert.equal(signatureOf(report(8)), signatureOf(report(8, { reportedAt: '2026-12-19T10:00:00.000Z' })));
  assert.notEqual(signatureOf(report(8)), signatureOf(report(9)));
});

test('a plain first-try success leaves no notice; one that needed a retry is remembered as Synced', async () => {
  const w = world();
  assert.equal((await send(w, report(8))).status, 'synced');
  assert.equal(w.outbox.snapshot().length, 0);

  w.script.push(noAnswer);
  await send(w, report(9));
  w.clock += 60_000;
  await w.engine.drain();
  assert.equal(w.outbox.snapshot().length, 1);
  assert.equal(w.outbox.snapshot()[0].state, 'synced');
});

test('Synced notices are capped so they never pile up', async () => {
  const w = world();
  for (let i = 0; i < KEEP_SYNCED + 3; i += 1) {
    w.script.push(noAnswer);
    await send(w, report(i + 1, { no: i + 1 }), { ref: { runId: 'R1', no: i + 1 } });
    w.clock += 60_000;
    await w.engine.drain();
  }
  assert.equal(w.outbox.snapshot().filter((e) => e.state === 'synced').length, KEEP_SYNCED);
});

test('a count made on an older plan is accepted by the server and shown as such', async () => {
  const w = world();
  w.script.push(noAnswer, ok({ response: { staleInstruction: true, currentVersion: 4 } }));
  await send(w, report(8, { seenVersion: 3 }));
  w.clock += 60_000;
  await w.engine.drain();
  const [e] = w.outbox.snapshot();
  assert.equal(e.state, 'synced');
  assert.equal(e.stale, true);
  assert.equal(w.calls[1].body.seenVersion, 3, 'the plan version it was counted on is what was sent');
});

// ---- bounded retrying ----
test('retrying is bounded: after the last round it waits for a person, and "Send now" restarts with the same key', async () => {
  const w = world();
  w.script.push(...Array.from({ length: MAX_ROUNDS + 3 }, () => noAnswer));
  await send(w, report(8)); // round 1
  for (let i = 1; i < MAX_ROUNDS; i += 1) await w.engine.drain({ force: true });
  assert.equal(w.calls.length, MAX_ROUNDS);
  assert.equal(w.outbox.snapshot()[0].state, 'stalled');

  await w.engine.drain({ force: true });
  assert.equal(w.calls.length, MAX_ROUNDS, 'a stalled entry is not retried by itself');

  await w.engine.retry(w.outbox.snapshot()[0].id);
  assert.equal(w.calls.length, MAX_ROUNDS + 1);
  assert.equal(new Set(w.calls.map((c) => c.idempotencyKey)).size, 1, 'one key for the whole life');
});

test('waits grow, are jittered and are capped', () => {
  const lows = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => backoffMs(n, () => 0));
  const highs = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => backoffMs(n, () => 1));
  assert.deepEqual(highs.slice(0, 5), [5000, 15000, 45000, 135000, 300000]);
  assert.ok(Math.max(...highs) <= 300000);
  lows.forEach((low, i) => assert.equal(low * 2, highs[i], 'jitter spans exactly the lower half of each wait'));
  assert.equal(backoffMs(1, () => 0), 2500);
});

test('the timer is aimed at the earliest due entry, and firing it sends', async () => {
  const w = world();
  w.script.push(noAnswer, ok());
  await send(w, report(8));
  assert.equal(w.timers.length, 1);
  assert.ok(w.timers[0].ms >= 2500 && w.timers[0].ms <= 5000, `wait was ${w.timers[0].ms}`);
  w.clock += 6000;
  w.timers[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(w.calls.length, 2);
});

test('nothing is scheduled while offline', async () => {
  const w = world({ online: false });
  await send(w, report(8));
  assert.equal(w.timers.length, 0, 'offline: the "online" event wakes us, not a timer');
});

test('an entry waiting behind an older one does not make the timer spin', async () => {
  const w = world();
  w.script.push(noAnswer);
  await send(w, report(8)); // in doubt: due in 2.5 to 5 s
  await send(w, report(7)); // queued behind it
  assert.equal(w.timers.length, 1);
  assert.ok(w.timers[0].ms >= 2500, `the timer follows the older entry's wait, not the blocked one (got ${w.timers[0].ms} ms)`);
});

// ---- ordering ----
test('counts for one handover are sent in the order they were made; an older one in doubt holds the newer back', async () => {
  const w = world();
  w.script.push(noAnswer);
  await send(w, report(8)); // goes out, no answer: in doubt
  const second = await send(w, report(7)); // a correction made right after
  assert.equal(second.status, 'queued');
  assert.equal(w.calls.length, 1, 'the correction did not jump ahead');

  w.clock += 60_000;
  await w.engine.drain();
  assert.deepEqual(w.calls.map((c) => c.body.qty), [8, 8, 7]);
});

test('counts for different handovers do not wait for each other', async () => {
  const w = world();
  w.script.push(noAnswer);
  await send(w, report(8, { no: 1 }), { ref: { runId: 'R1', no: 1 } });
  const other = await send(w, report(4, { no: 2 }), { ref: { runId: 'R1', no: 2 } });
  assert.equal(other.status, 'synced');
});

// ---- refusals and expiry ----
test('a refusal is final: kept with the server\'s reason, never retried, dismissed only by a person', async () => {
  const w = world({ online: false });
  await send(w, report(8));
  w.script.push(refuse(409, 'HANDOVER_CLOSED', 'This handover is already confirmed.'));
  w.online = true;
  await w.engine.drain({ force: true });
  const [e] = w.outbox.snapshot();
  assert.equal(e.state, 'failed');
  assert.equal(e.failure.code, 'HANDOVER_CLOSED');
  assert.match(e.failure.message, /already confirmed/);

  await w.engine.drain({ force: true });
  await w.engine.retry(e.id);
  assert.equal(w.calls.length, 1, 'never sent again');
  w.engine.dismiss(e.id);
  assert.equal(w.outbox.snapshot().length, 0);
});

test('a refusal shown live also stays visible for a report (its form may disappear), but not for other changes', async () => {
  const w = world();
  w.script.push(refuse(409, 'HANDOVER_CLOSED', 'no'), refuse(409, 'NEED_TOO_LOW', 'no'));
  assert.equal((await send(w, report(8))).status, 'refused');
  assert.equal(w.outbox.snapshot().length, 1);
  assert.equal((await w.engine.run({ actor: 'volunteer/V1', request: donation(1), kind: 'write', label: 'x' })).status, 'refused');
  assert.equal(w.outbox.snapshot().length, 1, 'the refused write left nothing behind');
});

test('an expired session fails everything still open with a clear reason, and nothing is retried', async () => {
  const w = world({ online: false });
  await send(w, report(8, { no: 1 }), { ref: { runId: 'R1', no: 1 } });
  await send(w, report(9, { no: 2 }), { ref: { runId: 'R1', no: 2 } });
  w.script.push(refuse(401, 'UNAUTHORIZED', 'Your link has expired.'));
  w.online = true;
  await w.engine.drain({ force: true });
  const states = w.outbox.snapshot().map((e) => [e.state, e.failure?.code]);
  assert.deepEqual(states, [['failed', 'SESSION_EXPIRED'], ['failed', 'SESSION_EXPIRED']]);
  assert.match(w.outbox.snapshot()[0].failure.message, /not recorded/);
  assert.equal(w.calls.length, 1);
});

test('if the session ends elsewhere (a poll got 401), open entries are marked rather than left pretending', async () => {
  const w = world({ online: false });
  await send(w, report(8));
  w.engine.expireAll();
  assert.equal(w.outbox.snapshot()[0].state, 'failed');
  assert.equal(w.outbox.snapshot()[0].failure.code, 'SESSION_EXPIRED');
});

test('an entry that may have been applied says so when its session ends', async () => {
  const w = world();
  w.script.push(noAnswer);
  await send(w, report(8));
  w.engine.expireAll();
  assert.match(w.outbox.snapshot()[0].failure.message, /may or may not/);
});

test('"start a new demo" can clear everything, and nothing from the old demo is sent afterwards', async () => {
  const w = world({ online: false });
  await send(w, report(8));
  w.outbox.clearAll();
  w.online = true;
  await w.engine.drain({ force: true });
  assert.equal(w.calls.length, 0);
  assert.equal(JSON.parse(w.storage.get('blanket-run.outbox.v1')).entries.length, 0);
});

test('no duplicate sends: a second drain while one is running does not send the same entry twice', async () => {
  const w = world({ online: false });
  await send(w, report(8));
  w.online = true;
  let release;
  w.script.push(() => new Promise((resolve) => { release = () => resolve({ ok: true }); }));
  const a = w.engine.drain({ force: true });
  const b = w.engine.drain({ force: true });
  await new Promise((r) => setImmediate(r));
  release();
  await Promise.all([a, b]);
  await new Promise((r) => setImmediate(r));
  assert.equal(w.calls.length, 1);
});
