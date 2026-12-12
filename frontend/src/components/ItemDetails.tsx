import { useId, useState } from 'react'
import type { FormEvent } from 'react'

import { useAppConfig } from '../auth/hooks'
import { useAddComment, useComments, useDeleteComment } from '../comments/hooks'
import type { Comment } from '../comments/hooks'
import { formatDueDate } from '../items/due'
import type { Item } from '../items/hooks'
import { agentPrompt, itemUrl } from '../items/links'
import { Avatar } from './Avatar'
import { CopyButton } from './CopyButton'
import { ErrorMessage } from './ErrorMessage'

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
export function ItemHistory({ item }: { item: Item }) {
  return (
    <div className="flex flex-col gap-1">
      <ByLine label="Added by" actor={item.created_by} at={item.created_at} />
      {item.status === 'done' && item.completed_by !== null && item.completed_at !== null && (
        <ByLine label="Done by" actor={item.completed_by} at={item.completed_at} />
      )}
    </div>
  )
}

/**
 * "Copy link" (the item's short link, `/i/<id>` on the app's address) and "Copy for agent" (a
 * prompt to paste into an agent with the app's MCP server, to work on this item). For everyone
 * who can read the list.
 */
export function ItemLinks({ item }: { item: Item }) {
  const config = useAppConfig()
  // The address people use (PUBLIC_BASE_URL); this page's own until the config is there.
  const url = itemUrl(config.data?.public_base_url ?? window.location.origin, item.id)
  return (
    <div className="flex flex-wrap gap-2">
      <CopyButton text={url} label={`link to ${item.title}`} caption="Copy link" title="Copy a link to this item" />
      <CopyButton
        text={agentPrompt(item, url)}
        label={`for agent: ${item.title}`}
        caption="Copy for agent"
        title="Copy a prompt that tells an agent with the MCP server to work on this item"
      />
    </div>
  )
}

interface ItemDueDateProps {
  item: Item
  /** Whether the user may change the item: then the due date is a field with "Clear". */
  canChange: boolean
  /** Saves the due date (`YYYY-MM-DD`); null removes it. */
  onSave: (dueOn: string | null) => void
}

/**
 * The day the item is due: a native date field for people who may change the item, the date
 * as text for the others (nothing when there is none). The field saves when it loses the
 * focus or on Enter, not on every change: typing a year fires a change for each digit.
 */
export function ItemDueDate({ item, canChange, onSave }: ItemDueDateProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const id = useId()
  const due = item.due_on

  if (!canChange) {
    return due === null ? null : (
      <p className="text-sm text-ink-600">
        Due date: <span className="font-medium text-ink-800">{formatDueDate(due)}</span>
      </p>
    )
  }

  function save() {
    // An empty or half-typed field keeps the date; "Clear" removes it.
    if (draft !== null && draft !== '' && draft !== due) {
      onSave(draft)
    }
    setDraft(null)
  }

  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <label htmlFor={id} className="text-sm font-semibold text-ink-800">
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
    </div>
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
export function ItemAgentSession({ item, canChange, onSave }: ItemAgentSessionProps) {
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
 * notes stay the description of the task). With `canComment` a field to add one. A comment
 * is never edited; its author or an admin of the list may delete it.
 */
export function ItemComments({ item, canComment }: ItemCommentsProps) {
  const comments = useComments(item)
  const add = useAddComment(item)
  const [draft, setDraft] = useState('')
  const blank = draft.trim() === ''

  function submit(event: Pick<FormEvent, 'preventDefault'>) {
    event.preventDefault()
    if (!blank) {
      add.mutate(draft.trim(), { onSuccess: () => setDraft('') })
    }
  }

  return (
    <section aria-label={`Comments on ${item.title}`} className="flex flex-col gap-3">
      <h3 className="text-sm font-semibold text-ink-800">Comments</h3>
      {comments.isPending && <p className="text-sm text-ink-500">Loading comments…</p>}
      <ErrorMessage error={comments.error} />
      {comments.data?.length === 0 && !canComment && <p className="text-sm text-ink-500">No comments yet.</p>}
      {comments.data !== undefined && comments.data.length > 0 && (
        <div className="flex flex-col gap-3">
          {comments.data.map((comment) => (
            <CommentRow key={comment.id} item={item} comment={comment} />
          ))}
        </div>
      )}
      {canComment && (
        <form onSubmit={submit} className="flex flex-col gap-2">
          <textarea
            aria-label={`Comment on ${item.title}`}
            rows={2}
            maxLength={10000}
            placeholder="Add a comment: progress, a question, a decision…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              // Ctrl or Cmd + Enter sends, as in most chat and comment fields.
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                submit(event)
              }
            }}
            className={TEXT_AREA}
          />
          <ErrorMessage error={add.error} />
          <div>
            <button
              type="submit"
              disabled={blank || add.isPending}
              className="min-h-9 rounded-lg bg-primary px-3 py-1 text-sm font-medium text-on-fill hover:bg-primary-hover disabled:bg-ink-300 sm:min-h-0"
            >
              Comment
            </button>
          </div>
        </form>
      )}
    </section>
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
