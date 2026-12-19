import { bitbucketCloudRepositoryLocator, createRepositoryLookup } from '../../src/git/repository-lookup.js';
import type { ProviderApiClient, ProviderApiResponse } from '../../src/webhooks/provider-api-client.js';

const API = 'https://api.bitbucket.org/2.0/';

describe('bitbucketCloudRepositoryLocator', () => {
  it.each([
    ['https://bitbucket.org/acme/handbook.git', 'https://api.bitbucket.org/2.0/repositories/acme/handbook'],
    ['https://bitbucket.org/acme/handbook', 'https://api.bitbucket.org/2.0/repositories/acme/handbook'],
    ['https://user@BitBucket.org/acme/hand%20book.git', 'https://api.bitbucket.org/2.0/repositories/acme/hand%20book'],
  ])('locates %s', (remoteUrl, expected) => {
    expect(bitbucketCloudRepositoryLocator(API).repositoryApiUrl(remoteUrl)).toBe(expected);
  });

  it.each([
    ['another host', 'https://github.com/acme/handbook.git'],
    ['a path that is not workspace/repository', 'https://bitbucket.org/acme/group/handbook.git'],
    ['a repository with no name', 'https://bitbucket.org/acme/.git'],
    ['no URL at all', 'not a url'],
    ['a malformed escape', 'https://bitbucket.org/acme/hand%zzbook.git'],
  ])('locates nothing for %s', (_label, remoteUrl) => {
    expect(bitbucketCloudRepositoryLocator(API).repositoryApiUrl(remoteUrl)).toBeNull();
  });
});

describe('createRepositoryLookup', () => {
  function clientAnswering(response: ProviderApiResponse): ProviderApiClient & { calls: number } {
    const client = {
      calls: 0,
      async send() {
        client.calls += 1;
        return response;
      },
    };
    return client;
  }

  it('says missing only on an explicit 404', async () => {
    const lookup = createRepositoryLookup([bitbucketCloudRepositoryLocator(API)], clientAnswering({ kind: 'answered', status: 404, body: null }));
    expect(await lookup.lookUp('https://bitbucket.org/acme/gone.git', 'token')).toBe('missing');
  });

  it.each<[string, ProviderApiResponse]>([
    ['a rejected token', { kind: 'answered', status: 401, body: null }],
    ['a repository that exists', { kind: 'answered', status: 200, body: {} }],
    ['a provider that could not be reached', { kind: 'failed', reason: 'provider_unreachable' }],
  ])('says unknown for %s', async (_label, response) => {
    const lookup = createRepositoryLookup([bitbucketCloudRepositoryLocator(API)], clientAnswering(response));
    expect(await lookup.lookUp('https://bitbucket.org/acme/handbook.git', 'token')).toBe('unknown');
  });

  it('asks nothing about a remote no provider API addresses', async () => {
    const client = clientAnswering({ kind: 'answered', status: 404, body: null });
    const lookup = createRepositoryLookup([bitbucketCloudRepositoryLocator(API)], client);
    expect(await lookup.lookUp('https://gitlab.com/acme/handbook.git', 'token')).toBe('unknown');
    expect(client.calls).toBe(0);
  });
});
