import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { signIn } from './helpers.ts'

// Where new items go (a list setting) and the order of the done items.

interface Me {
  organizations: { id: string; slug: string }[]
}

/** A project of the signed-in user's organization (made through the API); opens its page. */
async function openNewProject(page: Page, name: string) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  const created = await page.request.post(`/api/orgs/${organization.id}/projects`, { data: { name } })
  expect(created.status()).toBe(201)
  const { id } = (await created.json()) as { id: string }
  await page.goto(`/o/${organization.slug}/p/${id}`)
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
}

function openTitles(page: Page) {
  return page.getByRole('list', { name: 'Open items' }).getByRole('button', { name: /^Edit title of / })
}

/** Add an item with the add field and wait until the server has it. */
async function add(page: Page, title: string) {
  const answered = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/items'),
  )
  const input = page.getByRole('textbox', { name: 'Add an item' })
  await input.fill(title)
  await input.press('Enter')
  expect((await answered).ok()).toBe(true)
}

test('a list set to put new items at the top gets them there; done items show the last one first', async ({
  page,
}) => {
  await signIn(page)
  await openNewProject(page, 'Studio')

  await page.getByRole('button', { name: 'New list' }).click()
  const create = page.getByRole('dialog', { name: 'New list' })
  await create.getByLabel('Name').fill('Inbox')
  const newItems = create.getByRole('combobox', { name: 'New items go' })
  await expect(newItems).toHaveValue('bottom')
  await newItems.selectOption({ label: 'At the top' })
  await create.getByRole('button', { name: 'Create' }).click()
  await expect(create).toBeHidden()
  await page.getByRole('main').getByRole('link', { name: 'Inbox' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible()

  for (const title of ['Oldest', 'Middle', 'Newest']) {
    await add(page, title)
  }
  await expect(openTitles(page)).toHaveText(['Newest', 'Middle', 'Oldest'])
  await page.reload()
  await expect(openTitles(page)).toHaveText(['Newest', 'Middle', 'Oldest'])

  // Done one after the other: the last one done is on top of "Done".
  for (const title of ['Middle', 'Oldest']) {
    const answered = page.waitForResponse((response) => response.request().method() === 'PATCH')
    await page.getByRole('checkbox', { name: `Mark ${title} as done` }).click()
    expect((await answered).ok()).toBe(true)
  }
  await page.reload()
  await page.getByRole('button', { name: 'Done (2)' }).click()
  await expect(
    page.getByRole('list', { name: 'Done items' }).getByRole('button', { name: /^Edit title of / }),
  ).toHaveText(['Oldest', 'Middle'])

  // Switched back to the bottom in "Edit list" on the project page.
  await page.getByRole('main').getByRole('link', { name: 'Studio' }).click()
  await page.getByRole('button', { name: 'Edit Inbox' }).click()
  const edit = page.getByRole('dialog', { name: 'Edit list' })
  const changed = edit.getByRole('combobox', { name: 'New items go' })
  await expect(changed).toHaveValue('top')
  await changed.selectOption({ label: 'At the bottom' })
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()
  await page.getByRole('main').getByRole('link', { name: 'Inbox' }).click()
  await add(page, 'Last')
  await expect(openTitles(page)).toHaveText(['Newest', 'Last'])
})
