# Navigation latency bench: Zero vs prefetching

Measures how fast a thread opens after a click, and how changes propagate, for
the same chat UI and dataset under five network conditions. It answers: how much
of Rift's "instant navigation" comes from Zero, and how much would a plain
fetch + heavy prefetch setup keep?

## What is compared

| Mode | Data layer |
|---|---|
| `zero` | Zero 1.3, wired like Rift: sidebar query held with `ttl: 'none'`, `z.preload(messages.byThread)` on row hover, no route loaders. |
| `zero-eager` | `zero` plus preloading every sidebar thread's messages once the list arrives. |
| `fetch` | TanStack Router loaders + TanStack Query, no preloading, non-optimistic rename. The plain SPA baseline. |
| `hover` | `defaultPreload: 'intent'` (loader runs on hover/focus after 50 ms), 5 min cache, optimistic rename. |
| `eager` | `hover` plus background prefetch of all 100 sidebar threads (6 at a time), IndexedDB-persisted query cache, 10 s poll of the sidebar list. |

All modes render the same components (`src/client/ui.tsx`). The Zero modes ship
the Zero bundle (199 KB gzip), and the others ship the Query bundle (101 KB gzip).

## Findings (run of 2026-12-02)

90 sessions (3 timed out on 3G); full numbers are in `results/summary.md`, and
charts are in `results/report.html`.

- **What makes navigation feel instant is having the data before the click,
  not Zero itself.** After a hover of 150 ms or more, Zero and TanStack Router's
  `defaultPreload: 'intent'` both open a thread in about 15 ms up to 80 ms RTT.
  Prefetching every sidebar thread makes 94–100% of first visits feel instant
  (under 100 ms) on every profile, with Zero or without.
- **Clicking without hovering first, Zero is slower than plain fetch:** 127 vs
  100 ms at 80 ms RTT, 229 vs 188 ms on 4G and 671 vs 464 ms on 3G. Each
  un-preloaded query goes browser → zero-cache → `/api/zero/query` → hydrate →
  poke.
- **Cold starts cost Zero about 150 ms (80 ms RTT) to 1.3 s (3G)**, in both the
  first sidebar paint and a deep link in a fresh browser. The bundle is twice
  the size and the WebSocket has to connect before any data arrives.
- **Revisits are identical everywhere** (about 15 ms, 30 ms with 4× CPU throttle).
- **Live updates are where Zero wins:** another device sees a rename in 119 ms at
  80 ms RTT (472 ms on 3G). With a 10 s poll it takes about 8.6 s, and without
  polling it never shows up.
- **Zero over slow links needs `ZERO_WEBSOCKET_COMPRESSION=true`.** It is off by
  default, so frames go uncompressed. With eager preloading, the single
  WebSocket then blocks everything queued behind it:

  | Zero eager preloading | Compression off | Compression on |
  |---|---|---|
  | 4G, slowest 5% of no-hover clicks | 1.8 s | 81 ms |
  | 3G, remote rename visible | 18.4 s | 2.6 s |

  Compression also takes 3G no-hover clicks from 671 to 494 ms.
- **Production zero-cache drains itself after 20 s without `/keepalive` probes,**
  so it has to sit behind a health-checking load balancer.

## Setup

```
browser ─► Toxiproxy ─► Caddy (TLS, HTTP/2) ─► Bun app server ─► Postgres 18
                                      └──────► zero-cache ──────┘
```

- **Latency** is injected by Toxiproxy outside TLS, so TLS handshakes, HTTP/2
  requests and the Zero WebSocket all pay it. RTT is split evenly between the two
  directions, with jitter. The 4G and 3G profiles also cap bandwidth, and Chrome
  throttles the CPU 4×.
- **The server side is colocated** with no injected latency (zero-cache ↔ API ↔
  Postgres), as in a single-region deployment.
- **Data:** 300 threads (the sidebar shows 100) and 6,680 messages, about 10 MB of
  text, deterministic (`src/seed.ts`).
- **No auth on either path.** Rift's Zero endpoints and REST endpoints would both
  look up a session first.

Each session runs in a fresh Chromium and records:

1. Cold load until sidebar rows are visible.
2. A 2 s settle.
3. 24 first visits, cycling hover dwell 0 / 150 / 400 ms before the click.
4. 8 revisits.
5. A rename, timed until it shows in the same tab.
6. A rename, timed until it shows in a second browser (20 s cap).
7. A reload of an opened thread.
8. A deep link to an unopened thread from a new browser profile.

A navigation is timed from the click (capture phase) to the first animation
frame after that thread's messages are in the DOM. Mode order is shuffled per
repetition.

## Run

```bash
cd bench/nav-latency
bun install
(cd node_modules/@rocicorp/zero-sqlite3 && npm run install)   # native binary for zero-cache
bun run infra:up && bun run seed && bun run build:client
bun run bench -- --reps 3 --navs 24                            # all modes × all profiles (~1 h)
BENCH_ZERO_COMPRESSION=1 bun run bench -- --modes zero,zero-eager --profiles continental,mobile-4g,poor-3g --reps 3
bun run report results/raw/<main>.json [results/raw/<compressed>.json]
bun run infra:down
```

`--modes`, `--profiles`, `--reps` and `--navs` narrow a run. Outputs land in
`results/` (`report.html`, `summary.md`, `summary.json`).

## Known limits

- **Toxiproxy accepts TCP locally**, so the TCP handshake itself costs no RTT.
  TLS and everything after it does. Real cold connections pay about one extra RTT.
- **Single user and single region.** It doesn't model zero-cache under load, CVR
  flushes to a remote Postgres, or a far-away API ↔ DB hop.
- **Rendering is plain text** (no markdown or Shiki), so render cost is the same
  everywhere and smaller than in Rift.
- **Pointer movement:** Playwright moves the pointer straight to the target row,
  so there are no "accidental" hover preloads from sweeping over other rows.
  Real users get a few more of those, which helps the hover modes.
- **WebSocket bytes** come from CDP and are the uncompressed payload. Whether
  permessage-deflate was negotiated is recorded per session (`wsExtensions`).
