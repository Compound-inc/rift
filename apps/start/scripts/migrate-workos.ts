#!/usr/bin/env bun
/**
 * WorkOS to Better Auth Migration Script
 *
 * This script migrates users and organizations from WorkOS to Better Auth.
 * It preserves owner and admin roles and exports a mapping file for reference.
 *
 * Usage:
 *   WORKOS_API_KEY=xxx WORKOS_CLIENT_ID=xxx bun run scripts/migrate-workos.ts
 *
 * Requirements:
 *   - WorkOS API credentials (WORKOS_API_KEY, WORKOS_CLIENT_ID)
 *   - Better Auth configured and database migrated
 *   - @workos-inc/node package installed
 */

import { WorkOS } from '@workos-inc/node'
import { auth } from '@/lib/backend/auth/services/auth.service'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { readFile } from 'node:fs/promises'
import { authPool } from '@/lib/backend/auth/infra/auth-pool'

// ==============================================================================
// Environment Loading
// ==============================================================================

async function loadEnv(): Promise<void> {
  const appDir = path.join(import.meta.dir, '..')
  const envLocal = path.join(appDir, '.env.local')
  const env = path.join(appDir, '.env')

  for (const p of [envLocal, env]) {
    try {
      const text = await readFile(p, 'utf-8')
      for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        const eq = trimmed.indexOf('=')
        if (eq <= 0) continue
        const key = trimmed.slice(0, eq).trim()
        const value = trimmed.slice(eq + 1).trim()
        if (!process.env[key]) process.env[key] = value
      }
    } catch {
      // Ignore missing env files
    }
  }
}

// ==============================================================================
// Rate Limiting Configuration
// ==============================================================================

/**
 * WorkOS Read APIs: 1,000 requests per 10 seconds
 * Using 80% of limit to avoid edge cases
 * @see https://workos.com/docs/reference/rate-limits
 */
const TIME_WINDOW_MS = 10 * 1000 // 10 seconds
const MAX_REQUESTS_PER_WINDOW = 800 // 80% of 1000
const USERS_PER_REQUEST = 100
const ORGS_PER_REQUEST = 100
const MEMBERS_PER_REQUEST = 100

// ==============================================================================
// Types
// ==============================================================================

interface MigrationMapping {
  timestamp: string
  users: UserMapping[]
  organizations: OrganizationMapping[]
  members: MemberMapping[]
}

interface UserMapping {
  workosId: string
  betterAuthId: string
  email: string
  name: string
  status: 'migrated' | 'skipped' | 'failed'
  error?: string
}

interface OrganizationMapping {
  workosId: string
  betterAuthId: string
  name: string
  slug: string
  status: 'migrated' | 'skipped' | 'failed'
  error?: string
}

interface MemberMapping {
  workosUserId: string
  workosOrgId: string
  betterAuthUserId: string
  betterAuthOrgId: string
  role: 'owner' | 'admin' | 'member'
  status: 'migrated' | 'skipped' | 'failed'
  error?: string
}

interface MigrationStats {
  users: { total: number; migrated: number; skipped: number; failed: number }
  organizations: {
    total: number
    migrated: number
    skipped: number
    failed: number
  }
  members: { total: number; migrated: number; skipped: number; failed: number }
}

// ==============================================================================
// Rate Limiter
// ==============================================================================

function createRateLimiter(maxRequests: number, windowMs: number) {
  let requestTimestamps: number[] = []

  const waitIfNeeded = async (): Promise<void> => {
    const now = Date.now()

    // Remove timestamps outside the current window
    requestTimestamps = requestTimestamps.filter(
      (timestamp) => now - timestamp < windowMs,
    )

    // If we've hit the limit, calculate wait time
    if (requestTimestamps.length >= maxRequests) {
      const oldestTimestamp = requestTimestamps[0]
      const waitTime = windowMs - (now - oldestTimestamp) + 1000 // 1 sec buffer

      console.log(
        `⏳ Throttling (${requestTimestamps.length}/${maxRequests} calls used). Waiting ${Math.ceil(waitTime / 1000)}s...`,
      )
      await new Promise((resolve) => setTimeout(resolve, waitTime))

      // Clean up old timestamps after waiting
      const newNow = Date.now()
      requestTimestamps = requestTimestamps.filter(
        (timestamp) => newNow - timestamp < windowMs,
      )
    }

    // Record this request
    requestTimestamps.push(Date.now())
  }

  const getStats = () => {
    const now = Date.now()
    requestTimestamps = requestTimestamps.filter(
      (timestamp) => now - timestamp < windowMs,
    )

    return {
      current: requestTimestamps.length,
      max: maxRequests,
      windowMinutes: windowMs / (60 * 1000),
    }
  }

  return { waitIfNeeded, getStats }
}

// ==============================================================================
// Utility Functions
// ==============================================================================

function safeNameConversion(
  firstName?: string | null,
  lastName?: string | null,
): string {
  const trimmedFirstName = firstName?.trim()
  const trimmedLastName = lastName?.trim()

  if (trimmedFirstName && trimmedLastName) {
    return `${trimmedFirstName} ${trimmedLastName}`
  }
  if (trimmedFirstName) return trimmedFirstName
  if (trimmedLastName) return trimmedLastName
  return 'User'
}

function mapWorkOSRoleToBetterAuth(role: string): 'owner' | 'admin' | 'member' {
  switch (role.toLowerCase()) {
    case 'owner':
      return 'owner'
    case 'admin':
    case 'administrator':
      return 'admin'
    default:
      return 'member'
  }
}

function slugifyOrganizationName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'string') {
    return error
  }
  if (error && typeof error === 'object') {
    // Try to extract message from various error formats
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
    // Return JSON representation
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

  // Try to log additional error details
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

// ==============================================================================
// Migration Functions
// ==============================================================================

async function migrateUsers(
  workos: WorkOS,
  rateLimiter: ReturnType<typeof createRateLimiter>,
): Promise<{
  mappings: UserMapping[]
  stats: { total: number; migrated: number; skipped: number; failed: number }
}> {
  const ctx = await auth.$context
  const mappings: UserMapping[] = []
  const stats = { total: 0, migrated: 0, skipped: 0, failed: 0 }

  let hasMoreUsers = true
  let after: string | undefined
  let batchCount = 0

  console.log('\n📦 Starting user migration...')

  while (hasMoreUsers) {
    try {
      await rateLimiter.waitIfNeeded()

      const workosUserList = await workos.userManagement.listUsers({
        limit: USERS_PER_REQUEST,
        after,
      })

      batchCount++
      console.log(
        `  Batch ${batchCount}: Fetched ${workosUserList.data.length} users`,
      )

      after = workosUserList.listMetadata.after || undefined
      hasMoreUsers = !!after
      stats.total += workosUserList.data.length

      for (const workosUser of workosUserList.data) {
        try {
          // Skip inactive users - WorkOS users have a 'state' field
          const userState = (workosUser as unknown as { state?: string }).state
          if (userState && userState !== 'active') {
            console.log(
              `  ⚪ Skipping inactive user (${userState}): ${workosUser.email}`,
            )
            mappings.push({
              workosId: workosUser.id,
              betterAuthId: '',
              email: workosUser.email,
              name: safeNameConversion(
                workosUser.firstName,
                workosUser.lastName,
              ),
              status: 'skipped',
            })
            stats.skipped++
            continue
          }

          // Check if user already exists by email
          const existingByEmail = await ctx.adapter.findOne<{
            id: string
            name: string
          }>({
            model: 'user',
            where: [{ field: 'email', value: workosUser.email }],
          })

          if (existingByEmail) {
            console.log(
              `  🟡 User already exists (by email): ${workosUser.email}`,
            )
            mappings.push({
              workosId: workosUser.id,
              betterAuthId: existingByEmail.id,
              email: workosUser.email,
              name: existingByEmail.name,
              status: 'skipped',
            })
            stats.skipped++
            continue
          }

          // Create the user using the adapter
          const name = safeNameConversion(
            workosUser.firstName,
            workosUser.lastName,
          )

          // Create user data with required fields - don't provide ID, let Better Auth generate it
          // Note: emailVerified is a boolean field in Better Auth
          const userData = {
            email: workosUser.email,
            name,
            emailVerified: workosUser.emailVerified === true,
            image: workosUser.profilePictureUrl || null,
            createdAt: new Date(),
            updatedAt: new Date(),
          }

          // Use adapter to create user directly and get the returned record
          const createdUser = await ctx.adapter.create<{
            id: string
          }>({
            model: 'user',
            data: userData,
          })

          // Get the actual ID that Better Auth generated
          const userId = createdUser.id

          console.log(
            `  🟢 Migrated user: ${workosUser.email} (${workosUser.id} -> ${userId})`,
          )
          mappings.push({
            workosId: workosUser.id,
            betterAuthId: userId,
            email: workosUser.email,
            name,
            status: 'migrated',
          })
          stats.migrated++
        } catch (error) {
          logError(`Failed to migrate user ${workosUser.email}`, error)
          mappings.push({
            workosId: workosUser.id,
            betterAuthId: '',
            email: workosUser.email,
            name: safeNameConversion(workosUser.firstName, workosUser.lastName),
            status: 'failed',
            error: getErrorMessage(error),
          })
          stats.failed++
        }
      }
    } catch (error) {
      console.error('🚨 Error fetching users batch:', error)
      throw error
    }
  }

  console.log(
    `✅ User migration complete: ${stats.migrated} migrated, ${stats.skipped} skipped, ${stats.failed} failed`,
  )
  return { mappings, stats }
}

async function migrateOrganizations(
  workos: WorkOS,
  rateLimiter: ReturnType<typeof createRateLimiter>,
): Promise<{
  mappings: OrganizationMapping[]
  stats: { total: number; migrated: number; skipped: number; failed: number }
}> {
  const ctx = await auth.$context
  const mappings: OrganizationMapping[] = []
  const stats = { total: 0, migrated: 0, skipped: 0, failed: 0 }

  let hasMoreOrgs = true
  let after: string | undefined
  let batchCount = 0

  console.log('\n📦 Starting organization migration...')

  while (hasMoreOrgs) {
    try {
      await rateLimiter.waitIfNeeded()

      const workosOrgList = await workos.organizations.listOrganizations({
        limit: ORGS_PER_REQUEST,
        after,
      })

      batchCount++
      console.log(
        `  Batch ${batchCount}: Fetched ${workosOrgList.data.length} organizations`,
      )

      after = workosOrgList.listMetadata.after || undefined
      hasMoreOrgs = !!after
      stats.total += workosOrgList.data.length

      for (const workosOrg of workosOrgList.data) {
        try {
          // Check if organization already exists by slug
          const slug = slugifyOrganizationName(workosOrg.name)
          const existingBySlug = await ctx.adapter.findOne<{
            id: string
            slug: string
          }>({
            model: 'organization',
            where: [{ field: 'slug', value: slug }],
          })

          if (existingBySlug) {
            console.log(
              `  🟡 Organization already exists (by slug): ${workosOrg.name}`,
            )
            mappings.push({
              workosId: workosOrg.id,
              betterAuthId: existingBySlug.id,
              name: workosOrg.name,
              slug: existingBySlug.slug,
              status: 'skipped',
            })
            stats.skipped++
            continue
          }

          // Create organization data - don't provide ID, let Better Auth generate it
          const orgData = {
            name: workosOrg.name,
            slug,
            createdAt: new Date(),
            updatedAt: new Date(),
          }

          // Use adapter to create organization directly and get the returned record
          const createdOrg = await ctx.adapter.create<{
            id: string
          }>({
            model: 'organization',
            data: orgData,
          })

          // Get the actual ID that Better Auth generated
          const orgId = createdOrg.id

          console.log(
            `  🟢 Migrated organization: ${workosOrg.name} (${workosOrg.id} -> ${orgId})`,
          )
          mappings.push({
            workosId: workosOrg.id,
            betterAuthId: orgId,
            name: workosOrg.name,
            slug,
            status: 'migrated',
          })
          stats.migrated++
        } catch (error) {
          logError(`Failed to migrate organization ${workosOrg.name}`, error)
          mappings.push({
            workosId: workosOrg.id,
            betterAuthId: '',
            name: workosOrg.name,
            slug: slugifyOrganizationName(workosOrg.name),
            status: 'failed',
            error: getErrorMessage(error),
          })
          stats.failed++
        }
      }
    } catch (error) {
      console.error('🚨 Error fetching organizations batch:', error)
      throw error
    }
  }

  console.log(
    `✅ Organization migration complete: ${stats.migrated} migrated, ${stats.skipped} skipped, ${stats.failed} failed`,
  )
  return { mappings, stats }
}

async function migrateMembers(
  workos: WorkOS,
  rateLimiter: ReturnType<typeof createRateLimiter>,
  userMappings: UserMapping[],
  orgMappings: OrganizationMapping[],
): Promise<{
  mappings: MemberMapping[]
  stats: { total: number; migrated: number; skipped: number; failed: number }
}> {
  const mappings: MemberMapping[] = []
  const stats = { total: 0, migrated: 0, skipped: 0, failed: 0 }

  // Create lookup maps
  const workosUserIdToBetterAuth = new Map(
    userMappings
      .filter((u) => u.status === 'migrated')
      .map((u) => [u.workosId, u.betterAuthId]),
  )
  const workosOrgIdToBetterAuth = new Map(
    orgMappings
      .filter((o) => o.status === 'migrated')
      .map((o) => [o.workosId, o.betterAuthId]),
  )

  console.log('\n📦 Starting member migration...')

  // Disable the seat limit trigger during migration
  console.log('  🔧 Disabling seat limit check trigger...')
  try {
    await authPool.query('ALTER TABLE "member" DISABLE TRIGGER ALL')
  } catch (e) {
    console.log(
      '  ⚠️  Could not disable triggers (may not have permission or trigger may not exist)',
    )
  }

  try {
    // Process each organization
    for (const orgMapping of orgMappings) {
      if (orgMapping.status !== 'migrated') {
        continue // Skip failed organizations
      }

      let hasMoreMembers = true
      let after: string | undefined
      let batchCount = 0

      while (hasMoreMembers) {
        try {
          await rateLimiter.waitIfNeeded()

          const membersList =
            await workos.userManagement.listOrganizationMemberships({
              organizationId: orgMapping.workosId,
              limit: MEMBERS_PER_REQUEST,
              after,
            })

          batchCount++
          console.log(
            `  Org ${orgMapping.name} - Batch ${batchCount}: Fetched ${membersList.data.length} members`,
          )

          after = membersList.listMetadata.after || undefined
          hasMoreMembers = !!after
          stats.total += membersList.data.length

          for (const membership of membersList.data) {
            try {
              const workosUserId = membership.userId
              const workosOrgId = membership.organizationId
              const betterAuthUserId =
                workosUserIdToBetterAuth.get(workosUserId)
              const betterAuthOrgId = workosOrgIdToBetterAuth.get(workosOrgId)
              const role = mapWorkOSRoleToBetterAuth(membership.role.slug)

              if (!betterAuthUserId) {
                console.log(
                  `  🟡 Skipping member - user not found: ${workosUserId}`,
                )
                mappings.push({
                  workosUserId,
                  workosOrgId,
                  betterAuthUserId: '',
                  betterAuthOrgId: betterAuthOrgId || '',
                  role,
                  status: 'skipped',
                  error: 'User not found in migration mapping',
                })
                stats.skipped++
                continue
              }

              if (!betterAuthOrgId) {
                console.log(
                  `  🟡 Skipping member - org not found: ${workosOrgId}`,
                )
                mappings.push({
                  workosUserId,
                  workosOrgId,
                  betterAuthUserId,
                  betterAuthOrgId: '',
                  role,
                  status: 'skipped',
                  error: 'Organization not found in migration mapping',
                })
                stats.skipped++
                continue
              }

              // Check if member already exists using raw SQL
              const existingCheck = await authPool.query(
                `SELECT "id" FROM "member" WHERE "userId" = $1 AND "organizationId" = $2 LIMIT 1`,
                [betterAuthUserId, betterAuthOrgId],
              )

              if (existingCheck.rowCount && existingCheck.rowCount > 0) {
                console.log(
                  `  🟡 Member already exists: ${betterAuthUserId} in ${betterAuthOrgId}`,
                )
                mappings.push({
                  workosUserId,
                  workosOrgId,
                  betterAuthUserId,
                  betterAuthOrgId,
                  role,
                  status: 'skipped',
                })
                stats.skipped++
                continue
              }

              // Create the member using raw SQL to bypass organization seat limits
              const memberId = crypto.randomUUID()
              await authPool.query(
                `INSERT INTO "member" ("id", "userId", "organizationId", "role", "createdAt")
               VALUES ($1, $2, $3, $4, NOW())`,
                [memberId, betterAuthUserId, betterAuthOrgId, role],
              )

              console.log(
                `  🟢 Migrated member: ${betterAuthUserId} -> ${betterAuthOrgId} (${role})`,
              )
              mappings.push({
                workosUserId,
                workosOrgId,
                betterAuthUserId,
                betterAuthOrgId,
                role,
                status: 'migrated',
              })
              stats.migrated++
            } catch (error) {
              logError('Failed to migrate member', error)
              mappings.push({
                workosUserId: membership.userId,
                workosOrgId: membership.organizationId,
                betterAuthUserId: '',
                betterAuthOrgId: '',
                role: mapWorkOSRoleToBetterAuth(membership.role.slug),
                status: 'failed',
                error: getErrorMessage(error),
              })
              stats.failed++
            }
          }
        } catch (error) {
          console.error(
            `🚨 Error fetching members for org ${orgMapping.workosId}:`,
            error,
          )
          // Continue with next organization instead of failing completely
          hasMoreMembers = false
        }
      }
    }
  } finally {
    // Re-enable the seat limit trigger after migration (always run)
    console.log('  🔧 Re-enabling seat limit check trigger...')
    try {
      await authPool.query('ALTER TABLE "member" ENABLE TRIGGER ALL')
    } catch (e) {
      console.log('  ⚠️  Could not re-enable triggers')
    }
  }

  console.log(
    `✅ Member migration complete: ${stats.migrated} migrated, ${stats.skipped} skipped, ${stats.failed} failed`,
  )
  return { mappings, stats }
}

// ==============================================================================
// Main Migration Function
// ==============================================================================

async function runMigration() {
  // Load environment variables from .env files
  await loadEnv()

  console.log('='.repeat(60))
  console.log('🚀 WorkOS to Better Auth Migration')
  console.log('='.repeat(60))

  // Validate environment variables
  const workosApiKey = process.env.WORKOS_API_KEY?.trim()
  const workosClientId = process.env.WORKOS_CLIENT_ID?.trim()

  if (!workosApiKey || !workosClientId) {
    throw new Error(
      'Missing required environment variables: WORKOS_API_KEY and/or WORKOS_CLIENT_ID',
    )
  }

  console.log('\n📋 Configuration:')
  console.log(`  - WorkOS Client ID: ${workosClientId.slice(0, 8)}...`)
  console.log(
    `  - Rate limit: ${MAX_REQUESTS_PER_WINDOW} requests per ${TIME_WINDOW_MS / 1000}s`,
  )
  console.log(`  - Users per batch: ${USERS_PER_REQUEST}`)
  console.log(`  - Orgs per batch: ${ORGS_PER_REQUEST}`)
  console.log(`  - Members per batch: ${MEMBERS_PER_REQUEST}`)

  // Initialize WorkOS client
  const workos = new WorkOS(workosApiKey)
  const rateLimiter = createRateLimiter(MAX_REQUESTS_PER_WINDOW, TIME_WINDOW_MS)

  // Initialize Better Auth context
  console.log('\n📋 Initializing Better Auth...')
  await auth.$context
  console.log('✅ Better Auth initialized')

  const migrationMapping: MigrationMapping = {
    timestamp: new Date().toISOString(),
    users: [],
    organizations: [],
    members: [],
  }

  const stats: MigrationStats = {
    users: { total: 0, migrated: 0, skipped: 0, failed: 0 },
    organizations: { total: 0, migrated: 0, skipped: 0, failed: 0 },
    members: { total: 0, migrated: 0, skipped: 0, failed: 0 },
  }

  try {
    // Step 1: Migrate Users
    console.log('\n' + '='.repeat(60))
    console.log('Step 1/3: Migrating Users')
    console.log('='.repeat(60))
    const userResult = await migrateUsers(workos, rateLimiter)
    migrationMapping.users = userResult.mappings
    stats.users = userResult.stats

    // Step 2: Migrate Organizations
    console.log('\n' + '='.repeat(60))
    console.log('Step 2/3: Migrating Organizations')
    console.log('='.repeat(60))
    const orgResult = await migrateOrganizations(workos, rateLimiter)
    migrationMapping.organizations = orgResult.mappings
    stats.organizations = orgResult.stats

    // Step 3: Migrate Members (preserve owner/admin roles)
    console.log('\n' + '='.repeat(60))
    console.log('Step 3/3: Migrating Members')
    console.log('='.repeat(60))
    const memberResult = await migrateMembers(
      workos,
      rateLimiter,
      migrationMapping.users,
      migrationMapping.organizations,
    )
    migrationMapping.members = memberResult.mappings
    stats.members = memberResult.stats

    // Save mapping file
    const mappingFileName = `workos-migration-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
    const mappingPath = path.join(process.cwd(), mappingFileName)
    fs.writeFileSync(mappingPath, JSON.stringify(migrationMapping, null, 2))

    // Print summary
    console.log('\n' + '='.repeat(60))
    console.log('📝 Migration Summary')
    console.log('='.repeat(60))
    console.log(`\nUsers:`)
    console.log(`  Total: ${stats.users.total}`)
    console.log(`  🟢 Migrated: ${stats.users.migrated}`)
    console.log(`  🟡 Skipped: ${stats.users.skipped}`)
    console.log(`  🔴 Failed: ${stats.users.failed}`)
    console.log(`\nOrganizations:`)
    console.log(`  Total: ${stats.organizations.total}`)
    console.log(`  🟢 Migrated: ${stats.organizations.migrated}`)
    console.log(`  🟡 Skipped: ${stats.organizations.skipped}`)
    console.log(`  🔴 Failed: ${stats.organizations.failed}`)
    console.log(`\nMembers:`)
    console.log(`  Total: ${stats.members.total}`)
    console.log(`  🟢 Migrated: ${stats.members.migrated}`)
    console.log(`  🟡 Skipped: ${stats.members.skipped}`)
    console.log(`  🔴 Failed: ${stats.members.failed}`)
    console.log(`\n📄 Mapping file saved to: ${mappingPath}`)
    console.log('='.repeat(60))

    // Validate results
    const hasFailures =
      stats.users.failed > 0 ||
      stats.organizations.failed > 0 ||
      stats.members.failed > 0
    if (hasFailures) {
      console.log(
        '\n⚠️  Migration completed with some failures. Please review the mapping file.',
      )
      process.exit(1)
    } else {
      console.log('\n✅ Migration completed successfully!')
      process.exit(0)
    }
  } catch (error) {
    console.error('\n💥 Migration failed:', error)

    // Still try to save partial mapping
    if (
      migrationMapping.users.length > 0 ||
      migrationMapping.organizations.length > 0
    ) {
      const mappingFileName = `workos-migration-partial-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
      const mappingPath = path.join(process.cwd(), mappingFileName)
      fs.writeFileSync(mappingPath, JSON.stringify(migrationMapping, null, 2))
      console.log(`\n📄 Partial mapping saved to: ${mappingPath}`)
    }

    process.exit(1)
  }
}

// Run migration
runMigration()
