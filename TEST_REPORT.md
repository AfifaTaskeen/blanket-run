# TEST_REPORT.md

Only real results are recorded here. Nothing is invented.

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

## Acceptance tests (from the plan)
Not yet run. They start from Chunk 1C onwards.
