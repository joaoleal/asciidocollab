import { afterAll, afterEach, beforeEach, jest } from '@jest/globals';
import {
  beginTestTemporaryDirectoryScope,
  removeAllTestTemporaryDirectories,
  removeTestScopedTemporaryDirectories,
} from './helpers/temporary-directory.js';

// apps/git-worker is native ESM ("type": "module"). Jest injects describe/it/expect as globals in ESM
// but NOT the `jest` object, so specs using jest.fn()/jest.mock()/jest.useFakeTimers() would throw
// "jest is not defined". Expose it globally here (loaded via setupFilesAfterEnv) so the existing
// specs work without importing it in every file. ts-jest still hoists jest.mock() above imports.
(globalThis as typeof globalThis & { jest: typeof jest }).jest = jest;

// Root-level hooks, so they wrap every hook a spec declares: the scope opens before a spec's own
// `beforeEach` and closes after its own `afterEach`. Fixture directories made through
// `createTestTemporaryDirectory` are therefore removed after their test, or after the file for
// suite-level fixtures — pass or fail. `tests/global-teardown.ts` fails the run if any survive.
beforeEach(() => {
  beginTestTemporaryDirectoryScope();
});
afterEach(async () => {
  await removeTestScopedTemporaryDirectories();
});
afterAll(async () => {
  await removeAllTestTemporaryDirectories();
});
