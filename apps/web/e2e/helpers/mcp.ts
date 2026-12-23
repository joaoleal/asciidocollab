import { createServer } from 'node:http';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { expect } from '@playwright/test';
import { dpopProof } from './agent';
import type { DemoAgent } from './agent';

/**
 * An assistant's side of the MCP server, for the real MCP SDK client.
 *
 * The assistant knows one public address, as it does in production, where the edge sends `/mcp` to the MCP
 * server and the authorization server's paths to the API. The e2e stacks have no edge, so `edgeAddress`
 * picks the server a request travels to; every proof and every advertised address still names the public one.
 */

/** Where the MCP server listens. */
const MCP_ORIGIN = `http://127.0.0.1:${process.env.ASCIIDOCOLLAB_MCP_PORT ?? '4005'}`;

/**
 * The address a public URL is served at in this stack, as the production edge would route it.
 *
 * @param agent - Knows the public base URL and the API's address.
 * @param url - A public URL, such as one a metadata document names.
 * @returns The URL to send the request to.
 * @throws {Error} When the URL is not under the public base URL: an assistant could not reach it either.
 */
export function edgeAddress(agent: DemoAgent, url: string | URL): string {
  const { origin, pathname, search } = new URL(url);
  if (origin !== agent.issuer) throw new Error(`${origin} is not the public address ${agent.issuer}`);
  return `${pathname === '/mcp' ? MCP_ORIGIN : agent.api}${pathname}${search}`;
}

/**
 * Makes the `fetch` the MCP SDK sends its requests with. The SDK signs no DPoP proofs, so this adds what an
 * assistant that supports them does: a proof on every token request, on every request carrying the access
 * token, and again with the server's nonce when it asks for one.
 *
 * @param agent - The agent whose key signs.
 * @param accessToken - The token every request carries, or nothing before there is one.
 * @returns The `fetch` to hand to the SDK.
 */
export function agentFetch(agent: DemoAgent, accessToken?: string): FetchLike {
  return async (url, init) => {
    const { pathname } = new URL(url);
    for (let attempt = 0; ; attempt += 1) {
      const headers = new Headers(init?.headers);
      if (accessToken !== undefined) headers.set('authorization', `DPoP ${accessToken}`);
      if (accessToken !== undefined || pathname === '/oauth/token') {
        headers.set('dpop', dpopProof(agent, init?.method ?? 'GET', pathname, accessToken));
      }
      const response = await fetch(edgeAddress(agent, url), { ...init, headers });
      agent.nonce = response.headers.get('dpop-nonce') ?? agent.nonce;
      if (response.ok || attempt > 0) return response;
      const refusal = await response.clone().text();
      if (!refusal.includes('use_dpop_nonce')) return response;
    }
  };
}

/** The loopback address an assistant receives its authorization answer on. */
export interface CallbackListener {
  /** The redirect URI to register, on a free port of this machine. */
  readonly redirectUri: string;
  /** The parameters the browser brought back, once it came. */
  readonly received: Promise<URLSearchParams>;
  /**
   * Stops listening.
   *
   * @returns Once the port is free again.
   */
  close(): Promise<void>;
}

/**
 * Listens on `http://localhost:<port>/callback` for one authorization answer, as a command-line assistant does.
 *
 * @returns The listener, already accepting connections.
 * @throws {Error} When no port could be opened.
 */
export async function listenForCallback(): Promise<CallbackListener> {
  const answer = Promise.withResolvers<URLSearchParams>();
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? '/', 'http://localhost');
    if (pathname !== '/callback') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Assistant</title><p>You can close this page.</p>');
    answer.resolve(searchParams);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, 'localhost', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the callback listener has no port');
  return {
    redirectUri: `http://localhost:${address.port}/callback`,
    received: answer.promise,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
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
