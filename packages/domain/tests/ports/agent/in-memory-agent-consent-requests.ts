import { randomUUID } from 'node:crypto';
import type { AgentConsentRequests, AuthorizationQuery } from '../../../src/ports/agent/agent-consent-requests';
import type { UserId } from '../../../src/value-objects/ids/user-id';

interface StoredConsent {
  readonly userId: string;
  readonly query: AuthorizationQuery;
  readonly expiresAt: Date;
}

/** In-memory consent requests for use-case tests. */
export class InMemoryAgentConsentRequests implements AgentConsentRequests {
  private readonly requests = new Map<string, StoredConsent>();

  async open(userId: UserId, query: AuthorizationQuery, expiresAt: Date): Promise<string> {
    const id = randomUUID();
    this.requests.set(id, { userId: userId.value, query, expiresAt });
    return id;
  }

  async find(requestId: string, userId: UserId, at: Date): Promise<AuthorizationQuery | null> {
    const stored = this.requests.get(requestId);
    if (stored === undefined || stored.userId !== userId.value || stored.expiresAt.getTime() <= at.getTime()) {
      return null;
    }
    return stored.query;
  }
}
