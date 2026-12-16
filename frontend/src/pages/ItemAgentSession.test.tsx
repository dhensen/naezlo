import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import type { Schemas } from '../api/client'
import { ACME, ADA_IN_ORGS, BETA, CLAUDE_AGENT, comment, config, item, json, mockApi, project, todoList } from '../test/api'
import { renderApp } from '../test/render'

// The agent session of an item (in its details: shown, copied, edited, cleared) and of a
// comment (shown under it).

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const BACKLOG = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c1', 'Backlog', { mode: 'mixed' })
const READ_ONLY = { ...BACKLOG, role: 'viewer' as const, actions: ['read' as const] }
const PAGE = `/o/acme/l/${BACKLOG.id}`
const CLAUDE = { kind: 'agent', id: CLAUDE_AGENT.id, name: CLAUDE_AGENT.name } as const
const RESUME = 'claude --resume 8a5a44fc-0c1e-4b7a-9f3e-2d6c1a0b5e7f in ~/work/app on laptop'

const COPY = item(BACKLOG, 'i1', 'Write copy', { agent_session: RESUME, comment_count: 1 })
const DOMAIN = item(BACKLOG, 'i2', 'Buy domain', { position: 2 })
const PROGRESS = comment(COPY, 'c1', 'Half done.', { author: CLAUDE, can_delete: false, agent_session: RESUME })

function routes(list: Schemas['ListOut'] = BACKLOG) {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    'GET /api/config': config(),
    [`GET /api/orgs/${ACME.id}/projects`]: json([WEBSITE]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/projects/${WEBSITE.id}/lists`]: json([list]),
    [`GET /api/lists/${list.id}`]: json(list),
    [`GET /api/lists/${list.id}/items`]: json([COPY, DOMAIN]),
    [`GET /api/lists/${list.id}/assignees`]: json([]),
    [`GET /api/items/${COPY.id}/comments`]: json([PROGRESS]),
    [`GET /api/items/${DOMAIN.id}/comments`]: json([]),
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

/** Opens the item, and in it the line that holds who added it and the agent session. */
async function openDetails(title: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Details of ${title}` }))
  await userEvent.click(screen.getByRole('button', { name: /^Added by/ }))
}

test('the details show the agent session with a copy button, not the row', async () => {
  mockApi(routes())
  const user = userEvent.setup()
  renderApp(PAGE)

  await screen.findByRole('button', { name: 'Details of Write copy' })
  expect(screen.queryByText(RESUME)).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Details of Write copy' }))
  // Behind the line that says who added the item.
  expect(screen.queryByText(RESUME)).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: /^Added by .* · Agent session$/ }))

  const session = screen.getByRole('group', { name: 'Agent session' })
  expect(within(session).getByText(RESUME)).toBeInTheDocument()
  const copy = within(session).getByRole('button', { name: 'Copy agent session' })
  await user.click(copy)
  await waitFor(() => expect(copy).toHaveTextContent('Copied'))
  expect(await navigator.clipboard.readText()).toBe(RESUME)
})

test('an editor edits and clears the agent session', async () => {
  const patch = recordedPatches(COPY)
  mockApi({ ...routes(), [`PATCH /api/items/${COPY.id}`]: patch.route })
  renderApp(PAGE)

  await openDetails('Write copy')
  await userEvent.click(screen.getByRole('button', { name: 'Edit agent session' }))
  const field = screen.getByRole('textbox', { name: 'Agent session' })
  expect(field).toHaveValue(RESUME)
  await userEvent.clear(field)
  await userEvent.type(field, ' https://claude.ai/code/session_1 ')
  await userEvent.click(screen.getByRole('button', { name: 'Save session' }))

  const session = await screen.findByRole('group', { name: 'Agent session' })
  expect(within(session).getByText('https://claude.ai/code/session_1')).toBeInTheDocument()
  await userEvent.click(within(session).getByRole('button', { name: 'Clear agent session' }))

  await waitFor(() => expect(screen.queryByRole('group', { name: 'Agent session' })).not.toBeInTheDocument())
  expect(screen.getByRole('button', { name: 'Add agent session' })).toBeInTheDocument()
  expect(patch.bodies).toEqual([{ agent_session: 'https://claude.ai/code/session_1' }, { agent_session: null }])
})

test('an editor adds an agent session to an item without one; Escape keeps none', async () => {
  const patch = recordedPatches(DOMAIN)
  mockApi({ ...routes(), [`PATCH /api/items/${DOMAIN.id}`]: patch.route })
  renderApp(PAGE)

  await openDetails('Buy domain')
  await userEvent.click(screen.getByRole('button', { name: 'Add agent session' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Agent session' }), 'gone{Escape}')
  expect(screen.queryByRole('textbox', { name: 'Agent session' })).not.toBeInTheDocument()

  await userEvent.click(screen.getByRole('button', { name: 'Add agent session' }))
  await userEvent.type(screen.getByRole('textbox', { name: 'Agent session' }), 'codex in ~/work/app{Enter}')

  expect(await screen.findByText('codex in ~/work/app')).toBeInTheDocument()
  expect(patch.bodies).toEqual([{ agent_session: 'codex in ~/work/app' }])
})

test('a viewer sees the agent session but cannot change it', async () => {
  mockApi(routes(READ_ONLY))
  renderApp(PAGE)

  await openDetails('Write copy')
  const session = screen.getByRole('group', { name: 'Agent session' })
  expect(within(session).getByRole('button', { name: 'Copy agent session' })).toBeInTheDocument()
  expect(within(session).queryByRole('button', { name: 'Edit agent session' })).not.toBeInTheDocument()
  expect(within(session).queryByRole('button', { name: 'Clear agent session' })).not.toBeInTheDocument()

  await openDetails('Buy domain')
  expect(screen.queryByRole('button', { name: 'Add agent session' })).not.toBeInTheDocument()
})

test('a comment shows the agent session that wrote it', async () => {
  mockApi(routes())
  const user = userEvent.setup()
  renderApp(PAGE)

  await user.click(await screen.findByRole('button', { name: 'Details of Write copy' }))
  const written = await screen.findByRole('article', { name: 'Comment by Claude' })
  expect(within(written).getByText(`session: ${RESUME}`)).toBeInTheDocument()
  const copy = within(written).getByRole('button', { name: 'Copy agent session of the comment by Claude' })
  await user.click(copy)
  await waitFor(() => expect(copy).toHaveTextContent('Copied'))
  expect(await navigator.clipboard.readText()).toBe(RESUME)
})
