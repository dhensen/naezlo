import { expect, test } from '@playwright/test'

// Installing is a phone's business: the same small phone as mobile.spec.ts.
test.use({ viewport: { width: 375, height: 667 }, hasTouch: true })

interface Manifest {
  name: string
  display: string
  start_url: string
  icons: { src: string; sizes: string; purpose: string }[]
}

test('a phone can install the app: the page links to a manifest with icons that exist', async ({ page }) => {
  await page.goto('/login')

  const href = await page.locator('link[rel="manifest"]').getAttribute('href')
  expect(href).toBe('/manifest.webmanifest')

  const response = await page.request.get(href!)
  expect(response.status()).toBe(200)
  expect(response.headers()['content-type']).toContain('application/manifest+json')
  const manifest = (await response.json()) as Manifest
  expect(manifest.name).toBe(await page.title())
  expect(manifest.display).toBe('standalone')
  expect(manifest.start_url).toBe('/')

  expect(manifest.icons.map((icon) => `${icon.sizes} ${icon.purpose}`)).toEqual([
    '192x192 any',
    '512x512 any',
    '512x512 maskable',
  ])
  const touchIcon = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')
  for (const src of [...manifest.icons.map((icon) => icon.src), touchIcon!]) {
    const icon = await page.request.get(src)
    expect(icon.status(), src).toBe(200)
    expect(icon.headers()['content-type'], src).toBe('image/png')
  }
})

test('the browser itself finds nothing wrong with the manifest', async ({ page }) => {
  await page.goto('/login')
  const browser = await page.context().newCDPSession(page)

  const parsed = await browser.send('Page.getAppManifest')

  expect(parsed.url).toContain('/manifest.webmanifest')
  expect(parsed.errors).toEqual([])
  const { installabilityErrors } = await browser.send('Page.getInstallabilityErrors')
  expect(installabilityErrors).toEqual([])
})
