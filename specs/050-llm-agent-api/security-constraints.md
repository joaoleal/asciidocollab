# Security constraints: Safe API for LLM agents

Constraints the plan, contracts and tasks MUST satisfy. They come from the specification-stage security review
(`security-review-spec.md`); the decisions are the project owner's, taken on 2026-12-20. Requirements that changed
the specification itself live in `spec.md` and are not repeated here.

## Constraints for the plan

| Finding | Constraint |
|---|---|
| SEC-007 | Every OAuth endpoint (discovery, authorization, decision, token, revocation, registration), and the administrator's review of an ID page, has its own configurable `rateLimitMax`/`rateLimitWindow` pair in the `apps/api/src/config/schema-agent.ts` fragment (composed into `schema.ts` like the other fragments), bound to environment variables, with the limit and its `429` response in the route contract. Failed authentication has one count per address, shared by the token endpoint, revocation and the token exchange. The agent interface is limited per grant and per client, and live streams are capped per grant. |
| SEC-008 | Withdrawn: agent writes carry no request keys and the server stores no replies (FR-055, research D8), so no record can be replayed across grants. |
| SEC-011 | Exact redirect URI matching, except that the port of a loopback address (`127.0.0.1`, `[::1]` or `localhost`, plain `http`) is ignored (RFC 8252 §7.3; rule in [contracts/oauth.md](./contracts/oauth.md)); authorization-response issuer identification (RFC 9207); PKCE (S256) for every client, confidential ones included; Bearer access tokens valid only at `/mcp`, for at most 10 minutes; refresh tokens replaced at every use with no overlap, reuse revoking the grant; the consent approval is a browser route under the existing origin check (`apps/api/src/plugins/origin-check.ts`). |
| SEC-012 | The edge CSP (`docker/Caddyfile`) stays unchanged for every page. It is a floor: an API response that sends a stricter CSP of its own (the SVG sandbox, `sandbox; default-src 'none'`) keeps it, and an API response that sends none gets the edge CSP. After "Allow", the consent page navigates to the client's redirect from script; only if that is impossible may `form-action` be relaxed, and then on the consent route alone. |
| SEC-013 | The plan's Constitution Check records: the security constitution amendment adding delegated agent credentials beside sessions (drafted with the plan); the egress consent mechanism for Principle X (owner opt-in + member grant naming agent and projects); the "no revert, git is the history" integrity trade-off and its mitigation (changes without review need a git repository). |
| SEC-014 | Recorded as accepted residual risk: marking content untrusted does not stop prompt injection; the structural controls (live permission cap, review, thresholds, quotas, no agent-triggered requests) are the defence. |

## Binary files (added with the MCP binary-file requirement)

- Agent uploads call the existing asset upload use case (`UploadAsset`), so media-type validation and the instance
  limit `ASCIIDOCOLLAB_STORAGE_MAX_UPLOAD_BYTES` (default 20 MiB) apply unchanged (Principle IX: no parallel path).
- The request size limit for agent and MCP uploads is the same configured value, enforced before the body is read.
- Downloads are served with the stored media type, `X-Content-Type-Options: nosniff` and
  `Content-Disposition: attachment` for active formats (SVG, HTML), so a file fetched by an agent cannot become an
  active page on the app's origin. Every route that serves a project file's bytes to a browser (the content endpoint,
  the asset and image routes, the review images, the download) sends `nosniff`, a download for any type the app does
  not show inline, and the SVG sandbox, through one helper.
- A text document is stored only as `text/plain`, `text/asciidoc`, `text/csv` or `text/markdown`, whoever writes it;
  any other type becomes `text/plain`. An agent upload to a text path declaring another type is refused.
- MCP binary content is base64 within the same size limit; nothing larger is accepted through MCP.

## Recorded after the final security review

- **Amended on 2026-12-23: Bearer tokens instead of DPoP** (research D2, security constitution 2.0.0). The assistants
  people use send no proofs. The agent interface and the token exchange left the internet at the same time: the edge does
  not route them, and the API answers them only with the service secret (research D4).
- **A change of a grant's access or of a project's agent policy rechecks open streams at once.** An `agents-changed`
  event naming the changed grant, or an `agent-policy-changed` event, makes each open agent stream of that project
  recheck its access immediately, on the api process that handled the change; other processes catch up on their
  periodic recheck (`ASCIIDOCOLLAB_AGENT_STREAM_RECHECK_PERIOD_MS`, 30 s). Revoking a grant or a token closes the
  streams it covers directly.
- **More access is given in the browser only, with a recent password.** `PATCH /auth/me/agents/:grantId` adds a scope, a
  project, paths or time to a grant only from the user's own session, with a password entered within the last five
  minutes, so a stolen session cookie or an unlocked screen cannot widen an agent's reach. No agent route changes a
  grant. Membership, the project's agent policy and the instance's switch and longest lifetime are checked on the
  change, and again on every request, as for a grant given by consent.
- **Pre-existing and out of scope: the REST save is last-writer-wins between people.** In the editor's legacy mode
  (no collaboration session), `PUT …/files/:fileNodeId/content` replaces the text without a version check, so of two
  people saving the same file the later save wins. It predates this feature, refuses viewers, and records each save
  in the audit log; agents never use it (their writes go through the collaboration server with a version check). A
  text save is landed and written by the collaboration server, so a room an agent holds open never drifts from its
  file; when collab refuses it 3 times the save is refused with 503 and nothing is written, and when an answer was lost and no try confirmed it, it answers 503 `SAVE_OUTCOME_UNKNOWN`, the editor sending the same text again.

## Residual risks accepted with the change to Bearer tokens

Accepted by the project owner on 2026-12-23.

| Risk | What limits it |
|---|---|
| A stolen access token works at `/mcp` for at most 10 minutes, with the grant's rights. | It works nowhere else and cannot be renewed. Revoking the grant ends it on the next request. Tokens travel only in the `Authorization` header over TLS; no log holds that header (checked by `scripts/ci/docker.sh` on the running stack). |
| A stolen refresh token works until the assistant renews next, at most about 10 minutes while it is in use, and until the grant ends if it is not. | The second use of a spent refresh token revokes the grant and notifies the person. An unused grant is revoked after 30 days, and every grant has an end date. |
| A program using a shipped ID (`asciidocollab-…`) is not proven: the ID is public, so any program can send it. | The consent page says that the name is not verified and where access is sent. Return addresses are matched exactly, apart from the port of a loopback address. |
| A program that returns to a loopback address is not proven, even with an ID page: another program on the same computer can listen there. | PKCE stops a program that only intercepts the code. Against one that starts the sign-in itself, the consent page advises going on only if the person started the connection. |
| Reading an ID page is an outgoing request to an address an outsider supplied. | Only after an administrator asks; HTTPS to public addresses, connection pinned, no redirect, 5 s, 64 KiB (research D25). |

## Declined proposals (accepted risks)

Declined by the project owner on 2026-12-20. They stay open as accepted risks; revisit when the plan's design makes
them cheaper, or if an incident or test shows the gap.

| Finding | Declined proposal | Residual risk |
|---|---|---|
| SEC-001 | Cumulative removal threshold per file and project over 24 hours; daily cap on deletes and moves without approval | Within the daily quota, an agent can remove a document in batches under the per-batch threshold. Mitigated by requiring a git repository for any change without review. |
| SEC-002 | Cap an agent working for another member's request at both members' permissions; no pushes from another member's request | Another editor can steer a user's agent within the user's rights; the requester is recorded and shown on everything that results. |
| SEC-003 | Re-authorize every event at delivery and close streams on any narrowing | Streams close at once on revocation, pause, expiry, removal from the project, disconnection, account deletion or password change, project disabled, instance off or client suspended (FR-010a). A stream open before a role downgrade or a reduced grant keeps delivering in-scope events until it reconnects; path confinement still applies. |
| SEC-004 | Validate client names against product and member names | An approved client may carry a misleading name; instance administrators approve every client and names render as plain text. |
| SEC-005 | Flag structural changes and leave them out of "Accept all" | A bulk accept can include an added include, passthrough block, attribute definition or external link; invisible and bidirectional characters are shown. |
| SEC-006 | Show the client, approval state and issue time on the code page with an anti-phishing warning | Closed on 2026-12-23: the device-code grant and its page were withdrawn. |
