# Architecture

Everything below describes what is actually built. Where something is not built, it says so. The short overview is in the
[README](../README.md).

## 1. System

```mermaid
flowchart LR
  subgraph Client
    B["React app (Vite build)<br/>retry client + offline outbox"]
  end
  subgraph AWS["AWS, ap-south-1"]
    AM["Amplify Hosting<br/>serves the static build"]
    GW["API Gateway HTTP API<br/>CORS, throttling"]
    LA["Lambda blanket-run-api<br/>(256 MB, 10 s)"]
    LH["Lambda blanket-run-health"]
    DB[("DynamoDB<br/>single table, on-demand, TTL")]
    CW["CloudWatch Logs<br/>7-day retention"]
  end
  GH["GitHub"] -- "push to main" --> AM
  B -- "page load" --> AM
  B -- "/state, /runs, ..." --> GW
  GW --> LA --> DB
  GW -- "GET /health" --> LH --> DB
  LA --> CW
```

- **Amplify Hosting** builds `frontend/` from GitHub on every push to `main` (`amplify.yml`) and serves the result.
- **API Gateway (HTTP API)** exposes 10 routes plus `/health`, applies CORS for exactly two origins, and throttles
  (10 requests per second, burst 20; `POST /sessions` is 1 per second, burst 3).
- **Lambda** runs the API. Node 24, arm64. It uses a pre-created, narrow execution role.
- **DynamoDB** holds everything in one on-demand table with a TTL attribute so demo data expires.
- **SAM / CloudFormation** define all of it in `backend/template.yaml`.

## 2. Request flow

```mermaid
sequenceDiagram
  participant U as Browser
  participant G as API Gateway
  participant L as Lambda (api/app.js)
  participant S as store/execute.js
  participant R as rules/*
  participant D as DynamoDB
  U->>G: PUT /runs/{id}/handovers/{no}/report<br/>Bearer token, Idempotency-Key
  G->>L: event
  L->>L: size check, parse, validate shape
  L->>D: read token hash -> session, role, subject
  L->>L: role and ownership check (403 if not allowed)
  L->>S: execute(command)
  loop at most 5 attempts
    S->>D: consistent read of the session's items
    S->>S: REQ# record exists? replay it
    S->>R: apply(state, command)
    R-->>S: ok(new state) / refusal / no-op
    S->>S: re-check invariants
    S->>D: TransactWriteItems (version conditions + REQ# record)
    alt cancelled by a conflict
      S->>S: re-read and retry
    end
  end
  S-->>L: result
  L-->>U: role-filtered JSON (a lone count is hidden)
```

## 3. Data model (one table)

`PK = SESSION#<sessionId>` for everything in a demo session. Reading a whole session is one `Query`.

| SK | Item | Notes |
|---|---|---|
| `META` | centres, shelters, volunteers, expiry | `expiresAt` is the TTL attribute |
| `STOCK#<point>#<item>` | received, available, reserved, carried, delivered | version-checked |
| `NEED#<id>` | a shelter's request: requested, delivered, incoming, openNeed | version-checked |
| `RUN#<id>` | a claimed delivery: counts, state, instructionVersion, ackedVersion | version-checked |
| `HANDOVER#<run>#<no>` | two reports, status, history | version-checked |
| `REQ#<actor>#<requestId>` | idempotency record: payload hash, stored answer | written in the same transaction |

Tokens and the per-day session counter are separate items (hashes only, no raw tokens). Access patterns: load a session;
write a set of items atomically; look up a token by hash; increment the daily counter.

Item states: stock moves `available -> reserved -> carried -> delivered` (and back to `available` on release or return);
a run is `CLAIMED -> CARRYING -> CLOSED` (or `CANCELLED`).

**Why one partition per session:** sessions can never see each other, a read is one query, and a transaction can span any
items of a session. **Cost:** a session is read whole on every command and its throughput is bounded by one partition. Fine
for a demo; a real organisation would need a different layout.

## 4. Two volunteers, one need (concurrency)

```mermaid
sequenceDiagram
  participant A as Volunteer A
  participant B as Volunteer B
  participant S as Store
  participant D as DynamoDB
  Note over D: stock S v7 available 40; need N v3 wants 20
  A->>S: claim 20
  B->>S: claim 20
  S->>D: read S v7, N v3 (both)
  S->>D: A: write S v8, N v4, run A, REQ (if S=v7, N=v3)
  S->>D: B: write S v8, N v4, run B, REQ (if S=v7, N=v3)
  D-->>S: A succeeds
  D-->>S: B cancelled (versions changed)
  S->>D: B re-reads S v8, N v4: need is now 0
  S-->>B: refused: NEED_TOO_LOW (nothing written but the stored refusal)
```

Every item the rule *read* is in the condition list, not only the items it changes, so a decision made from stale data
cannot be saved. Items checked and found absent get an "attribute does not exist" condition so a record inserted in the gap
is caught. After 5 cancelled attempts the store answers `CONFLICT_RETRY`; it did not occur in testing at about 10 writers.

## 5. Handover and delivery lifecycle

```mermaid
stateDiagram-v2
  [*] --> WAITING: first report
  WAITING --> WAITING: same side corrects its number
  WAITING --> CONFIRMED: second report equals the first
  WAITING --> DISPUTED: second report differs
  DISPUTED --> DISPUTED: a side corrects, still differs
  DISPUTED --> CONFIRMED: a correction makes them equal
  CONFIRMED --> [*]: immutable; stock moves exactly once
```

```mermaid
flowchart TD
  C["Claim: reserve qty"] --> P["PICKUP handover<br/>coordinator + volunteer"]
  P -->|"confirmed: reserved -> carried"| T["Carrying"]
  T --> D["DELIVERY handover<br/>volunteer + shelter"]
  D -->|"confirmed: carried -> delivered"| Q{"anything still<br/>carried or reserved?"}
  Q -- "no" --> X["Close allowed"]
  Q -- "yes" --> Y["Close refused<br/>NOT_ACCOUNTED"]
  Y --> R1["Redirect to another shelter"]
  Y --> R2["Order a return<br/>RETURN handover"]
  Y --> R3["Release reserved items"]
  R1 --> D
  R2 -->|"confirmed: carried -> available"| Q
  R3 --> Q
  N["Shelter changes request<br/>plan version +1"] -.-> T
```

The close rule is `claimed = delivered + returned + released` with nothing reserved or carried and no open handover. A
need change never moves stock; it raises the instruction version, and the volunteer must acknowledge it.

## 6. Independent counts and privacy

```mermaid
sequenceDiagram
  participant V as Volunteer
  participant Sh as Shelter
  participant API
  V->>API: report 10
  Note over API: stored as giverReport
  Sh->>API: GET /state
  API-->>Sh: giverReport = { qty: null, hidden: true }
  Sh->>API: report 8
  Note over API: both reported, 10 != 8 -> DISPUTED, no stock moved
  API-->>V: both counts visible: 10 and 8, difference 2
  API-->>Sh: both counts visible
  V->>API: correct to 8
  Note over API: 8 == 8 -> CONFIRMED, stock moves once
```

The filter is in `backend/src/api/views.js` and covers nested history. The coordinator does not see a lone delivery count
either (they are neither giver nor receiver of it).

## 7. Offline outbox

```mermaid
flowchart TD
  A["Volunteer taps Report"] --> B["Save in sessionStorage:<br/>payload, Idempotency-Key, seenVersion, reportedAt,<br/>scoped to session + person"]
  B --> C{"online?"}
  C -- "no" --> W["Show: Offline, N pending"]
  C -- "yes" --> S["Send (same key, same bytes)"]
  W -- "connection returns / Retry" --> S
  S -- "2xx or replayed" --> OK["Synced; remove from queue"]
  S -- "network error, 429, 503" --> BK["Back off with jitter, bounded retries"] --> S
  S -- "409/4xx rule refusal" --> F["Failed: kept and shown; never dropped"]
  S -- "401 expired" --> E["Failed: session expired"]
```

Survives a reload in the same tab. Lost if the tab closes. Nothing is sent while the tab is closed. The page itself cannot
load offline. The key is created once per intention and reused on every retry; a *new* key is made only after the server
has answered, including after a refusal.

## 8. Redistribution advice

```mermaid
flowchart LR
  I["surplus qty carried<br/>+ run + all requests"] --> F1["other shelters,<br/>same item type"]
  F1 --> F2{"can take ALL qty?<br/>openNeed >= qty"}
  F2 -- "no" --> EX["excluded, with the reason shown"]
  F2 -- "yes" --> RK["rank: 1 nearest to last confirmed handover<br/>2 closest fit (least left over)<br/>3 request id"]
  RK --> OUT["suggestions with reasons<br/>+ route schematic"]
  F2 -- "none eligible" --> RET["offer the return order"]
  OUT --> AP["coordinator approves"] --> TX["server redirect transaction<br/>re-validates stock, demand, run"]
```

Pure function in `frontend/src/lib/redistribute.js`, O(n log n) for n requests. Coordinates are invented demo values and
distances are straight lines. Advice reserves nothing and can be stale; the server is the authority at approval time.
It does not use urgency (no such field exists) and it is not AI.

## 9. CI/CD

```mermaid
flowchart LR
  Dev["Developer branch"] --> PR["Pull request"]
  PR --> CI["GitHub Actions (checks only):<br/>backend tests · frontend tests + build · sam validate --lint"]
  CI --> Rev["Review"] --> M["Merge to main"]
  M --> Amp["Amplify builds frontend/ and publishes"]
  M -. "manual, by the maintainer" .-> SAM["sam build, sam deploy<br/>reviewed change set"]
```

CI has read-only repository permissions and no AWS credentials. Backend deploys are deliberately manual so each
infrastructure change is reviewed as a change set. See [CI-CD.md](CI-CD.md).

## 10. Trade-offs

| Decision | Why | Cost |
|---|---|---|
| Pure rules + thin store | Rules are testable without AWS; store stays small | Two layers to keep consistent (the in-memory fake must behave like DynamoDB; checked against real AWS) |
| Single table, one partition per session | Isolation, one-query reads, transactions over any item | Whole-session reads; per-partition throughput limit; 100-item transaction cap |
| Own idempotency record | Lasts beyond 10 minutes; stores refusals; payload hash catches key reuse | Extra item per change request |
| Version-check everything read | Stale decisions cannot be saved | More conflicts under contention (retries, bounded at 5) |
| Advice in the browser | Reuses the state the coordinator already has; no new endpoint | The server is still the authority; advice can be stale |
| `sessionStorage` for tokens and outbox | Smaller exposure than `localStorage` | Offline reports die with the tab |
| Manual backend deploys | Each infra change reviewed | Slower, not automated |
| No AI in the app | Rules are the authority; adding a model adds permissions, cost and failure modes | No natural-language assistant (proposal exists, not built) |
