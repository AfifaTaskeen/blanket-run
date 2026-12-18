import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { createApp } from '../src/api/app.js';
import { createFakeDynamo } from './fakeDynamo.js';
import { loadSession } from '../src/store/execute.js';
import { stateFromItems } from '../src/store/codec.js';
import { checkInvariants } from '../src/rules/invariants.js';

// These tests drive the HTTP layer with API-Gateway-shaped events against the in-memory fake database.
// They prove the API's logic (tokens, roles, ownership, validation, idempotency). They do not prove API
// Gateway throttling, CORS or real DynamoDB; those are checked in Chunk 2C after a deployment.

const START = Date.UTC(2026, 11, 18, 10, 0, 0);
let db;
let clock;
let app;
let counter;

const event = (method, path, { token, body, key, headers = {} } = {}) => ({
  requestContext: { http: { method } },
  rawPath: path,
  headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(key ? { 'idempotency-key': key } : {}), ...headers },
  body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
});
const newKey = () => `key-${String(++counter).padStart(6, '0')}`;

async function call(method, path, options = {}) {
  const res = await app.handle(event(method, path, options));
  return { status: res.statusCode, json: JSON.parse(res.body), headers: res.headers };
}
// A write with a fresh idempotency key unless one is given.
const write = (method, path, token, body, key = newKey()) => call(method, path, { token, body, key });

async function startDemo() {
  const { status, json } = await call('POST', '/sessions');
  expect(status).toBe(201);
  const by = {};
  for (const l of json.links) by[l.subject ? `${l.role}:${l.subject}` : l.role] = l.token;
  return { sessionId: json.sessionId, t: by, json };
}

const stateAs = async (token) => (await call('GET', '/state', { token })).json;

beforeEach(() => {
  db = createFakeDynamo();
  counter = 0;
  clock = { ms: START };
  app = createApp({ db, now: () => clock.ms, sleep: async () => {} });
});

describe('POST /sessions: a demo is isolated and its links are secret', () => {
  it('creates a session with one link per role, 24 hour expiry, and no caching', async () => {
    const { json, headers } = await call('POST', '/sessions');
    expect(json.links.map((l) => (l.subject ? `${l.role}:${l.subject}` : l.role)).sort()).toEqual(
      ['coordinator', 'shelter:S1', 'shelter:S2', 'volunteer:V1', 'volunteer:V2']
    );
    expect(new Set(json.links.map((l) => l.token)).size).toBe(5);
    expect(json.links.every((l) => /^br_[A-Za-z0-9_-]{43}$/.test(l.token))).toBe(true);
    expect(Date.parse(json.expiresAt) - START).toBe(24 * 3600 * 1000);
    expect(headers['cache-control']).toBe('no-store');
  });

  it('stores only token HASHES, never the token itself', async () => {
    const { json } = await call('POST', '/sessions');
    const stored = JSON.stringify([...db.table.values()]);
    for (const l of json.links) expect(stored).not.toContain(l.token);
    expect([...db.table.values()].filter((r) => r.PK.startsWith('TOKEN#'))).toHaveLength(5);
  });

  it('keeps sessions apart: a change in one is invisible in the other', async () => {
    const a = await startDemo();
    const b = await startDemo();
    await write('POST', '/runs', a.t['volunteer:V1'], { needId: 'N1', sourcePointId: 'P1', qty: 5 });
    expect((await stateAs(a.t['volunteer:V1'])).runs).toHaveLength(1);
    expect((await stateAs(b.t['volunteer:V1'])).runs).toHaveLength(0);
    expect((await stateAs(b.t.coordinator)).stock.find((s) => s.pointId === 'P1' && s.itemType === 'BLANKET').available).toBe(40);
  });

  it('limits how many demos can be started per day, and resets the next day', async () => {
    app = createApp({ db, now: () => clock.ms, dailySessionCap: 2 });
    expect((await call('POST', '/sessions')).status).toBe(201);
    expect((await call('POST', '/sessions')).status).toBe(201);
    const third = await call('POST', '/sessions');
    expect(third.status).toBe(429);
    expect(third.json).toMatchObject({ ok: false, error: { code: 'DAILY_LIMIT' } });
    expect([...db.table.values()].filter((r) => r.PK.startsWith('TOKEN#'))).toHaveLength(10); // the refused one created nothing
    clock.ms += 24 * 3600 * 1000;
    expect((await call('POST', '/sessions')).status).toBe(201);
  });
});

describe('tokens: invalid, expired and cross-session use', () => {
  it('gives the same 401 for a missing, malformed, wrong-scheme or unknown token', async () => {
    const { t } = await startDemo();
    const unknown = `br_${'A'.repeat(43)}`;
    const answers = [
      await call('GET', '/state'),
      await call('GET', '/state', { headers: { authorization: 'Bearer' } }),
      await call('GET', '/state', { headers: { authorization: `Basic ${t.coordinator}` } }),
      await call('GET', '/state', { token: 'not-a-token' }),
      await call('GET', '/state', { token: unknown }),
      await call('GET', '/state', { token: `${t.coordinator}x` }),
    ];
    for (const a of answers) expect(a.status).toBe(401);
    expect(new Set(answers.map((a) => JSON.stringify(a.json))).size).toBe(1); // identical bodies: nothing to learn
    expect(answers[0].json.error.code).toBe('UNAUTHORIZED');
  });

  it('rejects an expired token on reads and writes (expiry is checked in code, not left to TTL)', async () => {
    const { t } = await startDemo();
    expect((await call('GET', '/state', { token: t.coordinator })).status).toBe(200);
    clock.ms += 24 * 3600 * 1000 + 1000; // the rows still exist in the fake: only the code can refuse
    expect((await call('GET', '/state', { token: t.coordinator })).status).toBe(401);
    expect((await write('POST', '/intake', t.coordinator, { pointId: 'P1', itemType: 'BLANKET', qty: 5 })).status).toBe(401);
  });

  it('the very last second is still valid, the next is not', async () => {
    const { t } = await startDemo();
    clock.ms = START + 24 * 3600 * 1000 - 1000;
    expect((await call('GET', '/state', { token: t.coordinator })).status).toBe(200);
    clock.ms = START + 24 * 3600 * 1000;
    expect((await call('GET', '/state', { token: t.coordinator })).status).toBe(401);
  });

  it('a token cannot reach another session, even when it names that session\'s run', async () => {
    const a = await startDemo();
    const b = await startDemo();
    const claimB = await write('POST', '/runs', b.t['volunteer:V1'], { needId: 'N1', sourcePointId: 'P1', qty: 5 });
    const runInB = claimB.json.runId;

    // Session A's volunteer tries to act on session B's run: it simply does not exist for them.
    const ack = await write('POST', `/runs/${runInB}/ack`, a.t['volunteer:V1'], { instructionVersion: 1 });
    expect(ack.status).toBe(404);
    const close = await write('POST', `/runs/${runInB}/close`, a.t.coordinator, {});
    expect(close.status).toBe(404);
    expect((await stateAs(b.t['volunteer:V1'])).runs[0].state).toBe('CLAIMED'); // untouched
  });
});

describe('roles and ownership are enforced on the server', () => {
  let demo;
  let runId;
  beforeEach(async () => {
    demo = await startDemo();
    runId = (await write('POST', '/runs', demo.t['volunteer:V1'], { needId: 'N1', sourcePointId: 'P1', qty: 10 })).json.runId;
  });

  it('only the coordinator may intake, release, redirect and close', async () => {
    for (const who of ['shelter:S1', 'volunteer:V1']) {
      expect((await write('POST', '/intake', demo.t[who], { pointId: 'P1', itemType: 'BLANKET', qty: 1 })).status).toBe(403);
      expect((await write('POST', `/runs/${runId}/release`, demo.t[who], { qty: 1 })).status).toBe(403);
      expect((await write('POST', `/runs/${runId}/redirect`, demo.t[who], { destination: 'N2', expectedVersion: 1 })).status).toBe(403);
      expect((await write('POST', `/runs/${runId}/close`, demo.t[who], {})).status).toBe(403);
    }
    expect((await write('POST', '/intake', demo.t.coordinator, { pointId: 'P1', itemType: 'BLANKET', qty: 1 })).status).toBe(200);
  });

  it('only a volunteer may claim, and only a shelter may change a request', async () => {
    expect((await write('POST', '/runs', demo.t.coordinator, { needId: 'N1', sourcePointId: 'P1', qty: 1 })).status).toBe(403);
    expect((await write('POST', '/runs', demo.t['shelter:S1'], { needId: 'N1', sourcePointId: 'P1', qty: 1 })).status).toBe(403);
    expect((await write('PATCH', '/needs/N1', demo.t.coordinator, { requested: 5, expectedVersion: 1 })).status).toBe(403);
    expect((await write('PATCH', '/needs/N1', demo.t['volunteer:V1'], { requested: 5, expectedVersion: 1 })).status).toBe(403);
  });

  it('a shelter may change only its OWN requests', async () => {
    const version = (await stateAs(demo.t['shelter:S1'])).needs.find((n) => n.id === 'N1').version;
    const other = await write('PATCH', '/needs/N2', demo.t['shelter:S1'], { requested: 5, expectedVersion: 1 });
    expect(other).toMatchObject({ status: 403, json: { error: { code: 'FORBIDDEN' } } });
    expect((await write('PATCH', '/needs/N1', demo.t['shelter:S1'], { requested: 8, expectedVersion: version })).status).toBe(200);
    expect((await write('PATCH', '/needs/NOPE', demo.t['shelter:S1'], { requested: 8, expectedVersion: 1 })).status).toBe(404);
  });

  it('a volunteer may touch only their OWN runs', async () => {
    expect((await write('POST', `/runs/${runId}/ack`, demo.t['volunteer:V2'], { instructionVersion: 1 })).status).toBe(403);
    const report = { handoverType: 'PICKUP', qty: 10, seenVersion: 1 };
    expect((await write('PUT', `/runs/${runId}/handovers/1/report`, demo.t['volunteer:V2'], report)).status).toBe(403);
    expect((await write('PUT', `/runs/${runId}/handovers/1/report`, demo.t['volunteer:V1'], report)).status).toBe(200);
  });

  it('who may report what: each role only on its side of each kind of handover', async () => {
    const r = (type, token, extra = {}) =>
      write('PUT', `/runs/${runId}/handovers/1/report`, token, { handoverType: type, qty: 1, seenVersion: 1, ...extra });
    expect((await r('PICKUP', demo.t['shelter:S1'])).status).toBe(403); // shelters are never part of a pickup
    expect((await r('RETURN', demo.t['shelter:S1'])).status).toBe(403);
    expect((await r('DELIVERY', demo.t.coordinator, { needId: 'N1' })).status).toBe(403); // coordinator is never part of a delivery
  });

  it('a shelter reports receipt only for ITS request', async () => {
    const pickup = (token) => write('PUT', `/runs/${runId}/handovers/1/report`, token, { handoverType: 'PICKUP', qty: 10, seenVersion: 1 });
    await pickup(demo.t.coordinator);
    await pickup(demo.t['volunteer:V1']);
    const deliver = (token, needId) =>
      write('PUT', `/runs/${runId}/handovers/2/report`, token, { handoverType: 'DELIVERY', qty: 10, seenVersion: 1, ...(needId ? { needId } : {}) });
    expect((await deliver(demo.t['shelter:S2'], 'N1')).status).toBe(403); // wrong shelter
    expect((await deliver(demo.t['shelter:S1'])).status).toBe(400); // must name the request
    expect((await deliver(demo.t['shelter:S1'], 'N2')).status).toBe(403); // N2 is not S1's
    expect((await deliver(demo.t['shelter:S1'], 'N1')).status).toBe(200);
  });

  it('the reporting side comes from the token, never from the body', async () => {
    const res = await write('PUT', `/runs/${runId}/handovers/1/report`, demo.t['volunteer:V1'], { handoverType: 'PICKUP', qty: 10, seenVersion: 1, side: 'giver' });
    expect(res).toMatchObject({ status: 400, json: { error: { code: 'BAD_INPUT' } } });
    // the volunteer's own report is recorded as the RECEIVER's count of a pickup
    await write('PUT', `/runs/${runId}/handovers/1/report`, demo.t['volunteer:V1'], { handoverType: 'PICKUP', qty: 10, seenVersion: 1 });
    const h = (await stateAs(demo.t['volunteer:V1'])).handovers[0]; // read as the author: a lone count is private
    expect(h.receiverReport.qty).toBe(10);
    expect(h.giverReport).toBeNull();
  });
});

describe('input validation and consistent errors', () => {
  let demo;
  beforeEach(async () => {
    demo = await startDemo();
  });
  const claim = (body, key) => write('POST', '/runs', demo.t['volunteer:V1'], body, key);
  const good = { needId: 'N1', sourcePointId: 'P1', qty: 5 };

  it('requires an Idempotency-Key on every change', async () => {
    for (const key of [undefined, '', 'short', 'has spaces in it', 'x'.repeat(101), 'bad/slash/chars']) {
      const res = await call('POST', '/runs', { token: demo.t['volunteer:V1'], body: good, key });
      expect(res).toMatchObject({ status: 400, json: { ok: false, error: { code: 'BAD_INPUT' } } });
    }
    expect((await stateAs(demo.t.coordinator)).runs).toHaveLength(0);
  });

  it('rejects malformed bodies without touching the database', async () => {
    const writesBefore = db.calls.transactWrite;
    const bad = [
      '{not json',
      '[]',
      '"text"',
      'null',
      { ...good, qty: 0 },
      { ...good, qty: -3 },
      { ...good, qty: 1.5 },
      { ...good, qty: '5' },
      { ...good, qty: 10001 },
      { ...good, qty: null },
      { ...good, itemType: 'BLANKET' }, // unknown field
      { needId: 'N1', qty: 5 }, // missing sourcePointId
      { ...good, needId: '../etc' },
      { ...good, needId: 'x'.repeat(65) },
      { ...good, volunteerId: 'V2' }, // identity may not come from the body
    ];
    for (const body of bad) {
      const res = await claim(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.json).toMatchObject({ ok: false, error: { code: 'BAD_INPUT' } });
      expect(typeof res.json.error.message).toBe('string');
    }
    expect(db.calls.transactWrite).toBe(writesBefore); // nothing was saved for any of them
  });

  it('rejects a body over 4 KB', async () => {
    const res = await claim({ ...good, pad: 'x'.repeat(5000) });
    expect(res.status).toBe(413);
    expect(res.json.error.code).toBe('TOO_LARGE');
  });

  it('validates handover numbers, ids in the address and report values', async () => {
    const t = demo.t['volunteer:V1'];
    const body = { handoverType: 'PICKUP', qty: 1, seenVersion: 1 };
    expect((await write('PUT', '/runs/run-abc/handovers/0x/report', t, body)).status).toBe(404); // not a route at all
    expect((await write('PUT', '/runs/bad%20id/handovers/1/report', t, body)).status).toBe(400);
    expect((await write('PUT', '/runs/run-abc/handovers/1/report', t, { ...body, handoverType: 'THEFT' })).status).toBe(400);
    expect((await write('PUT', '/runs/run-abc/handovers/1/report', t, { ...body, qty: -1 })).status).toBe(400);
    expect((await write('PUT', '/runs/run-abc/handovers/1/report', t, { ...body, seenVersion: 0 })).status).toBe(400);
    expect((await write('PUT', '/runs/run-abc/handovers/1/report', t, { ...body, reportedAt: 'yesterday-ish' })).status).toBe(400);
  });

  it('answers unknown routes and wrong methods with a plain 404', async () => {
    expect((await call('GET', '/nope', { token: demo.t.coordinator })).json.error.code).toBe('ROUTE_NOT_FOUND');
    expect((await call('DELETE', '/runs', { token: demo.t.coordinator })).status).toBe(404);
    expect((await call('GET', '/intake', { token: demo.t.coordinator })).status).toBe(404);
  });

  it('rule refusals use the same error shape, with the rule\'s status, code and plain message', async () => {
    const res = await claim({ ...good, qty: 30 }); // N1 wants only 20
    expect(res).toMatchObject({ status: 409, json: { ok: false, error: { code: 'NEED_TOO_LOW' } } });
    expect(res.json.error.message).toMatch(/Shelter A still needs only 20/);
  });

  it('turns an unexpected failure into a generic 500 that leaks neither data nor the token', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const original = db.query;
    db.query = async () => { throw Object.assign(new Error(`secret details ${demo.t['volunteer:V1']}`), { name: 'KaboomError' }); };
    const res = await claim(good);
    db.query = original;
    expect(res).toMatchObject({ status: 500, json: { ok: false, error: { code: 'INTERNAL' } } });
    expect(JSON.stringify(res.json)).not.toContain('secret');
    expect(JSON.stringify(spy.mock.calls)).not.toContain(demo.t['volunteer:V1']);
    spy.mockRestore();
  });
});

describe('idempotency through the API', () => {
  let demo;
  const good = { needId: 'N1', sourcePointId: 'P1', qty: 5 };
  beforeEach(async () => {
    demo = await startDemo();
  });

  it('a repeated claim (same key, same body) returns the same run and claims once', async () => {
    const t = demo.t['volunteer:V1'];
    const first = await write('POST', '/runs', t, good, 'claim-key-1');
    const again = await write('POST', '/runs', t, good, 'claim-key-1');
    expect(first.status).toBe(201);
    expect(again).toMatchObject({ status: 201, json: { replayed: true, runId: first.json.runId } });
    const state = await stateAs(demo.t.coordinator);
    expect(state.runs).toHaveLength(1);
    expect(state.stock.find((s) => s.pointId === 'P1' && s.itemType === 'BLANKET')).toMatchObject({ available: 35, reserved: 5 });
  });

  it('the same key with a different body is 422 and changes nothing', async () => {
    const t = demo.t['volunteer:V1'];
    await write('POST', '/runs', t, good, 'claim-key-1');
    const clash = await write('POST', '/runs', t, { ...good, qty: 6 }, 'claim-key-1');
    expect(clash).toMatchObject({ status: 422, json: { error: { code: 'IDEMPOTENCY_MISMATCH' } } });
    expect((await stateAs(t)).runs[0].claimed).toBe(5);
  });

  it('two different volunteers may use the same key text independently', async () => {
    const a = await write('POST', '/runs', demo.t['volunteer:V1'], good, 'same-key-text');
    const b = await write('POST', '/runs', demo.t['volunteer:V2'], good, 'same-key-text');
    expect(a.json.runId).not.toBe(b.json.runId);
    expect(b.json.replayed).toBe(false);
  });

  it('a refusal is replayed too: retrying the same key after the world changed cannot suddenly succeed', async () => {
    const t = demo.t['volunteer:V1'];
    const big = { ...good, qty: 30 };
    expect((await write('POST', '/runs', t, big, 'big-claim-1')).json.error.code).toBe('NEED_TOO_LOW');
    const need = (await stateAs(demo.t['shelter:S1'])).needs.find((n) => n.id === 'N1');
    await write('PATCH', '/needs/N1', demo.t['shelter:S1'], { requested: 100, expectedVersion: need.version });
    const retry = await write('POST', '/runs', t, big, 'big-claim-1');
    expect(retry).toMatchObject({ status: 409, json: { replayed: true, error: { code: 'NEED_TOO_LOW' } } });
    expect((await stateAs(t)).runs).toHaveLength(0);
    expect((await write('POST', '/runs', t, big, 'big-claim-2')).status).toBe(201); // a NEW intention
  });

  it('survives a lost response: the retry gets the original answer and nothing is applied twice', async () => {
    const t = demo.t['volunteer:V1'];
    db.loseResponses = 1;
    const res = await write('POST', '/runs', t, good, 'claim-lost-1');
    expect(res).toMatchObject({ status: 201, json: { replayed: true } });
    expect((await stateAs(demo.t.coordinator)).runs).toHaveLength(1);
  });

  it('a stale report goes through and is flagged (the offline-queue case)', async () => {
    const v = demo.t['volunteer:V1'];
    const runId = (await write('POST', '/runs', v, { needId: 'N1', sourcePointId: 'P1', qty: 20 })).json.runId;
    const rep = (type, token, no, qty, extra = {}) => write('PUT', `/runs/${runId}/handovers/${no}/report`, token, { handoverType: type, qty, seenVersion: 1, ...extra });
    await rep('PICKUP', demo.t.coordinator, 1, 20);
    await rep('PICKUP', v, 1, 20);
    const need = (await stateAs(demo.t['shelter:S1'])).needs.find((n) => n.id === 'N1');
    await write('PATCH', '/needs/N1', demo.t['shelter:S1'], { requested: 8, expectedVersion: need.version });
    const late = await rep('DELIVERY', v, 2, 10, { needId: 'N1', reportedAt: new Date(clock.ms - 60_000).toISOString() }); // seenVersion 1, now 2
    expect(late.status).toBe(200);
    expect(late.json.response).toMatchObject({ status: 'WAITING', staleInstruction: true, currentVersion: 2 });
    const h = (await stateAs(v)).handovers.find((x) => x.no === 2); // the author's own view
    expect(h.giverReport).toMatchObject({ qty: 10, stale: true, at: new Date(clock.ms - 60_000).toISOString() });
  });

  it('ignores an implausible client time and uses the server time', async () => {
    const v = demo.t['volunteer:V1'];
    const runId = (await write('POST', '/runs', v, good)).json.runId;
    await write('PUT', `/runs/${runId}/handovers/1/report`, v, { handoverType: 'PICKUP', qty: 5, seenVersion: 1, reportedAt: '2099-01-01T00:00:00Z' });
    const h = (await stateAs(v)).handovers[0];
    expect(h.receiverReport.at).toBe(new Date(clock.ms).toISOString());
  });
});

describe('GET /state is filtered by role', () => {
  let demo;
  beforeEach(async () => {
    demo = await startDemo();
    await write('POST', '/runs', demo.t['volunteer:V1'], { needId: 'N1', sourcePointId: 'P1', qty: 5 });
    await write('POST', '/runs', demo.t['volunteer:V2'], { needId: 'N2', sourcePointId: 'P2', qty: 5 });
  });

  it('coordinator sees everything', async () => {
    const s = await stateAs(demo.t.coordinator);
    expect(s.you).toMatchObject({ role: 'coordinator', name: 'Coordinator' });
    expect(s.stock).toHaveLength(4);
    expect(s.needs).toHaveLength(4);
    expect(s.runs).toHaveLength(2);
    expect(s.runs[0].balance.text).toMatch(/^Claimed 5 = delivered 0/);
  });

  it('a shelter sees only its own requests and the runs heading to them, and no stock', async () => {
    const s = await stateAs(demo.t['shelter:S1']);
    expect(s.needs.map((n) => n.id).sort()).toEqual(['N1', 'N3']);
    expect(s.runs.map((r) => r.destination)).toEqual(['N1']);
    expect(s.stock).toEqual([]);
    expect(s.shelters.map((x) => x.id)).toEqual(['S1']);
    expect(s.runs[0].volunteerName).toBe('Asha');
  });

  it('a volunteer sees the board but only their own runs', async () => {
    const s = await stateAs(demo.t['volunteer:V1']);
    expect(s.needs).toHaveLength(4);
    expect(s.stock).toHaveLength(4);
    expect(s.runs.map((r) => r.volunteerId)).toEqual(['V1']);
  });

  it('the state always satisfies every invariant', async () => {
    const state = stateFromItems(await loadSession(db, demo.sessionId)).state;
    expect(checkInvariants(state)).toEqual([]);
  });
});

describe('the normal journey, through the API only', () => {
  it('claim 20, pick up 20, deliver 20, close', async () => {
    const d = await startDemo();
    const v = d.t['volunteer:V1'];
    const runId = (await write('POST', '/runs', v, { needId: 'N1', sourcePointId: 'P1', qty: 20 })).json.runId;
    const rep = (type, token, no, qty, extra = {}) => write('PUT', `/runs/${runId}/handovers/${no}/report`, token, { handoverType: type, qty, seenVersion: 1, ...extra });

    expect((await rep('PICKUP', d.t.coordinator, 1, 20)).json.response.status).toBe('WAITING');
    expect((await rep('PICKUP', v, 1, 20)).json.response.status).toBe('CONFIRMED');
    await rep('DELIVERY', v, 2, 20, { needId: 'N1' });
    expect((await rep('DELIVERY', d.t['shelter:S1'], 2, 20, { needId: 'N1' })).json.response.status).toBe('CONFIRMED');
    expect((await write('POST', `/runs/${runId}/close`, d.t.coordinator, {})).status).toBe(200);

    const s = await stateAs(d.t['shelter:S1']);
    expect(s.needs.find((n) => n.id === 'N1')).toMatchObject({ delivered: 20, openNeed: 0 });
    expect((await stateAs(d.t.coordinator)).runs[0]).toMatchObject({ state: 'CLOSED', delivered: 20 });
  });

  it('refuses to close while items are unaccounted for (the signature rule, over HTTP)', async () => {
    const d = await startDemo();
    const v = d.t['volunteer:V1'];
    const runId = (await write('POST', '/runs', v, { needId: 'N1', sourcePointId: 'P1', qty: 20 })).json.runId;
    const res = await write('POST', `/runs/${runId}/close`, d.t.coordinator, {});
    expect(res).toMatchObject({ status: 409, json: { error: { code: 'NOT_ACCOUNTED' } } });
  });
});

describe('abuse limits are declared in the template', () => {
  it('throttles POST /sessions harder than the rest of the API', () => {
    const template = readFileSync(new URL('../template.yaml', import.meta.url), 'utf8');
    expect(template).toMatch(/POST \/sessions/);
    expect(template).toMatch(/ThrottlingRateLimit/);
  });
});
