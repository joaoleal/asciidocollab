import { defineConfig, devices } from '@playwright/test';

/**
 * Browser checks of the production images. `scripts/ci/docker.sh` starts the stack they form and runs
 * this with `PRODUCTION_STACK_HOST`, the domain the stack was set up for, and `PRODUCTION_STACK_ADDRESS`,
 * the address and port on this machine where its edge proxy listens. The browser connects there for the
 * domain, whose certificate is self-signed.
 */
export default defineConfig({
  testDir: './e2e/production-images',
  timeout: 300_000,
  // Under the budget of the CI job, so that Playwright stops itself and leaves a report.
  globalTimeout: 10 * 60 * 1000,
  workers: 1,
  failOnFlakyTests: true,
  reporter: process.env.CI ? [['line'], ['html', { open: 'never' }]] : [['line']],
  use: {
    ...devices['Desktop Chrome'],
    baseURL: `https://${process.env.PRODUCTION_STACK_HOST}`,
    ignoreHTTPSErrors: true,
    launchOptions: {
      args: [`--host-resolver-rules=MAP ${process.env.PRODUCTION_STACK_HOST} ${process.env.PRODUCTION_STACK_ADDRESS}`],
    },
    trace: 'retain-on-failure',
  },
});
