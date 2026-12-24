import type { ClientPageRefusedError } from '../../errors/agent/client-page-refused';
import type { Result } from '../../types/result';
import type { ClientIdPage } from '../../value-objects/agent/client-id-page';

/** What a program's ID page says about it, reduced to what this server may use. */
export interface ClientMetadata {
  /** Name to show, already checked to be plain text; the page's host when the page gives no usable one. */
  readonly name: string;
  /** Return addresses that may be registered, at least one and at most 20. */
  readonly redirectUris: readonly string[];
}

/**
 * Reads the page a program publishes to identify itself. The address comes from strangers, so an adapter connects only
 * to public addresses, follows no redirect, sends no credential, and stops at a size and a time limit.
 */
export interface ClientMetadataFetcher {
  /**
   * Reads one page.
   *
   * @param page - The page's address, which is the program's `client_id`.
   * @returns What the page says, or why it cannot be used, in general terms.
   * @throws {Error} Never for anything the page or the network does.
   */
  fetch(page: ClientIdPage): Promise<Result<ClientMetadata, ClientPageRefusedError>>;
}
