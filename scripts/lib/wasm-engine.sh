#!/usr/bin/env bash
# Keeps the Asciidoctor-PDF wasm engine (packages/asciidoc-pdf/ruby/asciidoctor-pdf.wasm) in step with
# the files it is built from. Sourced by scripts/dev.sh, scripts/ci/gate.sh, scripts/ci/wasm.sh
# and docker/build-pdf-engine.sh; expects ROOT to be set.
#
# A build records the hash of its inputs (scripts/lib/wasm-engine-inputs.mjs) in
# asciidoctor-pdf.wasm.inputs. The engine is current when that record matches the files on disk.

WASM_RUBY_DIR="$ROOT/packages/asciidoc-pdf/ruby"
WASM_ENGINE="$WASM_RUBY_DIR/asciidoctor-pdf.wasm"
WASM_ENGINE_RECORD="$WASM_ENGINE.inputs"
# The gem closure the engine bakes in, vendored by the build. The artifact generators and their tests
# read gem sources (fonts, icons, themes) from here, so it is a build output like the engine.
WASM_GEMS="$WASM_RUBY_DIR/.wasm-build/vendor/bundle/ruby/3.3.0/gems"
# build-wasm.sh compiles CRuby 3.3 to wasm, and needs a host Ruby of the same minor version.
WASM_BUILD_IMAGE="ruby:3.3-bookworm"
# rbwasm's CRuby and wasi-sdk build, the vendored gems and the rbwasm gem: about 2 GB, kept between
# builds so only the first one takes 15–25 minutes. `docker volume rm` it to start from scratch.
WASM_BUILD_CACHE_VOLUME="asciidocollab-wasm-build-cache"

# Prints the hash of the input files on disk. A server that only runs the images has no Node, so there
# it runs in the image docker/Dockerfile starts from.
wasm_engine_inputs() {
  if command -v node >/dev/null; then
    node "$ROOT/scripts/lib/wasm-engine-inputs.mjs"
  else
    local image
    image="$(sed -n 's/^FROM \(node:[^ ]*\) AS base$/\1/p' "$ROOT/docker/Dockerfile")"
    docker run --rm --volume "$ROOT:/repo:ro" "$image" node /repo/scripts/lib/wasm-engine-inputs.mjs
  fi
}

# Succeeds when the engine and its vendored gems exist and were built from the input files on disk.
wasm_engine_is_current() {
  [[ -s "$WASM_ENGINE" && -d "$WASM_GEMS" && -f "$WASM_ENGINE_RECORD" ]] \
    && [[ "$(cat "$WASM_ENGINE_RECORD")" == "$(wasm_engine_inputs)" ]]
}

# Records that the engine on disk was built from the input files on disk.
wasm_engine_record() {
  wasm_engine_inputs > "$WASM_ENGINE_RECORD"
}

# Builds the engine with build-wasm.sh inside a stock Ruby container, so the host needs only Docker,
# and records its inputs. The container works on a copy of the inputs, so nothing it does touches
# the checkout, and it may strip its own CRuby headers (which build-wasm.sh does only where that is
# safe). `docker cp` writes the engine and the vendored gems as the calling user.
wasm_engine_build_in_docker() {
  local container="asciidocollab-wasm-build-$$"
  # shellcheck disable=SC2016 # expanded by the container's shell, not this one
  local script='
    mkdir -p /cache/ruby /out
    rm -rf /cache/ruby/shims
    cp -a /src/Gemfile /src/Gemfile.lock /src/build-wasm.sh /src/shims /cache/ruby/
    export HOME=/cache/home
    export PATH="$(ruby -e "print Gem.user_dir")/bin:$PATH"
    OUTPUT_WASM=/out/asciidoctor-pdf.wasm bash /cache/ruby/build-wasm.sh'
  docker create --name "$container" \
    --volume "$WASM_RUBY_DIR:/src:ro" \
    --volume "$WASM_BUILD_CACHE_VOLUME:/cache" \
    --env WASM_STRIP_HOST_HEADERS=1 \
    "$WASM_BUILD_IMAGE" bash -euo pipefail -c "$script" >/dev/null || return 1
  local status=0
  docker start --attach "$container" \
    && docker cp "$container:/out/asciidoctor-pdf.wasm" "$WASM_ENGINE.part" \
    && rm -rf "$WASM_RUBY_DIR/.wasm-build" \
    && docker cp "$container:/cache/ruby/.wasm-build" "$WASM_RUBY_DIR/.wasm-build" \
    && mv "$WASM_ENGINE.part" "$WASM_ENGINE" \
    && wasm_engine_record \
    || status=1
  docker rm --force "$container" >/dev/null 2>&1 || true
  rm -f "$WASM_ENGINE.part"
  return "$status"
}
