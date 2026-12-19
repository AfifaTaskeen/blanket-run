import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { sendCommand } from './api.js';
import { createOutbox } from './outbox.js';
import { workspaceId } from './session.js';
import { createSyncEngine } from './sync.js';

// Connects the outbox and the sync engine (plain JavaScript, see outbox.js and sync.js) to the screens.
// It sits above every workspace, so a report keeps syncing while you switch workspaces, and it lives as long as the
// demo session does.
const OutboxContext = createContext(null);

const onlineNow = () => typeof navigator === 'undefined' || navigator.onLine !== false;
function subscribeOnline(callback) {
  window.addEventListener('online', callback);
  window.addEventListener('offline', callback);
  return () => {
    window.removeEventListener('online', callback);
    window.removeEventListener('offline', callback);
  };
}

export function OutboxProvider({ session, children }) {
  const made = useRef(null);
  if (!made.current) {
    const outbox = createOutbox({ storage: window.sessionStorage });
    const sessionRef = { current: null };
    const engine = createSyncEngine({ outbox, getSession: () => sessionRef.current, send: sendCommand, isOnline: onlineNow });
    made.current = { outbox, engine, sessionRef };
  }
  const { outbox, engine, sessionRef } = made.current;

  // The engine reads the session through this ref: tokens never leave the session object, and each entry can only
  // use the token of the workspace it was made in (tokenFor).
  sessionRef.current = session ? { sessionId: session.sessionId, tokenFor: (actor) => session.links.find((l) => workspaceId(l) === actor)?.token ?? null } : null;

  const entries = useSyncExternalStore(outbox.subscribe, outbox.snapshot);
  const online = useSyncExternalStore(subscribeOnline, onlineNow);
  const sessionId = session?.sessionId ?? null;

  useEffect(() => {
    engine.start();
    const wake = () => engine.drain({ force: true }); // the connection is back: try everything now
    const onVisible = () => { if (!document.hidden) engine.drain(); };
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', onVisible);
    engine.drain(); // anything left over from before a reload
    return () => {
      window.removeEventListener('online', wake);
      document.removeEventListener('visibilitychange', onVisible);
      engine.stop();
    };
  }, [engine]);

  useEffect(() => {
    if (!sessionId) engine.expireAll(); // the session ended: whatever was still open can never be sent
    else engine.drain();
  }, [sessionId, engine]);

  const run = useCallback((link, request, meta) => engine.run({ actor: workspaceId(link), request, ...meta }), [engine]);

  const value = useMemo(
    () => ({
      online,
      entries,
      sessionId,
      persistent: outbox.persistent,
      run,
      retry: engine.retry,
      retryAll: () => engine.retryAll(sessionId),
      dismiss: engine.dismiss,
      onSynced: engine.onSynced,
      isBlocked: (entry) => Boolean(engine.blockedBy(entry)),
      openCount: () => outbox.openFor(sessionId).length,
      clearAll: outbox.clearAll,
    }),
    [online, entries, sessionId, run, engine, outbox],
  );
  return <OutboxContext.Provider value={value}>{children}</OutboxContext.Provider>;
}

export const useOutbox = () => useContext(OutboxContext);

// The outbox entries that belong to one workspace of the current demo (never anyone else's).
export function useWorkspaceEntries(link) {
  const { entries, sessionId } = useOutbox();
  const actor = workspaceId(link);
  return useMemo(() => entries.filter((e) => e.sessionId === sessionId && e.actor === actor), [entries, sessionId, actor]);
}
