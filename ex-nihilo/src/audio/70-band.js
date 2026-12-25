/* ─────────────────────────────────────────────────────────────────────────────
   THE SCORE, BAND — the performance: it reads the notes a block at a time, sounds
   them, mixes them and hands out samples. It can begin anywhere.
   ───────────────────────────────────────────────────────────────────────────── */
E.orchestra.band = (sr, cues, parts) => {
  const { sin, exp, min, max, floor, ceil, round, PI } = Math;
  const sound = parts.sound(sr), { B, STEP, clamp, mix, dB, pole, stereo, dice, room, pingpong } = sound;
  const INSTRUMENTS = parts.instruments(sound), paper = parts.writing(sound), piece = parts.film(sound, paper, cues);
  const BEDS = parts.beds(sound, paper, piece), { DESK, CLOSE, RIDES, mainBus, FORESIGHT } = parts.desk(sound, cues);

  // A programme is a book of pages: `length` seconds each, and page(k) writes the notes of the k-th. The film is one long page.
  const film = { length: 256, page: k => k ? [] : film.notes ??= paper.write(piece.CHORDS, () => { for (const act of piece.acts) act(); }) };
  const programme = (mode, scene, dial) => {
    if (mode === 'tour') return film;
    const { level, key, chords, usual, page } = BEDS[mode === 'free' ? scene : mode] ?? BEDS.title, seed = chords[0].length + chords[1].length;
    // How much is going on, 0..1: two slow waves that never line up again.
    const loud = t => .5 + .3 * sin(.104 * t + seed) + .2 * sin(.263 * t + 1.7 * seed);
    const write = k => {
      const chord = paper.shuffled(chords, floor(k / 4), seed).split(' ')[k % 4], t = 8 * k;
      const about = { t, k, loud, dial: dial ?? usual, roll: dice(97 * k + seed), section: dice(89 * floor(k / 4) + seed) };
      return paper.write([{ t, ...paper.read(chord) }], () => page(about), key);
    };
    return { length: 8, level: t => level + 4 * (loud(t) - .5), page: write };
  };

  /* ── playing ────────────────────────────────────────────────────────────── */
  const shape = (attack, decay, sustain, release, hold) => t => {
    const rise = t < attack ? sin(.5 * PI * t / attack) ** 2 : sustain + (1 - sustain) * exp((attack - t) / decay);
    return t > hold ? rise * exp((hold - t) / release) : rise;
  };
  // How loud a note is, `age` seconds in: it moves from v to `to`, and one that leans swells on the way. Gain goes with the square of this.
  const loudness = (n, age) => {
    const x = clamp(age / n.d); return mix(n.v, n.to ?? n.v, x) * (1 + (n.lean ?? 0) * sin(PI * x));
  };
  let book, turned, queue, cursor, voices, clock, strips, hall, space, echo, finish, spill, thump, back;
  const l = new Float64Array(B), r = new Float64Array(B);
  const sum = stereo(), close = stereo(), wet = stereo(), out = stereo(), toHall = stereo(), toSpace = stereo(), toEcho = stereo();

  const begin = (n, now) => {
    n.age = max(0, now - n.t);
    const push = n.push ?? (n.i === 'kick' ? n.v : 0); if (push) thump = { t: n.t, v: push, breath: n.breath ?? .3 };
    return INSTRUMENTS[n.i](n).map(([source, gain, a, d, s, rel, late = 0]) => {
      const env = shape(a, d, s, rel, n.d), t = n.t + late;
      return { source, env, gain, g: env(max(0, now - t)), t, end: n.t + n.d + 7 * rel, n, strip: strips[n.i] };
    });
  };
  // Start anywhere in a programme. The four seconds before are played silently, so that the rooms are already ringing.
  const PREROLL = 4;
  const seek = (seconds, programme = film) => {
    book = programme; clock = max(0, floor((seconds - PREROLL) / STEP));
    turned = max(0, floor(clock * STEP / book.length) - 1);                                   // a page early: its last notes may still be sounding
    queue = []; cursor = 0; voices = []; thump = { t: -9, v: 0, breath: .3 }; back = 1;
    strips = {};
    for (const name in DESK) {
      const [level, h, p, e, cut, duck = 0] = DESK[name], sends = [h, p, e].map(x => x === undefined ? 0 : dB(x));
      const dry = CLOSE.has(name) ? close : sum, s = new Float64Array([0, 0, 0, 0, 1]);        // the state of its high-pass, and its ducking
      strips[name] = { ...stereo(), dry, sends, duck, s, level: dB(level), hp: pole(cut), used: false };
    }
    hall = room({ short: .031, long: .101, seconds: 3.1, bright: 9500 });
    space = room({ short: .061, long: .233, seconds: 9, bright: 6500, shimmer: .1 });
    echo = pingpong(.375, .46);                                                               // three sixteenths
    finish = mainBus(book === film ? RIDES : { muffle: () => 20000, hush: t => dB(book.level(t)), fader: () => 1.5, width: () => 1 });
    for (let skip = round(seconds * sr) - clock * B + FORESIGHT * B; (spill = skip) >= 0; skip -= B) { step(); if (skip < B) break; }
  };
  const turn = now => {                               // bring in the next page a moment before it is due
    queue = [...queue.slice(cursor), ...book.page(turned++)].filter(n => n.t + n.d > now).sort((a, b) => a.t - b.t); cursor = 0;
  };
  const step = () => {
    const now = clock * STEP;
    for (const bus of [sum, close, wet, toHall, toSpace, toEcho]) { bus.L.fill(0); bus.R.fill(0); }
    while (turned * book.length < now + 1) turn(now);
    while (cursor < queue.length && queue[cursor].t < now + STEP / 2) voices.push(...begin(queue[cursor++], now));
    for (const v of voices) {
      const age = now - v.t; if (age < -STEP / 2) continue;
      const strip = v.strip, loud = loudness(v.n, age), gain = v.gain * loud * loud, before = v.g, after = v.env(max(0, age + STEP));
      if (!strip.used) { strip.used = true; strip.L.fill(0); strip.R.fill(0); }
      l.fill(0); r.fill(0); v.source(l, r, max(0, age), before * loud); v.g = after;
      for (let i = 0; i < B; i++) { const g = gain * mix(before, after, i / B); strip.L[i] += g * l[i]; strip.R[i] += g * r[i]; }
    }
    voices = voices.filter(v => now < v.end);
    const dip = clamp(1 - (now + STEP - thump.t) / thump.breath) ** 1.6 * thump.v;
    for (const name in strips) {
      const strip = strips[name]; if (!strip.used) continue;
      const { L, R, s, hp, level, sends: [h, p, e], duck, dry } = strip, from = level * s[4], to = level * (1 - duck * dip);
      let [a, b, c, d] = s;
      for (let i = 0; i < B; i++) {
        const g = mix(from, to, i / B);
        a += hp * (L[i] - a); const x1 = L[i] - a; b += hp * (x1 - b); const x = g * (x1 - b);
        c += hp * (R[i] - c); const y1 = R[i] - c; d += hp * (y1 - d); const y = g * (y1 - d);
        dry.L[i] += x; toHall.L[i] += h * x; toSpace.L[i] += p * x; toEcho.L[i] += e * x;
        dry.R[i] += y; toHall.R[i] += h * y; toSpace.R[i] += p * y; toEcho.R[i] += e * y;
      }
      s.set([a, b, c, d, 1 - duck * dip]); strip.used = false;
    }
    echo(toEcho.L, toEcho.R, wet.L, wet.R);
    hall(toHall.L, toHall.R, wet.L, wet.R, now); space(toSpace.L, toSpace.R, wet.L, wet.R, now);
    const from = back; back = 1 - .65 * dip;           // the drum pushes the rooms back too: their tails would fill the gap
    for (let i = 0; i < B; i++) { const g = mix(from, back, i / B); sum.L[i] += g * wet.L[i]; sum.R[i] += g * wet.R[i]; }
    finish(sum, close, out, now);
    clock++;
  };
  const block = n => {
    const L = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n; i++) { if (spill === B) { step(); spill = 0; } L[i] = out.L[spill]; R[i] = out.R[spill++]; }
    return { L, R };
  };

  // A sound check: one block of every note that needs a table of its own, so that all of them exist before the audience comes in.
  function* rehearse() {
    const seen = new Set(); seek(0);
    for (const n of film.page(0)) {
      const key = n.i + round(n.m / 5); if (seen.has(key)) continue;
      seen.add(key); for (const v of begin({ ...n }, n.t)) v.source(l, r, 0, .5);
      yield;
    }
  }

  /* ── for the pictures ───────────────────────────────────────────────────────
     Seven envelopes, 0..1, worked out from the notes and not from the sound. Struck notes jump and fade, held ones follow their loudness.
     A note may also `flash`: the pictures take it for a hit of that strength, although no drum is heard. */
  const FRAMES = 60, HOLDS = /strings|violins|horns|trumpets|choir|air|organ|pedal|glide|ondes|lead|bass|reese|riser|sub|swarm|wind|rain|whoosh/;
  const WATCH = {                                     // who is watched, how fast a struck note fades (s)
    kick: [/kick|taiko|timpani/, .14], snare: [/snare|clap|tom/, .11], hit: [/boom/, .7], arp: [/arp|harp|marimba|celesta|glass|pizz|piano|tick|spark/, .16],
    bass: [/bass|reese|sub|pedal|glide/], pad: [/strings|violins|horns|trumpets|choir|air|organ|ondes|lead/], level: [/./, .3],
  };
  const follow = book => {
    const tables = new Map(), names = Object.keys(WATCH);
    const table = k => {
      const rows = Object.fromEntries(names.map(name => [name, new Float32Array(ceil(book.length * FRAMES) + 2)])), start = k * book.length;
      for (const n of [...(k ? book.page(k - 1) : []), ...book.page(k)]) for (const name of names) {
        const [who, fade] = WATCH[name], row = rows[name], flash = name === 'hit' && n.flash, held = !flash && HOLDS.test(n.i);
        if (!flash && !who.test(n.i)) continue;
        for (let f = max(0, ceil((n.t - start) * FRAMES)); f < row.length; f++) {
          const age = start + f / FRAMES - n.t, rise = n.i === 'whoosh' ? n.d : n.attack ?? .1;
          const x = held ? loudness(n, age) * clamp(age / rise) * exp(min(0, n.d - age) / .25) : (flash || n.v) * exp(-age / fade);
          if (x < .02 && age > .1) break;
          row[f] += x ** 4;                           // loudness goes with the square of v, power with its fourth
        }
      }
      for (const name of names) rows[name].forEach((x, f, row) => { row[f] = min(1, (/bass|pad|level/.test(name) ? .58 : 1) * x ** .25); });
      return rows;
    };
    return t => {
      const k = max(0, floor(t / book.length)), x = clamp(t - k * book.length, 0, book.length) * FRAMES, f = floor(x);
      if (!tables.has(k)) { if (tables.size > 3) tables.clear(); tables.set(k, table(k)); }
      const rows = tables.get(k); return Object.fromEntries(names.map(name => [name, mix(rows[name][f], rows[name][f + 1], x - f)]));
    };
  };

  return { seek, block, rehearse, programme, follow, notes: film.page(0) };
};
