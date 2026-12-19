import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BranchSwitcher, describeBranchFailure } from '@/components/git/branch-switcher';
import { BranchSwitchDialog, describeCheckoutFailure } from '@/components/git/branch-switch-dialog';
import { ApiError } from '@/lib/api/transport';
import type { BranchDto } from '@asciidocollab/shared';

/** Placeholder for a deferred handle before its promise executor assigns the real one. */
const noop = () => undefined;

const mockCheckoutBranch = jest.fn();

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  checkoutBranch: (...parameters: unknown[]) => mockCheckoutBranch(...parameters),
}));

// Render the dropdown inline so its items are queryable without opening the Radix menu — same
// pattern as `project-card.test.tsx`. The item forwards onSelect via a click, the way Radix would
// choose it.
jest.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({
    children,
    onSelect,
    disabled,
    className,
  }: {
    children: React.ReactNode;
    onSelect?: (event: Event) => void;
    disabled?: boolean;
    className?: string;
  }) => (
    <div
      role="menuitem"
      aria-disabled={disabled}
      className={className}
      onClick={(event: React.MouseEvent) => {
        if (!disabled) onSelect?.(event.nativeEvent);
      }}
    >
      {children}
    </div>
  ),
  DropdownMenuSeparator: () => <hr />,
}));

const BRANCHES: BranchDto[] = [
  { name: 'main', isCurrent: true, isRemoteOnly: false },
  { name: 'dev', isCurrent: false, isRemoteOnly: false },
];

describe('a branch only the remote has', () => {
  it('is listed, marked as such, and can be switched to', () => {
    const onSwitch = jest.fn();
    render(
      <BranchSwitcher
        current="main"
        branches={[...BRANCHES, { name: 'release', isCurrent: false, isRemoteOnly: true }]}
        loading={false}
        switchPending={false}
        onSwitch={onSwitch}
        onCreate={jest.fn()}
      />,
    );

    const release = screen.getByRole('menuitem', { name: /release/ });
    expect(release).toHaveTextContent('remote');
    expect(screen.getByRole('menuitem', { name: 'dev' })).not.toHaveTextContent('remote');
    fireEvent.click(release);
    expect(onSwitch).toHaveBeenCalledWith('release');
  });

  it('is pointed to when somebody wants to create another one of that name', () => {
    expect(describeBranchFailure(new ApiError(409, 'branch_exists_on_remote', 'taken'))).toMatch(/Pick it from the branch list/);
  });
});

beforeEach(() => {
  jest.clearAllMocks();
  mockCheckoutBranch.mockResolvedValue({ operationId: 'op1', projectId: 'proj1' });
});

/** A never-settling promise plus the handles that settle it, for driving in-flight request states. */
function deferred(): { promise: Promise<void>; resolve: () => void; reject: (reason: unknown) => void } {
  let resolve: () => void = noop;
  let reject: (reason: unknown) => void = noop;
  const promise = new Promise<void>((resolveIt, rejectIt) => {
    resolve = resolveIt;
    reject = rejectIt;
  });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

/** Lets the dialog's outside-pointer listener, registered a macrotask after mount, come online. */
async function settleListeners() {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

function renderSwitcher(overrides: Partial<React.ComponentProps<typeof BranchSwitcher>> = {}) {
  const onSwitch = overrides.onSwitch ?? jest.fn();
  const onCreate = overrides.onCreate ?? jest.fn().mockResolvedValue(undefined);
  const view = render(
    <BranchSwitcher
      current={'current' in overrides ? overrides.current ?? null : 'main'}
      branches={overrides.branches ?? BRANCHES}
      loading={overrides.loading ?? false}
      switchPending={overrides.switchPending ?? false}
      onSwitch={onSwitch}
      onCreate={onCreate}
    />,
  );
  return { onSwitch, onCreate, unmount: view.unmount };
}

function openCreateDialog() {
  fireEvent.click(screen.getByRole('menuitem', { name: 'New branch' }));
}

describe('BranchSwitcher trigger', () => {
  test('shows the current branch name', () => {
    renderSwitcher({ current: 'main' });
    expect(screen.getByRole('button', { name: /switch branch/i })).toHaveTextContent('main');
  });

  test('shows a neutral label while loading and no branch is known yet', () => {
    renderSwitcher({ current: null, branches: [], loading: true });
    expect(screen.getByRole('button', { name: /switch branch/i })).toHaveTextContent('Loading…');
  });

  test('shows a plain label once loading finished without resolving a branch', () => {
    renderSwitcher({ current: null, branches: [], loading: false });
    expect(screen.getByRole('button', { name: /switch branch/i })).toHaveTextContent('Branch');
    expect(screen.getByText('No branches found.')).toBeInTheDocument();
  });
});

describe('BranchSwitcher branch list', () => {
  test('lists every branch, indicating which one is current', () => {
    renderSwitcher();
    const items = screen.getAllByRole('menuitem');
    const mainItem = items.find((item) => item.textContent?.includes('main'));
    const developmentItem = items.find((item) => item.textContent?.includes('dev'));
    expect(mainItem).toBeDefined();
    expect(developmentItem).toBeDefined();
    // The current branch's item is disabled (nothing to switch to) and carries a check indicator;
    // the other branch's does not.
    expect(mainItem).toHaveAttribute('aria-disabled', 'true');
    expect(developmentItem).toHaveAttribute('aria-disabled', 'false');
  });

  test('an editor can trigger a switch by choosing a non-current branch', () => {
    const { onSwitch } = renderSwitcher();
    const developmentItem = screen.getAllByRole('menuitem').find((item) => item.textContent?.includes('dev'));
    fireEvent.click(developmentItem!);
    expect(onSwitch).toHaveBeenCalledWith('dev');
  });

  test('choosing the current branch does not trigger a switch', () => {
    const { onSwitch } = renderSwitcher();
    const mainItem = screen.getAllByRole('menuitem').find((item) => item.textContent?.includes('main'));
    fireEvent.click(mainItem!);
    expect(onSwitch).not.toHaveBeenCalled();
  });

  test('disables every switch action while a switch is pending', () => {
    renderSwitcher({ switchPending: true });
    const developmentItem = screen.getAllByRole('menuitem').find((item) => item.textContent?.includes('dev'));
    expect(developmentItem).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: /switch branch/i })).toBeDisabled();
  });
});

describe('BranchSwitcher create branch', () => {
  test('an editor can open the create-branch dialog and submit a name', async () => {
    const { onCreate } = renderSwitcher();
    openCreateDialog();

    const nameField = screen.getByLabelText(/branch name/i);
    fireEvent.change(nameField, { target: { value: 'feature/x' } });
    fireEvent.click(screen.getByRole('button', { name: /^create branch$/i }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith('feature/x'));
  });

  test('offers to switch to the new branch, ticked by default', () => {
    renderSwitcher();
    openCreateDialog();
    expect(screen.getByRole('checkbox', { name: /switch to the new branch/i })).toBeChecked();
  });

  test('switches to the new branch through the regular switch flow once it is created', async () => {
    const onCreate = jest.fn().mockResolvedValue(undefined);
    const onSwitch = jest.fn();
    renderSwitcher({ onCreate, onSwitch });
    openCreateDialog();
    fireEvent.change(screen.getByLabelText(/branch name/i), { target: { value: '  feature/x  ' } });
    fireEvent.click(screen.getByRole('button', { name: /^create branch$/i }));

    await waitFor(() => expect(onSwitch).toHaveBeenCalledWith('feature/x'));
    expect(onCreate).toHaveBeenCalledWith('feature/x');
    // The switch is requested only after the branch exists.
    expect(onCreate.mock.invocationCallOrder[0]).toBeLessThan(onSwitch.mock.invocationCallOrder[0]);
  });

  test('stays on the current branch when the switch option is unticked', async () => {
    const { onCreate, onSwitch } = renderSwitcher();
    openCreateDialog();
    fireEvent.change(screen.getByLabelText(/branch name/i), { target: { value: 'feature/x' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /switch to the new branch/i }));
    fireEvent.click(screen.getByRole('button', { name: /^create branch$/i }));

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith('feature/x'));
    await waitFor(() => expect(screen.queryByLabelText(/branch name/i)).not.toBeInTheDocument());
    expect(onSwitch).not.toHaveBeenCalled();
  });

  test('a reopened dialog ticks the switch option again', async () => {
    renderSwitcher();
    openCreateDialog();
    fireEvent.click(screen.getByRole('checkbox', { name: /switch to the new branch/i }));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    openCreateDialog();
    expect(screen.getByRole('checkbox', { name: /switch to the new branch/i })).toBeChecked();
  });

  test('does not switch when creating the branch fails', async () => {
    const onCreate = jest.fn().mockRejectedValue(new ApiError(400, 'validation_error', 'bad'));
    const { onSwitch } = renderSwitcher({ onCreate });
    openCreateDialog();
    fireEvent.change(screen.getByLabelText(/branch name/i), { target: { value: 'bad name' } });
    fireEvent.click(screen.getByRole('button', { name: /^create branch$/i }));

    expect(await screen.findByText('Enter a valid branch name.')).toBeInTheDocument();
    expect(onSwitch).not.toHaveBeenCalled();
  });

  test('closes the create-branch dialog on success', async () => {
    renderSwitcher();
    openCreateDialog();
    fireEvent.change(screen.getByLabelText(/branch name/i), { target: { value: 'feature/x' } });
    fireEvent.click(screen.getByRole('button', { name: /^create branch$/i }));

    await waitFor(() => expect(screen.queryByLabelText(/branch name/i)).not.toBeInTheDocument());
  });

  test('disables Create until a name is entered', () => {
    renderSwitcher();
    openCreateDialog();
    expect(screen.getByRole('button', { name: /^create branch$/i })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/branch name/i), { target: { value: '  ' } });
    expect(screen.getByRole('button', { name: /^create branch$/i })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/branch name/i), { target: { value: 'x' } });
    expect(screen.getByRole('button', { name: /^create branch$/i })).toBeEnabled();
  });

  test('shows a mapped error and keeps the dialog open on failure', async () => {
    const onCreate = jest.fn().mockRejectedValue(new ApiError(403, 'insufficient_role', 'nope'));
    renderSwitcher({ onCreate });
    openCreateDialog();
    fireEvent.change(screen.getByLabelText(/branch name/i), { target: { value: 'feature/x' } });
    fireEvent.click(screen.getByRole('button', { name: /^create branch$/i }));

    expect(await screen.findByText('You need editor access to create a branch.')).toBeInTheDocument();
    expect(screen.getByLabelText(/branch name/i)).toBeInTheDocument();
  });

  test('closes on Cancel without creating', () => {
    const { onCreate } = renderSwitcher();
    openCreateDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCreate).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/branch name/i)).not.toBeInTheDocument();
  });

  test('submitting the form with a blank name creates nothing', async () => {
    const { onCreate } = renderSwitcher();
    openCreateDialog();
    const form = screen.getByLabelText(/branch name/i).closest('form');
    expect(form).not.toBeNull();

    await act(async () => {
      if (form) fireEvent.submit(form);
    });

    expect(onCreate).not.toHaveBeenCalled();
  });

  test('stays open when Escape is pressed or a pointer goes down outside it', async () => {
    renderSwitcher();
    openCreateDialog();
    await settleListeners();

    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.pointerDown(document.body, { button: 0, ctrlKey: false });

    expect(screen.getByLabelText(/branch name/i)).toBeInTheDocument();
  });

  test('a creation that resolves after the switcher is gone closes nothing and switches nowhere', async () => {
    const pending = deferred();
    const onCreate = jest.fn().mockReturnValue(pending.promise);
    const { unmount, onSwitch } = renderSwitcher({ onCreate });
    openCreateDialog();
    fireEvent.change(screen.getByLabelText(/branch name/i), { target: { value: 'feature/x' } });
    fireEvent.click(screen.getByRole('button', { name: /^create branch$/i }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.resolve();
    });

    expect(screen.queryByLabelText(/branch name/i)).not.toBeInTheDocument();
    expect(onSwitch).not.toHaveBeenCalled();
  });

  test('a creation refused after the switcher is gone shows no error', async () => {
    const pending = deferred();
    const onCreate = jest.fn().mockReturnValue(pending.promise);
    const { unmount } = renderSwitcher({ onCreate });
    openCreateDialog();
    fireEvent.change(screen.getByLabelText(/branch name/i), { target: { value: 'feature/x' } });
    fireEvent.click(screen.getByRole('button', { name: /^create branch$/i }));
    await waitFor(() => expect(onCreate).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.reject(new ApiError(403, 'insufficient_role', 'nope'));
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('describeBranchFailure', () => {
  test.each([
    ['insufficient_role', 'You need editor access to create a branch.'],
    ['git_worker_unavailable', 'The git service is unavailable. Try again shortly.'],
    ['repository_not_connected', 'This project has no connected repository.'],
    ['validation_error', 'Enter a valid branch name.'],
    ['some_unmapped_code', "Couldn't create the branch."],
  ])('maps %s to %s', (code, expectedMessage) => {
    expect(describeBranchFailure(new ApiError(409, code, 'server said so'))).toBe(expectedMessage);
  });

  test('falls back to the generic message for a non-ApiError', () => {
    expect(describeBranchFailure(new Error('boom'))).toBe("Couldn't create the branch.");
  });
});

function renderConfirmDialog(
  overrides: Partial<{
    branchName: string;
    codes: Array<'uncommitted_changes' | 'open_files_need_confirm'>;
    onOpenChange: (open: boolean) => void;
    onConfirmed: (result: unknown) => void;
  }> = {},
) {
  const onOpenChange = overrides.onOpenChange ?? jest.fn();
  const onConfirmed = overrides.onConfirmed ?? jest.fn();
  const view = render(
    <BranchSwitchDialog
      projectId="proj1"
      open
      branchName={overrides.branchName ?? 'dev'}
      codes={overrides.codes ?? ['open_files_need_confirm']}
      onOpenChange={onOpenChange}
      onConfirmed={onConfirmed}
    />,
  );
  return { onOpenChange, onConfirmed, unmount: view.unmount };
}

const confirmButton = () => screen.getByRole('button', { name: /^(Switch|Switching…)$/ });

describe('BranchSwitchDialog accessibility', () => {
  test('renders a real Dialog.Description for the open-files warning', () => {
    renderConfirmDialog({ codes: ['open_files_need_confirm'] });
    const dialog = screen.getByRole('dialog');
    const describedById = dialog.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();
    const description = document.querySelector(`#${describedById}`);
    expect(description).toHaveTextContent(/open documents switch for everyone/i);
    expect(description).toHaveTextContent(/sees dev's version right away/i);
    expect(description).toHaveTextContent(/you can undo this/i);
  });

  test('says each consequence as a short point with a plain title, not one dense paragraph', () => {
    renderConfirmDialog({ branchName: 'dev', codes: ['uncommitted_changes', 'open_files_need_confirm'] });

    const points = within(screen.getByRole('list', { name: 'What happens when you switch' })).getAllByRole('listitem');
    expect(points.map((point) => point.querySelector('strong')?.textContent)).toEqual([
      'Your uncommitted changes come with you.',
      'Open documents switch for everyone.',
      'You can undo this.',
    ]);
    for (const point of points) {
      // One title sentence plus at most two short detail sentences.
      expect((point.textContent ?? '').split(/(?<=\.)\s/).length).toBeLessThanOrEqual(3);
    }
    expect(screen.getByRole('heading')).toHaveTextContent('Switch to dev?');
  });

  test('the open-files warning names each open document and who has it open', () => {
    render(
      <BranchSwitchDialog
        projectId="proj1"
        open
        branchName="dev"
        codes={['open_files_need_confirm']}
        onOpenChange={jest.fn()}
        onConfirmed={jest.fn()}
        openDocuments={{ loading: false, documents: [{ path: 'intro.adoc', openBy: ['you', 'Alice'] }] }}
      />,
    );
    const documents = screen.getByRole('list', { name: 'Documents open for live editing' });
    expect(within(documents).getByRole('listitem')).toHaveTextContent('intro.adoc— open by you and Alice');
  });

  test('the uncommitted-changes warning does not list open documents', () => {
    render(
      <BranchSwitchDialog
        projectId="proj1"
        open
        branchName="dev"
        codes={['uncommitted_changes']}
        onOpenChange={jest.fn()}
        onConfirmed={jest.fn()}
        openDocuments={{ loading: false, documents: [{ path: 'intro.adoc', openBy: ['Alice'] }] }}
      />,
    );
    expect(screen.queryByRole('list', { name: 'Documents open for live editing' })).not.toBeInTheDocument();
  });

  test('renders a real Dialog.Description for the uncommitted-changes warning', () => {
    renderConfirmDialog({ codes: ['uncommitted_changes'] });
    const dialog = screen.getByRole('dialog');
    const describedById = dialog.getAttribute('aria-describedby');
    expect(describedById).toBeTruthy();
    const description = document.querySelector(`#${describedById}`);
    expect(description).toHaveTextContent(/your uncommitted changes come with you/i);
    expect(description).toHaveTextContent(/saved first, so nothing is lost/i);
    expect(description).toHaveTextContent(/if one clashes with dev, you choose what to keep, file by file/i);
  });

  test('one warning covers both open files and uncommitted changes when both need confirming', () => {
    renderConfirmDialog({ branchName: 'dev', codes: ['uncommitted_changes', 'open_files_need_confirm'] });
    const dialog = screen.getByRole('dialog');
    const description = document.querySelector(`#${dialog.getAttribute('aria-describedby')}`);
    expect(description).toHaveTextContent(/your uncommitted changes come with you/i);
    expect(description).toHaveTextContent(/saved first, so nothing is lost/i);
    expect(description).toHaveTextContent(/open documents switch for everyone/i);
    expect(description).toHaveTextContent(/you can undo this/i);
    expect(screen.getByRole('heading')).toHaveTextContent('Switch to dev?');
  });

  test('stays open on Escape', () => {
    const { onOpenChange } = renderConfirmDialog();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test('cannot be dismissed by an outside click', async () => {
    const { onOpenChange } = renderConfirmDialog();
    await settleListeners();
    fireEvent.pointerDown(document.body, { button: 0, ctrlKey: false });
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  test('renders nothing until a branch and a refusal code are known', () => {
    render(
      <BranchSwitchDialog
        projectId="proj1"
        open={false}
        branchName={null}
        codes={[]}
        onOpenChange={jest.fn()}
        onConfirmed={jest.fn()}
      />,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('BranchSwitchDialog retries that settle after dismissal', () => {
  test('a retry that resolves after dismissal confirms nothing', async () => {
    const pending = deferred();
    mockCheckoutBranch.mockReturnValue(pending.promise);
    const { onConfirmed, unmount } = renderConfirmDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(mockCheckoutBranch).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.resolve();
    });

    expect(onConfirmed).not.toHaveBeenCalled();
  });

  test('a retry refused after dismissal shows no error', async () => {
    const pending = deferred();
    mockCheckoutBranch.mockReturnValue(pending.promise);
    const { unmount } = renderConfirmDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(mockCheckoutBranch).toHaveBeenCalled());

    unmount();
    await act(async () => {
      pending.reject(new ApiError(409, 'uncommitted_changes', 'still uncommitted'));
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('BranchSwitchDialog confirmation', () => {
  test('retries with stashLocal when uncommitted_changes fired', async () => {
    renderConfirmDialog({ branchName: 'dev', codes: ['uncommitted_changes'] });
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(mockCheckoutBranch).toHaveBeenCalledWith('proj1', { name: 'dev', stashLocal: true }),
    );
  });

  test('retries with confirmAffectsOpenFiles when open_files_need_confirm fired', async () => {
    renderConfirmDialog({ branchName: 'dev', codes: ['open_files_need_confirm'] });
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(mockCheckoutBranch).toHaveBeenCalledWith('proj1', { name: 'dev', confirmAffectsOpenFiles: true }),
    );
  });

  test('calls onConfirmed with the queued operation and closes on success', async () => {
    const { onOpenChange, onConfirmed } = renderConfirmDialog();
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith({ operationId: 'op1', projectId: 'proj1' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test('acknowledges every listed condition in a single retry', async () => {
    renderConfirmDialog({ branchName: 'dev', codes: ['uncommitted_changes', 'open_files_need_confirm'] });
    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(mockCheckoutBranch).toHaveBeenCalledWith('proj1', {
        name: 'dev',
        stashLocal: true,
        confirmAffectsOpenFiles: true,
      }),
    );
  });

  test('a retry refused for a newly reported condition explains it, widens the warning, and the next confirm acknowledges both', async () => {
    mockCheckoutBranch.mockRejectedValueOnce(
      new ApiError(409, 'uncommitted_changes', 'still uncommitted', undefined, {
        requiredConfirmations: ['uncommitted_changes'],
      }),
    );
    const { onOpenChange, onConfirmed } = renderConfirmDialog({ codes: ['open_files_need_confirm'] });
    fireEvent.click(confirmButton());

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/uncommitted local changes/i);
    expect(alert).not.toHaveTextContent("Couldn't switch branches.");
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    // The warning widens: its points now cover the uncommitted changes as well as the open files.
    const points = screen.getByRole('list', { name: 'What happens when you switch' });
    expect(points).toHaveTextContent('Your uncommitted changes come with you.');
    expect(points).toHaveTextContent('Open documents switch for everyone.');

    fireEvent.click(confirmButton());
    await waitFor(() =>
      expect(mockCheckoutBranch).toHaveBeenLastCalledWith('proj1', {
        name: 'dev',
        stashLocal: true,
        confirmAffectsOpenFiles: true,
      }),
    );
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith({ operationId: 'op1', projectId: 'proj1' }));
  });

  test('a retry refused again for an already-acknowledged condition says which one, not a generic failure', async () => {
    mockCheckoutBranch.mockRejectedValueOnce(new ApiError(409, 'open_files_need_confirm', 'still open'));
    const { onOpenChange } = renderConfirmDialog({ codes: ['open_files_need_confirm'] });
    fireEvent.click(confirmButton());
    expect(
      await screen.findByText('Files are still open in live editing sessions blocking the switch.'),
    ).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  test('shows a mapped error and keeps the dialog open on an unrelated refusal', async () => {
    mockCheckoutBranch.mockRejectedValueOnce(new ApiError(409, 'git_operation_in_progress', 'busy'));
    const { onOpenChange } = renderConfirmDialog({ codes: ['open_files_need_confirm'] });
    fireEvent.click(confirmButton());
    expect(
      await screen.findByText('Another git operation is still running, so the branch was not switched and nothing was lost. Switch again when it finishes.'),
    ).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  test('closes on Cancel without switching', () => {
    const { onOpenChange } = renderConfirmDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(mockCheckoutBranch).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('describeCheckoutFailure', () => {
  test.each([
    ['insufficient_role', 'You need editor access to switch branches.'],
    ['git_worker_unavailable', 'The git service is unavailable. Try again shortly.'],
    ['repository_not_connected', 'This project has no connected repository.'],
    ['uncommitted_changes', 'There are still uncommitted local changes blocking the switch.'],
    ['open_files_need_confirm', 'Files are still open in live editing sessions blocking the switch.'],
    ['git_operation_in_progress', 'Another git operation is still running, so the branch was not switched and nothing was lost. Switch again when it finishes.'],
    ['some_unmapped_code', "Couldn't switch branches."],
  ])('maps %s to %s', (code, expectedMessage) => {
    expect(describeCheckoutFailure(new ApiError(409, code, 'server said so'))).toBe(expectedMessage);
  });

  test('falls back to the generic message for a non-ApiError', () => {
    expect(describeCheckoutFailure(new Error('boom'))).toBe("Couldn't switch branches.");
  });
});
