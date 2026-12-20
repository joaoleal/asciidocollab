import { isAgentAuthorizationPath, isInternalPath } from '@/lib/redirect';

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
