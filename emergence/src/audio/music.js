// EMERGENCE soundtrack: a score (compose) and a small offline synthesiser (render).
// The engine copies this factory's source into a Web Worker, so nothing may come from outside it.
(() => {
  'use strict';
  const EM = (window.EM = window.EM || {});

  EM.musicFactory = function () {
    'use strict';

    // ============================================================ basics
    const BEAT = 0.5;          // 120 BPM
    const BAR = 4 * BEAT;      // 2 s
    const STEP = BEAT / 4;     // a sixteenth, 125 ms
    const TAU = 2 * Math.PI;
    const TS = 2048;           // wavetable length
    const SLOT = 2 ** 21;      // oscillator phase units per table slot, chosen so that
    const WRAP = TS * SLOT;    // ... one trip round the table is 2^32, where `| 0` wraps
    const CTRL = 64;           // samples between filter/pitch updates

    const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
    const smooth = (x) => { const t = clamp(x); return t * t * (3 - 2 * t); };
    const unsmooth = (y) => 0.5 - Math.sin(Math.asin(1 - 2 * y) / 3); // the x at which smooth(x) = y
    const curve = (keys, x) => { // straight lines between [x, y] keys
      let k = 1;
      while (k < keys.length - 1 && keys[k][0] < x) k++;
      const [x0, y0] = keys[k - 1], [x1, y1] = keys[k];
      return y0 + (y1 - y0) * clamp((x - x0) / (x1 - x0 || 1));
    };
    const rng = (seed) => {
      let a = seed >>> 0;
      return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    };
    const PITCH = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    const midi = (name) => {
      const [, letter, accidental, octave] = /^([A-G])([#b]?)(\d)$/.exec(name);
      return 12 * (+octave + 1) + PITCH[letter] + (accidental === '#' ? 1 : accidental === 'b' ? -1 : 0);
    };
    const chord = (s) => s.split(' ').map(midi);
    const hz = (m) => 440 * 2 ** ((m - 69) / 12);

    // sine table (values at float32 precision) and the slope from each entry to the next
    const SINE = Array.from({ length: 4097 }, (_, i) => Math.fround(Math.sin((TAU * i) / 4096)));
    const SLOPE = SINE.map((v, i) => SINE[i + 1] - v || 0);
    const sine = (cycles) => { // table sine, argument in cycles
      const x = (cycles - Math.floor(cycles)) * 4096, i = x | 0;
      return SINE[i] + (x - i) * SLOPE[i];
    };
    // tanh by table for the per-sample overdrive: within 1e-7 of Math.tanh and several times faster
    const TANH = Array.from({ length: 12290 }, (_, i) => Math.tanh(i / 1024));
    const tanh = (x) => {
      const a = Math.min(Math.abs(x), 12) * 1024, i = a | 0, y = TANH[i] + (a - i) * (TANH[i + 1] - TANH[i]);
      return x < 0 ? -y : y;
    };

    // ============================================================ instruments (patches)
    // `rev` / `dly` are send levels, `duck` is how hard the kick ducks this voice (sidechain).
    const PATCH = {
      pad:    { unison: 7, detune: 13, width: 0.9, table: 'saw', a: 0.5, r: 0.8, cut0: 1400, cut1: 3200, tau: 1.2, q: 0.6, lfo: 0.12, chorus: 1, gain: 0.11, rev: 0.4, dly: 0, duck: 0.55 },
      organ:  { unison: 3, detune: 5, width: 0.7, table: 'organ', a: 0.35, r: 0.7, cut0: 3800, cut1: 3800, tau: 1, q: 0.5, trem: 0.13, chorus: 0.7, gain: 0.12, rev: 0.6, dly: 0, duck: 0 },
      choir:  { unison: 5, detune: 17, width: 1, table: 'saw', a: 0.45, r: 1.1, formants: [[820, 1], [1180, 0.62], [2850, 0.32]], chorus: 1, gain: 0.2, rev: 0.65, dly: 0, duck: 0.35 },
      lead:   { unison: 5, detune: 11, width: 0.55, table: 'saw', sub: 0, a: 0.012, d: 0.4, s: 0.75, r: 0.2, cut: 2600, cutEnv: 4600, fa: 0.01, fd: 0.35, q: 0.9, vib: 13, gain: 0.19, rev: 0.32, dly: 0.22, duck: 0.12 },
      voice:  { unison: 3, detune: 7, width: 0.35, table: 'warm', sub: 0.2, a: 0.05, d: 0.6, s: 0.85, r: 0.3, cut: 2300, cutEnv: 1400, fa: 0.08, fd: 0.6, q: 0.8, vib: 17, gain: 0.2, rev: 0.42, dly: 0.2, duck: 0 },
      brass:  { unison: 5, detune: 14, width: 0.75, table: 'saw', sub: 0.25, a: 0.09, d: 0.7, s: 0.8, r: 0.35, cut: 420, cutEnv: 2300, fa: 0.16, fd: 1.1, q: 0.8, scoop: -0.4, vib: 6, gain: 0.17, rev: 0.45, dly: 0, duck: 0.3 },
      bass:   { unison: 2, detune: 8, width: 0.15, table: 'saw', sub: 0.85, a: 0.006, d: 0.18, s: 0.65, r: 0.05, cut: 160, cutEnv: 1100, fa: 0.001, fd: 0.11, q: 1.1, drive: 2.2, gain: 0.23, rev: 0, dly: 0, duck: 0.75 },
      deep:   { unison: 3, detune: 7, width: 0.6, table: 'warm', sub: 1, a: 0.5, d: 1, s: 0.9, r: 0.25, cut: 150, cutEnv: 260, fa: 1, fd: 2, q: 0.9, drive: 1.6, gain: 0.12, rev: 0.12, dly: 0, duck: 0.5 },
      acid:   { unison: 1, detune: 0, width: 0, table: 'saw', sub: 0, a: 0.003, d: 0.12, s: 0.45, r: 0.03, cut: 420, cutEnv: 1800, fa: 0.001, fd: 0.085, q: 5.5, drive: 1.8, gain: 0.09, rev: 0.12, dly: 0.3, duck: 0.4 },
      stab:   { unison: 3, detune: 9, width: 0.55, table: 'saw', sub: 0, a: 0.002, d: 0.16, s: 0, r: 0.1, cut: 700, cutEnv: 6000, fa: 0.001, fd: 0.09, q: 1.3, gain: 0.2, rev: 0.22, dly: 0.45, duck: 0.35 },
      glass:  { ratio: 3.5, index: 2.2, indexTau: 0.09, decay: 0.45, gain: 0.05, rev: 0.6, dly: 0.35, duck: 0 },
      chime:  { ratio: 1.41, index: 1.7, indexTau: 0.5, decay: 1.1, gain: 0.07, rev: 0.7, dly: 0.2, duck: 0 },
      mallet: { ratio: 3.98, index: 1.1, indexTau: 0.025, decay: 0.2, gain: 0.16, rev: 0.25, dly: 0.25, duck: 0.15 },
      blip:   { ratio: 2, index: 0.7, indexTau: 0.015, decay: 0.028, gain: 0.08, rev: 0.15, dly: 0.45, duck: 0 },
      harp:   { t60: 1.8, damp: 0.2, soft: 0.5, gain: 0.18, rev: 0.45, dly: 0.2, duck: 0.2 },
      spark:  { t60: 1.1, damp: 0.05, soft: 0.9, gain: 0.1, rev: 0.55, dly: 0.4, duck: 0 },
    };

    // Percussion synthesised once per render: [f0, f1, pitch tau, amp tau, second partial, noise, noise Hz, noise Q, noise tau, attack]
    const PERC = {
      tom:    [190, 92, 0.05, 0.16, 1.5, 0.25, 1400, 0.8, 0.02, 0.001],
      timp:   [98, 73.4, 0.07, 0.55, 1.5, 0.45, 420, 0.6, 0.07, 0.002],
      conga:  [345, 250, 0.018, 0.085, 1.59, 0.12, 2200, 1, 0.008, 0.001],
      wood:   [1180, 1100, 0.008, 0.028, 2.43, 0.1, 3200, 1.5, 0.004, 0.0005],
      rim:    [1720, 1640, 0.01, 0.016, 0, 0.9, 3400, 2.5, 0.007, 0.0005],
      shaker: [0, 0, 1, 0.001, 0, 1, 6800, 1.6, 0.045, 0.022],
      heart:  [78, 43, 0.03, 0.13, 0, 0, 100, 1, 0.01, 0.004],
      tick:   [3900, 3900, 1, 0.006, 0, 0.5, 4100, 7, 0.006, 0.0005],
    };

    // ============================================================ score
    let events = [], kicks = [], snares = [], hats = [], length = 138, R = rng(1);
    let energy = [[0, 0], [138, 0]];
    const sync = {};

    const add = (type, t, opts) => events.push({ type, t: Math.max(0, t), ...opts });
    const pad = (t, dur, notes, o = {}, patch = 'pad') => add('pad', t, { patch, ...PATCH[patch], ...o, notes: chord(notes), dur });
    const organ = (t, dur, notes, o) => pad(t, dur, notes, o, 'organ');
    const choir = (t, dur, notes, o) => pad(t, dur, notes, o, 'choir');
    const note = (type, patch, t, m, o) => add(type, t, { patch, ...PATCH[patch], ...o, m: typeof m === 'string' ? midi(m) : m });
    const synth = (patch, t, m, dur, o = {}) => note('synth', patch, t, m, { ...o, dur });
    const bell = (patch, t, m, o = {}) => note('bell', patch, t, m, o);
    const pluck = (patch, t, m, dur, o = {}) => note('pluck', patch, t, m, { ...o, dur });

    // drums also feed the lists that drive state(T)
    const hit = (kind, t, o) => add('drum', t, { kind, pan: 0, rev: 0.06, dly: 0, duck: 0, ...o });
    const kick = (t, v = 1) => { hit('kick', t, { gain: 0.46 * v, rev: 0.02 }); kicks.push([t, v]); };
    const snare = (t, v = 1) => { hit('snare', t, { gain: 0.45 * v, rev: 0.18 }); snares.push([t, v]); };
    const clap = (t, v = 1) => { hit('clap', t, { gain: 0.62 * v, rev: 0.28 }); snares.push([t, v]); };
    const hat = (t, v = 1, open = false, pan = 0.2) => {
      hit(open ? 'open' : 'hat' + ((R() * 3) | 0), t, { gain: (open ? 0.3 : 0.4) * v, pan: pan * (0.6 + 0.8 * R()), rev: 0.05 });
      hats.push([t, v]);
    };
    const perc = (kind, t, v = 1, o = {}) => {
      hit(kind, t, { gain: 0.25 * v, rev: 0.25, ...o });
      (kind === 'timp' || kind === 'heart' ? kicks : kind === 'tick' || kind === 'shaker' ? hats : snares).push([t, v * 0.6]);
    };
    const crash = (t, v = 1) => hit('crash', t, { gain: 0.26 * v, rev: 0.35 });

    // effects
    const sweep = (t, dur, o) => add('sweep', t, { dur, q: 1, mode: 1, shape: 'rise', gain: 0.2, rev: 0.3, dly: 0, duck: 0.3, pan: 0, ...o });
    const reverse = (end, dur, v = 1) => add('reverse', end - dur, { dur, gain: 0.16 * v, rev: 0.35, dly: 0, duck: 0, pan: 0 });
    const riser = (t, dur, m, o = {}) => add('riser', t, { dur, m: midi(m), range: 24, gain: 0.1, rev: 0.4, dly: 0.2, duck: 0.3, pan: 0, ...o });
    const impact = (t, v = 1, o = {}) => {
      add('impact', t, { gain: 0.52 * v, long: 2, crack: 0.5, rev: 0.45, dly: 0, duck: 0, pan: 0, ...o });
      kicks.push([t, Math.min(1, v + 0.2)]);
    };

    // "A4:1.5 D5:.5 E5:2" is note:beats, "-" is a rest
    const phrase = (t, line, play) => {
      for (const token of line.trim().split(/\s+/)) {
        const [name, beats] = token.split(':');
        if (name !== '-') play(t, midi(name), beats * BEAT);
        t += beats * BEAT;
      }
    };

    // every act starts under a visual shockwave: swell into it, then a downward whoosh out of it
    const boundary = (t, v = 1) => {
      reverse(t, 1.5, 0.75 * v);
      sweep(t, 1.3, { f0: 8000, f1: 220, q: 1.3, shape: 'fall', gain: 0.17 * v, rev: 0.5 });
      impact(t, 0.34 * v, { long: 1.2, crack: 0.2 });
    };

    // ---- I · Ignition: a drone, a bang, and a universe of sparks
    function ignition(s) {
      const bang = s + 2;
      sync.bang = bang;
      synth('deep', s, 'D1', 15.6, { a: 1.2, r: 0.8, gain: 0.1, cutEnv: 500, fa: 2, fd: 3 });
      synth('deep', s, 'A2', 1.86, { a: 1.6, r: 0.05, gain: 0.06, cutEnv: 900, fa: 1.9 });
      [0, 0.52, 0.96, 1.31, 1.58, 1.78].forEach((t, i) => perc('heart', s + t, 0.5 + 0.13 * i, { gain: 0.2 + 0.05 * i }));
      sweep(s + 0.05, 1.86, { f0: 140, f1: 7800, q: 1.6, shape: 'rise', gain: 0.22 });
      riser(s + 0.1, 1.8, 'D3', { gain: 0.09 });
      reverse(bang - 0.07, 1.45, 0.9);
      // a breath of silence, then the bang
      impact(bang, 1, { long: 3.2, crack: 1 });
      crash(bang, 1.05);
      // debris: grains spreading out in time, pitch and stereo, like the particles
      const dust = chord('D6 E6 F6 A6 C7 D7 E7 A7');
      for (let t = bang + 0.03; t < bang + 4.6;) {
        const age = t - bang;
        bell('glass', t, dust[(R() * dust.length) | 0], { gain: 0.055 * Math.exp(-age / 2.4) + 0.008, pan: (R() * 2 - 1) * Math.min(1, 0.2 + age), decay: 0.2 + 0.25 * R(), dly: 0.2 });
        t += 0.012 + 0.035 * age * R();
      }
      pad(bang, 3.8, 'D3 A3 E4 F4 A4 D5', { a: 0.015, r: 1.6, cut0: 9000, cut1: 1300, tau: 1.1, gain: 0.15 });
      const chords = [['Bb2', 6, 4, 'F3 A3 D4 E4 A4'], ['G2', 10, 4, 'G3 Bb3 D4 F4 A4'], ['A2', 14, 1, 'A3 D4 E4 A4'], ['A2', 15, 1, 'A3 C#4 E4 A4']];
      for (const [bass, at, dur, v] of chords) {
        pad(s + at, dur, v, { a: 0.9, r: 1, cut0: 900, cut1: 3600, tau: 1.6 });
        synth('deep', s + at, bass, dur, { a: 0.3, gain: 0.08 });
      }
      choir(s + 6, 4, 'D4 A4 D5', { a: 2, r: 0.6, gain: 0.07 });
      choir(s + 10, 3.8, 'D4 F4 D5', { a: 1.5, r: 0.5, gain: 0.09 });
      // sparkling arpeggios: eighths at first, sixteenths from bar 5
      const arp = [[4, 6, 'D5 A5 E6 F6'], [6, 10, 'D5 A5 D6 E6 A6'], [10, 14, 'D5 F5 A5 Bb5 D6'], [14, 15, 'E5 A5 D6 E6'], [15, 16, 'E5 A5 C#6 E6']];
      for (const [a, b, set] of arp) {
        const tones = chord(set), dt = a < 10 ? STEP * 2 : STEP;
        for (let t = a, k = 0; t < b - 1e-6; t += dt, k++) {
          const up = [0, 2, 1, 3, 2, 4, 1, 3][k % 8] % tones.length;
          pluck('spark', s + t, tones[up], 0.7, { pan: k % 2 ? 0.6 : -0.6, gain: 0.09 + 0.07 * smooth((t - 4) / 8) * (k % 4 ? 0.7 : 1) });
        }
      }
      // the motif, first heard as distant bells
      phrase(s + 8, 'A5:1.5 D6:.5 E6:2', (t, m) => bell('chime', t, m, { gain: 0.06, pan: -0.25 }));
      phrase(s + 12, 'A5:1.5 D6:.5 E6:2 D6:2 C#6:2', (t, m) => bell('chime', t, m, { gain: 0.07, pan: 0.3 }));
    }

    // ---- II · Gravity: two galaxies, two arpeggios, falling together
    function gravity(s) {
      boundary(s);
      // gravity.js: the nuclei swing past each other at local 5.07 s, and again at 15.15 s, where the
      // starburst flashes and swells into the cut. SEPARATION is their distance apart, from its orbit.
      const SEPARATION = [[0, 4.9], [1, 4.07], [3, 2.4], [5.07, 1.08], [7, 1.89], [10, 2.53], [12, 2.22], [14, 1.21], [15.15, 0.41], [16, 0.5]];
      const pass = s + 5.07, burst = s + 15.15, cut = s + 16;
      sync.pass = pass;
      sync.collision = burst;
      const bars = [['D2', 'A3 D4 F4 A4'], ['Bb1', 'Bb3 D4 F4 Bb4'], ['A1', 'A3 C4 F4 A4 C5'], ['C2', 'G3 C4 E4 G4 D5'],
        ['G1', 'Bb3 D4 F4 A4 D5'], ['Bb1', 'A3 D4 F4 A4 D5 F5'], ['A1', 'A3 D4 F4 A4 D5'], ['A1', 'A3 D4 E4 G4']];
      // a small crest at the first pass, then the long climb to the starburst
      const swell = (t) => Math.max(0.6 * Math.exp(-(((t - pass) / 1.2) ** 2)), Math.exp(-(((t - burst) / 3) ** 2)));
      bars.forEach(([bass, v], i) => {
        const t = s + i * BAR, w = swell(t + 1);
        // the last bar is a suspended A7 that resolves on the flash, and on to D minor after the cut
        pad(t, i < 7 ? BAR : burst - t, v, { a: 0.3, r: i < 7 ? 0.8 : 0.2, cut0: 1100 + 2800 * w, cut1: 1800 + 5200 * w, gain: 0.11 + 0.05 * w, duck: 0 });
        synth('deep', t, bass, BAR - 0.05, { a: 0.12, gain: 0.08 + 0.03 * w, cutEnv: 300 + 600 * w });
      });
      // galaxy A plays eighths on the left, galaxy B triplets on the right, as far apart in stereo as
      // the two are in space: they close up at the first pass and meet in the middle at the second
      const apart = (t) => clamp((curve(SEPARATION, t - s) - 0.4) / 2.2, 0.05, 0.9);
      const galaxy = (dt, side, order, octave) => {
        for (let k = 0, t = s; t < s + 15.9; k++, t = s + k * dt) {
          const bar = Math.floor((t - s) / BAR);
          const tones = t >= burst - 0.01 ? chord('A3 C#4 E4 G4') : chord(bars[bar][1]);
          const m = tones[order[k % order.length] % tones.length] + octave;
          const w = swell(t);
          pluck('harp', t, m + (w > 0.75 && k % 4 === 2 ? 12 : 0), 1.1, { pan: side * apart(t), gain: 0.19 + 0.13 * w, soft: 0.4 + 0.28 * w });
        }
      };
      galaxy(BEAT / 2, -1, [0, 1, 2, 3, 4, 3, 2, 1], 0);
      galaxy(BEAT / 1.5, 1, [3, 2, 1, 0, 2, 1], 12);
      // the motif call, in augmentation, on horns
      phrase(s + 4, 'A3:3 D4:1 E4:4 F4:4 D4:4 A3:4', (t, m, d) => {
        synth('brass', t, m, d, { gain: 0.13 + 0.07 * swell(t), pan: -0.15 });
        synth('brass', t, m + 12, d, { gain: 0.05 + 0.05 * swell(t), pan: 0.25 });
      });
      // first pass: a smaller accent
      reverse(pass, 1.2, 0.5);
      impact(pass, 0.4, { long: 1.6, crack: 0.15 });
      crash(pass, 0.4);
      perc('timp', pass, 0.7, { gain: 0.22 });
      chord('A5 C6 F6').forEach((m, i) => bell('chime', pass + i * 0.03, m, { gain: 0.12, pan: (i - 1) * 0.4 }));
      // falling back together: an accelerating timpani roll and a rising wash into the flash
      choir(s + 8, 2, 'D4 G4 D5', { a: 1.4, r: 0.6, gain: 0.08 });
      choir(s + 12, burst - s - 12, 'D4 E4 A4 D5', { a: 2.6, r: 0.15, gain: 0.13 });
      sweep(burst - 2.5, 2.5, { f0: 200, f1: 7000, shape: 'rise', gain: 0.13 });
      reverse(burst, 1.6, 0.8);
      for (let t = burst - 2.2, dt = 0.38; t < burst - 0.07; t += dt, dt = Math.max(0.08, dt * 0.83)) {
        const k = (t - burst + 2.2) / 2.2;
        perc('timp', t, 0.35 + 0.5 * k, { gain: 0.09 + 0.17 * k, rev: 0.4 });
      }
      // the payoff: the starburst
      impact(burst, 0.85, { long: 2.4, crack: 0.5 });
      crash(burst, 0.95);
      choir(burst, cut - burst, 'C#4 E4 A4 E5', { a: 0.02, r: 0.5, gain: 0.2 });
      pad(burst, cut - burst, 'A3 C#4 E4 A4 C#5 E5', { a: 0.01, r: 0.4, cut0: 3000, cut1: 9000, tau: 0.6, gain: 0.13, duck: 0 });
      chord('A3 E4 A4 C#5').forEach((m, i) => synth('brass', burst, m, cut - burst, { gain: 0.09, pan: (i - 1.5) * 0.35, a: 0.02, fa: 0.06, cut: 700, cutEnv: 3600, r: 0.3 }));
      // hot young stars spray out, and it is all still brightening at the cut
      const stars = chord('A6 C#7 E7 G7 A7'), spray = rng(0x57a2);
      for (let t = burst + 0.02; t < burst + 1.3;) {
        const age = t - burst;
        bell('glass', t, stars[(spray() * stars.length) | 0], { gain: 0.05 * Math.exp(-age / 0.7) + 0.01, pan: (spray() * 2 - 1) * Math.min(1, 0.25 + 1.5 * age), decay: 0.2 + 0.2 * spray(), dly: 0.15 });
        t += 0.02 + 0.04 * age * spray();
      }
      sweep(burst + 0.1, cut - burst - 0.1, { f0: 900, f1: 7000, shape: 'rise', gain: 0.1 });
    }

    // ---- III · Spacetime: organ in the dark, and two clocks that disagree
    function spacetime(s) {
      // no second slam: the starburst is still ringing over the cut, so this act only falls away under it
      sweep(s, 2.4, { f0: 6000, f1: 110, q: 1.3, shape: 'fall', gain: 0.14, rev: 0.6 });
      impact(s, 0.15, { long: 2, crack: 0 });
      sync.crescendo = s + 9;
      const bars = [['D2', 'D3 A3 D4 F4'], ['C2', 'C3 A3 D4 F4'], ['Bb1', 'Bb2 A3 D4 F4'], ['G1', 'G2 D3 D4 G4'],
        ['Eb2', 'Eb3 Bb3 Eb4 G4'], ['A1', 'A2 A3 D4 F4'], ['Bb1', 'Bb2 Bb3 Db4 F4'], ['G1', 'G2 Bb3 D4 A4']];
      const swell = (t) => Math.exp(-(((t - s - 9) / 3) ** 2));
      bars.forEach(([bass, v], i) => {
        organ(s + i * BAR, BAR, v, { gain: 0.1 + 0.07 * swell(s + i * BAR + 1) });
        synth('deep', s + i * BAR, bass, BAR, { gain: 0.09 + 0.04 * swell(s + i * BAR + 1), a: 0.25 });
      });
      organ(s + 16, 1, 'A2 A3 D4 E4');
      organ(s + 17, 1, 'A2 A3 C#4 E4', { gain: 0.14 });
      synth('deep', s + 16, 'A1', 1.9, { gain: 0.09 });
      // the observer's clock ticks steadily; the falling clock slows and reddens near the horizon
      for (let k = 0; k * BEAT < 17.4; k++) perc('tick', s + k * BEAT, k % 4 ? 0.6 : 0.9, { pan: -0.45, tune: k % 2 ? 0.76 : 1, gain: k % 4 ? 0.11 : 0.16, dly: 0.25 });
      for (let t = s; t < s + 17.4;) {
        const dilation = 1 + 2.6 * Math.exp(-(((t - s - 10.5) / 2.8) ** 2));
        perc('tick', t + 0.012, 0.5, { pan: 0.5, tune: 1.34 / dilation, gain: 0.1, rev: 0.4, dly: 0.35 });
        t += BEAT * dilation;
      }
      // deep swells: a filtered wash that breathes with each pair of chords
      for (let i = 0; i < 4; i++) sweep(s + 1 + i * 4, 3.8, { f0: 90, f1: 420, q: 2.5, shape: 'swell', gain: 0.2, rev: 0.6 });
      // the motif darkened: its E bends down to Eb
      phrase(s + 6, 'A3:3 D4:1 Eb4:4 D4:4', (t, m, d) => {
        synth('brass', t, m, d, { gain: 0.11 + 0.08 * swell(t), a: 0.25, fa: 0.6, cut: 260, cutEnv: 1500, rev: 0.65 });
        synth('brass', t, m - 12, d, { gain: 0.1, a: 0.25, fa: 0.6, cut: 200, cutEnv: 900 });
      });
      // crescendo to T = 41
      sweep(s + 6, 3, { f0: 250, f1: 6000, shape: 'rise', gain: 0.17 });
      reverse(s + 9, 2.8, 1);
      for (let t = 7, dt = 0.34; t < 9 - 0.04; t += dt, dt = Math.max(0.09, dt * 0.87)) perc('timp', s + t, 0.3 + 0.5 * ((t - 7) / 2), { gain: 0.08 + 0.16 * ((t - 7) / 2), rev: 0.4 });
      choir(s + 8, 2, 'Eb4 G4 Bb4 Eb5', { a: 1, r: 0.3, gain: 0.17 });
      impact(s + 9, 0.85, { long: 3, crack: 0.25 });
      crash(s + 9, 0.9);
      // Hawking radiation: a few very high, very quiet particles escaping
      const rare = chord('D7 F7 A7 E7');
      for (let t = 11; t < 17; t += 0.31 + R() * 0.4) bell('glass', s + t, rare[(R() * 4) | 0], { gain: 0.012 + 0.012 * R(), pan: R() * 2 - 1, decay: 0.8 });
    }

    // ---- IV · Worlds: the motif sings; sunrise on D major at T = 58
    function worlds(s) {
      boundary(s, 0.8);
      sync.sunrise = s + 8;
      const bars = [[0, 2, 'D2', 'A3 D4 E4 F4 A4'], [2, 2, 'Bb1', 'A3 Bb3 D4 F4'], [4, 2, 'G1', 'Bb3 D4 F4 G4'],
        [6, 1, 'Bb1', 'Bb3 D4 F4 A4'], [7, 1, 'C2', 'C4 D4 E4 G4'], [8, 2, 'D2', 'D3 A3 D4 E4 F#4 A4 D5'],
        [10, 2, 'D2', 'G3 B3 D4 G4 B4'], [12, 2, 'B1', 'A3 B3 D4 F#4 A4'], [14, 1, 'A1', 'A3 D4 E4 G4'], [15, 1, 'A1', 'A3 C#4 E4 G4']];
      for (const [at, dur, bass, v] of bars) {
        const day = at >= 8 && at < 14 ? 1 : 0;
        pad(s + at, dur, v, { a: day ? 0.04 : 0.35, cut0: 1800 + 5200 * day + 150 * at, cut1: 3000 + 3000 * day + 120 * at, gain: 0.11 + 0.035 * day, duck: 0 });
        synth('deep', s + at, bass, dur - 0.02, { a: 0.08, gain: 0.09 + 0.02 * day, cutEnv: 300 });
        const tones = chord(v);
        const sixteenth = at >= 8 && at < 12;
        for (let k = 0, dt = sixteenth ? STEP : STEP * 2; k * dt < dur - 1e-6; k++) {
          const i = [0, 1, 2, 3, 4, 3, 2, 1][(k + at * 3) % 8] % tones.length;
          pluck('harp', s + at + k * dt, tones[i] + 12, 1.3, { pan: 0.6 * Math.sin((at + k * dt) * 1.7), gain: (sixteenth ? 0.13 : 0.12) + 0.03 * day });
        }
      }
      // the motif as a clear melody
      const melody = 'A4:1.5 D5:.5 E5:2 F5:1 E5:.5 D5:.5 C5:1 A4:1 ' // the motif, in D minor
        + 'Bb4:1.5 D5:.5 F5:2 D5:1 F5:1 E5:1 G5:1 '                  // climbing
        + 'F#5:2 A5:2 B5:1.5 A5:.5 G5:2 F#5:1 E5:1 D5:2 E5:4';        // D major
      phrase(s, melody, (t, m, d) => {
        const day = t >= s + 8 && t < s + 14;
        synth('voice', t, m, d * 0.97, { gain: day ? 0.22 : 0.19 });
        if (day) synth('lead', t, m, d * 0.97, { gain: 0.06, a: 0.06, cutEnv: 2000, vib: 17 });
        bell('chime', t, m + 12, { gain: day ? 0.035 : 0.016 });
      });
      choir(s + 2, 2, 'D4 F4 A4', { a: 1.6, r: 0.5, gain: 0.07 });
      choir(s + 4, 2, 'D4 G4 Bb4', { a: 1.2, r: 0.5, gain: 0.09 });
      choir(s + 6, 2, 'D4 G4 C5', { a: 1.5, r: 0.5, gain: 0.11 });
      // the sunrise: a swell into T = 58, then everything opens
      sweep(s + 5.4, 2.6, { f0: 300, f1: 9000, shape: 'rise', gain: 0.16 });
      reverse(s + 8, 2.2, 0.9);
      for (let t = 6.5, dt = 0.25; t < 7.95; t += dt, dt = Math.max(0.1, dt * 0.88)) perc('timp', s + t, 0.4 + 0.4 * ((t - 6.5) / 1.5), { gain: 0.07 + 0.13 * ((t - 6.5) / 1.5), rev: 0.4 });
      // choir, shimmer and horns: D major for the sunrise, then on to G
      for (const [at, voices, shimmer, horns] of [[8, 'D4 F#4 A4 D5', 'D5 F#5 A5 D6', 'D4 A4 F#5'], [10, 'D4 G4 B4 D5', 'D5 G5 B5 D6', 'D4 G4 B4']]) {
        choir(s + at, 2, voices, { a: 0.08, r: 0.6, gain: 0.25 });
        pad(s + at, 2, shimmer, { a: 0.05, r: 0.9, detune: 19, width: 1, cut0: 12000, cut1: 7000, tau: 2, gain: 0.075, rev: 0.7, duck: 0 });
        chord(horns).forEach((m, i) => synth('brass', s + at, m, 2, { gain: 0.085, pan: (i - 1) * 0.5, a: 0.05, fa: 0.1 }));
      }
      impact(s + 8, 0.6, { long: 2.4, crack: 0.15 });
      crash(s + 8, 0.9);
      chord('D5 F#5 A5 D6 E6 F#6 A6 D7').forEach((m, i) => bell('chime', s + 8 + i * 0.07, m, { gain: 0.045, pan: (i / 7) * 1.6 - 0.8 }));
      // build into the drums
      for (let t = 14; t < 16 - 1e-6;) {
        snare(s + t, 0.12 + 0.55 * ((t - 14) / 2) ** 2);
        t += t < 15 ? STEP * 2 : t < 15.5 ? STEP : STEP / 2;
      }
      sweep(s + 14, 2, { f0: 400, f1: 9500, shape: 'rise', gain: 0.17 });
    }

    // ---- V · Flow: the drums arrive; bass groove and dotted-eighth plucks
    function flow(s) {
      boundary(s, 1.1);
      sync.drums = s;
      sync.blast = s + 8;
      const bars = [['D2', 'C2', 'A3 C4 D4 F4'], ['D2', 'C2', 'A3 C4 D4 F4'], ['Bb1', 'A1', 'A3 Bb3 D4 F4'], ['C2', 'A1', 'G3 A3 D4 E4'],
        ['D2', 'C2', 'A3 C4 D4 F4'], ['F2', 'E2', 'A3 C4 E4 F4'], ['G1', 'F2', 'Bb3 D4 F4 G4'], ['A1', 'G2', 'A3 D4 E4 G4']];
      bars.forEach(([root, pickup, v], bar) => {
        const t = s + bar * BAR, r = midi(root);
        pad(t, BAR, v, { a: 0.15, r: 0.4, cut0: 1200 + 400 * bar, cut1: 2000 + 500 * bar, gain: 0.12, duck: 0.7 });
        if (bar === 7) pad(t + 1, 1, 'A3 C#4 E4 G4', { a: 0.1, r: 0.4, gain: 0.08 });
        // syncopated bass: [step, semitones, length in steps]
        for (const [step, up, len] of [[0, 0, 2.5], [3, 0, 2], [6, 12, 1.5], [8, 0, 1], [10, 7, 1.5], [11, 12, 2], [14, midi(pickup) - r, 1.6]]) {
          synth('bass', t + step * STEP, r + up, len * STEP, { gain: 0.22, cutEnv: 900 + 120 * bar });
        }
        for (let step = 0; step < 16; step++) {
          const at = t + step * STEP;
          if (step % 4 === 0 && !(bar === 4 && step === 0)) kick(at, 1); // the T = 74 blast is the downbeat there
          if (step % 4 === 2) hat(at, 0.95, bar >= 4 && step === 14);
          else if (bar >= 2 && step % 2 === 1) hat(at, step % 4 === 3 ? 0.5 : 0.32, false, -0.35);
          else if (bar >= 4 && step % 4 === 0) hat(at, 0.3, false, 0.4);
          if (bar >= 2 && step % 8 === 4) clap(at, 0.85);
        }
        // plucks on a dotted pattern, smeared by the ping-pong delay
        const tones = chord(v);
        [0, 3, 6, 9, 12, 14].forEach((step, k) => {
          synth('stab', t + step * STEP, tones[[0, 2, 3, 1, 2, 3][k]] + 12, 0.16, { pan: k % 2 ? 0.6 : -0.6, cutEnv: 3400 + 600 * bar, gain: 0.2 });
        });
      });
      // the motif, diminished, skipping over the groove
      const skip = (t, m, d) => synth('stab', t, m, d * 0.8, { gain: 0.19, cutEnv: 7000, d: 0.3, dly: 0.55 });
      phrase(s + 8, 'A5:.75 D6:.25 E6:1 -:2 F6:.75 E6:.25 C6:1', skip);
      phrase(s + 12, 'G5:.75 Bb5:.25 D6:1 -:2 A5:.75 D6:.25 E6:1', skip);
      // turbulence: two slow noise eddies circling the stereo field
      for (let i = 0; i < 4; i++) sweep(s + i * 4, 4, { f0: i % 2 ? 2400 : 500, f1: i % 2 ? 500 : 2400, q: 3, shape: 'swell', gain: 0.07, pan: i % 2 ? 0.6 : -0.6, rev: 0.5, duck: 0.6 });
      crash(s, 0.9);
      // the scene's two hits: the jets' fronts meet at about 71, then the equation condenses and is
      // blown apart at 74
      reverse(s + 5, 0.8, 0.45);
      impact(s + 5, 0.4, { long: 1, crack: 0.3 });
      crash(s + 5, 0.75);
      sweep(s + 6, 2, { f0: 300, f1: 8000, shape: 'rise', gain: 0.14 });
      reverse(s + 8, 1.5, 0.8);
      impact(s + 8, 0.6, { long: 1.4, crack: 0.5 });
      crash(s + 8, 0.95);
      [14, 14.5, 15, 15.25, 15.5, 15.625, 15.75, 15.875].forEach((t, i) => perc('tom', s + t + (i < 2 ? STEP : 0), 0.45 + 0.07 * i, { tune: 1.5 - i * 0.1, pan: 0.6 - i * 0.17, gain: 0.2 }));
    }

    // ---- VI · Life: cellular-automaton percussion and interlocking mallets
    function life(s) {
      boundary(s);
      const bars = [['G1', 'Bb3 D4 F4 A4'], ['G1', 'Bb3 D4 F4 A4'], ['D2', 'A3 C4 E4 F4'], ['D2', 'A3 C4 E4 F4'],
        ['Bb1', 'A3 C4 D4 F4'], ['Bb1', 'A3 C4 D4 F4'], ['C2', 'G3 C4 D4 E4'], ['A1', 'A3 D4 E4 G4']];
      // elementary cellular automaton, rule 110: each bar is the next generation, live cells strike
      let cells = [0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1];
      const kit = [['conga', 1], ['wood', 1], ['conga', 1.33], ['rim', 1], ['conga', 0.84], ['wood', 0.75]];
      const cycle = [0, 2, 1, 3, 2, 0, 3, 1];
      let n = 0; // runs across bar lines: the second mallet line is in three against four
      bars.forEach(([root, v], bar) => {
        const t = s + bar * BAR, tones = chord(v);
        const bright = 0.5 + 0.5 * Math.sin((bar / 8) * TAU - 1.2);
        pad(t, BAR, v, { a: 0.4, r: 0.6, cut0: 900 + 3200 * bright, cut1: 4000 - 2400 * bright, q: 2.2, lfo: 0.35, gain: 0.085, duck: 0.6 });
        synth('deep', t, root, BAR * 0.72, { a: 0.02, gain: 0.13, duck: 0.75 });
        synth('bass', t + 13 * STEP, midi(root) + 12, 2 * STEP, { gain: 0.17 });
        cells.forEach((alive, i) => {
          if (!alive) return;
          const [kind, tune] = kit[(i + bar) % kit.length];
          perc(kind, t + i * STEP, i % 4 === 0 ? 0.85 : 0.6, { tune, pan: Math.sin(i * 2.4) * 0.7, gain: kind === 'wood' ? 0.2 : kind === 'rim' ? 0.2 : 0.27 });
        });
        cells = cells.map((_, i) => (110 >> ((cells[(i + 15) % 16] << 2) | (cells[i] << 1) | cells[(i + 1) % 16])) & 1);
        for (let step = 0; step < 16; step++) {
          const at = t + step * STEP;
          perc('shaker', at, [0.9, 0.35, 0.6, 0.45][step % 4], { pan: 0.45, gain: 0.14 * [1, 0.5, 0.75, 0.55][step % 4], rev: 0.1 });
          if (step === 0 || step === 6 || step === 10) kick(at, step ? 0.72 : 0.92);
          if (step === 12) snare(at, 0.45);
          if (step % 4 === 2) hat(at, 0.45, false, -0.3);
          // mallet one: a 3-3-2 figure
          if ([0, 3, 6, 8, 11, 14].includes(step)) bell('mallet', at, tones[cycle[(step + bar) % 8]] + 12, { pan: -0.5, gain: 0.12 + 0.07 * bright, index: 0.6 + 2 * bright });
          // mallet two: every third sixteenth, forever
          if ((bar * 16 + step) % 3 === 0 && bar >= 1) pluck('harp', at, tones[cycle[(n++ * 3) % 8]] + 24, 0.5, { pan: 0.6, gain: 0.13, soft: 0.3 + 0.65 * bright, t60: 0.7 });
        }
      });
      // the motif inverted, then climbing again
      phrase(s + 8, 'A5:1.5 E5:.5 D5:2 C5:1 D5:1 E5:1 G5:1', (t, m, d) => {
        bell('mallet', t, m, { gain: 0.18, decay: 0.5 });
        synth('voice', t, m, d, { gain: 0.1, a: 0.02 });
      });
      crash(s, 0.55);
      // life.js: the 36 cities land at local 8.5 s and light outwards, the headline arrives at 12 s,
      // then the real rail lines draw out from Tokyo from 12.5 to 14.1 s
      const food = s + 8.5, headline = s + 12;
      sync.tokyo = headline;
      crash(food, 0.5);
      const cities = chord('A6 C7 D7 F7'), spray = rng(0x70c10);
      // every other city's light-up delay
      for (const d of [0, 0.2, 0.27, 0.3, 0.32, 0.36, 0.39, 0.45, 0.51, 0.54, 0.6, 0.71, 0.73, 0.77, 0.91, 0.99, 1.02, 1.09, 1.3]) {
        bell('glass', food + d, cities[(spray() * 4) | 0], { gain: 0.06, pan: (spray() * 2 - 1) * 0.7, decay: 0.18 });
      }
      impact(headline, 0.45, { long: 1.8, crack: 0.1 });
      choir(headline, 0.9, 'E4 G4 C5 D5', { a: 0.03, r: 0.45, gain: 0.13 });
      chord('G5 C6 E6 G6').forEach((m, i) => bell('chime', headline + i * 0.04, m, { gain: 0.08, pan: i * 0.3 - 0.45 }));
      // a run that climbs with the drawing front of the lines, spreading outwards in stereo
      chord('C4 E4 G4 A4 C5 D5 E5 G5 A5 C6 D6 E6 G6 A6 C7 E7').forEach((m, k, run) => {
        const front = (k + 0.5) / run.length;
        pluck('spark', s + 12.5 + 1.6 * unsmooth(front), m, 0.8, { pan: (k % 2 ? 0.8 : -0.8) * front, gain: 0.27, soft: 0.7 });
      });
      for (const [m, gain] of [['G6', 0.1], ['C7', 0.06]]) bell('chime', s + 14.1, m, { gain }); // the last line arrives
      for (let k = 0; k < 6; k++) perc('tom', s + 15.25 + k * STEP, 0.4 + 0.1 * k, { tune: 1.6 - k * 0.13, pan: k * 0.22 - 0.55, gain: 0.19 });
    }

    // ---- VII · Mind: driving techno; data blips learn the motif by descending their own loss curve
    function mind(s) {
      boundary(s);
      const end = s + 20, gap = end - 0.25;
      sync.drop = end;
      // mind.js CUE: the opening picture flies to its slot at local 1.7 s; the recall grows over the
      // frame at 15.5 s, its caption at 16.4, and it breaks into points at 19.35
      const recall = s + 15.5, caption = s + 16.4, scatter = s + 19.35;
      sync.recall = recall;
      pad(s, 8, 'D3 A3 D4 F4', { a: 0.5, r: 0.5, cut0: 300, cut1: 900, tau: 6, q: 1.8, gain: 0.085, duck: 0.8 });
      pad(s + 8, 7.5, 'D3 A3 Eb4 F4', { a: 0.5, r: 0.5, cut0: 700, cut1: 1800, tau: 6, q: 1.6, gain: 0.085, duck: 0.8 });
      // the Eb clears as the memory fills the frame
      pad(recall, 4.1, 'D3 A3 D4 F4 A4 D5', { a: 0.08, r: 0.1, cut0: 2400, cut1: 8000, tau: 2, gain: 0.12, duck: 0.6 });
      sweep(s + 1.7, 0.9, { f0: 500, f1: 3500, q: 1.2, shape: 'swell', gain: 0.3, pan: 0.3 });
      // the reveal sits on top of the riser, which is left alone
      choir(recall, 2.6, 'D4 F4 A4 D5', { a: 0.04, r: 0.9, gain: 0.095 });
      crash(recall, 0.45);
      chord('D6 F6 A6 D7 E7').forEach((m, i) => bell('chime', recall + i * 0.09, m, { gain: 0.08, pan: i * 0.35 - 0.7 }));
      // "recalled from 50,307 numbers": the motif, remembered
      phrase(caption, 'A5:.7 D6:.5 E6:1.6', (t, m) => bell('chime', t, m, { gain: 0.17, decay: 0.8, pan: -0.15 }));
      // grains fly apart, brighter and wider, towards the finale's D major
      const grains = chord('D6 F#6 A6 D7 E7 F#7'), spray = rng(0x5ca7);
      for (let t = scatter; t < scatter + 0.3; t += 0.018) {
        const x = (t - scatter) / 0.3;
        bell('glass', t, grains[(spray() * grains.length) | 0], { gain: 0.055 + 0.07 * x, pan: (spray() * 2 - 1) * (0.15 + 0.85 * x), decay: 0.06, rev: 0.3 });
      }
      const motif = chord('A5 D6 E6 F6 E6 D6 C6 A5');
      const noise = chord('D5 F5 G5 A5 C6 D6 F6 G6 A6 C7 D7 Eb6 Bb5');
      for (let step = 0, t = s; t < gap - 1e-6; step++, t = s + step * STEP) {
        const bar = Math.floor(step / 16), k = step % 16, rel = t - s;
        if (k % 4 === 0) kick(t, 1);
        if (k % 4 === 2 && bar >= 2) hat(t, 0.9, true);
        else hat(t, [0.55, 0.3, 0.4, 0.45][k % 4], false, k % 2 ? 0.4 : -0.25);
        if (bar >= 4 && k % 8 === 4) clap(t, 0.85);
        if (k % 4 >= 2) {
          const phrygian = bar % 4 === 3 && k >= 12;
          synth('bass', t, phrygian ? 'Eb2' : 'D2', STEP * 0.85, { gain: 0.19, cutEnv: 350 + 40 * rel, d: 0.1 });
        }
        // acid line, filter slowly opening
        const acid = [0, -1, 12, 0, 3, -1, 0, 15, -1, 7, 0, -1, 10, 12, -1, 1][k];
        if (bar >= 2 && acid >= 0) synth('acid', t, midi('D3') + acid, STEP * 0.7, { cut: 260 * 2 ** (rel / 7), cutEnv: 900 + 120 * rel, pan: Math.sin(step * 0.39) * 0.5, gain: 0.095 + 0.004 * rel });
        // data: random at first, then ever more often the right note (loss = exp(-t / tau))
        const loss = Math.exp(-rel / 6);
        if (R() < 0.62 + 0.3 * (rel / 20)) {
          const learned = R() > loss;
          bell('blip', t, learned ? motif[step % 8] : noise[(R() * noise.length) | 0], { pan: (R() * 2 - 1) * (0.25 + 0.75 * loss), gain: 0.11 + 0.07 * (learned && step % 8 < 3) + 0.02 * R() });
        }
      }
      for (let i = 2; i < 8; i += 2) impact(s + i * BAR, 0.22, { long: 0.9, crack: 0 });
      // the long riser: noise and pitch climb for ten seconds, snares double and double again
      sweep(s + 10, 9.75, { f0: 160, f1: 11000, q: 1.5, shape: 'rise', gain: 0.19 });
      riser(s + 10, 9.75, 'D3', { gain: 0.085, range: 36 });
      for (let t = 16; t < 19.75 - 1e-6;) {
        snare(s + t, 0.18 + 0.5 * ((t - 16) / 3.75) ** 1.5);
        t += t < 18 ? STEP * 2 : t < 19 ? STEP : STEP / 2;
      }
      reverse(end, 1.9, 0.9);
    }

    // ---- VIII · Emergence: D major, the motif whole at last
    function finale(s) {
      sync.title = s + 6;
      sync.lift = s + 12;
      sync.final = s + 18;
      impact(s, 0.95, { long: 2.4, crack: 0.6 });
      crash(s, 1);
      const bars = [['D2', 'F3 D4 A4 D5'], ['Bb1', 'D4 F4 Bb4 D5'], ['C2', 'E4 G4 C5 E5'], ['D2', 'D4 F#4 A4 D5'], ['C#2', 'E4 A4 C#5 E5'],
        ['B1', 'D4 F#4 B4 D5'], ['G1', 'D4 G4 A4 B4 D5'], ['Bb1', 'D4 F4 Bb4 D5 F5'], ['C2', 'E4 G4 C5 E5 G5']];
      bars.forEach(([root, v], bar) => {
        const t = s + bar * BAR, big = bar >= 3 ? 1 : 0, high = bar >= 6 ? 1 : 0;
        pad(t, BAR, v, { a: 0.012, r: 0.25, detune: 16, cut0: 3000 + 3500 * big + 1500 * high, cut1: 2200 + 2600 * big + 1200 * high, tau: 0.8, gain: 0.115 + 0.02 * big, rev: 0.3, duck: 0.72 });
        pad(t, BAR, v.split(' ').slice(0, 2).join(' '), { a: 0.02, r: 0.2, unison: 3, detune: 9, cut0: 1200, cut1: 900, gain: 0.07, duck: 0.8 });
        const r = midi(root);
        for (let step = 0; step < 16; step++) {
          const at = t + step * STEP;
          if (step % 4 === 0 && !(step === 0 && (bar === 0 || bar === 3 || bar === 6))) kick(at, 1); // those have impacts
          if (step % 8 === 4) {
            snare(at, 0.9);
            clap(at, 0.8 + 0.2 * big);
          }
          if (step % 4 === 2) hat(at, 0.95, true);
          else hat(at, [0.6, 0.35, 0.45, 0.45][step % 4], false, step % 2 ? 0.45 : -0.3);
          if (step % 2 === 0) synth('bass', at, r + (step % 4 === 2 ? 12 : 0), STEP * 1.7, { gain: 0.21, cutEnv: 900 + 500 * big });
        }
        // sixteenth arpeggios over two octaves
        const tones = chord(v);
        for (let step = 0; step < 16; step++) {
          const i = [0, 1, 2, 3, 1, 2, 3, 0, 2, 3, 0, 1, 3, 2, 1, 2][step] % tones.length;
          synth('stab', t + step * STEP, tones[i] + (step % 8 >= 4 ? 12 : 0) + 12 * high * (step % 2), 0.1, { gain: 0.11 + 0.035 * big, cutEnv: 4500 + 2500 * big, pan: step % 2 ? 0.7 : -0.7, dly: 0.2 });
        }
        choir(t, BAR, v, { a: bar % 3 ? 0.2 : 0.05, r: 0.5, gain: big ? 0.12 + 0.04 * high : 0.09 });
      });
      // the motif, then its answer rising where it used to fall
      const melody = 'A4:1.5 D5:.5 E5:2 F5:1 E5:.5 D5:.5 C5:1 A4:1 G4:1 C5:1 D5:1 E5:1 ' // the motif as first heard
        + 'A4:1.5 D5:.5 E5:2 F#5:1 E5:.5 D5:.5 C#5:1 E5:1 '                                // now in D major
        + 'D5:1.5 E5:.5 F#5:2 G5:1.5 A5:.5 B5:2 '                                           // lifting
        + 'A5:1 F5:1 D5:1 F5:1 G5:1.5 A5:.5 C6:2';                                          // bVI, bVII, then home
      phrase(s, melody, (t, m, d) => {
        const big = t >= s + 6 - 1e-6, high = t >= s + 12 - 1e-6;
        synth('lead', t, m, d * 0.96, { gain: big ? 0.22 : 0.17 });
        synth('lead', t, m - 12, d * 0.96, { gain: big ? 0.1 : 0.07, detune: 7, dly: 0 });
        if (high) synth('lead', t, m + 12, d * 0.96, { gain: 0.07, detune: 14, width: 1 });
        if (big) bell('chime', t, m + 12, { gain: 0.03, dly: 0.15 });
      });
      // into the title: snare roll and riser over the C chord
      for (let t = 5; t < 6 - 1e-6; t += t < 5.5 ? STEP : STEP / 2) snare(s + t, 0.25 + 0.6 * (t - 5));
      riser(s + 4, 1.95, 'D4', { gain: 0.08 });
      sweep(s + 4, 2, { f0: 300, f1: 10000, shape: 'rise', gain: 0.16 });
      reverse(s + 6, 1.8, 1);
      const brass = (at, dur, notes, gain) => chord(notes).forEach((m, i, a) => synth('brass', at, m, dur, { gain, pan: (i / (a.length - 1) - 0.5) * 1.2, a: 0.03, fa: 0.08, cut: 700, cutEnv: 3600 }));
      impact(s + 6, 1, { long: 3, crack: 0.8 });
      crash(s + 6, 1.1);
      brass(s + 6, 1.8, 'D3 A3 D4 F#4', 0.085);
      chord('D6 F#6 A6 D7').forEach((m, i) => bell('chime', s + 6 + i * 0.06, m, { gain: 0.05, pan: i * 0.4 - 0.6 }));
      // the lift
      [11.5, 11.625, 11.75, 11.875].forEach((t, i) => perc('tom', s + t, 0.7 + 0.1 * i, { tune: 1.5 - 0.14 * i, pan: 0.5 - 0.33 * i, gain: 0.24 }));
      sweep(s + 10.6, 1.4, { f0: 600, f1: 11000, shape: 'rise', gain: 0.13 });
      reverse(s + 12, 1.4, 0.9);
      impact(s + 12, 0.8, { long: 2.2, crack: 0.6 });
      crash(s + 12, 1.1);
      brass(s + 12, 1.8, 'G3 D4 G4 B4', 0.08);
      // the final cadence: flat six, flat seven, home
      brass(s + 14, 1.95, 'Bb2 F3 Bb3 D4', 0.07);
      brass(s + 16, 1.95, 'C3 G3 C4 E4', 0.075);
      for (let t = 16; t < 18 - 1e-6; t += t < 17 ? STEP * 2 : t < 17.5 ? STEP : STEP / 2) snare(s + t, 0.2 + 0.7 * ((t - 16) / 2) ** 2);
      sweep(s + 16, 2, { f0: 300, f1: 12000, shape: 'rise', gain: 0.18 });
      reverse(s + 18, 2, 1);
      // the final hit: D major, everything, then let it ring
      const home = s + 18;
      impact(home, 1, { long: 2.2, crack: 0.8 });
      crash(home, 1.2);
      pad(home, 0.9, 'D3 A3 D4 E4 F#4 A4 D5 F#5', { a: 0.008, r: 0.45, detune: 16, cut0: 9000, cut1: 2500, tau: 0.7, gain: 0.17, rev: 0.5, duck: 0 });
      choir(home, 0.9, 'D4 F#4 A4 D5 F#5', { a: 0.03, r: 0.45, gain: 0.2 });
      synth('bass', home + 0.18, 'D2', 1.15, { gain: 0.3, a: 0.06, d: 1.2, s: 0.4, cutEnv: 1400, fd: 0.5 }); // after the sub has swept past
      brass(home, 1.2, 'D3 A3 D4 F#4', 0.09);
      for (const [pitch, gain] of [['D6', 0.21], ['D5', 0.12], ['F#5', 0.09]]) synth('lead', home, pitch, 1.1, { gain, r: 0.3 });
      chord('D5 F#5 A5 D6 E6 F#6 A6 D7 F#7').forEach((m, i) => bell('chime', home + i * 0.055, m, { gain: 0.05, pan: (i / 8) * 1.6 - 0.8, decay: 0.55 }));
      // finale.js: everything has fallen into one point, which flashes at local 18.98 s. One more
      // heartbeat, as at the very start (loud here, because the closing fade is already under way)
      const point = s + 18.98;
      sync.point = point;
      perc('heart', point, 1, { gain: 0.6, rev: 0.5 });
      for (const [m, gain] of [['D6', 0.2], ['A6', 0.12], ['D7', 0.1]]) bell('chime', point, m, { gain, decay: 0.45 });
    }

    // Build the event list. Acts are placed from the engine's running order so sync points follow it.
    function compose(acts) {
      const at = (id, fallback) => acts?.find((a) => a.id === id)?.start ?? fallback;
      length = acts?.reduce((sum, a) => sum + a.duration, 0) || 138;
      events = []; kicks = []; snares = []; hats = []; R = rng(0x5eed);
      ignition(at('ignition', 0));
      gravity(at('gravity', 16));
      spacetime(at('spacetime', 32));
      worlds(at('worlds', 50));
      flow(at('flow', 66));
      life(at('life', 82));
      mind(at('mind', 98));
      finale(at('finale', 118));
      events.sort((a, b) => a.t - b.t);
      for (const list of [kicks, snares, hats]) list.sort((a, b) => a[0] - b[0]);
      // loudness intent over time, used by state() until the engine has measured the real audio
      energy = [[0, 0.1], [sync.bang - 0.08, 0.55], [sync.bang, 1], [sync.bang + 3, 0.55], [16, 0.45], [sync.pass - 1, 0.5], [sync.pass, 0.65], [23, 0.45], [29, 0.55],
        [sync.collision, 0.95], [32, 0.5], [33.5, 0.35], [sync.crescendo, 0.8], [44, 0.35], [50, 0.45], [56, 0.55], [sync.sunrise, 0.9], [64, 0.6], [sync.drums, 0.75],
        [82, 0.65], [98, 0.7], [sync.recall, 0.85], [sync.drop, 0.95], [sync.title, 1], [sync.final, 1], [length, 0]];
      return { events: events.length, sync: { ...sync } };
    }

    // ============================================================ synthesis
    // Band-limited wavetables, one per octave, built by additive synthesis.
    function makeTables(sr) {
      const spectra = {
        saw: (h) => 1 / h,
        warm: (h) => 1 / h ** 1.45,
        organ: (h) => ({ 1: 1, 2: 0.55, 3: 0.32, 4: 0.28, 5: 0.06, 6: 0.14, 8: 0.14, 10: 0.04, 12: 0.06, 16: 0.04 }[h] || 0),
      };
      const sin = new Float64Array(TS);
      for (let i = 0; i < TS; i++) sin[i] = Math.sin((TAU * i) / TS);
      const cache = {};
      return (kind, f) => {
        const octave = clamp(Math.ceil(Math.log2(f / 40)), 0, 9);
        return (cache[kind + octave] ||= (() => {
          const harmonics = Math.max(1, Math.floor((0.45 * sr) / (40 * 2 ** octave)));
          const tab = new Float32Array(TS + 1);
          for (let h = 1; h <= harmonics && h < TS / 2; h++) {
            const sigma = Math.sin((Math.PI * h) / (harmonics + 1)) / ((Math.PI * h) / (harmonics + 1)); // tames Gibbs ripple
            const a = spectra[kind](h) * sigma;
            if (a) for (let i = 0; i < TS; i++) tab[i] += a * sin[(i * h) & (TS - 1)];
          }
          let peak = 0;
          for (let i = 0; i < TS; i++) peak = Math.max(peak, Math.abs(tab[i]));
          for (let i = 0; i < TS; i++) tab[i] /= peak;
          tab[TS] = tab[0];
          // value per slot and slope per phase unit; plain arrays read a little faster than typed ones
          const val = Array.from(tab);
          return { val, del: val.map((v, i) => (i < TS ? (val[i + 1] - v) / SLOT : 0)) };
        })());
      };
    }

    // Zero-delay-feedback state-variable filter (Simper's form). mode: 0 low, 1 band, 2 high.
    class SVF {
      constructor() { this.s1 = 0; this.s2 = 0; this.a1 = 0; this.a2 = 0; this.a3 = 0; this.k = 1; }
      set(fc, q, sr) {
        const g = Math.tan((Math.PI * Math.min(Math.max(fc, 10), sr * 0.45)) / sr);
        this.k = 1 / q;
        this.a1 = 1 / (1 + g * (g + this.k));
        this.a2 = g * this.a1;
        this.a3 = g * this.a2;
        return this;
      }
      run(x, i0, i1, mode) {
        const { a1, a2, a3, k } = this;
        let s1 = this.s1, s2 = this.s2;
        for (let i = i0; i < i1; i++) {
          const v0 = x[i], v3 = v0 - s2, v1 = a1 * s1 + a2 * v3, v2 = s2 + a2 * s1 + a3 * v3;
          s1 = 2 * v1 - s1;
          s2 = 2 * v2 - s2;
          x[i] = mode === 0 ? v2 : mode === 1 ? v1 : v0 - k * v1 - v2;
        }
        this.s1 = s1;
        this.s2 = s2;
      }

      // left.run(L) and right.run(R) in one loop. Each next state is written straight from the old
      // states and the input (same filter, same numbers): a shorter chain for the CPU to wait on.
      static stereo(left, right, L, R, i0, i1, mode) {
        const { a1, a2, a3, k } = left, { a1: b1, a2: b2, a3: b3, k: m } = right;
        const s11 = 2 * a1 - 1, s12 = 2 * a2, s22 = 1 - 2 * a3, in2 = 2 * a3;
        const t11 = 2 * b1 - 1, t12 = 2 * b2, t22 = 1 - 2 * b3, jn2 = 2 * b3;
        let s1 = left.s1, s2 = left.s2, t1 = right.s1, t2 = right.s2;
        for (let i = i0; i < i1; i++) {
          const u = L[i], v = R[i];
          const p1 = s11 * s1 + (s12 * u - s12 * s2), p2 = s22 * s2 + (s12 * s1 + in2 * u);
          const q1 = t11 * t1 + (t12 * v - t12 * t2), q2 = t22 * t2 + (t12 * t1 + jn2 * v);
          // the band and low outputs are the midpoints of the old and new states
          L[i] = mode === 0 ? 0.5 * (s2 + p2) : mode === 1 ? 0.5 * (s1 + p1) : u - k * 0.5 * (s1 + p1) - 0.5 * (s2 + p2);
          R[i] = mode === 0 ? 0.5 * (t2 + q2) : mode === 1 ? 0.5 * (t1 + q1) : v - m * 0.5 * (t1 + q1) - 0.5 * (t2 + q2);
          s1 = p1;
          s2 = p2;
          t1 = q1;
          t2 = q2;
        }
        left.s1 = s1;
        left.s2 = s2;
        right.s1 = t1;
        right.s2 = t2;
      }
    }

    // Run a bank of wavetable oscillators, adding into L/R. Several share each loop so that their
    // phase updates overlap in the CPU. A phase is a double in units of 2^-21 table slot: `| 0` wraps
    // it round the table, then the top 11 bits pick the slot and the low 21 say how far along it is.
    function bank(oscillators, L, R, i0, i1, ratio) {
      for (let k = 0; k < oscillators.length;) {
        const a = oscillators[k], b = oscillators[k + 1], c = oscillators[k + 2], d = oscillators[k + 3];
        const beside = (o) => o && Math.abs(o.l - a.l) < 1e-9 && Math.abs(o.r - a.r) < 1e-9;
        if (beside(d) && beside(c) && beside(b)) { bank4(a, b, c, d, L, R, i0, i1, ratio); k += 4; }
        else if (b) { bank2(a, b, L, R, i0, i1, ratio); k += 2; }
        else { bank1(a, L, R, i0, i1, ratio); k += 1; }
      }
    }

    // four oscillators at one stereo position: sum them, then place the sum once
    function bank4(a, b, c, d, L, R, i0, i1, ratio) {
      const av = a.val, ad = a.del, ai = a.inc * ratio, gl = a.l, gr = a.r;
      const bv = b.val, bd = b.del, bi = b.inc * ratio;
      const cv = c.val, cd = c.del, ci = c.inc * ratio;
      const dv = d.val, dd = d.del, di = d.inc * ratio;
      let p = a.ph, q = b.ph, r = c.ph, s = d.ph;
      for (let i = i0; i < i1; i++) {
        const w = (p += ai) | 0, x = (q += bi) | 0, y = (r += ci) | 0, z = (s += di) | 0;
        const j = w >>> 21, k = x >>> 21, m = y >>> 21, n = z >>> 21;
        const sum = av[j] + (w & 0x1fffff) * ad[j] + (bv[k] + (x & 0x1fffff) * bd[k])
          + (cv[m] + (y & 0x1fffff) * cd[m]) + (dv[n] + (z & 0x1fffff) * dd[n]);
        L[i] += sum * gl;
        R[i] += sum * gr;
      }
      a.ph = p - WRAP * Math.floor(p / WRAP);
      b.ph = q - WRAP * Math.floor(q / WRAP);
      c.ph = r - WRAP * Math.floor(r / WRAP);
      d.ph = s - WRAP * Math.floor(s / WRAP);
    }

    function bank2(a, b, L, R, i0, i1, ratio) {
      const av = a.val, ad = a.del, ai = a.inc * ratio, al = a.l, ar = a.r;
      const bv = b.val, bd = b.del, bi = b.inc * ratio, bl = b.l, br = b.r;
      let p = a.ph, q = b.ph;
      for (let i = i0; i < i1; i++) {
        const w = (p += ai) | 0, x = (q += bi) | 0, j = w >>> 21, k = x >>> 21;
        const u = av[j] + (w & 0x1fffff) * ad[j], v = bv[k] + (x & 0x1fffff) * bd[k];
        L[i] += u * al + v * bl;
        R[i] += u * ar + v * br;
      }
      a.ph = p - WRAP * Math.floor(p / WRAP);
      b.ph = q - WRAP * Math.floor(q / WRAP);
    }

    function bank1(a, L, R, i0, i1, ratio) {
      const av = a.val, ad = a.del, ai = a.inc * ratio, al = a.l, ar = a.r;
      let p = a.ph;
      for (let i = i0; i < i1; i++) {
        const w = (p += ai) | 0, j = w >>> 21, u = av[j] + (w & 0x1fffff) * ad[j];
        L[i] += u * al;
        R[i] += u * ar;
      }
      a.ph = p - WRAP * Math.floor(p / WRAP);
    }

    function oscillator(ctx, kind, f, pan, amp, inc = f) {
      const { val, del } = ctx.table(kind, f * 1.03);
      return {
        val, del,
        ph: ctx.rand() * WRAP,
        inc: (inc * WRAP) / ctx.sr,
        l: amp * Math.cos(((pan + 1) * Math.PI) / 4),
        r: amp * Math.sin(((pan + 1) * Math.PI) / 4),
      };
    }

    // Two slowly modulated short delays thicken a voice and spread it sideways.
    function chorus(ctx, L, R, n, amount) {
      const sr = ctx.sr, [lineL, lineR] = ctx.line, mask = lineL.length - 1;
      const dry = 1 - 0.25 * amount, wet = 0.6 * amount;
      lineL.fill(0);
      lineR.fill(0);
      const delayL = (i) => sr * (0.014 + 0.0045 * sine((i / sr) * 0.47));
      const delayR = (i) => sr * (0.014 + 0.0045 * sine((i / sr) * 0.63 + 0.37));
      for (let i0 = 0; i0 < n; i0 += CTRL) {
        const i1 = Math.min(n, i0 + CTRL);
        let d = delayL(i0), e = delayR(i0);
        const dd = (delayL(i1) - d) / (i1 - i0), de = (delayR(i1) - e) / (i1 - i0);
        for (let i = i0; i < i1; i++, d += dd, e += de) {
          lineL[i & mask] = L[i];
          lineR[i & mask] = R[i];
          const s = i - d, j = Math.floor(s), a = lineL[j & mask];
          const t = i - e, h = Math.floor(t), b = lineR[h & mask];
          L[i] = L[i] * dry + wet * (a + (s - j) * (lineL[(j + 1) & mask] - a));
          R[i] = R[i] * dry + wet * (b + (t - h) * (lineR[(h + 1) & mask] - b));
        }
      }
    }

    // ---- voices: each renders a whole note into L/R (already zeroed, n samples)
    const VOICES = {
      pad: {
        seconds: (e) => e.dur + e.r * 4.5,
        render(ctx, e, L, R, n) {
          const sr = ctx.sr, U = e.unison, amp = 1.9 / Math.sqrt(U * e.notes.length);
          const osc = [];
          e.notes.forEach((m, j) => {
            const f = hz(m);
            for (let u = 0; u < U; u++) {
              const spread = U > 1 ? (2 * u) / (U - 1) - 1 : 0;
              const cents = spread * e.detune + (ctx.rand() - 0.5) * 3;
              osc.push(oscillator(ctx, e.table, f, spread * e.width * (j & 1 ? -1 : 1), amp, f * 2 ** (cents / 1200)));
            }
          });
          osc.sort((a, b) => a.l - b.l); // same stereo position side by side, which bank() exploits
          const attack = smooth(e.dur / e.a);
          const env = (t) => (t < e.dur ? smooth(t / e.a) : attack * Math.exp(-(t - e.dur) / e.r));
          const filters = e.formants
            ? e.formants.map(([f]) => [new SVF().set(f, 7, sr), new SVF().set(f * 1.012, 7, sr)])
            : [[new SVF(), new SVF()]];
          const lfoPhase = ctx.rand();
          const [tmpL, tmpR, wetL, wetR] = ctx.scratch;
          for (let i0 = 0; i0 < n; i0 += CTRL) {
            const i1 = Math.min(n, i0 + CTRL), t = i0 / sr;
            bank(osc, L, R, i0, i1, 1);
            if (e.formants) { // vowel "ah": three parallel resonances
              wetL.fill(0, 0, i1 - i0);
              wetR.fill(0, 0, i1 - i0);
              e.formants.forEach(([, level], k) => {
                for (let i = i0; i < i1; i++) { tmpL[i - i0] = L[i]; tmpR[i - i0] = R[i]; }
                SVF.stereo(filters[k][0], filters[k][1], tmpL, tmpR, 0, i1 - i0, 1);
                for (let i = 0; i < i1 - i0; i++) { wetL[i] += tmpL[i] * level * 0.42; wetR[i] += tmpR[i] * level * 0.42; }
              });
              for (let i = i0; i < i1; i++) { L[i] = wetL[i - i0]; R[i] = wetR[i - i0]; }
            } else {
              const cut = (e.cut1 + (e.cut0 - e.cut1) * Math.exp(-t / e.tau)) * (1 + (e.lfo || 0) * sine(t * 0.21 + lfoPhase));
              const [fL, fR] = filters[0];
              SVF.stereo(fL.set(cut, e.q, sr), fR.set(cut, e.q, sr), L, R, i0, i1, 0);
            }
            // envelope (with a Leslie-style tremolo for the organ), ramped across the block
            const t1 = i1 / sr, trem = e.trem || 0;
            let gl = env(t) * (1 + trem * sine(t * 5.7)), gr = env(t) * (1 + trem * sine(t * 5.7 + 0.33));
            const dl = (env(t1) * (1 + trem * sine(t1 * 5.7)) - gl) / (i1 - i0);
            const dr = (env(t1) * (1 + trem * sine(t1 * 5.7 + 0.33)) - gr) / (i1 - i0);
            for (let i = i0; i < i1; i++, gl += dl, gr += dr) {
              L[i] *= gl;
              R[i] *= gr;
            }
          }
          if (e.chorus) chorus(ctx, L, R, n, e.chorus);
        },
      },

      // unison oscillators + sub sine -> soft drive -> envelope-swept lowpass (lead, bass, brass, acid...)
      synth: {
        seconds: (e) => e.dur + e.r * 5,
        render(ctx, e, L, R, n) {
          const sr = ctx.sr, U = e.unison, f = hz(e.m);
          const osc = [];
          for (let u = 0; u < U; u++) {
            const spread = U > 1 ? (2 * u) / (U - 1) - 1 : 0;
            osc.push(oscillator(ctx, e.table, f, spread * e.width, 1.3 / Math.sqrt(U), f * 2 ** ((spread * e.detune) / 1200)));
          }
          const attackLevel = (t) => (t < e.a ? t / e.a : e.s + (1 - e.s) * Math.exp(-(t - e.a) / e.d));
          const held = attackLevel(e.dur);
          const env = (t) => (t < e.dur ? attackLevel(t) : held * Math.exp(-(t - e.dur) / e.r));
          const fL = new SVF(), fR = new SVF();
          const subInc = f / sr;
          let sub = 0;
          const drive = e.drive || 0, norm = drive ? 1 / Math.tanh(drive) : 1, subLevel = e.sub;
          for (let i0 = 0; i0 < n; i0 += CTRL) {
            const i1 = Math.min(n, i0 + CTRL), t = i0 / sr;
            let semis = 0;
            if (e.scoop) semis = e.scoop * Math.exp(-t / 0.05);
            if (e.vib && t > 0.22) semis += (e.vib / 100) * smooth((t - 0.22) / 0.35) * sine(t * 5.3);
            bank(osc, L, R, i0, i1, 2 ** (semis / 12));
            if (subLevel) {
              for (let i = i0; i < i1; i++) {
                const s = sine((sub += subInc)) * subLevel;
                L[i] += s;
                R[i] += s;
              }
            }
            if (drive) {
              for (let i = i0; i < i1; i++) {
                L[i] = tanh(L[i] * drive * 0.6) * norm;
                R[i] = tanh(R[i] * drive * 0.6) * norm;
              }
            }
            const filterEnv = t < e.fa ? t / e.fa : Math.exp(-(t - e.fa) / e.fd);
            const cut = e.cut + e.cutEnv * filterEnv;
            SVF.stereo(fL.set(cut, e.q, sr), fR.set(cut, e.q, sr), L, R, i0, i1, 0);
            let a = env(t);
            const da = (env(i1 / sr) - a) / (i1 - i0);
            for (let i = i0; i < i1; i++, a += da) {
              L[i] *= a;
              R[i] *= a;
            }
          }
        },
      },

      // two-operator FM: the modulation index fades faster than the tone, leaving a pure ring
      bell: {
        seconds: (e) => e.decay * 6,
        render(ctx, e, L, R, n) {
          const sr = ctx.sr, f = hz(e.m), dc = f / sr, dm = (f * e.ratio) / sr;
          const kI = Math.exp(-1 / (e.indexTau * sr)), kA = Math.exp(-1 / (e.decay * sr));
          let pc = 0, pm = 0, index = e.index / TAU, amp = 1;
          const rise = 0.003 * sr;
          for (let i = 0; i < n; i++) {
            const s = sine(pc + index * sine(pm)) * amp * (i < rise ? i / rise : 1);
            L[i] = s;
            R[i] = s;
            pc += dc;
            pm += dm;
            amp *= kA;
            index *= kI;
          }
        },
      },

      // Karplus-Strong string: a noise burst circulating in a tuned, damped delay line
      pluck: {
        seconds: (e) => e.dur + 0.1,
        render(ctx, e, L, R, n) {
          const sr = ctx.sr, f = hz(e.m), S = e.damp;
          const period = sr / f - S;
          const N = Math.max(2, Math.floor(period - 0.3)), frac = period - N;
          const c = (1 - frac) / (1 + frac); // all-pass for the fractional part keeps it in tune
          const rho = 10 ** (-3 / (e.t60 * f));
          const raw = ctx.scratch[0], buf = ctx.scratch[1], white = ctx.scratch[2];
          for (let i = 0; i < N; i++) white[i] = ctx.rand() * 2 - 1;
          // two-pole lowpass (a pick, not a click), run twice round the loop so it wraps seamlessly
          let lp = 0, lp2 = 0, mean = 0;
          for (let i = 0; i < 2 * N; i++) {
            lp += e.soft * (white[i % N] - lp);
            lp2 += e.soft * (lp - lp2);
            raw[i % N] = lp2;
          }
          const pick = Math.max(1, Math.round(N * 0.19)); // picking position: a comb notch
          let peak = 1e-9;
          for (let i = 0; i < N; i++) {
            buf[i] = raw[i] - raw[(i - pick + N) % N];
            mean += buf[i] / N;
          }
          for (let i = 0; i < N; i++) peak = Math.max(peak, Math.abs((buf[i] -= mean)));
          for (let i = 0; i < N; i++) buf[i] /= peak;
          // settle the loop filters on one period of the excitation, or the first wrap glitches
          let idx = 0, ax = 0, ay = 0, prev = 0, rel = 1;
          for (let i = 0; i < N; i++) {
            ay = c * buf[i] + ax - c * ay;
            ax = buf[i];
          }
          prev = ay;
          const release = Math.round(e.dur * sr), kr = Math.exp(-1 / (0.025 * sr));
          for (let i = 0; i < n; i++) {
            const x = buf[idx];
            const ap = c * x + ax - c * ay;
            ax = x;
            ay = ap;
            buf[idx] = rho * (ap + S * (prev - ap));
            prev = ap;
            if (++idx === N) idx = 0;
            if (i > release) rel *= kr;
            L[i] = x * rel;
            R[i] = x * rel;
          }
        },
      },

      drum: {
        seconds: (e, ctx) => ctx.drum(e.kind, e.tune || 1)[0].length / ctx.sr,
        render(ctx, e, L, R, n) {
          const [l, r] = ctx.drum(e.kind, e.tune || 1);
          L.set(l.subarray(0, n));
          R.set(r.subarray(0, n));
        },
      },

      // filtered noise gestures: risers, down-whooshes and slow swells
      sweep: {
        seconds: (e) => e.dur,
        render(ctx, e, L, R, n) {
          const sr = ctx.sr, noise = ctx.noise, mask = noise.length - 1;
          const o = (ctx.rand() * mask) | 0;
          for (let i = 0; i < n; i++) {
            L[i] = noise[(o + i) & mask];
            R[i] = noise[(o + i + 39916) & mask];
          }
          const fL = new SVF(), fR = new SVF();
          const amp = e.shape === 'rise' ? (x) => x ** 2.2 * Math.min(1, (1 - x) * e.dur * 50)
            : e.shape === 'fall' ? (x) => Math.min(1, x * e.dur * 40) * (1 - x) ** 2.5
              : (x) => Math.sin(Math.PI * x) ** 2;
          for (let i0 = 0; i0 < n; i0 += CTRL) {
            const i1 = Math.min(n, i0 + CTRL), x = i0 / n;
            const fc = e.f0 * (e.f1 / e.f0) ** x;
            SVF.stereo(fL.set(fc, e.q, sr), fR.set(fc * 1.06, e.q, sr), L, R, i0, i1, e.mode);
            let a = amp(x);
            const da = (amp(i1 / n) - a) / (i1 - i0);
            for (let i = i0; i < i1; i++, a += da) {
              L[i] *= a;
              R[i] *= a;
            }
          }
        },
      },

      // a tonal riser: detuned saws gliding up with a tremolo that accelerates
      riser: {
        seconds: (e) => e.dur,
        render(ctx, e, L, R, n) {
          const sr = ctx.sr, f = hz(e.m);
          const osc = [-1, -0.45, 0, 0.5, 1].map((s) => oscillator(ctx, 'saw', f * 2 ** (e.range / 12), s * 0.8, 0.6, f * 2 ** (s * 0.012)));
          const fL = new SVF(), fR = new SVF();
          let beat = 0;
          for (let i0 = 0; i0 < n; i0 += CTRL) {
            const i1 = Math.min(n, i0 + CTRL), x = i0 / n;
            bank(osc, L, R, i0, i1, 2 ** ((e.range * x ** 1.8) / 12));
            SVF.stereo(fL.set(250 + 7000 * x ** 3, 1.4, sr), fR.set(260 + 7200 * x ** 3, 1.4, sr), L, R, i0, i1, 0);
            beat += ((i1 - i0) / sr) * (3 + 19 * x ** 2.5);
            const a = x ** 1.6 * (1 - 0.45 * x * (0.5 + 0.5 * sine(beat))) * Math.min(1, (1 - x) * e.dur * 50);
            for (let i = i0; i < i1; i++) {
              L[i] *= a;
              R[i] *= a;
            }
          }
        },
      },

      // reversed cymbal: brightness and level swell exponentially into the downbeat
      reverse: {
        seconds: (e) => e.dur,
        render(ctx, e, L, R, n) {
          const sr = ctx.sr, noise = ctx.noise, mask = noise.length - 1;
          const o = (ctx.rand() * mask) | 0;
          for (let i = 0; i < n; i++) {
            const t = i / sr;
            const ring = 0.07 * (sine(t * 3150) + sine(t * 4270 + 0.3) + sine(t * 5930 + 0.6));
            L[i] = noise[(o + i) & mask] + ring;
            R[i] = noise[(o + i + 51413) & mask] - ring;
          }
          SVF.stereo(new SVF().set(11000, 0.6, sr), new SVF().set(12000, 0.6, sr), L, R, 0, n, 0);
          const fL = new SVF(), fR = new SVF();
          for (let i0 = 0; i0 < n; i0 += CTRL) {
            const i1 = Math.min(n, i0 + CTRL), x = i0 / n;
            const hp = 1200 + 3800 * x * x;
            SVF.stereo(fL.set(hp, 0.8, sr), fR.set(hp * 1.04, 0.8, sr), L, R, i0, i1, 2);
            for (let i = i0; i < i1; i++) {
              const y = i / n, a = Math.exp(5.5 * (y - 1)) * Math.min(1, (1 - y) * e.dur * 100);
              L[i] *= a;
              R[i] *= a;
            }
          }
        },
      },

      // cinematic impact: a sub drop that lands on D1 (the key's root), a collapsing noise boom and a crack
      impact: {
        seconds: (e) => e.long + 0.4,
        render(ctx, e, L, R, n) {
          const sr = ctx.sr, noise = ctx.noise, mask = noise.length - 1;
          const o = (ctx.rand() * mask) | 0;
          for (let i = 0; i < n; i++) {
            L[i] = noise[(o + i) & mask];
            R[i] = noise[(o + i + 77773) & mask];
          }
          const fL = new SVF(), fR = new SVF();
          for (let i0 = 0; i0 < n; i0 += CTRL) {
            const i1 = Math.min(n, i0 + CTRL), t = i0 / sr;
            const lp = 110 + 6500 * Math.exp(-t / 0.16);
            SVF.stereo(fL.set(lp, 0.7, sr), fR.set(lp * 1.1, 0.7, sr), L, R, i0, i1, 0);
          }
          const root = hz(26), perSample = (tau) => Math.exp(-1 / (tau * sr));
          const ks = perSample(0.3), kk = perSample(0.016), ka = perSample(e.long * 0.38), kb = perSample(e.long * 0.22), kc = perSample(0.012);
          const attack = 0.002 * sr, snap = 0.0008 * sr, fade = 0.3 * sr;
          let phase = 0, lp = 0, slide = 44, knock = 170, amp = 1, boom = 0.75, click = e.crack;
          for (let i = 0; i < n; i++, slide *= ks, knock *= kk, amp *= ka, boom *= kb, click *= kc) {
            phase += (root + slide + knock) / sr;
            const sub = tanh(1.7 * sine(phase)) * amp * (i < attack ? i / attack : 1);
            lp += 0.45 * (noise[(o + 3 * i) & mask] - lp);
            const crack = click * (i < snap ? i / snap : 1) * lp;
            const tail = Math.min(1, (n - i) / fade);
            L[i] = (sub + L[i] * boom + crack) * tail;
            R[i] = (sub + R[i] * boom + crack) * tail;
          }
        },
      },
    };

    // ---- drum one-shots, one function per family so that each is compiled for just its own sums
    const decay = (t, tau) => Math.exp(-t / tau);
    const buffers = (sr, seconds) => [new Float32Array(Math.round(seconds * sr)), new Float32Array(Math.round(seconds * sr))];

    function makeDrum(sr, kind, tune) {
      const rand = rng(kind.length * 7919 + kind.charCodeAt(0) * 131 + kind.charCodeAt(kind.length - 1) + Math.round(tune * 97));
      const white = () => rand() * 2 - 1;
      if (kind === 'kick') return kickDrum(sr, white);
      if (kind === 'snare' || kind === 'clap') return snareDrum(sr, white, kind);
      if (kind === 'crash' || kind === 'open' || kind.startsWith('hat')) return cymbal(sr, white, kind);
      return percussion(sr, white, kind, tune);
    }

    function kickDrum(sr, white) {
      const [x] = buffers(sr, 0.46);
      let phase = 0, lp = 0;
      for (let i = 0; i < x.length; i++) {
        const t = i / sr;
        phase += (48 + 105 * decay(t, 0.032) + 1100 * decay(t, 0.0035)) / sr; // pitch dive + knock
        const w = white();
        lp += 0.4 * (w - lp);
        x[i] = Math.tanh(1.9 * Math.sin(TAU * phase) * decay(t, 0.19) + 0.3 * (w - lp) * decay(t, 0.0022) * Math.min(1, t / 0.0006)) * Math.min(1, (x.length - i) / (0.06 * sr));
      }
      return [x, x];
    }

    function snareDrum(sr, white, kind) {
      const [l, r] = buffers(sr, 0.36);
      const bp = kind === 'clap' ? [new SVF().set(1350, 1.1, sr), new SVF().set(1500, 1.1, sr)] : [new SVF().set(1500, 0.7, sr), new SVF().set(1700, 0.7, sr)];
      for (let i = 0; i < l.length; i++) { l[i] = white(); r[i] = white(); }
      bp[0].run(l, 0, l.length, kind === 'clap' ? 1 : 2);
      bp[1].run(r, 0, r.length, kind === 'clap' ? 1 : 2);
      for (const x of [l, r]) new SVF().set(12500, 0.6, sr).run(x, 0, x.length, 0);
      for (let i = 0; i < l.length; i++) {
        const t = i / sr;
        const tail = Math.min(1, (l.length - i) / (0.02 * sr));
        if (kind === 'clap') {
          let e = 0;
          for (const at of [0, 0.011, 0.023]) if (t >= at && t < at + 0.01) e = decay(t - at, 0.0035);
          if (t >= 0.031) e = 0.85 * decay(t - 0.031, 0.085);
          l[i] *= 1.9 * e * tail;
          r[i] *= 1.9 * e * tail;
        } else {
          const body = 0.75 * Math.sin(TAU * (188 * t + 1.1 * (1 - decay(t, 0.012)))) * decay(t, 0.055) + 0.35 * Math.sin(TAU * 332 * t) * decay(t, 0.04);
          const e = 0.6 * decay(t, 0.095);
          l[i] = Math.tanh(l[i] * e + body) * tail;
          r[i] = Math.tanh(r[i] * e + body) * tail;
        }
      }
      return [l, r];
    }

    function cymbal(sr, white, kind) {
      const tau = kind === 'crash' ? 0.62 : kind === 'open' ? 0.1 : 0.022 + 0.004 * +kind.slice(3);
      const [l, r] = buffers(sr, Math.min(2.8, tau * 5));
      for (let i = 0; i < l.length; i++) {
        const t = i / sr;
        // inharmonic partials give it metal; noise gives it air
        const metal = (kind === 'crash' ? 0.08 : 0.16) * (sine(t * 5230) + sine(t * 6370 + 0.4) + sine(t * 7890 + 0.1) + sine(t * 9140 + 0.7));
        l[i] = white() + metal;
        r[i] = white() - metal * 0.6;
      }
      const hp = kind === 'crash' ? 3300 : 7600;
      for (const x of [l, r]) {
        new SVF().set(hp, 0.8, sr).run(x, 0, x.length, 2);
        new SVF().set(kind === 'crash' ? 12000 : hp * 1.9, 0.6, sr).run(x, 0, x.length, 0);
      }
      for (let i = 0; i < l.length; i++) {
        const t = i / sr;
        const e = (kind === 'crash' ? Math.min(1, t / 0.004) * (0.55 * decay(t, tau) + 0.45 * decay(t, 0.06)) : decay(t, tau)) * Math.min(1, (l.length - i) / (0.01 * sr));
        l[i] *= e;
        r[i] *= e;
      }
      return [l, r];
    }

    function percussion(sr, white, kind, tune) {
      const [f0, f1, tp, ta, p2, noise, nf, nq, nt, attack] = PERC[kind];
      const [x] = buffers(sr, attack + Math.max(ta, nt) * 6.5);
      for (let i = 0; i < x.length; i++) x[i] = white();
      new SVF().set(nf * tune, nq, sr).run(x, 0, x.length, 1);
      let phase = 0;
      for (let i = 0; i < x.length; i++) {
        const t = i / sr;
        phase += ((f1 + (f0 - f1) * decay(t, tp)) * tune) / sr;
        const tone = f0 ? (sine(phase) + (p2 ? 0.4 * sine(phase * p2) * decay(t, ta * 0.5) : 0)) * decay(t, ta) : 0;
        x[i] = (tone + x[i] * noise * decay(Math.max(0, t - attack), nt) * 1.6) * Math.min(1, t / attack) * Math.min(1, (x.length - i) / (0.004 * sr));
      }
      return [x, x];
    }

    // ---- sidechain: how much the kick is pushing everything else down, per sample
    function pumpCurve(N, sr) {
      const pump = new Float32Array(N);
      const attack = Math.round(0.006 * sr), hold = Math.round(0.03 * sr), release = 0.11 * sr;
      const shape = Float64Array.from({ length: Math.ceil(0.5 * sr) }, (_, i) =>
        (i < attack ? i / attack : i < attack + hold ? 1 : Math.exp(-(i - attack - hold) / release)));
      for (const [t, v] of kicks) {
        const n0 = Math.round(t * sr) - attack;
        for (let i = Math.max(0, -n0), end = Math.min(shape.length, N - n0); i < end; i++) {
          if (shape[i] * v > pump[n0 + i]) pump[n0 + i] = shape[i] * v;
        }
      }
      return pump;
    }

    // ---- shared space: a dotted-eighth ping-pong delay into an 8-line feedback delay network.
    // The eight lines are written out as scalars: this loop runs once per sample of the show.
    function space(out, rev, dly, pump, sr, onProgress) {
      const [L, R] = out, [revL, revR] = rev, [dlyL, dlyR] = dly, N = L.length;
      const D = Math.round(BEAT * 0.75 * sr);
      const tapL = new Float32Array(D), tapR = new Float32Array(D);
      // filter states live in typed arrays: a plain variable shared with block() is boxed on every write
      const lp = new Float64Array(2), hp = new Float64Array(2);      // ping-pong tone, L and R

      const scale = sr / 44100;
      const lengths = [1433, 1777, 2053, 2399, 2687, 3001, 3343, 3709].map((x) => Math.round(x * scale));
      const [len0, len1, len2, len3, len4, len5, len6, len7] = lengths;
      const [line0, line1, line2, line3, line4, line5, line6, line7] = lengths.map(() => new Float32Array(16384));
      const damped = new Float64Array(8), gain = new Float64Array(8); // per line: damping filter, feedback
      const damp = (i, x) => (damped[i] = x + 0.22 * (damped[i] - x));
      // two all-pass diffusers in series on each side
      const [apA, apB, apC, apD] = [149, 389, 113, 293].map((len) => new Float32Array(Math.round(len * scale)));
      let iA = 0, iB = 0, iC = 0, iD = 0;
      const pre = Math.round(0.024 * sr);
      // reverb time follows the acts: vast in space, tight when the drums arrive ((from, seconds) pairs)
      const decayAt = Float64Array.of(0, 4, 2, 5, 16, 3.8, 32, 6, 50, 4, 58, 5, 66, 2.2, 82, 2.6, 98, 1.9, 118, 2.8, 136, 4.5, 1e9, 4.5);
      const last = new Float64Array(2), high = new Float64Array(2);  // high-pass on the reverb input

      // One control block. A function of its own because V8 optimises that far better than it does
      // the inside of one six-million-step loop.
      const block = (from, to) => {
        for (let n = from; n < to; n++) {
          // ping-pong delay, darkened a little on every bounce
          const j = n % D, a = tapL[j], b = tapR[j];
          lp[0] += 0.42 * (a - lp[0]);
          lp[1] += 0.42 * (b - lp[1]);
          hp[0] += 0.035 * (lp[0] - hp[0]);
          hp[1] += 0.035 * (lp[1] - hp[1]);
          tapL[j] = 0.5 * (dlyL[n] + dlyR[n]) + 0.46 * (lp[1] - hp[1]);
          tapR[j] = 0.46 * (lp[0] - hp[0]);
          L[n] += a;
          R[n] += b;

          // reverb input: pre-delayed, high-passed at ~190 Hz, diffused
          const m = n - pre;
          const inL = m >= 0 ? revL[m] + 0.25 * a : 0, inR = m >= 0 ? revR[m] + 0.25 * b : 0;
          const highL = (high[0] = 0.973 * (high[0] + inL - last[0])), highR = (high[1] = 0.973 * (high[1] + inR - last[1]));
          last[0] = inL;
          last[1] = inR;
          const midL = apA[iA] - 0.62 * highL, midR = apC[iC] - 0.62 * highR;
          apA[iA] = highL + 0.62 * midL;
          apC[iC] = highR + 0.62 * midR;
          const sendL = apB[iB] - 0.62 * midL, sendR = apD[iD] - 0.62 * midR;
          apB[iB] = midL + 0.62 * sendL;
          apD[iD] = midR + 0.62 * sendR;
          if (++iA === apA.length) iA = 0;
          if (++iB === apB.length) iB = 0;
          if (++iC === apC.length) iC = 0;
          if (++iD === apD.length) iD = 0;

          // two lines are gently modulated so the tail never rings metallically
          const at1 = n - len1 - 9 * sine(n / sr * 0.71), k1 = Math.floor(at1), y1 = line1[k1 & 16383];
          const at6 = n - len6 - 9 * sine(n / sr * 0.93), k6 = Math.floor(at6), y6 = line6[k6 & 16383];
          const d0 = damp(0, line0[(n - len0) & 16383]), d1 = damp(1, y1 + (at1 - k1) * (line1[(k1 + 1) & 16383] - y1));
          const d2 = damp(2, line2[(n - len2) & 16383]), d3 = damp(3, line3[(n - len3) & 16383]);
          const d4 = damp(4, line4[(n - len4) & 16383]), d5 = damp(5, line5[(n - len5) & 16383]);
          const d6 = damp(6, y6 + (at6 - k6) * (line6[(k6 + 1) & 16383] - y6)), d7 = damp(7, line7[(n - len7) & 16383]);
          const wetL = d0 - d2 + d4 - d6, wetR = d1 - d3 + d5 - d7;
          // fast Hadamard mix, three rounds of butterflies: lossless, maximally diffusive
          const a0 = d0 + d1, a1 = d0 - d1, a2 = d2 + d3, a3 = d2 - d3, a4 = d4 + d5, a5 = d4 - d5, a6 = d6 + d7, a7 = d6 - d7;
          const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3, b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;
          const w = n & 16383, toL = sendL * 0.5, toR = sendR * 0.5;
          line0[w] = gain[0] * (b0 + b4) * 0.35355339 + toL + 1e-18;
          line1[w] = gain[1] * (b1 + b5) * 0.35355339 + toR + 1e-18;
          line2[w] = gain[2] * (b2 + b6) * 0.35355339 + toL + 1e-18;
          line3[w] = gain[3] * (b3 + b7) * 0.35355339 + toR + 1e-18;
          line4[w] = gain[4] * (b0 - b4) * 0.35355339 + toL + 1e-18;
          line5[w] = gain[5] * (b1 - b5) * 0.35355339 + toR + 1e-18;
          line6[w] = gain[6] * (b2 - b6) * 0.35355339 + toL + 1e-18;
          line7[w] = gain[7] * (b3 - b7) * 0.35355339 + toR + 1e-18;
          const duck = 1 - 0.35 * pump[n];
          L[n] += wetL * 0.62 * duck;
          R[n] += wetR * 0.62 * duck;
        }
      };
      for (let from = 0; from < N; from += 1024) {
        let k = 0;
        while (decayAt[k + 2] <= from / sr) k += 2;
        for (let i = 0; i < 8; i++) gain[i] = 10 ** ((-3 * lengths[i]) / (sr * decayAt[k + 1]));
        if (onProgress && (from & 262143) === 0) onProgress(from / N);
        block(from, Math.min(N, from + 1024));
      }
    }

    // ---- mastering: subsonic filter, tone, glue compressor, look-ahead limiter, fades
    // two biquads in series on both channels in one loop, so that all four recursions overlap
    function biquads(L, R, [b0, b1, b2, a1, a2], [d0, d1, d2, c1, c2]) {
      let y1 = 0, y2 = 0, z1 = 0, z2 = 0, u1 = 0, u2 = 0, v1 = 0, v2 = 0;
      for (let i = 0; i < L.length; i++) {
        const x = L[i], w = R[i], y = b0 * x + y1, z = b0 * w + z1;
        y1 = b1 * x - a1 * y + y2;
        z1 = b1 * w - a1 * z + z2;
        y2 = b2 * x - a2 * y;
        z2 = b2 * w - a2 * z;
        const s = d0 * y + u1, t = d0 * z + v1;
        u1 = d1 * y - c1 * s + u2;
        v1 = d1 * z - c1 * t + v2;
        u2 = d2 * y - c2 * s;
        v2 = d2 * z - c2 * t;
        L[i] = s;
        R[i] = t;
      }
    }
    // RBJ cookbook filters: type 'hp', 'low' shelf, 'high' shelf or 'peak'
    function eq(sr, type, f, db, q) {
      const w = (TAU * f) / sr, c = Math.cos(w), sn = Math.sin(w), A = 10 ** (db / 40), al = sn / (2 * q), r = 2 * Math.sqrt(A) * al;
      const k = {
        hp: [(1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al],
        low: [A * (A + 1 - (A - 1) * c + r), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - r), A + 1 + (A - 1) * c + r, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - r],
        high: [A * (A + 1 + (A - 1) * c + r), -2 * A * (A - 1 + (A + 1) * c), A * (A + 1 + (A - 1) * c - r), A + 1 - (A - 1) * c + r, 2 * (A - 1 - (A + 1) * c), A + 1 - (A - 1) * c - r],
        peak: [1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A],
      }[type];
      return [k[0] / k[3], k[1] / k[3], k[2] / k[3], k[4] / k[3], k[5] / k[3]];
    }

    // fader automation (dB at show time) so the arc breathes and the finale towers over everything
    function ride(L, R, sr) {
      const t = (x) => Math.round(x * sr);
      const keys = [[0, -4], [sync.bang - 0.1, -4], [sync.bang, 1], [sync.bang + 2.5, -3], [16, -3], [sync.pass, -2], [sync.pass + 2, -3], [29, -2.5],
        [sync.collision - 0.1, -2], [sync.collision, -1.2], [32, -2.4], [33.5, -3], [sync.crescendo, -0.5], [44, -3.5], [50, -4.5], [sync.sunrise - 0.15, -3.5], [sync.sunrise, -0.3], [62, -1.5], [64, -3.5], [sync.drums, -0.3],
        [82, -1.2], [98, -0.7], [sync.drop - 4, -1.5], [sync.drop - 0.3, -2.5], [sync.drop, 0.5], [sync.title - 0.1, 0.5], [sync.title, 1.5], [length, 1.5]];
      for (let k = 1; k < keys.length; k++) {
        const [t0, a] = keys[k - 1], [t1, b] = keys[k];
        const i0 = t(t0), i1 = Math.min(L.length, t(t1));
        const step = 10 ** ((b - a) / (i1 - i0) / 20); // a straight ramp in dB is a steady ratio
        for (let i = i0, g = 10 ** (a / 20); i < i1; i++, g *= step) {
          L[i] *= g;
          R[i] *= g;
        }
      }
      // a breath: the last 130 ms before the big hits drops 9 dB, so they land
      for (const T of [sync.collision, sync.sunrise, sync.title, sync.lift, sync.final]) {
        const i1 = t(T), i0 = i1 - t(0.13), fall = t(0.035), rise = t(0.003);
        for (let i = i0; i < i1; i++) {
          const depth = Math.min(1, (i - i0) / fall, (i1 - i) / rise);
          const g = 10 ** ((-9 * depth) / 20);
          L[i] *= g;
          R[i] *= g;
        }
      }
    }

    function master(L, R, sr) {
      const N = L.length;
      biquads(L, R, eq(sr, 'hp', 30, 0, 0.707), eq(sr, 'low', 90, -1.5, 0.7));       // subsonics out, tame the low end
      biquads(L, R, eq(sr, 'peak', 300, -1.5, 0.9), eq(sr, 'high', 7000, 3, 0.707)); // a little less mud, more air
      ride(L, R, sr);
      // glue compressor: stereo-linked RMS detector (so transients punch through), gain every 32 samples
      const threshold = -20, ratio = 1.8, knee = 8, makeup = 2.5;
      const attack = 1 - Math.exp(-32 / (0.025 * sr)), release = 1 - Math.exp(-32 / (0.25 * sr));
      let power = 0, g = 10 ** (makeup / 20);
      for (let i0 = 0; i0 < N; i0 += 32) {
        const i1 = Math.min(N, i0 + 32);
        let sum = 0;
        for (let i = i0; i < i1; i++) sum += 0.5 * (L[i] * L[i] + R[i] * R[i]);
        sum /= i1 - i0;
        power += (sum - power) * (sum > power ? attack : release);
        const over = 10 * Math.log10(power + 1e-12) - threshold;
        const reduce = over <= -knee / 2 ? 0 : over >= knee / 2 ? over * (1 / ratio - 1) : ((1 / ratio - 1) * (over + knee / 2) ** 2) / (2 * knee);
        const dg = (10 ** ((reduce + makeup) / 20) - g) / (i1 - i0);
        for (let i = i0; i < i1; i++) {
          g += dg;
          L[i] *= g;
          R[i] *= g;
        }
      }
      limit(L, R, sr, 0.92);
      // fades: a few ms in; the last hit decays to true silence before the end
      const fadeIn = 0.02 * sr, f0 = Math.round((sync.final + 0.35) * sr), f1 = Math.round((length - 0.06) * sr);
      for (let i = 0; i < N; i++) {
        let k = i < fadeIn ? i / fadeIn : 1;
        if (i > f0) k *= i >= f1 ? 0 : (1 - (i - f0) / (f1 - f0)) ** 2.4;
        L[i] = clamp(L[i] * k, -0.97, 0.97);
        R[i] = clamp(R[i] * k, -0.97, 0.97);
      }
    }

    // Peak of the waveform between samples i and i + 1 (4x windowed-sinc), which a DAC or
    // resampler will reconstruct even though no stored sample reaches it.
    const BETWEEN = [0.25, 0.5, 0.75].map((frac) => Float64Array.from({ length: 12 }, (_, j) => {
      const x = j - 5 - frac;
      return (Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos((Math.PI * x) / 6));
    }));
    function betweenPeak(x, i) {
      let peak = 0;
      for (const h of BETWEEN) {
        let v = 0;
        for (let j = 0; j < 12; j++) v += h[j] * x[i - 5 + j];
        peak = Math.max(peak, Math.abs(v));
      }
      return peak;
    }

    // Look-ahead true-peak limiter. The gain is a moving average of the minimum required
    // gain over the next `look` samples, so it is already down when a peak arrives.
    function limit(L, R, sr, ceiling) {
      const N = L.length, look = Math.round(0.005 * sr);
      const need = new Float32Array(N).fill(1);
      for (let i = 0; i < N; i++) {
        const a = Math.max(Math.abs(L[i]), Math.abs(R[i]));
        need[i] = Math.min(need[i], ceiling / Math.max(a, 1e-9));
        if (a < 0.6 * ceiling || i < 5 || i > N - 8) continue;
        const g = ceiling / Math.max(betweenPeak(L, i), betweenPeak(R, i), 1e-9);
        need[i] = Math.min(need[i], g);
        need[i + 1] = Math.min(need[i + 1], g);
      }
      const low = new Float32Array(N), queue = new Int32Array(N);
      let head = 0, tail = 0;
      for (let i = N - 1; i >= 0; i--) { // sliding-window minimum of need[i .. i+look-1]
        while (tail > head && need[queue[tail - 1]] >= need[i]) tail--;
        queue[tail++] = i;
        if (queue[head] >= i + look) head++;
        low[i] = need[queue[head]];
      }
      const release = 1 - Math.exp(-1 / (0.09 * sr));
      let h = 1;
      for (let i = 0; i < N; i++) low[i] = h = Math.min(low[i], h + (1 - h) * release);
      let sum = low[0] * look;
      for (let i = 0; i < N; i++) {
        sum += low[i] - low[Math.max(0, i - look)];
        const g = sum / look;
        L[i] *= g;
        R[i] *= g;
      }
    }

    // Add one rendered note to the dry and send buses: constant-power pan, sidechain duck, and a
    // few ms of fade at either end so nothing clicks.
    function mix(e, tmpL, tmpR, n, n0, fadeIn, fadeOut, pump, out, rev, dly) {
      const [outL, outR] = out, [revL, revR] = rev, [dlyL, dlyR] = dly;
      const angle = ((e.pan || 0) + 1) * (Math.PI / 4);
      const gl = e.gain * Math.SQRT2 * Math.cos(angle), gr = e.gain * Math.SQRT2 * Math.sin(angle);
      const duck = +(e.duck || 0), rv = +(e.rev || 0), dv = +(e.dly || 0);
      // half the notes have no delay send, and leaving it out of their loop is worth the repetition
      const end = Math.min(n, outL.length - n0);
      if (dv) {
        for (let i = 0; i < end; i++) {
          const k = n0 + i;
          let g = 1 - duck * pump[k];
          if (n - i < fadeOut) g *= (n - i) / fadeOut;
          if (i < fadeIn) g *= i / fadeIn;
          const l = tmpL[i] * gl * g, r = tmpR[i] * gr * g;
          outL[k] += l;
          outR[k] += r;
          revL[k] += l * rv;
          revR[k] += r * rv;
          dlyL[k] += l * dv;
          dlyR[k] += r * dv;
        }
      } else {
        for (let i = 0; i < end; i++) {
          const k = n0 + i;
          let g = 1 - duck * pump[k];
          if (n - i < fadeOut) g *= (n - i) / fadeOut;
          if (i < fadeIn) g *= i / fadeIn;
          const l = tmpL[i] * gl * g, r = tmpR[i] * gr * g;
          outL[k] += l;
          outR[k] += r;
          revL[k] += l * rv;
          revR[k] += r * rv;
        }
      }
    }

    // ============================================================ render
    function render(sampleRate, onProgress) {
      if (!events.length) compose();
      const sr = sampleRate, N = Math.round(length * sr);
      const report = onProgress || (() => {});
      const noise = new Float32Array(1 << 18), white = rng(0xbeef);
      for (let i = 0; i < noise.length; i++) noise[i] = white() * 2 - 1;
      const kit = {};
      const longest = Math.round(30 * sr);
      const ctx = {
        sr, noise,
        rand: rng(0xc0de),
        table: makeTables(sr),
        drum: (kind, tune) => (kit[kind + tune] ||= makeDrum(sr, kind, tune)),
        line: [new Float32Array(4096), new Float32Array(4096)],
        scratch: [0, 1, 2, 3].map(() => new Float32Array(4096)),
      };
      const out = [new Float32Array(N), new Float32Array(N)];
      const rev = [new Float32Array(N), new Float32Array(N)];
      const dly = [new Float32Array(N), new Float32Array(N)];
      const pump = pumpCurve(N, sr);
      const tmpL = new Float32Array(longest), tmpR = new Float32Array(longest);
      const edge = Math.round(0.004 * sr), soft = Math.round(0.0007 * sr), softString = Math.round(0.0016 * sr);

      // Hand every voice events with the same set of properties: V8 then keeps its optimised code
      // instead of discarding it each time a new combination of settings turns up.
      const blank = Object.fromEntries([...new Set(events.flatMap(Object.keys))].map((key) => [key, undefined]));
      events.forEach((ev, index) => {
        const e = { ...blank, ...ev }, voice = VOICES[e.type];
        const n = Math.min(longest, Math.round(voice.seconds(e, ctx) * sr));
        const n0 = Math.round(e.t * sr);
        if (Math.min(n, N - n0) <= 0) return;
        tmpL.fill(0, 0, n);
        tmpR.fill(0, 0, n);
        voice.render(ctx, e, tmpL, tmpR, n);
        const fadeIn = e.type === 'drum' ? 0 : e.type === 'pluck' ? softString : soft;
        mix(e, tmpL, tmpR, n, n0, fadeIn, edge, pump, out, rev, dly);
        if (index % 64 === 0) report(0.8 * (index / events.length));
      });

      space(out, rev, dly, pump, sr, (p) => report(0.8 + 0.15 * p));
      report(0.95);
      master(out[0], out[1], sr);
      report(1);
      return { left: out[0], right: out[1], sampleRate: sr };
    }

    // ============================================================ state for the visuals
    function pulse(list, T, tau) {
      let lo = 0, hi = list.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid][0] <= T + 1e-6) lo = mid + 1; else hi = mid;
      }
      let p = 0;
      for (let i = lo - 1; i >= 0 && T - list[i][0] < 6 * tau; i--) p = Math.max(p, list[i][1] * Math.exp(-Math.max(0, T - list[i][0]) / tau));
      return Math.min(1, p);
    }

    function state(T) {
      return {
        kick: pulse(kicks, T, 0.16),
        snare: pulse(snares, T, 0.13),
        hat: pulse(hats, T, 0.05),
        beat: Math.floor(T / BEAT + 1e-6),
        beatPhase: (T / BEAT + 1e-6) % 1,
        bar: Math.floor(T / BAR + 1e-6),
        energy: curve(energy, T),
      };
    }

    return { compose, render, state };
  };
})();
