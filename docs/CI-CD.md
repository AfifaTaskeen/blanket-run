# CI/CD: how a change gets from a laptop to the live site

Two separate mechanisms, deliberately not combined:

| Mechanism | What it does | Where it is defined |
|---|---|---|
| **GitHub Actions (CI)** | Checks every pull request and every push to `main`. Never deploys. Has no AWS credentials. | `.github/workflows/ci.yml` |
| **AWS Amplify Hosting (CD for the frontend)** | Builds the frontend on every push to `main` and publishes it. | `amplify.yml` and the Amplify app in the AWS console |
| **Manual `sam deploy` (CD for the backend)** | Updates the Lambda functions, API Gateway and DynamoDB table after a human reviews the CloudFormation change set. | `backend/template.yaml`, `backend/samconfig.toml` |

## The flow

1. **Change.** A developer branches from `main`, edits code and runs the tests locally (`npm test` in `backend/` and `frontend/`).
2. **Automated checks.** Opening a pull request runs three CI jobs in parallel on Ubuntu with Node 24:
   - *Backend tests:* `npm ci` from the lock file, then the full Vitest suite (rules, store, API, property tests). All AWS access is replaced by an in-memory fake.
   - *Frontend tests and build:* `npm ci`, the Node test runner, then `npm run build`.
   - *SAM template validation:* `sam validate --lint`, offline.
3. **Review.** A reviewer reads the diff and the CI result. Merging should require green checks (a branch-protection setting the repository owner turns on in GitHub; it is not stored in the repository).
4. **Merge to `main`.** The same CI jobs run again on the merge commit.
5. **Frontend deploy.** Amplify notices the push to `main`, runs `npm ci` and `npm run build` in `frontend/` (see `amplify.yml`) and publishes `dist/`. Amplify takes the API address from its own `VITE_API_URL` environment variable.
6. **Backend deploy (manual, on purpose).** Backend changes go live only when someone runs `sam build` and `sam deploy` with their own AWS login. `sam deploy` shows the CloudFormation change set first, and nothing runs until it is approved. CI does not do this, because that would need AWS credentials stored in GitHub.

## Why it is built this way

- CI and deployment are separate so a failing test can never be bypassed by a deploy, and CI needs no secrets.
- Amplify already builds and hosts the frontend. A second GitHub Actions deploy of the same site would race it, so there is none.
- Amplify builds even if CI fails, because the two systems do not talk to each other. Branch protection (step 3) is what keeps untested code off `main`.

## Known limits

- The CI workflow was checked by running its exact commands on a clean Linux copy (WSL). The workflow file itself has not yet run on GitHub, so its first run is the real test.
- Actions are pinned to major versions (`@v6`), not commit hashes.
- The runner's SAM CLI version may differ from the one used locally (1.175.0).
- There is no automated deploy of the backend and no automated test against the live AWS API. Those checks are run by hand and recorded in `TEST_REPORT.md`.
