/**
 * The tests that run the built wasm engine (`pnpm wasm`, gitignored, 15-25 minutes), which also need
 * poppler. They are apart from the unit tests so that those can run before the engine exists;
 * `scripts/ci/pdf-parity.sh` runs them where it does. Without the engine they fail.
 *
 * @type {import('jest').Config}
 */
const { coverageThreshold: _coverageThreshold, testPathIgnorePatterns: _unitOnly, ...shared } = require('./jest.config.cjs');

module.exports = { ...shared, testMatch: ['**/tests/integration/**/*.test.ts'] };
