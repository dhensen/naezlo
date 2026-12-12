import { useState } from 'react'
import type { FormEvent } from 'react'

import { useChooseMyListBackground, useChooseMyProjectBackground } from '../backgrounds/hooks'
import type { MyBackground } from '../backgrounds/hooks'
import type { Background } from '../backgrounds/presets'
import type { Project } from '../orgs/hooks'
import type { TodoList } from '../projects/hooks'
import { BackgroundPicker } from './BackgroundPicker'
import type { PickerValue, PlainOption } from './BackgroundPicker'
import { Dialog, DIALOG_CANCEL, DIALOG_SUBMIT } from './Dialog'
import { ErrorMessage } from './ErrorMessage'

const PERSONAL_OPTIONS: readonly PlainOption[] = [
  { value: 'default', label: 'Use the default' },
  { value: 'none', label: 'None' },
]

interface Chooser {
  mutate: (choice: MyBackground, options: { onSuccess: () => void }) => void
  isPending: boolean
  error: unknown
}

interface PageBackground {
  organization_id: string
  effective_background: Background | null
  has_personal_background: boolean
}

function MyBackgroundForm({ page, choose, onClose }: { page: PageBackground; choose: Chooser; onClose: () => void }) {
  const [value, setValue] = useState<PickerValue>(
    page.has_personal_background ? (page.effective_background ?? 'none') : 'default',
  )

  function submit(event: FormEvent) {
    event.preventDefault()
    choose.mutate(value === 'none' ? null : value, { onSuccess: onClose })
  }

  return (
    <form onSubmit={submit} className="mt-2 flex flex-col gap-4">
      <p className="text-sm text-ink-600">Only you see this choice. The default is what everyone else sees.</p>
      <BackgroundPicker
        organizationId={page.organization_id}
        value={value}
        onChange={setValue}
        plainOptions={PERSONAL_OPTIONS}
      />
      <ErrorMessage error={choose.error} />
      <div className="flex justify-end gap-2">
        <button type="button" className={DIALOG_CANCEL} onClick={onClose}>
          Cancel
        </button>
        <button type="submit" disabled={choose.isPending} className={DIALOG_SUBMIT}>
          Save
        </button>
      </div>
    </form>
  )
}

/** The user's own background for a list's page, where the list allows one. */
export function MyListBackgroundDialog({ list, onClose }: { list: TodoList; onClose: () => void }) {
  const choose = useChooseMyListBackground(list)
  return (
    <Dialog title="Your background" onClose={onClose}>
      <MyBackgroundForm page={list} choose={choose} onClose={onClose} />
    </Dialog>
  )
}

/** The user's own background for a project's page, where the project allows one. */
export function MyProjectBackgroundDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const choose = useChooseMyProjectBackground(project)
  return (
    <Dialog title="Your background" onClose={onClose}>
      <MyBackgroundForm page={project} choose={choose} onClose={onClose} />
    </Dialog>
  )
}
