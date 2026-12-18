/**
 * Direct unit tests for the git-import API client (`src/lib/api/git.ts`): starting an import into
 * a brand-new project, and polling the long-running operation it returns.
 */
import { API_BASE_URL } from '@/lib/api/base-url';
import {
  amendCommit,
  checkoutBranch,
  commitChanges,
  completePull,
  connectRepository,
  createBranch,
  discardChanges,
  previewDiscard,
  disconnectRepository,
  getBehindAhead,
  getGitConnection,
  getGitLiveUpdates,
  getBlame,
  getBranches,
  getConflicts,
  getConflictStages,
  getFileDiff,
  listChangedFiles,
  getGitOperation,
  getGitProviders,
  getGitStatus,
  getGitTreeStatus,
  getHistory,
  getPullPreview,
  getPushPreview,
  importRepository,
  initializeRepository,
  isGitOperationTerminal,
  listRemoteBranches,
  reattachRepository,
  resolveConflict,
  rotateGitCredential,
  startPull,
  startPush,
  startRemoteRefresh,
  undoPull,
} from '@/lib/api/git';

const fetchMock = jest.fn();
globalThis.fetch = fetchMock as unknown as typeof fetch;

/** Queues one successful JSON response. */
function okOnce(body: unknown): void {
  fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => body });
}

/** Queues one non-ok JSON response. */
function failOnce(status: number, body: unknown): void {
  fetchMock.mockResolvedValueOnce({ ok: false, status, json: async () => body });
}

/** The URL of the single fetch performed by the call under test. */
function requestUrl(): string {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  return String(fetchMock.mock.calls[0][0]);
}

/** The init of the single fetch performed by the call under test. */
function requestInit(): RequestInit {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  return fetchMock.mock.calls[0][1] as RequestInit;
}

/** The request body of the single fetch, parsed back from JSON. */
function requestBody(): unknown {
  return JSON.parse(String(requestInit().body));
}

beforeEach(() => {
  fetchMock.mockReset();
});

describe('importRepository', () => {
  test('POSTs provider/remoteUrl/token to the top-level import endpoint and returns the queued operation', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    const result = await importRepository({
      provider: 'github',
      remoteUrl: 'https://github.com/acme/handbook.git',
      token: 'ghp_secret',
    });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/git/import`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({
      provider: 'github',
      remoteUrl: 'https://github.com/acme/handbook.git',
      token: 'ghp_secret',
    });
    expect(result).toEqual({ operationId: 'op1', projectId: 'proj1' });
  });

  test('includes an optional branch only when given', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    await importRepository({
      provider: 'gitlab',
      remoteUrl: 'https://gitlab.com/acme/handbook.git',
      token: 'glpat_secret',
      branch: 'develop',
    });

    expect(requestBody()).toMatchObject({ branch: 'develop' });
  });

  test('sends an account username alongside a Bitbucket Data Center personal token', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    await importRepository({
      provider: 'bitbucket-datacenter',
      remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git',
      token: 'dc_secret',
      accountUsername: 'jsmith',
    });

    expect(requestBody()).toEqual({
      provider: 'bitbucket-datacenter',
      remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git',
      token: 'dc_secret',
      accountUsername: 'jsmith',
    });
  });

  test('surfaces a validation failure', async () => {
    failOnce(400, { error: { code: 'VALIDATION_ERROR', message: 'Invalid Git remote URL' } });

    await expect(
      importRepository({ provider: 'github', remoteUrl: 'not a url', token: 't' }),
    ).rejects.toMatchObject({ status: 400, code: 'VALIDATION_ERROR', message: 'Invalid Git remote URL' });
  });

  test('surfaces a rate-limited refusal', async () => {
    failOnce(429, { error: { code: 'RATE_LIMITED', message: 'Too many imports' } });

    await expect(
      importRepository({ provider: 'github', remoteUrl: 'https://github.com/a/b.git', token: 't' }),
    ).rejects.toMatchObject({ status: 429, code: 'RATE_LIMITED' });
  });
});

describe('getGitOperation', () => {
  test('GETs the project-scoped operation-status endpoint', async () => {
    const status = { id: 'op1', kind: 'IMPORT', state: 'RUNNING', progress: 42, errorCode: null, driftSummary: null };
    okOnce(status);

    const result = await getGitOperation('proj1', 'op1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/operations/op1`);
    expect(requestInit().method).toBeUndefined();
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual(status);
  });

  test('surfaces a not-found refusal without leaking whether the operation exists', async () => {
    failOnce(404, { error: { code: 'NOT_FOUND', message: 'Git operation not found' } });

    await expect(getGitOperation('proj1', 'missing')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});

describe('getGitTreeStatus', () => {
  test('GETs the project-scoped tree-status endpoint', async () => {
    const body = { statusByFileNodeId: { 'file-1': 'modified', 'file-2': 'staged' } };
    okOnce(body);

    const result = await getGitTreeStatus('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/tree-status`);
    expect(requestInit().method).toBeUndefined();
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual(body);
  });

  test('surfaces a not-connected refusal for a project with no git repo', async () => {
    failOnce(404, { error: { code: 'NOT_FOUND', message: 'Project is not connected to a git repository' } });

    await expect(getGitTreeStatus('proj1')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});

describe('getGitStatus', () => {
  test('GETs the project-scoped status endpoint', async () => {
    const status = {
      branch: 'main',
      syncStatus: 'UP_TO_DATE',
      ahead: 0,
      behind: 0,
      lastSyncAt: null,
      staged: [{ path: 'a.adoc', changeType: 'modified' }],
      unstaged: [],
      untracked: [],
      conflicted: [],
    };
    okOnce(status);

    const result = await getGitStatus('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/status`);
    expect(requestInit().method).toBeUndefined();
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual(status);
  });

  test('asks for the ignored paths through the query string only when told to', async () => {
    okOnce({});

    await getGitStatus('proj1', { includeIgnored: true });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/status?includeIgnored=true`);
  });

  test('surfaces a not-connected refusal for a project with no git repo', async () => {
    failOnce(404, { error: { code: 'NOT_FOUND', message: 'Project is not connected to a git repository' } });

    await expect(getGitStatus('proj1')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});

describe('commitChanges', () => {
  test('POSTs the trimmed message to the project-scoped commit endpoint', async () => {
    const commit = { hash: 'abc123', message: 'Fix typo', authorUserId: 'user1', authoredAt: '2026-08-24T00:00:00Z' };
    okOnce({ commit });

    const result = await commitChanges('proj1', 'Fix typo');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/commit`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({ message: 'Fix typo' });
    expect(result).toEqual({ commit });
  });

  test('sends only the selected paths for a partial commit', async () => {
    okOnce({ commit: { hash: 'abc123', message: 'Fix typo', authoredAt: '2026-08-24T00:00:00Z' } });

    await commitChanges('proj1', 'Fix typo', ['a.adoc', 'dir/b c.adoc']);

    expect(requestBody()).toEqual({ message: 'Fix typo', paths: ['a.adoc', 'dir/b c.adoc'] });
  });

  test('surfaces a typed refusal, e.g. nothing staged', async () => {
    failOnce(409, { error: { code: 'nothing_staged', message: 'There is nothing staged to commit' } });

    await expect(commitChanges('proj1', 'Fix typo')).rejects.toMatchObject({
      status: 409,
      code: 'nothing_staged',
    });
  });
});

describe('getGitConnection', () => {
  test('GETs the project-scoped connection endpoint', async () => {
    const body = {
      connected: true,
      provider: 'gitlab',
      remoteUrl: 'https://gitlab.internal/docs/handbook.git',
      currentBranch: 'main',
      defaultBranch: 'main',
      connectedAt: '2026-12-01T10:00:00.000Z',
    };
    okOnce(body);

    const result = await getGitConnection('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/connection`);
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual(body);
  });

  test('answers a project without a repository plainly, not with a refusal', async () => {
    okOnce({ connected: false });

    await expect(getGitConnection('proj1')).resolves.toEqual({ connected: false });
  });

  test('surfaces a refusal', async () => {
    failOnce(403, { error: { code: 'FORBIDDEN', message: 'Not a member' } });

    await expect(getGitConnection('proj1')).rejects.toMatchObject({ status: 403 });
  });
});

describe('getGitLiveUpdates', () => {
  test('GETs the project-scoped live-updates endpoint', async () => {
    const body = { mode: 'polling', reason: 'insufficient_permission', delivery: null, failureDetail: null, lastDeliveryAt: null, provider: 'github' };
    okOnce(body);

    const result = await getGitLiveUpdates('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/live-updates`);
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual(body);
  });

  test('surfaces a not-connected refusal', async () => {
    failOnce(404, { error: { code: 'repository_not_connected', message: 'This project has no connected Git repository' } });

    await expect(getGitLiveUpdates('proj1')).rejects.toMatchObject({ status: 404 });
  });
});

describe('getBehindAhead', () => {
  test('GETs the project-scoped behind-ahead endpoint', async () => {
    const body = { behind: 3, ahead: 1 };
    okOnce(body);

    const result = await getBehindAhead('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/behind-ahead`);
    expect(requestInit().method).toBeUndefined();
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual(body);
  });

  test('surfaces a not-connected refusal for a project with no git repo', async () => {
    failOnce(404, { error: { code: 'NOT_FOUND', message: 'Project is not connected to a git repository' } });

    await expect(getBehindAhead('proj1')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});

describe('startPull', () => {
  test('POSTs to the project-scoped pull endpoint with an empty body by default', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    const result = await startPull('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/pull`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({});
    expect(result).toEqual({ operationId: 'op1', projectId: 'proj1' });
  });

  test('includes confirmAffectsOpenFiles only when explicitly requested', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    await startPull('proj1', { confirmAffectsOpenFiles: true });

    expect(requestBody()).toEqual({ confirmAffectsOpenFiles: true });
  });

  test('surfaces the open-files refusal', async () => {
    failOnce(409, { error: { code: 'open_files_need_confirm', message: 'Files are open in live editing sessions' } });

    await expect(startPull('proj1')).rejects.toMatchObject({
      status: 409,
      code: 'open_files_need_confirm',
    });
  });
});

describe('startRemoteRefresh', () => {
  test('POSTs to the project-scoped fetch endpoint with an empty body and returns the operation to poll', async () => {
    okOnce({ operationId: 'op-fetch', projectId: 'proj1' });

    const result = await startRemoteRefresh('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/fetch`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({});
    expect(result).toEqual({ operationId: 'op-fetch', projectId: 'proj1' });
  });

  test('surfaces a refusal from a busy repository', async () => {
    failOnce(409, { error: { code: 'git_operation_in_progress', message: 'busy' } });

    await expect(startRemoteRefresh('proj1')).rejects.toMatchObject({
      status: 409,
      code: 'git_operation_in_progress',
    });
  });
});

describe('startPush', () => {
  test('POSTs to the project-scoped push endpoint with an empty body', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    const result = await startPush('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/push`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({});
    expect(result).toEqual({ operationId: 'op1', projectId: 'proj1' });
  });

  test('surfaces a refusal', async () => {
    failOnce(403, { error: { code: 'insufficient_role', message: 'You need editor access to push.' } });

    await expect(startPush('proj1')).rejects.toMatchObject({
      status: 403,
      code: 'insufficient_role',
    });
  });
});

describe('getBranches', () => {
  test('GETs the project-scoped branches endpoint', async () => {
    const body = { current: 'main', branches: [{ name: 'main', isCurrent: true, isRemoteOnly: false }, { name: 'dev', isCurrent: false, isRemoteOnly: false }] };
    okOnce(body);

    const result = await getBranches('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/branches`);
    expect(requestInit().method).toBeUndefined();
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual(body);
  });

  test('surfaces a not-connected refusal for a project with no git repo', async () => {
    failOnce(404, { error: { code: 'repository_not_connected', message: 'This project has no connected Git repository' } });

    await expect(getBranches('proj1')).rejects.toMatchObject({
      status: 404,
      code: 'repository_not_connected',
    });
  });
});

describe('createBranch', () => {
  test('POSTs the name to the project-scoped branches endpoint', async () => {
    const branch = { name: 'feature/x', isCurrent: false, isRemoteOnly: false };
    okOnce({ branch });

    const result = await createBranch('proj1', 'feature/x');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/branches`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({ name: 'feature/x' });
    expect(result).toEqual({ branch });
  });

  test('surfaces a refusal, e.g. insufficient role', async () => {
    failOnce(403, { error: { code: 'insufficient_role', message: 'You do not have the required role for this action' } });

    await expect(createBranch('proj1', 'feature/x')).rejects.toMatchObject({
      status: 403,
      code: 'insufficient_role',
    });
  });
});

describe('checkoutBranch', () => {
  test('POSTs the branch name to the project-scoped checkout endpoint, omitting unset flags', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    const result = await checkoutBranch('proj1', { name: 'dev' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/checkout`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({ name: 'dev' });
    expect(result).toEqual({ operationId: 'op1', projectId: 'proj1' });
  });

  test('includes confirmAffectsOpenFiles only when explicitly requested', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    await checkoutBranch('proj1', { name: 'dev', confirmAffectsOpenFiles: true });

    expect(requestBody()).toEqual({ name: 'dev', confirmAffectsOpenFiles: true });
  });

  test('includes stashLocal only when explicitly requested', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    await checkoutBranch('proj1', { name: 'dev', stashLocal: true });

    expect(requestBody()).toEqual({ name: 'dev', stashLocal: true });
  });

  test('includes both flags when both are requested', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    await checkoutBranch('proj1', { name: 'dev', confirmAffectsOpenFiles: true, stashLocal: true });

    expect(requestBody()).toEqual({ name: 'dev', confirmAffectsOpenFiles: true, stashLocal: true });
  });

  test('surfaces the uncommitted-changes refusal', async () => {
    failOnce(409, { error: { code: 'uncommitted_changes', message: 'There are uncommitted local changes' } });

    await expect(checkoutBranch('proj1', { name: 'dev' })).rejects.toMatchObject({
      status: 409,
      code: 'uncommitted_changes',
    });
  });

  test('surfaces the open-files refusal', async () => {
    failOnce(409, { error: { code: 'open_files_need_confirm', message: 'Files are open in live editing sessions' } });

    await expect(checkoutBranch('proj1', { name: 'dev', stashLocal: true })).rejects.toMatchObject({
      status: 409,
      code: 'open_files_need_confirm',
    });
  });
});

describe('getConflicts', () => {
  test('GETs the project-scoped conflicts endpoint', async () => {
    const body = {
      inProgress: true,
      operationId: 'op1',
      files: [
        { path: 'a.adoc', isBinary: false, resolved: false },
        { path: 'assets/logo.png', isBinary: true, resolved: true },
      ],
    };
    okOnce(body);

    const result = await getConflicts('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/conflicts`);
    expect(requestInit().method).toBeUndefined();
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual(body);
  });

  test('reads a project with nothing paused as an answer, not a refusal', async () => {
    okOnce({ inProgress: false, files: [] });

    await expect(getConflicts('proj1')).resolves.toEqual({ inProgress: false, files: [] });
  });

  test('surfaces a refusal for a project that is not there', async () => {
    failOnce(404, { error: { code: 'NOT_FOUND', message: 'Project not found' } });

    await expect(getConflicts('proj1')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});

describe('getConflictStages', () => {
  test('GETs the project-scoped conflict-stages endpoint, with the encoded path in the query', async () => {
    const body = { base: 'base text', ours: 'ours text', theirs: 'theirs text', isBinary: false, version: 'v1' };
    okOnce(body);

    const result = await getConflictStages('proj1', 'docs/getting started.adoc');

    expect(requestUrl()).toBe(
      `${API_BASE_URL}/api/projects/proj1/git/conflicts/stages?path=${encodeURIComponent('docs/getting started.adoc')}`,
    );
    expect(requestUrl()).toContain('docs%2Fgetting%20started.adoc');
    expect(requestInit().method).toBeUndefined();
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual(body);
  });

  test('surfaces a not-found refusal', async () => {
    failOnce(404, { error: { code: 'NOT_FOUND', message: 'No such conflicting file' } });

    await expect(getConflictStages('proj1', 'missing.adoc')).rejects.toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
  });
});

describe('resolveConflict', () => {
  test('POSTs ours/theirs resolutions without a mergedContent field, naming the file in the body', async () => {
    okOnce({ resolved: true });

    const result = await resolveConflict('proj1', 'a folder/file.adoc', { resolution: 'ours' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/conflicts/resolve`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({ path: 'a folder/file.adoc', resolution: 'ours' });
    expect(result).toEqual({ resolved: true });
  });

  test('includes mergedContent only for a merged resolution', async () => {
    okOnce({ resolved: true });

    await resolveConflict('proj1', 'a.adoc', { resolution: 'merged', mergedContent: '= Final\n', stagesVersion: 'v1' });

    expect(requestBody()).toEqual({ path: 'a.adoc', resolution: 'merged', mergedContent: '= Final\n', stagesVersion: 'v1' });
  });

  test('omits mergedContent for theirs even when one was passed', async () => {
    okOnce({ resolved: true });

    await resolveConflict('proj1', 'a.adoc', { resolution: 'theirs', mergedContent: 'ignored' });

    expect(requestBody()).toEqual({ path: 'a.adoc', resolution: 'theirs' });
  });

  test('surfaces a permission refusal', async () => {
    failOnce(403, { error: { code: 'insufficient_role', message: 'nope' } });

    await expect(resolveConflict('proj1', 'a.adoc', { resolution: 'ours' })).rejects.toMatchObject({
      status: 403,
      code: 'insufficient_role',
    });
  });

  test('surfaces a validation refusal', async () => {
    failOnce(422, { error: { code: 'validation_error', message: 'mergedContent is required' } });

    await expect(resolveConflict('proj1', 'a.adoc', { resolution: 'merged' })).rejects.toMatchObject({
      status: 422,
      code: 'validation_error',
    });
  });
});

describe('completePull', () => {
  test('POSTs an empty body to the project-scoped complete endpoint', async () => {
    okOnce({ operationId: 'op1' });

    const result = await completePull('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/pull/complete`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({});
    expect(result).toEqual({ operationId: 'op1' });
  });

  test('surfaces the unresolved-conflicts refusal', async () => {
    failOnce(409, { error: { code: 'unresolved_conflicts', message: 'files remain unresolved' } });

    await expect(completePull('proj1')).rejects.toMatchObject({
      status: 409,
      code: 'unresolved_conflicts',
    });
  });
});

describe('reattachRepository', () => {
  test('POSTs to the project-scoped reattach endpoint and returns the branch', async () => {
    okOnce({ reattached: true, branch: 'main' });

    const result = await reattachRepository('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/reattach`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual({ reattached: true, branch: 'main' });
  });

  test("surfaces the remote's refusal", async () => {
    failOnce(401, { error: { code: 'authentication_failed', message: 'token rejected' } });

    await expect(reattachRepository('proj1')).rejects.toMatchObject({ status: 401, code: 'authentication_failed' });
  });
});

describe('undoPull', () => {
  test('POSTs an empty body to the project-scoped undo-pull endpoint', async () => {
    okOnce({ operationId: 'op1' });

    const result = await undoPull('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/undo-pull`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({});
    expect(result).toEqual({ operationId: 'op1' });
  });

  test('names the operation it means to undo, so a newer one is never taken back instead', async () => {
    okOnce({ operationId: 'op7' });

    await undoPull('proj1', 'op7');

    expect(requestBody()).toEqual({ operationId: 'op7' });
  });

  test('surfaces the nothing-to-undo refusal', async () => {
    failOnce(409, { error: { code: 'nothing_to_undo', message: 'nothing to undo' } });

    await expect(undoPull('proj1')).rejects.toMatchObject({
      status: 409,
      code: 'nothing_to_undo',
    });
  });

  test('surfaces a permission refusal', async () => {
    failOnce(403, { error: { code: 'insufficient_role', message: 'nope' } });

    await expect(undoPull('proj1')).rejects.toMatchObject({
      status: 403,
      code: 'insufficient_role',
    });
  });
});

describe('connectRepository', () => {
  test('POSTs provider/remoteUrl/token to the project-scoped connect endpoint and returns the repository', async () => {
    const repository = {
      id: 'repo1',
      projectId: 'proj1',
      provider: 'github',
      remoteUrl: 'https://github.com/acme/handbook.git',
      currentBranch: 'main',
      defaultBranch: 'main',
      syncStatus: 'UP_TO_DATE',
      lastSyncAt: null,
      connectedByUserId: 'user1',
      createdAt: '2026-08-24T00:00:00Z',
    };
    okOnce({ repository });

    const result = await connectRepository('proj1', {
      provider: 'github',
      remoteUrl: 'https://github.com/acme/handbook.git',
      token: 'ghp_secret',
    });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/connect`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({
      provider: 'github',
      remoteUrl: 'https://github.com/acme/handbook.git',
      token: 'ghp_secret',
    });
    expect(result).toEqual({ repository });
  });

  test('includes a branch only when given', async () => {
    okOnce({ repository: {} });

    await connectRepository('proj1', {
      provider: 'gitlab',
      remoteUrl: 'https://gitlab.com/acme/handbook.git',
      token: 'glpat_secret',
      branch: 'develop',
    });

    expect(requestBody()).toEqual({
      provider: 'gitlab',
      remoteUrl: 'https://gitlab.com/acme/handbook.git',
      token: 'glpat_secret',
      branch: 'develop',
    });
  });

  test('omits branch when not given', async () => {
    okOnce({ repository: {} });

    await connectRepository('proj1', {
      provider: 'github',
      remoteUrl: 'https://github.com/acme/handbook.git',
      token: 'ghp_secret',
    });

    expect(requestBody()).not.toHaveProperty('branch');
  });

  test('includes an account username when given', async () => {
    okOnce({ repository: {} });
    await connectRepository('proj1', {
      provider: 'bitbucket-datacenter',
      remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git',
      token: 'dc_secret',
      accountUsername: 'jsmith',
    });
    expect(requestBody()).toMatchObject({ provider: 'bitbucket-datacenter', accountUsername: 'jsmith' });
  });

  test('omits the account username when not given', async () => {
    okOnce({ repository: {} });
    await connectRepository('proj1', { provider: 'bitbucket-datacenter', remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git', token: 'dc_secret' });
    expect(requestBody()).not.toHaveProperty('accountUsername');
    expect(requestBody()).not.toHaveProperty('serverUrl');
  });

  test('surfaces an already-connected refusal', async () => {
    failOnce(409, { error: { code: 'already_connected', message: 'This project already has a connected repository' } });

    await expect(
      connectRepository('proj1', { provider: 'github', remoteUrl: 'https://github.com/a/b.git', token: 't' }),
    ).rejects.toMatchObject({ status: 409, code: 'already_connected' });
  });

  test('surfaces a non-owner refusal', async () => {
    failOnce(403, { error: { code: 'insufficient_role', message: 'You do not have the required role for this action' } });

    await expect(
      connectRepository('proj1', { provider: 'github', remoteUrl: 'https://github.com/a/b.git', token: 't' }),
    ).rejects.toMatchObject({ status: 403, code: 'insufficient_role' });
  });
});

describe('initializeRepository', () => {
  test('POSTs provider/remoteUrl/token to the project-scoped initialize endpoint and returns the queued operation', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    const result = await initializeRepository('proj1', {
      provider: 'github',
      remoteUrl: 'https://github.com/acme/handbook.git',
      token: 'ghp_secret',
    });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/initialize`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({
      provider: 'github',
      remoteUrl: 'https://github.com/acme/handbook.git',
      token: 'ghp_secret',
    });
    expect(result).toEqual({ operationId: 'op1', projectId: 'proj1' });
  });

  test('includes a branch only when given', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    await initializeRepository('proj1', {
      provider: 'gitlab',
      remoteUrl: 'https://gitlab.com/acme/handbook.git',
      token: 'glpat_secret',
      branch: 'develop',
    });

    expect(requestBody()).toMatchObject({ branch: 'develop' });
  });

  test('omits branch when not given', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });

    await initializeRepository('proj1', {
      provider: 'github',
      remoteUrl: 'https://github.com/acme/handbook.git',
      token: 'ghp_secret',
    });

    expect(requestBody()).not.toHaveProperty('branch');
  });

  test('includes an account username when given', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });
    await initializeRepository('proj1', {
      provider: 'bitbucket-datacenter',
      remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git',
      token: 'dc_secret',
      accountUsername: 'jsmith',
    });
    expect(requestBody()).toMatchObject({ provider: 'bitbucket-datacenter', accountUsername: 'jsmith' });
  });

  test('omits the account username when not given', async () => {
    okOnce({ operationId: 'op1', projectId: 'proj1' });
    await initializeRepository('proj1', { provider: 'bitbucket-datacenter', remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git', token: 'dc_secret' });
    expect(requestBody()).not.toHaveProperty('accountUsername');
    expect(requestBody()).not.toHaveProperty('serverUrl');
  });

  test('surfaces an already-connected refusal', async () => {
    failOnce(409, { error: { code: 'already_connected', message: 'This project already has a connected repository' } });

    await expect(
      initializeRepository('proj1', { provider: 'github', remoteUrl: 'https://github.com/a/b.git', token: 't' }),
    ).rejects.toMatchObject({ status: 409, code: 'already_connected' });
  });
});

describe('disconnectRepository', () => {
  test('POSTs an empty body to the project-scoped disconnect endpoint', async () => {
    okOnce({ ok: true });

    const result = await disconnectRepository('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/disconnect`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({});
    expect(result).toEqual({ ok: true });
  });

  test('surfaces a not-connected refusal', async () => {
    failOnce(404, { error: { code: 'repository_not_connected', message: 'This project has no connected Git repository' } });

    await expect(disconnectRepository('proj1')).rejects.toMatchObject({
      status: 404,
      code: 'repository_not_connected',
    });
  });

  test('surfaces a non-owner refusal', async () => {
    failOnce(403, { error: { code: 'insufficient_role', message: 'You do not have the required role for this action' } });

    await expect(disconnectRepository('proj1')).rejects.toMatchObject({
      status: 403,
      code: 'insufficient_role',
    });
  });
});

describe('listRemoteBranches', () => {
  test('POSTs the provider, URL and token in the body — never the query string — and returns the listing', async () => {
    okOnce({ defaultBranch: 'main', branches: ['develop', 'main'] });
    const controller = new AbortController();

    const result = await listRemoteBranches(
      { provider: 'github', remoteUrl: 'https://github.com/acme/handbook.git', token: 'ghp_typed' },
      controller.signal,
    );

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/git/remote-branches`);
    expect(requestUrl()).not.toContain('ghp_typed');
    expect(requestInit().method).toBe('POST');
    expect(requestInit().signal).toBe(controller.signal);
    expect(requestBody()).toEqual({ provider: 'github', remoteUrl: 'https://github.com/acme/handbook.git', token: 'ghp_typed' });
    expect(result).toEqual({ defaultBranch: 'main', branches: ['develop', 'main'] });
  });

  test('sends an account username when given', async () => {
    okOnce({ defaultBranch: 'main', branches: ['main'] });
    await listRemoteBranches({ provider: 'bitbucket-datacenter', remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git', token: 'dc', accountUsername: 'jsmith' });
    expect(requestBody()).toEqual({ provider: 'bitbucket-datacenter', remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git', token: 'dc', accountUsername: 'jsmith' });
  });

  test('omits the account username when not given', async () => {
    okOnce({ defaultBranch: 'main', branches: ['main'] });
    await listRemoteBranches({ provider: 'bitbucket-datacenter', remoteUrl: 'https://bitbucket.example.com/scm/docs/handbook.git', token: 'dc' });
    expect(requestBody()).not.toHaveProperty('accountUsername');
    expect(requestBody()).not.toHaveProperty('serverUrl');
  });

  test('surfaces a rejected token as its typed code', async () => {
    failOnce(401, { error: { code: 'authentication_failed', message: 'Authentication with the remote repository failed' } });

    await expect(
      listRemoteBranches({ provider: 'github', remoteUrl: 'https://github.com/acme/handbook.git', token: 'bad' }),
    ).rejects.toMatchObject({ status: 401, code: 'authentication_failed' });
  });

  test('propagates a network failure', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));

    await expect(
      listRemoteBranches({ provider: 'github', remoteUrl: 'https://github.com/acme/handbook.git', token: 't' }),
    ).rejects.toThrow('Failed to fetch');
  });
});

describe('rotateGitCredential', () => {
  test('PUTs the token to the project-scoped credential endpoint and returns the new hint', async () => {
    okOnce({ tokenHint: '…a1b2' });

    const result = await rotateGitCredential('proj1', { token: 'ghp_new_secret' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/credential`);
    expect(requestInit().method).toBe('PUT');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({ token: 'ghp_new_secret' });
    expect(result).toEqual({ tokenHint: '…a1b2' });
  });

  test('sends an account username when given', async () => {
    okOnce({ tokenHint: '…a1b2' });
    await rotateGitCredential('proj1', { token: 'dc_new', accountUsername: 'jsmith' });
    expect(requestBody()).toEqual({ token: 'dc_new', accountUsername: 'jsmith' });
  });

  test('omits the account username when not given', async () => {
    okOnce({ tokenHint: '…a1b2' });
    await rotateGitCredential('proj1', { token: 'dc_new' });
    expect(requestBody()).toEqual({ token: 'dc_new' });
  });

  test('surfaces a not-connected refusal', async () => {
    failOnce(404, { error: { code: 'repository_not_connected', message: 'This project has no connected Git repository' } });

    await expect(rotateGitCredential('proj1', { token: 't' })).rejects.toMatchObject({
      status: 404,
      code: 'repository_not_connected',
    });
  });

  test('surfaces a non-owner refusal', async () => {
    failOnce(403, { error: { code: 'insufficient_role', message: 'You do not have the required role for this action' } });

    await expect(rotateGitCredential('proj1', { token: 't' })).rejects.toMatchObject({
      status: 403,
      code: 'insufficient_role',
    });
  });

  test('never logs the token to the console', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    okOnce({ tokenHint: '…a1b2' });
    const secret = 'ghp_super_secret_token_value';
    await rotateGitCredential('proj1', { token: secret });

    for (const spy of [logSpy, warnSpy, errorSpy]) {
      for (const call of spy.mock.calls) {
        expect(call.join(' ')).not.toContain(secret);
      }
    }
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });
});

describe('getHistory', () => {
  test('GETs the project-scoped history endpoint with no query when no options are given', async () => {
    const commits = [{ hash: 'abc1234567', message: 'Initial commit', authoredAt: '2026-08-24T00:00:00Z' }];
    okOnce({ commits, nextCursor: null });

    const result = await getHistory('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/history`);
    expect(requestInit().method).toBeUndefined();
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual({ commits, nextCursor: null });
  });

  test('sends the cursor and the message/author filters, and returns the next cursor', async () => {
    const cursor = `${'a'.repeat(40)}.50`;
    okOnce({ commits: [], nextCursor: `${'a'.repeat(40)}.100` });

    const result = await getHistory('proj1', { cursor, message: 'fix typo', author: 'alice' });

    expect(requestUrl()).toBe(
      `${API_BASE_URL}/api/projects/proj1/git/history?cursor=${cursor}&message=fix+typo&author=alice`,
    );
    expect(result.nextCursor).toBe(`${'a'.repeat(40)}.100`);
  });

  test('includes path and limit only when given', async () => {
    okOnce({ commits: [] });

    await getHistory('proj1', { path: 'docs/intro.adoc', limit: 20 });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/history?path=docs%2Fintro.adoc&limit=20`);
  });

  test('includes only path when limit is omitted', async () => {
    okOnce({ commits: [] });

    await getHistory('proj1', { path: 'docs/intro.adoc' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/history?path=docs%2Fintro.adoc`);
  });

  test("sends a file-tree path without its leading slash, since git names files relative to the repository", async () => {
    okOnce({ commits: [] });

    await getHistory('proj1', { path: '/docs/intro.adoc' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/history?path=docs%2Fintro.adoc`);
  });

  test('surfaces a not-connected refusal for a project with no git repo', async () => {
    failOnce(404, { error: { code: 'NOT_FOUND', message: 'Project is not connected to a git repository' } });

    await expect(getHistory('proj1')).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });
});

describe('listChangedFiles', () => {
  test("GETs a commit's changed files", async () => {
    const changes = { files: [{ path: 'a.adoc', status: 'modified' }] };
    okOnce(changes);

    const result = await listChangedFiles('proj1', { commit: 'abc1234' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/changes?commit=abc1234`);
    expect(result).toEqual(changes);
  });

  test('GETs the working tree changes with no query when no commit is given', async () => {
    okOnce({ files: [] });

    await listChangedFiles('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/changes`);
  });
});

describe('getFileDiff', () => {
  test("GETs one file's two texts, sending tree paths repository-relative", async () => {
    const diff = {
      path: 'b.adoc',
      oldPath: 'a.adoc',
      status: 'renamed',
      oldContent: 'x',
      newContent: 'y',
      isBinary: false,
      tooLarge: false,
    };
    okOnce(diff);

    const result = await getFileDiff('proj1', { path: '/b.adoc', oldPath: '/a.adoc', commit: 'abc1234' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/file-diff?path=b.adoc&oldPath=a.adoc&commit=abc1234`);
    expect(result).toEqual(diff);
  });

  test('sends only the path for a working-tree file', async () => {
    okOnce({});

    await getFileDiff('proj1', { path: 'a.adoc' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/file-diff?path=a.adoc`);
  });
});

describe('getBlame', () => {
  test('GETs the project-scoped blame endpoint, always including the required path', async () => {
    const blame = { lines: [{ lineNumber: 1, hash: 'abc123', authoredAt: '2026-08-24T00:00:00Z', content: '= Title' }] };
    okOnce(blame);

    const result = await getBlame('proj1', 'a.adoc');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/blame?path=a.adoc`);
    expect(requestInit().method).toBeUndefined();
    expect(result).toEqual(blame);
  });

  test("sends the open file's tree path without its leading slash, since git names files relative to the repository", async () => {
    okOnce({ lines: [] });

    await getBlame('proj1', '/guide.adoc');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/blame?path=guide.adoc`);
  });

  test('strips the leading slash from a nested tree path too', async () => {
    okOnce({ lines: [] });

    await getBlame('proj1', '/chapters/intro.adoc');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/blame?path=chapters%2Fintro.adoc`);
  });

  test('includes ref only when given', async () => {
    okOnce({ lines: [] });

    await getBlame('proj1', 'a.adoc', { ref: 'feature-branch' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/blame?path=a.adoc&ref=feature-branch`);
  });
});

describe('previewDiscard', () => {
  test('reads every change a discard would throw away', async () => {
    const preview = {
      changes: [{ path: 'a.adoc', changeType: 'modified', untracked: false }],
      fingerprint: 'f1',
    };
    okOnce(preview);

    expect(await previewDiscard('proj1')).toEqual(preview);
    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/discard-preview`);
  });

  test('asks about one file and commit for a restore', async () => {
    okOnce({ changes: [], fingerprint: 'f1' });

    await previewDiscard('proj1', { path: 'docs/a.adoc', commit: 'abc1234' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/discard-preview?path=docs%2Fa.adoc&commit=abc1234`);
  });

  test('surfaces that changes are still being written', async () => {
    failOnce(409, { error: { code: 'changes_not_settled', message: 'wait' } });

    await expect(previewDiscard('proj1')).rejects.toMatchObject({ status: 409, code: 'changes_not_settled' });
  });
});

describe('discardChanges', () => {
  test('POSTs the reviewed paths with the fingerprint of what was reviewed', async () => {
    okOnce({ ok: true });

    const result = await discardChanges('proj1', { paths: ['a.adoc', 'b.adoc'], fingerprint: 'f1' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/discard`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({ paths: ['a.adoc', 'b.adoc'], fingerprint: 'f1' });
    expect(result).toEqual({ ok: true });
  });

  test('POSTs the file, the commit and the fingerprint for a restore', async () => {
    okOnce({ ok: true });

    await discardChanges('proj1', { path: 'a.adoc', commit: 'abc123', fingerprint: 'f1' });

    expect(requestBody()).toEqual({ path: 'a.adoc', commit: 'abc123', fingerprint: 'f1' });
  });

  test.each([
    [403, 'insufficient_role'],
    [409, 'changes_outdated'],
  ])('surfaces a %i refusal as %s', async (status, code) => {
    failOnce(status, { error: { code, message: 'nope' } });

    await expect(discardChanges('proj1', { paths: ['a.adoc'], fingerprint: 'f1' })).rejects.toMatchObject({ status, code });
  });
});

describe('amendCommit', () => {
  test('POSTs an empty body to the project-scoped amend endpoint when no message is given', async () => {
    const commit = { hash: 'def456', message: 'Fix typo', authoredAt: '2026-08-24T00:00:00Z' };
    okOnce({ commit });

    const result = await amendCommit('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/amend`);
    expect(requestInit().method).toBe('POST');
    expect(requestInit().credentials).toBe('include');
    expect(requestBody()).toEqual({});
    expect(result).toEqual({ commit });
  });

  test('includes the message only when given', async () => {
    okOnce({ commit: { hash: 'def456', message: 'Better message', authoredAt: '2026-08-24T00:00:00Z' } });

    await amendCommit('proj1', { message: 'Better message' });

    expect(requestBody()).toEqual({ message: 'Better message' });
  });

  test('surfaces the already-pushed refusal', async () => {
    failOnce(409, { error: { code: 'commit_already_pushed', message: 'This commit has already been pushed' } });

    await expect(amendCommit('proj1')).rejects.toMatchObject({
      status: 409,
      code: 'commit_already_pushed',
    });
  });
});

describe('getPullPreview', () => {
  test('GETs the project-scoped pull-preview endpoint with no query when no options are given', async () => {
    const body = {
      incomingCommits: [{ hash: 'abc1234567', message: 'Fix typo', authoredAt: '2026-08-24T00:00:00Z' }],
      changedPaths: ['a.adoc'],
      affectsOpenFiles: false,
    };
    okOnce(body);

    const result = await getPullPreview('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/preview/pull`);
    expect(requestInit().method).toBeUndefined();
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual(body);
  });

  test('includes branch only when given', async () => {
    okOnce({ incomingCommits: [], changedPaths: [], affectsOpenFiles: false });

    await getPullPreview('proj1', { branch: 'develop' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/preview/pull?branch=develop`);
  });

  test('surfaces a not-connected refusal', async () => {
    failOnce(404, { error: { code: 'repository_not_connected', message: 'This project has no connected Git repository' } });

    await expect(getPullPreview('proj1')).rejects.toMatchObject({
      status: 404,
      code: 'repository_not_connected',
    });
  });
});

describe('getPushPreview', () => {
  test('GETs the project-scoped push-preview endpoint with no query when no options are given', async () => {
    const body = {
      outgoingCommits: [{ hash: 'def4567890', message: 'Add section', authoredAt: '2026-08-24T00:00:00Z' }],
      changedPaths: ['b.adoc'],
    };
    okOnce(body);

    const result = await getPushPreview('proj1');

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/preview/push`);
    expect(requestInit().method).toBeUndefined();
    expect(requestInit().credentials).toBe('include');
    expect(result).toEqual(body);
  });

  test('includes branch only when given', async () => {
    okOnce({ outgoingCommits: [], changedPaths: [] });

    await getPushPreview('proj1', { branch: 'develop' });

    expect(requestUrl()).toBe(`${API_BASE_URL}/api/projects/proj1/git/preview/push?branch=develop`);
  });

  test('surfaces a permission refusal', async () => {
    failOnce(403, { error: { code: 'insufficient_role', message: 'You do not have the required role for this action' } });

    await expect(getPushPreview('proj1')).rejects.toMatchObject({
      status: 403,
      code: 'insufficient_role',
    });
  });
});

describe('isGitOperationTerminal', () => {
  test.each([
    ['QUEUED', false],
    ['RUNNING', false],
    ['AWAITING_CONFLICT', false],
    ['SUCCEEDED', true],
    ['FAILED', true],
    ['ABORTED', true],
  ] as const)('%s is terminal: %s', (state, expected) => {
    expect(isGitOperationTerminal(state)).toBe(expected);
  });
});

describe('getGitProviders', () => {
  test('reads which providers this server lets a connection use', async () => {
    const body = {
      providers: [
        { provider: 'github', available: true, reason: null },
        { provider: 'bitbucket-datacenter', available: false, reason: 'datacenter_servers_disabled' },
      ],
    };
    okOnce(body);

    await expect(getGitProviders()).resolves.toEqual(body);
    expect(requestUrl()).toBe(`${API_BASE_URL}/api/git/providers`);
  });

  test('surfaces a refusal', async () => {
    failOnce(401, { error: { code: 'UNAUTHORIZED', message: 'Sign in' } });
    await expect(getGitProviders()).rejects.toMatchObject({ status: 401 });
  });
});
