import { serverName } from '../agents/connect'
import { APP_NAME } from '../config'
import { listPath } from '../orgs/paths'

// Links to one item. The short form `/i/<id>` is what is shared (and what the MCP tools give
// as an item's `url`); the app looks the item up and opens the long form, the list page with
// `?item=<id>`, which shows that item's details.

/** The query parameter of the list page that names the item whose details are open. */
export const LINKED_ITEM_PARAM = 'item'

/** The short path of an item: `/i/<id>`. */
export function itemShortPath(itemId: string): string {
  return `/i/${encodeURIComponent(itemId)}`
}

/** The short link of an item as an absolute URL, on the app's address (no trailing slash). */
export function itemUrl(baseUrl: string, itemId: string): string {
  return `${baseUrl.replace(/\/+$/, '')}${itemShortPath(itemId)}`
}

/** The list page with the item's details open: `/o/<slug>/l/<list id>?item=<item id>`. */
export function linkedItemPath(slug: string, listId: string, itemId: string): string {
  return `${listPath(slug, listId)}?${new URLSearchParams({ [LINKED_ITEM_PARAM]: itemId }).toString()}`
}

/**
 * A prompt to paste into an agent (such as Claude Code) that has the app's MCP server: work on
 * this one item, with the tools that keep people informed while it does.
 */
export function agentPrompt(
  item: { id: string; title: string },
  url: string,
  server: string = serverName(),
  appName: string = APP_NAME,
): string {
  return [
    `Work on this ${appName} item: "${item.title}" (${url}, item id ${item.id}).`,
    `Use the ${server} MCP server: call claim_item with this item id, then get_item for its notes and comments. ` +
      'Do the work. Record progress, findings and questions with add_comment; if something is unclear, ask in a ' +
      'comment and stop. When it is done, call complete_item with a comment that says how you know it is done.',
  ].join('\n')
}
