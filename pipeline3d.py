"""Rise & Remember 3D pipeline.

  python pipeline3d.py prep    -> plan/ (timeline.json, audio, matrix.json)   [1 job]
  node render3d.mjs ...        -> chunk videos (matrix jobs, run in parallel on GitHub's free runners)
  python pipeline3d.py finish  -> joins chunks, adds audio, thumbnail, result.json   [1 job]
"""
import asyncio, json, math, os, random, re, subprocess, sys, time, wave, zlib
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

CHANNEL = os.getenv("CHANNEL_NAME", "Rise & Remember")
VOICE = os.getenv("TTS_VOICE", "en-GB-RyanNeural")
FALLBACK_VOICES = [v for v in os.getenv("TTS_FALLBACK_VOICES", "en-US-GuyNeural,en-GB-ThomasNeural").split(",") if v]
FPS = int(os.getenv("VIDEO_FPS", "30"))
PLAN = Path(os.getenv("PLAN_DIR", "plan")).resolve()
SR = 24000
SHORT = dict(w=1080, h=1920, max_seconds=58.0, min_seconds=32.0, chunk_seconds=int(os.getenv("CHUNK_SECONDS_SHORT", "14")), words=(11, 20))
LONG = dict(w=1920, h=1080, max_seconds=None, chunk_seconds=int(os.getenv("CHUNK_SECONDS_LONG", "60")), words=(18, 34))
if os.getenv("LONG_RES") == "720":
    LONG.update(w=1280, h=720)

ACCENTS = {"war": "#ffb020", "love": "#ff5c8a", "mystery": "#22d3ee", "tragedy": "#a78bfa", "triumph": "#4ade80",
           "wisdom": "#ff5a1f", "motivation": "#ff5a1f"}
SETTINGS = {"plains", "desert", "sea", "castle", "forest", "mountains", "city", "battlefield", "throne", "map", "camp",
            "snow", "village", "temple"}
CAMERAS = {"wide", "medium", "closeup", "orbit", "dolly_in", "dolly_out", "crane", "low_hero", "pan", "top_down"}
ACTIONS = {"idle", "talk", "march", "walk", "run", "fight", "cheer", "bow", "point", "fall", "kneel", "think", "shrug", "sneak"}
EMOTIONS = {"neutral", "happy", "angry", "scared", "sad", "smug", "shocked"}
TIMES = {"day", "dawn", "dusk", "night", "storm", "indoor"}
FXS = {"none", "smoke", "snow", "rain", "dust", "embers", "sparks"}
HATS = {"none", "crown", "helmet", "turban", "cap", "hood", "laurel", "tricorn", "feather"}
PROPS = {"none", "sword", "staff", "scroll", "torch", "flag", "spear", "cannon"}
SKINS = {"pale", "tan", "brown", "dark"}

DEFAULT_CHARS = [
    {"id": "hero", "look": {"hat": "crown", "skin": "tan", "cloth": "crimson", "beard": True, "prop": "staff"}},
    {"id": "soldier", "look": {"hat": "helmet", "skin": "pale", "cloth": "blue", "prop": "sword", "shield": True}},
    {"id": "sage", "look": {"hat": "hood", "skin": "brown", "cloth": "green", "prop": "scroll"}},
    {"id": "trader", "look": {"hat": "turban", "skin": "tan", "cloth": "teal", "mustache": True}},
]


def run(cmd, cwd=None):
    r = subprocess.run([str(c) for c in cmd], capture_output=True, text=True, cwd=cwd)
    if r.returncode != 0:
        raise RuntimeError("Command failed: " + " ".join(str(c) for c in cmd[:5]) + "\n" + r.stderr[-1800:])
    return r.stdout


def duration(path):
    return float(run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", path]).strip())


def clean_text(t):
    t = re.sub(r"[*_#`>\[\]]+", "", str(t))
    return re.sub(r"\s+", " ", t).strip()


# ----------------------------------------------------------------------------- voice
async def _tts(text, voice, mp3_path):
    import edge_tts
    try:
        comm = edge_tts.Communicate(text, voice, boundary="WordBoundary")
    except TypeError:
        comm = edge_tts.Communicate(text, voice)
    words = []
    with open(mp3_path, "wb") as fh:
        async for chunk in comm.stream():
            if chunk["type"] == "audio":
                fh.write(chunk["data"])
            elif chunk["type"] == "WordBoundary":
                s = chunk["offset"] / 1e7
                words.append((s, s + chunk["duration"] / 1e7, chunk["text"]))
    return words


def synth(text, wav_path):
    """Text -> 24 kHz mono wav + word timings. Retries, then tries fallback voices."""
    mp3 = Path(wav_path).with_suffix(".mp3")
    last = None
    for voice in [VOICE] + FALLBACK_VOICES:
        for attempt in range(3):
            try:
                words = asyncio.run(_tts(text, voice, mp3))
                if mp3.exists() and mp3.stat().st_size > 800:
                    run(["ffmpeg", "-y", "-i", mp3, "-ar", str(SR), "-ac", "1", "-c:a", "pcm_s16le", wav_path])
                    dur = duration(wav_path)
                    if not words:
                        toks = text.split(); step = dur / max(len(toks), 1)
                        words = [(i * step, (i + 1) * step, t) for i, t in enumerate(toks)]
                    return words, dur
            except Exception as exc:  # noqa: BLE001
                last = exc
                print(f"tts {voice} attempt {attempt + 1} failed: {exc}")
                time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"Text-to-speech failed with every voice: {last}")


def tempo(src, dst, factor):
    run(["ffmpeg", "-y", "-i", src, "-filter:a", f"atempo={factor:.4f}", "-ar", str(SR), "-ac", "1", dst])


# ----------------------------------------------------------------------------- auto direction (fallback when the script has no scene list)
KEYS = {
    "sea": r"\b(sea|ship|ships|ocean|voyage|fleet|navy|naval|sail|sailed|sailing|harbou?r|port|island|coast|pirate)\b",
    "desert": r"\b(desert|egypt|egyptian|pyramid|pharaoh|sahara|nile|sand|camel|caravan|arabia|sultan)\b",
    "castle": r"\b(castle|fortress|siege|walls|besieged|fort|tower|medieval|knight|knights)\b",
    "throne": r"\b(king|queen|throne|emperor|empress|court|palace|senate|crown|crowned|noble|prince|council|treaty)\b",
    "battlefield": r"\b(battle|war|army|armies|soldiers|fought|attack|invasion|invaded|troops|killed|conquest|clash|charge)\b",
    "mountains": r"\b(mountain|mountains|alps|himalaya|pass|peak|summit|cliff|valley)\b",
    "forest": r"\b(forest|woods|jungle|trees|wilderness|hunt)\b",
    "snow": r"\b(snow|winter|frozen|ice|cold|arctic|blizzard|siberia|russia)\b",
    "city": r"\b(city|rome|roman|athens|market|streets|town|trade|merchant|merchants|empire|capital)\b",
    "temple": r"\b(temple|oracle|greek|gods|god|priest|ritual|ruins|ancient|sacred)\b",
    "village": r"\b(village|farm|peasant|peasants|plague|harvest|famine|poor|disease|people)\b",
    "camp": r"\b(night|dark|secret|spy|murder|conspiracy|plot|whisper|assassin|betray|betrayed|fire)\b",
}
ACT_KEYS = [
    ("fight", r"\b(fought|fight|battle|clash|attacked|stormed|charged|struck|duel)\b"),
    ("march", r"\b(marched|march|advanced|advance|set out|travell?ed|journey|crossed|army)\b"),
    ("cheer", r"\b(celebrat\w+|won|victory|victorious|triumph\w*|crowned|success|cheered|freed)\b"),
    ("bow", r"\b(bowed|surrender\w*|submit\w*|kneel\w*|swore|pledge\w*)\b"),
    ("point", r"\b(ordered|command\w*|declared|pointed|demanded|decreed)\b"),
    ("think", r"\b(wonder\w*|thought|plan\w*|decide\w*|realiz\w+|idea|secret)\b"),
    ("fall", r"\b(died|dead|death|collapsed|fell|killed|defeated|lost)\b"),
]
EMO_KEYS = [
    ("angry", r"\b(anger|angry|furious|rage|enemy|enemies|betray\w*|revenge|war|attack\w*)\b"),
    ("scared", r"\b(fear|afraid|terrified|panic|flee|fled|plague|danger|threat\w*)\b"),
    ("sad", r"\b(died|death|dead|lost|grief|mourn\w*|tragedy|defeat\w*|famine)\b"),
    ("happy", r"\b(won|victory|celebrat\w+|joy|crowned|success|freedom|love|loved|peace)\b"),
    ("smug", r"\b(clever|cunning|schemed|trick\w*|rich|wealth\w*|power\w*|plot\w*)\b"),
    ("shocked", r"\b(suddenly|shock\w*|unexpected|surprise\w*|stunned|but then|astonish\w*)\b"),
]
MOOD_TIME = {"war": "dusk", "mystery": "night", "tragedy": "storm", "triumph": "dawn", "love": "dawn"}
CAM_CYCLE = ["wide", "medium", "closeup", "dolly_in", "orbit", "low_hero", "medium", "crane", "pan", "closeup", "dolly_out"]


def split_sentences(text):
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+", clean_text(text)) if s.strip()]


def group_scenes(text, lo, hi):
    """Group sentences into scene-sized pieces of lo..hi words; split long sentences at commas."""
    parts = []
    for s in split_sentences(text):
        if len(s.split()) > hi:
            chunks = re.split(r"(?<=[,;:])\s+", s)
            buf = ""
            for c in chunks:
                if buf and len((buf + " " + c).split()) > hi:
                    parts.append(buf); buf = c
                else:
                    buf = (buf + " " + c).strip()
            if buf: parts.append(buf)
        else:
            parts.append(s)
    scenes, cur = [], ""
    for p in parts:
        if cur and len(cur.split()) >= lo:
            scenes.append(cur); cur = p
        elif cur and len((cur + " " + p).split()) > hi:
            scenes.append(cur); cur = p
        else:
            cur = (cur + " " + p).strip()
    if cur:
        if scenes and len(cur.split()) < 6:
            scenes[-1] += " " + cur
        else:
            scenes.append(cur)
    return scenes


def best(text, table, default=None):
    low = text.lower(); scored = [(len(re.findall(rx, low)), k) for k, rx in table.items()] if isinstance(table, dict) else [(len(re.findall(rx, low)), k) for k, rx in table]
    scored.sort(key=lambda x: -x[0])
    return scored[0][1] if scored and scored[0][0] > 0 else default


def auto_scene(text, i, mood, chars, last_setting, seed):
    rnd = random.Random(seed + i)
    setting = best(text, KEYS)
    if not setting or setting == last_setting:
        setting = rnd.choice([s for s in ["plains", "village", "forest", "city", "castle", "temple"] if s != last_setting])
    act = best(text, ACT_KEYS, "talk")
    if act in ("fight", "march") and setting not in ("battlefield", "castle", "mountains", "snow", "forest", "plains", "desert", "sea"):
        setting = "battlefield"
    emo = best(text, EMO_KEYS, {"war": "angry", "tragedy": "sad", "triumph": "happy", "mystery": "scared"}.get(mood, "neutral"))
    n = 2 if len(chars) > 1 and rnd.random() < .75 else 1
    pool = chars[:]; rnd.shuffle(pool); cast_chars = pool[:n]
    cast = [{"id": cast_chars[0]["id"], "action": "talk", "emotion": emo}]
    if n == 2:
        other = act if act in ("fight", "march", "cheer", "bow", "fall", "think", "point") else "idle"
        if act == "fight": cast[0]["action"] = "fight"
        cast.append({"id": cast_chars[1]["id"], "action": other if other != "think" else "idle",
                     "emotion": {"angry": "angry", "happy": "happy", "sad": "sad"}.get(emo, "neutral") if rnd.random() < .6 else "shocked"})
    extras = "army" if setting in ("battlefield", "castle") and re.search(KEYS["battlefield"], text.lower()) else "none"
    return {"text": text, "setting": setting, "camera": CAM_CYCLE[i % len(CAM_CYCLE)], "cast": cast, "extras": extras,
            "impact": bool(re.search(r"\b(suddenly|but then|betray\w*|attack\w*|stormed|collapsed|exploded|killed)\b", text.lower())),
            "time": MOOD_TIME.get(mood)}


def norm_chars(raw):
    out = []
    for i, c in enumerate(raw or []):
        if not isinstance(c, dict): continue
        look = dict(c.get("look") or {k: v for k, v in c.items() if k not in ("id", "name")})
        look["hat"] = look.get("hat") if look.get("hat") in HATS else "none"
        look["prop"] = look.get("prop") if look.get("prop") in PROPS else "none"
        look["skin"] = look.get("skin") if look.get("skin") in SKINS else "tan"
        look["cloth"] = str(look.get("cloth") or "blue")[:20]
        cid = re.sub(r"[^a-z0-9_]+", "_", str(c.get("id") or c.get("name") or f"c{i}").lower())[:20] or f"c{i}"
        out.append({"id": cid, "look": look})
    seen = set(); out = [c for c in out if not (c["id"] in seen or seen.add(c["id"]))][:4]
    return out if len(out) >= 2 else DEFAULT_CHARS[:]


def norm_scene(s, chars, max_cast):
    ids = [c["id"] for c in chars]
    cast = []
    for j, c in enumerate((s.get("cast") or [])[:max_cast]):
        if isinstance(c, str): c = {"id": c}
        cid = c.get("id") if c.get("id") in ids else ids[j % len(ids)]
        if any(x["id"] == cid for x in cast): continue
        act = c.get("action") if c.get("action") in ACTIONS else ("talk" if j == 0 else "idle")
        emo = c.get("emotion") if c.get("emotion") in EMOTIONS else "neutral"
        cast.append({"id": cid, "action": act, "emotion": emo})
    setting = s.get("setting") if s.get("setting") in SETTINGS else "plains"
    out = {"text": clean_text(s.get("text", "")), "setting": setting,
           "camera": s.get("camera") if s.get("camera") in CAMERAS else "medium",
           "cast": cast if setting != "map" else [], "extras": s.get("extras") if s.get("extras") in ("none", "few", "army") else "none",
           "impact": bool(s.get("impact")), "fx": s.get("fx") if s.get("fx") in FXS else "none"}
    if s.get("time") in TIMES: out["time"] = s["time"]
    if s.get("label"): out["label"] = clean_text(s["label"])[:30]
    if setting == "map":
        out["places"] = [clean_text(p)[:18] for p in (s.get("places") or [])[:4] if str(p).strip()]
        out["camera"] = "top_down"
    return out


def direct(narration, scene_list, labels, mood, chars, fmt, seed):
    """Return validated scenes. Uses the scene list from the script when present, otherwise auto-directs."""
    cfg = SHORT if fmt == "short" else LONG
    max_cast = 3 if fmt == "short" else 4
    if isinstance(scene_list, list) and len(scene_list) >= 3 and all(isinstance(x, dict) and x.get("text") for x in scene_list):
        scenes = [norm_scene(s, chars, max_cast) for s in scene_list]
    else:
        pieces = group_scenes(narration, *cfg["words"]); scenes = []; last = None
        for i, p in enumerate(pieces):
            sc = auto_scene(p, i, mood, chars, last, seed); last = sc["setting"]; scenes.append(norm_scene(sc, chars, max_cast))
            if sc.get("time"): scenes[-1]["time"] = sc["time"]
    # fill labels from the label list when the script did not place them
    if labels and not any(s.get("label") for s in scenes):
        step = max(1, len(scenes) // (len(labels) + 1))
        for k, lab in enumerate(labels):
            idx = min(len(scenes) - 1, step * (k + 1) - 1 if k else 0)
            scenes[idx]["label"] = clean_text(lab)[:30]
    # no two neighbouring scenes with the same setting+camera look
    for i in range(1, len(scenes)):
        if scenes[i]["camera"] == scenes[i - 1]["camera"]:
            scenes[i]["camera"] = CAM_CYCLE[(i * 3) % len(CAM_CYCLE)] if scenes[i]["setting"] != "map" else "top_down"
    return scenes


# ----------------------------------------------------------------------------- sound
def read_wav(path):
    with wave.open(str(path), "rb") as w:
        n = w.getnframes(); data = np.frombuffer(w.readframes(n), dtype=np.int16).astype(np.float32) / 32768.0
        if w.getnchannels() > 1: data = data[::w.getnchannels()]
    return data


def write_wav(path, arr, sr=SR):
    a = np.clip(arr, -1, 1); a = (a * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes(a.tobytes())


def _lp(x, k):  # crude moving-average low-pass
    k = max(1, int(k)); c = np.cumsum(np.insert(x, 0, 0)); y = (c[k:] - c[:-k]) / k
    return np.concatenate([np.full(k - 1, y[0] if len(y) else 0), y])[:len(x)]


def sfx_whoosh(rng, d=.55):
    n = int(SR * d); t = np.arange(n) / SR; noise = rng.standard_normal(n).astype(np.float32)
    band = _lp(noise, 16) - _lp(noise, 140)  # soft, low 'swoosh' (no hiss)
    env = np.sin(np.pi * np.clip(t / d, 0, 1)) ** 2
    return band * env * 1.6


def sfx_hit(rng, d=.7):
    n = int(SR * d); t = np.arange(n) / SR
    return (np.sin(2 * np.pi * (52 + 40 * np.exp(-t * 18)) * t) * np.exp(-t * 7) * .9 + _lp(rng.standard_normal(n), 3) * np.exp(-t * 26) * .5).astype(np.float32)


def sfx_riser(rng, d=2.0):
    n = int(SR * d); t = np.arange(n) / SR; noise = rng.standard_normal(n).astype(np.float32)
    return (_lp(noise, 4) - _lp(noise, 40)) * (t / d) ** 2 * 1.3


def ambient_pad(seconds, mood):
    n = int(SR * seconds); t = np.arange(n) / SR
    root = {"war": 55.0, "mystery": 49.0, "tragedy": 52.0, "triumph": 65.4, "love": 58.3}.get(mood, 55.0)
    mix = np.zeros(n, dtype=np.float32)
    for k, (ratio, amp) in enumerate([(1, .5), (1.5, .32), (2, .28), (2.52, .16), (3, .12)]):
        mix += (amp * np.sin(2 * np.pi * root * ratio * t + k) * (.65 + .35 * np.sin(2 * np.pi * (.05 + .02 * k) * t + k))).astype(np.float32)
    return mix * .5


def build_audio(vid, scenes_audio, total, sfx_events, mood, out_path, workdir):
    """scenes_audio: [(start_seconds, wav_path)], sfx_events: [(time, kind)]. Writes final aac."""
    rng = np.random.default_rng(7)
    n = int(SR * total) + SR
    voice = np.zeros(n, dtype=np.float32)
    for start, wp in scenes_audio:
        a = read_wav(wp); s = int(start * SR); voice[s:s + len(a)] += a[:max(0, n - s)]
    fx = np.zeros(n, dtype=np.float32)
    lib = {"whoosh": sfx_whoosh(rng), "hit": sfx_hit(rng), "riser": sfx_riser(rng)}
    gain = {"whoosh": .05, "hit": .2, "riser": .06}
    for tm, kind in sfx_events:
        s = int(max(0, tm) * SR); a = lib[kind] * gain[kind]; fx[s:s + len(a)] += a[:max(0, n - s)]
    vf = Path(workdir) / f"{vid}_voice.wav"; write_wav(vf, voice + fx)
    tracks = sorted(Path("assets/music").glob("*.mp3")) if Path("assets/music").exists() else []
    bed = Path(workdir) / f"{vid}_bed.wav"
    if tracks:
        order, tot, lst = [], 0.0, []
        pool = tracks[:]; random.shuffle(pool)
        while tot < total + 3:
            if not pool: pool = tracks[:]; random.shuffle(pool)
            t = pool.pop(); order.append(t); tot += duration(t)
        (Path(workdir) / f"{vid}_m.txt").write_text("\n".join(f"file '{Path(t).resolve()}'" for t in order))
        run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", f"{vid}_m.txt", "-t", f"{total + 1:.2f}", "-ar", str(SR), "-ac", "1", str(bed)], cwd=workdir)
    else:
        write_wav(bed, ambient_pad(total + 1, mood) * .5)
    fc = (f"[1:a]volume=0.25,afade=t=in:d=2,afade=t=out:st={max(0, total - 2.5):.2f}:d=2.5[m];"
          "[m][0:a]sidechaincompress=threshold=0.03:ratio=9:attack=15:release=450[duck];"
          "[0:a][duck]amix=inputs=2:duration=first:normalize=0,volume=1.6,alimiter=limit=0.92[a]")
    run(["ffmpeg", "-y", "-i", vf, "-i", bed, "-filter_complex", fc, "-map", "[a]", "-t", f"{total:.2f}", "-c:a", "aac", "-b:a", "192k", "-ar", "44100", str(out_path)])


# ----------------------------------------------------------------------------- prep
def prep():
    series = json.loads(os.environ["SERIES"])
    fmt = series.get("format", "short")
    PLAN.mkdir(parents=True, exist_ok=True); work = PLAN / "work"; work.mkdir(exist_ok=True)
    mood = str(series.get("mood") or "wisdom").lower()
    accent = ACCENTS.get(mood, "#ff5a1f")
    chars = norm_chars(series.get("characters"))
    seed = zlib.crc32(str(series.get("series_id", series.get("title", "x"))).encode()) % 100000
    cfg = SHORT if fmt == "short" else LONG
    units = []   # (video_id, kind, narration, scene_list, labels, chapter_title)
    if fmt == "long":
        for i, ch in enumerate(series.get("chapters") or [], start=1):
            units.append(dict(no=i, title=clean_text(ch.get("title", f"Part {i}")), narration=ch.get("narration", ""),
                              scenes=ch.get("scenes"), labels=ch.get("labels") or []))
        videos_in = [dict(id="long", kind="long", units=units, cta=False)]
    else:
        n = len(series.get("parts") or [])
        videos_in = [dict(id=f"part{p.get('part', i + 1)}", kind="short", cta=(i == n - 1),
                          units=[dict(no=1, title="", narration=p.get("narration", ""), scenes=p.get("scenes"), labels=p.get("labels") or [])])
                     for i, p in enumerate(series["parts"])]
    timeline = {"w": cfg["w"], "h": cfg["h"], "fps": FPS, "accent": accent, "channel": CHANNEL, "title": series.get("title"), "cta": False,
                "videos": []}
    matrix, result_meta = [], {"chapters": []}
    for vi in videos_in:
        scenes_out, words_out, audio_parts, sfx = [], [], [], []
        t = 0.0; idx = 0; last_ch = None
        raw_scenes = []
        for u in vi["units"]:
            sc = direct(u["narration"], u["scenes"], u["labels"], mood, chars, vi["kind"], seed + u["no"])
            for k, s in enumerate(sc): s["_chapter"] = (u["no"], u["title"]) if (vi["kind"] == "long" and k == 0) else None
            raw_scenes += sc
        # voice every scene
        voiced = []
        for i, s in enumerate(raw_scenes):
            wav = work / f"{vi['id']}_{i:03d}.wav"
            words, dur = synth(s["text"], str(wav)); voiced.append([s, str(wav), words, dur])
            time.sleep(.25)
        total_voice = sum(v[3] for v in voiced)
        if cfg["max_seconds"] and total_voice + .35 * len(voiced) > cfg["max_seconds"]:
            f = min(1.3, (total_voice + .35 * len(voiced)) / cfg["max_seconds"])
            for v in voiced:
                fast = v[1].replace(".wav", "_f.wav"); tempo(v[1], fast, f)
                v[1] = fast; v[2] = [(a / f, b / f, w) for a, b, w in v[2]]; v[3] = v[3] / f
            print(f"sped voice by x{f:.2f} to fit {cfg['max_seconds']}s")
        est = sum(v[3] for v in voiced) + .35 * len(voiced)
        if cfg.get("min_seconds") and est < cfg["min_seconds"]:
            f = max(.88, est / cfg["min_seconds"])   # slow the voice slightly so a Short is never under ~30 s
            for v in voiced:
                slow = v[1].replace(".wav", "_s.wav"); tempo(v[1], slow, f)
                v[1] = slow; v[2] = [(a / f, b / f, w) for a, b, w in v[2]]; v[3] = v[3] / f
            print(f"slowed voice by x{f:.2f} to reach {cfg['min_seconds']}s")
        for k, (s, wav, words, dur) in enumerate(voiced):
            lead = 2.4 if s.get("_chapter") else (0.35 if k == 0 else 0.0)
            tail = .45 if re.search(r"[.!?]$", s["text"]) else .28
            d = max(2.4, lead + dur + tail); start = t
            sc = {k2: v for k2, v in s.items() if k2 not in ("text", "_chapter")}
            sc.update(start=round(start, 3), end=round(start + d, 3))
            if s.get("_chapter"):
                sc["chapter"] = {"no": s["_chapter"][0], "title": s["_chapter"][1]}
                result_meta["chapters"].append({"start": 0 if not result_meta["chapters"] else round(start, 1), "title": s["_chapter"][1]})
                sfx.append((start + .1, "riser"))
            elif k > 0:
                sfx.append((start - .05, "whoosh"))
            if s.get("impact"): sfx.append((start + lead, "hit"))
            scenes_out.append(sc); audio_parts.append((start + lead, wav))
            for a, b, w in words: words_out.append([round(start + lead + a, 3), round(start + lead + b, 3), w])
            t += d
        total = round(t + .6, 2)
        scenes_out[-1]["end"] = total
        vd = dict(id=vi["id"], kind=vi["kind"], duration=total, w=cfg["w"], h=cfg["h"], fps=FPS, scenes=scenes_out, words=words_out,
                  characters=chars)
        timeline["videos"].append(vd)
        timeline["cta"] = timeline["cta"] or vi["cta"]
        vd["cta"] = vi["cta"]
        build_audio(vi["id"], audio_parts, total, sfx, mood, PLAN / f"{vi['id']}.m4a", work)
        nframes = int(round(total * FPS)); size = cfg["chunk_seconds"] * FPS
        for ci, a in enumerate(range(0, nframes, size)):
            matrix.append({"video": vi["id"], "from": a, "to": min(a + size, nframes), "name": f"{vi['id']}_{ci:03d}", "still": ""})
    # thumbnail still: a hero scene rendered by the same engine
    first = timeline["videos"][0]["scenes"][0]
    hero = chars[0]["id"]
    order = ["battlefield", "castle", "desert", "sea", "temple", "mountains", "city", "throne"]
    have = {s["setting"] for s in timeline["videos"][0]["scenes"]}
    tsetting = next((o for o in order if o in have), "plains")
    thumb_text = clean_text(series.get("thumbnail_text") or " ".join(str(series.get("title", "HISTORY")).split()[:3]))
    timeline["videos"].append({"id": "thumb", "kind": "thumb", "duration": 1, "w": 1280, "h": 720, "fps": FPS, "words": [], "characters": chars, "cta": False,
        "scenes": [{"start": 0, "end": 1, "setting": tsetting, "camera": "medium", "time": "indoor" if tsetting == "throne" else "dusk", "extras": "army" if tsetting == "battlefield" else "none",
                    "cast": [{"id": hero, "action": "point", "emotion": "shocked", "scale": 1.15}], "thumb": {"text": thumb_text, "cam": [-1.5]}}]})
    matrix.append({"video": "thumb", "from": 0, "to": 1, "name": "thumb", "still": "0.5"})
    timeline["tag"] = re.sub(r"[^A-Za-z0-9._-]+", "-", str(series.get("series_id", "series")))[:60].strip("-") or "series"
    (PLAN / "timeline.json").write_text(json.dumps(timeline))
    (PLAN / "series_meta.json").write_text(json.dumps({"format": fmt, "title": series.get("title"), "tag": timeline["tag"], "chapters": result_meta["chapters"],
                                                       "wiki_title": series.get("wiki_title"), "topic": series.get("topic")}))
    (PLAN / "matrix.json").write_text(json.dumps(matrix))
    print(f"plan ok: {len(timeline['videos']) - 1} video(s), {len(matrix)} render jobs, " + ", ".join(f"{v['id']}={v['duration']}s" for v in timeline['videos'][:-1]))
    gh = os.getenv("GITHUB_OUTPUT")
    if gh:
        with open(gh, "a") as fh:
            fh.write("matrix=" + json.dumps({"include": matrix}) + "\n")


# ----------------------------------------------------------------------------- finish
def finish(chunks_dir="chunks", out_dir="out"):
    from PIL import Image
    OUT = Path(out_dir); OUT.mkdir(exist_ok=True)
    tl = json.loads((PLAN / "timeline.json").read_text()); meta = json.loads((PLAN / "series_meta.json").read_text())
    result = {"format": meta["format"], "title": meta["title"]}
    parts = []
    for v in tl["videos"]:
        if v["id"] == "thumb": continue
        files = sorted(Path(chunks_dir).glob(f"{v['id']}_*.mp4"))
        if not files: raise RuntimeError(f"No rendered chunks found for {v['id']}")
        lst = Path(chunks_dir) / f"list_{v['id']}.txt"; lst.write_text("\n".join(f"file '{f.resolve()}'" for f in files))
        joined = Path(chunks_dir) / f"joined_{v['id']}.mp4"
        run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", joined])
        final = OUT / ("long.mp4" if v["kind"] == "long" else f"{v['id']}.mp4")
        run(["ffmpeg", "-y", "-i", joined, "-i", PLAN / f"{v['id']}.m4a", "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "copy",
             "-shortest", "-movflags", "+faststart", final])
        secs = round(duration(final), 1)
        if v["kind"] == "long":
            result["video"] = {"file": final.name, "seconds": secs}; result["chapters"] = meta["chapters"]
        else:
            parts.append({"part": int(v["id"].replace("part", "") or 1), "file": final.name, "seconds": secs})
    if parts: result["parts"] = parts
    png = Path(chunks_dir) / "thumb.png"
    if png.exists():
        im = Image.open(png).convert("RGB").resize((1280, 720))
        q = 92
        while True:
            im.save(OUT / "thumbnail.jpg", quality=q, optimize=True)
            if (OUT / "thumbnail.jpg").stat().st_size < 1_900_000 or q < 60: break
            q -= 6
    result.update({"tag": meta["tag"], "thumbnail_file": "thumbnail.jpg", "synthetic": False,
                   "credits": "- Facts adapted from Wikipedia (CC BY-SA 4.0). Animation, characters and voice are original and computer-generated."})
    (OUT / "result.json").write_text(json.dumps(result))
    key = meta.get("wiki_title") or meta.get("topic")
    if key:
        p = Path("data/used_topics.json"); p.parent.mkdir(exist_ok=True)
        try: data = json.loads(p.read_text())
        except Exception: data = {"used": []}
        used = data if isinstance(data, list) else data.get("used", [])
        used.append({"key": str(key).lower(), "title": meta.get("title"), "format": meta["format"], "date": datetime.now(timezone.utc).strftime("%Y-%m-%d")})
        p.write_text(json.dumps({"used": used}, indent=1))
    print("finish ok:", json.dumps(result)[:300])


if __name__ == "__main__":
    {"prep": prep, "finish": finish}[sys.argv[1]]()
