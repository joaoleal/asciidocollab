'use client';

import { useSyncExternalStore } from 'react';
import { ConnectedAgentsSection } from '@/components/agents/connected-agents-section';

/** Nothing to undo: {@link subscribe} registers no listener. */
function unsubscribe(): void {}

/** The origin never changes while the page is open, so there is nothing to subscribe to. */
function subscribe(): () => void {
  return unsubscribe;
}

/**
 * Mounts the Connected agents section with the address the browser reached the app at.
 *
 * The origin is only known in the browser, so the server renders nothing here and the section
 * appears once the page hydrates.
 */
export function ConnectedAgentsPanel() {
  const origin = useSyncExternalStore(subscribe, () => globalThis.location.origin, () => null);
  return origin === null ? null : <ConnectedAgentsSection origin={origin} />;
}
