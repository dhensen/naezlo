import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'

import { ApiError } from '../api/client'
import { useMe } from '../auth/hooks'
import { ActivityLog } from '../components/ActivityLog'
import { Backdrop } from '../components/Backdrop'
import { useBarePage } from '../components/barePage'
import { DeleteListDialog } from '../components/DeleteListDialog'
import { ErrorMessage } from '../components/ErrorMessage'
import { EditListDialog } from '../components/ListDialogs'
import { FocusItem } from '../components/FocusItem'
import { ItemNotHere, MovedAway } from '../components/ItemElsewhere'
import { ItemPanel } from '../components/ItemPanel'
import { ItemRow, SortableItemRow } from '../components/ItemRow'
import { ModeBadge } from '../components/ModeBadge'
import { MoveToListDialog } from '../components/MoveToListDialog'
import { MyListBackgroundDialog } from '../components/MyBackgroundDialog'
import { ParentDialog } from '../components/ParentDialog'
import { ShareListDialog } from '../components/ShareDialogs'
import { useDroppedOrder } from '../components/sortable'
import { SortableItems } from '../components/SortableItems'
import { TabPanel, Tabs } from '../components/Tabs'
import { useDismiss } from '../components/useDismiss'
import {
  addItem,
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
import type { Item, ItemChange } from '../items/hooks'
import { linkedItemPath } from '../items/links'
import type { Assignment, ItemsContext, Moves, Subtasks } from '../items/rows'
import { useOpenedItem } from '../items/useOpenedItem'
import type { OpenedItem } from '../items/useOpenedItem'
import { DISPLAYS } from '../lists/displays'
import type { DisplayInfo, ListDisplay } from '../lists/displays'
import { listAllows, useList, useSetListDisplay } from '../lists/hooks'
import { useCurrentOrganization, useProjects } from '../orgs/hooks'
import type { Organization, OrganizationList } from '../orgs/hooks'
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
  // A link to an item (`?item=<id>`) shows the whole list, with that item opened.
  const opened = useOpenedItem()
  const [allShown, setAllShown] = useState(opened.openedId !== null)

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
          opened={opened}
          allShown={allShown}
          onShowAll={(shown) => {
            setAllShown(shown)
            if (!shown) {
              opened.close()
            }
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
              onDisplayChosen={() => {
                setAllShown(false)
                opened.close()
              }}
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
  // On a wide screen the opened item stands beside the list, which makes room for it.
  const panelShown = !bare && tab === 'items' && (items.data?.some((item) => item.id === opened.openedId) ?? false)
  return (
    <Backdrop background={current.effective_background} className={panelShown ? 'xl:pr-[26rem]' : ''}>
      {page}
    </Backdrop>
  )
}

const TEXT_INPUT =
  'rounded-lg border border-ink-300 bg-surface px-3 py-2 text-ink-900 placeholder:text-ink-400 focus:border-brand-500 focus:ring-3 focus:ring-brand-500/15 focus:outline-none'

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

const ITEM_LIST = 'item-list divide-y divide-ink-200 rounded-xl border border-ink-200 bg-surface shadow-card'

interface ItemsSectionProps {
  list: TodoList
  items: Item[]
  canChange: boolean
  opened: OpenedItem
  /** In the focus display: whether the whole list is shown below the card. */
  allShown: boolean
  onShowAll: (shown: boolean) => void
}

function ItemsSection({ list, items, canChange, opened, allShown, onShowAll }: ItemsSectionProps) {
  const me = useMe()
  const { slug } = useCurrentOrganization()
  const [error, setError] = useState<unknown>(null)
  /** The item the user moved to another list last. */
  const [movedAway, setMovedAway] = useState<{ item: Item; to: OrganizationList } | null>(null)
  const userId = me.data?.user.id ?? ''
  const change = useChangeItems(list, { id: userId, name: me.data?.user.name ?? '' }, setError, (item, to) =>
    setMovedAway({ item, to }),
  )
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
  // The item in the address (`?item=<id>`) is opened; a link to a done one opens "Done" too.
  const { openedId, linkedId } = opened
  const openedItem = items.find((item) => item.id === openedId)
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
  const rows = useRef<HTMLDivElement>(null)
  /** The item to pick a parent for ("Make a subtask of…", "Move to another item…"). */
  const [choosingParentId, setChoosingParentId] = useState<string | null>(null)
  const childToBe = items.find((item) => item.id === choosingParentId)
  /** The item to pick another list for ("Move to another list…"). */
  const [choosingListId, setChoosingListId] = useState<string | null>(null)
  const leaving = items.find((item) => item.id === choosingListId)
  const [drafts] = useState(() => new Map<string, string>())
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
    const leaves = itemChange.kind === 'delete' || itemChange.kind === 'toList'
    if (leaves && [openedItem?.id, openedItem?.parent_id].includes(itemChange.item.id)) {
      opened.close()
    }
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

  /** The keyboard focus to an item's row, unless something else on the page has it. */
  function focusRow(id: string, target: 'title' | 'menu') {
    if (document.activeElement !== null && document.activeElement !== document.body) {
      return
    }
    const title = rows.current?.querySelector<HTMLElement>(`[data-item="${id}"]`)
    const menu = title?.closest('li')?.querySelector<HTMLElement>('button[aria-haspopup]')
    ;(target === 'menu' ? menu : title)?.focus({ preventScroll: true })
  }

  // A moved row is put back into the page, which can take the keyboard focus away from its
  // menu button: give it back once the new order is shown.
  const moved = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (moved.current !== null) {
      focusRow(moved.current, 'menu')
      moved.current = null
    }
  }, [items])

  // Closing an item gives the focus back to its row.
  const lastOpened = useRef(openedId)
  useEffect(() => {
    if (openedId === null && lastOpened.current !== null) {
      focusRow(lastOpened.current, 'title')
    }
    lastOpened.current = openedId
  }, [openedId])

  /** An item to another place among the open ones, or a subtask among those of its item. */
  function move(item: Item, index: number) {
    const itemChange =
      item.parent_id === null ? moveAmongOpen(items, item, index) : moveAmongSubtasks(items, item, index)
    if (itemChange !== null) {
      moved.current = item.id
      apply(itemChange)
    }
  }

  /** An item under another one, or on its own. */
  function setParent(item: Item, newParent: Item | null) {
    moved.current = item.id
    apply({ kind: 'parent', item, parent: newParent })
  }

  /** The place of an item among its `siblings`, for "Move to top" and "Move to bottom". */
  function movesOf(item: Item, siblings: Item[]): Moves {
    return {
      paused: movesPaused,
      index: siblings.findIndex((sibling) => sibling.id === item.id),
      count: siblings.length,
    }
  }

  function subtasksFor(item: Item): Subtasks {
    return {
      items: subtasksOf(items, item),
      // The order of what is done does not matter any more.
      reorderable: reorderable && item.status === 'open',
      paused: movesPaused,
    }
  }

  const context: ItemsContext = {
    canChange,
    canComment,
    assignment,
    onChange: apply,
    onMove: move,
    onOpen: opened.open,
    onChooseParent: (item) => setChoosingParentId(item.id),
    onSetParent: setParent,
    onChooseList: (item) => setChoosingListId(item.id),
    openedId,
    linkedId,
  }
  const parent = items.find((item) => item.id === openedItem?.parent_id)
  // Where the opened item can be moved: as its row can.
  const openedSiblings =
    openedItem === undefined || !reorderable
      ? undefined
      : parent !== undefined
        ? parent.status === 'open'
          ? subtasksOf(items, parent)
          : undefined
        : openedItem.status === 'open'
          ? open
          : undefined

  const openRows = (
    <ul aria-label="Open items" className={ITEM_LIST}>
      {shownOpen.map((item) =>
        reorderable ? (
          <SortableItemRow
            key={item.id}
            item={item}
            context={context}
            moves={movesOf(item, shownOpen)}
            subtasks={subtasksFor(item)}
          />
        ) : (
          <ItemRow key={item.id} item={item} context={context} subtasks={subtasksFor(item)} />
        ),
      )}
    </ul>
  )
  const errorMessage = (
    <ErrorMessage error={error}>
      <button type="button" className="shrink-0 font-medium underline" onClick={() => setError(null)}>
        Dismiss
      </button>
    </ErrorMessage>
  )
  const panelShown = openedItem !== undefined && listShown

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
      {/* Once on the page: the opened item can cover the list. */}
      {!panelShown && errorMessage}
      {openedId !== null && openedItem === undefined && (
        <ItemNotHere key={openedId} itemId={openedId} listId={list.id} />
      )}
      {movedAway !== null && slug !== undefined && !items.some((item) => item.id === movedAway.item.id) && (
        <MovedAway
          title={movedAway.item.title}
          listName={movedAway.to.name}
          path={linkedItemPath(slug, movedAway.to.id, movedAway.item.id)}
          onDismiss={() => setMovedAway(null)}
        />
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
        <div ref={rows} id={allItemsId} className="contents">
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
                    <ItemRow key={item.id} item={item} context={context} subtasks={subtasksFor(item)} />
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
      {panelShown && (
        <ItemPanel
          key={openedItem.id}
          item={openedItem}
          parent={parent}
          subtasks={parent === undefined ? subtasksFor(openedItem) : undefined}
          moves={openedSiblings === undefined ? undefined : movesOf(openedItem, openedSiblings)}
          context={context}
          listName={list.name}
          error={errorMessage}
          focus={opened.focus}
          drafts={drafts}
          onClose={opened.close}
        />
      )}
      {childToBe !== undefined && (
        <ParentDialog
          item={childToBe}
          items={items}
          onChoose={(newParent) => {
            setChoosingParentId(null)
            setParent(childToBe, newParent)
          }}
          onClose={() => setChoosingParentId(null)}
        />
      )}
      {leaving !== undefined && (
        <MoveToListDialog
          item={leaving}
          subtasks={subtasksOf(items, leaving)}
          from={list}
          onChoose={(to) => {
            setChoosingListId(null)
            setMovedAway(null)
            apply({ kind: 'toList', item: leaving, list: to })
          }}
          onClose={() => setChoosingListId(null)}
        />
      )}
    </section>
  )
}
