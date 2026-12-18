import { test } from 'node:test';
import assert from 'node:assert/strict';
import { saveSession, loadSession, clearSession, workspaceId, findLink } from './session.js';

const memoryStorage = () => {
  const data = new Map();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)), removeItem: (k) => data.delete(k) };
};

const created = {
  sessionId: 'sabc',
  expiresAt: new Date(2_000_000_000).toISOString(),
  links: [
    { role: 'coordinator', subject: null, label: 'Coordinator', token: 'br_c', extra: 'dropped' },
    { role: 'shelter', subject: 'S1', label: 'Shelter A', token: 'br_s1' },
    { role: 'volunteer', subject: 'V1', label: 'Asha', token: 'br_v1' },
  ],
};

test('saves and loads a session, keeping only the known fields', () => {
  const storage = memoryStorage();
  saveSession(storage, created);
  const loaded = loadSession(storage, 1_000_000_000);
  assert.equal(loaded.sessionId, 'sabc');
  assert.equal(loaded.links.length, 3);
  assert.equal('extra' in loaded.links[0], false);
});

test('an expired session is discarded and removed', () => {
  const storage = memoryStorage();
  saveSession(storage, created);
  assert.equal(loadSession(storage, 2_000_000_001), null);
  assert.equal(storage.getItem('blanket-run.session.v1'), null);
});

test('corrupt or incomplete storage is treated as no session', () => {
  const storage = memoryStorage();
  storage.setItem('blanket-run.session.v1', '{not json');
  assert.equal(loadSession(storage), null);
  storage.setItem('blanket-run.session.v1', JSON.stringify({ sessionId: 'x', expiresAt: new Date(9e12).toISOString(), links: [{ role: 'shelter' }] }));
  assert.equal(loadSession(storage), null);
});

test('clearSession forgets everything', () => {
  const storage = memoryStorage();
  saveSession(storage, created);
  clearSession(storage);
  assert.equal(loadSession(storage, 0), null);
});

test('an expiry that is not a date is rejected', () => {
  const storage = memoryStorage();
  saveSession(storage, { ...created, expiresAt: 1_800_000_000 });
  assert.equal(loadSession(storage, 0), null);
});

test('workspace ids never contain a token, and each id finds only its own link', () => {
  const storage = memoryStorage();
  const session = saveSession(storage, created);
  const ids = session.links.map(workspaceId);
  assert.deepEqual(ids, ['coordinator', 'shelter/S1', 'volunteer/V1']);
  for (const id of ids) assert.equal(id.includes('br_'), false);
  assert.equal(findLink(session, 'shelter/S1').token, 'br_s1');
  assert.equal(findLink(session, 'shelter/S2'), null);
});
