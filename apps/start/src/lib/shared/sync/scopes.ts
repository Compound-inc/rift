/**
 * Sync scopes: the unit of change notification in Rift sync.
 *
 * A write to a synced table bumps the version of every scope it affects (see
 * the `rift_sync_trigger` Postgres trigger in
 * `zero/migrations/20261203_sync_scope_versions.sql`). A query declares the
 * scopes its result depends on; when one of them changes, clients holding that
 * query refetch it. Over-declaring costs a refetch, under-declaring means a
 * stale screen, so err on the side of listing a scope.
 *
 * Keep this file and the trigger in sync.
 */

export type SyncScope =
  | `user:${string}`
  | `org:${string}`
  | `billing:${string}`
  | `thread:${string}`
  | `project:${string}`

export type SyncScopeContext = {
  readonly userID: string
  readonly organizationId?: string
}

type Args = Record<string, unknown> | undefined

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined

const user = (ctx: SyncScopeContext): SyncScope => `user:${ctx.userID}`
const org = (id: string | undefined): SyncScope[] => (id ? [`org:${id}`] : [])
const billing = (id: string | undefined): SyncScope[] =>
  id ? [`billing:${id}`] : []
/**
 * Thread contents are visible only while the thread's project is visible,
 * which org membership changes can affect; watching the org covers that
 * (project changes themselves fan out to `thread:` in the trigger).
 */
const thread = (id: string | undefined, ctx?: SyncScopeContext): SyncScope[] =>
  id ? [`thread:${id}`, ...org(ctx?.organizationId)] : []
const project = (id: string | undefined): SyncScope[] =>
  id ? [`project:${id}`] : []

/**
 * Scopes per named query. Every query in `integrations/zero/queries.ts` must
 * appear here; `scopesForQuery` throws for unknown names so a new query cannot
 * silently skip live updates.
 */
const QUERY_SCOPES: Record<
  string,
  (args: Args, ctx: SyncScopeContext) => SyncScope[]
> = {
  'threads.archived': (_args, ctx) => [user(ctx)],
  'threads.historyPage': (_args, ctx) => [user(ctx)],
  'threads.byId': (args, ctx) => [user(ctx), ...thread(str(args?.threadId), ctx)],
  'compactions.byThread': (args, ctx) => thread(str(args?.threadId), ctx),
  'messages.byThread': (args, ctx) => thread(str(args?.threadId), ctx),

  'projects.list': (_args, ctx) => [user(ctx), ...org(ctx.organizationId)],
  'projects.byId': (args, ctx) => [
    ...project(str(args?.projectId)),
    ...org(ctx.organizationId),
  ],
  'projects.threadsPage': (args, ctx) => [
    user(ctx),
    ...project(str(args?.projectId)),
    ...org(ctx.organizationId),
  ],
  'projects.recentThreads': (args, ctx) => [
    user(ctx),
    ...project(str(args?.projectId)),
    ...org(ctx.organizationId),
  ],
  'projects.attachments': (args) => project(str(args?.projectId)),

  'skills.listPersonal': (_args, ctx) => [user(ctx)],
  'skills.listOrgShared': (_args, ctx) => org(ctx.organizationId),
  'skills.listForProject': (args, ctx) => [
    ...project(str(args?.projectId)),
    ...org(ctx.organizationId),
  ],
  'skills.overridesForProject': (args, ctx) => [
    ...project(str(args?.projectId)),
    ...org(ctx.organizationId),
  ],

  'documents.byThread': (args, ctx) => thread(str(args?.threadId), ctx),
  'documents.version': (args, ctx) => thread(str(args?.threadId), ctx),

  // Subscription, entitlement and usage rows move on every chat turn; they
  // have their own scope so they do not refetch the whole org's data.
  'orgBilling.currentSummary': (args) => billing(str(args?.organizationId)),
  'orgBilling.currentUsageSummary': (_args, ctx) => billing(ctx.organizationId),
  'orgKnowledge.list': (_args, ctx) => org(ctx.organizationId),
  'orgPolicy.current': (_args, ctx) => org(ctx.organizationId),
  'orgSettings.membersDirectory': (_args, ctx) => org(ctx.organizationId),
  'personalization.current': (_args, ctx) => [user(ctx)],
  'personalization.memory': (_args, ctx) => [user(ctx), ...org(ctx.organizationId)],
}

export function knownSyncQueryNames(): string[] {
  return Object.keys(QUERY_SCOPES)
}

export function scopesForQuery(
  name: string,
  args: unknown,
  ctx: SyncScopeContext,
): SyncScope[] {
  const resolve = QUERY_SCOPES[name]
  if (!resolve) throw new Error(`No sync scopes declared for query ${name}`)
  return [...new Set(resolve(args as Args, ctx))]
}
