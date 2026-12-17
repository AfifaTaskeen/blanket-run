import { refuse } from '../rules/model.js';
import { deterministicRunId } from '../store/keys.js';
import { ROLES } from './auth.js';

// Each write route says: who may call it, what the body must look like, which rule command it becomes, and
// how ownership is checked. The caller's identity ALWAYS comes from the token, never from the body.

const forbidden = (message) => refuse(403, 'FORBIDDEN', message);
const notFound = (what, id) => refuse(404, 'NOT_FOUND', `Unknown ${what} "${id}".`);

// Which side of a handover is this role, and are they allowed to report this kind at all?
//   PICKUP:   coordinator gives, volunteer receives     DELIVERY: volunteer gives, shelter receives
//   RETURN:   volunteer gives, coordinator receives
const SIDE = {
  PICKUP: { [ROLES.COORDINATOR]: 'giver', [ROLES.VOLUNTEER]: 'receiver' },
  DELIVERY: { [ROLES.VOLUNTEER]: 'giver', [ROLES.SHELTER]: 'receiver' },
  RETURN: { [ROLES.VOLUNTEER]: 'giver', [ROLES.COORDINATOR]: 'receiver' },
};

const ownsRun = (session, run) => session.role !== ROLES.VOLUNTEER || run.volunteerId === session.subject;

const needOwnedBy = (state, session, needId) => {
  const need = state.needs[needId];
  if (!need) return notFound('shelter request', needId);
  if (session.role === ROLES.SHELTER && need.shelterId !== session.subject) return forbidden('That request belongs to another shelter.');
  return null;
};

const runOwnedBy = (state, session, runId) => {
  const run = state.runs[runId];
  if (!run) return notFound('run', runId);
  if (!ownsRun(session, run)) return forbidden('That run belongs to another volunteer.');
  return null;
};

// A reporter may attach the time the count was made (an offline phone sends it later). It is accepted only
// if it is plausible; otherwise the server's time is used.
export function reportTime(reportedAt, nowMs) {
  const t = Date.parse(reportedAt ?? '');
  if (Number.isNaN(t) || t > nowMs + 5 * 60_000 || t < nowMs - 24 * 3_600_000) return new Date(nowMs).toISOString();
  return new Date(t).toISOString();
}

export const ROUTES = [
  {
    name: 'intake',
    method: 'POST',
    pattern: /^\/intake$/,
    roles: [ROLES.COORDINATOR],
    shape: { required: { pointId: 'id', itemType: 'itemType', qty: 'qty' } },
    build: ({ body }) => ({
      payload: body,
      command: { type: 'INTAKE', ...body },
    }),
  },
  {
    name: 'changeNeed',
    method: 'PATCH',
    pattern: /^\/needs\/([^/]+)$/,
    params: ['needId'],
    roles: [ROLES.SHELTER],
    shape: { required: { requested: 'count', expectedVersion: 'version' } },
    build: ({ params, body, session }) => ({
      payload: { ...params, ...body },
      command: { type: 'CHANGE_NEED', needId: params.needId, ...body },
      authorize: (state) => needOwnedBy(state, session, params.needId),
    }),
  },
  {
    name: 'claim',
    method: 'POST',
    pattern: /^\/runs$/,
    roles: [ROLES.VOLUNTEER],
    shape: { required: { needId: 'id', sourcePointId: 'id', qty: 'qty' } },
    build: ({ body, session, requestId }) => {
      const runId = deterministicRunId(session.sessionId, session.actorId, requestId);
      return {
        payload: body,
        command: { type: 'CLAIM', runId, volunteerId: session.subject, ...body },
        extra: { runId },
      };
    },
  },
  {
    name: 'ack',
    method: 'POST',
    pattern: /^\/runs\/([^/]+)\/ack$/,
    params: ['runId'],
    roles: [ROLES.VOLUNTEER],
    shape: { required: { instructionVersion: 'version' } },
    build: ({ params, body, session }) => ({
      payload: { ...params, ...body },
      command: { type: 'ACK', runId: params.runId, ...body },
      authorize: (state) => runOwnedBy(state, session, params.runId),
    }),
  },
  {
    name: 'report',
    method: 'PUT',
    pattern: /^\/runs\/([^/]+)\/handovers\/(\d{1,4})\/report$/,
    params: ['runId', 'handoverNo'],
    roles: [ROLES.COORDINATOR, ROLES.SHELTER, ROLES.VOLUNTEER],
    shape: {
      required: { handoverType: 'handoverType', qty: 'count', seenVersion: 'version' },
      optional: { needId: 'id', reportedAt: 'time' },
    },
    build: ({ params, body, session, nowMs }) => {
      const side = SIDE[body.handoverType]?.[session.role];
      if (!side) return forbidden(`A ${session.role} cannot report a ${body.handoverType.toLowerCase()}.`);
      const handoverNo = Number(params.handoverNo);
      return {
        payload: { ...params, ...body }, // exactly what the client sent
        command: {
          type: 'REPORT',
          runId: params.runId,
          handoverNo,
          handoverType: body.handoverType,
          side, // from the token and the handover type, never from the body
          qty: body.qty,
          seenVersion: body.seenVersion,
          needId: body.needId ?? null,
          at: reportTime(body.reportedAt, nowMs),
        },
        authorize: (state) => {
          const denied = runOwnedBy(state, session, params.runId);
          if (denied) return denied;
          if (session.role === ROLES.SHELTER) {
            if (!body.needId) return refuse(400, 'BAD_INPUT', 'A delivery report must say which shelter request it is for (needId).');
            return needOwnedBy(state, session, body.needId);
          }
          return null;
        },
      };
    },
  },
  {
    name: 'release',
    method: 'POST',
    pattern: /^\/runs\/([^/]+)\/release$/,
    params: ['runId'],
    roles: [ROLES.COORDINATOR],
    shape: { required: { qty: 'qty' } },
    build: ({ params, body }) => ({ payload: { ...params, ...body }, command: { type: 'RELEASE', runId: params.runId, ...body } }),
  },
  {
    name: 'redirect',
    method: 'POST',
    pattern: /^\/runs\/([^/]+)\/redirect$/,
    params: ['runId'],
    roles: [ROLES.COORDINATOR],
    shape: { required: { destination: 'destination', expectedVersion: 'version' } },
    build: ({ params, body }) => ({ payload: { ...params, ...body }, command: { type: 'REDIRECT', runId: params.runId, ...body } }),
  },
  {
    name: 'close',
    method: 'POST',
    pattern: /^\/runs\/([^/]+)\/close$/,
    params: ['runId'],
    roles: [ROLES.COORDINATOR],
    shape: { required: {} },
    build: ({ params }) => ({ payload: { ...params }, command: { type: 'CLOSE', runId: params.runId } }),
  },
];
