# Contract: MCP Server (apps/mcp)

**Feature**: `050-llm-agent-api` | [research D16](../research.md)

- Transport: MCP Streamable HTTP at `/mcp` (edge route to `apps/mcp`). Its SSE streams, and the agent event stream
  behind subscriptions, close after 2 hours at most (FR-067); the client reconnects.
- Authorization: MCP authorization specification. Every request carries `Authorization: Bearer <token>`; a token in the
  query string is never read. Missing → `401` with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/
  oauth-protected-resource/mcp"`; expired, revoked or wrong → the same with `error="invalid_token"`, which makes an
  assistant renew and retry. Tokens carry audience `MCP` (FR-007).
- The server exchanges the MCP token at `POST /internal/agent/exchange` for an `AGENT_API` token and calls `/agent/v1`
  with it as a Bearer token; both carry the service secret ([oauth.md](./oauth.md)). The exchanged token has the same rights, lives at
  most 5 minutes, has no refresh token, is held only in memory (for the session, and for 30 seconds to be shared), and dies with the MCP token. The server
  has no database access and imports no domain use case: everything goes through the agent interface, so outcomes and
  audit records are identical (US7 scenario 2).
- Each MCP request authenticates on its own; a session id only routes ([research D24](../research.md)). A token whose
  SHA-256 matches the one the session last exchanged (compared in constant time) is admitted while the exchanged token
  is current; any other is exchanged, and `GET /agent/v1/me` must name the session's grant, or the request is refused with
  `401` and the session it named is left alone. So an assistant that renewed its token goes on in the same session, and
  another grant's token never reaches it. A request naming an unknown session answers `404`, after its token is shown
  live, so an assistant starts a new session; with a bad token it answers `401` and counts as a failed authentication. A
  session that only listens learns of a revocation from the agent event stream: the API closes a stream with
  `access-revoked` when the token it was opened with, or the MCP token that one was exchanged from, is revoked; the
  server then calls `GET /me` with the token it holds, and a `401` ends the session and every stream it holds. A listening
  stream does not end because its access token reached its 10 minutes while the grant lives: the assistant's next
  request brings the renewed one.
- One exchange serves every request that shows the same token within 30 seconds, on a session or on none, and requests
  that show it together wait for the same one, so connecting costs one exchange. Its result is kept in memory under the
  token's SHA-256, for at most 1,000 tokens, and never used once the exchanged token is due. A refusal is not kept: a bad
  token is exchanged, and counted, each time it is shown, and one refused for now (`403`, `429`, `503`) or unanswered at
  most 20 times a minute, then `429`. Sharing gives a revoked grant nothing: the API checks the exchanged token and its
  grant on every call, and a `401` there drops the shared result.
- Every call to the API, the exchange included, carries `X-Forwarded-For` with the agent's address as this server
  worked it out (the first `X-Forwarded-For` entry of a request from the edge proxy's own address,
  `ASCIIDOCOLLAB_MCP_TRUST_PROXY`, else the connecting address), never one the
  agent named. The API believes it from the addresses in `ASCIIDOCOLLAB_AGENT_MCP_SERVER_ADDRESSES` alone, and only to
  count failed authentication and the token endpoint's limit per agent, so one agent whose tokens fail cannot lock the
  others out ([oauth.md](./oauth.md)).
- Nothing of a request body is read before the request's token is shown live: on a session, once its token is the one
  the session holds or an exchange the API accepted; on none, once the exchange its new session will use is accepted. So
  a bad token costs one counted exchange, and never a place. A token longer than any the API issues (512 characters) is
  refused here, `401 invalid_token`, and counted. A body on a session is read up to the limit derived from the instance
  upload limit and must bring at least 32 KiB a second in every 10 seconds; on none, where only a small `initialize`
  belongs, up to 1 MiB within 10 seconds (`413` past the size, `408` past the time). A body announced larger than its
  limit is refused before any of it is read.
- A live token never counts as a failed authentication, whatever its request. On no session, one that sends anything but
  an `initialize` gets `400` with a JSON-RPC error of code `-32000`. Current assistants do that on every connect: they
  first send `server/discover`, which asks whether the server speaks the MCP revision without sessions (2026-07-28),
  and go on with `initialize` when the `400` body holds none of that revision's own error codes (`-32020` to `-32022`).
- A body whose `Content-Length` announces 64 KiB or less is small and has places of its own: 512 in all, 64 from one
  address, 8 for one person. No more than 64 KiB of it is read. So people sending large bodies slowly hold up nobody's
  small calls. Of the others, which include a body that announces no length, at most 3 are read at once, 3 from one
  client address and 2 for one person over all their grants (`ASCIIDOCOLLAB_MCP_MAX_BODY_READS`, `…_PER_ADDRESS`,
  `…_PER_PERSON`), counted apart for requests on a session and on none, as the small ones are. A small body gives its
  place back once read, a larger one when its request is over, since its message stays in memory until then. A message
  of more than 100,000 JSON values, the API's own limit, is refused `400` before it is parsed, and so is one of more
  than 4,259,840 characters with any past Latin-1, `413`, whatever it is named: its text takes two bytes for each of
  them. A small body of more than 1,000 values, such as a batch of 150 edits, takes one of 16 places of its own once
  read (8 for one address, 4 for one person), and keeps it until its request is over. Past the places a request waits
  its turn, its body unread, for up to 5 seconds, people taking turns; when none comes, or 32 of its person, 128 of its
  address or 512 in all already wait, it answers `429` (its address or person is at its bound) or `503`, with
  `Retry-After: 1`.
- At most 8 requests are in progress on one session and 32 for one person over all their sessions
  (`ASCIIDOCOLLAB_MCP_MAX_CONCURRENT_REQUESTS_PER_SESSION`, `…_PER_PERSON`); past either, `429` with `Retry-After: 1`.
  Only messages that need an answer count: a busy person can always cancel, answer and end a session. The server speaks
  revisions 2024-10-07 to 2025-11-25, and 2025-03-26 has servers take JSON-RPC batches, so a batch is served and each
  request in it counts. One of more requests than the bound answers `400`. A request counts until its answer has gone
  out and every agent interface call made for it has ended, its client gone or not. A cancelled request is answered like
  any other: each is one call to the API, which cannot be called back, and an answer that never comes would hold its
  place for good. An answer waiting 30 seconds, and 1 second more for each 32 KiB of it, without its client reading on
  has its connection closed (one behind another on its connection waits for that one first, unless that is a listening
  stream), and so has one that nothing is being done for any more. A listening stream with nothing to say is not
  touched.
- The answers of one person take at most 18 MiB of memory until they are sent, and those of everybody 64 MiB, counted as
  they are sent: base64, or text escaped, twice that when it has characters past Latin-1. Room for the longest answer a
  read can give, seven times the read limit (at most 48 MiB), is set aside before the agent interface is called, since it
  counts what it answered as seen. A call waits up to 15 seconds for that room, people taking turns, and gets a tool
  error of status `429` when there is none: nothing was read or changed then. The last 24 MiB are kept for people who
  hold nothing, each of whom can always make one read. Changes that may answer with a file's text (`edit_file`,
  `propose_changes`, `replace_suggestion`) wait alike; any other change is made, and always gets its answer.
- An answer longer than what was set aside for it is still passed on, up to 48 MiB; a longer one gets a tool error of
  status `422`, which only a raised read limit lets a read come to. Reads that count nothing as seen, such as `search`
  and `file_outline`, get that error as soon as the agent interface answers with more than the room set aside.
- Sessions are bounded in all, per grant and per person (`ASCIIDOCOLLAB_MCP_MAX_SESSIONS`, `…_PER_GRANT`,
  `…_PER_PERSON`; 1000, 10 and 50). An `initialize` past the grant's or person's bound closes the one of their own
  sessions idle longest, since many assistants exit without `DELETE`, and answers `503` only when all are in use: a
  request in progress, its body still arriving or its token being shown live, or a session opened in the last 10 seconds
  that its client has yet to use. A session whose only open request is its listening stream goes after those with none,
  and only once its client has asked nothing for 5 minutes: the client may be gone with its connection still open at a
  proxy, and a live one gets `404` and starts a new session. Past the bound in all, `503`. Nobody's session is closed
  for another person. The person is the `personId` of the exchange answer, used only to count; an answer without one is
  refused (`502`).
- Wherever a client address is counted here, an IPv6 one counts as its /64.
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
| `create_file` | `POST …/files` | `content` ≤ 4,194,304 characters; a larger text goes through `upload_file` |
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
