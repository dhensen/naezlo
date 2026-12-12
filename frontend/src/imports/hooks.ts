import { useMutation, useQueryClient } from '@tanstack/react-query'

import { api, unwrap } from '../api/client'
import type { Schemas } from '../api/client'
import { projectsKey } from '../orgs/hooks'
import { projectKey } from '../projects/hooks'

export type TodoistImport = Schemas['TodoistImportOut']

/** Where an import goes: a new project in the organization, or an existing project. */
export type ImportTarget = { organizationId: string; projectId?: string }

export interface TodoistImportRequest {
  file: File
  /** The new project's name, or for an existing project the list for tasks outside a section. */
  name: string
  /** `YYYY-MM-DD`: the day relative due dates count from. */
  referenceDate: string
  /** Only ask what the import would make. */
  dryRun: boolean
}

/**
 * Import a Todoist CSV export (`dryRun` for the preview). After a real import the sidebar's
 * projects and the project's page with its lists are fetched again.
 */
export function useTodoistImport({ organizationId, projectId }: ImportTarget) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: ({ file, name, referenceDate, dryRun }: TodoistImportRequest) => {
      const form = new FormData()
      form.append('file', file)
      form.append(projectId === undefined ? 'project_name' : 'list_name', name)
      form.append('reference_date', referenceDate)
      form.append('dry_run', dryRun ? 'true' : 'false')
      // The typed body is the form's shape; what is sent is the form itself.
      const options = { body: { file: '' }, bodySerializer: () => form }
      return unwrap(
        projectId === undefined
          ? api.POST('/api/orgs/{org_id}/imports/todoist', {
              params: { path: { org_id: organizationId } },
              ...options,
            })
          : api.POST('/api/projects/{project_id}/imports/todoist', {
              params: { path: { project_id: projectId } },
              ...options,
            }),
      )
    },
    onSuccess: async (summary) => {
      if (summary.dry_run) {
        return
      }
      const keys = [projectsKey(organizationId), ...(summary.project_id ? [projectKey(summary.project_id)] : [])]
      for (const queryKey of keys) {
        await queryClient.cancelQueries({ queryKey })
        void queryClient.invalidateQueries({ queryKey })
      }
    },
  })
}
