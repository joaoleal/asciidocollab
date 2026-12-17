import http, { type ClientRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import pino from 'pino';
import { pinnedHttpsOptions } from './pinned-https.js';

const logger = pino();

/** The largest batch or lock document read from either side; a batch names at most 100 objects. */
const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;

/** How long a connection to the server may stay silent before it is given up. */
const IDLE_TIMEOUT_MS = 60_000;

const LFS_JSON = 'application/vnd.git-lfs+json';

/** The status git-lfs reports at once, without retrying, for anything the gateway will not do. */
const REFUSED = 422;

/** The server's own transfer actions, and the method git-lfs uses for each. */
const ACTION_METHODS = { download: 'GET', upload: 'PUT', verify: 'POST' } as const;

/** The request headers of a transfer that are passed on; everything else comes from the server's own action. */
const FORWARDED_REQUEST_HEADERS = ['range', 'content-type', 'content-length', 'accept'] as const;

/** The response headers of a transfer that are passed back to git-lfs. */
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'content-length', 'content-range', 'accept-ranges'] as const;

/** Headers an action may not set: they belong to the connection, which is the gateway's own. */
const CONNECTION_HEADERS = new Set([
  'connection',
  'content-length',
  'expect',
  'host',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** The server an {@link LfsGateway} speaks to, and how. */
export interface LfsGatewayUpstream {
  /** The LFS endpoint of the repository: an `https:` URL on the admitted server. */
  readonly endpoint: string;
  /** The vetted address every connection goes to. */
  readonly address: string;
  /** The username of the operation's credential. */
  readonly username: string;
  /** The operation's plaintext token; it never leaves this process except to the server. */
  readonly token: string;
  /** The certificates to verify the server against (see `loadTrustedCertificates`). */
  readonly trustedCertificates: readonly string[];
}

/** A running gateway for one git call. */
export interface LfsGateway {
  /**
   * The LFS endpoint to hand git-lfs. Its unguessable path is all that keeps another program on this
   * machine from using the gateway, and with it the credential, so it must reach git through the
   * environment, as `GitCommandSpec.config` does, and never on a command line.
   */
  readonly endpoint: string;
  /**
   * Stops listening and drops every connection, on both sides: a request the server has not answered
   * yet does not outlive the git call it was made for.
   *
   * @returns Resolves once the listener is closed.
   */
  close(): Promise<void>;
}

/** One transfer the server offered, kept here so git-lfs only ever learns a gateway address. */
interface OfferedTransfer {
  readonly method: string;
  readonly url: URL;
  readonly headers: OutgoingHttpHeaders;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads a whole message body, or null once it is larger than {@link MAX_DOCUMENT_BYTES}. */
async function readDocument(message: IncomingMessage): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of message) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > MAX_DOCUMENT_BYTES) return null;
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

function parseJson(document: Buffer | null): unknown {
  if (document === null) return null;
  try {
    return JSON.parse(document.toString('utf8'));
  } catch {
    return null;
  }
}

function answerJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': LFS_JSON });
  response.end(JSON.stringify(body));
}

/**
 * The status git-lfs is told for a server status that is not a success. A redirect is never followed,
 * and a 401 becomes a 403: git-lfs would otherwise ask for a credential, which the gateway holds.
 */
function refusalStatus(status: number): number {
  if (status < 400) return REFUSED;
  return status === 401 ? 403 : status;
}

/** Copies the named headers that are present. */
function pickHeaders(headers: http.IncomingHttpHeaders, names: readonly string[]): OutgoingHttpHeaders {
  const picked: OutgoingHttpHeaders = {};
  for (const name of names) {
    if (headers[name] !== undefined) picked[name] = headers[name];
  }
  return picked;
}

/** The headers of an action, without the ones that belong to the connection. */
function actionHeaders(value: unknown): OutgoingHttpHeaders {
  const headers: OutgoingHttpHeaders = {};
  if (!isRecord(value)) return headers;
  for (const [name, content] of Object.entries(value)) {
    const lowerCased = name.toLowerCase();
    if (typeof content === 'string' && !CONNECTION_HEADERS.has(lowerCased)) headers[lowerCased] = content;
  }
  return headers;
}

/**
 * The address of an action, when it is one the gateway may contact: HTTPS on the very server the
 * egress guard admitted. A batch answer is the server's to write, so this is the check that keeps a
 * transfer from being sent anywhere else.
 */
function admittedAddress(href: unknown, server: URL): URL | null {
  if (typeof href !== 'string' || !URL.canParse(href)) return null;
  const url = new URL(href);
  return url.origin === server.origin && url.username === '' && url.password === '' ? url : null;
}

/**
 * Starts a loopback HTTP server that speaks the Git LFS API to git-lfs on one side and to ONE admitted
 * server, at its vetted address, on the other.
 *
 * Git-lfs is a separate program that resolves names itself and contacts whatever address a server's
 * batch answer names. Pointing it at a proxy does not contain it: Go programs never use a proxy for a
 * loopback address, so an answer naming `127.0.0.1` would be contacted directly. Behind the gateway
 * git-lfs contacts nothing but the gateway: the server's answer is rebuilt from the fields the
 * protocol needs, an action is accepted only when it names the admitted server, and its address is
 * replaced by one of the gateway's own. The gateway makes every outgoing connection, pinned and with
 * the certificate verified, follows no redirect, and presents the credential itself.
 *
 * @param upstream - The repository's LFS endpoint, its vetted address and the credential.
 * @returns The running gateway; the caller closes it when its git call ends.
 */
export async function openLfsGateway(upstream: LfsGatewayUpstream): Promise<LfsGateway> {
  const server = new URL(upstream.endpoint);
  const credential = `Basic ${Buffer.from(`${upstream.username}:${upstream.token}`).toString('base64')}`;
  const root = `/${randomBytes(32).toString('base64url')}`;
  const transfers = new Map<string, OfferedTransfer>();
  const outgoingRequests = new Set<ClientRequest>();
  let closed = false;
  let baseUrl = '';

  /** Opens one request to the server at its vetted address; nothing here ever contacts another. */
  function request(url: URL, method: string, headers: OutgoingHttpHeaders): ClientRequest {
    if (closed) throw new Error('The LFS gateway is closed');
    const outgoing = https.request({
      ...pinnedHttpsOptions(url, upstream.address, upstream.trustedCertificates),
      method,
      headers,
      timeout: IDLE_TIMEOUT_MS,
    });
    outgoingRequests.add(outgoing);
    outgoing.on('close', () => outgoingRequests.delete(outgoing));
    outgoing.on('timeout', () => outgoing.destroy(new Error('The LFS server stopped answering')));
    return outgoing;
  }

  /** Waits for the answer of a request whose body has been, or is being, sent. */
  function answerOf(outgoing: ClientRequest): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      outgoing.once('response', resolve);
      outgoing.once('error', reject);
    });
  }

  /** Sends a JSON document to the repository's LFS API with the operation's credential. */
  async function callApi(path: string, document: Buffer): Promise<{ status: number; body: unknown }> {
    const outgoing = request(new URL(`${upstream.endpoint}${path}`), 'POST', {
      accept: LFS_JSON,
      'content-type': LFS_JSON,
      'content-length': document.length,
      authorization: credential,
    });
    const answered = answerOf(outgoing);
    outgoing.end(document);
    const answer = await answered;
    return { status: answer.statusCode ?? 0, body: parseJson(await readDocument(answer)) };
  }

  /** Registers one action of a batch answer and returns what git-lfs is told, or null for a refused one. */
  function offer(action: unknown, method: string, authenticated: boolean): { href: string } | null {
    if (!isRecord(action)) return null;
    const url = admittedAddress(action.href, server);
    if (url === null) return null;
    const headers = actionHeaders(action.header);
    if (!authenticated && headers.authorization === undefined) headers.authorization = credential;
    const id = randomBytes(16).toString('hex');
    transfers.set(id, { method, url, headers });
    return { href: `${baseUrl}${root}/transfers/${id}` };
  }

  /** Rebuilds one object of a batch answer; an action on any other server turns it into an error. */
  function rebuildObject(entry: unknown): Record<string, unknown> | null {
    if (!isRecord(entry) || typeof entry.oid !== 'string' || typeof entry.size !== 'number') return null;
    const { oid, size } = entry;
    if (isRecord(entry.error)) {
      const { code, message } = entry.error;
      return {
        oid,
        size,
        error: {
          code: typeof code === 'number' ? code : REFUSED,
          message: typeof message === 'string' ? message : 'The server refused this object.',
        },
      };
    }
    if (!isRecord(entry.actions)) return { oid, size };
    const actions: Record<string, { href: string }> = {};
    for (const [name, method] of Object.entries(ACTION_METHODS)) {
      const action = entry.actions[name];
      if (action === undefined || action === null) continue;
      const offered = offer(action, method, entry.authenticated === true);
      if (offered === null) {
        logger.warn({ host: server.host, action: name }, 'refused an LFS transfer that leaves the admitted server');
        return { oid, size, error: { code: REFUSED, message: 'The server named an address this connection may not use.' } };
      }
      actions[name] = offered;
    }
    return { oid, size, authenticated: true, actions };
  }

  async function answerBatch(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const document = await readDocument(incoming);
    if (document === null) return answerJson(response, 413, { message: 'The request is too large.' });
    const { status, body } = await callApi('/objects/batch', document);
    if (status !== 200) return answerJson(response, refusalStatus(status), { message: 'The server refused the request.' });
    if (!isRecord(body) || !Array.isArray(body.objects)) {
      return answerJson(response, REFUSED, { message: 'The server answered something other than an LFS batch.' });
    }
    const objects = body.objects.map(rebuildObject).filter((entry) => entry !== null);
    return answerJson(response, 200, { transfer: 'basic', objects });
  }

  async function answerLockVerification(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const document = await readDocument(incoming);
    if (document === null) return answerJson(response, 413, { message: 'The request is too large.' });
    const { status, body } = await callApi('/locks/verify', document);
    if (status !== 200 || !isRecord(body)) {
      return answerJson(response, status === 200 ? REFUSED : refusalStatus(status), { message: 'The server refused the request.' });
    }
    return answerJson(response, 200, body);
  }

  async function carry(transfer: OfferedTransfer, incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const outgoing = request(transfer.url, transfer.method, {
      ...pickHeaders(incoming.headers, FORWARDED_REQUEST_HEADERS),
      ...transfer.headers,
    });
    response.on('close', () => outgoing.destroy());
    const answered = answerOf(outgoing);
    // The server may answer before it has read the whole body; its answer is what counts then.
    const sent = pipeline(incoming, outgoing).catch(() => undefined);
    const answer = await answered;
    const status = answer.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      answer.resume();
      return answerJson(response, refusalStatus(status), { message: 'The server refused the transfer.' });
    }
    response.writeHead(status, pickHeaders(answer.headers, FORWARDED_RESPONSE_HEADERS));
    await pipeline(answer, response);
    await sent;
  }

  async function handle(incoming: IncomingMessage, response: ServerResponse): Promise<void> {
    const { method, url = '' } = incoming;
    if (method === 'POST' && url === `${root}/objects/batch`) return answerBatch(incoming, response);
    if (method === 'POST' && url === `${root}/locks/verify`) return answerLockVerification(incoming, response);
    const prefix = `${root}/transfers/`;
    const transfer = url.startsWith(prefix) ? transfers.get(url.slice(prefix.length)) : undefined;
    if (transfer !== undefined && transfer.method === method) return carry(transfer, incoming, response);
    return answerJson(response, 404, { message: 'Not found.' });
  }

  const listener = http.createServer((incoming, response) => {
    handle(incoming, response).catch(() => {
      if (response.headersSent) response.destroy();
      else answerJson(response, 502, { message: 'The server could not be reached.' });
    });
  });
  await new Promise<void>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const address = listener.address();
  if (address === null || typeof address === 'string') throw new Error('The LFS gateway did not get a TCP port.');
  baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    endpoint: `${baseUrl}${root}`,
    close: () =>
      new Promise<void>((resolve) => {
        closed = true;
        listener.close(() => resolve());
        listener.closeAllConnections();
        for (const outgoing of outgoingRequests) outgoing.destroy(new Error('The LFS gateway is closed'));
      }),
  };
}
