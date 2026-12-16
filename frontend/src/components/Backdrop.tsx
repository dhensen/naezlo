import type { ReactNode } from 'react'

import { backdropStyle } from '../backgrounds/presets'
import type { Background } from '../backgrounds/presets'

interface BackdropProps {
  background: Background | null
  /** For the page on it, such as the room an opened item takes beside the list. */
  className?: string
  children: ReactNode
}

/**
 * The background of a project or a list page (the user's `effective_background`), behind
 * the page's `<main>` and not behind the top bar or the sidebar. The background is as large
 * as the window and stays put while the page scrolls, so a photo is not stretched along a long
 * list. On it, the `<main>` becomes a translucent panel (`.backdrop-on` in `src/index.css`),
 * so the title and everything else written on the page stay readable; cards keep their own
 * surface. The wrapper is always there, so setting a background does not remount the page.
 */
export function Backdrop({ background, className: contentClass = '', children }: BackdropProps) {
  const { className, style } = backdropStyle(background)
  return (
    <div className={`relative flex min-w-0 flex-1 flex-col ${background === null ? '' : 'backdrop-on'}`}>
      {background !== null && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-clip">
          <div
            data-testid="page-background"
            className={`backdrop-fill sticky top-0 h-dvh ${className}`}
            style={style}
          />
        </div>
      )}
      <div className={`backdrop-content relative flex min-w-0 flex-1 flex-col ${contentClass}`}>{children}</div>
    </div>
  )
}
