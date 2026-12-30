import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { chooseAction, openItem, signIn } from './helpers.ts'

// An existing item becomes a subtask, goes to another item and is an item of its own again, on a
// wide screen and on a phone, while a second tab follows.

interface Me {
  organizations: { id: string; slug: string }[]
}

async function openList(page: Page, titles: string[]) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  const created = async (url: string, data: object) => {
    const response = await page.request.post(url, { data })
    expect(response.status()).toBe(201)
    return ((await response.json()) as { id: string }).id
  }
  const projectId = await created(`/api/orgs/${organization.id}/projects`, { name: 'Household' })
  const listId = await created(`/api/projects/${projectId}/lists`, { name: 'Weekend' })
  for (const title of titles) {
    await created(`/api/lists/${listId}/items`, { title })
  }
  await page.goto(`/o/${organization.slug}/l/${listId}`)
  return listId
}

/** The titles of the list in the order the server has them, the subtasks indented. */
async function stored(page: Page, listId: string) {
  const items = (await (await page.request.get(`/api/lists/${listId}/items`)).json()) as {
    title: string
    parent_id: string | null
  }[]
  return items.map((item) => (item.parent_id === null ? item.title : `- ${item.title}`))
}

/** Keeps a picture of the page when SCREENSHOT_DIR is set (to look at it by hand). */
async function picture(page: Page, name: string) {
  const directory = process.env.SCREENSHOT_DIR
  if (directory) {
    const width = page.viewportSize()?.width ?? 0
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme })
      await page.screenshot({ path: `${directory}/${name}-${width < 640 ? 'phone' : 'desktop'}-${colorScheme}.png` })
    }
    await page.emulateMedia({ colorScheme: 'light' })
  }
}

const LONG = 'Invite the neighbours, the whole choir and everyone from the allotment'

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 667 },
]) {
  const phone = viewport.width < 640
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport, hasTouch: phone })

    test('an item becomes a subtask, moves to another item and stands on its own again', async ({ page, context }) => {
      await signIn(page)
      const listId = await openList(page, ['Plan the party', LONG, 'Do taxes'])
      const other = await context.newPage()
      await other.goto(page.url())
      await expect(other.getByRole('button', { name: 'Details of Do taxes', exact: true })).toBeVisible()
      await page.bringToFront()

      await chooseAction(page, 'Do taxes', 'Make a subtask of…')
      const dialog = page.getByRole('dialog', { name: 'Make Do taxes a subtask' })
      const options = dialog.getByRole('option')
      await expect(options).toHaveText(['Plan the party', LONG])
      for (const option of await options.all()) {
        expect((await option.boundingBox())!.height).toBeGreaterThanOrEqual(36)
      }
      await options.first().click()
      await picture(page, 'choose-parent')
      expect(
        await page.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth'),
      ).toBe(0)
      await dialog.getByRole('button', { name: 'Make a subtask' }).click()
      await expect(dialog).toBeHidden()
      await expect.poll(() => stored(page, listId)).toEqual(['Plan the party', '- Do taxes', LONG])

      // The other tab follows.
      const steps = (on: Page, title: string) => on.getByRole('button', { name: `Subtasks of ${title}: 0 of 1 done` })
      await other.bringToFront()
      await expect(steps(other, 'Plan the party')).toBeVisible()
      await page.bringToFront()

      // From the opened item, with the keyboard.
      if (phone) {
        await steps(page, 'Plan the party').click()
      }
      const opened = await openItem(page, 'Do taxes')
      await expect(opened.getByRole('button', { name: 'Plan the party' })).toBeVisible()
      await opened.getByRole('button', { name: 'More actions for Do taxes' }).click()
      await picture(page, 'parent-menu')
      await opened.getByRole('button', { name: 'Move to another item…' }).click()
      const field = page.getByRole('combobox', { name: 'Item' })
      await field.fill('neighb')
      await field.press('Enter')
      await field.press('Enter')
      await expect.poll(() => stored(page, listId)).toEqual(['Plan the party', LONG, '- Do taxes'])
      await expect(opened.getByRole('button', { name: LONG })).toBeVisible()

      await opened.getByRole('button', { name: 'More actions for Do taxes' }).click()
      await opened.getByRole('button', { name: 'Make it an item of its own' }).click()
      await expect.poll(() => stored(page, listId)).toEqual(['Plan the party', LONG, 'Do taxes'])
      await expect(opened.getByText('Part of')).toBeHidden()
      await other.bringToFront()
      await expect(steps(other, LONG)).toBeHidden()
      await expect(other.getByRole('button', { name: 'Details of Do taxes', exact: true })).toBeVisible()
    })
  })
}
