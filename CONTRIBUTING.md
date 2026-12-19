# Contributing to Blanket Run

Thank you for looking. This is a hackathon prototype, so the most useful contributions are bug reports, tests that expose a
real gap, and small, well-explained fixes.

## Ground rules

- **The business rules are the product.** Anything that moves stock must go through `backend/src/rules/` and keep the
  invariants in `invariants.js` true (items are never created or lost; a delivery cannot close until it balances). Do not
  add a shortcut that bypasses them, and do not weaken a version condition in the store to make a feature easier.
- **Rules stay pure.** No AWS, clock or random calls inside `rules/`. The API and store pass those in.
- **Tell the truth in docs.** Do not add claims about users, adoption or performance that were not measured. Record
  failures in [TEST_REPORT.md](TEST_REPORT.md) as well as passes.
- **No secrets.** Never commit tokens, keys, account ids or `.env.local`. Use `.env.example` for placeholders.

## Setup

Node 24. From the repository root:

```bash
cd backend  && npm ci && npm test
cd ../frontend && npm ci && npm test && npm run build
```

Building the frontend needs the Rolldown native module. On Windows with Smart App Control, build under WSL or Linux.
The backend tests use an in-memory fake of DynamoDB, so they need no AWS account.

## Workflow

1. Branch from `main` (`feat/...`, `fix/...`).
2. Write or update a test first when you change behaviour. A test you cannot make fail is not evidence: try breaking the
   code on purpose and check the test notices.
3. Run both test suites and the frontend build.
4. Open a pull request. CI (GitHub Actions) runs the backend tests, the frontend tests and build, and `sam validate --lint`.
   It never deploys and has no AWS credentials.
5. After review and merge to `main`, Amplify rebuilds the frontend automatically. Backend changes are deployed by the
   maintainer with `sam deploy` after reviewing the CloudFormation change set. See [docs/CI-CD.md](docs/CI-CD.md).

## Style

Plain JavaScript (ES modules), plain CSS with the tokens in `frontend/src/styles/tokens.css`. Keep the light blue and white
look; amber is only for things that need action, green for confirmed, red for disputes and errors. Keep new dependencies to
a minimum and say why in the pull request.

## Reporting a security problem

See [docs/SECURITY.md](docs/SECURITY.md). Please do not post exploit details in a public issue.
