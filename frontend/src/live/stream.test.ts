import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { FakeEventSource, stubEventSource } from '../test/eventSource'
import { followLiveStream, RETRY_DELAYS_MS, STABLE_MS } from './stream'

const latest = () => FakeEventSource.latest()

function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  document.dispatchEvent(new Event('visibilitychange'))
}

function follow() {
  const handlers = { onChange: vi.fn(), onResume: vi.fn(), onRefused: vi.fn() }
  const stop = followLiveStream('/api/orgs/acme/events', handlers)
  return { ...handlers, stop }
}

beforeEach(() => {
  stubEventSource()
  vi.useFakeTimers()
  setHidden(false)
})

afterEach(() => {
  vi.useRealTimers()
  setHidden(false)
})

test('opens the stream and hands on every event', () => {
  const { onChange, onResume, stop } = follow()
  expect(FakeEventSource.made).toHaveLength(1)
  expect(latest().url).toBe('/api/orgs/acme/events')

  latest().open()
  latest().send({ project_id: 'p1', list_id: null })

  expect(onChange).toHaveBeenCalledExactlyOnceWith({ project_id: 'p1', list_id: null })
  // The first time there is nothing to catch up with.
  expect(onResume).not.toHaveBeenCalled()
  stop()
})

test('passes over an event that is not JSON', () => {
  const { onChange, stop } = follow()
  latest().open()

  latest().sendText('not json')
  latest().send({ project_id: 'p1', list_id: null })

  expect(onChange).toHaveBeenCalledExactlyOnceWith({ project_id: 'p1', list_id: null })
  stop()
})

test('catches up when the browser has reconnected after a drop', () => {
  const { onResume, stop } = follow()
  latest().open()

  latest().drop()
  expect(onResume).not.toHaveBeenCalled()
  latest().open()

  expect(onResume).toHaveBeenCalledTimes(1)
  expect(FakeEventSource.made).toHaveLength(1)
  stop()
})

test('tries again, less and less often, when the browser gave up', () => {
  const { onResume, stop } = follow()
  latest().open()

  for (const delay of [...RETRY_DELAYS_MS, RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]]) {
    const before = FakeEventSource.made.length
    latest().fail()
    vi.advanceTimersByTime(delay - 1)
    expect(FakeEventSource.made).toHaveLength(before)
    vi.advanceTimersByTime(1)
    expect(FakeEventSource.made).toHaveLength(before + 1)
  }
  latest().open()
  expect(onResume).toHaveBeenCalledTimes(1)

  // A stream that stayed open starts over with the shortest wait.
  vi.advanceTimersByTime(STABLE_MS)
  const before = FakeEventSource.made.length
  latest().fail()
  vi.advanceTimersByTime(RETRY_DELAYS_MS[0])
  expect(FakeEventSource.made).toHaveLength(before + 1)
  stop()
})

test('a stream that ends right after it opened is tried again less and less often', () => {
  const { onResume, stop } = follow()

  for (const delay of RETRY_DELAYS_MS) {
    const before = FakeEventSource.made.length
    latest().open()
    vi.advanceTimersByTime(STABLE_MS - 1)
    const ended = latest()
    ended.drop()
    // Not left to the browser, which would open it again within seconds.
    expect(ended.readyState).toBe(FakeEventSource.CLOSED)
    vi.advanceTimersByTime(delay - 1)
    expect(FakeEventSource.made).toHaveLength(before)
    vi.advanceTimersByTime(1)
    expect(FakeEventSource.made).toHaveLength(before + 1)
  }
  // Everything is fetched again for each one that opened after the first.
  expect(onResume).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length - 1)
  stop()
})

test('says so when the server refused the stream, not when the connection dropped', () => {
  const { onRefused, stop } = follow()
  latest().open()

  latest().drop()
  expect(onRefused).not.toHaveBeenCalled()

  latest().fail()
  expect(onRefused).toHaveBeenCalledTimes(1)
  stop()
})

test('holds no connection while the tab is hidden, and catches up when it is shown', () => {
  const { onResume, stop } = follow()
  const first = latest()
  first.open()

  setHidden(true)
  expect(first.readyState).toBe(FakeEventSource.CLOSED)
  expect(FakeEventSource.made).toHaveLength(1)

  setHidden(false)
  expect(FakeEventSource.made).toHaveLength(2)
  latest().open()
  expect(onResume).toHaveBeenCalledTimes(1)
  stop()
})

test('a tab that starts hidden connects when it is shown, and catches up', () => {
  setHidden(true)
  const { onResume, stop } = follow()
  expect(FakeEventSource.made).toHaveLength(0)

  setHidden(false)
  latest().open()

  expect(onResume).toHaveBeenCalledTimes(1)
  stop()
})

test('showing the tab does not wait for a retry, and hiding it drops one', () => {
  const { stop } = follow()
  latest().fail()

  setHidden(true)
  vi.advanceTimersByTime(60_000)
  expect(FakeEventSource.made).toHaveLength(1)

  setHidden(false)
  expect(FakeEventSource.made).toHaveLength(2)
  vi.advanceTimersByTime(60_000)
  expect(FakeEventSource.made).toHaveLength(2)
  stop()
})

test('stopping closes the stream for good', () => {
  const { stop } = follow()
  const source = latest()
  source.fail()

  stop()
  vi.advanceTimersByTime(60_000)
  setHidden(true)
  setHidden(false)

  expect(source.readyState).toBe(FakeEventSource.CLOSED)
  expect(FakeEventSource.made).toHaveLength(1)
})
