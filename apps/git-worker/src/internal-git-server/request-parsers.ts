import { HistoryCursor, type ConflictResolution } from '@asciidocollab/domain';

// Matches the strict UUID v4 format `ProjectId.create`/`UserId.create` themselves require (not the
// looser any-version pattern collab's internal endpoint uses for its ids, which are never turned
// into those value objects) — so a body that clears this check can never fail their construction at
// the composition-root boundary and surface as an unexpected 500 instead of this endpoint's 400.
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The parse/guard skeleton every `parse*Body` function shares: parse the raw JSON, reject anything
 * that is not a JSON object, then hand the object to the endpoint's own `validate` for its
 * field-specific checks. Returns null on unparseable JSON, on a non-object body, or whenever
 * `validate` itself returns null — the single "malformed input" signal these parsers all use.
 *
 * @param raw - The raw JSON request body.
 * @param validate - The endpoint's field-specific check, run on the parsed object.
 * @returns The validated request, or null if invalid.
 */
function parseBody<T>(raw: string, validate: (record: Record<string, unknown>) => T | null): T | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(json)) return null;
  return validate(json);
}

/** The raw (still-string) input for the status endpoint, as parsed from the request body. */
export interface GitStatusRequest {
  /** The project whose working-tree status to read, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
}

/** The raw (still-string) input for the undo endpoint, as parsed from the request body. */
export interface UndoPullRequest extends GitStatusRequest {
  /** The operation to undo; absent means the most recent undoable one. */
  readonly operationId?: string;
}

/** The raw (still-string) input for the stage/unstage endpoints, as parsed from the request body. */
export interface StageChangesRequest {
  /** The project whose working tree to act on, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** Workspace-relative POSIX paths of the files to stage/unstage. */
  readonly paths: readonly string[];
}

/** The raw (still-string) input for the commit endpoint, as parsed from the request body. */
export interface CommitChangesRequest {
  /** The project whose staged changes to commit, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The commit message. */
  readonly message: string;
  /** The only paths to commit, for a partial commit; absent commits every pending change. */
  readonly paths?: readonly string[];
}

/** The raw (still-string) input for the status endpoint, as parsed from the request body. */
export interface StatusReadRequest extends GitStatusRequest {
  /** Also list the ignored paths; absent means false. */
  readonly includeIgnored?: boolean;
}

/** The raw (still-string) input for the connect endpoint, as parsed from the request body. */
export interface ConnectRequest {
  /** The project to connect, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The git hosting provider: `'github'`, `'gitlab'`, `'bitbucket'` (Cloud), or `'bitbucket-datacenter'`. */
  readonly provider: string;
  /** The remote repository's URL. */
  readonly remoteUrl: string;
  /** The plaintext access token to authenticate with. Never logged, echoed, or persisted as-is. */
  readonly token: string;
  /** The account username a Bitbucket Data Center personal token belongs to. Never logged. */
  readonly accountUsername?: string;
  /** What a guided connection obtains further access tokens with. Never logged, echoed, or persisted as-is. */
  readonly refreshToken?: string;
  /** When the access token stops working. */
  readonly tokenExpiresAt?: Date;
  /** The branch to check out initially. Defaults to `'main'` when omitted. */
  readonly branch?: string;
}

/**
 * The raw input for the remote-branches endpoint: a remote and a token the user has typed but not
 * submitted. Carries no project — the import form has none yet — and no actor, since the probe
 * stores and attributes nothing.
 */
export interface RemoteBranchesRequest {
  /** The git hosting provider the remote belongs to; decides the username the token is presented with. */
  readonly provider: string;
  /** The remote repository's URL. */
  readonly remoteUrl: string;
  /** The plaintext access token to list it with. Never logged, echoed, or persisted. */
  readonly token: string;
  /** The account username a Bitbucket Data Center personal token belongs to. Never logged. */
  readonly accountUsername?: string;
}

/** The raw (still-string) input for the credential-rotate endpoint, as parsed from the request body. */
export interface RotateCredentialRequest {
  /** The project whose stored credential is replaced, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The new plaintext access token. Never logged, echoed, or persisted as-is. */
  readonly token: string;
  /** The account username the new token belongs to (Bitbucket Data Center personal tokens). Never logged. */
  readonly accountUsername?: string;
}

/** The raw (still-string) input for the branch-create endpoint, as parsed from the request body. */
export interface CreateBranchRequest {
  /** The project to create the branch in, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The new branch's name. */
  readonly name: string;
}

/** The raw (still-string) input for the conflict-stages endpoint, as parsed from the request body. */
export interface ConflictPathRequest {
  /** The project whose awaiting conflict to read from, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The conflicting file's path. */
  readonly path: string;
}

/** The raw (still-string) input for the conflict-resolve endpoint, as parsed from the request body. */
export interface ResolveConflictRequest {
  /** The project whose awaiting conflict this resolves a file for, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The conflicting file's path. */
  readonly path: string;
  /** The chosen resolution for this file. */
  readonly resolution: ConflictResolution;
  /** The user-edited merged content; present iff {@link resolution} is `'merged'`. */
  readonly mergedContent?: string;
  /** Which version of the file's sides the decision was made from; absent when the caller does not say. */
  readonly stagesVersion?: string;
}

/** The raw (still-string) input for the history endpoint, as parsed from the request body. */
export interface HistoryRequest {
  /** The project whose history to read, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** When given, restricts the history to the commits that touched this single project-relative file. */
  readonly path?: string;
  /** When given, the requested page size (the use case applies the default and the ceiling). */
  readonly limit?: number;
  /** The opaque position a previous page returned; absent for the first page. */
  readonly cursor?: string;
  /** Keeps only commits whose message contains this text. */
  readonly messageFilter?: string;
  /** Keeps only commits whose author name or email contains this text. */
  readonly authorFilter?: string;
}

/** The raw (still-string) input for the diff endpoint, as parsed from the request body. */
export interface DiffRequest {
  /** The project whose repository to diff, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** When given, scopes the diff to this single project-relative file (whole tree when absent). */
  readonly path?: string;
  /** The earlier commit hash. Given together with `to` to diff between two commits. */
  readonly from?: string;
  /** The later commit hash. Given together with `from` to diff between two commits. */
  readonly to?: string;
}

/** The raw (still-string) input for the blame endpoint, as parsed from the request body. */
export interface BlameRequest {
  /** The project whose file to blame, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The project-relative path of the file to blame. */
  readonly path: string;
  /** When given, blames the file as of this commit; without it, the current working-tree file. */
  readonly ref?: string;
}

/** The raw (still-string) input for the changed-files endpoint, as parsed from the request body. */
export interface ChangedFilesRequest {
  /** The project whose repository to read, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The commit whose changes to list. Omitted for the uncommitted working tree. */
  readonly commit?: string;
}

/** The raw (still-string) input for the file-diff endpoint, as parsed from the request body. */
export interface FileDiffRequest {
  /** The project whose repository to read, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The file after the change. */
  readonly path: string;
  /** The file before the change, for a rename or copy. */
  readonly oldPath?: string;
  /** The commit whose change to read. Omitted for the uncommitted working tree. */
  readonly commit?: string;
}

/** The raw (still-string) input for the discard-preview endpoint, as parsed from the request body. */
export interface DiscardPreviewRequest {
  /** The project whose uncommitted changes to list, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The file to restore and the commit to restore it from. Omitted for a plain discard. */
  readonly restore?: { readonly path: string; readonly fromCommit: string };
}

/** The raw (still-string) input for the discard endpoint, as parsed from the request body. */
export interface DiscardRequest {
  /** The project whose working tree to restore, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** Project-relative paths of the files to restore. */
  readonly paths: readonly string[];
  /** The fingerprint of the list of changes the user reviewed. */
  readonly fingerprint: string;
  /** When given, restores each path to its content at this commit instead of dropping back to HEAD. */
  readonly fromCommit?: string;
}

/** The raw (still-string) input for the amend endpoint, as parsed from the request body. */
export interface AmendRequest {
  /** The project whose most-recent commit to amend, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The replacement commit message. When absent, the amended commit keeps its existing message. */
  readonly message?: string;
}

/**
 * The raw (still-string) input shared by the pull-preview and push-preview endpoints, as parsed
 * from the request body — both take the identical shape.
 */
export interface PreviewRequest {
  /** The project whose preview to compute, as a raw UUID string. */
  readonly projectId: string;
  /** The API's authenticated principal, as a raw UUID string. */
  readonly actorId: string;
  /** The branch to preview. Defaults to the project's current branch when omitted. */
  readonly branch?: string;
}

/**
 * Validates and normalises a git-status request body. Returns null on any malformed input —
 * including non-UUID ids.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseGitStatusBody(raw: string): GitStatusRequest | null {
  return parseBody(raw, ({ projectId, actorId }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    return { projectId, actorId };
  });
}

/**
 * Validates and normalises an undo request body: the status shape plus the operation the caller means.
 * Returns null on any malformed input — an `operationId` that is present but no UUID is rejected, never
 * ignored, since ignoring it would undo whatever happens to be the latest operation.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseUndoPullBody(raw: string): UndoPullRequest | null {
  return parseBody(raw, ({ projectId, actorId, operationId }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (operationId === undefined) return { projectId, actorId };
    if (typeof operationId !== 'string' || !UUID_REGEX.test(operationId)) return null;
    return { projectId, actorId, operationId };
  });
}

/**
 * Validates and normalises a stage/unstage request body (both endpoints share the same shape).
 * Returns null on any malformed input — non-UUID ids, or `paths` not an array of strings. An empty
 * `paths` array is accepted here: rejecting an empty stage/unstage set is the use case's own
 * `ValidationError` refusal, not a transport-level shape problem.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseStageChangesBody(raw: string): StageChangesRequest | null {
  return parseBody(raw, ({ projectId, actorId, paths }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (!Array.isArray(paths)) return null;
    const cleanPaths: string[] = [];
    for (const entry of paths) {
      if (typeof entry !== 'string') return null;
      cleanPaths.push(entry);
    }
    return { projectId, actorId, paths: cleanPaths };
  });
}

/**
 * Validates and normalises a commit request body. Returns null on any malformed input — non-UUID
 * ids, or a non-string message. An empty/whitespace message is accepted here: rejecting it is the
 * use case's own `EmptyCommitMessageError` refusal, not a transport-level shape problem.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseCommitChangesBody(raw: string): CommitChangesRequest | null {
  return parseBody(raw, ({ projectId, actorId, message, paths }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (typeof message !== 'string') return null;
    if (paths === undefined) return { projectId, actorId, message };
    if (!Array.isArray(paths)) return null;
    const cleanPaths: string[] = [];
    for (const entry of paths) {
      if (typeof entry !== 'string' || entry.length === 0) return null;
      cleanPaths.push(entry);
    }
    return { projectId, actorId, message, paths: cleanPaths };
  });
}

/**
 * Validates and normalises a status request body: the shared project/actor pair plus an optional
 * boolean `includeIgnored`. Returns null on any malformed input.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseStatusReadBody(raw: string): StatusReadRequest | null {
  return parseBody(raw, ({ projectId, actorId, includeIgnored }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (includeIgnored === undefined) return { projectId, actorId };
    if (typeof includeIgnored !== 'boolean') return null;
    return { projectId, actorId, includeIgnored };
  });
}

/**
 * Validates and normalises a connect request body. Returns null on any malformed input — non-UUID
 * ids, or a non-string/empty `provider`, `remoteUrl`, or `token`. Unlike the commit message/branch
 * name, these are rejected here rather than left to the use case: they name the shape of the
 * request itself (which remote, with which provider/credential), not a value the use case's own
 * domain rules judge. `branch`, like the other endpoints' optional fields, may be omitted or must
 * be a string when present.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseConnectBody(raw: string): ConnectRequest | null {
  return parseBody(raw, ({ projectId, actorId, provider, remoteUrl, token, accountUsername, refreshToken, tokenExpiresAt, branch }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (typeof provider !== 'string' || provider.length === 0) return null;
    if (typeof remoteUrl !== 'string' || remoteUrl.length === 0) return null;
    if (typeof token !== 'string' || token.length === 0) return null;
    if (accountUsername !== undefined && typeof accountUsername !== 'string') return null;
    if (refreshToken !== undefined && typeof refreshToken !== 'string') return null;
    if (tokenExpiresAt !== undefined && typeof tokenExpiresAt !== 'string') return null;
    const expiry = tokenExpiresAt === undefined ? undefined : new Date(tokenExpiresAt);
    if (expiry !== undefined && Number.isNaN(expiry.getTime())) return null;
    if (branch !== undefined && typeof branch !== 'string') return null;
    return {
      projectId,
      actorId,
      provider,
      remoteUrl,
      token,
      ...(accountUsername === undefined ? {} : { accountUsername }),
      ...(refreshToken === undefined ? {} : { refreshToken }),
      ...(expiry === undefined ? {} : { tokenExpiresAt: expiry }),
      ...(branch === undefined ? {} : { branch }),
    };
  });
}

/**
 * Validates and normalises a remote-branches request body. Returns null unless `provider`,
 * `remoteUrl` and `token` are non-empty strings (and `accountUsername`, when present, a string — a Data Center server is derived from the remote URL, never sent); the
 * URL's shape and the provider's validity are the use case's own `ValidationError`.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseRemoteBranchesBody(raw: string): RemoteBranchesRequest | null {
  return parseBody(raw, ({ provider, remoteUrl, token, accountUsername }) => {
    if (typeof provider !== 'string' || provider.length === 0) return null;
    if (typeof remoteUrl !== 'string' || remoteUrl.length === 0) return null;
    if (typeof token !== 'string' || token.length === 0) return null;
    if (accountUsername !== undefined && typeof accountUsername !== 'string') return null;
    return {
      provider,
      remoteUrl,
      token,
      ...(accountUsername === undefined ? {} : { accountUsername }),
    };
  });
}

/**
 * Validates and normalises a credential-rotate request body. Returns null on non-UUID ids or a
 * missing/empty `token`.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseRotateCredentialBody(raw: string): RotateCredentialRequest | null {
  return parseBody(raw, ({ projectId, actorId, token, accountUsername }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (typeof token !== 'string' || token.length === 0) return null;
    if (accountUsername !== undefined && typeof accountUsername !== 'string') return null;
    return { projectId, actorId, token, ...(accountUsername === undefined ? {} : { accountUsername }) };
  });
}

/**
 * Validates and normalises a branch-create request body. Returns null on any malformed input —
 * non-UUID ids, or a non-string name. An empty/whitespace name is accepted here: rejecting it is
 * the use case's own `ValidationError` refusal, not a transport-level shape problem.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseCreateBranchBody(raw: string): CreateBranchRequest | null {
  return parseBody(raw, ({ projectId, actorId, name }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (typeof name !== 'string') return null;
    return { projectId, actorId, name };
  });
}

/** Narrows a request body's `resolution` string to the `ConflictResolution` values it may carry. */
function isConflictResolution(value: string): value is ConflictResolution {
  return value === 'ours' || value === 'theirs' || value === 'merged';
}

/**
 * Validates and normalises a conflict-stages request body. Returns null on any malformed input —
 * non-UUID ids, or a non-string path.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseConflictPathBody(raw: string): ConflictPathRequest | null {
  return parseBody(raw, ({ projectId, actorId, path }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (typeof path !== 'string') return null;
    return { projectId, actorId, path };
  });
}

/**
 * Validates and normalises a conflict-resolve request body. Returns null on any malformed input —
 * non-UUID ids, a non-string path, a `resolution` outside `'ours' | 'theirs' | 'merged'`, or a
 * `mergedContent` or `stagesVersion` that is present but not a string. `mergedContent` is legitimately absent (not
 * merely `undefined`) for a non-`'merged'` resolution — the client omits it from the JSON body
 * entirely — so this only rejects it when present with the wrong type.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseResolveConflictBody(raw: string): ResolveConflictRequest | null {
  return parseBody(raw, ({ projectId, actorId, path, resolution, mergedContent, stagesVersion }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (typeof path !== 'string') return null;
    if (typeof resolution !== 'string' || !isConflictResolution(resolution)) return null;
    if (mergedContent !== undefined && typeof mergedContent !== 'string') return null;
    if (stagesVersion !== undefined && typeof stagesVersion !== 'string') return null;
    return {
      projectId,
      actorId,
      path,
      resolution,
      ...(mergedContent === undefined ? {} : { mergedContent }),
      ...(stagesVersion === undefined ? {} : { stagesVersion }),
    };
  });
}

/**
 * Validates and normalises a history request body. Returns null on any malformed input — non-UUID
 * ids, a non-string `path`/`messageFilter`/`authorFilter` when present, a `limit` that is present
 * but not a non-negative finite number, or a `cursor` that is not exactly a token the history read
 * itself produces (rejecting these here, rather than leaving them to the use case, since they name
 * the shape of the request itself — and so an option-shaped cursor stops at the first boundary).
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseHistoryBody(raw: string): HistoryRequest | null {
  return parseBody(raw, ({ projectId, actorId, path, limit, cursor, messageFilter, authorFilter }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (path !== undefined && typeof path !== 'string') return null;
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0)) return null;
    if (cursor !== undefined && (typeof cursor !== 'string' || HistoryCursor.parse(cursor) === null)) return null;
    if (messageFilter !== undefined && typeof messageFilter !== 'string') return null;
    if (authorFilter !== undefined && typeof authorFilter !== 'string') return null;
    return {
      projectId,
      actorId,
      ...(path === undefined ? {} : { path }),
      ...(limit === undefined ? {} : { limit }),
      ...(cursor === undefined ? {} : { cursor }),
      ...(messageFilter === undefined ? {} : { messageFilter }),
      ...(authorFilter === undefined ? {} : { authorFilter }),
    };
  });
}

/**
 * Validates and normalises a diff request body. Returns null on any malformed input — non-UUID
 * ids, or a non-string `path`/`from`/`to` when present.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseDiffBody(raw: string): DiffRequest | null {
  return parseBody(raw, ({ projectId, actorId, path, from, to }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (path !== undefined && typeof path !== 'string') return null;
    if (from !== undefined && typeof from !== 'string') return null;
    if (to !== undefined && typeof to !== 'string') return null;
    return {
      projectId,
      actorId,
      ...(path === undefined ? {} : { path }),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
    };
  });
}

/**
 * Validates and normalises a blame request body. Returns null on any malformed input — non-UUID
 * ids, a missing/empty/non-string `path` (required — blame always names a single file), or a
 * non-string `ref` when present.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseBlameBody(raw: string): BlameRequest | null {
  return parseBody(raw, ({ projectId, actorId, path, ref }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (typeof path !== 'string' || path.length === 0) return null;
    if (ref !== undefined && typeof ref !== 'string') return null;
    return { projectId, actorId, path, ...(ref === undefined ? {} : { ref }) };
  });
}

/**
 * Validates and normalises a changed-files request body. Returns null on any malformed input —
 * non-UUID ids, or a non-string `commit` when present. Whether `commit` is a well-formed hash is the
 * use case's own check.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseChangedFilesBody(raw: string): ChangedFilesRequest | null {
  return parseBody(raw, ({ projectId, actorId, commit }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (commit !== undefined && typeof commit !== 'string') return null;
    return { projectId, actorId, ...(commit === undefined ? {} : { commit }) };
  });
}

/**
 * Validates and normalises a file-diff request body. Returns null on any malformed input — non-UUID
 * ids, a missing/empty/non-string `path`, or a non-string `oldPath`/`commit` when present.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseFileDiffBody(raw: string): FileDiffRequest | null {
  return parseBody(raw, ({ projectId, actorId, path, oldPath, commit }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (typeof path !== 'string' || path.length === 0) return null;
    if (oldPath !== undefined && typeof oldPath !== 'string') return null;
    if (commit !== undefined && typeof commit !== 'string') return null;
    return {
      projectId,
      actorId,
      path,
      ...(oldPath === undefined ? {} : { oldPath }),
      ...(commit === undefined ? {} : { commit }),
    };
  });
}

/**
 * Validates and normalises a discard-preview request body. Returns null on any malformed input —
 * non-UUID ids, or a `restorePath`/`fromCommit` that is empty, not a string, or given without the other.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseDiscardPreviewBody(raw: string): DiscardPreviewRequest | null {
  return parseBody(raw, ({ projectId, actorId, restorePath, fromCommit }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (restorePath === undefined && fromCommit === undefined) return { projectId, actorId };
    if (typeof restorePath !== 'string' || restorePath.length === 0) return null;
    if (typeof fromCommit !== 'string' || fromCommit.length === 0) return null;
    return { projectId, actorId, restore: { path: restorePath, fromCommit } };
  });
}

/**
 * Validates and normalises a discard request body. Returns null on any malformed input — non-UUID
 * ids, a non-array `paths` or a non-string entry within it, or a non-string `fromCommit` when
 * present. An empty `paths` array is accepted here (mirroring `parseStageChangesBody`): rejecting
 * an empty restore set is the route boundary's own dual-body validation, not a transport-level
 * shape problem. The `fingerprint` is different: a discard without one is malformed here too, so no
 * caller can throw work away without naming the list it was reviewed on.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseDiscardBody(raw: string): DiscardRequest | null {
  return parseBody(raw, ({ projectId, actorId, paths, fingerprint, fromCommit }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (!Array.isArray(paths)) return null;
    const cleanPaths: string[] = [];
    for (const entry of paths) {
      if (typeof entry !== 'string') return null;
      cleanPaths.push(entry);
    }
    if (typeof fingerprint !== 'string' || fingerprint.length === 0) return null;
    if (fromCommit !== undefined && typeof fromCommit !== 'string') return null;
    return { projectId, actorId, paths: cleanPaths, fingerprint, ...(fromCommit === undefined ? {} : { fromCommit }) };
  });
}

/**
 * Validates and normalises an amend request body. Returns null on any malformed input — non-UUID
 * ids, or a non-string `message` when present. An empty/whitespace message is accepted here: rejecting
 * it is the use case's own `EmptyCommitMessageError` refusal, not a transport-level shape problem.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseAmendBody(raw: string): AmendRequest | null {
  return parseBody(raw, ({ projectId, actorId, message }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (message !== undefined && typeof message !== 'string') return null;
    return { projectId, actorId, ...(message === undefined ? {} : { message }) };
  });
}

/**
 * Validates and normalises a pull/push preview request body. Returns null on any malformed input —
 * non-UUID ids, or a non-string `branch` when present. Shared implementation for
 * {@link parsePreviewPullBody}/{@link parsePreviewPushBody}, which take the identical shape.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
function parsePreviewBody(raw: string): PreviewRequest | null {
  return parseBody(raw, ({ projectId, actorId, branch }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    if (typeof actorId !== 'string' || !UUID_REGEX.test(actorId)) return null;
    if (branch !== undefined && typeof branch !== 'string') return null;
    return { projectId, actorId, ...(branch === undefined ? {} : { branch }) };
  });
}

/**
 * Validates and normalises a pull-preview request body. See {@link parsePreviewBody}.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parsePreviewPullBody(raw: string): PreviewRequest | null {
  return parsePreviewBody(raw);
}

/**
 * Validates and normalises a push-preview request body. See {@link parsePreviewBody}.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parsePreviewPushBody(raw: string): PreviewRequest | null {
  return parsePreviewBody(raw);
}

/**
 * Validates a webhook-deregister request body: a project id only — the API's deregistration is a
 * best-effort step of a disconnect it has already authorized.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseWebhookDeregisterBody(raw: string): { projectId: string } | null {
  return parseBody(raw, ({ projectId }) => {
    if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
    return { projectId };
  });
}
