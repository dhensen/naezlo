import type { CSSProperties } from 'react'

import type { Schemas } from '../api/client'

/** A background as the API names it: a preset of the palette, or an uploaded image. */
export type Background = Schemas['PresetBackground'] | Schemas['ImageBackground']
export type BackgroundPreset = Schemas['BackgroundPreset']

export interface PresetInfo {
  id: BackgroundPreset
  label: string
}

/**
 * The palette, in the order the picker shows it. Each one is drawn by its class
 * `backdrop-<id>` in `src/index.css`, in a light and a dark version; the backend knows the
 * same ids (`BackgroundPreset`).
 */
export const COLOURS: readonly PresetInfo[] = [
  { id: 'sky', label: 'Sky' },
  { id: 'mint', label: 'Mint' },
  { id: 'sand', label: 'Sand' },
  { id: 'rose', label: 'Rose' },
  { id: 'lavender', label: 'Lavender' },
  { id: 'peach', label: 'Peach' },
  { id: 'sage', label: 'Sage' },
  { id: 'stone', label: 'Stone' },
]

export const GRADIENTS: readonly PresetInfo[] = [
  { id: 'dawn-gradient', label: 'Dawn' },
  { id: 'sunset-gradient', label: 'Sunset' },
  { id: 'ocean-gradient', label: 'Ocean' },
  { id: 'meadow-gradient', label: 'Meadow' },
  { id: 'berry-gradient', label: 'Berry' },
  { id: 'dusk-gradient', label: 'Dusk' },
]

const PRESETS: readonly PresetInfo[] = [...COLOURS, ...GRADIENTS]

/** The largest image the backend accepts. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

export function presetLabel(id: string): string {
  return PRESETS.find((preset) => preset.id === id)?.label ?? id
}

export function imageUrl(imageId: string): string {
  return `/api/backgrounds/${imageId}`
}

/** What a background is called in the UI: "Sunset", "Your image". */
export function backgroundLabel(background: Background | null): string {
  if (background === null) {
    return 'None'
  }
  return background.kind === 'preset' ? presetLabel(background.id) : 'Uploaded image'
}

/**
 * The class and style that draw a background (`backdrop-<id>`, or the image in `--backdrop`);
 * the element also needs a class that uses `--backdrop` (`page-backdrop` or `swatch`).
 */
export function backdropStyle(background: Background | null): { className: string; style?: CSSProperties } {
  if (background === null) {
    return { className: '' }
  }
  if (background.kind === 'preset') {
    return { className: `backdrop-${background.id}` }
  }
  return {
    className: 'backdrop-image',
    style: { '--backdrop': `url("${imageUrl(background.image_id)}")` } as CSSProperties,
  }
}

export function sameBackground(a: Background | null, b: Background | null): boolean {
  if (a === null || b === null) {
    return a === b
  }
  if (a.kind === 'preset' && b.kind === 'preset') {
    return a.id === b.id
  }
  return a.kind === 'image' && b.kind === 'image' && a.image_id === b.image_id
}

/** A background as the audit log keeps it (`sky`, `image:<id>`), for the "Activity" tab. */
export function storedBackgroundLabel(value: string): string {
  return value.startsWith('image:') ? 'an uploaded image' : presetLabel(value)
}
