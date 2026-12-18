import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { getState, newIdempotencyKey, sendCommand } from './api.js';
import { createIntentKeeper } from './intent.js';
import { usePolling } from './usePolling.js';

// One workspace = one token = one polled copy of the ledger. Everything below it reads from this context.
const LedgerContext = createContext(null);

export function LedgerProvider({ link, children }) {
  const fetcher = useCallback((signal) => getState({ token: link.token, signal }), [link.token]);
  const { data, error, loading, updatedAt, refresh } = usePolling(fetcher);
  const value = useMemo(() => ({ data, error, loading, updatedAt, refresh, link }), [data, error, loading, updatedAt, refresh, link]);
  return <LedgerContext.Provider value={value}>{children}</LedgerContext.Provider>;
}

export const useLedger = () => useContext(LedgerContext);

// Sends one kind of change safely. `request` is { method, path, body } from commands.js.
//   - the Idempotency-Key is held per intention (see intent.js), so a retry can never act twice
//   - on success the ledger is reloaded, so the screen shows what the server now says
//   - a refusal shows the server's own plain-English reason
//   - onError (optional) is told about a refusal AFTER the screen has been reloaded, so a screen whose form disappears
//     with the refresh can still keep the explanation somewhere that survives
export function useAction({ onError } = {}) {
  const { link, refresh } = useLedger();
  const keeper = useRef(createIntentKeeper(() => newIdempotencyKey())).current;
  const [status, setStatus] = useState({ busy: false, error: null, ok: false, retrying: null });
  const inFlight = useRef(false); // a second tap while a change is in flight is ignored, not sent
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const send = useCallback(
    async (request) => {
      if (inFlight.current) return null;
      inFlight.current = true;
      setStatus({ busy: true, error: null, ok: false, retrying: null });
      try {
        const result = await sendCommand({
          ...request,
          token: link.token,
          idempotencyKey: keeper.keyFor(request),
          onRetry: ({ nextAttempt, maxAttempts }) => setStatus((s) => ({ ...s, retrying: `The server is busy. Trying again (${nextAttempt} of ${maxAttempts})…` })),
        });
        keeper.settle({ unknown: false });
        setStatus({ busy: false, error: null, ok: true, retrying: null });
        await refresh();
        return result;
      } catch (error) {
        keeper.settle({ unknown: Boolean(error.uncertain) });
        setStatus({ busy: false, error, ok: false, retrying: null });
        if (error.status === 409) await refresh(); // the world moved on: show the user what it looks like now
        onErrorRef.current?.(error);
        return null;
      } finally {
        inFlight.current = false;
      }
    },
    [link.token, keeper, refresh],
  );
  const reset = useCallback(() => setStatus({ busy: false, error: null, ok: false, retrying: null }), []);
  return { ...status, send, reset };
}
