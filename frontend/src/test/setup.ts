import '@testing-library/jest-dom/vitest'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// jsdom lays nothing out, so it has no scrolling either (a linked item scrolls into view).
Element.prototype.scrollIntoView ??= () => undefined

// Vitest runs without globals, so Testing Library cannot register its own cleanup.
afterEach(() => {
  cleanup()
  window.localStorage.clear()
  // The appearance is put on <html>, which outlives a test.
  document.documentElement.classList.remove('dark')
  delete document.documentElement.dataset.accent
})
