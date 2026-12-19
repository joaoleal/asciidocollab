import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Every fixture directory this test file created and has not removed yet, in creation order.
 * Module state is per test file: jest gives each file its own module registry, and
 * `tests/jest-setup.ts` imports this same module instance to drive the cleanup hooks.
 */
const created: string[] = [];

/**
 * Index into {@link created} where the running test's own directories begin, or `undefined`
 * outside a test (a `beforeAll`, a `describe` body), whose directories live until the file ends.
 */
let testScopeStart: number | undefined;

/**
 * Creates a fresh, uniquely named temporary directory for a test fixture and registers it for
 * removal. A directory created while a test (or its `beforeEach`) runs is removed right after that
 * test; one created in a `beforeAll` or a `describe` body is removed after the file's last test.
 * Removal happens whether the test passed or failed, so no fixture outlives the run.
 *
 * Under jest, `tmpdir()` resolves to the per-run root `tests/global-setup.ts` created, so a fixture
 * this helper misses still cannot escape the run's leak check.
 *
 * @param prefix - Name prefix that identifies the fixture's purpose (e.g. `git-worker-test-tree-`).
 * @returns The absolute path of the new, empty directory.
 */
export async function createTestTemporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  created.push(directory);
  return directory;
}

async function removeDirectories(directories: readonly string[]): Promise<void> {
  // `force` also covers git's read-only object files: unlinking depends on the parent directory's
  // permissions, never the file's own mode, and `force` swallows a directory a test already removed.
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
}

/**
 * Marks the start of a test: directories created from now until
 * {@link removeTestScopedTemporaryDirectories} belong to this test alone. Called from a root-level
 * `beforeEach`, which runs before any `beforeEach` a spec declares.
 */
export function beginTestTemporaryDirectoryScope(): void {
  testScopeStart = created.length;
}

/**
 * Removes every directory created since {@link beginTestTemporaryDirectoryScope}. Called from a
 * root-level `afterEach`, which runs after every `afterEach` a spec declares, so a spec's own
 * teardown can still read its fixtures.
 *
 * @returns Once the running test's directories are gone.
 */
export async function removeTestScopedTemporaryDirectories(): Promise<void> {
  const start = testScopeStart ?? created.length;
  testScopeStart = undefined;
  await removeDirectories(created.splice(start));
}

/**
 * Removes every directory still registered — the suite-level fixtures of `beforeAll` hooks and
 * `describe` bodies. Called from a root-level `afterAll`, after every hook a spec declares.
 *
 * @returns Once every directory this test file created is gone.
 */
export async function removeAllTestTemporaryDirectories(): Promise<void> {
  testScopeStart = undefined;
  await removeDirectories(created.splice(0));
}
