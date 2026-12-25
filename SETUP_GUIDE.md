# Setup Guide: Self-Hosted n8n + GitHub Actions History Pipeline

## What's Inside This Package
- `n8n_workflow.json` — Complete workflow with 5 daily cron slots, 6-key Gemini rotation, GitHub Actions dispatch, Gmail approval gate, binary MP4 download, YouTube `publishAt` scheduling, binary thumbnail download, and `thumbnails.set`.
- `render_history.py` — Beat-synced Python renderer with tuned Shorts pacing (`+10%` voice rate, kinetic yellow scale-pop ASS captions at `y=65%` safe zone, punchier Ken Burns zoom, vignette, blurred pillarbox framing, strict Wikimedia Commons relevance filter, and 5-chapter merge for 15+ min videos).
- `.github/workflows/render_history.yml` — GitHub Actions workflow (`repository_dispatch`) that renders and publishes MP4 + thumbnail + metadata to a GitHub Release.
- `requirements.txt` — Python dependencies (`edge-tts`, `requests`, `Pillow`).

## 1. GitHub Repository Setup
1. Create a **public** GitHub repository (required for free GitHub Actions minutes).
2. Upload `requirements.txt`, `render_history.py`, and `.github/workflows/render_history.yml` to the `main` branch.
3. Add a repository secret named `GEMINI_FALLBACK_KEY` (one of your 6 Gemini API keys).
4. Create a Personal Access Token (PAT) with **Contents: Read & Write** for n8n's `repository_dispatch` call.

## 2. Google Cloud & n8n Credentials
1. In Google Cloud Console, enable **YouTube Data API v3** and **Gmail API**.
2. Create an OAuth 2.0 client and connect **Gmail OAuth2** and **YouTube OAuth2** in your self-hosted n8n instance.
3. Ensure your YouTube channel is phone-verified so `publishAt` scheduling and custom thumbnails (`thumbnails.set`) succeed.

## 3. Import & Activate in n8n
1. Open n8n -> **Workflows** -> **Import from File** -> select `n8n_workflow.json`.
2. Open the **Config & Key Rotation** node and fill in:
   - `GEMINI_KEY_1` through `GEMINI_KEY_6`
   - `githubOwner`, `githubRepo`, `githubPat`
   - `n8nWebhookBase` (your public self-hosted n8n webhook URL)
3. Update `YOUR_APPROVAL_EMAIL@gmail.com` inside **Send Gmail Approval**.
4. Select your **Gmail OAuth2** credential on `Send Gmail Approval`, and your **YouTube OAuth2** credential on both `YouTube Upload (Scheduled)` and `YouTube thumbnails.set`.
5. Run a single `short` test before leaving all 5 daily slots active.
