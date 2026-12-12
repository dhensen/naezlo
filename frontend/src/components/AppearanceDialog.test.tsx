import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'

import type { Me } from '../api/client'
import { APPEARANCE_KEY } from '../appearance/appearance'
import { ADA, apiError, json, mockApi } from '../test/api'
import { renderApp } from '../test/render'

const root = document.documentElement

/** A device whose light or dark setting the test switches with `prefersDark(...)`. */
function fakeDevice(dark: boolean) {
  const listeners = new Set<() => void>()
  const query = {
    get matches() {
      return dark
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => query),
  )
  return {
    prefersDark(value: boolean) {
      dark = value
      listeners.forEach((listener) => listener())
    },
    listeners,
  }
}

function adaWith(appearance: Me['appearance']): Me {
  return { ...ADA, appearance }
}

async function openAppearance() {
  await userEvent.click(await screen.findByRole('button', { name: 'Account: Ada Lovelace' }))
  await userEvent.click(screen.getByRole('button', { name: 'Appearance' }))
  return screen.getByRole('dialog', { name: 'Appearance' })
}

/** The PATCH route: answers with the stored appearance after applying the body. */
function savingRoute(stored: Me['appearance'], bodies: unknown[]) {
  return async (request: Request) => {
    const body = (await request.json()) as Partial<Me['appearance']>
    bodies.push(body)
    Object.assign(stored, body)
    return json(stored)
  }
}

test('the dialog shows the choice as radios with names', async () => {
  fakeDevice(false)
  mockApi({ 'GET /api/me': json(adaWith({ theme: 'light', accent: 'teal' })) })
  renderApp('/')

  const dialog = await openAppearance()

  const themes = within(within(dialog).getByRole('group', { name: 'Theme' })).getAllByRole('radio')
  expect(themes.map((radio) => radio.getAttribute('value'))).toEqual(['system', 'light', 'dark'])
  expect(within(dialog).getByRole('radio', { name: 'Light' })).toBeChecked()
  expect(within(dialog).getByRole('radio', { name: 'System' })).toHaveAccessibleDescription(
    'Light or dark, as this device is set',
  )
  const accents = within(dialog).getByRole('group', { name: 'Accent colour' })
  expect(within(accents).getAllByRole('radio')).toHaveLength(6)
  for (const name of ['Blue', 'Violet', 'Teal', 'Green', 'Orange', 'Rose']) {
    expect(within(accents).getByRole('radio', { name })).toBeInTheDocument()
  }
  expect(within(dialog).getByRole('radio', { name: 'Teal' })).toBeChecked()
  expect(root).toHaveAttribute('data-accent', 'teal')
  expect(root).not.toHaveClass('dark')

  await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

test('choosing dark and violet changes the page at once and saves both', async () => {
  fakeDevice(false)
  const stored: Me['appearance'] = { theme: 'system', accent: 'blue' }
  const bodies: unknown[] = []
  mockApi({
    'GET /api/me': json(adaWith({ ...stored })),
    'PATCH /api/me/appearance': savingRoute(stored, bodies),
  })
  renderApp('/')
  const dialog = await openAppearance()
  await waitFor(() => expect(root).toHaveAttribute('data-accent', 'blue'))

  await userEvent.click(within(dialog).getByRole('radio', { name: 'Dark' }))
  expect(root).toHaveClass('dark')
  expect(within(dialog).getByRole('radio', { name: 'Dark' })).toBeChecked()

  await userEvent.click(within(dialog).getByRole('radio', { name: 'Violet' }))
  expect(root).toHaveAttribute('data-accent', 'violet')

  await waitFor(() => expect(bodies).toEqual([{ theme: 'dark' }, { accent: 'violet' }]))
  // Kept in the browser for the inline script of index.html.
  expect(JSON.parse(window.localStorage.getItem(APPEARANCE_KEY) ?? 'null')).toEqual({ theme: 'dark', accent: 'violet' })
})

test('a choice the server refuses is undone and the error is shown', async () => {
  fakeDevice(false)
  mockApi({
    'GET /api/me': json(adaWith({ theme: 'light', accent: 'blue' })),
    'PATCH /api/me/appearance': apiError(500, 'internal', 'Something went wrong'),
  })
  renderApp('/')
  const dialog = await openAppearance()

  await userEvent.click(within(dialog).getByRole('radio', { name: 'Dark' }))

  expect(await within(dialog).findByRole('alert')).toHaveTextContent('Something went wrong')
  expect(within(dialog).getByRole('radio', { name: 'Light' })).toBeChecked()
  expect(root).not.toHaveClass('dark')
})

test('System follows the device, also when it switches while the page is open', async () => {
  const device = fakeDevice(true)
  mockApi({ 'GET /api/me': json(adaWith({ theme: 'system', accent: 'blue' })) })
  renderApp('/')

  await waitFor(() => expect(root).toHaveClass('dark'))

  device.prefersDark(false)
  expect(root).not.toHaveClass('dark')
  device.prefersDark(true)
  expect(root).toHaveClass('dark')
})

test('Light and Dark do not listen to the device', async () => {
  const device = fakeDevice(true)
  mockApi({ 'GET /api/me': json(adaWith({ theme: 'light', accent: 'rose' })) })
  renderApp('/')

  await waitFor(() => expect(root).toHaveAttribute('data-accent', 'rose'))
  expect(root).not.toHaveClass('dark')
  expect(device.listeners.size).toBe(0)
})
