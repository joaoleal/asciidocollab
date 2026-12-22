import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { DisplayNameCard } from '@/app/(dashboard)/dashboard/account/display-name-card';

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mockRefresh }),
}));

const mockUpdateProfile = jest.fn().mockResolvedValue(undefined);
jest.mock('@/lib/api', () => ({
  authApi: {
    updateProfile: (...arguments_: unknown[]) => mockUpdateProfile(...arguments_),
  },
  ApiError: class ApiError extends Error {},
}));

jest.mock('@/components/avatar', () => ({
  Avatar: ({ avatarKey, displayName, motion }: { avatarKey: string | null; displayName: string; motion?: string }) => (
    <span data-testid={`avatar-${avatarKey ?? 'null'}`} data-motion={motion}>{displayName}</span>
  ),
}));

jest.mock('@/lib/avatars', () => ({
  DICEBEAR_STYLES: {
    'initials': { bundled: {}, load: () => Promise.resolve({}), label: 'Initials' },
    'initial-face': {
      load: () => Promise.resolve({}), label: 'Initial Face',
      variants: [
        { id: 'e1', options: { eyesVariant: 'variant01', backgroundColor: ['#111'] } },
        { id: 'e2', options: { eyesVariant: 'variant02', backgroundColor: ['#222'] } },
        { id: 'e3', options: { eyesVariant: 'variant03', backgroundColor: ['#333'] } },
      ],
    },
    'bottts-neutral': {
      load: () => Promise.resolve({}), label: 'Bottts Neutral',
      variants: [
        { id: 'v1', options: { seed: 'v1' } },
        { id: 'v2', options: { seed: 'v2' } },
        { id: 'v3', options: { seed: 'v3' } },
      ],
    },
    'pixel-art': {
      load: () => Promise.resolve({}), label: 'Pixel Art',
      variants: [{ id: 'v1', options: { seed: 'v1' } }],
    },
  },
  DEFAULT_AVATAR_STYLE: 'initials',
}));

/**
 * Sends the pointer events a finger tap starts with. jsdom has no `PointerEvent`, so `pointerType` is set
 * on the native events React reads (it builds `onPointerEnter` from `pointerover`).
 */
function tapEnter(element: Element): void {
  for (const type of ['pointerover', 'pointerenter']) {
    const event = new MouseEvent(type, { bubbles: type === 'pointerover' });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    fireEvent(element, event);
  }
}

/** Moves keyboard focus to an element the way a Tab press does: the key first, then the focus. */
function tabTo(element: Element): void {
  fireEvent.keyDown(document, { key: 'Tab' });
  fireEvent.focus(element);
}

describe('DisplayNameCard with avatar picker', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('renders all DiceBear styles as selectable options', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    for (const label of ['Initials', 'Initial Face', 'Bottts Neutral', 'Pixel Art']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
  });

  test('the variant grid previews each animation; a style tile moves only while its tile is pointed at', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);
    expect(screen.getByTestId('avatar-bottts-neutral:v1')).toHaveAttribute('data-motion', 'always');

    const tile = screen.getByRole('button', { name: /Pixel Art/ });
    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'still');

    // Anywhere on the tile counts, its label and padding included, not just the small avatar.
    fireEvent.pointerEnter(tile);
    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'always');
    expect(screen.getByTestId('avatar-initials')).toHaveAttribute('data-motion', 'still');

    fireEvent.pointerLeave(tile);
    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'still');
  });

  test('a style tile reached with the keyboard previews its animation until focus moves on', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);
    const tile = screen.getByRole('button', { name: /Pixel Art/ });

    tabTo(tile);
    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'always');

    fireEvent.blur(tile);
    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'still');
  });

  test('a focused style tile keeps previewing while the mouse passes over another tile', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);
    const focused = screen.getByRole('button', { name: /Pixel Art/ });
    const other = screen.getByRole('button', { name: /Initial Face/ });

    tabTo(focused);
    fireEvent.pointerEnter(other);
    fireEvent.pointerLeave(other);

    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'always');
  });

  test('a style tile clicked with the mouse stops previewing once the pointer leaves', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);
    const tile = screen.getByRole('button', { name: /Pixel Art/ });

    fireEvent.pointerEnter(tile);
    fireEvent.pointerDown(tile);
    fireEvent.focus(tile);
    fireEvent.pointerUp(tile);
    fireEvent.pointerLeave(tile);

    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'still');
  });

  test('clicking the tile that has keyboard focus stops its preview once the pointer leaves', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);
    const tile = screen.getByRole('button', { name: /Pixel Art/ });

    tabTo(tile);
    // The tile already has focus, so the click fires no focus or blur of its own.
    fireEvent.pointerEnter(tile);
    fireEvent.pointerDown(tile);
    fireEvent.pointerUp(tile);
    fireEvent.pointerLeave(tile);

    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'still');
  });

  test('a key pressed on a tile focused by a click starts its preview', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);
    const tile = screen.getByRole('button', { name: /Pixel Art/ });

    fireEvent.pointerDown(tile);
    fireEvent.focus(tile);
    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'still');

    fireEvent.keyDown(tile, { key: ' ' });
    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'always');
  });

  test('a tap does not pin the preview, though its focus arrives after the finger lifts', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);
    const tile = screen.getByRole('button', { name: /Pixel Art/ });

    // The order a touch browser sends: the press, the lift, the leave, then the emulated focus.
    fireEvent.pointerDown(tile);
    fireEvent.pointerUp(tile);
    fireEvent.pointerLeave(tile);
    fireEvent.focus(tile);

    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'still');
  });

  test('after any pointer press, keyboard focus previews again', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);
    const tile = screen.getByRole('button', { name: /Pixel Art/ });

    fireEvent.pointerDown(tile);
    fireEvent.pointerLeave(tile);
    tabTo(screen.getByRole('button', { name: /Initial Face/ }));

    expect(screen.getByTestId('avatar-initial-face')).toHaveAttribute('data-motion', 'always');
  });

  test('a shortcut or bare modifier key does not count as moving focus with the keyboard', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);
    const tile = screen.getByRole('button', { name: /Pixel Art/ });

    // Click the tile, Alt+Tab away and back: the browser focuses the tile again.
    fireEvent.pointerDown(tile);
    fireEvent.keyDown(document, { key: 'Alt', altKey: true });
    fireEvent.keyDown(document, { key: 'Tab', altKey: true });
    fireEvent.keyDown(document, { key: 'c', ctrlKey: true });
    fireEvent.focus(tile);

    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'still');
  });

  test('tapping a style tile does not leave its preview running', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);

    tapEnter(screen.getByRole('button', { name: /Pixel Art/ }));

    expect(screen.getByTestId('avatar-pixel-art')).toHaveAttribute('data-motion', 'still');
  });

  test('highlights the active style', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);
    const activeButton = screen.getByRole('button', { name: /bottts neutral/i });
    expect(activeButton).toHaveAttribute('aria-pressed', 'true');
  });

  test('submit PATCH includes selected avatarKey', async () => {
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    fireEvent.click(screen.getByRole('button', { name: /bottts neutral/i }));
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: 'Alice Updated' } });
    fireEvent.submit(screen.getByRole('form', { name: /update display name/i }));
    await waitFor(() => {
      expect(mockUpdateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ displayName: 'Alice Updated', avatarKey: 'bottts-neutral' }),
      );
    });
  });

  test('refreshes the route after saving so the top-right menu updates immediately', async () => {
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    fireEvent.click(screen.getByRole('button', { name: /bottts neutral/i }));
    fireEvent.submit(screen.getByRole('form', { name: /update display name/i }));
    await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
  });

  test('does not refresh when the save fails', async () => {
    mockUpdateProfile.mockRejectedValueOnce(new Error('nope'));
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    fireEvent.click(screen.getByRole('button', { name: /bottts neutral/i }));
    fireEvent.submit(screen.getByRole('form', { name: /update display name/i }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  test('variant picker appears for styles with variants, including Initial Face eyes', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    // Plain Initials has no variants.
    expect(screen.queryByText('Variant')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /bottts neutral/i }));
    expect(screen.getByText('Variant')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Variant 1' })).toBeInTheDocument();
    // Initial Face exposes its eyes as variants while keeping the name's initials.
    fireEvent.click(screen.getByRole('button', { name: /initial face/i }));
    expect(screen.getByText('Variant')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Variant 3' })).toBeInTheDocument();
    // Back to plain Initials — no variants.
    fireEvent.click(screen.getByRole('button', { name: /initials/i }));
    expect(screen.queryByText('Variant')).not.toBeInTheDocument();
  });

  test('selecting an Initial Face eyes variant saves style:variant', async () => {
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    fireEvent.click(screen.getByRole('button', { name: /initial face/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Variant 2' }));
    fireEvent.submit(screen.getByRole('form', { name: /update display name/i }));
    await waitFor(() => {
      expect(mockUpdateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ displayName: 'Alice', avatarKey: 'initial-face:e2' }),
      );
    });
  });

  test('selecting a variant saves style:seed', async () => {
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    fireEvent.click(screen.getByRole('button', { name: /bottts neutral/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Variant 1' }));
    fireEvent.submit(screen.getByRole('form', { name: /update display name/i }));
    await waitFor(() => {
      expect(mockUpdateProfile).toHaveBeenCalledWith(
        expect.objectContaining({ displayName: 'Alice', avatarKey: 'bottts-neutral:v1' }),
      );
    });
  });

  test('active variant button is aria-pressed', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral:v2" />);
    expect(screen.getByRole('button', { name: 'Variant 2' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Variant 1' })).toHaveAttribute('aria-pressed', 'false');
  });

  test('clicking the already-selected style button clears the variant selection', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey="bottts-neutral" />);
    // Pick a variant
    fireEvent.click(screen.getByRole('button', { name: 'Variant 1' }));
    expect(screen.getByRole('button', { name: 'Variant 1' })).toHaveAttribute('aria-pressed', 'true');
    // Click the style button again — should clear the variant
    fireEvent.click(screen.getByRole('button', { name: /bottts neutral/i }));
    expect(screen.getByRole('button', { name: 'Variant 1' })).toHaveAttribute('aria-pressed', 'false');
  });

  test('shows no error when a touched display-name field is still valid', () => {
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    fireEvent.blur(screen.getByRole('textbox')); // touched, but value is valid
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('defaults the avatar style when avatarKey prop is omitted', () => {
    render(<DisplayNameCard displayName="Alice" />);
    expect(screen.getByRole('button', { name: /initials/i })).toHaveAttribute('aria-pressed', 'true');
  });

  test('shows a validation error and falls back to the initial name when cleared', async () => {
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/display name cannot be empty/i);
    });
    // displayName is empty, so the avatar preview falls back to the initial name.
    expect(screen.getAllByText('Alice').length).toBeGreaterThan(0);
  });

  test('submitting with no changes does not call the API', async () => {
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    fireEvent.submit(screen.getByRole('form', { name: /update display name/i }));
    await waitFor(() => {
      expect(mockUpdateProfile).not.toHaveBeenCalled();
    });
  });

  test('shows the API error message when the update fails with an ApiError', async () => {
    const { ApiError } = require('@/lib/api');
    mockUpdateProfile.mockRejectedValueOnce(new ApiError('Display name already taken'));
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Alice 2' } });
    fireEvent.submit(screen.getByRole('form', { name: /update display name/i }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/display name already taken/i);
    });
  });

  test('clears the previous success timer on a second save', async () => {
    render(<DisplayNameCard displayName="Alice" avatarKey={null} />);
    const input = screen.getByRole('textbox');

    fireEvent.change(input, { target: { value: 'Alice 2' } });
    fireEvent.submit(screen.getByRole('form', { name: /update display name/i }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/saved/i));

    fireEvent.change(input, { target: { value: 'Alice 3' } });
    fireEvent.submit(screen.getByRole('form', { name: /update display name/i }));
    await waitFor(() => expect(mockUpdateProfile).toHaveBeenCalledTimes(2));
  });
});
