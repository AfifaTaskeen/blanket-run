import { describe, it, expect, beforeEach } from 'vitest';
import { createApp } from '../src/api/app.js';
import { createFakeDynamo } from './fakeDynamo.js';
import { loadSession } from '../src/store/execute.js';
import { stateFromItems } from '../src/store/codec.js';
import { checkInvariants } from '../src/rules/invariants.js';

// Shelter authorization. A shelter may report on a delivery only if that delivery is addressed to it, and
// "addressed to it" is decided from the SERVER's stored state (the run's destination, or the already open
// handover), never from the needId the client sends and never from the run id being secret.
// These tests drive the HTTP layer against the in-memory fake database. Whether the deployed API behaves the
// same is checked separately against the real API.
//
// Demo world: shelter S1 owns N1 (blankets) and N3 (jackets); shelter S2 owns N2 (blankets) and N4 (jackets).

const START = Date.UTC(2026, 11, 19, 10, 0, 0);
let db;
let app;
let counter;

const event = (method, path, { token, body, key } = {}) => ({
  requestContext: { http: { method } },
  rawPath: path,
  headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(key ? { 'idempotency-key': key } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});
async function call(method, path, options = {}) {
  const res = await app.handle(event(method, path, options));
  return { status: res.statusCode, json: JSON.parse(res.body) };
}
const write = (method, path, token, body, key = `key-${String(++counter).padStart(6, '0')}`) => call(method, path, { token, body, key });
const stateAs = async (token) => (await call('GET', '/state', { token })).json;

async function startDemo() {
  const { json } = await call('POST', '/sessions');
  const t = {};
  for (const l of json.links) t[l.subject ? `${l.role}:${l.subject}` : l.role] = l.token;
  return { sessionId: json.sessionId, t };
}

// Everything stored for a session (items and request records), as plain JSON, to prove a refusal changed nothing.
const snapshot = async (sessionId) => JSON.stringify(await loadSession(db, sessionId));

// Asha claims `qty` for `needId` from North Hub and the pickup is confirmed by both sides: she is now carrying.
async function carrying({ qty = 20, needId = 'N1' } = {}) {
  const d = await startDemo();
  const { t } = d;
  const runId = (await write('POST', '/runs', t['volunteer:V1'], { needId, sourcePointId: 'P1', qty })).json.runId;
  const run = async () => (await stateAs(t.coordinator)).runs.find((r) => r.id === runId);
  const rep = async (type, token, no, q, extra = {}) =>
    write('PUT', `/runs/${runId}/handovers/${no}/report`, token, { handoverType: type, qty: q, seenVersion: (await run()).instructionVersion, ...extra });
  await rep('PICKUP', t.coordinator, 1, qty);
  await rep('PICKUP', t['volunteer:V1'], 1, qty);
  const redirect = async (destination) => write('POST', `/runs/${runId}/redirect`, t.coordinator, { destination, expectedVersion: (await run()).version });
  const ack = async () => write('POST', `/runs/${runId}/ack`, t['volunteer:V1'], { instructionVersion: (await run()).instructionVersion });
  return { d, t, runId, run, rep, redirect, ack, sessionId: d.sessionId };
}

const invariantsHold = async (sessionId) => expect(checkInvariants(stateFromItems(await loadSession(db, sessionId)).state)).toEqual([]);

beforeEach(() => {
  db = createFakeDynamo();
  counter = 0;
  app = createApp({ db, now: () => START, sleep: async () => {} });
});

describe('another shelter cannot open a delivery handover', () => {
  it('Shelter B (S2) is refused on a run heading to Shelter A, and nothing at all changes', async () => {
    const r = await carrying();
    const before = await snapshot(r.sessionId);
    // The attack that worked on the live API: S2 uses its OWN request (N2) on Asha's run.
    const res = await r.rep('DELIVERY', r.t['shelter:S2'], 2, 0, { needId: 'N2' });
    expect(res.status).toBe(403);
    expect(res.json.error.code).toBe('FORBIDDEN');
    expect(await snapshot(r.sessionId)).toBe(before); // no handover, no run change, no request record, no stock
    const run = await r.run();
    expect(run.openHandoverNo).toBeNull();
    await invariantsHold(r.sessionId);
  });

  it('the legitimate delivery is not blocked afterwards', async () => {
    const r = await carrying();
    await r.rep('DELIVERY', r.t['shelter:S2'], 2, 0, { needId: 'N2' }); // refused
    const volunteer = await r.rep('DELIVERY', r.t['volunteer:V1'], 2, 20, { needId: 'N1' });
    expect(volunteer.status).toBe(200);
    const shelter = await r.rep('DELIVERY', r.t['shelter:S1'], 2, 20, { needId: 'N1' });
    expect(shelter.status).toBe(200);
    const state = await stateAs(r.t.coordinator);
    expect(state.needs.find((n) => n.id === 'N1').delivered).toBe(20);
    await invariantsHold(r.sessionId);
  });

  it('a forged needId does not help: naming the other shelter\'s own request, or one of its own, is still refused', async () => {
    const r = await carrying();
    const before = await snapshot(r.sessionId);
    for (const needId of ['N1', 'N2', 'N3', 'N4']) {
      const res = await r.rep('DELIVERY', r.t['shelter:S2'], 2, 5, { needId });
      expect(res.status, `needId ${needId}`).toBe(403);
    }
    expect(await snapshot(r.sessionId)).toBe(before);
  });
});

describe('another shelter cannot report against an existing handover', () => {
  it('with its own needId (a mismatch) or with the real one (not its request): refused, nothing changes', async () => {
    const r = await carrying();
    expect((await r.rep('DELIVERY', r.t['volunteer:V1'], 2, 20, { needId: 'N1' })).status).toBe(200); // Asha opens it
    const before = await snapshot(r.sessionId);
    const own = await r.rep('DELIVERY', r.t['shelter:S2'], 2, 7, { needId: 'N2' });
    expect(own.status).toBe(403); // it used to be a 409 mismatch that leaked "this is an open delivery for N1"
    expect(own.json.error.message).not.toMatch(/N1/);
    const real = await r.rep('DELIVERY', r.t['shelter:S2'], 2, 7, { needId: 'N1' });
    expect(real.status).toBe(403);
    expect(await snapshot(r.sessionId)).toBe(before);
    const handover = (await stateAs(r.t['volunteer:V1'])).handovers.find((h) => h.no === 2);
    expect(handover.status).toBe('WAITING');
    expect(handover.receiverReport).toBeNull();
  });
});

describe('the right shelter still works', () => {
  it('the destination shelter reports and the handover confirms', async () => {
    const r = await carrying();
    expect((await r.rep('DELIVERY', r.t['shelter:S1'], 2, 20, { needId: 'N1' })).status).toBe(200);
    const confirmed = await r.rep('DELIVERY', r.t['volunteer:V1'], 2, 20, { needId: 'N1' });
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.response.status).toBe('CONFIRMED');
    await invariantsHold(r.sessionId);
  });

  it('a volunteer may name a different request of the same item; that request\'s shelter can then report', async () => {
    // Asha carries 12 for N1 but hands them to Shelter B's request (N2) at the door.
    const r = await carrying({ qty: 12 });
    expect((await r.rep('DELIVERY', r.t['volunteer:V1'], 2, 12, { needId: 'N2' })).status).toBe(200);
    const s2 = await r.rep('DELIVERY', r.t['shelter:S2'], 2, 12, { needId: 'N2' });
    expect(s2.status).toBe(200);
    expect(s2.json.response.status).toBe('CONFIRMED');
    await invariantsHold(r.sessionId);
  });
});

describe('after a redirect, authority follows the new destination', () => {
  it('the full recovery: S1 gets 8, the 12 are redirected, and only S2 may report the second delivery', async () => {
    const r = await carrying();
    const need = (await stateAs(r.t['shelter:S1'])).needs.find((n) => n.id === 'N1');
    expect((await write('PATCH', '/needs/N1', r.t['shelter:S1'], { requested: 8, expectedVersion: need.version })).status).toBe(200);
    await r.ack();
    expect((await r.rep('DELIVERY', r.t['volunteer:V1'], 2, 8, { needId: 'N1' })).status).toBe(200);
    expect((await r.rep('DELIVERY', r.t['shelter:S1'], 2, 8, { needId: 'N1' })).status).toBe(200); // confirmed, 12 remain
    expect((await r.redirect('N2')).status).toBe(200);
    await r.ack();

    // Shelter A is no longer the destination: it cannot open the next handover, even with its own request.
    const before = await snapshot(r.sessionId);
    expect((await r.rep('DELIVERY', r.t['shelter:S1'], 3, 0, { needId: 'N1' })).status).toBe(403);
    expect((await r.rep('DELIVERY', r.t['shelter:S1'], 3, 0, { needId: 'N2' })).status).toBe(403);
    expect(await snapshot(r.sessionId)).toBe(before);

    // Shelter B is.
    expect((await r.rep('DELIVERY', r.t['shelter:S2'], 3, 12, { needId: 'N2' })).status).toBe(200);
    expect((await r.rep('DELIVERY', r.t['volunteer:V1'], 3, 12, { needId: 'N2' })).status).toBe(200);
    expect((await write('POST', `/runs/${r.runId}/close`, r.t.coordinator, {})).status).toBe(200);
    const state = await stateAs(r.t.coordinator);
    expect(state.needs.find((n) => n.id === 'N1').delivered).toBe(8);
    expect(state.needs.find((n) => n.id === 'N2').delivered).toBe(12);
    await invariantsHold(r.sessionId);
  });

  it('a refusal is about the caller, so it is not remembered: the same key works once the run is redirected to them', async () => {
    const r = await carrying({ qty: 12 });
    const key = 'retry-after-redirect-0001';
    const body = { handoverType: 'DELIVERY', qty: 12, seenVersion: 1, needId: 'N2' };
    const first = await write('PUT', `/runs/${r.runId}/handovers/2/report`, r.t['shelter:S2'], body, key);
    expect(first.status).toBe(403);
    expect((await r.redirect('N2')).status).toBe(200);
    const run = await r.run();
    const again = await write('PUT', `/runs/${r.runId}/handovers/2/report`, r.t['shelter:S2'], { ...body, seenVersion: run.instructionVersion }, `${key}-b`);
    expect(again.status).toBe(200);
    // (the very same key and body is also never served from a stored 403:)
    const same = await write('PUT', `/runs/${r.runId}/handovers/2/report`, r.t['shelter:S2'], body, key);
    expect(same.status).not.toBe(403);
  });

  it('a run sent back to the collection centre is addressed to no shelter', async () => {
    const r = await carrying();
    expect((await r.redirect('COLLECTION')).status).toBe(200);
    const before = await snapshot(r.sessionId);
    for (const shelter of ['shelter:S1', 'shelter:S2']) {
      const res = await r.rep('DELIVERY', r.t[shelter], 2, 20, { needId: shelter === 'shelter:S1' ? 'N1' : 'N2' });
      expect(res.status, shelter).toBe(403);
    }
    expect(await snapshot(r.sessionId)).toBe(before);
  });
});

describe('concurrent destination changes cannot bypass the check', () => {
  // The hook runs another request after the store has READ the session and before it WRITES, like a second user.
  it('Shelter A\'s report was authorised on a read that the coordinator\'s redirect then made out of date', async () => {
    const r = await carrying({ qty: 12 });
    const runBefore = await r.run();
    const redirectBody = { destination: 'N2', expectedVersion: runBefore.version };
    let fired = false;
    db.beforeTransact = async () => {
      if (fired) return;
      fired = true;
      const hook = db.beforeTransact;
      db.beforeTransact = null; // do not interfere with the competitor itself
      const res = await write('POST', `/runs/${r.runId}/redirect`, r.t.coordinator, redirectBody);
      expect(res.status).toBe(200);
      db.beforeTransact = hook;
    };
    const res = await r.rep('DELIVERY', r.t['shelter:S1'], 2, 12, { needId: 'N1' });
    db.beforeTransact = null;
    expect(fired).toBe(true);
    // The store saw the run change, read again, and the check then ran against the NEW destination.
    expect(res.status).toBe(403);
    const state = await stateAs(r.t.coordinator);
    const run = state.runs.find((x) => x.id === r.runId);
    expect(run.destination).toBe('N2');
    expect(run.openHandoverNo).toBeNull();
    expect(state.handovers.filter((h) => h.type === 'DELIVERY')).toHaveLength(0);
    await invariantsHold(r.sessionId);
  });

  it('the other way round: Shelter B is authorised, then the run is redirected away from it before its write lands', async () => {
    const r = await carrying({ qty: 12 });
    expect((await r.redirect('N2')).status).toBe(200); // the run now heads to Shelter B
    const runBefore = await r.run();
    let fired = false;
    db.beforeTransact = async () => {
      if (fired) return;
      fired = true;
      const hook = db.beforeTransact;
      db.beforeTransact = null;
      const back = await write('POST', `/runs/${r.runId}/redirect`, r.t.coordinator, { destination: 'N1', expectedVersion: runBefore.version });
      expect(back.status).toBe(200);
      db.beforeTransact = hook;
    };
    const res = await r.rep('DELIVERY', r.t['shelter:S2'], 2, 12, { needId: 'N2' });
    db.beforeTransact = null;
    expect(fired).toBe(true); // B WAS authorised on the first read, so a write was attempted
    expect(res.status).toBe(403); // the write was cancelled by the run's new version; the retry saw destination N1
    const state = await stateAs(r.t.coordinator);
    expect(state.runs.find((x) => x.id === r.runId).destination).toBe('N1');
    expect(state.handovers.filter((h) => h.type === 'DELIVERY')).toHaveLength(0);
    await invariantsHold(r.sessionId);
  });

  it('a refused shelter never reaches the database write, so there is no window to exploit', async () => {
    const r = await carrying({ qty: 12 });
    let writes = 0;
    db.beforeTransact = async () => { writes += 1; };
    const res = await r.rep('DELIVERY', r.t['shelter:S2'], 2, 12, { needId: 'N2' });
    db.beforeTransact = null;
    expect(res.status).toBe(403);
    expect(writes).toBe(0);
  });
});

describe('sessions and other roles', () => {
  it('a shelter token from one session cannot act on a run in another session', async () => {
    const a = await carrying();
    const b = await carrying();
    const before = await snapshot(b.sessionId);
    const res = await write('PUT', `/runs/${b.runId}/handovers/2/report`, a.t['shelter:S1'], { handoverType: 'DELIVERY', qty: 0, seenVersion: 1, needId: 'N1' });
    expect([403, 404]).toContain(res.status);
    expect(await snapshot(b.sessionId)).toBe(before);
    expect((await stateAs(a.t['shelter:S1'])).runs.map((x) => x.id)).not.toContain(b.runId);
  });

  it('the coordinator cannot report a delivery, and a shelter cannot report a pickup or a return', async () => {
    const r = await carrying();
    const before = await snapshot(r.sessionId);
    expect((await r.rep('DELIVERY', r.t.coordinator, 2, 20, { needId: 'N1' })).status).toBe(403);
    expect((await r.rep('PICKUP', r.t['shelter:S1'], 2, 20)).status).toBe(403);
    expect((await r.rep('RETURN', r.t['shelter:S1'], 2, 20)).status).toBe(403);
    expect(await snapshot(r.sessionId)).toBe(before);
  });

  it('another volunteer cannot report on Asha\'s run, and Asha and the coordinator still can where they should', async () => {
    const r = await carrying();
    const before = await snapshot(r.sessionId);
    expect((await r.rep('DELIVERY', r.t['volunteer:V2'], 2, 20, { needId: 'N1' })).status).toBe(403);
    expect(await snapshot(r.sessionId)).toBe(before);
    expect((await r.rep('DELIVERY', r.t['volunteer:V1'], 2, 20, { needId: 'N1' })).status).toBe(200);
    // coordinator receives a return
    const r2 = await carrying();
    expect((await r2.redirect('COLLECTION')).status).toBe(200);
    expect((await r2.rep('RETURN', r2.t['volunteer:V1'], 2, 20)).status).toBe(200);
    expect((await r2.rep('RETURN', r2.t.coordinator, 2, 20)).status).toBe(200);
    await invariantsHold(r2.sessionId);
  });
});
