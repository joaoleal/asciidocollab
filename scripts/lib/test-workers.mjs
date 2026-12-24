// How many test workers this machine can run right now, and how to share them between suites that run
// at the same time.
//
// The count follows what is FREE, not what is installed: the cores nobody is using at this moment and
// the memory left, both held to the limits of the control groups this process runs in (a container, a
// `systemd-run -p MemoryMax=…` scope). So the same scripts use most of an idle desktop, stay out of the
// way of whatever else is running on it, and fall back to a couple of workers on a small CI runner.
//
//   node scripts/lib/test-workers.mjs                     → the count, e.g. `3`
//   node scripts/lib/test-workers.mjs api:5 web:3         → `together api=5 web=3`, or `in-turn api=3 web=3`
//
// TEST_WORKERS=<n> sets the total by hand.
import { readFileSync } from 'node:fs';
import { availableParallelism, cpus, freemem } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const GIB = 1024 ** 3;

/** Memory one worker needs: a Jest process between two replacements, and the database its suite starts. */
const WORKER_BYTES = 2 * GIB;

/** Memory left alone, for the Jest parent processes and the rest of the machine. */
const RESERVED_BYTES = 2 * GIB;

/** Suites run side by side only when each can have this many workers on average. */
const MIN_AVERAGE_WORKERS = 2;

/** How long the idle cores are measured for. */
const CPU_SAMPLE_MS = 500;

/**
 * Workers for the free cores and memory: one core is kept back, and there is always at least one worker.
 */
export function workersFor({ idleCores, freeBytes }) {
  const byCores = Math.floor(idleCores) - 1;
  const byMemory = Math.floor((freeBytes - RESERVED_BYTES) / WORKER_BYTES);
  return Math.max(1, Math.min(byCores, byMemory));
}

/**
 * Shares `total` workers between suites by weight. With too few to go round, the suites take turns and
 * each has them all.
 */
export function shareWorkers(total, suites) {
  if (suites.length < 2 || total < suites.length * MIN_AVERAGE_WORKERS) {
    return { together: false, shares: suites.map(({ name }) => ({ name, workers: total })) };
  }
  // One each, then every further worker to the suite with the least for its weight.
  const shares = suites.map(({ name, weight }) => ({ name, weight, workers: 1 }));
  for (let left = total - suites.length; left > 0; left -= 1) {
    const neediest = shares.reduce((a, b) => (b.workers / b.weight < a.workers / a.weight ? b : a));
    neediest.workers += 1;
  }
  return { together: true, shares: shares.map(({ name, workers }) => ({ name, workers })) };
}

/** A control-group file as a number; undefined when it is missing or says `max`. */
function readLimit(file) {
  try {
    const value = Number(readFileSync(file, 'utf8').trim());
    return Number.isFinite(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Memory left under the tightest control group around this process; Infinity when none sets a limit.
 * Cached file contents count as free, because the kernel drops them on demand.
 */
export function controlGroupFreeBytes(root = '/sys/fs/cgroup', membership = '/proc/self/cgroup') {
  let group;
  try {
    group = /^0::(\/.*)$/m.exec(readFileSync(membership, 'utf8'))?.[1];
  } catch {
    return Infinity;
  }
  if (group === undefined) return Infinity;
  let free = Infinity;
  for (let current = group; ; current = path.posix.dirname(current)) {
    const directory = path.join(root, current);
    const limit = readLimit(path.join(directory, 'memory.max'));
    const used = readLimit(path.join(directory, 'memory.current'));
    if (limit !== undefined && used !== undefined) {
      const stat = readFileSync(path.join(directory, 'memory.stat'), 'utf8');
      const cached = Number(/^inactive_file (\d+)$/m.exec(stat)?.[1] ?? 0);
      free = Math.min(free, limit - used + cached);
    }
    if (current === '/') return free;
  }
}

/** Cores idle over a short sample, never more than this process may use. */
async function idleCores() {
  const ticks = () => cpus().map(({ times }) => ({ idle: times.idle, all: Object.values(times).reduce((a, b) => a + b, 0) }));
  const before = ticks();
  await sleep(CPU_SAMPLE_MS);
  const idle = ticks().reduce((sum, core, index) => {
    const elapsed = core.all - (before[index]?.all ?? 0);
    return sum + (elapsed > 0 ? (core.idle - before[index].idle) / elapsed : 1);
  }, 0);
  // Rounded, so that the odd background tick does not cost a whole core.
  return Math.min(availableParallelism(), Math.round(idle));
}

async function main(suiteArguments) {
  const requested = process.env.TEST_WORKERS ?? '';
  const total = /^[1-9]\d*$/.test(requested)
    ? Number(requested)
    : workersFor({ idleCores: await idleCores(), freeBytes: Math.min(freemem(), controlGroupFreeBytes()) });
  if (suiteArguments.length === 0) {
    console.log(total);
    return;
  }
  const suites = suiteArguments.map((argument) => {
    const [, name, weight] = /^([a-z-]+):([1-9]\d*)$/.exec(argument) ?? [];
    if (name === undefined) throw new Error(`Expected <name>:<weight>, got "${argument}".`);
    return { name, weight: Number(weight) };
  });
  const { together, shares } = shareWorkers(total, suites);
  console.log([together ? 'together' : 'in-turn', ...shares.map(({ name, workers }) => `${name}=${workers}`)].join(' '));
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
