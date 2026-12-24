/** Memory this process can still use, in bytes. */
export function availableBytes(): number;
/** Memory left under the tightest control group around this process; Infinity when none sets a limit. */
export function controlGroupFreeBytes(root?: string, membership?: string): number;
/** Memory macOS can hand out, from what its `vm_stat` prints. */
export function macAvailableBytes(vmStat: string): number;
