import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * The local development git remote (`scripts/dev-git-remote.mjs`) and a "teammate" who works on it
 * with the plain git CLI — standing in for a collaborator pushing from their own machine, so the
 * demos can show the app reacting to remote changes without a second account.
 */

const PORT = process.env.ASCIIDOCOLLAB_DEV_GIT_REMOTE_PORT ?? '4020';

/** Token the local remote accepts (any username). */
export const DEV_REMOTE_TOKEN = process.env.ASCIIDOCOLLAB_DEV_GIT_REMOTE_TOKEN ?? 'dev-git-token';

/**
 * @param name - Repository name without `.git`.
 * @returns The URL the app is given for that repository on the local remote.
 */
export function localRemoteUrl(name: string): string {
  return `http://127.0.0.1:${PORT}/${name}.git`;
}

/** @returns A repository name unique to this run, so each demo starts from a fresh remote. */
export function freshRepoName(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}`;
}

function authedUrl(name: string): string {
  return `http://teammate:${DEV_REMOTE_TOKEN}@127.0.0.1:${PORT}/${name}.git`;
}

/** Who a commit is by. */
export interface Author {
  readonly name: string;
  readonly email: string;
}

const RITA: Author = { name: 'Rita Teammate', email: 'rita@example.com' };

function git(cwd: string, gitArguments: readonly string[], author = RITA): string {
  return execFileSync('git', ['-c', 'credential.helper=', '-c', 'commit.gpgsign=false', ...gitArguments], {
    cwd,
    env: {
      ...process.env,
      // Never ask for a credential: an empty GIT_ASKPASS stops git falling back to a desktop
      // SSH_ASKPASS dialog, and terminal prompts are off. A refused push fails instead.
      GIT_ASKPASS: '',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: author.name,
      GIT_AUTHOR_EMAIL: author.email,
      GIT_COMMITTER_NAME: author.name,
      GIT_COMMITTER_EMAIL: author.email,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).toString();
}

/** Reads and writes the files of the working copy a push is made from. */
interface WorkingCopy {
  read: (file: string) => string;
  write: (file: string, content: string) => void;
  remove: (file: string) => void;
  move: (from: string, to: string) => void;
}

/**
 * Clones the repository at `remoteUrl` on `branch`, lets `edit` change files in the working copy, then
 * commits and pushes as the teammate.
 *
 * @param remoteUrl - The repository's URL, with the credentials in it.
 * @param branch - Branch to change.
 * @param message - Commit message.
 * @param edit - Receives the working copy; reads/writes files there.
 * @param author - Who the commit is by; the teammate by default.
 */
export function pushChangesTo(remoteUrl: string, branch: string, message: string, edit: (files: WorkingCopy) => void, author = RITA): void {
  const work = mkdtempSync(path.join(tmpdir(), 'adc-teammate-'));
  try {
    git(work, ['clone', '--quiet', '--branch', branch, remoteUrl, 'repo']);
    const root = path.join(work, 'repo');
    edit({
      read: (file) => readFileSync(path.join(root, file), 'utf8'),
      write: (file, content) => {
        mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        writeFileSync(path.join(root, file), content);
      },
      remove: (file) => rmSync(path.join(root, file)),
      move: (from, to) => renameSync(path.join(root, from), path.join(root, to)),
    });
    git(root, ['add', '-A']);
    git(root, ['commit', '--quiet', '-m', message], author);
    git(root, ['push', '--quiet', 'origin', branch]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * {@link pushChangesTo}, for a repository on the local remote.
 *
 * @param repo - Repository name on the local remote.
 * @param branch - Branch to change.
 * @param message - Commit message.
 * @param edit - Receives the working copy; reads/writes files there.
 */
export function teammatePushes(repo: string, branch: string, message: string, edit: (files: WorkingCopy) => void): void {
  pushChangesTo(authedUrl(repo), branch, message, edit);
}

/**
 * Creates branches on the repository at `remoteUrl`, each starting at `from`'s tip, as the teammate. A
 * branch that already exists is left alone, so re-running a demo never fails on it.
 *
 * @param remoteUrl - The repository's URL, with the credentials in it.
 * @param from - The existing branch the new ones start from.
 * @param names - Branch names to create.
 */
export function createBranchesOn(remoteUrl: string, from: string, names: readonly string[]): void {
  const work = mkdtempSync(path.join(tmpdir(), 'adc-teammate-'));
  try {
    git(work, ['clone', '--quiet', '--branch', from, remoteUrl, 'repo']);
    const root = path.join(work, 'repo');
    const existing = git(root, ['ls-remote', '--heads', 'origin']);
    for (const name of names) {
      if (existing.includes(`refs/heads/${name}\n`)) continue;
      git(root, ['push', '--quiet', 'origin', `HEAD:refs/heads/${name}`]);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * {@link createBranchesOn}, for a repository on the local remote.
 *
 * @param repo - Repository name on the local remote.
 * @param from - The existing branch the new ones start from.
 * @param names - Branch names to create.
 */
export function teammateCreatesBranches(repo: string, from: string, names: readonly string[]): void {
  createBranchesOn(authedUrl(repo), from, names);
}

const HISTORY_AUTHORS: ReadonlyArray<readonly [string, string]> = [
  ['Rita Teammate', 'rita@example.com'],
  ['Omar Reviewer', 'omar@example.com'],
  ['Lena Writer', 'lena@example.com'],
  ['Admin User', 'admin@example.com'],
];

const HISTORY_TOPICS = ['typo', 'wording', 'example', 'link', 'table', 'heading', 'note', 'diagram'];

/**
 * Publishes a fresh repository with `count` commits on `main` — a long, multi-author history built
 * in one `git fast-import` stream, so even thousands of commits take a second or two.
 *
 * @param repo - Repository name on the local remote (created by the push).
 * @param count - How many commits to generate.
 */
export function publishLongHistory(repo: string, count: number): void {
  const work = mkdtempSync(path.join(tmpdir(), 'adc-history-'));
  try {
    git(work, ['init', '--quiet', '--initial-branch=main', 'repo']);
    const root = path.join(work, 'repo');
    const start = Math.floor(Date.now() / 1000) - count * 3600;
    const chunks: string[] = [];
    for (let index = 1; index <= count; index += 1) {
      const [name, email] = HISTORY_AUTHORS[index % HISTORY_AUTHORS.length];
      const topic = HISTORY_TOPICS[index % HISTORY_TOPICS.length];
      const message = `Fix ${topic} in chapter ${(index % 40) + 1} (change ${index})\n`;
      const content =
        `= Release Handbook\n\n== Chapter ${(index % 40) + 1}\n\nRevision ${index}: ${topic} updated.\n`;
      const when = `${start + index * 3600} +0000`;
      chunks.push(
        'commit refs/heads/main\n',
        `mark :${index}\n`,
        `author ${name} <${email}> ${when}\n`,
        `committer ${name} <${email}> ${when}\n`,
        `data ${Buffer.byteLength(message)}\n${message}`,
        index === 1 ? '' : `from :${index - 1}\n`,
        `M 100644 inline handbook.adoc\ndata ${Buffer.byteLength(content)}\n${content}\n`,
      );
    }
    execFileSync('git', ['fast-import', '--quiet'], { cwd: root, input: chunks.join('') });
    git(root, ['push', '--quiet', authedUrl(repo), 'main']);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Publishes a fresh repository whose single commit on `main` holds exactly `files`.
 *
 * @param repo - Repository name on the local remote (created by the push).
 * @param files - Project-relative path → file content.
 */
export function publishFiles(repo: string, files: Readonly<Record<string, string>>): void {
  publishFilesTo(authedUrl(repo), files);
}

/**
 * Pushes one commit holding `files` to the `main` branch of an empty repository anywhere.
 *
 * @param remoteUrl - The repository's URL, with the credentials in it.
 * @param files - Every file, by path.
 */
export function publishFilesTo(remoteUrl: string, files: Readonly<Record<string, string>>): void {
  const work = mkdtempSync(path.join(tmpdir(), 'adc-files-'));
  try {
    git(work, ['init', '--quiet', '--initial-branch=main', 'repo']);
    const root = path.join(work, 'repo');
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), content);
    }
    git(root, ['add', '-A']);
    git(root, ['commit', '--quiet', '-m', 'Initial structure']);
    git(root, ['push', '--quiet', remoteUrl, 'main']);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
