#!/usr/bin/env bash
# Downloads the site's videos and posters from the `site-media` GitHub release. They live there,
# not in git, so re-recording a clip never grows the repository.
#
#   ./scripts/fetch-media.sh build/site/_images/video
#
# Needs the GitHub CLI; in Actions, GH_TOKEN is enough.
set -euo pipefail

out="${1:?usage: fetch-media.sh <output-dir>}"
mkdir -p "$out"
gh release download site-media \
  --repo "${GITHUB_REPOSITORY:-asciidocollab/asciidocollab}" \
  --dir "$out" --pattern '*.mp4' --pattern '*.webm' --pattern '*.jpg' --clobber
echo "Media in $out:"
ls -l "$out"
