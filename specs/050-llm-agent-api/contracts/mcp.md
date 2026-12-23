# Contract: MCP Server (apps/mcp)

**Feature**: `050-llm-agent-api` | [research D16](../research.md)

- Transport: MCP Streamable HTTP at `/mcp` (edge route to `apps/mcp`). Its SSE streams, and the agent event stream
  behind subscriptions, close after 2 hours at most (FR-067); the client reconnects.
- Authorization: MCP authorization specification. Unauthenticated → `401` with `WWW-Authenticate` naming
  `/.well-known/oauth-protected-resource/mcp`, whose metadata points to the API's authorization server. Tokens carry
  audience `MCP` and are DPoP-bound (FR-007).
- On session start the server exchanges the MCP token for an `AGENT_API` token (RFC 8693) and calls `/agent/v1` with
  its own DPoP key. It forwards the agent's DPoP proof from the MCP request as `subject_dpop`, whichever request of the transport
  it is (a `POST` message, a `GET` listening stream or a `DELETE` ending the session: the API accepts a proof of any of
  the three for the MCP URL, and of no other method or address); the exchanged token has
  the same rights, lives at most 5 minutes, has no refresh token, is held only in memory for the session, and dies with
  the MCP token ([oauth.md](./oauth.md)). It has no database access and imports no domain use case: everything goes through the agent API,
  so outcomes and audit records are identical (US7 scenario 2).
- Each MCP request authenticates on its own, without `/oauth/introspect` ([research D24](../research.md)): the agent's
  DPoP proof is checked locally (`htu` = the MCP URL, `ath`, age); a token matching the hash of the one the session
  last exchanged, under the same key, is admitted once its `jti` is found not seen before; any other token is exchanged and
  `GET /agent/v1/me` must name the session's grant, or the session ends. A proof's `jti` is remembered only after the token is shown live, by the session or by an
  exchange the API accepted (the API refuses a forwarded proof it saw before), so a caller without a live token
  never fills the memory; a request naming an unknown session, or none, counts as a failed authentication. A revoked or expired MCP token is noticed
  when its exchanged token, revoked with it, is refused. A session that only listens learns it from the agent event
  stream: the API closes a stream with `access-revoked` when the token it was opened with, or the MCP token that one was
  exchanged from, is revoked; the server then calls `GET /me` with the token it holds, and a `401` ends the session
  and every stream it holds.
- Every call to the API, the exchange included, carries `X-Forwarded-For` with the agent's address as this server
  worked it out (the first `X-Forwarded-For` entry of a request from the edge proxy's own address,
  `ASCIIDOCOLLAB_MCP_TRUST_PROXY`, else the connecting address), never one the
  agent named. The API believes it from the addresses in `ASCIIDOCOLLAB_AGENT_MCP_SERVER_ADDRESSES` alone, and only to
  count failed authentication and the token endpoint's limit per agent, so one agent whose tokens fail cannot lock the
  others out ([oauth.md](./oauth.md)).
- A request body is read only after its credential is established: on a session, once its token is the one the
  session holds (same key) or an exchange the API accepted, up to the body limit derived from the instance upload
  limit; on no session, where only a small `initialize` belongs, up to 1 MiB (`413` past it). A body announced
  larger than the limit is refused before any of it is read. At most 8 bodies are read at once, 2 from one client
  address (`ASCIIDOCOLLAB_MCP_MAX_BODY_READS`, `…_PER_ADDRESS`): past them `503` or `429` with `Retry-After: 1`.
- Each tool result starts with the `changes` notice when the agent API returned one (US7 scenario 3).
- A paused grant whose token needs a new exchange answers `503`, never `401`, and its sessions stay.
- Errors: the agent API's Problem Details become tool errors with `isError: true`, keeping `refusal.reason`.

## Tools

| Tool | Agent route | Hints |
|---|---|---|
| `list_projects` | `GET /projects` | readOnly |
| `get_project` | `GET /projects/{p}` | readOnly |
| `whoami` | `GET /me` | readOnly |
| `list_files` | `GET /projects/{p}/files` | readOnly |
| `read_file` | `GET …/files/{f}` (text) | readOnly |
| `file_outline` | `GET …/outline` | readOnly |
| `search` | `GET …/search` | readOnly |
| `changes_since` | `GET …/changes` | readOnly |
| `who_is_here` | `GET …/presence` | readOnly |
| `list_review_items` | `GET …/review-items` | readOnly |
| `reply` | `POST …/replies` | — |
| `propose_changes` | `POST …/proposals` | text changes, new text files, new binary files and new bytes for one (binary ones name a staged asset from `stage_asset`) |
| `withdraw_suggestions` | `POST …/suggestions/withdraw` | — |
| `replace_suggestion` | `POST …/suggestions/{id}/replace` | — |
| `stage_asset` | `POST …/staged-assets` | `{ mimeType, base64 }`, decoded size ≤ instance limit; for binary suggestions (FR-101) |
| `edit_file` | `POST …/edits` | — |
| `create_file` | `POST …/files` | — |
| `upload_file` | `POST …/uploads` | `{ path, mimeType, base64 }`, decoded size ≤ instance limit (FR-102) |
| `replace_binary` | `PUT …/content` | destructive |
| `delete_file` | `DELETE …/files/{f}` | destructive |
| `move_file` | `POST …/move` | destructive |
| `open_edit_session` / `update_edit_session` / `close_edit_session` | edit-sessions (`POST`, `PATCH`, `DELETE`) | — |
| `git_status` / `git_log` / `git_diff` | git reads | readOnly |
| `git_commit` | `POST …/git/commits` | — |
| `request_push` | `POST …/git/push-requests` | destructive |
| `pending_action_status` | `GET …/pending-actions/{id}` | readOnly |

## Resources

- `asciidocollab://projects/{p}/files/{f}`: text files as `text` content with `mimeType: text/asciidoc`; binary files
  as `blob` (base64) with the stored media type, within the instance upload limit (FR-102).
- Resource templates are listed per granted project; subscriptions map to the agent event stream.
