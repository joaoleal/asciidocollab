import { DomainError } from '../domain-error';

/**
 * The OAuth 2.1 error codes the authorization server's use cases return (RFC 6749 §5.2, RFC 8628 §3.5,
 * RFC 8707, RFC 9396, RFC 9449, RFC 7591). The routes send them as they are.
 */
export type AgentOAuthErrorCode =
  | 'invalid_request'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unauthorized_client'
  | 'unsupported_grant_type'
  | 'unsupported_response_type'
  | 'invalid_scope'
  | 'invalid_target'
  | 'invalid_authorization_details'
  | 'invalid_redirect_uri'
  | 'invalid_client_metadata'
  | 'access_denied'
  | 'authorization_pending'
  | 'slow_down'
  | 'expired_token'
  // Not a token endpoint code of RFC 6749: `invalid_grant` would tell the client to throw its tokens away.
  | 'temporarily_unavailable'
  // Not an RFC code: the device page's answer to a user code that matches nothing waiting.
  | 'invalid_code';

/**
 * Returned by an authorization-server use case when a request is refused for a protocol reason. The
 * description is written for the agent's developer and never names internals, ids or secrets.
 */
export class AgentOAuthError extends DomainError {
  readonly name = 'AgentOAuthError';

  /**
   * @param code - The RFC error code sent as `error`.
   * @param description - A safe sentence for `error_description`.
   */
  constructor(
    public readonly code: AgentOAuthErrorCode,
    public readonly description: string,
  ) {
    super(description);
  }
}
