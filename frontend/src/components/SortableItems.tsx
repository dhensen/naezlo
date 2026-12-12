import { useRef } from 'react'
import type { ReactNode } from 'react'

import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core'
import type { Announcements, DragEndEvent, ScreenReaderInstructions, UniqueIdentifier } from '@dnd-kit/core'
import { restrictToParentElement, restrictToVerticalAxis } from '@dnd-kit/modifiers'
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable'

const INSTRUCTIONS: ScreenReaderInstructions = {
  draggable:
    'To move this item, press Space, then the up and down arrow keys. ' +
    'Press Space again to put it there, or Escape to leave it where it was.',
}

interface SortableItemsProps<T> {
  /** In the order shown; each one is a row that `useSortableRow` makes draggable. */
  items: T[]
  /** How the announcements for a screen reader name an item. */
  nameOf: (item: T) => string
  /** Dropped at `index` (0 is the top) of `items`; only called when that is another place. */
  onMove: (item: T, index: number) => void
  /** The rows (`useDroppedOrder` keeps them in the dropped order until the change is shown). */
  children: ReactNode
}

/**
 * Rows that are put in another order by dragging their handle: with the mouse, with a finger
 * (on the handle, so touching anything else still scrolls the page) or with the keyboard
 * (Space on the handle, the arrow keys, Space). One `onMove` per drop.
 */
export function SortableItems<T extends { id: string }>({ items, nameOf, onMove, children }: SortableItemsProps<T>) {
  const sensors = useSensors(
    // A few pixels before a drag starts, so a press on the handle stays a press.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const ids = items.map((item) => item.id)
  const byId = (id: UniqueIdentifier) => items.find((item) => item.id === id)
  const place = (id: UniqueIdentifier) => `${ids.indexOf(String(id)) + 1} of ${ids.length}`
  const name = (id: UniqueIdentifier) => {
    const item = byId(id)
    return item === undefined ? 'The item' : nameOf(item)
  }
  // Where the dragged item was last said to be: a drag starts over its own place, which
  // needs no word after "Picked up".
  const lastOver = useRef<UniqueIdentifier | null>(null)
  const announcements: Announcements = {
    onDragStart: ({ active }) => {
      lastOver.current = active.id
      return `Picked up ${name(active.id)}. It is item ${place(active.id)}.`
    },
    onDragOver: ({ active, over }) => {
      if (over === null || over.id === lastOver.current) {
        return undefined
      }
      lastOver.current = over.id
      return `${name(active.id)} is now at place ${place(over.id)}.`
    },
    onDragEnd: ({ active, over }) =>
      over === null || over.id === active.id
        ? `${name(active.id)} stays at place ${place(active.id)}.`
        : `${name(active.id)} was put at place ${place(over.id)}.`,
    onDragCancel: ({ active }) => `Moving cancelled. ${name(active.id)} stays at place ${place(active.id)}.`,
  }

  function drop({ active, over }: DragEndEvent) {
    const item = byId(active.id)
    if (over === null || item === undefined) {
      return
    }
    const from = ids.indexOf(String(active.id))
    const to = ids.indexOf(String(over.id))
    if (from === -1 || to === -1 || from === to) {
      return
    }
    onMove(item, to)
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[restrictToVerticalAxis, restrictToParentElement]}
      accessibility={{ announcements, screenReaderInstructions: INSTRUCTIONS }}
      onDragEnd={drop}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  )
}
