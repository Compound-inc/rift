/**
 * Delete non-anonymous users with unverified email addresses.
 *
 * What this script does:
 * 1. Loads `ZERO_UPSTREAM_DB` from `apps/start/.env.local` or `apps/start/.env`.
 * 2. Finds all users where emailVerified = false AND (isAnonymous = false OR isAnonymous IS NULL).
 * 3. Deletes those users and reports the count.
 *
 * Run from `apps/start`:
 *   bun run scripts/delete-unverified-non-anon-users.ts
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Pool } from 'pg'

const appDir = join(import.meta.dir, '..')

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
    // First, show what will be deleted
    const selectResult = await pool.query<{
      id: string
      name: string | null
      email: string | null
    }>(`
      SELECT id, name, email
      FROM "user"
      WHERE "emailVerified" = false
        AND ("isAnonymous" = false OR "isAnonymous" IS NULL)
    `)

    if (selectResult.rowCount === 0) {
      console.log('No non-anonymous users with unverified emails found.')
      return
    }

    console.log(
      `Found ${selectResult.rowCount} non-anonymous user(s) with unverified emails:`,
    )
    for (const user of selectResult.rows) {
      console.log(
        `  - ${user.id}: ${user.name ?? 'N/A'} (${user.email ?? 'no email'})`,
      )
    }

    // Perform the deletion
    const deleteResult = await pool.query(`
      DELETE FROM "user"
      WHERE "emailVerified" = false
        AND ("isAnonymous" = false OR "isAnonymous" IS NULL)
    `)

    console.log(`\nDeleted ${deleteResult.rowCount} user(s).`)
  } finally {
    await pool.end()
  }
}

main().catch((error) => {
  console.error('Failed to delete unverified non-anonymous users.', error)
  process.exit(1)
})
