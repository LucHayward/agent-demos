/* ─────────────────────────────────────────────────────────────────────────────
   THE SCORE, BEDS — endless music for the title and for wandering about in one act.

   A bed is a book of eight-second pages. Page k is written from its own number
   alone, so page 400 is the same each time and nobody has to have played the 399
   before it. Four pages make a section with one chord progression; phrases grow
   out of the motif, a new one each time; loudness comes and goes in two slow
   waves, of 24 and 60 seconds.
   One slider of each act turns the music too: `dial` is its value, `usual` where
   it stands at first.
   ───────────────────────────────────────────────────────────────────────────── */
E.orchestra.beds = ({ clamp, mix, dice }, paper, { CANON, network, wrongness, best }) => {
  const { sin, sqrt, abs, min, floor, ceil, round, log2, log10 } = Math;
  const { shuffled, play, sing, line, beat, figure, dust, invent, improvise, theme, phrasing, degree, outline, bassNote, roots, pads } = paper;

  // A pattern with a few of its characters exchanged.
  const mutate = (pattern, letters, roll, chance = .15) => pattern.replace(/./g, c => roll() < chance ? letters[floor(roll() * letters.length)] : c);
  // The ground everything stands on. The bass is shorter than the rest: two notes down there make mud, not a chord.
  const SLOW = { attack: 2.5, release: 2.5 };
  const haze = (t, base, strings, air, loud, { from = t, depth = .46 } = {}) => {
    roots('sub', from, t + 8, base, depth, { attack: 1.5, release: .7 });
    pads('strings', from, t + 8, strings, s => .2 + .22 * loud(s), SLOW);
    pads('air', from, t + 8, air, s => .28 + .14 * loud(s), SLOW);
  };
  const side = (_, n) => n % 2 ? .5 : -.5;
  // Which note each layer of the network plays: ten orders of the same four.
  const WIRINGS = ['0123', '0213', '1023', '2013', '3120', '1302', '2301', '3210', '0321', '1203'];

  // page: t its first second, k its number, roll its dice, loud(t) how much is going on (0..1), section dice that four pages share.
  return {
    // Bare fifths, as at the beginning of the film: nothing says minor or major yet.
    title: {
      level: -4.5, key: 'D minor', chords: ['D5 D5 A5/D D5', 'D5 A5/D D5 G5/D', 'D5 G5/D D5 A5/D'],
      page({ t, k, roll, loud }) {
        const calls = [[0, 7, 14], [14, 7, 0], [7, 14], [0, 7]], call = shuffled(calls, floor(k / 3), 5);
        if (k % 3 === 1) line('piano', t, 1, call.map((step, n) => [62 + step, n + 1 < call.length ? 2 : 3]), .46);
        haze(t, 26, 'D3 A3', 'D4 A4 E5', loud);
        dust(t, t + 8, 2.4, 74, .36, roll);
      },
    },
    // After the film. Four seconds of silence first: the piece ends in it.
    end: {
      level: -4, key: 'D major', chords: ['Dadd9 Bm9/D Gadd9/D Dadd9', 'Dadd9 Gadd9/D Aadd9/D Dadd9', 'Dadd9 Aadd9/D Gadd9/D Bm9/D'],
      page({ t, k, roll, loud }) {
        const from = k ? t : 4;
        if (k === 1) sing('piano', t + 1, .5, 'D4:3 A4:3 E5:2 F#5:6', .5);
        if (k > 1 && k % 3 === 1) improvise('piano', t + 1, 60, .5, roll, { room: 6.5, long: false });
        haze(t, 26, 'D3 A3 F#4', 'A4 E5', loud, { from });
        dust(from, t + 8, 2, 74, .36, roll);
      },
    },
    // Gravity. With more of it everything is lower, denser and louder; with none there is no bass; below nothing the tune falls upwards.
    web: {
      level: 0, key: 'D minor', usual: 1, chords: ['Dm9 Bbmaj9 Fadd9/A Gm9', 'Dm9 Cadd9 Bbmaj9 Am7', 'Gm9 Bbadd9 Fadd9 C9sus', 'Bbmaj9 Fadd9/A Gm9 Dm9'],
      page({ t, k, roll, loud, dial: gravity }) {
        const pull = min(5, abs(gravity)), weight = clamp(pull / 2);
        if (k % 2 === 0) improvise('piano', t + .5, 57, .54, roll, { room: 7, up: gravity >= 0 });
        haze(t, 26, 'D3 A3 E4', 'A4 F5', s => loud(s) * (.6 + .5 * weight), { depth: .56 * sqrt(weight) });
        if (pull > 1.5) roots('strings', t, t + 8, 38, .14 * pull, SLOW);
        dust(t, t + 8, 1.1 / (.5 + pull), 84 - 6 * round(pull / 2.5), s => .22 + .16 * loud(s), roll);
      },
    },
    // The mass of the intruder: how much the second galaxy has to say.
    galaxy: {
      level: -1.5, key: 'F major', usual: .6,
      chords: ['Fadd9 Dm9 Bbadd9 C9sus', 'Bbmaj9 Fadd9/A Gm9 C9sus', 'Dm9 Bbmaj9 Fadd9 Cadd9', 'Fadd9/A Bbadd9 C9sus Dm9'],
      page({ t, k, roll, section, loud, dial: mass }) {
        const busy = 1.6 * mass * (.25 + .7 * loud(t + 4)), arm = (_, n) => (n % 4 ? .32 : .42) * (.8 + .4 * loud(t));
        if (k % 4 === 0 || k % 4 === 2) improvise('ondes', t, 53, .56, roll, { up: true, pan: -.7, hold: 1.05 });
        if (k % 4 === 1) improvise('ondes', t, 65, .34 + .3 * mass, roll, { up: false, pan: .7, hold: 1.05 });
        haze(t, 29, 'F3 C4 G4', 'C5 G5', loud);
        figure('harp', t, t + 8, 1 / 4, mutate('01235321', '0123567', section, .3), 53, arm, { d: 1.5, pan: -.5 });
        figure('celesta', t, t + 8, 1 / 3, mutate('765356', '34567', section, .3), 65, (_, n) => roll() < busy ? n % 3 ? .36 : .44 : 0, { d: 1.5, pan: .5 });
      },
    },
    // Spin. The ticking is a clock on the innermost stable orbit, heard from far away: the faster the hole turns, the closer that orbit lies,
    // and the slower and lower the clock (Bardeen, Press & Teukolsky 1972).
    hole: {
      level: -1.5, key: 'D minor', usual: .5, chords: ['Dm C/D Bb/D Gm/D', 'F/D A/D Dm C/D', 'Bb/D F/D Gm/D A/D', 'Dm9 Ebmaj7/D Gm/D A/D'],
      page({ t, k, roll, loud, dial: a }) {
        const cube = 1 + (1 - a * a) ** (1 / 3) * ((1 + a) ** (1 / 3) + (1 - a) ** (1 / 3)), z = sqrt(3 * a * a + cube * cube);
        const r = 3 + z - sqrt((3 - cube) * (3 + cube + 2 * z)), rate = sqrt(1 - 3 / r + 2 * a / r ** 1.5) / (1 + a / r ** 1.5), step = .125 / rate;
        if (k % 6 === 2) improvise('horns', t, 50, .54, roll, { up: false, hold: 1.02 });
        if (k % 6 === 5) improvise('organ', t, 62, .6, roll, { up: true });
        play('pedal', t, 'D1', 8, .4 + .1 * loud(t), SLOW);
        pads('organ', t, t + 7.9, 'A3 D4 F4 A4', s => .3 + .3 * loud(s), SLOW);
        haze(t, 26, 'D3 A3', 'D5 A5', loud);
        for (let n = ceil(t / step); n * step < t + 8; n++)
          play('tick', n * step, 96 + 12 * log2(rate), .3 / rate, n % 4 ? .44 : .6, { ring: 2.4 / rate, pan: n % 2 ? .3 : -.3 });
        if (roll() < .5) play('taiko', t + 2 * floor(4 * roll()), 'D1', 1.5, .4 + .16 * loud(t));
      },
    },
    // Weather: the harp runs as fast as the clouds do, and the wind rises with it.
    planet: {
      level: 0, key: 'A major', usual: 20, chords: ['Aadd9 F#m9 Dadd9 Esus', 'Aadd9 C#m7 Dadd9 Bm9', 'Dadd9 Aadd9/C# Bm9 E9sus', 'F#m9 Dadd9 Aadd9 Eadd9'],
      page({ t, k, roll, section, loud, dial: speed }) {
        const step = speed < 10 ? 1 / 2 : speed < 35 ? 1 / 4 : 1 / 8, busy = clamp(speed / 14) * (.35 + .65 * loud(t + 4));
        const run = mutate('012345676543', '01234567', section, .25);
        if (k % 4 === 0) improvise('horns', t, 55, .6, roll, { hold: 1.03 });
        if (k % 4 === 2) improvise('violins', t, 67, .46, roll, { hold: 1.03, attack: .35 });
        haze(t, 28, 'E3 C#4 A4', 'E5 B5', loud); roots('strings', t, t + 8, 33, .3 + .14 * loud(t), SLOW);
        figure('harp', t, t + 8, step, run, 57, (_, n) => roll() < busy ? n % 4 ? .32 : .42 : 0, { d: 2, pan: (_, n) => .5 * sin(n / 5) });
        if (speed > 10) play('wind', t, 60, 8, .1 + .008 * speed, { cut: 300 + 12 * speed, release: 1.5 });
      },
    },
    // Rain: from a dry wind to a cloudburst.
    land: {
      level: 0, key: 'D minor', usual: 1, chords: ['Dm9 Bbmaj9/D Gm9 A7sus', 'Dm9 Cadd9 Bbmaj9 Am7', 'Gm9 C9sus Fadd9 Bbmaj9', 'Bbadd9 Cadd9 Dm9 Am7/C'],
      page({ t, k, roll, section, loud, dial: rain }) {
        const wet = clamp(.5 + .22 * log2(rain)), drop = (_, n) => roll() < wet * (.6 + .6 * loud(t)) ? .42 * [1, .6, .7, .9][n % 4] : 0;
        if (k % 4 === 2) improvise('violins', t, 62, .5, roll, { attack: .4 });
        if (k % 8 === 4) improvise('horns', t, 50, .54, roll);
        haze(t, 26, 'D3 A3 F4', 'A4 C5', loud);
        play('wind', t, 60, 8, .5 - .2 * wet, { cut: 620, release: 1.5 });
        if (rain > 1.2) play('rain', t, 60, 8, min(.6, .3 * log2(rain) + .14), { attack: 2, release: 2 });
        if (roll() < .4 * rain) play('rumble', t + 6 * roll(), 60, 3.5, min(.8, .4 + .1 * rain), { cut: 140 });
        figure('pizz', t, t + 8, 1 / 8, mutate('0  3  ', '0123 ', section), 74, drop, { d: .4, pan: .4 });
        figure('marimba', t, t + 8, 1 / 8, mutate(' 12 21', '0123 ', section), 62, drop, { d: .4, pan: -.35 });
      },
    },
    // The cells' clock: how fast one voice becomes two, four, eight.
    life: {
      level: -1.5, key: 'Bb major', usual: 1,
      chords: ['Bbadd9 Gm9 Ebmaj9 Fadd9/A', 'Ebmaj9 Bbadd9/D Cm9 F9sus', 'Gm9 Ebmaj9 Bbadd9 Fadd9', 'Cm9 Gm9 Ebmaj9 F9sus'],
      page({ t, k, roll, section, loud, dial: clock }) {
        const voices = 2 ** min(4, round(clock * (k % 4))), tunes = [[0, 1, 2, 3, 2, 1], [3, 2, 1, 0, 1, 2], [0, 2, 1, 3, 1, 2], [2, 3, 1, 0, 2, 1]];
        const tune = shuffled(tunes, floor(k / 4), 7), turn = floor(6 * section());
        const canon = CANON.map(([late], n) => [late, tune[(n + turn) % 6]]).filter((_, n) => !n || section() > .12);
        haze(t, 33, 'F3 D4', 'Bb4 F5', loud);
        for (let voice = 0; voice < voices; voice++) for (const half of [0, 4]) for (const [late, step] of canon) {
          const pan = voices > 1 ? 1.2 * voice / (voices - 1) - .6 : 0, v = (.56 - .035 * log2(voice + 1)) * (.8 + .4 * loud(t)), high = voice % 2 ? 70 : 58;
          play(['marimba', 'glass', 'celesta', 'glass'][voice % 4], t + half + (late + 4 * voice / voices) % 4, outline(t, step, high), 1.2, v, { pan });
        }
        for (let n = 0; n < 4 + 6 * clock; n++) play('bubble', t + 8 * roll(), 70 + 24 * roll(), .1, .2 + .3 * roll(), { pan: 1.6 * roll() - .8 });
      },
    },
    // Input from outside: how often something fires. A spike runs along an axon, faster and faster.
    nerve: {
      level: 1, key: 'D minor', usual: 25,
      chords: ['Dm9 Ebmaj9/D Gm9/D Ebmaj9/D', 'Dm9 Gm9/D Ebmaj9/D Am7/D', 'Gm9/D Ebmaj9/D Dm9 Dm9', 'Ebmaj9/D Dm9 Gm9/D Dm9'],
      page({ t, k, roll, loud, dial: drive }) {
        haze(t, 26, 'D3 A3 E4', 'A4 D5', loud);
        play('reese', t, 'D2', 8, .36 + .14 * loud(t), { cut: 120, open: .8 * sin(k), attack: 1, release: 1 });
        beat('taiko', t, t + 8, .125, '8.5.............', .42 + .06 * loud(t), { m: 31 });
        for (let run = 0; run < drive / 25; run++) if (roll() < .3 + drive / 100) {
          const from = .25 * floor(20 * roll()), base = roll() < .5 ? 50 : 62, down = roll() < .4;
          for (let late = from, gap = .25, n = 0; late < min(7.6, from + 4.5); late += gap, gap = .02 + .92 * gap, n++) {
            const m = outline(t, down ? 7 - n % 8 : n % 8, base), pan = .7 * sin(n * .9);
            play('arp', t + late, m, .12, .38, { cut: 380 + 16 * n, pan }); if (roll() < .5) play('spark', t + late, m + 24, .2, .34, { pan: -pan });
          }
        }
        for (let n = 0; n < .4 * drive; n++) play('spark', t + 8 * roll(), 84 + floor(16 * roll()), .3, .2 + .25 * roll(), { pan: 1.7 * roll() - .85 });
      },
    },
    // The clock, in powers of ten hertz. While it can be counted it ticks; faster than that it is a tone, at its true pitch, as far as one can hear.
    // To that come tens, up to eight, for how much of the picture a broken gate has spoilt: so many of the quick notes miss by a semitone, always the same first.
    chip: {
      level: -3, key: 'D minor', usual: 4, chords: ['Dm9 Bbmaj9 Fadd9/A Gm9', 'Dm9 Fadd9 Bbmaj9 Cadd9', 'Gm9 Bbmaj9 Dm9 C9sus', 'Bbmaj9 Cadd9 Dm9 Am7'],
      page({ t, k, roll, section, loud, dial }) {
        const spoilt = round((dial - 2.5) / 10), power = dial - 10 * spoilt, fate = dice(9000 + k), luck = Array.from({ length: 72 }, fate);
        const slip = n => luck[n] < .09 * spoilt ? n % 3 ? -1 : 1 : 0, hertz = 10 ** power, full = clamp((power + .5) / 2), end = t + 8, busy = loud(t + 4), drive = full * (.6 + .5 * busy);
        const bass = mutate('X..X..X..XX.X.X.', '.X8', section, .15), hats = mutate('..8...8...8...85', '.58', section, .12);
        const run = mutate(mutate('03124132' + '03124132', '01234567', section, .3), '01234567', roll, .1);
        if (k % 4 === 3) line('lead', t, 1, invent(t, 62, roll).map(([m, length], n) => [m + slip(64 + n % 8), length]), .5, { hold: .95 });
        haze(t, 26, 'F3 A3 E4', 'A4 C5 F5', loud);
        if (hertz < 25) for (let n = ceil(t * hertz); n < end * hertz; n++) play('tick', n / hertz, 93, .3, n % 2 ? .6 : .8, { ring: 2 });
        else if (hertz < 9000) play('ring', t, 69 + 12 * log2(hertz / 440), 8, .5 * clamp(2 - log10(hertz) / 2.2), { attack: .3, release: .3 });
        if (full > .3 && busy > .36) beat('kick', t, end, .5, 'X', .6 * sqrt(full));          // when little is going on, the drums stop
        if (full > .6 && busy > .5) beat('clap', t, end, .5, '.8', .5);
        beat('bass', t, end, .125, bass, .62 * drive, { m: bassNote(t, 33), d: .12 });
        beat('hat', t, end, .125, hats, .6 * drive, { d: .03, pan: .2 });
        beat('tick', t, end, .125, '85585558', .38 * drive, { m: 98, pan: (_, n) => .8 * sin(n * 1.7) });
        const touch = () => (.5 + .5 * full) * (.34 + .1 * roll() + .12 * busy);
        const quick = (t, n) => outline(t, +run[n % run.length], 62) + slip(n);
        figure('arp', t, end, 1 / 8, run, 62, touch, { m: quick, d: .1, cut: 300 + 500 * full * (.4 + busy), pan: side });
      },
    },
    // The loss of the network on show: the piano plays as well as the network sees. Let it forget everything, and both have to learn again.
    mind: {
      level: 0, key: 'D major', usual: best,
      chords: ['Dadd9 Bm9 Gadd9 Asus', 'Gadd9 Dadd9/F# Em9 A9sus', 'Bm9 Gadd9 Dadd9 Aadd9/C#', 'Dadd9 F#m7 Gmaj9 A9sus'],
      page({ t, k, roll, loud, dial: loss }) {
        const e = wrongness(loss), luck = () => 1.7 * (roll() + roll() + roll() + roll() - 2);
        const lesson = theme(1).map(([, length], n) => [degree(t, [0, 4, 8, 9, 8, 7, 6, 4, 3, 4][n], 62), length / 4]);
        const tune = k % 4 ? invent(t, 60, roll) : lesson, weight = phrasing(tune);
        let late = .4;
        if (k % 2 === 0) tune.forEach(([m, length], n) => {
          const p = m + 5 * e * luck(), v = clamp(.6 * weight[n] * (1 + .6 * e * luck()), .2, .75);
          play('piano', t + clamp(late + .5 * e * luck(), 0, 7.9), round(p), length + .2, v, { cents: 100 * (p - round(p)) }); late += length;
        });
        haze(t, 26, 'D3 A3 F#4', 'A4 E5', loud);
        network(t, t + 8, s => roll() < .15 ? 0 : .2 + .14 * loud(s), shuffled(WIRINGS, k, 3));      // some layers drop out, now and then
      },
    },
  };
};
