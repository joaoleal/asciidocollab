"""Speaks every narration line in script.json with Kokoro and writes one WAV per step, plus durations.json.

Usage: python narrate.py <kokoro.onnx> <voices.bin> <script.json> <out-dir>

The recorder holds each step for its line's duration, and the editor places each line at the step's start,
so this runs before recording.
"""
import json
import re
import sys
from pathlib import Path

import soundfile as sf
from kokoro_onnx import Kokoro

model, voices, script_path, out_dir = sys.argv[1:5]
script = json.loads(Path(script_path).read_text())
kokoro = Kokoro(model, voices)


def phonemes_of(text):
    """The line's phonemes, with the names in the script's `pronunciations` said its way: the English
    rules misread Portuguese names. `read` is a pattern for what those rules make of the name."""
    phonemes = kokoro.tokenizer.phonemize(text, script["lang"])
    for name in script["pronunciations"]:
        if name["name"] not in text:
            continue
        phonemes, replaced = re.subn(name["read"], name["say"], phonemes)
        if replaced != text.count(name["name"]):
            raise SystemExit(f"{name['name']} is not read as {name['read']} in: {phonemes}")
    return phonemes


durations = {}
for clip, data in script["clips"].items():
    for step in data["steps"]:
        target = Path(out_dir) / clip / f"{step['id']}.wav"
        target.parent.mkdir(parents=True, exist_ok=True)
        samples, rate = kokoro.create(phonemes_of(step["narration"]), voice=script["voice"], speed=1.0, lang=script["lang"], is_phonemes=True)
        sf.write(target, samples, rate)
        durations.setdefault(clip, {})[step["id"]] = round(len(samples) / rate, 3)
        print(clip, step["id"], durations[clip][step["id"]])
(Path(out_dir) / "durations.json").write_text(json.dumps(durations, indent=2) + "\n")
