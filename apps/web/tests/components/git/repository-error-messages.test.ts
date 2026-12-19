import {
  DATA_CENTER_SERVER_REFUSAL_MESSAGES,
  describeConnectFailure,
  describeOAuthReturn,
  describeDisconnectFailure,
  describeFailedOperation,
  describeHostNotAllowed,
  describeHostPrivateAddress,
  describeInitializeStartFailure,
  describeOAuthStartFailure,
  describeOperationFailure,
  describeRemoteLookupFailure,
  describeRotateFailure,
  remoteHostOf,
} from '@/components/git/repository-error-messages';
import { ApiError } from '@/lib/api/transport';

const ACCESS_DENIED_MESSAGE =
  "The token is valid but doesn't have access to this repository. Grant it access to the repository (read, and write to push) and try again.";
const NOT_FOUND_MESSAGE =
  "No repository was found at this URL, or the token can't see it. Check the URL and the token's repository access.";

/** Builds a refused-request error carrying the backend's typed code. */
function apiError(code: string): ApiError {
  return new ApiError(400, code, 'server prose that must not be shown');
}

describe('describeOperationFailure', () => {
  it('advises checking the remote URL when the repository could not be reached', () => {
    expect(describeOperationFailure('repository_unreachable')).toBe(
      'The repository could not be reached. Check the remote URL and try again.',
    );
  });

  it('advises checking the token when authentication was rejected', () => {
    expect(describeOperationFailure('authentication_failed')).toBe('The token was rejected. Check it and try again.');
  });

  it('falls back to generic wording for an unrecognised error code', () => {
    expect(describeOperationFailure('something_new')).toBe('The initialize failed.');
  });

  it('falls back to generic wording when no error code was reported', () => {
    expect(describeOperationFailure(null)).toBe('The initialize failed.');
  });

  it('uses the caller-supplied generic wording for an unrecognised code', () => {
    expect(describeOperationFailure('something_new', { fallback: 'The import failed.' })).toBe('The import failed.');
  });

  it('names the refused host and points at an administrator when the egress policy refused it', () => {
    expect(
      describeOperationFailure('remote_host_not_allowed', { remoteUrl: 'https://git.internal.example/team/notes.git' }),
    ).toBe(
      'This server is not allowed to reach git.internal.example. Ask an administrator to add the host to the git egress allowlist.',
    );
  });

  it('does not tell the user to check the URL when the egress policy refused the host', () => {
    expect(describeOperationFailure('remote_host_not_allowed', { remoteUrl: 'https://git.internal.example/x.git' })).not.toMatch(
      /could not be reached/i,
    );
  });
});

describe('remoteHostOf', () => {
  it.each([
    ['https://git.internal.example/team/notes.git', 'git.internal.example'],
    ['HTTPS://GIT.Internal.Example:8443/team/notes.git', 'git.internal.example'],
    ['ssh://git@git.internal.example:2222/team/notes.git', 'git.internal.example'],
    ['git@git.internal.example:team/notes.git', 'git.internal.example'],
    ['  https://git.internal.example/team/notes.git  ', 'git.internal.example'],
  ])('reads the host out of %s', (remoteUrl, host) => {
    expect(remoteHostOf(remoteUrl)).toBe(host);
  });

  it.each([[''], ['not a url'], ['/var/repos/notes.git'], ['https://']])('finds no host in %j', (remoteUrl) => {
    expect(remoteHostOf(remoteUrl)).toBeNull();
  });
});

describe('describeHostNotAllowed', () => {
  it('names the host when one can be read from the URL', () => {
    expect(describeHostNotAllowed('https://git.internal.example/team/notes.git')).toBe(
      'This server is not allowed to reach git.internal.example. Ask an administrator to add the host to the git egress allowlist.',
    );
  });

  it('still explains the refusal when no host can be read from the URL', () => {
    expect(describeHostNotAllowed('not a url')).toBe(
      "This server is not allowed to reach the repository's host. Ask an administrator to add the host to the git egress allowlist.",
    );
  });
});

describe('describeConnectFailure', () => {
  it('asks for owner access when the role is insufficient', () => {
    expect(describeConnectFailure(apiError('insufficient_role'))).toBe(
      'You need owner access to connect a repository.',
    );
  });

  it('reports that a repository is already connected', () => {
    expect(describeConnectFailure(apiError('already_connected'))).toBe(
      'This project already has a connected repository.',
    );
  });

  it('advises checking the remote URL when the repository is unreachable', () => {
    expect(describeConnectFailure(apiError('repository_unreachable'))).toBe(
      'The repository could not be reached. Check the remote URL and try again.',
    );
  });

  it('names the refused host when the egress policy refused it', () => {
    expect(describeConnectFailure(apiError('remote_host_not_allowed'), 'https://git.internal.example/team/notes.git')).toBe(
      'This server is not allowed to reach git.internal.example. Ask an administrator to add the host to the git egress allowlist.',
    );
  });

  it('explains an egress refusal even without the submitted URL', () => {
    expect(describeConnectFailure(apiError('remote_host_not_allowed'))).toBe(
      "This server is not allowed to reach the repository's host. Ask an administrator to add the host to the git egress allowlist.",
    );
  });

  it('advises checking the token when authentication failed', () => {
    expect(describeConnectFailure(apiError('authentication_failed'))).toBe(
      'The token was rejected. Check it and try again.',
    );
  });

  it('says the token lacks access, rather than that it was rejected, when the host refused it permission', () => {
    expect(describeConnectFailure(apiError('remote_access_denied'))).toBe(ACCESS_DENIED_MESSAGE);
  });

  it('says the repository was not found, or is hidden from the token, when the host has none at the URL', () => {
    expect(describeConnectFailure(apiError('remote_repository_not_found'))).toBe(NOT_FOUND_MESSAGE);
  });

  it('advises retrying shortly when the git service is unavailable', () => {
    expect(describeConnectFailure(apiError('git_worker_unavailable'))).toBe(
      'The git service is unavailable. Try again shortly.',
    );
  });

  it('asks to wait, not to try again, while the server is still connecting the repository', () => {
    expect(describeConnectFailure(apiError('connect_unfinished'))).toBe(
      'The repository is still being connected. This page shows it as soon as that is done; there is no need to connect again.',
    );
  });

  it('falls back to generic wording for an unrecognised typed code', () => {
    expect(describeConnectFailure(apiError('teapot'))).toBe("Couldn't connect the repository.");
  });

  it('falls back to generic wording for a network failure that is not an API error', () => {
    expect(describeConnectFailure(new TypeError('Failed to fetch'))).toBe("Couldn't connect the repository.");
  });
});

describe('describeOAuthStartFailure', () => {
  it('asks for owner access when the role is insufficient', () => {
    expect(describeOAuthStartFailure(apiError('insufficient_role'))).toBe(
      'You need owner access to connect a repository.',
    );
  });

  it('reports that guided connect is unavailable for the provider', () => {
    expect(describeOAuthStartFailure(apiError('oauth_not_configured'))).toBe(
      'Guided connect is not available for this provider.',
    );
  });

  it('asks for a valid remote URL when the request failed validation', () => {
    expect(describeOAuthStartFailure(apiError('validation_error'))).toBe('Enter a valid remote URL first.');
  });

  it('falls back to generic wording for an unrecognised typed code', () => {
    expect(describeOAuthStartFailure(apiError('teapot'))).toBe("Couldn't start the guided connection.");
  });

  it('falls back to generic wording for a network failure that is not an API error', () => {
    expect(describeOAuthStartFailure(new TypeError('Failed to fetch'))).toBe("Couldn't start the guided connection.");
  });
});

describe('describeInitializeStartFailure', () => {
  it('asks for owner access when the role is insufficient', () => {
    expect(describeInitializeStartFailure(apiError('insufficient_role'))).toBe(
      'You need owner access to initialize a repository.',
    );
  });

  it('reports that a repository is already connected', () => {
    expect(describeInitializeStartFailure(apiError('already_connected'))).toBe(
      'This project already has a connected repository.',
    );
  });

  it('advises retrying shortly when the git service is unavailable', () => {
    expect(describeInitializeStartFailure(apiError('git_worker_unavailable'))).toBe(
      'The git service is unavailable. Try again shortly.',
    );
  });

  it('falls back to generic wording for an unrecognised typed code', () => {
    expect(describeInitializeStartFailure(apiError('teapot'))).toBe("Couldn't start the initialize.");
  });

  it('falls back to generic wording for a network failure that is not an API error', () => {
    expect(describeInitializeStartFailure(new TypeError('Failed to fetch'))).toBe("Couldn't start the initialize.");
  });
});

describe('describeDisconnectFailure', () => {
  it('asks for owner access when the role is insufficient', () => {
    expect(describeDisconnectFailure(apiError('insufficient_role'))).toBe(
      'You need owner access to disconnect this repository.',
    );
  });

  it('reports that the project has no connected repository', () => {
    expect(describeDisconnectFailure(apiError('repository_not_connected'))).toBe(
      'This project has no connected repository.',
    );
  });

  it('falls back to generic wording for an unrecognised typed code', () => {
    expect(describeDisconnectFailure(apiError('teapot'))).toBe("Couldn't disconnect the repository.");
  });

  it('falls back to generic wording for a network failure that is not an API error', () => {
    expect(describeDisconnectFailure(new TypeError('Failed to fetch'))).toBe("Couldn't disconnect the repository.");
  });
});

describe('describeRotateFailure', () => {
  it('asks for owner access when the role is insufficient', () => {
    expect(describeRotateFailure(apiError('insufficient_role'))).toBe(
      'You need owner access to rotate this credential.',
    );
  });

  it('reports that the project has no connected repository', () => {
    expect(describeRotateFailure(apiError('repository_not_connected'))).toBe(
      'This project has no connected repository.',
    );
  });

  it('says the new token was rejected and the stored one is unchanged', () => {
    expect(describeRotateFailure(apiError('authentication_failed'))).toBe(
      'The new token was rejected — it may be mistyped or expired. The current credential is unchanged.',
    );
  });

  it('says the new token lacks access to the repository and the stored one is unchanged', () => {
    expect(describeRotateFailure(apiError('remote_access_denied'))).toBe(
      `${ACCESS_DENIED_MESSAGE} The current credential is unchanged.`,
    );
  });

  it('says the token could not be checked when the repository is unreachable, leaving the stored one', () => {
    expect(describeRotateFailure(apiError('repository_unreachable'))).toBe(
      "The repository could not be reached, so the new token couldn't be checked. The current credential is unchanged.",
    );
  });

  it('says the repository was not found when the host has none at the connected URL', () => {
    expect(describeRotateFailure(apiError('remote_repository_not_found'))).toBe(
      `${NOT_FOUND_MESSAGE} The current credential is unchanged.`,
    );
  });

  it('points at the egress allowlist when the host is not allowed', () => {
    expect(describeRotateFailure(apiError('remote_host_not_allowed'))).toBe(
      "This server is not allowed to reach the repository's host. Ask an administrator to add the host to the git egress allowlist.",
    );
  });

  it('advises retrying shortly when the git service is unavailable', () => {
    expect(describeRotateFailure(apiError('git_worker_unavailable'))).toBe(
      'The git service is unavailable. Try again shortly.',
    );
  });

  it('falls back to generic wording for an unrecognised typed code', () => {
    expect(describeRotateFailure(apiError('teapot'))).toBe("Couldn't rotate the credential.");
  });

  it('falls back to generic wording for a network failure that is not an API error', () => {
    expect(describeRotateFailure(new TypeError('Failed to fetch'))).toBe("Couldn't rotate the credential.");
  });
});

describe('describeRemoteLookupFailure', () => {
  it('says the token was rejected', () => {
    expect(describeRemoteLookupFailure(apiError('authentication_failed'))).toBe(
      'The token was rejected — check that it is correct and has not expired.',
    );
  });

  it('says the token lacks access to the repository', () => {
    expect(describeRemoteLookupFailure(apiError('remote_access_denied'))).toBe(ACCESS_DENIED_MESSAGE);
  });

  it('says the repository was not found, or is hidden from the token', () => {
    expect(describeRemoteLookupFailure(apiError('remote_repository_not_found'))).toBe(NOT_FOUND_MESSAGE);
  });

  it('says the repository could not be reached', () => {
    expect(describeRemoteLookupFailure(apiError('repository_unreachable'))).toBe(
      'The repository could not be reached. Check the remote URL.',
    );
  });

  it('names the refused host from the typed URL', () => {
    expect(describeRemoteLookupFailure(apiError('remote_host_not_allowed'), 'https://git.internal.example/a.git')).toBe(
      'This server is not allowed to reach git.internal.example. Ask an administrator to add the host to the git egress allowlist.',
    );
  });

  it('asks for a well-formed URL when the server refuses its shape', () => {
    expect(describeRemoteLookupFailure(apiError('validation_error'))).toBe(
      'Enter the repository URL as https://host/owner/repo.git or git@host:owner/repo.git.',
    );
  });

  it('explains a rate-limited lookup without blaming the token', () => {
    expect(describeRemoteLookupFailure(new ApiError(429, 'RATE_LIMITED', 'slow down'))).toBe(
      "Too many branch lookups just now, so the branches couldn't be loaded. You can still submit.",
    );
  });

  it('says the git service is unavailable', () => {
    expect(describeRemoteLookupFailure(apiError('git_worker_unavailable'))).toBe(
      "The git service is unavailable, so the branches couldn't be loaded. You can still submit.",
    );
  });

  it('falls back to generic wording for an unrecognised code or a network failure', () => {
    expect(describeRemoteLookupFailure(apiError('teapot'))).toBe("Couldn't load the repository's branches.");
    expect(describeRemoteLookupFailure(new TypeError('Failed to fetch'))).toBe("Couldn't load the repository's branches.");
  });
});

describe('Data Center server refusals', () => {
  const CASES: [string, RegExp][] = [
    ['not_bitbucket_datacenter_server', /didn't identify itself as Bitbucket Data Center/],
    ['remote_address_not_permitted', /not one this service may reach/],
    ['datacenter_servers_disabled', /administrator has turned off/],
  ];

  it('sends the user to the remote URL, since the server is read from it and has no field of its own', () => {
    expect(DATA_CENTER_SERVER_REFUSAL_MESSAGES.not_bitbucket_datacenter_server).toMatch(/Check the remote URL\./);
    expect(DATA_CENTER_SERVER_REFUSAL_MESSAGES.remote_address_not_permitted).toMatch(/Check the remote URL/);
    for (const message of Object.values(DATA_CENTER_SERVER_REFUSAL_MESSAGES)) {
      expect(message).not.toMatch(/server URL/i);
    }
  });

  it('words exactly the three refusals the server sends for a named Data Center server', () => {
    expect(Object.keys(DATA_CENTER_SERVER_REFUSAL_MESSAGES).toSorted()).toEqual(CASES.map(([code]) => code).toSorted());
  });

  it.each(CASES)('explains %s on a failed import or initialize', (code, wording) => {
    expect(describeOperationFailure(code, { remoteUrl: 'https://bitbucket.corp.example/scm/DOCS/handbook.git' })).toMatch(wording);
  });

  it.each(CASES)('explains %s on a refused connect, without the server prose', (code, wording) => {
    const message = describeConnectFailure(apiError(code), 'https://bitbucket.corp.example/scm/DOCS/handbook.git');
    expect(message).toMatch(wording);
    expect(message).not.toContain('server prose');
  });

  it.each(CASES)('explains %s on a refused rotation and says the credential is unchanged', (code, wording) => {
    const message = describeRotateFailure(apiError(code));
    expect(message).toMatch(wording);
    expect(message).toContain('The current credential is unchanged.');
  });

  it.each(CASES)('explains %s on a refused branch lookup', (code, wording) => {
    expect(describeRemoteLookupFailure(apiError(code))).toMatch(wording);
  });

  it('never names an address in any of the wordings', () => {
    for (const message of Object.values(DATA_CENTER_SERVER_REFUSAL_MESSAGES)) {
      expect(message).not.toMatch(/\d/);
    }
  });
});

describe('a plain http address', () => {
  const refusal = new ApiError(422, 'remote_requires_https', 'nope');

  it('is answered with the need for https by every form that takes an address', () => {
    expect(describeConnectFailure(refusal)).toMatch(/Use the https:\/\/ address/);
    expect(describeRemoteLookupFailure(refusal)).toMatch(/Use the https:\/\/ address/);
    expect(describeOperationFailure('remote_requires_https')).toMatch(/Use the https:\/\/ address/);
  });

  it('is named when the credential of an old connection is rotated, which stays as it was', () => {
    expect(describeRotateFailure(refusal)).toMatch(/https:\/\/ address.*credential is unchanged/);
  });
});

describe('a remote URL carrying a user name or password', () => {
  const refusal = new ApiError(422, 'remote_url_has_credentials', 'nope');
  const advice = /user name or password.*token field/;

  it('is answered with the address alone by every form that takes an address', () => {
    expect(describeConnectFailure(refusal)).toMatch(advice);
    expect(describeRemoteLookupFailure(refusal)).toMatch(advice);
    expect(describeInitializeStartFailure(refusal)).toMatch(advice);
    expect(describeOAuthStartFailure(refusal)).toMatch(advice);
    expect(describeOperationFailure('remote_url_has_credentials')).toMatch(advice);
  });

  it('tells an owner how to fix a connection stored that way, whatever contacts the remote', () => {
    expect(describeFailedOperation('remote_url_has_credentials', 'The pull failed.')).toMatch(/disconnect it and connect it again/);
    expect(describeRotateFailure(refusal)).toMatch(/disconnect it and connect it again.*credential is unchanged/);
  });
});

describe('a repository holding files inside .git or .collab', () => {
  it('is named by the import, the connect form, and a failed pull or branch switch', () => {
    const advice = /inside a \.git or \.collab folder.*Rename or remove them in the repository/;
    expect(describeOperationFailure('repository_has_reserved_names')).toMatch(advice);
    expect(describeConnectFailure(new ApiError(422, 'repository_has_reserved_names', 'nope'))).toMatch(advice);
    expect(describeFailedOperation('repository_has_reserved_names', 'The pull failed.')).toMatch(advice);
  });
});

describe('describeFailedOperation', () => {
  it('says how to get an expired connection going again', () => {
    expect(describeFailedOperation('connection_expired', 'The pull failed.')).toMatch(/expired.*connect it again/);
  });

  it.each([
    ['remote_host_not_allowed', /not allowed to reach.*administrator/],
    ['remote_requires_https', /http:\/\/ address.*https:\/\/ address/],
    ['remote_address_not_permitted', /not one this service may reach/],
    ['authentication_failed', /credential was rejected/],
    ['remote_access_denied', /valid but lacks permission.*write access/],
    ['remote_repository_not_found', /not found at its URL/],
  ])('says what to do about %s', (code, advice) => {
    expect(describeFailedOperation(code, 'The pull failed.')).toMatch(advice);
  });

  it.each(['git_command_failed', null])('keeps to the general sentence for %s', (code) => {
    expect(describeFailedOperation(code, 'The pull failed.')).toBe('The pull failed.');
  });
});

describe('an allowlisted host that resolves to a private network', () => {
  const remoteUrl = 'https://gitlab.internal/team/notes.git';

  it('names the host and asks for the internal listing, never the allowlist it is already on', () => {
    const sentence = describeHostPrivateAddress(remoteUrl);
    expect(sentence).toMatch(/^gitlab\.internal resolves to a private network address\./);
    expect(sentence).toMatch(/ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS/);
    expect(sentence).not.toMatch(/allowlist/);
  });

  it('starts the sentence properly when no host can be read', () => {
    expect(describeHostPrivateAddress('')).toMatch(/^The repository's host resolves to a private network address\./);
  });

  it('is said by the import, the connect form, the branch lookup, a rotation and a failed pull', () => {
    const advice = /resolves to a private network address.*internal git servers/;
    const refusal = new ApiError(422, 'remote_host_private_address', 'nope');
    expect(describeOperationFailure('remote_host_private_address', { remoteUrl })).toMatch(advice);
    expect(describeConnectFailure(refusal, remoteUrl)).toMatch(advice);
    expect(describeRemoteLookupFailure(refusal, remoteUrl)).toMatch(advice);
    expect(describeRotateFailure(refusal)).toMatch(advice);
    expect(describeRotateFailure(refusal)).toMatch(/The current credential is unchanged\./);
    expect(describeFailedOperation('remote_host_private_address', 'The pull failed.')).toMatch(advice);
  });
});

describe('a token that may read but not push', () => {
  it('is refused by connect and by rotation, saying why and what token to use instead', () => {
    const refusal = new ApiError(422, 'remote_push_denied', 'nope');
    const advice = /can read this repository but may not push to it.*write access/;
    expect(describeConnectFailure(refusal)).toMatch(advice);
    expect(describeRotateFailure(refusal)).toMatch(advice);
    expect(describeRotateFailure(refusal)).toMatch(/The current credential is unchanged\./);
  });
});

describe('a repository larger than the import limit', () => {
  it('says the size limit stopped the import and who can raise it', () => {
    expect(describeOperationFailure('repository_too_large', { fallback: 'The import failed.' })).toMatch(
      /larger than this server's size limit.*nothing was imported.*administrator.*ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB/,
    );
  });
});

describe('describeOAuthReturn', () => {
  it('says a guided connect is still being made until the connection shows', () => {
    expect(describeOAuthReturn('pending', false)).toBe(
      'The repository is still being connected. This page shows it as soon as that is done; there is no need to connect again.',
    );
    expect(describeOAuthReturn('pending', true)).toBeNull();
  });

  it('confirms a guided connect that went through', () => {
    expect(describeOAuthReturn('connected', true)).toBe('The repository is connected.');
  });

  it('says a guided connect failed, and how to go on', () => {
    expect(describeOAuthReturn('failed', false)).toBe(
      "The guided connection didn't go through. Try again, or connect with an access token.",
    );
  });

  it('says nothing without an outcome, or for one it does not know', () => {
    expect(describeOAuthReturn(null, false)).toBeNull();
    expect(describeOAuthReturn('nonsense', false)).toBeNull();
  });
});
