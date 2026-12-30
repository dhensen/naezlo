import { useState } from 'react'

import { possibleParents } from '../items/hooks'
import type { Item } from '../items/hooks'
import { ChoiceDialog } from './ChoiceDialog'

interface ParentDialogProps {
  item: Item
  /** All items of the list. */
  items: Item[]
  onChoose: (parent: Item) => void
  onClose: () => void
}

/** Pick the item that this one becomes a subtask of; only those it can go under. */
export function ParentDialog({ item, items, onChoose, onClose }: ParentDialogProps) {
  const [chosenId, setChosenId] = useState<string | null>(null)
  const parents = possibleParents(items, item)
  const isSubtask = item.parent_id !== null

  return (
    <ChoiceDialog
      title={isSubtask ? `Move ${item.title} to another item` : `Make ${item.title} a subtask`}
      label="Item"
      placeholder="Search the items of this list"
      groups={[{ id: 'items', choices: parents.map((parent) => ({ id: parent.id, label: parent.title })) }]}
      notice={
        parents.length === 0 ? (
          <p role="note" className="text-sm text-ink-600">
            There is no other item in this list that it can go under.
          </p>
        ) : undefined
      }
      submitLabel={isSubtask ? 'Move' : 'Make a subtask'}
      chosenId={chosenId}
      onChoose={setChosenId}
      onSubmit={(id) => {
        const parent = parents.find((candidate) => candidate.id === id)
        if (parent !== undefined) {
          onChoose(parent)
        }
      }}
      onClose={onClose}
    />
  )
}
