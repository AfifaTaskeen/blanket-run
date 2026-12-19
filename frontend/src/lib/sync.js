// The sync engine: sends what the outbox is holding, safely.
//
// Safety rules it enforces (each one has a test in sync.test.js):
//   1. Write down first, send second (outbox.begin), so a reload or crash mid-send loses nothing.
//   2. One entry = one Idempotency-Key and one body, for its whole life. Every retry is byte-identical, so the
//      server applies it at most once and answers a repeat with the first answer.
//   3. Only an answer ends an entry. "No answer" (offline, timeout, 429, 5xx) means "maybe applied": try again later
//      with the same key. A definite refusal (400/403/404/409/422) is final and is never retried.
//   4. Each entry is sent only with the token of its own workspace, and only inside its own demo session.
//   5. Counts for the same handover go in the order they were made.
//   6. Retrying is bounded: 6 background rounds with growing, jittered waits, then it waits for a person. A manual
//      "Send now" starts a fresh round but keeps the key.

export function createSyncEngine({
  outbox,
  getSession, // () => { sessionId, tokenFor(actor) } | null
  send, // ({ method, path, token, body, idempotencyKey, maxAttempts, onRetry }) => Promise (rejects with ApiError)
  isOnline = () => true,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t),
  random = Math.random,
}) {
  const busy = new Set();
  const syncedListeners = new Set();
  let timer = null;
  let draining = false;
  let rerun = false;
  let stopped = false;

  const isOpen = (e) => e.state === 'queued' || e.state === 'sending' || e.state === 'stalled';
  const sameHandover = (a, b) => a.ref && b.ref && a.ref.runId === b.ref.runId && a.ref.no === b.ref.no;

  // The older, still-open entry (if any) that must go first.
  function blockedBy(entry) {
    const list = outbox.snapshot();
    return list.slice(0, list.indexOf(entry)).find((e) => e.sessionId === entry.sessionId && e.actor === entry.actor && isOpen(e) && sameHandover(e, entry)) ?? null;
  }

  function tokenFor(entry) {
    const s = getSession();
    return s && s.sessionId === entry.sessionId ? s.tokenFor(entry.actor) : null;
  }

  // The session is over (401, or the demo was ended). Whatever was still open can never be sent.
  function expire(sessionId) {
    for (const e of outbox.snapshot()) {
      if (e.sessionId !== sessionId || !isOpen(e)) continue;
      outbox.markFailed(e.id, {
        status: 401,
        code: 'SESSION_EXPIRED',
        message: e.maybeApplied
          ? 'The demo ended before the server could confirm this. It may or may not have been recorded.'
          : 'The demo ended before this could be sent. It was not recorded.',
      });
    }
  }

  async function attempt(id, { maxAttempts = 2, onRetry, foreground = false } = {}) {
    const entry = outbox.get(id);
    if (!entry || busy.has(id) || entry.state === 'synced' || entry.state === 'failed') return { outcome: 'skipped', entry };
    const token = tokenFor(entry);
    if (!token) return { outcome: 'unavailable', entry };
    if (!isOnline()) return { outcome: 'offline', entry }; // nothing is sent while offline, so nothing is "in doubt"
    if (blockedBy(entry)) return { outcome: 'blocked', entry };

    busy.add(id);
    const untouched = entry.attempts === 0 && !entry.maybeApplied; // first try, nothing ever left the device
    outbox.markSending(id);
    try {
      const result = await send({ method: entry.method, path: entry.path, token, body: entry.body, idempotencyKey: entry.key, maxAttempts, onRetry });
      // A plain first-try success on screen needs no "Synced" notice: the form already says "recorded".
      const done = outbox.markSynced(id, { replayed: Boolean(result?.replayed), stale: Boolean(result?.response?.staleInstruction), keep: !(foreground && untouched) });
      if (!foreground) for (const l of syncedListeners) l(entry);
      return { outcome: 'synced', result, entry: done ?? { ...entry, state: 'synced' } };
    } catch (error) {
      if (error?.status === 401) {
        expire(entry.sessionId);
        return { outcome: 'expired', error, entry: outbox.get(id) };
      }
      if (error?.uncertain) {
        // We got past isOnline() and a request went out, so it may have been applied. Same key, later.
        const after = outbox.markNoAnswer(id, { sent: true, random });
        return { outcome: 'uncertain', error, entry: after };
      }
      const failed = outbox.markFailed(id, { status: error?.status ?? 0, code: error?.code ?? 'ERROR', message: error?.message ?? 'The server refused this.' });
      return { outcome: 'refused', error, entry: failed };
    } finally {
      busy.delete(id);
      schedule();
    }
  }

  // Send what is due, oldest first. `force` ignores the waits (used when the connection comes back or a person asks).
  async function drain({ force = false } = {}) {
    if (stopped) return;
    if (draining) {
      rerun = rerun || force;
      return;
    }
    draining = true;
    try {
      while (isOnline()) {
        const s = getSession();
        if (!s) break;
        const t = now();
        const next = outbox.snapshot().find((e) => e.sessionId === s.sessionId && e.state === 'queued' && !busy.has(e.id) && (force || e.nextAttemptAt <= t) && !blockedBy(e) && s.tokenFor(e.actor));
        if (!next) break;
        const r = await attempt(next.id, { maxAttempts: 2 }); // fewer inner tries: the long waits are ours, not the client's
        if (r.outcome === 'uncertain' || r.outcome === 'offline' || r.outcome === 'expired' || r.outcome === 'unavailable') break; // the line is bad: wait
      }
    } finally {
      draining = false;
      if (rerun) {
        rerun = false;
        queueMicrotask(() => drain({ force: true }));
      } else {
        schedule();
      }
    }
  }

  // One timer, aimed at the earliest entry that is waiting only for its time to come.
  function schedule() {
    clearTimer(timer);
    timer = null;
    const s = getSession();
    if (stopped || !s || !isOnline()) return;
    const waiting = outbox.snapshot().filter((e) => e.sessionId === s.sessionId && e.state === 'queued' && !busy.has(e.id) && !blockedBy(e) && s.tokenFor(e.actor));
    if (!waiting.length) return;
    const wait = Math.max(250, Math.min(...waiting.map((e) => e.nextAttemptAt)) - now());
    timer = setTimer(() => {
      timer = null;
      drain();
    }, wait);
  }

  // The screens' way in. kind 'report': may wait offline. kind 'write': needs a connection, but if it was SENT and the
  // answer is lost it is kept (same key) so a reload cannot turn a retry into a second change.
  async function run({ actor, request, kind = 'write', label, ref = null, onRetry }) {
    const s = getSession();
    if (!s) return { status: 'unavailable' };
    if (kind === 'write' && !isOnline()) return { status: 'offline' };
    const { entry } = outbox.begin({ sessionId: s.sessionId, actor, kind, label, ref, request });
    const r = await attempt(entry.id, { maxAttempts: 5, onRetry, foreground: true });
    switch (r.outcome) {
      case 'synced':
        return { status: 'synced', result: r.result, entry: r.entry };
      case 'refused':
        if (kind !== 'report') outbox.remove(entry.id); // a report's refusal stays visible: its form may disappear when the page refreshes
        return { status: 'refused', error: r.error, entry: r.entry };
      case 'uncertain':
        return { status: 'uncertain', error: r.error, entry: r.entry };
      case 'expired':
        return { status: 'expired', error: r.error, entry: r.entry };
      default:
        schedule(); // offline, or waiting behind an older count for the same handover
        return { status: 'queued', entry: outbox.get(entry.id) ?? entry };
    }
  }

  return {
    run,
    drain,
    // "Send now": start a fresh round for waiting entries (the key is kept) and go.
    retry(id) {
      const e = outbox.get(id);
      if (e && (e.state === 'queued' || e.state === 'stalled')) outbox.resetForRetry(id);
      return drain({ force: true });
    },
    retryAll(sessionId) {
      for (const e of outbox.snapshot()) if (e.sessionId === sessionId && e.state === 'stalled') outbox.resetForRetry(e.id);
      return drain({ force: true });
    },
    dismiss: (id) => outbox.remove(id),
    expireAll() {
      for (const sessionId of new Set(outbox.snapshot().filter(isOpen).map((e) => e.sessionId))) expire(sessionId);
    },
    onSynced(fn) {
      syncedListeners.add(fn);
      return () => syncedListeners.delete(fn);
    },
    blockedBy,
    start() {
      stopped = false;
      schedule();
    },
    stop() {
      stopped = true;
      clearTimer(timer);
      timer = null;
    },
  };
}
