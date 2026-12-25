/* ─────────────────────────────────────────────────────────────────────────────
   THE SCORE — 256 seconds of film music with no recordings in it.

   Instruments are built from maths, the piece is a list of notes, and together
   they are mixed down to stereo. `E.orchestra` holds the parts of the machine:
   sound, instruments, writing, film, beds, desk and band. Each is one function
   that knows nothing but its arguments, because the page sends them to a worker as
   text. Node runs the same text to check the music and to export the soundtrack;
   its samples and the browser's agree to within rounding.

   The motif is D A E F: two bare fifths, then the note that decides between
   minor and major. Turned upside down it ends a semitone lower, in the other
   mode. Every act states it, hides it or takes it apart, most of them over the
   same falling bass (1 6 5 4), and no phrase comes to rest on D until 250 s.

   This file: tables, sources of sound, a filter and two rooms.
   ───────────────────────────────────────────────────────────────────────────── */
E.orchestra = {};

E.orchestra.sound = sr => {
  const { sin, cos, tan, exp, sqrt, abs, tanh, min, max, floor, ceil, round, log2, PI } = Math, TAU = 2 * PI;
  const B = 80, STEP = B / sr;                        // control block. At 48 kHz a sixteenth note is exactly 75 of them.
  const clamp = (x, lo = 0, hi = 1) => x < lo ? lo : x > hi ? hi : x, mix = (a, b, k) => a + (b - a) * k;
  const hz = m => 440 * 2 ** ((m - 69) / 12), dB = x => 10 ** (x / 20);
  const pole = f => 1 - exp(-TAU * f / sr);           // how far a one-pole low-pass at f Hz moves in one sample
  const stereo = () => ({ L: new Float64Array(B), R: new Float64Array(B) });
  const dice = seed => {                              // repeatable random numbers, 0..1
    let a = Math.imul(seed | 0, 0x9E3779B1) ^ 0x5bd1e995;
    return () => {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  /* ── tables ─────────────────────────────────────────────────────────────── */
  const twiddle = { n: 0 };
  function fft(re, im) {                              // spectrum → signal, in place
    const n = re.length;
    if (twiddle.n < n) {
      const turn = f => Float64Array.from({ length: n / 2 }, (_, i) => f(TAU * i / n)); Object.assign(twiddle, { n, c: turn(cos), s: turn(sin) });
    }
    const { c, s } = twiddle, every = twiddle.n / n;
    for (let i = 1, j = 0; i < n; i++) {
      let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b;
      if (i < j) { const x = re[i], y = im[i]; re[i] = re[j]; im[i] = im[j]; re[j] = x; im[j] = y; }
    }
    for (let h = 1, w = every * (n >> 1); h < n; h <<= 1, w >>= 1) {
      for (let i = 0; i < n; i += 2 * h) for (let a = i, b = i + h, k = 0; a < i + h; a++, b++, k += w) {
        const x = re[b] * c[k] - im[b] * s[k], y = re[b] * s[k] + im[b] * c[k];
        re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
      }
    }
  }

  // One cycle of a wave given the strength of its harmonics, once per octave of cut-off so that it never aliases.
  const CYCLE = 2048;
  const wave = strength => {
    const octaves = Array.from({ length: 11 }, (_, o) => {
      const re = new Float64Array(CYCLE), im = new Float64Array(CYCLE);
      for (let n = 1; n <= min(1024 >> o, 1023); n++) { const a = strength(n); im[n] = -a / 2; im[CYCLE - n] = a / 2; }
      fft(re, im);
      return Float32Array.from({ length: CYCLE + 1 }, (_, i) => re[i % CYCLE]);
    });
    return f => octaves[clamp(ceil(log2(1024 * f / (.46 * sr))), 0, 10)];
  };
  const lazy = make => { let made; return f => (made ||= make())(f); };
  const WAVES = {
    sine: lazy(() => wave(n => n === 1 ? 1 : 0)),
    saw: lazy(() => wave(n => .55 / n)),
    square: lazy(() => wave(n => n % 2 ? .75 / n : 0)),
    flute: lazy(() => wave(n => [0, 1, .09, .13, .02, .03, .006, .008][n] || 0)),                                     // stopped wooden pipe
    principal: lazy(() => wave(n => n < 26 ? .8 * [0, 1, .62, .42, .26, .2, .13, .1, .075][n] || .5 * n ** -1.25 : 0)), // open metal pipe
    reed: lazy(() => wave(n => n < 60 ? .42 * n ** -.35 * exp(-n / 13) * (1 + 1.1 * exp(-((n - 5) ** 2) / 9)) : 0)),      // brass tongue
    ondes: lazy(() => wave(n => [0, 1, .4, .25, .15, .1, .07, .05, .035, .025, .018][n] || 0)),
  };

  // Whatever has too many voices to count is drawn as a spectrum with random phases (after Nasca's PADsynth, 2011). One inverse FFT turns
  // it into a seamless loop, with the left channel in its real part and the right in its imaginary part.
  const LOOP = 1 << 17, QUIET = 6000;                 // loudness in 16-bit steps: 15 dB of room for peaks, rounding noise 87 dB down
  const bump = (f, centre, width, gain) => gain / (1 + ((f - centre) / width) ** 2);
  // Twenty players are never quite in tune, so each harmonic is a band. In recordings its strength falls off as 1 / (1 + x²): the skirts
  // are wide, and towards the top they run together into what one takes for the noise of bows. tone: strength of harmonic n, at f Hz.
  const section = (cents, breath, tone) => m => {
    const f0 = hz(m), lines = [];
    const line = n => { const w = max(n * f0 * (2 ** (cents / 1200) - 1), 1.5 * sr / LOOP); return { w, g: tone(n, n * f0, m) / sqrt(w) }; };
    return f => {
      let power = breath * breath / f0; const near = round(f / f0);
      for (let n = max(1, near - 1); n <= near + 1; n++) {
        const { w, g } = lines[n] ??= line(n); power += (g / (1 + ((f - n * f0) / w) ** 2)) ** 2;
      }
      return power;
    };
  };
  const wood = size => f => {
    f *= size; return (.35 + bump(f, 285, 55, .5) + bump(f, 490, 130, .25) + bump(f, 2600, 700, .4)) / (1 + (f / 12000) ** 3);
  };
  const vowel = (...formants) => f => formants.reduce((s, x) => s + bump(f, ...x), .005);                             // [Hz, width, gain]
  const MEN_AH = vowel([620, 90, 1], [1060, 120, .9], [2600, 200, .1], [3000, 250, .1]);
  const MEN_OO = vowel([310, 90, 1], [720, 110, .22], [2300, 180, .03]);
  const WOMEN_AH = vowel([780, 110, 1], [1240, 140, 1.25], [2900, 220, .03], [3400, 280, .14]);
  const WOMEN_OO = vowel([400, 130, 1], [840, 140, .2], [2700, 220, .025]);
  const SPECTRA = {                                   // for sections around note m: power at f Hz
    strings: section(15, 0, (n, f, m) => wood(m < 45 ? 2.5 : m < 60 ? 1.8 : m < 67 ? 1.25 : m < 80 ? 1 : .7)(f) / n),
    trumpets: section(9, 0, (n, f) => n ** -.2 * (.4 + bump(f, 1250, 600, 1.1)) / (1 + (f / 5200) ** 3)),
    horns: section(11, 0, (n, f) => n ** -.3 * (.5 + bump(f, 420, 260, 1.2)) / (1 + (f / 3600) ** 3)),
    ah: section(24, .0035, (n, f, m) => n ** -.7 * (m < 58 ? MEN_AH : WOMEN_AH)(f)),
    oo: section(22, .0035, (n, f, m) => n ** -1.1 * (m < 58 ? MEN_OO : WOMEN_OO)(f)),
    air: section(26, .006, n => [0, 1, .35, .12, 0, .05][n] || 0),
    // A bronze plate has a mode every dozen hertz, most of them faint. It sings above 3 kHz.
    bronze: (_, roll) => f => {
      const ring = roll() < .035 ? roll() : .02; return (ring * (.28 + 1 / (1 + (3800 / f) ** 4)) / (1 + (300 / f) ** 2) / (1 + (f / 11000) ** 6)) ** 2;
    },
  };
  const loops = new Map();
  const loop = (name, m) => {
    const zone = name === 'bronze' ? 60 : round(m / 5) * 5, key = name + zone; if (loops.has(key)) return loops.get(key);
    const roll = dice(zone * 77 + name.length), spectrum = SPECTRA[name](zone, roll), re = new Float64Array(LOOP), im = new Float64Array(LOOP);
    const bin = sr / LOOP; let total = 0;
    for (let k = 1; k * bin < min(16000, .45 * sr); k++) {
      const power = spectrum(k * bin), g = sqrt(power), a = TAU * roll(), b = TAU * roll(); total += power;
      re[k] = g * (cos(a) - sin(b)); im[k] = g * (sin(a) + cos(b));                   // left + i·right …
      re[LOOP - k] = g * (cos(a) + sin(b)); im[LOOP - k] = g * (cos(b) - sin(a));     // … and its mirror, so that both come out real
    }
    fft(re, im);
    // Random phases make the loudness of a loop wander by 3 dB. In recorded sections it wanders by 1 to 2: take out 60 % of it.
    const HOP = 128, hops = LOOP / HOP, near = round(max(.02, 1 / hz(zone)) * sr / HOP), usual = 2 * total;
    const around = (x, i) => { let sum = 0; for (let k = -near; k <= near; k++) sum += x[(i + k + hops) % hops]; return sum / (2 * near + 1); };
    const smooth = x => x.map((_, i) => around(x, i)), both = new Int16Array(2 * LOOP + 2);
    [re, im].forEach((x, side) => {                   // left and right lie side by side, small enough to stay in the cache
      const power = new Float64Array(hops); for (let i = 0; i < LOOP; i++) power[floor(i / HOP)] += x[i] ** 2 / HOP;
      const gain = smooth(smooth(power)).map(p => QUIET / sqrt(2 * usual) * (p / usual) ** -.3);
      for (let i = 0; i <= LOOP; i++) {
        const at = i % LOOP, k = floor(at / HOP), g = mix(gain[k], gain[(k + 1) % hops], at / HOP - k); both[2 * i + side] = clamp(g * x[at], -32768, 32767);
      }
    });
    const made = { f0: hz(zone), both }; loops.set(key, made); return made;
  };

  /* ── sources ────────────────────────────────────────────────────────────────
     Each returns render(l, r, age, level), which adds one block to l and r.
     `age` is seconds since the note began, `level` its loudness now, 0..1.    */

  // Anything struck or plucked is a sum of dying sines: [Hz, strength, seconds to fall 60 dB, pan]. Each is a two-pole resonator,
  // y[n] = 2ρ·cos(ω)·y[n−1] − ρ²·y[n−2]. Four run side by side because the recurrence waits on itself, not on arithmetic.
  // A negative decay time plays the note backwards over `length` seconds.
  const struck = (modes, start = 0, length = 0) => {
    modes = modes.filter(([f, g]) => f < .45 * sr && g).sort((a, b) => b[2] - a[2]);
    while (modes.length % 4) modes.push([100, 0, .01, 0]);
    const n0 = round(start * sr), column = f => Float64Array.from(modes, f);
    const w = column(([f]) => TAU * f / sr), rho = column(([, , t]) => 10 ** (-3 / (t * sr)));
    const amp = column(([, g, t]) => t < 0 ? g * 10 ** (3 * length / t) : g);
    const c = column((_, i) => 2 * rho[i] * cos(w[i])), d = column((_, i) => rho[i] * rho[i]);
    const left = column(([, , , pan], i) => amp[i] * sqrt(.5 - .5 * pan)), right = column(([, , , pan], i) => amp[i] * sqrt(.5 + .5 * pan));
    const y1 = column((_, i) => rho[i] ** (n0 - 1) * sin(w[i] * (n0 - 1))), y2 = column((_, i) => rho[i] ** (n0 - 2) * sin(w[i] * (n0 - 2)));
    const silent = modes.map(([, g, t]) => t < 0 ? Infinity : t * (log2(abs(g) + 1e-9) * .30103 + 4.6) / 3);          // when each falls below −92 dB
    let live = modes.length;
    return (l, r, age) => {
      while (live > 0 && age > max(silent[live - 1], silent[live - 2], silent[live - 3], silent[live - 4])) live -= 4;
      for (let m = 0; m < live; m += 4) {
        let a0 = y1[m], b0 = y2[m], a1 = y1[m + 1], b1 = y2[m + 1], a2 = y1[m + 2], b2 = y2[m + 2], a3 = y1[m + 3], b3 = y2[m + 3];
        const c0 = c[m], c1 = c[m + 1], c2 = c[m + 2], c3 = c[m + 3], d0 = d[m], d1 = d[m + 1], d2 = d[m + 2], d3 = d[m + 3];
        const l0 = left[m], l1 = left[m + 1], l2 = left[m + 2], l3 = left[m + 3], r0 = right[m], r1 = right[m + 1], r2 = right[m + 2], r3 = right[m + 3];
        for (let i = 0; i < B; i++) {
          const p = c0 * a0 - d0 * b0, q = c1 * a1 - d1 * b1, s = c2 * a2 - d2 * b2, t = c3 * a3 - d3 * b3;
          b0 = a0; a0 = p; b1 = a1; a1 = q; b2 = a2; a2 = s; b3 = a3; a3 = t;
          l[i] += l0 * p + l1 * q + l2 * s + l3 * t; r[i] += r0 * p + r1 * q + r2 * s + r3 * t;
        }
        y1[m] = a0; y2[m] = b0; y1[m + 1] = a1; y2[m + 1] = b1; y1[m + 2] = a2; y2[m + 2] = b2; y1[m + 3] = a3; y2[m + 3] = b3;
      }
    };
  };

  // A section of players: read the loop at the right speed, and let loudness open the tone as it does on real instruments.
  const ensemble = (name, m, seed, bright, { waver = 4, bend, pan = 0 } = {}) => {
    const { both, f0 } = loop(name, m), roll = dice(seed * 31 + m), phase = roll() * 6, base = hz(m) / f0, start = floor(roll() * LOOP);
    const gl = sqrt(1 - pan) / QUIET, gr = sqrt(1 + pan) / QUIET;
    const s = new Float64Array([0, 0, 0, 0, -1]);
    return (l, r, age, level) => {
      let [l1, l2, r1, r2, p] = s; if (p < 0) p = (start + base * age * sr) % LOOP;
      const w = base * 2 ** (waver * sin(phase + 1.7 * age) / 1200 + (bend ? bend(age) / 12 : 0)), k = pole(min(bright(level), .4 * sr));
      for (let i = 0; i < B; i++) {
        const j = p | 0, x = p - j, a = both[2 * j], b = both[2 * j + 1];
        l1 += k * (a + x * (both[2 * j + 2] - a) - l1); r1 += k * (b + x * (both[2 * j + 3] - b) - r1);
        l2 += k * (l1 - l2); r2 += k * (r1 - r2);
        l[i] += gl * l2; r[i] += gr * r2;
        p += w; if (p >= LOOP) p -= LOOP;
      }
      s[0] = l1; s[1] = l2; s[2] = r1; s[3] = r2; s[4] = p;
    };
  };

  // Single-cycle oscillators: [wave, ratio, gain, pan, cents]. `pitch(age, level)` is in semitones.
  const oscillators = (pitch, parts, { id, age }) => {
    let turns = 0;                                    // for a note joined half-way: how far round it would be by now
    for (let t = age - STEP; t > -STEP / 2; t -= STEP) turns += hz(pitch(max(0, t), .6)) * STEP;
    const roll = dice(id), phase = parts.map(([, ratio, , , cents = 0]) => (roll() + turns * ratio * 2 ** (cents / 1200)) % 1);
    return (l, r, age, level) => {
      const f0 = hz(pitch(age, level));
      for (let k = 0; k < parts.length; k++) {
        const [name, ratio, gain, pan = 0, cents = 0] = parts[k], f = f0 * ratio * 2 ** (cents / 1200), T = WAVES[name](f), w = f / sr;
        const gl = gain * sqrt(.5 - .5 * pan), gr = gain * sqrt(.5 + .5 * pan);
        let p = phase[k];
        for (let i = 0; i < B; i++) {
          const x = p * CYCLE, j = x | 0, s = T[j] + (x - j) * (T[j + 1] - T[j]); l[i] += gl * s; r[i] += gr * s;
          p += w; if (p >= 1) p -= 1;
        }
        phase[k] = p;
      }
    };
  };

  // A sine whose pitch falls (or rises) from one frequency to another: kicks, drums, sub-drops, bubbles.
  const plunge = (from, to, tau, { drive = 0, pan = 0 } = {}) => {
    const T = WAVES.sine(100), k = exp(-1 / (tau * sr)), gl = sqrt(.5 - .5 * pan), gr = sqrt(.5 + .5 * pan);
    const s = new Float64Array([0, from - to]);
    return (l, r) => {
      let [p, bend] = s;
      for (let i = 0; i < B; i++) {
        const x = p * CYCLE, j = x | 0; let y = T[j] + (x - j) * (T[j + 1] - T[j]); if (drive) y = tanh(drive * y);
        l[i] += gl * y; r[i] += gr * y; p += (to + bend) / sr; p -= floor(p); bend *= k;
      }
      s[0] = p; s[1] = bend;
    };
  };

  // White noise. `dust` below 1 thins it to separate crackles (rain, sparks) of the same loudness.
  const noise = (seed, { dust = 1, width = 1, pan = 0 } = {}) => {
    const state = new Int32Array([Math.imul(seed + 11, 0x9E3779B1) | 1]), up = dust < 1 ? dust ** -1.5 : 1, gl = sqrt(1 - pan), gr = sqrt(1 + pan);
    return (l, r) => {
      let s = state[0];
      for (let i = 0; i < B; i++) {
        s ^= s << 13; s ^= s >>> 17; s ^= s << 5; const x = s * 2 ** -31, a = abs(x) < dust ? x * up : 0;
        s ^= s << 13; s ^= s >>> 17; s ^= s << 5; const y = s * 2 ** -31, b = abs(y) < dust ? y * up : 0;
        l[i] += gl * a; r[i] += gr * (width * b + (1 - width) * a);
      }
      state[0] = s;
    };
  };

  // Zero-delay state-variable filter (Simper 2013) around a source. shape: 'low' | 'band' | 'high'.
  const filter = (source, cutoff, { q = .7, poles = 2, shape = 'low', drive = 0 } = {}) => {
    const s = new Float64Array(8), low = +(shape === 'low'), band = +(shape === 'band'), high = +(shape === 'high');
    return (l, r, age, level) => {
      source(l, r, age, level);
      const g = tan(PI * clamp(cutoff(age, level), 16, .45 * sr) / sr);
      for (let stage = 0; stage < poles / 2; stage++) for (let side = 0; side < 2; side++) {
        const x = side ? r : l, at = stage * 4 + side * 2, k = 1 / (stage || poles === 2 ? q : .6), push = stage ? 0 : drive;
        const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
        let u = s[at], v = s[at + 1];
        for (let i = 0; i < B; i++) {
          const v0 = push ? tanh(push * x[i]) : x[i], v3 = v0 - v, v1 = a1 * u + a2 * v3, v2 = v + a2 * u + a3 * v3;
          u = 2 * v1 - u; v = 2 * v2 - v;
          x[i] = low * v2 + band * k * v1 + high * (v0 - k * v1 - v2);
        }
        s[at] = u; s[at + 1] = v;
      }
    };
  };

  /* ── rooms ──────────────────────────────────────────────────────────────── */
  // Feedback delay network (Jot & Chaigne 1991). Sixteen delays feed one another through an orthogonal matrix, which neither makes
  // nor loses energy, so the filters alone set how long each frequency lasts. The delays drift so that no resonance can ring.
  const room = ({ short, long, seconds, bright, shimmer = 0 }) => {
    const N = 16, SIZE = 1 << 14, MASK = SIZE - 1, lines = new Float32Array(N * SIZE), roll = dice(short * 1e4);
    const taps = Array.from({ length: N }, () => new Float64Array(B)), state = new Float64Array(N);
    const len = Array.from({ length: N }, (_, k) => round(sr * short * (long / short) ** ((k + .6 * (roll() - .5)) / (N - 1))));
    const keep = len.map(d => 10 ** (-3 * d / (sr * seconds)) / 2), damp = len.map(d => pole(bright * sqrt(sr * short / d)));
    const rate = len.map(() => .23 + .7 * roll()), phase = len.map(() => TAU * roll());
    const drift = (k, t) => len[k] + 9 * sr / 48000 * (1 + sin(TAU * rate[k] * t + phase[k]));
    // Allpasses smear each sound before it enters. The lengths of the first four are from Dattorro 1997.
    const smear = [142, 107, 379, 277, 151, 113, 367, 283].map((d, k) => ({ d: round(d * sr / 29761), g: k % 4 < 2 ? .72 : .6, buf: new Float32Array(2048) }));
    const up = new Float32Array(2 * SIZE), a = new Float64Array(B), b = new Float64Array(B);
    let w = 0;
    const diffuse = (x, from) => {
      for (let k = from; k < from + 4; k++) {
        const { d, g, buf } = smear[k];
        for (let i = 0; i < B; i++) {
          const at = (w + i) & 2047, old = buf[(at - d) & 2047], v = x[i] - g * old; buf[at] = v; x[i] = old + g * v;
        }
      }
    };
    return (inL, inR, outL, outR, now) => {
      for (let i = 0; i < B; i++) { a[i] = inL[i]; b[i] = inR[i]; }
      if (shimmer) for (let i = 0; i < B; i++) {      // an octave up, by reading the tail back twice as fast through two overlapping windows
        const W = 4096, x = (w + i) % W, y = (x + W / 2) % W, fade = sin(PI * x / W) ** 2, at = w + i + 2 * SIZE;
        const p = (at - W + x) & MASK, q = (at - W + y) & MASK;
        a[i] += shimmer * (fade * up[p] + (1 - fade) * up[q]); b[i] += shimmer * (fade * up[SIZE + p] + (1 - fade) * up[SIZE + q]);
      }
      diffuse(a, 0); diffuse(b, 4);
      for (let k = 0; k < N; k++) {
        const x = taps[k], base = k * SIZE, g = keep[k], c = damp[k], d0 = drift(k, now), slope = (drift(k, now + STEP) - d0) / B;
        let s = state[k];
        for (let i = 0; i < B; i++) {
          const at = w + i + SIZE - d0 - slope * i, j = floor(at), f = at - j, y = lines[base + (j & MASK)];
          s += c * (y + f * (lines[base + ((j + 1) & MASK)] - y) - s); x[i] = g * s;
        }
        state[k] = s;
      }
      for (let i = 0; i < B; i++) {
        let l = 0, r = 0; const at = (w + i) & MASK;
        for (let k = 0; k < 4; k++) {                 // Hadamard on each group of four, then deal the results out across the groups
          const p = taps[4 * k][i], q = taps[4 * k + 1][i], s = taps[4 * k + 2][i], t = taps[4 * k + 3][i], send = .35 * (k & 1 ? -1 : 1);
          lines[k * SIZE + at] = p + q + s + t + send * a[i]; lines[(4 + k) * SIZE + at] = p - q + s - t + send * b[i];
          lines[(8 + k) * SIZE + at] = p + q - s - t + send * a[i]; lines[(12 + k) * SIZE + at] = p - q - s + t - send * b[i];
          l += k & 1 ? p - s : p + s; r += k & 2 ? q - t : q + t;
        }
        if (shimmer) { up[at] = l; up[SIZE + at] = r; }
        outL[i] += l; outR[i] += r;
      }
      w = (w + B) & (2 * SIZE - 1);
    };
  };

  // Ping-pong delay: repeats cross between the speakers and lose their top and bottom as they go.
  const pingpong = (seconds, feedback) => {
    const MASK = (1 << 15) - 1, n = round(seconds * sr), a = new Float32Array(MASK + 1), b = new Float32Array(MASK + 1), s = new Float64Array(4);
    const soft = pole(3400), thin = pole(260);
    let w = 0;
    return (inL, inR, outL, outR) => {
      for (let i = 0; i < B; i++, w++) {
        const x = a[(w - n) & MASK], y = b[(w - n) & MASK];
        s[0] += soft * (x - s[0]); s[1] += thin * (s[0] - s[1]); s[2] += soft * (y - s[2]); s[3] += thin * (s[2] - s[3]);
        const l = s[0] - s[1], r = s[2] - s[3];
        a[w & MASK] = inL[i] + feedback * r; b[w & MASK] = inR[i] + feedback * l; outL[i] += l; outR[i] += r;
      }
    };
  };

  return { sr, B, STEP, clamp, mix, hz, dB, pole, stereo, dice, struck, ensemble, oscillators, plunge, noise, filter, room, pingpong };
};
