# Blanket Run: every blanket accounted for

[![CI](https://github.com/AfifaTaskeen/blanket-run/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/AfifaTaskeen/blanket-run/actions/workflows/ci.yml)

A volunteer leaves with 20 blankets for Shelter A. On the way, the shelter lowers its request to 8. Where do the other 12 go,
and who knows they are still on the scooter?

Blanket Run is a delivery ledger for winter relief. **A delivery cannot be closed until every item is delivered, returned or
released.** Stock moves only when the two people at a handover independently report the same count, and a change of plan
never moves stock by itself.

Built solo for **AWS Winter Hacks 2026** (problem statement: *Blanket Run*), with AI coding tools: ChatGPT and Claude Code
(see the [AI development disclosure](#ai-development-disclosure)).

**Live demo: https://main.d3ig1lnzdszht3.amplifyapp.com** · **[Watch Demo Video (2:51)](https://youtu.be/WHGr7l2S2G0)**
(isolated fictional demo sessions; each is a private copy that expires after 24 hours). Choose *Start guided demo* to watch the
whole recovery in about two minutes, or *Explore the application* to try a role yourself.

**Status:** a working hackathon prototype on real AWS. It is **not** a production NGO platform; see [Honest limitations](#honest-limitations).

**Built on AWS:** Amplify Hosting (frontend) · API Gateway (HTTP API) · Lambda (Node.js 24) · DynamoDB (one on-demand table) ·
CloudWatch Logs · SAM / CloudFormation (backend deployment). See [Architecture](docs/ARCHITECTURE.md).

**What makes it more than a stock counter**

- **Two independent counts.** Stock moves only when the two people at a handover report the same number. A mismatch becomes a
  visible dispute, and neither side can see the other's lone count first.
- **Safe under races and retries.** Every write is a version-checked DynamoDB transaction, and the request's idempotency record is
  saved in the same transaction, so a double claim is refused and a lost response is answered with the first result instead of
  acting twice.
- **A delivery that cannot quietly lose items.** Plans are versioned and the volunteer must acknowledge a change. Surplus stays
  visibly with the volunteer until the coordinator redirects or returns it, and closing is refused until the books balance.
- **Works when the signal does not.** A volunteer's count can be made offline; it is sent exactly once on reconnection (it
  survives a reload in the same tab, not a closed tab).
- **Advice you can read.** Where the surplus could go is a deterministic ranking with a plain reason for each shelter. The
  coordinator approves, and the server re-checks everything. It is not generative AI.

**Verified evidence** (everything, including the failures, is in [TEST_REPORT.md](TEST_REPORT.md)):
275 backend and 160 frontend tests, including property-based tests over random command sequences and deliberate-break checks.
On real AWS, concurrent claims never reserved more than was allowed and same-key retries created no second delivery (up to about
10 writers at once; this account's Lambda concurrency is about 10, so it is not 100 simultaneous writers). On the hosted site the
guided demo passed 174 of 174 checks and the click-through journeys 39 of 39 (headless Edge; a Chrome scan of the main screens also
passed). An independent audit found a shelter-authorization flaw; it is fixed, regression-tested and re-verified on the live API.
**Not tested:** real phones, Firefox and Safari, screen readers, sustained load.

Documentation: [Architecture](docs/ARCHITECTURE.md) · [Security](docs/SECURITY.md) · [API](docs/API.md) · [CI/CD](docs/CI-CD.md) ·
[Test report](TEST_REPORT.md) · [Contributing](CONTRIBUTING.md). Continuous integration runs the backend tests, the frontend
tests and build, and the SAM template check on every push (GitHub Actions).

![Landing page](docs/images/landing-desktop.png)

## Contents

[The problem](#the-problem) · [What it does](#what-it-does) · [The 20, 8, 12 recovery](#the-20-8-12-recovery) ·
[Screenshots](#screenshots) · [Architecture](#architecture) · [How the hard parts work](#how-the-hard-parts-work) ·
[Verified evidence](#verified-engineering-evidence) · [Run it locally](#run-it-locally) · [Deploy](#deploy) ·
[Security](#security) · [Honest limitations](#honest-limitations) · [Roadmap](#roadmap) · [AI disclosure](#ai-development-disclosure) · [Credits](#credits)

## The problem

Donated blankets and jackets move from a collection centre to a shelter, carried by volunteers. The hard part is not the
list of stock. It is keeping the numbers true when real life interferes:

- two volunteers claim the same bundle at the same moment;
- a shelter's need changes while a volunteer is already on the road;
- the volunteer says 10 were handed over and the shelter says 8;
- a phone loses signal and a report is sent twice, or never.

A spreadsheet or a simple counter quietly loses the difference. Blanket Run is built so that it cannot.

## What it does

There are three roles, each with its own workspace. Navigation is separate for each, and the demo's role switcher is kept
apart from the application's own navigation.

| Role | What they do here |
|---|---|
| **Collection centre coordinator** | Record donations, see stock and shelter demand, see every delivery that needs attention, redirect surplus or order a return, close a delivery, download an accountability report. |
| **Shelter** | See what it asked for, what is delivered, what is on the way and what is still needed. Change a request. Count what actually arrived, independently of the volunteer. |
| **Volunteer** (phone-first) | Find a delivery and claim it, collect, read the current instructions and confirm a changed plan ("Got it"), count what was handed over, even with no signal. |

Features that exist and are tested:

- Claim, pickup, delivery and return, each confirmed by **two independent counts**. A mismatch becomes a visible dispute and stock does not move until the counts agree.
- Mid-route changes: a shelter can change a request while a volunteer is carrying items. The plan is versioned, the volunteer must acknowledge the change, and a report made against an old plan is flagged.
- **Surplus handling:** items nobody wants stay with the volunteer, visibly. The coordinator can redirect them to another shelter or order a return.
- **Explainable redistribution advice:** a ranked list of shelters that could take the surplus, with a plain reason for each and a schematic route. It is advice only; the coordinator approves, and the server re-checks everything at that moment.
- **Supply table:** the coordinator's overview shows stock, open demand, items on the road, items volunteers are carrying and the surplus that needs a decision, all summed from live server state.
- **Closing is refused** until the delivery balances, with the reason shown ("12 blankets still with Asha").
- **Offline reporting:** a volunteer can count with no signal. The report is kept in the tab and sent exactly once when the connection returns.
- **Accountability report:** a coordinator can download a CSV of any delivery (quantities, every handover, disputes and recounts, the final reconciliation).
- A **guided demo** that plays the whole recovery story against the real API in about two minutes, with side-by-side views.

What it does **not** have: real sign-in, organisations, configurable shelters or stock, push notifications, or generative AI.
See [Honest limitations](#honest-limitations).

## The 20, 8, 12 recovery

1. Asha claims 20 blankets for Shelter A. 20 are *reserved*; nothing has moved.
2. The coordinator and Asha each count 20 at pickup. The counts match, so the stock moves: 20 are now with Asha.
3. Shelter A lowers its request to 8. Asha's instructions change to "Deliver 8; keep the other 12 with you until the coordinator decides". She taps Got it.
4. At the shelter, Asha reports 10 and the shelter reports 8. That is a **dispute**: no stock moves, and both counts are shown to both sides.
5. Asha recounts and corrects to 8. The counts now agree, so 8 are delivered and **12 remain visibly with Asha**.
6. The coordinator tries to close. The ledger **refuses**: "12 blankets still with Asha".
7. The coordinator reads the advice (Shelter B can take all 12), approves the redirect, Asha confirms the new plan and both sides count 12.
8. The delivery closes. Claimed 20 = delivered 20. Total stock is unchanged.

Every step above is run against the real deployed API by the guided demo and by the browser tests described in the
[test report](TEST_REPORT.md).

## Screenshots

Taken from the hosted application. The coordinator layouts after the final layout fix were taken from the same code running
locally against the same real API, because those changes were not on the hosted site yet. All data is fictional.

| | |
|---|---|
| ![Volunteer, plan changed](docs/images/volunteer-plan-changed-mobile.png) | ![Coordinator, 12 left to place](docs/images/coordinator-recovery.png) |
| Volunteer on a phone: the plan changed, 12 stay with her. | Coordinator: why it cannot close, the advice and the route schematic. |
| ![Shelter dispute](docs/images/shelter-dispute.png) | ![Closed delivery](docs/images/coordinator-closed.png) |
| Shelter: both counts, the difference, and that nothing moved. | The closed delivery and the report download. |
| ![Guided demo](docs/images/guided-demo.png) | ![Guided demo dispute](docs/images/guided-dispute.png) |
| The guided demo, redistribution step. | The guided demo, dispute step. |

The route schematic uses **invented demo coordinates**, and distances are straight lines on that map. They are not road
distances or GPS positions, and the screen says so.

## Architecture

```mermaid
flowchart LR
  B["Browser<br/>React + Vite<br/>(offline outbox in sessionStorage)"]
  A["AWS Amplify Hosting<br/>static site, builds from GitHub"]
  G["API Gateway<br/>HTTP API<br/>CORS + throttling"]
  L["Lambda: blanket-run-api<br/>Node 24"]
  D[("DynamoDB<br/>one table, on-demand")]
  C["CloudWatch Logs"]
  B -- "loads the app" --> A
  B -- "HTTPS + bearer token<br/>+ Idempotency-Key" --> G
  G --> L
  L -- "transactions" --> D
  L --> C
```

Seven AWS pieces are involved, all in `ap-south-1` (Mumbai): **Amplify Hosting** (the website), **API Gateway** (the HTTP
API), **Lambda** (the code), **DynamoDB** (the data), **CloudWatch Logs** (logs, kept 7 days), **CloudFormation / SAM**
(the infrastructure as code) and **IAM** (a pre-created, narrow execution role). A second small function serves `GET /health`.
Diagrams for the request flow, the data model, concurrency, the handover lifecycle, the offline queue, the ranking and the
CI/CD pipeline are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

```mermaid
flowchart TB
  subgraph FE["frontend/ (React)"]
    UI["pages + components"] --> CL["lib/api.js, retry.js<br/>retry client"]
    UI --> OB["lib/outbox.js, sync.js<br/>offline queue"]
    UI --> AD["lib/redistribute.js<br/>ranking (pure)"]
    UI --> RP["lib/report.js<br/>CSV report (pure)"]
  end
  subgraph BE["backend/src"]
    AP["api/ : routes, auth, validation,<br/>role-filtered views"] --> ST["store/ : load, apply, save,<br/>idempotency, retries"]
    ST --> RU["rules/ : pure business rules,<br/>invariants"]
  end
  CL --> AP
```

The business rules are **pure functions** with no AWS code. That is why they can be tested heavily without a database, and
why the storage layer can be small and strict.

## How the hard parts work

### Two people claim the same items (concurrency)

Every stock, request, run and handover record carries a version number. A command reads the records it depends on, applies the
rules in memory, and writes the result with one DynamoDB `TransactWriteItems`. Each write is conditional on the version it
read, **and so is every record it only read** (for example the shelter's request when a delivery is checked against it). If
anyone changed any of them in the meantime, the whole transaction is cancelled, nothing is written, and the store re-reads and
tries again (at most 5 attempts). The loser gets a clear refusal such as `NEED_TOO_LOW`. Records that were checked and found
*absent* are protected too, so a record created in the gap cannot slip past.

### The same request arriving twice (idempotency)

Every change carries an `Idempotency-Key`. The key, a hash of the payload and the answer are saved as a `REQ#` record **in the
same transaction** as the business change, so either both exist or neither does. A retry with the same key returns the first
answer (`replayed: true`) and does nothing; the same key with a different payload is rejected (422). We store our own record
instead of relying on DynamoDB's built-in client token, which only lasts 10 minutes. The tests replay a request after 11
minutes. A claim's run id is derived from the session, actor and key, so a retry cannot create a second run. The key is scoped
to the actor, so one person cannot replay another's.

### Independent counts

At a handover both sides report a number. Stock moves only when the two numbers are equal. If they differ the handover is
**disputed** and nothing moves; either side may correct their own number any time before the handover is confirmed. The server
**hides a lone count** from everyone except its author, so neither side can simply copy the other's number. Both are revealed
once both have reported. A confirmed handover cannot be changed. (A leak of the lone count was a real bug we found by testing
against the deployed API and fixed; see the test report.)

### Changing plans while on the road

Each run has an instruction version that goes up when a request changes or a redirect is made. The volunteer's "Got it"
records the version she saw. A count reported against an older version is stored but flagged stale. The volunteer's screen is
computed from live state: "Deliver 8", "keep 12", never from a stored sentence.

### Offline reporting

A count is saved in the tab's `sessionStorage` with its idempotency key, the instruction version and the time it was made,
scoped to the demo session and the person. The queue sends one at a time with bounded exponential backoff and jitter, and
sends again when the connection returns or when the person presses Retry. A permanent refusal or an expired session stays
visible as **Failed**; nothing is silently dropped, and stock is never shown as delivered before the server confirms. **Limit:**
reports survive a reload, but not closing the tab, and the page cannot load with no connection. Tokens stay in
`sessionStorage` on purpose, not `localStorage`.

### Redistribution advice

When items are left over, `frontend/src/lib/redistribute.js` filters the other shelters to those that want the same item and can
take **all** of the load, then ranks them: **nearest first** (straight line on the demo map, from the last confirmed handover), then **closest
fit** (least left over), then request id (so ties are deterministic). Each suggestion lists its reasons, and shelters that
were excluded say why. With no eligible shelter it offers the existing return order. Time is O(n log n) for n requests. It is a
plain rule, **not AI**. The advice reserves nothing; on approval the existing transactional redirect re-validates stock,
demand and run state at that moment. Urgency is not used, because the data model has no urgency field and we do not invent one.

## Verified engineering evidence

Everything is in [TEST_REPORT.md](TEST_REPORT.md), including the failures. Headlines, with what each does and does not prove:

| Evidence | Result |
|---|---|
| Backend unit and property tests (rules, store, API; in-memory DynamoDB fake) | 275 pass |
| Frontend tests (retry client, outbox, ranking, report, supply table, guide) | 160 pass |
| Property-based tests (fast-check) over random command sequences | Invariants hold; deliberate bugs were caught |
| Real AWS, concurrent claims (up to about 10 writers at once) | Never more than allowed was reserved; no lost or created items; duplicates and a late retry created no second run |
| Real AWS, hosted site in headless Edge | Guided demo, both journeys, disputes and recounts, offline replay, redistribution and return, all passing |
| Real AWS, after the authorization fix: the original unauthorized request, the recovery journey by API, the guided demo and both UI journeys | 403 on the attack and nothing changed; 32 of 32 API checks; guide 174 of 174; journeys 39 of 39 |
| Real AWS, hosted site in headless Chrome | A scan of every workspace screen at desktop and phone width: no contrast, naming, overflow or console problems (not every workflow) |
| `npm audit` (backend and frontend) | 0 known vulnerabilities |

**What this is not:** it is not 100 truly simultaneous database clients. This AWS account's Lambda concurrency is about 10
(inferred), so 100 requests were sent in waves and the throttled ones were re-sent with the same keys. Safety held; the cost
was throughput (some requests answered 503 or 429 until retried). The tests also do not cover real phones, other browsers,
screen readers, sustained load, or the 24-hour token expiry on the real system.

## Run it locally

You need **Node 24**. Building the frontend needs a machine that allows the Rolldown native module (on a Windows machine with
Smart App Control, build under WSL or Linux).

```bash
git clone <this repository> && cd blanket-run

# backend: install and test (no AWS needed)
cd backend && npm ci && npm test

# frontend: install, test, build
cd ../frontend && npm ci && npm test && npm run build
```

To run the frontend against a deployed API, copy `frontend/.env.example` to `frontend/.env.local`, set `VITE_API_URL` to your
API URL, then `npm run dev` and open http://localhost:5173. The API's CORS must list that origin. There is no offline-mock
mode yet.

## Deploy

Frontend: Amplify builds on every push to `main` using [amplify.yml](amplify.yml); set `VITE_API_URL` in Amplify's
environment variables. Backend: AWS SAM, by hand, with a reviewed change set.

```bash
cd backend
sam validate --lint
sam build
sam deploy --no-execute-changeset   # review the change set, then execute it
```

Details, the IAM role the template expects, and why CI does not deploy: [docs/CI-CD.md](docs/CI-CD.md). The stack is one
DynamoDB table (on-demand), two Lambda functions, one HTTP API, two log groups and permissions. Nothing in it charges while
nobody uses it. Expected cost for this project is small, but check your own billing page.

## Security

Summary: random 256-bit demo tokens (only SHA-256 hashes stored, 24-hour expiry), role and ownership checks on the server,
sessions isolated by partition key, idempotency, input validation, API throttling and a daily cap on demo sessions, a
least-privilege Lambda role, CORS with exact origins, and CSV formula-injection protection. Full detail and the known gaps:
[docs/SECURITY.md](docs/SECURITY.md).

## Honest limitations

Read these before comparing this to a real product.

- **Demo identity only.** A link proves a *role*, not a *person*. Anyone holding a link has that role. There are no accounts, no organisations and no sign-in. The data is fictional.
- **Fixed scenario.** Two collection centres, two shelters, two volunteers and the stock are seeded. Shelters, centres and stock are not configurable yet.
- **Lambda concurrency about 10** in this account, so bursts get 429/503 and clients must retry. A quota increase would help; it was not requested.
- **Demo cap:** 300 demo sessions per day for everyone combined. Anyone could use them up; the cap resets at the UTC date change (05:30 IST). See [docs/SECURITY.md](docs/SECURITY.md).
- **Offline:** reports survive a reload in the same tab, not a closed tab; no offline page loading and no background sync.
- **Scaling:** one DynamoDB partition per session, read whole on every command. Fine for a demo; a large organisation would need a different access pattern.
- **Distances** are straight lines between invented coordinates.
- **No generative AI** is used by the application. An Amazon Bedrock coordinator assistant was investigated and **not built**: a manual test of Amazon Nova Micro from the Bedrock workbench in N. Virginia failed with "400: Operation not allowed" on this account, and the developer user cannot list models in the deployment region. The account was not upgraded and no external AI service was substituted. The redistribution advice and the coordinator's attention list are deterministic rules.
- **Not tested:** real phones, Firefox and Safari (Edge and Chrome were tested, both headless), screen readers, sustained load, real token expiry and TTL deletion.
- **Security finding, fixed:** an independent audit (19 December) found that a shelter could open a delivery handover on another shelter's run. It is fixed, covered by 15 regression tests, deployed, and the original request now returns 403 on the live API. Details: [docs/SECURITY.md](docs/SECURITY.md). Four security response headers (HSTS, nosniff, frame denial, referrer policy) are set through `customHttp.yml` and were verified on the live site; there is no Content-Security-Policy.
- It has been used only by the author and by automated tests. There are no users, partners or adoption.

## Roadmap

Not built, in rough order of value: real sign-in and organisation membership; configurable centres, shelters and stock;
shelter-declared urgency in the ranking; an AI coordinator assistant that explains live state (read-only, validated against
the server data, never changing stock; blocked for now by the Bedrock restriction above); an offline queue that survives closing the tab; real geography and road distances;
splitting surplus across several destinations.

## AI development disclosure

This project was built with substantial help from AI tools. **ChatGPT** was used for early planning and the problem
breakdown. **Claude (Claude Code)** was used throughout implementation: writing and refactoring code and tests, running
checks, debugging and drafting documentation. The author reviewed the design decisions, ran all Git operations and approved
every AWS change (each infrastructure update was reviewed as a CloudFormation change set before it ran). The application
itself calls no AI service.

## Credits

- Fonts: Archivo and Public Sans, loaded from Google Fonts (SIL Open Font License), with system fallbacks.
- Illustrations and icons were drawn for this project; no photographs or third-party artwork are used.
- Libraries: React, Vite, the AWS SDK for DynamoDB, Vitest and fast-check.
- Built on AWS Amplify, API Gateway, Lambda, DynamoDB, CloudWatch and SAM.

## Contributing and licence

See [CONTRIBUTING.md](CONTRIBUTING.md). Released under the [MIT Licence](LICENSE).
