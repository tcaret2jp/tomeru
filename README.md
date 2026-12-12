# Marginalia

Self-hosted Kindle highlights → Notion, running on a Raspberry Pi.

- `pi/` — the service on the Pi: imports highlights from Kindle, writes them to Notion, and serves a small API to the tailnet.
- `web-app/` — the mobile-first web app (Vite + Preact), deployed to Vercel.
- `shared/` — TypeScript types shared by both (no runtime code).
- `mock/` — the design mocks the web app follows.

## Develop

```bash
npm install
npm run build
npm test
```

Node.js 20.19 or later.

Personal values (tailnet URL, Tailscale login, Notion database IDs) and secrets never go in this repository. [docs/configuration.md](docs/configuration.md) lists where they live on the Pi.

## Deploy the web app (Vercel)

- Root Directory: `web-app`, with "Include files outside the root directory" on (it imports types from `shared/`).
- Install Command: `npm install` (run from the repository root by Vercel for workspaces).
- Build Command: `npm run build`, Output Directory: `dist`.
