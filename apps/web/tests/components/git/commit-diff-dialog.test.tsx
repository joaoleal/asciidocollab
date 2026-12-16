import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ChangedFilesDto, FileDiffDto } from '@asciidocollab/shared';
import { CommitDiffDialog, describeDiffLoadFailure, type CommitSummary } from '@/components/git/commit-diff-dialog';
import { getFileDiff, listChangedFiles } from '@/lib/api/git';
import { membersApi } from '@/lib/api/members';
import { ApiError } from '@/lib/api/transport';
import { DIFF_VIEW_MODE_STORAGE_KEY } from '@/hooks/use-diff-view-mode';

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  listChangedFiles: jest.fn(),
  getFileDiff: jest.fn(),
}));

jest.mock('@/lib/api/members', () => ({
  membersApi: { list: jest.fn() },
}));

const mockList = jest.mocked(listChangedFiles);
const mockFileDiff = jest.mocked(getFileDiff);
const mockMembers = jest.mocked(membersApi.list);

const COMMIT: CommitSummary = {
  hash: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3',
  message: 'Rewrite the introduction',
  authoredAt: '2026-03-04T10:00:00.000Z',
  authorName: 'Jane Doe',
};

const FILES: ChangedFilesDto = {
  files: [
    { path: 'chapters/intro.adoc', status: 'modified' },
    { path: 'chapters/new.adoc', status: 'added' },
    { path: 'gone.adoc', status: 'removed' },
    { path: 'renamed.adoc', oldPath: 'original.adoc', status: 'renamed' },
  ],
};

/** Placeholder for a resolver until the pending promise hands over its own. */
function ignoreValue(): void {
  // Replaced before use.
}

function fileDiff(path: string, overrides: Partial<FileDiffDto> = {}): FileDiffDto {
  return {
    path,
    status: 'modified',
    oldContent: `old ${path}\n`,
    newContent: `new ${path}\n`,
    isBinary: false,
    tooLarge: false,
    ...overrides,
  };
}

function dialog(): HTMLElement {
  return screen.getByRole('dialog');
}

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  mockList.mockResolvedValue(FILES);
  mockFileDiff.mockImplementation(async (_projectId, options) => fileDiff(options.path));
  mockMembers.mockResolvedValue({ data: { members: [] } });
});

describe('CommitDiffDialog', () => {
  test("shows the commit's author, date, short hash and message on one header row", async () => {
    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={COMMIT} />);

    const header = await screen.findByTestId('commit-diff-header');
    expect(within(header).getByRole('heading', { name: 'Rewrite the introduction' })).toBeInTheDocument();
    expect(within(header).getByText('a94a8fe')).toBeInTheDocument();
    expect(within(header).getByText('Jane Doe')).toBeInTheDocument();
    expect(within(header).getByText('2026-03-04')).toBeInTheDocument();
  });

  test("prefers the project member's display name over the git author name", async () => {
    mockMembers.mockResolvedValue({
      data: {
        members: [
          {
            userId: 'u1',
            email: 'jane@example.com',
            displayName: 'Jane (member)',
            role: 'editor',
            joinedAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    });

    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={{ ...COMMIT, authorUserId: 'u1' }} />);

    expect(await screen.findByText('Jane (member)')).toBeInTheDocument();
  });

  test('keeps the git author name when the member lookup fails', async () => {
    mockMembers.mockRejectedValue(new Error('offline'));

    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={{ ...COMMIT, authorUserId: 'u1' }} />);

    await waitFor(() => expect(mockMembers).toHaveBeenCalled());
    expect(screen.getByText('Jane Doe')).toBeInTheDocument();
  });

  test("lists the commit's files with their change kinds and opens the first one", async () => {
    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={COMMIT} />);

    const list = await screen.findByRole('list', { name: 'Changed files' });
    const rows = within(list).getAllByRole('button');
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('intro.adoc'),
      expect.stringContaining('new.adoc'),
      expect.stringContaining('gone.adoc'),
      expect.stringContaining('renamed.adoc'),
    ]);
    expect(within(list).getByLabelText('Modified')).toBeInTheDocument();
    expect(within(list).getByLabelText('Added')).toBeInTheDocument();
    expect(within(list).getByLabelText('Deleted')).toBeInTheDocument();
    expect(within(list).getByLabelText('Renamed')).toBeInTheDocument();
    expect(mockList).toHaveBeenCalledWith('p1', { commit: COMMIT.hash });

    await waitFor(() =>
      expect(mockFileDiff).toHaveBeenCalledWith('p1', { path: 'chapters/intro.adoc', commit: COMMIT.hash }),
    );
    expect(rows[0]).toHaveAttribute('aria-current', 'true');
    await waitFor(() => expect(dialog().querySelector('.cm-mergeView')).not.toBeNull());
  });

  test("opens a selected file's diff, passing a rename's previous path, and reuses it when reselected", async () => {
    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={COMMIT} />);
    const list = await screen.findByRole('list', { name: 'Changed files' });
    await waitFor(() => expect(mockFileDiff).toHaveBeenCalledTimes(1));

    fireEvent.click(within(list).getByRole('button', { name: /renamed\.adoc/ }));
    await waitFor(() =>
      expect(mockFileDiff).toHaveBeenCalledWith('p1', {
        path: 'renamed.adoc',
        oldPath: 'original.adoc',
        commit: COMMIT.hash,
      }),
    );
    expect(await screen.findByText(/renamed from original\.adoc/i)).toBeInTheDocument();

    fireEvent.click(within(list).getByRole('button', { name: /intro\.adoc/ }));
    await waitFor(() => expect(within(list).getByRole('button', { name: /intro\.adoc/ })).toHaveAttribute('aria-current', 'true'));
    expect(mockFileDiff).toHaveBeenCalledTimes(2);
  });

  test('opens on the focused file and marks the focused line', async () => {
    mockFileDiff.mockResolvedValue(
      fileDiff('chapters/new.adoc', { oldContent: '', newContent: 'first\nsecond\nthird\n', status: 'added' }),
    );

    render(
      <CommitDiffDialog
        projectId="p1"
        open
        onOpenChange={jest.fn()}
        commit={COMMIT}
        focus={{ path: '/chapters/new.adoc', lineNumber: 9, lineText: 'second' }}
      />,
    );

    await waitFor(() =>
      expect(mockFileDiff).toHaveBeenCalledWith('p1', { path: 'chapters/new.adoc', commit: COMMIT.hash }),
    );
    await waitFor(() => expect(dialog().querySelector('.cm-diff-focus-line')?.textContent).toBe('second'));
    expect(screen.getByRole('button', { name: /chapters\/new\.adoc|new\.adoc/ })).toHaveAttribute('aria-current', 'true');
  });

  test('falls back to the first file when the focused file is not part of the commit', async () => {
    render(
      <CommitDiffDialog
        projectId="p1"
        open
        onOpenChange={jest.fn()}
        commit={COMMIT}
        focus={{ path: 'elsewhere.adoc', lineNumber: 1 }}
      />,
    );

    await waitFor(() =>
      expect(mockFileDiff).toHaveBeenCalledWith('p1', { path: 'chapters/intro.adoc', commit: COMMIT.hash }),
    );
  });

  test('switches between side-by-side and inline layouts, remembering the choice', async () => {
    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={COMMIT} />);
    await waitFor(() => expect(dialog().querySelector('.cm-mergeView')).not.toBeNull());
    expect(screen.getByRole('button', { name: 'Side by side' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Inline' }));

    await waitFor(() => expect(dialog().querySelector('.cm-mergeView')).toBeNull());
    expect(screen.getByRole('button', { name: 'Inline' })).toHaveAttribute('aria-pressed', 'true');
    expect(localStorage.getItem(DIFF_VIEW_MODE_STORAGE_KEY)).toBe('unified');
  });

  test('lists the uncommitted working tree when no commit is given', async () => {
    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} />);

    expect(await screen.findByRole('heading', { name: 'Uncommitted changes' })).toBeInTheDocument();
    expect(mockList).toHaveBeenCalledWith('p1', undefined);
    await waitFor(() => expect(mockFileDiff).toHaveBeenCalledWith('p1', { path: 'chapters/intro.adoc' }));
  });

  test('says so when the change touched no files', async () => {
    mockList.mockResolvedValue({ files: [] });

    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={COMMIT} />);

    expect(await screen.findByText(/no file changes/i)).toBeInTheDocument();
    expect(mockFileDiff).not.toHaveBeenCalled();
  });

  test('shows an error, not a stuck loading state, when the file list is refused', async () => {
    mockList.mockRejectedValue(new ApiError(404, 'repository_not_connected', 'nope'));

    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={COMMIT} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('This project has no connected Git repository.');
    expect(screen.queryByText(/loading/i)).not.toBeInTheDocument();
  });

  test('shows an error when the file list cannot be fetched at all', async () => {
    mockList.mockRejectedValue(new TypeError('Failed to fetch'));

    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={COMMIT} />);

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load these changes.");
    expect(screen.queryByText(/loading/i)).not.toBeInTheDocument();
  });

  test("shows an error in the diff pane when one file's diff is refused, keeping the list usable", async () => {
    mockFileDiff.mockRejectedValueOnce(new ApiError(500, 'git_command_failed', 'boom'));

    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={COMMIT} />);

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't read this file's versions");
    expect(screen.queryByText(/loading diff/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /new\.adoc/ }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  test("shows an error in the diff pane when one file's diff cannot be fetched at all", async () => {
    mockFileDiff.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={COMMIT} />);

    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this file's diff.");
  });

  test('does not fetch while closed', () => {
    render(<CommitDiffDialog projectId="p1" open={false} onOpenChange={jest.fn()} commit={COMMIT} />);

    expect(mockList).not.toHaveBeenCalled();
  });

  test('ignores a file list that arrives after the dialog closed', async () => {
    let resolveList: (value: ChangedFilesDto) => void = ignoreValue;
    mockList.mockReturnValue(
      new Promise((resolve) => {
        resolveList = resolve;
      }),
    );
    const { rerender } = render(<CommitDiffDialog projectId="p1" open onOpenChange={jest.fn()} commit={COMMIT} />);
    rerender(<CommitDiffDialog projectId="p1" open={false} onOpenChange={jest.fn()} commit={COMMIT} />);

    await act(async () => resolveList(FILES));

    expect(mockFileDiff).not.toHaveBeenCalled();
  });

  test('closes from its Close button', async () => {
    const onOpenChange = jest.fn();
    render(<CommitDiffDialog projectId="p1" open onOpenChange={onOpenChange} commit={COMMIT} />);

    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('describeDiffLoadFailure', () => {
  test('names a missing repository, a failed git read, and anything else generically', () => {
    expect(describeDiffLoadFailure(new ApiError(404, 'repository_not_connected', ''), 'x')).toBe(
      'This project has no connected Git repository.',
    );
    expect(describeDiffLoadFailure(new ApiError(500, 'git_command_failed', ''), 'fallback')).toMatch(/^Couldn't read/);
    expect(describeDiffLoadFailure(new Error('?'), 'fallback')).toBe('fallback');
  });
});
