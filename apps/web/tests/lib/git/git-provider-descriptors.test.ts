import { GIT_PROVIDERS, GIT_PROVIDERS_ACCEPTING_ACCOUNT_USERNAME } from '@asciidocollab/shared';
import {
  GIT_PROVIDER_DESCRIPTORS,
  detectGitProviderFromRemoteUrl,
  remoteNeedsProviderChoice,
  accountUsernameMissing,
  normalizedAccountUsername,
  remoteUrlProblem,
} from '@/lib/git/git-provider-descriptors';

describe('GIT_PROVIDER_DESCRIPTORS', () => {
  it('describes every provider the server accepts', () => {
    expect(Object.keys(GIT_PROVIDER_DESCRIPTORS).toSorted()).toEqual([...GIT_PROVIDERS].toSorted());
  });

  it('names the two Bitbucket products apart, keeping `bitbucket` as Bitbucket Cloud', () => {
    expect(GIT_PROVIDER_DESCRIPTORS.bitbucket.label).toBe('Bitbucket Cloud');
    expect(GIT_PROVIDER_DESCRIPTORS['bitbucket-datacenter'].label).toBe('Bitbucket Data Center');
  });

  it('offers a token type that asks for an account username exactly where the server accepts one', () => {
    const asking = GIT_PROVIDERS.filter((provider) =>
      (GIT_PROVIDER_DESCRIPTORS[provider].tokenKinds?.kinds ?? []).some((kind) => kind.asksAccountUsername),
    );
    expect(asking).toEqual([...GIT_PROVIDERS_ACCEPTING_ACCOUNT_USERNAME]);
  });

  it('lets a Data Center user say which kind of HTTP access token they hold, defaulting to their own', () => {
    const tokenKinds = GIT_PROVIDER_DESCRIPTORS['bitbucket-datacenter'].tokenKinds;
    expect(tokenKinds?.legend).toBe('Token type');
    expect(tokenKinds?.kinds.map((kind) => [kind.label, kind.asksAccountUsername])).toEqual([
      ['Personal token (mine)', true],
      ['Project or repository token', false],
    ]);
    expect(tokenKinds?.defaultKind).toBe('personal');
    expect(tokenKinds?.accountUsernameLabel).toBe('Your Bitbucket username');
  });

  it('offers no token type where every token signs in the same way', () => {
    expect(GIT_PROVIDER_DESCRIPTORS.github.tokenKinds).toBeNull();
    expect(GIT_PROVIDER_DESCRIPTORS.gitlab.tokenKinds).toBeNull();
    expect(GIT_PROVIDER_DESCRIPTORS.bitbucket.tokenKinds).toBeNull();
  });

  it('offers a URL placeholder shaped like each provider’s own clone URLs', () => {
    expect(GIT_PROVIDER_DESCRIPTORS.github.remoteUrlPlaceholder).toContain('github.com');
    expect(GIT_PROVIDER_DESCRIPTORS.gitlab.remoteUrlPlaceholder).toContain('gitlab.com');
    expect(GIT_PROVIDER_DESCRIPTORS.bitbucket.remoteUrlPlaceholder).toContain('bitbucket.org');
    expect(GIT_PROVIDER_DESCRIPTORS['bitbucket-datacenter'].remoteUrlPlaceholder).toMatch(/^https:\/\/[^/]+\/scm\//);
  });

  it('points Bitbucket Cloud at API tokens and Data Center at HTTP access tokens', () => {
    expect(GIT_PROVIDER_DESCRIPTORS.bitbucket.tokenGuide.href).toBe(
      'https://support.atlassian.com/bitbucket-cloud/docs/create-an-api-token/',
    );
    expect(GIT_PROVIDER_DESCRIPTORS['bitbucket-datacenter'].tokenGuide.href).toBe(
      'https://confluence.atlassian.com/bitbucketserver/http-access-tokens-939515499.html',
    );
  });

  it('names, for every provider, the permission that lets the server register a push webhook', () => {
    expect(GIT_PROVIDER_DESCRIPTORS.github.webhookPermissionHint).toContain('admin:repo_hook');
    expect(GIT_PROVIDER_DESCRIPTORS.gitlab.webhookPermissionHint).toContain('Maintainer');
    expect(GIT_PROVIDER_DESCRIPTORS.gitlab.webhookPermissionHint).toContain('api');
    expect(GIT_PROVIDER_DESCRIPTORS.bitbucket.webhookPermissionHint).toMatch(/webhook/i);
    expect(GIT_PROVIDER_DESCRIPTORS['bitbucket-datacenter'].webhookPermissionHint).toMatch(/admin/i);
  });

  it('tells Bitbucket Cloud API token holders which scopes give them live updates, rather than ruling API tokens out', () => {
    const hint = GIT_PROVIDER_DESCRIPTORS.bitbucket.webhookPermissionHint;
    for (const scope of ['read:webhook:bitbucket', 'write:webhook:bitbucket', 'delete:webhook:bitbucket']) {
      expect(hint).toContain(scope);
    }
    expect(hint).not.toMatch(/not used for webhooks/i);
  });

  it('reuses the Bitbucket mark for Data Center rather than inventing one', () => {
    expect(GIT_PROVIDER_DESCRIPTORS['bitbucket-datacenter'].iconPath).toBe(GIT_PROVIDER_DESCRIPTORS.bitbucket.iconPath);
    expect(GIT_PROVIDER_DESCRIPTORS.github.iconPath).not.toBe(GIT_PROVIDER_DESCRIPTORS.gitlab.iconPath);
    expect(GIT_PROVIDER_DESCRIPTORS.github.iconPath).not.toBe(GIT_PROVIDER_DESCRIPTORS.bitbucket.iconPath);
  });
});

describe('detectGitProviderFromRemoteUrl', () => {
  it.each([
    ['https://github.com/acme/handbook.git', 'github'],
    ['https://GitHub.com/acme/handbook', 'github'],
    ['git@github.com:acme/handbook.git', 'github'],
    ['https://gitlab.com/group/sub/project.git', 'gitlab'],
    ['https://bitbucket.org/workspace/repo.git', 'bitbucket'],
    ['https://jsmith@bitbucket.org/workspace/repo.git', 'bitbucket'],
    ['git@bitbucket.org:workspace/repo.git', 'bitbucket'],
    ['https://bitbucket.example.com/scm/docs/handbook.git', 'bitbucket-datacenter'],
    ['https://git.example.com:7990/bitbucket/scm/docs/handbook.git', 'bitbucket-datacenter'],
    ['  https://bitbucket.example.com/scm/docs/handbook.git  ', 'bitbucket-datacenter'],
    // A GitHub account called `scm` is still GitHub: the public host decides before the path does.
    ['https://github.com/scm/handbook.git', 'github'],
  ])('recognizes %p as %p', (url, expected) => {
    expect(detectGitProviderFromRemoteUrl(url)).toBe(expected);
  });

  it.each([
    ['an empty field', ''],
    ['a half-typed URL', 'https://bitb'],
    ['a self-hosted host without the Data Center /scm/ path', 'https://git.example.com/docs/handbook.git'],
    ['a repository merely named scm', 'https://git.example.com/docs/scm'],
    ['something that is not a URL at all', 'not a url'],
  ])('suggests nothing for %s', (_label, url) => {
    expect(detectGitProviderFromRemoteUrl(url)).toBeNull();
  });
});

describe('normalizedAccountUsername', () => {
  it('keeps a trimmed username for a personal Data Center token', () => {
    expect(normalizedAccountUsername('bitbucket-datacenter', 'personal', '  jsmith ')).toBe('jsmith');
  });

  it('drops a username typed before switching to a project or repository token, which authenticates as itself', () => {
    expect(normalizedAccountUsername('bitbucket-datacenter', 'project', 'jsmith')).toBeUndefined();
  });

  it('drops a blank username', () => {
    expect(normalizedAccountUsername('bitbucket-datacenter', 'personal', '   ')).toBeUndefined();
  });

  it('drops any username for a provider that takes none, even one left over from switching', () => {
    expect(normalizedAccountUsername('bitbucket', 'personal', 'jsmith')).toBeUndefined();
    expect(normalizedAccountUsername('github', 'personal', 'jsmith')).toBeUndefined();
  });
});

describe('accountUsernameMissing', () => {
  it('requires the username for a personal Data Center token', () => {
    expect(accountUsernameMissing('bitbucket-datacenter', 'personal', ' ')).toBe(true);
    expect(accountUsernameMissing('bitbucket-datacenter', 'personal', 'jsmith')).toBe(false);
  });

  it('requires nothing for a project or repository token or a provider that takes no username', () => {
    expect(accountUsernameMissing('bitbucket-datacenter', 'project', '')).toBe(false);
    expect(accountUsernameMissing('github', 'personal', '')).toBe(false);
  });
});

describe('remoteUrlProblem', () => {
  it.each([
    'https://bitbucket.corp.example/scm/DOCS/handbook.git',
    'https://bitbucket.corp.example:7990/bitbucket/scm/DOCS/handbook.git',
    '  https://Bitbucket.Corp.Example/scm/~jsmith/notes.git ',
  ])('accepts the Data Center clone URL %p, whose server is read from it', (remoteUrl) => {
    expect(remoteUrlProblem('bitbucket-datacenter', remoteUrl)).toBeNull();
  });

  it.each([
    ['a browse URL with no /scm/ path', 'https://bitbucket.corp.example/projects/DOCS/repos/handbook'],
    ['an /scm/ path missing its repository', 'https://bitbucket.corp.example/scm/DOCS'],
    ['an scp-style URL', 'git@bitbucket.corp.example:DOCS/handbook.git'],
  ])('explains the clone URL shape for %s', (_label, remoteUrl) => {
    expect(remoteUrlProblem('bitbucket-datacenter', remoteUrl)).toBe(
      'A Bitbucket Data Center clone URL looks like https://bitbucket.example.com/scm/PROJECT/repo.git — copy it from the repository’s Clone button.',
    );
  });

  it('says nothing about an empty field', () => {
    expect(remoteUrlProblem('bitbucket-datacenter', '  ')).toBeNull();
  });

  it('leaves the URL shape of a provider with a fixed server to the server', () => {
    expect(remoteUrlProblem('github', 'https://github.com/org')).toBeNull();
  });

  it.each(['http://gitlab.corp.example/docs/handbook.git', 'HTTP://github.com/org/repo.git', 'http://localhost.example/x.git'])(
    'asks for https:// instead of the plain HTTP address %p',
    (remoteUrl) => {
      expect(remoteUrlProblem('gitlab', remoteUrl)).toBe(
        'Use an https:// address. A plain http:// address would send your token unencrypted.',
      );
    },
  );

  // The server refuses these: a credential reaches git only on its own, never inside the address.
  it.each([
    ['github', 'https://octocat:ghp_inTheUrl@github.com/acme/handbook.git'],
    ['bitbucket', 'https://jsmith@bitbucket.org/workspace/repo.git'],
    ['bitbucket-datacenter', '  https://jsmith@Bitbucket.Corp.Example/scm/~jsmith/notes.git '],
    ['gitlab', 'http://dev:secret@localhost/handbook.git'],
  ] as const)('asks for the %s address without the user name or password in %p', (provider, remoteUrl) => {
    const problem = remoteUrlProblem(provider, remoteUrl);

    expect(problem).toBe(
      'Remove the user name or password from the address (the part before @). Your token goes in the token field.',
    );
    expect(problem).not.toContain('ghp_inTheUrl');
  });

  it('accepts a development server on this machine over plain HTTP', () => {
    expect(remoteUrlProblem('github', 'http://127.0.0.1:4120/handbook.git')).toBeNull();
  });
});

describe('remoteNeedsProviderChoice', () => {
  test.each([
    ['https://gitlab.internal/docs/handbook.git', true],
    ['https://github.example.com/acme/handbook.git', true],
    ['git@gitlab.internal:docs/handbook.git', true],
    ['https://github.com/acme/handbook.git', false],
    ['https://gitlab.com/group/project.git', false],
    ['https://bitbucket.org/workspace/repo.git', false],
    // A Data Center clone path is recognized, so it needs no choice.
    ['https://bitbucket.example.com/scm/docs/handbook.git', false],
    ['', false],
    ['not a url', false],
  ])('%s needs a choice: %s', (url, expected) => {
    expect(remoteNeedsProviderChoice(url)).toBe(expected);
  });
});
