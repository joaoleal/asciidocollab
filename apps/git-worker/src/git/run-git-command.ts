import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { claimIsLost, confirmClaim } from '../claim.js';
import { runProcess, type FinishedProcess } from './run-process.js';
import { ensurePlatformExclusions } from './platform-exclusions.js';

/** Generous ceiling on captured stdout/stderr — status/diff/log output can be large. */
const MAX_BUFFER_BYTES = 16 * 1024 * 1024;

/**
 * Default kill timeout for a single `git` invocation, in milliseconds. Exported because it also bounds
 * how long a lock file written by a LIVE `git` process this worker spawned can exist, which is what
 * lets the per-job recovery step tell a crashed job's stale lock from one still in use.
 */
export const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Kill timeout of a command that transfers a repository or large files. It only has to end a transfer
 * that never would: one that has gone silent is given up long before, by git itself
 * ({@link STALLED_TRANSFER_CONFIG}) and by git-lfs, whose own limit is 30 seconds of inactivity.
 *
 * A transfer holds no lock while it waits for the network. Git locks refs only to store what it has
 * received, so this limit does not make a lock file of a living process any older.
 */
export const TRANSFER_TIMEOUT_MS = 60 * 60_000;

/** Has git give up an HTTP transfer that moved less than one byte a second for this many seconds. */
const STALLED_TRANSFER_CONFIG: readonly string[] = ['-c', 'http.lowSpeedLimit=1', '-c', 'http.lowSpeedTime=90'];

/**
 * The global `-c` config this wrapper applies to every invocation, regardless of subcommand:
 * cross-host HTTP redirects are refused outright (closes redirect-based SSRF), the protocol
 * allowlist is closed by default and reopened only for the transports git-worker actually needs
 * (`file` for local/test remotes, `http`/`https` for real providers — `ext`, `git`, and `ssh` stay
 * blocked), any configured credential helper is cleared so the only credential source is the one
 * `runGitCommand` itself supplies, paths are never quoted/escaped so this module's own porcelain
 * parsing sees raw bytes, and tracked symlinks are never materialized as real links
 * (`core.symlinks=false`) so no checkout/merge/discard/restore read can be redirected out of the
 * working tree — git writes such an entry as a regular file holding the link-target text instead.
 * TLS certificate verification is pinned ON (`http.sslVerify=true`) above any repository config;
 * there is deliberately no setting that turns it off — a self-hosted server with a private CA is
 * trusted by adding that CA instead (see {@link configureGitCaBundle}).
 *
 * A project's working tree is written by its users, so nothing in it may ever be taken for git's own
 * files. `safe.bareRepository=explicit` stops git from adopting a directory that merely looks like a
 * bare repository (a `HEAD`, a `config`, `objects/` and `refs/` at the project root) and reading its
 * `config`, whose settings can name programs to run. The setting counts only on the command
 * line or in the user's configuration, never in the directory in question. It exists since git 2.38,
 * the version `git merge-tree --write-tree` needs anyway. The entries after it name the transports and
 * the one program setting a repository configuration could otherwise switch back on.
 */
const SECURE_GLOBAL_CONFIG: readonly string[] = [
  '-c', 'http.followRedirects=false',
  '-c', 'http.sslVerify=true',
  '-c', 'protocol.allow=never',
  '-c', 'protocol.file.allow=always',
  '-c', 'protocol.http.allow=always',
  '-c', 'protocol.https.allow=always',
  '-c', 'credential.helper=',
  '-c', 'core.quotePath=false',
  '-c', 'core.symlinks=false',
  '-c', 'safe.bareRepository=explicit',
  '-c', 'protocol.ext.allow=never',
  '-c', 'protocol.git.allow=never',
  '-c', 'protocol.ssh.allow=never',
  '-c', 'core.fsmonitor=false',
];

/**
 * Fixes the only place hooks may come from: the repository's own `.git/hooks`, which no project
 * content can reach. Without it a `core.hooksPath` in the repository's configuration could point git
 * at a directory of the working tree, whose files users write.
 */
function repositoryHooksConfig(cwd: string): readonly string[] {
  return ['-c', `core.hooksPath=${path.join(path.resolve(cwd), '.git', 'hooks')}`];
}

/**
 * The LFS endpoint every call that names none of its own gets: a `file://` location that does not
 * exist, so git-lfs fails at once without touching the network. Only a remote operation — admitted by
 * the egress guard and run through `AdmittedGitRemote.withLargeFiles` — names a real endpoint
 * (`lfs.url`). Every other call is local: a checkout, merge, stash pop or `read-tree -u`
 * smudges LFS files from the local store, which the pull or switch filled beforehand; if an object is missing anyway the call fails rather than reaching a server
 * with no credential and an unpinned name.
 */
const OFFLINE_LFS_ENDPOINT = 'file:///nonexistent/asciidocollab-lfs-offline';

/** The `-c` entries keeping a call that named no LFS endpoint off the network (see {@link OFFLINE_LFS_ENDPOINT}). */
function offlineLfsConfig(config: readonly string[]): readonly string[] {
  if (config.some((entry) => entry.startsWith('lfs.url='))) return [];
  return ['-c', `lfs.url=${OFFLINE_LFS_ENDPOINT}`, '-c', `lfs.pushurl=${OFFLINE_LFS_ENDPOINT}`];
}

/**
 * Hands a call's own config entries to git through the environment (`GIT_CONFIG_COUNT` and its
 * numbered keys and values). Git gives them the same rank as `-c`, above every file a repository can
 * hold, and passes them on to git-lfs. A command line, unlike a process's environment, can be read by
 * every user of the machine, and an entry may carry a secret: the path of the LFS gateway does.
 *
 * @param config - The `key=value` entries.
 * @param environment - The child's environment, modified in place.
 * @throws {Error} If an entry has no `=`.
 */
function handOverConfig(config: readonly string[], environment: NodeJS.ProcessEnv): void {
  if (config.length === 0) return;
  environment.GIT_CONFIG_COUNT = String(config.length);
  for (const [index, entry] of config.entries()) {
    const separator = entry.indexOf('=');
    if (separator <= 0) throw new Error('A git config entry must have the form key=value');
    environment[`GIT_CONFIG_KEY_${index}`] = entry.slice(0, separator);
    environment[`GIT_CONFIG_VALUE_${index}`] = entry.slice(separator + 1);
  }
}

/** Every environment variable git or git-lfs reads a proxy (or a proxy exemption) from. */
const PROXY_ENVIRONMENT_VARIABLES: readonly string[] = [
  'NO_PROXY', 'no_proxy', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy',
];

/** The extra CA bundle git trusts for HTTPS remotes, or null for the system trust store alone. */
let caBundlePath: string | null = null;

/**
 * Sets (or clears) the CA bundle every later `git` invocation trusts for HTTPS remotes, passed as a
 * `-c http.sslCAInfo=<path>` pair — how a self-hosted server signed by an internal CA (a Bitbucket
 * Data Center or self-managed GitLab instance, say) is made reachable WITHOUT weakening
 * verification. Called once by the composition root from `ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH`; git
 * hands `-c` values on to `git-lfs` too, so LFS transfers trust the same bundle.
 *
 * @param bundlePath - Absolute path of a PEM CA bundle, or null to trust the system store alone.
 */
export function configureGitCaBundle(bundlePath: string | null): void {
  caBundlePath = bundlePath === null || bundlePath.length === 0 ? null : bundlePath;
}

/** The `-c` pair trusting the configured CA bundle, or nothing when none is configured. */
function caBundleConfig(): readonly string[] {
  return caBundlePath === null ? [] : ['-c', `http.sslCAInfo=${caBundlePath}`];
}

/**
 * An out-of-band credential for a single `git` invocation.
 *
 * Never placed in argv, the remote URL, or `.git/config`: {@link runGitCommand} writes it to a
 * per-call, mode-0700 `GIT_ASKPASS` helper script (the script itself contains no secret — it only
 * reads one back out of the environment at run time) and hands it to the child process via
 * environment variables scoped to that single invocation, deleting both again once the command
 * finishes.
 */
export interface GitCredential {
  /** The username `git` should present when the remote challenges for Basic auth. */
  readonly username: string;
  /** The plaintext access token, used as the Basic-auth password. Held only for this call. */
  readonly token: string;
}

/**
 * The commit author/committer identity for a single `git commit` invocation.
 *
 * Passed the same out-of-band way as {@link GitCredential} (environment variables scoped to that
 * one child process, never argv) — not because a name/email is secret, but because it lets
 * `commit`'s caller avoid building a `--author="<name> <email>"` flag out of caller-supplied text.
 */
export interface GitCommitIdentity {
  /** Written as both `GIT_AUTHOR_NAME` and `GIT_COMMITTER_NAME` for this invocation. */
  readonly name: string;
  /** Written as both `GIT_AUTHOR_EMAIL` and `GIT_COMMITTER_EMAIL` for this invocation. */
  readonly email: string;
}

/** A single `git` invocation: a fixed subcommand plus its arguments and optional credential. */
export interface GitCommandSpec {
  /** The git subcommand to run (e.g. `'status'`, `'fetch'`). Never derived from user input. */
  readonly command: string;
  /**
   * Static, code-authored flags for the subcommand (e.g. `['--porcelain=v2', '--branch']`),
   * placed BEFORE `--end-of-options`. These must never be built from caller-supplied strings —
   * that is exactly what `positionals` is for.
   */
  readonly flags?: readonly string[];
  /**
   * Caller/user-influenced positional arguments (paths, refs, branch names, remote URLs, commit
   * messages). Always placed AFTER the {@link optionsTerminator}, so a value that happens to start
   * with `-` can never be parsed as a git option — the option-injection defense this wrapper exists
   * to provide.
   */
  readonly positionals?: readonly string[];
  /**
   * The option-parsing terminator emitted immediately before `positionals` (only when there are
   * any). Defaults to `--end-of-options`, `git`'s own disambiguator, understood by every real `git`
   * subcommand. An EXTERNAL subcommand implemented by a separate binary — `git lfs <verb>`, run by
   * the standalone `git-lfs` program rather than `git` itself — does NOT understand
   * `--end-of-options` (a Go/Cobra argument parser rejects it as an unknown flag) but DOES
   * understand the conventional `--` terminator every well-behaved CLI recognizes; such a call must
   * pass `'--'` here instead.
   */
  readonly optionsTerminator?: '--end-of-options' | '--';
  /**
   * Extra `key=value` git config entries for this one invocation, handed over in the environment
   * (see {@link handOverConfig}) with the rank of a command-line `-c`, git's highest. This is how a
   * caller pins a setting above any value a cloned repo supplies through `.git/config` or a tracked config file — for example
   * pinning `lfs.url` to the already-egress-validated origin so a repo-supplied `.lfsconfig` can
   * never redirect a `git lfs` transfer off that host. Code-authored only; never built from
   * untrusted repo content.
   */
  readonly config?: readonly string[];
  /** An out-of-band credential to supply for this invocation only, or omit for none needed. */
  readonly credential?: GitCredential;
  /** The author/committer identity to record for this invocation only (only meaningful for `commit`). */
  readonly identity?: GitCommitIdentity;
  /**
   * Whether the command moves a repository or large files over the network, which may take as long as
   * {@link TRANSFER_TIMEOUT_MS}. Everything else has to be done within {@link DEFAULT_TIMEOUT_MS}.
   */
  readonly transfer?: boolean;
  /** Overrides the time limit for this invocation. */
  readonly timeoutMs?: number;
  /**
   * Keeps what the process printed on {@link GitProcessError.failureOutput} when it fails. Off by
   * default — a failure carries no process output — and turned on only by a caller that needs to
   * show part of it (a commit a repository hook refused shows the hook's own explanation), which is
   * then responsible for sanitizing what it shows.
   */
  readonly keepFailureOutput?: boolean;
  /**
   * An alternate index file for this invocation only (`GIT_INDEX_FILE`), so a read can stage into
   * a throwaway copy without touching the repository's real index. Code-authored paths only.
   */
  readonly indexFile?: string;
}

/** The captured output of a successful `git` invocation. */
export interface GitCommandResult {
  /** The process's standard output. */
  readonly stdout: string;
  /** The process's standard error. */
  readonly stderr: string;
}

/**
 * Raised when the underlying `git` process cannot be spawned or exits non-zero.
 *
 * Deliberately carries no raw stdout/stderr or argv in its `message` — only a fixed, safe message
 * plus the exit code — so a caller may wrap it directly into a domain error without further
 * scrubbing. The one exception is {@link networkFailureKind}: a coarse, pre-computed
 * classification (never the stderr text itself) that a network-operation caller may use to choose
 * between typed domain errors, for example unreachable versus rejected credential, without ever
 * touching raw process output. The process output itself is kept only when a caller explicitly
 * asked for it ({@link GitCommandSpec.keepFailureOutput}), on {@link failureOutput} — never in the
 * message.
 */
export class GitProcessError extends Error {
  /**
   * @param message - A safe, human-readable description of the failure.
   * @param exitCode - The process's exit code, or null if it could not be determined (for
   *   example, the `git` binary itself could not be spawned).
   * @param networkFailureKind - This failure's best-effort network classification, or undefined
   *   when it doesn't match a recognized reachability/credential pattern (see
   *   {@link classifyNetworkFailure}).
   * @param remoteRefusalKind - A finer reading of why a reached remote refused, for the callers
   *   that can advise better than "unreachable"/"rejected" (see {@link classifyRemoteRefusal}), or
   *   undefined when the text shows neither a permission refusal nor a missing repository.
   * @param failureOutput - The process's stderr followed by its stdout, kept only when the call
   *   asked for it ({@link GitCommandSpec.keepFailureOutput}); undefined otherwise.
   */
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly networkFailureKind?: NetworkFailureKind,
    readonly remoteRefusalKind?: RemoteRefusalKind,
    readonly failureOutput?: string,
  ) {
    super(message);
    this.name = 'GitProcessError';
  }
}

/**
 * A best-effort classification of why a network-facing `git` invocation failed, distinguishing a
 * remote that could not be reached at all from one that was reached but rejected the supplied
 * credential. Lets a caller performing a network operation (clone, a remote-access check, ...) map
 * a failure to the right typed domain error without ever handling — or being handed — the raw
 * process output itself.
 */
export type NetworkFailureKind = 'unreachable' | 'authentication-failed' | 'non-fast-forward';

/**
 * Stderr substrings (matched case-insensitively, against English text — see this file's `LC_ALL`
 * override) that reliably indicate the remote itself could not be reached: name resolution
 * failure, connection refusal/reset/timeout, no viable route, or a server certificate that is not
 * trusted.
 */
const UNREACHABLE_PATTERNS: readonly RegExp[] = [
  /could not resolve host/i,
  /failed to connect/i,
  /could not connect to server/i,
  /connection refused/i,
  /connection reset/i,
  /connection timed out/i,
  /operation timed out/i,
  /operation too slow/i,
  /network is unreachable/i,
  /no route to host/i,
  // The server's certificate is not trusted (typically a self-hosted server signed by an internal
  // CA that ASCIIDOCOLLAB_GIT_CA_BUNDLE_PATH does not yet name): it cannot be reached SECURELY,
  // and verification is never relaxed to reach it anyway.
  /ssl certificate problem/i,
  /server certificate verification failed/i,
];

/**
 * Stderr substrings indicating the remote was reached but the credential was rejected: git's own
 * "Authentication failed" (the terminal message once every `GIT_ASKPASS` credential attempt has
 * been exhausted) and an HTTP 401/403 the transport surfaces verbatim.
 */
const AUTHENTICATION_FAILED_PATTERNS: readonly RegExp[] = [
  /authentication failed/i,
  /invalid username or (password|token)/i,
  /returned error: 40[13]\b/i,
];

const REJECTED_MARKER = '[rejected]';
const NON_FAST_FORWARD_MARKERS = ['non-fast-forward', 'fetch first'];

/**
 * Reports whether `stderr` contains a line where git's `! [rejected]` marker is followed, later on
 * that same line, by `non-fast-forward` or `fetch first` — the shape of git's own
 * `! [rejected] ... (non-fast-forward)` / `(fetch first)` push-refusal message, as opposed to the
 * push never reaching the remote, or the remote rejecting the credential. Written as a per-line
 * substring scan (rather than a `[^\n]*` regex spanning the two markers) to avoid the quadratic
 * backtracking that shape allows on adversarial stderr text.
 *
 * @param stderr - The failed invocation's raw stderr text.
 * @returns Whether a non-fast-forward rejection line was found.
 */
function hasNonFastForwardRejection(stderr: string): boolean {
  const lowerCaseStderr = stderr.toLowerCase();
  return lowerCaseStderr.split('\n').some((line) => {
    const rejectedIndex = line.indexOf(REJECTED_MARKER);
    if (rejectedIndex === -1) return false;
    const rest = line.slice(rejectedIndex + REJECTED_MARKER.length);
    return NON_FAST_FORWARD_MARKERS.some((marker) => rest.includes(marker));
  });
}

/**
 * Classifies a failed network `git` invocation's stderr into a {@link NetworkFailureKind}, or
 * undefined when the text matches neither known pattern (a failure unrelated to reachability or
 * credentials — a missing branch, a disk-full working tree, and so on).
 *
 * Exported for direct unit testing against synthetic stderr text — real `git` failures exercise
 * only a handful of these patterns without an actual flaky/unreachable network to provoke the rest.
 *
 * @param stderr - The failed invocation's raw stderr text.
 * @returns The matched failure kind, or undefined.
 */
export function classifyNetworkFailure(stderr: string): NetworkFailureKind | undefined {
  if (UNREACHABLE_PATTERNS.some((pattern) => pattern.test(stderr))) return 'unreachable';
  if (AUTHENTICATION_FAILED_PATTERNS.some((pattern) => pattern.test(stderr))) return 'authentication-failed';
  if (hasNonFastForwardRejection(stderr)) return 'non-fast-forward';
  return undefined;
}

/**
 * A finer reading of why a remote that WAS reached refused a request, layered over
 * {@link NetworkFailureKind} rather than replacing it: `access-denied` is a credential the host
 * accepted as an identity but refused permission (HTTP 403 — still `authentication-failed` in the
 * coarse classification), and `repository-not-found` is a host reporting no repository at the URL
 * (which hosts also answer for a private repository the token cannot see).
 */
export type RemoteRefusalKind = 'access-denied' | 'repository-not-found';

/** Stderr substrings showing the host accepted the credential's identity but denied it access. */
const ACCESS_DENIED_PATTERNS: readonly RegExp[] = [
  /returned error: 403\b/i,
  // GitHub: "remote: Permission to owner/repo.git denied to user."
  /permission to \S+ denied/i,
  // GitLab: "remote: You are not allowed to upload code." (and download/push/read for the other verbs)
  /you are not allowed to (download|push|read|upload)/i,
  // Bitbucket Cloud: "remote: Your credentials lack one or more required privilege scopes."
  /credentials lack one or more required privilege scopes/i,
  // Bitbucket Data Center: "remote: You are not permitted to push to this repository" and the like.
  /you are not permitted to/i,
];

/** Stderr substrings showing the host found no repository at the requested URL. */
const REPOSITORY_NOT_FOUND_PATTERNS: readonly RegExp[] = [
  /repository not found/i,
  /fatal: repository '[^'\n]*' not found/i,
  /returned error: 404\b/i,
];

/**
 * Classifies a failed network `git` invocation's stderr into a {@link RemoteRefusalKind}, or
 * undefined when it shows neither. Only the callers able to word these cases better than the
 * coarse classification consult it; every other caller keeps reading
 * {@link GitProcessError.networkFailureKind} exactly as before.
 *
 * @param stderr - The failed invocation's raw stderr text.
 * @returns The matched refusal kind, or undefined.
 */
export function classifyRemoteRefusal(stderr: string): RemoteRefusalKind | undefined {
  if (ACCESS_DENIED_PATTERNS.some((pattern) => pattern.test(stderr))) return 'access-denied';
  if (REPOSITORY_NOT_FOUND_PATTERNS.some((pattern) => pattern.test(stderr))) return 'repository-not-found';
  return undefined;
}

/**
 * Environment variables that point git at a repository other than the one in `cwd`. Inherited from
 * the worker's own environment they would silently redirect every invocation, so they are dropped.
 */
const REPOSITORY_REDIRECTING_VARIABLES: readonly string[] = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_DISCOVERY_ACROSS_FILESYSTEM',
];

/**
 * Pins git's repository discovery to `cwd` itself: drops every inherited variable that names another
 * repository and sets `GIT_CEILING_DIRECTORIES` to `cwd`'s parent, so git looks for `.git` in `cwd`
 * and never walks up. Without this, a project directory that has no `.git` — one never connected, or
 * whose repository was removed — resolves to whatever repository encloses the storage root (in
 * development, the application's own checkout), and a status, add or commit would run against THAT
 * repository. With it, such a directory fails cleanly as "not a git repository".
 *
 * The ceiling is the parent of `cwd`'s real path: git compares ceilings against the physical
 * directory it walks, so a symlinked storage root must not let it slip past.
 *
 * @param cwd - The directory the invocation runs in.
 * @param environment - The child's environment, modified in place.
 */
async function pinRepositoryDiscovery(cwd: string, environment: NodeJS.ProcessEnv): Promise<void> {
  for (const name of REPOSITORY_REDIRECTING_VARIABLES) delete environment[name];
  const physical = await realpath(cwd).catch(() => path.resolve(cwd));
  environment.GIT_CEILING_DIRECTORIES = path.dirname(physical);
}

/**
 * The askpass program a call without a credential gets: it exits non-zero without printing, so git
 * and git-lfs treat any credential request as refused instead of asking anyone.
 */
const REFUSING_ASKPASS = '/bin/false';

/**
 * Makes sure neither git nor any git-lfs it starts can ever ask a person for anything. The worker may
 * run inside a desktop session (development) whose environment names a graphical askpass program
 * (`SSH_ASKPASS`, which git falls back to when `GIT_ASKPASS` is unset) and a display: an LFS smudge
 * on a checkout that needs a credential would then open a password dialog. The terminal prompt is
 * off, the SSH askpass is dropped and refused, and `GIT_ASKPASS` is a program that refuses — replaced
 * by the call's own helper when it carries a credential.
 *
 * @param environment - The child's environment, modified in place.
 */
function forbidPrompts(environment: NodeJS.ProcessEnv): void {
  environment.GIT_TERMINAL_PROMPT = '0';
  delete environment.SSH_ASKPASS;
  environment.SSH_ASKPASS_REQUIRE = 'never';
  environment.GIT_ASKPASS = REFUSING_ASKPASS;
}

const ASKPASS_SCRIPT = [
  '#!/bin/sh',
  'case "$1" in',
  '  Username*) printf \'%s\' "$GIT_WORKER_ASKPASS_USERNAME" ;;',
  '  *) printf \'%s\' "$GIT_WORKER_ASKPASS_TOKEN" ;;',
  'esac',
  '',
].join('\n');

/** One `git` process, ready to start: its argument list and its environment. */
interface GitInvocation {
  readonly arguments_: readonly string[];
  readonly environment: NodeJS.ProcessEnv;
}

/**
 * Builds the argument list and environment EVERY `git` process of this worker starts with. There is
 * one builder on purpose: a call that assembled its own would miss the defaults that keep project
 * content, the host's configuration and inherited variables from steering git.
 *
 * @param cwd - The directory the invocation runs in.
 * @param spec - What to run.
 * @returns The arguments and the environment, without any credential.
 */
async function prepareInvocation(cwd: string, spec: GitCommandSpec): Promise<GitInvocation> {
  // The options terminator guards the caller-supplied positionals from being reparsed as options;
  // it is appended only when there ARE positionals to guard. With none, it is not merely redundant
  // but actively harmful for the subcommands that reject a trailing argument outright (`git merge
  // --abort` fails with "--abort expects no arguments"). Omitting it here changes nothing for any
  // call that passes positionals — the injection defense is unchanged for exactly the inputs it
  // exists to neutralize. `spec.optionsTerminator` defaults to `--end-of-options` (see its own
  // docs for why an external subcommand like `git lfs <verb>` must override it to `--`).
  const positionals = spec.positionals ?? [];
  const optionsTerminator = spec.optionsTerminator ?? '--end-of-options';
  const arguments_ = [
    ...SECURE_GLOBAL_CONFIG,
    ...repositoryHooksConfig(cwd),
    ...caBundleConfig(),
    ...STALLED_TRANSFER_CONFIG,
    ...offlineLfsConfig(spec.config ?? []),
    spec.command,
    ...(spec.flags ?? []),
    ...(positionals.length > 0 ? [optionsTerminator, ...positionals] : []),
  ];

  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    // Forces git's own diagnostic text to stable English, regardless of the host's locale — the
    // only thing {@link classifyNetworkFailure} reads to tell an unreachable remote apart from a
    // rejected credential. Does not affect any machine-readable output this wrapper parses
    // elsewhere (porcelain/plumbing formats are locale-independent already).
    LC_ALL: 'C',
    // Keeps a read such as `git status` from taking the index lock just to store refreshed file times:
    // a commit or pull running at that moment would fail on it. Commands that change the index lock it anyway.
    GIT_OPTIONAL_LOCKS: '0',
  };
  // An inherited `GIT_SSL_NO_VERIFY` would switch certificate verification off for this child
  // process regardless of the pinned `http.sslVerify=true`; verification is never optional here.
  delete environment.GIT_SSL_NO_VERIFY;
  forbidPrompts(environment);
  handOverConfig(spec.config ?? [], environment);
  // A call pinned through the worker's own proxy (`http.proxy`, see `pinned-connect-proxy.ts`) must
  // not let an inherited proxy setting win for any child: git-lfs reads the environment, and a
  // `NO_PROXY` naming the server would send it straight to a fresh DNS answer.
  if ((spec.config ?? []).some((entry) => entry.startsWith('http.proxy='))) {
    for (const name of PROXY_ENVIRONMENT_VARIABLES) delete environment[name];
  }
  await pinRepositoryDiscovery(cwd, environment);
  // The platform's own files are excluded before every command, in the repository's own
  // `info/exclude` (see `platform-exclusions.ts`), never in the users' `.gitignore`.
  await ensurePlatformExclusions(cwd);
  return { arguments_, environment };
}

/**
 * Runs one prepared `git` process within the time its command may take. A transfer, which can take long
 * enough for another worker to take the operation over, is given up as soon as that happens.
 */
async function startGit(
  cwd: string,
  arguments_: readonly string[],
  environment: NodeJS.ProcessEnv,
  spec: GitCommandSpec,
): Promise<FinishedProcess> {
  const transfer = spec.transfer === true;
  const finished = await runProcess('git', arguments_, {
    cwd,
    environment,
    timeoutMs: spec.timeoutMs ?? (transfer ? TRANSFER_TIMEOUT_MS : DEFAULT_TIMEOUT_MS),
    maxOutputBytes: MAX_BUFFER_BYTES,
    ...(transfer ? { shouldStop: claimIsLost } : {}),
  });
  if (finished.stopped) await confirmClaim();
  return finished;
}

/** Says which command failed and how, without any of its output. */
function describeFailure(command: string, { exitCode, timedOut }: FinishedProcess): string {
  if (timedOut) return `git ${command} took too long and was stopped`;
  return `git ${command} failed${exitCode === null ? '' : ` (exit code ${exitCode})`}`;
}

/**
 * Runs a single `git` subcommand against `cwd` with array arguments,
 * never a shell string, applying the secure defaults every git-worker verb shares (see
 * {@link SECURE_GLOBAL_CONFIG} and {@link GitCommandSpec.positionals}).
 *
 * @param cwd - The directory to run in: a working tree, or a scratch directory for a command that
 *   needs no repository. A bare repository is refused (see {@link SECURE_GLOBAL_CONFIG}).
 * @param spec - The subcommand, its static flags, caller-supplied positionals, and an optional
 *   out-of-band credential.
 * @returns The command's captured stdout/stderr.
 * @throws {GitProcessError} If `git` cannot be spawned or exits non-zero.
 */
export async function runGitCommand(cwd: string, spec: GitCommandSpec): Promise<GitCommandResult> {
  await confirmClaim();
  const { arguments_, environment } = await prepareInvocation(cwd, spec);
  let askpassDirectory: string | undefined;

  try {
    if (spec.credential) {
      askpassDirectory = await mkdtemp(path.join(tmpdir(), 'git-worker-askpass-'));
      const askpassPath = path.join(askpassDirectory, 'askpass.sh');
      await writeFile(askpassPath, ASKPASS_SCRIPT, { mode: 0o700 });
      environment.GIT_ASKPASS = askpassPath;
      environment.GIT_WORKER_ASKPASS_USERNAME = spec.credential.username;
      environment.GIT_WORKER_ASKPASS_TOKEN = spec.credential.token;
    }

    if (spec.indexFile !== undefined) {
      environment.GIT_INDEX_FILE = spec.indexFile;
    }

    if (spec.identity) {
      environment.GIT_AUTHOR_NAME = spec.identity.name;
      environment.GIT_AUTHOR_EMAIL = spec.identity.email;
      environment.GIT_COMMITTER_NAME = spec.identity.name;
      environment.GIT_COMMITTER_EMAIL = spec.identity.email;
    }

    const finished = await startGit(cwd, arguments_, environment, spec);
    const stdout = finished.stdout.toString('utf8');
    const stderr = finished.stderr.toString('utf8');
    if (finished.exitCode === 0) return { stdout, stderr };
    throw new GitProcessError(
      describeFailure(spec.command, finished),
      finished.exitCode,
      finished.timedOut && spec.transfer === true ? 'unreachable' : classifyNetworkFailure(stderr),
      classifyRemoteRefusal(stderr),
      spec.keepFailureOutput === true ? `${stderr}\n${stdout}` : undefined,
    );
  } finally {
    // Best-effort memory hygiene: drop every reference to the credential so it becomes eligible
    // for GC as soon as this call returns, and remove the ephemeral askpass helper so it never
    // outlives the single invocation it was created for.
    delete environment.GIT_WORKER_ASKPASS_USERNAME;
    delete environment.GIT_WORKER_ASKPASS_TOKEN;
    delete environment.GIT_AUTHOR_NAME;
    delete environment.GIT_AUTHOR_EMAIL;
    delete environment.GIT_COMMITTER_NAME;
    delete environment.GIT_COMMITTER_EMAIL;
    if (askpassDirectory) {
      await rm(askpassDirectory, { recursive: true, force: true });
    }
  }
}

/**
 * Runs a single `git` subcommand exactly like {@link runGitCommand}, but captures stdout as RAW
 * bytes rather than UTF-8-decoded text — used to read a git object's exact bytes (`git show
 * :N:<path>`) without corrupting binary content. No credential/identity support (irrelevant to its
 * only caller, a purely local, no-network plumbing read); shares the same secure global config,
 * `--end-of-options` positional guard (see {@link GitCommandSpec.positionals}), and locale/env
 * hardening as {@link runGitCommand}.
 *
 * @param cwd - The directory to run in: a working tree, or a scratch directory for a command that
 *   needs no repository. A bare repository is refused (see {@link SECURE_GLOBAL_CONFIG}).
 * @param spec - The subcommand, its static flags, and caller-supplied positionals.
 * @returns The command's raw stdout bytes.
 * @throws {GitProcessError} If `git` cannot be spawned or exits non-zero.
 */
export async function runGitCommandForBytes(cwd: string, spec: GitCommandSpec): Promise<Buffer> {
  await confirmClaim();
  const { arguments_, environment } = await prepareInvocation(cwd, spec);
  const finished = await startGit(cwd, arguments_, environment, spec);
  if (finished.exitCode !== 0) throw new GitProcessError(describeFailure(spec.command, finished), finished.exitCode);
  return finished.stdout;
}

/**
 * Compares two files outside any repository with `git diff --no-index`. It exits 1 when the files
 * DIFFER — the normal outcome, not a failure — so exit 0 and exit 1 both answer with the unified diff.
 * It runs in the files' own scratch directory, so no repository or attribute file is ever consulted.
 *
 * @param left - Absolute path of the base file; its directory must be the worker's own scratch space.
 * @param right - Absolute path of the file to compare it with.
 * @returns The unified diff text, empty when the two files are identical.
 * @throws {Error} If `git` cannot be spawned, or exits with a code of 2 or greater.
 */
export async function runNoIndexDiff(left: string, right: string): Promise<string> {
  const cwd = path.dirname(left);
  const spec: GitCommandSpec = { command: 'diff', flags: ['--no-index'], positionals: [left, right] };
  const { arguments_, environment } = await prepareInvocation(cwd, spec);
  const finished = await startGit(cwd, arguments_, environment, spec);
  if (finished.exitCode !== 0 && finished.exitCode !== 1) throw new Error(describeFailure(spec.command, finished));
  return finished.stdout.toString('utf8');
}
