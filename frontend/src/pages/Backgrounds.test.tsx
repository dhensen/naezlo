import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test } from 'vitest'

import type { Schemas } from '../api/client'
import { ACME, ADA_IN_ORGS, BETA, json, mockApi, project, todoList } from '../test/api'
import { renderApp } from '../test/render'

type Routes = Parameters<typeof mockApi>[0]

const SUNSET = { kind: 'preset', id: 'sunset-gradient' } as const
const MINT = { kind: 'preset', id: 'mint' } as const
const PHOTO = { kind: 'image', image_id: '0190a000-0000-7000-8000-0000000000e1' } as const

const WEBSITE = project(ACME, '0190a000-0000-7000-8000-0000000000b1', 'Website')
const BACKLOG = todoList(WEBSITE, '0190a000-0000-7000-8000-0000000000c1', 'Backlog')
const LIST_PAGE = `/o/acme/l/${BACKLOG.id}`
const PROJECT_PAGE = `/o/acme/p/${WEBSITE.id}`

function routes(list: Schemas['ListOut'] = BACKLOG, shown: Schemas['ProjectOut'] = WEBSITE): Routes {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    [`GET /api/orgs/${ACME.id}/projects`]: json([shown]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/projects/${shown.id}`]: json(shown),
    [`GET /api/projects/${shown.id}/lists`]: json([list]),
    [`GET /api/lists/${list.id}`]: json(list),
    [`GET /api/lists/${list.id}/items`]: json([]),
    [`GET /api/lists/${list.id}/assignees`]: json([]),
  }
}

/** A route that records the JSON bodies it gets (null for a DELETE) and answers with `answer`. */
function recorded(answer: (body: never) => Response) {
  const bodies: unknown[] = []
  const route = async (request: Request) => {
    const body: unknown = request.method === 'DELETE' ? null : await request.json()
    bodies.push(body)
    return answer(body as never)
  }
  return { bodies, route }
}

async function listPage() {
  return screen.findByRole('heading', { level: 1, name: 'Backlog' })
}

test('the background the user sees is drawn behind the list page', async () => {
  mockApi(routes({ ...BACKLOG, effective_background: SUNSET }))
  renderApp(LIST_PAGE)

  await listPage()
  expect(screen.getByTestId('page-background')).toHaveClass('backdrop-sunset-gradient')
})

test('an image is drawn from its address', async () => {
  mockApi(routes({ ...BACKLOG, effective_background: PHOTO }))
  renderApp(LIST_PAGE)

  await listPage()
  const background = screen.getByTestId('page-background')
  expect(background).toHaveClass('backdrop-image')
  expect(background.style.getPropertyValue('--backdrop')).toBe(`url("/api/backgrounds/${PHOTO.image_id}")`)
})

test('without a background the page is plain, and the menu has no "Background…"', async () => {
  mockApi(routes())
  renderApp(LIST_PAGE)

  await listPage()
  expect(screen.queryByTestId('page-background')).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'List options' }))
  expect(screen.queryByRole('button', { name: 'Background…' })).not.toBeInTheDocument()
})

test('where allowed, everyone chooses their own background for a list in its menu', async () => {
  const allowed = { ...BACKLOG, background: SUNSET, effective_background: SUNSET, personal_background_allowed: true }
  const put = recorded((body: { background: Schemas['PresetBackground'] }) =>
    json({ ...allowed, effective_background: body.background, has_personal_background: true }),
  )
  const remove = recorded(() => json(allowed))
  mockApi({
    ...routes(allowed),
    [`PUT /api/lists/${BACKLOG.id}/my-background`]: put.route,
    [`DELETE /api/lists/${BACKLOG.id}/my-background`]: remove.route,
  })
  renderApp(LIST_PAGE)

  await listPage()
  await userEvent.click(screen.getByRole('button', { name: 'List options' }))
  await userEvent.click(screen.getByRole('button', { name: 'Background…' }))
  const dialog = screen.getByRole('dialog', { name: 'Your background' })
  expect(within(dialog).getByRole('radio', { name: 'Use the default' })).toBeChecked()
  await userEvent.click(within(dialog).getByRole('radio', { name: 'Mint' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(put.bodies).toEqual([{ background: MINT }])
  expect(screen.getByTestId('page-background')).toHaveClass('backdrop-mint')

  // Their own choice is what the dialog starts with; "Use the default" forgets it.
  await userEvent.click(screen.getByRole('button', { name: 'List options' }))
  await userEvent.click(screen.getByRole('button', { name: 'Background…' }))
  const again = screen.getByRole('dialog', { name: 'Your background' })
  expect(within(again).getByRole('radio', { name: 'Mint' })).toBeChecked()
  await userEvent.click(within(again).getByRole('radio', { name: 'Use the default' }))
  await userEvent.click(within(again).getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(remove.bodies).toEqual([null])
  expect(screen.getByTestId('page-background')).toHaveClass('backdrop-sunset-gradient')
})

test('"None" as one\'s own background is sent as no background', async () => {
  const allowed = { ...BACKLOG, effective_background: SUNSET, personal_background_allowed: true }
  const put = recorded(() => json({ ...allowed, effective_background: null, has_personal_background: true }))
  mockApi({ ...routes(allowed), [`PUT /api/lists/${BACKLOG.id}/my-background`]: put.route })
  renderApp(LIST_PAGE)

  await listPage()
  await userEvent.click(screen.getByRole('button', { name: 'List options' }))
  await userEvent.click(screen.getByRole('button', { name: 'Background…' }))
  await userEvent.click(screen.getByRole('radio', { name: 'None' }))
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(screen.queryByTestId('page-background')).not.toBeInTheDocument())
  expect(put.bodies).toEqual([{ background: null }])
})

test('a list editor sets the list\'s own background and whether everyone may choose theirs', async () => {
  const patch = recorded((body: Partial<Schemas['ListOut']>) =>
    json({ ...BACKLOG, ...body, effective_background: body.background ?? null }),
  )
  mockApi({ ...routes(), [`PATCH /api/lists/${BACKLOG.id}`]: patch.route })
  renderApp(LIST_PAGE)

  await userEvent.click(await screen.findByRole('button', { name: 'Edit list' }))
  const dialog = screen.getByRole('dialog', { name: 'Edit list' })
  expect(within(dialog).getByRole('radio', { name: 'Same as project' })).toBeChecked()
  // Without a background of its own the list follows the project in that too.
  expect(within(dialog).queryByRole('checkbox', { name: /choose their own/ })).not.toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('radio', { name: 'Sunset' }))
  await userEvent.click(within(dialog).getByRole('checkbox', { name: /choose their own/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(patch.bodies).toEqual([{ background: SUNSET, allow_personal_background: true }])
  expect(screen.getByTestId('page-background')).toHaveClass('backdrop-sunset-gradient')
})

test('a project editor sets the project\'s background', async () => {
  const patch = recorded((body: Partial<Schemas['ProjectOut']>) =>
    json({ ...WEBSITE, ...body, effective_background: body.background ?? null }),
  )
  mockApi({ ...routes(), [`PATCH /api/projects/${WEBSITE.id}`]: patch.route })
  renderApp(PROJECT_PAGE)

  await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
  const dialog = screen.getByRole('dialog', { name: 'Edit project' })
  expect(within(dialog).getByRole('radio', { name: 'None' })).toBeChecked()
  await userEvent.click(within(dialog).getByRole('radio', { name: 'Mint' }))
  await userEvent.click(within(dialog).getByRole('checkbox', { name: /choose their own/ }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(patch.bodies).toEqual([
    { name: 'Website', description: null, background: MINT, allow_personal_background: true },
  ])
  expect(screen.getByTestId('page-background')).toHaveClass('backdrop-mint')
})

test('a viewer sees the project\'s background, and no "My background" where it is not allowed', async () => {
  const viewer = { ...WEBSITE, role: 'viewer' as const, effective_background: SUNSET }
  mockApi(routes(BACKLOG, viewer))
  renderApp(PROJECT_PAGE)

  await screen.findByRole('heading', { level: 1, name: 'Website' })
  expect(screen.getByTestId('page-background')).toHaveClass('backdrop-sunset-gradient')
  expect(screen.queryByRole('button', { name: 'My background' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
})

test('"My background" opens the choice where the project allows it', async () => {
  mockApi(routes(BACKLOG, { ...WEBSITE, role: 'viewer', personal_background_allowed: true }))
  renderApp(PROJECT_PAGE)

  await userEvent.click(await screen.findByRole('button', { name: 'My background' }))
  expect(screen.getByRole('dialog', { name: 'Your background' })).toBeInTheDocument()
})
