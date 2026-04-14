#!/usr/bin/env bun
/**
 * Convex to Postgres Migration Script
 *
 * This script migrates threads and messages from local Convex DB dump to Postgres.
 * It uses the workos.json mapping file to translate user IDs.
 *
 * Usage:
 *   bun run scripts/migrate-convex.ts
 *
 * Requirements:
 *   - Convex DB dump in ../../Convex_DB/ (relative to apps/start)
 *   - workos.json mapping file in the same directory as this script
 *   - Better Auth configured and database migrated
 */

import { authPool } from '@/lib/backend/auth/infra/auth-pool'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { readFile } from 'node:fs/promises'

// ==============================================================================
// Configuration
// ==============================================================================

const THREADS_PER_BATCH = 200
const MESSAGES_PER_BATCH = 1000

// Paths are relative to apps/start directory
const CONVEX_DB_PATH = path.join(import.meta.dir, '..', '..', '..', 'Convex_DB')
const WORKOS_MAPPING_PATH = path.join(import.meta.dir, '..', 'workos.json')

// ==============================================================================
// Types
// ==============================================================================

interface WorkosMapping {
  timestamp: string
  users: Array<{
    workosId: string
    betterAuthId: string
    email: string
    name: string
    status: 'migrated' | 'skipped' | 'failed'
  }>
  organizations: Array<{
    workosId: string
    betterAuthId: string
    name: string
    slug: string
    status: 'migrated' | 'skipped' | 'failed'
  }>
  members: Array<{
    workosUserId: string
    workosOrgId: string
    betterAuthUserId: string
    betterAuthOrgId: string
    role: string
    status: 'migrated' | 'skipped' | 'failed'
  }>
}

interface MigrationStats {
  threads: { total: number; migrated: number; skipped: number; failed: number }
  messages: { total: number; migrated: number; skipped: number; failed: number }
}

// Convex document types (based on schema provided)
interface ConvexThread {
  _id: string
  _creationTime: number
  threadId: string
  title: string
  createdAt: number
  updatedAt: number
  lastMessageAt: number
  generationStatus: 'pending' | 'generation' | 'completed' | 'failed'
  visibility: 'visible' | 'archived'
  userSetTitle?: boolean
  userId: string
  model: string
  responseStyle?: 'regular' | 'learning' | 'technical' | 'concise' | null
  pinned: boolean
  shareId?: string | null
  shareStatus?: 'active' | 'revoked' | null
  sharedAt?: number | null
  allowAttachments?: boolean | null
  orgOnly?: boolean | null
  shareName?: boolean | null
  ownerOrgId?: string | null
  customInstructionId?: string | null
  reasoningEffort?: string | null
  modeId?: string | null
  branchParentPublicMessageId?: string | null
  branchParentThreadId?: string | null
}

interface ConvexMessage {
  _id: string
  _creationTime: number
  messageId: string
  threadId: string
  userId: string
  reasoning?: string | null
  content: string
  status:
    | 'waiting'
    | 'thinking'
    | 'streaming'
    | 'done'
    | 'error'
    | 'error.rejected'
    | 'deleted'
    | 'cancelled'
  updated_at?: number | null
  role: 'user' | 'assistant' | 'system'
  created_at: number
  serverError?: { message: string; type: string } | null
  model: string
  attachmentsIds?: string[]
  sources?: Array<{ sourceId: string; title?: string; url: string }> | null
  modelParams?: {
    temperature?: number
    topP?: number
    topK?: number
    reasoningEffort?: 'low' | 'medium' | 'high'
    includeSearch?: boolean
  } | null
  providerMetadata?: Record<string, unknown> | null
  branches?: string[] | null
}

// Postgres row types for insertion
interface ThreadRow {
  id: string
  thread_id: string
  title: string
  created_at: number
  updated_at: number
  last_message_at: number
  generation_status: string
  visibility: string
  user_set_title: boolean
  user_id: string
  model: string
  response_style: string | null
  pinned: boolean
  active_child_by_parent: Record<string, string>
  branch_version: number
  allow_attachments: boolean
  owner_org_id: string | null
  reasoning_effort: string | null
  mode_id: string | null
  disabled_tool_keys: string[]
  context_window_mode: string
  share_id: string | null
  share_status: string | null
  shared_at: number | null
  org_only: boolean
  share_name: boolean
  custom_instruction_id: string | null
}

interface MessageRow {
  id: string
  message_id: string
  thread_id: string
  user_id: string
  reasoning: string | null
  content: string
  status: string
  updated_at: number | null
  parent_message_id: string | null
  branch_index: number
  branch_anchor_message_id: string | null
  regen_source_message_id: string | null
  role: string
  created_at: number
  server_error: unknown | null
  model: string
  attachments_ids: string[]
  sources: Array<{ sourceId: string; title?: string; url: string }> | null
  model_params: unknown | null
  provider_metadata: unknown | null
  generation_metadata: unknown | null
  ai_cost: number | null
  public_cost: number | null
  used_byok: boolean | null
  input_tokens: number | null
  output_tokens: number | null
  total_tokens: number | null
  reasoning_tokens: number | null
  text_tokens: number | null
  cache_read_tokens: number | null
  cache_write_tokens: number | null
  no_cache_tokens: number | null
  billable_web_search_calls: number | null
}

// ==============================================================================
// Utility Functions
// ==============================================================================

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'string') {
    return error
  }
  if (error && typeof error === 'object') {
    const err = error as Record<string, unknown>
    if (err.message && typeof err.message === 'string') {
      return err.message
    }
    if (err.error && typeof err.error === 'string') {
      return err.error
    }
    if (err.code && typeof err.code === 'string') {
      return err.code
    }
    try {
      return JSON.stringify(error)
    } catch {
      return '[Object with circular references]'
    }
  }
  return String(error)
}

function logError(context: string, error: unknown): void {
  console.error(`  🔴 ${context}`)
  const message = getErrorMessage(error)
  console.error(`     Message: ${message}`)

  if (error instanceof Error && error.stack) {
    console.error(
      `     Stack: ${error.stack.split('\n').slice(0, 3).join('\n            ')}`,
    )
  }

  if (error && typeof error === 'object') {
    const err = error as Record<string, unknown>
    const details: Record<string, unknown> = {}
    for (const key of ['code', 'status', 'statusCode', 'data', 'body']) {
      if (key in err) {
        details[key] = err[key]
      }
    }
    if (Object.keys(details).length > 0) {
      console.error(`     Details:`, JSON.stringify(details, null, 2))
    }
  }
}

function chunk<T>(
  items: readonly T[],
  size: number,
): readonly (readonly T[])[] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

/**
 * Read JSONL file and parse each line as JSON
 */
async function readJsonlFile<T>(filePath: string): Promise<T[]> {
  const content = await readFile(filePath, 'utf-8')
  const lines = content.split('\n').filter((line) => line.trim() !== '')
  return lines.map((line) => JSON.parse(line))
}

// ==============================================================================
// Data Transformation
// ==============================================================================

function mapConvexMessageToPostgres(
  convexMessage: ConvexMessage,
  userIdMap: Map<string, string>,
  parentMessageId: string | null,
): MessageRow | null {
  // Map the userId from workos_id to betterAuthId
  const betterAuthUserId = userIdMap.get(convexMessage.userId)
  if (!betterAuthUserId) {
    return null
  }

  return {
    id: convexMessage._id,
    message_id: convexMessage.messageId,
    thread_id: convexMessage.threadId,
    user_id: betterAuthUserId,
    reasoning: convexMessage.reasoning ?? null,
    content: convexMessage.content,
    status: convexMessage.status,
    updated_at: convexMessage.updated_at
      ? Math.round(convexMessage.updated_at)
      : null,
    parent_message_id: parentMessageId,
    branch_index: 1,
    branch_anchor_message_id: null,
    regen_source_message_id: null,
    role: convexMessage.role,
    created_at: Math.round(convexMessage.created_at),
    server_error: convexMessage.serverError ?? null,
    model: convexMessage.model,
    attachments_ids: [],
    sources: convexMessage.sources ?? null,
    model_params: convexMessage.modelParams ?? null,
    provider_metadata: convexMessage.providerMetadata ?? null,
    generation_metadata: null,
    ai_cost: null,
    public_cost: null,
    used_byok: null,
    input_tokens: null,
    output_tokens: null,
    total_tokens: null,
    reasoning_tokens: null,
    text_tokens: null,
    cache_read_tokens: null,
    cache_write_tokens: null,
    no_cache_tokens: null,
    billable_web_search_calls: null,
  }
}

/**
 * Build parent-child relationships for messages within each thread.
 * Messages are sorted by created_at, and each message points to the previous one.
 * Returns the transformed messages and active_child_by_parent map for each thread.
 */
function buildMessageRelationships(
  convexMessages: ConvexMessage[],
  userIdMap: Map<string, string>,
): {
  messageRows: MessageRow[]
  threadActiveChildren: Map<string, Record<string, string>>
  stats: { migrated: number; skipped: number; failed: number }
} {
  const messageRows: MessageRow[] = []
  const threadActiveChildren = new Map<string, Record<string, string>>()
  const stats = { migrated: 0, skipped: 0, failed: 0 }

  // Group messages by thread_id
  const messagesByThread = new Map<string, ConvexMessage[]>()
  for (const msg of convexMessages) {
    const threadMsgs = messagesByThread.get(msg.threadId) ?? []
    threadMsgs.push(msg)
    messagesByThread.set(msg.threadId, threadMsgs)
  }

  // Process each thread's messages
  for (const [threadId, threadMessages] of messagesByThread) {
    // Sort by created_at to establish chronological order
    const sortedMessages = [...threadMessages].sort(
      (a, b) => a.created_at - b.created_at,
    )

    const activeChildByParent: Record<string, string> = {}
    let previousMessageId: string | null = null

    for (const convexMessage of sortedMessages) {
      try {
        const messageRow = mapConvexMessageToPostgres(
          convexMessage,
          userIdMap,
          previousMessageId,
        )
        if (!messageRow) {
          console.log(
            `  🟡 Skipping message - user not found in mapping: ${convexMessage.userId}`,
          )
          stats.skipped++
          continue
        }

        // Build active_child_by_parent chain
        if (previousMessageId) {
          activeChildByParent[previousMessageId] = convexMessage.messageId
        }

        messageRows.push(messageRow)
        previousMessageId = convexMessage.messageId
        stats.migrated++
      } catch (error) {
        logError(`Failed to transform message ${convexMessage._id}`, error)
        stats.failed++
      }
    }

    // Store the active_child_by_parent map for this thread
    if (Object.keys(activeChildByParent).length > 0) {
      threadActiveChildren.set(threadId, activeChildByParent)
    }
  }

  return { messageRows, threadActiveChildren, stats }
}

// ==============================================================================
// Database Insertion
// ==============================================================================

async function insertThreads(
  pool: typeof authPool,
  rows: readonly ThreadRow[],
): Promise<void> {
  for (const rowsChunk of chunk(rows, THREADS_PER_BATCH)) {
    await pool.query(
      `
        INSERT INTO threads (
          id, thread_id, title, created_at, updated_at, last_message_at,
          generation_status, visibility, user_set_title, user_id, model,
          response_style, pinned, active_child_by_parent, branch_version,
          allow_attachments, owner_org_id, reasoning_effort, mode_id,
          disabled_tool_keys, context_window_mode, share_id, share_status,
          shared_at, org_only, share_name, custom_instruction_id
        )
        SELECT
          x.id, x.thread_id, x.title, x.created_at, x.updated_at, x.last_message_at,
          x.generation_status, x.visibility, x.user_set_title, x.user_id, x.model,
          x.response_style, x.pinned, x.active_child_by_parent, x.branch_version,
          x.allow_attachments, x.owner_org_id, x.reasoning_effort, x.mode_id,
          x.disabled_tool_keys, x.context_window_mode, x.share_id, x.share_status,
          x.shared_at, x.org_only, x.share_name, x.custom_instruction_id
        FROM jsonb_to_recordset($1::jsonb) AS x(
          id text, thread_id text, title text, created_at bigint, updated_at bigint,
          last_message_at bigint, generation_status text, visibility text,
          user_set_title boolean, user_id text, model text, response_style text,
          pinned boolean, active_child_by_parent jsonb, branch_version bigint,
          allow_attachments boolean, owner_org_id text, reasoning_effort text,
          mode_id text, disabled_tool_keys jsonb, context_window_mode text,
          share_id text, share_status text, shared_at bigint, org_only boolean,
          share_name boolean, custom_instruction_id text
        )
      `,
      [JSON.stringify(rowsChunk)],
    )
  }
}

async function insertMessages(
  pool: typeof authPool,
  rows: readonly MessageRow[],
): Promise<void> {
  for (const rowsChunk of chunk(rows, MESSAGES_PER_BATCH)) {
    await pool.query(
      `
        INSERT INTO messages (
          id, message_id, thread_id, user_id, reasoning, content, status,
          updated_at, parent_message_id, branch_index, branch_anchor_message_id,
          regen_source_message_id, role, created_at, server_error, model,
          attachments_ids, sources, model_params, provider_metadata,
          generation_metadata, ai_cost, public_cost, used_byok, input_tokens,
          output_tokens, total_tokens, reasoning_tokens, text_tokens,
          cache_read_tokens, cache_write_tokens, no_cache_tokens, billable_web_search_calls
        )
        SELECT
          x.id, x.message_id, x.thread_id, x.user_id, x.reasoning, x.content, x.status,
          x.updated_at, x.parent_message_id, x.branch_index, x.branch_anchor_message_id,
          x.regen_source_message_id, x.role, x.created_at, x.server_error, x.model,
          x.attachments_ids, x.sources, x.model_params, x.provider_metadata,
          x.generation_metadata, x.ai_cost, x.public_cost, x.used_byok, x.input_tokens,
          x.output_tokens, x.total_tokens, x.reasoning_tokens, x.text_tokens,
          x.cache_read_tokens, x.cache_write_tokens, x.no_cache_tokens, x.billable_web_search_calls
        FROM jsonb_to_recordset($1::jsonb) AS x(
          id text, message_id text, thread_id text, user_id text, reasoning text,
          content text, status text, updated_at bigint, parent_message_id text,
          branch_index integer, branch_anchor_message_id text, regen_source_message_id text,
          role text, created_at bigint, server_error jsonb, model text,
          attachments_ids jsonb, sources jsonb, model_params jsonb, provider_metadata jsonb,
          generation_metadata jsonb, ai_cost double precision, public_cost double precision,
          used_byok boolean, input_tokens bigint, output_tokens bigint, total_tokens bigint,
          reasoning_tokens bigint, text_tokens bigint, cache_read_tokens bigint,
          cache_write_tokens bigint, no_cache_tokens bigint, billable_web_search_calls bigint
        )
      `,
      [JSON.stringify(rowsChunk)],
    )
  }
}

// ==============================================================================
// Migration Functions
// ==============================================================================

async function migrateThreadsAndMessages(
  userIdMap: Map<string, string>,
  userOrgMap: Map<string, string>,
): Promise<{
  threadRows: ThreadRow[]
  messageRows: MessageRow[]
  threadStats: {
    total: number
    migrated: number
    skipped: number
    failed: number
  }
  messageStats: {
    total: number
    migrated: number
    skipped: number
    failed: number
  }
}> {
  // First, load all messages and build parent-child relationships
  console.log('\n📦 Loading messages from Convex DB dump...')
  const messagesPath = path.join(CONVEX_DB_PATH, 'messages', 'documents.jsonl')
  const convexMessages = await readJsonlFile<ConvexMessage>(messagesPath)
  console.log(`  Loaded ${convexMessages.length} messages from dump`)

  // Build message relationships (this also filters by user mapping)
  const {
    messageRows,
    threadActiveChildren,
    stats: msgStats,
  } = buildMessageRelationships(convexMessages, userIdMap)

  console.log(
    `✅ Message transformation complete: ${msgStats.migrated} ready to migrate, ${msgStats.skipped} skipped, ${msgStats.failed} failed`,
  )

  // Get set of thread IDs that have valid messages
  const threadIdsWithMessages = new Set(messageRows.map((m) => m.thread_id))
  console.log(`  Threads with valid messages: ${threadIdsWithMessages.size}`)

  // Now load threads, but only keep those that have messages
  console.log('\n📦 Loading threads from Convex DB dump...')
  const threadsPath = path.join(CONVEX_DB_PATH, 'threads', 'documents.jsonl')
  const convexThreads = await readJsonlFile<ConvexThread>(threadsPath)
  console.log(`  Loaded ${convexThreads.length} threads from dump`)

  const threadRows: ThreadRow[] = []
  const threadStats = {
    total: convexThreads.length,
    migrated: 0,
    skipped: 0,
    failed: 0,
  }

  for (const convexThread of convexThreads) {
    try {
      // Skip threads that don't have any valid messages
      if (!threadIdsWithMessages.has(convexThread.threadId)) {
        threadStats.skipped++
        continue
      }

      const betterAuthUserId = userIdMap.get(convexThread.userId)
      if (!betterAuthUserId) {
        console.log(
          `  🟡 Skipping thread - user not found in mapping: ${convexThread.userId}`,
        )
        threadStats.skipped++
        continue
      }

      // Get the owner_org_id and active_child_by_parent
      const ownerOrgId =
        convexThread.ownerOrgId ?? userOrgMap.get(convexThread.userId) ?? null
      const activeChildByParent =
        threadActiveChildren.get(convexThread.threadId) ?? {}

      const threadRow: ThreadRow = {
        id: convexThread._id,
        thread_id: convexThread.threadId,
        title: convexThread.title,
        created_at: Math.round(convexThread.createdAt),
        updated_at: Math.round(convexThread.updatedAt),
        last_message_at: Math.round(convexThread.lastMessageAt),
        generation_status: convexThread.generationStatus,
        visibility: convexThread.visibility,
        user_set_title: convexThread.userSetTitle ?? false,
        user_id: betterAuthUserId,
        model: convexThread.model,
        response_style: convexThread.responseStyle ?? null,
        pinned: convexThread.pinned,
        active_child_by_parent: activeChildByParent,
        branch_version: 1,
        allow_attachments: convexThread.allowAttachments ?? true,
        owner_org_id: ownerOrgId,
        reasoning_effort: convexThread.reasoningEffort ?? null,
        mode_id: convexThread.modeId ?? null,
        disabled_tool_keys: [],
        context_window_mode: 'standard',
        share_id: convexThread.shareId ?? null,
        share_status: convexThread.shareStatus ?? null,
        shared_at: convexThread.sharedAt
          ? Math.round(convexThread.sharedAt)
          : null,
        org_only: convexThread.orgOnly ?? false,
        share_name: convexThread.shareName ?? false,
        custom_instruction_id: convexThread.customInstructionId ?? null,
      }

      threadRows.push(threadRow)
      threadStats.migrated++
    } catch (error) {
      logError(`Failed to transform thread ${convexThread._id}`, error)
      threadStats.failed++
    }
  }

  console.log(
    `✅ Thread transformation complete: ${threadStats.migrated} ready to migrate, ${threadStats.skipped} skipped, ${threadStats.failed} failed`,
  )

  return {
    threadRows,
    messageRows,
    threadStats,
    messageStats: { total: convexMessages.length, ...msgStats },
  }
}

// ==============================================================================
// Main Migration Function
// ==============================================================================

async function runMigration() {
  console.log('='.repeat(60))
  console.log('🚀 Convex to Postgres Migration (Local Dump)')
  console.log('='.repeat(60))

  // Load workos.json mapping file
  console.log(`\n📋 Loading workos mapping from: ${WORKOS_MAPPING_PATH}`)
  if (!fs.existsSync(WORKOS_MAPPING_PATH)) {
    throw new Error(`WorkOS mapping file not found: ${WORKOS_MAPPING_PATH}`)
  }

  const mappingContent = fs.readFileSync(WORKOS_MAPPING_PATH, 'utf-8')
  const workosMapping: WorkosMapping = JSON.parse(mappingContent)

  // Create workos_id -> betterAuthId map from migrated users only
  const userIdMap = new Map<string, string>()
  for (const userMapping of workosMapping.users) {
    if (userMapping.status === 'migrated') {
      userIdMap.set(userMapping.workosId, userMapping.betterAuthId)
    }
  }

  // Create workos_id -> betterAuthOrgId map from migrated members
  const userOrgMap = new Map<string, string>()
  for (const memberMapping of workosMapping.members) {
    if (memberMapping.status === 'migrated') {
      userOrgMap.set(memberMapping.workosUserId, memberMapping.betterAuthOrgId)
    }
  }

  console.log(`  Loaded ${userIdMap.size} user mappings`)
  console.log(`  Loaded ${userOrgMap.size} user-org mappings`)
  console.log(`\n📋 Configuration:`)
  console.log(`  - Convex DB path: ${CONVEX_DB_PATH}`)
  console.log(`  - Threads per batch: ${THREADS_PER_BATCH}`)
  console.log(`  - Messages per batch: ${MESSAGES_PER_BATCH}`)

  const stats: MigrationStats = {
    threads: { total: 0, migrated: 0, skipped: 0, failed: 0 },
    messages: { total: 0, migrated: 0, skipped: 0, failed: 0 },
  }

  try {
    // Migrate threads and messages together to build proper relationships
    console.log('\n' + '='.repeat(60))
    console.log('Migrating Threads and Messages')
    console.log('='.repeat(60))
    const result = await migrateThreadsAndMessages(userIdMap, userOrgMap)
    stats.threads = result.threadStats
    stats.messages = result.messageStats

    // Insert threads first
    if (result.threadRows.length > 0) {
      console.log(
        `\n  Inserting ${result.threadRows.length} threads into Postgres...`,
      )
      await insertThreads(authPool, result.threadRows)
      console.log(`  ✅ Inserted ${result.threadRows.length} threads`)
    }

    // Then insert messages
    if (result.messageRows.length > 0) {
      console.log(
        `\n  Inserting ${result.messageRows.length} messages into Postgres...`,
      )
      await insertMessages(authPool, result.messageRows)
      console.log(`  ✅ Inserted ${result.messageRows.length} messages`)
    }

    // Print summary
    console.log('\n' + '='.repeat(60))
    console.log('📝 Migration Summary')
    console.log('='.repeat(60))
    console.log(`\nThreads:`)
    console.log(`  Total in dump: ${stats.threads.total}`)
    console.log(`  🟢 Migrated: ${stats.threads.migrated}`)
    console.log(
      `  🟡 Skipped (no valid messages or user not found): ${stats.threads.skipped}`,
    )
    console.log(`  🔴 Failed: ${stats.threads.failed}`)
    console.log(`\nMessages:`)
    console.log(`  Total in dump: ${stats.messages.total}`)
    console.log(`  🟢 Migrated: ${stats.messages.migrated}`)
    console.log(`  🟡 Skipped (user not found): ${stats.messages.skipped}`)
    console.log(`  🔴 Failed: ${stats.messages.failed}`)
    console.log('='.repeat(60))

    // Validate results
    const hasFailures = stats.threads.failed > 0 || stats.messages.failed > 0
    if (hasFailures) {
      console.log(
        '\n⚠️  Migration completed with some failures. Please review the logs above.',
      )
      process.exit(1)
    } else {
      console.log('\n✅ Migration completed successfully!')
      process.exit(0)
    }
  } catch (error) {
    console.error('\n💥 Migration failed:', error)
    process.exit(1)
  }
}

// Run migration
runMigration()
