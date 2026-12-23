import { act, fireEvent, screen } from '@testing-library/react';
import { OPEN_DELAY_MS } from '@/components/ui/tooltip';

/** Opens a control's tooltip the way a keyboard user does, by moving the focus to it, and returns its text. */
export function tooltipOf(control: HTMLElement): string {
  fireEvent.keyDown(document.body, { key: 'Tab' });
  act(() => control.focus());
  const text = screen.getByRole('tooltip').textContent ?? '';
  act(() => control.blur());
  return text;
}

/**
 * Opens the tooltip of something that cannot take the focus, by resting the pointer on it for exactly the open
 * delay, and returns its text. The delay runs on fake timers, so a slow machine cannot use up the wait for it.
 */
export function hoverTooltipOf(element: HTMLElement): string {
  jest.useFakeTimers();
  try {
    fireEvent.pointerMove(element, { pointerType: 'mouse' });
    act(() => {
      jest.advanceTimersByTime(OPEN_DELAY_MS);
    });
    return screen.getByRole('tooltip').textContent ?? '';
  } finally {
    jest.useRealTimers();
  }
}
