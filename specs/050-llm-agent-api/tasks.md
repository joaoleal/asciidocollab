---

description: "Task list for the safe API for LLM agents"
---

# Tasks: Safe API for LLM Agents

**Input**: Design documents from `/specs/050-llm-agent-api/`: [plan.md](./plan.md), [spec.md](./spec.md),
[research.md](./research.md) (decisions D1–D23), [data-model.md](./data-model.md), [contracts/](./contracts/),
[quickstart.md](./quickstart.md), [security-constraints.md](./security-constraints.md).

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/. The security constitution amendment
(1.4.0, delegated agent credentials) is ratified, so token issuance may be built.

**Implementation**: Every task MUST be executed via the `/tdd` skill (see Constitution §Implementation
Discipline). Tasks describe WHAT to implement; the skill owns the red-green-refactor cycle. DO NOT split
a deliverable into separate "write test" and "write implementation" tasks — one deliverable = one task.

**Organization**: Tasks are grouped by user story to enable independent implementation and testing of each story.

**Rules that hold for every task** (root and package `AGENTS.md`):

- Requirement and task IDs (`FR-…`, `SC-…`, `SEC-…`, `T…`, `US…`, `D…`) appear here only. Code, comments and test names
  describe the behaviour instead.
- Every new port gets a hand-written in-memory fake under `packages/domain/tests/ports/<area>/in-memory-*.ts` backed by
  a `Map` keyed by the ID's `.value`. Every port whose contract states atomicity or sharing gets a contract suite
  (`describe<Port>Contract(factory)`) in `packages/domain/tests/ports/<area>/`, run against the fake and every adapter
  (research D23).
- Every new route gets an `app.inject()` test in `apps/api/tests/routes/` covering the happy path, 403 and 404, plus
  401 for agent-authenticated routes; decorate through `decorateApp`. Test UUIDs are valid v4.
- Every component that calls `fetch` covers success, HTTP error and network failure.
- Every new time rule takes the `Clock` port, never `new Date()`. Every new expiry rule is a sweep use case over a
  repository `expireBefore(now)`; timers live only in composition roots and ages come from config.
- Every new writer of project content goes through `GitWriteGuard.during` and is added to `writes-during-git.test.ts`
  (apps/api and apps/git-worker `AGENTS.md`).
- Every state-changing use case writes an `AuditLog` entry; agent actions carry `metadata { via, grantId, clientId,
  agentName, requestedById? }`, and every refusal is recorded with `recordAuthorizationDenial`.
- `prisma migrate dev` output is folded into `packages/db/prisma/migrations/0_init/migration.sql` without asking
  (standing pre-version-1 instruction).
- Agent-supplied and client-supplied text is rendered as plain text through the existing sanitizer, with length
  limits.
- Every `/agent/v1` use case calls `AgentAuthorizer.evaluate` first with its capability and every path it touches, and
  every agent write evaluates again immediately before it is applied. Anything outside the grant's paths is omitted
  from lists and answers 404 when addressed.
- Every new route states its configured rate limit, or the recorded reason for none, in its contract.
- Each delivery phase applies its slice of `docs/architecture/diff-050-llm-agent-api.c4` (the ports, adapters, endpoints
  and containers it ships) in the same change and runs `make -C docs/architecture architecture-validate`.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: Can run in parallel (different files, no dependencies)
- **[Story]**: Which user story this task belongs to (e.g., US1, US2, US3)
- Include exact file paths in descriptions

## Path Conventions

Test files MUST live in a dedicated `tests/` directory at the package or app root, mirroring the source tree. **Never
use `__tests__/` directories or co-locate test files with source files.**

| Package / App             | Source root                    | Test root                        |
|---------------------------|--------------------------------|----------------------------------|
| `packages/primitives`     | `packages/primitives/src/`     | `packages/primitives/tests/`     |
| `packages/domain`         | `packages/domain/src/`         | `packages/domain/tests/`         |
| `packages/infrastructure` | `packages/infrastructure/src/` | `packages/infrastructure/tests/` |
| `apps/api`                | `apps/api/src/`                | `apps/api/tests/`                |
| `apps/collab`             | `apps/collab/src/`             | `apps/collab/tests/`             |
| `apps/mcp`                | `apps/mcp/src/`                | `apps/mcp/tests/`                |
| `apps/web`                | `apps/web/src/`                | `apps/web/tests/`, `apps/web/e2e/` |

A test for `apps/api/src/routes/agent/v1/files.ts` → `apps/api/tests/routes/agent/v1/files.test.ts`. Drop `src/`, keep
the rest. In `apps/web`, `.test.ts` runs in Node and `.test.tsx` in jsdom.

New domain folders this feature adds: `entities/agent-*.ts`, `value-objects/agent/`, `value-objects/live/`,
`ports/agent/`, `ports/live/`, `ports/events/`, `ports/time/`, `ports/notification/`, `ports/content/`, `text/`,
`services/`, `use-cases/agent/`, `use-cases/live/`, `use-cases/sweeps/`, `use-cases/notifications/`. Consumers import
from `@asciidocollab/domain`.

---

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: Dependencies, closed value sets, configuration and constants every story uses.

- [X] T001 Add `jose` (exact version pin, MIT) to `packages/infrastructure/package.json` only, and record it in the licence and audit checks the gate runs (`scripts/ci/security.sh` must stay green). *(Superseded in part or whole by T177: `jose` is removed.)*
- [X] T002 [P] Define the agent closed value sets in `packages/primitives/src/agent/` (scopes with their minimum role, capabilities, policy modes, delete-and-move choices, grant states, pause and revoke reasons, client states and creation routes, token kinds and audiences, pending action kinds and states, suggestion operations and outcomes, agent activities, notification kinds, refusal reasons, AgentRequest not-delivered reasons) exactly as listed in data-model.md (`AgentClient.state`, `AgentClient.createdVia`, `AgentClient.grantTypes`, `AgentGrant.scopes`, `AgentGrant.state`, `AgentGrant.pauseReason`, `AgentGrant.revokedReason`, `AgentGrantProject.removedReason`, `AgentToken.kind`, `AgentToken.audience`, `AgentDeviceAuthorization.state`, `ProjectAgentPolicy.mode`, `ProjectAgentPolicy.deleteMove`, `PendingAction.kind`, `PendingAction.state`, `ReviewComment.suggestionOp`, `ReviewComment.outcome`, `AgentEditSession.activity`, `Notification.kind`, `AgentRequest.notDeliveredReason`) and contracts/agent-api.md (`refusal.reason`); export them from `packages/primitives/src/index.ts`.
- [X] T003 [P] Move the mirrored review value sets (item kinds, statuses, anchor states) into `packages/primitives/src/review.ts`, add the `SUGGESTION` item kind (data-model.md `ReviewComment.kind`, the `ReviewItemKind` enum), make `packages/domain` and `packages/shared/src/review/enums.ts` import them, and remove their entries from `apps/api/tests/architecture/layer-mirror-parity.test.ts`.
- [X] T004 Allow `infrastructure` and `collab` to import `primitives` in `onion.config.json`, add the matching workspace dependencies and tsconfig references, and keep `scripts/ci/architecture-guard.mjs` green.
- [X] T005 [P] Add the agent configuration fragment `apps/api/src/config/schema-agent.ts` and compose it into `apps/api/src/config/schema.ts`: one `rateLimitMax`/`rateLimitWindow` pair per OAuth endpoint (`discovery`, `authorize`, `decision`, `deviceAuthorization`, `deviceVerify`, `token`, `revoke`, `introspect`, `register`), per agent route family (`read`, `search`, `write`, `upload`, `events`) and per browser agent route, each bound to `ASCIIDOCOLLAB_AGENT_…` variables; token lifetimes; seed defaults for `agents.defaults` (limits, quotas, max grant lifetime 90 days, idle revoke 30 days, deletion threshold 20 % / 2,000 chars); the per-grant stream cap (4), maximum stream age (2 hours), stream recheck period (30 s), collab call deadline (5 s); and `ASCIIDOCOLLAB_AGENT_NONCE_SECRET` (required in production). Add the variables to `docker/` env examples and compose files. *(Superseded in part or whole by T176, T182: the device, introspection and nonce settings are removed.)*
- [X] T006 [P] Add `authorization`, `dpop`, `refresh_token`, `access_token`, `code`, `code_verifier`, `device_code`, `user_code`, `subject_token`, `subject_dpop` and `client_secret` to the pino `redact` arrays in `apps/api/src/index.ts` and `apps/collab/src/index.ts`, with a test that a logged request carrying each is redacted. *(Superseded in part or whole by T183: only values somebody can still send stay redacted.)*
- [X] T007 [P] Add the `AUDIT_AGENT_*` action constants (grant created, access changed, paused, resumed, revoked; token issued, refreshed, reuse detected, revoked; refusal; read; propose; accept; reject; withdraw; undo; edit; create; upload; delete; move; commit; push requested; pending action approved, rejected, expired, cancelled; policy changed; client registered, approved, suspended, removed; instance setting changed; disconnected by owner) to `packages/domain/src/audit-actions.ts`.

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: Schema, entities, ports and services every story depends on.

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

- [X] T008 Extend `packages/db/prisma/schema.prisma` with every model and column in data-model.md (`AgentClient`, `AgentGrant`, `AgentGrantProject`, `AgentAuthorizationCode`, `AgentDeviceAuthorization`, `DeviceCodeAttempt`, `AgentToken`, `DpopProofReplay`, `ProjectAgentPolicy`, `Proposal`, `ReviewMention`, `AgentRequest`, `PendingAction`, `StagedAsset`, `AgentEditSession`, `AgentChangeMarker`, `AgentUsageDay`, `Notification`; the `ReviewComment` suggestion columns with `ReviewComment.documentId` nullable and `onDelete: SetNull`; `Asset.sha256`), with the unique keys and indexes it names; run `cd packages/db && pnpm exec prisma migrate dev --name agent-api`, fold the SQL into `packages/db/prisma/migrations/0_init/migration.sql`, delete the generated directory, and keep `scripts/ci/check-migrations.sh` green. *(Superseded in part or whole by T176: `AgentDeviceAuthorization`, `DeviceCodeAttempt` and `DpopProofReplay` are removed.)*
- [X] T009 [P] Add the `Clock` port in `packages/domain/src/ports/time/clock.ts`, a settable fake in `packages/domain/tests/ports/time/in-memory-clock.ts`, and `SystemClock` in `packages/infrastructure/src/live/system-clock.ts`.
- [X] T010 [P] Add the agent value objects in `packages/domain/src/value-objects/agent/`: `Scope` (minimum role per scope, FR-015), `Capability` and the scope-to-capability map (research D5), `PathPattern` (data-model.md `AgentGrant.pathPatterns`: project-relative, no `..`, no absolute; one shared matcher used by reads, searches, moves, creates and uploads), and `AgentRefusal` (reason codes from T002 with a plain-language detail).
- [X] T011 [P] Add the `AgentClient` entity in `packages/domain/src/entities/agent-client.ts` (data-model.md `AgentClient.clientId`, `AgentClient.name`, `AgentClient.redirectUris`, `AgentClient.grantTypes`, `AgentClient.secretHash`, `AgentClient.state`, `AgentClient.createdVia`, `AgentClient.ownerUserId`) with the state transitions and exact-match redirect URI check (SEC-011).
- [X] T012 [P] Add the `AgentGrant` entity with its `AgentGrantProject` rows in `packages/domain/src/entities/agent-grant.ts` (data-model.md `AgentGrant.scopes`, `AgentGrant.pathPatterns`, `AgentGrant.allowRequestsFromEditors`, `AgentGrant.expiresAt`, `AgentGrant.lastUsedAt`, `AgentGrant.state`, `AgentGrant.pauseReason`, `AgentGrant.revokedReason`, `AgentGrant.quotas`, `AgentGrant.userId`, `AgentGrant.agentClientId`, `AgentGrantProject.removedAt`, `AgentGrantProject.removedReason`), listing its invariants under `@invariant`; `narrow()` is the only change allowed without consent, and `lastUsedAt` advances at most once a minute.
- [X] T013 [P] Add the `ProjectAgentPolicy` entity in `packages/domain/src/entities/project-agent-policy.ts` (data-model.md `ProjectAgentPolicy.mode`, `ProjectAgentPolicy.allowDirectEdits`, `ProjectAgentPolicy.allowNewFiles`, `ProjectAgentPolicy.allowGitCommits`, `ProjectAgentPolicy.allowPushRequests`, `ProjectAgentPolicy.deleteMove`, `ProjectAgentPolicy.deletionThresholdPercent`, `ProjectAgentPolicy.deletionThresholdChars`, `ProjectAgentPolicy.allowedClientIds`): a missing row reads as the default; `allowDirectEdits` and `deleteMove = WITHOUT_APPROVAL` can be set only while a git repository is connected; `resetForNoGit()` returns the reviewed equivalents.
- [X] T014 [P] Add the `PendingAction` entity in `packages/domain/src/entities/pending-action.ts` (data-model.md `PendingAction.kind`, `PendingAction.payload`, `PendingAction.effects`, `PendingAction.state`, `PendingAction.expiresAt`, `PendingAction.requestedById`) with its transitions (`PENDING` → `APPROVED` → `APPLIED` | `FAILED`; `REJECTED`, `EXPIRED`, `CANCELLED`).
- [X] T015 Add repository ports in `packages/domain/src/ports/agent/` (`AgentClientRepository`, `AgentGrantRepository` with `findActiveForProject`, `revokeAllForUser`, `markProjectRemoved`, `expireBefore`, `idleBefore`; `ProjectAgentPolicyRepository`; `PendingActionRepository` with `cancelPendingForProject` and `expireBefore`) with in-memory fakes in `packages/domain/tests/ports/agent/`; `PendingActionRepository.claimForDecision(id, expectedState)` is a compare-and-set (`PENDING` → `APPROVED` or `REJECTED`, losing to `cancelPendingForProject`) with a contract suite covering concurrent approve and cancel.
- [X] T016 Implement the Prisma adapters for T015 in `packages/infrastructure/src/persistence/agent/` (`prisma-agent-client.repository.ts`, `prisma-agent-grant.repository.ts`, `prisma-project-agent-policy.repository.ts`, `prisma-pending-action.repository.ts`), tested against Testcontainers Postgres in `packages/infrastructure/tests/persistence/agent/`; each adapter passes the T015 contract suites.
- [X] T017 [P] Add the `AgentUsageRepository` port with `consume(grantId, day, limit)` over the daily edit counter (atomic check-and-increment by contract; research D18, D23) in `packages/domain/src/ports/agent/agent-usage.repository.ts`, its fake and its contract suite with a concurrent `consume` race, and the Prisma adapter over `AgentUsageDay` (data-model.md `AgentUsageDay.day`, UTC) in `packages/infrastructure/src/persistence/agent/prisma-agent-usage.repository.ts` passing the same suite.
- [X] T018 [P] Add the instance agent settings service `packages/domain/src/services/instance-agent-settings.ts` over the existing `SystemSettingRepository` (keys `agents.mode`, `agents.clientSelfRegistration`, `agents.defaults`; mode `off` by default on new installs and on upgrade; config values seed defaults that the admin overrides, research D20).
- [X] T019 Add the `AgentAuthorizer` service in `packages/domain/src/services/agent-authorizer.ts`: `evaluate(principal, projectId, capability, paths[])` intersects the grant (state, expiry, scopes, live project rows, path patterns), the current `ProjectMember` role, the project policy and its switches (treating direct edits and deletes without approval as off when the project has no `GitRepository` row), the allowed clients, and the instance mode (`off` refuses, `approval_required` turns writes and creations into "needs approval"); returns an allowed decision or a typed `AgentRefusal`; global administrator rights never apply; `not_in_grant` is indistinguishable from not found; every refusal is recorded with `recordAuthorizationDenial`; the grant's client must be `APPROVED` (a suspended or removed client is refused as `client_not_allowed`); `not_in_grant` is internal and always rendered as the 404 of a missing resource.
- [X] T020 [P] Add the event ports in `packages/domain/src/ports/events/`: `ProjectEventPublisher` (every event a use case emits) and `StreamRegistry` (`tryRegister(entry, cap)` atomic, `close(selector, reason)` with selectors by grant, user, project, client and "all"), with fakes; adapters `apps/api/src/plugins/project-event-publisher.ts` over the existing `fileTreeEventBus` and `apps/api/src/plugins/agent-stream-registry.ts` (in memory), wired in the API composition.
- [X] T021 [P] Move `apps/collab/src/carry-over.ts` and its tests to `packages/domain/src/text/carry-over.ts` and `packages/domain/tests/text/carry-over.test.ts`, add the shared "expected text is still at this anchor" rule there (research D7), and make collab import it from `@asciidocollab/domain`.
- [X] T022 Add the domain `GitWriteGuard.during(projectId, work)` in `packages/domain/src/services/git-write-guard.ts` over `ProjectContentWrites` and `GitOperationRepository`: refuses with `GitOperationInProgressError` while git holds the project and otherwise holds the write announcement for the whole of `work`; make `writeProjectFiles` in `apps/api/src/lib/git-write-lock.ts` a thin caller, keeping `writes-during-git.test.ts` green.
- [X] T023 [P] Add the `Notification` entity (data-model.md `Notification.kind`, `Notification.text`, `Notification.subjectType`, `Notification.subjectId`, `Notification.projectId`, `Notification.readAt`), the `NotificationRepository` port in `packages/domain/src/ports/notification/` with its fake, the Prisma adapter in `packages/infrastructure/src/persistence/notification/`, and the `NotifyUsers` use case in `packages/domain/src/use-cases/notifications/notify-users.ts`, which builds text from server-side templates and inserts agent-supplied strings as plain text.
- [X] T024 [P] Add the Problem Details error handler `apps/api/src/plugins/agent-problem-details.ts` for the `/agent/v1` scope (RFC 9457 `type`, `title`, `status`, `detail`, `refusal`, `conflicts`; no internals) and the RFC 6749 error JSON helper for `/oauth` (research D17), with the `DomainError`-to-status map.
- [X] T025 [P] Add `apps/api/src/plugins/agent-rate-limit.ts`: per-route limits keyed by grant id (never by IP, so the user's browser buckets are untouched), `RateLimit-Policy` and `RateLimit` headers on every agent response, plus `Agent-Quota` (remaining edits today, open suggestions left in the project) and `Agent-Limits` (read, batch and upload sizes), `429` with `Retry-After`; tested to leave the browser buckets of the same IP unchanged; plus a per-client bucket per route family (SEC-007) and a configurable per-address limit on `/agent/v1` and `/oauth/token` requests that fail authentication, applied before the token lookup.
- [X] T026 [P] Add the `CollaborativeDocumentService` port in `packages/domain/src/ports/storage/collaborative-document-service.ts` (read versioned, changes since, apply anchored edits, apply suggestions, agent presence; typed results including `ApplyOutcomeUnknown` and `DeadlineExceeded`; every write carries an absolute `deadline`) with its fake.
- [X] T027 Add the `EndAgentGrant` service in `packages/domain/src/services/end-agent-grant.ts`: the one path that revokes or pauses a grant (with its reason), revokes its tokens, closes its streams through `StreamRegistry.close`, notifies its user where the notice list says so (`AGENT_REVOKED` for a rights change and for a leaked credential: reasons `CODE_REUSE`, `REFRESH_REUSE`, `KEY_MISMATCH`, the notice saying a credential leaked), and audits; `ConsumeAgentQuota`, every revocation in the OAuth, password, member, client and sweep use cases, and pause and revoke from the account page go through it, so a stream on the same server closes at once.
- [X] T028 Add `ConsumeAgentQuota` in `packages/domain/src/use-cases/agent/consume-agent-quota.ts` over `AgentUsageRepository.consume`: on exhaustion the grant is paused with `QUOTA` through `EndAgentGrant`, its user is notified (`AGENT_PAUSED_QUOTA`), and the request is refused with `refusal.reason=quota`; used by every agent write use case.
- [X] T029 [P] Add the browser-safe wire DTOs and zod schemas in `packages/shared/src/agent/` (grants, policy, suggestions, pending actions, review queue, events, problem details, refusal) and `packages/shared/src/notifications/`; the API's route schemas, the web clients and `apps/mcp` import them, and nothing redefines them.

**Checkpoint**: Foundation ready - user story implementation can now begin

---

## Phase 3: User Story 1 - Connect an agent that can read, and only what I allow (Priority: P1) 🎯 MVP

**Goal**: A user delegates read access to an approved agent through browser consent or a device code; the agent reads
only the granted projects and paths with versioned responses, and every revocation takes effect on its next request.

**Independent Test**: On a project an owner opted in, connect an agent through the browser flow and through the code
flow with read scopes on that project; confirm it lists only that project, reads its files, is refused everything else;
downgrade, remove and revoke in turn and confirm each takes effect on the agent's next request (quickstart 2–4).

### Credentials and the authorization server

- [X] T030 [P] [US1] Add the DPoP ports in `packages/domain/src/ports/agent/`: `DpopProofVerifier` (signature against the embedded JWK, `htm`, `htu`, `iat` ±60 s, `ath`, nonce, thumbprint), `DpopReplayCache.seenBefore(jti, jkt, expiresAt)` (atomic and shared by every API process, stated in its JSDoc) and the stateless `DpopNonceIssuer`, with fakes and a contract suite for the replay cache including a concurrent race. *(Superseded in part or whole by T177: removed.)*
- [X] T031 [P] [US1] Implement `JoseDpopProofVerifier` in `packages/infrastructure/src/services/dpop-proof-verifier.ts` (`ES256` and `EdDSA` only; `none` and symmetric algorithms refused), `HmacDpopNonceIssuer` in `packages/infrastructure/src/services/dpop-nonce-issuer.ts` (5-minute slots, current and previous accepted, keyed by the nonce secret), and `PrismaDpopReplayCache` in `packages/infrastructure/src/persistence/agent/prisma-dpop-replay-cache.ts` (data-model.md `DpopProofReplay.jti`, `DpopProofReplay.jkt`, `DpopProofReplay.expiresAt`; unique on `(jti, jkt)`) passing the T030 contract suite. *(Superseded in part or whole by T177: removed.)*
- [X] T032 [P] [US1] Add the credential repositories in `packages/domain/src/ports/agent/` (`AgentTokenRepository`, `AgentAuthorizationCodeRepository`, `AgentDeviceAuthorizationRepository`, `DeviceCodeAttemptRepository`, each with `expireBefore`), fakes, and Prisma adapters in `packages/infrastructure/src/persistence/agent/` storing only sha256 hashes (data-model.md `AgentToken.tokenHash`, `AgentToken.audience`, `AgentToken.jkt`, `AgentToken.familyId`, `AgentToken.expiresAt`, `AgentToken.usedAt`, `AgentAuthorizationCode.codeChallenge`, `AgentAuthorizationCode.expiresAt`, `AgentAuthorizationCode.usedAt`, `AgentAuthorizationCode.dpopJkt`, `AgentDeviceAuthorization.userCodeHash`, `AgentDeviceAuthorization.approvedGrantId`, `AgentToken.subjectTokenId`, `AgentDeviceAuthorization.expiresAt`, `AgentDeviceAuthorization.interval`, `DeviceCodeAttempt.lockedUntil`); `AgentAuthorizationCodeRepository.consume(hash, now)`, `AgentTokenRepository.rotateRefresh(hash, now)` (compare-and-set on `usedAt`), `AgentDeviceAuthorizationRepository.approveOnce` and `DeviceCodeAttemptRepository.increment(key, window, limit)` are atomic by contract, each with a contract suite and a concurrent race in `packages/domain/tests/ports/agent/`, run against the fakes and the Prisma adapters. *(Superseded in part or whole by T176: the device and attempt repositories are removed.)*
- [X] T033 [US1] Add `StartAuthorization` in `packages/domain/src/use-cases/agent/start-authorization.ts`: validates client state, exact redirect URI, `code_challenge_method=S256` for every client, `resource` (agent API or MCP) and `authorization_details` (projects, paths, expiry within the instance maximum); unknown, unapproved or mismatched requests produce an error result that is never a redirect.
- [X] T034 [US1] Add `DecideConsent` in `packages/domain/src/use-cases/agent/decide-consent.ts`: only narrows what was requested, refuses projects whose policy is disabled, creates the grant with at least one project, issues a 60-second single-use authorization code (data-model.md `AgentAuthorizationCode.expiresAt`, `AgentAuthorizationCode.dpopJkt`), and audits.
- [X] T035 [US1] Add `IssueTokens` and `ExchangeAuthorizationCode` in `packages/domain/src/use-cases/agent/`: PKCE verification, single use (a second use revokes the grant it produced with reason `CODE_REUSE`), access (10 min) and refresh tokens bound to the proof's `jkt` and the requested audience, refresh never outliving the grant; audited. *(Superseded in part or whole by T177: tokens are no longer bound to a key.)*
- [X] T036 [US1] Add `StartDeviceAuthorization`, `VerifyUserCode` and `PollDeviceToken` in `packages/domain/src/use-cases/agent/`: 8-character user code from an unambiguous alphabet, 10-minute expiry, single use, attempt limit per session and per address with temporary lockout counted in `DeviceCodeAttempt`, and `authorization_pending`, `slow_down`, `access_denied`, `expired_token` answers. *(Superseded in part or whole by T176: removed.)*
- [X] T037 [US1] Add `RefreshAgentToken` in `packages/domain/src/use-cases/agent/refresh-agent-token.ts`: each renewal replaces the refresh token in the same family; presenting a replaced refresh token revokes the grant with reason `REFRESH_REUSE` and audits it; the refresh request's DPoP proof must carry the `jkt` the refresh token is bound to (a mismatch answers `invalid_grant` and revokes the grant with reason `KEY_MISMATCH`); a refresh for a client that is not `APPROVED` is refused. *(Superseded in part or whole by T177: no proof on a renewal.)*
- [X] T038 [P] [US1] Add `RevokeAgentToken` (revoking a refresh token revokes the grant with reason `TOKEN_REVOKED`) and `IntrospectAgentToken` (answers only for tokens issued to the calling client, otherwise `{ active: false }`; every call audited) in `packages/domain/src/use-cases/agent/`. *(Superseded in part or whole by T176: introspection is removed.)*
- [X] T039 [US1] Add `AuthenticateAgentRequest` in `packages/domain/src/use-cases/agent/authenticate-agent-request.ts`: token lookup by hash, audience check, DPoP verification with replay cache and nonce, key mismatch on a valid token revokes the grant with reason `KEY_MISMATCH`, grant state and expiry, `lastUsedAt` bump, returning an `AgentPrincipal`; a client that is not `APPROVED` is refused. *(Superseded in part or whole by T177, T178: Bearer tokens and the service secret.)*
- [X] T040 [US1] Add the agent scope plugin `apps/api/src/plugins/agent-auth.ts`: refuses a request carrying the `sessionId` cookie (401 `agent_credentials_required`) or any `Origin` header (403), parses `Authorization: DPoP` and `DPoP`, builds the expected `htu` from `config.server.frontendUrl` plus the request path (never request headers), calls `AuthenticateAgentRequest`, and answers `WWW-Authenticate: DPoP` with `DPoP-Nonce` when a fresh nonce is needed; plus a test pinning that browser routes refuse an `Authorization: DPoP` header without a session; the expected `htu` is the path without query or fragment, normalised (RFC 9449 §4.3). *(Superseded in part or whole by T178.)*
- [X] T041 [US1] Make the instance agent setting a use-case rule: `StartAuthorization`, `DecideConsent`, `ExchangeAuthorizationCode`, `StartDeviceAuthorization`, `PollDeviceToken`, `RefreshAgentToken`, `IntrospectAgentToken` and (in US7) `ExchangeMcpToken` in `packages/domain/src/use-cases/agent/` read `InstanceAgentSettings` and return a typed `instance_setting` refusal; `RevokeAgentToken` and device verification stay allowed so people can still end what they started; `RegisterAgentClient`'s refusals (instance off, self-registration off) are added in T043; the OAuth routes only map the result.
- [X] T042 [US1] Add the OAuth routes in `apps/api/src/routes/oauth/` per contracts/oauth.md: `well-known.ts` (RFC 8414 metadata, listing the token-exchange grant only once US7 adds it and the RFC 9728 document for `/agent/v1`, issuer and resource from `frontendUrl`), `authorize.ts` (sign-in redirect, then redirect to the web `/agent-consent` page), `decision.ts` (session and origin check; `200 { redirectTo }` with `code`, `state`, `iss`), `device.ts` (`device_authorization`, `device/verify`), `token.ts` (form-encoded, `DPoP` required, `use_dpop_nonce`), `revoke.ts`, `introspect.ts`; each with its configured rate limit; the instance-mode refusal comes from the use case's typed result. *(Superseded in part or whole by T176, T182.)*
- [X] T043 [P] [US1] Add the agent client administration use cases in `packages/domain/src/use-cases/agent/` (`RegisterAgentClient` returning the secret once, `ApproveAgentClient`, `SuspendAgentClient` closing the client's streams, `RemoveAgentClient` revoking every grant of the client (the request carries the grant count and the client's `updatedAt` the administrator was shown, and is refused on drift), `ListAgentClients` searchable and paged) and `apps/api/src/routes/oauth/register.ts` (RFC 7591; `RegisterAgentClient` refuses while the instance mode is off or self-registration is off; new clients start `PENDING`); confidential clients authenticate at `token`, `revoke` and `introspect` by a constant-time comparison against `secretHash`, and `introspect` refuses unauthenticated callers; registration accepts only exact `https` redirect URIs or loopback ones for native clients (no wildcards or fragments), and a length-limited name with control and bidirectional characters refused.
- [X] T044 [P] [US1] Add `apps/api/src/routes/admin/agents.ts`: `GET /admin/agents/clients`, `POST /admin/agents/clients`, `POST /admin/agents/clients/:id/approve|suspend|remove` (admin session only) per contracts/browser-api.md.

### Revocation triggers

- [X] T045 [US1] Extend `packages/domain/src/use-cases/auth/change-password.ts`, `reset-password.ts` and `remove-user.ts` to revoke every grant of the user through `EndAgentGrant` (reasons `PASSWORD_CHANGED`, `PASSWORD_RESET`, `ACCOUNT_DELETED`), which closes their streams and, for a password change or reset, notifies the user (`AGENT_REVOKED`).
- [X] T046 [US1] Extend `packages/domain/src/use-cases/members/remove-member.ts` to mark the user's grant-project rows `MEMBER_REMOVED` (permanent: re-adding the user does not restore them) and close the user's agent streams on the project; a grant left with no live project is revoked through `EndAgentGrant` (reason `NO_PROJECTS`), and the user is notified (`AGENT_REVOKED`).
- [X] T047 [P] [US1] Add the sweep use cases in `packages/domain/src/use-cases/sweeps/` for expired authorization codes and device authorizations, DPoP replay rows, expired access tokens, expired grants (`EXPIRED`) and idle grants (`IDLE`, 30 days by default, with an `AGENT_IDLE_REVOKED` notification), and wire their timers in the API composition root; and a sweep that resumes grants paused with `QUOTA` once their UTC day has ended.

### Versions and reading

- [X] T048 [P] [US1] Add `ContentVersion.next(previous, now)` and `Revision` in `packages/domain/src/value-objects/live/` (`max(previous + 1, now in ms)`; an empty journal starts at `now`) and the retention rule (room loaded, or an agent edit session, live stream or request in the last 10 minutes).
- [X] T049 [P] [US1] Add the live ports in `packages/domain/src/ports/live/`: `RevisionJournalStore` (`append` assigns the version atomically and holds the open revision, closed on a read, an agent edit or 1 s after its first change; `since` → revisions or too old; `current`; `discard`), `AgentFileActivityStore` (`touch`, `isInUse`, `activeAgents`) and `LiveDocumentGateway` (`exclusive`, `transact` with a `LiveTextDocument`), with fakes and contract suites including concurrent `append`.
- [X] T050 [P] [US1] Implement `InMemoryRevisionJournalStore` and `InMemoryAgentFileActivityStore` in `packages/infrastructure/src/live/`, passing the T049 contract suites.
- [X] T051 [US1] Implement `YjsLiveDocumentGateway` in `apps/collab/src/yjs-live-document-gateway.ts` (per-document promise queue for `exclusive`; `transact` lands every replace of one `work` as one Yjs transaction with an attribution; loads a dormant room on demand) and wire the live ports in `apps/collab/src/composition-root.ts`; it passes the `LiveDocumentGateway` contract suite (concurrent `exclusive` work on one document never overlaps).
- [X] T052 [US1] Add `RecordRevision` and `ReleaseIdleJournals` in `packages/domain/src/use-cases/live/`, feed `RecordRevision` from a Yjs update observer in collab with the change's author, and run `ReleaseIdleJournals` on a collab timer.
- [X] T053 [US1] Add the live use case `ReadVersionedDocument` in `packages/domain/src/use-cases/live/`: inside `exclusive`, close the open revision, then read the text and the current version.
- [X] T054 [US1] Add the collab internal endpoints `read-versioned` (a thin call into `ReadVersionedDocument`) and the session-less `touch` shape of `agent-presence` (a thin call into the `RecordAgentFileActivity` live use case, added here over `AgentFileActivityStore.touch`) to `apps/collab/src/internal-edit-server.ts`, each a thin call into a use case, per contracts/internal-collab.md.
- [X] T055 [US1] Make the existing `HttpCollaborativeContentEditor` in `packages/infrastructure/src/services/http-collaborative-content-editor.ts` also implement `CollaborativeDocumentService` over the internal collab endpoints, reusing its transport (shared secret, mTLS when configured, `deadline` on every write, a timeout mapped to `ApplyOutcomeUnknown`), growing with each endpoint later stories add.
- [X] T056 [US1] Add the agent read use cases in `packages/domain/src/use-cases/agent/`: `ListGrantedProjects` (current role, policy, effective capabilities), `GetGrantedProject`, `ListGrantedFiles` (filtered by path patterns), `ReadAgentFile` (text through `CollaborativeDocumentService.readVersioned` with a line range; binary with its stored type, size and `sha256`, computed and saved on read when empty), `GetFileOutline`, and `SearchGrantedProject` (≤ 200 results; include resolution and results never cross the grant); each calls `AgentAuthorizer`, audits, reports the file use to collab, and marks document text untrusted; people appear only as display name and kind.
- [X] T057 [US1] Add the agent read routes in `apps/api/src/routes/agent/v1/` (`projects.ts`, `files.ts`, `outline.ts`, `search.ts`, `me.ts`) with Fastify JSON schemas: `ETag` versions, `If-None-Match` → 304, `Agent-Content-Trust: untrusted` and `{ untrusted, text }` wrapping, `Link` paging, size limits checked before work (`413`/`422`), binary download headers (`nosniff`, `attachment` for SVG and HTML, SVG sandbox CSP, `no-store`), and identical 404 bodies for missing and out-of-grant resources.
- [X] T058 [US1] Register the `/agent/v1` scope outside `protectedRoutes` in the API composition with the auth, problem-details and rate-limit plugins, and serve the OpenAPI 3.1 document generated from the route schemas at `GET /agent/v1/openapi.json`, with a test that every agent route appears in it.

### Web: consent, device code, connected agents

- [X] T059 [P] [US1] Add the account section navigation in `apps/web/src/app/(dashboard)/dashboard/account/` (profile, password, email, connected agents), reusing the project options' section navigation component, with the existing cards moved into their sections.
- [X] T060 [US1] Add the Connected agents section `apps/web/src/components/agents/connected-agents-section.tsx` with the routes it needs (`GET /auth/me/agents`, `POST /auth/me/agents/:grantId/pause|resume|revoke`, `POST /auth/me/agents/revoke-all` (body: the grants shown, `{ grants: [{ id, updatedAt }] }`; refused when the user's live grants differ) in `apps/api/src/routes/auth/me/agents.ts` and their use cases in `packages/domain/src/use-cases/agent/`): each grant's agent, projects, scopes, path patterns, expiry and last use; pause, resume, revoke, revoke all (the button stays disabled until the complete current list of grants it revokes is shown; closing streams); the MCP server address and device-code entry with copy buttons; searchable, filterable by state and by project policy, and paged; each grant's project list is searchable, filterable and paged through `GET /auth/me/agents/:grantId/projects`.
- [X] T061 [US1] Add the consent page `apps/web/src/app/agent-consent/page.tsx` with `GET /auth/me/agent-consent/projects` through a `ListConsentableProjects` use case (`apps/api/src/routes/auth/me/agent-consent.ts`): agent name and approval state, the account it acts for, each permission in plain words with only read and suggest pre-selected, a searchable paged project picker showing by default only projects whose owners allow agents (role and policy per row, selected count, select-all, disabled projects shown unavailable with why), path narrowing, expiry, "allow requests from other editors", the warning that content leaves for the agent's provider; "Allow" navigates by script to `redirectTo` (edge CSP unchanged, SEC-012).
- [X] T062 [P] [US1] Add the device-code entry page `apps/web/src/app/device/page.tsx` (code entry, lockout message, then the consent form for that request). *(Superseded in part or whole by T185: the page is removed.)*
- [X] T063 [P] [US1] Add edge routes in `docker/Caddyfile` for `/oauth*`, `/agent/v1*` and `/.well-known/oauth-*` to the API (the consent and device pages stay on web), with the compose files updated; the edge CSP and `form-action` stay unchanged app-wide (SEC-012), checked in review. *(Superseded in part or whole by T189: `/agent/v1` is no longer routed.)*
- [X] T064 [US1] Add the test agent `apps/api/tools/agent-demo.tool.ts` with an `agent:demo` script: ES256 key, device and code flows, DPoP proofs with nonce retry, read calls; usable for quickstart scenarios 2–4; it reuses the access token until less than 60 s of its life remain (or a `401` says it expired) and never refreshes per request; it signs ES256 DPoP proofs with `node:crypto` (WebCrypto), no new dependency. *(Superseded in part or whole by T188.)*
- [X] T065 [US1] Add the e2e spec `apps/web/e2e/agent-connect.spec.ts`: device-code consent for one project, read allowed, other project 404, copied token without proof refused, browser cookie on `/agent/v1` refused, revoke takes effect on the next request; and the route table has no route issuing a personal or non-expiring token. *(Superseded in part or whole by T191.)*

**Checkpoint**: User Story 1 is fully functional and testable independently

---

## Phase 4: Live event streams (shared by several stories)

**Purpose**: The agent event stream (FR-067, FR-010a) is used by US1 (revocation), US2 (disabled), US3 and US10 (review
and request events) and US7 (subscriptions). It comes right after US1 and has no story label because several
stories share it.

- [X] T066 Add `OpenAgentStream` in `packages/domain/src/use-cases/agent/open-agent-stream.ts`: it owns the per-grant stream cap and the maximum age from config (the stream's deadline is the earlier of 2 hours and the grant's `expiresAt`) and registers through the atomic `StreamRegistry.tryRegister(entry, cap)`; add `describeStreamRegistryContract` in `packages/domain/tests/ports/events/` with concurrent `tryRegister` at the cap, run against the fake and `apps/api/src/plugins/agent-stream-registry.ts`.
- [X] T067 Add `AuthorizeStreamEvent` and `RecheckStream` in `packages/domain/src/use-cases/agent/`: each event filtered by the grant's paths and `AgentAuthorizer`; every 30 s the stream re-runs its authorization (grant state and expiry, the grant-project row, project policy, instance mode, client state) and closes with `access-revoked` on any refusal, so a stream on another API replica closes within 30 s (on its own server a revocation or pause closes it at once through `EndAgentGrant`).
- [X] T068 Add `GET /agent/v1/projects/{p}/events` in `apps/api/src/routes/agent/v1/events.ts`: SSE with `retry:`, opened through `OpenAgentStream` (the route only writes events and closes when the use case's deadline passes), events `file-changed`, `review-changed`, `proposal-changed`, `pending-action-changed`, `request` and `access-revoked` (written before close), closed after 2 hours at most; registered in the stream registry so every revocation trigger closes it at once on this replica.

---

## Phase 5: User Story 2 - Project owners decide whether agents may act here (Priority: P1)

**Goal**: Projects start disabled; owners set disabled, suggest-only or allowed with per-kind switches; administrators
switch agents off for the instance; every change takes effect on the next request.

**Independent Test**: With a connected agent holding full scopes, switch the project between disabled, suggest-only and
allowed and the instance setting between off, approval-required and on; confirm each combination allows exactly what it
promises on the next request (quickstart 1, 14).

- [X] T069 [US2] Add `GetAgentPolicy` and `UpdateAgentPolicy` in `packages/domain/src/use-cases/agent/`: any member reads (with `gitConnected`); only an owner in a browser session updates; review-free choices without git refused with `git_repository_required`; audited; every project member notified (`PROJECT_AGENT_POLICY_CHANGED`); switching to disabled closes the project's streams and cancels its pending agent actions while keeping grants.
- [X] T070 [US2] Add `DisconnectAgentFromProject` in `packages/domain/src/use-cases/agent/`: an owner or the grant's user removes the project from the grant (`OWNER_DISCONNECTED` or `USER_REMOVED`), closes its streams on the project, notifies the member when an owner did it (`AGENT_DISCONNECTED_BY_OWNER`), and leaves the grant's other projects untouched.
- [X] T071 [P] [US2] Extend `packages/domain/src/use-cases/project/clone-project.ts` to copy `ProjectAgentPolicy` before the owner `ProjectMember` row is written (apps/api `AGENTS.md`), with cleanup on failure.
- [X] T072 [P] [US2] Extend `packages/domain/src/use-cases/git/disconnect-repository.ts` to reset the stored policy to the reviewed equivalents, publish the change through `ProjectEventPublisher`, and notify members with agents (`AGENT_FALLBACK_NO_GIT`).
- [X] T073 [P] [US2] Add `GetInstanceAgentSettings` and `UpdateInstanceAgentSettings` in `packages/domain/src/use-cases/agent/` (admin only, audited; turning the mode off closes every agent stream) and `GET`/`PATCH /admin/agents/settings` in `apps/api/src/routes/admin/agents.ts`.
- [X] T074 [US2] Add the browser routes in `apps/api/src/routes/projects/agent-policy.ts` and `apps/api/src/routes/projects/agents.ts`: `GET`/`PUT /projects/:projectId/agent-policy`, `GET /projects/:projectId/agents` (searchable, filterable by state, paged; actions only on the viewer's own agents unless owner), `DELETE /projects/:projectId/agents/:grantId`; with configured rate limits; each row carries `allowedActions` from the use case; the web only renders them.
- [X] T075 [US2] Add the owner-only `agents` section to `apps/web/src/components/settings/sections.ts` and its view `apps/web/src/components/agents/agent-policy-section.tsx`: the policy with a plain explanation of each choice and of the default; when allowed, toggles for direct edits, new files, git commits and push requests, the three-way delete-and-move choice and the deletion threshold; the "AsciiDoCollab cannot undo this; git is the only way back" statement on review-free choices, which are unavailable with the reason while no git repository is connected; the allowed-clients list; and the connected agents list with disconnect (searchable, filterable, paged).
- [X] T076 [P] [US2] Add the instance AI agents section `apps/web/src/app/(dashboard)/dashboard/admin/agents/page.tsx`: the instance mode, the client list (searchable, paged) with approve, suspend and remove, the self-registration switch, and the default limits, quotas, expiries and threshold.
- [X] T077 [US2] Add the notification centre: `GET /auth/me/notifications` and `POST /auth/me/notifications/read` in `apps/api/src/routes/auth/me/notifications.ts` with their use cases in `packages/domain/src/use-cases/notifications/`, and `apps/web/src/components/notifications/notification-centre.tsx` in the header (unread count from data-model.md `Notification.readAt`, list linking each notification to where it is acted on, mark read; fed by the project event stream and a poll on window focus).
- [X] T078 [P] [US2] Show the project's policy to every member in the project header's Agents panel, `apps/web/src/components/agents/project-agents.tsx` (in words, not by colour alone; the button itself says when agents are off).
- [X] T079 [US2] Write the first version of the Guided Tour chapter `apps/api/data/demo-project/chapters/07-ai-agents.adoc` (what a grant is and can never do; connecting by browser consent and device code; the project policy, its disabled default and the AI agents section; the safety model; controls visible but disabled in the read-only tour), include it after the Git chapter in `apps/api/data/demo-project/index.adoc`, and add its entry with fixed UUID v4 values to `apps/api/src/bootstrap/demo-project/manifest.ts`. *(Superseded in part or whole by T190: the device code is gone from the chapter.)*
- [X] T080 [US2] Add the e2e spec `apps/web/e2e/agent-policy.spec.ts`: disabled by default, suggest-only refuses a direct write and allows a proposal, editors cannot open the section, disabled closes the agent's stream, instance off refuses everything.

**Checkpoint**: User Stories 1 and 2 work independently

---

## Phase 6: User Story 9 - See every agent connected, and what it is doing (Priority: P1)

**Goal**: Every surface shows which agents are connected and active now, for whom, and what they do.

**Independent Test**: Connect two agents for two members; one reads, the other reads several files; confirm the
project header, file tree, review badge, project card, project options list and account page show each agent, for whom
and its activity within 5 seconds, and clear it 10 minutes after its last request (editing surfaces come with US5).

- [X] T081 [P] [US9] Add the `--agent` design token (violet) with light and dark values meeting WCAG AA for text and 3:1 for non-text marks in `apps/web/src/styles/`, with a contrast test, and an `AgentBadge` component `apps/web/src/components/agents/agent-badge.tsx` naming "<agent> for <user>" in text.
- [X] T082 [US9] Add `CollaborativeDocumentService.activeAgents(projectId)` backed by a new internal collab endpoint `agent-activity` in `apps/collab/src/internal-edit-server.ts`, a thin call into the `ListActiveAgents` live use case over `AgentFileActivityStore.activeAgents`; `ListActiveProjectAgents` reads through the port only.
- [X] T083 [US9] Add `ListActiveProjectAgents` in `packages/domain/src/use-cases/agent/`: agents active now (a request in the last 10 minutes, read through `CollaborativeDocumentService.activeAgents`, or a live stream from `StreamRegistry`), each with the member it acts for, its files and current activity (reading, editing a named file or section, proposing, waiting for approval), never crossing what the viewer may see; exposed on `GET /projects/:projectId/agents?active=true` and published as `agents-changed` project events; each row carries `allowedActions` for the viewer, decided here.
- [X] T084 [US9] Add the project header agent list `apps/web/src/components/agents/project-agent-list.tsx`: "N agents active" opening the list (agent, member, activity, actions allowed to the viewer: owner disconnects; own user pauses, resumes, disconnects, opens its activity), keyboard operable, connections and disconnections announced politely without stealing focus.
- [X] T085 [P] [US9] Mark files an active agent is reading or editing in `apps/web/src/components/file-tree/file-tree-node.tsx` through a new `agent-activity-marker.tsx` beside `open-by-others-marker.tsx`, with the agent named on hover and in the accessible name.
- [X] T086 [P] [US9] Show the project's agent policy and whether agents are active now on `apps/web/src/components/project-card.tsx`, from a field added to the project list DTO, updated live from the project event stream.
- [X] T087 [US9] Add `GetReviewQueue` and `CountReviewQueue` in `packages/domain/src/use-cases/review/` (suggestions and pending actions the viewer may see, filtered by agent and file, paged), extended by US3 and US4 as items appear.
- [X] T088 [P] [US9] Add the review panel and project header count of open suggestions and pending actions (`GET /projects/:projectId/review-queue/count` through `CountReviewQueue`, in `apps/api/src/routes/projects/suggestions.ts`, shown by `apps/web/src/components/agents/review-queue-count.tsx`), each pending action reachable in one click; zero until US3 and US4 create them.
- [X] T089 [US9] Add the e2e spec `apps/web/e2e/agent-visibility.spec.ts`: a connected agent's first request shows within 5 seconds in the project header list, on the project card and in the review count of a person already on the page, and leaves the list 10 minutes after its last request (with the settable clock).

**Checkpoint**: Delivery phase 1 (US1, US2, US9) ships on its own. Before shipping it, run `/speckit-security-review-branch` over this phase's changes and resolve its findings.

---

## Phase 7: User Story 3 - Review an agent's proposed changes with one click (Priority: P2)

**Goal**: Agents send proposals of suggestions; people accept or reject them one by one or in bulk; collab applies
accepts to the live document whether or not anyone has it open; the accept notice offers Undo for 20 seconds.

**Independent Test**: Have an agent create a proposal with suggestions in two files; accept one, reject one, accept all
the rest from the rail and from the project review list; edit one suggestion's text first and confirm it is skipped and
reported; take the bulk accept back with the notice's Undo button; accept with no editor open (quickstart 5–6).

- [X] T090 [US3] Extend `packages/domain/src/entities/review-comment.ts` with the suggestion kind (data-model.md `ReviewComment.suggestionOp`, `ReviewComment.suggestionText`, `ReviewComment.suggestionAssetId`, `ReviewComment.suggestionTargetPath`, `ReviewComment.targetFileNodeId`, `ReviewComment.baseAssetSha256`, `ReviewComment.outcome`, `ReviewComment.rejectReason`, `ReviewComment.proposalId`, `ReviewComment.grantId`, `ReviewComment.answersThreadId`, `ReviewComment.requestedById`, `ReviewComment.documentId`): a root item with no status, assignee or due date; the anchor and target invariants; outcome transitions per the data-model diagram.
- [X] T091 [P] [US3] Add the `Proposal` entity (data-model.md `Proposal.title`, `Proposal.rationale`, `Proposal.grantId`, `Proposal.answersThreadId`, `Proposal.requestedById`) in `packages/domain/src/entities/proposal.ts`, a `ProposalRepository` port with fake, and its Prisma adapter.
- [X] T092 [US3] Extend `packages/domain/src/ports/review/review-comment.repository.ts`, its fake and its Prisma adapter in `packages/infrastructure/src/persistence/review/` with `claimForAccept([{ id, updatedAt }])` (compare-and-set `OPEN` → `ACCEPTING`, contract suite with a concurrent race), suggestion queries for the review queue, and `expireBefore(now)` for `ACCEPTING` left after a crash and for open suggestions untouched for 30 days.
- [X] T093 [US3] Add `CreateProposal` in `packages/domain/src/use-cases/agent/create-proposal.ts`: `review.write` through `AgentAuthorizer`, every anchor checked against the current text first (nothing stored on mismatch; the answer names each and the current text), one suggestion per separated region using the line pass of `carry-over.ts`, quotas (suggestions per proposal checked on the request; open suggestions per project counted from the review repository with `countOpenSuggestions(projectId, grantId)`, checked inside the same transaction as the insert), audit, `PROPOSAL_WAITING` notification to the grant's user, `proposal-changed` event; using the expected-text rule in `packages/domain/src/text/carry-over.ts`.
- [X] T094 [P] [US3] Add `CreateHumanSuggestion` in `packages/domain/src/use-cases/review/create-suggestion.ts` (editor or owner; behaves like an agent's suggestion without a grant).
- [X] T095 [US3] Add the live use cases `ApplySuggestions` and `UndoAcceptedChanges` in `packages/domain/src/use-cases/live/`: inside `LiveDocumentGateway.exclusive`, resolve each relative-position anchor, check the expected text with the shared rule, apply the matching items in one `transact` attributed to the accepting user (never partly), journal the revision, drop the work once its `deadline` has passed, and return per item its new range and replaced text; `undo` items carry the accepted text as expected text.
- [X] T096 [US3] Add the collab endpoint `apply-suggestions` (both item shapes) to `apps/collab/src/internal-edit-server.ts` and its client method in `HttpCollaborativeContentEditor`.
- [X] T097 [US3] Add `AcceptSuggestions` in `packages/domain/src/use-cases/review/accept-suggestions.ts`: editor or owner (allowed while the project is disabled for agents or the grant is revoked), claims exactly the listed ids and versions, calls collab once per document inside `GitWriteGuard.during`, deletes applied suggestions, marks mismatches and `ApplyOutcomeUnknown` results `OUTDATED` with the current text, reports skipped ids, audits the user as actor with proposal and originating agent, notifies the agent through `review-changed`, and adds no agent change marker.
- [X] T098 [P] [US3] Add `UndoAcceptedChangesForUser` in `packages/domain/src/use-cases/review/undo-accept.ts`: every `fileId` must be a file of the project (otherwise not found), editor or owner, applied through `apply-suggestions` `undo` items, touched changes left alone and reported, audited; through `GitWriteGuard.during`, added to `writes-during-git.test.ts`.
- [X] T099 [P] [US3] Add `RejectSuggestions` (optional reason ≤ 1000 chars, data-model.md `ReviewComment.rejectReason`, reaches the agent), `WithdrawSuggestions` (agent, own open suggestions only) and `ReplaceSuggestion` (agent, outdated suggestion replaced by a corrected one) in `packages/domain/src/use-cases/review/` and `packages/domain/src/use-cases/agent/`; each deletes the decided suggestion and audits.
- [X] T100 [P] [US3] Add the sweeps in `packages/domain/src/use-cases/sweeps/`: suggestions left in `ACCEPTING` longer than the collab call timeout become `OUTDATED`; open suggestions untouched for 30 days become `OUTDATED`; outdated suggestions stay until replaced, withdrawn or rejected.
- [X] T101 [US3] Add the agent routes `POST /agent/v1/projects/{p}/proposals`, `POST …/suggestions/{id}/replace` and `POST …/suggestions/withdraw` in `apps/api/src/routes/agent/v1/review.ts`, with no accept or reject route for agents.
- [X] T102 [US3] Add the browser routes in `apps/api/src/routes/projects/suggestions.ts`: `POST /projects/:projectId/suggestions`, `…/accept`, `…/undo-accept`, `…/reject`, and `GET /projects/:projectId/review-queue` through `GetReviewQueue` (suggestions and pending actions together, filterable by agent and file, paged).
- [X] T103 [US3] Add the suggestion card `apps/web/src/components/review/suggestion-card.tsx` in the comment rail, detached tray and project review list: tick and cross, outdated state with the current text beside it, "asked by" when present, collapsed to size and first lines when larger than 3 lines, plain-text rationale; viewers see it without the controls; binary suggestions (added in US6) show an image preview, old beside new when replacing.
- [X] T104 [US3] Add "Suggest a change" to the editor for editors: select text, write the replacement and an optional rationale, posted through `POST /projects/:projectId/suggestions`; the suggestion card shows the person as author.
- [X] T105 [US3] Add the CodeMirror suggestion decorations `apps/web/src/lib/codemirror/suggestion-decorations.ts`: inline strike-through and highlight for small changes, the whole old text and then the whole new one when little of it stays, and a floating accept and reject bar (`suggestion-bar.ts`) while the pointer or cursor is on the change; for more than 3 replaced lines, the lines marked in place and the new text as one block below with word-level highlights computed lazily per visible block, with side by side and hiding offered in the same bar; typing never blocks (Principle XIII).
- [X] T106 [P] [US3] Add the invisible and bidirectional character marks `apps/web/src/lib/codemirror/invisible-char-marks.ts`, used by every suggestion diff (inline, block, side by side, rail).
- [X] T107 [US3] Add `apps/web/src/hooks/use-suggestion-accept.ts` and the bulk bar `apps/web/src/components/review/suggestion-bulk-bar.tsx`: accept or reject one, a proposal's open suggestions, or everything matching the rail's or the project review list's current filter, sending exactly the ids and versions shown, with no confirmation dialog; the accept notice shows the result (applied, outdated, skipped) and offers Undo for 20 seconds, holding the ranges only in memory.
- [X] T108 [US3] Add the e2e spec `apps/web/e2e/agent-suggestions.spec.ts`: proposal appears live in rail and editor, accept one, reject one with a reason, accept all with one co-edited suggestion outdated, Undo restores the text, accept from the project review list with no editor open; registered in `PREFERENCE_SPECS` if it touches editor preferences.

**Checkpoint**: User Story 3 works on its own

---

## Phase 8: User Story 10 - Ask an agent for work in a comment (Priority: P2)

**Goal**: People address agents (and each other) by mention or task assignment; agents read review items as untrusted
data and answer in the thread; agents never trigger agents.

**Independent Test**: With an agent connected for user A, have A mention the agent, have editor B assign it a task with
and without A's permission, and have another agent mention it; confirm request events only where allowed, replies and
suggestions attach to the thread, accepting them closes the task, every comment read carries its author and is marked
untrusted (quickstart 13).

- [X] T109 [P] [US10] Add the `ReviewMention` and `AgentRequest` entities (data-model.md `ReviewMention.targetUserId`, `ReviewMention.targetGrantId`, `AgentRequest.delivered`, `AgentRequest.notDeliveredReason`) with repository ports, fakes and Prisma adapters.
- [X] T110 [US10] Add `DecideAgentRequest` in `packages/domain/src/use-cases/review/decide-agent-request.ts`: a request event is sent only when the author is the grant's user, or an editor or owner and the grant allows requests from editors; never when the author is an agent (`FROM_AGENT`) or the grant is inactive; the requester is recorded.
- [X] T111 [US10] Extend `create-review-comment.ts`, `reply-to-thread.ts` and `assign-task.ts` in `packages/domain/src/use-cases/review/` with mentions (members who can see the project, and grants connected to it) and agent task assignment (data-model.md `ReviewComment.assigneeGrantId`): mentioned members get a `MENTIONED` notification; agent mentions go through `DecideAgentRequest` and a `request` event; the thread records whether the agent was asked and why not.
- [X] T112 [US10] Carry `requestedById` from the request onto every proposal, suggestion, pending action and audit record that answers it, and close a task when an accept leaves no open suggestion answering it (`answersThreadId`), in `create-proposal.ts` and `accept-suggestions.ts`.
- [X] T113 [US10] Add the agent routes `GET /agent/v1/projects/{p}/review-items` (comments, replies, tasks and suggestions with anchors, quoted text, state, author as display name and kind; text wrapped as untrusted) and `POST …/review-items/{id}/replies` (agent mentions never create requests; a mention of a person in an agent's reply notifies that person with `MENTIONED`) in `apps/api/src/routes/agent/v1/review.ts`; items on files outside the grant's paths are omitted.
- [X] T114 [US10] Extend the browser review routes in `apps/api/src/routes/review/index.ts` with `mentions` on create and reply, `assigneeGrantId` on task assignment, and `GET /projects/:projectId/mention-candidates?q=` through a `ListMentionCandidates` use case (members and connected agents).
- [X] T115 [US10] Add the mention picker to `apps/web/src/components/review/composer.tsx` (members and "<agent> for <user>" entries set apart; inserts `@Name` tokens and sends the targets), agent assignees in `task-controls.tsx`, and in `thread-card.tsx` the "agent was asked / not asked because …" line and "asked by <member>".
- [X] T116 [US10] Extend the Guided Tour chapter `07-ai-agents.adoc` with suggestions, proposals, one-click accept, reject and bulk actions, Undo, and asking an agent in a comment; update `01-welcome.adoc` ("what you will learn"), the roles section and `04-collaborating.adoc` (suggestions as a review item kind, usable by people too).
- [X] T117 [US10] Add the e2e spec `apps/web/e2e/agent-requests.spec.ts`: own-user mention delivers, editor assignment delivers only when allowed, agent mention never delivers, reply and suggestion attach to the thread, accepting closes the task.

**Checkpoint**: Delivery phase 2 (US3, US10) ships on its own. Before shipping it, run `/speckit-security-review-branch` over this phase's changes and resolve its findings.

---

## Phase 9: User Story 8 - Oversee what agents do and turn down what they propose (Priority: P2)

**Goal**: Users see each agent's usage, quotas and actions, decline everything one agent proposed in one click, and
resume or revoke it; owners trace every change to an agent and a member.

**Independent Test**: Drive an agent past its daily edit cap; confirm it is paused and the user notified, the activity
list is complete, "decline all" closes every open suggestion and pending action and changes no document, and resume
works (quickstart 15).

- [X] T118 [US8] Add `DeclineAllForAgent` in `packages/domain/src/use-cases/review/decline-all-for-agent.ts`: closes exactly the listed suggestions and pending actions of one grant (as shown, with their versions) as rejected, only on projects where the user is an editor or owner, changes no document, tells the agent, and audits; and `POST /auth/me/agents/:grantId/decline-all` plus the agent filter on the project review list.
- [X] T119 [P] [US8] Add `ChangeAgentAccess` and the "allow requests from other editors" switch (`PATCH /auth/me/agents/:grantId`, both ways, adding with a recent password; the agent is told through `Agent-Access`) in `packages/domain/src/use-cases/agent/change-agent-access.ts`.
- [X] T120 [P] [US8] Add `ListAgentActivity` in `packages/domain/src/use-cases/agent/list-agent-activity.ts` from the audit log (`GET /auth/me/agents/:grantId/activity` in `apps/api/src/routes/auth/me/agents.ts`, paged) and an agent filter on the admin audit log (`apps/web/src/app/(dashboard)/dashboard/admin/audit-log/`) so one agent's day is one view.
- [X] T121 [US8] Extend `apps/web/src/components/agents/connected-agents-section.tsx` with today's usage against each quota, current activity, recent actions, changing access, the editors switch and "decline all", and add "decline all for this agent" to the project review list filtered to that agent.
- [X] T122 [US8] Add the e2e spec `apps/web/e2e/agent-oversight.spec.ts`: quota pause and notification, decline all from the review list, resume.

**Checkpoint**: User Story 8 works on its own

---

## Phase 10: User Story 4 - Let a trusted agent edit directly without losing anyone's work (Priority: P2)

**Goal**: Where the owner allows direct edits and git backs the project, agents apply anchored, expected-text,
all-or-nothing batches that never overwrite concurrent typing.

**Independent Test**: Run an agent edit concurrently with scripted human typing in the same file: elsewhere (applies,
human text intact), in the target span (refused with current text), and after a lost answer (the re-read shows the
change landed once) (quickstart 7–10).

- [X] T123 [P] [US4] Add the `RegionClaim` value object (`overlaps`, `isLive(now)`, 5-minute expiry after the agent's last request) and the `RegionClaimStore` port (`tryClaim` atomic by contract, `refresh`, `release`, `liveFor`) with fake and a contract suite including concurrent `tryClaim`, and `InMemoryRegionClaimStore` in `packages/infrastructure/src/live/` passing it.
- [X] T124 [US4] Add the live use case `ApplyAnchoredEdits` in `packages/domain/src/use-cases/live/apply-anchored-edits.ts`: inside `exclusive`, read the journal since `baseVersion` and the live claims; resolve anchors by lines, section id or n-th occurrence in the base revision and carry them over later revisions (a touched range is a conflict); refuse another grant's edit inside a live claim; answer "over threshold" without applying when the removal exceeds the passed threshold; then in one `transact` compare the expected text and apply all (atomic) or the clean ones (partial) right to left; drop work past its `deadline`; journal the revision with the attribution; return outcomes, applied ranges as relative positions, removed and document character counts; a too-old base answers the current version and applies nothing; using the expected-text rule in `packages/domain/src/text/carry-over.ts`.
- [X] T125 [US4] Add the collab endpoint `apply-anchored-edits` to `apps/collab/src/internal-edit-server.ts` and its client method in `HttpCollaborativeContentEditor`.
- [X] T126 [US4] Add the concurrency property test `apps/collab/tests/integration/anchored-edits-property.test.ts`: 1,000 anchored edits applied while scripted Yjs clients type in the same files; zero lost keystrokes and zero edits applied to unexpected text.
- [X] T127 [P] [US4] Add the `AgentChangeMarker` entity (data-model.md `AgentChangeMarker.anchorRelPos`, `AgentChangeMarker.agentName`, `AgentChangeMarker.appliedAt`), repository port with fake, Prisma adapter, and the 30-day sweep (the audit record keeps the attribution after it).
- [X] T128 [US4] Add `CreatePendingAction` in `packages/domain/src/use-cases/agent/create-pending-action.ts`: stores the exact payload and human-readable effects, publishes `pending-action-changed` and notifies `PENDING_ACTION_WAITING`; `EditAgentFile` and the US6 use cases call it.
- [X] T129 [US4] Add `EditAgentFile` (a stale base version answers `412`) in `packages/domain/src/use-cases/agent/edit-agent-file.ts`: `edit` capability with the policy's direct-edits switch and a connected git repository; base version required (428 when missing); authorizer at the start and again immediately before dispatch; quota consumed; `GitWriteGuard.during`; the deletion threshold passed to collab; over threshold → an `OVERSIZE_EDIT` pending action and instance approval-required → a `DIRECT_WRITE` pending action (both 202); conflicts and claims returned as 409; change markers recorded for applied ranges; audited; pending actions are created through `CreatePendingAction`; a batch over 100 changes or 256 KiB is refused with `413` before any work (`refusal.reason=limit`).
- [X] T130 [US4] Add the `PendingAction` use cases `ApprovePendingAction` (approver is the grant's user or a project owner; re-runs `AgentAuthorizer` for the agent's user and the payload's preconditions at run time; `APPLIED` or `FAILED` with the reason; executors for `OVERSIZE_EDIT` and `DIRECT_WRITE`), `RejectPendingAction` and the 24-hour expiry sweep in `packages/domain/src/use-cases/agent/`, each publishing `pending-action-changed` (the waiting notice is sent once, by `CreatePendingAction`); each executor runs inside `GitWriteGuard.during` and is added to `writes-during-git.test.ts`.
- [X] T131 [US4] Add `POST /agent/v1/projects/{p}/files/{f}/edits` and `GET …/pending-actions/{id}` in `apps/api/src/routes/agent/v1/edits.ts`, and `POST /projects/:projectId/pending-actions/:id/approve|reject` in `apps/api/src/routes/projects/pending-actions.ts`; a pending action touching paths outside the grant answers 404.
- [X] T132 [US4] Add `ListAgentChangeMarkers` in `packages/domain/src/use-cases/agent/` and `GET /projects/:projectId/files/:fileId/agent-changes` in `apps/api/src/routes/projects/agent-changes.ts`.
- [X] T133 [US4] Add the agent change markers to the editor in `apps/web/src/lib/codemirror/agent-change-markers.ts` (marker on the range while it resolves; hover names agent, user and time; accessible name) fed by `GET /projects/:projectId/files/:fileId/agent-changes`.
- [X] T134 [US4] Add the pending action card `apps/web/src/components/review/pending-action-card.tsx` in the review queue (effects listed exactly, "asked by", approve and reject with the suggestion buttons).

**Checkpoint**: User Story 4 works on its own

---

## Phase 11: User Story 5 - Agents notice others and others notice agents (Priority: P2)

**Goal**: Agents open edit sessions with region claims, learn of concurrent changes in every response, and appear in
the editor with a labelled band and a cursor; humans are never blocked.

**Independent Test**: Open an edit session claiming a section; have a human edit inside and outside it; confirm the next
response of any kind reports both with overlap flagged; a second agent's claim is refused; presence shows the agent.

- [X] T135 [P] [US5] Add the `AgentEditSession` entity (data-model.md `AgentEditSession.fileNodeIds`, `AgentEditSession.lastSeen`, `AgentEditSession.activity`, `AgentEditSession.expiresAt`, `AgentEditSession.closedAt`), repository port with fake and Prisma adapter, and its expiry sweep; `expiresAt` is 10 minutes after the agent's last request and every request renews it.
- [X] T136 [US5] Add the live use case `UpdateAgentPresence` in `packages/domain/src/use-cases/live/`: upsert or remove a session's presence, refresh or release its claims through `RegionClaimStore`, and expire entries 10 minutes after the last upsert using `Clock` (a claim leaves the entry's `claimedRanges` as soon as it lapses, 5 minutes after the last request, so presence never shows an expired claim), run from the collab timer that runs `ReleaseIdleJournals`.
- [X] T137 [US5] Add the `AgentPresencePublisher` port with its fake and `TakeRegionClaims` live use case (inside `exclusive`; refused claims list the holder), and implement the synthetic awareness adapter `apps/collab/src/agent-presence.ts` (one awareness client per live session in the document room and in `presence/<projectId>`, fields `user { kind: 'agent', agentName, onBehalfOf, color }`, `claimedRanges`, `openFileNodeId`; null on removal; it only sets or clears awareness state, the expiry rule being `UpdateAgentPresence`'s).
- [X] T138 [US5] Complete the collab endpoint `agent-presence` (upsert and remove with claims) in `apps/collab/src/internal-edit-server.ts` and add `changes-since` with the `ReadChangesSince` live use case in `packages/domain/src/use-cases/live/read-changes-since.ts` (excludes the asking grant's own revisions; `tooOld` when past the journal), with client methods in `HttpCollaborativeContentEditor`.
- [X] T139 [US5] Add `OpenEditSession`, `UpdateEditSession` and `CloseEditSession` in `packages/domain/src/use-cases/agent/` (claims through collab; 409 naming holder and expiry) and the routes `POST`/`PATCH`/`DELETE /agent/v1/projects/{p}/edit-sessions` in `apps/api/src/routes/agent/v1/edit-sessions.ts`.
- [X] T140 [US5] Add `ReportConcurrentChanges` in `packages/domain/src/use-cases/agent/report-concurrent-changes.ts` and an `onSend` hook in the agent scope: after any handler, for the agent's open sessions, ask collab for changes since each file's last-seen version, set `Agent-Changes: files=<n>; overlapping=<n>` and the `changes` member of JSON bodies, never crossing the grant.
- [X] T141 [US5] Add `GET /agent/v1/projects/{p}/files/{f}/changes?since=` (`410 version_too_old` → re-read; 304 when unchanged) and `GET …/files/{f}/presence` (display names only) in `apps/api/src/routes/agent/v1/files.ts`; a renamed file keeps its id and a deleted one answers gone; presence and changes outside the grant's paths answer 404; the presence route reads `CollaborativeDocumentService.presence(projectId, fileNodeId)`, backed by the internal collab endpoint `presence-read`, a thin call into a live use case over `AgentPresencePublisher`.
- [X] T142 [US5] Show agents in the editor: agent badge in `apps/web/src/components/editor/collab-presence-bar.tsx`, the claimed region band with label in `apps/web/src/lib/codemirror/agent-claims.ts`, and the agent's own cursor, from the synthetic awareness entries; announced politely to assistive technology.
- [X] T143 [US5] Extend the Guided Tour chapter `07-ai-agents.adoc` with direct edits and why they never overwrite anyone's work, edit sessions and claimed regions, and how agents appear in the editor, file tree, project header and review panel.
- [X] T144 [US5] Add the e2e spec `apps/web/e2e/agent-presence.spec.ts`: the band and badge appear within 5 seconds for a person with the file open, a second agent's claim is refused, a person types inside the claimed region unhindered, the band clears when the session closes.

**Checkpoint**: Delivery phase 3 (US4, US5) ships on its own. Before shipping it, run `/speckit-security-review-branch` over this phase's changes and resolve its findings.

---

## Phase 12: User Story 6 - Destructive actions and git wait for a human, unless the owner trusts agents with them (Priority: P3)

**Goal**: Agents create, upload, replace, delete and move files and commit, with pending actions where the project
requires approval; pushes always wait for approval and re-authentication; uploads are checked against their content.

**Independent Test**: With create, delete and commit scopes, have an agent create a file (applies), delete one and
request a push (both pending); approve one and reject the other; confirm the delete applies only after approval, the
push only after approval and re-authentication, and nothing applies when the approver lost the role (quickstart 11–12).

- [X] T145 [P] [US6] Add the `MediaTypeSniffer` port in `packages/domain/src/ports/content/media-type-sniffer.ts` with its fake and the hand-written magic-byte table adapter in `packages/infrastructure/src/services/media-type-sniffer.ts` (every allowlisted type with a signature; UTF-8 check for `text/plain` and `text/csv`; `application/octet-stream` as-is), tested against fixture files.
- [X] T146 [P] [US6] Add the `SvgValidator` port in `packages/domain/src/ports/content/svg-validator.ts` with its fake and the adapter in `packages/infrastructure/src/services/svg-validator.ts` (strict XML parse with no DTD or entities; size up to the instance upload limit, depth and element count under `agents.svg.maxDepth` (default 64) and `agents.svg.maxElements` (default 50,000); allowlist of drawing elements and presentation attributes; refuses `script`, `foreignObject`, event handlers, link-changing animation, and any link or CSS `url()` other than a same-file `#id`, with the reason; never modifies the file).
- [X] T147 [US6] Wire both into `packages/domain/src/use-cases/content/upload-asset.ts` for every upload, people's included, and fill `Asset.sha256` from the bytes written (data-model.md `Asset.sha256`).
- [X] T148 [US6] Clear `Asset.sha256` in every other writer of asset bytes (`packages/domain/src/use-cases/git/git-change-reconciler.ts` including projection-only writes, `git/import-repository.ts`, `project/clone-project.ts`, the file-tree create use case, and demo-project provisioning in `apps/api/src/bootstrap/demo-project/`) by constructing `Asset` without a hash unless the caller computed it, with a test per writer.
- [X] T149 [P] [US6] Serve every SVG on `/projects/:id/images/*` in `apps/api/src/routes/projects/assets.ts` with `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'` and `X-Content-Type-Options: nosniff`.
- [X] T150 [P] [US6] Add the `StagedAsset` entity (data-model.md `StagedAsset.mimeType`, `StagedAsset.sizeBytes`, `StagedAsset.sha256`, `StagedAsset.storageKey`, `StagedAsset.expiresAt`), the `StagedAssetStore` port with fake, a filesystem adapter in `packages/infrastructure/src/persistence/storage/filesystem-staged-asset-store.ts` rooted outside every project directory, and the 24-hour sweep that also runs when its suggestion or action closes.
- [X] T151 [US6] Add `CreateAgentFile`, `AgentUploadAsset` (delegates to `UploadAssetUseCase` after the authorizer and quota; path inside the grant; size checked from `Content-Length` before reading), `StageAgentAsset`, `ReplaceAgentBinary` (`If-Match` required, `428` when missing, `412` when stale; text files refused, since text changes go through edits; follows the delete-and-move choice: refused, `BINARY_REPLACE` pending action, or applied), `DeleteAgentFile` and `MoveAgentFile` (`CreateAgentFile`, `DeleteAgentFile` and `MoveAgentFile` authorize and consume quota, then delegate to `CreateFile`, `DeleteFile` and `MoveFile` in `use-cases/file-tree/`, so reference rewriting is kept; source and destination inside the grant; never, pending, or applied at once with audit, activity, change markers and a notice to people who have the file open) in `packages/domain/src/use-cases/agent/`, each through `GitWriteGuard.during` and authorized twice; `StageAgentAsset` and `ReplaceAgentBinary` run the same validation as `UploadAssetUseCase` (one shared function: `MediaTypeSniffer`, `SvgValidator`, instance size limit); `CreateAgentFile` refuses paths whose extension is an asset or active format; under the instance's approval-required mode, `CreateAgentFile` and `AgentUploadAsset` (from a staged asset) create a `DIRECT_WRITE` pending action through `CreatePendingAction` instead of writing (202).
- [X] T152 [US6] Add the pending action executors for `DELETE`, `MOVE`, `BINARY_REPLACE`, `PUSH` and the creation and upload forms of `DIRECT_WRITE` (through `CreateFile` and `UploadAssetUseCase`) (push enqueues a `PUSH` `GitOperation` through the existing push path with the approver as actor; approval needs `reauthAt` within 5 minutes) to `ApprovePendingAction` in `packages/domain/src/use-cases/agent/approve-pending-action.ts`; each executor runs inside `GitWriteGuard.during`; a push never forces.
- [X] T153 [US6] Add `POST /auth/reauthenticate` in `apps/api/src/routes/auth/reauthenticate.ts` (stamps `reauthAt` on the session, data-model.md `Session.reauthAt`; rate-limited like sign-in; failures count toward the sign-in lockout through `AuthAttemptTelemetry`; a lockout ends the session).
- [X] T154 [US6] Add the binary suggestion operations (`CREATE_FILE`, `ADD_BINARY`, `REPLACE_BINARY`) to `packages/domain/src/use-cases/agent/create-proposal.ts` and `packages/domain/src/use-cases/review/accept-suggestions.ts` (accepting `CREATE_FILE` goes through `CreateFile`; accepting `ADD_BINARY` or `REPLACE_BINARY` writes through `UploadAssetUseCase` (sniffing, SVG check, `sha256`) inside `GitWriteGuard.during`), used for suggest-only projects or by the agent's choice; accepting a binary suggestion re-validates the staged bytes through the shared upload validation.
- [X] T155 [US6] Add the agent routes in `apps/api/src/routes/agent/v1/files.ts` and `apps/api/src/routes/agent/v1/uploads.ts`: `POST …/files`, `POST …/uploads` (raw body; `415` for type mismatch or an unsafe SVG naming the reason; `413` for size), `PUT …/files/{f}/content`, `POST …/staged-assets`, `DELETE …/files/{f}`, `POST …/files/{f}/move`; each route's `bodyLimit` is the instance upload limit and a missing `Content-Length` on an upload answers 411.
- [X] T156 [US6] Add `ReadAgentGitStatus`, `ReadAgentGitLog`, `ReadAgentGitDiff`, `CommitForAgent` (the "git commits" switch must be on; existing commit use case; under approval-required, a `DIRECT_WRITE` pending action instead) and `RequestPushForAgent` (always a `PUSH` pending action) in `packages/domain/src/use-cases/agent/`, and the routes in `apps/api/src/routes/agent/v1/git.ts`; status, log and diff are filtered to the grant's paths, and every `files[]` entry of a commit must match them (else 404); the git reads delegate to `GetGitStatus`, `GetHistory` and `GetDiff`, and the `PUSH` executor delegates to `PushChanges`.
- [X] T157 [US6] Extend the pending action card and the suggestion card with the old and new image side by side for binary replacements (a single image for additions), and a re-authentication dialog `apps/web/src/components/agents/reauthenticate-dialog.tsx` for push approval.
- [X] T158 [US6] Show a notice in the editor when an agent deletes or moves the open file without approval, naming the agent, in `apps/web/src/components/editor/editor-banners.tsx`.
- [X] T159 [US6] Extend the Guided Tour chapter `07-ai-agents.adoc` with pending actions, the project's choice for deletes and moves, pushes needing approval and re-authentication, binary files, and why AsciiDoCollab has no revert and git is the history.
- [X] T160 [US6] Add the e2e spec `apps/web/e2e/agent-files.spec.ts`: create applies, delete waits and applies on approval, without-approval delete applies at once and shows in activity, push needs re-authentication, an HTML file named `.png` and an SVG with a script are refused.

**Checkpoint**: Delivery phase 4 (US6) ships on its own. Before shipping it, run `/speckit-security-review-branch` over this phase's changes and resolve its findings.

---

## Phase 13: User Story 7 - Use AsciiDoCollab from any MCP-capable assistant (Priority: P3)

**Goal**: A thin `apps/mcp` exposes the agent interface as MCP tools and resources, with the same consent and nothing
the agent interface does not grant.

**Independent Test**: Connect a standard MCP client; complete consent; call each tool; confirm results and refusals are
identical to the direct interface for the same grant, and that change notices arrive with tool results (quickstart 16).

- [X] T161 [US7] Add `ExchangeMcpToken` in `packages/domain/src/use-cases/agent/exchange-mcp-token.ts` and the `urn:ietf:params:oauth:grant-type:token-exchange` grant in `apps/api/src/routes/oauth/token.ts`: the subject is an `MCP`-audience token with its `subject_dpop` proof, verified like any proof (signature, `htm`, `htu` = the MCP URL, at most 60 s old, `ath` of the subject token, its key equal to the subject token's `jkt`, `jti` through `DpopReplayCache`); the issued `AGENT_API` token has the same grant, user and permissions, is bound to the caller's DPoP key, lives at most 5 minutes, has no refresh token, is revoked with the subject token (data-model.md `AgentToken.subjectTokenId`), and its audit records carry `via: 'mcp'`; plus the RFC 9728 document for `/mcp`. *(Superseded in part or whole by T178: an internal route replaces the public grant type.)*
- [X] T162 [US7] Scaffold `apps/mcp` (`package.json` with `@modelcontextprotocol/sdk` at an exact pin, recorded in the licence and audit checks the gate runs, `tsconfig.json`, `tsconfig.eslint.json`, `jest.config`, `apps/mcp/AGENTS.md`), add the `mcp` layer to `onion.config.json` allowed to import `shared` only, and add the package to the root `AGENTS.md` map and test table; `apps/mcp` logs with a module-level pino instance whose `redact` covers the T006 fields plus the exchanged token, with a test; apply the `apps/mcp` container to the architecture model in the same change.
- [X] T163 [US7] Add the agent API client `apps/mcp/src/agent-api-client.ts`: its own DPoP key, token exchange per MCP session (token held in memory only), nonce retry, Problem Details mapped to tool errors with `isError: true` and `refusal.reason` kept; it reuses the exchanged token until less than 60 s of its life remain (or a `401` says it expired) and never exchanges per request; it signs ES256 DPoP proofs with `node:crypto` (WebCrypto), no new dependency. *(Superseded in part or whole by T183: Bearer and the service secret.)*
- [X] T164 [US7] Add the MCP server `apps/mcp/src/server.ts` over Streamable HTTP at `/mcp`: unauthenticated → 401 with `WWW-Authenticate` naming the protected resource metadata; the tools of contracts/mcp.md mapped one-to-one to agent routes (every agent route has a tool) with `readOnlyHint` and `destructiveHint`; every tool result starting with the `changes` notice when the agent API returned one; streams closed after 2 hours; every MCP request presents and validates its own `MCP`-audience DPoP token, and the cached exchanged token is used only when that token's grant equals the grant the session was opened with (otherwise 401 and the session is dropped; a session id is never an authenticator); `Origin` is validated on Streamable HTTP against DNS rebinding; requests failing authentication have a configurable per-address limit; tested with a second user's token presenting the first user's session id. *(Superseded in part or whole by T183.)*
- [X] T165 [US7] Add the MCP resources `apps/mcp/src/resources.ts`: `asciidocollab://projects/{p}/files/{f}` as text (`text/asciidoc`) or `blob` (base64 with the stored type) within the instance upload limit, templates per granted project, subscriptions mapped to the agent event stream, and the `upload_file` tool within the same limit; the limit applies to the decoded size, and the MCP body limit is derived from it.
- [X] T166 [US7] Add the `mcp` service to `docker/docker-compose.*.yml` and `docker/Dockerfile`, the `/mcp*` route in `docker/Caddyfile`, and the `apps/mcp` CI job, with `docker/README.md` updated; apply the mcp deployment node and CI job to the architecture model in the same change. *(Superseded in part or whole by T189.)*
- [X] T167 [US7] Add the integration test `apps/mcp/tests/parity.test.ts` with the MCP SDK client: discovery from the server address alone, each tool's result and refusal identical to the agent API for the same grant, change notices on tool results, binary read and upload, a destructive tool marked as such.
- [X] T168 [US7] Extend the Guided Tour chapter `07-ai-agents.adoc` with the MCP server address and connecting an MCP assistant. *(Superseded in part or whole by T190.)*

**Checkpoint**: All user stories are independently functional. Before shipping it, run `/speckit-security-review-branch` over this phase's changes and resolve its findings.

---

## Phase 14: Polish & Cross-Cutting Concerns

**Purpose**: Tour completion, architecture model, performance, documentation and the end-of-feature gate.

- [X] T169 Complete `apps/api/data/demo-project/chapters/07-ai-agents.adoc` against FR-089's list (including the Connected agents page and the safety model), and verify the reseed on an existing install and a warning-free render and PDF export of the tour.
- [X] T170 Confirm the `llmAgentApi` diff is fully applied (each phase applied its slice), move the views from `specs/050-llm-agent-api/architecture/views-agents.c4` into `docs/architecture/views.c4`, sync and re-arrange every saved view the new elements reach per `docs/architecture/README.md`, run `make -C docs/architecture architecture-validate`, and look at every view in light and dark.
- [X] T171 [P] Add the performance tool `apps/api/tools/agent-perf.tool.ts` with a `tool:agent-perf` script measuring the read of a 1 MiB file (p95 < 300 ms), a 100-change anchored batch (p95 < 500 ms) and presence visibility (< 5 s).
- [X] T172 [P] Record the accepted limitations in `docker/README.md`: revocation reaches streams on other API replicas within 30 s; the revision journal and claims live in collab memory and are lost on restart; the residual window of one internal call before a write; and the accepted prompt-injection residual (SEC-014).
- [X] T173 Run every quickstart.md scenario on the dev stack and fix what fails.
- [X] T174 Run `/speckit-security-review-branch` over the branch and resolve its findings.
- [X] T175 Run the full gate with e2e (`pnpm gate`, through the `quality-gate` skill, Job 4 security scan included), then `/code-review` in a loop until zero findings.

---

## Phase 15: One Way to Connect (browser sign-in, Bearer tokens at `/mcp`, preconfigured programs)

**Purpose**: Assistants people use, such as Claude Code and OpenCode, send plain Bearer tokens, so the DPoP requirement
kept them out. This phase replaces DPoP, the device grant, introspection and the public agent interface with one browser
sign-in, and ships the common programs approved (contracts/oauth.md, research D2, D4, D16, D24, D25; security
constitution 2.0.0).

**Goal**: An unmodified Claude Code or OpenCode connects with the server address alone; an administrator decides which
programs may.

**Independent Test**: Quickstart scenarios 1–3 and 16–18.

### Withdraw what no assistant uses

- [X] T176 Remove the device-code grant and token introspection: `start-device-authorization.ts`, `verify-user-code.ts`, `poll-device-token.ts` and `introspect-agent-token.ts` in `packages/domain/src/use-cases/agent/`, their ports, fakes, contract suites, errors and Prisma adapters, the routes in `apps/api/src/routes/oauth/`, the tables `AgentDeviceAuthorization` and `DeviceCodeAttempt` in `packages/db/prisma/schema.prisma` (folded into `0_init`), and the closed values in `packages/primitives/src/agent/`. The rules their tests share with other flows (lockout, narrowing, audit) keep a test there.
- [X] T177 Remove DPoP: `DpopProofVerifier`, `DpopReplayCache` and `DpopNonceIssuer` with fakes, contract suites and adapters, `AgentToken.jkt`, `AgentAuthorizationCode.dpopJkt`, the `DpopProofReplay` table, the `KEY_MISMATCH` reason and the `jose` dependency. Tokens are issued as `Bearer` with the audience `MCP`; rotation, code reuse, races and lockouts keep their tests.

### Internal agent interface

- [X] T178 Answer `/agent/v1/*` and `POST /internal/agent/exchange` only with the service secret in `apps/api/src/plugins/agent-auth.ts` and `apps/api/src/routes/internal/`: `X-Agent-Internal-Secret` equal to `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET` (at least 32 characters, compared in constant time, checked before the body is read), otherwise the 404 of an unknown route; required in production. The exchange answers as contracts/oauth.md states, counts a refused token against the forwarded address, and replaces the token-exchange grant of `/oauth/token`.

### Programs

- [X] T179 [P] [US1] Add ID pages to the domain: the address rule in `packages/domain/src/value-objects/agent/client-id-page.ts`, the return-address rule in `return-address.ts` (canonical `https`, loopback `http` with its port ignored, everything else refused), what a page must say in `packages/domain/src/services/client-metadata.ts`, and the new `AgentClient` fields of data-model.md.
- [X] T180 [US1] Add the `ClientMetadataFetcher` port with a fake, and its adapter in `packages/infrastructure/src/`: HTTPS, the name resolved once, every address public, the connection pinned to the checked address, no redirect, 5 s, 64 KiB, no credential. Tests cover each refused address family, a name that resolves differently the second time, a redirect, and a slow or oversized answer.
- [X] T181 [US1] Record an unknown program when a signed-in, confirmed person asks for it on the page that `authorize` sends them to (`packages/domain/src/use-cases/agent/request-agent-client.ts`, `apps/web` `/agent-request`): one `PENDING` row per address, at most 5 per person and 100 on the instance, no fetch. Re-read an approved page older than 24 hours at `authorize`, one read at a time, and keep the stored copy when the read fails or the program changed.
- [X] T182 [US1] Add the preconfigured programs in `apps/api`: one constant with the entries of contracts/oauth.md, added at start when their `client_id` has no row in any state. Tests: a removed or suspended entry stays so after a restart, two API processes starting at once add each entry once, and no other file names a program. Update the discovery documents and the settings in `apps/api/src/config/schema-agent.ts`.
- [X] T183 [US7] Move `apps/mcp` to Bearer tokens: the challenge and `invalid_token` answers of contracts/mcp.md, the exchange with the service secret, sessions matched by token hash and grant, `404` for an unknown session once its token is shown live, and the redaction list. `apps/mcp/src/dpop.ts` and the proof memory go.
- [X] T184 [US1] Add the administration routes in `apps/api/src/routes/admin/agents.ts`: `review`, `approve` with the version shown, the fields of a listed client, pending requests first; and `GET /auth/me/agents/connect`. Each has its rate limit, an audit record where it changes something, and an `app.inject()` test.

### Web

- [X] T185 [US1] Build the **Connect an assistant** page (`apps/web/src/components/agents/connect-assistant.tsx`, exact settings per program from `apps/web/src/lib/agents/`), the client administration (`agent-clients-admin.tsx`, `add-agent-client-dialog.tsx`), and the consent page's verified or claimed name and return address. Remove the device-code page.
- [X] T186 Forward `/mcp`, `/oauth/*` and `/.well-known/oauth-*` from the development web app to the MCP server and the API (`apps/web/next.config.js`, in development only), so a real assistant can connect to `http://localhost:3000/mcp`; update `scripts/dev.sh`, `CONFIGURATION.md` and `README.md`. The production build gets no such route.

### Documents, tools and deployment

- [X] T187 [P] Bring `contracts/agent-api.md` in line with the internal interface (Bearer token and service secret), and `docs/architecture` with the removed and added parts.
- [X] T188 [P] Rebuild or remove the test agent `apps/api/tools/agent-demo.tool.ts`, and give `agent-perf.tool.ts` the service secret.
- [X] T189 [P] Deploy: the shared secret in `docker/docker-compose.prod.yml`, `docker/generate-secrets.sh` (added on a re-run, the old nonce line dropped), `scripts/dev.sh`, the e2e scripts and `.github/workflows/ci.yml`; no edge route for `/agent/v1` or `/internal` in `docker/Caddyfile`, checked with the token redaction in `scripts/ci/docker.sh`; the limits recorded in `docker/README.md`.
- [X] T190 [P] Document connecting: *AI assistants* in `CONFIGURATION.md`, and the Guided Tour chapter `07-ai-agents.adoc`, with a warning-free render.

### Verification

- [X] T191 Convert the e2e specs `apps/web/e2e/agent-*.spec.ts` to the browser sign-in and Bearer tokens: discovery from the address alone, a preconfigured program, a program that needs approval, a removed program, a token refused away from `/mcp`, and a spent refresh token.
- [ ] T192 Connect an unmodified Claude Code and OpenCode to a running stack through the browser, call a reading and a suggesting tool, keep the session past one token renewal, then revoke it (quickstart scenarios 2 and 16).
- [ ] T193 Run `/speckit-security-review-branch` over this phase, the ID-page fetch and the internal interface first, and resolve its findings.
- [X] T194 Run the full gate with e2e, including the production image job (`RUN_DOCKER=1`), then `/code-review` in a loop until zero findings.

**Checkpoint**: There is one way to connect, and the assistants on the list use it unmodified.

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: no dependencies.
- **Foundational (Phase 2)**: depends on Setup; blocks every story. T008 (schema) blocks every Prisma adapter; T027
  (`EndAgentGrant`) needs T020 and T023; T028 (quota) needs T017 and T027.
- **US1 (Phase 3)**: after Foundational. The MVP.
- **Live event streams (Phase 4)**: after US1. US2's "disabled closes the stream" scenario, the review and request
  events of US3 and US10, and US7's subscriptions need it.
- **US2 (Phase 5)**: after US1 and Phase 4.
- **US9 (Phase 6)**: after US1; the review count shows zero until US3 and US4 create items.
- **US3 (Phase 7)**: after US1 and Phase 4.
- **US10 (Phase 8)**: after US3 (suggestions that answer threads).
- **US8 (Phase 9)**: after US3 (decline-all needs suggestions).
- **US4 (Phase 10)**: after US1 and US3 (the pending action card sits in US3's review queue).
- **US5 (Phase 11)**: after US4 (sessions take claims through the claim store US4 builds).
- **US6 (Phase 12)**: after US3 and US4 (it extends `CreateProposal` and `AcceptSuggestions`, and the pending action use cases). Inside it, T145–T149 (sniffer, SVG validator, upload wiring,
  hash clearing, SVG response headers) precede T151, T154 and T155.
- **US7 (Phase 13)**: after the agent routes it wraps (US1, US3, US10, US4, US5, US6).
- **Polish (Phase 14)**: after the stories being shipped.
- **One way to connect (Phase 15)**: after Phase 14. T176 and T177 come first; T178 blocks T183; T179 blocks T180, T181 and
  T182, and those block T184; T185 needs T184; T191 to T194 come last, in that order.

### User Story Dependencies

- **US1 (P1)**: Foundational only.
- **US2 (P1)**: US1, live event streams.
- **US9 (P1)**: US1.
- **US3 (P2)**: US1, live event streams.
- **US10 (P2)**: US3.
- **US8 (P2)**: US3.
- **US4 (P2)**: US1, US3.
- **US5 (P2)**: US4.
- **US6 (P3)**: US3, US4.
- **US7 (P3)**: US1, US3, US10, US4, US5, US6.

### Within Each User Story

- Each task is executed via `/tdd`: test first (red), implementation (green), refactor.
- Entities and value objects before ports, ports before adapters, use cases before routes, routes before UI.
- Collab live use cases before their internal endpoints, endpoints before their `HttpCollaborativeContentEditor` methods.
- Story complete, with its e2e spec green, before moving to the next priority.

### Parallel Opportunities

- Setup: T002, T003, T005, T006, T007 in parallel after T001.
- Foundational: T009–T014 in parallel; then T015 → T016; T017, T018, T020, T021, T023–T026 and T029 in parallel; T019 after
  T012–T015 and T018; T022 independent.
- US1: T030 → T031, with T032 in parallel; T048 and T049 in parallel, then T050, in parallel with the OAuth use cases; T059, T062, T063 in parallel with the
  routes.
- US4's collab endpoint and property test (anchored edits) can start alongside US3; its routes and card wait for US3.
- US6's T145, T146, T149 and T150 in parallel.

---

## Parallel Example: User Story 1

```bash
# Ports and adapters for credentials:
Task: "DPoP ports, fakes and replay-cache contract suite in packages/domain/src/ports/agent/"
Task: "Credential repositories and Prisma adapters in packages/infrastructure/src/persistence/agent/"
Task: "ContentVersion and Revision value objects in packages/domain/src/value-objects/live/"
Task: "Live ports and contract suites in packages/domain/src/ports/live/"

# Web pages once the routes exist:
Task: "Account section navigation in apps/web/src/app/(dashboard)/dashboard/account/"
Task: "Device-code entry page in apps/web/src/app/device/page.tsx"
Task: "Edge routes in docker/Caddyfile"
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Complete Phase 1: Setup.
2. Complete Phase 2: Foundational.
3. Complete Phase 3: User Story 1, then Phase 4 (streams).
4. **STOP and VALIDATE**: quickstart scenarios 2–4.

### Incremental Delivery (the plan's six delivery phases)

1. Foundation: US1 + streams + US2 + US9 → read-only agents, policy, kill switches, visibility. Ship.
2. Suggestions: US3 + US10 (+ US8) → the default write path through review. Ship.
3. Direct edits and awareness: US4 + US5. Ship.
4. Files, binaries and git: US6. Ship.
5. MCP: US7. Ship.
6. Tour and polish: Phase 14.

Each delivery phase updates the Guided Tour chapter for what it ships (T079, T116, T143, T159, T168, T169).

### Parallel Team Strategy

1. Team completes Setup and Foundational together.
2. Then: developer A on US1 → US2 → US9; developer B on the live side (T048–T054, then US4 T123–T126); developer C on
   the review UI for US3 once US1's routes exist.

---

## Notes

- [P] tasks = different files, no dependencies.
- [Story] label maps a task to its user story for traceability.
- Each task = one `/tdd` invocation; never split test and implementation into separate tasks.
- Commit after each task or logical group (only after green phase).
- Stop at any checkpoint to validate the story independently.
- After ALL tasks complete: run the full quality-gate sweep (lint, typecheck, unit, integration, security scan and e2e,
  i.e. `pnpm gate`) and run `/code-review` in a loop until zero findings (Constitution §End-of-Feature Verification).
- Avoid: vague tasks, same-file conflicts, cross-story dependencies that break independence.
