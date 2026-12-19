// Runs the guided demo one step at a time. Plain JavaScript (no React), so it can be tested without a browser.
//
// What it guarantees (each has a test in guide.test.js):
//   - One step at a time: pressing Next while a step is running does nothing, so a double click cannot send anything twice.
//   - Every change goes through `execute` (the app's outbox and sync engine), which keeps one Idempotency-Key per
//     intention. A retry after "no answer" rebuilds the same request and reuses the same key.
//   - A step is "done" only when its checks pass against a fresh read of the server's state. Otherwise the guide stops
//     and says which check failed. Progress is saved after every action, so a reload resumes where it stopped.
//   - Reading is polite: a role's state is read once and reused until something is written.
import { GuideError, STEPS, resolve } from './guide.js';

const WAIT_MS = 30_000;

export function createGuideRunner({ getState, execute, controls, progress: initial, save = () => {} }) {
  let progress = initial;
  let writes = 0; // bumped after every request, so cached reads from before it are not trusted
  const cache = {};
  const listeners = new Set();
  let running = false;
  let snap = { phase: initial.done >= STEPS.length ? 'complete' : 'idle', done: initial.done, total: STEPS.length, shownIndex: null, label: '', error: null, checks: [], world: {}, outcomes: initial.outcomes, memo: initial.memo };

  const set = (patch) => {
    snap = { ...snap, ...patch, done: progress.done, outcomes: progress.outcomes, memo: progress.memo };
    for (const l of listeners) l();
  };
  const persist = (patch) => {
    progress = { ...progress, ...patch };
    save(progress);
  };

  // Reading before an action may reuse a read made since the last write. Reading to CHECK a result never does: the
  // check must be against what the server says now.
  async function read(ws, { fresh = false } = {}) {
    const hit = cache[ws];
    if (!fresh && hit && hit.at === writes) return hit.data;
    const data = await getState(ws);
    cache[ws] = { data, at: writes };
    return data;
  }
  async function readAll(roles) {
    const unique = [...new Set(roles)];
    const states = await Promise.all(unique.map((ws) => read(ws, { fresh: true })));
    return Object.fromEntries(unique.map((ws, i) => [ws, states[i]]));
  }
  const context = () => ({ read, get memo() { return progress.memo; } });
  const env = { entry: (id) => controls.entry(id) };

  // One action. Returns an outcome record (saved as JSON), or throws a GuideError.
  async function perform(action, step, { interrupted = false } = {}) {
    if (action.sim === 'offline') {
      controls.setOffline(true);
      return { status: 'simulated', sim: 'offline' };
    }
    if (action.sim === 'online') {
      const entryId = progress.outcomes.offline?.[1]?.entryId ?? null;
      controls.setOffline(false);
      set({ label: 'The connection is back. Sending what Asha saved…' });
      const waited = entryId ? await controls.waitForEntry(entryId, WAIT_MS) : { entry: null, timedOut: false };
      writes += 1;
      if (waited.timedOut) throw new GuideError('The saved count has not reached the server yet. It stays saved. Press the button again to keep waiting; it will not be sent twice.');
      if (waited.entry && waited.entry.state !== 'synced') {
        throw new GuideError(`The saved count was not recorded: ${waited.entry.failure?.message ?? `it is ${waited.entry.state}`}`);
      }
      return { status: 'synced', sim: 'online', entryId, countedAt: waited.entry?.createdAt ?? null, syncedAt: waited.entry?.syncedAt ?? null };
    }

    const ctx = context();
    const ws = resolve(action.actor, ctx);
    const built = await action.build(ctx);

    // We may have been interrupted (a reload) after sending but before writing it down. If the outbox already holds a
    // finished copy of this very request, it happened: do not make a second one.
    if (interrupted && !action.expect) {
      const earlier = controls.findSynced(ws, built.request);
      if (earlier) return { status: 'synced', recovered: true, meta: built.meta };
    }

    const out = await execute(ws, built.request, {
      kind: built.kind ?? 'write',
      label: built.label,
      ref: built.ref ?? null,
      onRetry: ({ nextAttempt, maxAttempts }) => set({ label: `The server is busy. Trying again (${nextAttempt} of ${maxAttempts})…` }),
    });
    writes += 1;

    switch (out.status) {
      case 'synced':
        if (action.expect) throw new GuideError(`Expected the server to ${action.expect === 'queued' ? 'hold this back' : 'refuse this'}, but it went through.`, { retryable: false });
        return { status: 'synced', replayed: Boolean(out.result?.replayed), meta: built.meta };
      case 'refused': {
        const e = out.error;
        if (action.expect?.refusal && e.code === action.expect.refusal) return { status: 'refused', code: e.code, message: e.message, httpStatus: e.status, meta: built.meta };
        throw new GuideError(`The server refused this step: ${e.message}`);
      }
      case 'queued':
        if (action.expect === 'queued') return { status: 'queued', entryId: out.entry.id, meta: built.meta };
        throw new GuideError('This was not confirmed by the server yet. It is kept on this device and will be sent as the same request, so pressing the button again cannot make it happen twice.');
      case 'uncertain':
        throw new GuideError('The server did not answer, so we do not know if this went through. It is kept as the same request: press the button again and it cannot be applied twice.');
      case 'expired':
        throw new GuideError('This guided demo has expired. Start a new one.', { retryable: false, fatal: true });
      case 'offline':
        throw new GuideError('You appear to be offline. Reconnect and press the button again.');
      default:
        throw new GuideError('This could not be sent. Try again.');
    }
  }

  async function runStep(index) {
    const step = STEPS[index];
    const outcomes = [...(progress.outcomes[step.id] ?? [])];
    let n = progress.partial?.stepId === step.id ? progress.partial.next : 0;
    // Was the last attempt cut off while a request was out (a reload)? Then that one action may already have happened.
    const interruptedAt = progress.partial?.stepId === step.id && progress.partial.inFlight ? progress.partial.next : -1;
    set({ phase: 'running', error: null, shownIndex: index, label: '' });
    try {
      for (; n < step.actions.length; n += 1) {
        const action = step.actions[n];
        set({ label: action.sim ? 'Working…' : `Step ${index}: sending (${n + 1} of ${step.actions.length})…` });
        persist({ partial: { stepId: step.id, next: n, inFlight: true } });
        outcomes[n] = await perform(action, step, { interrupted: n === interruptedAt });
        persist({ outcomes: { ...progress.outcomes, [step.id]: outcomes }, partial: { stepId: step.id, next: n + 1, inFlight: false } });
      }
      set({ label: 'Checking what the server now says…' });
      const world = await readAll(resolve(step.reads, progress.memo));
      const memo = step.remember ? { ...progress.memo, ...step.remember(world, outcomes) } : progress.memo;
      const checks = step.verify(world, memo, outcomes, env);
      if (checks.every((c) => c.ok)) {
        persist({ done: index + 1, partial: null, memo });
        set({ phase: index + 1 >= STEPS.length ? 'complete' : 'idle', shownIndex: index, checks, world, error: null, label: '' });
      } else {
        persist({ memo });
        set({ phase: 'failed', shownIndex: index, checks, world, error: { message: 'The server\'s state is not what this step should have produced. Nothing was hidden: the checks below show what it said.', retryable: true }, label: '' });
      }
    } catch (e) {
      const fatal = e?.fatal || e?.status === 401;
      set({
        phase: fatal ? 'fatal' : 'failed',
        shownIndex: index,
        checks: [],
        error: { message: fatal ? 'This guided demo has expired. Start a new one.' : e?.message ?? 'Something went wrong.', retryable: !fatal && e?.retryable !== false },
        label: '',
      });
    }
  }

  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    snapshot: () => snap,
    // Run the next step, or resume the one that stopped. A second call while a step runs is ignored.
    async next() {
      if (running || progress.done >= STEPS.length) return;
      running = true;
      try {
        await runStep(progress.done);
      } finally {
        running = false;
      }
    },
    // After a reload: show the last finished step again by reading and checking it, without sending anything.
    async refresh() {
      if (running || progress.done === 0) return;
      running = true;
      try {
        const index = progress.done - 1;
        const step = STEPS[index];
        set({ phase: 'running', shownIndex: index, label: 'Reading the current state…' });
        const world = await readAll(resolve(step.reads, progress.memo));
        const checks = step.verify(world, progress.memo, progress.outcomes[step.id] ?? [], env);
        set({ phase: progress.done >= STEPS.length ? 'complete' : 'idle', checks, world, error: null, label: '' });
      } catch (e) {
        set({ phase: e?.status === 401 ? 'fatal' : 'failed', error: { message: e?.status === 401 ? 'This guided demo has expired. Start a new one.' : e?.message ?? 'Could not read the current state.', retryable: e?.status !== 401 }, label: '' });
      } finally {
        running = false;
      }
    },
  };
}
