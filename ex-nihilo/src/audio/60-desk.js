/* ─────────────────────────────────────────────────────────────────────────────
   THE SCORE, DESK — one channel strip for each instrument, the rides an engineer
   would make by hand, and the main bus.
   ───────────────────────────────────────────────────────────────────────────── */
E.orchestra.desk = ({ sr, B, STEP, clamp, mix, dB, pole, stereo }, cues) => {
  const { tan, tanh, abs, min, max, log2, PI } = Math;
  // level, then sends to hall, space and echo (all dB; absent = none), high-pass Hz, how far a kick pushes it down (0..1)
  const DESK = {
    piano: [-6, -12, -5, , 35],          strings: [-4.5, -10, -10, , 40, .25],  violins: [-2.4, -9, -10, , 90],       horns: [-3, -9, -10, , 60],
    trumpets: [1, -9, -10, , 150],       choir: [-4.5, -9, -6, , 90, .5],       air: [-4, -10, -5, , 120, .35],       organ: [-13, -9, -6, , 50, .75],
    pedal: [-4.5, -16, -14, , 20],       glass: [-2, -12, -5, -12, 120],        celesta: [0, -13, -10, -11, 120],     marimba: [-1.5, -14, -16, , 60],
    bell: [2, -10, -6, , 80],            tick: [-1, -16, -14, -14, 300],        spark: [-3, -14, -10, -8, 300],       harp: [.5, -12, -11, -14, 60],
    pizz: [3.2, -12, -16, , 80],         ondes: [-.6, -14, -12, -14, 100],     arp: [2, -18, -18, -9, 120, .6],      lead: [3, -14, -14, -9, 150, .5],
    bass: [0, , , , 25, .7],             glide: [-1, , , , 20, .5],              reese: [0, -20, , , 30, .95],         sub: [-3, , , , 20, .5],
    ring: [-10, -12, -6, , 300],         swarm: [0, -10, -4, , 40],             riser: [-2, -14, -14, , 60],
    kick: [1, , , , 20],                 snare: [1, -16, -26, , 100],           clap: [4, -15, -24, -20, 200],        hat: [3, -20, , , 3000],
    taiko: [-1.6, -9, -10, , 25],        tom: [-1, -11, -14, , 40],             timpani: [-1, -8, -10, , 40],         boom: [0, -16, -10, , 18],
    gong: [-15, -12, -8, , 40],          cymbal: [-11, -14, -10, , 250],        snap: [-7, -14, -8, -8, 60],          blast: [0, -14, -6, , 25],
    crackle: [-5, -14, -8, , 200],       whoosh: [-6, -14, -8, , 120],          wind: [-2, -14, -10, , 150],          rain: [-4, -20, -16, , 400],
    rumble: [2, -16, -10, , 25],         splash: [6, -10, -8, , 60],            bubble: [3, -12, -8, -10, 150],
  };
  // These sound at the listener's ear: the story's low-pass (under water, in the cloud) does not touch them.
  const CLOSE = new Set(['splash', 'bubble']);

  // Points in time → a curve. Frequencies are interpolated in octaves.
  const curve = (points, octaves) => t => {
    let k = 0; while (k + 1 < points.length && t >= points[k + 1][0]) k++;
    const [t0, a] = points[k], [t1, b] = points[k + 1] ?? [t0 + 1, a], x = clamp((t - t0) / (t1 - t0));
    return octaves ? a * (b / a) ** x : mix(a, b, x);
  };
  const { bang, dark: [starved, dark], cloud: [inside, outside], splash, divisions: [split, next, , fourth], spikes: [spike] } = cues;
  const within = x => mix(inside, outside, x);          // how much of the way through the cloud
  const RIDES = {
    // Low-pass over the orchestra, Hz: inside the cloud, under water, in the dark, and before the piano.
    muffle: curve([[inside - .15, 20000], [inside + .2, 600], [within(.35), 700], [within(.67), 1300], [outside, 8000], [outside + 1.5, 20000],
      [splash + .25, 20000], [splash + .85, 420], [splash + 1.6, 460], [split - 2, 850], [split + .5, 2400], [next + .75, 6500], [fourth + 1.25, 20000],
      [164.5, 20000], [168, 1700], [spike - .05, 2400], [spike, 20000], [212.5, 20000], [216, 2600], [218, 2600], [225, 20000]], true),
    // The silences: a moment before the bang, before the water, a beat before the drop, the end; and a breath before the theme, the full machine
    // and the last chord.
    hush: curve([[bang - .07, 1], [bang - .05, 0], [bang - .005, 0], [bang, 1], [127.84, 1], [127.9, .3], [127.99, .3], [128, 1],
      [splash - .2, 1], [splash - .1, .1], [splash - .01, .1], [splash, 1], [191.44, 1], [191.5, 0], [191.99, 0], [192, 1],
      [199.86, 1], [199.9, .3], [199.99, .3], [200, 1], [249.74, 1], [249.8, .1], [249.99, .1], [250, 1], [255.4, 1], [255.95, 0]]),
    // The engineer's hand on the fader, dB. It leans down through the build-ups, so that there is somewhere to arrive. The evening theme and the
    // finale grow by themselves, in the way they are written: there it sets the level, and leans back a decibel to make room for the last chord.
    fader: curve([[24, 0], [31.95, -1], [32, 0], [66, 0], [73.95, -3], [74, -.5], [starved, -.6], [dark - .02, -3.6], [dark, 0],
      [122, 0], [127.95, -2.4], [128, -2.1], [splash - .1, -2.1], [splash, .5], [splash + 1, 0],
      [180, 0], [188, -1.4], [191.4, -4], [192, 0], [196, 0], [199.95, -1.9], [200, -.3], [207.95, -1.9], [208, 0], [212, 0],
      [234, 0], [239.95, -1.2], [240, 0], [241, -.5], [248, -.3], [249.8, -1.2], [250, 1.2]]),
    // The first breath closes to a point, the bang throws it open. The drop and the finale are wider than life.
    width: curve([[0, 1], [bang - .07, 0], [bang, 1.12], [8, 1], [191.9, 1], [192, 1.35], [193.5, 1], [239.9, 1], [240, 1.15]]),
  };

  // The main bus, one stage after another, each working on a block in place.
  const CEILING = dB(-2.4), FORESIGHT = 4;              // FORESIGHT: how many blocks the limiter sees coming, 7 ms
  const mainBus = rides => {
    // Tone: the story's low-pass, then a little air: 3 dB up at 8 kHz.
    const airy = pole(7000), tones = [new Float64Array(3), new Float64Array(3)];
    const tone = (x, s, cutoff) => {
      const g = tan(PI * min(cutoff, .45 * sr) / sr), a1 = 1 / (1 + g * (g + 1.3)), a2 = g * a1, a3 = g * a2; let [u, v, dull] = s;
      for (let i = 0; i < B; i++) {
        const v3 = x[i] - v, v1 = a1 * u + a2 * v3, v2 = v + a2 * u + a3 * v3; u = 2 * v1 - u; v = 2 * v2 - v;
        dull += airy * (v2 - dull); x[i] = v2 + 1.1 * (v2 - dull);
      }
      s[0] = u; s[1] = v; s[2] = dull;
    };
    // Image: the silences, the width, and nothing but mono below 120 Hz. Returns the power above 90 Hz, which is what the ear goes by.
    const deep = pole(120), hum = pole(90), m = new Float64Array(3); let loud = 1, wide = 1;
    const image = (L, R, toLoud, toWide) => {
      let [side1, side2, low] = m, power = 0;
      for (let i = 0; i < B; i++) {
        const k = i / B, amp = .5 * mix(loud, toLoud, k), mid = amp * (L[i] + R[i]); let side = amp * mix(wide, toWide, k) * (L[i] - R[i]);
        side1 += deep * (side - side1); side -= side1; side2 += deep * (side - side2); side -= side2;
        L[i] = mid + side; R[i] = mid - side; low += hum * (mid - low); power += (mid - low) ** 2 + side * side;
      }
      m[0] = side1; m[1] = side2; m[2] = low; loud = toLoud; wide = toWide;
      return power / B;
    };
    // Bus compressor, 3:2 above −18.5 dBFS with a wide knee, 25 ms in and 300 ms out, then tape and the fader. It has to be gentle: whatever it
    // takes off a tutti it also takes off every crescendo. Returns the highest peak, also between the samples, where a wave can rise higher than on them.
    const tails = [new Float64Array(5), new Float64Array(5)]; let average = 0, squeeze = 1, lift = 1;
    const tape = (channels, power, toLift) => {
      average += (power - average) * STEP / .03;
      const over = 10 * log2(average + 1e-12) * .30103 + 18.5, wanted = dB(over < -5 ? 0 : over > 5 ? -over / 3 : -((over + 5) ** 2) / 60);
      const to = squeeze + (wanted - squeeze) * STEP / (wanted < squeeze ? .025 : .3);
      let peak = 0;
      channels.forEach((ch, n) => {
        let [a, b, c, d, e] = tails[n];
        for (let i = 0; i < B; i++) {
          const x = ch[i] = 1.25 * mix(lift, toLift, i / B) * tanh(.67 * mix(squeeze, to, i / B) * ch[i]);
          peak = max(peak, abs(x), abs(.5859 * (c + d) - .0977 * (b + e) + .0117 * (a + x))); a = b; b = c; c = d; d = e; e = x;
        }
        tails[n].set([a, b, c, d, e]);
      });
      squeeze = to; lift = toLift;
      return peak;
    };
    // Limiter: its gain at the edge of a block is low enough for both neighbours, and slides towards the dips to come.
    const line = Array.from({ length: FORESIGHT + 1 }, stereo), need = new Float64Array(FORESIGHT + 1).fill(1); let at = 0, gain = 1;
    const limit = (peak, out) => {
      need.copyWithin(0, 1); need[FORESIGHT] = min(1, CEILING / peak); at = (at + 1) % (FORESIGHT + 1);
      let to = min(1, gain + (1 - gain) * STEP / .15);
      for (let k = 0; k < FORESIGHT; k++) to = min(to, min(need[k], need[k + 1]) + k / FORESIGHT);
      const { L, R } = line[at];
      for (let i = 0; i < B; i++) { const g = mix(gain, to, i / B); out.L[i] = g * L[i]; out.R[i] = g * R[i]; }
      gain = to;
    };
    return (bus, close, out, now) => {
      const { L, R } = line[at], cutoff = rides.muffle(now); L.set(bus.L); R.set(bus.R);
      tone(L, tones[0], cutoff); tone(R, tones[1], cutoff);
      for (let i = 0; i < B; i++) { L[i] += close.L[i]; R[i] += close.R[i]; }
      limit(tape([L, R], image(L, R, rides.hush(now + STEP), rides.width(now + STEP)), dB(rides.fader(now + STEP))), out);
    };
  };
  return { DESK, CLOSE, RIDES, mainBus, FORESIGHT };
};
