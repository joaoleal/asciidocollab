# Contract: Authorization Server (apps/api)

**Feature**: `050-llm-agent-api` | OAuth 2.1, RFC 9700 | [research D1–D3](../research.md)

Every endpoint has its own configurable limit in `apps/api/src/config/schema-agent.ts` (`agent.oauth.<endpoint>.
rateLimitMax` / `rateLimitWindow`, env `ASCIIDOCOLLAB_AGENT_OAUTH_<ENDPOINT>_RATE_LIMIT_{MAX,WINDOW}`) and answers
`429` with `Retry-After` when exceeded (SEC-007). Errors follow RFC 6749 §5.2 (`{ error, error_description }`). While
`agents.mode = off`, `authorize`, `decision`, `device_authorization`, `token` (every grant type, token exchange
included), `introspect` and `register` refuse with `access_denied` / `temporarily_unavailable` as fits the endpoint;
`revoke`, `device/verify` and discovery stay available so people can end what they started.

The public base URL is the existing `ASCIIDOCOLLAB_API_FRONTEND_URL` setting. It gives the `issuer`, the RFC 9728
`resource`, and the expected DPoP `htu` (base URL plus request path); request headers are never used for any of them
(research D2).

## Discovery

| Route | Body | Notes |
|---|---|---|
| `GET /.well-known/oauth-authorization-server` | RFC 8414 metadata | `issuer`, endpoints below, `grant_types_supported` = `authorization_code`, `refresh_token`, `urn:ietf:params:oauth:grant-type:device_code`, `urn:ietf:params:oauth:grant-type:token-exchange` (listed once the MCP server ships); `code_challenge_methods_supported: ["S256"]`; `dpop_signing_alg_values_supported: ["ES256","EdDSA"]`; `authorization_response_iss_parameter_supported: true`; `authorization_details_types_supported: ["asciidocollab_project"]`; `registration_endpoint` only when self-registration is on. Rate limit: `discovery`. |
| `GET /.well-known/oauth-protected-resource/agent/v1` | RFC 9728 | `resource`, `authorization_servers`, `scopes_supported`, `dpop_bound_access_tokens_required: true` |

## Authorization code + PKCE

`GET /oauth/authorize` — browser. Params: `response_type=code`, `client_id`, `redirect_uri` (exact match), `scope`,
`state`, `code_challenge`, `code_challenge_method=S256` (required for every client), `resource` (RFC 8707,
`…/agent/v1` or `…/mcp`), optional `authorization_details` (RFC 9396):

```json
[{ "type": "asciidocollab_project", "projects": ["<uuid>"], "paths": ["chapters/**"], "expires_in": 2592000 }]
```

- Not signed in → redirect to sign-in (`/login?redirect=…`), then back. Signed in with an email address not yet
  confirmed (the session, or else the stored user, decides, so a confirmation in another browser counts) → redirect to
  `/verify-email-required?redirect=…`, which asks for the confirmation and offers to continue to the same authorization
  request; sign-in would only send a signed-in person on to the dashboard and lose it. Signed in and confirmed →
  redirect to the web consent page `/agent-consent` (outside `/oauth`, which the edge routes to the API).
- Unknown client, unapproved client, or `redirect_uri` mismatch → an error page, **never** a redirect.
- `redirect_uri` matching is exact, character for character, with one exception (RFC 8252 §7.3): a registered loopback
  URI without a port, `http://127.0.0.1/…`, `http://[::1]/…` or `http://localhost/…`, matches the same URI with any
  port from 1 to 65535. A registered URI with a port matches that port only. A client may register `https` URIs and
  plain `http` ones to those three hosts only, the host compared whole (so `localhost.example.com` and
  `127.0.0.1.nip.io` are refused), canonical, with no fragment, wildcard or user information. `localhost` is accepted
  because the MCP authorization specification allows it and assistants register it.
- Otherwise renders the consent page (FR-003, FR-085).

`POST /oauth/authorize/decision` — browser session + origin check (SEC-011). Body: `{ requestId, approve, scopes,
projects, paths, expiresAt, allowRequestsFromEditors }`; may only narrow what was requested. Only `requestId` and
`approve` are required: a denial grants nothing, so the consent page sends it without `expiresAt` (the end-date field may
be empty). An approval always carries one; the page keeps Allow disabled until a day is chosen. Response `200 { redirectTo }`
(the page navigates by script, SEC-012) with `code`, `state` and `iss` (RFC 9207), or `error=access_denied`.
A request is decided once: the first approval or denial to be recorded stands, and any other decision of the same
`requestId`, from another tab or a resubmission, answers `400 { error: { code: 'invalid_request', message: 'The
consent request was already decided.' } }` and creates nothing. A device request decided elsewhere first, even between
the page's read and its own approval or denial, answers `400 invalid_request` 'The device request is no longer waiting
for a decision.' the same way: a late denial never reports `status=denied` over an approval that stands. A decision
refused for its choices (a widened scope, a disabled project) decides nothing, so the page may correct and resend it. A
denial that stands, of a code request or a device request, is audited as `agent.consent_denied` (the client, the
flow, and the scopes and projects asked for); a denial refused because the request was already decided writes nothing.
Rate limit: `decision`.

## Device authorization (RFC 8628)

| Route | Notes |
|---|---|
| `POST /oauth/device_authorization` | `client_id`, `scope`, `resource`, optional `authorization_details`. `200 { device_code, user_code, verification_uri, verification_uri_complete, expires_in: 600, interval: 5 }`. Rate limit: `deviceAuthorization`. A wrong client secret counts as a failed authentication of its address, as at the token endpoint. |
| `GET /device` | web page (`apps/web`), not an API route: where the user enters the code (FR-085). |
| `POST /oauth/device/verify` | browser session + origin check. `{ userCode }` → `200 { requestId }` leading to the consent form, or `400 invalid_code`; attempt-limited per session and per address with lockout (FR-004). Rate limit: `deviceVerify`. |

## Token endpoint

`POST /oauth/token` (form-encoded, `DPoP` header required). Rate limit: `token`.

| grant_type | Inputs | Result |
|---|---|---|
| `authorization_code` | `code`, `redirect_uri`, `code_verifier`, `client_id` (+ secret for confidential) | access + refresh, both bound to the proof's `jkt` |
| `urn:ietf:params:oauth:grant-type:device_code` | `device_code`, `client_id` | `authorization_pending`, `slow_down`, `access_denied`, `expired_token`, or tokens |
| `refresh_token` | `refresh_token` | new access + new refresh (same family); a spent refresh token revokes the grant and answers `invalid_grant` |
| `urn:ietf:params:oauth:grant-type:token-exchange` | `subject_token` (an `MCP`-audience access token), `subject_token_type=…:access_token`, `resource=…/agent/v1`, `subject_dpop` (the DPoP proof the agent sent with its MCP request: `htu` = the MCP URL, `htm` one of the methods MCP Streamable HTTP uses there, `GET`, `POST` or `DELETE`, checked against the proof's own `htm` and never chosen by the caller; at most 60 s old) | any caller: the result can never be broader. An `AGENT_API` access token for the same grant, user and permissions, bound to the key of the caller's own `DPoP` proof, lifetime ≤ 5 minutes, no refresh token, revoked with the subject token (`AgentToken.subjectTokenId`); audit records carry `via: 'mcp'` (research D16) |

An authorization code is spent only by an exchange that matches its client, `redirect_uri`, PKCE verifier and the key
committed with `dpop_jkt`, all checked against the stored code before it is used; an exchange that fails any of them
answers `invalid_grant` and leaves the code to the client it was issued for. Of exchanges racing with one code, exactly
one is the use. A later exchange that passes every check is a reuse: it answers `invalid_grant` and revokes the grant
(`CODE_REUSE`).

A refresh or an exchange for a paused grant answers `503 temporarily_unavailable`: the tokens stay good and work again
once it is resumed, so it neither spends the refresh token nor counts as a failed authentication.

Success: `{ access_token, token_type: "DPoP", expires_in: 600, refresh_token, scope, authorization_details }`.
Rate limit: `token`, and the failed-authentication limit (a wrong client, code, refresh or subject token), both per
address. The failure count is one per address, shared with `revoke`, `introspect` and the agent interface. A request from an address in `ASCIIDOCOLLAB_AGENT_MCP_SERVER_ADDRESSES` counts under the agent address the MCP
server forwards in `X-Forwarded-For`; nobody else's forwarded address is believed ([mcp.md](./mcp.md)).
`DPoP` nonce: a missing or stale nonce answers `400 use_dpop_nonce` with a `DPoP-Nonce` header; every answer to a request
whose proof was good, success or not, carries the nonce for the next one.

## Revocation and introspection

| Route | Notes |
|---|---|
| `POST /oauth/revoke` (RFC 7009) | `token`, `token_type_hint`; revoking a refresh token revokes the grant; revoking an access token revokes it and every token exchanged from it, and closes the event streams opened with any of them (`access-revoked`, at once on the API process that revoked it, within one re-check period on any other); always `200`. Rate limit: `revoke`, and the failed-authentication limit: a wrong client secret counts for the address, and a locked-out address answers `429` before anything runs. |
| `POST /oauth/introspect` (RFC 7662) | confidential clients only, and only approved ones: a pending, suspended or removed client answers `400 unauthorized_client`, as at the token endpoint, and does not count as a failed authentication; `{ active, scope, client_id, sub, exp, cnf: { jkt }, aud, authorization_details }` only for a live token issued to the calling client, otherwise `{ active: false }`; a refresh token already spent on a renewal is not live, though it is kept to detect its reuse, and neither is a token whose client stopped being approved. `apps/mcp` does not call it: it checks each MCP request itself (research D24). Rate limit: `introspect`, per address before the caller is authenticated and per client after it, and the failed-authentication limit (a wrong client secret, or a public client, counts for the address; a locked-out address answers `429` before anything runs); every call audited. |

## Dynamic registration (RFC 7591)

`POST /oauth/register` exists only when `agents.clientSelfRegistration` is on; its `redirect_uris` follow the rule under
*Authorization code + PKCE*; a new client starts `PENDING` and cannot
be granted until an administrator approves it (FR-011). Rate limit: `register`.
