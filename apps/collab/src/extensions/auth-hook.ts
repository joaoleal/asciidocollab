import { createHash } from 'node:crypto';
import type { Extension, onConnectPayload } from '@hocuspocus/server';
import type { Logger } from 'pino';
import { logCollabConnectionDenial } from '../audit-log-denial.js';
import { RepeatedDenials } from '@asciidocollab/infrastructure';
import { parsePresenceRoom, parseRoomName } from '../server.js';
import { isPresenceRoom, COLLAB_AUTH_DOCUMENT_PATH, COLLAB_AUTH_PRESENCE_PATH, COLLAB_REFUSED_DURING_GIT_OPERATION } from '@asciidocollab/shared';

type FetchFunction = typeof globalThis.fetch;

/** Options for AuthHookExtension. */
export interface AuthHookOptions {
  /** Base URL of the apps/api internal server (for example, http://127.0.0.1:4001). */
  apiInternalUrl: string;
  /** Maximum milliseconds to wait for the auth endpoint before rejecting. */
  authTimeoutMs: number;
  /** Pino logger instance. */
  logger: Logger;
  /**
   * Allowlist of accepted WebSocket-handshake Origins (CSWSH defence). An empty
   * list disables the check (development); in production it should list the web app origin(s).
   */
  allowedOrigins?: string[];
  /** Injectable fetch function (defaults to globalThis.fetch). */
  fetch?: FetchFunction;
}

const POLICY_VIOLATION = { code: 1008, reason: 'Policy Violation' };

/** The API's answer while git is changing the project's content; the only refusal that ends by itself. */
const GIT_OPERATION_IN_PROGRESS_STATUS = 409;

/** Who asks for which document, for telling repeats apart. The API names nobody it refuses, so the sign-in cookie stands for the user, as a hash. */
function subjectOf({ documentName, requestHeaders }: onConnectPayload): string {
  const cookie = createHash('sha256').update(requestHeaders.get('cookie') ?? '').digest('base64');
  return `${cookie}|${documentName}`;
}

/** Hocuspocus extension that validates each incoming WebSocket connection against the API auth endpoint. */
export class AuthHookExtension implements Extension {
  private readonly apiInternalUrl: string;
  private readonly authTimeoutMs: number;
  private readonly logger: Logger;
  private readonly allowedOrigins: string[];
  private readonly fetchFn: FetchFunction;
  private readonly denials = new RepeatedDenials();

  /** Creates an AuthHookExtension with the given options. */
  constructor(options: AuthHookOptions) {
    this.apiInternalUrl = options.apiInternalUrl;
    this.authTimeoutMs = options.authTimeoutMs;
    this.logger = options.logger;
    this.allowedOrigins = options.allowedOrigins ?? [];
    this.fetchFn = options.fetch ?? globalThis.fetch;
  }

  /** Rejects the connection, logging the denial with resource + reason (never the cookie). */
  private deny(
    payload: onConnectPayload,
    reason: string,
    { refusal = POLICY_VIOLATION, errorClass }: { refusal?: typeof POLICY_VIOLATION; errorClass?: string } = {},
  ): never {
    const repeated = this.denials.isRepeat(subjectOf(payload), reason);
    logCollabConnectionDenial(this.logger, { resource: payload.documentName, reason, errorClass }, repeated);
    throw refusal;
  }

  /**
   * Builds the resource-specific internal-auth URL from the WS room name. The collab server owns
   * room-name parsing; the API authorizes typed params (split endpoints: /document vs /presence,
   * with paths from the shared constants so they cannot drift). A malformed room name (the typed
   * parsers throw on a non-UUID id) is rejected here, so this always returns a URL or denies.
   */
  private buildAuthUrl(payload: onConnectPayload, presence: boolean): string {
    const { documentName } = payload;
    try {
      if (presence) {
        const { projectId } = parsePresenceRoom(documentName);
        return `${this.apiInternalUrl}${COLLAB_AUTH_PRESENCE_PATH}?projectId=${encodeURIComponent(projectId.value)}`;
      }
      const { projectId, yjsStateId } = parseRoomName(documentName);
      return `${this.apiInternalUrl}${COLLAB_AUTH_DOCUMENT_PATH}?projectId=${encodeURIComponent(projectId.value)}&yjsStateId=${encodeURIComponent(yjsStateId.value)}`;
    } catch {
      this.deny(payload, 'invalid_room');
    }
  }

  /** Called by Hocuspocus for each new WebSocket connection; throws to reject. */
  async onConnect(payload: onConnectPayload): Promise<void> {
    const { documentName, requestHeaders } = payload;

    // Reject cross-site WebSocket hijacking attempts by enforcing an Origin allowlist
    // before doing any work. Skipped when no allowlist is configured (development).
    if (this.allowedOrigins.length > 0) {
      // Hocuspocus v4 delivers requestHeaders as a web Headers object (case-insensitive .get()).
      const origin = requestHeaders.get('origin');
      if (!origin || !this.allowedOrigins.includes(origin)) {
        this.deny(payload, 'origin_not_allowed');
      }
    }

    const cookie = requestHeaders.get('cookie');
    const presence = isPresenceRoom(documentName);
    const url = this.buildAuthUrl(payload, presence);

    let response: Awaited<ReturnType<FetchFunction>>;
    try {
      response = await this.fetchFn(url, {
        signal: AbortSignal.timeout(this.authTimeoutMs),
        headers: cookie ? { Cookie: cookie } : {},
      });
    } catch (error) {
      const errorClass = error instanceof Error ? error.constructor.name : 'Error';
      this.deny(payload, 'auth_unreachable', { errorClass });
    }

    if (response.status === GIT_OPERATION_IN_PROGRESS_STATUS) {
      this.deny(payload, COLLAB_REFUSED_DURING_GIT_OPERATION, {
        refusal: { ...POLICY_VIOLATION, reason: COLLAB_REFUSED_DURING_GIT_OPERATION },
      });
    }
    if (response.status !== 200) {
      this.deny(payload, `auth_status_${response.status}`);
    }

    const body: unknown = await response.json().catch(() => null);

    if (presence) {
      // Presence: { userId } (no role). Enforce read-only at the WS layer so a member
      // cannot write document updates into the presence room's shared doc; awareness (the presence
      // channel) is NOT gated by readOnly, so clients still publish which file they have open.
      if (typeof body === 'object' && body !== null && 'userId' in body && typeof body.userId === 'string') {
        payload.context.userId = body.userId;
        payload.connectionConfig.readOnly = true;
        this.denials.granted(subjectOf(payload));
        return;
      }
      this.deny(payload, 'auth_malformed_response');
    } else {
      // Document: { role, userId }. Enforce the read-only boundary for observers:
      // Hocuspocus rejects inbound document updates on a read-only connection, so client-side
      // read-only is not relied upon as the authorization boundary.
      if (
        typeof body === 'object' &&
        body !== null &&
        'role' in body &&
        (body.role === 'editor' || body.role === 'observer') &&
        'userId' in body &&
        typeof body.userId === 'string'
      ) {
        payload.context.role = body.role;
        payload.context.userId = body.userId;
        payload.connectionConfig.readOnly = body.role === 'observer';
        this.denials.granted(subjectOf(payload));
        return;
      }
      this.deny(payload, 'auth_malformed_response');
    }
  }
}
