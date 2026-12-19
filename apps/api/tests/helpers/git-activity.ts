import type { GitOperationKind } from '@asciidocollab/domain';

/**
 * The two repositories a route that writes project files asks whether git is at work.
 *
 * @param kind - What git is doing in the project; left out for nothing.
 * @returns Stubs for the `repos` decoration: the operation, and announcements that only run the write.
 */
export function gitActivity(kind?: GitOperationKind) {
  return {
    gitOperation: { findActiveOperation: jest.fn().mockResolvedValue(kind === undefined ? null : { kind }) },
    contentWrites: { during: announcingNothing },
  };
}

/** Runs a write without telling anyone. */
export function announcingNothing<T>(_projectId: unknown, write: () => Promise<T>): Promise<T> {
  return write();
}
