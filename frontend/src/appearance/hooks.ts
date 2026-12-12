import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useSyncExternalStore } from 'react'

import { api, unwrap } from '../api/client'
import type { Me } from '../api/client'
import { applyToCache, ME_KEY } from '../api/queryClient'
import { useMe } from '../auth/hooks'
import { applyAppearance, DEFAULT_APPEARANCE, storedAppearance, watchSystemTheme } from './appearance'
import type { Appearance } from './appearance'

/** The signed-in user's appearance; signed out, the one this browser showed last. */
export function useAppearance(): Appearance {
  const me = useMe()
  if (me.data) {
    return me.data.appearance
  }
  return me.data === null ? storedAppearance() : DEFAULT_APPEARANCE
}

/**
 * Keep the page in the user's appearance: on every change of `/api/me`, and for `system`
 * whenever the device switches between light and dark. Rendered once, by `App`. Until
 * `/api/me` has answered, the inline script of `index.html` has applied the last one.
 */
export function useApplyAppearance(): void {
  const me = useMe()
  const known = me.data !== undefined
  const { theme, accent } = useAppearance()
  useEffect(() => {
    if (!known) {
      return
    }
    const appearance = { theme, accent }
    applyAppearance(appearance)
    return theme === 'system' ? watchSystemTheme(() => applyAppearance(appearance)) : undefined
  }, [known, theme, accent])
}

/**
 * Change the theme or the accent. The page follows at once (the cached `/api/me` is changed
 * before the request); when the request fails, the previous appearance comes back and the
 * error is the mutation's. One request at a time, so they arrive in order.
 */
export function useChangeAppearance() {
  const queryClient = useQueryClient()
  return useMutation({
    scope: { id: 'appearance' },
    mutationFn: (change: Partial<Appearance>) =>
      unwrap(api.PATCH('/api/me/appearance', { body: change })),
    onMutate: async (change) => {
      const previous = queryClient.getQueryData<Me | null>(ME_KEY)?.appearance
      await applyToCache<Me | null>(queryClient, ME_KEY, (me) =>
        me ? { ...me, appearance: { ...me.appearance, ...change } } : me,
      )
      return { previous }
    },
    onError: (_error, _change, context) => {
      const previous = context?.previous
      if (previous) {
        queryClient.setQueryData<Me | null>(ME_KEY, (me) => (me ? { ...me, appearance: previous } : me))
      }
    },
    onSuccess: (appearance) => {
      queryClient.setQueryData<Me | null>(ME_KEY, (me) => (me ? { ...me, appearance } : me))
    },
  })
}

function watchDarkClass(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  return () => observer.disconnect()
}

/** Whether the page shows dark right now (the class on <html>), for what CSS cannot switch: an image. */
export function useDarkPage(): boolean {
  return useSyncExternalStore(watchDarkClass, () => document.documentElement.classList.contains('dark'))
}
