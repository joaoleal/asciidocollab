---
name: quality-gate
description: "Quality gate and e2e runbook: the ten `scripts/ci/*.sh` jobs behind `pnpm gate`, the isolated Playwright e2e stack and its machine-wide lock, opt-in jobs, known coverage gaps. Use before running the gate, any single CI job, or e2e."
---

# Quality gate and e2e

## Pre-merge gate (all ten jobs must pass with zero failures)

Run the whole gate locally with one command:

```bash
pnpm gate    # = scripts/ci/gate.sh — runs all ten jobs below, stops on first failure; 2-4 together
```

`pnpm gate` uses the **isolated** e2e job (`scripts/ci/e2e-local.sh`), so it is safe to run while `scripts/dev.sh` is
up — it never clashes on the dev ports or touches the dev database. **When asked to "run all quality gates with e2e",
use `pnpm gate` (or `scripts/ci/e2e-local.sh` for the e2e job).** The individual jobs (all under `scripts/ci/`):

```bash
./scripts/ci/quality.sh             # Job 1: build · lint · types · architecture · licenses · AI tooling · audit · migration drift
./scripts/ci/unit.sh                # Job 2: unit tests + coverage, every package (needs Job 1); `unit.sh api|web|git-worker|collab|mcp|packages|timing` for one group
./scripts/ci/integration.sh         # Job 3: integration tests via Testcontainers (needs Job 1)
./scripts/ci/security.sh            # Job 4: security scan — Semgrep · zizmor · gitleaks · OSV-Scanner (High+) · knip
./scripts/ci/e2e-local.sh           # Job 5: E2E on an isolated stack (needs Jobs 2+3, requires Docker)
./scripts/ci/pdf-parity.sh          # Job 6: PDF output vs the canonical toolchain (needs poppler + the built wasm engine)
./scripts/ci/render-equivalence.sh  # Job 7: web-format preview vs the canonical toolchain (needs Docker + the built wasm engine)
./scripts/ci/wasm.sh                # Job 8: the client-side PDF wasm engine build — OPT-IN locally (RUN_WASM=1)
./scripts/ci/artifacts.sh           # Job 9: gem-derived committed artifacts (fonts · icons · rouge palette · theme descriptors · engine notices)
./scripts/ci/docker.sh              # Job 10: the production images; the stack they form starts healthy and exports a PDF — OPT-IN locally (RUN_DOCKER=1)
```

`pnpm gate` refuses to start without Docker and poppler-utils, and builds the PDF wasm engine first, in Docker, when it is
missing or its inputs changed (15-25 min the first time; `packages/asciidoc-pdf/ruby/asciidoctor-pdf.wasm` and the
vendored gems beside it; `scripts/lib/wasm-engine.sh`), so every test job runs against the current gem closure. Only jobs 8 and 10 are opt-in: `RUN_WASM=1` and `RUN_DOCKER=1`. CI runs 10
always, and 8 and 9 when `packages/asciidoc-pdf/ruby/**` or a gem-derived artifact changes. An opt-in job that did not
run is not a pass.

Job 9 is cheap (~6 s) and is **not** behind `RUN_WASM` — it needs the vendored gem *sources*, not the compiled engine,
so it runs on every gate. Its one Ruby-dependent check (`check:rouge-palette`) is reported as *
*NOT RUN** rather than passed when no `ruby` is on PATH; `ARTIFACTS_STRICT=1` (or `CI=1`) makes that a hard failure, as
it is in CI.

**Workers follow the free cores and memory** (`scripts/lib/test-workers.mjs`), measured when a suite starts: with enough
free, Jobs 2-4 run side by side, otherwise in turn. `TEST_WORKERS=<n>` sets the count by hand, `PLAYWRIGHT_WORKERS=<n>`
the e2e one (at most three otherwise). A test that puts a limit on elapsed time goes in
`scripts/ci/timing-tests.json`, which runs alone; Job 1 fails when one is missing there. CI spreads the unit groups
over three runners and the e2e suite over two (`E2E_PART=parallel|serial`, `apps/web/playwright-parts.ts`), and does not
wait for the unit tests before it starts e2e.

**Directive — "run all quality gates" / "run the quality gates" ALWAYS includes Job 4 (the security scan above).**
Lint + typecheck + tests are NOT the whole gate. Run the full sweep with `pnpm gate`, or Job 4 alone with
`./scripts/ci/security.sh` (mirrors the CI `security` job in `.github/workflows/ci.yml`). Whether Job 5 / e2e is
included follows the "with e2e" convention above.

`check-migrations.sh` behavior (part of Job 1): it needs a reachable PostgreSQL for the shadow database, so locally it *
*skips** with a notice when none is up and still exits 0; `CI=1` (or `MIGRATION_CHECK_STRICT=1`) makes an unreachable
database a hard failure. Same lenient-local / strict-CI contract as `security.sh`.

`security.sh` behavior: its four scanners are NOT npm-managed (Semgrep, zizmor → pip; gitleaks, osv-scanner → release
binaries). Locally it **skips** any not installed (prints an install hint) and still exits 0 — so `pnpm gate` scans with
whatever is present; knip always runs. `SECURITY_STRICT=1` (set by `CI=1`) makes a missing scanner a hard failure.
Reproduce CI offline: `pipx install semgrep zizmor` + the gitleaks/osv-scanner release binaries.

A test that passes only on a retry **fails** the e2e job ("flaky" in the summary, `failOnFlakyTests` in the Playwright
configs). The retries exist for their traces; find the cause instead of running again.

E2E tests are mandatory before merge — they are the only layer that catches missing route registrations and broken API
contracts.

**`scripts/ci/e2e-local.sh` (= `pnpm e2e:local`)** spins up a throwaway Postgres + Mailpit from `docker/docker-compose.e2e.yml` on distinct ports (
5433/1126/8126, API 4100, web 3100, collab-internal 4101, MCP server 4105) and tears down — it never touches your dev containers, ports,
or data, so it coexists with a running `dev.sh`. `scripts/e2e-stack-persist.sh` (also `e2e-stack-up.sh`) brings the isolated
stack **up and leaves it running** for iterating on individual specs. CI runs the same suite from its own workflow steps
(`.github/workflows/ci.yml`, job `e2e`): what one stack starts, the other has to start too.

**Only one of these may run at a time, machine-wide.** `docker/docker-compose.e2e.yml` pins `name: asciidocollab-e2e` —
one project per Docker daemon — and publishes fixed host ports, so the stack is a single shared resource no matter how
many clones or worktrees you have. All three scripts take a machine-scoped lock (
`${XDG_RUNTIME_DIR}/asciidocollab-e2e.lock`, falling back to `~/.cache/asciidocollab/`; `scripts/lib/e2e-lock.sh`) and
stamp their identity onto the containers, so:

- a second `e2e-local.sh` (from any checkout) **waits** for the first and prints a heartbeat;
- `e2e-local.sh` / `pnpm gate` **refuses immediately**, naming the holder, while a persistent stack is up — it would
  otherwise begin by `docker compose down -v`-ing the stack you are iterating against. Stop it with Ctrl-C in that
  shell, or run your specs against the stack it already provides (that is what it is for);
- a persistent script refuses while an `e2e-local` run holds the stack.

Leftovers from a crashed run are not protected: if the owning process is gone, the next run destroys the containers as
before.

Local e2e gotchas: (1) the isolated scripts offset the collab-internal port to 4101 so they coexist with a dev API on
4001; override `ASCIIDOCOLLAB_COLLAB_INTERNAL_PORT` if 4101 is also taken; (2) dev and e2e share `apps/web/.next`, so a
stale `.next` (a prior `next dev` build mixed with `next build`) can make the served HTML reference chunks that 404→500
and pages won't hydrate (e.g. the register button stays disabled) — `rm -rf apps/web/.next` before building if you hit
this; (3) never `DROP SCHEMA` on the e2e DB while the API is running (it corrupts the Prisma pool) — reset the DB before
the API starts.


## Git-sync e2e specs

Part of Job 5 like all others: the isolated stack starts the git worker (4110) and a local git remote (4120,
`scripts/lib/e2e-git.sh`), and CI and `scripts/dev.sh` start them too. Against a running dev stack:

```bash
cd apps/web && npx playwright test git- --project=chromium --no-deps
```

## Agent e2e specs

Part of Job 5 too. The isolated stack starts the MCP server on 4105 and CI on 4005, both through `scripts/lib/e2e-mcp.sh`;
`scripts/dev.sh` starts it on 4005. `agent-mcp.spec.ts` finds it through `ASCIIDOCOLLAB_MCP_PORT`, 4005 by default, so
export the port `scripts/e2e-stack-persist.sh` prints when running specs against that stack. The agent specs also call the
internal agent interface, so export that stack's `ASCIIDOCOLLAB_AGENT_INTERNAL_SECRET` too.

## Known coverage gaps

> Known pre-existing gaps (not a regression of any single feature): `apps/web`
> jest coverage sits just under the configured 90/93/90 thresholds, and
> `packages/shared` reports 0% (it is types/DTOs only). The CI step
> `pnpm --filter @asciidocollab/web test -- --coverage` is also mis-quoted — the
> stray `--` makes jest treat `--coverage` as a path; run
> `pnpm --filter @asciidocollab/web exec jest --coverage` instead.
