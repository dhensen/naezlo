import { expect, test } from '@playwright/test'

import { signIn } from './helpers.ts'

interface Me {
  organizations: { id: string; slug: string }[]
}

test('with a long tree of projects and lists the organization links stay in sight', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await signIn(page)
  const me = (await (await page.request.get('/api/me')).json()) as Me
  const [organization] = me.organizations
  for (const projectName of ['Alpha', 'Beta', 'Gamma']) {
    const project = await page.request.post(`/api/orgs/${organization.id}/projects`, { data: { name: projectName } })
    expect(project.status()).toBe(201)
    const { id } = (await project.json()) as { id: string }
    for (let number = 1; number <= 10; number += 1) {
      const list = await page.request.post(`/api/projects/${id}/lists`, { data: { name: `${projectName} ${number}` } })
      expect(list.status()).toBe(201)
    }
  }
  await page.goto(`/o/${organization.slug}`)

  const projects = page.getByRole('navigation', { name: 'Projects' })
  await expect(projects.getByRole('link', { name: 'Gamma 10' })).toBeAttached()
  const settings = page.getByRole('navigation', { name: 'Organization' }).getByRole('link', { name: 'Settings' })
  await expect(settings).toBeInViewport()
  await expect(page.getByRole('navigation', { name: 'Organization' }).getByRole('link', { name: 'Agents' })).toBeInViewport()

  // The tree scrolls on its own: its last list comes into sight, the links stay where they are.
  await expect(projects.getByRole('link', { name: 'Gamma 10' })).not.toBeInViewport()
  await projects.getByRole('link', { name: 'Gamma 10' }).scrollIntoViewIfNeeded()
  await expect(projects.getByRole('link', { name: 'Gamma 10' })).toBeInViewport()
  await expect(settings).toBeInViewport()
  await expect(projects.getByRole('heading', { name: 'Projects' })).toBeInViewport()
  expect(await page.evaluate('window.scrollY')).toBe(0)

  if (process.env.SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.SCREENSHOT_DIR}/sidebar-long-tree.png` })
  }

  // The page itself still scrolls with the window, and the sidebar stays under the top bar.
  await page.setViewportSize({ width: 1280, height: 300 })
  await page.mouse.move(800, 200)
  await page.mouse.wheel(0, 400)
  await expect.poll(() => page.evaluate('window.scrollY')).toBeGreaterThan(0)
  await expect(settings).toBeInViewport()
  await expect(projects.getByRole('heading', { name: 'Projects' })).toBeInViewport()
})
