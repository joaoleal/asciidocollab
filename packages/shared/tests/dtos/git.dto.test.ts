import {
  GIT_PROVIDERS,
  isGitProvider,
  remoteUrlCarriesCredentials,
  GIT_SYNC_STATUSES,
  isGitSyncStatus,
  PENDING_CHANGE_TYPES,
  isPendingChangeType,
  FILE_GIT_STATUSES,
  isFileGitStatus,
  CONFLICT_RESOLUTIONS,
  isConflictResolution,
  GIT_OPERATION_KINDS,
  isGitOperationKind,
  GIT_OPERATION_STATES,
  isGitOperationState,
  BRANCH_SWITCH_CONFIRM_CODES,
  isBranchSwitchConfirmCode,
  readBranchSwitchConfirmCodes,
} from '../../src/dtos/git.dto';
import type {
  GitProvider,
  GitSyncStatus,
  GitRepositoryDto,
  BranchDto,
  CommitDto,
  PendingChangeType,
  PendingChangeDto,
  GitStatusDto,
  FileGitStatus,
  ConflictSummaryDto,
  ConflictListDto,
  ConflictStagesDto,
  DiffDto,
  BlameLineDto,
  BlameDto,
  PullPreviewDto,
  PushPreviewDto,
} from '../../src/dtos/git.dto';

describe('git provider', () => {
  test('the supported set is exhaustive and lowercase', () => {
    expect(GIT_PROVIDERS).toEqual(['github', 'gitlab', 'bitbucket', 'bitbucket-datacenter']);
  });

  test('Bitbucket Cloud keeps the legacy `bitbucket` value and Data Center is its own provider', () => {
    expect(isGitProvider('bitbucket')).toBe(true);
    expect(isGitProvider('bitbucket-datacenter')).toBe(true);
  });

  test('type guard accepts members and rejects non-members', () => {
    expect(isGitProvider('github')).toBe(true);
    expect(isGitProvider('GITHUB')).toBe(false);
    expect(isGitProvider('svn')).toBe(false);
  });
});

describe('git sync status', () => {
  test('the status set is exhaustive', () => {
    expect(GIT_SYNC_STATUSES).toEqual([
      'UP_TO_DATE',
      'AHEAD',
      'BEHIND',
      'DIVERGED',
      'CONFLICTED',
      'DISCONNECTED',
      'NEEDS_REAUTH',
    ]);
  });

  test('type guard accepts members and rejects non-members', () => {
    expect(isGitSyncStatus('AHEAD')).toBe(true);
    expect(isGitSyncStatus('ahead')).toBe(false);
  });
});

describe('GitRepositoryDto', () => {
  test('takes the documented shape, with nullable sync fields', () => {
    const provider: GitProvider = 'github';
    const syncStatus: GitSyncStatus = 'UP_TO_DATE';
    const dto: GitRepositoryDto = {
      id: '550e8400-e29b-41d4-a716-446655440000',
      projectId: '550e8400-e29b-41d4-a716-446655440001',
      provider,
      remoteUrl: 'https://github.com/acme/handbook.git',
      currentBranch: 'main',
      defaultBranch: 'main',
      syncStatus,
      lastSyncAt: '2026-08-24T00:00:00.000Z',
      connectedByUserId: '550e8400-e29b-41d4-a716-446655440002',
      createdAt: '2026-08-01T00:00:00.000Z',
    };
    expect(dto.provider).toBe('github');
    expect(dto.syncStatus).toBe('UP_TO_DATE');

    const neverSynced: GitRepositoryDto = { ...dto, lastSyncAt: null, defaultBranch: null, connectedByUserId: null };
    expect(neverSynced.lastSyncAt).toBeNull();
  });
});

describe('BranchDto', () => {
  test('carries a name and whether it is the current branch', () => {
    const current: BranchDto = { name: 'main', isCurrent: true, isRemoteOnly: false };
    const other: BranchDto = { name: 'feature/x', isCurrent: false, isRemoteOnly: false };
    expect(current.isCurrent).toBe(true);
    expect(other.isCurrent).toBe(false);
  });
});

describe('branch switch confirmation codes', () => {
  test('lists both conditions a branch switch must have acknowledged, in the order the route checks them', () => {
    expect(BRANCH_SWITCH_CONFIRM_CODES).toEqual(['uncommitted_changes', 'open_files_need_confirm']);
  });

  test('narrows only the two confirmable codes', () => {
    expect(isBranchSwitchConfirmCode('uncommitted_changes')).toBe(true);
    expect(isBranchSwitchConfirmCode('open_files_need_confirm')).toBe(true);
    expect(isBranchSwitchConfirmCode('git_operation_in_progress')).toBe(false);
    expect(isBranchSwitchConfirmCode(42)).toBe(false);
  });

  test('reads every confirmation a refusal lists, falling back to its own code', () => {
    expect(
      readBranchSwitchConfirmCodes('uncommitted_changes', {
        requiredConfirmations: ['uncommitted_changes', 'open_files_need_confirm'],
      }),
    ).toEqual(['uncommitted_changes', 'open_files_need_confirm']);
    expect(readBranchSwitchConfirmCodes('open_files_need_confirm', undefined)).toEqual(['open_files_need_confirm']);
  });

  test('drops unknown or malformed entries and never duplicates a code', () => {
    expect(
      readBranchSwitchConfirmCodes('open_files_need_confirm', {
        requiredConfirmations: ['bogus', 7, 'open_files_need_confirm', 'uncommitted_changes'],
      }),
    ).toEqual(['uncommitted_changes', 'open_files_need_confirm']);
    expect(readBranchSwitchConfirmCodes('uncommitted_changes', { requiredConfirmations: 'nope' })).toEqual([
      'uncommitted_changes',
    ]);
  });

  test('reads nothing from a refusal that is not a confirmation request', () => {
    expect(readBranchSwitchConfirmCodes('insufficient_role', undefined)).toEqual([]);
  });
});

describe('CommitDto', () => {
  test('takes the documented shape; authorUserId is optional for unmapped authors', () => {
    const mapped: CommitDto = {
      hash: 'a1b2c3d',
      message: 'Fix typo',
      authorUserId: '550e8400-e29b-41d4-a716-446655440003',
      authorName: 'Ada Lovelace',
      authoredAt: '2026-08-20T12:00:00.000Z',
    };
    const unmapped: CommitDto = {
      hash: 'e4f5a6b',
      message: 'Imported from remote',
      authorName: 'Omar Reviewer',
      authoredAt: '2026-08-19T12:00:00.000Z',
    };
    expect(mapped.authorUserId).toBeDefined();
    expect(unmapped.authorUserId).toBeUndefined();
    // An unmapped author is still named by what git recorded.
    expect(unmapped.authorName).toBe('Omar Reviewer');
  });
});

describe('pending change type', () => {
  test('the change-type set is exhaustive (renamed is the canonical label for moves)', () => {
    expect(PENDING_CHANGE_TYPES).toEqual(['added', 'modified', 'removed', 'renamed', 'copied']);
  });

  test('type guard accepts members and rejects non-members', () => {
    expect(isPendingChangeType('renamed')).toBe(true);
    expect(isPendingChangeType('moved')).toBe(false);
  });
});

describe('PendingChangeDto', () => {
  test('takes the documented shape (no staged flag — a change`s bucket on GitStatusDto is its state)', () => {
    const type: PendingChangeType = 'modified';
    const dto: PendingChangeDto = { path: 'docs/intro.adoc', changeType: type };
    expect(dto.changeType).toBe('modified');
    expect(Object.keys(dto).toSorted()).toEqual(['changeType', 'path']);
  });
});

describe('GitStatusDto', () => {
  test('takes the documented shape, bucketing pending changes by state', () => {
    const dto: GitStatusDto = {
      branch: 'main',
      syncStatus: 'UP_TO_DATE',
      ahead: 0,
      behind: 0,
      lastSyncAt: '2026-08-24T00:00:00.000Z',
      staged: [{ path: 'docs/intro.adoc', changeType: 'modified' }],
      unstaged: [{ path: 'docs/other.adoc', changeType: 'modified' }],
      untracked: [{ path: 'docs/new.adoc', changeType: 'added' }],
      conflicted: [],
    };
    expect(dto.staged).toHaveLength(1);
    expect(dto.conflicted).toEqual([]);

    const neverSynced: GitStatusDto = { ...dto, lastSyncAt: null };
    expect(neverSynced.lastSyncAt).toBeNull();
  });
});

describe('file git status', () => {
  test('the status set is exhaustive', () => {
    expect(FILE_GIT_STATUSES).toEqual([
      'unchanged',
      'modified',
      'added',
      'renamed',
      'untracked',
      'removed',
      'conflicted',
      'ignored',
    ]);
  });

  test('type guard accepts members and rejects non-members', () => {
    const status: FileGitStatus = 'conflicted';
    expect(isFileGitStatus(status)).toBe(true);
    expect(isFileGitStatus('unknown')).toBe(false);
  });
});

describe('conflict resolution', () => {
  test('the resolution set is exhaustive', () => {
    expect(CONFLICT_RESOLUTIONS).toEqual(['ours', 'theirs', 'merged']);
  });

  test('type guard accepts members and rejects non-members', () => {
    expect(isConflictResolution('merged')).toBe(true);
    expect(isConflictResolution('mine')).toBe(false);
  });
});

describe('ConflictSummaryDto / ConflictListDto', () => {
  test('summarizes a conflicting file with no content, just path/binary/resolved', () => {
    const summary: ConflictSummaryDto = {
      path: 'docs/intro.adoc',
      isBinary: false,
      resolved: false,
    };
    expect(summary.resolved).toBe(false);
  });

  test('lists every conflicting file under its operation id and kind', () => {
    const list: ConflictListDto = {
      inProgress: true,
      operationId: 'op-1',
      operationKind: 'BRANCH_SWITCH',
      targetBranch: 'feature',
      files: [
        { path: 'docs/intro.adoc', isBinary: false, resolved: false },
        { path: 'assets/logo.png', isBinary: true, resolved: true },
      ],
    };
    expect(list.files).toHaveLength(2);
    expect(list.files[1].isBinary).toBe(true);
    expect(list.operationKind).toBe('BRANCH_SWITCH');
  });

  test('says nothing is paused with an empty file list rather than a missing resource', () => {
    const none: ConflictListDto = { inProgress: false, files: [] };
    expect(none.files).toEqual([]);
    expect('operationId' in none).toBe(false);
  });
});

describe('DiffDto', () => {
  test('carries only the raw unified-diff text', () => {
    const dto: DiffDto = { unified: '--- a/doc.adoc\n+++ b/doc.adoc\n@@ -1 +1 @@\n-old\n+new\n' };
    expect(dto.unified).toContain('@@');
    expect(Object.keys(dto)).toEqual(['unified']);
  });

  test('an empty diff is an empty string', () => {
    const dto: DiffDto = { unified: '' };
    expect(dto.unified).toBe('');
  });
});

describe('BlameLineDto / BlameDto', () => {
  test('takes the documented shape; authorUserId is optional for unmapped authors', () => {
    const mapped: BlameLineDto = {
      lineNumber: 1,
      hash: 'a1b2c3d',
      message: 'Add title heading',
      authorName: 'Jane Doe',
      authorUserId: '550e8400-e29b-41d4-a716-446655440004',
      authoredAt: '2026-08-20T12:00:00.000Z',
      content: '= Title',
    };
    const unmapped: BlameLineDto = {
      lineNumber: 2,
      hash: 'e4f5a6b',
      // The commit subject may be empty (e.g. a commit with no summary line).
      message: '',
      // An author outside the platform still carries the name git recorded for them.
      authorName: 'Outside Contributor',
      authoredAt: '2026-08-19T12:00:00.000Z',
      content: '',
    };
    expect(mapped.authorUserId).toBeDefined();
    expect(unmapped.authorUserId).toBeUndefined();
    expect(mapped.message).toBe('Add title heading');
    expect(unmapped.message).toBe('');
    expect(unmapped.authorName).toBe('Outside Contributor');

    const dto: BlameDto = { lines: [mapped, unmapped] };
    expect(dto.lines).toHaveLength(2);
  });
});

describe('ConflictStagesDto', () => {
  test('carries the three-way text content for a non-binary conflict', () => {
    const stages: ConflictStagesDto = {
      base: 'original text',
      ours: 'our edit',
      theirs: 'their edit',
      isBinary: false,
      version: 'v1',
    };
    expect(stages.base).toBe('original text');
    expect(stages.isBinary).toBe(false);
  });

  test('carries empty content and isBinary:true for a binary conflict', () => {
    const stages: ConflictStagesDto = {
      base: null,
      ours: '',
      theirs: '',
      isBinary: true,
      version: 'v1',
    };
    expect(stages.base).toBeNull();
    expect(stages.ours).toBe('');
    expect(stages.isBinary).toBe(true);
  });
});

describe('PullPreviewDto', () => {
  test('takes the documented shape: incoming commits, changed paths, and affectsOpenFiles', () => {
    const dto: PullPreviewDto = {
      incomingCommits: [{ hash: 'a1b2c3d', message: 'Remote change', authorName: 'Rita Teammate', authoredAt: '2026-08-20T12:00:00.000Z' }],
      changedPaths: ['chapters/intro.adoc'],
      affectsOpenFiles: true,
    };
    expect(dto.affectsOpenFiles).toBe(true);
    expect(dto.incomingCommits).toHaveLength(1);
    expect(dto.changedPaths).toEqual(['chapters/intro.adoc']);
  });

  test('affectsOpenFiles is false and commits/paths are empty when there is nothing incoming', () => {
    const dto: PullPreviewDto = { incomingCommits: [], changedPaths: [], affectsOpenFiles: false };
    expect(dto.affectsOpenFiles).toBe(false);
    expect(dto.incomingCommits).toEqual([]);
  });
});

describe('PushPreviewDto', () => {
  test('takes the documented shape: outgoing commits and changed paths, with no affectsOpenFiles field', () => {
    const dto: PushPreviewDto = {
      outgoingCommits: [{ hash: 'e4f5a6b', message: 'Local change', authorName: 'Ada Lovelace', authoredAt: '2026-08-21T12:00:00.000Z' }],
      changedPaths: ['chapters/outro.adoc'],
    };
    expect(dto.outgoingCommits).toHaveLength(1);
    expect(dto.changedPaths).toEqual(['chapters/outro.adoc']);
    expect('affectsOpenFiles' in dto).toBe(false);
  });
});

describe('git operation kind', () => {
  test('the kind set names every whole-project operation, in the documented order', () => {
    expect(GIT_OPERATION_KINDS).toEqual([
      'IMPORT',
      'INITIALIZE',
      'CONNECT',
      'DISCONNECT',
      'COMMIT',
      'PUSH',
      'PULL',
      'FETCH',
      'BRANCH_CREATE',
      'BRANCH_SWITCH',
      'RESOLVE',
      'DISCARD',
      'AMEND',
      'UNDO_PULL',
    ]);
  });

  test('type guard accepts every member and rejects a non-member', () => {
    for (const kind of GIT_OPERATION_KINDS) expect(isGitOperationKind(kind)).toBe(true);
    expect(isGitOperationKind('REBASE')).toBe(false);
    // Case matters: the wire spelling is upper case, and a lower-case one is a different string.
    expect(isGitOperationKind('pull')).toBe(false);
    expect(isGitOperationKind('')).toBe(false);
  });
});

describe('git operation state', () => {
  test('the state set covers the whole lifecycle', () => {
    expect(GIT_OPERATION_STATES).toEqual([
      'QUEUED',
      'RUNNING',
      'AWAITING_CONFLICT',
      'SUCCEEDED',
      'FAILED',
      'ABORTED',
    ]);
  });

  test('type guard accepts every member and rejects a non-member', () => {
    for (const state of GIT_OPERATION_STATES) expect(isGitOperationState(state)).toBe(true);
    expect(isGitOperationState('PENDING')).toBe(false);
    expect(isGitOperationState('succeeded')).toBe(false);
    expect(isGitOperationState('')).toBe(false);
  });
});

describe('remoteUrlCarriesCredentials', () => {
  it.each(['https://octocat:ghp_secret@github.com/o/r.git', 'https://jsmith@bitbucket.org/w/r.git', 'HTTPS://u@h/r.git'])(
    'finds a user name or password in %p',
    (remoteUrl) => {
      expect(remoteUrlCarriesCredentials(remoteUrl)).toBe(true);
    },
  );

  it.each(['https://github.com/o/r.git', 'https://github.com/o/r@v.git', 'git@github.com:o/r.git'])('finds none in %p', (remoteUrl) => {
    expect(remoteUrlCarriesCredentials(remoteUrl)).toBe(false);
  });
});
