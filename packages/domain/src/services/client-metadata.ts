import { AGENT_CLIENT_NAME_MAX_LENGTH } from '../entities/agent/agent-client';
import { ClientPageRefusedError } from '../errors/agent/client-page-refused';
import type { ClientPageFailure } from '../errors/agent/client-page-refused';
import type { ClientMetadata } from '../ports/agent/client-metadata-fetcher';
import type { Result } from '../types/result';
import type { ClientIdPage } from '../value-objects/agent/client-id-page';
import { hasInvisibleCharacters } from '../value-objects/agent/plain-text';
import { isRegistrableReturnAddress } from '../value-objects/agent/return-address';

/** Most return addresses kept from one ID page. */
export const CLIENT_PAGE_MAX_RETURN_ADDRESSES = 20;

/** Refuses the page for one reason. */
function refused(reason: ClientPageFailure): Result<ClientMetadata, ClientPageRefusedError> {
  return { success: false, error: new ClientPageRefusedError(reason) };
}

/** Reads the name a page gives, or null when it is not one a person may be shown. */
function usableName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name.length === 0 || name.length > AGENT_CLIENT_NAME_MAX_LENGTH || hasInvisibleCharacters(name) ? null : name;
}

/**
 * Checks what an ID page says and keeps what this server uses: the page must name itself as the client and need no
 * secret, and at least one of its return addresses must be registrable; the others are left out.
 *
 * @param page - The address the document was read from.
 * @param document - The parsed JSON.
 * @returns The program's name and return addresses, or why the page is refused.
 */
export function readClientMetadata(page: ClientIdPage, document: unknown): Result<ClientMetadata, ClientPageRefusedError> {
  if (document === null || typeof document !== 'object' || Array.isArray(document)) return refused('not_json');
  if (Reflect.get(document, 'client_id') !== page.value) return refused('other_client');
  const method: unknown = Reflect.get(document, 'token_endpoint_auth_method');
  if (method !== undefined && method !== 'none') return refused('needs_secret');
  const listed: unknown = Reflect.get(document, 'redirect_uris');
  const usable = Array.isArray(listed)
    ? listed.filter((uri): uri is string => typeof uri === 'string' && isRegistrableReturnAddress(uri))
    : [];
  const redirectUris = [...new Set(usable)].slice(0, CLIENT_PAGE_MAX_RETURN_ADDRESSES);
  if (redirectUris.length === 0) return refused('no_return_address');
  return { success: true, value: { name: usableName(Reflect.get(document, 'client_name')) ?? page.displayName, redirectUris } };
}
