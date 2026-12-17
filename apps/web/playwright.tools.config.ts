import { defineConfig, devices } from '@playwright/test';
import { toolPattern } from './e2e/helpers/tools';

/**
 * Tools that borrow Playwright for a browser or a render but check nothing: they take measurements,
 * write reference files or empty a stack. They are no part of any test suite, so none of them is ever
 * reported as a skipped test, and each runs only when asked for by name, through its `tool:*` script in
 * package.json. Without a known name in E2E_TOOL the run fails and no tool starts.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: toolPattern(process.env.E2E_TOOL),
  timeout: 600_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['line']],
  use: { ...devices['Desktop Chrome'], baseURL: process.env.NEXT_PUBLIC_WEB_URL ?? 'http://localhost:3000' },
});
