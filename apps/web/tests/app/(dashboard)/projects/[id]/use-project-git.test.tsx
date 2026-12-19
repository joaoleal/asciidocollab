import { renderHook, act, waitFor } from '@testing-library/react';
import { useProjectGit } from '@/app/(dashboard)/dashboard/projects/[id]/use-project-git';
import { ApiError } from '@/lib/api/transport';
import { conflictSideLabels } from '@/lib/git/conflict-side-labels';
import type { GitOperationKind } from '@asciidocollab/shared';

// Hook-level coverage for the undo-last-pull affordance's set/clear wiring in `use-project-git.ts`,
// focused on the BLOCKER this suite exists to prove fixed: the affordance must clear the MOMENT a
// new pull/switch/push is INITIATED — not only on its success — because a pull or switch that pauses
// in `AWAITING_CONFLICT` never fires its own success callback. Clearing on success alone would leave
// a PRIOR clean op's "Undo" button stranded through conflict resolution; clicking it would call
// `undoPull`, which prioritizes the now-paused op and abort the conflict resolution in progress
// instead of undoing the unrelated earlier op.
//
// Every mutation hook below is stubbed exactly enough to drive `use-project-git.ts`'s own wrapping —
// `onSucceeded` is CAPTURED so a test can fire it like the real hook would on a terminal `SUCCEEDED`
// poll, and `start`/`handleConfirmed`/`switchBranch`/`createBranch` are spies so a test can both
// invoke `use-project-git.ts`'s wrapped versions AND assert they still delegate to the real ones.

// Whether the connection read says there is a repository to read, and what each repository read
// was told, so a test can prove the three reads that answer 404 without one are all held back.
let mockReadRepository = true;
const capturedReadEnabled: { status?: boolean; treeStatus?: boolean; branches?: boolean } = {};
jest.mock('@/hooks/use-git-connection', () => ({
  useGitConnection: () => ({ state: 'connected', connection: null, readRepository: mockReadRepository, refetch: jest.fn() }),
}));
const mockRefetchGitTreeStatus = jest.fn();
jest.mock('@/hooks/use-git-tree-status', () => ({
  useGitTreeStatus: (_projectId: string, enabled?: boolean) => {
    capturedReadEnabled.treeStatus = enabled;
    return { statusByFileNodeId: {}, loading: false, error: null, refetch: mockRefetchGitTreeStatus };
  },
}));
// The git status is a NON-polling read model: it changes only when something calls its `refetch`.
// This stub therefore stands in for the server's own transition — `refetch` flips the value the next
// render will see — so a test can prove that a pull/switch pausing on conflicts really does surface
// a `CONFLICTED` status (the flag the toolbar's "Resolve conflicts" button is gated on).
const mockRefetchGitStatus = jest.fn(() => {
  mockGitStatusValue = { syncStatus: 'CONFLICTED', unstaged: [], untracked: [] };
});
let mockGitStatusValue: {
  syncStatus: string;
  unstaged: { path: string; previousPath?: string; changeType?: string }[];
  untracked: { path: string }[];
  staged?: { path: string }[];
  lastSyncAt?: string | null;
  branch?: string;
} | null = null;
let mockGitConnected = true;
let mockNeedsReattach = false;
jest.mock('@/hooks/use-git-status', () => ({
  useGitStatus: (_projectId: string, enabled?: boolean) => {
    capturedReadEnabled.status = enabled;
    return {
      status: mockGitStatusValue,
      connected: mockGitConnected,
      loading: false,
      error: null,
      needsReattach: mockNeedsReattach,
      refetch: mockRefetchGitStatus,
    };
  },
}));
const mockRefetchBehindAhead = jest.fn().mockResolvedValue(undefined);
let mockBehindAheadValue: { behind: number; ahead: number; syncStatus?: string; lastSyncAt?: string | null } | null =
  null;
jest.mock('@/hooks/use-behind-ahead', () => ({
  useBehindAhead: () => ({ behindAhead: mockBehindAheadValue, loading: false, error: null, refetch: mockRefetchBehindAhead }),
}));

// The auto-refresh and "Check for updates" hooks are captured so a test can prove what they are
// wired to: which read models each re-reads, and that nothing auto-refreshes without a repository.
let capturedAutoRefresh: { projectId: string; enabled: boolean; onRefresh: () => void } | null = null;
let mockGitRefreshing = false;
jest.mock('@/hooks/use-git-auto-refresh', () => ({
  useGitAutoRefresh: (options: { projectId: string; enabled: boolean; onRefresh: () => void }) => {
    capturedAutoRefresh = options;
    return mockGitRefreshing;
  },
}));
let capturedRemoteRefreshSettled: (() => void) | null = null;
const mockRemoteRefreshStart = jest.fn();
jest.mock('@/hooks/use-remote-refresh', () => ({
  useRemoteRefresh: (_projectId: string, onSettled: () => void) => {
    capturedRemoteRefreshSettled = onSettled;
    return { pending: false, message: null, start: mockRemoteRefreshStart, clear: jest.fn() };
  },
}));
let mockActiveOperation: { kind: string; state: string } | null = null;
jest.mock('@/hooks/use-git-activity', () => ({
  useGitActivity: () => ({ activeOperation: mockActiveOperation, loading: false, error: null }),
}));

let capturedPullSucceeded: ((operationId: string) => void) | null = null;
// `onPaused` is captured the same way `onSucceeded` is, so a test can fire it like the real hook
// would when a poll lands on `AWAITING_CONFLICT` instead of `SUCCEEDED`.
let capturedPullPaused: (() => void) | null = null;
const mockPullStart = jest.fn();
const mockPullHandleConfirmed = jest.fn();
const mockPullClearMessage = jest.fn();
jest.mock('@/hooks/use-pull', () => ({
  usePull: (_projectId: string, onSucceeded: (operationId: string) => void, onPaused?: () => void) => {
    capturedPullSucceeded = onSucceeded;
    capturedPullPaused = onPaused ?? null;
    return {
      confirmOpen: false, closeConfirm: jest.fn(),
      handleConfirmed: mockPullHandleConfirmed,
      pending: false, message: null, start: mockPullStart, openPreview: jest.fn(),
      clearMessage: mockPullClearMessage,
    };
  },
}));

// Push's own `onSucceeded` isn't exercised by this suite (its success-path clearing is already
// covered by `project-editor-layout-git-undo.test.tsx`) — only its `start` initiation-path clearing.
const mockPushStart = jest.fn();
jest.mock('@/hooks/use-push', () => ({
  usePush: (_projectId: string, _onSucceeded: () => void) => ({
    pending: false, message: null, start: mockPushStart, clear: jest.fn(),
  }),
}));

let capturedBranchSwitchSucceeded: ((operationId: string) => void) | null = null;
let capturedBranchSwitchPaused: (() => void) | null = null;
const mockSwitchBranch = jest.fn();
const mockCreateBranch = jest.fn().mockResolvedValue(undefined);
const mockClearSwitchMessage = jest.fn();
jest.mock('@/hooks/use-branches', () => ({
  useBranches: (
    _projectId: string,
    onSucceeded: (operationId: string) => void,
    onPaused?: () => void,
    _remoteRevision?: string | null,
    enabled?: boolean,
  ) => {
    capturedReadEnabled.branches = enabled;
    capturedBranchSwitchSucceeded = onSucceeded;
    capturedBranchSwitchPaused = onPaused ?? null;
    return {
      current: 'main', branches: [], loading: false, error: null, refetch: jest.fn(),
      createBranch: mockCreateBranch, switchBranch: mockSwitchBranch, switchPending: false,
      switchMessage: null, confirmOpen: false, confirmBranchName: null, confirmCodes: [],
      closeConfirm: jest.fn(), handleConfirmed: jest.fn(), clearSwitchMessage: mockClearSwitchMessage,
    };
  },
}));

// The conflict list is fetched only while the panel is open, so the `enabled` flag this hook is
// handed is captured to prove the panel's own open state is what gates it.
let capturedConflictsEnabled: boolean | undefined;
let capturedConflictsSettled: (() => void) | null = null;
let capturedConflictsOptions: { operationKind?: string | null; branch?: string | null } | undefined;
jest.mock('@/hooks/use-conflicts', () => ({
  useConflicts: (
    _projectId: string,
    onResolvedAndCleared: () => void,
    options?: { enabled?: boolean; operationKind?: GitOperationKind | null; branch?: string | null },
  ) => {
    capturedConflictsEnabled = options?.enabled;
    capturedConflictsOptions = options;
    capturedConflictsSettled = onResolvedAndCleared;
    return {
      operationId: null, operationKind: null, labels: conflictSideLabels(options?.operationKind, options?.branch),
      files: [], loading: false, error: null, allResolved: false,
      resolve: jest.fn(), complete: jest.fn(), undo: jest.fn(), completing: false,
      message: null, refetch: jest.fn(),
    };
  },
}));

const mockUndoPull = jest.fn();
const mockGetGitOperation = jest.fn();
jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  undoPull: (...parameters: unknown[]) => mockUndoPull(...parameters),
  getGitOperation: (...parameters: unknown[]) => mockGetGitOperation(...parameters),
}));

beforeEach(() => {
  capturedPullSucceeded = null;
  capturedPullPaused = null;
  capturedBranchSwitchSucceeded = null;
  capturedBranchSwitchPaused = null;
  capturedConflictsEnabled = undefined;
  capturedConflictsSettled = null;
  capturedConflictsOptions = undefined;
  mockActiveOperation = null;
  mockPullClearMessage.mockClear();
  mockClearSwitchMessage.mockClear();
  mockGitStatusValue = null;
  mockGitConnected = true;
  mockNeedsReattach = false;
  mockReadRepository = true;
  capturedAutoRefresh = null;
  capturedRemoteRefreshSettled = null;
  mockRemoteRefreshStart.mockClear();
  mockRefetchGitTreeStatus.mockClear();
  mockRefetchBehindAhead.mockClear();
  mockRefetchGitStatus.mockClear();
  mockPullStart.mockClear();
  mockPullHandleConfirmed.mockClear();
  mockPushStart.mockClear();
  mockSwitchBranch.mockClear();
  mockCreateBranch.mockClear();
  mockUndoPull.mockReset();
  mockGetGitOperation.mockReset();
});

describe('useProjectGit — reading a repository only when there is one', () => {
  test.each([true, false])('hands the connection read\'s verdict (%s) to the status, file-status and branch reads', (readRepository) => {
    mockReadRepository = readRepository;
    renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    expect(capturedReadEnabled).toEqual({ status: readRepository, treeStatus: readRepository, branches: readRepository });
  });
});

describe('useProjectGit — conflict wording', () => {
  test('words a paused branch switch as a switch, for the panel and its hook alike', () => {
    mockGitStatusValue = { syncStatus: 'CONFLICTED', unstaged: [], untracked: [], branch: 'feature' };
    mockActiveOperation = { kind: 'BRANCH_SWITCH', state: 'AWAITING_CONFLICT' };
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    expect(result.current.conflictLabels).toEqual(conflictSideLabels('BRANCH_SWITCH', 'feature'));
    expect(capturedConflictsOptions).toMatchObject({ operationKind: 'BRANCH_SWITCH', branch: 'feature' });
  });

  test('words a paused pull as a pull', () => {
    mockGitStatusValue = { syncStatus: 'CONFLICTED', unstaged: [], untracked: [], branch: 'main' };
    mockActiveOperation = { kind: 'PULL', state: 'AWAITING_CONFLICT' };
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    expect(result.current.conflictLabels.undoAction).toBe('Undo pull');
    expect(capturedConflictsOptions).toMatchObject({ operationKind: 'PULL', branch: 'main' });
  });
});

describe('useProjectGit — undo affordance clears at INITIATION, not only on success', () => {
  test('starting a second pull clears a prior clean pull\'s affordance immediately — even if the second pull then pauses on conflicts and never succeeds', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    act(() => capturedPullSucceeded?.('op-landed'));
    expect(result.current.undoable).toEqual({ kind: 'pull', label: 'Pulled', operationId: 'op-landed' });

    // Simulates the user starting a SECOND pull that will go on to pause in AWAITING_CONFLICT —
    // its own onSucceeded is deliberately never invoked, exactly like the real hook when a poll
    // lands on AWAITING_CONFLICT instead of SUCCEEDED.
    act(() => result.current.pull.start());

    expect(result.current.undoable).toBeNull();
    expect(mockPullStart).toHaveBeenCalledTimes(1);
  });

  test('the confirmed-pull retry path (what the status bar\'s normal Pull entry actually uses) also clears at initiation', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    act(() => capturedPullSucceeded?.('op-landed'));
    expect(result.current.undoable).not.toBeNull();

    act(() => result.current.pull.handleConfirmed({ operationId: 'op2', projectId: 'p1' }));

    expect(result.current.undoable).toBeNull();
    expect(mockPullHandleConfirmed).toHaveBeenCalledWith({ operationId: 'op2', projectId: 'p1' });
  });

  test('starting a branch switch clears a prior affordance immediately, even if the switch then pauses on conflicts', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    act(() => capturedPullSucceeded?.('op-landed'));
    expect(result.current.undoable).not.toBeNull();

    act(() => result.current.branches.switchBranch('feature-x'));

    expect(result.current.undoable).toBeNull();
    expect(mockSwitchBranch).toHaveBeenCalledWith('feature-x');
  });

  test('creating a branch clears a prior affordance too', async () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    act(() => capturedBranchSwitchSucceeded?.('op-landed'));
    expect(result.current.undoable).not.toBeNull();

    await act(async () => {
      await result.current.branches.createBranch('feature-y');
    });

    expect(result.current.undoable).toBeNull();
    expect(mockCreateBranch).toHaveBeenCalledWith('feature-y');
  });

  test('starting a push clears a prior affordance immediately, at initiation', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    act(() => capturedPullSucceeded?.('op-landed'));
    expect(result.current.undoable).not.toBeNull();

    act(() => result.current.push.start());

    expect(result.current.undoable).toBeNull();
    expect(mockPushStart).toHaveBeenCalledTimes(1);
  });

  test('opening the commit dialog clears a prior affordance', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    act(() => capturedBranchSwitchSucceeded?.('op-landed'));
    expect(result.current.undoable).not.toBeNull();

    act(() => result.current.setCommitDialogOpen(true));

    expect(result.current.undoable).toBeNull();
  });

  test('opening the discard dialog clears a prior affordance', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    act(() => capturedPullSucceeded?.('op-landed'));
    expect(result.current.undoable).not.toBeNull();

    act(() => result.current.setDiscardDialogOpen(true));

    expect(result.current.undoable).toBeNull();
  });
});

describe('useProjectGit — undoLast failure wording is undo-specific, not pull-specific', () => {
  test('an unmapped refusal code falls back to an undo-flavored message, not "complete the pull"', async () => {
    mockUndoPull.mockRejectedValue(new ApiError(500, 'something_else', 'boom'));
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    act(() => capturedBranchSwitchSucceeded?.('op-landed'));

    await act(async () => {
      result.current.undoLast();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.undoMessage?.text).toBe("Couldn't undo the last change.");
    expect(result.current.undoMessage?.text).not.toContain('pull');
  });

  test('a refusal while another operation runs keeps Undo on offer and says to press it again', async () => {
    mockUndoPull.mockRejectedValue(new ApiError(409, 'git_operation_in_progress', 'busy'));
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    act(() => capturedPullSucceeded?.('op-landed'));

    await act(async () => {
      result.current.undoLast();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.undoMessage?.text).toBe('Another git operation is still running, so nothing was undone. Undo stays available — press it again when that finishes.');
    expect(result.current.undoable).not.toBeNull();
  });

  test('work done since is named, stays, and withdraws the offer, which could only be refused again', async () => {
    const since = {
      reason: 'commits',
      commits: [{ hash: 'abc', authorName: 'Rita', subject: 'Later work' }],
      commitCount: 1,
      paths: [],
      pathCount: 0,
    };
    mockUndoPull.mockRejectedValue(new ApiError(409, 'changed_since_operation', 'changed', undefined, since));
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    act(() => capturedPullSucceeded?.('op-pull'));

    await act(async () => {
      result.current.undoLast();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockUndoPull).toHaveBeenCalledWith('p1', 'op-pull');
    expect(result.current.undoMessage?.text).toContain('Rita committed “Later work” after this pull');
    expect(result.current.undoable).toBeNull();

    act(() => result.current.clearUndoable());
    expect(result.current.undoMessage).toBeNull();
  });

  test('a nothing_to_undo refusal clears the affordance without any message', async () => {
    mockUndoPull.mockRejectedValue(new ApiError(409, 'nothing_to_undo', 'nothing to undo'));
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    act(() => capturedPullSucceeded?.('op-landed'));

    await act(async () => {
      result.current.undoLast();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.undoable).toBeNull();
    expect(result.current.undoMessage).toBeNull();
  });
});

// The inline "Undo" affordance's undo goes through the SAME `undo-pull` route the conflict panel
// uses, which is SYNCHRONOUS: it awaits the whole revert server-side and returns only once it has
// landed, so `undoLast` handles the response directly — no polling. These prove the synchronous
// contract: a 2xx clears the affordance and refreshes the read models WITHOUT surfacing the returned
// op's `driftSummary` (which is the ORIGINAL pull's drift, not the undo's own — surfacing it would be
// a FALSE "the undo dropped a change" banner), and a refusal keeps the affordance and shows the error.
describe('useProjectGit — undoLast handles the synchronous undo response directly', () => {
  test('a 2xx clears the affordance and refreshes, and surfaces NO drift banner from the returned op', async () => {
    // The returned op still carries the ORIGINAL pull's drift (the undo does not rewrite it on that
    // row); the synchronous handler must NOT read it, or it would falsely blame the undo for a drop
    // the pull made.
    mockUndoPull.mockResolvedValue({
      operationId: 'pull-op',
      driftSummary: {
        total: 1,
        droppedCount: 1,
        anomalies: [{ path: 'docs', kind: 'content_dropped_folder_occupies_path', applied: false }],
      },
    });
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    act(() => capturedPullSucceeded?.('op-landed'));
    expect(result.current.undoable).not.toBeNull();

    await act(async () => {
      result.current.undoLast();
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.undoPending).toBe(false));

    // The revert already landed server-side: the affordance is cleared and NO message is shown — the
    // returned op's drift is never surfaced, and the operation is never polled.
    expect(result.current.undoable).toBeNull();
    expect(result.current.undoMessage).toBeNull();
    expect(mockGetGitOperation).not.toHaveBeenCalled();
  });

  test('a refusal keeps the affordance and shows the undo-specific error', async () => {
    mockUndoPull.mockRejectedValue(new ApiError(503, 'git_worker_unavailable', 'down'));
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    act(() => capturedPullSucceeded?.('op-landed'));

    await act(async () => {
      result.current.undoLast();
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.undoPending).toBe(false));

    // The revert never ran: the affordance stays so the still-un-reverted op can be retried, and the
    // error is surfaced — never a silent success.
    expect(result.current.undoable).not.toBeNull();
    expect(result.current.undoMessage?.tone).toBe('error');
    expect(result.current.undoMessage?.text).toBe('The git service is unavailable. Try again shortly.');
  });
});

// A pull or switch that pauses in `AWAITING_CONFLICT` never fires its success callback, and
// `useGitStatus` never polls — so before the `onPaused` wiring below, NOTHING re-read the status at
// the moment it became `CONFLICTED`. The banner and the activity indicator announced the pause while
// the toolbar's "Resolve conflicts" button — the only entry point to the panel, gated on exactly
// that status — never rendered until a page reload. These prove the two can no longer disagree.
describe('useProjectGit — a pull/switch PAUSED on conflicts refreshes the git status', () => {
  test('a paused pull re-reads the git status, so the CONFLICTED-gated entry point appears', () => {
    const { result, rerender } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    expect(capturedPullPaused).not.toBeNull();
    expect(result.current.gitStatus).toBeNull();

    // Fired exactly as the real hook does when its poll lands on AWAITING_CONFLICT; its own
    // `onSucceeded` is deliberately never invoked.
    act(() => capturedPullPaused?.());

    expect(mockRefetchGitStatus).toHaveBeenCalled();
    rerender();
    expect(result.current.gitStatus?.syncStatus).toBe('CONFLICTED');
  });

  test('a paused branch switch does the same', () => {
    const { result, rerender } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    expect(capturedBranchSwitchPaused).not.toBeNull();

    act(() => capturedBranchSwitchPaused?.());

    expect(mockRefetchGitStatus).toHaveBeenCalled();
    rerender();
    expect(result.current.gitStatus?.syncStatus).toBe('CONFLICTED');
  });

  test('a pause offers no "Undo" affordance of its own — that is still success-only', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    act(() => capturedPullPaused?.());

    expect(result.current.undoable).toBeNull();
  });
});

// A pull, a branch switch, a discard, an undo and a settled conflict run in the git worker, which
// writes the project's file nodes directly: no file-tree event reaches the API's event bus for them,
// so the file tree has to be told to re-read itself, or added and removed files stay hidden until a
// reload.
describe('useProjectGit — the file tree re-reads after an operation that rewrites the working tree', () => {
  test('a landed pull, branch switch, settled conflict or discard each advance the tree revision', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    const initial = result.current.treeRevision;

    act(() => capturedPullSucceeded?.('op-landed'));
    expect(result.current.treeRevision).toBe(initial + 1);

    act(() => capturedBranchSwitchSucceeded?.('op-landed'));
    expect(result.current.treeRevision).toBe(initial + 2);

    act(() => capturedConflictsSettled?.());
    expect(result.current.treeRevision).toBe(initial + 3);

    act(() => result.current.handlePullSucceeded());
    expect(result.current.treeRevision).toBe(initial + 4);
  });

  test('a pause on conflicts does not, because nothing has landed in the tree yet', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    const initial = result.current.treeRevision;

    act(() => capturedPullPaused?.());

    expect(result.current.treeRevision).toBe(initial);
  });
});

// The "paused — conflicts need resolving" banner belongs to the pull or switch that paused, and that
// hook only replaces it when the user starts another one. Completing or undoing the paused operation
// happens in the conflict panel instead, so without this the banner outlived the conflict it
// announced, contradicting the readout beside it.
describe('useProjectGit — settling the conflicts dismisses the paused banner', () => {
  test('completing or undoing a paused operation clears both the pull and the branch-switch message', () => {
    renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    act(() => capturedPullPaused?.());
    expect(mockPullClearMessage).not.toHaveBeenCalled();

    act(() => capturedConflictsSettled?.());

    expect(mockPullClearMessage).toHaveBeenCalledTimes(1);
    expect(mockClearSwitchMessage).toHaveBeenCalledTimes(1);
  });
});

// The conflict list is loaded by the panel's own open state, exactly like the history panel gates
// `useGitHistory`: the editor mounts this hook against a (usually healthy) repository long before
// any pull pauses, so a mount-only load left the panel showing an empty list forever.
describe('useProjectGit — the conflict list is gated on the panel being open', () => {
  test('closing the panel to decide later re-reads the badges, so settled files lose their conflict mark', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    act(() => result.current.setConflictPanelOpen(true));
    mockRefetchGitTreeStatus.mockClear();

    act(() => result.current.setConflictPanelOpen(false));

    expect(result.current.conflictPanelOpen).toBe(false);
    expect(mockRefetchGitTreeStatus).toHaveBeenCalledTimes(1);
  });

  test('the hook is mounted disabled and becomes enabled when the panel opens', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    expect(capturedConflictsEnabled).toBe(false);

    act(() => result.current.setConflictPanelOpen(true));

    expect(capturedConflictsEnabled).toBe(true);
  });
});

// Typing changes the working tree, but the status/tree-status read models never poll — so without
// this wiring the toolbar stayed on "Up to date" and "Discard changes" never appeared until a reload.
describe('useProjectGit — the git read models follow edits', () => {
  test('auto-refresh re-reads both the status and the per-file badges', async () => {
    renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    expect(capturedAutoRefresh?.projectId).toBe('p1');
    expect(capturedAutoRefresh?.enabled).toBe(true);

    await act(async () => capturedAutoRefresh?.onRefresh());

    expect(mockRefetchGitStatus).toHaveBeenCalledTimes(1);
    expect(mockRefetchGitTreeStatus).toHaveBeenCalledTimes(1);
  });

  test('a project with no connected repository never auto-refreshes', () => {
    mockGitConnected = false;
    renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    expect(capturedAutoRefresh?.enabled).toBe(false);
  });
});

describe('useProjectGit — a connection whose working tree is missing', () => {
  test('surfaces the re-attach state, and once re-attached re-reads every git read model', () => {
    mockGitConnected = false;
    mockNeedsReattach = true;
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    expect(result.current.gitNeedsReattach).toBe(true);
    expect(result.current.projectId).toBe('p1');

    act(() => result.current.handleReattached());

    expect(mockRefetchGitStatus).toHaveBeenCalledTimes(1);
    expect(mockRefetchGitTreeStatus).toHaveBeenCalledTimes(1);
    expect(mockRefetchBehindAhead).toHaveBeenCalledTimes(1);
  });
});

describe('useProjectGit — checking the remote for updates', () => {
  test('exposes the check and, once it settles, re-reads the status and the ahead/behind counts', () => {
    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: false }));

    act(() => result.current.remoteRefresh.start());
    expect(mockRemoteRefreshStart).toHaveBeenCalledTimes(1);

    act(() => capturedRemoteRefreshSettled?.());

    expect(mockRefetchGitStatus).toHaveBeenCalledTimes(1);
    expect(mockRefetchBehindAhead).toHaveBeenCalledTimes(1);
  });
});

// The ahead/behind read is the one an open tab polls, and it carries the stored sync status and the
// last fetch time — so a background fetch that lands is noticed without polling the status as well.
describe('useProjectGit — picking up a background fetch', () => {
  afterEach(() => {
    mockBehindAheadValue = null;
    mockGitStatusValue = null;
  });

  test('re-reads the status once the polled counts report a newer fetch, and only once per fetch', () => {
    mockGitStatusValue = { syncStatus: 'UP_TO_DATE', unstaged: [], untracked: [], lastSyncAt: '2026-12-15T10:00:00.000Z' };
    mockBehindAheadValue = { behind: 0, ahead: 0, syncStatus: 'UP_TO_DATE', lastSyncAt: '2026-12-15T10:00:10.000Z' };

    const { rerender } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));
    expect(mockRefetchGitStatus).toHaveBeenCalledTimes(1);

    rerender();
    expect(mockRefetchGitStatus).toHaveBeenCalledTimes(1);
  });

  test('leaves the status alone while the polled counts agree with it', () => {
    mockGitStatusValue = { syncStatus: 'UP_TO_DATE', unstaged: [], untracked: [], lastSyncAt: '2026-12-15T10:00:00.000Z' };
    mockBehindAheadValue = { behind: 2, ahead: 0, syncStatus: 'UP_TO_DATE', lastSyncAt: '2026-12-15T10:00:00.000Z' };

    renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    expect(mockRefetchGitStatus).not.toHaveBeenCalled();
  });

  test('re-reads the status when a fetch changed the sync status, e.g. a rejected credential', () => {
    mockGitStatusValue = { syncStatus: 'UP_TO_DATE', unstaged: [], untracked: [], lastSyncAt: '2026-12-15T10:00:00.000Z' };
    mockBehindAheadValue = { behind: 0, ahead: 0, syncStatus: 'NEEDS_REAUTH', lastSyncAt: '2026-12-15T10:00:00.000Z' };

    renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    expect(mockRefetchGitStatus).toHaveBeenCalledTimes(1);
  });

  test('ignores counts from an older API that carries no fetch time', () => {
    mockGitStatusValue = { syncStatus: 'UP_TO_DATE', unstaged: [], untracked: [] };
    mockBehindAheadValue = { behind: 1, ahead: 0 };

    renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    expect(mockRefetchGitStatus).not.toHaveBeenCalled();
  });
});

describe('useProjectGit — offering Discard', () => {
  test.each([
    ['an edited file', { unstaged: [{ path: 'edited.adoc', changeType: 'modified' }], untracked: [] }, true],
    ['a new file', { unstaged: [], untracked: [{ path: 'fresh.adoc' }] }, true],
    ['no changes', { unstaged: [], untracked: [] }, false],
  ])('with %s', (_name, changes, offered) => {
    mockGitStatusValue = { syncStatus: 'UP_TO_DATE', ...changes };

    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    expect(result.current.canDiscard).toBe(offered);
  });

  test('while the status is being read again after a change, since the answer on screen may be out of date', () => {
    mockGitStatusValue = { syncStatus: 'UP_TO_DATE', unstaged: [], untracked: [] };
    mockGitRefreshing = true;

    const { result } = renderHook(() => useProjectGit({ projectId: 'p1', canEdit: true }));

    expect(result.current.gitRefreshing).toBe(true);
    expect(result.current.canDiscard).toBe(true);
    mockGitRefreshing = false;
  });
});
