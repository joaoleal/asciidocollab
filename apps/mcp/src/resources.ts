/**
 * @file The MCP resources: every project file as `asciidocollab://projects/{p}/files/{f}`, read through
 * the agent interface, and followed through the agent event stream of its project.
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js';
import {
  ErrorCode,
  ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { logger } from './logger.js';
import { fileUri } from './tools.js';
import type { ToolHost } from './tools.js';

/** What the resources need from their session. */
export interface ResourceHost extends ToolHost {
  /**
   * Opens the agent event stream of a project.
   *
   * @param path - Its path under `/agent/v1`.
   * @param auth - Credentials of the MCP request being served, or undefined to use the token held.
   * @param signal - Ends the stream.
   * @returns The response, its body unread.
   * @throws {Error} When no token can be had, or on a network failure.
   */
  stream(path: string, auth: AuthInfo | undefined, signal: AbortSignal): Promise<Response>;
  /**
   * Lists the projects the grant reaches, as the agent interface last said.
   *
   * @returns Their ids.
   */
  projects(): readonly string[];
  /**
   * Asks whether the session's token still works, after an event stream was closed with access revoked:
   * the agent interface closes a stream also when the token it was opened with is revoked, and then the
   * session ends, with every stream it holds.
   */
  accessEnded(): void;
}

/** Controls the subscriptions of one session. */
export interface ResourceController {
  /**
   * Reopens the event streams that ended while no credentials were at hand, with those of a new request.
   *
   * @param auth - The credentials of the MCP request being served.
   */
  resume(auth: AuthInfo): void;
  /** Ends every subscription and its event stream. */
  close(): void;
}

/** MCP's code for a resource that does not exist. */
const RESOURCE_NOT_FOUND = -32_002;
/** Longest event the stream parser holds, in characters; a longer one ends the stream. */
const MAX_EVENT_LENGTH = 1_048_576;
/** Failed reconnections in a row after which a project's stream waits for the next request's credentials. */
const MAX_RECONNECT_FAILURES = 3;
/** Pause before reconnecting an event stream, in ms. */
const RECONNECT_DELAY_MS = 1000;
const UUID = String.raw`[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}`;
const FILE_URI = new RegExp(`^asciidocollab://projects/(${UUID})/files/(${UUID})$`, 'i');

/** One project's event stream and the files of it the session follows. */
interface ProjectStream {
  readonly files: Set<string>;
  controller: AbortController | null;
  /** The attempt to open the stream that is under way, which whoever needs the stream waits for. */
  opening: Promise<void> | null;
  /** Whether the stream was ever open; one that never was is given up when it cannot be opened. */
  opened: boolean;
  /** Set when the stream ended and is waiting for a request's credentials to reopen. */
  dormant: boolean;
  failures: number;
  /** The next attempt to open the stream without a request, or null when none is coming. */
  retry: NodeJS.Timeout | null;
}

/**
 * Reads the project and file a URI names.
 *
 * @param uri - The URI a client asked for.
 * @returns The ids.
 * @throws {McpError} When the URI names no project file.
 */
function fileOf(uri: string): { projectId: string; fileId: string } {
  const match = FILE_URI.exec(uri);
  if (match?.[1] === undefined || match[2] === undefined) throw new McpError(RESOURCE_NOT_FOUND, 'Resource not found');
  return { projectId: match[1].toLowerCase(), fileId: match[2].toLowerCase() };
}

/**
 * Reads the events of a server-sent event stream, one at a time.
 *
 * @param body - The stream body.
 * @param onEvent - Called for each event with its name and data.
 * @returns Resolves when the stream ends.
 * @throws {Error} When an event is longer than the parser holds.
 */
async function readEvents(body: ReadableStream<Uint8Array>, onEvent: (name: string, data: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let buffer = '';
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true }).replaceAll('\r\n', '\n');
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      let name = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) name = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      }
      if (data.length > 0) onEvent(name, data.join('\n'));
      boundary = buffer.indexOf('\n\n');
    }
    if (buffer.length > MAX_EVENT_LENGTH) {
      await reader.cancel();
      throw new Error('An event of the agent event stream is too long');
    }
  }
}

/**
 * Reads the `fileId` of a `file-changed` event.
 *
 * @param data - The event data, JSON.
 * @returns The file id, or null.
 */
function changedFile(data: string): string | null {
  try {
    const parsed: unknown = JSON.parse(data);
    const fileId: unknown = parsed !== null && typeof parsed === 'object' ? Reflect.get(parsed, 'fileId') : undefined;
    return typeof fileId === 'string' ? fileId.toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Turns an agent-interface refusal into the MCP error of a resource request.
 *
 * @param status - The HTTP status.
 * @param body - The answer's body.
 * @returns The error.
 */
function readRefusal(status: number, body: Buffer): McpError {
  if (status === 404) return new McpError(RESOURCE_NOT_FOUND, 'Resource not found');
  let detail: unknown;
  try {
    detail = JSON.parse(body.toString('utf8'));
  } catch {
    detail = { status };
  }
  return new McpError(ErrorCode.InvalidRequest, `The agent interface refused the read (${status})`, detail);
}

/**
 * Registers the file resources of a session, and its subscriptions to them.
 *
 * @param server - The MCP server of the session.
 * @param host - The session's way to the agent interface.
 * @param options - Limits.
 * @param options.maxSubscriptions - Most resources the session may follow at once.
 * @param options.streamMaxAgeMs - Oldest an event stream gets before it is reopened.
 * @returns Controls of the subscriptions.
 */
export function registerResources(
  server: McpServer,
  host: ResourceHost,
  options: { maxSubscriptions: number; streamMaxAgeMs: number },
): ResourceController {
  const projects = new Map<string, ProjectStream>();
  let closed = false;
  const subscriptionCount = (): number => [...projects.values()].reduce((count, project) => count + project.files.size, 0);

  /**
   * Tells the client that a file it follows may have changed.
   *
   * @param projectId - Where the file is.
   * @param fileId - Which one it follows.
   */
  const announceUpdate = (projectId: string, fileId: string): void => {
    void server.server.sendResourceUpdated({ uri: fileUri(projectId, fileId) }).catch(() => undefined);
  };

  /**
   * Calls off the next attempt to reopen a stream.
   *
   * @param project - The stream.
   * @returns Whether one was coming.
   */
  const cancelRetry = (project: ProjectStream): boolean => {
    if (project.retry === null) return false;
    clearTimeout(project.retry);
    project.retry = null;
    return true;
  };

  /**
   * Stops following a project: its stream ends and its files are forgotten.
   *
   * @param projectId - The project whose stream ends.
   */
  const drop = (projectId: string): void => {
    const project = projects.get(projectId);
    if (project !== undefined) cancelRetry(project);
    project?.controller?.abort();
    projects.delete(projectId);
  };

  /**
   * Opens a project's event stream, or joins the attempt under way, so a project never has two.
   *
   * @param projectId - The project whose events are followed.
   * @param project - Its stream.
   * @param auth - Credentials of the request being served, if any.
   * @returns Resolves once the stream is open; rejects when it cannot be opened.
   * @throws {McpError} When the agent interface refuses the stream.
   */
  const open = (projectId: string, project: ProjectStream, auth: AuthInfo | undefined): Promise<void> => {
    cancelRetry(project);
    project.opening ??= connect(projectId, project, auth).finally(() => {
      project.opening = null;
    });
    return project.opening;
  };

  /**
   * Connects a project's event stream and forwards its file changes until it ends, then reopens it while
   * files are still followed: with the token held, or, when none is, with the next request's credentials.
   *
   * @param projectId - The project whose events are followed.
   * @param project - Its stream.
   * @param auth - Credentials of the request being served, if any.
   * @returns Resolves once the stream is open; rejects when it cannot be opened.
   * @throws {McpError} When the agent interface refuses the stream.
   */
  const connect = async (projectId: string, project: ProjectStream, auth: AuthInfo | undefined): Promise<void> => {
    if (projects.get(projectId) !== project || closed) return;
    const controller = new AbortController();
    project.controller = controller;
    project.dormant = false;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(options.streamMaxAgeMs)]);
    const response = await host.stream(`/projects/${projectId}/events`, auth, signal);
    if (response.status !== 200 || response.body === null) {
      await response.body?.cancel();
      throw readRefusal(response.status, Buffer.alloc(0));
    }
    project.failures = 0;
    // Nothing repeats what changed while no stream was open, so whoever follows a file reads it again.
    if (project.opened) for (const fileId of project.files) announceUpdate(projectId, fileId);
    project.opened = true;
    let revoked = false;
    void readEvents(response.body, (name, data) => {
      if (revoked) return;
      if (name === 'access-revoked') {
        revoked = true;
        project.files.clear();
        drop(projectId);
        host.accessEnded();
        return;
      }
      if (name !== 'file-changed') return;
      const fileId = changedFile(data);
      if (fileId !== null && project.files.has(fileId)) {
        announceUpdate(projectId, fileId);
      }
    })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) logger.debug({ err: error instanceof Error ? error.message : 'unknown' }, 'an agent event stream ended');
      })
      .finally(() => {
        if (revoked || closed || controller.signal.aborted || projects.get(projectId) !== project || project.files.size === 0) return;
        retryLater(projectId, project);
      });
  };

  /**
   * Has an ended stream reopened after a pause, unless a request opens it first.
   *
   * @param projectId - The project whose stream ended.
   * @param project - Its stream.
   */
  const retryLater = (projectId: string, project: ProjectStream): void => {
    cancelRetry(project);
    project.retry = setTimeout(() => {
      project.retry = null;
      reopen(projectId, project);
    }, RECONNECT_DELAY_MS);
    project.retry.unref();
  };

  /**
   * Reopens an ended stream with the token held; after repeated failures it waits for credentials.
   *
   * @param projectId - The project whose stream ended.
   * @param project - Its stream.
   */
  const reopen = (projectId: string, project: ProjectStream): void => {
    if (closed || projects.get(projectId) !== project || project.files.size === 0) return;
    open(projectId, project, undefined).catch(() => {
      project.failures += 1;
      project.dormant = true;
      if (project.failures < MAX_RECONNECT_FAILURES) retryLater(projectId, project);
    });
  };

  server.server.setRequestHandler(ListResourcesRequestSchema, () => ({ resources: [] }));
  server.server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
    resourceTemplates: host.projects().map((projectId) => ({
      uriTemplate: `asciidocollab://projects/${projectId}/files/{fileId}`,
      name: `files of project ${projectId}`,
      description: 'A file of the project: text as AsciiDoc, marked untrusted; a binary file as base64 with its stored type.',
    })),
  }));
  server.server.setRequestHandler(ReadResourceRequestSchema, async (request, extra) => {
    const { uri } = request.params;
    const { projectId, fileId } = fileOf(uri);
    const response = await host.call({ method: 'GET', path: `/projects/${projectId}/files/${fileId}` }, extra.authInfo);
    if (response.status !== 200) throw readRefusal(response.status, response.body);
    const contentType = response.headers.get('content-type') ?? 'application/octet-stream';
    const version = response.headers.get('etag');
    if (!(version ?? '').includes('sha256:') && contentType.toLowerCase().startsWith('text/')) {
      return {
        contents: [
          { uri, mimeType: 'text/asciidoc', text: response.body.toString('utf8'), _meta: { untrusted: true, version, lines: response.headers.get('agent-lines') } },
        ],
      };
    }
    const limit = host.uploadLimit();
    if (response.body.length > limit) {
      throw new McpError(ErrorCode.InvalidRequest, `The file is larger than the upload limit of ${limit} bytes`);
    }
    return { contents: [{ uri, mimeType: contentType.split(';', 1)[0]?.trim() ?? 'application/octet-stream', blob: response.body.toString('base64') }] };
  });
  server.server.setRequestHandler(SubscribeRequestSchema, async (request, extra) => {
    const { projectId, fileId } = fileOf(request.params.uri);
    const known = projects.get(projectId);
    if (known?.files.has(fileId) === true) return {};
    if (subscriptionCount() >= options.maxSubscriptions) {
      throw new McpError(ErrorCode.InvalidRequest, `At most ${options.maxSubscriptions} subscriptions per session`);
    }
    const project = known ?? { files: new Set<string>(), controller: null, opening: null, opened: false, dormant: false, failures: 0, retry: null };
    project.files.add(fileId);
    projects.set(projectId, project);
    // A stream that was open gets reopened by itself; everyone who follows the project before that waits to hear.
    if (project.opened) return {};
    try {
      await open(projectId, project, extra.authInfo);
    } catch (error) {
      if (projects.get(projectId) === project) drop(projectId);
      throw error instanceof McpError ? error : new McpError(ErrorCode.InternalError, 'The agent event stream could not be opened');
    }
    return {};
  });
  server.server.setRequestHandler(UnsubscribeRequestSchema, (request) => {
    const { projectId, fileId } = fileOf(request.params.uri);
    const project = projects.get(projectId);
    project?.files.delete(fileId);
    if (project?.files.size === 0) drop(projectId);
    return {};
  });

  return {
    resume(auth) {
      for (const [projectId, project] of projects) {
        if (!project.dormant) continue;
        const retrying = cancelRetry(project);
        project.failures = 0;
        open(projectId, project, auth).catch(() => {
          project.dormant = true;
          if (retrying && projects.get(projectId) === project) retryLater(projectId, project);
        });
      }
    },
    close() {
      closed = true;
      for (const projectId of projects.keys()) drop(projectId);
    },
  };
}
