import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { Settings, Trash2 } from 'lucide-react';
import { Button, IconButton, type ButtonSize, type ButtonVariant } from '@/components/ui/button';
import { PRESSED_INDICATOR } from '@/components/ui/pressed-indicator';
import { INDICATOR_DELAY_MS } from '@/hooks/use-delayed-flag';

const SIZES: ButtonSize[] = ['form', 'toolbar', 'compact'];
const VARIANTS: ButtonVariant[] = ['default', 'destructive', 'outline', 'secondary', 'ghost'];
const HEIGHT_CLASS: Record<ButtonSize, string> = { form: 'h-9', toolbar: 'h-8', compact: 'h-6' };

/** Opens the tooltip the way a keyboard user does and returns its text. */
async function tooltipOf(button: HTMLElement): Promise<string> {
  fireEvent.keyDown(document.body, { key: 'Tab' });
  await act(async () => button.focus());
  return screen.getByRole('tooltip').textContent ?? '';
}

beforeAll(() => {
  if (globalThis.ResizeObserver === undefined) {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      writable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
  }
});

describe('Button', () => {
  test('renders a native button that does not submit by default', () => {
    render(<Button>Click</Button>);
    const button = screen.getByRole('button', { name: 'Click' });
    expect(button.tagName).toBe('BUTTON');
    expect(button).toHaveAttribute('type', 'button');
  });

  test('renders its child as the root element when asChild is set', () => {
    render(
      <Button asChild icon={<Settings data-testid="icon" />}>
        <a href="/somewhere">Link</a>
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Link' });
    expect(link).toHaveAttribute('href', '/somewhere');
    expect(link).toContainElement(screen.getByTestId('icon'));
  });

  test.each(SIZES.flatMap((size) => VARIANTS.map((variant) => [size, variant] as const)))(
    'has one height for %s buttons, whatever the variant (%s), text or icon',
    (size, variant) => {
      render(
        <>
          <Button size={size} variant={variant}>Text</Button>
          <Button size={size} variant={variant} opens="menu">Menu</Button>
          <IconButton size={size} variant={variant} label="Icon" icon={<Settings />} />
          <IconButton size={size} variant={variant} label="Icon menu" icon={<Settings />} opens="menu" />
        </>,
      );
      for (const button of screen.getAllByRole('button')) {
        const heights = [...button.classList].filter((name) => name.startsWith('h-'));
        expect(heights).toEqual([HEIGHT_CLASS[size]]);
      }
    },
  );

  test('sizes the icon itself, whatever the caller passes', () => {
    render(<Button size="toolbar" icon={<Settings className="h-9 w-9" />}>Text</Button>);
    expect(screen.getByRole('button').className).toContain('[&_svg]:h-4');
  });

  test('marks a button that opens a menu with a chevron', () => {
    render(<Button opens="menu">main</Button>);
    const button = screen.getByRole('button', { name: 'main' });
    expect(button).toHaveAttribute('aria-haspopup', 'menu');
    expect(button.querySelector('[data-opens-menu]')).not.toBeNull();
  });

  test('marks a button that opens a dialog with dots that are not part of its name or its text', () => {
    render(<Button opens="dialog">Commit</Button>);
    const button = screen.getByRole('button', { name: 'Commit' });
    expect(button).toHaveAttribute('aria-haspopup', 'dialog');
    expect(button.querySelector('[data-opens-dialog]')).not.toBeNull();
    expect(button.textContent).toBe('Commit');
  });

  test('draws no dots on a button that shows no text', () => {
    render(<Button opens="dialog" icon={<svg />} aria-label="Notices">{null}</Button>);
    const button = screen.getByRole('button', { name: 'Notices' });
    expect(button.textContent).toBe('');
    expect(button.querySelector('[data-opens-dialog]')).toBeNull();
  });

  test('leaves a plain action without either mark', () => {
    render(<Button>Undo</Button>);
    const button = screen.getByRole('button', { name: 'Undo' });
    expect(button).not.toHaveAttribute('aria-haspopup');
    expect(button).toHaveTextContent(/^Undo$/);
    expect(button.querySelector('[data-opens-menu]')).toBeNull();
  });

  test('shows its name as the tooltip by default, without announcing it twice', async () => {
    render(<Button opens="dialog">Commit</Button>);
    const button = screen.getByRole('button', { name: 'Commit' });
    expect(await tooltipOf(button)).toBe('Commit ⋯');
    expect(button).not.toHaveAttribute('aria-describedby');
  });

  test('describes itself with a tooltip that says more than its name', async () => {
    render(<Button tooltip="Puts everything back as it was">Undo</Button>);
    const button = screen.getByRole('button', { name: 'Undo' });
    expect(await tooltipOf(button)).toBe('Puts everything back as it was');
    expect(button).toHaveAccessibleDescription('Puts everything back as it was');
  });

  test.each([
    ['a mouse press', () => fireEvent.pointerDown(document.body)],
    ['Escape closed a dialog', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
  ])('does not pop its tooltip when focus is moved to it after %s', async (_name, cause) => {
    render(<Button>Undo</Button>);
    const button = screen.getByRole('button');
    cause();
    await act(async () => button.focus());
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  test('says why it is disabled, stays focusable, and ignores every way of pressing it', async () => {
    const onClick = jest.fn();
    const onPointerDown = jest.fn();
    const onKeyDown = jest.fn();
    const onSubmit = jest.fn((event: React.SyntheticEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit" disabledReason="Enter a message first" onClick={onClick} onPointerDown={onPointerDown} onKeyDown={onKeyDown}>
          Commit
        </Button>
      </form>,
    );
    const button = screen.getByRole('button', { name: 'Commit' });
    expect(await tooltipOf(button)).toBe('Enter a message first');
    expect(button).toHaveFocus();
    expect(button).toHaveAccessibleDescription('Enter a message first');
    fireEvent.pointerDown(button);
    fireEvent.keyDown(button, { key: 'Enter' });
    button.click();
    expect(onClick).not.toHaveBeenCalled();
    expect(onPointerDown).not.toHaveBeenCalled();
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(button).toBeDisabled();
  });

  test('submits its form when enabled', () => {
    const onSubmit = jest.fn((event: React.SyntheticEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Button type="submit">Commit</Button>
      </form>,
    );
    screen.getByRole('button').click();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  test('ignores presses while busy, and shows a spinner only once the work outlasts a short delay', () => {
    jest.useFakeTimers();
    const onClick = jest.fn();
    render(<Button busy onClick={onClick} icon={<Settings data-testid="icon" />}>Push</Button>);
    const button = screen.getByRole('button', { name: 'Push' });
    button.click();
    expect(onClick).not.toHaveBeenCalled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button.querySelector('.animate-spin')).toBeNull();
    expect(screen.getByTestId('icon')).toBeInTheDocument();
    act(() => jest.advanceTimersByTime(INDICATOR_DELAY_MS));
    expect(button.querySelector('.animate-spin')).not.toBeNull();
    expect(screen.queryByTestId('icon')).not.toBeInTheDocument();
    jest.useRealTimers();
  });

  test('keeps its name when only the icon is shown', () => {
    render(<Button collapsible icon={<Settings />}>Settings</Button>);
    expect(screen.getByRole('button')).toHaveAttribute('aria-label', 'Settings');
  });

  test('exposes a toggle state', () => {
    render(<Button pressed={false}>Wrap</Button>);
    expect(screen.getByRole('button', { name: 'Wrap', pressed: false })).toBeInTheDocument();
  });

  test('marks a pressed toggle with an underline as well as its fill, so the state does not rest on colour alone', () => {
    render(
      <>
        <Button pressed>Wrap</Button>
        <Button pressed={false}>Blame</Button>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Wrap' })).toHaveClass('bg-accent', PRESSED_INDICATOR);
    expect(screen.getByRole('button', { name: 'Blame' })).not.toHaveClass(PRESSED_INDICATOR);
  });

  test('keeps the underline for toggles: an open menu trigger shares the fill but not the bar', () => {
    render(
      <Button opens="menu" aria-expanded>
        Insert
      </Button>,
    );
    const trigger = screen.getByRole('button', { name: 'Insert' });
    expect(trigger).toHaveClass('bg-accent');
    expect(trigger).not.toHaveClass(PRESSED_INDICATOR);
  });
});

describe('IconButton', () => {
  test('uses its label as name and tooltip', async () => {
    render(<IconButton label="Delete" icon={<Trash2 />} opens="dialog" />);
    const button = screen.getByRole('button', { name: 'Delete' });
    expect(await tooltipOf(button)).toBe('Delete ⋯');
  });

  test('falls back to the "more" dots, themselves a menu cue, when it opens a menu without an icon', () => {
    render(<IconButton label="Actions" opens="menu" />);
    const button = screen.getByRole('button', { name: 'Actions' });
    expect(button.querySelector('svg')).not.toBeNull();
    expect(button.querySelector('[data-opens-menu]')).toBeNull();
  });

  test('adds the chevron to any other icon that opens a menu', () => {
    render(<IconButton label="Git" icon={<Settings />} opens="menu" />);
    expect(screen.getByRole('button').querySelector('[data-opens-menu]')).not.toBeNull();
  });

  test('renders a link when asChild is set', () => {
    render(
      <IconButton asChild label="Back" icon={<Settings />}>
        <a href="/dashboard" />
      </IconButton>,
    );
    expect(screen.getByRole('link', { name: 'Back' }).querySelector('svg')).not.toBeNull();
  });
});

/**
 * Nothing here runs: `tsc` fails the build if any of these stops being a type error, because an
 * unused `@ts-expect-error` is itself an error.
 */
export const REJECTED_BY_TYPE = () => [
  // @ts-expect-error A caller cannot change a button's height, padding or font.
  <Button key="class" className="h-7">Text</Button>,
  // @ts-expect-error Nor through inline styles.
  <Button key="style" style={{ height: 7 }}>Text</Button>,
  // @ts-expect-error A native title would be a second tooltip.
  <Button key="title" title="Text">Text</Button>,
  // @ts-expect-error A button cannot be disabled without saying why.
  <Button key="disabled" disabled>Text</Button>,
  // @ts-expect-error Sizes are a closed set.
  <Button key="size" size="sm">Text</Button>,
  // @ts-expect-error An icon-only button needs a label.
  <IconButton key="label" icon={<Settings />} />,
];
