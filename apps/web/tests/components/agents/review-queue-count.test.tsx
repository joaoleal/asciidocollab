import type React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReviewQueueCountDto, ReviewQueueEntryDto, ReviewQueuePageDto, SuggestionDto } from '@asciidocollab/shared';
import { ReviewQueueCount } from '@/components/agents/review-queue-count';
import type { ProjectEventHandlers } from '@/hooks/use-file-tree-events';
import { pickOption } from '../../helpers/select';
import { DecisionsPage, suggestionDto } from '../../helpers/suggestions';

let eventHandlers: ProjectEventHandlers = {};
const allHandlers: ProjectEventHandlers[] = [];
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (_projectId: string, handlers: ProjectEventHandlers) => {
    eventHandlers = handlers;
    allHandlers.push(handlers);
  },
}));

/**
 * Answers fetch with one response per call, in order.
 *
 * @param answers - The responses, or errors to throw.
 * @returns The fetch mock.
 */
function serve(...answers: Array<Partial<Response> | Error>): jest.Mock {
  const fetchMock = jest.fn();
  for (const answer of answers) {
    if (answer instanceof Error) fetchMock.mockRejectedValueOnce(answer);
    else fetchMock.mockResolvedValueOnce(answer);
  }
  globalThis.fetch = fetchMock;
  return fetchMock;
}

/**
 * A successful count answer.
 *
 * @param pendingActions - How many actions wait.
 * @returns The response.
 */
function count(pendingActions: number): Partial<Response> {
  const body: ReviewQueueCountDto = { suggestions: 0, pendingActions, total: pendingActions };
  return { ok: true, status: 200, json: async () => body };
}

const PAGE: ReviewQueuePageDto = {
  entries: [
    {
      kind: 'pending-action',
      pendingAction: {
        id: 'a1',
        projectId: 'p1',
        kind: 'DELETE',
        state: 'PENDING',
        summary: 'Deletes install.adoc',
        effects: ['Deletes install.adoc', 'Removes its 3 review comments'],
        grantId: 'g1',
        agent: { displayName: 'Writer', kind: 'agent' },
        actsFor: 'Eddie',
        askedBy: null,
        mayApprove: true,
        mayReject: true,
        decidedBy: null,
        failureReason: null,
        createdAt: '2026-12-20T12:00:00.000Z',
        expiresAt: '2026-12-21T12:00:00.000Z',
        image: null,
      },
    },
  ],
  total: 1,
  nextCursor: null,
};
const QUEUE: Partial<Response> = { ok: true, status: 200, json: async () => PAGE };
const FAILED: Partial<Response> = { ok: false, status: 500, json: async () => ({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }) };

/** Renders on a page that offers decisions on suggestions, as the project page does. */
function renderCount(ui: React.ReactElement): void {
  render(<DecisionsPage>{ui}</DecisionsPage>);
}

describe('ReviewQueueCount', () => {
  it('says how many items wait for a decision', async () => {
    const fetchMock = serve(count(2));
    renderCount(<ReviewQueueCount projectId="p1" size="toolbar" />);
    expect(await screen.findByRole('button', { name: 'Waiting for review: 2' })).toHaveTextContent('2 to review');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/projects/p1/review-queue/count');
  });

  it('takes no room while nothing waits', async () => {
    serve(count(0));
    renderCount(<ReviewQueueCount projectId="p1" size="toolbar" />);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByRole('button', { name: /Waiting for review/ })).toBeNull();
  });

  it('says the count is unknown when the server answers an error, not stuck on loading', async () => {
    serve(FAILED);
    renderCount(<ReviewQueueCount projectId="p1" size="toolbar" />);
    expect(await screen.findByRole('button', { name: /Waiting for review: unknown/ })).toBeInTheDocument();
  });

  it('says the count is unknown when the network fails, not stuck on loading', async () => {
    serve(new Error('offline'));
    renderCount(<ReviewQueueCount projectId="p1" size="toolbar" />);
    expect(await screen.findByRole('button', { name: /Waiting for review: unknown/ })).toBeInTheDocument();
  });

  it('counts again when agent work or the policy changes, and after a reconnect', async () => {
    const fetchMock = serve(count(3), count(1), count(0), count(2));
    renderCount(<ReviewQueueCount projectId="p1" size="toolbar" />);
    await screen.findByRole('button', { name: /Waiting for review: 3/ });
    act(() => eventHandlers.onAgentWorkChanged?.());
    await screen.findByRole('button', { name: /Waiting for review: 1/ });
    act(() => eventHandlers.onAgentPolicyChanged?.());
    await waitFor(() => expect(screen.queryByRole('button', { name: /Waiting for review/ })).toBeNull());
    act(() => eventHandlers.onConnected?.());
    await screen.findByRole('button', { name: /Waiting for review: 2/ });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('opens every pending action in one click, naming its agent, the member and exactly what it does', async () => {
    serve(count(1), QUEUE);
    renderCount(<ReviewQueueCount projectId="p1" size="toolbar" />);
    fireEvent.click(await screen.findByRole('button', { name: /Waiting for review: 1/ }));
    const dialog = await screen.findByRole('dialog');
    const row = await within(dialog).findByRole('listitem', { name: /Deletes install.adoc/ });
    expect(row).toHaveTextContent('Writer for Eddie');
    expect(row).toHaveTextContent('Removes its 3 review comments');
  });

  it('decides a request from the list and says in the dialog what came of it', async () => {
    const decided = { ok: true, status: 200, json: async () => ({ state: 'FAILED', failureReason: 'The text was changed.' }) };
    const empty = { ok: true, status: 200, json: async () => ({ entries: [], total: 0, nextCursor: null }) };
    const fetchMock = serve(count(1), QUEUE, decided, empty);
    renderCount(<ReviewQueueCount projectId="p1" size="toolbar" />);
    fireEvent.click(await screen.findByRole('button', { name: /Waiting for review: 1/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Accept request' }));

    expect(await screen.findByText(/was not made: The text was changed\./)).toBeInTheDocument();
    expect(await screen.findByText('Nothing waits for a decision.')).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain('/projects/p1/pending-actions/a1/approve');
  });

  it('says nothing waits when the queue is empty', async () => {
    serve(count(1), { ok: true, status: 200, json: async () => ({ entries: [], total: 0, nextCursor: null }) });
    renderCount(<ReviewQueueCount projectId="p1" size="compact" />);
    fireEvent.click(await screen.findByRole('button', { name: /Waiting for review: 1/ }));
    expect(await screen.findByText('Nothing waits for a decision.')).toBeInTheDocument();
  });

  it.each([
    ['the server answers an error', FAILED],
    ['the network fails', new Error('offline')],
  ])('says the queue could not be read when %s, not stuck on loading', async (_case, answer) => {
    serve(count(1), answer);
    renderCount(<ReviewQueueCount projectId="p1" size="toolbar" />);
    fireEvent.click(await screen.findByRole('button', { name: /Waiting for review: 1/ }));
    expect(await screen.findByText(/could not read what waits for review/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  });

  it('counts again when a suggestion comes or goes', async () => {
    serve(count(2), count(1));
    renderCount(<ReviewQueueCount projectId="p1" size="toolbar" />);
    await screen.findByRole('button', { name: /Waiting for review: 2/ });
    act(() => eventHandlers.onReviewItemsChanged?.({ type: 'review-items-changed', documentId: 'd1' }));
    await screen.findByRole('button', { name: /Waiting for review: 1/ });
  });
});

function page(suggestions: SuggestionDto[], more: Partial<ReviewQueuePageDto> = {}): Partial<Response> {
  const entries = suggestions.map((suggestion): ReviewQueueEntryDto => ({ kind: 'suggestion', suggestion }));
  const body: ReviewQueuePageDto = { entries, total: entries.length, nextCursor: null, ...more };
  return { ok: true, status: 200, json: async () => body };
}

describe('the project review list', () => {
  const FIRST = suggestionDto({ id: 's1' });
  const SECOND = suggestionDto({ id: 's2', fileId: 'f2', filePath: 'docs/usage.adoc', grantId: 'g2', author: { displayName: 'Editor', kind: 'agent' }, actsFor: 'Vera' });

  async function open(...answers: Array<Partial<Response> | Error>): Promise<jest.Mock> {
    const fetchMock = serve(count(2), ...answers);
    renderCount(<ReviewQueueCount projectId="p1" size="toolbar" />);
    fireEvent.click(await screen.findByRole('button', { name: /Waiting for review: 2/ }));
    return fetchMock;
  }

  it('shows each suggestion with its file and accepts from there, with the notice in the dialog', async () => {
    const accepted = [{ id: 's1', fileId: 'f1', range: 'AAEC', text: 'n', replaced: 'o' }];
    const fetchMock = await open(page([FIRST, SECOND]), { ok: true, status: 200, json: async () => ({ accepted, acceptedFiles: [], outdated: [], skipped: [] }) });
    const dialog = await screen.findByRole('dialog');
    const card = await within(dialog).findByRole('group', { name: 'Suggestion of Writer' });
    expect(card).toHaveTextContent('docs/install.adoc, line 7');
    await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Accept suggestion' })));
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain('/projects/p1/suggestions/accept');
    expect(within(dialog).getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('keeps to one agent or one file, and still offers the others', async () => {
    const fetchMock = await open(page([FIRST, SECOND]), page([SECOND]), page([]));
    await screen.findByRole('group', { name: 'Suggestion of Writer' });
    pickOption(screen.getByRole('combobox', { name: 'Filter by agent' }), 'Editor for Vera');
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Suggestion of Writer' })).toBeNull());
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain('/review-queue?agent=g2');
    pickOption(screen.getByRole('combobox', { name: 'Filter by file' }), 'docs/install.adoc');
    expect(await screen.findByText('Nothing matches these filters.')).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[3]?.[0])).toContain('agent=g2&file=f1');
  });

  it('reads further pages on request and accepts only what it shows', async () => {
    const fetchMock = await open(page([FIRST], { total: 2, nextCursor: 'c1' }), page([SECOND], { total: 2 }), {
      ok: true,
      status: 200,
      json: async () => ({ accepted: [], acceptedFiles: [], outdated: [], skipped: [] }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Show more (1 of 2)' }));
    await screen.findByRole('group', { name: 'Suggestion of Editor' });
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain('cursor=c1');
    expect(screen.queryByRole('button', { name: /Show more/ })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Accept 2' })));
    expect(JSON.parse(fetchMock.mock.calls[3]?.[1].body).items.map((item: { id: string }) => item.id)).toEqual(['s1', 's2']);
  });

  it('follows what others decide, keeping the pages it shows', async () => {
    const third = suggestionDto({ id: 's3', author: { displayName: 'Third', kind: 'agent' } });
    const fetchMock = await open(
      page([FIRST], { total: 3, nextCursor: 'c1' }),
      page([SECOND], { total: 3, nextCursor: 'c2' }),
      page([SECOND], { total: 2, nextCursor: 'c2' }),
      page([third], { total: 2 }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Show more (1 of 3)' }));
    await screen.findByRole('group', { name: 'Suggestion of Editor' });
    act(() => allHandlers.at(-1)?.onConnected?.());
    await screen.findByRole('group', { name: 'Suggestion of Third' });
    expect(screen.queryByRole('group', { name: 'Suggestion of Writer' })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('declines everything of the agent it is filtered to, after showing the complete list', async () => {
    const waiting = {
      agentName: 'Editor',
      userName: 'Vera',
      total: 1,
      data: [{ id: 's2', kind: 'suggestion', updatedAt: SECOND.updatedAt, projectName: 'Book', filePath: 'docs/usage.adoc', line: 2, operation: 'REPLACE', before: 'a', after: 'b' }],
    };
    const fetchMock = await open(
      page([FIRST, SECOND]),
      page([SECOND]),
      { ok: true, status: 200, json: async () => waiting },
      { ok: true, status: 200, json: async () => ({ suggestions: 1, pendingActions: 0 }) },
      page([]),
    );
    await screen.findByRole('group', { name: 'Suggestion of Writer' });
    expect(screen.queryByRole('button', { name: /Decline all of this agent/ })).toBeNull();
    pickOption(screen.getByRole('combobox', { name: 'Filter by agent' }), 'Editor for Vera');
    fireEvent.click(await screen.findByRole('button', { name: /Decline all of this agent/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Decline 1' }));
    expect(await screen.findByText('Nothing matches these filters.')).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[3]?.[0])).toContain('/auth/me/agents/g2/waiting?projectId=p1');
    expect(JSON.parse(fetchMock.mock.calls[4]?.[1].body)).toEqual({ items: [{ id: 's2', kind: 'suggestion', updatedAt: SECOND.updatedAt }], projectId: 'p1' });
  });

  it('offers filtering to an agent that only asks for approvals', async () => {
    const { entries } = await (QUEUE.json?.() ?? { entries: [] });
    await open({ ok: true, status: 200, json: async () => ({ entries, total: 2, nextCursor: null }) });
    await screen.findByRole('listitem', { name: /Deletes install.adoc/ });
    pickOption(screen.getByRole('combobox', { name: 'Filter by agent' }), 'Writer for Eddie');
  });

  it('offers no filters for a single item', async () => {
    await open(page([FIRST]));
    await screen.findByRole('group', { name: 'Suggestion of Writer' });
    expect(screen.queryByRole('combobox', { name: 'Filter by agent' })).toBeNull();
  });

  it('says so when a further page cannot be read', async () => {
    await open(page([FIRST], { total: 2, nextCursor: 'c1' }), new Error('offline'));
    fireEvent.click(await screen.findByRole('button', { name: 'Show more (1 of 2)' }));
    expect(await screen.findByText(/could not read what waits for review/i)).toBeInTheDocument();
  });
});
