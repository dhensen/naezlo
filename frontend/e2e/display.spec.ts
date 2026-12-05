import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { signIn } from './helpers.ts'

interface Me {
  organizations: { id: string; slug: string }[]
}

const ITEMS = [
  'Read chapter 4 of the biology book',
  'Write down three questions about photosynthesis for Thursday',
  'Maths: exercises 12 to 18',
  'Pack the gym bag',
  'Ask dad to sign the form for the school trip',
]

/** A list with the display, some open items and one done, made through the API; opens its page. */
async function openList(page: Page, display: string) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  const created = async (url: string, data: object) => {
    const response = await page.request.post(url, { data })
    expect(response.status()).toBe(201)
    return ((await response.json()) as { id: string }).id
  }
  const projectId = await created(`/api/orgs/${organization.id}/projects`, { name: 'School' })
  const listId = await created(`/api/projects/${projectId}/lists`, { name: 'Homework', display })
  for (const title of ITEMS) {
    await created(`/api/lists/${listId}/items`, { title })
  }
  const doneId = await created(`/api/lists/${listId}/items`, { title: 'Charge the laptop' })
  expect((await page.request.patch(`/api/items/${doneId}`, { data: { status: 'done' } })).ok()).toBe(true)
  await page.goto(`/o/${organization.slug}/l/${listId}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Homework' })).toBeVisible()
  return { organization, projectId, listId }
}

/** Keeps a picture of the page when SCREENSHOT_DIR is set (to look at a display by hand). */
async function picture(page: Page, name: string) {
  const directory = process.env.SCREENSHOT_DIR
  if (directory) {
    const width = page.viewportSize()?.width ?? 0
    await page.screenshot({ path: `${directory}/${name}-${width < 640 ? 'phone' : 'desktop'}.png` })
  }
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 667 },
]) {
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport, hasTouch: viewport.width < 640 })

    test('the standard display, to compare the others with', async ({ page }) => {
      await signIn(page)
      await openList(page, 'standard')

      await expect(page.getByRole('list', { name: 'Open items' }).getByRole('listitem')).toHaveCount(ITEMS.length)
      await picture(page, '1-standard')
    })

    test('the dyslexia-friendly display has larger text in its own typeface and never scrolls sideways', async ({
      page,
    }) => {
      await signIn(page)
      await openList(page, 'dyslexia')

      const title = page.getByRole('button', { name: `Edit title of ${ITEMS[0]}` })
      await expect(title).toBeVisible()
      await expect(title).toHaveCSS('font-family', /Atkinson Hyperlegible/)
      await expect(title).toHaveCSS('font-size', '20px')
      await expect(title).not.toHaveCSS('letter-spacing', 'normal')
      // Expressions as text: the specs are type-checked without the DOM library.
      await page.evaluate('document.fonts.ready')
      expect(await page.evaluate(`document.fonts.check('20px "Atkinson Hyperlegible Next Variable"')`)).toBe(true)
      expect(await page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')).toBe(true)
      await expect(page.getByRole('list', { name: 'Open items' }).getByRole('listitem')).toHaveCount(ITEMS.length)
      await picture(page, '2-dyslexia')
    })

    test('the focus display shows one item at a time; done and "Not now" go to the next', async ({ page }) => {
      await signIn(page)
      await openList(page, 'focus')

      const now = page.getByRole('region', { name: 'Now' })
      await expect(now.getByRole('heading', { name: ITEMS[0] })).toBeVisible()
      await expect(now.getByText('4 more after this.')).toBeVisible()
      await expect(page.getByRole('list', { name: 'Open items' })).toBeHidden()
      await expect(page.getByText(ITEMS[1])).toBeHidden()
      await picture(page, '3-focus')

      const saved = page.waitForResponse((response) => response.request().method() === 'PATCH')
      await now.getByRole('button', { name: `Done: ${ITEMS[0]}` }).click()
      expect((await saved).ok()).toBe(true)
      await expect(now.getByRole('heading', { name: ITEMS[1] })).toBeVisible()
      await expect(page.getByText('2 of 6 done')).toBeVisible()

      await now.getByRole('button', { name: 'Not now' }).click()
      await expect(now.getByRole('heading', { name: ITEMS[2] })).toBeVisible()

      // The whole list is one press away, and the order in it has not changed.
      await page.getByRole('button', { name: 'Show all items' }).click()
      const rows = page.getByRole('list', { name: 'Open items' }).getByRole('listitem')
      await expect(rows).toHaveCount(ITEMS.length - 1)
      await expect(rows.first()).toContainText(ITEMS[1])
      await picture(page, '4-focus-all-items')

      // Done is done for everyone: it survives a reload.
      await page.reload()
      await expect(now.getByRole('heading', { name: ITEMS[1] })).toBeVisible()
    })
  })
}

test('the display of a list is chosen in its dialog and shows on its page', async ({ page }) => {
  await signIn(page)
  const { organization, projectId } = await openList(page, 'standard')
  await page.goto(`/o/${organization.slug}/p/${projectId}`)

  await page.getByRole('button', { name: 'Edit Homework' }).click()
  const dialog = page.getByRole('dialog', { name: 'Edit list' })
  await dialog.getByLabel('Display', { exact: true }).selectOption('Focus')
  await expect(dialog.getByText(/One item at a time/)).toBeVisible()
  await picture(page, '5-dialog')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()

  await page.getByRole('link', { name: 'Homework' }).first().click()
  await expect(page.getByRole('region', { name: 'Now' })).toBeVisible()
})
