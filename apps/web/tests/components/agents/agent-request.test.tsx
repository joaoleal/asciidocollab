import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentRequest } from '@/components/agents/agent-request';

const TOOL = 'https://tool.example.org/id.json';

/**
 * Answers a JSON body with a status.
 *
 * @param body - The JSON body.
 * @param status - The HTTP status.
 * @returns The fake response.
 */
function json(body: unknown, status = 200): Partial<Response> {
  return { ok: status < 400, status, json: async () => body };
}

/**
 * The program at one standing, as the server answers it.
 *
 * @param status - Where it stands.
 * @returns The answer.
 */
function standing(status: string): Partial<Response> {
  return json({ data: { clientId: TOOL, host: 'tool.example.org', name: null, status } });
}

describe('AgentRequest', () => {
  it('names the address, asks nobody by itself, and asks once the button is pressed', async () => {
    const fetchMock = jest.fn().mockResolvedValueOnce(standing('unknown')).mockResolvedValueOnce(standing('waiting'));
    globalThis.fetch = fetchMock;
    render(<AgentRequest clientId={TOOL} />);
    expect(await screen.findByText('This program is not allowed yet')).toBeInTheDocument();
    expect(screen.getByText(TOOL)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new URL(fetchMock.mock.calls[0][0], 'http://localhost').searchParams.get('clientId')).toBe(TOOL);

    fireEvent.click(screen.getByRole('button', { name: 'Ask an administrator' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Your request is waiting for an administrator. Start the connection again from the program once it is approved.',
      ),
    );
    expect(fetchMock.mock.calls[1][1].method).toBe('POST');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ clientId: TOOL });
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    ['waiting', 'An administrator has not decided about this program yet'],
    ['suspended', 'An administrator has suspended it'],
    ['removed', 'An administrator has removed it'],
    ['approved', 'Start the connection again'],
  ])('explains a program that is %s, with nothing to press', async (status, text) => {
    globalThis.fetch = jest.fn().mockResolvedValue(standing(status));
    render(<AgentRequest clientId={TOOL} />);
    expect(await screen.findByRole('status')).toHaveTextContent(text);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    ['the server answers an error', async () => json({ error: { code: 'invalid_request', message: 'Not a program address' } }, 400), 'Not a program address'],
    [
      'the network fails',
      async () => {
        throw new Error('offline');
      },
      'offline',
    ],
  ])('shows an error, not a stuck loading line, when %s', async (_case, answer, reason) => {
    globalThis.fetch = jest.fn().mockImplementation(answer);
    render(<AgentRequest clientId={TOOL} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(`Could not look up this program: ${reason}`);
    expect(screen.queryByText('Looking up the program…')).not.toBeInTheDocument();
  });

  it.each([
    ['is refused', async () => json({ error: { code: 'agent_requests_full', message: 'Too many programs are waiting' } }, 429), 'Too many programs are waiting'],
    [
      'fails on the network',
      async () => {
        throw new Error('offline');
      },
      'offline',
    ],
  ])('keeps the button when asking %s', async (_case, answer, reason) => {
    globalThis.fetch = jest.fn().mockResolvedValueOnce(standing('unknown')).mockImplementationOnce(answer);
    render(<AgentRequest clientId={TOOL} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask an administrator' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(`Could not ask an administrator: ${reason}`);
    expect(screen.getByRole('button', { name: 'Ask an administrator' })).toBeInTheDocument();
  });
});
