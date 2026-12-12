import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useId, useState } from 'react'
import type { FormEvent } from 'react'

import type { Schemas } from '../api/client'
import { sameBackground } from '../backgrounds/presets'
import { useCreateList, useDeleteList, useUpdateList } from '../lists/hooks'
import { MODES } from '../lists/modes'
import type { ListMode } from '../lists/modes'
import { NEW_ITEMS_AT } from '../lists/newItems'
import type { NewItemsAt } from '../lists/newItems'
import type { Project } from '../orgs/hooks'
import { projectKey } from '../projects/hooks'
import type { TodoList } from '../projects/hooks'
import { BackgroundPicker } from './BackgroundPicker'
import type { PickerValue } from './BackgroundPicker'
import { Dialog, DIALOG_CANCEL, DIALOG_DANGER, DIALOG_INPUT, DIALOG_LABEL, DIALOG_SUBMIT } from './Dialog'
import { ErrorMessage } from './ErrorMessage'
import { ModeIcon } from './ModeBadge'

interface ModeChoiceProps {
  value: ListMode
  onChange: (mode: ListMode) => void
}

/** The three list modes as radio buttons, each with its icon and what it means. */
function ModeChoice({ value, onChange }: ModeChoiceProps) {
  const id = useId()

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-medium text-ink-700">Mode</legend>
      {MODES.map((info) => (
        // The whole row chooses the mode; the radio in it is what the keyboard uses.
        <div
          key={info.mode}
          className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-ink-200 px-3 py-2.5 hover:bg-ink-50 has-checked:border-brand-500 has-checked:bg-brand-50"
          onClick={() => onChange(info.mode)}
        >
          <input
            type="radio"
            name="mode"
            id={`${id}-${info.mode}`}
            value={info.mode}
            checked={value === info.mode}
            onChange={() => onChange(info.mode)}
            aria-describedby={`${id}-${info.mode}-explanation`}
            className="mt-1"
          />
          <div className="flex min-w-0 flex-col">
            <label
              htmlFor={`${id}-${info.mode}`}
              className="inline-flex cursor-pointer items-center gap-1.5 text-sm font-semibold text-ink-900"
            >
              <ModeIcon mode={info.mode} className="size-4" />
              {info.label}
            </label>
            <p id={`${id}-${info.mode}-explanation`} className="text-xs text-ink-600">
              {info.explanation}
            </p>
          </div>
        </div>
      ))}
    </fieldset>
  )
}

interface ListFieldsProps {
  name: string
  description: string
  mode: ListMode
  assignmentRequired: boolean
  newItemsAt: NewItemsAt
  onName: (name: string) => void
  onDescription: (description: string) => void
  onMode: (mode: ListMode) => void
  onAssignmentRequired: (required: boolean) => void
  onNewItemsAt: (newItemsAt: NewItemsAt) => void
}

function ListFields({
  name,
  description,
  mode,
  assignmentRequired,
  newItemsAt,
  onName,
  onDescription,
  onMode,
  onAssignmentRequired,
  onNewItemsAt,
}: ListFieldsProps) {
  const id = useId()

  return (
    <>
      <label className={DIALOG_LABEL}>
        Name
        <input
          type="text"
          name="name"
          required
          maxLength={200}
          autoFocus
          autoComplete="off"
          value={name}
          onChange={(event) => onName(event.target.value)}
          className={DIALOG_INPUT}
        />
      </label>
      <label className={DIALOG_LABEL}>
        Description (optional)
        <textarea
          name="description"
          rows={2}
          maxLength={2000}
          value={description}
          onChange={(event) => onDescription(event.target.value)}
          className={DIALOG_INPUT}
        />
      </label>
      <ModeChoice value={mode} onChange={onMode} />
      <div className="flex items-start gap-2">
        <input
          type="checkbox"
          id={`${id}-assignment`}
          checked={assignmentRequired}
          onChange={(event) => onAssignmentRequired(event.target.checked)}
          aria-describedby={`${id}-assignment-explanation`}
          className="mt-1"
        />
        <div className="flex min-w-0 flex-col">
          <label htmlFor={`${id}-assignment`} className="text-sm font-medium text-ink-900">
            Assignment required
          </label>
          <p id={`${id}-assignment-explanation`} className="text-xs text-ink-600">
            Only the assignee can complete an item. People and agents pick an item up before they work on it, so
            nobody does the same work twice.
          </p>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-new-items`} className="text-sm font-medium text-ink-700">
          New items go
        </label>
        <select
          id={`${id}-new-items`}
          name="new_items_at"
          value={newItemsAt}
          onChange={(event) => onNewItemsAt(event.target.value as NewItemsAt)}
          aria-describedby={`${id}-new-items-explanation`}
          className={`select ${DIALOG_INPUT}`}
        >
          {NEW_ITEMS_AT.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
        <p id={`${id}-new-items-explanation`} className="text-xs text-ink-600">
          Also for the items that agents add.
        </p>
      </div>
    </>
  )
}

function descriptionOrNull(description: string): string | null {
  return description.trim() === '' ? null : description
}

/**
 * Asks for a name, a description and a mode, and adds the list to the project. The mode
 * starts on the server's default for the organization (`project.default_list_mode`).
 */
export function NewListDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const create = useCreateList(project.id)
  const queryClient = useQueryClient()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  // null: not chosen by hand, so the default is shown (and follows a newer answer).
  const [chosenMode, setChosenMode] = useState<ListMode | null>(null)
  const mode = chosenMode ?? project.default_list_mode
  const [assignmentRequired, setAssignmentRequired] = useState(false)
  const [newItemsAt, setNewItemsAt] = useState<NewItemsAt>('bottom')

  // The default changes when the organization gets its first agent or loses its last one,
  // which the cached project does not know: ask again whenever the dialog opens.
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: projectKey(project.id), exact: true })
  }, [queryClient, project.id])

  function submit(event: FormEvent) {
    event.preventDefault()
    create.mutate(
      {
        name,
        description: descriptionOrNull(description),
        mode,
        assignment_required: assignmentRequired,
        new_items_at: newItemsAt,
      },
      { onSuccess: onClose },
    )
  }

  return (
    <Dialog title="New list" onClose={onClose}>
      <form onSubmit={submit} className="mt-4 flex flex-col gap-4">
        <ListFields
          name={name}
          description={description}
          mode={mode}
          assignmentRequired={assignmentRequired}
          newItemsAt={newItemsAt}
          onName={setName}
          onDescription={setDescription}
          onMode={setChosenMode}
          onAssignmentRequired={setAssignmentRequired}
          onNewItemsAt={setNewItemsAt}
        />
        <ErrorMessage error={create.error} />
        <div className="flex justify-end gap-2">
          <button type="button" className={DIALOG_CANCEL} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={create.isPending || name.trim() === ''} className={DIALOG_SUBMIT}>
            Create
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/**
 * The list's own background over the project's ("Same as project": none of its own), and with
 * one whether each person may choose theirs. Without one, the list follows the project in that.
 */
function ListBackgroundFields({
  list,
  background,
  allowPersonal,
  onBackground,
  onAllowPersonal,
}: {
  list: TodoList
  background: PickerValue
  allowPersonal: boolean
  onBackground: (background: PickerValue) => void
  onAllowPersonal: (allow: boolean) => void
}) {
  const id = useId()
  return (
    <>
      <BackgroundPicker
        organizationId={list.organization_id}
        value={background}
        onChange={onBackground}
        plainOptions={[{ value: 'none', label: 'Same as project' }]}
      />
      {background === 'none' ? (
        <p className="text-xs text-ink-600">
          The list shows the project's background, and follows the project in whether everyone may choose their own.
        </p>
      ) : (
        <div className="flex items-start gap-2">
          <input
            type="checkbox"
            id={`${id}-allow`}
            checked={allowPersonal}
            onChange={(event) => onAllowPersonal(event.target.checked)}
            aria-describedby={`${id}-allow-explanation`}
            className="mt-1"
          />
          <div className="flex min-w-0 flex-col">
            <label htmlFor={`${id}-allow`} className="text-sm font-medium text-ink-900">
              Everyone may choose their own background
            </label>
            <p id={`${id}-allow-explanation`} className="text-xs text-ink-600">
              For this list's page. Only they see it.
            </p>
          </div>
        </div>
      )}
    </>
  )
}

/** Rename a list, change its description, its mode, whether assignment is required, where
 * new items go or its background. Only what changed is sent. */
export function EditListDialog({ list, onClose }: { list: TodoList; onClose: () => void }) {
  const update = useUpdateList(list)
  const [name, setName] = useState(list.name)
  const [description, setDescription] = useState(list.description ?? '')
  const [mode, setMode] = useState<ListMode>(list.mode)
  const [assignmentRequired, setAssignmentRequired] = useState(list.assignment_required)
  const [newItemsAt, setNewItemsAt] = useState<NewItemsAt>(list.new_items_at)
  const [background, setBackground] = useState<PickerValue>(list.background ?? 'none')
  const [allowPersonal, setAllowPersonal] = useState(list.allow_personal_background)

  function submit(event: FormEvent) {
    event.preventDefault()
    const body: Schemas['ListPatch'] = {}
    const chosen = typeof background === 'string' ? null : background
    if (!sameBackground(chosen, list.background)) {
      body.background = chosen
    }
    // Without a background of its own the flag does not count: it is left as it is.
    if (chosen !== null && allowPersonal !== list.allow_personal_background) {
      body.allow_personal_background = allowPersonal
    }
    if (name.trim() !== list.name) {
      body.name = name
    }
    if (descriptionOrNull(description.trim()) !== list.description) {
      body.description = descriptionOrNull(description)
    }
    if (mode !== list.mode) {
      body.mode = mode
    }
    if (assignmentRequired !== list.assignment_required) {
      body.assignment_required = assignmentRequired
    }
    if (newItemsAt !== list.new_items_at) {
      body.new_items_at = newItemsAt
    }
    if (Object.keys(body).length === 0) {
      onClose()
      return
    }
    update.mutate(body, { onSuccess: onClose })
  }

  return (
    <Dialog title="Edit list" onClose={onClose}>
      <form onSubmit={submit} className="mt-4 flex flex-col gap-4">
        <ListFields
          name={name}
          description={description}
          mode={mode}
          assignmentRequired={assignmentRequired}
          newItemsAt={newItemsAt}
          onName={setName}
          onDescription={setDescription}
          onMode={setMode}
          onAssignmentRequired={setAssignmentRequired}
          onNewItemsAt={setNewItemsAt}
        />
        <ListBackgroundFields
          list={list}
          background={background}
          allowPersonal={allowPersonal}
          onBackground={setBackground}
          onAllowPersonal={setAllowPersonal}
        />
        <ErrorMessage error={update.error} />
        <div className="flex justify-end gap-2">
          <button type="button" className={DIALOG_CANCEL} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={update.isPending || name.trim() === ''} className={DIALOG_SUBMIT}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** Asks before a list is deleted with its items. */
export function DeleteListDialog({ list, onClose }: { list: TodoList; onClose: () => void }) {
  const remove = useDeleteList(list)

  return (
    <Dialog title={`Delete ${list.name}?`} onClose={onClose}>
      <p className="mt-2 text-sm text-ink-600">The list is deleted with all its items. This cannot be undone.</p>
      <div className="mt-4 flex flex-col gap-4">
        <ErrorMessage error={remove.error} />
        <div className="flex justify-end gap-2">
          <button type="button" autoFocus className={DIALOG_CANCEL} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            disabled={remove.isPending}
            className={DIALOG_DANGER}
            onClick={() => remove.mutate(undefined, { onSuccess: onClose })}
          >
            Delete list
          </button>
        </div>
      </div>
    </Dialog>
  )
}
