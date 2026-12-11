import { createContext, useContext, useLayoutEffect } from 'react'

/** Set by `AppLayout`: whether the page asks for its top bar and sidebar to be left out. */
export const BarePageContext = createContext<(bare: boolean) => void>(() => undefined)

/**
 * A page that wants all attention on one thing (the focus display of a list): while `bare` is
 * true, `AppLayout` leaves out its top bar and sidebar. Before the paint, so they do not flash.
 */
export function useBarePage(bare: boolean): void {
  const setBare = useContext(BarePageContext)
  useLayoutEffect(() => {
    setBare(bare)
    return () => setBare(false)
  }, [setBare, bare])
}
