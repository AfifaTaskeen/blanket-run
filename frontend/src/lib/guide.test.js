import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GUIDE_KEYS, STEPS, STORY, WS, blanketTotals, clearGuide, describeFor, disputeFor, handoverOf, needOf, reconciliation, runOf } from './guide.js';
import { makeGuide, memoryStorage } from './guideTestKit.js';

// These tests run the guided demo against the REAL backend rules and API handler in memory (see guideTestKit.js).
// They do not touch AWS. The deployed API is checked separately in a browser.

const stepIndex = (id) => STEPS.findIndex((s) => s.id === id);
async function runThrough(g, lastId) {
  const last = stepIndex(lastId);
  for (let i = g.runner.snapshot().done; i <= last; i += 1) {
    await g.runner.next();
    const s = g.runner.snapshot();
    assert.ok(s.phase === 'idle' || s.phase === 'complete', `step "${STEPS[i].id}" ended in "${s.phase}": ${s.error?.message ?? ''} ${s.checks.filter((c) => !c.ok).map((c) => `${c.text} (${c.got})`).join('; ')}`);
    assert.equal(s.done, i + 1);
  }
}
const writes = (server) => server.faults.calls.filter((c) => c.method !== 'GET');

describe('the story', () => {
  it('lists every step once, with the words and checks it needs', () => {
    assert.equal(new Set(STEPS.map((s) => s.id)).size, STEPS.length);
    for (const s of STEPS) {
      assert.equal(typeof s.verify, 'function', s.id);
      assert.ok(s.title && s.button && s.story, s.id);
      assert.ok(Array.isArray(s.actions), s.id);
    }
    assert.equal(STORY.left, 12);
    assert.deepEqual(STEPS.filter((s) => s.simulated).map((s) => s.id), ['offline', 'online'], 'only the connection steps are simulated, and they say so');
  });

  it('plays from a fresh demo to a closed, balanced delivery, with every check passing against the real rules', async () => {
    const g = await makeGuide();
    await runThrough(g, 'close');
    const s = g.runner.snapshot();
    assert.equal(s.phase, 'complete');
    assert.equal(s.done, STEPS.length);
    assert.ok(s.checks.every((c) => c.ok));

    const coord = await g.server.getState(WS.COORD);
    const run = runOf(coord);
    assert.equal(run.state, 'CLOSED');
    assert.equal(run.balance.claimed, 20);
    assert.equal(run.balance.delivered, 20);
    assert.equal(needOf(coord, 'N1').delivered, 8);
    assert.equal(needOf(coord, s.memo.destination).delivered, 12);
    const totals = blanketTotals(coord);
    assert.equal(totals.received, s.memo.startTotal);
    assert.equal(totals.available + totals.reserved + totals.carried + totals.delivered, totals.received);
    const rec = reconciliation(coord, s.memo);
    assert.equal(rec.delivered, 20);
    assert.deepEqual(rec.byShelter.map((x) => x.qty).sort((a, b) => a - b), [8, 12]);
  });

  it('keeps a lone count private to its author, then shows both counts to both sides', async () => {
    const g = await makeGuide();
    await runThrough(g, 'pickup1');
    assert.equal(handoverOf(await g.server.getState(WS.V1), 'PICKUP').giverReport.qty, null, "Asha must not see the coordinator's number");
    assert.equal(handoverOf(await g.server.getState(WS.COORD), 'PICKUP').giverReport.qty, 20, 'the coordinator sees their own');

    await runThrough(g, 'online');
    assert.equal(handoverOf(await g.server.getState(WS.S1), 'DELIVERY', 'N1').giverReport.qty, null, "Shelter A must not see Asha's 10 yet");
    assert.equal(handoverOf(await g.server.getState(WS.COORD), 'DELIVERY', 'N1').giverReport.qty, null, 'the coordinator is a bystander on a delivery');

    await runThrough(g, 'shelterCount');
    for (const ws of [WS.V1, WS.S1]) {
      const h = handoverOf(await g.server.getState(ws), 'DELIVERY', 'N1');
      assert.equal(h.status, 'DISPUTED');
      assert.equal(h.giverReport.qty, 10);
      assert.equal(h.receiverReport.qty, 8);
    }
  });
});

describe('the simulated offline step uses the real outbox', () => {
  it('saves the count on the device, tells the server nothing, then sends it exactly once', async () => {
    const g = await makeGuide();
    await runThrough(g, 'ack');

    await g.runner.next(); // offline
    assert.equal(g.runner.snapshot().phase, 'idle');
    const queued = g.outbox.snapshot().filter((e) => e.state === 'queued');
    assert.equal(queued.length, 1);
    assert.equal(queued[0].actor, WS.V1);
    assert.equal(queued[0].body.qty, 10);
    assert.ok(queued[0].body.reportedAt, 'the time of counting is saved');
    assert.ok(queued[0].body.seenVersion >= 2, 'the plan version she counted against is saved');
    assert.equal(handoverOf(await g.server.getState(WS.V1), 'DELIVERY'), null, 'the server has heard nothing yet');
    const sentBefore = writes(g.server).filter((c) => /report$/.test(c.path)).length;

    await g.runner.next(); // online
    assert.equal(g.runner.snapshot().phase, 'idle', g.runner.snapshot().error?.message);
    const entry = g.outbox.get(queued[0].id);
    assert.equal(entry.state, 'synced');
    assert.equal(entry.key, queued[0].key, 'the same idempotency key was used');
    const reports = writes(g.server).filter((c) => /report$/.test(c.path));
    assert.equal(reports.length, sentBefore + 1, 'sent exactly once');
    assert.equal(reports.at(-1).body.reportedAt, queued[0].body.reportedAt, 'the original time of counting was kept');

    await g.engine.drain({ force: true }); // a second drain must send nothing more
    assert.equal(writes(g.server).filter((c) => /report$/.test(c.path)).length, sentBefore + 1);
    const asha = await g.server.getState(WS.V1);
    assert.equal(asha.handovers.filter((h) => h.type === 'DELIVERY').length, 1);
    assert.equal(handoverOf(asha, 'DELIVERY').giverReport.qty, 10);
    assert.equal(handoverOf(await g.server.getState(WS.S1), 'DELIVERY').giverReport.qty, null, "Shelter A cannot see Asha's number yet");
  });
});

describe('safety', () => {
  it('ignores a second press of Next while a step is running', async () => {
    const g = await makeGuide();
    await g.runner.next(); // setup
    await Promise.all([g.runner.next(), g.runner.next(), g.runner.next()]); // three fast clicks on "Asha claims 20"
    assert.equal(g.runner.snapshot().done, 2);
    assert.equal((await g.server.getState(WS.COORD)).runs.length, 1);
    assert.equal(writes(g.server).filter((c) => c.path === '/runs').length, 1, 'one claim was sent');
  });

  it('retries a lost response with the same key, so it applies once', async () => {
    const g = await makeGuide();
    await g.runner.next(); // setup
    g.server.faults.loseNextResponse = 1; // the claim reaches the server and commits, but the answer never arrives
    await g.runner.next();
    let s = g.runner.snapshot();
    assert.equal(s.phase, 'failed');
    assert.match(s.error.message, /do not know if this went through/);
    assert.equal(s.done, 1, 'the step is not counted as done');

    await g.runner.next(); // press the button again
    s = g.runner.snapshot();
    assert.equal(s.phase, 'idle', s.error?.message);
    const claims = writes(g.server).filter((c) => c.path === '/runs');
    assert.equal(claims.length >= 2, true);
    assert.equal(new Set(claims.map((c) => c.idempotencyKey)).size, 1, 'every attempt carried the same key');
    assert.equal((await g.server.getState(WS.COORD)).runs.length, 1, 'only one delivery exists');
  });

  it('does not pretend: an unexpected refusal fails the step and nothing is recorded as done', async () => {
    const g = await makeGuide();
    await g.runner.next(); // setup
    // Someone else takes the whole request first, so Asha's claim is refused by the server.
    await g.server.send({ method: 'POST', path: '/runs', token: g.server.tokenOf(WS.V2), body: { needId: 'N1', sourcePointId: 'P1', qty: 20 }, idempotencyKey: 'outside-claim-0001' });
    await g.runner.next();
    const s = g.runner.snapshot();
    assert.equal(s.phase, 'failed');
    assert.match(s.error.message, /refused/i);
    assert.equal(s.done, 1);
    const coord = await g.server.getState(WS.COORD);
    assert.equal(coord.runs.length, 1);
    assert.equal(coord.runs[0].volunteerName, 'Ravi');
  });

  it('stops when the server state is not what the step expects, shows the number, and re-checks without sending again', async () => {
    const g = await makeGuide();
    await g.runner.next(); // setup
    g.hooks.getState = async (ws) => {
      const state = await g.server.getState(ws);
      if (ws === WS.COORD && state.runs.length) state.runs[0].reserved = 19; // a lying read
      return state;
    };
    await g.runner.next(); // claim
    let s = g.runner.snapshot();
    assert.equal(s.phase, 'failed');
    assert.equal(s.done, 1);
    assert.ok(s.checks.some((c) => !c.ok && /19/.test(c.got)), 'the failing check shows the number the server gave');
    const sent = writes(g.server).length;

    g.hooks.getState = null;
    await g.runner.next();
    s = g.runner.snapshot();
    assert.equal(s.phase, 'idle');
    assert.equal(s.done, 2);
    assert.equal(writes(g.server).length, sent, 're-checking sent nothing');
  });

  it('resumes after a reload: re-reads the last step, sends nothing, and carries on', async () => {
    const g = await makeGuide();
    await runThrough(g, 'lower');
    const sent = writes(g.server).length;

    const reloaded = g.runnerFor(g.progressFor());
    assert.equal(reloaded.snapshot().done, stepIndex('lower') + 1);
    await reloaded.refresh();
    assert.equal(reloaded.snapshot().phase, 'idle');
    assert.ok(reloaded.snapshot().checks.every((c) => c.ok));
    assert.equal(writes(g.server).length, sent);
    await reloaded.next(); // ack
    assert.equal(reloaded.snapshot().phase, 'idle', reloaded.snapshot().error?.message);
    assert.equal(reloaded.snapshot().done, stepIndex('ack') + 1);
  });

  it('a reload after a claim whose answer never arrived finishes it once, with the original key', async () => {
    const g = await makeGuide();
    await g.runner.next(); // setup
    g.server.faults.loseNextResponse = 1; // the claim commits, the answer is lost, then the tab "closes"
    await g.runner.next();
    assert.equal(g.runner.snapshot().phase, 'failed');
    assert.equal(g.runner.snapshot().done, 1);
    const firstKey = writes(g.server).find((c) => c.path === '/runs').idempotencyKey;

    // After the reload the app's sync engine replays the open entry first (the provider does this on start-up).
    await g.engine.drain({ force: true });
    const reloaded = g.runnerFor(g.progressFor());
    await reloaded.next();
    const s = reloaded.snapshot();
    assert.equal(s.phase, 'idle', s.error?.message);
    assert.equal(s.done, 2, 'the step is accepted because the server really holds the claim');
    const claims = writes(g.server).filter((c) => c.path === '/runs');
    assert.equal(new Set(claims.map((c) => c.idempotencyKey)).size, 1, 'every attempt carried the original key');
    assert.equal(claims[0].idempotencyKey, firstKey);
    assert.equal((await g.server.getState(WS.COORD)).runs.length, 1, 'only one delivery exists');
  });

  it('an expired demo ends the guide with a clear message instead of retrying', async () => {
    const g = await makeGuide({});
    g.hooks.getState = async () => {
      const { ApiError } = await import('./api.js');
      throw new ApiError({ status: 401, code: 'UNAUTHORIZED', message: 'expired' });
    };
    await g.runner.next();
    const s = g.runner.snapshot();
    assert.equal(s.phase, 'fatal');
    assert.match(s.error.message, /expired/i);
    assert.equal(s.error.retryable, false);
  });
});

describe('the checks catch a wrong server', () => {
  it('fails when stock moved during a dispute, and when a lone count is visible too early', async () => {
    const g = await makeGuide();
    await runThrough(g, 'shelterCount');
    const world = {};
    for (const ws of [WS.V1, WS.S1, WS.COORD]) world[ws] = JSON.parse(JSON.stringify(await g.server.getState(ws)));
    const memo = g.runner.snapshot().memo;
    const step = STEPS[stepIndex('shelterCount')];
    assert.ok(step.verify(world, memo, [], g.runner.snapshot()).every((c) => c.ok));

    const moved = JSON.parse(JSON.stringify(world));
    runOf(moved[WS.COORD]).delivered = 8;
    runOf(moved[WS.COORD]).carried = 12;
    assert.ok(step.verify(moved, memo, [], {}).some((c) => !c.ok && /unchanged/.test(c.text)));

    const leaked = JSON.parse(JSON.stringify(await (async () => {
      const g2 = await makeGuide();
      await runThrough(g2, 'pickup1');
      const w = { [WS.COORD]: await g2.server.getState(WS.COORD), [WS.V1]: await g2.server.getState(WS.V1) };
      handoverOf(w[WS.V1], 'PICKUP').giverReport = { qty: 20 }; // as if the server had leaked the number
      return w;
    })()));
    assert.ok(STEPS[stepIndex('pickup1')].verify(leaked, {}, [], {}).some((c) => !c.ok && /exists but not what it is/.test(c.text)));
  });
});

describe('what the screens show', () => {
  it('describes the volunteer instruction and the dispute from real state', async () => {
    const g = await makeGuide();
    await runThrough(g, 'ack');
    const asha = await g.server.getState(WS.V1);
    assert.equal(describeFor(asha).deliver, 8);
    assert.equal(describeFor(asha).surplus, 12);
  });

  it('shows the dispute with both numbers once both sides have counted', async () => {
    const g = await makeGuide();
    await runThrough(g, 'shelterCount');
    const summary = disputeFor(await g.server.getState(WS.S1));
    assert.equal(summary.diff, 2);
    assert.deepEqual(summary.rows.map((r) => r.qty).sort(), [10, 8]);
  });
});

describe('isolation from the explore session', () => {
  it('uses its own storage keys and clears only them', () => {
    const storage = memoryStorage();
    storage.setItem('blanket-run.session.v1', 'explore-session');
    storage.setItem('blanket-run.outbox.v1', 'explore-outbox');
    for (const key of Object.values(GUIDE_KEYS)) storage.setItem(key, 'guide');
    assert.equal(new Set([...Object.values(GUIDE_KEYS), 'blanket-run.session.v1', 'blanket-run.outbox.v1']).size, 5, 'no key is shared');
    clearGuide(storage);
    assert.equal(storage.getItem('blanket-run.session.v1'), 'explore-session');
    assert.equal(storage.getItem('blanket-run.outbox.v1'), 'explore-outbox');
    for (const key of Object.values(GUIDE_KEYS)) assert.equal(storage.getItem(key), null);
  });

  it('two guided demos never see each other', async () => {
    const a = await makeGuide();
    const b = await makeGuide();
    await runThrough(a, 'claim');
    assert.equal((await b.server.getState(WS.COORD)).runs.length, 0);
    assert.notEqual(a.server.session.sessionId, b.server.session.sessionId);
  });

});
