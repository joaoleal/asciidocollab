import http, { type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import https from 'node:https';
import { spawn } from 'node:child_process';
import { URL } from 'node:url';

/**
 * Test-only helper: a minimal git smart-HTTP server, bridging real HTTP requests to the actual
 * `git http-backend` CGI binary against a bare repository directory. Used to exercise
 * `runGitCommand`'s credential/redirect handling against a REAL authenticated git remote (rather
 * than mocking git's network behavior), without any real external host.
 *
 * When `requireAuth` is set, every request must carry HTTP Basic credentials matching it or the
 * server answers 401 with `WWW-Authenticate: Basic` — exactly what triggers git's `GIT_ASKPASS`
 * flow. When `redirectTo` is set, the server answers every request with a 302 to that URL instead
 * of reaching the CGI backend at all — used to exercise the cross-host-redirect defense.
 */
export interface GitHttpServerOptions {
  /** Directory containing the bare repository (its parent is used as `GIT_PROJECT_ROOT`). */
  readonly projectRoot: string;
  /** If set, requests must present these HTTP Basic credentials. */
  readonly requireAuth?: { readonly username: string; readonly password: string };
  /** If set, every request is answered with a 302 redirect to this URL instead of being served. */
  readonly redirectTo?: string;
  /**
   * If set, a request that passes the `requireAuth` check is answered with this status instead of
   * being served — a host that accepts the credential's identity but refuses it (403), say.
   */
  readonly answerAuthenticatedWith?: number;
  /**
   * If set, an authenticated push (any `git-receive-pack` request) is answered with this status and
   * body while fetches are still served — a token that may read but not write.
   */
  readonly refusePushWith?: { readonly status: number; readonly body: string };
  /** If set, the server speaks HTTPS with this key and certificate instead of plain HTTP. */
  readonly tls?: { readonly key: string; readonly cert: string };
  /** The host name the returned `url` uses (the certificate's name, for a TLS server). Defaults to `127.0.0.1`. */
  readonly urlHost?: string;
  /** The loopback address to listen on; `127.0.0.1` by default. */
  readonly listenAddress?: string;
  /** A path prefix stripped before the request reaches `git http-backend`, e.g. `/scm/DOCS`. */
  readonly stripPathPrefix?: string;
  /**
   * If set, `GET /rest/api/1.0/application-properties` is answered with this status and body — a
   * stand-in for a Bitbucket Data Center server's unauthenticated identity endpoint.
   */
  readonly applicationProperties?: { readonly status: number; readonly body: string };
  /**
   * If set, the server also speaks the Git LFS batch API for these objects, keyed by their SHA-256
   * oid: `POST …/info/lfs/objects/batch` (behind `requireAuth`, like git itself) answers a download
   * with hrefs on this same server and `GET /lfs-objects/<oid>` serves the bytes; an upload is
   * answered with `PUT /lfs-objects/<oid>` hrefs for the objects it does not hold, and each object
   * received is recorded on {@link GitHttpServer.lfsObjectsReceived}. Lock verification answers that
   * nothing is locked.
   */
  readonly lfsObjects?: ReadonlyMap<string, Buffer>;
  /**
   * If set, the LFS batch answer names these addresses instead of this server's own: the base of the
   * transfer addresses (`<base>/lfs-objects/<oid>`), and one to confirm each upload at.
   */
  readonly lfsActions?: { readonly transferBase?: string; readonly verifyUrl?: string };
  /** If set, the LFS batch API answers with a 307 redirect to this URL. */
  readonly redirectLfsBatchTo?: string;
  /** If set, an LFS transfer without this `Authorization` header is refused, and the batch answer hands it out. */
  readonly lfsTransferAuthorization?: string;
}

/** A running instance of the test git-HTTP server. */
export interface GitHttpServer {
  /** The base URL of the server, e.g. `http://127.0.0.1:54321`. */
  readonly url: string;
  /** Every `Authorization` header value this server has observed, in request order. */
  readonly authorizationHeadersSeen: string[];
  /** Every request path this server received, in order (the application-properties probe included). */
  readonly requestPathsSeen: string[];
  /** Whether any application-properties probe carried an `Authorization` header. */
  readonly probeCarriedAuthorization: () => boolean;
  /** The oid of every LFS object this server sent, in order. */
  readonly lfsObjectsServed: string[];
  /** The oid of every LFS object uploaded to this server, in order. */
  readonly lfsObjectsReceived: string[];
  /**
   * Stops the server and releases its port.
   *
   * @returns A promise that resolves once the server has fully closed.
   */
  close(): Promise<void>;
}

/**
 * Starts the test git-HTTP server on an ephemeral loopback port.
 *
 * @param options - What repository to serve and which auth/redirect behavior to simulate.
 * @returns The running server.
 */
export async function startGitHttpServer(options: GitHttpServerOptions): Promise<GitHttpServer> {
  const authorizationHeadersSeen: string[] = [];
  const requestPathsSeen: string[] = [];
  const lfsObjectsServed: string[] = [];
  const lfsObjectsReceived: string[] = [];
  let probeAuthorized = false;
  let baseUrl = '';

  const handler = (request: IncomingMessage, response: ServerResponse): void => {
    requestPathsSeen.push(request.url ?? '');
    if (
      options.lfsTransferAuthorization !== undefined &&
      (request.url ?? '').startsWith(LFS_OBJECT_PATH) &&
      request.headers.authorization !== options.lfsTransferAuthorization
    ) {
      response.writeHead(403);
      response.end();
      return;
    }
    if (options.lfsObjects && serveLfsObject(request, response, options.lfsObjects, lfsObjectsServed)) return;
    if (options.lfsObjects && receiveLfsObject(request, response, lfsObjectsReceived)) return;
    if (options.applicationProperties && (request.url ?? '').startsWith('/rest/api/1.0/application-properties')) {
      if (request.headers.authorization) probeAuthorized = true;
      response.writeHead(options.applicationProperties.status, { 'Content-Type': 'application/json' });
      response.end(options.applicationProperties.body);
      return;
    }
    const authorizationHeader = request.headers.authorization;
    if (authorizationHeader) authorizationHeadersSeen.push(authorizationHeader);

    if (options.redirectTo) {
      response.writeHead(302, { Location: options.redirectTo });
      response.end();
      return;
    }

    if (options.requireAuth) {
      const expected = `Basic ${Buffer.from(`${options.requireAuth.username}:${options.requireAuth.password}`).toString('base64')}`;
      if (authorizationHeader !== expected) {
        response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="git-worker-test"' });
        response.end();
        return;
      }
    }

    if (options.answerAuthenticatedWith !== undefined) {
      response.writeHead(options.answerAuthenticatedWith);
      response.end();
      return;
    }

    if (options.refusePushWith !== undefined && (request.url ?? '').includes('git-receive-pack')) {
      response.writeHead(options.refusePushWith.status, { 'Content-Type': 'text/plain' });
      response.end(options.refusePushWith.body);
      return;
    }

    if (options.lfsObjects && (request.url ?? '').endsWith('/info/lfs/locks/verify')) {
      response.writeHead(200, { 'Content-Type': 'application/vnd.git-lfs+json' });
      response.end(JSON.stringify({ ours: [], theirs: [] }));
      return;
    }

    if (options.lfsObjects && (request.url ?? '').endsWith('/info/lfs/objects/batch')) {
      if (options.redirectLfsBatchTo !== undefined) {
        response.writeHead(307, { Location: options.redirectLfsBatchTo });
        response.end();
        return;
      }
      answerLfsBatch(request, response, options.lfsObjects, {
        transferBase: options.lfsActions?.transferBase ?? baseUrl,
        verifyUrl: options.lfsActions?.verifyUrl,
        authorization: options.lfsTransferAuthorization,
      });
      return;
    }

    const requestUrl = new URL(request.url ?? '/', 'http://localhost');
    const prefix = options.stripPathPrefix ?? '';
    const pathInfo = prefix.length > 0 && requestUrl.pathname.startsWith(prefix)
      ? requestUrl.pathname.slice(prefix.length)
      : requestUrl.pathname;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const child = spawn('git', ['http-backend'], {
        env: {
          ...process.env,
          GIT_PROJECT_ROOT: options.projectRoot,
          GIT_HTTP_EXPORT_ALL: '1',
          PATH_INFO: pathInfo,
          QUERY_STRING: requestUrl.search.replace(/^\?/, ''),
          REQUEST_METHOD: request.method ?? 'GET',
          GATEWAY_INTERFACE: 'CGI/1.1',
          SERVER_PROTOCOL: 'HTTP/1.1',
          CONTENT_TYPE: request.headers['content-type'] ?? '',
          CONTENT_LENGTH: String(body.length),
        },
      });
      // The backend answers some requests without reading the body (a refused push, a GET, a
      // missing repository) and may exit before or while it is written; the write then fails with
      // EPIPE. Like a real CGI host, drop the unread rest and serve the answer the backend gave.
      // Any other stdin failure is the server's own fault and surfaces as a 502.
      let stdinFailure: Error | undefined;
      child.stdin.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EPIPE') stdinFailure = error;
      });
      const outChunks: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => outChunks.push(chunk));
      child.on('close', () => {
        const out = Buffer.concat(outChunks);
        const separatorIndex = out.indexOf('\r\n\r\n');
        const headerText = out.subarray(0, separatorIndex).toString('utf8');
        const responseBody = out.subarray(separatorIndex + 4);

        let status = 200;
        const headers: Record<string, string> = {};
        for (const line of headerText.split('\r\n')) {
          const colonIndex = line.indexOf(':');
          if (colonIndex === -1) continue;
          const key = line.slice(0, colonIndex).trim();
          const value = line.slice(colonIndex + 1).trim();
          if (key.toLowerCase() === 'status') {
            status = Number.parseInt(value, 10);
          } else {
            headers[key] = value;
          }
        }
        if (stdinFailure !== undefined) {
          response.writeHead(502, { 'Content-Type': 'text/plain' });
          response.end(`git http-backend's stdin failed: ${stdinFailure.message}`);
          return;
        }
        response.writeHead(status, headers);
        response.end(responseBody);
      });
      child.stdin.end(body);
    });
  };

  const server: Server = options.tls
    ? https.createServer({ key: options.tls.key, cert: options.tls.cert }, handler)
    : http.createServer(handler);

  await new Promise<void>((resolve) => server.listen(0, options.listenAddress ?? '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;

  baseUrl = `${options.tls ? 'https' : 'http'}://${options.urlHost ?? '127.0.0.1'}:${port}`;
  return {
    url: baseUrl,
    authorizationHeadersSeen,
    requestPathsSeen,
    probeCarriedAuthorization: () => probeAuthorized,
    lfsObjectsServed,
    lfsObjectsReceived,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}

const LFS_OBJECT_PATH = '/lfs-objects/';

/** Serves `GET /lfs-objects/<oid>`; reports whether the request was one. */
function serveLfsObject(
  request: IncomingMessage,
  response: ServerResponse,
  objects: ReadonlyMap<string, Buffer>,
  served: string[],
): boolean {
  const url = request.url ?? '';
  if (request.method !== 'GET' || !url.startsWith(LFS_OBJECT_PATH)) return false;
  const oid = url.slice(LFS_OBJECT_PATH.length);
  const content = objects.get(oid);
  if (content === undefined) {
    response.writeHead(404);
    response.end();
    return true;
  }
  served.push(oid);
  response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(content.length) });
  response.end(content);
  return true;
}

/** Accepts `PUT /lfs-objects/<oid>`, recording the oid once the body has arrived; reports whether the request was one. */
function receiveLfsObject(request: IncomingMessage, response: ServerResponse, received: string[]): boolean {
  const url = request.url ?? '';
  if (request.method !== 'PUT' || !url.startsWith(LFS_OBJECT_PATH)) return false;
  request.on('data', () => undefined);
  request.on('end', () => {
    received.push(url.slice(LFS_OBJECT_PATH.length));
    response.writeHead(200);
    response.end();
  });
  return true;
}

/** What the addresses of a batch answer are built from. */
interface LfsAnswerAddresses {
  readonly transferBase: string;
  readonly verifyUrl: string | undefined;
  readonly authorization: string | undefined;
}

/**
 * Answers an LFS batch request: a download gets an href for every known object, an upload gets one
 * for every object this server does not hold yet.
 */
function answerLfsBatch(
  request: IncomingMessage,
  response: ServerResponse,
  objects: ReadonlyMap<string, Buffer>,
  addresses: LfsAnswerAddresses,
): void {
  const header = addresses.authorization === undefined ? {} : { header: { Authorization: addresses.authorization } };
  const transferOf = (oid: string) => ({ href: `${addresses.transferBase}${LFS_OBJECT_PATH}${oid}`, ...header });
  const verification = addresses.verifyUrl === undefined ? {} : { verify: { href: addresses.verifyUrl } };
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => chunks.push(chunk));
  request.on('end', () => {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const requested = typeof parsed === 'object' && parsed !== null && 'objects' in parsed && Array.isArray(parsed.objects)
      ? parsed.objects
      : [];
    const upload = typeof parsed === 'object' && parsed !== null && 'operation' in parsed && parsed.operation === 'upload';
    const answered = requested.map((entry: unknown) => {
      const oid = typeof entry === 'object' && entry !== null && 'oid' in entry && typeof entry.oid === 'string' ? entry.oid : '';
      if (upload) {
        const size = typeof entry === 'object' && entry !== null && 'size' in entry && typeof entry.size === 'number' ? entry.size : 0;
        if (objects.has(oid)) return { oid, size };
        return { oid, size, actions: { upload: transferOf(oid), ...verification } };
      }
      const content = objects.get(oid);
      if (content === undefined) return { oid, size: 0, error: { code: 404, message: 'Object does not exist' } };
      return { oid, size: content.length, actions: { download: transferOf(oid) } };
    });
    response.writeHead(200, { 'Content-Type': 'application/vnd.git-lfs+json' });
    response.end(JSON.stringify({ transfer: 'basic', objects: answered }));
  });
}
