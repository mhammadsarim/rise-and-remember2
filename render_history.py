import argparse
import asyncio
import base64
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple
from urllib.parse import quote

import edge_tts
import requests
from PIL import Image, ImageDraw, ImageFilter, ImageFont

WIKI_API = "https://commons.wikimedia.org/w/api.php"
HEADERS = {"User-Agent": "HistoryPipelineBot/1.0 (https://github.com)"}

BLOCKED_FILENAME_TERMS = (
    "logo",
    "icon",
    "flag_of",
    "coat_of_arms",
    "locator",
    "signature",
    "stamp",
    "stub",
    "button",
    "question_book",
    "commons-logo",
)

# Tuned dynamic Ken Burns camera moves (snappier on Shorts, smooth on Long-form)
CAMERA_MAP_SHORT = {
    "zoom_in": "zoompan=z='min(zoom+0.0022,1.24)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={w}x{h}:fps=30",
    "zoom_out": "zoompan=z='if(lte(zoom,1.0),1.24,max(1.0,zoom-0.0022))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={w}x{h}:fps=30",
    "pan_left": "zoompan=z='1.18':x='iw*0.16*(1-on/{frames})':y='(ih-ih/1.18)/2':d={frames}:s={w}x{h}:fps=30",
    "pan_right": "zoompan=z='1.18':x='iw*0.16*(on/{frames})':y='(ih-ih/1.18)/2':d={frames}:s={w}x{h}:fps=30",
}

CAMERA_MAP_LONG = {
    "zoom_in": "zoompan=z='min(zoom+0.0010,1.16)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={w}x{h}:fps=30",
    "zoom_out": "zoompan=z='if(lte(zoom,1.0),1.16,max(1.0,zoom-0.0010))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={w}x{h}:fps=30",
    "pan_left": "zoompan=z='1.12':x='iw*0.12*(1-on/{frames})':y='(ih-ih/1.12)/2':d={frames}:s={w}x{h}:fps=30",
    "pan_right": "zoompan=z='1.12':x='iw*0.12*(on/{frames})':y='(ih-ih/1.12)/2':d={frames}:s={w}x{h}:fps=30",
}


def run_cmd(cmd: List[str]) -> None:
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(f"Command failed: {' '.join(cmd)}\nSTDERR:\n{proc.stderr}")


def fmt_ass_time(ticks: int) -> str:
    total_cs = ticks // 100_000
    h = total_cs // 360_000
    m = (total_cs % 360_000) // 6000
    s = (total_cs % 6000) // 100
    cs = total_cs % 100
    return f"{h}:{m:02d}:{s:02d}.{cs:02d}"


def escape_ass_text(text: str) -> str:
    return text.replace("{", "(").replace("}", ")").replace("\\", "/")


def get_audio_duration(mp3_path: Path) -> float:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(mp3_path),
        ],
        text=True,
    ).strip()
    return max(1.2, float(out))


async def generate_beat_audio_and_ass(
    text: str,
    voice: str,
    mp3_path: Path,
    ass_path: Path,
    is_short: bool,
    words_per_chunk: int = 3,
) -> float:
    # Slightly faster, punchier delivery for Shorts retention
    rate = "+10%" if is_short else "+0%"
    communicate = edge_tts.Communicate(text, voice, rate=rate)
    word_events: List[Dict] = []

    with open(mp3_path, "wb") as audio_file:
        async for chunk in communicate.stream():
            if chunk["type"] == "audio":
                audio_file.write(chunk["data"])
            elif chunk["type"] == "WordBoundary":
                word_events.append(
                    {
                        "word": escape_ass_text(chunk["text"].upper()),
                        "offset": chunk["offset"],
                        "duration": chunk["duration"],
                    }
                )

    res_x, res_y = (1080, 1920) if is_short else (1920, 1080)
    font_size = 86 if is_short else 52
    # MarginV lifts Shorts text to ~65% height (safe from channel name, title, buttons)
    margin_v = 660 if is_short else 95
    outline = 6 if is_short else 4
    shadow = 4 if is_short else 2

    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {res_x}
PlayResY: {res_y}
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,DejaVu Sans,{font_size},&H00FFFFFF&,&H0000FFFF&,&H00000000&,&H90000000&,-1,0,0,0,100,100,1,0,1,{outline},{shadow},2,75,75,{margin_v},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    lines = [header]

    if not word_events:
        duration_sec = get_audio_duration(mp3_path)
        lines.append(
            f"Dialogue: 0,0:00:00.00,{fmt_ass_time(int(duration_sec * 10_000_000))},Default,,0,0,0,,{escape_ass_text(text.upper())}"
        )
    else:
        for i in range(0, len(word_events), words_per_chunk):
            group = word_events[i : i + words_per_chunk]
            for active_idx, active_word in enumerate(group):
                start_t = active_word["offset"]
                if active_idx + 1 < len(group):
                    end_t = group[active_idx + 1]["offset"]
                else:
                    end_t = active_word["offset"] + active_word["duration"] + 350_000

                rendered = []
                for j, w in enumerate(group):
                    if j == active_idx:
                        if is_short:
                            # Yellow highlight + subtle kinetic scale-pop animation
                            rendered.append(
                                f"{{\\c&H003BD4FF&\\fscx114\\fscy114\\t(0,90,\\fscx100\\fscy100)}}{w['word']}{{\\c&H00FFFFFF&\\fscx100\\fscy100}}"
                            )
                        else:
                            rendered.append(f"{{\\c&H003BD4FF&}}{w['word']}{{\\c&H00FFFFFF&}}")
                    else:
                        rendered.append(w["word"])
                lines.append(
                    f"Dialogue: 0,{fmt_ass_time(start_t)},{fmt_ass_time(end_t)},Default,,0,0,0,,{' '.join(rendered)}"
                )

    ass_path.write_text("\n".join(lines), encoding="utf-8")
    return get_audio_duration(mp3_path)


def tokenize_keywords(query: str) -> List[str]:
    stop = {"the", "and", "for", "with", "from", "map", "war", "old", "history", "historical", "battle"}
    return [t for t in re.findall(r"[a-z0-9]{3,}", query.lower()) if t not in stop]


def fetch_wikimedia_image(query: str, out_path: Path) -> bool:
    keywords = tokenize_keywords(query)
    if not keywords:
        return False

    params = {
        "action": "query",
        "format": "json",
        "generator": "search",
        "gsrnamespace": 6,
        "gsrsearch": query,
        "gsrlimit": 10,
        "prop": "imageinfo",
        "iiprop": "url|size|mime",
    }
    try:
        resp = requests.get(WIKI_API, params=params, headers=HEADERS, timeout=20)
        resp.raise_for_status()
        pages = resp.json().get("query", {}).get("pages", {})
    except Exception:
        return False

    best_candidate: Optional[Tuple[int, str]] = None

    for page in pages.values():
        title = page.get("title", "").lower()
        if title.endswith(".svg") or any(term in title for term in BLOCKED_FILENAME_TERMS):
            continue
        infos = page.get("imageinfo", [])
        if not infos:
            continue
        info = infos[0]
        mime = info.get("mime", "")
        width = int(info.get("width", 0))
        url = info.get("url", "")
        if mime not in {"image/jpeg", "image/png"} or width < 800 or not url:
            continue

        score = sum(1 for kw in keywords if kw in title)
        if score == 0:
            continue

        if best_candidate is None or score > best_candidate[0]:
            best_candidate = (score, url)

    if not best_candidate:
        return False

    try:
        img_resp = requests.get(best_candidate[1], headers=HEADERS, timeout=30)
        img_resp.raise_for_status()
        out_path.write_bytes(img_resp.content)
        with Image.open(out_path) as im:
            im.verify()
        return True
    except Exception:
        return False


def generate_fallback_image(prompt: str, out_path: Path, width: int, height: int) -> None:
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if api_key:
        url = (
            "https://generativelanguage.googleapis.com/v1beta/models/"
            f"imagen-3.0-generate-002:predict?key={quote(api_key)}"
        )
        payload = {
            "instances": [{"prompt": prompt}],
            "parameters": {"sampleCount": 1, "aspectRatio": "9:16" if height > width else "16:9"},
        }
        try:
            resp = requests.post(url, json=payload, timeout=45)
            if resp.status_code == 200:
                preds = resp.json().get("predictions", [])
                if preds and preds[0].get("bytesBase64Encoded"):
                    out_path.write_bytes(base64.b64decode(preds[0]["bytesBase64Encoded"]))
                    return
        except Exception:
            pass

    img = Image.new("RGB", (width, height), (18, 22, 32))
    draw = ImageDraw.Draw(img)
    font = ImageFont.load_default()
    wrapped = "\n".join(re.findall(r".{1,40}(?:\s+|$)", prompt))[:350]
    draw.multiline_text((80, height // 3), wrapped, fill=(235, 224, 195), font=font, spacing=12)
    img.save(out_path, "JPEG", quality=90)


def prepare_framed_image(src_path: Path, dst_path: Path, width: int, height: int) -> None:
    with Image.open(src_path) as raw:
        im = raw.convert("RGB")

    # Blurred background preserves historical map/painting borders cleanly
    bg = im.resize((width, height), Image.Resampling.LANCZOS).filter(ImageFilter.GaussianBlur(radius=30))
    bg = Image.blend(bg, Image.new("RGB", (width, height), (10, 12, 18)), 0.50)

    scale = min((width * 0.94) / im.width, (height * 0.88) / im.height)
    fg_w = max(1, int(im.width * scale))
    fg_h = max(1, int(im.height * scale))
    fg = im.resize((fg_w, fg_h), Image.Resampling.LANCZOS)

    bg.paste(fg, ((width - fg_w) // 2, (height - fg_h) // 2))
    bg.save(dst_path, "JPEG", quality=92)


def render_beat_clip(
    img_path: Path,
    mp3_path: Path,
    ass_path: Path,
    out_mp4: Path,
    duration: float,
    motion: str,
    width: int,
    height: int,
    is_short: bool,
) -> None:
    frames = max(36, int(duration * 30) + 12)
    cam_map = CAMERA_MAP_SHORT if is_short else CAMERA_MAP_LONG
    motion_expr = cam_map.get(motion, cam_map["zoom_in"]).format(frames=frames, w=width, h=height)

    # Higher contrast/saturation punch for Shorts scroll-stopping look + subtle vignette
    eq_filter = (
        "eq=contrast=1.10:brightness=-0.02:saturation=1.15"
        if is_short
        else "eq=contrast=1.06:brightness=-0.02:saturation=1.08"
    )
    vf = f"{motion_expr},{eq_filter},vignette=PI/5,ass={ass_path.as_posix()}"

    run_cmd(
        [
            "ffmpeg",
            "-y",
            "-loop",
            "1",
            "-i",
            str(img_path),
            "-i",
            str(mp3_path),
            "-vf",
            vf,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "21",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-t",
            f"{duration:.2f}",
            str(out_mp4),
        ]
    )


def concat_videos(clips: List[Path], out_path: Path) -> None:
    list_file = out_path.parent / f"{out_path.stem}_concat.txt"
    list_file.write_text("\n".join(f"file '{c.resolve().as_posix()}'" for c in clips), encoding="utf-8")
    run_cmd(
        [
            "ffmpeg",
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(list_file),
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            str(out_path),
        ]
    )


def build_thumbnail(bg_img: Path, headline: str, out_thumb: Path) -> None:
    w, h = 1280, 720
    with Image.open(bg_img) as raw:
        im = raw.convert("RGB").resize((w, h), Image.Resampling.LANCZOS)
    dark = Image.new("RGB", (w, h), (10, 12, 18))
    canvas = Image.blend(im, dark, 0.35)
    draw = ImageDraw.Draw(canvas)
    try:
        font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", 72)
    except Exception:
        font = ImageFont.load_default()
    text = headline.upper()[:34]
    draw.rectangle([48, h - 180, w - 48, h - 48], fill=(255, 212, 59))
    draw.text((78, h - 154), text, fill=(15, 15, 15), font=font)
    canvas.save(out_thumb, "JPEG", quality=94)


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--storyboard", required=True)
    parser.add_argument("--voice", default="en-US-ChristopherNeural")
    parser.add_argument("--out-dir", default="output")
    args = parser.parse_args()

    storyboard = json.loads(Path(args.storyboard).read_text(encoding="utf-8"))
    is_short = storyboard.get("format", "short").lower() == "short"
    width, height = (1080, 1920) if is_short else (1920, 1080)

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        chapter_videos: List[Path] = []
        hero_image: Optional[Path] = None

        for chap in storyboard.get("chapters", []):
            chap_num = int(chap.get("chapter_number", 1))
            beat_clips: List[Path] = []

            for beat in chap.get("beats", []):
                beat_id = int(beat.get("beat_id", 1))
                narration = beat["narration"].strip()
                wiki_query = beat.get("wiki_query", "").strip()
                fallback_prompt = beat.get("fallback_prompt", narration).strip()
                motion = beat.get("camera_motion", "zoom_in")

                raw_img = tmp_dir / f"c{chap_num}_b{beat_id}_raw.jpg"
                framed_img = tmp_dir / f"c{chap_num}_b{beat_id}_framed.jpg"
                mp3_path = tmp_dir / f"c{chap_num}_b{beat_id}.mp3"
                ass_path = tmp_dir / f"c{chap_num}_b{beat_id}.ass"
                clip_path = tmp_dir / f"c{chap_num}_b{beat_id}.mp4"

                matched = fetch_wikimedia_image(wiki_query, raw_img) if wiki_query else False
                if not matched:
                    generate_fallback_image(fallback_prompt, raw_img, width, height)

                prepare_framed_image(raw_img, framed_img, width, height)
                if hero_image is None:
                    hero_image = framed_img

                duration = await generate_beat_audio_and_ass(
                    text=narration,
                    voice=args.voice,
                    mp3_path=mp3_path,
                    ass_path=ass_path,
                    is_short=is_short,
                    words_per_chunk=3 if is_short else 5,
                )

                render_beat_clip(
                    img_path=framed_img,
                    mp3_path=mp3_path,
                    ass_path=ass_path,
                    out_mp4=clip_path,
                    duration=duration,
                    motion=motion,
                    width=width,
                    height=height,
                    is_short=is_short,
                )
                beat_clips.append(clip_path)

            if beat_clips:
                chap_out = tmp_dir / f"chapter_{chap_num:02d}.mp4"
                concat_videos(beat_clips, chap_out)
                chapter_videos.append(chap_out)

        if not chapter_videos:
            raise RuntimeError("No chapter videos were rendered.")

        final_video = out_dir / ("short_final.mp4" if is_short else "long_final.mp4")
        if len(chapter_videos) == 1:
            final_video.write_bytes(chapter_videos[0].read_bytes())
        else:
            concat_videos(chapter_videos, final_video)

        thumb_path = out_dir / "thumbnail.jpg"
        build_thumbnail(
            hero_image,
            storyboard.get("thumbnail_text", storyboard.get("title", "HISTORY")),
            thumb_path,
        )

        meta = {
            "title": storyboard.get("title", "Historical Mystery"),
            "description": storyboard.get("description", ""),
            "tags": storyboard.get("tags", []),
            "format": "short" if is_short else "long",
            "video_file": final_video.name,
            "thumbnail_file": thumb_path.name,
        }
        (out_dir / "metadata.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
