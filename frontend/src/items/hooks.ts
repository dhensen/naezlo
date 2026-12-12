import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, unwrap } from '../api/client'
import type { Schemas } from '../api/client'
import type { NewItemsAt } from '../lists/newItems'
import { projectsKey } from '../orgs/hooks'
import { projectListsKey } from '../projects/hooks'
import type { TodoList } from '../projects/hooks'

export type Item = Schemas['ItemOut']
/** Someone an item is or can be assigned to: a person or an agent. */
export type Assignee = Schemas['AssigneeOut']

/** The signed-in user, as a change they make shows them before the server answers. */
export interface Actor {
  id: string
  name: string
}

export function sameAssignee(one: Pick<Assignee, 'kind' | 'id'>, other: Pick<Assignee, 'kind' | 'id'>): boolean {
  return one.kind === other.kind && one.id === other.id
}

export function assigneesKey(listId: string) {
  return ['lists', listId, 'assignees'] as const
}

/** Everyone an item of the list can be assigned to: the people and agents that may change its items. */
export function useAssignees(listId: string, enabled: boolean) {
  return useQuery({
    queryKey: assigneesKey(listId),
    queryFn: () => unwrap(api.GET('/api/lists/{list_id}/assignees', { params: { path: { list_id: listId } } })),
    enabled,
  })
}

export function itemsKey(listId: string) {
  return ['lists', listId, 'items'] as const
}

/** The items of a list in their order, open and done ones together. */
export function useItems(listId: string) {
  return useQuery({
    queryKey: itemsKey(listId),
    queryFn: () => unwrap(api.GET('/api/lists/{list_id}/items', { params: { path: { list_id: listId } } })),
  })
}

/**
 * Where an item is (its list and organization), for the short link `/i/<id>`. Not under a
 * list's key: until it is known there is no list.
 */
export function useItemLocation(itemId: string) {
  return useQuery({
    queryKey: ['items', itemId, 'location'] as const,
    queryFn: () => unwrap(api.GET('/api/items/{item_id}/location', { params: { path: { item_id: itemId } } })),
  })
}

/** The done items of a list, the last completed first (and in list order when at the same time). */
export function doneItemsNewestFirst(items: Item[]): Item[] {
  const time = (item: Item) => (item.completed_at === null ? 0 : Date.parse(item.completed_at))
  return items
    .filter((item) => item.status === 'done')
    .sort((one, other) => time(other) - time(one) || one.position - other.position)
}

const UNSAVED_PREFIX = 'unsaved-'

/** An item that is shown already but that the server has not stored yet: it has no real id. */
export function isUnsaved(item: Item): boolean {
  return item.id.startsWith(UNSAVED_PREFIX)
}

/** One change to the items of a list. */
export type ItemChange =
  /** `at` is where the list puts new items (`new_items_at`), so it shows where it will be. */
  | { kind: 'add'; listId: string; title: string; unsavedId: string; at: NewItemsAt }
  | { kind: 'update'; item: Item; patch: Schemas['ItemPatch'] }
  /** Put the item before another item of the list, or at the end (null). */
  | { kind: 'move'; item: Item; beforeItemId: string | null }
  | { kind: 'delete'; item: Item }
  /** Give the item to someone, or to nobody (null). */
  | { kind: 'assign'; item: Item; assignee: Assignee | null }

/** An "add" change: a new item with this title at the end of the list, or at the top. */
export function addItem(listId: string, title: string, at: NewItemsAt = 'bottom'): ItemChange {
  return { kind: 'add', listId, title, unsavedId: `${UNSAVED_PREFIX}${crypto.randomUUID()}`, at }
}

/** Positions are 1 to n, as the server keeps them. */
function renumbered(items: Item[]): Item[] {
  return items.map((item, index) => (item.position === index + 1 ? item : { ...item, position: index + 1 }))
}

function patched(item: Item, patch: Schemas['ItemPatch'], user: Actor): Item {
  const next = { ...item }
  if (patch.title != null) {
    next.title = patch.title.trim()
  }
  if (patch.notes !== undefined) {
    next.notes = patch.notes
  }
  if (patch.due_on !== undefined) {
    next.due_on = patch.due_on
  }
  if (patch.agent_session !== undefined) {
    next.agent_session = patch.agent_session?.trim() || null
  }
  if (patch.status != null && patch.status !== item.status) {
    const done = patch.status === 'done'
    next.status = patch.status
    next.completed_at = done ? new Date().toISOString() : null
    next.completed_by = done ? { kind: 'user', id: user.id, name: user.name } : null
  }
  return next
}

/**
 * The items after a change. Without `saved` it is the expected result (shown at once); with
 * `saved`, the server's answer, it is the confirmed one. Applying a change twice gives the
 * same list, so confirming is safe whatever happened to the cache in between.
 */
export function applyItemChange(items: Item[], change: ItemChange, user: Actor, saved?: Item): Item[] {
  switch (change.kind) {
    case 'add': {
      const top = change.at === 'top'
      const added: Item = saved ?? {
        id: change.unsavedId,
        list_id: change.listId,
        title: change.title.trim(),
        notes: null,
        status: 'open',
        position: top ? 1 : items.length + 1,
        created_by: { kind: 'user', id: user.id, name: user.name },
        completed_by: null,
        completed_at: null,
        assignee: null,
        comment_count: 0,
        agent_session: null,
        due_on: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }
      const known = items.some((item) => item.id === change.unsavedId || item.id === added.id)
      if (known) {
        const replaced = items.map((item) => (item.id === change.unsavedId || item.id === added.id ? added : item))
        // At the top the server's position of an earlier addition is behind the screen's.
        return top ? renumbered(replaced) : replaced
      }
      return top ? renumbered([added, ...items]) : [...items, added]
    }
    case 'update':
      return items.map((item) => (item.id === change.item.id ? (saved ?? patched(item, change.patch, user)) : item))
    case 'move': {
      const moved = items.find((item) => item.id === change.item.id)
      if (moved === undefined) {
        return items
      }
      const others = items.filter((item) => item.id !== moved.id)
      const before = change.beforeItemId === null ? -1 : others.findIndex((item) => item.id === change.beforeItemId)
      const index = before === -1 ? others.length : before
      return renumbered([...others.slice(0, index), saved ?? moved, ...others.slice(index)])
    }
    case 'delete':
      return renumbered(items.filter((item) => item.id !== change.item.id))
    case 'assign':
      return items.map((item) =>
        item.id === change.item.id ? (saved ?? { ...item, assignee: change.assignee }) : item,
      )
  }
}

/**
 * The `move` change that puts an open item at `index` among the open items (0 is the top), or
 * null when it is there already. Open items move among themselves; the done items in between
 * keep their place: going up, the item goes right before the open item it passes last; going
 * down, right after it (before whatever followed that one, or to the end).
 */
export function moveAmongOpen(items: Item[], item: Item, index: number): ItemChange | null {
  const open = items.filter((candidate) => candidate.status === 'open')
  const from = open.findIndex((candidate) => candidate.id === item.id)
  if (from === -1 || index === from || index < 0 || index >= open.length) {
    return null
  }
  const others = open.filter((candidate) => candidate.id !== item.id)
  if (index < from) {
    return { kind: 'move', item, beforeItemId: others[index].id }
  }
  const rest = items.filter((candidate) => candidate.id !== item.id)
  const passed = rest.findIndex((candidate) => candidate.id === others[index - 1].id)
  return { kind: 'move', item, beforeItemId: rest[passed + 1]?.id ?? null }
}

async function send(change: ItemChange): Promise<Item | undefined> {
  switch (change.kind) {
    case 'add':
      return unwrap(
        api.POST('/api/lists/{list_id}/items', {
          params: { path: { list_id: change.listId } },
          body: { title: change.title },
        }),
      )
    case 'update':
      return unwrap(
        api.PATCH('/api/items/{item_id}', { params: { path: { item_id: change.item.id } }, body: change.patch }),
      )
    case 'move':
      return unwrap(
        api.POST('/api/items/{item_id}/move', {
          params: { path: { item_id: change.item.id } },
          body: { before_item_id: change.beforeItemId },
        }),
      )
    case 'delete':
      await unwrap(api.DELETE('/api/items/{item_id}', { params: { path: { item_id: change.item.id } } }))
      return undefined
    case 'assign': {
      const params = { path: { item_id: change.item.id } }
      return change.assignee === null
        ? unwrap(api.DELETE('/api/items/{item_id}/assignee', { params }))
        : unwrap(
            api.PUT('/api/items/{item_id}/assignee', {
              params,
              body: { kind: change.assignee.kind, id: change.assignee.id },
            }),
          )
    }
  }
}

/**
 * Change the items of a list: `mutate(change)`.
 *
 * The change shows at once. The requests of one list go to the server one after another, in
 * the order they were made, so two quick additions keep their order. When the server
 * rejects a change the items go back to what they were, `onError` gets the error and the
 * list is fetched again, which also settles any change that was still waiting.
 */
export function useChangeItems(list: TodoList, user: Actor, onError: (error: unknown) => void) {
  const queryClient = useQueryClient()
  const queryKey = itemsKey(list.id)
  return useMutation({
    mutationKey: [...queryKey, 'change'],
    scope: { id: `items-of-${list.id}` },
    mutationFn: send,
    onMutate: async (change) => {
      // A fetch that is under way predates the change and would undo it on the screen.
      await queryClient.cancelQueries({ queryKey, exact: true })
      const previous = queryClient.getQueryData<Item[]>(queryKey)
      queryClient.setQueryData<Item[]>(queryKey, (items) => items && applyItemChange(items, change, user))
      return { previous }
    },
    onSuccess: (saved, change) => {
      queryClient.setQueryData<Item[]>(queryKey, (items) => items && applyItemChange(items, change, user, saved))
    },
    onError: async (error, _change, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData(queryKey, context.previous)
      }
      onError(error)
      await queryClient.cancelQueries({ queryKey, exact: true })
      void queryClient.invalidateQueries({ queryKey, exact: true })
    },
    onSettled: async () => {
      // The project's page shows the number of open items per list, the sidebar per project.
      for (const counted of [projectListsKey(list.project_id), projectsKey(list.organization_id)]) {
        await queryClient.cancelQueries({ queryKey: counted, exact: true })
        void queryClient.invalidateQueries({ queryKey: counted, exact: true })
      }
    },
  })
}
