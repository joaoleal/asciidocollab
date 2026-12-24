import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import AgentRequestPage from '@/app/agent-request/page';

jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => {
    throw new Error('redirected');
  }),
}));
jest.mock('next/headers', () => ({ cookies: async () => ({ getAll: () => [{ name: 'sessionId', value: 's1' }] }) }));
jest.mock('@/components/agents/agent-request', () => ({
  AgentRequest: ({ clientId }: { clientId: string }) => <p>request for {clientId}</p>,
}));
jest.mock('@/components/logo', () => ({ Logo: () => <span>logo</span> }));

const TOOL = 'https://tool.example.org/id.json';
const BACK = `/agent-request?client_id=${encodeURIComponent(TOOL)}`;
const fetchMock = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  globalThis.fetch = fetchMock;
});

describe('the agent request page', () => {
  it.each([
    ['a signed-out visitor to sign in', { ok: true, json: async () => ({ authenticated: false }) }, '/login'],
    ['a visitor to sign in when the API refuses', { ok: false, status: 500 }, '/login'],
    ['someone with an unconfirmed address to confirm it', { ok: true, json: async () => ({ authenticated: true, emailVerified: false }) }, '/verify-email-required'],
  ])('sends %s and back to the same program', async (_case, answer, page) => {
    fetchMock.mockResolvedValue(answer);
    await expect(AgentRequestPage({ searchParams: Promise.resolve({ client_id: TOOL }) })).rejects.toThrow('redirected');
    expect(redirect).toHaveBeenCalledWith(`${page}?redirect=${encodeURIComponent(BACK)}`);
  });

  it('shows the program asked about', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ authenticated: true, emailVerified: true }) });
    render(await AgentRequestPage({ searchParams: Promise.resolve({ client_id: TOOL }) }));
    expect(screen.getByText(`request for ${TOOL}`)).toBeInTheDocument();
  });

  it.each([[undefined], [''], [[TOOL, 'other']]])('says a program is needed for %j', async (given) => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ authenticated: true, emailVerified: true }) });
    render(await AgentRequestPage({ searchParams: Promise.resolve({ client_id: given }) }));
    expect(screen.getByRole('alert')).toHaveTextContent('needs a program');
  });
});
