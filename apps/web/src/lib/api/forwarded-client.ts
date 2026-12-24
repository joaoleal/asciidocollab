import { isIP } from 'node:net';
import { headers } from 'next/headers';

/**
 * Builds the header that names, to the api, the visitor a server render calls it for.
 *
 * Server rendering reaches the api directly, so without this every visitor's request arrives from
 * the web server's one address and shares its per-address rate limits: a handful of page views
 * from anyone would lock everyone out. The edge proxy replaces `X-Forwarded-For` with exactly one
 * address, so a list or anything that is not an address was not written by it and is dropped. The
 * api believes the header only from the web server's fixed address.
 *
 * @param forwardedFor - The `X-Forwarded-For` value of the request being rendered, or null.
 * @returns The header to add to the api call, or nothing when there is no address to pass on.
 */
export function clientAddressHeader(forwardedFor: string | null): Record<string, string> {
  const address = forwardedFor?.trim() ?? '';
  return isIP(address) === 0 ? {} : { 'X-Forwarded-For': address };
}

/**
 * Reads the visitor's address from the request being rendered, for a server-side api call.
 * For use in Server Components only.
 *
 * @returns The header to add to the api call, or nothing when there is no address to pass on.
 * @throws {Error} When called outside a request scope, as `headers()` does.
 */
export async function forwardedClientHeaders(): Promise<Record<string, string>> {
  const incoming = await headers();
  return clientAddressHeader(incoming.get('x-forwarded-for'));
}
