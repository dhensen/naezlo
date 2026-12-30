import { useCallback, useEffect, useId, useRef, useState } from 'react'

import { addSubtask, isUnsaved } from '../items/hooks'
import type { Item } from '../items/hooks'
import type { ItemsContext, Moves, Subtasks } from '../items/rows'
import {
  AddSubtask,
  AssigneeMark,
  CommentCount,
  CompleteAll,
  ConfirmDelete,
  DueDate,
  ItemMenu,
  NotesMark,
  PickUpButton,
  TickBox,
} from './ItemParts'
import { useDroppedOrder, useSortableRow } from './sortable'
import { SortableItems } from './SortableItems'
import { useMediaQuery, WIDER_THAN_A_PHONE } from './useMediaQuery'

interface ItemRowProps {
  item: Item
  context: ItemsContext
  /** Left out where the order cannot be changed, and for a done item, which has no place in it. */
  moves?: Moves
  /** The drag handle's part, inside `SortableItems`. */
  sortable?: ReturnType<typeof useSortableRow>
  /** Left out for a row that is a subtask itself. */
  subtasks?: Subtasks
}

/** An open item that can be dragged to another place, inside `SortableItems`. */
export function SortableItemRow(props: Omit<ItemRowProps, 'sortable'> & { moves: Moves }) {
  const sortable = useSortableRow(props.item.id, props.moves.paused || isUnsaved(props.item))
  return <ItemRow {...props} sortable={sortable} />
}

/**
 * An item in its list, to scan and to tick off: its title, and below it a quiet line with only
 * what is filled in. Pressing it opens the item (`ItemPanel`); everything else that can be done
 * with it is in its "⋯" menu.
 */
export function ItemRow({ item, context, moves, sortable, subtasks }: ItemRowProps) {
  const { assignment, onChange, onOpen, openedId, linkedId } = context
  const linked = item.id === linkedId
  const row = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (linked) {
      row.current?.scrollIntoView({ block: 'center' })
    }
  }, [linked])
  const subtaskItems = subtasks?.items ?? []
  const openSubtasks = subtaskItems.filter((subtask) => subtask.status === 'open')
  const subtasksId = useId()
  // A phone has no room to show the steps of every item; a link to one of them shows it.
  const widerThanAPhone = useMediaQuery(WIDER_THAN_A_PHONE)
  const [unfolded, setUnfolded] = useState<boolean | null>(null)
  const subtasksShown = unfolded ?? (widerThanAPhone || subtaskItems.some((subtask) => subtask.id === linkedId))
  const [addingSubtasks, setAddingSubtasks] = useState(false)
  const [asking, setAsking] = useState<'complete' | 'delete' | null>(null)
  const done = item.status === 'done'
  // Not stored yet, so there is no id to send a change for: its controls wait.
  const waiting = isUnsaved(item)
  const opened = item.id === openedId
  const titleStyle = done ? 'text-ink-500 line-through decoration-ink-300' : 'font-medium text-ink-900'
  // Where assignment is required nobody can tick a free item off: picking it up is the first step.
  const pickUpShown = assignment.required && !done && item.assignee === null && context.canChange
  const quietLine =
    item.assignee !== null ||
    pickUpShown ||
    subtaskItems.length > 0 ||
    item.due_on !== null ||
    item.comment_count > 0 ||
    item.notes !== null

  const dragging = sortable?.dragging ?? false
  // The row is both the target of a link (scrolled to) and, for an open item, a sortable row.
  const sortableRef = sortable?.rowRef
  const rowRef = useCallback(
    (node: HTMLLIElement | null) => {
      row.current = node
      sortableRef?.(node)
    },
    [sortableRef],
  )

  return (
    <li
      ref={rowRef}
      style={sortable?.style}
      aria-busy={waiting || undefined}
      className={`flex flex-col ${dragging ? 'relative z-10 rounded-lg bg-surface shadow-float ring-1 ring-ink-200' : ''}`}
    >
      <div
        className={`reveal-group flex items-start rounded-lg pr-1 ${sortable ? 'pl-0.5' : 'pl-1'} ${
          opened ? 'bg-brand-50' : 'hover:bg-ink-50/60'
        } ${linked ? 'animate-linked' : ''}`}
      >
        {sortable && (
          // Only the handle starts a drag (`touch-none`): a finger anywhere else scrolls the page.
          <button
            type="button"
            {...sortable.handle}
            aria-label={`Move ${item.title}`}
            title="Drag to move"
            className={`-mr-2 flex h-11 w-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-ink-400 hover:text-ink-700 aria-disabled:cursor-default sm:-mr-1 sm:w-7 ${
              dragging ? 'cursor-grabbing text-ink-700' : 'reveal'
            }`}
          >
            <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="size-4">
              <circle cx="6" cy="3.5" r="1.25" />
              <circle cx="10" cy="3.5" r="1.25" />
              <circle cx="6" cy="8" r="1.25" />
              <circle cx="10" cy="8" r="1.25" />
              <circle cx="6" cy="12.5" r="1.25" />
              <circle cx="10" cy="12.5" r="1.25" />
            </svg>
          </button>
        )}
        <TickBox item={item} openSubtasks={openSubtasks} context={context} onAsk={() => setAsking('complete')} />
        <div className="relative min-w-0 flex-1">
          {waiting ? (
            <span data-title className={`block py-2.5 wrap-anywhere ${titleStyle}`}>
              {item.title}
            </span>
          ) : (
            // Its `after` covers the quiet line too: all of it opens the item.
            <button
              type="button"
              aria-label={`Details of ${item.title}`}
              aria-expanded={opened}
              data-item={item.id}
              data-title
              className={`block w-full py-2.5 text-left wrap-anywhere after:absolute after:inset-0 ${titleStyle}`}
              onClick={() => onOpen(item)}
            >
              {item.title}
            </button>
          )}
          {quietLine && (
            <div className="-mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 pb-2.5 text-xs text-ink-600">
              <AssigneeMark item={item} assignment={assignment} />
              {pickUpShown && (
                <span className="-my-1.5 -ml-2">
                  <PickUpButton item={item} context={context} />
                </span>
              )}
              {subtaskItems.length > 0 && (
                <button
                  type="button"
                  aria-label={`Subtasks of ${item.title}: ${subtaskItems.length - openSubtasks.length} of ${subtaskItems.length} done`}
                  aria-expanded={subtasksShown}
                  aria-controls={subtasksId}
                  title={subtasksShown ? 'Hide subtasks' : 'Show subtasks'}
                  className="relative -mx-1.5 -my-2 inline-flex min-h-9 min-w-9 items-center justify-center gap-1 rounded-lg px-1.5 font-medium text-ink-500 tabular-nums hover:bg-ink-100 hover:text-ink-900"
                  onClick={() => setUnfolded(!subtasksShown)}
                >
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className={`size-3.5 transition-transform ${subtasksShown ? 'rotate-90' : ''}`}
                  >
                    <path d="M6 3.5 10.5 8 6 12.5" />
                  </svg>
                  {subtaskItems.length - openSubtasks.length}/{subtaskItems.length}
                </button>
              )}
              {item.due_on !== null && <DueDate dueOn={item.due_on} done={done} />}
              <CommentCount item={item} />
              {item.notes !== null && <NotesMark />}
            </div>
          )}
        </div>
        {waiting ? (
          <span className="w-10 shrink-0 sm:w-9" />
        ) : (
          <ItemMenu
            item={item}
            context={context}
            moves={moves}
            onAddSubtask={
              subtasks !== undefined && context.canChange && !done
                ? () => {
                    setUnfolded(true)
                    setAddingSubtasks(true)
                  }
                : undefined
            }
            hasSubtasks={subtaskItems.length > 0}
            onDelete={() => setAsking('delete')}
          />
        )}
      </div>
      {asking === 'complete' && !done && openSubtasks.length > 0 && (
        <div className="px-3 pb-2 sm:pl-16">
          <CompleteAll item={item} openSubtasks={openSubtasks} context={context} onClose={() => setAsking(null)} />
        </div>
      )}
      {asking === 'delete' && (
        <div className="px-3 pb-2 sm:pl-16">
          <ConfirmDelete
            item={item}
            subtaskCount={subtaskItems.length}
            onDelete={() => onChange({ kind: 'delete', item })}
            onClose={() => setAsking(null)}
          />
        </div>
      )}
      {subtasks !== undefined && subtasksShown && (subtaskItems.length > 0 || (addingSubtasks && !done)) && (
        <div id={subtasksId} className="flex flex-col gap-2 pb-2 pl-3 sm:pl-10">
          {subtaskItems.length > 0 && <SubtaskList item={item} subtasks={subtasks} context={context} />}
          {addingSubtasks && !done && (
            <div className="pr-3">
              <AddSubtask
                item={item}
                onAdd={(title) => onChange(addSubtask(item, title))}
                onClose={() => setAddingSubtasks(false)}
              />
            </div>
          )}
        </div>
      )}
    </li>
  )
}

/** The subtasks of an item in their order; done ones stay in their place. */
export function SubtaskList({ item, subtasks, context }: { item: Item; subtasks: Subtasks; context: ItemsContext }) {
  const [shown, dropped] = useDroppedOrder(subtasks.items)
  const rows = (
    <ul aria-label={`Subtasks of ${item.title}`} className="border-l-2 border-ink-100 pl-1">
      {shown.map((subtask, index) =>
        subtasks.reorderable ? (
          <SortableItemRow
            key={subtask.id}
            item={subtask}
            context={context}
            moves={{
              paused: subtasks.paused,
              index,
              count: shown.length,
            }}
          />
        ) : (
          <ItemRow key={subtask.id} item={subtask} context={context} />
        ),
      )}
    </ul>
  )
  return subtasks.reorderable ? (
    <SortableItems
      items={shown}
      nameOf={(subtask) => subtask.title}
      onMove={(subtask, index) => {
        dropped(subtask, index)
        context.onMove(subtask, index)
      }}
    >
      {rows}
    </SortableItems>
  ) : (
    rows
  )
}
