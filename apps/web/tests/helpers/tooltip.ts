import { act, fireEvent, screen } from '@testing-library/react';

/** Opens a control's tooltip the way a keyboard user does, by moving the focus to it, and returns its text. */
export function tooltipOf(control: HTMLElement): string {
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => control.focus());
  const text = screen.getByRole('tooltip').textContent ?? '';
  act(() => control.blur());
  return text;
}

/** Opens the tooltip of something that cannot take the focus, by resting the pointer on it, and returns its text. */
export async function hoverTooltipOf(element: HTMLElement): Promise<string> {
  fireEvent.pointerMove(element, { pointerType: 'mouse' });
  const tooltip = await screen.findByRole('tooltip');
  return tooltip.textContent ?? '';
}
