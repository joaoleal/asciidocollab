import { PROVIDER_REFUSAL_DETAIL_MAX_LENGTH, providerRefusalDetail } from '../../src/webhooks/provider-refusal-detail.js';

describe('providerRefusalDetail', () => {
  it.each([
    [
      'Bitbucket Cloud, field errors under a generic message',
      { type: 'error', error: { message: 'Bad request', fields: { url: ['Not an allowed webhook destination: not a publicly routable URL'] } } },
      'url: Not an allowed webhook destination: not a publicly routable URL',
    ],
    [
      'Bitbucket Cloud, errors on several fields',
      { type: 'error', error: { message: 'Bad request', fields: { url: ['Invalid URL', 'Too long'], events: ['Unknown event'] } } },
      'url: Invalid URL; url: Too long; events: Unknown event',
    ],
    ['Bitbucket Cloud, a message alone', { type: 'error', error: { message: 'Not an allowed webhook destination: URL resolution failed' } }, 'Not an allowed webhook destination: URL resolution failed'],
    ['Bitbucket Cloud, a message with a detail', { type: 'error', error: { message: 'Bad request', detail: 'The hook limit is reached.' } }, 'Bad request; The hook limit is reached.'],
    ['Bitbucket Data Center', { errors: [{ context: null, message: 'You are not permitted to access this resource', exceptionName: 'x' }] }, 'You are not permitted to access this resource'],
    [
      'GitHub, a validation error with a message',
      { message: 'Validation Failed', errors: [{ resource: 'Hook', code: 'custom', message: 'Hook already exists on this repository' }], documentation_url: 'https://docs.github.com/rest', status: '422' },
      'Hook already exists on this repository',
    ],
    ['GitHub, a validation error with only a field and a code', { message: 'Validation Failed', errors: [{ resource: 'Hook', field: 'config', code: 'missing_field' }] }, 'config: missing field'],
    ['GitHub, a refusal without validation errors', { message: 'Not Found', documentation_url: 'https://docs.github.com/rest' }, 'Not Found'],
    ['GitLab, a sentence', { message: '403 Forbidden' }, '403 Forbidden'],
    ['GitLab, field errors', { message: { url: ['is blocked', 'is invalid'] } }, 'url is blocked; url is invalid'],
    ['GitLab, an OAuth error', { error: 'insufficient_scope', error_description: 'Needs api.' }, 'insufficient_scope; Needs api.'],
    ['GitLab, an error sentence', { error: 'url is invalid' }, 'url is invalid'],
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

  it('redacts a secret a field error repeats', () => {
    expect(providerRefusalDetail({ error: { message: 'Bad request', fields: { secret: ['abcdef123 is too short'] } } }, ['abcdef123'])).toBe(
      'secret: [redacted] is too short',
    );
  });

  it('bounds a long field error and marks the cut', () => {
    const detail = providerRefusalDetail({ error: { message: 'Bad request', fields: { url: ['y'.repeat(1000)] } } }, []);
    expect(detail).toHaveLength(PROVIDER_REFUSAL_DETAIL_MAX_LENGTH);
    expect(detail?.startsWith('url: yyy')).toBe(true);
  });

  it('says a repeated explanation once', () => {
    expect(providerRefusalDetail({ message: 'Forbidden', errors: ['Forbidden'] }, [])).toBe('Forbidden');
  });
});
