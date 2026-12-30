import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'

import type { Schemas } from '../api/client'
import { addSubtask, applyItemChange, moveAmongOpen, moveAmongSubtasks, possibleParents, workableItems } from '../items/hooks'
import type { ItemChange } from '../items/hooks'
import { ACME, ADA, ADA_IN_ORGS, apiError, BETA, item, json, mockApi, project, todoList } from '../test/api'
import { chooseAction, openItem, openMenu } from '../test/items'
import { renderApp } from '../test/render'

// Subtasks: items with a parent, shown in the row of that item.

type Item = Schemas['ItemOut']

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const INBOX = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c2', 'Inbox', { mode: 'mixed' })
const PAGE = `/o/acme/l/${INBOX.id}`
const USER = { id: ADA.user.id, name: ADA.user.name }
const DONE: Partial<Item> = {
  status: 'done',
  completed_by: { kind: 'user', ...USER },
  completed_at: '2026-11-02T10:00:00Z',
}

const PARTY = item(INBOX, 'p', 'Party')
const CAKE = item(INBOX, 'c', 'Cake', { parent_id: 'p', position: 2 })
const MUSIC = item(INBOX, 'm', 'Music', { parent_id: 'p', position: 3 })
const TAXES = item(INBOX, 't', 'Taxes', { position: 4 })
const ALL = [PARTY, CAKE, MUSIC, TAXES]

function routes(items: Item[], list = INBOX) {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    [`GET /api/orgs/${ACME.id}/projects`]: json([WEBSITE]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/projects/${WEBSITE.id}/lists`]: json([list]),
    [`GET /api/lists/${INBOX.id}`]: json(list),
    [`GET /api/lists/${INBOX.id}/items`]: json(items),
    [`GET /api/lists/${INBOX.id}/assignees`]: json([]),
  }
}

describe('changes of the items in the cache', () => {
  const after = (items: Item[], change: ItemChange | null) => {
    expect(change).not.toBeNull()
    const result = applyItemChange(items, change!, USER)
    expect(result.map((each) => each.position)).toEqual(result.map((_, index) => index + 1))
    return result.map((each) => each.title)
  }

  test('a new subtask goes after the other subtasks of its item', () => {
    expect(after(ALL, addSubtask(PARTY, 'Guests'))).toEqual(['Party', 'Cake', 'Music', 'Guests', 'Taxes'])
    expect(after(ALL, addSubtask(TAXES, 'Receipts'))).toEqual(['Party', 'Cake', 'Music', 'Taxes', 'Receipts'])
  })

  test('an item moves and goes with its subtasks', () => {
    expect(after(ALL, moveAmongOpen(ALL, PARTY, 1))).toEqual(['Taxes', 'Party', 'Cake', 'Music'])
    expect(after(ALL, moveAmongOpen(ALL, TAXES, 0))).toEqual(['Taxes', 'Party', 'Cake', 'Music'])
    expect(after(ALL, { kind: 'delete', item: PARTY })).toEqual(['Taxes'])
    const list = { id: 'l2', name: 'Later', project_id: 'p2', project_name: 'Household', actions: [] }
    expect(after(ALL, { kind: 'toList', item: PARTY, list })).toEqual(['Taxes'])
    expect(after(ALL, { kind: 'toList', item: CAKE, list })).toEqual(['Party', 'Music', 'Taxes'])
  })

  test('a subtask moves among the subtasks of its item', () => {
    expect(moveAmongSubtasks(ALL, CAKE, 1)).toMatchObject({ kind: 'move', beforeItemId: null })
    expect(after(ALL, moveAmongSubtasks(ALL, CAKE, 1))).toEqual(['Party', 'Music', 'Cake', 'Taxes'])
    expect(after(ALL, moveAmongSubtasks(ALL, MUSIC, 0))).toEqual(['Party', 'Music', 'Cake', 'Taxes'])
    expect(moveAmongSubtasks(ALL, MUSIC, 1)).toBeNull()
  })

  test('an item goes under another one, and back', () => {
    const under = (one: Item, parent: Item | null): ItemChange => ({ kind: 'parent', item: one, parent })
    expect(after(ALL, under(TAXES, PARTY))).toEqual(['Party', 'Cake', 'Music', 'Taxes'])
    expect(after(ALL, under(CAKE, TAXES))).toEqual(['Party', 'Music', 'Taxes', 'Cake'])
    expect(after(ALL, under(CAKE, null))).toEqual(['Party', 'Music', 'Cake', 'Taxes'])

    // Applied twice, or confirmed by the server: the same list.
    const once = applyItemChange(ALL, under(CAKE, null), USER)
    expect(once.map((each) => each.parent_id)).toEqual([null, 'p', null, null])
    expect(applyItemChange(once, under(CAKE, null), USER)).toEqual(once)
    const saved = { ...CAKE, parent_id: null, position: 3 }
    expect(applyItemChange(once, under(CAKE, null), USER, saved)).toEqual(once)
  })

  test('an item can go under the open items that are no subtask, a done one also under done ones', () => {
    const shed = { ...item(INBOX, 's', 'Shed', { position: 5 }), ...DONE }
    const all = [...ALL, shed]
    const titles = (one: Item) => possibleParents(all, one).map((each) => each.title)
    expect(titles(TAXES)).toEqual(['Party'])
    expect(titles(CAKE)).toEqual(['Taxes'])
    expect(titles({ ...CAKE, ...DONE })).toEqual(['Taxes', 'Shed'])
  })

  test('reopening a subtask reopens its item', () => {
    const done = [PARTY, CAKE, MUSIC].map((each) => ({ ...each, ...DONE }))
    const result = applyItemChange(done, { kind: 'update', item: done[1], patch: { status: 'open' } }, USER)
    expect(result.map((each) => each.status)).toEqual(['open', 'open', 'done'])
  })

  test('subtasks are worked on before their item', () => {
    expect(workableItems(ALL).map((each) => each.title)).toEqual(['Cake', 'Music', 'Taxes'])
    expect(workableItems([PARTY, { ...CAKE, ...DONE }, TAXES]).map((each) => each.title)).toEqual(['Party', 'Taxes'])
  })
})

test('subtasks are shown under their item and can be hidden', async () => {
  mockApi(routes([PARTY, { ...CAKE, ...DONE }, MUSIC, TAXES]))
  renderApp(PAGE)

  const subtasks = await screen.findByRole('list', { name: 'Subtasks of Party' })
  expect(within(subtasks).getAllByRole('listitem')).toHaveLength(2)
  expect(screen.getByText('1 of 4 done')).toBeInTheDocument()
  // The done subtask stays with its open item: there is no "Done" section for it.
  expect(screen.queryByRole('button', { name: /^Done/ })).not.toBeInTheDocument()
  // A subtask has no subtasks.
  expect(within(await openMenu('Party')).getByRole('button', { name: 'Add a subtask' })).toBeInTheDocument()
  expect(within(await openMenu('Music')).queryByRole('button', { name: 'Add a subtask' })).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Subtasks of Party: 1 of 2 done' }))
  expect(screen.queryByRole('list', { name: 'Subtasks of Party' })).not.toBeInTheDocument()
})

test('subtasks are added one after another', async () => {
  const bodies: unknown[] = []
  mockApi({
    ...routes([PARTY, TAXES]),
    [`POST /api/lists/${INBOX.id}/items`]: async (request: Request) => {
      const body = (await request.json()) as { title: string }
      bodies.push(body)
      return json(item(INBOX, body.title, body.title, { parent_id: 'p', position: 1 + bodies.length }), 201)
    },
  })
  renderApp(PAGE)

  await chooseAction('Party', 'Add a subtask')
  const field = screen.getByRole('textbox', { name: 'New subtask of Party' })
  expect(field).toHaveFocus()
  await userEvent.type(field, 'Cake{Enter}Music{Enter}')

  await waitFor(() =>
    expect(bodies).toEqual([
      { title: 'Cake', parent_id: 'p' },
      { title: 'Music', parent_id: 'p' },
    ]),
  )
  const subtasks = screen.getByRole('list', { name: 'Subtasks of Party' })
  expect(within(subtasks).getAllByRole('button', { name: /^Details of/ }).map((each) => each.textContent)).toEqual([
    'Cake',
    'Music',
  ])
  await userEvent.type(field, '{Escape}')
  expect(screen.queryByRole('textbox', { name: 'New subtask of Party' })).not.toBeInTheDocument()
})

test('ticking an item with open subtasks asks, and completes the subtasks first', async () => {
  const completed: string[] = []
  const complete = (each: Item) => () => {
    completed.push(each.title)
    return json({ ...each, ...DONE })
  }
  mockApi({
    ...routes(ALL),
    'PATCH /api/items/c': complete(CAKE),
    'PATCH /api/items/m': complete(MUSIC),
    'PATCH /api/items/p': complete(PARTY),
  })
  renderApp(PAGE)

  const tick = await screen.findByRole('checkbox', { name: 'Mark Party as done' })
  await userEvent.click(tick)
  expect(tick).not.toBeChecked()
  expect(screen.getByText('2 subtasks are still open.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(completed).toEqual([])

  await userEvent.click(tick)
  await userEvent.click(screen.getByRole('button', { name: 'Complete all' }))
  await waitFor(() => expect(completed).toEqual(['Cake', 'Music', 'Party']))
  expect(await screen.findByRole('button', { name: 'Done (1)' })).toBeInTheDocument()
})

test('where only the assignee completes an item, the subtasks of others are not completed along', async () => {
  const me = { kind: 'user' as const, ...USER }
  const list = { ...INBOX, assignment_required: true }
  mockApi(routes([{ ...PARTY, assignee: me }, { ...CAKE, assignee: me }, MUSIC], list))
  renderApp(PAGE)

  await userEvent.click(await screen.findByRole('checkbox', { name: 'Mark Party as done' }))
  expect(screen.getByText('2 subtasks are still open. Complete them first.')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Complete all' })).not.toBeInTheDocument()
})

test('an item is made a subtask of an item that is searched for', async () => {
  const bodies: unknown[] = []
  mockApi({
    ...routes([...ALL, item(INBOX, 'g', 'Garden', { position: 5 })]),
    'PUT /api/items/t/parent': async (request: Request) => {
      bodies.push(await request.json())
      return json({ ...TAXES, parent_id: 'p' })
    },
  })
  renderApp(PAGE)

  // An item with subtasks cannot become one.
  expect(within(await openMenu('Party')).queryByRole('button', { name: 'Make a subtask of…' })).not.toBeInTheDocument()
  await chooseAction('Taxes', 'Make a subtask of…')
  const dialog = screen.getByRole('dialog', { name: 'Make Taxes a subtask' })
  const field = within(dialog).getByRole('combobox', { name: 'Item' })
  expect(field).toHaveFocus()
  expect(within(dialog).getAllByRole('option').map((each) => each.textContent)).toEqual(['Party', 'Garden'])
  expect(within(dialog).getByRole('button', { name: 'Make a subtask' })).toBeDisabled()

  await userEvent.type(field, 'nothing')
  expect(within(dialog).getByText('Nothing matches “nothing”.')).toBeInTheDocument()
  await userEvent.clear(field)
  // Enter picks the match, and once more confirms it.
  await userEvent.type(field, 'par{Enter}')
  expect(within(dialog).getByRole('option', { name: 'Party' })).toHaveAttribute('aria-selected', 'true')
  await userEvent.keyboard('{Enter}')

  expect(dialog).not.toBeInTheDocument()
  await waitFor(() => expect(bodies).toEqual([{ parent_id: 'p' }]))
  const subtasks = screen.getByRole('list', { name: 'Subtasks of Party' })
  expect(within(subtasks).getByRole('button', { name: 'Details of Taxes' })).toBeInTheDocument()
})

test('a subtask goes to another item, or becomes an item of its own', async () => {
  const bodies: unknown[] = []
  mockApi({
    ...routes(ALL),
    'PUT /api/items/c/parent': async (request: Request) => {
      const body = (await request.json()) as { parent_id: string | null }
      bodies.push(body)
      return json({ ...CAKE, ...body })
    },
  })
  renderApp(PAGE)

  await chooseAction('Cake', 'Move to another item…')
  const dialog = screen.getByRole('dialog', { name: 'Move Cake to another item' })
  await userEvent.click(within(dialog).getByRole('option', { name: 'Taxes' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Move' }))
  const subtasks = await screen.findByRole('list', { name: 'Subtasks of Taxes' })
  expect(within(subtasks).getByRole('button', { name: 'Details of Cake' })).toBeInTheDocument()

  await chooseAction('Cake', 'Make it an item of its own')
  await waitFor(() => expect(screen.queryByRole('list', { name: 'Subtasks of Taxes' })).not.toBeInTheDocument())
  expect(screen.getByRole('button', { name: 'More actions for Cake' })).toHaveFocus()
  await waitFor(() => expect(bodies).toEqual([{ parent_id: 't' }, { parent_id: null }]))
})

test('a refused parent puts the item back and says why', async () => {
  mockApi({
    ...routes(ALL),
    'PUT /api/items/c/parent': apiError(409, 'parent_is_done', 'The item is done.'),
  })
  renderApp(PAGE)

  await chooseAction('Cake', 'Make it an item of its own')
  expect(await screen.findByRole('alert')).toHaveTextContent('The item is done.')
  expect(within(screen.getByRole('list', { name: 'Subtasks of Party' })).getByText('Cake')).toBeInTheDocument()
})

test('without an item to go under, the dialog says so; readers are not asked', async () => {
  mockApi(routes([TAXES]))
  const { unmount } = renderApp(PAGE)

  await chooseAction('Taxes', 'Make a subtask of…')
  expect(screen.getByText('There is no other item in this list that it can go under.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'More actions for Taxes' })).toHaveFocus()
  unmount()

  mockApi(routes([PARTY, CAKE, TAXES], { ...INBOX, role: 'viewer', actions: ['read'] }))
  renderApp(PAGE)
  const menu = await openMenu('Cake')
  expect(within(menu).getAllByRole('button').map((each) => each.textContent)).toEqual(['Copy for agent', 'Copy link'])
})

test('deleting an item says that its subtasks go too', async () => {
  mockApi(routes(ALL))
  renderApp(PAGE)

  await chooseAction('Party', 'Delete')
  expect(screen.getByRole('button', { name: 'Yes, delete with 2 subtasks' })).toBeInTheDocument()
})

test('the focus display shows the subtasks first, with the item they are part of', async () => {
  mockApi(routes(ALL, { ...INBOX, display: 'focus' }))
  renderApp(PAGE)

  const card = await screen.findByRole('region', { name: 'Now' })
  expect(within(card).getByRole('heading', { name: 'Cake' })).toBeInTheDocument()
  expect(within(card).getByText('Part of Party')).toBeInTheDocument()
  expect(within(card).getByText('3 more after this.')).toBeInTheDocument()
})

test('a link to a subtask opens its details', async () => {
  mockApi({ ...routes(ALL), 'GET /api/items/m/comments': json([]) })
  renderApp(`${PAGE}?item=m`)

  expect(await screen.findByRole('button', { name: 'Details of Music' })).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('button', { name: 'Details of Party' })).toHaveAttribute('aria-expanded', 'false')
})

test('the opened item has its subtasks; an opened subtask leads back to its item', async () => {
  mockApi(routes(ALL))
  renderApp(PAGE)

  const party = await openItem('Party')
  const list = within(party).getByRole('list', { name: 'Subtasks of Party' })
  await userEvent.click(within(list).getByRole('button', { name: 'Details of Music' }))
  const music = await screen.findByRole('dialog', { name: 'Details of Music' })
  expect(within(music).queryByRole('region', { name: 'Subtasks' })).not.toBeInTheDocument()

  await userEvent.click(within(music).getByRole('button', { name: 'Party' }))
  expect(await screen.findByRole('dialog', { name: 'Details of Party' })).toBeInTheDocument()
})

test('on a phone the subtasks of an item start folded', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  mockApi(routes(ALL))
  renderApp(PAGE)

  const steps = await screen.findByRole('button', { name: 'Subtasks of Party: 0 of 2 done' })
  expect(screen.queryByRole('list', { name: 'Subtasks of Party' })).not.toBeInTheDocument()
  await userEvent.click(steps)
  expect(screen.getByRole('list', { name: 'Subtasks of Party' })).toBeInTheDocument()
  vi.unstubAllGlobals()
})
