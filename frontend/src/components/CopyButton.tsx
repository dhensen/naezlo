import { useCopy } from './useCopy'

interface CopyButtonProps {
  text: string
  /** What is copied, for the accessible name: "Copy <label>". */
  label: string
  /** Inside the dark field of the text it copies, instead of next to it. */
  embedded?: boolean
  /** The button's text, instead of "Copy"; its accessible name must start with it. */
  caption?: string
  /** A tooltip that says what is copied. */
  title?: string
}

/** Copies a text to the clipboard and says so for a moment. */
export function CopyButton({ text, label, embedded = false, caption, title }: CopyButtonProps) {
  // When it fails, the text is left to be selected by hand.
  const { state, copy } = useCopy()

  return (
    <button
      type="button"
      aria-label={`Copy ${label}`}
      title={title}
      className={
        embedded
          ? 'min-h-9 shrink-0 rounded-md bg-on-code/10 px-2.5 text-xs font-semibold text-on-code hover:bg-on-code/20 focus-visible:outline-on-code sm:min-h-7'
          : 'shrink-0 rounded-lg border border-ink-300 bg-surface px-2.5 py-2 text-sm font-medium text-ink-700 hover:bg-ink-50 sm:py-1'
      }
      onClick={() => copy(text)}
    >
      <span aria-live="polite">
        {state === 'copied'
          ? 'Copied'
          : state === 'failed'
            ? // A text of its own on the page can be selected by hand; one behind a caption cannot.
              caption === undefined
              ? 'Select it to copy'
              : 'Could not copy'
            : (caption ?? 'Copy')}
      </span>
    </button>
  )
}
