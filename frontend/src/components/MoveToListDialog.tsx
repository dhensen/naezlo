import { useState } from 'react'

import { sameAssignee, useAssignees } from '../items/hooks'
import type { Assignee, Item } from '../items/hooks'
import { listAllows } from '../lists/hooks'
import { useOrganizationLists } from '../orgs/hooks'
import type { OrganizationList } from '../orgs/hooks'
import type { TodoList } from '../projects/hooks'
import { ChoiceDialog } from './ChoiceDialog'
import type { ChoiceGroup } from './ChoiceDialog'
import { ErrorMessage } from './ErrorMessage'

interface MoveToListDialogProps {
  item: Item
  subtasks: Item[]
  /** The list it is in. */
  from: TodoList
  onChoose: (list: OrganizationList) => void
  onClose: () => void
}

/**
 * Pick the list an item goes to: those of the organization where the user may change items, by
 * project. It says who will be taken off the item before it is moved.
 */
export function MoveToListDialog({ item, subtasks, from, onChoose, onClose }: MoveToListDialogProps) {
  const lists = useOrganizationLists(from.organization_id)
  const [chosenId, setChosenId] = useState<string | null>(null)
  const possible = lists.data?.filter((list) => list.id !== from.id && listAllows(list, 'change_items'))
  const chosen = possible?.find((list) => list.id === chosenId)

  const assigned = [item, ...subtasks].filter((each) => each.assignee !== null)
  const asked = chosen !== undefined && assigned.length > 0
  const assignees = useAssignees(chosenId ?? '', asked)
  const goes = (each: Item) =>
    each.assignee !== null && !assignees.data?.some((assignee) => sameAssignee(assignee, each.assignee!))
  const takenOff = asked && assignees.data !== undefined ? assigned.filter(goes) : []

  return (
    <ChoiceDialog
      title={`Move ${item.title} to another list`}
      label="List"
      placeholder="Search by list or project"
      groups={byProject(possible ?? [])}
      notice={
        lists.isPending ? (
          <p role="status" className="text-sm text-ink-500">
            Loading…
          </p>
        ) : possible === undefined ? (
          <ErrorMessage error={lists.error} />
        ) : possible.length === 0 ? (
          <p role="note" className="text-sm text-ink-600">
            There is no other list where you can change items.
          </p>
        ) : undefined
      }
      submitLabel="Move"
      waiting={asked && (assignees.isFetching || assignees.data === undefined)}
      chosenId={chosenId}
      onChoose={setChosenId}
      onSubmit={() => {
        if (chosen !== undefined) {
          onChoose(chosen)
        }
      }}
      onClose={onClose}
    >
      {item.parent_id !== null && <p className="text-sm text-ink-600">It becomes an item of its own there.</p>}
      {subtasks.length > 0 && (
        <p className="text-sm text-ink-600">
          {subtasks.length === 1 ? 'Its subtask goes with it.' : `Its ${subtasks.length} subtasks go with it.`}
        </p>
      )}
      {asked && <ErrorMessage error={assignees.error} />}
      <div aria-live="polite" className="empty:hidden">
        {chosen !== undefined && takenOff.length > 0 && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm wrap-anywhere text-amber-900">
            {names(takenOff)} cannot change items in {chosen.name}. Moving it there leaves{' '}
            {takenOff.length === 1 ? `“${takenOff[0].title}”` : `${takenOff.length} items`} unassigned.
          </p>
        )}
      </div>
    </ChoiceDialog>
  )
}

function byProject(lists: OrganizationList[]): ChoiceGroup[] {
  const groups = new Map<string, ChoiceGroup>()
  for (const list of lists) {
    const group = groups.get(list.project_id) ?? { id: list.project_id, label: list.project_name, choices: [] }
    group.choices.push({ id: list.id, label: list.name })
    groups.set(list.project_id, group)
  }
  return [...groups.values()]
}

/** "Grace Hopper", or "Grace Hopper and Claude (agent)": everyone once. */
function names(items: Item[]): string {
  const everyone: Assignee[] = []
  for (const { assignee } of items) {
    if (assignee !== null && !everyone.some((known) => sameAssignee(known, assignee))) {
      everyone.push(assignee)
    }
  }
  return new Intl.ListFormat('en').format(everyone.map(({ name, kind }) => (kind === 'agent' ? `${name} (agent)` : name)))
}
