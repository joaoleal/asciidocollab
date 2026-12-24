import { DomainError } from '../domain-error';

/** Returned when a program cannot be asked for because the person, or the instance, has too many requests waiting. */
export class AgentRequestsFullError extends DomainError {
  readonly name = 'AgentRequestsFullError';

  /** Builds the refusal with the sentence the person is shown. */
  constructor() {
    super('Too many programs are waiting for approval. Ask an administrator to decide on them first.');
  }
}
