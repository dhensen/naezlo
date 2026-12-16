import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { openItem, signIn } from './helpers.ts'

// Fields in an item's details: the due date, and the agent session (where the agent session
// that worked on the item can be resumed).

interface Me {
  organizations: { id: string; slug: string }[]
}

const RESUME = 'claude --resume 8a5a44fc-0c1e-4b7a-9f3e-2d6c1a0b5e7f in ~/work/app on laptop'

/** A list with one item in the signed-in user's organization: the page and the item's id. */
async function listWithItem(page: Page) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  const created = async (url: string, data: object) => {
    const response = await page.request.post(url, { data })
    expect(response.status()).toBe(201)
    return ((await response.json()) as { id: string }).id
  }
  const projectId = await created(`/api/orgs/${organization.id}/projects`, { name: 'Website' })
  const listId = await created(`/api/projects/${projectId}/lists`, { name: 'Launch' })
  const itemId = await created(`/api/lists/${listId}/items`, { title: 'Write copy' })
  return { path: `/o/${organization.slug}/l/${listId}`, itemId }
}

test('the agent session shows in the details and a person can change it', async ({ page }) => {
  await signIn(page)
  const { path, itemId } = await listWithItem(page)
  // What an agent leaves behind: the item's session and a comment from that session.
  expect((await page.request.patch(`/api/items/${itemId}`, { data: { agent_session: RESUME } })).status()).toBe(200)
  const commented = await page.request.post(`/api/items/${itemId}/comments`, {
    data: { text: 'Started on it.', agent_session: RESUME },
  })
  expect(commented.status()).toBe(201)
  await page.goto(path)

  await openItem(page, 'Write copy')
  await page.getByRole('button', { name: /^Added by/ }).click()
  const session = page.getByRole('group', { name: 'Agent session' })
  await expect(session).toContainText(RESUME)
  await expect(session.getByRole('button', { name: 'Copy agent session' })).toBeVisible()
  await expect(page.getByRole('article', { name: /^Comment by / })).toContainText(`session: ${RESUME}`)

  await session.getByRole('button', { name: 'Edit agent session' }).click()
  const field = page.getByRole('textbox', { name: 'Agent session' })
  await field.fill('https://claude.ai/code/session_1')
  const saved = page.waitForResponse((response) => response.request().method() === 'PATCH')
  await field.press('Enter')
  expect((await saved).status()).toBe(200)

  await page.reload()
  await page.getByRole('dialog').getByRole('button', { name: /^Added by/ }).click()
  await expect(page.getByRole('group', { name: 'Agent session' })).toContainText('https://claude.ai/code/session_1')
})

test('a due date set in the details shows in the row and stays after a reload', async ({ page }) => {
  await signIn(page)
  const { path } = await listWithItem(page)
  await page.goto(path)
  const items = page.getByRole('list', { name: 'Open items' })
  await expect(items.getByRole('img', { name: /^Due / })).toHaveCount(0)

  await page.getByRole('button', { name: 'Details of Write copy' }).click()
  const field = page.getByLabel('Due date', { exact: true })
  await field.fill('2030-03-15')
  const saved = page.waitForResponse((response) => response.request().method() === 'PATCH')
  await field.press('Enter')
  expect((await saved).status()).toBe(200)
  await expect(items.getByRole('img', { name: 'Due 15 Mar 2030' })).toBeVisible()

  await page.reload()
  await expect(items.getByRole('img', { name: 'Due 15 Mar 2030' })).toBeVisible()

  // A day that has passed: overdue while the item is open. (The address still names the item.)
  await expect(page.getByLabel('Due date', { exact: true })).toHaveValue('2030-03-15')
  await page.getByLabel('Due date', { exact: true }).fill('2020-01-02')
  await page.getByLabel('Due date', { exact: true }).blur()
  await expect(items.getByRole('img', { name: 'Due 2 Jan 2020, overdue' })).toBeVisible()

  const cleared = page.waitForResponse((response) => response.request().method() === 'PATCH')
  await page.getByRole('button', { name: 'Clear due date' }).click()
  expect((await cleared).status()).toBe(200)
  await expect(items.getByRole('img', { name: /^Due / })).toHaveCount(0)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('a row with a due date and an agent session in its details fits the screen', async ({ page }) => {
    await signIn(page)
    const { path, itemId } = await listWithItem(page)
    const response = await page.request.patch(`/api/items/${itemId}`, {
      data: { due_on: '2030-03-15', agent_session: `${RESUME} ${'x'.repeat(120)}` },
    })
    expect(response.status()).toBe(200)
    await page.goto(path)

    await expect(page.getByRole('img', { name: 'Due 15 Mar 2030' })).toBeVisible()
    await page.getByRole('button', { name: 'Details of Write copy' }).tap()
    await expect(page.getByLabel('Due date', { exact: true })).toHaveCSS('font-size', '16px')
    const clear = await page.getByRole('button', { name: 'Clear due date' }).boundingBox()
    expect(clear?.height).toBeGreaterThanOrEqual(36)
    await page.getByRole('button', { name: /^Added by/ }).tap()
    await expect(page.getByRole('group', { name: 'Agent session' })).toBeVisible()
    const overflow = await page.evaluate<number>(
      'document.documentElement.scrollWidth - document.documentElement.clientWidth',
    )
    expect(overflow).toBe(0)
  })
})
