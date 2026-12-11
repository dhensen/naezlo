import { screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, test } from 'vitest'

import { CLIENT_ID } from '../api/client'
import { APP_NAME } from '../config'
import { ACME, ADA_IN_ORGS, BETA, config, item, json, mockApi, NOT_SIGNED_IN, project, todoList } from '../test/api'
import { FakeEventSource, stubEventSource } from '../test/eventSource'
import { renderApp } from '../test/render'

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const BACKLOG = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c1', 'Backlog', { mode: 'mixed' })
const OTHER_LIST = '0190a000-0000-7000-8000-0000000000c2'
const MILK = item(BACKLOG, 'i1', 'Buy milk')
const BREAD = item(BACKLOG, 'i2', 'Bake bread', { position: 2 })
const LIST_PAGE = `/o/acme/l/${BACKLOG.id}`

const ITEMS = `GET /api/lists/${BACKLOG.id}/items`
const LIST = `GET /api/lists/${BACKLOG.id}`
const PROJECTS = `GET /api/orgs/${ACME.id}/projects`

function routes(): Record<string, Response> {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    [PROJECTS]: json([WEBSITE]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [LIST]: json(BACKLOG),
    [ITEMS]: json([MILK]),
    [`GET /api/lists/${BACKLOG.id}/assignees`]: json([]),
  }
}

/** How often each route was asked, as `'GET /api/me'`. */
function asked(fetchMock: ReturnType<typeof mockApi>): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const [request] of fetchMock.mock.calls) {
    const key = `${request.method} ${new URL(request.url).pathname}`
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

async function openListPage(backend = routes()) {
  const fetchMock = mockApi(backend)
  renderApp(LIST_PAGE)
  await screen.findByText('Buy milk')
  const stream = FakeEventSource.latest()
  stream.open()
  return { backend, fetchMock, stream }
}

beforeEach(stubEventSource)

test('the stream is the one of the organization, opened in the name of this tab', async () => {
  const { fetchMock } = await openListPage()

  expect(FakeEventSource.made).toHaveLength(1)
  expect(FakeEventSource.latest().url).toBe(`/api/orgs/${ACME.id}/events?client=${CLIENT_ID}`)
  // The same name goes with the tab's own calls, so the server can leave their changes out.
  expect(fetchMock.mock.calls[0][0].headers.get('X-Client-Id')).toBe(CLIENT_ID)
})

test('an item that someone else adds appears without a reload', async () => {
  const { backend, stream } = await openListPage()

  backend[ITEMS] = json([MILK, BREAD])
  stream.send({ project_id: WEBSITE.id, list_id: BACKLOG.id })

  expect(await screen.findByText('Bake bread')).toBeVisible()
})

test('a change to another list leaves this one alone; the sidebar counts again', async () => {
  const { fetchMock, stream } = await openListPage()
  const before = asked(fetchMock)

  stream.send({ project_id: WEBSITE.id, list_id: OTHER_LIST })

  // The sidebar shows the number of open items per project, and per list under the project.
  const projectLists = `GET /api/projects/${WEBSITE.id}/lists`
  await waitFor(() => expect(asked(fetchMock)[PROJECTS]).toBe(before[PROJECTS] + 1))
  await waitFor(() => expect(asked(fetchMock)[projectLists]).toBe(before[projectLists] + 1))
  expect(asked(fetchMock)).toEqual({
    ...before,
    [PROJECTS]: before[PROJECTS] + 1,
    [projectLists]: before[projectLists] + 1,
  })
})

test('a change to the project itself fetches the sidebar and the list again', async () => {
  const { backend, fetchMock, stream } = await openListPage()
  const before = asked(fetchMock)

  backend[PROJECTS] = json([{ ...WEBSITE, name: 'Web shop' }])
  stream.send({ project_id: WEBSITE.id, list_id: null })

  expect(await screen.findByRole('link', { name: 'Web shop' })).toBeVisible()
  // Who has access to the project decides what the user may do in its lists.
  await waitFor(() => expect(asked(fetchMock)[LIST]).toBe(before[LIST] + 1))
  expect(asked(fetchMock)[ITEMS]).toBe(before[ITEMS] + 1)
})

test('an event of another shape is passed over', async () => {
  const { backend, fetchMock, stream } = await openListPage()
  const before = asked(fetchMock)

  for (const data of [null, 'text', {}, { project_id: 1, list_id: null }, { project_id: WEBSITE.id }]) {
    stream.send(data)
  }
  backend[ITEMS] = json([MILK, BREAD])
  stream.send({ project_id: WEBSITE.id, list_id: BACKLOG.id })

  expect(await screen.findByText('Bake bread')).toBeVisible()
  // Only the one change to the list fetched the sidebar again (for its numbers); taken for a
  // change to the project, another event would have done so too.
  await waitFor(() => expect(asked(fetchMock)[PROJECTS]).toBe(before[PROJECTS] + 1))
})

test('after a time without the stream everything is fetched again', async () => {
  const { backend, fetchMock, stream } = await openListPage()
  const before = asked(fetchMock)

  backend[ITEMS] = json([MILK, BREAD])
  stream.drop()
  stream.open()

  expect(await screen.findByText('Bake bread')).toBeVisible()
  await waitFor(() => expect(asked(fetchMock)['GET /api/me']).toBe(before['GET /api/me'] + 1))
  expect(asked(fetchMock)[PROJECTS]).toBe(before[PROJECTS] + 1)
})

test('a stream that is refused because the session is gone leads to the login page', async () => {
  const { backend, stream } = await openListPage()

  backend['GET /api/me'] = NOT_SIGNED_IN()
  backend['GET /api/config'] = config()
  stream.fail()

  expect(await screen.findByRole('heading', { name: `Sign in to ${APP_NAME}` })).toBeVisible()
  // The page is gone, and its stream with it: nothing tries again.
  expect(FakeEventSource.made).toHaveLength(1)
})

test('leaving the organization closes the stream', async () => {
  mockApi(routes())
  const { unmount } = renderApp(LIST_PAGE)
  await screen.findByText('Buy milk')
  const stream = FakeEventSource.latest()

  unmount()

  expect(stream.readyState).toBe(FakeEventSource.CLOSED)
})
