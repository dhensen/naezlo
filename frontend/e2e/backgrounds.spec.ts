import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { signIn, uniqueUser } from './helpers.ts'

interface Me {
  organizations: { id: string; slug: string }[]
}

const IMAGE = new URL('./fixtures/background.png', import.meta.url).pathname

/** A project with a list, made through the API; the addresses of their pages. */
async function newProject(page: Page) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  const created = async (url: string, data: object) => {
    const response = await page.request.post(url, { data })
    expect(response.status()).toBe(201)
    return ((await response.json()) as { id: string }).id
  }
  const projectId = await created(`/api/orgs/${organization.id}/projects`, { name: 'Garden' })
  const listId = await created(`/api/projects/${projectId}/lists`, { name: 'Weeds' })
  for (const title of ['Pull the nettles', 'Mulch the beds along the fence', 'Sharpen the hoe']) {
    await created(`/api/lists/${listId}/items`, { title })
  }
  return {
    projectId,
    listId,
    projectUrl: `/o/${organization.slug}/p/${projectId}`,
    listUrl: `/o/${organization.slug}/l/${listId}`,
  }
}

/** The background layer behind the page (decoration, so it has no role or name). */
function background(page: Page) {
  return page.getByTestId('page-background')
}

/** Keeps a picture of the page when SCREENSHOT_DIR is set (to look at it by hand). */
async function picture(page: Page, name: string) {
  const directory = process.env.SCREENSHOT_DIR
  if (directory) {
    const width = page.viewportSize()?.width ?? 0
    await page.screenshot({ path: `${directory}/backgrounds-${name}-${width < 640 ? 'phone' : 'desktop'}.png` })
  }
}

/** The page is never wider than the window. */
async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth')
  expect(overflow).toBeLessThanOrEqual(0)
}

test('a project gets a preset, a list an uploaded image, and a second person their own', async ({ page, browser }) => {
  await signIn(page)
  const { projectId, projectUrl, listUrl } = await newProject(page)

  // The project's editors choose a gradient and let everyone choose their own.
  await page.goto(projectUrl)
  await expect(background(page)).toHaveCount(0)
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  const projectDialog = page.getByRole('dialog', { name: 'Edit project' })
  await projectDialog.getByRole('radio', { name: 'Ocean' }).check()
  await projectDialog.getByRole('checkbox', { name: 'Everyone may choose their own background' }).check()
  await projectDialog.getByRole('button', { name: 'Save' }).click()
  await expect(projectDialog).toBeHidden()
  await expect(background(page)).toHaveClass(/backdrop-ocean-gradient/)
  await picture(page, 'project')

  // A list without a background of its own shows the project's.
  await page.getByRole('main').getByRole('link', { name: 'Weeds' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Weeds' })).toBeVisible()
  await expect(background(page)).toHaveClass(/backdrop-ocean-gradient/)

  // Its editors give it an uploaded image instead.
  await page.getByRole('button', { name: 'Edit list' }).click()
  const listDialog = page.getByRole('dialog', { name: 'Edit list' })
  await expect(listDialog.getByRole('radio', { name: 'Same as project' })).toBeChecked()
  await listDialog.getByLabel('Upload image…').setInputFiles(IMAGE)
  await expect(listDialog.getByRole('radio', { name: 'Uploaded image' })).toBeChecked()
  await listDialog.getByRole('checkbox', { name: 'Everyone may choose their own background' }).check()
  await picture(page, 'list-dialog')
  await listDialog.getByRole('button', { name: 'Save' }).click()
  await expect(listDialog).toBeHidden()
  await expect(background(page)).toHaveClass(/backdrop-image/)
  const drawn = await page.evaluate<string>(
    `getComputedStyle(document.querySelector('[data-testid="page-background"]')).backgroundImage`,
  )
  expect(drawn).toMatch(/\/api\/backgrounds\/[0-9a-f-]{36}/)
  const imagePath = /\/api\/backgrounds\/[0-9a-f-]{36}/.exec(drawn)?.[0] ?? ''
  const served = await page.request.get(imagePath)
  expect(served.headers()['content-type']).toBe('image/png')
  expect(served.headers()['cache-control']).toBe('private, max-age=31536000, immutable')

  // It is kept.
  await page.reload()
  await expect(background(page)).toHaveClass(/backdrop-image/)
  await picture(page, 'list-image')

  // A second person, with the project to read, sees the same and chooses their own.
  const guest = uniqueUser('Grace Hopper')
  const guestContext = await browser.newContext({ viewport: page.viewportSize() })
  const guestPage = await guestContext.newPage()
  await signIn(guestPage, { user: guest })
  const shared = await page.request.post(`/api/projects/${projectId}/grants/invite`, {
    data: { email: guest.email, role: 'viewer' },
  })
  expect(shared.ok()).toBe(true)
  await guestPage.goto(listUrl)
  await expect(guestPage.getByRole('heading', { level: 1, name: 'Weeds' })).toBeVisible()
  await expect(background(guestPage)).toHaveClass(/backdrop-image/)
  await guestPage.getByRole('button', { name: 'List options' }).click()
  await guestPage.getByRole('button', { name: 'Background…' }).click()
  const mine = guestPage.getByRole('dialog', { name: 'Your background' })
  await expect(mine.getByRole('radio', { name: 'Use the default' })).toBeChecked()
  await mine.getByRole('radio', { name: 'Sunset' }).check()
  await mine.getByRole('button', { name: 'Save' }).click()
  await expect(mine).toBeHidden()
  await expect(background(guestPage)).toHaveClass(/backdrop-sunset-gradient/)
  await guestPage.reload()
  await expect(background(guestPage)).toHaveClass(/backdrop-sunset-gradient/)
  await picture(guestPage, 'list-own')

  // On the project's page too.
  await guestPage.goto(projectUrl)
  await guestPage.getByRole('button', { name: 'My background' }).click()
  await guestPage.getByRole('dialog', { name: 'Your background' }).getByRole('radio', { name: 'Mint' }).check()
  await guestPage.getByRole('dialog', { name: 'Your background' }).getByRole('button', { name: 'Save' }).click()
  await expect(background(guestPage)).toHaveClass(/backdrop-mint/)

  // Nobody else sees their choices.
  await page.reload()
  await expect(background(page)).toHaveClass(/backdrop-image/)
  await page.goto(projectUrl)
  await expect(background(page)).toHaveClass(/backdrop-ocean-gradient/)
  await guestContext.close()
})

test.describe('at 375px', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('a background leaves the page readable and without sideways scrolling on a phone', async ({ page }) => {
    await signIn(page)
    const { listId, listUrl } = await newProject(page)
    const patched = await page.request.patch(`/api/lists/${listId}`, {
      data: { background: { kind: 'preset', id: 'sunset-gradient' } },
    })
    expect(patched.ok()).toBe(true)

    await page.goto(listUrl)
    await expect(page.getByRole('heading', { level: 1, name: 'Weeds' })).toBeVisible()
    await expect(background(page)).toHaveClass(/backdrop-sunset-gradient/)
    await expect(page.getByRole('list', { name: 'Open items' }).getByRole('listitem')).toHaveCount(3)
    await expectNoSidewaysScroll(page)
    await picture(page, 'list')

    await page.getByRole('button', { name: 'Edit list' }).click()
    const dialog = page.getByRole('dialog', { name: 'Edit list' })
    await dialog.getByRole('radio', { name: 'Sunset' }).scrollIntoViewIfNeeded()
    await expect(dialog.getByRole('radio', { name: 'Sunset' })).toBeChecked()
    // The dialog covers the whole window, not only the page's panel on the background.
    expect(await dialog.locator('xpath=..').boundingBox()).toMatchObject({ x: 0, y: 0, width: 375, height: 667 })
    await expectNoSidewaysScroll(page)
    await picture(page, 'list-dialog')
  })
})
