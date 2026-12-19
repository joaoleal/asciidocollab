import { describeChangedSince } from '@/lib/git/changed-since';
import { ApiError } from '@/lib/api/transport';

const NOTHING = { commits: [], commitCount: 0, paths: [], pathCount: 0 };
const RITA = { hash: 'abc', authorName: 'Rita', subject: 'Later work' };

function refused(details?: Record<string, unknown>) {
  return new ApiError(409, 'changed_since_operation', 'changed', undefined, details);
}

describe('explaining an undo refused over later work', () => {
  it.each([
    ['one commit', { ...NOTHING, reason: 'commits', commits: [RITA], commitCount: 1 }, 'Rita committed “Later work” after this pull'],
    ['several commits', { ...NOTHING, reason: 'commits', commits: [RITA], commitCount: 4 }, '4 commits were made after this pull, the latest “Later work” by Rita'],
    ['a moved branch', { ...NOTHING, reason: 'commits' }, 'the branch has moved on since this pull'],
    ['one file', { ...NOTHING, reason: 'files', paths: ['a.adoc'], pathCount: 1 }, 'a.adoc changed after this pull'],
    ['two files', { ...NOTHING, reason: 'files', paths: ['a.adoc', 'b.adoc'], pathCount: 2 }, 'a.adoc and b.adoc changed'],
    ['many files', { ...NOTHING, reason: 'files', paths: ['a', 'b', 'c', 'd'], pathCount: 12 }, 'a, b, c and 9 more files changed'],
    ['one file too many', { ...NOTHING, reason: 'files', paths: ['a', 'b', 'c', 'd'], pathCount: 4 }, 'a, b, c and 1 more file changed'],
    ['unnamed files', { ...NOTHING, reason: 'files' }, 'files changed after this pull'],
    ['another branch', { ...NOTHING, reason: 'branch' }, 'another branch was checked out after this pull'],
    ['a newer operation', { ...NOTHING, reason: 'newer_operation' }, 'somebody pulled or switched branches after this pull'],
  ])('names %s', (_name, details, expected) => {
    const text = describeChangedSince(refused(details), 'pull');
    expect(text).toContain(expected);
    expect(text).toContain('undoing would lose that work');
  });

  it('claims no lost work when there is merely no record', () => {
    const text = describeChangedSince(refused({ ...NOTHING, reason: 'unknown' }), 'branch switch');
    expect(text).toContain('no record of how this branch switch left the project');
    expect(text).not.toContain('would lose');
  });

  it('still explains a refusal without readable details', () => {
    expect(describeChangedSince(refused(), 'pull')).toContain('the project changed after this pull');
  });

  it('leaves every other failure to its own wording', () => {
    expect(describeChangedSince(new ApiError(409, 'nothing_to_undo', 'x'), 'pull')).toBeNull();
    expect(describeChangedSince(new Error('offline'), 'pull')).toBeNull();
  });
});
