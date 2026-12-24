/** @type {import('jest').Config} */

const sharedTransform = {
  // Transform .js too (with allowJs) so the generated Lezer parser (`asciidoc-parser.js`,
  // ESM) and the modules that import it can load under the commonjs jest runtime.
  '^.+\\.(ts|tsx|js)$': ['ts-jest', {
    tsconfig: {
      jsx: 'react-jsx',
      module: 'commonjs',
      moduleResolution: 'node',
      esModuleInterop: true,
      resolveJsonModule: true,
      allowJs: true,
      rootDir: '.',
      ignoreDeprecations: '6.0',
      paths: {
        '@/*': ['./src/*'],
      },
    },
  }],
};

// The @dicebear/* packages ship as pure ESM `.js`, which the commonjs jest runtime cannot parse.
// Now that `@/components/avatar` is imported transitively by the review rail and the editor layout,
// their unit tests would fail to load it. Un-ignore the `@dicebear+*` pnpm dirs so ts-jest compiles
// them (the currently-installed @dicebear packages declare no runtime deps, so this covers the whole
// graph; if a future bump adds a non-@dicebear ESM dep, widen the negative lookahead). Suites that
// stub the avatar still `jest.mock('@dicebear/core')` per file, which overrides the real module.
const transformIgnorePatterns = ['/node_modules/\\.pnpm/(?!@dicebear\\+)'];

const sharedModuleNameMapper = {
  '^@/(.*)$': '<rootDir>/src/$1',
  // Resolve the shared AsciiDoc leaf packages from source so unit tests don't require a prior build.
  '^@asciidocollab/asciidoc-core$': '<rootDir>/../../packages/asciidoc-core/src/index.ts',
  '^@asciidocollab/asciidoc-pdf$': '<rootDir>/../../packages/asciidoc-pdf/src/index.ts',
  '\\.css$': '<rootDir>/tests/__mocks__/fileMock.cjs',
};

// Coverage measures application source only. Test infrastructure — Playwright
// e2e helpers and jest test helpers/mocks — is not application code and must
// not count toward (or against) the thresholds below. This is a project-level
// option, so it must live inside each project entry (not at the root).
const coveragePathIgnorePatterns = ['/node_modules/', '<rootDir>/e2e/', '<rootDir>/tests/'];

// `.stryker-tmp/sandbox-XXXX/` is a FULL copy of this package, tests included, left behind whenever a
// mutation run crashes or is interrupted. `testMatch` below is `**/tests/**`, which happily matches
// the copies: a single leftover sandbox took a verification run from 389 suites / 6257 tests to 1161
// suites / 18753 tests, and reported six failures that existed only in the stale copy. Silent
// triplication that fails on code nobody edited is a hard bug to read, so exclude it everywhere.
// (During a real Stryker run the sandbox IS the rootDir, so nothing here interferes with it.)
// The tests that put a limit on elapsed time need the machine to themselves. The gate sets this variable to
// leave them out of its parallel run, and then runs the files of that list alone (scripts/ci/unit.sh).
const timingTestPatterns =
  process.env.ASCIIDOCOLLAB_TIMING_TESTS === 'separate'
    ? require('../../scripts/ci/timing-tests.json').files['apps/web'].map((file) => `<rootDir>/${file.replaceAll('.', '\\.')}$`)
    : [];

const testPathIgnorePatterns = ['/node_modules/', '<rootDir>/.stryker-tmp/', ...timingTestPatterns];

// `testPathIgnorePatterns` alone is NOT enough, and the difference is easy to miss: it stops jest
// COLLECTING tests from the sandbox, but haste-map still SCANS it and finds a second copy of every
// manual mock, so every run prints `duplicate manual mock found: fileMock`. That warning is the
// visible half; the invisible half is that which copy wins is unspecified. `modulePathIgnorePatterns`
// removes the directory from the module map entirely, which is what actually settles it.
// `.next/standalone/apps/web/` is the same trap from a different direction: `next build` copies this
// package (package.json included) into the build output, so anyone who has run a production build
// locally gets a second haste entry for the SAME package name. It was invisible until the sandbox
// warning above stopped drowning it out. Both build dirs are excluded — nothing a test resolves
// should ever come from compiler output.
const modulePathIgnorePatterns = [
  '<rootDir>/.stryker-tmp/',
  '<rootDir>/.next/',
  '<rootDir>/.next-dev/',
];

// Enforce coverage over ALL application source (matching the monorepo convention
// where domain/api/shared set `collectCoverageFrom: src/**`). Without this, the
// global threshold below only measures files a test happens to import, so a brand-new
// module with no test would silently pass the gate. This list is EXCLUSION-based
// (`src/**` then `!…`) so any newly-added file is counted by default — an allow-list
// would silently miss new files in unlisted locations.
const collectCoverageFrom = [
  'src/**/*.{ts,tsx}',
  // The only exclusions are files that physically cannot be loaded as modules under the
  // jest runtime — Web/Shared Worker entry scripts (worker-global scope: `onconnect`,
  // `self`, no module exports) and the render-worker factory (`new Worker(new URL(...,
  // import.meta.url))`, which `import.meta` makes unloadable under the commonjs transform;
  // it exists precisely so consumers MOCK it). Everything else is unit-tested — including the
  // render-worker holder, whose lifetime policy is unit-tested against the mocked spawn factory.
  '!src/**/*.worker.ts',
  '!src/lib/spawn-render-worker.ts',
  '!src/lib/create-pdf-worker.ts',
  // Grammar-worker factory: `new Worker(new URL(…, import.meta.url))` again, unloadable under the
  // commonjs transform and existing precisely so consumers MOCK it. The engine behaviour it wires up
  // lives in `harper-engine-proxy.ts` (unit-tested against a fake worker) and in the worker entry
  // itself (excluded above with the other worker scripts, and verified in a real browser).
  '!src/lib/create-harper-worker.ts',
  // Ambient type declarations carry no runtime code — they are not loadable modules.
  '!src/**/*.d.ts',
];

const config = {
  collectCoverageFrom,
  // Jest keeps every finished suite's module context reachable, so a worker's heap only grows; run in
  // band, the ~560 suites pass the default 2 GB heap limit near the end of a coverage run and the process
  // dies out of memory. The worker is replaced once its heap passes this limit between suites. Jest
  // ignores the limit under --runInBand; use --maxWorkers=1 for a serial run.
  workerIdleMemoryLimit: '1GB',
  projects: [
    {
      displayName: 'node',
      testEnvironment: 'node',
      // Exclude `*.integration.test.ts`: those load the REAL self-hosted MathJax bundle, which
      // pollutes the shared worker's module/global state and collides with the unit suites that
      // VIRTUAL-mock the same `mathjax/*` bundle paths. They run in their own project (below) so the
      // two never share a worker.
      testMatch: ['**/tests/**/*.test.ts'],
      testPathIgnorePatterns: [...testPathIgnorePatterns, '\\.integration\\.test\\.ts$'],
      modulePathIgnorePatterns,
      transform: sharedTransform,
      transformIgnorePatterns,
      moduleNameMapper: sharedModuleNameMapper,
      // Also loaded for node-project tests so the editor `.test.ts` files that opt
      // into jsdom via a `/* @jest-environment jsdom */` pragma still get jest-dom
      // matchers + the matchMedia polyfill (harmless in a pure-node test).
      setupFilesAfterEnv: ['<rootDir>/tests/jest-setup.ts'],
      collectCoverageFrom,
      coveragePathIgnorePatterns,
    },
    {
      displayName: 'jsdom',
      testEnvironment: 'jsdom',
      testMatch: ['**/tests/**/*.test.tsx'],
      testPathIgnorePatterns,
      modulePathIgnorePatterns,
      transform: sharedTransform,
      transformIgnorePatterns,
      moduleNameMapper: sharedModuleNameMapper,
      setupFilesAfterEnv: ['<rootDir>/tests/jest-setup.ts'],
      collectCoverageFrom,
      coveragePathIgnorePatterns,
    },
    {
      // Suites that drive a REAL engine rather than a mock of one, kept in their own project so
      // whatever globals that engine installs never leak into the unit suites.
      //
      // Each such suite picks its own environment with a `@jest-environment` docblock, because what
      // they need genuinely differs: the MathJax suite builds the engine from `@mathjax/src` modules
      // and runs under `node`, the grammar/collab one needs `jsdom`. Both currently override the
      // default below, which is kept only as the fallback for a suite that states no preference.
      displayName: 'integration',
      testEnvironment: 'jsdom',
      testMatch: ['**/tests/**/*.integration.test.ts'],
      testPathIgnorePatterns,
      modulePathIgnorePatterns,
      transform: sharedTransform,
      transformIgnorePatterns,
      moduleNameMapper: sharedModuleNameMapper,
      setupFilesAfterEnv: ['<rootDir>/tests/jest-setup.ts'],
      collectCoverageFrom,
      coveragePathIgnorePatterns,
    },
  ],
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
