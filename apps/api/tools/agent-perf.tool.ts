/**
 * @file Measures the agent interface against its performance targets on a running stack. It is a tool, not a
 * test: it asserts nothing in CI, and it prints what it measured beside each target.
 *
 * - Reading a 1 MiB file: p95 under 300 ms.
 * - An anchored edit batch of 100 changes: p95 under 500 ms.
 * - Presence: a person sees an agent connect and disconnect within 5 s, in the list of the project's active
 *   agents the project header shows, re-read on each `agents-changed` event as the browser does. The agent
 *   connects by opening its event stream, which lists it as connected until the stream closes. The
 *   editor's "editing" badge comes over collab awareness, which only a browser shows; the presence e2e
 *   spec holds it to the same 5 s.
 *
 * It needs a project whose agent policy allows direct edits (so a connected git repository), an agent
 * connected to it with `pnpm agent:demo connect --device --scope "projects:read files:read files:write"`
 * and "Edit files directly" allowed, and a member of the project who signs in to create the two files it
 * measures on, to watch the project's events as a person's browser does, and to delete the files after.
 *
 * Run from `apps/api` with `pnpm tool:agent-perf --project <id> --email <member's email>`, the member's
 * password in `ASCIIDOCOLLAB_AGENT_PERF_PASSWORD`. Options: `--api <url>` (default
 * `ASCIIDOCOLLAB_AGENT_DEMO_API` or `http://localhost:4000`), `--state <file>` (the `agent:demo` state),
 * `--reads <n>` (50), `--batches <n>` (30), `--presence <n>` (5). The exit code is 1 when a target is missed.
 */
import { createHash, createPrivateKey, randomUUID, sign } from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

/** Bytes of the file the read is measured on. */
const READ_BYTES = 1_048_576;

/** Changes in one measured edit batch. */
const BATCH_CHANGES = 100;

/** How long a person may wait to see an agent come or go, in ms; past it the run counts as missed. */
const PRESENCE_TIMEOUT_MS = 15_000;

/** What the `agent:demo` tool keeps between runs, as far as this tool reads and renews it. */
interface AgentState {
  /** The client the agent is registered as. */
  clientId?: string;
  /** The agent's private key. */
  privateJwk?: JsonWebKey;
  /** The current access token. */
  accessToken?: string;
  /** When the access token expires, in epoch seconds. */
  accessExpiresAt?: number;
  /** The current refresh token. */
  refreshToken?: string;
}

/** The agent's side of the run: where it sends requests, its key and tokens. */
interface Agent {
  /** Base URL of the API. */
  readonly api: string;
  /** The public base URL every proof's `htu` starts with. */
  readonly issuer: string;
  /** The token endpoint's path. */
  readonly tokenPath: string;
  /** The state file, rewritten when a token is renewed. */
  readonly statePath: string;
  /** The key, tokens and client. */
  readonly state: AgentState;
  /** The last nonce the server sent. */
  nonce: string | null;
}

/** The person's side of the run: a signed-in browser session. */
interface Person {
  /** Base URL of the API. */
  readonly api: string;
  /** The session cookie. */
  readonly cookie: string;
}

/** One measured target. */
interface Measured {
  /** What was measured. */
  readonly name: string;
  /** Every run's duration, in ms. */
  readonly durations: number[];
  /** The statistic the target applies to. */
  readonly statistic: 'p95' | 'max';
  /** The target, in ms. */
  readonly targetMs: number;
}

/**
 * Writes a line to standard output: the tool's output is what its user asked for.
 *
 * @param line - The text to print.
 */
function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

/**
 * Encodes bytes or text as unpadded base64url, as JWS wants.
 *
 * @param value - What to encode.
 * @returns Its base64url form.
 */
function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

/**
 * Signs a DPoP proof for one request with the agent's key.
 *
 * @param agent - The key and the issuer.
 * @param method - The HTTP method.
 * @param requestPath - The path, without query.
 * @param accessToken - The access token the request carries; absent at the token endpoint.
 * @returns The compact JWS.
 * @throws {Error} When the state holds no key.
 */
function dpopProof(agent: Agent, method: string, requestPath: string, accessToken?: string): string {
  const jwk = agent.state.privateJwk;
  if (jwk === undefined) throw new Error('The agent has no key: connect it with `pnpm agent:demo connect --device` first.');
  const { kty, crv, x, y } = jwk;
  const header = { typ: 'dpop+jwt', alg: 'ES256', jwk: { kty, crv, x, y } };
  const claims = {
    jti: randomUUID(),
    htm: method,
    htu: `${agent.issuer}${requestPath}`,
    iat: Math.floor(Date.now() / 1000),
    ...(agent.nonce === null ? {} : { nonce: agent.nonce }),
    ...(accessToken === undefined ? {} : { ath: base64url(createHash('sha256').update(accessToken).digest()) }),
  };
  const input = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(claims))}`;
  const key = createPrivateKey({ key: jwk, format: 'jwk' });
  return `${input}.${base64url(sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }))}`;
}

/**
 * Sends one request with a fresh proof, and once more when the server asks for its nonce.
 *
 * @param agent - Where to send it, and the key.
 * @param method - The HTTP method.
 * @param requestPath - Path under the API, also the end of the proof's `htu`.
 * @param init - Extra headers and a body.
 * @param init.headers - Extra headers.
 * @param init.body - The body, if any.
 * @param accessToken - The access token, for an agent interface call.
 * @returns The answer.
 */
async function withProof(
  agent: Agent,
  method: string,
  requestPath: string,
  init: { headers?: Record<string, string>; body?: string },
  accessToken?: string,
): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    const headers: Record<string, string> = {
      ...init.headers,
      dpop: dpopProof(agent, method, requestPath, accessToken),
      ...(accessToken === undefined ? {} : { authorization: `DPoP ${accessToken}` }),
    };
    const response = await fetch(`${agent.api}${requestPath}`, { method, headers, body: init.body });
    agent.nonce = response.headers.get('dpop-nonce') ?? agent.nonce;
    const challenged = (response.headers.get('www-authenticate') ?? '').includes('use_dpop_nonce');
    const body = response.status === 400 ? await response.clone().text() : '';
    const asked = body.includes('use_dpop_nonce');
    if ((!challenged && !asked) || attempt > 0) return response;
  }
}

/**
 * The access token to use now, renewed through the refresh token when less than a minute of it is left.
 *
 * @param agent - Holds the tokens, and saves renewed ones.
 * @returns A token with at least a minute of life left.
 * @throws {Error} When the agent is not connected or the renewal is refused.
 */
async function accessToken(agent: Agent): Promise<string> {
  const { accessToken: token, accessExpiresAt, refreshToken, clientId } = agent.state;
  if (token === undefined || accessExpiresAt === undefined) throw new Error('The agent is not connected: run `pnpm agent:demo connect --device`.');
  if (accessExpiresAt - Math.floor(Date.now() / 1000) >= 60) return token;
  if (refreshToken === undefined || clientId === undefined) throw new Error('The agent holds no refresh token.');
  const response = await withProof(agent, 'POST', agent.tokenPath, {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId }).toString(),
  });
  const answer: { access_token?: string; expires_in?: number; refresh_token?: string; error?: string } = await response.json();
  if (answer.access_token === undefined) throw new Error(`The refresh was refused: ${answer.error ?? response.status}`);
  agent.state.accessToken = answer.access_token;
  agent.state.accessExpiresAt = Math.floor(Date.now() / 1000) + (answer.expires_in ?? 0);
  if (answer.refresh_token !== undefined) agent.state.refreshToken = answer.refresh_token;
  await writeFile(agent.statePath, JSON.stringify(agent.state, null, 2), { mode: 0o600 });
  return answer.access_token;
}

/**
 * Calls the agent interface and refuses any answer but the expected one.
 *
 * @param agent - Whose key signs and whose token is sent.
 * @param method - The HTTP method.
 * @param requestPath - Path under the API, also the end of the proof's `htu`.
 * @param expected - The status the call must answer.
 * @param json - A JSON body, if any.
 * @returns The answer, its body read.
 * @throws {Error} When the status differs.
 */
async function agentCall(
  agent: Agent,
  method: string,
  requestPath: string,
  expected: number,
  json?: unknown,
): Promise<{ response: Response; text: string }> {
  const init = json === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(json) };
  const response = await withProof(agent, method, requestPath, init, await accessToken(agent));
  const text = await response.text();
  if (response.status !== expected) throw new Error(`${method} ${requestPath} answered ${response.status}: ${text.slice(0, 300)}`);
  return { response, text };
}

/**
 * Calls a browser route as the signed-in person and refuses a failed answer.
 *
 * @param person - The session.
 * @param method - The HTTP method.
 * @param requestPath - Path of the browser route under the API.
 * @param body - A JSON value, or text sent as `text/plain`.
 * @returns The answer's body, parsed when it is JSON.
 * @throws {Error} When the answer is not a success.
 */
async function personCall(person: Person, method: string, requestPath: string, body?: unknown): Promise<unknown> {
  const headers: Record<string, string> = { cookie: person.cookie };
  let payload: string | undefined;
  if (typeof body === 'string') {
    headers['content-type'] = 'text/plain';
    payload = body;
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const response = await fetch(`${person.api}${requestPath}`, { method, headers, body: payload });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${requestPath} answered ${response.status}: ${text.slice(0, 300)}`);
  return text === '' ? null : JSON.parse(text);
}

/**
 * Reads a string member of a JSON object.
 *
 * @param value - The parsed body.
 * @param name - The member whose string value is wanted.
 * @returns Its value.
 * @throws {Error} When it is no string.
 */
function stringMember(value: unknown, name: string): string {
  const member: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;
  if (typeof member !== 'string') throw new Error(`The answer has no "${name}".`);
  return member;
}

/**
 * Reads the content version an `ETag` carries.
 *
 * @param response - The answer.
 * @returns The content version the agent read.
 * @throws {Error} When the answer has none.
 */
function versionOf(response: Response): number {
  const version = Number((response.headers.get('etag') ?? '').replaceAll('"', '').replace(/^W\//, ''));
  if (!Number.isFinite(version) || version <= 0) throw new Error('The answer carries no version.');
  return version;
}

/**
 * Times one piece of work.
 *
 * @param work - What to time.
 * @returns How long it took, in ms.
 */
async function timed(work: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  await work();
  return performance.now() - started;
}

/**
 * The value under which the given share of the sorted values lies (nearest rank).
 *
 * @param durations - The values.
 * @param share - The share, such as 0.95.
 * @returns The nearest-rank value at that share.
 */
function percentile(durations: number[], share: number): number {
  const sorted = durations.toSorted((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? Number.NaN;
}

/**
 * Follows a person's project event stream and counts the `agents-changed` events, as a browser's
 * header list, file tree and editor re-read the active agents on each.
 *
 * @param person - The session.
 * @param projectId - Whose events the person follows.
 * @returns A way to wait for the next such event, and to close the stream.
 */
async function followAgentsChanged(
  person: Person,
  projectId: string,
): Promise<{ next: (timeoutMs: number) => Promise<boolean>; close: () => void }> {
  const controller = new AbortController();
  const response = await fetch(`${person.api}/projects/${projectId}/events`, {
    headers: { cookie: person.cookie, accept: 'text/event-stream' },
    signal: controller.signal,
  });
  if (!response.ok || response.body === null) throw new Error(`The project's event stream answered ${response.status}.`);
  const waiting: (() => void)[] = [];
  let seen = 0;
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  void (async () => {
    let buffer = '';
    for (;;) {
      const chunk = await reader.read().catch(() => ({ done: true, value: '' }));
      if (chunk.done) return;
      buffer += chunk.value;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('data:') || !line.includes('"agents-changed"')) continue;
        seen += 1;
        for (const wake of waiting.splice(0)) wake();
      }
    }
  })();
  let consumed = 0;
  const next = async (timeoutMs: number): Promise<boolean> => {
    if (seen > consumed) {
      consumed = seen;
      return true;
    }
    const arrived = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      waiting.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
    consumed = seen;
    return arrived;
  };
  return { next, close: () => controller.abort() };
}

/**
 * Waits until the person's list of active agents shows the agent connected through a live stream, or no
 * longer, re-reading it on each `agents-changed` event as the browser does.
 *
 * @param person - The session.
 * @param projectId - Whose active agents are listed.
 * @param events - The person's event stream.
 * @param connected - Whether to wait for the agent to be shown connected, or for it no longer to be.
 * @returns Whether the list showed it before the timeout.
 */
async function untilShown(
  person: Person,
  projectId: string,
  events: { next: (timeoutMs: number) => Promise<boolean> },
  connected: boolean,
): Promise<boolean> {
  const deadline = performance.now() + PRESENCE_TIMEOUT_MS;
  for (;;) {
    const listed = await personCall(person, 'GET', `/projects/${projectId}/agents?active=true`);
    const rows: unknown = typeof listed === 'object' && listed !== null ? Reflect.get(listed, 'data') : [];
    // A row without an end to its active window is an agent holding a live stream.
    const shownConnected =
      Array.isArray(rows) && rows.some((row: unknown) => typeof row === 'object' && row !== null && Reflect.get(row, 'activeUntil') === null);
    if (shownConnected === connected) return true;
    const left = deadline - performance.now();
    if (left <= 0 || !(await events.next(left))) return false;
  }
}

/**
 * Signs the person in.
 *
 * @param api - Base URL of the API.
 * @param email - The member's email.
 * @param password - Their password.
 * @returns The session.
 * @throws {Error} When the sign-in is refused.
 */
async function signIn(api: string, email: string, password: string): Promise<Person> {
  const response = await fetch(`${api}/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error(`Signing in answered ${response.status}.`);
  const cookie = response.headers
    .getSetCookie()
    .map((line) => line.split(';', 1)[0] ?? '')
    .filter((pair) => pair !== '')
    .join('; ');
  return { api, cookie };
}

/**
 * Prints one measured target and tells whether it was met.
 *
 * @param measured - The runs and the target.
 * @returns Whether the target was met.
 */
function report(measured: Measured): boolean {
  const { name, durations, statistic, targetMs } = measured;
  const value = statistic === 'p95' ? percentile(durations, 0.95) : Math.max(...durations);
  const met = value < targetMs;
  say(
    `${name}: ${durations.length} runs, p50 ${percentile(durations, 0.5).toFixed(1)} ms, p95 ${percentile(durations, 0.95).toFixed(1)} ms, ` +
      `max ${Math.max(...durations).toFixed(1)} ms; target ${statistic} < ${targetMs} ms: ${met ? 'met' : 'MISSED'}`,
  );
  return met;
}

/**
 * Parses the command line, prepares the two files, measures and cleans up.
 *
 * @throws {Error} On a missing option or a failed step.
 */
async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      api: { type: 'string', default: process.env['ASCIIDOCOLLAB_AGENT_DEMO_API'] ?? 'http://localhost:4000' },
      state: { type: 'string', default: path.join(tmpdir(), 'asciidocollab-agent-demo.json') },
      project: { type: 'string' },
      email: { type: 'string', default: process.env['ASCIIDOCOLLAB_AGENT_PERF_EMAIL'] },
      reads: { type: 'string', default: '50' },
      batches: { type: 'string', default: '30' },
      presence: { type: 'string', default: '5' },
    },
  });
  const password = process.env['ASCIIDOCOLLAB_AGENT_PERF_PASSWORD'];
  const projectId = values.project;
  if (projectId === undefined || values.email === undefined || password === undefined) {
    throw new Error('Pass --project and --email, and the member password in ASCIIDOCOLLAB_AGENT_PERF_PASSWORD.');
  }
  let api = values.api;
  while (api.endsWith('/')) api = api.slice(0, -1);
  const discovery = await fetch(`${api}/.well-known/oauth-authorization-server`);
  if (!discovery.ok) throw new Error(`No authorization server at ${api} (${discovery.status}).`);
  const metadata: unknown = await discovery.json();
  const state: AgentState = JSON.parse(await readFile(values.state, 'utf8'));
  const agent: Agent = {
    api,
    issuer: stringMember(metadata, 'issuer'),
    tokenPath: new URL(stringMember(metadata, 'token_endpoint')).pathname,
    statePath: values.state,
    state,
    nonce: null,
  };
  const person = await signIn(api, values.email, password);

  const stamp = Date.now();
  const root = stringMember(await personCall(person, 'GET', `/projects/${projectId}/files`), 'id');
  const created: string[] = [];
  const createFile = async (name: string, content: string): Promise<string> => {
    const answer = await personCall(person, 'POST', `/projects/${projectId}/files`, {
      type: 'file',
      parentId: root,
      name,
      mimeType: 'text/asciidoc',
    });
    const id = stringMember(answer, 'fileNodeId');
    created.push(id);
    await personCall(person, 'PUT', `/projects/${projectId}/files/${id}/content`, content);
    return id;
  };

  const results: boolean[] = [];
  try {
    const line = 'An agent reads this line to measure how long a whole file takes to arrive.\n';
    const readFileId = await createFile(`agent-perf-${stamp}-read.adoc`, line.repeat(Math.ceil(READ_BYTES / line.length)).slice(0, READ_BYTES));
    const lineOf = (index: number, word: string) => `Line ${String(index).padStart(3, '0')} is ${word}.`;
    const batchFileId = await createFile(
      `agent-perf-${stamp}-batch.adoc`,
      `= Batch\n\n${Array.from({ length: BATCH_CHANGES }, (_, index) => lineOf(index, 'alpha')).join('\n\n')}\n`,
    );

    const readPath = `/agent/v1/projects/${projectId}/files/${readFileId}`;
    await agentCall(agent, 'GET', readPath, 200);
    const reads: number[] = [];
    for (let run = 0; run < Number(values.reads); run += 1) {
      reads.push(
        await timed(async () => {
          const { text } = await agentCall(agent, 'GET', readPath, 200);
          if (Buffer.byteLength(text) !== READ_BYTES) throw new Error(`The read returned ${Buffer.byteLength(text)} bytes.`);
        }),
      );
    }
    results.push(report({ name: 'Read of a 1 MiB file', durations: reads, statistic: 'p95', targetMs: 300 }));

    const batchRead = await agentCall(agent, 'GET', `/agent/v1/projects/${projectId}/files/${batchFileId}`, 200);
    let version = versionOf(batchRead.response);
    const batches: number[] = [];
    for (let run = 0; run < Number(values.batches); run += 1) {
      const [from, to] = run % 2 === 0 ? ['alpha', 'beta'] : ['beta', 'alpha'];
      const edits = Array.from({ length: BATCH_CHANGES }, (_, index) => ({
        anchor: { occurrence: { text: lineOf(index, from), n: 1 } },
        expected: lineOf(index, from),
        replacement: lineOf(index, to),
      }));
      batches.push(
        await timed(async () => {
          const { text } = await agentCall(agent, 'POST', `/agent/v1/projects/${projectId}/files/${batchFileId}/edits`, 200, {
            baseVersion: version,
            edits,
          });
          const answered: unknown = JSON.parse(text);
          const now: unknown = typeof answered === 'object' && answered !== null ? Reflect.get(answered, 'version') : undefined;
          if (typeof now !== 'number') throw new Error('The edit answer carries no version.');
          version = now;
        }),
      );
    }
    results.push(report({ name: 'Anchored batch of 100 changes', durations: batches, statistic: 'p95', targetMs: 500 }));

    const events = await followAgentsChanged(person, projectId);
    try {
      const presence: number[] = [];
      for (let run = 0; run < Number(values.presence); run += 1) {
        let stream: AbortController | null = null;
        const started = await timed(async () => {
          stream = new AbortController();
          const path = `/agent/v1/projects/${projectId}/events`;
          const response = await withProof(agent, 'GET', path, { headers: { accept: 'text/event-stream' } }, await accessToken(agent));
          if (response.status !== 200) throw new Error(`The agent's event stream answered ${response.status}.`);
          void response.body?.pipeTo(new WritableStream(), { signal: stream.signal }).catch(() => null);
          if (!(await untilShown(person, projectId, events, true))) throw new Error('The person never saw the agent connect.');
        });
        const stopped = await timed(async () => {
          stream?.abort();
          if (!(await untilShown(person, projectId, events, false))) throw new Error('The person never saw the agent disconnect.');
        });
        presence.push(started, stopped);
      }
      results.push(report({ name: 'Presence seen by a person (connect and disconnect)', durations: presence, statistic: 'max', targetMs: 5000 }));
    } finally {
      events.close();
    }
  } finally {
    for (const id of created) await personCall(person, 'DELETE', `/projects/${projectId}/files/${id}`).catch(() => null);
  }
  if (results.includes(false)) process.exitCode = 1;
}

await main();
