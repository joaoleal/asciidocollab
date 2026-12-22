# MCP server: architecture notes

Loaded when an agent reads files under `apps/mcp/`. The feature's contract is
`specs/050-llm-agent-api/contracts/mcp.md`; the token exchange it relies on is in `contracts/oauth.md`.

**A client of the agent interface, nothing more.** `apps/mcp` exposes `/agent/v1` as MCP tools and resources. It has
no database, imports no domain or infrastructure package (`onion.config.json` lets it import `shared` only, and the
architecture guard enforces it), and calls no use case. Every tool is one agent route, so scopes, paths, roles,
policy, quotas, refusals and the audit are the agent interface's own. A tool that the agent interface lacks has no
place here; a route the agent interface gains gets its tool here (`src/tools.ts`), and the parity suite
(`tests/parity.test.ts`) lists every route.

**Tokens.** An agent brings an `MCP`-audience access token, DPoP-bound to its key. On the first request of a session the
server exchanges it (RFC 8693, `grant_type` token-exchange at `/oauth/token`) for an `AGENT_API` token bound to this
server's own key, forwarding the agent's proof of that request as `subject_dpop`. The exchanged token is held in
memory for the session only, reused until less than 60 seconds of its five minutes are left or the agent interface
refuses it, and dies with the MCP token. The MCP token is never sent to the agent interface (no token passthrough).
`src/agent-api-client.ts` owns all of this; nothing else talks to the API.

**Every request authenticates.** A session id is never a credential: each MCP request carries its own token and
proof, the proof is checked here (`src/dpop.ts`, `node:crypto`, no JOSE library) and its `jti` remembered, and a
token other than the one the session was opened with is exchanged and must belong to the same grant, or the
session is dropped. The process's own DPoP key is generated at start and never stored.

**Untrusted text.** Tool results carry the agent interface's answers as they came: JSON bodies already wrap people's
text as `{ untrusted: true, text }`, and a file read is wrapped the same way here. A changes notice comes first.

**Logging.** One module-level pino logger (`src/logger.ts`) whose `redact` list (`src/log-redaction.ts`) covers every
header and field that can carry a token or proof, including the exchanged token. Never log a request or response
body.

**Tests.** `pnpm --filter @asciidocollab/mcp test` (native ESM, like collab). `tests/helpers/fake-agent-api.ts`
stands in for the API and checks every proof with `jose`, independently of `src/dpop.ts`; the MCP side is driven
through the real MCP SDK client.
