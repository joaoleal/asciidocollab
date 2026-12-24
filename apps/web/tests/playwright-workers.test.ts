import { suiteWorkerCount } from '../playwright-workers';

const GIB = 1024 ** 3;
const AMPLE = 32 * GIB;

describe('suiteWorkerCount', () => {
  it.each([
    [1, 1],
    [2, 1],
    [4, 2],
    [5, 3],
    [8, 3],
    [24, 3],
  ])('gives %i cores %i workers: the stack keeps two, and the collab server takes three at most', (cores, workers) => {
    expect(suiteWorkerCount({ cores, freeBytes: AMPLE })).toBe(workers);
  });

  it.each([
    [5, 3],
    [4, 2],
    [3, 1],
    [1, 1],
  ])('gives %i GiB of free memory %i workers on a machine with cores to spare', (gibibytes, workers) => {
    expect(suiteWorkerCount({ cores: 24, freeBytes: gibibytes * GIB })).toBe(workers);
  });

  it('takes an explicit count over the core count', () => {
    expect(suiteWorkerCount({ cores: 4, freeBytes: AMPLE, requested: '6' })).toBe(6);
  });

  it.each(['', 'two', '0', '-1', '1.5'])('ignores a requested count of %p', (requested) => {
    expect(suiteWorkerCount({ cores: 4, freeBytes: AMPLE, requested })).toBe(2);
  });
});
