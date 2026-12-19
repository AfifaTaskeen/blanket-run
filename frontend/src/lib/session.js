// The demo session, kept in sessionStorage (this browser tab only; gone when the tab closes).
//
// POST /sessions returns one secret link (token) per role, ONCE. We keep all of them here so the user can switch
// workspaces, but each workspace only ever reads its own token (tokenFor), and tokens are never put in a URL,
// logged or sent anywhere except in that workspace's Authorization header.
//
// Functions take the storage as an argument so they can be tested without a browser.

const KEY = 'blanket-run.session.v1';

// `key` lets the guided demo keep a session of its own beside the explore session (default: the explore session's key).
export function saveSession(storage, created, key = KEY) {
  const session = {
    sessionId: created.sessionId,
    expiresAt: created.expiresAt, // an ISO date-time string, exactly as POST /sessions sends it
    links: created.links.map(({ role, subject, label, token }) => ({ role, subject: subject ?? null, label, token })),
  };
  storage.setItem(key, JSON.stringify(session));
  return session;
}

export function loadSession(storage, nowMs = Date.now(), key = KEY) {
  let session;
  try {
    session = JSON.parse(storage.getItem(key));
  } catch {
    session = null;
  }
  const valid =
    session &&
    typeof session.sessionId === 'string' &&
    Number.isFinite(Date.parse(session.expiresAt)) &&
    Array.isArray(session.links) &&
    session.links.every((l) => l && typeof l.token === 'string' && typeof l.role === 'string');
  if (!valid || Date.parse(session.expiresAt) <= nowMs) {
    storage.removeItem(key);
    return null;
  }
  return session;
}

export function clearSession(storage, key = KEY) {
  storage.removeItem(key);
}

// A workspace is one role link, named in the address bar without any secret: "coordinator", "shelter/S1", "volunteer/V1".
export const workspaceId = (link) => (link.subject ? `${link.role}/${link.subject}` : link.role);

export const findLink = (session, id) => session?.links.find((l) => workspaceId(l) === id) ?? null;
