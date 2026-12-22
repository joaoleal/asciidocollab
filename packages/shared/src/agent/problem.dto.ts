/** @file Error bodies of the agent interface (RFC 9457) and of the authorization server (RFC 6749). */
import type { AgentRefusalReason } from '@asciidocollab/primitives';
import type { UntrustedTextDto } from './common.dto';
import type { ClaimHolderDto } from './edit-session.dto';

/** Every problem `type` URI of the agent interface starts with this base, followed by `/<code>`. */
export const AGENT_PROBLEM_TYPE_BASE = 'https://asciidocollab.dev/problems';

/**
 * Builds the stable `type` URI for one problem code, so clients branch on the URI and never on prose.
 *
 * @param code - Snake-case problem code, such as `version_too_old` or `refused`.
 * @returns The absolute URI under {@link AGENT_PROBLEM_TYPE_BASE}.
 */
export function agentProblemType(code: string): string {
  return `${AGENT_PROBLEM_TYPE_BASE}/${code}`;
}

/** Why the request was refused, from the one published reason list; a resource outside the grant is a plain 404. */
export interface AgentRefusalDto {
  /** One of the published refusal reasons. */
  reason: AgentRefusalReason;
  /** A sentence for the person reading the agent's log; never internals. */
  detail: string;
}

/** Why one change of an edit batch was not applied. */
export type EditConflictReason = 'changed' | 'claimed';

/** One change of a batch that could not land, with the text now at its place so the agent can retry. */
export interface EditConflictDto {
  /** Position of the change in the request's `edits` array. */
  index: number;
  /** `changed`: the expected text no longer matches; `claimed`: another session holds the region. */
  reason: EditConflictReason;
  /**
   * The live text at the change's anchor. Null when the anchor no longer resolves, when the grant may not
   * read files, or when the texts together would exceed the read limit.
   */
  current: UntrustedTextDto | null;
  /** For a claimed region: the agent that holds it. */
  holder?: ClaimHolderDto;
  /** For a claimed region: ISO time its claim lapses unless that agent goes on. */
  until?: string;
}

/** RFC 9457 body every agent-interface error answers with (`application/problem+json`). */
export interface ProblemDetailsDto {
  /** Stable URI naming the problem; see {@link agentProblemType}. */
  type: string;
  /** Short summary that is the same for every occurrence of the type. */
  title: string;
  /** The HTTP status code, repeated for clients that lose the status line. */
  status: number;
  /** Explanation of this occurrence; never a stack trace, query or internal identifier. */
  detail?: string;
  /** Present when the request was refused by an authorization rule. */
  refusal?: AgentRefusalDto;
  /** Present on a 409 for an edit batch whose changes could not all land. */
  conflicts?: EditConflictDto[];
  /** Present when a version is too old: the version the file is at now, a number for text and `sha256:<hex>` for a binary. */
  currentVersion?: number | string;
  /** Present on a 415 for a refused file: why, one sentence each. */
  reasons?: string[];
  /** Present on a 409 for a claim: position of the refused region in the request's `regions`. */
  index?: number;
  /** Present on a 409 for a claim: the agent that holds the region. */
  holder?: ClaimHolderDto;
  /** Present on a 409 for a claim: ISO time that claim lapses unless the agent goes on. */
  until?: string;
}

/** The RFC 6749 §5.2 error codes plus the device-grant and DPoP extensions the authorization server sends. */
export const OAUTH_ERROR_CODES = [
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'unsupported_response_type',
  'invalid_scope',
  'invalid_target',
  'invalid_authorization_details',
  'access_denied',
  'server_error',
  'temporarily_unavailable',
  'authorization_pending',
  'slow_down',
  'expired_token',
  'use_dpop_nonce',
  'invalid_dpop_proof',
  'invalid_client_metadata',
  'invalid_redirect_uri',
] as const;
/** One OAuth error code. */
export type OAuthErrorCode = (typeof OAUTH_ERROR_CODES)[number];

/** RFC 6749 §5.2 error body of every `/oauth` endpoint. */
export interface OAuthErrorDto {
  /** Machine-readable error code. */
  error: OAuthErrorCode;
  /** Human-readable explanation; never internals. */
  error_description?: string;
}
