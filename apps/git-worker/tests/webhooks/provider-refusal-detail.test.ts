import { PROVIDER_REFUSAL_DETAIL_MAX_LENGTH, providerRefusalDetail } from '../../src/webhooks/provider-refusal-detail.js';

describe('providerRefusalDetail', () => {
  it.each([
    ['Bitbucket Cloud', { type: 'error', error: { message: 'Not an allowed webhook destination: URL resolution failed' } }, 'Not an allowed webhook destination: URL resolution failed'],
    ['Bitbucket Data Center', { errors: [{ context: null, message: 'You are not permitted to access this resource', exceptionName: 'x' }] }, 'You are not permitted to access this resource'],
    ['GitHub', { message: 'Validation Failed', errors: [{ message: 'Hook already exists on this repository' }] }, 'Validation Failed; Hook already exists on this repository'],
    ['GitLab, a sentence', { message: '403 Forbidden' }, '403 Forbidden'],
    ['GitLab, field errors', { message: { url: ['is blocked', 'is invalid'] } }, 'url is blocked; url is invalid'],
    ['GitLab, an OAuth error', { error: 'insufficient_scope', error_description: 'Needs api.' }, 'insufficient_scope; Needs api.'],
    ['a plain text answer', 'Service Unavailable', 'Service Unavailable'],
  ])("reads %s's explanation", (_provider, body, expected) => {
    expect(providerRefusalDetail(body, [])).toBe(expected);
  });

  it.each([[null], [undefined], [{}], [{ message: '   ' }], [[1, 2]], [42]])('finds nothing in %p', (body) => {
    expect(providerRefusalDetail(body, [])).toBeUndefined();
  });

  it('turns control characters into spaces, so a log line or the page cannot be forged', () => {
    expect(providerRefusalDetail({ message: 'line one\r\nINFO forged\u001B[31m red\u202E' }, [])).toBe('line one INFO forged [31m red');
  });

  it('redacts every secret it is given, wherever it appears', () => {
    expect(providerRefusalDetail({ message: 'token abcdef123 and abcdef123 again' }, ['abcdef123'])).toBe(
      'token [redacted] and [redacted] again',
    );
  });

  it('leaves a value too short to be a secret alone rather than blank ordinary words', () => {
    expect(providerRefusalDetail({ message: 'an error' }, ['an', ''])).toBe('an error');
  });

  it('bounds a long explanation and marks the cut', () => {
    const detail = providerRefusalDetail({ message: 'x'.repeat(1000) }, []);
    expect(detail).toHaveLength(PROVIDER_REFUSAL_DETAIL_MAX_LENGTH);
    expect(detail?.endsWith('…')).toBe(true);
  });

  it('says a repeated explanation once', () => {
    expect(providerRefusalDetail({ message: 'Forbidden', errors: ['Forbidden'] }, [])).toBe('Forbidden');
  });
});
