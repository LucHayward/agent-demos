// Is a video safe for photosensitive viewers? Counts flashes the way WCAG 2.1 (success criterion 2.3.1) defines them:
//   a flash is a pair of opposing changes in relative luminance of 0.1 or more, the darker side below 0.8, or a pair of opposing changes
//   to or from a saturated red. More than three in any one second, over a quarter of any 10° of the visual field, is too many.
//   (WCAG 2.2 measures the change of a red in another colour space.)
// The picture is judged in cells of 1/48 of its width. On the 1024-pixel screen of the definition, 10° is 16 × 12 cells and a quarter of that is 48.
//   node tools/flash.mjs film.mp4 [--list]
import { spawn } from 'node:child_process';
import { parseArgs } from './build.mjs';
const a = parseArgs(process.argv.slice(2)), file = a._[0]; if (!file) { console.error('usage: node tools/flash.mjs film.mp4'); process.exit(2); }
const FPS = 60, W = 48, H = Math.round(W / +(a.aspect || 16 / 9)), N = W * H, WIDE = 16, TALL = Math.min(12, H), QUARTER = 48;
const linear = Float64Array.from({ length: 256 }, (_, i) => (i /= 255) <= 0.04045 ? i / 12.92 : ((i + 0.055) / 1.055) ** 2.4);

// One value followed over time in every cell. A change of `step` or more, measured from the last turning point, is half a flash if it goes the
// other way than the one before.
const follow = (step, counts) => {
  const low = new Float64Array(N).fill(Infinity), high = new Float64Array(N).fill(-Infinity), way = new Int8Array(N), half = Array.from({ length: N }, () => []);
  return {
    half,
    see(k, v, frame, side) {
      if (way[k] <= 0) low[k] = Math.min(low[k], v);                    // while it falls, or before anything has happened, remember the lowest …
      if (way[k] >= 0) high[k] = Math.max(high[k], v);                  // … and while it rises the highest
      if (way[k] <= 0 && v - low[k] >= step && counts(low[k], side)) { way[k] = 1; high[k] = v; half[k].push(frame); }
      else if (way[k] >= 0 && high[k] - v >= step && counts(v, side)) { way[k] = -1; low[k] = v; half[k].push(frame); }
    },
  };
};
const light = follow(0.1, dark => dark < 0.8), red = follow(20, (dark, saturated) => saturated);
const wasRed = new Uint8Array(N), mean = [];
const ff = spawn('ffmpeg', ['-v', 'error', '-i', file, '-an', '-vf', `fps=${FPS},scale=${W}:${H}:flags=area`, '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'inherit'] });
let rest = Buffer.alloc(0), frame = 0;
for await (const chunk of ff.stdout) {
  rest = rest.length ? Buffer.concat([rest, chunk]) : chunk; let at = 0;
  for (; at + 3 * N <= rest.length; at += 3 * N, frame++) {
    let sum = 0;
    for (let k = 0; k < N; k++) {
      const r = linear[rest[at + 3 * k]], g = linear[rest[at + 3 * k + 1]], b = linear[rest[at + 3 * k + 2]], L = 0.2126 * r + 0.7152 * g + 0.0722 * b, is = r + g + b > 0.02 && r / (r + g + b) >= 0.8;
      sum += L; light.see(k, L, frame); red.see(k, Math.max(0, r - g - b) * 320, frame, is || wasRed[k]); wasRed[k] = is ? 1 : 0;
    }
    mean.push(sum / N);
  }
  rest = rest.subarray(at);
}
// The most half flashes that a quarter of some 10° window saw within one second, for every second starting at a frame.
const worst = ({ half }) => {
  const count = new Uint16Array(N), first = new Uint32Array(N), next = new Uint32Array(N); let most = 0, when = 0; const seconds = new Map();
  for (let f = 0; f < frame; f += 2) {                                 // the second [f, f + FPS)
    let any = false;
    for (let k = 0; k < N; k++) { const h = half[k]; while (next[k] < h.length && h[next[k]] < f + FPS) next[k]++; while (first[k] < next[k] && h[first[k]] < f) first[k]++; count[k] = next[k] - first[k]; any ||= count[k] > most; }
    if (!any && !a.list) continue;
    let here = 0;
    for (let y = 0; y + TALL <= H; y += 2) for (let x = 0; x + WIDE <= W; x += 2) {
      const seen = []; for (let j = 0; j < TALL; j++) for (let i = 0; i < WIDE; i++) seen.push(count[(y + j) * W + x + i]);
      here = Math.max(here, seen.sort((p, q) => q - p)[QUARTER - 1]);
    }
    if (here > most) { most = here; when = f; }
    if (here >= 2) seconds.set(Math.floor(f / FPS), Math.max(here, seconds.get(Math.floor(f / FPS)) || 0));
  }
  return { flashes: most / 2, at: when / FPS, seconds };
};
const steps = mean.slice(1).map((m, i) => Math.abs(m - mean[i])), jump = steps.indexOf(Math.max(...steps)), results = [['general', worst(light)], ['red', worst(red)]];
console.log(`${file}: ${frame} frames, ${(frame / FPS).toFixed(2)} s`);
if (!frame) { console.log('FAIL  no pictures to judge'); process.exit(2); }
for (const [name, r] of results) {
  console.log(`${r.flashes > 3 ? 'FAIL' : 'PASS'}  ${name} flashes: at most ${r.flashes} in any second (limit 3)${r.flashes ? `, from ${r.at.toFixed(2)} s` : ''}`);
  if (a.list) for (const [s, n] of r.seconds) console.log(`        ${String(s).padStart(4)} s: ${n / 2}`);
}
console.log(`      largest change of mean luminance between two frames: ${steps[jump]?.toFixed(3)} at ${((jump + 1) / FPS).toFixed(2)} s`);
process.exit(results.some(([, r]) => r.flashes > 3) ? 1 : 0);
