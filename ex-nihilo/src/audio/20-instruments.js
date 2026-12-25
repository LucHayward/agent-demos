/* ─────────────────────────────────────────────────────────────────────────────
   THE SCORE, INSTRUMENTS — each a small physical model or a synthesiser.
   name(note) → layers [source, gain, attack, decay, sustain, release, delay].
   A note n has n.m pitch (MIDI), n.v loudness 0..1, n.d length, n.id, n.age when
   it is joined half-way, n.pan −1..1, and whatever else its instrument knows.
   ───────────────────────────────────────────────────────────────────────────── */
E.orchestra.instruments = ({ sr, clamp, hz, dice, struck, ensemble, oscillators, plunge, noise, filter }) => {
  const { sin, exp, sqrt, abs, min, max, PI } = Math, TAU = 2 * PI;
  const falls = (from, to, tau) => age => to + (from - to) * exp(-age / tau);
  const sweeps = (from, to, seconds, curve = 1) => age => from * (to / from) ** (clamp(age / seconds) ** curve);
  // One voice: it slides out of the note it comes `from`; vibrato grows on the long ones, and with their loudness.
  const singing = (n, { glide = .03, depth = .16, rate = 5.4 } = {}) => (age, level) =>
    n.m + ((n.from ?? n.m) - n.m) * exp(-age / glide) + depth * (.3 + 1.1 * level) * clamp((age - .15) / .5) * sin(TAU * rate * age + n.id);

  // Struck bars and bowls. Per mode: ratio to the fundamental, strength, ring time.
  const BARS = {
    marimba: { ring: 1.5, track: 20, modes: [[1, 1, 1], [3.98, .22, .28], [9.7, .3, .08], [16.4, .06, .04]] },         // cut so that mode 2 is two octaves up
    glass: { ring: 4.2, track: 26, modes: [[1, .62, 1], [1.0018, .38, .9], [2.32, .3, .62], [4.25, .15, .38], [6.63, .07, .2], [9.38, .04, .1]] },
    celesta: { ring: 2.6, track: 20, modes: [[1, 1, 1], [2, .1, .7], [2.76, .18, .35], [5.4, .14, .16], [8.93, .08, .08]] },
    bell: { ring: 9, track: 36, modes: [[.5, .5, 1.3], [1, .8, 1], [1.183, .55, .75], [1.506, .3, .55], [2, .7, .5],
      [2.514, .25, .32], [2.662, .22, .28], [3.011, .2, .22], [4.166, .16, .14], [5.433, .1, .1]] },
    tick: { ring: .1, track: 60, modes: [[.5, .7, 1.2], [1, 1, 1], [1.62, .8, .8], [2.47, .6, .6], [3.9, .4, .4]] },
    spark: { ring: .3, track: 40, modes: [[1, 1, 1], [1.41, .6, .7], [2.09, .5, .5], [2.93, .35, .4], [4.1, .2, .25]] },
  };
  const bar = (kind, n, hardness = 1) => {
    const { ring, track, modes } = BARS[kind], pan = n.pan ?? 0, f = hz(n.m), long = ring * 2 ** ((69 - n.m) / track) * (n.ring ?? 1);
    const mode = ([ratio, g, t], k) => {
      const loud = g * (k ? min(1, .35 + n.v * hardness) : 1), seconds = long * t * (n.back ? -1 : 1);
      return [f * ratio, loud, seconds, clamp(pan + (k % 2 ? .18 : -.18), -1, 1)];
    };
    return struck(modes.map(mode), n.age, n.d);
  };
  // A plucked string: where the finger was decides which harmonics are missing, how soft it was how many there are.
  const string = (n, { ring, dull, pluck, loss, finger }) => {
    const f = hz(n.m), roll = dice(n.m * 57 + 5), modes = [], pan = n.pan ?? 0;
    for (let k = 1; k * f < 9000 && k < 40; k++) {
      const strength = abs(sin(PI * k * pluck)) / k ** dull * exp((1 - k) * f / (finger * (.4 + n.v))) * (.7 + .6 * roll());
      modes.push([k * f * (1 + 4e-5 * k * k), strength, ring * 2 ** ((57 - n.m) / 22) / (1 + loss * k), clamp(pan + .3 * (roll() - .5), -1, 1)]);
    }
    return struck(modes, n.age);
  };

  // The overtones of a drum head, as ratios to its lowest tone. A membrane's are not harmonic, and the higher they are the sooner they are gone.
  const HEAD = [1.59, 2.14, 2.3, 2.65, 2.92, 3.16, 3.5, 3.65, 4.06, 4.6, 5.13, 5.97, 6.75, 7.9, 9.2, 11, 13.4, 16.5, 20, 24];
  // No two strokes land on the same spot, so no two sound the same: each is tuned and coloured a little differently. Soft ones are duller.
  const spot = n => n.m + .5 * (dice(n.id * 97 + 3)() - .5);
  const skin = (n, ring) => {
    const roll = dice(n.id * 89 + 7), f = hz(spot(n)), soft = .1 * (1 - n.v);
    const mode = x => {
      const tune = 1 + .03 * (roll() - .5), g = .7 * x ** -.4 * exp(-soft * x) * (.25 + 1.5 * roll()), seconds = 2 * ring * x ** -.8 * (.7 + .6 * roll());
      return [f * x * tune, g, seconds, n.pan ?? 0];
    };
    return struck(HEAD.map(mode));
  };
  // Cymbals and gongs, `m` semitones from a crash cymbal. As they fade, the highest modes go first.
  const bronze = (n, m, bright = 14000) => ensemble('bronze', 60 + m, n.id, level => 1200 + bright * level, { waver: 0 });

  // A piano's soundboard, knocked by every key: [Hz, strength, seconds, pan].
  const BOARD = [[83, .06, .3, -.2], [121, -.07, .26, .3], [167, .07, .22, -.4], [224, -.06, .19, .2], [297, .06, .16, .5],
    [381, -.05, .13, -.5], [489, .04, .11, .3], [618, -.03, .09, -.3]];

  return {
    // Felt piano. Stretched partials (inharmonicity after Rigaud, David & Daudet 2013); a hammer whose felt swallows the highs of quiet notes and which
    // silences every eighth partial, because it strikes at an eighth of the string; a soundboard too small for the lowest tones; and two decays
    // per partial, because the string swings in two planes: that is why a piano sings.
    piano(n) {
      const f0 = hz(n.m), stiff = exp(.0926 * n.m - 13.64) + exp(-.0847 * n.m - 5.82);
      const felt = (180 + 560 * n.v ** 1.5) * max(1, (f0 / 262) ** .75);                      // hammers get smaller and harder towards the treble
      const key = dice(n.m * 131), centre = (n.pan ?? 0) + clamp((n.m - 62) / 80, -.45, .45), modes = [];
      for (let k = 1; k < 48; k++) {
        const f = k * f0 * sqrt(1 + stiff * k * k) * 2 ** ((n.cents ?? 0) / 1200);
        const g = min(1, 2.5 * abs(sin(PI * k * .121))) * exp(-((f / felt) ** .7)) / (1 + (70 / f) ** 3) * (.65 + .7 * key());
        if (f > 9500 || g < 3e-5) break;
        const loss = .26 + .0009 * f0 + 1.1 * (f / 3000) ** 1.5, side = clamp(centre + .7 * (key() - .5), -1, 1);
        const beat = 1 + .00055 * (key() - .5);
        modes.push([f, g, 6.9 / (3.8 * loss), side], [f * beat, .27 * g, 6.9 / loss, -.6 * side]);
      }
      return [
        [struck(modes, n.age), sqrt(f0 / 262), .003 + .006 * (1 - n.v), 1, 1, n.m < 48 ? .3 : .16],
        [filter(noise(n.m), () => 260 + 3 * n.m, { shape: 'band', q: .8 }), .16, .003, .02, 0, .02],          // felt on string
        [struck(BOARD), 1.4, .002, 1, 1, .2],
      ];
    },
    strings: n => [
      [ensemble('strings', n.m, n.id, level => (3200 + 2 * hz(n.m)) * 2 ** (2.8 * level - 1.5)), .31, n.attack ?? .55 - .3 * n.v, 1, 1, n.release ?? .45],
    ],
    // The strings that carry a tune: the same section, sliding into each note, with a desk of soloists in front for definition.
    violins(n) {
      const bright = level => (3000 + 2 * hz(n.m)) * 2 ** (2.4 * level - 1.4), slide = { waver: 9, bend: age => -.35 * exp(-age / .035) };
      const desk = oscillators(singing(n, { depth: .24, rate: 5.7 }), [['saw', 1, .5, -.3, -5], ['saw', 1, .5, .3, 6]], n);
      return [
        [ensemble('strings', n.m, n.id, bright, slide), .33, n.attack ?? .11, .5, .88, n.release ?? .22],
        [filter(desk, (_, level) => 900 + 2600 * level), .14, n.attack ?? .13, .5, .88, n.release ?? .2],
      ];
    },
    // Blown hard, a horn does not just get louder: the wave steepens in the tube until it is a shock, and the tone turns to brass.
    horns: n => [
      [ensemble('horns', n.m, n.id, level => 800 + 3600 * level ** 7, { waver: 2, pan: n.pan }), .34, n.attack ?? .09, .35, .8, n.release ?? .28],
    ],
    // Trumpets are kept back for the last ten seconds.
    trumpets: n => [[ensemble('trumpets', n.m, n.id, level => 1400 + 4600 * level ** 4, { waver: 3 }), .3, n.attack ?? .05, .3, .84, n.release ?? .22]],
    choir: n => [
      [ensemble('oo', n.m, n.id, level => 5000 * 2 ** (4 * level - 2), { waver: 7 }), .3 * (1 - .5 * n.v), n.attack ?? .7, 1, 1, n.release ?? .8],
      [ensemble('ah', n.m, n.id + 1, level => 5000 * 2 ** (4 * level - 2), { waver: 7 }), .36 * n.v, (n.attack ?? .7) * 1.4, 1, 1, n.release ?? .7],
    ],
    air: n => [[ensemble('air', n.m, n.id, level => 7000 * 2 ** (4 * level - 2)), .26, n.attack ?? 1.2, 1, 1, n.release ?? 1.5]],

    // Pipe organ. Playing louder draws more stops: [footage ratio, pipe, gain, drawn at]. Pipes stand alternately left and right of the case.
    organ(n) {
      const STOPS = [[1, 'flute', .5, 0], [2, 'flute', .16, .3], [1, 'principal', .34, .4], [2, 'principal', .26, .5], [4, 'principal', .17, .6],
        [3, 'principal', .08, .7], [6, 'principal', .035, .78], [8, 'principal', .035, .82], [1, 'reed', .2, .85], [.5, 'reed', .16, .92]];
      const side = n.m % 2 ? .45 : -.45, roll = dice(n.m * 13);
      const pipes = STOPS.filter(stop => n.v >= stop[3]).map(([ratio, pipe, gain]) => [pipe, ratio, gain, side * (.6 + .8 * roll()), 5 * (roll() - .5)]);
      const speak = .02 + .9 / hz(n.m), wind = age => n.m + .012 * sin(4.1 * age + n.m) + .008 * sin(6.7 * age);
      return [
        [oscillators(wind, pipes, n), .62 / max(.55, n.v), speak, 1, 1, .09],
        [filter(noise(n.id), () => 3.1 * hz(n.m), { shape: 'band', q: 4 }), .2, .004, .03, .02, .05],         // chiff: air before tone
      ];
    },
    pedal(n) {
      const pipes = [['flute', 1, .8, 0], ['flute', 2, .4, -.3, 2], ['principal', 2, .3 * n.v, .3, -2], ['principal', 4, .12 * n.v, -.2, 3],
        ['reed', 1, .55 * clamp(3 * n.v - 2), 0]];
      return [[oscillators(age => n.m + .01 * sin(3.1 * age), pipes, n), .5, .25, 1, 1, n.release ?? .5]];
    },

    glass: n => [[bar('glass', n), .3, n.back ? .4 : 0, 1, 1, n.back ? .004 : 1.5]],
    celesta: n => [[bar('celesta', n), .34, 0, 1, 1, .8]],
    marimba: n => [[bar('marimba', n), .5, 0, 1, 1, .5], [filter(noise(n.id), () => 700, { shape: 'band' }), .06, 0, .006, 0, .01]],
    bell: n => [[bar('bell', n), .22, 0, 1, 1, 3]],
    tick: n => [
      [bar('tick', n), .5, 0, 1, 1, .05],
      [filter(noise(n.id, { pan: n.pan ?? 0 }), () => 5200, { shape: 'band' }), .1, 0, .002, 0, .01],
    ],
    spark: n => [[bar('spark', n), .3, 0, 1, 1, .1]],
    harp: n => [[string(n, { ring: 3.4, dull: 1.5, pluck: .38, loss: .17, finger: 2200 }), .46, .001, 1, 1, .5]],
    pizz: n => [
      [string(n, { ring: .62, dull: 1.1, pluck: .17, loss: .2, finger: 4000 }), .5, .0015, 1, 1, .12],
      [filter(noise(n.m), () => 420, { shape: 'band', q: 2 }), .2, .001, .018, 0, .02],
    ],

    // Electronics
    // One voice and a quiet octave, exactly in tune: a double beside the voice would beat with it and drown the swell that is written into a note.
    ondes(n) {
      const pan = n.pan ?? 0, tone = oscillators(singing(n, { glide: .07, depth: .2 }), [['ondes', 1, 1, pan], ['flute', 2, .2, .4 * pan]], n);
      return [[filter(tone, (_, level) => 700 + 4000 * level), .32, n.attack ?? .12, .8, .9, .14]];
    },
    arp(n) {
      const tone = oscillators(() => n.m, [['saw', 1, .5, -.5, -7], ['saw', 1, .5, .5, 7], ['square', .5, .35, 0]], n);
      return [[filter(tone, age => (n.cut ?? 500) * 2 ** (3.2 * n.v * exp(-age / .09)), { q: 1.5, poles: 4 }), .55, .001, .16, 0, .05]];
    },
    lead(n) {
      const saws = [-16, -9, -3, 3, 9, 16].map((cents, k) => ['saw', 1, .3, (k % 2 ? 1 : -1) * (.2 + .13 * k), cents]);
      const tone = oscillators(singing(n, { glide: .025, depth: .1 }), [...saws, ['square', .5, .25]], n);
      return [[filter(tone, (age, level) => 1200 + 6000 * level * (.5 + .5 * exp(-age / .3)), { q: 1.1, poles: 4 }), .42, .006, .4, .72, .14]];
    },
    bass(n) {
      const tone = oscillators(() => n.m, [['saw', 1, .5, 0, -4], ['saw', 1, .5, 0, 5], ['square', 1, .3]], n);
      return [
        [filter(tone, age => 90 + 1500 * n.v * exp(-age / .11), { q: 1.3, poles: 4, drive: 1.4 }), .4, .002, .5, .6, .05],
        [oscillators(() => n.m, [['sine', 1, .75]], n), .5, .004, 1, 1, .05],
      ];
    },
    reese(n) {                                        // three saws, slightly apart, growling against each other
      const tone = oscillators(singing(n, { glide: .12, depth: 0 }), [['saw', 1, .5, -.4, -13], ['saw', 1, .5, .4, 12], ['saw', 1, .5, 0, 1]], n);
      const cutoff = age => (n.cut ?? 240) * 2 ** ((n.open ?? 1) * clamp(age / n.d)) * (1 + .25 * sin(2.3 * age));
      return [[filter(tone, cutoff, { q: 1, poles: 4, drive: 1.2 }), .42, n.attack ?? .3, 1, 1, .2]];
    },
    // A tone that climbs `rise` semitones a second.
    riser(n) {
      const tone = oscillators(age => n.m + n.rise * min(age, n.d), [['saw', 1, .5, -.5, -4], ['saw', 1, .5, .5, 4]], n);
      return [[filter(tone, () => 6000), .4, .2, 1, 1, .1]];
    },
    sub(n) {
      const tone = oscillators(singing(n, { glide: .08, depth: 0 }), [['sine', 1, 1], ['sine', 2, .12], ['sine', 3, .05]], n);
      return [[tone, .6, n.attack ?? .08, 1, 1, n.release ?? .12]];
    },
    ring: n => [[oscillators(() => n.m, [['sine', 1, .5, -.6], ['sine', 1, .5, .6, 1.1]], n), .5, n.attack ?? 2, 1, 1, n.release ?? 1.5]],
    // One voice of the Big Bang: it starts where all the others do and flies to its own place in the chord.
    swarm(n) {
      const flight = age => n.m + (n.from - n.m) * exp(-age / n.tau) + .12 * sin(.9 * age + 5 * n.id);
      const tone = oscillators(flight, [['saw', 1, .6, clamp(n.pan ?? 0, -1, 1)]], n);
      return [[filter(tone, falls(n.cut ?? 7000, 160, n.fade ?? 1.1), { poles: 4 }), .36, .004, 1.6, .12, .8]];
    },

    // Drums
    kick: n => [[plunge(210, 49, .016, { drive: 1.6 }), .95, 0, .15, 0, .03], [filter(noise(3), () => 3800, { shape: 'band' }), .22, 0, .004, 0, .01]],
    snare: n => [
      [plunge(260, 186, .02), .42, 0, .06, 0, .03],
      [filter(noise(n.id), () => 2100, { shape: 'band', q: .6 }), .8, 0, .075, 0, .03],
      [filter(noise(n.id + 1), () => 6000, { shape: 'high' }), .22, 0, .05, 0, .03],
    ],
    clap: n => [0, .011, .023].map((late, k) => [filter(noise(n.id + k), () => 1500, { shape: 'band', q: 1.3 }), .8, 0, k < 2 ? .006 : .09, 0, .02, late]),
    hat: n => [[filter(noise(n.id, { width: .5, pan: n.pan ?? 0 }), () => 8200, { shape: 'high' }), .3, 0, n.d, 0, .02]],
    taiko(n) {
      const f = hz(spot(n));
      return [
        [plunge(1.9 * f, f, .03, { drive: 1.3 }), .8, 0, .5, 0, .1],
        [skin(n, .6), .6, 0, 1, 1, .2],
        [filter(noise(n.id), falls(1500 + 3500 * n.v, 300, .03), { q: .8 }), 2, 0, .045, 0, .03],          // the stick: all a laptop hears of it
      ];
    },
    tom(n) {
      const f = hz(spot(n)), pan = n.pan ?? 0;
      return [
        [plunge(1.6 * f, f, .025, { pan }), .7, 0, .2, 0, .05],
        [skin(n, .3), .5, 0, 1, 1, .1],
        [filter(noise(n.id, { pan }), falls(2000 + 4000 * n.v, 600, .015)), .45, 0, .02, 0, .02],
      ];
    },
    // The air in a kettledrum tunes its modes to a chord: root, fifth, octave (Rossing 1982). The lowest mode only thumps.
    timpani(n) {
      const f = hz(spot({ ...n, m: n.m + .1 })), roll = dice(n.id * 83 + 1);
      const modes = [[.85, .5, .35], [1, 1, 2.6], [1.5, .75, 2.9], [1.98, .5, 2.2], [2.44, .3, 1.7], [2.91, .2, 1.3], [3.4, .1, .9]];
      const mode = ([ratio, g, seconds]) => [f * ratio, g * (.6 + .8 * roll()) * (ratio < 1.2 ? 1 : .4 + .6 * n.v), seconds, n.pan ?? 0];
      return [
        [struck(modes.map(mode), n.age), .62, .002, 1, 1, .5],
        [filter(noise(n.id), falls(700 + 1500 * n.v, 200, .02)), .5, 0, .02, 0, .02],
      ];
    },
    // The long bass of the drop: it falls an octave, and is driven hard enough for small speakers to find its overtones.
    glide: n => [[plunge(2 * hz(n.m), hz(n.m), .3, { drive: 4 }), .62, .004, n.d, .1, .12]],
    // It swells in 30 ms behind the drum that strikes with it, or their peaks would add up and the limiter would duck both. No two fall alike.
    boom(n) {
      const roll = dice(n.id * 71 + 9), high = 2.4 + 2 * roll(), slow = .1 + .12 * roll();
      return [
        [plunge(high * hz(n.m), hz(n.m), slow, { drive: 2.2 }), .9, .03, n.d / 3, 0, .3],
        [filter(noise(n.id), falls(900, 60, .18), { q: .9 }), 1.4, 0, n.d / 5, 0, .3],
      ];
    },

    // Weather and motion
    blast: n => [
      [filter(noise(n.id), sweeps(15000, 90, n.d, .55), { q: .5 }), 1.1, 0, n.d / 4.5, 0, .5],
      [filter(noise(n.id + 1), falls(5200, 260, .5), { shape: 'band', q: .5 }), .9, 0, .22, 0, .3],
    ],
    crackle(n) {
      const sparks = noise(n.id, { dust: n.dust ?? .002 }), sweep = sweeps(n.lo ?? 5000, n.hi ?? 900, n.d);
      return [[filter(sparks, sweep, { shape: 'band', q: 1.4 }), .5, n.attack ?? .02, n.d / 3, n.sustain ?? 0, .5]];
    },
    whoosh(n) {
      const sweep = sweeps(n.lo ?? 200, n.hi ?? 5000, n.d, n.curve ?? 2);
      return [[filter(noise(n.id, { pan: n.pan ?? 0 }), sweep, { shape: 'band', q: 1.1 }), .9, n.d, 1, 1, n.release ?? .02]];
    },
    wind(n) {
      const gusts = age => (n.cut ?? 500) * 2 ** (.8 * sin(.7 * age + n.id) + .4 * sin(1.9 * age));
      return [[filter(noise(n.id), gusts, { shape: 'band', q: 1.2 }), .6, n.attack ?? 2, 1, 1, n.release ?? 2]];
    },
    rain: n => [
      [filter(noise(n.id), () => 1700, { shape: 'band', q: .4 }), .15, n.attack ?? 3, 1, 1, n.release ?? 2],
      [filter(noise(n.id + 1, { dust: .0016 }), () => 3500, { shape: 'band', q: 1.6 }), .34, n.attack ?? 3, 1, 1, n.release ?? 2],
    ],
    rumble: n => [[filter(noise(n.id), sweeps(n.cut ?? 210, 55, n.d), { q: .8, poles: 4 }), 2.4, n.attack ?? .12, n.d / 2.5, 0, .6]],
    splash: n => [
      [filter(noise(n.id), falls(9000, 240, .16), { q: .7 }), .9, 0, .3, 0, .3],
      [filter(noise(n.id + 1, { dust: .004 }), falls(5200, 700, .5), { shape: 'band', q: 1.5 }), .5, .02, .45, 0, .3],
    ],
    bubble: n => [[plunge(hz(n.m), 1.7 * hz(n.m), .07, { pan: n.pan ?? 0 }), .4, .004, .035, 0, .02]],
    cymbal: n => n.back ? [[bronze(n, 0), .7, n.d, 9, 0, .02]] : [[bronze(n, 0), .7, .002, .2, 0, .1], [bronze(n, -2), .7, .004, 1.1, 0, .6]],
    gong: n => [
      [skin({ ...n, m: 38 }, 7), .25, .006, 1, 1, 2],
      [bronze(n, -26), .45, .008, 2.6, 0, 2],
      [bronze({ ...n, id: n.id + 1 }, -9), .25, .7, 2.2, 0, 2],                                              // its shimmer blooms after the stroke
    ],
    // An electric click. Turned up, it makes a hit quieter: the limiter holds down everything that follows for a tenth of a second.
    snap: n => [
      [filter(noise(n.id), () => 5600, { shape: 'band', q: .5 }), 1.2, 0, .006, 0, .02],
      [plunge(3200, 90, .006, { drive: 1.5 }), .8, 0, .06, 0, .05],
      [bar('spark', { ...n, m: 86 }), .4, 0, 1, 1, .3],
    ],
  };
};
