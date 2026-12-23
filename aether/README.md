# AETHER

![A spiral galaxy made of particles](preview.jpg)

A WebGL2 particle demo. Particles are simulated on the GPU and morph between seven forms: spiral galaxy, torus knot, Lorenz attractor, double helix, luminous orb, your own text and a black hole. Plain JavaScript and GLSL, no libraries.

## Run it

Open `AETHER.html` (one self-contained file) or `index.html` (loads `css/` and `js/`). No install, build or network. It needs WebGL2 with `EXT_color_buffer_float`.

`AETHER.html` is the source inlined into one file. The script that made it isn't included, so keep the two in step by hand.

## Controls

| Input | Action |
|---|---|
| Drag / wheel | orbit / zoom |
| Click | shockwave |
| Space or → / ← | next / previous form |
| 1–7 | jump to a form |
| C | change colours |
| T | type your own text, up to 24 characters (Enter applies, Esc cancels) |
| Q | particle count: 65,536 / 262,144 / 1,048,576 |
| B | Crisp Mode: native resolution, no bloom |
| H / F | hide the interface / fullscreen |
| P | save a PNG |

Sources for borrowed code are in [CREDITS.md](CREDITS.md).
