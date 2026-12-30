import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api, unwrap } from '../api/client'
import type { Schemas } from '../api/client'
import { applyToCache } from '../api/queryClient'
import { projectsKey } from '../orgs/hooks'
import { projectListsKey } from '../projects/hooks'
import type { TodoList } from '../projects/hooks'
import type { ListDisplay } from './displays'

export type ListAction = Schemas['ListAction']

/**
 * Whether the user may do this with the list. The API decides (the role and the list mode
 * together) and says so in `actions`; the UI only shows or hides a control with it.
 */
export function listAllows(list: Pick<TodoList, 'actions'>, action: ListAction): boolean {
  return list.actions.includes(action)
}

export function listKey(listId: string) {
  return ['lists', listId] as const
}

/** One list, with what the user may do with it. A 404 means it does not exist for the user. */
export function useList(listId: string) {
  return useQuery({
    queryKey: listKey(listId),
    queryFn: () => unwrap(api.GET('/api/lists/{list_id}', { params: { path: { list_id: listId } } })),
  })
}

/** Create a list at the end of a project; the project page gets it at once. */
export function useCreateList(projectId: string) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: Schemas['ListIn']) =>
      unwrap(api.POST('/api/projects/{project_id}/lists', { params: { path: { project_id: projectId } }, body })),
    onSuccess: (created) =>
      applyToCache<TodoList[]>(queryClient, projectListsKey(projectId), (lists) => [...lists, created]),
  })
}

/** Change the name, the description or the mode of a list; the project page follows. */
export function useUpdateList(list: TodoList) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: Schemas['ListPatch']) =>
      unwrap(api.PATCH('/api/lists/{list_id}', { params: { path: { list_id: list.id } }, body })),
    onSuccess: (updated) => {
      queryClient.setQueryData(listKey(updated.id), updated)
      return applyToCache<TodoList[]>(queryClient, projectListsKey(updated.project_id), (lists) =>
        lists.map((candidate) => (candidate.id === updated.id ? updated : candidate)),
      )
    },
  })
}

/**
 * What deleting the list takes away and from whom; for its admins. Under the list's key, so it
 * follows live changes. Never shown from the cache: it is what the user decides on.
 */
export function useListDeletion(listId: string) {
  return useQuery({
    queryKey: [...listKey(listId), 'deletion'],
    queryFn: () => unwrap(api.GET('/api/lists/{list_id}/deletion', { params: { path: { list_id: listId } } })),
    gcTime: 0,
  })
}

/**
 * Delete a list with its items; the sidebar and the project page lose it at once. `onDeleted`
 * closes what shows the list (its dialog, its page) and runs before the list leaves the cache:
 * what is still on the page then would ask for it again and get a 404.
 */
export function useDeleteList(list: TodoList, onDeleted: () => void) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => unwrap(api.DELETE('/api/lists/{list_id}', { params: { path: { list_id: list.id } } })),
    onSuccess: () => {
      onDeleted()
      queryClient.removeQueries({ queryKey: listKey(list.id) })
      // The sidebar counts the open items of the project, which were partly in this list.
      void queryClient.invalidateQueries({ queryKey: projectsKey(list.organization_id), exact: true })
      return applyToCache<TodoList[]>(queryClient, projectListsKey(list.project_id), (lists) =>
        lists.filter((candidate) => candidate.id !== list.id),
      )
    },
  })
}

/**
 * Choose how a list's page is shown to the user (`ListOut.display`); nobody else sees a
 * difference. Optimistic: the page changes at once and goes back when the API says no.
 */
export function useSetListDisplay(list: TodoList) {
  const queryClient = useQueryClient()
  const key = listKey(list.id)
  return useMutation({
    mutationFn: (display: ListDisplay) =>
      unwrap(api.PUT('/api/lists/{list_id}/display', { params: { path: { list_id: list.id } }, body: { display } })),
    onMutate: async (display: ListDisplay) => {
      const before = queryClient.getQueryData<TodoList>(key)?.display
      await applyToCache<TodoList>(queryClient, key, (current) => ({ ...current, display }))
      return { before }
    },
    onError: (_error, _display, context) => {
      const before = context?.before
      if (before !== undefined) {
        void applyToCache<TodoList>(queryClient, key, (current) => ({ ...current, display: before }))
      }
    },
  })
}
