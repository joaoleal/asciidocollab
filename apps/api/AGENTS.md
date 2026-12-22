# API notes

Loaded when an agent reads files under `apps/api/`. The git routes follow `apps/git-worker/AGENTS.md`.

**Writing project files:** every route that creates, changes, moves or removes them does so inside `writeProjectFiles`
(`src/lib/git-write-lock.ts`), after the membership check. A bare look at the lock lets git begin before the write.

**Ids in a route path are checked once, for every route.** `requireUuidPathParameters`
(`src/plugins/uuid-path-parameters.ts`) runs first in `registerPlugins` and gives every route whose path names `:id` or
`:<something>Id` a last `preHandler` that answers 400 unless each is a UUID v4, so a handler may call `XxxId.create`
on a path id without a try. A path parameter ending in `Id` that is not a stored id goes in its `NOT_STORED_IDS`.

**Signing in — one way in.** A password is the only way to sign in; SAML 2.0 and Entra ID are planned, and
no sign-in reads `User.samlSubject` yet. Every route that signs a user in creates the session with
`startSession` (`apps/api/src/lib/start-session.ts`) and passes what the sign-in was decided on.
It stores the session and *then* reads the user again, because a password reset, a loss of administrator
rights or a removal changes the user first and ends the sessions after. Setting `request.session.userId`
anywhere else reopens that race. For the same reason a use case that changes a stored user calls
`UserRepository.saveChanges(loaded, updated)`, never `save`, which is for new users. It makes `updated` with
`user.with({ … })`, never `new User(…)`, which silently resets every optional field it does not name.

Every sign-in gets a new session id and ends the session the browser came with. A request still running on the
old one may finish, but neither its write (`PrismaSessionStore.set`) nor the cookie in its answer
(`settleSessionCookie` in `plugins/auth.ts`) counts. Never keep a right in the session that can be taken away:
`requireAdmin` and `/auth/session-status` read the stored user.

**Project cloning — membership is the commit point.** `POST /api/projects/:projectId/clone`
(`apps/api/src/routes/projects/clone.ts`, rate-limited by `project.clone.*`) copies a project any
member can reach into a new one the caller owns, via `CloneProjectUseCase`.

There is no transaction. The codebase has no unit-of-work abstraction, and a clone writes to
PostgreSQL *and* the filesystem, which no database transaction can span. Atomicity instead comes from
an ordering invariant, and **breaking that order is how you break the feature silently**:

> Every read path in the system authorizes on *membership*, not on the project row
> (`ProjectRepository.findByMemberId` → `members: { some: { userId } }`; every project-scoped use case
> gates on `projectMemberRepo.findByCompositeKey`). **A project row with no `ProjectMember` rows is
> therefore invisible and unreachable to every user, including the one who created it.**

So the clone builds everything — project row, file nodes, documents, assets, bytes, settings,
dictionary — while the project has **no members**, and writes the single owner `ProjectMember` row
**last**. That row is the commit point: it is the last write that can *fail the clone*, and nothing
written before it is visible. Any failure up to and including it runs compensating cleanup (delete the
project row, which cascades; then `ProjectFileStore.removeProject`). The membership write is itself
inside that cleanup region — a copy that fails to commit is the worst residue there is, being complete
but permanently unreachable. **The project row's own write is inside it too**, because an insert that
commits and then loses its acknowledgement leaves exactly that residue; a throw anywhere in the region
becomes a `CloneFailedError` rather than escaping, since only a returned refusal runs the cleanup.
`apps/api/tests/routes/projects/clone-invisibility.test.ts` tests the invariant in isolation, by
seeding a memberless project directly and proving nothing can see it.

The **audit entries are the one thing written after the commit point**, and deliberately: both are
best-effort and neither can strand anything, whereas recording them before it meant an abandoned copy
left a `project.cloned` entry that outlived the deleted project row (the FK is `ON DELETE SET NULL`)
and claimed a copy no user ever received.

Two deliberate differences from `DeleteProjectUseCase`, both of which look like omissions and are not:
cleanup does **not** call `YjsStateStore.deleteAllForProject`, because a clone persists no Yjs state —
each copied document gets a fresh `yjsStateId` and the collab server seeds the room from the file bytes,
exactly as it does for a newly created file; and the use case holds no `YjsStateStore` at all, which is
what makes that unreachable rather than merely unused.

**`ActiveCloneRegistry`** bounds each user to one clone in flight (`tryAcquire`/`release`, released in a
`finally`). The single `InMemoryActiveCloneRegistry` instance is built at the composition root
(`apps/api/src/di/services.ts`) and shared by every request; the route builds a fresh use case per
request but injects that shared instance. It is per API process — correct for the single-container
deployment, a known limit behind a load balancer.

