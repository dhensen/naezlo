import { useCallback, useEffect, useId, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { useCopy } from './useCopy'
import { useDismiss } from './useDismiss'

export interface OptionsMenuItem {
  label: string
  /** What it does; the menu closes first. Left out for an item that copies a text. */
  onSelect?: () => void
  /** A text to copy instead: the menu stays open and says "Copied". */
  copy?: string
  /** The paths of a 16px line icon. */
  icon?: ReactNode
  /** The first one of a group: a line above it. */
  group?: boolean
  /** In red: it deletes. */
  danger?: boolean
  disabled?: boolean
}

interface OptionsMenuProps {
  /** The name of the "⋯" button. */
  label: string
  items: OptionsMenuItem[]
  /** With a title, the menu comes up from the bottom of a phone's screen, below this title. */
  title?: string
}

/**
 * A "⋯" button with a short menu of secondary actions: things a page or a row offers but
 * should not show as a button of their own (an import, moving an item to the top).
 */
export function OptionsMenu({ label, items, title }: OptionsMenuProps) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  useDismiss(
    menu,
    open,
    useCallback(() => setOpen(false), []),
  )

  // The menu of a row at the bottom of the window opens below it: scroll it into view.
  const content = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (open) {
      content.current?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [open])

  /** With the focus back on the button, so it is not lost with the menu. */
  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }

  return (
    <div
      ref={menu}
      className={`shrink-0 ${open ? 'relative z-30' : 'relative'}`}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          // Closes the menu only, not also what it is in (an opened item).
          event.stopPropagation()
          close()
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label={label}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        className={`flex items-center justify-center rounded-lg text-ink-500 hover:bg-ink-100 hover:text-ink-900 ${
          title === undefined ? 'size-9' : 'h-11 w-10 sm:my-1 sm:size-9'
        } ${open ? 'bg-ink-100 text-ink-900' : ''}`}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="size-5">
          <circle cx="3" cy="8" r="1.4" />
          <circle cx="8" cy="8" r="1.4" />
          <circle cx="13" cy="8" r="1.4" />
        </svg>
      </button>
      {open && title !== undefined && (
        // Behind the sheet of a phone; a finger on it closes the menu and does not scroll the page.
        <div aria-hidden="true" className="fixed inset-0 touch-none bg-backdrop sm:hidden" onClick={close} />
      )}
      {open && (
        <div
          ref={content}
          id={menuId}
          role="group"
          aria-label={title === undefined ? label : `Actions for ${title}`}
          className={`absolute right-0 z-10 mt-1 w-60 max-w-[calc(100vw-2rem)] rounded-xl border border-ink-200 bg-surface p-1.5 shadow-float ${
            title === undefined
              ? ''
              : 'max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:max-h-[85dvh] max-sm:w-auto max-sm:max-w-none max-sm:overflow-y-auto max-sm:overscroll-contain max-sm:rounded-b-none max-sm:border-0 max-sm:px-2 max-sm:pt-4 max-sm:pb-5'
          }`}
        >
          {title !== undefined && (
            <p aria-hidden="true" className="line-clamp-2 px-2 pb-2 font-semibold wrap-anywhere text-ink-900 sm:hidden">
              {title}
            </p>
          )}
          {items.map((item) => (
            <MenuButton key={item.label} item={item} onClose={close} />
          ))}
        </div>
      )}
    </div>
  )
}

function MenuButton({ item, onClose }: { item: OptionsMenuItem; onClose: () => void }) {
  const { state, copy } = useCopy()
  const { label, icon, danger = false, disabled = false } = item

  return (
    <>
      {item.group && <hr className="mx-2 my-1 border-ink-200" />}
      <button
        type="button"
        disabled={disabled}
        className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-2 py-2 text-left text-sm font-medium disabled:text-ink-400 disabled:hover:bg-transparent max-sm:text-base sm:min-h-9 sm:py-1.5 ${
          danger ? 'text-red-700 hover:bg-red-50' : 'text-ink-900 hover:bg-ink-50'
        }`}
        onClick={() => {
          if (item.copy !== undefined) {
            copy(item.copy)
            return
          }
          onClose()
          item.onSelect?.()
        }}
      >
        {icon !== undefined && (
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="size-4 shrink-0"
          >
            {icon}
          </svg>
        )}
        <span aria-live={item.copy === undefined ? undefined : 'polite'}>
          {state === 'copied' ? 'Copied' : state === 'failed' ? 'Could not copy' : label}
        </span>
      </button>
    </>
  )
}
