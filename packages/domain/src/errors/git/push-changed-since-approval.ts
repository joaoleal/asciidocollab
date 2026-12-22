import { DomainError } from '../domain-error';

/**
 * Raised when a push a person approved would no longer send what they approved: the checked-out branch
 * or the outgoing commits differ from the ones listed when they decided. Nothing is pushed; the agent
 * asks again, so the person sees the commits that would go out now.
 */
export class PushChangedSinceApprovalError extends DomainError {
  readonly name = 'PushChangedSinceApprovalError';

  /** Builds the refusal with the fixed message the approver is shown. */
  constructor() {
    super('The branch or the commits to push changed since the push was approved; nothing was pushed');
  }
}
