import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { signIn } from './helpers.ts'

interface Me {
  organizations: { id: string; slug: string }[]
}

// An invented Todoist export with the byte format of a real one ("use relative dates").
const EXPORT = new URL('./fixtures/Home.csv', import.meta.url).pathname

async function organization(page: Page) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  return me.organizations[0]
}

/** The page is never wider than the window. */
async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate<number>('document.documentElement.scrollWidth - document.documentElement.clientWidth')
  expect(overflow).toBeLessThanOrEqual(0)
}

/** Keeps a picture of the page when SCREENSHOT_DIR is set (to look at it by hand). */
async function picture(page: Page, name: string) {
  const directory = process.env.SCREENSHOT_DIR
  if (directory) {
    const width = page.viewportSize()?.width ?? 0
    await page.screenshot({ path: `${directory}/todoist-import-${name}-${width < 640 ? 'phone' : 'desktop'}.png` })
  }
}

/** Choose the file, count relative dates from 12 Dec 2026 and ask for the preview. */
async function preview(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Import from Todoist' })
  await dialog.getByLabel('Todoist CSV file').setInputFiles(EXPORT)
  await dialog.getByRole('radio', { name: 'Pick a date' }).check()
  await dialog.getByLabel('Relative dates count from this date').fill('2026-12-12')
  await dialog.getByRole('button', { name: 'Preview' }).click()
  const shown = dialog.getByRole('region', { name: 'Preview' })
  await expect(shown).toContainText('2 lists, 15 items, 2 comments.')
  await expect(shown.getByRole('list', { name: 'Dates that could not be read' })).toHaveText(
    '“some day soon” (Read the meter)',
  )
  await picture(page, 'preview')
  return dialog
}

test('a Todoist export becomes a project with its lists, notes and comments', async ({ page }) => {
  await signIn(page)
  const { slug } = await organization(page)
  await page.goto(`/o/${slug}`)

  await page.getByRole('main').getByRole('button', { name: 'Organization options' }).click()
  await page.getByRole('button', { name: 'Import from Todoist…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Import from Todoist' })
  await dialog.getByLabel('Todoist CSV file').setInputFiles(EXPORT)
  await expect(dialog.getByLabel('Project name')).toHaveValue('Home')
  await preview(page)
  await dialog.getByRole('button', { name: 'Import' }).click()

  // The new project opens, with a list for the tasks outside a section and one per section.
  await expect(page).toHaveURL(new RegExp(`/o/${slug}/p/`))
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
  const lists = page.getByRole('main').getByRole('list', { name: 'Lists' })
  await expect(lists.getByRole('link')).toHaveText([/^Home/, /^Garden/])
  await expect(page.getByRole('navigation', { name: 'Projects' }).getByRole('link', { name: 'Home' }).first()).toBeVisible()

  await lists.getByRole('link', { name: /^Home/ }).click()
  const items = page.getByRole('list', { name: 'Open items' })
  await expect(items.getByRole('listitem')).toHaveCount(12)

  // A time of day and the priority are in the notes, the day is the due date.
  await page.getByRole('button', { name: 'Details of Call the plumber' }).click()
  await expect(page.getByText('Due time: 14:30 (Europe/Amsterdam)')).toBeVisible()
  await expect(page.getByText('Priority: p2', { exact: false })).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Due date' })).toHaveValue('2026-12-25')
  await page.getByRole('button', { name: 'Details of Call the plumber' }).click()

  // A Todoist comment is a comment, with who wrote it and when.
  await expect(items.getByRole('img', { name: '1 comment' })).toBeVisible()
  await page.getByRole('button', { name: 'Details of Paint the kitchen' }).click()
  const comments = page.getByRole('region', { name: 'Comments on Paint the kitchen' })
  await expect(comments.getByRole('article')).toContainText('Grace in Todoist, 12 Dec 2026 19:04:')
  await expect(comments.getByRole('article')).toContainText('Bought the brushes, with "soft" bristles')
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

  test('an editor adds the lists to a project, without sideways scrolling', async ({ page }) => {
    await signIn(page)
    const { id, slug } = await organization(page)
    const created = await page.request.post(`/api/orgs/${id}/projects`, { data: { name: 'House' } })
    const projectId = ((await created.json()) as { id: string }).id
    await page.goto(`/o/${slug}/p/${projectId}`)

    await page.getByRole('button', { name: 'List options of this project' }).tap()
    await page.getByRole('button', { name: 'Import from Todoist…' }).tap()
    const dialog = await preview(page)
    await expect(dialog.getByLabel('List for tasks outside a section')).toHaveValue('Home')
    await expectNoSidewaysScroll(page)
    await dialog.getByRole('button', { name: 'Import' }).tap()

    await expect(dialog).toBeHidden()
    const lists = page.getByRole('main').getByRole('list', { name: 'Lists' })
    await expect(lists.getByRole('link')).toHaveText([/^Home/, /^Garden/])
    await expectNoSidewaysScroll(page)
  })
})
