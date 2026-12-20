import { render, screen } from '@testing-library/react';
import { redirect } from 'next/navigation';
import { getSession } from '@/lib/auth';
import AgentConsentPage from '@/app/agent-consent/page';
import DevicePage from '@/app/device/page';

jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => {
    throw new Error('redirected');
  }),
}));
jest.mock('@/lib/auth', () => ({ getSession: jest.fn() }));
jest.mock('@/components/agents/consent-form', () => ({
  ConsentForm: ({ requestId }: { requestId: string }) => <p>consent form for {requestId}</p>,
}));
jest.mock('@/components/agents/device-code-entry', () => ({
  DeviceCodeEntry: ({ initialCode }: { initialCode: string }) => <p>device entry with {initialCode || 'no code'}</p>,
}));
jest.mock('@/components/logo', () => ({ Logo: () => <span>logo</span> }));

const signedIn = jest.mocked(getSession);

beforeEach(() => {
  jest.clearAllMocks();
});

describe('the agent consent page', () => {
  it('sends a signed-out visitor to sign in and back to the same request', async () => {
    signedIn.mockResolvedValue(null);
    await expect(AgentConsentPage({ searchParams: Promise.resolve({ requestId: 'a b' }) })).rejects.toThrow('redirected');
    expect(redirect).toHaveBeenCalledWith(`/login?redirect=${encodeURIComponent('/agent-consent?requestId=a%20b')}`);
  });

  it('shows the consent form for the request', async () => {
    signedIn.mockResolvedValue({ userId: 'u1' });
    render(await AgentConsentPage({ searchParams: Promise.resolve({ requestId: 'req-1' }) }));
    expect(screen.getByText('consent form for req-1')).toBeInTheDocument();
  });

  it('says a request is needed when none is given', async () => {
    signedIn.mockResolvedValue({ userId: 'u1' });
    render(await AgentConsentPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole('alert')).toHaveTextContent('needs a consent request');
  });
});

describe('the device page', () => {
  it('sends a signed-out visitor to sign in and back with the code', async () => {
    signedIn.mockResolvedValue(null);
    await expect(DevicePage({ searchParams: Promise.resolve({ user_code: 'WDJB-MJHT' }) })).rejects.toThrow('redirected');
    expect(redirect).toHaveBeenCalledWith(`/login?redirect=${encodeURIComponent('/device?user_code=WDJB-MJHT')}`);
  });

  it('shows the code entry, prefilled from the link', async () => {
    signedIn.mockResolvedValue({ userId: 'u1' });
    render(await DevicePage({ searchParams: Promise.resolve({ user_code: 'WDJB-MJHT' }) }));
    expect(screen.getByText('device entry with WDJB-MJHT')).toBeInTheDocument();
  });
});
