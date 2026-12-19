'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { GitProvider, RemoteBranchListDto } from '@asciidocollab/shared';
import { listRemoteBranches, type ListRemoteBranchesInput } from '@/lib/api/git';
import { ApiError } from '@/lib/api/transport';
import { accountUsernameMissing, normalizedAccountUsername, remoteUrlProblem } from '@/lib/git/git-provider-descriptors';

/** How long typing must pause before the branches of a typed remote are looked up. */
export const REMOTE_BRANCH_LOOKUP_DEBOUNCE_MS = 600;

/**
 * A remote URL worth looking up: an `https://host/path` URL (or `http://` on this machine's own
 * loopback, for a local development server) or a scp-style `git@host:path`
 * reference, with a path after the host and none of the shell metacharacters the server refuses.
 * Deliberately stricter than "non-empty" so a half-typed URL does not fire lookups.
 */
const REMOTE_URL_SHAPE = /^(?:(?:https:\/\/[^/\s;|&`$]+|http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?)\/[^\s;|&`$]+|git@[^:\s;|&`$]+:[^\s;|&`$]+)$/;

/**
 * Reports whether a typed remote URL is complete enough to look up. Purely a trigger heuristic — the
 * server validates the URL itself and its egress policy decides whether it may be contacted.
 *
 * @param remoteUrl - The URL as typed, already trimmed.
 * @returns True when the URL has a scheme (or `git@`), a host, and a path.
 */
export function looksLikeRemoteUrl(remoteUrl: string): boolean {
  return REMOTE_URL_SHAPE.test(remoteUrl);
}

/**
 * Where a remote's branch lookup stands for the CURRENT URL and token: nothing to look up yet (or
 * waiting for typing to pause), in flight, answered, or refused — `error` is whatever the request
 * rejected with, for {@link describeRemoteLookupFailure} to word.
 */
export type RemoteBranchLookup =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'loaded'; defaultBranch: string | null; branches: string[] }
  | { status: 'failed'; error: unknown };

/**
 * Lookup refusals that say the typed URL, token, provider or account username cannot work: the host
 * rejected the token, the token cannot see the repository, there is no repository there, this server
 * may not contact the host, or the Data Center server the URL names was refused. Submitting the same
 * input would fail the same way.
 */
const INPUT_REFUSAL_CODES: ReadonlySet<string> = new Set([
  'authentication_failed',
  'remote_access_denied',
  'remote_repository_not_found',
  'remote_host_not_allowed',
  'remote_host_private_address',
  'remote_requires_https',
  'remote_url_has_credentials',
  'remote_address_not_permitted',
  'not_bitbucket_datacenter_server',
  'datacenter_servers_disabled',
]);

/**
 * Whether the branch lookup for the input now in a form holds back its submit button: only after it
 * refused that exact input (see {@link INPUT_REFUSAL_CODES}). A check still in flight never disables
 * the button — a click that lands then would be swallowed; the submit waits for the check instead
 * ({@link RemoteBranchLookupState.settle}) and stops only if it refuses. A
 * failure that says nothing about the input — the request never reached the server, the git service
 * is down, the lookup was rate-limited, the remote could not be reached — never holds it back, so a
 * passing outage cannot block a submit the server may well accept. Because a lookup only ever
 * describes the CURRENT input, editing any looked-up field releases the hold at once.
 *
 * @param lookup - The lookup state for the form's current input.
 * @returns True when the form's submit should stay disabled.
 */
export function remoteLookupBlocksSubmit(lookup: RemoteBranchLookup): boolean {
  if (lookup.status !== 'failed') return false;
  return lookup.error instanceof ApiError && INPUT_REFUSAL_CODES.has(lookup.error.code);
}

/** The form fields a lookup is made from, exactly as typed. */
export interface RemoteBranchLookupTarget {
  /** The remote URL as typed (trimmed before use). */
  remoteUrl: string;
  /** The access token as typed. */
  token: string;
  /**
   * The selected provider, which decides the username git signs in with; null while the user has yet
   * to pick one for a self-hosted server, when nothing is looked up.
   */
  provider: GitProvider | null;
  /** The selected token type, which decides whether the username is sent (and required). */
  tokenKind: string;
  /** The account-username field's value; sent only for a token type that signs in as its owner, and only when not blank. */
  accountUsername: string;
}

/** Optional callbacks for {@link useRemoteBranchLookup}. */
export interface RemoteBranchLookupOptions {
  /**
   * Called once per answered lookup, from the response itself rather than an effect — so a form
   * can pre-select the remote's default branch exactly when a fresh listing arrives.
   *
   * @param listing - The remote's default branch and branches.
   */
  onLoaded?: (listing: RemoteBranchListDto) => void;
}

/** What {@link useRemoteBranchLookup} hands back. */
export interface RemoteBranchLookupState {
  /** The lookup's state for the current URL and token; a stale answer is never reported. */
  lookup: RemoteBranchLookup;
  /** Starts the pending lookup now instead of after the pause (bound to a field's blur). */
  lookUpNow: () => void;
  /**
   * Starts the pending lookup now if it has not started, and resolves with its outcome once known —
   * so a submit pressed while the check runs waits for it rather than being disabled and lost.
   * Resolves `idle` when there is nothing to check or the input changed before the answer came.
   *
   * @returns The settled lookup for the input in the form when called.
   */
  settle: () => Promise<RemoteBranchLookup>;
}

const IDLE: RemoteBranchLookup = { status: 'idle' };

/** A settled or in-flight lookup, tagged with the input it was made for. */
interface TaggedLookup {
  key: string;
  lookup: RemoteBranchLookup;
}

/**
 * Lists a typed remote's branches once both the URL and the token look complete, waiting
 * {@link REMOTE_BRANCH_LOOKUP_DEBOUNCE_MS} after the last change (or until {@link
 * RemoteBranchLookupState.lookUpNow}). Every change to either input aborts the lookup in flight and
 * discards its answer, so the state always describes what is in the fields now. The lookup doubles
 * as an early credential check: a refused token comes back as a `failed` state.
 *
 * The token is held only in component memory and sent only in the request body; nothing here
 * persists or logs it.
 *
 * The provider, token type and account username are part of the input too: each changes who git
 * signs in as, so changing any of them looks the remote up again. Nothing is looked up while a
 * required username is blank or the URL cannot work for the provider (a Data Center URL with no
 * `/scm/` path, whose server cannot be read from it) — the form says why beside the field.
 *
 * @param target - The remote URL, token, provider, token type and account username as typed.
 * @param options - An optional callback for each answered lookup.
 * @returns The current lookup state and a way to start the pending lookup immediately.
 */
export function useRemoteBranchLookup(
  target: RemoteBranchLookupTarget,
  options: RemoteBranchLookupOptions = {},
): RemoteBranchLookupState {
  const { token, provider, tokenKind } = target;
  const trimmedUrl = target.remoteUrl.trim();
  const accountUsername =
    provider === null ? undefined : normalizedAccountUsername(provider, tokenKind, target.accountUsername);
  const complete =
    provider !== null &&
    looksLikeRemoteUrl(trimmedUrl) &&
    token.length > 0 &&
    remoteUrlProblem(provider, trimmedUrl) === null &&
    !accountUsernameMissing(provider, tokenKind, target.accountUsername);
  const key = complete ? JSON.stringify([trimmedUrl, token, provider, accountUsername ?? null]) : null;
  const [tagged, setTagged] = useState<TaggedLookup | null>(null);

  const onLoadedReference = useRef(options.onLoaded);
  useEffect(() => {
    onLoadedReference.current = options.onLoaded;
  });

  // The current input's lookup, started on demand: a blur runs it without waiting out the pause, and
  // a submit runs it and waits for the answer.
  const startReference = useRef<(() => Promise<RemoteBranchLookup>) | null>(null);

  useEffect(() => {
    if (key === null || provider === null) return;
    const controller = new AbortController();
    let answer: Promise<RemoteBranchLookup> | null = null;

    const run = async (): Promise<RemoteBranchLookup> => {
      setTagged({ key, lookup: { status: 'loading' } });
      const input: ListRemoteBranchesInput = { provider, remoteUrl: trimmedUrl, token };
      if (accountUsername !== undefined) input.accountUsername = accountUsername;
      try {
        const listing = await listRemoteBranches(input, controller.signal);
        if (controller.signal.aborted) return IDLE;
        const loaded: RemoteBranchLookup = {
          status: 'loaded',
          defaultBranch: listing.defaultBranch,
          branches: [...listing.branches],
        };
        setTagged({ key, lookup: loaded });
        onLoadedReference.current?.(listing);
        return loaded;
      } catch (error: unknown) {
        if (controller.signal.aborted) return IDLE;
        const failed: RemoteBranchLookup = { status: 'failed', error };
        setTagged({ key, lookup: failed });
        return failed;
      }
    };

    const start = (): Promise<RemoteBranchLookup> => {
      if (answer === null) {
        clearTimeout(timer);
        answer = run();
      }
      return answer;
    };

    // `start` only reads `timer` when it runs, which is always after this assignment.
    const timer = setTimeout(() => void start(), REMOTE_BRANCH_LOOKUP_DEBOUNCE_MS);
    startReference.current = start;
    return () => {
      clearTimeout(timer);
      controller.abort();
      startReference.current = null;
    };
  }, [key, trimmedUrl, token, provider, accountUsername]);

  const lookUpNow = useCallback(() => {
    void startReference.current?.();
  }, []);

  const settle = useCallback(async (): Promise<RemoteBranchLookup> => {
    const start = startReference.current;
    return start === null ? IDLE : start();
  }, []);

  const lookup = tagged !== null && tagged.key === key ? tagged.lookup : IDLE;
  return { lookup, lookUpNow, settle };
}
