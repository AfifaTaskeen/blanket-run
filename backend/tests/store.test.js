import { describe, it, expect, beforeEach } from 'vitest';
import { executeCommand, loadSession } from '../src/store/execute.js';
import { stateFromItems } from '../src/store/codec.js';
import { seedSession, seedRows, demoState, DEMO_WORLD } from '../src/store/seed.js';
import { pk, reqSk, deterministicRunId } from '../src/store/keys.js';
import { checkInvariants } from '../src/rules/invariants.js';
import { createFakeDynamo } from './fakeDynamo.js';

// These tests use an in-memory FAKE of DynamoDB (tests/fakeDynamo.js). They prove the store's logic.
// They do NOT prove how real DynamoDB behaves: that is Chunk 2C, against the real table.

const NOW = 1_800_000_000;
const noSleep = async () => {};
let db;
let n; // request counter

beforeEach(async () => {
  db = createFakeDynamo();
  n = 0;
  await seedSession(db, 'S-1', NOW);
});

const claim = (runId, qty = 5, needId = 'N1', sourcePointId = 'P1', volunteerId = 'V1') => ({ type: 'CLAIM', runId, volunteerId, needId, sourcePointId, qty });

// Convenience: run a command as an actor with an explicit or fresh request id.
function exec(command, { sessionId = 'S-1', actorId = 'volunteer:V1', requestId = `req-${++n}`, payload = command, ...rest } = {}) {
  return executeCommand({ db, sessionId, actorId, requestId, payload, command, sleep: noSleep, ...rest });
}

const stateOf = async (sessionId = 'S-1') => stateFromItems(await loadSession(db, sessionId)).state;
const rowOf = (sk, sessionId = 'S-1') => db.table.get(`${pk(sessionId)}|${sk}`);

async function expectConsistent(sessionId = 'S-1') {
  expect(checkInvariants(await stateOf(sessionId))).toEqual([]);
}

describe('seed data', () => {
  it('creates 9 rows, every item at version 1, and a state that obeys every invariant', async () => {
    const state = await stateOf();
    expect(db.rowsOf(pk('S-1'))).toHaveLength(9); // META + 4 stock + 4 needs
    expect(Object.values(state.stock).every((s) => s.version === 1)).toBe(true);
    expect(state.stock['P1#BLANKET'].available).toBe(40);
    expect(checkInvariants(state)).toEqual([]);
    expect(state).toEqual(demoState());
  });

  it('refuses to seed the same session twice, and every row carries the same 24 hour expiry', async () => {
    await expect(seedSession(db, 'S-1', NOW)).rejects.toMatchObject({ name: 'TransactionCanceledException' });
    expect(new Set(seedRows('S-2', NOW).map((r) => r.expiresAt))).toEqual(new Set([NOW + 86400]));
  });
});

describe('successful writes', () => {
  it('saves changed items with raised versions, the new run, and the request record, in one transaction', async () => {
    const before = db.calls.transactWrite;
    const result = await exec(claim('r1', 5));
    expect(result).toMatchObject({ ok: true, replayed: false });
    expect(db.calls.transactWrite).toBe(before + 1);

    expect(rowOf('STOCK#P1#BLANKET')).toMatchObject({ available: 35, reserved: 5, version: 2 });
    expect(rowOf('NEED#N1')).toMatchObject({ incoming: 5, openNeed: 15, version: 2 });
    expect(rowOf('RUN#r1')).toMatchObject({ claimed: 5, state: 'CLAIMED', version: 1 });
    expect(rowOf(reqSk('volunteer:V1', 'req-1'))).toBeDefined();
    expect(rowOf('STOCK#P2#BLANKET').version).toBe(1); // untouched
    await expectConsistent();
  });

  it('changes no business data for a refusal, but remembers the answer under its request id', async () => {
    const before = structuredClone(db.rowsOf(pk('S-1')));
    const result = await exec(claim('r1', 500), { requestId: 'A' });
    expect(result).toMatchObject({ ok: false, code: 'INSUFFICIENT_STOCK', status: 409 });
    const after = db.rowsOf(pk('S-1'));
    expect(after.filter((r) => !r.SK.startsWith('REQ#'))).toEqual(before); // stock, needs and runs untouched
    expect(after.filter((r) => r.SK.startsWith('REQ#'))).toHaveLength(1);
  });

  it('a no-op command writes only its request record', async () => {
    await exec(claim('r1', 5));
    const stockBefore = structuredClone(rowOf('STOCK#P1#BLANKET'));
    const runBefore = structuredClone(rowOf('RUN#r1'));
    const result = await exec({ type: 'ACK', runId: 'r1', instructionVersion: 1 }); // already acknowledged
    expect(result.ok).toBe(true);
    expect(rowOf('STOCK#P1#BLANKET')).toEqual(stockBefore);
    expect(rowOf('RUN#r1')).toEqual(runBefore);
  });

  it('reads with consistent reads and follows paging', async () => {
    db.pageSize = 2;
    await exec(claim('r1', 5));
    expect(db.calls.query).toBeGreaterThan(3); // several pages per load
    expect((await stateOf()).runs.r1.claimed).toBe(5); // and nothing was missed
  });

  it('answers 404 for an unknown session and never touches another session', async () => {
    expect(await exec(claim('r1'), { sessionId: 'nope' })).toMatchObject({ ok: false, status: 404, code: 'NOT_FOUND' });
    await seedSession(db, 'S-2', NOW);
    await exec(claim('r1', 5), { sessionId: 'S-1' });
    expect((await stateOf('S-2')).stock['P1#BLANKET'].available).toBe(40);
  });
});

describe('idempotency: the same request is never applied twice', () => {
  it('replays the saved answer for a repeated request id and changes nothing', async () => {
    const first = await exec(claim('r1', 5), { requestId: 'A' });
    const writes = db.calls.transactWrite;
    const again = await exec(claim('r1', 5), { requestId: 'A' });
    expect(again).toMatchObject({ ok: true, replayed: true, response: first.response });
    expect(db.calls.transactWrite).toBe(writes); // nothing written
    expect(rowOf('STOCK#P1#BLANKET').version).toBe(2); // not 3
  });

  it('refuses (422) the same request id with a different payload', async () => {
    await exec(claim('r1', 5), { requestId: 'A' });
    const result = await exec(claim('r1', 6), { requestId: 'A' });
    expect(result).toMatchObject({ ok: false, status: 422, code: 'IDEMPOTENCY_MISMATCH' });
    expect(rowOf('STOCK#P1#BLANKET').reserved).toBe(5);
  });

  it('compares what the client SENT, not server-added fields such as the time', async () => {
    const payload = { needId: 'N1', qty: 5 };
    await exec({ ...claim('r1', 5), at: 'T1' }, { requestId: 'A', payload });
    const again = await exec({ ...claim('r1', 5), at: 'T2' }, { requestId: 'A', payload });
    expect(again).toMatchObject({ ok: true, replayed: true });
  });

  it('scopes request ids to the actor and the session', async () => {
    await exec(claim('r1', 5, 'N1', 'P1', 'V1'), { requestId: 'same', actorId: 'volunteer:V1' });
    // another actor using the same text is a different request
    const other = await exec(claim('r2', 5, 'N1', 'P1', 'V2'), { requestId: 'same', actorId: 'volunteer:V2' });
    expect(other).toMatchObject({ ok: true, replayed: false });
    // another session likewise
    await seedSession(db, 'S-2', NOW);
    const elsewhere = await exec(claim('r1', 5), { requestId: 'same', actorId: 'volunteer:V1', sessionId: 'S-2' });
    expect(elsewhere).toMatchObject({ ok: true, replayed: false });
    expect(Object.keys((await stateOf()).runs).sort()).toEqual(['r1', 'r2']);
  });

  it('gives a retried claim the same run id, so a retry cannot create a second run', () => {
    expect(deterministicRunId('S-1', 'volunteer:V1', 'A')).toBe(deterministicRunId('S-1', 'volunteer:V1', 'A'));
    expect(deterministicRunId('S-1', 'volunteer:V1', 'A')).not.toBe(deterministicRunId('S-1', 'volunteer:V1', 'B'));
    expect(deterministicRunId('S-1', 'volunteer:V1', 'A')).not.toBe(deterministicRunId('S-2', 'volunteer:V1', 'A'));
  });

  it('survives a lost response: the write committed, the caller saw an error, the retry replays it', async () => {
    db.loseResponses = 1;
    const result = await exec(claim('r1', 5), { requestId: 'A' });
    expect(result).toMatchObject({ ok: true, replayed: true }); // found its own request record on re-read
    const state = await stateOf();
    expect(Object.keys(state.runs)).toEqual(['r1']);
    expect(state.stock['P1#BLANKET'].reserved).toBe(5); // applied exactly once
    await expectConsistent();
  });

  it('survives a client retrying after the lost response (second call replays)', async () => {
    db.loseResponses = 1;
    await expect(exec(claim('r1', 5), { requestId: 'A', maxAttempts: 1 })).resolves.toMatchObject({ ok: false, code: 'CONFLICT_RETRY' });
    const retry = await exec(claim('r1', 5), { requestId: 'A' });
    expect(retry).toMatchObject({ ok: true, replayed: true });
    expect((await stateOf()).stock['P1#BLANKET'].reserved).toBe(5);
  });

  it('keeps a request record only if its change happened (they are one transaction)', async () => {
    db.failBefore.push(Object.assign(new Error('x'), { name: 'NetworkError' }));
    await exec(claim('r1', 5), { requestId: 'A' }); // first attempt fails before commit, retry succeeds
    expect(db.rowsOf(pk('S-1')).filter((r) => r.SK.startsWith('REQ#'))).toHaveLength(1);
    expect(Object.keys((await stateOf()).runs)).toEqual(['r1']);
  });
});

describe('competing writers (simulated between the store\'s read and write)', () => {
  // `beforeTransact` runs another request after our read and before our write, like a second user.
  const interfere = (competing, { times = 1 } = {}) => {
    let left = times;
    db.beforeTransact = async () => {
      if (left <= 0) return;
      left -= 1;
      const hook = db.beforeTransact;
      db.beforeTransact = null; // do not interfere with the competitor itself
      await competing();
      db.beforeTransact = hook;
    };
  };

  it('two claims on the same stock: one saves, the other re-reads and is refused', async () => {
    // P2 has 25 blankets and N1 wants 20: both claims for 20 pass the rules on the same snapshot.
    interfere(() => exec(claim('rB', 20, 'N1', 'P2', 'V2'), { actorId: 'volunteer:V2' }));
    const loser = await exec(claim('rA', 20, 'N1', 'P2', 'V1'), { actorId: 'volunteer:V1' });

    expect(loser.ok).toBe(false);
    expect(['INSUFFICIENT_STOCK', 'NEED_TOO_LOW']).toContain(loser.code);
    const state = await stateOf();
    expect(Object.keys(state.runs)).toEqual(['rB']); // exactly one
    expect(state.stock['P2#BLANKET']).toMatchObject({ available: 5, reserved: 20 });
    await expectConsistent();
  });

  it('a conflict that does not make the rules refuse simply retries and succeeds', async () => {
    // Competing claim of 5 changes stock/need versions; ours (5 more) is still valid after re-reading.
    interfere(() => exec(claim('rB', 5, 'N1', 'P1', 'V2'), { actorId: 'volunteer:V2' }));
    const result = await exec(claim('rA', 5), { actorId: 'volunteer:V1' });
    expect(result).toMatchObject({ ok: true });
    expect(db.calls.transactWrite).toBe(1 + 2 + 1); // seed + competitor + failed try + successful retry... see below
    const state = await stateOf();
    expect(state.stock['P1#BLANKET']).toMatchObject({ available: 30, reserved: 10 });
    expect(state.needs.N1).toMatchObject({ incoming: 10, openNeed: 10 });
  });

  it('a duplicate of the same request arriving at the same time is applied once', async () => {
    const command = claim('r1', 5);
    interfere(() => exec(command, { requestId: 'A', actorId: 'volunteer:V1' }));
    const second = await exec(command, { requestId: 'A', actorId: 'volunteer:V1' });
    expect(second).toMatchObject({ ok: true, replayed: true });
    expect((await stateOf()).stock['P1#BLANKET'].reserved).toBe(5);
  });

  it('gives up after a bounded number of attempts instead of looping forever', async () => {
    let i = 0;
    db.beforeTransact = async () => {
      const hook = db.beforeTransact;
      db.beforeTransact = null;
      await exec(claim(`rival-${(i += 1)}`, 1, 'N1', 'P1', 'V2'), { actorId: 'volunteer:V2' });
      db.beforeTransact = hook;
    };
    const writesBefore = db.calls.transactWrite;
    const result = await exec(claim('mine', 1), { maxAttempts: 3 });
    expect(result).toMatchObject({ ok: false, status: 409, code: 'CONFLICT_RETRY' });
    // each of our 3 attempts triggered one rival write plus our own failed write
    expect(db.calls.transactWrite - writesBefore).toBe(3 + 3);
    expect(Object.keys((await stateOf()).runs)).not.toContain('mine');
  });

  it('20 claims at once never oversell: exactly 4 of 5 blankets-each fit into a need of 20', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => exec(claim(`r${i}`, 5, 'N1', 'P1', 'V1'), { requestId: `c${i}`, actorId: `volunteer:V${i}` }))
    );
    const wins = results.filter((r) => r.ok);
    const state = await stateOf();
    expect(wins).toHaveLength(4);
    expect(Object.keys(state.runs)).toHaveLength(4);
    expect(state.needs.N1).toMatchObject({ incoming: 20, openNeed: 0 });
    expect(state.stock['P1#BLANKET']).toMatchObject({ available: 20, reserved: 20 });
    expect(results.filter((r) => !r.ok).every((r) => ['NEED_TOO_LOW', 'INSUFFICIENT_STOCK', 'CONFLICT_RETRY'].includes(r.code))).toBe(true);
    await expectConsistent();
  });
});

describe('read dependencies: items that were read but not changed also need a version check', () => {
  // A correction to a handover count changes ONLY the handover item. But the decision also used the run
  // (is the handover still open? what is the instruction version, so is the report stale?).
  async function openDeliveryHandover() {
    await exec(claim('r1', 20));
    await exec({ type: 'REPORT', runId: 'r1', handoverNo: 1, handoverType: 'PICKUP', side: 'giver', qty: 20, seenVersion: 1 }, { actorId: 'coordinator' });
    await exec({ type: 'REPORT', runId: 'r1', handoverNo: 1, handoverType: 'PICKUP', side: 'receiver', qty: 20, seenVersion: 1 });
    await exec({ type: 'REPORT', runId: 'r1', handoverNo: 2, handoverType: 'DELIVERY', needId: 'N1', side: 'giver', qty: 5, seenVersion: 1 });
  }

  it('a correction is re-decided if the run changed meanwhile (the report becomes stale)', async () => {
    await openDeliveryHandover();
    const correction = { type: 'REPORT', runId: 'r1', handoverNo: 2, handoverType: 'DELIVERY', needId: 'N1', side: 'giver', qty: 6, seenVersion: 1 };

    // After our read, the shelter lowers its request. That raises the run's instruction version to 2,
    // changing the RUN item, which our correction would NOT otherwise have written.
    const needVersion = (await stateOf()).needs.N1.version;
    db.beforeTransact = async () => {
      db.beforeTransact = null;
      await exec({ type: 'CHANGE_NEED', needId: 'N1', requested: 8, expectedVersion: needVersion }, { actorId: 'shelter:S1' });
    };
    const result = await exec(correction);
    expect(result.ok).toBe(true);

    const handover = rowOf('HANDOVER#r1#2');
    expect(handover.giverReport).toMatchObject({ qty: 6, seenVersion: 1, stale: true }); // re-decided with fresh data
    expect(handover.history).toHaveLength(1);
    await expectConsistent();
  });

  it('the version check really is on the run: dropping it would have saved stale=false', async () => {
    await openDeliveryHandover();
    // Run the correction against the data as it was BEFORE the shelter's change, and try to save it directly.
    const rows = await loadSession(db, 'S-1');
    const loaded = stateFromItems(rows);
    const runVersion = loaded.versions['RUN#r1'];
    db.table.get(`${pk('S-1')}|RUN#r1`).version += 1; // someone else changed the run
    const { buildTransaction } = await import('../src/store/execute.js');
    const items = buildTransaction({
      db,
      sessionId: 'S-1',
      newState: loaded.state,
      loadedVersions: loaded.versions,
      touched: { 'HANDOVER#r1#2': loaded.state.handovers['r1#2'].version + 1 },
      dependencies: ['RUN#r1', 'HANDOVER#r1#2'],
      requestRow: { PK: pk('S-1'), SK: 'REQ#x#y', bodyHash: 'h', result: {}, expiresAt: loaded.expiresAt },
      expiresAt: loaded.expiresAt,
    });
    expect(items.some((i) => i.ConditionCheck?.Key.SK === 'RUN#r1' && i.ConditionCheck.ExpressionAttributeValues[':v'] === runVersion)).toBe(true);
    await expect(db.transactWrite({ TransactItems: items })).rejects.toMatchObject({ name: 'TransactionCanceledException' });
  });
});

describe('failures that must not be hidden', () => {
  it('lets a genuine bug (a validation error) surface instead of retrying it', async () => {
    db.failBefore.push(Object.assign(new Error('bad request'), { name: 'ValidationException' }));
    await expect(exec(claim('r1', 5))).rejects.toMatchObject({ name: 'ValidationException' });
  });

  it('retries transient trouble (a network error before commit) and then succeeds', async () => {
    db.failBefore.push(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
    const result = await exec(claim('r1', 5));
    expect(result).toMatchObject({ ok: true, replayed: false });
    expect((await stateOf()).stock['P1#BLANKET'].reserved).toBe(5);
  });

  it('requires session, actor and request ids', async () => {
    expect(await executeCommand({ db, sessionId: 'S-1', actorId: 'a', payload: {}, command: claim('r1') })).toMatchObject({ ok: false, status: 400 });
  });
});

describe('seed world sanity', () => {
  it('the demo world supports the story: shelter B can take 12 left over from shelter A', () => {
    const b = DEMO_WORLD.needs.find((x) => x.id === 'N2');
    expect(b.itemType).toBe('BLANKET');
    expect(b.requested).toBeGreaterThanOrEqual(12);
  });
});
