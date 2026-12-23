// VerifyEmailRequiredPage server-component tests.

jest.mock('@/app/(auth)/verify-email-required/verify-email-required-content', () => ({
  VerifyEmailRequiredContent: ({ agentAuthorization }: { agentAuthorization: string | null }) => (
    <div data-testid="content">{agentAuthorization}</div>
  ),
}));

const { default: VerifyEmailRequiredPage } = require('@/app/(auth)/verify-email-required/page');

describe('VerifyEmailRequiredPage', () => {
  test('keeps an agent authorization request to continue to', async () => {
    const request = '/oauth/authorize?client_id=ac_1&response_type=code';
    const element = await VerifyEmailRequiredPage({ searchParams: Promise.resolve({ redirect: request }) });
    expect(element.props.agentAuthorization).toBe(request);
  });

  test('keeps a page where an agent is decided about', async () => {
    for (const redirect of ['/agent-consent?requestId=r1', '/device?user_code=WDJB-MJHT']) {
      const element = await VerifyEmailRequiredPage({ searchParams: Promise.resolve({ redirect }) });
      expect(element.props.agentAuthorization).toBe(redirect);
    }
  });

  test('keeps nothing to continue to when none was given', async () => {
    const element = await VerifyEmailRequiredPage({ searchParams: Promise.resolve({}) });
    expect(element.props.agentAuthorization).toBeNull();
  });

  test('keeps no other address to continue to, inside the app or out of it', async () => {
    for (const redirect of ['/dashboard', 'https://elsewhere.example/oauth/authorize', '//elsewhere.example/oauth/authorize']) {
      const element = await VerifyEmailRequiredPage({ searchParams: Promise.resolve({ redirect }) });
      expect(element.props.agentAuthorization).toBeNull();
    }
  });
});
