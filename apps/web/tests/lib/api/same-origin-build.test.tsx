describe('a build configured as same-origin, running in a browser', () => {
  const ORIGINAL_ENV = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...ORIGINAL_ENV, NEXT_PUBLIC_API_URL: 'same-origin', NEXT_PUBLIC_COLLAB_URL: 'same-origin' };
    delete process.env.INTERNAL_API_URL;
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
    jest.resetModules();
  });

  test('calls the API on the origin of the page', () => {
    const { API_BASE_URL } = require('@/lib/api/base-url');
    expect(API_BASE_URL).toBe(globalThis.location.origin);
  });

  test('opens the collaboration socket on the host of the page', () => {
    const { COLLAB_URL } = require('@/lib/editor-config');
    expect(COLLAB_URL).toBe(`ws://${globalThis.location.host}/collab`);
  });

  test('still prefers the internal URL where one is defined, as during server rendering', () => {
    process.env.INTERNAL_API_URL = 'http://api:4000';
    const { API_BASE_URL } = require('@/lib/api/base-url');
    expect(API_BASE_URL).toBe('http://api:4000');
  });
});
