# Implementation Plan: Safe API for LLM Agents

**Branch**: `050-llm-agent-api` | **Date**: 2026-12-20 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/050-llm-agent-api/spec.md`; security constraints from
[security-constraints.md](./security-constraints.md).

## Summary

Let external LLM agents (chat assistants, IDE agents, CI bots, MCP clients) read and change AsciiDoCollab projects on
behalf of one user, never beyond that user's **current** rights and never losing anyone's work. A user delegates
through OAuth consent (browser or device code) to an administrator-approved client. Project owners opt each project
in (disabled by default; suggest-only or allowed with per-kind switches). Agents read with versioned responses,
propose changes as a new **suggestion** kind of review item that people accept or reject in one click (bulk
included), and, where the owner allows it and git backs the project, edit directly with anchored, expected-text,
all-or-nothing batches that never overwrite concurrent typing. People see every agent: header list, editor presence
and claimed regions, file-tree marks, review counts, change markers, a notification centre. Comments can address
agents by mention or task assignment. An MCP server exposes the same surface.

**Technical approach** (from [research.md](./research.md)):

- **Credentials** (D1–D4): `apps/api` becomes an OAuth 2.1 authorization server and the `/agent/v1` resource server.
  Tokens are opaque, sha256-hashed and DPoP-bound (`jose` verifies proofs). Access tokens live 10 minutes; refresh
  tokens rotate, and reuse revokes the grant. The agent scope refuses cookies and `Origin`; browser routes refuse
  agent tokens.
- **Permission** (D5): a domain `AgentAuthorizer` intersects the grant, the live `ProjectMember` role, the
  `ProjectAgentPolicy` and the instance setting. It runs at the start of each use case and again right before the
  write.
- **Versions and concurrency** (D6–D7): collab keeps an in-memory **revision journal** per document while it is open or an agent is using
  it, with time-based versions that only increase and the author of each change. A new `apply-anchored-edits` endpoint carries anchors over the journal, checks the
  expected text and applies a batch in one Yjs transaction, all or nothing. It extends the first-party
  `carry-over.ts`, moved to `packages/domain` so the API and collab share it.
- **Suggestions** (D9): `ReviewItemKind.SUGGESTION` on the existing review table and anchoring. Collab applies every
  accept to the live document, open in a browser or not, by the same path as agent edits; the accept notice offers
  Undo. Decided suggestions are deleted; the audit record remains.
- **Retries** (D8): no request keys; an agent whose answer was lost re-reads the file.
- **Approvals, sessions, presence** (D10–D12): `PendingAction` rows hold approvals. `AgentEditSession` rows
  track sessions; region claims live in collab memory beside the journal. Collab publishes synthetic awareness entries, so agents appear in the existing
  presence UI. `AgentChangeMarker` rows record attribution; no history is kept (git is the history).
- **People-facing features** (D13–D15): mentions, agent requests and a notification centre; an SSE stream per grant
  that revocation closes; binary upload through `UploadAsset`, which gains content sniffing for everyone.
- **MCP** (D16): a thin new app `apps/mcp` (official MCP SDK, Streamable HTTP). It token-exchanges (RFC 8693) and calls
  `/agent/v1`, so it cannot grant more than the agent interface.

See [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md).

## Technical Context

**Language/Version**: TypeScript 6 (strict), Node ≥ 24, ESM where the app already is. pnpm workspaces.

**Primary Dependencies**:
- Existing: Fastify (API), Next.js 16 / React 19 (web), Hocuspocus 4 + Yjs (collab), Prisma 7.9 (Postgres),
  `@fastify/rate-limit`, convict.
- New: `jose`, used only in `packages/infrastructure` behind a `DpopProofVerifier` port.
- New: `@modelcontextprotocol/sdk`, used only in `apps/mcp`.
- No OAuth server library (research D1). No new store or broker.

**Storage**: PostgreSQL (Prisma) for the new models in [data-model.md](./data-model.md). Staged agent binaries go through the
`StagedAssetStore` port, under a root outside every project directory. The revision journal and the synthetic awareness entries live in collab
memory.

**Testing**: Jest + Testing Library; in-memory fakes for every new port; contract suites run against every adapter of a
port (research D23); Testcontainers for Prisma adapters; `app.inject()` for every new route (happy path, 403, 404, plus 401 for agent auth); Playwright e2e for
consent, suggestions, presence and policy. SC-001 is a collab integration property test.

**Target Platform**: Linux containers behind the Caddy edge; modern browsers.

**Project Type**: Web modular monolith with Clean Architecture, plus one new delivery app (`apps/mcp`).

**Performance Goals** (research D22):
- Agent read of a 1 MiB file: p95 < 300 ms.
- Anchored batch of 100 changes: p95 < 500 ms.
- Agent presence on every surface: under 5 s (SC-012).
- Large suggestion diffs render without blocking typing (Principle XIII): word diff computed lazily per visible block.

**Constraints**:
- Never overwrite concurrent typing (FR-050–FR-054).
- Live permission on every request and before every write (FR-013, FR-014).
- Agent traffic in its own rate buckets (FR-069).
- Content leaves only with owner opt-in plus the member's grant (Principle X).
- Credentials hashed and never logged.

**Scale/Scope**:
- 10 user stories, about 100 functional requirements.
- Six delivery phases (below), each independently shippable, matching the spec's phasing assumption.

## Constitution Check

*GATE: must pass before Phase 0 and re-checked after Phase 1 design.*

**Governance constitution (v2.6.0, amended here to 2.7.0)**

- **II TDD (NON-NEGOTIABLE)**: PASS. Every use case, adapter, route and component is built through `/tdd`, one
  deliverable per task.
- **III Seam testing / fakes**: PASS. New ports live in `ports/agent/`, `ports/notification/` and `ports/review/`, plus
  the collab and sniffer ports; each gets an in-memory `Map`-backed fake.
- **IV Reuse before rebuild**: PASS.
  - `jose` for JWS/JWK; the official MCP SDK.
  - Carry-over extends the first-party `apps/collab/src/carry-over.ts`, moved to `packages/domain`.
  - A hand-written OAuth server subset is chosen over `oidc-provider`, with the incompatibility recorded (research
    D1); see Complexity Tracking.
- **V Design tokens**: PASS. One new token, `--agent` (violet), with light and dark values meeting WCAG AA text and
  3:1 non-text contrast (FR-088a). All new UI comes from `components/ui`.
- **VI Style isolation**: N/A. No document stylesheet change.
- **VII Per-user prefs vs project config**: PASS.
  - The agent policy is project-scoped configuration: owner-gated, stored on the project, and it never rewrites
    source.
  - "Allow requests from editors" is per grant, so it belongs to the user.
- **VIII Editor pipeline integrity**: PASS.
  - Suggestion decorations are a new CodeMirror extension beside the review decorations.
  - Accept is applied by collab to the live document; the browser sends ids and shows Undo on the accept notice.
  - Agent edits arrive through collab like any remote edit.
  - The sanitizer and scroll-sync seams are untouched, with a regression test on the accept path.
- **IX Untrusted input (NON-NEGOTIABLE)**: PASS.
  - Everything from agents is untrusted: bodies are schema-validated, sizes are capped before work, and paths are
    confined to the project and the grant's patterns.
  - Include resolution and search never cross the grant (FR-021).
  - Agent text renders as plain text (React escaping, no `dangerouslySetInnerHTML`; FR-088b).
  - Invisible and bidi characters are made visible in diffs.
  - Binaries go through the single upload path, now with content sniffing; an SVG outside the safe subset is refused,
    never modified, and every SVG is served sandboxed (research D15).
  - Document and comment text is returned to agents marked untrusted. Its residual risk (SEC-014) is accepted.
- **X No source egress without consent (NON-NEGOTIABLE)**: AMENDED (governance constitution 2.7.0, 2026-12-20):
  Principle X gains a "Delegated agents" bullet naming this egress, so it passes on the principle's own text. Mapping: the "explicit consent" is the
  owner's opt-in plus the member's grant; the "allowlisted path" is an approved agent client, limited by the project's
  `allowedClientIds`, reaching only the grant's projects and paths.
  - Sending content to an agent's provider is egress, but not rendering. The explicit consent is two-sided: a project
    owner opts the project in (default disabled, FR-025), and the member's grant names the client, the projects and
    the paths (FR-002, FR-085). The consent page warns that content leaves for the provider.
  - No server rendering is offered to agents.
  - The instance setting defaults to off (research D20).
- **XI, XII, XIV, XV**: N/A. No PDF engine or fidelity change; the Guided Tour chapter must render and export without
  warnings (FR-091).
- **XIII Non-blocking responsiveness**: PASS. Diff and highlight work for large suggestions is lazy and bounded.
  Presence updates are coalesced.

**Architecture constitution (v2.6.0, amended here to 2.7.0)**

- **Layers**: PASS.
  - Grants, authorization, suggestions, pending actions, sessions and notifications are domain entities and use
    cases.
  - Prisma adapters and the DPoP verifier live in `packages/infrastructure`.
  - `apps/api`, `apps/collab`, `apps/web` and `apps/mcp` are delivery apps.
  - `apps/mcp` imports no domain or infrastructure package; it is an HTTP client of `/agent/v1`. `onion.config.json`
    gains an `mcp` layer (`./apps/mcp/src`) allowed to import `shared` only, so the architecture guard enforces it.
  - New closed value sets live in `packages/primitives`; the review sets that are mirrored today
    (`REVIEW_ITEM_KINDS`, statuses, anchor states) move there too and leave `layer-mirror-parity.test.ts`.
    `onion.config.json` lets `infrastructure` and `collab` import `primitives` (an inward dependency).
  - `packages/shared` gains browser-safe DTOs only.
- **Business logic placement**: PASS. Route handlers only parse, call a use case and map the result. Effective
  permission lives in the domain `AgentAuthorizer`.
- **Storage independence**: PASS. Versions, journal, claims, agent activity and accept rules are domain code behind
  asynchronous ports with contract test suites; serialization per document is the `LiveDocumentGateway.exclusive`
  contract; in-memory adapters today, wired in composition roots. Moving any of them
  to a database is a new adapter that passes the same suite, with no use-case change (research D23).
- **Data access**: PASS. Prisma only, never raw SQL; atomicity is stated in port contracts and proven by contract
  suites, not assumed from an adapter.
- **Contracts**: PASS. DTOs live in `packages/shared/src/agent/`. Agent routes get Fastify JSON schemas, and the
  OpenAPI 3.1 document is generated from them.
- **Migration policy**: AMENDED (architecture constitution 2.7.0): before version 1, run `prisma migrate dev` and fold
  the SQL into `0_init` without asking. Tasks follow it.
- **P0 list**: PASS by design. No `any` or `as`, tests under `tests/`, no package importing an app.
- **Architecture model**: the `docs/architecture` change (AGENTS.md rule) adds the `apps/mcp` container, its deployment
  node and CI job; the new domain ports (`DpopProofVerifier`, `SvgValidator`, `MediaTypeSniffer`, the `ports/agent/*`
  repositories, `NotificationRepository`, the collab ports) and their infrastructure adapters; the new api→collab
  internal endpoints; and the mcp→api and mcp→oauth calls. The planned model is the `llmAgentApi` diff in
  `docs/architecture/diff-050-llm-agent-api.c4`. Its six static views wait in
  `specs/050-llm-agent-api/architecture/views-agents.c4` and move into `views.c4` when the diff is applied. Applying it
  also means *Sync with latest* and a manual arrangement in every saved view the new elements reach, as the README's
  *Saved layouts* section describes.

**Security constitution (v1.3.0, amended here to 1.4.0)**

- **RBAC in the domain**: PASS. `AgentAuthorizer` runs in use cases, and so does accept and approve authorization.
- **Authentication standard**: AMENDED (SEC-013); security constitution 1.4.0, ratified 2026-12-20.
  - The constitution names session-based auth. Delegated agent credentials are added beside it; sessions stay the
    only browser authentication.
  - Amendment (1.3.0 → 1.4.0), ratified 2026-12-20:

    > **Delegated agent credentials.** External agents authenticate only with OAuth 2.1 credentials a user granted in
    > a signed-in browser session: authorization code with PKCE (S256) or the device authorization grant; no implicit,
    > password or long-lived personal tokens. Access tokens are opaque, sender-constrained with DPoP, live at most 10
    > minutes and are stored only as hashes. An agent renews its access token with its refresh token, about once every
    > 10 minutes and never per request; each renewal replaces the refresh token, and presenting a replaced refresh
    > token again revokes the grant. Agent credentials are accepted only on the agent interface and its MCP adapter,
    > never on browser routes, and browser session cookies are refused on the agent interface. An agent's effective permission is recomputed on every
    > request and before every write from the grant, the user's current project role, the project agent policy and
    > the instance setting; global administrator rights never apply. Password change or reset and account deletion
    > revoke every grant.

- **Secrets**: PASS.
  - Tokens, codes and client secrets are stored as sha256 only and never logged.
  - The pino `redact` arrays gain `authorization`, `dpop`, `refresh_token`, `access_token`, `code`, `code_verifier`,
    `device_code`, `user_code`, `subject_token`, `subject_dpop` and `client_secret`.
  - Fastify logs a request's address with its query string and never its parsed query, so the API's `req`
    serializer blanks those parameters, plus `requestId`, `userCode`, `token`, `email` and the passwords, in the
    logged `url`. The MCP and collab servers log no request address.
  - DPoP nonces are HMAC'd with a new `ASCIIDOCOLLAB_AGENT_NONCE_SECRET`.
- **Input validation and typed errors**: PASS. Problem Details carry no internals.
- **Rate limiting**: PASS (SEC-007). Every OAuth endpoint and agent route family has a configurable pair in
  `schema-agent.ts`. Unlimited routes state their reason in [contracts/browser-api.md](./contracts/browser-api.md).
- **Request size limits**: PASS. Per-route `bodyLimit`; uploads are checked from `Content-Length` before reading.
- **Data isolation**: PASS. Every query is project-scoped, and grant paths are filtered in the use case.
- **Audit**: PASS. Every agent action and refusal is audited with grant, client and requester (FR-072). Authentication
  events (token issue, refresh, reuse, revoke) are audited too.
- **Incident triggers**: applied to agents.
  - Refresh-token reuse, and a DPoP key mismatch on a valid token, revoke the grant. This is the agent analogue of
    session termination.
  - Out-of-grant requests are audited and logged at `warn`.

**Recorded trade-offs** (SEC-013, SEC-014):

- **No revert, git is the history.** AsciiDoCollab keeps no change history.
  - Mitigation: every choice that applies changes without review (direct edits, deletes and moves without approval)
    needs a connected git repository and falls back when it is disconnected.
  - Everything else goes through review or approval.
- **Untrusted marking does not stop prompt injection.** The structural controls are the defence: live permission
  cap, review, threshold, quotas, and no agent-triggered requests.

**Gate result**: PASS, with three constitution amendments: security 1.4.0, governance 2.7.0 (Principle X) and
architecture 2.7.0 (migration policy).
No NON-NEGOTIABLE principle is waived.

## Project Structure

### Documentation (this feature)

```text
specs/050-llm-agent-api/
├── spec.md                      # feature specification
├── security-review-spec.md      # specification-stage security review
├── security-constraints.md      # constraints the plan and tasks must satisfy
├── security-review-plan.md      # plan-stage security review and decisions
├── plan.md                      # this file
├── research.md                  # Phase 0 decisions D1–D23
├── data-model.md                # entities, Prisma changes, transitions
├── contracts/
│   ├── oauth.md                 # authorization server
│   ├── agent-api.md             # /agent/v1 (OpenAPI 3.1 generated from route schemas)
│   ├── mcp.md                   # apps/mcp tools and resources
│   ├── internal-collab.md       # new collab internal endpoints
│   └── browser-api.md           # policy, account, suggestions, notifications, admin
├── quickstart.md                # end-to-end validation scenarios
├── checklists/requirements.md
└── tasks.md                     # Phase 2 (/speckit-tasks; not created here)
```

### Source Code (repository root)

```text
packages/
├── db/prisma/schema.prisma          # + Agent*, ProjectAgentPolicy, Proposal, PendingAction, StagedAsset,
│                                    #   ReviewMention, AgentRequest, Notification, DpopProofReplay;
│                                    #   ReviewItemKind.SUGGESTION + suggestion columns; Asset.sha256
├── primitives/src/agent/            # NEW closed value sets shared by domain and shared (no mirrored copies)
├── shared/src/agent/                # NEW wire DTOs: grants, policy, suggestions, pending actions, events, problems
├── shared/src/notifications/        # NEW
├── domain/src/
│   ├── entities/agent-*.ts          # AgentClient, AgentGrant, ProjectAgentPolicy, PendingAction, AgentEditSession…
│   ├── entities/review-comment.ts   # extend: suggestion kind, outcome transitions, agent assignee
│   ├── text/carry-over.ts           # MOVED from apps/collab: edit algebra + "expected text still at anchor" rule
│   ├── value-objects/live/          # ContentVersion.next, Revision, RegionClaim, retention rule (research D23)
│   ├── ports/live/                  # RevisionJournalStore, RegionClaimStore, AgentFileActivityStore,
│   │                                #   LiveDocumentGateway (exclusive + transact); all async, contracts state atomicity
│   ├── ports/time/clock.ts          # Clock: every new time rule takes it
│   ├── ports/events/                # ProjectEventPublisher, StreamRegistry
│   ├── ports/content/staged-asset-store.ts  # blob root outside project directories
│   ├── services/git-write-guard.ts  # domain git-lock check (replaces the Fastify-typed helper for new callers)
│   ├── use-cases/live/              # run in collab: ApplyAnchoredEdits, ApplySuggestions, UndoAcceptedChanges,
│   │                                #   ReadChangesSince, RecordRevision, TakeRegionClaims, ReleaseIdleJournals
│   ├── use-cases/sweeps/            # one per expiry rule, over repository expireBefore(now)
│   ├── value-objects/agent/         # Scope, Capability, PathPattern, AgentRefusal
│   ├── services/agent-authorizer.ts # effective-permission intersection
│   ├── ports/agent/                 # grant, client, token, code, device, policy, session, usage,
│   │                                #   pending-action, staged-asset (metadata), change-marker repos;
│   │                                #   DpopProofVerifier, DpopReplayCache, DpopNonceIssuer
│   ├── ports/storage/               # + CollaborativeDocumentService (API → live side), AgentPresencePublisher
│   ├── ports/content/media-type-sniffer.ts
│   ├── ports/content/svg-validator.ts
│   ├── ports/notification/          # NotificationRepository
│   ├── use-cases/agent/             # authenticate-request, authorize-stream-event, recheck-stream, report-changes,
│   │                                #   consent, device, token, refresh, revoke, narrow, pause, read, search,
│   │                                #   propose, edit, create, upload, delete/move, git, sessions, decline-all
│   ├── use-cases/review/            # + accept/undo-accept/reject suggestions, mentions, agent requests
│   ├── use-cases/notifications/
│   ├── use-cases/auth/{change-password,reset-password,remove-user}.ts  # + revoke grants, close streams
│   ├── use-cases/members/remove-member.ts   # + mark the user's grant-project rows MEMBER_REMOVED, close streams
│   ├── use-cases/git/disconnect-repository.ts  # + reset the stored agent policy, notify members with agents
│   └── use-cases/project/clone-project.ts  # + copy ProjectAgentPolicy before the owner ProjectMember row
├── domain/tests/ports/agent/        # in-memory fakes (mirrors ports/agent/)
├── domain/tests/ports/live/         # fakes + contract suites every adapter must pass (incl. concurrent claims)
└── infrastructure/src/
    ├── persistence/agent/           # Prisma adapters
    ├── live/                        # InMemoryRevisionJournalStore, InMemoryRegionClaimStore,
    │                                #   InMemoryAgentFileActivityStore, SystemClock (swappable, research D23)
    ├── services/dpop-proof-verifier.ts        # jose
    ├── services/media-type-sniffer.ts         # magic bytes
    ├── services/svg-validator.ts              # strict XML parse, allowlist check; refuses, never modifies
    └── services/http-collaborative-content-editor.ts    # existing; also implements CollaborativeDocumentService
                                                         #   over the internal collab endpoints
apps/
├── api/
│   ├── data/demo-project/chapters/07-ai-agents.adoc  # NEW chapter; + index.adoc include, chapter edits
│   ├── tools/agent-demo.tool.ts     # test agent for the quickstart (a tool, not a test)
│   └── src/
│       ├── bootstrap/demo-project/manifest.ts  # + chapter entry (fixed UUID v4s)
│       ├── config/schema-agent.ts   # NEW fragment: limits, quotas, lifetimes, nonce secret
│       ├── plugins/agent-auth.ts    # cookie/Origin refusal, header parsing, htu from config → AuthenticateAgentRequest
│       ├── plugins/agent-problem-details.ts
│       ├── plugins/agent-stream-registry.ts  # StreamRegistry adapter (in memory); rules live in use cases
│       ├── routes/oauth/            # authorize, decision, device, token, revoke, introspect, register, well-known
│       ├── routes/agent/v1/         # contracts/agent-api.md, + openapi.json
│       ├── routes/projects/         # + agent-policy, agents, suggestions, pending-actions, review-queue
│       ├── routes/projects/assets.ts  # SVG responses: CSP sandbox + nosniff
│       ├── routes/auth/me/          # + agents, notifications, agent-consent (under /auth/me, already routed by the edge)
│       └── routes/admin/agents.ts
├── collab/src/
│   ├── yjs-live-document-gateway.ts # NEW LiveDocumentGateway adapter (the only Yjs-aware piece)
│   ├── agent-presence.ts            # NEW AgentPresencePublisher adapter: synthetic awareness entries
│   ├── composition-root.ts          # + wires the live ports to their adapters (the one place to swap storage)
│   └── internal-edit-server.ts      # + new endpoints, each a thin call into a use case (contracts/internal-collab.md)
├── mcp/                             # NEW delivery app: MCP SDK server, token exchange, agent API client
└── web/src/
    ├── app/(dashboard)/dashboard/account/       # sectioned page + Connected agents section
    ├── app/agent-consent/, app/device/          # consent and device-code pages (web routes, outside /oauth)
    ├── app/(dashboard)/dashboard/admin/agents/  # instance AI agents section
    ├── components/settings/sections.ts          # + 'agents' (ownerOnly)
    ├── components/agents/                       # header list, badges, policy chip, consent picker, connected list
    ├── components/review/                       # + suggestion card, block diff, side-by-side, bulk bar, mention picker
    ├── components/notifications/                # notification centre
    ├── lib/codemirror/                          # + suggestion-decorations, agent-change-markers, agent-claims
    ├── hooks/use-suggestion-accept.ts           # accept by ids; Undo on the accept notice
    └── (styles)                                 # --agent token, light and dark
docker/                              # + mcp service in compose files, nonce secret; Caddy: /mcp* → mcp,
                                     #   /oauth*, /agent/v1*, /.well-known/oauth-* → api (pages stay on web)
docs/architecture/                   # + mcp container, deployment node, CI job, new ports/adapters and calls
onion.config.json                    # + mcp layer; primitives for infrastructure and collab
```

**Structure Decision**:
- The modular monolith stays as is. Everything with rules lives in `packages/domain`; the API, collab and web are
  delivery.
- One new delivery app, `apps/mcp`, isolates the MCP SDK. It keeps MCP structurally unable to bypass the agent
  interface.
- Collab gains the revision journal and anchored edits because it is the only process that sees every Yjs change with
  its author.

## Delivery phases

Each phase ships on its own and updates the Guided Tour chapter for what it delivers (spec assumption on phasing).

| Phase | Delivers | Stories |
|---|---|---|
| 1. Foundation | Grants, clients, OAuth (code + device), DPoP, agent scope, `AgentAuthorizer`, policy and instance setting with UI, revocation hooks, stream registry, audit, rate limits and quotas, revision journal in collab, read routes with versions (change reports arrive with edit sessions, phase 3), the one revoke-or-pause path that closes streams at once, account Connected agents section, admin section, consent pages, notification centre, `--agent` token, header agent list, security constitution amendment | US1, US2, US9 (read activity) |
| 2. Suggestions | Suggestion kind, proposals, region split, accept and Undo, reject, bulk and decline-all, large-suggestion rendering, invisible-character marks, review queue, mentions and agent requests | US3, US10, US8 (decline-all) |
| 3. Direct edits and awareness | Anchored edits on the journal, threshold → pending action, edit sessions, claims, synthetic presence, change markers | US4, US5, US9 (editing) |
| 4. Files, binaries and git | Create, upload with sniffing, binary replace, delete/move with the three-way choice and git gating, pending-action approvals, git read/commit/push request with re-authentication | US6, binary requirements |
| 5. MCP | `apps/mcp`, token exchange, tools, resources, discovery | US7 |
| 6. Tour and polish | Guided Tour chapter and updated chapters, e2e across stories, performance tool | FR-089–FR-091 |

## Complexity Tracking

| Deviation | Why needed | Simpler alternative rejected because |
|---|---|---|
| New app `apps/mcp` | The MCP SDK and its session model stay out of the API. MCP as an HTTP client of `/agent/v1` cannot grant more (FR-077). | MCP inside `apps/api` makes it easy to call use cases directly and bypass the agent scope. |
| Hand-written OAuth 2.1 server subset | Grants must bind to projects, paths and live roles; only hashes may be stored; and code, device, refresh, exchange, DPoP, revocation and introspection are needed. | `oidc-provider` is OpenID-Connect-centric, with its own storage and JWT model. An external IdP is a second stateful service for self-hosters and still needs AsciiDoCollab's project data. |
| In-memory revision journal in collab | Versions and change reports need every Yjs change with its author; per-keystroke Postgres writes are heavy. | A Postgres journal is durable but costly. Yjs snapshots with `gc: false` grow without bound. A content hash cannot rebase or report authors. Past the journal, or after a restart, an edit is refused with the current version and the agent re-reads. |
| Second permission check before the write, not a lock | FR-014 requires a check when the write lands. | Row locks need raw SQL and block owners. A check inside collab duplicates the authorizer. The residual window (one internal call) is recorded (research D5). |

## Phase 0 — Outline & Research

**Output**: [research.md](./research.md), decisions D1–D23. No `NEEDS CLARIFICATION` remains. The spec's open item on
where revision history lives is resolved in D6; the deferred latency targets are set in D22.

## Phase 1 — Design & Contracts

**Outputs**: [data-model.md](./data-model.md); [contracts/oauth.md](./contracts/oauth.md),
[contracts/agent-api.md](./contracts/agent-api.md), [contracts/mcp.md](./contracts/mcp.md),
[contracts/internal-collab.md](./contracts/internal-collab.md), [contracts/browser-api.md](./contracts/browser-api.md);
[quickstart.md](./quickstart.md); and the agent-context update (root `AGENTS.md` active plan → this plan).

**Post-design Constitution re-check**: PASS.
- The domain stays pure, with ports and fakes throughout.
- Authorization runs in use cases.
- Rendering stays client-side, and egress needs two-sided consent.
- One reference-constitution amendment (security 1.4.0) was ratified on 2026-12-20.
- The security constraints are all reflected:
  - SEC-007: `schema-agent.ts`.
  - SEC-008: research D8.
  - SEC-011: oauth.md.
  - SEC-012: consent navigates by script, CSP unchanged.
  - SEC-013: this section.
  - SEC-014: recorded.
  - Binary-file constraints: research D15.

## Next

- Run `/speckit-tasks` to generate the dependency-ordered `tasks.md`, grouped by the delivery phases above.
