import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { signIn } from './helpers.ts'

/** A list "Groceries" with two open items, a done one and a comment, shared with an agent and an
 * invited person; made through the API. */
async function newList(page: Page) {
  async function post(path: string, data: object) {
    const response = await page.request.post(path, { data })
    expect(response.ok(), `${path}: ${response.status()}`).toBe(true)
    return (await response.json()) as { id: string }
  }
  const me = (await (await page.request.get('/api/me')).json()) as { organizations: { id: string; slug: string }[] }
  const [organization] = me.organizations
  const agent = await post(`/api/orgs/${organization.id}/agents`, { name: 'Claude' })
  const project = await post(`/api/orgs/${organization.id}/projects`, { name: 'Household' })
  const list = await post(`/api/projects/${project.id}/lists`, { name: 'Groceries', mode: 'mixed' })
  const milk = await post(`/api/lists/${list.id}/items`, { title: 'Milk' })
  await post(`/api/lists/${list.id}/items`, { title: 'Bread' })
  const eggs = await post(`/api/lists/${list.id}/items`, { title: 'Eggs' })
  expect((await page.request.patch(`/api/items/${eggs.id}`, { data: { status: 'done' } })).ok()).toBe(true)
  await post(`/api/items/${milk.id}/comments`, { text: 'The blue one.' })
  const grant = { principal_kind: 'agent', principal_id: agent.id, role: 'editor' }
  expect((await page.request.put(`/api/lists/${list.id}/grants`, { data: grant })).ok()).toBe(true)
  await post(`/api/lists/${list.id}/grants/invite`, { email: 'someone.with.a.long.address@example.com', role: 'viewer' })
  return { listUrl: `/o/${organization.slug}/l/${list.id}`, projectUrl: `/o/${organization.slug}/p/${project.id}` }
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 667 },
]) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport, hasTouch: viewport.width < 640 })

    test('delete a list from its own page, after reading what goes and typing "delete list"', async ({ page }) => {
      const user = await signIn(page)
      const { listUrl, projectUrl } = await newList(page)
      await page.goto(listUrl)

      await page.getByRole('button', { name: 'List options' }).click()
      await page.getByRole('button', { name: 'Delete list…' }).click()
      const dialog = page.getByRole('dialog', { name: 'Delete Groceries?' })
      await expect(dialog).toContainText('Groceries in Household')
      await expect(dialog).toContainText('3 items (2 open, 1 done) with 1 comment')
      const access = dialog.getByRole('list', { name: 'Who loses access (3)' }).getByRole('listitem')
      await expect(access).toHaveText([
        `${user.name} (you)Admin`,
        'ClaudeEditor',
        'someone.with.a.long.address@example.com (invited)Viewer',
      ])
      // The page behind it and the dialog itself never scroll sideways.
      expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true)
      expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
      await expect(dialog.getByRole('button', { name: 'Delete list' })).toBeInViewport()
      const directory = process.env.SCREENSHOT_DIR
      if (directory) {
        await page.screenshot({ path: `${directory}/delete-list-${viewport.width}.png` })
        await page.emulateMedia({ colorScheme: 'dark' })
        await page.screenshot({ path: `${directory}/delete-list-${viewport.width}-dark.png` })
      }

      const confirm = dialog.getByRole('button', { name: 'Delete list' })
      await expect(confirm).toBeDisabled()
      await dialog.getByLabel('Type delete list to confirm').fill('delete')
      await expect(confirm).toBeDisabled()
      await dialog.getByLabel('Type delete list to confirm').fill('delete list')
      await confirm.click()

      await expect(page).toHaveURL(projectUrl)
      await expect(page.getByText('This project has no lists yet.')).toBeVisible()
      await page.goto(listUrl)
      await expect(page.getByRole('heading', { level: 1, name: 'List not found' })).toBeVisible()
    })
  })
}
