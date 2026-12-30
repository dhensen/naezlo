import { isUnsaved, sameAssignee } from './hooks'
import type { Assignee, Item, ItemChange } from './hooks'

// What the list's rows and the opened item share: who may do what, and where things go.

/** What is known about assigning items in this list. */
export interface Assignment {
  /** Only the assignee can complete an item. */
  required: boolean
  userId: string
  /** Everyone an item can be given to; empty until it is known. */
  assignees: Assignee[]
  /** The user as an assignee; null when they cannot be one (or it is not known yet). */
  me: Assignee | null
}

/** The field of an opened item that gets the focus ("Assign to…" and "Due date…" in a row's menu). */
export type ItemField = 'assignee' | 'due'

/** The same for every item on the page. */
export interface ItemsContext {
  canChange: boolean
  canComment: boolean
  assignment: Assignment
  onChange: (change: ItemChange) => void
  /** Put an item at this index among the open items, or a subtask among those of its item. */
  onMove: (item: Item, index: number) => void
  /** Open the item: beside the list on a wide screen, over it on a narrow one. */
  onOpen: (item: Item, field?: ItemField) => void
  /** Ask which item this one becomes a subtask of. */
  onChooseParent: (item: Item) => void
  /** Make it a subtask of another item, or an item of its own (null). */
  onSetParent: (item: Item, parent: Item | null) => void
  /** Ask which list this item goes to. */
  onChooseList: (item: Item) => void
  /** The item that is open. */
  openedId: string | null
  /** The item a link led to: its row is scrolled to and lights up once. */
  linkedId: string | null
}

/** The place of an item among the ones it can be moved between; left out where the order
 * cannot be changed. */
export interface Moves {
  /** Nothing moves for now (an item is not stored yet). */
  paused: boolean
  index: number
  count: number
}

/** The subtasks of an item that is not a subtask itself. */
export interface Subtasks {
  items: Item[]
  reorderable: boolean
  paused: boolean
}

export function isMine(item: Item, assignment: Assignment): boolean {
  return item.assignee !== null && sameAssignee(item.assignee, { kind: 'user', id: assignment.userId })
}

/** Whether the user may tick the item off, or open it again: where assignment is required only
 * the assignee completes an item; anyone who may change it reopens it. */
export function canTick(item: Item, { canChange, assignment }: ItemsContext): boolean {
  return canChange && (item.status === 'done' || !assignment.required || isMine(item, assignment))
}

/** Whether "Complete all" can complete these subtasks for the user. */
export function canComplete(subtasks: Item[], assignment: Assignment): boolean {
  return subtasks.every((subtask) => !isUnsaved(subtask) && (!assignment.required || isMine(subtask, assignment)))
}

/** Whether the user can pick the item up: it is open and free, and they can be its assignee. */
export function canPickUp(item: Item, { canChange, assignment }: ItemsContext): boolean {
  return canChange && item.status === 'open' && item.assignee === null && assignment.me !== null && !isUnsaved(item)
}
