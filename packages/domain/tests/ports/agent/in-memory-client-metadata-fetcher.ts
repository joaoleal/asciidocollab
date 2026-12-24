import { ClientPageRefusedError } from '../../../src/errors/agent/client-page-refused';
import type { ClientPageFailure } from '../../../src/errors/agent/client-page-refused';
import type { ClientMetadata, ClientMetadataFetcher } from '../../../src/ports/agent/client-metadata-fetcher';
import type { Result } from '../../../src/types/result';
import type { ClientIdPage } from '../../../src/value-objects/agent/client-id-page';

/** In-memory `ClientMetadataFetcher`: answers what a test published, and remembers every address it was asked for. */
export class InMemoryClientMetadataFetcher implements ClientMetadataFetcher {
  /** The addresses read, oldest first. */
  readonly fetched: string[] = [];

  private readonly pages = new Map<string, ClientMetadata | ClientPageFailure>();

  /**
   * Makes a page answer from now on.
   *
   * @param address - The page's address.
   * @param answer - What the page says, or why it cannot be used.
   */
  publish(address: string, answer: ClientMetadata | ClientPageFailure): void {
    this.pages.set(address, answer);
  }

  async fetch(page: ClientIdPage): Promise<Result<ClientMetadata, ClientPageRefusedError>> {
    this.fetched.push(page.value);
    // A real read lets other work run before it answers.
    await new Promise((resolve) => setImmediate(resolve));
    const answer = this.pages.get(page.value) ?? 'not_found';
    if (typeof answer === 'string') return { success: false, error: new ClientPageRefusedError(answer) };
    return { success: true, value: answer };
  }
}
