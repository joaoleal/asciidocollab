#!/usr/bin/env bash
# Builds the architecture diagrams (docs/architecture) into the site, without the views of how the project
# checks and publishes itself: a reader who runs AsciiDoCollab has no use for those. The page's addresses are
# relative, so it works under any path.
#
#   ./scripts/build-architecture.sh build/site/architecture
set -euo pipefail

out="$(realpath -m "${1:?usage: build-architecture.sh <output-dir>}")"
model="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../docs/architecture" && pwd)"

# The version the model is written for is pinned there.
version="$(sed -n 's/^LIKEC4_VERSION ?= //p' "$model/Makefile")"
[[ -n "$version" ]] || { echo "No LIKEC4_VERSION in $model/Makefile" >&2; exit 1; }

copy="$(mktemp -d)"
trap 'rm -rf "$copy"' EXIT
cp -r "$model/." "$copy"
rm -rf "$copy/build" "$copy/ci.c4" "$copy/.likec4/ci.likec4.snap" "$copy/.likec4/website.likec4.snap"

npx --yes "likec4@$version" validate --max-warnings 0 "$copy"
npx --yes "likec4@$version" build "$copy" --base ./ --use-hash-history --output "$out" --title 'AsciiDoCollab architecture'
[[ -f "$out/index.html" ]] || { echo "LikeC4 wrote no page to $out" >&2; exit 1; }
