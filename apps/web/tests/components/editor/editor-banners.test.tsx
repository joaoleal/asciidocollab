import { fireEvent, render, screen } from '@testing-library/react';
import { EditorBanners } from '@/components/editor/editor-banners';
import { SessionRefusedNotice } from '@/components/editor/session-refused-notice';

const noop = () => {};

// Connection-state banners for the collab path.
describe('EditorBanners connection-state strips', () => {
  test('shows a "connecting" banner', () => {
    render(<EditorBanners connectionState="connecting" />);
    expect(screen.getByTestId('collab-banner-connecting')).toBeInTheDocument();
  });

  test('shows a "reconnecting" banner', () => {
    render(<EditorBanners connectionState="reconnecting" />);
    expect(screen.getByTestId('collab-banner-reconnecting')).toBeInTheDocument();
  });

  test('shows an "editing unavailable" banner when offline', () => {
    render(<EditorBanners connectionState="offline" />);
    const banner = screen.getByTestId('collab-banner-offline');
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveTextContent(/unavailable/i);
  });

  // Guard B: a text document with no collaborative backing is read-only with a clear notice.
  test('shows a "collaboration unavailable" read-only banner when collabUnavailable', () => {
    render(<EditorBanners collabUnavailable />);
    const banner = screen.getByTestId('collab-banner-unavailable');
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveTextContent(/read-only/i);
  });

  test('says a file of a type that is not edited together is read-only by design, not that a service is down', () => {
    render(<EditorBanners collabUnavailable notCoEditableType />);
    const banner = screen.getByTestId('collab-banner-not-co-editable');
    expect(banner).toHaveTextContent(/read-only/i);
    expect(banner).toHaveTextContent(/only UTF-8 text files up to 4 MB are edited here/i);
    expect(banner).not.toHaveTextContent(/unavailable|reload|reachable/i);
    expect(screen.queryByTestId('collab-banner-unavailable')).not.toBeInTheDocument();
  });

  test('names nothing about the file type for a file whose collaborative document is there', () => {
    render(<EditorBanners notCoEditableType connectionState="synced" />);
    expect(screen.queryByTestId('collab-banner-not-co-editable')).not.toBeInTheDocument();
  });

  test('shows no connection banner when synced', () => {
    render(<EditorBanners connectionState="synced" />);
    expect(screen.queryByTestId('collab-banner-connecting')).not.toBeInTheDocument();
    expect(screen.queryByTestId('collab-banner-reconnecting')).not.toBeInTheDocument();
    expect(screen.queryByTestId('collab-banner-offline')).not.toBeInTheDocument();
  });

  test('shows a read-only notice for an observer when synced', () => {
    render(<EditorBanners connectionState="synced" readOnly />);
    expect(screen.getByTestId('collab-banner-readonly')).toBeInTheDocument();
  });

  test('offline banner takes precedence over the read-only notice', () => {
    render(<EditorBanners connectionState="offline" readOnly />);
    expect(screen.getByTestId('collab-banner-offline')).toBeInTheDocument();
    expect(screen.queryByTestId('collab-banner-readonly')).not.toBeInTheDocument();
  });

  test('renders no connection banner without a connection state', () => {
    const { container } = render(<EditorBanners />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('EditorBanners — a refused editing session', () => {
  test('shows the notice it is given', () => {
    render(<EditorBanners connectionState="refused" refusalNotice={<p>Because.</p>} />);
    expect(screen.getByTestId('collab-banner-refused')).toHaveTextContent('Because.');
  });

  test('says that the file is read-only when it is given none', () => {
    render(<EditorBanners connectionState="refused" />);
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

  test('is left to the page when the page says it', () => {
    render(<EditorBanners connectionState="refused" refusalNotice={null} />);
    expect(screen.queryByTestId('collab-banner-refused')).not.toBeInTheDocument();
  });

  test('a deleted project leads back to the projects, and lets the text be copied', () => {
    render(<SessionRefusedNotice refusal="project-deleted" operationKind={null} awaitsDecision={false} keepsTyping getText={() => 'typed'} />);
    expect(shown()).toMatch(/This project was deleted\. Nothing in it can be edited or saved any more\. What you typed last was not saved/);
    expect(shown()).not.toMatch(/keep this page open|by itself/);
    expect(screen.getByRole('button', { name: 'Copy text' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to projects' })).toHaveAttribute('href', '/dashboard');
  });

  test('only a deleted project leads back to the projects', () => {
    render(<SessionRefusedNotice refusal="file-deleted" operationKind={null} awaitsDecision={false} keepsTyping={false} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  test('any other refusal says that it keeps trying', () => {
    render(<SessionRefusedNotice refusal="not-accepted" operationKind={null} awaitsDecision={false} keepsTyping={false} />);
    expect(shown()).toMatch(/not accepting/);
    expect(shown()).toMatch(/keeps trying/);
    expect(shown()).not.toMatch(/keep this page open/);
  });
});

describe('EditorBanners — an agent deleted or moved the open file', () => {
  test.each([
    ['deleted', 'Writer deleted this file without approval.'],
    ['moved', 'Writer moved this file without approval.'],
  ] as const)('says the agent %s it', (change, text) => {
    render(<EditorBanners agentFileNotice={{ agentName: 'Writer', change }} onDismissAgentFileNotice={noop} />);
    expect(screen.getByTestId('agent-file-notice')).toHaveTextContent(text);
  });

  test('says "An agent" before its name is known, and shows characters nobody can see in a name', () => {
    const { unmount } = render(<EditorBanners agentFileNotice={{ agentName: null, change: 'deleted' }} onDismissAgentFileNotice={noop} />);
    expect(screen.getByTestId('agent-file-notice')).toHaveTextContent('An agent deleted this file without approval.');
    unmount();
    render(<EditorBanners agentFileNotice={{ agentName: 'Wri\u202Eter', change: 'moved' }} onDismissAgentFileNotice={noop} />);
    expect(screen.getByRole('img', { name: /right-to-left/i })).toBeInTheDocument();
  });

  test('is dismissed with its button', () => {
    const onDismiss = jest.fn();
    render(<EditorBanners agentFileNotice={{ agentName: 'Writer', change: 'deleted' }} onDismissAgentFileNotice={onDismiss} />);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
