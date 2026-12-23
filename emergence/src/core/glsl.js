// Shared GLSL chunks. Use with `#include <name>` inside any shader (include-once).
(() => {
  'use strict';
  const EM = window.EM;
  EM.glsl = {};

  EM.glsl.common = `
#ifndef PI
#define PI 3.14159265358979
#define TAU 6.28318530717959
#endif
float saturate(float x) { return clamp(x, 0.0, 1.0); }
vec2 saturate(vec2 x) { return clamp(x, 0.0, 1.0); }
vec3 saturate(vec3 x) { return clamp(x, 0.0, 1.0); }
mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

  // PCG integer hashes (Jarzynski & Olano, "Hash Functions for GPU Rendering").
  EM.glsl.hash = `
uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
float hash11(float p) { return float(pcg(floatBitsToUint(p))) * (1.0 / 4294967295.0); }
float hash12(vec2 p) { uvec2 q = floatBitsToUint(p); return float(pcg(q.x ^ pcg(q.y))) * (1.0 / 4294967295.0); }
float hash13(vec3 p) { uvec3 q = floatBitsToUint(p); return float(pcg(q.x ^ pcg(q.y ^ pcg(q.z)))) * (1.0 / 4294967295.0); }
vec2 hash22(vec2 p) { return vec2(pcg3d(uvec3(floatBitsToUint(p), 2654435769u)).xy) * (1.0 / 4294967295.0); }
vec3 hash33(vec3 p) { return vec3(pcg3d(floatBitsToUint(p))) * (1.0 / 4294967295.0); }
`;

  // Gradient noise (approx. -1..1), fbm, and divergence-free curl noise.
  EM.glsl.noise = `
#include <hash>
float gnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
#define GN(o) dot(hash33(i + o) * 2.0 - 1.0, f - o)
  float r = mix(mix(mix(GN(vec3(0, 0, 0)), GN(vec3(1, 0, 0)), u.x), mix(GN(vec3(0, 1, 0)), GN(vec3(1, 1, 0)), u.x), u.y),
                mix(mix(GN(vec3(0, 0, 1)), GN(vec3(1, 0, 1)), u.x), mix(GN(vec3(0, 1, 1)), GN(vec3(1, 1, 1)), u.x), u.y), u.z);
#undef GN
  return r;
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec3 p, int octaves) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < octaves; i++) { s += a * gnoise(p); p = p * 2.02 + vec3(17.1, 3.7, 9.2); a *= 0.5; }
  return s;
}
vec3 noisePotential(vec3 p) {
  return vec3(gnoise(p), gnoise(p + vec3(31.4, 17.9, 53.2)), gnoise(p + vec3(-71.3, 44.1, -12.8)));
}
vec3 curlNoise(vec3 p) {
  const float e = 0.02;
  vec3 dx = noisePotential(p + vec3(e, 0, 0)) - noisePotential(p - vec3(e, 0, 0));
  vec3 dy = noisePotential(p + vec3(0, e, 0)) - noisePotential(p - vec3(0, e, 0));
  vec3 dz = noisePotential(p + vec3(0, 0, e)) - noisePotential(p - vec3(0, 0, e));
  return vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) / (2.0 * e);
}
`;

  // Colour helpers. blackbody() is linear sRGB with the max channel normalised to 1
  // (Kim et al. cubic fit to the Planckian locus, valid 1667 K to 25000 K).
  EM.glsl.color = `
vec3 cosPalette(float t, vec3 a, vec3 b, vec3 c, vec3 d) { return a + b * cos(6.28318530718 * (c * t + d)); }
vec3 hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
vec3 blackbody(float kelvin) {
  float t = clamp(kelvin, 1667.0, 25000.0);
  float x = t < 4000.0
    ? -0.2661239e9 / (t * t * t) - 0.2343589e6 / (t * t) + 0.8776956e3 / t + 0.179910
    : -3.0258469e9 / (t * t * t) + 2.1070379e6 / (t * t) + 0.2226347e3 / t + 0.240390;
  float y = t < 2222.0 ? -1.1063814 * x * x * x - 1.34811020 * x * x + 2.18555832 * x - 0.20219683
          : t < 4000.0 ? -0.9549476 * x * x * x - 1.37418593 * x * x + 2.09137015 * x - 0.16748867
                       :  3.0817580 * x * x * x - 5.87338670 * x * x + 3.75112997 * x - 0.37001483;
  vec3 XYZ = vec3(x / y, 1.0, (1.0 - x - y) / y);
  vec3 rgb = mat3(3.2404542, -0.9692660, 0.0556434,
                  -1.5371385, 1.8760108, -0.2040259,
                  -0.4985314, 0.0415560, 1.0572252) * XYZ;
  rgb = max(rgb, 0.0);
  return rgb / max(max(rgb.r, rgb.g), rgb.b);
}
`;
})();
