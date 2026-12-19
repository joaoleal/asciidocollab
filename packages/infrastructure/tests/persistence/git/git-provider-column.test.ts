import { GitProvider } from '@asciidocollab/domain';
import { fromGitProviderColumn, toGitProviderColumn } from '../../../src/persistence/git/git-provider-column';

describe('GitProvider column mapping', () => {
  it.each([
    ['github', 'GITHUB'],
    ['gitlab', 'GITLAB'],
    ['bitbucket', 'BITBUCKET'],
    ['bitbucket-datacenter', 'BITBUCKET_DATACENTER'],
  ])('round-trips %s through the stored %s value', (name, column) => {
    expect(toGitProviderColumn(GitProvider.create(name))).toBe(column);
    expect(fromGitProviderColumn(column).value).toBe(name);
  });

  it('an existing BITBUCKET row still reads back as Bitbucket Cloud', () => {
    expect(fromGitProviderColumn('BITBUCKET').strategy.displayName).toBe('Bitbucket Cloud');
  });

  it('refuses a stored value no provider maps to rather than guessing one', () => {
    expect(() => fromGitProviderColumn('GITEA')).toThrow('Unknown stored GitProvider value "GITEA"');
  });
});
