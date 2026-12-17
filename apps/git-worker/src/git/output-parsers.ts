import {
  type GitBlameLine,
  type GitIgnoredListing,
  type GitLogEntry,
  type GitPendingChange,
  type GitPendingChangeType,
  type GitRemoteBranchListing,
  type GitWorkingTreeStatus,
} from '@asciidocollab/domain';

/**
 * The `git log` machine-readable format {@link RealGitCommandRunner.log} runs: five `%x00`-NUL
 * SEPARATED fields per commit (hash, author email, author name, strict ISO author date, subject) —
 * no trailing separator of its own. Combined with the `-z` flag, which makes `git log` terminate
 * each whole commit RECORD with a single NUL instead of its usual trailing newline, the stream is
 * unambiguously `<hash>\0<email>\0<name>\0<date>\0<subject>\0<hash>\0...`: exactly
 * `5 * <commit count>` NUL-separated tokens, plus one trailing empty token from the final record's
 * NUL. A trailing `%x00` added to the format ITSELF would double up with `-z`'s own terminator (two
 * NULs between records), which is why the format ends at `%s`, not `%s%x00`.
 */
export const LOG_FORMAT = '%H%x00%ae%x00%an%x00%aI%x00%s';

/** How many NUL-separated fields {@link LOG_FORMAT} writes per commit. */
const LOG_FIELDS_PER_COMMIT = 5;

/**
 * Parses {@link LOG_FORMAT}'s `-z`-terminated stream into this port's domain type.
 *
 * @param stdout - The raw `-z`-terminated `git log --format=<LOG_FORMAT>` output.
 * @returns One {@link GitLogEntry} per commit, in the stream's (newest-first) order.
 */
export function parseLogOutput(stdout: string): GitLogEntry[] {
  const fields = stdout.split('\0');
  const entries: GitLogEntry[] = [];
  for (let index = 0; index + LOG_FIELDS_PER_COMMIT - 1 < fields.length; index += LOG_FIELDS_PER_COMMIT) {
    const hash = fields[index];
    if (hash.length === 0) continue;
    entries.push({
      hash,
      authorEmail: fields[index + 1],
      authorName: fields[index + 2],
      authoredAt: new Date(fields[index + 3]),
      message: fields[index + 4],
    });
  }
  return entries;
}

/**
 * Parses `git diff --name-only -z`'s NUL-separated output into a plain path array, dropping the
 * empty trailing token `-z` leaves after the last entry — the same terminator convention
 * {@link parseLogOutput} handles for `git log -z`.
 *
 * @param stdout - The raw `-z`-terminated `git diff --name-only` output.
 * @returns Every changed path, in the stream's own order.
 */
export function parseNameOnlyOutput(stdout: string): string[] {
  return stdout.split('\0').filter((entry) => entry.length > 0);
}

/**
 * Matches one `git blame --line-porcelain` line-group header: `<hash> <origLine> <finalLine>
 * [<numLines>]`. The object name is 40 hex for a SHA-1 repository or 64 hex for a SHA-256 one
 * (`--object-format=sha256`); both are accepted. Only the hash and the final (not original) line
 * number are captured — the trailing `numLines` field (present only on a group's first line) is not
 * needed.
 */
const BLAME_HEADER_LINE = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+)(?: \d+)?$/;

/**
 * Prefix of the `--line-porcelain` header line carrying the commit's author name. The trailing space
 * keeps it from matching the `author-mail`/`author-time`/`author-tz` headers that share its stem.
 */
const AUTHOR_NAME_PREFIX = 'author ';
/** Prefix of the `--line-porcelain` header line carrying the commit's author email. */
const AUTHOR_MAIL_PREFIX = 'author-mail ';
/** Prefix of the `--line-porcelain` header line carrying the commit's author time (unix seconds). */
const AUTHOR_TIME_PREFIX = 'author-time ';
/** Prefix of the `--line-porcelain` header line carrying the commit's subject/summary. */
const SUMMARY_PREFIX = 'summary ';

/**
 * Parses `git blame --line-porcelain` output into this port's domain type. `--line-porcelain`
 * repeats every header field (including `author-mail`/`author-time`) on EVERY line's group, unlike
 * plain `--porcelain`, which omits repeated headers for a commit already seen — so each group is
 * self-contained, and every per-commit field is reset at a group's first header line so a malformed
 * group never inherits the previous group's author, time or summary.
 *
 * @param stdout - The raw `git blame --line-porcelain` output.
 * @returns One {@link GitBlameLine} per line, in file order (the stream's own order).
 */
export function parseBlameOutput(stdout: string): GitBlameLine[] {
  const entries: GitBlameLine[] = [];

  let currentHash: string | null = null;
  let currentFinalLine: number | null = null;
  let currentAuthorName: string | null = null;
  let currentAuthorEmail: string | null = null;
  let currentAuthorTime: number | null = null;
  let currentSummary: string | null = null;

  for (const line of stdout.split('\n')) {
    const header = BLAME_HEADER_LINE.exec(line);
    if (header) {
      currentHash = header[1];
      currentFinalLine = Number.parseInt(header[2], 10);
      currentAuthorName = null;
      currentAuthorEmail = null;
      currentAuthorTime = null;
      currentSummary = null;
      continue;
    }

    if (line.startsWith(AUTHOR_NAME_PREFIX)) {
      currentAuthorName = line.slice(AUTHOR_NAME_PREFIX.length);
      continue;
    }

    if (line.startsWith(AUTHOR_MAIL_PREFIX)) {
      currentAuthorEmail = line.slice(AUTHOR_MAIL_PREFIX.length).replaceAll(/^<|>$/g, '');
      continue;
    }

    if (line.startsWith(AUTHOR_TIME_PREFIX)) {
      currentAuthorTime = Number.parseInt(line.slice(AUTHOR_TIME_PREFIX.length), 10);
      continue;
    }

    if (line.startsWith(SUMMARY_PREFIX)) {
      currentSummary = line.slice(SUMMARY_PREFIX.length);
      continue;
    }

    if (line.startsWith('\t')) {
      // Emit one entry per content line without exception: a caller reconstructs the file by joining
      // these entries' `content` in array order, so dropping a line would shift every line below it
      // and misalign the blame gutter. The header (hash + final line number) always precedes a `\t`
      // line, so those are set; `--line-porcelain` also repeats author-mail/author-time on every
      // group, so in practice they are set too — the `??` fallbacks only guard a malformed stream, and
      // keep a present-but-odd line in place rather than silently deleting it.
      if (currentHash !== null && currentFinalLine !== null) {
        entries.push({
          lineNumber: currentFinalLine,
          hash: currentHash,
          message: currentSummary ?? '',
          authorName: currentAuthorName ?? '',
          authorEmail: currentAuthorEmail ?? '',
          authoredAt: currentAuthorTime === null ? new Date(0) : new Date(currentAuthorTime * 1000),
          content: line.slice(1),
        });
      }
      continue;
    }
    // Every other header line (committer, committer-mail, committer-time, committer-tz,
    // author-tz, filename, boundary, previous) carries nothing this port's `GitBlameLine` needs.
  }

  return entries;
}

/**
 * Maps a porcelain v2 change-code character to this port's change type.
 *
 * `C` (copied) appears only on the index side, and only because {@link RealGitCommandRunner.getStatus}
 * runs `git status` with `status.renames=copies` — `git status` has no command-line flag for copy
 * detection, only that configuration.
 *
 * @param code - A single porcelain v2 XY status character.
 * @returns The mapped change type, or null when the character means "no change" on that side (`.`).
 */
function mapChangeCode(code: string): GitPendingChangeType | null {
  switch (code) {
    case 'M':
    case 'T': {
      return 'modified';
    }
    case 'A': {
      return 'added';
    }
    case 'D': {
      return 'removed';
    }
    case 'R': {
      return 'renamed';
    }
    case 'C': {
      return 'copied';
    }
    default: {
      return null;
    }
  }
}

/**
 * Appends up to two `GitPendingChange` entries — one staged, one unstaged — for one path's XY code
 * pair. `previousPath` is attached only to the side that is itself a rename or copy: in `RM`, the
 * staged half is the move and the unstaged half is a plain later edit of the moved file.
 */
function pushChanges(
  changes: GitPendingChange[],
  path: string,
  indexCode: string,
  worktreeCode: string,
  previousPath?: string,
): void {
  const withOrigin = (changeType: GitPendingChangeType): { previousPath?: string } =>
    previousPath !== undefined && (changeType === 'renamed' || changeType === 'copied') ? { previousPath } : {};

  const staged = mapChangeCode(indexCode);
  if (staged) changes.push({ path, ...withOrigin(staged), changeType: staged, state: 'staged' });

  const unstaged = mapChangeCode(worktreeCode);
  if (unstaged) changes.push({ path, ...withOrigin(unstaged), changeType: unstaged, state: 'unstaged' });
}

/**
 * Splits a porcelain v2 record into its first `count` space-separated fields and the remainder (the
 * path), or null when the record has fewer fields than that. Only the fixed fields before the path
 * are split; the path itself is taken verbatim, spaces and all.
 */
function splitRecord(record: string, count: number): { fields: string[]; rest: string } | null {
  const fields: string[] = [];
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    const space = record.indexOf(' ', cursor);
    if (space === -1) return null;
    fields.push(record.slice(cursor, space));
    cursor = space + 1;
  }
  const rest = record.slice(cursor);
  return rest.length === 0 ? null : { fields, rest };
}

/** Fields before the path in an ordinary (`1`) record: `1 XY sub mH mI mW hH hI`. */
const ORDINARY_FIELD_COUNT = 8;
/** Fields before the path in a rename/copy (`2`) record: `2 XY sub mH mI mW hH hI Xscore`. */
const RENAME_FIELD_COUNT = 9;
/** Fields before the path in an unmerged (`u`) record: `u XY sub m1 m2 m3 mW h1 h2 h3`. */
const UNMERGED_FIELD_COUNT = 10;
const BRANCH_HEAD_PREFIX = '# branch.head ';

/**
 * Parses `git status --porcelain=v2 -z --branch` output into this port's domain type.
 *
 * `-z` makes every record NUL-terminated and every path verbatim — no C-style quoting of a path
 * holding a quote, tab, newline or (without `core.quotePath=false`) non-ASCII byte — so a path is
 * exactly the bytes after the record's fixed fields. A rename/copy (`2`) record is the one record
 * that spans two NUL-terminated tokens: its new path, then the path it came from.
 *
 * Exported (despite being an implementation detail of {@link RealGitCommandRunner.getStatus}) so
 * its edge cases — a missing `# branch.head` header, an ignored (`!`) or unmerged (`u`) record, an
 * unrecognized status code — can be unit-tested directly against synthetic porcelain text.
 *
 * @param stdout - The raw `-z` porcelain v2 output.
 * @returns The parsed status, or null when the mandatory `# branch.head` header is missing —
 *   should not happen for a valid working tree, and is treated by the caller as an unreadable
 *   status.
 */
export function parsePorcelainStatus(stdout: string): GitWorkingTreeStatus | null {
  let currentBranch: string | null = null;
  const changes: GitPendingChange[] = [];
  const records = stdout.split('\0');

  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record.length === 0) continue;

    if (record.startsWith(BRANCH_HEAD_PREFIX)) {
      currentBranch = record.slice(BRANCH_HEAD_PREFIX.length);
      continue;
    }
    if (record.startsWith('# ')) continue; // other branch.* headers (oid, upstream, ab) — unused here

    if (record.startsWith('? ')) {
      changes.push({ path: record.slice(2), changeType: 'added', state: 'untracked' });
      continue;
    }
    if (record.startsWith('! ')) continue; // ignored files are listed separately, when asked for

    if (record.startsWith('1 ')) {
      const parsed = splitRecord(record, ORDINARY_FIELD_COUNT);
      if (parsed) pushChanges(changes, parsed.rest, parsed.fields[1][0], parsed.fields[1][1]);
      continue;
    }

    if (record.startsWith('2 ')) {
      // The original path is the NEXT NUL-terminated token; consume it whether or not this record
      // parses, so it is never misread as a record of its own.
      const previousPath = records[index + 1] ?? '';
      index += 1;
      const parsed = splitRecord(record, RENAME_FIELD_COUNT);
      if (parsed) {
        pushChanges(
          changes,
          parsed.rest,
          parsed.fields[1][0],
          parsed.fields[1][1],
          previousPath.length > 0 ? previousPath : undefined,
        );
      }
      continue;
    }

    if (record.startsWith('u ')) {
      const parsed = splitRecord(record, UNMERGED_FIELD_COUNT);
      // The domain type has no dedicated "conflict" changeType; 'modified' is the closest fit and
      // covers the common case (both sides edited the same file) — `state: 'conflicted'` is what
      // actually signals the conflict to callers.
      if (parsed) changes.push({ path: parsed.rest, changeType: 'modified', state: 'conflicted' });
      continue;
    }
  }

  if (currentBranch === null) return null;
  return { currentBranch, changes };
}

/**
 * Folds the working-tree renames found by a status read taken with every untracked file marked
 * intent-to-add (`intentToAdd`) into the plain status read (`status`): each rename whose old path is
 * an unstaged deletion and whose new path is untracked in `status` replaces that pair with one
 * unstaged `renamed` change, at the deletion's place in the list. Every other change in `status` is
 * kept as it was — the intent-to-add read is consulted for renames only, since in it every other
 * untracked file has become an unstaged addition.
 *
 * @param status - The plain status read.
 * @param intentToAdd - The same tree's status read with untracked files marked intent-to-add.
 * @returns `status`, with each moved file reported once, as a rename from its old path.
 */
export function pairWorkingTreeRenames(
  status: GitWorkingTreeStatus,
  intentToAdd: GitWorkingTreeStatus,
): GitWorkingTreeStatus {
  const deleted = new Set(
    status.changes
      .filter((change) => change.state === 'unstaged' && change.changeType === 'removed')
      .map((change) => change.path),
  );
  const untracked = new Set(status.changes.filter((change) => change.state === 'untracked').map((change) => change.path));

  const renameByOldPath = new Map<string, GitPendingChange>();
  const pairedNewPaths = new Set<string>();
  for (const change of intentToAdd.changes) {
    const from = change.previousPath;
    if (change.changeType !== 'renamed' || change.state !== 'unstaged' || from === undefined) continue;
    if (!deleted.has(from) || !untracked.has(change.path)) continue;
    renameByOldPath.set(from, { path: change.path, previousPath: from, changeType: 'renamed', state: 'unstaged' });
    pairedNewPaths.add(change.path);
  }
  if (renameByOldPath.size === 0) return status;

  const changes: GitPendingChange[] = [];
  for (const change of status.changes) {
    if (change.state === 'untracked' && pairedNewPaths.has(change.path)) continue;
    const rename = change.state === 'unstaged' ? renameByOldPath.get(change.path) : undefined;
    changes.push(rename !== undefined && change.changeType === 'removed' ? rename : change);
  }
  return { ...status, changes };
}

/** The porcelain record prefix of an ignored path. */
const IGNORED_RECORD_PREFIX = '! ';

/**
 * Parses `git status --porcelain=v2 -z --no-renames --ignored=traditional --untracked-files=normal`
 * output into the port's ignored listing, keeping at most `limit` paths but counting them all.
 * Only `!` records are read; the untracked (`?`) and tracked records the same read reports are
 * skipped. `traditional` mode reports a directory holding nothing but ignored files as ONE `dir/`
 * record — whether a pattern names the directory (`node_modules/`) or only its files (`*.log`) — so
 * a dependency tree or a build folder is one entry, and the cap only bites on a folder that mixes
 * very many individually ignored files with project content. `--no-renames` keeps every record a
 * single NUL-terminated field.
 *
 * @param stdout - The raw NUL-terminated `git status` output.
 * @param limit - The most paths to keep.
 * @returns The ignored paths (at most `limit`), whether any were cut off, and how many there are.
 */
export function parseIgnoredStatus(stdout: string, limit: number): GitIgnoredListing {
  const all = stdout
    .split('\0')
    .filter((record) => record.startsWith(IGNORED_RECORD_PREFIX))
    .map((record) => record.slice(IGNORED_RECORD_PREFIX.length));
  return { paths: all.slice(0, limit), truncated: all.length > limit, totalCount: all.length };
}

/** The namespace a remote's branches live under in `ls-remote` output. */
const BRANCH_REF_PREFIX = 'refs/heads/';

/** The marker `ls-remote --symref` puts before a symbolic ref's target. */
const SYMREF_MARKER = 'ref: ';

/**
 * Parses `git ls-remote --symref <url> HEAD refs/heads/*` output into the remote's branches and
 * default branch. The default comes from the `ref: refs/heads/<name>\tHEAD` symref line (present
 * even for an empty remote whose host advertises an unborn `HEAD`); branches are every
 * `<sha>\trefs/heads/<name>` line, deduplicated and sorted. Everything else — tags, peeled entries,
 * host-specific refs, other symrefs — is ignored, so a host advertising extra refs never turns them
 * into branch choices.
 *
 * @param stdout - The raw `ls-remote` output.
 * @returns The remote's branch names and default branch (null when no `HEAD` symref names a branch).
 */
export function parseLsRemoteBranches(stdout: string): GitRemoteBranchListing {
  let defaultBranch: string | null = null;
  const branches = new Set<string>();
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    const tabIndex = line.indexOf('\t');
    if (tabIndex === -1) continue;
    const left = line.slice(0, tabIndex);
    const reference = line.slice(tabIndex + 1);
    if (left.startsWith(SYMREF_MARKER)) {
      const target = left.slice(SYMREF_MARKER.length);
      if (reference === 'HEAD' && target.startsWith(BRANCH_REF_PREFIX)) {
        defaultBranch = target.slice(BRANCH_REF_PREFIX.length);
      }
      continue;
    }
    if (reference.startsWith(BRANCH_REF_PREFIX)) {
      branches.add(reference.slice(BRANCH_REF_PREFIX.length));
    }
  }
  return { defaultBranch, branches: [...branches].toSorted() };
}
