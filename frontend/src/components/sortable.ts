import { useState } from 'react'

import { arrayMove, useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'

/**
 * One row of `SortableItems`: `rowRef` and `style` go on the row, `handle` (spread) on its
 * drag handle, which must be a button with a name of its own.
 */
export function useSortableRow(id: string, disabled: boolean) {
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id,
    disabled,
    attributes: { roleDescription: 'draggable' },
  })
  return {
    rowRef: setNodeRef,
    style: { transform: CSS.Translate.toString(transform), transition },
    dragging: isDragging,
    handle: { ref: setActivatorNodeRef, ...attributes, ...listeners },
  }
}

/**
 * The rows in the order of the last drop until `items` change: the change that the drop
 * causes is applied a moment later, and the row should not jump back for a frame in between.
 * Gives the rows to show and the function to call on a drop.
 */
export function useDroppedOrder<T extends { id: string }>(items: T[]) {
  const order = items.map((item) => item.id).join(' ')
  const [dropped, setDropped] = useState<{ from: string; items: T[] } | null>(null)
  const [seenOrder, setSeenOrder] = useState(order)
  // Any change of the order (the drop's, or one undoing it) ends the dropped one.
  if (order !== seenOrder) {
    setSeenOrder(order)
    setDropped(null)
  }
  const shown = dropped !== null && dropped.from === order ? dropped.items : items
  function drop(item: T, index: number) {
    const from = items.findIndex((candidate) => candidate.id === item.id)
    setDropped({ from: order, items: arrayMove(items, from, index) })
  }
  return [shown, drop] as const
}
