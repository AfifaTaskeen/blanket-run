import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import Logo from '../components/Logo.jsx';
import { Button, Notice } from '../components/ui.jsx';
import { apiConfigured, createSession } from '../lib/api.js';
import { useOutbox } from '../lib/OutboxProvider.jsx';
import { saveSession, workspaceId } from '../lib/session.js';

const ICON = { coordinator: 'stock', shelter: 'home', volunteer: 'van' };
const JOB = {
  coordinator: 'Record donations, watch deliveries, and resolve what is stuck.',
  shelter: 'Say what you need and count what arrives.',
  volunteer: 'Claim a delivery, collect it and report your counts.',
};
const TRY = [
  'As Asha, claim 20 blankets for Shelter A.',
  'As the coordinator, count the pickup out. As Asha, count it in.',
  'As Shelter A, lower the request to 8.',
  'As Asha, confirm the new plan. Then watch the coordinator try to close it.',
];

export default function DemoEntry({ session, expired, onStarted, onNewDemo }) {
  const [phase, setPhase] = useState('idle');
  const [message, setMessage] = useState('');
  const [error, setError] = useState(null);
  // With no demo open, anything still saved on this device belonged to one that ended. Say so plainly: none of it can be sent now.
  const { entries } = useOutbox();
  const unsent = session ? [] : entries.filter((e) => e.state !== 'synced');

  async function start() {
    setPhase('busy');
    setError(null);
    setMessage('Setting up your demo…');
    try {
      const created = await createSession({ onRetry: ({ nextAttempt, maxAttempts }) => setMessage(`The server is busy. Trying again (${nextAttempt} of ${maxAttempts})…`) });
      onStarted(saveSession(window.sessionStorage, created));
    } catch (e) {
      setError(e);
      setPhase('error');
    }
  }

  return (
    <div className="entry">
      <header className="entry__bar"><Logo /></header>
      <main id="main" tabIndex="-1" className="entry__main">
        {expired && <Notice tone="exception" title="Your demo ended.">Demos last 24 hours. Start a new one to continue.</Notice>}
        {unsent.length > 0 && (
          <Notice tone="block" title={`${unsent.length} saved change${unsent.length === 1 ? ' was' : 's were'} not sent.`}>
            <ul className="unsent">
              {unsent.map((e) => (
                <li key={e.id}>
                  <strong>{e.label}</strong>. {e.failure?.message ?? 'The demo ended before this could be sent. It was not recorded.'}
                </li>
              ))}
            </ul>
            Starting a new demo clears this list.
          </Notice>
        )}
        {!apiConfigured && <Notice tone="block" title="Not connected to a backend.">VITE_API_URL is not set, so a demo cannot be created.</Notice>}

        {!session ? (
          <section className="entry__start" aria-labelledby="start-h">
            <h1 id="start-h">Try Blanket Run</h1>
            <div className="entry__choices">
              <div className="entry__choice">
                <h2>Start guided demo</h2>
                <p>A two-minute walk through a delivery that goes wrong and still balances. You press Next. Every step really runs on the live server.</p>
                <a className="btn btn--primary btn--large" href="#/guide">Start guided demo</a>
              </div>
              <div className="entry__choice">
                <h2>Explore the application</h2>
                <p>You get a private copy of the ledger with two shelters, two volunteers and two collection centres. Pick a role and try things yourself. Nothing you do affects anyone else.</p>
                {phase === 'error' && error && (
                  <Notice tone="block" title={error.status === 0 ? 'You appear to be offline.' : error.busy ? 'The server is busy right now.' : 'The demo could not be created.'}>{error.message}</Notice>
                )}
                <Button variant="outline" size="large" busy={phase === 'busy'} disabled={!apiConfigured} onClick={start}>
                  {phase === 'busy' ? 'Setting up…' : phase === 'error' ? 'Try again' : 'Create my demo'}
                </Button>
                <p className="muted" aria-live="polite">{phase === 'busy' ? message : 'Fictional data. Expires after 24 hours.'}</p>
              </div>
            </div>
          </section>
        ) : (
          <div className="entry__grid">
            <section aria-labelledby="who-h">
              <h1 id="who-h">Who do you want to be?</h1>
              <p className="lead">Each person sees only their own part of the ledger. You can switch at any time from the demo bar.</p>
              <ul className="whom">
                {session.links.map((l) => (
                  <li key={workspaceId(l)}>
                    <a href={`#/w/${workspaceId(l)}`}>
                      <Icon name={ICON[l.role]} size={26} />
                      <span className="whom__text">
                        <strong>{l.label}</strong>
                        <span>{JOB[l.role]}</span>
                      </span>
                      <Icon name="chevron" size={20} />
                    </a>
                  </li>
                ))}
              </ul>
              <Button variant="ghost" onClick={onNewDemo}>Start over with a fresh demo</Button>
              <a className="btn btn--ghost" href="#/guide">Watch the guided demo instead</a>
            </section>
            <aside className="try" aria-labelledby="try-h">
              <h2 id="try-h">A first run</h2>
              <ol>{TRY.map((t) => <li key={t}>{t}</li>)}</ol>
            </aside>
          </div>
        )}
      </main>
    </div>
  );
}
