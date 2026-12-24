import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import type { IncomingMessage } from 'node:http';
import { Agent, request } from 'node:https';
import { isIPv6 } from 'node:net';
import { ClientPageRefusedError, readClientMetadata } from '@asciidocollab/domain';
import type { ClientIdPage, ClientMetadata, ClientMetadataFetcher, ClientPageFailure, Result } from '@asciidocollab/domain';
import { isPublicAddress } from './public-address';

/** Longest a read may take in all, in ms: name lookup, connection and answer together. */
const DEADLINE_MS = 5000;

/** Most bytes read from a page (64 KiB). */
const MAX_BYTES = 65_536;

/** How long one of several addresses may take to connect before the next is tried, in ms. */
const NEXT_ADDRESS_MS = 1000;

/** What a test replaces to read pages from a server on its own machine; the server passes none of it. */
export interface ClientMetadataFetcherOptions {
  /**
   * Finds every address of a host.
   *
   * @param host - The name to look up.
   * @returns Its addresses.
   */
  readonly resolve?: (host: string) => Promise<readonly string[]>;
  /**
   * Whether an address may be connected to.
   *
   * @param address - One of those `resolve` found.
   * @returns True to allow it.
   */
  readonly isAllowed?: (address: string) => boolean;
  /** Port to connect to instead of 443. */
  readonly port?: number;
  /** Certificates to trust instead of the platform's. */
  readonly trustedCertificates?: string;
  /** Deadline of the whole read, in ms. */
  readonly deadlineMs?: number;
}

/** Asks the platform's resolver for every address of a host. */
async function resolveHost(host: string): Promise<string[]> {
  const found = await lookup(host, { all: true });
  return found.map(({ address }) => address);
}

/** Refuses the page for one reason. */
function refused(reason: ClientPageFailure): Result<never, ClientPageRefusedError> {
  return { success: false, error: new ClientPageRefusedError(reason) };
}

/** Parses JSON in UTF-8; anything else is undefined, which JSON cannot say. */
function parseJson(bytes: Buffer): unknown {
  try {
    const document: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return document;
  } catch {
    return undefined;
  }
}

/**
 * Reads an ID page over HTTPS without letting its author, or whoever controls its name, reach anything but a public
 * web server: the name is resolved once, every address must be public, and the connection goes to those addresses with
 * the certificate checked against the name, so a second answer from the name server changes nothing. No redirect is
 * followed, no proxy setting is used, and no cookie or credential is sent. Time and size are capped, and a failure
 * says only which rule was broken.
 */
export class HttpsClientMetadataFetcher implements ClientMetadataFetcher {
  /**
   * @param options - Replacements for tests; none in production.
   */
  constructor(private readonly options: ClientMetadataFetcherOptions = {}) {}

  /**
   * Reads the page.
   *
   * @param page - The address; its value object already ruled out other schemes, ports and IP addresses.
   * @returns The program's name and return addresses, or why the page cannot be used.
   */
  async fetch(page: ClientIdPage): Promise<Result<ClientMetadata, ClientPageRefusedError>> {
    const ending = new AbortController();
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      ending.abort();
    }, this.options.deadlineMs ?? DEADLINE_MS);
    try {
      return await this.read(page, ending.signal);
    } catch {
      return refused(late ? 'timed_out' : 'unreachable');
    } finally {
      clearTimeout(timer);
      // Closes the connection of an answer that was not read to its end.
      ending.abort();
    }
  }

  /**
   * Resolves, checks, asks and reads.
   *
   * @param page - The address.
   * @param signal - Ends the read.
   * @returns What the page says, or which rule it broke.
   * @throws {Error} When the read is ended or the network or TLS fails.
   */
  private async read(page: ClientIdPage, signal: AbortSignal): Promise<Result<ClientMetadata, ClientPageRefusedError>> {
    const addresses = await this.resolve(page.host, signal);
    if (addresses.length === 0) return refused('unreachable');
    if (!addresses.every(this.options.isAllowed ?? isPublicAddress)) return refused('address_not_public');
    const answer = await this.ask(page, addresses, signal);
    if (answer.statusCode !== 200) return refused('not_found');
    const encoding = answer.headers['content-encoding'] ?? 'identity';
    if (encoding !== 'identity') return refused('not_json');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of answer) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_BYTES) return refused('too_large');
      chunks.push(bytes);
    }
    const document = parseJson(Buffer.concat(chunks));
    return document === undefined ? refused('not_json') : readClientMetadata(page, document);
  }

  /** Looks the host up, giving up when the read ends, since a lookup itself cannot be cancelled. */
  private resolve(host: string, signal: AbortSignal): Promise<readonly string[]> {
    const ended = new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('The read ended')), { once: true });
    });
    return Promise.race([(this.options.resolve ?? resolveHost)(host), ended]);
  }

  /**
   * Sends the request to the checked addresses.
   *
   * @param page - The address.
   * @param addresses - The checked addresses, tried in order.
   * @param signal - Ends the request and the answer.
   * @returns The answer, its body not yet read.
   * @throws {Error} When no address answers, the certificate is not the host's, or the read ends.
   */
  private ask(page: ClientIdPage, addresses: readonly string[], signal: AbortSignal): Promise<IncomingMessage> {
    const checked: LookupAddress[] = addresses.map((address) => ({ address, family: isIPv6(address) ? 6 : 4 }));
    return new Promise((resolve, reject) => {
      const outgoing = request(
        {
          method: 'GET',
          hostname: page.host,
          servername: page.host,
          port: this.options.port ?? 443,
          path: new URL(page.value).pathname,
          headers: { accept: 'application/json', 'accept-encoding': 'identity', 'user-agent': 'AsciiDoCollab' },
          // An agent of its own: the shared one may keep connections, and may take a proxy from the environment.
          agent: new Agent({ keepAlive: false, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: NEXT_ADDRESS_MS }),
          rejectUnauthorized: true,
          ...(this.options.trustedCertificates === undefined ? {} : { ca: this.options.trustedCertificates }),
          lookup: (_host, _options, found) => found(null, checked),
          signal,
        },
        resolve,
      );
      outgoing.on('error', reject);
      outgoing.on('close', () => reject(new Error('The connection closed')));
      outgoing.end();
    });
  }
}
