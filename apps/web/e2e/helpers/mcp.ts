import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { expect } from '@playwright/test';

/**
 * An assistant's side of the MCP server, for the real MCP SDK client.
 *
 * The assistant knows one public address, as it does in production, where the edge sends `/mcp` to the MCP
 * server and the authorization server's paths to the API. The e2e stacks have no edge, so `edgeAddress`
 * picks the server a request travels to; every advertised address still names the public one.
 */

/** The API address the specs reach. */
const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';

/** Where the MCP server listens. */
const MCP_ORIGIN = `http://127.0.0.1:${process.env.ASCIIDOCOLLAB_MCP_PORT ?? '4005'}`;

/**
 * The address a public URL is served at in this stack, as the production edge would route it.
 *
 * @param issuer - The public base URL.
 * @param url - A public URL, such as one a metadata document names.
 * @returns The URL to send the request to.
 * @throws {Error} When the URL is not under the public base URL: an assistant could not reach it either.
 */
export function edgeAddress(issuer: string, url: string | URL): string {
  const { origin, pathname, search } = new URL(url);
  if (origin !== issuer) throw new Error(`${origin} is not the public address ${issuer}`);
  return `${pathname === '/mcp' ? MCP_ORIGIN : API_URL}${pathname}${search}`;
}

/**
 * Makes the `fetch` the MCP SDK sends its requests with: the SDK's own request, to the server behind the public address.
 *
 * @param issuer - The public base URL.
 * @param token - Reads the Bearer token to send, for a client that is not given an OAuth provider.
 * @returns The `fetch` to hand to the SDK.
 */
export function edgeFetch(issuer: string, token?: () => string): FetchLike {
  return async (url, init) => {
    const headers = new Headers(init?.headers);
    if (token !== undefined) headers.set('authorization', `Bearer ${token()}`);
    return fetch(edgeAddress(issuer, url), { ...init, headers });
  };
}

/**
 * Calls an MCP tool that must succeed, and reads the JSON it answers.
 *
 * @param client - The connected MCP client.
 * @param name - The tool to call, as the server lists it.
 * @param toolArguments - What the tool is called with.
 * @returns The parsed answer.
 */
export async function callTool(client: Client, name: string, toolArguments: Record<string, unknown>): Promise<unknown> {
  const result = await client.callTool({ name, arguments: toolArguments });
  const blocks: unknown[] = Array.isArray(result.content) ? result.content : [];
  const texts = blocks.map((block): unknown => (block !== null && typeof block === 'object' ? Reflect.get(block, 'text') : undefined));
  expect(result.isError, `${name} answered ${JSON.stringify(texts)}`).not.toBe(true);
  // A notice of other people's changes, in words, may come first.
  const json = texts.find((text): text is string => typeof text === 'string' && text.startsWith('{'));
  if (json === undefined) throw new Error(`${name} answered no JSON: ${JSON.stringify(texts)}`);
  return JSON.parse(json);
}
