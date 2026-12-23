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
memory for the session only, reused until 60 seconds of its life are left (half its life, for one living a minute or
less) or the agent interface refuses it, and dies with the MCP token. The exchange takes the agent's proof of any request of
the MCP transport on `/mcp` (GET, POST or DELETE: the API checks the proof's own `htm` against that set and its `htu`
against the MCP URL), so a renewed MCP token is accepted on whichever request first shows it, a listening GET stream
included. The MCP token is never sent to the agent interface (no token passthrough).
`src/agent-api-client.ts` owns all of this; nothing else talks to the API.

**Every request authenticates.** A session id is never a credential: each MCP request carries its own token and
proof, the proof is checked here (`src/dpop.ts`, `node:crypto`, no JOSE library), its `jti` remembered once the token is
shown live (the session's own token, or an exchange the API accepted; never before, or a flood of self-signed proofs
would fill the memory), and a token other than the one the session was opened with is exchanged and must belong to the same grant, or the
session is dropped (`GET /me` names the grant). The process's own DPoP key is generated at start and never stored. It
does not call `/oauth/introspect`: a token's liveness reaches it through the exchanged token, which dies with it.

**Bounded.** Sessions in total and per grant, requests in progress per session, subscriptions per session, idle
time, stream age (two hours at most), failed authentications per address (a request naming an unknown session or
none counts as one), proofs remembered against replay, bodies read at once (in all and per address), and the request
body (derived from the instance upload limit by `bodyLimitFor`) are all limits in `src/config.ts`. An open that has not registered its session yet holds its place in the session limits (in total from the start, for its grant from the moment the exchange names the grant) until it registers, fails or closes, so opens running at once cannot pass them. A body is read
only once the credential is established: a request on a session is admitted first, and one on no session (an
`initialize`, whose proof any key can sign) is read to 1 MiB at most, so a caller without a live token cannot make
the server buffer large bodies. Subscriptions share one agent event stream
per project; a stream that ends while no exchanged token is held waits for the next request's credentials.

**Client address.** Failures are counted, and the API told, under the first `X-Forwarded-For` entry only when the
peer connects from an address in `trustedProxies` (Caddy's fixed one in `docker/`); from anyone else, under the
peer's own address. There is no "trust every caller" setting: a neighbour on the network could then pick its address.

**Untrusted text.** Tool results carry the agent interface's answers as they came: JSON bodies already wrap people's
text as `{ untrusted: true, text }`, and a file read is wrapped the same way here. A changes notice comes first.

**Logging.** One module-level pino logger (`src/logger.ts`) whose `redact` list (`src/log-redaction.ts`) covers every
header and field that can carry a token or proof, including the exchanged token. Never log a request or response
body.

**Tests.** `pnpm --filter @asciidocollab/mcp test` (native ESM, like collab). `tests/helpers/fake-agent-api.ts`
stands in for the API and checks every proof with `jose`, independently of `src/dpop.ts`; the MCP side is driven
through the real MCP SDK client.
