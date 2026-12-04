<h1 align="center">Rift</h1>
<p align="center">High-performance AI chat infrastructure built for teams.</p>

<p align="center">
  <a href="https://rift.mx"><strong>Website</strong></a> ·
  <a href="#self-hosting"><strong>Deploy on Railway</strong></a> ·
  <a href="#self-hosting"><strong>Self-hosting</strong></a> ·
  <a href="./DEVELOPMENT.md"><strong>Local Development</strong></a>
</p>

## Introduction

Rift is a Bun + TanStack platform designed to make AI chat feel instant.

The core product goal is simple: maximize responsiveness and quality-of-life while preserving native provider behavior and enterprise-grade workspace controls.

Rift is built around TanStack Start, Rocicorp Zero for sync-first state and realtime updates, and the AI SDK for multi-provider support.

![Rift chat app screenshot](https://github.com/user-attachments/assets/3b5adbbd-06ef-4e8b-b6ae-7bafc5afdc61)

## Features

- Nested chat branches system with deterministic branch resolution and conflict handling

- BYOK controls (Bring Your Own Key) with organization-level enforcement
- Native provider tools routing and policy-aware tool gating
- ZDR (Zero Data Retention) compliance at provider level
- Team management via organizations, members, invitations, and role-based setting
- Resumable chat streams: each thread's generation runs in its own Cloudflare Durable Object, so reloads and other tabs pick up the live stream
- Sync-based architecture
- Organization-level model, tool, and compliance policy controls
- File uploads + markdown conversion pipeline supporting PDF, HTML/XML, Office, OpenDocument, CSV, and related document formats
- Vector retrieval pipeline (Qdrant) for attachment-aware RAG
- React Native mobile app currently in development (coming soon)

## Tech Stack

Rift is centered around this stack:

- [Bun](https://bun.sh/) - runtime, package management, and scripts
- [TanStack Start](https://tanstack.com/start) + [TanStack Router](https://tanstack.com/router) - full-stack React architecture
- [Rocicorp Zero](https://zero.rocicorp.dev/) - Sync-based data model and realtime cache layer
- [Effect](https://effect.website/) - For all the Backend Logic and Services
- [Vercel AI SDK](https://ai-sdk.dev/) - multi-provider AI primitives and streaming
- [Cloudflare Workers](https://developers.cloudflare.com/workers/) - deployment target (Durable Objects, Hyperdrive, R2, Workers AI)

Additional platform technologies:

- [TypeScript](https://www.typescriptlang.org/), [Vite](https://vitejs.dev/), [React 19](https://react.dev/), [Tailwind CSS v4](https://tailwindcss.com/)
- [Better Auth](https://www.better-auth.com/) for auth, organizations, invitations, and roles
- PostgreSQL (through Cloudflare Hyperdrive) for persistence; Durable Objects for chat generation and stream continuity
- Qdrant for vector search/RAG workflows
- Stripe + Resend for billing and email flows

## Self-Hosting

Rift runs as a single Cloudflare Worker (see
[ADR 0012](docs/adr/0012-cloudflare-platform.md)). Until Zero is replaced,
zero-cache still needs a host of its own.

1. Create the resources named in `apps/start/wrangler.jsonc`: a Hyperdrive
   config for your Postgres with query caching disabled
   (`wrangler hyperdrive create rift-db --connection-string=... --caching-disabled`), the `rift-uploads`
   R2 bucket, and set the `placement` region and `DURABLE_OBJECT_LOCATION_HINT`
   to match the database.
2. Set secrets with `wrangler secret put` (see `apps/start/.env.example`).
3. Run migrations against the database: `cd apps/start && bun run zero:migrate`.
4. Deploy: `cd apps/start && bun run deploy`.

The previous Railway template targets the old Bun server and no longer
matches this branch.

## Repository Overview

This repository is a Bun + Turborepo monorepo.

- `apps/start/` - Primary Rift web app (TanStack Start + Vite)
- `packages/ui/` - Shared UI components
- `packages/utils/` - Shared utilities
- `packages/chat-scroll/` - Chat scrolling primitives
- `packages/tailwind-config/` - Shared Tailwind configuration
- `workers/markdown-converter/` - File-to-markdown Cloudflare Worker
- `reference/` - Upstream/reference snapshots (not active app code)

## Local Development

For detailed setup instructions, see **[DEVELOPMENT.md](./DEVELOPMENT.md)**.

### Setting up the Markdown Converter Worker (Required for file attachments)

Rift uses a Cloudflare Worker to convert uploaded files (PDFs, documents, etc.) to markdown. To set it up:

```bash
bun setup:markdown-worker
```

This interactive script will:

1. Check prerequisites (Node.js, wrangler CLI)
2. Authenticate with your Cloudflare account
3. Deploy the worker to Cloudflare
4. Generate and save a secure API token
5. Output the environment variables to add to your `.env` file

**Note:** You'll need a Cloudflare account. The worker runs on Cloudflare's free tier.

## Contributing

Contributions are welcome.

- Keep app-specific changes in `apps/*/src`
- Keep shared logic in `packages/*/src`
- Open an issue for bugs or feature proposals before large changes

## License

Rift is an open-core repository. The core technology is fully open source
under the GNU Affero General Public License v3.0 (AGPL-3.0), and the
enterprise surface under `apps/start/src/routes/(ee)` and `apps/start/src/ee`
is covered by a separate commercial license.

See [LICENSE](./LICENSE) for the AGPL terms and
[apps/start/src/ee/LICENSE.md](./apps/start/src/ee/LICENSE.md) for the
enterprise license.
