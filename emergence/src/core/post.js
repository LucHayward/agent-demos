// HDR post chain: mip-chain bloom, act transition, ACES tonemap, vignette, grain.
(() => {
  'use strict';
  const EM = window.EM;

  const DOWN = `
in vec2 vUv; out vec4 o;
uniform sampler2D uSrc; uniform vec2 uTexel; uniform int uFirst; uniform float uThreshold;
vec3 s(float x, float y) {
  vec3 c = texture(uSrc, vUv + vec2(x, y) * uTexel).rgb;
  if (any(isnan(c)) || any(isinf(c))) return vec3(0.0);
  return clamp(c, 0.0, 800.0);
}
float karis(vec3 c) { return 1.0 / (1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722))); }
void main() {
  vec3 a = s(-2., 2.), b = s(0., 2.), c = s(2., 2.), d = s(-2., 0.), e = s(0., 0.), f = s(2., 0.);
  vec3 g = s(-2., -2.), h = s(0., -2.), i = s(2., -2.), j = s(-1., 1.), k = s(1., 1.), l = s(-1., -1.), m = s(1., -1.);
  if (uFirst == 1) {
    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25;
    vec3 g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
    float w0 = karis(g0) * 0.125, w1 = karis(g1) * 0.125, w2 = karis(g2) * 0.125, w3 = karis(g3) * 0.125, w4 = karis(g4) * 0.5;
    vec3 avg = (g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4) / (w0 + w1 + w2 + w3 + w4);
    float peak = max(avg.r, max(avg.g, avg.b));
    o = vec4(avg * (max(peak - uThreshold, 0.0) / max(peak, 1e-4)), 1.0);
  } else {
    o = vec4(e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125, 1.0);
  }
}`;

  const UP = `
in vec2 vUv; out vec4 o;
uniform sampler2D uSrc; uniform vec2 uTexel;
vec3 s(float x, float y) { return texture(uSrc, vUv + vec2(x, y) * uTexel).rgb; }
void main() {
  vec3 c = s(0., 0.) * 4.0 + (s(-1., 0.) + s(1., 0.) + s(0., -1.) + s(0., 1.)) * 2.0
         + s(-1., -1.) + s(1., -1.) + s(-1., 1.) + s(1., 1.);
  o = vec4(c / 16.0, 1.0);
}`;

  const COMPOSITE = `
in vec2 vUv; out vec4 o;
uniform sampler2D uScene, uBloom, uPrev;
uniform float uBloomAmt, uExposure, uVignette, uGrain, uAberr, uTrans, uTime, uFade;
uniform int uTonemap;
#include <hash>
vec3 safe(sampler2D t, vec2 uv) {
  vec3 c = texture(t, uv).rgb;
  if (any(isnan(c)) || any(isinf(c))) return vec3(0.0);
  return clamp(c, 0.0, 800.0);
}
vec3 aces(vec3 v) { // Stephen Hill's ACES fit, from BakingLab (MIT, (c) 2016 MJP); see CREDITS.md
  v = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * v;
  v = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
  v = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * v;
  return clamp(v, 0.0, 1.0);
}
vec3 toSRGB(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec2 d = vUv - 0.5;
  vec2 off = d * dot(d, d) * uAberr * 4.0;
  vec3 col = vec3(safe(uScene, vUv - off).r, safe(uScene, vUv).g, safe(uScene, vUv + off).b);
  col += safe(uBloom, vUv) * uBloomAmt;

  col *= uExposure;
  col = uTonemap == 1 ? aces(col) : clamp(col, 0.0, 1.0);
  col *= 1.0 - uVignette * smoothstep(0.3, 0.85, length(d));
  col = toSRGB(col);
  if (uTrans < 1.0) {
    // The new act rises through the old one (uPrev is already graded), whose highlights linger longest.
    float t = uTrans * uTrans * (3.0 - 2.0 * uTrans);
    vec3 prev = safe(uPrev, 0.5 + d * (1.0 - 0.4 * t));
    float keep = 1.0 - smoothstep(0.0, 0.55, t - 0.3 * dot(prev, vec3(0.2126, 0.7152, 0.0722)));
    col = 1.0 - (1.0 - col * smoothstep(0.0, 0.65, t)) * (1.0 - prev * keep);
  }
  float n = hash12(gl_FragCoord.xy + fract(uTime * 7.31) * 941.0);
  col += (n - 0.5) * (uGrain * (1.0 - 0.6 * col) + 1.0 / 255.0);
  o = vec4(col * uFade, 1.0);
}`;

  EM.createPost = function createPost(G) {
    const down = G.program(DOWN, { name: 'bloom-down' });
    const up = G.program(UP, { name: 'bloom-up' });
    const composite = G.program(COMPOSITE, { name: 'composite' });
    const black = G.target(1, 1, { format: 'rgba8' });
    let chain = [];
    let size = '';

    function ensure(w, h) {
      if (size === `${w}x${h}`) return;
      size = `${w}x${h}`;
      chain.forEach((t) => t.dispose());
      chain = [];
      let cw = w, ch = h;
      for (let i = 0; i < 7; i++) {
        cw = Math.floor(cw / 2);
        ch = Math.floor(ch / 2);
        if (cw < 4 || ch < 4) break;
        chain.push(G.target(cw, ch, { format: 'rgba16f' }));
      }
    }

    // run(hdrTarget, params, {dst, prev, trans, time, fade})
    function run(src, p, { dst = null, prev = null, trans = 1, time = 0, fade = 1 } = {}) {
      ensure(src.w, src.h);
      let input = src;
      chain.forEach((level, i) => {
        const uniforms = { uSrc: input, uTexel: [1 / input.w, 1 / input.h], uFirst: i === 0 ? 1 : 0, uThreshold: p.bloomThreshold || 0 };
        G.draw(down, uniforms, level);
        input = level;
      });
      for (let i = chain.length - 2; i >= 0; i--) {
        const low = chain[i + 1];
        G.draw(up, { uSrc: low, uTexel: [1 / low.w, 1 / low.h] }, chain[i], { blend: 'add' });
      }
      const levels = Math.max(1, chain.length);
      G.draw(composite, {
        uScene: src,
        uBloom: chain[0] || black,
        uPrev: prev || black,
        uBloomAmt: p.bloom / levels,
        uExposure: p.exposure,
        uVignette: p.vignette,
        uGrain: p.grain,
        uAberr: p.aberration,
        uTrans: prev ? trans : 1,
        uTime: time,
        uFade: fade,
        uTonemap: p.tonemap === 'none' ? 0 : 1,
      }, dst);
    }

    return { run };
  };
})();
