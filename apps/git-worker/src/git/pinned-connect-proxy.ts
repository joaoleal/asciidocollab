import http, { type IncomingMessage } from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';

/** A server a proxied connection may reach, and the only addresses it may be reached at. */
export interface PinnedProxyTarget {
  /** The server's hostname as clients name it (an IPv6 literal with or without brackets). */
  readonly host: string;
  /** The server's port. */
  readonly port: number;
  /** The vetted addresses; a tunnel connects to the first one. */
  readonly addresses: readonly string[];
}

/**
 * A loopback-only HTTP CONNECT proxy that tunnels ONLY to servers the egress guard admitted, and
 * only to the addresses the guard vetted — never resolving a name itself. It exists for git-lfs:
 * git pins its own connections with `http.curloptResolve`, which git-lfs (a Go program with its own
 * resolver) ignores, so an LFS transfer would otherwise resolve the server's name again and could be
 * steered elsewhere by a second DNS answer (DNS rebinding). Both git and git-lfs honour `http.proxy`,
 * so pointing it here puts every connection of the operation through the pin. TLS stays end to end:
 * the proxy only ever sees the encrypted stream, and the client still verifies the server's
 * certificate against its name.
 */
export interface PinnedConnectProxy {
  /**
   * Admits a server for tunnelling (or renews its admission), starting the proxy on first use.
   *
   * @param target - The admitted server and its vetted addresses.
   * @returns The proxy URL to hand git as `http.proxy`, e.g. `http://127.0.0.1:41234`.
   */
  route(target: PinnedProxyTarget): Promise<string>;
  /**
   * Stops listening and drops every admission. Idempotent.
   *
   * @returns Resolves once the listener is closed.
   */
  close(): Promise<void>;
}

/** Tuning and test seams for {@link createPinnedConnectProxy}. */
export interface PinnedConnectProxyOptions {
  /**
   * How long an admission stays usable after its last `route` call — comfortably longer than the
   * longest git operation, so a transfer is never cut off mid-way. Defaults to one hour.
   */
  readonly ttlMs?: number;
  /** Reads the current time in epoch milliseconds; overridden only by tests. */
  readonly now?: () => number;
}

const DEFAULT_TTL_MS = 60 * 60 * 1000;

/** The lookup key of a host and port: lower-cased, IPv6 brackets removed. */
function targetKey(host: string, port: number): string {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  return `${bare.toLowerCase()}:${port}`;
}

/** Splits a CONNECT request's `host:port` authority, or null when it is malformed. */
function parseAuthority(authority: string): { host: string; port: number } | null {
  const colon = authority.lastIndexOf(':');
  if (colon <= 0) return null;
  const port = Number(authority.slice(colon + 1));
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return { host: authority.slice(0, colon), port };
}

function refuse(socket: Duplex, status: string): void {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
}

/**
 * Builds the proxy. It listens lazily (on the first `route`), on an ephemeral loopback port, and
 * does not keep the process alive.
 *
 * @param options - Admission lifetime and, for tests, the clock.
 * @returns The proxy, not yet listening.
 */
export function createPinnedConnectProxy(options: PinnedConnectProxyOptions = {}): PinnedConnectProxy {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const now = options.now ?? Date.now;
  const admissions = new Map<string, { address: string; expiresAt: number }>();
  let listening: Promise<string> | null = null;
  const tunnels = new Set<Duplex>();

  const server = http.createServer((_request, response) => {
    response.writeHead(405, { Connection: 'close' });
    response.end();
  });

  server.on('connect', (request: IncomingMessage, client: Duplex, head: Buffer) => {
    tunnels.add(client);
    client.on('close', () => tunnels.delete(client));
    client.on('error', () => client.destroy());
    const authority = parseAuthority(request.url ?? '');
    const admission = authority === null ? undefined : admissions.get(targetKey(authority.host, authority.port));
    if (authority === null || admission === undefined || admission.expiresAt < now()) {
      refuse(client, '403 Forbidden');
      return;
    }
    const upstream = net.connect({ host: admission.address, port: authority.port });
    tunnels.add(upstream);
    upstream.on('close', () => tunnels.delete(upstream));
    upstream.once('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', () => {
      if (client.writable) refuse(client, '502 Bad Gateway');
      client.destroy();
    });
    client.on('close', () => upstream.destroy());
  });

  function listen(): Promise<string> {
    listening ??= new Promise<string>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.unref();
        const address = server.address();
        if (address === null || typeof address === 'string') {
          reject(new Error('The pinned proxy did not get a TCP port.'));
          return;
        }
        resolve(`http://127.0.0.1:${address.port}`);
      });
    });
    return listening;
  }

  return {
    async route(target) {
      const [address] = target.addresses;
      if (address === undefined) throw new Error('A pinned proxy target needs at least one vetted address.');
      admissions.set(targetKey(target.host, target.port), { address, expiresAt: now() + ttlMs });
      return listen();
    },
    async close() {
      admissions.clear();
      for (const socket of tunnels) socket.destroy();
      if (listening === null) return;
      listening = null;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

let shared: PinnedConnectProxy | null = null;

/**
 * The worker's one pinned proxy, shared by every operation: admissions are per server, so one
 * listener serves them all.
 *
 * @returns The process-wide proxy.
 */
export function sharedPinnedConnectProxy(): PinnedConnectProxy {
  shared ??= createPinnedConnectProxy();
  return shared;
}
