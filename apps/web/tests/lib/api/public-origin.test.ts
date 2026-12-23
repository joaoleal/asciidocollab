import { resolveApiOrigin, resolveCollabUrl, SAME_ORIGIN } from '@/lib/api/public-origin';

const HTTPS_PAGE = { origin: 'https://docs.example.com', protocol: 'https:', host: 'docs.example.com' };
const HTTP_PAGE_WITH_PORT = { origin: 'http://192.168.1.20:8080', protocol: 'http:', host: '192.168.1.20:8080' };

describe('resolveApiOrigin', () => {
  test('keeps an explicitly configured URL, whatever page is open', () => {
    expect(resolveApiOrigin('https://api.example.test', HTTPS_PAGE)).toBe('https://api.example.test');
  });

  test.each([
    [HTTPS_PAGE, 'https://docs.example.com'],
    [HTTP_PAGE_WITH_PORT, 'http://192.168.1.20:8080'],
  ])('uses the origin of the open page when configured as same-origin', (page, expected) => {
    expect(resolveApiOrigin(SAME_ORIGIN, page)).toBe(expected);
  });

  test('falls back to the development API when same-origin has no page to read, as on the server', () => {
    expect(resolveApiOrigin(SAME_ORIGIN, undefined)).toBe('http://localhost:4000');
  });

  test('falls back to the development API when nothing is configured, even with a page open', () => {
    expect(resolveApiOrigin(undefined, HTTPS_PAGE)).toBe('http://localhost:4000');
  });
});

describe('resolveCollabUrl', () => {
  test('keeps an explicitly configured URL, whatever page is open', () => {
    expect(resolveCollabUrl('wss://collab.example.test', HTTPS_PAGE)).toBe('wss://collab.example.test');
  });

  test('uses a secure socket on the host of an https page', () => {
    expect(resolveCollabUrl(SAME_ORIGIN, HTTPS_PAGE)).toBe('wss://docs.example.com/collab');
  });

  test('uses a plain socket on the host and port of an http page', () => {
    expect(resolveCollabUrl(SAME_ORIGIN, HTTP_PAGE_WITH_PORT)).toBe('ws://192.168.1.20:8080/collab');
  });

  test('falls back to the development server when same-origin has no page to read', () => {
    expect(resolveCollabUrl(SAME_ORIGIN, undefined)).toBe('ws://localhost:4002');
  });

  test('falls back to the development server when nothing is configured', () => {
    expect(resolveCollabUrl(undefined, HTTPS_PAGE)).toBe('ws://localhost:4002');
  });
});
