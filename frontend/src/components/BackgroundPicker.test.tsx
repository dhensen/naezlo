import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { expect, test } from 'vitest'

import { createQueryClient } from '../api/queryClient'
import { ACME, apiError, json, mockApi } from '../test/api'
import { BackgroundPicker } from './BackgroundPicker'
import type { PickerValue } from './BackgroundPicker'

const PHOTO_ID = '0190a000-0000-7000-8000-0000000000e1'
const UPLOAD = `POST /api/orgs/${ACME.id}/backgrounds`

/** The picker with its own state; `chosen` gets every value it reports. */
function renderPicker(initial: PickerValue = 'none') {
  const chosen: PickerValue[] = []
  function Picker() {
    const [value, setValue] = useState<PickerValue>(initial)
    return (
      <BackgroundPicker
        organizationId={ACME.id}
        value={value}
        onChange={(next) => {
          chosen.push(next)
          setValue(next)
        }}
        plainOptions={[
          { value: 'default', label: 'Use the default' },
          { value: 'none', label: 'None' },
        ]}
      />
    )
  }
  render(
    <QueryClientProvider client={createQueryClient({ retry: false })}>
      <Picker />
    </QueryClientProvider>,
  )
  return chosen
}

function png(size = 100, type = 'image/png') {
  return new File([new Uint8Array(size)], 'photo.png', { type })
}

test('every colour and gradient is a radio button with its name, in one group with the plain choices', async () => {
  mockApi({})
  const chosen = renderPicker('default')

  expect(screen.getByRole('group', { name: 'Background' })).toBeInTheDocument()
  expect(screen.getByRole('radio', { name: 'Use the default' })).toBeChecked()
  expect(radiosOf('Colours').map((radio) => radio.getAttribute('aria-label'))).toEqual([
    'Sky',
    'Mint',
    'Sand',
    'Rose',
    'Lavender',
    'Peach',
    'Sage',
    'Stone',
  ])
  expect(radiosOf('Gradients')).toHaveLength(6)

  await userEvent.click(screen.getByRole('radio', { name: 'Sunset' }))
  expect(screen.getByRole('radio', { name: 'Sunset' })).toBeChecked()
  expect(screen.getByRole('radio', { name: 'Use the default' })).not.toBeChecked()
  await userEvent.click(screen.getByRole('radio', { name: 'None' }))

  expect(chosen).toEqual([{ kind: 'preset', id: 'sunset-gradient' }, 'none'])
  // No upload yet, so there is no image to choose.
  expect(screen.queryByRole('radio', { name: 'Uploaded image' })).not.toBeInTheDocument()
})

function radiosOf(group: string) {
  return Array.from(screen.getByRole('group', { name: group }).querySelectorAll('input[type="radio"]'))
}

test('an uploaded image is chosen at once', async () => {
  const fetchMock = mockApi({ [UPLOAD]: json({ id: PHOTO_ID, content_type: 'image/png', size: 100 }, 201) })
  const chosen = renderPicker()

  await userEvent.upload(screen.getByLabelText('Upload image…'), png())

  const image = await screen.findByRole('radio', { name: 'Uploaded image' })
  expect(image).toBeChecked()
  expect(chosen).toEqual([{ kind: 'image', image_id: PHOTO_ID }])
  expect(fetchMock).toHaveBeenCalledTimes(1)
  // A preset can still be chosen instead, and the image again after it.
  await userEvent.click(screen.getByRole('radio', { name: 'Mint' }))
  await userEvent.click(image)
  expect(chosen.at(-1)).toEqual({ kind: 'image', image_id: PHOTO_ID })
  expect(screen.getByLabelText('Upload another image…')).toBeInTheDocument()
})

test('the current image of a project or list can be chosen again', () => {
  mockApi({})
  renderPicker({ kind: 'image', image_id: PHOTO_ID })

  expect(screen.getByRole('radio', { name: 'Uploaded image' })).toBeChecked()
})

test('a file that is too large or of another type is refused before it is sent', async () => {
  const fetchMock = mockApi({})
  const user = userEvent.setup({ applyAccept: false })
  renderPicker()

  await user.upload(screen.getByLabelText('Upload image…'), png(5 * 1024 * 1024 + 1))
  expect(screen.getByRole('alert')).toHaveTextContent('The image is larger than 5 MB.')

  await user.upload(screen.getByLabelText('Upload image…'), png(100, 'image/svg+xml'))
  expect(screen.getByRole('alert')).toHaveTextContent('Choose a PNG, JPEG or WebP image.')

  expect(fetchMock).not.toHaveBeenCalled()
})

test('an image the server refuses says why', async () => {
  mockApi({ [UPLOAD]: apiError(415, 'unsupported_image', 'Only PNG, JPEG and WebP images can be used') })
  const chosen = renderPicker()

  await userEvent.upload(screen.getByLabelText('Upload image…'), png())

  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('Only PNG, JPEG and WebP images can be used'),
  )
  expect(chosen).toEqual([])
  expect(screen.getByRole('radio', { name: 'None' })).toBeChecked()
})
