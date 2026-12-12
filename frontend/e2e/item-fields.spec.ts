import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { signIn } from './helpers.ts'

// Fields in an item's details: the agent session (where the agent session that worked on the
// item can be resumed).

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

  await page.getByRole('button', { name: 'Details of Write copy' }).click()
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
  await page.getByRole('button', { name: 'Details of Write copy' }).click()
  await expect(page.getByRole('group', { name: 'Agent session' })).toContainText('https://claude.ai/code/session_1')
})
