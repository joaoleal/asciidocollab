import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import timingTests from './timing-tests.json';

const WEB_ROOT = path.join(__dirname, '..');

/** An assertion that a measured stretch of time stays under a limit, in either form the tests use. */
const ELAPSED_LIMIT = /expect\(\s*(?:elapsed\w*|(?:performance|Date)\.now\(\)\s*-\s*\w+)\s*\)\.toBeLessThan/;

describe('the tests that run on their own because they measure time', () => {
  it('lists every test file that puts a limit on elapsed time', () => {
    const measuring = readdirSync(path.join(WEB_ROOT, 'tests'), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.test\.tsx?$/.test(file))
      .map((file) => path.posix.join('tests', file.split(path.sep).join('/')))
      .filter((file) => ELAPSED_LIMIT.test(readFileSync(path.join(WEB_ROOT, file), 'utf8')))
      .toSorted();
    expect(timingTests).toEqual(measuring);
  });
});
