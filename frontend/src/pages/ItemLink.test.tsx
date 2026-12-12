import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import type { Schemas } from '../api/client'
import {
  ACME,
  ADA_IN_ORGS,
  APP_URL,
  apiError,
  BETA,
  config,
  item,
  json,
  mockApi,
  NOT_SIGNED_IN,
  project,
  todoList,
} from '../test/api'
import { renderApp } from '../test/render'

// Links to an item: the short form `/i/<id>`, the list page with `?item=<id>`, and the two
// copy buttons in an item's details.

type Routes = Parameters<typeof mockApi>[0]
type Item = Schemas['ItemOut']

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const BACKLOG = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c1', 'Backlog', { mode: 'mixed' })
const PAGE = `/o/acme/l/${BACKLOG.id}`

const MILK = item(BACKLOG, '0190a000-0000-7000-8000-0000000000d1', 'Buy milk')
const BREAD = item(BACKLOG, '0190a000-0000-7000-8000-0000000000d2', 'Bake bread', { position: 2, notes: 'Sourdough.' })
const TEA = item(BACKLOG, '0190a000-0000-7000-8000-0000000000d3', 'Make tea', {
  position: 3,
  status: 'done',
  completed_by: { kind: 'user', id: ADA_IN_ORGS.user.id, name: ADA_IN_ORGS.user.name },
  completed_at: '2026-11-02T10:00:00Z',
})

function routes(list: Schemas['ListOut'] = BACKLOG, items: Item[] = [MILK, BREAD, TEA]): Routes {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    'GET /api/config': config(),
    [`GET /api/orgs/${ACME.id}/projects`]: json([WEBSITE]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/projects/${WEBSITE.id}/lists`]: json([BACKLOG]),
    [`GET /api/lists/${list.id}`]: json(list),
    [`GET /api/lists/${list.id}/items`]: json(items),
    [`GET /api/lists/${list.id}/assignees`]: json([]),
    ...Object.fromEntries(items.map((one) => [`GET /api/items/${one.id}/comments`, json([])])),
    ...Object.fromEntries(
      items.map((one) => [
        `GET /api/items/${one.id}/location`,
        json({
          item_id: one.id,
          list_id: BACKLOG.id,
          project_id: WEBSITE.id,
          organization_id: ACME.id,
          organization_slug: ACME.slug,
        }),
      ]),
    ),
  }
}

function location() {
  return screen.getByTestId('location').textContent
}

test('the short link of an item opens its list with the details of that item', async () => {
  mockApi(routes())
  renderApp(`/i/${BREAD.id}`)

  await waitFor(() => expect(location()).toBe(`${PAGE}?item=${BREAD.id}`))
  expect(await screen.findByRole('button', { name: 'Details of Bake bread' })).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('button', { name: 'Details of Buy milk' })).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getByRole('region', { name: 'Comments on Bake bread' })).toBeInTheDocument()
})

test('a short link to an item the user cannot see is "Page not found"', async () => {
  const unknown = '0190a000-0000-7000-8000-0000000000ff'
  mockApi({ ...routes(), [`GET /api/items/${unknown}/location`]: apiError(404, 'not_found', 'Item not found') })
  renderApp(`/i/${unknown}`)

  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
  expect(location()).toBe(`/i/${unknown}`)
})

test('signed out, the short link goes to the login page and comes back to it', async () => {
  mockApi({ ...routes(), 'GET /api/me': NOT_SIGNED_IN })
  renderApp(`/i/${BREAD.id}`)

  await waitFor(() => expect(location()).toBe(`/login?next=${encodeURIComponent(`/i/${BREAD.id}`)}`))
})

test('a link to a done item opens the "Done" section with its details', async () => {
  mockApi(routes())
  renderApp(`${PAGE}?item=${TEA.id}`)

  const done = await screen.findByRole('list', { name: 'Done items' })
  expect(within(done).getByRole('button', { name: 'Details of Make tea' })).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('button', { name: 'Done (1)' })).toHaveAttribute('aria-expanded', 'true')
})

test('a link to an item that is not in the list shows the list with a note', async () => {
  mockApi(routes())
  renderApp(`${PAGE}?item=0190a000-0000-7000-8000-0000000000ee`)

  expect(await screen.findByRole('note')).toHaveTextContent('That item is not in this list any more.')
  expect(screen.getByRole('list', { name: 'Open items' })).toBeInTheDocument()
})

test('in the focus display a link to an item shows the whole list', async () => {
  mockApi(routes({ ...BACKLOG, display: 'focus' }))
  renderApp(`${PAGE}?item=${BREAD.id}`)

  expect(await screen.findByRole('button', { name: 'Details of Bake bread' })).toHaveAttribute('aria-expanded', 'true')
  expect(screen.getByRole('button', { name: 'Hide the other items' })).toBeInTheDocument()
})

test('"Copy link" copies the short link of the item on the app address', async () => {
  mockApi(routes())
  const user = userEvent.setup()
  renderApp(PAGE)

  await user.click(await screen.findByRole('button', { name: 'Details of Bake bread' }))
  const copy = screen.getByRole('button', { name: 'Copy link to Bake bread' })
  expect(copy).toHaveTextContent('Copy link')
  await user.click(copy)

  await waitFor(() => expect(copy).toHaveTextContent('Copied'))
  expect(await navigator.clipboard.readText()).toBe(`${APP_URL}/i/${BREAD.id}`)
})

test('"Copy for agent" copies a prompt to work on the item with the MCP server', async () => {
  mockApi(routes())
  const user = userEvent.setup()
  renderApp(PAGE)

  await user.click(await screen.findByRole('button', { name: 'Details of Bake bread' }))
  const copy = screen.getByRole('button', { name: 'Copy for agent: Bake bread' })
  expect(copy).toHaveTextContent('Copy for agent')
  await user.click(copy)

  await waitFor(() => expect(copy).toHaveTextContent('Copied'))
  const prompt = await navigator.clipboard.readText()
  expect(prompt).toContain(`Work on this Naezlo item: "Bake bread" (${APP_URL}/i/${BREAD.id}, item id ${BREAD.id}).`)
  expect(prompt).toContain('Use the naezlo MCP server: call claim_item with this item id, then get_item')
  expect(prompt).toContain('call complete_item with a comment')
})
