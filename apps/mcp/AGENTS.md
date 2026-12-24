# MCP server: architecture notes

Loaded when an agent reads files under `apps/mcp/`. The feature's contract is
`specs/050-llm-agent-api/contracts/mcp.md`; the token exchange it relies on is in `contracts/oauth.md`.

**A client of the agent interface, nothing more.** `apps/mcp` exposes `/agent/v1` as MCP tools and resources. It has
no database, imports no domain or infrastructure package (`onion.config.json` lets it import `shared` only, and the
architecture guard enforces it), and calls no use case. Every tool is one agent route, so scopes, paths, roles,
policy, quotas, refusals and the audit are the agent interface's own. A tool that the agent interface lacks has no
place here; a route the agent interface gains gets its tool here (`src/tools.ts`), and the parity suite
(`tests/parity.test.ts`) lists every route.

**Tokens.** An agent sends `Authorization: Bearer` with an `MCP`-audience access token; a token in the query string is
never read. The server exchanges it at `POST /internal/agent/exchange` for an `AGENT_API` token and calls `/agent/v1`
with that. Both take the service secret (`ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET`, header `x-agent-internal-secret`, the
same value on the API); without it the server does not start. The exchanged token is held in memory for the session
only, reused until 60 seconds of its life are left (half its life, for one living a minute or less) or the agent
interface refuses it, and dies with the MCP token. The MCP token is never sent to the agent interface (no token
passthrough). `src/agent-api-client.ts` owns all of this; nothing else talks to the API.

**Every request authenticates.** A session id is never a credential: each MCP request, a GET stream and a DELETE
included, carries a live token. The token the session last exchanged (SHA-256, compared in constant time) is admitted
while its exchanged token is good to use. Any other, or the same one once that is due, is exchanged on an
agent-interface session of its own, and `GET /me` must name the session's grant; only then does the session `adopt` the
exchanged token. So a renewed token goes on in the same session while older calls are in flight, a refused token or
one of another grant gets `401` and changes nothing, and requests that show one new token together share one exchange.

**One exchange per token.** Every path that shows a token live (no session, a lost session, a token new to a session)
goes through `src/shared-exchanges.ts`: requests with the same token join the exchange under way and share an accepted
one for 30 seconds, each adopting it on an agent-interface session of its own. So one member cannot use up the exchanges
the API allows their address, and a connect costs one. Nothing refused is kept, and a token refused for now (`403`,
`429`, `503`) costs at most 20 exchanges a minute. This gives a revoked token no access: the API checks the stored token
and the grant on every call, and a refusal drops what is kept for the grant.

**Only a refused token is a 401.** An assistant that gets `401` discards its token, so the exchange's `403` and `503`
become `503`, `429` stays `429`, and anything else, a `404` for a wrong service secret included, becomes `502`. A `401`
from the exchange ends no session, since the token may only have run out. A session ends when the agent interface
refuses the exchanged token within its life and no newer one is held: access was revoked. A session that only listens
learns that from the agent event stream (`accessEnded` in `src/server.ts`).

**Bounded.** Sessions in total, per grant and per person, requests in progress per person, subscriptions per session,
idle time, stream age (two hours at most), failed authentications per address (only a token refused, never a live one),
places for bodies (in all, per address and per person) are all limits in `src/config.ts`; a message holds at
most 8 MiB, or what a file at the upload limit needs (`bodyLimitFor`). An open that has not registered its session yet holds its place in
the session limits (in total, for its grant and for its person) until it registers, fails or closes, so opens running at
once cannot pass them. No body is read, and no place for one given, before the token is shown live: a request on a
session is admitted first, and the token of one on no session is exchanged first, an exchange its session then uses;
that body, an `initialize`, is read to 1 MiB and 10 seconds at most, from places of its own. A body on a session must
bring 32 KiB a second in every 10 seconds, or gets `408`. Bodies announced at 64 KiB or less have places apart (512, 64
per address, 8 per person), so slow large ones never hold up small calls. A large one takes a place for every 10 MiB, and keeps it until its request
is over, since its message stays in memory until then. A request with no place free for its body waits up to 5 seconds
(32 per person, 128 per address, 512 in all, people taking turns; `src/turns.ts`), then gets `429` or `503`; so does a
request past those its person may have in progress (6 by default). The person is the
`personId` of the exchange answer: only to count by, never shown to an assistant or logged. Addresses are counted by
`addressKey` (`src/client-address.ts`): an IPv6 one by its /64. A bad token costs one exchange, and an address has no
more exchanges under way than the failures it has left; the rest wait their turn. Its failures refuse only what needs an
exchange, never a token a session holds: a whole office may share one address. A live token is never a failure:
naming an unknown session gets `404`, as every client does after a restart, and a message on no session that is no
`initialize` gets `400`, as current assistants do on every connect (`server/discover`, a newer protocol's probe; the
`-32000` error body is what makes them fall back). Subscriptions share one agent event stream per project; a stream that
ends while no exchanged token is held waits for the next request's credentials.

**What a request holds.** Every bounded count goes through `src/places.ts`. A `Tally` counts by key and its `take` gives
a release that acts once; a `RequestHold` collects the releases of one HTTP request and gives them all back in one
place, once the answer is over and no call to the API is under way for it. To bound something new, take it from a
`Tally` and pass the release to the request's hold; never add a counter with its own decrement. `src/answers.ts` tells
the hold when the answer is over, and makes sure it ends: it closes the connection of a client that stops reading (told
by the bytes the socket took, since a socket timeout is put off by whatever the client sends) and of an answer nothing
is being done for. Requests in progress are counted per person, a batch by its requests; messages that need no answer are
not counted. The server answers cancelled requests: the SDK would
leave their stream open and keep their message. `tests/held-places.test.ts` mixes every way a request can end, and
`heldCount` must come back to zero.

**Sessions make room.** Assistants exit without ending their session, so an open at the grant's or person's limit closes
the one of theirs idle longest (`closeIdlest`), a listening one last and only 5 minutes after its client's last request;
`503` only when all are in use, or at the limit in all. Never close another person's session to make room.

**Memory.** The container has 1 GB, of which V8 takes 560 MB for its heap. No bookkeeping of memory: answers
are at most 8 MiB each, large messages take a place for every 10 MiB, and the number of both is bounded. Reads are refused, before the API is asked, once too many
bytes of answers wait (`MAX_WAITING_BYTES`); an answer the API gave is dropped only for being over 8 MiB. The numbers
were set by loading the real server in 1 GB: one person doing their worst took about 600 MiB, two about 900. Measure
again before raising one, and tune the numbers rather than add a rule. Many small values take some thirty times their
bytes once parsed, so `src/bodies.ts` counts them before parsing, by the rule of the API's `bounded-json.ts`. Every list
in a tool's schema needs a `max`: zod then refuses a long one without a finding for each entry.

**Client address.** Failures are counted, and the API told, under the first `X-Forwarded-For` entry only when the
peer connects from an address in `trustedProxies` (Caddy's fixed one in `docker/`); from anyone else, under the
peer's own address. There is no "trust every caller" setting: a neighbour on the network could then pick its address.

**Untrusted text.** Tool results carry the agent interface's answers as they came: JSON bodies already wrap people's
text as `{ untrusted: true, text }`, and a file read is wrapped the same way here. A changes notice comes first.

**Logging.** One module-level pino logger (`src/logger.ts`) whose `redact` list (`src/log-redaction.ts`) covers every
header and field that can carry a token or the service secret. Error text never holds a token: an exchange answer's
error code is repeated only when it looks like one, and a token no header can carry is refused before it is sent. Never
log a request or response body.

**Tests.** `pnpm --filter @asciidocollab/mcp test` (native ESM, like collab). `tests/helpers/fake-agent-api.ts`
stands in for the API and answers nobody without the service secret; the MCP side is driven through the real MCP SDK
client.
