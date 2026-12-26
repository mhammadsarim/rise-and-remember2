# Rise & Remember 3D: setup and test guide

Everything runs on free services: Gemini free keys (writing), GitHub Actions (rendering, free for public repos), n8n (scheduling and approvals), YouTube (upload). Your laptop is **not** needed.

## What changed from the 2D version
| Before | Now |
|---|---|
| Still images with zoom | Real 3D scenes: toy-style characters, lit and shadowed, moving camera |
| One long render job | The video is cut into chunks (15 s for Shorts, 60 s for long videos). Every chunk renders **in parallel** on its own free runner, then they are joined |
| Wikimedia + Pollinations images | No images needed. Nothing to get blocked or rate limited |
| Gemini wrote narration + image prompts | Gemini writes narration **and directs each scene** (setting, characters, emotions, actions, camera, map routes) |

## Part 1: Replace the files in your GitHub repo
1. Unzip `rise-and-remember-3d.zip`.
2. In your repo choose **Add file > Upload files** and drag in **everything** from the unzipped folder (the folders `engine`, `data`, `assets`, `.github` too). Commit.
3. Delete these old files from the repo (they are no longer used): `render.py`, `thumbnail.py`, `style.py`, `README.md` (the old one).
4. Keep your music in `assets/music/` (the folder in the zip is empty; if you already uploaded mp3 files, do not delete them). With no music files a soft ambient background is generated automatically.
5. Settings > Actions > General > Workflow permissions: **Read and write permissions**. Save.
6. The repo must stay **Public** (free Actions and download links).

If the folder `.github/workflows` does not upload by drag and drop, open `.github/workflows/render.yml` in the repo, click the pencil, delete everything and paste the new file.

## Part 2: Replace the two n8n workflows
Import `n8n/1-shorts-workflow-3d.json` and `n8n/2-long-video-workflow-3d.json` (n8n > Create workflow > ⋯ > Import from file). Fill the **Config** node and credentials exactly as before (same GitHub token, Gmail SMTP, YouTube account, Gemini keys). Switch the old workflows off.
Your n8n must be reachable from the internet (n8n Cloud, or self-hosted with `WEBHOOK_URL` set), because GitHub calls it when the render finishes.

## Part 3: Test (do this in order)
**Test A: renderer only, no n8n (about 10 minutes)**
1. GitHub > Actions > **Render video (3D)** > Run workflow.
2. In `series` paste the contents of `data/test-series.json` (included). Leave callback empty. Run.
3. Watch the three stages: **prep** (about 1 min) > **render** (several small jobs side by side) > **finish**.
4. When green, open the repo's **Releases**: you will see the Short and its thumbnail.
5. **Write down the time each render job took.** Send me those numbers and I will tune chunk sizes.

**Test B: full Shorts workflow** (as in the old guide): run the Shorts workflow, approve the email, check YouTube Studio.
**Test C: long video**: run the long workflow, approve the script, wait for the video email.

## How long things take (estimates, to be confirmed by Test A)
- Shorts (about 50 s): about 6 to 12 minutes total.
- Long video (15 to 18 min): about 20 to 40 minutes total, because about 16 chunks render at the same time.
- If a chunk is slow, lower `CHUNK_SECONDS_LONG` (smaller chunks, more parallel jobs). Defaults: `CHUNK_SECONDS_SHORT=14`, `CHUNK_SECONDS_LONG=60` (set them under `env:` in the `prep` job of `render.yml`). For a faster long render at slightly lower quality, set `LONG_RES` to `720` there.

## Free-tier limits to know
- **GitHub Actions**: free and unlimited minutes for public repos; up to 20 jobs at once. Temporary artifacts are deleted automatically after each run.
- **Gemini free keys**: limits are per Google project and change often (one recent test showed about 20 requests per day per project for Flash). A long video needs about 11 requests and a Short about 1, so use one key per project and at least 3 projects. If all keys are limited, the workflow waits and retries.
- **YouTube upload quota**: unchanged.

## Customising the look
- Characters, settings and cameras are chosen by Gemini per story. Allowed settings: plains, desert, sea, castle, forest, mountains, city, battlefield, throne, map, camp, snow, village, temple.
- If a script arrives without scene directions, the renderer directs it automatically from keywords, so a video is still produced.
- Colors follow the mood (war gold, mystery cyan, tragedy violet, triumph green, love rose).

## Last resort: render on your own laptop
Only if GitHub ever blocks you. Settings > Actions > Runners > New self-hosted runner, then change `runs-on: ubuntu-latest` to `runs-on: self-hosted` in the `render` job. Install Node 20, ffmpeg and Chromium on the laptop first. Do not do this unless needed.

## Troubleshooting
| Problem | Fix |
|---|---|
| prep job fails with a TTS error | Microsoft's voice service sometimes blocks a runner. Run the workflow again. It also tries two backup voices |
| render job fails: "browserType.launch" | Re-run the failed job. If it repeats, send me the last 15 lines |
| `Resource not accessible by integration` | Settings > Actions > General > Workflow permissions: Read and write |
| Video has no music | Add mp3 files to `assets/music/`; otherwise an ambient pad is used |
| n8n never gets the callback | n8n must be publicly reachable; check `WEBHOOK_URL` if self-hosted |
| Gemini returns scenes in the wrong format | Run again; the renderer repairs unknown values and falls back to auto-direction |

## If n8n keeps looping on "Gemini > Retry Handler > Give Up > Wait to Retry"
The loop means Gemini returned an error and the workflow kept retrying. The new workflows stop quickly on a permanent error and email you Google's exact message. To find the cause in the old ones: open the failed **Gemini** node > **Error** output tab and read `description`. The usual causes:
| Message | Fix |
|---|---|
| `API key not valid` | The key is wrong, still the placeholder, has a space or a quote, or was copied incompletely. Create it again in AI Studio (**Create API key in new project**) and paste into `gemini_keys` with no spaces, comma-separated |
| `User location is not supported` | The server running n8n is in a country Google blocks. Use n8n Cloud or a server in a supported country |
| `Developer instruction is not enabled` / JSON mode unsupported | `gemini_model` is a model that cannot do this. Use `gemini-flash-latest` |
| `models/... is not found` | Wrong model name in `gemini_model` |
| `429` / `RESOURCE_EXHAUSTED` | A real limit. Add more keys (one per Google project); the workflow waits and retries by itself |
