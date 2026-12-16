import { useEffect, useRef } from 'react'

/**
 * Save what is being typed when the field goes away without losing the focus first: the
 * browser's "back" closes an opened item, and React has no blur event for a field it removes.
 */
export function useFlushOnUnmount(flush: () => void): void {
  const latest = useRef(flush)
  useEffect(() => {
    latest.current = flush
  })
  useEffect(() => () => latest.current(), [])
}
