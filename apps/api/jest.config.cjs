/** @type {import('jest').Config} */
const config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/tests/**/*.test.ts'],
  testTimeout: 120_000,
  // The `test` script runs jest with --experimental-vm-modules, which archiver 8 and the `cookie` package
  // that @fastify/cookie imports need: both are ESM-only, reached through dynamic imports. In that mode
  // jest keeps every finished suite's module context reachable, so a worker's heap only grows: about
  // 16 MB per suite that loads the routes, measured after a forced GC, against a flat heap without the
  // flag. A worker running ~100 suites passes the default 2 GB heap limit and crashes with "Jest worker
  // ran out of memory" in whichever suite comes next. Nothing in the suites holds the contexts, so
  // the worker is replaced once its heap passes this limit between suites. Jest ignores the limit under
  // --runInBand; use --maxWorkers=1 for a serial run.
  workerIdleMemoryLimit: '1GB',
  transform: {
    '^.+\\.ts$': ['ts-jest', {
      tsconfig: 'tsconfig.eslint.json',
    }],
  },
  collectCoverageFrom: ['src/**/*.ts', '!src/index.ts', '!src/di/**'],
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
