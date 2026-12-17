/** Default port the apps/api internal collaboration server binds to. */
export const COLLAB_INTERNAL_PORT_DEFAULT = 4001;

/**
 * Paths of the internal collaboration auth endpoints (apps/api internal server). Shared so the
 * collab auth-hook URL builder and the API route registration reference one source and cannot drift.
 */
export const COLLAB_AUTH_DOCUMENT_PATH = '/internal/collab/auth/document';
export const COLLAB_AUTH_PRESENCE_PATH = '/internal/collab/auth/presence';

/**
 * Reason the collaboration server gives for turning an editing session away while git is changing the
 * project's content. The browser tells it apart from every other refusal: it ends by itself.
 */
export const COLLAB_REFUSED_DURING_GIT_OPERATION = 'git_operation_in_progress';

/**
 * Query parameter on the collaboration socket's URL through which a browser says which document format
 * it edits in. A page loaded before the server changed format says nothing, or an older value, and is
 * refused before any of its edits reach a document.
 */
export const COLLAB_DOCUMENT_FORMAT_PARAMETER = 'documentFormat';

/**
 * The document format the collaboration server accepts edits in: a shared text holds Unix line breaks
 * only, whatever the file on disk uses. Change the value whenever the meaning of a position in the
 * shared text changes, so that pages still running the earlier code are refused.
 */
export const COLLAB_DOCUMENT_FORMAT = 'unix-line-breaks';

/**
 * Reason the collaboration server gives for refusing a page that edits in an older document format. The
 * page can never be accepted again; only loading it anew helps.
 */
export const COLLAB_REFUSED_OUTDATED_CLIENT = 'client_outdated';

/**
 * Path of the internal content-changed notify endpoint (apps/api internal server). The collab server
 * POSTs here on a debounced live edit so the API can broadcast a content-changed event to the
 * project's SSE subscribers. Shared so the collab notifier and the API route reference one source.
 */
export const COLLAB_CONTENT_CHANGED_PATH = '/internal/collab/content-changed';

/**
 * Path of the API's internal endpoint that renews a guided connection's access token. The git worker
 * POSTs a project id here before it uses a token that is about to run out.
 */
export const GIT_CREDENTIAL_RENEWAL_PATH = '/internal/git/credential-renewal';

/** How a request to renew a project's access token can end. */
export const GIT_CREDENTIAL_RENEWAL_OUTCOMES = ['usable', 'refused', 'unavailable'] as const;

/**
 * One of {@link GIT_CREDENTIAL_RENEWAL_OUTCOMES}: the stored token can be used; the provider no longer
 * renews it, so the user has to connect again; or nothing could be found out, so it is worth retrying.
 */
export type GitCredentialRenewalOutcome = (typeof GIT_CREDENTIAL_RENEWAL_OUTCOMES)[number];
