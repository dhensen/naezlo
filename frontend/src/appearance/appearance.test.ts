import { expect, test } from 'vitest'

import { applyAppearance, APPEARANCE_KEY, DEFAULT_APPEARANCE, storedAppearance } from './appearance'

test('the stored appearance falls back to the default for anything it does not know', () => {
  expect(storedAppearance()).toEqual(DEFAULT_APPEARANCE)

  window.localStorage.setItem(APPEARANCE_KEY, 'not json')
  expect(storedAppearance()).toEqual(DEFAULT_APPEARANCE)

  window.localStorage.setItem(APPEARANCE_KEY, JSON.stringify({ theme: 'sepia', accent: 'violet' }))
  expect(storedAppearance()).toEqual({ theme: 'system', accent: 'violet' })
})

test('applying an appearance sets <html>, the browser bar and the stored copy', () => {
  const meta = document.createElement('meta')
  meta.name = 'theme-color'
  meta.content = '#ffffff'
  document.head.append(meta)

  applyAppearance({ theme: 'dark', accent: 'orange' })

  expect(document.documentElement).toHaveClass('dark')
  expect(document.documentElement).toHaveAttribute('data-accent', 'orange')
  expect(meta.content).toBe('#181b24')
  expect(storedAppearance()).toEqual({ theme: 'dark', accent: 'orange' })

  applyAppearance({ theme: 'light', accent: 'blue' })
  expect(document.documentElement).not.toHaveClass('dark')
  expect(meta.content).toBe('#ffffff')
  meta.remove()
})
