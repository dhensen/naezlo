import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

import { signIn } from './helpers.ts'

// The row of an item (to scan and to tick off) and the opened item (to work on it): beside the
// list on a wide screen, over the whole page on a phone; in the light and the dark theme.

interface Me {
  user: { id: string }
  organizations: { id: string; slug: string }[]
}

/** A list with a full item, an empty one and a done one, made through the API. */
async function launchList(page: Page) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  const created = async (url: string, data: object) => {
    const response = await page.request.post(url, { data })
    expect(response.status()).toBe(201)
    return ((await response.json()) as { id: string }).id
  }
  const projectId = await created(`/api/orgs/${organization.id}/projects`, { name: 'Website' })
  const listId = await created(`/api/projects/${projectId}/lists`, { name: 'Launch', mode: 'mixed' })
  const item = (title: string, more: object = {}) => created(`/api/lists/${listId}/items`, { title, ...more })
  const full = await item('Write the copy for the pricing page', {
    notes: 'Three plans, one sentence each.\nKeep the words of the old page where they are good.',
  })
  expect((await page.request.patch(`/api/items/${full}`, { data: { due_on: '2026-03-02' } })).status()).toBe(200)
  for (const title of ['Free plan', 'Team plan']) {
    await item(title, { parent_id: full })
  }
  await page.request.put(`/api/items/${full}/assignee`, { data: { kind: 'user', id: me.user.id } })
  await created(`/api/items/${full}/comments`, { text: 'The old page had five plans. Two of them were never sold.' })
  await created(`/api/items/${full}/comments`, { text: 'Agreed: three.' })
  await item('Ask for a quote')
  for (let index = 1; index <= 8; index += 1) {
    await item(`Page ${index}`)
  }
  return { path: `/o/${organization.slug}/l/${listId}`, full }
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth')
  expect(overflow).toBe(0)
}

/** Everything that can be pressed in here is big enough for a thumb. */
async function expectThumbSized(area: Locator) {
  for (const control of await area.locator('button:visible, select:visible, textarea:visible, input:not([type=checkbox]):visible').all()) {
    const box = await control.boundingBox()
    const name = (await control.getAttribute('aria-label')) ?? (await control.textContent())
    expect(box?.height, `height of "${name}"`).toBeGreaterThanOrEqual(36)
    expect(box?.width, `width of "${name}"`).toBeGreaterThanOrEqual(36)
  }
}

/** Keeps a picture of the page when SCREENSHOT_DIR is set (to look at it by hand). */
async function picture(page: Page, name: string) {
  const directory = process.env.SCREENSHOT_DIR
  if (directory) {
    await page.screenshot({ path: `${directory}/${name}.png` })
  }
}

const TITLE = 'Write the copy for the pricing page'

for (const theme of ['light', 'dark'] as const) {
  for (const viewport of [
    { width: 1280, height: 800 },
    { width: 375, height: 667 },
  ]) {
    const phone = viewport.width < 640
    const name = `${phone ? 'phone' : 'desktop'}-${theme}`
    test.describe(name, () => {
      test.use({ viewport, hasTouch: phone, colorScheme: theme })

      test('a row is for scanning, the opened item for working on it', async ({ page }) => {
        await signIn(page)
        await page.request.patch('/api/me/appearance', { data: { theme } })
        const { path } = await launchList(page)
        await page.goto(path)
        const open = page.getByRole('list', { name: 'Open items' })
        const details = page.getByRole('button', { name: `Details of ${TITLE}` })
        await expect(details).toBeVisible()

        // An item with nothing but a title is one line: a handle, a tick box, the title and "⋯".
        const empty = open.getByRole('listitem').filter({ hasText: 'Ask for a quote' })
        await expect(empty.getByRole('button')).toHaveCount(3)
        expect((await empty.boundingBox())?.height).toBeLessThanOrEqual(50)
        // A full one says what is filled in; its subtasks are folded on a phone only.
        const row = open.getByRole('listitem').filter({ has: details }).first()
        await expect(row.getByRole('img', { name: '2 comments' })).toBeVisible()
        await expect(row.getByRole('img', { name: 'Has notes' })).toBeVisible()
        await expect(row.getByRole('img', { name: /^Due / })).toBeVisible()
        const steps = row.getByRole('button', { name: `Subtasks of ${TITLE}: 0 of 2 done` })
        await expect(steps).toHaveAttribute('aria-expanded', String(!phone))
        await expectNoSidewaysScroll(page)
        if (phone) {
          await expectThumbSized(row)
        }
        await picture(page, `${name}-list`)

        // The menu of the row.
        await page.getByRole('button', { name: `More actions for ${TITLE}` }).click()
        const menu = page.getByRole('group', { name: `Actions for ${TITLE}` })
        await expect(menu.getByRole('button')).toHaveCount(9)
        await expect(menu.getByRole('button', { name: 'Delete' })).toBeInViewport()
        if (phone) {
          await expectThumbSized(menu)
        }
        await picture(page, `${name}-menu`)
        await page.keyboard.press('Escape')
        await expect(menu).toBeHidden()

        // Opened: beside the list, or over the whole page.
        await details.click()
        const panel = page.getByRole('dialog', { name: `Details of ${TITLE}` })
        await expect(panel).toBeVisible()
        await expect(panel.getByText('Agreed: three.')).toBeVisible()
        const box = await panel.boundingBox()
        if (phone) {
          expect(box).toEqual({ x: 0, y: 0, ...viewport })
          await expectThumbSized(panel)
        } else {
          const list = await open.boundingBox()
          expect(list!.x + list!.width).toBeLessThanOrEqual(box!.x)
        }
        await expect(panel.getByRole('textbox', { name: `Comment on ${TITLE}` })).toBeInViewport()
        await expectNoSidewaysScroll(page)
        await picture(page, `${name}-item`)
        await panel.getByRole('button', { name: /^Added by/ }).click()
        await panel.getByText('Add agent session').scrollIntoViewIfNeeded()
        await picture(page, `${name}-item-end`)

        // The browser's "back" closes it, and the list is where it was.
        await page.goBack()
        await expect(panel).toBeHidden()
        await expect(page).toHaveURL(path)
        await expect(details).toBeFocused()
      })
    })
  }
}

test('with the keyboard: open an item, change it, go back to its row', async ({ page }) => {
  await signIn(page)
  const { path } = await launchList(page)
  await page.goto(path)

  const row = page.getByRole('button', { name: 'Details of Ask for a quote' })
  await row.focus()
  await page.keyboard.press('Enter')
  const panel = page.getByRole('dialog', { name: 'Details of Ask for a quote' })
  await expect(panel).toBeFocused()
  // Escape in a field keeps the old text; a second one closes the item.
  const notes = panel.getByRole('textbox', { name: 'Notes of Ask for a quote' })
  await notes.focus()
  await page.keyboard.type('Never mind')
  await page.keyboard.press('Escape')
  await expect(notes).toHaveValue('')
  await page.keyboard.press('Escape')
  await expect(panel).toBeHidden()
  await expect(row).toBeFocused()

  // Escape ends the move of a subtask, and the opened item stays.
  await page.getByRole('button', { name: `Details of ${TITLE}` }).click()
  const full = page.getByRole('dialog', { name: `Details of ${TITLE}` })
  await full.getByRole('button', { name: 'Move Free plan', exact: true }).focus()
  await page.keyboard.press('Space')
  await expect(page.getByText('Picked up Free plan. It is item 1 of 2.')).toBeAttached()
  await page.keyboard.press('Escape')
  await expect(page.getByText('Moving cancelled. Free plan stays at place 1 of 2.')).toBeAttached()
  await expect(full).toBeVisible()
})

test.describe('in a window without room for both', () => {
  test.use({ viewport: { width: 1024, height: 768 } })

  test('the opened item covers the page, and a link to it opens it the same way', async ({ page }) => {
    await signIn(page)
    const { path, full } = await launchList(page)
    await page.goto(`/i/${full}`)
    const panel = page.getByRole('dialog', { name: `Details of ${TITLE}` })
    await expect(panel).toBeVisible()
    expect(await panel.boundingBox()).toEqual({ x: 0, y: 0, width: 1024, height: 768 })
    await panel.getByRole('button', { name: 'Close details, back to Launch' }).click()
    await expect(panel).toBeHidden()
    await expect(page).toHaveURL(path)
  })
})
