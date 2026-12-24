import { act, render, screen, fireEvent } from '@testing-library/react';
import { INDICATOR_DELAY_MS } from '@/hooks/use-delayed-flag';
import {
  CHECKING_FOR_CHANGES_HINT,
  GitConnectionStatusBar,
  NOTHING_TO_COMMIT_HINT,
  choosePrimaryGitAction,
  syncStatusStyle,
  type GitConnectionStatusBarProperties,
  type PrimaryGitAction,
  type PrimaryGitActionInputs,
} from '@/components/git/git-connection-status-bar';
import type { BehindAheadDto, GitStatusDto, GitSyncStatus } from '@asciidocollab/shared';
import { hoverTooltipOf, tooltipOf } from '../../helpers/tooltip';

// Render the "Git actions" menu inline so its entries are queryable without opening the Radix menu
// (same pattern as `branch-switcher.test.tsx`). An entry forwards onSelect via a click and keeps the
// accessible name the real menu item gets.
jest.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div data-testid="git-menu">{children}</div>,
  DropdownMenuSeparator: () => <hr />,
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled,
    'aria-label': ariaLabel,
  }: {
    children: React.ReactNode;
    onSelect?: (event: Event) => void;
    disabled?: boolean;
    'aria-label'?: string;
  }) => (
    <div
      role="menuitem"
      aria-label={ariaLabel}
      aria-disabled={disabled}
      onClick={(event: React.MouseEvent) => {
        if (!disabled) onSelect?.(event.nativeEvent);
      }}
    >
      {children}
    </div>
  ),
}));

/** A working tree with one modified file — something a commit would record. */
const ONE_CHANGE: Partial<GitStatusDto> = {
  unstaged: [{ path: 'a.adoc', changeType: 'modified' }],
};

function status(overrides: Partial<GitStatusDto> = {}): GitStatusDto {
  return {
    branch: 'main',
    syncStatus: 'UP_TO_DATE',
    ahead: 0,
    behind: 0,
    lastSyncAt: '2026-08-24T00:00:00.000Z',
    staged: [],
    unstaged: [],
    untracked: [],
    conflicted: [],
    ...overrides,
  };
}

/** Default props for the bar, so each test only overrides what it cares about. */
function barProperties(overrides: Partial<GitConnectionStatusBarProperties> = {}): GitConnectionStatusBarProperties {
  return {
    status: status(),
    connected: true,
    canCommit: true,
    onCommitClick: jest.fn(),
    behindAhead: null,
    canPull: true,
    onPullClick: jest.fn(),
    ...overrides,
  };
}

describe('syncStatusStyle', () => {
  test.each([
    ['UP_TO_DATE', 'success', 'Up to date'],
    ['AHEAD', 'info', 'Ahead'],
    ['BEHIND', 'warning', 'Behind'],
    ['DIVERGED', 'warning', 'Diverged'],
  ] as const)('%s maps to a tokenized className carrying the %s token and label %s', (syncStatus, token, label) => {
    const style = syncStatusStyle(syncStatus);
    expect(style.label).toBe(label);
    expect(style.className).toContain(token);
  });

  test('CONFLICTED maps to the destructive token', () => {
    const style = syncStatusStyle('CONFLICTED');
    expect(style.label).toBe('Conflicted');
    expect(style.className).toContain('destructive');
  });

  test('DISCONNECTED maps to the muted-foreground token', () => {
    const style = syncStatusStyle('DISCONNECTED');
    expect(style.label).toBe('Disconnected');
    expect(style.className).toContain('muted-foreground');
  });

  test('NEEDS_REAUTH maps to the warning attention token with a reconnect label', () => {
    const style = syncStatusStyle('NEEDS_REAUTH');
    expect(style.label).toBe('Reconnect needed');
    expect(style.className).toContain('warning');
  });

  test('never returns a hardcoded hex or rgb color', () => {
    const statuses: GitSyncStatus[] = [
      'UP_TO_DATE',
      'AHEAD',
      'BEHIND',
      'DIVERGED',
      'CONFLICTED',
      'DISCONNECTED',
      'NEEDS_REAUTH',
    ];
    for (const value of statuses) {
      const style = syncStatusStyle(value);
      expect(style.className).not.toMatch(/#[0-9a-fA-F]{3,8}/);
      expect(style.className).not.toMatch(/rgb\(/);
    }
  });
});

describe('GitConnectionStatusBar', () => {
  test('renders nothing when not connected', () => {
    const { container } = render(<GitConnectionStatusBar {...barProperties({ status: null, connected: false })} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('renders nothing when not connected even with a stale status object', () => {
    const { container } = render(<GitConnectionStatusBar {...barProperties({ connected: false })} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('shows the sync label when connected', () => {
    // The branch name itself is shown by BranchSwitcher (the toolbar's single source of truth for
    // it) — this bar no longer duplicates it.
    render(<GitConnectionStatusBar {...barProperties()} />);
    expect(screen.getByText('Up to date')).toBeInTheDocument();
  });

  test('shows "Never synced" when lastSyncAt is null', () => {
    render(<GitConnectionStatusBar {...barProperties({ status: status({ lastSyncAt: null }) })} />);
    expect(screen.getByText('Never synced')).toBeInTheDocument();
  });

  test('shows a relative last-sync time when lastSyncAt is set', () => {
    const recent = new Date(Date.now() - 5 * 60_000).toISOString();
    render(<GitConnectionStatusBar {...barProperties({ status: status({ lastSyncAt: recent }) })} />);
    expect(screen.getByText('5m ago')).toBeInTheDocument();
  });

  test.each([
    ['UP_TO_DATE', 'Up to date'],
    ['AHEAD', 'Ahead'],
    ['BEHIND', 'Behind'],
    ['DIVERGED', 'Diverged'],
    ['CONFLICTED', 'Conflicted'],
    ['DISCONNECTED', 'Disconnected'],
    ['NEEDS_REAUTH', 'Reconnect needed'],
  ] as const)('renders the %s sync state label %s', (syncStatus, label) => {
    render(<GitConnectionStatusBar {...barProperties({ status: status({ syncStatus }) })} />);
    expect(screen.getByText(label)).toBeInTheDocument();
  });

  test('shows a Commit button and calls onCommitClick when canCommit is true', () => {
    const onCommitClick = jest.fn();
    render(<GitConnectionStatusBar {...barProperties({ status: status(ONE_CHANGE), onCommitClick })} />);
    const button = screen.getByRole('button', { name: /commit/i });
    fireEvent.click(button);
    expect(onCommitClick).toHaveBeenCalledTimes(1);
  });

  test('disables Commit and says why when nothing has changed since the last commit', () => {
    const onCommitClick = jest.fn();
    render(<GitConnectionStatusBar {...barProperties({ onCommitClick })} />);
    const button = screen.getByRole('button', { name: 'Commit' });
    expect(button).toBeDisabled();
    expect(tooltipOf(button)).toBe(NOTHING_TO_COMMIT_HINT);
    fireEvent.click(button);
    expect(onCommitClick).not.toHaveBeenCalled();
  });

  test('shows that changed files are being re-read, and does not claim there is nothing to commit meanwhile', () => {
    const onCheckForUpdates = jest.fn();
    render(<GitConnectionStatusBar {...barProperties({ refreshing: true, onCheckForUpdates })} />);

    expect(readout().querySelector('svg')).toHaveClass('animate-spin');
    expect(tooltipOf(readout())).toContain(CHECKING_FOR_CHANGES_HINT);
    expect(tooltipOf(screen.getByRole('button', { name: 'Commit' }))).toBe(CHECKING_FOR_CHANGES_HINT);
    // Checking the remote is a different thing, and stays possible.
    fireEvent.click(readout());
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1);
  });

  test('shows the re-reading to a viewer who cannot check the remote too', () => {
    render(<GitConnectionStatusBar {...barProperties({ refreshing: true })} />);
    expect(readout().querySelector('svg')).toHaveClass('animate-spin');
  });

  test.each([
    ['staged', { staged: [{ path: 'a.adoc', changeType: 'added' as const }] }],
    ['unstaged', { unstaged: [{ path: 'a.adoc', changeType: 'modified' as const }] }],
    ['untracked', { untracked: [{ path: 'new.adoc', changeType: 'added' as const }] }],
  ])('enables Commit for a %s change', (_bucket, change) => {
    render(<GitConnectionStatusBar {...barProperties({ status: status(change) })} />);
    expect(screen.getByRole('button', { name: 'Commit' })).toBeEnabled();
  });

  test('hides the Commit button when canCommit is false', () => {
    render(<GitConnectionStatusBar {...barProperties({ canCommit: false })} />);
    expect(screen.queryByRole('button', { name: /commit/i })).not.toBeInTheDocument();
  });
});

describe('GitConnectionStatusBar real ahead/behind counts', () => {
  const COUNTS: BehindAheadDto = { behind: 4, ahead: 2 };

  test('renders the real behind count from behindAhead, not the status.behind placeholder', () => {
    // `status.behind` is the fixed-0 placeholder; behindAhead carries the real count.
    render(<GitConnectionStatusBar {...barProperties({ status: status({ behind: 0, ahead: 0 }), behindAhead: COUNTS })} />);
    expect(screen.getByLabelText('4 commits behind')).toBeInTheDocument();
    expect(screen.getByLabelText('2 commits ahead')).toBeInTheDocument();
  });

  test('renders nothing for ahead/behind when behindAhead is null', () => {
    render(<GitConnectionStatusBar {...barProperties({ behindAhead: null })} />);
    expect(screen.queryByLabelText(/commits behind/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/commits ahead/)).not.toBeInTheDocument();
  });

  test('renders nothing for a zero count even when behindAhead is loaded', () => {
    render(<GitConnectionStatusBar {...barProperties({ behindAhead: { behind: 0, ahead: 0 } })} />);
    expect(screen.queryByLabelText(/commits behind/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/commits ahead/)).not.toBeInTheDocument();
  });
});

describe('GitConnectionStatusBar pull affordance', () => {
  test('shows the Pull button only when canPull and behindAhead.behind > 0', () => {
    render(<GitConnectionStatusBar {...barProperties({ canPull: true, behindAhead: { behind: 3, ahead: 0 } })} />);
    expect(screen.getByRole('button', { name: /pull/i })).toBeInTheDocument();
  });

  test('hides the Pull button when behindAhead.behind is 0', () => {
    render(<GitConnectionStatusBar {...barProperties({ canPull: true, behindAhead: { behind: 0, ahead: 1 } })} />);
    expect(screen.queryByRole('button', { name: /pull/i })).not.toBeInTheDocument();
  });

  test('hides the Pull button when behindAhead is null', () => {
    render(<GitConnectionStatusBar {...barProperties({ canPull: true, behindAhead: null })} />);
    expect(screen.queryByRole('button', { name: /pull/i })).not.toBeInTheDocument();
  });

  test('hides the Pull button when canPull is false, even with a positive behind count', () => {
    render(<GitConnectionStatusBar {...barProperties({ canPull: false, behindAhead: { behind: 3, ahead: 0 } })} />);
    expect(screen.queryByRole('button', { name: /pull/i })).not.toBeInTheDocument();
  });

  test('calls onPullClick when the Pull button is clicked', () => {
    const onPullClick = jest.fn();
    render(<GitConnectionStatusBar {...barProperties({ behindAhead: { behind: 3, ahead: 0 }, onPullClick })} />);
    fireEvent.click(screen.getByRole('button', { name: /pull/i }));
    expect(onPullClick).toHaveBeenCalledTimes(1);
  });

  test('gives the Pull button an accessible label naming the behind count', () => {
    render(<GitConnectionStatusBar {...barProperties({ behindAhead: { behind: 5, ahead: 0 } })} />);
    expect(screen.getByRole('button', { name: 'behind by 5 — pull available' })).toBeInTheDocument();
  });

  test('disables the Pull button and shows a pending label while pullPending is true', () => {
    render(<GitConnectionStatusBar {...barProperties({ behindAhead: { behind: 3, ahead: 0 }, pullPending: true })} />);
    const button = screen.getByRole('button', { name: /pull/i });
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Pulling…');
  });
});

describe('GitConnectionStatusBar push-preview affordance', () => {
  test('shows the preview affordance only when ahead > 0 and a handler is given', () => {
    const onPreviewPushClick = jest.fn();
    render(
      <GitConnectionStatusBar
        {...barProperties({ behindAhead: { behind: 0, ahead: 2 }, onPreviewPushClick })}
      />,
    );
    expect(screen.getByRole('menuitem', { name: 'Preview push' })).toBeInTheDocument();
  });

  test('hides the preview affordance when ahead is 0', () => {
    const onPreviewPushClick = jest.fn();
    render(
      <GitConnectionStatusBar
        {...barProperties({ behindAhead: { behind: 0, ahead: 0 }, onPreviewPushClick })}
      />,
    );
    expect(screen.queryByRole('menuitem', { name: /preview push/i })).not.toBeInTheDocument();
  });

  test('hides the preview affordance when no handler is given', () => {
    render(<GitConnectionStatusBar {...barProperties({ behindAhead: { behind: 0, ahead: 2 } })} />);
    expect(screen.queryByRole('menuitem', { name: /preview push/i })).not.toBeInTheDocument();
  });

  test('calls onPreviewPushClick when the affordance is activated', () => {
    const onPreviewPushClick = jest.fn();
    render(
      <GitConnectionStatusBar
        {...barProperties({ behindAhead: { behind: 0, ahead: 2 }, onPreviewPushClick })}
      />,
    );
    fireEvent.click(screen.getByRole('menuitem', { name: 'Preview push' }));
    expect(onPreviewPushClick).toHaveBeenCalledTimes(1);
  });
});

describe('GitConnectionStatusBar push affordance', () => {
  test('shows the Push button only when canPush and behindAhead.ahead > 0', () => {
    render(<GitConnectionStatusBar {...barProperties({ canPush: true, behindAhead: { behind: 0, ahead: 3 } })} />);
    expect(screen.getByRole('button', { name: /push/i })).toBeInTheDocument();
  });

  test('hides the Push button when behindAhead.ahead is 0', () => {
    render(<GitConnectionStatusBar {...barProperties({ canPush: true, behindAhead: { behind: 1, ahead: 0 } })} />);
    expect(screen.queryByRole('button', { name: /push/i })).not.toBeInTheDocument();
  });

  test('hides the Push button on a diverged branch (behind > 0 && ahead > 0) — pull first', () => {
    // A push against a diverged branch is a guaranteed non-fast-forward failure; steer to Pull.
    render(<GitConnectionStatusBar {...barProperties({ canPush: true, behindAhead: { behind: 2, ahead: 3 } })} />);
    expect(screen.queryByRole('button', { name: /push/i })).not.toBeInTheDocument();
    // The Pull button IS offered instead (behind > 0).
    expect(screen.getByRole('button', { name: /pull/i })).toBeInTheDocument();
  });

  test('shows the Push button when purely ahead (behind === 0 && ahead > 0)', () => {
    render(<GitConnectionStatusBar {...barProperties({ canPush: true, behindAhead: { behind: 0, ahead: 3 } })} />);
    expect(screen.getByRole('button', { name: /push/i })).toBeInTheDocument();
  });

  test('hides the Push button when behindAhead is null', () => {
    render(<GitConnectionStatusBar {...barProperties({ canPush: true, behindAhead: null })} />);
    expect(screen.queryByRole('button', { name: /push/i })).not.toBeInTheDocument();
  });

  test('hides the Push button when canPush is false, even with a positive ahead count', () => {
    render(<GitConnectionStatusBar {...barProperties({ canPush: false, behindAhead: { behind: 0, ahead: 3 } })} />);
    expect(screen.queryByRole('button', { name: /push/i })).not.toBeInTheDocument();
  });

  test('calls onPushClick when the Push button is clicked', () => {
    const onPushClick = jest.fn();
    render(<GitConnectionStatusBar {...barProperties({ canPush: true, behindAhead: { behind: 0, ahead: 3 }, onPushClick })} />);
    fireEvent.click(screen.getByRole('button', { name: /push/i }));
    expect(onPushClick).toHaveBeenCalledTimes(1);
  });

  test('gives the Push button an accessible label naming the ahead count', () => {
    render(<GitConnectionStatusBar {...barProperties({ canPush: true, behindAhead: { behind: 0, ahead: 5 } })} />);
    expect(screen.getByRole('button', { name: 'ahead by 5 — push available' })).toBeInTheDocument();
  });

  test('disables the Push button and shows a pending label while pushPending is true', () => {
    render(
      <GitConnectionStatusBar
        {...barProperties({ canPush: true, behindAhead: { behind: 0, ahead: 3 }, pushPending: true })}
      />,
    );
    const button = screen.getByRole('button', { name: /push/i });
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Pushing…');
  });

  test('hides the Push button when the credential needs reauth, even with a positive ahead count', () => {
    // A rejected credential still reports commits ahead from the last known remote head, but a push
    // would fail auth immediately — steer to reconnect instead of offering a doomed Push.
    render(
      <GitConnectionStatusBar
        {...barProperties({ canPush: true, status: status({ syncStatus: 'NEEDS_REAUTH' }), behindAhead: { behind: 0, ahead: 3 } })}
      />,
    );
    expect(screen.queryByRole('button', { name: /push/i })).not.toBeInTheDocument();
    // The "Reconnect needed" readout is still shown so the owner knows why.
    expect(screen.getByText('Reconnect needed')).toBeInTheDocument();
  });

  test('still shows the Push button in the normal connected/ahead state (not reauth)', () => {
    render(
      <GitConnectionStatusBar
        {...barProperties({ canPush: true, status: status({ syncStatus: 'AHEAD' }), behindAhead: { behind: 0, ahead: 3 } })}
      />,
    );
    expect(screen.getByRole('button', { name: /push/i })).toBeInTheDocument();
  });
});

// The readout used to print the stored sync status ("Up to date") next to the live counts ("↑1"),
// which contradicted itself whenever the stored status lagged the counts. The label is now derived
// from the counts whenever they are known.
/** The sync readout element (the one carrying the tooltip with the full sentence). */
function readout(): HTMLElement {
  return screen.getByTestId('git-sync-readout');
}

describe('GitConnectionStatusBar sync label derived from the ahead/behind counts', () => {
  test('one unpushed commit reads "1 to push", never "Up to date"', () => {
    render(<GitConnectionStatusBar {...barProperties({ behindAhead: { behind: 0, ahead: 1 } })} />);
    expect(readout()).toHaveTextContent('1 to push');
    expect(screen.queryByText('Up to date')).not.toBeInTheDocument();
    expect(screen.getByLabelText('1 commits ahead')).toBeInTheDocument();
  });

  test('commits only on the remote read "N to pull"', () => {
    render(<GitConnectionStatusBar {...barProperties({ behindAhead: { behind: 2, ahead: 0 } })} />);
    expect(readout()).toHaveTextContent('2 to pull');
    expect(screen.getByLabelText('2 commits behind')).toBeInTheDocument();
    expect(screen.queryByText('Up to date')).not.toBeInTheDocument();
  });

  test('commits on both sides read "Diverged" with both counts', () => {
    render(<GitConnectionStatusBar {...barProperties({ behindAhead: { behind: 2, ahead: 3 } })} />);
    expect(readout()).toHaveTextContent('Diverged');
    expect(screen.getByLabelText('3 commits ahead')).toBeInTheDocument();
    expect(screen.getByLabelText('2 commits behind')).toBeInTheDocument();
  });

  test('zero counts read "Up to date" even when the stored status still says ahead', () => {
    render(
      <GitConnectionStatusBar
        {...barProperties({ status: status({ syncStatus: 'AHEAD' }), behindAhead: { behind: 0, ahead: 0 } })}
      />,
    );
    expect(screen.getByText('Up to date', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('Ahead')).not.toBeInTheDocument();
  });

  test.each([
    ['CONFLICTED', 'Conflicted'],
    ['DISCONNECTED', 'Disconnected'],
    ['NEEDS_REAUTH', 'Reconnect needed'],
  ] as const)('an attention state (%s) keeps its own label "%s" over the counts', (syncStatus, label) => {
    render(
      <GitConnectionStatusBar
        {...barProperties({ status: status({ syncStatus }), behindAhead: { behind: 0, ahead: 1 } })}
      />,
    );
    expect(readout()).toHaveTextContent(label);
    expect(readout()).not.toHaveTextContent('to push');
    expect(screen.getByLabelText('1 commits ahead')).toBeInTheDocument();
  });

  test('the tooltip spells out the state in full, including the last sync time', () => {
    const recent = new Date(Date.now() - 5 * 60_000).toISOString();
    render(
      <GitConnectionStatusBar
        {...barProperties({ status: status({ lastSyncAt: recent }), behindAhead: { behind: 0, ahead: 1 } })}
      />,
    );
    expect(hoverTooltipOf(readout())).toBe('1 commit to push · last synced 5m ago');
  });

  test('a branch the remote does not have yet reads "Not published", never "Up to date"', () => {
    render(
      <GitConnectionStatusBar
        {...barProperties({ behindAhead: { behind: 0, ahead: 0, published: false } })}
      />,
    );
    expect(readout()).toHaveTextContent('Not published');
    expect(screen.queryByText('Up to date')).not.toBeInTheDocument();
    expect(hoverTooltipOf(readout())).toMatch(/^This branch is not on the remote yet · /);
  });

  test('an unpublished branch with commits shows them as the first push will upload them', () => {
    render(
      <GitConnectionStatusBar
        {...barProperties({ canPush: true, onPushClick: jest.fn(), behindAhead: { behind: 0, ahead: 2, published: false } })}
      />,
    );
    expect(readout()).toHaveTextContent('Not published');
    expect(readout()).not.toHaveTextContent('to push');
    expect(screen.getByLabelText('2 commits ahead')).toBeInTheDocument();
    expect(hoverTooltipOf(readout())).toMatch(/^This branch is not on the remote yet: 2 commits to publish · /);
    expect(screen.getByRole('button', { name: 'ahead by 2 — push available' })).toBeInTheDocument();
  });

  test('a branch with no published flag is treated as published', () => {
    render(<GitConnectionStatusBar {...barProperties({ behindAhead: { behind: 0, ahead: 0 } })} />);
    expect(screen.getByText('Up to date', { exact: true })).toBeInTheDocument();
    expect(readout()).not.toHaveTextContent('Not published');
  });
});

// At common laptop widths the header ran out of room once Preview push and Push appeared, pushing
// Settings/Members off-screen. The action buttons now collapse to icons below the widest breakpoint;
// their accessible names (which the e2e suite relies on) must not change when they do.
describe('GitConnectionStatusBar compact actions keep their accessible names', () => {
  test('Preview push is named by its label and Commit carries its name as a tooltip', () => {
    render(
      <GitConnectionStatusBar
        {...barProperties({ status: status(ONE_CHANGE), behindAhead: { behind: 0, ahead: 2 }, onPreviewPushClick: jest.fn() })}
      />,
    );
    expect(screen.getByRole('menuitem', { name: 'Preview push' })).toBeInTheDocument();
    const commit = screen.getByRole('button', { name: 'Commit' });
    expect(tooltipOf(commit)).toBe('Commit ⋯');
  });

  test('Push and Pull keep their count-bearing accessible names', () => {
    render(<GitConnectionStatusBar {...barProperties({ canPush: true, behindAhead: { behind: 0, ahead: 2 } })} />);
    expect(tooltipOf(screen.getByRole('button', { name: 'ahead by 2 — push available' }))).toBe('ahead by 2 — push available');
  });
});

describe('GitConnectionStatusBar "Check for updates"', () => {
  test('is offered in the Git menu when a handler is given, and calls it', () => {
    const onCheckForUpdates = jest.fn();
    render(<GitConnectionStatusBar {...barProperties({ onCheckForUpdates })} />);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Check for updates' }));

    expect(onCheckForUpdates).toHaveBeenCalledTimes(1);
  });

  test('is disabled and announces itself as checking while a check is running', () => {
    jest.useFakeTimers();
    const onCheckForUpdates = jest.fn();
    render(<GitConnectionStatusBar {...barProperties({ onCheckForUpdates, checkingForUpdates: true })} />);

    const entry = screen.getByRole('menuitem', { name: 'Checking for updates…' });
    expect(entry).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(entry);
    expect(onCheckForUpdates).not.toHaveBeenCalled();
    // The readout spins too, so the check is visible without opening the menu — once it has run
    // long enough that the spinner would not just blink.
    expect(readout().querySelector('svg')).not.toHaveClass('animate-spin');
    act(() => jest.advanceTimersByTime(INDICATOR_DELAY_MS));
    expect(readout().querySelector('svg')).toHaveClass('animate-spin');
    jest.useRealTimers();
  });

  test('tells when the remote was last checked', () => {
    const recent = new Date(Date.now() - 5 * 60_000).toISOString();
    render(<GitConnectionStatusBar {...barProperties({ status: status({ lastSyncAt: recent }), onCheckForUpdates: jest.fn() })} />);
    expect(screen.getByRole('menuitem', { name: 'Check for updates' })).toHaveTextContent('Last checked 5m ago');
  });

  test('is absent without a handler', () => {
    render(<GitConnectionStatusBar {...barProperties()} />);
    expect(screen.queryByRole('menuitem', { name: /check/i })).not.toBeInTheDocument();
  });

  test('makes the sync readout itself a button that checks the remote, named for what it does', () => {
    const onCheckForUpdates = jest.fn();
    render(<GitConnectionStatusBar {...barProperties({ onCheckForUpdates })} />);

    const button = screen.getByRole('button', { name: 'Up to date — check for remote changes' });
    expect(button).toBe(readout());
    expect(button).toHaveTextContent('Up to date');
    // It looks like a control: an outline, a hover and a keyboard focus ring.
    expect(button.className).toMatch(/border/);
    expect(button.className).toMatch(/hover:bg-accent/);
    expect(button.className).toMatch(/focus-visible:ring-2/);
    fireEvent.click(button);
    expect(onCheckForUpdates).toHaveBeenCalledTimes(1);
  });

  test('disables the readout button while a check is running', () => {
    const onCheckForUpdates = jest.fn();
    render(<GitConnectionStatusBar {...barProperties({ onCheckForUpdates, checkingForUpdates: true })} />);

    const button = screen.getByRole('button', { name: /check for remote changes/i });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onCheckForUpdates).not.toHaveBeenCalled();
  });

  test('leaves the readout as plain text when nothing can be checked', () => {
    render(<GitConnectionStatusBar {...barProperties()} />);

    expect(readout().tagName).not.toBe('BUTTON');
    expect(screen.queryByRole('button', { name: /check for remote changes/i })).not.toBeInTheDocument();
  });
});

describe('choosePrimaryGitAction', () => {
  const idle: PrimaryGitActionInputs = {
    conflicted: false,
    pullAvailable: false,
    canCommit: true,
    hasChangesToCommit: false,
    pushAvailable: false,
  };

  test.each<[string, Partial<PrimaryGitActionInputs>, PrimaryGitAction]>([
    ['conflicts outrank everything', { conflicted: true, pullAvailable: true, hasChangesToCommit: true, pushAvailable: true }, 'resolve'],
    ['incoming commits come before local work', { pullAvailable: true, hasChangesToCommit: true }, 'pull'],
    ['local changes come before publishing', { hasChangesToCommit: true, pushAvailable: true }, 'commit'],
    ['a clean tree with commits to publish offers Push', { pushAvailable: true }, 'push'],
    ['a clean, level tree keeps a (disabled) Commit in place', {}, 'commit'],
    ['a reader who may not commit gets no button', { canCommit: false }, 'none'],
  ])('%s', (_case, overrides, expected) => {
    expect(choosePrimaryGitAction({ ...idle, ...overrides })).toBe(expected);
  });
});

describe('GitConnectionStatusBar one primary action, the rest in the Git menu', () => {
  test('with incoming commits, Pull is the button and Commit moves into the menu', () => {
    const onCommitClick = jest.fn();
    render(
      <GitConnectionStatusBar
        {...barProperties({ status: status(ONE_CHANGE), onCommitClick, behindAhead: { behind: 2, ahead: 0 } })}
      />,
    );
    expect(screen.getByRole('button', { name: 'behind by 2 — pull available' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Commit' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Commit' }));
    expect(onCommitClick).toHaveBeenCalledTimes(1);
  });

  test('a Commit entry in the menu is disabled with the reason when there is nothing to commit', () => {
    render(<GitConnectionStatusBar {...barProperties({ behindAhead: { behind: 2, ahead: 0 } })} />);
    const entry = screen.getByRole('menuitem', { name: 'Commit' });
    expect(entry).toHaveAttribute('aria-disabled', 'true');
    expect(entry).toHaveTextContent(NOTHING_TO_COMMIT_HINT);
  });

  test('with local changes and commits to publish, Commit is the button and Push is in the menu', () => {
    const onPushClick = jest.fn();
    render(
      <GitConnectionStatusBar
        {...barProperties({ status: status(ONE_CHANGE), canPush: true, onPushClick, behindAhead: { behind: 0, ahead: 3 } })}
      />,
    );
    expect(screen.getByRole('button', { name: 'Commit' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /push available/ })).not.toBeInTheDocument();
    const push = screen.getByRole('menuitem', { name: 'ahead by 3 — push available' });
    expect(push).toHaveTextContent('Push 3 commits');
    fireEvent.click(push);
    expect(onPushClick).toHaveBeenCalledTimes(1);
  });

  test('Resolve conflicts shows its words at every width, being the one thing left to do', () => {
    render(
      <GitConnectionStatusBar
        {...barProperties({ status: status({ syncStatus: 'CONFLICTED' }), onResolveConflictsClick: jest.fn() })}
      />,
    );
    expect(screen.getByText('Resolve conflicts')).not.toHaveClass('hidden');
  });

  test('a conflicted repository offers Resolve conflicts as the button', () => {
    const onResolveConflictsClick = jest.fn();
    render(
      <GitConnectionStatusBar
        {...barProperties({ status: status({ syncStatus: 'CONFLICTED' }), onResolveConflictsClick })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Resolve conflicts' }));
    expect(onResolveConflictsClick).toHaveBeenCalledTimes(1);
  });

  test('History and Discard changes are menu entries, offered only when handed a handler', () => {
    const onHistoryClick = jest.fn();
    const onDiscardClick = jest.fn();
    const { rerender } = render(<GitConnectionStatusBar {...barProperties()} />);
    expect(screen.queryByRole('menuitem', { name: 'History' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Discard changes' })).not.toBeInTheDocument();

    rerender(<GitConnectionStatusBar {...barProperties({ onHistoryClick, onDiscardClick })} />);
    fireEvent.click(screen.getByRole('menuitem', { name: 'History' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Discard changes' }));
    expect(onHistoryClick).toHaveBeenCalledTimes(1);
    expect(onDiscardClick).toHaveBeenCalledTimes(1);
  });

  test('the menu trigger is named "Git actions" at every width', () => {
    render(<GitConnectionStatusBar {...barProperties({ onHistoryClick: jest.fn() })} />);
    expect(tooltipOf(screen.getByRole('button', { name: 'Git actions' }))).toBe('Git actions');
  });

  test('renders no menu at all when there is nothing to put in it', () => {
    render(<GitConnectionStatusBar {...barProperties({ canCommit: false })} />);
    expect(screen.queryByRole('button', { name: 'Git actions' })).not.toBeInTheDocument();
  });
});
