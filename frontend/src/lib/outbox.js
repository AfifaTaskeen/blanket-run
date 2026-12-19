// The outbox: a small journal of changes the server has not confirmed yet.
//
// Why it exists
//   - A volunteer's phone can lose signal between "count" and "send". The count must wait on the phone, not vanish.
//   - A change can reach the server while its answer is lost. Pressing the button again must then repeat the SAME
//     request (same Idempotency-Key, same bytes), never make a second one. This used to live only in component
//     memory, so a page reload forgot the key and a re-entered donation could be added twice. Now the key is written
//     down here before the request is sent.
//
// What it is NOT: it never changes what the screens show. Stock, runs and handovers come only from the server's
// answer; an entry here is a promise to send, not a result.
//
// Storage is sessionStorage, the same place (and so the same lifetime) as the demo's tokens. Closing the tab ends
// both. Putting reports in a longer-lived store would leave them with no token to send with.
//
// An entry (every field is plain JSON):
//   id, sessionId, actor            who it belongs to: one demo session, one workspace ("volunteer/V1")
//   kind                            'report' (a count: may wait offline) | 'write' (anything else: only kept if in doubt)
//   label, ref                      words for the screen, and { runId, no } for reports so a form can find its own entries
//   method, path, body, key         the request exactly as it will be sent, and its Idempotency-Key. Never edited.
//   createdAt                       when the person pressed the button (reports also send it as reportedAt)
//   state                           queued | sending | synced | failed | stalled
//   attempts, nextAttemptAt         background rounds that ended with no answer, and when the next one is due (ms)
//   maybeApplied                    a request went out and no answer came back, so the server MAY have done it
//   replayed, stale                 how it ended: the server recognised the key / the count was made on an older plan
//   failure                         { status, code, message } for a refusal or an expired session

const KEY = 'blanket-run.outbox.v1';
export const MAX_ROUNDS = 6; // background rounds without an answer before an entry waits for a person (about 8 minutes)
export const KEEP_SYNCED = 5; // how many "Synced" notices to remember

const OPEN = ['queued', 'sending', 'stalled']; // not finished: may still be sent

// 5 s, 15 s, 45 s, 2 min 15 s, 5 min, with half-jitter so many phones do not retry in step.
export function backoffMs(attempts, random = Math.random) {
  const base = Math.min(300_000, 5_000 * 3 ** Math.max(0, attempts - 1));
  return Math.round(base / 2 + (random() * base) / 2);
}

// Two requests are "the same intention" when method, path and body match. reportedAt is left out: it is the moment
// of pressing the button, which differs even when the person pressed the same button twice.
export function signatureOf({ method, path, body }) {
  const { reportedAt, ...rest } = body ?? {};
  void reportedAt;
  return JSON.stringify([method, path, body === undefined ? null : rest]);
}

export function createOutbox({ storage, storageKey = KEY, makeId = () => crypto.randomUUID(), makeKey = () => `ui-${crypto.randomUUID()}`, now = () => Date.now() } = {}) {
  const listeners = new Set();
  let persistent = true; // false if this browser refused to store anything: entries then live in memory only
  let entries = load();

  function load() {
    let parsed = null;
    try {
      parsed = JSON.parse(storage?.getItem(storageKey) ?? 'null');
    } catch {
      parsed = null;
    }
    const list = Array.isArray(parsed?.entries) ? parsed.entries.filter((e) => e && typeof e.id === 'string' && typeof e.key === 'string' && typeof e.path === 'string') : [];
    // A reload in the middle of a send: the request may have reached the server. Treat it as "in doubt", same key.
    return list.map((e) => (e.state === 'sending' ? { ...e, state: 'queued', maybeApplied: true, nextAttemptAt: 0 } : e));
  }

  function commit(next) {
    entries = next;
    try {
      storage?.setItem(storageKey, JSON.stringify({ v: 1, entries }));
      persistent = true;
    } catch {
      persistent = false;
    }
    for (const l of listeners) l();
  }

  const patch = (id, changes) => {
    if (!entries.some((e) => e.id === id)) return null;
    commit(entries.map((e) => (e.id === id ? { ...e, ...changes } : e)));
    return entries.find((e) => e.id === id);
  };

  return {
    // For React (useSyncExternalStore): the array is replaced, never edited, so its identity changes only on change.
    snapshot: () => entries,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    get persistent() {
      return persistent;
    },
    get: (id) => entries.find((e) => e.id === id) ?? null,

    // Write the intention down BEFORE sending. If an identical one is still open, it IS this intention: reuse it
    // (and so its key) instead of creating a second one that could be applied as well.
    begin({ sessionId, actor, kind, label, ref = null, request }) {
      const signature = signatureOf(request);
      const open = entries.find((e) => e.sessionId === sessionId && e.actor === actor && OPEN.includes(e.state) && signatureOf(e) === signature);
      if (open) return { entry: open, reused: true };
      const entry = {
        id: makeId(),
        sessionId,
        actor,
        kind,
        label,
        ref,
        method: request.method,
        path: request.path,
        body: request.body,
        key: makeKey(),
        createdAt: new Date(now()).toISOString(),
        state: 'queued',
        attempts: 0,
        nextAttemptAt: 0,
        lastTriedAt: null,
        syncedAt: null,
        maybeApplied: false,
        replayed: false,
        stale: false,
        failure: null,
      };
      commit([...entries, entry]);
      return { entry, reused: false };
    },

    markSending: (id) => patch(id, { state: 'sending', lastTriedAt: new Date(now()).toISOString() }),

    // The server answered "done" (or "you already asked, here is the first answer": replayed).
    markSynced(id, { replayed = false, stale = false, keep = true } = {}) {
      if (!keep) {
        commit(entries.filter((e) => e.id !== id));
        return null;
      }
      const done = patch(id, { state: 'synced', syncedAt: new Date(now()).toISOString(), replayed, stale, failure: null, nextAttemptAt: 0 });
      const synced = entries.filter((e) => e.state === 'synced');
      if (synced.length > KEEP_SYNCED) {
        const drop = new Set(synced.slice(0, synced.length - KEEP_SYNCED).map((e) => e.id));
        commit(entries.filter((e) => !drop.has(e.id)));
      }
      return done;
    },

    // No answer (network, 429, 5xx): the request may have been applied. Try again later with the SAME key.
    markNoAnswer(id, { sent = true, random } = {}) {
      const current = entries.find((e) => e.id === id);
      if (!current) return null;
      const attempts = sent ? current.attempts + 1 : current.attempts;
      const stalled = attempts >= MAX_ROUNDS;
      return patch(id, {
        state: stalled ? 'stalled' : 'queued',
        attempts,
        maybeApplied: current.maybeApplied || sent,
        nextAttemptAt: stalled ? 0 : now() + backoffMs(Math.max(1, attempts), random),
      });
    },

    // The server gave a definite "no" (or the session is over). Kept, with the reason, until a person dismisses it.
    markFailed: (id, failure) => patch(id, { state: 'failed', failure, nextAttemptAt: 0 }),

    // A person asked to try now: forget the backoff, keep everything else (above all the key).
    resetForRetry: (id) => patch(id, { state: 'queued', attempts: 0, nextAttemptAt: 0 }),

    remove(id) {
      if (entries.some((e) => e.id === id)) commit(entries.filter((e) => e.id !== id));
    },
    clearAll() {
      if (entries.length) commit([]);
    },

    openFor: (sessionId) => entries.filter((e) => e.sessionId === sessionId && OPEN.includes(e.state)),
  };
}
