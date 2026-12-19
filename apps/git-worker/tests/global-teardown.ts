import { readdirSync, rmSync } from 'node:fs';

// Set by tests/global-setup.ts under the same names (see the note there on why they are not shared).
const TEST_RUN_TEMP_ROOT_ENV = 'ASCIIDOCOLLAB_GIT_WORKER_TEST_RUN_TEMP_ROOT';
const ORIGINAL_TMPDIR_ENV = 'ASCIIDOCOLLAB_GIT_WORKER_TEST_ORIGINAL_TMPDIR';

/**
 * Raised when the run left files behind in its per-run temp root, naming every leftover so the
 * leaking test or production path can be found.
 */
export class LeakedTemporaryFilesError extends Error {
  /**
   * @param leftovers - The entries found in the per-run temp root after every test file finished.
   */
  constructor(readonly leftovers: readonly string[]) {
    super(
      `The git-worker test run left ${leftovers.length} temporary entr${leftovers.length === 1 ? 'y' : 'ies'} behind; ` +
        'create fixtures with createTestTemporaryDirectory (tests/helpers/temporary-directory.ts) and remove ' +
        `production scratch directories in a finally:\n${leftovers.map((entry) => `  ${entry}`).join('\n')}`,
    );
    this.name = 'LeakedTemporaryFilesError';
  }
}

/**
 * Runs once in jest's parent process after every test file: removes the per-run temp root
 * `tests/global-setup.ts` created and fails the run, listing them, if any entries were still in it.
 * Only this run's own root is inspected, so concurrent runs sharing the temp directory never cause
 * a false failure. The root is removed either way, so a failing run does not leak either.
 *
 * @throws {LeakedTemporaryFilesError} When the run left anything in its temp root.
 */
export default function globalTeardown(): void {
  const runRoot = process.env[TEST_RUN_TEMP_ROOT_ENV];
  if (runRoot === undefined || runRoot === '') return;

  const leftovers = readdirSync(runRoot);
  rmSync(runRoot, { recursive: true, force: true });

  const originalTmpdir = process.env[ORIGINAL_TMPDIR_ENV];
  if (originalTmpdir === undefined || originalTmpdir === '') delete process.env.TMPDIR;
  else process.env.TMPDIR = originalTmpdir;
  delete process.env[ORIGINAL_TMPDIR_ENV];
  delete process.env[TEST_RUN_TEMP_ROOT_ENV];

  if (leftovers.length > 0) throw new LeakedTemporaryFilesError(leftovers);
}
