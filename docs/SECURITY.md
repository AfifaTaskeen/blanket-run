# Security

Blanket Run is a hackathon prototype with **fictional demo data and demo-only identity**. This page says what is protected,
how, and what is not. It is not a claim that the system is ready for real personal data.

## Reporting a problem

Use GitHub's private "Report a vulnerability" option on the repository. Please do not put exploit details in a public issue.

## What is in place

| Area | What it does | Where |
|---|---|---|
| Tokens | `POST /sessions` returns one secret link per role. A token is 256 random bits; only its SHA-256 hash is stored. It expires with the session after 24 hours, checked in code. | `backend/src/api/auth.js`, `sessions.js` |
| Roles and ownership | Every route checks the role from the token. Shelters can touch only their own requests; a volunteer only their own runs; "which side of a handover" comes from the token, never from the request body. | `api/routes.js`, `api/app.js` |
| Session isolation | Every item of a session shares one partition key, `SESSION#<id>`; a token resolves to exactly one session. Another session's id returns 404. The session id is never taken from the client. | `store/keys.js` |
| Count privacy | A lone handover count (and the history of corrected counts) is hidden from everyone except its author until both sides have reported. | `api/views.js`, `tests/privacy.test.js` |
| Idempotency | Every change needs an `Idempotency-Key`. Same key, same payload: the first answer is replayed. Same key, different payload: 422. Keys are scoped to the actor. | `store/execute.js` |
| Transactions | Writes use version conditions on everything read, so a stale or racing command is cancelled, not applied. Invariants are re-checked after loading and before saving; a violation throws instead of saving. | `store/`, `rules/invariants.js` |
| Input validation | Body size is capped (4 KB), shapes and numbers are validated before any rule runs, unknown fields are rejected. Shape errors, 401s and 403s are not stored. | `api/validate.js` |
| Abuse limits | API Gateway throttling (10 requests per second, burst 20; session creation 1 per second, burst 3) and a cap of 300 demo sessions per day. | `backend/template.yaml` |
| CORS | Exact origins only (localhost and the Amplify site). CORS is not an access control: it only tells browsers what a page may read. The API is public; the token is the control. | `template.yaml`, `samconfig.toml` |
| Least privilege (AWS) | The Lambda role is pre-created with permissions only for this table and its log groups. The deploy user has no AdministratorAccess, can pass only that one role to Lambda, and cannot edit the role's policies. No access keys are stored; sign-in is by browser login with MFA. | IAM (outside the repo) |
| Secrets in the repo | None. The API URL is in a git-ignored `.env.local`. The tracked history was scanned for keys, tokens, account ids and private keys. | `.gitignore` |
| Report export | The CSV is built from the same role-filtered state the screen shows, never includes tokens, and neutralises cells that start with `=`, `+`, `-`, `@`, tab or carriage return (formula injection). | `frontend/src/lib/report.js` |
| Dependencies | `npm audit` reported 0 known vulnerabilities in both packages (19 December). That only covers published advisories. | `TEST_REPORT.md` |

## Known gaps (honest list)

- **A token proves a role, not a person.** Anyone with a link has that role. A real product needs real accounts, organisation
  membership and per-user authorisation. Adding these is the first step before any real use.
- **Sessions in `sessionStorage`.** Tokens live in the tab's session storage. A script injected into the page (cross-site
  scripting) could read them. The app renders no user-supplied HTML, but there is no Content-Security-Policy header yet.
- **Throttling is global, not per user.** One abuser could use up the shared allowance; the daily cap bounds the cost.
- **Refusals are stored** (so a repeat gets the same answer), so a client with a valid token could grow its session's data until
  the throttle stops it. Items expire with the session (DynamoDB TTL), but TTL deletion was not observed in testing.
- **No audit trail beyond CloudWatch logs** (kept 7 days), and the logs contain request metadata, not tokens.
- **No automated scan** other than `npm audit` (no SAST, no secret-scanning CI step). The first-party review was manual.
- **Costs are bounded by caps, not by an AWS budget action.** A $5 budget email alert exists; it does not stop spending.
- **Fonts** load from Google Fonts, a third-party request at page load.

## Not tested

Penetration testing, load testing, token expiry at 24 hours on the real system, behaviour with several browser tabs of one
demo, and anything on real phones or other browsers.
