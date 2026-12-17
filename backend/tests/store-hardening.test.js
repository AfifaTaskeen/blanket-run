import { describe, it, expect, beforeEach } from 'vitest';
import { executeCommand, loadSession } from '../src/store/execute.js';
import { stateFromItems } from '../src/store/codec.js';
import { seedSession } from '../src/store/seed.js';
import { pk, reqSk } from '../src/store/keys.js';
import { checkInvariants } from '../src/rules/invariants.js';
import { createFakeDynamo } from './fakeDynamo.js';

// Chunk 2A review round: pagination, what is remembered about refusals and no-ops, and records that appear
// between our read and our write. In-memory fake only; real DynamoDB is checked in Chunk 2C.

const NOW = 1_800_000_000;
const noSleep = async () => {};
let db;
let n;

beforeEach(async () => {
  db = createFakeDynamo();
  n = 0;
  await seedSession(db, 'S-1', NOW);
});

const claim = (runId, qty = 5, needId = 'N1', sourcePointId = 'P1', volunteerId = 'V1') => ({ type: 'CLAIM', runId, volunteerId, needId, sourcePointId, qty });
const exec = (command, { sessionId = 'S-1', actorId = 'volunteer:V1', requestId = `req-${++n}`, payload = command, ...rest } = {}) =>
  executeCommand({ db, sessionId, actorId, requestId, payload, command, sleep: noSleep, nowSeconds: NOW + 1000, ...rest });
const stateOf = async () => stateFromItems(await loadSession(db, 'S-1')).state;
const rowOf = (sk) => db.table.get(`${pk('S-1')}|${sk}`);
const reqRows = () => db.rowsOf(pk('S-1')).filter((r) => r.SK.startsWith('REQ#'));

// Run a competing request exactly once, in the gap between the store's read and its write.
const interfereOnWrite = (competing) => {
  db.beforeTransact = async () => {
    db.beforeTransact = null;
    await competing();
  };
};

describe('1. pagination can never hand the rules an incomplete or mixed session', () => {
  it('follows every page (page size 1) and the state is complete', async () => {
    db.pageSize = 1;
    await exec(claim('r1', 5));
    const state = await stateOf();
    expect(Object.keys(state.stock)).toHaveLength(4);
    expect(Object.keys(state.needs)).toHaveLength(4);
    expect(Object.keys(state.runs)).toEqual(['r1']);
    expect(checkInvariants(state)).toEqual([]);
  });

  it('detects a mixed read (items from before and after another write) and reads again', async () => {
    db.pageSize = 2;
    // After the FIRST page is read, another volunteer's claim commits. Our later pages then show the new
    // run and stock, but page one's need item is the old version: stock, run and need disagree.
    let fired = false;
    db.afterPage = async ({ startKey }) => {
      if (fired || startKey) return;
      fired = true;
      db.afterPage = null;
      await exec(claim('rB', 5, 'N1', 'P1', 'V2'), { actorId: 'volunteer:V2' });
    };
    const result = await exec(claim('rA', 5));
    expect(result).toMatchObject({ ok: true });
    const state = await stateOf();
    expect(Object.keys(state.runs).sort()).toEqual(['rA', 'rB']); // both saved, none lost
    expect(state.stock['P1#BLANKET']).toMatchObject({ available: 30, reserved: 10 });
    expect(checkInvariants(state)).toEqual([]);
  });

  it('gives up with a clear error if the state stays inconsistent (never decides on it)', async () => {
    // Corrupt the stored data: a run exists but the stock/need totals do not add up.
    db.put({ PK: pk('S-1'), SK: 'RUN#ghost', id: 'ghost', volunteerId: 'V1', sourcePointId: 'P1', itemType: 'BLANKET', destination: 'N1', claimed: 5, reserved: 5, carried: 0, delivered: 0, returned: 0, released: 0, instructionVersion: 1, ackedVersion: 1, openHandoverNo: null, nextHandoverNo: 1, state: 'CLAIMED', version: 1, expiresAt: NOW + 86400 });
    const writes = db.calls.transactWrite;
    const result = await exec(claim('r1', 5), { maxAttempts: 3 });
    expect(result).toMatchObject({ ok: false, status: 503, code: 'STATE_INCONSISTENT' });
    expect(db.calls.transactWrite).toBe(writes); // nothing was written on top of bad data
  });

  it('stops a pager that never ends instead of looping forever', async () => {
    db.stuckPaging = true;
    await expect(exec(claim('r1', 5))).rejects.toThrow(/pages/);
  });

  it('treats an expired session as gone (TTL deletes lazily, so the code checks the clock)', async () => {
    const result = await exec(claim('r1', 5), { nowSeconds: NOW + 86400 + 1 });
    expect(result).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    expect(db.calls.transactWrite).toBe(1); // only the seed
  });
});

describe('2. idempotency: every decided outcome is remembered, so a repeated id can never mutate later', () => {
  const report = (qty, side = 'giver') => ({ type: 'REPORT', runId: 'r1', handoverNo: 1, handoverType: 'PICKUP', side, qty, seenVersion: 1 });

  it('a refusal is remembered: the same id after the state changed is still refused, creating no run', async () => {
    const refused = await exec(claim('r1', 30, 'N1', 'P1'), { requestId: 'A' }); // needs more than the need of 20
    expect(refused).toMatchObject({ ok: false, code: 'NEED_TOO_LOW' });

    // The situation changes: the shelter now wants far more, so the same claim WOULD succeed now.
    const needVersion = (await stateOf()).needs.N1.version;
    await exec({ type: 'CHANGE_NEED', needId: 'N1', requested: 100, expectedVersion: needVersion }, { actorId: 'shelter:S1' });

    const again = await exec(claim('r1', 30, 'N1', 'P1'), { requestId: 'A' });
    expect(again).toMatchObject({ ok: false, code: 'NEED_TOO_LOW', replayed: true });
    expect((await stateOf()).runs).toEqual({}); // no surprise claim
    // a NEW request id is a new intent and works
    expect(await exec(claim('r1', 30, 'N1', 'P1'), { requestId: 'B' })).toMatchObject({ ok: true, replayed: false });
  });

  it('a no-op is remembered: a delayed duplicate cannot undo a later correction', async () => {
    await exec(claim('r1', 5));
    await exec(report(5, 'giver'), { requestId: 'first', actorId: 'coordinator' });
    // the same count again (e.g. a double tap) is a no-op...
    const noop = await exec(report(5, 'giver'), { requestId: 'tap2', actorId: 'coordinator' });
    expect(noop.ok).toBe(true);
    // ...then the giver corrects their count to 4 with a different request...
    await exec(report(4, 'giver'), { requestId: 'fix', actorId: 'coordinator' });
    expect(rowOf('HANDOVER#r1#1').giverReport.qty).toBe(4);
    // ...and now the old double-tap request arrives AGAIN, late. It must replay "no-op", not set 5.
    const late = await exec(report(5, 'giver'), { requestId: 'tap2', actorId: 'coordinator' });
    expect(late).toMatchObject({ ok: true, replayed: true });
    expect(rowOf('HANDOVER#r1#1').giverReport.qty).toBe(4);
  });

  it('a refusal is only recorded together with a consistent read (it is checked like a write)', async () => {
    // Stock is 40 at P1. Claim 45 is refused. If stock changes between our read and our write, the recorded
    // refusal would be wrong, so the write must conflict and the request be decided again.
    interfereOnWrite(() => exec({ type: 'INTAKE', pointId: 'P1', itemType: 'BLANKET', qty: 20 }, { actorId: 'coordinator' }));
    const result = await exec(claim('r1', 25, 'N1', 'P1'), { requestId: 'A' });
    // after the intake there are 60 blankets, but the need is only 20, so the answer is still a refusal,
    // now for the right reason, based on fresh data:
    expect(result).toMatchObject({ ok: false, code: 'NEED_TOO_LOW' });
    expect(reqRows().map((r) => r.SK)).toContain(reqSk('volunteer:V1', 'A'));
    expect(db.calls.transactWrite).toBe(1 + 1 + 1 + 1); // seed, intake, our failed attempt, our retry
  });

  it('does NOT remember transient failures: after CONFLICT_RETRY the same id can still run', async () => {
    let i = 0;
    db.beforeTransact = async () => {
      const hook = db.beforeTransact;
      db.beforeTransact = null;
      await exec(claim(`rival-${(i += 1)}`, 1, 'N1', 'P1', 'V2'), { actorId: 'volunteer:V2' });
      db.beforeTransact = hook;
    };
    const gaveUp = await exec(claim('mine', 1), { requestId: 'A', maxAttempts: 2 });
    expect(gaveUp).toMatchObject({ ok: false, code: 'CONFLICT_RETRY' });
    expect(rowOf(reqSk('volunteer:V1', 'A'))).toBeUndefined();
    db.beforeTransact = null;
    expect(await exec(claim('mine', 1), { requestId: 'A' })).toMatchObject({ ok: true, replayed: false });
  });

  it('does not remember a payload mismatch (it is an error about the request id, not an outcome)', async () => {
    await exec(claim('r1', 5), { requestId: 'A' });
    const rows = reqRows().length;
    await exec(claim('r1', 6), { requestId: 'A' });
    expect(reqRows()).toHaveLength(rows);
  });

  it('a no-op or refusal still replays after a lost response', async () => {
    db.loseResponses = 1;
    const result = await exec(claim('r1', 500), { requestId: 'A' });
    expect(result).toMatchObject({ ok: false, code: 'INSUFFICIENT_STOCK', replayed: true });
  });
});

describe('3. records that appear between our read and our write cannot slip past the checks', () => {
  it('a request we found MISSING is checked as still missing', async () => {
    // P3 has no stock row, so a claim from it is refused ("0 available"). While we decide, an intake
    // creates that stock row. Our refusal was based on "does not exist", so it must not be saved.
    const world = (await stateOf()).meta.points;
    expect(world.P3).toBeUndefined();
    db.put({ PK: pk('S-1'), SK: 'META', points: { ...world, P3: { name: 'East Hub', area: 'East' } }, shelters: (await stateOf()).meta.shelters, volunteers: (await stateOf()).meta.volunteers, expiresAt: NOW + 86400 });
    interfereOnWrite(() => exec({ type: 'INTAKE', pointId: 'P3', itemType: 'BLANKET', qty: 30 }, { actorId: 'coordinator' }));
    const result = await exec(claim('r1', 10, 'N1', 'P3'));
    expect(result).toMatchObject({ ok: true }); // decided again on fresh data, where the stock exists
    expect((await stateOf()).stock['P3#BLANKET']).toMatchObject({ available: 20, reserved: 10 });
  });

  it('a new run heading to a request, created while a shelter changes that request, is not missed', async () => {
    const needVersion = (await stateOf()).needs.N1.version;
    // The shelter lowers N1 from 20 to 8. In the gap, someone claims 5 for N1 (a NEW run). The change must
    // be decided again so that new run also gets its instruction raised.
    interfereOnWrite(() => exec(claim('rNew', 5, 'N1', 'P1', 'V2'), { actorId: 'volunteer:V2' }));
    const result = await exec({ type: 'CHANGE_NEED', needId: 'N1', requested: 8, expectedVersion: needVersion }, { actorId: 'shelter:S1' });
    // the competing claim changed the request's version, so the shelter is told to reload (it saw old data)
    expect(result).toMatchObject({ ok: false, code: 'STALE_VERSION' });
    const state = await stateOf();
    expect(state.needs.N1.requested).toBe(20);
    expect(state.runs.rNew.instructionVersion).toBe(1);
  });

  it('when the shelter reloads, the change reaches the new run too', async () => {
    await exec(claim('rNew', 5, 'N1', 'P1', 'V2'), { actorId: 'volunteer:V2' });
    const state = await stateOf();
    await exec({ type: 'CHANGE_NEED', needId: 'N1', requested: 8, expectedVersion: state.needs.N1.version }, { actorId: 'shelter:S1' });
    expect((await stateOf()).runs.rNew.instructionVersion).toBe(2);
  });

  it('a handover first-report race: the second opener collides and becomes a correction or a refusal', async () => {
    await exec(claim('r1', 5));
    const open = (side, qty, actorId) => ({ type: 'REPORT', runId: 'r1', handoverNo: 1, handoverType: 'PICKUP', side, qty, seenVersion: 1 });
    interfereOnWrite(() => exec(open('receiver', 5), { actorId: 'volunteer:V1' }));
    const result = await exec(open('giver', 5), { actorId: 'coordinator' });
    expect(result).toMatchObject({ ok: true });
    const h = rowOf('HANDOVER#r1#1');
    expect(h.status).toBe('CONFIRMED'); // both reports ended up in ONE handover, not two
    expect(db.rowsOf(pk('S-1')).filter((r) => r.SK.startsWith('HANDOVER#'))).toHaveLength(1);
  });
});
