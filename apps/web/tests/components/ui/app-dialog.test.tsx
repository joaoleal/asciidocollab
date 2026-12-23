import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { GitBranch, Trash2 } from 'lucide-react';
import { AppDialog, type AppDialogProperties } from '@/components/ui/app-dialog';
import { Button } from '@/components/ui/button';

function renderDialog(overrides: Partial<Omit<AppDialogProperties, 'tone' | 'risk'>> = {}, children: React.ReactNode = <p>Body</p>) {
  const onOpenChange = jest.fn();
  render(
    <AppDialog
      open
      onOpenChange={onOpenChange}
      icon={GitBranch}
      title="Switch branch"
      description="Your work comes with you."
      footer={<Button type="submit">Switch</Button>}
      {...overrides}
    >
      {children}
    </AppDialog>,
  );
  return { onOpenChange, dialog: screen.getByRole('dialog', { name: 'Switch branch' }) };
}

describe('AppDialog', () => {
  test('always has an icon before its title, and is described by its description', () => {
    const { dialog } = renderDialog();
    const title = within(dialog).getByRole('heading', { name: 'Switch branch' });
    expect(title.querySelector('[data-dialog-icon]')).not.toBeNull();
    expect(dialog).toHaveAccessibleDescription('Your work comes with you.');
  });

  test('never grows past the window: only the body scrolls, with a scrollbar that stays visible', () => {
    const { dialog } = renderDialog({}, <p data-testid="long">Long</p>);
    expect(dialog.className).toContain('max-h-[calc(100dvh-2rem)]');
    const body = screen.getByTestId('long').closest('[data-dialog-body]');
    expect(body).toHaveClass('scroll-area', 'overflow-y-auto', 'min-h-0');
    const footer = screen.getByRole('button', { name: 'Switch' }).closest('[data-dialog-footer]');
    expect(footer).toHaveClass('shrink-0');
    expect(body).not.toContainElement(screen.getByRole('button', { name: 'Switch' }));
  });

  test('a body with lists in it stays still, so only the lists scroll', () => {
    const { dialog } = renderDialog({ body: 'fill' });
    expect(dialog.querySelector('[data-dialog-body]')).toHaveClass('overflow-hidden');
    expect(dialog.querySelector('[data-dialog-body]')).not.toHaveClass('overflow-y-auto');
  });

  test('keeps its content while it fades out, though the caller has already dropped it', () => {
    // jsdom runs no animations; Radix keeps the dialog mounted as long as the style names one for leaving.
    const original = globalThis.getComputedStyle;
    // It reads the name from one live style object, hence a getter.
    const styles = jest.spyOn(globalThis, 'getComputedStyle').mockImplementation((element) =>
      Object.defineProperty(original(element), 'animationName', {
        configurable: true,
        get: () => (element instanceof HTMLElement && element.dataset.state === 'closed' ? 'overlay-out' : 'overlay-in'),
      }),
    );
    try {
      const shell = { onOpenChange: jest.fn(), icon: GitBranch, title: 'Move file', footer: null };
      const { rerender } = render(<AppDialog {...shell} open description="To chapters/one.adoc" error="It already exists.">Body</AppDialog>);
      rerender(<AppDialog {...shell} open={false} description="To " error={null} />);
      expect(screen.getByText('To chapters/one.adoc')).toBeInTheDocument();
      expect(screen.getByText('It already exists.')).toBeInTheDocument();
      expect(screen.getByText('Body')).toBeInTheDocument();
    } finally {
      styles.mockRestore();
    }
  });

  test('leaves no gap for a body that has nothing in it', () => {
    const { dialog } = renderDialog({}, null);
    expect(dialog.querySelector('[data-dialog-body]')).toBeNull();
  });

  test('shows no warning sign for a neutral dialog', () => {
    const { dialog } = renderDialog();
    expect(dialog.querySelectorAll('svg')).toHaveLength(1);
    expect(dialog.querySelector('[data-dialog-icon]')).toHaveClass('text-primary');
  });

  test.each([
    ['warning' as const, 'text-[hsl(var(--warning))]'],
    ['destructive' as const, 'text-[hsl(var(--diff-removed))]'],
  ])('a %s dialog colours its icon and states the risk', (tone, colour) => {
    render(
      <AppDialog
        open
        onOpenChange={jest.fn()}
        icon={Trash2}
        tone={tone}
        risk="Two uncommitted files will be deleted."
        title="Delete"
        description="Deletes the project."
        footer={<Button>Delete</Button>}
      />,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('[data-dialog-icon]')).toHaveClass(colour);
    expect(within(dialog).getByText('Two uncommitted files will be deleted.')).toBeInTheDocument();
  });

  test('announces its one error directly above the buttons', () => {
    renderDialog({ error: 'The server refused.' });
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('The server refused.');
    expect(alert.nextElementSibling).toHaveAttribute('data-dialog-footer');
  });

  test('renders no error region without an error', () => {
    renderDialog({ error: null });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('submits body and footer as one form', () => {
    const onSubmit = jest.fn((event: React.SyntheticEvent) => event.preventDefault());
    renderDialog({ onSubmit });
    screen.getByRole('button', { name: 'Switch' }).click();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  test('is closed only by its buttons unless told otherwise', () => {
    const { onOpenChange, dialog } = renderDialog();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test('closes on Escape when allowed to', () => {
    const { onOpenChange, dialog } = renderDialog({ dismissal: 'escape' });
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

const BASE = {
  open: true,
  onOpenChange: () => {},
  icon: GitBranch,
  title: 'Title',
  description: 'Description',
  footer: null,
};

/** Type-level guarantees; `tsc` fails if one of these stops being an error. */
export const REJECTED_BY_TYPE = () => [
  // @ts-expect-error A warning has to name what can be lost.
  <AppDialog key="warning" {...BASE} tone="warning" />,
  // @ts-expect-error So does a destructive dialog.
  <AppDialog key="destructive" {...BASE} tone="destructive" />,
  // @ts-expect-error A neutral dialog has no risk to state.
  <AppDialog key="neutral" {...BASE} risk="Nothing is lost." />,
  // @ts-expect-error Every dialog has an icon.
  <AppDialog key="icon" {...BASE} icon={undefined} />,
];
