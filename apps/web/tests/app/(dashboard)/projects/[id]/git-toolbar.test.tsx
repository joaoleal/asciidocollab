import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { GitToolbar, UndoableNote } from '@/app/(dashboard)/dashboard/projects/[id]/git-toolbar';
import { hoverTooltipOf } from '../../../../helpers/tooltip';
import { useProjectGit } from '@/app/(dashboard)/dashboard/projects/[id]/use-project-git';

// The toolbar is rendered from the REAL `useProjectGit` (so its `git` prop is the genuine shape), with
// every read model and mutation hook behind it stubbed to a fixed, quiet state.

let mockNeedsReattach = false;
const mockRefetchGitStatus = jest.fn();
jest.mock('@/hooks/use-git-status', () => ({
  useGitStatus: () => ({
    status: null,
    connected: !mockNeedsReattach,
    loading: false,
    error: null,
    needsReattach: mockNeedsReattach,
    refetch: mockRefetchGitStatus,
  }),
}));
jest.mock('@/hooks/use-git-tree-status', () => ({
  useGitTreeStatus: () => ({ statusByFileNodeId: {}, loading: false, error: null, refetch: jest.fn() }),
}));
jest.mock('@/hooks/use-behind-ahead', () => ({
  useBehindAhead: () => ({ behindAhead: null, loading: false, error: null, refetch: jest.fn().mockResolvedValue(undefined) }),
}));
jest.mock('@/hooks/use-git-auto-refresh', () => ({ useGitAutoRefresh: () => false }));
jest.mock('@/hooks/use-remote-refresh', () => ({
  useRemoteRefresh: () => ({ pending: false, message: null, start: jest.fn(), clear: jest.fn() }),
}));
jest.mock('@/hooks/use-git-activity', () => ({
  useGitActivity: () => ({ activeOperation: null, loading: false, error: null }),
}));
jest.mock('@/hooks/use-pull', () => ({
  usePull: () => ({
    confirmOpen: false, closeConfirm: jest.fn(), handleConfirmed: jest.fn(),
    pending: false, message: null, start: jest.fn(), openPreview: jest.fn(), clearMessage: jest.fn(),
  }),
}));
jest.mock('@/hooks/use-push', () => ({
  usePush: () => ({ pending: false, message: null, start: jest.fn(), clear: jest.fn() }),
}));
jest.mock('@/hooks/use-branches', () => ({
  useBranches: () => ({
    current: 'main', branches: [], loading: false, error: null, refetch: jest.fn(),
    createBranch: jest.fn(), switchBranch: jest.fn(), switchPending: false,
    switchMessage: null, confirmOpen: false, confirmBranchName: null, confirmCodes: [],
    closeConfirm: jest.fn(), handleConfirmed: jest.fn(), clearSwitchMessage: jest.fn(),
  }),
}));
jest.mock('@/hooks/use-conflicts', () => ({
  useConflicts: () => ({
    operationId: null, operationKind: null, labels: jest.requireActual('@/lib/git/conflict-side-labels').DEFAULT_CONFLICT_SIDE_LABELS,
    files: [], loading: false, error: null, allResolved: false,
    resolve: jest.fn(), complete: jest.fn(), undo: jest.fn(), completing: false, message: null, refetch: jest.fn(),
  }),
}));
const mockReattachRepository = jest.fn();
jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  reattachRepository: (...parameters: unknown[]) => mockReattachRepository(...parameters),
}));

const PROJECT_ID = '550e8400-e29b-41d4-a716-446655440001';

/** Renders the toolbar exactly as the editor layout does, for an editor or a viewer. */
function renderToolbar(canEdit: boolean) {
  const { result } = renderHook(() => useProjectGit({ projectId: PROJECT_ID, canEdit }));
  return render(<GitToolbar git={result.current} canEdit={canEdit} />);
}

beforeEach(() => {
  mockNeedsReattach = false;
  mockRefetchGitStatus.mockClear();
  mockReattachRepository.mockReset();
});

describe('GitToolbar for a connected repository whose working tree is missing', () => {
  it('shows only the re-attach notice, with the Re-attach repair, to an editor', () => {
    mockNeedsReattach = true;

    renderToolbar(true);

    const group = screen.getByRole('group', { name: 'Git' });
    expect(group).toHaveTextContent('Repository needs to be re-attached');
    expect(screen.getByRole('button', { name: 'Re-attach' })).toBeEnabled();
    expect(screen.queryByText(/Ask an editor/)).not.toBeInTheDocument();
  });

  it('tells a viewer to ask an editor, offering no repair', () => {
    mockNeedsReattach = true;

    renderToolbar(false);

    expect(screen.getByText('Repository needs to be re-attached')).toBeInTheDocument();
    expect(screen.getByText('Ask an editor to re-attach it.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Re-attach' })).not.toBeInTheDocument();
  });

  it('re-reads the repository status once the editor’s re-attach succeeds', async () => {
    mockNeedsReattach = true;
    mockReattachRepository.mockResolvedValue(undefined);
    renderToolbar(true);

    fireEvent.click(screen.getByRole('button', { name: 'Re-attach' }));

    expect(mockReattachRepository).toHaveBeenCalledWith(PROJECT_ID);
    await waitFor(() => expect(mockRefetchGitStatus).toHaveBeenCalled());
  });

  it('shows no re-attach notice for a repository with a working tree', () => {
    renderToolbar(true);

    expect(screen.queryByText('Repository needs to be re-attached')).not.toBeInTheDocument();
  });
});

describe('UndoableNote after a branch switch', () => {
  it('shows the branch name whole, on its own, with only two words before it', () => {
    render(
      <UndoableNote
        undoable={{ kind: 'branch-switch', label: 'Switched to onboarding-tips', branch: 'onboarding-tips', operationId: 'op-1' }}
      />,
    );

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(/^Now on\s*onboarding-tips$/);
    expect(screen.getByText('onboarding-tips')).toBeInTheDocument();
  });

  it('gives the full sentence in its tooltip', async () => {
    render(
      <UndoableNote
        undoable={{ kind: 'branch-switch', label: 'Switched to onboarding-tips', branch: 'onboarding-tips', operationId: 'op-1' }}
      />,
    );

    expect(await hoverTooltipOf(screen.getByRole('status'))).toContain('Switched to onboarding-tips');
  });

  it('says only "Pulled" after a pull', () => {
    render(<UndoableNote undoable={{ kind: 'pull', label: 'Pulled', operationId: 'op-2' }} />);

    expect(screen.getByRole('status')).toHaveTextContent(/^Pulled$/);
  });
});
