import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import type { Schemas } from '../api/client'
import { ACME, ADA_IN_ORGS, apiError, auditEvent, BETA, item, json, mockApi, project, todoList } from '../test/api'
import { chooseAction, openItem, openMenu } from '../test/items'
import { renderApp } from '../test/render'

// "Move to another list…": the dialog, what happens to the page, and an opened item that is
// in another list by now.

type Item = Schemas['ItemOut']
type Assignee = Schemas['AssigneeOut']

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const HOME = project(ACME, '0190a000-0000-7000-8000-0000000000b2', 'Household')
const INBOX = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c1', 'Inbox', { mode: 'mixed' })
const LATER = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c2', 'Later')
const GROCERIES = todoList(HOME, '0190a000-0000-7000-8000-0000000000c3', 'Groceries')
const ROBOTS = todoList(HOME, '0190a000-0000-7000-8000-0000000000c4', 'Robots', { mode: 'ai_only' })
const PAGE = `/o/acme/l/${INBOX.id}`

const GRACE: Assignee = { kind: 'user', id: 'u2', name: 'Grace Hopper' }
const CLAUDE: Assignee = { kind: 'agent', id: 'a1', name: 'Claude' }

const PARTY = item(INBOX, 'p', 'Party')
const CAKE = item(INBOX, 'c', 'Cake', { parent_id: 'p', position: 2 })
const TAXES = item(INBOX, 't', 'Taxes', { position: 3 })
const ALL = [PARTY, CAKE, TAXES]

function choice(list: Schemas['ListOut'], of: Schemas['ProjectOut'], actions = list.actions) {
  return { id: list.id, name: list.name, project_id: of.id, project_name: of.name, actions }
}

const LISTS = [
  choice(INBOX, WEBSITE),
  choice(LATER, WEBSITE),
  choice(GROCERIES, HOME),
  choice(ROBOTS, HOME, ['read', 'comment']),
]

function routes(items: Item[], list = INBOX) {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    [`GET /api/orgs/${ACME.id}/projects`]: json([WEBSITE, HOME]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/orgs/${ACME.id}/lists`]: json(LISTS),
    [`GET /api/projects/${WEBSITE.id}/lists`]: json([list, LATER]),
    [`GET /api/projects/${HOME.id}/lists`]: json([GROCERIES]),
    [`GET /api/lists/${INBOX.id}`]: json(list),
    [`GET /api/lists/${INBOX.id}/items`]: json(items),
    [`GET /api/lists/${INBOX.id}/assignees`]: json([GRACE, CLAUDE]),
    [`GET /api/lists/${GROCERIES.id}/assignees`]: json([CLAUDE]),
    [`GET /api/lists/${LATER.id}/assignees`]: json([GRACE, CLAUDE]),
  }
}

test('an item goes to a list of another project, and the page links to it there', async () => {
  const bodies: unknown[] = []
  mockApi({
    ...routes(ALL),
    'POST /api/items/p/move-to-list': async (request: Request) => {
      bodies.push(await request.json())
      return json({ ...PARTY, list_id: GROCERIES.id })
    },
    [`GET /api/lists/${GROCERIES.id}`]: json(GROCERIES),
    [`GET /api/lists/${GROCERIES.id}/items`]: json([{ ...PARTY, list_id: GROCERIES.id }]),
    'GET /api/items/p/comments': json([]),
  })
  renderApp(PAGE)

  await chooseAction('Party', 'Move to another list…')
  const dialog = screen.getByRole('dialog', { name: 'Move Party to another list' })
  // Grouped by project; without the list it is in and those where the user cannot change items.
  const website = await within(dialog).findByRole('group', { name: 'Website' })
  expect(within(website).getAllByRole('option').map((each) => each.textContent)).toEqual(['Later'])
  const household = within(dialog).getByRole('group', { name: 'Household' })
  expect(within(household).getAllByRole('option').map((each) => each.textContent)).toEqual(['Groceries'])
  expect(within(dialog).getByText('Its subtask goes with it.')).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Move' })).toBeDisabled()

  // The name of the project finds its lists.
  await userEvent.type(within(dialog).getByRole('combobox', { name: 'List' }), 'house{Enter}')
  expect(within(dialog).getAllByRole('option')).toHaveLength(1)
  await userEvent.keyboard('{Enter}')

  await waitFor(() => expect(bodies).toEqual([{ list_id: GROCERIES.id }]))
  const note = await screen.findByRole('note')
  expect(note).toHaveTextContent('Moved “Party” to Groceries.')
  expect(screen.queryByRole('button', { name: 'Details of Party' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Details of Cake' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Details of Taxes' })).toBeInTheDocument()

  const link = within(note).getByRole('link', { name: 'Groceries' })
  // The row that had the focus is gone.
  expect(link).toHaveFocus()
  await userEvent.click(link)
  expect(await screen.findByRole('heading', { name: 'Groceries', level: 1 })).toBeInTheDocument()
  expect(await screen.findByRole('dialog', { name: 'Details of Party' })).toBeInTheDocument()
})

test('an opened item closes when it moves away, and the note can be dismissed', async () => {
  mockApi({
    ...routes(ALL),
    'GET /api/items/c/comments': json([]),
    'POST /api/items/c/move-to-list': json({ ...CAKE, list_id: LATER.id, parent_id: null }),
  })
  renderApp(PAGE)

  const opened = await openItem('Cake')
  await userEvent.click(within(opened).getByRole('button', { name: 'More actions for Cake' }))
  await userEvent.click(within(opened).getByRole('button', { name: 'Move to another list…' }))
  const dialog = screen.getByRole('dialog', { name: 'Move Cake to another list' })
  expect(within(dialog).getByText('It becomes an item of its own there.')).toBeInTheDocument()
  await userEvent.click(await within(dialog).findByRole('option', { name: 'Later' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Move' }))

  expect(await screen.findByText(/^Moved “Cake” to/)).toBeInTheDocument()
  expect(screen.queryByRole('dialog', { name: 'Details of Cake' })).not.toBeInTheDocument()
  expect(screen.getByTestId('location')).toHaveTextContent(PAGE)
  expect(screen.getByTestId('location')).not.toHaveTextContent('item=')
  expect(screen.queryByText(/That item is/)).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByText(/^Moved “Cake” to/)).not.toBeInTheDocument()
})

test('it says who will be taken off before the move', async () => {
  const items = [{ ...PARTY, assignee: CLAUDE }, { ...CAKE, assignee: GRACE }, TAXES]
  mockApi(routes(items))
  renderApp(PAGE)

  await chooseAction('Party', 'Move to another list…')
  const dialog = screen.getByRole('dialog', { name: 'Move Party to another list' })
  await userEvent.click(await within(dialog).findByRole('option', { name: 'Groceries' }))
  // Claude can go on with it there, Grace cannot.
  expect(
    await within(dialog).findByText(
      'Grace Hopper cannot change items in Groceries. Moving it there leaves “Cake” unassigned.',
    ),
  ).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Move' })).toBeEnabled()

  await userEvent.click(within(dialog).getByRole('option', { name: 'Later' }))
  await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Move' })).toBeEnabled())
  expect(within(dialog).queryByText(/unassigned/)).not.toBeInTheDocument()
})

test('a move that is refused puts the item back', async () => {
  mockApi({
    ...routes(ALL),
    'POST /api/items/t/move-to-list': apiError(404, 'not_found', 'List not found'),
  })
  renderApp(PAGE)

  await chooseAction('Taxes', 'Move to another list…')
  await userEvent.click(await screen.findByRole('option', { name: 'Later' }))
  await userEvent.click(screen.getByRole('button', { name: 'Move' }))

  expect(await screen.findByRole('alert')).toHaveTextContent('List not found')
  expect(await screen.findByRole('button', { name: 'Details of Taxes' })).toBeInTheDocument()
  expect(screen.queryByText(/^Moved/)).not.toBeInTheDocument()
})

test('without another list there is nothing to choose, and a reader does not get the action', async () => {
  mockApi({ ...routes([TAXES]), [`GET /api/orgs/${ACME.id}/lists`]: json([LISTS[0], LISTS[3]]) })
  const { unmount } = renderApp(PAGE)

  await chooseAction('Taxes', 'Move to another list…')
  expect(await screen.findByText('There is no other list where you can change items.')).toBeInTheDocument()
  unmount()

  mockApi(routes([TAXES], { ...INBOX, role: 'viewer', actions: ['read'] }))
  renderApp(PAGE)
  const menu = await openMenu('Taxes')
  expect(within(menu).queryByRole('button', { name: 'Move to another list…' })).not.toBeInTheDocument()
})

test('an opened item that is in another list by now links to it there', async () => {
  mockApi({
    ...routes([TAXES]),
    'GET /api/items/p/location': json({ list_id: GROCERIES.id, organization_slug: 'acme' }),
  })
  renderApp(`${PAGE}?item=p`)

  const note = await screen.findByRole('note')
  expect(note).toHaveTextContent('That item is in another list now.')
  expect(within(note).getByRole('link', { name: 'Open it there' })).toHaveAttribute(
    'href',
    `/o/acme/l/${GROCERIES.id}?item=p`,
  )
})

test('the activity log names the other list when the reader can see it', async () => {
  const moved = (id: string, to: string) =>
    auditEvent(INBOX, 'item.moved_to_list', { title: 'Party', from_list_id: INBOX.id, to_list_id: to }, { id })
  mockApi({
    ...routes([TAXES], { ...INBOX, role: 'admin' }),
    [`GET /api/lists/${INBOX.id}/audit`]: json({
      events: [moved('e2', GROCERIES.id), moved('e1', 'hidden')],
      next_cursor: null,
    }),
  })
  renderApp(`${PAGE}?tab=activity`)

  expect(await screen.findByText(/moved "Party" to the list "Groceries"/)).toBeInTheDocument()
  expect(screen.getByText(/moved "Party" to another list/)).toBeInTheDocument()
})
