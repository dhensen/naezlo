import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { Schemas } from '../api/client'
import { ACME, ADA_IN_ORGS, BETA, config, item, json, mockApi, project, todoList } from '../test/api'
import { renderApp } from '../test/render'

// Due dates: the label in a row (seen from a fixed today) and the field in the details.

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const BACKLOG = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c1', 'Backlog', { mode: 'mixed' })
const READ_ONLY = { ...BACKLOG, role: 'viewer' as const, actions: ['read' as const] }
const PAGE = `/o/acme/l/${BACKLOG.id}`

const GIFTS = item(BACKLOG, 'i1', 'Buy gifts', { due_on: '2026-12-24' })
const CARDS = item(BACKLOG, 'i2', 'Send cards', { position: 2, due_on: '2026-12-10' })
const TREE = item(BACKLOG, 'i3', 'Get a tree', { position: 3, due_on: '2026-12-13' })
const PLAIN = item(BACKLOG, 'i4', 'Wrap', { position: 4 })
const BAKED = item(BACKLOG, 'i5', 'Bake cookies', {
  position: 5,
  status: 'done',
  due_on: '2026-12-08',
  completed_by: { kind: 'user', id: ADA_IN_ORGS.user.id, name: ADA_IN_ORGS.user.name },
  completed_at: '2026-12-11T10:00:00Z',
})
const ITEMS = [GIFTS, CARDS, TREE, PLAIN, BAKED]

beforeEach(() => {
  // Saturday 12 December 2026 where the browser is; only the clock, timers stay real.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 12, 9, 0))
})

afterEach(() => {
  vi.useRealTimers()
})

function routes(list: Schemas['ListOut'] = BACKLOG) {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    'GET /api/config': config(),
    [`GET /api/orgs/${ACME.id}/projects`]: json([WEBSITE]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/projects/${WEBSITE.id}/lists`]: json([list]),
    [`GET /api/lists/${list.id}`]: json(list),
    [`GET /api/lists/${list.id}/items`]: json(ITEMS),
    [`GET /api/lists/${list.id}/assignees`]: json([]),
    ...Object.fromEntries(ITEMS.map((one) => [`GET /api/items/${one.id}/comments`, json([])])),
  }
}

function recordedPatches(of: Schemas['ItemOut']) {
  const bodies: Schemas['ItemPatch'][] = []
  const route = async (request: Request) => {
    const body = (await request.json()) as Schemas['ItemPatch']
    bodies.push(body)
    return json({ ...of, ...body })
  }
  return { bodies, route }
}

test('a row shows when its item is due, red when an open item is overdue', async () => {
  mockApi(routes())
  renderApp(PAGE)

  const gifts = await screen.findByRole('img', { name: 'Due 24 Dec' })
  expect(gifts).toHaveTextContent('24 Dec')
  expect(gifts).not.toHaveClass('text-red-700')
  const cards = screen.getByRole('img', { name: 'Due 10 Dec, overdue' })
  expect(cards).toHaveClass('text-red-700')
  expect(screen.getByRole('img', { name: 'Due tomorrow' })).toHaveTextContent('Tomorrow')
  expect(screen.getAllByRole('img', { name: /^Due / })).toHaveLength(3)

  await userEvent.click(screen.getByRole('button', { name: /^Done \(1\)/ }))
  const baked = screen.getByRole('img', { name: 'Due 8 Dec' })
  expect(baked).not.toHaveClass('text-red-700')
})

test('an editor sets the due date in the details, and clears it', async () => {
  const patch = recordedPatches(PLAIN)
  mockApi({ ...routes(), [`PATCH /api/items/${PLAIN.id}`]: patch.route })
  renderApp(PAGE)

  await userEvent.click(await screen.findByRole('button', { name: 'Details of Wrap' }))
  const field = screen.getByLabelText('Due date')
  expect(field).toHaveValue('')
  expect(screen.queryByRole('button', { name: 'Clear due date' })).not.toBeInTheDocument()

  // A date field changes as it is typed in; it saves when it loses the focus.
  fireEvent.change(field, { target: { value: '2026-12-15' } })
  expect(patch.bodies).toEqual([])
  fireEvent.blur(field)

  expect(await screen.findByRole('img', { name: 'Due Tue' })).toBeInTheDocument()
  expect(field).toHaveValue('2026-12-15')
  await userEvent.click(screen.getByRole('button', { name: 'Clear due date' }))

  await waitFor(() => expect(screen.queryByRole('img', { name: 'Due Tue' })).not.toBeInTheDocument())
  expect(field).toHaveValue('')
  expect(patch.bodies).toEqual([{ due_on: '2026-12-15' }, { due_on: null }])
})

test('Enter saves the due date; an emptied field keeps it', async () => {
  const patch = recordedPatches(GIFTS)
  mockApi({ ...routes(), [`PATCH /api/items/${GIFTS.id}`]: patch.route })
  renderApp(PAGE)

  await userEvent.click(await screen.findByRole('button', { name: 'Details of Buy gifts' }))
  const field = screen.getByLabelText('Due date')
  expect(field).toHaveValue('2026-12-24')
  fireEvent.change(field, { target: { value: '' } })
  fireEvent.blur(field)
  expect(field).toHaveValue('2026-12-24')

  fireEvent.change(field, { target: { value: '2026-12-23' } })
  fireEvent.keyDown(field, { key: 'Enter' })

  expect(await screen.findByRole('img', { name: 'Due 23 Dec' })).toBeInTheDocument()
  expect(patch.bodies).toEqual([{ due_on: '2026-12-23' }])
})

test('a viewer reads the due date without a field', async () => {
  mockApi(routes(READ_ONLY))
  renderApp(PAGE)

  await userEvent.click(await screen.findByRole('button', { name: 'Details of Buy gifts' }))
  expect(screen.getByText('24 Dec 2026')).toBeInTheDocument()
  expect(screen.queryByLabelText('Due date')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Clear due date' })).not.toBeInTheDocument()
})
