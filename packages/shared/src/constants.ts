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
 * Reason the collaboration server gives for ending the sessions of a project that was deleted. The browser
 * tells it apart from every other end: there is nothing to come back to.
 */
export const COLLAB_PROJECT_DELETED = 'project_deleted';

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

/**
 * The version of an empty text (`sha256:<hex>` of no bytes), which a newly created file holds. A page saves
 * a new file's first text against it, so an edit made to the file since it was created is never replaced
 * unseen. The domain computes every other text version itself.
 */
export const EMPTY_TEXT_VERSION = 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
