import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import type { Schemas } from '../api/client'
import { ACME, ADA, ADA_IN_ORGS, apiError, BETA, CLAUDE_AGENT, GRACE, json, mockApi, project, todoList } from '../test/api'
import { renderApp } from '../test/render'

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const BACKLOG = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c1', 'Backlog')
const PLANS = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c2', 'Plans', { position: 2 })
const PAGE = `/o/acme/l/${BACKLOG.id}`

const DELETION: Schemas['ListDeletionOut'] = {
  open_item_count: 8,
  done_item_count: 4,
  comment_count: 1,
  access: [
    { kind: 'user', id: ADA.user.id, name: 'Ada Lovelace', role: 'admin' },
    { kind: 'user', id: GRACE.user_id, name: 'Grace Hopper', role: 'viewer' },
    { kind: 'agent', id: CLAUDE_AGENT.id, name: 'Claude', role: 'editor' },
    { kind: 'invitation', id: '0190a000-0000-7000-8000-0000000000d9', name: 'alan@example.com', role: 'editor' },
  ],
}

/** The API with the list, and the number of DELETE requests it got. */
function mockList({ list = BACKLOG, projects = [WEBSITE], ...overrides }: {
  list?: Schemas['ListOut']
  projects?: Schemas['ProjectOut'][]
  deletion?: Response
  answer?: Response
} = {}) {
  const fetchMock = mockApi({
    'GET /api/me': json(ADA_IN_ORGS),
    [`GET /api/orgs/${ACME.id}/projects`]: json(projects),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/projects/${WEBSITE.id}`]: json(WEBSITE),
    [`GET /api/projects/${WEBSITE.id}/lists`]: json([list, PLANS]),
    [`GET /api/lists/${list.id}`]: json(list),
    [`GET /api/lists/${list.id}/items`]: json([]),
    [`GET /api/lists/${list.id}/assignees`]: json([]),
    [`GET /api/lists/${list.id}/deletion`]: overrides.deletion ?? json(DELETION),
    [`DELETE /api/lists/${list.id}`]: overrides.answer ?? new Response(null, { status: 204 }),
  })
  return {
    deletes: () => fetchMock.mock.calls.filter(([request]) => request.method === 'DELETE').length,
    // What the page asks for after the list is gone would be a 404.
    listReads: () =>
      fetchMock.mock.calls.filter(
        ([request]) => request.method === 'GET' && new URL(request.url).pathname.startsWith(`/api/lists/${list.id}`),
      ).length,
  }
}

async function openDialog() {
  renderApp(PAGE)
  await userEvent.click(await screen.findByRole('button', { name: 'List options' }))
  await userEvent.click(screen.getByRole('button', { name: 'Delete list…' }))
  return screen.getByRole('dialog', { name: 'Delete Backlog?' })
}

test('the dialog says what goes and who loses access', async () => {
  mockList()
  const dialog = await openDialog()

  const access = await within(dialog).findByRole('list', { name: 'Who loses access (4)' })
  expect(within(access).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'Ada Lovelace (you)Admin',
    'Grace HopperViewer',
    'ClaudeEditor',
    'alan@example.com (invited)Editor',
  ])
  expect(dialog).toHaveTextContent('Backlog in Website')
  expect(dialog).toHaveTextContent('12 items (8 open, 4 done) with 1 comment')
  expect(dialog).toHaveTextContent('This cannot be undone.')
})

test('only "delete list" confirms, then the project page opens without the list', async () => {
  const { deletes, listReads } = mockList()
  const dialog = await openDialog()
  await within(dialog).findByText(/12 items/)
  const field = within(dialog).getByLabelText('Type delete list to confirm')
  const button = within(dialog).getByRole('button', { name: 'Delete list' })

  expect(button).toBeDisabled()
  await userEvent.type(field, 'delete{Enter}')
  expect(button).toBeDisabled()
  expect(deletes()).toBe(0)

  // As a phone may write it: with a capital and a space after it.
  await userEvent.clear(field)
  await userEvent.type(field, 'Delete list ')
  expect(button).toBeEnabled()
  const before = listReads()
  await userEvent.type(field, '{Enter}')

  expect(await screen.findByRole('heading', { level: 1, name: 'Website' })).toBeInTheDocument()
  expect(screen.getByTestId('location')).toHaveTextContent(`/o/acme/p/${WEBSITE.id}`)
  expect(deletes()).toBe(1)
  expect(listReads()).toBe(before)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('without access to the project the organization page opens', async () => {
  mockList({ projects: [] })
  const dialog = await openDialog()
  await within(dialog).findByText(/12 items/)
  await userEvent.type(within(dialog).getByLabelText('Type delete list to confirm'), 'delete list{Enter}')

  await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/o\/acme$/))
})

test('nothing can be deleted while what goes is unknown', async () => {
  const { deletes } = mockList({ deletion: apiError(500, 'server_error', 'Something broke') })
  const dialog = await openDialog()

  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Something broke')
  await userEvent.type(within(dialog).getByLabelText('Type delete list to confirm'), 'delete list{Enter}')

  expect(within(dialog).getByRole('button', { name: 'Delete list' })).toBeDisabled()
  expect(deletes()).toBe(0)
})

test('a refused delete shows the error and keeps the page', async () => {
  mockList({ answer: apiError(403, 'forbidden', 'This needs the admin role on the list') })
  const dialog = await openDialog()
  await within(dialog).findByText(/12 items/)
  await userEvent.type(within(dialog).getByLabelText('Type delete list to confirm'), 'delete list{Enter}')

  expect(await within(dialog).findByRole('alert')).toHaveTextContent('This needs the admin role on the list')
  expect(screen.getByTestId('location')).toHaveTextContent(PAGE)
})

test('an editor of the list is not offered to delete it', async () => {
  mockList({ list: { ...BACKLOG, role: 'editor', actions: ['read', 'change_items', 'comment', 'edit_list'] } })
  renderApp(PAGE)

  await userEvent.click(await screen.findByRole('button', { name: 'List options' }))
  expect(screen.getByRole('radio', { name: 'Standard' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Delete list…' })).not.toBeInTheDocument()
})
