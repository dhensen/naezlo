import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'

import { addSubtask } from '../items/hooks'
import type { Item } from '../items/hooks'
import { agentPrompt } from '../items/links'
import type { ItemField, ItemsContext, Moves, Subtasks } from '../items/rows'
import { useItemUrl } from '../items/useItemUrl'
import { Avatar } from './Avatar'
import { CopyButton } from './CopyButton'
import { ItemCommentForm, ItemComments, ItemDueDate, ItemNotes, ItemRecord } from './ItemDetails'
import { AddSubtask, AssigneeControl, CompleteAll, ConfirmDelete, EditableTitle, ItemMenu, TickBox } from './ItemParts'
import { SubtaskList } from './ItemRow'
import { BESIDE_THE_LIST, useMediaQuery } from './useMediaQuery'

interface ItemPanelProps {
  item: Item
  /** The item this one is a subtask of. */
  parent?: Item
  /** Left out for a subtask. */
  subtasks?: Subtasks
  moves?: Moves
  context: ItemsContext
  listName: string
  /** A change that failed: the list, which shows it otherwise, can be behind this. */
  error: ReactNode
  /** The field that gets the focus; `key` changes with every time the item is opened. */
  focus: { key: string; field: ItemField | null }
  /** Comments that were not sent yet, by item, so looking at another item does not lose one. */
  drafts: Map<string, string>
  onClose: () => void
}

const FIELD_ROW = 'flex min-h-11 items-center gap-3'
const FIELD_LABEL = 'w-18 shrink-0 text-sm text-ink-500'
const HEADING = 'text-sm font-semibold text-ink-800'

/**
 * The opened item, to work on it: beside its list on a wide screen, over the whole page on a
 * narrower one and on a phone. From top to bottom: who and when, the notes, the subtasks, the
 * comments, and folded away who added it and the agent session. The field for a comment stays
 * at the bottom. Everything in it is saved when a field is left; there is no "Save".
 */
export function ItemPanel({
  item,
  parent,
  subtasks,
  moves,
  context,
  listName,
  error,
  focus,
  drafts,
  onClose,
}: ItemPanelProps) {
  const { canChange, canComment, onChange, onOpen } = context
  const beside = useMediaQuery(BESIDE_THE_LIST)
  const url = useItemUrl(item)
  const [addingSubtasks, setAddingSubtasks] = useState(false)
  const [asking, setAsking] = useState<'complete' | 'delete' | null>(null)
  const panel = useRef<HTMLElement>(null)
  const commentsEnd = useRef<HTMLDivElement>(null)
  const done = item.status === 'done'
  const subtaskItems = subtasks?.items ?? []
  const openSubtasks = subtaskItems.filter((subtask) => subtask.status === 'open')

  // The keyboard (and a screen reader) goes to the item that was opened, or to the asked field.
  useEffect(() => {
    const field =
      focus.field === null ? null : panel.current?.querySelector<HTMLElement>(`[data-field="${focus.field}"] :is(select, input)`)
    ;(field ?? panel.current)?.focus({ preventScroll: true })
  }, [focus.key, focus.field])

  // Over the page: what is behind it does not scroll along.
  useEffect(() => {
    document.body.classList.add('max-xl:overflow-hidden')
    return () => document.body.classList.remove('max-xl:overflow-hidden')
  }, [])

  return (
    <section
      ref={panel}
      role="dialog"
      aria-modal={beside ? undefined : true}
      aria-label={`Details of ${item.title}`}
      tabIndex={-1}
      className="fixed inset-0 z-30 flex flex-col bg-surface outline-none xl:top-14 xl:left-auto xl:z-10 xl:w-[26rem] xl:border-l xl:border-ink-200"
      onKeyDown={(event) => {
        // A field that uses Escape itself says so (`preventDefault`); for a subtask that is
        // being moved with the keyboard it ends the move.
        const moving = event.target instanceof Element && event.target.getAttribute('aria-pressed') === 'true'
        if (event.key === 'Escape' && !event.defaultPrevented && !moving) {
          onClose()
        }
      }}
    >
      <header className="flex h-14 shrink-0 items-center gap-1 border-b border-ink-200 px-1.5 xl:pl-5">
        {/* One button: the way back on a narrow screen, a cross at the end beside the list. */}
        <button
          type="button"
          aria-label={`Close details, back to ${listName}`}
          title={`Back to ${listName}`}
          className="flex h-10 min-w-10 items-center justify-center gap-1 rounded-lg px-2 font-medium text-ink-700 hover:bg-ink-100 xl:order-last xl:size-9 xl:min-w-9 xl:px-0 xl:text-ink-500"
          onClick={onClose}
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="size-5 shrink-0 xl:size-4"
          >
            <path d="M10 3.5 5.5 8l4.5 4.5" className="xl:hidden" />
            <path d="m4 4 8 8M12 4l-8 8" className="hidden xl:block" />
          </svg>
          <span className="max-w-[38vw] truncate xl:hidden">{listName}</span>
        </button>
        <span className="ml-auto xl:mr-auto xl:ml-0">
          <CopyButton
            text={agentPrompt(item, url)}
            label={`for agent: ${item.title}`}
            caption="Copy for agent"
            title="Copy a prompt that tells an agent with the MCP server to work on this item"
          />
        </span>
        <ItemMenu
          item={item}
          context={context}
          moves={moves}
          opened
          hasSubtasks={subtaskItems.length > 0}
          onDelete={() => setAsking('delete')}
        />
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 pt-3 pb-5 xl:px-5">
          {error}
          <div className="flex flex-col gap-1">
            {parent !== undefined && (
              <p className="text-sm text-ink-600">
                Part of{' '}
                <button
                  type="button"
                  className="min-h-9 rounded-lg text-left font-medium text-brand-700 underline decoration-brand-200 underline-offset-4 wrap-anywhere hover:decoration-brand-500 sm:min-h-0"
                  onClick={() => onOpen(parent)}
                >
                  {parent.title}
                </button>
              </p>
            )}
            <div className="-ml-2.5 flex items-start">
              <TickBox item={item} openSubtasks={openSubtasks} context={context} onAsk={() => setAsking('complete')} />
              <h2 className="min-w-0 flex-1 py-1.5 text-lg leading-7 font-semibold tracking-tight">
                {canChange ? (
                  <EditableTitle
                    item={item}
                    className={done ? 'text-ink-500 line-through decoration-ink-300' : 'text-ink-900'}
                    onSave={(title) => onChange({ kind: 'update', item, patch: { title } })}
                  />
                ) : (
                  <span data-title className="px-1 wrap-anywhere">
                    {item.title}
                  </span>
                )}
              </h2>
            </div>
            {asking === 'complete' && !done && openSubtasks.length > 0 && (
              <CompleteAll item={item} openSubtasks={openSubtasks} context={context} onClose={() => setAsking(null)} />
            )}
            {asking === 'delete' && (
              <ConfirmDelete
                item={item}
                subtaskCount={subtaskItems.length}
                onDelete={() => onChange({ kind: 'delete', item })}
                onClose={() => setAsking(null)}
              />
            )}
            <div className="divide-y divide-ink-100">
              {(canChange || item.assignee !== null) && (
                <div data-field="assignee" className={FIELD_ROW}>
                  <span className={FIELD_LABEL}>Assignee</span>
                  {canChange ? (
                    <AssigneeControl item={item} context={context} />
                  ) : (
                    item.assignee !== null && (
                      <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-ink-800">
                        <Avatar name={item.assignee.name} kind={item.assignee.kind} className="size-6" />
                        <span className="min-w-0 wrap-anywhere">
                          {item.assignee.name}
                          {item.assignee.kind === 'agent' && ' (agent)'}
                        </span>
                      </span>
                    )
                  )}
                </div>
              )}
              {(canChange || item.due_on !== null) && (
                <div data-field="due" className={FIELD_ROW}>
                  <ItemDueDate
                    item={item}
                    canChange={canChange}
                    labelClassName={FIELD_LABEL}
                    onSave={(dueOn) => onChange({ kind: 'update', item, patch: { due_on: dueOn } })}
                  />
                </div>
              )}
            </div>
          </div>
          <ItemNotes
            item={item}
            canChange={canChange}
            onSave={(notes) => onChange({ kind: 'update', item, patch: { notes } })}
          />
          {subtasks !== undefined && (subtaskItems.length > 0 || (canChange && !done)) && (
            <section aria-label="Subtasks" className="flex flex-col gap-1">
              <div className="flex min-h-9 items-center justify-between">
                <h3 className={HEADING}>
                  Subtasks{' '}
                  {subtaskItems.length > 0 && (
                    <span className="font-medium text-ink-500 tabular-nums">
                      {subtaskItems.length - openSubtasks.length}/{subtaskItems.length}
                    </span>
                  )}
                </h3>
                {canChange && !done && !addingSubtasks && (
                  <button
                    type="button"
                    aria-label={`Add a subtask to ${item.title}`}
                    className="min-h-9 rounded-lg px-2 text-sm font-semibold text-brand-700 hover:bg-brand-50"
                    onClick={() => setAddingSubtasks(true)}
                  >
                    Add
                  </button>
                )}
              </div>
              {subtaskItems.length > 0 && <SubtaskList item={item} subtasks={subtasks} context={context} />}
              {addingSubtasks && !done && (
                <AddSubtask
                  item={item}
                  onAdd={(title) => onChange(addSubtask(item, title))}
                  onClose={() => setAddingSubtasks(false)}
                />
              )}
            </section>
          )}
          <ItemComments item={item} canComment={canComment} />
          <div ref={commentsEnd} />
          <ItemRecord
            item={item}
            canChange={canChange}
            onSaveSession={(agentSession) => onChange({ kind: 'update', item, patch: { agent_session: agentSession } })}
          />
        </div>
      </div>
      {canComment && (
        <footer className="shrink-0 border-t border-ink-200 bg-surface">
          <div className="mx-auto max-w-2xl px-4 py-2.5 xl:px-5">
            <ItemCommentForm
              item={item}
              drafts={drafts}
              onSent={() => commentsEnd.current?.scrollIntoView?.({ block: 'nearest' })}
            />
          </div>
        </footer>
      )}
    </section>
  )
}
