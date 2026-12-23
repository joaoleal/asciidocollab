import { suiteWorkerCount } from '../playwright-workers';

describe('suiteWorkerCount', () => {
  it.each([
    [1, 1],
    [2, 1],
    [4, 2],
    [5, 3],
    [8, 3],
    [24, 3],
  ])('gives %i cores %i workers: the stack keeps two, and the collab server takes three at most', (cores, workers) => {
    expect(suiteWorkerCount({ cores })).toBe(workers);
  });

  it('takes an explicit count over the core count', () => {
    expect(suiteWorkerCount({ cores: 4, requested: '6' })).toBe(6);
  });

  it.each(['', 'two', '0', '-1', '1.5'])('ignores a requested count of %p', (requested) => {
    expect(suiteWorkerCount({ cores: 4, requested })).toBe(2);
  });
});
