import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import type { Schemas } from '../api/client'
import {
  ACME,
  ADA_IN_ORGS,
  ADA_MEMBER,
  agentGrant,
  ALAN_INVITED,
  apiError,
  BETA,
  CLAUDE_AGENT,
  GRACE,
  invitationGrant,
  json,
  mockApi,
  project,
  todoList,
  userGrant,
} from '../test/api'
import { renderApp } from '../test/render'

type Routes = Parameters<typeof mockApi>[0]

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const BACKLOG = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c1', 'Backlog', { mode: 'mixed' })
const PROJECT_PAGE = `/o/acme/p/${WEBSITE.id}`
const LIST_PAGE = `/o/acme/l/${BACKLOG.id}`
const PROJECT_GRANTS = `/api/projects/${WEBSITE.id}/grants`
const LIST_GRANTS = `/api/lists/${BACKLOG.id}/grants`

const ADA_ADMIN = userGrant('g1', ADA_MEMBER, 'admin' as const)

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

function projectRoutes(shown = WEBSITE, grants: Schemas['GrantOut'][] = [ADA_ADMIN]): Routes {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    [`GET /api/orgs/${ACME.id}/projects`]: json([shown]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/orgs/${ACME.id}/members`]: json([ADA_MEMBER, GRACE]),
    [`GET /api/orgs/${ACME.id}/agents`]: json([CLAUDE_AGENT]),
    [`GET /api/orgs/${ACME.id}/invitees`]: json([]),
    [`GET /api/projects/${shown.id}`]: json(shown),
    [`GET /api/projects/${shown.id}/lists`]: json([]),
    [`GET ${PROJECT_GRANTS}`]: json(grants),
  }
}

function listRoutes(
  list = BACKLOG,
  grants: Schemas['ListGrantOut'][] = [],
  inherited: Schemas['GrantOut'][] = [ADA_ADMIN],
): Routes {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    [`GET /api/orgs/${ACME.id}/projects`]: json([WEBSITE]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/orgs/${ACME.id}/members`]: json([ADA_MEMBER, GRACE]),
    [`GET /api/orgs/${ACME.id}/agents`]: json([CLAUDE_AGENT]),
    [`GET /api/orgs/${ACME.id}/invitees`]: json([]),
    [`GET /api/lists/${list.id}`]: json(list),
    [`GET /api/lists/${list.id}/items`]: json([]),
    [`GET ${LIST_GRANTS}`]: json(grants),
    [`GET ${LIST_GRANTS}/inherited`]: json(inherited),
  }
}

async function openShare(title: string) {
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Share' }))
  const dialog = await screen.findByRole('dialog', { name: title })
  return { user, dialog: within(dialog) }
}

function rowTexts(list: HTMLElement) {
  return within(list)
    .getAllByRole('listitem')
    .map((row) => row.textContent)
}

type User = ReturnType<typeof userEvent.setup>
type Within = ReturnType<typeof within>

/** What the picker offers when it is opened, as it shows it. */
async function offered(user: User, dialog: Within) {
  await user.click(dialog.getByRole('combobox', { name: 'Person or agent' }))
  const listbox = dialog.queryByRole('listbox')
  const options = listbox === null ? [] : within(listbox).getAllByRole('option').map((option) => option.textContent)
  await user.keyboard('{Escape}')
  return options
}

/** Pick a grantee in the picker by what it shows, after typing `search` to find it. */
async function pick(user: User, dialog: Within, label: string, search = '') {
  const field = dialog.getByRole('combobox', { name: 'Person or agent' })
  await user.clear(field)
  if (search === '') {
    await user.click(field)
  } else {
    await user.type(field, search)
  }
  await user.click(within(dialog.getByRole('listbox')).getByRole('option', { name: label }))
}

test('the project dialog lists the grants with name, a person or agent marker and the role', async () => {
  mockApi(projectRoutes(WEBSITE, [ADA_ADMIN, agentGrant('g2', CLAUDE_AGENT, 'editor' as const)]))
  renderApp(PROJECT_PAGE)

  const { user, dialog } = await openShare('Share Website')

  const rows = within(await dialog.findByRole('list', { name: 'People and agents with access' })).getAllByRole(
    'listitem',
  )
  expect(within(rows[0]).getByText('Ada Lovelace')).toBeInTheDocument()
  expect(within(rows[0]).getByText('Person')).toBeInTheDocument()
  expect(within(rows[0]).getByText('ada@example.com')).toBeInTheDocument()
  expect(within(rows[0]).getByRole('combobox', { name: 'Role of Ada Lovelace' })).toHaveValue('admin')
  expect(within(rows[1]).getByText('Claude')).toBeInTheDocument()
  expect(within(rows[1]).getByText('Agent')).toBeInTheDocument()
  expect(within(rows[1]).getByRole('combobox', { name: 'Role of Claude' })).toHaveValue('editor')
  // A project has no "No access" role.
  expect(dialog.queryByRole('option', { name: 'No access' })).not.toBeInTheDocument()
  // Whoever has a grant is not offered again.
  await waitFor(async () => expect(await offered(user, dialog)).toEqual(['Grace Hopper (grace@example.com)']))
})

test('only a project admin gets the Share button', async () => {
  mockApi(projectRoutes(project(ACME, WEBSITE.id, 'Website', { role: 'editor' })))
  renderApp(PROJECT_PAGE)

  expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument()
})

test('the picker adds a grant, the role is changed in the row and a grant is revoked after a question', async () => {
  const routes = projectRoutes()
  const put = recorded((body: Schemas['GrantIn']) =>
    json(
      body.principal_kind === 'agent'
        ? agentGrant('g3', CLAUDE_AGENT, body.role)
        : userGrant('g2', GRACE, body.role),
    ),
  )
  const revoked = recorded(() => new Response(null, { status: 204 }))
  routes[`PUT ${PROJECT_GRANTS}`] = put.route
  routes[`DELETE ${PROJECT_GRANTS}/g2`] = revoked.route
  mockApi(routes)
  renderApp(PROJECT_PAGE)
  const { user, dialog } = await openShare('Share Website')
  await waitFor(async () => expect(await offered(user, dialog)).toEqual(['Grace Hopper (grace@example.com)', 'Claude']))

  // Nothing picked: nothing to add.
  expect(dialog.getByRole('button', { name: 'Add' })).toBeDisabled()
  await pick(user, dialog, 'Grace Hopper (grace@example.com)')
  expect(dialog.getByRole('combobox', { name: 'Person or agent' })).toHaveValue('Grace Hopper (grace@example.com)')
  await user.click(dialog.getByRole('button', { name: 'Add' }))

  const graceRole = await dialog.findByRole('combobox', { name: 'Role of Grace Hopper' })
  expect(graceRole).toHaveValue('viewer')
  expect(put.bodies).toEqual([{ principal_kind: 'user', principal_id: GRACE.user_id, role: 'viewer' }])
  expect(dialog.getByRole('combobox', { name: 'Person or agent' })).toHaveValue('')
  expect(await offered(user, dialog)).toEqual(['Claude'])

  // An agent, with another role, found by typing.
  await pick(user, dialog, 'Claude', 'cla')
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Role' }), 'Editor')
  await user.click(dialog.getByRole('button', { name: 'Add' }))
  expect(await dialog.findByRole('combobox', { name: 'Role of Claude' })).toHaveValue('editor')
  expect(put.bodies[1]).toEqual({ principal_kind: 'agent', principal_id: CLAUDE_AGENT.id, role: 'editor' })
  expect(
    dialog.getByText('Every member, invited person and agent of the organization is listed here.'),
  ).toBeInTheDocument()

  // Change a role in the row.
  await user.selectOptions(graceRole, 'Admin')
  await waitFor(() => expect(graceRole).toHaveValue('admin'))
  expect(put.bodies[2]).toEqual({ principal_kind: 'user', principal_id: GRACE.user_id, role: 'admin' })

  // Revoke: the row asks first.
  await user.click(dialog.getByRole('button', { name: 'Remove Grace Hopper' }))
  await user.click(dialog.getByRole('button', { name: 'Cancel' }))
  expect(revoked.bodies).toEqual([])
  await user.click(dialog.getByRole('button', { name: 'Remove Grace Hopper' }))
  await user.click(dialog.getByRole('button', { name: 'Yes, remove' }))
  await waitFor(() => expect(dialog.queryByText('Grace Hopper')).not.toBeInTheDocument())
  expect(revoked.bodies).toHaveLength(1)
  expect(await offered(user, dialog)).toEqual(['Grace Hopper (grace@example.com)'])

  await user.click(dialog.getByRole('button', { name: 'Done' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('a change the API refuses shows its message and leaves the role as it was', async () => {
  const routes = projectRoutes()
  routes[`PUT ${PROJECT_GRANTS}`] = apiError(409, 'last_project_admin', 'A project needs at least one admin')
  mockApi(routes)
  renderApp(PROJECT_PAGE)
  const { user, dialog } = await openShare('Share Website')

  await user.selectOptions(await dialog.findByRole('combobox', { name: 'Role of Ada Lovelace' }), 'Viewer')

  expect(await dialog.findByRole('alert')).toHaveTextContent('A project needs at least one admin')
  expect(dialog.getByRole('combobox', { name: 'Role of Ada Lovelace' })).toHaveValue('admin')
})

test('a change to the own grant asks for the project again', async () => {
  const routes = projectRoutes()
  routes[`PUT ${PROJECT_GRANTS}`] = () => {
    const viewer = project(ACME, WEBSITE.id, 'Website', { role: 'viewer' })
    routes[`GET /api/projects/${WEBSITE.id}`] = json(viewer)
    routes[`GET /api/orgs/${ACME.id}/projects`] = json([viewer])
    return json(userGrant('g1', ADA_MEMBER, 'viewer' as const))
  }
  mockApi(routes)
  renderApp(PROJECT_PAGE)
  const { user, dialog } = await openShare('Share Website')

  await user.selectOptions(await dialog.findByRole('combobox', { name: 'Role of Ada Lovelace' }), 'Viewer')

  // No longer an admin: the page loses its admin controls.
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument())
  expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument()
})

test('the list dialog shows the grants on the list apart from the access that comes from the project', async () => {
  const routes = listRoutes(
    BACKLOG,
    [userGrant('lg1', GRACE, 'none' as const)],
    [ADA_ADMIN, userGrant('g2', GRACE, 'editor' as const), agentGrant('g3', CLAUDE_AGENT, 'viewer' as const)],
  )
  const put = recorded((body: Schemas['ListGrantIn']) => json(agentGrant('lg2', CLAUDE_AGENT, body.role)))
  routes[`PUT ${LIST_GRANTS}`] = put.route
  mockApi(routes)
  renderApp(LIST_PAGE)

  const { user, dialog } = await openShare('Share Backlog')

  const own = await dialog.findByRole('list', { name: 'Access to this list only' })
  expect(within(own).getAllByRole('listitem')).toHaveLength(1)
  // "No access" is a role here: it hides the list from Grace.
  expect(within(own).getByRole('combobox', { name: 'Role of Grace Hopper' })).toHaveValue('none')
  expect(within(own).getByRole('option', { name: 'No access' })).toBeInTheDocument()
  expect(dialog.getByRole('heading', { name: 'Access from the project Website' })).toBeInTheDocument()
  const inherited = await dialog.findByRole('list', { name: 'Access from the project' })
  expect(rowTexts(inherited)).toEqual([
    'Ada LovelacePersonada@example.comAdmin',
    'Grace HopperPersongrace@example.comEditor (replaced on this list)',
    'ClaudeAgentViewer',
  ])
  // Inherited access is not changed here.
  expect(within(inherited).queryByRole('combobox')).not.toBeInTheDocument()
  // A mixed list: nothing to warn about.
  expect(dialog.queryByRole('note')).not.toBeInTheDocument()

  // Someone with a role on the project can get one of their own on the list.
  await waitFor(async () => expect(await offered(user, dialog)).toEqual(['Ada Lovelace (ada@example.com)', 'Claude']))
  await pick(user, dialog, 'Claude')
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Role' }), 'No access')
  await user.click(dialog.getByRole('button', { name: 'Add' }))

  expect(await within(own).findByRole('combobox', { name: 'Role of Claude' })).toHaveValue('none')
  expect(put.bodies).toEqual([{ principal_kind: 'agent', principal_id: CLAUDE_AGENT.id, role: 'none' }])
  expect(rowTexts(inherited)[2]).toBe('ClaudeAgentViewer (replaced on this list)')
})

test('on a human-only list the dialog says that agents have no access whatever the grants', async () => {
  mockApi(listRoutes(todoList(WEBSITE, BACKLOG.id, 'Backlog', { mode: 'human_only' })))
  renderApp(LIST_PAGE)

  const { dialog } = await openShare('Share Backlog')

  expect(dialog.getByRole('note')).toHaveTextContent(
    'This list is human only: AI agents cannot access it, whatever role they are given here or on the project.',
  )
  expect(await dialog.findByText('Nobody has a role of their own on this list.')).toBeInTheDocument()
})

test('only a list admin gets the Share button on the list page', async () => {
  mockApi(
    listRoutes(todoList(WEBSITE, BACKLOG.id, 'Backlog', { role: 'editor', actions: ['read', 'change_items', 'edit_list'] })),
  )
  renderApp(LIST_PAGE)

  expect(await screen.findByRole('textbox', { name: 'Add an item' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument()
})

test('the picker finds people by name or email, and a typed text that matches nobody offers nothing', async () => {
  mockApi(projectRoutes())
  renderApp(PROJECT_PAGE)
  const { user, dialog } = await openShare('Share Website')
  const field = await dialog.findByRole('combobox', { name: 'Person or agent' })
  await waitFor(async () => expect(await offered(user, dialog)).toHaveLength(2))

  await user.type(field, 'GRACE@')
  expect(within(dialog.getByRole('listbox')).getAllByRole('option').map((option) => option.textContent)).toEqual([
    'Grace Hopper (grace@example.com)',
  ])
  expect(field).toHaveAttribute('aria-expanded', 'true')
  await user.clear(field)
  await user.type(field, 'nobody')
  expect(dialog.queryByRole('listbox')).not.toBeInTheDocument()
  expect(field).toHaveAttribute('aria-expanded', 'false')

  // The keyboard picks too; Escape closes the list, not the dialog.
  await user.clear(field)
  await user.keyboard('{ArrowDown}{ArrowDown}')
  expect(field).toHaveAttribute('aria-activedescendant')
  await user.keyboard('{Enter}')
  expect(field).toHaveValue('Claude')
  await user.keyboard('{ArrowDown}{Escape}')
  expect(dialog.queryByRole('listbox')).not.toBeInTheDocument()
  expect(screen.getByRole('dialog', { name: 'Share Website' })).toBeInTheDocument()
})

test('an invited person is offered, and their grant is shown as invited', async () => {
  const routes = projectRoutes()
  routes[`GET /api/orgs/${ACME.id}/invitees`] = json([ALAN_INVITED])
  const put = recorded((body: Schemas['GrantIn']) => json(invitationGrant('g5', ALAN_INVITED, body.role)))
  routes[`PUT ${PROJECT_GRANTS}`] = put.route
  mockApi(routes)
  renderApp(PROJECT_PAGE)
  const { user, dialog } = await openShare('Share Website')
  await waitFor(async () =>
    expect(await offered(user, dialog)).toEqual([
      'Grace Hopper (grace@example.com)',
      'alan@example.com · invited',
      'Claude',
    ]),
  )

  await pick(user, dialog, 'alan@example.com · invited', 'alan')
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Role' }), 'Editor')
  await user.click(dialog.getByRole('button', { name: 'Add' }))

  const role = await dialog.findByRole('combobox', { name: 'Role of alan@example.com' })
  expect(role).toHaveValue('editor')
  expect(put.bodies).toEqual([{ principal_kind: 'invitation', principal_id: ALAN_INVITED.id, role: 'editor' }])
  const rows = within(dialog.getByRole('list', { name: 'People and agents with access' }))
  // The address once, as the name, with the marker.
  expect(rowTexts(dialog.getByRole('list', { name: 'People and agents with access' }))[1]).toBe(
    'alan@example.comInvitedViewerEditorAdminRemove',
  )
  expect(rows.getAllByRole('listitem')).toHaveLength(2)
  expect(await offered(user, dialog)).toEqual(['Grace Hopper (grace@example.com)', 'Claude'])

  // Changed like any other grant.
  await user.selectOptions(role, 'Viewer')
  await waitFor(() => expect(put.bodies).toHaveLength(2))
  expect(put.bodies[1]).toEqual({ principal_kind: 'invitation', principal_id: ALAN_INVITED.id, role: 'viewer' })
})

test('an owner of the organization shares with a new email address, which invites it', async () => {
  const routes = projectRoutes()
  const invitee = { id: '0190a000-0000-7000-8000-0000000000e2', email: 'new@example.com' }
  const message = 'An invitation was emailed to new@example.com. They join and get access to the project "Website" when they sign in.'
  const posted = recorded((body: Schemas['ShareByEmailIn']) => {
    routes[`GET /api/orgs/${ACME.id}/invitees`] = json([invitee])
    return json({ status: 'invited', message, email_sent: true, grant: invitationGrant('g6', invitee, body.role) })
  })
  routes[`POST ${PROJECT_GRANTS}/invite`] = posted.route
  mockApi(routes)
  renderApp(PROJECT_PAGE)
  const { user, dialog } = await openShare('Share Website')
  const field = await dialog.findByRole('combobox', { name: 'Person or agent' })
  await waitFor(async () => expect(await offered(user, dialog)).toHaveLength(2))

  // An address of someone in the organization is not offered as an invitation.
  await user.type(field, 'grace@example.com')
  expect(dialog.queryByRole('option', { name: /^Invite/ })).not.toBeInTheDocument()

  await user.clear(field)
  await user.type(field, 'New@Example.com')
  await user.click(dialog.getByRole('option', { name: 'Invite new@example.com' }))
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Role' }), 'Editor')
  await user.click(dialog.getByRole('button', { name: 'Invite' }))

  expect(await dialog.findByRole('combobox', { name: 'Role of new@example.com' })).toHaveValue('editor')
  expect(posted.bodies).toEqual([{ email: 'new@example.com', role: 'editor' }])
  expect(dialog.getByRole('note')).toHaveTextContent(message)
  expect(field).toHaveValue('')
  // The new invitation is asked for again, and has its grant already.
  await waitFor(async () => expect(await offered(user, dialog)).toEqual(['Grace Hopper (grace@example.com)', 'Claude']))
})

test('a project admin who does not manage the organization cannot invite a new address', async () => {
  const routes = projectRoutes()
  routes['GET /api/me'] = json({ ...ADA_IN_ORGS, organizations: [{ ...ACME, role: 'member' }, BETA] })
  mockApi(routes)
  renderApp(PROJECT_PAGE)
  const { user, dialog } = await openShare('Share Website')
  const field = await dialog.findByRole('combobox', { name: 'Person or agent' })
  await waitFor(async () => expect(await offered(user, dialog)).toHaveLength(2))

  await user.type(field, 'new@example.com')

  expect(dialog.queryByRole('option', { name: 'Invite new@example.com' })).not.toBeInTheDocument()
  expect(
    dialog.getByText('new@example.com is not in the organization. Only its owners and admins can invite someone new.'),
  ).toBeInTheDocument()
})

test('a list is shared with a new email address with a role of its own', async () => {
  const routes = listRoutes()
  const invitee = { id: '0190a000-0000-7000-8000-0000000000e3', email: 'new@example.com' }
  const posted = recorded((body: Schemas['ListShareByEmailIn']) =>
    json({ status: 'invited', message: 'No email is sent.', email_sent: false, grant: invitationGrant('lg9', invitee, body.role) }),
  )
  routes[`POST ${LIST_GRANTS}/invite`] = posted.route
  mockApi(routes)
  renderApp(LIST_PAGE)
  const { user, dialog } = await openShare('Share Backlog')
  const field = await dialog.findByRole('combobox', { name: 'Person or agent' })

  await user.type(field, 'new@example.com')
  await user.click(await dialog.findByRole('option', { name: 'Invite new@example.com' }))
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Role' }), 'No access')
  await user.click(dialog.getByRole('button', { name: 'Invite' }))

  const own = await dialog.findByRole('list', { name: 'Access to this list only' })
  expect(await within(own).findByRole('combobox', { name: 'Role of new@example.com' })).toHaveValue('none')
  expect(within(own).getByText('Invited')).toBeInTheDocument()
  expect(posted.bodies).toEqual([{ email: 'new@example.com', role: 'none' }])
})
