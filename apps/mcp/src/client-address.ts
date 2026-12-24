/** @file The key under which a client address is counted. */
import { isIP } from 'node:net';

/**
 * Reads groups written one after another.
 *
 * @param part - What stands on one side of a `::`, possibly nothing.
 * @returns Their numbers.
 */
function numbersOf(part: string): number[] {
  return part === '' ? [] : part.split(':').map((group) => Number.parseInt(group, 16));
}

/**
 * Reads the eight groups of an IPv6 address.
 *
 * @param address - A valid IPv6 address, in any spelling.
 * @returns The groups as numbers.
 */
function groupsOf(address: string): number[] {
  // The URL parser gives one spelling to every form, a dotted IPv4 tail included; it takes no zone.
  const plain = new URL(`http://[${address.split('%', 1)[0]}]`).hostname.slice(1, -1);
  const [head = '', tail] = plain.split('::');
  const before = numbersOf(head);
  const after = numbersOf(tail ?? '');
  return [...before, ...Array.from({ length: 8 - before.length - after.length }, () => 0), ...after];
}

/**
 * Gives the key a client is counted under. One IPv6 customer holds a /64 at least, so counting single
 * IPv6 addresses would let anyone start afresh with each request; an IPv4 address mapped into IPv6 is
 * counted as the IPv4 address it is.
 *
 * @param address - The client address as this server worked it out.
 * @returns The IPv4 address, the IPv6 /64, or what was given when it is no address.
 */
export function addressKey(address: string): string {
  if (isIP(address) !== 6) return address;
  const groups = groupsOf(address);
  const [marker, high = 0, low = 0] = groups.slice(5);
  if (marker === 65_535 && groups.slice(0, 5).every((group) => group === 0)) {
    return [high, low].flatMap((group) => [Math.floor(group / 256), group % 256]).join('.');
  }
  return `${groups.slice(0, 4).map((group) => group.toString(16)).join(':')}::/64`;
}
