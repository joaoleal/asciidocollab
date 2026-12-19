import {
  APPLICATION_PROPERTIES_PATH,
  createBitbucketServerProbe,
  isBitbucketApplicationProperties,
} from '../../src/git/bitbucket-server-probe.js';
import type { PinnedHttpsRequest, PinnedHttpsResponse } from '../../src/git/pinned-https.js';

const TARGET = { serverUrl: 'https://bb.corp.example/ctx', address: '10.1.2.3' };
const BITBUCKET = JSON.stringify({ version: '8.19.1', buildNumber: '8019001', buildDate: '1700000000000', displayName: 'Bitbucket' });

function transportAnswering(answer: PinnedHttpsResponse | Error) {
  const requests: PinnedHttpsRequest[] = [];
  const transport = async (request: PinnedHttpsRequest): Promise<PinnedHttpsResponse> => {
    requests.push(request);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { requests, transport };
}

describe('isBitbucketApplicationProperties', () => {
  it.each([
    [{ version: '2.1.0', buildNumber: '20130123103656677', buildDate: '1358897885952000', displayName: 'Example.com Bitbucket' }],
    [{ version: '9.4.2', buildNumber: '9004002', displayName: 'Bitbucket' }],
  ])('accepts the documented shape %j', (body) => {
    expect(isBitbucketApplicationProperties(body)).toBe(true);
  });

  it.each([
    [null],
    ['Bitbucket'],
    [[]],
    [{ version: '9.4.2', buildNumber: '9004002', displayName: 'Jira' }],
    [{ version: '9.4.2', displayName: 'Bitbucket' }],
    [{ version: 'latest', buildNumber: '1', displayName: 'Bitbucket' }],
    [{ version: 9, buildNumber: '1', displayName: 'Bitbucket' }],
  ])('rejects %j', (body) => {
    expect(isBitbucketApplicationProperties(body)).toBe(false);
  });
});

describe('createBitbucketServerProbe', () => {
  it('asks the unauthenticated endpoint under the server base, at the vetted address', async () => {
    const { requests, transport } = transportAnswering({ status: 200, bodyText: BITBUCKET });

    expect(await createBitbucketServerProbe({ transport }).confirm(TARGET)).toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(`https://bb.corp.example/ctx${APPLICATION_PROPERTIES_PATH}`);
    expect(requests[0].address).toBe('10.1.2.3');
    expect(requests[0].method).toBe('GET');
    expect(Object.keys(requests[0].headers ?? {}).map((name) => name.toLowerCase())).not.toContain('authorization');
  });

  it.each([
    ['a non-200 status', { status: 401, bodyText: BITBUCKET }],
    ['a body that is not JSON', { status: 200, bodyText: '<html>login</html>' }],
    ['another product', { status: 200, bodyText: JSON.stringify({ version: '1.0', buildNumber: '1', displayName: 'Grafana' }) }],
  ])('refuses %s', async (_label, answer) => {
    const { transport } = transportAnswering(answer);

    expect(await createBitbucketServerProbe({ transport }).confirm(TARGET)).toBe(false);
  });

  it('refuses, rather than throws, when the transport fails (TLS, timeout, connection refused)', async () => {
    const { transport } = transportAnswering(new Error('self-signed certificate'));

    expect(await createBitbucketServerProbe({ transport }).confirm(TARGET)).toBe(false);
  });

  it('reuses a confirmation for the same server and address until it expires, and never reuses a refusal', async () => {
    let now = 0;
    const { requests, transport } = transportAnswering({ status: 200, bodyText: BITBUCKET });
    const probe = createBitbucketServerProbe({ transport, confirmationTtlMs: 1000, now: () => now });

    await probe.confirm(TARGET);
    await probe.confirm(TARGET);
    await probe.confirm({ ...TARGET, address: '10.9.9.9' });
    now = 1001;
    await probe.confirm(TARGET);

    expect(requests.map((request) => request.address)).toEqual(['10.1.2.3', '10.9.9.9', '10.1.2.3']);

    const refusing = transportAnswering({ status: 404, bodyText: '' });
    const strict = createBitbucketServerProbe({ transport: refusing.transport });
    await strict.confirm(TARGET);
    await strict.confirm(TARGET);
    expect(refusing.requests).toHaveLength(2);
  });
});
