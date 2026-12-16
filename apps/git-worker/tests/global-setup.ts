import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Read back by tests/global-teardown.ts under the same names. Jest loads global hook files as plain
// CommonJS without the moduleNameMapper, so the two cannot share these through a `.js` import.

/** Environment variable carrying the per-run temp root from global setup to global teardown. */
const TEST_RUN_TEMP_ROOT_ENV = 'ASCIIDOCOLLAB_GIT_WORKER_TEST_RUN_TEMP_ROOT';

/** Environment variable carrying the `TMPDIR` value the run started with, restored at teardown. */
const ORIGINAL_TMPDIR_ENV = 'ASCIIDOCOLLAB_GIT_WORKER_TEST_ORIGINAL_TMPDIR';

/**
 * Runs once in jest's parent process, before any worker starts, so what it sets in `process.env`
 * is inherited by every worker and by every `git` child process a test spawns. (Setting it from a
 * `setupFilesAfterEnv` file does not work: that runs inside the test sandbox, whose `process.env`
 * is a copy that spawned children never see.)
 *
 * Test fixtures build repositories with plain `git`, not `runGitCommand` (which already isolates
 * itself from the user's global config), so a developer's global `commit.gpgsign=true` would make
 * every fixture commit block on a pinentry passphrase prompt until the test times out. Signing is
 * turned off here, appended to any `GIT_CONFIG_*` entries already present.
 *
 * It also points `TMPDIR` at a fresh per-run directory, so every `os.tmpdir()` call — test
 * fixtures, the production code under test (askpass helpers, scratch clones, scratch indexes) and
 * `git` itself — lands inside it. `tests/global-teardown.ts` then fails the run if anything is
 * left there; other runs sharing the machine's temp directory never affect that check.
 */
export default function globalSetup(): void {
  const existingConfigCount = Number.parseInt(process.env.GIT_CONFIG_COUNT ?? '0', 10) || 0;
  const signingOverrides: ReadonlyArray<readonly [string, string]> = [
    ['commit.gpgsign', 'false'],
    ['tag.gpgsign', 'false'],
  ];
  for (const [offset, [key, value]] of signingOverrides.entries()) {
    process.env[`GIT_CONFIG_KEY_${existingConfigCount + offset}`] = key;
    process.env[`GIT_CONFIG_VALUE_${existingConfigCount + offset}`] = value;
  }
  process.env.GIT_CONFIG_COUNT = String(existingConfigCount + signingOverrides.length);

  const runRoot = mkdtempSync(path.join(tmpdir(), 'git-worker-test-run-'));
  process.env[ORIGINAL_TMPDIR_ENV] = process.env.TMPDIR ?? '';
  process.env[TEST_RUN_TEMP_ROOT_ENV] = runRoot;
  process.env.TMPDIR = runRoot;
}
