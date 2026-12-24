import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import AgentConsentPage from '@/app/agent-consent/page';

jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => {
    throw new Error('redirected');
  }),
}));
jest.mock('next/headers', () => ({ cookies: async () => ({ getAll: () => [{ name: 'sessionId', value: 's1' }] }) }));
jest.mock('@/components/agents/consent-form', () => ({
  ConsentForm: ({ requestId }: { requestId: string }) => <p>consent form for {requestId}</p>,
}));
jest.mock('@/components/logo', () => ({ Logo: () => <span>logo</span> }));

const SIGNED_OUT = { authenticated: false };
const UNVERIFIED = { authenticated: true, emailVerified: false, isAdmin: false };
const VERIFIED = { authenticated: true, emailVerified: true, isAdmin: false };
const fetchMock = jest.fn();

/** Has the API say how far the visitor has signed in. */
function visitorIs(status: unknown): void {
  fetchMock.mockResolvedValue({ ok: true, json: async () => status });
}

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockReset();
  globalThis.fetch = fetchMock;
});

describe.each([
  ['the API refuses', () => fetchMock.mockResolvedValue({ ok: false, status: 500 })],
  ['the API cannot be reached', () => fetchMock.mockRejectedValue(new Error('network down'))],
])('when %s', (_case, fail) => {
  it('asks the visitor to sign in', async () => {
    fail();
    await expect(AgentConsentPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('redirected');
    expect(redirect).toHaveBeenCalledWith(`/login?redirect=${encodeURIComponent('/agent-consent')}`);
  });
});

it('asks about the session of the browser', async () => {
  visitorIs(VERIFIED);
  await AgentConsentPage({ searchParams: Promise.resolve({}) });
  expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/auth/session-status'), { headers: { Cookie: 'sessionId=s1' }, cache: 'no-store' });
});

describe('the agent consent page', () => {
  it('sends a signed-out visitor to sign in and back to the same request', async () => {
    visitorIs(SIGNED_OUT);
    await expect(AgentConsentPage({ searchParams: Promise.resolve({ requestId: 'a b' }) })).rejects.toThrow('redirected');
    expect(redirect).toHaveBeenCalledWith(`/login?redirect=${encodeURIComponent('/agent-consent?requestId=a%20b')}`);
  });

  it('sends someone who has yet to confirm their email address to do so and back, not to sign in again', async () => {
    visitorIs(UNVERIFIED);
    await expect(AgentConsentPage({ searchParams: Promise.resolve({ requestId: 'req-1' }) })).rejects.toThrow('redirected');
    expect(redirect).toHaveBeenCalledWith(`/verify-email-required?redirect=${encodeURIComponent('/agent-consent?requestId=req-1')}`);
  });

  it('shows the consent form for the request', async () => {
    visitorIs(VERIFIED);
    render(await AgentConsentPage({ searchParams: Promise.resolve({ requestId: 'req-1' }) }));
    expect(screen.getByText('consent form for req-1')).toBeInTheDocument();
  });

  it('says a request is needed when none is given', async () => {
    visitorIs(VERIFIED);
    render(await AgentConsentPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole('alert')).toHaveTextContent('needs a consent request');
  });
});
