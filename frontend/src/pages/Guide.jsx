import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Checks, Progress, RoleView, SimulatedChip } from '../components/GuideViews.jsx';
import Icon from '../components/Icon.jsx';
import Logo from '../components/Logo.jsx';
import { Button, Notice } from '../components/ui.jsx';
import { apiConfigured, createSession, getState } from '../lib/api.js';
import { GUIDE_KEYS, STEPS, clearGuide, loadProgress, resolve, saveProgress } from '../lib/guide.js';
import { createGuideRunner } from '../lib/guideRunner.js';
import { OutboxProvider, createOfflineSwitch, useOutbox } from '../lib/OutboxProvider.jsx';
import { signatureOf } from '../lib/outbox.js';
import { loadSession, saveSession, workspaceId } from '../lib/session.js';

// The guided demo: the recovery journey from claim to a balanced close, step by step, on the live server.
// It has its OWN demo session, tokens, outbox and progress (separate storage keys), so it never touches a demo the
// visitor is exploring, and a 401 here can never end that one. Every step sends real requests through the app's own
// outbox, idempotency keys and retries, then reads the server back and shows what it actually said.

const sleep = (ms) => new Promise((resolve_) => setTimeout(resolve_, ms));
const isFinal = (e) => e.state === 'synced' || e.state === 'failed' || e.state === 'stalled';

export default function Guide() {
  const [session, setSession] = useState(() => loadSession(window.sessionStorage, Date.now(), GUIDE_KEYS.session));
  const [offlineSwitch] = useState(createOfflineSwitch);
  return (
    <OutboxProvider session={session} storageKey={GUIDE_KEYS.outbox} isolated offlineSwitch={offlineSwitch}>
      <Frame>
        {session ? (
          <Player key={session.sessionId} session={session} offlineSwitch={offlineSwitch} onEnded={() => setSession(null)} />
        ) : (
          <Intro onStarted={(s) => setSession(s)} />
        )}
      </Frame>
    </OutboxProvider>
  );
}

function Frame({ children }) {
  return (
    <div className="guide">
      <header className="guide__bar">
        <Logo />
        <p className="guide__tag"><span className="demobar__tag">Guided demo</span> Fictional data, live server</p>
        <a className="guide__link" href="#/demo">Explore the application instead</a>
      </header>
      <main id="main" tabIndex="-1" className="guide__main">{children}</main>
    </div>
  );
}

function Intro({ onStarted }) {
  const [phase, setPhase] = useState('idle');
  const [message, setMessage] = useState('');
  const [error, setError] = useState(null);
  async function start() {
    setPhase('busy');
    setError(null);
    setMessage('Setting up a private demo…');
    try {
      const created = await createSession({ onRetry: ({ nextAttempt, maxAttempts }) => setMessage(`The server is busy. Trying again (${nextAttempt} of ${maxAttempts})…`) });
      onStarted(saveSession(window.sessionStorage, created, GUIDE_KEYS.session));
    } catch (e) {
      setError(e);
      setPhase('error');
    }
  }
  return (
    <section className="guide__intro" aria-labelledby="gi-h">
      <h1 id="gi-h">Watch a delivery go wrong, and still balance.</h1>
      <p className="lead">
        Fifteen short steps. In each one a real person acts on a real, private copy of the ledger, and the guide shows what the server
        said back. You press Next. Nothing is pre-recorded.
      </p>
      <ul className="guide__facts">
        <li>A volunteer claims 20 blankets, then the shelter lowers its request to 8.</li>
        <li>Two counts disagree. One of them is made with no signal.</li>
        <li>The delivery refuses to close until all 12 left-over blankets have a home.</li>
      </ul>
      {!apiConfigured && <Notice tone="block" title="Not connected to a backend.">VITE_API_URL is not set, so a demo cannot be created.</Notice>}
      {phase === 'error' && error && <Notice tone="block" title={error.status === 0 ? 'You appear to be offline.' : error.busy ? 'The server is busy right now.' : 'The demo could not be created.'}>{error.message}</Notice>}
      <div className="guide__start">
        <Button variant="primary" size="large" busy={phase === 'busy'} disabled={!apiConfigured} onClick={start}>
          {phase === 'busy' ? 'Setting up…' : phase === 'error' ? 'Try again' : 'Start guided demo'}
        </Button>
        <p className="muted" aria-live="polite">{phase === 'busy' ? message : 'About two minutes. Separate from any demo you are exploring.'}</p>
      </div>
    </section>
  );
}

function Player({ session, offlineSwitch, onEnded }) {
  const sync = useOutbox();
  const syncRef = useRef(sync);
  syncRef.current = sync;
  const [confirmRestart, setConfirmRestart] = useState(false);

  const runnerRef = useRef(null);
  if (!runnerRef.current) {
    const linkOf = (ws) => session.links.find((l) => workspaceId(l) === ws);
    runnerRef.current = createGuideRunner({
      getState: (ws) => getState({ token: linkOf(ws)?.token, expectSession: false }),
      execute: (ws, request, meta) => syncRef.current.run(linkOf(ws), request, meta),
      controls: {
        setOffline: (value) => offlineSwitch.set(value),
        entry: (id) => (id ? syncRef.current.entry(id) : null),
        async waitForEntry(id, ms) {
          const started = Date.now();
          for (;;) {
            const entry = syncRef.current.entry(id);
            if (!entry) return { entry: null, timedOut: false };
            if (isFinal(entry)) return { entry, timedOut: false };
            if (Date.now() - started > ms) return { entry, timedOut: true };
            await sleep(150);
          }
        },
        findSynced: (ws, request) =>
          syncRef.current.snapshot().find((e) => e.sessionId === session.sessionId && e.actor === ws && e.state === 'synced' && signatureOf(e) === signatureOf(request)) ?? null,
      },
      progress: loadProgress(window.sessionStorage, session.sessionId),
      save: (p) => saveProgress(window.sessionStorage, p),
    });
  }
  const runner = runnerRef.current;
  const snap = useSyncExternalStore(runner.subscribe, runner.snapshot);

  // First time: set the scene (reads only). After a reload: read the last finished step again, sending nothing.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (snap.done === 0) runner.next();
    else runner.refresh();
  }, [runner, snap.done]);

  // Leaving this screen ends the simulated connection loss, so it cannot linger into the explore session.
  useEffect(() => () => offlineSwitch.set(false), [offlineSwitch]);

  function restart() {
    offlineSwitch.set(false);
    sync.clearAll();
    clearGuide(window.sessionStorage);
    onEnded();
  }

  const { phase, done, shownIndex, memo, outcomes, world, checks, error, label } = snap;
  const running = phase === 'running';
  const finished = phase === 'complete';
  const shown = shownIndex != null ? STEPS[shownIndex] : null;

  // The action button is disabled while a step runs, and a disabled button loses keyboard focus. When the step ends,
  // give focus back to the button, but only if focus was actually lost, so a mouse user who clicked elsewhere is left alone.
  const actionBox = useRef(null);
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) {
      const active = document.activeElement;
      if (!active || active === document.body || active.id === 'main') actionBox.current?.querySelector('button:not([disabled]), a')?.focus();
    }
    wasRunning.current = running;
  }, [running]);
  const next = done < STEPS.length ? STEPS[done] : null;
  const verifyFailed = phase === 'failed' && checks.length > 0;
  // While a step runs, keep showing the screens of the last finished step instead of blanking them.
  const viewStep = running ? STEPS[done - 1] ?? shown : shown;
  const views = viewStep ? resolve(viewStep.show, memo) : [];

  let action = null;
  if (phase === 'fatal') action = <Button variant="primary" size="large" onClick={restart}>Start a new guided demo</Button>;
  else if (finished) action = <a className="btn btn--primary btn--large" href="#/demo">Explore the application <Icon name="arrow" size={20} /></a>;
  else if (phase === 'failed') {
    action = error?.retryable ? (
      <Button variant="primary" size="large" onClick={() => runner.next()}>{verifyFailed ? 'Check again' : 'Try this step again'}</Button>
    ) : null;
  } else if (next) {
    action = (
      <Button variant="primary" size="large" busy={running} disabled={running || shownIndex == null} onClick={() => runner.next()}>
        {running ? 'Working…' : <>Next: {next.button} <Icon name="arrow" size={20} /></>}
      </Button>
    );
  }

  return (
    <>
      <Progress done={done} shown={shownIndex ?? 0} active={running || phase === 'failed' ? shownIndex : null} />
      <div className="guide__layout">
        <aside className="gstory" aria-live="polite" aria-busy={running}>
          {shown ? (
            <>
              <p className="eyebrow">
                {shownIndex === 0 ? 'The scene' : `Step ${shownIndex} of ${STEPS.length - 1}`}
                {shown.who.length > 0 && ` · ${shown.who.join(' and ')}`}
              </p>
              <h1>{shown.title}</h1>
              {shown.simulated && <p><SimulatedChip /></p>}
              <p className="gstory__text">{shown.story}</p>
              {shown.simulated && (
                <p className="muted">The guide only pauses Asha's sending. The server stays reachable, so you can see it has heard nothing.</p>
              )}
            </>
          ) : (
            <h1>Setting up…</h1>
          )}

          {running && <p className="gstory__working" role="status">{label || 'Working…'}</p>}

          {phase === 'failed' && (
            <Notice tone="block" title={verifyFailed ? 'The server does not agree.' : 'This step did not finish.'}>
              {error?.message}
              {!verifyFailed && <> Nothing was faked, and a retry is safe: it repeats the same request, so it cannot happen twice.</>}
            </Notice>
          )}
          {phase === 'fatal' && <Notice tone="block" title="The guided demo ended.">{error?.message}</Notice>}

          {!running && shown && checks.length > 0 && (
            <>
              <h2 className="gstory__h">What the server confirmed</h2>
              <Checks checks={checks} />
              {phase !== 'failed' && shown.lesson && <p className="gstory__lesson"><strong>Why it matters.</strong> {shown.lesson}</p>}
            </>
          )}

          {finished && (
            <Notice tone="go" title="That was the whole journey.">
              Every step ran on the live server, and the delivery only closed when all 20 blankets were accounted for. You can now explore the same demo yourself.
            </Notice>
          )}

          <div className="gstory__action" ref={actionBox}>{action}</div>

          <p className="gstory__fine muted">
            {confirmRestart ? (
              <>
                Discard this guided demo and start again?{' '}
                <button type="button" className="linkbtn" onClick={restart}>Yes, restart</button>{' · '}
                <button type="button" className="linkbtn" onClick={() => setConfirmRestart(false)}>Keep going</button>
              </>
            ) : (
              <button type="button" className="linkbtn" onClick={() => setConfirmRestart(true)}>Restart the guided demo</button>
            )}
          </p>
        </aside>

        <section className="gviews" aria-labelledby="gviews-h" aria-busy={running}>
          <h2 id="gviews-h" className="sr-only">What each person sees</h2>
          {views.map((v) => (
            <RoleView key={v.ws} parts={v.parts} state={world[v.ws]} step={viewStep} outcomes={outcomes[viewStep.id] ?? []} memo={memo} link={session.links.find((l) => workspaceId(l) === v.ws)} />
          ))}
          {views.length === 0 && !running && <p className="muted">Nothing to show yet.</p>}
        </section>
      </div>
    </>
  );
}
