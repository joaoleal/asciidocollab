# Contract: Browser Routes (apps/api)

**Feature**: `050-llm-agent-api` | Session auth (`requireAuth`, email verified), origin check, today's error shape
`{ error: { code, message } }`. Authorization in use cases. Agent credentials are refused here (research D4).
Each write route has a configurable rate limit under `agent.browser.<route>` unless marked "no limit" with the reason.

## Project agent policy (owner)

| Route | Notes |
|---|---|
| `GET /projects/:projectId/agent-policy` | any member: `{ mode, switches…, gitConnected }` (header display, FR-027) |
| `PUT /projects/:projectId/agent-policy` | owner; `409 git_repository_required` for review-free choices without git (FR-028a); audited; notifies every member |
| `GET /projects/:projectId/agents?q=&state=&cursor=` | connected agents (owner: all; others: all, with actions only on their own, FR-079) |
| `DELETE /projects/:projectId/agents/:grantId` | owner, or the grant's user: disconnect from the project (FR-028c) |

## Account: connected agents

| Route | Notes |
|---|---|
| `GET /me/agents?q=&state=&cursor=` | grants with projects, scopes, expiry, last use, usage today, activity |
| `PATCH /me/agents/:grantId` | narrow only; `{ projects?, scopes?, paths?, expiresAt?, allowRequestsFromEditors? }` |
| `POST /me/agents/:grantId/pause` / `resume` / `revoke` | |
| `POST /me/agents/revoke-all` | |
| `GET /me/agents/:grantId/activity?cursor=` | from the audit log |
| `POST /me/agents/:grantId/decline-all` | `{ items: [{ id, kind, version }] }` exactly as listed (FR-042a, FR-040) |

## Suggestions, proposals, pending actions

| Route | Notes |
|---|---|
| `POST /projects/:projectId/suggestions` | a human suggestion (FR-047) |
| `POST /projects/:projectId/suggestions/accept` | `{ items: [{ id, updatedAt }], applyOn: "client" | "server" }` → client: `{ reservation, accepted: [...], skipped: [...] }`; server: applied via collab, `{ accepted, outdated, skipped }` (research D9) |
| `POST /projects/:projectId/suggestions/commit` | `{ reservation, applied: [id], outdated: [{ id, current }] }` |
| `POST /projects/:projectId/suggestions/reopen` | `{ ids }` after an editor undo |
| `POST /projects/:projectId/suggestions/reject` | `{ items, reason? }` |
| `GET /projects/:projectId/review-queue?agent=&file=&cursor=` | suggestions and pending actions together (FR-082) |
| `POST /projects/:projectId/pending-actions/:id/approve` | re-authorizes at run time; push also requires recent re-authentication (`401 reauth_required`) |
| `POST /projects/:projectId/pending-actions/:id/reject` | |
| `POST /auth/reauthenticate` | `{ password }` → stamps `reauthAt` on the session; rate-limited like sign-in |

The existing review routes gain: `mentions: [{ userId } | { grantId }]` on create and reply; `assigneeGrantId` on task
assignment; `GET /projects/:projectId/mention-candidates?q=` (members and connected agents, FR-093).

## Notifications

| Route | Notes |
|---|---|
| `GET /me/notifications?unread=&cursor=` | |
| `POST /me/notifications/read` | `{ ids } | { all: true }`; no limit: authenticated, cheap, single-row updates bounded by page size |

## Consent and device pages

See [oauth.md](./oauth.md): `GET /oauth/authorize`, `POST /oauth/authorize/decision`, `GET /device`,
`POST /oauth/device/verify`. The consent page's project picker uses
`GET /me/agent-consent/projects?requestId=&q=&policy=&cursor=` (FR-085).

## Instance administration

| Route | Notes |
|---|---|
| `GET` / `PATCH /admin/agents/settings` | `{ mode, clientSelfRegistration, defaults }` (FR-086) |
| `GET /admin/agents/clients?q=&state=&cursor=` | |
| `POST /admin/agents/clients` | register `{ name, redirectUris, grantTypes, confidential }` → client id (and secret once) |
| `POST /admin/agents/clients/:id/approve` / `suspend` / `remove` | |
