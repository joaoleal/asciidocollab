import React from 'react';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReviewItemDto } from '@asciidocollab/shared';
import { ReviewStatusControl, ReviewTaskControls, RevertTaskAction } from '@/components/review/task-controls';
import { assignTask, convertReviewItem, listMentionCandidates, setTaskStatus } from '@/lib/api/review';
import { ApiError } from '@/lib/api/transport';

jest.mock('@/lib/api/review', () => ({
  assignTask: jest.fn().mockResolvedValue({}),
  convertReviewItem: jest.fn().mockResolvedValue({}),
  setTaskStatus: jest.fn().mockResolvedValue({}),
  listMentionCandidates: jest.fn(),
}));

jest.mock('@/components/avatar', () => ({
  Avatar: ({ displayName }: { displayName: string }) =>
    require('react').createElement('span', { 'data-testid': 'avatar', 'aria-label': displayName }),
}));

// Render dropdown items as buttons that fire their onSelect, so the pickers are clickable in jsdom.
jest.mock('@/components/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  DropdownMenuItem: ({ children, onSelect }: { children: React.ReactNode; onSelect?: () => void }) => (
    <button type="button" onClick={() => onSelect?.()}>
      {children}
    </button>
  ),
}));

const mockSetStatus = setTaskStatus as jest.MockedFunction<typeof setTaskStatus>;
const mockAssign = assignTask as jest.MockedFunction<typeof assignTask>;
const mockCandidates = jest.mocked(listMentionCandidates);
const writer = { grantId: 'g1', agentName: 'Writer', userName: 'Ana' };
const mockConvert = convertReviewItem as jest.MockedFunction<typeof convertReviewItem>;

const SHOWN = '2026-12-01T10:00:00.123Z';

const task = (overrides: Partial<ReviewItemDto> = {}): ReviewItemDto => ({
  id: 't1',
  documentId: 'd1',
  projectId: 'p1',
  kind: 'task',
  status: 'open',
  body: 'Do the thing',
  author: { id: 'u1', displayName: 'Alice', avatarKey: null },
  reactions: [],
  createdAt: new Date().toISOString(),
  updatedAt: SHOWN,
  ...overrides,
});

describe('ReviewTaskControls', () => {
  beforeEach(() => {
    mockCandidates.mockReset().mockResolvedValue({ members: [], agents: [] });
    mockSetStatus.mockClear();
    mockAssign.mockClear();
    mockConvert.mockClear();
  });

  test('picking an assignee calls assignTask with the member id', async () => {
    render(
      <ReviewTaskControls
        projectId="p1"
        item={task()}
        members={[{ id: 'u2', displayName: 'Bob' }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Bob' }));
    await waitFor(() =>
      expect(mockAssign).toHaveBeenCalledWith('p1', 't1', { assigneeId: 'u2', dueDate: null }),
    );
  });

  test('a comment offers only Convert to task', async () => {
    render(<ReviewTaskControls projectId="p1" item={task({ kind: 'comment', status: undefined })} />);
    const convert = screen.getByTestId('task-controls-convert');
    expect(convert).toBeInTheDocument();
    fireEvent.click(convert);
    await waitFor(() => expect(mockConvert).toHaveBeenCalledWith('p1', 't1', { kind: 'task' }));
  });

  test('renders nothing when readOnly', () => {
    render(<ReviewTaskControls projectId="p1" item={task()} readOnly />);
    expect(screen.queryByTestId('task-controls')).not.toBeInTheDocument();
    expect(screen.queryByTestId('task-controls-convert')).not.toBeInTheDocument();
  });

  test('an overdue due date is flagged, a future one is not', () => {
    const { rerender } = render(<ReviewTaskControls projectId="p1" item={task({ dueDate: '2000-01-01' })} />);
    expect(screen.getByTestId('task-controls-due-date')).toHaveAttribute('title', 'Overdue');

    rerender(<ReviewTaskControls projectId="p1" item={task({ dueDate: '2999-01-01' })} />);
    expect(screen.getByTestId('task-controls-due-date')).toHaveAttribute('title', 'Due date');
  });

  test('an assigned task shows the assignee and keeps the due date on assignment', async () => {
    render(
      <ReviewTaskControls
        projectId="p1"
        item={task({ assignee: { id: 'u9', displayName: 'Zoe', avatarKey: null }, dueDate: '2026-09-15' })}
        members={[{ id: 'u9', displayName: 'Zoe' }]}
      />,
    );
    expect(screen.getByTestId('task-controls-assignee')).toHaveAttribute('aria-label', 'Assignee: Zoe');
    // Unassigning preserves the existing due date.
    fireEvent.click(screen.getByRole('button', { name: 'Unassigned' }));
    await waitFor(() =>
      expect(mockAssign).toHaveBeenCalledWith('p1', 't1', { assigneeId: null, dueDate: '2026-09-15' }),
    );
  });

  test('a due date set before the list refreshes keeps the assignee picked just before it', async () => {
    const picked = { id: 'u2', displayName: 'Bob', avatarKey: null };
    mockAssign.mockResolvedValueOnce(task({ assignee: picked }));
    const { rerender } = render(
      <ReviewTaskControls projectId="p1" item={task()} members={[{ id: 'u2', displayName: 'Bob' }]} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Bob' }));
    await waitFor(() => expect(screen.getByTestId('task-controls-assignee')).toHaveAttribute('aria-label', 'Assignee: Bob'));

    fireEvent.change(screen.getByTestId('task-controls-due-date'), { target: { value: '2026-09-15' } });
    await waitFor(() =>
      expect(mockAssign).toHaveBeenLastCalledWith('p1', 't1', { assigneeId: 'u2', dueDate: '2026-09-15' }),
    );

    // What the list says next wins, so a change by somebody else shows.
    rerender(<ReviewTaskControls projectId="p1" item={task()} members={[{ id: 'u2', displayName: 'Bob' }]} />);
    expect(screen.getByTestId('task-controls-assignee')).toHaveAttribute('aria-label', 'Assignee: Unassigned');
  });

  test('a list fetched for the assignee does not undo the due date set while it loaded', async () => {
    const picked = { id: 'u2', displayName: 'Bob', avatarKey: null };
    const members = [{ id: 'u2', displayName: 'Bob' }, { id: 'u3', displayName: 'Cat' }];
    const listed = task({ updatedAt: '2026-01-01T00:00:00.000Z' });
    const assigned = task({ assignee: picked, updatedAt: '2026-01-01T00:00:01.000Z' });
    const dated = task({ assignee: picked, dueDate: '2026-09-15', updatedAt: '2026-01-01T00:00:02.000Z' });
    const answers: Array<(answer: ReviewItemDto) => void> = [];
    mockAssign.mockResolvedValueOnce(assigned);
    mockAssign.mockReturnValueOnce(new Promise((resolve) => { answers.push(resolve); }));
    const { rerender } = render(<ReviewTaskControls projectId="p1" item={listed} members={members} />);

    fireEvent.click(screen.getByRole('button', { name: 'Bob' }));
    await waitFor(() => expect(screen.getByTestId('task-controls-assignee')).toHaveAttribute('aria-label', 'Assignee: Bob'));
    fireEvent.change(screen.getByTestId('task-controls-due-date'), { target: { value: '2026-09-15' } });
    rerender(<ReviewTaskControls projectId="p1" item={{ ...assigned }} members={members} />);
    await act(async () => answers[0](dated));
    // The same older list again, as a new object: the answer is still the newer of the two.
    rerender(<ReviewTaskControls projectId="p1" item={{ ...assigned }} members={members} />);
    expect(screen.getByTestId('task-controls-due-date')).toHaveValue('2026-09-15');

    fireEvent.click(screen.getByRole('button', { name: 'Cat' }));
    await waitFor(() =>
      expect(mockAssign).toHaveBeenLastCalledWith('p1', 't1', { assigneeId: 'u3', dueDate: '2026-09-15' }),
    );
  });

  test('a cleared due date stays cleared when the answer leaves it out', async () => {
    const members = [{ id: 'u2', displayName: 'Bob' }];
    const listed = task({ dueDate: '2026-09-15', updatedAt: '2026-01-01T00:00:00.000Z' });
    // The fixture sets no due date, as the API's answer carries none once it is cleared.
    const answer = task({ updatedAt: '2026-01-01T00:00:01.000Z' });
    mockAssign.mockResolvedValueOnce(answer);
    render(<ReviewTaskControls projectId="p1" item={listed} members={members} />);

    fireEvent.change(screen.getByTestId('task-controls-due-date'), { target: { value: '' } });
    await waitFor(() => expect(screen.getByTestId('task-controls-due-date')).toHaveValue(''));
    fireEvent.click(screen.getByRole('button', { name: 'Bob' }));
    await waitFor(() => expect(mockAssign).toHaveBeenLastCalledWith('p1', 't1', { assigneeId: 'u2', dueDate: null }));
  });

  test('editing the due date calls assignTask with the new value', async () => {
    render(<ReviewTaskControls projectId="p1" item={task()} />);
    fireEvent.change(screen.getByTestId('task-controls-due-date'), { target: { value: '2026-09-15' } });
    await waitFor(() =>
      expect(mockAssign).toHaveBeenCalledWith('p1', 't1', { assigneeId: null, dueDate: '2026-09-15' }),
    );
  });

  test('clearing the due date sends null', async () => {
    render(<ReviewTaskControls projectId="p1" item={task({ dueDate: '2026-09-15' })} />);
    fireEvent.change(screen.getByTestId('task-controls-due-date'), { target: { value: '' } });
    await waitFor(() =>
      expect(mockAssign).toHaveBeenCalledWith('p1', 't1', { assigneeId: null, dueDate: null }),
    );
  });

  test('clicking the due-date chip opens the native picker', () => {
    render(<ReviewTaskControls projectId="p1" item={task({ dueDate: '2026-09-15' })} />);
    const input = screen.getByTestId('task-controls-due-date') as HTMLInputElement;
    const showPicker = jest.fn();
    input.showPicker = showPicker;
    fireEvent.click(input);
    expect(showPicker).toHaveBeenCalled();
  });

  test('a picker that refuses to open is swallowed, leaving the input usable', () => {
    render(<ReviewTaskControls projectId="p1" item={task()} />);
    const input = screen.getByTestId('task-controls-due-date') as HTMLInputElement;
    input.showPicker = () => {
      throw new Error('requires user activation');
    };
    expect(() => fireEvent.click(input)).not.toThrow();
  });
});

describe('ReviewTaskControls with agents', () => {
  beforeEach(() => {
    mockAssign.mockClear();
    mockCandidates.mockReset().mockResolvedValue({ members: [], agents: [writer] });
  });

  test('a task can be assigned to a connected agent, named with the member it acts for', async () => {
    render(<ReviewTaskControls projectId="p1" item={task({ dueDate: '2026-09-15' })} members={[{ id: 'u2', displayName: 'Bob' }]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Writer for Ana' }));
    expect(screen.getByText('AI agents')).toBeInTheDocument();
    await waitFor(() =>
      expect(mockAssign).toHaveBeenCalledWith('p1', 't1', { assigneeId: null, assigneeGrantId: 'g1', dueDate: '2026-09-15', seenUpdatedAt: SHOWN }),
    );
  });

  test('changing only the due date keeps the agent', async () => {
    render(<ReviewTaskControls projectId="p1" item={task({ assigneeAgent: writer })} />);
    expect(screen.getByTestId('task-controls-assignee')).toHaveAttribute('aria-label', 'Assignee: Writer for Ana');
    fireEvent.change(screen.getByTestId('task-controls-due-date'), { target: { value: '2026-09-15' } });
    await waitFor(() =>
      expect(mockAssign).toHaveBeenCalledWith('p1', 't1', { assigneeId: null, assigneeGrantId: 'g1', dueDate: '2026-09-15', seenUpdatedAt: SHOWN }),
    );
  });

  test.each([
    ['a person', 'Bob', { id: 'u2', displayName: 'Bob', avatarKey: null }, 'u2'],
    ['nobody', 'Unassigned', undefined, null],
  ])('a task moved from an agent to %s stops showing the agent, and the next due date goes to whoever has it', async (_case, pick, assignee, assigneeId) => {
    const listed = task({ assigneeAgent: writer, updatedAt: '2026-01-01T00:00:00.000Z' });
    // The API leaves the agent out of its answer once a person, or nobody, has the task.
    mockAssign.mockResolvedValueOnce(task({ ...(assignee && { assignee }), updatedAt: '2026-01-01T00:00:01.000Z' }));
    render(<ReviewTaskControls projectId="p1" item={listed} members={[{ id: 'u2', displayName: 'Bob' }]} />);

    fireEvent.click(screen.getByRole('button', { name: pick }));
    await waitFor(() => expect(screen.getByTestId('task-controls-assignee')).toHaveAttribute('aria-label', `Assignee: ${pick}`));
    fireEvent.change(screen.getByTestId('task-controls-due-date'), { target: { value: '2026-09-15' } });

    await waitFor(() => expect(mockAssign).toHaveBeenLastCalledWith('p1', 't1', { assigneeId, dueDate: '2026-09-15' }));
  });

  test('a task that changed since it was shown is read again, and the person is told to look before assigning', async () => {
    mockAssign.mockRejectedValueOnce(new ApiError(409, 'ITEM_CHANGED', 'changed'));
    const onChanged = jest.fn();
    render(<ReviewTaskControls projectId="p1" item={task()} onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Writer for Ana' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This task changed after you opened it. Read it again, then give it to the agent.');
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  test('a retry after reading the new text gives the task to the agent and clears the notice', async () => {
    mockAssign.mockRejectedValueOnce(new ApiError(409, 'ITEM_CHANGED', 'changed'));
    const { rerender } = render(<ReviewTaskControls projectId="p1" item={task()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Writer for Ana' }));
    await screen.findByRole('alert');
    const NEWER = '2026-12-01T10:05:00.000Z';
    rerender(<ReviewTaskControls projectId="p1" item={task({ body: 'Do the other thing', updatedAt: NEWER })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Writer for Ana' }));
    await waitFor(() =>
      expect(mockAssign).toHaveBeenLastCalledWith('p1', 't1', { assigneeId: null, assigneeGrantId: 'g1', dueDate: null, seenUpdatedAt: NEWER }),
    );
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  test.each([
    ['the server refuses', new ApiError(500, 'INTERNAL_ERROR', 'boom')],
    ['the network fails', new TypeError('Failed to fetch')],
  ])('an assignment that fails because %s says nothing about a changed task', async (_case, failure) => {
    mockAssign.mockRejectedValueOnce(failure);
    const onChanged = jest.fn();
    render(<ReviewTaskControls projectId="p1" item={task()} onChanged={onChanged} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Writer for Ana' }));
    await waitFor(() => expect(mockAssign).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
  });

  test.each([
    ['the server refuses', new Error('500')],
    ['the network fails', new TypeError('Failed to fetch')],
  ])('people can still be picked when the agents do not load because %s', async (_case, failure) => {
    mockCandidates.mockRejectedValue(failure);
    render(<ReviewTaskControls projectId="p1" item={task()} members={[{ id: 'u2', displayName: 'Bob' }]} />);
    expect(await screen.findByText('The AI agents could not be loaded.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Bob' })).toBeInTheDocument();
  });
});

describe('ReviewStatusControl', () => {
  beforeEach(() => mockSetStatus.mockClear());

  test('changing the status calls setTaskStatus', async () => {
    const onChanged = jest.fn();
    render(<ReviewStatusControl projectId="p1" item={task()} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resolved' }));
    await waitFor(() => expect(mockSetStatus).toHaveBeenCalledWith('p1', 't1', { status: 'resolved' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  test('readOnly shows the status as a static badge with no picker', () => {
    render(<ReviewStatusControl projectId="p1" item={task({ status: 'in_progress' })} readOnly />);
    expect(screen.getByText('In progress')).toBeInTheDocument();
    expect(screen.queryByTestId('task-controls-status')).not.toBeInTheDocument();
  });

  test('renders nothing for a comment', () => {
    const { container } = render(
      <ReviewStatusControl projectId="p1" item={task({ kind: 'comment', status: undefined })} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('RevertTaskAction', () => {
  beforeEach(() => mockConvert.mockClear());

  test('reverting a task calls convertReviewItem with kind comment', async () => {
    const onChanged = jest.fn();
    render(<RevertTaskAction projectId="p1" item={task()} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: /revert to comment/i }));
    await waitFor(() => expect(mockConvert).toHaveBeenCalledWith('p1', 't1', { kind: 'comment' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  test('a failed revert is swallowed and does not call onChanged', async () => {
    mockConvert.mockRejectedValueOnce(new Error('offline'));
    const onChanged = jest.fn();
    render(<RevertTaskAction projectId="p1" item={task()} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole('button', { name: /revert to comment/i }));
    await waitFor(() => expect(mockConvert).toHaveBeenCalled());
    expect(onChanged).not.toHaveBeenCalled();
  });

  test('renders nothing for a comment or when readOnly', () => {
    const { container: asComment } = render(
      <RevertTaskAction projectId="p1" item={task({ kind: 'comment', status: undefined })} />,
    );
    expect(asComment).toBeEmptyDOMElement();
    const { container: asReadOnly } = render(<RevertTaskAction projectId="p1" item={task()} readOnly />);
    expect(asReadOnly).toBeEmptyDOMElement();
  });
});
