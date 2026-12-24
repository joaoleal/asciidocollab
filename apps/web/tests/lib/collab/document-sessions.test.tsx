import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { awarenessIdTakenMessage, COLLAB_PROJECT_DELETED, type CollabDocumentInfo } from '@asciidocollab/shared';
import {
  abandonAllSessions,
  acquireSession,
  findSessionFile,
  getHeldTexts,
  hasUnsentText,
  keepOnlySessionsOf,
  releaseSession,
  unsentStateOf,
} from '@/lib/collab/document-sessions';
import type { DocumentSession } from '@/lib/collab/document-session';
import { ApiError } from '@/lib/api/transport';
import { HeldTextNotice } from '@/components/held-text-notice';
import { EditorStatusBar } from '@/components/editor/editor-status-bar';
import { UserMenu } from '@/components/user-menu';
import { fakeCollabProviders, type FakeCollabProvider } from '../../helpers/fake-collab-provider';

const mockGetCollabInfo = jest.fn();
jest.mock('@/lib/api/collab', () => ({
  getCollabDocumentInfo: (...parameters: unknown[]) => mockGetCollabInfo(...parameters),
}));
const mockGetProject = jest.fn();
jest.mock('@/lib/api/projects', () => ({ projectsApi: { get: (id: string) => mockGetProject(id) } }));
const mockLogout = jest.fn();
jest.mock('@/lib/api', () => ({ authApi: { logout: () => mockLogout() } }));
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/components/avatar', () => ({ Avatar: () => null }));

const COLLAB: CollabDocumentInfo = { yjsStateId: 'y1', documentId: 'd1', role: 'editor' };
const FILE = { nodeId: 'n1', name: 'guide.adoc', collab: COLLAB };

function open(userId = 'ada'): { session: DocumentSession; provider: FakeCollabProvider } {
  const { created, create } = fakeCollabProviders();
  const session = acquireSession({ projectId: 'p1', yjsStateId: 'y1', userId, file: FILE, createProvider: create });
  const [provider] = created;
  return { session, provider };
}

/** Types in an open file without a connection and closes the file. */
function leaveUnsentText() {
  const opened = open();
  act(() => {
    opened.provider.connect();
    opened.provider.accept();
    opened.provider.drop();
    opened.provider.type('typed offline');
    releaseSession(opened.session);
  });
  return opened;
}

const notice = () => screen.queryByTestId('held-text-notice');

beforeEach(() => {
  mockGetCollabInfo.mockReset().mockResolvedValue(COLLAB);
  mockGetProject.mockReset().mockResolvedValue({ data: {} });
  mockLogout.mockReset().mockResolvedValue({ message: 'ok' });
  mockPush.mockReset();
});
afterEach(() => act(() => abandonAllSessions()));

describe('text typed in a file that is closed before the server has it', () => {
  test('is named on the page until it is sent', () => {
    render(<HeldTextNotice userId="ada" />);
    expect(notice()).not.toBeInTheDocument();
    const { provider } = leaveUnsentText();
    expect(notice()).toHaveTextContent('What you typed last in “guide.adoc” is not saved yet');
    act(() => { provider.connect(); provider.accept(); });
    expect(notice()).not.toBeInTheDocument();
    expect(provider.destroyed).toBe(true);
  });

  test('is not mentioned while it is simply on its way', () => {
    render(<HeldTextNotice userId="ada" />);
    const { session, provider } = open();
    act(() => { provider.connect(); provider.accept(); provider.type('quick'); releaseSession(session); });
    expect(provider.destroyed).toBe(false);
    expect(notice()).not.toBeInTheDocument();
  });

  test('keeps its file openable while the server cannot say how, and only then', () => {
    const { provider } = leaveUnsentText();
    expect(findSessionFile('p1', 'n1')).toEqual(FILE);
    expect(findSessionFile('p2', 'n1')).toBeNull();
    act(() => { provider.connect(); provider.accept(); });
    expect(findSessionFile('p1', 'n1')).toBeNull();
  });

  test('can be copied or given up when the server refuses it, and giving up is asked about', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    mockGetCollabInfo.mockRejectedValue(new Error('403'));
    render(<HeldTextNotice userId="ada" />);
    const { provider } = leaveUnsentText();
    await act(async () => { provider.connect(); provider.refuse(); });
    expect(notice()).toHaveTextContent('The server does not accept what you typed last in “guide.adoc”');

    fireEvent.click(screen.getByRole('button', { name: 'Copy text' }));
    expect(writeText).toHaveBeenCalledWith('typed offline');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Discard text' }));
    expect(provider.destroyed).toBe(false);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard text' }));
    expect(provider.destroyed).toBe(true);
    expect(notice()).not.toBeInTheDocument();
  });

  test('says so when copying is not possible', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: jest.fn().mockRejectedValue(new Error('denied')) } });
    render(<HeldTextNotice userId="ada" />);
    const { provider } = leaveUnsentText();
    act(() => { provider.connect(); provider.acceptReadOnly(); });
    fireEvent.click(screen.getByRole('button', { name: 'Copy text' }));
    expect(await screen.findByRole('button', { name: /failed/ })).toBeInTheDocument();
  });

  test('counts as refused when the user may only read by now', () => {
    render(<HeldTextNotice userId="ada" />);
    const { provider } = leaveUnsentText();
    act(() => { provider.connect(); provider.acceptReadOnly(); });
    expect(provider.destroyed).toBe(false);
    expect(notice()).toHaveTextContent('The server does not accept');
  });

  test.each([
    ['is gone', null],
    ['was replaced by another document', { ...COLLAB, yjsStateId: 'other' }],
  ])('stops waiting when the file %s, and says so', async (_case, found) => {
    mockGetCollabInfo.mockResolvedValue(found);
    render(<HeldTextNotice userId="ada" />);
    const { provider } = leaveUnsentText();
    await act(async () => { provider.connect(); provider.refuse(); });
    expect(provider.destroyed).toBe(true);
    expect(hasUnsentText()).toBe(false);
    expect(notice()).toHaveTextContent('“guide.adoc” was deleted before what you typed last in it was saved');
    expect(screen.getByRole('button', { name: 'Copy text' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(notice()).not.toBeInTheDocument();
  });

  test('is never kept for, or sent by, the next person who signs in', () => {
    const { provider } = leaveUnsentText();
    render(<HeldTextNotice userId="ben" />);
    expect(provider.destroyed).toBe(true);
    expect(getHeldTexts()).toEqual([]);
  });

  test('is still there for the same person after signing in again', () => {
    const { provider } = leaveUnsentText();
    act(() => keepOnlySessionsOf('ada'));
    expect(provider.destroyed).toBe(false);
  });

  test('opening the same file as somebody else starts afresh', () => {
    const first = leaveUnsentText();
    const second = open('ben');
    expect(first.provider.destroyed).toBe(true);
    expect(second.session.text()).toBe('');
    releaseSession(second.session);
  });
});

describe('a project that is deleted while a file of it is open', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  const ENDED = { connectionState: 'refused', refusal: 'project-deleted' };

  test('ends the session for good and disconnects', async () => {
    const { session, provider } = open();
    provider.connect();
    provider.accept();

    provider.end(COLLAB_PROJECT_DELETED);
    provider.refuse();
    provider.drop();
    await jest.advanceTimersByTimeAsync(120_000);

    expect(session.view).toMatchObject(ENDED);
    expect(provider.disconnected).toBe(true);
    expect(provider.timesAsked).toBe(0);
    releaseSession(session);
  });

  test('keeps what was typed last, to be copied', () => {
    const { session, provider } = open();
    provider.connect();
    provider.accept();
    provider.type('typed last');
    provider.end(COLLAB_PROJECT_DELETED);
    expect(session.text()).toBe('typed last');

    releaseSession(session);

    expect(getHeldTexts()).toMatchObject([{ fileName: 'guide.adoc', state: 'deleted' }]);
    expect(provider.destroyed).toBe(true);
  });

  test('goes on when the server ends a session for another reason', () => {
    const { session, provider } = open();
    provider.connect();
    provider.accept();
    provider.end('Reset Connection');
    expect(session.view.refusal).toBeNull();
    expect(provider.disconnected).toBe(false);
    releaseSession(session);
  });

  test('is noticed by somebody who was offline when it happened', async () => {
    mockGetCollabInfo.mockRejectedValue(new Error('Forbidden'));
    mockGetProject.mockRejectedValue(new ApiError(404, 'NOT_FOUND', 'Project not found'));
    const { session, provider } = open();
    provider.refuse();
    await jest.advanceTimersByTimeAsync(0);
    expect(session.view).toMatchObject(ENDED);
    expect(provider.disconnected).toBe(true);
    releaseSession(session);
  });

  test.each([
    ['the project can not be asked for', () => mockGetProject.mockRejectedValue(new TypeError('Failed to fetch'))],
    ['the user was taken out of the project', () => mockGetProject.mockRejectedValue(new ApiError(403, 'FORBIDDEN', 'No'))],
    ['the project is there', () => mockGetProject.mockResolvedValue({ data: {} })],
  ])('is not claimed when %s', async (_name, answer) => {
    mockGetCollabInfo.mockRejectedValue(new Error('Forbidden'));
    answer();
    const { session, provider } = open();
    provider.refuse();
    await jest.advanceTimersByTimeAsync(2000);
    expect(session.view.refusal).toBe('not-accepted');
    expect(provider.timesAsked).toBe(1);
    releaseSession(session);
  });
});

describe('a file that is deleted while it is open', () => {
  test('keeps its text on the page and stops asking for it', async () => {
    jest.useFakeTimers();
    try {
      mockGetCollabInfo.mockResolvedValue(null);
      const { session, provider } = open();
      act(() => { provider.connect(); provider.accept(); provider.drop(); provider.type('typed offline'); });
      await act(async () => { provider.connect(); provider.refuse(); await jest.advanceTimersByTimeAsync(0); });
      expect(session.view).toMatchObject({ connectionState: 'refused', refusal: 'file-deleted' });
      act(() => { jest.advanceTimersByTime(60_000); });
      expect(provider.timesAsked).toBe(0);
      expect(session.text()).toBe('typed offline');
      act(() => releaseSession(session));
      expect(getHeldTexts()).toMatchObject([{ fileName: 'guide.adoc', state: 'deleted' }]);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('the status bar of an open file', () => {
  const bar = (session: DocumentSession) => (
    <EditorStatusBar line={1} col={1} totalLines={1} document={session.doc} />
  );

  test('says "Saved" only when the server has everything', () => {
    const { session, provider } = open();
    act(() => { provider.connect(); provider.accept(); });
    render(bar(session));
    expect(screen.getByText('Saved')).toBeInTheDocument();
    act(() => provider.type('a'));
    expect(screen.getByText('Saving…')).toBeInTheDocument();
    act(() => provider.drop());
    expect(screen.getByText('Unsaved')).toBeInTheDocument();
    expect(unsentStateOf(session.doc)).toBe('waiting');
    act(() => { provider.connect(); provider.accept(); });
    expect(screen.getByText('Saved')).toBeInTheDocument();
    releaseSession(session);
  });
});

async function chooseLogOut() {
  fireEvent.keyDown(screen.getByRole('button', { name: /Ada/ }), { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: /log out/i }));
}

describe('signing out', () => {
  const profile = {
    userId: 'ada', displayName: 'Ada', email: 'ada@example.com', isAdmin: false, emailVerified: true, avatarKey: null, appTheme: 'system',
  };
  beforeEach(() => {
    render(<UserMenu profile={profile} />);
  });

  test('asks first while text is unsent, and then leaves nothing behind', async () => {
    const { provider } = leaveUnsentText();
    await chooseLogOut();
    const question = await screen.findByRole('dialog');
    expect(mockLogout).not.toHaveBeenCalled();
    fireEvent.click(within(question).getByRole('button', { name: 'Stay signed in' }));
    expect(provider.destroyed).toBe(false);

    await chooseLogOut();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Sign out anyway' }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/login'));
    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(provider.destroyed).toBe(true);
  });

  test('does not let an editor that is still open keep its text afterwards', async () => {
    const { session, provider } = open();
    act(() => { provider.connect(); provider.accept(); provider.type('a'); });
    await chooseLogOut();
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Sign out anyway' }));
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/login'));
    act(() => releaseSession(session));
    expect(provider.destroyed).toBe(true);
  });

  test('asks nothing when the server has everything', async () => {
    await chooseLogOut();
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/login'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('the awareness of an open file', () => {
  test('moves to a fresh id, the document with it, when the server says its id is taken, until the session is disposed', () => {
    const { session, provider } = open();
    const before = provider.awareness.clientID;

    act(() => { provider.tell(awarenessIdTakenMessage(before)); });

    expect(provider.awareness.clientID).not.toBe(before);
    expect(session.doc.clientID).toBe(provider.awareness.clientID);

    act(() => session.dispose());
    const after = provider.awareness.clientID;
    provider.tell(awarenessIdTakenMessage(after));
    expect(provider.awareness.clientID).toBe(after);
  });
});
