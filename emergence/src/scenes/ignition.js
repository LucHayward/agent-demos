// Act I: Ignition. A point of light, a bang at exactly t = 2 s, then 2^20 particles that cool from blue-white
// to ember while divergence-free curl noise stirs them, a Voronoi field draws them into a cosmic web and a spiral
// density wave winds them into a disc, which hands over to the galaxies of Act II.
(() => {
  'use strict';
  const EM = window.EM;
  const { clamp, lerp, smoothstep, v3, m4 } = EM.util;

  const PW = 1024, PH = 1024, COUNT = PW * PH;
  const BATCH = 1 << 19;       // points per render pass (see drawParticles)
  const STREAK_EVERY = 8;      // one particle in eight also draws long motion-blur streaks
  const BANG = 2.0;          // s: the soundtrack hits exactly here
  const WEB_PERIOD = 6.4;    // world size of one period of the filament field
  const FOV = 0.74;          // vertical field of view, rad
  const STARS = 2600, MOTES = 5000;

  // ---------------------------------------------------------------- baked 3D fields (computed once at load)

  // Gradient noise on a periodic lattice, so the baked volumes tile seamlessly.
  const PNOISE = `
#include <hash>
float pnoise(vec3 p, float period, float seed) {
  vec3 i = floor(p), f = p - i;
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
#define G(o) dot(hash33(mod(i + o, period) + seed) * 2.0 - 1.0, f - o)
  float r = mix(mix(mix(G(vec3(0, 0, 0)), G(vec3(1, 0, 0)), u.x), mix(G(vec3(0, 1, 0)), G(vec3(1, 1, 0)), u.x), u.y),
                mix(mix(G(vec3(0, 0, 1)), G(vec3(1, 0, 1)), u.x), mix(G(vec3(0, 1, 1)), G(vec3(1, 1, 1)), u.x), u.y), u.z);
#undef G
  return r;
}`;

  // Vector potential psi: three independent noise fields, two octaves.
  const POTENTIAL = `
in vec2 vUv; out vec4 o; uniform float uZ;
${PNOISE}
void main() {
  vec3 p = vec3(vUv, uZ), psi;
  for (int k = 0; k < 3; k++) {
    float s = 11.0 + 57.0 * float(k);
    psi[k] = pnoise(p * 4.0, 4.0, s) + 0.42 * pnoise(p * 8.0, 8.0, s + 131.0);
  }
  o = vec4(psi, 1.0);
}`;

  // v = curl(psi): divergence-free by construction.
  const CURL = `
precision highp sampler3D;
in vec2 vUv; out vec4 o; uniform sampler3D uPsi; uniform float uZ, uTexel;
void main() {
  vec3 p = vec3(vUv, uZ);
  vec2 e = vec2(uTexel, 0.0);
  vec3 dx = texture(uPsi, p + e.xyy).xyz - texture(uPsi, p - e.xyy).xyz;
  vec3 dy = texture(uPsi, p + e.yxy).xyz - texture(uPsi, p - e.yxy).xyz;
  vec3 dz = texture(uPsi, p + e.yyx).xyz - texture(uPsi, p - e.yyx).xyz;
  o = vec4(vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x) * (0.12 / (2.0 * uTexel)), 1.0);
}`;

  // For every voxel: the vector to the nearest edge of a (noise-warped, periodic) Voronoi foam, plus a density
  // estimate. Following that vector gathers matter into filaments that meet in bright nodes around empty voids.
  const WEB = `
in vec2 vUv; out vec4 o; uniform float uZ;
${PNOISE}
const float C = 4.0;   // cells per period
void main() {
  vec3 p = vec3(vUv, uZ) * C;
  p += 0.42 * vec3(pnoise(p * 2.0, 2.0 * C, 5.0), pnoise(p * 2.0, 2.0 * C, 71.0), pnoise(p * 2.0, 2.0 * C, 137.0))
     + 0.13 * vec3(pnoise(p * 5.0, 5.0 * C, 9.0), pnoise(p * 5.0, 5.0 * C, 83.0), pnoise(p * 5.0, 5.0 * C, 149.0));
  vec3 cell = floor(p), f = p - cell;
  vec3 r[4];                                     // four nearest seeds, relative to p
  float d[4] = float[4](1e9, 1e9, 1e9, 1e9);
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec3 g = vec3(i, j, k);
    vec3 x = g + 0.08 + 0.84 * hash33(mod(cell + g, C) + 3.0) - f;
    float dd = dot(x, x);
    if (dd >= d[3]) continue;
    int n = 3;
    while (n > 0 && dd < d[n - 1]) { d[n] = d[n - 1]; r[n] = r[n - 1]; n--; }
    d[n] = dd; r[n] = x;
  }
  // points equidistant from the three nearest seeds form a line: that edge is the filament
  vec3 ab = r[1] - r[0], ac = r[2] - r[0], n = cross(ab, ac);
  float n2 = max(dot(n, n), 1e-5);
  vec3 centre = r[0] + (dot(ac, ac) * cross(n, ab) + dot(ab, ab) * cross(ac, n)) / (2.0 * n2);
  vec3 axis = n / sqrt(n2);
  vec3 to = centre - axis * dot(centre, axis);   // closest point of the line
  float dist = length(to);
  to *= min(1.0, 0.75 / max(dist, 1e-4));
  // stream along the filament towards the junction on the side of the fourth seed
  to += axis * sign(dot(axis, r[3] - to)) * 0.07 * (1.0 - smoothstep(0.0, 0.3, dist));
  float junction = sqrt(d[3]) - sqrt(d[0]);
  float density = 0.62 * exp(-dist * dist / 0.022) + 0.55 * exp(-junction * junction / 0.06);
  o = vec4(to / C * 2.0 + 0.5, clamp(density, 0.0, 1.0));   // 8-bit: vector in period units
}`;

  // ---------------------------------------------------------------- simulation

  const INIT = `
layout(location = 0) out vec4 oPos;
layout(location = 1) out vec4 oVel;
void main() { oPos = vec4(0.0); oVel = vec4(0.0, 0.0, 0.0, 30000.0); }`;

  const STEP = `
precision highp sampler3D;
layout(location = 0) out vec4 oPos;   // xyz position, w local density 0..1
layout(location = 1) out vec4 oVel;   // xyz velocity, w temperature (K)
uniform sampler2D uPos, uVel;
uniform sampler3D uCurl, uWeb;
uniform float uDt;
uniform float uTau;       // seconds since the bang (negative before it)
uniform float uClock;     // drifts the noise fields
uniform float uDisc;      // 0 = cosmic web, 1 = gathered into a disc
uniform float uBang;      // >= 0 on the step that contains a bang: time already flown within the step
uniform float uImplode;   // collapse towards the next bang (sandbox)
uniform float uSeed, uWebPeriod;
uniform vec3 uOrigin;
uniform vec4 uPointer;    // world position, strength
uniform vec3 uStir;       // pointer velocity
uniform vec3 uAxis;       // swirl axis, towards the viewer
#include <common>
#include <hash>

vec3 rnd(ivec2 c, uint k) { return vec3(pcg3d(uvec3(c, k + 97u * uint(uSeed)))) / 4294967295.0; }

// Neighbouring texels get neighbouring points of a unit cube (Morton order), so they stay close together in space and
// their 3D texture fetches share cache lines. Random assignment made this pass several times slower.
uint spread(uint x) {                    // abc -> 0a0b0c
  x = (x | (x << 8u)) & 0x00ff00ffu;
  x = (x | (x << 4u)) & 0x0f0f0f0fu;
  x = (x | (x << 2u)) & 0x33333333u;
  return (x | (x << 1u)) & 0x55555555u;
}
uint third(uint x) {                     // every third bit, packed
  x &= 0x09249249u;
  x = (x ^ (x >> 2u)) & 0x030c30c3u;
  x = (x ^ (x >> 4u)) & 0x0300f00fu;
  x = (x ^ (x >> 8u)) & 0xff0000ffu;
  return (x ^ (x >> 16u)) & 0x000003ffu;
}
vec3 cube(ivec2 c, vec3 jitter) {
  uint m = spread(uint(c.x)) | (spread(uint(c.y)) << 1u);
  return (vec3(third(m), third(m >> 1u), third(m >> 2u)) + jitter) / vec3(128.0, 128.0, 64.0);
}

void main() {
  ivec2 id = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uPos, id, 0), V = texelFetch(uVel, id, 0);
  vec3 a = rnd(id, 1u), b = rnd(id, 2u);

  if (uBang >= 0.0) {
    vec3 h = cube(id, a);
    float cz = 1.0 - 2.0 * h.x, phi = TAU * h.y, s = sqrt(max(0.0, 1.0 - cz * cz));
    vec3 dir = vec3(s * cos(phi), cz, s * sin(phi));
    // lumpy ejecta: noise over the sphere of directions makes fingers and holes
    float lumps = texture(uCurl, dir * 0.55 + 0.21 + uSeed * 0.37).x
                + 0.6 * texture(uCurl, dir * 1.9 + 0.63 + uSeed * 0.19).y;
    float speed = 4.6 * mix(0.08, 1.0, pow(h.z, 0.42)) * clamp(1.0 + 0.85 * lumps, 0.25, 2.1);
    vec3 v = dir * speed * vec3(1.08, 0.74, 1.0);
    oPos = vec4(uOrigin + dir * 0.015 * b.x + v * uBang, 0.35);
    oVel = vec4(v, 22000.0 + 18000.0 * b.y);
    return;
  }
  if (uTau < 0.0) { oPos = P; oVel = V; return; }

  vec3 p = P.xyz, v = V.xyz, q = p - uOrigin;
  float rho = P.w, T = V.w;
  float loose = 1.0 - uDisc;
  v *= exp(-uDt * 1.35 * loose);      // the expansion decelerates until the disc takes over

  // divergence-free turbulence at two scales: baked curl noise, plus a fine Arnold-Beltrami-Childress flow
  // (curl v = v, so also divergence-free) that costs six sines instead of another 3D fetch
  vec3 k = q * 2.9 + vec3(0.9, -0.6, 0.7) * uClock * 0.4;
  vec3 flow = texture(uCurl, q * 0.17 + vec3(0.0, 0.011, 0.007) * uClock).xyz
            + 0.2 * (sin(k.zxy) + cos(k.yzx));
  flow *= 0.46 * smoothstep(0.1, 1.0, uTau) * mix(1.0, 0.42, smoothstep(1.2, 3.4, uTau)) * (1.0 - 0.8 * uDisc);

  // cosmic web: drift towards the nearest filament; a few stay loosely bound and fill the voids.
  // The bound ones are pulled harder at first, so filaments show while the fireball is still cooling.
  vec4 web = texture(uWeb, q / uWebPeriod + 0.5);
  vec4 big = texture(uWeb, q / (uWebPeriod * 2.3) + 0.21);       // same field, larger: superclusters and voids
  web.xyz = (web.xyz - 0.5) * 0.5;
  big.xyz = (big.xyz - 0.5) * 0.5;
  float bind = smoothstep(0.1, 1.5, uTau) * loose;
  float early = 1.0 + 1.6 * (1.0 - smoothstep(1.2, 3.2, uTau));
  flow += (web.xyz * (0.15 + 3.2 * b.z * b.z * early) + big.xyz * 2.3 * 0.4) * uWebPeriod * bind;
  float knots = web.w * (0.45 + 1.1 * big.w);
  rho = mix(rho, clamp(knots, 0.0, 1.0) * smoothstep(0.4, 2.2, uTau), 0.12 * loose);

  // cooling: blue-white -> gold -> ember (dense knots stay hotter)
  float floorK = 1800.0 + 2000.0 * b.x * b.x + 9500.0 * rho * rho * rho * rho + (b.x > 0.965 ? 9000.0 : 0.0);
  T = mix(T, floorK + (T - floorK) * exp(-uDt / (0.45 + 1.1 * a.x)), loose);

  if (uDisc > 0.0) {
    vec3 e = rnd(id, 3u), h = cube(id, e);
    float r = length(q.xz) + 1e-4, th = atan(q.z, q.x);
    bool bulge = e.x < 0.09;
    // exponential disc (Gamma(2) distributed radii) around an oblate spheroidal bulge
    float R = 0.46 * pow(h.z, 1.3), c = 2.0 * h.x - 1.0;
    float rt = bulge ? R * sqrt(1.0 - c * c) : 0.14 + mod(-0.48 * log(max(h.z * h.y, 1e-6)), 2.6 + 0.5 * a.x);
    float hz = bulge ? R * c * 0.6 : 0.04 * (a.x + a.y + a.z - 1.5);
    float omega = 1.4 / sqrt(r * r + 0.22);                                 // flat rotation curve
    float wave = th + 2.5 * log(r) - 0.4 * uClock;                          // trailing log spiral
    float psi = wave + (b.x - 0.5) * 0.9;
    // kinematic density wave: orbits slow down and crowd in two spiral arms (with a few spurs)
    float dth = omega * (1.0 - (bulge ? 0.0 : 0.56 * sin(2.0 * psi) + 0.13 * sin(7.0 * psi + 9.0 * r)));
    vec3 radial = vec3(q.x, 0.0, q.z) / r, tang = vec3(-radial.z, 0.0, radial.x);
    vec3 want = tang * dth * r + vec3(0.0, (hz - q.y) * 3.0, 0.0);
    v = mix(v, want, 1.0 - exp(-uDt * 2.8 * uDisc));
    v -= radial * dth * dth * r * uDt * uDisc;                              // gravity holds the orbit
    p += radial * (rt - r) * (1.0 - exp(-uDt * 1.3 * uDisc));               // and dissipation settles the radius
    float arm = pow(max(0.0, sin(2.0 * psi)), 2.5);
    float knot = texture(uCurl, vec3(r * 1.35, wave / PI, 0.4)).z;            // star-forming clumps
    float dust = 1.0 - 0.85 * smoothstep(0.6, 1.0, sin(2.0 * wave + 1.3 + 0.9 * knot));   // dark lane on the inner edge
    rho = mix(rho, bulge ? 0.6 : (0.13 + 0.7 * arm * (0.5 + 1.4 * max(knot, 0.0))) * dust, 0.2 * uDisc);
    // young hot stars light up in the arms; the bulge stays gold and the space between glows ember
    float target = bulge ? 3900.0 + 900.0 * a.y : (b.y < 0.5 ? mix(3000.0, 24000.0, arm) : 2500.0 + 1600.0 * arm);
    // star-forming knots glow in hydrogen-alpha (stored as T < 1650 K, which nothing else reaches)
    bool nebula = !bulge && knot > 0.34 && arm > 0.45 && b.y > 0.5 && b.y < 0.6 && uDisc > 0.6;
    T = nebula ? 1100.0 : mix(max(T, 1900.0), target, 0.04 * uDisc);
  }

  if (uPointer.w > 0.0) {
    vec3 d = uPointer.xyz - p;
    float f = uPointer.w * exp(-dot(d, d) * 1.7);
    vec3 n = d / sqrt(dot(d, d) + 0.03);
    v += (n * 4.0 + cross(uAxis, n) * 7.0) * f * uDt;
    flow += uStir * f * 0.55;
    T = min(T + f * 12000.0 * uDt, 26000.0);
  }
  if (uImplode > 0.0) {
    p = mix(p, uOrigin, uImplode);
    v *= 1.0 - uImplode;
    flow *= 0.0;
    T = mix(T, 30000.0, uImplode * 0.6);
  }
  p += (v + flow) * uDt;
  oPos = vec4(p, rho);
  oVel = vec4(v, T);
}`;

  // ---------------------------------------------------------------- drawing

  // Every particle is a capsule from its previous position to the current one (motion blur), widened by a thin-lens
  // circle of confusion (depth of field), with its light conserved over that area.
  const PARTICLE = `
uniform sampler2D uPos, uVel, uPrev;
uniform int uWidth;
uniform mat4 uViewProj;
uniform vec2 uRes;
uniform float uPx;        // screen pixels per 1080p pixel
uniform float uFocus, uAperture, uShutter, uFlux, uDisc, uShort, uStreaks;
#include <common>
#include <hash>
#include <color>
// screen position of the head, direction and length of the smear (px), radius (px) and total light
bool particle(int id, out vec2 head, out vec2 dir, out float len, out float rad, out vec3 light) {
  ivec2 tc = ivec2(id % uWidth, id / uWidth);
  vec4 P = texelFetch(uPos, tc, 0), V = texelFetch(uVel, tc, 0);
  vec3 prev = texelFetch(uPrev, tc, 0).xyz;
  vec4 c1 = uViewProj * vec4(P.xyz, 1.0);
  vec4 c0 = uViewProj * vec4(mix(P.xyz, prev, uShutter), 1.0);
  if (c1.w < 0.25 || c0.w < 0.25) return false;
  vec2 hr = 0.5 * uRes;
  head = c1.xy / c1.w * hr;
  if (any(greaterThan(abs(head), hr * 1.15))) return false;
  vec2 d = head - c0.xy / c0.w * hr;
  len = length(d);
  dir = len > 1e-4 ? d / len : vec2(1.0, 0.0);
  float depth = c1.w;
  float size = 0.8 * uFocus / depth;
  float coc = uAperture * abs(1.0 - uFocus / depth);
  rad = clamp(sqrt(size * size + coc * coc), 0.6, 9.0) * uPx;

  float T = V.w, rho = P.w;
  vec3 col = blackbody(T);
  col = max(mix(vec3(luma(col)), col, 1.7), 0.0);
  col = mix(col, vec3(0.16, 0.4, 1.35), 0.82 * smoothstep(8000.0, 18000.0, T) * uDisc);
  float lum = clamp(pow(T / 5000.0, 0.6), 0.42, 2.3) * (0.3 + 2.1 * rho * rho);
  if (T < 1650.0) { col = vec3(1.0, 0.1, 0.3); lum = 3.2 * (0.3 + 2.0 * rho); }   // H-alpha regions
  uint tag = pcg(uint(id) + 77u);
  if ((tag & 1023u) == 0u) { lum *= 14.0; col = mix(col, vec3(1.0), 0.25); }     // rare bright stars
  else if ((tag & 63u) == 1u) lum *= 1.0 + 3.0 * uDisc;                          // granularity of the disc
  float fog = exp(-max(0.0, depth - uFocus) * 0.22) * smoothstep(0.6, 2.4, depth);
  light = col * lum * fog * uFlux * uPx * uPx;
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
  float shortest = uShort * uPx;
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
  if (!particle(id, head, dir, len, rad, light) || len <= uShort * uPx) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  len = min(len, 70.0 * uPx);
  rad = min(rad, 2.0 * uPx);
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
  float fade = 0.35 + 0.65 * clamp(vLocal.x / max(vLen, 1.0), 0.0, 1.0);       // bright head, fading tail
  o = vec4(vColor * fade * (1.0 - smoothstep(vRad - 0.8, vRad + 0.8, d)), 1.0);
}`;

  const DOT_FS = `
in vec3 vC; out vec4 o;
void main() { vec2 d = gl_PointCoord * 2.0 - 1.0; o = vec4(vC * max(0.0, 1.0 - dot(d, d)), 1.0); }`;

  const LINE_FS = `
in vec3 vC; out vec4 o;
void main() { o = vec4(vC, 1.0); }`;

  const STARS_VS = `
uniform mat4 uViewProj; uniform float uPx, uTime, uGain;
uniform vec3 uCentre;      // what the camera looks at: the stars are too far away to show parallax when it moves
out vec3 vC;
#include <common>
#include <hash>
#include <color>
void main() {
  vec3 h = vec3(pcg3d(uvec3(gl_VertexID, 7, 3))) / 4294967295.0;
  float cz = 1.0 - 2.0 * h.x, phi = TAU * h.y, s = sqrt(max(0.0, 1.0 - cz * cz));
  gl_Position = uViewProj * vec4(uCentre + 40.0 * vec3(s * cos(phi), cz, s * sin(phi)), 1.0);
  float m = pow(h.z, 22.0);
  gl_PointSize = max(1.5, (2.0 + 3.0 * m) * uPx);
  float tw = 0.8 + 0.2 * sin(uTime * (1.0 + 3.0 * h.x) + 40.0 * h.y);
  vC = blackbody(3200.0 + 14000.0 * fract(h.z * 91.7)) * (0.035 + 1.6 * m) * tw * uGain;
}`;

  // Before the bang: faint matter spiralling into the point, faster and faster.
  const MOTES_VS = `
uniform mat4 uViewProj; uniform float uT, uGain;
out vec3 vC;
#include <common>
#include <hash>
vec3 motePos(vec3 h, vec3 k, float phase) {
  float r = mix(0.3, 2.9, h.x) * pow(max(0.0, 1.0 - phase), 1.4) + 0.015;
  float a = TAU * h.y + 1.2 / (r + 0.14);
  return vec3(cos(a) * r, sin(a) * r * (k.x - 0.5) * 1.1 + (k.y - 0.5) * r * 0.8, sin(a) * r);
}
void main() {
  int id = gl_VertexID / 2;
  vec3 h = vec3(pcg3d(uvec3(id, 19, 1))) / 4294967295.0;
  vec3 k = vec3(pcg3d(uvec3(id, 23, 2))) / 4294967295.0;
  float speed = 0.5 + k.z;
  float phase = fract(h.z + (0.09 * uT + 0.16 * uT * uT) * speed);
  float tail = float(gl_VertexID & 1);
  gl_Position = uViewProj * vec4(motePos(h, k, max(0.0, phase - tail * (0.012 + 0.035 * uT) * speed)), 1.0);
  float fade = smoothstep(0.0, 0.25, phase) * (1.0 - smoothstep(0.92, 1.0, phase));
  vC = mix(vec3(0.35, 0.55, 1.0), vec3(1.0, 0.72, 0.42), k.x * k.x) * fade * uGain * (1.0 - tail) * (0.12 + 1.3 * pow(h.x, 5.0));
}`;

  const NEBULA = `
in vec2 vUv; out vec4 o;
uniform vec3 uFwd, uRight, uUp; uniform float uTan, uAspect, uTime;
#include <noise>
void main() {
  vec2 n = vUv * 2.0 - 1.0;
  vec3 rd = normalize(uFwd + uRight * n.x * uTan * uAspect + uUp * n.y * uTan);
  float a = fbm(rd * 2.1 + vec3(3.1, 1.7, uTime * 0.012), 5);
  float b = fbm(rd * 4.3 - 5.2, 4);
  float dust = smoothstep(-0.02, 0.4, fbm(rd * 3.4 + 9.0, 5));
  vec3 c = vec3(0.010, 0.018, 0.050) * smoothstep(-0.15, 0.55, a)
         + vec3(0.036, 0.010, 0.040) * smoothstep(0.02, 0.5, b)
         + vec3(0.0025, 0.0035, 0.008);
  o = vec4(c * (1.0 - 0.75 * dust), 1.0);
}`;

  // Light scattered towards the eye from the blast (radial blur towards the bang).
  const RAYS = `
in vec2 vUv; out vec4 o;
uniform sampler2D uScene; uniform vec2 uCenter;
void main() {
  vec2 dir = (uCenter - vUv) * (0.9 / 48.0);
  vec2 uv = vUv; float w = 1.0; vec3 acc = vec3(0.0);
  for (int i = 0; i < 48; i++) {
    uv += dir;
    acc += min(max(texture(uScene, uv).rgb - 0.3, 0.0), 10.0) * w;
    w *= 0.962;
  }
  o = vec4(acc / 22.0, 1.0);
}`;

  // The seed of light, drawn the way a space telescope would see it: white-hot core, the Airy pattern of the
  // aperture, six diffraction spikes from a hexagonal mirror and two from the struts, all scaled by wavelength.
  // (finale.js ends the show on this same star.)
  const SEED_STAR = `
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
    // thin needles with a faint sheath, tapering away from the core
    float width = 0.0009 + along * 0.0007;
    float body = (exp(-across * across / (width * width)) + 0.07 * exp(-across * across / (width * width * 30.0)))
               / (1.0 + along * 16.0 + along * along * 90.0);
    vec3 tail = 1.15 * exp(-along / (len * lambda * lambda));      // longer waves reach further: warm tips
    vec3 fringe = vec3(0.6) + 0.3 * exp(-along * 9.0) * (pow(abs(cos(along / (0.0062 * lambda))), vec3(3.0)) - 0.42);
    c += body * tail * fringe * (k < 3 ? 2.4 : 1.0);
  }
  return c * power;
}`;

  const COMPOSITE = `
in vec2 vUv; out vec4 o;
uniform sampler2D uScene, uNebula, uRays;
uniform float uAspect, uTime, uRayK, uNebK;
uniform vec2 uCenter;                  // the bang, on screen
uniform float uRingR, uRingK;          // screen-space shock front: radius (screen heights) and strength
uniform float uFlash;
uniform vec3 uEye, uFwd, uRight, uUp, uOrigin;
uniform float uTan, uShellR, uShellK;
uniform float uStar, uReach, uPulse, uPulseK;
#include <common>
#include <noise>
${SEED_STAR}

// The blast wave as a thin turbulent spherical shell. Emission is the path length through it, so the limb is bright.
vec3 blastShell(vec3 ro, vec3 rd) {
  float tc = -dot(ro, rd), b2 = dot(ro, ro) - tc * tc;
  float R = uShellR, Ri = R * 0.88;
  if (b2 >= R * R || tc < 0.0) return vec3(0.0);
  float outer = sqrt(R * R - b2), inner = b2 < Ri * Ri ? sqrt(Ri * Ri - b2) : 0.0;
  vec3 col = vec3(0.0);
  for (int side = 0; side < 2; side++) {
    float s = side == 0 ? -1.0 : 1.0;
    vec3 n = normalize(ro + rd * (tc + s * 0.5 * (outer + inner)));
    float f = fbm(n * 3.5 + uTime * 0.35, 4);
    float ridge = pow(1.0 - min(1.0, abs(gnoise(n * 6.0 + f * 1.5 + 3.1)) * 1.6), 5.0);
    col += mix(vec3(0.2, 0.4, 1.0), vec3(1.0, 0.6, 0.35), saturate(f * 2.5 + 0.4)) * (0.06 + 1.6 * ridge + 0.8 * max(f, 0.0));
  }
  float limb = (outer - inner) / (2.0 * sqrt(R * R - Ri * Ri));   // 1 where the line of sight grazes the shell
  return col * limb * limb;
}

void main() {
  vec2 asp = vec2(uAspect, 1.0);
  vec2 p = (vUv - uCenter) * asp;
  float r = length(p);
  float front = r - uRingR;
  vec2 around = p / max(r, 1e-4);                  // noise on the unit circle: structure with no seam
  vec2 push = around * exp(-front * front / 0.0012) * uRingK * 0.075 / asp;             // the front bends light
  vec3 col = vec3(texture(uScene, vUv - push * 1.3).r, texture(uScene, vUv - push).g, texture(uScene, vUv - push * 0.7).b);
  col += texture(uNebula, vUv - push).rgb * uNebK;
  col += texture(uRays, vUv).rgb * uRayK;
  // the shock front: a hairline whose brightness, not radius, varies around the circle
  vec3 edge = front + vec3(-0.0014, 0.0, 0.0014);
  col += (0.55 * exp(-edge * edge / 0.000006) + 0.07 * exp(-edge * edge / 0.0009)) * vec3(0.55, 0.72, 1.0)
         * (0.15 + 1.7 * vnoise(around * 2.6 + 4.2)) * uRingK;

  if (uShellK > 0.002) {
    vec2 n = vUv * 2.0 - 1.0;
    vec3 rd = normalize(uFwd + uRight * n.x * uTan * uAspect + uUp * n.y * uTan);
    col += blastShell(uEye - uOrigin, rd) * uShellK;
  }
  if (uFlash > 0.001) {
    float rays = pow(vnoise(around * 11.0 + 3.7), 3.0) + 0.8 * pow(vnoise(around * 37.0 + uTime * 2.0), 5.0);
    float fall = 1.6 + 6.0 * pow(vnoise(around * 7.0 + 8.1), 2.0);                  // every shaft has its own length
    col += uFlash * (vec3(0.8, 0.88, 1.0) * 3.2 * exp(-r * r * 60.0)
                     + vec3(0.3, 0.46, 1.0) * (0.45 * exp(-r * 2.3) + 1.0 * rays * exp(-r * fall)));
    col += uFlash * vec3(0.3, 0.5, 1.0) * 4.0 * exp(-abs(p.y) * 300.0) * exp(-abs(p.x) * 2.4);   // anamorphic streak
    col += vec3(1.4, 1.55, 1.8) * pow(uFlash, 9.0) * (2.0 + 3.0 * exp(-r * r * 1.5));   // the first two frames burn white
  }
  if (uPulseK > 0.001) {                 // tension: thin rings fall inwards, quicker and quicker
    for (int i = 0; i < 2; i++) {
      float ph = fract(uPulse + 0.5 * float(i));
      float rr = 0.42 * (1.0 - ph) * (1.0 - ph) + 0.004;
      col += vec3(0.4, 0.58, 1.0) * exp(-(r - rr) * (r - rr) / 0.000004) * uPulseK * ph * ph * 0.7;
    }
  }
  if (uStar > 0.001) col += seedStar(p, uStar, uReach, uTime);
  o = vec4(col, 1.0);
}`;

  const SLICE = `
precision highp sampler3D;
in vec2 vUv; out vec4 o; uniform sampler3D uVol; uniform float uZ, uScale, uBias;
void main() { o = vec4((texture(uVol, vec3(vUv, uZ)).xyz - uBias) * uScale, 1.0); }`;

  // A tiling 3D texture that G.quad can render into, one layer at a time.
  function volume(G, size, format, prog, uniforms) {
    const gl = G.gl;
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl[format], size, size, size);
    for (const [k, v] of [['MIN_FILTER', gl.LINEAR], ['MAG_FILTER', gl.LINEAR], ['WRAP_S', gl.REPEAT], ['WRAP_T', gl.REPEAT], ['WRAP_R', gl.REPEAT]]) {
      gl.texParameteri(gl.TEXTURE_3D, gl[`TEXTURE_${k}`], v);
    }
    const fbo = gl.createFramebuffer();
    for (let z = 0; z < size; z++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, z);
      G.quad(prog, { ...uniforms, uZ: (z + 0.5) / size }, { fbo, w: size, h: size });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    return { tex, dispose: () => gl.deleteTexture(tex) };
  }

  const project = (m, p) => {
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    return [(m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w * 0.5 + 0.5,
      (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w * 0.5 + 0.5];
  };

  EM.scene({
    id: 'ignition',
    title: 'Ignition',
    tagline: 'One point of light. Then everything.',
    math: '\\mathbf{v}_{\\mathrm{turb}} = \\nabla \\times \\psi \\quad \\quad \\nabla \\cdot \\mathbf{v}_{\\mathrm{turb}} = 0',
    facts: [
      '1,048,576 particles, state in rgba32f textures',
      'Curl of a noise potential: divergence-free turbulence',
      'A baked Voronoi field gathers them into a cosmic web',
      'A log-spiral density wave shapes the final disc',
      'Motion blur and depth of field on every particle',
      'Colour from blackbody temperature as they cool',
    ],
    controls: 'drag to stir · click for a new bang',
    post: { bloom: 0.8, exposure: 1, vignette: 0.34, grain: 0.03, aberration: 0.0014 },
    create(G, env) {
      const gl = G.gl;
      const P = (src, name, vertex) => G.program(src, vertex ? { name, vertex } : { name });
      const prog = {
        init: P(INIT, 'ignition-init'),
        step: P(STEP, 'ignition-step'),
        particles: P(POINT_FS, 'ignition-particles', POINT_VS),
        streaks: P(STREAK_FS, 'ignition-streaks', STREAK_VS),
        stars: P(DOT_FS, 'ignition-stars', STARS_VS),
        motes: P(LINE_FS, 'ignition-motes', MOTES_VS),
        nebula: P(NEBULA, 'ignition-nebula'),
        rays: P(RAYS, 'ignition-rays'),
        composite: P(COMPOSITE, 'ignition-composite'),
        slice: P(SLICE, 'ignition-slice'),
      };

      const potential = volume(G, 64, 'RGBA16F', P(POTENTIAL, 'ignition-potential'), {});
      const curl = volume(G, 64, 'RGBA16F', P(CURL, 'ignition-curl'), { uPsi: potential, uTexel: 1 / 64 });
      potential.dispose();
      const web = volume(G, 96, 'RGBA8', P(WEB, 'ignition-web'), {});

      const state = G.pingpong(PW, PH, { format: 'rgba32f', filter: 'nearest', count: 2 });
      const barrier = G.target(4, 4, { format: 'rgba8' });
      // A tile-based GPU bins a whole render pass at once, and a million primitives overflow its buffers (which costs
      // several ms). Clearing a scratch target between batches ends the pass, so each batch is binned on its own.
      function drawParticles(uniforms, dst) {
        for (let first = 0; first < COUNT; first += BATCH) {
          G.draw(prog.particles, uniforms, dst, { mode: gl.POINTS, first, count: Math.min(BATCH, COUNT - first), blend: 'add' });
          G.clear(barrier);
        }
        if (uniforms.uStreaks > 0) {
          G.draw(prog.streaks, uniforms, dst, { mode: gl.TRIANGLE_STRIP, count: 4, instances: COUNT / STREAK_EVERY, blend: 'add' });
        }
      }
      let targets = null, slices = null, aspect = env.width / env.height;
      function ensure(w, h) {
        if (targets && targets.w === w && targets.h === h) return;
        disposeTargets();
        targets = {
          w, h,
          scene: G.target(w, h, { format: 'rgba16f' }),
          nebula: G.target(w / 4, h / 4, { format: 'rgba16f' }),
          rays: G.target(w / 2, h / 2, { format: 'rgba16f' }),
        };
      }
      function disposeTargets() {
        if (!targets) return;
        targets.scene.dispose(); targets.nebula.dispose(); targets.rays.dispose();
        targets = null;
      }

      // ---- camera (smoothed in update, so a new bang never cuts)
      const camGoal = (t, tau) => {
        const disc = smoothstep(7.0, 11.0, tau);
        const dist = tau < 0 ? 5.6 - 0.45 * smoothstep(0, BANG, t) : lerp(5.15, 6.5, smoothstep(0, 4.5, tau));
        return { el: lerp(0.12, 0.24, smoothstep(2, 8, t)) + 0.5 * disc, dist: lerp(dist, 4.75, disc) };
      };
      let sim = null;
      const tauAt = (t) => (sim.lastBang === null ? t - BANG : t - sim.lastBang);
      function camera(t) {
        const tau = tauAt(t);
        const az = 0.35 + 0.06 * t;
        const { el, dist } = sim;
        const orbit = [dist * Math.cos(el) * Math.sin(az), dist * Math.sin(el), dist * Math.cos(el) * Math.cos(az)];
        const eye = v3.add(sim.target, orbit);
        const fwd = v3.norm(v3.scale(orbit, -1));
        const right = v3.norm(v3.cross(fwd, [0, 1, 0]));
        const up = v3.cross(right, fwd);
        if (tau >= 0) {      // impact shake
          const s = 0.12 * Math.exp(-tau * 3.0);
          const sx = s * Math.sin(tau * 47), sy = s * Math.sin(tau * 61 + 1.3);
          for (let i = 0; i < 3; i++) eye[i] += right[i] * sx + up[i] * sy;
        }
        const view = m4.lookAt(eye, v3.add(eye, fwd), [0, 1, 0]);
        const vp = m4.mul(m4.perspective(FOV, aspect, 0.1, 100), view);
        return { eye, fwd, right, up, vp, tan: Math.tan(FOV / 2), focus: dist };
      }
      // Where the pointer is in the world: on the disc if there is one, else on the focal plane.
      function pointerWorld(cam, x, y, onDisc) {
        const nx = (x * 2 - 1) * cam.tan * aspect, ny = (y * 2 - 1) * cam.tan;
        const rd = v3.norm(v3.add(cam.fwd, v3.add(v3.scale(cam.right, nx), v3.scale(cam.up, ny))));
        const n = onDisc && Math.abs(rd[1]) > 0.2 ? [0, 1, 0] : cam.fwd;
        const along = v3.dot(v3.sub(onDisc ? sim.origin : sim.target, cam.eye), n) / v3.dot(rd, n);
        return v3.add(cam.eye, v3.scale(rd, clamp(along, 1, 14)));
      }

      function reset() {
        G.quad(prog.init, null, state.read);
        G.quad(prog.init, null, state.write);
        sim = {
          lastBang: null, pending: { at: BANG, origin: [0, 0, 0] }, origin: [0, 0, 0], target: [0, 0, 0], seed: 0,
          press: null, touched: -1e9, pointer: null, disc: 0, ...camGoal(0, -BANG),
        };
      }
      reset();

      function update(ctx) {
        const t = ctx.t, next = t + ctx.dt, inp = ctx.input;
        const cam = camera(t);
        if (inp.active && (inp.down || inp.pressed || inp.dx || inp.dy)) sim.touched = t;

        // in the sandbox a short click lights a new bang there (never during the show: Act II follows the disc)
        if (inp.pressed && ctx.mode === 'sandbox') sim.press = { t, x: inp.x, y: inp.y };
        if (inp.released && sim.press) {
          const quick = t - sim.press.t < 0.3 && Math.hypot(inp.x - sim.press.x, inp.y - sim.press.y) < 0.015;
          if (quick && sim.lastBang !== null) sim.pending = { at: next + 0.4, origin: pointerWorld(cam, inp.x, inp.y, false) };
          sim.press = null;
        }
        // left alone in the sandbox, the universe is reborn now and then
        if (ctx.mode === 'sandbox' && !sim.pending && sim.lastBang !== null && next - sim.lastBang > 26 && t - sim.touched > 8) {
          sim.pending = { at: next + 0.45, origin: sim.origin };     // in place, so it stays in view
        }

        let bang = -1, implode = 0;
        if (sim.pending && sim.pending.at <= next + 1e-6) {
          bang = Math.max(0, next - sim.pending.at);
          sim.lastBang = sim.pending.at;
          sim.origin = sim.pending.origin;
          sim.seed += 1;
          sim.pending = null;
        } else if (sim.pending && sim.lastBang !== null) {
          implode = 1 - Math.exp(-ctx.dt * 18);
        }
        const tau = tauAt(next);
        sim.age = tau;
        sim.disc = sim.lastBang === null ? 0 : smoothstep(7.3, 10.6, tau);
        const goal = camGoal(next, tau), k = 1 - Math.exp(-ctx.dt * 3.0);
        sim.el = lerp(sim.el, goal.el, k);
        sim.dist = lerp(sim.dist, goal.dist, k);
        // a sandbox click can light a bang anywhere on screen, so the camera then pans to put it in the middle
        sim.target = v3.mix(sim.target, sim.origin, 1 - Math.exp(-ctx.dt * 1.5));

        let point = [0, 0, 0], strength = 0, stir = [0, 0, 0];
        if (inp.active) {
          point = pointerWorld(cam, inp.x, inp.y, sim.disc > 0.5);
          strength = inp.down ? 1.5 : t - sim.touched < 0.5 ? 0.45 : 0;
          if (strength > 0 && sim.pointer) {
            stir = v3.scale(v3.sub(point, sim.pointer), 1 / ctx.dt);
            const len = v3.len(stir);
            if (len > 5) stir = v3.scale(stir, 5 / len);
          }
          sim.pointer = point;
        }

        G.quad(prog.step, {
          uPos: state.read.textures[0], uVel: state.read.textures[1], uCurl: curl, uWeb: web,
          uDt: ctx.dt, uTau: tau, uClock: t, uDisc: sim.disc, uBang: bang, uSeed: sim.seed, uWebPeriod: WEB_PERIOD,
          uImplode: implode, uOrigin: implode > 0 ? sim.pending.origin : sim.origin,
          uPointer: [...point, strength], uStir: stir, uAxis: v3.scale(cam.fwd, -1),
        }, state.write);
        state.swap();
      }

      // ---- the point before the bang
      function seed(t) {
        const phase = 2 * Math.PI * (0.55 * t + 0.45 * t * t);     // a quickening heartbeat
        const grow = smoothstep(0.4, 1.8, t);
        const hold = smoothstep(1.78, 1.97, t);                    // held breath
        return {
          phase: phase / (2 * Math.PI),
          power: (1 + 0.22 * Math.sin(phase)) * (1 + 1.3 * grow) * (1 - 0.35 * hold),
          reach: 0.11 * (1 + 1.7 * grow) * (1 - 0.93 * hold),
          hold,
        };
      }

      function render(dst, ctx) {
        const t = ctx.t, tau = tauAt(t);
        ensure(dst.w, dst.h);
        aspect = dst.w / dst.h;
        const cam = camera(t);
        const px = dst.h / 1080;
        const born = tau >= 0;
        const pre = sim.lastBang === null;
        const kick = ctx.audio.kick || 0;
        const beforeBang = seed(Math.min(t, BANG));
        const centre = project(cam.vp, sim.pending && !pre ? sim.pending.origin : sim.origin);

        G.clear(targets.scene);
        const sky = { uViewProj: cam.vp, uCentre: sim.target, uPx: px, uTime: t, uGain: pre ? 0.3 : lerp(0.3, 1, smoothstep(0, 1, tau)) };
        G.points(prog.stars, STARS, sky, targets.scene, { blend: 'add' });
        if (pre) {
          G.draw(prog.motes, { uViewProj: cam.vp, uT: t, uGain: 0.55 * smoothstep(0.05, 0.9, t) * (1 - beforeBang.hold * 0.6) },
            targets.scene, { mode: gl.LINES, count: MOTES * 2, blend: 'add' });
        } else if (born) {
          drawParticles({
            uPos: state.read.textures[0], uVel: state.read.textures[1], uPrev: state.write.textures[0], uWidth: PW,
            uViewProj: cam.vp, uRes: [dst.w, dst.h], uPx: px, uDisc: sim.disc,
            uFocus: cam.focus, uAperture: lerp(10, 4, sim.disc), uShutter: lerp(3.6, 1.2, smoothstep(0.1, 2.2, tau)), uShort: 5,
            uStreaks: tau < 2.6 ? lerp(3, 1, smoothstep(1.2, 2.6, tau)) : 0,
            uFlux: 0.3 * lerp(0.04, 1, smoothstep(0, 0.55, tau)) * lerp(1 + 0.18 * smoothstep(2.5, 4, tau), 0.4, sim.disc) * (1 + 0.12 * kick),
          }, targets.scene);
        }

        G.quad(prog.nebula, { uFwd: cam.fwd, uRight: cam.right, uUp: cam.up, uTan: cam.tan, uAspect: aspect, uTime: t }, targets.nebula);
        const rayK = born ? 0.95 * Math.exp(-tau * 1.25) * smoothstep(0.05, 0.3, tau) : 0;
        if (rayK > 0.01) G.quad(prog.rays, { uScene: targets.scene, uCenter: centre }, targets.rays);

        const flash = born ? Math.exp(-tau * 6.5) : 0;
        let star = 0, reach = 0.1;
        if (pre) { star = beforeBang.power; reach = beforeBang.reach; }
        else if (sim.pending) { star = 1.6; reach = 0.12; }
        else if (born) { star = 3.5 * Math.exp(-tau * 8); reach = 0.6; }
        G.quad(prog.composite, {
          uScene: targets.scene, uNebula: targets.nebula, uRays: targets.rays,
          uAspect: aspect, uTime: t, uRayK: rayK > 0.01 ? rayK : 0,
          uNebK: pre ? 0.22 : lerp(0.22, 1, smoothstep(0, 0.6, tau)) * (1 + 0.15 * kick),
          uCenter: centre,
          uRingR: born ? 1.45 * (1 - Math.exp(-tau * 1.7)) : 0,
          uRingK: born ? Math.exp(-tau * 2.2) * smoothstep(0, 0.03, tau) : 0,
          uFlash: flash,
          uEye: cam.eye, uFwd: cam.fwd, uRight: cam.right, uUp: cam.up, uTan: cam.tan, uOrigin: sim.origin,
          uShellR: 0.05 + 3.3 * (1 - Math.exp(-Math.max(0, tau) * 1.5)),
          uShellK: born ? 1.3 * Math.exp(-tau * 1.7) * smoothstep(0.02, 0.2, tau) : 0,
          uStar: star, uReach: reach,
          uPulse: beforeBang.phase,
          uPulseK: pre ? smoothstep(0.25, 1.5, t) * (1 - beforeBang.hold) : 0,
        }, dst);
      }

      return {
        reset,
        update,
        render,
        resize(w, h) { aspect = w / h; },
        post(ctx) {
          const tau = tauAt(ctx.t);
          const hit = tau >= 0 ? Math.exp(-tau * 5) : 0;
          const hold = sim.lastBang === null ? seed(Math.min(ctx.t, BANG)).hold : 0;
          return {
            exposure: 1 + 0.35 * hit - 0.12 * hold,
            bloom: 0.8 + 0.5 * hit,
            aberration: 0.0014 + (tau >= 0 ? 0.006 * Math.exp(-tau * 3.2) : 0),
          };
        },
        debug() {
          slices ||= [G.target(256, 256, { format: 'rgba16f' }), G.target(256, 256, { format: 'rgba16f' })];
          G.quad(prog.slice, { uVol: curl, uZ: 0.37, uScale: 1, uBias: 0 }, slices[0]);
          G.quad(prog.slice, { uVol: web, uZ: 0.37, uScale: 4.5, uBias: 0.5 }, slices[1]);
          return [
            { label: 'positions (rgba32f)', tex: state.read.textures[0], mode: 'signed', scale: 0.4 },
            { label: 'velocities (rgba32f): direction as hue', tex: state.read.textures[1], mode: 'vec', scale: 1000 },
            { label: 'curl field slice (3D)', tex: slices[0], mode: 'vec', scale: 1 },
            { label: 'filament field slice (3D)', tex: slices[1], mode: 'abs', scale: 1 },
          ];
        },
        stats() {
          const age = sim.lastBang === null ? 'before the bang' : `${sim.age.toFixed(1)} s since bang #${sim.seed}`;
          return [`particles ${COUNT.toLocaleString('en-US')}`, age, `disc gathering ${Math.round(sim.disc * 100)}%`];
        },
        dispose() {
          state.dispose();
          barrier.dispose();
          curl.dispose();
          web.dispose();
          disposeTargets();
          slices?.forEach((s) => s.dispose());
          Object.values(prog).forEach((p) => gl.deleteProgram(p.prog));
        },
      };
    },
  });
})();
