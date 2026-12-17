import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { HistoryPanelWithDiff } from '@/components/git/history-panel-with-diff';
import { getFileDiff, getHistory, listChangedFiles } from '@/lib/api/git';
import { membersApi } from '@/lib/api/members';
import type { CommitDto } from '@asciidocollab/shared';

jest.mock('@/lib/api/git', () => ({
  ...jest.requireActual('@/lib/api/git'),
  getHistory: jest.fn(),
  listChangedFiles: jest.fn(),
  getFileDiff: jest.fn(),
}));

jest.mock('@/lib/api/members', () => ({
  membersApi: { list: jest.fn() },
}));

const mockGetHistory = jest.mocked(getHistory);
const mockListChangedFiles = jest.mocked(listChangedFiles);
const mockGetFileDiff = jest.mocked(getFileDiff);
const mockMembersList = jest.mocked(membersApi.list);

const COMMIT: CommitDto = {
  hash: 'deadbeef00000000000000000000000000000000',
  message: 'Fix the thing',
  authorName: 'Test Author',
  authoredAt: '2026-08-24T00:00:00.000Z',
};

function commitView(): HTMLElement | null {
  return screen.queryByTestId('commit-diff-facts');
}

beforeEach(() => {
  jest.clearAllMocks();
  mockMembersList.mockResolvedValue({ data: { members: [] } });
  mockGetHistory.mockResolvedValue({ commits: [COMMIT], nextCursor: null });
  mockListChangedFiles.mockResolvedValue({ files: [{ path: 'doc.adoc', status: 'modified' }] });
  mockGetFileDiff.mockResolvedValue({
    path: 'doc.adoc',
    status: 'modified',
    oldContent: 'old\n',
    newContent: 'new\n',
    isBinary: false,
    tooLarge: false,
  });
});

test("selecting a commit opens that whole commit's changes", async () => {
  render(<HistoryPanelWithDiff projectId="proj1" open onOpenChange={jest.fn()} />);

  fireEvent.click(await screen.findByText('Fix the thing'));

  await waitFor(() => expect(mockListChangedFiles).toHaveBeenCalledWith('proj1', { commit: COMMIT.hash }));
  const header = await screen.findByTestId('commit-diff-facts');
  expect(within(header).getByText('deadbee')).toBeInTheDocument();
  await waitFor(() =>
    expect(mockGetFileDiff).toHaveBeenCalledWith('proj1', { path: 'doc.adoc', commit: COMMIT.hash }),
  );
});

test("the opened commit's header names an author who is no member by the name git recorded", async () => {
  render(<HistoryPanelWithDiff projectId="proj1" open onOpenChange={jest.fn()} />);

  fireEvent.click(await screen.findByText('Fix the thing'));

  const header = await screen.findByTestId('commit-diff-facts');
  expect(within(header).getByText('Test Author')).toBeInTheDocument();
  expect(within(header).queryByText('Unknown author')).not.toBeInTheDocument();
});

test('shows no commit view until a commit is selected', async () => {
  render(<HistoryPanelWithDiff projectId="proj1" open onOpenChange={jest.fn()} />);

  await screen.findByText('Fix the thing');
  expect(commitView()).toBeNull();
  expect(mockListChangedFiles).not.toHaveBeenCalled();
});

test('a file-scoped history opens the commit on that file', async () => {
  mockListChangedFiles.mockResolvedValue({
    files: [
      { path: 'a.adoc', status: 'modified' },
      { path: 'doc.adoc', status: 'modified' },
    ],
  });
  render(<HistoryPanelWithDiff projectId="proj1" open onOpenChange={jest.fn()} path="/doc.adoc" />);

  fireEvent.click(await screen.findByText('Fix the thing'));

  await waitFor(() =>
    expect(mockGetFileDiff).toHaveBeenCalledWith('proj1', { path: 'doc.adoc', commit: COMMIT.hash }),
  );
});

/** The dialog on top: the history panel under it is hidden from assistive technology meanwhile. */
function commitDialog(): HTMLElement {
  return screen.getByRole('dialog');
}

test('closing the commit view leaves the history panel in place and reopens on the next selection', async () => {
  render(<HistoryPanelWithDiff projectId="proj1" open onOpenChange={jest.fn()} />);

  fireEvent.click(await screen.findByText('Fix the thing'));
  await screen.findByTestId('commit-diff-facts');

  fireEvent.click(within(commitDialog()).getByRole('button', { name: 'Close' }));
  await waitFor(() => expect(commitView()).toBeNull());
  expect(screen.getByText('Fix the thing')).toBeInTheDocument();

  fireEvent.click(screen.getByText('Fix the thing'));
  expect(await screen.findByTestId('commit-diff-facts')).toBeInTheDocument();
});
