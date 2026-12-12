import { expect, test } from '@playwright/test'
import type { Locator, Page, Request } from '@playwright/test'

import { signIn } from './helpers.ts'

// Dragging open items into another order: with the mouse, with the keyboard and with a finger.

interface Me {
  organizations: { id: string; slug: string }[]
}

/** A list with these items (made through the API); opens its page. */
async function openList(page: Page, titles: string[]) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  const created = async (url: string, data: object) => {
    const response = await page.request.post(url, { data })
    expect(response.status()).toBe(201)
    return ((await response.json()) as { id: string }).id
  }
  const projectId = await created(`/api/orgs/${organization.id}/projects`, { name: 'Household' })
  const listId = await created(`/api/projects/${projectId}/lists`, { name: 'Groceries' })
  const ids: Record<string, string> = {}
  for (const title of titles) {
    ids[title] = await created(`/api/lists/${listId}/items`, { title })
  }
  await page.goto(`/o/${organization.slug}/l/${listId}`)
  await expect(openTitles(page)).toHaveText(titles)
  return { listId, ids }
}

/** The titles of the open items, top to bottom. */
function openTitles(page: Page) {
  return page.getByRole('list', { name: 'Open items' }).getByRole('button', { name: /^Edit title of / })
}

function handle(page: Page, title: string) {
  return page.getByRole('button', { name: `Move ${title}`, exact: true })
}

/** The moves the page sends while `action` runs; waits until each one is answered. */
async function moves(page: Page, action: () => Promise<void>) {
  const answers: Promise<boolean>[] = []
  const listener = (request: Request) => {
    if (request.method() === 'POST' && request.url().endsWith('/move')) {
      answers.push(request.response().then((response) => response?.ok() ?? false))
    }
  }
  page.on('request', listener)
  await action()
  // A drop sends its request at once; give a stray second one the time to show up.
  await expect.poll(() => answers.length).toBeGreaterThan(0)
  await page.waitForTimeout(300)
  page.off('request', listener)
  expect(await Promise.all(answers)).toEqual(answers.map(() => true))
  return answers.length
}

async function centre(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box).not.toBeNull()
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2, top: box!.y, bottom: box!.y + box!.height }
}

/** Drag a row by its handle with the mouse until it is over `target`'s row (a little above its middle). */
async function dragWithMouse(page: Page, title: string, target: string) {
  const from = await centre(handle(page, title))
  const to = await centre(page.getByRole('list', { name: 'Open items' }).getByRole('listitem').filter({ hasText: target }))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, from.y + (to.y > from.y ? 10 : -10), { steps: 3 })
  await page.mouse.move(from.x, to.y, { steps: 12 })
  await page.mouse.up()
}

test('an item is dragged to another place with the mouse or the keyboard; one request per drop', async ({ page }) => {
  await signIn(page)
  const { listId, ids } = await openList(page, ['Buy milk', 'Bake bread', 'Boil eggs', 'Make tea'])
  // A done item between the open ones stays where it is.
  const done = await page.request.patch(`/api/items/${ids['Bake bread']}`, { data: { status: 'done' } })
  expect(done.ok()).toBe(true)
  await page.reload()
  await expect(openTitles(page)).toHaveText(['Buy milk', 'Boil eggs', 'Make tea'])

  // With the mouse: the tea from the bottom to the top.
  expect(await moves(page, () => dragWithMouse(page, 'Make tea', 'Buy milk'))).toBe(1)
  await expect(openTitles(page)).toHaveText(['Make tea', 'Buy milk', 'Boil eggs'])

  // With the keyboard: Space lifts the item, the arrow keys move it, Space puts it down.
  const milk = handle(page, 'Buy milk')
  await milk.focus()
  expect(
    await moves(page, async () => {
      await page.keyboard.press('Space')
      // What happens is said in words, for a screen reader.
      await expect(page.getByText('Picked up Buy milk. It is item 2 of 3.')).toBeAttached()
      await page.keyboard.press('ArrowDown')
      await expect(page.getByText('Buy milk is now at place 3 of 3.')).toBeAttached()
      await page.keyboard.press('Space')
    }),
  ).toBe(1)
  await expect(page.getByText('Buy milk was put at place 3 of 3.')).toBeAttached()
  await expect(openTitles(page)).toHaveText(['Make tea', 'Boil eggs', 'Buy milk'])
  await expect(milk).toBeFocused()
  // Escape puts it back, without a request.
  await page.keyboard.press('Space')
  await expect(page.getByText('Picked up Buy milk. It is item 3 of 3.')).toBeAttached()
  await page.keyboard.press('ArrowUp')
  await expect(page.getByText('Buy milk is now at place 2 of 3.')).toBeAttached()
  await page.keyboard.press('Escape')
  await expect(page.getByText('Moving cancelled. Buy milk stays at place 3 of 3.')).toBeAttached()
  await expect(openTitles(page)).toHaveText(['Make tea', 'Boil eggs', 'Buy milk'])

  await page.reload()
  await expect(openTitles(page)).toHaveText(['Make tea', 'Boil eggs', 'Buy milk'])
  // The done bread stayed where it was among them: after the tea (which went before the milk)
  // and before the eggs (which the milk went past).
  const items = (await (await page.request.get(`/api/lists/${listId}/items`)).json()) as { title: string }[]
  expect(items.map((item) => item.title)).toEqual(['Make tea', 'Bake bread', 'Boil eggs', 'Buy milk'])
})

test.describe('on a phone', () => {
  // A small phone, held upright, with a finger instead of a mouse.
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('an item is dragged by its handle with a finger; a finger elsewhere scrolls the page', async ({ page }) => {
    await signIn(page)
    const chores = Array.from({ length: 12 }, (_, index) => `Chore ${index + 1}`)
    await openList(page, ['Buy milk', 'Bake bread', 'Boil eggs', ...chores])

    const box = await handle(page, 'Boil eggs').boundingBox()
    expect(box?.width).toBeGreaterThanOrEqual(36)
    expect(box?.height).toBeGreaterThanOrEqual(36)

    const cdp = await page.context().newCDPSession(page)
    async function swipe(from: { x: number; y: number }, toY: number) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
      const steps = 15
      for (let step = 1; step <= steps; step++) {
        const y = from.y + ((toY - from.y) * step) / steps
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: from.x, y }] })
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }

    // The eggs to the top, by their handle.
    const from = await centre(handle(page, 'Boil eggs'))
    const to = await centre(page.getByRole('list', { name: 'Open items' }).getByRole('listitem').first())
    expect(await moves(page, () => swipe(from, to.top + 4))).toBe(1)
    await expect(openTitles(page)).toHaveText(['Boil eggs', 'Buy milk', 'Bake bread', ...chores])

    // A finger on an item's text scrolls the page and moves nothing.
    const sent: string[] = []
    page.on('request', (request) => {
      if (request.url().endsWith('/move')) {
        sent.push(request.url())
      }
    })
    const scrolled = await page.evaluate<number>('window.scrollY')
    const text = await centre(page.getByRole('button', { name: 'Edit title of Chore 3' }))
    await swipe({ x: text.x, y: text.y }, text.y - 250)
    await expect.poll(() => page.evaluate<number>('window.scrollY')).toBeGreaterThan(scrolled + 100)
    expect(sent).toEqual([])
    // Nothing is wider than the screen.
    expect(
      await page.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth'),
    ).toBe(0)

    await page.reload()
    await expect(openTitles(page)).toHaveText(['Boil eggs', 'Buy milk', 'Bake bread', ...chores])
  })
})
