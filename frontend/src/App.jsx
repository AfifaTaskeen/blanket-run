import { useCallback, useEffect, useRef, useState } from 'react';
import AppShell from './components/AppShell.jsx';
import Coordinator from './pages/Coordinator.jsx';
import DemoEntry from './pages/DemoEntry.jsx';
import Landing from './pages/Landing.jsx';
import Shelter from './pages/Shelter.jsx';
import Volunteer from './pages/Volunteer.jsx';
import { onSessionExpired } from './lib/api.js';
import { clearSession, findLink, loadSession } from './lib/session.js';

// Routes live in the #fragment (no server rewrite rules needed on Amplify, and no secret ever appears in the address):
//   #/  home    #/demo  demo entry    #/expired  demo entry with a notice
//   #/w/coordinator[/deliveries[/<run>]|/stock]   #/w/shelter/S1[/incoming[/<run>]]   #/w/volunteer/V1[/runs[/<run>]]
const currentHash = () => window.location.hash.replace(/^#/, '') || '/';
const go = (hash) => { window.location.hash = hash; };
const WORKSPACE = /^\/w\/(coordinator|shelter\/[A-Za-z0-9_-]+|volunteer\/[A-Za-z0-9_-]+)(?:\/(.*))?$/;
const SCREENS = { coordinator: Coordinator, shelter: Shelter, volunteer: Volunteer };

export default function App() {
  const [route, setRoute] = useState(currentHash);
  const [session, setSession] = useState(() => loadSession(window.sessionStorage));

  useEffect(() => {
    const onHash = () => setRoute(currentHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const end = useCallback((to) => {
    clearSession(window.sessionStorage);
    setSession(null);
    go(to);
  }, []);
  useEffect(() => onSessionExpired(() => end('/expired')), [end]);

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
        <AppShell session={session} link={link} sub={ws[2] ?? ''} onNewDemo={() => end('/demo')} onEnd={() => end('/')}>
          <Screen sub={ws[2] ?? ''} link={link} />
        </AppShell>
      </>
    );
  }

  if (route === '/demo' || route === '/expired') {
    return (
      <>
        {skip}
        <DemoEntry session={session} expired={route === '/expired'} onStarted={(s) => { setSession(s); go('/demo'); }} onNewDemo={() => end('/demo')} />
      </>
    );
  }

  return <>{skip}<Landing hasSession={Boolean(session)} /></>;
}
