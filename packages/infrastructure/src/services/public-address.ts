import { BlockList, isIPv4, isIPv6 } from 'node:net';

/** IPv4 networks that are not the public internet: private, shared, loopback, link-local, multicast, reserved and documentation ones. */
const OTHER_IPV4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
  // Azure answers its virtual machines' host services on this address, which looks public.
  ['168.63.129.16', 32],
];

/**
 * Networks inside the global unicast range that are not ordinary hosts: protocol assignments with Teredo tunnels
 * and benchmarking, documentation, and 6to4, which carries an IPv4 address.
 */
const OTHER_GLOBAL_IPV6: ReadonlyArray<readonly [string, number]> = [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
];

const notPublicIPv4 = new BlockList();
for (const [network, prefix] of OTHER_IPV4) notPublicIPv4.addSubnet(network, prefix, 'ipv4');

const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');

const notPublicIPv6 = new BlockList();
for (const [network, prefix] of OTHER_GLOBAL_IPV6) notPublicIPv6.addSubnet(network, prefix, 'ipv6');

/**
 * Tells whether an address belongs to an ordinary host on the public internet. IPv6 is judged by what is allowed, the
 * global unicast range, so loopback, unique-local, link-local, multicast and every form that carries an IPv4 address
 * (mapped, compatible, NAT64) are refused without being listed, whatever address they carry.
 *
 * @param address - An address as a resolver returns it.
 * @returns True for a public address; false for any other, and for text that is not an address or names a zone.
 */
export function isPublicAddress(address: string): boolean {
  if (isIPv4(address)) return !notPublicIPv4.check(address, 'ipv4');
  if (!isIPv6(address) || address.includes('%')) return false;
  return globalIPv6.check(address, 'ipv6') && !notPublicIPv6.check(address, 'ipv6');
}
