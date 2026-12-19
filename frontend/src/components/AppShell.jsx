import { useRef } from 'react';
import Icon from './Icon.jsx';
import { LogoMark } from './Logo.jsx';
import { Button, Loading, Notice } from './ui.jsx';
import SyncStatus from './SyncStatus.jsx';
import { LedgerProvider, useLedger } from '../lib/ledger.jsx';
import { workspaceId } from '../lib/session.js';
import { href } from '../pages/common.jsx';

const NAV = {
  coordinator: [['', 'Overview', 'grid'], ['deliveries', 'Deliveries', 'van'], ['stock', 'Stock', 'stock']],
  shelter: [['', 'Requests', 'home'], ['incoming', 'Incoming', 'van']],
  volunteer: [['', 'Find work', 'search'], ['runs', 'My deliveries', 'van']],
};
const ROLE_NAME = { coordinator: 'Collection centre', shelter: 'Shelter', volunteer: 'Volunteer' };

// The demo bar is NOT part of the product: it exists only so a reviewer can change who they are.
// Real users would have one role from signing in, and would never see it.
function DemoBar({ session, current, onNewDemo, onEnd }) {
  const menu = useRef(null);
  // Escape closes the open menu and puts focus back on the button that opened it.
  const onKeyDown = (e) => {
    if (e.key !== 'Escape' || !menu.current?.open) return;
    e.preventDefault();
    menu.current.open = false;
    menu.current.querySelector('summary')?.focus();
  };
  return (
    <div className="demobar">
      <p className="demobar__label">
        <span className="demobar__tag">Demo</span> Fictional data
      </p>
      <details className="switcher" ref={menu} onKeyDown={onKeyDown}>
        <summary>
          <Icon name="swap" size={16} /> Viewing as {current.label}
        </summary>
        <ul className="switcher__menu">
          {session.links.map((l) => {
            const id = workspaceId(l);
            return (
              <li key={id}>
                <a href={href(l)} aria-current={id === workspaceId(current) ? 'true' : undefined}>
                  <span>{l.label}</span>
                  <span className="muted">{ROLE_NAME[l.role]}</span>
                </a>
              </li>
            );
          })}
          <li className="switcher__sep">
            <button type="button" onClick={onNewDemo}>Start a new demo</button>
          </li>
          <li>
            <button type="button" onClick={onEnd}>End this demo</button>
          </li>
        </ul>
      </details>
    </div>
  );
}

function Frame({ session, link, sub, children, onNewDemo, onEnd }) {
  const nav = NAV[link.role];
  const active = (path) => (path === '' ? sub === '' : sub === path || sub.startsWith(`${path}/`));
  return (
    <div className={`app app--${link.role}`}>
      <DemoBar session={session} current={link} onNewDemo={onNewDemo} onEnd={onEnd} />
      <div className="app__body">
        <nav className="appnav" aria-label={`${ROLE_NAME[link.role]} navigation`}>
          <a className="appnav__brand" href="#/" aria-label="Blanket Run, home">
            <LogoMark size={30} />
            <span>Blanket Run</span>
          </a>
          <p className="appnav__who">
            <span>{ROLE_NAME[link.role]}</span>
            <strong>{link.label}</strong>
          </p>
          <ul>
            {nav.map(([path, label, icon]) => (
              <li key={path}>
                <a href={href(link, path)} aria-current={active(path) ? 'page' : undefined}>
                  <Icon name={icon} size={22} />
                  <span>{label}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
        <main id="main" className="app__main" tabIndex="-1">
          <SyncStatus link={link} />
          {children}
        </main>
      </div>
    </div>
  );
}

function Gate({ children }) {
  const { data, error, loading, refresh } = useLedger();
  if (loading && !data) return <Loading>Opening your workspace…</Loading>;
  if (!data) {
    return (
      <Notice tone="block" title="This workspace could not be opened." action={<Button variant="outline" onClick={refresh}>Try again</Button>}>
        {error?.status === 0 ? 'You appear to be offline.' : error?.busy ? 'The server is busy right now.' : error?.message ?? 'Unknown error.'}
      </Notice>
    );
  }
  return (
    <>
      {error && <Notice tone="exception" title="Showing the last data we have.">{error.status === 0 ? 'You appear to be offline.' : 'The server is busy.'} We will keep trying.</Notice>}
      {children}
    </>
  );
}

export default function AppShell({ session, link, sub, onNewDemo, onEnd, children }) {
  return (
    <LedgerProvider key={workspaceId(link)} link={link}>
      <Frame session={session} link={link} sub={sub} onNewDemo={onNewDemo} onEnd={onEnd}>
        <Gate>{children}</Gate>
      </Frame>
    </LedgerProvider>
  );
}
