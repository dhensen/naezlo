import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

import { signIn, signOut } from './helpers.ts'

// Links to an item: "Copy link" and "Copy for agent" in its details, the short link `/i/<id>`
// (also through the login page), and the list page with `?item=<id>`.

test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

interface Me {
  organizations: { id: string; slug: string }[]
}

/** A list with two open items and a done one, made through the API. */
async function listWithItems(page: Page) {
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  const project = await page.request.post(`/api/orgs/${organization.id}/projects`, { data: { name: 'Website' } })
  expect(project.status()).toBe(201)
  const { id: projectId } = (await project.json()) as { id: string }
  const list = await page.request.post(`/api/projects/${projectId}/lists`, { data: { name: 'Launch', mode: 'mixed' } })
  expect(list.status()).toBe(201)
  const { id: listId } = (await list.json()) as { id: string }
  const ids: Record<string, string> = {}
  for (const title of ['Buy domain', 'Write copy', 'Pick a name']) {
    const created = await page.request.post(`/api/lists/${listId}/items`, { data: { title } })
    expect(created.status()).toBe(201)
    ids[title] = ((await created.json()) as { id: string }).id
  }
  const done = await page.request.patch(`/api/items/${ids['Pick a name']}`, { data: { status: 'done' } })
  expect(done.status()).toBe(200)
  return { ids, listUrl: `/o/${organization.slug}/l/${listId}` }
}

function clipboard(page: Page) {
  return page.evaluate<string>('navigator.clipboard.readText()')
}

test('copy the link of an item and open it, also after signing in', async ({ page, baseURL }) => {
  const user = await signIn(page)
  const { ids, listUrl } = await listWithItems(page)
  const id = ids['Write copy']

  await page.goto(listUrl)
  await page.getByRole('button', { name: 'Details of Write copy' }).click()
  await page.getByRole('button', { name: 'Copy link to Write copy' }).click()
  await expect(page.getByRole('button', { name: 'Copy link to Write copy' })).toHaveText('Copied')
  const link = await clipboard(page)
  expect(link).toBe(`${baseURL}/i/${id}`)

  // The short link opens the list with that item's details.
  await page.goto(link)
  await expect(page).toHaveURL(`${listUrl}?item=${id}`)
  await expect(page.getByRole('button', { name: 'Details of Write copy' })).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('region', { name: 'Comments on Write copy' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Details of Buy domain' })).toHaveAttribute('aria-expanded', 'false')

  // Signed out, it goes through the login page and then to the item.
  await signOut(page, user)
  await signIn(page, { user, path: `/i/${id}` })
  await expect(page).toHaveURL(`${listUrl}?item=${id}`)
  await expect(page.getByRole('button', { name: 'Details of Write copy' })).toHaveAttribute('aria-expanded', 'true')
})

test('a link to a done item opens the "Done" section; an unknown item is not found', async ({ page }) => {
  await signIn(page)
  const { ids, listUrl } = await listWithItems(page)

  await page.goto(`/i/${ids['Pick a name']}`)
  await expect(page).toHaveURL(`${listUrl}?item=${ids['Pick a name']}`)
  const done = page.getByRole('list', { name: 'Done items' })
  await expect(done.getByRole('button', { name: 'Details of Pick a name' })).toHaveAttribute('aria-expanded', 'true')

  await page.goto('/i/0190a000-0000-7000-8000-0000000000ff')
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()

  await page.goto(`${listUrl}?item=0190a000-0000-7000-8000-0000000000ff`)
  await expect(page.getByRole('note')).toHaveText('That item is not in this list any more.')
})

test('"Copy for agent" copies a prompt to work on the item', async ({ page, baseURL }) => {
  await signIn(page)
  const { ids, listUrl } = await listWithItems(page)
  const id = ids['Buy domain']

  await page.goto(listUrl)
  await page.getByRole('button', { name: 'Details of Buy domain' }).click()
  const copy = page.getByRole('button', { name: 'Copy for agent: Buy domain' })
  await expect(copy).toHaveText('Copy for agent')
  await copy.click()
  await expect(copy).toHaveText('Copied')

  const prompt = await clipboard(page)
  expect(prompt).toContain(`Work on this Naezlo item: "Buy domain" (${baseURL}/i/${id}, item id ${id}).`)
  expect(prompt).toContain('Use the naezlo MCP server: call claim_item with this item id, then get_item')
})
