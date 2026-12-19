import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const execFile = promisify(execFileCallback);

/** One `git` invocation's view of the askpass helper it was handed. */
export interface RecordedAskpass {
  /** The `GIT_ASKPASS` path the invocation received, or an empty string when none was set. */
  readonly path: string;
  /** Whether a regular file existed at that path while the invocation was running. */
  readonly existedDuringCall: boolean;
}

/**
 * Test-only helper: temporarily prepends a `git` shim to `PATH` that records, for every
 * invocation, the exact `GIT_ASKPASS` path the process was handed and whether that helper existed
 * at that moment, before delegating to the real `git` binary. Identifying the helper by the path
 * the child actually received — rather than by scanning a temp directory for a name prefix —
 * keeps a leak assertion independent of where `os.tmpdir()` points and of whatever other
 * processes create there concurrently.
 *
 * @param run - Callback given a function that reads back every recorded invocation (in call
 *   order) once the callback resolves.
 * @returns Whatever `run` resolves to.
 */
export async function withAskpassRecordingGit<T>(
  run: (getRecorded: () => Promise<RecordedAskpass[]>) => Promise<T>,
): Promise<T> {
  const { stdout: realGitPath } = await execFile('sh', ['-c', 'command -v git']);
  const shimDirectory = await mkdtemp(path.join(tmpdir(), 'git-worker-askpass-shim-'));
  const logFile = path.join(shimDirectory, 'askpass.log');
  const shimPath = path.join(shimDirectory, 'git');

  const shimScript = [
    '#!/bin/sh',
    'if [ -n "$GIT_ASKPASS" ] && [ -f "$GIT_ASKPASS" ]; then present=1; else present=0; fi',
    String.raw`printf '%s\t%s\n' "$present" "$GIT_ASKPASS" >> "${logFile}"`,
    `exec "${realGitPath.trim()}" "$@"`,
    '',
  ].join('\n');
  await writeFile(shimPath, shimScript, { mode: 0o700 });

  const originalPath = process.env.PATH;
  process.env.PATH = `${shimDirectory}:${originalPath ?? ''}`;

  try {
    return await run(async () => {
      const content = await readFile(logFile, 'utf8').catch(() => '');
      return content
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => {
          const separator = line.indexOf('\t');
          return { existedDuringCall: line.slice(0, separator) === '1', path: line.slice(separator + 1) };
        });
    });
  } finally {
    process.env.PATH = originalPath;
    await rm(shimDirectory, { recursive: true, force: true });
  }
}
