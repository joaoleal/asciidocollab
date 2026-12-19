'use client';

/**
 * Reads whether the project is connected to a remote repository, and to which, before anything
 * reads the repository itself. The status, branch and file-status reads each answer 404 for a
 * project without a repository, and a browser logs every 404 in its console; this read answers such
 * a project with a plain `connected: false`, so those reads are made only for a connected project.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GitConnectionDto } from '@asciidocollab/shared';
import { getGitConnection } from '@/lib/api/git';

/**
 * Where the read stands: still `loading`; the project is `connected` or `not-connected`; or the read
 * `failed`, in which case nobody knows, and the repository reads are made anyway (each copes with a
 * project that turns out not to be connected, as it did before this read existed).
 */
export type GitConnectionState = 'loading' | 'connected' | 'not-connected' | 'failed';

/** The project's connection and whether its repository should be read. */
export interface UseGitConnection {
  /** Where the read stands. */
  state: GitConnectionState;
  /** The connection's provider, remote URL and branch, or null unless `state` is `connected`. */
  connection: Extract<GitConnectionDto, { connected: true }> | null;
  /**
   * Whether the repository's status, branches and file statuses should be read: once the project is
   * known to be connected, or when the read failed and nobody knows.
   */
  readRepository: boolean;
  /**
   * Reads the connection again — after connecting, disconnecting or re-attaching — and resolves
   * with what that read found, so a caller can decide whether to read the repository before this
   * hook's state reaches the next render.
   */
  refetch: () => Promise<GitConnectionState>;
}

/**
 * React hook reading the project's git connection once per project, and again on `refetch`.
 *
 * @param projectId - The project whose connection to read.
 * @returns The connection state and whether to read the repository.
 */
export function useGitConnection(projectId: string): UseGitConnection {
  const [state, setState] = useState<GitConnectionState>('loading');
  const [connection, setConnection] = useState<UseGitConnection['connection']>(null);
  // Only the latest-started read may write state: an older one answering late would be stale.
  const requestSeq = useRef(0);
  const mounted = useRef(true);

  const load = useCallback(async (): Promise<GitConnectionState> => {
    const seq = ++requestSeq.current;
    const isCurrent = () => mounted.current && seq === requestSeq.current;
    try {
      const result = await getGitConnection(projectId);
      const found: GitConnectionState = result.connected ? 'connected' : 'not-connected';
      if (isCurrent()) {
        setConnection(result.connected ? result : null);
        setState(found);
      }
      return found;
    } catch {
      if (isCurrent()) {
        setConnection(null);
        setState('failed');
      }
      return 'failed';
    }
  }, [projectId]);

  useEffect(() => {
    mounted.current = true;
    setState('loading');
    setConnection(null);
    void load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  return { state, connection, readRepository: state === 'connected' || state === 'failed', refetch: load };
}
