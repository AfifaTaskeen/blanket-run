# Blanket Run: "Still on the Scooter"

Built for **AWS Winter Hacks 2026**, problem statement *Blanket Run*: help a volunteer group turn
donated blankets and jackets into useful deliveries.

> A volunteer leaves with 20 blankets. On the way, the shelter's need drops to 8. Where do the other
> 12 go, and who knows they are still on the scooter?

**Core rule:** a delivery cannot be closed until every item is accounted for. Asking changes plans;
only a confirmed handover moves stock.

**Status:** early development (Chunk 1A, project setup). No application features yet.

## Planned architecture
React + Vite (AWS Amplify Hosting) -> API Gateway -> Lambda (Node.js) -> DynamoDB, with CloudWatch Logs
and AWS SAM for infrastructure.

## Run locally
Requires Node.js 24 or newer.

```powershell
# backend tests
cd backend
npm install
npm test

# frontend (dev server at http://localhost:5173)
cd ../frontend
npm install
npm run dev
```

Production build of the frontend: `npm run build` in `frontend/`.

## AI-assisted development disclosure
This project is built with AI assistance, as the hackathon allows:
- **Claude** (Anthropic) was used for research and planning, and **Claude Code** for implementation
  inside VS Code.
- **ChatGPT** (OpenAI) was also used as an AI assistant during development.
- The author reviews the code, runs the tests and decides what is committed. All Git operations
  (commits and pushes) are done by the author.

## Open-source libraries
React, Vite, `@vitejs/plugin-react`, Vitest. More will be credited here as they are added.

## Limitations
There is no evidence yet from real volunteer groups about how often this problem occurs. This is a
hackathon demo, not production software.
