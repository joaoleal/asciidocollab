import { fireEvent, render, screen } from '@testing-library/react';
import { EditorBanners } from '@/components/editor/editor-banners';
import { SessionRefusedNotice } from '@/components/editor/session-refused-notice';

const mockReloadPage = jest.fn();
jest.mock('@/lib/navigate', () => ({ reloadPage: () => mockReloadPage() }));

const noop = () => {};
const baseProperties = {
  externalChange: false,
  draftContent: null,
  onDismissExternalChange: noop,
  onRestoreDraft: noop,
  onDiscardDraft: noop,
};

// Connection-state banners for the collab path.
describe('EditorBanners connection-state strips', () => {
  test('shows a "connecting" banner', () => {
    render(<EditorBanners {...baseProperties} connectionState="connecting" />);
    expect(screen.getByTestId('collab-banner-connecting')).toBeInTheDocument();
  });

  test('shows a "reconnecting" banner', () => {
    render(<EditorBanners {...baseProperties} connectionState="reconnecting" />);
    expect(screen.getByTestId('collab-banner-reconnecting')).toBeInTheDocument();
  });

  test('shows an "editing unavailable" banner when offline', () => {
    render(<EditorBanners {...baseProperties} connectionState="offline" />);
    const banner = screen.getByTestId('collab-banner-offline');
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveTextContent(/unavailable/i);
  });

  // Guard B: a text document with no collaborative backing is read-only with a clear notice.
  test('shows a "collaboration unavailable" read-only banner when collabUnavailable', () => {
    render(<EditorBanners {...baseProperties} collabUnavailable />);
    const banner = screen.getByTestId('collab-banner-unavailable');
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveTextContent(/read-only/i);
  });

  test('shows no connection banner when synced', () => {
    render(<EditorBanners {...baseProperties} connectionState="synced" />);
    expect(screen.queryByTestId('collab-banner-connecting')).not.toBeInTheDocument();
    expect(screen.queryByTestId('collab-banner-reconnecting')).not.toBeInTheDocument();
    expect(screen.queryByTestId('collab-banner-offline')).not.toBeInTheDocument();
  });

  test('shows a read-only notice for an observer when synced', () => {
    render(<EditorBanners {...baseProperties} connectionState="synced" readOnly />);
    expect(screen.getByTestId('collab-banner-readonly')).toBeInTheDocument();
  });

  test('offline banner takes precedence over the read-only notice', () => {
    render(<EditorBanners {...baseProperties} connectionState="offline" readOnly />);
    expect(screen.getByTestId('collab-banner-offline')).toBeInTheDocument();
    expect(screen.queryByTestId('collab-banner-readonly')).not.toBeInTheDocument();
  });

  test('renders no connection banner on the legacy path (no connectionState)', () => {
    const { container } = render(<EditorBanners {...baseProperties} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('EditorBanners — a refused editing session', () => {
  test('shows the notice it is given', () => {
    render(<EditorBanners {...baseProperties} connectionState="refused" refusalNotice={<p>Because.</p>} />);
    expect(screen.getByTestId('collab-banner-refused')).toHaveTextContent('Because.');
  });

  test('says that the file is read-only when it is given none', () => {
    render(<EditorBanners {...baseProperties} connectionState="refused" />);
    expect(screen.getByTestId('collab-banner-refused')).toHaveTextContent(/read-only/);
  });
});

const shown = () => document.body.textContent ?? '';

describe('SessionRefusedNotice', () => {
  test.each([
    ['PULL', 'A pull is running'],
    ['BRANCH_SWITCH', 'A branch switch is running'],
    ['IMPORT', 'An import is running'],
    [null, 'A git operation is running'],
  ] as const)('names a running %s and says when editing returns', (kind, sentence) => {
    render(<SessionRefusedNotice refusal="git-operation" operationKind={kind} awaitsDecision={false} keepsTyping={false} />);
    expect(shown()).toContain(sentence);
    expect(shown()).toMatch(/read-only until it finishes, then editing returns by itself/);
  });

  test('a paused operation waits for a decision, which can be made from here', () => {
    const open = jest.fn();
    render(<SessionRefusedNotice refusal="git-operation" operationKind="PULL" awaitsDecision keepsTyping={false} onOpenConflicts={open} />);
    expect(shown()).toMatch(/A pull is waiting for a decision about its conflicts/);
    fireEvent.click(screen.getByRole('button', { name: 'Open conflicts' }));
    expect(open).toHaveBeenCalled();
  });

  test('tells somebody who cannot decide who can', () => {
    render(<SessionRefusedNotice refusal="git-operation" operationKind="PULL" awaitsDecision keepsTyping={false} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(shown()).toMatch(/An editor of the project has to make it/);
  });

  test('offers to copy typing that the server does not take', () => {
    render(<SessionRefusedNotice refusal="not-accepted" operationKind={null} awaitsDecision={false} keepsTyping getText={() => 'typed'} />);
    expect(shown()).toMatch(/keep this page open/);
    expect(screen.getByRole('button', { name: 'Copy text' })).toBeInTheDocument();
  });

  test('a deleted file promises nothing, and lets its text be copied', () => {
    render(<SessionRefusedNotice refusal="file-deleted" operationKind={null} awaitsDecision={false} keepsTyping getText={() => 'typed'} />);
    expect(shown()).toMatch(/This file was deleted\. What you typed last was not saved/);
    expect(shown()).not.toMatch(/keep this page open/);
    expect(screen.getByRole('button', { name: 'Copy text' })).toBeInTheDocument();
  });

  test('a page older than the server is told to reload, which the notice does', () => {
    mockReloadPage.mockClear();
    render(<SessionRefusedNotice refusal="outdated" operationKind={null} awaitsDecision={false} keepsTyping={false} />);
    expect(shown()).toMatch(/loaded before AsciiDoCollab was updated/);
    expect(shown()).toMatch(/read-only until you reload the page/);
    expect(shown()).not.toMatch(/keeps trying|returns by itself/);
    expect(screen.queryByRole('button', { name: 'Copy text' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
    expect(mockReloadPage).toHaveBeenCalledTimes(1);
  });

  test('a page older than the server promises nothing for its typing, and lets it be copied first', () => {
    render(<SessionRefusedNotice refusal="outdated" operationKind={null} awaitsDecision={false} keepsTyping getText={() => 'typed'} />);
    expect(shown()).toMatch(/What you typed last was not saved: copy the text before you reload/);
    expect(shown()).not.toMatch(/keep this page open/);
    expect(screen.getByRole('button', { name: 'Copy text' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
  });

  test('a page older than the server says its typing is offered again after the reload once the browser keeps it', () => {
    render(
      <SessionRefusedNotice refusal="outdated" operationKind={null} awaitsDecision={false} keepsTyping keptForReload getText={() => 'typed'} />,
    );
    expect(shown()).toMatch(/This browser keeps it, and offers it again when you open this file after the reload/);
    expect(shown()).not.toMatch(/paste it in again/);
    expect(screen.getByRole('button', { name: 'Copy text' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeInTheDocument();
  });

  test('no other refusal offers a reload', () => {
    render(<SessionRefusedNotice refusal="not-accepted" operationKind={null} awaitsDecision={false} keepsTyping getText={() => 'typed'} />);
    expect(screen.queryByRole('button', { name: 'Reload page' })).not.toBeInTheDocument();
  });

  test('any other refusal says that it keeps trying', () => {
    render(<SessionRefusedNotice refusal="not-accepted" operationKind={null} awaitsDecision={false} keepsTyping={false} />);
    expect(shown()).toMatch(/not accepting/);
    expect(shown()).toMatch(/keeps trying/);
    expect(shown()).not.toMatch(/keep this page open/);
  });
});
