#!/usr/bin/env node
// Renders the soundtrack in Node the way the Web Worker does (factory source rebuilt in isolation),
// writes shots/music/emergence.wav and checks it: levels, loudness, spectrum, sync onsets, clicks.
//   node tools/test-music.mjs [--browser] [--no-png] [--zoom=a,b] [--stems[=group,...]]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'shots', 'music');
mkdirSync(OUT, { recursive: true });
const flags = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));

// --- load the schedule and the factory ------------------------------------------------------
const page = { window: {} };
vm.createContext(page);
for (const f of ['src/core/util.js', 'src/audio/music.js']) vm.runInContext(readFileSync(join(ROOT, f), 'utf8'), page);
const EM = page.window.EM;
const source = EM.musicFactory.toString();
if ('stems' in flags) { stems(); process.exit(0); }
const factory = new Function(`return (${source});`)(); // global scope only, like the worker
const music = factory();
const info = music.compose(EM.ACTS);
const events = new Function(`return (${source.replace('return { events: events.length', 'return { list: events, events: events.length')});`)()().compose(EM.ACTS).list;
let t0 = performance.now();
const { left: L, right: R, sampleRate: sr } = music.render(44100);
const renderMs = performance.now() - t0;
const N = L.length, seconds = N / sr;
const again = factory();
again.compose(EM.ACTS);
t0 = performance.now();
const second = again.render(44100);
const render2Ms = performance.now() - t0;
let diff = 0;
for (let i = 0; i < N; i += 7) diff = Math.max(diff, Math.abs(second.left[i] - L[i]), Math.abs(second.right[i] - R[i]));
console.log(`composed ${info.events} events; rendered ${seconds.toFixed(3)} s in ${renderMs.toFixed(0)} ms (again ${render2Ms.toFixed(0)} ms), repeat diff ${diff}`);

// --- WAV (16-bit, like the engine's export) --------------------------------------------------
const wav = Buffer.alloc(44 + N * 4);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + N * 4, 4); wav.write('WAVE', 8); wav.write('fmt ', 12);
wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(2, 22); wav.writeUInt32LE(sr, 24);
wav.writeUInt32LE(sr * 4, 28); wav.writeUInt16LE(4, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(N * 4, 40);
for (let i = 0; i < N; i++) {
  wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, L[i])) * 32767), 44 + i * 4);
  wav.writeInt16LE(Math.round(Math.max(-1, Math.min(1, R[i])) * 32767), 46 + i * 4);
}
const wavPath = join(OUT, 'emergence.wav');
writeFileSync(wavPath, wav);
console.log(`wrote ${wavPath}`);

// --- levels ----------------------------------------------------------------------------------
const db = (x) => (20 * Math.log10(x + 1e-12)).toFixed(1);
let peak = 0, bad = 0;
for (let i = 0; i < N; i++) {
  if (!Number.isFinite(L[i]) || !Number.isFinite(R[i])) bad++;
  peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
}
console.log(`peak ${peak.toFixed(4)} (${db(peak)} dBFS), non-finite samples ${bad}`);
let dcMax = 0;
for (let s = 0; s + sr <= N; s += sr) {
  let a = 0, b = 0;
  for (let i = s; i < s + sr; i++) { a += L[i]; b += R[i]; }
  dcMax = Math.max(dcMax, Math.abs(a / sr), Math.abs(b / sr));
}
console.log(`DC: largest 1 s window mean ${dcMax.toExponential(2)}`);
let tail = 0;
for (let i = N - Math.round(0.05 * sr); i < N; i++) tail = Math.max(tail, Math.abs(L[i]), Math.abs(R[i]));
let at137 = 0;
for (let i = Math.round(137.5 * sr); i < Math.round(137.6 * sr); i++) at137 = Math.max(at137, Math.abs(L[i]));
console.log(`tail: peak over last 50 ms ${tail.toExponential(2)}, at 137.5 s ${db(at137)} dBFS`);

// --- per act: RMS, crest, width, band balance ------------------------------------------------
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
        const ar = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi, ai = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
        re[i + k + len / 2] = re[i + k] - ar; im[i + k + len / 2] = im[i + k] - ai;
        re[i + k] += ar; im[i + k] += ai;
      }
    }
  }
}
const BANDS = [['sub', 20, 60], ['bass', 60, 200], ['lowmid', 200, 800], ['mid', 800, 2500], ['himid', 2500, 6000], ['high', 6000, 12000], ['air', 12000, 20000]];
function bandLevels(a, b) {
  const size = 8192, win = Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
  const power = new Float64Array(size / 2);
  let count = 0;
  for (let s = Math.round(a * sr); s + size <= Math.round(b * sr); s += size / 2) {
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let i = 0; i < size; i++) re[i] = 0.5 * (L[s + i] + R[s + i]) * win[i];
    fft(re, im);
    for (let k = 0; k < size / 2; k++) power[k] += re[k] ** 2 + im[k] ** 2;
    count++;
  }
  return BANDS.map(([, lo, hi]) => {
    let e = 0;
    for (let k = Math.ceil((lo * size) / sr); k < (hi * size) / sr; k++) e += power[k];
    return e / count;
  });
}
function lufs(a, b) {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-ss', String(a), '-t', String(b - a), '-i', wavPath, '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], { encoding: 'utf8' });
  const I = /I:\s+(-?[\d.]+) LUFS/.exec(r.stderr), LRA = /LRA:\s+(-?[\d.]+) LU/.exec(r.stderr), TP = /Peak:\s+(-?[\d.]+) dBFS/.exec(r.stderr);
  return { I: I ? +I[1] : NaN, LRA: LRA ? +LRA[1] : NaN, TP: TP ? +TP[1] : NaN };
}
console.log('\nact        LUFS   RMS dB  peak   crest  corr   side/mid | band share (dB re total): sub bass lowmid mid himid high air');
for (const act of [...EM.ACTS, { id: 'WHOLE', start: 0, duration: seconds }]) {
  const a = Math.round(act.start * sr), b = Math.min(N, Math.round((act.start + act.duration) * sr));
  let sq = 0, pk = 0, lr = 0, ll = 0, rr = 0, mm = 0, ss = 0;
  for (let i = a; i < b; i++) {
    sq += 0.5 * (L[i] ** 2 + R[i] ** 2);
    pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
    lr += L[i] * R[i]; ll += L[i] ** 2; rr += R[i] ** 2;
    mm += (L[i] + R[i]) ** 2; ss += (L[i] - R[i]) ** 2;
  }
  const rms = Math.sqrt(sq / (b - a));
  const bands = bandLevels(act.start, act.start + act.duration), total = bands.reduce((x, y) => x + y, 0);
  const l = lufs(act.start, act.start + act.duration);
  console.log(`${act.id.padEnd(10)} ${l.I.toFixed(1).padStart(5)}  ${db(rms).padStart(6)}  ${pk.toFixed(2)}  ${(20 * Math.log10(pk / rms)).toFixed(1).padStart(5)}  ${(lr / Math.sqrt(ll * rr)).toFixed(2)}   ${(ss / mm).toFixed(2)}     | ${bands.map((e) => (10 * Math.log10(e / total + 1e-12)).toFixed(0).padStart(4)).join(' ')}`);
}
const whole = lufs(0, seconds);
console.log(`integrated ${whole.I} LUFS, loudness range ${whole.LRA} LU, true peak ${whole.TP} dBFS`);

// --- loudness curve (momentary LUFS, one value per second) -----------------------------------
const curve = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', wavPath, '-af', 'ebur128=framelog=info', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 }).stderr;
const momentary = [...curve.matchAll(/t:\s*([\d.]+)\s+TARGET:.*?M:\s*(-?[\d.]+)/g)].map((m) => [+m[1], +m[2]]);
const perSecond = Array.from({ length: Math.ceil(seconds) }, (_, s) => Math.max(...momentary.filter(([t]) => t >= s && t < s + 1).map((m) => m[1]), -99));
console.log('\nloudness curve (max momentary LUFS per second):');
for (let s = 0; s < perSecond.length; s += 16) console.log(`${String(s).padStart(4)}s  ${perSecond.slice(s, s + 16).map((v) => (v < -90 ? '  -' : v.toFixed(0).padStart(4))).join('')}`);

// --- sync points: kicks and impacts live below 150 Hz, where reverse swells can't mask them ----
const low = new Float32Array(N);
{ let a = 0, b = 0; const k = 1 - Math.exp((-2 * Math.PI * 150) / sr); for (let i = 0; i < N; i++) { a += k * (0.5 * (L[i] + R[i]) - a); b += k * (a - b); low[i] = b; } }
const rmsAt = (x, t, win) => { let e = 0; const a = Math.max(0, Math.round(t * sr)), b = Math.min(N, Math.round((t + win) * sr)); for (let i = a; i < b; i++) e += x[i] ** 2; return Math.sqrt(e / Math.max(1, b - a)); };
function onset(T) { // time of the steepest low-band rise within 150 ms of the cue
  let best = -1, at = T;
  for (let t = T - 0.15; t < T + 0.15; t += 0.001) {
    const rise = rmsAt(low, t, 0.012) - rmsAt(low, t - 0.012, 0.012);
    if (rise > best) { best = rise; at = t; }
  }
  const jump = 20 * Math.log10(rmsAt(low, T, 0.2) / (rmsAt(low, T - 0.25, 0.23) + 1e-9));
  const full = 20 * Math.log10(rmsAt(L, T, 0.05) / (rmsAt(L, T - 0.065, 0.06) + 1e-9)); // hit vs the moment before
  return { error: (at - T) * 1000, jump, full };
}
console.log('\nsync points: full-band jump at T (50 ms after / 60 ms before); steepest <150 Hz rise and its level step:');
for (const [name, T] of [...Object.entries(info.sync), ...EM.ACTS.slice(1).map((a) => [`act:${a.id}`, a.start])]) {
  const o = onset(T);
  console.log(`  ${name.padEnd(13)} T=${String(T).padStart(4)}  full ${o.full >= 0 ? '+' : ''}${o.full.toFixed(1)} dB  | low ${o.error >= 0 ? '+' : ''}${o.error.toFixed(0)} ms ${o.jump >= 0 ? '+' : ''}${o.jump.toFixed(1)} dB   state.kick=${music.state(T).kick.toFixed(2)}`);
}

// --- clicks: isolated spikes in the second difference ----------------------------------------
const clicks = [];
for (const [name, x] of [['L', L], ['R', R]]) {
  const half = Math.round(0.004 * sr);
  const d2 = new Float32Array(N);
  for (let i = 2; i < N; i++) d2[i] = x[i] - 2 * x[i - 1] + x[i - 2];
  let sum = 0;
  for (let i = 0; i < 2 * half; i++) sum += d2[i] ** 2;
  for (let i = half; i < N - half; i++) {
    sum += d2[i + half] ** 2 - d2[i - half] ** 2;
    const v = d2[i] ** 2;
    if (Math.abs(d2[i]) > 0.08 && v > 40 * Math.max(1e-9, (sum - v) / (2 * half - 1))) clicks.push([name, (i / sr).toFixed(4), d2[i].toFixed(3)]);
  }
}
let maxStep = 0, maxStepAt = 0;
for (let i = 1; i < N; i++) {
  const s = Math.max(Math.abs(L[i] - L[i - 1]), Math.abs(R[i] - R[i - 1]));
  if (s > maxStep) { maxStep = s; maxStepAt = i / sr; }
}
const drumTimes = events.filter((e) => e.type === 'drum' || e.type === 'impact').map((e) => e.t); // claps burst for 30 ms
const artifacts = clicks.filter(([, t]) => !drumTimes.some((d) => t >= d - 0.001 && t < d + 0.03));
console.log(`\nclick detector: ${clicks.length} isolated spikes, ${clicks.length - artifacts.length} of them drum transients, ${artifacts.length} unexplained${artifacts.length ? ' ' + JSON.stringify(artifacts.slice(0, 12)) : ''}`);
console.log(`largest sample-to-sample step ${maxStep.toFixed(3)} at ${maxStepAt.toFixed(3)} s`);

// --- state() sanity ---------------------------------------------------------------------------
let stateBad = 0;
for (let i = 0; i <= 138 * 60; i++) {
  const s = music.state(i / 60);
  for (const v of Object.values(s)) if (!Number.isFinite(v)) stateBad++;
}
const t1 = performance.now();
for (let i = 0; i < 100000; i++) music.state((i % 8280) / 60);
console.log(`state(): ${stateBad} non-finite values; ${((performance.now() - t1) / 100).toFixed(2)} us per call; e.g. T=66.5 ${JSON.stringify(music.state(66.5), (k, v) => (typeof v === 'number' ? +v.toFixed(2) : v))}`);

// --- pictures --------------------------------------------------------------------------------
if (!('no-png' in flags)) {
  const W = 1800, H = 900;
  const lines = EM.ACTS.slice(1).map((a) => `drawbox=x=${Math.round((a.start / seconds) * W)}:y=0:w=1:h=${H}:color=white@0.45:t=fill`).join(',');
  const pic = (args, filter, file) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args, '-i', wavPath, '-filter_complex', filter, '-frames:v', '1', join(OUT, file)]);
  pic([], `showspectrumpic=s=${W}x${H}:mode=combined:color=intensity:scale=log:fscale=log:drange=90:legend=0,${lines}`, 'spectrogram.png');
  pic([], `showwavespic=s=${W}x300:split_channels=1:colors=0x8fd0ff|0xffb070,${lines.replaceAll(`h=${H}`, 'h=300')}`, 'waveform.png');
  console.log(`\n${join(OUT, 'spectrogram.png')}\n${join(OUT, 'waveform.png')}`);
  if (flags.zoom) {
    const [a, b] = flags.zoom.split(',').map(Number);
    pic(['-ss', String(a), '-t', String(b - a)], `showspectrumpic=s=1600x800:mode=combined:color=intensity:scale=log:fscale=log:drange=90:legend=1:start=20:stop=20000`, `zoom_${a}_${b}.png`);
    console.log(join(OUT, `zoom_${a}_${b}.png`));
  }
}

// --- the same render inside headless Chrome, through the engine's worker path ----------------
if ('browser' in flags) {
  const { launch } = await import('./cdp.mjs');
  const browser = await launch({ width: 640, height: 360 });
  try {
    await browser.goto(`${pathToFileURL(join(ROOT, 'dev.html')).href}?harness=1&only=none`);
    await browser.eval('new Promise((r) => { const w = () => (window.EM && EM.harness ? r() : setTimeout(w, 20)); w(); })');
    await browser.eval('EM.harness.ready');
    const ms = await browser.eval('(async () => { const t = performance.now(); await EM.harness.music().prepare(); return performance.now() - t; })()', { timeout: 600000 });
    const b64 = await browser.eval('EM.harness.wav()', { timeout: 600000 });
    const chrome = Buffer.from(b64, 'base64');
    let worst = 0;
    for (let i = 44; i < Math.min(chrome.length, wav.length); i += 2) worst = Math.max(worst, Math.abs(chrome.readInt16LE(i) - wav.readInt16LE(i)));
    console.log(`\nChrome (engine worker path): ${ms.toFixed(0)} ms to synthesise + measure; ${chrome.length} bytes; max difference from Node ${worst} LSB`);
    const logs = [...browser.logs, ...(await browser.eval('EM.harness.errors'))];
    console.log(logs.length ? `browser console:\n${logs.join('\n')}` : 'browser console: clean');
  } finally {
    await browser.close();
  }
}

// --- --stems[=group,...]: pre-master RMS of each instrument, per act (source patched here only) --
function stems() {
  const hooked = source
    .replace('events.sort(', 'if (globalThis.__solo) events = events.filter(globalThis.__solo);\n      events.sort(')
    .replace('master(out[0], out[1], sr);', 'if (!globalThis.__solo) master(out[0], out[1], sr);');
  const make = new Function(`return (${hooked});`)();
  const groupOf = (e) => e.patch || (e.kind ? (e.kind.startsWith('hat') || e.kind === 'open' ? 'hats' : e.kind) : e.type);
  const all = make();
  let list = [];
  globalThis.__solo = (e) => { list.push(groupOf(e)); return false; };
  all.compose(EM.ACTS);
  const wanted = typeof flags.stems === 'string' ? flags.stems.split(',') : [...new Set(list)];
  console.log(`group      ${EM.ACTS.map((a) => a.id.slice(0, 7).padStart(8)).join('')}    peak   centroid`);
  for (const group of wanted) {
    globalThis.__solo = (e) => groupOf(e) === group;
    const m = make();
    m.compose(EM.ACTS);
    const { left, right, sampleRate } = m.render(44100);
    const row = EM.ACTS.map((act) => {
      let sq = 0;
      const a = act.start * sampleRate, b = (act.start + act.duration) * sampleRate;
      for (let i = a; i < b; i++) sq += 0.5 * (left[i] ** 2 + right[i] ** 2);
      const v = 10 * Math.log10(sq / (b - a) + 1e-20);
      return (v < -90 ? '-' : v.toFixed(0)).padStart(8);
    });
    let diff = 0, sq = 0; // crude brightness: RMS of the first difference over RMS, mapped to Hz
    for (let i = 1; i < left.length; i++) { diff += (left[i] - left[i - 1]) ** 2; sq += left[i] ** 2; }
    const hz = (Math.asin(Math.min(1, Math.sqrt(diff / (sq + 1e-20)) / 2)) * sampleRate) / Math.PI;
    let pk = 0;
    for (let i = 0; i < left.length; i++) pk = Math.max(pk, Math.abs(left[i]), Math.abs(right[i]));
    console.log(`${group.padEnd(11)}${row.join('')}  ${(20 * Math.log10(pk)).toFixed(1).padStart(6)}  ${hz.toFixed(0).padStart(6)} Hz`);
  }
}
