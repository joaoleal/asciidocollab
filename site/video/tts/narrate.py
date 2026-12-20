"""Speaks every narration line in script.json with Kokoro and writes one WAV per step, plus durations.json.

Usage: python narrate.py <kokoro.onnx> <voices.bin> <script.json> <out-dir>

The recorder holds each step for its line's duration, and the editor places each line at the step's start,
so this runs before recording.
"""
import json
import sys
from pathlib import Path

import soundfile as sf
from kokoro_onnx import Kokoro

model, voices, script_path, out_dir = sys.argv[1:5]
script = json.loads(Path(script_path).read_text())
kokoro = Kokoro(model, voices)
durations = {}
for clip, data in script["clips"].items():
    for step in data["steps"]:
        target = Path(out_dir) / clip / f"{step['id']}.wav"
        target.parent.mkdir(parents=True, exist_ok=True)
        samples, rate = kokoro.create(step["narration"], voice=script["voice"], speed=1.0, lang=script["lang"])
        sf.write(target, samples, rate)
        durations.setdefault(clip, {})[step["id"]] = round(len(samples) / rate, 3)
        print(clip, step["id"], durations[clip][step["id"]])
(Path(out_dir) / "durations.json").write_text(json.dumps(durations, indent=2) + "\n")
