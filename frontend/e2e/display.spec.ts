import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { signIn, uniqueUser } from './helpers.ts'

interface Me {
  user: { id: string }
  organizations: { id: string; slug: string }[]
}

const ITEMS = [
  'Read chapter 4 of the biology book',
  'Write down three questions about photosynthesis for Thursday',
  'Maths: exercises 12 to 18',
  'Pack the gym bag',
  'Ask dad to sign the form for the school trip',
]

/** A list with some open items and one done, made through the API and shown to the user with
 * the display; opens its page. */
async function openList(page: Page, display: string) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  const created = async (url: string, data: object) => {
    const response = await page.request.post(url, { data })
    expect(response.status()).toBe(201)
    return ((await response.json()) as { id: string }).id
  }
  const projectId = await created(`/api/orgs/${organization.id}/projects`, { name: 'School' })
  const listId = await created(`/api/projects/${projectId}/lists`, { name: 'Homework' })
  expect((await page.request.put(`/api/lists/${listId}/display`, { data: { display } })).ok()).toBe(true)
  for (const title of ITEMS) {
    await created(`/api/lists/${listId}/items`, { title })
  }
  const doneId = await created(`/api/lists/${listId}/items`, { title: 'Charge the laptop' })
  expect((await page.request.patch(`/api/items/${doneId}`, { data: { status: 'done' } })).ok()).toBe(true)
  await page.goto(`/o/${organization.slug}/l/${listId}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Homework' })).toBeVisible()
  return { organization, projectId, listId }
}

/** Chooses a display in the page's "⋯" menu. */
async function chooseDisplay(page: Page, name: string) {
  await page.getByRole('button', { name: 'List options' }).click()
  await page.getByRole('radio', { name }).click()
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
      // Nothing around the item: no top bar, sidebar, tabs, add field or progress.
      await expect(page.getByRole('button', { name: /^Account:/ })).toBeHidden()
      await expect(page.getByRole('navigation', { name: 'Projects' })).toBeHidden()
      await expect(page.getByRole('tablist')).toBeHidden()
      await expect(page.getByLabel('Add an item')).toBeHidden()
      await expect(page.getByText('1 of 6 done')).toBeHidden()
      await picture(page, '3-focus')

      const saved = page.waitForResponse((response) => response.request().method() === 'PATCH')
      await now.getByRole('button', { name: `Done: ${ITEMS[0]}` }).click()
      expect((await saved).ok()).toBe(true)
      await expect(now.getByRole('heading', { name: ITEMS[1] })).toBeVisible()

      await now.getByRole('button', { name: 'Not now' }).click()
      await expect(now.getByRole('heading', { name: ITEMS[2] })).toBeVisible()

      // The whole list is one press away, and the order in it has not changed.
      await page.getByRole('button', { name: 'Show all items' }).click()
      const rows = page.getByRole('list', { name: 'Open items' }).getByRole('listitem')
      await expect(rows).toHaveCount(ITEMS.length - 1)
      await expect(rows.first()).toContainText(ITEMS[1])
      await expect(page.getByText('2 of 6 done')).toBeVisible()
      await expect(page.getByRole('button', { name: /^Account:/ })).toBeVisible()
      await picture(page, '4-focus-all-items')

      // Done is done for everyone: it survives a reload.
      await page.reload()
      await expect(now.getByRole('heading', { name: ITEMS[1] })).toBeVisible()
    })
  })
}

test('each person chooses the display of a list on its page; it stays theirs', async ({ page, browser }) => {
  await signIn(page)
  const { organization, projectId, listId } = await openList(page, 'standard')

  // The display is behind the page's "⋯" menu.
  await expect(page.getByRole('radio')).toHaveCount(0)
  const saved = page.waitForResponse((response) => response.url().endsWith('/display'))
  await chooseDisplay(page, 'Focus')
  expect((await saved).ok()).toBe(true)
  await expect(page.getByRole('region', { name: 'Now' })).toBeVisible()
  await picture(page, '5-choice')

  // The choice is kept for the next visit.
  await page.reload()
  await expect(page.getByRole('region', { name: 'Now' })).toBeVisible()
  await page.getByRole('button', { name: 'List options' }).click()
  await expect(page.getByRole('radio', { name: 'Focus' })).toBeChecked()
  await page.keyboard.press('Escape')

  // A second person, who may only read the list, still gets the standard display, and can
  // choose their own.
  const context = await browser.newContext()
  const guestPage = await context.newPage()
  const guest = uniqueUser('Grace Hopper')
  await signIn(guestPage, { user: guest })
  const guestId = ((await (await guestPage.request.get('/api/me')).json()) as Me).user.id
  const invited = await page.request.post(`/api/orgs/${organization.id}/invitations`, { data: { email: guest.email } })
  expect(invited.ok()).toBe(true)
  const granted = await page.request.put(`/api/projects/${projectId}/grants`, {
    data: { principal_kind: 'user', principal_id: guestId, role: 'viewer' },
  })
  expect(granted.ok()).toBe(true)

  await guestPage.goto(`/o/${organization.slug}/l/${listId}`)
  await expect(guestPage.getByRole('list', { name: 'Open items' })).toBeVisible()
  await expect(guestPage.getByRole('region', { name: 'Now' })).toBeHidden()
  await chooseDisplay(guestPage, 'Dyslexia-friendly')
  await expect(guestPage.getByRole('main')).toHaveClass(/easy-read/)
  await context.close()

  await page.reload()
  await expect(page.getByRole('region', { name: 'Now' })).toBeVisible()
})
