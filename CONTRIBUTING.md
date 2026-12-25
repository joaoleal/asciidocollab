# Contributing to AsciiDoCollab

**Pull requests are not accepted yet.** The code and its architecture still change a lot, so a pull request opened now
would probably conflict with work in progress. This page will say when that changes.

Until then, bug reports and ideas help most.

## Bugs and ideas

[Open an issue](https://github.com/asciidocollab/asciidocollab/issues/new/choose). For a bug, say what you did, what you
expected and what happened, and add a screenshot if the problem is visible. If it depends on a document, include the
smallest piece of AsciiDoc that shows it. For an idea, a screenshot or a rough sketch helps too.

Report security problems privately, as [SECURITY.md](SECURITY.md) explains.

## Running the code

The [README](README.md#try-it-on-your-computer) lists what you need and how to start everything with one script,
`./scripts/dev.sh`. It starts these processes:

| Process              | Folder            | Port                                                |
|----------------------|-------------------|-----------------------------------------------------|
| Web app              | `apps/web`        | 3000                                                |
| API                  | `apps/api`        | 4000, and 4001 for the other servers                |
| Collaboration server | `apps/collab`     | 4002, and 4003 for edits the API makes              |
| MCP server           | `apps/mcp`        | 4005, reached through `http://localhost:3000/mcp`   |
| Git worker           | `apps/git-worker` | 4010                                                |
| Local git remote     | `scripts`         | 4020, a stand-in for GitHub                         |

PostgreSQL and Mailpit, which catches the outgoing email, run in Docker. The API's documentation is at
`http://localhost:4000/documentation`.

If the collaboration server is not running, documents open read-only.

## Finding your way around

- [docs/architecture](docs/architecture/README.md) is a model of the whole system that you can browse as diagrams.
- [AGENTS.md](AGENTS.md) has the map of the folders and the code conventions. Many folders have an `AGENTS.md` of their
  own.
- `specs/` holds one folder per feature, written with [Spec Kit](https://github.com/github/spec-kit) before the code:
  `spec.md` says what the feature does and why, `plan.md` how it is built, and `tasks.md` the steps. Read the spec first
  if you want to know why something works the way it does. Older specs are not updated when the code changes later.

Dependencies between packages point inward: `packages/domain` holds the business rules and imports no framework,
`packages/infrastructure` implements its interfaces, and the apps put the two together. `pnpm architecture` checks this.

## Checking a change

Build first, because each package reads the built types of the ones it depends on:

```bash
pnpm build
pnpm typecheck
pnpm lint
pnpm --filter @asciidocollab/web test   # one package; run the ones you changed
```

The tests of the API, the collaboration server and `packages/infrastructure` start PostgreSQL in Docker.

`pnpm gate` runs the checks a change must pass, including the browser tests. It needs more tools than the app does, and
it takes a while.
