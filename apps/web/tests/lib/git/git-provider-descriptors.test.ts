import { GIT_PROVIDERS, GIT_PROVIDERS_ACCEPTING_ACCOUNT_USERNAME } from '@asciidocollab/shared';
import {
  GIT_PROVIDER_DESCRIPTORS,
  detectGitProviderFromRemoteUrl,
  normalizedAccountUsername,
  normalizedServerUrl,
  serverUrlSuggestedByRemoteUrl,
} from '@/lib/git/git-provider-descriptors';

describe('GIT_PROVIDER_DESCRIPTORS', () => {
  it('describes every provider the server accepts', () => {
    expect(Object.keys(GIT_PROVIDER_DESCRIPTORS).toSorted()).toEqual([...GIT_PROVIDERS].toSorted());
  });

  it('names the two Bitbucket products apart, keeping `bitbucket` as Bitbucket Cloud', () => {
    expect(GIT_PROVIDER_DESCRIPTORS.bitbucket.label).toBe('Bitbucket Cloud');
    expect(GIT_PROVIDER_DESCRIPTORS['bitbucket-datacenter'].label).toBe('Bitbucket Data Center');
  });

  it('asks for an account username exactly where the server accepts one', () => {
    const asking = GIT_PROVIDERS.filter((provider) => GIT_PROVIDER_DESCRIPTORS[provider].accountUsername !== null);
    expect(asking).toEqual([...GIT_PROVIDERS_ACCEPTING_ACCOUNT_USERNAME]);
  });

  it('asks for the server URL only for Bitbucket Data Center, the one provider that lives anywhere', () => {
    const asking = GIT_PROVIDERS.filter((provider) => GIT_PROVIDER_DESCRIPTORS[provider].serverUrl !== null);
    expect(asking).toEqual(['bitbucket-datacenter']);
    expect(GIT_PROVIDER_DESCRIPTORS['bitbucket-datacenter'].serverUrl?.placeholder).toMatch(/^https:\/\//);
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
  it('keeps a trimmed username for a provider that takes one', () => {
    expect(normalizedAccountUsername('bitbucket-datacenter', '  jsmith ')).toBe('jsmith');
  });

  it('drops a blank username, so a project or repository token authenticates as itself', () => {
    expect(normalizedAccountUsername('bitbucket-datacenter', '   ')).toBeUndefined();
  });

  it('drops any username for a provider that takes none, even one left over from switching', () => {
    expect(normalizedAccountUsername('bitbucket', 'jsmith')).toBeUndefined();
    expect(normalizedAccountUsername('github', 'jsmith')).toBeUndefined();
  });
});

describe('normalizedServerUrl', () => {
  it('keeps a trimmed server URL for a provider that names its server', () => {
    expect(normalizedServerUrl('bitbucket-datacenter', '  https://bitbucket.corp.example ')).toBe('https://bitbucket.corp.example');
  });

  it('drops a blank server URL', () => {
    expect(normalizedServerUrl('bitbucket-datacenter', '  ')).toBeUndefined();
  });

  it('drops a server URL left over from switching to a provider that names none', () => {
    expect(normalizedServerUrl('github', 'https://bitbucket.corp.example')).toBeUndefined();
    expect(normalizedServerUrl('bitbucket', 'https://bitbucket.corp.example')).toBeUndefined();
  });
});

describe('serverUrlSuggestedByRemoteUrl', () => {
  it.each([
    ['https://bitbucket.corp.example/scm/DOCS/handbook.git', 'https://bitbucket.corp.example'],
    ['https://bitbucket.corp.example:7990/bitbucket/scm/DOCS/handbook.git', 'https://bitbucket.corp.example:7990/bitbucket'],
    ['  https://Bitbucket.Corp.Example:443/scm/~jsmith/notes.git ', 'https://bitbucket.corp.example'],
    ['https://jsmith@bitbucket.corp.example/scm/DOCS/handbook.git', 'https://bitbucket.corp.example'],
  ])('derives the server base from the Data Center clone URL %p', (remoteUrl, expected) => {
    expect(serverUrlSuggestedByRemoteUrl('bitbucket-datacenter', remoteUrl)).toBe(expected);
  });

  it.each([
    ['a URL with no /scm/ path', 'https://bitbucket.corp.example/projects/DOCS/repos/handbook'],
    ['a plain-HTTP clone URL, which the server would refuse anyway', 'http://bitbucket.corp.example/scm/DOCS/handbook.git'],
    ['an scp-style URL', 'git@bitbucket.corp.example:DOCS/handbook.git'],
    ['a half-typed URL', 'https://bitb'],
    ['an /scm/ path missing its repository', 'https://bitbucket.corp.example/scm/DOCS'],
  ])('suggests nothing for %s', (_label, remoteUrl) => {
    expect(serverUrlSuggestedByRemoteUrl('bitbucket-datacenter', remoteUrl)).toBeNull();
  });

  it('suggests nothing for a provider that names no server', () => {
    expect(serverUrlSuggestedByRemoteUrl('github', 'https://bitbucket.corp.example/scm/DOCS/handbook.git')).toBeNull();
  });
});
