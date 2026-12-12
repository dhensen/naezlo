import { useCallback, useId, useRef, useState } from 'react'

import { useDismiss } from './useDismiss'

export type OptionsMenuItem = { label: string; onSelect: () => void }

/**
 * A "⋯" button with a short menu of secondary actions: things a page offers but should not show
 * as a button of their own (an import, for example).
 */
export function OptionsMenu({ label, items }: { label: string; items: OptionsMenuItem[] }) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const menuId = useId()
  useDismiss(
    menu,
    open,
    useCallback(() => setOpen(false), []),
  )

  return (
    <div ref={menu} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        className={`flex size-9 items-center justify-center rounded-lg text-ink-500 hover:bg-ink-100 hover:text-ink-900 ${
          open ? 'bg-ink-100 text-ink-900' : ''
        }`}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="size-5">
          <circle cx="3" cy="8" r="1.4" />
          <circle cx="8" cy="8" r="1.4" />
          <circle cx="13" cy="8" r="1.4" />
        </svg>
      </button>
      {open && (
        <div
          id={menuId}
          className="absolute right-0 z-10 mt-1 w-60 max-w-[calc(100vw-2rem)] rounded-xl border border-ink-200 bg-surface p-1.5 shadow-float"
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              className="flex min-h-9 w-full items-center rounded-lg px-2 py-2 text-left text-sm font-medium text-ink-900 hover:bg-ink-50"
              onClick={() => {
                setOpen(false)
                item.onSelect()
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
