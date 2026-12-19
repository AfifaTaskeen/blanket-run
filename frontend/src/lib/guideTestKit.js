// TEST HELPER ONLY (not imported by the app, so it is never bundled).
// It runs the REAL backend API handler and rules in memory (backend/src/api/app.js on a fake DynamoDB), and wires the
// guide to the app's REAL outbox and sync engine around it. So the guided demo's logic is tested against the true
// server rules: privacy, versions, refusals and idempotency. It proves nothing about AWS itself; that is checked in a
// browser against the deployed API.
import { createApp } from '../../../backend/src/api/app.js';
import { createFakeDynamo } from '../../../backend/tests/fakeDynamo.js';
import { ApiError } from './api.js';
import { createOutbox, signatureOf } from './outbox.js';
import { createSyncEngine } from './sync.js';
import { workspaceId } from './session.js';
import { createGuideRunner } from './guideRunner.js';
import { freshProgress, loadProgress, saveProgress } from './guide.js';

export function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => void map.set(k, String(v)), removeItem: (k) => void map.delete(k), map };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function makeServer() {
  const db = createFakeDynamo();
  const app = createApp({ db, now: () => Date.now(), sleep: async () => {} });
  const event = (method, path, { token, body, key } = {}) => ({
    requestContext: { http: { method } },
    rawPath: path,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(key ? { 'idempotency-key': key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const created = JSON.parse((await app.handle(event('POST', '/sessions'))).body);
  const session = { sessionId: created.sessionId, expiresAt: created.expiresAt, links: created.links };
  const tokenOf = (ws) => session.links.find((l) => workspaceId(l) === ws)?.token;

  const faults = { loseNextResponse: 0, calls: [] };
  // The same shape as api.js sendCommand: resolves with the JSON, or rejects with an ApiError.
  async function send({ method, path, token, body, idempotencyKey }) {
    faults.calls.push({ method, path, token, body, idempotencyKey });
    const res = await app.handle(event(method, path, { token, body, key: idempotencyKey }));
    const json = JSON.parse(res.body);
    if (faults.loseNextResponse > 0 && method !== 'GET') {
      faults.loseNextResponse -= 1;
      throw new ApiError({ status: 0, code: 'NETWORK', message: 'Could not reach the server. Check your connection.', busy: true });
    }
    if (res.statusCode >= 200 && res.statusCode < 300 && json.ok !== false) return json;
    throw new ApiError({ status: res.statusCode, code: json.error?.code ?? `HTTP_${res.statusCode}`, message: json.error?.message ?? 'refused', replayed: Boolean(json.replayed) });
  }
  const getState = (ws) => send({ method: 'GET', path: '/state', token: tokenOf(ws) });
  return { app, db, session, tokenOf, send, getState, faults };
}

// The guide, wired exactly as in the page: its own outbox and engine, a simulated-offline switch, real sync.
export async function makeGuide({ server, storage = memoryStorage() } = {}) {
  server ??= await makeServer();
  const { session } = server;
  const flags = { offline: false };
  const hooks = { getState: null }; // a test may replace what the guide reads (to show a wrong server answer)
  let keyNo = 0;
  const outbox = createOutbox({ storage, storageKey: 'test.guide.outbox', makeKey: () => `ui-test-key-${String(++keyNo).padStart(4, '0')}` });
  const engine = createSyncEngine({
    outbox,
    getSession: () => ({ sessionId: session.sessionId, tokenFor: (actor) => server.tokenOf(actor) ?? null }),
    send: server.send,
    isOnline: () => !flags.offline,
    setTimer: () => 0, // no background timers in tests: draining is explicit
    clearTimer: () => {},
    random: () => 0.5,
  });

  const isFinal = (e) => e.state === 'synced' || e.state === 'failed' || e.state === 'stalled';
  const controls = {
    setOffline(value) {
      flags.offline = value;
      if (!value) void engine.drain({ force: true });
    },
    entry: (id) => (id ? outbox.get(id) : null),
    async waitForEntry(id, ms) {
      for (let waited = 0; waited <= Math.min(ms, 2000); waited += 5) {
        const entry = outbox.get(id);
        if (!entry) return { entry: null, timedOut: false };
        if (isFinal(entry)) return { entry, timedOut: false };
        await wait(5);
      }
      return { entry: outbox.get(id), timedOut: true };
    },
    findSynced: (ws, request) => outbox.snapshot().find((e) => e.sessionId === session.sessionId && e.actor === ws && e.state === 'synced' && signatureOf(e) === signatureOf(request)) ?? null,
  };

  const progressFor = () => loadProgress(storage, session.sessionId);
  const runnerFor = (progress = progressFor()) =>
    createGuideRunner({
      getState: (ws) => (hooks.getState ?? server.getState)(ws),
      execute: (ws, request, meta) => engine.run({ actor: ws, request, ...meta }),
      controls,
      progress,
      save: (p) => saveProgress(storage, p),
    });
  return { server, storage, outbox, engine, flags, hooks, controls, runner: runnerFor(), runnerFor, progressFor, freshProgress };
}
