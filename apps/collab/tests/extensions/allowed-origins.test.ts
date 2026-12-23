import { resolveAllowedOrigins } from '../../src/extensions/allowed-origins';

describe('resolveAllowedOrigins', () => {
  it('uses the configured list, trimmed, instead of the site address', () => {
    expect(resolveAllowedOrigins(' https://a.example , https://b.example,', 'https://docs.example.com')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });

  it.each(['', '  ', ','])('accepts the site address alone when the list is %j', (configured) => {
    expect(resolveAllowedOrigins(configured, 'https://docs.example.com')).toEqual(['https://docs.example.com']);
  });

  it.each([
    ['https://docs.example.com/', 'https://docs.example.com'],
    ['https://docs.example.com:443/app', 'https://docs.example.com'],
    ['http://192.168.1.20:8080', 'http://192.168.1.20:8080'],
  ])('reduces the site address %s to the origin a browser sends', (siteUrl, origin) => {
    expect(resolveAllowedOrigins('', siteUrl)).toEqual([origin]);
  });

  it('allows any origin when neither is set', () => {
    expect(resolveAllowedOrigins('', '')).toEqual([]);
  });

  it.each(['docs.example.com', 'localhost:3000', 'ftp://docs.example.com'])(
    'refuses the site address %s rather than leaving the check off',
    (siteUrl) => {
      expect(() => resolveAllowedOrigins('', siteUrl)).toThrow('ASCIIDOCOLLAB_API_FRONTEND_URL');
    },
  );
});
