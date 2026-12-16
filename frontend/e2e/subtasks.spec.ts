import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { chooseAction, signIn } from './helpers.ts'

// Subtasks of an item: added, put in another order, completed and deleted, on a wide screen and
// on a phone.

interface Me {
  organizations: { id: string; slug: string }[]
}

/** A list with "Plan the party" and "Do taxes" (made through the API); opens its page. */
async function openList(page: Page) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  const created = async (url: string, data: object) => {
    const response = await page.request.post(url, { data })
    expect(response.status()).toBe(201)
    return ((await response.json()) as { id: string }).id
  }
  const projectId = await created(`/api/orgs/${organization.id}/projects`, { name: 'Household' })
  const listId = await created(`/api/projects/${projectId}/lists`, { name: 'Weekend' })
  await created(`/api/lists/${listId}/items`, { title: 'Plan the party' })
  await created(`/api/lists/${listId}/items`, { title: 'Do taxes' })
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

/** Waits until the server has this many done items: the changes made so far are saved. */
async function savedDone(page: Page, listId: string, count: number) {
  const done = async () => {
    const list = (await (await page.request.get(`/api/lists/${listId}/items`)).json()) as { status: string }[]
    return list.filter((item) => item.status === 'done').length
  }
  await expect.poll(done).toBe(count)
}

/** Keeps a picture of the page when SCREENSHOT_DIR is set (to look at it by hand). */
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
  const phone = viewport.width < 640
  test.describe(`at ${viewport.width}px`, () => {
    test.use({ viewport, hasTouch: phone })

    test('an item is worked through by its subtasks', async ({ page }) => {
      await signIn(page)
      const listId = await openList(page)
      const subtasks = page.getByRole('list', { name: 'Subtasks of Plan the party' })
      const titles = subtasks.getByRole('button', { name: /^Details of / })

      await chooseAction(page, 'Plan the party', 'Add a subtask')
      const field = page.getByRole('textbox', { name: 'New subtask of Plan the party' })
      for (const title of ['Bake a cake', 'Invite the neighbours and everyone from the choir', 'Make a playlist']) {
        await field.fill(title)
        await field.press('Enter')
      }
      await expect(titles).toHaveCount(3)
      await expect(subtasks.getByRole('checkbox', { disabled: false })).toHaveCount(3)
      await picture(page, 'subtasks-adding')
      await field.press('Escape')

      // Another order, with the keyboard on the handle of the last one.
      const handle = page.getByRole('button', { name: 'Move Make a playlist', exact: true })
      await handle.focus()
      await page.keyboard.press('Space')
      await expect(page.getByText('Picked up Make a playlist. It is item 3 of 3.')).toBeAttached()
      await page.keyboard.press('ArrowUp')
      await expect(page.getByText('Make a playlist is now at place 2 of 3.')).toBeAttached()
      await page.keyboard.press('Space')
      const order = [
        'Plan the party',
        '- Bake a cake',
        '- Make a playlist',
        '- Invite the neighbours and everyone from the choir',
        'Do taxes',
      ]
      await expect.poll(() => stored(page, listId)).toEqual(order)
      await page.reload()
      // On a phone the steps of an item are folded at first.
      const steps = page.getByRole('button', { name: /^Subtasks of Plan the party: / })
      await expect(steps).toHaveAttribute('aria-expanded', String(!phone))
      if (phone) {
        await steps.click()
      }
      await expect(titles).toHaveText(['Bake a cake', 'Make a playlist', /^Invite/])

      await page.getByRole('checkbox', { name: 'Mark Bake a cake as done' }).click()
      await expect(page.getByRole('button', { name: 'Subtasks of Plan the party: 1 of 3 done' })).toBeVisible()

      // The item is not done while subtasks are open: completing it asks.
      await page.getByRole('checkbox', { name: 'Mark Plan the party as done' }).click()
      await expect(page.getByText('2 subtasks are still open.')).toBeVisible()
      await picture(page, 'subtasks-complete')
      const overflow = await page.evaluate<number>(
        'document.documentElement.scrollWidth - document.documentElement.clientWidth',
      )
      expect(overflow).toBe(0)
      await page.getByRole('button', { name: 'Complete all' }).click()
      await page.getByRole('button', { name: 'Done (1)' }).click()
      const done = page.getByRole('list', { name: 'Done items' })
      if (phone) {
        await steps.click()
      }
      await expect(done.getByRole('list', { name: 'Subtasks of Plan the party' })).toBeVisible()
      await expect(page.getByText('4 of 5 done')).toBeVisible()
      await savedDone(page, listId, 4)
      await picture(page, 'subtasks-done')

      // Reopening a subtask brings the item back.
      await page.getByRole('checkbox', { name: 'Mark Make a playlist as done' }).click()
      const open = page.getByRole('list', { name: 'Open items' })
      await expect(open.getByRole('button', { name: 'Details of Plan the party' })).toBeVisible()
      await expect(page.getByText('2 of 5 done')).toBeVisible()
      await savedDone(page, listId, 2)

      await chooseAction(page, 'Plan the party', 'Delete')
      await page.getByRole('button', { name: 'Yes, delete with 3 subtasks' }).click()
      await expect.poll(() => stored(page, listId)).toEqual(['Do taxes'])
    })
  })
}

test('an item is dragged with its subtasks, past an item with subtasks', async ({ page }) => {
  await signIn(page)
  const listId = await openList(page)
  const items = (await (await page.request.get(`/api/lists/${listId}/items`)).json()) as { id: string }[]
  for (const [index, title] of [
    [0, 'Cake'],
    [0, 'Music'],
    [1, 'Receipts'],
  ] as const) {
    await page.request.post(`/api/lists/${listId}/items`, { data: { title, parent_id: items[index].id } })
  }
  await page.reload()

  const handle = await page.getByRole('button', { name: 'Move Do taxes', exact: true }).boundingBox()
  const target = await page.getByRole('button', { name: 'Move Plan the party', exact: true }).boundingBox()
  expect(handle).not.toBeNull()
  expect(target).not.toBeNull()
  const x = handle!.x + handle!.width / 2
  await page.mouse.move(x, handle!.y + handle!.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, handle!.y - 10, { steps: 3 })
  await page.mouse.move(x, target!.y, { steps: 12 })
  await page.mouse.up()

  await expect
    .poll(() => stored(page, listId))
    .toEqual(['Do taxes', '- Receipts', 'Plan the party', '- Cake', '- Music'])
})
