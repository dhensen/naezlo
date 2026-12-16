import { useEffect, useState } from 'react'

/** Copies a text to the clipboard; `state` says how that went, for a moment. */
export function useCopy() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')

  useEffect(() => {
    if (state === 'idle') {
      return
    }
    const timer = setTimeout(() => setState('idle'), 2000)
    return () => clearTimeout(timer)
  }, [state])

  function copy(text: string) {
    // The clipboard needs a secure context (HTTPS or localhost); without one, say so.
    const written: Promise<void> =
      typeof navigator.clipboard?.writeText === 'function'
        ? navigator.clipboard.writeText(text)
        : Promise.reject(new Error('No clipboard'))
    written.then(
      () => setState('copied'),
      () => setState('failed'),
    )
  }

  return { state, copy }
}
