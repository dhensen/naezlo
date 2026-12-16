import { useId, useState } from 'react'
import type { FormEvent } from 'react'

import { useAddComment, useComments, useDeleteComment } from '../comments/hooks'
import type { Comment } from '../comments/hooks'
import { formatDueDate } from '../items/due'
import type { Item } from '../items/hooks'
import { Avatar } from './Avatar'
import { CopyButton } from './CopyButton'
import { ErrorMessage } from './ErrorMessage'
import { useFlushOnUnmount } from './useFlushOnUnmount'

// The parts of an opened item (`ItemPanel`).

const DAY = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const TIME = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

// Fields are 16px on a phone (src/index.css); anything pressed is at least 36px there.
const TEXT_AREA =
  'rounded-lg border border-ink-300 bg-surface px-3 py-2 text-sm text-ink-900 placeholder:text-ink-400 focus:border-brand-500 focus:ring-3 focus:ring-brand-500/15 focus:outline-none'
const QUIET_BUTTON =
  'inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg px-2 py-1 text-sm font-medium text-ink-500 hover:bg-ink-100 sm:min-h-0 sm:min-w-0 sm:text-xs'

function When({ at }: { at: string }) {
  const time = new Date(at)
  return (
    <time dateTime={at} title={time.toLocaleString()} className="text-xs whitespace-nowrap text-ink-500">
      {TIME.format(time)}
    </time>
  )
}

/** Who did it, with their avatar, and when: "Added by Ada · 1 Nov 2026, 10:00". */
function ByLine({ label, actor, at }: { label: string; actor: Item['created_by']; at: string }) {
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-sm text-ink-600">
      <span>{label}</span>
      <Avatar name={actor.name} kind={actor.kind} className="size-5" />
      <span className="font-medium text-ink-800 wrap-anywhere">{actor.name}</span>
      {actor.kind === 'agent' && <span className="text-xs text-agent-700">(agent)</span>}
      <span aria-hidden="true" className="text-ink-400">
        ·
      </span>
      <When at={at} />
    </p>
  )
}

/** Who added the item and when, and for a done item who completed it and when. */
function ItemHistory({ item }: { item: Item }) {
  return (
    <div className="flex flex-col gap-1">
      <ByLine label="Added by" actor={item.created_by} at={item.created_at} />
      {item.status === 'done' && item.completed_by !== null && item.completed_at !== null && (
        <ByLine label="Done by" actor={item.completed_by} at={item.completed_at} />
      )}
    </div>
  )
}

interface ItemRecordProps {
  item: Item
  canChange: boolean
  onSaveSession: (agentSession: string | null) => void
}

/**
 * What is rarely needed, behind one line: who added and completed the item and when, and the
 * agent session that works on it.
 */
export function ItemRecord({ item, canChange, onSaveSession }: ItemRecordProps) {
  const [shown, setShown] = useState(false)
  const id = useId()
  const byAgent = item.created_by.kind === 'agent' ? ' (agent)' : ''

  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        aria-expanded={shown}
        aria-controls={id}
        className="-ml-1.5 flex min-h-9 items-center gap-1.5 self-start rounded-lg px-1.5 text-left text-xs text-ink-600 hover:bg-ink-100"
        onClick={() => setShown(!shown)}
      >
        <svg
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={`size-3.5 shrink-0 transition-transform ${shown ? 'rotate-90' : ''}`}
        >
          <path d="M6 3.5 10.5 8 6 12.5" />
        </svg>
        <span className="wrap-anywhere">
          Added by {item.created_by.name}
          {byAgent}, {DAY.format(new Date(item.created_at))}
          {item.agent_session !== null && ' · Agent session'}
        </span>
      </button>
      {shown && (
        <div id={id} className="flex flex-col gap-3">
          <ItemHistory item={item} />
          <ItemAgentSession item={item} canChange={canChange} onSave={onSaveSession} />
        </div>
      )}
    </div>
  )
}

interface ItemNotesProps {
  item: Item
  canChange: boolean
  onSave: (notes: string | null) => void
}

/**
 * The notes: the description of the task. For people who may change the item a field that
 * looks like text until it is used, as high as what is in it. It saves when it is left; Escape
 * keeps the old notes, and emptying it removes them.
 */
export function ItemNotes({ item, canChange, onSave }: ItemNotesProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const saved = item.notes ?? ''

  function save() {
    if (draft !== null && draft.trim() !== saved) {
      const notes = draft.trim()
      onSave(notes === '' ? null : notes)
    }
    setDraft(null)
  }
  useFlushOnUnmount(save)

  if (!canChange) {
    return item.notes === null ? null : (
      <p data-notes className="text-sm whitespace-pre-line text-ink-700 wrap-anywhere">
        {item.notes}
      </p>
    )
  }
  const text = draft ?? saved
  return (
    <textarea
      aria-label={`Notes of ${item.title}`}
      // For a browser without `field-sizing`.
      rows={Math.min(16, Math.max(2, text.split('\n').length))}
      maxLength={10000}
      placeholder="Add notes…"
      value={text}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && draft !== null) {
          // Only this: the opened item stays open.
          event.preventDefault()
          setDraft(null)
        }
      }}
      data-notes
      className="field-sizing-content min-h-16 w-full resize-none rounded-lg border border-transparent bg-ink-50 px-3 py-2 text-sm text-ink-900 placeholder:text-ink-500 hover:border-ink-300 focus:border-brand-500 focus:bg-surface focus:ring-3 focus:ring-brand-500/15 focus:outline-none"
    />
  )
}

interface ItemDueDateProps {
  item: Item
  /** Whether the user may change the item: then the due date is a field with "Clear". */
  canChange: boolean
  labelClassName: string
  /** Saves the due date (`YYYY-MM-DD`); null removes it. */
  onSave: (dueOn: string | null) => void
}

/**
 * The day the item is due: a native date field for people who may change the item, the date
 * as text for the others (nothing when there is none). The field saves when it loses the
 * focus or on Enter, not on every change: typing a year fires a change for each digit.
 */
export function ItemDueDate({ item, canChange, labelClassName, onSave }: ItemDueDateProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const id = useId()
  const due = item.due_on

  function save() {
    // An empty or half-typed field keeps the date; "Clear" removes it.
    if (draft !== null && draft !== '' && draft !== due) {
      onSave(draft)
    }
    setDraft(null)
  }
  useFlushOnUnmount(save)

  if (!canChange) {
    return due === null ? null : (
      <>
        <span className={labelClassName}>Due date</span>
        <span className="text-sm font-medium text-ink-800">{formatDueDate(due)}</span>
      </>
    )
  }

  return (
    <>
      <label htmlFor={id} className={labelClassName}>
        Due date
      </label>
      <input
        id={id}
        type="date"
        value={draft ?? due ?? ''}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            save()
          } else if (event.key === 'Escape' && draft !== null) {
            // Only this: the opened item stays open.
            event.preventDefault()
            setDraft(null)
          }
        }}
        className={`min-h-9 ${TEXT_AREA} py-1 sm:min-h-0`}
      />
      {due !== null && (
        <button
          type="button"
          aria-label="Clear due date"
          className={`${QUIET_BUTTON} hover:text-red-700`}
          onClick={() => {
            setDraft(null)
            onSave(null)
          }}
        >
          Clear
        </button>
      )}
    </>
  )
}

interface ItemAgentSessionProps {
  item: Item
  /** Whether the user may change the item: then the agent session can be edited and cleared. */
  canChange: boolean
  /** Saves the agent session; null removes it. */
  onSave: (agentSession: string | null) => void
}

/**
 * Where the agent session that works on the item can be found and resumed ("claude --resume
 * <id> in ~/work/app on laptop"), with a copy button. Agents set it when they claim an item;
 * people who may change the item can add, edit or clear it.
 */
function ItemAgentSession({ item, canChange, onSave }: ItemAgentSessionProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const session = item.agent_session

  function save(event: FormEvent) {
    event.preventDefault()
    const value = (draft ?? '').trim()
    if (value !== (session ?? '')) {
      onSave(value === '' ? null : value)
    }
    setDraft(null)
  }

  if (draft !== null) {
    return (
      <form onSubmit={save} className="flex flex-col gap-2">
        <input
          type="text"
          aria-label="Agent session"
          autoFocus
          maxLength={500}
          autoComplete="off"
          placeholder="claude --resume <session id> in ~/work/app on laptop"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              setDraft(null)
            }
          }}
          className={`font-mono ${TEXT_AREA}`}
        />
        <div className="flex gap-2">
          <button
            type="submit"
            className="min-h-9 rounded-lg bg-primary px-2.5 py-1 text-sm font-medium text-on-fill hover:bg-primary-hover sm:min-h-0"
          >
            Save session
          </button>
          <button type="button" className={QUIET_BUTTON} onClick={() => setDraft(null)}>
            Cancel
          </button>
        </div>
      </form>
    )
  }

  if (session === null) {
    return canChange ? (
      <div className="-ml-2">
        <button
          type="button"
          className={QUIET_BUTTON}
          title="Where the agent session that works on this item can be found and resumed"
          onClick={() => setDraft('')}
        >
          Add agent session
        </button>
      </div>
    ) : null
  }

  return (
    <div role="group" aria-label="Agent session" className="flex flex-col gap-1">
      <h3 className="text-sm font-semibold text-ink-800">Agent session</h3>
      <div className="flex flex-wrap items-center gap-2">
        <code className="min-w-0 rounded-lg bg-ink-100 px-2 py-1 font-mono text-xs text-ink-800 wrap-anywhere">
          {session}
        </code>
        <CopyButton text={session} label="agent session" title="Copy the agent session" />
        {canChange && (
          <>
            <button
              type="button"
              aria-label="Edit agent session"
              className={QUIET_BUTTON}
              onClick={() => setDraft(session)}
            >
              Edit
            </button>
            <button
              type="button"
              aria-label="Clear agent session"
              className={`${QUIET_BUTTON} hover:text-red-700`}
              onClick={() => onSave(null)}
            >
              Clear
            </button>
          </>
        )}
      </div>
    </div>
  )
}

interface ItemCommentsProps {
  item: Item
  /** Whether the user may add a comment (`comment` in the list's actions). */
  canComment: boolean
}

/**
 * The comments of an item, oldest first: the log of progress, questions and decisions (the
 * notes stay the description of the task); `ItemCommentForm` adds one. A comment is never
 * edited; its author or an admin of the list may delete it.
 */
export function ItemComments({ item, canComment }: ItemCommentsProps) {
  const comments = useComments(item)

  return (
    <section aria-label={`Comments on ${item.title}`} className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold text-ink-800">
        Comments{' '}
        {item.comment_count > 0 && (
          <span className="font-medium text-ink-500 tabular-nums">{item.comment_count}</span>
        )}
      </h3>
      {comments.isPending && <p className="text-sm text-ink-500">Loading comments…</p>}
      <ErrorMessage error={comments.error} />
      {comments.data?.length === 0 && (
        <p className="text-sm text-ink-500">
          {canComment ? 'None yet: progress, questions and decisions go here.' : 'No comments yet.'}
        </p>
      )}
      {comments.data !== undefined && comments.data.length > 0 && (
        <div className="flex flex-col gap-3">
          {comments.data.map((comment) => (
            <CommentRow key={comment.id} item={item} comment={comment} />
          ))}
        </div>
      )}
    </section>
  )
}

interface ItemCommentFormProps {
  item: Item
  /** Comments that were not sent yet, by item id. */
  drafts: Map<string, string>
  onSent: () => void
}

/** The field to add a comment; it grows with the text. Ctrl or Cmd + Enter sends. */
export function ItemCommentForm({ item, drafts, onSent }: ItemCommentFormProps) {
  const add = useAddComment(item)
  const [draft, setDraft] = useState(() => drafts.get(item.id) ?? '')
  const blank = draft.trim() === ''

  function write(text: string) {
    setDraft(text)
    if (text === '') {
      drafts.delete(item.id)
    } else {
      drafts.set(item.id, text)
    }
  }

  function submit(event: Pick<FormEvent, 'preventDefault'>) {
    event.preventDefault()
    if (!blank && !add.isPending) {
      add.mutate(draft.trim(), {
        onSuccess: () => {
          write('')
          onSent()
        },
      })
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <ErrorMessage error={add.error} />
      <div className="flex items-end gap-2">
        <textarea
          aria-label={`Comment on ${item.title}`}
          rows={Math.min(6, draft.split('\n').length)}
          maxLength={10000}
          placeholder="Add a comment…"
          value={draft}
          onChange={(event) => write(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              submit(event)
            }
          }}
          className={`field-sizing-content max-h-40 min-h-10 min-w-0 flex-1 resize-none ${TEXT_AREA}`}
        />
        <button
          type="submit"
          disabled={blank || add.isPending}
          className="min-h-10 shrink-0 rounded-lg bg-primary px-3 text-sm font-semibold text-on-fill hover:bg-primary-hover disabled:bg-ink-300"
        >
          Comment
        </button>
      </div>
    </form>
  )
}

function CommentRow({ item, comment }: { item: Item; comment: Comment }) {
  const remove = useDeleteComment(item)
  const [confirming, setConfirming] = useState(false)
  const { author } = comment

  return (
    <article aria-label={`Comment by ${author.name}`} className="flex gap-2.5">
      <Avatar name={author.name} kind={author.kind} className="mt-0.5 size-6" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="text-sm font-semibold text-ink-900 wrap-anywhere">{author.name}</span>
          {author.kind === 'agent' && <span className="text-xs font-medium text-agent-700">agent</span>}
          <When at={comment.created_at} />
        </p>
        <p data-notes className="text-sm whitespace-pre-wrap text-ink-800 wrap-anywhere">
          {comment.text}
        </p>
        {comment.agent_session !== null && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-500">
            <span className="min-w-0 font-mono wrap-anywhere">session: {comment.agent_session}</span>
            <CopyButton
              text={comment.agent_session}
              label={`agent session of the comment by ${author.name}`}
              title="Copy the agent session"
            />
          </p>
        )}
        <ErrorMessage error={remove.error} />
        {comment.can_delete && (
          <div className="-ml-2 flex gap-1">
            {confirming ? (
              <>
                <button
                  type="button"
                  autoFocus
                  disabled={remove.isPending}
                  className={`${QUIET_BUTTON} text-red-700 hover:bg-red-50 sm:text-red-700`}
                  onClick={() => remove.mutate(comment)}
                >
                  Yes, delete
                </button>
                <button type="button" className={QUIET_BUTTON} onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                aria-label={`Delete comment by ${author.name}`}
                className={`${QUIET_BUTTON} hover:text-red-700`}
                onClick={() => setConfirming(true)}
              >
                Delete
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  )
}
