import { useId } from 'react'
import type { ReactNode } from 'react'

import { ACCENTS, THEMES } from '../appearance/appearance'
import type { Theme } from '../appearance/appearance'
import { useAppearance, useChangeAppearance } from '../appearance/hooks'
import { Dialog, DIALOG_SUBMIT } from './Dialog'
import { ErrorMessage } from './ErrorMessage'

const ICON_PATHS: Record<Theme, ReactNode> = {
  // A screen on its stand.
  system: (
    <>
      <rect x="2" y="3" width="16" height="11" rx="1.5" />
      <path d="M7 17.5h6M10 14v3.5" />
    </>
  ),
  // The sun.
  light: (
    <>
      <circle cx="10" cy="10" r="3.25" />
      <path d="M10 2.5v1.75M10 15.75v1.75M2.5 10h1.75M15.75 10h1.75M4.7 4.7l1.25 1.25M14.05 14.05l1.25 1.25M4.7 15.3l1.25-1.25M14.05 5.95l1.25-1.25" />
    </>
  ),
  // The moon.
  dark: <path d="M16.5 12.25A6.75 6.75 0 0 1 7.75 3.5a6.75 6.75 0 1 0 8.75 8.75Z" />,
}

// The radio itself, invisible over the whole card: a press anywhere on it is a press on the
// radio, and the keyboard and a screen reader use it as one. The card shows its state.
const COVERING_RADIO = 'absolute inset-0 size-full cursor-pointer appearance-none rounded-[inherit] focus-visible:outline-none'

function ThemeIcon({ theme }: { theme: Theme }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="size-6"
    >
      {ICON_PATHS[theme]}
    </svg>
  )
}

/**
 * The user's own theme and accent colour, from the user menu. A choice shows at once and is
 * saved to the account, so it follows the user to every device; nobody else sees it.
 */
export function AppearanceDialog({ onClose }: { onClose: () => void }) {
  const id = useId()
  const appearance = useAppearance()
  const change = useChangeAppearance()

  return (
    <Dialog title="Appearance" onClose={onClose}>
      <div className="mt-4 flex flex-col gap-5">
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink-700">Theme</legend>
          <div className="grid grid-cols-3 gap-2">
            {THEMES.map((theme) => (
              <label
                key={theme.value}
                className="relative flex min-h-9 cursor-pointer flex-col items-center gap-1.5 rounded-xl border border-ink-200 px-2 py-3 text-center text-ink-700 hover:bg-ink-50 has-checked:border-brand-500 has-checked:bg-brand-50 has-checked:text-brand-800 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand-500"
              >
                <input
                  type="radio"
                  name="theme"
                  value={theme.value}
                  checked={appearance.theme === theme.value}
                  onChange={() => change.mutate({ theme: theme.value })}
                  aria-labelledby={`${id}-${theme.value}`}
                  aria-describedby={`${id}-${theme.value}-description`}
                  className={COVERING_RADIO}
                />
                <ThemeIcon theme={theme.value} />
                <span id={`${id}-${theme.value}`} className="text-sm font-semibold">
                  {theme.label}
                </span>
                <span id={`${id}-${theme.value}-description`} className="sr-only">
                  {theme.description}
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-ink-700">Accent colour</legend>
          <div className="grid grid-cols-6 gap-1">
            {ACCENTS.map((accent) => (
              <label
                key={accent.value}
                className="group relative flex min-h-9 cursor-pointer flex-col items-center gap-1 rounded-lg py-1 text-xs text-ink-600 has-checked:font-semibold has-checked:text-ink-900"
              >
                <input
                  type="radio"
                  name="accent"
                  value={accent.value}
                  checked={appearance.accent === accent.value}
                  onChange={() => change.mutate({ accent: accent.value })}
                  className={`peer ${COVERING_RADIO}`}
                />
                {/* `data-accent` gives the swatch that accent's own `primary`, light or dark. */}
                <span
                  aria-hidden="true"
                  data-accent={accent.value}
                  className="size-9 rounded-full bg-primary ring-offset-2 ring-offset-surface group-hover:ring-2 group-hover:ring-ink-300 peer-checked:ring-2 peer-checked:ring-ink-900 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-4 peer-focus-visible:outline-brand-500"
                />
                {accent.label}
              </label>
            ))}
          </div>
        </fieldset>
        <p className="text-sm text-ink-600">Saved to your account, so it follows you to every device. Only you see it.</p>
        <ErrorMessage error={change.error} />
        <div className="flex justify-end">
          <button type="button" className={DIALOG_SUBMIT} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Dialog>
  )
}
