import { isGitBranchName } from '../../../src/value-objects/git/git-branch-name';

describe('isGitBranchName', () => {
  test.each(['main', 'feature/outline', 'release-1.2', 'équipe/révision', 'a@b', '+topic', 'abc1234', 'refs', 'head'])(
    'accepts %p',
    (name) => {
      expect(isGitBranchName(name)).toBe(true);
    },
  );

  test.each([
    ['nothing', ''],
    ['an option', '-f'],
    ['the checked-out commit', 'HEAD'],
    ['its short form', '@'],
    ['a full commit hash', 'a1'.repeat(20)],
    ['a full SHA-256 commit hash', 'a1'.repeat(32)],
    ['an ancestor', 'main~2'],
    ['a parent', 'main^'],
    ['an earlier state', 'main@{1}'],
    ['a range', 'main..topic'],
    ['a refspec', 'main:other'],
    ['a glob', 'top*'],
    ['a glob question mark', 'top?c'],
    ['a glob set', 'top[ic'],
    ['a backslash', String.raw`a\b`],
    ['a space', 'a b'],
    ['a control character', 'a\nb'],
    ['a delete character', 'a\u007Fb'],
    ['a leading slash', '/main'],
    ['a trailing slash', 'main/'],
    ['an empty component', 'a//b'],
    ['a hidden component', 'a/.git'],
    ['a lock file', 'topic.lock/x'],
    ['a trailing dot', 'main.'],
    ['a name longer than a file name', 'a'.repeat(245)],
  ])('refuses %s', (_label, name) => {
    expect(isGitBranchName(name)).toBe(false);
  });
});
