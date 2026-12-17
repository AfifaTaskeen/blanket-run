// Shared building blocks for the pure rules. No AWS code lives here.
//
// State shape (plain objects, keyed by id, mirroring the one-table DynamoDB design):
//   meta:      { points: {id: {name, area}}, shelters: {...}, volunteers: {id: {name}} }
//   stock:     { "<pointId>#<itemType>": { pointId, itemType, received, available, reserved, carried, delivered, version } }
//   needs:     { "<needId>": { id, shelterId, itemType, area, requested, delivered, incoming, openNeed, version } }
//   runs:      { "<runId>": { id, volunteerId, sourcePointId, itemType, destination, claimed, reserved, carried,
//                             delivered, returned, released, instructionVersion, ackedVersion, openHandoverNo,
//                             nextHandoverNo, state, version } }
//   handovers: {}   (added in Chunk 1D)

export const ITEM_TYPES = Object.freeze(['BLANKET', 'JACKET']); // add more types here later
export const MAX_QTY = 10000; // sensible upper limit for one action
export const COLLECTION = 'COLLECTION'; // a run's destination when it is heading back to its collection point

export const RUN_STATES = Object.freeze({
  CLAIMED: 'CLAIMED',
  CARRYING: 'CARRYING',
  CLOSED: 'CLOSED',
  CANCELLED: 'CANCELLED',
});

export const HANDOVER_TYPES = Object.freeze(['PICKUP', 'DELIVERY', 'RETURN']);
export const HANDOVER_STATUS = Object.freeze({ WAITING: 'WAITING', DISPUTED: 'DISPUTED', CONFIRMED: 'CONFIRMED' });

export const stockKey = (pointId, itemType) => `${pointId}#${itemType}`;
export const handoverKey = (runId, no) => `${runId}#${no}`;

// Sort keys exactly as they will appear in DynamoDB (Chunk 2A).
export const sortKey = {
  stock: (id) => `STOCK#${id}`,
  needs: (id) => `NEED#${id}`,
  runs: (id) => `RUN#${id}`,
  handovers: (id) => `HANDOVER#${id}`, // id is "<runId>#<no>"
};

export const itemLabel = (itemType) => `${itemType.toLowerCase()}s`;

// A refusal is a normal return value, not an exception. `status` is the HTTP code the API layer will use.
export function refuse(status, code, message) {
  return { ok: false, status, code, message };
}

export const isActiveRun = (run) => run.state === RUN_STATES.CLAIMED || run.state === RUN_STATES.CARRYING;

export const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= 100;
export const isItemType = (value) => ITEM_TYPES.includes(value);
export const isValidQty = (value) => Number.isInteger(value) && value > 0 && value <= MAX_QTY;
export const QTY_MESSAGE = `Quantity must be a whole number from 1 to ${MAX_QTY}.`;

// Build a starting state. Each need starts with openNeed = requested (nothing delivered or on the way).
export function createState({ points, shelters, volunteers, needs = [] }) {
  const state = {
    meta: { points, shelters, volunteers },
    stock: {},
    needs: {},
    runs: {},
    handovers: {},
  };
  for (const n of needs) {
    state.needs[n.id] = {
      id: n.id,
      shelterId: n.shelterId,
      itemType: n.itemType,
      area: shelters[n.shelterId].area,
      requested: n.requested,
      delivered: 0,
      incoming: 0,
      openNeed: n.requested,
      version: 1,
    };
  }
  return state;
}

// Every rule works on a private copy ("draft"), so the caller's state is never changed.
// touch() raises an item's version once per command; the store will require the OLD version to still be
// current when it saves, which is how two simultaneous claims on the same stock are told apart.
export function beginChange(state) {
  const draft = structuredClone(state);
  const touched = new Map(); // sort key -> new version

  return {
    draft,
    touch(collection, id) {
      const item = draft[collection][id];
      const key = sortKey[collection](id);
      if (!touched.has(key)) {
        item.version += 1;
        touched.set(key, item.version);
      }
    },
    // A run's instructions changed (its request changed, or it was redirected). Reports made from the old
    // version become "stale" and the volunteer has to say "Got it" again.
    raiseInstruction(runId) {
      draft.runs[runId].instructionVersion += 1;
      this.touch('runs', runId);
    },
    create(collection, id, item) {
      draft[collection][id] = { ...item, version: 1 };
      touched.set(sortKey[collection](id), 1);
    },
    done() {
      return { ok: true, state: draft, touched: Object.fromEntries(touched) };
    },
  };
}
