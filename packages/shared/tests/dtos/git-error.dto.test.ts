import { GIT_ERROR_CODES, isGitErrorCode, parseChangesSinceOperation } from '../../src/dtos/git-error.dto';
import type { GitErrorCode, GitErrorDto } from '../../src/dtos/git-error.dto';

describe('git error codes', () => {
  test('is the exact, exhaustive vocabulary of typed git-sync errors', () => {
    expect(GIT_ERROR_CODES).toEqual([
      'repository_unreachable',
      'authentication_failed',
      'connection_expired',
      'already_connected',
      'non_fast_forward',
      'merge_conflict',
      'git_operation_in_progress',
      'insufficient_role',
      'nothing_staged',
      'empty_commit_message',
      'remote_already_initialized',
      'remote_history_rewritten',
      'unresolved_conflicts',
      'nothing_to_undo',
      'commit_already_pushed',
      'repository_too_large',
      'remote_host_not_allowed',
      'remote_host_private_address',
      'remote_access_denied',
      'remote_push_denied',
      'remote_repository_not_found',
      'remote_requires_https',
      'remote_url_has_credentials',
      'remote_address_not_permitted',
      'datacenter_servers_disabled',
      'not_bitbucket_datacenter_server',
      'needs_reattach',
      'changes_outdated',
      'changes_not_settled',
      'changed_since_operation',
      'conflicts_reopened',
      'landing_unfinished',
      'branch_exists_on_remote',
      'repository_has_reserved_names',
    ]);
  });

  test('every code is unique', () => {
    expect(new Set(GIT_ERROR_CODES).size).toBe(GIT_ERROR_CODES.length);
  });

  test('type guard accepts members and rejects non-members', () => {
    expect(isGitErrorCode('merge_conflict')).toBe(true);
    expect(isGitErrorCode('MERGE_CONFLICT')).toBe(false);
    expect(isGitErrorCode('not_a_code')).toBe(false);
  });

  test('already_connected narrows via isGitErrorCode and is part of the vocabulary', () => {
    expect(isGitErrorCode('already_connected')).toBe(true);
    expect(GIT_ERROR_CODES).toContain('already_connected');
  });

  test('remote_host_not_allowed is a distinct code from repository_unreachable', () => {
    expect(isGitErrorCode('remote_host_not_allowed')).toBe(true);
    expect(GIT_ERROR_CODES).toContain('repository_unreachable');
  });

  test('a token lacking access and a missing repository each have their own code', () => {
    expect(isGitErrorCode('remote_access_denied')).toBe(true);
    expect(isGitErrorCode('remote_repository_not_found')).toBe(true);
  });

  test('a user-named Bitbucket Data Center server has its own refusals', () => {
    expect(isGitErrorCode('remote_address_not_permitted')).toBe(true);
    expect(isGitErrorCode('datacenter_servers_disabled')).toBe(true);
    expect(isGitErrorCode('not_bitbucket_datacenter_server')).toBe(true);
  });

  test('GitErrorDto pairs a stable code with a safe, human-readable message', () => {
    const code: GitErrorCode = 'insufficient_role';
    const dto: GitErrorDto = { code, message: 'You do not have permission to perform this action.' };
    expect(dto.code).toBe('insufficient_role');
    expect(dto.message).not.toContain('internals');
  });
});

describe('what happened since an operation', () => {
  const DETAILS = {
    reason: 'commits',
    commits: [{ hash: 'abc', authorName: 'Rita', subject: 'Later work' }],
    commitCount: 1,
    paths: ['a.adoc'],
    pathCount: 1,
  };

  test('reads a well-formed payload, dropping anything it does not know', () => {
    expect(parseChangesSinceOperation({ ...DETAILS, internal: 'x' })).toEqual(DETAILS);
  });

  test.each([
    ['nothing', undefined],
    ['null', null],
    ['an unknown reason', { ...DETAILS, reason: 'weather' }],
    ['a missing count', { ...DETAILS, pathCount: undefined }],
    ['commits that are no list', { ...DETAILS, commits: 'abc' }],
    ['a malformed commit', { ...DETAILS, commits: [{ hash: 'abc' }] }],
    ['a commit that is no object', { ...DETAILS, commits: ['abc'] }],
    ['a path that is no text', { ...DETAILS, paths: [1] }],
  ])('rejects %s', (_name, payload) => {
    expect(parseChangesSinceOperation(payload)).toBeNull();
  });
});
