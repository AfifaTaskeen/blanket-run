// The delivery accountability report: one delivery, written down so a person can keep it, check it and show it.
//
// It is built ONLY from what GET /state already returned to this coordinator (the run, its handovers and the requests),
// so it can never show more than the server allowed on screen. In particular:
//   - a count that is still alone (the other side has not reported) arrives from the server as "hidden", and the report
//     says "counted, number withheld until both sides report" instead of a number;
//   - nothing from the session (token, link, expiry) is ever read here. Fields are copied one by one, not spread.
//
// buildReport(...) makes plain data. toCsv(...) turns it into a spreadsheet file and protects against CSV formula
// injection (a text cell that a spreadsheet would run as a formula is stored as text).
import { blockersFor, destinationName, handoversOf, isClosed, itemWord, partyName } from './runs.js';

const HANDOVER_LABEL = { PICKUP: 'Pickup', DELIVERY: 'Delivery', RETURN: 'Return' };
const STATUS_LABEL = {
  WAITING: 'Waiting for the second count',
  DISPUTED: 'Disputed: the two counts differ',
  CONFIRMED: 'Confirmed: both counts matched',
};
const RUN_STATE_LABEL = { ACTIVE: 'Open', CLOSED: 'Closed', CANCELLED: 'Cancelled' };

const isCount = (report) => Boolean(report) && Number.isInteger(report.qty);

function reportLine(report, who) {
  if (!report) return { who, qty: null, at: null, note: 'Has not counted yet.', stale: false };
  if (!isCount(report)) return { who, qty: null, at: null, note: 'Has counted. The number is withheld until both sides have reported.', stale: false };
  return { who, qty: report.qty, at: report.at ?? null, note: '', stale: Boolean(report.stale) };
}

function handoverRecord(h, run, needs) {
  const giver = partyName('giver', h, run, needs);
  const receiver = partyName('receiver', h, run, needs);
  const shelter = h.type === 'DELIVERY' ? needs.find((n) => n.id === h.needId)?.shelterName ?? null : null;
  const giverCount = reportLine(h.giverReport, giver);
  const receiverCount = reportLine(h.receiverReport, receiver);
  const both = isCount(h.giverReport) && isCount(h.receiverReport);
  // Counts replaced by a recount. The server only sends these once both sides have reported.
  const earlier = (h.history ?? []).filter((x) => Number.isInteger(x.qty)).map((x) => ({
    who: partyName(x.side, h, run, needs), qty: x.qty, at: x.at ?? null, stale: Boolean(x.stale),
  }));
  return {
    no: h.no,
    type: h.type,
    label: HANDOVER_LABEL[h.type] ?? h.type,
    shelter,
    status: h.status,
    statusText: STATUS_LABEL[h.status] ?? h.status,
    giverCount,
    receiverCount,
    difference: both ? Math.abs(h.giverReport.qty - h.receiverReport.qty) : null,
    confirmedQty: Number.isInteger(h.confirmedQty) ? h.confirmedQty : null,
    recounts: earlier.length,
    earlierCounts: earlier,
    reason: h.reason ?? null,
  };
}

// run: one run as returned by GET /state (it carries `balance`). Returns null when there is nothing to report on.
export function buildReport({ run, handovers, needs, generatedAt, demo = true }) {
  if (!run || !run.balance) return null;
  const word = itemWord(run.itemType, 2);
  const b = run.balance;
  const records = handoversOf(handovers, run.id).map((h) => handoverRecord(h, run, needs));
  const destNeed = needs.find((n) => n.id === run.destination) ?? null;
  const closed = isClosed(run);
  const outstanding = b.reserved + b.carried;
  return {
    generatedAt,
    demo,
    run: {
      id: run.id,
      item: word,
      volunteer: run.volunteerName,
      from: run.sourcePointName,
      to: destinationName(run, needs),
      state: run.state,
      stateText: RUN_STATE_LABEL[run.state] ?? run.state,
      planVersion: run.instructionVersion,
      planAcknowledgedVersion: run.ackedVersion,
    },
    quantities: {
      claimed: b.claimed,
      delivered: b.delivered,
      returned: b.returned,
      released: b.released,
      reserved: b.reserved,
      carried: b.carried,
      outstanding,
      balanced: Boolean(b.balanced),
      equation: b.text,
    },
    destinationRequest: destNeed
      ? { shelter: destNeed.shelterName, requested: destNeed.requested, delivered: destNeed.delivered, incoming: destNeed.incoming, stillOpen: Math.max(destNeed.openNeed, 0), surplusOnTheWay: Math.max(-destNeed.openNeed, 0) }
      : null,
    handovers: records,
    disputes: records.filter((r) => r.status === 'DISPUTED').length,
    recounts: records.reduce((sum, r) => sum + r.recounts, 0),
    reconciliation: {
      closed,
      text: closed
        ? `Closed. Claimed ${b.claimed} ${word} = delivered ${b.delivered} + returned ${b.returned} + released ${b.released}.`
        : `Not closed. ${outstanding} ${word} not yet accounted for.`,
      blockers: closed ? [] : blockersFor(run),
    },
  };
}

// ---- CSV ----
// A spreadsheet runs a text cell as a formula when it starts with = + - @ (or a tab / carriage return). So such a cell
// gets a leading apostrophe, which spreadsheets show as plain text. Leading spaces and control characters are skipped
// when looking for the first real character, because some programs ignore them too.
// Whole numbers are written as numbers (a quantity like -12 is a number, not text). Everything else is text.
export function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = String(value);
  const first = text.replace(/^[\s\u0000-\u001f\u007f\u00a0\u200b\ufeff]+/, '')[0];
  if (first && '=+-@'.includes(first)) text = `'${text}`;
  else if (/^[\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const csvRow = (cells) => cells.map(csvCell).join(',');

export function toCsv(report) {
  const rows = [['Section', 'Item', 'Detail', 'Quantity', 'Time']];
  const add = (section, item, detail = '', qty = null, time = '') => rows.push([section, item, detail, qty, time]);
  const r = report.run;
  const q = report.quantities;

  add('Report', 'Delivery accountability report', `Delivery ${r.id}`, null, report.generatedAt);
  add('Report', 'Source', 'Copied from the live server state this coordinator can see. Nothing here was edited or estimated.');
  if (report.demo) add('Report', 'Data', 'Fictional demonstration data.');
  add('Report', 'Privacy', 'A count that is still alone is not shown. It appears only after both sides have reported.');

  add('Delivery', 'Items', r.item);
  add('Delivery', 'Volunteer', r.volunteer);
  add('Delivery', 'From', r.from);
  add('Delivery', 'To', r.to);
  add('Delivery', 'Status', r.stateText);
  add('Delivery', 'Plan version', `Version ${r.planVersion}`, r.planVersion);
  add('Delivery', 'Plan acknowledged by the volunteer', r.planAcknowledgedVersion >= r.planVersion ? 'Yes' : `No, last acknowledged version ${r.planAcknowledgedVersion}`);

  add('Quantities', 'Claimed', 'Reserved for this volunteer at the start', q.claimed);
  add('Quantities', 'Delivered to a shelter', '', q.delivered);
  add('Quantities', 'Returned to a collection centre', '', q.returned);
  add('Quantities', 'Released back to stock', '', q.released);
  add('Quantities', 'Still reserved, not yet picked up', '', q.reserved);
  add('Quantities', 'Still with the volunteer', '', q.carried);
  add('Quantities', 'Outstanding (reserved + with the volunteer)', 'Must be 0 before a delivery can close', q.outstanding);
  add('Quantities', 'Balance', q.balanced ? 'Balances' : 'Does not balance', null);
  add('Quantities', 'Equation', q.equation);

  if (report.destinationRequest) {
    const d = report.destinationRequest;
    add('Destination request', d.shelter, 'Requested', d.requested);
    add('Destination request', d.shelter, 'Delivered so far', d.delivered);
    add('Destination request', d.shelter, 'On the way (all deliveries)', d.incoming);
    add('Destination request', d.shelter, 'Still open', d.stillOpen);
    if (d.surplusOnTheWay > 0) add('Destination request', d.shelter, 'More on the way than requested (surplus awaiting a coordinator decision)', d.surplusOnTheWay);
  }

  for (const h of report.handovers) {
    const name = `Handover ${h.no}: ${h.label}${h.shelter ? ` to ${h.shelter}` : ''}`;
    add('Handovers', name, h.statusText);
    for (const c of [h.giverCount, h.receiverCount]) {
      add('Handovers', name, `${c.who}${c.qty === null ? '' : ' counted'}${c.note ? `: ${c.note}` : ''}${c.stale ? ' (counted against an older plan)' : ''}`, c.qty, c.at ?? '');
    }
    if (h.difference !== null) add('Handovers', name, 'Difference between the two counts', h.difference);
    if (h.confirmedQty !== null) add('Handovers', name, 'Confirmed quantity (both counts matched)', h.confirmedQty);
    for (const e of h.earlierCounts) add('Recounts', name, `Replaced count by ${e.who}${e.stale ? ' (older plan)' : ''}`, e.qty, e.at ?? '');
  }
  add('Disputes and recounts', 'Disputes open now', '', report.disputes);
  add('Disputes and recounts', 'Counts replaced by a recount', '', report.recounts);

  add('Final reconciliation', report.reconciliation.closed ? 'Closed' : 'Not closed', report.reconciliation.text);
  for (const b of report.reconciliation.blockers) add('Final reconciliation', 'Blocking', b);

  return `\ufeff${rows.map(csvRow).join('\r\n')}\r\n`;
}

// A safe file name: letters, digits and dashes only, whatever the run id looks like.
export function reportFileName(report) {
  const id = String(report.run.id).replace(/[^A-Za-z0-9-]/g, '-').slice(0, 40) || 'delivery';
  const day = String(report.generatedAt).slice(0, 10).replace(/[^0-9-]/g, '') || 'report';
  return `blanket-run-delivery-${id}-${day}.csv`;
}
