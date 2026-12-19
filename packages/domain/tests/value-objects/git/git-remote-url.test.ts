import { gitRemoteUrlCarriesCredentials, isValidGitRemoteUrl } from '../../../src/value-objects/git/git-remote-url';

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
    ['a user name and token', 'https://octocat:ghp_secret@github.com/acme/handbook.git'],
    ['a user name alone', 'https://octocat@bitbucket.org/acme/handbook.git'],
    ['a token as the user name', 'https://ghp_secret@github.com/acme/handbook.git'],
    ['a password on a loopback development server', 'http://dev:secret@localhost/handbook.git'],
  ])('refuses %s', (_label, url) => {
    expect(isValidGitRemoteUrl(url)).toBe(false);
  });
});

describe('gitRemoteUrlCarriesCredentials', () => {
  test.each([
    'https://octocat:ghp_secret@github.com/acme/handbook.git',
    'https://octocat@bitbucket.org/acme/handbook.git',
    'https://:ghp_secret@github.com/acme/handbook.git',
    'HTTPS://octocat@github.com/acme/handbook.git',
    'https://octocat:ghp_secret@github.com',
  ])('finds a user name or password in %p', (url) => {
    expect(gitRemoteUrlCarriesCredentials(url)).toBe(true);
  });

  test.each([
    'https://github.com/acme/handbook.git',
    'https://github.com/acme/hand@book.git',
    'https://bitbucket.example.com:7990/scm/DOCS/handbook.git',
    'git@github.com:acme/handbook.git',
  ])('finds none in %p', (url) => {
    expect(gitRemoteUrlCarriesCredentials(url)).toBe(false);
  });
});
