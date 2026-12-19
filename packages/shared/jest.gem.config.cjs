/**
 * The tests that compare the generated theme catalogue with the vendored gem itself, which only exists
 * once the wasm engine was built (`pnpm wasm`). `scripts/ci/artifacts.sh` runs them, beside the other
 * checks of that gem. Without it they fail.
 *
 * @type {import('jest').Config}
 */
const { coverageThreshold: _coverageThreshold, testPathIgnorePatterns: _unitOnly, ...shared } = require('./jest.config.cjs');

module.exports = { ...shared, testMatch: ['**/tests/**/*.gem.test.ts'] };
