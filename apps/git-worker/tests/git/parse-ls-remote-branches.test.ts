import { parseLsRemoteBranches } from '../../src/git/output-parsers.js';

/**
 * Unit tests for {@link parseLsRemoteBranches} against synthetic `git ls-remote --symref` text —
 * the real-git integration test (`remote-branch-listing.test.ts`) covers what a served remote
 * produces; this covers the shapes a host can send that a local fixture cannot easily reproduce.
 */
describe('parseLsRemoteBranches', () => {
  const sha = 'a'.repeat(40);

  it('reads the default branch from the HEAD symref line and sorts the branches', () => {
    const stdout = [
      'ref: refs/heads/main\tHEAD',
      `${sha}\tHEAD`,
      `${sha}\trefs/heads/zeta`,
      `${sha}\trefs/heads/main`,
      `${sha}\trefs/heads/feature/login`,
      '',
    ].join('\n');

    expect(parseLsRemoteBranches(stdout)).toEqual({
      defaultBranch: 'main',
      branches: ['feature/login', 'main', 'zeta'],
    });
  });

  it('reports no branches and no default for an empty remote that advertises nothing', () => {
    expect(parseLsRemoteBranches('')).toEqual({ defaultBranch: null, branches: [] });
  });

  it('keeps the unborn default branch an empty remote advertises, with no branches', () => {
    expect(parseLsRemoteBranches('ref: refs/heads/trunk\tHEAD\n')).toEqual({ defaultBranch: 'trunk', branches: [] });
  });

  it('ignores tags, pull-request refs, peeled entries, and symrefs other than HEAD', () => {
    const stdout = [
      `${sha}\trefs/tags/v1.0`,
      `${sha}\trefs/tags/v1.0^{}`,
      `${sha}\trefs/pull/1/head`,
      'ref: refs/heads/main\trefs/remotes/origin/HEAD',
      `${sha}\trefs/heads/main`,
    ].join('\n');

    expect(parseLsRemoteBranches(stdout)).toEqual({ defaultBranch: null, branches: ['main'] });
  });

  it('tolerates CRLF line endings and lists a branch only once', () => {
    const stdout = `${sha}\trefs/heads/main\r\n${sha}\trefs/heads/main\r\n`;

    expect(parseLsRemoteBranches(stdout)).toEqual({ defaultBranch: null, branches: ['main'] });
  });

  it('does not report a HEAD symref pointing outside refs/heads as a default branch', () => {
    expect(parseLsRemoteBranches('ref: refs/tags/v1\tHEAD\n')).toEqual({ defaultBranch: null, branches: [] });
  });
});
