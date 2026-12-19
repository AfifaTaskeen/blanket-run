# Security

Blanket Run is a hackathon prototype with **fictional demo data and demo-only identity**. This page says what is protected,
how, and what is not. It is not a claim that the system is ready for real personal data.

## Reporting a problem

Use GitHub's private "Report a vulnerability" option on the repository. Please do not put exploit details in a public issue.

## What is in place

| Area | What it does | Where |
|---|---|---|
| Tokens | `POST /sessions` returns one secret link per role. A token is 256 random bits; only its SHA-256 hash is stored. It expires with the session after 24 hours, checked in code. | `backend/src/api/auth.js`, `sessions.js` |
| Roles and ownership | Every route checks the role from the token. A shelter can change only its own requests, and can report a delivery only if that delivery is addressed to it: the run's current destination, or the delivery handover already open on it, must be one of its requests, read from stored state and not from the `needId` the client sends. A volunteer can touch only their own runs. "Which side of a handover" comes from the token, never from the request body. (The delivery rule was added after finding SF-1 below.) | `api/routes.js` (`isAddressedTo`), `api/app.js` |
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
  scripting) could read them. The app renders no user-supplied HTML, but there is no Content-Security-Policy header yet (see the response-headers gap below).
- **Throttling is global, not per user.** One abuser could use up the shared allowance; the daily cap bounds the cost.
- **The daily demo cap can be used up by anyone.** `POST /sessions` is public and unauthenticated, throttled to 1 request per
  second, so a script could create all 300 sessions in about five minutes and later visitors would see "today's demo limit has
  been reached" until the date changes (UTC, 05:30 IST). Mitigations that would not need new infrastructure are limited: keep
  the cap (it bounds cost), watch the CloudWatch logs and the budget email, and ask judges to try again after the reset.
  Longer term: sign-in or an invitation code for creating sessions, a per-client limit (for example AWS WAF rate-based rules,
  which is a paid service whose price was not checked), or an alarm on the daily counter. None of these is built.
- **No way to cancel a stuck handover.** Only one handover can be open per run, and the coordinator has no override, so a
  wrong or abandoned count has to be corrected by the person who made it.
- **Security response headers: in place and verified live (19 December).** `customHttp.yml` sets HSTS (one year, no
  subdomains or preload), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and
  `Referrer-Policy: strict-origin-when-cross-origin`. After the push and the Amplify build, all four were seen in the live
  responses for the page, the script, the stylesheet and error responses. **There is still no Content-Security-Policy**: an
  untested one could break the fonts or scripts, so it is deferred (try report-only first). Without a CSP, a script injected into
  the page could still read the tab's session tokens (see the `sessionStorage` gap above).
- **Refusals are stored** (so a repeat gets the same answer), so a client with a valid token could grow its session's data until
  the throttle stops it. Items expire with the session (DynamoDB TTL), but TTL deletion was not observed in testing.
- **No audit trail beyond CloudWatch logs** (kept 7 days), and the logs contain request metadata, not tokens.
- **No automated scan** other than `npm audit` (no SAST, no secret-scanning CI step). The first-party review was manual.
- **Costs are bounded by caps, not by an AWS budget action.** A $5 budget email alert exists; it does not stop spending.
- **Fonts** load from Google Fonts, a third-party request at page load.

## Not tested

Penetration testing, load testing, token expiry at 24 hours on the real system, behaviour with several browser tabs of one
demo, Firefox, Safari, real phones and screen readers. Microsoft Edge and Google Chrome (both headless, driven by script) were
used; the Chrome pass covered every workspace screen, not every workflow.

## Security findings

### SF-1: an unrelated shelter could open a delivery handover on another shelter's run (found 19 December)

- **What was wrong.** The check on a shelter's delivery report asked only whether the `needId` in the request body belonged to
  that shelter. It never asked whether the *run* was addressed to the shelter. In a fresh fictional demo session, Shelter B
  reported a delivery count on Shelter A's run using its own request, the server accepted it (HTTP 200), and the volunteer's
  genuine report for Shelter A was then refused with `409 HANDOVER_MISMATCH`, because only one handover can be open per run.
- **How it was found.** An independent audit of the deployed application, by reading `routes.js` and then confirming against
  the live API with a fictional session. It was not found by a user.
- **Who could exploit it.** Someone holding a Shelter B link who also knew the run's id. Run ids are not shown to other
  shelters and are not guessable, so this was not reachable by accident in the demo, but the server was relying on that secrecy
  instead of checking. Impact: integrity and availability of one run's delivery. No stock was moved and no other session was
  affected.
- **The fix (in the code).** `isAddressedTo` in `backend/src/api/routes.js`. A shelter may report on a delivery only if the
  run's destination, or the delivery handover already open at that number, is one of its own requests, read from the stored
  state. A forged `needId` no longer grants anything. The refusal is HTTP 403, is not stored (so it cannot be replayed as a
  cached answer) and never reaches the database write.
- **Concurrency.** The decision is taken on the state the store just read, and the store checks the versions of the run, its
  destination request and the handover when it saves, so a redirect that lands in between cancels the write and the check runs
  again on the new destination (covered by a test).
- **Evidence.** 15 regression tests in `backend/tests/shelter-authz.test.js`. Against the unfixed code 8 of the first 14 failed, in
  exactly the places the live exploit worked; with the fix all pass; four deliberate breaks of the check each fail 1 to 10 of
  them. See `TEST_REPORT.md`.
- **Status.** **Fixed and verified on the live API (19 December, deployed 17:23 UTC).** The reviewed change set (code only) was
  executed and the stack reached `UPDATE_COMPLETE`. The original request, re-run unchanged on a fresh fictional session, now
  returns 403 (it returned 200 before), the rejected requests changed nothing, and the legitimate delivery is no longer
  blocked. Details and the other live checks are in `TEST_REPORT.md`.
