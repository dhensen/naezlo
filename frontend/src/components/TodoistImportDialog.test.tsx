import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import type { Schemas } from '../api/client'
import { ACME, ADA_IN_ORGS, apiError, BETA, json, mockApi, project } from '../test/api'
import { renderApp } from '../test/render'

type Routes = Parameters<typeof mockApi>[0]

const HOME = project(ACME, '0190a000-0000-7000-8000-0000000000c1', 'Home')
const HOUSE = project(ACME, '0190a000-0000-7000-8000-0000000000c2', 'House')
const ORG_IMPORT = `POST /api/orgs/${ACME.id}/imports/todoist`

// Fixed "now": relative dates count from this day by default.
beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 12, 10, 0), toFake: ['Date'] })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function summary(overrides: Partial<Schemas['TodoistImportOut']> = {}): Schemas['TodoistImportOut'] {
  return {
    dry_run: true,
    project_id: null,
    lists: [
      { id: null, name: 'Home', item_count: 12, comment_count: 1 },
      { id: null, name: 'Garden', item_count: 3, comment_count: 1 },
    ],
    item_count: 15,
    comment_count: 2,
    due_date_count: 9,
    unreadable_dates: [{ title: 'Read the meter', text: 'some day soon' }],
    warnings: [],
    ...overrides,
  }
}

/**
 * A route that answers the dry run and the import, and keeps the forms it got. jsdom's `File`
 * does not survive the trip through `Request`, so the fields are taken where the form is built.
 */
function importRoute(forms: Record<string, string>[], done: Schemas['TodoistImportOut']) {
  const append = vi.spyOn(FormData.prototype, 'append')
  let seen = 0
  return () => {
    const fields: Record<string, string> = {}
    for (const [key, value] of append.mock.calls.slice(seen)) {
      fields[key] = typeof value === 'string' ? value : `file:${(value as File).name}`
    }
    seen = append.mock.calls.length
    forms.push(fields)
    return json(fields.dry_run === 'true' ? summary() : done)
  }
}

function csv(name = 'Home.csv', lastModified = new Date(2026, 11, 1, 9, 0).getTime()): File {
  return new File(['﻿TYPE,CONTENT\r\n'], name, { type: 'text/csv', lastModified })
}

function routes(extra: Routes = {}): Routes {
  return {
    'GET /api/me': json(ADA_IN_ORGS),
    [`GET /api/orgs/${ACME.id}/projects`]: json([HOUSE]),
    [`GET /api/orgs/${BETA.id}/projects`]: json([]),
    [`GET /api/projects/${HOUSE.id}`]: json(HOUSE),
    [`GET /api/projects/${HOUSE.id}/lists`]: json([]),
    [`GET /api/projects/${HOME.id}`]: json(HOME),
    [`GET /api/projects/${HOME.id}/lists`]: json([]),
    ...extra,
  }
}

async function openDialog() {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
  await user.click(await screen.findByRole('button', { name: /^(Organization options|List options of this project)$/ }))
  await user.click(screen.getByRole('button', { name: 'Import from Todoist…' }))
  return { user, dialog: screen.getByRole('dialog', { name: 'Import from Todoist' }) }
}

test('imports a new project: the name from the file, a preview, then the project', async () => {
  const forms: Record<string, string>[] = []
  mockApi(routes({ [ORG_IMPORT]: importRoute(forms, summary({ dry_run: false, project_id: HOME.id })) }))
  renderApp('/o/acme')
  const { user, dialog } = await openDialog()

  await user.upload(within(dialog).getByLabelText('Todoist CSV file'), csv('Home.csv'))
  expect(within(dialog).getByLabelText('Project name')).toHaveValue('Home')
  expect(within(dialog).getByRole('radio', { name: 'Now' })).toBeChecked()
  expect(within(dialog).getByRole('radio', { name: 'Now' })).toHaveAccessibleDescription('Today, 12 Dec 2026')
  expect(within(dialog).getByRole('radio', { name: "The file's date" })).toHaveAccessibleDescription(
    '1 Dec 2026, when the file was saved',
  )
  expect(within(dialog).queryByRole('button', { name: 'Import' })).not.toBeInTheDocument()

  await user.click(within(dialog).getByRole('button', { name: 'Preview' }))

  const preview = await within(dialog).findByRole('region', { name: 'Preview' })
  expect(preview).toHaveTextContent('2 lists, 15 items, 2 comments.')
  expect(within(within(preview).getByRole('list', { name: 'Lists to import' })).getAllByRole('listitem').map((row) => row.textContent)).toEqual([
    'Home: 12 items',
    'Garden: 3 items',
  ])
  expect(preview).toHaveTextContent('1 date could not be read; the item gets it in its notes:')
  expect(within(preview).getByRole('list', { name: 'Dates that could not be read' })).toHaveTextContent(
    '“some day soon” (Read the meter)',
  )
  expect(forms).toEqual([
    { file: 'file:Home.csv', project_name: 'Home', reference_date: '2026-12-12', dry_run: 'true' },
  ])

  await user.click(within(dialog).getByRole('button', { name: 'Import' }))

  await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(`/o/acme/p/${HOME.id}`))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  expect(forms[1]).toEqual({ file: 'file:Home.csv', project_name: 'Home', reference_date: '2026-12-12', dry_run: 'false' })
})

test("relative dates count from the file's date or a picked one, and a change asks for a new preview", async () => {
  const forms: Record<string, string>[] = []
  mockApi(routes({ [ORG_IMPORT]: importRoute(forms, summary({ dry_run: false, project_id: HOME.id })) }))
  renderApp('/o/acme')
  const { user, dialog } = await openDialog()
  await user.upload(within(dialog).getByLabelText('Todoist CSV file'), csv('Groceries.csv'))
  await user.clear(within(dialog).getByLabelText('Project name'))
  await user.type(within(dialog).getByLabelText('Project name'), 'Shopping')

  await user.click(within(dialog).getByRole('radio', { name: "The file's date" }))
  await user.click(within(dialog).getByRole('button', { name: 'Preview' }))
  await within(dialog).findByRole('region', { name: 'Preview' })

  await user.click(within(dialog).getByRole('radio', { name: 'Pick a date' }))
  expect(within(dialog).queryByRole('region', { name: 'Preview' })).not.toBeInTheDocument()
  const picker = within(dialog).getByLabelText('Relative dates count from this date')
  await user.clear(picker)
  await user.type(picker, '2027-01-04')
  await user.click(within(dialog).getByRole('button', { name: 'Preview' }))
  await within(dialog).findByRole('region', { name: 'Preview' })

  expect(forms.map((form) => [form.project_name, form.reference_date, form.dry_run])).toEqual([
    ['Shopping', '2026-12-01', 'true'],
    ['Shopping', '2027-01-04', 'true'],
  ])
})

test('the error of a file that is not an export', async () => {
  mockApi(
    routes({
      [ORG_IMPORT]: apiError(422, 'not_a_todoist_export', 'This is not a Todoist export: its first line must be TYPE,…'),
    }),
  )
  renderApp('/o/acme')
  const { user, dialog } = await openDialog()
  await user.upload(within(dialog).getByLabelText('Todoist CSV file'), csv('contacts.csv'))

  await user.click(within(dialog).getByRole('button', { name: 'Preview' }))

  expect(await within(dialog).findByRole('alert')).toHaveTextContent('This is not a Todoist export')
  expect(within(dialog).queryByRole('region', { name: 'Preview' })).not.toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Preview' })).toBeInTheDocument()
})

test('an editor adds the lists to the project they are on', async () => {
  const forms: Record<string, string>[] = []
  const answer = summary({
    dry_run: false,
    project_id: HOUSE.id,
    lists: [{ id: 'l1', name: 'Home', item_count: 1, comment_count: 0 }],
  })
  mockApi(routes({ [`POST /api/projects/${HOUSE.id}/imports/todoist`]: importRoute(forms, answer) }))
  renderApp(`/o/acme/p/${HOUSE.id}`)
  const { user, dialog } = await openDialog()
  expect(dialog).toHaveTextContent('Adds the lists of a Todoist project to House')

  await user.upload(within(dialog).getByLabelText('Todoist CSV file'), csv('Home.csv'))
  expect(within(dialog).getByLabelText('List for tasks outside a section')).toHaveValue('Home')
  await user.click(within(dialog).getByRole('button', { name: 'Preview' }))
  await user.click(await within(dialog).findByRole('button', { name: 'Import' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(screen.getByTestId('location')).toHaveTextContent(`/o/acme/p/${HOUSE.id}`)
  expect(forms.map((form) => [form.list_name, form.dry_run])).toEqual([
    ['Home', 'true'],
    ['Home', 'false'],
  ])
})

test('the import is not a button of its own on the page', async () => {
  mockApi(routes())
  renderApp('/o/acme')

  expect(await screen.findByRole('button', { name: 'Organization options' })).toBeInTheDocument()
  expect(screen.queryByText(/Todoist/)).not.toBeInTheDocument()
})

test('viewers of a project get no import', async () => {
  const viewing = { ...HOUSE, role: 'viewer' as const }
  mockApi(routes({ [`GET /api/projects/${HOUSE.id}`]: json(viewing) }))
  renderApp(`/o/acme/p/${HOUSE.id}`)

  expect(await screen.findByRole('heading', { level: 1, name: 'House' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'List options of this project' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Import from Todoist…' })).not.toBeInTheDocument()
})
