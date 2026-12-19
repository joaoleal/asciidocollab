import { GitProvider, ValidationError, gitRemoteUrlCarriesCredentials } from '@asciidocollab/domain';
import {
  RemoteHostNotAllowedError,
  assertRemoteHostAllowed,
  classifyUserServerAddress,
  extractRemoteHost,
  isEgressPolicyRefusal,
  isHostAllowed,
  isLoopbackAddress,
  lookupHostAddresses,
  type CidrBlock,
  type HostAddressResolver,
} from './egress-allowlist.js';
import type { BitbucketServerProbe } from './bitbucket-server-probe.js';
import { deriveLfsEndpoint, lfsEndpointConfig } from './lfs-endpoint.js';
import { openLfsGateway } from './lfs-gateway.js';
import { sharedPinnedConnectProxy, type PinnedConnectProxy } from './pinned-connect-proxy.js';

/**
 * The administrator's control over user-named Bitbucket Data Center servers
 * (`ASCIIDOCOLLAB_GIT_USER_DATACENTER_SERVERS`, `ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS`).
 */
export interface UserDataCenterServerPolicy {
  /** Whether a connection's own Data Center server may be reached without being allowlisted. */
  readonly enabled: boolean;
  /** Networks never reached through the exemption, on top of the built-in refusals. */
  readonly denyCidrs: readonly CidrBlock[];
  /** Confirms a server is Bitbucket before anything authenticated is sent to it. */
  readonly probe: BitbucketServerProbe;
  /** The certificates the gateway carrying large files verifies a server against (see `loadTrustedCertificates`). */
  readonly trustedCertificates: readonly string[];
  /**
   * The loopback CONNECT proxy that tunnels to the vetted addresses only. Defaults to the
   * process-wide proxy; overridden by tests.
   */
  readonly connectProxy?: PinnedConnectProxy;
}

/**
 * The administrator's internal servers (`ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS`): allowlisted hosts — a
 * self-managed GitLab, a GitHub Enterprise Server — that may resolve to private networks. Each
 * connection to one is pinned to the addresses vetted for it, exactly as for a user-named Data Center
 * server.
 */
export interface InternalHostPolicy {
  /** Hosts that may resolve to private addresses; each is also on the egress allowlist. */
  readonly hosts: readonly string[];
  /** The certificates the gateway carrying large files verifies a server against. */
  readonly trustedCertificates: readonly string[];
  /** The loopback CONNECT proxy; defaults to the process-wide one, overridden by tests. */
  readonly connectProxy?: PinnedConnectProxy;
}

/** A user-named Data Center server admitted for one operation, with the addresses it must be reached at. */
export interface AdmittedUserServer {
  /** The normalized server base URL. */
  readonly serverUrl: string;
  /** The server's hostname (lowercase; an IPv6 literal keeps its brackets). */
  readonly host: string;
  /** The server's port. */
  readonly port: number;
  /** Every vetted address the host resolved to; connections must go to one of these only. */
  readonly addresses: readonly string[];
}

/** The credential of one remote operation. */
export interface RemoteCredential {
  /** The username presented to the remote. */
  readonly username: string;
  /** The plaintext token. */
  readonly token: string;
}

/** A git remote admitted for one operation: the config its `git` calls must carry. */
export interface AdmittedGitRemote {
  /**
   * The `key=value` git config entries every network `git` call of the operation carries. They name no
   * LFS endpoint, so git-lfs stays offline (see `runGitCommand`) in a call that uses only these.
   */
  readonly config: readonly string[];
  /**
   * Runs the one `git` call that moves large files, with config that lets git-lfs do so: straight to
   * an allowlisted remote's own endpoint, or through a gateway that lives as long as the call for a
   * user-named server (see `lfs-gateway.ts`).
   *
   * @param credential - The operation's credential.
   * @param run - Makes the call with the config it is given, {@link AdmittedGitRemote.config} included.
   * @returns What `run` returns.
   */
  withLargeFiles<T>(credential: RemoteCredential, run: (config: readonly string[]) => Promise<T>): Promise<T>;
}

/** What pinning a remote's connections needs: the proxy that tunnels them and the CAs large-file transfers trust. */
interface PinningPolicy {
  readonly trustedCertificates: readonly string[];
  readonly connectProxy?: PinnedConnectProxy;
}

/**
 * Admits a remote whose every connection is pinned to the addresses vetted for its server: git through
 * `http.curloptResolve` and the loopback CONNECT proxy, git-lfs through a gateway that lives as long as
 * the one call that moves large files.
 */
async function pinnedRemote(
  remoteUrl: string,
  server: AdmittedUserServer,
  policy: PinningPolicy,
): Promise<AdmittedGitRemote> {
  const proxy = policy.connectProxy ?? sharedPinnedConnectProxy();
  const proxyUrl = await proxy.route({ host: server.host, port: server.port, addresses: server.addresses });
  const config = [curlResolveEntry(server), `http.proxy=${proxyUrl}`];
  return {
    config,
    async withLargeFiles(credential, run) {
      const gateway = await openLfsGateway({
        ...credential,
        endpoint: deriveLfsEndpoint(remoteUrl),
        address: server.addresses[0],
        trustedCertificates: policy.trustedCertificates,
      });
      try {
        return await run([...config, ...lfsEndpointConfig(gateway.endpoint, 'none')]);
      } finally {
        await gateway.close();
      }
    },
  };
}

/** Admits a remote whose LFS objects git-lfs fetches itself, from the endpoint derived from the remote. */
function admitDirectly(remoteUrl: string): AdmittedGitRemote {
  return {
    config: [],
    withLargeFiles: (_credential, run) => run(lfsEndpointConfig(deriveLfsEndpoint(remoteUrl), 'basic')),
  };
}

/** Everything a {@link RemoteEgressGuard} needs. */
export interface RemoteEgressGuardOptions {
  /** The administrator's egress allowlist (`git.egress.allowedHosts`). */
  readonly allowedHosts: readonly string[];
  /** DNS resolution; real DNS by default, overridden by tests. */
  readonly resolveHost?: HostAddressResolver;
  /** Development-only hosts that may resolve to loopback (refused in production at startup). */
  readonly loopbackExemptHosts?: readonly string[];
  /** The user-named Data Center server policy, or null/omitted to treat the switch as off. */
  readonly userDataCenterServers?: UserDataCenterServerPolicy | null;
  /** The administrator's internal servers, or null/omitted for none. */
  readonly internalHosts?: InternalHostPolicy | null;
}

/** The `-c` value that pins git's (libcurl's) connection for `host:port` to the vetted addresses. */
function curlResolveEntry(server: AdmittedUserServer): string {
  const addresses = server.addresses.map((address) => (address.includes(':') ? `[${address}]` : address));
  const host = server.host.startsWith('[') ? server.host.slice(1, -1) : server.host;
  return `http.curloptResolve=${host}:${server.port}:${addresses.join(',')}`;
}

/**
 * The one place that decides whether, and how, the worker may contact a git remote or its provider's
 * API. Three paths:
 *
 * - **Allowlist** (every remote that names no Data Center server, and Data Center servers when the
 *   administrator switch is off): the host must be on the administrator's allowlist and resolve only
 *   to public addresses (see `assertRemoteHostAllowed`).
 * - **Internal server** (an allowlisted host the administrator also listed as internal): HTTPS only;
 *   every resolved address must be public or a private network — loopback, link-local/metadata,
 *   unspecified and multicast stay refused — and every connection is pinned
 *   to the vetted addresses the same way as for a user-named server below.
 * - **User-named Data Center server** (switch on, the connection's stored `serverUrl` set): the
 *   remote must be an `/scm/` URL under that server (re-validated here, never trusted from the
 *   caller), HTTPS only; every resolved address must be public or a private network (RFC 1918,
 *   CGNAT, ULA) — loopback, link-local/metadata, unspecified, multicast and administrator deny CIDRs
 *   stay refused; the server must then identify itself as Bitbucket on its unauthenticated
 *   application-properties endpoint, asked at a vetted address. Every connection that follows is
 *   pinned to the vetted addresses: git through `http.curloptResolve` and a loopback CONNECT proxy
 *   that only tunnels to those addresses, git-lfs through a gateway that makes its connections for
 *   it, REST calls through a pinned lookup — so neither a second DNS answer (DNS rebinding) nor an
 *   address the server itself names can redirect it.
 */
export class RemoteEgressGuard {
  private readonly resolveHost: HostAddressResolver;
  private readonly loopbackExemptHosts: readonly string[];

  /** @param options - The allowlist, the user-server policy and (for tests) the resolver. */
  constructor(private readonly options: RemoteEgressGuardOptions) {
    this.resolveHost = options.resolveHost ?? lookupHostAddresses;
    this.loopbackExemptHosts = options.loopbackExemptHosts ?? [];
  }

  /**
   * Admits a git remote for one network operation.
   *
   * @param remoteUrl - The remote the operation is about to contact.
   * @param serverUrl - The Bitbucket Data Center server the connection named, or null/undefined.
   * @returns The admitted remote. For a user-named server its config holds the address pin
   *   (`http.curloptResolve`) and the pinned CONNECT proxy (`http.proxy`).
   * @throws {RemoteHostNotAllowedError} When the remote is refused; its `reason` says why.
   */
  async admitGitRemote(remoteUrl: string, serverUrl?: string | null): Promise<AdmittedGitRemote> {
    // Before anything else, so a user name or token in a stored link never reaches git, `.git/config`
    // or a log line. The URL is not repeated.
    if (gitRemoteUrlCarriesCredentials(remoteUrl)) {
      throw new RemoteHostNotAllowedError('A remote URL that carries a user name or password is never handed to git.', 'credentials_in_url');
    }
    const internalPolicy = this.options.internalHosts;
    const policy = this.options.userDataCenterServers;
    const namesUserServer = serverUrl !== null && serverUrl !== undefined && policy?.enabled === true;
    if (!namesUserServer && internalPolicy) {
      const internal = await this.admitInternalHost(remoteUrl, internalPolicy);
      if (internal !== null) return pinnedRemote(remoteUrl, internal, internalPolicy);
    }
    if (serverUrl === null || serverUrl === undefined) {
      await assertRemoteHostAllowed(remoteUrl, this.options.allowedHosts, this.resolveHost, this.loopbackExemptHosts);
      return admitDirectly(remoteUrl);
    }
    if (!policy?.enabled) {
      await this.assertAllowlistedOrDisabled(remoteUrl);
      return admitDirectly(remoteUrl);
    }
    const server = await this.admitUserServer(remoteUrl, serverUrl, policy);
    return pinnedRemote(remoteUrl, server, policy);
  }

  /**
   * Admits the host of a provider API URL as an internal server, for a REST call on the internal path.
   *
   * @param apiUrl - The API URL the call is about to request.
   * @returns The admitted host and the addresses the call must connect to, or null when the host is
   *   not an internal server (the caller then uses the allowlist path).
   * @throws {RemoteHostNotAllowedError} When the internal host is refused; its `reason` says why.
   */
  async admitInternalHostForApi(apiUrl: string): Promise<AdmittedUserServer | null> {
    const policy = this.options.internalHosts;
    return policy ? this.admitInternalHost(apiUrl, policy) : null;
  }

  /**
   * Resolves and vets a remote or API URL whose host the administrator listed as internal (and on the
   * allowlist). Returns null for any other host. Refuses plain HTTP, an unresolvable host, and any
   * resolved address the internal path never reaches.
   */
  private async admitInternalHost(url: string, policy: InternalHostPolicy): Promise<AdmittedUserServer | null> {
    const host = extractRemoteHost(url);
    if (host === null || !isHostAllowed(host, policy.hosts) || !isHostAllowed(host, this.options.allowedHosts)) {
      return null;
    }
    if (!URL.canParse(url) || new URL(url).protocol !== 'https:') {
      throw new RemoteHostNotAllowedError('An internal server is only contacted over HTTPS.', 'insecure_transport');
    }
    const parsed = new URL(url);
    const hostname = parsed.hostname.startsWith('[') ? parsed.hostname.slice(1, -1) : parsed.hostname;

    let resolved: readonly { readonly address: string }[];
    try {
      resolved = await this.resolveHost(hostname);
    } catch {
      throw new RemoteHostNotAllowedError(`Internal server "${host}" could not be resolved.`, 'unresolvable');
    }
    if (resolved.length === 0) {
      throw new RemoteHostNotAllowedError(`Internal server "${host}" resolved to no addresses.`, 'unresolvable');
    }
    const loopbackExempt = isHostAllowed(hostname, this.loopbackExemptHosts);
    const addresses = resolved.map(({ address }) => address);
    for (const address of addresses) {
      if (loopbackExempt && isLoopbackAddress(address)) continue;
      if (classifyUserServerAddress(address, []) === 'refused') {
        throw new RemoteHostNotAllowedError(
          `Internal server "${host}" resolved to an address that is never reached.`,
          'address_not_permitted',
        );
      }
    }
    return {
      serverUrl: parsed.origin,
      host: parsed.hostname,
      port: parsed.port === '' ? 443 : Number(parsed.port),
      addresses,
    };
  }

  /**
   * Admits a user-named Data Center server for a REST call (webhook registration), on exactly the
   * terms {@link RemoteEgressGuard.admitGitRemote} applies to git.
   *
   * @param remoteUrl - The repository the call concerns.
   * @param serverUrl - The server the connection named.
   * @returns The admitted server and the addresses the call must connect to, or null when the
   *   switch is off (the caller then uses the allowlist path).
   * @throws {RemoteHostNotAllowedError} When the server is refused; its `reason` says why.
   */
  async admitUserServerForApi(remoteUrl: string, serverUrl: string): Promise<AdmittedUserServer | null> {
    const policy = this.options.userDataCenterServers;
    if (!policy?.enabled) return null;
    return this.admitUserServer(remoteUrl, serverUrl, policy);
  }

  /** The allowlist path for a Data Center server whose exemption is switched off. */
  private async assertAllowlistedOrDisabled(remoteUrl: string): Promise<void> {
    try {
      await assertRemoteHostAllowed(remoteUrl, this.options.allowedHosts, this.resolveHost, this.loopbackExemptHosts);
    } catch (error) {
      if (error instanceof RemoteHostNotAllowedError && error.reason === 'insecure_transport') throw error;
      if (isEgressPolicyRefusal(error)) {
        throw new RemoteHostNotAllowedError('User-named Data Center servers are disabled.', 'user_servers_disabled');
      }
      throw error;
    }
  }

  /** Validates, resolves, classifies and probes a user-named server. */
  private async admitUserServer(
    remoteUrl: string,
    serverUrl: string,
    policy: UserDataCenterServerPolicy,
  ): Promise<AdmittedUserServer> {
    const server = parseAdmissibleServer(remoteUrl, serverUrl);

    let resolved: readonly { readonly address: string }[];
    try {
      resolved = await this.resolveHost(server.hostname);
    } catch {
      throw new RemoteHostNotAllowedError('The Data Center server could not be resolved.', 'unresolvable');
    }
    if (resolved.length === 0) {
      throw new RemoteHostNotAllowedError('The Data Center server resolved to no addresses.', 'unresolvable');
    }

    const loopbackExempt = isHostAllowed(server.hostname, this.loopbackExemptHosts);
    const addresses = resolved.map(({ address }) => address);
    for (const address of addresses) {
      if (loopbackExempt && isLoopbackAddress(address)) continue;
      if (classifyUserServerAddress(address, policy.denyCidrs) === 'refused') {
        throw new RemoteHostNotAllowedError('The Data Center server resolved to a refused address.', 'address_not_permitted');
      }
    }

    const confirmed = await policy.probe.confirm({ serverUrl: server.serverUrl, address: addresses[0] });
    if (!confirmed) {
      throw new RemoteHostNotAllowedError('The server did not identify itself as Bitbucket.', 'not_bitbucket_server');
    }

    return { serverUrl: server.serverUrl, host: server.host, port: server.port, addresses };
  }
}

/** A user-named server, re-validated against its remote. */
interface AdmissibleServer {
  readonly serverUrl: string;
  readonly host: string;
  readonly hostname: string;
  readonly port: number;
}

/**
 * Re-derives the server from the remote with the same domain rule that derived it at connect time and
 * requires the stored server to match, so a row edited behind the domain's back cannot widen the
 * exemption.
 */
function parseAdmissibleServer(remoteUrl: string, serverUrl: string): AdmissibleServer {
  if (URL.canParse(remoteUrl) && new URL(remoteUrl).protocol === 'http:') {
    throw new RemoteHostNotAllowedError('A remote is only contacted over HTTPS.', 'insecure_transport');
  }
  let normalized: string | null;
  try {
    normalized = GitProvider.create('bitbucket-datacenter').serverUrlFor(remoteUrl);
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    normalized = null;
  }
  if (normalized === null || normalized !== serverUrl) {
    throw new RemoteHostNotAllowedError('The remote is not under the Data Center server.', 'not_allowlisted');
  }
  const url = new URL(normalized);
  const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  return { serverUrl: normalized, host: url.hostname, hostname, port: url.port === '' ? 443 : Number(url.port) };
}
