/**
 * In-page instrumentation read by the Playwright driver.
 *
 * Timing model: a navigation starts at the user's click (captured in the
 * capture phase, before the router sees it) and ends on the first animation
 * frame after the thread's messages are committed to the DOM. That is the
 * moment the user can see the conversation, regardless of data layer.
 */
export type NavSample = { threadId: string; start: number; end: number; ms: number }

export type BenchState = {
  mode: string
  pending: { threadId: string; start: number } | null
  navs: NavSample[]
  /** ms since navigation start when the sidebar first showed rows. */
  sidebarReady: number | null
  /** ms since navigation start when a deep-linked thread first showed content. */
  firstThreadReady: number | null
  /** ms since navigation start when eager prefetching finished (eager modes). */
  eagerDone: number | null
  eagerCount: number
  rename?: (threadId: string, title: string) => void
}

declare global {
  interface Window {
    __BENCH_MODE: string
    __bench: BenchState
  }
}

export function initBench(): BenchState {
  const state: BenchState = {
    mode: window.__BENCH_MODE,
    pending: null,
    navs: [],
    sidebarReady: null,
    firstThreadReady: null,
    eagerDone: null,
    eagerCount: 0,
  }
  window.__bench = state
  document.addEventListener(
    'click',
    (event) => {
      const link = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-thread-id]')
      if (link) state.pending = { threadId: link.dataset.threadId!, start: performance.now() }
    },
    { capture: true },
  )
  return state
}

/** Called from a layout effect once a thread's messages are in the DOM. */
export function markThreadRendered(threadId: string) {
  const state = window.__bench
  requestAnimationFrame(() => {
    const end = performance.now()
    if (state.pending?.threadId === threadId) {
      state.navs.push({ threadId, start: state.pending.start, end, ms: end - state.pending.start })
      state.pending = null
    } else if (state.firstThreadReady == null && state.navs.length === 0) {
      state.firstThreadReady = end
    }
  })
}

export function markSidebarReady() {
  const state = window.__bench
  if (state.sidebarReady != null) return
  requestAnimationFrame(() => {
    state.sidebarReady ??= performance.now()
  })
}
