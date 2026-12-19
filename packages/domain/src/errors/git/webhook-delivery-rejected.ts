import { DomainError } from '../domain-error';

/**
 * Raised when an inbound webhook delivery is refused — whatever the cause: an unknown webhook id, a
 * provider that does not match the webhook's, or a signature that does not verify. One error for all
 * of them on purpose: the response must not tell a caller which guess was wrong.
 */
export class WebhookDeliveryRejectedError extends DomainError {
  readonly name = 'WebhookDeliveryRejectedError';

  /** Builds the refusal with its fixed, uninformative message. */
  constructor() {
    super('The webhook delivery was not accepted');
  }
}
