# Rift sync replaces zero-cache

## Context

Rift used Rocicorp Zero: a zero-cache service replicated Postgres through
logical replication and pushed query results to each client's local replica.
That meant a separate always-on service, a replication slot, a Postgres role
with `REPLICATION`, and connection pools that a small PlanetScale node (25
connections) could not afford. The navigation benchmark showed instant
navigation comes from having data before the click, not from Zero itself;
Zero's unique value was live cross-client updates.

## Decision

Keep the ZQL query and mutator definitions in `integrations/zero/` as the
query language and permission layer. Replace the transport and the client.

### Server (`lib/backend/sync/`)

- `POST /api/sync/query` runs a batch of named queries with the caller's
  context, through Zero's `zeroNodePg` adapter (ZQL compiled to SQL), exactly
  as zero-cache's query endpoint applied them. Each result carries the scopes
  it depends on, their current versions and an HMAC grant per scope. A scope
  the caller may not watch (an org they left) is replaced by their own
  `user:` scope, which membership changes bump, so regaining access wakes the
  query.
- `POST /api/sync/mutate` runs one named mutator in a transaction and returns
  the scopes the transaction bumped. App errors come back as values with the
  same shape as Zero's `MutatorResultDetails`. Receipts in
  `sync_mutation_results`, keyed by (user, mutation id), make retries safe: a
  replay returns the first outcome and never re-runs after-commit work.
- Every request names the user and organization the client was built for.
  The server answers 409 when the session cookie now belongs to someone else,
  so work queued or retried across a sign-in or organization switch never runs
  as the new identity.
- Scope versions live in `sync_scope_versions`, bumped by row triggers on the
  21 synced tables (`zero/migrations/20261203_sync_scope_versions.sql`). Every
  write path is covered, including raw SQL, billing and Better Auth. Scopes
  are `user:`, `org:`, `billing:`, `thread:` and `project:`; `lib/shared/sync/scopes.ts`
  maps each query to its scopes and a test enforces full coverage.
- `SyncHub`, a single Durable Object, holds client WebSockets (hibernation
  API) and polls the watched scopes' versions every 1.5 s while anyone is
  connected. Subscriptions are leases that end when their grant expires;
  clients renew them by refetching. Mutations and chat writes call its
  `nudge()` RPC to poke immediately (mutations pass the committed versions, so
  no database read is needed). Pokes carry scope names and versions only;
  clients refetch through the HTTP endpoints and their permission checks.

### Client (`integrations/sync/`)

- `SyncClient` holds a server snapshot per query. Mutators run first against
  a client transaction that records writes as pending ops; views are snapshots
  with pending ops replayed and re-filtered, re-sorted and re-windowed by the
  query's own AST (`ast-eval.ts`). `EXISTS` subqueries evaluate to unknown,
  which passes.
- The client tracks the highest version it has heard of per scope (pokes,
  mutation results, query responses). A live query is refetched while its
  snapshot is behind that, or predates the last reconnect, until a fetch
  succeeds. Each query has at most one request in flight; changes meanwhile
  queue a single follow-up.
- A confirmed mutation carries the scope versions it committed at. A snapshot
  whose grants are at least that new already contains the write, so the ops
  stop applying to it; the write is dropped once every live query reading its
  tables has caught up, so nothing flickers. A rejected mutation drops its
  ops, which rolls the change back.
- If a mutator cannot run locally (it reads rows the client never loaded), it
  is still sent; `.client` then reports the server's verdict.
- Snapshots persist to IndexedDB per user and org, so reloads paint from disk
  and show the result as `unknown` until it is refetched.
- `useQuery` and `useZero().mutate/preload` keep Zero's call shapes and types,
  so components only changed imports. The sidebar uses `useSyncVirtualizer`
  (one live page query whose limit grows) instead of `zero-virtual`.

## Consequences

- There is no zero-cache, replication slot, `REPLICATION` role or cross-domain
  cookie setup; sync is same-origin with cookie auth.
- Live updates take one HTTP refetch: about 0.3–1.5 s on staging, versus
  Zero's push. The user's own changes are instant (optimistic).
- `@rocicorp/zero` remains a dependency for ZQL, the schema and the server
  adapter, but no Zero service or client runtime is used. Moving queries to
  plain SQL later is possible one query at a time.
- A reload still waits for the Better Auth session before the client starts
  (Zero did too). Starting from the last known identity would paint earlier.
- One SyncHub instance serves everyone; shard by user id if socket counts
  ever require it.
- Rolling out to production: run the migration (the triggers are additive),
  deploy, then retire zero-cache, its replication slot, its schemas and the
  `zero_data` publication.
