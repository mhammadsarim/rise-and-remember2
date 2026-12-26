// Usage: node render3d.mjs --timeline plan/timeline.json --video part1 --from 0 --to 900 --out out/chunk.mp4 [--still 1.5 --png out/frame.png]
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const tlPath = arg('timeline'), vid = arg('video'), from = +arg('from', 0), out = arg('out'), still = arg('still'), png = arg('png');
const tl = JSON.parse(fs.readFileSync(tlPath, 'utf8')), V = tl.videos.find(v => v.id === vid), fps = V.fps || tl.fps || 30;
const total = Math.round(V.duration * fps), to = Math.min(+arg('to', total), total);
const W = V.w || tl.w, H = V.h || tl.h;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.woff2': 'font/woff2', '.json': 'application/json' };
const server = http.createServer((q, s) => { const u = decodeURIComponent(q.url.split('?')[0]); const f = path.join(here, u === '/' ? '/engine/stage.html' : u); if (!f.startsWith(here) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { s.writeHead(404).end(); return; } s.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }).end(fs.readFileSync(f)); });
await new Promise(r => server.listen(0, '127.0.0.1', r)); const port = server.address().port;
const args = ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--disable-dev-shm-usage', '--enable-webgl', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--force-color-profile=srgb'];
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args, headless: true });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
page.on('pageerror', e => { console.error('PAGEERROR', e.message); process.exitCode = 3; }); page.on('console', m => { if (m.type() === 'error') console.error('CONSOLE', m.text()); });
await page.goto(`http://127.0.0.1:${port}/engine/stage.html`); await page.waitForFunction('window.__ready === true', null, { timeout: 60000 });
await page.evaluate(([tl, vid]) => window.initStage(tl, vid), [tl, vid]);
const shot = () => page.screenshot({ type: 'jpeg', quality: 93, clip: { x: 0, y: 0, width: W, height: H } });
if (still !== undefined) { await page.evaluate(t => window.renderAt(t), +still); fs.writeFileSync(png, await shot()); console.log('still ok'); await browser.close(); server.close(); process.exit(process.exitCode || 0); }
const grade = 'split[a][b];[b]curves=all=\'0/0 0.58/0 1/1\',gblur=sigma=18[g];[a][g]blend=all_mode=screen:all_opacity=0.30,eq=contrast=1.06:saturation=1.14:gamma=0.97,unsharp=5:5:0.5';
const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', '-', '-vf', grade, '-c:v', 'libx264', '-preset', process.env.X264_PRESET || 'veryfast', '-crf', process.env.CRF || '21', '-g', String(fps * 2), '-pix_fmt', 'yuv420p', '-r', String(fps), '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
const t0 = Date.now(); let n = 0;
for (let f = from; f < to; f++) {
  await page.evaluate(t => window.renderAt(t), f / fps); const buf = await shot();
  if (!ff.stdin.write(buf)) await new Promise(r => ff.stdin.once('drain', r));
  n++; if (n % 30 === 0) console.log(`frame ${f - from + 1}/${to - from}  ${(n / ((Date.now() - t0) / 1000)).toFixed(2)} fps`);
}
ff.stdin.end(); await new Promise(r => ff.on('close', r)); await browser.close(); server.close();
console.log(`done ${n} frames in ${((Date.now() - t0) / 1000).toFixed(1)}s -> ${out}`);
process.exit(process.exitCode || 0);
