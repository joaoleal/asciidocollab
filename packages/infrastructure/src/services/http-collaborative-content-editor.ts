import {
  ApplyOutcomeUnknownError,
  CollaborativeDocumentUnavailableError,
  DeadlineExceededError,
  TextChangedError,
} from '@asciidocollab/domain';
import type {
  ActiveAgent,
  AgentGrantId,
  AgentPresenceRequest,
  AgentPresenceResult,
  ApplyAnchoredEditsRequest,
  ApplyAnchoredEditsResult,
  AnchorPlacesRequest,
  AnchorPlacesResult,
  ApplySuggestionsRequest,
  ApplySuggestionsResult,
  ChangesSince,
  CollaborativeContentEditor,
  CollaborativeContentReader,
  CollaborativeContentWriter,
  CollaborativeContentSaver,
  CollaborativeDocumentService,
  CollaborativeReadError,
  CollaborativeRoomCloser,
  CollaborativeWritebackFlusher,
  CollaborativeWriteError,
  ContentVersionNumber,
  FileNodeId,
  FilePresence,
  FlushWritebacksOptions,
  LiveDocumentKey,
  ProjectId,
  SaveHandOffError,
  Result,
  SessionDocumentChanges,
  SessionToReport,
  VersionedContent,
  VersionedEditsOutcome,
  VersionedTextEdits,
  YjsStateId,
} from '@asciidocollab/domain';
import {
  activeAgentsFromWire,
  anchoredEditsResultFromWire,
  anchoredEditsToWire,
  changesSinceFromWire,
  filePresenceFromWire,
  isDeadlineExceeded,
  presenceQueryToWire,
  presenceResultFromWire,
  presenceToWire,
  sessionsResultFromWire,
  sessionsToWire,
  suggestionsResultFromWire,
  placesResultFromWire,
  placesToWire,
  suggestionsToWire,
  versionedContentFromWire,
} from './collaborative-document-wire';
import { createMtlsFetch } from './mtls-fetch';

/** Path of the internal apply-edits endpoint on the collaboration server. */
export const COLLAB_APPLY_EDITS_PATH = '/internal/collab/apply-edits';

/** Path of the internal read-content endpoint on the collaboration server. */
export const COLLAB_READ_CONTENT_PATH = '/internal/collab/read-content';

/** Path of the internal apply-full-content endpoint on the collaboration server. */
export const COLLAB_APPLY_FULL_CONTENT_PATH = '/internal/collab/apply-full-content';

/** Path of the internal flush-writebacks endpoint on the collaboration server. */
export const COLLAB_FLUSH_WRITEBACKS_PATH = '/internal/collab/flush-writebacks';

/** Path of the internal close-project endpoint on the collaboration server. */
export const COLLAB_CLOSE_PROJECT_PATH = '/internal/collab/close-project';

/** Path of the internal versioned-read endpoint on the collaboration server. */
export const COLLAB_READ_VERSIONED_PATH = '/internal/collab/read-versioned';

/** Path of the internal changes-since endpoint on the collaboration server. */
export const COLLAB_CHANGES_SINCE_PATH = '/internal/collab/changes-since';

/** Path of the internal anchored-edits endpoint on the collaboration server. */
export const COLLAB_APPLY_ANCHORED_EDITS_PATH = '/internal/collab/apply-anchored-edits';

/** Path of the internal anchor-places endpoint on the collaboration server. */
export const COLLAB_ANCHOR_PLACES_PATH = '/internal/collab/anchor-places';

/** Path of the internal apply-suggestions endpoint on the collaboration server. */
export const COLLAB_APPLY_SUGGESTIONS_PATH = '/internal/collab/apply-suggestions';

/** Path of the internal agent-activity endpoint on the collaboration server. */
export const COLLAB_AGENT_ACTIVITY_PATH = '/internal/collab/agent-activity';

/** Path of the internal agent-presence endpoint on the collaboration server. */
export const COLLAB_AGENT_PRESENCE_PATH = '/internal/collab/agent-presence';

/** Path of the internal session-changes endpoint on the collaboration server. */
export const COLLAB_SESSION_CHANGES_PATH = '/internal/collab/session-changes';

/** Path of the internal presence-read endpoint on the collaboration server. */
export const COLLAB_PRESENCE_READ_PATH = '/internal/collab/presence-read';

/**
 * How long past a write's deadline the answer is still awaited: the live side drops work at the deadline
 * and answers "deadline exceeded", which needs a moment to come back.
 */
export const COLLAB_WRITE_ANSWER_GRACE_MS = 1000;

/** Connection errors that mean the request never reached the collaboration server. */
const NOT_SENT_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);

/**
 * How one call to the live side went: answered, refused before anything ran, or lost on the way (it may
 * have run).
 */
type Exchange = { readonly kind: 'answered'; readonly body: unknown } | { readonly kind: 'refused' } | { readonly kind: 'lost' };

/**
 * Tells whether a fetch failure happened before the request was sent.
 *
 * @param error - What fetch threw.
 * @returns True when the connection was never made.
 */
function neverSent(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const cause: unknown = error.cause;
  const code: unknown = typeof cause === 'object' && cause !== null ? Reflect.get(cause, 'code') : undefined;
  return typeof code === 'string' && NOT_SENT_CODES.has(code);
}

/**
 * Reads the version a save's answer names when the live text moved on from the version it was made against.
 *
 * @param body - The collaboration server's answer to a save.
 * @returns The live text's version, or null when the save was taken.
 */
function changedTextVersion(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const changed: unknown = Reflect.get(body, 'changed');
  const version: unknown = Reflect.get(body, 'version');
  return changed === true && typeof version === 'string' ? version : null;
}

/**
 * Timeout for a flush-writebacks request. Deliberately far shorter than the general request timeout:
 * git status awaits this flush on every poll, and the flush is best-effort, so a stalled collaboration
 * server may delay status by a moment but never by seconds.
 */
export const COLLAB_FLUSH_WRITEBACKS_TIMEOUT_MS = 1500;

// Strip trailing '/' characters. Linear-time (no regex) to keep it ReDoS-free; equivalent to
// `s.replace(/\/+$/, '')`.
function stripTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === '/') end--;
  return s.slice(0, end);
}

/** Configuration for the HTTP collaborative-content editor adapter. */
export interface HttpCollaborativeContentEditorConfig {
  /** Base URL of the collaboration server's internal HTTP endpoint (e.g., `http://127.0.0.1:4003`). */
  baseUrl: string;
  /** Optional shared secret sent as `x-collab-internal-secret` (defense-in-depth on the loopback path). */
  secret?: string;
  /** Request timeout in milliseconds. */
  timeoutMs?: number;
  /** Client mTLS material; when set (and no explicit `fetch`), requests present this client certificate. */
  tls?: { cert: Buffer; key: Buffer; ca: Buffer };
  /** Injectable fetch (overrides `tls`); defaults to an mTLS fetch when `tls` is set, else the global fetch. */
  fetch?: typeof globalThis.fetch;
}

/**
 * {@link CollaborativeContentEditor} + {@link CollaborativeContentReader} +
 * {@link CollaborativeContentWriter} + {@link CollaborativeContentSaver} +
 * {@link CollaborativeWritebackFlusher} + {@link CollaborativeRoomCloser} implementation that
 * delegates to the collaboration server over an internal HTTP call. The collab server owns the live
 * Yjs documents, so it is the only process that can apply an edit to — read the current text of, or
 * force the write-back of — the source of truth; this adapter is the client that asks it to.
 * Transport-only — it carries no business logic.
 */
export class HttpCollaborativeContentEditor
  implements
    CollaborativeContentEditor,
    CollaborativeContentReader,
    CollaborativeContentWriter,
    CollaborativeContentSaver,
    CollaborativeWritebackFlusher,
    CollaborativeRoomCloser,
    CollaborativeDocumentService
{
  private readonly fetchImpl: typeof globalThis.fetch;

  /** @param config - Base URL, optional secret/timeout, and either mTLS material or an injected fetch. */
  constructor(private readonly config: HttpCollaborativeContentEditorConfig) {
    this.fetchImpl =
      config.fetch ?? (config.tls ? createMtlsFetch(config.tls.cert, config.tls.key, config.tls.ca) : globalThis.fetch);
  }

  /**
   * POSTs a JSON body to an internal collab endpoint with the shared headers, optional secret, and
   * timeout. Centralised so both methods build the request — and apply the auth secret — identically.
   *
   * @param path - The endpoint path (such as apply-edits or read-content).
   * @param body - The JSON-serialisable request body.
   * @param label - Short operation name used in the not-ok error message.
   * @param timeoutMs - Per-call timeout overriding the configured one.
   * @returns The response on a 2xx, or an error (transport failure or non-2xx).
   */
  private async post(path: string, body: unknown, label: string, timeoutMs?: number): Promise<Result<Response, Error>> {
    const url = `${stripTrailingSlashes(this.config.baseUrl)}${path}`;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.config.secret) headers['x-collab-internal-secret'] = this.config.secret;

    try {
      const response = await this.fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs ?? this.config.timeoutMs ?? 5000),
      });
      if (!response.ok) {
        return { success: false, error: new Error(`${label} failed with status ${response.status}`) };
      }
      return { success: true, value: response };
    } catch (error) {
      return { success: false, error: error instanceof Error ? error : new Error(String(error)) };
    }
  }

  /**
   * Posts the edits to the collab server's apply-edits endpoint.
   *
   * @param projectId - The project that owns the document.
   * @param yjsStateId - The document's room.
   * @param edits - The edits and the text they are for.
   * @returns Applied, or the text the document holds instead; or why the request failed.
   */
  async applyEdits(
    projectId: ProjectId,
    yjsStateId: YjsStateId,
    { baseVersion, edits, baseText }: VersionedTextEdits,
  ): Promise<Result<VersionedEditsOutcome, Error>> {
    if (edits.length === 0) return { success: true, value: { kind: 'applied', leftOut: 0 } };

    const posted = await this.post(
      COLLAB_APPLY_EDITS_PATH,
      {
        projectId: projectId.value,
        yjsStateId: yjsStateId.value,
        baseVersion,
        edits: edits.map(({ from, to, insert }) => ({ from, to, insert })),
        ...(baseText !== undefined && { baseText }),
      },
      'apply-edits',
    );
    if (!posted.success) return posted;

    let body: unknown;
    try {
      // The answer may hold a whole document, so it too can break off or take too long.
      body = await posted.value.json();
    } catch (error) {
      return { success: false, error: error instanceof Error ? error : new Error(String(error)) };
    }
    if (typeof body === 'object' && body !== null) {
      if ('changed' in body && body.changed === true && 'text' in body && typeof body.text === 'string') {
        return { success: true, value: { kind: 'changed', text: body.text } };
      }
      if ('ok' in body && body.ok === true && 'leftOut' in body && typeof body.leftOut === 'number') {
        return { success: true, value: { kind: 'applied', leftOut: body.leftOut } };
      }
    }
    return { success: false, error: new Error('apply-edits returned a malformed body') };
  }

  /** Reads the live document text from the collab server's read-content endpoint (null = no live source). */
  async readContent(projectId: ProjectId, yjsStateId: YjsStateId): Promise<Result<string | null, Error>> {
    const posted = await this.post(
      COLLAB_READ_CONTENT_PATH,
      { projectId: projectId.value, yjsStateId: yjsStateId.value },
      'read-content',
    );
    if (!posted.success) return posted;

    const body: unknown = await posted.value.json();
    // `content` is the live text, or null when the document has no live source (caller uses the file store).
    if (typeof body !== 'object' || body === null || !('content' in body) || (typeof body.content !== 'string' && body.content !== null)) {
      return { success: false, error: new Error('read-content returned a malformed body') };
    }
    return { success: true, value: body.content };
  }

  /** Posts the full replacement content to the collab server's apply-full-content endpoint. */
  async replaceContent(
    projectId: ProjectId,
    yjsStateId: YjsStateId,
    targetContent: string,
    baseContent?: string,
  ): Promise<Result<void, Error>> {
    const posted = await this.post(
      COLLAB_APPLY_FULL_CONTENT_PATH,
      {
        projectId: projectId.value,
        yjsStateId: yjsStateId.value,
        content: targetContent,
        ...(baseContent === undefined ? {} : { base: baseContent }),
      },
      'apply-full-content',
    );
    if (!posted.success) return posted;

    return { success: true, value: undefined };
  }

  /**
   * Posts a whole-file save to the collab server's apply-full-content endpoint, marked as one whose file
   * the collab server writes itself, byte for byte.
   *
   * @param projectId - The project that owns the document.
   * @param yjsStateId - The document's room.
   * @param content - The saved text, with the line endings the file is to have.
   * @param baseVersion - The version of the text the save was made against, if any.
   * @returns Success once the collab server answered; "unavailable" when it refused or could not be
   *   reached, nothing written; "text changed" with the live version when the live text moved on from
   *   `baseVersion`, nothing written; "outcome unknown" when the answer was lost and the save may have
   *   landed. Never a throw.
   */
  async saveContent(projectId: ProjectId, yjsStateId: YjsStateId, content: string, baseVersion?: string): Promise<Result<void, SaveHandOffError>> {
    const exchanged = await this.exchange(
      COLLAB_APPLY_FULL_CONTENT_PATH,
      { projectId: projectId.value, yjsStateId: yjsStateId.value, content, saved: true, ...(baseVersion === undefined ? {} : { baseVersion }) },
      this.config.timeoutMs ?? 5000,
    );
    if (exchanged.kind === 'refused') return { success: false, error: new CollaborativeDocumentUnavailableError() };
    if (exchanged.kind === 'lost') return { success: false, error: new ApplyOutcomeUnknownError() };
    const changed = changedTextVersion(exchanged.body);
    if (changed !== null) return { success: false, error: new TextChangedError(changed) };
    return { success: true, value: undefined };
  }

  /** Asks the collab server to run the project's pending write-backs now (short, best-effort timeout). */
  async flushPendingWritebacks(projectId: ProjectId, options: FlushWritebacksOptions = {}): Promise<Result<void, Error>> {
    const posted = await this.post(
      COLLAB_FLUSH_WRITEBACKS_PATH,
      { projectId: projectId.value, ...(options.forRunningGitAction ? { forRunningGitAction: true } : {}) },
      'flush-writebacks',
      COLLAB_FLUSH_WRITEBACKS_TIMEOUT_MS,
    );
    if (!posted.success) return posted;

    return { success: true, value: undefined };
  }

  /**
   * Asks the collab server to disconnect everyone from a deleted project.
   *
   * @param projectId - The deleted project.
   * @returns Success once they are disconnected, or why the request failed.
   * @throws {Error} Never.
   */
  async closeProject(projectId: ProjectId): Promise<Result<void, Error>> {
    const posted = await this.post(COLLAB_CLOSE_PROJECT_PATH, { projectId: projectId.value }, 'close-project');
    return posted.success ? { success: true, value: undefined } : posted;
  }

  /**
   * POSTs a JSON body to an agent endpoint and sorts the outcome: answered (2xx with JSON), refused
   * before anything ran (no connection, a 4xx or a 503), or lost (a timeout, a broken connection, another
   * 5xx, or an unreadable answer), after which a write may or may not have landed.
   *
   * @param path - The endpoint path.
   * @param body - The JSON-serialisable request body.
   * @param timeoutMs - How long to wait for the answer.
   * @returns The sorted outcome.
   */
  private async exchange(path: string, body: unknown, timeoutMs: number): Promise<Exchange> {
    const url = `${stripTrailingSlashes(this.config.baseUrl)}${path}`;
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.config.secret) headers['x-collab-internal-secret'] = this.config.secret;
    let response: Response;
    try {
      response = await this.fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    } catch (error) {
      return neverSent(error) ? { kind: 'refused' } : { kind: 'lost' };
    }
    if (response.status === 503 || (response.status >= 400 && response.status < 500)) return { kind: 'refused' };
    if (!response.ok) return { kind: 'lost' };
    try {
      const answer: unknown = await response.json();
      return { kind: 'answered', body: answer };
    } catch {
      return { kind: 'lost' };
    }
  }

  /**
   * Sends a write with its deadline and maps the transport outcome to the domain's write errors.
   *
   * @param path - The endpoint path.
   * @param body - The JSON body, carrying `deadline`.
   * @param deadline - When the live side drops the work.
   * @param read - Reads the answer, null when malformed.
   * @returns The answer, or "unavailable", "deadline exceeded" or "outcome unknown".
   */
  private async write<T>(path: string, body: unknown, deadline: Date, read: (answer: unknown) => T | null): Promise<Result<T, CollaborativeWriteError>> {
    const timeoutMs = Math.max(1, deadline.getTime() - Date.now()) + COLLAB_WRITE_ANSWER_GRACE_MS;
    const exchanged = await this.exchange(path, body, timeoutMs);
    if (exchanged.kind === 'refused') return { success: false, error: new CollaborativeDocumentUnavailableError() };
    if (exchanged.kind === 'lost') return { success: false, error: new ApplyOutcomeUnknownError() };
    if (isDeadlineExceeded(exchanged.body)) return { success: false, error: new DeadlineExceededError() };
    const value = read(exchanged.body);
    return value === null ? { success: false, error: new ApplyOutcomeUnknownError() } : { success: true, value };
  }

  /**
   * Sends a read and maps every failure to "unavailable".
   *
   * @param path - The endpoint path.
   * @param body - The JSON body.
   * @param read - Reads the answer, null when malformed.
   * @returns The answer, or "unavailable".
   */
  private async read<T>(path: string, body: unknown, read: (answer: unknown) => T | null): Promise<Result<T, CollaborativeReadError>> {
    const exchanged = await this.exchange(path, body, this.config.timeoutMs ?? 5000);
    const value = exchanged.kind === 'answered' ? read(exchanged.body) : null;
    return value === null ? { success: false, error: new CollaborativeDocumentUnavailableError() } : { success: true, value };
  }

  /**
   * Reads a live document with the version covering its text.
   *
   * @param document - Document to read.
   * @returns The text and version, or "unavailable".
   * @throws {Error} Never; failures are returned.
   */
  async readVersioned(document: LiveDocumentKey): Promise<Result<VersionedContent, CollaborativeReadError>> {
    return this.read(COLLAB_READ_VERSIONED_PATH, { projectId: document.projectId.value, yjsStateId: document.yjsStateId.value }, versionedContentFromWire);
  }

  /**
   * Lists what was changed in a live document since a version.
   *
   * @param document - Document whose journal is read.
   * @param since - The version the caller has.
   * @param excludeGrantId - A grant whose own changes are left out, or null.
   * @returns The changes or "too old", or "unavailable".
   * @throws {Error} Never; failures are returned.
   */
  async changesSince(
    document: LiveDocumentKey,
    since: ContentVersionNumber,
    excludeGrantId: AgentGrantId | null,
  ): Promise<Result<ChangesSince, CollaborativeReadError>> {
    return this.read(
      COLLAB_CHANGES_SINCE_PATH,
      {
        projectId: document.projectId.value,
        yjsStateId: document.yjsStateId.value,
        since,
        ...(excludeGrantId === null ? {} : { excludeGrantId: excludeGrantId.value }),
      },
      changesSinceFromWire,
    );
  }

  /**
   * Sends an agent's anchored edit batch.
   *
   * @param request - The batch with its deadline.
   * @returns The outcomes, or a write error.
   * @throws {Error} Never; failures are returned.
   */
  async applyAnchoredEdits(request: ApplyAnchoredEditsRequest): Promise<Result<ApplyAnchoredEditsResult, CollaborativeWriteError>> {
    return this.write(COLLAB_APPLY_ANCHORED_EDITS_PATH, anchoredEditsToWire(request), request.deadline, anchoredEditsResultFromWire);
  }

  /**
   * Asks for anchors that follow places in a live document.
   *
   * @param request - The places, at the version they were read at.
   * @returns The anchors, the text now at places that changed, "too old", or "unavailable".
   * @throws {Error} Never; failures are returned.
   */
  async anchorPlaces(request: AnchorPlacesRequest): Promise<Result<AnchorPlacesResult, CollaborativeReadError>> {
    return this.read(COLLAB_ANCHOR_PLACES_PATH, placesToWire(request), (answer) => {
      const result = placesResultFromWire(answer);
      return result?.kind === 'evaluated' && result.places.length !== request.places.length ? null : result;
    });
  }

  /**
   * Sends accepted suggestions, or an undo of accepted ones.
   *
   * @param request - The items with their deadline.
   * @returns The outcomes, or a write error.
   * @throws {Error} Never; failures are returned.
   */
  async applySuggestions(request: ApplySuggestionsRequest): Promise<Result<ApplySuggestionsResult, CollaborativeWriteError>> {
    return this.write(COLLAB_APPLY_SUGGESTIONS_PATH, suggestionsToWire(request), request.deadline, suggestionsResultFromWire);
  }

  /**
   * Reports an agent's file use, or its edit session's presence and claims.
   *
   * @param request - The touch, upsert or removal with its deadline.
   * @returns The claims refused, or a write error.
   * @throws {Error} Never; failures are returned.
   */
  async updateAgentPresence(request: AgentPresenceRequest): Promise<Result<AgentPresenceResult, CollaborativeWriteError>> {
    return this.write(COLLAB_AGENT_PRESENCE_PATH, presenceToWire(request), request.deadline, presenceResultFromWire);
  }

  /**
   * Renews an agent's open edit sessions and asks what others changed in their documents, in one call.
   *
   * @param sessions - The sessions, with the versions the agent last saw.
   * @param deadline - After which the live side does nothing.
   * @returns The changes of each document, or a write error.
   * @throws {Error} Never; failures are returned.
   */
  async reportSessions(sessions: readonly SessionToReport[], deadline: Date): Promise<Result<readonly SessionDocumentChanges[], CollaborativeWriteError>> {
    return this.write(COLLAB_SESSION_CHANGES_PATH, sessionsToWire(sessions, deadline), deadline, sessionsResultFromWire);
  }

  /**
   * Asks who is in a file now.
   *
   * @param projectId - The project the file is in.
   * @param fileNodeId - Whose readers and writers are asked for.
   * @returns The agents and the people, or "unavailable".
   * @throws {Error} Never; failures are returned.
   */
  async presence(projectId: ProjectId, fileNodeId: FileNodeId): Promise<Result<FilePresence, CollaborativeReadError>> {
    return this.read(COLLAB_PRESENCE_READ_PATH, presenceQueryToWire(projectId, fileNodeId), filePresenceFromWire);
  }

  /**
   * Lists the agents with a request in a project within the activity window.
   *
   * @param projectId - The project asked about.
   * @returns Each agent's grant, files and last request, or "unavailable".
   * @throws {Error} Never; failures are returned.
   */
  async activeAgents(projectId: ProjectId): Promise<Result<readonly ActiveAgent[], CollaborativeReadError>> {
    return this.read(COLLAB_AGENT_ACTIVITY_PATH, { projectId: projectId.value }, activeAgentsFromWire);
  }
}
