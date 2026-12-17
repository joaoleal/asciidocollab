import { isValidGitRemoteUrl } from '../../../src/value-objects/git/git-remote-url';

describe('isValidGitRemoteUrl', () => {
  test.each([
    'https://github.com/acme/handbook.git',
    'https://bitbucket.example.com:7990/scm/DOCS/handbook.git',
    'git@github.com:acme/handbook.git',
    'http://127.0.0.1:4120/handbook.git',
    'http://localhost/handbook.git',
    'http://[::1]:4120/handbook.git',
  ])('accepts %p', (url) => {
    expect(isValidGitRemoteUrl(url)).toBe(true);
  });

  test.each([
    ['a plain HTTP remote', 'http://gitlab.example.com/acme/handbook.git'],
    ['one in capitals', 'HTTP://gitlab.example.com/acme/handbook.git'],
    ['a host that only starts like loopback', 'http://127.0.0.1.example.com/handbook.git'],
    ['a loopback address used as a username', 'http://127.0.0.1:80@example.com/handbook.git'],
    ['another transport', 'file:///srv/handbook.git'],
    ['a program', 'ext::sh -c id'],
    ['whitespace', 'https://github.com/acme/hand book.git'],
    ['a shell metacharacter', 'https://github.com/acme/handbook.git;id'],
  ])('refuses %s', (_label, url) => {
    expect(isValidGitRemoteUrl(url)).toBe(false);
  });
});
