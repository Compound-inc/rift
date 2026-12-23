/**
 * Presentational components shared by every mode, so render cost is identical
 * and only the data layer differs.
 */
import { Link } from '@tanstack/react-router'
import { useLayoutEffect } from 'react'
import type { ReactNode } from 'react'
import { markSidebarReady, markThreadRendered } from './bench'

export type ThreadRow = { id: string; title: string; pinned: boolean; updatedAt: number }
export type MessageRow = { id: string; threadId: string; role: string; content: string }

export function Shell({ sidebar, children }: { sidebar: ReactNode; children: ReactNode }) {
  return (
    <div className="shell">
      <nav className="sidebar">{sidebar}</nav>
      <main className="main">{children}</main>
    </div>
  )
}

export function Sidebar({
  threads,
  onIntent,
}: {
  threads: readonly ThreadRow[] | undefined
  onIntent?: (threadId: string) => void
}) {
  const ready = Boolean(threads && threads.length > 0)
  useLayoutEffect(() => {
    if (ready) markSidebarReady()
  }, [ready])
  if (!threads) return <div className="muted">Loading…</div>
  return (
    <ul>
      {threads.map((t) => (
        <li key={t.id}>
          <Link
            to="/t/$threadId"
            params={{ threadId: t.id }}
            data-thread-id={t.id}
            data-title={t.title}
            className="thread-link"
            activeProps={{ className: 'thread-link active' }}
            onMouseEnter={onIntent ? () => onIntent(t.id) : undefined}
          >
            {t.pinned ? '📌 ' : ''}
            {t.title}
          </Link>
        </li>
      ))}
    </ul>
  )
}

export function ThreadView({
  threadId,
  messages,
}: {
  threadId: string
  messages: readonly MessageRow[] | undefined
}) {
  const ready = Boolean(messages && messages.length > 0 && messages[0].threadId === threadId)
  useLayoutEffect(() => {
    if (ready) markThreadRendered(threadId)
  }, [ready, threadId])
  if (!ready) return <div className="muted">Loading thread…</div>
  return (
    <article data-thread-ready={threadId}>
      {messages!.map((m) => (
        <section key={m.id} className={`msg ${m.role}`}>
          {m.content}
        </section>
      ))}
    </article>
  )
}
