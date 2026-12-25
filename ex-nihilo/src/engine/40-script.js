/* ─────────────────────────────────────────────────────────────────────────────
   SCRIPT — the words, and how large each picture is. Times are seconds from the start of the act.
     lines   [from, to, text, height in the picture from the top, 0.82 if 0 or left out, what stands for a # in the text, asked of the act,
             and the text to use instead when that is nothing]
     number  [from, to, sentence, where its # is found in what the act says about itself, or how it follows from the time, does it count]:
             one true number in large type, once in each act. It is held while it is read, unless it counts
     bar     which of its other numbers stand in the lower bar, if not the first three
     bright  the picture is bright behind the words, so their shadow is deeper
     size    [second, log₁₀ of the picture's width in metres at the distance the camera looks at], measured in the running scenes
   In Explore each act has a label: what it is, what of it is computed, and what is drawn, that is chosen, exaggerated or cut short.
   ───────────────────────────────────────────────────────────────────────────── */
E.SCRIPT = {
  web:    { n: 1, name: 'Gravity',     size: [[5, 24.51], [8, 24.59], [12, 24.55], [16, 24.44], [20, 24.24], [23, 24.05], [26, 23.79], [28, 23.46], [29, 23.17], [30, 22.42], [31, 21.81]], lines: [[8, 13, 'In the beginning there was almost nothing.'], [16.5, 21.5, 'And there was gravity.']],
            number: [22.6, 26.2, '# particles, falling under their own gravity.', /([\d,]+) particles/], bright: true,
            what: 'A piece of the young universe, almost perfectly even. Gravity draws its faint ripples into threads, and the threads into knots.',
            computed: 'The pull of all particles on one another, ten times a second. Their first ripples are as strong as those measured in the sky.',
            drawn: 'The glow. Its colours are chosen, threads of light follow the filaments, and what each galaxy looks like is drawn by lot. The fire at the start has far too much contrast.' },
  galaxy: { n: 2, name: 'Light',       size: [[0, 20.16], [1, 20.59], [2, 20.91], [4, 21.2], [6, 21.28], [8, 21.07], [10, 21.23], [12, 21.48], [14, 21.51], [16, 21.17], [17, 20.94], [18, 21.03], [20, 21.1], [21, 20.86], [22, 20.26], [23, 19.48], [24, 18.65]], lines: [[3, 8, 'Gravity lit the stars, and gathered them into islands.']],
            number: [11.6, 15.2, '# stars, each on its own orbit.', /([\d,]+) stars/],
            what: 'Two spiral galaxies fall together, pass, and fall back until they are one. The tide between them throws stars out in long tails.',
            computed: 'The orbit of every star and gas cloud in the pull of both galaxies, and new stars where the gas piles up.',
            drawn: 'The finest dust, the patches in the gas and in the blue light, the stars that streak past in the dive, and the sky. Shortcuts: the stars do not pull on one another, and a few waves of extra gravity stand in for the churning of the merger.' },
  hole:   { n: 3, name: 'The hole',    size: [[0, 13.11], [7, 11.57], [15, 11.63], [23, 11.24], [31, 11.37]],
            lines: [[5, 10.5, 'And in some places, light could not leave.'], [27.6, 31.2, 'This light\nwent round the hole\nto reach you.', 0.477]],
            number: [11.5, 15.2, '# billion steps of bent light, every second.', /([\d.]+) billion steps/],
            what: 'Gas circles a black hole as heavy as four million suns. Light bends so strongly there that the far side of the disc shows above and below it.',
            computed: 'The path of the light in every pixel through the curved space round a spinning mass, and how the speed of the gas brightens or dims it.',
            drawn: 'The clumps in the gas are a random pattern. Its temperature is chosen for the colour: real gas this close in is far hotter. At the end of the act the film switches the disc off, to show its echoes.' },
  planet: { n: 4, name: 'A world',     size: [[0, 7.67], [4, 6.72], [8, 6.28], [11, 6.18], [18, 6.19], [20, 5.49], [21.5, 4.79], [22.4, 3.48]], lines: [[2.6, 7, 'Around one ordinary star, a world.']],
            number: [7.5, 11.6, '# days of weather, computed while the page was loading.', /day (\d+)/], bar: /altitude|winds/, bright: true,
            what: 'Warm at the equator, cold at the poles, and turning: a planet needs no more than that to have weather. This one has seas and rivers too.',
            computed: 'The winds, the storm clouds along their fronts, and the colours that sunlight takes on its way through the air.',
            drawn: 'Small clouds follow a recipe, and the hurricanes are added. The blue haze is thinned, and the aurora is thousands of times too bright.' },
  land:   { n: 5, name: 'Rain',        size: [[0, 4.5], [4, 4.47], [8, 4.37], [12, 4.27], [14, 4.22], [16, 4.09], [18, 4.01], [20, 4.07], [21, 4.26], [24, 4.32], [26, 4.23], [28, 4.21], [29, 4.13], [30, 2.05], [30.5, 0.57], [31, 0.05], [32, -2.91]],
            lines: [[3, 12, 'Rain fell on it for # years.', 0, land => land.years < 995e3 ? (1e4 * Math.round(land.years / 1e4)).toLocaleString('en') : 'a million']],
            number: [12.3, 16.6, '# points of rock, worn down by rivers and landslides.', /([\d,]+ × [\d,]+) points/], bar: /peak|km of/, bright: true,
            what: 'The ground rises, and rain carries it away again. Where more water runs down a steeper bed it cuts faster, and slopes that get too steep slide. Those two rules make the valleys and the ridges.',
            computed: '1.28 million years of rain and rivers on 262,144 points, and the present day once more on a finer mesh.',
            drawn: 'Where the land rises and where the lake lies was set by hand. The finest furrows, small pools and braided streams are drawn. Trees are added, in the film ice ages and lightning too.' },
  life:   { n: 6, name: 'Copies',      size: [[0, -2.91], [2, -3.12], [4, -3.24], [16, -3.2], [20, -3.29], [22, -3.55], [24, -4.01]], lines: [[0.8, 5.7, 'Long before the forests, something in the water had begun to copy itself.'], [20.6, 23.6, 'No one had told it how.']],
            number: [7, 10.5, 'Two chemicals, on a grid of # points.', /(\d+³) grid/], bar: /cells|steps/,
            what: 'Two substances share the water: one is food, and the other eats it to make more of itself. A drop of the second grows until it pinches in two.',
            computed: 'How both of them spread and react, all through the water. Nothing in the rule says how to divide.',
            drawn: 'The glow, the yolk, the jelly, and how far out each membrane lies. A clock says when to divide, in the film in time with the music. At the end of the act the film changes the rates, so that the cells run together into tubes.' },
  nerve:  { n: 7, name: 'Signals',     size: [[0, -3.95], [2.5, -4], [3.7, -4.03], [4, -3.96], [4.45, -3.75], [5.05, -3.93], [5.4, -3.8], [5.8, -3.71], [7.2, -3.81], [8.2, -3.91], [8.75, -4.3], [9.2, -4.83], [9.7, -4.95], [10.25, -4.95], [10.45, -4.79], [10.66, -4.42], [10.86, -4.06], [11.08, -3.84], [12.6, -3.6], [14, -3.22], [16, -2.97], [18, -2.84], [20.4, -2.82], [21.4, -3.02], [22.2, -3.5], [24, -3.72]],
            lines: [[2.5, 7.5, 'The copies learned to talk to each other.']],
            number: [19.5, 23, '# neurons have fired, all from one push.', /(\d+) of \d+ cells have fired/, true], bar: /neurons|fired|push/, bright: true,
            what: 'Every branch is a living cable. Where its voltage jumps, the jump runs on to the end, and there chemistry hands it to the next cell.',
            computed: 'The voltage along every branch, by Hodgkin and Huxley’s equations of 1952, and when each vesicle opens.',
            drawn: 'Branches are seven times too thick, the synapse is four times too big and its gap 25 times too wide. Colours are chosen, and time runs hundreds of times slower.' },
  chip:   { n: 8, name: 'Sand',        size: [[0, -5.89], [2, -5.79], [3, -5.65], [4, -5.23], [5, -4.94], [8, -4.82], [10, -4.97], [12, -5.07], [14, -4.88], [16, -4.91], [17, -4.52], [18, -4.18], [20.3, -4.19], [21, -4.49], [21.8, -4.63], [22.5, -5.03], [24, -5.06]],
            lines: [[4, 9.5, 'And then they taught sand to think.'], [20, 22.3, 'This was its first thought.', 0.91]],
            number: [16, 19.95, '# NAND gates. A complete computer, and it is running.', /([\d,]+) NAND gates/], bright: true,
            what: 'A complete 16-bit computer built from NAND gates, which answer 0 only when both inputs are 1, and flip-flops, which remember. It draws the Mandelbrot set. A click on any gate breaks it.',
            computed: 'Every gate. They were placed and wired while the page was loading, and what lights a wire is the signal it carries.',
            drawn: 'The metal, the lamps and the gold wires at the rim. The memories are blocks, not gates. Above 50 kHz, which the film never reaches, an emulator runs ahead and the gates check it.' },
  mind:   { n: 9, name: 'Looking up',  size: null, lines: [[1.2, 6, 'And the sand looked up,'], [8, 11, 'said hello,'], [14.4, 18.2, 'and drew what it saw.']],
            number: [19.6, 23, '# seconds ago, this network knew nothing.', t => Math.ceil(t - 2.5)], bar: /neurons|parameters|loss/,
            what: 'A neural network learns to draw a picture. It is told a place and answers with a colour, is told how wrong it was, and changes a little.',
            computed: 'Every weight, and every step of its learning. Each pane of glass is one neuron and shows its answer for the whole picture.',
            drawn: 'The hall, the black water, and the light that runs along the threads. The gold in the picture marks what is still wrong.' },
  coda:   { n: 1, name: 'Ex nihilo',   size: [[0, 24.52], [2, 24.34], [3, 24.26], [4, 24.23], [5, 24.29], [6, 24.42], [7, 24.54], [8, 24.64], [9, 24.72], [10, 24.7], [11, 24.53], [12, 24.24], [13, 23.92]],
            lines: [[1.4, 4.9, '# pictures, each one computed while you watched.', 0, () => E.ui?.shown.toLocaleString('en'), 'Every picture in this film was computed.'], [5.1, 7.6, 'By one web page.'], [8, 11.3, 'No images. No recordings. No libraries. No server.']] },
};
// The whole powers of ten that an act goes through, first to last.
for (const s of Object.values(E.SCRIPT)) {
  const whole = s.size?.map(([, x]) => Math.round(x)), down = whole && s.size[0][1] > s.size.at(-1)[1];
  s.scale = whole && [Math[down ? 'max' : 'min'](...whole), Math[down ? 'min' : 'max'](...whole)];
}

/* The inside of the cloud in which act 4 ends and act 5 begins, in linear light. */
E.MIST = [0.135, 0.147, 0.168];
/* k seconds after we flew in: how far we have come, m, and a stroke of lightning (see E.glsl.lightning) that fades in half a second. */
E.inCloud = k => {
  const way = k => 250 * k + 385 * (1 - Math.exp(-k / 0.7)), late = E.CUES.strike - E.CUES.cloud[0], x = k - late, lit = x >= 0 && x < 0.5;
  const glow = 0.8 * Math.exp(-x / 0.06) + 0.35 * Math.exp(-x / 0.16) * (1 - 2 * x);
  return { uWay: way(k), uBolt: lit ? [Math.exp(-((x / 0.05) ** 2)), glow, Math.max(250 + way(late) - way(k), 20)] : [0, 0, 0] };
};

/* Moments the picture and the music share, in film seconds. The acts decide and the score follows: each was measured in the running scene,
   and tools/audio.mjs checks the notes against this list. When an act changes, measure again. */
E.CUES = {
  bang: 2,
  passes: [40, 49.01, 51.41, 52.4, 52.89, 53.18, 53.42, 53.65, 53.93],         // the two galaxies' nuclei closest together, on act 2's own orbit
  dark: [81.3, 83.4],                                                          // the last gas falls into the hole; the light of the disc is gone
  sunrise: 90,
  cloud: [110.4, 112.2], strike: 111.12, rainbow: 113.5, splash: 142.5,        // the camera goes in and comes out; lightning, 250 m away; the bow; the lake closes over it
  divisions: [148, 151.25, 154, 156.75, 159.25, 161.5],                        // the embryo: 1 → 2 → 4 → …, the threads between the cells thinnest
  spikes: [172, 178, 179],                                                     // the first cell fires; the pulse crosses to the second; that one fires
  // The processor of act 8: each of its first edges, and then, from 200, two a second, and e^2.492 times as many with every second that passes.
  // From there on the picture runs a tenth of a second ahead, which is what the light needs to fill the multiplier: it does so on the beat.
  clock: { edges: [194, 195.5, 196, 197.5, 198], from: 200, hertz: 2, growth: 2.492 },
  layers: [.081, .351, .622, .892, 1.108, 1.378, 1.649, 1.919],                // in each bar of act 9, light crosses the network's four layers and comes back
  // How wrong the network of act 9 is while it learns: [second, mean squared error of its picture], measured in the running film at quality 2.
  // It trains from 218.5 to 236.5 s, and at 229 s it is given another picture to learn.
  loss: [[216, .0955], [218.5, .0955], [219, .07796], [219.5, .05451], [220, .04606], [220.5, .04209], [221, .03957], [221.5, .03714],
    [222, .03481], [222.5, .03266], [223, .03062], [223.5, .02875], [224, .02696], [224.5, .02526], [225, .02288], [225.5, .01877],
    [226, .0137], [226.5, .009645], [227, .007153], [227.5, .005903], [228, .005244], [228.9, .00465], [229, .09711], [229.2, .0793],
    [229.4, .05032], [229.6, .03351], [229.8, .02401], [229.9, .01886], [230, .0118], [230.1, .007], [230.2, .00561], [230.3, .00547],
    [230.4, .00511], [230.6, .00353], [230.8, .00223], [231, .00167], [231.5, .00119], [232, .00105], [233, .00084], [234, .00078],
    [235, .00075], [236, .00073], [237.9, .00072]],
  words: 253.5,                                                                // the web has turned back into the words it came from
};
