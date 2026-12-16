import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import type { Schemas } from '../api/client'
import { ACME, ADA_IN_ORGS, BETA, CLAUDE_AGENT, comment, item, json, mockApi, project, todoList } from '../test/api'
import { renderApp } from '../test/render'

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const BACKLOG = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c1', 'Backlog', { mode: 'mixed' })
const PAGE = `/o/acme/l/${BACKLOG.id}`
const CLAUDE = { kind: 'agent', id: CLAUDE_AGENT.id, name: CLAUDE_AGENT.name } as const

const COPY = item(BACKLOG, 'i1', 'Write copy', {
  notes: 'Home page and about page.',
  created_by: CLAUDE,
  created_at: '2026-11-01T10:00:00Z',
  comment_count: 2,
})
const DOMAIN = item(BACKLOG, 'i2', 'Buy domain', {
  position: 2,
  status: 'done',
  completed_by: { kind: 'user', id: ADA_IN_ORGS.user.id, name: ADA_IN_ORGS.user.name },
  completed_at: '2026-11-03T12:00:00Z',
})
const DRAFT = comment(COPY, 'c1', 'First draft is up.\nSee the shared folder.', { author: CLAUDE, can_delete: false })
const MINE = comment(COPY, 'c2', 'Looks good.')

function routes(items: Schemas['ItemOut'][] = [COPY, DOMAIN], list: Schemas['ListOut'] = BACKLOG) {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    [`GET /api/orgs/${ACME.id}/projects`]: json([WEBSITE]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/lists/${list.id}`]: json(list),
    [`GET /api/lists/${list.id}/items`]: json(items),
    [`GET /api/lists/${list.id}/assignees`]: json([]),
    [`GET /api/items/${COPY.id}/comments`]: json([DRAFT, MINE]),
    [`GET /api/items/${DOMAIN.id}/comments`]: json([]),
  }
}

async function openDetails(title: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Details of ${title}` }))
  return screen.findByRole('region', { name: `Comments on ${title}` })
}

test('a row shows how many comments its item has', async () => {
  mockApi(routes())
  renderApp(PAGE)

  expect(await screen.findByRole('img', { name: '2 comments' })).toBeInTheDocument()
  expect(screen.getAllByRole('img', { name: /comments?$/ })).toHaveLength(1)
})

test('the details show the notes, who added the item and when, and the comments oldest first', async () => {
  mockApi(routes())
  renderApp(PAGE)

  const comments = await openDetails('Write copy')
  expect(screen.getByRole('textbox', { name: 'Notes of Write copy' })).toHaveValue('Home page and about page.')
  await userEvent.click(screen.getByRole('button', { name: /^Added by Claude \(agent\), / }))
  const added = screen.getByText('Added by').parentElement
  expect(added).toHaveTextContent('Claude')
  expect(added).toHaveTextContent('(agent)')
  expect(added?.querySelector('time')).toHaveAttribute('dateTime', '2026-11-01T10:00:00Z')

  const [first, second] = await within(comments).findAllByRole('article')
  expect(first).toHaveAccessibleName('Comment by Claude')
  expect(first).toHaveTextContent('First draft is up.')
  expect(within(first).queryByRole('button', { name: /Delete/ })).not.toBeInTheDocument()
  expect(second).toHaveAccessibleName('Comment by Ada Lovelace')
  expect(within(second).getByRole('button', { name: 'Delete comment by Ada Lovelace' })).toBeInTheDocument()
})

test('a done item says who completed it', async () => {
  mockApi(routes())
  renderApp(PAGE)

  await userEvent.click(await screen.findByRole('button', { name: /^Done \(1\)/ }))
  await openDetails('Buy domain')
  await userEvent.click(screen.getByRole('button', { name: /^Added by/ }))
  expect(screen.getByText('Done by').parentElement).toHaveTextContent('Ada Lovelace')
})

test('adding a comment shows it and counts it', async () => {
  const bodies: unknown[] = []
  const added = comment(DOMAIN, 'c9', 'Renewed for two years.')
  mockApi({
    ...routes(),
    [`POST /api/items/${DOMAIN.id}/comments`]: async (request: Request) => {
      bodies.push(await request.json())
      return json(added, 201)
    },
  })
  renderApp(PAGE)

  await userEvent.click(await screen.findByRole('button', { name: /^Done \(1\)/ }))
  const comments = await openDetails('Buy domain')
  const field = screen.getByRole('textbox', { name: 'Comment on Buy domain' })
  const send = screen.getByRole('button', { name: 'Comment' })
  expect(send).toBeDisabled()
  await userEvent.type(field, '  Renewed for two years. ')
  await userEvent.click(send)

  await waitFor(() => expect(bodies).toEqual([{ text: 'Renewed for two years.' }]))
  expect(await within(comments).findByRole('article', { name: 'Comment by Ada Lovelace' })).toHaveTextContent(
    'Renewed for two years.',
  )
  expect(field).toHaveValue('')
  expect(screen.getByRole('img', { name: '1 comment' })).toBeInTheDocument()
})

test('deleting a comment asks first', async () => {
  const deleted: string[] = []
  mockApi({
    ...routes(),
    [`DELETE /api/comments/${MINE.id}`]: () => {
      deleted.push(MINE.id)
      return new Response(null, { status: 204 })
    },
  })
  renderApp(PAGE)

  const comments = await openDetails('Write copy')
  await userEvent.click(await within(comments).findByRole('button', { name: 'Delete comment by Ada Lovelace' }))
  await userEvent.click(within(comments).getByRole('button', { name: 'Cancel' }))
  expect(deleted).toEqual([])
  await userEvent.click(within(comments).getByRole('button', { name: 'Delete comment by Ada Lovelace' }))
  await userEvent.click(within(comments).getByRole('button', { name: 'Yes, delete' }))

  await waitFor(() => expect(within(comments).getAllByRole('article')).toHaveLength(1))
  expect(deleted).toEqual([MINE.id])
  expect(screen.getByRole('img', { name: '1 comment' })).toBeInTheDocument()
})

test('without the comment action there is no field to add one', async () => {
  // An AI-only list: a person reads, the agents comment.
  mockApi(routes([COPY, DOMAIN], { ...BACKLOG, mode: 'ai_only', actions: ['read', 'edit_list', 'administer'] }))
  renderApp(PAGE)

  const comments = await openDetails('Write copy')
  expect(await within(comments).findAllByRole('article')).toHaveLength(2)
  expect(screen.queryByRole('textbox', { name: /^Comment on/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Comment' })).not.toBeInTheDocument()
})
