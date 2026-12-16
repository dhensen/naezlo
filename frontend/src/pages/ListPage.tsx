import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'

import { ApiError } from '../api/client'
import { useMe } from '../auth/hooks'
import { ActivityLog } from '../components/ActivityLog'
import { Avatar } from '../components/Avatar'
import { Backdrop } from '../components/Backdrop'
import { useBarePage } from '../components/barePage'
import { DeleteListDialog } from '../components/DeleteListDialog'
import { ErrorMessage } from '../components/ErrorMessage'
import { EditListDialog } from '../components/ListDialogs'
import { FocusItem } from '../components/FocusItem'
import { ItemAgentSession, ItemComments, ItemDueDate, ItemHistory, ItemLinks } from '../components/ItemDetails'
import { ModeBadge, ModeIcon } from '../components/ModeBadge'
import { MyListBackgroundDialog } from '../components/MyBackgroundDialog'
import { ShareListDialog } from '../components/ShareDialogs'
import { useDroppedOrder, useSortableRow } from '../components/sortable'
import { SortableItems } from '../components/SortableItems'
import { TabPanel, Tabs } from '../components/Tabs'
import { useDismiss } from '../components/useDismiss'
import {
  addItem,
  addSubtask,
  doneItemsNewestFirst,
  isUnsaved,
  moveAmongOpen,
  moveAmongSubtasks,
  sameAssignee,
  subtasksOf,
  useAssignees,
  useChangeItems,
  useItems,
  workableItems,
} from '../items/hooks'
import type { Assignee, Item, ItemChange } from '../items/hooks'
import { dueLabel, formatDueDate } from '../items/due'
import { LINKED_ITEM_PARAM } from '../items/links'
import { DISPLAYS } from '../lists/displays'
import type { DisplayInfo, ListDisplay } from '../lists/displays'
import { listAllows, useList, useSetListDisplay } from '../lists/hooks'
import { useCurrentOrganization, useProjects } from '../orgs/hooks'
import type { Organization } from '../orgs/hooks'
import { orgPath, projectPath } from '../orgs/paths'
import type { TodoList } from '../projects/hooks'

const LIST_TABS = [
  { id: 'items', label: 'Items' },
  { id: 'activity', label: 'Activity' },
] as const

/**
 * A list (`/o/:orgSlug/l/:listId`): its name, mode, project and items. Its admins also get
 * the "Activity" tab with the audit log (`?tab=activity`). In the focus display the page is
 * bare: the list's name, its menu and the one item, without the app around it, until the user
 * asks for all items.
 */
export function ListPage() {
  const { organization } = useCurrentOrganization()
  const { listId } = useParams()
  if (organization === null || listId === undefined) {
    return null
  }
  // Keyed, so what is being typed or edited does not move along to another list.
  return <ListView key={listId} organization={organization} listId={listId} />
}

function ListView({ organization, listId }: { organization: Organization; listId: string }) {
  const list = useList(listId)
  const items = useItems(listId)
  const projects = useProjects(organization.id)
  const [sharing, setSharing] = useState(false)
  const [editing, setEditing] = useState(false)
  const [choosingBackground, setChoosingBackground] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  // In the focus display: whether the user asked for the whole list (and the page around it).
  // A link to an item (`?item=<id>`) shows the whole list, with that item's details open.
  const [allShown, setAllShown] = useState(() => searchParams.has(LINKED_ITEM_PARAM))

  const notFound =
    (list.error instanceof ApiError && (list.error.status === 404 || list.error.status === 422)) ||
    // A list of another organization does not belong under this one's address.
    (list.data !== undefined && list.data.organization_id !== organization.id)
  // "List not found" keeps the app around it (also when a list that was open is deleted).
  const bare = list.data?.display === 'focus' && !notFound && !allShown
  useBarePage(bare)
  if (notFound) {
    return (
      <main className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">List not found</h1>
        <p className="text-ink-600">It does not exist, or you have no access to it.</p>
        <Link to={orgPath(organization.slug)} className="text-ink-600 underline">
          Back to {organization.name}
        </Link>
      </main>
    )
  }
  if (list.data === undefined) {
    return (
      <main className="flex flex-1 flex-col gap-4 p-4 sm:p-6">
        {list.isPending && (
          <p role="status" className="text-ink-500">
            Loading…
          </p>
        )}
        <ErrorMessage error={list.error} />
      </main>
    )
  }

  const current = list.data
  const canChange = listAllows(current, 'change_items')
  // The audit log is for the list's admins; everyone else has no tabs at all.
  const canAdminister = listAllows(current, 'administer')
  const canEdit = listAllows(current, 'edit_list')
  const tab = canAdminister && !bare && searchParams.get('tab') === 'activity' ? 'activity' : 'items'
  const itemsView = (
    <>
      {!canChange && !bare && (
        <p role="note" className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 text-sm text-ink-700">
          {current.mode === 'ai_only'
            ? 'AI agents manage this list. You can read it, but not change its items.'
            : 'You can read this list, but not change its items.'}
        </p>
      )}
      {canChange && current.assignment_required && !bare && (
        <p role="note" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Only the assignee can complete an item in this list. Pick an item up before you start on it, so nobody else
          does the same work.
        </p>
      )}
      {items.isPending && (
        <p role="status" className="text-sm text-ink-500">
          Loading…
        </p>
      )}
      <ErrorMessage error={items.error} />
      {items.data && (
        <ItemsSection
          list={current}
          items={items.data}
          canChange={canChange}
          allShown={allShown}
          onShowAll={(shown) => {
            setAllShown(shown)
            // "Show all items" is about the items: not the Activity tab the address may still name.
            if (shown && searchParams.has('tab')) {
              setSearchParams({}, { replace: true })
            }
          }}
        />
      )}
    </>
  )
  // Someone with a grant on the list alone cannot open the project: no link for them.
  const projectIsVisible = projects.data?.some((project) => project.id === current.project_id) ?? false

  const page = (
    <main
      className={`flex w-full max-w-3xl flex-1 flex-col gap-5 mx-auto p-4 sm:px-8 sm:py-8 ${
        current.display === 'dyslexia' ? 'easy-read' : ''
      }`}
    >
      <header className="flex flex-col gap-1">
        {!bare && (
          <p className="text-sm font-medium text-ink-500">
            <span className="sr-only">Project: </span>
            {projectIsVisible ? (
              <Link
                to={projectPath(organization.slug, current.project_id)}
                className="underline decoration-ink-300 underline-offset-4 hover:text-ink-900 hover:decoration-ink-500"
              >
                {current.project_name}
              </Link>
            ) : (
              current.project_name
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="min-w-0 text-2xl font-semibold tracking-tight wrap-anywhere sm:text-3xl">{current.name}</h1>
          {!bare && <ModeBadge mode={current.mode} />}
          {current.assignment_required && !bare && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">
              Assignment required
            </span>
          )}
          <div className="ml-auto flex items-center gap-2">
            {canEdit && !bare && (
              <button
                type="button"
                className="min-h-9 rounded-lg border border-ink-300 bg-surface px-3 py-1.5 text-sm font-semibold text-ink-800 shadow-card hover:bg-ink-50 sm:min-h-0"
                onClick={() => setEditing(true)}
              >
                Edit list
              </button>
            )}
            {canAdminister && !bare && (
              <button
                type="button"
                className="min-h-9 rounded-lg border border-ink-300 bg-surface px-3 py-1.5 text-sm font-semibold text-ink-800 shadow-card hover:bg-ink-50 sm:min-h-0"
                onClick={() => setSharing(true)}
              >
                Share
              </button>
            )}
            <ListMenu
              list={current}
              onDisplayChosen={() => setAllShown(false)}
              onChooseBackground={() => setChoosingBackground(true)}
              onDelete={canAdminister && !bare ? () => setDeleting(true) : null}
            />
          </div>
        </div>
        {current.description !== null && !bare && (
          <p className="break-words whitespace-pre-line text-ink-600">{current.description}</p>
        )}
      </header>
      {canAdminister ? (
        <>
          {!bare && (
            <Tabs
              label="Views of this list"
              tabs={LIST_TABS}
              selected={tab}
              onSelect={(id) => setSearchParams(id === 'items' ? {} : { tab: id }, { replace: true })}
            />
          )}
          <TabPanel tab={tab} className="flex flex-col gap-5">
            {tab === 'activity' ? <ActivityLog scope={{ kind: 'list', id: current.id }} /> : itemsView}
          </TabPanel>
        </>
      ) : (
        itemsView
      )}
      {sharing && <ShareListDialog list={current} onClose={() => setSharing(false)} />}
      {editing && <EditListDialog list={current} onClose={() => setEditing(false)} />}
      {choosingBackground && <MyListBackgroundDialog list={current} onClose={() => setChoosingBackground(false)} />}
      {deleting && (
        <DeleteListDialog
          list={current}
          onClose={() => setDeleting(false)}
          onDeleted={() =>
            void navigate(
              projectIsVisible ? projectPath(organization.slug, current.project_id) : orgPath(organization.slug),
              { replace: true },
            )
          }
        />
      )}
    </main>
  )
  return <Backdrop background={current.effective_background}>{page}</Backdrop>
}

const TEXT_INPUT =
  'rounded-lg border border-ink-300 bg-surface px-3 py-2 text-ink-900 placeholder:text-ink-400 focus:border-brand-500 focus:ring-3 focus:ring-brand-500/15 focus:outline-none'
// At phone width a row button is at least 36px in both directions: big enough for a thumb.
const ROW_BUTTON_SIZE = 'inline-flex min-h-9 min-w-9 items-center justify-center gap-1 sm:min-h-0 sm:min-w-0'
const SMALL_BUTTON = `${ROW_BUTTON_SIZE} rounded-lg px-2 py-1 text-sm font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900 disabled:text-ink-300 disabled:hover:bg-transparent sm:size-8 sm:p-0 sm:text-ink-500`
// The same with words in it, which need their room.
const SMALL_TEXT_BUTTON = `${ROW_BUTTON_SIZE} rounded-lg px-2 py-1 text-sm font-medium text-ink-600 hover:bg-ink-100 hover:text-ink-900`
interface ListMenuProps {
  list: TodoList
  onDisplayChosen: () => void
  /** "Background…": the user's own background, where the list allows one. */
  onChooseBackground: () => void
  /** "Delete list…", for those who may. */
  onDelete: (() => void) | null
}

/**
 * The "⋯" menu of the list's page. It holds the display: how the page is shown to the user,
 * their own choice, which nobody else sees, and where allowed their own background. Everyone
 * who can read the list gets it, readers included, also on the bare page of the focus display
 * (it is the way back out). For the list's admins it ends with deleting the list.
 */
function ListMenu({ list, onDisplayChosen, onChooseBackground, onDelete }: ListMenuProps) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const setDisplay = useSetListDisplay(list)
  useDismiss(
    menu,
    open,
    useCallback(() => setOpen(false), []),
  )

  // Arrow keys in the radio group check the next display: that one is saved, but the menu stays
  // open so a keyboard user can go on to the one they want (Escape or Tab closes it).
  const byArrowKey = useRef(false)

  function choose(display: ListDisplay) {
    if (!byArrowKey.current) {
      setOpen(false)
    }
    byArrowKey.current = false
    onDisplayChosen()
    setDisplay.mutate(display)
  }

  return (
    <div ref={menu} className="relative">
      <button
        type="button"
        aria-label="List options"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={menuId}
        className={`flex size-9 items-center justify-center rounded-lg text-ink-500 hover:bg-ink-100 hover:text-ink-900 ${
          open ? 'bg-ink-100 text-ink-900' : ''
        }`}
        onClick={() => setOpen((value) => !value)}
      >
        <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="size-5">
          <circle cx="3" cy="8" r="1.4" />
          <circle cx="8" cy="8" r="1.4" />
          <circle cx="13" cy="8" r="1.4" />
        </svg>
      </button>
      {open && (
        <div
          id={menuId}
          className="absolute right-0 z-10 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-ink-200 bg-surface p-2 shadow-float"
        >
          <fieldset
            className="flex flex-col gap-0.5"
            onKeyDown={(event) => {
              byArrowKey.current = event.key.startsWith('Arrow')
            }}
            onPointerDown={() => {
              byArrowKey.current = false
            }}
          >
            <legend className="px-2 pt-1 pb-1.5 text-sm font-semibold text-ink-900">Display</legend>
            {DISPLAYS.map((option) => (
              <DisplayOption
                key={option.display}
                option={option}
                checked={option.display === list.display}
                onChoose={() => choose(option.display)}
              />
            ))}
            <p className="px-2 pt-1.5 pb-1 text-xs text-ink-500">Only you see this choice.</p>
          </fieldset>
          {list.personal_background_allowed && (
            <div className="mt-1 border-t border-ink-100 pt-1">
              <button
                type="button"
                className="flex min-h-9 w-full items-center rounded-lg px-2 py-2 text-left text-sm font-medium text-ink-900 hover:bg-ink-50"
                onClick={() => {
                  setOpen(false)
                  onChooseBackground()
                }}
              >
                Background…
              </button>
            </div>
          )}
          {onDelete !== null && (
            <div className="mt-1 border-t border-ink-100 pt-1">
              <button
                type="button"
                className="flex min-h-9 w-full items-center rounded-lg px-2 py-2 text-left text-sm font-medium text-ink-900 hover:bg-red-50 hover:text-red-700"
                onClick={() => {
                  setOpen(false)
                  onDelete()
                }}
              >
                Delete list…
              </button>
            </div>
          )}
        </div>
      )}
      {setDisplay.error && (
        <span className="sr-only" role="alert">
          The display could not be saved.
        </span>
      )}
    </div>
  )
}

function DisplayOption({ option, checked, onChoose }: { option: DisplayInfo; checked: boolean; onChoose: () => void }) {
  const id = useId()
  return (
    <label
      className={`flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-2 hover:bg-ink-50 ${checked ? 'bg-brand-50/60' : ''}`}
    >
      <input
        type="radio"
        name="list-display"
        checked={checked}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-explanation`}
        onChange={onChoose}
        className="mt-1 accent-brand-600"
      />
      <span className="flex flex-col gap-0.5">
        <span id={`${id}-label`} className="text-sm font-medium text-ink-900">
          {option.label}
        </span>
        <span id={`${id}-explanation`} className="text-xs text-ink-500">
          {option.explanation}
        </span>
      </span>
    </label>
  )
}

const SMALL_DANGER_BUTTON = `${ROW_BUTTON_SIZE} rounded-lg px-2 py-1 text-sm font-medium text-red-700 hover:bg-red-50 disabled:text-red-300`
// The bin of a row: quiet until the pointer is on it. At phone width it has the word, in red.
const ROW_DELETE_BUTTON = `${ROW_BUTTON_SIZE} rounded-lg px-2 py-1 text-sm font-medium text-red-700 hover:bg-red-50 disabled:text-ink-300 sm:size-8 sm:p-0 sm:text-ink-500 sm:hover:text-red-700`
const ITEM_LIST = 'item-list divide-y divide-ink-200 rounded-xl border border-ink-200 bg-surface shadow-card'

/** Where "Move to top" and "Move to bottom" put an item. */
type End = 'top' | 'bottom'

interface ItemsSectionProps {
  list: TodoList
  items: Item[]
  canChange: boolean
  /** In the focus display: whether the whole list is shown below the card. */
  allShown: boolean
  onShowAll: (shown: boolean) => void
}

function ItemsSection({ list, items, canChange, allShown, onShowAll }: ItemsSectionProps) {
  const me = useMe()
  const [error, setError] = useState<unknown>(null)
  const userId = me.data?.user.id ?? ''
  const change = useChangeItems(list, { id: userId, name: me.data?.user.name ?? '' }, setError)
  const canComment = listAllows(list, 'comment')
  // Who an item can be given to; only someone who changes items needs to know.
  const assignees = useAssignees(list.id, canChange)
  const assignment: Assignment = {
    required: list.assignment_required,
    userId,
    assignees: assignees.data ?? [],
    me: assignees.data?.find((assignee) => assignee.kind === 'user' && assignee.id === userId) ?? null,
  }
  const [title, setTitle] = useState('')
  // A link to an item (`?item=<id>`): its details open, and the "Done" section for a done one.
  const [searchParams] = useSearchParams()
  const linkedId = searchParams.get(LINKED_ITEM_PARAM)
  const linkedItem = linkedId === null ? undefined : items.find((item) => item.id === linkedId)
  // A subtask is shown with its item, which can be open while the subtask is done.
  const linkedRow = items.find((item) => item.id === linkedItem?.parent_id) ?? linkedItem
  const [doneShown, setDoneShown] = useState(linkedRow?.status === 'done')
  const [doneShownFor, setDoneShownFor] = useState(linkedId)
  if (doneShownFor !== linkedId) {
    setDoneShownFor(linkedId)
    if (linkedRow?.status === 'done') {
      setDoneShown(true)
    }
  }
  // The focus display: one item, the others (and adding one) behind "Show all items".
  const focused = list.display === 'focus'
  const [skipped, setSkipped] = useState<string[]>([])
  // After "Done" or "Not now" the keyboard focus goes to the next item (or to "Everything is
  // done."), so it is not lost with the button that was pressed.
  const focusNext = useRef(false)
  const nowTitle = useRef<HTMLHeadingElement>(null)
  const allDone = useRef<HTMLParagraphElement>(null)
  const allItemsId = useId()
  const addInput = useRef<HTMLInputElement>(null)
  const openList = useRef<HTMLUListElement>(null)
  const doneListId = useId()

  // The rows of the list; subtasks are shown in the row of their item.
  const topLevel = items.filter((item) => item.parent_id === null)
  const open = topLevel.filter((item) => item.status === 'open')
  // The last one done on top: what was just ticked off is easy to find again.
  const done = doneItemsNewestFirst(topLevel)
  // Subtasks count as the items they are, as in the numbers of the sidebar.
  const doneCount = items.filter((item) => item.status === 'done').length

  // "Not now" puts an item behind the others for this visit only; the list's order stays.
  const workable = workableItems(items)
  const notSkipped = workable.filter((item) => !skipped.includes(item.id))
  const now = focused ? (notSkipped[0] ?? workable[0]) : undefined
  const nowIsMine =
    now !== undefined && now.assignee !== null && sameAssignee(now.assignee, { kind: 'user', id: userId })
  const listShown = !focused || allShown

  useLayoutEffect(() => {
    if (focusNext.current) {
      focusNext.current = false
      ;(nowTitle.current ?? allDone.current)?.focus()
    }
  }, [now?.id])

  /** "Not now": the next item that was not put off yet. Once all of them were, a new round
   * starts after this one (which may be an item from the old round, when items were done). */
  function skip(item: Item) {
    const putOff = notSkipped.some((candidate) => candidate.id === item.id)
    setSkipped(!putOff ? [item.id] : notSkipped.length <= 1 ? [] : [...skipped, item.id])
  }

  /** A press on the card: the change, then the keyboard focus to what comes next. */
  function onCard(action: () => void) {
    return () => {
      focusNext.current = true
      action()
    }
  }

  function apply(itemChange: ItemChange) {
    setError(null)
    change.mutate(itemChange)
  }

  function add(event: FormEvent) {
    event.preventDefault()
    if (title.trim() !== '') {
      apply(addItem(list.id, title, list.new_items_at))
      setTitle('')
    }
    // Also after a click on "Add": ready for the next one.
    addInput.current?.focus()
  }

  // The order is changed in the list view, not in the focus display. While an item is not
  // stored yet nothing moves: a move could name it as the item to go before.
  const reorderable = canChange && !focused
  const movesPaused = items.some(isUnsaved)
  const [shownOpen, dropped] = useDroppedOrder(open)

  // A moved row is put back into the page, which can take the keyboard focus away from the
  // button that was pressed: give it back once the new order is shown. At the top or the
  // bottom that button is switched off, so the row's drag handle gets it.
  const moved = useRef<{ id: string; end: End } | null>(null)
  useLayoutEffect(() => {
    if (moved.current === null) {
      return
    }
    const { id, end } = moved.current
    moved.current = null
    const button = (wanted: string) =>
      openList.current?.querySelector<HTMLButtonElement>(`button[data-move="${id}:${wanted}"]:not(:disabled)`)
    ;(button(end) ?? button('handle'))?.focus()
  }, [items])

  /** One open item to another place among the open ones; the done ones keep theirs. */
  function move(item: Item, index: number, end?: End) {
    const itemChange = moveAmongOpen(items, item, index)
    if (itemChange !== null) {
      moved.current = end === undefined ? null : { id: item.id, end }
      apply(itemChange)
    }
  }

  /** A subtask to another place among the subtasks of its item. */
  function moveSubtask(subtask: Item, index: number, end?: End) {
    const itemChange = moveAmongSubtasks(items, subtask, index)
    if (itemChange !== null) {
      moved.current = end === undefined ? null : { id: subtask.id, end }
      apply(itemChange)
    }
  }

  /** What the row of an item (open or done) needs. */
  function rowProps(item: Item) {
    return {
      item,
      linked: item.id === linkedId,
      canChange,
      canComment,
      assignment,
      onChange: apply,
      subtasks: {
        items: subtasksOf(items, item),
        linkedId,
        // The order of what is done does not matter any more.
        reorderable: reorderable && item.status === 'open',
        paused: movesPaused,
        onMove: moveSubtask,
      },
    }
  }

  const openRows = (
    <ul ref={openList} aria-label="Open items" className={ITEM_LIST}>
      {shownOpen.map((item, index) => {
        return reorderable ? (
          <SortableItemRow
            key={item.id}
            {...rowProps(item)}
            paused={movesPaused}
            first={index === 0}
            last={index === shownOpen.length - 1}
            onMoveTo={(end) => move(item, end === 'top' ? 0 : open.length - 1, end)}
          />
        ) : (
          <ItemRow key={item.id} {...rowProps(item)} />
        )
      })}
    </ul>
  )

  return (
    <section aria-label="Items" className="flex flex-col gap-4">
      {canChange && listShown && (
        <form onSubmit={add} className="flex gap-2">
          <input
            ref={addInput}
            type="text"
            aria-label="Add an item"
            placeholder="Add an item…"
            maxLength={500}
            autoComplete="off"
            enterKeyHint="done"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            className={`min-w-0 flex-1 ${TEXT_INPUT}`}
          />
          <button
            type="submit"
            className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-on-fill shadow-card hover:bg-primary-hover"
          >
            Add
          </button>
        </form>
      )}
      <ErrorMessage error={error}>
        <button type="button" className="shrink-0 font-medium underline" onClick={() => setError(null)}>
          Dismiss
        </button>
      </ErrorMessage>
      {linkedId !== null && linkedItem === undefined && (
        <p role="note" className="rounded-lg border border-ink-200 bg-ink-50 px-3 py-2 text-sm text-ink-700">
          That item is not in this list any more.
        </p>
      )}
      {items.length === 0 && (
        <p className="rounded-xl border border-dashed border-ink-300 px-4 py-8 text-center text-ink-600">
          This list has no items yet.
        </p>
      )}
      {items.length > 0 && listShown && (
        <p className="flex items-center gap-3 text-sm text-ink-600">
          <span className="tabular-nums">
            {doneCount} of {items.length} done
          </span>
          <span aria-hidden="true" className="h-1.5 w-24 overflow-hidden rounded-full bg-ink-200">
            <span
              className="block h-full rounded-full bg-mint-500 transition-[width] duration-300"
              style={{ width: `${(doneCount / items.length) * 100}%` }}
            />
          </span>
        </p>
      )}
      {items.length > 0 && open.length === 0 && (
        <p ref={allDone} tabIndex={-1} className="text-ink-600 outline-none">
          Everything is done.
        </p>
      )}
      {now !== undefined && (
        <FocusItem
          key={now.id}
          item={now}
          partOf={items.find((item) => item.id === now.parent_id)?.title}
          titleRef={nowTitle}
          waiting={items.length - doneCount - 1}
          onDone={
            canChange && !isUnsaved(now) && (!assignment.required || nowIsMine)
              ? onCard(() => apply({ kind: 'update', item: now, patch: { status: 'done' } }))
              : undefined
          }
          onPickUp={
            canChange && !isUnsaved(now) && assignment.required && now.assignee === null && assignment.me !== null
              ? () => apply({ kind: 'assign', item: now, assignee: assignment.me })
              : undefined
          }
          onSkip={workable.length > 1 ? onCard(() => skip(now)) : undefined}
        />
      )}
      {/* Also for an empty list: the add field is behind it. */}
      {focused && (
        <button
          type="button"
          aria-expanded={allShown}
          aria-controls={allItemsId}
          className="flex min-h-9 items-center self-center rounded-lg px-3 py-1 text-sm font-medium text-ink-500 hover:bg-ink-100 hover:text-ink-900"
          onClick={() => onShowAll(!allShown)}
        >
          {allShown ? 'Hide the other items' : 'Show all items'}
        </button>
      )}
      {listShown && (
        <div id={allItemsId} className="contents">
          {open.length > 0 &&
            (reorderable ? (
              <SortableItems
                items={shownOpen}
                nameOf={(item) => item.title}
                onMove={(item, index) => {
                  dropped(item, index)
                  move(item, index)
                }}
              >
                {openRows}
              </SortableItems>
            ) : (
              openRows
            ))}
          {done.length > 0 && (
            <div className="flex flex-col gap-2">
              <button
                type="button"
                aria-expanded={doneShown}
                aria-controls={doneListId}
                className="flex min-h-9 items-center gap-1.5 self-start rounded-lg px-2 py-1 text-sm font-semibold text-ink-700 hover:bg-ink-100 sm:min-h-0"
                onClick={() => setDoneShown(!doneShown)}
              >
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className={`size-3.5 transition-transform ${doneShown ? 'rotate-90' : ''}`}
                >
                  <path d="M6 3.5 10.5 8 6 12.5" />
                </svg>
                Done ({done.length})
              </button>
              {doneShown && (
                <ul id={doneListId} aria-label="Done items" className={ITEM_LIST}>
                  {done.map((item) => (
                    <ItemRow key={item.id} {...rowProps(item)} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

/** What the rows need to know about assigning items in this list. */
interface Assignment {
  /** Only the assignee can complete an item. */
  required: boolean
  userId: string
  /** Everyone an item can be given to; empty until it is known. */
  assignees: Assignee[]
  /** The user as an assignee; null when they cannot be one (or it is not known yet). */
  me: Assignee | null
}

interface ItemRowProps {
  item: Item
  /** The item the address links to (`?item=<id>`): details open, scrolled to, lit up once. */
  linked?: boolean
  canChange: boolean
  /** Whether the user may add a comment to the item. */
  canComment: boolean
  assignment: Assignment
  onChange: (change: ItemChange) => void
  /** Only for an open item where the order can be changed: only open items have an order to work through. */
  moves?: RowMoves
  /** The item's subtasks; left out for a row that is a subtask itself. */
  subtasks?: Subtasks
}

/** The subtasks of an item, for its row. */
interface Subtasks {
  items: Item[]
  linkedId: string | null
  reorderable: boolean
  /** Nothing moves for now (an item is not stored yet). */
  paused: boolean
  /** Put the subtask at this index among the subtasks; `end` when a button put it there. */
  onMove: (subtask: Item, index: number, end?: End) => void
}

/** What a row needs to be moved: its drag handle and "Move to top" / "Move to bottom". */
interface RowMoves {
  sortable: ReturnType<typeof useSortableRow>
  /** Nothing moves for now (an item is not stored yet). */
  paused: boolean
  first: boolean
  last: boolean
  onMoveTo: (end: End) => void
}

interface SortableItemRowProps extends Omit<ItemRowProps, 'moves'>, Omit<RowMoves, 'sortable'> {}

/** An open item that can be dragged to another place, inside `SortableItems`. */
function SortableItemRow({ paused, first, last, onMoveTo, ...row }: SortableItemRowProps) {
  const sortable = useSortableRow(row.item.id, paused || isUnsaved(row.item))
  return <ItemRow {...row} moves={{ sortable, paused, first, last, onMoveTo }} />
}

interface SubtaskListProps {
  item: Item
  subtasks: Subtasks
  row: Omit<ItemRowProps, 'item' | 'linked' | 'moves' | 'subtasks'>
}

/** The subtasks of an item under its row, in their order; done ones stay in their place. */
function SubtaskList({ item, subtasks, row }: SubtaskListProps) {
  const [shown, dropped] = useDroppedOrder(subtasks.items)
  const rows = (
    <ul aria-label={`Subtasks of ${item.title}`} className="ml-3 border-l-2 border-ink-100 pl-1 sm:ml-7 sm:pl-2">
      {shown.map((subtask, index) => {
        const props = { ...row, item: subtask, linked: subtask.id === subtasks.linkedId }
        return subtasks.reorderable ? (
          <SortableItemRow
            key={subtask.id}
            {...props}
            paused={subtasks.paused}
            first={index === 0}
            last={index === shown.length - 1}
            onMoveTo={(end) => subtasks.onMove(subtask, end === 'top' ? 0 : shown.length - 1, end)}
          />
        ) : (
          <ItemRow key={subtask.id} {...props} />
        )
      })}
    </ul>
  )
  return subtasks.reorderable ? (
    <SortableItems
      items={shown}
      nameOf={(subtask) => subtask.title}
      onMove={(subtask, index) => {
        dropped(subtask, index)
        subtasks.onMove(subtask, index)
      }}
    >
      {rows}
    </SortableItems>
  ) : (
    rows
  )
}

/** A field to add subtasks one after another; Escape or "Close" ends it. */
function AddSubtask({ item, onAdd, onClose }: { item: Item; onAdd: (title: string) => void; onClose: () => void }) {
  const [title, setTitle] = useState('')
  const input = useRef<HTMLInputElement>(null)

  function add(event: FormEvent) {
    event.preventDefault()
    if (title.trim() !== '') {
      onAdd(title)
      setTitle('')
    }
    input.current?.focus()
  }

  return (
    <form onSubmit={add} className="ml-3 flex flex-wrap gap-2 sm:ml-9">
      <input
        ref={input}
        type="text"
        aria-label={`New subtask of ${item.title}`}
        placeholder="Add a subtask…"
        autoFocus
        maxLength={500}
        autoComplete="off"
        enterKeyHint="done"
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            onClose()
          }
        }}
        className={`min-w-0 flex-1 py-1 text-sm ${TEXT_INPUT}`}
      />
      <button
        type="submit"
        className="min-h-9 rounded-lg bg-primary px-3 py-1 text-sm font-medium text-on-fill hover:bg-primary-hover"
      >
        Add
      </button>
      <button type="button" className={SMALL_TEXT_BUTTON} onClick={onClose}>
        Close
      </button>
    </form>
  )
}

function ItemRow({ item, linked = false, canChange, canComment, assignment, onChange, moves, subtasks }: ItemRowProps) {
  // The item's details under the row: its notes, who added (and completed) it, its comments.
  const [notesShown, setNotesShown] = useState(linked)
  const [notesShownFor, setNotesShownFor] = useState(linked)
  if (notesShownFor !== linked) {
    setNotesShownFor(linked)
    if (linked) {
      setNotesShown(true)
    }
  }
  const row = useRef<HTMLLIElement>(null)
  useEffect(() => {
    if (linked) {
      row.current?.scrollIntoView({ block: 'center' })
    }
  }, [linked])
  const [confirming, setConfirming] = useState(false)
  // At phone width moving and deleting wait behind "More"; wider screens always show them.
  const [moreShown, setMoreShown] = useState(false)
  const notesId = useId()
  const moreId = useId()
  const subtasksId = useId()
  const done = item.status === 'done'
  const [subtasksShown, setSubtasksShown] = useState(true)
  const [addingSubtasks, setAddingSubtasks] = useState(false)
  const addSubtaskButton = useRef<HTMLButtonElement>(null)
  // Ticking an item with open subtasks asks first: it can only be done when they are.
  const [completingAll, setCompletingAll] = useState(false)
  const subtaskItems = subtasks?.items ?? []
  const openSubtasks = subtaskItems.filter((subtask) => subtask.status === 'open')
  // Not stored yet, so there is no id to send a change for: its controls wait.
  const waiting = isUnsaved(item)
  const titleStyle = done ? 'text-ink-500 line-through decoration-ink-300' : 'font-medium text-ink-900'
  const mine = item.assignee !== null && sameAssignee(item.assignee, { kind: 'user', id: assignment.userId })
  // Where assignment is required only the assignee ticks an item off; anyone reopens it.
  const canTick = canChange && (done || !assignment.required || mine)
  const canCompleteAll = openSubtasks.every(
    (subtask) =>
      !isUnsaved(subtask) &&
      (!assignment.required ||
        (subtask.assignee !== null && sameAssignee(subtask.assignee, { kind: 'user', id: assignment.userId }))),
  )
  // On the row of a subtask nobody works on, the assignee waits in the details: a short step
  // stays one line.
  const assigneeInDetails = subtasks === undefined && item.assignee === null && !assignment.required

  const dragging = moves?.sortable.dragging ?? false
  // The row is both the target of a link (scrolled to) and, for an open item, a sortable row.
  const sortableRef = moves?.sortable.rowRef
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
      style={moves?.sortable.style}
      aria-busy={waiting || undefined}
      className={`reveal-group flex flex-col gap-2 ${subtasks === undefined ? 'px-2 py-1' : 'px-3 py-3 sm:px-4'} ${
        dragging ? 'relative z-10 rounded-lg bg-surface shadow-float ring-1 ring-ink-200' : ''
      } ${linked ? 'animate-linked first:rounded-t-xl last:rounded-b-xl' : ''}`}
    >
      <div className="flex items-start gap-x-1">
        {moves && (
          // Only the handle starts a drag (`touch-none`): a finger anywhere else scrolls the page.
          <button
            type="button"
            {...moves.sortable.handle}
            aria-label={`Move ${item.title}`}
            title="Drag to move"
            data-move={`${item.id}:handle`}
            className={`-my-1 -ml-2 flex h-9 w-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-ink-400 hover:bg-ink-100 hover:text-ink-700 aria-disabled:cursor-default aria-disabled:hover:bg-transparent sm:-ml-3 sm:h-8 sm:w-6 ${
              dragging ? 'cursor-grabbing bg-ink-100 text-ink-700' : 'reveal'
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
        {canTick ? (
          // The label is the part that is pressed: 40px, around a much smaller box.
          <label
            className={`-my-1.5 flex size-10 shrink-0 cursor-pointer items-center justify-center ${moves ? '-ml-1' : '-ml-2'}`}
          >
            <input
              type="checkbox"
              aria-label={`Mark ${item.title} as done`}
              checked={done}
              disabled={waiting}
              onChange={() => {
                if (!done && openSubtasks.length > 0) {
                  setCompletingAll(true)
                } else {
                  onChange({ kind: 'update', item, patch: { status: done ? 'open' : 'done' } })
                }
              }}
              className="tick size-5"
            />
          </label>
        ) : (
          <span className={`-ml-2 flex h-7 w-10 shrink-0 items-center justify-center ${done ? 'text-mint-600' : 'text-ink-400'}`}>
            <span aria-hidden="true">{done ? '✓' : '○'}</span>
            <span className="sr-only">{done ? 'Done:' : 'Open:'}</span>
          </span>
        )}
        {/*
          At phone width the title has the whole line. Below it stand the assignee and
          "Notes", with the rest behind "More" on a line of its own; a subtask without an
          assignee keeps them next to its title as long as they fit. From `sm` everything is
          shown, to the right of the title.
        */}
        <div
          className={`flex min-w-0 flex-1 ${assigneeInDetails ? 'flex-wrap' : 'flex-col'} gap-1 sm:grid sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-x-0.5`}
        >
          <div
            className={`flex min-w-0 flex-col items-start gap-1 sm:col-start-1 sm:mr-3 ${
              assigneeInDetails ? 'flex-[1_1_7rem]' : ''
            }`}
          >
            {canChange && !waiting ? (
              <EditableTitle
                item={item}
                className={titleStyle}
                onSave={(title) => onChange({ kind: 'update', item, patch: { title } })}
              />
            ) : (
              <span data-title className={`px-1 py-0.5 wrap-anywhere ${titleStyle}`}>
                {item.title}
              </span>
            )}
            {(item.created_by.kind === 'agent' || (done && item.completed_by?.kind === 'agent')) && (
              <span className="flex flex-wrap gap-1 px-1">
                {item.created_by.kind === 'agent' && <AgentMarker>Added by an agent</AgentMarker>}
                {done && item.completed_by?.kind === 'agent' && <AgentMarker>Completed by an agent</AgentMarker>}
              </span>
            )}
          </div>
          <div className="flex items-start gap-x-2 sm:contents">
            <div className="min-w-0 flex-1 sm:col-start-1 sm:row-start-2 sm:mr-3">
              {canChange && !waiting && !assigneeInDetails ? (
                <AssigneeControl item={item} assignment={assignment} mine={mine} onChange={onChange} />
              ) : (
                item.assignee !== null && (
                  <span className="flex min-h-9 items-center gap-1.5 px-1 text-sm text-ink-600 sm:min-h-0 sm:text-xs">
                    <Avatar name={item.assignee.name} kind={item.assignee.kind} className="size-5" />
                    Assigned to {item.assignee.name}
                    {item.assignee.kind === 'agent' && ' (agent)'}
                  </span>
                )
              )}
            </div>
            <div className="flex shrink-0 items-center gap-0.5 sm:col-start-2 sm:row-start-1">
              {subtaskItems.length > 0 && (
                <button
                  type="button"
                  aria-label={`Subtasks of ${item.title}: ${subtaskItems.length - openSubtasks.length} of ${subtaskItems.length} done`}
                  aria-expanded={subtasksShown}
                  aria-controls={subtasksId}
                  title={subtasksShown ? 'Hide subtasks' : 'Show subtasks'}
                  className={`${ROW_BUTTON_SIZE} rounded-lg px-1 py-1 text-xs font-medium text-ink-500 tabular-nums hover:bg-ink-100 hover:text-ink-900 sm:h-8`}
                  onClick={() => setSubtasksShown(!subtasksShown)}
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
              {item.comment_count > 0 && (
                <span
                  role="img"
                  aria-label={item.comment_count === 1 ? '1 comment' : `${item.comment_count} comments`}
                  title={item.comment_count === 1 ? '1 comment' : `${item.comment_count} comments`}
                  className="inline-flex items-center gap-0.5 px-1 text-xs font-medium text-ink-500 tabular-nums"
                >
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinejoin="round"
                    aria-hidden="true"
                    className="size-3.5"
                  >
                    <path d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7l-3 2.5v-2.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z" />
                  </svg>
                  {item.comment_count}
                </span>
              )}
              {!waiting && (
                <button
                  type="button"
                  aria-label={`Details of ${item.title}`}
                  aria-expanded={notesShown}
                  aria-controls={notesId}
                  title="Notes and comments"
                  className={`relative ${SMALL_BUTTON} ${notesShown ? 'bg-ink-100 text-ink-900 sm:text-ink-900' : ''}`}
                  onClick={() => setNotesShown(!notesShown)}
                >
                  <RowIcon>
                    <path d="M4 2.5h8a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1ZM5.5 6h5M5.5 8.5h5M5.5 11h3" />
                  </RowIcon>
                  {item.notes !== null && (
                    <span
                      aria-hidden="true"
                      className="absolute top-1 right-1 size-2 rounded-full bg-brand-500 ring-2 ring-surface"
                    />
                  )}
                </button>
              )}
              {canChange && (
                <button
                  type="button"
                  aria-label={`More actions for ${item.title}`}
                  aria-expanded={moreShown}
                  aria-controls={moreId}
                  className={`sm:hidden ${SMALL_BUTTON} ${moreShown ? 'bg-ink-100 text-ink-900' : ''}`}
                  onClick={() => setMoreShown(!moreShown)}
                >
                  <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true" className="size-5">
                    <circle cx="3" cy="8" r="1.4" />
                    <circle cx="8" cy="8" r="1.4" />
                    <circle cx="13" cy="8" r="1.4" />
                  </svg>
                </button>
              )}
            </div>
          </div>
          {canChange && (
            <div
              id={moreId}
              className={`${
                moreShown ? 'flex' : 'hidden'
              } basis-full flex-wrap items-center justify-end gap-1 sm:col-start-3 sm:row-start-1 sm:flex sm:gap-0.5`}
            >
              {confirming ? (
                <>
                  <button
                    type="button"
                    autoFocus
                    className={SMALL_DANGER_BUTTON}
                    onClick={() => onChange({ kind: 'delete', item })}
                  >
                    Yes, delete
                    {subtaskItems.length > 0 &&
                      ` with ${subtaskItems.length === 1 ? '1 subtask' : `${subtaskItems.length} subtasks`}`}
                  </button>
                  <button type="button" className={SMALL_TEXT_BUTTON} onClick={() => setConfirming(false)}>
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  {subtasks !== undefined && !done && (
                    <button
                      ref={addSubtaskButton}
                      type="button"
                      aria-label={`Add a subtask to ${item.title}`}
                      title="Add a subtask"
                      disabled={waiting}
                      className={`whitespace-nowrap ${SMALL_BUTTON}`}
                      onClick={() => {
                        setSubtasksShown(true)
                        setAddingSubtasks(true)
                      }}
                    >
                      <RowIcon className="hidden sm:block">
                        <path d="M3 3v6a1 1 0 0 0 1 1h3M11.5 7v6M8.5 10h6" />
                      </RowIcon>
                      <span className="sm:hidden">Add subtask</span>
                    </button>
                  )}
                  {moves && (
                    <>
                      <MoveToButton
                        item={item}
                        end="top"
                        disabled={waiting || moves.paused || moves.first}
                        onMove={moves.onMoveTo}
                      />
                      <MoveToButton
                        item={item}
                        end="bottom"
                        disabled={waiting || moves.paused || moves.last}
                        onMove={moves.onMoveTo}
                      />
                    </>
                  )}
                  <button
                    type="button"
                    aria-label={`Delete ${item.title}`}
                    disabled={waiting}
                    title="Delete"
                    className={ROW_DELETE_BUTTON}
                    onClick={() => setConfirming(true)}
                  >
                    <RowIcon className="hidden sm:block">
                      <path d="M3 4.5h10M6.5 4.5v-1a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1v1M4.5 4.5l.5 8a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1l.5-8M6.75 7v4M9.25 7v4" />
                    </RowIcon>
                    <span className="sm:hidden">Delete</span>
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
      {completingAll && !done && openSubtasks.length > 0 && (
        <div role="group" aria-label={`Complete ${item.title}`} className="flex flex-wrap items-center gap-1 pl-1 sm:pl-15">
          <p className="mr-1 w-full text-sm text-ink-700 sm:w-auto">
            {openSubtasks.length === 1 ? '1 subtask is still open.' : `${openSubtasks.length} subtasks are still open.`}
            {!canCompleteAll && ' Complete them first.'}
          </p>
          {canCompleteAll && (
            <button
              type="button"
              autoFocus
              className={`${ROW_BUTTON_SIZE} rounded-lg px-2 py-1 text-sm font-medium text-mint-700 hover:bg-mint-50`}
              onClick={() => {
                setCompletingAll(false)
                // One after another, the item last: the server takes them in this order.
                for (const each of [...openSubtasks, item]) {
                  onChange({ kind: 'update', item: each, patch: { status: 'done' } })
                }
              }}
            >
              Complete all
            </button>
          )}
          <button type="button" className={SMALL_TEXT_BUTTON} onClick={() => setCompletingAll(false)}>
            {canCompleteAll ? 'Cancel' : 'Close'}
          </button>
        </div>
      )}
      {notesShown && !waiting && (
        <div id={notesId} className="flex flex-col gap-4 pt-1 pb-1 sm:pl-9">
          {canChange ? (
            <NotesEditor
              item={item}
              onSave={(notes) => onChange({ kind: 'update', item, patch: { notes } })}
              onClose={() => setNotesShown(false)}
            />
          ) : (
            item.notes !== null && (
              <p data-notes className="text-sm whitespace-pre-line text-ink-600 wrap-anywhere">
                {item.notes}
              </p>
            )
          )}
          {canChange && assigneeInDetails && (
            <AssigneeControl item={item} assignment={assignment} mine={mine} onChange={onChange} />
          )}
          <ItemDueDate
            item={item}
            canChange={canChange}
            onSave={(dueOn) => onChange({ kind: 'update', item, patch: { due_on: dueOn } })}
          />
          <ItemAgentSession
            item={item}
            canChange={canChange}
            onSave={(agentSession) => onChange({ kind: 'update', item, patch: { agent_session: agentSession } })}
          />
          <ItemHistory item={item} />
          <ItemLinks item={item} />
          <ItemComments item={item} canComment={canComment} />
        </div>
      )}
      {subtasks !== undefined && subtasksShown && (subtaskItems.length > 0 || (addingSubtasks && !done)) && (
        <div id={subtasksId} className="flex flex-col gap-2">
          {subtaskItems.length > 0 && (
            <SubtaskList item={item} subtasks={subtasks} row={{ canChange, canComment, assignment, onChange }} />
          )}
          {addingSubtasks && !done && (
            <AddSubtask
              item={item}
              onAdd={(title) => onChange(addSubtask(item, title))}
              onClose={() => {
                setAddingSubtasks(false)
                addSubtaskButton.current?.focus()
              }}
            />
          )}
        </div>
      )}
    </li>
  )
}

interface AssigneeControlProps {
  item: Item
  assignment: Assignment
  mine: boolean
  onChange: (change: ItemChange) => void
}

function assigneeValue(assignee: Pick<Assignee, 'kind' | 'id'>): string {
  return `${assignee.kind}:${assignee.id}`
}

/** Who works on the item, as a select to give it to someone else, with "Pick up" for a free one. */
function AssigneeControl({ item, assignment, mine, onChange }: AssigneeControlProps) {
  const { assignees, me } = assignment
  // The current assignee is always a choice, also before the others are known.
  const current = item.assignee
  const choices =
    current === null || assignees.some((assignee) => sameAssignee(assignee, current)) ? assignees : [current, ...assignees]

  // The select takes what its longest name needs; "Pick up" goes below it when the line is short.
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 px-1">
      {current !== null && <Avatar name={current.name} kind={current.kind} className="size-5" />}
      <select
        aria-label={`Assignee of ${item.title}`}
        value={current === null ? '' : assigneeValue(current)}
        onChange={(event) =>
          onChange({
            kind: 'assign',
            item,
            assignee: choices.find((assignee) => assigneeValue(assignee) === event.target.value) ?? null,
          })
        }
        className={`select h-9 max-w-fit min-w-0 flex-[1_1_7.5rem] truncate rounded-full border pl-2.5 text-xs font-medium focus:border-brand-500 focus:ring-3 focus:ring-brand-500/15 focus:outline-none sm:h-6 ${
          mine
            ? 'border-mint-200 bg-mint-50 text-mint-900'
            : current === null
              ? 'border-dashed border-ink-300 bg-transparent text-ink-500 hover:border-ink-400 hover:text-ink-700'
              : current.kind === 'agent'
                ? 'border-agent-200 bg-agent-50 text-agent-800'
                : 'border-ink-200 bg-ink-50 text-ink-700'
        }`}
      >
        <option value="">Unassigned</option>
        {choices.map((assignee) => (
          <option key={assigneeValue(assignee)} value={assigneeValue(assignee)}>
            {assignee.name}
            {assignee.kind === 'agent' ? ' (agent)' : me !== null && sameAssignee(assignee, me) ? ' (you)' : ''}
          </option>
        ))}
      </select>
      {current === null && item.status === 'open' && me !== null && (
        <button
          type="button"
          aria-label={`Pick up ${item.title}`}
          className="h-9 shrink-0 rounded-full px-2.5 text-sm font-semibold text-brand-700 hover:bg-brand-50 sm:h-6 sm:px-2 sm:text-xs"
          onClick={() => onChange({ kind: 'assign', item, assignee: me })}
        >
          Pick up
        </button>
      )}
    </span>
  )
}

/** The day the item is due, short ("Tomorrow", "Mon", "15 Dec"); red once an open item is overdue. */
function DueDate({ dueOn, done }: { dueOn: string; done: boolean }) {
  const label = dueLabel(dueOn, { done })
  return (
    <span
      role="img"
      aria-label={label.name}
      title={`${label.name} (${formatDueDate(dueOn)})`}
      className={`inline-flex items-center gap-1 px-1 text-xs font-medium whitespace-nowrap tabular-nums ${
        label.overdue ? 'text-red-700' : 'text-ink-500'
      }`}
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="size-3.5"
      >
        <path d="M3.5 3.5h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1ZM2.5 6.5h11M5.5 2v3M10.5 2v3" />
      </svg>
      {label.text}
    </span>
  )
}

/** Says that an AI agent, not a person, added or completed the item. */
function AgentMarker({ children }: { children: string }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-agent-50 px-1.5 py-0.5 text-xs font-medium text-agent-800 ring-1 ring-agent-200 ring-inset">
      <ModeIcon mode="ai_only" className="size-3" />
      {children}
    </span>
  )
}

/** A 16px line icon for a row button. */
function RowIcon({ className = '', children }: { className?: string; children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`size-5 shrink-0 sm:size-4 ${className}`}
    >
      {children}
    </svg>
  )
}

interface MoveToButtonProps {
  item: Item
  end: End
  disabled: boolean
  onMove: (end: End) => void
}

/** "Move to top" or "Move to bottom": dragging in one press, for the keyboard and long lists. */
function MoveToButton({ item, end, disabled, onMove }: MoveToButtonProps) {
  return (
    <button
      type="button"
      aria-label={`Move ${item.title} to ${end}`}
      data-move={`${item.id}:${end}`}
      title={`Move to ${end}`}
      disabled={disabled}
      className={`whitespace-nowrap ${SMALL_BUTTON}`}
      onClick={() => onMove(end)}
    >
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        className="size-4"
      >
        {end === 'top' ? (
          <path d="M3 2.5h10M8 14V6M4 9.5 8 5.5l4 4" />
        ) : (
          <path d="M3 13.5h10M8 2v8M4 6.5l4 4 4-4" />
        )}
      </svg>
      <span className="sm:hidden">{end === 'top' ? 'To top' : 'To bottom'}</span>
    </button>
  )
}

interface EditableTitleProps {
  item: Item
  className: string
  onSave: (title: string) => void
}

/**
 * The title as a button that turns into a text field. Enter or leaving the field saves,
 * Escape keeps the old title; an empty title is not saved.
 */
function EditableTitle({ item, className, onSave }: EditableTitleProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const cancelled = useRef(false)
  // Finished with the keyboard: the focus goes back to the title instead of getting lost.
  const refocus = useRef(false)

  useEffect(() => {
    if (draft === null && refocus.current) {
      refocus.current = false
      button.current?.focus()
    }
  }, [draft])

  if (draft === null) {
    return (
      <button
        ref={button}
        type="button"
        aria-label={`Edit title of ${item.title}`}
        title="Edit title"
        data-title
        className={`rounded-lg px-1 py-0.5 text-left wrap-anywhere hover:bg-ink-100 ${className}`}
        onClick={() => setDraft(item.title)}
      >
        {item.title}
      </button>
    )
  }

  function finish() {
    const title = (draft ?? '').trim()
    if (!cancelled.current && title !== '' && title !== item.title) {
      onSave(title)
    }
    cancelled.current = false
    setDraft(null)
  }

  return (
    <input
      type="text"
      aria-label="Title"
      autoFocus
      maxLength={500}
      autoComplete="off"
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === 'Escape') {
          // Handled here: the key must not reach the button that gets the focus next.
          event.preventDefault()
          cancelled.current = event.key === 'Escape'
          refocus.current = true
          event.currentTarget.blur()
        }
      }}
      data-title
      className="w-full rounded-lg border border-ink-300 bg-surface px-1 py-0.5 text-ink-900 focus:border-brand-500 focus:ring-3 focus:ring-brand-500/15 focus:outline-none"
    />
  )
}

interface NotesEditorProps {
  item: Item
  onSave: (notes: string | null) => void
  onClose: () => void
}

/** The notes of an item in a text area; saving empty notes removes them. */
function NotesEditor({ item, onSave, onClose }: NotesEditorProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const saved = item.notes ?? ''
  const changed = draft !== null && draft.trim() !== saved

  function save(event: FormEvent) {
    event.preventDefault()
    if (changed) {
      const notes = draft.trim()
      onSave(notes === '' ? null : notes)
    }
    setDraft(null)
  }

  return (
    <form onSubmit={save} className="flex flex-col gap-2">
      <textarea
        aria-label={`Notes of ${item.title}`}
        rows={3}
        maxLength={10000}
        placeholder="Add notes…"
        value={draft ?? saved}
        onChange={(event) => setDraft(event.target.value)}
        data-notes
        className={`text-sm ${TEXT_INPUT}`}
      />
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={!changed}
          className="min-h-9 rounded-lg bg-primary px-2.5 py-1 text-sm font-medium text-on-fill hover:bg-primary-hover disabled:bg-ink-300 sm:min-h-0"
        >
          Save notes
        </button>
        <button type="button" className={SMALL_TEXT_BUTTON} onClick={onClose}>
          Close
        </button>
      </div>
    </form>
  )
}
