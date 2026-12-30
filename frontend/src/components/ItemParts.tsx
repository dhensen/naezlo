import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'

import { dueLabel, formatDueDate } from '../items/due'
import { isUnsaved, sameAssignee } from '../items/hooks'
import type { Assignee, Item } from '../items/hooks'
import { agentPrompt } from '../items/links'
import { canComplete, canPickUp, canTick, isMine } from '../items/rows'
import type { Assignment, ItemsContext, Moves } from '../items/rows'
import { useItemUrl } from '../items/useItemUrl'
import { Avatar } from './Avatar'
import { OptionsMenu } from './OptionsMenu'
import type { OptionsMenuItem } from './OptionsMenu'
import { useFlushOnUnmount } from './useFlushOnUnmount'

// The pieces that an item's row and the opened item share.

/** Anything pressed is at least 36px in both directions at phone width. */
const TEXT_BUTTON =
  'inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg px-2 py-1 text-sm font-medium sm:min-h-0 sm:min-w-0'
const QUIET_BUTTON = `${TEXT_BUTTON} text-ink-600 hover:bg-ink-100 hover:text-ink-900`
const DANGER_BUTTON = `${TEXT_BUTTON} text-red-700 hover:bg-red-50 disabled:text-red-300`

interface TickBoxProps {
  item: Item
  openSubtasks: Item[]
  context: ItemsContext
  /** Ticking an item with open subtasks asks first: it can only be done when they are. */
  onAsk: () => void
}

/** The tick box of an item, or a mark that says open or done when the user may not tick it. */
export function TickBox({ item, openSubtasks, context, onAsk }: TickBoxProps) {
  const done = item.status === 'done'
  if (!canTick(item, context)) {
    return (
      <span className={`flex h-11 w-10 shrink-0 items-center justify-center ${done ? 'text-mint-600' : 'text-ink-400'}`}>
        <span aria-hidden="true">{done ? '✓' : '○'}</span>
        <span className="sr-only">{done ? 'Done:' : 'Open:'}</span>
      </span>
    )
  }
  return (
    // The label is the part that is pressed: much larger than the box.
    <label className="flex h-11 w-10 shrink-0 cursor-pointer items-center justify-center">
      <input
        type="checkbox"
        aria-label={`Mark ${item.title} as done`}
        checked={done}
        disabled={isUnsaved(item)}
        onChange={() => {
          if (!done && openSubtasks.length > 0) {
            onAsk()
          } else {
            context.onChange({ kind: 'update', item, patch: { status: done ? 'open' : 'done' } })
          }
        }}
        className="tick size-5"
      />
    </label>
  )
}

interface CompleteAllProps {
  item: Item
  openSubtasks: Item[]
  context: ItemsContext
  onClose: () => void
}

/** "2 subtasks are still open": complete them along with the item, or leave it. */
export function CompleteAll({ item, openSubtasks, context, onClose }: CompleteAllProps) {
  const allowed = canComplete(openSubtasks, context.assignment)
  return (
    <div
      role="group"
      aria-label={`Complete ${item.title}`}
      className="flex flex-wrap items-center gap-1"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <p className="mr-1 text-sm text-ink-700">
        {openSubtasks.length === 1 ? '1 subtask is still open.' : `${openSubtasks.length} subtasks are still open.`}
        {!allowed && ' Complete them first.'}
      </p>
      {allowed && (
        <button
          type="button"
          autoFocus
          className={`${TEXT_BUTTON} text-mint-700 hover:bg-mint-50`}
          onClick={() => {
            onClose()
            // One after another, the item last: the server takes them in this order.
            for (const each of [...openSubtasks, item]) {
              context.onChange({ kind: 'update', item: each, patch: { status: 'done' } })
            }
          }}
        >
          Complete all
        </button>
      )}
      <button type="button" className={QUIET_BUTTON} onClick={onClose}>
        {allowed ? 'Cancel' : 'Close'}
      </button>
    </div>
  )
}

interface ConfirmDeleteProps {
  item: Item
  subtaskCount: number
  onDelete: () => void
  onClose: () => void
}

/** Asks before an item is deleted, with its subtasks. */
export function ConfirmDelete({ item, subtaskCount, onDelete, onClose }: ConfirmDeleteProps) {
  return (
    <div
      role="group"
      aria-label={`Delete ${item.title}`}
      className="flex flex-wrap items-center gap-1"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          onClose()
        }
      }}
    >
      <p className="mr-1 text-sm text-ink-700">Delete this item?</p>
      <button type="button" autoFocus className={DANGER_BUTTON} onClick={onDelete}>
        Yes, delete
        {subtaskCount > 0 && ` with ${subtaskCount === 1 ? '1 subtask' : `${subtaskCount} subtasks`}`}
      </button>
      <button type="button" className={QUIET_BUTTON} onClick={onClose}>
        Cancel
      </button>
    </div>
  )
}

interface ItemMenuProps {
  item: Item
  context: ItemsContext
  moves?: Moves
  /** In an opened item: what it shows itself ("Copy for agent", the fields) is not in its menu. */
  opened?: boolean
  onAddSubtask?: () => void
  /** An item with subtasks cannot become a subtask itself. */
  hasSubtasks: boolean
  /** Asks first (`ConfirmDelete`). */
  onDelete: () => void
}

/** The "⋯" of an item: everything that can be done with it besides ticking and opening it. */
export function ItemMenu({ item, context, moves, opened = false, onAddSubtask, hasSubtasks, onDelete }: ItemMenuProps) {
  const url = useItemUrl(item)
  const { canChange, assignment, onChange, onMove, onOpen, onChooseParent, onSetParent, onChooseList } = context
  const items: OptionsMenuItem[] = []
  /** The first item of a group gets the line above it. */
  const group = (...entries: (OptionsMenuItem | false)[]) => {
    const shown = entries.filter((entry) => entry !== false)
    items.push(...shown.map((entry, index) => ({ ...entry, group: index === 0 && items.length > 0 })))
  }

  if (!opened) {
    group(
      canPickUp(item, context) && {
        label: 'Pick up',
        icon: <path d="m3 8.5 3.5 3.5L13 4.5" />,
        onSelect: () => onChange({ kind: 'assign', item, assignee: assignment.me }),
      },
      canChange && {
        label: 'Assign to…',
        icon: <path d="M8 8a2.75 2.75 0 1 0 0-5.5A2.75 2.75 0 0 0 8 8ZM2.75 13.5c.5-2.3 2.6-3.5 5.25-3.5s4.75 1.2 5.25 3.5" />,
        onSelect: () => onOpen(item, 'assignee'),
      },
      canChange && {
        label: 'Due date…',
        icon: <path d="M3.5 3.5h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1ZM2.5 6.5h11M5.5 2v3M10.5 2v3" />,
        onSelect: () => onOpen(item, 'due'),
      },
      onAddSubtask !== undefined && {
        label: 'Add a subtask',
        icon: <path d="M3 3v6a1 1 0 0 0 1 1h3M11.5 7v6M8.5 10h6" />,
        onSelect: onAddSubtask,
      },
    )
  }
  group(
    !opened && {
      label: 'Copy for agent',
      icon: <path d="M4 5.5h8a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1ZM8 5.5V3M6 8.5v1M10 8.5v1" />,
      copy: agentPrompt(item, url),
    },
    {
      label: 'Copy link',
      icon: <path d="m6.5 9.5 3-3M7 4.5l1.2-1.2a2.7 2.7 0 0 1 3.9 3.9L10.9 8.4M9 11.5l-1.2 1.2a2.7 2.7 0 0 1-3.9-3.9l1.2-1.2" />,
      copy: url,
    },
  )
  group(
    moves !== undefined && {
      label: 'Move to top',
      icon: <path d="M3 2.5h10M8 14V6M4 9.5 8 5.5l4 4" />,
      disabled: moves.paused || moves.index === 0,
      onSelect: () => onMove(item, 0),
    },
    moves !== undefined && {
      label: 'Move to bottom',
      icon: <path d="M3 13.5h10M8 2v8M4 6.5l4 4 4-4" />,
      disabled: moves.paused || moves.index === moves.count - 1,
      onSelect: () => onMove(item, moves.count - 1),
    },
    canChange && !hasSubtasks && {
      label: item.parent_id === null ? 'Make a subtask of…' : 'Move to another item…',
      icon: <path d="M3 2.5v6a1 1 0 0 0 1 1h8.5M9.5 6.5l3 3-3 3" />,
      onSelect: () => onChooseParent(item),
    },
    canChange && item.parent_id !== null && {
      label: 'Make it an item of its own',
      icon: <path d="M13 13.5v-6a1 1 0 0 0-1-1H3.5M6.5 3.5l-3 3 3 3" />,
      onSelect: () => onSetParent(item, null),
    },
    canChange && {
      label: 'Move to another list…',
      icon: <path d="M8 3.5H3.5a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1H8M6.5 8H14M11 5l3 3-3 3" />,
      onSelect: () => onChooseList(item),
    },
  )
  if (canChange) {
    group({
      label: 'Delete',
      icon: <path d="M3 4.5h10M6.5 4.5v-1a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1v1M4.5 4.5l.5 8a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1l.5-8M6.75 7v4M9.25 7v4" />,
      danger: true,
      onSelect: onDelete,
    })
  }

  return <OptionsMenu label={`More actions for ${item.title}`} title={item.title} items={items} />
}

function assigneeValue(assignee: Pick<Assignee, 'kind' | 'id'>): string {
  return `${assignee.kind}:${assignee.id}`
}

/** Who works on the opened item, as a select, with "Pick up" for a free one. */
export function AssigneeControl({ item, context }: { item: Item; context: ItemsContext }) {
  const { assignment, onChange } = context
  const { assignees, me } = assignment
  const mine = isMine(item, assignment)
  // The current assignee is always a choice, also before the others are known.
  const current = item.assignee
  const choices =
    current === null || assignees.some((assignee) => sameAssignee(assignee, current)) ? assignees : [current, ...assignees]

  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      {current !== null && <Avatar name={current.name} kind={current.kind} className="size-6" />}
      <select
        aria-label={`Assignee of ${item.title}`}
        value={current === null ? '' : assigneeValue(current)}
        onChange={(event) =>
          onChange({
            kind: 'assign',
            item,
            assignee: choices.find((assignee) => assigneeValue(assignee) === event.target.value) ?? null,
          })
        }
        className={`select h-9 max-w-fit min-w-0 truncate rounded-lg border pl-2.5 text-sm font-medium focus:border-brand-500 focus:ring-3 focus:ring-brand-500/15 focus:outline-none ${
          mine
            ? 'border-mint-200 bg-mint-50 text-mint-900'
            : current === null
              ? 'border-ink-300 bg-transparent text-ink-600 hover:border-ink-400'
              : current.kind === 'agent'
                ? 'border-agent-200 bg-agent-50 text-agent-800'
                : 'border-ink-300 bg-transparent text-ink-800'
        }`}
      >
        <option value="">Unassigned</option>
        {choices.map((assignee) => (
          <option key={assigneeValue(assignee)} value={assigneeValue(assignee)}>
            {assignee.name}
            {assignee.kind === 'agent' ? ' (agent)' : me !== null && sameAssignee(assignee, me) ? ' (you)' : ''}
          </option>
        ))}
      </select>
      <PickUpButton item={item} context={context} />
    </span>
  )
}

/** Makes the user the assignee of a free item; nothing when they cannot be. */
export function PickUpButton({ item, context }: { item: Item; context: ItemsContext }) {
  return canPickUp(item, context) ? (
    <button
      type="button"
      aria-label={`Pick up ${item.title}`}
      className="relative min-h-9 shrink-0 rounded-lg px-2 text-sm font-semibold text-brand-700 hover:bg-brand-50"
      onClick={() => context.onChange({ kind: 'assign', item, assignee: context.assignment.me })}
    >
      Pick up
    </button>
  ) : null
}

/** Who works on the item, in a row: quiet, and only when there is someone. */
export function AssigneeMark({ item, assignment }: { item: Item; assignment: Assignment }) {
  if (item.assignee === null) {
    return null
  }
  const { name, kind } = item.assignee
  const mine = isMine(item, assignment)
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 ${mine ? 'font-medium text-mint-700' : ''}`}>
      <Avatar name={name} kind={kind} className="size-5" />
      <span className="min-w-0 wrap-anywhere">
        <span className="sr-only">Assigned to </span>
        {mine ? 'You' : name}
        {kind === 'agent' && <span className="sr-only"> (agent)</span>}
      </span>
    </span>
  )
}

/** The day the item is due, short ("Tomorrow", "Mon", "15 Dec"); red once an open item is overdue. */
export function DueDate({ dueOn, done }: { dueOn: string; done: boolean }) {
  const label = dueLabel(dueOn, { done })
  return (
    <span
      role="img"
      aria-label={label.name}
      title={`${label.name} (${formatDueDate(dueOn)})`}
      className={`inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap tabular-nums ${
        label.overdue ? 'text-red-700' : 'text-ink-500'
      }`}
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="size-3.5"
      >
        <path d="M3.5 3.5h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1ZM2.5 6.5h11M5.5 2v3M10.5 2v3" />
      </svg>
      {label.text}
    </span>
  )
}

/** How many comments the item has; nothing without any. */
export function CommentCount({ item }: { item: Item }) {
  const { comment_count: count } = item
  if (count === 0) {
    return null
  }
  const name = count === 1 ? '1 comment' : `${count} comments`
  return (
    <span role="img" aria-label={name} className="inline-flex items-center gap-1 text-xs font-medium text-ink-500 tabular-nums">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
        aria-hidden="true"
        className="size-3.5"
      >
        <path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z" />
      </svg>
      {count}
    </span>
  )
}

/** Says that the item has notes; they are read in the opened item. */
export function NotesMark() {
  return (
    <span role="img" aria-label="Has notes" className="inline-flex items-center text-ink-500">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        aria-hidden="true"
        className="size-3.5"
      >
        <path d="M3 4.5h10M3 8h10M3 11.5h6" />
      </svg>
    </span>
  )
}

interface EditableTitleProps {
  item: Item
  className: string
  onSave: (title: string) => void
}

/**
 * The title as a button that turns into a text field. Enter or leaving the field saves,
 * Escape keeps the old title; an empty title is not saved.
 */
export function EditableTitle({ item, className, onSave }: EditableTitleProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const cancelled = useRef(false)
  // Finished with the keyboard: the focus goes back to the title instead of getting lost.
  const refocus = useRef(false)

  useEffect(() => {
    if (draft === null && refocus.current) {
      refocus.current = false
      button.current?.focus()
    }
  }, [draft])

  useFlushOnUnmount(() => {
    if (draft !== null) {
      finish()
    }
  })

  function finish() {
    const title = (draft ?? '').trim()
    if (!cancelled.current && title !== '' && title !== item.title) {
      onSave(title)
    }
    cancelled.current = false
    setDraft(null)
  }

  if (draft === null) {
    return (
      <button
        ref={button}
        type="button"
        aria-label={`Edit title of ${item.title}`}
        title="Edit title"
        data-title
        className={`min-h-9 rounded-lg px-1 py-0.5 text-left wrap-anywhere hover:bg-ink-100 sm:min-h-0 ${className}`}
        onClick={() => setDraft(item.title)}
      >
        {item.title}
      </button>
    )
  }

  return (
    <input
      type="text"
      aria-label="Title"
      autoFocus
      maxLength={500}
      autoComplete="off"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === 'Escape') {
          // Handled here: the key must not reach the button that gets the focus next.
          event.preventDefault()
          cancelled.current = event.key === 'Escape'
          refocus.current = true
          event.currentTarget.blur()
        }
      }}
      data-title
      className="w-full rounded-lg border border-ink-300 bg-surface px-1 py-0.5 text-ink-900 focus:border-brand-500 focus:ring-3 focus:ring-brand-500/15 focus:outline-none"
    />
  )
}

/** The field to add subtasks one after another; Escape or "Close" ends it. */
export function AddSubtask({ item, onAdd, onClose }: { item: Item; onAdd: (title: string) => void; onClose: () => void }) {
  const [title, setTitle] = useState('')
  const input = useRef<HTMLInputElement>(null)

  function add(event: FormEvent) {
    event.preventDefault()
    if (title.trim() !== '') {
      onAdd(title)
      setTitle('')
    }
    input.current?.focus()
  }

  return (
    <form onSubmit={add} className="flex flex-wrap gap-2">
      <input
        ref={input}
        type="text"
        aria-label={`New subtask of ${item.title}`}
        placeholder="Add a subtask…"
        autoFocus
        maxLength={500}
        autoComplete="off"
        enterKeyHint="done"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          }
        }}
        className="min-w-0 flex-1 rounded-lg border border-ink-300 bg-surface px-3 py-1 text-sm text-ink-900 placeholder:text-ink-400 focus:border-brand-500 focus:ring-3 focus:ring-brand-500/15 focus:outline-none"
      />
      <button
        type="submit"
        className="min-h-9 rounded-lg bg-primary px-3 py-1 text-sm font-medium text-on-fill hover:bg-primary-hover"
      >
        Add
      </button>
      <button type="button" className={QUIET_BUTTON} onClick={onClose}>
        Close
      </button>
    </form>
  )
}
