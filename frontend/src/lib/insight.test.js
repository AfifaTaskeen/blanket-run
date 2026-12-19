import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { STEPS, WS } from './guide.js';
import { makeGuide } from './guideTestKit.js';
import { supplyRows } from './insight.js';
import { describeRun } from './runs.js';

// Real backend rules, in memory (the same kit the guide tests use). No AWS.
const stepIndex = (id) => STEPS.findIndex((s) => s.id === id);
async function rowsAfter(lastId) {
  const g = await makeGuide();
  for (let i = g.runner.snapshot().done; i <= stepIndex(lastId); i += 1) await g.runner.next();
  const data = await g.server.getState(WS.COORD);
  const active = data.runs.map((run) => ({ run, desc: describeRun(run, { needs: data.needs, handovers: data.handovers }) }));
  return { rows: supplyRows(data, active), data };
}
const blankets = (rows) => rows.find((r) => r.type === 'BLANKET');

describe('coordinator supply and demand', () => {
  it('at the start: stock and demand, nothing carried, no surplus', async () => {
    const { rows, data } = await rowsAfter('setup');
    const b = blankets(rows);
    assert.equal(b.inStock, data.stock.filter((s) => s.itemType === 'BLANKET').reduce((n, s) => n + s.available, 0));
    assert.equal(b.withVolunteers, 0);
    assert.equal(b.surplusToPlace, 0);
  });

  it('after the recount 12 blankets are carried and all 12 are surplus to place', async () => {
    const { rows } = await rowsAfter('recount');
    const b = blankets(rows);
    assert.equal(b.withVolunteers, 12);
    assert.equal(b.surplusToPlace, 12);
  });

  it('after the redirect the 12 are carried but are no longer surplus (they have a destination)', async () => {
    const { rows } = await rowsAfter('redirect');
    const b = blankets(rows);
    assert.equal(b.withVolunteers, 12);
    assert.equal(b.surplusToPlace, 0);
  });

  it('once closed nothing is carried and nothing is surplus', async () => {
    const { rows } = await rowsAfter('close');
    const b = blankets(rows);
    assert.equal(b.withVolunteers, 0);
    assert.equal(b.surplusToPlace, 0);
  });

  it('never reports a negative need when a shelter lowered its request below what is on the way', async () => {
    const { rows, data } = await rowsAfter('ack');
    assert.ok(data.needs.some((n) => n.openNeed < 0));
    assert.ok(rows.every((r) => r.needed >= 0));
    const wanted = data.needs.filter((n) => n.itemType === 'BLANKET' && n.openNeed > 0).reduce((n, x) => n + x.openNeed, 0);
    assert.equal(blankets(rows).needed, wanted, 'the lowered request must count as 0, not subtract from the others');
    assert.equal(blankets(rows).withVolunteers, 20);
    assert.equal(blankets(rows).surplusToPlace, 0, 'surplus is only "to place" once the wanted part is delivered');
  });
});
