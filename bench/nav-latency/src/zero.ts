/**
 * Zero schema, queries and mutators for the benchmark.
 *
 * This mirrors the subset of Rift's Zero setup that drives chat navigation:
 * - `threads.list` mirrors `queries.threads.historyPage` (first sidebar page,
 *   pinned first, newest first, limit 100).
 * - `messages.byThread` mirrors Rift's query including the `whereExists`
 *   ownership check on the parent thread, so zero-cache does the same join work.
 * - `threads.rename` mirrors Rift's rename mutator (read, ownership check, update).
 *
 * Both the browser bundle and the Bun server import this file.
 */
import {
  createBuilder,
  createSchema,
  defineMutator,
  defineMutatorsWithType,
  defineQueriesWithType,
  defineQuery,
  number,
  boolean,
  relationships,
  string,
  table,
} from '@rocicorp/zero'
import { z } from 'zod'

const thread = table('thread')
  .from('thread')
  .columns({
    id: string(),
    userId: string().from('user_id'),
    title: string(),
    pinned: boolean(),
    updatedAt: number().from('updated_at'),
  })
  .primaryKey('id')

const message = table('message')
  .from('message')
  .columns({
    id: string(),
    threadId: string().from('thread_id'),
    userId: string().from('user_id'),
    role: string(),
    content: string(),
    createdAt: number().from('created_at'),
  })
  .primaryKey('id')

const messageRelationships = relationships(message, ({ one }) => ({
  thread: one({
    sourceField: ['threadId'],
    destField: ['id'],
    destSchema: thread,
  }),
}))

export const schema = createSchema({
  tables: [thread, message],
  relationships: [messageRelationships],
})

export type Schema = typeof schema
export type ZeroContext = { userID: string }

declare module '@rocicorp/zero' {
  interface DefaultTypes {
    schema: Schema
    context: ZeroContext
  }
}

const zql = createBuilder(schema)

/** Same page size as Rift's `CHAT_SIDEBAR_PAGE_SIZE`. */
export const SIDEBAR_PAGE_SIZE = 100

export const queries = defineQueriesWithType<Schema>()({
  threads: {
    list: defineQuery(z.object({ limit: z.number().int().positive() }), ({ args, ctx }) =>
      zql.thread
        .where('userId', ctx.userID)
        .orderBy('pinned', 'desc')
        .orderBy('updatedAt', 'desc')
        .orderBy('id', 'desc')
        .limit(args.limit),
    ),
  },
  messages: {
    byThread: defineQuery(z.object({ threadId: z.string() }), ({ args, ctx }) =>
      zql.message
        .where('threadId', args.threadId)
        .where('userId', ctx.userID)
        .whereExists('thread', (t) => t.where('userId', ctx.userID))
        .orderBy('createdAt', 'asc'),
    ),
  },
})

export const mutators = defineMutatorsWithType<Schema>()({
  threads: {
    rename: defineMutator(
      z.object({ threadId: z.string(), title: z.string().min(1) }),
      async ({ tx, args, ctx }) => {
        const row = await tx.run(zql.thread.where('id', args.threadId).one())
        if (!row || row.userId !== ctx.userID) return
        await tx.mutate.thread.update({
          id: row.id,
          title: args.title,
          updatedAt: Date.now(),
        })
      },
    ),
  },
})

/** Zero's IndexedDB cache TTL for chat navigation, same as Rift's `CACHE_CHAT_NAV`. */
export const CACHE_CHAT_NAV = { ttl: 'none' } as const

/** The benchmark has a single signed-in user. */
export const BENCH_USER_ID = 'bench-user'
