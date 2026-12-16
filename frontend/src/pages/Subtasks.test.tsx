import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, test, vi } from 'vitest'

import type { Schemas } from '../api/client'
import { addSubtask, applyItemChange, moveAmongOpen, moveAmongSubtasks, workableItems } from '../items/hooks'
import type { ItemChange } from '../items/hooks'
import { ACME, ADA, ADA_IN_ORGS, BETA, item, json, mockApi, project, todoList } from '../test/api'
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
  })

  test('a subtask moves among the subtasks of its item', () => {
    expect(moveAmongSubtasks(ALL, CAKE, 1)).toMatchObject({ kind: 'move', beforeItemId: null })
    expect(after(ALL, moveAmongSubtasks(ALL, CAKE, 1))).toEqual(['Party', 'Music', 'Cake', 'Taxes'])
    expect(after(ALL, moveAmongSubtasks(ALL, MUSIC, 0))).toEqual(['Party', 'Music', 'Cake', 'Taxes'])
    expect(moveAmongSubtasks(ALL, MUSIC, 1)).toBeNull()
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
