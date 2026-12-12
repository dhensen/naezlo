import { Navigate, useParams } from 'react-router'

import { ApiError } from '../api/client'
import { ErrorMessage } from '../components/ErrorMessage'
import { useItemLocation } from '../items/hooks'
import { linkedItemPath } from '../items/links'
import { NotFoundPage } from './NotFoundPage'

/**
 * The short link of an item, `/i/<id>`: looks the item up and replaces the address with its
 * list page, where the item's details are open. An item the user cannot see (or that is gone)
 * is the app's "Page not found".
 */
export function ItemLinkPage() {
  const { itemId = '' } = useParams()
  const location = useItemLocation(itemId)

  if (location.data !== undefined) {
    const { organization_slug, list_id, item_id } = location.data
    return <Navigate to={linkedItemPath(organization_slug, list_id, item_id)} replace />
  }
  if (location.error instanceof ApiError && (location.error.status === 404 || location.error.status === 422)) {
    return <NotFoundPage />
  }
  return (
    <main className="flex flex-1 flex-col gap-4 p-4 sm:p-6">
      {location.isPending && (
        <p role="status" className="text-ink-500">
          Loading…
        </p>
      )}
      <ErrorMessage error={location.error} />
    </main>
  )
}
