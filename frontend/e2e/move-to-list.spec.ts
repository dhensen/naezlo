import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { chooseAction, openItem, signIn, uniqueUser } from './helpers.ts'

// An item with a subtask and a comment moves to a list of another project, on a wide screen
// and on a phone, while a second tab has it open.

interface Me {
  user: { id: string }
  organizations: { id: string; slug: string }[]
}

async function meOf(page: Page) {
  return (await (await page.request.get('/api/me')).json()) as Me
}

async function created(page: Page, url: string, data: object) {
  const response = await page.request.post(url, { data })
  expect(response.status()).toBe(201)
  return ((await response.json()) as { id: string }).id
}

/** The titles of the list in the order the server has them, the subtasks indented. */
async function stored(page: Page, listId: string) {
  const items = (await (await page.request.get(`/api/lists/${listId}/items`)).json()) as {
    title: string
    parent_id: string | null
    position: number
  }[]
  expect(items.map((item) => item.position)).toEqual(items.map((_, index) => index + 1))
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

async function expectNoSidewaysScroll(page: Page) {
  expect(
    await page.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth'),
  ).toBe(0)
}

const LONG = 'Things to sort out with the neighbours, the choir and the whole allotment'

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 667 },
]) {
  const phone = viewport.width < 640
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport, hasTouch: phone })

    test('an item with a subtask and a comment moves to a list of another project', async ({
      page,
      context,
      browser,
    }) => {
      await signIn(page)
      const [organization] = (await meOf(page)).organizations
      const household = await created(page, `/api/orgs/${organization.id}/projects`, { name: 'Household' })
      const garden = await created(page, `/api/orgs/${organization.id}/projects`, { name: 'Garden' })
      const weekend = await created(page, `/api/projects/${household}/lists`, { name: 'Weekend' })
      await created(page, `/api/projects/${household}/lists`, { name: LONG })
      const spring = await created(page, `/api/projects/${garden}/lists`, { name: 'Spring', new_items_at: 'top' })
      await created(page, `/api/lists/${spring}/items`, { title: 'Sow peas' })
      const fence = await created(page, `/api/lists/${weekend}/items`, { title: 'Fix the fence' })
      await created(page, `/api/lists/${weekend}/items`, { title: 'Buy nails', parent_id: fence })
      await created(page, `/api/lists/${weekend}/items`, { title: 'Do taxes' })
      await created(page, `/api/items/${fence}/comments`, { text: 'Two posts are loose' })

      // Someone who can change items in the first project only has picked it up.
      const grace = uniqueUser('Grace Hopper')
      const graceContext = await browser.newContext()
      const gracePage = await graceContext.newPage()
      await signIn(gracePage, { user: grace })
      const graceId = (await meOf(gracePage)).user.id
      await page.request.post(`/api/orgs/${organization.id}/invitations`, { data: { email: grace.email } })
      await page.request.put(`/api/projects/${household}/grants`, {
        data: { principal_kind: 'user', principal_id: graceId, role: 'editor' },
      })
      const assigned = await page.request.put(`/api/items/${fence}/assignee`, { data: { kind: 'user', id: graceId } })
      expect(assigned.status()).toBe(200)
      await graceContext.close()

      await page.goto(`/o/${organization.slug}/l/${weekend}`)
      await expect(page.getByRole('button', { name: 'Details of Fix the fence', exact: true })).toBeVisible()
      // Another tab has the item open.
      const other = await context.newPage()
      await other.goto(page.url())
      const openedThere = await openItem(other, 'Fix the fence')
      await page.bringToFront()

      await chooseAction(page, 'Fix the fence', 'Move to another list…')
      const dialog = page.getByRole('dialog', { name: 'Move Fix the fence to another list' })
      const options = dialog.getByRole('option')
      await expect(options).toHaveText([LONG, 'Spring'])
      for (const option of await options.all()) {
        expect((await option.boundingBox())!.height).toBeGreaterThanOrEqual(36)
      }
      await dialog.getByRole('combobox', { name: 'List' }).fill('garden')
      await dialog.getByRole('option', { name: 'Spring' }).click()
      await expect(
        dialog.getByText('Grace Hopper cannot change items in Spring. Moving it there leaves “Fix the fence” unassigned.'),
      ).toBeVisible()
      await dialog.getByRole('combobox', { name: 'List' }).fill('')
      await dialog.getByRole('option', { name: 'Spring' }).click()
      await expect(dialog.getByText(/unassigned/)).toBeVisible()
      await picture(page, 'move-to-list')
      await expectNoSidewaysScroll(page)
      await dialog.getByRole('button', { name: 'Move', exact: true }).click()

      const note = page.getByRole('note').filter({ hasText: 'Moved “Fix the fence” to Spring.' })
      await expect(note).toBeVisible()
      await expect(page.getByRole('button', { name: 'Details of Fix the fence', exact: true })).toBeHidden()
      await picture(page, 'moved-to-list')
      await expectNoSidewaysScroll(page)
      expect((await note.getByRole('button', { name: 'Dismiss' }).boundingBox())!.height).toBeGreaterThanOrEqual(36)
      expect(await stored(page, weekend)).toEqual(['Do taxes'])
      expect(await stored(page, spring)).toEqual(['Fix the fence', '- Buy nails', 'Sow peas'])

      // The other tab closes the item and says where it is.
      await other.bringToFront()
      await expect(openedThere).toBeHidden()
      await expect(other.getByText('That item is in another list now.')).toBeVisible()
      await picture(other, 'item-elsewhere')
      await other.getByRole('link', { name: 'Open it there' }).click()
      await expect(other.getByRole('heading', { name: 'Spring', level: 1 })).toBeVisible()
      await expect(other.getByRole('dialog', { name: 'Details of Fix the fence' })).toBeVisible()

      await page.bringToFront()
      await note.getByRole('link', { name: 'Spring' }).click()
      const opened = page.getByRole('dialog', { name: 'Details of Fix the fence' })
      await expect(opened.getByText('Two posts are loose')).toBeVisible()
      await expect(opened.getByRole('button', { name: 'Details of Buy nails' })).toBeVisible()

      // The link of the item, from before, leads there too.
      await page.goto(`/i/${fence}`)
      await expect(page).toHaveURL(new RegExp(`/l/${spring}\\?item=${fence}$`))
      await expect(opened).toBeVisible()

      // Both logs have it, with the names for someone who sees both lists.
      await page.goto(`/o/${organization.slug}/l/${weekend}?tab=activity`)
      await expect(page.getByText(/moved "Fix the fence" to the list "Spring"/)).toBeVisible()
      await expect(page.getByText(/unassigned "Fix the fence" from Grace Hopper/)).toBeVisible()
      await page.goto(`/o/${organization.slug}/l/${spring}?tab=activity`)
      await expect(page.getByText(/moved "Fix the fence" here from the list "Weekend"/)).toBeVisible()
    })
  })
}
