/** @type {import('jest').Config} */
const config = {
  testEnvironment: 'node',
  testMatch: ['**/tests/**/*.test.ts'],
  testTimeout: 120_000,
  // ESM mode: ts-jest emits ESM and jest loads it under --experimental-vm-modules (see test script).
  extensionsToTreatAsEsm: ['.ts'],
  // Source files use explicit .js specifiers (NodeNext); strip them so jest resolves the .ts source.
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  // Native ESM does not inject the `jest` global — expose it for all specs (see jest-setup.ts).
  setupFilesAfterEnv: ['<rootDir>/tests/jest-setup.ts'],
  // Turns off commit/tag signing for every git child process and gives the run a private TMPDIR
  // (see the file's own comment).
  globalSetup: '<rootDir>/tests/global-setup.ts',
  // Removes that run's private temp root and fails the run if any test or production path leaked
  // into it (see the file's own comment).
  globalTeardown: '<rootDir>/tests/global-teardown.ts',
  transform: {
    '^.+\\.ts$': ['ts-jest', {
      useESM: true,
      tsconfig: 'tsconfig.eslint.json',
    }],
  },
  // The composition root is dependency wiring — it constructs and connects concretions and is
  // exercised end-to-end by integration/e2e, not unit-tested for branch coverage. Excluded to match
  // the sibling convention (apps/collab excludes src/composition-root.ts; apps/api excludes src/di/**).
  // The two entry points only read the configuration and call what is tested elsewhere.
  collectCoverageFrom: ['src/**/*.ts', '!src/index.ts', '!src/release-worker.ts', '!src/composition-root.ts'],
  coverageThreshold: {
    global: {
      statements: 90,
      branches: 90,
      functions: 90,
      lines: 90,
    },
  },
};

module.exports = config;
