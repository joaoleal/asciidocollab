import { act, fireEvent, render, screen } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import type { CollabDocumentInfo } from '@asciidocollab/shared';
import { OutdatedPageTextOffer } from '@/components/editor/outdated-page-text-offer';
import { abandonAllSessions, acquireSession, releaseSession } from '@/lib/collab/document-sessions';
import type { DocumentSession } from '@/lib/collab/document-session';
import { keepOutdatedPageText, readOutdatedPageText } from '@/lib/collab/outdated-page-text';
import { fakeCollabProviders } from '../../helpers/fake-collab-provider';

jest.mock('@/lib/api/collab', () => ({ getCollabDocumentInfo: jest.fn() }));

const COLLAB: CollabDocumentInfo = { yjsStateId: 'y1', documentId: 'd1', role: 'editor' };
const FILE = { nodeId: 'n1', name: 'guide.adoc', collab: COLLAB };
const ADA_IN_GUIDE = { userId: 'ada', projectId: 'p1', yjsStateId: 'y1' };
const KEPT = 'typed on the outdated page';

const opened: DocumentSession[] = [];

/** Opens the document on the reloaded page, as the editor does, with an editor showing its text. */
function openAfterReload(userId = 'ada') {
  const { created, create } = fakeCollabProviders();
  const session = acquireSession({ projectId: 'p1', yjsStateId: 'y1', userId, file: FILE, createProvider: create });
  const [provider] = created;
  opened.push(session);
  const view = new EditorView({ doc: 'saved by somebody since' });
  return { session, provider, view };
}

const offer = () => screen.queryByText(/before the page was reloaded was not saved/);

beforeEach(() => localStorage.clear());
afterEach(() => act(() => {
  abandonAllSessions();
  for (const session of opened.splice(0)) releaseSession(session);
}));

describe('text an outdated page could not deliver, on the reloaded page', () => {
  test('is offered once the document is open for editing, and never put in by itself', () => {
    keepOutdatedPageText(ADA_IN_GUIDE, KEPT);
    const { session, provider, view } = openAfterReload();
    render(<OutdatedPageTextOffer doc={session.doc} getView={() => view} canEdit />);
    expect(offer()).not.toBeInTheDocument();

    act(() => { provider.connect(); provider.accept(); });

    expect(offer()).toBeInTheDocument();
    expect(offer()).toHaveTextContent('Restoring it replaces what the file holds now');
    expect(view.state.doc.toString()).toBe('saved by somebody since');
    expect(readOutdatedPageText(ADA_IN_GUIDE)).toBe(KEPT);
  });

  test('is put in place of the present text when its author restores it, and then forgotten', () => {
    keepOutdatedPageText(ADA_IN_GUIDE, KEPT);
    const { session, provider, view } = openAfterReload();
    render(<OutdatedPageTextOffer doc={session.doc} getView={() => view} canEdit />);
    act(() => { provider.connect(); provider.accept(); });

    fireEvent.click(screen.getByRole('button', { name: 'Restore' }));

    expect(view.state.doc.toString()).toBe(KEPT);
    expect(readOutdatedPageText(ADA_IN_GUIDE)).toBeNull();
    expect(offer()).not.toBeInTheDocument();
  });

  test('is forgotten without a change to the file when its author discards it', () => {
    keepOutdatedPageText(ADA_IN_GUIDE, KEPT);
    const { session, provider, view } = openAfterReload();
    render(<OutdatedPageTextOffer doc={session.doc} getView={() => view} canEdit />);
    act(() => { provider.connect(); provider.accept(); });

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));

    expect(view.state.doc.toString()).toBe('saved by somebody since');
    expect(readOutdatedPageText(ADA_IN_GUIDE)).toBeNull();
    expect(offer()).not.toBeInTheDocument();
  });

  test('can be copied instead', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    keepOutdatedPageText(ADA_IN_GUIDE, KEPT);
    const { session, provider, view } = openAfterReload();
    render(<OutdatedPageTextOffer doc={session.doc} getView={() => view} canEdit />);
    act(() => { provider.connect(); provider.accept(); });

    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Copy text' })); });

    expect(writeText).toHaveBeenCalledWith(KEPT);
  });

  test('is offered to nobody but its author, and not to somebody who may not change the file', () => {
    keepOutdatedPageText(ADA_IN_GUIDE, KEPT);
    const other = openAfterReload('bob');
    const { unmount } = render(<OutdatedPageTextOffer doc={other.session.doc} getView={() => other.view} canEdit />);
    act(() => { other.provider.connect(); other.provider.accept(); });
    expect(offer()).not.toBeInTheDocument();
    unmount();
    act(() => releaseSession(other.session));

    const own = openAfterReload();
    render(<OutdatedPageTextOffer doc={own.session.doc} getView={() => own.view} canEdit={false} />);
    act(() => { own.provider.connect(); own.provider.accept(); });
    expect(offer()).not.toBeInTheDocument();
  });

  test('is not offered while the document is read-only, or when the document already holds it', () => {
    keepOutdatedPageText(ADA_IN_GUIDE, '');
    const { session, provider, view } = openAfterReload();
    render(<OutdatedPageTextOffer doc={session.doc} getView={() => view} canEdit />);
    act(() => { provider.connect(); provider.acceptReadOnly(); });
    expect(offer()).not.toBeInTheDocument();
    act(() => { provider.accept(); });
    expect(offer()).not.toBeInTheDocument();
  });
});
