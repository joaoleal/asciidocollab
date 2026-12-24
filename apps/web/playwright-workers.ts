/**
 * Cores the isolated stack keeps busy while the suite runs: Postgres, the API, the collab server, the
 * web server and the git worker.
 */
const STACK_CORES = 2;

/**
 * The most workers the single test collaboration server keeps in sync budget; four let the
 * post-navigation re-sync lag past the specs' waits.
 */
const MAX_WORKERS = 3;

const GIB = 1024 ** 3;

/** Memory one worker's browsers take, two of them in the specs that edit as two people. */
const WORKER_BYTES = GIB;

/** Memory left for the stack to grow into while the suite runs. */
const RESERVED_BYTES = 2 * GIB;

/** What the worker count depends on. */
export interface WorkerCountInputs {
  /** Logical cores of the machine the suite runs on. */
  cores: number;
  /** Memory free when the suite starts, in bytes, with the stack already up. */
  freeBytes: number;
  /** A count asked for explicitly, as the `PLAYWRIGHT_WORKERS` variable gives it. */
  requested?: string;
}

/**
 * Chooses how many Playwright workers the e2e suite runs on this machine. Every worker drives a
 * browser, often two, on the same machine as the whole stack, so on a small CI runner three workers
 * starved the editors until typing took ten to twenty times longer than on a desktop and specs ran
 * out of time. One worker per core the stack leaves free, as far as the free memory goes, at most three.
 *
 * @param inputs - The machine's cores and free memory, and any count asked for explicitly.
 * @returns The explicit count when it is a positive integer; otherwise the count the machine allows.
 */
export function suiteWorkerCount({ cores, freeBytes, requested }: WorkerCountInputs): number {
  if (requested !== undefined && /^[1-9]\d*$/.test(requested)) return Number(requested);
  const byMemory = Math.floor((freeBytes - RESERVED_BYTES) / WORKER_BYTES);
  return Math.max(1, Math.min(MAX_WORKERS, cores - STACK_CORES, byMemory));
}
