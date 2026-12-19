import { Uuid, validateUuid } from './uuid';

/**
 * Unique identifier for a repository's push webhook. It is also the last path segment of the
 * webhook's public delivery URL, so it identifies the webhook to the provider without being secret.
 */
export class RepositoryWebhookId extends Uuid {
  private constructor(value: string) {
    super(value);
  }

  /**
   * Creates a new RepositoryWebhookId after validating the UUID format.
   *
   * @param value - A UUID v4 string.
   * @returns A new RepositoryWebhookId instance.
   * @throws {ValidationError} If the value is not a valid UUID v4.
   */
  static create(value: string): RepositoryWebhookId {
    validateUuid(value, 'RepositoryWebhookId');
    return new RepositoryWebhookId(value);
  }
}
