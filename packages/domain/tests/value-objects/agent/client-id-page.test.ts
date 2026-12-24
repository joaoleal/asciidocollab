import { ClientIdPage, ValidationError } from '../../../src';

const PAGE = 'https://agent.example.com/oauth/client.json';

describe('ClientIdPage', () => {
  it.each([PAGE, 'https://a.b/c', 'https://xn--bcher-kva.example/id', `https://agent.example.com/${'a'.repeat(486)}`])('accepts %s', (address) => {
    expect(ClientIdPage.create(address).value).toBe(address);
  });

  it.each([
    ['http', 'http://agent.example.com/id.json'],
    ['no path', 'https://agent.example.com'],
    ['only a slash as its path', 'https://agent.example.com/'],
    ['the default port written out', 'https://agent.example.com:443/id.json'],
    ['another port', 'https://agent.example.com:8443/id.json'],
    ['a query', 'https://agent.example.com/id.json?x=1'],
    ['an empty query', 'https://agent.example.com/id.json?'],
    ['a fragment', 'https://agent.example.com/id.json#x'],
    ['an empty fragment', 'https://agent.example.com/id.json#'],
    ['user information', 'https://user@agent.example.com/id.json'],
    ['empty user information', 'https://@agent.example.com/id.json'],
    ['a dot segment', 'https://agent.example.com/a/../id.json'],
    ['an encoded dot segment', 'https://agent.example.com/a/%2e%2e/id.json'],
    ['a host in capitals', 'https://Agent.example.com/id.json'],
    ['a space around it', ` ${PAGE}`],
    ['a line break inside it', 'https://agent.example.com/id\n.json'],
    ['an IPv4 address', 'https://93.184.216.34/id.json'],
    ['an IPv4 address in another notation', 'https://0x7f.1/id.json'],
    ['an IPv6 address', 'https://[2606:4700::1111]/id.json'],
    ['localhost', 'https://localhost/id.json'],
    ['a name under localhost', 'https://app.localhost/id.json'],
    ['a host without a dot', 'https://intranet/id.json'],
    ['a fully qualified host', 'https://agent.example.com./id.json'],
    ['an underscore in its host', 'https://my_agent.example.com/id.json'],
    ['more than 512 characters', `https://agent.example.com/${'a'.repeat(487)}`],
    ['a plain id', 'asciidocollab-cursor'],
    ['nothing', ''],
  ])('refuses an address with %s', (_case, address) => {
    expect(ClientIdPage.parse(address)).toBeNull();
    expect(() => ClientIdPage.create(address)).toThrow(ValidationError);
  });

  it('shows the host, keeping the end of one too long for a name', () => {
    expect(ClientIdPage.create(PAGE).displayName).toBe('agent.example.com');
    const long = ClientIdPage.create(`https://${'a'.repeat(60)}.evil.example/id`).displayName;
    expect(long).toHaveLength(60);
    expect(long).toMatch(/^…a+\.evil\.example$/);
  });

  it('equals only an address with the same text', () => {
    expect(ClientIdPage.create(PAGE).equals(ClientIdPage.create(PAGE))).toBe(true);
    expect(ClientIdPage.create(PAGE).equals(ClientIdPage.create(`${PAGE}x`))).toBe(false);
    expect(ClientIdPage.create(PAGE).equals(PAGE)).toBe(false);
  });
});
