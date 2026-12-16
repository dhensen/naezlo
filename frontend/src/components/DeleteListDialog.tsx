import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'

import type { Schemas } from '../api/client'
import { useMe } from '../auth/hooks'
import { useDeleteList, useListDeletion } from '../lists/hooks'
import type { TodoList } from '../projects/hooks'
import { ROLE_LABELS } from '../sharing/roles'
import { Avatar } from './Avatar'
import { Dialog, DIALOG_CANCEL, DIALOG_DANGER, DIALOG_INPUT, DIALOG_LABEL } from './Dialog'
import { ErrorMessage } from './ErrorMessage'

/** What the user types to confirm. */
const CONFIRMATION = 'delete list'

interface DeleteListDialogProps {
  list: TodoList
  onClose: () => void
  /** The list is gone: close the dialog, or leave the list's page. */
  onDeleted: () => void
}

/**
 * Delete a list: shows what goes (its items and comments) and who loses it, and deletes only
 * after the user typed "delete list". Until what goes is known, nothing can be deleted.
 */
export function DeleteListDialog({ list, onClose, onDeleted }: DeleteListDialogProps) {
  const deletion = useListDeletion(list.id)
  const remove = useDeleteList(list, onDeleted)
  const [typed, setTyped] = useState('')
  const confirmed = typed.trim().toLowerCase() === CONFIRMATION
  const ready = confirmed && deletion.data !== undefined && !remove.isPending

  // The focus starts on what goes, not in the field: a phone would open its keyboard over it.
  const summary = useRef<HTMLDivElement>(null)
  useEffect(() => summary.current?.focus(), [])

  function submit(event: FormEvent) {
    event.preventDefault()
    if (ready) {
      remove.mutate()
    }
  }

  return (
    <Dialog title={`Delete ${list.name}?`} onClose={onClose}>
      <div ref={summary} tabIndex={-1} className="mt-2 flex flex-col gap-4 focus:outline-none">
        <p className="text-sm text-ink-600">
          The list is deleted for everyone, with all its items. Links to them stop working. This cannot be undone.
        </p>
        {deletion.isPending && (
          <p role="status" className="text-sm text-ink-500">
            Loading…
          </p>
        )}
        <ErrorMessage error={deletion.error} />
        {deletion.data && <WhatGoes list={list} deletion={deletion.data} />}
      </div>
      <form onSubmit={submit} className="mt-4 flex flex-col gap-4">
        <label className={DIALOG_LABEL}>
          <span>
            Type <strong className="font-semibold text-ink-900">{CONFIRMATION}</strong> to confirm
          </span>
          <input
            type="text"
            name="confirmation"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            className={DIALOG_INPUT}
          />
        </label>
        <ErrorMessage error={remove.error} />
        <div className="flex justify-end gap-2">
          <button type="button" className={DIALOG_CANCEL} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={!ready} className={DIALOG_DANGER}>
            Delete list
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function WhatGoes({ list, deletion }: { list: TodoList; deletion: Schemas['ListDeletionOut'] }) {
  const me = useMe()
  const accessId = useId()
  const { open_item_count: open, done_item_count: done, comment_count: comments, access } = deletion

  return (
    <dl className="flex flex-col gap-3 rounded-xl border border-ink-200 p-3 text-sm">
      <div>
        <dt className="text-ink-500">List</dt>
        <dd className="font-medium wrap-anywhere text-ink-900">
          {list.name} <span className="font-normal text-ink-600">in {list.project_name}</span>
        </dd>
      </div>
      <div>
        <dt className="text-ink-500">Items</dt>
        <dd className="font-medium text-ink-900">
          {open + done === 0 ? 'No items' : `${counted(open + done, 'item')} (${open} open, ${done} done)`}
          {comments > 0 && ` with ${counted(comments, 'comment')}`}
        </dd>
      </div>
      <div>
        <dt id={accessId} className="text-ink-500">
          Who loses access ({access.length})
        </dt>
        <dd>
          <ul aria-labelledby={accessId} className="mt-1 flex max-h-40 flex-col gap-1.5 overflow-y-auto">
            {access.map((who) => (
              <li key={who.id} className="flex items-center gap-2">
                <Avatar name={who.name} kind={who.kind === 'agent' ? 'agent' : 'user'} className="size-6" />
                <span className="min-w-0 flex-1 wrap-anywhere text-ink-900">
                  {who.name}
                  {who.id === me.data?.user.id && <span className="text-ink-500"> (you)</span>}
                  {who.kind === 'invitation' && <span className="text-ink-500"> (invited)</span>}
                </span>
                <span className="shrink-0 text-ink-600">{ROLE_LABELS[who.role]}</span>
              </li>
            ))}
          </ul>
        </dd>
      </div>
    </dl>
  )
}

function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}
