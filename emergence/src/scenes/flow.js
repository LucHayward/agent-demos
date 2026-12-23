// Act V · FLOW: Navier–Stokes, solved live on the GPU; incompressible apart from commanded bursts.
//
// Every 1/60 s step:
//   1. advect velocity     MacCormack on a staggered (MAC) grid, RK2 backtrace, limiter
//   2. add forces          emitters, vorticity confinement, viscosity
//   3. project             multigrid V-cycle on ∇²p = ∇·u − s, then u ← u − ∇p
//   4. advect four inks    MacCormack at up to 1080 rows; colour is assigned at render time
//   5. move tracers        131,072 particles, three in ten seeded everywhere (as in PIV)
// The choreography sits on the soundtrack's 120 BPM grid; the audio only adds punch.
(() => {
  'use strict';
  const EM = window.EM;
  const { clamp, lerp, smoothstep, mulberry32 } = EM.util;
  const TAU = Math.PI * 2;

  const NY = 288;               // velocity cells down the screen (512 across at 16:9)
  const LEVELS = 6;             // multigrid levels: 512×288 down to 16×9
  const BEAT = 0.5;             // s
  const MAX_SPLATS = 48;
  const TRW = 512, TRH = 256;   // tracer particles
  const PREROLL = 75;           // steps simulated before t = 0, so frame one is already alive

  // ================================================================ velocity shaders

  // MAC layout: u lives on the left face of each cell, v on the bottom face (positions in cells).
  const MAC = `
uniform sampler2D uVel;
uniform vec2 uGrid;
float sampleU(vec2 p) { return texture(uVel, (p + vec2(0.5, 0.0)) / uGrid).x; }
float sampleV(vec2 p) { return texture(uVel, (p + vec2(0.0, 0.5)) / uGrid).y; }
vec2 velAt(vec2 p) { return vec2(sampleU(p), sampleV(p)); }
vec2 trace(vec2 p, float dt) { return p - dt * velAt(p - 0.5 * dt * velAt(p)); }   // RK2
`;

  const ADVECT_HAT = `
out vec4 o; uniform float uDt;
${MAC}
void main() {
  vec2 pu = gl_FragCoord.xy - vec2(0.5, 0.0), pv = gl_FragCoord.xy - vec2(0.0, 0.5);
  o = vec4(sampleU(trace(pu, uDt)), sampleV(trace(pv, uDt)), 0.0, 1.0);
}`;

  // MacCormack (Selle et al. 2008): advect forward, then back again, correct by half the
  // round-trip error, and clamp to the values the backtrace interpolated so it cannot ring.
  const ADVECT_FIX = `
out vec4 o; uniform float uDt; uniform sampler2D uHat;
${MAC}
ivec2 cl(ivec2 i) { return clamp(i, ivec2(0), ivec2(uGrid) - 1); }
float limit(float x, vec2 g, int k) {
  ivec2 i = ivec2(floor(g));
  float a = texelFetch(uVel, cl(i), 0)[k], b = texelFetch(uVel, cl(i + ivec2(1, 0)), 0)[k];
  float c = texelFetch(uVel, cl(i + ivec2(0, 1)), 0)[k], d = texelFetch(uVel, cl(i + ivec2(1, 1)), 0)[k];
  return clamp(x, min(min(a, b), min(c, d)), max(max(a, b), max(c, d)));
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 pu = gl_FragCoord.xy - vec2(0.5, 0.0), pv = gl_FragCoord.xy - vec2(0.0, 0.5);
  vec2 now = texelFetch(uVel, c, 0).xy, hat = texelFetch(uHat, c, 0).xy;
  vec2 back = vec2(texture(uHat, (trace(pu, -uDt) + vec2(0.5, 0.0)) / uGrid).x,
                   texture(uHat, (trace(pv, -uDt) + vec2(0.0, 0.5)) / uGrid).y);
  vec2 v = hat + 0.5 * (now - back);
  v.x = limit(v.x, trace(pu, uDt) + vec2(0.0, -0.5), 0);
  v.y = limit(v.y, trace(pv, uDt) + vec2(-0.5, 0.0), 1);
  if (c.x == 0) v.x = 0.0;
  if (c.y == 0) v.y = 0.0;
  o = vec4(v, 0.0, 1.0);
}`;

  const CURL = `
out vec4 o; uniform sampler2D uVel;
ivec2 n;
vec2 V(int x, int y) { return texelFetch(uVel, clamp(ivec2(x, y), ivec2(0), n - 1), 0).xy; }
void main() {
  n = textureSize(uVel, 0);
  ivec2 c = ivec2(gl_FragCoord.xy);
  // cell-centred vorticity: the mean of the four corner circulations
  float dvdx = (V(c.x + 1, c.y).y + V(c.x + 1, c.y + 1).y - V(c.x - 1, c.y).y - V(c.x - 1, c.y + 1).y) * 0.25;
  float dudy = (V(c.x, c.y + 1).x + V(c.x + 1, c.y + 1).x - V(c.x, c.y - 1).x - V(c.x + 1, c.y - 1).x) * 0.25;
  o = vec4(dvdx - dudy, 0.0, 0.0, 1.0);
}`;

  const FORCES = `
out vec4 o; uniform sampler2D uVel, uCurl, uWord;
uniform float uDt, uEps, uNu, uDrag, uTime, uAmbient, uHold;
#include <noise>
ivec2 n;
ivec2 cl(ivec2 i) { return clamp(i, ivec2(0), n - 1); }
// vorticity through a 3×3 tent filter (four bilinear taps): confinement must not feed grid noise
float W(ivec2 i) {
  vec2 a = vec2(i) / vec2(n), b = vec2(i + 1) / vec2(n);
  return 0.25 * (texture(uCurl, a).x + texture(uCurl, vec2(b.x, a.y)).x + texture(uCurl, vec2(a.x, b.y)).x + texture(uCurl, b).x);
}
vec2 V(ivec2 i) { return texelFetch(uVel, cl(i), 0).xy; }
// Vorticity confinement (Fedkiw et al. 2001): push vorticity back toward its own peaks.
vec2 confine(ivec2 c) {
  vec2 g = vec2(abs(W(c + ivec2(1, 0))) - abs(W(c - ivec2(1, 0))), abs(W(c + ivec2(0, 1))) - abs(W(c - ivec2(0, 1))));
  vec2 N = g / (length(g) + 8.0);      // soft normalisation: only real vortices get a push
  return vec2(N.y, -N.x) * W(c);
}
void main() {
  n = textureSize(uVel, 0);
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 v = V(c);
  vec2 here = confine(c);
  vec2 f = uEps * 0.5 * vec2(here.x + confine(c - ivec2(1, 0)).x, here.y + confine(c - ivec2(0, 1)).y);
  vec2 lap = V(c + ivec2(1, 0)) + V(c - ivec2(1, 0)) + V(c + ivec2(0, 1)) + V(c - ivec2(0, 1)) - 4.0 * v;
  // faint drifting eddies (the curl of a noise stream function) to break symmetry
  vec2 p = gl_FragCoord.xy / float(n.y) * 5.0;
  float z = uTime * 0.4, e = 0.08;
  float dy = gnoise(vec3(p + vec2(0.0, e), z)) - gnoise(vec3(p - vec2(0.0, e), z));
  float dx = gnoise(vec3(p + vec2(e, 0.0), z)) - gnoise(vec3(p - vec2(e, 0.0), z));
  f += uAmbient * vec2(dy, -dx) / (2.0 * e);
  v += uDt * (f + uNu * lap);
  v *= exp(-uDt * uDrag);
  if (uHold > 0.0) v *= 1.0 - uHold * texture(uWord, gl_FragCoord.xy / vec2(n)).g;
  if (c.x == 0) v.x = 0.0;
  if (c.y == 0) v.y = 0.0;
  o = vec4(v, 0.0, 1.0);
}`;

  // Divergence of the MAC velocity minus any commanded volume source s.
  const DIV_MINUS_SOURCE = `
uniform sampler2D uVel;
uniform vec4 uSrc[8];      // xy centre (cells), z radius (cells), w rate (1/s)
uniform float uSrcMean;    // removed so the closed box stays solvable
float divergence(ivec2 c) {
  ivec2 n = textureSize(uVel, 0);
  vec2 v = texelFetch(uVel, c, 0).xy;
  float uR = c.x + 1 < n.x ? texelFetch(uVel, c + ivec2(1, 0), 0).x : 0.0;
  float vT = c.y + 1 < n.y ? texelFetch(uVel, c + ivec2(0, 1), 0).y : 0.0;
  float s = -uSrcMean;
  for (int i = 0; i < 8; i++) {
    vec2 r = vec2(c) + 0.5 - uSrc[i].xy;
    s += uSrc[i].w * exp(-dot(r, r) / max(uSrc[i].z * uSrc[i].z, 1.0));
  }
  return uR - (c.x > 0 ? v.x : 0.0) + vT - (c.y > 0 ? v.y : 0.0) - s;
}`;

  const RHS = `
out vec4 o;
${DIV_MINUS_SOURCE}
void main() { o = vec4(divergence(ivec2(gl_FragCoord.xy)), 0.0, 0.0, 1.0); }`;

  // x: residual after projection, y: the right-hand side the solver was given
  const RESIDUAL = `
out vec4 o; uniform sampler2D uB;
${DIV_MINUS_SOURCE}
void main() { ivec2 c = ivec2(gl_FragCoord.xy); o = vec4(divergence(c), texelFetch(uB, c, 0).x, 0.0, 1.0); }`;

  // ================================================================ multigrid shaders

  // Sum and count of the pressure neighbours inside the box (Neumann walls).
  const NEIGHBOURS = `
uniform sampler2D uP;
vec2 nbrs(ivec2 c, ivec2 n) {
  vec2 s = vec2(0.0);
  if (c.x > 0) s += vec2(texelFetch(uP, c - ivec2(1, 0), 0).x, 1.0);
  if (c.x < n.x - 1) s += vec2(texelFetch(uP, c + ivec2(1, 0), 0).x, 1.0);
  if (c.y > 0) s += vec2(texelFetch(uP, c - ivec2(0, 1), 0).x, 1.0);
  if (c.y < n.y - 1) s += vec2(texelFetch(uP, c + ivec2(0, 1), 0).x, 1.0);
  return s;
}`;

  // weighted Jacobi
  const SMOOTH = `
out vec4 o; uniform sampler2D uB; uniform float uOmega;
${NEIGHBOURS}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 s = nbrs(c, textureSize(uP, 0));
  float q = (s.x - texelFetch(uB, c, 0).x) / s.y;
  o = vec4(mix(texelFetch(uP, c, 0).x, q, uOmega), 0.0, 0.0, 1.0);
}`;

  // Residual on the fine level, summed over 2×2 children (the sum absorbs the h² of the coarse grid).
  const RESTRICT = `
out vec4 o; uniform sampler2D uB;
${NEIGHBOURS}
float res(ivec2 c, ivec2 n) {
  vec2 s = nbrs(c, n);
  return texelFetch(uB, c, 0).x - (s.x - s.y * texelFetch(uP, c, 0).x);
}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy) * 2, n = textureSize(uP, 0);
  o = vec4(res(c, n) + res(c + ivec2(1, 0), n) + res(c + ivec2(0, 1), n) + res(c + ivec2(1, 1), n), 0.0, 0.0, 1.0);
}`;

  // add the coarse correction, bilinearly interpolated
  const PROLONG = `
in vec2 vUv; out vec4 o; uniform sampler2D uP, uE;
void main() { o = vec4(texelFetch(uP, ivec2(gl_FragCoord.xy), 0).x + texture(uE, vUv).x, 0.0, 0.0, 1.0); }`;

  const PROJECT = `
out vec4 o; uniform sampler2D uVel, uP;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec2 v = texelFetch(uVel, c, 0).xy;
  float p = texelFetch(uP, c, 0).x;
  v.x = c.x > 0 ? v.x - (p - texelFetch(uP, c - ivec2(1, 0), 0).x) : 0.0;
  v.y = c.y > 0 ? v.y - (p - texelFetch(uP, c - ivec2(0, 1), 0).x) : 0.0;
  o = vec4(v, 0.0, 1.0);
}`;

  // ================================================================ dye shaders

  const DYE_FLOW = `
${MAC}
vec2 velUv(vec2 uv) { return velAt(uv * uGrid) / uGrid; }
vec2 traceUv(vec2 uv, float dt) { return uv - dt * velUv(uv - 0.5 * dt * velUv(uv)); }
`;

  const DYE_HAT = `
in vec2 vUv; out vec4 o; uniform sampler2D uDye; uniform float uDt;
${DYE_FLOW}
void main() { o = texture(uDye, traceUv(vUv, uDt)); }`;

  // MacCormack correction with limiter, fading, and the glyph set piece.
  const DYE_FIX = `
in vec2 vUv; out vec4 o; uniform sampler2D uDye, uHat, uWord;
uniform float uDt, uDecay, uFloor, uStamp, uReveal, uClear, uTime;
uniform vec2 uSpan;        // left and right edge of the word (uv)
#include <noise>
${DYE_FLOW}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), n = textureSize(uDye, 0);
  vec4 now = texelFetch(uDye, c, 0);
  vec4 q = texelFetch(uHat, c, 0) + 0.5 * (now - texture(uHat, traceUv(vUv, -uDt)));
  ivec2 i = ivec2(floor(traceUv(vUv, uDt) * vec2(n) - 0.5));
  vec4 a = texelFetch(uDye, clamp(i, ivec2(0), n - 1), 0);
  vec4 b = texelFetch(uDye, clamp(i + ivec2(1, 0), ivec2(0), n - 1), 0);
  vec4 d = texelFetch(uDye, clamp(i + ivec2(0, 1), ivec2(0), n - 1), 0);
  vec4 e = texelFetch(uDye, clamp(i + ivec2(1, 1), ivec2(0), n - 1), 0);
  q = clamp(q, min(min(a, b), min(d, e)), max(max(a, b), max(d, e)));
  // exponential fade plus a small floor, so faint haze returns to true black
  q = max(q * uDecay - uFloor, 0.0);
  float aspect = float(n.x) / float(n.y);
  vec2 edge = min(vUv, 1.0 - vUv) * vec2(aspect, 1.0);
  q *= 1.0 - 0.05 * (1.0 - smoothstep(0.0, 0.05, min(edge.x, edge.y)));

  if (uStamp > 0.0 || uClear > 0.0) {
    vec3 m = texture(uWord, vUv).rgb;      // fill, halo, softened fill
    q *= exp(-uDt * uClear * (1.0 - m.r));
    if (uStamp > 0.0) {
      vec2 p = vUv * vec2(aspect, 1.0);
      // the ink condenses into the glyphs grain by grain
      float grain = vnoise(p * 70.0) * 0.55 + vnoise(p * 17.0) * 0.45;
      float grown = smoothstep(grain - 0.12, grain + 0.12, uReveal * 1.3 - 0.15);
      float warp = vnoise(p * 7.0 + uTime * 0.4);
      float marble = vnoise(vec2(p.x * 10.0 + warp * 4.0, p.y * 38.0 + warp * 9.0 - uTime * 1.3));
      float x = clamp((vUv.x - uSpan.x) / (uSpan.y - uSpan.x), 0.0, 1.0);
      vec4 species = x < 0.5 ? mix(vec4(1, 0, 0, 0), vec4(0, 1, 0, 0), x * 2.0)
                             : mix(vec4(0, 1, 0, 0), vec4(0, 0, 1, 0), x * 2.0 - 1.0);
      float outline = smoothstep(0.45, 0.95, 1.0 - abs(2.0 * m.b - 1.0));
      vec4 ink = species * m.r * (0.18 + 0.9 * smoothstep(0.3, 0.72, marble));
      ink.w = max(ink.w, outline * 0.6);
      q = mix(q, ink, uStamp * grown * max(m.r, outline));
    }
  }
  o = q;
}`;

  // ================================================================ emitter shaders

  // One instanced quad per emitter, covering a capsule from uA.xy to uA.zw (screen-height units).
  const SPLAT_VS = `
uniform vec4 uA[${MAX_SPLATS}], uB[${MAX_SPLATS}], uC[${MAX_SPLATS}];
uniform float uAspect;
flat out vec4 vA, vB, vC; out vec2 vP;
void main() {
  vA = uA[gl_InstanceID]; vB = uB[gl_InstanceID]; vC = uC[gl_InstanceID];
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
  vP = mix(min(vA.xy, vA.zw) - 2.6 * vC.x, max(vA.xy, vA.zw) + 2.6 * vC.x, corner);
  gl_Position = vec4(vP / vec2(uAspect, 1.0) * 2.0 - 1.0, 0.0, 1.0);
}`;

  const SEGMENT = `
flat in vec4 vA, vB, vC; in vec2 vP;
vec2 segOffset(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  return pa - ba * clamp(dot(pa, ba) / max(dot(ba, ba), 1e-9), 0.0, 1.0);
}`;

  // Premultiplied blending: mode 0 drags velocity toward a target, modes 1 and 2 add to it.
  const SPLAT_VEL = `
out vec4 o;
${SEGMENT}
void main() {
  int mode = int(vC.y + 0.5);
  if (mode == 2) {                                // swirl: solid-body core, Gaussian tail
    vec2 d = (vP - vA.xy) / vC.x;
    o = vec4(vec2(-d.y, d.x) * vB.x * exp(0.5 - 0.5 * dot(d, d)), 0.0, 0.0);
    return;
  }
  vec2 off = segOffset(vP, vA.xy, vA.zw) / vC.x;
  float w = exp(-dot(off, off));
  if (mode == 0) o = vec4(vB.xy * vB.z * w, 0.0, vB.z * w);
  else o = vec4(vB.xy * w, 0.0, 0.0);
}`;

  // Ink is written with max blending (no blow-out), striated across the nozzle so the
  // flow has something fine to stretch into filaments.
  const SPLAT_DYE = `
out vec4 o;
${SEGMENT}
#include <noise>
void main() {
  vec2 off = segOffset(vP, vA.xy, vA.zw) / vC.x;
  float d = length(off);
  if (d > 1.2) discard;
  // A still nozzle streaks across its jet and flickers in time; a moving one (or a drag)
  // streaks across its own path with a slow pattern, so it leaves continuous threads, not beads.
  vec2 travel = vA.zw - vA.xy;
  bool moving = length(travel) > 0.3 * vC.x;
  vec2 dir = moving ? normalize(travel) : vec2(cos(vC.z), sin(vC.z));
  float across = dot(off, vec2(-dir.y, dir.x)), along = dot(off, dir);
  float n = moving ? vnoise(vec2(across * vC.y + vC.w * 0.22, vC.w * 0.5))
                   : vnoise(vec2(across * vC.y + vC.w * 1.7, along * 0.6 + vC.w * 6.0));
  if (vC.y < 1.0) { o = vB * smoothstep(1.2, 0.0, d); return; }                 // freq < 1: a soft glint
  o = vB * (0.12 + 1.05 * smoothstep(0.36, 0.66, n)) * smoothstep(1.15, 0.45, d);
}`;

  // ================================================================ tracer shaders

  const TRACER_STEP = `
out vec4 o; uniform sampler2D uState; uniform vec4 uEm[16];
uniform int uCount, uFrame; uniform float uDt, uAspect;
#include <hash>
${DYE_FLOW}
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(uState, c, 0);       // uv, age, life
  s.z += uDt;
  if (s.z > s.w || any(lessThan(s.xy, vec2(0.002))) || any(greaterThan(s.xy, vec2(0.998)))) {
    vec3 r = vec3(pcg3d(uvec3(c, uFrame))) / 4294967295.0;
    vec3 q = vec3(pcg3d(uvec3(c.yx + 977, uFrame))) / 4294967295.0;
    if ((c.x + c.y * ${TRW}) % 10 < 3) {   // seeding particles: born anywhere
      s = vec4(r.xy, 0.0, 1.0 + 2.5 * q.x);
    } else {                               // the rest leave the nozzles
      vec4 e = uEm[uCount > 0 ? int(r.x * float(uCount) * 0.999) : 0];
      float a = r.y * 6.2831853, rad = sqrt(r.z) * e.z;
      s = vec4((e.xy + rad * vec2(cos(a), sin(a))) / vec2(uAspect, 1.0), 0.0, 0.5 + 2.4 * q.x * q.x);
    }
  } else {
    s.xy += uDt * velUv(s.xy + 0.5 * uDt * velUv(s.xy));
  }
  o = s;
}`;

  const TRACER_VS = `
uniform sampler2D uState, uDye; uniform vec3 uPal[4]; uniform float uGain;
out vec3 vCol;
${DYE_FLOW}
void main() {
  int i = gl_VertexID >> 1, end = gl_VertexID & 1;
  vec4 s = texelFetch(uState, ivec2(i % ${TRW}, i / ${TRW}), 0);
  vec2 vel = velUv(s.xy);
  bool seeding = i % 10 < 3;
  vec2 p = s.xy - float(end) * vel * (seeding ? 0.038 : 0.022);
  vec4 d = textureLod(uDye, s.xy, 0.0);
  float h = d.x + d.y + d.z + d.w;
  float life = smoothstep(0.0, 0.25, s.z) * (1.0 - smoothstep(0.55, 1.0, s.z / s.w));
  float speed = length(vel * vec2(uGrid.x / uGrid.y, 1.0));            // screen heights per second
  if (seeding) {
    vCol = mix(uPal[0], uPal[1], fract(float(i) * 0.618)) * 0.22 * smoothstep(0.01, 0.35, speed) * (1.0 - 0.9 * smoothstep(0.05, 0.5, h));
  } else {
    vec4 w = d * d; w /= dot(w, vec4(1.0)) + 1e-4;
    vec3 col = w.x * uPal[0] + w.y * uPal[1] + w.z * uPal[2] + w.w * uPal[3];
    col = mix(uPal[0] * 0.7 + 0.1, col, clamp(h * 3.0, 0.0, 1.0));
    float spark = (i % 89 == 0) ? 9.0 : 1.0;
    // quiet over dense ink (which is already bright), loud at its edges and in open water
    vCol = col * spark * smoothstep(0.03, 0.6, speed) * (0.9 - 0.75 * smoothstep(0.15, 0.9, h));
  }
  vCol *= uGain * life * (end == 1 ? 0.1 : 1.0);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  const TRACER_FS = `
in vec3 vCol; out vec4 o;
void main() { o = vec4(vCol, 1.0); }`;

  // initial tracer positions, ages and lifetimes
  const SCATTER = `
out vec4 o;
#include <hash>
void main() {
  vec3 r = hash33(vec3(gl_FragCoord.xy, 7.0));
  o = vec4(r.xy, r.z * 2.0, 2.0 + r.z);
}`;

  // ================================================================ picture shader

  // Ink as a lit, translucent surface: thickness gives the normal, dye concentration the colour.
  const SHADE = `
in vec2 vUv; out vec4 o;
uniform sampler2D uDye; uniform vec2 uTexel; uniform vec3 uPal[4]; uniform float uGlow;
float thick(vec2 uv) { vec4 s = texture(uDye, uv); return s.x + s.y + s.z + s.w; }
float relief(float h) { return 1.0 - exp(-1.5 * h); }
void main() {
  vec4 s = texture(uDye, vUv);
  float h = s.x + s.y + s.z + s.w;
  // surface normal from the ink thickness, at two scales
  vec2 e1 = uTexel * 1.5, e2 = uTexel * 6.0;
  vec2 g1 = vec2(relief(thick(vUv + vec2(e1.x, 0.0))) - relief(thick(vUv - vec2(e1.x, 0.0))),
                 relief(thick(vUv + vec2(0.0, e1.y))) - relief(thick(vUv - vec2(0.0, e1.y))));
  vec2 g2 = vec2(relief(thick(vUv + vec2(e2.x, 0.0))) - relief(thick(vUv - vec2(e2.x, 0.0))),
                 relief(thick(vUv + vec2(0.0, e2.y))) - relief(thick(vUv - vec2(0.0, e2.y))));
  vec3 n = normalize(vec3(-(g1 * 2.2 + g2 * 2.6), 1.0));

  // the dominant species wins, so crossing streams stay clean instead of averaging to grey
  vec4 w = s * s * s; w /= dot(w, vec4(1.0)) + 1e-6;
  vec3 ink = w.x * uPal[0] + w.y * uPal[1] + w.z * uPal[2] + w.w * uPal[3];
  float body = 1.0 - exp(-1.7 * h);

  const vec3 L1 = normalize(vec3(-0.55, 0.62, 0.5)), L2 = normalize(vec3(0.75, -0.4, 0.42));
  float diff = clamp(dot(n, L1) * 0.75 + 0.3, 0.0, 1.2);
  float spec = pow(max(dot(n, normalize(L1 + vec3(0.0, 0.0, 1.0))), 0.0), 48.0);
  float rim = pow(max(dot(n, normalize(L2 + vec3(0.0, 0.0, 1.0))), 0.0), 18.0);
  // thicker ink between here and the key light casts a soft shadow
  float toward = relief(thick(vUv + L1.xy * uTexel * 16.0));
  float shadow = 1.0 - 0.7 * clamp((toward - relief(h)) * 2.0, 0.0, 1.0);

  vec3 col = ink * body * body * (0.1 + 0.8 * diff) * shadow;
  // glowing interfaces
  col += ink * length(g1) * 1.3 * smoothstep(0.02, 0.2, h);
  // the densest filaments burn past 1.0 toward white
  float hot = smoothstep(0.85, 1.7, h);
  col += ink * hot * 1.1 + vec3(1.0, 0.9, 0.82) * hot * hot * 0.22;
  // the fourth species is the light source of the picture
  col += uPal[3] * w.w * smoothstep(0.25, 1.1, h) * 0.9;
  float wet = smoothstep(0.04, 0.45, h);
  col += (mix(ink, vec3(1.0), 0.65) * spec * 0.75 + mix(uPal[2], uPal[1], 0.5) * rim * 0.4) * wet;
  // near-black water with a little depth
  float r = length((vUv - 0.5) * vec2(1.4, 1.0));
  col += vec3(0.0007, 0.0012, 0.0032) * max(0.0, 1.0 - r);
  o = vec4(col * uGlow, 1.0);
}`;

  // ================================================================ palette

  const C = {
    cyan: [0.0, 0.6, 1.0], indigo: [0.2, 0.06, 1.0], magenta: [1.0, 0.03, 0.4], azure: [0.02, 0.36, 1.0],
    violet: [0.46, 0.04, 1.0], rose: [1.0, 0.05, 0.25], teal: [0.0, 0.85, 0.66], amber: [1.0, 0.42, 0.02],
    crimson: [0.92, 0.015, 0.14], gold: [1.0, 0.6, 0.07], pearl: [0.82, 0.9, 1.0], ivory: [1.0, 0.9, 0.74],
  };
  // [local time, the colours of the four species]
  const PALETTES = [
    [2.6, [C.cyan, C.indigo, C.magenta, C.pearl]],     // collapse
    [3.6, [C.azure, C.violet, C.rose, C.pearl]],       // duel
    [5.4, [C.azure, C.violet, C.rose, C.pearl]],
    [6.2, [C.teal, C.azure, C.magenta, C.ivory]],      // ∇·u = 0
    [7.95, [C.teal, C.azure, C.magenta, C.ivory]],
    [8.6, [C.amber, C.crimson, C.teal, C.ivory]],      // detonation and orbit
    [11.8, [C.amber, C.crimson, C.teal, C.ivory]],
    [12.5, [C.gold, C.magenta, C.indigo, C.ivory]],    // the motif returns
    [13.8, [C.gold, C.magenta, C.indigo, C.ivory]],
    [15.0, [C.gold, C.rose, C.violet, C.ivory]],       // singularity
  ];
  function palette(t, loop) {
    let i = 0;
    while (i < PALETTES.length - 2 && t > PALETTES[i + 1][0]) i++;
    const [t0, a] = PALETTES[i], [t1, b] = PALETTES[i + 1];
    const k = smoothstep(t0, t1, t);
    const out = new Float32Array(12);
    for (let s = 0; s < 4; s++) {
      const from = s < 3 ? (s + loop) % 3 : 3;          // later loops deal the same colours differently
      for (let c = 0; c < 3; c++) out[s * 3 + c] = lerp(a[from][c], b[from][c], k);
    }
    return out;
  }

  // After the 16 s act the sandbox keeps cycling through the later movements.
  const LOOP_FROM = 2.7, LOOP = 16 - LOOP_FROM;
  const showTime = (t) => (t < 16 ? t : LOOP_FROM + ((t - 16) % LOOP));
  const loopIndex = (t) => (t < 16 ? 0 : 1 + Math.floor((t - 16) / LOOP));

  // ================================================================ glyphs for the set piece

  // "∇·u = 0" as hand-drawn strokes (no font needed); units of the glyph height, baseline at y = 0.
  const EQUATION = [
    { w: 0.94, gap: 0.24, lw: 0.13, path: (c) => { c.moveTo(0, -1); c.lineTo(0.94, -1); c.lineTo(0.47, 0); c.closePath(); } },
    { w: 0.18, gap: 0.24, lw: 0.13, path: (c) => c.arc(0.09, -0.46, 0.04, 0, TAU) },
    {
      w: 0.55, gap: 0.42, lw: 0.17,
      path: (c) => {
        c.moveTo(0, -0.68); c.lineTo(0, -0.25); c.bezierCurveTo(0, -0.07, 0.11, 0, 0.26, 0);
        c.bezierCurveTo(0.43, 0, 0.55, -0.13, 0.55, -0.3); c.moveTo(0.55, -0.68); c.lineTo(0.55, -0.02);
      },
    },
    { w: 0.62, gap: 0.42, lw: 0.12, path: (c) => { c.moveTo(0, -0.64); c.lineTo(0.62, -0.64); c.moveTo(0, -0.34); c.lineTo(0.62, -0.34); } },
    { w: 0.62, gap: 0, lw: 0.13, path: (c) => c.ellipse(0.32, -0.5, 0.31, 0.5, 0, 0, TAU) },
  ];

  // Mask texture for a word: red = fill, green = wide halo, blue = softened fill (for the outline).
  // Returns {tex, span: [left, right] in uv, centres: glyph centres, height units from screen centre}.
  function makeGlyphs(G, aspect, kind) {
    const H = 864, W = Math.round(H * aspect);
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const c = canvas.getContext('2d');
    c.fillStyle = '#000';
    c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'lighter';
    c.lineCap = 'round';
    c.lineJoin = 'round';
    const mid = 0.45 * H;                   // a little above centre, clear of the title card
    const passes = [['#f00', 0, 1], ['#00f', 3, 1], ['#0f0', Math.round(H * 0.03), 2.4]];   // colour, blur px, fattening
    // WebKit has no canvas filter, and notches round joins under 'lighter'. There each layer is painted on a
    // scratch canvas and added across, a blurred one as the shadow of a copy drawn off-canvas.
    const scratch = 'filter' in CanvasRenderingContext2D.prototype ? null
      : Object.assign(document.createElement('canvas'), { width: W, height: H }).getContext('2d');
    const layer = (color, blur, paint) => {
      const g = scratch || c;
      g.save();
      if (scratch) g.clearRect(0, 0, W, H);
      else if (blur) g.filter = `blur(${blur}px)`;
      g.lineCap = g.lineJoin = 'round';
      g.strokeStyle = g.fillStyle = color;
      paint(g);
      g.restore();
      if (!scratch) return;
      c.save();
      if (blur) { c.shadowColor = color; c.shadowBlur = 2 * blur; c.shadowOffsetX = 2 * W; }
      c.drawImage(scratch.canvas, blur ? -2 * W : 0, 0);
      c.restore();
    };
    const centres = [];
    const centre = (x) => centres.push([(x - W / 2) / H, (H / 2 - mid) / H]);
    let left, right;
    if (kind === 'equation') {
      const S = Math.min(0.26, (aspect * 0.8) / 4.3) * H;
      const total = EQUATION.reduce((n, g) => n + g.w + g.gap, 0) * S;
      left = (W - total) / 2 / W;
      right = 1 - left;
      for (const [color, blur, fat] of passes) {
        layer(color, blur, (g) => {
          let x = (W - total) / 2;
          for (const e of EQUATION) {
            g.save();
            g.translate(x, mid + 0.5 * S);
            g.scale(S, S);
            g.lineWidth = e.lw * fat;
            g.beginPath();
            e.path(g);
            g.stroke();
            g.restore();
            if (!blur) centre(x + (e.w * S) / 2);
            x += (e.w + e.gap) * S;
          }
        });
      }
    } else {
      const S = Math.min(0.36, (aspect * 0.8) / 3.4) * H;
      const font = `800 ${S}px "Helvetica Neue", Helvetica, Arial, sans-serif`;
      c.font = font;
      const letters = [...'FLOW'];
      const widths = letters.map((l) => c.measureText(l).width);
      const spacing = 0.09 * S;
      const total = widths.reduce((a, b) => a + b, 0) + spacing * 3;
      left = (W - total) / 2 / W;
      right = 1 - left;
      for (const [color, blur, fat] of passes) {
        // fill and outline are separate layers so that where they overlap they add
        for (const op of ['fillText', 'strokeText']) {
          layer(color, blur, (g) => {
            g.font = font;
            g.textBaseline = 'middle';
            g.lineWidth = fat > 1 ? 0.12 * S : 0.001;
            let x = (W - total) / 2;
            letters.forEach((l, i) => {
              g[op](l, x, mid);
              if (!blur && op === 'fillText') centre(x + widths[i] / 2);
              x += widths[i] + spacing;
            });
          });
        }
      }
    }
    return { tex: G.canvasTexture(canvas), span: [left, right], centres };
  }

  // ================================================================ choreography

  // Collects one step's emitters. Positions in screen-height units, velocities in heights/s.
  function createCue() {
    const list = () => ({ n: 0, A: new Float32Array(4 * MAX_SPLATS), B: new Float32Array(4 * MAX_SPLATS), C: new Float32Array(4 * MAX_SPLATS) });
    const vel = list(), ink = list();
    const src = { n: 0, data: new Float32Array(4 * 8) };
    const em = { n: 0, data: new Float32Array(4 * 16) };
    const push = (to, a, b, c) => {
      if (to.n >= MAX_SPLATS) return;
      to.A.set(a, to.n * 4);
      to.B.set(b, to.n * 4);
      to.C.set(c, to.n * 4);
      to.n++;
    };
    return {
      vel, ink, src, em,
      clear() { vel.n = ink.n = src.n = em.n = 0; src.data.fill(0); },
      // blend velocity along the segment toward (vx, vy) with per-step weight w
      jet(x0, y0, x1, y1, vx, vy, w, r) { if (w > 1e-4) push(vel, [x0, y0, x1, y1], [vx, vy, w, 0], [r, 0, 0, 0]); },
      // a vortex adding up to s of tangential velocity this step (positive = counter-clockwise)
      swirl(x, y, s, r) { if (s !== 0) push(vel, [x, y, x, y], [s, 0, 0, 0], [r, 2, 0, 0]); },
      dye(x0, y0, x1, y1, species, level, r, freq, angle, phase) {
        if (level <= 0.001) return;
        const s = [0, 0, 0, 0];
        s[species] = level;
        push(ink, [x0, y0, x1, y1], s, [r, freq, angle, phase]);
      },
      // volume source: the fluid expands at `rate` 1/s (the projection keeps that divergence)
      source(x, y, r, rate) { if (src.n < 8 && rate !== 0) src.data.set([x, y, r, rate], 4 * src.n++); },
      tracers(x, y, r) { if (em.n < 16) em.data.set([x, y, r, 0], 4 * em.n++); },
    };
  }

  const pulseAt = (t) => Math.exp(-9 * (((t % BEAT) + BEAT) % BEAT));      // attack on each beat
  const inWindow = (t, a, b, ramp = 0.35) => smoothstep(a, a + ramp, t) * (1 - smoothstep(b - ramp, b, t));
  const burstAt = (t, at, len = 0.1) => (t >= at && t < at + len ? 1 - (t - at) / len : 0);

  // A directed nozzle that moved from `from` to `to` during this step.
  function nozzle(cue, from, to, angle, speed, species, o) {
    cue.jet(from[0], from[1], to[0], to[1], Math.cos(angle) * speed, Math.sin(angle) * speed, o.grip, o.radius);
    cue.dye(from[0], from[1], to[0], to[1], species, o.level, o.ink, o.freq, angle, o.phase);
    cue.tracers(to[0], to[1], o.radius);
  }

  // a smooth spot of the light-giving species
  const glint = (cue, x, y, level, r, seed) => cue.dye(x, y, x, y, 3, level, r, 0.6, seed * 2.4, seed * 7.3);

  // A short, hard puff of ink: the flow rolls it up into a mushroom-shaped vortex pair.
  function puff(cue, x, y, angle, r, speed, species, w, seed) {
    const dx = Math.cos(angle) * r, dy = Math.sin(angle) * r;
    cue.jet(x - dx, y - dy, x + dx, y + dy, (dx / r) * speed, (dy / r) * speed, 0.5 * w, 0.8 * r);
    cue.dye(x - dx, y - dy, x, y, species, 0.7 * w, 0.95 * r, 0.6, angle, seed);     // faint until it rolls up
  }

  // I. A rotating ring of jets collapsing into a spiral.
  function ringCollapse(cue, t, dt, c, kx, env, punch) {
    const N = 10;
    for (let k = 0; k < N; k++) {
      const at = (s) => {
        const th = (k / N) * TAU + 0.55 * s + 0.3;
        const R = 0.39 - 0.18 * smoothstep(0, 2.9, s);
        return [c[0] + kx * 1.18 * R * Math.cos(th), c[1] + R * Math.sin(th), th];
      };
      const p = at(t), q = at(t - dt);
      const species = k % 2 === 0 ? 0 : k % 5 === 1 ? 2 : 1;
      nozzle(cue, q, p, p[2] + Math.PI - 0.55, (0.42 + 0.45 * punch) * env, species,
        { grip: 0.22 * env, radius: 0.02, level: 1.05 * env, ink: 0.0125, freq: 2.8, phase: k * 7.3 + t * 2.1 });
    }
    // an inner ring sprays outward with the opposite twist; the two layers shear into a mandala
    const inner = env * (1 - smoothstep(-0.3, 0.3, t));
    for (let k = 0; k < 5 && inner > 0; k++) {
      const at = (s) => {
        const th = (k / 5) * TAU - 0.9 * s;
        return [c[0] + 0.07 * Math.cos(th), c[1] + 0.07 * Math.sin(th), th];
      };
      const p = at(t), q = at(t - dt);
      nozzle(cue, q, p, p[2] + 0.45, (0.55 + 0.5 * punch) * inner, k % 2 ? 2 : 0,
        { grip: 0.2 * inner, radius: 0.015, level: 0.62 * inner, ink: 0.0065, freq: 2.2, phase: 50 + k * 9 + t * 2.3 });
    }
    cue.swirl(c[0], c[1], 0.3 * dt * env, 0.13);
    glint(cue, c[0], c[1], env * 1.2 * punch * punch, 0.007, t);
    // each kick the heart expands the fluid around it, blowing the pooled ink into shells
    const beat = t > 0.4 ? burstAt(t % BEAT, 0, 0.09) * env : 0;
    if (beat > 0) cue.source(c[0], c[1], 0.055, 14 * beat);
  }

  // II. Two jets from the edges collide and roll up into vortex pairs; a third cuts in from above.
  function duel(cue, t, dt, aspect, env, punch) {
    const left = (s) => [0.1 * aspect, 0.59 + 0.035 * Math.sin(2.3 * s)];
    const right = (s) => [0.93 * aspect, 0.56 - 0.035 * Math.sin(2.3 * s)];
    const speed = (1.45 + 0.85 * punch) * env;
    nozzle(cue, left(t - dt), left(t), 0.09 * Math.sin(2.9 * t), speed, 0,
      { grip: 0.34 * env, radius: 0.031, level: 1.15 * env, ink: 0.021, freq: 3.6, phase: t * 3.1 });
    nozzle(cue, right(t - dt), right(t), Math.PI - 0.09 * Math.sin(3.3 * t), speed, 2,
      { grip: 0.34 * env, radius: 0.031, level: 1.15 * env, ink: 0.021, freq: 3.6, phase: 40 + t * 3.1 });
    const late = env * smoothstep(4.0, 4.6, t);             // once the head-on collision has bloomed
    const top = [aspect * 0.62 + 0.14 * Math.sin(t * 1.7), 0.97];
    nozzle(cue, top, top, -Math.PI / 2 + 0.35 * Math.sin(t * 2.7), 0.7 * late, 1,
      { grip: 0.2 * late, radius: 0.017, level: 0.85 * late, ink: 0.012, freq: 2.4, phase: 80 + t * 2.4 });
    const hub = [aspect * 0.52, 0.58];
    for (let k = 0; k < 2; k++) {
      const th = 2.1 * t + k * Math.PI;
      cue.swirl(hub[0] + 0.3 * Math.cos(th), hub[1] + 0.22 * Math.sin(th), (k ? -1 : 1) * 1.2 * dt * late, 0.055);
    }
    // after the impact the interface breathes on the beat
    const b = burstAt(t % BEAT, 0, 0.09) * late;
    if (b > 0) cue.source(hub[0], hub[1], 0.045, 6 * b);
  }

  // III. The crash: every glyph takes a blast and its own unequal pair of vortices.
  function detonate(cue, t, dt, c, word, seed) {
    const r = mulberry32(seed);
    const blast = burstAt(t, 8.0, 0.14);
    word.centres.forEach(([gx, gy], i) => {
      const x = c[0] + gx, y = c[1] + gy;
      if (blast > 0) cue.source(x, y, 0.045 + 0.02 * r(), (14 + 12 * r()) * blast);
      for (let j = 0; j < 2; j++) {
        const sign = (i + j) % 2 ? 1 : -1;
        const sx = x + (r() - 0.5) * 0.12, sy = y + (j ? 0.1 : -0.1) * (0.5 + r());
        const radius = 0.032 + 0.05 * r() * r(), power = 2.5 + 6 * r(), life = 0.2 + 0.4 * r();
        cue.swirl(sx, sy, sign * power * dt * burstAt(t, 8.0, life), radius);
      }
      cue.tracers(x, y, 0.09);
    });
    for (let k = 0; k < 6; k++) {
      const x = c[0] + (r() - 0.5) * 1.15, y = c[1] + (r() - 0.5) * 0.42;
      cue.swirl(x, y, (k % 2 ? 1 : -1) * (2 + 4 * r()) * dt * burstAt(t, 8.02 + 0.2 * r(), 0.45), 0.03 + 0.03 * r());
    }
    const e = inWindow(t, 7.97, 8.75, 0.12);
    const lo = [c[0] - 0.72, 0.16], hi = [c[0] + 0.72, 0.9];
    cue.jet(lo[0], lo[1], lo[0] + 0.1, lo[1] + 0.07, 1.6 * e, 0.95 * e, 0.3 * e, 0.035);
    cue.jet(hi[0], hi[1], hi[0] - 0.1, hi[1] - 0.07, -1.6 * e, -0.95 * e, 0.3 * e, 0.035);
  }

  // IV. Four nozzles orbit and spray backwards like garden sprinklers, drawing spiral arms.
  // They reverse when the motif returns at 12 s.
  function orbit(cue, t, dt, c, kx, env, punch) {
    const phase = (s) => (s < 12 ? 1.9 * (s - 8) : 7.6 - 2.2 * (s - 12));
    const sense = t < 12 ? 1 : -1;
    for (let k = 0; k < 4; k++) {
      const at = (s) => {
        const th = phase(s) + (k * TAU) / 4;
        const R = 0.33 + 0.06 * Math.sin(2.7 * s + k * 2) + 0.009 * Math.sin(29 * s + k * 1.9);
        return [c[0] + kx * 1.45 * R * Math.cos(th), c[1] + R * Math.sin(th), th];
      };
      const p = at(t), q = at(t - dt);
      const cos = Math.cos(p[2]), sin = Math.sin(p[2]);
      const angle = Math.atan2(-0.8 * sin - 0.6 * sense * cos, -0.8 * cos + 0.6 * sense * sin) + 0.4 * Math.sin(19 * t + k * 4);
      nozzle(cue, q, p, angle, (0.75 + 0.55 * punch) * env, [0, 1, 2, 1][k],
        { grip: 0.27 * env, radius: 0.025, level: 0.95 * env, ink: 0.0145, freq: 3.4, phase: k * 23 + t * 2.8 });
    }
    cue.swirl(c[0], c[1], sense * 1.0 * dt * env, 0.19);
    cue.dye(c[0], c[1], c[0], c[1], 3, env * (0.2 + 0.7 * punch), 0.017, 3, t * 9, t * 5);   // pale core, on the kick
  }

  // V. A wide ring collapses into one bright vortex; the tom fill lands as bursts.
  // The nozzles counter-rotate against their own jets, so each one unspools a long spiral arm.
  const TOMS = [14.125, 14.625, 15.0, 15.25, 15.5, 15.625, 15.75, 15.875];
  function singularity(cue, t, dt, c, kx, env, punch) {
    const N = 9;
    const collapse = (s) => smoothstep(0, 1, (s - 13.9) / 1.9);
    const u = collapse(t);
    // Thin, faint ink while the ring is wide: at full strength the nozzle heads read as blunt
    // bright sticks scattered over the frame.
    const level = 0.88 * env * smoothstep(14.5, 15.5, t);
    for (let k = 0; k < N; k++) {
      const at = (s) => {
        const v = collapse(s);
        const th = (k / N) * TAU - 1.3 * (s - 13.9);
        const R = lerp(0.56, 0.15, v) + 0.013 * Math.sin(31 * s + k * 2.3);    // the wobble crinkles each thread
        return [c[0] + kx * lerp(1.45, 1, v) * R * Math.cos(th), c[1] + R * Math.sin(th), th];
      };
      const p = at(t), q = at(t - dt);
      nozzle(cue, q, p, p[2] + Math.PI - 0.75 + 0.5 * Math.sin(17 * t + k * 4), (0.75 + 0.35 * punch + 0.35 * u) * env, k % 3,
        { grip: 0.24 * env, radius: 0.019, level, ink: 0.0092 * (0.65 + 0.35 * u), freq: 2.6, phase: k * 11 + t * 2.2 });
    }
    cue.swirl(c[0], c[1], 2.4 * dt * env * u, 0.17);
    // The orbit's pale core holds the eye while the ring is still wide, then lets go so that
    // the last tom lands in a dark centre.
    cue.dye(c[0], c[1], c[0], c[1], 3, env * (0.3 + 0.5 * punch) * (1 - smoothstep(14.6, 15.1, t)), 0.017, 3, t * 9, t * 5);
    TOMS.forEach((hit, i) => {
      const last = i === TOMS.length - 1;
      const b = burstAt(t, hit, last ? 0.14 : 0.08);
      if (b <= 0) return;
      const R = last ? 0 : 0.34 * (1 - i / 9), a = i * 2.4;
      const x = c[0] + kx * R * Math.cos(a), y = c[1] + R * Math.sin(a);
      cue.source(x, y, last ? 0.06 : 0.035, (last ? 34 : 9) * b);
      if (last) glint(cue, x, y, 1.0, 0.022, i);       // a small hot core; the bloom makes the halo
      else puff(cue, x, y, a + 0.6, 0.022, 1.7, 3, b, i * 5.3);
      cue.tracers(x, y, last ? 0.1 : 0.05);
    });
  }

  // Fill `cue` for one step and return the global settings of the moment.
  function choreograph(cue, ctx, aspect, glyphs, punch) {
    const real = ctx.t, dt = ctx.dt, t = showTime(real);
    const kx = Math.min(1, aspect / 1.6);
    const mid = [aspect / 2, 0.5];
    const out = { drag: 0.12, eps: 9, decay: 0.3, floor: 0.012, stamp: 0, reveal: 0, clear: 0, hold: 0, word: null };

    const a = real < 3.4 ? 1 - smoothstep(2.6, 3.2, t) : 0;
    if (a > 0) ringCollapse(cue, t, dt, [mid[0] + 0.19 * kx, 0.57], kx, a, punch);
    const impact = real < 1 ? burstAt(t, 0, 0.12) : 0;                       // the act opens on a hit
    if (impact > 0) cue.source(mid[0] + 0.19 * kx, 0.57, 0.07, 9 * impact);

    const b = inWindow(t, 2.7, 5.75);
    if (b > 0) duel(cue, t, dt, aspect, b, punch);
    out.decay += 0.9 * inWindow(t, 2.7, 3.9);               // flush the rosette out of the duel's way
    out.drag += 2.5 * inWindow(t, 2.5, 3.4, 0.25);          // and brake its spin so the jets meet head on

    // ∇·u = 0 condenses out of the ink, holds, and is torn apart on the crash
    if (t >= 5.4 && t < 8.8) {
      out.word = glyphs[loopIndex(real) % 2];
      // the glyphs start growing while the old ink is still lit, which is then cleared from behind them
      out.clear = t < 8 ? 4.0 * smoothstep(5.75, 6.7, t) : 0;
      out.drag = 0.12 + 5 * inWindow(t, 5.5, 8.0, 0.2);
      out.stamp = t >= 5.45 && t < 7.96 ? 0.15 : 0;
      out.reveal = smoothstep(5.5, 6.7, t);
      if (t < 7.96) { out.hold = 0.6 * smoothstep(5.5, 6.1, t); out.eps = 2; }
    }
    if (t >= 7.97 && t < 8.8 && out.word) {
      detonate(cue, t, dt, mid, out.word, 8 + loopIndex(real));
      out.eps = 14;
    }

    const d = inWindow(t, 8.3, 14.2);
    if (d > 0) {
      orbit(cue, t, dt, mid, kx, d, punch);
      // a burst on every beat until 12.8, scattered deterministically around the centre
      const r = mulberry32(Math.floor(t / BEAT) * 7919 + loopIndex(real) * 31);
      const angle = r() * TAU, rad = 0.18 + 0.26 * r();
      const bx = mid[0] + kx * 1.4 * rad * Math.cos(angle), by = mid[1] + rad * Math.sin(angle);
      const k = t < 12.8 ? burstAt(t % BEAT, 0, 0.09) * d : 0;
      if (k > 0) {
        cue.source(bx, by, 0.035, 12 * k);
        puff(cue, bx, by, angle + (r() - 0.5) * 2, 0.02, 1.4, Math.floor(r() * 3), k, r() * 40);
        cue.tracers(bx, by, 0.05);
      }
    }

    out.decay += 0.45 * smoothstep(12.8, 13.6, t);   // old ink fades: the frame clears for the collapse
    if (t >= 13.8) {
      const e = smoothstep(13.8, 14.2, t) * (real < 16 ? 1 : 1 - smoothstep(15.7, 16, t));
      singularity(cue, t, dt, mid, kx, e, punch);
      out.eps = 9 + 2 * e;
    }
    return out;
  }

  // The drag brush: a jet along the stroke, ink that cycles species, and a counter-rotating pair.
  // The fluid is pushed slower than the cursor moves, so the ink stays behind as a stroke.
  function brush(cue, ctx, aspect) {
    const p = ctx.input;
    if (!p.down) return;
    const x = p.x * aspect, y = p.y;
    const x0 = (p.x - p.dx) * aspect, y0 = p.y - p.dy;
    let vx = (p.dx * aspect) / ctx.dt, vy = p.dy / ctx.dt;
    const speed = Math.hypot(vx, vy);
    const cap = Math.min(1, 2.2 / (speed + 1e-6));
    vx *= cap; vy *= cap;
    const species = Math.floor(ctx.t * 1.3) % 3;
    const angle = speed > 0.02 ? Math.atan2(vy, vx) : ctx.t * 3.0;
    if (speed > 0.02) {
      cue.jet(x0, y0, x, y, 0.55 * vx, 0.55 * vy, 0.6, 0.042);
      const nx = -Math.sin(angle), ny = Math.cos(angle);
      const s = Math.min(1.2, speed) * 4.5 * ctx.dt;
      cue.swirl(x + nx * 0.055, y + ny * 0.055, -s, 0.03);
      cue.swirl(x - nx * 0.055, y - ny * 0.055, s, 0.03);
    } else {
      cue.swirl(x, y, 2.2 * ctx.dt, 0.05);
    }
    cue.dye(x0, y0, x, y, species, 1.45, 0.033, 3.5, angle, ctx.t * 4);
    cue.dye(x0, y0, x, y, 3, 0.75, 0.01, 2.0, angle, ctx.t * 7);
    cue.tracers(x, y, 0.04);
    if (p.pressed) cue.source(x, y, 0.035, 25);
  }

  // ================================================================ the scene

  EM.scene({
    id: 'flow',
    title: 'Flow',
    tagline: 'Ink in a Navier–Stokes fluid, solved as you watch.',
    math: '\\partial_t\\mathbf{u} + (\\mathbf{u}\\cdot\\nabla)\\mathbf{u} = -\\nabla p + \\nu\\nabla^2\\mathbf{u} + \\mathbf{f}, \\quad \\nabla\\cdot\\mathbf{u} = s',
    facts: [
      'Stable fluids on a staggered (MAC) grid, 288 cells high',
      'MacCormack advection with RK2 backtrace and limiter',
      'Warm-started multigrid: ∇·u = s (bursts on the beat)',
      'Vorticity confinement restores the small swirls',
      'Four dye species; colour is chosen only at render time',
      '131,072 tracer particles ride the same velocity field',
    ],
    controls: 'drag to stir and pour ink',
    post: { bloom: 0.85, exposure: 1.05, vignette: 0.32, grain: 0.022, aberration: 0.001 },

    create(G, env) {
      const gl = G.gl;
      const prog = (fs, name, vertex) => G.program(fs, { name: `flow-${name}`, vertex });
      const P = {
        advHat: prog(ADVECT_HAT, 'advect-hat'), advFix: prog(ADVECT_FIX, 'advect-fix'),
        curl: prog(CURL, 'curl'), forces: prog(FORCES, 'forces'), rhs: prog(RHS, 'rhs'), residual: prog(RESIDUAL, 'residual'),
        smooth: prog(SMOOTH, 'smooth'), restrict: prog(RESTRICT, 'restrict'), prolong: prog(PROLONG, 'prolong'),
        project: prog(PROJECT, 'project'), dyeHat: prog(DYE_HAT, 'dye-hat'), dyeFix: prog(DYE_FIX, 'dye-fix'),
        splatVel: prog(SPLAT_VEL, 'splat-vel', SPLAT_VS), splatDye: prog(SPLAT_DYE, 'splat-dye', SPLAT_VS),
        trStep: prog(TRACER_STEP, 'tracer-step'), trDraw: prog(TRACER_FS, 'tracers', TRACER_VS),
        shade: prog(SHADE, 'shade'),
        copy: prog('in vec2 vUv; out vec4 o; uniform sampler2D uTex; void main() { o = texture(uTex, vUv); }', 'copy'),
        scatter: prog(SCATTER, 'scatter'),
      };
      const velFmt = G.ext.floatBlend ? 'rg32f' : 'rg16f';
      const cfg = { vcycles: 2, pre: 2, post: 2, coarse: 8 };     // pressure solver effort
      const cue = createCue();
      let S = null;          // simulation targets
      let glyphs = null;     // [equation, word]
      let step = 0;

      const move = (from, to) => G.quad(P.copy, { uTex: from }, to);

      // ---- allocation ----------------------------------------------------
      function alloc(w, h) {
        const aspect = w / h;
        const nx = Math.max(160, 32 * Math.round((NY * aspect) / 32)), ny = NY;
        const dh = clamp(Math.round(h), 360, 1080), dw = Math.round(dh * aspect);
        const old = S;
        if (old && old.nx === nx && old.dw === dw && old.dh === dh) { old.aspect = aspect; return; }
        const levels = [];
        for (let l = 0; l < LEVELS; l++) {
          const lw = nx >> l, lh = ny >> l;
          levels.push({ p: G.pingpong(lw, lh, { format: 'r32f' }), b: G.target(lw, lh, { format: 'r32f' }) });
        }
        const velTarget = () => G.target(nx, ny, { format: velFmt });
        const dyeTarget = () => G.target(dw, dh, { format: 'rgba16f' });
        const trTarget = () => G.target(TRW, TRH, { format: 'rgba32f', filter: 'nearest' });
        S = {
          aspect, nx, ny, dw, dh, levels,
          vel: G.pingpong(nx, ny, { format: velFmt }),
          velHat: velTarget(),
          curl: G.target(nx, ny, { format: 'r32f' }),
          residual: G.target(nx, ny, { format: 'rg32f' }),
          dye: G.pingpong(dw, dh, { format: 'rgba16f' }),
          dyeHat: dyeTarget(),
          tracers: G.pingpong(TRW, TRH, { format: 'rgba32f', filter: 'nearest' }),
          init: { vel: velTarget(), p: G.target(nx, ny, { format: 'r32f' }), dye: dyeTarget(), tracers: trTarget() },
        };
        glyphs?.forEach((g) => g.tex.dispose());
        glyphs = [makeGlyphs(G, aspect, 'equation'), makeGlyphs(G, aspect, 'word')];
        if (old) {                       // keep the picture across a resize
          move(old.vel.read, S.vel.read);
          move(old.levels[0].p.read, S.levels[0].p.read);
          move(old.dye.read, S.dye.read);
          move(old.tracers.read, S.tracers.read);
          move(old.init.vel, S.init.vel);
          move(old.init.p, S.init.p);
          move(old.init.dye, S.init.dye);
          move(old.init.tracers, S.init.tracers);
          free(old);
        }
      }

      function free(s) {
        s.levels.forEach((l) => { l.p.dispose(); l.b.dispose(); });
        Object.values(s.init).forEach((t) => t.dispose());
        for (const k of ['vel', 'velHat', 'curl', 'residual', 'dye', 'dyeHat', 'tracers']) s[k].dispose();
      }

      // ---- solver --------------------------------------------------------
      function splat(program, list, target, blend, velocityScale) {
        if (!list.n) return;
        const B = velocityScale ? list.B.map((v, i) => (i % 4 < 2 ? v * velocityScale : v)) : list.B;
        G.draw(program, { uA: list.A, uB: B, uC: list.C, uAspect: S.aspect }, target,
          { mode: gl.TRIANGLE_STRIP, count: 4, instances: list.n, blend });
      }

      function smooth(level, times, omega = 0.8) {
        const L = S.levels[level];
        for (let i = 0; i < times; i++) {
          G.quad(P.smooth, { uP: L.p.read, uB: L.b, uOmega: omega }, L.p.write);
          L.p.swap();
        }
      }

      function vcycle(l) {
        if (l === S.levels.length - 1) { smooth(l, cfg.coarse, 1.0); return; }
        const L = S.levels[l], coarse = S.levels[l + 1];
        smooth(l, cfg.pre);
        G.quad(P.restrict, { uP: L.p.read, uB: L.b }, coarse.b);
        G.clear(coarse.p.read);
        vcycle(l + 1);
        G.quad(P.prolong, { uP: L.p.read, uE: coarse.p.read }, L.p.write);
        L.p.swap();
        smooth(l, cfg.post);
      }

      // source uniforms in cell units, with the mean that keeps the closed box solvable
      function sources() {
        const data = new Float32Array(cue.src.data);
        let mean = 0;
        for (let i = 0; i < cue.src.n; i++) {
          data[4 * i] *= S.ny; data[4 * i + 1] *= S.ny; data[4 * i + 2] *= S.ny;
          mean += data[4 * i + 3] * Math.PI * data[4 * i + 2] * data[4 * i + 2];
        }
        return { uSrc: data, uSrcMean: mean / (S.nx * S.ny) };
      }
      const measureResidual = () => G.quad(P.residual, { uVel: S.vel.read, uB: S.levels[0].b, ...sources() }, S.residual);

      function solveVelocity(t, dt, energy, out) {
        const grid = [S.nx, S.ny];
        // 1. self-advection
        G.quad(P.advHat, { uVel: S.vel.read, uGrid: grid, uDt: dt }, S.velHat);
        G.quad(P.advFix, { uVel: S.vel.read, uHat: S.velHat, uGrid: grid, uDt: dt }, S.vel.write);
        S.vel.swap();
        // 2. forces: emitters, vorticity confinement, viscosity
        splat(P.splatVel, cue.vel, S.vel.read, 'premult', S.ny);
        G.quad(P.curl, { uVel: S.vel.read }, S.curl);
        G.quad(P.forces, {
          uVel: S.vel.read, uCurl: S.curl, uWord: (out.word || glyphs[0]).tex, uDt: dt,
          uEps: out.eps * (1 + 0.4 * energy), uNu: 0.6, uDrag: out.drag, uTime: t, uAmbient: 7.0, uHold: out.hold,
        }, S.vel.write);
        S.vel.swap();
      }

      function project() {
        const top = S.levels[0];
        G.quad(P.rhs, { uVel: S.vel.read, ...sources() }, top.b);
        for (let i = 0; i < cfg.vcycles; i++) vcycle(0);
        G.quad(P.project, { uVel: S.vel.read, uP: top.p.read }, S.vel.write);
        S.vel.swap();
      }

      function advectDye(t, dt, out) {
        const grid = [S.nx, S.ny];
        G.quad(P.dyeHat, { uDye: S.dye.read, uVel: S.vel.read, uGrid: grid, uDt: dt }, S.dyeHat);
        const word = out.word || glyphs[0];
        G.quad(P.dyeFix, {
          uDye: S.dye.read, uHat: S.dyeHat, uVel: S.vel.read, uWord: word.tex, uGrid: grid, uDt: dt,
          uDecay: Math.exp(-dt * out.decay), uFloor: dt * out.floor, uStamp: out.stamp, uReveal: out.reveal,
          uClear: out.clear, uTime: t, uSpan: word.span,
        }, S.dye.write);
        S.dye.swap();
        splat(P.splatDye, cue.ink, S.dye.read, 'max');
      }

      function moveTracers(dt) {
        if (!cue.em.n) cue.tracers(S.aspect / 2, 0.5, 0.45);
        G.quad(P.trStep, {
          uState: S.tracers.read, uVel: S.vel.read, uGrid: [S.nx, S.ny], uEm: cue.em.data, uCount: cue.em.n,
          uFrame: step, uDt: dt, uAspect: S.aspect,
        }, S.tracers.write);
        S.tracers.swap();
      }

      function advance(ctx) {
        const punch = Math.max(0.75 * pulseAt(showTime(ctx.t)), ctx.audio.kick);
        cue.clear();
        const out = choreograph(cue, ctx, S.aspect, glyphs, punch);
        brush(cue, ctx, S.aspect);
        solveVelocity(ctx.t, ctx.dt, ctx.audio.energy, out);
        project();
        advectDye(ctx.t, ctx.dt, out);
        moveTracers(ctx.dt);
        step++;
      }

      // ---- initial state: a real 1.25 s pre-roll, simulated once and then restored ----
      function preroll() {
        for (const t of [S.vel.read, S.dye.read, S.levels[0].p.read]) G.clear(t);
        G.quad(P.scatter, {}, S.tracers.read);
        const quiet = { kick: 0, snare: 0, hat: 0, energy: 0 };
        const idle = { down: false, pressed: false, x: 0.5, y: 0.5, dx: 0, dy: 0 };
        step = 0;
        for (let i = 0; i < PREROLL; i++) advance({ t: (i - PREROLL) / 60, dt: 1 / 60, audio: quiet, input: idle });
        move(S.vel.read, S.init.vel);
        move(S.levels[0].p.read, S.init.p);
        move(S.dye.read, S.init.dye);
        move(S.tracers.read, S.init.tracers);
      }

      function restore() {
        move(S.init.vel, S.vel.read);
        move(S.init.p, S.levels[0].p.read);
        move(S.init.dye, S.dye.read);
        move(S.init.tracers, S.tracers.read);
        step = PREROLL;
      }

      // ---- residual divergence, read back without stalling ----------------
      const diag = { buf: gl.createBuffer(), size: 0, sync: null, pre: null, post: null };
      function requestDiag() {
        if (diag.sync) return;
        const n = S.nx * S.ny * 4;
        measureResidual();
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, diag.buf);
        diag.size = n;
        gl.bufferData(gl.PIXEL_PACK_BUFFER, n * 4, gl.STREAM_READ);     // orphan the old storage
        gl.bindFramebuffer(gl.FRAMEBUFFER, S.residual.fbo);
        gl.readPixels(0, 0, S.nx, S.ny, gl.RGBA, gl.FLOAT, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        diag.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
      }
      function pollDiag() {
        if (!diag.sync) return;
        const state = gl.clientWaitSync(diag.sync, 0, 0);
        if (state !== gl.ALREADY_SIGNALED && state !== gl.CONDITION_SATISFIED) return;
        gl.deleteSync(diag.sync);
        diag.sync = null;
        const data = new Float32Array(diag.size);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, diag.buf);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        let post = 0, pre = 0;
        for (let i = 0; i < data.length; i += 4) { post += data[i] * data[i]; pre += data[i + 1] * data[i + 1]; }
        diag.post = Math.sqrt(post / (data.length / 4));
        diag.pre = Math.sqrt(pre / (data.length / 4));
      }

      function draw(dst, ctx) {
        const t = showTime(ctx.t);
        const pal = palette(t, loopIndex(ctx.t));
        const flash = 1 + 0.14 * ctx.audio.kick + 0.6 * burstAt(t, 8.0, 0.35) + 0.5 * burstAt(t, 15.875, 0.3);
        G.quad(P.shade, { uDye: S.dye.read, uTexel: [1 / S.dw, 1 / S.dh], uPal: pal, uGlow: flash }, dst);
        G.draw(P.trDraw, {
          uState: S.tracers.read, uDye: S.dye.read, uVel: S.vel.read, uGrid: [S.nx, S.ny], uPal: pal,
          uGain: 0.11 * (1 + 0.8 * ctx.audio.hat),
        }, dst, { mode: gl.LINES, count: TRW * TRH * 2, blend: 'add' });
      }

      alloc(env.width, env.height);
      preroll();
      restore();

      // Measurement hooks for tools/test-flow.mjs.
      EM.flowProbe = {
        cfg,
        measure() {
          measureResidual();
          const stats = (data, ch) => {
            let sum = 0, max = 0;
            for (let i = ch; i < data.length; i += 4) { sum += data[i] * data[i]; max = Math.max(max, Math.abs(data[i])); }
            return { rms: Math.sqrt(sum / (data.length / 4)), max };
          };
          const res = G.read(S.residual), vel = G.read(S.vel.read);
          let nan = 0;
          for (const v of vel) if (!Number.isFinite(v)) nan++;
          return {
            grid: [S.nx, S.ny], dye: [S.dw, S.dh], nan,
            divPost: stats(res, 0), divPre: stats(res, 1), u: stats(vel, 0), v: stats(vel, 1),
            p: stats(G.read(S.levels[0].p.read), 0), curl: stats(G.read(S.curl), 0), ink: stats(G.read(S.dye.read), 0).max,
          };
        },
        // run one stage n times (timing is done by the caller)
        bench(stage, n, dst) {
          const out = { drag: 0.12, eps: 9, decay: 0.3, floor: 0.012, stamp: 0, reveal: 0, clear: 0, hold: 0, word: null };
          const ctx = { t: 9, dt: 1 / 60, audio: { kick: 0, hat: 0 } };
          for (let i = 0; i < n; i++) {
            if (stage === 'velocity') solveVelocity(9, 1 / 60, 0, out);
            else if (stage === 'pressure') project();
            else if (stage === 'dye') advectDye(9, 1 / 60, out);
            else if (stage === 'tracers') moveTracers(1 / 60);
            else if (stage === 'render') draw(dst, ctx);
          }
          // reading one texel of what the stage wrote last waits for all of its GPU work
          const wrote = { velocity: S.vel.read, pressure: S.vel.read, dye: S.dye.read, tracers: S.tracers.read, render: dst };
          G.read(wrote[stage], 0, 0, 1, 1);
        },
      };

      return {
        reset() {
          restore();
          diag.pre = diag.post = null;
        },
        resize(w, h) { alloc(w, h); },
        update(ctx) {
          advance(ctx);
          if (step % 30 === 0) { pollDiag(); requestDiag(); }
        },
        render: draw,
        post(ctx) {
          return { bloom: 0.85 + 0.3 * ctx.audio.kick, vignette: 0.32 + 0.22 * smoothstep(14, 15, showTime(ctx.t)) };
        },
        debug() {
          measureResidual();
          return [
            { label: `velocity (MAC, ${velFmt})`, tex: S.vel.read, mode: 'vec', scale: 1 / (0.6 * S.ny) },
            { label: 'pressure', tex: S.levels[0].p.read, mode: 'signed', scale: 0.0007 },
            { label: 'vorticity (curl u)', tex: S.curl, mode: 'signed', scale: 0.03 },
            { label: '∇·u − s left after projection, ×5', tex: S.residual, mode: 'signed', scale: 5 },
          ];
        },
        stats() {
          pollDiag();
          const fmt = (x) => (x === null ? '…' : x.toExponential(1));
          return [
            `velocity ${S.nx}×${S.ny} · dye ${S.dw}×${S.dh}`,
            `multigrid V(${cfg.pre},${cfg.post}) ×${cfg.vcycles}, ${LEVELS} levels, warm start`,
            `rms (∇·u − s) ${fmt(diag.pre)} → ${fmt(diag.post)} per s`,
          ];
        },
        dispose() {
          free(S);
          glyphs.forEach((g) => g.tex.dispose());
          gl.deleteBuffer(diag.buf);
          if (diag.sync) gl.deleteSync(diag.sync);
          for (const p of Object.values(P)) gl.deleteProgram(p.prog);
        },
      };
    },
  });
})();
