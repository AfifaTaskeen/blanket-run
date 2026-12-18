import { describe, it, expect, beforeEach } from 'vitest';
import { createApp } from '../src/api/app.js';
import { handoverView } from '../src/api/views.js';
import { createFakeDynamo } from './fakeDynamo.js';
import { loadSession } from '../src/store/execute.js';
import { stateFromItems } from '../src/store/codec.js';
import { checkInvariants } from '../src/rules/invariants.js';

// Independent counts: while a handover has only one count, nobody but its author may learn the number.
// These tests drive the HTTP layer against the in-memory fake database. They prove the API's filtering
// logic; the live deployment is checked separately against the real API.

const START = Date.UTC(2026, 11, 18, 10, 0, 0);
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

// A run for Shelter A (N1) with 20 blankets picked up, ready for its delivery handover (number 2).
async function carryingRun() {
  const d = await startDemo();
  const v = d.t['volunteer:V1'];
  const runId = (await write('POST', '/runs', v, { needId: 'N1', sourcePointId: 'P1', qty: 20 })).json.runId;
  const rep = (type, token, no, qty, extra = {}) => write('PUT', `/runs/${runId}/handovers/${no}/report`, token, { handoverType: type, qty, seenVersion: 1, ...extra });
  await rep('PICKUP', d.t.coordinator, 1, 20);
  await rep('PICKUP', v, 1, 20);
  const delivery = (token, qty) => rep('DELIVERY', token, 2, qty, { needId: 'N1' });
  const handoverOf = async (token, no = 2) => (await stateAs(token)).handovers.find((h) => h.no === no);
  return { d, v, runId, rep, delivery, handoverOf, shelter: d.t['shelter:S1'], coordinator: d.t.coordinator };
}

beforeEach(() => {
  db = createFakeDynamo();
  counter = 0;
  app = createApp({ db, now: () => START, sleep: async () => {} });
});

const HIDDEN = { qty: null, hidden: true };

describe('a lone delivery count stays with its author', () => {
  it('volunteer reports first: shelter and coordinator cannot see the number, the volunteer can', async () => {
    const r = await carryingRun();
    await r.delivery(r.v, 17);

    const forShelter = await r.handoverOf(r.shelter);
    expect(forShelter).toMatchObject({ status: 'WAITING', giverReport: HIDDEN, receiverReport: null, history: [] });
    expect(JSON.stringify(forShelter)).not.toMatch(/\b17\b/);

    const forCoordinator = await r.handoverOf(r.coordinator); // a bystander on deliveries
    expect(forCoordinator).toMatchObject({ giverReport: HIDDEN, receiverReport: null });
    expect(JSON.stringify(forCoordinator)).not.toMatch(/\b17\b/);

    const forVolunteer = await r.handoverOf(r.v);
    expect(forVolunteer.giverReport.qty).toBe(17);
  });

  it('shelter reports first: volunteer and coordinator cannot see the number, the shelter can', async () => {
    const r = await carryingRun();
    await r.delivery(r.shelter, 13);

    const forVolunteer = await r.handoverOf(r.v);
    expect(forVolunteer).toMatchObject({ status: 'WAITING', receiverReport: HIDDEN, giverReport: null });
    expect(JSON.stringify(forVolunteer)).not.toMatch(/\b13\b/);

    const forCoordinator = await r.handoverOf(r.coordinator);
    expect(JSON.stringify(forCoordinator)).not.toMatch(/\b13\b/);

    expect((await r.handoverOf(r.shelter)).receiverReport.qty).toBe(13);
  });

  it('the report response never carries the other side\'s count before both have reported', async () => {
    const r = await carryingRun();
    const first = await r.delivery(r.shelter, 13);
    expect(first.json.response).toMatchObject({ status: 'WAITING', receiverQty: 13, giverQty: null });
    // a repeat of the same request (a lost response) gets the same, still without the other count
    const again = await r.delivery(r.shelter, 13);
    expect(again.json.response).toMatchObject({ status: 'WAITING', giverQty: null });
  });

  it('a correction while waiting keeps the superseded count private too', async () => {
    const r = await carryingRun();
    await r.delivery(r.v, 17);
    await r.delivery(r.v, 16); // 17 moves into history

    const forShelter = await r.handoverOf(r.shelter);
    expect(forShelter.history).toEqual([]);
    expect(JSON.stringify(forShelter)).not.toMatch(/\b1[67]\b/);

    const forVolunteer = await r.handoverOf(r.v);
    expect(forVolunteer.giverReport.qty).toBe(16);
    expect(forVolunteer.history).toMatchObject([{ side: 'giver', qty: 17 }]); // your own history is yours
  });
});

describe('a lone pickup count stays with its author', () => {
  it('coordinator reports first: the volunteer cannot see the number', async () => {
    const d = await startDemo();
    const v = d.t['volunteer:V1'];
    const runId = (await write('POST', '/runs', v, { needId: 'N1', sourcePointId: 'P1', qty: 20 })).json.runId;
    await write('PUT', `/runs/${runId}/handovers/1/report`, d.t.coordinator, { handoverType: 'PICKUP', qty: 19, seenVersion: 1 });

    const forVolunteer = (await stateAs(v)).handovers[0];
    expect(forVolunteer).toMatchObject({ status: 'WAITING', giverReport: HIDDEN, receiverReport: null });
    expect(JSON.stringify(forVolunteer)).not.toMatch(/\b19\b/);
    expect((await stateAs(d.t.coordinator)).handovers[0].giverReport.qty).toBe(19);
  });

  it('volunteer reports first: the coordinator cannot see the number', async () => {
    const d = await startDemo();
    const v = d.t['volunteer:V1'];
    const runId = (await write('POST', '/runs', v, { needId: 'N1', sourcePointId: 'P1', qty: 20 })).json.runId;
    await write('PUT', `/runs/${runId}/handovers/1/report`, v, { handoverType: 'PICKUP', qty: 18, seenVersion: 1 });

    const forCoordinator = (await stateAs(d.t.coordinator)).handovers[0];
    expect(forCoordinator).toMatchObject({ status: 'WAITING', receiverReport: HIDDEN, giverReport: null });
    expect(JSON.stringify(forCoordinator)).not.toMatch(/\b18\b/);
    expect((await stateAs(v)).handovers[0].receiverReport.qty).toBe(18);
  });
});

describe('every role and handover type (unit)', () => {
  const lone = (type, side, qty = 7) => ({
    id: 'R1#1', runId: 'R1', no: 1, type, status: 'WAITING', reason: null, confirmedQty: null,
    giverReport: side === 'giver' ? { qty, at: 't', seenVersion: 1, stale: false } : null,
    receiverReport: side === 'receiver' ? { qty, at: 't', seenVersion: 1, stale: false } : null,
    history: [{ side, qty: 99 }],
  });
  const roles = ['coordinator', 'shelter', 'volunteer'];
  const authors = { PICKUP: { giver: 'coordinator', receiver: 'volunteer' }, DELIVERY: { giver: 'volunteer', receiver: 'shelter' }, RETURN: { giver: 'volunteer', receiver: 'coordinator' } };

  for (const type of ['PICKUP', 'DELIVERY', 'RETURN']) {
    for (const side of ['giver', 'receiver']) {
      it(`${type}: only the ${authors[type][side]} sees a lone ${side} count`, () => {
        for (const role of roles) {
          const view = handoverView(lone(type, side), role);
          const field = side === 'giver' ? 'giverReport' : 'receiverReport';
          if (role === authors[type][side]) {
            expect(view[field].qty).toBe(7);
            expect(view.history).toHaveLength(1);
          } else {
            expect(view[field]).toEqual(HIDDEN);
            expect(view.history).toEqual([]);
          }
        }
      });
    }
  }

  it('redaction never changes the stored handover', () => {
    const original = lone('DELIVERY', 'giver');
    handoverView(original, 'shelter');
    expect(original.giverReport.qty).toBe(7);
    expect(original.history).toHaveLength(1);
  });

  it('shows both counts and history to everyone once both have reported', () => {
    const both = { ...lone('DELIVERY', 'giver'), status: 'DISPUTED', receiverReport: { qty: 5 } };
    for (const role of roles) expect(handoverView(both, role)).toBe(both);
  });
});

describe('after both reports: the discrepancy is visible and a recount works', () => {
  it('shows both counts to both sides and the coordinator, then settles after a recount', async () => {
    const r = await carryingRun();
    await r.delivery(r.v, 17);
    const second = await r.delivery(r.shelter, 13);
    expect(second.json.response).toMatchObject({ status: 'DISPUTED', giverQty: 17, receiverQty: 13 });

    for (const token of [r.v, r.shelter, r.coordinator]) {
      const h = await r.handoverOf(token);
      expect(h).toMatchObject({ status: 'DISPUTED', reason: 'QTY_DIFFERENT', giverReport: { qty: 17 }, receiverReport: { qty: 13 } });
    }

    // The volunteer recounts and now agrees: stock moves, and only now.
    const recount = await r.delivery(r.v, 13);
    expect(recount.json.response).toMatchObject({ status: 'CONFIRMED', confirmedQty: 13 });
    const need = (await stateAs(r.shelter)).needs.find((n) => n.id === 'N1');
    expect(need.delivered).toBe(13);
    const history = (await r.handoverOf(r.shelter)).history;
    expect(history).toMatchObject([{ side: 'giver', qty: 17 }]); // the earlier count is on record
  });

  it('a stock move happens only on the second matching report', async () => {
    const r = await carryingRun();
    await r.delivery(r.v, 13);
    expect((await stateAs(r.shelter)).needs.find((n) => n.id === 'N1').delivered).toBe(0);
    await r.delivery(r.shelter, 13);
    expect((await stateAs(r.shelter)).needs.find((n) => n.id === 'N1').delivered).toBe(13);
  });
});

describe('isolation and invariants', () => {
  it('another volunteer and another shelter never see this handover', async () => {
    const r = await carryingRun();
    await r.delivery(r.v, 17);
    expect((await stateAs(r.d.t['volunteer:V2'])).handovers).toEqual([]);
    expect((await stateAs(r.d.t['shelter:S2'])).handovers).toEqual([]);
  });

  it('a different session cannot see it', async () => {
    const r = await carryingRun();
    await r.delivery(r.v, 17);
    const other = await startDemo();
    expect((await stateAs(other.t.coordinator)).handovers).toEqual([]);
    expect((await stateAs(other.t['shelter:S1'])).handovers).toEqual([]);
  });

  it('filtering changes only the view: the database keeps the real counts and every invariant holds', async () => {
    const r = await carryingRun();
    await r.delivery(r.v, 17);
    await stateAs(r.shelter);
    await stateAs(r.coordinator);
    const state = stateFromItems(await loadSession(db, r.d.sessionId)).state;
    expect(state.handovers[`${r.runId}#2`].giverReport.qty).toBe(17);
    expect(checkInvariants(state)).toEqual([]);
  });

  it('closure is still refused while 20 are unaccounted for, and works once reconciled', async () => {
    const r = await carryingRun();
    expect((await write('POST', `/runs/${r.runId}/close`, r.coordinator, {})).json.error.code).toBe('NOT_ACCOUNTED');
    await r.delivery(r.v, 20);
    await r.delivery(r.shelter, 20);
    expect((await write('POST', `/runs/${r.runId}/close`, r.coordinator, {})).status).toBe(200);
  });
});
