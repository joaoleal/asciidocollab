import { defineConfig, devices } from '@playwright/test';

/**
 * Tools that borrow Playwright for a browser or a render but check nothing: they take measurements,
 * write reference files or empty a stack. They are no part of any test suite, so none of them is ever
 * reported as a skipped test, and each runs only when asked for by name, through its `tool:*` script in
 * package.json.
 */
const TOOLS = new Map([
  ['preview-baseline', '**/baseline/preview-baseline.tool.ts'],
  ['emit-references', '**/pdf-parity/emit-reference-inputs.tool.ts'],
  ['print-capture', '**/print-fidelity/demo-capture.tool.ts'],
  ['capture-previous-engine', '**/render-equivalence/capture-previous-engine.tool.ts'],
  // Irreversible: deletes every project of the stack NEXT_PUBLIC_API_URL points at (default :4000, the
  // development stack). Also refuses to run without RUN_DESTRUCTIVE_CLEANUP=1.
  ['delete-all-projects', '**/delete-all-projects.tool.ts'],
]);

const requested = process.env.E2E_TOOL ?? '';
const testMatch = TOOLS.get(requested);
if (testMatch === undefined) {
  throw new Error(`Set E2E_TOOL to one of: ${[...TOOLS.keys()].join(', ')} (got "${requested}").`);
}

export default defineConfig({
  testDir: './e2e',
  testMatch,
  timeout: 600_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['line']],
  use: { ...devices['Desktop Chrome'], baseURL: process.env.NEXT_PUBLIC_WEB_URL ?? 'http://localhost:3000' },
});
