// Act VIII: Finale. 2^20 particles stream in from everywhere (the bang, rewound), spin up into a galaxy and pour out
// of it in ribbons into the word EMERGENCE, where they keep running along the strokes. Then the closing lines, then
// everything falls back into the single point that opens the show.
// The choreography is a closed-form function of time evaluated in a shader, so seeking and replay are exact; only the
// pointer's disturbance is simulated (a damped spring per particle).
(() => {
  'use strict';
  const EM = window.EM;
  const { clamp, smoothstep, mulberry32 } = EM.util;

  const PW = 1024, PH = 1024, COUNT = PW * PH;
  const WORD_END = Math.round(COUNT * 0.66), SUB_END = Math.round(COUNT * 0.84);   // word | subline | dust
  const BATCH = 1 << 19, STREAK_EVERY = 8;
  const RUNNER_EVERY = 16;             // word particles that trail light along their stroke
  const CYCLE = 20;                    // s, one pass of the choreography
  const HOLD = 17.25;                  // where a played-with sandbox pauses: before the glass and type leave
  const SPACING = 3, FIRST = 1.3;      // canvas px between stroke loops (and their points), depth of the outermost
  const SANS = 'system-ui, -apple-system, "SF Pro Display", "Segoe UI", Helvetica, Arial, sans-serif';
  const WORD = 'EMERGENCE';
  const SUBLINE = 'every pixel · every note · computed here.';

  // ---------------------------------------------------------------- text on the CPU

  // Rasterise one line of text at high resolution; returns its coverage and the bounds of the ink.
  function raster(text, weight, size, tracking, pad) {
    const canvas = document.createElement('canvas');
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const setup = () => { g.font = `${weight} ${size}px ${SANS}`; g.letterSpacing = `${tracking * size}px`; };
    setup();
    const w = Math.ceil(g.measureText(text).width) + 2 * pad, h = Math.ceil(size * 1.25) + 2 * pad;
    canvas.width = w;
    canvas.height = h;
    setup();
    g.fillStyle = '#fff';
    g.textBaseline = 'alphabetic';
    g.fillText(text, pad, pad + size * 0.95);
    const rgba = g.getImageData(0, 0, w, h).data;
    const alpha = new Float32Array(w * h);
    let x0 = w, x1 = 0, y0 = h, y1 = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const a = rgba[(y * w + x) * 4 + 3] / 255;
        alpha[y * w + x] = a;
        if (a > 0.5) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); y0 = Math.min(y0, y); y1 = Math.max(y1, y + 1); }
      }
    }
    return { w, h, alpha, inkW: x1 - x0, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
  }

  // Squared Euclidean distance transform (Felzenszwalb & Huttenlocher), one dimension.
  function edt1d(f, n, out, v, z) {
    let k = 0;
    v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - f[v[k]] - v[k] * v[k]) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = (f[q] + q * q - f[v[k]] - v[k] * v[k]) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    for (let q = 0, j = 0; q < n; q++) {
      while (z[j + 1] < q) j++;
      out[q] = (q - v[j]) * (q - v[j]) + f[v[j]];
    }
  }
  function edt(grid, w, h) {
    const n = Math.max(w, h), f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
      edt1d(f, h, d, v, z);
      for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
    }
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
      edt1d(f, w, d, v, z);
      for (let x = 0; x < w; x++) grid[y * w + x] = d[x];
    }
    return grid;
  }
  // Signed distance in pixels (negative inside), sub-pixel from antialiasing as in Mapbox TinySDF (BSD-2, CREDITS.md).
  function signedDistance({ alpha, w, h }) {
    const outer = new Float64Array(w * h), inner = new Float64Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const a = alpha[i];
      outer[i] = a === 1 ? 0 : a === 0 ? 1e20 : Math.max(0, 0.5 - a) ** 2;
      inner[i] = a === 1 ? 1e20 : a === 0 ? 0 : Math.max(0, a - 0.5) ** 2;
    }
    edt(outer, w, h);
    edt(inner, w, h);
    return Float32Array.from(outer, (d, i) => Math.sqrt(d) - Math.sqrt(inner[i]));
  }

  // Iso-lines of the distance field inside the glyphs (marching squares), chained into closed loops and resampled at
  // equal arc length. Particles ride these loops, which is what makes them stream along the strokes. Each point is a
  // position in ink widths (y up) and an outward normal whose length says how much that loop may boil.
  // Cases list [from, to] cell edges (0 top, 1 right, 2 bottom, 3 left) with the inside on the right of travel.
  const CASES = [[], [[0, 3]], [[1, 0]], [[1, 3]], [[2, 1]], null, [[2, 0]], [[2, 3]], [[3, 2]], [[0, 2]], null, [[1, 2]],
    [[3, 1]], [[0, 1]], [[3, 0]], []];
  function strokeLoops(field, { w, h, cx, cy, inkW }) {
    const levels = [];                                    // per depth: entry edge -> segment
    for (let y = 0; y < h - 1; y++) {
      for (let x = 0; x < w - 1; x++) {
        const i = y * w + x, d0 = field[i], d1 = field[i + 1], d2 = field[i + w + 1], d3 = field[i + w];
        const deepest = -Math.min(d0, d1, d2, d3);
        for (let n = Math.max(0, Math.ceil((-Math.max(d0, d1, d2, d3) - FIRST) / SPACING)); FIRST + n * SPACING < deepest; n++) {
          const a = d0 + FIRST + n * SPACING, b = d1 + FIRST + n * SPACING;              // negative: inside this loop
          const c = d2 + FIRST + n * SPACING, d = d3 + FIRST + n * SPACING;
          const bits = (a < 0 ? 1 : 0) | (b < 0 ? 2 : 0) | (c < 0 ? 4 : 0) | (d < 0 ? 8 : 0);
          let cuts = CASES[bits];
          if (!cuts) {                                                                  // saddle: ask the centre
            const joined = a + b + c + d < 0;
            cuts = bits === 5 ? (joined ? [[0, 1], [2, 3]] : [[0, 3], [2, 1]]) : joined ? [[3, 0], [1, 2]] : [[1, 0], [3, 2]];
          }
          const edge = [2 * i, 2 * (i + 1) + 1, 2 * (i + w), 2 * i + 1];
          for (const [from, to] of cuts) {
            const px = from === 0 ? x + a / (a - b) : from === 2 ? x + d / (d - c) : from === 1 ? x + 1 : x;
            const py = from === 1 ? y + b / (b - c) : from === 3 ? y + a / (a - d) : from === 2 ? y + 1 : y;
            (levels[n] ||= new Map()).set(edge[from], { to: edge[to], x: px, y: py });
          }
        }
      }
    }
    const points = [], loops = [];
    levels.forEach((segments, level) => {
      for (const start of segments.keys()) {
        const line = [];
        for (let at = start, seg; (seg = segments.get(at)); at = seg.to) { line.push(seg); segments.delete(at); }
        const arc = [0];
        line.forEach((a, k) => { const b = line[(k + 1) % line.length]; arc.push(arc[k] + Math.hypot(b.x - a.x, b.y - a.y)); });
        const length = arc[line.length];
        if (length < 8 * SPACING) continue;
        const count = Math.round(length / SPACING), even = [];
        for (let k = 0, j = 0; k < count; k++) {
          const s = (k * length) / count;
          while (arc[j + 1] < s) j++;
          const a = line[j], b = line[(j + 1) % line.length], f = (s - arc[j]) / (arc[j + 1] - arc[j] || 1);
          even.push([a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f]);
        }
        loops.push({ first: points.length / 4, count, level });
        const boil = level === 0 ? 1 : level === 1 ? 0.5 : 0.1;
        even.forEach(([x, y], k) => {
          const a = even[(k + count - 2) % count], b = even[(k + 2) % count];
          const tx = b[0] - a[0], ty = b[1] - a[1], scale = boil / (Math.hypot(tx, ty) || 1);
          points.push((x + 0.5 - cx) / inkW, (cy - y - 0.5) / inkW, ty * scale, tx * scale);
        });
      }
    });
    return { points, loops };
  }

  // Evenly spread sample points inside the glyphs (golden-ratio stratification), in units of the ink width, y up.
  function sampler(r, rng) {
    const inside = [];
    for (let i = 0; i < r.w * r.h; i++) if (r.alpha[i] > 0.5) inside.push(i);
    return (n) => {
      const k = Math.floor(((n * 0.6180339887498949) % 1) * inside.length);
      const i = inside[k], x = i % r.w, y = Math.floor(i / r.w);
      return { i, u: (x + rng() - r.cx) / r.inkW, v: (r.cy - y - rng() + 1) / r.inkW };
    };
  }

  // ---------------------------------------------------------------- shaders

  const WORD_COLOR = `
vec3 wordColor(float u) {     // u in [-0.5, 0.5]: gold -> white-hot -> ice, the temperature ramp of Act I
  return u < 0.0 ? mix(vec3(1.0, 0.45, 0.09), vec3(1.0, 0.86, 0.68), smoothstep(-0.55, 0.02, u))
                 : mix(vec3(1.0, 0.86, 0.68), vec3(0.2, 0.5, 1.0), smoothstep(-0.02, 0.55, u));
}`;

  // A particle's place on its stroke loop, shared by the choreography and the trails.
  const PATHS = `
uniform sampler2D uFlow, uPaths;     // per particle: first point, ±length, start, offset across; per point: xy, normal
uniform float uT;                     // flow time, s (keeps running while the sandbox holds the choreography)
float speedOf(float rnd) { float r2 = rnd * rnd; return 11.0 + 20.0 * rnd + 34.0 * r2 * r2 * r2; }   // loop points per second, a few sprint
float arcOf(vec4 f, float rnd) { return f.z + sign(f.y) * speedOf(rnd) * uT; }
vec4 pathAt(vec4 f, float s) {
  // wrap by hand: a GPU's mod(n, n) can give n, which would read the next loop's first point
  float n = abs(f.y), w = clamp(s - n * floor(s / n), 0.0, n), i = min(floor(w), n - 1.0);
  int a = int(f.x + i), b = int(f.x + (i + 1.5 > n ? 0.0 : i + 1.0));
  return mix(texelFetch(uPaths, ivec2(a & 511, a >> 9), 0), texelFetch(uPaths, ivec2(b & 511, b >> 9), 0), w - i);
}`;

  // Two bands of light that sweep across the word: as the glass sets, and again during the credits.
  const GLINT = `
float glint(vec2 p, float wordY, float c) {
  float sweep = p.x - (p.y - wordY) * 0.55;
  float a = sweep - mix(-2.3, 2.3, (c - 6.4) / 0.9), b = sweep - mix(-2.3, 2.3, (c - 15.6) / 1.1);
  return exp(-a * a / 0.004) + 0.6 * exp(-b * b / 0.004);
}`;

  const UPDATE = `
layout(location = 0) out vec4 oPos;   // world position (y in [-1, 1] fills the screen), w brightness
layout(location = 1) out vec4 oOff;   // pointer displacement (xy) and its velocity (zw)
uniform sampler2D uTargets, uOff;
uniform float uC, uDt, uBurst, uAspect;
uniform int uWidth;
uniform ivec2 uSplit;                 // first subline particle, first dust particle
uniform vec3 uWord, uSub;             // centre (xy) and ink width
uniform vec3 uPointer;                // x, y, strength
uniform vec2 uPointerVel;
#include <common>
#include <noise>
${PATHS}

float ease(float x) { x = saturate(x); return x * x * x * (x * (x * 6.0 - 15.0) + 10.0); }

// a two-armed spiral disc with ragged, clumpy arms, tilted like the galaxy of Act I
vec3 galaxy(vec3 h, vec3 j, float c, out float knot) {
  float r = 0.025 + 0.78 * pow(h.x, 1.5) + (j.x - 0.5) * 0.06 * h.x;
  float side = step(0.5, h.y), spread = h.z - 0.5;
  float shape = side * PI - 2.8 * log(r + 0.06) + spread * abs(spread) * 7.5 + (j.y - 0.5) * 0.45 + 0.2 * sin(r * 19.0 + side * 2.3);
  knot = vnoise(vec2(r * 26.0 + side * 17.0, spread * 14.0));
  float th = shape + c * (0.55 + 0.34 / (r + 0.16));
  vec2 d = vec2(cos(th), sin(th)) * r;
  return vec3(rot2(0.22) * vec2(d.x * 1.38, d.y * 0.58), d.y * 0.7 + (j.z - 0.5) * 0.07);
}

void main() {
  ivec2 tc = ivec2(gl_FragCoord.xy);
  int id = tc.y * uWidth + tc.x;
  vec4 tg = texelFetch(uTargets, tc, 0), f = texelFetch(uFlow, tc, 0);
  vec3 h = vec3(pcg3d(uvec3(id, 17, 5))) / 4294967295.0;
  vec3 k = vec3(pcg3d(uvec3(id, 41, 9))) / 4294967295.0;
  float c = uC, bright = 1.0;

  // from everywhere (or, on later passes, bursting out of the point everything fell into) ...
  vec3 m = vec3(pcg3d(uvec3(id, 77, 3))) / 4294967295.0;
  float knot, s1;
  vec3 disc = galaxy(k, m, c, knot), p;
  if (m.x < 0.5) {
    // ... half of it in rivers that flow down fixed logarithmic spirals, like filaments of the cosmic web
    float j = floor(h.x * 7.0);
    float r = 0.14 * exp(4.1 * h.y - 1.25 * c);
    float a = TAU * (j + 0.6 * hash11(j * 7.31)) / 7.0 + 1.25 * log(r + 0.05) + (fract(h.x * 7.0) - 0.5) * (0.08 + 1.4 * pow(m.y, 4.0)) / (0.5 + r);
    vec3 river = vec3(vec2(cos(a), sin(a)) * r * vec2(max(uAspect, 1.0), 1.0), (h.z - 0.5) * min(r, 1.6));
    s1 = max(1.0 - smoothstep(0.05, 0.4, r), ease((c - 1.5 - 0.9 * k.x) / 1.2));
    p = mix(river, disc, ease(s1));
    bright *= mix(1.5, 1.0, s1);
  } else {
    // ... the rest as a diffuse rain from all sides
    float a0 = TAU * h.x, r0 = 0.3 * exp(2.6 * h.y);
    vec3 start = vec3(cos(a0) * r0 * max(uAspect, 1.0), sin(a0) * r0, mix(-2.4, 1.3, h.z));
    float left = 1.0 - saturate((c + 0.25 - 0.85 * k.x) / 2.3);
    s1 = 1.0 - left * left * left;
    p = mix(start, disc, s1);
    p.xy = rot2(left * left * 2.0) * p.xy;
    bright *= mix(0.7, 1.0, s1);
  }
  if (uBurst > 0.5) p.xy *= 1.0 - exp(-c * 3.5);
  bright *= mix(1.0, 0.45 + 1.5 * smoothstep(0.45, 0.85, knot), s1);

  // ... then into the letters, where home is a point that runs along a loop inside the stroke
  float along = arcOf(f, fract(h.z * 13.7)), around = TAU * fract(along / abs(f.y));
  vec4 path = pathAt(f, along);
  float edge = length(path.zw);
  // the edges boil: tongues of particles flare outwards and fall back
  float boil = vnoise(vec2(cos(around), sin(around)) * abs(f.y) * 0.022 + vec2(f.x * 0.37 + uT * 1.6, uT * 2.2));
  boil = edge * pow(max(boil - 0.4, 0.0) * 2.0, 2.0);
  float spray = boil * k.y * k.y * k.y;       // a few fly far, most barely stir, so the edge frays instead of bulging
  vec2 outward = path.zw / edge;
  vec2 q = path.xy + outward * (f.w + 0.022 * spray) + vec2(outward.y, -outward.x) * spray * (k.z - 0.5) * 0.02
         + vec2(0.0, 0.009 * spray) + 0.0008 * vec2(sin(uT * 5.3 + TAU * k.x), cos(uT * 4.1 + TAU * k.y));
  vec3 home = vec3(uWord.xy + q * uWord.z, (h.z - 0.5) * 0.05);

  // they pour out of the galaxy in ribbons, two to a letter, left to right, and are all home by c = 6
  float arrive = 4.35 + 1.35 * (tg.x + 0.5) + 0.3 * h.y, dur = 0.9 + 0.8 * k.x * k.x;
  float lin = saturate((c - arrive + dur) / dur);
  float s2 = lin * lin * (3.0 - 2.0 * lin), arc = sin(PI * s2);
  float side = step(0.5, h.x), letter = floor(clamp(tg.x + 0.5, 0.0, 0.999) * 9.0), lx = (letter + 0.5) / 9.0 - 0.5;
  // a ribbon is one Bezier curve, shared by all its particles except for where it ends
  vec3 own = vec3(pcg3d(uvec3(int(letter) * 2 + int(side), 3, 8))) / 4294967295.0 - 0.5;    // this ribbon's character
  float swirl = mix(1.0, -1.0, side);
  vec2 b0 = vec2(lx * 0.9 + 0.45 * swirl, -0.02 - 0.12 * side);
  vec2 b1 = vec2(lx * uWord.z * (1.5 + 0.5 * own.x) + 0.55 * swirl, mix(0.1, -0.6, side) + 0.3 * own.y);
  vec2 b2 = vec2(lx * uWord.z * 1.15 + 0.22 * swirl + 0.3 * own.z, uWord.y + swirl * (0.46 + 0.25 * own.x));
  float u = s2, v = 1.0 - s2;
  vec2 ribbon = v * v * v * b0 + 3.0 * v * v * u * b1 + 3.0 * v * u * u * b2 + u * u * u * home.xy;
  vec2 heading = v * v * (b1 - b0) + 2.0 * v * u * (b2 - b1) + u * u * (home.xy - b2);
  // braided: strands twist about the curve and draw tight as they land
  ribbon += normalize(vec2(-heading.y, heading.x) + 1e-5) * arc * (0.03 * sin(TAU * (k.y + 1.7 * s2)) + 0.016 * (k.z - 0.5));
  p = vec3(mix(p.xy, ribbon, smoothstep(0.0, 0.4, s2)), mix(p.z, home.z, s2) + (k.z - 0.3) * 0.3 * arc * arc);
  if (k.z < 0.08) bright *= 1.0 + 5.0 * arc;          // sparks lead the way
  // bands of light drift through the letters, and pulses race along every loop
  float glow = vnoise(home.xy * vec2(9.0, 13.0) + vec2(-uT * 1.1, uT * 0.35));
  float waves = 1.0 + floor(abs(f.y) / 110.0);
  float pulse = pow(0.5 + 0.5 * cos(around * waves - sign(f.y) * uT * 4.5 + f.x), 8.0);
  float grain = fract(h.x * 17.31 + k.z * 5.17), g2 = grain * grain;     // most faint, some bright: the eye sees dots
  float carry = step(fract(k.x * 91.7), 0.3);
  bright = mix(bright, (0.6 + 1.2 * smoothstep(0.5, 0.95, glow)) * (0.3 + 3.5 * g2 * g2) * (0.85 + 4.5 * pulse * carry), s2);
  // now and then a spark leaps out of its letter and falls back
  if (k.x < 0.02) {
    float q = fract(uT * (0.22 + 0.25 * h.y) + h.z);
    float leap = s2 * smoothstep(6.0, 6.4, c) * sin(PI * saturate(q * 2.6));
    p += vec3((h.x - 0.5) * 0.22, 0.05 + 0.16 * k.y, (k.z - 0.5) * 0.5) * leap;
    bright *= 1.0 + 1.5 * leap;
  }

  if (id >= uSplit.x && id < uSplit.y) {          // these pour out of the word to write the second line
    float go = ease((c - 7.85 - 0.75 * (tg.z + 0.5) - 0.3 * h.y) / 1.05);
    vec3 line = vec3(uSub.xy + tg.zw * uSub.z, (h.z - 0.5) * 0.015);
    float bend = sin(PI * go);
    p = mix(p, line, go) + vec3(sin(TAU * k.x + c * 2.0) * 0.09 + sin(9.0 * line.x - c * 5.0) * 0.05, (h.x - 0.5) * 0.14, (k.y - 0.3) * 0.5) * bend;
    // hand over to the crisp type, and take over from it again before falling
    bright *= (1.0 + 2.2 * bend) * mix(1.0, 0.05, smoothstep(9.6, 10.4, c) * go * (1.0 - smoothstep(17.3, 17.85, c)));
  }
  if (id >= uSplit.y) {                           // a slow halo of embers
    float rr = 0.35 + 1.35 * sqrt(k.x);
    float aa = TAU * k.y + c * 0.09 / (0.25 + rr);
    vec3 halo = vec3(cos(aa) * rr * uAspect * 0.72, sin(aa) * rr * 0.78, mix(-1.6, 1.1, h.z * h.z));
    p = mix(p, halo, ease((c - 3.0 - 2.6 * h.y) / 2.6));
    bright *= 0.55 + 0.45 * sin(c * (1.0 + 3.0 * h.x) + TAU * k.z);
  }

  // back into the seed
  float fall = ease((c - 17.9 - 0.45 * h.y) / 1.05);
  p.xy = rot2(fall * fall * (3.0 + 1.4 / (length(p.xy) + 0.25))) * p.xy * (1.0 - fall);
  p.z *= 1.0 - fall;
  bright *= (1.0 - smoothstep(18.7, 19.1, c)) * mix(1.0, smoothstep(0.0, 0.2, c), uBurst);

  // the pointer scatters; a damped spring brings each particle home
  vec4 o = texelFetch(uOff, tc, 0);
  vec2 off = o.xy, vel = o.zw;
  if (uPointer.z > 0.0) {
    vec2 d = p.xy + off - uPointer.xy;
    float dist = length(d), push = uPointer.z * exp(-dist * dist / 0.022);
    vec2 n = d / max(dist, 1e-4);
    float far = k.z * k.z * k.z;          // a few are flung a long way
    vel += (n * (2.0 + 28.0 * far) + vec2(-n.y, n.x) * 11.0 * (h.x - 0.3) + uPointerVel * (1.0 + 4.0 * m.y * m.y)) * push * uDt * 2.6;
  }
  vel += (-(5.0 + 16.0 * h.x) * off - (2.4 + 1.5 * m.z) * vel) * uDt;
  off += vel * uDt;
  p += vec3(off, length(off) * (k.y - 0.4) * 1.2);
  bright *= 1.0 + min(2.0, 1.2 * length(vel));

  oPos = vec4(p, bright);
  oOff = vec4(off, vel);
}`;

  // Points (and long streaks for one in eight while fast), with motion blur from the previous step and a shallow
  // depth of field around the plane of the letters. Camera at z = 3.73 looking down -z.
  const PARTICLE = `
uniform sampler2D uPos, uPrev, uTargets;
uniform int uWidth;
uniform ivec2 uSplit;
uniform vec2 uRes, uSway;
uniform float uPx, uFlux, uC, uStreaks;
uniform vec3 uWord;                   // centre (xy) and ink width
#include <common>
#include <hash>
${WORD_COLOR}
${GLINT}
vec2 screen(vec3 p) { return (p.xy * (3.732 / (3.732 - p.z)) + uSway * p.z) * uRes.y * 0.5; }
bool particle(int id, out vec2 head, out vec2 dir, out float len, out float rad, out vec3 light) {
  ivec2 tc = ivec2(id % uWidth, id / uWidth);
  vec4 P = texelFetch(uPos, tc, 0);
  if (P.w < 0.004 || P.z > 3.0) return false;
  vec3 prev = texelFetch(uPrev, tc, 0).xyz;
  head = screen(P.xyz);
  if (any(greaterThan(abs(head), uRes * 0.56))) return false;
  vec2 d = head - screen(prev);
  len = length(d);
  dir = len > 1e-4 ? d / len : vec2(1.0, 0.0);
  float coc = abs(P.z) * 6.0;
  rad = clamp(sqrt(0.62 + coc * coc) * 3.732 / (3.732 - P.z), 0.6, 9.0) * uPx;

  vec4 tg = texelFetch(uTargets, tc, 0);
  vec3 h = vec3(pcg3d(uvec3(id, 17, 5))) / 4294967295.0;     // same as in the choreography
  float arrive = 4.35 + 1.35 * (tg.x + 0.5) + 0.3 * h.y;       // as in the choreography
  float formed = smoothstep(arrive - 0.9, arrive + 0.1, uC) * (1.0 - smoothstep(18.0, 18.6, uC));   // ribbons wear their letter's colour
  float speed = length(P.xyz - prev) * 60.0;
  // in flight: gold at the core, blue outside and blue-white when fast
  vec3 col = mix(vec3(1.0, 0.56, 0.18), vec3(0.32, 0.55, 1.0), smoothstep(0.12, 0.7, length(P.xy)));
  col = mix(col, vec3(0.7, 0.83, 1.0), smoothstep(1.0, 3.2, speed));
  vec3 settled = wordColor(tg.x);
  float lum = 1.0, dot_ = id < uSplit.y ? 0.85 : 0.55;      // the letters are made of these, so they carry the light
  if (id >= uSplit.x && id < uSplit.y) {
    float go = smoothstep(8.8, 9.9, uC);      // keeps the colour of its letter while it flies down
    settled = mix(wordColor(tg.x) * 1.15, vec3(0.75, 0.87, 1.0), go);
    lum = 1.0 + 0.8 * go;
    dot_ = mix(dot_, 0.55, go);
  }
  if (id >= uSplit.y) {
    settled = h.x < 0.6 ? vec3(1.0, 0.42, 0.12) : vec3(0.3, 0.5, 1.0);
    formed = smoothstep(3.0, 5.5, uC);
    lum = 0.5 + 2.5 * pow(h.z, 8.0);
  }
  col = mix(col, settled, formed);
  uint tag = pcg(uint(id) + 91u);
  // letters are made of stars: most are faint, a few shine
  if ((tag & 63u) == 0u) lum *= mix(3.0, 14.0, formed);
  else lum *= mix(1.0, dot_, formed);
  if ((tag & 2047u) == 7u) { lum *= 14.0; col = mix(col, vec3(1.0), 0.5); }          // glitter
  if (id < uSplit.x) lum *= 1.0 + 2.5 * formed * glint(P.xy, uWord.y, uC);
  light = col * P.w * lum * uFlux * uPx * uPx;
  return true;
}`;

  const POINT_VS = `
${PARTICLE}
flat out vec3 vColor;
flat out vec2 vDir;
flat out float vHalf, vRad, vSize;
void main() {
  int id = gl_VertexID;
  vec2 head; float len;
  float shortest = 6.0 * uPx;
  if (!particle(id, head, vDir, len, vRad, vColor) || (uStreaks > 0.0 && len > shortest && id % ${STREAK_EVERY} == 0)) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; return;
  }
  len = min(len, shortest);
  vHalf = 0.5 * len;
  vSize = 2.0 * vRad + len + 2.0;
  vColor /= PI * vRad * vRad + 2.0 * vRad * len + 0.8;
  gl_PointSize = vSize;
  gl_Position = vec4((head - vDir * vHalf) / (0.5 * uRes), 0.0, 1.0);
}`;
  const POINT_FS = `
flat in vec3 vColor;
flat in vec2 vDir;
flat in float vHalf, vRad, vSize;
out vec4 o;
void main() {
  vec2 p = (gl_PointCoord - 0.5) * vSize * vec2(1.0, -1.0);
  float along = dot(p, vDir), across = p.x * vDir.y - p.y * vDir.x;
  float d = length(vec2(along - clamp(along, -vHalf, vHalf), across));
  o = vec4(vColor * (1.0 - smoothstep(vRad - 0.8, vRad + 0.8, d)), 1.0);
}`;
  const STREAK_VS = `
${PARTICLE}
out vec3 vColor;
out vec2 vLocal;
out float vLen, vRad;
void main() {
  int id = gl_InstanceID * ${STREAK_EVERY};
  vec2 head, dir; float len, rad; vec3 light;
  if (!particle(id, head, dir, len, rad, light) || len <= 6.0 * uPx) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  len = min(len, 110.0 * uPx);
  rad = min(rad, 1.6 * uPx);
  vColor = light * uStreaks / (PI * rad * rad + 2.0 * rad * len + 0.8);
  float m = rad + 1.0;
  vec2 corner = vec2((gl_VertexID & 1) == 1 ? len + m : -m, (gl_VertexID & 2) == 2 ? m : -m);
  vec2 tail = head - dir * len;
  gl_Position = vec4((tail + dir * corner.x + vec2(-dir.y, dir.x) * corner.y) / (0.5 * uRes), 0.0, 1.0);
  vLocal = corner; vLen = len; vRad = rad;
}`;
  const STREAK_FS = `
in vec3 vColor; in vec2 vLocal; in float vLen, vRad; out vec4 o;
void main() {
  float d = length(vec2(vLocal.x - clamp(vLocal.x, 0.0, vLen), vLocal.y));
  float fade = 0.2 + 0.8 * clamp(vLocal.x / max(vLen, 1.0), 0.0, 1.0);
  o = vec4(vColor * fade * (1.0 - smoothstep(vRad - 0.8, vRad + 0.8, d)), 1.0);
}`;

  // Runners: one particle in ${RUNNER_EVERY} trails light back over the stretch of its loop it has just covered, so the
  // streaming along the strokes can be seen. A short strip of segments, so the wake bends round corners.
  const WAKE = 4;
  const RUNNER_VS = `
${PARTICLE}
${PATHS}
out vec3 vColor;
out float vAcross, vAlong;
flat out float vRad;
void main() {
  int id = gl_InstanceID * ${RUNNER_EVERY};
  ivec2 tc = ivec2(id % uWidth, id / uWidth);
  vec2 head, dir; float len, rad; vec3 light;
  vec4 f = texelFetch(uFlow, tc, 0), tg = texelFetch(uTargets, tc, 0), P = texelFetch(uPos, tc, 0);
  vec3 h = vec3(pcg3d(uvec3(id, 17, 5))) / 4294967295.0;
  if (!particle(id, head, dir, len, rad, light) || uC < 4.35 + 1.35 * (tg.x + 0.5) + 0.3 * h.y) {   // not before it lands
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return;
  }
  float rnd = fract(h.z * 13.7), along = arcOf(f, rnd), back = sign(f.y) * min(speedOf(rnd) * 0.8, 22.0) / ${WAKE}.0;
  float s = along - back * float(gl_VertexID >> 1);
  vec2 here = pathAt(f, s).xy;
  vec2 tangent = normalize(pathAt(f, s + 0.6).xy - here + 1e-6);
  vec2 stray = P.xy - (uWord.xy + pathAt(f, along).xy * uWord.z);       // its offset from the loop, pointer push included
  float side = float(gl_VertexID & 1) * 2.0 - 1.0, wide = rad + 1.0;
  vec2 at = screen(vec3(uWord.xy + here * uWord.z + stray, P.z)) + vec2(-tangent.y, tangent.x) * side * wide;
  gl_Position = vec4(at / (0.5 * uRes), 0.0, 1.0);
  // sparks that have left their loop fly bare: a copy of the loop's shape out there would read as circuitry
  vColor = light * uStreaks / (PI * rad * rad + 0.8) * (1.0 - smoothstep(0.002, 0.007, length(stray) / uWord.z));
  vAcross = side * wide; vAlong = float(gl_VertexID >> 1) / ${WAKE}.0; vRad = rad;
}`;
  const RUNNER_FS = `
in vec3 vColor; in float vAcross, vAlong; flat in float vRad; out vec4 o;
void main() {
  float fade = (1.0 - vAlong) * (1.0 - vAlong);
  o = vec4(vColor * fade * (1.0 - smoothstep(vRad - 0.8, vRad + 0.8, abs(vAcross))), 1.0);
}`;

  // Where the pointer has recently been, the solid letters dissolve (and grow back as the particles return).
  const DISTURB = `
in vec2 vUv; out vec4 o;
uniform sampler2D uPrevious;
uniform vec3 uPointer;           // uv, strength
uniform float uAspect;
void main() {
  vec2 d = (vUv - uPointer.xy) * vec2(uAspect, 1.0);
  float hit = uPointer.z * exp(-dot(d, d) / 0.0055);
  o = vec4(min(1.0, texture(uPrevious, vUv).r * 0.965 + hit * 0.5));
}`;

  const SKY = `
in vec2 vUv; out vec4 o;
uniform float uTime, uAspect;
#include <noise>
void main() {
  vec3 p = vec3((vUv - 0.5) * vec2(uAspect, 1.0) * 2.4, uTime * 0.018);
  float a = fbm(p + 3.7, 5), b = fbm(p * 1.9 - 7.1, 5);
  vec3 c = vec3(0.008, 0.014, 0.042) * smoothstep(-0.2, 0.55, a) + vec3(0.026, 0.008, 0.03) * smoothstep(0.0, 0.5, b)
         + vec3(0.002, 0.003, 0.007);
  o = vec4(c * (1.0 - 0.6 * smoothstep(0.0, 0.4, fbm(p * 2.7 + 11.0, 4))), 1.0);
}`;

  // Sky, stars and a thin glass setting for the letters, drawn from the signed distance field so it stays crisp.
  const BACK = `
in vec2 vUv; out vec4 o;
uniform sampler2D uSky, uSdf, uDisturb;
uniform float uAspect, uC, uT, uTime, uPx, uSkyK, uEnergy, uZoom;
uniform vec3 uWord;                 // centre (xy), ink width
uniform vec4 uInk;                  // canvas size (xy), ink centre (zw), in canvas pixels
uniform float uInkW, uScreenPerCanvas;
#include <common>
#include <noise>
${WORD_COLOR}
${GLINT}
void main() {
  vec2 asp = vec2(uAspect, 1.0);
  vec2 q = (vUv * 2.0 - 1.0) * asp;

  vec3 col = texture(uSky, vUv).rgb * uSkyK;
  // distant stars, drifting outwards a little as the camera pushes in
  vec2 grid = (gl_FragCoord.xy / uPx - q * 540.0 * (uZoom - 1.0) * 0.35) / 5.0, cell = floor(grid);
  float star = hash12(cell);
  if (star > 0.993) {
    float tw = 0.6 + 0.4 * sin(uTime * (1.0 + 3.0 * hash12(cell + 7.0)) + 40.0 * star);
    vec2 off = fract(grid) - 0.3 - 0.4 * hash22(cell);
    col += vec3(0.55, 0.68, 1.0) * pow((star - 0.993) / 0.007, 4.0) * 0.8 * exp(-dot(off, off) * 22.0) * tw * uSkyK;
  }

  vec2 st = (q - uWord.xy) / uWord.z;                      // ink width = 1
  vec2 px = uInk.zw + vec2(st.x, -st.y) * uInkW;           // canvas pixels
  vec2 uv = vec2(px.x / uInk.x, 1.0 - px.y / uInk.y);
  float d = texture(uSdf, uv).r * uScreenPerCanvas;        // screen pixels, negative inside
  float window = smoothstep(0.0, 0.06, uv.x) * smoothstep(1.0, 0.94, uv.x) * smoothstep(0.0, 0.2, uv.y) * smoothstep(1.0, 0.8, uv.y);
  // it sets only once the particles have drawn the strokes, and is gone before they fall
  float grown = uC - (6.05 + 0.6 * (st.x + 0.5));
  float reveal = smoothstep(0.0, 0.8, grown) * (1.0 - smoothstep(17.35, 17.85, uC));
  if (reveal * window > 0.0) {
    float scattered = texture(uDisturb, vUv).r;
    float solid = reveal * (1.0 - 0.93 * scattered);
    vec3 hue = wordColor(st.x);
    float inside = saturate(0.5 - d);
    float rim = exp(-abs(d + 1.1 * uPx) / (0.9 * uPx));
    float flow = inside > 0.0 ? fbm(vec3(st.x * 26.0 - uT * 0.7, st.y * 30.0 + uT * 0.25, uT * 0.3), 3) : 0.0;
    float body = 0.05 + 0.2 * smoothstep(-0.25, 0.5, flow) + 0.07 * saturate(st.y * 14.0 + 0.5) + 0.22 * exp(d / (5.0 * uPx));
    float out_ = max(d, 0.0) / uPx;
    float halo = (1.0 - inside) * (0.1 * exp(-out_ / 5.0) + 0.022 * exp(-out_ / 30.0)) * (1.0 + 0.6 * uEnergy);
    vec3 glass = hue * (inside * body + rim * 0.95 + halo);
    // a white front runs through it as it sets
    glass += vec3(0.85, 0.92, 1.0) * (inside + rim) * exp(-(grown - 0.3) * (grown - 0.3) / 0.02) * 0.7;
    glass += vec3(1.0, 0.96, 0.9) * (inside * 1.2 + rim * 1.4) * glint(q, uWord.y, uC);
    col += glass * solid * window * 0.4;
  }
  // completion at c = 6: a lens flare flashes across the word
  float since = uC - 6.0;
  if (since > -0.15 && since < 1.5) {
    float y = q.y - uWord.y;
    float flare = exp(-y * y / 0.00004) * exp(-abs(q.x) * 1.1) + 0.12 * exp(-y * y / 0.006) * exp(-abs(q.x) * 1.6);
    col += vec3(0.45, 0.65, 1.0) * flare * (since < 0.0 ? smoothstep(-0.15, 0.0, since) : exp(-since * 3.2)) * 0.8;
  }
  o = vec4(col, 1.0);
}`;

  // The small print, painted on a 2D canvas at output resolution, composited over everything.
  const TYPE = `
in vec2 vUv; out vec4 o;
uniform sampler2D uText;
uniform float uAlpha[6], uRise[6];
uniform float uBand[5];            // uv y of the gaps between the six lines
void main() {
  int line = 0;
  for (int i = 0; i < 5; i++) if (vUv.y < uBand[i]) line = i + 1;
  vec4 s = texture(uText, vUv + vec2(0.0, uRise[line]));
  float a = s.a * uAlpha[line];
  if (a <= 0.001) discard;
  vec3 linear = pow(s.rgb / max(s.a, 1e-4), vec3(2.2));
  o = vec4(linear * 1.55 * a, a);
}`;

  // The same seed of light that opens the show (see ignition.js).
  const SEED = `
in vec2 vUv; out vec4 o;
uniform float uAspect, uPower, uReach, uTime, uFlash;
#include <noise>
float besselJ1(float x) {                 // Abramowitz & Stegun 9.4.4 and 9.4.6
  if (x < 3.0) {
    float y = x * x / 9.0;
    return x * (0.5 + y * (-0.56249985 + y * (0.21093573 + y * (-0.03954289 + y * (0.00443319 + y * (-0.00031761 + y * 0.00001109))))));
  }
  float y = 3.0 / x;
  float amp = 0.79788456 + y * (0.00000156 + y * (0.01659667 + y * (0.00017105 + y * (-0.00249511 + y * (0.00113653 - y * 0.00020033)))));
  float th = x - 2.35619449 + y * (0.12499612 + y * (0.00005650 + y * (-0.00637879 + y * (0.00074348 + y * (0.00079824 - y * 0.00029166)))));
  return amp * cos(th) / sqrt(x);
}
vec3 seedStar(vec2 p, float power, float reach, float time) {   // p in screen heights
  float r = length(p);
  const vec3 lambda = vec3(1.0, 0.85, 0.72);                   // red, green, blue
  vec3 c = vec3(1.0, 0.95, 0.9) * 40.0 * exp(-r * r / 0.000018);
  c += vec3(0.5, 0.68, 1.0) * (0.5 / (1.0 + r * r / 0.0002) + 0.05 * exp(-r * 7.0));
  for (int i = 0; i < 3; i++) {
    float x = max(r / (0.0042 * lambda[i]), 0.01);
    float a = 2.0 * besselJ1(x) / x;
    c[i] += 1.4 * a * a;
  }
  for (int k = 0; k < 4; k++) {
    float ang = k < 3 ? 1.5707963 + 1.0471976 * float(k) : 0.0;
    vec2 dir = vec2(cos(ang), sin(ang));
    float along = abs(dot(p, dir)), across = abs(dir.x * p.y - dir.y * p.x);
    float len = reach * (k < 3 ? 1.0 : 0.55) * (0.82 + 0.36 * vnoise(vec2(time * 6.0, float(k) * 7.3)));
    float width = 0.0009 + along * 0.0007;
    float body = (exp(-across * across / (width * width)) + 0.07 * exp(-across * across / (width * width * 30.0)))
               / (1.0 + along * 16.0 + along * along * 90.0);
    vec3 tail = 1.15 * exp(-along / (len * lambda * lambda));
    vec3 fringe = vec3(0.6) + 0.3 * exp(-along * 9.0) * (pow(abs(cos(along / (0.0062 * lambda))), vec3(3.0)) - 0.42);
    c += body * tail * fringe * (k < 3 ? 2.4 : 1.0);
  }
  return c * power;
}
void main() {
  vec2 p = (vUv - 0.5) * vec2(uAspect, 1.0);
  vec3 c = uPower > 0.0 ? seedStar(p, uPower, uReach, uTime) : vec3(0.0);
  float r = length(p);
  c += uFlash * (vec3(0.8, 0.88, 1.0) * 2.5 * exp(-r * r * 300.0) + vec3(0.3, 0.46, 1.0) * 0.5 * exp(-r * 6.0));
  c += uFlash * vec3(0.3, 0.5, 1.0) * 2.5 * exp(-abs(p.y) * 300.0) * exp(-abs(p.x) * 2.2);
  o = vec4(c, 1.0);
}`;

  EM.scene({
    id: 'finale',
    title: 'Emergence',
    tagline: 'Every pixel and every note, computed in your browser.',
    math: '\\sum \\text{simple rules} \\to \\text{emergence}',
    card: false,
    progress: false,
    facts: [
      '1,048,576 particles, choreographed in a fragment shader',
      'Euclidean distance field of the word, computed on the CPU',
      'Letter particles run along iso-lines of that field',
      'Each particle rides a damped spring when you push it',
      'Motion blur and depth of field on every particle',
    ],
    controls: 'move or drag to scatter the letters',
    post: { bloom: 0.52, exposure: 1, vignette: 0.32, grain: 0.022, aberration: 0.0011 },
    create(G, env) {
      const gl = G.gl;
      const P = (src, name, vertex) => G.program(src, vertex ? { name, vertex } : { name });
      const prog = {
        update: P(UPDATE, 'finale-update'),
        points: P(POINT_FS, 'finale-points', POINT_VS),
        streaks: P(STREAK_FS, 'finale-streaks', STREAK_VS),
        runners: P(RUNNER_FS, 'finale-runners', RUNNER_VS),
        disturb: P(DISTURB, 'finale-disturb'),
        sky: P(SKY, 'finale-sky'),
        back: P(BACK, 'finale-back'),
        type: P(TYPE, 'finale-type'),
        seed: P(SEED, 'finale-seed'),
      };

      // ---- letters: coverage, distance field and particle targets
      const word = raster(WORD, 600, 300, 0.11, 150);
      const sub = raster(SUBLINE, 300, 110, 0.035, 20);
      const field = signedDistance(word);
      const upright = new Float32Array(field.length);          // GL rows run bottom to top
      for (let y = 0; y < word.h; y++) upright.set(field.subarray(y * word.w, (y + 1) * word.w), (word.h - 1 - y) * word.w);
      const sdfTex = G.texture(word.w, word.h, { format: 'r16f', data: upright });
      // loops along the strokes: one texel per point (position, outward normal)
      const strokes = strokeLoops(field, word), points = strokes.points.length / 4;
      const pathData = new Float32Array(512 * Math.ceil(points / 512) * 4);
      pathData.set(strokes.points);
      const pathTex = G.texture(512, pathData.length / 2048, { format: 'rgba32f', filter: 'nearest', data: pathData });
      const loopOf = new Uint16Array(points);
      strokes.loops.forEach((l, k) => loopOf.fill(k, l.first, l.first + l.count));

      // each particle: a place on a loop (evenly over their total length) and a place in the second line
      const rng = env.rng(1);
      const spread = mulberry32(Math.floor(rng() * 1e9)), pickSub = sampler(sub, mulberry32(Math.floor(rng() * 1e9)));
      const targetData = new Float32Array(COUNT * 4), flowData = new Float32Array(COUNT * 4);
      for (let n = 0; n < COUNT; n++) {
        const at = ((n * 0.6180339887498949) % 1) * points, i = Math.floor(at), loop = strokes.loops[loopOf[i]];
        const j = loop.first + ((i - loop.first + 1) % loop.count), f = at - i, q = strokes.points, b = pickSub(n);
        targetData.set([q[i * 4] + (q[j * 4] - q[i * 4]) * f, q[i * 4 + 1] + (q[j * 4 + 1] - q[i * 4 + 1]) * f, b.u, b.v], n * 4);
        // alternate loops run opposite ways; the last number spreads particles across the gap between loops
        flowData.set([loop.first, loop.level % 2 ? -loop.count : loop.count, i - loop.first + f, ((spread() - 0.5) * 1.8 * SPACING) / word.inkW], n * 4);
      }
      const targetTex = G.texture(PW, PH, { format: 'rgba32f', filter: 'nearest', data: targetData });
      const flowTex = G.texture(PW, PH, { format: 'rgba32f', filter: 'nearest', data: flowData });

      const state = G.pingpong(PW, PH, { format: 'rgba32f', filter: 'nearest', count: 2 });
      const disturb = G.pingpong(256, 144, { format: 'r16f' });
      const barrier = G.target(4, 4, { format: 'rgba8' });
      const textCanvas = document.createElement('canvas');
      const textTex = G.canvasTexture();
      let view = { w: env.width, h: env.height }, layout = null, sky = null;

      // ---- layout and the small print, redrawn when the size changes
      function relayout(w, h) {
        view = { w, h };
        const aspect = w / h;
        const fit = Math.min(1, aspect / 1.62);
        const s = (h / 720) * fit;
        const lines = EM.buildInfo?.lines;
        const Y = (y) => (0.5 - y * 0.5) * h;
        textCanvas.width = w;
        textCanvas.height = h;
        const g = textCanvas.getContext('2d');
        g.textBaseline = 'middle';
        g.shadowColor = 'rgba(0,0,0,0.95)';
        g.shadowBlur = 9 * s;
        // a centred line made of differently styled runs; returns the ink box of its last run in pixels
        const runs = (y, parts) => {
          let k = 1;
          const style = (p) => {
            g.font = `${p[2]} ${p[1] * s * k}px ${SANS}`;
            g.letterSpacing = `${(p[4] ?? 0.02) * p[1] * s * k}px`;
            g.fillStyle = p[3];
          };
          const measure = () => parts.reduce((sum, p) => { style(p); return sum + g.measureText(p[0]).width; }, 0);
          k = Math.min(1, (0.95 * w) / measure());           // never wider than the screen
          let x = w / 2 - measure() / 2;
          let ink = null;
          for (const p of parts) {
            style(p);
            g.fillText(p[0], x, Y(y));
            g.fillText(p[0], x, Y(y));
            const m = g.measureText(p[0]);
            ink = { x: x + (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2, width: m.actualBoundingBoxRight + m.actualBoundingBoxLeft,
              y: Y(y) + (m.actualBoundingBoxDescent - m.actualBoundingBoxAscent) / 2 };
            x += m.width;
          }
          return ink;
        };
        const gold = '#ffc46b', soft = '#e4ecfa', dim = '#a3b7d6';
        const stat = (figure, label) => [[figure, 28, 700, gold], [label, 28, 400, soft]];
        const methods = ['curl noise · Newtonian gravity · photon geodesics · Rayleigh scattering', 'Navier–Stokes · Physarum · gradient descent'];
        // the closing card, top to bottom: height on screen (-1..1, up) and the rows of each line
        const card = [
          [-0.06, [[[SUBLINE, 34, 300, '#eef4ff', 0.035]]]],
          [-0.325, [[...stat('1', ' HTML file   ·   '), ...stat('0', ' libraries   ·   '), ...stat('0', ' image, audio or font files')]]],
          [-0.45, [[...stat('2,097,152', ' agents   ·   '), ...stat('1,048,576', ' particles   ·   '), ...stat('50,307', ' parameters trained live')]]],
          [-0.575, [lines ? [[`${lines.toLocaleString('en-US')} lines of source, ${EM.exporting ? 'rendered frame by frame from the live demo' : 'running now in your browser'}`, 21, 400, dim, 0.03]] : []]],
          [-0.74, [[['designed and written by  ', 29, 300, soft], ['Claude Sonnet 5.6', 29, 600, '#ffffff', 0.04]]]],
          [-0.895, (aspect < 1.2 ? methods : [methods.join(' · ')]).map((m) => [[m, 19, 400, dim, 0.02]])],
        ];
        const inks = card.map(([y, rows]) => rows.map((row, i) => runs(y - (i - (rows.length - 1) / 2) * 0.078 * fit, row)));
        const ink = inks[0][0];
        textTex.upload(textCanvas);

        const wordW = Math.min(2.96, aspect * 1.68);
        layout = {
          aspect,
          word: [0, 0.36, wordW],
          sub: [(ink.x - w / 2) / (h / 2), (h / 2 - ink.y) / (h / 2), ink.width / (h / 2)],
          bands: [1, 2, 3, 4, 5].map((i) => 0.5 + (card[i - 1][0] + card[i][0]) / 4),
        };
        sky?.dispose();
        sky = G.target(w / 4, h / 4, { format: 'rgba16f' });
      }
      relayout(env.width, env.height);

      // ---- simulation
      let sim = null;
      // the slow push-in on the word while the card is up
      const zoomAt = (c) => 1 + 0.075 * smoothstep(4.5, 18.5, c);
      const wordAt = (c) => [layout.word[0], layout.word[1], layout.word[2] * zoomAt(c)];
      function step(dt, t, inp, sandbox) {
        const c = sim.clock % CYCLE;
        const loop = Math.floor(sim.clock / CYCLE);
        let strength = 0, wx = 0, wy = 0;
        if (inp && inp.active) {
          wx = (inp.x * 2 - 1) * layout.aspect;
          wy = inp.y * 2 - 1;
          const moved = sim.pointer ? Math.hypot(wx - sim.pointer[0], wy - sim.pointer[1]) : 0;
          if (inp.down || inp.pressed || moved > 0.002) sim.touched = t;
          // hovering only scatters in the sandbox, so a resting mouse cannot spoil the show
          strength = inp.down ? 1.0 : sandbox && moved > 0.002 ? Math.min(0.7, moved * 14) : 0;
        }
        const vx = sim.pointer && strength > 0 ? clamp((wx - sim.pointer[0]) / dt, -4, 4) : 0;
        const vy = sim.pointer && strength > 0 ? clamp((wy - sim.pointer[1]) / dt, -4, 4) : 0;
        sim.pointer = inp && inp.active ? [wx, wy] : null;
        G.quad(prog.update, {
          uTargets: targetTex, uFlow: flowTex, uPaths: pathTex, uOff: state.read.textures[1], uC: c, uT: sim.flow, uDt: dt,
          uBurst: loop > 0 ? 1 : 0, uAspect: layout.aspect, uWidth: PW, uSplit: [WORD_END, SUB_END], uWord: wordAt(c), uSub: layout.sub,
          uPointer: [wx, wy, strength], uPointerVel: [vx, vy],
        }, state.write);
        state.swap();
        G.quad(prog.disturb, {
          uPrevious: disturb.read, uAspect: layout.aspect,
          uPointer: inp && inp.active ? [inp.x, inp.y, strength] : [0, 0, 0],
        }, disturb.write);
        disturb.swap();
      }
      function reset() {
        sim = { clock: 0, flow: 0, touched: -1e9, pointer: null };
        G.clear(state.read);
        G.clear(state.write);
        G.clear(disturb.read);
        G.clear(disturb.write);
        step(0, 0, null);          // both buffers hold the first pose, so nothing streaks from the origin
        step(0, 0, null);
      }
      reset();

      function update(ctx) {
        const c = sim.clock % CYCLE;
        // while someone is playing with the letters, the sandbox holds them instead of collapsing
        const hold = ctx.mode === 'sandbox' && c >= HOLD && c < HOLD + ctx.dt * 1.5 && ctx.t - sim.touched < 5;
        if (!hold) sim.clock += ctx.dt;
        sim.flow += ctx.dt;
        step(ctx.dt, ctx.t, ctx.input, ctx.mode === 'sandbox');
      }

      // ---- drawing
      const seedPower = (c) => smoothstep(18.75, 19.2, c) * (1 + 0.22 * Math.sin(2 * Math.PI * 0.55 * (c - CYCLE)));
      // the flash as everything arrives, and (on later passes) as the seed bursts open again
      const flashAt = (c, width) => Math.exp(-(((c - 18.98) / width) ** 2))
        + (sim.clock >= CYCLE ? 0.8 * Math.exp(-(((c - 0.1) / width) ** 2)) : 0);

      function render(dst, ctx) {
        if (dst.w !== view.w || dst.h !== view.h) relayout(dst.w, dst.h);
        const c = sim.clock % CYCLE, t = sim.clock;
        const px = dst.h / 1080, aspect = dst.w / dst.h;
        const kick = ctx.audio.kick || 0, energy = ctx.audio.energy || 0;
        const at = wordAt(c);
        const skyK = (1 - 0.75 * smoothstep(18.3, 19.2, c)) * (1 + 0.2 * kick);

        G.quad(prog.sky, { uTime: t, uAspect: aspect }, sky);
        const inkScreen = (at[2] * dst.h) / 2;                   // width of the word on screen, px
        G.quad(prog.back, {
          uSky: sky, uSdf: sdfTex, uDisturb: disturb.read, uAspect: aspect, uC: c, uT: sim.flow, uTime: t, uPx: px, uSkyK: skyK,
          uEnergy: energy, uZoom: zoomAt(c), uWord: at, uInk: [word.w, word.h, word.cx, word.cy], uInkW: word.inkW,
          uScreenPerCanvas: inkScreen / word.inkW,
        }, dst);

        const flux = 0.085 * (1 + 0.15 * kick + 1.2 * smoothstep(17.9, 18.8, c));
        const uniforms = {
          uPos: state.read.textures[0], uPrev: state.write.textures[0], uTargets: targetTex, uWidth: PW, uWord: at,
          uSplit: [WORD_END, SUB_END], uRes: [dst.w, dst.h], uPx: px, uFlux: flux * (1 + 1.2 * (1 - smoothstep(1.5, 3.0, c))),
          uC: c, uSway: [0.045 * Math.sin(t * 0.37), 0.022 * Math.sin(t * 0.53 + 1.0)],
          uStreaks: c < 3.0 ? 5 : c > 3.0 && c < 6.3 ? 3 : c > 17.9 ? 3 : 0,
        };
        for (let first = 0; first < COUNT; first += BATCH) {
          G.draw(prog.points, uniforms, dst, { mode: gl.POINTS, first, count: Math.min(BATCH, COUNT - first), blend: 'add' });
          G.clear(barrier);        // end the render pass: a tile GPU bins each batch on its own
        }
        if (uniforms.uStreaks > 0) {
          G.draw(prog.streaks, uniforms, dst, { mode: gl.TRIANGLE_STRIP, count: 4, instances: COUNT / STREAK_EVERY, blend: 'add' });
        }
        const running = smoothstep(4.5, 6.0, c) * (1 - smoothstep(17.6, 18.1, c));
        if (running > 0) {
          G.draw(prog.runners, { ...uniforms, uStreaks: 1.6 * running, uFlow: flowTex, uPaths: pathTex, uT: sim.flow },
            dst, { mode: gl.TRIANGLE_STRIP, count: 2 * (WAKE + 1), instances: Math.floor(WORD_END / RUNNER_EVERY), blend: 'add' });
        }

        // each line arrives on a beat; all are gone before the particles start to fall
        const starts = [9.4, 12.0, 12.5, 13.0, 14.0, 14.5];
        const alpha = starts.map((a, i) => (i === 5 ? 0.9 : 1) * smoothstep(a, a + (i ? 0.45 : 0.9), c) * (1 - smoothstep(17.35, 17.85, c)));
        // the second line is written by particles, so its type fades in exactly on top of them; the rest rise into place
        const rise = starts.map((a, i) => (i ? 0.008 * Math.pow(1 - smoothstep(a, a + 0.9, c), 2) : 0));
        if (alpha.some((a) => a > 0)) {
          G.quad(prog.type, { uText: textTex, uAlpha: alpha, uRise: rise, uBand: layout.bands }, dst, { blend: 'premult' });
        }

        const opening = sim.clock >= CYCLE && c < 1;
        const power = opening ? 1 - smoothstep(0, 0.45, c) : seedPower(c);
        const flash = flashAt(c, 0.09);
        if (power > 0.001 || flash > 0.01) {
          G.quad(prog.seed, { uAspect: aspect, uPower: power, uReach: 0.11 + 0.5 * flash, uTime: opening ? c : c - CYCLE, uFlash: flash },
            dst, { blend: 'add' });
        }
      }

      return {
        reset,
        update,
        render,
        resize: relayout,
        post() {
          const c = sim.clock % CYCLE;
          const hit = flashAt(c, 0.15);
          return {
            aberration: 0.0011 + 0.01 * hit,
            bloom: 0.52 + 0.4 * hit + 0.25 * smoothstep(6.0, 6.1, c) * (1 - smoothstep(6.1, 7.2, c)),
          };
        },
        debug() {
          return [
            { label: 'positions (rgba32f)', tex: state.read.textures[0], mode: 'signed', scale: 0.5 },
            { label: 'pointer springs (rgba32f)', tex: state.read.textures[1], mode: 'vec', scale: 6 },
            { label: 'signed distance field of the word', tex: sdfTex, mode: 'signed', scale: 0.02 },
            { label: 'where the pointer has been (r16f)', tex: disturb.read, mode: 'r', scale: 1 },
          ];
        },
        stats() {
          return [`particles ${COUNT.toLocaleString('en-US')}`, `choreography t = ${(sim.clock % CYCLE).toFixed(1)} s, pass ${Math.floor(sim.clock / CYCLE) + 1}`,
            `${strokes.loops.length} stroke loops, ${points.toLocaleString('en-US')} points`];
        },
        dispose() {
          state.dispose();
          disturb.dispose();
          barrier.dispose();
          sky.dispose();
          sdfTex.dispose();
          targetTex.dispose();
          flowTex.dispose();
          pathTex.dispose();
          textTex.dispose();
          Object.values(prog).forEach((p) => gl.deleteProgram(p.prog));
        },
      };
    },
  });
})();
