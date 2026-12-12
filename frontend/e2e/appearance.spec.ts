import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { signIn, uniqueUser } from './helpers.ts'

interface Me {
  organizations: { id: string; slug: string }[]
  appearance: { theme: string; accent: string }
}

const ACCENTS = ['blue', 'violet', 'teal', 'green', 'orange', 'rose']

// The specs are type-checked without the DOM library: what runs in the page is text.
const HTML_STATE = `({
  dark: document.documentElement.classList.contains('dark'),
  accent: document.documentElement.dataset.accent ?? null,
  themeColor: document.querySelector('meta[name="theme-color"]').content,
})`

async function htmlState(page: Page) {
  return page.evaluate<{ dark: boolean; accent: string | null; themeColor: string }>(HTML_STATE)
}

/** Opens the Appearance dialog from the user menu. */
async function openAppearance(page: Page, name: string) {
  await page.getByRole('button', { name: `Account: ${name}` }).click()
  await page.getByRole('button', { name: 'Appearance' }).click()
  return page.getByRole('dialog', { name: 'Appearance' })
}

/** Presses a radio of the dialog and waits until the account has it. */
async function choose(page: Page, name: string) {
  const saved = page.waitForResponse(
    (response) => response.url().endsWith('/api/me/appearance') && response.request().method() === 'PATCH',
  )
  await page.getByRole('radio', { name, exact: true }).click()
  expect((await saved).ok()).toBe(true)
}

test('dark and violet are applied at once, kept on the account and there before the first paint', async ({
  page,
  browser,
}) => {
  const user = await signIn(page)
  expect(await htmlState(page)).toMatchObject({ dark: false, accent: 'blue', themeColor: '#ffffff' })

  const dialog = await openAppearance(page, user.name)
  await expect(dialog.getByRole('radio', { name: 'System' })).toBeChecked()
  await expect(dialog.getByRole('radio', { name: 'Blue' })).toBeChecked()
  await choose(page, 'Dark')
  await choose(page, 'Violet')
  expect(await htmlState(page)).toEqual({ dark: true, accent: 'violet', themeColor: '#181b24' })
  await dialog.getByRole('button', { name: 'Done' }).click()
  await expect(dialog).toBeHidden()

  // After a reload the page is dark before /api/me has answered: the inline script of
  // index.html applies the last appearance from localStorage.
  let releaseMe = () => {}
  const meHeld = new Promise<void>((resolve) => (releaseMe = resolve))
  await page.route('**/api/me', async (route) => {
    await meHeld
    await route.continue()
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  expect(await htmlState(page)).toEqual({ dark: true, accent: 'violet', themeColor: '#181b24' })
  releaseMe()
  await expect(page.getByRole('button', { name: `Account: ${user.name}` })).toBeVisible()
  expect(await htmlState(page)).toMatchObject({ dark: true, accent: 'violet' })

  // Another device (a fresh browser, nothing in its storage) gets it from the account.
  const context = await browser.newContext()
  const other = await context.newPage()
  await signIn(other, { user })
  await expect.poll(() => htmlState(other)).toMatchObject({ dark: true, accent: 'violet' })
  const me = (await (await other.request.get('/api/me')).json()) as Me
  expect(me.appearance).toEqual({ theme: 'dark', accent: 'violet' })
  await context.close()
})

test('System follows the device while the page is open', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  const user = await signIn(page)
  expect((await htmlState(page)).dark).toBe(false)

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect.poll(async () => (await htmlState(page)).dark).toBe(true)

  // Light chosen on purpose: the device no longer matters.
  await openAppearance(page, user.name)
  await choose(page, 'Light')
  expect((await htmlState(page)).dark).toBe(false)
  await choose(page, 'System')
  expect((await htmlState(page)).dark).toBe(true)
  await page.emulateMedia({ colorScheme: 'light' })
  await expect.poll(async () => (await htmlState(page)).dark).toBe(false)
})

// The key pairs of text and background, read from the page's own tokens in both modes and
// every accent. WCAG AA: 4.5:1 for text.
const PAIRS: [text: string, background: string][] = [
  ['ink-900', 'canvas'], // body text on the page
  ['ink-900', 'surface'], // text on a card or dialog
  ['ink-500', 'surface'], // muted text
  ['ink-600', 'canvas'], // secondary text on the page
  ['on-fill', 'primary'], // a primary button
  ['on-fill', 'primary-hover'],
  ['brand-700', 'brand-50'], // the selected sidebar link, a "Now" pill
  ['brand-700', 'surface'], // the selected tab, a link
  ['agent-800', 'agent-50'], // an agent badge
  ['on-fill', 'agent'], // an agent's avatar
  ['on-fill', 'danger'],
  ['red-700', 'surface'], // an error or a delete button's text
  ['mint-800', 'mint-50'], // the user's own assignee
  ['amber-900', 'amber-50'], // a warning note
]

// Every colour resolved by the browser itself (a probe element) and turned into sRGB bytes by a
// canvas, since Tailwind's own colours are oklch().
const RATIOS = `(() => {
  const pairs = ${JSON.stringify(PAIRS)}
  const probe = document.createElement('span')
  document.body.append(probe)
  const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  const rgb = (token) => {
    probe.style.color = 'var(--color-' + token + ')'
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = getComputedStyle(probe).color
    context.fillRect(0, 0, 1, 1)
    return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)]
  }
  const luminance = (token) => {
    const [r, g, b] = rgb(token).map((value) => {
      const c = value / 255
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const ratios = pairs.map(([text, background]) => {
    const [a, b] = [luminance(text), luminance(background)]
    return { pair: text + ' on ' + background, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) }
  })
  probe.remove()
  return ratios
})()`

test('text keeps AA contrast in light and dark with every accent', async ({ page }) => {
  await signIn(page)
  for (const dark of [false, true]) {
    for (const accent of ACCENTS) {
      // Straight on <html>, as the app does: the tokens follow the class and the attribute.
      await page.evaluate(
        `document.documentElement.classList.toggle('dark', ${dark}); document.documentElement.dataset.accent = '${accent}'`,
      )
      const ratios = await page.evaluate<{ pair: string; ratio: number }[]>(RATIOS)
      for (const { pair, ratio } of ratios) {
        expect(ratio, `${pair}, ${dark ? 'dark' : 'light'}, ${accent}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  }
})

/** Keeps a picture of the page when SCREENSHOT_DIR is set (to look at dark mode by hand). */
async function picture(page: Page, name: string) {
  const directory = process.env.SCREENSHOT_DIR
  if (directory) {
    const width = page.viewportSize()?.width ?? 0
    await page.screenshot({ path: `${directory}/appearance-${name}-${width < 640 ? 'phone' : 'desktop'}.png` })
  }
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 667 },
]) {
  test(`the main pages in dark mode at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport)
    await signIn(page, { user: uniqueUser('Grace Hopper') })
    expect((await page.request.patch('/api/me/appearance', { data: { theme: 'dark' } })).ok()).toBe(true)
    const me = (await (await page.request.get('/api/me')).json()) as Me
    const [organization] = me.organizations
    const created = async (url: string, data: object) => {
      const response = await page.request.post(url, { data })
      expect(response.status()).toBe(201)
      return ((await response.json()) as { id: string }).id
    }
    const projectId = await created(`/api/orgs/${organization.id}/projects`, { name: 'Household' })
    const listId = await created(`/api/projects/${projectId}/lists`, { name: 'Groceries', mode: 'mixed' })
    await created(`/api/projects/${projectId}/lists`, { name: 'Robots only', mode: 'ai_only' })
    await created(`/api/orgs/${organization.id}/agents`, { name: 'Claude' })
    for (const title of ['Buy milk', 'Bake bread', 'Water the plants']) {
      await created(`/api/lists/${listId}/items`, { title, notes: title === 'Bake bread' ? 'Whole wheat' : undefined })
    }
    const doneId = await created(`/api/lists/${listId}/items`, { title: 'Take out the bins' })
    expect((await page.request.patch(`/api/items/${doneId}`, { data: { status: 'done' } })).ok()).toBe(true)

    await page.goto(`/o/${organization.slug}/l/${listId}`)
    await expect(page.getByRole('heading', { level: 1, name: 'Groceries' })).toBeVisible()
    expect((await htmlState(page)).dark).toBe(true)
    await expect(page.getByRole('main').getByText('Take out the bins').or(page.getByRole('button', { name: /^Done/ }))).toBeVisible()
    await picture(page, 'list')

    await page.goto(`/o/${organization.slug}/p/${projectId}`)
    await expect(page.getByRole('heading', { level: 1, name: 'Household' })).toBeVisible()
    await expect(page.getByRole('main').getByRole('link', { name: 'Robots only' })).toBeVisible()
    await picture(page, 'project')

    await page.goto(`/o/${organization.slug}/agents`)
    await expect(page.getByRole('heading', { level: 1, name: 'Agents' })).toBeVisible()
    await expect(page.getByRole('main').getByText('Claude', { exact: true })).toBeVisible()
    await picture(page, 'agents')

    await openAppearance(page, 'Grace Hopper')
    await picture(page, 'dialog')
  })
}
