import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import type { Schemas } from '../api/client'
import { ACME, ADA_IN_ORGS, BETA, item, json, mockApi, project, todoList } from '../test/api'
import { renderApp } from '../test/render'

// Where new items go (the list's `new_items_at`) and the order of the done items.

type Item = Schemas['ItemOut']

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const INBOX = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c2', 'Inbox', {
  mode: 'mixed',
  new_items_at: 'top',
})
const PAGE = `/o/acme/l/${INBOX.id}`

function done(id: string, title: string, position: number, completedAt: string): Item {
  return item(INBOX, id, title, {
    position,
    status: 'done',
    completed_by: { kind: 'user', id: ADA_IN_ORGS.user.id, name: ADA_IN_ORGS.user.name },
    completed_at: completedAt,
  })
}

const MILK = item(INBOX, 'i1', 'Buy milk')
const BREAD = item(INBOX, 'i2', 'Bake bread', { position: 2 })

function routes(items: Item[]) {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    [`GET /api/orgs/${ACME.id}/projects`]: json([WEBSITE]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/projects/${WEBSITE.id}/lists`]: json([INBOX]),
    [`GET /api/lists/${INBOX.id}`]: json(INBOX),
    [`GET /api/lists/${INBOX.id}/items`]: json(items),
    [`GET /api/lists/${INBOX.id}/assignees`]: json([]),
  }
}

function titles(listName: string) {
  return within(screen.getByRole('list', { name: listName }))
    .getAllByRole('listitem')
    .map((row) => row.querySelector('[data-title]')?.textContent)
}

test('in a list that puts new items at the top, an added item shows at the top at once', async () => {
  let answer: (response: Response) => void = () => {}
  const answered = new Promise<Response>((resolve) => (answer = resolve))
  mockApi({ ...routes([MILK, BREAD]), [`POST /api/lists/${INBOX.id}/items`]: () => answered })
  renderApp(PAGE)

  const input = await screen.findByRole('textbox', { name: 'Add an item' })
  await screen.findByRole('list', { name: 'Open items' })
  await userEvent.type(input, 'Wash car{Enter}')

  // Before the server answers.
  await waitFor(() => expect(titles('Open items')).toEqual(['Wash car', 'Buy milk', 'Bake bread']))
  answer(json(item(INBOX, 'new-1', 'Wash car', { position: 1 }), 201))
  await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Mark Wash car as done' })).toBeEnabled())
  expect(titles('Open items')).toEqual(['Wash car', 'Buy milk', 'Bake bread'])
})

test('the done items are listed with the last one completed first', async () => {
  const items = [
    MILK,
    done('d1', 'Early', 2, '2026-11-02T08:00:00Z'),
    done('d2', 'Late', 3, '2026-11-02T18:00:00Z'),
    item(INBOX, 'i3', 'Boil eggs', { position: 4 }),
    done('d3', 'Middle', 5, '2026-11-02T12:00:00Z'),
  ]
  mockApi({
    ...routes(items),
    [`PATCH /api/items/${MILK.id}`]: json(done(MILK.id, MILK.title, 1, '2026-11-03T09:00:00Z')),
  })
  renderApp(PAGE)

  await userEvent.click(await screen.findByRole('button', { name: 'Done (3)' }))
  expect(titles('Done items')).toEqual(['Late', 'Middle', 'Early'])
  expect(titles('Open items')).toEqual(['Buy milk', 'Boil eggs'])

  // What was just ticked off comes first.
  await userEvent.click(screen.getByRole('checkbox', { name: 'Mark Buy milk as done' }))
  await waitFor(() => expect(titles('Done items')).toEqual(['Buy milk', 'Late', 'Middle', 'Early']))
})
