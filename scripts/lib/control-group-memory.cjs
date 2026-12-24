// Memory left under the control groups this process runs in: a container, or a
// `systemd-run -p MemoryMax=…` scope. CommonJS, because Playwright's configuration reads it as well as
// the gate's scripts.
const { readFileSync } = require('node:fs');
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

module.exports = { controlGroupFreeBytes };
