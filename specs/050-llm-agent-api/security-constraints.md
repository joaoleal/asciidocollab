# Security constraints: Safe API for LLM agents

Constraints the plan, contracts and tasks MUST satisfy. They come from the specification-stage security review
(`security-review-spec.md`); the decisions are the project owner's, taken on 2026-12-20. Requirements that changed
the specification itself live in `spec.md` and are not repeated here.

## Constraints for the plan

| Finding | Constraint |
|---|---|
| SEC-007 | Every OAuth endpoint (authorization, token, device authorization, device-code entry, registration, revocation, introspection) has its own configurable `rateLimitMax`/`rateLimitWindow` pair in the `apps/api/src/config/schema-agent.ts` fragment (composed into `schema.ts` like the other fragments), bound to environment variables, with the limit and its `429` response in the route contract. The agent interface is limited per grant and per client, and live streams are capped per grant. |
| SEC-008 | Withdrawn: agent writes carry no request keys and the server stores no replies (FR-055, research D8), so no record can be replayed across grants. |
| SEC-011 | Exact redirect URI matching; authorization-response issuer identification (RFC 9207); PKCE (S256) for every client, confidential ones included; DPoP proof replay protection with server-issued nonces; the consent approval is a browser route under the existing origin check (`apps/api/src/plugins/origin-check.ts`). |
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

## Declined proposals (accepted risks)

Declined by the project owner on 2026-12-20. They stay open as accepted risks; revisit when the plan's design makes
them cheaper, or if an incident or test shows the gap.

| Finding | Declined proposal | Residual risk |
|---|---|---|
| SEC-001 | Cumulative removal threshold per file and project over 24 hours; daily cap on deletes and moves without approval | Within the daily quota, an agent can remove a document in batches under the per-batch threshold. Mitigated by requiring a git repository for any change without review. |
| SEC-002 | Cap an agent working for another member's request at both members' permissions; no pushes from another member's request | Another editor can steer a user's agent within the user's rights; the requester is recorded and shown on everything that results. |
| SEC-003 | Re-authorize every event at delivery and close streams on any narrowing | Streams close at once on revocation, pause, expiry, removal from the project, disconnection, account deletion or password change, project disabled, instance off or client suspended (FR-010a). A stream open before a role downgrade or a narrowed grant keeps delivering in-scope events until it reconnects; path confinement still applies. |
| SEC-004 | Validate client names against product and member names | An approved client may carry a misleading name; instance administrators approve every client and names render as plain text. |
| SEC-005 | Flag structural changes and leave them out of "Accept all" | A bulk accept can include an added include, passthrough block, attribute definition or external link; invisible and bidirectional characters are shown. |
| SEC-006 | Show the client, approval state and issue time on the code page with an anti-phishing warning | Device-code phishing relies on the user recognising the client on the consent page that follows; codes expire and are attempt-limited. |
