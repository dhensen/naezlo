import { vi } from 'vitest'

/**
 * The browser's EventSource, as far as the live stream uses it; the test plays the server.
 * jsdom has none, so without `stubEventSource()` the app runs without live updates.
 */
export class FakeEventSource {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSED = 2
  static made: FakeEventSource[] = []

  /** The one that was made last: the stream of the page under test. */
  static latest(): FakeEventSource {
    return FakeEventSource.made[FakeEventSource.made.length - 1]
  }

  readyState = FakeEventSource.CONNECTING
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  readonly url: string

  constructor(url: string) {
    this.url = url
    FakeEventSource.made.push(this)
  }

  close() {
    this.readyState = FakeEventSource.CLOSED
  }

  /** The server answered with a stream. */
  open() {
    this.readyState = FakeEventSource.OPEN
    this.onopen?.()
  }

  /** The server sent an event with this data. */
  send(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) })
  }

  /** The server sent an event with this text, whatever it is. */
  sendText(data: string) {
    this.onmessage?.({ data })
  }

  /** The connection dropped; the browser tries again by itself. */
  drop() {
    this.readyState = FakeEventSource.CONNECTING
    this.onerror?.()
  }

  /** The server answered with something that is not a stream; the browser gives up. */
  fail() {
    this.readyState = FakeEventSource.CLOSED
    this.onerror?.()
  }
}

/** Give the test a browser with EventSource (undone after the test, like every stubbed global). */
export function stubEventSource(): void {
  FakeEventSource.made = []
  vi.stubGlobal('EventSource', FakeEventSource)
}
