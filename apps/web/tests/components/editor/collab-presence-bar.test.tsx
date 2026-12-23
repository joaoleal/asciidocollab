import { act, render, screen } from '@testing-library/react';
import { CollabPresenceBar } from '@/components/editor/collab-presence-bar';
import type { AwarenessLike } from '@/hooks/use-collab-presence';
import type { AwarenessUser } from '@/lib/collab/awareness-user';
import { PRESENCE_EXIT_MS, PRESENCE_LINGER_MS } from '@/hooks/use-lingering-participants';

// Render the shared DiceBear avatar as a lightweight stub so the participant's avatar key is queryable
// without generating SVG in jsdom — the presence bar's job is to pass that key through.
jest.mock('@/components/avatar', () => ({
  Avatar: ({ displayName, avatarKey }: { displayName: string; avatarKey: string | null }) =>
    require('react').createElement('span', {
      'data-testid': 'participant-avatar',
      'data-avatar-key': avatarKey ?? '',
      'data-display-name': displayName,
    }),
}));

function user(userId: string, name: string, avatarKey: string | null = null): { user: AwarenessUser } {
  return { user: { userId, name, color: '#30bced', colorLight: '#30bced33', avatarKey } };
}

function fakeAwareness(localClientId: number, states: Map<number, { user?: AwarenessUser }>): AwarenessLike {
  return {
    clientID: localClientId,
    getStates: () => states,
    on: () => {},
    off: () => {},
  };
}

describe('CollabPresenceBar', () => {
  test('renders other participants and excludes the local client', () => {
    const states = new Map([
      [1, user('u-local', 'Me')],
      [2, user('u-bea', 'Bea')],
    ]);
    render(<CollabPresenceBar awareness={fakeAwareness(1, states)} />);

    expect(screen.getByTestId('collab-presence-bar')).toBeInTheDocument();
    expect(screen.getByText('Bea')).toBeInTheDocument();
    expect(screen.queryByText('Me')).not.toBeInTheDocument();
  });

  test('dedupes the same userId across multiple tabs into one identity', () => {
    const states = new Map([
      [1, user('u-local', 'Me')],
      [2, user('u-bea', 'Bea')],
      [3, user('u-bea', 'Bea')], // same user, second tab
    ]);
    render(<CollabPresenceBar awareness={fakeAwareness(1, states)} />);

    expect(screen.getAllByText('Bea')).toHaveLength(1);
  });

  test('shows a count of distinct other participants', () => {
    const states = new Map([
      [1, user('u-local', 'Me')],
      [2, user('u-bea', 'Bea')],
      [3, user('u-bea', 'Bea')],
      [4, user('u-cam', 'Cam')],
    ]);
    render(<CollabPresenceBar awareness={fakeAwareness(1, states)} />);

    expect(screen.getByTestId('collab-presence-count')).toHaveTextContent('2');
  });

  test("renders each participant's DiceBear avatar, driven by their configured avatar key", () => {
    const states = new Map([
      [1, user('u-local', 'Me')],
      [2, user('u-bea', 'Bea', 'bottts:3')],
    ]);
    render(<CollabPresenceBar awareness={fakeAwareness(1, states)} />);

    const avatar = screen.getByTestId('participant-avatar');
    expect(avatar).toHaveAttribute('data-avatar-key', 'bottts:3');
    expect(avatar).toHaveAttribute('data-display-name', 'Bea');
  });

  test('renders nothing when there are no other participants', () => {
    const states = new Map([[1, user('u-local', 'Me')]]);
    const { container } = render(<CollabPresenceBar awareness={fakeAwareness(1, states)} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('renders nothing when awareness is null', () => {
    const { container } = render(<CollabPresenceBar awareness={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

/** An awareness whose states a test changes, announcing each change the way Yjs does. */
function liveAwareness(localClientId: number, initial: Map<number, { user?: AwarenessUser }>) {
  let states = initial;
  const listeners = new Set<() => void>();
  const awareness: AwarenessLike = {
    clientID: localClientId,
    getStates: () => states,
    on: (_event, listener) => listeners.add(listener),
    off: (_event, listener) => listeners.delete(listener),
  };
  const setStates = (next: Map<number, { user?: AwarenessUser }>) => {
    states = next;
    act(() => {
      for (const listener of listeners) listener();
    });
  };
  return { awareness, setStates };
}

describe('CollabPresenceBar arrivals and departures', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('a newcomer fades in; nobody scales or moves', () => {
    const live = liveAwareness(1, new Map([[1, user('u-local', 'Me')]]));
    render(<CollabPresenceBar awareness={live.awareness} />);
    live.setStates(new Map([[1, user('u-local', 'Me')], [2, user('u-bea', 'Bea')]]));

    const chip = screen.getByTestId('collab-presence-participant');
    expect(chip).toHaveClass('animate-fade-in');
    expect(chip.className).not.toMatch(/scale|translate|overlay/);
  });

  test('the count disappears, rather than reading 0, while the last collaborator fades out', () => {
    const live = liveAwareness(1, new Map([[1, user('u-local', 'Me')], [2, user('u-bea', 'Bea')]]));
    render(<CollabPresenceBar awareness={live.awareness} />);
    live.setStates(new Map([[1, user('u-local', 'Me')]]));
    act(() => jest.advanceTimersByTime(PRESENCE_LINGER_MS));
    expect(screen.getByText('Bea')).toBeInTheDocument();
    expect(screen.queryByTestId('collab-presence-count')).not.toBeInTheDocument();
  });

  test('a departed collaborator stays a few seconds, then fades out and is removed', () => {
    const live = liveAwareness(1, new Map([[1, user('u-local', 'Me')], [2, user('u-bea', 'Bea')], [3, user('u-cam', 'Cam')]]));
    render(<CollabPresenceBar awareness={live.awareness} />);
    live.setStates(new Map([[1, user('u-local', 'Me')], [3, user('u-cam', 'Cam')]]));

    act(() => jest.advanceTimersByTime(PRESENCE_LINGER_MS - 1));
    expect(screen.getByText('Bea')).toBeInTheDocument();
    expect(screen.getByTestId('collab-presence-count')).toHaveTextContent('2');

    act(() => jest.advanceTimersByTime(1));
    const leaving = screen.getByText('Bea').closest('[data-testid="collab-presence-participant"]');
    expect(leaving).toHaveAttribute('data-leaving', 'true');
    expect(leaving).toHaveClass('animate-fade-out');
    expect(screen.getByTestId('collab-presence-count')).toHaveTextContent('1');

    act(() => jest.advanceTimersByTime(PRESENCE_EXIT_MS));
    expect(screen.queryByText('Bea')).not.toBeInTheDocument();
  });

  test('opening another document shows only who is in it: nobody lingers from the one left', () => {
    const first = liveAwareness(1, new Map([[1, user('u-local', 'Me')], [2, user('u-bob', 'Bob')]]));
    const { rerender } = render(<CollabPresenceBar awareness={first.awareness} />);
    expect(screen.getByText('Bob')).toBeInTheDocument();

    const second = liveAwareness(5, new Map([[5, user('u-local', 'Me')], [6, user('u-cam', 'Cam')]]));
    rerender(<CollabPresenceBar awareness={second.awareness} />);
    expect(screen.queryByText('Bob')).not.toBeInTheDocument();
    expect(screen.getByText('Cam')).toBeInTheDocument();
    expect(screen.getByTestId('collab-presence-count')).toHaveTextContent('1');
  });

  test('a collaborator who reconnects inside the window keeps the same chip and never animates out', () => {
    const live = liveAwareness(1, new Map([[1, user('u-local', 'Me')], [2, user('u-bea', 'Bea')]]));
    render(<CollabPresenceBar awareness={live.awareness} />);
    const before = screen.getByTestId('collab-presence-participant');

    live.setStates(new Map([[1, user('u-local', 'Me')]]));
    act(() => jest.advanceTimersByTime(2000));
    // A reconnection is a new awareness client for the same user.
    live.setStates(new Map([[1, user('u-local', 'Me')], [7, user('u-bea', 'Bea')]]));
    act(() => jest.advanceTimersByTime(PRESENCE_LINGER_MS * 2));

    const after = screen.getByTestId('collab-presence-participant');
    expect(after).toBe(before);
    expect(after).not.toHaveAttribute('data-leaving');
  });
});
