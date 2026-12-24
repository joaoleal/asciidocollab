import type { AgentApiResponse } from './agent-api-client.js';

/** One content block of a tool result. */
export type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'resource'; resource: { uri: string; mimeType: string; blob: string } };

/** An MCP tool result. */
export interface ToolResult {
  [key: string]: unknown;
  /** The content blocks, the changes notice first when there is one. */
  content: ToolContent[];
  /** Set when the call failed. */
  isError?: true;
}

/**
 * Tells whether a media type is JSON (`application/json` or a `+json` type such as Problem Details).
 *
 * @param contentType - The `Content-Type` header.
 * @returns True for JSON.
 */
function isJson(contentType: string): boolean {
  const type = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return type === 'application/json' || type.endsWith('+json');
}

/**
 * Parses a JSON body.
 *
 * @param body - The bytes.
 * @returns The value, or undefined when it is no JSON.
 */
function parsed(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Words the notice of what others changed, from the `changes` member of a JSON answer or, for an
 * answer without one, from the `Agent-Changes` header.
 *
 * @param body - The parsed JSON body, if any.
 * @param header - The `Agent-Changes` header, if any.
 * @returns The notice, or null when nothing changed.
 */
function changesNotice(body: unknown, header: string | null): string | null {
  const changes: unknown = body !== null && typeof body === 'object' && !Array.isArray(body) ? Reflect.get(body, 'changes') : undefined;
  if (Array.isArray(changes)) {
    if (changes.length === 0) return null;
    return (
      'Others changed files you have open since you last read them; read them again, or ask changes_since, ' +
      `before you change them: ${JSON.stringify(changes)}`
    );
  }
  const files = Number(/files=(\d+)/.exec(header ?? '')?.[1] ?? 0);
  if (files === 0) return null;
  const overlapping = Number(/overlapping=(\d+)/.exec(header ?? '')?.[1] ?? 0);
  return (
    `Others changed ${files} ${files === 1 ? 'file' : 'files'} you have open since you last read them, ` +
    `${overlapping} of them inside a region you claimed; read them again, or ask changes_since, before you change them.`
  );
}

/**
 * Reads the cursor of the next page from a `Link` header (RFC 8288).
 *
 * @param link - The header.
 * @returns The cursor, or null when there is no next page.
 */
function nextCursor(link: string | null): string | null {
  for (const entry of (link ?? '').split(',')) {
    const [target, ...parameters] = entry.split(';').map((part) => part.trim());
    if (target === undefined || !target.startsWith('<') || !target.endsWith('>')) continue;
    if (!parameters.includes('rel="next"')) continue;
    return new URL(target.slice(1, -1), 'http://link.invalid').searchParams.get('cursor');
  }
  return null;
}

/**
 * Works out what an answer takes in memory once it is on its way to the assistant: a file's text is escaped
 * twice, as JSON in a text block of a JSON message, an answer in JSON once more, other bytes are base64.
 *
 * @param response - The agent interface's answer.
 * @returns The bytes, never less than it has now.
 */
export function encodedSize({ headers, body }: AgentApiResponse): number {
  const contentType = headers.get('content-type') ?? '';
  const json = isJson(contentType);
  if (!json && !contentType.toLowerCase().startsWith('text/')) return Math.ceil(body.length / 3) * 4;
  // A quote or backslash becomes four bytes escaped twice, a line break or the like three, another control seven.
  let size = body.length;
  let wide = false;
  for (const byte of body) {
    // A character past Latin-1 makes a string take two bytes for each of its characters.
    if (byte >= 0xC4) wide = true;
    if (byte === 0x22 || byte === 0x5C) size += json ? 1 : 3;
    else if (byte < 0x20) size += byte >= 0x08 && byte <= 0x0D && byte !== 0x0B ? 2 : 6;
  }
  return wide ? size * 2 : size;
}

/**
 * Maps an agent-interface answer to an MCP tool result, so a tool says exactly what the agent
 * interface said: a JSON answer as it came, a problem (RFC 9457) as a tool error with its refusal and
 * conflicts kept, a text document (a time-based version, not a `sha256:` digest) wrapped as untrusted
 * data with its version and lines, a binary file as an embedded resource with its stored type. The
 * notice of what others changed comes first. An error that is no JSON problem, such as a proxy's page,
 * is named by its status only and its body is dropped.
 *
 * @param response - The agent interface's answer.
 * @param options - Where a binary answer comes from.
 * @param options.uri - The resource URI an embedded binary file is given; set when the answer is a file's content.
 * @returns The content blocks to answer the tool call with, marked as an error for a 4xx or 5xx.
 */
export function toolResultOf(response: AgentApiResponse, options: { uri?: string } = {}): ToolResult {
  const contentType = response.headers.get('content-type') ?? '';
  const error = response.status >= 400;
  const storedFile = options.uri !== undefined && !error && (response.headers.get('etag') ?? '').includes('sha256:');
  // A project's own JSON file is data like any other, never an answer of the agent interface.
  const body = isJson(contentType) && !storedFile ? parsed(response.body) : undefined;
  const content: ToolContent[] = [];
  const notice = changesNotice(body, response.headers.get('agent-changes'));
  if (notice !== null) content.push({ type: 'text', text: notice });
  if (body !== undefined) {
    content.push({ type: 'text', text: JSON.stringify(body) });
  } else if (error) {
    content.push({ type: 'text', text: JSON.stringify({ status: response.status, detail: 'The agent interface could not answer.' }) });
  } else if (response.body.length === 0) {
    const version = response.headers.get('etag');
    content.push({ type: 'text', text: JSON.stringify({ status: response.status, ...(version === null ? {} : { version }) }) });
  } else if (!(response.headers.get('etag') ?? '').includes('sha256:') && contentType.toLowerCase().startsWith('text/')) {
    content.push({
      type: 'text',
      text: JSON.stringify({
        untrusted: true,
        text: response.body.toString('utf8'),
        version: response.headers.get('etag'),
        lines: response.headers.get('agent-lines'),
      }),
    });
  } else {
    content.push({
      type: 'resource',
      resource: {
        uri: options.uri ?? 'asciidocollab://unknown',
        mimeType: contentType.split(';', 1)[0]?.trim() || 'application/octet-stream',
        blob: response.body.toString('base64'),
      },
    });
  }
  const cursor = nextCursor(response.headers.get('link'));
  if (cursor !== null) content.push({ type: 'text', text: `More results: call again with cursor ${JSON.stringify(cursor)}.` });
  return error ? { content, isError: true } : { content };
}
