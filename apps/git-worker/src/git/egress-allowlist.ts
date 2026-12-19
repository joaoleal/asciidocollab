import dns from 'node:dns/promises';

/**
 * Git provider hostnames the network egress allowlist covers without any operator
 * configuration — the same three hosted providers `git.egress.allowedHosts` defaults to (GitHub,
 * GitLab.com, Bitbucket Cloud). A self-hosted server — a Bitbucket Data Center instance or a
 * self-managed GitLab — is never a default: an administrator must add its host.
 */
export const DEFAULT_ALLOWED_GIT_HOSTS: readonly string[] = ['github.com', 'gitlab.com', 'bitbucket.org'];

/**
 * Why {@link assertRemoteHostAllowed} refused a remote host:
 * - `not_allowlisted` — no host could be extracted, or the host is not on the allowlist;
 * - `insecure_transport` — a plain HTTP remote, which would send the token unencrypted;
 * - `private_address` — an allowlisted host resolved to a private, loopback, link-local, or
 *   unrecognizable address (the DNS-rebinding guard);
 * - `unresolvable` — an allowlisted host could not be resolved, or resolved to nothing;
 * - `address_not_permitted` — a user-named Bitbucket Data Center server resolved to an address that
 *   exemption never reaches (loopback, link-local/metadata, multicast, an administrator deny CIDR);
 * - `user_servers_disabled` — a Data Center server the allowlist refused, with user-named servers
 *   turned off by the administrator;
 * - `not_bitbucket_server` — a user-named server did not identify itself as Bitbucket;
 * - `credentials_in_url` — the remote URL carries a user name or password, which git never gets that
 *   way (a credential reaches it only through `GIT_ASKPASS`). Kept for a link stored before such URLs
 *   were refused at the door.
 *
 * All but `unresolvable` and `not_bitbucket_server` are the server's egress POLICY refusing the
 * remote — only an administrator can change that outcome. `unresolvable` is an ordinary
 * reachability failure (a typo, a DNS outage).
 */
export type RemoteHostRejectionReason =
  | 'not_allowlisted'
  | 'insecure_transport'
  | 'private_address'
  | 'unresolvable'
  | 'address_not_permitted'
  | 'user_servers_disabled'
  | 'not_bitbucket_server'
  | 'credentials_in_url';

/**
 * Raised when a git remote's host is rejected by the network egress allowlist: either the
 * host itself is not configured, or (closing a DNS-rebinding path around an otherwise-allowed
 * hostname) it resolves to a private or link-local address. Always raised before any `git`
 * network process is spawned, so a rejected remote is never actually contacted.
 */
export class RemoteHostNotAllowedError extends Error {
  /**
   * @param message - A safe, human-readable description of why the remote host was rejected.
   * @param reason - Which check refused the host, so a caller can tell a policy refusal from a
   *   host that simply could not be resolved.
   */
  constructor(
    message: string,
    /** Which check refused the host. */
    readonly reason: RemoteHostRejectionReason,
  ) {
    super(message);
    this.name = 'RemoteHostNotAllowedError';
  }
}

/**
 * Reports whether a failure is the egress POLICY refusing a remote — its host is not allowlisted,
 * or it resolves to a private address — as opposed to a host that merely could not be resolved,
 * which is an ordinary reachability failure.
 *
 * @param error - Anything a call to {@link assertRemoteHostAllowed} rejected with.
 * @returns True only for a {@link RemoteHostNotAllowedError} whose reason is a policy refusal.
 */
export function isEgressPolicyRefusal(error: unknown): boolean {
  return (
    error instanceof RemoteHostNotAllowedError &&
    error.reason !== 'unresolvable' &&
    error.reason !== 'not_bitbucket_server'
  );
}

/** One address a hostname resolved to, as returned by a {@link HostAddressResolver}. */
export interface ResolvedHostAddress {
  /** The resolved IPv4 or IPv6 literal. */
  readonly address: string;
}

/** Resolves a hostname to every address it currently answers to. */
export type HostAddressResolver = (host: string) => Promise<readonly ResolvedHostAddress[]>;

/**
 * Extracts the hostname a git remote URL would connect to — covering both a normal
 * `scheme://[user@]host[:port]/path` URL and the scp-like shorthand `[user@]host:path` git
 * also accepts as a remote (no scheme, no `://`).
 *
 * A backslash anywhere in the URL is rejected outright, before any parsing: the WHATWG `URL`
 * parser used below silently rewrites a backslash to a forward slash for special schemes
 * (`http:`/`https:`/...), so `https://github.com\@internal-host/x` parses here as host
 * `github.com` — but git/curl follow RFC 3986, where the backslash has no such meaning and
 * `github.com\` is parsed as literal userinfo, so the connection actually targets
 * `internal-host`. No legitimate git remote host contains a backslash, so rejecting it closes
 * that differential-parsing gap without needing a bespoke RFC-3986 authority parser.
 *
 * @param remoteUrl - The remote URL a git network operation would connect to.
 * @returns The lowercased hostname, or null when no host can be extracted (for example a bare
 *   local filesystem path, or a URL containing a backslash) — callers treat a null host as
 *   deny-by-default.
 */
export function extractRemoteHost(remoteUrl: string): string | null {
  if (remoteUrl.includes('\\')) return null;

  if (remoteUrl.includes('://')) {
    try {
      const { hostname } = new URL(remoteUrl);
      return hostname.length > 0 ? hostname.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  // Conservative fallback, not a full scp-syntax parser: this only needs to recognize the
  // ordinary `[user@]host:path` shape. Anything odder — a second `@`, a bracketed IPv6 literal —
  // either fails to match (denied outright) or yields a garbage "host" string that then fails
  // the allowlist compare; either way it fails safe rather than extracting an attacker-chosen host.
  const scpLikeMatch = /^(?:[^@/]+@)?([^:/]+):/.exec(remoteUrl);
  return scpLikeMatch ? scpLikeMatch[1].toLowerCase() : null;
}

/**
 * Checks a hostname against the configured allowlist, case-insensitively and by exact match
 * only — no wildcards or subdomain matching, so an operator who wants to permit a subdomain
 * lists it explicitly.
 *
 * @param host - The hostname to check.
 * @param allowedHosts - The configured egress allowlist (`git.egress.allowedHosts`).
 * @returns True if `host` is present in `allowedHosts`.
 */
export function isHostAllowed(host: string, allowedHosts: readonly string[]): boolean {
  const normalizedHost = host.toLowerCase();
  return allowedHosts.some((allowedHost) => allowedHost.toLowerCase() === normalizedHost);
}

/** Parses a dotted-decimal IPv4 literal into its four octets, or null if `address` is not one. */
function parseIPv4Octets(address: string): [number, number, number, number] | null {
  const parts = address.split('.');
  if (parts.length !== 4) return null;

  const octets = parts.map(Number);
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null;
  return [octets[0], octets[1], octets[2], octets[3]];
}

/**
 * Cloud host-service addresses a virtual machine reaches without leaving its host: instance metadata
 * (which hands out the machine's cloud credentials), the provider's DNS resolver, and Azure's
 * WireServer. Each is listed from the provider's own documentation:
 *
 * - `169.254.169.254` — AWS, GCP, Azure, Oracle Cloud and most others (already link-local);
 * - `fd00:ec2::254` — the AWS instance metadata service over IPv6, and `fd00:ec2::253` the AWS
 *   (Route 53) DNS resolver over IPv6;
 * - `fd20:ce::254` — the GCP metadata server on IPv6-only instances;
 * - `fd00:c1::a9fe:a9fe` — the Oracle Cloud metadata service on IPv6-only VNICs;
 * - `168.63.129.16` — Azure's WireServer, a "virtual public IP address" in every region;
 * - `100.100.100.200` — the Alibaba Cloud ECS metadata service.
 *
 * The IPv6 ones sit inside unique-local space and the Alibaba one inside CGNAT space, both of which a
 * user-named Data Center server may legitimately use; and the WireServer looks public. So no range
 * rule refuses them, and they are refused by exact address instead — in every IPv6 form that embeds
 * an IPv4 one too.
 */
const CLOUD_HOST_SERVICE_ADDRESSES: readonly string[] = [
  'fd00:ec2::254',
  'fd00:ec2::253',
  'fd20:ce::254',
  'fd00:c1::a9fe:a9fe',
  '168.63.129.16',
  '100.100.100.200',
];

/** Whether two 16-byte addresses are the same. */
function sameBytes(left: readonly number[], right: readonly number[]): boolean {
  return left.length === right.length && left.every((byte, index) => byte === right[index]);
}

/**
 * Whether an address is one of the {@link CLOUD_HOST_SERVICE_ADDRESSES}, directly or embedded in an
 * IPv6 translation form (IPv4-mapped, NAT64, IPv4-compatible, 6to4).
 *
 * @param address - A resolved IPv4 or IPv6 literal.
 * @returns True when the address reaches a cloud host service.
 */
export function isCloudHostServiceAddress(address: string): boolean {
  const bytes = toSixteenBytes(address);
  if (bytes === null) return false;
  const hextets = parseIPv4Octets(address) === null ? parseIPv6Hextets(address) : null;
  const embedded = hextets === null ? null : embeddedIPv4(hextets);
  const candidates = embedded === null ? [bytes] : [bytes, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF, ...embedded]];
  return CLOUD_HOST_SERVICE_BYTES.some((service) => candidates.some((candidate) => sameBytes(service, candidate)));
}

/** Reports whether an IPv4 address (given as its four octets) is private, loopback, or link-local. */
function isPrivateOrLinkLocalIPv4([a, b]: readonly [number, number, number, number]): boolean {
  if (a === 0) return true; // "this network" (RFC 791)
  if (a === 10) return true; // RFC 1918 private
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local (includes the cloud metadata address)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918 private
  if (a === 192 && b === 168) return true; // RFC 1918 private
  if (a === 100 && b >= 64 && b <= 127) return true; // shared address space / CGNAT (RFC 6598)
  return false;
}

/** Parses a colon-separated run of 1-to-4-digit hex hextets into their numeric values, or null if any group is malformed. An empty string yields an empty list (the side of a `::` gap). */
function parseHextetGroup(group: string): number[] | null {
  if (group === '') return [];
  const parsed: number[] = [];
  for (const hextet of group.split(':')) {
    if (!/^[0-9a-f]{1,4}$/.test(hextet)) return null;
    parsed.push(Number.parseInt(hextet, 16));
  }
  return parsed;
}

/**
 * Expands any valid IPv6 literal — compressed (`::1`), fully written out
 * (`0:0:0:0:0:0:0:1`), zero-padded (`0000:...:0001`), or carrying a trailing dotted-quad IPv4
 * tail (`::ffff:127.0.0.1`) — into its eight numeric hextets, or null when `address` is not a
 * parseable IPv6 literal. Classifying from the parsed hextets rather than the literal's surface
 * form means the DNS-rebinding guard never depends on how the resolver happened to format its
 * answer.
 */
function parseIPv6Hextets(
  address: string,
): [number, number, number, number, number, number, number, number] | null {
  let normalized = address.toLowerCase();

  // Fold a trailing dotted-quad IPv4 tail (the low 32 bits of an IPv4-in-IPv6 embedding) into two
  // hex hextets first, so the remainder is a pure colon-separated hextet string.
  if (normalized.includes('.')) {
    const lastColonIndex = normalized.lastIndexOf(':');
    if (lastColonIndex === -1) return null; // a dotted literal with no colon is not IPv6
    const octets = parseIPv4Octets(normalized.slice(lastColonIndex + 1));
    if (!octets) return null;
    const highGroup = ((octets[0] << 8) | octets[1]).toString(16);
    const lowGroup = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColonIndex + 1)}${highGroup}:${lowGroup}`;
  }

  const compressionParts = normalized.split('::');
  if (compressionParts.length > 2) return null; // at most one `::` gap is legal

  let hextets: number[];
  if (compressionParts.length === 2) {
    const head = parseHextetGroup(compressionParts[0]);
    const tail = parseHextetGroup(compressionParts[1]);
    if (!head || !tail) return null;
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null; // a `::` must stand in for at least one all-zero group
    hextets = [...head, ...Array.from({ length: missing }, () => 0), ...tail];
  } else {
    const parsed = parseHextetGroup(normalized);
    if (!parsed) return null;
    hextets = parsed;
  }

  if (hextets.length !== 8) return null;
  return [hextets[0], hextets[1], hextets[2], hextets[3], hextets[4], hextets[5], hextets[6], hextets[7]];
}

/**
 * Reports whether a resolved address is a recognizable IPv4 or IPv6 literal at all. An address
 * the parsers cannot make sense of is not something the classifier below can reason about, so the
 * egress guard treats it as un-validatable and rejects it (fail closed) rather than assuming it is
 * a safe public address.
 *
 * @param address - The resolved address literal to classify.
 * @returns True only if `address` parses as a valid IPv4 or IPv6 literal.
 */
export function isRecognizableIpLiteral(address: string): boolean {
  return parseIPv4Octets(address) !== null || parseIPv6Hextets(address) !== null;
}

/**
 * Reports whether a resolved IP address (IPv4 or IPv6, any literal form `dns.lookup` returns)
 * is private, loopback, link-local, or otherwise not a legitimate public remote — the
 * DNS-rebinding guard applied even to an allowlisted hostname.
 *
 * This answers only the private/link-local question for a parseable IP literal; an address that
 * is not a recognizable IP literal returns false here (it is not private) and is rejected
 * separately by the egress guard via {@link isRecognizableIpLiteral}.
 *
 * @param address - The resolved IP address literal.
 * @returns True if the address is private/link-local/loopback/unspecified.
 */
export function isPrivateOrLinkLocalAddress(address: string): boolean {
  if (isCloudHostServiceAddress(address)) return true;
  const ipv4Octets = parseIPv4Octets(address);
  if (ipv4Octets) return isPrivateOrLinkLocalIPv4(ipv4Octets);

  const hextets = parseIPv6Hextets(address);
  if (!hextets) return false;
  const [first, second, third, fourth, fifth, sixth, seventh, eighth] = hextets;

  // Link-local and unique-local are decided by the first hextet alone, in any literal form.
  if (first >= 0xFE_80 && first <= 0xFE_BF) return true; // fe80::/10
  if (first >= 0xFC_00 && first <= 0xFD_FF) return true; // fc00::/7

  const highGroupsZero = first === 0 && second === 0 && third === 0 && fourth === 0 && fifth === 0;
  if (highGroupsZero && sixth === 0 && seventh === 0 && eighth === 0) return true; // unspecified ::
  if (highGroupsZero && sixth === 0 && seventh === 0 && eighth === 1) return true; // loopback ::1

  // IPv4-in-IPv6 embeddings carry an IPv4 in their low 32 bits that a NAT64/translation-capable
  // resolver can route internally, so a private/loopback IPv4 embedded in any of them must be
  // treated as private: IPv4-mapped (`::ffff:0:0/96`), the NAT64 well-known prefix (`64:ff9b::/96`),
  // and the deprecated IPv4-compatible (`::a.b.c.d`) form.
  const isIPv4Mapped = highGroupsZero && sixth === 0xFF_FF;
  const isNat64 = first === 0x00_64 && second === 0xFF_9B && third === 0 && fourth === 0 && fifth === 0 && sixth === 0;
  const isIPv4Compatible = highGroupsZero && sixth === 0;
  if (isIPv4Mapped || isNat64 || isIPv4Compatible) {
    const embeddedIPv4: [number, number, number, number] = [
      (seventh >> 8) & 0xFF,
      seventh & 0xFF,
      (eighth >> 8) & 0xFF,
      eighth & 0xFF,
    ];
    return isPrivateOrLinkLocalIPv4(embeddedIPv4);
  }

  return false;
}

/**
 * Reports whether `address` is exactly loopback: `127.0.0.0/8` or `::1`. Deliberately narrower than
 * {@link isPrivateOrLinkLocalAddress} — IPv4-mapped and other embedded forms are NOT loopback here,
 * so the development loopback exemption can never be reached through an alternate literal.
 *
 * @param address - The resolved address literal.
 * @returns True only for a plain IPv4 `127/8` or IPv6 `::1` literal.
 */
export function isLoopbackAddress(address: string): boolean {
  const ipv4Octets = parseIPv4Octets(address);
  if (ipv4Octets) return ipv4Octets[0] === 127;
  const hextets = parseIPv6Hextets(address);
  return hextets !== null && hextets.slice(0, 7).every((hextet) => hextet === 0) && hextets[7] === 1;
}

/**
 * How a user-supplied Bitbucket Data Center server's resolved address is treated:
 * - `public` — an ordinary internet address;
 * - `private` — an internal network the exemption deliberately reaches (RFC 1918, CGNAT, IPv6
 *   unique-local);
 * - `refused` — never contacted on a user's behalf: loopback, link-local (cloud metadata),
 *   unspecified, multicast, reserved, an administrator deny CIDR, or an unrecognizable answer.
 */
export type UserServerAddressClass = 'public' | 'private' | 'refused';

/** An IPv4 or IPv6 network, held as a 16-byte (IPv4-mapped for IPv4) prefix. */
export interface CidrBlock {
  /** The network address as 16 bytes; an IPv4 network is stored IPv4-mapped (`::ffff:a.b.c.d`). */
  readonly bytes: readonly number[];
  /** The prefix length over those 16 bytes (an IPv4 `/n` becomes `/96+n`). */
  readonly prefixLength: number;
}

/** An address as 16 bytes, IPv4 mapped into `::ffff:0:0/96`, or null when it is not an IP literal. */
function toSixteenBytes(address: string): number[] | null {
  const ipv4 = parseIPv4Octets(address);
  if (ipv4) return [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF, ...ipv4];
  const hextets = parseIPv6Hextets(address);
  if (!hextets) return null;
  return hextets.flatMap((hextet) => [(hextet >> 8) & 0xFF, hextet & 0xFF]);
}

/** {@link CLOUD_HOST_SERVICE_ADDRESSES} as 16-byte addresses; every entry is a valid literal. */
const CLOUD_HOST_SERVICE_BYTES: readonly (readonly number[])[] = CLOUD_HOST_SERVICE_ADDRESSES.flatMap((address) => {
  const bytes = toSixteenBytes(address);
  return bytes === null ? [] : [bytes];
});

/** Whether `bytes` falls inside `block`. */
function cidrContains(block: CidrBlock, bytes: readonly number[]): boolean {
  let remaining = block.prefixLength;
  for (let index = 0; index < 16 && remaining > 0; index += 1) {
    const bits = Math.min(8, remaining);
    const mask = (0xFF << (8 - bits)) & 0xFF;
    if ((bytes[index] & mask) !== (block.bytes[index] & mask)) return false;
    remaining -= bits;
  }
  return true;
}

/**
 * Parses an administrator deny CIDR (`10.20.0.0/16`, `fd00:1234::/32`).
 *
 * @param text - The CIDR as configured.
 * @returns The block, or null when `text` is not an IPv4 or IPv6 address with an in-range prefix.
 */
export function parseCidrBlock(text: string): CidrBlock | null {
  const parts = text.split('/');
  if (parts.length !== 2 || !/^\d{1,3}$/.test(parts[1])) return null;
  const prefix = Number(parts[1]);
  const isIPv4 = parseIPv4Octets(parts[0]) !== null;
  const bytes = toSixteenBytes(parts[0]);
  if (bytes === null || prefix > (isIPv4 ? 32 : 128)) return null;
  return { bytes, prefixLength: isIPv4 ? prefix + 96 : prefix };
}

/** The four octets two hextets spell. */
function octetsOf(high: number, low: number): [number, number, number, number] {
  return [(high >> 8) & 0xFF, high & 0xFF, (low >> 8) & 0xFF, low & 0xFF];
}

/**
 * The IPv4 address an IPv6 literal carries in a form a translator or tunnel can route — IPv4-mapped
 * (`::ffff:0:0/96`), NAT64 (`64:ff9b::/96`), IPv4-compatible (`::a.b.c.d`) or 6to4 (`2002::/16`) —
 * or null when it carries none.
 */
function embeddedIPv4(hextets: readonly number[]): [number, number, number, number] | null {
  const highZero = hextets.slice(0, 5).every((hextet) => hextet === 0);
  if (highZero && (hextets[5] === 0xFF_FF || hextets[5] === 0)) return octetsOf(hextets[6], hextets[7]);
  const isNat64 = hextets[0] === 0x00_64 && hextets[1] === 0xFF_9B && hextets.slice(2, 6).every((hextet) => hextet === 0);
  if (isNat64) return octetsOf(hextets[6], hextets[7]);
  if (hextets[0] === 0x20_02) return octetsOf(hextets[1], hextets[2]);
  return null;
}

/** Classifies an IPv4 address (as octets) for the user-server exemption. */
function classifyUserServerIPv4([a, b]: readonly number[]): UserServerAddressClass {
  if (a === 0 || a === 127) return 'refused'; // "this network", loopback
  if (a === 169 && b === 254) return 'refused'; // link-local, including cloud metadata
  if (a >= 224) return 'refused'; // multicast 224/4, reserved 240/4, broadcast
  if (a === 10) return 'private';
  if (a === 172 && b >= 16 && b <= 31) return 'private';
  if (a === 192 && b === 168) return 'private';
  if (a === 100 && b >= 64 && b <= 127) return 'private'; // CGNAT (RFC 6598)
  return 'public';
}

/**
 * Classifies one resolved address of a user-supplied Bitbucket Data Center server. Unlike the
 * allowlist path's {@link isPrivateOrLinkLocalAddress} (private means refused), this path reaches
 * private networks on purpose — so it must separate the ranges a company server lives on from the
 * ones that only ever reach this host itself or its cloud's metadata service. Every IPv6 form that
 * embeds an IPv4 address is judged by that IPv4 address, and administrator deny CIDRs are matched
 * against both.
 *
 * @param address - The resolved IPv4 or IPv6 literal.
 * @param denyCidrs - Networks the administrator fenced off (`ASCIIDOCOLLAB_GIT_USER_DATACENTER_DENY_CIDRS`).
 * @returns `refused`, `private` or `public` — an unrecognizable literal is `refused` (fail closed).
 */
export function classifyUserServerAddress(address: string, denyCidrs: readonly CidrBlock[]): UserServerAddressClass {
  const bytes = toSixteenBytes(address);
  if (bytes === null) return 'refused';
  const ipv4 = parseIPv4Octets(address);
  const hextets = ipv4 === null ? parseIPv6Hextets(address) : null;
  const embedded = hextets === null ? null : embeddedIPv4(hextets);
  const embeddedBytes = embedded === null ? null : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFF, 0xFF, ...embedded];
  const denied = denyCidrs.some(
    (block) => cidrContains(block, bytes) || (embeddedBytes !== null && cidrContains(block, embeddedBytes)),
  );
  if (denied || isCloudHostServiceAddress(address)) return 'refused';
  if (ipv4) return classifyUserServerIPv4(ipv4);
  if (hextets === null) return 'refused';

  const first = hextets[0];
  if (hextets.every((hextet) => hextet === 0)) return 'refused'; // unspecified ::
  if (hextets.slice(0, 7).every((hextet) => hextet === 0) && hextets[7] === 1) return 'refused'; // ::1
  if (first >= 0xFE_80 && first <= 0xFF_FF) return 'refused'; // link-local, site-local, multicast
  if (embedded) return classifyUserServerIPv4(embedded);
  if (first >= 0xFC_00 && first <= 0xFD_FF) return 'private'; // unique-local fc00::/7
  return 'public';
}

/**
 * The real {@link HostAddressResolver}: Node's own DNS resolution.
 *
 * @param host - The hostname to resolve.
 * @returns Every address it currently answers to.
 */
export async function lookupHostAddresses(host: string): Promise<readonly ResolvedHostAddress[]> {
  return dns.lookup(host, { all: true });
}

/** The names of this machine itself, the only ones plain HTTP is spoken to (a development git server). */
const LOOPBACK_NAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Whether a URL would carry the connection's token unencrypted to another machine. */
function sendsPlainHttpOverANetwork(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, hostname } = new URL(url);
  return protocol === 'http:' && !LOOPBACK_NAMES.has(hostname);
}

/**
 * Enforces the network egress allowlist for a git remote: deny-by-default unless `remoteUrl`'s
 * host is present in `allowedHosts`, AND (closing DNS-rebinding around an allowlisted hostname)
 * its resolved addresses are not private/link-local. The host check runs first and rejects
 * before any DNS resolution is attempted, so a disallowed host never causes any network activity
 * at all.
 *
 * This validates the resolved address at check time only — it does not pin the connection to
 * it. Whatever actually performs the git network operation (`git`/`curl`) re-resolves the
 * hostname independently when it connects, moments later, so a remote that changes its DNS
 * answer between this check and that connection (DNS rebinding) can still reach a different
 * address than the one validated here. Closing that fully requires forcing the eventual
 * connection to the exact address this function validated (for example via a resolve/connect-to
 * override), which is out of scope here; a caller wiring this into a real network operation
 * should either add that pinning or explicitly accept this residual TOCTOU window.
 *
 * @param remoteUrl - The remote URL a git network operation is about to contact.
 * @param allowedHosts - The configured egress allowlist (`git.egress.allowedHosts`).
 * @param resolveHost - Resolves a hostname to its addresses; defaults to real DNS resolution —
 *   overridable so a caller can simulate resolution without a real DNS lookup.
 * @param loopbackExemptHosts - Allowlisted hosts that may resolve to LOOPBACK (and only loopback —
 *   every other private address is still refused). Exists solely so a local development git server
 *   can stand in for a provider; empty by default, and the worker refuses to start in production
 *   with it set.
 * @returns Resolves if the remote host is allowed and safe to contact; otherwise rejects.
 * @throws {RemoteHostNotAllowedError} If the remote is a plain HTTP one, or its host is not
 *   allowlisted, cannot be resolved, or resolves to a private/link-local address.
 */
export async function assertRemoteHostAllowed(
  remoteUrl: string,
  allowedHosts: readonly string[],
  resolveHost: HostAddressResolver = lookupHostAddresses,
  loopbackExemptHosts: readonly string[] = [],
): Promise<void> {
  if (sendsPlainHttpOverANetwork(remoteUrl)) {
    throw new RemoteHostNotAllowedError('A remote is only contacted over HTTPS.', 'insecure_transport');
  }

  const host = extractRemoteHost(remoteUrl);
  // Never the raw URL in the message: one no host could be read from may still carry a
  // `user:token@` part, and the message reaches logs.
  if (host === null) {
    throw new RemoteHostNotAllowedError('The remote has no host the git egress allowlist can check.', 'not_allowlisted');
  }
  if (!isHostAllowed(host, allowedHosts)) {
    throw new RemoteHostNotAllowedError(
      `Remote host "${host}" is not in the configured git egress allowlist.`,
      'not_allowlisted',
    );
  }

  let addresses: readonly ResolvedHostAddress[];
  try {
    addresses = await resolveHost(host);
  } catch {
    throw new RemoteHostNotAllowedError(`Remote host "${host}" could not be resolved.`, 'unresolvable');
  }

  // Fail closed on an empty answer: with no address to validate the DNS-rebinding guard cannot run,
  // so a zero-address result is a rejection rather than a silent pass.
  if (addresses.length === 0) {
    throw new RemoteHostNotAllowedError(`Remote host "${host}" resolved to no addresses.`, 'unresolvable');
  }

  const loopbackExempt = isHostAllowed(host, loopbackExemptHosts);
  for (const { address } of addresses) {
    if (loopbackExempt && isLoopbackAddress(address)) continue;
    // Fail closed on anything that is not a recognizable IP literal: an address the parsers cannot
    // classify is un-validatable, so it is rejected rather than assumed to be a safe public address.
    if (!isRecognizableIpLiteral(address) || isPrivateOrLinkLocalAddress(address)) {
      throw new RemoteHostNotAllowedError(
        `Remote host "${host}" resolved to a private, link-local, or unrecognized address, which is not permitted.`,
        'private_address',
      );
    }
  }
}
