import type { ProjectId } from '@asciidocollab/domain';
import type { DecryptedCredential } from '../../src/dispatch/decrypted-credential.js';
import type { InitializeCredentialSource } from '../../src/dispatch/initialize-handler.js';

/**
 * A fake `InitializeCredentialSource` for handler tests: seeds a plaintext token per project
 * without ever touching real encryption, and records every `delete` call so a test can assert the
 * handler's abandoned-cleanup actually removes the credential on a failed initialize.
 */
export class FakeInitializeCredentialSource implements InitializeCredentialSource {
  private readonly tokens = new Map<string, string>();

  private readonly accountUsernames = new Map<string, string>();

  private readonly serverUrls = new Map<string, string>();

  /** Every project id `delete` was called for, in call order. */
  readonly deleteCalls: ProjectId[] = [];

  /** Configures `loadDecrypted` to return `token` (and, when given, the stored account username and Data Center server URL) for `projectId`. */
  seed(projectId: ProjectId, token: string, accountUsername?: string, serverUrl?: string): void {
    this.tokens.set(projectId.value, token);
    if (accountUsername !== undefined) this.accountUsernames.set(projectId.value, accountUsername);
    if (serverUrl !== undefined) this.serverUrls.set(projectId.value, serverUrl);
  }

  async loadDecrypted(projectId: ProjectId): Promise<DecryptedCredential | null> {
    const token = this.tokens.get(projectId.value);
    if (token === undefined) return null;
    return {
      token,
      tokenHint: token.length > 0 ? token.slice(-4) : null,
      accountUsername: this.accountUsernames.get(projectId.value) ?? null,
      serverUrl: this.serverUrls.get(projectId.value) ?? null,
    };
  }

  async delete(projectId: ProjectId): Promise<void> {
    this.deleteCalls.push(projectId);
    this.tokens.delete(projectId.value);
  }
}
