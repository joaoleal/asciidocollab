import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReviewQueueCountDto, ReviewQueuePageDto } from '@asciidocollab/shared';
import { ReviewQueueCount } from '@/components/agents/review-queue-count';
import type { ProjectEventHandlers } from '@/hooks/use-file-tree-events';

let eventHandlers: ProjectEventHandlers = {};
jest.mock('@/hooks/use-file-tree-events', () => ({
  useFileTreeEvents: (_projectId: string, handlers: ProjectEventHandlers) => {
    eventHandlers = handlers;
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
        agent: { displayName: 'Writer', kind: 'agent' },
        actsFor: 'Eddie',
        decidedBy: null,
        failureReason: null,
        createdAt: '2026-12-20T12:00:00.000Z',
        expiresAt: '2026-12-21T12:00:00.000Z',
      },
    },
  ],
  total: 1,
  nextCursor: null,
};
const QUEUE: Partial<Response> = { ok: true, status: 200, json: async () => PAGE };
const FAILED: Partial<Response> = { ok: false, status: 500, json: async () => ({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }) };

describe('ReviewQueueCount', () => {
  it('shows how many items wait for a decision, zero included, in its accessible name too', async () => {
    const fetchMock = serve(count(0));
    render(<ReviewQueueCount projectId="p1" size="toolbar" />);
    const button = await screen.findByRole('button', { name: /Waiting for review: 0/ });
    expect(button).toHaveTextContent('0');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/projects/p1/review-queue/count');
  });

  it('says the count is unknown when the server answers an error, not stuck on loading', async () => {
    serve(FAILED);
    render(<ReviewQueueCount projectId="p1" size="toolbar" />);
    expect(await screen.findByRole('button', { name: /Waiting for review: unknown/ })).toBeInTheDocument();
  });

  it('says the count is unknown when the network fails, not stuck on loading', async () => {
    serve(new Error('offline'));
    render(<ReviewQueueCount projectId="p1" size="toolbar" />);
    expect(await screen.findByRole('button', { name: /Waiting for review: unknown/ })).toBeInTheDocument();
  });

  it('counts again when agent work or the policy changes, and after a reconnect', async () => {
    const fetchMock = serve(count(0), count(1), count(0), count(2));
    render(<ReviewQueueCount projectId="p1" size="toolbar" />);
    await screen.findByRole('button', { name: /Waiting for review: 0/ });
    act(() => eventHandlers.onAgentWorkChanged?.());
    await screen.findByRole('button', { name: /Waiting for review: 1/ });
    act(() => eventHandlers.onAgentPolicyChanged?.());
    await screen.findByRole('button', { name: /Waiting for review: 0/ });
    act(() => eventHandlers.onConnected?.());
    await screen.findByRole('button', { name: /Waiting for review: 2/ });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('opens every pending action in one click, naming its agent, the member and exactly what it does', async () => {
    serve(count(1), QUEUE);
    render(<ReviewQueueCount projectId="p1" size="toolbar" />);
    fireEvent.click(await screen.findByRole('button', { name: /Waiting for review: 1/ }));
    const dialog = await screen.findByRole('dialog');
    const row = await within(dialog).findByRole('listitem', { name: /Deletes install.adoc/ });
    expect(row).toHaveTextContent('Writer for Eddie');
    expect(row).toHaveTextContent('Removes its 3 review comments');
  });

  it('says nothing waits when the queue is empty', async () => {
    serve(count(0), { ok: true, status: 200, json: async () => ({ entries: [], total: 0, nextCursor: null }) });
    render(<ReviewQueueCount projectId="p1" size="compact" />);
    fireEvent.click(await screen.findByRole('button', { name: /Waiting for review: 0/ }));
    expect(await screen.findByText('Nothing waits for a decision.')).toBeInTheDocument();
  });

  it.each([
    ['the server answers an error', FAILED],
    ['the network fails', new Error('offline')],
  ])('says the queue could not be read when %s, not stuck on loading', async (_case, answer) => {
    serve(count(1), answer);
    render(<ReviewQueueCount projectId="p1" size="toolbar" />);
    fireEvent.click(await screen.findByRole('button', { name: /Waiting for review: 1/ }));
    expect(await screen.findByText(/could not read what waits for review/i)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
  });
});
