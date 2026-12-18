import { RemoteHostNotAllowedError, parseCidrBlock, type CidrBlock, type HostAddressResolver } from '../../src/git/egress-allowlist.js';
import { RemoteEgressGuard, type UserDataCenterServerPolicy } from '../../src/git/remote-egress-guard.js';
import type { BitbucketServerProbe, ProbeTarget } from '../../src/git/bitbucket-server-probe.js';
import type { PinnedConnectProxy, PinnedProxyTarget } from '../../src/git/pinned-connect-proxy.js';

const PROXY_URL = 'http://127.0.0.1:47001';

/** A proxy that admits everything it is asked to route and records each target. */
function recordingProxy(): PinnedConnectProxy & { routed: PinnedProxyTarget[] } {
  const routed: PinnedProxyTarget[] = [];
  return {
    routed,
    async route(target) {
      routed.push(target);
      return PROXY_URL;
    },
    async close() {},
  };
}

const SERVER = 'https://bitbucket.corp.example:7990/bb';
const REMOTE = `${SERVER}/scm/DOCS/handbook.git`;

/** A probe that answers as configured and records every target it was asked about. */
function recordingProbe(answer = true): BitbucketServerProbe & { targets: ProbeTarget[] } {
  const targets: ProbeTarget[] = [];
  return {
    targets,
    async confirm(target) {
      targets.push(target);
      return answer;
    },
  };
}

function guardFor(
  resolveHost: HostAddressResolver,
  probe: BitbucketServerProbe,
  options: {
    enabled?: boolean;
    denyCidrs?: readonly CidrBlock[];
    allowedHosts?: readonly string[];
    connectProxy?: PinnedConnectProxy;
  } = {},
): RemoteEgressGuard {
  const policy: UserDataCenterServerPolicy = {
    enabled: options.enabled ?? true,
    denyCidrs: options.denyCidrs ?? [],
    probe,
    trustedCertificates: [],
    connectProxy: options.connectProxy ?? recordingProxy(),
  };
  return new RemoteEgressGuard({ allowedHosts: options.allowedHosts ?? [], resolveHost, userDataCenterServers: policy });
}

async function refusalReason(promise: Promise<unknown>): Promise<string | null> {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof RemoteHostNotAllowedError) return error.reason;
    throw error;
  }
}

describe('RemoteEgressGuard — a user-named Bitbucket Data Center server', () => {
  it('admits a server on a private network that is on no allowlist, and pins git to the vetted addresses', async () => {
    const probe = recordingProbe();
    const guard = guardFor(async () => [{ address: '10.1.2.3' }, { address: 'fd12::7' }], probe);

    const { config } = await guard.admitGitRemote(REMOTE, SERVER);

    expect(config).toEqual([
      'http.curloptResolve=bitbucket.corp.example:7990:10.1.2.3,[fd12::7]',
      `http.proxy=${PROXY_URL}`,
    ]);
    expect(probe.targets).toEqual([{ serverUrl: SERVER, address: '10.1.2.3' }]);
  });

  it('pins the default HTTPS port when the server URL names none', async () => {
    const guard = guardFor(async () => [{ address: '192.168.4.5' }], recordingProbe());

    const { config } = await guard.admitGitRemote('https://bb.corp.example/scm/DOCS/r.git', 'https://bb.corp.example');

    expect(config).toEqual(['http.curloptResolve=bb.corp.example:443:192.168.4.5', `http.proxy=${PROXY_URL}`]);
  });

  it('routes git through the pinned proxy, admitting the server only at its vetted addresses', async () => {
    const proxy = recordingProxy();
    const guard = guardFor(async () => [{ address: '10.1.2.3' }, { address: 'fd12::7' }], recordingProbe(), { connectProxy: proxy });

    await guard.admitGitRemote(REMOTE, SERVER);

    expect(proxy.routed).toEqual([{ host: 'bitbucket.corp.example', port: 7990, addresses: ['10.1.2.3', 'fd12::7'] }]);
  });

  it('admits nothing to the pinned proxy when the server is refused', async () => {
    const proxy = recordingProxy();
    const guard = guardFor(async () => [{ address: '169.254.169.254' }], recordingProbe(), { connectProxy: proxy });

    expect(await refusalReason(guard.admitGitRemote(REMOTE, SERVER))).toBe('address_not_permitted');
    expect(proxy.routed).toEqual([]);
  });

  it('refuses the whole answer when ANY resolved address is refused, before probing', async () => {
    const probe = recordingProbe();
    const guard = guardFor(async () => [{ address: '10.1.2.3' }, { address: '169.254.169.254' }], probe);

    expect(await refusalReason(guard.admitGitRemote(REMOTE, SERVER))).toBe('address_not_permitted');
    expect(probe.targets).toEqual([]);
  });

  it('refuses an address inside an administrator deny CIDR', async () => {
    const deny = parseCidrBlock('10.1.0.0/16');
    const guard = guardFor(async () => [{ address: '10.1.2.3' }], recordingProbe(), { denyCidrs: deny ? [deny] : [] });

    expect(await refusalReason(guard.admitGitRemote(REMOTE, SERVER))).toBe('address_not_permitted');
  });

  it('refuses a server that does not prove to be Bitbucket', async () => {
    const guard = guardFor(async () => [{ address: '10.1.2.3' }], recordingProbe(false));

    expect(await refusalReason(guard.admitGitRemote(REMOTE, SERVER))).toBe('not_bitbucket_server');
  });

  it.each([
    ['a remote on another host', 'https://other.corp.example:7990/bb/scm/DOCS/handbook.git', SERVER],
    ['a remote outside the context path', 'https://bitbucket.corp.example:7990/scm/DOCS/handbook.git', SERVER],
    ['a server URL that is not in normalized form', REMOTE, `${SERVER}/`],
    ['a plain-HTTP server', 'http://bitbucket.corp.example/scm/DOCS/handbook.git', 'http://bitbucket.corp.example', 'insecure_transport'],
  ])('re-validates the stored server and refuses %s without resolving anything', async (_label, remote, server, reason = 'not_allowlisted') => {
    const resolved: string[] = [];
    const guard = guardFor(async (host) => {
      resolved.push(host);
      return [{ address: '10.1.2.3' }];
    }, recordingProbe());

    expect(await refusalReason(guard.admitGitRemote(remote, server))).toBe(reason);
    expect(resolved).toEqual([]);
  });

  it('reports a server that does not resolve as unresolvable, not as a policy refusal', async () => {
    const guard = guardFor(async () => {
      throw new Error('ENOTFOUND');
    }, recordingProbe());

    expect(await refusalReason(guard.admitGitRemote(REMOTE, SERVER))).toBe('unresolvable');
  });

  it('with the switch off, reaches an allowlisted public server the old way, without probing or pinning', async () => {
    const probe = recordingProbe();
    const guard = guardFor(async () => [{ address: '93.184.216.34' }], probe, {
      enabled: false,
      allowedHosts: ['bitbucket.corp.example'],
    });

    const { config } = await guard.admitGitRemote(REMOTE, SERVER);
    expect(config).toEqual([]);
    expect(probe.targets).toEqual([]);
  });

  it('with the switch off, refuses a server the allowlist refuses as disabled by the administrator', async () => {
    const guard = guardFor(async () => [{ address: '10.1.2.3' }], recordingProbe(), {
      enabled: false,
      allowedHosts: ['bitbucket.corp.example'],
    });

    expect(await refusalReason(guard.admitGitRemote(REMOTE, SERVER))).toBe('user_servers_disabled');
  });

  it('never applies the exemption to a remote that names no server', async () => {
    const probe = recordingProbe();
    const guard = guardFor(async () => [{ address: '10.1.2.3' }], probe, { allowedHosts: ['bitbucket.corp.example'] });

    expect(await refusalReason(guard.admitGitRemote(REMOTE, null))).toBe('private_address');
    expect(probe.targets).toEqual([]);
  });

  it('answers a REST admission with the vetted addresses, or null when the switch is off', async () => {
    const on = guardFor(async () => [{ address: '10.1.2.3' }], recordingProbe());
    const off = guardFor(async () => [{ address: '10.1.2.3' }], recordingProbe(), { enabled: false });

    expect(await on.admitUserServerForApi(REMOTE, SERVER)).toEqual({
      serverUrl: SERVER,
      host: 'bitbucket.corp.example',
      port: 7990,
      addresses: ['10.1.2.3'],
    });
    expect(await off.admitUserServerForApi(REMOTE, SERVER)).toBeNull();
  });
});

/** A guard whose allowlist and internal hosts name `gitlab.internal` unless told otherwise. */
function internalGuard(
  resolveHost: HostAddressResolver,
  options: { allowedHosts?: readonly string[]; internalHosts?: readonly string[]; connectProxy?: PinnedConnectProxy } = {},
): RemoteEgressGuard {
  return new RemoteEgressGuard({
    allowedHosts: options.allowedHosts ?? ['gitlab.internal'],
    resolveHost,
    internalHosts: {
      hosts: options.internalHosts ?? ['gitlab.internal'],
      trustedCertificates: [],
      connectProxy: options.connectProxy ?? recordingProxy(),
    },
  });
}

describe('RemoteEgressGuard — an internal server the administrator listed', () => {
  const GITLAB_REMOTE = 'https://gitlab.internal/docs/handbook.git';

  it('admits a host on a private network and pins git to every vetted address', async () => {
    const proxy = recordingProxy();
    const guard = internalGuard(async () => [{ address: '10.20.30.40' }, { address: 'fd12::40' }], { connectProxy: proxy });

    const { config } = await guard.admitGitRemote(GITLAB_REMOTE);

    expect(config).toEqual([
      'http.curloptResolve=gitlab.internal:443:10.20.30.40,[fd12::40]',
      `http.proxy=${PROXY_URL}`,
    ]);
    expect(proxy.routed).toEqual([{ host: 'gitlab.internal', port: 443, addresses: ['10.20.30.40', 'fd12::40'] }]);
  });

  it('pins a public address too, so a second DNS answer cannot redirect the connection', async () => {
    const guard = internalGuard(async () => [{ address: '93.184.216.34' }]);

    const { config } = await guard.admitGitRemote('https://gitlab.internal:8443/docs/handbook.git');

    expect(config[0]).toBe('http.curloptResolve=gitlab.internal:8443:93.184.216.34');
  });

  it.each([
    ['loopback', '127.0.0.1'],
    ['the cloud metadata address', '169.254.169.254'],
    ['an IPv6 link-local address', 'fe80::1'],
    ['the AWS metadata service over IPv6', 'fd00:ec2::254'],
    ['an unspecified address', '0.0.0.0'],
    ['a multicast address', '224.0.0.5'],
  ])('still refuses %s', async (_name, address) => {
    const guard = internalGuard(async () => [{ address: '10.20.30.40' }, { address }]);

    expect(await refusalReason(guard.admitGitRemote(GITLAB_REMOTE))).toBe('address_not_permitted');
  });

  it('refuses a plain http address', async () => {
    const guard = internalGuard(async () => [{ address: '10.20.30.40' }]);

    expect(await refusalReason(guard.admitGitRemote('http://gitlab.internal/docs/handbook.git'))).toBe('insecure_transport');
  });

  it('reports a host that does not resolve as unresolvable', async () => {
    const guard = internalGuard(async () => {
      throw new Error('ENOTFOUND');
    });

    expect(await refusalReason(guard.admitGitRemote(GITLAB_REMOTE))).toBe('unresolvable');
  });

  it('leaves an allowlisted host that is not listed as internal to the public-address rule', async () => {
    const guard = internalGuard(async () => [{ address: '10.20.30.40' }], {
      allowedHosts: ['gitlab.internal', 'git.corp.example'],
    });

    expect(await refusalReason(guard.admitGitRemote('https://git.corp.example/docs/handbook.git'))).toBe('private_address');
  });

  it('never treats an internal host missing from the allowlist as allowed', async () => {
    const guard = internalGuard(async () => [{ address: '10.20.30.40' }], { allowedHosts: [] });

    expect(await refusalReason(guard.admitGitRemote(GITLAB_REMOTE))).toBe('not_allowlisted');
  });

  it('admits the API host of a provider call the same way, and nothing for any other host', async () => {
    const guard = internalGuard(async () => [{ address: '10.20.30.40' }]);

    expect(await guard.admitInternalHostForApi('https://gitlab.internal/api/v4/projects/docs%2Fhandbook/hooks')).toEqual({
      serverUrl: 'https://gitlab.internal',
      host: 'gitlab.internal',
      port: 443,
      addresses: ['10.20.30.40'],
    });
    expect(await guard.admitInternalHostForApi('https://gitlab.com/api/v4/projects/1/hooks')).toBeNull();
  });
});
