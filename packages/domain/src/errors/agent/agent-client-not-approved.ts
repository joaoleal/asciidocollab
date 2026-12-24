import { DomainError } from '../domain-error';

/**
 * Returned when a person tries to connect a program they may only ask an administrator for: one nobody knows, or one
 * waiting, suspended or removed. It is apart from the OAuth errors so that the person can be led to the page that says
 * what to do next.
 */
export class AgentClientNotApprovedError extends DomainError {
  readonly name = 'AgentClientNotApprovedError';

  /**
   * @param clientId - The program's `client_id`: a stored one, or an acceptable ID-page address.
   */
  constructor(public readonly clientId: string) {
    super('An administrator must approve this program before you can connect it');
  }
}
