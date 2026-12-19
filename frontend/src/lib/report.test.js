import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { STEPS, WS } from './guide.js';
import { makeGuide } from './guideTestKit.js';
import { buildReport, csvCell, reportFileName, toCsv } from './report.js';

// These tests build the report from the answers of the REAL backend rules and API handler running in memory
// (the same test kit the guided demo tests use). They do not touch AWS.

const stepIndex = (id) => STEPS.findIndex((s) => s.id === id);
async function runThrough(g, lastId) {
  for (let i = g.runner.snapshot().done; i <= stepIndex(lastId); i += 1) {
    await g.runner.next();
    const s = g.runner.snapshot();
    assert.ok(s.phase === 'idle' || s.phase === 'complete', `step "${STEPS[i].id}" ended in "${s.phase}": ${s.error?.message ?? ''}`);
  }
}
const reportOf = async (g) => {
  const world = await g.server.getState(WS.COORD);
  return { world, report: buildReport({ run: world.runs[0], handovers: world.handovers, needs: world.needs, generatedAt: '2026-12-19T12:00:00.000Z' }) };
};

// A very small CSV reader, enough to check cells: handles quotes, doubled quotes, commas and line breaks inside quotes.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const body = text.replace(/^\ufeff/, '');
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\r') { /* skip */ } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  return rows;
}

describe('report: a finished recovery delivery', () => {
  it('records the full 20 = 8 + 12 reconciliation, every handover and the recount', async () => {
    const g = await makeGuide();
    await runThrough(g, 'close');
    const { report } = await reportOf(g);

    assert.equal(report.run.stateText, 'Closed');
    const q = report.quantities;
    assert.deepEqual([q.claimed, q.delivered, q.returned, q.released, q.reserved, q.carried, q.outstanding], [20, 20, 0, 0, 0, 0, 0]);
    assert.equal(q.balanced, true);
    assert.equal(report.reconciliation.closed, true);
    assert.deepEqual(report.reconciliation.blockers, []);

    assert.deepEqual(report.handovers.map((h) => [h.no, h.type, h.status, h.confirmedQty]), [[1, 'PICKUP', 'CONFIRMED', 20], [2, 'DELIVERY', 'CONFIRMED', 8], [3, 'DELIVERY', 'CONFIRMED', 12]]);
    assert.deepEqual(report.handovers.map((h) => h.shelter), [null, 'Shelter A', 'Shelter B']);
    const delivery = report.handovers[1];
    assert.equal(delivery.recounts, 1, 'the first count of 10 was replaced by the recount');
    assert.deepEqual(delivery.earlierCounts.map((e) => e.qty), [10]);
    assert.equal(report.recounts, 1);
    assert.equal(report.disputes, 0, 'the dispute was settled');
    assert.equal(report.destinationRequest.shelter, 'Shelter B');
  });

  it('writes a CSV a person can read: sections, quantities, the equation and no tokens', async () => {
    const g = await makeGuide();
    await runThrough(g, 'close');
    const { report } = await reportOf(g);
    const csv = toCsv(report);
    assert.ok(csv.startsWith('\ufeff'), 'a byte order mark so spreadsheets read UTF-8');
    assert.ok(csv.includes('\r\n'));
    const cells = parseCsv(csv);
    assert.deepEqual(cells[0], ['Section', 'Item', 'Detail', 'Quantity', 'Time']);
    const find = (section, item) => cells.find((c) => c[0] === section && c[1] === item);
    assert.equal(find('Quantities', 'Claimed')[3], '20');
    assert.equal(find('Quantities', 'Delivered to a shelter')[3], '20');
    assert.equal(find('Quantities', 'Outstanding (reserved + with the volunteer)')[3], '0');
    assert.match(find('Quantities', 'Equation')[2], /Claimed 20 = delivered 20/);
    assert.ok(cells.some((c) => c[0] === 'Report' && /Fictional/.test(c[2])), 'demo data is labelled');
    for (const row of cells.slice(1)) assert.equal(row.length, 5, `every row has 5 cells: ${row.join('|')}`);
  });
});

describe('report: while the delivery is in trouble', () => {
  it('shows a dispute with both counts and the difference, and what blocks closing', async () => {
    const g = await makeGuide();
    await runThrough(g, 'shelterCount');
    const { report } = await reportOf(g);
    assert.equal(report.disputes, 1);
    const h = report.handovers.at(-1);
    assert.equal(h.status, 'DISPUTED');
    assert.deepEqual([h.giverCount.qty, h.receiverCount.qty, h.difference], [10, 8, 2]);
    assert.equal(h.confirmedQty, null, 'nothing is confirmed while the counts differ');
    assert.equal(report.quantities.carried, 20, 'stock has not moved');
    assert.equal(report.reconciliation.closed, false);
    assert.ok(report.reconciliation.blockers.some((b) => /still with Asha/.test(b)));
    assert.match(report.reconciliation.text, /Not closed\. 20 blankets not yet accounted for/);
  });

  it('shows extra items on the way as surplus, never as a negative "still open"', async () => {
    const g = await makeGuide();
    await runThrough(g, 'ack'); // Asha carries 20, Shelter A lowered its request to 8
    const { world, report } = await reportOf(g);
    const need = world.needs.find((n) => n.id === world.runs[0].destination);
    assert.ok(need.openNeed < 0, 'the server really does report a negative open need here');
    assert.equal(report.destinationRequest.stillOpen, 0);
    assert.equal(report.destinationRequest.surplusOnTheWay, -need.openNeed);
    const rows = parseCsv(toCsv(report));
    assert.ok(rows.every((r) => !(r[1] && r[2] === 'Still open' && Number(r[3]) < 0)));
    assert.ok(rows.some((r) => /surplus/i.test(r[2]) && Number(r[3]) === -need.openNeed));
  });

  it('withholds a count that is still alone, so the report cannot leak it', async () => {
    const g = await makeGuide();
    await runThrough(g, 'online'); // Asha has reported 10; Shelter A has not reported yet
    const { world, report } = await reportOf(g);
    const open = world.handovers.at(-1);
    assert.equal(open.status, 'WAITING');
    const h = report.handovers.at(-1);
    assert.equal(h.giverCount.qty, null, "Asha's lone number is not in the report");
    assert.match(h.giverCount.note, /withheld/);
    assert.match(h.receiverCount.note, /not counted yet/);
    assert.equal(h.difference, null);
    const csv = toCsv(report);
    const row = parseCsv(csv).find((c) => c[0] === 'Handovers' && /counted|withheld/.test(c[2]) && /Asha/.test(c[2]) && /Delivery/.test(c[1]));
    assert.ok(row, 'the withheld row is present');
    assert.equal(row[3], '', 'no number in the quantity cell');
  });
});

describe('report: safety', () => {
  it('never contains a session token or anything outside the fields it copies', async () => {
    const g = await makeGuide();
    await runThrough(g, 'shelterCount');
    const world = await g.server.getState(WS.COORD);
    const secrets = ['SECRET-TOKEN-123', 'Bearer abc', g.server.session.sessionId];
    for (const link of g.server.session.links ?? []) secrets.push(link.token);
    // Slip a secret into every object the report reads; the report copies named fields only, so it must not appear.
    const dirty = (o) => ({ ...o, token: 'SECRET-TOKEN-123', authorization: 'Bearer abc', sessionId: g.server.session.sessionId });
    const report = buildReport({
      run: dirty(world.runs[0]),
      handovers: world.handovers.map(dirty),
      needs: world.needs.map(dirty),
      generatedAt: '2026-12-19T12:00:00.000Z',
    });
    const everything = JSON.stringify(report) + toCsv(report);
    for (const s of secrets.filter(Boolean)) assert.ok(!everything.includes(s), 'a secret leaked into the report');
    assert.ok(!/token|authorization|bearer/i.test(toCsv(report).replace(/Privacy[^\r\n]*/g, '')), 'no credential words in the file');
  });

  it('returns nothing when there is no delivery to report on', () => {
    assert.equal(buildReport({ run: null, handovers: [], needs: [], generatedAt: 'x' }), null);
    assert.equal(buildReport({ run: { id: 'r1' }, handovers: [], needs: [], generatedAt: 'x' }), null);
  });

  it('a volunteer name written as a formula becomes plain text in the file', async () => {
    const g = await makeGuide();
    await runThrough(g, 'pickup2');
    const world = await g.server.getState(WS.COORD);
    const evil = '=HYPERLINK("http://example.invalid/x","click")';
    const run = { ...world.runs[0], volunteerName: evil, sourcePointName: '@SUM(1+1)', };
    const csv = toCsv(buildReport({ run, handovers: world.handovers, needs: world.needs, generatedAt: '2026-12-19T12:00:00.000Z' }));
    const cells = parseCsv(csv).flat();
    assert.ok(cells.includes(`'${evil}`), 'the formula is stored as text with a leading apostrophe');
    assert.ok(!cells.some((c) => /^[=+\-@]/.test(c)), 'no cell starts with a formula character');
  });
});

describe('csvCell', () => {
  it('neutralises every formula starter, also behind spaces and control characters', () => {
    for (const bad of ['=1+1', '+1', '-1+1', '@A1', '\t=1', '\r=1', '  =1+1', '\u0000=1', '\u00a0@x', '\ufeff=1']) {
      const cell = csvCell(bad);
      const text = cell.startsWith('"') ? cell.slice(1, -1) : cell;
      assert.ok(text.startsWith("'"), `${JSON.stringify(bad)} became ${JSON.stringify(cell)}`);
    }
  });
  it('quotes commas, quotes and line breaks, and doubles inner quotes', () => {
    assert.equal(csvCell('a,b'), '"a,b"');
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell('two\nlines'), '"two\nlines"');
  });
  it('leaves normal text and real numbers alone, including negative numbers and empty values', () => {
    assert.equal(csvCell('Shelter A'), 'Shelter A');
    assert.equal(csvCell(-12), '-12');
    assert.equal(csvCell(0), '0');
    assert.equal(csvCell(null), '');
    assert.equal(csvCell(undefined), '');
    assert.equal(csvCell(Number.NaN), '');
    assert.equal(csvCell('12-3'), '12-3', 'a dash in the middle is fine');
  });
});

describe('reportFileName', () => {
  it('is safe whatever the delivery id looks like', () => {
    const base = { generatedAt: '2026-12-19T12:00:00.000Z' };
    assert.equal(reportFileName({ ...base, run: { id: 'run-1511499c0aba' } }), 'blanket-run-delivery-run-1511499c0aba-2026-12-19.csv');
    const name = reportFileName({ ...base, run: { id: '../../etc/passwd"; rm' } });
    assert.match(name, /^blanket-run-delivery-[A-Za-z0-9-]+-2026-12-19\.csv$/);
    assert.ok(!name.includes('/') && !name.includes('..') && !name.includes('"'));
  });
});
