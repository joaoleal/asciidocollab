# syntax=docker/dockerfile:1.7
# ─────────────────────────────────────────────────────────────────────────────
# Production image build for AsciiDoCollab (pnpm monorepo).
#
# Multi-stage, with one runtime image per service. The build-only stages are
# shared, so the workspace compiles once. A runtime image must not contain another
# service, the monorepo source or a compiler toolchain. Only migrate has dev
# dependencies, because it needs the Prisma CLI.
#
#   target: migrate     → one-shot job: applies the Prisma schema, then exits
#   target: api         → apps/api         (Fastify REST + internal auth server)
#   target: collab      → apps/collab      (Hocuspocus WebSocket + internal edit server)
#   target: git-worker  → apps/git-worker  (runs git/git-lfs: queued operations + internal RPC server)
#   target: mcp         → apps/mcp         (MCP server: a client of the agent interface, no database)
#   target: web         → apps/web         (Next.js standalone)
#
# Stage graph:
#   pdf-engine-build ── pdf-engine ────────────────────────────┐
#   base ─┬─ toolchain ── manifests ─┬─ deps ── build-backend ─┬─ build-web
#         │                          │                         └─ artifacts
#         │                          ├─ prod-api ────────┐
#         │                          ├─ prod-collab──────┤
#         │                          ├─ prod-git-worker──┤
#         │                          ├─ prod-mcp ────────┤
#         │                          └─ prod-db ─────────┤
#         └─ runtime ──────────────────────────────────── ┴─ api / collab / git-worker / mcp / migrate / web
#
# Build context is the repository root (compose sets `context: ..`).
# ─────────────────────────────────────────────────────────────────────────────

# ─── pdf-engine: Asciidoctor PDF compiled to WebAssembly ──────────────────────
# The web image serves it to browsers, which make the PDFs. The first build takes
# 15-25 minutes. Later builds reuse this stage until an upgrade changes one of the
# files copied here.
#
# scripts/lib/wasm-engine.sh builds this stage for development and CI. A caller that
# has the engine already passes it with `--build-context pdf-engine=<folder>`, which
# replaces the stage.
#
# build-wasm.sh needs a host Ruby of the minor version it compiles. It deletes that
# Ruby's headers, which is safe in a build stage only.
#
# Always x86-64, because the compiler it downloads (wasi-sdk 22) has no Linux ARM64
# build. The engine itself runs anywhere. An ARM64 host builds this stage in emulation.
FROM --platform=linux/amd64 ruby:3.3-bookworm@sha256:20ffbb0a184b19ac2023651efbe8e838240a49339645fe7666fade23d644ae89 AS pdf-engine-build
WORKDIR /engine
COPY packages/asciidoc-pdf/ruby/Gemfile packages/asciidoc-pdf/ruby/Gemfile.lock packages/asciidoc-pdf/ruby/build-wasm.sh ./
COPY packages/asciidoc-pdf/ruby/shims ./shims
# No cache mount for build/ and rubies/: one keeps what an interrupted build left, and
# rbwasm takes a partial download for a complete one, so every later build would fail.
RUN WASM_STRIP_HOST_HEADERS=1 bash build-wasm.sh && rm -rf build rubies

# The gems the engine contains come along because development tools read them.
FROM scratch AS pdf-engine
COPY --from=pdf-engine-build /engine/asciidoctor-pdf.wasm /asciidoctor-pdf.wasm
COPY --from=pdf-engine-build /engine/.wasm-build /.wasm-build

# Alpine is about 106 MB smaller per runtime image than Debian slim. It uses musl,
# so every native addon needs a musl build. argon2 and re2 run on it, and so does
# the Prisma client, which uses driver adapters and has no engine binary.
#
# Pinned by digest because a tag can move to different content between two builds.
# To refresh the digest:
#   docker pull node:24-alpine && docker image inspect node:24-alpine \
#     --format '{{index .RepoDigests 0}}'
FROM node:24-alpine@sha256:a0b9bf06e4e6193cf7a0f58816cc935ff8c2a908f81e6f1a95432d679c54fbfd AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
# corepack activates the pnpm version pinned in the root package.json.
RUN corepack enable
WORKDIR /app

# ─── toolchain: native-addon build tools (build-time only, never in runtime) ──
# argon2, re2 and sharp ship prebuilt binaries for common targets. Without these
# tools the install fails wherever a prebuilt binary is missing.
FROM base AS toolchain
RUN apk add --no-cache python3 make g++ pkgconfig ca-certificates openssl libc6-compat

# ─── manifests: just the package manifests, for maximum install-layer caching ─
# Shared by the dev install and by each per-service production install. A new
# workspace package needs its own COPY line here.
FROM toolchain AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json        apps/api/package.json
COPY apps/collab/package.json     apps/collab/package.json
COPY apps/git-worker/package.json apps/git-worker/package.json
COPY apps/mcp/package.json        apps/mcp/package.json
COPY apps/web/package.json        apps/web/package.json
COPY packages/asciidoc-core/package.json   packages/asciidoc-core/package.json
COPY packages/asciidoc-pdf/package.json    packages/asciidoc-pdf/package.json
COPY packages/db/package.json              packages/db/package.json
COPY packages/domain/package.json          packages/domain/package.json
COPY packages/infrastructure/package.json  packages/infrastructure/package.json
COPY packages/primitives/package.json      packages/primitives/package.json
COPY packages/shared/package.json          packages/shared/package.json
COPY packages/testing/package.json         packages/testing/package.json

# ─── deps: full workspace install (incl. dev deps — needed to compile) ────────
# Every pnpm step that installs mounts the package store as `locked`, so they take turns.
# The images build side by side, and six installs at once need more than 4 GB of memory.
FROM manifests AS deps
RUN --mount=type=cache,id=asciidocollab-pnpm-store,target=/pnpm/store,sharing=locked \
    CI=true pnpm install --frozen-lockfile

# ─── build-backend: compile the shared packages and the Node services ─────────
# `pnpm -r build` for the db package also runs `prisma generate`.
FROM deps AS build-backend
COPY . .
RUN pnpm --filter '!@asciidocollab/web' -r build

# ─── artifacts: the compiled output only (no src, no tests, no tsbuildinfo) ────
# A clean tree, so the production stages can copy build output without the source.
FROM build-backend AS artifacts
RUN set -eu; \
    for p in packages/asciidoc-core packages/asciidoc-pdf \
             packages/db packages/domain packages/infrastructure packages/primitives packages/shared \
             apps/api apps/collab apps/git-worker apps/mcp; do \
      if [ -d "/app/$p/dist" ]; then \
        mkdir -p "/artifacts/$p"; \
        cp -R "/app/$p/dist" "/artifacts/$p/dist"; \
        rm -f "/artifacts/$p/dist/tsconfig.tsbuildinfo"; \
      fi; \
    done; \
    # Runtime assets that live outside dist/.
    cp -R /app/apps/api/config  /artifacts/apps/api/config; \
    cp -R /app/apps/api/data    /artifacts/apps/api/data; \
    cp -R /app/packages/db/prisma /artifacts/packages/db/prisma; \
    cp /app/packages/db/prisma.config.ts /artifacts/packages/db/prisma.config.ts; \
    # The first-party PDF converter extensions are Ruby files in the engine gem, so no dist/
    # contains them. `pnpm deploy` flattens apps/api to the image root without the monorepo, and
    # the API does not depend on the engine package, so the API can only read them from this copy.
    # apps/api/src/lib/pdf-extensions.ts looks here first, then in the gem of a checkout.
    # That loader treats a missing directory as "no extensions ship". The build must therefore
    # fail when they are absent, or PDFs would render without the extensions a project selected.
    e=/app/packages/asciidoc-pdf/ruby/extensions/asciidocollab-pdf-extensions/lib; \
    [ -d "$e" ] || { echo "FATAL: shipped PDF extensions not found at $e." >&2; exit 1; }; \
    mkdir -p /artifacts/apps/api/pdf-extensions; \
    cp -R "$e/." /artifacts/apps/api/pdf-extensions/; \
    # The Prisma client is generated into the pnpm store, beside @prisma/client, not into
    # /app/node_modules/.prisma. Copy it to a stable path for the runtime stages. Without the
    # check, a missing client would give an image that cannot reach the database.
    d="$(find /app/node_modules/.pnpm -maxdepth 3 -type d -name .prisma | head -1)"; \
    [ -n "$d" ] || { echo "FATAL: generated Prisma client not found — did 'prisma generate' run?" >&2; exit 1; }; \
    mkdir -p /artifacts/.prisma; \
    cp -R "$d/." /artifacts/.prisma/

# ─── build-web: Next.js production build (standalone output) ──────────────────
# NEXT_PUBLIC_* is inlined into the browser bundle at build time, so these are
# build args. Never pass a secret here: build args can be read from the image
# history, and these values reach every browser.
FROM build-backend AS build-web
# `same-origin` makes the browser use the address of the page it has open, so one
# image works for any domain. The api and collab decide which domain they accept.
ARG NEXT_PUBLIC_API_URL=same-origin
ARG NEXT_PUBLIC_COLLAB_URL=same-origin
ARG NEXT_PUBLIC_PREVIEW_DEBOUNCE_MS=1500
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_COLLAB_URL=$NEXT_PUBLIC_COLLAB_URL \
    NEXT_PUBLIC_PREVIEW_DEBOUNCE_MS=$NEXT_PUBLIC_PREVIEW_DEBOUNCE_MS \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production
COPY --from=pdf-engine /asciidoctor-pdf.wasm packages/asciidoc-pdf/ruby/asciidoctor-pdf.wasm
# The prebuild only warns when an engine is missing, so that development works without
# it. An image without one would start and pass its health check, so the build fails.
RUN set -eu; \
    pnpm --filter @asciidocollab/web build; \
    for engine in asciidoctor-pdf/asciidoctor-pdf.wasm harper/harper_wasm_bg.wasm; do \
      [ -s "apps/web/public/vendor/$engine" ] || { echo "FATAL: the web build has no $engine." >&2; exit 1; }; \
    done

# ─── Production dependency trees, one per service ─────────────────────────────
# Each is an install filtered to one service and its workspace dependencies, without
# dev dependencies except in prod-db. `deploy` with the hoisted linker then writes a
# flat, self-contained node_modules without links into .pnpm.
#
# The deploys set `inject-workspace-packages` because without it pnpm only offers
# `--legacy`, which ignores pnpm-lock.yaml and installs the newest version every
# range allows: the image would run versions that no test or security scan has seen.
#
# `rm -rf` removes about 145 MB that a running service never loads. pnpm installs
# @prisma/client's optional peers `prisma` (the CLI) and `typescript`, and the CLI
# brings @prisma/studio-core, effect and pglite. re2's vendored C++ sources and
# object files are only needed to compile it, but the licenses of RE2 and Abseil,
# which are linked into re2, exist only there and stay.
FROM manifests AS prod-api
RUN --mount=type=cache,id=asciidocollab-pnpm-store,target=/pnpm/store,sharing=locked \
    CI=true pnpm install --frozen-lockfile --prod --filter "@asciidocollab/api..."
COPY --from=artifacts /artifacts/ ./
RUN --mount=type=cache,id=asciidocollab-pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm --filter @asciidocollab/api --prod --config.inject-workspace-packages=true --node-linker=hoisted deploy /prod/api \
 && rm -rf /prod/api/node_modules/prisma \
           /prod/api/node_modules/typescript \
           /prod/api/node_modules/@prisma/studio-core \
           /prod/api/node_modules/effect \
           /prod/api/node_modules/@electric-sql \
           /prod/api/node_modules/re2/build/Release/obj.target \
 && find /prod/api/node_modules/re2/vendor -type f ! -name LICENSE -delete

FROM manifests AS prod-collab
RUN --mount=type=cache,id=asciidocollab-pnpm-store,target=/pnpm/store,sharing=locked \
    CI=true pnpm install --frozen-lockfile --prod --filter "@asciidocollab/collab..."
COPY --from=artifacts /artifacts/ ./
RUN --mount=type=cache,id=asciidocollab-pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm --filter @asciidocollab/collab --prod --config.inject-workspace-packages=true --node-linker=hoisted deploy /prod/collab \
 && rm -rf /prod/collab/node_modules/prisma \
           /prod/collab/node_modules/typescript \
           /prod/collab/node_modules/@prisma/studio-core \
           /prod/collab/node_modules/effect \
           /prod/collab/node_modules/@electric-sql \
           /prod/collab/node_modules/re2/build/Release/obj.target \
 && find /prod/collab/node_modules/re2/vendor -type f ! -name LICENSE -delete

FROM manifests AS prod-git-worker
RUN --mount=type=cache,id=asciidocollab-pnpm-store,target=/pnpm/store,sharing=locked \
    CI=true pnpm install --frozen-lockfile --prod --filter "@asciidocollab/git-worker..."
COPY --from=artifacts /artifacts/ ./
RUN --mount=type=cache,id=asciidocollab-pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm --filter @asciidocollab/git-worker --prod --config.inject-workspace-packages=true --node-linker=hoisted deploy /prod/git-worker \
 && rm -rf /prod/git-worker/node_modules/prisma \
           /prod/git-worker/node_modules/typescript \
           /prod/git-worker/node_modules/@prisma/studio-core \
           /prod/git-worker/node_modules/effect \
           /prod/git-worker/node_modules/@electric-sql \
           /prod/git-worker/node_modules/re2/build/Release/obj.target \
 && find /prod/git-worker/node_modules/re2/vendor -type f ! -name LICENSE -delete

# The MCP server depends on `shared` only: no Prisma client, nothing to remove.
FROM manifests AS prod-mcp
RUN --mount=type=cache,id=asciidocollab-pnpm-store,target=/pnpm/store,sharing=locked \
    CI=true pnpm install --frozen-lockfile --prod --filter "@asciidocollab/mcp..."
COPY --from=artifacts /artifacts/ ./
RUN --mount=type=cache,id=asciidocollab-pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm --filter @asciidocollab/mcp --prod --config.inject-workspace-packages=true --node-linker=hoisted deploy /prod/mcp

# The migrate job runs the Prisma CLI, a dev dependency of the db package, so this
# install keeps the dev dependencies.
FROM manifests AS prod-db
RUN --mount=type=cache,id=asciidocollab-pnpm-store,target=/pnpm/store,sharing=locked \
    CI=true pnpm install --frozen-lockfile --filter "@asciidocollab/db..."
COPY --from=artifacts /artifacts/ ./
RUN --mount=type=cache,id=asciidocollab-pnpm-store,target=/pnpm/store,sharing=locked \
    pnpm --filter @asciidocollab/db --config.inject-workspace-packages=true --node-linker=hoisted deploy /prod/db

# ─── Runtime base: no toolchain, non-root ─────────────────────────────────────
FROM base AS runtime
ENV NODE_ENV=production
# openssl for Prisma's schema engine; ca-certificates for outbound TLS
# (SMTP, breach checks).
# tini runs as PID 1: it forwards signals to Node and reaps zombie processes.
RUN apk add --no-cache openssl ca-certificates tini libc6-compat
# Our own license, and the notices of the packages that have no license file. The
# others keep theirs in node_modules.
COPY LICENSE docker/THIRD-PARTY-NOTICES.txt /app/
# Non-root by default, so a stage without a USER line of its own is not a root
# container. A stage that needs root must switch to it and back to `node`.
USER node
ENTRYPOINT ["tini", "--"]

# ─── api ──────────────────────────────────────────────────────────────────────
FROM runtime AS api
WORKDIR /app
COPY --from=prod-api  --chown=node:node /prod/api ./
COPY --from=artifacts --chown=node:node /artifacts/.prisma ./node_modules/.prisma
# Docker gives a new named volume the ownership of the image's mount point.
# Without this directory the volume belongs to root and the api cannot write to
# it. Creating it needs root.
USER root
RUN mkdir -p /data/storage && chown -R node:node /data
USER node
EXPOSE 4000 4001
CMD ["node", "dist/index.js"]

# ─── collab ───────────────────────────────────────────────────────────────────
FROM runtime AS collab
WORKDIR /app
COPY --from=prod-collab --chown=node:node /prod/collab ./
COPY --from=artifacts   --chown=node:node /artifacts/.prisma ./node_modules/.prisma
# Same path and owner as in the api image: both mount the same volume here.
USER root
RUN mkdir -p /data/storage && chown -R node:node /data
USER node
EXPOSE 4002 4003
CMD ["node", "dist/index.js"]

# ─── git-worker (git CLI runner) ──────────────────────────────────────────────
# The only image with `git` and `git-lfs`, because no other service may run them. Install them here
# and not in the shared `runtime` base.
FROM runtime AS git-worker
WORKDIR /app
USER root
RUN apk add --no-cache git git-lfs
COPY --from=prod-git-worker --chown=node:node /prod/git-worker ./
COPY --from=artifacts       --chown=node:node /artifacts/.prisma ./node_modules/.prisma
# /data/storage is the volume the api and collab mount: a job works on the same project files.
# /data/git belongs to the worker: conflicts waiting for a decision, and scratch clones. Scratch space
# must allow executing files, because git runs the credential helper the worker writes there, and it
# must hold a whole repository, so it is a volume and not a tmpfs.
RUN mkdir -p /data/storage /data/git/conflicts /data/git/tmp && chown -R node:node /data
ENV ASCIIDOCOLLAB_GIT_CONFLICT_STORE_ROOT=/data/git/conflicts TMPDIR=/data/git/tmp
USER node
EXPOSE 4010
CMD ["node", "dist/index.js"]

# ─── mcp (MCP server) ─────────────────────────────────────────────────────────
# No storage and no database: the tokens it exchanges live in memory.
FROM runtime AS mcp
WORKDIR /app
COPY --from=prod-mcp --chown=node:node /prod/mcp ./
USER node
EXPOSE 4005
CMD ["node", "dist/index.js"]

# ─── migrate: applies the schema to Postgres, then exits ──────────────────────
FROM runtime AS migrate
WORKDIR /app
COPY --from=prod-db   --chown=node:node /prod/db ./
COPY --from=artifacts --chown=node:node /artifacts/.prisma ./node_modules/.prisma
USER node
# `migrate deploy` applies only the committed migrations in prisma/migrations/ and
# skips those already applied. Do not use `db push`: it computes its own schema
# diff and can drop a column.
#
# A database first created with `db push` needs a one-time baseline: see
# "Upgrading" in docker/README.md.
CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

# ─── web (Next.js standalone) ─────────────────────────────────────────────────
FROM runtime AS web
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
# The standalone bundle has its own node_modules and server.js, but not the static
# files and public/.
COPY --from=build-web --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build-web --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build-web --chown=node:node /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
