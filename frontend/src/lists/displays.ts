import type { Schemas } from '../api/client'

export type ListDisplay = Schemas['ListDisplay']

export interface DisplayInfo {
  display: ListDisplay
  label: string
  /** What the list's page looks like with it: the text below the choice. */
  explanation: string
}

/** The ways a list's page can show its items, in the order a choice offers them. */
export const DISPLAYS: readonly DisplayInfo[] = [
  {
    display: 'standard',
    label: 'Standard',
    explanation: 'All open items below each other.',
  },
  {
    display: 'dyslexia',
    label: 'Dyslexia-friendly',
    explanation:
      'Larger text in a typeface with letters that are easy to tell apart, and more room between letters, words and lines.',
  },
  {
    display: 'focus',
    label: 'Focus',
    explanation:
      'One item at a time, with the rest out of sight until you ask for it. Made for people with AD(H)D.',
  },
]

export function displayInfo(display: ListDisplay): DisplayInfo {
  return DISPLAYS.find((candidate) => candidate.display === display) ?? DISPLAYS[0]
}
