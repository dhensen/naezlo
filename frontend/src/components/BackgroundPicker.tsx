import { useId, useState } from 'react'
import type { ChangeEvent } from 'react'

import { useUploadBackground } from '../backgrounds/hooks'
import {
  COLOURS,
  GRADIENTS,
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  backdropStyle,
  backgroundLabel,
  sameBackground,
} from '../backgrounds/presets'
import type { Background, PresetInfo } from '../backgrounds/presets'
import { ErrorMessage } from './ErrorMessage'

/**
 * What the picker holds: a background, or one of the choices without one of its own: `none`
 * (no background, or for a list "Same as project") and `default` (a person's "Use the
 * default").
 */
export type PickerValue = Background | 'none' | 'default'

export interface PlainOption {
  value: 'none' | 'default'
  label: string
}

interface BackgroundPickerProps {
  /** Where an uploaded image goes; its members may then see it. */
  organizationId: string
  value: PickerValue
  onChange: (value: PickerValue) => void
  /** The choices without a background of their own, shown first. */
  plainOptions: readonly PlainOption[]
}

/**
 * The background of a project or a list, or a person's own: swatches of the palette, an
 * uploaded image (sent at once, so it has an id to choose), the plain choices, and a small
 * preview. Every choice is a radio button named after it, in one group.
 */
export function BackgroundPicker({ organizationId, value, onChange, plainOptions }: BackgroundPickerProps) {
  const id = useId()
  const name = `${id}-background`
  const upload = useUploadBackground(organizationId)
  const [fileError, setFileError] = useState<string | null>(null)
  // The image that can be chosen: the current one, or the one just uploaded.
  const [imageId, setImageId] = useState(typeof value !== 'string' && value.kind === 'image' ? value.image_id : null)
  const shown = typeof value === 'string' ? null : value
  const image: Background | null = imageId === null ? null : { kind: 'image', image_id: imageId }

  function upLoad(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    // The same file can be chosen again after an error.
    event.target.value = ''
    upload.reset()
    setFileError(null)
    if (file === undefined) {
      return
    }
    if (!(IMAGE_TYPES as readonly string[]).includes(file.type)) {
      setFileError('Choose a PNG, JPEG or WebP image.')
      return
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setFileError('The image is larger than 5 MB. Choose a smaller one.')
      return
    }
    upload.mutate(file, {
      onSuccess: (uploaded) => {
        setImageId(uploaded.id)
        onChange({ kind: 'image', image_id: uploaded.id })
      },
    })
  }

  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="mb-1 text-sm font-medium text-ink-700">Background</legend>
      <Preview value={value} plainOptions={plainOptions} />
      <div className="flex flex-col gap-0.5">
        {plainOptions.map((option) => (
          <label key={option.value} className="flex min-h-9 items-center gap-2 text-sm text-ink-900 sm:min-h-0">
            <input
              type="radio"
              name={name}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
      <Swatches title="Colours" presets={COLOURS} name={name} shown={shown} onChange={onChange} />
      <Swatches title="Gradients" presets={GRADIENTS} name={name} shown={shown} onChange={onChange} />
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium text-ink-600">Image</span>
        <div className="flex flex-wrap items-center gap-2">
          {image !== null && (
            <input
              type="radio"
              name={name}
              aria-label="Uploaded image"
              checked={sameBackground(shown, image)}
              onChange={() => onChange(image)}
              className={`swatch backdrop-fill ${backdropStyle(image).className}`}
              style={backdropStyle(image).style}
            />
          )}
          <label className="inline-flex min-h-9 cursor-pointer items-center rounded-lg border border-ink-300 px-3 text-sm font-medium text-ink-700 hover:bg-ink-50 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand-500">
            {image === null ? 'Upload image…' : 'Upload another image…'}
            <input
              type="file"
              accept={IMAGE_TYPES.join(',')}
              className="sr-only"
              aria-describedby={`${id}-image-hint`}
              onChange={upLoad}
            />
          </label>
        </div>
        <p id={`${id}-image-hint`} className="text-xs text-ink-500">
          PNG, JPEG or WebP, at most 5 MB. Everyone in the organization can see it.
        </p>
        {upload.isPending && (
          <p role="status" className="text-xs text-ink-600">
            Uploading…
          </p>
        )}
        <ErrorMessage error={fileError ?? upload.error} />
      </div>
    </fieldset>
  )
}

interface SwatchesProps {
  title: string
  presets: readonly PresetInfo[]
  name: string
  shown: Background | null
  onChange: (value: PickerValue) => void
}

function Swatches({ title, presets, name, shown, onChange }: SwatchesProps) {
  const id = useId()
  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1.5">
      <span id={id} className="text-xs font-medium text-ink-600">
        {title}
      </span>
      {/* Eight to a row: all colours on one line, also at phone width (36px each there). */}
      <div className="swatches grid grid-cols-8 gap-1 sm:gap-1.5">
        {presets.map((preset) => {
          const background: Background = { kind: 'preset', id: preset.id }
          return (
            <input
              key={preset.id}
              type="radio"
              name={name}
              aria-label={preset.label}
              title={preset.label}
              checked={sameBackground(shown, background)}
              onChange={() => onChange(background)}
              className={`swatch backdrop-fill ${backdropStyle(background).className}`}
            />
          )
        })}
      </div>
    </div>
  )
}

/** The chosen background behind a small card, as it will look behind the page. */
function Preview({ value, plainOptions }: { value: PickerValue; plainOptions: readonly PlainOption[] }) {
  const background = typeof value === 'string' ? null : value
  const { className, style } = backdropStyle(background)
  const caption =
    typeof value === 'string'
      ? (plainOptions.find((option) => option.value === value)?.label ?? backgroundLabel(null))
      : backgroundLabel(background)
  return (
    <div
      aria-hidden="true"
      className={`flex h-20 items-center justify-center rounded-xl border border-ink-200 ${
        background === null ? 'bg-ink-50' : `backdrop-fill ${className}`
      }`}
      style={style}
    >
      <span className="rounded-lg bg-surface px-3 py-1.5 text-sm font-medium text-ink-800 shadow-card">
        {caption}
      </span>
    </div>
  )
}
