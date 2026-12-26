"""Align Idrees Abkar's Surah 33 locally with stable-ts/faster-whisper.

MP3Quran's v4 word-timing API has no accepted alignment for recitation 12,
surah 33 against the current CDN recording, so generate it here and write the
result to scripts/idrees-33-timings.json for import-idrees-timings.mjs.
Run with uv:
  uv run --python 3.12 --with stable-ts --with faster-whisper \
    python scripts/align-idrees-33.py
"""
import json
import re
import subprocess
import tempfile
from pathlib import Path
import stable_whisper

out = Path(__file__).resolve().parent / "idrees-33-timings.json"
model = stable_whisper.load_faster_whisper("small", device="cpu", compute_type="int8")


def fetch(url, path):
    subprocess.run(["curl", "--fail", "--silent", "--show-error", "--location",
                    "--retry", "3", "--max-time", "600", url, "-o", str(path)], check=True)


def smooth_segments(segs, dur):
    # stable-ts gives a handful of words a zero-length boundary at the next
    # word's start. Give them a short window ending at that boundary instead
    # of a 1 ms flash that is effectively never highlighted.
    for j, seg in enumerate(segs):
        if seg[3] - seg[2] > 5:
            continue
        t = seg[2]
        prev_end = segs[j - 1][3] if j > 0 else 0
        if t - prev_end >= 30:
            seg[2] = max(prev_end, t - 600)
            seg[3] = t
        else:
            seg[3] = min(dur, t + 120)
            if seg[3] <= seg[2]:
                seg[2] = max(0, dur - 1)
                seg[3] = dur
            if j + 1 < len(segs) and segs[j + 1][2] < seg[3]:
                segs[j + 1][2] = seg[3]
                if segs[j + 1][3] <= segs[j + 1][2]:
                    segs[j + 1][3] = min(dur, segs[j + 1][2] + 1)
    return segs


with tempfile.TemporaryDirectory() as temp:
    temp = Path(temp)
    audio = temp / "033.mp3"
    source = temp / "text.json"
    print("Downloading Surah 33...", flush=True)
    fetch("https://cdn.mp3quran.net/audio/idrees-abkar/r1/033.mp3", audio)
    fetch("https://api.alquran.cloud/v1/surah/33/editions/quran-uthmani", source)
    ayahs = json.loads(source.read_text())["data"][0]["ayahs"]
    lines = [re.sub(r"[\u06d6-\u06de\u06e9]", "", a["text"].lstrip("\ufeff")).split()
             for a in ayahs]
    normalize = lambda w: re.sub(r"[\u064b-\u065f\u0670]", "", w).replace("ٱ", "ا")
    if [normalize(w) for w in lines[0][:4]] == ["بسم", "الله", "الرحمن", "الرحيم"]:
        lines[0] = lines[0][4:]
    text = "\n".join(" ".join(map(normalize, words)) for words in lines)
    print(f"Aligning {len(lines)} ayahs, {sum(map(len, lines))} words...", flush=True)
    result = model.align(str(audio), text, language="ar", original_split=True, verbose=True)
    assert result and len(result.segments) == len(lines), "ayah count mismatch"
    rows = []
    previous_end = 0
    for i, (s, words) in enumerate(zip(result.segments, lines), 1):
        if len(s.words) != len(words):
            raise AssertionError(
                f"word count mismatch at {i}: {len(s.words)} vs {len(words)} :: "
                f"{[w.word for w in s.words]}"
            )
        first_start = round(s.words[0].start * 1000)
        start_ms = first_start if i == 1 else previous_end
        next_start = (round(result.segments[i].words[0].start * 1000)
                      if i < len(lines) else None)
        last_end = round(s.words[-1].end * 1000)
        end_ms = next_start if next_start is not None else last_end
        if end_ms <= start_ms:
            raise AssertionError(f"empty ayah window at {i}: {start_ms}..{end_ms}")
        dur = end_ms - start_ms
        segs = []
        cursor = 0
        for j, w in enumerate(s.words):
            ws = max(0, min(dur - 1, round(w.start * 1000) - start_ms))
            if ws < cursor:
                ws = cursor
            if ws >= dur:
                ws = dur - 1
            we = max(ws + 1, min(dur, round(w.end * 1000) - start_ms))
            segs.append([j, j + 1, ws, we])
            cursor = we
        smooth_segments(segs, dur)
        rows.append(dict(surah=33, ayah=i, ayahStartMs=start_ms, ayahEndMs=end_ms,
                         segments=segs))
        previous_end = end_ms
        if i % 10 == 0 or i == len(lines):
            print(f"Ready {i}/{len(lines)}", flush=True)
    out.write_text(json.dumps(rows, separators=(",", ":")))
    print(f"Wrote {out}", flush=True)
