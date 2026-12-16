import { useAppConfig } from '../auth/hooks'
import type { Item } from './hooks'
import { itemUrl } from './links'

/** The item's short link on the address people use (PUBLIC_BASE_URL); this page's own until the
 * config is there. */
export function useItemUrl(item: Item): string {
  const config = useAppConfig()
  return itemUrl(config.data?.public_base_url ?? window.location.origin, item.id)
}
