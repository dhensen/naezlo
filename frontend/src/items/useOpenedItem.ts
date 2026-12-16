import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

import type { Item } from './hooks'
import { LINKED_ITEM_PARAM } from './links'
import type { ItemField } from './rows'

/** What an entry of the browser's history says about the item it shows. */
interface OpenedState {
  /** Opened on this page, not by a link from elsewhere. */
  pressed: true
  /** The entry before it is the list: closing goes back to it. */
  overList: boolean
  field: ItemField | null
}

/**
 * The opened item of a list lives in the address (`?item=<id>`), so a link opens it and the
 * browser's "back" closes it. Another item that is opened takes the place of the first one:
 * "back" always leads to the list.
 */
export function useOpenedItem() {
  const location = useLocation()
  const navigate = useNavigate()
  const inAddress = new URLSearchParams(location.search).get(LINKED_ITEM_PARAM)
  const state = location.state as OpenedState | null
  const pressed = state?.pressed === true
  // Going back takes a moment: the entry that is being left counts as closed at once (and a
  // second press on "close" does not go back twice).
  const [left, setLeft] = useState<string | null>(null)
  if (left !== null && left !== location.key) {
    setLeft(null)
  }
  const openedId = left === location.key ? null : inAddress

  function close() {
    if (openedId === null) {
      return
    }
    if (pressed && state.overList) {
      setLeft(location.key)
      void navigate(-1)
    } else {
      void navigate({ search: '' }, { replace: true })
    }
  }

  function open(item: Item, field: ItemField | null = null) {
    if (item.id === openedId && field === null) {
      close()
      return
    }
    const replace = openedId !== null
    const next: OpenedState = { pressed: true, overList: replace ? pressed && state.overList : true, field }
    void navigate({ search: `?${LINKED_ITEM_PARAM}=${item.id}` }, { replace, state: next })
  }

  return {
    openedId,
    /** The item a link led here for; null for one that was opened on this page. */
    linkedId: pressed ? null : openedId,
    /** The field to go to, and a key that changes every time an item is opened. */
    focus: { key: location.key, field: pressed ? state.field : null },
    open,
    close,
  }
}

export type OpenedItem = ReturnType<typeof useOpenedItem>
