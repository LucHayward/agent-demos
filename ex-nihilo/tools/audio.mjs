// The soundtrack without a browser: the functions that play in the page, run here into a 24-bit WAV file.
//   node tools/audio.mjs --out=score.wav [--from=0 --to=256] [--rate=48000] [--mode=free --scene=hole --dial=0.9]
//        --stats                 loudness (EBU R 128), true peak and levels, for each act, measured by ffmpeg
//        --spectrogram=file.png  a picture of the sound, by ffmpeg
//        --check                 is it in time, does it go anywhere, is it well played and well balanced? One line for each check;
//                                exits with 1 if any of them fails. "In time" means with the list E.CUES. Whether that list still
//                                fits the pictures, only the pictures can tell.
//        --script=copy.js        another src/engine/40-script.js, to see whether the music follows when a cue moves
import { readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import vm from 'node:vm';
import { parseArgs, ROOT } from './build.mjs';

const { abs, max, min, ceil, floor, round, sqrt, log10, log2, sin, cos, exp, tan, PI } = Math;
const dB = x => 20 * log10(max(1e-9, x)), power = x => 10 * log10(max(1e-18, x));
const range = n => Array.from({ length: n }, (_, k) => k), mean = x => x.reduce((s, y) => s + y, 0) / x.length;
const args = parseArgs(process.argv.slice(2));

// The page's own source: the times it shares with the pictures, then the score.
const E = {}, AUDIO = join(ROOT, 'src/audio'), SCRIPT = resolve(args.script ?? join(ROOT, 'src/engine/40-script.js'));
const SOURCES = [SCRIPT, ...readdirSync(AUDIO).filter(f => f.endsWith('.js')).sort().map(f => join(AUDIO, f))];
for (const file of SOURCES) vm.runInThisContext(`(E => {'use strict';${readFileSync(file, 'utf8')}\n})`, { filename: file })(E);
const CUES = E.CUES;
const ACTS = {
  web: [0, 32], galaxy: [32, 56], hole: [56, 88], planet: [88, 112], land: [112, 144], life: [144, 168], nerve: [168, 192], chip: [192, 216],
  mind: [216, 240], coda: [240, 256],
};

const render = (band, seconds, rate, chunk = rate) => {
  const n = round(seconds * rate), L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i += chunk) { const b = band.block(min(chunk, n - i)); L.set(b.L, i); R.set(b.R, i); }
  return { L, R };
};
const writeWav = (path, { L, R }, rate) => {
  const n = L.length, b = Buffer.alloc(44 + 6 * n), sample = x => max(-8388608, min(8388607, round(x * 8388607)));
  b.write('RIFF', 0); b.writeUInt32LE(36 + 6 * n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(6 * rate, 28); b.writeUInt16LE(6, 32); b.writeUInt16LE(24, 34); b.write('data', 36); b.writeUInt32LE(6 * n, 40);
  for (let i = 0; i < n; i++) { b.writeIntLE(sample(L[i]), 44 + 6 * i, 3); b.writeIntLE(sample(R[i]), 47 + 6 * i, 3); }
  mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, b);
};
const ffmpeg = (...args) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-y', ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.error || r.status) throw new Error(`ffmpeg: ${r.error?.message ?? r.stderr.slice(-800)}`);
  return r.stderr;
};
const measure = (wav, from, seconds) => {
  const log = ffmpeg('-ss', String(from), '-t', String(seconds), '-i', wav, '-filter_complex', 'ebur128=peak=true', '-f', 'null', '-');
  const end = log.slice(log.lastIndexOf('Integrated loudness')), last = re => +(end.match(re)?.[1] ?? NaN);
  const moments = [...log.matchAll(/M:\s*(-?[\d.]+|-inf)\s+S:\s*(-?[\d.]+|-inf)/g)], loudest = k => max(...moments.map(m => +m[k]).filter(Number.isFinite));
  return {
    'LUFS': last(/I:\s+(-?[\d.]+) LUFS/), 'range LU': last(/LRA:\s+(-?[\d.]+) LU/), 'true peak dBTP': last(/Peak:\s+(-?[\d.]+|-inf) dBFS/),
    'loudest 0.4 s': loudest(1), 'loudest 3 s': loudest(2),
  };
};

/* ── listening by numbers ─────────────────────────────────────────────────── */
// Power spectrum of n samples of x from `at`, through a Hann window.
const spectrum = (x, at, n) => {
  const re = Float64Array.from({ length: n }, (_, i) => (x[at + i] ?? 0) * sin(PI * i / n) ** 2), im = new Float64Array(n);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit; if (i < j) [re[i], re[j]] = [re[j], re[i]];
  }
  for (let h = 1; h < n; h <<= 1) for (let k = 0; k < h; k++) {
    const c = cos(PI * k / h), s = -sin(PI * k / h);
    for (let a = k, b = k + h; b < n; a += 2 * h, b += 2 * h) {
      const u = re[b] * c - im[b] * s, v = re[b] * s + im[b] * c; re[b] = re[a] - u; im[b] = im[a] - v; re[a] += u; im[a] += v;
    }
  }
  return Float64Array.from({ length: n / 2 }, (_, k) => re[k] ** 2 + im[k] ** 2);
};
// Level of an octave (or `width` of one) around each of the given frequencies, from a to b seconds, dB.
const octaves = ({ L, R }, a, b, rate, centres, width = 1) => {
  const N = 8192, sums = new Float64Array(N / 2), bin = f => ceil(f * N / rate);
  for (const x of [L, R]) for (let at = round(a * rate); at + N <= min(x.length, b * rate); at += N / 2)
    spectrum(x, at, N).forEach((p, k) => { sums[k] += p; });
  return centres.map(f => power(sums.slice(bin(f / 2 ** (width / 2)), bin(f * 2 ** (width / 2))).reduce((s, p) => s + p, 0)));
};
// Loudness between two moments, LUFS without gating: ITU-R BS.1770 hears less of the bass and more of the top, as the ear does. The filters, for any
// sampling rate, are those of libebur128 (Kokemüller 2011).
const loudness = ({ L, R }, rate) => {
  const biquad = (x, b0, b1, b2, a1, a2) => {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    return x.map(v => { const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; return y1 = y; });
  };
  const weigh = x => {
    const k = tan(PI * 1681.974 / rate), q = k / .70718, high = 1.58486, edge = 1.25872, a0 = 1 + q + k * k;
    const shelf = [high + edge * q + k * k, 2 * (k * k - high), high - edge * q + k * k, 2 * (k * k - 1), 1 - q + k * k].map(x => x / a0);
    const j = tan(PI * 38.1355 / rate), p = j / .500327, c0 = 1 + p + j * j;
    return biquad(biquad(Float64Array.from(x), ...shelf), 1, -2, 1, 2 * (j * j - 1) / c0, (1 - p + j * j) / c0);
  };
  const [l, r] = [L, R].map(weigh), sums = new Float64Array(l.length + 1);
  for (let i = 0; i < l.length; i++) sums[i + 1] = sums[i] + l[i] ** 2 + r[i] ** 2;
  return (a, b) => { const i = max(0, round(a * rate)), n = min(l.length, round(b * rate)); return power((sums[n] - sums[i]) / max(1, n - i)) - .691; };
};
// Where, within 60 ms of t, half-octave bands rise by the most decibels from one 10 ms to the next. Milliseconds from t.
const onset = (mono, t, rate) => {
  const wide = 1 << round(log2(.01 * rate));
  const bands = at => {
    const b = new Float64Array(16); spectrum(mono, at, wide).forEach((p, k) => { if (k) b[floor(2 * log2(k))] += p * (512 / wide) ** 2; });
    return b.map(p => log2(.05 + p));
  };
  let best = 0, when = 0;
  for (let ms = -60; ms <= 60; ms++) {
    const at = round((t + ms / 1000) * rate), before = bands(at - wide), rise = bands(at).reduce((s, x, k) => s + max(0, x - before[k]), 0);
    if (rise > best) { best = rise; when = ms; }
  }
  return when;
};
// Two poles of high-pass. At 150 Hz it is what small speakers leave of a sound.
const highpass = (x, f, rate) => {
  const k = 1 - exp(-2 * PI * f / rate); let a = 0, b = 0;
  return x.map(v => { a += k * (v - a); v -= a; b += k * (v - b); return v - b; });
};
// Pick the tune out of the finished mix: how strongly each pitch is supported by its first eight harmonics, in a whitened spectrum, and the
// smoothest strong path through that (harmonic summation as in Salamon & Gómez 2012, then Viterbi's algorithm). One pitch every 50 ms.
const pickTune = (mono, from, to, rate) => {
  const N = 8192 * max(1, round(rate / 48000)), HOP = .05, LOW = 45, FIFTHS = 5, P = 53 * FIFTHS + 1, back = [];
  let cost = new Float64Array(P);
  for (let t = from; t < to; t += HOP) {
    const mag = spectrum(mono, round(t * rate) - N / 2, N).map(sqrt), sums = new Float64Array(N / 2 + 1);
    mag.forEach((x, k) => { sums[k + 1] = sums[k] + x; });
    const white = mag.map((x, k) => {
      const a = floor(k / 1.35), b = min(N / 2, ceil(k * 1.35) + 1); return sqrt(x * (b - a) / (sums[b] - sums[a] + 1e-9)) * min(1, x / .002) ** .3;
    });
    const salience = Float64Array.from({ length: P }, (_, p) => {
      const f0 = 440 * 2 ** ((LOW + p / FIFTHS - 69) / 12); let sum = 0;
      for (let h = 1; h <= 8; h++) { const k = floor(h * f0 * N / rate); if (k + 1 < N / 2) sum += .82 ** (h - 1) * max(white[k], white[k + 1]); }
      return sum;
    });
    const top = max(...salience), next = new Float64Array(P).fill(-Infinity), came = new Int32Array(P);
    for (let p = 0; p < P; p++) {
      for (let q = max(0, p - 12 * FIFTHS); q <= min(P - 1, p + 12 * FIFTHS); q++) {
        const leap = abs(p - q) / FIFTHS, c = cost[q] - (leap < .3 ? 0 : .25 + .03 * leap); if (c > next[p]) { next[p] = c; came[p] = q; }
      }
      next[p] += salience[p] / top;
    }
    cost = next; back.push(came);
  }
  const path = []; let p = cost.indexOf(max(...cost));
  for (let k = back.length - 1; k >= 0; k--) { path[k] = LOW + p / FIFTHS; p = back[k][p]; }
  return path;
};
// 1 for two stretches of n samples that are the same but for their loudness, 0 for strangers.
const likeness = (x, a, b, n) => {
  let both = 0, one = 0, two = 0; for (let i = 0; i < n; i++) { both += x[a + i] * x[b + i]; one += x[a + i] ** 2; two += x[b + i] ** 2; }
  return both / sqrt(one * two + 1e-20);
};

/* ── the checks ───────────────────────────────────────────────────────────── */
// Each group gets the whole film as sound and as notes, and reports: what it is about, whether that is right, what was measured, what was wanted.
const list = (x, digits = 1) => x.map(v => v.toFixed(digits)).join(', ');

function machine({ sound: { L, R }, mono, band, rate, sum }, report) {
  band.seek(176); const whole = band.block(6 * rate); band.seek(176); const parts = render(band, 6, rate, 1777);
  const differ = sum(i => +(whole.L[i] !== parts.L[i] || whole.R[i] !== parts.R[i]), 0, 6 * rate);
  report('rendered in chunks of 1777 samples, as the page plays it', !differ, `${differ} samples differ`, '0');
  // Starting in the middle must sound as if one had been there all along. By the second, because the fourth act begins in the dark, where three
  // voices hold one high A, and how they beat against each other is chance.
  const level = (x, a) => power(sum(i => x.L[i] ** 2 + x.R[i] ** 2, a, a + rate) + 1e-9);
  const drifts = Object.values(ACTS).slice(1).flatMap(([t]) => {
    band.seek(t); const b = band.block(4 * rate);
    return range(4).map(k => abs(level(b, k * rate) - level({ L, R }, (t + k) * rate)));
  });
  report('level of each act, begun at its start against played through', max(...drifts) < 1.5, `within ${max(...drifts).toFixed(2)} dB`, 'within 1.5 dB');
  const offset = dB(max(abs(sum(i => L[i])), abs(sum(i => R[i]))) / L.length);
  report('DC offset', offset < -70, `${offset.toFixed(0)} dBFS`, 'below -70');
  const left = sum(i => L[i] ** 2), right = sum(i => R[i] ** 2), both = sum(i => L[i] * R[i]) / sqrt(left * right);
  const loss = power(2 * sum(i => mono[i] ** 2) / (left + right));
  report('left-right correlation, and loss in mono', both > .3 && loss > -2, `${both.toFixed(2)}, ${loss.toFixed(1)} dB`, 'above 0.3, above -2 dB');
}

function inTime({ mono, notes, band, rate }, report) {
  const { bang, passes, dark: [, dark], sunrise, cloud: [inside], rainbow, splash, divisions, spikes, clock, layers, loss, words } = CUES;
  const HITS = [bang, 32, ...passes.slice(0, 2), 74, sunrise, 128, splash, ...divisions, ...spikes, 192, 200, 208, 240, 250];
  const late = HITS.map(t => onset(mono, t, rate));
  report(`what is heard at ${HITS.join(', ')} s`, late.every(x => abs(x) <= 10), `${late.join(', ')} ms from the cut`, 'within 10 ms');
  // Every moment on the list has its note. The processor's edges are counted here in steps of 10 µs from the speed at which the picture runs it,
  // up to 35 a second; after that they are a tone.
  const edges = [...clock.edges]; let phase = 0, ticks = 0;
  for (let t = clock.from, speed = 0; speed < 35; t += 1e-5) {
    if (phase >= ticks) { edges.push(t); ticks++; }
    speed = clock.hertz * exp(clock.growth * (t - clock.from)); phase += 1e-5 * speed;
  }
  const light = range(8).flatMap(bar => layers.map(t => 220 + 2 * bar + t));                  // light runs through the network from 220 to 236 s
  const played = (voice, t) => notes.some(n => n.i === voice && abs(n.t - t) < .002);
  const moments = Object.entries({
    blast: [bang], taiko: passes, ondes: passes.slice(0, 2), bell: [sunrise], splash: [splash], bubble: divisions, snap: spikes,
    horns: clock.edges, tick: edges, glass: light, piano: [words],
  });
  const missing = moments.flatMap(([voice, times]) => times.filter(t => !played(voice, t)).map(t => `${voice} ${t.toFixed(2)}`));
  if (!notes.some(n => n.i === 'glass' && n.t > rainbow && n.t < rainbow + .2)) missing.push('rainbow');
  const over = (t, late) => !notes.some(n => /organ|choir|horns|strings/.test(n.i) && n.t < t - .01 && n.t + n.d > t + late);
  if (!over(dark, .05)) missing.push('the end of the organ');
  if (!over(inside, .25)) missing.push('the end of the fall');
  // The pictures take these as hits, whether a drum is heard there or not: light follows them.
  const seen = band.follow(band.programme('tour')), flashes = [bang, ...passes.slice(0, 2), sunrise, splash, ...divisions, ...spikes];
  missing.push(...flashes.filter(t => seen(t + .02).hit - seen(t - .02).hit < .2).map(t => `a hit for the pictures at ${t.toFixed(2)}`));
  const count = 3 + flashes.length + moments.reduce((s, [, times]) => s + times.length, 0);
  report('notes at the moments listed in E.CUES', !missing.length, missing.length ? `missing: ${missing.join(', ')}` : `all ${count}`, 'all');
  // The piano is as wrong as the network was: its mean error in each two seconds against the recorded loss. And it tells the same story. Where the
  // loss leaps up the network was given a second picture, and a pianist who was nearly right is thrown off before it comes right for good.
  const lossAt = t => {
    const k = max(0, loss.findLastIndex(([s]) => s <= t)), [a, x] = loss[k], [b, y] = loss[k + 1] ?? loss[k];
    return b > a ? x + (y - x) * (t - a) / (b - a) : x;
  };
  const spans = range(12).map(k => notes.filter(n => n.off !== undefined && n.t >= 216 + 2 * k && n.t < 218 + 2 * k)).filter(s => s.length > 1);
  const errors = spans.map(s => mean(s.map(n => abs(n.off)))), losses = spans.map(s => mean(s.map(n => lossAt(n.t))));
  const rank = x => x.map(v => x.filter(w => w < v).length), [a, b] = [errors, losses].map(rank), n = a.length;
  const follow = 1 - 6 * a.reduce((s, r, k) => s + (r - b[k]) ** 2, 0) / (n ** 3 - n);
  const leaps = loss.slice(1).map(([t, x], k) => [t, (x - loss[k][1]) / (loss[0][1] - loss.at(-1)[1])]);
  const [second, leap] = leaps.reduce((p, q) => q[1] > p[1] ? q : p), twice = leap > .1;
  const off = (from, to) => mean(notes.filter(n => n.off !== undefined && n.t >= from && n.t < to).map(n => abs(n.off)));
  const [first, near, thrown, last] = [off(216, 219), off(second - 2, second), off(second, second + 1.2), off(232, 240)];
  const between = twice ? `${near.toFixed(2)} before the second picture at ${second} s, ${thrown.toFixed(2)} after it` : 'no second picture in this recording';
  const right = follow > .9 && first > 2 && last < .1 && (!twice || near < .6 && thrown > 2 * near);
  report('how wrong the piano is: rank correlation with the training loss, and semitones', right,
    `${follow.toFixed(2)}; ${first.toFixed(1)}, ${between}, ${last.toFixed(2)}`, 'above 0.9; above 2, below 0.6, more than twice that, below 0.1');
}

function goesSomewhere({ sound, mono, notes, rate, sum, loud, alone }, report) {
  const { bang, sunrise, cloud: [inside], splash, spikes, words } = CUES, first = loud(0, 1), breath = loud(bang - 1, bang - .1);
  const blast = max(...range(40).map(k => loud(bang + k / 100, bang + k / 100 + .4))), opening = [first, breath, blast];
  report('the first second, the second before the bang, and the bang', first > -27 && blast - breath > 12, `${list(opening)} LUFS`, 'above -27; 12 dB apart');
  const gaps = [[bang - .045, bang - .008], [191.55, 191.95], [255.96, 256]].map(([a, b]) => loud(a, b));
  report(`the silences before ${bang} s and 192 s, and at the end`, max(...gaps) < -55, `${list(gaps, 0)} LUFS`, 'below -55');
  // A build-up can easily end up louder than what it builds up to. The loudest 0.3 s after each arrival against the loudest in the second before.
  const ARRIVALS = [bang, 74, sunrise, 128, splash, ...spikes, 192, 200, 208, 232, 240, 250];
  const energy = (x, t) => power(sum(i => x[i] ** 2, round(t * rate), round((t + .3) * rate)));
  const loudest = (x, from, to) => max(...range(round(10 * (to - from)) + 1).map(k => energy(x, from + k / 10)));
  const rises = [40, 150].map(f => highpass(mono, f, rate)).map(x => ARRIVALS.map(t => loudest(x, t, t + .3) - loudest(x, t - 1, t - .3)));
  const least = rises.map(r => min(...r)), told = rises.map((r, k) => `at least ${least[k].toFixed(1)} dB louder (${ARRIVALS[r.indexOf(least[k])]} s)`);
  report(`arrivals at ${ARRIVALS.join(', ')} s against the second before, on full range and on a laptop`, min(...least) > 0, told.join(', '), 'louder');
  const high = t => max(...octaves(sound, t, t + .8, rate, [2000, 4000, 8000])), swallowed = high(inside + .3) - high(inside - 1);
  report(`the cloud at ${inside} s swallows what lies above 1.4 kHz`, swallowed < -10, `${swallowed.toFixed(1)} dB`, 'below -10 dB');
  const tens = range(229).map(k => [k, loud(k, k + 10)]).sort((a, b) => b[1] - a[1])[0], finale = loud(240, 250);
  const against = `${finale.toFixed(1)} LUFS, ${tens[1].toFixed(1)} from ${tens[0]} s`;
  report('the finale, against the loudest ten seconds before it', finale > tens[1] + 1, against, 'louder by 1 dB');
  // Do the two great tunes lead up to something? The loudness of about every two seconds, up to the held breath and up to the last chord.
  const steps = (from, to, n) => range(n).map(k => loud(from + k * (to - from) / n, from + (k + 1) * (to - from) / n));
  const climbs = [steps(128, splash - .3, 7), [...steps(241, 249, 4), loud(250.2, 251)]], way = climbs.map(x => list(x)).join('; ');
  const climbing = x => x.at(-1) - x[0] > 1.5 && x.every((v, k) => !k || v > x[k - 1] - .4);
  report('the evening theme up to the held breath, the finale up to its last chord', climbs.every(climbing), `${way} LUFS`,
    'up by 1.5 dB, no step down by 0.4');
  const [left, right] = [sound.L, sound.R].map(x => highpass(x, 150, rate)), laptop = loudness({ L: left, R: right }, rate);
  const drop = [laptop(184, 191.4), laptop(192, 200), laptop(200, 208)], taller = drop[1] > drop[0] + 1.5 && drop[2] > drop[1] + .5;
  report('the drop on a laptop: build-up, first eight seconds, full machine', taller, `${list(drop)} LUFS`, 'up by 1.5 dB, and by 0.5');
  // Loudness range after EBU Tech 3342: three-second windows, without the quietest tenth and the loudest twentieth.
  const threes = range(2531).map(k => loud(k / 10, k / 10 + 3)).filter(x => x > -70), gate = power(mean(threes.map(x => 10 ** (x / 10)))) - 20;
  const kept = threes.filter(x => x > gate).sort((a, b) => a - b), reach = kept[round(.95 * (kept.length - 1))] - kept[round(.1 * (kept.length - 1))];
  report('loudness range of the film', reach > 12, `${reach.toFixed(1)} LU`, 'above 12');
  // The last D against everything that still rings: in its own octave, and over the whole range in its first 0.3 s.
  const fall = loud(words - 1.9, words - 1.1) - loud(250.2, 251), last = n => n.t === words, at = words - 252;
  const [key, rest] = [last, n => !last(n)].map(who => alone(notes.filter(who), 252, 256));
  const [octave, whole] = [x => octaves(x, at, at + .6, rate, [2349])[0], x => loudness(x, rate)(at, at + .3)].map(f => f(key) - f(rest));
  const ending = `${fall.toFixed(1)} dB at its end; ${octave.toFixed(0)} dB in its octave, ${whole.toFixed(1)} dB over all`;
  report('the last chord holds, and the last D is heard over it', fall > -4 && octave > 10 && whole > 2, ending, 'above -4; above 10, above 2');
}

function wellPlayed({ sound, notes, rate, alone }, report) {
  const tunes = notes.filter(n => /violins|ondes|lead|trumpets/.test(n.i) && n.d > .4), change = (a, b) => 40 * log10(b / a);       // loudness is v squared
  const alive = tunes.filter(n => abs(change(n.v, n.to ?? n.v)) > .5).length;
  const phrase = notes.filter(n => n.i === 'violins' && n.t >= 128 && n.t < 136 && n.m <= 77).map(n => n.v);
  const span = change(min(...phrase), max(...phrase));
  const told = `${alive} of ${tunes.length}; ${span.toFixed(1)} dB`;
  report('held notes of the tunes that end over 0.5 dB louder or softer than they began; range of one phrase', alive > .75 * tunes.length && span > 5,
    told, 'above 75 %; above 5 dB');
  const drums = [[128, 7], [240, 5]].flatMap(([from, bars]) => {
    const { L } = alone(notes.filter(n => /taiko|tom/.test(n.i)), from, from + 2 * bars), bar = 2 * rate;
    return range(bars - 1).map(k => likeness(L, k * bar, (k + 1) * bar, bar));
  });
  report('drums, each bar against the one before', max(...drums) < .7, `correlation ${min(...drums).toFixed(2)} to ${max(...drums).toFixed(2)}`, 'below 0.7');
  const big = n => n.i === 'taiko' && (n.t >= 128 && n.t < 142 || n.t > 178 && n.t < 191 || n.t >= 240 && n.t < 250);
  const sizes = [26, 33, 40].map(m => notes.filter(n => big(n) && n.m === m).length);
  report('strokes on the three great drums, large to small', min(...sizes) > 10, sizes.join(', '), 'more than 10 on each');
  // What goes missing with the trumpets, in the third of an octave where they matter most? When the violins covered them it was 1 dB.
  const thirds = range(15).map(k => 400 * 2 ** (k / 3)), without = octaves(alone(notes.filter(n => n.i !== 'trumpets'), 244, 250), 0, 6, rate, thirds, 1 / 3);
  const gap = max(...octaves(sound, 244, 250, rate, thirds, 1 / 3).map((x, k) => x - without[k]));
  report('the trumpets of the finale: what their best third of an octave loses without them', gap > 1.5, `${gap.toFixed(1)} dB`, 'above 1.5 dB');
  const keys = [38, 50, 62, 69, 76, 81, 88, 93, 98].map(m => loudness(alone([{ id: 1, i: 'piano', t: 1, m, d: 2, v: .6 }], 0, 2), rate)(1, 1.4));
  report('one touch on the piano, on keys from D2 to D7', max(...keys) - min(...keys) < 6, `${list(keys)} LUFS`, 'within 6 dB');
}

function wellBalanced({ sound, mono, notes, rate }, report) {
  const tuttis = [['planet', 92, 107], ['land', 128, 142], ['coda', 240, 250]].map(([name, a, b]) => {
    const [low, middle, high] = octaves(sound, a, b, rate, [125, 500, 4000]); return { name, low: low - middle, high: high - middle };
  });
  const told = tuttis.map(({ name, low, high }) => `${name} ${low.toFixed(1)}, ${high.toFixed(1)} dB`).join('; ');
  const even = ({ low, high }) => low > -8 && high < -7 && high > -13;
  report('the full orchestra around 125 Hz and 4 kHz, against 500 Hz', tuttis.every(even), told, 'above -8; -7 to -13');
  // From the notes: nothing held may rub a semitone or a minor ninth against anything else held, except the piano that is still learning.
  const HELD = /strings|violins|horns|trumpets|choir|air|organ|pedal|ondes|lead|sub|piano/, rub = (a, b) => [1, 13].includes(abs(round(a.m) - round(b.m)));
  const held = notes.filter(n => HELD.test(n.i) && n.d > .5 && !(abs(n.off) > .3)).sort((a, b) => a.t - b.t);
  const rubs = held.flatMap((a, i) => held.slice(i + 1).filter(b => b.t < a.t + a.d - .5 && rub(a, b)).map(b => `${b.t.toFixed(1)} s`));
  report('semitones between held notes', rubs.length <= 8, `${rubs.length} (${[...new Set(rubs)].join(', ')})`, 'at most 8, on purpose');
  // From the sound: is the tune what stands out?
  const TUNES = {
    galaxy: ['ondes', 34, 55], planet: ['horns', 92, 107], land: ['violins', 128, 142], chip: ['lead', 200, 212], mind: ['piano', 232, 240],
    coda: ['violins', 240, 252],
  };
  const away = (a, b) => { const x = ((a - b) % 12 + 12) % 12; return min(x, 12 - x); };     // semitones, whatever the octave
  const found = Object.entries(TUNES).map(([name, [who, from, to]]) => {
    const tune = notes.filter(n => n.i === who && n.m >= 48 && n.t < to && n.t + n.d > from);
    const hits = pickTune(mono, from, to, rate).flatMap((m, k) => {
      const t = from + .05 * k, now = tune.filter(n => t >= n.t + .04 && t < n.t + n.d); return now.length ? [now.some(n => away(m, n.m) <= .5)] : [];
    });
    return { name, share: 100 * hits.filter(Boolean).length / hits.length };
  });
  const shares = found.map(({ name, share }) => `${name} ${share.toFixed(0)} %`).join(', ');
  report('the tune, picked out of the mix by pitch tracking, has the right note', found.every(x => x.share >= 75), shares, 'at least 75 % of the time');
}

function endlessBeds({ band, rate }, report) {
  // Each act with both ends of the slider that its bed listens to.
  const DIALS = {
    web: [-2, 5], galaxy: [.15, 1], hole: [0, .998], planet: [0, 60], land: [.2, 5], life: [0, 1.5], nerve: [0, 100], chip: [-1, 6],
    mind: [CUES.loss.at(-1)[1], CUES.loss[0][1] / 2],
  };
  const BEDS = Object.keys(DIALS);
  const hear = (id, dial, seconds) => { band.seek(8, band.programme('free', id, dial)); return render(band, seconds, rate); };
  const levels = BEDS.map(id => {
    const loud = loudness(hear(id, undefined, 80), rate), short = range(77).map(k => loud(k, k + 3)).sort((a, b) => a - b);
    return { lufs: loud(0, 80), moves: short[73] - short[4] };
  });
  const told = `${list(levels.map(x => x.lufs))} LUFS; ${list(levels.map(x => x.moves))} LU`;
  const right = ({ lufs, moves }) => lufs > -27 && lufs < -20 && moves > 4;
  report(`beds of ${BEDS.join(', ')}: loudness, and how much it moves`, levels.every(right), told, '-27 to -20; above 4');
  // Ten minutes of pages. How much of each could already be heard, in the same place, on one of the 24 pages before it?
  const heard = BEDS.map(id => {
    const book = band.programme('free', id), pages = range(75).map(k => new Set(book.page(k).map(n => `${n.i} ${round(50 * (n.t - 8 * k))} ${round(n.m)}`)));
    const share = (a, b) => { let both = 0; for (const note of a) both += b.has(note); return both / a.size; };
    return pages.slice(24).map((page, k) => max(...pages.slice(k, k + 24).map(old => share(page, old))));
  });
  const again = heard.flat().filter(x => x === 1).length, much = heard.map(x => 100 * mean(x)), found = `${list(much, 0)} %; ${again} pages came back whole`;
  report('notes of a page that were in the same place on one of the 24 before', !again && max(...much) < 90, found, 'below 90 %; none');
  const thirds = range(24).map(k => 50 * 2 ** (k / 3)), turned = BEDS.map(id => {
    const [a, b] = DIALS[id].map(dial => octaves(hear(id, dial, 16), 0, 16, rate, thirds)); return mean(a.map((x, k) => abs(x - b[k])));
  });
  report('what the slider of each act does to its bed, from one end to the other', min(...turned) > 1, `${list(turned)} dB per band`, 'above 1');
}

function check(sound, rate) {
  const { L, R } = sound, band = E.score.orchestra(rate), notes = band.notes, results = [];
  const sum = (f, a = 0, b = L.length) => { let s = 0; for (let i = a; i < b; i++) s += f(i); return s; };
  // The same band, playing only some of its notes, or others altogether.
  const alone = (chosen, from, to) => {
    const all = [...notes]; notes.splice(0, Infinity, ...chosen); band.seek(from);
    const heard = render(band, to - from, rate); notes.splice(0, Infinity, ...all); return heard;
  };
  const film = { sound, rate, band, notes, sum, alone, mono: L.map((x, i) => (x + R[i]) / 2), loud: loudness(sound, rate) };
  for (const group of [machine, inTime, goesSomewhere, wellPlayed, wellBalanced, endlessBeds])
    group(film, (name, pass, measured, wanted) => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}: ${measured} (${wanted})`); });
  const passed = results.filter(Boolean).length; console.log(`${passed} of ${results.length}`);
  return passed === results.length;
}

/* ── command line ─────────────────────────────────────────────────────────── */
const rate = +(args.rate ?? 48000), from = +(args.from ?? 0), to = +(args.to ?? 256);
if (args.check && (from || to < 256 || args.mode)) throw new Error('--check needs the whole film');
const out = resolve(args.out ?? join(ROOT, `.work/score/tmp-${process.pid}.wav`)), band = E.score.orchestra(rate), began = performance.now();
band.seek(from, band.programme(args.mode ?? 'tour', args.scene, args.dial === undefined ? undefined : +args.dial));
const sound = render(band, to - from, rate), took = (performance.now() - began) / 1000, { notes, instruments } = E.score.counts;
const played = args.mode ? '' : `; ${notes} notes, ${instruments} instruments`;
console.log(`${to - from} s of sound in ${took.toFixed(1)} s, ${((to - from) / took).toFixed(0)} times faster than real time${played}`);
if (args.out || args.stats || args.spectrogram) writeWav(out, sound, rate);
if (args.stats) {
  const rows = { all: measure(out, 0, to - from) };
  for (const [name, [t0, t1]] of Object.entries(args.mode ? {} : ACTS)) if (t0 >= from && t1 <= to) rows[name] = measure(out, t0 - from, t1 - t0);
  console.table(rows);
}
const PICTURE = 'aformat=channel_layouts=mono,showspectrumpic=s=1900x800:scale=log:fscale=log:start=20:stop=20000:drange=100:gain=2:color=magma';
if (args.spectrogram) ffmpeg('-i', out, '-lavfi', PICTURE, resolve(args.spectrogram));
if (args.out) console.log(out); else rmSync(out, { force: true });
if (args.check && !check(sound, rate)) process.exit(1);
