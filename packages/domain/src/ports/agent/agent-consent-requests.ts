import type { UserId } from '../../value-objects/ids/user-id';

/** The parameters of `GET /oauth/authorize`, each as sent or absent. */
export interface AuthorizationQuery {
  /** `response_type`; must be `code`. */
  readonly responseType?: string;
  /** `client_id`. */
  readonly clientId?: string;
  /** `redirect_uri`; must match a registered one exactly. */
  readonly redirectUri?: string;
  /** `scope`, space separated. */
  readonly scope?: string;
  /** `state`, returned unchanged. */
  readonly state?: string;
  /** `code_challenge`. */
  readonly codeChallenge?: string;
  /** `code_challenge_method`; must be `S256` for every client. */
  readonly codeChallengeMethod?: string;
  /** `resource` (RFC 8707): the agent interface or the MCP server. */
  readonly resource?: string;
  /** `authorization_details` (RFC 9396), as JSON text. */
  readonly authorizationDetails?: string;
  /** `dpop_jkt` (RFC 9449 §10): the key the client will bind its tokens to. */
  readonly dpopJkt?: string;
}

/** What a consent page decides on: a validated authorization request, or a device authorization. */
export type PendingConsent =
  | { readonly kind: 'authorize'; readonly query: AuthorizationQuery }
  | { readonly kind: 'device'; readonly deviceAuthorizationId: string };

/**
 * Holds what a consent page is deciding on, between the request that opened it and the decision, under
 * an opaque `requestId` bound to the signed-in user. A request id opened for one user is never found for
 * another, and none is found after it expires; the decision re-validates everything it reads.
 */
export interface AgentConsentRequests {
  /**
   * Opens a consent request.
   *
   * @param userId - The signed-in user the page is shown to.
   * @param consent - What is being decided.
   * @param expiresAt - When the request stops being found.
   * @returns The opaque `requestId` the consent page carries.
   * @throws {Error} Only on a storage failure.
   */
  open(userId: UserId, consent: PendingConsent, expiresAt: Date): Promise<string>;

  /**
   * Finds an open consent request.
   *
   * @param requestId - The id the page sent.
   * @param userId - The signed-in user deciding.
   * @param at - The time of the lookup.
   * @returns What is being decided, or null when the id is unknown, expired, tampered with or another user's.
   * @throws {Error} Only on a storage failure.
   */
  find(requestId: string, userId: UserId, at: Date): Promise<PendingConsent | null>;
}
