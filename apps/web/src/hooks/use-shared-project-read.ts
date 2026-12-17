'use client';

import { useCallback, useSyncExternalStore } from 'react';
import type { SharedProjectRead, SharedReadState } from '@/lib/shared-project-read';

/**
 * Follows shared project data for as long as the component is there.
 *
 * @param shared - The data, read once for all components that follow it.
 * @param projectId - The project, or the empty string for none.
 * @returns Where reading it stands.
 */
export function useSharedProjectRead<T>(shared: SharedProjectRead<T>, projectId: string): SharedReadState<T> {
  const subscribe = useCallback((listener: () => void) => shared.subscribe(projectId, listener), [shared, projectId]);
  const read = useCallback(() => shared.state(projectId), [shared, projectId]);
  return useSyncExternalStore(subscribe, read, read);
}
