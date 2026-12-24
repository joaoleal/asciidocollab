import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConnectAssistant } from '@/components/agents/connect-assistant';

const CLAUDE = { clientId: 'https://claude.ai/oauth/claude-code-client-metadata', name: 'Claude Code', identity: 'verified' };
const COPILOT = { clientId: 'https://github.com/copilot/cli/client-metadata.json', name: 'GitHub Copilot CLI', identity: 'verified' };
const COPILOT_FIXED = { clientId: 'asciidocollab-copilot-cli', name: 'GitHub Copilot CLI (fixed ID)', identity: 'claimed' };
const CURSOR = { clientId: 'asciidocollab-cursor', name: 'Cursor', identity: 'claimed' };
const OWN = { clientId: 'ac_123', name: 'House writer', identity: 'claimed' };
const ALL = [CLAUDE, CURSOR, COPILOT, COPILOT_FIXED, OWN];

/**
 * Has the server answer the page's one request.
 *
 * @param change - What differs from agents on, a public address and every program approved.
 * @returns The fetch mock.
 */
function serve(change: Record<string, unknown> = {}): jest.Mock {
  const body = { enabled: true, serverUrl: 'https://docs.example.com/mcp', clients: ALL, ...change };
  const fetchMock = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body });
  globalThis.fetch = fetchMock;
  return fetchMock;
}

/**
 * Presses a program and returns its instructions.
 *
 * @param name - The program's name, as listed.
 * @returns The queries of the instructions.
 */
async function choose(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }));
  return within(screen.getByRole('region', { name: 'Instructions' }));
}

describe('ConnectAssistant', () => {
  it('lists the approved programs and shows the exact settings of the one chosen, copied as shown', async () => {
    const fetchMock = serve();
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<ConnectAssistant />);
    const instructions = await choose('Claude Code');
    expect(String(fetchMock.mock.calls[0][0])).toContain('/auth/me/agents/connect');
    const command = 'claude mcp add --transport http asciidocollab https://docs.example.com/mcp';
    expect(instructions.getByText(command)).toBeInTheDocument();
    fireEvent.click(instructions.getAllByRole('button', { name: 'Copy command' })[0]);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(command));
    expect(await instructions.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Claude Code' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('says when copying failed', async () => {
    serve();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: jest.fn().mockRejectedValue(new Error('denied')) }, configurable: true });
    render(<ConnectAssistant />);
    const instructions = await choose('Cursor');
    fireEvent.click(instructions.getByRole('button', { name: 'Copy settings' }));
    expect(await instructions.findByRole('button', { name: 'Copying failed, try again' })).toBeInTheDocument();
  });

  it('names the settings file and says to keep what is in it', async () => {
    serve();
    render(<ConnectAssistant />);
    const instructions = await choose('Cursor');
    expect(instructions.getByText('~/.cursor/mcp.json')).toBeInTheDocument();
    expect(instructions.getByText(/"CLIENT_ID": "asciidocollab-cursor"/)).toBeInTheDocument();
    expect(instructions.getByText(/keep what is in it/)).toBeInTheDocument();
  });

  it('finds a program by part of its name', async () => {
    serve();
    render(<ConnectAssistant />);
    fireEvent.change(await screen.findByLabelText('Search programs'), { target: { value: 'curs' } });
    expect(screen.getByRole('button', { name: 'Cursor' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Claude Code' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search programs'), { target: { value: 'nothing like it' } });
    expect(screen.getByText('No program matches.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Another assistant' })).toBeInTheDocument();
  });

  it('shows a second way in inside the same guide, not as another program', async () => {
    serve();
    render(<ConnectAssistant />);
    const instructions = await choose('GitHub Copilot CLI');
    expect(screen.queryByRole('button', { name: /fixed ID/ })).not.toBeInTheDocument();
    expect(instructions.getByText(/If signing in does not work/)).toBeInTheDocument();
    expect(instructions.getByText(/"oauthClientId": "asciidocollab-copilot-cli"/)).toBeInTheDocument();
  });

  it('offers no second way in that is not approved', async () => {
    serve({ clients: [COPILOT] });
    render(<ConnectAssistant />);
    const instructions = await choose('GitHub Copilot CLI');
    expect(instructions.queryByText(/If signing in does not work/)).not.toBeInTheDocument();
  });

  it('lists the second way in by itself while the first is not approved', async () => {
    serve({ clients: [COPILOT_FIXED] });
    render(<ConnectAssistant />);
    const instructions = await choose('GitHub Copilot CLI (fixed ID)');
    expect(instructions.getByText('~/.copilot/mcp-config.json')).toBeInTheDocument();
  });

  it('gives an approved program without a guide the address and its client ID', async () => {
    serve();
    render(<ConnectAssistant />);
    const instructions = await choose('House writer ac_123');
    expect(instructions.getByText('https://docs.example.com/mcp')).toBeInTheDocument();
    expect(instructions.getByText('ac_123')).toBeInTheDocument();
  });

  it('gives another assistant the bare address and says it needs approval', async () => {
    serve();
    render(<ConnectAssistant />);
    const instructions = await choose('Another assistant');
    expect(instructions.getByText('https://docs.example.com/mcp')).toBeInTheDocument();
    expect(instructions.getByText(/An administrator must approve/)).toBeInTheDocument();
    expect(instructions.queryByText(/works only for a program on the computer/)).not.toBeInTheDocument();
  });

  it('says a local address works only on the server’s own computer', async () => {
    serve({ serverUrl: 'http://localhost:3000/mcp' });
    render(<ConnectAssistant />);
    const instructions = await choose('Claude Code');
    expect(instructions.getByText(/works only for a program on the computer this server runs on/)).toBeInTheDocument();
  });

  it('says agents are off, and shows no program', async () => {
    serve({ enabled: false });
    render(<ConnectAssistant />);
    expect(await screen.findByText(/turned off on this server/)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Programs' })).not.toBeInTheDocument();
  });

  it('says none is approved, and still offers the address', async () => {
    serve({ clients: [] });
    render(<ConnectAssistant />);
    expect(await screen.findByText(/No program is approved yet/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Another assistant' })).toBeInTheDocument();
  });

  it('shows the server’s error, not a stuck loading line', async () => {
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: { code: 'INTERNAL_ERROR', message: 'boom' } }) });
    render(<ConnectAssistant />);
    expect(screen.getByText('Loading the programs…')).toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the programs: boom');
    expect(screen.queryByText('Loading the programs…')).not.toBeInTheDocument();
  });

  it('shows an error when the network fails', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new Error('offline'));
    render(<ConnectAssistant />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the programs: offline');
    expect(screen.queryByText('Loading the programs…')).not.toBeInTheDocument();
  });
});
