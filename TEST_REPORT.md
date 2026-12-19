# TEST_REPORT.md

Only real results are recorded here. Nothing is invented.

## How to read this file

Sections are in date order, because each records what was true when it was written. Later sections correct earlier ones
where they say so ("Corrections to earlier entries"). Four kinds of evidence are kept apart in every section:

| Kind | Meaning | Proves |
|---|---|---|
| **Unit / property tests** | Pure rules and the store against an in-memory fake of DynamoDB (`backend/tests`, `frontend/src/**/*.test.js`) | Logic is correct for the cases tested. Says nothing about AWS behaviour. |
| **Simulated** | Local fake, or a scripted offline/failed-connection condition | The handling code behaves as designed. |
| **Browser tests** | Headless Edge driven by script against the app (local dev server or the hosted site) | The screens work end to end. One browser only. |
| **Real AWS** | The deployed API and DynamoDB, fictional data | Real transaction, throttling and CORS behaviour. |

Guide to the sections: rules and invariants (Chunks 1C to 1E) · storage and idempotency (2A) · API and demo security (2B) ·
**real AWS concurrency proof (2C)** · frontend redesign and audits (2D onwards) · independent-count privacy fix and its live
verification · offline reporting (3B) · redistribution advice (3C) · guided demo (3D) · release-readiness audit · CI ·
release polish and final checks (the last sections).

Known caveats that apply to the whole file: the Lambda concurrency in this account is about 10, so "100 claims" means 100
requests in waves, not 100 simultaneous writers; real phones, other browsers, screen readers, sustained load, 24-hour token
expiry and DynamoDB TTL deletion were not tested; `TEST_REPORT.md` was committed late, so its Git history is short. (Edge and Chrome, both headless, were used; Firefox, Safari and real phones were not.)

## 2026-12-17: Chunk 1A setup checks

| Command (folder) | Result | Pass/fail |
|---|---|---|
| `npm test` (`backend/`) | Vitest v5.1.2: 1 test file passed, 1 test passed (0.3 s) | PASS |
| `npm run build` (`frontend/`) | Vite v8.4.4: 15 modules transformed, `dist/` built in 193 ms | PASS |
| `npm run dev` (`frontend/`), then GET `http://localhost:5173/` | HTTP 200, page title "Blanket Run", `<div id="root">` present; `src/App.jsx` served HTTP 200 | PASS |

Known gaps: the sample test (`backend/tests/sample.test.js`) only proves the test tooling works. It
tests no application behaviour. The page check was an HTTP fetch of the served HTML, not a visual
check in a browser (open http://localhost:5173 to confirm the heading; it now reads "Welcome to Blanket Run" after a manual edit to `App.jsx`, made after these checks were run). `npm install`
reported 0 vulnerabilities in both folders at the time.

## 2026-12-17: Chunk 1B local checks (no AWS resources created)

| Command (folder) | Result | Pass/fail |
|---|---|---|
| `aws --version` | aws-cli/2.44.2 | installed |
| `sam --version` | SAM CLI 1.175.0 | installed |
| `sam validate --lint` (`backend/`) | "template.yaml is a valid SAM Template" (runtime nodejs24.x accepted) | PASS |
| `sam build` (`backend/`) | Build Succeeded | PASS |
| `npm run build` (`frontend/`) | built in 185 ms | PASS |

Known gaps: nothing deployed yet, so the health endpoint, DynamoDB read, CORS and Amplify are untested.
`health.js` has not been run against a real table. The SAM build package currently also contains
`tests/` and `template.yaml` (harmless, untidy; to revisit).

## 2026-12-17: Chunk 1B deployment to AWS (ap-south-1, profile `blanket-run`)

Account ID, API ID and table suffix are omitted here on purpose (the repo will be public).

History (real): the first `sam deploy --no-execute-changeset` failed with AccessDenied for
`cloudformation:DescribeStackResource` (missing from the deploy policy). The first execution rolled
back (`ROLLBACK_COMPLETE`) because of AccessDenied for `apigateway:TagResource` on the API stage; every
resource was deleted by the rollback. After adding those actions to the policy, the empty stack was
deleted and a new change set (6 additions) was reviewed and executed.

| Check | Result | Pass/fail |
|---|---|---|
| CloudFormation stack `blanket-run` | `CREATE_COMPLETE`; 6 resources all `CREATE_COMPLETE` (Lambda function, Lambda permission, log group, HTTP API, `$default` stage, DynamoDB table); no failed events | PASS |
| `GET /health` before the record existed | HTTP 200, `{"ok":true,"database":"reachable","seeded":false,...}` (proves Lambda -> DynamoDB read works) | PASS |
| `aws dynamodb put-item` of `HEALTH/PING` (the single seed record) | exit 0; `get-item` returned the item | PASS |
| `GET /health` after seeding | HTTP 200, `{"ok":true,"database":"reachable","seeded":true,"message":"Hello from DynamoDB: Blanket Run is connected."}` | PASS |
| CORS preflight, `Origin: http://localhost:5173` | HTTP 204 with `access-control-allow-origin: http://localhost:5173` | PASS |
| CORS preflight, `Origin: https://evil.example` | HTTP 204 with NO `access-control-allow-origin` header (a browser would block it) | PASS |
| `GET /nope` | HTTP 404 | PASS |
| Local React app (`npm run dev`, `frontend/.env.local` pointing at the API) rendered in headless Edge | DOM contained `<h1>Welcome to Blanket Run</h1><p>Backend OK: Hello from DynamoDB: Blanket Run is connected.</p>` | PASS |

Known gaps: the Amplify-hosted site is not set up yet, so the Amplify domain is not in the CORS list.
Throttling (10 req/s, burst 20) is configured but not load-tested. Write permissions of the Lambda role
are untested (the health endpoint only reads). CloudWatch log contents were not inspected. The
headless-browser check is a DOM dump, not a screenshot.

## 2026-12-17: Chunk 1B CORS for the Amplify origin (attempt 1: FAILED, honest record)

Baseline before any change: `/health` 200 with the real record; hosted page (Amplify) HTTP 200 but its
text was "Backend not reachable: Failed to fetch"; preflight from the Amplify origin had no
`access-control-allow-origin`.

Attempt 1: changed only the template `Default` of `AllowedOrigins`, ran the change set (`HealthFunction`
Code + `HttpApi` Body modify), stack reached `UPDATE_COMPLETE`. Result: CORS NOT changed. Cause: the
stack kept its stored parameter value (`http://localhost:5173`); a template Default does not override a
stored value. Deployed API `AllowOrigins` was still only localhost. Hosted page still "Failed to fetch".
Health endpoint and the DynamoDB record were unaffected (re-checked: 200, record unchanged).
Fix: explicit `parameter_overrides` in `backend/samconfig.toml` (attempt 2 below).

### Attempt 2: PASSED (change set: HealthFunction Code + HttpApi Body modify, no replacement)

| Check | Result | Pass/fail |
|---|---|---|
| Stack status | `UPDATE_COMPLETE`, no failed events | PASS |
| Stack parameter `AllowedOrigins` | `http://localhost:5173,https://main.d3ig1lnzdszht3.amplifyapp.com` | PASS |
| Live API Gateway CORS `AllowOrigins` | exactly those two origins, no wildcard | PASS |
| GET /health, Origin localhost | 200, `access-control-allow-origin: http://localhost:5173`, real record | PASS |
| GET /health, Origin Amplify | 200, `access-control-allow-origin: https://main.d3ig1lnzdszht3.amplifyapp.com`, real record | PASS |
| Preflight (OPTIONS), localhost and Amplify | 204 with the matching allow-origin header and methods | PASS |
| GET and preflight, `https://evil.example` | no `access-control-allow-origin` header | PASS |
| Preflight, `http://` lookalike and another amplifyapp.com subdomain | no allow-origin header (exact match only) | PASS |
| GET /health, no Origin | 200, real record | PASS |
| GET /nope | 404 | PASS |
| Hosted page (Amplify) HTTP status | 200 | PASS |
| Hosted page rendered in headless Edge | `<h1>Welcome to Blanket Run</h1><p>Backend OK: Hello from DynamoDB: Blanket Run is connected.</p>` | PASS |
| DynamoDB `HEALTH/PING` record | unchanged | PASS |

Notes: a GET from a disallowed origin still returns 200 and data; CORS only controls whether a browser
lets that page read it. The API is public (protected by throttling now, tokens in later chunks).
Not tested: throttling under load; Lambda write permissions; CloudWatch log contents. The Amplify
check is a DOM dump from headless Edge, not a screenshot.

## 2026-12-17: Chunk 1C stock and claim rules (pure rules, no AWS)

| Command (folder) | Result | Pass/fail |
|---|---|---|
| `npm test` (`backend/`) | Vitest 5.1.2: 3 test files, 44 tests passed (about 1 s). Files: `sample.test.js`, `claim.test.js`, `invariants.test.js` | PASS |

What the tests cover: intake (both items, both points, bad quantities, unknown point/item); claims (full,
partial, over-claim refused with exact message, need too low, jacket request cannot use blanket stock,
missing stock line, unknown ids, reused run id, input state never modified); two volunteers for the last
20 items (second refused after re-reading; two claims from the same snapshot both touch the same stock and
need versions, which is what the Chunk 2A database condition will use to let only one save); release
(partial, full -> CANCELLED, too many, cancelled run, open handover, unknown run); invariants after every
step of a mixed scenario; the invariant checker catching 9 kinds of deliberately corrupted state; and a
small seeded random test (300 sequences x 40 commands of intake/claim/release, invariants checked each step).

Mutation check (deliberately broken `claim.js`, then restored; final run 44/44 pass): removing the
need check, the stock check, `need.incoming += qty`, the openNeed restore in release, and the
open-handover check each made tests fail (failure counts 1, 5, 26, 6, 1; read from the Vitest summary).

Known gaps / honesty notes:
- These tests run on pure in-memory rules. They do NOT prove DynamoDB transactions, version conditions or
  idempotency; those arrive in Chunks 2A and 2C and are tested against AWS then.
- The random test is a small hand-written seeded generator, not fast-check; it only covers intake, claim and
  release. Chunk 1E adds fast-check and all actions (acceptance test 7).
- Handovers, need changes, redirect, return, close are not implemented yet (1D/1E). The open-handover case
  in release is tested with a hand-edited state.
- An earlier run showed 4 files / 45 tests because Vitest also ran a built copy under `.aws-sam/`;
  fixed by `backend/vitest.config.js` (excludes `.aws-sam/**`). The real numbers are 3 files / 44 tests.
- No AWS resources were changed in this chunk.

## 2026-12-17: Chunk 1D handovers (pure rules, no AWS)

| Command (folder) | Result | Pass/fail |
|---|---|---|
| `npm test` (`backend/`), before writing any 1D code | 3 files, 44 tests passed (baseline) | PASS |
| `npm test` (`backend/`), after 1D | Vitest 5.1.2: 5 test files, 95 tests passed (about 11-14 s). The original 44 are unchanged and still pass; 51 are new | PASS |

New files: `tests/handover.test.js`, `tests/handover-random.test.js`; extra cases added to
`tests/invariants.test.js` and helpers to `tests/fixtures.js`.

What is covered: pickup/delivery/return; one report = WAITING and nothing moves; equal reports confirm in
either order; 10 vs 8 = DISPUTED with nothing moving and carried staying 20; equal counts above the ledger =
DISPUTED; recount ends a dispute and keeps the superseded report in history; several recounts; partial
pickup/delivery (deliver 8 of 20 leaves 12 carried); delivery to a different request than the run's
destination (both requests adjusted); item-type mismatch refused; needId rules; return puts items back
available and frees the request; withdraw to 0; both 0 = confirmed with zero movement; double tap is a no-op;
handover numbering (HANDOVER_CLOSED, HANDOVER_OPEN, skipping ahead, mismatched type/request); stale
instruction recorded and marked (response shape matches the API example); report on a cancelled run flagged
and ignored; bad input; unknown run; same-snapshot collisions (both want the same new item versions, which
the 2A store will resolve); jackets and the second collection point; input state never modified; invariants
after every step of the failed-delivery recovery up to "12 remain carried"; 9 new invariant-checker
corruption cases (including the new handover ledger check).

Random test (`handover-random.test.js`): 300 seeded sequences x 80 commands of intake, claim, release and
all kinds of reports (wrong counts, recounts, wrong numbers). Invariants checked after every command and
stock conservation (sum of all buckets = total received) at the end of every sequence. Measured coverage
of one real run: 17,625 accepted and 6,375 refused commands; confirmed non-zero handovers: 823 pickups,
216 deliveries (57 partial), 119 returns; 1,808 zero-count confirmations; 1,937 disputes; 263 confirmed
handovers that involved a recount; 106 reports on finished runs flagged. The test asserts minimum floors for
these so it cannot silently degrade.

A weakness found and fixed while testing the tests: my FIRST random generator produced mostly refusals
(14,728 of 18,000 commands refused, only 9 confirmed handovers, no deliveries) because it referred to runs
that did not exist. It was rewritten to target real runs and plausible counts (coverage above).

Mutation check (deliberately broken `handover.js`, restored afterwards; final run 95/95): each of these made
tests fail (number of failing tests in brackets): confirming when counts differ (7); ignoring the ledger
bound (3); pickup forgetting `stock.carried` (30); delivery forgetting the destination's `incoming` (10);
allowing a waiting report to change to any number (1); never marking reports stale (1); leaving the handover
open after confirming (31); forgetting superseded reports (4); allowing a confirmed handover number to be
reused (2); return forgetting `stock.available` (4). All 10 were caught.

Known gaps / honesty notes:
- Pure in-memory rules only. Nothing here proves DynamoDB transactions, conditional writes or idempotency
  (Chunks 2A and 2C test those against AWS). No AWS resources were changed in this chunk.
- Who is allowed to report which side (coordinator/volunteer/shelter, and "the assigned volunteer", "the
  owning shelter") is NOT checked in the rules; the API layer (2B) will derive `side` from the token and
  enforce ownership. Acceptance test 8 (wrong role) is therefore not covered yet.
- Need changes, redirect, return orders, "Got it" and close are not implemented (Chunk 1E). Tests set
  `instructionVersion` by hand to simulate an old instruction. Close-rule acceptance tests (4 partly, 5 partly,
  6, 9) are only partly possible until 1E: "Deliver 8 of 20 leaves 12 carried" and "10 vs 8 moves nothing"
  are verified here; "close refused" is not.
- The random test is a hand-written seeded generator, not fast-check (Chunk 1E). Half of its confirmations
  are 0/0 handovers, so its confirmed non-zero counts are lower than the totals suggest.

## 2026-12-17: Chunk 1D follow-up: correcting a WAITING report (pure rules, no AWS)

Change: a reporter may now change their count to any number while the handover is WAITING or DISPUTED
(previously only to 0). Replaced report goes to history; handover version rises; confirmed handovers stay
immutable (`HANDOVER_CLOSED`). The `ALREADY_REPORTED` refusal and its test were removed.

| Command (folder) | Result | Pass/fail |
|---|---|---|
| `npm test` (`backend/`) | Vitest 5.1.2: 6 test files, 117 tests passed (about 4-5 s). Previously 95; minus 1 replaced test, plus 23 new in `tests/handover-corrections.test.js` | PASS |

New tests: correction to a different number keeps the old report in history and moves nothing; version rises
once per correction and only the handover is touched; several corrections keep every earlier report in order;
a corrected count can confirm or lead to DISPUTED; receiver corrections; stale flag per report; corrections
for pickups and returns; duplicates (same count = no-op, no version bump, no history; double tap does not
start a second handover; repeating an earlier number is a normal correction); immutability (same count,
different count, withdrawal, receiver correction all refused with HANDOVER_CLOSED after confirmation, state
and history unchanged, next report needs the next number); competing reports from the same snapshot
(confirmation vs correction: both want the same handover version; if the confirmation saves first the
correction is refused and 10 are delivered; if the correction saves first the other report becomes a
DISPUTE and nothing moves; invariants and item conservation hold in both orders; two racing corrections).

Mutation check (deliberately broken `handover.js`, restored; final run 117/117): not keeping the old report
(11 failing tests), not raising the handover version on correction (4), not treating the same count as a
no-op (3), allowing reports on confirmed numbers (10), a correction wiping the other side's report (53).
All 5 were caught.

Known gaps: the "competing" tests simulate two callers from one snapshot using the pure rules; they show
which items collide, but only Chunk 2A/2C tests against real DynamoDB conditional writes can prove that one
save wins. No AWS resources were changed.

## 2026-12-17: Chunk 1E changes, redirect/return, close, property-based tests (pure rules, no AWS)

| Command (folder) | Result | Pass/fail |
|---|---|---|
| `npm test` (`backend/`), baseline before 1E code | 6 files, 117 tests passed | PASS |
| `npm install --save-dev fast-check` | fast-check 5.0.1 installed, 0 vulnerabilities | OK |
| `npm test` (`backend/`), after 1E | Vitest 5.1.2: 8 test files, 161 tests passed (about 30 s). The original 117 are unchanged and pass | PASS |
| Property tests with five other seeds (1, 424242, 987654321, 31337, 2026), 1,500 sequences x 100 commands each (`FC_SEED`, `FC_RUNS`) | 3/3 property tests passed for every seed (before the redirect property was added) | PASS |
| Same, after the redirect property and generator change: seeds 7, 555555, 20270101, 800 sequences each | 3/3 passed for every seed | PASS |

New files: `src/rules/need.js` (change a request, "Got it"), `redirect.js` (redirect and ordering a return),
`close.js` (the closing rule and `runBalance`), `tests/changes.test.js` (41 examples), `tests/properties.test.js`
(3 fast-check properties). Also changed: `model.js` (`raiseInstruction`, `isActiveRun`), `apply.js` (4 commands),
`invariants.js` (instruction/ack/destination checks), `tests/fixtures.js`.

Example tests cover: need lowered (openNeed -12 surplus, run instruction raised, "volunteer hasn't seen this"),
raised, only affected runs notified, fully delivered/cancelled runs not notified, stale shelter view refused,
no-ops, bad input, claims blocked in surplus; "Got it" (current, stale, repeated, future, finished run);
redirect (moves no stock, adjusts both requests, raises instruction, does not complete a delivery),
ordering a return, return confirmed then close, refusals (reserved items including a partial pickup, nothing
carried, open handover, stale run version, request too small, wrong item type, same destination, finished run);
the closing rule (exact plain-English messages such as "Cannot close: 12 blankets still with Asha.", reserved,
open handover, disputed handover, closes after delivery or a delivery/return/release mix, cannot close twice,
no write-off possible); the NORMAL journey and the FAILED-DELIVERY journey, each step of the ten in the spec
(delivered 8, carried 12, close refused, redirect to shelter B, both report 12, close succeeds, B still needs 3,
totals balance, superseded 10 kept in history); same-snapshot collisions for need change vs claim and two redirects.

Property tests (fast-check, fixed seed 20261217, 400 sequences x 100 commands = 40,000 commands per run; override
with `FC_SEED`, `FC_RUNS`): after EVERY command: invariants hold; inputs are deep-frozen so no mutation is possible;
refusals have no state and a 4xx status; every item a command reports as `touched` has version+1 and every other item
is unchanged; stock changes only by intake, claim, release or a confirmed non-zero handover, and never by
change-need, "Got it", redirect or close; `claimed` and `requested` change only where they should; versions never go
down; CLOSED/CANCELLED runs never change; CONFIRMED handovers never change; for every run `CLOSE` is accepted exactly
when it is active with nothing reserved, nothing carried and no open handover (the signature rule); for every run and
destination `REDIRECT` is accepted exactly when its conditions hold; at the end of each sequence total stock equals
total received and every closed run balances. Two more properties: claim accepted exactly when `qty <= stock` and
`qty <= request` (500 cases); for any split of claimed items into deliveries/returns close is refused until the last
item is settled, with the exact message (300 cases). Coverage of the default run (measured, not assumed):
40,000 commands, 28,929 accepted / 11,071 refused; 2,239 claims, 2,147 need changes (362 created surplus),
419 acknowledgements, 127 redirects, 79 return orders, 955 confirmed pickups, 268 deliveries, 160 returns,
3,987 disputes, 913 stale reports, 60 closes accepted and 1,829 refused for unaccounted items. The test asserts
minimum floors for these.

Problems found while testing the tests (all fixed, all were in tests or generators, not in the rules):
1. fast-check shrank a failure to `[1, [["DELIVERY", 1]]]`: my test turned a fraction of exactly 1 into
   `remaining + 1` items. Fixed with a clamp.
2. The first generator rarely produced a redirectable run (4 redirects per 12,000 commands); it now aims at
   runs and requests that can really take part (127 per 40,000).
3. Mutation check found a hole: "redirect allowed while items are still reserved" was NOT caught, because my
   example used a run with nothing carried (another check refused it) and the random runs never made a partial
   pickup that was then redirected. Fixed with an explicit partial-pickup example and the redirect-rule property;
   the same mutation is now caught by the example (1 failing test) and by the property alone (1 failing test).

Mutation check (deliberately broken rule files, restored after each; final run 161/161): CLOSE RULE REMOVED
(ignoring carried items) 6 failing tests (this is acceptance test 9); close ignoring reserved items 2; ignoring an
open handover 3; closing a finished run again 1; redirect forgetting to free the old request 10; ignoring the new
request's remaining need 1; allowing redirect while items are reserved 2 (after the fix); not raising the
instruction on redirect 4; ignoring a stale run version 2; need change not notifying the volunteer 10; forgetting
openNeed 19; ignoring a stale request version 3; accepting an old acknowledgement 2. All 13 are caught.

Acceptance tests (Section 13 of the plan), status on the PURE RULES only (none is yet proven on AWS):
| # | Test | Status |
|---|---|---|
| 1 | 100 concurrent claims for the last 20 items | Not run: needs AWS (Chunk 2C). Rules-level two-claim and same-snapshot collision tests pass |
| 2 | Same request twice, and after 11 minutes | Not run: idempotency is Chunk 2A/2C |
| 3 | Report from an old instruction is recorded, marked stale, new instruction returned | PASS on rules (journey 2 step 5; `handover.test.js`) |
| 4 | Deliver 8 of 20: 12 carried, close refused | PASS on rules (journey 2 steps 6-7) |
| 5 | Reports 10 and 8: both kept, nothing moves, close refused | PASS on rules (`handover.test.js`, `changes.test.js`) |
| 6 | Redirect without confirmation: close refused | PASS on rules |
| 7 | 1,000 random action sequences keep all invariants | PASS on rules: 40,000 commands in 400 sequences per run (fast-check), more with other seeds; does NOT prove AWS behaviour |
| 8 | Wrong role or another session refused | Not run: needs the API (Chunk 2B) |
| 9 | Close rule removed on purpose, then restored: a test fails | PASS: 6 tests fail when the rule is removed; restored, 161/161 pass |
| 10 | Both journeys on the deployed site | Not run: needs the UI (Chunks 2D-3E). Both journeys pass on the rules |

Known gaps / honesty notes:
- All of this is on pure in-memory rules. DynamoDB transactions, version conditions, idempotency, throttling
  and role checks are NOT tested here. No AWS resources were changed in this chunk.
- Who is allowed to do what (coordinator vs shelter vs the assigned volunteer, shelter owns the request) is not
  in the rules; the API (2B) must enforce it. `expectedVersion` for redirect is the RUN's version (my reading of
  the spec); for a need change it is the REQUEST's version.
- Redirect moves everything a run carries (as in the spec's journey); a partial redirect of the surplus while the
  rest is still to be delivered to the same shelter is not possible: deliver the wanted part first, then redirect.
- Lost items are never written off, as specified: if items never come back the run stays open forever.
- The property tests take about 20-25 s of the 30 s total because they re-check the closing and redirect rules
  against every run after every command.

## Acceptance tests (from the plan)
See the table in the Chunk 1E section above.

## 2026-12-18: Chunk 2A storage layer (LOCAL SIMULATION ONLY; no AWS resources touched)

Everything below ran against an in-memory FAKE of DynamoDB (`backend/tests/fakeDynamo.js`), not against AWS.
It proves the store's logic; it does NOT prove how real DynamoDB behaves. That is Chunk 2C.

| Command (folder) | Result | Pass/fail |
|---|---|---|
| `npm test` (`backend/`) | 10 files, 189 tests passed (the original 161 unchanged + 28 new: 26 store, 2 dependency) | PASS |
| `sam validate --lint` | valid | PASS |
| `sam build`, then measured the built function folder | 3,345 files, 7.6 MB unzipped, about 2.8 MB zipped (was about 11 KB before the SDK was added). Limits: 50 MB zipped, 250 MB unzipped. Nothing deployed. | measured |

What the new tests cover: successful transactional writes with raised versions; (refusals and no-ops: see the review round below,
which replaced the first version of this behaviour); paging and consistent reads; unknown session; repeated request id replays the saved answer; same id with
a different payload gives 422; ids scoped to actor and session; deterministic run ids; a lost response (write
committed, caller saw an error) is replayed once; transient errors retried, genuine errors surfaced; two claims
on the same stock (one saved, one refused after re-reading); a conflict that retries and succeeds; a duplicate
request racing itself applied once; bounded retries (exactly 3 attempts, then `CONFLICT_RETRY`); 20 simultaneous
claims on a need of 20 (exactly 4 of 5 each win, no oversell, invariants hold); a correction that changes only the
handover is re-decided when the run changed meanwhile (the report is marked stale).
The dependency-list test runs every rule on the whole state and on ONLY its listed items over 300 random
sequences (about 18,800 commands, 13,000 accepted, every command type accepted at least 10 times) and requires
identical answers.

Deliberate-break checks on the store (each restored afterwards; all caught): no read-dependency checks; a weak
write condition; no payload-mismatch check; request id not scoped to the actor; eventually consistent reads;
CHANGE_NEED forgetting its need; REPORT forgetting its handover; run dependencies forgetting the stock; the
request record not saved. A change to the retry loop cap alone was not caught because two independent guards
enforce the bound; removing both would hang a test.

Not verified: real DynamoDB behaviour (transaction cancellation reason format, `TransactionConflict` under real
contention, throttling, consistent-read semantics across a transaction), refusal decisions made from a read that
may overlap a concurrent transaction (a refusal never writes, so it cannot corrupt data, but it can be based on a
momentarily mixed view), the 100-item transaction limit, the deployed Lambda with the SDK, and cold-start cost
of the larger package.

Tooling note: from Git Bash with `/c/...` paths Vitest intermittently failed with "Cannot read properties of
undefined (reading 'config')" on every file, including the old sample test. The same command from PowerShell with
the Windows path passes consistently. The cause is a path-form mismatch, not the code. Run tests from PowerShell.

## 2026-12-18: Chunk 2A review round (pagination, remembered refusals, absent records). LOCAL FAKE ONLY.

| Command (folder) | Result | Pass/fail |
|---|---|---|
| `npm test` (`backend/`) | 11 files, 204 tests passed: the 161 rule tests and 28 earlier store tests, plus 15 new tests in `store-hardening.test.js`. Two of the earlier store tests (about refusals and no-ops writing nothing) were rewritten on purpose because the behaviour was corrected (below). | PASS |

Findings and corrections:
1. Pagination. A query reads a session in several pages and is not one snapshot, so a write landing between
   pages can give a MIXED view (new stock, old request). Correction: after every load the store runs the rules'
   invariant check and re-reads if it fails; after the retry limit it answers 503 `STATE_INCONSISTENT` and writes
   nothing. Also added: a page cap (a broken pager throws instead of looping), and a session whose
   `expiresAt` has passed is treated as gone (TTL deletes lazily).
2. Idempotency of refusals and no-ops. The first version stored nothing for them, which was a real bug: a
   delayed duplicate of an earlier no-op (or refusal) would run for real after the state changed (a late
   duplicate "same count again" could undo a later correction). Correction: every decided outcome, including
   refusals and no-ops, is saved under its request id, so a repeat always replays the first outcome. Transient
   results (`CONFLICT_RETRY`, `STORE_UNAVAILABLE`, `STATE_INCONSISTENT`, `IDEMPOTENCY_MISMATCH`, unknown session)
   are not saved. Consequence for clients: a NEW intention needs a NEW request id; a retry of the same attempt
   reuses it.
3. Records that appear between read and write. The read-dependency list now includes items the decision found
   MISSING; the save checks they are still missing. Refusals are now saved only with the same dependency checks as
   changes, so a refusal is only stored if it is still true at that moment.

Deliberate-break checks for these (each restored afterwards; all caught): no invariant check on load; not
saving refusals/no-ops; not checking absent items; saving refusals without dependency checks; no expiry check.
The page-cap test confirmed the failure mode first: without a cap, the stuck pager exhausted memory.

Honest limitations (not fixed, by design or by DynamoDB):
- Single partition: a whole session is read on every command (one Query, up to 1 MB per page). Fine for demo
  sessions of tens of items; it does not scale to large sessions, and DynamoDB limits one partition's throughput
  (about 1,000 writes per second). Pruning old runs or splitting data would be needed for real use.
- A transaction holds at most 100 items. Typical commands use 3 to 8. A command that read very many runs
  (CHANGE_NEED on a request with many active runs) could exceed it; the store throws rather than saving partially.
- The Query is consistent per item but not one snapshot; the invariant check catches mixed views that break an
  invariant. A mixed view that happens to satisfy all invariants is possible; it can only lead to a retry or a
  decision on slightly old data, and every saved change is still version-checked.
- Correctness of saves relies on the rules' `touch` discipline plus the per-command dependency lists
  (`deps.js`). The differential test checks the lists; it cannot prove them for commands that do not exist yet.
  Example: "a new run heading to a request" is caught because every claim or redirect also changes that
  request's item. This is tested, but it is a rule-level assumption.
- Saving refusals adds ConditionChecks on hot items, so heavy contention may produce more transaction conflicts
  than before. The bounded retry (5 attempts) may then answer `CONFLICT_RETRY` more often. Real behaviour is
  measured in Chunk 2C; the retry count may need tuning.
- Each refusal or no-op writes one small request item. Items expire with the 24 hour session TTL, but a client
  that spams requests grows its session's partition; the API layer (2B) must validate request shape before the
  store and throttle.
- Everything here is a local simulation. Real DynamoDB behaviour is not yet verified.

## 2026-12-18: Chunk 2B API and demo security (LOCAL FAKE ONLY; nothing deployed)

| Command (folder) | Result | Pass/fail |
|---|---|---|
| `npm test` (`backend/`) | 12 files, 240 tests passed: the 204 earlier tests unchanged plus 36 new API tests | PASS |
| `sam validate --lint` (`backend/`) | valid (new function, 9 routes and a route throttle added to the template, NOT deployed) | PASS |

The API tests drive the HTTP layer with API Gateway v2 shaped events against the in-memory fake database. They cover:
session creation (5 role links, 24 hour expiry, only hashes stored, `no-store`), isolation between two demos, a
daily cap of demos (3rd refused with 429, next day allowed); the same 401 body for a missing, malformed,
wrong-scheme, unknown or altered token; expiry exactly at 24 hours (last second valid, next invalid) on reads and
writes; a token from one session unable to act on another session's run; role checks for every write route;
ownership (a shelter can change and receive only for its own requests, a volunteer can ack and report only its own
runs); the reporting side derived from the token (a `side` field in the body is rejected); an Idempotency-Key
required on every change; 15 kinds of malformed body refused with nothing saved; body over 4 KB (413); bad ids,
handover numbers and times; unknown routes; rule refusals in the same error shape; an unexpected failure becoming a
generic 500 that leaks neither data nor the token; replay of a repeated claim, 422 for the same key with a different
body, independence of two actors using the same key text, a replayed refusal that cannot suddenly succeed, a lost
response; a stale (offline) report that is accepted and flagged; an implausible client time replaced by server time;
role-filtered `GET /state`; and the normal journey end to end through HTTP (claim, pickup, delivery, close) plus the
refused close.

Deliberate-break checks (each restored; all caught): no role check; no ownership check; no token expiry check; a
shelter allowed to report a pickup; no shape validation; Idempotency-Key optional; a shelter seeing all requests;
a daily cap that never triggers; tokens stored in plain text; the store ignoring the ownership check. Two guards are
redundant on purpose and were not caught when one alone was removed: the early body-size check (the parser also
checks size), and "identity from the body" (the shape check also rejects unknown fields).

Not verified (needs a deployment, Chunk 2C): API Gateway throttling and CORS for the new routes, the 429 response
shape from API Gateway (it is not ours to format), the deploy policy covering the new function and routes, real
DynamoDB for the session counter (`SET ... ADD ...` with a condition) and token reads, cold start of the larger package,
and the Lambda log content. The fake supports only the exact expressions the code uses.

Limitations (honest):
- A token proves a role, not a person; links can be shared or leaked. Demo data only.
- Throttling is for the whole API, not per user, so one abuser could use up the shared allowance and slow the demo for
  others. A per-day cap (300 demos) bounds storage and write cost; a flood of requests inside an existing demo is bounded
  only by the API-wide throttle and the 24 hour expiry.
- Every refusal is stored (as a small request record) so that repeats replay. Shape errors, 401s and 403s are not
  stored. A client with a valid token can still grow its session's partition with refused requests until the throttle.
- The day counter is one hot item; it is written only when a demo starts (at most about 1 per second).
- `GET /state` loads the whole session on every poll (see the 2A limitations).
- No CSRF concern (tokens are in a header, not a cookie); CORS lists exact origins only.

## 2026-12-18: Chunk 2C deployment and REAL AWS checks (ap-south-1, profile `blanket-run`, fictional data)

Account ID, API ID and tokens are omitted on purpose. Script: `backend/scripts/aws-proof.mjs`, run by hand; it prints only counts and codes.

Deployment: the reviewed change set (12 additions: the `blanket-run-api` Lambda, its log group, 10 invoke permissions; 3
modifications: API body, stage route settings, health function code; 0 replacements) executed to `UPDATE_COMPLETE` with
no failed events and no permission errors. `GET /health` still returned the seeded DynamoDB record afterwards; `GET /state`
without a token returned 401.

Outcome categories are kept apart: saved; refused by a business rule (409 with a rule code); database conflict the store
gave up on (409 `CONFLICT_RETRY`); API Gateway throttle (429 with body `{"message":"Too Many Requests"}`); Lambda
concurrency throttle (a direct invoke refused with `TooManyRequestsException`, or, behind API Gateway, a 503
`{"message":"Service Unavailable"}`; the 503 cause is inferred, not read from a metric).

### Results of the second (clean) run

| Check | Real result |
|---|---|
| Normal journey (claim 20, pickup 20/20, delivery 20/20, close) via the public API | PASS: both handovers CONFIRMED, close 200, no inventory problems |
| Recovery journey (claim 15, shelter lowers its request, stale report flagged, close refused `NOT_ACCOUNTED`, redirect accepted, 10 still carried) | PASS; inventory re-checked independently from the API response: 0 problems |
| Auth and isolation | No token 401, garbage token 401, other session's run 404, shelter intake 403, volunteer close 403, other shelter's request 403, other volunteer's run 403, qty 0 400; session B untouched |
| CORS | Preflight for PATCH, PUT and POST: localhost and the Amplify site get 204 with their exact origin and the allowed headers (including `idempotency-key`); an unlisted origin gets 204 with NO allow-origin header; real GETs likewise |
| 100 claims of 1 straight at the Lambda, one hot item (need wants 20, stock 40) | First pass: 20 saved, 9 refused `NEED_TOO_LOW`, 71 refused by Lambda concurrency. Re-sending the throttled ones with the same keys until answered (7 rounds, 244 more throttled responses): final 20 saved, 80 refused `NEED_TOO_LOW`; 0 database give-ups; runs created 20; stock P1 blankets available 20 / reserved 20; the need shows open 0, incoming 20; 0 conservation problems |
| 100 claims, two hot pairs (35 can win) | Final: 35 saved, 65 refused `NEED_TOO_LOW`; 0 give-ups; 0 conservation problems |
| The same 100 through API Gateway | 20 saved, 3 refused, 77 answered 503 (Lambda concurrency behind the gateway; the harness did not resend 503s) and 81 API Gateway 429s seen along the way. Exactly 20 runs were created and inventory was conserved: the safety property held; most requests simply never got an answer |
| 20 identical requests (same key) in parallel | 10 reached the function, 10 were refused by Lambda concurrency; of the 10, 1 saved and 9 replayed; exactly 1 run created |
| Lost response (send, ignore the answer, send again) | Second answer `replayed: true`, status 201, no second run; same key with a different body: 422 |
| Same request 11 minutes later | `replayed: true`, status 201, still one run (DynamoDB's own transaction token would have expired after 10 minutes; ours is a stored record) |
| 100-request burst at `GET /state` through API Gateway | 33 answered 200, 11 API Gateway 429s, 56 answered 503 (Lambda concurrency) |

CloudWatch (log lines from the function, 321 invocations in the clean run): duration p50 65 ms, p95 315 ms, max 696 ms;
1 cold start (init about 212 ms; the first run had 9); max memory used 113 MB of 256; 0 timeouts; 0 unhandled errors.
Database contention (from our own per-request log line): 255 change requests; 117 saved on the first attempt, 83 needed 2
attempts, 32 needed 3, 18 needed 4 and 5 needed all 5; 138 requests met at least one real transaction conflict (219
conflict retries in total); the store gave up (`CONFLICT_RETRY`) 0 times; 0 transient (network or throttling) retries.

### The first run, kept for honesty
It had 3 harness failures: my script drained API Gateway's throttle bucket and then its own state reads got 429 (three
phases errored), and in that run 85 of 100 direct invokes were refused by Lambda concurrency. The numbers above are from
the rerun with pauses and same-key resends. The first run's database result was the same: 20 runs, no conservation problem.

### What this does and does not show
- Real DynamoDB held the inventory invariants under concurrent claims: never more than the 20 (or 35) allowed, no
  negative or leaked items, request records applied exactly once, and a duplicate or late retry never created a second run.
- It is NOT "100 truly simultaneous database clients". The account's Lambda concurrency allows only about 10 at once
  (inferred: 9 cold starts in the first run and most invokes refused; I could not read the quota with this user's
  permissions). The contention that was tested is therefore up to roughly 10 simultaneous writers, repeated until all
  100 requests were answered. The store's 5 attempts were nearly exhausted by 5 requests, so with more simultaneous
  writers `CONFLICT_RETRY` would appear; with this limit it did not.
- Product finding: because of that limit the public API answers 503 (and API Gateway 429 over about 10 requests per
  second) to small bursts. Clients (the offline queue and the polling screens) must retry with backoff and the same
  Idempotency-Key. Raising the Lambda concurrency quota (Service Quotas, console) would help; not done here.
- Not tested: API Gateway throttling per route for `POST /sessions` in isolation (it ran at the allowed pace), 24 hour
  token expiry on the real system (covered by unit tests only), DynamoDB TTL deletion, CloudWatch metrics (this user has
  no metrics permission; logs were used), cost actually incurred (check Billing), and sustained load.

## 2026-12-18: Chunk 2D frontend foundation (local build, real API)

Run against the deployed API from the local dev server. The hosted Amplify site was NOT redeployed or re-tested for 2D.

| Check | Result |
|---|---|
| `npm test` in `frontend/` (Node's built-in runner, pure logic only) | 26 of 26 pass: retry/backoff/jitter, API client, session storage |
| `npm run build` | Succeeds (about 243 kB JS, 76 kB gzipped; 12 kB CSS) |
| Backend suite re-run | 240 of 240 pass (unchanged) |
| Real demo session created from the landing page | Passed; the address bar never contained a token |
| All five workspaces (coordinator, 2 shelters, 2 volunteers) loaded live from `GET /state` | Passed; each shows only its role's tables (shelters see 2 requests, others 4) |
| Role navigation marks the current workspace | Passed |
| Corrupted token | 401, session cleared, redirected to the "session ended" page |
| Offline launch | Error shown after bounded retries (wording was corrected afterwards from "server is busy" to "you appear to be offline"; that one-line fix is covered by reading the code, not re-run) |
| Horizontal page scroll at 390 px (landing, volunteer, design page) | None |
| Fonts | DM Sans and Source Serif 4 loaded from Google Fonts; system fallbacks are defined |
| Browser console | No errors or warnings |

Found by the browser, not the unit tests: the API returns `expiresAt` as an ISO date-time string and the first version of the session code assumed epoch seconds, which crashed the workspace. Fixed, with a test that rejects non-date values, and the API doc now states the format.

Method and limits: headless Edge driven over the DevTools protocol, screenshots reviewed by eye. Not tested: other browsers, real phones, screen readers, keyboard-only use end to end, a 429/503 storm from the real API in the UI (covered by unit tests with a fake `fetch`), hidden-tab polling pause (code written, not exercised), and contrast of every text/background pair (the palette pairs were measured).
## 2026-12-18: Chunk 2D redesign ("Hi-Vis Frost"), real API

This replaces the first 2D look. Run from the local dev server against the deployed API. The hosted Amplify site was NOT redeployed or re-tested.

| Check | Result |
|---|---|
| `npm test` in `frontend/` | 43 of 43 pass (retry, API client, session, delivery-stage logic, request builders, idempotency-key keeping) |
| `npm run build` | Succeeds (275 kB JS, 85 kB gzipped; 20 kB CSS) |
| Backend suite | 240 of 240 pass (unchanged) |
| Real demo set up through the API (claim, two pickup counts, request lowered, second claim) | All steps accepted (201/200) |
| Screens walked in headless Edge at 1280 px and 390 px | Home, demo entry, role picker, coordinator (overview, deliveries, delivery, stock), shelter (requests, incoming), volunteer (find, runs, delivery) all render real data |
| Close attempted by the coordinator on a delivery with 20 carried | The server's refusal is shown: "Cannot close: 20 blankets still with Asha." |
| Shelter lowers a request through the UI | Saved; the request shows the new number |
| Volunteer taps "Got it" on a changed plan | Confirmation clears; next step becomes "Deliver 20 blankets to Shelter A" |
| Volunteer claims through the UI, then reports a pickup count | Claim opens the new delivery; the count moves it to "waiting for the coordinator" |
| Offline write, then reconnect and press again | Message "Not confirmed yet" while offline; after reconnecting one press added exactly 5 (20 to 25) |
| Horizontal page scroll at 390 px | None on any checked screen |
| Browser console | No errors or warnings |

Limits of this evidence: one browser (Edge, headless); screenshots reviewed by eye; no screen reader or keyboard-only pass; no real phone; the second-side count, dispute and redirect flows were not driven through the UI in this pass (they are covered by the backend tests and the earlier real-AWS journeys, and by unit tests of the screen logic); palette pairs were measured but not every text/background pair on every screen. Fonts load from Google Fonts. Headless Edge sometimes stalled on a screenshot call, which was a capture quirk (the page stayed responsive), not an app freeze.
## 2026-12-18: Light visual refinement and integration audit

Supersedes the dark "Hi-Vis Frost" look above (the checks in that section were made on the dark theme; behaviour is unchanged). All run from the local dev server against the deployed API with fresh, isolated demo sessions. The hosted Amplify site was NOT redeployed or re-tested.

| Check | Result |
|---|---|
| `npm test` in `frontend/` | 47 of 47 pass (adds surplus-aware instruction logic and the uncertain-outcome flag) |
| Backend suite | 240 of 240 pass (unchanged) |
| `npm run build` | Succeeds (277 kB JS, 86 kB gzipped; 21 kB CSS) |
| Console errors or warnings across coordinator, shelter and volunteer walkthroughs | None |
| Horizontal scroll at 390 px and 1280 px (landing, demo entry, coordinator, shelter, volunteer) | None |
| In-app anchors | No broken anchors found |
| Keyboard: Tab order on the coordinator overview | Logical (skip link, switcher, navigation, primary action, list); every focused element shows a 3 px outline |
| Touch targets (44 px) | The role switcher was 36 px tall and was fixed; the skip link is hidden until focused. Checked on volunteer and coordinator screens only |

Real-API journeys (script-driven, not clicked through the UI; each step checked against `GET /state`):

| Journey | Result |
|---|---|
| A, normal: donation, claim, both pickup counts, both delivery counts, close | All steps passed. Stock rose by the donation, the claim reserved it, the pickup moved it to "carried", delivery set delivered = claimed, the shelter's delivered count updated, and close succeeded |
| B, recovery: claim and collect 20, shelter lowers to 8, volunteer acknowledges, counts 8 vs 7, recount 8, premature close, redirect 12, deliver 12, close | All steps passed. The 8-vs-7 mismatch became DISPUTED and stock did not move; the recount confirmed 8; the balance read "Claimed 20 = delivered 8 + ... + still with volunteer 12"; close was refused with `NOT_ACCOUNTED`; the redirect to Shelter B and its delivery balanced to 20 and the run closed |
| Return order, then both RETURN counts, then close | Passed |
| Release of a full reservation | Passed. The run becomes CANCELLED at once (by design), so there is nothing to close |
| Competing claims for the same stock | One 201, one 409 `NEED_TOO_LOW` |
| Same Idempotency-Key and body | Replayed, stock unchanged |
| Same key, different body | 422 |
| Volunteer records a donation; shelter changes another shelter's request; volunteer closes; no token; negative quantity | 403, 403, 403, 401, 400 |
| A second session's coordinator reading the first session's run | Not visible |

Through the UI in headless Edge (not repeated for every journey step): coordinator close refusal, shelter lowering a request, volunteer "Got it", claim and count, and the offline write test, as in the section above.

Found and fixed in this pass:
- The volunteer instruction ignored a lowered request. It now compares carried, still-wanted and surplus quantities and says "Deliver 6 blankets to Shelter A" with the rest flagged as surplus for the coordinator.
- A retry after an uncertain outcome (network failure, 5xx, 429) now keeps the same key and body; only a definite answer starts a new key. A second press while a request is in flight is ignored.
- Dark sidebar, hero and yellow demo banner replaced by the light palette; the demo bar is a single line.

Found and NOT fixed (needs your decision, because it changes the backend):
- **`GET /state` returns the other side's reported count.** After the volunteer reports a delivery count, the shelter's `/state` response already contains it. The screens hide it, but the API does not. A fix is a change to the role view in `backend/src/api/views.js` and a redeploy.

Not verified: the hosted Amplify build of this UI, real phones, other browsers, screen readers, 429 behaviour under load from the UI, the persistent offline queue (not built), redirect suggestions and the guided demo (not started). A first accessibility run attached to the wrong browser tab and its output was discarded; the figures above come from the corrected run.


## 2026-12-18: Independent-count privacy fix (local tests only, not yet deployed)

Problem found during the integration audit and confirmed against the live API: after one side reported a handover count, the other side's `GET /state` already contained that number (the UI hid it, the API did not).

Fix (`backend/src/api/views.js`, `handoverView`): while a handover is WAITING (one count), that count's number, time and any superseded earlier counts are visible only to its author. Everyone else, including a coordinator who is a bystander on deliveries, sees only that a side has reported (`{ qty: null, hidden: true }`). Once both sides have reported (DISPUTED or CONFIRMED) both counts and the history are visible to all parties who can see the handover, so disputes and recounts still work. The database is unchanged; only the view is filtered. The mutation response was checked and already carries only counts that exist at that stage.

Tests: 20 new tests in `backend/tests/privacy.test.js` (both orders for deliveries and pickups, all three handover types x three roles, history of corrections, both-reported visibility, dispute and recount, other volunteer/shelter/session isolation, invariants and closure). Three older API tests asserted the old behaviour (coordinator reading a volunteer's lone count) and now read as the author. Backend: 260 of 260 pass. Frontend: 47 of 47 pass. Production build and `sam validate` pass. Four deliberate breaks of the filter each failed 2 to 11 tests, and the file was restored.

Not yet verified: the deployed API. That needs a reviewed change set and your approval; then the live API check and the browser journeys will be run and recorded here.

### Privacy fix deployed and verified (2026-12-18)

Deployment: change set with 3 modifications (`ApiFunction` code, `HealthFunction` code, `HttpApi` definition), 0 additions, 0 deletions, 0 replacements. Stack reached `UPDATE_COMPLETE`, no failed events. No IAM, table or resource changes.

Unchanged after deploy (compared with a baseline taken just before executing): the API's CORS configuration, all 11 routes, and the stage throttling settings (default 10 requests/s with burst 20, `POST /sessions` 1 request/s with burst 3). `GET /health` returns 200 with the seeded DynamoDB message. CORS header returned for `http://localhost:5173` and the Amplify origin, and none for an unauthorised origin.

Live API privacy check (fresh isolated session, 23 of 23 passed): a lone count is hidden from every other role for pickups and deliveries in both reporting orders, including from the coordinator on deliveries; superseded counts stay out of other roles' history while the author still sees their own; both counts are visible to the volunteer, shelter and coordinator once both have reported; a disagreeing pair is DISPUTED with no stock movement; a recount to matching numbers confirms and moves stock; another volunteer, another shelter and another session see none of it; a premature close is refused (`NOT_ACCOUNTED`).

Browser journeys (headless Edge, one browser, every action done by clicking and typing in the UI; the API was read only to check outcomes; 39 of 39 checks passed, 0 console errors or warnings):
- Journey A (normal): demo created in the UI, donation of 10 blankets recorded, Asha claims 10, both pickup counts, both delivery counts, coordinator closes. Balance "Claimed 10 = delivered 10"; stock total conserved (75 = 65 + 10); Shelter A shows 10 delivered.
- Journey B (recovery): Asha claims 20 and both pickup counts confirm; Shelter A lowers its request to 8 (instruction version 2); Asha's screen shows "Deliver 8 blankets to Shelter A" and she confirms it with "Got it"; Asha reports 8, the shelter's screen says the other side has reported without showing a number, the shelter reports 7 and the handover is DISPUTED with nothing delivered; the shelter recounts 8 and it confirms (8 delivered, 12 with Asha); the coordinator's close is refused ("Cannot close: 12 blankets still with Asha."); the 12 are redirected to Shelter B; Asha confirms the new instruction, reports 12, Shelter B reports 12; close succeeds. Balance "Claimed 20 = delivered 20"; stock total conserved (65 = 65); Shelter A 8 and Shelter B 12 delivered.

Not tested: the return-order and release flows through the browser (covered earlier by API scripts), keyboard-only use, a real phone, other browsers, the hosted Amplify site (not redeployed), the offline outbox (not built).

UI observations noted, not changed in this chunk: after both counts exist, the dispute screen says the counts differ but shows only the viewer's own number, even though the API now supplies both; and the activity timeline shows the raw reason code `QTY_DIFFERENT`.

### Dispute screen and plain-language timeline (2026-12-18)

Changes (frontend only; no backend or AWS change): a dispute card shows both counts once BOTH sides have reported, who counted each (with "(you)" on the viewer's own row), the difference, and that no stock has moved. A bystander coordinator on a delivery sees the counts and a "waiting for ... to recount" line instead of a recount form. The count form turns into "Recount and report again / Report recount" during a dispute. The activity timeline now uses sentences ("Asha counted 16, Shelter A counted 13. Nothing has moved; waiting for a recount.", "Both counts matched after a recount. Replaced: Shelter A 7.") instead of codes such as `QTY_DIFFERENT`. A lone count is never shown: the card needs two numeric reports, and the waiting line says who has counted but never the number. Equal counts that exceed the ledger are explained as such.

Bug found and fixed while testing: the count form kept its old "Count recorded." note when the next handover began (for example the remaining 7 after a delivery). The form is now keyed per handover.

Tests: frontend 59 of 59 (47 + 12 new in `dispute.test.js`), backend 260 of 260 unchanged, production build passes.

Browser verification against the deployed API (fresh demo created through the UI, headless Edge, 24 of 24 checks): 
- Pickup dispute: coordinator counted 19 first and the volunteer's page showed no 19 and no card; the volunteer counted 20; the handover became DISPUTED with nothing moved (reserved still 20, carried 0); the card showed both counts, both names, difference 1; the coordinator recounted 20; it confirmed, 20 carried; the timeline shows "Replaced: The coordinator (North Hub) 19".
- Delivery dispute: the volunteer counted 16 first and the shelter's page showed no 16 and no card; the shelter counted 13; DISPUTED with nothing delivered; shelter card showed 16, 13, difference 3; the coordinator (a bystander) saw both counts and no recount form; stock total unchanged during both disputes; the volunteer recounted 13; confirmed, Shelter A 13 delivered, 7 still carried, balance "Claimed 20 = delivered 13 + returned 0 + released 0 + still reserved 0 + still with Asha 7".
- Mobile (390 px) and desktop (1280 px): no horizontal overflow on the checked screens.
- Console: no errors; 22 to 23 warnings per run, all the text "Video element not found for attaching listeners". This text is not in our source or dependencies; I believe it comes from a feature built into the browser, but I did not identify it.

Limits: one browser (Edge, headless); no real phone, keyboard-only or screen-reader pass on the new card; the success note "Count recorded." stays beside the recount form after a dispute begins; the hosted Amplify site still shows the old UI until you push.
## 2026-12-19: Fixes for audit findings 1 to 5 (frontend only; backend and AWS untouched)

Scope: no backend change (`git status backend` is empty), no AWS change, no new dependency. All checks ran in a clean Edge (`--disable-extensions`, fresh profile) against the deployed API with fresh fictional demo sessions.

### Before and after (same script, `verify-fixes.mjs`, run before and after the fixes)
| Finding | Before | After |
|---|---|---|
| 1. Refused claim | After the refusal nothing explained it (the card, form and message disappeared with the refresh). Reproduced: no message on screen 3 s later. | The page-level notice stays (checked at 3 s and again after a full polling cycle), is an alert that takes focus, can be dismissed, and names the cause: "Someone else got there first" or "The request changed" (shelter lowered its request, with the new number). |
| 2. Van icon | Path `...h-8MM4.7 18...` is invalid. Icon bounding box bottom was y = 16 (no wheels) and the browser logged 3 native SVG errors on 3 screens. | Bounding box reaches y = 19.8, wheels drawn (zoomed screenshot), 0 native errors. |
| 3. Surplus | Before confirming: "Deliver 8 blankets to Shelter A" only. After confirming: third-person text. After delivering 8: "12 blankets need a new destination". | Volunteer reads "Deliver 8 blankets to Shelter A. Keep the remaining 12 blankets with you until the coordinator issues a redirect or return instruction." After 8 are delivered it recalculates to "Keep 12 blankets with you". |
| 4. Contrast | Two failures: muted text in the switcher highlight 4.33:1; white numbers on the "on the way" bar segment 4.12:1 (found now because the scan ran on screens that contain runs). | 0 failures on 10 screens at desktop and mobile widths plus the open switcher menu (estimated scan; text over images is not covered). Only two colours changed; the light palette is kept. |
| 5. Keyboard | On a fresh load the first Tab went to "Launch the demo" (focus was already inside the page); Escape did not close the switcher. | First Tab reaches "Skip to content" and it is visible; Enter moves focus to the main content and the next Tab is inside it; Escape closes the switcher and returns focus to its button, every time. |
| 6. Leftover note | "Count recorded." stayed beside "Recount and report again". | Gone when a dispute begins. It is still shown after a first report (the guard check for this passed). |

`verify-fixes.mjs`: before 16 passed, 17 failed; after 33 passed, 0 failed, 0 console problems, 0 extension messages.

### Mistakes found while verifying, both fixed
- My first version of the leftover-note fix keyed the form on the handover status, which also wiped the correct "Count recorded." right after a first report. The guard check failed, and I changed the key to "a dispute has begun".
- My browser harness reused one profile folder per suite and did not stop the browser process tree. A new launch attached to an old instance, so flags such as `--disable-extensions` were ignored for several earlier runs. The harness now uses a fresh profile each run, stops the whole process tree and refuses a busy port. All results below are from after that fix. Two runs also failed on this machine's own network dropping (`ECONNRESET`, `ERR_NETWORK_CHANGED`); they were rerun.

### Tests
- Frontend: 71 of 71 (59 earlier + 12 new in `instruction.test.js`: surplus wording after changes and partial deliveries, other volunteers heading to the same shelter, singular wording, the three claim-refusal causes, and a regression test for the icon path).
- Backend: 260 of 260, unchanged. Production build passes.
- Browser regression against real AWS, clean Edge: full audit 1 (pages, navigation, accessibility, permissions, validation, isolation) 168 of 168; retry and idempotency suite 31 of 31; claim race, stale plan, return journey and release 42 of 42; keyboard-only 13 of 13; journeys A and B 39 of 39; disputes and recounts 24 of 24; live count privacy 23 of 23; focused claim-refusal check 2 of 2.
- Console: no app errors and no extension messages. The only messages are expected: the injected 503/429/connection-reset/offline in the retry suite, one real 409 refusal, and one real 401 in the expiry test.

### Corrections to earlier entries in this file
- "0 console errors" in the audit entries was incomplete: the harness read `console.*` calls but not the browser's own log, which held the van-icon SVG error.
- The "Video element not found for attaching listeners" warnings and the floating avatar bubble were not from the app and not a screenshot artefact: they came from a third-party browser extension (the messages name another origin). They do not appear in an extension-free browser.

### Limits
One browser engine (Edge, headless), no real phone and no screen reader. For a refused claim, the old inline message flashes for about 0.1 s before the page notice replaces it. Focus order was checked on the landing page, role picker, coordinator page and switcher, not on every screen. The hosted Amplify site still serves the old UI until this is pushed.

## 2026-12-19: Chunk 3B, persistent offline reporting (frontend only; backend and AWS untouched, no new dependency)

### What was built
A persisted outbox (`outbox.js`), a sync engine (`sync.js`), the React wiring (`OutboxProvider.jsx`) and a Sync strip (`SyncStatus.jsx`) with four visible states: Offline, Pending sync (with the number of reports), Synced and Failed. A handover count made offline is written to the device, shown as waiting, and sent by itself when the connection returns; "Send now" is the manual retry. Every change now goes through the outbox, so a change whose answer was lost keeps its `Idempotency-Key` across a page reload (previously the key lived only in component memory). The screens never show a count as recorded until the server has confirmed it. Design choices are in the local decision notes; the ones that affect what is claimed are under "Limits".

### Hosted site smoke test (before any change)
The Amplify build serves the new UI (new title, same ~281 kB bundle as the local build). Headless Edge against the hosted site and the deployed API, fresh fictional demo: 15 of 15 checks passed. Demo created from the hosted page (so the API URL and CORS are right); Coordinator, Shelter A and volunteer workspaces load real data; no horizontal overflow at 1280 and 390 px; a donation recorded through the hosted UI raised the server total by exactly 10; no console problems.

### Tests
- Frontend: 104 of 104 (71 earlier + 31 in `sync.test.js` + 2 in `workflow.test.js`). Backend: 260 of 260, unchanged. `sam validate --lint` and the production build pass.
- The 31 new unit tests use a fake storage, clock, timers, network and session (no browser, no AWS). They cover: the exact request, key, count time and plan version surviving a reload; a reload in the middle of a send; storage that refuses writes; damaged storage; offline reports waiting while other changes are refused up front; oldest-first sending with each entry's own token; another demo's entries never sent; the same key and identical bytes on every retry; a replay finishing an entry once; re-pressing a button while unconfirmed reusing the key even after a reload; a new key once the server has answered; the button-press time not counting as a different intention; Synced notices capped; a stale-plan count shown as such; six bounded rounds then waiting for a person, and "Send now" keeping the key; jitter and caps; timer aimed at the earliest due entry and not spinning on a blocked one; per-handover ordering; refusals final, kept and dismissable; an expired session failing all open entries; no duplicate sends from two overlapping drains.
- Checking that the tests can fail: I broke `outbox.js` and `sync.js` 12 ways (no reuse of an open intention; ordering removed; a new key per retry; refusals treated as "no answer"; unbounded retries; another session's entries sent; the first workspace's token used for everything; the button-press time counted as identity; a reload mid-send forgotten; expiry ignoring open entries; sending while offline; replay/stale flags dropped). 11 were caught immediately. The 12th (removing the check that an entry belongs to the current session) was not caught because that check exists twice, in the drain filter and in the token lookup; removing both together was caught (1 failing test). That is defence in depth, not a gap.
- Two of my first-draft assertions were weaker than their names claimed (the retry-wait bounds and "an entry waiting behind another does not spin the timer"). I tightened both before relying on them.

### Browser tests against the deployed API (clean Edge, fresh fictional demo per scenario)
The network was cut with the browser's own network emulation (so `navigator.onLine` really went false), the API was made unreachable with the browser's URL blocking, and "lost response" was simulated by letting the real request reach AWS and then dropping its answer in the page.

| Scenario | Result |
|---|---|
| A. Offline count, then reconnect (43 checks over A, B, E, F; all passed) | Offline indicator appeared; the form said "Saved on this device" and not "recorded"; the strip showed "Pending sync · 1 report" and a row naming the count and when it was counted; the server still showed reserved 20, carried 0 and no volunteer report. After reconnecting it synced by itself with exactly one request, using the stored key and the stored body. Server: pickup CONFIRMED, carried 20, total blankets 65 = 65. The server kept the original count time (not the sync time). |
| B. Survives a reload | With the connection back but the API blocked, the first try failed and was counted ("tried 1 time", "Not confirmed yet"). After a full page reload the same entry, key, body, count time, session and attempt count were still there. "Send now" delivered it; the request that got through used the stored key. |
| E. Counted on an old plan | Queued offline with plan version 1; meanwhile the shelter lowered its request (plan version 2). On sync the server accepted the count and flagged it stale; the row said "counted on an earlier version of the plan"; no stock moved; the volunteer was then asked to confirm the new plan. |
| F. Permanent refusal | The queued count was refused (409, the handover had been confirmed elsewhere). Shown as Failed with the server's reason, sent exactly once and never retried, kept until Dismiss, server value unchanged. |
| C. Answers lost again and again (49 checks over C, D, G, H; all passed) | Eight answers to a delivery count were dropped. The app made 9 requests in total, every one with the same key and byte-identical body. The server held exactly one report, no history of corrections, and no stock moved. It ended as Synced with "the server already had this one, so it was not counted twice". When the shelter then counted 20, exactly 20 were delivered (not 40); total conserved. |
| D. Duplicate donation after a lost response and a reload | Every answer to a donation was dropped. The donation reached the server once (65 to 75). After a reload the same entry and key were still waiting. Pressing "Add to stock" again created no second entry and the total stayed 75. Once answers got through it synced as a replay; 7 requests, 1 key, total 75. A deliberate new donation afterwards worked (85, new key). |
| G. Isolation | Another volunteer, the coordinator and a shelter saw no sign of the waiting report. An entry planted for a different demo was never sent and never shown. Every real request carried the volunteer's own token and never another workspace's. Ending or restarting a demo with unsent work asked first; "no" kept everything, "yes" started over and cleared the outbox. Limit confirmed: reloading with no connection at all shows the browser's error page. |
| H. Demo expires while a report waits | After the links stopped working the app showed "Your demo ended" with "1 saved change was not sent", named it, said it "may or may not have been recorded", kept it as failed (SESSION_EXPIRED), made no further requests, fits a 390 px phone, and a new demo cleared the list. |

Earlier browser suites re-run against the changed code: pages, accessibility, permissions and isolation 168 of 168; retry and idempotency 35 of 35 (see below); claim refusal 2 of 2; claim race, stale plan, return journey and release 42 of 42; keyboard-only 13 of 13; Journeys A and B through the UI 39 of 39; dispute and recount 24 of 24. Console: only the expected messages (the cut network, dropped answers, one real 409 refusal, one real 401).

### An old test I had to rewrite, and why
In the retry suite, case R4 ("the gateway stays down") expected a red error and no further automatic attempts. That is no longer the design: after the press's own bounded tries the change is kept as "Not confirmed yet" and retried in the background with the same key. I rewrote R4 to check the new contract: the press itself makes at most 5 requests; background rounds add at most 8 more in 25 seconds; one key and one payload throughout; nothing written while the gateway is down; after it recovers, "Send now" applies the change exactly once (+14) with the held key. The old test counted background attempts as if they were the press's own, so it failed for a reason that was my change, not a regression.

### Bugs found while testing, both already in the committed code and now fixed
1. Choosing "Start a new demo" or "End this demo" from inside a workspace landed on "Your demo ended" (`#/expired`). React rendered "no demo" while the route still named a workspace, and that branch redirects to the expired screen. The route is now set in the same update.
2. On a desktop-width window the volunteer's delivery page forced its two-column layout into the volunteer's 34 rem column (about 270 px and 180 px), so the count form overflowed its panel. It is now one column in the volunteer workspace (measured: 480 px for both panels).

### Mistakes of mine along the way
- My first guess for the narrow column (adding `width: 100%`) changed nothing; the computed styles showed the real cause, so I reverted the guess and fixed the cause.
- My first test of "ask before discarding" reloaded the page while fully offline, which cannot work (the page itself cannot load). I turned that into an explicit check of the limit and re-ordered the test.
- My test harness's request log still held the page's own `POST /sessions`, which made three checks fail until I cleared it before going offline.
- `intent.js` (the old in-memory key keeper) became unused. My first attempt to delete it was blocked by the tool's permission check; it was removed later with your approval (see the follow-up at the end of this section).

### Limits (what is NOT claimed)
- No service worker. The page itself cannot load while fully offline (verified). Only an already-open tab queues and syncs.
- Syncing happens only while the app is open in a tab. No Background Sync API, so nothing sends after the tab is closed.
- The outbox lives in the tab's session storage, the same lifetime as the demo tokens. Closing the tab discards both; ending a demo by choice asks first.
- Only handover counts wait offline. A donation, claim, request change, "Got it", release, redirect or close needs a connection; if one was sent and its answer lost, it is retried with the same key.
- While a change is unconfirmed, an identical request is treated as the same intention, so a second identical donation cannot be made until the first resolves.
- Two tabs of one demo each hold their own copy of the outbox. Both would use the same key, so a double send should be harmless, but I did not test it.
- One browser engine (headless Edge), no real phone, no screen-reader or keyboard-only pass over the new strip. The Amplify site still serves the build from before this chunk until it is pushed.

### Follow-up: cleanup and tab-close warning (frontend only; no AWS, no backend)
- Confirmed `frontend/src/lib/intent.js` had no importer except `workflow.test.js`, then deleted it and its two tests ("a retry after no answer keeps the key..." and "changing the request always changes the key"). The same behaviour is covered by active tests in `sync.test.js` ("a different quantity is a different intention with its own key", "after the server has answered, the same request is a NEW intention with a new key", and the retry-keeps-key tests).
- Decision: tokens and the outbox stay in `sessionStorage`. Nothing moved to `localStorage`.
- While anything is waiting, the sync strip now says: "Keep this tab open. Reloading is safe, but closing the tab loses anything not yet sent, and nothing sends while the tab is closed."
- Supported: waiting reports survive a page reload in the same tab. Not supported: loading the page with no connection, or syncing after the tab is closed.
- Results after this change: frontend 102 of 102 (was 104; the two removed tests belonged to `intent.js`), production build OK (about 296 kB JS, 24 kB CSS). Backend tests and the browser audit were not re-run, as agreed; the new warning text itself was not checked in a browser.

## 2026-12-19: Chunk 3C, explainable redistribution advice
Frontend only. No backend change, no AWS resource change, no new dependency, `package.json` and `package-lock.json` untouched.

### What was built
- `frontend/src/lib/redistribute.js`: a pure function that ranks where leftover items could go. Eligibility mirrors the server's redirect rule (same item type, not the run's current destination, room for the WHOLE load; nothing is split). Ranking is an ordered list: nearest first (straight line from the last confirmed handover), then closest fit (least left needing afterwards), then request id. Every candidate gets plain-language reasons. Urgency is not used (no such data exists) and the screen says so.
- `frontend/src/lib/layout.js`: an INVENTED demo layout keyed by the fictional demo ids (the backend stores no coordinates). Distances are straight lines on that imaginary map, rounded to 0.1 km; the screen labels them as such.
- `frontend/src/components/Redistribution.jsx`: the coordinator's panel on the delivery screen (ranked list, reasons, a numbered route schematic with a key, "How this is ranked", "Not eligible"), plus a one-line suggestion on the needs-attention list. A preview (no approve button) is shown while a delivery is still to be confirmed; the live panel appears once nothing is in the way. When nothing fits, it offers the existing return.
- Approval uses the existing redirect command and nothing else. The advice reserves nothing.

### Verified
- Frontend unit tests: 126 of 126 pass (102 before plus 24 new). New tests cover: Shelter A takes 8 of 20 and Shelter B can take the 12; too little room; request needing nothing more; wrong item type; no eligible shelter (return); demand changed before approval; ranking by distance, fit and id; input order not changing the result; missing position; no confirmed handover; last confirmed handover as the reference; inputs never mutated; list-row sentence; preview versus live.
- Mutation check on `redistribute.js`: 10 deliberate breaks. 9 were caught at once. "Drop the id tie-break" survived because my test listed the requests already in id order and JavaScript's sort is stable; the test now lists the higher id first and the break is caught. File restored.
- Production build: passes (48 modules, about 307 kB JavaScript, 26 kB CSS).
- Real browser against the deployed AWS API, three fresh fictional demo sessions, 55 of 55 checks pass. Setup steps (claim, pickup, request change, first delivery) used the API with idempotency keys; everything under test was clicked in the UI:
  1. Headline journey: Asha claims 20, Shelter A lowers to 8. Preview shown with no approve button. After the delivery of 8 is confirmed, live advice recommends Shelter B (needs 15, 5.4 km from Shelter A), with the three reason lines, the numbered schematic (confirmed solid, proposed dashed), the layout disclaimer, "How this is ranked" (urgency not used) and the exclusions. The needs-attention row says "Shelter B can take all 12, about 5.4 km away." Approve redirect: the server sends the run to Shelter B (instruction version 3) and moves no stock. Asha confirms, both sides count 12, the coordinator closes. Balance: claimed 20 = delivered 20; stock total 65 before and after; Shelter A 8, Shelter B 12.
  2. No eligible shelter: after Shelter B lowers to 5, the panel says no shelter can take all 12, draws no map, explains the exclusion and offers "Order a return to North Hub". Return ordered, counted 12/12, closed. Stock total 65 = 65; balance: delivered 8 + returned 12.
  3. Demand changed after the page loaded: Shelter B lowers to 5 while the page still shows the old advice; pressing Approve is refused by the server ("That request still needs only 5 blankets; this run carries 12."). Nothing changed on the server (same destination and version), the screen refreshed itself to the return option, and stock stayed 65.
- Layout: desktop and 390 px phone widths: no horizontal overflow, no overlapping labels, approve button 44 px high. A regression check that the volunteer page at desktop width is still one wide column passes.
- Console: the only message in the final run was the expected 409 from the refused approval in scenario 3. Script-side network retries in the final run: 0. (Earlier runs hit intermittent DNS/connection resets on this machine, including to Google Fonts; those runs were discarded and rerun.)

### Bugs found and fixed while testing
1. My new `.rmap` classes first used the name `route`, which the landing page already uses (dotted connectors and a wide-screen grid), so the drawing rendered tiny on desktop. Renamed; the landing page CSS is untouched.
2. My first schematic put names beside the nodes and they overlapped. Redesigned: numbered stops in the drawing, names, quantities and distance in a key underneath.
3. The tall advice panel left a large empty gap in the left column of the desktop delivery layout; the second grid row is now flexible.
4. Test-script mistakes (not app bugs): treating HTTP 201 as failure, and checking the key text without allowing for CSS uppercase.

### Build environment
Windows Smart App Control began blocking Vite 8's native Rolldown binary mid-day. I did not disable or bypass it. The official WebAssembly fallback (`@rolldown/binding-wasm32-wasi@1.5.1`, hash equal to the lock file) was tried and cannot read Windows paths, so it was removed again. With your approval I installed Ubuntu 24.04 under WSL (automount and Windows interop switched off in the distro; Node 24.18.0 from nodejs.org, checksum verified; `npm ci` from the unchanged lock file; no AWS credentials copied). The build, unit tests and dev server ran there; browser tests ran from Windows Edge against `localhost:5173`. Unit tests also pass on Windows (126 of 126), which needs no bundler. The Windows machine still cannot run `npm run build` or the dev server.

### Limits (what is NOT claimed)
- The ranking depends on invented positions. The seeded demo has only one blanket shelter that can take the 12, so the demo shows a single candidate; the ranking order is demonstrated by unit tests, not in the demo.
- Not tested in the UI: a recommendation where more than one shelter is eligible; approving after demand dropped but still fits; jackets; keyboard-only or screen-reader use of the new panel; a real phone; browsers other than Edge.
- The advice is computed in the browser from `GET /state`, which the coordinator can already read. It is not a server feature, and the server stays the authority.
- Not done, by decision: urgency field, extra shelters, partial or multi-destination redirects, external maps.

## 2026-12-19: Chunk 3D, guided interactive demo (frontend only; backend and AWS untouched, no new dependency)

What it is: `#/guide` plays the recovery story in 15 steps on a fresh fictional session, using the real deployed API,
the same role tokens, commands and rules as the normal app. Each step sends real requests, then reads fresh state from
the server and shows checks computed from that answer. A step counts as done only if every check passes. Nothing is
hard-coded as a success. The guide has its own session, outbox and progress keys, so an "Explore" demo is never touched.

| Check | Result |
|---|---|
| Frontend unit tests (`node --test "src/**/*.test.js"`, Windows) | 142 of 142 pass (126 before, plus 16 guide tests) |
| Backend tests (`npx vitest run`, Windows) | 260 of 260 pass, 13 files. No backend file was changed in this chunk |
| Production build (WSL Ubuntu, Linux Rolldown) | OK: 53 modules, 347.6 kB JS (107 kB gzip), 30.4 kB CSS |
| Browser, desktop 1280 px, real AWS API, headless Edge | 98 of 98 pass |
| Browser, phone 390 px, real AWS API, headless Edge | 63 of 63 pass, no horizontal overflow at any step, Next button at least 44 px |
| Browser, failure and expiry | 13 of 13 pass |
| Existing manual journeys regression (`ui-journeys`, Journey A, B, return, release, safety) | 39 of 39 pass |

Guide unit tests run the REAL backend `createApp` with an in-memory fake DynamoDB (test-only file `guideTestKit.js`,
not bundled). They cover: the full 16-step story to a closed, balanced run (20 = 20, stock 65 before and after);
count privacy then both counts visible; offline queueing sends exactly once with the same key and the original
`reportedAt`; double press; lost response retried with the same key; an unexpected refusal fails the step honestly;
wrong server state stops the guide; reload resumes without sending; a reload after a claim whose answer never arrived
finishes it once with the original key; 401 gives a clear "demo ended"; verify catches stock moving during a dispute
and a leaked lone count; storage isolation.

Real-AWS browser results (desktop): both entry options present; guide starts in about 1.1 s with its own session;
three rapid clicks on Next sent exactly one `POST /runs`; Ravi's claim refused with a reason and nothing created;
Asha's and Shelter A's API views hide a lone count; reload after "Got it" returned to the same step with 0 writes;
the simulated offline step queued the count (strip showed Offline and Pending sync, plan version recorded, server had
heard nothing), then one report was sent and the strip showed Synced; the dispute showed both counts with names and
unchanged inventory; the 12-blanket close refusal was quoted verbatim; the real recommendation (Shelter B, 5.4 km
straight line, schematic, advice only) was shown; redirect, second delivery and close succeeded. Server state at the
end: run CLOSED and balanced, N1 delivered 8, N2 delivered 12, stock 65 = 65, three confirmed handovers
(PICKUP 20, DELIVERY 8, DELIVERY 12). No token appeared in the page or URL. The explore demo opened beside it was
unchanged afterwards.

Failure pass (real AWS): with the network cut mid-step the guide showed an honest "did not finish" message, nothing was
applied, the button became "Try this step again", and the retry produced exactly one delivery. With invalid guide
tokens it showed "The guided demo ended" and offered a new one, while the explore session stayed stored and usable.
Restart cleared only the guide's storage.

Walkthrough time: about 17 s of automated clicking on desktop (15 clicks, 0.3 to 1.4 s per step) and 12 s on the
phone pass. This is machine speed. A person reading each step will need roughly two minutes, which is an estimate,
not a measurement.

Console: the only console errors in the full journey are the two expected HTTP 409s (Ravi's refused claim and the
premature close). The failure pass adds one expected 401.

Deliberate breaks of the guide logic (run with a script, source restored afterwards, 16 of 16 pass again):
| Break | Tests that failed |
|---|---|
| Post-step reads allowed from cache | 1 |
| No protection against re-sending after a reload | 0 at first, which showed a test gap; I added the "answer never arrived" reload test, after which 1 fails |
| Runner's own double-press guard removed | 0 |

The last one survives because the outbox also treats two identical in-flight requests as one, so the server sees a
single claim either way. The runner guard is a second layer and is kept, but the tests do not prove it on its own.

Bugs found in screenshots and fixed during this chunk: the story card overflowed the right panel on the advice step
(a wide nowrap button stretched its grid column); the progress label disagreed with the step label by one; the offline
check printed a raw ISO timestamp; stock table headers wrapped badly. The desktop pass was re-run after these fixes.
The regression script needed one update: its "Redirect" button click became "Approve redirect to Shelter B" in 3C.

Limitations:
- Only Edge was used. No real phone, no screen-reader or keyboard-only pass over the guide.
- The simulated offline pauses only Asha's sending; the server stays reachable. It is labelled "Simulated connection" and resets on a page reload (the saved count is then sent by the real engine).
- Each guided demo uses one of the 300 daily demo sessions.
- The story numbers (20, 8, 10, 12) are fixed to the seeded fictional demo. Only the single seeded candidate (Shelter B) is demonstrated; ranking order across several shelters is covered by unit tests only.
- A reload while a request is genuinely in flight depends on the outbox replaying it. A request that finished normally before the reload leaves no outbox entry, and the next step then reads server state, so a repeated claim would be refused and shown as a failed step, not duplicated.
- Throttling under load was not tested here. Windows still cannot run `npm run build` or the dev server (Smart App Control), so builds and browser runs use WSL.

## 2026-12-19: Release-readiness audit (audit only; nothing fixed, AWS untouched)

Scope: commit 2f5a494 as served by AWS Amplify, tested against the deployed API with fresh fictional demo sessions,
headless Edge (one browser engine), existing automation reused. Tokens were held in memory and never printed.

**Hosted build is the latest commit.** Right after the push Amplify still served the previous build (about 306 kB).
A few minutes later it served `index-VodopcAp.js`, the same file name hash as a local Linux production build of this
commit (347.6 kB), so the hosted bundle matches the source. I could not read Amplify's build log (the developer user has
no Amplify permission, by design).

| Suite (run on the HOSTED site) | Result |
|---|---|
| Guided demo, desktop (15 steps, real API, explore demo opened beside it) | 98 of 98 |
| Guided demo, phone width | 63 of 63 |
| Guided demo, network cut / expired guide tokens / restart | 13 of 13 |
| Manual Journey A (normal delivery) and B (recovery: 20 claimed, shelter lowers to 8, dispute, recount, premature close refused, redirect, close) | 39 of 39 |
| Dispute and recount, pickup and delivery, both counts shown after both report | 24 of 24 |
| Offline reporting part 1 (queue, reload, sync, stale instruction, refusal shown as Failed) | 43 of 43 |
| Offline reporting part 2 (lost responses, replay, expired session) | 49 of 49 |
| Redistribution advice, route schematic, approve, no eligible shelter, demand changed before approval | 55 of 55 |
| All screens, desktop and phone, navigation, overflow, touch targets, error pages | 168 of 168 |
| Keyboard (Tab order, Escape on the switcher) | 13 of 13 |
| Earlier audit-fix checks (contrast, skip link, focus return) | 33 of 33 |
| Guide accessibility probe (names, live region, headings, overflow, contrast) | 12 of 13; the one failure is a visually hidden screen-reader span, a false positive |

Local suites, re-run today: frontend 142 of 142; backend 260 of 260 (13 files); production build OK in WSL.

Competing and repeated requests against the hosted API (script run from Node, so API level, not two browser tabs):
8 simultaneous claims of the whole 20-blanket request from two volunteers, different keys: 1 created (201) and 7
refused (409 NEED_TOO_LOW); one run existed afterwards and the request showed 20 incoming, 0 open. 6 simultaneous
sends with ONE idempotency key: one 201 and five replays of that answer; one run. No token: 401. Garbage token: 401.
Volunteer calling the coordinator-only intake route: 403. A volunteer token only saw its own session.

Browser console: only expected errors appeared (the refused claim and premature close 409s, 401s in the expiry tests,
a 409 for the deliberate "demand changed" refusal, and network errors from the deliberate disconnects). No other
errors. The old regression script needed its "Redirect" button label updated; that was a stale script, not a defect.

Test-harness note: my first hosted copies of two offline scripts failed two checks. The cause was my copy step
corrupting a "·" character inside their text patterns; the app text was correct. After copying with UTF-8 both pass.

Repository review (tracked files and all 16 commits): no AWS keys, tokens, bearer strings, private keys, account
ids, API ids, IAM user name or email address in any tracked file or any commit. Local-only files (CLAUDE.md,
PROJECT_CONTEXT.md, PROGRESS.md, DECISIONS.md, frontend/.env.local, backend/.aws-sam) are ignored and were never
tracked. The only identifier of ours in the repo is the Amplify app id, which is already public in the site URL.
The git author identity in commits includes a personal email address; that is the author's decision, not a leak of ours.
Commits are dated 17, 18 and 19 December.

Findings (not fixed):
- P0: README.md is out of date and says "early development (Chunk 1A). No application features yet." It also lists "Planned architecture" and four libraries only.
- P1: TEST_REPORT.md has been committed only once (the first commit); this file, with all the evidence, is uncommitted.
- P1: There is no LICENSE file.
- P1: Lambda concurrency on this account allowed about 10 at once in Chunk 2C. A burst of visitors would be slowed or get 503s; the app retries with backoff, but this is not re-measured and should be stated in the README.
- P1: Billing has not been looked at since the Chunk 2C load proof.
- P2: after each guide step, keyboard focus goes to the main region, so a keyboard user must Tab to reach Next again.
- P2: the role panels in the guide have no headings of their own for screen-reader navigation.
- P2: the coordinator overview is sparse on a wide screen when nothing needs attention.
- P2: "centre(s)" wording on the volunteer screen; three empty `.gitkeep` files under `backend/src`.
- P2: fonts load from Google Fonts (third-party request); system fonts are the fallback.
- P2: the daily limit of 300 demo sessions is shared by everyone, including today's testing.

Not tested: a real phone, any browser but Edge, a screen reader, real load or API Gateway throttling, the 24 hour token
expiry, DynamoDB TTL deletion, CloudWatch logs for today's runs, cost, and two people using two tabs of one demo.

## 2026-12-19: CI workflow (Phase 2 of the final enhancement round; no AWS contact)

New: `.github/workflows/ci.yml` (three parallel jobs on `ubuntu-24.04`, Node 24, read-only token, concurrency cancel,
timeouts of 10, 10 and 5 minutes, no AWS credentials) and `docs/CI-CD.md` (how change, tests, review, merge and
Amplify deploy fit together; Amplify stays the only frontend deployer).

What was verified, and what was not:
- The workflow's exact commands were run on a clean Linux copy of the tracked files (WSL Ubuntu 24.04, Node 24.18):
  backend `npm ci` and `npm test` 260 of 260 (13 files); frontend `npm ci`, `npm test` 142 of 142, and `npm run build` OK.
  The frontend tests pass WITHOUT installing the backend dependencies, so the two jobs are independent.
- `sam validate --lint --region ap-south-1` printed "valid SAM Template" with the AWS credential files and profile removed
  (SAM CLI 1.175.0, Windows), so the template job needs no secrets.
- The YAML parses (checked with the YAML library bundled with SAM CLI); triggers, permissions and timeouts read back as intended.
- NOT verified: the workflow has not run on GitHub yet, so the first push or pull request is the real test. The runner's
  SAM CLI version may differ from 1.175.0. Actions are pinned to major versions, not commit hashes.
- Dependency health: `npm audit` reported 0 vulnerabilities in `backend/` and in `frontend/` (all severities).
  No upgrades were made. `npm audit` only knows published advisories.
- Existing quality tools: there is no linter or formatter configured in either package, and no type checker (plain JavaScript by choice).

## Release polish: CI actions, accountability report, guide accessibility (19 December)

### CI action versions
- `actions/checkout` and `actions/setup-node` moved from `@v4` to `@v6`. Both declare a `node24` runtime, which removes the three Node 20 deprecation warnings from the first run. The one breaking change in `setup-node` v6 (automatic caching limited to npm) does not affect us, because `cache: npm` is explicit.
- NOT verified: these versions have not run on GitHub yet. The first push is the real test.

### Delivery accountability report (coordinator only)
- What it is: a CSV built in the browser from the same role-filtered `GET /state` the screen already shows. It adds no endpoint, no storage and no AWS resource.
- Unit tests: `frontend/src/lib/report.test.js`, 11 of 11 pass. They run the real backend rules in memory. They cover a closed 20 = 8 + 12 recovery, a dispute (10 against 8), a lone count that stays withheld, no token leakage when secrets are injected into the inputs, invalid input, formula-injection cases and file-name safety.
- Mutation check: 7 deliberate breaks of `report.js` (for example not neutralising `=`, leaking a hidden count, dropping the blockers). Each was caught by 1 or 2 failing tests, and the file was restored.
- Browser check against the real deployed API (local dev server, headless Edge, fresh fictional demo): the coordinator sees the box and the CSV downloads once. It has 39 rows, a BOM and CRLF line endings, and states the data is fictional. For a delivery with a 10 against 8 dispute, it shows claimed 20, still with the volunteer 20, a difference of 2, the open dispute and two blocking reasons. A scan found no session token and no "bearer" text. The shelter and volunteer screens do not show the box. 13 of 14 checks passed. The one failure was my own wrong text pattern ("Blocking" is the label used); the saved file does contain two Blocking rows.
- Observation, not changed: the report's "Still open" line for the destination request shows -12 after the shelter lowered its request to 8 while 20 are on the way. That is the server's real figure, and it is why the surplus needs a coordinator decision.
- NOT tested: opening the CSV in Excel or Google Sheets, a closed (fully reconciled) delivery downloaded through the UI, and a phone.

### Guide accessibility
- Keyboard focus: the Next button is disabled while a step runs, which dropped focus to the page. After a step ends, focus now returns to the button, but only if focus was lost. Browser check on the real API, three consecutive steps driven with the Enter key: focus held on the button before and after each. A control the user had moved focus to was not taken back.
- Headings: the group of role screens now has a heading ("What each person sees"). Each role panel's heading now reads, for example, "Asha, Volunteer" to a screen reader, while looking the same on screen. The four small `h4` headings inside the panels became `h3`, so the page no longer skips a level. A screen-reader pass has not been done.
- Remaining: inside the volunteer panel the "your move" heading is an `h2` under an `h3`, because that component is shared with the real workspace. It skips no level, but the order is not strictly nested.
- Results: frontend tests 153 of 153, production build succeeds in WSL (about 355 kB JavaScript), guide check 15 of 16 (the one failure was my test selector now also matching the new sub-headings, not the page). The only browser console message was the expected 409 from Ravi's refused claim.

## 2026-12-19: Final polish and release checks

### Deployment check
- Amplify serves commit `2ac863d`: the hosted page references the same bundle hash (`index-3GIRH2eE.js`) as my WSL build of that commit.
- NOT verified: the latest GitHub Actions run. The repository is private, so the public API cannot show it. Check the Actions tab for the Node 20 warnings and the three jobs.

### Changes in this round
- **Surplus wording in the report.** When a shelter lowers its request below what is already on the way, the report no longer prints a negative "Still open". It prints "Still open 0" and a separate "More on the way than requested (surplus awaiting a coordinator decision)" row. Accounting rules are unchanged; the server still reports a negative open need. New unit test; `report.test.js` is now 12 of 12.
- **Coordinator delivery layout.** The history and the accountability record were stuck in a row stretched by the tall action column, leaving a large empty gap. They now stack under the tracker. CSS only (`shell.css`).

### Closed delivery and its report (real AWS, hosted Amplify site, headless Edge, fresh fictional demo)
The full recovery was driven through the API (claim 20, pickup 20/20, shelter lowers to 8, Asha acknowledges, Asha 10 against shelter 8 = dispute, Asha recounts 8 = confirmed, redirect 12 to Shelter B, acknowledge, 12/12 confirmed, close), then the coordinator screen was opened and the report downloaded by clicking the button.
- Server: state CLOSED, delivered 20, carried 0. Total blankets 65 = 65 (conserved).
- CSV for the closed delivery: status Closed; "Claimed 20 = delivered 20 + returned 0 + released 0 + still reserved 0 + still with Asha 0"; three handovers (pickup, delivery to Shelter A, delivery to Shelter B); one recount recorded; no blocking rows; no negative "Still open"; no session token in the file. 8 of 9 checks passed; the one "failure" was my pattern expecting upper-case "CLOSED" while the file says "Closed" (the file is correct).
- Earlier the same script found, on a not-yet-closed delivery, the CSV showing "Not closed" with the blocker "12 blankets still with Asha", which is the correct content.
- The stale-page trap: a screen opened before the close still showed the open delivery until reloaded. The script reloaded; the app's normal polling would also refresh it.
- Formula injection: covered by unit tests only (the demo's fixed names cannot be made hostile through the UI). NOT tested by opening the file in a spreadsheet program.

### Final regression (this session's changes only, as agreed; not a repeat of every earlier audit)
| Check | Result |
|---|---|
| Backend tests (Windows, Vitest) | 260 of 260 pass, 13 files |
| Frontend tests | 154 of 154 pass |
| Production build (WSL, Linux) | succeeds, about 355 kB JavaScript |
| `sam validate --lint` | template valid |
| Browser: report and layout, local dev server against the real API | pass (screenshots checked by eye) |
| Browser: hosted site, closed-delivery CSV | pass, see above |
| Secrets scan: tracked and new files, and all Git history | no keys, tokens, private keys, account or API ids, or personal email |
| Staged files | none |

### Not done or not verified
Real phone, other browsers, screen reader, spreadsheet-program opening of the CSV, sustained load, real 24-hour expiry and TTL deletion, the GitHub Actions run with the updated action versions. The Bedrock check was read-only and inconclusive: this user has no Bedrock list or get permission, so model availability in this account is unknown (see the private proposal; nothing was invoked).

## 2026-12-19 (night): Bedrock limitation, coordinator supply table, final regression

### Amazon Bedrock: not available to this project
- Read-only check from the CLI with the developer profile: `ListFoundationModels`, `ListInferenceProfiles`, `GetFoundationModel` and `ListAsyncInvokes` returned AccessDenied for that user (least privilege, left unchanged). Model availability in the deployment region could therefore not be listed.
- Manual test by the project owner: Amazon Nova Micro, run from the Bedrock workbench in N. Virginia with in-region inference, failed with "Error 400: Operation not allowed".
- Conclusion: a generative coordinator assistant was **not built**, and no AI feature is claimed. The account was not upgraded, no IAM was changed, no AWS resource was created and no external AI API was used. The redistribution advice stays a transparent rule, and the coordinator's attention list is deterministic.

### Coordinator supply table (frontend only; no backend, AWS or dependency change)
- Assessment: a separate "insight panel" would have repeated the existing "Needs your attention" list, which already states, per delivery, what happened (chip: counts differ, plan changed, surplus, ready to close), the next action and the redistribution hint. What the coordinator could not see in one place was the quantity carried and the surplus. So the supply table gained two columns, **With volunteers** and **Surplus to place**, computed by `frontend/src/lib/insight.js` from live state with the existing `placementFor` rule. "Surplus to place" is counted only when the wanted part has been delivered and the rest needs a decision, and it is amber when above zero.
- Unit tests (`insight.test.js`, 5, real backend rules in memory): start of the story (0 carried, 0 surplus); after the recount (12 carried, 12 surplus); after the redirect (12 carried, 0 surplus); after closing (0, 0); a shelter that lowered its request below what is on the way counts as 0 open need, never negative. Mutation check: 4 deliberate breaks; 3 were caught at once. The fourth (not skipping closed runs) is not observable, because a closed run always carries 0, so it is only a defensive guard. A fifth break (negative need) first survived, so I added an exact-value assertion, and it is now caught.
- Browser check on the real API (local dev server, fresh fictional demo): start Blankets 65|35|0|0|0; after Asha delivered 8 of 20 with the request lowered to 8, the table showed 45 in stock, 15 needed, 12 on the road, 12 with volunteers, 12 surplus, and the surplus cell was highlighted. A 390 px-wide page did not overflow (the table scrolls inside its own wrapper). No console errors. One check of mine failed on letter case ("With volunteers" is displayed in capitals); the numbers prove both columns render.
- Not tested: the table on a real phone; a delivery returning items (return handover) through the UI for this table.

### Final regression
| Check | Result |
|---|---|
| Backend tests | 260 of 260 pass |
| Frontend tests | 159 of 159 pass |
| Production build (WSL) | succeeds, about 356 kB JavaScript |
| `sam validate --lint` | valid (unchanged since the last run; no backend change tonight) |
| Secrets scan, tracked and new files and history | no matches (see below for the exact run) |
| Staged files | none |

## 2026-12-19 (late night): independent audit of f96865c and security hardening

### 1. Audit of the hosted site (commit f96865c, no code changed for this part)

All real AWS, fictional data, scripted headless browsers. The hosted site served the same bundle as my local build of the commit.

| Check | Result | Kind |
|---|---|---|
| Journey A (normal) and Journey B (the 20 to 8 to 12 recovery), clicks only | 39 of 39 | Edge, hosted site |
| Guided demo (desktop, phone width, cut network, lost response, expired guide, restart) | 174 of 174 | Edge, hosted site |
| 8 competing claims from two volunteers | 1 accepted, 7 refused `NEED_TOO_LOW`, one run created | live API |
| 6 parallel sends with one Idempotency-Key | 1 accepted, 5 replayed, one run | live API |
| Offline outbox: disconnect, reload, stale plan, permanent refusal, lost responses, wrong-session entries, expired session | 43 of 43 and 49 of 49 | Edge, hosted site |
| Every workspace screen, desktop and 390 px: contrast, control names, overflow, touch targets (mobile), console | 49 of 49, 0 console problems | Chrome 159, hosted site |
| CORS: Amplify and localhost allowed; an unknown origin gets no allow header, also on preflight | as expected | live API |
| Secrets scan of the current tree and all Git history | no matches | scan |
| Tests at HEAD | backend 260, frontend 159, `sam validate --lint` valid | re-run |

### 2. Finding SF-1: an unrelated shelter could open another shelter's delivery handover

Reproduced against the live API on a fresh fictional session: Shelter B reported a delivery count on Shelter A's run using its
own request (200); Asha's genuine delivery report was then refused with 409 `HANDOVER_MISMATCH`. Description, impact and status:
[docs/SECURITY.md](docs/SECURITY.md#sf-1-an-unrelated-shelter-could-open-a-delivery-handover-on-another-shelters-run-found-19-december).

**Reproduced before the fix, locally.** I wrote the regression tests first and ran them against the unfixed code: 8 of the
first 14 failed (200 where 403 was expected; the legitimate delivery blocked with 409), 6 passed (the workflows that already
worked). One of my own tests turned out to test an impossible interleaving (a refused request never reaches the database
write), so I replaced it with two: a real race, and a check that a refused request makes no write. That is the 15 below.

**After the fix:** `backend/tests/shelter-authz.test.js`, 15 of 15 pass. They cover another shelter opening a handover; another
shelter reporting on an existing handover (own and forged `needId`); the legitimate destination shelter; a volunteer handing
items to another request at the door; reporting after a redirect (the old destination loses authority, the new one gains it,
and a run sent back to the collection centre belongs to no shelter); a refusal not being remembered under its key; a redirect
landing between the store's read and write; a shelter token from another session; the coordinator on a delivery and a shelter
on a pickup or return; another volunteer. Every refusal is checked to leave the stored session byte-for-byte unchanged, and the
invariants are re-checked after every journey.

**Deliberate breaks of the check** (file restored byte-for-byte afterwards):

| Break | Failing tests |
|---|---|
| Always "addressed" (the original bug) | 10 of 15 |
| Trust the client's `needId` instead of stored state | 10 of 15 |
| Ignore the run's destination | 5 of 15 |
| Ignore the already open handover | 1 of 15 |

Limits of this evidence: it runs on the in-memory fake of DynamoDB. In the concurrency test the run is both written and
version-checked, so that protection has two layers and the test does not prove which one fired.

### 3. Small quality fixes (frontend only)

- **Heading order:** the donation form on the Stock page was an h3 under the h1 followed by an h2. It is now an h2 drawn at the old size. A scan of the 10 screens at desktop and phone width (including all three delivery-detail views) found no skipped heading level.
- **Wording:** "across 2 centre(s)" on the volunteer's request card now names the centres that hold the item ("in stock, at North Hub and South Hub"). One new unit test.
- Browser check on the local dev server against the real API: 42 of 42 checks, 0 console problems.

### 4. Regression for this round

| Check | Result |
|---|---|
| Backend tests | 275 of 275 (14 files): the earlier 260 plus 15 |
| Frontend tests | 160 of 160 |
| Production build (WSL) | succeeds |
| `sam validate --lint`, `sam build` | valid, builds |
| Secrets scan (current tree, new files, all Git history; keys, tokens, account and API ids, private keys, personal email text) | 0 matches; 0 staged files |

### 5. Deployment status (superseded by the next section; kept as written before deployment)

A code-only CloudFormation change set was created and shown to the owner: 3 modifications (`ApiFunction` and `HealthFunction` code, and
the `HttpApi` definition re-evaluated because the functions changed), no additions, deletions or replacements. `template.yaml`
and `samconfig.toml` are unchanged, the daily cap stays at 300, and no IAM permission changes. **At the time of writing it had not been executed**, so the live API still had the vulnerability; the real result is in the
next section.

### 6. Not done or not verified

Firefox, Safari, real phones, screen readers, slow-network throttling (only full disconnects were used), Billing and
CloudWatch for today's runs, the GitHub Actions result (the repository is private so it could not be read), 24-hour token
expiry, TTL deletion, and the live behaviour of the fix.

## 2026-12-19 (late night): deployment of the authorization fix and live verification

### Deployment

The reviewed change set (3 modifications: `ApiFunction` code, `HealthFunction` code, `HttpApi` definition; no additions, deletions,
replacements or IAM resources) was executed. The stack went from UPDATE_IN_PROGRESS (17:23:06 UTC) to `UPDATE_COMPLETE`
(17:23:18 UTC), with no failed events. Only the two Lambda functions were actually updated.

### What did not change (read from AWS before and after, compared)

| Item | Result |
|---|---|
| Stack parameters and outputs (including the API URL) | unchanged |
| Stack resources: 18, none of them IAM | unchanged |
| API routes: 11 | unchanged |
| CORS (exactly two origins) | unchanged; live check: Amplify and localhost allowed, an unknown origin gets no allow header |
| Throttling (10 per second, burst 20; `POST /sessions` 1 per second, burst 3) | unchanged |
| DynamoDB table (on demand, keys) and TTL on `expiresAt` | unchanged |
| Lambda settings (runtime, memory, timeout, architecture, environment) | unchanged |
| Daily demo cap (`SESSION_DAILY_CAP`) | 300, unchanged |
| Lambda execution role | same role; `health` endpoint still answers from DynamoDB |
| Lambda code hash | changed, as expected |

IAM could not be read directly: the developer user is deliberately not allowed to list policies. So for IAM the evidence is that
the change set contained no IAM resource, the stack has none, and both functions still use the same pre-created role.

### The attack, re-run on a fresh fictional session (real AWS)

| Request | Before the fix | After the fix |
|---|---|---|
| Shelter B opens a delivery handover on Shelter A's run with its own request (the original probe script, unchanged) | 200 | **403** |
| Asha's genuine delivery report afterwards | 409 `HANDOVER_MISMATCH` | **200** |

`backend/scripts/verify-authz-live.mjs` (scripted, calls only the deployed API, fictional data): **32 of 32 checks pass**, including: the attack and forged
`needId` values N1, N3 and N4 all return 403; the coordinator's whole view of the session (runs, handovers, requests, stock) is
identical before and after the rejected requests; another shelter reporting against an open handover (own request and real
request) returns 403 and leaves only Asha's count; the destination shelter then confirms and blanket stock stays 65; the
coordinator and another volunteer get 403; another session's token gets 404 and that session is unchanged.

### Legitimate workflows on the updated backend (real AWS)

- **Recovery journey by API** (claim 20, pickup, Shelter A lowers to 8, acknowledgement, counts 10 vs 8, dispute with nothing moved, recount 8 confirms with 12 still carried, premature close refused with 409 `NOT_ACCOUNTED`, redirect to Shelter B): Shelter A can then no longer open the next handover (403 with its own or Shelter B's request, state unchanged), Shelter B reports 12, Asha confirms, the delivery closes; A received 8, B received 12, blanket stock 65 before and after.
- **Guided demo**, hosted site, desktop, phone width, cut network, lost response, expired guide, restart: **174 of 174**.
- **Journeys A and B clicked through the UI**, hosted site: **39 of 39**, 0 console problems. (Console messages in the guide run are the expected refusals and the expired-session 401.)

These repeat earlier suites on purpose: the backend they run against is new.

### Security response headers (`customHttp.yml`)

Added at the repository root in Amplify's monorepo format: HSTS (`max-age=31536000`), `X-Content-Type-Options: nosniff`,
`X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`. No Content-Security-Policy.

| Check | Result |
|---|---|
| File parses as YAML; one application; `appRoot` equals the one in `amplify.yml` (`frontend`) | yes |
| The production build served locally with exactly these four headers, Chrome scan of all 7 workspace screens at desktop and phone width on the real API | 49 of 49, 0 console problems |
| Headers visible on the live Amplify site | verified after the push; see the next section |

Limits: HSTS is ignored over `http://localhost`, so the local test exercised the other three. Amplify's own parsing of the file is unverified
until it builds; a wrong `appRoot` is the known failure mode and the values were compared. (Result: the build accepted the file; see the next section.)

### Not done or not verified

Firefox, Safari, real phones, screen readers, slow-network throttling, Billing and CloudWatch for today's runs, the GitHub Actions result
(private repository), 24-hour token expiry, TTL deletion. (The live response headers were checked afterwards; see the next section.)

## 2026-12-19 (night): final deployment verification after the push of 22dcea4

All checks are against the live Amplify site and the deployed API, fictional data. Nothing was changed.

### What Amplify serves

The working tree equalled the pushed commit (clean status). The live site first still served the previous bundle; about two minutes
later (polling every 20 seconds) it switched to `index-Bmfnys0S.js`, the same file name my production build of this source produced.
So the hosted site serves the latest committed frontend. The Amplify build log itself was not read: the developer user has no
Amplify read permission (deliberately; not changed).

### Security response headers on the live site

Checked with `curl`, response headers only:

| Path | Status | HSTS `max-age=31536000` | `nosniff` | `X-Frame-Options: DENY` | `Referrer-Policy: strict-origin-when-cross-origin` |
|---|---|---|---|---|---|
| `/` (the page) | 200 | present | present | present | present |
| `/assets/index-Bmfnys0S.js` | 200 | present | present | present | present |
| `/assets/index-Bs7aokyT.css` | 200 | present | present | present | present |
| `/favicon.svg` (does not exist; the icon is inline) | 404 | present | present | present | present |
| an unknown path | 301 | present | present | present | present |

No `Content-Security-Policy` is sent, as intended. Not checked: whether a browser actually refuses to be framed or to upgrade to HTTPS
(that is browser behaviour, not tested).

### Smoke tests on the deployed application

| Check | Result | Kind |
|---|---|---|
| Hosted smoke script (landing page, demo creation, workspaces) | 15 of 15, 0 console problems | Edge |
| All 7 workspace screens at desktop and 390 px: contrast, control names, overflow, touch targets | 49 of 49, 0 console problems (so the new headers broke nothing, fonts and scripts included) | Chrome |
| The original unauthorized shelter request (unchanged script) | **403**; Asha's genuine report 200; Shelter B sees no run of Shelter A | live API |

The full suites (guide 174, journeys 39, API checks 32) were not repeated: nothing in the backend or frontend source changed since they passed.
The only change since was `customHttp.yml`.

### Final sensitive-information scan

Pattern set: AWS access key id prefixes, JWT-like strings, 12-digit account ids, the API id, private-key headers, this project's token
format, secret variable names, change-set ARNs, the owner's email text. Scanned 130 tracked files (no untracked ones), every file in all 26 commits, and all commit messages:
**0 matches** with that set. A broader run that also looks for words such as "password", "secret" or "api key" followed by a colon or equals
sign found one line, in every commit that has `frontend/src/lib/session.js`: a code comment containing the words "without any secret:". It is
not a secret. The PNG screenshots cannot be text-scanned; they show only the application with fictional data (reviewed when taken).
None of the local-only files (`CLAUDE.md`, `PROJECT_CONTEXT.md`, `PROGRESS.md`, `DECISIONS.md`, `notes-private/`, `.env.local`, `.aws-sam/`) appears in any
commit. Ignored files kept local: the memory notes, `notes-private/`,
`frontend/.env.local`, `.aws-sam/`, `node_modules/`.

Known, deliberate exposure: every commit's author and committer metadata contains the owner's personal email address. It is not in
any file. Use a GitHub noreply address for future commits; history was not rewritten.
