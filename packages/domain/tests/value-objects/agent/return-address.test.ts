import { returnAddressMatches, returnDestination, returnPlaces } from '../../../src';

describe('matching a return address', () => {
  it.each([
    ['http://127.0.0.1/cb', 'http://127.0.0.1:1/cb', true],
    ['http://127.0.0.1:33418/', 'http://127.0.0.1:5000/', true],
    ['http://[::1]/cb', 'http://[::1]:65535/cb', true],
    ['http://localhost/cb', 'http://127.0.0.1/cb', false],
    ['http://127.0.0.1/cb', 'http://127.0.0.1:65536/cb', false],
    ['http://127.0.0.1/cb', 'http://127.0.0.1:1/cb/', false],
    ['http://127.0.0.1/cb', 'http://127.0.0.1:1/cb?x=1', false],
    ['https://a.example/cb', 'https://a.example:444/cb', false],
    ['https://a.example/cb', 'https://a.example/cb', true],
  ])('registered %s, sent %s: %s', (registered, requested, matches) => {
    expect(returnAddressMatches(registered, requested)).toBe(matches);
  });
});

describe('describing return addresses', () => {
  it('tells a website from a program on this computer', () => {
    expect(returnDestination('https://a.example/cb')).toEqual({ kind: 'web', address: 'a.example' });
    expect(returnDestination('http://localhost:4000/cb')).toEqual({ kind: 'this_computer', address: 'localhost:4000' });
  });

  it('names each scheme and host once, without loopback ports or paths', () => {
    expect(returnPlaces(['https://b.example/x', 'http://127.0.0.1:1/a', 'http://127.0.0.1:2/b', 'https://a.example/y'])).toEqual([
      'http://127.0.0.1',
      'https://a.example',
      'https://b.example',
    ]);
  });
});
