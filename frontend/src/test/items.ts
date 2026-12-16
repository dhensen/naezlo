import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

/** Open the "⋯" menu of an item's row; gives the menu. */
export async function openMenu(title: string): Promise<HTMLElement> {
  const [trigger] = await screen.findAllByRole('button', { name: `More actions for ${title}` })
  await userEvent.click(trigger)
  return screen.getByRole('group', { name: `Actions for ${title}` })
}

/** Choose something from the "⋯" menu of an item's row. */
export async function chooseAction(title: string, action: string): Promise<void> {
  await userEvent.click(within(await openMenu(title)).getByRole('button', { name: action }))
}

/** Press an item in its list; gives the opened item. */
export async function openItem(title: string): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name: `Details of ${title}` }))
  return screen.findByRole('dialog', { name: `Details of ${title}` })
}
