#!/usr/bin/env bash
# Keeps the Asciidoctor-PDF wasm engine (packages/asciidoc-pdf/ruby/asciidoctor-pdf.wasm) in step with
# the files it is built from. Sourced by scripts/dev.sh, scripts/ci/gate.sh, scripts/ci/wasm.sh
# and scripts/ci/docker.sh; expects ROOT to be set.
#
# A build records the hash of its inputs (scripts/lib/wasm-engine-inputs.mjs) in
# asciidoctor-pdf.wasm.inputs. The engine is current when that record matches the files on disk.

WASM_RUBY_DIR="$ROOT/packages/asciidoc-pdf/ruby"
WASM_ENGINE="$WASM_RUBY_DIR/asciidoctor-pdf.wasm"
WASM_ENGINE_RECORD="$WASM_ENGINE.inputs"
# The gem closure the engine bakes in, vendored by the build. The artifact generators and their tests
# read gem sources (fonts, icons, themes) from here, so it is a build output like the engine.
WASM_GEMS="$WASM_RUBY_DIR/.wasm-build/vendor/bundle/ruby/3.3.0/gems"

# Prints the hash of the input files on disk.
wasm_engine_inputs() { node "$ROOT/scripts/lib/wasm-engine-inputs.mjs"; }

# Succeeds when the engine exists and was built from the input files on disk.
wasm_engine_matches_inputs() {
  [[ -s "$WASM_ENGINE" && -f "$WASM_ENGINE_RECORD" ]] \
    && [[ "$(cat "$WASM_ENGINE_RECORD")" == "$(wasm_engine_inputs)" ]]
}

# As above, and the vendored gems are there too, which tests and generators read.
wasm_engine_is_current() { [[ -d "$WASM_GEMS" ]] && wasm_engine_matches_inputs; }

# Records that the engine on disk was built from the input files on disk.
wasm_engine_record() {
  wasm_engine_inputs > "$WASM_ENGINE_RECORD"
}

# Builds the engine and its vendored gems as the web image does, from the stage of docker/Dockerfile, so
# the host needs only Docker, and records what they were built from.
wasm_engine_build_in_docker() {
  local output status=0
  docker buildx version >/dev/null 2>&1 \
    || { echo "Building the PDF engine needs Docker's buildx plugin: https://docs.docker.com/build/install-buildx/" >&2; return 1; }
  output="$(mktemp -d "$WASM_RUBY_DIR/.engine-build.XXXXXX")" || return 1
  docker buildx build --file "$ROOT/docker/Dockerfile" --target pdf-engine --output "type=local,dest=$output" "$ROOT" \
    && rm -rf "$WASM_RUBY_DIR/.wasm-build" \
    && mv "$output/.wasm-build" "$WASM_RUBY_DIR/.wasm-build" \
    && mv "$output/asciidoctor-pdf.wasm" "$WASM_ENGINE" \
    && wasm_engine_record \
    || status=1
  rm -rf "$output"
  return "$status"
}
