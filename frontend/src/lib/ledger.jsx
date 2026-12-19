import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { getState } from './api.js';
import { labelFor } from './commands.js';
import { useOutbox } from './OutboxProvider.jsx';
import { usePolling } from './usePolling.js';

// One workspace = one token = one polled copy of the ledger. Everything below it reads from this context.
const LedgerContext = createContext(null);

export function LedgerProvider({ link, children }) {
  const fetcher = useCallback((signal) => getState({ token: link.token, signal }), [link.token]);
  const { data, error, loading, updatedAt, refresh } = usePolling(fetcher);
  const sync = useOutbox();
  // Numbers on screen come only from the server. So when something finishes syncing in the background, or the
  // connection returns, look again straight away instead of waiting for the next 20-second poll.
  useEffect(() => sync.onSynced(() => refresh()), [sync.onSynced, refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    window.addEventListener('online', refresh);
    return () => window.removeEventListener('online', refresh);
  }, [refresh]);
  const value = useMemo(() => ({ data, error, loading, updatedAt, refresh, link }), [data, error, loading, updatedAt, refresh, link]);
  return <LedgerContext.Provider value={value}>{children}</LedgerContext.Provider>;
}

export const useLedger = () => useContext(LedgerContext);

const OFFLINE = { status: 0, code: 'OFFLINE', message: 'You are offline, so nothing was sent. Reconnect and try again.', uncertain: false };

// Sends one kind of change safely. `request` is { method, path, body } from commands.js.
//   - meta.kind 'report' (a handover count) may wait on the device while offline; anything else needs a connection
//   - the change is written to the outbox BEFORE it is sent, with its Idempotency-Key, so a retry (even after a reload)
//     repeats the same request and can never act twice (see outbox.js and sync.js)
//   - on success the ledger is reloaded, so the screen shows what the server now says (never what we hoped for)
//   - a refusal shows the server's own plain-English reason
//   - if there was no answer, the change stays in the outbox and `queued` is set: it is not confirmed yet
//   - onError (optional) is told about a refusal AFTER the screen has been reloaded, so a screen whose form disappears
//     with the refresh can still keep the explanation somewhere that survives
export function useAction({ onError } = {}) {
  const { link, refresh } = useLedger();
  const sync = useOutbox();
  const [status, setStatus] = useState({ busy: false, error: null, ok: false, retrying: null, queued: null });
  const inFlight = useRef(false); // a second tap while a change is in flight is ignored, not sent
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const send = useCallback(
    async (request, meta = {}) => {
      if (inFlight.current) return null;
      inFlight.current = true;
      setStatus({ busy: true, error: null, ok: false, retrying: null, queued: null });
      try {
        const out = await sync.run(link, request, {
          kind: 'write',
          label: labelFor(request),
          ...meta,
          onRetry: ({ nextAttempt, maxAttempts }) => setStatus((s) => ({ ...s, retrying: `The server is busy. Trying again (${nextAttempt} of ${maxAttempts})…` })),
        });
        switch (out.status) {
          case 'synced':
            setStatus({ busy: false, error: null, ok: true, retrying: null, queued: null });
            await refresh();
            return out.result;
          case 'refused':
            setStatus({ busy: false, error: out.error, ok: false, retrying: null, queued: null });
            if (out.error.status === 409) await refresh(); // the world moved on: show the user what it looks like now
            onErrorRef.current?.(out.error);
            return null;
          case 'queued':
          case 'uncertain':
            setStatus({ busy: false, error: null, ok: false, retrying: null, queued: out.entry });
            return null;
          case 'offline':
            setStatus({ busy: false, error: OFFLINE, ok: false, retrying: null, queued: null });
            return null;
          default: // expired (the app is already moving to the "demo ended" screen) or unavailable
            setStatus({ busy: false, error: out.error ?? { status: 0, code: 'UNAVAILABLE', message: 'This could not be sent.' }, ok: false, retrying: null, queued: null });
            return null;
        }
      } finally {
        inFlight.current = false;
      }
    },
    [link, refresh, sync.run], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const reset = useCallback(() => setStatus({ busy: false, error: null, ok: false, retrying: null, queued: null }), []);
  return { ...status, send, reset };
}
