import { useCallback, useSyncExternalStore } from 'react'

/** From this width an opened item stands beside its list (Tailwind's `xl`); below it covers the page. */
export const BESIDE_THE_LIST = '(min-width: 80rem)'
/** Wider than a phone (Tailwind's `sm`). */
export const WIDER_THAN_A_PHONE = '(min-width: 40rem)'

/**
 * Whether a media query matches, for what a stylesheet cannot do (what starts folded, what
 * the keyboard reaches). Without `matchMedia` (the unit tests) it is a wide screen.
 */
export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window.matchMedia !== 'function') {
        return () => undefined
      }
      const list = window.matchMedia(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    },
    [query],
  )
  return useSyncExternalStore(subscribe, () =>
    typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : true,
  )
}
