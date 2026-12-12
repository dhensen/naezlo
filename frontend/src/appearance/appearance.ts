import type { Schemas } from '../api/client'

export type Theme = Schemas['Theme']
export type Accent = Schemas['Accent']
export type Appearance = Schemas['AppearanceOut']

export const DEFAULT_APPEARANCE: Appearance = { theme: 'system', accent: 'blue' }

export const THEMES: readonly { value: Theme; label: string; description: string }[] = [
  { value: 'system', label: 'System', description: 'Light or dark, as this device is set' },
  { value: 'light', label: 'Light', description: 'Dark text on a light page' },
  { value: 'dark', label: 'Dark', description: 'Light text on a dark page' },
]

/** The accent colours, in the order of the dialog. Blue is the logo's. */
export const ACCENTS: readonly { value: Accent; label: string }[] = [
  { value: 'blue', label: 'Blue' },
  { value: 'violet', label: 'Violet' },
  { value: 'teal', label: 'Teal' },
  { value: 'green', label: 'Green' },
  { value: 'orange', label: 'Orange' },
  { value: 'rose', label: 'Rose' },
]

/**
 * The browser bar's colour (`<meta name="theme-color">`): the surface of the top bar.
 * `index.html` repeats these two values in its inline script.
 */
export const THEME_COLORS = { light: '#ffffff', dark: '#181b24' } as const

/**
 * Where the last appearance is kept in the browser, so `index.html` can apply it before the
 * first paint, before `/api/me` has answered. The account holds the real choice.
 */
export const APPEARANCE_KEY = 'appearance'

const DARK_QUERY = '(prefers-color-scheme: dark)'

function isTheme(value: unknown): value is Theme {
  return THEMES.some((theme) => theme.value === value)
}

function isAccent(value: unknown): value is Accent {
  return ACCENTS.some((accent) => accent.value === value)
}

/** The appearance this browser showed last, or the default. */
export function storedAppearance(): Appearance {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(APPEARANCE_KEY) ?? 'null')
    if (typeof stored === 'object' && stored !== null) {
      const { theme, accent } = stored as Record<string, unknown>
      return {
        theme: isTheme(theme) ? theme : DEFAULT_APPEARANCE.theme,
        accent: isAccent(accent) ? accent : DEFAULT_APPEARANCE.accent,
      }
    }
  } catch {
    // Storage switched off or garbage in it: the default.
  }
  return DEFAULT_APPEARANCE
}

/** The device's own preference: dark or not. */
export function systemPrefersDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches
}

/** Whether a theme shows dark right now. */
export function isDark(theme: Theme): boolean {
  return theme === 'dark' || (theme === 'system' && systemPrefersDark())
}

/** Call `onChange` when the device switches between light and dark; returns the unsubscribe. */
export function watchSystemTheme(onChange: () => void): () => void {
  if (typeof window.matchMedia !== 'function') {
    return () => undefined
  }
  const query = window.matchMedia(DARK_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}

/**
 * Show the page in an appearance: the class `dark` and `data-accent` on <html> (the tokens
 * in `appearance.css` follow them), the browser bar's colour, and the choice kept in the
 * browser for the next page load.
 */
export function applyAppearance(appearance: Appearance): void {
  const root = document.documentElement
  const dark = isDark(appearance.theme)
  root.classList.toggle('dark', dark)
  root.dataset.accent = appearance.accent
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', dark ? THEME_COLORS.dark : THEME_COLORS.light)
  try {
    window.localStorage.setItem(APPEARANCE_KEY, JSON.stringify(appearance))
  } catch {
    // Not kept: the next load starts in the default until /api/me answers.
  }
}
