import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { Button } from '@/components/ui/button';
import { Toolbar } from '@/components/ui/toolbar';

/** The elements a Tab key press would stop on inside the toolbar. */
function tabStops(): HTMLElement[] {
  return [...screen.getByRole('toolbar').querySelectorAll<HTMLElement>('button, input')].filter(
    (element) => element.tabIndex === 0,
  );
}

function press(key: string) {
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement)) throw new Error('nothing focused');
  fireEvent.keyDown(focused, { key });
}

function Row({ extra = false }: { extra?: boolean }) {
  return (
    <Toolbar label="Write tools">
      <Button size="toolbar" variant="ghost">Bold</Button>
      <Button size="toolbar" variant="ghost" disabledReason="The editor is still loading">Italic</Button>
      <input aria-label="Font size" type="text" defaultValue="14" />
      <Button size="toolbar" variant="ghost">Link</Button>
      {extra && <Button size="toolbar" variant="ghost">Footnote</Button>}
    </Toolbar>
  );
}

describe('Toolbar', () => {
  test('is a named toolbar with exactly one Tab stop', () => {
    render(<Row />);
    expect(screen.getByRole('toolbar', { name: 'Write tools' })).toBeInTheDocument();
    expect(tabStops()).toEqual([screen.getByRole('button', { name: 'Bold' })]);
  });

  test('moves focus with the arrows, Home and End, through unavailable items too, and keeps one Tab stop', () => {
    render(<Row />);
    act(() => screen.getByRole('button', { name: 'Bold' }).focus());

    press('ArrowRight');
    expect(screen.getByRole('button', { name: 'Italic' })).toHaveFocus();
    press('ArrowRight');
    const field = screen.getByRole('textbox', { name: 'Font size' });
    expect(field).toHaveFocus();
    if (!(field instanceof HTMLInputElement)) throw new Error('the field is not an input');
    field.setSelectionRange(2, 2);
    press('ArrowRight');
    expect(screen.getByRole('button', { name: 'Link' })).toHaveFocus();
    press('ArrowRight');
    expect(screen.getByRole('button', { name: 'Bold' })).toHaveFocus();
    press('ArrowLeft');
    expect(screen.getByRole('button', { name: 'Link' })).toHaveFocus();
    press('Home');
    expect(screen.getByRole('button', { name: 'Bold' })).toHaveFocus();
    press('End');
    expect(screen.getByRole('button', { name: 'Link' })).toHaveFocus();
    expect(tabStops()).toEqual([screen.getByRole('button', { name: 'Link' })]);
  });

  test('leaves the up and down arrows to a number field, so it can still change its value', () => {
    render(<Row />);
    const field = screen.getByRole('textbox', { name: 'Font size' });
    act(() => field.focus());
    const event = new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(field).toHaveFocus();
  });

  test('leaves Home, End and the arrows inside the text to a text field, so its caret moves', () => {
    render(<Row />);
    const field = screen.getByRole('textbox', { name: 'Font size' });
    if (!(field instanceof HTMLInputElement)) throw new Error('the field is not an input');
    act(() => field.focus());
    const kept = (key: string, caret: number, end = caret) => {
      field.setSelectionRange(caret, end);
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      field.dispatchEvent(event);
      return !event.defaultPrevented && document.activeElement === field;
    };
    expect(kept('Home', 1)).toBe(true);
    expect(kept('End', 1)).toBe(true);
    expect(kept('ArrowLeft', 1)).toBe(true);
    expect(kept('ArrowRight', 1)).toBe(true);
    expect(kept('ArrowLeft', 0, 2)).toBe(true);
    expect(kept('ArrowRight', 0, 2)).toBe(true);
  });

  test('moves on from a text field when an arrow points past the edge of its text', () => {
    render(<Row />);
    const field = screen.getByRole('textbox', { name: 'Font size' });
    if (!(field instanceof HTMLInputElement)) throw new Error('the field is not an input');
    act(() => field.focus());
    field.setSelectionRange(0, 0);
    press('ArrowLeft');
    expect(screen.getByRole('button', { name: 'Italic' })).toHaveFocus();
    expect(tabStops()).toEqual([screen.getByRole('button', { name: 'Italic' })]);
  });

  test('gives an item mounted later no Tab stop of its own', async () => {
    const { rerender } = render(<Row />);
    rerender(<Row extra />);
    await act(async () => {});
    expect(screen.getByRole('button', { name: 'Footnote' }).tabIndex).toBe(-1);
    expect(tabStops()).toHaveLength(1);
  });

  test('makes the item focus lands on the Tab stop', () => {
    render(<Row />);
    act(() => screen.getByRole('button', { name: 'Link' }).focus());
    expect(tabStops()).toEqual([screen.getByRole('button', { name: 'Link' })]);
  });

  test('ignores arrows pressed in a menu portaled out of it, which React still bubbles through it', () => {
    function WithMenu() {
      const [open] = useState(true);
      return (
        <Toolbar label="Write tools">
          <Button size="toolbar" variant="ghost">Bold</Button>
          <span>{open && createPortal(<button type="button">Heading 2</button>, document.body)}</span>
          <Button size="toolbar" variant="ghost">Link</Button>
        </Toolbar>
      );
    }
    render(<WithMenu />);
    const entry = screen.getByRole('button', { name: 'Heading 2' });
    act(() => entry.focus());
    press('ArrowRight');
    expect(entry).toHaveFocus();
  });
});
