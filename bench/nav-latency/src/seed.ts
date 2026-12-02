/**
 * Seeds Postgres with a deterministic, chat-shaped dataset.
 *
 * Shape (roughly a heavy individual user):
 * - 300 threads, of which the sidebar shows the first 100.
 * - 4–60 messages per thread (skewed towards shorter threads).
 * - User messages ~80–600 chars, assistant messages ~600–6000 chars of
 *   markdown-ish text, so payload sizes resemble real conversations.
 *
 * The RNG is seeded so every run and every mode sees identical data.
 */
import pg from 'pg'
import { BENCH_USER_ID } from './zero'

export const DB_URL = process.env.BENCH_DB_URL ?? 'postgres://bench:bench@127.0.0.1:55432/bench'
const THREADS = Number(process.env.BENCH_THREADS ?? 300)

/** mulberry32: tiny deterministic PRNG. */
function rng(seed: number) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS =
  'the a model response thread project latency sync cache query worker durable object stream token edge region postgres replica client server request navigation instant prefetch preload render component state update mutation schema index table column function return value error retry timeout policy organization member billing usage report summary analysis document markdown code example result detail context window prompt system user assistant'.split(
    ' ',
  )

function text(rand: () => number, chars: number): string {
  const out: string[] = []
  let len = 0
  while (len < chars) {
    const r = rand()
    let chunk: string
    if (r < 0.04) chunk = '\n\n## ' + WORDS[Math.floor(rand() * WORDS.length)]
    else if (r < 0.08) chunk = '\n- ' + WORDS[Math.floor(rand() * WORDS.length)]
    else if (r < 0.1) chunk = '\n```ts\nconst x = await fetch(url)\n```\n'
    else chunk = WORDS[Math.floor(rand() * WORDS.length)]
    out.push(chunk)
    len += chunk.length + 1
  }
  return out.join(' ')
}

export async function seed() {
  const rand = rng(42)
  const client = new pg.Client({ connectionString: DB_URL })
  await client.connect()
  await client.query(`
    DROP PUBLICATION IF EXISTS zero_data;
    DROP TABLE IF EXISTS message;
    DROP TABLE IF EXISTS thread;
    CREATE TABLE thread (
      id text PRIMARY KEY,
      user_id text NOT NULL,
      title text NOT NULL,
      pinned boolean NOT NULL DEFAULT false,
      updated_at double precision NOT NULL
    );
    CREATE INDEX thread_user_sidebar ON thread (user_id, pinned DESC, updated_at DESC, id DESC);
    CREATE TABLE message (
      id text PRIMARY KEY,
      thread_id text NOT NULL REFERENCES thread(id),
      user_id text NOT NULL,
      role text NOT NULL,
      content text NOT NULL,
      created_at double precision NOT NULL
    );
    CREATE INDEX message_thread ON message (thread_id, created_at);
    CREATE PUBLICATION zero_data FOR TABLE thread, message;
  `)

  const now = Date.UTC(2026, 11, 1)
  let totalMessages = 0
  let totalChars = 0
  for (let t = 0; t < THREADS; t++) {
    const id = `t${String(t).padStart(4, '0')}`
    const updatedAt = now - t * 3_600_000 - Math.floor(rand() * 1_000_000)
    const title = text(rand, 18 + Math.floor(rand() * 30)).replace(/\n|#|-|`/g, '').trim()
    await client.query(
      'INSERT INTO thread (id, user_id, title, pinned, updated_at) VALUES ($1,$2,$3,$4,$5)',
      [id, BENCH_USER_ID, title, t < 3, updatedAt],
    )
    // Skewed length: many short threads, some long ones.
    const count = 4 + Math.floor(Math.pow(rand(), 2) * 56)
    const rows: unknown[] = []
    const values: string[] = []
    for (let m = 0; m < count; m++) {
      const role = m % 2 === 0 ? 'user' : 'assistant'
      const chars =
        role === 'user' ? 80 + Math.floor(rand() * 520) : 600 + Math.floor(Math.pow(rand(), 1.5) * 5400)
      const content = text(rand, chars)
      totalChars += content.length
      const base = rows.length
      values.push(`($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6})`)
      rows.push(`${id}-m${m}`, id, BENCH_USER_ID, role, content, updatedAt - (count - m) * 60_000)
    }
    await client.query(
      `INSERT INTO message (id, thread_id, user_id, role, content, created_at) VALUES ${values.join(',')}`,
      rows,
    )
    totalMessages += count
  }
  // Snapshot of the original thread rows (not replicated) so runs can undo
  // their renames without re-seeding under a live zero-cache.
  await client.query(`
    DROP TABLE IF EXISTS thread_original;
    CREATE TABLE thread_original AS SELECT * FROM thread;
  `)
  await client.end()
  return { threads: THREADS, messages: totalMessages, megabytes: +(totalChars / 1e6).toFixed(1) }
}

/** Restores titles/ordering changed by a run's rename scenarios. */
export async function resetRenames() {
  const client = new pg.Client({ connectionString: DB_URL })
  await client.connect()
  await client.query(`
    UPDATE thread t SET title = o.title, updated_at = o.updated_at
    FROM thread_original o
    WHERE o.id = t.id AND (t.title <> o.title OR t.updated_at <> o.updated_at)
  `)
  await client.end()
}

if (import.meta.main) {
  console.log(await seed())
}
