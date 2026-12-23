# EMERGENCE

![24 stills from the show](storyboard.jpg)

A 138-second show in eight acts in one HTML file. No libraries, and no image, audio or font files:
every pixel and every note is computed in your browser. Written by Claude Sonnet 5.6.

## Run it

Download `emergence.html`, open it in Chrome on a computer, turn sound on and click **Watch the show**.
It takes a few seconds to load while shaders compile and the soundtrack is synthesised. For a machine
that can't run it smoothly, `node tools/video.mjs` renders the same show to `emergence.mp4` (not kept
in git).

## Controls

| Key | Does |
|---|---|
| Space / M | pause / mute |
| ← → | previous / next act |
| 1–8 | jump to an act and play with it (drag, click, scroll) |
| S | replay the show |
| F | fullscreen |
| H | under the hood: frame rate, GPU time, what each act is computing |
| X | x-ray: the raw GPU buffers |
| R | start / stop recording |

## The acts

| Act | What runs |
|---|---|
| I Ignition | 1,048,576 particles: a big bang, a cosmic web, a spiral disc |
| II Gravity | 1,048,576 test particles in two colliding galaxies |
| III Spacetime | light traced through the curved space around a black hole, pixel by pixel |
| IV Worlds | a procedural planet with ray-marched atmosphere |
| V Flow | ink in a Navier–Stokes fluid |
| VI Life | 2,097,152 slime-mould agents linking 36 cities around Tokyo |
| VII Mind | a 50,307-parameter network, trained live on the GPU to remember Act III |
| VIII Finale | 1,048,576 particles spell the title |

## What is staged

The simulations are real, but this is a show, not a paper.

- Camera moves and event times are choreographed to the soundtrack.
- Act I is inspired by cosmology, not a cosmological simulation.
- Act II particles don't attract each other (restricted N-body), and the final starburst glow is drawn.
- Act III is a non-rotating (Schwarzschild) black hole.
- Act VI is an agent model, not a rail planner. The "real rail lines" are straight segments between cities,
  there so you can compare.

## Working on it

```bash
node tools/build.mjs                  # run first: src/ -> emergence.html, and dev.html (loads src/ directly)
node tools/shot.mjs <act> 2 8 --title # screenshots from headless Chrome
node tools/test-<act>.mjs             # per-act checks (test-music takes --browser)
node tools/video.mjs                  # render emergence.mp4
```

The scripts need Node, Google Chrome and ffmpeg, and have only been run on macOS.

`docs/CONTRACT.md` describes how an act plugs into the engine. [`CREDITS.md`](CREDITS.md) lists the
published code and maths the show builds on.

## How it was made

Built by Claude Sonnet 5.6 in Claude Code: parallel agents wrote the acts, separate agents audited
them, and further passes fixed the findings and checked the result.

Tested in headless Chrome and in Safari's engine (a macOS WebKit view) on an Apple M5 Pro. Not tried:
a phone, Firefox, Windows or a projector. Expect trouble on a phone: it holds about 1.2 GB of GPU textures,
and touch only works on the two start buttons.
