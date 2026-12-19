import { defineConfig, devices } from '@playwright/test';

/**
 * Feature-demo recordings — NOT tests and not part of any gate. Runs the narrated `*.demo.ts`
 * scripts under `e2e/demo/` against an already-running dev stack (`scripts/dev.sh`), one at a time,
 * recording each feature to its own video. `*.demo.ts` never matches the main config's spec pattern,
 * so these never run as part of the e2e suite.
 *
 * Record with `pnpm exec playwright test -c playwright.demo.config.ts` from `apps/web`, then run
 * `node apps/web/e2e/demo/build-demo-page.mjs` from the repository root to cut the waits and build
 * `.local/demo/git-sync/index.html`.
 */
export default defineConfig({
  testDir: './e2e/demo',
  testMatch: '**/*.demo.ts',
  outputDir: '../../.local/demo/git-sync/test-output',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 300_000,
  expect: { timeout: 20_000 },
  reporter: [['list']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: process.env.DEMO_BASE_URL ?? 'http://localhost:3000',
    viewport: { width: 1440, height: 900 },
    // Headless Chromium hides scrollbars by default, so a recording would show long lists without one.
    launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
