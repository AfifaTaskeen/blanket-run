import { useCallback, useEffect, useRef, useState } from 'react';

// Load something now, then refresh it politely:
//  - one request at a time (never overlapping),
//  - nothing while the tab is hidden; a refresh as soon as it is visible again if the data is old,
//  - after a failure, wait longer each time (up to 2 minutes) instead of hammering a busy server,
//  - stop for good on a 401 (the session is over; the app shows the expired screen).
// The server has a small shared request allowance, so the default is a slow 20 seconds.
export function usePolling(fetcher, { intervalMs = 20_000, maxBackoffMs = 120_000 } = {}) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState(null);
  const run = useRef(null);

  useEffect(() => {
    let stopped = false; // no more polling (unmounted, or the session ended)
    let unmounted = false;
    let timer = null;
    let failures = 0;
    let inFlight = false;
    let lastOkAt = 0;
    let controller = null;

    const schedule = () => {
      clearTimeout(timer);
      if (stopped || document.hidden) return;
      const wait = Math.min(maxBackoffMs, intervalMs * 2 ** failures);
      timer = setTimeout(tick, wait);
    };

    async function tick() {
      if (stopped || inFlight) return;
      inFlight = true;
      controller = new AbortController();
      try {
        const result = await fetcher(controller.signal);
        if (unmounted) return;
        failures = 0;
        lastOkAt = Date.now();
        setData(result);
        setError(null);
        setUpdatedAt(new Date());
      } catch (e) {
        if (unmounted || controller.signal.aborted) return;
        failures += 1;
        setError(e);
        if (e?.status === 401) {
          stopped = true;
          return;
        }
      } finally {
        inFlight = false;
        if (!unmounted) setLoading(false);
        schedule();
      }
    }

    const onVisibility = () => {
      if (document.hidden) {
        clearTimeout(timer);
      } else if (Date.now() - lastOkAt >= intervalMs) {
        tick();
      } else {
        schedule();
      }
    };

    run.current = () => {
      clearTimeout(timer);
      failures = 0;
      return tick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    tick();

    return () => {
      stopped = true;
      unmounted = true;
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [fetcher, intervalMs, maxBackoffMs]);

  const refresh = useCallback(() => run.current?.(), []);
  return { data, error, loading, updatedAt, refresh };
}
