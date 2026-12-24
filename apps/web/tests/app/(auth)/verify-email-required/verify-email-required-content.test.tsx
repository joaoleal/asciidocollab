import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VerifyEmailRequiredContent } from '@/app/(auth)/verify-email-required/verify-email-required-content';
import { adminApi } from '@/lib/api';
import { navigateTo } from '@/lib/navigate';

jest.mock('@/lib/api', () => ({
  adminApi: {
    resendVerification: jest.fn(),
  },
}));
jest.mock('@/lib/navigate', () => ({ navigateTo: jest.fn() }));

const resendVerification = jest.mocked(adminApi.resendVerification);

describe('VerifyEmailRequiredContent', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('renders the verify-your-email card with a resend button', () => {
    render(<VerifyEmailRequiredContent agentAuthorization={null} />);
    expect(screen.getByRole('heading', { name: /verify your email/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /resend verification email/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /continue to the agent/i })).not.toBeInTheDocument();
  });

  test('shows a success message after a successful resend', async () => {
    resendVerification.mockResolvedValue(undefined);
    render(<VerifyEmailRequiredContent agentAuthorization={null} />);
    fireEvent.click(screen.getByRole('button', { name: /resend verification email/i }));
    await waitFor(() => expect(screen.getByText(/verification email sent/i)).toBeInTheDocument());
  });

  test('shows a failure message when resend rejects', async () => {
    resendVerification.mockRejectedValue(new Error('boom'));
    render(<VerifyEmailRequiredContent agentAuthorization={null} />);
    fireEvent.click(screen.getByRole('button', { name: /resend verification email/i }));
    await waitFor(() => expect(screen.getByText(/failed to resend/i)).toBeInTheDocument());
  });

  test('says an agent is waiting for the confirmation and continues to its request', () => {
    const request = '/oauth/authorize?client_id=ac_1&response_type=code';
    render(<VerifyEmailRequiredContent agentAuthorization={request} />);
    expect(screen.getByText(/an agent asked to work in your projects/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /continue to the agent/i }));
    expect(navigateTo).toHaveBeenCalledWith(request);
  });
});
