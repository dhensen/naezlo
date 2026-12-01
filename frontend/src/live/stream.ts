/** What a live stream is for: `onChange` for every event, `onResume` to catch up. */
export interface LiveStreamHandlers {
  /** The data of one event, as the server sent it (JSON). */
  onChange: (data: unknown) => void
  /** The stream is open after a time without one: what happened meanwhile was not told. */
  onResume: () => void
  /**
   * The server answered with something that is not a stream. The browser does not say what:
   * it can be an error while the server restarts, or the user is signed out or no longer a member.
   */
  onRefused: () => void
}

/** How long to wait before the next try after the browser gave up, per failure in a row. */
export const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 15_000, 30_000]

/** A stream that ends sooner than this after it opened counts as a failure, not as a stream. */
export const STABLE_MS = 10_000

/**
 * Follow a stream of server-sent events for as long as the tab is shown; returns what stops it.
 *
 * A hidden tab holds no connection: it would count against the few a browser allows per
 * server over HTTP/1.1, for a page nobody looks at. A connection that drops is made again by
 * the browser itself. When the browser gives up (any answer that is not a stream, such as an
 * error while the server restarts), it is tried again here, less often after every failure.
 * The same when a stream ends right after it opened (a server that is stopping, or one that
 * lost its database): the browser would open it again every few seconds, and every time it
 * opens everything is fetched again.
 */
export function followLiveStream(url: string, handlers: LiveStreamHandlers): () => void {
  let source: EventSource | null = null
  let retry: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  // Whether changes may have happened that this stream did not tell.
  let missed = document.hidden

  function connect() {
    const opened = new EventSource(url)
    source = opened
    let openedAt: number | null = null
    opened.onopen = () => {
      openedAt = Date.now()
      if (missed) {
        missed = false
        handlers.onResume()
      }
    }
    opened.onmessage = (event: MessageEvent<string>) => {
      let data: unknown
      try {
        data = JSON.parse(event.data)
      } catch {
        // Not from this server as it is now; nothing to do with it.
        return
      }
      handlers.onChange(data)
    }
    opened.onerror = () => {
      missed = true
      const brief = openedAt !== null && Date.now() - openedAt < STABLE_MS
      if (openedAt !== null && !brief) {
        failures = 0
      }
      openedAt = null
      // CONNECTING: the browser is trying again by itself. CLOSED: it gave up.
      const refused = opened.readyState === EventSource.CLOSED
      if (refused || brief) {
        disconnect()
        const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)]
        failures += 1
        retry = setTimeout(connect, delay)
      }
      if (refused) {
        handlers.onRefused()
      }
    }
  }

  function disconnect() {
    clearTimeout(retry)
    retry = undefined
    source?.close()
    source = null
  }

  function onVisibilityChange() {
    if (document.hidden) {
      missed = true
      disconnect()
    } else if (source === null) {
      // Also when a retry was waiting: someone looks at the page now.
      disconnect()
      connect()
    }
  }

  document.addEventListener('visibilitychange', onVisibilityChange)
  if (!document.hidden) {
    connect()
  }
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    disconnect()
  }
}
