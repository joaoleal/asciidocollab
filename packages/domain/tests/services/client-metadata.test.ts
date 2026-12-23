import { ClientIdPage, CLIENT_PAGE_MAX_RETURN_ADDRESSES, readClientMetadata } from '../../src';

const PAGE = ClientIdPage.create('https://agent.example.com/id.json');

const page = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  client_id: PAGE.value,
  client_name: 'Agent',
  redirect_uris: ['http://127.0.0.1/cb'],
  ...overrides,
});

/** The name and addresses kept, or the reason the page was refused. */
function read(document: unknown): unknown {
  const result = readClientMetadata(PAGE, document);
  return result.success ? result.value : result.error.reason;
}

describe('reading an ID page', () => {
  it('keeps the name and the return addresses', () => {
    expect(read(page())).toEqual({ name: 'Agent', redirectUris: ['http://127.0.0.1/cb'] });
    expect(read(page({ token_endpoint_auth_method: 'none' }))).toMatchObject({ name: 'Agent' });
  });

  it.each([
    ['null', null, 'not_json'],
    ['a list', [], 'not_json'],
    ['a text', 'agent', 'not_json'],
    ['no client_id', page({ client_id: undefined }), 'other_client'],
    ['the client_id of another program', page({ client_id: `${PAGE.value}/` }), 'other_client'],
    ['a client secret', page({ token_endpoint_auth_method: 'client_secret_basic' }), 'needs_secret'],
    ['a signed assertion', page({ token_endpoint_auth_method: 'private_key_jwt' }), 'needs_secret'],
    ['an authentication method that is null', page({ token_endpoint_auth_method: null }), 'needs_secret'],
    ['no return address', page({ redirect_uris: undefined }), 'no_return_address'],
    ['return addresses that are not a list', page({ redirect_uris: 'http://127.0.0.1/cb' }), 'no_return_address'],
    ['only unusable return addresses', page({ redirect_uris: ['cursor://callback', 'http://a.example/cb', 7] }), 'no_return_address'],
  ])('refuses %s', (_case, document, reason) => {
    expect(read(document)).toBe(reason);
  });

  it('leaves out unusable and repeated return addresses', () => {
    const redirectUris = ['cursor://callback', 'https://a.example/cb', 'https://a.example/cb', 'http://localhost/cb', null];
    expect(read(page({ redirect_uris: redirectUris }))).toMatchObject({ redirectUris: ['https://a.example/cb', 'http://localhost/cb'] });
  });

  it('keeps no more than the limit of return addresses', () => {
    const many = Array.from({ length: CLIENT_PAGE_MAX_RETURN_ADDRESSES + 5 }, (_, index) => `https://a.example/${index}`);
    expect(read(page({ redirect_uris: many }))).toMatchObject({ redirectUris: many.slice(0, CLIENT_PAGE_MAX_RETURN_ADDRESSES) });
  });

  it.each([undefined, 7, '', '   ', 'n'.repeat(61), 'Claude\u202Eedoc'])('shows the host when the name is %j', (name) => {
    expect(read(page({ client_name: name }))).toMatchObject({ name: 'agent.example.com' });
  });
});
