import { useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { CLIENT_ID } from '../api/client'
import type { Schemas } from '../api/client'
import { ME_KEY } from '../api/queryClient'
import { listKey } from '../lists/hooks'
import { organizationListsKey, projectsKey } from '../orgs/hooks'
import { projectKey } from '../projects/hooks'
import { followLiveStream } from './stream'

/** What the live stream says: this project changed, or this list of it. No data. */
export type LiveChange = Schemas['LiveChangeOut']

/** Whether an event of the stream is what this version of the page expects. */
export function isLiveChange(data: unknown): data is LiveChange {
  if (typeof data !== 'object' || data === null) {
    return false
  }
  const { project_id, list_id } = data as Record<string, unknown>
  return typeof project_id === 'string' && (list_id === null || typeof list_id === 'string')
}

/**
 * Fetch again what a change by someone else may have made out of date. Only what a page
 * shows right now is fetched at once; the rest when it is shown again.
 */
export function applyLiveChange(client: QueryClient, organizationId: string, change: LiveChange): void {
  // Its lists can have another name, be new or gone, or be shared in another way.
  void client.invalidateQueries({ queryKey: organizationListsKey(organizationId) })
  // The project, its lists (with their numbers of open items), its grants and its activity.
  void client.invalidateQueries({ queryKey: projectKey(change.project_id) })
  if (change.list_id !== null) {
    // The list, its items, who they can be assigned to, its grants and its activity; and the
    // sidebar, which counts the open items of every project.
    void client.invalidateQueries({ queryKey: listKey(change.list_id) })
    void client.invalidateQueries({ queryKey: projectsKey(organizationId), exact: true })
  } else {
    // The project itself: its name in the sidebar, or who has access to it, which decides
    // what the user may see and do in every list of it.
    void client.invalidateQueries({ queryKey: projectsKey(organizationId) })
    void client.invalidateQueries({ queryKey: ['lists'] })
  }
}

/**
 * Keep what is shown of an organization up to date while its pages are open: the changes of
 * other people, of agents and of the user's other tabs arrive without a reload.
 */
export function useLiveUpdates(organizationId: string | undefined): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    // No EventSource: a browser from before 2020, or the unit tests. The pages then work
    // as they did without live updates.
    if (organizationId === undefined || typeof EventSource === 'undefined') {
      return
    }
    return followLiveStream(`/api/orgs/${organizationId}/events?client=${CLIENT_ID}`, {
      onChange: (data) => {
        if (isLiveChange(data)) {
          applyLiveChange(queryClient, organizationId, data)
        }
      },
      // Nobody knows what was missed, so everything is fetched again.
      onResume: () => void queryClient.invalidateQueries(),
      // The user may be signed out, or no longer a member: asking who they are tells, and
      // then this page (and with it the stream) goes away. See `createQueryClient`.
      onRefused: () => void queryClient.invalidateQueries({ queryKey: ME_KEY }),
    })
  }, [organizationId, queryClient])
}
