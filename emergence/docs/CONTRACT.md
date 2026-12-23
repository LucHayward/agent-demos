# EMERGENCE: build contract

A single self-contained HTML file: a 138 s show in eight acts, from nothing to a learning mind, with an
original synthesised soundtrack. Everything is computed live from code. It has to be both stunning to
watch and solid when someone reads the source.

**The bar:** the best of the demoscene crossed with first-rate scientific visualisation. Deep, rich,
composed, cinematic. Real physics/maths, not a lookalike. If a frame looks like a tech-demo toy (flat
colours, uniform noise, clipped white blobs, empty black), it is not done.

## Running order (seconds; `EM.ACTS` in src/core/util.js)

| # | id | start | length | what happens | rule shown on the title card |
|---|----|------:|-------:|--------------|------------------------------|
| 1 | ignition | 0 | 16 | a point of light; **bang at local t = 2.0 s**; a million+ particles, curl-noise turbulence | curl noise |
| 2 | gravity | 16 | 16 | two galaxies collide, tidal tails | Newtonian gravity |
| 3 | spacetime | 32 | 18 | ray-traced black hole with accretion disk | photon geodesics |
| 4 | worlds | 50 | 16 | a planet; **sunrise over the limb peaks at local t = 8 s** | Rayleigh scattering |
| 5 | flow | 66 | 16 | GPU fluid; the drums enter here | Navier–Stokes |
| 6 | life | 82 | 16 | slime-mould agents grow living networks | Physarum sensing rule |
| 7 | mind | 98 | 20 | a neural net trains live on the GPU to remember Act III's black hole | gradient descent |
| 8 | finale | 118 | 20 | particles spell **EMERGENCE** (formed by t = 6 s), then the stats (t = 12 s), collapse to a point (t = 18 s) | |

## Rules

- Each act lives in one file, `src/scenes/<id>.js` (music: `src/audio/music.js`), with its checks in
  `tools/test-<id>.mjs`.
- Classic script, wrapped in an IIFE. No imports, modules, libraries, network, images or other assets.
- **Deterministic:** no `Math.random`, `Date.now`, `performance.now` in scenes. Randomness comes from
  `env.rng(salt)` or GLSL hashes; time comes from `ctx.t`. The video export re-runs the show frame by
  frame and must match the live one.
- Don't use GL timer queries (the engine owns them). If you call `G.gl` directly, restore the state you changed.
- Keep the code readable. Short comments explaining the non-obvious, no essays.

## Scene API

See `docs/example-scene.js` for a working example and `src/core/engine.js` for the source of truth.

```js
EM.scene({
  id: 'spacetime',
  title: 'Spacetime',                 // shown uppercase on the title card
  tagline: 'One short plain sentence.',
  math: '\\ddot{\\mathbf{x}} = -\\frac{3}{2}h^2\\frac{\\mathbf{x}}{r^5}',   // TeX subset, one line
  facts: ['Short, literally true statements about your implementation'],     // HUD (H key), max 6, ≤ 60 chars each
  controls: 'drag to orbit',          // what the mouse does (not shown on screen yet)
  post: { bloom: 0.6, bloomThreshold: 0, exposure: 1, vignette: 0.3, grain: 0.035, aberration: 0.0015, tonemap: 'aces' | 'none' },
  card: undefined,      // false = no title card (finale may want this)
  cardOut: undefined,   // seconds at which the title card starts fading (default 6.2)
  progress: undefined,  // false = hide the progress bar
  sandboxCard: undefined, // false = no title card in sandbox mode
  fixedAspect: undefined, // true = recreated on act entry if the window changed shape a lot
  create(G, env) {      // compile + allocate + set the initial state; then return the instance
    return {
      update(ctx) {},        // exactly one fixed step of ctx.dt = 1/60 s
      render(dst, ctx) {},   // draw linear HDR into dst (RGBA16F, already cleared to black)
      reset() {},            // back to the initial state (needed for replay and seeking)
      resize(w, h) {},       // render size changed; keep simulation state
      post(ctx) { return {}; },  // per-frame overrides of `post`
      debug() { return [{ label: 'velocity (rg32f)', tex: target, mode: 'vec', scale: 1 }]; },  // X key, up to 4
      stats() { return [`iteration ${n}`]; },  // live HUD lines
      dispose() {},          // free GPU objects (used by snapshot)
    };
  },
});
```

`ctx` = `{ t (local s), T (show s), dt, frame, duration, mode: 'show' | 'sandbox', audio, input }`
- `audio`: `kick`, `snare`, `hat` (0..1 envelopes), `beat`, `beatPhase`, `bar`, `energy` (0..1 loudness).
  Use it to make visuals breathe with the music, subtly. Visuals must still look right if all are 0.
- `input`: `x, y` (0..1, **y up**), `dx, dy`, `down`, `pressed`/`released` (one step), `wheel`, `active`
  (the user has touched the scene). Interaction should work in both modes; in show mode with no input
  your own choreography runs.
- In `sandbox` mode `t` grows without bound: stay interesting forever (loop or keep evolving), no dead ends.
- `debug` modes: `rgb`, `r`, `signed`, `vec` (direction as hue), `abs`.

`env` = `{ width, height, rng(salt) -> () => [0,1), snapshot(sceneId, t, w, h) -> RGBA8 target }`.

## Toolkit `G`

- `G.program(fragmentSrc, {name, vertex})`: GLSL ES 3.00 **without** the `#version` line. Without
  `vertex` it is a fullscreen pass with `in vec2 vUv`. Uniforms are set by name; textures/targets can be
  passed directly. `#include <common|hash|noise|color>` (see `src/core/glsl.js`).
- `G.target(w, h, {format, filter, wrap, count, depth})`, `G.pingpong(w, h, opts)` (`.read`, `.write`,
  `.swap()`), `G.texture(w, h, {format, data, ...})`, `G.canvasTexture(canvas)` (`.upload(canvas)`).
  Formats: `rgba8 r8 rgba16f rg16f r16f rgba32f rg32f r32f`. New float targets are zero-filled.
- `G.quad(prog, uniforms, dst, {blend: 'none'|'add'|'alpha'|'premult'|'max', clear})`,
  `G.points(prog, count, uniforms, dst, opts)` (no attributes, use `gl_VertexID` + `texelFetch`),
  `G.draw(prog, uniforms, dst, {mode, count, instances, ...})`, `G.clear(dst)`, `G.copy(a, b)`,
  `G.read(target)` (slow; tests only), `G.gl` for anything else.
- `EM.util`: `clamp lerp smoothstep ease{inOut,out,in,outExpo,sine} mulberry32 v3 m4`.
- TeX subset: `\frac \sqrt \mathbf \mathrm \text \dot \ddot \hat \vec \bar \tilde \sum \int`, `^ _ {}`,
  greek names, `\nabla \partial \cdot \times \leftarrow \to \propto \approx \infty \max \arg \, \; \quad`.

## Composition and performance

- The title card covers the **lower-left** region (roughly left 55%, bottom 38%) from t = 0.35 s to 7.2 s.
  Compose so the hero of the frame reads well during that window (centre or upper-right).
- Each act dissolves in over the previous act's last frame during its first 1.2 s (bright parts of the old
  frame linger longest): have something worth seeing from frame one.
- Render size varies (1280×720 up to 2560×1440; `snapshot` may be square). Handle any aspect. Scale
  point sizes by `dst.h / 1080`.
- Budget at 1920×1080 on an Apple M5 Pro: **≤ 10 ms GPU per frame** for update + render. `create()` ≤ 1.5 s.
  Seeking through a whole act (≈ 1000 steps) should take well under 60 s.

## Testing

```bash
node tools/build.mjs                                              # first: writes dev.html, which shot.mjs loads
node tools/shot.mjs <id> 1 4 8 12 15 --w=1600 --h=900            # PNGs + contact sheet in shots/<id>/
node tools/shot.mjs <id> 4 --title --hud --xray                   # overlays
node tools/shot.mjs <id> 30 --sandbox --drag=0.3,0.5,0.7,0.6,27,29   # interaction
node tools/shot.mjs <id> 8 --perf --w=1920 --h=1080               # ms/frame (includes a GPU sync)
```

- **Look at the PNGs.** A clean console does not mean the frame looks good.
- The command prints shader/JS errors and exits non-zero on them. Leave it clean.
- Check motion with closely spaced times (e.g. `6 6.1 6.2`) so nothing flickers or jumps.
- Perf numbers are noisy if anything else is using the GPU, so measure more than once.
- The scripts need Google Chrome (set `CHROME` if it is not in the usual macOS place). Contact sheets
  need ffmpeg. If Chrome cannot start inside a container or another sandbox, set `CHROME_NO_SANDBOX=1`.
