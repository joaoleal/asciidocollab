import { useRef, useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { AnchoredPanel } from '@/components/ui/anchored-panel';
import { Button } from '@/components/ui/button';

/** A page with a button that opens a panel, and something else to press or focus. */
function Page() {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button ref={button} opens="panel" onClick={() => setOpen((shown) => !shown)}>Agents</Button>
      {open && (
        <AnchoredPanel anchor={button} label="Agents here" onClose={() => setOpen(false)}>
          <Button>Pause</Button>
        </AnchoredPanel>
      )}
      <Button>Elsewhere</Button>
    </>
  );
}

function openPanel(): HTMLElement {
  render(<Page />);
  fireEvent.click(screen.getByRole('button', { name: 'Agents' }));
  return screen.getByRole('dialog', { name: 'Agents here' });
}

describe('AnchoredPanel', () => {
  it('takes the focus when it opens, from a button with a chevron', () => {
    expect(openPanel()).toHaveFocus();
    const button = screen.getByRole('button', { name: 'Agents' });
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    expect(button.querySelector('[data-opens-menu]')).not.toBeNull();
    expect(button.querySelector('[data-opens-dialog]')).toBeNull();
  });

  it('closes on Escape and gives the focus back to its button', () => {
    fireEvent.keyDown(openPanel(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Agents' })).toHaveFocus();
  });

  it('closes on a press elsewhere, not on one inside', () => {
    openPanel();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes when its button is pressed again', () => {
    openPanel();
    const button = screen.getByRole('button', { name: 'Agents' });
    fireEvent.pointerDown(button);
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes when the focus moves on, and stays while it moves inside', () => {
    openPanel();
    screen.getByRole('button', { name: 'Pause' }).focus();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.blur(screen.getByRole('button', { name: 'Pause' }), { relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }) });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
