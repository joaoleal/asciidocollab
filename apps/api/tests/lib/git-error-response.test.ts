import { gitErrorResponse } from '../../src/lib/git-error-response';

describe('gitErrorResponse', () => {
  test.each([
    ['InsufficientRoleError', 403, 'insufficient_role'],
    ['RepositoryNotConnectedError', 404, 'repository_not_connected'],
    ['WorkingTreeMissingError', 409, 'needs_reattach'],
    ['GitOperationInProgressError', 409, 'git_operation_in_progress'],
    ['NothingStagedError', 409, 'nothing_staged'],
    ['EmptyCommitMessageError', 422, 'empty_commit_message'],
    ['ValidationError', 400, 'validation_error'],
    ['GitCommandFailedError', 500, 'git_command_failed'],
    ['UnresolvedConflictsError', 409, 'unresolved_conflicts'],
    ['NothingToUndoError', 409, 'nothing_to_undo'],
    ['GitConflictNotFoundError', 422, 'validation_error'],
    ['NoConflictInProgressError', 404, 'no_conflict_in_progress'],
    ['InvalidResolutionError', 422, 'validation_error'],
    ['RepositoryUnreachableError', 422, 'repository_unreachable'],
    ['RemoteHostNotAllowedError', 422, 'remote_host_not_allowed'],
    ['RemoteHostPrivateAddressError', 422, 'remote_host_private_address'],
    ['RemoteRequiresHttpsError', 422, 'remote_requires_https'],
    ['RemoteUrlHasCredentialsError', 422, 'remote_url_has_credentials'],
    ['BranchExistsOnRemoteError', 409, 'branch_exists_on_remote'],
    ['RepositoryHasReservedNamesError', 422, 'repository_has_reserved_names'],
    ['RemoteAddressNotPermittedError', 422, 'remote_address_not_permitted'],
    ['UserDataCenterServersDisabledError', 422, 'datacenter_servers_disabled'],
    ['NotBitbucketDataCenterServerError', 422, 'not_bitbucket_datacenter_server'],
    ['RemoteRepositoryNotFoundError', 422, 'remote_repository_not_found'],
    ['PushAccessDeniedError', 422, 'remote_push_denied'],
    ['RemoteAccessDeniedError', 422, 'remote_access_denied'],
    ['AuthenticationFailedError', 401, 'authentication_failed'],
    ['RepositoryConnectionExpiredError', 422, 'connection_expired'],
    ['RepositoryAlreadyConnectedError', 409, 'already_connected'],
    ['CommitAlreadyPushedError', 409, 'commit_already_pushed'],
    ['RepositoryTooLargeError', 413, 'repository_too_large'],
  ])('maps %s to %i / %s', (name, status, code) => {
    const result = gitErrorResponse(name);
    expect(result.status).toBe(status);
    expect(result.body.error.code).toBe(code);
    expect(typeof result.body.error.message).toBe('string');
    expect(result.body.error.message.length).toBeGreaterThan(0);
  });

  test('carries a hook refusal\'s message as a detail, and leaves it out when the hook printed nothing', () => {
    expect(gitErrorResponse('CommitHookRejectedError', undefined, 'Missing ticket number')).toEqual({
      status: 422,
      body: {
        error: {
          code: 'commit_hook_rejected',
          message: 'A repository hook refused the commit',
          details: { hookMessage: 'Missing ticket number' },
        },
      },
    });
    expect(gitErrorResponse('CommitHookRejectedError', undefined, '').body.error.details).toBeUndefined();
  });

  test('describes an egress-policy refusal without naming any host or address', () => {
    const result = gitErrorResponse('RemoteHostNotAllowedError');
    expect(result.body.error.message).toBe("The server is not allowed to contact the remote repository's host");
    expect(result.body.error.message).not.toMatch(/\d/);
  });

  test.each(['RemoteAddressNotPermittedError', 'UserDataCenterServersDisabledError', 'NotBitbucketDataCenterServerError'])(
    'describes the Data Center server refusal %s without naming any host or address',
    (name) => {
      const message = gitErrorResponse(name).body.error.message;
      expect(message).not.toMatch(/\d/);
      expect(message).not.toMatch(/https?:/);
    },
  );

  test('maps an unknown error name to a generic 500', () => {
    const result = gitErrorResponse('SomeNoveltyError');
    expect(result.status).toBe(500);
    expect(result.body.error.code).toBe('internal_error');
  });

  test('maps LiveContentFlushFailedError to 409 and surfaces the offending path', () => {
    const result = gitErrorResponse('LiveContentFlushFailedError', '/docs/intro.adoc');
    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe('live_content_flush_failed');
    expect(result.body.error.message).toContain('/docs/intro.adoc');
    expect(result.body.error.details?.path).toBe('/docs/intro.adoc');
    expect((result.body as unknown as Record<string, unknown>).path).toBeUndefined();
  });

  test('maps LiveContentFlushFailedError to a safe generic message when no path is given', () => {
    const result = gitErrorResponse('LiveContentFlushFailedError');
    expect(result.status).toBe(409);
    expect(result.body.error.code).toBe('live_content_flush_failed');
    expect(result.body.error.details).toBeUndefined();
  });

  test('never echoes a worker secret or token even if smuggled in as the error name', () => {
    const result = gitErrorResponse('x-git-worker-internal-secret: abc123');
    expect(result.status).toBe(500);
    expect(JSON.stringify(result.body)).not.toContain('abc123');
  });
});
