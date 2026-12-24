import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = path.join(import.meta.dirname, '..', '..');
const { files, wholePackages } = JSON.parse(readFileSync(path.join(ROOT, 'scripts/ci/timing-tests.json'), 'utf8'));

/** An assertion that a measured stretch of time stays under a limit, in the forms the tests use. */
const ELAPSED_LIMIT =
  /expect\(\s*(?:(?:elapsed|took|duration)\w*|\w+At\s*-\s*\w+At|(?:performance|Date)\.now\(\)\s*-\s*\w+)\s*\)\s*\.toBeLess/;

test('every test that limits elapsed time is listed to run alone', () => {
  const measuring = globSync('{apps,packages}/*/tests/**/*.test.{ts,tsx}', { cwd: ROOT })
    .filter((file) => ELAPSED_LIMIT.test(readFileSync(path.join(ROOT, file), 'utf8')))
    .filter((file) => !wholePackages.some((name) => file.startsWith(`${name}/`)))
    .sort();
  const listed = Object.entries(files).flatMap(([name, tests]) => tests.map((file) => `${name}/${file}`)).sort();
  assert.deepEqual(listed, measuring);
});
