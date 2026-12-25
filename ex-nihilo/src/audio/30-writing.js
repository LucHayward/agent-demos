/* ─────────────────────────────────────────────────────────────────────────────
   THE SCORE, WRITING — pen and paper: notes, melodies, patterns, chords, and
   inner parts that find their own way from chord to chord.
   ───────────────────────────────────────────────────────────────────────────── */
E.orchestra.writing = ({ clamp, mix, dice }) => {
  const { sin, exp, abs, min, max, floor, round, PI } = Math;
  const NAMES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const pitch = name => {
    const [, k, accidental, octave] = name.match(/^([A-G])([#b]?)(-?\d)$/); return 12 * (+octave + 1) + NAMES[k] + (accidental === '#') - (accidental === 'b');
  };
  // Anything about a note may be a number, or a curve over time and over the count of notes; the pitch of a drum also over how hard it is hit.
  const at = (x, ...where) => typeof x === 'function' ? x(...where) : x;
  const settle = (o, t, k) => Object.fromEntries(Object.entries(o).map(([name, x]) => [name, at(x, t, k)]));
  const ramp = (t0, t1, a, b, curve = 1) => t => mix(a, b, clamp((t - t0) / (t1 - t0)) ** curve);
  const swell = (peak, width) => t => exp(-(((t - peak) / width) ** 2));
  const human = (seed, amount = .008) => { const roll = dice(seed); return () => amount * (roll() + roll() + roll() - 1.5); };

  // All of a list once, in a new order each time round.
  const shuffled = (list, k, seed) => {
    const n = list.length, roll = dice(seed * 31 + floor(k / n)), order = [...list];
    for (let i = n - 1; i > 0; i--) { const j = floor(roll() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    return order[k % n];
  };

  // The notes being written, { i instrument, t start, m pitch, d length, v loudness, … }, and the chords and the key they are written in.
  let sheet = [], changes = [], key = 'D minor';
  // `id` is where chance begins for a note. It counts within one second, so that a new note leaves the rest of the piece as it was.
  const write = (chords, act, home = key) => {
    const count = new Map(); sheet = []; changes = chords; key = home; act();
    return sheet.map(n => { const s = floor(n.t), k = count.get(s) ?? 0; count.set(s, k + 1); return { id: 500 * s + k, ...n }; });
  };

  // A tempo that bends: `part` is written for the moments `from`, and played so that these fall on the moments `to`, and all between them with them.
  const bend = (from, to, part) => {
    const first = sheet.length, moved = t => {
      let k = 1; while (k + 1 < from.length && t > from[k]) k++;
      return mix(to[k - 1], to[k], (t - from[k - 1]) / (from[k] - from[k - 1]));
    };
    part(); for (const n of sheet.slice(first)) { const end = moved(n.t + n.d); n.t = moved(n.t); n.d = end - n.t; }
  };

  /* ── notes ──────────────────────────────────────────────────────────────── */
  const play = (i, t, m, d, v = .6, o) => sheet.push({ i, t, m: typeof m === 'string' ? pitch(m) : m, d, v, ...o });
  const chord = (i, t, d, names, v, { roll = 0, ...o } = {}) => names.split(' ').forEach((name, k) => play(i, t + k * roll, name, d - k * roll, v, o));
  // How a musician shapes a line, after the rules of Friberg, Bresin & Sundberg (2006): the higher the louder, the longer the heavier, and
  // the last note falls away. notes: [pitch, length]; returns the weight of each, at most 1.
  const phrasing = notes => {
    const low = min(...notes.map(([m]) => m)), span = max(1, max(...notes.map(([m]) => m)) - low), longest = max(...notes.map(([, length]) => length));
    return notes.map(([m, length], k) => (.76 + .24 * (m - low) / span) * (.86 + .14 * length / longest) * (k && k === notes.length - 1 ? .88 : 1));
  };
  // A line for one voice, lengths in units of `unit` seconds. No held note stays level: it leans towards the loudness of the next one, and
  // long ones swell on the way. Each knows the note before it, for instruments that can slide.
  const SUNG = /violins|strings|horns|trumpets|choir|air|ondes|lead/;
  const line = (i, t, unit, notes, v, { hold = 1, ...o } = {}) => {
    const weight = phrasing(notes), sung = SUNG.test(i);
    let from;
    notes.forEach(([m, length], k) => {
      const d = length * unit, loud = weight[k] * at(v, t), next = k + 1 < notes.length ? weight[k + 1] * at(v, t + d) : .7 * loud;
      play(i, t, m, d * hold, loud, { from, ...(sung && { to: mix(loud, next, .7), lean: .16 * clamp(d) }), ...o }); from = m; t += d;
    });
  };
  // The same from text: 'D4:3 A4:3 E5:2'.
  const spell = text => text.split(' ').map(word => word.split(':')).map(([name, length = 1]) => [pitch(name), +length]);
  const sing = (i, t, unit, text, v, o) => line(i, t, unit, spell(text), v, o);

  // The theme, from any root, in minor (0) or major (1). Only its third and seventh know the difference.
  const RHYTHM = [3, 3, 2, 6, 2, 3, 3, 2, 6, 2];
  const theme = major => [0, 7, 14, 15 + major, 14, 12, 10 + major, 7, 5, 7].map((step, k) => [step, RHYTHM[k]]);
  const melody = (i, t, root, major, unit, v, o) => line(i, t, unit, theme(major).map(([step, length]) => [pitch(root) + step, length]), v, o);

  // Drums, one character every `step` seconds: a digit is loudness in tenths, X is ten of them, anything else a rest. Sticks in a hand are
  // loose, by up to 12 ms and 8 %, but never on the first beat of a bar: that is where the picture cuts.
  const beat = (i, from, to, step, pattern, v, { m = 60, d = .3, ...o } = {}) => {
    const roll = dice(8 * from + i.length), hands = /taiko|tom|timpani/.test(i);
    for (let k = 0; from + k * step < to - 1e-6; k++) {
      const char = pattern[k % pattern.length], hit = char === 'X' ? 1 : parseInt(char) / 10 || 0, t = from + k * step, loose = hands && t % 2 ? 1 : 0;
      const late = .012 * loose * (roll() + roll() - 1), weight = 1 + .16 * loose * (roll() - .5);
      if (hit) play(i, t + late, at(m, t, k, hit), d, hit * weight * at(v, t, k), settle(o, t, k));
    }
  };
  // Broken chords in the same way: a digit is a step of the motif's outline (below) on the chord of the moment, above the note `base`.
  // `late` makes the off-beats human; the beats themselves are where the picture cuts, and stay put.
  const figure = (i, from, to, step, pattern, base, v, { d = 1.2, late, ...o } = {}) => {
    for (let k = 0; from + k * step < to - 1e-6; k++) {
      const digit = parseInt(pattern[k % pattern.length]), t = from + k * step, loud = digit >= 0 && at(v, t, k);
      if (loud) play(i, t + (late && abs(2 * t - round(2 * t)) > .01 ? late() : 0), outline(t, digit, at(base, t, k)), d, loud, settle(o, t, k));
    }
  };
  // Points of light: glass at random moments about `gap` seconds apart.
  const dust = (from, to, gap, base, v, roll) => {
    for (let t = from + at(gap, from) * roll(); t < to; t += at(gap, t) * (.4 + 1.2 * roll()))
      play('glass', t, outline(t, floor(4 * roll()), base + 12 * floor(2 * roll())), 1.8, at(v, t) * (.6 + .8 * roll()), { pan: 1.7 * roll() - .85 });
  };
  // A mark tree: little bars brushed from the low end to the high, or `down` again, never twice the same way.
  const chimes = (t, seconds, v, { bars = 30, down = false } = {}) => {
    const roll = dice(8 * t);
    for (let k = 0; k < bars; k++) {
      const x = (k + .7 * roll()) / bars, high = down ? 1 - x : x, loud = v * (.4 + .6 * roll()) * sin(PI * (.1 + .8 * x));
      play('glass', t + seconds * x, 96 + 24 * high, 1.5, loud, { pan: 1.6 * high - .8 });
    }
  };
  // Brass and strings in one blow, on the chord of the moment.
  const stab = (t, d, v, o) => {
    for (const step of [0, 4, 5, 7, 8]) play('horns', t, outline(t, step, 34), d, v, { to: .5 * v, attack: .012, ...o });
    for (const step of [3, 4, 5, 8]) play('strings', t, outline(t, step, 46), .9 * d, .86 * v, { to: .3 * v, attack: .01, ...o });
  };

  /* ── harmony ────────────────────────────────────────────────────────────── */
  // 'root+kind/bass'. Everything that is not a tune asks for the chord of the moment.
  const KINDS = {
    5: [0, 7, 14], '': [0, 4, 7], m: [0, 3, 7], 7: [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11], add9: [0, 4, 7, 14], 9: [0, 4, 7, 10, 14],
    m9: [0, 3, 7, 10, 14], maj9: [0, 4, 7, 11, 14], sus: [0, 5, 7, 14], '7sus': [0, 5, 7, 10], '9sus': [0, 5, 7, 10, 14],
  };
  const read = name => {
    const [, root, kind, bass] = name.match(/^([A-G][#b]?)([^/]*)(?:\/(.+))?$/), r0 = pitch(root + 0) % 12, tones = KINDS[kind];
    const third = tones.find(x => x === 3 || x === 4) ?? (kind === '5' ? 7 : 5), shape = [0, 7, tones.includes(14) ? 14 : 12, 12 + third];
    return { name, root: r0, bass: bass ? pitch(bass + 0) % 12 : r0, tones: tones.map(x => (r0 + x) % 12), shape };
  };
  const harmony = t => { let k = changes.length - 1; while (k && changes[k].t > t + 1e-6) k--; return changes[k]; };
  const above = (m, base) => ((m - base) % 12 + 12) % 12;                                    // semitones from `base` up to the next note of that name
  // The motif's outline (1 5 9 3) on the chord of the moment, its root in the octave above `base`; step 4 is step 0 an octave up.
  const outline = (t, step, base) => {
    const { root, shape } = harmony(t), o = floor(step / 4); return base + above(root, base) + shape[step - 4 * o] + 12 * o;
  };
  const bassNote = (t, base) => base + above(harmony(t).bass, base);
  // Step `d` of the scale on that root, 0 being the root itself. The scale is the key's, bent by a semitone where the chord asks for it.
  const degree = (t, d, base) => {
    const { root, tones } = harmony(t), [home, mode] = key.split(' '), steps = mode === 'minor' ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
    const bent = steps.map(x => (pitch(home + 0) + x) % 12).map(x => tones.includes(x) ? x : tones.find(y => abs(y - x) === 1 || abs(y - x) === 11) ?? x);
    const scale = [...new Set(bent.map(x => above(x, root)))].sort((a, b) => a - b), n = scale.length, o = floor(d / n);
    return base + above(root, base) + scale[d - n * o] + 12 * o;
  };
  // A new phrase out of the motif each time: from the root, third or fifth of the chord, rising or falling, with or without its answer, and now
  // and then with a note left out. Broad or brisk, it fits into `room` seconds. [pitch, length in seconds]
  const invent = (t, base, roll, { room = 7.5, up = roll() < .6, long = roll() < .6 } = {}) => {
    const from = [0, 0, 2, 4][floor(4 * roll())], motif = up ? [0, 4, 8, 9] : [9, 5, 1, 0], answer = up ? [8, 7, 6, 4] : [1, 2, 4, 2];
    const notes = (long ? [...motif, ...answer] : motif).map((step, k) => [degree(t, from + step, base), [3, 3, 2, 6, 2, 3, 3, 8][k]]);
    for (let k = notes.length - 2; k > 0; k--) if (roll() < .14) { notes[k - 1][1] += notes[k][1]; notes.splice(k, 1); }
    const unit = min(.5, room / notes.reduce((sum, [, length]) => sum + length, 0)); return notes.map(([m, length]) => [m, unit * length]);
  };
  const improvise = (i, t, base, v, roll, { room, up, long, ...o } = {}) => line(i, t, 1, invent(t, base, roll, { room, up, long }), v, o);
  // Bass line from the harmony.
  const roots = (i, from, to, base, v, o) => {
    const edges = [from, ...changes.map(c => c.t).filter(t => t > from && t < to), to];
    for (let k = 0, from; k + 1 < edges.length; k++) {
      const m = bassNote(edges[k], base); play(i, edges[k], m, edges[k + 1] - edges[k], at(v, edges[k]), { from, to: at(v, edges[k + 1]), ...o }); from = m;
    }
  };

  // Inner parts by search: of all ways for the players to reach the next chord, take the one that moves them least, keeps every
  // colour, stays open at the bottom and never sits a semitone (or a minor ninth) from anything already written. Common tones are held.
  const HELD = /strings|violins|horns|trumpets|choir|air|organ|ondes|lead|piano/;
  const rub = (a, b) => abs(a - b) === 1 || abs(a - b) === 13;
  const pads = (i, from, to, seats, v, { low = 48, ...o } = {}) => {
    const heard = sheet.filter(n => HELD.test(n.i) && n.d > .3), steps = [{ ...harmony(from), t: from }, ...changes.filter(c => c.t > from && c.t < to)];
    const end = (p, t) => play(i, p.t, p.m, t - p.t + (t < to ? .12 : 0), at(v, p.t), { ...o, attack: p.t === from ? o.attack : .3, to: at(v, t) });
    let players = seats.split(' ').map(name => ({ m: pitch(name) }));
    steps.forEach(({ t, tones }, k) => {
      const until = steps[k + 1]?.t ?? to, around = heard.filter(n => n.t < until - .05 && n.t + n.d > t + .2).map(n => n.m);
      let best, least = Infinity;
      const search = (p, taken, cost) => {
        if (cost >= least) return;
        if (p === players.length) {
          cost += 5 * tones.filter(x => !taken.some(m => m % 12 === x)).length; if (cost < least) { least = cost; best = taken; }
          return;
        }
        for (let m = max(low, players[p].m - 6); m <= players[p].m + 6; m++) {
          if (!tones.includes(m % 12) || (p && m < taken[p - 1] + (m < 52 ? 7 : m < 60 ? 3 : 2))) continue;
          const rubs = 5 * around.filter(h => rub(h, m)).length + 6 * taken.filter(h => rub(h, m)).length, doubled = 2.5 * around.filter(h => h === m).length;
          search(p + 1, [...taken, m], cost + abs(m - players[p].m) + rubs + doubled);
        }
      };
      search(0, [], 0);
      players = players.map((p, n) => !best || best[n] === p.m && k ? p : (k && end(p, t), { m: best[n], t }));
    });
    players.forEach(p => end(p, to));
  };
  // Players who join one at a time, `every` seconds apart.
  const gather = (i, from, every, to, seats, v, o) => seats.split(' ').forEach((name, k) => pads(i, from + k * every, to, name, v, o));

  return {
    pitch, at, ramp, swell, human, shuffled, write, bend, play, chord, sing, beat, figure, dust, chimes, stab, line, phrasing, theme, melody, invent, improvise,
    read, outline, degree, bassNote, roots, pads, gather,
  };
};
