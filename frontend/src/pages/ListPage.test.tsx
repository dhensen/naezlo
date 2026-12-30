import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import type { Schemas } from '../api/client'
import { ACME, ADA_IN_ORGS, apiError, BETA, item, json, mockApi, project, todoList } from '../test/api'
import { chooseAction, openItem, openMenu } from '../test/items'
import { renderApp } from '../test/render'

type Routes = Parameters<typeof mockApi>[0]
type Item = Schemas['ItemOut']

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const BACKLOG = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c1', 'Backlog', {
  mode: 'mixed',
  description: 'Everything else.',
})
const PAGE = `/o/acme/l/${BACKLOG.id}`
const AGENT = { kind: 'agent', id: '0190a000-0000-7000-8000-0000000000f1' } as const

const ME = { kind: 'user', id: ADA_IN_ORGS.user.id, name: ADA_IN_ORGS.user.name } as const
const GRACE_ASSIGNEE = { kind: 'user', id: '0190a000-0000-7000-8000-000000000002', name: 'Grace Hopper' } as const
const CLAUDE = { ...AGENT, name: 'Claude' } as const
const STRICT = { ...BACKLOG, assignment_required: true }

const MILK = item(BACKLOG, 'i1', 'Buy milk')
const BREAD = item(BACKLOG, 'i2', 'Bake bread', { position: 2, notes: 'Sourdough.' })
const EGGS = item(BACKLOG, 'i3', 'Boil eggs', { position: 3 })
const TEA = item(BACKLOG, 'i4', 'Make tea', {
  position: 4,
  status: 'done',
  completed_by: ME,
  completed_at: '2026-11-02T10:00:00Z',
})

function routes(list: Schemas['ListOut'] = BACKLOG, items: Item[] = [MILK, BREAD, EGGS, TEA]): Routes {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    [`GET /api/orgs/${ACME.id}/projects`]: json([WEBSITE]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/lists/${list.id}`]: json(list),
    [`GET /api/lists/${list.id}/items`]: json(items),
    [`GET /api/lists/${list.id}/assignees`]: json([ME, GRACE_ASSIGNEE, CLAUDE]),
    // No comments, for every item whose details are opened.
    ...Object.fromEntries(items.map((one) => [`GET /api/items/${one.id}/comments`, json([])])),
  }
}

/** The titles of the items in a list, top to bottom. */
function titles(listName = 'Open items') {
  return within(screen.getByRole('list', { name: listName }))
    .getAllByRole('listitem')
    .map((row) => row.querySelector('[data-title]')?.textContent)
}

async function openItems() {
  return screen.findByRole('list', { name: 'Open items' })
}

/** Opens the page's "⋯" menu and gives the radio of a display in it. */
async function displayOption(name: string) {
  const button = await screen.findByRole('button', { name: 'List options' })
  if (button.getAttribute('aria-expanded') !== 'true') {
    await userEvent.click(button)
  }
  return screen.getByRole('radio', { name })
}

/** A route that records the JSON bodies it gets and answers with `answer`. */
function recorded(answer: (body: never) => Response) {
  const bodies: unknown[] = []
  const route = async (request: Request) => {
    const body: unknown = request.method === 'DELETE' ? null : await request.json()
    bodies.push(body)
    return answer(body as never)
  }
  return { bodies, route }
}

test('shows the list with its mode, its project and its items; done items are folded away', async () => {
  mockApi(routes())
  renderApp(PAGE)

  expect(await screen.findByRole('heading', { level: 1, name: 'Backlog' })).toBeInTheDocument()
  const main = screen.getByRole('main')
  expect(within(main).getByText('Mixed')).toBeInTheDocument()
  expect(within(main).getByText('Everything else.')).toBeInTheDocument()
  expect(within(main).getByRole('link', { name: 'Website' })).toHaveAttribute('href', `/o/acme/p/${WEBSITE.id}`)

  await openItems()
  expect(titles()).toEqual(['Buy milk', 'Bake bread', 'Boil eggs'])
  expect(screen.queryByRole('note')).not.toBeInTheDocument()

  // The done ones are behind "Done (1)", struck through.
  expect(screen.queryByRole('list', { name: 'Done items' })).not.toBeInTheDocument()
  const toggle = screen.getByRole('button', { name: 'Done (1)' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const done = screen.getByRole('list', { name: 'Done items' })
  expect(within(done).getByText('Make tea')).toHaveClass('line-through')
  expect(within(done).getByRole('checkbox', { name: 'Mark Make tea as done' })).toBeChecked()
  expect(within(done).queryByRole('button', { name: /^Move/ })).not.toBeInTheDocument()
  await userEvent.click(toggle)
  expect(screen.queryByRole('list', { name: 'Done items' })).not.toBeInTheDocument()
})

test('Enter adds an item at the end and the field keeps the focus for the next one', async () => {
  let made = 0
  const post = recorded((body: { title: string }) => {
    made += 1
    return json(item(BACKLOG, `new-${made}`, body.title.trim(), { position: 4 + made }), 201)
  })
  mockApi({ ...routes(), [`POST /api/lists/${BACKLOG.id}/items`]: post.route })
  renderApp(PAGE)

  const input = await screen.findByRole('textbox', { name: 'Add an item' })
  await userEvent.type(input, ' Wash car {Enter}')
  expect(input).toHaveValue('')
  expect(input).toHaveFocus()
  await userEvent.type(input, 'Feed cat{Enter}')
  expect(input).toHaveFocus()

  await waitFor(() => expect(post.bodies).toEqual([{ title: ' Wash car ' }, { title: 'Feed cat' }]))
  await waitFor(() => expect(titles()).toEqual(['Buy milk', 'Bake bread', 'Boil eggs', 'Wash car', 'Feed cat']))
  // Stored: its controls work.
  expect(screen.getByRole('checkbox', { name: 'Mark Feed cat as done' })).toBeEnabled()

  // Nothing to add: no request.
  await userEvent.type(input, '   {Enter}')
  expect(post.bodies).toHaveLength(2)
})

test('the checkbox completes an item and reopens it', async () => {
  const patch = recorded((body: { status: 'open' | 'done' }) =>
    json({
      ...MILK,
      status: body.status,
      completed_by: body.status === 'done' ? ME : null,
      completed_at: body.status === 'done' ? '2026-11-03T10:00:00Z' : null,
    }),
  )
  mockApi({ ...routes(), [`PATCH /api/items/${MILK.id}`]: patch.route })
  renderApp(PAGE)

  await userEvent.click(await screen.findByRole('checkbox', { name: 'Mark Buy milk as done' }))
  await waitFor(() => expect(titles()).toEqual(['Bake bread', 'Boil eggs']))
  await userEvent.click(screen.getByRole('button', { name: 'Done (2)' }))
  expect(titles('Done items')).toEqual(['Buy milk', 'Make tea'])
  expect(patch.bodies).toEqual([{ status: 'done' }])

  await userEvent.click(screen.getByRole('checkbox', { name: 'Mark Buy milk as done' }))
  await waitFor(() => expect(titles()).toEqual(['Buy milk', 'Bake bread', 'Boil eggs']))
  expect(screen.getByRole('button', { name: 'Done (1)' })).toBeInTheDocument()
  expect(patch.bodies).toEqual([{ status: 'done' }, { status: 'open' }])
})

test('the title is edited in the opened item: Enter saves, Escape and an empty title do not', async () => {
  const patch = recorded((body: { title: string }) => json({ ...MILK, title: body.title }))
  mockApi({ ...routes(), [`PATCH /api/items/${MILK.id}`]: patch.route })
  renderApp(PAGE)

  await openItem('Buy milk')
  await userEvent.click(screen.getByRole('button', { name: 'Edit title of Buy milk' }))
  const field = screen.getByRole('textbox', { name: 'Title' })
  expect(field).toHaveFocus()
  expect(field).toHaveValue('Buy milk')
  await userEvent.clear(field)
  await userEvent.type(field, 'Buy oat milk{Enter}')

  const renamed = await screen.findByRole('button', { name: 'Edit title of Buy oat milk' })
  expect(renamed).toHaveFocus()
  expect(patch.bodies).toEqual([{ title: 'Buy oat milk' }])
  expect(titles()).toEqual(['Buy oat milk', 'Bake bread', 'Boil eggs'])

  // Escape leaves it as it was.
  await userEvent.click(renamed)
  await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), ' and sugar{Escape}')
  expect(screen.getByRole('button', { name: 'Edit title of Buy oat milk' })).toBeInTheDocument()
  // So does an empty title.
  await userEvent.click(screen.getByRole('button', { name: 'Edit title of Buy oat milk' }))
  await userEvent.clear(screen.getByRole('textbox', { name: 'Title' }))
  await userEvent.tab()
  expect(screen.getByRole('button', { name: 'Edit title of Buy oat milk' })).toBeInTheDocument()
  expect(patch.bodies).toHaveLength(1)
})

test('notes are edited in the opened item and saved when the field is left', async () => {
  const patch = recorded((body: { notes: string | null }) => json({ ...BREAD, notes: body.notes }))
  mockApi({ ...routes(), [`PATCH /api/items/${BREAD.id}`]: patch.route })
  renderApp(PAGE)

  const toggle = await screen.findByRole('button', { name: 'Details of Bake bread' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getAllByRole('img', { name: 'Has notes' })).toHaveLength(1)
  await openItem('Bake bread')
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const area = screen.getByRole('textbox', { name: 'Notes of Bake bread' })
  expect(area).toHaveValue('Sourdough.')

  // Escape keeps the old notes, and the item stays open.
  await userEvent.type(area, ' Gone{Escape}')
  expect(area).toHaveValue('Sourdough.')
  await userEvent.type(area, ' Two loaves.')
  expect(patch.bodies).toEqual([])
  await userEvent.tab()
  await waitFor(() => expect(patch.bodies).toEqual([{ notes: 'Sourdough. Two loaves.' }]))
  expect(area).toHaveValue('Sourdough. Two loaves.')

  // Emptied notes are removed. Closing the item saves what was typed too.
  await userEvent.clear(area)
  await userEvent.keyboard(' ')
  await userEvent.click(screen.getByRole('button', { name: 'Close details, back to Backlog' }))
  await waitFor(() => expect(patch.bodies).toEqual([{ notes: 'Sourdough. Two loaves.' }, { notes: null }]))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByRole('img', { name: 'Has notes' })).not.toBeInTheDocument()
})

test('deleting asks in the row first', async () => {
  const remove = recorded(() => new Response(null, { status: 204 }))
  mockApi({ ...routes(), [`DELETE /api/items/${BREAD.id}`]: remove.route })
  renderApp(PAGE)

  await chooseAction('Bake bread', 'Delete')
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(remove.bodies).toHaveLength(0)
  expect(titles()).toEqual(['Buy milk', 'Bake bread', 'Boil eggs'])

  await chooseAction('Bake bread', 'Delete')
  await userEvent.click(screen.getByRole('button', { name: 'Yes, delete' }))
  await waitFor(() => expect(titles()).toEqual(['Buy milk', 'Boil eggs']))
  await waitFor(() => expect(remove.bodies).toHaveLength(1))
})

test('deleting the opened item closes it', async () => {
  const remove = recorded(() => new Response(null, { status: 204 }))
  mockApi({ ...routes(), [`DELETE /api/items/${BREAD.id}`]: remove.route })
  renderApp(PAGE)

  const opened = await openItem('Bake bread')
  await userEvent.click(within(opened).getByRole('button', { name: 'More actions for Bake bread' }))
  await userEvent.click(within(opened).getByRole('button', { name: 'Delete' }))
  // Escape takes the question away, not the item.
  await userEvent.keyboard('{Escape}')
  expect(within(opened).queryByRole('button', { name: 'Yes, delete' })).not.toBeInTheDocument()
  await userEvent.click(within(opened).getByRole('button', { name: 'More actions for Bake bread' }))
  await userEvent.click(within(opened).getByRole('button', { name: 'Delete' }))
  await userEvent.click(within(opened).getByRole('button', { name: 'Yes, delete' }))

  await waitFor(() => expect(titles()).toEqual(['Buy milk', 'Boil eggs']))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.queryByText('That item is not in this list any more.')).not.toBeInTheDocument()
  expect(screen.getByTestId('location')).toHaveTextContent(PAGE)
  await waitFor(() => expect(remove.bodies).toHaveLength(1))
})

test('open items have a drag handle and move to the top or the bottom in one press', async () => {
  // A done item sits between the open ones: moving skips it.
  const tea = { ...TEA, position: 2 }
  const bread = { ...BREAD, position: 3 }
  const eggs = { ...EGGS, position: 4 }
  const moveMilk = recorded(() => json(MILK))
  const moveEggs = recorded(() => json(eggs))
  mockApi({
    ...routes(BACKLOG, [MILK, tea, bread, eggs]),
    [`POST /api/items/${MILK.id}/move`]: moveMilk.route,
    [`POST /api/items/${EGGS.id}/move`]: moveEggs.route,
  })
  renderApp(PAGE)

  // Every open item has a handle to drag it by; a done one has none.
  const handle = await screen.findByRole('button', { name: 'Move Buy milk' })
  expect(handle).toHaveAccessibleDescription(/press Space, then the up and down arrow keys/)
  expect(screen.getByRole('button', { name: 'Move Boil eggs' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Done (1)' }))
  expect(screen.queryByRole('button', { name: 'Move Make tea' })).not.toBeInTheDocument()
  expect(within(await openMenu('Make tea')).queryByRole('button', { name: /^Move to (top|bottom)/ })).not.toBeInTheDocument()
  // Already there: switched off.
  expect(within(await openMenu('Buy milk')).getByRole('button', { name: 'Move to top' })).toBeDisabled()
  expect(within(await openMenu('Boil eggs')).getByRole('button', { name: 'Move to bottom' })).toBeDisabled()

  const menu = await openMenu('Buy milk')
  within(menu).getByRole('button', { name: 'Move to bottom' }).focus()
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(titles()).toEqual(['Bake bread', 'Boil eggs', 'Buy milk']))
  // The keyboard stays with the item.
  expect(screen.getByRole('button', { name: 'More actions for Buy milk' })).toHaveFocus()
  await waitFor(() => expect(moveMilk.bodies).toEqual([{ before_item_id: null }]))

  await chooseAction('Boil eggs', 'Move to top')
  await waitFor(() => expect(titles()).toEqual(['Boil eggs', 'Bake bread', 'Buy milk']))
  // Before the bread, the first open item: the done tea stays where it is.
  await waitFor(() => expect(moveEggs.bodies).toEqual([{ before_item_id: BREAD.id }]))
})

test('a reader, and the focus display, have nothing to move items with', async () => {
  mockApi(routes({ ...BACKLOG, role: 'viewer', actions: ['read'] }))
  const { unmount } = renderApp(PAGE)
  await openItems()
  expect(screen.queryByRole('button', { name: 'Move Buy milk' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Move Buy milk to top' })).not.toBeInTheDocument()
  unmount()

  // The focus display works through the list in its order; the order is changed in the list view.
  mockApi(routes({ ...BACKLOG, display: 'focus' }))
  renderApp(PAGE)
  await userEvent.click(await screen.findByRole('button', { name: 'Show all items' }))
  expect(titles()).toEqual(['Buy milk', 'Bake bread', 'Boil eggs'])
  expect(screen.queryByRole('button', { name: 'Move Buy milk' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Move Buy milk to top' })).not.toBeInTheDocument()
})

test('a change shows before the server answers and is undone with a message when it is rejected', async () => {
  let answer: (response: Response) => void = () => {}
  const fetches = mockApi({
    ...routes(),
    [`PATCH /api/items/${MILK.id}`]: () => new Promise<Response>((resolve) => (answer = resolve)),
    [`POST /api/lists/${BACKLOG.id}/items`]: apiError(403, 'forbidden', 'You may not change the items of this list'),
  })
  renderApp(PAGE)

  await userEvent.click(await screen.findByRole('checkbox', { name: 'Mark Buy milk as done' }))
  // Shown as done while the request is still out.
  await waitFor(() => expect(titles()).toEqual(['Bake bread', 'Boil eggs']))
  expect(screen.getByRole('button', { name: 'Done (2)' })).toBeInTheDocument()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()

  answer(apiError(409, 'conflict', 'The item was changed by someone else'))
  expect(await screen.findByRole('alert')).toHaveTextContent('The item was changed by someone else')
  await waitFor(() => expect(titles()).toEqual(['Buy milk', 'Bake bread', 'Boil eggs']))
  expect(screen.getByRole('button', { name: 'Done (1)' })).toBeInTheDocument()
  // The items are asked for again after a rejection.
  const itemFetches = () =>
    fetches.mock.calls.filter(([request]) => request.method === 'GET' && request.url.endsWith('/items')).length
  await waitFor(() => expect(itemFetches()).toBe(2))

  // The next change clears the message; a rejected addition disappears again.
  await userEvent.type(screen.getByRole('textbox', { name: 'Add an item' }), 'Wash car{Enter}')
  expect(await screen.findByRole('alert')).toHaveTextContent('You may not change the items of this list')
  await waitFor(() => expect(titles()).toEqual(['Buy milk', 'Bake bread', 'Boil eggs']))
  await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('a viewer sees the list read-only', async () => {
  mockApi(routes({ ...BACKLOG, role: 'viewer', actions: ['read'] }))
  renderApp(PAGE)

  await openItems()
  expect(titles()).toEqual(['Buy milk', 'Bake bread', 'Boil eggs'])
  expect(screen.getByRole('note')).toHaveTextContent('You can read this list, but not change its items.')
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^(Move|Delete|Edit title)/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Add' })).not.toBeInTheDocument()

  // The details can be read: the notes, who added the item, the comments; no field to comment.
  await userEvent.click(screen.getByRole('button', { name: 'Details of Bake bread' }))
  expect(screen.getByText('Sourdough.')).toBeInTheDocument()
  expect(await screen.findByText('No comments yet.')).toBeInTheDocument()
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
})

test('an AI-only list is read-only for a person, with a notice that agents manage it', async () => {
  // Also for an admin: the API leaves `change_items` out.
  mockApi(routes({ ...BACKLOG, mode: 'ai_only', actions: ['read', 'edit_list', 'administer'] }))
  renderApp(PAGE)

  await openItems()
  expect(screen.getByRole('note')).toHaveTextContent(
    'AI agents manage this list. You can read it, but not change its items.',
  )
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^(Move|Delete|Edit title)/ })).not.toBeInTheDocument()
})

test('the opened item says whether an agent added or completed it; the rows do not', async () => {
  mockApi(
    routes(BACKLOG, [
      MILK,
      item(BACKLOG, 'i2', 'Write report', { position: 2, created_by: CLAUDE }),
      { ...TEA, position: 3, completed_by: CLAUDE },
    ]),
  )
  renderApp(PAGE)

  const report = await openItem('Write report')
  expect(within(await openItems()).queryByText(/agent/)).not.toBeInTheDocument()
  expect(within(report).getByRole('button', { name: /^Added by Claude \(agent\), / })).toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Done (1)' }))
  const tea = await openItem('Make tea')
  expect(within(tea).queryByText('Done by')).not.toBeInTheDocument()
  await userEvent.click(within(tea).getByRole('button', { name: /^Added by / }))
  expect(within(tea).getByText('Done by').parentElement).toHaveTextContent(/Claude\s*\(agent\)/)
})

test('an empty list says so, and a list without open items too', async () => {
  const all = routes(BACKLOG, [])
  mockApi(all)
  const { unmount } = renderApp(PAGE)
  expect(await screen.findByText('This list has no items yet.')).toBeInTheDocument()
  unmount()

  all[`GET /api/lists/${BACKLOG.id}/items`] = json([TEA])
  renderApp(PAGE)
  expect(await screen.findByText('Everything is done.')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Done (1)' })).toBeInTheDocument()
})

test('a list that does not exist for the user, or is of another organization, is not found', async () => {
  const all = routes()
  all[`GET /api/lists/${BACKLOG.id}`] = apiError(404, 'not_found', 'List not found')
  all[`GET /api/lists/${BACKLOG.id}/items`] = apiError(404, 'not_found', 'List not found')
  mockApi(all)
  const { unmount } = renderApp(PAGE)
  expect(await screen.findByRole('heading', { name: 'List not found' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Back to Acme' })).toHaveAttribute('href', '/o/acme')
  unmount()

  mockApi(routes())
  renderApp(`/o/beta-works/l/${BACKLOG.id}`)
  expect(await screen.findByRole('heading', { name: 'List not found' })).toBeInTheDocument()
})

test('without access to the project its name is shown, not a link', async () => {
  mockApi({ ...routes(), [`GET /api/orgs/${ACME.id}/projects`]: json([]) })
  renderApp(PAGE)

  await openItems()
  const main = screen.getByRole('main')
  expect(within(main).getByText('Website')).toBeInTheDocument()
  expect(within(main).queryByRole('link', { name: 'Website' })).not.toBeInTheDocument()
})

test('a list on the project page links to its own page', async () => {
  mockApi({
    ...routes(),
    [`GET /api/projects/${WEBSITE.id}`]: json(WEBSITE),
    [`GET /api/projects/${WEBSITE.id}/lists`]: json([BACKLOG]),
  })
  renderApp(`/o/acme/p/${WEBSITE.id}`)

  await userEvent.click(await screen.findByRole('link', { name: 'Backlog' }))
  expect(screen.getByTestId('location')).toHaveTextContent(PAGE)
  expect(await screen.findByRole('heading', { level: 1, name: 'Backlog' })).toBeInTheDocument()
})

test('an item is picked up from its menu, and given to someone else in the opened item', async () => {
  const put = recorded((body: { kind: 'user' | 'agent'; id: string }) =>
    json({ ...MILK, assignee: [ME, GRACE_ASSIGNEE, CLAUDE].find((assignee) => assignee.id === body.id) ?? null }),
  )
  const remove = recorded(() => json({ ...MILK, assignee: null }))
  mockApi({
    ...routes(),
    [`PUT /api/items/${MILK.id}/assignee`]: put.route,
    [`DELETE /api/items/${MILK.id}/assignee`]: remove.route,
  })
  renderApp(PAGE)

  // Nobody works on it: the row says nothing about that.
  const [milk] = within(await openItems()).getAllByRole('listitem')
  expect(within(milk).queryByText(/Assigned|Unassigned|Pick up/)).not.toBeInTheDocument()
  await waitFor(async () => {
    const menu = within(milk).queryByRole('group') ?? (await openMenu('Buy milk'))
    expect(within(menu).getByRole('button', { name: 'Pick up' })).toBeInTheDocument()
  })
  await userEvent.click(within(milk).getByRole('button', { name: 'Pick up' }))
  expect(await within(milk).findByText('You')).toBeInTheDocument()
  expect(within(await openMenu('Buy milk')).queryByRole('button', { name: 'Pick up' })).not.toBeInTheDocument()

  // "Assign to…" opens the item, at that field.
  await userEvent.click(within(milk).getByRole('button', { name: 'Assign to…' }))
  const select = await screen.findByRole('combobox', { name: 'Assignee of Buy milk' })
  expect(select).toHaveFocus()
  expect(select).toHaveValue(`user:${ME.id}`)
  expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual([
    'Unassigned',
    `${ME.name} (you)`,
    'Grace Hopper',
    'Claude (agent)',
  ])
  await userEvent.selectOptions(select, 'Claude (agent)')
  await waitFor(() => expect(select).toHaveValue(`agent:${CLAUDE.id}`))
  expect(within(milk).getByText('Claude')).toBeInTheDocument()
  expect(put.bodies).toEqual([
    { kind: 'user', id: ME.id },
    { kind: 'agent', id: CLAUDE.id },
  ])

  await userEvent.selectOptions(select, 'Unassigned')
  await waitFor(() => expect(remove.bodies).toHaveLength(1))
  expect(select).toHaveValue('')
  expect(screen.getByRole('button', { name: 'Pick up Buy milk' })).toBeInTheDocument()
})

test('where assignment is required only your own items can be ticked off', async () => {
  const items = [
    { ...MILK, assignee: ME },
    { ...BREAD, assignee: CLAUDE },
    EGGS,
    TEA,
  ]
  mockApi(routes(STRICT, items))
  renderApp(PAGE)

  await openItems()
  const main = screen.getByRole('main')
  expect(within(main).getByText('Assignment required')).toBeInTheDocument()
  expect(screen.getByRole('note')).toHaveTextContent('Only the assignee can complete an item in this list.')
  expect(screen.getByRole('checkbox', { name: 'Mark Buy milk as done' })).toBeEnabled()
  // Claude's item and the one nobody picked up yet: no checkbox.
  expect(screen.queryByRole('checkbox', { name: 'Mark Bake bread as done' })).not.toBeInTheDocument()
  expect(screen.queryByRole('checkbox', { name: 'Mark Boil eggs as done' })).not.toBeInTheDocument()
  expect(screen.getByText('Claude').parentElement).toHaveTextContent('Assigned to Claude (agent)')
  expect(await screen.findByRole('button', { name: 'Pick up Boil eggs' })).toBeInTheDocument()
  // A done item can be reopened by anyone.
  await userEvent.click(screen.getByRole('button', { name: 'Done (1)' }))
  expect(screen.getByRole('checkbox', { name: 'Mark Make tea as done' })).toBeChecked()
})

test('a viewer reads who an item is assigned to', async () => {
  const viewed = { ...BACKLOG, role: 'viewer', actions: ['read'] } satisfies Schemas['ListOut']
  mockApi(routes(viewed, [{ ...MILK, assignee: CLAUDE }, BREAD]))
  renderApp(PAGE)

  const rows = within(await openItems()).getAllByRole('listitem')
  expect(rows[0]).toHaveTextContent('Assigned to Claude (agent)')
  expect(rows[1]).not.toHaveTextContent('Assigned to')
  // No assignee picker; the display is in the menu.
  expect(screen.queryAllByRole('combobox')).toEqual([])
})

test('the dyslexia-friendly display keeps the whole list and says what it is', async () => {
  mockApi(routes({ ...BACKLOG, display: 'dyslexia' }))
  renderApp(PAGE)

  expect(await openItems()).toBeInTheDocument()
  expect(titles()).toEqual(['Buy milk', 'Bake bread', 'Boil eggs'])
  expect(screen.getByRole('main')).toHaveClass('easy-read')
  expect(await displayOption('Dyslexia-friendly')).toBeChecked()
  expect(screen.queryByRole('region', { name: 'Now' })).not.toBeInTheDocument()
})

test('the focus display shows one item; "Done" completes it and the next one comes', async () => {
  const api = routes({ ...BACKLOG, display: 'focus' })
  const patch = recorded(() => json({ ...MILK, status: 'done' }))
  api[`PATCH /api/items/${MILK.id}`] = patch.route
  mockApi(api)
  renderApp(PAGE)

  const now = await screen.findByRole('region', { name: 'Now' })
  expect(within(now).getByRole('heading', { name: 'Buy milk' })).toBeInTheDocument()
  expect(within(now).getByText('2 more after this.')).toBeInTheDocument()
  // The other items are not on the page until they are asked for.
  expect(screen.queryByRole('list', { name: 'Open items' })).not.toBeInTheDocument()
  expect(screen.queryByText('Bake bread')).not.toBeInTheDocument()
  // Nor is anything else: only the list's name, its menu and the card.
  expect(screen.getByRole('heading', { level: 1, name: 'Backlog' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'List options' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^Account:/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Website' })).not.toBeInTheDocument()
  expect(screen.queryByText('Mixed')).not.toBeInTheDocument()
  expect(screen.queryByText('Everything else.')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument()
  expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Add an item' })).not.toBeInTheDocument()
  expect(screen.queryByText(/of 4 done/)).not.toBeInTheDocument()

  await userEvent.click(within(now).getByRole('button', { name: 'Done: Buy milk' }))

  const next = await screen.findByRole('heading', { name: 'Bake bread' })
  expect(next).toBeInTheDocument()
  expect(screen.getByText('Sourdough.')).toBeInTheDocument()
  expect(screen.getByText('1 more after this.')).toBeInTheDocument()
  await waitFor(() => expect(patch.bodies).toEqual([{ status: 'done' }]))
})

test('in the focus display "Not now" goes to the next item and comes round again', async () => {
  mockApi(routes({ ...BACKLOG, display: 'focus' }))
  renderApp(PAGE)
  const shown = () => within(screen.getByRole('region', { name: 'Now' })).getByRole('heading').textContent

  await screen.findByRole('region', { name: 'Now' })
  expect(shown()).toBe('Buy milk')
  await userEvent.click(screen.getByRole('button', { name: 'Not now' }))
  expect(shown()).toBe('Bake bread')
  await userEvent.click(screen.getByRole('button', { name: 'Not now' }))
  expect(shown()).toBe('Boil eggs')
  await userEvent.click(screen.getByRole('button', { name: 'Not now' }))
  expect(shown()).toBe('Buy milk')
})

test('in the focus display "Show all items" brings the whole list and the page around it back', async () => {
  mockApi(routes({ ...BACKLOG, display: 'focus' }))
  renderApp(PAGE)

  const toggle = await screen.findByRole('button', { name: 'Show all items' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(toggle)

  expect(titles()).toEqual(['Buy milk', 'Bake bread', 'Boil eggs'])
  expect(screen.getByRole('button', { name: 'Done (1)' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^Account:/ })).toBeInTheDocument()
  expect(screen.getByRole('navigation', { name: 'Projects' })).toBeInTheDocument()
  expect(screen.getByRole('tablist', { name: 'Views of this list' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Add an item' })).toBeInTheDocument()
  expect(toggle).toHaveFocus()

  await userEvent.click(screen.getByRole('button', { name: 'Hide the other items' }))
  expect(screen.queryByRole('list', { name: 'Open items' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^Account:/ })).not.toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Now' })).toBeInTheDocument()
})

test('in the focus display an item is picked up first where assignment is required', async () => {
  const api = routes({ ...STRICT, display: 'focus' })
  const assign = recorded(() => json({ ...MILK, assignee: ME }))
  api[`PUT /api/items/${MILK.id}/assignee`] = assign.route
  mockApi(api)
  renderApp(PAGE)

  const now = await screen.findByRole('region', { name: 'Now' })
  expect(within(now).queryByRole('button', { name: 'Done: Buy milk' })).not.toBeInTheDocument()
  await userEvent.click(await within(now).findByRole('button', { name: 'Pick up Buy milk' }))

  expect(await within(now).findByRole('button', { name: 'Done: Buy milk' })).toBeInTheDocument()
  expect(within(now).queryByRole('button', { name: 'Pick up Buy milk' })).not.toBeInTheDocument()
})

test('everyone who can read the list chooses its display for themselves, on the page', async () => {
  const reader = { ...BACKLOG, role: 'viewer', actions: ['read'] } satisfies Schemas['ListOut']
  const api = routes(reader)
  const put = recorded((body: { display: string }) => json(body))
  api[`PUT /api/lists/${BACKLOG.id}/display`] = put.route
  mockApi(api)
  renderApp(PAGE)

  // The display is behind the "⋯" menu, not on the page itself.
  expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  expect(await displayOption('Standard')).toBeChecked()
  expect(screen.getByRole('group', { name: 'Display' })).toHaveTextContent('Only you see this choice.')
  const focus = screen.getByRole('radio', { name: 'Focus' })
  expect(focus).toHaveAccessibleDescription(/One item at a time/)
  await userEvent.click(focus)

  expect(await screen.findByRole('region', { name: 'Now' })).toBeInTheDocument()
  // The menu closed; the page is bare, but the menu is still there to change it back.
  expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  await waitFor(() => expect(put.bodies).toEqual([{ display: 'focus' }]))

  await userEvent.click(await displayOption('Dyslexia-friendly'))
  expect(screen.getByRole('main')).toHaveClass('easy-read')
  expect(screen.queryByRole('region', { name: 'Now' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^Account:/ })).toBeInTheDocument()
})

test('the "⋯" menu closes with Escape', async () => {
  mockApi(routes())
  renderApp(PAGE)

  await displayOption('Standard')
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'List options' })).toHaveAttribute('aria-expanded', 'false')
})

test('a display that cannot be saved goes back', async () => {
  const api = routes()
  api[`PUT /api/lists/${BACKLOG.id}/display`] = apiError(500, 'internal', 'Something went wrong')
  mockApi(api)
  renderApp(PAGE)

  await userEvent.click(await displayOption('Focus'))

  expect(await screen.findByRole('alert')).toHaveTextContent('The display could not be saved.')
  expect(screen.queryByRole('region', { name: 'Now' })).not.toBeInTheDocument()
  expect(await displayOption('Standard')).toBeChecked()
})

test('in the focus display "Not now" moves on, also when the item it comes back to was put off before', async () => {
  const api = routes({ ...BACKLOG, display: 'focus' })
  api[`PATCH /api/items/${EGGS.id}`] = json({ ...EGGS, status: 'done' })
  mockApi(api)
  renderApp(PAGE)
  await screen.findByRole('region', { name: 'Now' })
  // The card is made anew for every item: look it up each time.
  const now = () => screen.getByRole('region', { name: 'Now' })
  const shown = () => within(now()).getByRole('heading').textContent

  await userEvent.click(within(now()).getByRole('button', { name: 'Not now' }))
  await userEvent.click(within(now()).getByRole('button', { name: 'Not now' }))
  expect(shown()).toBe('Boil eggs')
  await userEvent.click(within(now()).getByRole('button', { name: 'Done: Boil eggs' }))
  // Milk and bread were both put off: the round starts again with milk.
  await waitFor(() => expect(shown()).toBe('Buy milk'))

  await userEvent.click(within(now()).getByRole('button', { name: 'Not now' }))
  expect(shown()).toBe('Bake bread')
  await userEvent.click(within(now()).getByRole('button', { name: 'Not now' }))
  expect(shown()).toBe('Buy milk')
})

test('in the focus display the keyboard stays with the item that comes next', async () => {
  const api = routes({ ...BACKLOG, display: 'focus' }, [MILK, BREAD])
  api[`PATCH /api/items/${MILK.id}`] = json({ ...MILK, status: 'done' })
  api[`PATCH /api/items/${BREAD.id}`] = json({ ...BREAD, status: 'done' })
  mockApi(api)
  renderApp(PAGE)
  await screen.findByRole('region', { name: 'Now' })
  // The card is made anew for every item: look it up each time.
  const now = () => screen.getByRole('region', { name: 'Now' })

  await userEvent.click(within(now()).getByRole('button', { name: 'Not now' }))
  expect(within(now()).getByRole('heading', { name: 'Bake bread' })).toHaveFocus()

  await userEvent.click(within(now()).getByRole('button', { name: 'Done: Bake bread' }))
  await waitFor(() => expect(within(now()).getByRole('heading', { name: 'Buy milk' })).toHaveFocus())

  await userEvent.keyboard('{Tab}{Enter}')
  await waitFor(() => expect(screen.getByText('Everything is done.')).toHaveFocus())
})

test('in the focus display adding an item is behind "Show all items"', async () => {
  const api = routes({ ...BACKLOG, display: 'focus' })
  api[`POST /api/lists/${BACKLOG.id}/items`] = recorded((body: { title: string }) =>
    json(item(BACKLOG, 'i9', body.title, { position: 5 }), 201),
  ).route
  mockApi(api)
  renderApp(PAGE)
  await screen.findByRole('region', { name: 'Now' })
  expect(screen.queryByRole('textbox', { name: 'Add an item' })).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Show all items' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Add an item' }), 'Walk the dog{Enter}')

  await waitFor(() => expect(titles()).toContain('Walk the dog'))
  expect(within(screen.getByRole('region', { name: 'Now' })).getByRole('heading')).toHaveTextContent('Buy milk')
})

test('in the focus display an empty list can still get its first item', async () => {
  mockApi(routes({ ...BACKLOG, display: 'focus' }, []))
  renderApp(PAGE)

  expect(await screen.findByText('This list has no items yet.')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: 'Add an item' })).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Show all items' }))
  expect(screen.getByRole('textbox', { name: 'Add an item' })).toBeInTheDocument()
})

test('the arrow keys go through the displays without closing the menu', async () => {
  const api = routes()
  const put = recorded((body: { display: string }) => json(body))
  api[`PUT /api/lists/${BACKLOG.id}/display`] = put.route
  mockApi(api)
  renderApp(PAGE)

  ;(await displayOption('Standard')).focus()
  await userEvent.keyboard('{ArrowDown}')
  expect(screen.getByRole('radio', { name: 'Dyslexia-friendly' })).toBeChecked()
  await userEvent.keyboard('{ArrowDown}')
  expect(screen.getByRole('radio', { name: 'Focus' })).toBeChecked()
  expect(screen.getByRole('radio', { name: 'Focus' })).toHaveFocus()
  expect(await screen.findByRole('region', { name: 'Now' })).toBeInTheDocument()
  await waitFor(() => expect(put.bodies).toEqual([{ display: 'dyslexia' }, { display: 'focus' }]))

  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('radio')).not.toBeInTheDocument()
})

test('"Show all items" shows the items, also when the address still names the Activity tab', async () => {
  mockApi(routes({ ...BACKLOG, display: 'focus' }))
  renderApp(`${PAGE}?tab=activity`)

  await userEvent.click(await screen.findByRole('button', { name: 'Show all items' }))
  expect(titles()).toEqual(['Buy milk', 'Bake bread', 'Boil eggs'])
  expect(screen.getByRole('tab', { name: 'Items' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByTestId('location')).not.toHaveTextContent('tab=activity')
})

test('"List not found" keeps the app around it, also for a list in the focus display', async () => {
  const other = todoList(project(BETA, '0190a000-0000-7000-8000-0000000000b2', 'Elsewhere'), BACKLOG.id, 'Secret', {
    display: 'focus',
  })
  mockApi(routes(other))
  renderApp(PAGE)

  expect(await screen.findByRole('heading', { name: 'List not found' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /^Account:/ })).toBeInTheDocument()
})

test('the sidebar counts again after an item is done', async () => {
  const api = routes()
  let open = 3
  api[`GET /api/orgs/${ACME.id}/projects`] = () => json([{ ...WEBSITE, open_item_count: open }])
  api[`PATCH /api/items/${MILK.id}`] = () => {
    open = 2
    return json({ ...MILK, status: 'done' })
  }
  mockApi(api)
  renderApp(PAGE)

  const sidebar = await screen.findByRole('navigation', { name: 'Projects' })
  expect(await within(sidebar).findByRole('link', { name: 'Website' })).toHaveAccessibleDescription('3 open items')
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Mark Buy milk as done' }))
  await waitFor(() =>
    expect(within(sidebar).getByRole('link', { name: 'Website' })).toHaveAccessibleDescription('2 open items'),
  )
})

test('the list settings are changed from the list page', async () => {
  const patch = recorded((body: { assignment_required: boolean }) => json({ ...BACKLOG, ...body }))
  mockApi({ ...routes(), [`PATCH /api/lists/${BACKLOG.id}`]: patch.route })
  renderApp(PAGE)

  await userEvent.click(await screen.findByRole('button', { name: 'Edit list' }))
  const dialog = screen.getByRole('dialog', { name: 'Edit list' })
  await userEvent.click(within(dialog).getByRole('checkbox', { name: /Assignment required/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(patch.bodies).toEqual([{ assignment_required: true }])
  expect(screen.getByText('Assignment required')).toBeInTheDocument()
})

test('a viewer gets no "Edit list" button', async () => {
  mockApi(routes({ ...BACKLOG, role: 'viewer', actions: ['read'] }))
  renderApp(PAGE)

  await openItems()
  expect(screen.queryByRole('button', { name: 'Edit list' })).not.toBeInTheDocument()
})

test('an item opens in the address: closing and "back" lead to the list, another item takes its place', async () => {
  mockApi(routes())
  renderApp(PAGE)
  const location = () => screen.getByTestId('location').textContent

  const milk = await openItem('Buy milk')
  expect(location()).toBe(`${PAGE}?item=${MILK.id}`)
  expect(milk).toHaveFocus()
  await openItem('Bake bread')
  expect(location()).toBe(`${PAGE}?item=${BREAD.id}`)
  expect(screen.getAllByRole('dialog')).toHaveLength(1)

  // Escape closes it, and the keyboard is back at its row.
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(location()).toBe(PAGE))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Details of Bake bread' })).toHaveFocus()

  // Pressing the row again closes it as well.
  await openItem('Buy milk')
  await userEvent.click(screen.getByRole('button', { name: 'Details of Buy milk' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  await waitFor(() => expect(location()).toBe(PAGE))
})

test('a comment that was not sent is still there after another item was looked at', async () => {
  mockApi(routes())
  renderApp(PAGE)

  await openItem('Buy milk')
  await userEvent.type(screen.getByRole('textbox', { name: 'Comment on Buy milk' }), 'Two litres')
  await openItem('Bake bread')
  expect(screen.getByRole('textbox', { name: 'Comment on Bake bread' })).toHaveValue('')
  await openItem('Buy milk')
  expect(screen.getByRole('textbox', { name: 'Comment on Buy milk' })).toHaveValue('Two litres')
})
