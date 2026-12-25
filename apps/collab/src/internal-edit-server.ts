import http from 'node:http';
import https from 'node:https';
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Hocuspocus } from '@hocuspocus/server';
import type { Logger } from 'pino';
import { ProjectId, YjsStateId } from '@asciidocollab/domain';
import type {
  CollaborativeDocumentUnavailableError,
  ListActiveAgentsUseCase,
  ReadVersionedDocumentUseCase,
  RegexEngine,
  ReplaceSelection,
  Result,
  TextEdit,
  VersionedContent,
  VersionedEditsOutcome,
  YjsStateStore,
} from '@asciidocollab/domain';
import {
  applyEditsToDocument,
  applyStructuredReplacementToDocument,
  readDocumentContent,
  replaceDocumentContent,
  type ApplyEditsRequest,
  type ApplyFullContentRequest,
  type FileTexts,
  type FullContentOutcome,
  type HeldWritebacks,
  type ReadContentRequest,
  type StructuredApplyRequest,
} from './apply-edits.js';
import { answerApplyAnchoredEdits, APPLY_ANCHORED_EDITS_PATH, type AnchoredEditUseCases } from './anchored-edit-endpoint.js';
import type { EndpointAnswer } from './endpoint-body.js';
import { PRESENCE_ENDPOINTS, type PresenceUseCases } from './presence-endpoints.js';
import { SUGGESTION_ENDPOINTS, type SuggestionUseCases } from './suggestion-endpoints.js';
import type { ProjectRooms } from './extensions/deleted-projects.js';
import { flushProjectWritebacks, type FlushWritebacksRequest } from './flush-writebacks.js';

/** Path of the internal endpoint the API calls to rewrite references in live documents. */
export const APPLY_EDITS_PATH = '/internal/collab/apply-edits';

/** Path of the internal endpoint the API calls for a selection-/regex-aware replace in live documents. */
export const APPLY_STRUCTURED_REPLACEMENT_PATH = '/internal/collab/apply-structured-replacement';

/** Path of the internal endpoint the API calls to replace a live document's entire content. */
export const APPLY_FULL_CONTENT_PATH = '/internal/collab/apply-full-content';

/** Path of the internal endpoint the API calls to read live document content. */
export const READ_CONTENT_PATH = '/internal/collab/read-content';

/**
 * Path of the internal endpoint a git status reader calls so the project's pending collaborative
 * write-backs reach the working tree before it is read.
 */
export const FLUSH_WRITEBACKS_PATH = '/internal/collab/flush-writebacks';

/** Path of the internal endpoint the API calls to disconnect everyone from a project it has deleted. */
export const CLOSE_PROJECT_PATH = '/internal/collab/close-project';

/** Path of the internal endpoint the API calls to read a live document with the version covering it. */
export const READ_VERSIONED_PATH = '/internal/collab/read-versioned';

/** Path of the internal endpoint the API calls to list the agents active in a project now. */
export const AGENT_ACTIVITY_PATH = '/internal/collab/agent-activity';

/** The use cases behind the endpoints of agents' work on live text and of accepted suggestions. */
type LiveEditUseCases = SuggestionUseCases & AnchoredEditUseCases & PresenceUseCases;

/** One of those endpoints: reads the raw body and answers. */
type LiveEditEndpoint = (raw: string, useCases: LiveEditUseCases) => Promise<EndpointAnswer>;

/** Those endpoints by path; each only translates between the wire and one use case. */
const LIVE_EDIT_ENDPOINTS: ReadonlyMap<string, LiveEditEndpoint> = new Map<string, LiveEditEndpoint>([
  ...SUGGESTION_ENDPOINTS,
  ...PRESENCE_ENDPOINTS,
  [APPLY_ANCHORED_EDITS_PATH, answerApplyAnchoredEdits],
]);

/** Every path the internal server answers. */
const KNOWN_PATHS: ReadonlySet<string> = new Set([
  APPLY_EDITS_PATH,
  APPLY_STRUCTURED_REPLACEMENT_PATH,
  APPLY_FULL_CONTENT_PATH,
  READ_CONTENT_PATH,
  FLUSH_WRITEBACKS_PATH,
  CLOSE_PROJECT_PATH,
  READ_VERSIONED_PATH,
  AGENT_ACTIVITY_PATH,
  ...LIVE_EDIT_ENDPOINTS.keys(),
]);

/** Which project's active agents the API asks for. */
export interface AgentActivityRequest {
  /** The project. */
  projectId: string;
}

/** One agent active in a project, as the agent-activity endpoint answers. */
export interface AgentActivityWire {
  /** The grant the agent acts under. */
  grantId: string;
  /** The files it used, most recent first. */
  fileNodeIds: string[];
  /** Its last request in the project, as an ISO timestamp. */
  lastActivityAt: string;
}

/** Header carrying the optional shared secret. */
const SECRET_HEADER = 'x-collab-internal-secret';

/** Hard cap on the request body, large enough for a project's worth of reference rewrites. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** The cap where a document travels together with its earlier version, or with edits of it: twice as much, for the same document. */
const MAX_FULL_CONTENT_BODY_BYTES = 2 * MAX_BODY_BYTES;

/** The endpoints a whole document is sent to with more. */
const FULL_CONTENT_PATHS: ReadonlySet<string> = new Set([APPLY_FULL_CONTENT_PATH, APPLY_EDITS_PATH]);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Constant-time comparison of the request's secret header against the expected secret. Uses
 * `crypto.timingSafeEqual` so a network attacker cannot recover the secret byte-by-byte from
 * comparison timing — the only auth on these endpoints when mTLS is off. The length pre-check is
 * required by `timingSafeEqual` (it throws on differing lengths) and leaks only the secret's length.
 *
 * @param provided - The raw header value (string, array, or undefined for a missing header).
 * @param expected - The configured shared secret.
 * @returns True when the provided secret matches.
 */
function secretMatches(provided: string | string[] | undefined, expected: string): boolean {
  if (typeof provided !== 'string') return false;
  const providedBytes = Buffer.from(provided);
  const expectedBytes = Buffer.from(expected);
  if (providedBytes.length !== expectedBytes.length) return false;
  return timingSafeEqual(providedBytes, expectedBytes);
}

/**
 * Reads the edits of an apply-edits request.
 *
 * @param value - What the body has for them.
 * @returns The edits, or null unless every one is well-formed and they are in order without overlap.
 */
function parseTextEdits(value: unknown): TextEdit[] | null {
  if (!Array.isArray(value)) return null;
  const edits: TextEdit[] = [];
  let end = 0;
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const { from, to, insert } = entry;
    if (typeof from !== 'number' || typeof to !== 'number' || typeof insert !== 'string') return null;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < end || to < from) return null;
    edits.push({ from, to, insert });
    end = to;
  }
  return edits;
}

/**
 * Validates and normalises an apply-edits request body. Returns null on any malformed input —
 * including non-UUID ids, which would otherwise produce a nonsensical room name, and the texts to
 * find that an API server of an earlier version sends, which do not say which places are meant.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseApplyEditsBody(raw: string): ApplyEditsRequest | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(json)) return null;
  const { projectId, yjsStateId, baseVersion, baseText } = json;
  if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
  if (typeof yjsStateId !== 'string' || !UUID_REGEX.test(yjsStateId)) return null;
  if (typeof baseVersion !== 'string' || (baseText !== undefined && typeof baseText !== 'string')) return null;
  const edits = parseTextEdits(json.edits);
  return edits === null ? null : { projectId, yjsStateId, baseVersion, edits, ...(baseText !== undefined && { baseText }) };
}

/**
 * Validates and normalises a structured-apply request body. Returns null on any malformed input —
 * non-UUID ids, an unknown mode, or a selection missing its ordinal/expectedText. The query carries
 * the domain field name `text` (this endpoint is internal; the API maps the DTO's `query` field to
 * it before calling).
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseStructuredApplyBody(raw: string): StructuredApplyRequest | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(json)) return null;
  const { projectId, yjsStateId, query, replacement, selections } = json;
  if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
  if (typeof yjsStateId !== 'string' || !UUID_REGEX.test(yjsStateId)) return null;
  if (typeof replacement !== 'string') return null;
  if (!isRecord(query)) return null;
  const { text, mode, caseSensitive, wholeWord } = query;
  if (typeof text !== 'string') return null;
  if (mode !== 'literal' && mode !== 'regex') return null;
  if (typeof caseSensitive !== 'boolean' || typeof wholeWord !== 'boolean') return null;
  if (!Array.isArray(selections)) return null;

  const cleanSelections: ReplaceSelection[] = [];
  for (const entry of selections) {
    if (!isRecord(entry)) return null;
    const { ordinal, expectedText } = entry;
    if (typeof ordinal !== 'number' || !Number.isInteger(ordinal) || ordinal < 0) return null;
    if (typeof expectedText !== 'string') return null;
    cleanSelections.push({ ordinal, expectedText });
  }
  return { projectId, yjsStateId, query: { text, mode, caseSensitive, wholeWord }, replacement, selections: cleanSelections };
}

/**
 * Validates a read-content request body. Returns null on malformed input — including non-UUID ids.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseReadContentBody(raw: string): ReadContentRequest | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(json)) return null;
  const { projectId, yjsStateId } = json;
  if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
  if (typeof yjsStateId !== 'string' || !UUID_REGEX.test(yjsStateId)) return null;
  return { projectId, yjsStateId };
}

/**
 * Validates and normalises an apply-full-content request body. Returns null on any malformed
 * input — including non-UUID ids and a missing/non-string `content`. An empty string IS a valid
 * `content` (it legitimately clears the document), so it is not treated as missing.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseApplyFullContentBody(raw: string): ApplyFullContentRequest | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(json)) return null;
  const { projectId, yjsStateId, content, base, saved, baseVersion } = json;
  if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
  if (typeof yjsStateId !== 'string' || !UUID_REGEX.test(yjsStateId)) return null;
  if (typeof content !== 'string') return null;
  if (base !== undefined && typeof base !== 'string') return null;
  if (saved !== undefined && typeof saved !== 'boolean') return null;
  // A save replaces the whole text; it was not worked out on an earlier one.
  if (saved === true && base !== undefined) return null;
  // Only a save names the version of the text it was made against.
  if (baseVersion !== undefined && (typeof baseVersion !== 'string' || saved !== true)) return null;
  return {
    projectId,
    yjsStateId,
    content,
    ...(base === undefined ? {} : { base }),
    ...(saved === true ? { saved } : {}),
    ...(typeof baseVersion === 'string' ? { baseVersion } : {}),
  };
}

/**
 * Validates a flush-writebacks request body. Returns null on malformed input — including a non-UUID
 * project id, which would otherwise widen the room-name prefix the flush matches on.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseFlushWritebacksBody(raw: string): FlushWritebacksRequest | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(json)) return null;
  const { projectId, forRunningGitAction } = json;
  if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
  return { projectId, ...(forRunningGitAction === true ? { forRunningGitAction } : {}) };
}

/**
 * Validates an agent-activity request body.
 *
 * @param raw - The raw JSON request body.
 * @returns The parsed request, or null if invalid.
 */
export function parseAgentActivityBody(raw: string): AgentActivityRequest | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(json)) return null;
  const { projectId } = json;
  if (typeof projectId !== 'string' || !UUID_REGEX.test(projectId)) return null;
  return { projectId };
}

function readBody(request: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        // Stop buffering (memory cap) and reject, but do NOT destroy the socket here: the handler
        // still needs to write a clean 413 on the shared response. Pausing the unread request lets
        // Node close the connection after that response (the body is never fully consumed).
        request.removeAllListeners('data');
        request.pause();
        reject(new Error('payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

/** Dependencies for the internal request handler. */
export interface ApplyEditsHandlerDeps {
  /**
   * Applies the parsed request to the live document.
   *
   * @param request - The validated apply-edits request.
   * @returns Applied, or the text the document holds instead of the one the edits are for.
   */
  applyEdits: (request: ApplyEditsRequest) => Promise<VersionedEditsOutcome>;
  /**
   * Applies a selection-/regex-aware structured replacement to the live document.
   *
   * @param request - The validated structured-apply request.
   * @returns The number of occurrences actually replaced (0 ⇒ live diverged).
   */
  applyStructuredReplacement: (request: StructuredApplyRequest) => Promise<number>;
  /**
   * Replaces the entire content of the live document identified by the request via a minimal diff.
   *
   * @param request - The validated apply-full-content request.
   * @returns Applied, or for a save made against a version the document moved on from, the version it is at.
   */
  applyFullContent: (request: ApplyFullContentRequest) => Promise<FullContentOutcome>;
  /**
   * Reads the live text of the document identified by the request.
   *
   * @param request - The validated read-content request.
   * @returns The current document text, or null when no live source exists (caller uses the file store).
   */
  readContent: (request: ReadContentRequest) => Promise<string | null>;
  /**
   * Runs the project's pending collaborative write-backs now, so the working tree holds live text.
   *
   * @param request - The validated flush-writebacks request.
   * @returns How many document rooms had store work that was run or awaited.
   */
  flushWritebacks: (request: FlushWritebacksRequest) => Promise<number>;
  /**
   * Disconnects everyone from the rooms of a deleted project.
   *
   * @param projectId - The deleted project.
   * @returns How many connections were ended.
   */
  closeProject: (projectId: string) => Promise<number>;
  /**
   * Reads a live document with the version that covers its text.
   *
   * @param request - The validated read request.
   * @returns The text and version, or "unavailable" when the text kept changing under the read.
   */
  readVersioned: (request: ReadContentRequest) => Promise<Result<VersionedContent, CollaborativeDocumentUnavailableError>>;
  /**
   * Lists the agents with a request in the project within the activity window.
   *
   * @param request - The validated request.
   * @returns One entry per grant, most recently active first.
   */
  listActiveAgents: (request: AgentActivityRequest) => Promise<AgentActivityWire[]>;
  /** The use cases behind the endpoints of agents' work on live text and of accepted suggestions. */
  liveEdits: LiveEditUseCases;
  /** Optional shared secret; when set, requests without a matching header are rejected (401). */
  secret?: string;
  /** Logger for failures. */
  logger: Logger;
}

/**
 * Builds the node HTTP request handler for the internal apply, read-content and flush-writebacks
 * endpoints.
 * Separated from the server so it can be unit-tested with injected functions.
 *
 * @param deps - The apply/read functions, optional secret, and logger.
 * @returns A node `http` request handler.
 */
export function createApplyEditsRequestHandler(
  deps: ApplyEditsHandlerDeps,
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  return async (request, response) => {
    const path = (request.url ?? '').split('?')[0] ?? '';
    if (request.method !== 'POST' || !KNOWN_PATHS.has(path)) {
      request.resume(); // drain any body so the keep-alive connection stays healthy
      response.writeHead(404).end();
      return;
    }
    if (deps.secret && !secretMatches(request.headers[SECRET_HEADER], deps.secret)) {
      request.resume();
      response.writeHead(401).end();
      return;
    }

    let raw: string;
    try {
      raw = await readBody(request, FULL_CONTENT_PATHS.has(path) ? MAX_FULL_CONTENT_BODY_BYTES : MAX_BODY_BYTES);
    } catch {
      // Body exceeded the cap (or a read error). The socket is still open (readBody no longer
      // destroys it), so guard against a double-write and respond 413. `connection: close` makes
      // Node close the socket after the response, discarding the unread oversize body rather than
      // leaving it lingering on a reusable keep-alive connection.
      if (!response.headersSent) response.writeHead(413, { connection: 'close' }).end();
      return;
    }

    if (path === READ_CONTENT_PATH) {
      const parsed = parseReadContentBody(raw);
      if (!parsed) {
        response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid body' }));
        return;
      }
      try {
        const content = await deps.readContent(parsed);
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ content }));
      } catch (error) {
        deps.logger.error({ err: error }, 'read-content failed');
        response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'read-content failed' }));
      }
      return;
    }

    if (path === READ_VERSIONED_PATH) {
      const parsed = parseReadContentBody(raw);
      if (!parsed) {
        response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid body' }));
        return;
      }
      try {
        const read = await deps.readVersioned(parsed);
        if (read.success) {
          response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(read.value));
        } else {
          response.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'unavailable' }));
        }
      } catch (error) {
        deps.logger.error({ err: error }, 'read-versioned failed');
        response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'read-versioned failed' }));
      }
      return;
    }

    if (path === AGENT_ACTIVITY_PATH) {
      const parsed = parseAgentActivityBody(raw);
      if (!parsed) {
        response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid body' }));
        return;
      }
      try {
        const agents = await deps.listActiveAgents(parsed);
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ agents }));
      } catch (error) {
        deps.logger.error({ err: error }, 'agent-activity failed');
        response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'agent-activity failed' }));
      }
      return;
    }

    const liveEditEndpoint = LIVE_EDIT_ENDPOINTS.get(path);
    if (liveEditEndpoint) {
      try {
        const { status, body } = await liveEditEndpoint(raw, deps.liveEdits);
        response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
      } catch (error) {
        deps.logger.error({ err: error, path }, 'live edit endpoint failed');
        response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'live edit endpoint failed' }));
      }
      return;
    }

    if (path === FLUSH_WRITEBACKS_PATH) {
      const parsed = parseFlushWritebacksBody(raw);
      if (!parsed) {
        response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid body' }));
        return;
      }
      try {
        const flushed = await deps.flushWritebacks(parsed);
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ flushed }));
      } catch (error) {
        deps.logger.error({ err: error }, 'flush-writebacks failed');
        response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'flush-writebacks failed' }));
      }
      return;
    }

    if (path === CLOSE_PROJECT_PATH) {
      const parsed = parseAgentActivityBody(raw);
      if (!parsed) {
        response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid body' }));
        return;
      }
      try {
        const closed = await deps.closeProject(parsed.projectId);
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ closed }));
      } catch (error) {
        deps.logger.error({ err: error }, 'close-project failed');
        response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'close-project failed' }));
      }
      return;
    }

    if (path === APPLY_FULL_CONTENT_PATH) {
      const parsed = parseApplyFullContentBody(raw);
      if (!parsed) {
        response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid body' }));
        return;
      }
      try {
        const outcome = await deps.applyFullContent(parsed);
        const answer = outcome.kind === 'changed' ? { changed: true, version: outcome.version } : { ok: true };
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
      } catch (error) {
        deps.logger.error({ err: error }, 'apply-full-content failed');
        response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'apply-full-content failed' }));
      }
      return;
    }

    if (path === APPLY_STRUCTURED_REPLACEMENT_PATH) {
      const parsed = parseStructuredApplyBody(raw);
      if (!parsed) {
        response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid body' }));
        return;
      }
      try {
        const applied = await deps.applyStructuredReplacement(parsed);
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ applied }));
      } catch (error) {
        deps.logger.error({ err: error }, 'apply-structured-replacement failed');
        response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'apply-structured-replacement failed' }));
      }
      return;
    }

    const parsed = parseApplyEditsBody(raw);
    if (!parsed) {
      response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'Invalid body' }));
      return;
    }

    try {
      const outcome = await deps.applyEdits(parsed);
      const answer = outcome.kind === 'changed' ? { changed: true, text: outcome.text } : { ok: true, leftOut: outcome.leftOut };
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    } catch (error) {
      deps.logger.error({ err: error }, 'apply-edits failed');
      response.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'apply-edits failed' }));
    }
  };
}

/** Inputs needed to start the loopback edit endpoint. */
export interface InternalEditServerOptions {
  /**
   * The Hocuspocus instance that owns the live documents (apply uses direct connections; read uses
   * the documents map; flush uses the documents map and the store debouncer).
   */
  hocuspocus: Pick<Hocuspocus, 'openDirectConnection' | 'documents' | 'debouncer'>;
  /** Store used by the read endpoint to decode a dormant room's persisted Yjs state without loading it. */
  yjsStateStore: YjsStateStore;
  /** The file writes that wait while git is at work, which a landing and git's own flush make at once. */
  heldWritebacks?: HeldWritebacks;
  /** Ends the sessions of a project the API has deleted. */
  projectRooms: ProjectRooms;
  /** Gives the text the read endpoint answers with the line endings of its file. */
  fileTexts: FileTexts;
  /** Linear-time (RE2) engine used by the structured-apply endpoint to re-match a regex query. */
  regexEngine: RegexEngine;
  /** The live use cases the agent endpoints call into. */
  live: LiveEditUseCases & {
    /** Reads a document with its version. */
    readVersioned: Pick<ReadVersionedDocumentUseCase, 'execute'>;
    /** Lists the agents active in a project now. */
    listActiveAgents: Pick<ListActiveAgentsUseCase, 'execute'>;
  };
  /** Interface to bind to — defaults to loopback for safety. */
  host: string;
  /** Port to listen on. */
  port: number;
  /** Optional shared secret enforced on every request. */
  secret?: string;
  /** Optional server mTLS material; when set, the endpoint requires a valid API client certificate. */
  tls?: { cert: Buffer; key: Buffer; clientCa: Buffer };
  /** Logger. */
  logger: Logger;
}

/**
 * Starts the internal HTTP server that lets the API apply reference rewrites to live collaborative
 * documents (the Yjs source of truth). Binds to loopback by default; pair with a shared secret
 * and/or network policy in production. Returns the server so the caller can close it on shutdown.
 *
 * @param options - Hocuspocus instance, bind address, optional secret/mTLS, logger.
 * @returns A promise resolving to the listening HTTP(S) server, or rejecting if the bind fails.
 */
export function startInternalEditServer(options: InternalEditServerOptions): Promise<http.Server> {
  const handler = createApplyEditsRequestHandler({
    applyEdits: (request) => applyEditsToDocument(options.hocuspocus, request),
    applyStructuredReplacement: (request) =>
      applyStructuredReplacementToDocument(options.hocuspocus, options.regexEngine, request),
    applyFullContent: (request) => replaceDocumentContent(options.hocuspocus, request, options.heldWritebacks),
    readContent: (request) => readDocumentContent(options.hocuspocus, options.yjsStateStore, request, options.fileTexts),
    flushWritebacks: (request) => flushProjectWritebacks(options.hocuspocus, request, options.heldWritebacks),
    closeProject: (projectId) => options.projectRooms.closeProject(projectId),
    readVersioned: (request) =>
      options.live.readVersioned.execute({ projectId: ProjectId.create(request.projectId), yjsStateId: YjsStateId.create(request.yjsStateId) }),
    listActiveAgents: async (request) => {
      const agents = await options.live.listActiveAgents.execute(ProjectId.create(request.projectId));
      return agents.map((agent) => ({
        grantId: agent.grantId.value,
        fileNodeIds: agent.fileNodeIds.map((id) => id.value),
        lastActivityAt: agent.lastActivityAt.toISOString(),
      }));
    },
    liveEdits: options.live,
    ...(options.secret ? { secret: options.secret } : {}),
    logger: options.logger,
  });
  const listener = (request: IncomingMessage, response: ServerResponse): void => {
    void handler(request, response);
  };
  // When mTLS material is provided, require a client certificate signed by the configured CA so the
  // mutation endpoint authenticates the API even off-loopback; otherwise plain HTTP on the bind host.
  const server = options.tls
    ? https.createServer(
        { requestCert: true, rejectUnauthorized: true, cert: options.tls.cert, key: options.tls.key, ca: options.tls.clientCa },
        listener,
      )
    : http.createServer(listener);

  // Resolve once listening, reject on an early bind error (e.g. EADDRINUSE). Without an 'error'
  // listener the event would be thrown as an uncaught exception and crash the whole collab process
  // — after the WebSocket server already came up — which main()'s catch could not intercept.
  return new Promise<http.Server>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.removeListener('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.removeListener('error', onError);
      // After startup, keep logging late errors instead of crashing the process.
      server.on('error', (error) => options.logger.error({ err: error }, 'Collab internal edit server error'));
      options.logger.info({ port: options.port, host: options.host, tls: Boolean(options.tls) }, 'Collab internal edit server listening');
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(options.port, options.host);
  });
}
