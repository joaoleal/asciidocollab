# Contract: Authorization Server (apps/api)

**Feature**: `050-llm-agent-api` | OAuth 2.1, RFC 9700, MCP authorization | [research D1, D2, D25](../research.md)

There is one way to connect an assistant: the person signs in through their browser (authorization code with PKCE), and
the assistant calls the MCP server at `/mcp` with a short-lived Bearer token. Nothing else is public: the agent
interface `/agent/v1` and the token exchange answer only the MCP server.

Every endpoint has its own configurable limit in `apps/api/src/config/schema-agent.ts` (`agent.oauth.<endpoint>.
rateLimitMax` / `rateLimitWindow`, env `ASCIIDOCOLLAB_AGENT_OAUTH_<ENDPOINT>_RATE_LIMIT_{MAX,WINDOW}`) and answers
`429` with `Retry-After` when exceeded (SEC-007). Every count by address takes an IPv6 `/64` as one address and a mapped
IPv4 address as the IPv4 one. Errors follow RFC 6749 §5.2 (`{ error, error_description }`). While
`agents.mode = off`, `authorize`, `decision`, `token`, the exchange and `register` refuse with `access_denied` /
`temporarily_unavailable` as fits the endpoint; `revoke` and discovery stay available so people can end what they
started.

The public base URL is the existing `ASCIIDOCOLLAB_API_FRONTEND_URL` setting. It gives the `issuer` and the RFC 9728
`resource`; request headers are never used for either.

## Discovery

| Route | Body | Notes |
|---|---|---|
| `GET /.well-known/oauth-authorization-server` | RFC 8414 metadata | `issuer`, endpoints below, `grant_types_supported: ["authorization_code","refresh_token"]`; `response_types_supported: ["code"]`; `code_challenge_methods_supported: ["S256"]`; `token_endpoint_auth_methods_supported: ["none","client_secret_basic","client_secret_post"]` (as implemented; `none` is required for ID pages to be used); `client_id_metadata_document_supported: true`; `authorization_response_iss_parameter_supported: true`; `authorization_details_types_supported: ["asciidocollab_project"]`; `registration_endpoint` only when self-registration is on. Rate limit: `discovery`. |
| `GET /.well-known/oauth-protected-resource/mcp` | RFC 9728 | `resource` (`…/mcp`), `authorization_servers`, `scopes_supported`, `bearer_methods_supported: ["header"]` |

No document describes `/agent/v1`: it is internal.

## Agent clients: how a program is identified

| Kind | `client_id` | `createdVia` | How it becomes usable |
|---|---|---|---|
| Preconfigured, with an ID page | the program's published `https` address (Client ID Metadata Document) | `PRECONFIGURED` | ships approved |
| Preconfigured, with a shipped ID | a fixed public id of ours, e.g. `asciidocollab-cursor`, which the person puts in the program's settings | `PRECONFIGURED` | ships approved |
| Another program with an ID page | its published `https` address | `METADATA_DOCUMENT` | a signed-in person asks for it on our own page; an administrator reviews, then approves it |
| Added by hand | `ac_…` | `ADMIN` | approved by an administrator |
| Self-registered (RFC 7591) | `ac_…` | `DYNAMIC_REGISTRATION` | only while the instance setting is on (off by default); approved by an administrator |

**Preconfigured clients are starting data, not a rule.** The list is one constant in `apps/api`. At start the API adds
each entry whose `client_id` has no row, in any state; it never changes a row that exists. An administrator's suspension
or removal therefore survives restarts and upgrades. No other code names a program. Entries with an ID page carry a copy
of its name and return addresses, so an instance without internet access can use them.

| Preconfigured program | `client_id` | Return addresses |
|---|---|---|
| Claude Code | `https://claude.ai/oauth/claude-code-client-metadata` | `http://localhost/callback`, `http://127.0.0.1/callback` |
| Visual Studio Code | `https://vscode.dev/oauth/client-metadata.json` | `http://127.0.0.1:33418/`, `https://vscode.dev/redirect` |
| GitHub Copilot CLI | `https://github.com/copilot/cli/client-metadata.json` | `http://127.0.0.1/`, `http://127.0.0.1/callback` |
| Codex | `https://chatgpt.com/oauth/codex/client.json` | `http://127.0.0.1/callback`, `http://localhost/callback` |
| Google Antigravity | `https://antigravity.google/oauth/client-metadata.json` | `https://antigravity.google/oauth-callback` |
| opencode | `https://opencode.ai/oauth/opencode/client.json` | `http://127.0.0.1/callback`, `http://localhost/callback`, `http://127.0.0.1/mcp/oauth/callback` |
| Cursor | `asciidocollab-cursor` | `http://localhost:8787/callback`, `https://www.cursor.com/agents/mcp/oauth/callback` |
| Gemini CLI | `asciidocollab-gemini-cli` | `http://localhost/oauth/callback` |
| JetBrains Junie | `asciidocollab-junie` | `http://localhost/callback` |
| GitHub Copilot CLI (fixed ID) | `asciidocollab-copilot-cli` | `http://127.0.0.1/`, `http://127.0.0.1/callback` |

Names and addresses of the programs with an ID page are those of the page itself, so the daily read finds no change.

**ID pages.**

- The address must be canonical `https`, on the default port, at most 512 characters, with a path other than `/`, and
  no user information, query, fragment or dot segment; the host is a DNS name, never an IP address, `localhost`, or a
  name without a dot.
- **An address nobody approved is never fetched because someone asked to connect.** `authorize` with an unknown address
  stores nothing: any image, link or page can send a signed-in browser there. It leads the person to our page
  `/agent-request`, where they press a button to ask (`POST /auth/me/agent-request`, [browser API](browser-api.md)).
  That records a `PENDING` client with no name and no return addresses, once per address, and only for a signed-in
  person with a confirmed email address; at most 5 pending requests per person and 100 on the instance. Nothing
  redirects to the program.
- An administrator's **Review** fetches the page and stores what it says. **Approve** is refused until that has
  succeeded, and applies to the values the administrator was shown (`updatedAt`), like *reinstate* and *remove*. A review
  that finds another name, host or scheme sends an approved **or suspended** client back to `PENDING`, so new values are
  always approved and never let in by a reinstatement.
- A page is accepted when it answers `200` with JSON, its `client_id` equals the address exactly, its
  `token_endpoint_auth_method` is `none` or absent, `client_name` passes the name rule (else the host is the name), and at
  least one of its `redirect_uris` passes the return-address rule; the others are left out. At most 20 are kept.
- The fetch: `GET`, `https` only, no redirect followed, 5 s in all, at most 64 KiB, no cookie or credential sent. The
  name is resolved once, every address it gives must be public (no private, loopback, link-local, shared, multicast,
  reserved or IPv4-mapped/translated address), and the connection goes to the checked address, so a second lookup
  cannot change it. A failure tells the administrator what was wrong in general terms, never the answer's content.
- An approved client's page is read again at `authorize` when the stored copy is older than 24 hours, one fetch at a time
  per client. A failed read keeps the stored copy. When the name or a return-address *host or scheme* changed, the new
  copy is **not** used: the stored one stays and the administrator sees that the program changed and must be reviewed.

**Return addresses** (`redirect_uri`). A client may register:

- canonical `https`;
- plain `http` to `127.0.0.1`, `[::1]` or `localhost`, the host compared whole (so `localhost.example.com` and
  `127.0.0.1.nip.io` are refused);

An application link (`cursor://…`) is refused: no program in the list needs one, and any other program on the computer may claim
its scheme.

None may hold a fragment, wildcard or user information. Matching is exact, character for character, with one exception
(RFC 8252 §7.3): for a loopback address the port is ignored.

## Authorization code + PKCE

`GET /oauth/authorize` — browser. Params: `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`,
`code_challenge`, `code_challenge_method=S256` (required for every client), `resource` (RFC 8707, `…/mcp`, the only
resource; absent means the same), optional `authorization_details` (RFC 9396):

```json
[{ "type": "asciidocollab_project", "projects": ["<uuid>"], "paths": ["chapters/**"], "expires_in": 2592000 }]
```

- A request whose `Sec-Fetch-Dest` header is present and not `document` (an image, frame or script) → `403` error page,
  before anything else is looked at and without counting against the address's rate limit.
- Not signed in → redirect to sign-in (`/login?redirect=…`), then back. Signed in with an email address not yet
  confirmed (the session, or else the stored user, decides, so a confirmation in another browser counts) → redirect to
  `/verify-email-required?redirect=…`, which asks for the confirmation and offers to continue to the same authorization
  request; sign-in would only send a signed-in person on to the dashboard and lose it. Signed in and confirmed →
  redirect to the web consent page `/agent-consent` (outside `/oauth`, which the edge routes to the API).
- A program not approved: an unknown but acceptable ID-page address, or a `PENDING`, `SUSPENDED` or `REMOVED` client →
  `302` to our own page `/agent-request?client_id=…`, storing nothing. **Never** a redirect to the program.
- Any other unknown client, or a `redirect_uri` mismatch → an error page, **never** a redirect. The page loads nothing; its
  one inline style is allowed by hash.
- Otherwise renders the consent page (FR-003, FR-085). It shows, besides the choices: the program's name; for an ID page its
  host as the verified maker, for every other client that the name is **not verified**; and where access is sent: the
  return address's host, or for a loopback address "a program on this computer" with the advice to continue only if the
  person started this connection themselves.

`POST /oauth/authorize/decision` — browser session + origin check (SEC-011). Body: `{ requestId, approve, scopes,
projects, paths, expiresAt, allowRequestsFromEditors }`; may only narrow what was requested. Only `requestId` and
`approve` are required: a denial grants nothing, so the consent page sends it without `expiresAt` (the end-date field may
be empty). An approval always carries one; the page keeps Allow disabled until a day is chosen. Response `200 { redirectTo }`
(the page navigates by script, SEC-012) with `code`, `state` and `iss` (RFC 9207), or `error=access_denied`.
A request is decided once: the first approval or denial to be recorded stands, and any other decision of the same
`requestId`, from another tab or a resubmission, answers `400 { error: { code: 'invalid_request', message: 'The
consent request was already decided.' } }` and creates nothing.  A decision
refused for its choices (a widened scope, a disabled project) decides nothing, so the page may correct and resend it. A
denial that stands is audited as `agent.consent_denied` (the client, and the scopes and projects asked for); a denial refused because the request was already decided writes nothing.
Rate limit: `decision`.


## Token endpoint

`POST /oauth/token` (form-encoded). Rate limit: `token`.

| grant_type | Inputs | Result |
|---|---|---|
| `authorization_code` | `code`, `redirect_uri`, `code_verifier`, `client_id` (+ secret for confidential), `resource` | access (audience `MCP`) + refresh |
| `refresh_token` | `refresh_token`, `client_id`, `resource` | new access + new refresh (same family); a spent refresh token revokes the grant and answers `invalid_grant`, with no overlap period |

An authorization code is spent only by an exchange that matches its client, `redirect_uri` and PKCE verifier, all checked
against the stored code before it is used; an exchange that fails any of them answers `invalid_grant` and leaves the code
to the client it was issued for. Of exchanges racing with one code, exactly one is the use. A later exchange that passes
every check is a reuse: it answers `invalid_grant` and revokes the grant (`CODE_REUSE`).

A refresh token is honoured only for the client it was issued to. A refresh for a paused grant answers
`503 temporarily_unavailable`: the tokens stay good and work again once it is resumed, so it neither spends the refresh
token nor counts as a failed authentication.

Success: `{ access_token, token_type: "Bearer", expires_in: 600, refresh_token, scope, authorization_details }` with
`Cache-Control: no-store`. Rate limit: `token`, and the failed-authentication limit (a wrong client, code or refresh
token), both per address. The failure count is one per address, shared with `revoke` and the exchange.

## Revocation

`POST /oauth/revoke` (RFC 7009): `token`, `token_type_hint`; revoking a refresh token revokes the grant; revoking an access
token revokes it and every token exchanged from it, and closes the event streams opened with any of them
(`access-revoked`, at once on the API process that revoked it, within one re-check period on any other); always `200`.
Rate limit: `revoke`, and the failed-authentication limit: a wrong client secret counts for the address, and a locked-out
address answers `429` before anything runs.

There is no introspection endpoint and no device authorization.

## Internal: the MCP server's token exchange

`POST /internal/agent/exchange`, JSON `{ "token": "<MCP access token>" }`. The edge has no route to it.

- **Service secret.** This route and every `/agent/v1` route require `X-Agent-Internal-Secret` equal to
  `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET` (one value, set on `apps/api` and `apps/mcp`; at least 32 characters, compared in
  constant time, redacted from logs). It is checked before anything else, the body included. A missing or wrong secret,
  or an API with none configured, answers `404` with the body of an unknown route. In production both programs refuse to
  start without it.
- `200 { accessToken, expiresIn, personId }`: an `AGENT_API` token for the same grant, user and permissions; lives at most 5
  minutes and never past the MCP token or the grant; no refresh token; revoked with the MCP token
  (`AgentToken.subjectTokenId`). Audit records carry `via: 'mcp'`. `personId` is the
  grant's user, for the MCP server's own per-person limits; it never reaches the assistant, `/agent/v1/me` or a tool
  result.
- `401 { error: "invalid_token" }`: unknown, expired, revoked or wrong-audience token, or an ended grant or unusable client;
  counts as a failed authentication of the address in `X-Forwarded-For`, believed only from
  `ASCIIDOCOLLAB_AGENT_MCP_SERVER_ADDRESSES` ([mcp.md](./mcp.md)). A locked-out address answers `429` with `Retry-After`.
- `503 { error: "temporarily_unavailable" }` for a paused grant, `403 { error: "access_denied" }` while agents are off;
  neither counts as a failure.

The MCP token itself never reaches `/agent/v1`, and an `AGENT_API` token is refused at `/mcp`.

## Dynamic registration (RFC 7591)

`POST /oauth/register` exists only when `agents.clientSelfRegistration` is on (off by default); its `redirect_uris` follow
the rule above: unusable ones are left out, the answer lists those kept (RFC 7591 §3.2.1), and a registration left with none is
refused; a new client starts `PENDING` and cannot be granted until an
administrator approves it (FR-011). Rate limit: `register`.
