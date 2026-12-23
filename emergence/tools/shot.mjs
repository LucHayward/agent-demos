#!/usr/bin/env node
// Headless screenshot / perf harness. Usage:
//   node tools/shot.mjs <sceneId|show> [t1 t2 ...] [--w=1280] [--h=720] [--out=dir] [--perf] [--title]
//        [--hud] [--xray] [--sandbox] [--drag=x0,y0,x1,y1,tStart,tEnd] [--with=otherScene] [--built]
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';
import { ROOT } from './build.mjs';

const argv = process.argv.slice(2);
const flags = Object.fromEntries(argv.filter((a) => a.startsWith('--')).map((a) => {
  const [k, v] = a.slice(2).split('=');
  return [k, v ?? true];
}));
const [what, ...rest] = argv.filter((a) => !a.startsWith('--'));
if (!what) {
  console.error('usage: node tools/shot.mjs <sceneId|show> [times...] [flags]');
  process.exit(2);
}
const times = rest.length ? rest.map(Number) : [2];
const width = +(flags.w || 1280), height = +(flags.h || 720);
const out = resolve(flags.out || join(ROOT, 'shots', what));
mkdirSync(out, { recursive: true });

const only = what === 'show' ? [] : [what, ...(what === 'mind' ? ['spacetime'] : []), ...(flags.with ? flags.with.split(',') : [])];
const page = flags.built ? 'emergence.html' : 'dev.html';
const url = `${pathToFileURL(join(ROOT, page)).href}?harness=1${only.length && !flags.built ? `&only=${only.join(',')}` : ''}`;

const opts = { title: !!flags.title, hud: !!flags.hud, xray: !!flags.xray, mode: flags.sandbox ? 'sandbox' : 'show' };
if (flags.drag) {
  const [x0, y0, x1, y1, start, end] = flags.drag.split(',').map(Number);
  opts.drag = { from: [x0, y0], to: [x1, y1], start, end };
}

const browser = await launch({ width, height });
let failed = false;
try {
  await browser.goto(url);
  await browser.eval('new Promise((r) => { const w = () => (window.EM && EM.harness ? r() : setTimeout(w, 20)); w(); })');
  await browser.eval('EM.harness.ready');
  const files = [];
  for (const t of times) {
    const expr = what === 'show'
      ? `EM.harness.show(${t}, ${JSON.stringify(opts)})`
      : `EM.harness.goto(${JSON.stringify(what)}, ${t}, ${JSON.stringify(opts)})`;
    const t0 = Date.now();
    await browser.eval(expr, { timeout: 600000 });
    const file = join(out, `${what}_${String(t).padStart(3, '0')}.png`);
    writeFileSync(file, await browser.screenshot());
    files.push(file);
    console.log(`${file}  (${Date.now() - t0} ms to simulate and render)`);
  }
  if (flags.perf) {
    const t = times[times.length - 1];
    const ms = await browser.eval(`EM.harness.perf(${JSON.stringify(what)}, ${t}, 90, ${JSON.stringify(opts)})`, { timeout: 600000 });
    console.log(`perf: ${ms.toFixed(2)} ms/frame at ${width}x${height} (update + render + post + GPU sync)`);
  }
  if (files.length > 1) {
    const cols = Math.ceil(Math.sqrt(files.length));
    const tw = 640, th = Math.round((640 * height) / width / 2) * 2;
    const filter = files.map((_, i) => `[${i}:v]scale=${tw}:${th}[s${i}]`).join(';')
      + `;${files.map((_, i) => `[s${i}]`).join('')}xstack=inputs=${files.length}:fill=black:layout=`
      + files.map((_, i) => `${(i % cols) * tw}_${Math.floor(i / cols) * th}`).join('|');
    const sheet = join(out, `${what}_sheet.png`);
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...files.flatMap((f) => ['-i', f]), '-filter_complex', filter, '-frames:v', '1', sheet]);
    if (existsSync(sheet)) console.log(`contact sheet (left to right, top to bottom): ${sheet}`);
  }
  const pageErrors = await browser.eval('EM.harness.errors');
  const logs = [...new Set([...browser.logs, ...pageErrors.map((e) => `[page error] ${e}`)])];
  if (logs.length) console.log(`--- console (${logs.length})\n${logs.slice(0, 40).map((l) => l.slice(0, 1500)).join('\n')}`);
  failed = logs.some((l) => /^\[(error|exception|page error)\]/.test(l) && !l.includes('ERR_FILE_NOT_FOUND'));
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
