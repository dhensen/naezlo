import type { Schemas } from '../api/client'

/** Where a new item of a list goes: after the last one, or before the first one. */
export type NewItemsAt = Schemas['NewItemsAt']

/** The choices in the order a select offers them, with the words for each. */
export const NEW_ITEMS_AT: readonly { value: NewItemsAt; label: string }[] = [
  { value: 'bottom', label: 'At the bottom' },
  { value: 'top', label: 'At the top' },
]

export function newItemsAtLabel(value: NewItemsAt): string {
  return NEW_ITEMS_AT.find((choice) => choice.value === value)?.label ?? value
}
