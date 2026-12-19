# Blanket Run API (demo)

Base URL: the HTTP API. Every answer is JSON. Success: `{ "ok": true, ... }`. Failure:
`{ "ok": false, "error": { "code": "...", "message": "plain English" } }` (a repeated refusal also has `"replayed": true`).

**Demo security, stated honestly.** `POST /sessions` creates an isolated demo with one secret link per role. A token proves
which role (and which shelter or volunteer) the caller holds; it does not prove who the person is. Whoever holds a link has
that role. Tokens are random 256-bit values, only their SHA-256 hashes are stored, they expire with the session after 24 hours
(checked in code), and the data is fictional. A real product needs real sign-in.

Send `Authorization: Bearer <token>` on everything except `POST /sessions`. Every change also needs `Idempotency-Key`
(8 to 100 letters, digits, `-` or `_`). Reuse the key to retry the SAME attempt (you get the first answer back, with
`"replayed": true`); use a NEW key for a new intention, including after a refusal.

| Method and path | Who | Body | Notes |
|---|---|---|---|
| `POST /sessions` | anyone | none | 201 with `sessionId`, `expiresAt` (ISO date-time) and `links: [{role, subject, label, token}]`, shown once. Limited per day. |
| `GET /state` | any role | | A view filtered by role. Poll it. |
| `POST /intake` | coordinator | `pointId, itemType, qty` | Log donated items. |
| `PATCH /needs/{id}` | the shelter that owns it | `requested, expectedVersion` | 409 `STALE_VERSION` if the request changed since you loaded it. |
| `POST /runs` | volunteer | `needId, sourcePointId, qty` | 201 with `runId`. The volunteer is the token's person. |
| `POST /runs/{id}/ack` | the run's volunteer | `instructionVersion` | "Got it". |
| `PUT /runs/{id}/handovers/{no}/report` | see below | `handoverType, qty, seenVersion, needId?, reportedAt?` | One person's count. A shelter may report a delivery only if the run is addressed to it (403 otherwise, verified on the deployed API on 19 December); see finding SF-1 in SECURITY.md. |
| `POST /runs/{id}/release` | coordinator | `qty` | Release reserved items. |
| `POST /runs/{id}/redirect` | coordinator | `destination, expectedVersion` | A request id, or `COLLECTION` to order a return. |
| `POST /runs/{id}/close` | coordinator | none | Refused until every item is accounted for. |

Who may report: PICKUP = coordinator (giver) and the run's volunteer (receiver); DELIVERY = the run's volunteer (giver) and
the shelter that owns `needId` (receiver); RETURN = the run's volunteer (giver) and the coordinator (receiver). The side is
taken from the token, never from the body. `reportedAt` (optional) is used only if it is within the last 24 hours and not
in the future; otherwise the server's time is used. The web app sends it with every count (the moment the person pressed
"Report"), so a count that waited on a phone while offline still records when it was made. It is fixed once, so every
retry carries the same bytes and the same `Idempotency-Key`.
The web app keeps unsent counts in the tab's session storage, so they survive a page reload in the same tab. They are lost
if the tab is closed, and nothing is sent while the tab is closed. The page also cannot load with no connection.

Status codes: 400 bad input, 401 missing/invalid/expired link, 403 wrong role or not yours, 404 unknown, 409 a rule refused
(`INSUFFICIENT_STOCK`, `NEED_TOO_LOW`, `STALE_VERSION`, `HANDOVER_OPEN`, `HANDOVER_CLOSED`, `NOT_ACCOUNTED`, ...), 413 body over
4 KB, 422 the same Idempotency-Key used for a different request, 429 daily demo limit (or API Gateway throttling), 500 internal,
503 the database could not be read consistently.