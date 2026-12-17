import { describe, it, expect } from 'vitest';
import * as fc from 'fast-check';
import { applyUnchecked, apply } from '../src/rules/apply.js';
import { dependencyKeys, restrictState } from '../src/store/deps.js';
import { demoState } from '../src/store/seed.js';
import { sortKey } from '../src/rules/model.js';

// "Is the dependency list complete?" For every command, run the rule twice: once on the whole state and once
// on a state holding ONLY the items dependencyKeys() lists (plus the unchanging meta). If the list ever
// misses an item the rule really reads, the two answers differ and this test fails.
// Runs on the pure rules; no database involved.

const IDS = {
  run: ['a', 'b', 'c', 'missing'],
  need: ['N1', 'N2', 'N3', 'N4', 'N9'],
  point: ['P1', 'P2'],
  vol: ['V1', 'V2'],
  item: ['BLANKET', 'JACKET'],
};
const pick = (list) => fc.constantFrom(...list);
const qty = fc.integer({ min: 0, max: 30 });

// One random "intent"; it is turned into a concrete command by looking at the current state, so most
// commands target real runs and handovers (otherwise nearly everything would just be refused).
const intent = fc.record({
  kind: fc.constantFrom('INTAKE', 'CLAIM', 'CLAIM', 'RELEASE', 'REPORT', 'REPORT', 'REPORT', 'REPORT', 'REPORT', 'REPORT', 'CHANGE_NEED', 'ACK', 'REDIRECT', 'CLOSE'),
  a: fc.nat(1000),
  b: fc.nat(1000),
  q: qty,
  side: fc.boolean(),
});

function toCommand(state, i, counter) {
  const runs = Object.values(state.runs);
  // Aim at runs where the command can do something, most of the time (otherwise nearly everything is refused).
  const focus = i.b % 4 !== 0;
  const preferred =
    i.kind === 'REPORT' ? runs.filter((r) => r.openHandoverNo !== null)
    : i.kind === 'REDIRECT' || i.kind === 'CLOSE' ? runs.filter((r) => r.state !== 'CLOSED' && r.reserved === 0 && r.openHandoverNo === null)
    : [];
  const pool = focus && preferred.length > 0 ? preferred : runs;
  const run = pool.length ? pool[i.a % pool.length] : null;
  const runId = run?.id ?? IDS.run[i.a % IDS.run.length];
  const needIds = Object.keys(state.needs);
  const needId = needIds[i.b % needIds.length];
  switch (i.kind) {
    case 'INTAKE':
      return { type: 'INTAKE', pointId: IDS.point[i.a % 2], itemType: IDS.item[i.b % 2], qty: Math.max(1, i.q) };
    case 'CLAIM':
      return { type: 'CLAIM', runId: `run${counter}`, volunteerId: IDS.vol[i.a % 2], needId, sourcePointId: IDS.point[i.b % 2], qty: Math.max(1, i.q % 12) };
    case 'RELEASE':
      return { type: 'RELEASE', runId, qty: Math.max(1, i.q % 12) };
    case 'REPORT': {
      if (!run) return { type: 'REPORT', runId, handoverNo: 1, handoverType: 'PICKUP', side: 'giver', qty: i.q % 5, seenVersion: 1 };
      const side = i.side ? 'giver' : 'receiver';
      const open = run.openHandoverNo ? state.handovers[`${run.id}#${run.openHandoverNo}`] : null;
      const type = open ? open.type : run.reserved > 0 ? 'PICKUP' : run.carried > 0 && i.b % 4 === 0 ? 'RETURN' : run.carried > 0 ? 'DELIVERY' : 'PICKUP';
      const ledger = type === 'PICKUP' ? run.reserved : run.carried;
      const other = open ? (side === 'giver' ? open.receiverReport : open.giverReport) : null;
      const count = other && i.q % 3 !== 0 ? other.qty : i.q % (ledger + 2); // often agrees with the other side
      const cmd = { type: 'REPORT', runId, handoverNo: open ? open.no : run.nextHandoverNo, handoverType: type, side, qty: count, seenVersion: Math.max(1, run.instructionVersion - (i.b % 5 === 0 ? 1 : 0)) };
      if (type === 'DELIVERY') cmd.needId = open ? open.needId : i.b % 3 === 0 ? needId : run.destination;
      return cmd;
    }    case 'CHANGE_NEED':
      return { type: 'CHANGE_NEED', needId, requested: i.q, expectedVersion: state.needs[needId].version };
    case 'ACK':
      return { type: 'ACK', runId, instructionVersion: run ? run.instructionVersion : 1 };
    case 'REDIRECT':
      return { type: 'REDIRECT', runId, destination: i.b % 3 === 0 ? 'COLLECTION' : needId, expectedVersion: run ? run.version : 1 };
    default:
      return { type: 'CLOSE', runId };
  }
}

const sameOutcome = (full, small) => {
  expect(small.ok).toBe(full.ok);
  if (!full.ok) {
    expect({ status: small.status, code: small.code, message: small.message }).toEqual({ status: full.status, code: full.code, message: full.message });
    return;
  }
  expect(small.touched).toEqual(full.touched);
  expect(small.response).toEqual(full.response);
  expect(small.flags).toEqual(full.flags);
  for (const sk of Object.keys(full.touched)) {
    const [prefix, ...rest] = sk.split('#');
    const collection = { STOCK: 'stock', NEED: 'needs', RUN: 'runs', HANDOVER: 'handovers' }[prefix];
    const id = rest.join('#');
    expect(small.state[collection][id]).toEqual(full.state[collection][id]);
  }
};

describe('store dependency lists', () => {
  it('are complete: every rule gives the same answer when it sees only its listed items', () => {
    const stats = { commands: 0, accepted: 0, kinds: new Set(), acceptedBy: {} };
    fc.assert(
      fc.property(fc.array(intent, { minLength: 40, maxLength: 90 }), (intents) => {
        let state = demoState();
        intents.forEach((i, index) => {
          const command = toCommand(state, i, index);
          const keys = dependencyKeys(state, command);
          const full = applyUnchecked(state, command);
          const small = applyUnchecked(restrictState(state, keys), command);
          sameOutcome(full, small);
          if (command.type === 'REPORT') { const k = full.ok ? (full.response?.status ?? 'ok') : full.code; stats.rep = stats.rep ?? {}; stats.rep[k] = (stats.rep[k] ?? 0) + 1; }
          stats.commands += 1;
          stats.kinds.add(command.type);
          // advance with the FULL rules so the walk is a legal history
          const checked = apply(state, command);
          if (checked.ok) {
            state = checked.state;
            stats.accepted += 1;
            stats.acceptedBy[command.type] = (stats.acceptedBy[command.type] ?? 0) + 1;
          }
        });
      }),
      { seed: 20261218, numRuns: 300 }
    );
    // The walk must really exercise the rules, not just get refused.
    console.log('dependency walk', JSON.stringify({ rep: stats.rep, commands: stats.commands, accepted: stats.accepted, acceptedBy: stats.acceptedBy }));
    expect(stats.accepted / stats.commands).toBeGreaterThan(0.25);
    for (const type of ['CLAIM', 'REPORT', 'CHANGE_NEED', 'REDIRECT', 'CLOSE', 'ACK', 'RELEASE', 'INTAKE']) expect(stats.acceptedBy[type] ?? 0, `accepted ${type}`).toBeGreaterThanOrEqual(10);
    expect([...stats.kinds].sort()).toEqual(['ACK', 'CHANGE_NEED', 'CLAIM', 'CLOSE', 'INTAKE', 'RELEASE', 'REDIRECT', 'REPORT'].sort());
  }, 60_000);
  it('lists the items each command is known to read (spot checks)', () => {
    const state = demoState();
    const claimed = apply(state, { type: 'CLAIM', runId: 'a', volunteerId: 'V1', needId: 'N1', sourcePointId: 'P1', qty: 5 }).state;
    const keys = dependencyKeys(claimed, { type: 'REPORT', runId: 'a', handoverNo: 1, handoverType: 'PICKUP', side: 'giver', qty: 5, seenVersion: 1 });
    // the handover does not exist yet, and "it does not exist" is part of what the decision read
    expect(keys.sort()).toEqual([sortKey.needs('N1'), sortKey.runs('a'), sortKey.stock('P1#BLANKET'), sortKey.handovers('a#1')].sort());
    expect(dependencyKeys(claimed, { type: 'CHANGE_NEED', needId: 'N1', requested: 8, expectedVersion: 2 })).toContain('RUN#a');
  });
});
