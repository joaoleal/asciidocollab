/**
 * The "Git Repository" settings section's failure wording, kept in one place and keyed by the
 * backend's typed error code rather than its prose — a reworded server message never silently
 * changes which advice a form or dialog shows. Shared by the import, connect/initialize, rotate,
 * and disconnect dialogs.
 */
import { ApiError } from '@/lib/api/transport';

/**
 * Reads the host a git remote URL points at — a `scheme://[user@]host[:port]/path` URL or git's
 * scp-like `[user@]host:path` shorthand — so a refusal can name it. Purely presentational: the
 * server's egress check is the authority, this only echoes back what the user typed.
 *
 * @param remoteUrl - The remote URL as the user entered it.
 * @returns The lowercased host, or null when none can be read from `remoteUrl`.
 */
export function remoteHostOf(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim();
  if (trimmed.includes('://')) {
    try {
      const { hostname } = new URL(trimmed);
      return hostname.length > 0 ? hostname.toLowerCase() : null;
    } catch {
      return null;
    }
  }
  const scpLikeMatch = /^(?:[^@/\s]+@)?([^:/\s]+):/.exec(trimmed);
  return scpLikeMatch ? scpLikeMatch[1].toLowerCase() : null;
}

/**
 * Explains that the server's git egress policy refused to contact a remote's host — not something
 * the user can fix by retyping the URL or token, so it points at an administrator instead. Names the
 * host from the URL the user submitted; never anything the server resolved it to.
 *
 * @param remoteUrl - The remote URL that was submitted.
 * @returns The sentence shown on the form.
 */
export function describeHostNotAllowed(remoteUrl: string): string {
  const host = remoteHostOf(remoteUrl) ?? "the repository's host";
  return `This server is not allowed to reach ${host}. Ask an administrator to add the host to the git egress allowlist.`;
}

/**
 * Explains that the host IS allowed but resolves to a private network address, which this server
 * reaches only for hosts an administrator lists as internal servers — so asking for the allowlist,
 * which already has it, would send the administrator the wrong way.
 *
 * @param remoteUrl - The remote URL that was submitted; empty names "the repository's host".
 * @returns The sentence shown on the form.
 */
export function describeHostPrivateAddress(remoteUrl: string): string {
  const host = remoteHostOf(remoteUrl) ?? "The repository's host";
  return `${host} resolves to a private network address. This server reaches a private network only for hosts an administrator lists as internal git servers (ASCIIDOCOLLAB_GIT_INTERNAL_HOSTS); ask them to add it there.`;
}

/**
 * Said when the host accepted the token as a real identity but refused it access to the repository —
 * a scope or permission problem, which "the token was rejected" would mislead about.
 */
const ACCESS_DENIED_MESSAGE =
  "The token is valid but doesn't have access to this repository. Grant it access to the repository (read, and write to push) and try again.";

/**
 * Said when the host reports no repository at the URL. Hosts answer the same way for a private
 * repository the token cannot see, so both causes are named.
 */
/**
 * Said when a token passed the read check but the host refused it the right to push: the connection
 * would be one-way, every push failing, so connect and rotation refuse it.
 */
const PUSH_DENIED_MESSAGE =
  'The token can read this repository but may not push to it, so changes made here could never be published. Use a token with write access to the repository (and, for live updates, permission to manage its webhooks).';

const NOT_FOUND_MESSAGE =
  "No repository was found at this URL, or the token can't see it. Check the URL and the token's repository access.";

/**
 * The three refusals of a Bitbucket Data Center server the user named (the address one also refuses
 * an administrator's internal server), keyed by the backend's typed code. None of them names an address: the server never reveals what a host resolved to, and the
 * user already knows the URL they typed.
 */
export const DATA_CENTER_SERVER_REFUSAL_MESSAGES: Readonly<Record<string, string>> = {
  not_bitbucket_datacenter_server:
    "The server at that address didn't identify itself as Bitbucket Data Center. Check the remote URL.",
  remote_address_not_permitted:
    "The server's address is not one this service may reach (loopback, link-local and cloud metadata addresses never are). Check the remote URL, or ask an administrator.",
  datacenter_servers_disabled:
    'An administrator has turned off connecting to Bitbucket Data Center servers by URL. Ask them to allow this server.',
};

/**
 * The wording for a Data Center server refusal, or null for any other code.
 *
 * @param code - The backend's typed error code.
 * @returns The sentence to show, or null when the code is not one of these refusals.
 */
function describeDataCenterServerRefusal(code: string | null | undefined): string | null {
  return code !== null && code !== undefined && code in DATA_CENTER_SERVER_REFUSAL_MESSAGES
    ? DATA_CENTER_SERVER_REFUSAL_MESSAGES[code]
    : null;
}

/**
 * Said when the access a guided connection was given has run out and the provider does not renew it.
 * Names both ways out, as either is done by an owner in the project settings.
 */
export const CONNECTION_EXPIRED_MESSAGE =
  'The connection to the git provider has expired. In the project settings, an owner can disconnect the repository and connect it again, or rotate the credential to an access token.';

/** Said when the repository would write into the platform's own `.git` or `.collab`. */
const RESERVED_NAMES_MESSAGE =
  'The repository holds files inside a .git or .collab folder, names this platform keeps for itself, so it can not be brought into the project. Rename or remove them in the repository, then try again.';

/** Said when the repository's files are larger than the server lets an import bring in. */
const REPOSITORY_TOO_LARGE_MESSAGE =
  "The repository is larger than this server's size limit for imports, so nothing was imported. Ask an administrator to raise the limit (ASCIIDOCOLLAB_GIT_MAX_REPO_SIZE_MB), or import a smaller repository.";

/** Said on a form when the address typed there is a plain http one. */
/** Said when a typed remote URL names a user or a password, which the server never hands to git. */
const CREDENTIALS_IN_URL_MESSAGE =
  'The remote URL contains a user name or password. Remove the part before @ and enter the token in the token field.';

const HTTPS_NEEDED_MESSAGE =
  'The remote URL starts with http://, which would send the access token unencrypted. Use the https:// address of the repository.';

/**
 * Why git could not use the remote of a repository that is already connected, keyed by the backend's
 * typed code. Shared by everything that contacts it: pull, push, branch switch, check for updates, their
 * previews and re-attaching.
 */
export const CONNECTED_REMOTE_FAILURE_MESSAGES: Readonly<Record<string, string>> = {
  ...DATA_CENTER_SERVER_REFUSAL_MESSAGES,
  repository_unreachable: 'The repository could not be reached. Try again shortly.',
  remote_host_not_allowed:
    "This server is not allowed to reach the repository's host. Ask an administrator to add it to the git egress allowlist.",
  remote_host_private_address: describeHostPrivateAddress(''),
  remote_url_has_credentials:
    "The connected repository's address contains a user name or password, which is never handed to git. In the project settings, an owner can disconnect it and connect it again with the address alone and the token in the token field.",
  remote_requires_https:
    'The connected repository has an http:// address, which would send the access token unencrypted. In the project settings, an owner can disconnect it and connect it again with its https:// address.',
  authentication_failed: 'The stored credential was rejected. Rotate it and try again.',
  remote_access_denied:
    "The stored credential is valid but lacks permission for this — a push needs write access to the repository. Grant the token write access, or rotate it to one that has it, and try again.",
  remote_repository_not_found:
    "The repository was not found at its URL, or the stored credential can't see it. Check that it still exists and that the token can reach it.",
  connection_expired: CONNECTION_EXPIRED_MESSAGE,
  repository_has_reserved_names: RESERVED_NAMES_MESSAGE,
};

/**
 * Words a pull or branch switch that ended in `FAILED`.
 *
 * @param errorCode - The operation's typed failure code, if it reported one.
 * @param fallback - Said for a code the user can do nothing about.
 * @returns The sentence to show.
 */
export function describeFailedOperation(errorCode: string | null, fallback: string): string {
  return errorCode !== null && errorCode in CONNECTED_REMOTE_FAILURE_MESSAGES
    ? CONNECTED_REMOTE_FAILURE_MESSAGES[errorCode]
    : fallback;
}

/**
 * Said when "Initialize & publish" names a repository that already has commits: initializing
 * publishes this project as a repository's first commit, so it needs an empty one. Shown on the
 * disabled button before submitting, and for an initialize the server refused for the same reason.
 */
/**
 * Why a connect, initialize or import form waits on a remote URL of a self-hosted server: its
 * provider is not told by its address, and a token sent as if to the wrong one would be refused.
 */
export const CHOOSE_PROVIDER_MESSAGE = 'Choose which provider runs this self-hosted server first';

export const REMOTE_NOT_EMPTY_MESSAGE =
  'This repository already has commits, and Initialize & publish needs an empty one. Connect to it instead, or create an empty repository to publish this project to.';

/** Said when the git service itself could not be reached. */
const WORKER_UNAVAILABLE_MESSAGE = 'The git service is unavailable. Try again shortly.';

/** Human wording for a queued import/initialize that finished `FAILED`, keyed by its typed error code. */
const OPERATION_FAILURE_MESSAGES: Record<string, string> = {
  repository_unreachable: 'The repository could not be reached. Check the remote URL and try again.',
  authentication_failed: 'The token was rejected. Check it and try again.',
  remote_access_denied: ACCESS_DENIED_MESSAGE,
  remote_repository_not_found: NOT_FOUND_MESSAGE,
  remote_requires_https: HTTPS_NEEDED_MESSAGE,
  remote_url_has_credentials: CREDENTIALS_IN_URL_MESSAGE,
  repository_has_reserved_names: RESERVED_NAMES_MESSAGE,
  repository_too_large: REPOSITORY_TOO_LARGE_MESSAGE,
  remote_already_initialized: REMOTE_NOT_EMPTY_MESSAGE,
};

/** Said for a `FAILED` initialize whose error code carries no specific wording of its own. */
const GENERIC_OPERATION_FAILURE = 'The initialize failed.';

/** What {@link describeOperationFailure} needs beyond the error code to word a failure well. */
export interface OperationFailureContext {
  /** The remote URL the failed operation was started with, so an egress refusal can name its host. */
  remoteUrl?: string;
  /** Said for an error code with no specific wording; defaults to the initialize's generic sentence. */
  fallback?: string;
}

/**
 * Turns a terminal `FAILED` import/initialize's typed error code into the sentence shown on the
 * dialog.
 *
 * @param errorCode - The operation's typed failure code, if it reported one.
 * @param context - The submitted remote URL and the generic wording to fall back on.
 * @returns The sentence shown on the dialog.
 */
export function describeOperationFailure(errorCode: string | null, context: OperationFailureContext = {}): string {
  if (errorCode === 'remote_host_not_allowed') return describeHostNotAllowed(context.remoteUrl ?? '');
  if (errorCode === 'remote_host_private_address') return describeHostPrivateAddress(context.remoteUrl ?? '');
  const serverRefusal = describeDataCenterServerRefusal(errorCode);
  if (serverRefusal !== null) return serverRefusal;
  if (errorCode && errorCode in OPERATION_FAILURE_MESSAGES) {
    return OPERATION_FAILURE_MESSAGES[errorCode];
  }
  return context.fallback ?? GENERIC_OPERATION_FAILURE;
}

/**
 * Turns a refused `POST …/git/connect` into the sentence shown on the form, keyed by the backend's
 * typed error code rather than its prose — a reworded server message never silently changes which
 * advice is shown.
 *
 * @param caught - Whatever the connect request rejected with.
 * @param remoteUrl - The remote URL that was submitted, so an egress refusal can name its host.
 * @returns The sentence shown on the form.
 */
export function describeConnectFailure(caught: unknown, remoteUrl = ''): string {
  if (!(caught instanceof ApiError)) return "Couldn't connect the repository.";
  const serverRefusal = describeDataCenterServerRefusal(caught.code);
  if (serverRefusal !== null) return serverRefusal;
  switch (caught.code) {
    case 'insufficient_role': {
      return 'You need owner access to connect a repository.';
    }
    case 'already_connected': {
      return 'This project already has a connected repository.';
    }
    case 'repository_unreachable': {
      return 'The repository could not be reached. Check the remote URL and try again.';
    }
    case 'remote_host_not_allowed': {
      return describeHostNotAllowed(remoteUrl);
    }
    case 'remote_host_private_address': {
      return describeHostPrivateAddress(remoteUrl);
    }
    case 'remote_requires_https': {
      return HTTPS_NEEDED_MESSAGE;
    }
    case 'remote_url_has_credentials': {
      return CREDENTIALS_IN_URL_MESSAGE;
    }
    case 'repository_has_reserved_names': {
      return RESERVED_NAMES_MESSAGE;
    }
    case 'authentication_failed': {
      return 'The token was rejected. Check it and try again.';
    }
    case 'remote_push_denied': {
      return PUSH_DENIED_MESSAGE;
    }
    case 'remote_access_denied': {
      return ACCESS_DENIED_MESSAGE;
    }
    case 'remote_repository_not_found': {
      return NOT_FOUND_MESSAGE;
    }
    case 'git_worker_unavailable': {
      return WORKER_UNAVAILABLE_MESSAGE;
    }
    case 'connect_unfinished': {
      // The server lost the worker's answer but the worker is still connecting; connecting again
      // would only be refused. The settings section re-reads the connection when it is announced.
      return CONNECT_UNFINISHED_MESSAGE;
    }
    default: {
      return "Couldn't connect the repository.";
    }
  }
}

/** Said while a connect whose answer the server lost is still being made; connecting again would be refused. */
const CONNECT_UNFINISHED_MESSAGE =
  'The repository is still being connected. This page shows it as soon as that is done; there is no need to connect again.';

/**
 * Words for how a guided (OAuth) connect ended, which the server's redirect back to the settings page
 * reports in `?gitOAuth=`. A connect still being made is only mentioned until the connection shows:
 * the section re-reads it when the project announces it, and the connected view then speaks for itself.
 *
 * @param outcome - The `gitOAuth` query value, or null when the page was not reached from a guided connect.
 * @param connected - Whether the section currently shows the project as connected.
 * @returns The sentence to show, or null when there is nothing to say.
 */
export function describeOAuthReturn(outcome: string | null, connected: boolean): string | null {
  switch (outcome) {
    case 'connected': {
      return 'The repository is connected.';
    }
    case 'pending': {
      return connected ? null : CONNECT_UNFINISHED_MESSAGE;
    }
    case 'failed': {
      return "The guided connection didn't go through. Try again, or connect with an access token.";
    }
    default: {
      return null;
    }
  }
}

/** Turns a refused `POST …/git/oauth/<provider>/start` into the sentence shown on the connect form. */
export function describeOAuthStartFailure(caught: unknown): string {
  if (!(caught instanceof ApiError)) return "Couldn't start the guided connection.";
  switch (caught.code) {
    case 'insufficient_role': {
      return 'You need owner access to connect a repository.';
    }
    case 'oauth_not_configured': {
      return 'Guided connect is not available for this provider.';
    }
    case 'remote_url_has_credentials': {
      return CREDENTIALS_IN_URL_MESSAGE;
    }
    case 'validation_error': {
      return 'Enter a valid remote URL first.';
    }
    default: {
      return "Couldn't start the guided connection.";
    }
  }
}

/** Turns a refused `POST …/git/initialize` (the initial queue request itself) into a shown sentence. */
export function describeInitializeStartFailure(caught: unknown): string {
  if (!(caught instanceof ApiError)) return "Couldn't start the initialize.";
  switch (caught.code) {
    case 'insufficient_role': {
      return 'You need owner access to initialize a repository.';
    }
    case 'already_connected': {
      return 'This project already has a connected repository.';
    }
    case 'remote_url_has_credentials': {
      return CREDENTIALS_IN_URL_MESSAGE;
    }
    case 'git_worker_unavailable': {
      return 'The git service is unavailable. Try again shortly.';
    }
    default: {
      return "Couldn't start the initialize.";
    }
  }
}

/** Turns a refused `POST …/git/disconnect` into the sentence shown on the confirm dialog. */
export function describeDisconnectFailure(caught: unknown): string {
  if (!(caught instanceof ApiError)) return "Couldn't disconnect the repository.";
  switch (caught.code) {
    case 'insufficient_role': {
      return 'You need owner access to disconnect this repository.';
    }
    case 'repository_not_connected': {
      return 'This project has no connected repository.';
    }
    default: {
      return "Couldn't disconnect the repository.";
    }
  }
}

/** Appended to every refusal of a rotation the remote check caused: nothing was replaced. */
const CREDENTIAL_UNCHANGED = 'The current credential is unchanged.';

/**
 * Turns a refused `PUT …/git/credential` into the sentence shown on the rotate form. The server
 * checks the new token against the connected remote before storing it, so each way that check can
 * fail gets its own advice — and says the working credential was left in place.
 *
 * @param caught - Whatever the rotate request rejected with.
 * @returns The sentence shown on the form.
 */
export function describeRotateFailure(caught: unknown): string {
  if (!(caught instanceof ApiError)) return "Couldn't rotate the credential.";
  const serverRefusal = describeDataCenterServerRefusal(caught.code);
  if (serverRefusal !== null) return `${serverRefusal} ${CREDENTIAL_UNCHANGED}`;
  switch (caught.code) {
    case 'insufficient_role': {
      return 'You need owner access to rotate this credential.';
    }
    case 'repository_not_connected': {
      return 'This project has no connected repository.';
    }
    case 'authentication_failed': {
      return `The new token was rejected — it may be mistyped or expired. ${CREDENTIAL_UNCHANGED}`;
    }
    case 'remote_push_denied': {
      return `${PUSH_DENIED_MESSAGE} ${CREDENTIAL_UNCHANGED}`;
    }
    case 'remote_access_denied': {
      return `${ACCESS_DENIED_MESSAGE} ${CREDENTIAL_UNCHANGED}`;
    }
    case 'remote_repository_not_found': {
      return `${NOT_FOUND_MESSAGE} ${CREDENTIAL_UNCHANGED}`;
    }
    case 'repository_unreachable': {
      return `The repository could not be reached, so the new token couldn't be checked. ${CREDENTIAL_UNCHANGED}`;
    }
    case 'remote_host_not_allowed': {
      return describeHostNotAllowed('');
    }
    case 'remote_host_private_address': {
      return `${describeHostPrivateAddress('')} ${CREDENTIAL_UNCHANGED}`;
    }
    case 'remote_requires_https': {
      return `${CONNECTED_REMOTE_FAILURE_MESSAGES.remote_requires_https} ${CREDENTIAL_UNCHANGED}`;
    }
    case 'remote_url_has_credentials': {
      return `${CONNECTED_REMOTE_FAILURE_MESSAGES.remote_url_has_credentials} ${CREDENTIAL_UNCHANGED}`;
    }
    case 'git_worker_unavailable': {
      return WORKER_UNAVAILABLE_MESSAGE;
    }
    default: {
      return "Couldn't rotate the credential.";
    }
  }
}

/**
 * Turns a failed branch lookup (`POST /api/git/remote-branches`, run as the user fills in the
 * connect, import, or initialize form) into the early feedback shown under the token field. The
 * lookup doubles as a credential check, so a wrong token or a missing repository is reported here
 * before anything is submitted; a lookup that failed for reasons unrelated to what the user typed
 * says the form can still be submitted.
 *
 * @param caught - Whatever the lookup rejected with.
 * @param remoteUrl - The URL the user typed, so an egress refusal can name its host.
 * @returns The sentence shown under the token field.
 */
export function describeRemoteLookupFailure(caught: unknown, remoteUrl = ''): string {
  const fallback = "Couldn't load the repository's branches.";
  if (!(caught instanceof ApiError)) return fallback;
  if (caught.status === 429 || caught.code === 'RATE_LIMITED') {
    return "Too many branch lookups just now, so the branches couldn't be loaded. You can still submit.";
  }
  const serverRefusal = describeDataCenterServerRefusal(caught.code);
  if (serverRefusal !== null) return serverRefusal;
  switch (caught.code) {
    case 'authentication_failed': {
      return 'The token was rejected — check that it is correct and has not expired.';
    }
    case 'remote_access_denied': {
      return ACCESS_DENIED_MESSAGE;
    }
    case 'remote_repository_not_found': {
      return NOT_FOUND_MESSAGE;
    }
    case 'repository_unreachable': {
      return 'The repository could not be reached. Check the remote URL.';
    }
    case 'remote_host_not_allowed': {
      return describeHostNotAllowed(remoteUrl);
    }
    case 'remote_host_private_address': {
      return describeHostPrivateAddress(remoteUrl);
    }
    case 'remote_requires_https': {
      return HTTPS_NEEDED_MESSAGE;
    }
    case 'remote_url_has_credentials': {
      return CREDENTIALS_IN_URL_MESSAGE;
    }
    case 'validation_error': {
      return 'Enter the repository URL as https://host/owner/repo.git or git@host:owner/repo.git.';
    }
    case 'git_worker_unavailable': {
      return "The git service is unavailable, so the branches couldn't be loaded. You can still submit.";
    }
    default: {
      return fallback;
    }
  }
}

/**
 * Says what still keeps a connect, initialize or import form from being submitted, for the tooltip of
 * its disabled button. A refusal is given in the same words as the message above the buttons: a
 * host the server may not reach, or a Data Center server it refused, was never sent the URL or token,
 * so a generic "the repository refused them" would be wrong.
 *
 * @param remoteUrl - The trimmed remote URL typed so far.
 * @param token - The access token typed so far.
 * @param refusal - Why the server refused exactly this URL and token (from
 *   {@link describeRemoteLookupFailure}), or null when it did not.
 * @returns The reason, or null when the form can be submitted.
 */
export function describeBlockedSubmit(remoteUrl: string, token: string, refusal: string | null): string | null {
  if (remoteUrl.length === 0) return 'Enter the remote URL first';
  if (token.length === 0) return 'Enter an access token first';
  return refusal;
}
