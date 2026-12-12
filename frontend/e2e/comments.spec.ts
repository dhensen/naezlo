import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { signIn } from './helpers.ts'

interface Me {
  organizations: { id: string; slug: string }[]
}

/** A list with one item in the signed-in user's organization, made through the API. */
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
  await created(`/api/lists/${listId}/items`, { title: 'Write copy' })
  return `/o/${organization.slug}/l/${listId}`
}

test('a person comments on an item, sees the count, and deletes the comment', async ({ page }) => {
  const user = await signIn(page)
  await page.goto(await listWithItem(page))

  const items = page.getByRole('list', { name: 'Open items' })
  await expect(items.getByRole('img', { name: /comments?$/ })).toHaveCount(0)

  // The details: who added the item, then the comments with a field to add one.
  await page.getByRole('button', { name: 'Details of Write copy' }).click()
  await expect(page.getByText('Added by')).toBeVisible()
  await expect(page.getByText('Added by').locator('..')).toContainText(user.name)
  const comments = page.getByRole('region', { name: 'Comments on Write copy' })
  const field = comments.getByRole('textbox', { name: 'Comment on Write copy' })
  await field.fill('First draft is in the shared folder.\nReview welcome.')
  const answered = page.waitForResponse((response) => response.request().method() === 'POST')
  await comments.getByRole('button', { name: 'Comment', exact: true }).click()
  expect((await answered).status()).toBe(201)

  const mine = comments.getByRole('article', { name: `Comment by ${user.name}` })
  await expect(mine).toContainText('First draft is in the shared folder.')
  await expect(mine).toContainText('Review welcome.')
  await expect(field).toHaveValue('')
  await expect(items.getByRole('img', { name: '1 comment' })).toBeVisible()

  // Stored: still there after a reload.
  await page.reload()
  await expect(items.getByRole('img', { name: '1 comment' })).toBeVisible()
  await page.getByRole('button', { name: 'Details of Write copy' }).click()
  await expect(mine).toContainText('First draft is in the shared folder.')

  // Deleting asks in the row first.
  await mine.getByRole('button', { name: `Delete comment by ${user.name}` }).click()
  const deleted = page.waitForResponse((response) => response.request().method() === 'DELETE')
  await mine.getByRole('button', { name: 'Yes, delete' }).click()
  expect((await deleted).status()).toBe(204)
  await expect(comments.getByRole('article')).toHaveCount(0)
  await expect(items.getByRole('img', { name: /comments?$/ })).toHaveCount(0)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('the comment field is 16px and its button big enough for a thumb', async ({ page }) => {
    await signIn(page)
    await page.goto(await listWithItem(page))

    await page.getByRole('button', { name: 'Details of Write copy' }).tap()
    const comments = page.getByRole('region', { name: 'Comments on Write copy' })
    await expect(comments.getByRole('textbox', { name: 'Comment on Write copy' })).toHaveCSS('font-size', '16px')
    const box = await comments.getByRole('button', { name: 'Comment', exact: true }).boundingBox()
    expect(box?.height).toBeGreaterThanOrEqual(36)
    const overflow = await page.evaluate<number>(
      'document.documentElement.scrollWidth - document.documentElement.clientWidth',
    )
    expect(overflow).toBe(0)
  })
})
