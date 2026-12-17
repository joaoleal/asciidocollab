import { spawn, type ChildProcess } from 'node:child_process';

/** How long a process that was told to end gets before it is killed. */
const GRACE_PERIOD_MS = 5000;

/** How often a running process is checked for a reason to stop it. */
const STOP_CHECK_INTERVAL_MS = 1000;

/** What bounds a {@link runProcess} call. */
export interface ProcessLimits {
  /** The directory to run in. */
  readonly cwd: string;
  /** The child's complete environment. */
  readonly environment: NodeJS.ProcessEnv;
  /** After how long the process is ended, in milliseconds. */
  readonly timeoutMs: number;
  /** How much the process may print on either stream before it is ended. */
  readonly maxOutputBytes: number;
  /** Looked at regularly while the process runs; answering true ends it. */
  readonly shouldStop?: () => boolean;
}

/** How a process ended and what it printed. */
export interface FinishedProcess {
  /** Its exit code, or null when it was ended or could not be started. */
  readonly exitCode: number | null;
  /** Whether it was ended because it took too long. */
  readonly timedOut: boolean;
  /** Whether it was ended because {@link ProcessLimits.shouldStop} asked for it. */
  readonly stopped: boolean;
  /** What it printed to its standard output. */
  readonly stdout: Buffer;
  /** What it printed to its standard error. */
  readonly stderr: Buffer;
}

/** Sends a signal to a process and everything it started. */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // Every process of the group has ended already.
  }
}

/**
 * Runs a program to its end. It gets a process group of its own, so that ending it also ends what it
 * started: git leaves the actual transfer to helpers (git-lfs inside a push hook, say), which would
 * otherwise go on without it.
 *
 * @param program - The program to run, looked up in the environment's `PATH`.
 * @param arguments_ - Its arguments; never interpreted by a shell.
 * @param limits - Where it runs and what bounds it.
 * @returns How it ended. A program that can not be started ends without an exit code.
 */
export function runProcess(program: string, arguments_: readonly string[], limits: ProcessLimits): Promise<FinishedProcess> {
  return new Promise((resolve) => {
    const chunks: Record<'stdout' | 'stderr', Buffer[]> = { stdout: [], stderr: [] };
    let timedOut = false;
    let stopped = false;
    let ended = false;
    let settled = false;
    let killTimer: NodeJS.Timeout | undefined;

    const child = spawn(program, arguments_, {
      cwd: limits.cwd,
      env: limits.environment,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const end = (): void => {
      if (ended) return;
      ended = true;
      signalGroup(child, 'SIGTERM');
      killTimer = setTimeout(() => signalGroup(child, 'SIGKILL'), GRACE_PERIOD_MS);
    };
    const timeoutTimer = setTimeout(() => {
      timedOut = !ended;
      end();
    }, limits.timeoutMs);
    const { shouldStop } = limits;
    const stopTimer =
      shouldStop &&
      setInterval(() => {
        if (ended || !shouldStop()) return;
        stopped = true;
        end();
      }, STOP_CHECK_INTERVAL_MS);

    const collect = (stream: NodeJS.ReadableStream, into: Buffer[]): void => {
      let bytes = 0;
      stream.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > limits.maxOutputBytes) end();
        else into.push(chunk);
      });
    };
    collect(child.stdout, chunks.stdout);
    collect(child.stderr, chunks.stderr);

    const settle = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearInterval(stopTimer);
      clearTimeout(killTimer);
      resolve({
        exitCode: ended ? null : exitCode,
        timedOut,
        stopped,
        stdout: Buffer.concat(chunks.stdout),
        stderr: Buffer.concat(chunks.stderr),
      });
    };
    child.on('error', () => settle(null));
    child.on('close', (code) => settle(code));
  });
}
