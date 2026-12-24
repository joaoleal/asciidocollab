#!/usr/bin/env bash
# Writes a short labelled placeholder video and poster for every clip the pages reference, so the
# site can be previewed before the real recordings exist. Never published: the Pages workflow
# fetches the real clips instead (fetch-media.sh).
#
#   ./scripts/placeholder-media.sh build/site/_images/video
set -euo pipefail

out="${1:?usage: placeholder-media.sh <output-dir>}"
mkdir -p "$out"

for clip in hero writing collaboration review export themes git assistants; do
  [[ -f "$out/$clip.mp4" ]] && continue
  ffmpeg -loglevel error -y -f lavfi -i "color=c=0x0a1519:s=1280x800:d=3" \
    -vf "drawtext=text='${clip} video':fontcolor=0x45c3d3:fontsize=48:x=(w-text_w)/2:y=(h-text_h)/2" \
    -c:v libx264 -pix_fmt yuv420p -movflags +faststart "$out/$clip.mp4"
  ffmpeg -loglevel error -y -i "$out/$clip.mp4" -c:v libvpx-vp9 "$out/$clip.webm"
  ffmpeg -loglevel error -y -i "$out/$clip.mp4" -frames:v 1 "$out/$clip.jpg"
done
echo "Placeholders in $out"
