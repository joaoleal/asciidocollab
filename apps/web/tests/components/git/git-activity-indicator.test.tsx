import { act, render, screen } from '@testing-library/react';
import {
  FINISHED_SHOWN_MS,
  GitActivityIndicator,
  gitActivityStyle,
  type GitActivityIndicatorProperties,
} from '@/components/git/git-activity-indicator';
import { FINISHED_HELD_MS } from '@/hooks/use-git-activity';
import type { GitOperationKind, GitOperationState, GitOperationStatusDto } from '@asciidocollab/shared';

function operation(overrides: Partial<GitOperationStatusDto> = {}): GitOperationStatusDto {
  return {
    id: 'op1',
    kind: 'PULL',
    state: 'RUNNING',
    progress: 40,
    errorCode: null,
    driftSummary: null,
    ...overrides,
  };
}

describe('gitActivityStyle', () => {
  test.each<[GitOperationKind, GitOperationState, string]>([
    ['PULL', 'RUNNING', 'Git activity: Pull in progress'],
    ['PULL', 'QUEUED', 'Git activity: Pull in progress'],
    ['PUSH', 'RUNNING', 'Git activity: Push in progress'],
    ['IMPORT', 'QUEUED', 'Git activity: Import in progress'],
    ['BRANCH_SWITCH', 'RUNNING', 'Git activity: Branch switch in progress'],
  ])('maps kind=%s state=%s to the expected label', (kind, state, expectedLabel) => {
    const style = gitActivityStyle(operation({ kind, state }));
    expect(style).not.toBeNull();
    expect(style?.label).toBe(expectedLabel);
    expect(style?.spinning).toBe(true);
    expect(style?.className).toContain('--info');
  });

  test('an AWAITING_CONFLICT pull reads as paused, not spinning, with the warning token', () => {
    const style = gitActivityStyle(operation({ kind: 'PULL', state: 'AWAITING_CONFLICT' }));
    expect(style?.className).toBe('text-[hsl(var(--warning))]');
    expect(style?.label).toBe('Pull paused — conflicts');
    expect(style?.spinning).toBe(false);
    expect(style?.icon).toBeDefined();
  });

  test.each<GitOperationState>(['QUEUED', 'RUNNING'])(
    'treats a %s remote refresh as background noise, not activity to announce',
    (state) => {
      // The git worker fetches every few seconds while a project is open; announcing each one would
      // flash "Fetch in progress" in every member's header around the clock.
      expect(gitActivityStyle(operation({ kind: 'FETCH', state }))).toBeNull();
    },
  );

  test.each<GitOperationState>(['SUCCEEDED', 'FAILED', 'ABORTED'])(
    'returns null for a terminal state (%s) even though this should not normally be passed in',
    (state) => {
      expect(gitActivityStyle(operation({ state }))).toBeNull();
    },
  );
});

/** Default props for the indicator, so each test only overrides what it cares about. */
function indicatorProperties(
  overrides: Partial<GitActivityIndicatorProperties> = {},
): GitActivityIndicatorProperties {
  return { activeOperation: null, ...overrides };
}

describe('GitActivityIndicator', () => {
  test('shows and says nothing when there is no active operation', () => {
    render(<GitActivityIndicator {...indicatorProperties()} />);
    expect(screen.queryByTestId('git-activity-indicator')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  test('renders the labelled indicator for a RUNNING pull', () => {
    render(<GitActivityIndicator {...indicatorProperties({ activeOperation: operation({ kind: 'PULL', state: 'RUNNING' }) })} />);
    expect(screen.getByRole('status')).toHaveTextContent('Git activity: Pull in progress');
  });

  test('renders the paused-conflicts label for AWAITING_CONFLICT', () => {
    render(
      <GitActivityIndicator
        {...indicatorProperties({ activeOperation: operation({ kind: 'PULL', state: 'AWAITING_CONFLICT' }) })}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Pull paused — conflicts');
  });
});

describe('GitActivityIndicator in the compact header', () => {
  test('keeps the full label as its tooltip, so the icon alone still explains itself', () => {
    render(<GitActivityIndicator {...indicatorProperties({ activeOperation: operation({ kind: 'PUSH', state: 'RUNNING' }) })} />);
    expect(screen.getByTestId('git-activity-indicator')).toHaveAttribute('title', 'Git activity: Push in progress');
  });

  test('shows nothing for a remote refresh', () => {
    render(<GitActivityIndicator {...indicatorProperties({ activeOperation: operation({ kind: 'FETCH', state: 'RUNNING' }) })} />);
    expect(screen.queryByTestId('git-activity-indicator')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });
});

describe('GitActivityIndicator when an operation succeeds', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('shows a check mark for a moment, then fades it out; the status region says it once', () => {
    const running = operation({ id: 'op-9', kind: 'PULL', state: 'RUNNING' });
    const { rerender } = render(<GitActivityIndicator activeOperation={running} />);
    const status = screen.getByRole('status');

    rerender(<GitActivityIndicator activeOperation={null} finishedOperation={{ ...running, state: 'SUCCEEDED' }} />);
    // The same region, which was in the page all along, now says it.
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toHaveTextContent('Pull finished');
    expect(screen.getByTestId('git-activity-indicator')).toHaveClass('animate-fade-in');

    act(() => jest.advanceTimersByTime(FINISHED_SHOWN_MS));
    expect(screen.getByTestId('git-activity-indicator')).toHaveClass('animate-fade-out');
    act(() => jest.advanceTimersByTime(100));
    expect(screen.queryByTestId('git-activity-indicator')).not.toBeInTheDocument();
    expect(status).toBeEmptyDOMElement();
  });

  test('the check mark is gone before the activity hook forgets the operation', () => {
    const finished = operation({ id: 'op-1', kind: 'PUSH', state: 'SUCCEEDED' });
    render(<GitActivityIndicator activeOperation={null} finishedOperation={finished} />);
    act(() => jest.advanceTimersByTime(FINISHED_HELD_MS - 1));
    expect(screen.queryByTestId('git-activity-indicator')).not.toBeInTheDocument();
  });

  test('the check mark goes when the activity hook forgets the operation, however late it appeared', () => {
    const finished = operation({ id: 'op-1', kind: 'PULL', state: 'SUCCEEDED' });
    const { rerender } = render(<GitActivityIndicator activeOperation={null} finishedOperation={finished} />);
    act(() => jest.advanceTimersByTime(FINISHED_SHOWN_MS - 500));
    rerender(<GitActivityIndicator activeOperation={null} finishedOperation={null} />);
    act(() => jest.advanceTimersByTime(FINISHED_HELD_MS));
    expect(screen.queryByTestId('git-activity-indicator')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  test('a new running operation takes the place of the check mark', () => {
    const finished = operation({ id: 'op-1', kind: 'PUSH', state: 'SUCCEEDED' });
    render(<GitActivityIndicator activeOperation={operation({ id: 'op-2', kind: 'PULL', state: 'RUNNING' })} finishedOperation={finished} />);
    expect(screen.getByRole('status')).toHaveTextContent('Git activity: Pull in progress');
  });
});
