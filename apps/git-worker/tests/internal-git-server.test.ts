import type { AddressInfo } from 'node:net';
import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import type { Logger } from 'pino';
import {
  InsufficientRoleError,
  GitOperationInProgressError,
  RepositoryNotConnectedError,
  RepositoryUnreachableError,
  RemoteHostNotAllowedError,
  AuthenticationFailedError,
  RemoteAccessDeniedError,
  RemoteRepositoryNotFoundError,
  RepositoryAlreadyConnectedError,
  EmptyCommitMessageError,
  NothingStagedError,
  LiveContentFlushFailedError,
  CommitHookRejectedError,
  ValidationError,
  GitCommandFailedError,
  UnresolvedConflictsError,
  ChangedSinceOperationError,
  NothingToUndoError,
  NoConflictInProgressError,
  GitConflictNotFoundError,
  InvalidResolutionError,
  CommitAlreadyPushedError,
  WorkingTreeMissingError,
} from '@asciidocollab/domain';
import {
  GIT_STATUS_PATH,
  GIT_BEHIND_AHEAD_PATH,
  GIT_STAGE_PATH,
  GIT_UNSTAGE_PATH,
  GIT_COMMIT_PATH,
  GIT_CONNECT_PATH,
  GIT_REMOTE_BRANCHES_PATH,
  GIT_ROTATE_CREDENTIAL_PATH,
  GIT_REATTACH_PATH,
  GIT_WEBHOOK_DEREGISTER_PATH,
  GIT_BRANCHES_PATH,
  GIT_BRANCH_CREATE_PATH,
  GIT_PULL_COMPLETE_PATH,
  GIT_UNDO_PULL_PATH,
  GIT_CONFLICTS_PATH,
  GIT_CONFLICT_STAGES_PATH,
  GIT_CONFLICT_RESOLVE_PATH,
  GIT_HISTORY_PATH,
  GIT_DIFF_PATH,
  GIT_BLAME_PATH,
  GIT_CHANGED_FILES_PATH,
  GIT_FILE_DIFF_PATH,
  GIT_DISCARD_PATH,
  GIT_DISCARD_PREVIEW_PATH,
  GIT_AMEND_PATH,
  GIT_PREVIEW_PULL_PATH,
  GIT_PREVIEW_PUSH_PATH,
  createGitOpsRequestHandler,
  parseGitStatusBody,
  parseStageChangesBody,
  parseCommitChangesBody,
  parseStatusReadBody,
  parseConnectBody,
  parseRemoteBranchesBody,
  parseRotateCredentialBody,
  parseCreateBranchBody,
  parseConflictPathBody,
  parseResolveConflictBody,
  parseHistoryBody,
  parseDiffBody,
  parseBlameBody,
  parseDiscardBody,
  parseDiscardPreviewBody,
  parseAmendBody,
  parsePreviewPullBody,
  parsePreviewPushBody,
  startInternalGitServer,
  type GitOpsHandlerDeps,
} from '../src/internal-git-server.js';

const PROJECT_ID = '770e8400-e29b-41d4-a716-446655440003';
const ACTOR_ID = '11111111-e29b-41d4-a716-446655440111';

/** Mirrors the source's hard body cap so the boundary can be exercised. */
const MAX_BODY_BYTES = 1 * 1024 * 1024;

const silentLogger = { info: () => {}, error: () => {} } as unknown as Logger;

const JSON_HEADERS = { 'content-type': 'application/json' };

type FakeRequest = PassThrough & { method: string; url: string; headers: IncomingHttpHeaders };

interface RecordedResponse {
  statusCode?: number;
  headers?: Record<string, string>;
  body?: string;
  headersSent: boolean;
  ended: boolean;
  writeHead: (status: number, headers?: Record<string, string>) => RecordedResponse;
  end: (chunk?: string) => RecordedResponse;
}

function fakeRequest(method: string, url: string, headers: IncomingHttpHeaders = {}): FakeRequest {
  const request = new PassThrough() as FakeRequest;
  request.method = method;
  request.url = url;
  request.headers = headers;
  return request;
}

function recordingResponse(headersSent = false): RecordedResponse {
  const response: RecordedResponse = {
    headersSent,
    ended: false,
    writeHead: (status, headers) => {
      response.statusCode = status;
      response.headers = headers;
      response.headersSent = true;
      return response;
    },
    end: (chunk) => {
      response.body = chunk;
      response.ended = true;
      return response;
    },
  };
  return response;
}

function fakeLogger(): { info: jest.Mock; warn: jest.Mock; error: jest.Mock } {
  return { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
}

function asLogger(logger: { info: jest.Mock; warn: jest.Mock; error: jest.Mock }): Logger {
  return logger as unknown as Logger;
}

interface HandlerDoubles {
  getStatus: jest.Mock;
  getBehindAhead: jest.Mock;
  stage: jest.Mock;
  unstage: jest.Mock;
  commit: jest.Mock;
  connect: jest.Mock;
  listRemoteBranches: jest.Mock;
  rotateCredential: jest.Mock;
  getBranches: jest.Mock;
  createBranch: jest.Mock;
  completePull: jest.Mock;
  undoPull: jest.Mock;
  listConflicts: jest.Mock;
  getConflictStages: jest.Mock;
  resolveConflict: jest.Mock;
  getHistory: jest.Mock;
  getDiff: jest.Mock;
  getBlame: jest.Mock;
  listChangedFiles: jest.Mock;
  getFileDiff: jest.Mock;
  previewDiscard: jest.Mock;
  discard: jest.Mock;
  amend: jest.Mock;
  previewPull: jest.Mock;
  previewPush: jest.Mock;
  deregisterWebhook: jest.Mock;
  reattach: jest.Mock;
  logger: { info: jest.Mock; warn: jest.Mock; error: jest.Mock };
  secret?: string;
}

function handlerDoubles(): HandlerDoubles {
  return {
    getStatus: jest.fn(async () => ({ success: true, value: { currentBranch: 'main', changes: [], syncStatus: 'up_to_date', provider: 'bitbucket-datacenter', defaultBranch: 'main', lastKnownRemoteHead: null, lastSyncAt: null } })),
    getBehindAhead: jest.fn(async () => ({ success: true, value: { behind: 0, ahead: 0, published: true } })),
    stage: jest.fn(async () => ({ success: true, value: { staged: ['a.adoc'] } })),
    unstage: jest.fn(async () => ({ success: true, value: { staged: [] } })),
    commit: jest.fn(async () => ({ success: true, value: { commit: { hash: 'abc123', message: 'msg', authoredAt: new Date('2026-01-01T00:00:00.000Z') } } })),
    connect: jest.fn(async () => ({
      success: true,
      value: {
        repository: {
          id: '990e8400-e29b-41d4-a716-446655440020',
          projectId: PROJECT_ID,
          provider: 'github',
          remoteUrl: 'https://github.com/example/repo.git',
          currentBranch: 'main',
          defaultBranch: null,
          syncStatus: 'UP_TO_DATE',
          lastSyncAt: null,
          connectedByUserId: ACTOR_ID,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
    })),
    listRemoteBranches: jest.fn(async () => ({
      success: true,
      value: { defaultBranch: 'main', branches: ['develop', 'main'] },
    })),
    rotateCredential: jest.fn(async () => ({ success: true, value: { tokenHint: '4321' } })),
    getBranches: jest.fn(async () => ({ success: true, value: { current: 'main', branches: ['main'], remoteBranches: [] } })),
    createBranch: jest.fn(async () => ({ success: true, value: { branch: { name: 'feature/x' } } })),
    completePull: jest.fn(async () => ({
      success: true,
      value: { status: 'resolved', operationId: '990e8400-e29b-41d4-a716-446655440010', headCommit: 'abc123' },
    })),
    undoPull: jest.fn(async () => ({
      success: true,
      value: { operationId: '990e8400-e29b-41d4-a716-446655440011', headCommit: 'def456' },
    })),
    listConflicts: jest.fn(async () => ({
      success: true,
      value: {
        operationId: '990e8400-e29b-41d4-a716-446655440012',
        operationKind: 'PULL',
        targetBranch: null,
        files: [{ path: 'chapters/intro.adoc', isBinary: false, resolved: false }],
      },
    })),
    getConflictStages: jest.fn(async () => ({
      success: true,
      value: { base: 'base text', ours: 'ours text', theirs: 'theirs text', isBinary: false, version: 'v1' },
    })),
    resolveConflict: jest.fn(async () => ({ success: true, value: { resolved: true } })),
    getHistory: jest.fn(async () => ({
      success: true,
      value: {
        commits: [
          { hash: 'abc123', message: 'Initial commit', authorUserId: ACTOR_ID, authoredAt: '2026-01-01T00:00:00.000Z' },
        ],
        nextCursor: `${'c'.repeat(40)}.1`,
      },
    })),
    getDiff: jest.fn(async () => ({ success: true, value: { unified: '--- a\n+++ b\n' } })),
    getBlame: jest.fn(async () => ({
      success: true,
      value: {
        lines: [
          { lineNumber: 1, hash: 'abc123', message: 'Initial commit', authorUserId: ACTOR_ID, authoredAt: '2026-01-01T00:00:00.000Z', content: '= Title' },
        ],
      },
    })),
    listChangedFiles: jest.fn(async () => ({
      success: true,
      value: { files: [{ path: 'new.adoc', oldPath: 'old.adoc', status: 'renamed' }] },
    })),
    getFileDiff: jest.fn(async () => ({
      success: true,
      value: {
        path: 'chapters/intro.adoc',
        status: 'modified',
        oldContent: 'old',
        newContent: 'new',
        isBinary: false,
        tooLarge: false,
      },
    })),
    previewDiscard: jest.fn(async () => ({ success: true, value: { changes: [{ path: 'a.adoc', changeType: 'modified', untracked: false }], fingerprint: 'f1' } })),
    discard: jest.fn(async () => ({ success: true, value: { restoredPaths: ['a.adoc'] } })),
    amend: jest.fn(async () => ({
      success: true,
      value: { commit: { hash: 'def456', message: 'msg', authoredAt: new Date('2026-01-01T00:00:00.000Z') } },
    })),
    previewPull: jest.fn(async () => ({
      success: true,
      value: {
        incomingCommits: [
          { hash: 'abc123', message: 'Remote change', authorUserId: ACTOR_ID, authoredAt: '2026-01-01T00:00:00.000Z' },
        ],
        changedPaths: ['chapters/intro.adoc'],
      },
    })),
    previewPush: jest.fn(async () => ({
      success: true,
      value: {
        outgoingCommits: [
          { hash: 'def456', message: 'Local change', authorUserId: ACTOR_ID, authoredAt: '2026-01-01T00:00:00.000Z' },
        ],
        changedPaths: ['chapters/outro.adoc'],
      },
    })),
    deregisterWebhook: jest.fn(async () => ({ success: true, value: { deregistered: true } })),
    reattach: jest.fn(async () => ({ success: true, value: { reattached: true, branch: 'main' } })),
    logger: fakeLogger(),
  };
}

function asDeps(doubles: HandlerDoubles): GitOpsHandlerDeps {
  return doubles as unknown as GitOpsHandlerDeps;
}

function startHandling(doubles: HandlerDoubles, request: FakeRequest, response: RecordedResponse): Promise<void> {
  const handler = createGitOpsRequestHandler(asDeps(doubles));
  return handler(request as unknown as IncomingMessage, response as unknown as ServerResponse);
}

async function handle(
  doubles: HandlerDoubles,
  request: FakeRequest,
  response: RecordedResponse,
  body = '',
): Promise<RecordedResponse> {
  const done = startHandling(doubles, request, response);
  request.end(body);
  await done;
  return response;
}

describe('parseGitStatusBody', () => {
  it('accepts a well-formed body', () => {
    expect(parseGitStatusBody(JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }))).toEqual({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
    });
  });

  it('rejects malformed JSON', () => {
    expect(parseGitStatusBody('{not json')).toBeNull();
  });

  it('rejects a JSON null body', () => {
    expect(parseGitStatusBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseGitStatusBody(JSON.stringify({ projectId: '../etc', actorId: ACTOR_ID }))).toBeNull();
    expect(parseGitStatusBody(JSON.stringify({ projectId: PROJECT_ID, actorId: 'x' }))).toBeNull();
  });

  it('rejects a missing field', () => {
    expect(parseGitStatusBody(JSON.stringify({ projectId: PROJECT_ID }))).toBeNull();
  });

  it('rejects a non-string id that stringifies to a UUID', () => {
    expect(parseGitStatusBody(JSON.stringify({ projectId: [PROJECT_ID], actorId: ACTOR_ID }))).toBeNull();
  });
});

describe('parseStageChangesBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID, paths: ['a.adoc', 'b.adoc'] };

  it('accepts a well-formed body', () => {
    expect(parseStageChangesBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts an empty paths array (the use case itself rejects an empty set)', () => {
    expect(parseStageChangesBody(JSON.stringify({ ...valid, paths: [] }))).toEqual({ ...valid, paths: [] });
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseStageChangesBody('{bad')).toBeNull();
    expect(parseStageChangesBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseStageChangesBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseStageChangesBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a missing paths field', () => {
    const withoutPaths = { projectId: PROJECT_ID, actorId: ACTOR_ID };
    expect(parseStageChangesBody(JSON.stringify(withoutPaths))).toBeNull();
  });

  it('rejects a non-array paths and a non-string entry', () => {
    expect(parseStageChangesBody(JSON.stringify({ ...valid, paths: 'nope' }))).toBeNull();
    expect(parseStageChangesBody(JSON.stringify({ ...valid, paths: [1] }))).toBeNull();
  });
});

describe('parseCommitChangesBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID, message: 'a commit message' };

  it('accepts a well-formed body', () => {
    expect(parseCommitChangesBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts an empty message (the use case itself rejects an empty/whitespace message)', () => {
    expect(parseCommitChangesBody(JSON.stringify({ ...valid, message: '' }))).toEqual({ ...valid, message: '' });
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseCommitChangesBody('{bad')).toBeNull();
    expect(parseCommitChangesBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseCommitChangesBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseCommitChangesBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a missing or non-string message', () => {
    const withoutMessage = { projectId: PROJECT_ID, actorId: ACTOR_ID };
    expect(parseCommitChangesBody(JSON.stringify(withoutMessage))).toBeNull();
    expect(parseCommitChangesBody(JSON.stringify({ ...valid, message: 5 }))).toBeNull();
  });

  it('accepts the paths of a partial commit', () => {
    const partial = { ...valid, paths: ['a.adoc', 'dir/b c.adoc'] };
    expect(parseCommitChangesBody(JSON.stringify(partial))).toEqual(partial);
  });

  it('rejects paths that are not a list of non-empty strings', () => {
    expect(parseCommitChangesBody(JSON.stringify({ ...valid, paths: 'a.adoc' }))).toBeNull();
    expect(parseCommitChangesBody(JSON.stringify({ ...valid, paths: [1] }))).toBeNull();
    expect(parseCommitChangesBody(JSON.stringify({ ...valid, paths: [''] }))).toBeNull();
  });
});

describe('parseStatusReadBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID };

  it('accepts a body without includeIgnored', () => {
    expect(parseStatusReadBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts a boolean includeIgnored', () => {
    expect(parseStatusReadBody(JSON.stringify({ ...valid, includeIgnored: true }))).toEqual({
      ...valid,
      includeIgnored: true,
    });
  });

  it('rejects a non-boolean includeIgnored and non-UUID ids', () => {
    expect(parseStatusReadBody(JSON.stringify({ ...valid, includeIgnored: 'yes' }))).toBeNull();
    expect(parseStatusReadBody(JSON.stringify({ ...valid, projectId: 'x' }))).toBeNull();
  });
});

describe('parseConnectBody', () => {
  const valid = {
    projectId: PROJECT_ID,
    actorId: ACTOR_ID,
    provider: 'github',
    remoteUrl: 'https://github.com/example/repo.git',
    token: 'ghp_abcdefghijklmnopqrstuvwxyz1234567890',
  };

  it('accepts a well-formed body without a branch', () => {
    expect(parseConnectBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts a well-formed body with a branch', () => {
    const withBranch = { ...valid, branch: 'develop' };
    expect(parseConnectBody(JSON.stringify(withBranch))).toEqual(withBranch);
  });

  it('accepts a Bitbucket Data Center body carrying the account username', () => {
    const dataCenter = {
      ...valid,
      provider: 'bitbucket-datacenter',
      remoteUrl: 'https://bitbucket.example.com:7990/scm/PROJ/repo.git',
      accountUsername: 'jsmith',
    };
    expect(parseConnectBody(JSON.stringify(dataCenter))).toEqual(dataCenter);
  });

  it('accepts what a guided connection is renewed with', () => {
    const renewable = { ...valid, refreshToken: 'the-refresh-token', tokenExpiresAt: '2026-03-01T14:00:00.000Z' };
    expect(parseConnectBody(JSON.stringify(renewable))).toEqual({
      ...renewable,
      tokenExpiresAt: new Date('2026-03-01T14:00:00.000Z'),
    });
  });

  it.each([{ refreshToken: 7 }, { tokenExpiresAt: 7 }, { tokenExpiresAt: 'soon' }])('rejects unusable renewal details: %j', (details) => {
    expect(parseConnectBody(JSON.stringify({ ...valid, ...details }))).toBeNull();
  });

  it('drops a server URL a caller still sends: the server is derived from the remote URL', () => {
    expect(parseConnectBody(JSON.stringify({ ...valid, serverUrl: 'https://elsewhere.example' }))).toEqual(valid);
  });

  it('rejects a non-string account username', () => {
    expect(parseConnectBody(JSON.stringify({ ...valid, accountUsername: 7 }))).toBeNull();
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseConnectBody('{bad')).toBeNull();
    expect(parseConnectBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseConnectBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseConnectBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a missing, non-string, or empty provider', () => {
    const { provider, ...withoutProvider } = valid;
    void provider;
    expect(parseConnectBody(JSON.stringify(withoutProvider))).toBeNull();
    expect(parseConnectBody(JSON.stringify({ ...valid, provider: 5 }))).toBeNull();
    expect(parseConnectBody(JSON.stringify({ ...valid, provider: '' }))).toBeNull();
  });

  it('rejects a missing, non-string, or empty remoteUrl', () => {
    const { remoteUrl, ...withoutRemoteUrl } = valid;
    void remoteUrl;
    expect(parseConnectBody(JSON.stringify(withoutRemoteUrl))).toBeNull();
    expect(parseConnectBody(JSON.stringify({ ...valid, remoteUrl: 5 }))).toBeNull();
    expect(parseConnectBody(JSON.stringify({ ...valid, remoteUrl: '' }))).toBeNull();
  });

  it('rejects a missing, non-string, or empty token', () => {
    const { token, ...withoutToken } = valid;
    void token;
    expect(parseConnectBody(JSON.stringify(withoutToken))).toBeNull();
    expect(parseConnectBody(JSON.stringify({ ...valid, token: 5 }))).toBeNull();
    expect(parseConnectBody(JSON.stringify({ ...valid, token: '' }))).toBeNull();
  });

  it('rejects a non-string branch when present', () => {
    expect(parseConnectBody(JSON.stringify({ ...valid, branch: 5 }))).toBeNull();
  });
});

describe('parseRemoteBranchesBody', () => {
  it('accepts a provider, a remote URL and a token, and nothing else', () => {
    expect(
      parseRemoteBranchesBody(
        JSON.stringify({ provider: 'github', remoteUrl: 'https://github.com/a/b.git', token: 'tok', extra: 1 }),
      ),
    ).toEqual({ provider: 'github', remoteUrl: 'https://github.com/a/b.git', token: 'tok' });
  });

  it('carries the account username when one is sent', () => {
    const body = {
      provider: 'bitbucket-datacenter',
      remoteUrl: 'https://bitbucket.example.com/scm/PROJ/repo.git',
      token: 'tok',
      accountUsername: 'jsmith',
    };
    expect(parseRemoteBranchesBody(JSON.stringify(body))).toEqual(body);
    expect(parseRemoteBranchesBody(JSON.stringify({ ...body, serverUrl: 'https://elsewhere.example' }))).toEqual(body);
  });

  it.each([
    ['malformed JSON', '{bad'],
    ['a missing provider', JSON.stringify({ remoteUrl: 'https://github.com/a/b.git', token: 'tok' })],
    ['an empty provider', JSON.stringify({ provider: '', remoteUrl: 'https://github.com/a/b.git', token: 'tok' })],
    ['a missing token', JSON.stringify({ provider: 'github', remoteUrl: 'https://github.com/a/b.git' })],
    ['an empty token', JSON.stringify({ provider: 'github', remoteUrl: 'https://github.com/a/b.git', token: '' })],
    ['an empty remote URL', JSON.stringify({ provider: 'github', remoteUrl: '', token: 'tok' })],
    ['a non-string remote URL', JSON.stringify({ provider: 'github', remoteUrl: 7, token: 'tok' })],
    [
      'a non-string account username',
      JSON.stringify({ provider: 'github', remoteUrl: 'https://github.com/a/b.git', token: 'tok', accountUsername: [] }),
    ],
  ])('rejects %s', (_label, raw) => {
    expect(parseRemoteBranchesBody(raw)).toBeNull();
  });
});

describe('parseRotateCredentialBody', () => {
  it('accepts a well-formed body', () => {
    expect(parseRotateCredentialBody(JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, token: 'tok' }))).toEqual({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      token: 'tok',
    });
  });

  it.each([
    ['a non-UUID project id', JSON.stringify({ projectId: 'nope', actorId: ACTOR_ID, token: 'tok' })],
    ['a non-UUID actor id', JSON.stringify({ projectId: PROJECT_ID, actorId: 'nope', token: 'tok' })],
    ['a missing token', JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID })],
    ['an empty token', JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, token: '' })],
    [
      'a non-string account username',
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, token: 'tok', accountUsername: 1 }),
    ],
  ])('rejects %s', (_label, raw) => {
    expect(parseRotateCredentialBody(raw)).toBeNull();
  });

  it('carries the account username the new token belongs to', () => {
    const body = { projectId: PROJECT_ID, actorId: ACTOR_ID, token: 'tok', accountUsername: 'jsmith' };
    expect(parseRotateCredentialBody(JSON.stringify(body))).toEqual(body);
  });
});

describe('parseCreateBranchBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID, name: 'feature/x' };

  it('accepts a well-formed body', () => {
    expect(parseCreateBranchBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts an empty name (the use case itself rejects an empty/whitespace name)', () => {
    expect(parseCreateBranchBody(JSON.stringify({ ...valid, name: '' }))).toEqual({ ...valid, name: '' });
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseCreateBranchBody('{bad')).toBeNull();
    expect(parseCreateBranchBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseCreateBranchBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseCreateBranchBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a missing or non-string name', () => {
    const withoutName = { projectId: PROJECT_ID, actorId: ACTOR_ID };
    expect(parseCreateBranchBody(JSON.stringify(withoutName))).toBeNull();
    expect(parseCreateBranchBody(JSON.stringify({ ...valid, name: 5 }))).toBeNull();
  });
});

describe('parseConflictPathBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'chapters/intro.adoc' };

  it('accepts a well-formed body', () => {
    expect(parseConflictPathBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseConflictPathBody('{bad')).toBeNull();
    expect(parseConflictPathBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseConflictPathBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseConflictPathBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a missing or non-string path', () => {
    expect(parseConflictPathBody(JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }))).toBeNull();
    expect(parseConflictPathBody(JSON.stringify({ ...valid, path: 5 }))).toBeNull();
  });
});

describe('parseResolveConflictBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'chapters/intro.adoc', resolution: 'ours' };

  it('accepts a well-formed body without mergedContent', () => {
    expect(parseResolveConflictBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts a well-formed merged body with mergedContent', () => {
    const merged = { ...valid, resolution: 'merged', mergedContent: 'resolved text', stagesVersion: 'abc' };
    expect(parseResolveConflictBody(JSON.stringify(merged))).toEqual(merged);
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseResolveConflictBody('{bad')).toBeNull();
    expect(parseResolveConflictBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseResolveConflictBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseResolveConflictBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a missing or non-string path', () => {
    expect(parseResolveConflictBody(JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, resolution: 'ours' }))).toBeNull();
    expect(parseResolveConflictBody(JSON.stringify({ ...valid, path: 5 }))).toBeNull();
  });

  it('rejects a missing or unrecognised resolution', () => {
    expect(
      parseResolveConflictBody(JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'x.adoc' })),
    ).toBeNull();
    expect(parseResolveConflictBody(JSON.stringify({ ...valid, resolution: 'bogus' }))).toBeNull();
  });

  it('rejects a non-string stagesVersion when present', () => {
    expect(parseResolveConflictBody(JSON.stringify({ ...valid, stagesVersion: 5 }))).toBeNull();
  });

  it('rejects a non-string mergedContent when present', () => {
    expect(parseResolveConflictBody(JSON.stringify({ ...valid, resolution: 'merged', mergedContent: 5 }))).toBeNull();
  });
});

describe('parseHistoryBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID };

  it('accepts a well-formed body with no optional fields', () => {
    expect(parseHistoryBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts a well-formed body with path and limit', () => {
    const full = { ...valid, path: 'chapters/intro.adoc', limit: 10 };
    expect(parseHistoryBody(JSON.stringify(full))).toEqual(full);
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseHistoryBody('{bad')).toBeNull();
    expect(parseHistoryBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseHistoryBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseHistoryBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a non-string path when present', () => {
    expect(parseHistoryBody(JSON.stringify({ ...valid, path: 5 }))).toBeNull();
  });

  it('rejects a non-number or negative limit', () => {
    expect(parseHistoryBody(JSON.stringify({ ...valid, limit: 'ten' }))).toBeNull();
    expect(parseHistoryBody(JSON.stringify({ ...valid, limit: -1 }))).toBeNull();
    expect(parseHistoryBody(JSON.stringify({ ...valid, limit: Number.POSITIVE_INFINITY }))).toBeNull();
  });

  it('accepts a zero limit', () => {
    expect(parseHistoryBody(JSON.stringify({ ...valid, limit: 0 }))).toEqual({ ...valid, limit: 0 });
  });

  it('accepts a well-formed cursor and both text filters', () => {
    const paged = { ...valid, cursor: `${'a'.repeat(40)}.50`, messageFilter: 'fix', authorFilter: 'alice' };
    expect(parseHistoryBody(JSON.stringify(paged))).toEqual(paged);
  });

  it('rejects a cursor that is not a token the history read produced, including option-shaped ones', () => {
    expect(parseHistoryBody(JSON.stringify({ ...valid, cursor: '--all' }))).toBeNull();
    expect(parseHistoryBody(JSON.stringify({ ...valid, cursor: 'HEAD.50' }))).toBeNull();
    expect(parseHistoryBody(JSON.stringify({ ...valid, cursor: 50 }))).toBeNull();
  });

  it('rejects a non-string message or author filter when present', () => {
    expect(parseHistoryBody(JSON.stringify({ ...valid, messageFilter: 5 }))).toBeNull();
    expect(parseHistoryBody(JSON.stringify({ ...valid, authorFilter: ['alice'] }))).toBeNull();
  });
});

describe('parseDiffBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID };

  it('accepts a well-formed body with no optional fields', () => {
    expect(parseDiffBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts a well-formed body with path, from, and to', () => {
    const full = { ...valid, path: 'chapters/intro.adoc', from: 'abc123', to: 'def456' };
    expect(parseDiffBody(JSON.stringify(full))).toEqual(full);
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseDiffBody('{bad')).toBeNull();
    expect(parseDiffBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseDiffBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseDiffBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a non-string path/from/to when present', () => {
    expect(parseDiffBody(JSON.stringify({ ...valid, path: 5 }))).toBeNull();
    expect(parseDiffBody(JSON.stringify({ ...valid, from: 5 }))).toBeNull();
    expect(parseDiffBody(JSON.stringify({ ...valid, to: 5 }))).toBeNull();
  });
});

describe('parseBlameBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'chapters/intro.adoc' };

  it('accepts a well-formed body with no ref', () => {
    expect(parseBlameBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts a well-formed body with a ref', () => {
    const full = { ...valid, ref: 'abc123' };
    expect(parseBlameBody(JSON.stringify(full))).toEqual(full);
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseBlameBody('{bad')).toBeNull();
    expect(parseBlameBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseBlameBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseBlameBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a missing, empty, or non-string path', () => {
    expect(parseBlameBody(JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }))).toBeNull();
    expect(parseBlameBody(JSON.stringify({ ...valid, path: '' }))).toBeNull();
    expect(parseBlameBody(JSON.stringify({ ...valid, path: 5 }))).toBeNull();
  });

  it('rejects a non-string ref when present', () => {
    expect(parseBlameBody(JSON.stringify({ ...valid, ref: 5 }))).toBeNull();
  });
});

describe('parseDiscardBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID, paths: ['a.adoc', 'b.adoc'], fingerprint: 'f1' };

  it('accepts a well-formed body without fromCommit', () => {
    expect(parseDiscardBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts a well-formed body with fromCommit', () => {
    const full = { ...valid, fromCommit: 'abc123' };
    expect(parseDiscardBody(JSON.stringify(full))).toEqual(full);
  });

  it('accepts an empty paths array (the route boundary rejects an empty restore set, not the transport)', () => {
    expect(parseDiscardBody(JSON.stringify({ ...valid, paths: [] }))).toEqual({ ...valid, paths: [] });
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseDiscardBody('{bad')).toBeNull();
    expect(parseDiscardBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseDiscardBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseDiscardBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a missing, non-array paths, or a non-string entry', () => {
    const withoutPaths = { projectId: PROJECT_ID, actorId: ACTOR_ID, fingerprint: 'f1' };
    expect(parseDiscardBody(JSON.stringify(withoutPaths))).toBeNull();
    expect(parseDiscardBody(JSON.stringify({ ...valid, paths: 'a.adoc' }))).toBeNull();
    expect(parseDiscardBody(JSON.stringify({ ...valid, paths: [1] }))).toBeNull();
  });

  it('rejects a non-string fromCommit when present', () => {
    expect(parseDiscardBody(JSON.stringify({ ...valid, fromCommit: 5 }))).toBeNull();
  });

  it('rejects a body without a fingerprint: nothing may be discarded unreviewed', () => {
    expect(parseDiscardBody(JSON.stringify({ ...valid, fingerprint: undefined }))).toBeNull();
    expect(parseDiscardBody(JSON.stringify({ ...valid, fingerprint: '' }))).toBeNull();
    expect(parseDiscardBody(JSON.stringify({ ...valid, fingerprint: 7 }))).toBeNull();
  });
});

describe('parseDiscardPreviewBody', () => {
  const ids = { projectId: PROJECT_ID, actorId: ACTOR_ID };

  it('accepts a plain preview and one for restoring a file from a commit', () => {
    expect(parseDiscardPreviewBody(JSON.stringify(ids))).toEqual(ids);
    expect(parseDiscardPreviewBody(JSON.stringify({ ...ids, restorePath: 'a.adoc', fromCommit: 'abc1234' }))).toEqual({
      ...ids,
      restore: { path: 'a.adoc', fromCommit: 'abc1234' },
    });
  });

  it('rejects malformed ids and a restore naming only a file or only a commit', () => {
    expect(parseDiscardPreviewBody('{bad')).toBeNull();
    expect(parseDiscardPreviewBody(JSON.stringify({ ...ids, projectId: '../etc' }))).toBeNull();
    expect(parseDiscardPreviewBody(JSON.stringify({ ...ids, actorId: 'x' }))).toBeNull();
    expect(parseDiscardPreviewBody(JSON.stringify({ ...ids, restorePath: 'a.adoc' }))).toBeNull();
    expect(parseDiscardPreviewBody(JSON.stringify({ ...ids, fromCommit: 'abc1234' }))).toBeNull();
    expect(parseDiscardPreviewBody(JSON.stringify({ ...ids, restorePath: '', fromCommit: 'abc1234' }))).toBeNull();
  });
});

describe('parseAmendBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID };

  it('accepts a well-formed body with no message', () => {
    expect(parseAmendBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts a well-formed body with a message', () => {
    const full = { ...valid, message: 'Fix typo' };
    expect(parseAmendBody(JSON.stringify(full))).toEqual(full);
  });

  it('accepts an empty message (the use case itself rejects an empty/whitespace message)', () => {
    expect(parseAmendBody(JSON.stringify({ ...valid, message: '' }))).toEqual({ ...valid, message: '' });
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parseAmendBody('{bad')).toBeNull();
    expect(parseAmendBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parseAmendBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parseAmendBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a non-string message when present', () => {
    expect(parseAmendBody(JSON.stringify({ ...valid, message: 5 }))).toBeNull();
  });
});

describe('parsePreviewPullBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID };

  it('accepts a well-formed body with no branch', () => {
    expect(parsePreviewPullBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts a well-formed body with a branch', () => {
    const full = { ...valid, branch: 'release' };
    expect(parsePreviewPullBody(JSON.stringify(full))).toEqual(full);
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parsePreviewPullBody('{bad')).toBeNull();
    expect(parsePreviewPullBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parsePreviewPullBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parsePreviewPullBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a non-string branch when present', () => {
    expect(parsePreviewPullBody(JSON.stringify({ ...valid, branch: 5 }))).toBeNull();
  });
});

describe('parsePreviewPushBody', () => {
  const valid = { projectId: PROJECT_ID, actorId: ACTOR_ID };

  it('accepts a well-formed body with no branch', () => {
    expect(parsePreviewPushBody(JSON.stringify(valid))).toEqual(valid);
  });

  it('accepts a well-formed body with a branch', () => {
    const full = { ...valid, branch: 'release' };
    expect(parsePreviewPushBody(JSON.stringify(full))).toEqual(full);
  });

  it('rejects malformed JSON and a JSON null body', () => {
    expect(parsePreviewPushBody('{bad')).toBeNull();
    expect(parsePreviewPushBody('null')).toBeNull();
  });

  it('rejects non-UUID ids', () => {
    expect(parsePreviewPushBody(JSON.stringify({ ...valid, projectId: '../etc' }))).toBeNull();
    expect(parsePreviewPushBody(JSON.stringify({ ...valid, actorId: 'x' }))).toBeNull();
  });

  it('rejects a non-string branch when present', () => {
    expect(parsePreviewPushBody(JSON.stringify({ ...valid, branch: 5 }))).toBeNull();
  });
});

describe('createGitOpsRequestHandler', () => {
  const statusBody = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID });
  const stageBody = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, paths: ['a.adoc'] });
  const commitBody = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, message: 'msg' });
  const createBranchBody = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, name: 'feature/x' });

  it('answers status with {ok:true,data} on a success Result', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_STATUS_PATH), recordingResponse(), statusBody);
    expect(response.statusCode).toBe(200);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: { currentBranch: 'main', changes: [], syncStatus: 'up_to_date', provider: 'bitbucket-datacenter', defaultBranch: 'main', lastKnownRemoteHead: null, lastSyncAt: null },
    });
    expect(doubles.getStatus).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
  });

  it('passes a status request for the ignored paths through to the op fn', async () => {
    const doubles = handlerDoubles();
    const body = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, includeIgnored: true });
    const response = await handle(doubles, fakeRequest('POST', GIT_STATUS_PATH), recordingResponse(), body);
    expect(response.statusCode).toBe(200);
    expect(doubles.getStatus).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, includeIgnored: true });
  });

  it('passes the paths of a partial commit through to the op fn', async () => {
    const doubles = handlerDoubles();
    const body = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, message: 'msg', paths: ['a.adoc'] });
    const response = await handle(doubles, fakeRequest('POST', GIT_COMMIT_PATH), recordingResponse(), body);
    expect(response.statusCode).toBe(200);
    expect(doubles.commit).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, message: 'msg', paths: ['a.adoc'] });
  });

  it('answers behind-ahead with {ok:true,data} on a success Result', async () => {
    const doubles = handlerDoubles();
    doubles.getBehindAhead = jest.fn(async () => ({ success: true, value: { behind: 2, ahead: 5, published: true } }));
    const response = await handle(doubles, fakeRequest('POST', GIT_BEHIND_AHEAD_PATH), recordingResponse(), statusBody);
    expect(response.statusCode).toBe(200);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { behind: 2, ahead: 5, published: true } });
    expect(doubles.getBehindAhead).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
  });

  it('answers 400 for behind-ahead on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_BEHIND_AHEAD_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(response.body).toBe('{"error":"Invalid body"}');
    expect(doubles.getBehindAhead).not.toHaveBeenCalled();
  });

  it('rejects a behind-ahead request without the shared secret, same guard as the other endpoints', async () => {
    const doubles = handlerDoubles();
    doubles.secret = 'top-secret';
    const response = await handle(doubles, fakeRequest('POST', GIT_BEHIND_AHEAD_PATH), recordingResponse(), statusBody);
    expect(response.statusCode).toBe(401);
    expect(doubles.getBehindAhead).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for RepositoryNotConnectedError from behind-ahead', async () => {
    const doubles = handlerDoubles();
    doubles.getBehindAhead = jest.fn(async () => ({ success: false, error: new RepositoryNotConnectedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_BEHIND_AHEAD_PATH), recordingResponse(), statusBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RepositoryNotConnectedError' });
  });

  it('answers stage with {ok:true,data} on a success Result', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_STAGE_PATH), recordingResponse(), stageBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { staged: ['a.adoc'] } });
    expect(doubles.stage).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, paths: ['a.adoc'] });
  });

  it('answers unstage with {ok:true,data} on a success Result', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_UNSTAGE_PATH), recordingResponse(), stageBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { staged: [] } });
    expect(doubles.unstage).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, paths: ['a.adoc'] });
  });

  it('answers commit with {ok:true,data} on a success Result, serializing the date as ISO-8601', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_COMMIT_PATH), recordingResponse(), commitBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: { commit: { hash: 'abc123', message: 'msg', authoredAt: '2026-01-01T00:00:00.000Z' } },
    });
    expect(doubles.commit).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, message: 'msg' });
  });

  it('answers 400 for stage/unstage on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_STAGE_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(response.body).toBe('{"error":"Invalid body"}');
    expect(doubles.stage).not.toHaveBeenCalled();
  });

  it('answers 400 for commit on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_COMMIT_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(response.body).toBe('{"error":"Invalid body"}');
    expect(doubles.commit).not.toHaveBeenCalled();
  });

  const connectBody = JSON.stringify({
    projectId: PROJECT_ID,
    actorId: ACTOR_ID,
    provider: 'github',
    remoteUrl: 'https://github.com/example/repo.git',
    token: 'ghp_abcdefghijklmnopqrstuvwxyz1234567890',
  });

  it('answers connect with {ok:true,data} on a success Result, with no {_value} leakage and no token echoed', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_CONNECT_PATH), recordingResponse(), connectBody);
    expect(response.statusCode).toBe(200);
    const parsed = JSON.parse(response.body!);
    expect(parsed).toEqual({
      ok: true,
      data: {
        repository: {
          id: '990e8400-e29b-41d4-a716-446655440020',
          projectId: PROJECT_ID,
          provider: 'github',
          remoteUrl: 'https://github.com/example/repo.git',
          currentBranch: 'main',
          defaultBranch: null,
          syncStatus: 'UP_TO_DATE',
          lastSyncAt: null,
          connectedByUserId: ACTOR_ID,
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      },
    });
    expect(response.body).not.toContain('_value');
    expect(response.body).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz1234567890');
    expect(doubles.connect).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      provider: 'github',
      remoteUrl: 'https://github.com/example/repo.git',
      token: 'ghp_abcdefghijklmnopqrstuvwxyz1234567890',
    });
  });

  it('answers 400 for connect on a malformed/non-UUID/missing-field body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_CONNECT_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.connect).not.toHaveBeenCalled();

    const missingToken = await handle(
      doubles,
      fakeRequest('POST', GIT_CONNECT_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, provider: 'github', remoteUrl: 'https://github.com/example/repo.git' }),
    );
    expect(missingToken.statusCode).toBe(400);
    expect(doubles.connect).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for RepositoryUnreachableError from connect', async () => {
    const doubles = handlerDoubles();
    doubles.connect = jest.fn(async () => ({ success: false, error: new RepositoryUnreachableError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_CONNECT_PATH), recordingResponse(), connectBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RepositoryUnreachableError' });
  });

  it('names an egress-policy refusal from connect distinctly, without any host or address detail', async () => {
    const doubles = handlerDoubles();
    doubles.connect = jest.fn(async () => ({ success: false, error: new RemoteHostNotAllowedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_CONNECT_PATH), recordingResponse(), connectBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RemoteHostNotAllowedError' });
  });

  it('answers {ok:false,error} for AuthenticationFailedError from connect', async () => {
    const doubles = handlerDoubles();
    doubles.connect = jest.fn(async () => ({ success: false, error: new AuthenticationFailedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_CONNECT_PATH), recordingResponse(), connectBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'AuthenticationFailedError' });
  });

  it('answers {ok:false,error} for RepositoryAlreadyConnectedError from connect', async () => {
    const doubles = handlerDoubles();
    doubles.connect = jest.fn(async () => ({ success: false, error: new RepositoryAlreadyConnectedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_CONNECT_PATH), recordingResponse(), connectBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RepositoryAlreadyConnectedError' });
  });

  it('answers {ok:false,error} for InsufficientRoleError from connect', async () => {
    const doubles = handlerDoubles();
    doubles.connect = jest.fn(async () => ({ success: false, error: new InsufficientRoleError('owner') }));
    const response = await handle(doubles, fakeRequest('POST', GIT_CONNECT_PATH), recordingResponse(), connectBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'InsufficientRoleError' });
  });

  const remoteBranchesBody = JSON.stringify({
    provider: 'github',
    remoteUrl: 'https://github.com/example/repo.git',
    token: 'ghp_typedbutnotsubmitted0000',
  });

  it("answers remote-branches with the remote's listing and never echoes the token", async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_REMOTE_BRANCHES_PATH), recordingResponse(), remoteBranchesBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { defaultBranch: 'main', branches: ['develop', 'main'] } });
    expect(response.body).not.toContain('ghp_typedbutnotsubmitted0000');
    expect(doubles.listRemoteBranches).toHaveBeenCalledWith({
      provider: 'github',
      remoteUrl: 'https://github.com/example/repo.git',
      token: 'ghp_typedbutnotsubmitted0000',
    });
  });

  it('answers 400 for remote-branches without a token, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', GIT_REMOTE_BRANCHES_PATH),
      recordingResponse(),
      JSON.stringify({ remoteUrl: 'https://github.com/example/repo.git' }),
    );
    expect(response.statusCode).toBe(400);
    expect(doubles.listRemoteBranches).not.toHaveBeenCalled();
  });

  it.each([
    ['RemoteAccessDeniedError', new RemoteAccessDeniedError()],
    ['RemoteRepositoryNotFoundError', new RemoteRepositoryNotFoundError()],
    ['RemoteHostNotAllowedError', new RemoteHostNotAllowedError()],
    ['AuthenticationFailedError', new AuthenticationFailedError()],
  ])('names a %s from remote-branches by its own stable name', async (name, error) => {
    const doubles = handlerDoubles();
    doubles.listRemoteBranches = jest.fn(async () => ({ success: false, error }));
    const response = await handle(doubles, fakeRequest('POST', GIT_REMOTE_BRANCHES_PATH), recordingResponse(), remoteBranchesBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: name });
  });

  const rotateBody = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, token: 'ghp_rotatednewtoken4321' });

  it('answers credential-rotate with the new hint and never echoes the token', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_ROTATE_CREDENTIAL_PATH), recordingResponse(), rotateBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { tokenHint: '4321' } });
    expect(response.body).not.toContain('ghp_rotatednewtoken4321');
    expect(doubles.rotateCredential).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, token: 'ghp_rotatednewtoken4321' });
  });

  it('answers 400 for credential-rotate on a non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', GIT_ROTATE_CREDENTIAL_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: 'nope', actorId: ACTOR_ID, token: 'tok' }),
    );
    expect(response.statusCode).toBe(400);
    expect(doubles.rotateCredential).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for a rejected token from credential-rotate', async () => {
    const doubles = handlerDoubles();
    doubles.rotateCredential = jest.fn(async () => ({ success: false, error: new AuthenticationFailedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_ROTATE_CREDENTIAL_PATH), recordingResponse(), rotateBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'AuthenticationFailedError' });
  });

  it('answers reattach with whether a working tree was created', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', GIT_REATTACH_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }),
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { reattached: true, branch: 'main' } });
    expect(doubles.reattach).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
  });

  it('answers 400 for reattach on a non-UUID project id, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', GIT_REATTACH_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: 'nope', actorId: ACTOR_ID }),
    );
    expect(response.statusCode).toBe(400);
    expect(doubles.reattach).not.toHaveBeenCalled();
  });

  it('names a missing working tree in the status envelope, so the API can offer re-attaching', async () => {
    const doubles = handlerDoubles();
    doubles.getStatus = jest.fn(async () => ({ success: false, error: new WorkingTreeMissingError() }));
    const response = await handle(
      doubles,
      fakeRequest('POST', GIT_STATUS_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }),
    );
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'WorkingTreeMissingError' });
  });

  it('answers webhook-deregister with whether the provider hook was deleted', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', GIT_WEBHOOK_DEREGISTER_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID }),
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { deregistered: true } });
    expect(doubles.deregisterWebhook).toHaveBeenCalledWith({ projectId: PROJECT_ID });
  });

  it('answers 400 for webhook-deregister on a non-UUID project id, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(
      doubles,
      fakeRequest('POST', GIT_WEBHOOK_DEREGISTER_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: 'nope' }),
    );
    expect(response.statusCode).toBe(400);
    expect(doubles.deregisterWebhook).not.toHaveBeenCalled();
  });

  it('answers branches with {ok:true,data} on a success Result', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_BRANCHES_PATH), recordingResponse(), statusBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { current: 'main', branches: ['main'], remoteBranches: [] } });
    expect(doubles.getBranches).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
  });

  it('answers 400 for branches on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_BRANCHES_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.getBranches).not.toHaveBeenCalled();
  });

  it('answers branch-create with {ok:true,data} on a success Result', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_BRANCH_CREATE_PATH), recordingResponse(), createBranchBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { branch: { name: 'feature/x' } } });
    expect(doubles.createBranch).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, name: 'feature/x' });
  });

  it('answers 400 for branch-create on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_BRANCH_CREATE_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.createBranch).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for ValidationError from branch-create', async () => {
    const doubles = handlerDoubles();
    doubles.createBranch = jest.fn(async () => ({ success: false, error: new ValidationError('Branch name must not be empty') }));
    const response = await handle(doubles, fakeRequest('POST', GIT_BRANCH_CREATE_PATH), recordingResponse(), createBranchBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'ValidationError' });
  });

  it('answers pull-complete with {ok:true,data} on a success Result', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_PULL_COMPLETE_PATH), recordingResponse(), statusBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: { status: 'resolved', operationId: '990e8400-e29b-41d4-a716-446655440010', headCommit: 'abc123' },
    });
    expect(doubles.completePull).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
  });

  it('answers 400 for pull-complete on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_PULL_COMPLETE_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.completePull).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for UnresolvedConflictsError from pull-complete', async () => {
    const doubles = handlerDoubles();
    doubles.completePull = jest.fn(async () => ({ success: false, error: new UnresolvedConflictsError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_PULL_COMPLETE_PATH), recordingResponse(), statusBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'UnresolvedConflictsError' });
  });

  it('answers undo-pull with {ok:true,data} on a success Result', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_UNDO_PULL_PATH), recordingResponse(), statusBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: { operationId: '990e8400-e29b-41d4-a716-446655440011', headCommit: 'def456' },
    });
    expect(doubles.undoPull).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
  });

  it('answers 400 for undo-pull on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_UNDO_PULL_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.undoPull).not.toHaveBeenCalled();
  });

  it('passes the named operation to undo-pull, and answers 400 for one that is no id', async () => {
    const doubles = handlerDoubles();
    const operationId = '990e8400-e29b-41d4-a716-446655440011';
    const named = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, operationId });
    await handle(doubles, fakeRequest('POST', GIT_UNDO_PULL_PATH), recordingResponse(), named);
    expect(doubles.undoPull).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, operationId });

    const malformed = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, operationId: 'latest' });
    const response = await handle(doubles, fakeRequest('POST', GIT_UNDO_PULL_PATH), recordingResponse(), malformed);
    expect(response.statusCode).toBe(400);
    expect(doubles.undoPull).toHaveBeenCalledTimes(1);
  });

  it('carries what an undo would lose along with the refusal', async () => {
    const doubles = handlerDoubles();
    const error = ChangedSinceOperationError.because('newer_operation');
    doubles.undoPull = jest.fn(async () => ({ success: false, error }));
    const response = await handle(doubles, fakeRequest('POST', GIT_UNDO_PULL_PATH), recordingResponse(), statusBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'ChangedSinceOperationError', since: error.since });
  });

  it('answers {ok:false,error} for NothingToUndoError from undo-pull', async () => {
    const doubles = handlerDoubles();
    doubles.undoPull = jest.fn(async () => ({ success: false, error: new NothingToUndoError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_UNDO_PULL_PATH), recordingResponse(), statusBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'NothingToUndoError' });
  });

  it('answers conflicts with {ok:true,data} on a success Result, dispatching to listConflicts', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_CONFLICTS_PATH), recordingResponse(), statusBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: {
        operationId: '990e8400-e29b-41d4-a716-446655440012',
        operationKind: 'PULL',
        targetBranch: null,
        files: [{ path: 'chapters/intro.adoc', isBinary: false, resolved: false }],
      },
    });
    expect(doubles.listConflicts).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
  });

  it('answers 400 for conflicts on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_CONFLICTS_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.listConflicts).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for NoConflictInProgressError from conflicts', async () => {
    const doubles = handlerDoubles();
    doubles.listConflicts = jest.fn(async () => ({ success: false, error: new NoConflictInProgressError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_CONFLICTS_PATH), recordingResponse(), statusBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'NoConflictInProgressError' });
  });

  it('answers conflict-stages with {ok:true,data} on a success Result, dispatching to getConflictStages with the decoded path', async () => {
    const doubles = handlerDoubles();
    const body = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'chapters/intro.adoc' });
    const response = await handle(doubles, fakeRequest('POST', GIT_CONFLICT_STAGES_PATH), recordingResponse(), body);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: { base: 'base text', ours: 'ours text', theirs: 'theirs text', isBinary: false, version: 'v1' },
    });
    expect(doubles.getConflictStages).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'chapters/intro.adoc',
    });
  });

  it('answers 400 for conflict-stages on a malformed/non-UUID/missing-path body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_CONFLICT_STAGES_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.getConflictStages).not.toHaveBeenCalled();

    const withoutPath = await handle(
      doubles,
      fakeRequest('POST', GIT_CONFLICT_STAGES_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }),
    );
    expect(withoutPath.statusCode).toBe(400);
    expect(doubles.getConflictStages).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for GitConflictNotFoundError from conflict-stages', async () => {
    const doubles = handlerDoubles();
    doubles.getConflictStages = jest.fn(async () => ({ success: false, error: new GitConflictNotFoundError('chapters/intro.adoc') }));
    const body = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'chapters/intro.adoc' });
    const response = await handle(doubles, fakeRequest('POST', GIT_CONFLICT_STAGES_PATH), recordingResponse(), body);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'GitConflictNotFoundError' });
  });

  it('answers conflict-resolve with {ok:true,data} on a success Result, dispatching with the full decoded body', async () => {
    const doubles = handlerDoubles();
    const body = JSON.stringify({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'chapters/intro.adoc',
      resolution: 'merged',
      mergedContent: 'resolved content',
    });
    const response = await handle(doubles, fakeRequest('POST', GIT_CONFLICT_RESOLVE_PATH), recordingResponse(), body);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { resolved: true } });
    expect(doubles.resolveConflict).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'chapters/intro.adoc',
      resolution: 'merged',
      mergedContent: 'resolved content',
    });
  });

  it('dispatches conflict-resolve without a mergedContent field when the body omits it (an ours/theirs resolution)', async () => {
    const doubles = handlerDoubles();
    const body = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'chapters/intro.adoc', resolution: 'ours' });
    const response = await handle(doubles, fakeRequest('POST', GIT_CONFLICT_RESOLVE_PATH), recordingResponse(), body);
    expect(response.statusCode).toBe(200);
    expect(doubles.resolveConflict).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'chapters/intro.adoc',
      resolution: 'ours',
    });
    const calledWith = doubles.resolveConflict.mock.calls[0][0];
    expect(Object.prototype.hasOwnProperty.call(calledWith, 'mergedContent')).toBe(false);
  });

  it('answers 400 for conflict-resolve on a malformed body, a missing path, or an unrecognised resolution', async () => {
    const doubles = handlerDoubles();
    const malformed = await handle(doubles, fakeRequest('POST', GIT_CONFLICT_RESOLVE_PATH), recordingResponse(), '{bad');
    expect(malformed.statusCode).toBe(400);

    const missingPath = await handle(
      doubles,
      fakeRequest('POST', GIT_CONFLICT_RESOLVE_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, resolution: 'ours' }),
    );
    expect(missingPath.statusCode).toBe(400);

    const badResolution = await handle(
      doubles,
      fakeRequest('POST', GIT_CONFLICT_RESOLVE_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'x.adoc', resolution: 'theirs; rm -rf /' }),
    );
    expect(badResolution.statusCode).toBe(400);
    expect(doubles.resolveConflict).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for InvalidResolutionError from conflict-resolve', async () => {
    const doubles = handlerDoubles();
    doubles.resolveConflict = jest.fn(async () => ({
      success: false,
      error: new InvalidResolutionError("A 'merged' resolution requires mergedContent"),
    }));
    const body = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'x.adoc', resolution: 'merged' });
    const response = await handle(doubles, fakeRequest('POST', GIT_CONFLICT_RESOLVE_PATH), recordingResponse(), body);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'InvalidResolutionError' });
  });

  it('answers {ok:false,error} for RepositoryNotConnectedError from branches', async () => {
    const doubles = handlerDoubles();
    doubles.getBranches = jest.fn(async () => ({ success: false, error: new RepositoryNotConnectedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_BRANCHES_PATH), recordingResponse(), statusBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RepositoryNotConnectedError' });
  });

  it('answers {ok:false,error} for InsufficientRoleError', async () => {
    const doubles = handlerDoubles();
    doubles.commit = jest.fn(async () => ({ success: false, error: new InsufficientRoleError('editor') }));
    const response = await handle(doubles, fakeRequest('POST', GIT_COMMIT_PATH), recordingResponse(), commitBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'InsufficientRoleError' });
  });

  it('answers {ok:false,error} for GitOperationInProgressError', async () => {
    const doubles = handlerDoubles();
    doubles.stage = jest.fn(async () => ({ success: false, error: new GitOperationInProgressError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_STAGE_PATH), recordingResponse(), stageBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'GitOperationInProgressError' });
  });

  it('answers {ok:false,error} for RepositoryNotConnectedError', async () => {
    const doubles = handlerDoubles();
    doubles.getStatus = jest.fn(async () => ({ success: false, error: new RepositoryNotConnectedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_STATUS_PATH), recordingResponse(), statusBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RepositoryNotConnectedError' });
  });

  it('answers {ok:false,error} for EmptyCommitMessageError', async () => {
    const doubles = handlerDoubles();
    doubles.commit = jest.fn(async () => ({ success: false, error: new EmptyCommitMessageError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_COMMIT_PATH), recordingResponse(), commitBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'EmptyCommitMessageError' });
  });

  it('answers {ok:false,error} for NothingStagedError', async () => {
    const doubles = handlerDoubles();
    doubles.commit = jest.fn(async () => ({ success: false, error: new NothingStagedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_COMMIT_PATH), recordingResponse(), commitBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'NothingStagedError' });
  });

  it('answers {ok:false,error} for ValidationError', async () => {
    const doubles = handlerDoubles();
    doubles.stage = jest.fn(async () => ({ success: false, error: new ValidationError('no files specified') }));
    const response = await handle(doubles, fakeRequest('POST', GIT_STAGE_PATH), recordingResponse(), stageBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'ValidationError' });
  });

  it('answers {ok:false,error} for GitCommandFailedError, without leaking its raw message', async () => {
    const doubles = handlerDoubles();
    doubles.commit = jest.fn(async () => ({ success: false, error: new GitCommandFailedError('rm -rf /secret/path failed') }));
    const response = await handle(doubles, fakeRequest('POST', GIT_COMMIT_PATH), recordingResponse(), commitBody);
    const parsed = JSON.parse(response.body!);
    expect(parsed).toEqual({ ok: false, error: 'GitCommandFailedError' });
    expect(response.body).not.toContain('secret/path');
  });

  it('answers {ok:false,error,path} for LiveContentFlushFailedError, carrying the offending path', async () => {
    const doubles = handlerDoubles();
    doubles.commit = jest.fn(async () => ({ success: false, error: new LiveContentFlushFailedError('chapters/intro.adoc') }));
    const response = await handle(doubles, fakeRequest('POST', GIT_COMMIT_PATH), recordingResponse(), commitBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'LiveContentFlushFailedError', path: 'chapters/intro.adoc' });
  });

  it('answers {ok:false,error,hookMessage} for CommitHookRejectedError, carrying only the sanitized first line', async () => {
    const doubles = handlerDoubles();
    doubles.commit = jest.fn(async () => ({
      success: false,
      error: new CommitHookRejectedError('Ticket number missing\n/home/worker/.git/hooks/pre-commit line 4'),
    }));
    const response = await handle(doubles, fakeRequest('POST', GIT_COMMIT_PATH), recordingResponse(), commitBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'CommitHookRejectedError', hookMessage: 'Ticket number missing' });
    expect(response.body).not.toContain('/home/worker');
  });

  const historyBody = JSON.stringify({
    projectId: PROJECT_ID,
    actorId: ACTOR_ID,
    path: 'chapters/intro.adoc',
    limit: 5,
    cursor: `${'b'.repeat(40)}.5`,
    messageFilter: 'typo',
    authorFilter: 'alice',
  });

  it('answers history with {ok:true,data} on a success Result, dispatching with the parsed fields', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_HISTORY_PATH), recordingResponse(), historyBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: {
        commits: [
          { hash: 'abc123', message: 'Initial commit', authorUserId: ACTOR_ID, authoredAt: '2026-01-01T00:00:00.000Z' },
        ],
        nextCursor: `${'c'.repeat(40)}.1`,
      },
    });
    expect(doubles.getHistory).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'chapters/intro.adoc',
      limit: 5,
      cursor: `${'b'.repeat(40)}.5`,
      messageFilter: 'typo',
      authorFilter: 'alice',
    });
  });

  it('answers 400 for history on a malformed/non-UUID/bad-limit body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_HISTORY_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.getHistory).not.toHaveBeenCalled();

    const badLimit = await handle(
      handlerDoubles(),
      fakeRequest('POST', GIT_HISTORY_PATH),
      recordingResponse(),
      JSON.stringify({ ...JSON.parse(historyBody), limit: -1 }),
    );
    expect(badLimit.statusCode).toBe(400);
  });

  it('answers {ok:false,error} for RepositoryNotConnectedError from history', async () => {
    const doubles = handlerDoubles();
    doubles.getHistory = jest.fn(async () => ({ success: false, error: new RepositoryNotConnectedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_HISTORY_PATH), recordingResponse(), historyBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RepositoryNotConnectedError' });
  });

  const diffBody = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'chapters/intro.adoc' });

  it('answers diff with {ok:true,data} on a success Result, dispatching with the parsed fields', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_DIFF_PATH), recordingResponse(), diffBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { unified: '--- a\n+++ b\n' } });
    expect(doubles.getDiff).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'chapters/intro.adoc' });
  });

  it('answers 400 for diff on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_DIFF_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.getDiff).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for RepositoryNotConnectedError from diff', async () => {
    const doubles = handlerDoubles();
    doubles.getDiff = jest.fn(async () => ({ success: false, error: new RepositoryNotConnectedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_DIFF_PATH), recordingResponse(), diffBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RepositoryNotConnectedError' });
  });

  const blameBody = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'chapters/intro.adoc', ref: 'abc123' });

  it('answers blame with {ok:true,data} on a success Result, dispatching with the parsed fields', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_BLAME_PATH), recordingResponse(), blameBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: {
        lines: [
          { lineNumber: 1, hash: 'abc123', message: 'Initial commit', authorUserId: ACTOR_ID, authoredAt: '2026-01-01T00:00:00.000Z', content: '= Title' },
        ],
      },
    });
    expect(doubles.getBlame).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'chapters/intro.adoc',
      ref: 'abc123',
    });
  });

  it('answers 400 for blame on a malformed/non-UUID/missing-path body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_BLAME_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.getBlame).not.toHaveBeenCalled();

    const missingPath = await handle(
      handlerDoubles(),
      fakeRequest('POST', GIT_BLAME_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }),
    );
    expect(missingPath.statusCode).toBe(400);
  });

  it('answers {ok:false,error} for RepositoryNotConnectedError from blame', async () => {
    const doubles = handlerDoubles();
    doubles.getBlame = jest.fn(async () => ({ success: false, error: new RepositoryNotConnectedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_BLAME_PATH), recordingResponse(), blameBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RepositoryNotConnectedError' });
  });

  const changedFilesBody = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, commit: 'abc1234' });

  it('answers changed files with {ok:true,data}, dispatching with the parsed fields', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_CHANGED_FILES_PATH), recordingResponse(), changedFilesBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: { files: [{ path: 'new.adoc', oldPath: 'old.adoc', status: 'renamed' }] },
    });
    expect(doubles.listChangedFiles).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, commit: 'abc1234' });
  });

  it('dispatches a working-tree changed-files request with no commit', async () => {
    const doubles = handlerDoubles();
    await handle(
      doubles,
      fakeRequest('POST', GIT_CHANGED_FILES_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }),
    );
    expect(doubles.listChangedFiles).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
  });

  it('answers 400 for changed files on a malformed or non-string-commit body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const malformed = await handle(doubles, fakeRequest('POST', GIT_CHANGED_FILES_PATH), recordingResponse(), '{bad');
    expect(malformed.statusCode).toBe(400);
    const badCommit = await handle(
      doubles,
      fakeRequest('POST', GIT_CHANGED_FILES_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, commit: 7 }),
    );
    expect(badCommit.statusCode).toBe(400);
    expect(doubles.listChangedFiles).not.toHaveBeenCalled();
  });

  const fileDiffBody = JSON.stringify({
    projectId: PROJECT_ID,
    actorId: ACTOR_ID,
    path: 'new.adoc',
    oldPath: 'old.adoc',
    commit: 'abc1234',
  });

  it('answers a file diff with {ok:true,data}, dispatching with the parsed fields', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_FILE_DIFF_PATH), recordingResponse(), fileDiffBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: {
        path: 'chapters/intro.adoc',
        status: 'modified',
        oldContent: 'old',
        newContent: 'new',
        isBinary: false,
        tooLarge: false,
      },
    });
    expect(doubles.getFileDiff).toHaveBeenCalledWith({
      projectId: PROJECT_ID,
      actorId: ACTOR_ID,
      path: 'new.adoc',
      oldPath: 'old.adoc',
      commit: 'abc1234',
    });
  });

  it('answers 400 for a file diff with no path or a non-string oldPath, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const missingPath = await handle(
      doubles,
      fakeRequest('POST', GIT_FILE_DIFF_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }),
    );
    expect(missingPath.statusCode).toBe(400);
    const badOldPath = await handle(
      doubles,
      fakeRequest('POST', GIT_FILE_DIFF_PATH),
      recordingResponse(),
      JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, path: 'a.adoc', oldPath: ['x'] }),
    );
    expect(badOldPath.statusCode).toBe(400);
    expect(doubles.getFileDiff).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for a ValidationError from a file diff', async () => {
    const doubles = handlerDoubles();
    doubles.getFileDiff = jest.fn(async () => ({ success: false, error: new ValidationError('not part of change') }));
    const response = await handle(doubles, fakeRequest('POST', GIT_FILE_DIFF_PATH), recordingResponse(), fileDiffBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'ValidationError' });
  });

  const discardBody = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, paths: ['a.adoc'], fingerprint: 'f1' });

  it('answers discard-preview with the complete list and its fingerprint', async () => {
    const doubles = handlerDoubles();
    const body = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID });
    const response = await handle(doubles, fakeRequest('POST', GIT_DISCARD_PREVIEW_PATH), recordingResponse(), body);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: { changes: [{ path: 'a.adoc', changeType: 'modified', untracked: false }], fingerprint: 'f1' },
    });
    expect(doubles.previewDiscard).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID });
  });

  it('answers discard with {ok:true,data} on a success Result, dispatching with the parsed fields', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_DISCARD_PATH), recordingResponse(), discardBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({ ok: true, data: { restoredPaths: ['a.adoc'] } });
    expect(doubles.discard).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, paths: ['a.adoc'], fingerprint: 'f1' });
  });

  it('answers 400 for discard on a malformed/non-UUID/non-array-paths body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_DISCARD_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.discard).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for RepositoryNotConnectedError from discard', async () => {
    const doubles = handlerDoubles();
    doubles.discard = jest.fn(async () => ({ success: false, error: new RepositoryNotConnectedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_DISCARD_PATH), recordingResponse(), discardBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RepositoryNotConnectedError' });
  });

  const amendBody = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, message: 'msg' });

  it('answers amend with {ok:true,data} on a success Result, serializing the date as ISO-8601', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_AMEND_PATH), recordingResponse(), amendBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: { commit: { hash: 'def456', message: 'msg', authoredAt: '2026-01-01T00:00:00.000Z' } },
    });
    expect(doubles.amend).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, message: 'msg' });
  });

  it('answers 400 for amend on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_AMEND_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.amend).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for CommitAlreadyPushedError from amend', async () => {
    const doubles = handlerDoubles();
    doubles.amend = jest.fn(async () => ({ success: false, error: new CommitAlreadyPushedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_AMEND_PATH), recordingResponse(), amendBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'CommitAlreadyPushedError' });
  });

  const previewBody = JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID, branch: 'main' });

  it('answers preview-pull with {ok:true,data} on a success Result', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_PREVIEW_PULL_PATH), recordingResponse(), previewBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: {
        incomingCommits: [
          { hash: 'abc123', message: 'Remote change', authorUserId: ACTOR_ID, authoredAt: '2026-01-01T00:00:00.000Z' },
        ],
        changedPaths: ['chapters/intro.adoc'],
      },
    });
    expect(doubles.previewPull).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, branch: 'main' });
  });

  it('answers 400 for preview-pull on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_PREVIEW_PULL_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.previewPull).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for RepositoryUnreachableError from preview-pull', async () => {
    const doubles = handlerDoubles();
    doubles.previewPull = jest.fn(async () => ({ success: false, error: new RepositoryUnreachableError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_PREVIEW_PULL_PATH), recordingResponse(), previewBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RepositoryUnreachableError' });
  });

  it('answers preview-push with {ok:true,data} on a success Result', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_PREVIEW_PUSH_PATH), recordingResponse(), previewBody);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body!)).toEqual({
      ok: true,
      data: {
        outgoingCommits: [
          { hash: 'def456', message: 'Local change', authorUserId: ACTOR_ID, authoredAt: '2026-01-01T00:00:00.000Z' },
        ],
        changedPaths: ['chapters/outro.adoc'],
      },
    });
    expect(doubles.previewPush).toHaveBeenCalledWith({ projectId: PROJECT_ID, actorId: ACTOR_ID, branch: 'main' });
  });

  it('answers 400 for preview-push on a malformed/non-UUID body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_PREVIEW_PUSH_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(doubles.previewPush).not.toHaveBeenCalled();
  });

  it('answers {ok:false,error} for RepositoryNotConnectedError from preview-push', async () => {
    const doubles = handlerDoubles();
    doubles.previewPush = jest.fn(async () => ({ success: false, error: new RepositoryNotConnectedError() }));
    const response = await handle(doubles, fakeRequest('POST', GIT_PREVIEW_PUSH_PATH), recordingResponse(), previewBody);
    expect(JSON.parse(response.body!)).toEqual({ ok: false, error: 'RepositoryNotConnectedError' });
  });

  it('answers 400 with a JSON error object on an invalid body, without calling the op fn', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', GIT_STATUS_PATH), recordingResponse(), '{bad');
    expect(response.statusCode).toBe(400);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(response.body).toBe('{"error":"Invalid body"}');
    expect(doubles.getStatus).not.toHaveBeenCalled();
  });

  it('answers 404 with no body for a wrong method and an unknown path', async () => {
    const doubles = handlerDoubles();
    const wrongMethod = await handle(doubles, fakeRequest('GET', GIT_STATUS_PATH), recordingResponse(), statusBody);
    expect(wrongMethod.statusCode).toBe(404);
    expect(wrongMethod.headers).toBeUndefined();
    expect(wrongMethod.body).toBeUndefined();

    const unknownPath = await handle(doubles, fakeRequest('POST', '/internal/git/nope'), recordingResponse(), statusBody);
    expect(unknownPath.statusCode).toBe(404);
    expect(doubles.getStatus).not.toHaveBeenCalled();
  });

  it('matches the route with a query string appended', async () => {
    const doubles = handlerDoubles();
    const response = await handle(doubles, fakeRequest('POST', `${GIT_STATUS_PATH}?revision=7`), recordingResponse(), statusBody);
    expect(response.statusCode).toBe(200);
  });

  it('logs the cause and answers a JSON 500 when the op fn throws unexpectedly', async () => {
    const doubles = handlerDoubles();
    const boom = new Error('boom');
    doubles.getStatus = jest.fn(async () => {
      throw boom;
    });
    const response = await handle(doubles, fakeRequest('POST', GIT_STATUS_PATH), recordingResponse(), statusBody);
    expect(response.statusCode).toBe(500);
    expect(response.headers).toEqual(JSON_HEADERS);
    expect(JSON.parse(response.body!)).toEqual({ error: 'status failed' });
    expect(doubles.logger.error).toHaveBeenCalledWith({ err: boom }, 'status failed');
  });

  it('never echoes the configured secret in any response body', async () => {
    const doubles = handlerDoubles();
    doubles.secret = 'super-secret-value';
    const response = await handle(
      doubles,
      fakeRequest('POST', GIT_STATUS_PATH, { 'x-git-worker-internal-secret': 'wrong' }),
      recordingResponse(),
      statusBody,
    );
    expect(response.statusCode).toBe(401);
    expect(response.body ?? '').not.toContain('super-secret-value');
  });

  it('logs a refused secret, naming both settings but never either value', async () => {
    const doubles = handlerDoubles();
    doubles.secret = 'super-secret-value';
    await handle(
      doubles,
      fakeRequest('POST', GIT_STATUS_PATH, { 'x-git-worker-internal-secret': 'wrong-sent-value' }),
      recordingResponse(),
      statusBody,
    );

    expect(doubles.logger.warn).toHaveBeenCalledTimes(1);
    const [fields, message] = doubles.logger.warn.mock.calls[0];
    expect(fields).toEqual({ path: GIT_STATUS_PATH, secretSent: true });
    expect(message).toMatch(/ASCIIDOCOLLAB_GIT_WORKER_SECRET.*ASCIIDOCOLLAB_GIT_WORKER_INTERNAL_SECRET/);
    expect(JSON.stringify(doubles.logger.warn.mock.calls)).not.toMatch(/super-secret-value|wrong-sent-value/);
  });

  it('says so when a request carries no secret at all', async () => {
    const doubles = handlerDoubles();
    doubles.secret = 'super-secret-value';
    await handle(doubles, fakeRequest('POST', GIT_STATUS_PATH), recordingResponse(), statusBody);

    expect(doubles.logger.warn.mock.calls[0][0]).toEqual({ path: GIT_STATUS_PATH, secretSent: false });
  });

  it('rejects a secret of a different length and accepts the exact one', async () => {
    const shortSecret = handlerDoubles();
    shortSecret.secret = 'top-secret';
    const rejected = await handle(
      shortSecret,
      fakeRequest('POST', GIT_STATUS_PATH, { 'x-git-worker-internal-secret': 'short' }),
      recordingResponse(),
      statusBody,
    );
    expect(rejected.statusCode).toBe(401);
    expect(shortSecret.getStatus).not.toHaveBeenCalled();

    const exact = handlerDoubles();
    exact.secret = 'top-secret';
    const accepted = await handle(
      exact,
      fakeRequest('POST', GIT_STATUS_PATH, { 'x-git-worker-internal-secret': 'top-secret' }),
      recordingResponse(),
      statusBody,
    );
    expect(accepted.statusCode).toBe(200);
  });

  it('rejects a same-length but wrong secret (constant-time compare still denies)', async () => {
    const doubles = handlerDoubles();
    doubles.secret = 'top-secret';
    const response = await handle(
      doubles,
      fakeRequest('POST', GIT_STATUS_PATH, { 'x-git-worker-internal-secret': 'TOP-SECRET' }),
      recordingResponse(),
      statusBody,
    );
    expect(response.statusCode).toBe(401);
  });

  it('answers 413 and closes the connection once the body passes the cap', async () => {
    const doubles = handlerDoubles();
    const request = fakeRequest('POST', GIT_STATUS_PATH);
    const response = recordingResponse();
    const done = startHandling(doubles, request, response);
    request.write(Buffer.alloc(MAX_BODY_BYTES + 1, 120));
    await done;
    expect(response.statusCode).toBe(413);
    expect(response.headers).toEqual({ connection: 'close' });
    expect(request.listenerCount('data')).toBe(0);
    expect(request.isPaused()).toBe(true);
    request.destroy();
  });

  it('does not write a second time when the response head is already out', async () => {
    const doubles = handlerDoubles();
    const request = fakeRequest('POST', GIT_STATUS_PATH);
    const response = recordingResponse(true);
    const done = startHandling(doubles, request, response);
    request.destroy(new Error('socket reset'));
    await done;
    expect(response.statusCode).toBeUndefined();
    expect(response.ended).toBe(false);
  });
});

describe('internal git server (HTTP)', () => {
  let server: Server;
  let baseUrl: string;

  async function waitListening(target: Server): Promise<void> {
    if (target.listening) return;
    await new Promise<void>((resolve) => target.once('listening', () => resolve()));
  }

  async function startWith(options: { secret?: string } = {}): Promise<void> {
    const doubles = handlerDoubles();
    server = await startInternalGitServer({
      host: '127.0.0.1',
      port: 0,
      logger: silentLogger,
      getStatus: doubles.getStatus,
      getBehindAhead: doubles.getBehindAhead,
      stage: doubles.stage,
      unstage: doubles.unstage,
      commit: doubles.commit,
      connect: doubles.connect,
      listRemoteBranches: doubles.listRemoteBranches,
      rotateCredential: doubles.rotateCredential,
      getBranches: doubles.getBranches,
      createBranch: doubles.createBranch,
      completePull: doubles.completePull,
      undoPull: doubles.undoPull,
      listConflicts: doubles.listConflicts,
      getConflictStages: doubles.getConflictStages,
      resolveConflict: doubles.resolveConflict,
      getHistory: doubles.getHistory,
      getDiff: doubles.getDiff,
      getBlame: doubles.getBlame,
      listChangedFiles: doubles.listChangedFiles,
      getFileDiff: doubles.getFileDiff,
      previewDiscard: doubles.previewDiscard,
      discard: doubles.discard,
      amend: doubles.amend,
      previewPull: doubles.previewPull,
      previewPush: doubles.previewPush,
      deregisterWebhook: doubles.deregisterWebhook,
      reattach: doubles.reattach,
      ...options,
    });
    await waitListening(server);
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  }

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('returns 404 for the wrong method or path', async () => {
    await startWith();
    const wrongMethod = await fetch(`${baseUrl}${GIT_STATUS_PATH}`, { method: 'GET' });
    expect(wrongMethod.status).toBe(404);
    const wrongPath = await fetch(`${baseUrl}/nope`, { method: 'POST', body: '{}' });
    expect(wrongPath.status).toBe(404);
  });

  it('answers a real request end to end', async () => {
    await startWith();
    const response = await fetch(`${baseUrl}${GIT_STATUS_PATH}`, {
      method: 'POST',
      body: JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: { currentBranch: 'main', changes: [], syncStatus: 'up_to_date', provider: 'bitbucket-datacenter', defaultBranch: 'main', lastKnownRemoteHead: null, lastSyncAt: null },
    });
  });

  it('answers a real behind-ahead request end to end', async () => {
    await startWith();
    const response = await fetch(`${baseUrl}${GIT_BEHIND_AHEAD_PATH}`, {
      method: 'POST',
      body: JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { behind: 0, ahead: 0, published: true } });
  });

  it('answers a real conflicts request end to end', async () => {
    await startWith();
    const response = await fetch(`${baseUrl}${GIT_CONFLICTS_PATH}`, {
      method: 'POST',
      body: JSON.stringify({ projectId: PROJECT_ID, actorId: ACTOR_ID }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: {
        operationId: '990e8400-e29b-41d4-a716-446655440012',
        operationKind: 'PULL',
        targetBranch: null,
        files: [{ path: 'chapters/intro.adoc', isBinary: false, resolved: false }],
      },
    });
  });

  it('rejects (does not crash) when the port is already in use', async () => {
    await startWith();
    const inUsePort = (server.address() as AddressInfo).port;
    const doubles = handlerDoubles();
    await expect(
      startInternalGitServer({
        host: '127.0.0.1',
        port: inUsePort,
        logger: silentLogger,
        getStatus: doubles.getStatus,
        getBehindAhead: doubles.getBehindAhead,
        stage: doubles.stage,
        unstage: doubles.unstage,
        commit: doubles.commit,
      connect: doubles.connect,
      listRemoteBranches: doubles.listRemoteBranches,
      rotateCredential: doubles.rotateCredential,
        getBranches: doubles.getBranches,
        createBranch: doubles.createBranch,
        completePull: doubles.completePull,
        undoPull: doubles.undoPull,
        listConflicts: doubles.listConflicts,
        getConflictStages: doubles.getConflictStages,
        resolveConflict: doubles.resolveConflict,
        getHistory: doubles.getHistory,
        getDiff: doubles.getDiff,
        getBlame: doubles.getBlame,
        listChangedFiles: doubles.listChangedFiles,
        getFileDiff: doubles.getFileDiff,
        previewDiscard: doubles.previewDiscard,
        discard: doubles.discard,
        amend: doubles.amend,
        previewPull: doubles.previewPull,
        previewPush: doubles.previewPush,
        deregisterWebhook: doubles.deregisterWebhook,
        reattach: doubles.reattach,
      }),
    ).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });
});

describe('startInternalGitServer wiring', () => {
  let listening: Server | undefined;

  afterEach(async () => {
    const running = listening;
    listening = undefined;
    if (running) await new Promise<void>((resolve) => running.close(() => resolve()));
  });

  it('logs the bind details and keeps exactly one late-error listener', async () => {
    const logger = fakeLogger();
    const doubles = handlerDoubles();
    const server = await startInternalGitServer({
      host: '127.0.0.1',
      port: 0,
      logger: asLogger(logger),
      getStatus: doubles.getStatus,
      getBehindAhead: doubles.getBehindAhead,
      stage: doubles.stage,
      unstage: doubles.unstage,
      commit: doubles.commit,
      connect: doubles.connect,
      listRemoteBranches: doubles.listRemoteBranches,
      rotateCredential: doubles.rotateCredential,
      getBranches: doubles.getBranches,
      createBranch: doubles.createBranch,
      completePull: doubles.completePull,
      undoPull: doubles.undoPull,
      listConflicts: doubles.listConflicts,
      getConflictStages: doubles.getConflictStages,
      resolveConflict: doubles.resolveConflict,
      getHistory: doubles.getHistory,
      getDiff: doubles.getDiff,
      getBlame: doubles.getBlame,
      listChangedFiles: doubles.listChangedFiles,
      getFileDiff: doubles.getFileDiff,
      previewDiscard: doubles.previewDiscard,
      discard: doubles.discard,
      amend: doubles.amend,
      previewPull: doubles.previewPull,
      previewPush: doubles.previewPush,
      deregisterWebhook: doubles.deregisterWebhook,
      reattach: doubles.reattach,
    });
    listening = server;
    expect(logger.info).toHaveBeenCalledWith(
      { port: 0, host: '127.0.0.1', tls: false },
      'Git-worker internal RPC server listening',
    );
    expect(server.listenerCount('error')).toBe(1);
    const late = new Error('late failure');
    server.emit('error', late);
    expect(logger.error).toHaveBeenCalledWith({ err: late }, 'Git-worker internal RPC server error');
  });
});
