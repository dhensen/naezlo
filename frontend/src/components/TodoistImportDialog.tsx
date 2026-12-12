import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { useNavigate } from 'react-router'

import { useTodoistImport } from '../imports/hooks'
import type { TodoistImport } from '../imports/hooks'
import { formatDueDate, isoDay } from '../items/due'
import type { Organization, Project } from '../orgs/hooks'
import { projectPath } from '../orgs/paths'
import { Dialog, DIALOG_CANCEL, DIALOG_INPUT, DIALOG_LABEL, DIALOG_SUBMIT } from './Dialog'
import { ErrorMessage } from './ErrorMessage'

type Reference = 'now' | 'file' | 'pick'

interface TodoistImportDialogProps {
  organization: Organization
  /** Add the lists to this project; without it the import makes a new project. */
  project?: Project
  onClose: () => void
}

function count(amount: number, one: string, many = `${one}s`): string {
  return `${amount} ${amount === 1 ? one : many}`
}

/** "2 lists, 15 items, 2 comments": what the file holds. */
function importSummary(summary: TodoistImport): string {
  return [
    count(summary.lists.length, 'list'),
    count(summary.item_count, 'item'),
    count(summary.comment_count, 'comment'),
  ].join(', ')
}

/**
 * Import a Todoist project from its CSV export: into a new project (the name comes from the
 * file's name, "Home.csv"), or as more lists of `project`. Relative due dates ("tomorrow", "in
 * 3 days") count from today, from the day the file was saved, or from a picked day. The first
 * press shows a preview (a dry run); the second imports and opens the project.
 */
export function TodoistImportDialog({ organization, project, onClose }: TodoistImportDialogProps) {
  const importer = useTodoistImport({ organizationId: organization.id, projectId: project?.id })
  const navigate = useNavigate()
  const id = useId()
  const [file, setFile] = useState<File | null>(null)
  const [name, setName] = useState('')
  const [reference, setReference] = useState<Reference>('now')
  const [picked, setPicked] = useState(() => isoDay(new Date()))
  const [preview, setPreview] = useState<TodoistImport | null>(null)
  const today = isoDay(new Date())
  const fileDay = file === null ? null : isoDay(new Date(file.lastModified))
  const referenceDate = reference === 'now' ? today : reference === 'file' ? (fileDay ?? today) : picked
  const newProject = project === undefined

  /** Any change to what is imported asks for a new preview. */
  function changed() {
    setPreview(null)
    importer.reset()
  }

  function chooseFile(chosen: File | null) {
    setFile(chosen)
    if (chosen !== null) {
      setName(chosen.name.replace(/\.csv$/i, '').trim().slice(0, 200))
    }
    changed()
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    if (file === null) {
      return
    }
    const request = { file, name: name.trim(), referenceDate, dryRun: preview === null }
    importer.mutate(request, {
      onSuccess: (summary) => {
        if (summary.dry_run) {
          setPreview(summary)
          return
        }
        onClose()
        if (summary.project_id !== null) {
          void navigate(projectPath(organization.slug, summary.project_id))
        }
      },
    })
  }

  const options: { value: Reference; label: string; description: string }[] = [
    { value: 'now', label: 'Now', description: `Today, ${formatDueDate(today)}` },
    {
      value: 'file',
      label: "The file's date",
      description:
        fileDay === null ? 'The day the file was downloaded' : `${formatDueDate(fileDay)}, when the file was saved`,
    },
    { value: 'pick', label: 'Pick a date', description: 'A day of your choice' },
  ]

  return (
    <Dialog title="Import from Todoist" onClose={onClose} wide>
      <form onSubmit={submit} className="mt-4 flex flex-col gap-4">
        <p className="text-sm text-ink-600">
          {newProject
            ? 'Makes a new project of a Todoist project: '
            : `Adds the lists of a Todoist project to ${project.name}: `}
          tasks outside a section go to one list, each section becomes a list of its own. Export the project in
          Todoist as a CSV file (the project’s menu, “Import and export”, then “Export as CSV”).
        </p>
        <label className={DIALOG_LABEL}>
          Todoist CSV file
          <input
            type="file"
            name="file"
            accept=".csv,text/csv"
            onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
            className="min-w-0 text-sm font-normal text-ink-800 file:mr-3 file:rounded-lg file:border file:border-ink-300 file:bg-surface file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-ink-700 hover:file:bg-ink-50"
          />
        </label>
        <label className={DIALOG_LABEL}>
          {newProject ? 'Project name' : 'List for tasks outside a section'}
          <input
            type="text"
            name="name"
            required={newProject}
            maxLength={200}
            autoComplete="off"
            placeholder={newProject ? undefined : project.name}
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              changed()
            }}
            className={DIALOG_INPUT}
          />
        </label>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium text-ink-700">Relative dates count from</legend>
          <p className="-mt-1 text-xs text-ink-500">
            Todoist writes “tomorrow” or “in 3 days” as seen on the day of the export.
          </p>
          {options.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-start gap-3 rounded-lg border border-ink-200 px-3 py-2 hover:bg-ink-50 has-checked:border-brand-500 has-checked:bg-brand-50"
            >
              <input
                type="radio"
                name="reference"
                value={option.value}
                checked={reference === option.value}
                onChange={() => {
                  setReference(option.value)
                  changed()
                }}
                aria-labelledby={`${id}-${option.value}-label`}
                aria-describedby={`${id}-${option.value}-description`}
                className="mt-1"
              />
              <span className="flex min-w-0 flex-col">
                <span id={`${id}-${option.value}-label`} className="text-sm font-medium text-ink-900">
                  {option.label}
                </span>
                <span id={`${id}-${option.value}-description`} className="text-sm text-ink-600">
                  {option.description}
                </span>
              </span>
            </label>
          ))}
          {reference === 'pick' && (
            <input
              type="date"
              aria-label="Relative dates count from this date"
              required
              value={picked}
              onChange={(event) => {
                setPicked(event.target.value)
                changed()
              }}
              className={`${DIALOG_INPUT} self-start`}
            />
          )}
        </fieldset>
        {preview !== null && <ImportPreview summary={preview} />}
        <ErrorMessage error={importer.error} />
        <div className="flex justify-end gap-2">
          <button type="button" className={DIALOG_CANCEL} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            disabled={importer.isPending || file === null || (newProject && name.trim() === '')}
            className={DIALOG_SUBMIT}
          >
            {preview === null ? 'Preview' : 'Import'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function PreviewList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="flex flex-col gap-0.5 pl-4 list-disc marker:text-ink-400">
      {children}
    </ul>
  )
}

/** What the import would make: the counts, the lists, and what could not be read. */
function ImportPreview({ summary }: { summary: TodoistImport }) {
  const unreadable = summary.unreadable_dates
  const ref = useRef<HTMLElement>(null)
  // It appears below the form's fields, which may fill the screen: bring it into sight.
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [])
  return (
    <section
      ref={ref}
      aria-label="Preview"
      className="flex flex-col gap-2 rounded-xl border border-ink-200 bg-ink-50 p-3 text-sm">
      <p className="font-medium text-ink-900">
        {summary.lists.length === 0 ? 'The file has no tasks or sections.' : `${importSummary(summary)}.`}
      </p>
      {summary.lists.length > 0 && (
        <PreviewList label="Lists to import">
          {summary.lists.map((list, index) => (
            <li key={index} className="wrap-anywhere text-ink-700">
              {list.name}: {count(list.item_count, 'item')}
            </li>
          ))}
        </PreviewList>
      )}
      {unreadable.length > 0 && (
        <>
          <p className="text-ink-700">
            {unreadable.length === 1 ? '1 date could not be read' : `${unreadable.length} dates could not be read`};
            the item gets it in its notes:
          </p>
          <PreviewList label="Dates that could not be read">
            {unreadable.map((found, index) => (
              <li key={index} className="wrap-anywhere text-ink-700">
                “{found.text}” ({found.title})
              </li>
            ))}
          </PreviewList>
        </>
      )}
      {summary.warnings.length > 0 && (
        <PreviewList label="Remarks">
          {summary.warnings.map((warning, index) => (
            <li key={index} className="wrap-anywhere text-ink-700">
              {warning}
            </li>
          ))}
        </PreviewList>
      )}
    </section>
  )
}
