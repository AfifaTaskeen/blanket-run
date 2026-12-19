import { useCallback, useEffect, useRef, useState } from 'react';
import AppShell from './components/AppShell.jsx';
import Coordinator from './pages/Coordinator.jsx';
import DemoEntry from './pages/DemoEntry.jsx';
import Guide from './pages/Guide.jsx';
import Landing from './pages/Landing.jsx';
import Shelter from './pages/Shelter.jsx';
import Volunteer from './pages/Volunteer.jsx';
import { onSessionExpired } from './lib/api.js';
import { OutboxProvider, useOutbox } from './lib/OutboxProvider.jsx';
import { clearSession, findLink, loadSession } from './lib/session.js';

// Routes live in the #fragment (no server rewrite rules needed on Amplify, and no secret ever appears in the address):
//   #/  home    #/demo  demo entry    #/expired  demo entry with a notice    #/guide  the guided demo (its own session)
//   #/w/coordinator[/deliveries[/<run>]|/stock]   #/w/shelter/S1[/incoming[/<run>]]   #/w/volunteer/V1[/runs[/<run>]]
const currentHash = () => window.location.hash.replace(/^#/, '') || '/';
const go = (hash) => { window.location.hash = hash; };
const WORKSPACE = /^\/w\/(coordinator|shelter\/[A-Za-z0-9_-]+|volunteer\/[A-Za-z0-9_-]+)(?:\/(.*))?$/;
const SCREENS = { coordinator: Coordinator, shelter: Shelter, volunteer: Volunteer };

export default function App() {
  const [session, setSession] = useState(() => loadSession(window.sessionStorage));
  return (
    <OutboxProvider session={session}>
      <Routes session={session} setSession={setSession} />
    </OutboxProvider>
  );
}

function Routes({ session, setSession }) {
  const [route, setRoute] = useState(currentHash);
  const sync = useOutbox();

  useEffect(() => {
    const onHash = () => setRoute(currentHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Ending a demo. By choice, whatever was saved on this device for it is discarded with it (the tokens it needs are gone
  // too). When the demo EXPIRED instead, the saved items are kept, marked as failed, so the next screen can say so.
  const end = useCallback((to, { keepSaved = false } = {}) => {
    if (!keepSaved) sync.clearAll();
    clearSession(window.sessionStorage);
    setSession(null);
    // Set the route in the same update. Otherwise React renders "no demo" while the route still names a workspace, and the
    // workspace branch below redirects to #/expired, so choosing "Start a new demo" used to land on "Your demo ended".
    setRoute(to);
    go(to);
  }, [sync.clearAll, setSession]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => onSessionExpired(() => end('/expired', { keepSaved: true })), [end]);

  // Never throw away unsent work without saying so.
  const endByChoice = useCallback((to) => {
    const open = sync.openCount();
    if (open > 0 && !window.confirm(`${open} change${open === 1 ? ' is' : 's are'} saved on this device and not sent yet. Ending this demo discards ${open === 1 ? 'it' : 'them'}. Continue?`)) return;
    end(to);
  }, [sync.openCount, end]); // eslint-disable-line react-hooks/exhaustive-deps

  // Moving to another screen starts it at the top, with focus moved to it, for keyboard and screen-reader users.
  // On the very first load focus stays where the browser put it (the top of the page), so the first Tab reaches
  // the "Skip to content" link as people expect. Comparing with the previous screen (not a "first run" flag) also
  // keeps this right under React StrictMode, which runs effects twice in development.
  const screenKey = route.split('/').slice(0, 5).join('/');
  const shownKey = useRef(screenKey);
  useEffect(() => {
    if (shownKey.current === screenKey) return;
    shownKey.current = screenKey;
    window.scrollTo(0, 0);
    document.getElementById('main')?.focus({ preventScroll: true });
  }, [screenKey]);

  const skip = <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>;

  const ws = route.match(WORKSPACE);
  if (ws) {
    if (!session) {
      go('/expired');
      return null;
    }
    const link = findLink(session, ws[1]);
    if (!link) {
      go('/demo');
      return null;
    }
    const Screen = SCREENS[link.role];
    return (
      <>
        {skip}
        <AppShell session={session} link={link} sub={ws[2] ?? ''} onNewDemo={() => endByChoice('/demo')} onEnd={() => endByChoice('/')}>
          <Screen sub={ws[2] ?? ''} link={link} />
        </AppShell>
      </>
    );
  }

  // The guided demo keeps a session, tokens and outbox of its own, so it can be opened beside an explore session without touching it.
  if (route === '/guide') return <>{skip}<Guide /></>;

  if (route === '/demo' || route === '/expired') {
    return (
      <>
        {skip}
        <DemoEntry session={session} expired={route === '/expired'} onStarted={(s) => { sync.clearAll(); setSession(s); go('/demo'); }} onNewDemo={() => endByChoice('/demo')} />
      </>
    );
  }

  return <>{skip}<Landing hasSession={Boolean(session)} /></>;
}
