/**
 * Make a user the owner of an organization.
 *
 * What this script does:
 * 1. Loads `ZERO_UPSTREAM_DB` from `apps/start/.env.local` or `apps/start/.env`.
 * 2. Verifies the user and organization exist.
 * 3. Inserts a member row with role='owner' if one doesn't exist, or updates existing to owner.
 *
 * Run from `apps/start`:
 *   bun run scripts/make-org-owner.ts --userId <USER_ID> --orgId <ORG_ID>
 *   bun run scripts/make-org-owner.ts --userId ec2RJHl2xY1Yjkvh9QGUaN3zXhZxNhQp --orgId Jnhwz0sQJ0tYrPCULeVsdghk2p9XVnpJ
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Pool } from 'pg'

const appDir = join(import.meta.dir, '..')

function parseArgs(): { userId: string; orgId: string } {
  const args = process.argv.slice(2)
  let userId: string | undefined
  let orgId: string | undefined

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--userId' && i + 1 < args.length) {
      userId = args[i + 1]
      i++
    } else if (args[i] === '--orgId' && i + 1 < args.length) {
      orgId = args[i + 1]
      i++
    }
  }

  if (!userId || !orgId) {
    console.error(
      'Usage: bun run scripts/make-org-owner.ts --userId <USER_ID> --orgId <ORG_ID>',
    )
    process.exit(1)
  }

  return { userId, orgId }
}

async function loadEnv(): Promise<void> {
  const envFiles = [join(appDir, '.env.local'), join(appDir, '.env')]

  for (const envFile of envFiles) {
    try {
      const text = await readFile(envFile, 'utf-8')

      for (const line of text.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) continue

        const separatorIndex = trimmed.indexOf('=')
        if (separatorIndex <= 0) continue

        const key = trimmed.slice(0, separatorIndex).trim()
        const value = trimmed.slice(separatorIndex + 1).trim()

        if (!process.env[key]) {
          process.env[key] = value
        }
      }
    } catch {
      // Missing env files are valid in CI or when values already come from the shell.
    }
  }
}

async function main(): Promise<void> {
  const { userId, orgId } = parseArgs()
  await loadEnv()

  const connectionString = process.env.ZERO_UPSTREAM_DB
  if (!connectionString) {
    console.error(
      'ZERO_UPSTREAM_DB is not set. Set it in apps/start/.env or .env.local.',
    )
    process.exit(1)
  }

  const pool = new Pool({ connectionString })

  try {
    // Verify user exists
    const userResult = await pool.query<{
      id: string
      email: string | null
      name: string | null
    }>(`SELECT id, email, name FROM "user" WHERE id = $1`, [userId])

    if (userResult.rowCount === 0) {
      console.error(`User with id "${userId}" not found.`)
      process.exit(1)
    }
    const user = userResult.rows[0]
    console.log(
      `Found user: ${user.name ?? 'N/A'} (${user.email ?? 'no email'})`,
    )

    // Verify organization exists
    const orgResult = await pool.query<{
      id: string
      name: string | null
      slug: string | null
    }>(`SELECT id, name, slug FROM organization WHERE id = $1`, [orgId])

    if (orgResult.rowCount === 0) {
      console.error(`Organization with id "${orgId}" not found.`)
      process.exit(1)
    }
    const org = orgResult.rows[0]
    console.log(
      `Found organization: ${org.name ?? 'N/A'} (${org.slug ?? 'no slug'})`,
    )

    // Check if member row already exists
    const existingMember = await pool.query<{
      id: string
      role: string
      createdAt: string
    }>(
      `SELECT id, role, "createdAt" FROM member WHERE "organizationId" = $1 AND "userId" = $2`,
      [orgId, userId],
    )

    const now = new Date().toISOString()

    if (existingMember.rowCount && existingMember.rowCount > 0) {
      const member = existingMember.rows[0]
      if (member.role === 'owner') {
        console.log(`\nUser is already the owner of this organization.`)
        return
      }

      // Update to owner
      await pool.query(
        `UPDATE member SET role = 'owner', "createdAt" = $1 WHERE id = $2`,
        [now, member.id],
      )
      console.log(`\nUpdated member role from "${member.role}" to "owner".`)
    } else {
      // Insert new member as owner
      // Generate a unique member id
      const memberId = `mem_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`

      // Temporarily disable the seat limit trigger to allow adding the owner
      await pool.query(
        'ALTER TABLE member DISABLE TRIGGER member_seat_limit_guard',
      )

      try {
        await pool.query(
          `INSERT INTO member (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'owner', $4)`,
          [memberId, orgId, userId, now],
        )
        console.log(`\nCreated new member record with owner role.`)
      } finally {
        // Re-enable the trigger
        await pool.query(
          'ALTER TABLE member ENABLE TRIGGER member_seat_limit_guard',
        )
      }
    }

    console.log(
      `\n✓ User "${user.name ?? userId}" is now the owner of organization "${org.name ?? orgId}".`,
    )
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error('Failed to make user org owner.', error)
  process.exit(1)
})
