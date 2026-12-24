// Memory this process can still use: what the machine has left, held to the limits of the control groups
// around it (a container, a `systemd-run -p MemoryMax=…` scope). CommonJS, because Playwright's configuration reads it as well as
// the gate's scripts.
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { freemem } = require('node:os');
const path = require('node:path');

/**
 * A control-group file as a number; undefined when it is missing or says `max`.
 *
 * @param {string} file
 * @returns {number | undefined}
 */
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
 *
 * @param {string} [root]
 * @param {string} [membership]
 * @returns {number}
 */
function controlGroupFreeBytes(root = '/sys/fs/cgroup', membership = '/proc/self/cgroup') {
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

/**
 * Memory macOS can hand out, from what its `vm_stat` prints: the free pages and the ones it reclaims on
 * demand. `freemem()` counts only the first there, and macOS keeps very few pages free.
 *
 * @param {string} vmStat
 * @returns {number}
 */
function macAvailableBytes(vmStat) {
  const pageBytes = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1] ?? 0);
  const pages = ['free', 'inactive', 'speculative', 'purgeable'].reduce(
    (sum, kind) => sum + Number(new RegExp(`^Pages ${kind}:\\s+(\\d+)\\.`, 'm').exec(vmStat)?.[1] ?? 0),
    0,
  );
  return pages * pageBytes;
}

/**
 * Memory this process can still use, in bytes.
 *
 * @returns {number}
 */
function availableBytes() {
  // On Linux `freemem()` is the kernel's own estimate, cached files included.
  if (process.platform !== 'darwin') return Math.min(freemem(), controlGroupFreeBytes());
  return Math.max(freemem(), macAvailableBytes(execFileSync('vm_stat', { encoding: 'utf8' })));
}

module.exports = { availableBytes, controlGroupFreeBytes, macAvailableBytes };
