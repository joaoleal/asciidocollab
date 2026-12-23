import { DomainError } from '../domain-error';

/** Why a program's ID page could not be read or used; none of them repeats what the server answered. */
export type ClientPageFailure =
  | 'unreachable'
  | 'address_not_public'
  | 'timed_out'
  | 'not_found'
  | 'too_large'
  | 'not_json'
  | 'other_client'
  | 'needs_secret'
  | 'no_return_address';

const MESSAGES: Readonly<Record<ClientPageFailure, string>> = {
  unreachable: 'The page could not be reached.',
  address_not_public: 'The page is not on a public internet address.',
  timed_out: 'The page took too long to answer.',
  not_found: 'The page did not answer with a document.',
  too_large: 'The page is too large.',
  not_json: 'The page is not a JSON document.',
  other_client: 'The page describes another program.',
  needs_secret: 'The program signs in with a secret or key, which an ID page cannot do here.',
  no_return_address: 'The page lists no address this server may send access to.',
};

/**
 * Returned when a program's ID page cannot be used. The message is written for an administrator and general on
 * purpose, so the page's server cannot put words in it.
 */
export class ClientPageRefusedError extends DomainError {
  readonly name = 'ClientPageRefusedError';

  /**
   * @param reason - What went wrong, as one of a closed set.
   */
  constructor(public readonly reason: ClientPageFailure) {
    super(MESSAGES[reason]);
  }
}
