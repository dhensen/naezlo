import { expect, test } from 'vitest'

import { APP_NAME } from './config.ts'
import { webManifest } from './manifest.ts'

test('the manifest carries the product name and opens the app without the browser bar', () => {
  const manifest = webManifest()

  expect(manifest.name).toBe(APP_NAME)
  expect(manifest.short_name).toBe(APP_NAME)
  expect(manifest.display).toBe('standalone')
  expect(manifest.start_url).toBe('/')
})

test('the manifest has the icons Android asks for', () => {
  const { icons } = webManifest()
  const sizes = (purpose: string) => icons.filter((icon) => icon.purpose === purpose).map((icon) => icon.sizes)

  expect(sizes('any')).toEqual(['192x192', '512x512'])
  expect(sizes('maskable')).toEqual(['512x512'])
})
