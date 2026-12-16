import type { Ref } from 'react'

import type { Item } from '../items/hooks'
import { Avatar } from './Avatar'

interface FocusItemProps {
  item: Item
  /** The title of the item this one is a subtask of. */
  partOf?: string
  /** The title, which gets the keyboard focus when the previous item was done or put off. */
  titleRef?: Ref<HTMLHeadingElement>
  /** Open items that wait behind this one. */
  waiting: number
  /** Left out when the user may not complete the item (a reader, or someone else's item). */
  onDone?: () => void
  /** Given when the item must be picked up before it can be completed. */
  onPickUp?: () => void
  /** Left out when there is no other item to go to. */
  onSkip?: () => void
}

const BIG_BUTTON = 'inline-flex min-h-12 items-center justify-center gap-2 rounded-xl px-6 text-base font-semibold'

/**
 * The one item to do now, large and alone: the focus display of a list. Everything else of
 * the list waits behind "Show all items" on the page.
 */
export function FocusItem({ item, partOf, titleRef, waiting, onDone, onPickUp, onSkip }: FocusItemProps) {
  return (
    <section
      aria-label="Now"
      className="flex flex-col items-center gap-5 rounded-2xl border border-ink-200 bg-surface px-5 py-10 text-center shadow-card sm:px-10 sm:py-14"
    >
      <p className="rounded-full bg-brand-50 px-3 py-1 text-sm font-semibold text-brand-700">Now</p>
      <h2 ref={titleRef} tabIndex={-1} data-title className="max-w-prose outline-none text-2xl font-semibold tracking-tight wrap-anywhere sm:text-3xl">
        {item.title}
      </h2>
      {partOf !== undefined && <p className="-mt-3 max-w-prose text-sm text-ink-600 wrap-anywhere">Part of {partOf}</p>}
      {item.notes !== null && (
        <p className="max-w-prose whitespace-pre-line text-ink-600 wrap-anywhere">{item.notes}</p>
      )}
      {item.assignee !== null && (
        <p className="flex items-center gap-1.5 text-sm text-ink-600">
          <Avatar name={item.assignee.name} kind={item.assignee.kind} className="size-5" />
          Assigned to {item.assignee.name}
          {item.assignee.kind === 'agent' && ' (agent)'}
        </p>
      )}
      {(onDone || onPickUp || onSkip) && (
        <div className="mt-2 flex flex-col items-stretch gap-2 self-stretch sm:flex-row sm:items-center sm:justify-center sm:self-auto">
          {onDone && (
            <button
              type="button"
              aria-label={`Done: ${item.title}`}
              className={`${BIG_BUTTON} bg-done text-on-fill shadow-card hover:bg-done-hover`}
              onClick={onDone}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.25"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
                className="size-5"
              >
                <path d="m3 8.5 3.5 3.5L13 4.5" />
              </svg>
              Done
            </button>
          )}
          {onPickUp && (
            <button
              type="button"
              aria-label={`Pick up ${item.title}`}
              className={`${BIG_BUTTON} bg-primary text-on-fill shadow-card hover:bg-primary-hover`}
              onClick={onPickUp}
            >
              Pick up
            </button>
          )}
          {onSkip && (
            <button type="button" className={`${BIG_BUTTON} text-ink-600 hover:bg-ink-100 hover:text-ink-900`} onClick={onSkip}>
              Not now
            </button>
          )}
        </div>
      )}
      <p className="text-sm text-ink-500">
        {waiting === 0 ? 'This is the last one.' : waiting === 1 ? '1 more after this.' : `${waiting} more after this.`}
      </p>
    </section>
  )
}
