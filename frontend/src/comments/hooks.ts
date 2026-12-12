import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'

import { api, unwrap } from '../api/client'
import type { Schemas } from '../api/client'
import { applyToCache } from '../api/queryClient'
import { itemsKey } from '../items/hooks'
import type { Item } from '../items/hooks'

/** A comment on an item: progress, a question or a decision, by a person or an agent. */
export type Comment = Schemas['CommentOut']

/** Under the list's key, so a live change to the list fetches the comments again. */
export function commentsKey(item: Pick<Item, 'id' | 'list_id'>) {
  return ['lists', item.list_id, 'comments', item.id] as const
}

/** The comments of an item, oldest first. */
export function useComments(item: Item) {
  return useQuery({
    queryKey: commentsKey(item),
    queryFn: () => unwrap(api.GET('/api/items/{item_id}/comments', { params: { path: { item_id: item.id } } })),
  })
}

/** The comments changed: put them in the cache and the item's count in the list's items. */
async function changed(queryClient: QueryClient, item: Item, update: (comments: Comment[]) => Comment[], step: number) {
  let count: number | undefined
  await applyToCache<Comment[]>(queryClient, commentsKey(item), (comments) => {
    const next = update(comments)
    count = next.length
    return next
  })
  await applyToCache<Item[]>(queryClient, itemsKey(item.list_id), (items) =>
    items.map((candidate) =>
      candidate.id === item.id
        ? { ...candidate, comment_count: count ?? Math.max(0, candidate.comment_count + step) }
        : candidate,
    ),
  )
}

/** Add a comment to the item: `mutate(text)`. It shows once the server has it. */
export function useAddComment(item: Item) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (text: string) =>
      unwrap(api.POST('/api/items/{item_id}/comments', { params: { path: { item_id: item.id } }, body: { text } })),
    onSuccess: (added) =>
      changed(queryClient, item, (comments) => [...comments.filter((comment) => comment.id !== added.id), added], 1),
  })
}

/** Delete a comment of the item (its author or an admin of the list: `can_delete`). */
export function useDeleteComment(item: Item) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (comment: Comment) => {
      await unwrap(api.DELETE('/api/comments/{comment_id}', { params: { path: { comment_id: comment.id } } }))
      return comment
    },
    onSuccess: (deleted) =>
      changed(queryClient, item, (comments) => comments.filter((comment) => comment.id !== deleted.id), -1),
  })
}
