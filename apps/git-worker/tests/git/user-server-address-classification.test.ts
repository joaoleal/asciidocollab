import {
  classifyUserServerAddress,
  parseCidrBlock,
  type CidrBlock,
} from '../../src/git/egress-allowlist.js';

function cidrs(...texts: string[]): CidrBlock[] {
  return texts.map((text) => {
    const block = parseCidrBlock(text);
    if (block === null) throw new Error(`test CIDR did not parse: ${text}`);
    return block;
  });
}

describe('classifyUserServerAddress', () => {
  it.each([
    ['127.0.0.1', 'loopback'],
    ['127.255.255.254', 'loopback, anywhere in 127/8'],
    ['::1', 'IPv6 loopback'],
    ['0:0:0:0:0:0:0:1', 'IPv6 loopback written out'],
    ['0.0.0.0', 'unspecified'],
    ['0.1.2.3', '"this network"'],
    ['::', 'IPv6 unspecified'],
    ['169.254.169.254', 'the cloud metadata address'],
    ['169.254.0.1', 'IPv4 link-local'],
    ['fe80::1', 'IPv6 link-local'],
    ['febf:ffff::1', 'the top of fe80::/10'],
    ['fec0::1', 'deprecated IPv6 site-local'],
    ['224.0.0.1', 'IPv4 multicast'],
    ['239.255.255.250', 'the top of IPv4 multicast'],
    ['ff02::1', 'IPv6 multicast'],
    ['240.0.0.1', 'reserved 240/4'],
    ['255.255.255.255', 'limited broadcast'],
    ['::ffff:127.0.0.1', 'IPv4-mapped loopback'],
    ['::ffff:7f00:1', 'IPv4-mapped loopback in hex'],
    ['::ffff:169.254.169.254', 'IPv4-mapped metadata address'],
    ['64:ff9b::a9fe:a9fe', 'NAT64-embedded metadata address'],
    ['::127.0.0.1', 'IPv4-compatible loopback'],
    ['2002:7f00:1::', '6to4-embedded loopback'],
    ['2002:a9fe:a9fe::1', '6to4-embedded metadata address'],
    ['not-an-address', 'an unrecognizable answer'],
    ['', 'an empty answer'],
    ['1.2.3', 'a truncated IPv4 literal'],
  ])('refuses %s (%s)', (address) => {
    expect(classifyUserServerAddress(address, [])).toBe('refused');
  });

  it.each([
    ['fd00:ec2::254', 'the AWS IPv6 instance metadata service'],
    ['fd00:0ec2:0:0:0:0:0:0254', 'the AWS IPv6 metadata service written out'],
    ['fd00:ec2::253', 'the AWS IPv6 DNS resolver'],
    ['fd20:ce::254', 'the GCP IPv6 metadata server'],
    ['fd00:c1::a9fe:a9fe', 'the Oracle Cloud IPv6 metadata service'],
    ['168.63.129.16', 'the Azure WireServer (a public-looking address)'],
    ['::ffff:168.63.129.16', 'an IPv4-mapped Azure WireServer'],
    ['100.100.100.200', 'the Alibaba Cloud metadata service (inside CGNAT space)'],
    ['64:ff9b::6464:64c8', 'a NAT64-embedded Alibaba Cloud metadata service'],
    ['2002:6464:64c8::1', 'a 6to4-embedded Alibaba Cloud metadata service'],
  ])('always refuses the cloud host service address %s (%s)', (address) => {
    expect(classifyUserServerAddress(address, [])).toBe('refused');
  });

  it('still reaches the unique-local and CGNAT networks those metadata addresses sit in', () => {
    expect(classifyUserServerAddress('fd00:ec2::1', [])).toBe('private');
    expect(classifyUserServerAddress('fd20:ce::1', [])).toBe('private');
    expect(classifyUserServerAddress('100.100.100.201', [])).toBe('private');
    expect(classifyUserServerAddress('168.63.129.17', [])).toBe('public');
  });

  it.each([
    ['10.0.0.1', 'RFC 1918 10/8'],
    ['10.255.255.255', 'the top of 10/8'],
    ['172.16.0.1', 'RFC 1918 172.16/12'],
    ['172.31.255.254', 'the top of 172.16/12'],
    ['192.168.1.10', 'RFC 1918 192.168/16'],
    ['100.64.0.1', 'CGNAT 100.64/10'],
    ['100.127.255.254', 'the top of CGNAT'],
    ['fd12:3456:789a::1', 'IPv6 unique-local'],
    ['fc00::1', 'the bottom of fc00::/7'],
    ['::ffff:10.1.2.3', 'IPv4-mapped private'],
    ['::ffff:a01:203', 'IPv4-mapped private in hex'],
    ['64:ff9b::c0a8:10a', 'NAT64-embedded private'],
  ])('allows %s (%s) as private', (address) => {
    expect(classifyUserServerAddress(address, [])).toBe('private');
  });

  it.each([
    ['8.8.8.8'],
    ['172.15.255.255'],
    ['172.32.0.1'],
    ['100.63.255.255'],
    ['100.128.0.1'],
    ['169.253.255.255'],
    ['2606:4700::1111'],
    ['::ffff:8.8.8.8'],
  ])('allows %s as public', (address) => {
    expect(classifyUserServerAddress(address, [])).toBe('public');
  });

  it('refuses any address inside an administrator deny CIDR, IPv4 or IPv6', () => {
    const deny = cidrs('10.20.0.0/16', 'fd00:1234::/32');
    expect(classifyUserServerAddress('10.20.3.4', deny)).toBe('refused');
    expect(classifyUserServerAddress('10.21.3.4', deny)).toBe('private');
    expect(classifyUserServerAddress('fd00:1234:5::1', deny)).toBe('refused');
    expect(classifyUserServerAddress('fd00:1235::1', deny)).toBe('private');
  });

  it('applies an IPv4 deny CIDR to every IPv6 form that embeds an address in it', () => {
    const deny = cidrs('10.20.0.0/16');
    expect(classifyUserServerAddress('::ffff:10.20.3.4', deny)).toBe('refused');
    expect(classifyUserServerAddress('64:ff9b::a14:304', deny)).toBe('refused');
    expect(classifyUserServerAddress('2002:a14:304::1', deny)).toBe('refused');
  });

  it('can deny a public range too', () => {
    expect(classifyUserServerAddress('203.0.113.7', cidrs('203.0.113.0/24'))).toBe('refused');
  });
});

describe('parseCidrBlock', () => {
  it.each(['10.0.0.0/8', '0.0.0.0/0', '192.168.1.1/32', 'fd00::/8', '::/0', '2001:db8::/128'])('parses %s', (text) => {
    expect(parseCidrBlock(text)).not.toBeNull();
  });

  it.each(['10.0.0.0', '10.0.0.0/33', 'fd00::/129', 'nonsense/8', '10.0.0.0/-1', '10.0.0.0/8/8', '10.0.0.0/ 8', ''])(
    'rejects %j',
    (text) => {
      expect(parseCidrBlock(text)).toBeNull();
    },
  );
});
