import { isAgentAuthorizationPath, isAgentRequestPath, isInternalPath } from '@/lib/redirect';

describe('isInternalPath', () => {
  test("'/' is internal", () => {
    expect(isInternalPath('/')).toBe(true);
  });

  test("'/dashboard' is internal", () => {
    expect(isInternalPath('/dashboard')).toBe(true);
  });

  test("'/dashboard/projects/new' is internal", () => {
    expect(isInternalPath('/dashboard/projects/new')).toBe(true);
  });

  test("'https://evil.com' is not internal", () => {
    expect(isInternalPath('https://evil.com')).toBe(false);
  });

  test("'//evil.com' is not internal (protocol-relative)", () => {
    expect(isInternalPath('//evil.com')).toBe(false);
  });

  test('a path a browser reads as another host is not internal', () => {
    // Browsers treat a backslash like a slash, and drop tabs and line breaks from an address.
    for (const path of [String.raw`/\evil.com`, String.raw`/\/evil.com`, String.raw`\\evil.com`, '/\t/evil.com', '/\n/evil.com', '/\r\\evil.com', '/..//evil.com', '/.//evil.com']) {
      expect(isInternalPath(path)).toBe(false);
    }
  });

  test('a path holding a backslash or a control character anywhere is not internal', () => {
    for (const path of [String.raw`/dashboard\x`, '/dash\u0000board', '/dashboard?x=\u007F', '/a\u0085b']) expect(isInternalPath(path)).toBe(false);
  });

  test('a path with a query and a fragment is internal, encoded characters included', () => {
    expect(isInternalPath('/oauth/authorize?redirect_uri=https%3A%2F%2Fa.example%2Fcb&state=%5C#x')).toBe(true);
    expect(isInternalPath('/dashboard?next=//elsewhere')).toBe(true);
  });

  test("empty string is not internal", () => {
    expect(isInternalPath('')).toBe(false);
  });

  test("'relative' without leading slash is not internal", () => {
    expect(isInternalPath('relative')).toBe(false);
  });
});

describe('isAgentAuthorizationPath', () => {
  test('accepts the authorization endpoint with its query', () => {
    expect(isAgentAuthorizationPath('/oauth/authorize?client_id=a&state=b')).toBe(true);
    expect(isAgentAuthorizationPath('/oauth/authorize')).toBe(true);
  });

  test('refuses other API paths, look-alikes and outside URLs', () => {
    expect(isAgentAuthorizationPath('/oauth/token')).toBe(false);
    expect(isAgentAuthorizationPath('/oauth/authorize/decision')).toBe(false);
    expect(isAgentAuthorizationPath('/oauth/authorizex?x=1')).toBe(false);
    expect(isAgentAuthorizationPath('//evil.example/oauth/authorize')).toBe(false);
    expect(isAgentAuthorizationPath('https://evil.example/oauth/authorize')).toBe(false);
  });
});

describe('isAgentRequestPath', () => {
  test.each(['/oauth/authorize?client_id=a', '/agent-consent?requestId=r1', '/agent-consent', '/agent-request?client_id=https%3A%2F%2Ftool.example.org%2Fid.json'])(
    'accepts %s',
    (path) => {
      expect(isAgentRequestPath(path)).toBe(true);
    },
  );

  test.each(['/dashboard', '/device', '/agent-consents', '/agent-request/x', '//evil.example/agent-request', '/agent-consent/x', '/agent-consent/../dashboard', '//evil.example/agent-consent', 'https://evil.example/agent-consent', String.raw`/\evil.example/agent-consent`])(
    'refuses %s',
    (path) => {
      expect(isAgentRequestPath(path)).toBe(false);
    },
  );
});
