import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { signIn } from './helpers.ts'

interface Me {
  organizations: { id: string; slug: string }[]
}

/**
 * A project with one list in the signed-in user's organization, made through the API.
 * `page.request` has the user's session but is not the tab: what it changes is, for the
 * page, a change by someone else.
 */
async function newList(page: Page) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  const project = await page.request.post(`/api/orgs/${organization.id}/projects`, { data: { name: 'Household' } })
  expect(project.status()).toBe(201)
  const { id: projectId } = (await project.json()) as { id: string }
  const list = await page.request.post(`/api/projects/${projectId}/lists`, { data: { name: 'Groceries' } })
  expect(list.status()).toBe(201)
  const { id: listId } = (await list.json()) as { id: string }
  return {
    projectId,
    listId,
    projectUrl: `/o/${organization.slug}/p/${projectId}`,
    listUrl: `/o/${organization.slug}/l/${listId}`,
  }
}

/** Open a page of the organization and wait until its live stream is open. */
async function openLive(page: Page, url: string) {
  const stream = page.waitForResponse((response) => /\/api\/orgs\/[^/]+\/events/.test(response.url()))
  await page.goto(url)
  expect((await stream).headers()['content-type']).toContain('text/event-stream')
}

test('what someone else does to the items of a list shows without a reload', async ({ page }) => {
  await signIn(page)
  const { listId, listUrl } = await newList(page)
  await openLive(page, listUrl)
  await expect(page.getByRole('textbox', { name: 'Add an item' })).toBeVisible()

  const added = await page.request.post(`/api/lists/${listId}/items`, { data: { title: 'Buy milk' } })
  const { id: itemId } = (await added.json()) as { id: string }
  const open = page.getByRole('list', { name: 'Open items' })
  await expect(open.getByText('Buy milk')).toBeVisible()

  await page.request.patch(`/api/items/${itemId}`, { data: { title: 'Buy oat milk' } })
  await expect(open.getByText('Buy oat milk')).toBeVisible()

  await page.request.patch(`/api/items/${itemId}`, { data: { status: 'done' } })
  await expect(page.getByRole('list', { name: 'Open items' })).toHaveCount(0)

  await page.request.delete(`/api/items/${itemId}`)
  await expect(page.getByText('Buy oat milk')).toHaveCount(0)
})

test('a new list and a new project show without a reload', async ({ page }) => {
  await signIn(page)
  const { projectId, projectUrl } = await newList(page)
  await openLive(page, projectUrl)
  const main = page.getByRole('main')
  await expect(main.getByRole('link', { name: 'Groceries' })).toBeVisible()

  await page.request.post(`/api/projects/${projectId}/lists`, { data: { name: 'Chores' } })
  await expect(main.getByRole('link', { name: 'Chores' })).toBeVisible()
  // Also under the project in the sidebar.
  await expect(page.getByRole('navigation', { name: 'Projects' }).getByRole('link', { name: 'Chores' })).toBeVisible()

  const me = (await (await page.request.get('/api/me')).json()) as Me
  await page.request.post(`/api/orgs/${me.organizations[0].id}/projects`, { data: { name: 'Garden' } })
  await expect(page.getByRole('navigation', { name: 'Projects' }).getByRole('link', { name: 'Garden' })).toBeVisible()
})

test('a tab is told about what happens in another tab', async ({ page, context }) => {
  await signIn(page)
  const { listUrl } = await newList(page)
  await openLive(page, listUrl)
  const other = await context.newPage()
  await openLive(other, listUrl)

  const input = other.getByRole('textbox', { name: 'Add an item' })
  await input.fill('Buy milk')
  await input.press('Enter')

  await expect(page.getByRole('list', { name: 'Open items' }).getByText('Buy milk')).toBeVisible()
  // And the tab that made the change shows it once.
  await expect(other.getByRole('list', { name: 'Open items' }).getByText('Buy milk')).toHaveCount(1)
})
