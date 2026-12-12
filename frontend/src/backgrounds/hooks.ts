import { useMutation, useQueryClient } from '@tanstack/react-query'

import { api, unwrap } from '../api/client'
import { applyToCache } from '../api/queryClient'
import { listKey } from '../lists/hooks'
import { projectsKey } from '../orgs/hooks'
import type { Project } from '../orgs/hooks'
import { projectKey, projectListsKey } from '../projects/hooks'
import type { TodoList } from '../projects/hooks'
import type { Background } from './presets'

/** Upload an image to the organization; the answer's `id` is what a background names. */
export function useUploadBackground(organizationId: string) {
  return useMutation({
    mutationFn: (file: File) => {
      const form = new FormData()
      form.append('file', file)
      return unwrap(
        api.POST('/api/orgs/{org_id}/backgrounds', {
          params: { path: { org_id: organizationId } },
          // The typed body is the form's shape; what is sent is the form itself.
          body: { file: '' },
          bodySerializer: () => form,
        }),
      )
    },
  })
}

/**
 * A person's own background: a background, `null` for none at all, or `'default'` to go
 * back to the one everyone sees.
 */
export type MyBackground = Background | null | 'default'

/** Choose the user's own background for a list's page; nobody else sees it. */
export function useChooseMyListBackground(list: TodoList) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (choice: MyBackground) => {
      const params = { path: { list_id: list.id } }
      return unwrap(
        choice === 'default'
          ? api.DELETE('/api/lists/{list_id}/my-background', { params })
          : api.PUT('/api/lists/{list_id}/my-background', { params, body: { background: choice } }),
      )
    },
    onSuccess: async (updated) => {
      await applyToCache<TodoList>(queryClient, listKey(updated.id), () => updated)
      return applyToCache<TodoList[]>(queryClient, projectListsKey(updated.project_id), (lists) =>
        lists.map((candidate) => (candidate.id === updated.id ? updated : candidate)),
      )
    },
  })
}

/**
 * Choose the user's own background for a project's page. Its lists without a background of
 * their own follow it, so they are fetched again.
 */
export function useChooseMyProjectBackground(project: Project) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (choice: MyBackground) => {
      const params = { path: { project_id: project.id } }
      return unwrap(
        choice === 'default'
          ? api.DELETE('/api/projects/{project_id}/my-background', { params })
          : api.PUT('/api/projects/{project_id}/my-background', { params, body: { background: choice } }),
      )
    },
    onSuccess: async (updated) => {
      await applyToCache<Project>(queryClient, projectKey(updated.id), () => updated)
      await applyToCache<Project[]>(queryClient, projectsKey(updated.organization_id), (projects) =>
        projects.map((candidate) => (candidate.id === updated.id ? updated : candidate)),
      )
      await queryClient.cancelQueries({ queryKey: ['lists'] })
      void queryClient.invalidateQueries({ queryKey: ['lists'] })
      void queryClient.invalidateQueries({ queryKey: projectListsKey(updated.id) })
    },
  })
}
