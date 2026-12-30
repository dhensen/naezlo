import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode } from 'react'

import { Dialog, DIALOG_CANCEL, DIALOG_INPUT, DIALOG_SUBMIT } from './Dialog'

export interface Choice {
  id: string
  label: string
}

/** Choices under a heading of their own; without one they stand on their own. */
export interface ChoiceGroup {
  id: string
  label?: string
  choices: Choice[]
}

interface ChoiceDialogProps {
  title: string
  /** The name of the search field, such as "List". */
  label: string
  placeholder: string
  groups: ChoiceGroup[]
  /** Instead of the choices: they are not known yet, or there are none. */
  notice?: ReactNode
  /** What choosing this one means, below the choices. */
  children?: ReactNode
  submitLabel: string
  /** Something still has to be known before the choice can be confirmed. */
  waiting?: boolean
  chosenId: string | null
  onChoose: (id: string | null) => void
  onSubmit: (id: string) => void
  onClose: () => void
}

/**
 * A dialog to pick one thing out of many: a search field with the choices below it. A press or
 * Enter picks one, the button (or Enter again) confirms it.
 */
export function ChoiceDialog({
  title,
  label,
  placeholder,
  groups,
  notice,
  children,
  submitLabel,
  waiting = false,
  chosenId,
  onChoose,
  onSubmit,
  onClose,
}: ChoiceDialogProps) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(-1)
  const listId = useId()
  const list = useRef<HTMLDivElement>(null)
  // What had the focus gets it back, when it is still on the page.
  const [before] = useState(() => document.activeElement)
  useEffect(
    () => () => {
      if (before instanceof HTMLElement && before.isConnected) {
        before.focus({ preventScroll: true })
      }
    },
    [before],
  )

  const typed = query.trim().toLowerCase()
  // The name of a group finds everything in it.
  const shown = groups
    .map((group) => ({
      ...group,
      choices: group.label?.toLowerCase().includes(typed)
        ? group.choices
        : group.choices.filter((choice) => choice.label.toLowerCase().includes(typed)),
    }))
    .filter((group) => group.choices.length > 0)
  const ordered = shown.flatMap((group) => group.choices)
  const chosen = ordered.find((choice) => choice.id === chosenId)
  const optionId = (index: number) => `${listId}-${index}`

  useEffect(() => {
    if (active >= 0) {
      list.current?.querySelector('[data-active]')?.scrollIntoView?.({ block: 'nearest' })
    }
  }, [active])

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      const from = active === -1 && step === -1 ? 0 : active
      setActive(ordered.length === 0 ? -1 : (from + step + ordered.length) % ordered.length)
    } else if (event.key === 'Enter') {
      // Picks it (the first match when none was pointed at); the next Enter confirms.
      const index = active === -1 && typed !== '' ? 0 : active
      const choice = ordered.at(index)
      if (index >= 0 && choice !== undefined && choice.id !== chosenId) {
        event.preventDefault()
        setActive(index)
        onChoose(choice.id)
      }
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (chosen !== undefined && !waiting) {
      onSubmit(chosen.id)
    }
  }

  return (
    <Dialog title={title} onClose={onClose}>
      <form onSubmit={submit} className="mt-4 flex flex-col gap-3">
        {notice ?? (
          <>
            <input
              type="text"
              role="combobox"
              aria-label={label}
              aria-expanded={ordered.length > 0}
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={active >= 0 ? optionId(active) : undefined}
              autoFocus
              autoComplete="off"
              placeholder={placeholder}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value)
                setActive(-1)
                // What is confirmed is always on the screen.
                onChoose(null)
              }}
              onKeyDown={onKeyDown}
              className={DIALOG_INPUT}
            />
            {ordered.length === 0 && (
              <p role="note" className="text-sm text-ink-600">
                Nothing matches “{query.trim()}”.
              </p>
            )}
            <div
              ref={list}
              id={listId}
              role="listbox"
              aria-label={label}
              className={`max-h-64 overflow-y-auto overscroll-contain rounded-lg border border-ink-200 p-1 ${ordered.length === 0 ? 'hidden' : ''}`}
            >
              {shown.map((group) => (
                <div key={group.id} role="group" aria-label={group.label}>
                  {group.label !== undefined && (
                    <p aria-hidden="true" className="px-2 pt-2 pb-1 text-xs font-medium wrap-anywhere text-ink-500">
                      {group.label}
                    </p>
                  )}
                  {group.choices.map((choice) => {
                    const index = ordered.indexOf(choice)
                    const picked = choice.id === chosenId
                    return (
                      <div
                        key={choice.id}
                        id={optionId(index)}
                        role="option"
                        aria-selected={picked}
                        data-active={index === active || undefined}
                        // Keeps the focus in the field.
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => {
                          setActive(index)
                          onChoose(choice.id)
                        }}
                        className={`flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm text-ink-900 ${
                          picked ? 'bg-brand-50 font-medium' : index === active ? 'bg-ink-100' : 'hover:bg-ink-50'
                        }`}
                      >
                        <span className="min-w-0 flex-1 wrap-anywhere">{choice.label}</span>
                        {picked && (
                          <svg
                            viewBox="0 0 16 16"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                            className="size-4 shrink-0 text-brand-700"
                          >
                            <path d="m3 8.5 3.5 3.5L13 4.5" />
                          </svg>
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          </>
        )}
        {children}
        <div className="flex justify-end gap-2">
          <button type="button" autoFocus={notice !== undefined} className={DIALOG_CANCEL} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={chosen === undefined || waiting} className={DIALOG_SUBMIT}>
            {submitLabel}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
