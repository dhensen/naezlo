import { useEffect, useRef } from 'react'
import { Link } from 'react-router'

import { useItemLocation } from '../items/hooks'
import { linkedItemPath } from '../items/links'

const NOTE = 'rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 text-sm text-ink-700'
const LINK = 'font-medium text-brand-700 underline decoration-brand-200 underline-offset-4 hover:decoration-brand-500'

interface MovedAwayProps {
  title: string
  listName: string
  /** The item in the list it went to. */
  path: string
  onDismiss: () => void
}

/** What the user just moved to another list, with the way to it. */
export function MovedAway({ title, listName, path, onDismiss }: MovedAwayProps) {
  // The item left the page, and with it the button that had the keyboard focus.
  const link = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    if (document.activeElement === null || document.activeElement === document.body) {
      link.current?.focus({ preventScroll: true })
    }
  }, [path])

  return (
    <div role="note" className={`flex items-center justify-between gap-3 ${NOTE}`}>
      <p className="min-w-0 wrap-anywhere">
        Moved “{title}” to{' '}
        <Link ref={link} to={path} className={LINK}>
          {listName}
        </Link>
        .
      </p>
      <button
        type="button"
        className="-my-1 min-h-9 shrink-0 rounded-lg px-2 font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900"
        onClick={onDismiss}
      >
        Dismiss
      </button>
    </div>
  )
}

/**
 * The item in the address is not in this list: it was moved away (by someone else, or in
 * another tab) or deleted. Says where it is now, when the user can see that list.
 */
export function ItemNotHere({ itemId, listId }: { itemId: string; listId: string }) {
  const location = useItemLocation(itemId)
  if (location.isPending || location.data?.list_id === listId) {
    // Not known yet, or it is here and the items are still being fetched.
    return null
  }
  return (
    <p role="note" className={NOTE}>
      {location.data === undefined ? (
        'That item is not in this list any more.'
      ) : (
        <>
          That item is in another list now.{' '}
          <Link to={linkedItemPath(location.data.organization_slug, location.data.list_id, itemId)} className={LINK}>
            Open it there
          </Link>
        </>
      )}
    </p>
  )
}
