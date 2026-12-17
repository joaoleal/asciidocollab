import { fireEvent, screen } from '@testing-library/react';

/** Opens a select with the keyboard and returns its options. */
export function openOptions(trigger: HTMLElement): HTMLElement[] {
  fireEvent.keyDown(trigger, { key: 'Enter' });
  return screen.getAllByRole('option');
}

/** Opens a select and picks the option with this exact name, as a keyboard user would. */
export function pickOption(trigger: HTMLElement, name: string): void {
  openOptions(trigger);
  fireEvent.keyDown(screen.getByRole('option', { name }), { key: 'Enter' });
}

/** What a select offers, in order. The list is closed again afterwards. */
export function optionNames(trigger: HTMLElement): (string | null)[] {
  const names = openOptions(trigger).map((option) => option.textContent);
  fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
  return names;
}

/** The whole text in the closed box, which is the label of the chosen option. */
export function chosenOption(trigger: HTMLElement): string | null {
  expect(trigger).toHaveAttribute('role', 'combobox');
  return trigger.textContent;
}
