# AsciiDoCollab

A browser-based collaborative AsciiDoc editor: real-time multi-user editing, project and file management, git sync,
live HTML preview, in-browser PDF. Targets self-hosted and SaaS. The production stack (Postgres, api, collab, web, a
Caddy edge with automatic HTTPS and internal mTLS) lives in `docker/`; `docker/README.md` records its hardening and the
limitations accepted deliberately.

## Hard rules

These hold in every package.

- **Agent guidance goes in `AGENTS.md`**, at the root or in the directory it concerns. This project never has a
  `CLAUDE.md`.
- **Commit freely; ask before every `git push` or `git merge`.**
- **A pull request shows each visible change.** A change to UI, preview, PDF or motion gets a screenshot (an MP4 for
  motion), before and after; a change with no visible effect needs none. Attach with `gh pr create|edit --attach
  <file>`; a `![alt](./file.png)` in the body file is rewritten to point at the upload.
- **Fix lint at its root cause.** Inline `eslint-disable` comments are banned.
- **Type with annotations, not assertions.** `assertionStyle: 'never'` bans `as X`: use a typed variable or restructure
  the types.
- **Import the API base URL as `API_BASE_URL` from `@/lib/api/base-url`.** It is isomorphic: `INTERNAL_API_URL`
  (runtime, server) wins over `NEXT_PUBLIC_API_URL` (build-time, browser), so server rendering reaches the API directly
  instead of hairpinning through the proxy. A local `process.env` copy silently loses that. `@/lib/api/file-content` and
  `@/lib/api/file-tree` re-export it for existing call sites. The production image is built with `same-origin`, which the
  browser resolves to the address of the open page (`public-origin.ts`): never build an address into the image.
- **Describe the behaviour, never a spec ID**, in code, comments and test names (`describe`/`it`/`test` strings).
  Spec-local IDs recur across specs, so outside `specs/<feature>/` they mean nothing; reword the sentence if an ID was
  integral. The families: `FR-###`, `NFR-###`, `US#`, `SC-###`, `T###` (`[T042]`, `T-042`), `R##`, `INV-#`, `SEC#`,
  `CFG#`, and combos or ranges like `(US8/FR-020)`, `FR-064-065`. Look-alikes stay: `SHA-256`, `UTF-8`, `AES-256`,
  `CM6`, `Constitution VIII` and feature references, Markdown/AsciiDoc markup (`- [ ]`, `Term;;`), table cells.
- **Changing `docs/architecture` means following *Rules for the diagrams*** in `docs/architecture/README.md`. A change
  to an app, package, port, adapter, container or CI job updates the model in the same change.
- **Check for an existing test file at an adjacent path before creating one.**
- **In `apps/web` the extension picks the Jest environment:** `.test.ts` runs in Node, `.test.tsx` in jsdom. The
  `@jest-environment` docblock pragma is a Jest pragma, not a JSDoc tag, and belongs only in a `.ts` test that needs a
  non-default environment.
- **Log with `request.log`** in route handlers and a module-level `pino()` instance elsewhere; production code has no
  `console.*`. Every log field that can carry a password or token goes in the logger's `redact` array.
- **Run the test suite of every package touched** (table below); a failing test gets root-caused, not skipped. A green
  typecheck is not a passing suite.

## Map

```
apps/web          Next.js 16 App Router; CodeMirror 6 + Yjs; Asciidoctor.js preview in a worker → apps/web/AGENTS.md
apps/api          Fastify; password sign-in with server-side sessions; Nodemailer         → apps/api/AGENTS.md
apps/collab       Hocuspocus 4 collaboration server, native ESM                          → apps/collab/AGENTS.md
apps/git-worker   the only process that runs git/git-lfs or calls GitHub, GitLab or Bitbucket → apps/git-worker/AGENTS.md
apps/mcp          MCP server for LLM agents; only an HTTP client of /agent/v1, imports `shared` only → apps/mcp/AGENTS.md
packages/domain           entities, value objects, ports, use cases; zero external deps
packages/infrastructure   PostgreSQL via Prisma, filesystem stores, adapters implementing domain ports
packages/shared           browser-safe wire DTOs, zod schemas, wire constants
packages/primitives       closed value sets several rings share; zero deps, no behaviour
packages/asciidoc-core    zero-dep AsciiDoc structural engine; the innermost ring
packages/asciidoc-pdf     browser-only PDF engine: Asciidoctor-PDF on ruby.wasm in a Web Worker
packages/db               Prisma schema + committed migrations
packages/testing          Testcontainers helper, factories
docker/                   every compose file (dev, e2e, prod), Dockerfile, Caddyfile, README.md
docs/architecture/        LikeC4 model of the system, its packages, deployment and CI → docs/architecture/README.md
specs/<NNN>-<feature>/    speckit artifacts; on a feature branch the active plan is specs/<branch>/plan.md
```

TypeScript 6, pnpm workspaces. A directory's `AGENTS.md` loads when you read a file under it. Git-sync code outside
`apps/git-worker` holds a pointer file to `apps/git-worker/AGENTS.md`.

## AI tooling

Skills, Spec Kit commands and templates serve both Claude Code and OpenCode, and most are **generated** by
`scripts/ai/sync.sh` from the pins in `scripts/ai/versions.env`. Put a change in its **authored** place, then run the
script:

- a skill of our own → `.agents/skills/<name>/` (the script links it into `.claude/skills/`, where Claude Code finds it);
- a Spec Kit template → `.specify/templates/overrides/`, which Spec Kit reads first;
- a constitution → `.specify/memory/`.

Third-party skills are never committed: `skills-lock.json` pins them, `.gitignore` names them, and the script installs
the missing ones (`--skills` reinstalls all). Run it once in a fresh clone or worktree. Adding one means a lock entry
plus its two `.gitignore` lines.

The rest of `.claude/skills/speckit-*`, `.opencode/commands/` and `.specify/` is regenerated on every upgrade, and
`scripts/ci/ai-tooling.mjs` fails gate Job 1 when it differs from what the script wrote. Upgrade by changing a pin and
running the script; it is the only safe caller of `specify … --force`, which overwrites customizations.

## Database schema: push in dev, migrations in prod

Development and e2e apply the schema with `prisma db push` (throwaway databases, no migration produced). Production
runs `prisma migrate deploy`, which applies only the committed SQL in `packages/db/prisma/migrations/`. So **a
`schema.prisma` change without a migration passes every test and never reaches production.**
`scripts/ci/check-migrations.sh` fails the gate on that drift. After every schema change:

```bash
cd packages/db && pnpm exec prisma migrate dev --name <describe-the-change>
```

**Until version 1 ships there is one migration, `0_init`.** Fold the generated SQL into
`packages/db/prisma/migrations/0_init/migration.sql` and delete the new directory.

## Commands

Scripts are in the root `package.json`. Two need context: `pnpm typecheck` covers src and tests but needs `pnpm build`
first, because each package resolves its workspace deps through their built `dist/*.d.ts`; `pnpm knip` is a non-gating
report.

## Tests

| Package touched                                                    | Command to run                                     |
|--------------------------------------------------------------------|----------------------------------------------------|
| `apps/web/src/` or `apps/web/tests/`                               | `pnpm --filter @asciidocollab/web test`            |
| `apps/api/src/` or `apps/api/tests/`                               | `pnpm --filter @asciidocollab/api test`            |
| `packages/domain/src/` or `packages/domain/tests/`                 | `cd packages/domain && npx jest`                   |
| `packages/infrastructure/src/` or `packages/infrastructure/tests/` | `pnpm --filter @asciidocollab/infrastructure test` |
| `apps/collab/src/` or `apps/collab/tests/`                         | `pnpm --filter @asciidocollab/collab test`         |
| `apps/git-worker/src/` or `apps/git-worker/tests/`                 | `pnpm --filter @asciidocollab/git-worker test`     |
| `apps/mcp/src/` or `apps/mcp/tests/`                               | `pnpm --filter @asciidocollab/mcp test`            |
| `packages/asciidoc-pdf/`                                           | `pnpm --filter @asciidocollab/asciidoc-pdf test`   |
| `apps/web/e2e/`                                                    | E2E suite: see the `quality-gate` skill            |

`packages/asciidoc-pdf` also: `pnpm --filter @asciidocollab/asciidoc-pdf test:engine`, which needs the built wasm engine.

Run Jest per package as above; from the repo root without `--filter` it picks up every workspace config and produces
misleading results. `apps/web` also: `npx tsc -p apps/web/tsconfig.json --noEmit` (matches CI) and
`pnpm --filter @asciidocollab/web lint` (`next lint` is gone in Next.js 16; CI runs `npx eslint .` from the root).

### Test style

- **No test is ever skipped** (lint-enforced: `.skip`, `.fixme`, `.todo`, `.only`). A test prepares what it needs, or
  the stack and gate scripts do; when something is still missing it fails. A tool that checks nothing is not a test: in
  `apps/web` it is a `*.tool.ts` with a `tool:*` script (`playwright.tools.config.ts`).
- **Domain use cases:** in-memory fakes, never mocks. Fakes are hand-written, live next to their port's tests as
  `packages/domain/tests/ports/<area>/in-memory-*.ts`, are backed by a `Map<string, Entity>` keyed by the ID's `.value`,
  and `save()` upserts.
- **Infrastructure adapters:** integration tests against a real DB and filesystem via Testcontainers.
- **E2E:** Playwright.

#### API route tests — every route needs an `app.inject()` test

Every `app.get/post/patch/delete()` registration in `apps/api/src/routes/` MUST have a corresponding test in
`apps/api/tests/routes/` that makes real HTTP calls via `app.inject()`. The test must cover:

1. **Happy path** — correct status code and response shape
2. **Auth/permission errors** — 403 when caller is not a member
3. **Not-found errors** — 404 when the resource does not exist

Pattern (from `apps/api/tests/routes/events.test.ts`). Decorate through `decorateApp` from `tests/helpers/decorate-app`:
it accepts a partial stub but rejects a member the port does not declare, which `app.decorate(…, … as never)` would hide.

```typescript
jest.mock('../../src/plugins/require-auth', () => ({
  requireAuth: jest.fn((_request: unknown, _reply: unknown, done: () => void) => done()),
  getAuthenticatedUserId: jest.fn(() => '550e8400-e29b-41d4-a716-446655440001'),
}));

async function buildTestServer() {
  const app = Fastify();
  decorateApp(app, 'repos', {
    projectMembers: { findByCompositeKey: jest.fn().mockResolvedValue({ role: { value: 'editor' } }) },
  });
  await app.register(myRoute);
  await app.ready();
  return app;
}

it('returns 200 for member', async () => {
  const app = await buildTestServer();
  const response = await app.inject({ method: 'GET', url: '/projects/550e8400-e29b-41d4-a716-446655440002/...' });
  expect(response.statusCode).toBe(200);
  await app.close();
});
```

**UUID invariant:** Test UUIDs must be valid UUID v4 — third group starts with `4`, fourth group starts with `[89ab]`.
Example: `550e8400-e29b-41d4-a716-446655440001`. Invalid UUIDs cause `Uuid.create()` to throw `ValidationError` → 500,
masking the real assertion.

#### Frontend component tests — fetch coverage rule

Any component that calls `fetch` MUST cover all three error paths:

| Case                     | Mock setup                        | What to assert                                         |
|--------------------------|-----------------------------------|--------------------------------------------------------|
| Success                  | `{ ok: true, json: () => data }`  | Data renders                                           |
| HTTP error (404, 500, …) | `{ ok: false, status: 404 }`      | Error state visible; UI is **not** stuck on "Loading…" |
| Network failure          | `mockRejectedValue(new Error(…))` | Error state visible; UI is **not** stuck on "Loading…" |

`response.ok === false` and a thrown exception are distinct code paths. Tests that only mock `ok: true` leave the `else`
branch of `if (response.ok)` uncovered.

## Pre-merge gate

**Load the `quality-gate` skill before running any gate or e2e job.** Its red lines:

- `pnpm gate` runs all ten jobs on an **isolated** e2e stack, so it is safe while `scripts/dev.sh` is up.
- "Run the quality gates" always includes Job 4, the security scan (`./scripts/ci/security.sh`); lint, typecheck and
  tests alone are not the gate. Whether e2e is included follows the "with e2e" wording.
- A job not run locally (`RUN_WASM`/`RUN_DOCKER` unset) is **not a pass**: CI runs it.
- One e2e stack per machine: the scripts hold a lock, and a second run waits or refuses.
- E2E passes before every merge.

## Architecture

### Clean Architecture — strict dependency rule

Dependencies flow strictly inward: `domain` ← `infrastructure` ← `apps/*`.

- `packages/domain` has **zero external dependencies** — no Prisma, no Fastify, no filesystem imports.
- `packages/infrastructure` implements domain interfaces; domain never imports infrastructure.
- Cross-boundary communication uses DTOs from `packages/shared`.
- `packages/asciidoc-core` is the innermost ring: zero dependencies, pure AsciiDoc policy, no I/O. It exists so the
  server and the browser apply identical document semantics, so **any** layer may depend inward on it — `shared`
  included.
- `packages/shared` is a **boundary-contracts** package (wire DTOs, zod schemas, wire constants), not a kernel of
  primitives. It must stay **browser-safe**: `apps/web` depends on it, so it may never import `domain`, or every web
  consumer is forced to depend on server business rules it does not need. That is a component-cohesion rule, not the
  dependency rule — when a value is owned by the domain and also needed at the wire (e.g. `REVIEW_BODY_MAX_LEN`), shared
  MIRRORS it and `apps/api/tests/architecture/layer-mirror-parity.test.ts` holds the two together. A layer that may read
  the domain directly (api, collab, infrastructure) should read the domain, not the mirror.
- Dependency injection wires concrete implementations to domain interfaces at startup in `apps/`.
- Architectural boundaries are enforced by `scripts/ci/architecture-guard.mjs` in CI (gate Job 1). It checks BARE
  workspace specifiers as well as relative ones — the previous tool, fresh-onion, skipped bare specifiers and so
  inspected nothing in this repo.

### Errors

- Domain and application layers throw only typed `DomainError` subclasses (`ProjectNotFoundError`,
  `PermissionDeniedError`, …), never raw strings or a generic `Error`.
- Use cases return `Result<T, DomainError>` (a discriminated union); control flow never rides on exceptions.
- Value objects throw `ValidationError extends DomainError` on bad input: a programmer error, not control flow.
- Infrastructure adapters catch external errors at the adapter boundary and map them to domain errors.
- Fastify's error handler maps domain errors to HTTP status codes and structured JSON.

## Code conventions

- **Value objects:** `static create()` factory, `private constructor`; `create()` validates and throws `ValidationError`;
  a `.value` getter for the wrapped primitive; `.equals(other: unknown): boolean` via `instanceof`. UUID IDs extend the
  `Uuid` base class, whose `equals()` compares constructors, so `UserId` never equals an `AuditLogId` with the same UUID.
- **Timestamps:** the `Timestamps` value object holds `createdAt`/`updatedAt` as private `Date`s and returns defensive
  copies; entity getters delegate to it.
- **Entities:** validate invariants in the constructor (throw `Error` for programmer errors, not a `Result`); take one
  `Timestamps` parameter defaulting to `new Timestamps()`; expose `.createdAt` and `.updatedAt`.
- **Use cases:** `execute()` returns `Promise<Result<T, DomainError>>`; the acting user is `actorId` and every ID param
  ends in `Id`; permission checks use `role.value !== 'administrator'`; every state-changing operation writes an
  `AuditLog` entry; repositories arrive through the constructor (no DI framework).
- **Environment variables:** `ASCIIDOCOLLAB_CATEGORY_VARIABLE` (e.g. `ASCIIDOCOLLAB_DATABASE_URL`).

### JSDoc

Every public class, interface, type alias, exported function and public method has JSDoc, in every layer
(infrastructure included). Private helpers with obvious behaviour need none; give one to a helper with non-obvious side
effects or safety invariants.

- A one-line purpose, a second sentence for the *why* when it is non-obvious, an empty line, then the tags.
- Tags in order: `@param` (argument order), `@returns`, `@throws`. Public methods always carry `@returns` and `@throws`;
  only a plain `void` method omits `@returns`.
- `@param name - Description.`: dash separator, no type annotation.
- Every constructor parameter is documented (`jsdoc/require-param` runs with `checkConstructors: true`); prefer an
  inline `/** doc */` on a `public readonly` parameter.
- Entities list their constructor-enforced invariants under `@invariant`.
- Code references in backticks; sentences end with periods.
- **A description must say something the name does not.** The linter strips the symbol name and the words
  `interface type class hook function method handler component helper utility service manager object result`;
  nothing left is a lint error. `/** Result interface for useBar hook. */` fails;
  `/** Exposes the current bar state and its setters. */` passes. `@param reply - The reply object.` fails;
  `@param reply - Fastify reply used to send the error response.` passes.

## Key Architectural Decisions

Each line is a non-negotiable rule; the arrow names the file that explains it.

- **Git sync**: only `apps/git-worker` shells out to `git`/`git-lfs` or calls a provider; credentials reach git only
  via `GIT_ASKPASS`, never a URL, argument, config or log; at most one active `GitOperation` per project (lease row,
  never a row lock or advisory lock); pull and branch switch are always revertible and nothing may reset or clean the
  working tree; providers are strategy objects, never a `switch` on the name; a Data Center git call must carry the
  egress guard's pin config. → `apps/git-worker/AGENTS.md`
- **Files and paths**: write a project file only inside `FileNodeRepository.whileInPlace`, or a `stage(path)` callback,
  with the path given there. It holds the node's row, so no rename, move or deletion runs meanwhile, in any process; a
  path looked up before may be stale. Only touch the disk in it: a query could wait for that very row. A read that
  decides what is written goes in it too. New files and folders go through `addToFolder`, which holds the folder;
  `relocate` moves the files inside the transaction that holds the rows of all nodes it moves, and `deleteWithFiles`
  sets the files aside in its own (`.collab/deleted`, unseen by users and git). What a process that died leaves there,
  the API puts back or removes when it starts. Git's own changes are kept apart by `ProjectContentWrites` instead. →
  `packages/infrastructure/src/persistence/file-tree/file-in-place.ts`
- **Collaboration**: document rooms `<projectId>/<yjsStateId>` and read-only presence rooms `presence/<projectId>`;
  API→collab edits go through `POST /internal/collab/apply-edits` (Yjs source of truth), never a file-store write under
  an open room; collab jest specs use `jest.unstable_mockModule`, not `jest.mock`. → `apps/collab/AGENTS.md`
- **UI**: build from `apps/web/src/components/ui`; ESLint refuses hand-made buttons, selects and dialogs. A
  destructive action stays disabled until its user sees the complete, current list of what it destroys, and the server
  refuses if reality differs. → `apps/web/src/components/AGENTS.md`
- **Web editor, preview, file tree**: typing is saved through the shared document alone; preview colors come from design
  tokens only; web never imports `@asciidocollab/domain`; drag-and-drop guards `instanceof Element`, not `HTMLElement`.
  → `apps/web/AGENTS.md`
- **E2E specs**: every spec shares one account, so a spec touching editor preferences seeds, restores, and is listed
  in `PREFERENCE_SPECS`. → `apps/web/e2e/AGENTS.md`
- **Project cloning**: the owner `ProjectMember` row is written LAST (the commit point); everything before it is
  invisible and is cleaned up on failure. → `apps/api/AGENTS.md`

**Project creation invariant:** Creating a project always runs a single DB transaction: insert Project (
rootFolderId=null) → insert root FileNode → update Project.rootFolderId. Every project always has a root folder.

**RBAC:** Roles (viewer/editor/administrator) are assigned per project via `ProjectMember`. Global admins are a separate
flag on `User`. Role checks happen in use cases, not in route handlers.

**Actor validation:** Use cases that require the actor to exist as a registered user delegate that check to the API
layer (e.g. session middleware), not to the domain use case itself.

