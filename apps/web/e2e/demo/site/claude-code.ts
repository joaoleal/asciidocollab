import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { TERMINAL_PAGE, Terminal } from './terminal';

/**
 * Claude Code itself, for the clip about assistants: the program installed on this computer, in an empty
 * profile without an account. It adds the server, signs in and calls the tools as it does for anyone. Only
 * what the model would answer is written here, so a recording costs nothing and comes out the same every time.
 */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000';
const MCP_URL = `http://127.0.0.1:${process.env.ASCIIDOCOLLAB_MCP_PORT ?? '4005'}`;
const WEB_PORT = '3100';
/** As long as the web server's port, so that replacing one with the other keeps every length. */
const EDGE_PORT = '3190';
const EDGE_URL = `http://localhost:${EDGE_PORT}`;
/** The server's address on screen. */
const SHOWN_URL = 'https://docs.example.com';
const API_KEY = 'recording-without-an-account';
/** The empty profile, outside any repository, and its name on screen: as long, so that no line breaks elsewhere. */
const HOME = path.join('/tmp', 'ana-r');
const SHOWN_HOME = '/home/ana';
const PROJECT = path.join(HOME, 'guide');
const OPENED = path.join(HOME, 'opened.txt');

/** One part of an answer: something it says, or a tool of the server it calls. */
export type Block = { readonly say: string } | { readonly tool: string; readonly input: object };

/** One answer of the model. */
export interface Round {
  /** Wait for {@link ClaudeCode.goOn} first, so that the clip can show where the answer takes effect. */
  readonly waits?: boolean;
  /**
   * Gives the answer.
   *
   * @param results - What the tools have answered so far, as JSON.
   * @returns The answer's parts.
   */
  readonly answer: (results: string) => Block[];
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function bodyOf(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** A member of a parsed JSON value, or undefined. */
function member(value: unknown, name: string): unknown {
  return value !== null && typeof value === 'object' ? Reflect.get(value, name) : undefined;
}

/** Sends an answer the way the model's API streams one, at a pace a person can follow. */
async function stream(response: ServerResponse, model: unknown, blocks: Block[]): Promise<void> {
  const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const usage = { input_tokens: 900, output_tokens: 60 };
  send('message_start', { message: { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage } });
  await sleep(500);
  for (const [index, block] of blocks.entries()) {
    if ('say' in block) {
      send('content_block_start', { index, content_block: { type: 'text', text: '' } });
      for (const word of block.say.split(/(?<= )/)) {
        send('content_block_delta', { index, delta: { type: 'text_delta', text: word } });
        await sleep(45);
      }
    } else {
      send('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${Date.now()}${index}`, name: `mcp__asciidocollab__${block.tool}`, input: {} } });
      send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
    }
    send('content_block_stop', { index });
  }
  send('message_delta', { delta: { stop_reason: blocks.some((block) => 'tool' in block) ? 'tool_use' : 'end_turn', stop_sequence: null }, usage });
  send('message_stop', {});
  response.end();
}

/** Listens on this computer only. */
async function listening(port: number, handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>): Promise<Server> {
  const server = createServer((request, response) => {
    handler(request, response).catch((error: unknown) => {
      if (!response.headersSent) response.writeHead(502);
      response.end(String(error));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, 'localhost', resolve);
  });
  return server;
}

/** Text with one port of this computer's in place of another, in plain and in encoded addresses. */
function renamed(text: string, from: string, to: string): string {
  return text.replaceAll(`localhost:${from}`, `localhost:${to}`).replaceAll(`localhost%3A${from}`, `localhost%3A${to}`);
}

/**
 * Joins the web address and the MCP server under one address, as the edge does in production. The stack
 * names the web server's address everywhere, so that is replaced on the way in and out.
 */
async function throughEdge(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const target = renamed(request.url ?? '/', EDGE_PORT, WEB_PORT);
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (typeof value === 'string' && !['host', 'connection', 'content-length', 'accept-encoding'].includes(name)) headers.set(name, value);
  }
  const body = await bodyOf(request);
  const stop = new AbortController();
  response.on('close', () => stop.abort());
  const answer = await fetch(`${target.startsWith('/mcp') ? MCP_URL : API_URL}${target}`, {
    method: request.method,
    headers,
    body: body.length > 0 ? renamed(body.toString('utf8'), EDGE_PORT, WEB_PORT) : undefined,
    redirect: 'manual',
    signal: stop.signal,
  });
  const sent: Record<string, string> = {};
  for (const [name, value] of answer.headers) {
    if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(name)) sent[name] = renamed(value, WEB_PORT, EDGE_PORT);
  }
  response.writeHead(answer.status, sent);
  response.flushHeaders();
  const text = new TextDecoder();
  for await (const chunk of answer.body ?? []) response.write(renamed(text.decode(chunk, { stream: true }), WEB_PORT, EDGE_PORT));
  response.end();
}

/** Claude Code in a terminal, and the page that shows it. */
export class ClaudeCode {
  private readonly terminal = new Terminal('asciidocollab-site-video');
  private readonly servers: Server[] = [];
  private readonly gates: (() => void)[] = [];
  private round = 0;

  private constructor(private readonly rounds: readonly Round[]) {}

  /** The address of the page that shows the terminal. */
  readonly pageUrl = `${EDGE_URL}/terminal/`;

  /**
   * Opens a terminal with an empty profile.
   *
   * @param rounds - What the model answers, in order.
   * @returns The terminal, with nothing running in it yet.
   */
  static async open(rounds: readonly Round[]): Promise<ClaudeCode> {
    const claude = new ClaudeCode(rounds);
    const program = path.dirname(execFileSync('which', ['claude'], { encoding: 'utf8' }).trim());
    rmSync(HOME, { recursive: true, force: true });
    mkdirSync(path.join(HOME, '.claude'), { recursive: true });
    mkdirSync(path.join(HOME, 'bin'));
    mkdirSync(PROJECT);
    // The program opens the browser with this: the clip opens the page in the person's own window.
    for (const name of ['xdg-open', 'open']) {
      writeFileSync(path.join(HOME, 'bin', name), `#!/bin/sh\nprintf '%s' "$1" > '${OPENED}'\n`);
      chmodSync(path.join(HOME, 'bin', name), 0o755);
    }
    const project = realpathSync(PROJECT);
    writeFileSync(path.join(HOME, '.claude.json'), JSON.stringify({
      hasCompletedOnboarding: true,
      hasSeenAutoDefaultNudge: true,
      customApiKeyResponses: { approved: [API_KEY.slice(-20)], rejected: [] },
      projects: { [project]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
    }));
    writeFileSync(path.join(HOME, '.claude/settings.json'), JSON.stringify({ theme: 'dark', permissions: { defaultMode: 'default', allow: ['mcp__asciidocollab'] } }));

    writeFileSync(path.join(HOME, '.bashrc'), "PS1='$ '\n");
    const model = await listening(0, (request, response) => claude.answerModel(request, response));
    claude.servers.push(model, await listening(Number(EDGE_PORT), (request, response) => claude.serve(request, response)));
    const address = model.address();
    if (address === null || typeof address === 'string') throw new Error('The answers have no port.');
    claude.terminal.start(project, {
      HOME,
      PATH: `${path.join(HOME, 'bin')}:${program}:/usr/bin:/bin`,
      BROWSER: path.join(HOME, 'bin/xdg-open'),
      DISPLAY: ':0',
      ANTHROPIC_BASE_URL: `http://localhost:${address.port}`,
      ANTHROPIC_API_KEY: API_KEY,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DISABLE_AUTOUPDATER: '1',
      ENABLE_TOOL_SEARCH: 'false',
    });
    return claude;
  }

  private async answerModel(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const sent = await bodyOf(request);
    if (request.method !== 'POST' || !request.url?.startsWith('/v1/messages')) {
      response.writeHead(request.method === 'HEAD' ? 200 : 404).end();
      return;
    }
    if (request.url.includes('count_tokens')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":900}');
      return;
    }
    const body: unknown = JSON.parse(sent.toString('utf8'));
    const tools = member(body, 'tools');
    // Requests of the program's own, such as a title for the session, carry no tools.
    if (!Array.isArray(tools) || tools.length === 0) return stream(response, member(body, 'model'), [{ say: 'A guide to AsciiDoc' }]);
    const round = this.rounds[this.round++];
    if (!round) throw new Error('The assistant was asked more than the clip has answers for.');
    if (round.waits) await new Promise<void>((resolve) => this.gates.push(resolve));
    await stream(response, member(body, 'model'), round.answer(JSON.stringify(member(body, 'messages'))));
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.url === '/terminal/') response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(TERMINAL_PAGE);
    else if (request.url === '/terminal/screen') {
      const html = await this.terminal.html();
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(html.replaceAll(EDGE_URL, SHOWN_URL).replaceAll(encodeURIComponent(EDGE_URL), encodeURIComponent(SHOWN_URL)).replaceAll(HOME, SHOWN_HOME));
    } else await throughEdge(request, response);
  }

  /** Pastes the command that adds the server, as the account page gives it, and runs it. */
  async addServer(): Promise<void> {
    this.terminal.paste(`claude mcp add --transport http asciidocollab ${EDGE_URL}/mcp`);
    await sleep(900);
    this.terminal.press('Enter');
    await this.shows('Added HTTP MCP server');
  }

  /**
   * Types a line as a person does, and sends it.
   *
   * @param line - The line.
   */
  async say(line: string): Promise<void> {
    for (const character of line) {
      this.terminal.put(character);
      await sleep(character === ' ' ? 90 : 38);
    }
    await sleep(450);
    this.terminal.press('Enter');
  }

  /** Lets the answer that waits go on, once the model was asked for it. */
  async goOn(): Promise<void> {
    await expect.poll(() => this.gates.length, { timeout: 30_000, intervals: [50] }).toBeGreaterThan(0);
    this.gates.shift()?.();
  }

  /** Presses Enter. */
  confirm(): void {
    this.terminal.press('Enter');
  }

  /**
   * Waits for text on the screen.
   *
   * @param text - The text.
   */
  async shows(text: string | RegExp): Promise<void> {
    await expect.poll(() => this.terminal.text(), { timeout: 20_000, intervals: [100] }).toMatch(text);
  }

  /**
   * The page the program opened in the browser to sign in.
   *
   * @returns Its address on this stack.
   */
  async signInPage(): Promise<string> {
    await expect.poll(() => existsSync(OPENED), { timeout: 30_000 }).toBe(true);
    const opened = readFileSync(OPENED, 'utf8').replace(EDGE_URL, API_URL);
    return renamed(opened, EDGE_PORT, WEB_PORT);
  }

  /**
   * Brings the browser's answer back to the program under the address it signed in at.
   *
   * @param page - The page the person answers on.
   */
  async returnsFrom(page: Page): Promise<void> {
    await page.route(/^http:\/\/(localhost|127\.0\.0\.1):\d+\/callback\?/, (route) => route.continue({ url: renamed(route.request().url(), WEB_PORT, EDGE_PORT) }));
  }

  /** Ends the terminal and its servers. */
  async close(): Promise<void> {
    this.terminal.stop();
    for (const server of this.servers) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    rmSync(HOME, { recursive: true, force: true });
  }
}
