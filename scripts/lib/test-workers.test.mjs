import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { controlGroupFreeBytes, macAvailableBytes } from './machine-memory.cjs';
import { shareWorkers, workersFor } from './test-workers.mjs';

const GIB = 1024 ** 3;

test('the free cores set the count when memory is plentiful, one core kept back', () => {
  assert.equal(workersFor({ idleCores: 4, freeBytes: 14 * GIB }), 3);
  assert.equal(workersFor({ idleCores: 12, freeBytes: 64 * GIB }), 11);
});

test('the free memory sets the count when cores are plentiful', () => {
  assert.equal(workersFor({ idleCores: 24, freeBytes: 12 * GIB }), 5);
});

test('a busy or full machine still gets one worker', () => {
  assert.equal(workersFor({ idleCores: 0, freeBytes: 64 * GIB }), 1);
  assert.equal(workersFor({ idleCores: 24, freeBytes: 1 * GIB }), 1);
});

test('suites share the workers by weight, all of them and at least one each', () => {
  const { together, shares } = shareWorkers(8, [{ name: 'api', weight: 5 }, { name: 'web', weight: 2 }, { name: 'packages', weight: 1 }]);
  assert.equal(together, true);
  assert.deepEqual(shares, [{ name: 'api', workers: 5 }, { name: 'web', workers: 2 }, { name: 'packages', workers: 1 }]);
});

test('suites take turns, each with every worker, when there are too few to share', () => {
  assert.deepEqual(shareWorkers(3, [{ name: 'api', weight: 5 }, { name: 'web', weight: 2 }]), {
    together: false,
    shares: [{ name: 'api', workers: 3 }, { name: 'web', workers: 3 }],
  });
});

test('the tightest control group around the process bounds the memory, cached files counted as free', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'test-workers-'));
  t.after(() => rmSync(root, { recursive: true }));
  const group = (name, max, current, cached) => {
    mkdirSync(path.join(root, name), { recursive: true });
    writeFileSync(path.join(root, name, 'memory.max'), `${max}\n`);
    writeFileSync(path.join(root, name, 'memory.current'), `${current}\n`);
    writeFileSync(path.join(root, name, 'memory.stat'), `anon 1\ninactive_file ${cached}\n`);
  };
  group('outer', 10 * GIB, 6 * GIB, 1 * GIB);
  group('outer/inner', 'max', 2 * GIB, 0);
  const membership = path.join(root, 'membership');
  writeFileSync(membership, '0::/outer/inner\n');
  assert.equal(controlGroupFreeBytes(root, membership), 5 * GIB);
  writeFileSync(membership, '0::/elsewhere\n');
  assert.equal(controlGroupFreeBytes(root, membership), Infinity);
});

test('on macOS the pages it reclaims on demand count as available', () => {
  const vmStat = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                               10000.',
    'Pages active:                            500000.',
    'Pages inactive:                          200000.',
    'Pages speculative:                         5000.',
    'Pages wired down:                        150000.',
    'Pages purgeable:                           1000.',
  ].join('\n');
  assert.equal(macAvailableBytes(vmStat), 216_000 * 16_384);
});
