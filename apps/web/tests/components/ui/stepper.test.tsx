import { useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Stepper, StepperValue } from '@/components/ui/stepper';
import { Toolbar } from '@/components/ui/toolbar';
import { Button } from '@/components/ui/button';

function Size({ start = 14, inToolbar = false }: { start?: number; inToolbar?: boolean }) {
  const [size, setSize] = useState(start);
  const stepper = (
    <Stepper
      decrease={{ label: 'Smaller', onStep: () => setSize(size - 1), disabledReason: size <= 8 && 'Already the smallest size' }}
      increase={{ label: 'Larger', onStep: () => setSize(size + 1), disabledReason: size >= 32 && 'Already the largest size' }}
    >
      <StepperValue label="Size" value={size} min={8} max={32} text={`${size} px`} largeStep={5} onChange={setSize} />
    </Stepper>
  );
  if (!inToolbar) return stepper;
  return (
    <Toolbar label="Settings tools">
      <Button size="toolbar" variant="ghost">Before</Button>
      {stepper}
      <Button size="toolbar" variant="ghost">After</Button>
    </Toolbar>
  );
}

function value(): HTMLElement {
  return screen.getByRole('spinbutton', { name: 'Size' });
}

function press(key: string) {
  fireEvent.keyDown(value(), { key });
}

describe('Stepper', () => {
  test('steps with its two buttons and shows the value as a spinbutton', () => {
    render(<Size />);
    fireEvent.click(screen.getByRole('button', { name: 'Larger' }));
    expect(value()).toHaveTextContent('15 px');
    expect(value()).toHaveAttribute('aria-valuenow', '15');
    expect(value()).toHaveAttribute('aria-valuetext', '15 px');
    fireEvent.click(screen.getByRole('button', { name: 'Smaller' }));
    expect(value()).toHaveAttribute('aria-valuenow', '14');
  });

  test('keeps a step that cannot be taken focusable, saying why, and ignores it', () => {
    render(<Size start={32} />);
    const larger = screen.getByRole('button', { name: 'Larger' });
    expect(larger).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(larger);
    expect(value()).toHaveAttribute('aria-valuenow', '32');
  });

  test('moves by 1 on the arrows and by the large step on Page Up and Page Down, inside the range', () => {
    render(<Size />);
    press('ArrowUp');
    expect(value()).toHaveAttribute('aria-valuenow', '15');
    press('ArrowDown');
    press('ArrowDown');
    expect(value()).toHaveAttribute('aria-valuenow', '13');
    press('PageUp');
    expect(value()).toHaveAttribute('aria-valuenow', '18');
    press('PageDown');
    press('PageDown');
    press('PageDown');
    expect(value()).toHaveAttribute('aria-valuenow', '8');
  });

  test('goes to the ends of the range on Home and End outside a toolbar', () => {
    render(<Size />);
    press('End');
    expect(value()).toHaveAttribute('aria-valuenow', '32');
    press('Home');
    expect(value()).toHaveAttribute('aria-valuenow', '8');
  });

  test('is three stops of a toolbar, which keeps Left, Right, Home and End for moving between its controls', () => {
    render(<Size inToolbar />);
    act(() => screen.getByRole('button', { name: 'Smaller' }).focus());
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowRight' });
    expect(value()).toHaveFocus();
    press('ArrowRight');
    expect(screen.getByRole('button', { name: 'Larger' })).toHaveFocus();
    act(() => value().focus());
    press('ArrowLeft');
    expect(screen.getByRole('button', { name: 'Smaller' })).toHaveFocus();
    act(() => value().focus());
    press('End');
    expect(screen.getByRole('button', { name: 'After' })).toHaveFocus();
    expect(value()).toHaveAttribute('aria-valuenow', '14');
    act(() => value().focus());
    press('ArrowUp');
    expect(value()).toHaveAttribute('aria-valuenow', '15');
    expect(value()).toHaveFocus();
  });
});
