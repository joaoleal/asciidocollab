import type { AgentReturnKind } from '@asciidocollab/primitives';

/**
 * Hosts a plain-`http` return address may name: the loopback addresses of RFC 8252 and `localhost`, which the
 * MCP authorization specification allows and native assistants register. Compared with the parsed host
 * as a whole, so `localhost.example.com` or `127.0.0.1.nip.io` never pass.
 */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** A canonical loopback address: its scheme and host, an optional port, and everything after them. */
const LOOPBACK_ADDRESS = /^(http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost))(?::([1-9]\d{0,4}))?(\/.*)$/;

/** Highest TCP port a loopback address may carry. */
const MAX_PORT = 65_535;

/** Where a consent sends access, in the words the consent page needs. */
export interface ReturnDestination {
  /** A website, or a program on the person's own computer. */
  readonly kind: AgentReturnKind;
  /** The host, with its port when the address names one. */
  readonly address: string;
}

/**
 * Tells whether a return address may be registered: canonical, with no fragment, wildcard or user
 * information, and either `https` or plain `http` to a loopback host (`127.0.0.1`, `[::1]` or `localhost`).
 *
 * @param value - The `redirect_uri` as registered.
 * @returns True when it may be registered.
 */
export function isRegistrableReturnAddress(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.href !== value) return false;
  if (value.includes('#') || value.includes('*') || url.username !== '' || url.password !== '') return false;
  if (url.protocol === 'https:') return url.hostname !== '';
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * Writes a loopback address without its port.
 *
 * @param value - Any address.
 * @returns The address without a port, or null when it is not a canonical loopback address.
 */
function withoutLoopbackPort(value: string): string | null {
  const parts = LOOPBACK_ADDRESS.exec(value);
  if (parts === null || (parts[2] !== undefined && Number(parts[2]) > MAX_PORT)) return null;
  return `${parts[1]}${parts[3]}`;
}

/**
 * Matches a requested return address against a registered one: character for character, except that the port of a
 * loopback address is ignored, because a program on a computer picks a free one when it starts (RFC 8252 §7.3).
 *
 * @param registered - An address that passed {@link isRegistrableReturnAddress}.
 * @param requested - The `redirect_uri` the agent sent.
 * @returns True when access may be sent to `requested`.
 */
export function returnAddressMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  const loopback = withoutLoopbackPort(registered);
  return loopback !== null && loopback === withoutLoopbackPort(requested);
}

/**
 * Says where a return address leads.
 *
 * @param value - An address that matched a registered one.
 * @returns The kind of place and its host.
 */
export function returnDestination(value: string): ReturnDestination {
  const url = new URL(value);
  return { kind: url.protocol === 'http:' ? 'this_computer' : 'web', address: url.host };
}

/**
 * Names the places a set of return addresses leads to, whatever their ports and paths. Two sets that name the same
 * places send access to the same parties.
 *
 * @param addresses - Registered return addresses.
 * @returns Each scheme and host once, in a fixed order.
 */
export function returnPlaces(addresses: readonly string[]): string[] {
  const places = addresses.map((address) => {
    const url = new URL(address);
    return `${url.protocol}//${url.protocol === 'http:' ? url.hostname : url.host}`;
  });
  return [...new Set(places)].toSorted();
}
