import { runBalance } from '../rules/close.js';
import { ROLES } from './auth.js';

// What each role is allowed to SEE. The server filters; the screen never receives what it must not show.
//   coordinator: everything.
//   shelter:     only its own requests, the runs heading to them, and the deliveries to them.
//   volunteer:   the board (stock and requests), and only its own runs and their handovers.
const byId = (object) => Object.entries(object).map(([id, value]) => ({ id, ...value }));

const needView = (state, need) => ({ ...need, shelterName: state.meta.shelters[need.shelterId]?.name ?? need.shelterId });

const runView = (state, run) => ({
  ...run,
  volunteerName: state.meta.volunteers[run.volunteerId]?.name ?? run.volunteerId,
  sourcePointName: state.meta.points[run.sourcePointId]?.name ?? run.sourcePointId,
  balance: runBalance(state, run.id),
});

const stockView = (state, stock) => ({ ...stock, pointName: state.meta.points[stock.pointId]?.name ?? stock.pointId });

// Which side of a handover each role is (also used by the report route).
//   PICKUP:   coordinator gives, volunteer receives     DELIVERY: volunteer gives, shelter receives
//   RETURN:   volunteer gives, coordinator receives
// A role that is not in a handover's table (the coordinator on a DELIVERY) is a bystander.
export const SIDE = {
  PICKUP: { [ROLES.COORDINATOR]: 'giver', [ROLES.VOLUNTEER]: 'receiver' },
  DELIVERY: { [ROLES.VOLUNTEER]: 'giver', [ROLES.SHELTER]: 'receiver' },
  RETURN: { [ROLES.VOLUNTEER]: 'giver', [ROLES.COORDINATOR]: 'receiver' },
};

// Independent counts: while a handover is WAITING (only one count exists), that count is visible to its
// author alone. Everyone else, including a bystander coordinator, learns only THAT a side has reported.
// The number, its time and any superseded earlier counts stay hidden. Once both sides have reported
// (DISPUTED or CONFIRMED) both counts are visible so a dispute can be settled.
// A hidden report keeps its place as an object (truthy) with qty null, so "has this side reported?" still works.
const HIDDEN_REPORT = Object.freeze({ qty: null, hidden: true });

export function handoverView(handover, role) {
  if (handover.status !== 'WAITING') return handover;
  const viewerSide = SIDE[handover.type]?.[role] ?? null;
  const hide = (report, side) => (report && side !== viewerSide ? HIDDEN_REPORT : report);
  return {
    ...handover,
    giverReport: hide(handover.giverReport, 'giver'),
    receiverReport: hide(handover.receiverReport, 'receiver'),
    history: (handover.history ?? []).filter((entry) => entry.side === viewerSide),
  };
}

export function viewFor(session, state, nowSeconds) {
  const { role, subject } = session;
  const needs = Object.values(state.needs);
  const runs = Object.values(state.runs);
  const handovers = Object.values(state.handovers);

  let visibleNeeds;
  let visibleRuns;
  let visibleHandovers;
  let visibleStock;

  if (role === ROLES.COORDINATOR) {
    visibleNeeds = needs;
    visibleRuns = runs;
    visibleHandovers = handovers;
    visibleStock = Object.values(state.stock);
  } else if (role === ROLES.SHELTER) {
    visibleNeeds = needs.filter((n) => n.shelterId === subject);
    const ownNeedIds = new Set(visibleNeeds.map((n) => n.id));
    visibleHandovers = handovers.filter((h) => h.type === 'DELIVERY' && ownNeedIds.has(h.needId));
    const runIds = new Set(visibleHandovers.map((h) => h.runId));
    visibleRuns = runs.filter((r) => ownNeedIds.has(r.destination) || runIds.has(r.id));
    visibleStock = [];
  } else {
    visibleNeeds = needs;
    visibleRuns = runs.filter((r) => r.volunteerId === subject);
    const ownRunIds = new Set(visibleRuns.map((r) => r.id));
    visibleHandovers = handovers.filter((h) => ownRunIds.has(h.runId));
    visibleStock = Object.values(state.stock);
  }

  const name =
    role === ROLES.COORDINATOR ? 'Coordinator'
    : role === ROLES.SHELTER ? state.meta.shelters[subject]?.name
    : state.meta.volunteers[subject]?.name;

  return {
    now: new Date(nowSeconds * 1000).toISOString(),
    session: { expiresAt: new Date(session.expiresAt * 1000).toISOString() },
    you: { role, subject, name: name ?? subject },
    points: byId(state.meta.points),
    shelters: role === ROLES.SHELTER ? byId(state.meta.shelters).filter((s) => s.id === subject) : byId(state.meta.shelters),
    stock: visibleStock.map((s) => stockView(state, s)),
    needs: visibleNeeds.map((n) => needView(state, n)),
    runs: visibleRuns.map((r) => runView(state, r)),
    handovers: visibleHandovers.map((h) => handoverView(h, role)),
  };
}
