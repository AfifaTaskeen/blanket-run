import { createHash, randomBytes } from 'node:crypto';
import { failure } from './http.js';

// Demo tokens. A token is 32 random bytes (256 bits); only its SHA-256 hash is stored, so a copy of the
// database does not contain usable links. A token belongs to exactly ONE session, one role and (for shelters
// and volunteers) one person, and expires with the session.
//
// What this proves: the server enforces roles and ownership. What it does NOT prove: who the person is.
// Whoever holds a link has that role. A real product needs real sign-in.
export const TOKEN_PATTERN = /^br_[A-Za-z0-9_-]{43}$/;

export const newToken = (random = randomBytes) => `br_${random(32).toString('base64url')}`;
export const hashToken = (token) => createHash('sha256').update(token).digest('hex');
export const tokenKey = (token) => ({ PK: `TOKEN#${hashToken(token)}`, SK: 'TOKEN' });

export const ROLES = Object.freeze({ COORDINATOR: 'coordinator', SHELTER: 'shelter', VOLUNTEER: 'volunteer' });

// Who is acting, as the store sees it. Idempotency keys are scoped to this.
export const actorIdOf = (role, subject) => `${role}:${subject ?? 'all'}`;

const BEARER = /^Bearer ([^\s]+)$/;

const unauthorized = () => ({
  ok: false,
  response: failure(401, 'UNAUTHORIZED', 'This demo link is missing, invalid or has expired. Start a new demo.'),
});

// Look the caller up from the Authorization header. The answer is deliberately the same for a missing, a
// malformed, an unknown and an expired token, so it tells an attacker nothing.
export async function authenticate(db, headers, nowSeconds) {
  const match = BEARER.exec(headers?.authorization ?? '');
  if (!match || !TOKEN_PATTERN.test(match[1])) return unauthorized();

  const { Item } = await db.get({ Key: tokenKey(match[1]), ConsistentRead: true });
  if (!Item || Item.expiresAt <= nowSeconds) return unauthorized(); // expiry is checked here, not left to TTL

  return {
    ok: true,
    session: {
      sessionId: Item.sessionId,
      role: Item.role,
      subject: Item.subject ?? null,
      actorId: actorIdOf(Item.role, Item.subject),
      expiresAt: Item.expiresAt,
    },
  };
}
