import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { COLLAB_REFUSED_OUTDATED_CLIENT, type CollabDocumentInfo } from '@asciidocollab/shared';
import {
  abandonAllSessions,
  acquireSession,
  findSessionFile,
  getHeldTexts,
  hasUnsentText,
  isKeptForReload,
  keepOnlySessionsOf,
  releaseSession,
  unsentStateOf,
} from '@/lib/collab/document-sessions';
import type { DocumentSession } from '@/lib/collab/document-session';
import { readOutdatedPageText } from '@/lib/collab/outdated-page-text';
import { HeldTextNotice } from '@/components/held-text-notice';
import { EditorStatusBar } from '@/components/editor/editor-status-bar';
import { UserMenu } from '@/components/user-menu';
import { fakeCollabProviders, type FakeCollabProvider } from '../../helpers/fake-collab-provider';

const mockGetCollabInfo = jest.fn();
jest.mock('@/lib/api/collab', () => ({
  getCollabDocumentInfo: (...parameters: unknown[]) => mockGetCollabInfo(...parameters),
}));
const mockLogout = jest.fn();
jest.mock('@/lib/api', () => ({ authApi: { logout: () => mockLogout() } }));
const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/components/avatar', () => ({ Avatar: () => null }));
const mockReloadPage = jest.fn();
jest.mock('@/lib/navigate', () => ({ reloadPage: () => mockReloadPage() }));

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
  localStorage.clear();
  mockGetCollabInfo.mockReset().mockResolvedValue(COLLAB);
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

  test('on a page older than the server, is offered for copying before a reload, and never asked for again', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    mockReloadPage.mockClear();
    jest.useFakeTimers();
    try {
      render(<HeldTextNotice userId="ada" />);
      const { provider } = leaveUnsentText();
      await act(async () => { provider.connect(); provider.refuse(COLLAB_REFUSED_OUTDATED_CLIENT); await jest.advanceTimersByTimeAsync(0); });
      expect(notice()).toHaveTextContent('This page is older than the server, which no longer accepts what you typed last in “guide.adoc”');
      expect(hasUnsentText()).toBe(true);
      expect(provider.destroyed).toBe(false);
      expect(mockGetCollabInfo).not.toHaveBeenCalled();

      act(() => { provider.drop(); jest.advanceTimersByTime(120_000); });
      expect(provider.timesAsked).toBe(0);
      expect(notice()).toHaveTextContent('This page is older than the server');

      fireEvent.click(screen.getByRole('button', { name: 'Copy text' }));
      expect(writeText).toHaveBeenCalledWith('typed offline');
      fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
      expect(mockReloadPage).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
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
    <EditorStatusBar line={1} col={1} totalLines={1} saveState="saved" document={session.doc} onRetry={() => {}} />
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

describe('text typed on a page the server refuses as outdated', () => {
  const ADA_IN_GUIDE = { userId: 'ada', projectId: 'p1', yjsStateId: 'y1' };

  test('is kept in the browser for its author, and the notice says it is offered again after the reload', async () => {
    render(<HeldTextNotice userId="ada" />);
    const { session, provider } = leaveUnsentText();
    expect(readOutdatedPageText(ADA_IN_GUIDE)).toBeNull();

    await act(async () => { provider.connect(); provider.refuse(COLLAB_REFUSED_OUTDATED_CLIENT); });

    expect(readOutdatedPageText(ADA_IN_GUIDE)).toBe('typed offline');
    expect(readOutdatedPageText({ ...ADA_IN_GUIDE, userId: 'bob' })).toBeNull();
    expect(isKeptForReload(session.doc)).toBe(true);
    expect(notice()).toHaveTextContent('This browser keeps the text and offers it again when you open the file after the reload');
  });

  test('is forgotten in the browser as well when its author discards it', async () => {
    render(<HeldTextNotice userId="ada" />);
    const { provider } = leaveUnsentText();
    await act(async () => { provider.connect(); provider.refuse(COLLAB_REFUSED_OUTDATED_CLIENT); });

    fireEvent.click(screen.getByRole('button', { name: 'Discard text' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Discard text' }));

    expect(readOutdatedPageText(ADA_IN_GUIDE)).toBeNull();
    expect(provider.destroyed).toBe(true);
  });

  test('keeps nothing when everything typed had reached the server', async () => {
    const { session, provider } = open();
    await act(async () => {
      provider.connect();
      provider.accept();
      provider.drop();
      provider.connect();
      provider.refuse(COLLAB_REFUSED_OUTDATED_CLIENT);
    });

    expect(readOutdatedPageText(ADA_IN_GUIDE)).toBeNull();
    expect(isKeptForReload(session.doc)).toBe(false);
  });
});

