/* ─────────────────────────────────────────────────────────────────────────────
   THE SCORE, FILM — ten acts at 120 beats a minute: a bar is two seconds.
   Acts begin on a bar line. Moments inside an act come from `cues`, a list that
   was measured in the pictures. The notes follow the list; the list has to be
   measured again when a picture changes.
   ───────────────────────────────────────────────────────────────────────────── */
E.orchestra.film = ({ clamp, mix, dice }, paper, cues) => {
  const { sin, log, sqrt, min, max, floor, round, log2, PI } = Math, TAU = 2 * PI;
  const { pitch, at, ramp, swell, human, bend, play, chord, sing, beat, figure, dust, chimes, stab, phrasing, theme, melody } = paper;
  const { read, outline, bassNote, roots, pads, gather } = paper;
  const { bang, passes, dark: [starved, dark], sunrise, cloud: [inside, outside], strike, rainbow, splash, divisions, spikes, clock, layers, loss, words } = cues;
  const [first, second, answer] = spikes, ripple = 'Gm9 Fadd9/A Ebmaj9 Cm9 Bbadd9/D Ebmaj9/D'.split(' ').map((name, k) => `${divisions[k]} ${name}`);
  // Three more, read from the scenes: act 4 lets go of its orbit, the shower of act 5 has thinned out, and light runs through the network of act 9.
  const FALL = 107, DRY = 117.4, LIT = [220, 236];
  // Four toms in turn, and three great drums: the harder the stroke, the larger the drum.
  const small = (t, k) => [50, 47, 45, 43][k % 4], large = (t, k, hit) => hit > .85 ? 26 : hit > .65 ? 33 : 40;

  const CHORDS = `0 D5, 16 Dm9, 20 Bbmaj9, 22 Fadd9/A, 24 Gm9, 28 C9sus, 30 C9,
    32 Fadd9, 36 Dm9, 38 Csus, 38.75 Cadd9, 40 Bbadd9, 42 Fadd9/A, 43.5 C9/G, 44 Dm9, 45.5 Bbadd9, 48 Ebmaj9, 50 Bbmaj9/D, 52 Fadd9, 53.5 C9, 54 A5,
    56 D5, 58 Dm, 60 C/D, 62 Bb/D, 64 Gm/D, 66 F/D, 68 Gm/D, 70 C/D, 72 Bb/D, 74 A/D, 76 Bbmaj7/D, 78 C/D, 80 A/D, ${dark} A5,
    ${sunrise} Aadd9, 96 F#m9, 100 Esus, 101.5 Eadd9, 104 Dadd9, 108 Bm9, 109 A9,
    112 Dm9, 116 Bbmaj9/D, 120 Dm9, 122 Cadd9, 124 Bbmaj9, 126 A7sus, 127 A7,
    128 Dm9, 130 Am7/C, 132 Bbmaj9, 134 Csus, 135 Cadd9, 136 Fadd9/A, 138 Am7, 140 Gm9, ${splash - .5} A7sus, ${splash} Bbadd9, ${ripple},
    168 D5, ${first} Dm9, 180 Ebmaj9, 182 C9/E, 184 Fadd9, 186 D7/F#, 188 Gm9, 189 E7/G#, 190 A7,
    192 Dm9, 196 Bbmaj9, 198 A7sus, 200 Dm9, 202 Bbmaj9, 204 Fadd9/A, 206 Gm9, 208 Bbadd9, 210 Cadd9, 212 Dm9,
    216 D5, 224 Dadd9, 226 Bm7, 228 Asus, 228.75 A, 230 Gadd9, 232 Dadd9/F#, 234 Bm9, 236 Asus, 236.75 Aadd9, 238 Gadd9, 239 A9sus,
    240 Dadd9, 242 Bm9, 244 Asus, 244.75 Aadd9, 246 Gadd9, 248 E9sus, 249 A9sus, 249.5 A7, 250 Dadd9`
    .split(',').map(entry => entry.trim().split(' ')).map(([t, name]) => ({ t: +t, ...read(name) }));

  // 1 ── GRAVITY (0–32). Bare fifths: nothing says minor or major until gravity does, at 16 s.
  function web() {
    // One breath in. It is there from the first moment, closes to a point, and stops: a gap of silence, then everything.
    const breath = bang - .08;
    chord('strings', .02, breath, 'D2 A2 D3 A3 D4', .46, { to: .47, attack: .06, release: .02 });
    chord('choir', .02, breath, 'D3 A3', .26, { to: .42, attack: .25, release: .02 });
    play('cymbal', .02, 60, breath - .02, .5, { back: true });
    play('whoosh', 0, 60, breath + .02, .7, { lo: 180, hi: 4200, curve: 2.6 });
    'D2 A2 D3 A3 E4 A4 D5 A5'.split(' ').forEach((name, k) => play('glass', .02, name, breath, .6 - .035 * k, { back: true }));
    // The bang: every voice starts from the same low growl and flies to its own place.
    play('boom', bang, 'D1', 5, 1); play('blast', bang, 60, 5, 1); play('crackle', bang, 60, 4, .6);
    play('taiko', bang, 'D1', 2, 1); play('taiko', bang, 'A1', 2, 1); play('gong', bang, 60, 9, .9);
    'D1 D2 A2 D3 A3 D4 A4 D5 E5 A5 D6 A6'.split(' ').forEach((name, k) => {
      for (const side of [-1, 1]) play('swarm', bang, name, 1.9, .72 - .02 * k, { from: 50, tau: .34 + .03 * k, pan: side * (.15 + .07 * k) });
    });
    chord('choir', bang, 1.3, 'D3 A3 D4 A4 D5', .8, { attack: .03, release: .9 });
    play('ring', 4.5, 'A7', 7, .3, { release: 2 });
    // One piano, far away. Every note leaves a halo.
    const line = [[8, 'D4', 5, .6], [11, 'A4', 5, .58], [14, 'E5', 4, .58], [16, 'F5', 3.1, .62], [19, 'E5', 1.1, .48], [20, 'D5', 1.6, .56],
      [21.5, 'C5', 1.6, .52], [23, 'A4', 1.1, .5], [24, 'G4', 3.1, .6], [27, 'A4', 1.1, .56], [28, 'C5', .8, .57], [28.75, 'G5', .8, .6],
      [29.5, 'D6', .55, .62], [30, 'E6', 2.4, .7]];
    for (const [t, name, d, v] of line) {
      play('piano', t, name, d, v); if (t < 24) play('air', t + .25, name, max(1.2, d - 1.5), .36 * v + .06, { attack: 1.1, release: 1.4 });
    }
    const bass = [[16, 'D2 A2', 4], [20, 'Bb1 F2', 2], [22, 'A1 F2', 2], [24, 'G1 D2', 4], [28, 'C2 G2', 4]];
    for (const [t, names, d] of bass) chord('piano', t, d, names, ramp(16, 28, .36, .5)(t));
    // Structure forms: strings one at a time, then voices, then horns.
    gather('strings', 16, 2, 32, 'D3 A3 E4 F4 Bb4 D5', ramp(16, 32, .2, .7, 1.7), { attack: 1.8 });
    roots('strings', 18, 32, 38, ramp(18, 32, .22, .64, 1.4), { attack: 1.8 });
    gather('choir', 26, 1, 32, 'D4 G4 Bb4', ramp(26, 32, .24, .7), { attack: 1.6 });
    pads('horns', 28, 32, 'G3 C4', ramp(28, 32, .2, .68), { attack: 1.5 });
    roots('sub', 16.5, 32, 26, ramp(16, 32, .4, .68), { attack: 1.5 });
    dust(16, 32, ramp(16, 32, .34, .06), 78, ramp(16, 32, .2, .36), dice(4));
  }

  // 2 ── LIGHT (32–56). Two galaxies: the left one turns four to the half-bar and sings the theme, the right one turns three and sings
  // its mirror image. The two fit together note against note, and meet on A4 because that is where the motif and its inversion both end.
  // It is written for galaxies that pass at 40 and 49 s. The picture decides when they do, and the tempo bends to meet them there.
  const galaxy = () => { bend([32, 40, 49, 52, 56], [32, ...passes.slice(0, 2), 52, 56], islands); encounters(); };
  function islands() {
    const left = (t, unit, text, v, pan) => {
      sing('ondes', t, unit, text, v, { pan, hold: 1.05 }); sing('horns', t, unit, text, s => .76 * at(v, s), { pan, hold: 1.03 });
    };
    const right = (t, unit, text, v, pan) => {
      sing('ondes', t, unit, text, v, { pan, hold: 1.05 }); sing('glass', t, unit, text.replace(/\d(?=:)/g, o => +o + 1), v * .7, { pan });
    };
    left(34, .25, 'F3:3 C4:3 G4:2 A4:6 G4:2 F4:3 E4:3 C4:2 Bb3:2', ramp(37, 40, .72, .98), -.8);
    right(40, .125, 'C6:3 F5:3 Bb5:2 A5:4 C6:4', .7, .4);                                      // the first pass
    left(40.5, .125, 'F4:3 C5:3 G4:2 A4:4', .78, -.4);
    left(41.5, .25, 'F4:2 C4:6', .66, -.7);
    right(42, .25, 'C6:3 F5:3 Bb4:2 A4:6 Bb4:2 C5:3 D5:3 F5:2 G5:4', .7, .8);
    left(43.5, .25, 'G3:2 A3:6 F4:10', .56, -.7);
    left(49, .125, 'Eb4:3 Bb4:3 F4:2 G4:4 D4:4', .82, -.35);                                   // the second
    right(49.5, .125, 'Bb5:3 F5:3 D5:2 C5:4', .78, .35);
    left(51, .125, 'F4:3 C5:3 A4:2', .78, -.25);
    right(51.5, .125, 'A5:2 F5:2', .72, .25);
    left(52, .25, 'F3:3 C4:3 G4:2 A4:7', .88, -.15);                                           // and one line
    right(52, .25, 'C6:3 F5:3 Bb4:2 A4:7', .82, .15);
    // Loudness, brightness and star dust follow how near the two are.
    const near = swell(40.4, 1.7), nearer = swell(49.5, 1.6), tide = t => .3 * near(t) + .42 * nearer(t) + .5 * clamp((t - 50) / 5.5) ** 1.5;
    const apart = t => 1 - clamp((t - 46) / 8), late = human(21, .006), around = (t, k) => .8 * sin(TAU * k / 12) * (1 - (t - 48) / 8);
    const fours = (t, k) => (.44 + .3 * tide(t)) * (k % 4 ? .85 : 1.1), threes = (t, k) => (.38 + .3 * tide(t)) * (k % 3 ? .9 : 1.15) * clamp(.3 * (t - 34));
    figure('harp', 32, 54, 1 / 4, '01235321', 53, fours, { d: 1.6, late, pan: t => -.65 * apart(t) });
    figure('celesta', 35, 54, 1 / 3, '356765', 65, threes, { d: 1.6, late, pan: t => .65 * apart(t) });
    figure('glass', 48, 54, 1 / 8, '012343215326', (t, k) => k > 40 ? 65 : 77, ramp(48, 54, .22, .58), { d: 1, pan: around });
    pads('strings', 32, 55.6, 'F3 C4 G4', t => .27 + .5 * tide(t) + .26 * clamp((36 - t) / 4), { attack: .1 });
    pads('air', 32, 55.6, 'A4 C5 G5', t => .28 + .3 * tide(t), { attack: .3 });
    roots('strings', 34, 54, 41, t => .34 + .4 * tide(t), { attack: .6 });
    roots('sub', 34, 54, 29, t => .5 + .24 * tide(t), { attack: .3 });
    pads('choir', 48, 55.7, 'G4 Bb4 D5', t => .24 + .75 * tide(t), { attack: 1, release: .3 });
    pads('strings', 36, 54, 'C7', t => .26 + .26 * tide(t), { attack: 3 });                      // and the violins' harmonics, as thin as starlight
    dust(38.5, 55, t => .2 - .15 * clamp(2.5 * tide(t)), 84, t => .28 + .22 * tide(t), dice(23));       // stars being born
    // The cut to this act is a chord change and a light that comes on.
    chord('glass', 32, 4, 'F4 C5 F5 G5 A5 C6', .5, { roll: .03 }); chord('harp', 32, 3, 'F2 F3 C4 G4 C5 F5', .75); play('bell', 32, 'F4', 5, .52);
    chimes(32, 1.6, .5);
    chord('strings', 54, 1.9, 'A3 A4 A5', .5, { to: .92, attack: .2, release: .04 });          // one held note, and it stops
  }
  // Two passes, each with the air it pushes ahead of it. Then the nuclei meet again and again, each time sooner, as they do in the orbit that
  // the picture integrates.
  function encounters() {
    passes.forEach((t, k) => play('taiko', t, 'F1', 1, [.56, .78][k] ?? .36 + .05 * k));
    for (const [t, v] of [[passes[0], .42], [passes[1], .58]]) {
      play('whoosh', t - 1.5, 60, 1.5, v, { lo: 260, hi: 4200, release: .5 }); play('boom', t, 'F1', 2, v);
    }
    play('cymbal', passes[1], 60, 4, .6); chimes(passes[1] + .2, .9, .6, { down: true });
  }

  // 3 ── THE HOLE (56–88). An organ climbs one step a bar, D5 to A6, over a D that never moves: no chord can resolve while it holds.
  // The ticking is a clock, let down to the horizon on a path made up for the music (there is no clock in the picture). What happens to it
  // is not made up: from far away it ticks slower, sounds lower and rings longer, all by the factor √(1 − 2M/r). Slowed to half its speed a
  // tick is a drum, slowed ten times it is a last heartbeat. Every stroke pushes the organ down, for longer and longer, so that the whole
  // building breathes at the clock's pace.
  function hole() {
    const r = t => 2 + 40 * clamp((dark - t) / 28) ** 3, dilation = t => sqrt(1 - 2 / r(t));
    for (let t = 56, k = 0; t < dark; t += .125 / dilation(t), k++) {
      const stretch = 1 / dilation(t), v = (k % 4 ? .52 : .72) * ramp(56, 74, .8, 1.3)(t), push = ramp(64, 75, 0, 1)(t);
      play('tick', t, 96 - 12 * log2(stretch), .3 * stretch, v, { ring: 2.4 * stretch, pan: k % 2 ? .3 : -.3, push, breath: clamp(.16 * stretch, .3, 1.7) });
      if (t > 74.5) play('taiko', t, max(26, 62 - 12 * log2(stretch)), 1.5, ramp(74.5, 78.5, .56, .92)(t));
      if (stretch > 4.5) play('boom', t, 'D1', 1.2, .86);
    }
    play('pedal', 56, 'D1', 18.2, .5, { to: .7 }); play('pedal', 74, 'D1', dark - 74, .95, { release: 1.2 });
    play('sub', 56, 'D1', dark - 56, .44, { to: .72, attack: 2, release: 1.5 });
    const climb = 'F4+A4+D5 G4+C5+E5 Bb4+D5+F5 Bb4+D5+G5 C5+F5+A5 D5+G5+Bb5 E5+G5+C6 F5+Bb5+D6 A5+C#6+E6 A5+D6+F6 C6+E6+G6 C#6+E6+A6';
    climb.split(' ').forEach((triad, k) => {
      const t = 58 + 2 * k, d = t < 80 ? 2.02 : dark - t, v = t < 74 ? ramp(58, 74, .3, .84)(t) : 1, notes = triad.split('+').map(pitch);
      for (const m of notes) { play('organ', t, m, d, v); if (k > 2) play('organ', t, m - 12, d, v * .92); }
      if (k > 6) for (const m of [notes[0] - 24, notes[2] - 24]) play('organ', t, m, d, v * .9);
    });
    figure('organ', 64, 74, 1 / 8, '012321', 62, ramp(64, 76, .36, .7), { d: .13 });
    figure('organ', 74, starved, 1 / 8, '676501232145', 62, ramp(64, 76, .36, .7), { d: .13 });
    sing('horns', 74, .5, `D3:6 A3:6 E4:${2 * (dark - 80)}`, .96);
    gather('strings', 66, 1, dark, 'D3 A3 F4', ramp(66, 77, .26, .62), { attack: 2 });
    pads('strings', 72, dark, 'F4 Bb4 D5', ramp(72, 77, .34, .6), { attack: 1 });
    gather('choir', 70, 1, dark, 'G3 E4 G4 C5', ramp(70, 77, .26, .72), { attack: 2 });
    play('taiko', 74, 'D1', 1.5, 1); play('gong', 74, 60, 9, .95);
    // While the disc drains, the last chord and the slowest strokes. What is left when its light is gone: one thin A, the top of the climb, which
    // becomes the root of the sunrise.
    play('organ', dark, 'A6', sunrise - dark + .3, .34, { to: .26 });
    play('air', starved, 'A6', 10, .42, { to: .26, attack: 2 });
    play('ring', dark + 1, 'A6', 7, .24, { attack: 2, release: 3 });
  }

  // 4 ── A WORLD (88–112). A major: the hole's last chord with the D taken away.
  function planet() {
    const day = swell(97.5, 5), late = human(9);
    chord('glass', sunrise, 5, 'A3 E4 A4 B4 C#5 E5 A5 B5 C#6 E6 A6', .62, { roll: .045 });
    play('bell', sunrise, 'A5', 5, .5); play('cymbal', sunrise, 60, 5, .5); play('timpani', sunrise, 'A2', 3, .6, { flash: .7 });
    melody('horns', 92, 'A3', 1, .5, t => .7 + .22 * day(t), { hold: 1.02 });
    melody('horns', 92, 'A2', 1, .5, t => .56 + .3 * day(t), { hold: 1.02 });
    melody('violins', 92, 'A4', 1, .5, t => .58 + .26 * day(t), { attack: .3 });
    gather('strings', sunrise, .5, FALL, 'E3 A3 C#4 B4 E5', t => .2 + .26 * day(t), { attack: 2.2 });
    roots('strings', sunrise, FALL, 33, t => .58 + .24 * day(t), { attack: .9 }); roots('strings', sunrise, FALL, 45, t => .42 + .24 * day(t), { attack: 1.6 });
    roots('pedal', sunrise, FALL, 33, t => .5 + .2 * day(t), { attack: .4 });
    roots('sub', sunrise, FALL, 28, t => .5 + .16 * day(t) + .5 * clamp(1 - (t - sunrise) / 2), { attack: .12 });
    gather('choir', 93, 1, FALL, 'E4 A4 C#5', t => .16 + .3 * day(t), { attack: 3 });
    figure('harp', 92, FALL, 1 / 4, '012345676543', 57, t => .36 + .18 * day(t), { d: 2, late, pan: (t, k) => .5 * sin(k / 5) });
    // The fall: a scale that comes down faster and faster, and three voices sliding with it, until the cloud swallows them all. Inside it there
    // is nothing but wind.
    const scale = [0, 2, 4, 5, 7, 9, 10], NOTES = 44, fall = inside - FALL;
    for (let k = 0; k < NOTES; k++) {
      const x = k / NOTES, t = FALL + fall * (1 - (1 - x) ** 1.6), step = 30 - floor(30 * x), m = 45 + 12 * floor(step / 7) + scale[step % 7];
      for (const i of ['harp', 'glass', 'pizz']) play(i, t, m + 12 * (k % 2), .8, .34 + .26 * x, { pan: .7 * sin(k) * (1 - x) });
    }
    for (const [name, pan] of [['A5', -.5], ['E5', .5], ['C#5', 0]])
      play('swarm', FALL, 'A1', fall + .2, .7, { from: pitch(name), tau: .54 * fall, pan, cut: 2400, fade: 9 });
    pads('strings', FALL, inside + .2, 'A3 D4 A4', ramp(FALL, inside, .34, .8), { attack: .4, release: .3 });
    roots('strings', FALL, inside + .2, 40, ramp(FALL, inside, .4, .78), { release: .3 });
    roots('sub', FALL, inside + .2, 28, .6, { release: .4 });
    play('wind', FALL - 2, 60, inside - FALL + 2, .3, { to: 1, cut: 900, attack: 3, release: .5 });
    play('wind', inside, 60, 3, .8, { to: .3, cut: 500, attack: .2, release: 1.5 });
    play('whoosh', inside - 3, 60, 2.95, .7, { lo: 5000, hi: 420, curve: 1.6, release: .15 });
  }

  // 5 ── RAIN (112–144). Out of the cloud into a shower that moves away; terraces of four bars; the whole theme, broad, in the evening
  // light at 128; under water at the splash.
  function land() {
    // The orchestra holds its breath before it goes under. Until then the tune, its chords and the drums grow, from the first blow on.
    const stop = splash - .2, grow = ramp(129, stop, .82, 1.13, 1.6), blow = t => t < 129 ? 1 : grow(t);
    // The theme and its first blow are written first, so that everything else keeps out of their way.
    const everyone = [['violins', 'D4', 1], ['violins', 'D5', .92], ['horns', 'D4', 1], ['horns', 'D3', .96], ['strings', 'D3', .96],
      ['horns', 'D2', .8], ['strings', 'D2', .8]];
    for (const [i, root, v] of everyone) melody(i, 128, root, 0, .5, t => v * grow(t), { hold: 1.03 });
    stab(128, 1.6, 1.08);
    // The second half of the theme falls. Over it the motif climbs twice, at twice the speed, in F and then in G minor, so that all of it rises.
    const climb = [['violins', 'F5:3 C6:3 G6:2 A6:8 G5:3 D6:3 A6:2 Bb6:2', .7], ['choir', 'F4:3 C5:3 G5:2 A5:8 G4:3 D5:3 A5:2 Bb5:2', .82]];
    for (const [i, text, v] of climb) sing(i, 136, .25, text, t => (t < 140 ? v : v + .16) * grow(t), { attack: .1 });
    // It starts to rain inside the cloud, it rains, it stops: each peal of thunder is farther off, and there is a rainbow.
    play('rain', inside + 1.1, 60, DRY - inside - 1.1, .7, { attack: 2.5, release: 1.1 }); chimes(rainbow, 2, .42, { bars: 18 });
    // The stroke of lightning is 250 m away, and its thunder 0.7 s behind it.
    for (const [t, v] of [[inside, .7], [strike + .7, 1], [114.4, .66], [117.6, .54], [121.5, .44]]) play('rumble', t, 60, 3.2, v, { cut: 90 + 190 * v ** 2 });
    const ACCENTS = [1, .5, .62, .9, .5, .62, .95, .55, 1, .5, .62, .9, .55, .9, .6, .7];
    const late = human(5, .007), level = t => t < 120 ? .44 : t < 124 ? .54 : t < 128 ? .62 : .72;
    const drops = (t, k) => t < 116 && k % 16 > 5 + 3 * floor(k / 16) ? 0 : level(t) * ACCENTS[k % 16];
    figure('pizz', 112, stop, 1 / 8, '0  3  ', 74, (t, k) => 1.15 * drops(t, k), { d: .4, late, pan: .4 });
    figure('marimba', 112, stop, 1 / 8, ' 12 21', 62, drops, { d: .4, late, pan: -.35 });
    figure('pizz', 120, stop, 1 / 8, ' 3 2 1 4', 50, t => .8 * level(t), { d: .4, late, pan: .55 });
    // The mountains rise.
    sing('violins', 120, 1, 'A4 D5 E5 G5 A5 C6 D6 C#6:.8', ramp(120, 128, .4, .62), { hold: 1.06, attack: .3, release: .12 });
    gather('strings', 112, 2, 127.8, 'D3 A3 E4', ramp(112, 128, .24, .52, 1.6), { attack: 2, release: .1 });
    roots('strings', 112, 127.8, 36, ramp(112, 128, .3, .56, 1.4), { release: .1 }); roots('sub', 112, 127.8, 26, ramp(112, 128, .5, .62), { release: .06 });
    pads('horns', 120, 127.8, 'A3 D4', ramp(120, 128, .24, .68, 1.6), { attack: .8, release: .1 });
    beat('tom', 120, 124, .125, '7..5..8..5..7.5.7..5..8..4.67.65', .5, { m: small, pan: (t, k) => k % 2 ? .4 : -.4 });
    beat('tom', 124, 127, .125, '9..7..8..7..9.787..7..9.', .58, { m: small, pan: (t, k) => k % 2 ? .4 : -.4 });
    beat('tom', 127, 127.8, .125, '6789X9X', ramp(127, 128, .56, .86), { m: (t, k) => 55 - 2 * k, pan: (t, k) => .5 - k / 7 });
    // Evening: everyone.
    play('whoosh', 126, 60, 1.84, .56, { lo: 240, hi: 7000 }); play('cymbal', 125.5, 60, 2.34, .6, { back: true });
    play('bell', 128, 'D5', 4, .5); play('cymbal', 128, 60, 5, .9);
    pads('strings', 128, stop, 'F3 A3 D4', t => .54 * blow(t), { attack: .2, release: .06 });
    roots('strings', 128, stop, 38, t => .7 * blow(t), { attack: .12, release: .06 });
    pads('choir', 128, stop, 'A3 D4 A4', ramp(128, 140, .46, .64), { attack: .3, release: .06 });
    roots('sub', 128, stop, 26, .76, { release: .05 }); roots('bass', 128, stop, 33, .54);
    beat('taiko', 128, 136, .125, 'X.....6.8...6...' + '9..5..6.8...5.67' + 'X.....6.8.4.6...' + '9..6..7.8.6.7899', t => .95 * blow(t), { m: large, d: 1 });
    beat('taiko', 136, stop, .125, 'X.....6.9...6.5.' + '9..6..7.8.6.7789' + 'X..6..7.9..6..8.' + 'X.7', t => .95 * grow(t), { m: large, d: 1 });
    const toms = { m: small, pan: (t, k) => .5 * sin(k) };
    beat('tom', 128, 136, .125, '5..8..6..8..5.78' + '6..8..5..8.65.87' + '5..8..7..8..6.76' + '6..8..5..8.89X98', t => .68 * blow(t), toms);
    beat('tom', 136, stop, .125, '5..8..6..8..7.68' + '6..8..5..8.78988' + '7..9..6..9..7.89' + '7..', t => .68 * grow(t), toms);
    // Under water. These two reach the ear ahead of the water, which closes over everything else.
    play('splash', splash, 60, 2, 1.44); play('boom', splash, 'D1', 3, 1); play('taiko', splash, 'D1', 2, 1); play('gong', splash, 60, 5, .85);
    const roll = dice(8);
    for (let k = 0; k < 40; k++) play('bubble', splash + .1 + 4 * roll() ** 1.7, 66 + 26 * roll(), .1, .4 + .5 * roll(), { pan: 1.6 * roll() - .8 });
  }

  // 6 ── COPIES (144–168). A canon that divides whenever the cells do: 1, 2, 4, 8, 16 voices on one tune, every generation starting half-way
  // between the last; after that there are more cells than anyone can count. The harmony turns with every division too.
  const CANON = [[0, 0], [.75, 1], [1.5, 2], [2, 3], [2.75, 2], [3.5, 1]];                     // the motif there and back: [seconds, step of the outline]
  function life() {
    const born = [144, ...divisions], roll = dice(12), dusk = t => clamp((168.5 - t) / 5), [split] = divisions;
    for (let voice = 0; voice < 16; voice++) {
      const generation = voice ? floor(log2(voice)) + 1 : 0, share = 2 ** generation, offset = generation ? 4 * (2 * voice - share + 1) / share : 0;
      const i = ['marimba', 'glass', 'marimba', 'celesta', 'glass'][generation], base = [58, 70, 70, 82, 82][generation];
      const place = (voice % 2 ? 1 : -1) * (.2 + .15 * generation);
      for (let turn = -1; turn < 6; turn++) for (const [late, step] of CANON) {
        const t = 144 + 4 * turn + offset + late, age = t - born[generation]; if (age < 0 || t > 167.4) continue;
        const v = (.8 - .06 * generation) * (.6 + .4 * clamp(age / 2)) * (late ? .85 : 1) * dusk(t), leap = generation && roll() < .12 ? 4 : 0;
        play(i, t, outline(t, step + leap, base), 1.2, v, { pan: place * clamp((t - split + .5) / 3) });
      }
    }
    divisions.forEach((t, k) => {
      for (const step of [1, 3]) play('glass', t, outline(t, step, 70), 2, .58);
      play('bubble', t, 74 + 3 * k, .1, .9, { flash: .28 });
    });
    dust(divisions[4], 167.5, ramp(159, 163, .24, .1), 82, t => .3 * dusk(t), roll);
    for (let k = 0; k < 60; k++) play('bubble', 145 + 20 * roll(), 70 + 26 * roll(), .1, .2 + .4 * roll(), { pan: 1.8 * roll() - .9 });
    const grow = t => (.2 + .22 * clamp((t - split) / 14)) * (.4 + .6 * dusk(t));
    pads('strings', 145, 168, 'F3 D4 F4', grow, { attack: 1.8 });
    pads('air', 146, 167, 'Bb4 C5 F5', t => 1.05 * grow(t) + .06, { attack: 3 });
    pads('choir', 156, 168, 'G4 Bb4 D5', t => grow(t) - .02, { attack: 2.5 });
    roots('sub', 144, 168, 33, .5, { attack: .8 });
  }

  // 7 ── SIGNALS (168–192). A pulse in the dark; the first spike; its run to the second cell; then a bass that climbs a semitone at a time.
  function nerve() {
    const roll = dice(31), stop = 191.45, build = ramp(second, 191.4, .4, .86, 1.3), dead = { release: .02 };
    play('reese', 168, 'D2', 10, .54, { to: .66, cut: 200, open: 1, attack: 1.5 }); play('sub', 168, 'D1', 10, .6, { attack: 1 });
    for (const [name, v] of [['D3', .34], ['A3', .3], ['Eb4', .28], ['D5', .2]]) play('strings', 168, name, first - 168, v, { to: v + .12, attack: 2 });
    beat('taiko', 168, first, .125, '8.6.....7.5.....8.5.....9.6...4.', .46, { m: 31 });
    for (const [t, v] of [[169.1, .3], [170.2, .4], [170.9, .34], [171.5, .55]]) play('spark', t, 86 + floor(12 * roll()), .3, v, { pan: 1.4 * roll() - .7 });
    // The spike, then its run down the axon: every step takes 93 % of the one before, until the notes come so fast that they fuse into a tone.
    play('snap', first, 60, .3, 1); play('boom', first, 'D1', 2.4, .9); chord('strings', first, .5, 'D3 A3 F4', .74, { attack: .01, release: .3 });
    for (let t = first + .25, gap = .33, k = 0; t < second - .8; t += gap, gap *= .934, k++) {
      const m = outline(t, k % 14, 50 + 12 * (k > 28)), v = (.56 + .4 * k / 60) * (gap / .33) ** .25;
      play('arp', t, m, .12, v, { cut: 500 + 25 * k, pan: .7 * sin(k * .9) }); play('spark', t, m + 24, .2, v * .9, { pan: -.8 * sin(k * .9) });
    }
    beat('bass', 173, 177.5, .125, '8.6.8.558.5.8.65', .6, { m: 38, d: .1 }); beat('kick', 174, 177, .125, '8...5...', .62);
    pads('strings', first, second - .4, 'D3 A3 D4', ramp(first, second, .24, .56), { attack: 1, release: .15 });
    play('crackle', second - 1.2, 60, 1.2, .7, { lo: 3000, hi: 8000, attack: .4, sustain: 1, release: .05 });
    play('snap', second, 60, .3, 1); play('snap', second + .02, 60, .3, .7); play('boom', second, 'D1', 2, 1);
    chord('strings', second, 1.2, 'D3 A3 D4 F4 A4', .82, { attack: .01 });
    // The pulse has crossed the gap and runs on into the body of that cell, which speaks in its turn: the same chord, a fourth higher.
    play('snap', answer, 60, .3, 1); play('boom', answer, 'A1', 2, .95); chord('strings', answer, 1.1, 'A3 D4 F4 A4 D5', .88, { attack: .01 });
    chord('horns', answer, .9, 'D3 A3 D4', .7, { attack: .02, release: .35 });
    // Two cells, four, eight, hundreds.
    for (const [from, to, step] of [[second, 182, .25], [182, 187, .125], [187, stop, .0625]]) {
      const loud = (t, k) => build(t) * (k % 4 ? .8 : 1), cut = t => 300 + 1100 * build(t), pan = (t, k) => k % 2 ? .5 : -.5;
      figure('arp', from, to, step, '01234321', 50, loud, { d: .8 * step, cut, pan });
      for (let t = from; t < to; t += step)
        if (roll() < .75) play('spark', t, 84 + floor(20 * roll()), .2, 1.2 * build(t) * roll(), { pan: 1.9 * roll() - .95 });
    }
    beat('bass', second, stop, .25, 'X8', t => .85 * build(t), { m: t => bassNote(t, 33), d: .2 });
    roots('reese', second, stop, 33, build, { cut: 200, open: .6, attack: .03, ...dead }); roots('sub', second, stop, 26, build, dead);
    pads('horns', 182, stop, 'E3 G3 C4', ramp(182, 191, .32, .8), { attack: .2, ...dead });
    pads('strings', second, stop, 'A3 D4 F4', ramp(178, 191, .3, .64), { attack: .3, ...dead });
    pads('strings', 184, stop, 'A4 C5 F5', ramp(184, 191, .24, .64), { attack: .6, ...dead });
    pads('choir', 184, stop, 'C4 F4 A4', ramp(184, 191, .24, .66), { attack: 1, ...dead });
    beat('taiko', second, 184, .125, 'X.....8.X...8...' + '9..6..8.X...7.65' + 'X.....8.X.7.8989', .7, { m: large });
    beat('taiko', 184, 188, .125, 'X..8..X.9..87.8.' + 'X..8..X.X..89.9X', .8, { m: large });
    beat('kick', 184, 190, .5, 'X', ramp(184, 190, .55, .9)); beat('kick', 190, 191.4, .25, 'X', .84);
    beat('snare', 188, 190, .125, '5.8.6.78', .62); beat('snare', 190, 191.4, .0625, '8596', ramp(190, 191.4, .5, .9));
    play('whoosh', 184, 60, 7.45, .74, { lo: 180, hi: 9500, curve: 1.9 });
    for (const pan of [-.6, .6]) play('swarm', 186, 'A5', 5.4, .2, { to: .9, from: 45, tau: 3.4, pan, cut: 5000, fade: 60 });
  }

  // 8 ── SAND (192–216). The drop: one hit a beat, and across it the brass with the rhythm of the theme and no tune, on every edge of the
  // processor's clock while that is slow; the full machine from 200, open sky at 208.
  function chip() {
    play('boom', 192, 'D1', 2.5, .88); play('snap', 192, 60, .3, .9);
    stab(192, 1.9, 1); stab(200, 1.9, 1); stab(208, 1.9, 1);
    // The falling bass is below what a laptop can play. What growls an octave or two above it is not.
    play('reese', 192, 'D2', 7.8, 1.25, { to: 1.1, cut: 2300, open: -1.3, attack: .01 });
    play('reese', 192, 'D3', 7.8, .9, { cut: 2600, open: -1, attack: .01 });
    for (const [t, name, d] of [[192, 'D1', 2.6], [195, 'D1', .9], [196, 'Bb0', 1.9], [198, 'A0', 1.6]]) play('glide', t, name, d, .92);
    beat('kick', 192, 200, .5, 'X', .9, { breath: .5 }); beat('clap', 194, 199, .5, '.X', 1.1); beat('tick', 192, 199, .5, '8', .8, { m: 93 });
    'D3 A3 E3 F3 E3 C3 A3 C3 Bb2 F3 C3 D3 C3 A3 E3 G3'.split(' ').forEach((name, k) => {
      const t = 192 + k / 2, m = pitch(name);
      play('bass', t, bassNote(t, 26), .2, .86); play('arp', t, m + 12, .2, 1, { cut: 1300 }); play('arp', t + .125, m + 24, .1, .58, { cut: 1300, pan: .5 });
    });
    // The edges come 1.5 and 0.5 s apart. With an answer in the middle of each long gap that is the rhythm of the theme, 3 + 3 + 2.
    const { edges, from, hertz, growth } = clock, brass = edges.flatMap((t, k) => edges[k + 1] - t < 1 ? [t] : [t, t + .75]);
    for (const t of brass) stab(t, .16, ramp(194, 199, 1.02, 1.12)(t), { release: .16 });
    beat('bass', 192.5, 199, .25, '.X.X.X.9', .9, { m: t => bassNote(t, 38), d: .14 });         // something to move to between the hits
    beat('hat', 194, 200, .125, '..8...7...8...85', .74, { d: .03, pan: .2 }); beat('snare', 199, 200, .125, '5.586888', .8);
    play('whoosh', 198, 60, 1.88, .6, { lo: 240, hi: 7000 });
    // The processor's clock at the speed at which the picture runs it: single edges at first, and from 200 on faster and faster. The ticks
    // become a run, the run a tone, and the tone climbs from 20 to 20,000 Hz and out of our hearing.
    const when = rate => from + log(rate / hertz) / growth, edge = k => from + log(1 + growth * k / hertz) / growth;
    const click = (t, k) => {
      play('arp', t, outline(t, k % 8, 62), .08, min(.86, .6 + .02 * k), { cut: 700 + 90 * k, pan: k % 2 ? .6 : -.6 }); play('tick', t, 93, .3, .8);
    };
    edges.forEach(click); for (let k = 0; edge(k) < when(36); k++) click(edge(k), k);
    play('riser', when(20), 69 + 12 * log2(20 / 440), when(20000) - when(20), .94, { to: .6, rise: 12 * growth / log(2) });
    // The full machine, playing the theme.
    melody('lead', 200, 'D4', 0, .25, 1.1, { hold: .92 }); melody('lead', 200, 'D5', 0, .25, .9, { hold: .92 });
    sing('lead', 208, .25, 'Bb4:3 F5:3 C6:2 D6:6 C6:1 G5:1 A5:8', t => t < 212 ? 1.1 : .7, { hold: .95 });
    const machine = [[200, 208, 'X...X...X...X..5', '....X.......X...', '....8.......8..5'],
      [208, 212, 'X.....8...X.....', '........X.......', '........8......6']];
    for (const [from, to, kick, clap, snare] of machine) {
      beat('kick', from, to, .125, kick, 1); beat('clap', from, to, .125, clap, 1); beat('snare', from, to, .125, snare, .84);
      beat('hat', from, to, .125, '8.X.8.X.8.X.7.X5', .84, { d: .025, pan: .25 }); beat('hat', from, to, .125, '..X...X...X...X.', .84, { d: .14, pan: -.05 });
    }
    play('cymbal', 200, 60, 4, .8); play('cymbal', 208, 60, 4, .84);
    beat('tick', 202, 212, .0625, '8558558558558558', .64, { m: 98, pan: (t, k) => .8 * sin(k * 1.7) });
    beat('bass', 200, 208, .125, 'X..X..9..XX.8.X.', 1, { m: (t, k) => bassNote(t, 33) + (k % 16 > 12 ? 12 : 0), d: .12 });
    const spin = { d: .1, cut: ramp(200, 209, 600, 1900), pan: (t, k) => k % 2 ? .75 : -.75 };
    figure('arp', 200, 212, 1 / 8, '03124132'.repeat(3) + '47568576', 62, (t, k) => .56 + .12 * sin(k / 9), spin);
    roots('reese', 208, 212, 33, .95, { cut: 260, open: 1.4, attack: .02 }); roots('sub', 200, 212, 26, .8);
    pads('strings', 200, 212, 'F4 A4 E5', t => t < 208 ? .4 : .58, { attack: .05, release: .12 });
    pads('choir', 208, 212, 'D4 F4 C5', .6, { attack: .1, release: .12 }); pads('air', 200, 212, 'A4 C5 F5', .46, { attack: .1, release: .12 });
    // The last cell is written and the lights go out: one stroke, the last note of the tune by itself for half a second, then the chord again.
    play('boom', 212, 'D1', .35, .95); play('snap', 212, 60, .3, .8); pads('choir', 212.5, 214, 'D4 F4 C5', .5, { attack: .5 }); pads('air', 212.5, 214, 'A4 C5 F5', .4, { attack: .5 });
    // Straight up and away: the light drains until only the grid is left.
    const fade = t => clamp((216.5 - t) / 4.5);
    figure('arp', 212.5, 216.7, 1 / 8, '03124132', 62, t => .6 * fade(t), { ...spin, cut: t => 1100 * fade(t) + 120 });
    beat('tick', 212.5, 219, .125, '8555', t => .6 * clamp((219 - t) / 4), { m: 96, d: .1, pan: (t, k) => [-.6, -.2, .2, .6][k % 4] });
    pads('strings', 212.5, 216, 'A3 E4 F4', ramp(212, 216, .42, .12), { attack: .4, release: 1.5 });
    play('sub', 212.5, 'D1', 2.5, .66, { to: .2, release: 1 });
  }

  // The network behind the picture: every bar a forward pass and a backward pass, one note for each layer as the light goes through it.
  const network = (from, to, v, tones = '0123') => {
    for (let bar = from; bar < to; bar += 2) layers.forEach((late, k) => {
      const t = bar + late, loud = at(v, t); if (loud) play('glass', t, outline(t, +tones[k < 4 ? k : 7 - k], 86), 1, loud, { pan: k / 3.5 - 1 });
    });
  };

  // 9 ── LOOKING UP (216–240). A piano that plays as well as the network behind it can see. Every note misses its pitch, its moment and its
  // weight by an error that follows the network's training loss, as recorded from the picture: 1 before the training, 0 at the end of it. When
  // the network is given a second picture the loss leaps up, and the pianist, who nearly had the tune, is thrown off, and takes a second and a
  // half to recover, longer than the network does.
  const [[, untaught], best] = [loss[0], loss[loss.length - 1][1]], wrongness = value => clamp((value - best) / (untaught - best));
  const lost = t => {
    let k = 0; while (k + 2 < loss.length && t >= loss[k + 1][0]) k++;
    const [[t0, a], [t1, b]] = loss.slice(k, k + 2); return wrongness(mix(a, b, clamp((t - t0) / (t1 - t0))));
  };
  const wrong = t => max(...Array.from({ length: 31 }, (_, k) => lost(t - .05 * k) * (1 - k / 30)));
  const leaps = loss.slice(1).map(([t, value], k) => [t, wrongness(value) - wrongness(loss[k][1])]);
  const [surprise, shock] = leaps.reduce((most, leap) => leap[1] > most[1] ? leap : most);
  function mind() {
    const luck = dice(77), gauss = () => 1.7 * (luck() + luck() + luck() + luck() - 2);          // spread 1
    const miss = () => (luck() < .5 ? -1 : 1) * (.6 + .8 * luck());                              // the same, but never next to nothing
    const attempt = (t, m, d, v) => {
      const e = wrong(t), p = m + 4 * e * miss(), weight = clamp(v * (1 + .3 * e * gauss()), .4, .84);
      const when = max(t < surprise ? 216.1 : surprise, t + .5 * e * gauss());
      play('piano', when, round(p), d, weight, { cents: 100 * (p - round(p)), off: p - m });                  // off: by how many semitones it is wrong
    };
    const lapse = t => shock > .1 && t > surprise && t < surprise + 1.7;                         // thrown off, the pianist drops everything else
    const tune = [], phrase = (t, root, count, v) => {
      const notes = theme(1), weight = phrasing(notes);
      notes.slice(0, count).forEach(([step, length], k) => {
        const m = pitch(root) + step; if (!lapse(t)) attempt(t, m, length / 4 + .2, v * weight[k]); tune.push([t, m]); t += length / 4;
      });
    };
    phrase(216, 'D4', 5, .88); phrase(220, 'D4', 5, .66); phrase(224, 'D4', 10, .68); phrase(232, 'D4', 10, .88); phrase(232, 'D5', 10, .78);
    // The note that was next, again and again, slower and more and more carefully, until it is right.
    if (shock > .1) {
      const next = tune.filter(([from]) => from <= surprise + .12).pop()[1];
      for (let k = 0; k < 6; k++) attempt(surprise + .12 + .26 * k + .03 * k * k, next, .4, .6 - .04 * k);
    }
    const bass = [[220, 'D2 A2 E3', 4], [224, 'D2 A2 F#3', 2], [226, 'B1 F#2 D3', 2], [228, 'A1 E2 C#3', 2], [230, 'G1 D2 B2', 2],
      [232, 'F#2 D3 A3', 2], [234, 'B1 F#2 D3', 2], [236, 'A1 E2 B2', 1.5], [238, 'G1 D2 B2', 1], [239, 'A1 E2 A2', 1]];
    const soft = ramp(220, 234, .36, .52);
    for (const [t, names, d] of bass) names.split(' ').forEach((name, k) => {
      const at = t + .25 * k; if (!lapse(at)) attempt(at, pitch(name), d - .25 * k, soft(t));
    });
    play('crackle', 216, 60, 12, .4, { dust: .004, lo: 2600, hi: 5000, sustain: .25 });
    network(...LIT, t => ramp(LIT[0], LIT[0] + 6, .24, .42)(t) * clamp((LIT[1] + 1 - t) / 3));
    melody('horns', 232, 'D3', 1, .25, .62, { hold: 1.03 });
    gather('strings', max(230, shock > .1 ? surprise + 1.6 : 0), 1, 240, 'D3 G3 B3 F#4 A4', ramp(230, 240, .2, .6, 1.6), { attack: 1.6 });
    roots('strings', 232, 240, 38, ramp(232, 240, .24, .6, 1.6), { attack: 1.4 });
    gather('choir', 232, .5, 240, 'A3 D4 F#4', ramp(232, 240, .2, .6, 1.6), { attack: 1.5 });
    roots('sub', 232, 240, 26, .6, { attack: .5 });
  }

  // 10 ─ EX NIHILO (240–256). Everyone. The theme gains the ending it has been refused all along: E falls to D at 250.
  function coda() {
    // One full chord, and then everyone starts again from below and climbs to the last one.
    const END = words - 1.1, rise = t => t < 240.7 ? .92 : ramp(241, 249.5, .73, 1.07, 1.1)(t), last = (a, b) => t => t < 250 ? a * rise(t) : a - b * (t - 250);
    const tune = octave => `D:3 A:3 E+:2 F#+:6 E+:2 D+:3 C#+:3 A:2 B:3 A:3 G:2 F#:3 E:5 D:${4 * (END - 249.6)}`
      .replace(/(\+?):/g, (_, up) => `${octave + (up ? 1 : 0)}:`);
    const everyone = [['violins', 4, 1.14], ['violins', 5, 1.08], ['horns', 3, 1.04], ['horns', 4, .8], ['strings', 3, 1], ['strings', 2, .84],
      ['horns', 2, .84], ['choir', 4, .72]];
    for (const [i, octave, v] of everyone) {
      const dig = i === 'violins' ? 1.12 : 1;         // the tune ends low, in the thick of the orchestra: there the violins dig in
      const loud = t => v * (t > 249.9 ? 1.36 : t > 247.9 ? dig * rise(t) : rise(t));
      sing(i, 240, .25, tune(octave), loud, { attack: i === 'choir' ? .15 : .07, release: .45 });
    }
    sing('piano', 240, .25, tune(5), t => .84 * rise(t)); sing('glass', 240, .25, tune(6), t => .74 * rise(t));
    // While the theme walks down to D, trumpets, heard here for the first time, climb to it. Until 248 s their line lies below the violins, who
    // have the tune, and from then on only below the upper half of them; the octave above it is only a gleam.
    const climb = [[244, 'E4', 2, .84], [246, 'G4', 2, .84], [248, 'A4', 1, .71], [249, 'B4', .5, .84], [249.5, 'C#5', .5, .84], [250, 'D5', END - 250, .84]];
    for (const [t, name, d, full] of climb) for (const [up, v] of [[0, full], [12, .48 * full]])
      play('trumpets', t, pitch(name) + up, 1.02 * d, v * rise(t), { to: v * (t < 250 ? 1.08 * rise(t + d) : .8), release: .4 });
    // The organ goes with them.
    const organ = [[240, 'A3 D4 F#4', 2], [242, 'B3 D4 F#4', 2], [244, 'A3 D4 E4', .75], [244.75, 'A3 C#4 E4', 1.25], [246, 'B3 D4 G4', 2],
      [248, 'B3 E4 A4', 1], [249, 'E4 G4 B4', .5], [249.5, 'E4 G4 C#5', .5], [250, 'F#4 A4 D5', END - 250]];
    for (const [t, names, d] of organ) chord('organ', t, d + .02, names, .7 * rise(t));
    const piano = [[240, 'D2 A2 D3', 2], [242, 'B1 F#2 D3', 2], [244, 'A1 E2 E3', 2], [246, 'G1 D2 B2', 2], [248, 'E2 B2 A3', 1], [249, 'A1 E2 B2', 1]];
    for (const [t, names, d] of piano) chord('piano', t, d, names, .7, { roll: .02 });
    roots('strings', 240, END, 38, last(.72, .06), { attack: .1, release: .5 });
    pads('strings', 240, END, 'A3 D4 F#4', last(.54, .05), { attack: .1, release: .5 });
    pads('choir', 240, END, 'A3 D4 A4', last(.58, .05), { attack: .2, release: .6 });
    roots('pedal', 240, END, 26, last(.88, .06)); roots('sub', 240, END, 26, t => last(.8, .05)(t) + .5 * clamp(1 - (t - 240) / 2), { release: .6 });
    figure('harp', 240, 250, 1 / 8, ' 1 3 3 1', 62, t => .62 * rise(t), { pan: -.5 });
    figure('celesta', 240, 250, 1 / 8, '0 2 5 2 ', 74, t => .46 * rise(t), { pan: .5 });
    // Drums in four-bar periods again, then a roll on the kettledrums: A, the fifth, and home.
    const strokes = 'X.....6.8...5...' + '9..6..6.8...6.57' + 'X.....6.8.5.6...' + '9..6..7.8.6.7789' + 'X..7..8.X.8.9.9.';
    beat('taiko', 240, 250, .125, strokes, t => .96 * rise(t), { m: large });
    const answers = '5..8..6..7..5.67' + '6..8..5..8.79988' + '6.8.7.8.7878989X';
    beat('tom', 244, 250, .125, answers, ramp(244, 250, .5, .95), { m: small, pan: (t, k) => .5 * sin(k) });
    beat('timpani', 240, 248, .5, '9.6.7.6.8.6.7.87', .8, { m: t => bassNote(t, 38), d: 1 });
    beat('timpani', 248, 250, .0625, '87', ramp(248, 250, .4, 1, 1.5), { m: 'A2', d: .2 });
    stab(240, 1.6, .9); play('bell', 240, 'D5', 5, .6); chimes(240, 1.2, .5);
    play('cymbal', 248.6, 60, 1.39, .7, { back: true }); play('whoosh', 248, 60, 1.97, .5, { lo: 240, hi: 8000 });
    play('cymbal', 240, 60, 5, .96); play('cymbal', 250, 60, 5, 1);
    // Home.
    chord('piano', 250, 5.8, 'D1 D2 A2 D3 F#3 A3 D4 F#4 A4 D5', .8, { roll: .003 }); chord('glass', 250, 5, 'A5 D6 F#6 A6', .56, { roll: .04 });
    chord('timpani', 250, 3, 'D2 D3', .9); play('taiko', 250, 'D1', 2, 1); play('boom', 250, 'D1', 4, .85);
    play('gong', 250, 60, 5.5, .8); play('bell', 250, 'D5', 5.5, .6); chimes(250.1, 2.4, .5, { bars: 40 });
    // And one key, alone.
    play('piano', words, 'D7', 2.4, .74); play('glass', words, 'D7', 2.4, .5);
  }

  return { CHORDS, CANON, network, wrongness, best, acts: [web, galaxy, hole, planet, land, life, nerve, chip, mind, coda] };
};
