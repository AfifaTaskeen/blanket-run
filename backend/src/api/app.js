import { randomBytes } from 'node:crypto';
import { executeCommand, loadSession } from '../store/execute.js';
import { stateFromItems } from '../store/codec.js';
import { authenticate } from './auth.js';
import { createSession, DEFAULT_DAILY_SESSION_CAP } from './sessions.js';
import { viewFor } from './views.js';
import { ROUTES } from './routes.js';
import { checkShape, parseBody, isIdempotencyKey, MAX_BODY_BYTES } from './validate.js';
import { success, failure, fromRefusal } from './http.js';

// The whole HTTP layer, with no AWS code of its own: it is handed a database object and a clock, so tests can
// give it a fake database and a controlled clock. `handle(event)` takes an API Gateway "HTTP API v2" event and
// returns { statusCode, headers, body }.
//
// Order of checks for every request (cheap and safe first):
//   route -> body size -> token -> role -> idempotency key -> body shape -> ownership -> rules -> save
export function createApp({ db, now = () => Date.now(), random = randomBytes, dailySessionCap = DEFAULT_DAILY_SESSION_CAP, sleep }) {
  async function handle(event) {
    const method = event.requestContext?.http?.method ?? event.httpMethod;
    const path = event.rawPath ?? event.path ?? '';
    const nowMs = now();
    const nowSeconds = Math.floor(nowMs / 1000);

    try {
      // ---- public: start a demo ----
      if (method === 'POST' && path === '/sessions') {
        const created = await createSession({ db, nowSeconds, random, dailyCap: dailySessionCap });
        if (!created.ok) return fromRefusal(created);
        return success(201, {
          sessionId: created.sessionId,
          expiresAt: new Date(created.expiresAt * 1000).toISOString(),
          // The tokens are shown ONCE. Only their hashes are stored.
          links: created.links.map(({ role, subject, label, token }) => ({ role, subject, label, token })),
        });
      }

      const isState = method === 'GET' && path === '/state';
      const route = isState ? null : ROUTES.find((r) => r.method === method && r.pattern.test(path));
      if (!isState && !route) return failure(404, 'ROUTE_NOT_FOUND', 'There is no such endpoint.');

      if (Buffer.byteLength(event.body ?? '', 'utf8') > MAX_BODY_BYTES * 2) return failure(413, 'TOO_LARGE', 'The request is too large.');

      // ---- who is calling? ----
      const auth = await authenticate(db, event.headers, nowSeconds);
      if (!auth.ok) return auth.response;
      const { session } = auth;

      // ---- GET /state: a role-filtered picture ----
      if (isState) {
        const loaded = stateFromItems(await loadSession(db, session.sessionId));
        if (!loaded.state || loaded.expiresAt <= nowSeconds) {
          return failure(401, 'UNAUTHORIZED', 'This demo link is missing, invalid or has expired. Start a new demo.');
        }
        return success(200, viewFor(session, loaded.state, nowSeconds));
      }

      // ---- writes ----
      if (!route.roles.includes(session.role)) {
        return failure(403, 'FORBIDDEN', `A ${session.role} cannot do this.`);
      }
      const requestId = event.headers?.['idempotency-key'];
      if (!isIdempotencyKey(requestId)) {
        return failure(400, 'BAD_INPUT', 'An Idempotency-Key header (8 to 100 letters, digits, - or _) is required on every change.');
      }

      const parsed = parseBody(event);
      if (parsed.problem === 'TOO_LARGE') return failure(413, 'TOO_LARGE', 'The request is too large.');
      if (parsed.problem) return failure(400, 'BAD_INPUT', parsed.problem);

      const params = Object.fromEntries((route.params ?? []).map((name, i) => [name, route.pattern.exec(path)[i + 1]]));
      const badParam = Object.entries(params).find(([name, v]) => name !== 'handoverNo' && !/^[A-Za-z0-9_-]{1,64}$/.test(v));
      if (badParam) return failure(400, 'BAD_INPUT', `"${badParam[0]}" in the address is not a valid id.`);
      const shapeProblem = checkShape(parsed.value, route.shape);
      if (shapeProblem) return failure(400, 'BAD_INPUT', shapeProblem);

      const built = route.build({ params, body: parsed.value, session, requestId, nowMs });
      if (built.ok === false) return fromRefusal(built); // e.g. a role that may not report this kind of handover

      const result = await executeCommand({
        db,
        sessionId: session.sessionId,
        actorId: session.actorId,
        requestId,
        payload: { route: route.name, ...built.payload },
        command: built.command,
        authorize: built.authorize,
        nowSeconds,
        ...(sleep ? { sleep } : {}),
      });
      // One log line per change: how it ended and how much database contention it met. No tokens, no payload.
      console.log(JSON.stringify({ evt: 'write', route: route.name, role: session.role, status: result.ok ? 200 : result.status, code: result.ok ? null : result.code, replayed: Boolean(result.replayed), attempts: result.attempts, conflicts: result.conflicts, transient: result.transient }));
      if (!result.ok) return fromRefusal(result);
      return success(route.name === 'claim' ? 201 : 200, {
        replayed: result.replayed,
        response: result.response,
        flags: result.flags,
        ...(built.extra ?? {}),
      });
    } catch (error) {
      // Log what failed, never the request (it holds a token) and never data.
      console.error('request failed', { method, route: path.replace(/\/[^/]*\d[^/]*/g, '/:id'), error: error?.name });
      return failure(500, 'INTERNAL', 'Something went wrong on our side. Please try again.');
    }
  }
  return { handle };
}
