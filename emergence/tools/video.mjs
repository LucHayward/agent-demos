#!/usr/bin/env node
// Renders the show to MP4, frame by frame and deterministically, with the synthesised soundtrack.
//   node tools/video.mjs [--w=1920] [--h=1080] [--fps=60] [--crf=20] [--from=0] [--to=138] [--out=emergence.mp4]
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';
import { build, ROOT } from './build.mjs';

const flags = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const width = +(flags.w || 1920), height = +(flags.h || 1080), fps = +(flags.fps || 60), crf = flags.crf || '20';
const out = resolve(flags.out || join(ROOT, 'emergence.mp4'));

build();
const tmp = mkdtempSync(join(tmpdir(), 'em-video-'));
const browser = await launch({ width, height });
try {
  await browser.goto(`${pathToFileURL(join(ROOT, 'emergence.html')).href}?harness=1`);
  await browser.eval('EM.harness.ready');
  await browser.eval('EM.exporting = true'); // on-screen text must stay true in a video
  const total = await browser.eval('EM.DURATION');
  const from = +(flags.from || 0), to = +(flags.to || total);

  console.log('synthesising soundtrack…');
  const wav = await browser.eval('EM.harness.wav()', { timeout: 600000 });
  const audio = join(tmp, 'soundtrack.wav');
  if (wav) writeFileSync(audio, Buffer.from(wav, 'base64'));

  const ffmpeg = spawn('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-',
    ...(wav ? ['-ss', String(from), '-i', audio] : []),
    '-c:v', 'libx264', '-preset', 'slow', '-crf', crf, '-pix_fmt', 'yuv420p',
    ...(wav ? ['-c:a', 'aac', '-b:a', '256k'] : []),
    '-shortest', '-movflags', '+faststart', out,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });

  const first = Math.round(from * fps), last = Math.round(to * fps);
  const started = Date.now();
  for (let i = first; i < last; i++) {
    const url = await browser.eval(`EM.harness.frame(${i}, ${fps})`, { timeout: 600000 });
    if (!ffmpeg.stdin.write(Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))) await once(ffmpeg.stdin, 'drain');
    if ((i - first) % (fps * 5) === 0) {
      console.log(`${(i / fps).toFixed(0)}s / ${to}s  (${((i - first + 1) / ((Date.now() - started) / 1000)).toFixed(1)} frames/s)`);
    }
  }
  ffmpeg.stdin.end();
  const [code] = await once(ffmpeg, 'close');
  if (code !== 0) throw new Error(`ffmpeg exited with ${code}`);
  const errors = await browser.eval('EM.harness.errors');
  if (errors.length) console.log('page errors:\n' + errors.join('\n'));
  console.log(`wrote ${out}`);
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
