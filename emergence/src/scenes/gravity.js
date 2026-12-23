// Act II · GRAVITY: two galaxies collide.
//
// Restricted N-body after Toomre & Toomre (1972). Each galaxy is a softened halo whose centre is
// integrated on the CPU (leapfrog plus Chandrasekhar dynamical friction, so they merge); stars and
// gas are massless test particles integrated on the GPU in those moving potentials. Tails and
// bridges are not drawn anywhere: they come out of the integration.
//
// Units: G = 1, galaxy mass 1, length 1 = 15 kpc. So time 1 = 87 Myr and speed 1 = 169 km/s.
(() => {
  'use strict';
  const EM = window.EM;
  const { clamp, lerp, smoothstep, v3, m4 } = EM.util;

  const TEXW = 1024, TEXH = 1408;
  // Particle slots, as texture rows. Slots 0 and 1 are the opening encounter (1,048,576 particles);
  // 2 and 3 are recycled for galaxies launched in the sandbox.
  const SLOTS = [{ row: 0, rows: 614 }, { row: 614, rows: 410 }, { row: 1024, rows: 192 }, { row: 1216, rows: 192 }];
  // Populations are contiguous fractions of each slot (the remainder is a faint stellar halo).
  const POP = { bulge: 0.13, old: 0.43, young: 0.70, gas: 0.965 };

  const PHYS = {
    dt: 1 / 60, halo: 0.25, soft: 0.03, pairSoft: 0.2,
    dfHalo: 1.8, dfMin: 0.4, dfStrength: 1.39, sigma: 0.6, stick: 3.0,
  };

  // ---------------------------------------------------------------- galaxy centres (CPU)

  const erf = (x) => {
    const t = 1 / (1 + 0.3275911 * Math.abs(x));
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return x < 0 ? -y : y;
  };

  // Pull between two overlapping haloes per unit source mass: zero at zero separation and
  // 1/(d+a)^2 far apart, which is exactly what the test particles feel.
  const pairPull = (d) => (d * d) / ((d * d + PHYS.pairSoft ** 2) * (d + PHYS.halo) ** 2);

  // Chandrasekhar drag rate for relative speed V at separation d through a halo of mass M.
  function frictionRate(d, V, M) {
    const r = Math.max(d, PHYS.dfMin), a = PHYS.dfHalo;
    const rho = (M * a) / (2 * Math.PI * r * (r + a) ** 3);
    const X = V / (Math.SQRT2 * PHYS.sigma);
    const F = erf(X) - (2 * X / Math.sqrt(Math.PI)) * Math.exp(-X * X);
    return (PHYS.dfStrength * 4 * Math.PI * rho * F) / Math.max(V, 0.3) ** 3;
  }

  // One drift-kick-drift leapfrog step for the galaxy centres (mass 0 = unused slot). Returns the
  // mid-step positions: the GPU particles use exactly these for the same step.
  function stepCores(cores, dt, friction = true) {
    const half = cores.map((c) => [c.x[0] + 0.5 * dt * c.v[0], c.x[1] + 0.5 * dt * c.v[1], c.x[2] + 0.5 * dt * c.v[2]]);
    const acc = cores.map(() => [0, 0, 0]);
    for (let i = 0; i < cores.length; i++) {
      for (let j = i + 1; j < cores.length; j++) {
        const a = cores[i], b = cores[j];
        if (!(a.m > 0 && b.m > 0)) continue;
        const d = v3.sub(half[j], half[i]), D = Math.max(v3.len(d), 1e-4);
        const vr = v3.sub(b.v, a.v), M = a.m + b.m;
        const g = pairPull(D) / D;
        const f = friction ? Math.min(frictionRate(D, v3.len(vr), M), 0.5 / dt) : 0;
        for (let k = 0; k < 3; k++) {
          acc[i][k] += b.m * (g * d[k] + (f * vr[k]) / M);   // equal and opposite:
          acc[j][k] -= a.m * (g * d[k] + (f * vr[k]) / M);   // momentum is conserved
        }
      }
    }
    cores.forEach((c, i) => {
      if (!(c.m > 0)) return;
      for (let k = 0; k < 3; k++) {
        c.v[k] += dt * acc[i][k];
        c.x[k] = half[i][k] + 0.5 * dt * c.v[k];
      }
    });
    return half;
  }

  // A parabolic orbit (Barker's equation), caught t0 before pericentre, in the x-z plane with its
  // angular momentum along +y. `turn` rotates the approach direction.
  function encounter({ rp = 0.95, t0 = 4.75, turn = -1.1, m1 = 1.0, m2 = 0.75 } = {}) {
    const M = m1 + m2;
    const W = t0 / Math.sqrt((2 * rp ** 3) / M);
    let D = 1;
    for (let i = 0; i < 40; i++) D -= (D + D ** 3 / 3 - W) / (1 + D * D);
    const nu = -2 * Math.atan(D), r = rp * (1 + D * D), h = Math.sqrt(M / (2 * rp));
    const c = Math.cos(turn), s = Math.sin(turn);
    const place = (p, k) => [(p[0] * c - p[1] * s) * k, 0, -(p[0] * s + p[1] * c) * k];
    const rel = [r * Math.cos(nu), r * Math.sin(nu)];
    const vel = [-h * Math.sin(nu), h * (1 + Math.cos(nu))];
    return [
      { m: m1, x: place(rel, -m2 / M), v: place(vel, -m2 / M) },
      { m: m2, x: place(rel, m1 / M), v: place(vel, m1 / M) },
    ];
  }

  // Circular frequency and pattern speed in the particle potential (used to seed spiral waves).
  const omega2 = (m, r) => { const rs = Math.hypot(r, PHYS.soft); return m / (rs * (rs + PHYS.halo) ** 2); };
  function patternSpeed(m, r) {
    const h = 0.01 * r;
    const k2 = (r * (omega2(m, r + h) - omega2(m, r - h))) / (2 * h) + 4 * omega2(m, r);
    return Math.sqrt(omega2(m, r)) - 0.5 * Math.sqrt(Math.max(k2, 0));
  }

  // Orthonormal basis of a disk whose spin axis has inclination `incl` from the orbit normal (+y).
  function diskBasis(incl, node) {
    const n = [Math.sin(incl) * Math.cos(node), Math.cos(incl), Math.sin(incl) * Math.sin(node)];
    const e1 = v3.norm(v3.cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]));
    return { e1, e2: v3.cross(n, e1), n };
  }

  // ---------------------------------------------------------------- shaders

  const COMMON = `
#include <common>
#include <hash>
#define F_BULGE ${POP.bulge}
#define F_OLD ${POP.old}
#define F_YOUNG ${POP.young}
#define F_GAS ${POP.gas}
float sq(float x) { return x * x; }
// Optical depth from dust column: compressed, so that dense pile-ups keep their filaments.
float opacity(float column) { return 1.6 * log(1.0 + column / 1.6); }
// Two-armed trailing logarithmic density wave, in a galaxy's own disk frame (1 = on the arm).
// The wiggle keeps the arms from being mathematically perfect.
float armPhase(float r, float psi, float k) { return psi + k * log(r + 0.03) + 0.20 * sin(7.3 * r) + 0.10 * sin(17.0 * r + 2.1); }
float armWave(vec2 p, float psi, float k) { return 0.5 + 0.5 * cos(2.0 * (atan(p.y, p.x + 1e-6) - armPhase(length(p), psi, k))); }
`;

  // 3D gas density grid, 128 x 32 x 128 cells, unrolled into an 8 x 4 atlas (one channel per slot).
  const GRID = `
uniform sampler2D uGrid;
uniform vec3 uGridC, uGridH;
vec4 gridSlice(int s, vec2 xz) {
  vec2 tile = vec2(float(s % 8), float(s / 8));
  return textureLod(uGrid, (tile * 128.0 + xz) / vec2(1024.0, 512.0), 0.0);
}
vec4 densityAt(vec3 p) {
  vec3 q = (p - uGridC) / (2.0 * uGridH) + 0.5;
  if (any(lessThan(q, vec3(0.0))) || any(greaterThan(q, vec3(1.0)))) return vec4(0.0);
  vec3 g = q * vec3(128.0, 32.0, 128.0);
  vec2 xz = clamp(g.xz, vec2(0.5), vec2(127.5));
  float y = clamp(g.y - 0.5, 0.0, 30.999);
  int s = int(y);
  return mix(gridSlice(s, xz), gridSlice(s + 1, xz), y - float(s));
}
`;

  const INIT = `${COMMON}
layout(location = 0) out vec4 oPos;   // xyz, home radius
layout(location = 1) out vec4 oVel;   // xyz, per-star random
uniform int uFirst, uCount;
uniform vec3 uCorePos, uCoreVel, uE1, uE2, uN;
uniform float uMass, uScale, uPsi, uK, uSeed, uEcc;
uniform float uHalo, uSoft;

uint gSeed;
float rnd() { gSeed = pcg(gSeed); return float(gSeed) * 2.3283064e-10; }
float h1(uint c, uint k) { return float(pcg(c * 131u + k + pcg(uint(uSeed) * 977u))) * 2.3283064e-10; }
float om2(float r) { float rs = sqrt(r * r + uSoft * uSoft); float s = rs + uHalo; return uMass / (rs * s * s); }
float kappa2(float r) { float h = 0.01 * r; return max(r * (om2(r + h) - om2(r - h)) / (2.0 * h) + 4.0 * om2(r), 1e-3); }
vec3 sphereDir() { float z = 2.0 * rnd() - 1.0, a = TAU * rnd(); return vec3(sqrt(1.0 - z * z) * vec2(cos(a), sin(a)), z); }
// Exponential disk radius (sum of two exponential variates), tail folded back inside rmax.
float diskRadius(float a, float b, float c, float h, float rmax) {
  float r = -h * log(max(a * b, 1e-9));
  return max(r > rmax ? rmax * sqrt(c) : r, 0.025);
}
float psiAt(float r) { return armPhase(r, uPsi, uK); }

void main() {
  int id = int(gl_FragCoord.x) + int(gl_FragCoord.y) * ${TEXW};
  float u = (float(id - uFirst) + 0.5) / float(uCount);
  gSeed = pcg(uint(id) ^ pcg(uint(uSeed)));
  vec3 p, v;          // in the disk frame
  float r0, strength = -1.0;

  if (u < F_BULGE || u >= F_GAS) {
    // Spheroids: circular orbits in random planes are an exact equilibrium for test particles.
    bool bulge = u < F_BULGE;
    float r;
    if (bulge) {
      float a = 0.065 * uScale, sq_ = sqrt(rnd() * 0.74);
      r = a * sq_ / (1.0 - sq_) + 0.004;
    } else {
      r = uScale * exp(mix(log(0.2), log(2.4), rnd()));
    }
    vec3 nrm = normalize(bulge ? vec3(0.0, 0.0, 1.1) + sphereDir() : sphereDir());
    vec3 t1 = normalize(cross(nrm, abs(nrm.x) < 0.9 ? vec3(1, 0, 0) : vec3(0, 1, 0))), t2 = cross(nrm, t1);
    float a = TAU * rnd();
    p = r * (cos(a) * t1 + sin(a) * t2);
    v = r * sqrt(om2(r)) * (0.88 + 0.2 * rnd()) * (-sin(a) * t1 + cos(a) * t2);
    r0 = r;
  } else {
    bool young = u >= F_OLD && u < F_YOUNG, gas = u >= F_YOUNG;
    float rg, th;
    if (rnd() < (gas ? 0.75 : young ? 0.4 : 0.0)) {
      // Stars form in clouds, mostly on the arms; differential rotation shears them into filaments.
      // Young clusters sit just downstream of the gas they formed from.
      uint c = uint(rnd() * 800.0);
      float rc = uScale * diskRadius(h1(c, 1u), h1(c, 2u), h1(c, 3u), 0.46, 1.5);
      float onArm = psiAt(rc) + (h1(c, 4u) - 0.5) * 0.9 + (h1(c, 5u) < 0.5 ? 0.0 : PI);
      float tc = h1(c, 6u) < 0.82 ? onArm : TAU * h1(c, 7u);
      float a = sqrt(-2.0 * log(max(rnd(), 1e-6))), b = TAU * rnd();
      float spread = (gas ? 1.0 : 0.6) * (0.5 + 2.0 * h1(c, 9u) * h1(c, 9u));
      rg = max(0.05 * uScale, rc + a * cos(b) * 0.020 * spread * uScale);
      th = tc + (gas ? 0.0 : 0.12) + a * sin(b) * 0.040 * spread * uScale / max(rg, 0.1);
      strength = h1(c, 8u);            // shared by the whole cloud
    } else {
      float hs = young ? 0.42 : gas ? 0.52 : 0.30;
      rg = uScale * diskRadius(rnd(), rnd(), rnd(), hs, young ? 1.45 : gas ? 1.6 : 1.3);
      th = TAU * rnd();
    }
    // Slightly elliptical (epicyclic) orbits, aligned so that they crowd along the arms.
    float om = sqrt(om2(rg)), kap = sqrt(kappa2(rg));
    float e = uEcc * smoothstep(0.08, 0.25, rg) * (1.0 - smoothstep(1.0, 1.4, rg / uScale));
    float phi = 2.0 * (th - psiAt(rg) + 0.5 * atan(2.0 * uK));
    float r = rg * (1.0 - e * cos(phi));
    th += 2.0 * om / kap * e * sin(phi);
    float vr = e * rg * kap * sin(phi), vt = rg * rg * om / r;
    float hz = (gas ? 0.007 : young ? 0.014 : 0.032) * uScale;
    float Z = hz * sqrt(-2.0 * log(max(rnd(), 1e-6))), zp = TAU * rnd();
    vec2 er = vec2(cos(th), sin(th)), et = vec2(-er.y, er.x);
    p = vec3(r * er, Z * sin(zp));
    v = vec3(vr * er + vt * et, Z * om * cos(zp));
    r0 = r;
  }
  oPos = vec4(uCorePos + p.x * uE1 + p.y * uE2 + p.z * uN, r0);
  float seed = rnd();
  oVel = vec4(uCoreVel + v.x * uE1 + v.y * uE2 + v.z * uN, strength < 0.0 ? seed * 0.999 : 1.0 + strength);
}`;

  // Drift-kick-drift leapfrog: symplectic, second order, one force evaluation per step.
  // Stars are collisionless. Gas is not: where streams collide it is dragged towards the local mean
  // flow (sticky particles on a grid), so it shocks, loses angular momentum and sinks inwards.
  const UPDATE = `${GRID}
layout(location = 0) out vec4 oPos;
layout(location = 1) out vec4 oVel;
uniform sampler2D uPos, uVel;
uniform vec4 uCore[4];     // mid-step position, mass
uniform float uDt, uHalo, uSoft, uStick;
uniform ivec4 uGasFirst, uGasEnd;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  vec4 P = texelFetch(uPos, c, 0), V = texelFetch(uVel, c, 0);
  vec3 x = P.xyz + 0.5 * uDt * V.xyz;
  vec3 a = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    vec3 d = uCore[k].xyz - x;
    float r = sqrt(dot(d, d) + uSoft * uSoft), s = r + uHalo;
    a += d * (uCore[k].w / (r * s * s));
  }
  vec3 v = V.xyz + uDt * a;
  int id = c.x + c.y * ${TEXW};
  bool gas = false;
  for (int k = 0; k < 4; k++) gas = gas || (id >= uGasFirst[k] && id < uGasEnd[k]);
  if (gas && uStick > 0.0) {
    vec4 flow = densityAt(x);                 // here the grid holds summed velocity and count
    if (flow.a > 2.0) {
      vec3 dv = flow.xyz / flow.a - v;
      float nucleus = 1e3;
      for (int k = 0; k < 4; k++) if (uCore[k].w > 0.0) nucleus = min(nucleus, length(uCore[k].xyz - x));
      // only real collisions: ordinary disk shear and the steep field at a nucleus are left alone
      float rate = uStick * smoothstep(0.3, 1.0, length(dv)) * smoothstep(0.15, 0.4, nucleus) * smoothstep(2.0, 12.0, flow.a);
      v += dv * (1.0 - exp(-rate * uDt));
    }
  }
  oPos = vec4(x + 0.5 * uDt * v, P.w);
  oVel = vec4(v, V.w);
}`;

  const SPLAT_VS = `
uniform sampler2D uPos, uVel;
uniform vec3 uGridC, uGridH;
uniform vec4 uChannel;
uniform int uMomentum;
out vec4 vValue;
void main() {
  ivec2 tc = ivec2(gl_VertexID % ${TEXW}, gl_VertexID / ${TEXW});
  vec3 p = texelFetch(uPos, tc, 0).xyz;
  vValue = uMomentum == 1 ? vec4(texelFetch(uVel, tc, 0).xyz, 1.0) : uChannel;
  vec3 q = (p - uGridC) / (2.0 * uGridH) + 0.5;
  gl_PointSize = 1.0;
  if (any(lessThan(q, vec3(0.0))) || any(greaterThanEqual(q, vec3(1.0)))) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); return; }
  vec3 c = floor(q * vec3(128.0, 32.0, 128.0));
  int s = int(c.y);
  vec2 cell = vec2(float(s % 8), float(s / 8)) * 128.0 + c.xz + 0.5;
  gl_Position = vec4(cell / vec2(1024.0, 512.0) * 2.0 - 1.0, 0.0, 1.0);
}`;
  const SPLAT_FS = `in vec4 vValue; out vec4 o; void main() { o = vValue; }`;

  // x-ray only: the 3D grid summed vertically, one colour per galaxy (mirrored like the view).
  const MAP = `
in vec2 vUv; out vec4 o;
uniform sampler2D uGrid;
void main() {
  vec2 xz = (vec2((0.5 - vUv.x) * 16.0 / 9.0, 0.5 - vUv.y) * 0.65 + 0.5) * 128.0;
  if (any(lessThan(xz, vec2(0.0))) || any(greaterThan(xz, vec2(128.0)))) { o = vec4(0.0); return; }
  vec4 sum = vec4(0.0);
  for (int s = 0; s < 32; s++) {
    vec2 tile = vec2(float(s % 8), float(s / 8));
    sum += textureLod(uGrid, (tile * 128.0 + clamp(xz, 0.5, 127.5)) / vec2(1024.0, 512.0), 0.0);
  }
  vec3 c = sum.r * vec3(1.0, 0.55, 0.15) + sum.g * vec3(0.15, 0.65, 1.0) + (sum.b + sum.a) * vec3(1.0, 0.25, 0.8);
  o = vec4(log(1.0 + c * 0.12) * 0.28, 1.0);
}`;

  // Each gas star remembers the density it started in, so that compression is measurable.
  const RHO0 = `${GRID}
out vec4 o;
uniform sampler2D uPos;
void main() { o = vec4(dot(densityAt(texelFetch(uPos, ivec2(gl_FragCoord.xy), 0).xyz), vec4(1.0))); }`;

  // Everything the two galaxy-space vertex shaders need to know about a particle.
  const PARTICLE = `${COMMON}
#include <noise>
${GRID}
uniform sampler2D uPos, uVel, uRho0;
uniform mat4 uVP;
uniform int uFirst, uCount;
uniform vec3 uCorePos, uE1, uE2, uN;
uniform float uPsi, uK, uScale, uRefDepth;
uniform float uQuench;     // 1 while gas remains, falls after this galaxy has merged
uniform vec4 uMask;
uniform vec4 uBurst[2];    // nuclei in a starburst: position, strength
float burstAt(vec3 p) {
  float b = 0.0;
  for (int k = 0; k < 2; k++) { vec3 d = p - uBurst[k].xyz; b = max(b, uBurst[k].w * exp(-dot(d, d) / 0.06)); }
  return b;
}
// seed: per-star random in [0,1); cloud: strength shared by stars born together (-1 for none).
struct Star { vec3 pos; float r0, seed, cloud, u, arm, armDust, aff, rn; ivec2 tc; };
Star star() {
  Star s;
  s.tc = ivec2(gl_VertexID % ${TEXW}, gl_VertexID / ${TEXW});
  vec4 P = texelFetch(uPos, s.tc, 0), V = texelFetch(uVel, s.tc, 0);
  s.pos = P.xyz; s.r0 = P.w;
  s.cloud = V.w >= 1.0 ? V.w - 1.0 : -1.0;
  s.seed = V.w < 1.0 ? V.w : float(pcg(uint(gl_VertexID) + 7u)) * 2.3283064e-10;
  s.u = (float(gl_VertexID - uFirst) + 0.5) / float(uCount);
  s.rn = s.r0 / uScale;
  s.arm = s.armDust = s.aff = 0.0;
  if (s.u < F_BULGE || s.u >= F_GAS) return s;          // spheroids know nothing of spiral arms
  vec3 d = P.xyz - uCorePos;
  vec3 l = vec3(dot(d, uE1), dot(d, uE2), dot(d, uN));
  float r = length(l.xy);
  // patches along the arms (in the pattern's frame), so they break into clouds like real ones
  float along = atan(l.y, l.x + 1e-6) - armPhase(r, uPsi, uK);
  float patchy = vnoise(vec2(r * 9.0, along * 5.0)) * 0.65 + vnoise(vec2(r * 23.0, along * 11.0)) * 0.35;
  s.arm = armWave(l.xy, uPsi, uK) * (0.35 + 1.3 * patchy);
  s.armDust = armWave(l.xy, uPsi - 0.5, uK) * (0.5 + 1.0 * patchy);   // dust hugs the inner edge
  // 1 while the star is still on its original disk orbit, 0 once tides have carried it away.
  s.aff = exp(-sq((r - s.r0) / (0.22 * s.r0 + 0.05))) * exp(-sq(l.z / 0.09));
  return s;
}
// Star-formation rate: density waves, Schmidt-law compression, and gas from another galaxy.
float starFormation(Star s, out float shock, out float rho) {
  vec4 dens = densityAt(s.pos);
  rho = dot(dens, vec4(1.0));
  float own = dot(dens, uMask), other = rho - own;
  float rho0 = texelFetch(uRho0, s.tc, 0).r;
  float comp = rho / max(rho0, 6.0);
  shock = smoothstep(0.06, 0.6, other / (own + 6.0)) * smoothstep(4.0, 30.0, other);
  float squeeze = pow(max(comp - 1.7, 0.0), 1.4) * smoothstep(8.0, 40.0, rho);
  return (0.9 * pow(s.arm, 6.0) * s.aff + min(squeeze * 0.45, 2.2) + shock * 1.6) * uQuench * uQuench;
}
`;

  // Dust: column density and mean depth per pixel, drawn at half resolution.
  const DUST_VS = `${PARTICLE}
uniform float uPxPerUnit, uMassPerStar;
out vec4 vDeposit;
void main() {
  if ((gl_VertexID & 1) == 1) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); gl_PointSize = 1.0; return; }
  Star s = star();
  vec4 clip = uVP * vec4(s.pos, 1.0);
  gl_Position = clip;
  float R = 0.019 * uScale * (0.6 + 1.2 * fract(s.seed * 13.7));
  float px = R * uPxPerUnit / max(clip.w, 0.1);
  float size = clamp(2.0 * px, 2.0, 24.0);
  gl_PointSize = size;
  if (clip.w < 0.2) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); return; }
  float shock, rho;
  float sfr = starFormation(s, shock, rho);
  float lane = mix(1.15, 0.10 + 3.0 * pow(s.armDust, 4.0), s.aff);
  float clump = s.cloud < 0.0 ? 0.35 : 0.1 + 3.2 * s.cloud * s.cloud * s.cloud;
  // in a quiet disk dust thins out with radius; gas that has been stirred up carries it anywhere
  float inner = mix(1.0, smoothstep(0.02, 0.12, s.rn) * (1.0 - 0.6 * smoothstep(0.75, 1.5, s.rn)), s.aff);
  float sprite = 0.5 * PI * R * R * sq(size / (2.0 * px));
  // stirred-up gas piles into filaments: weight by density so that they read as dark lanes
  float filament = mix(clamp(rho / 40.0, 0.3, 1.0 + 3.0 * uQuench), 1.0, s.aff);
  float w = uMassPerStar * uQuench * uQuench * clump * (lane * inner + 2.4 * shock) * filament * 2.0 / sprite;
  float burst = burstAt(s.pos);
  w *= 1.0 - 0.8 * burst;       // the starburst's wind clears the dust around it
  vDeposit = vec4(w, w * (clip.w - uRefDepth), w * (sfr + 1.5 * burst), 0.0);
}`;
  const DUST_FS = `in vec4 vDeposit; out vec4 o;
void main() { vec2 q = gl_PointCoord * 2.0 - 1.0; o = vDeposit * exp(-2.0 * dot(q, q)); }`;

  const STAR_VS = `${PARTICLE}
uniform sampler2D uDust;
uniform vec2 uRes;
uniform float uGain, uPxPerUnit, uPx, uFade, uHat;
flat out vec2 vCentre;
flat out float vSigma, vKnot;   // vKnot: shape seed of a nebula, negative for anything round
out vec3 vColor;
void main() {
  Star s = star();
  vec4 clip = uVP * vec4(s.pos, 1.0);
  gl_Position = clip;
  float depth = clip.w;
  if (depth < 0.2 || any(greaterThan(abs(clip.xy), vec2(depth * 1.1)))) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); gl_PointSize = 1.0; return; }
  vec2 ndc = clip.xy / depth;
  vCentre = (ndc * 0.5 + 0.5) * uRes;

  float m = s.seed;
  float tidal = 1.0 + 0.95 * (1.0 - s.aff) * smoothstep(0.45, 1.1, s.rn);
  float lum = 0.4 + 2.4 * m * m * m * m;           // many faint stars, a few bright ones
  float sigma = 0.0;                               // 0: exact 2x2 splat, else a Gaussian sprite
  vKnot = -1.0;
  vec3 col; float flux;
  float burst = burstAt(s.pos);
  if (s.u < F_BULGE) {
    col = mix(vec3(1.0, 0.56, 0.22), vec3(1.0, 0.76, 0.48), fract(m * 7.3));
    flux = 0.42 * lum;
  } else if (s.u < F_OLD) {
    col = mix(vec3(1.0, 0.68, 0.38), vec3(0.86, 0.82, 0.90), smoothstep(0.15, 0.95, s.rn));
    flux = 0.50 * lum * mix(1.0, 0.75 + 0.6 * s.arm, s.aff);
  } else if (s.u < F_YOUNG) {
    col = mix(vec3(0.62, 0.74, 1.0), vec3(0.24, 0.46, 1.0), smoothstep(0.1, 0.8, s.rn));
    col = mix(vec3(1.0, 0.70, 0.46), col, 0.3 + 0.7 * uQuench);        // young stars age and redden
    flux = 0.72 * lum * mix(1.0, 0.12 + 3.0 * s.arm * s.arm * s.arm, s.aff) * tidal;
    if (s.cloud >= 0.0) flux *= (0.6 + 0.8 * step(0.8, s.cloud)) * (1.0 - 0.4 * s.aff * smoothstep(0.85, 1.4, s.rn));
    if (m > 0.994) { flux *= 2.2; sigma = 0.75 * uPx; col = vec3(0.62, 0.74, 1.0); }
    col = mix(col, vec3(0.62, 0.77, 1.0), burst);
    flux *= 1.0 + 1.6 * burst;
  } else if (s.u < F_GAS) {
    float pick = fract(s.seed * 37.11);
    col = mix(vec3(1.0, 0.70, 0.46), vec3(0.38, 0.55, 1.0), 0.3 + 0.7 * uQuench);
    flux = 0.20 * lum * tidal * mix(0.05, 1.0, uQuench * uQuench);       // used-up gas goes dark
    float shock = 0.0, rho = 0.0, sfr = 0.0;
    float share = 0.010 + 0.15 * step(0.88, s.cloud) + 0.14 * burst;     // the densest clouds host nebulae
    if (pick < share + 0.05) {
      sfr = starFormation(s, shock, rho) + 0.5 * step(0.88, s.cloud) * uQuench * uQuench;
      sfr *= 0.12 + 0.88 * smoothstep(5.0, 40.0, rho);    // dispersed gas stops forming stars
      sfr += 2.5 * burst * smoothstep(5.0, 40.0, rho);    // the burst needs dense gas too
    }
    // a starburst recruits more; they light up gradually, since a hard threshold would blink
    float lit = smoothstep(-0.006, 0.006, share + 0.05 * smoothstep(0.9, 2.2, sfr) - pick);
    if (lit > 0.0) {
      float kind = fract(s.seed * 91.7);
      // pink H-alpha nebulae, and blue-white young clusters where the gas collides
      float cluster = smoothstep(-0.05, 0.05, 0.3 + 0.35 * shock + 0.25 * burst - kind);
      float big = fract(s.seed * 53.3);
      // a few giant nebulae and many small ones; crowded starbursts saturate
      float b4 = big * big * big * big;
      float glow = mix(34.0, 20.0, cluster) * (sfr / (1.0 + 0.45 * sfr)) * (0.05 + 3.6 * b4 * big) * (1.0 + 0.35 * uHat * step(0.85, big));
      glow *= (1.0 - 0.45 * s.aff * smoothstep(0.8, 1.4, s.rn)) * (1.0 + 1.2 * shock);
      vec3 pink = mix(vec3(1.0, 0.17, 0.40), vec3(1.0, 0.34, 0.50), fract(s.seed * 7.7));
      col = mix(col, mix(pink, vec3(0.50, 0.70, 1.0), cluster), lit);
      flux = mix(flux, glow, lit);
      sigma = (0.7 + 3.4 * b4) * uPx * clamp(uPxPerUnit / (depth * 210.0 * uPx), 0.6, 1.7);
      vKnot = fract(s.seed * 17.9);
    }
  } else {
    col = vec3(1.0, 0.62, 0.36);
    flux = 0.30 * lum;
  }

  // Extinction by the dust layer: stars behind it are dimmed and reddened, stars in front are not.
  vec4 dust = texture(uDust, ndc * 0.5 + 0.5);
  float layer = dust.r > 1e-4 ? dust.g / dust.r : 0.0;
  float behind = smoothstep(-0.07, 0.07, (depth - uRefDepth) - layer);
  vec3 T = exp(-vec3(0.62, 0.90, 1.30) * opacity(dust.r) * (0.12 + 0.88 * behind));

  float size = 2.0;
  vSigma = sigma;
  if (sigma > 0.0) size = min(ceil((vKnot < 0.0 ? 5.0 : 7.0) * sigma) + 1.0, 64.0);
  gl_PointSize = size;
  vColor = col * T * (flux * uGain * uFade / (depth * depth));
}`;
  const STAR_FS = `
flat in vec2 vCentre;
flat in float vSigma, vKnot;
in vec3 vColor;
out vec4 o;
void main() {
  vec2 f = gl_FragCoord.xy - vCentre;
  // Bilinear weights over 2x2 pixels keep faint stars from twinkling as they move.
  if (vSigma == 0.0) { o = vec4(vColor * max(0.0, 1.0 - abs(f.x)) * max(0.0, 1.0 - abs(f.y)), 1.0); return; }
  vec2 q = f / vSigma;
  vec3 core = vec3(0.0);
  if (vKnot >= 0.0) {
    // a nebula has a ragged edge and, at its heart, the young cluster that lights it
    float a = atan(q.y, q.x + 1e-5) + vKnot * 6.2831853;
    q /= 1.0 + 0.28 * sin(3.0 * a) + 0.17 * sin(5.0 * a + vKnot * 40.0);
    core = vec3(1.2, 1.6, 2.2) * vColor.r * exp(-4.0 * dot(q, q));
  }
  o = vec4((vColor * exp(-0.5 * dot(q, q)) + core) / (6.2831853 * vSigma * vSigma), 1.0);
}`;

  const TENT = `
in vec2 vUv; out vec4 o;
uniform sampler2D uSrc; uniform vec2 uStep;
void main() {
  vec4 c = texture(uSrc, vUv) * 4.0;
  c += (texture(uSrc, vUv + vec2(uStep.x, 0.0)) + texture(uSrc, vUv - vec2(uStep.x, 0.0))
      + texture(uSrc, vUv + vec2(0.0, uStep.y)) + texture(uSrc, vUv - vec2(0.0, uStep.y))) * 2.0;
  c += texture(uSrc, vUv + uStep) + texture(uSrc, vUv - uStep)
     + texture(uSrc, vUv + vec2(uStep.x, -uStep.y)) + texture(uSrc, vUv - vec2(uStep.x, -uStep.y));
  o = c / 16.0;
}`;
  const DOWN = `
in vec2 vUv; out vec4 o;
uniform sampler2D uSrc; uniform vec2 uTexel;
void main() {
  o = 0.25 * (texture(uSrc, vUv + uTexel * vec2(-1.0, -1.0)) + texture(uSrc, vUv + uTexel * vec2(1.0, -1.0))
            + texture(uSrc, vUv + uTexel * vec2(-1.0, 1.0)) + texture(uSrc, vUv + uTexel * vec2(1.0, 1.0)));
}`;

  // Galactic nuclei: unresolved light of the dense centre, dimmed by any dust in front of it.
  const NUCLEI = `
#include <common>
out vec4 o;
uniform sampler2D uDust;
uniform vec4 uNuc;          // pixel position, pixels per world unit, intensity
uniform float uDepth;       // view depth relative to uRefDepth
uniform float uFlare;       // starburst strength of this nucleus
uniform vec2 uRes;
void main() {
  vec4 dust = texture(uDust, gl_FragCoord.xy / uRes);
  float layer = dust.r > 1e-4 ? dust.g / dust.r : 0.0;
  float d = length(gl_FragCoord.xy - uNuc.xy) / uNuc.z;
  vec3 c = vec3(1.0, 0.86, 0.62) * 1.5 * pow(1.0 + d * d / 0.0007, -1.5)
         + vec3(1.0, 0.68, 0.36) * 0.30 * exp(-d / 0.065)
         + vec3(1.0, 0.62, 0.38) * 0.022 * exp(-d / 0.24);
  // a starburst outshines the old bulge: a wider core of hot young stars, ringed by ionised hydrogen
  c *= uNuc.w * (1.0 - 0.35 * uFlare);
  c += uFlare * (vec3(0.74, 0.86, 1.0) * (1.3 * pow(1.0 + d * d / 0.0012, -1.5) + 0.10 * exp(-d / 0.07))
               + vec3(1.0, 0.26, 0.42) * 0.012 * exp(-d / 0.18));
  float behind = smoothstep(-0.07, 0.07, uDepth - layer);
  c *= exp(-vec3(0.55, 0.82, 1.2) * 1.6 * log(1.0 + dust.r / 1.6) * (0.10 + 0.90 * behind) * (1.0 - 0.7 * uFlare));
  o = vec4(c * smoothstep(1.2, 0.8, d), 1.0);
}`;

  // Colour-preserving asinh stretch (Lupton et al. 2004), the way survey images are made.
  const COMPOSITE = `
in vec2 vUv; out vec4 o;
uniform sampler2D uLight, uMid, uWide, uDust, uSky;
uniform float uStretch, uQ, uFade;
void main() {
  vec4 dust = texture(uDust, vUv);
  // the blurred light would fill the dust lanes back in, so the dust dims it too
  vec3 lane = exp(-vec3(0.35, 0.5, 0.7) * dust.r);
  vec3 L = texture(uLight, vUv).rgb + (0.30 * texture(uMid, vUv).rgb + 0.55 * texture(uWide, vUv).rgb) * lane;
  // faint ionised gas where stars are forming
  L += vec3(0.75, 0.20, 0.45) * min(dust.b, 8.0) * 0.010 * lane;
  L *= uStretch;
  float I = dot(L, vec3(0.3333));
  float F = asinh(uQ * I) / asinh(uQ);
  vec3 c = I > 1e-6 ? L * (F / I) : vec3(0.0);
  // sensor-like saturation: very bright pixels roll off towards warm white
  float m = max(c.r, max(c.g, c.b));
  if (m > 0.72) {
    float m2 = 0.72 + 0.28 * (1.0 - exp(-(m - 0.72) / 0.45));
    c = mix(c * (m2 / m), vec3(m2, m2 * 0.97, m2 * 0.92), smoothstep(0.9, 2.2, m) * 0.7);
  }
  c = max(mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 1.22), 0.0);
  vec3 sky = texture(uSky, vUv).rgb * exp(-vec3(0.5, 0.7, 0.95) * dust.r);
  o = vec4((sky * (1.0 - min(F, 1.0) * 0.8) + c) * uFade, 1.0);
}`;

  // The sky: faint stars and very distant galaxies, fixed on the celestial sphere.
  const SKY_VS = `
#include <hash>
uniform mat4 uRot;
uniform float uPx;
uniform int uGalaxies;
out vec3 vColor;
out vec4 vShape;       // cos, sin, axis ratio, spiral strength
void main() {
  uvec3 h = pcg3d(uvec3(uint(gl_VertexID), uint(uGalaxies) * 77u + 5u, 11u));
  uvec3 j = pcg3d(h);
  vec3 a = vec3(h) * 2.3283064e-10, b = vec3(j) * 2.3283064e-10;
  float z = 2.0 * a.x - 1.0, phi = 6.2831853 * a.y;
  vec3 dir = vec3(sqrt(1.0 - z * z) * cos(phi), z, sqrt(1.0 - z * z) * sin(phi));
  gl_Position = uRot * vec4(dir, 1.0);
  if (uGalaxies == 0) {
    float mag = pow(b.x, 14.0);
    gl_PointSize = max(1.0, (1.2 + 1.8 * mag) * uPx);
    vec3 tint = mix(vec3(1.0, 0.72, 0.48), vec3(0.62, 0.74, 1.0), b.y);
    vColor = tint * (0.012 + 0.06 * b.z * b.z + 0.9 * mag);
    vShape = vec4(0.0);
  } else {
    float big = pow(b.x, 9.0);
    gl_PointSize = (3.0 + 46.0 * big) * uPx;
    float ang = 6.2831853 * b.y;
    bool spiral = a.z < 0.45;
    vShape = vec4(cos(ang), sin(ang), 0.22 + 0.7 * fract(b.z * 7.0), spiral ? 1.0 : 0.0);
    vec3 tint = spiral ? vec3(0.55, 0.66, 1.0) : mix(vec3(1.0, 0.62, 0.34), vec3(1.0, 0.82, 0.62), b.z);
    vColor = tint * (0.030 + 0.11 * b.z * b.z + 0.08 * big);
  }
}`;
  const SKY_FS = `
in vec3 vColor;
in vec4 vShape;
out vec4 o;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float w;
  if (vShape.z == 0.0) w = exp(-dot(q, q) * 3.0);
  else {
    vec2 e = mat2(vShape.x, -vShape.y, vShape.y, vShape.x) * q;
    e.y /= vShape.z;
    float r = length(e);
    float arms = 1.0 + vShape.w * 0.9 * cos(2.0 * atan(e.y, e.x + 1e-5) + 9.0 * r);
    w = (exp(-r * 5.0) * arms + 1.6 * exp(-r * r * 60.0)) * smoothstep(1.0, 0.7, length(q));
  }
  o = vec4(vColor * w, 1.0);
}`;

  // A few foreground stars of our own galaxy, with the four diffraction spikes of a space telescope.
  const SPIKE_VS = `
uniform mat4 uRot;
uniform vec4 uStar[9];     // direction, brightness
uniform vec4 uTint[9];
uniform float uPx;
out vec3 vColor;
out float vSize;
void main() {
  vec4 s = uStar[gl_VertexID];
  gl_Position = uRot * vec4(s.xyz, 1.0);
  vSize = floor((60.0 + 190.0 * s.w) * uPx);
  gl_PointSize = vSize;
  vColor = uTint[gl_VertexID].rgb * s.w;
}`;
  const SPIKE_FS = `
in vec3 vColor;
in float vSize;
uniform float uPx;
uniform vec2 uSpike;       // strength and length of the spikes
out vec4 o;
void main() {
  vec2 p = (gl_PointCoord - 0.5) * vSize / uPx;      // in 1080p pixels
  vec2 q = vec2(p.x + p.y, p.x - p.y) * 0.70710678;  // spikes at 45 degrees
  float half_ = 0.5 * vSize / uPx;
  float spike = 0.0;
  for (int k = 0; k < 2; k++) {
    vec2 s = k == 0 ? q : q.yx;
    spike += exp(-abs(s.y) * 1.5) * exp(-abs(s.x) / (uSpike.y * half_)) * smoothstep(half_, half_ * 0.4, abs(s.x));
  }
  float r = length(p);
  float core = exp(-r * r / 5.0) * 2.4 + 0.12 * exp(-r / 8.0) + 0.012 * exp(-r / 30.0);
  o = vec4(vColor * (core + uSpike.x * spike) * smoothstep(half_, half_ * 0.6, r + 0.0), 1.0);
}`;

  // Sandbox aiming aid: predicted path, ghost disk and drag line.
  const AIM_VS = `
uniform mat4 uVP;
uniform vec4 uPts[160];     // world position, strength
uniform float uPx;
out float vA;
void main() {
  vec4 p = uPts[gl_VertexID];
  gl_Position = uVP * vec4(p.xyz, 1.0);
  gl_PointSize = (3.0 + 4.0 * p.w) * uPx;
  vA = p.w;
}`;
  const AIM_FS = `in float vA; out vec4 o;
void main() { vec2 q = gl_PointCoord * 2.0 - 1.0; o = vec4(vec3(0.35, 0.72, 1.0) * vA * smoothstep(1.0, 0.2, length(q)), 1.0); }`;

  // ---------------------------------------------------------------- camera

  const ACT1_TILT = 0.74;                  // Act I ends looking down on its disc at this angle
  const OPEN_DIST = 3.5;                   // ...with the disc filling the frame
  const HOLE_X = 0.05, HOLE_Y = 0.105;     // lens shift that puts the burst on Act III's black hole

  // Show choreography: t, yaw, pitch, distance, lens shift x, lens shift y.
  const SHOTS = [
    [0, -0.10, 0.86, 8.7, 0.02, 0.07],
    [5, 0.14, 0.74, 6.3, 0.08, 0.05],
    [9, 0.40, 0.60, 8.0, 0.03, 0.02],
    [13, 0.62, 0.50, 8.4, 0.00, 0.00],
    [16, 0.80, 0.60, 5.4, 0.00, 0.00],
  ];
  function shotAt(t) {
    const last = SHOTS.length - 1;
    if (t >= SHOTS[last][0]) return SHOTS[last].slice(1);
    let i = 0;
    while (t > SHOTS[i + 1][0]) i++;
    const a = SHOTS[i], b = SHOTS[i + 1], h = b[0] - a[0], s = (t - a[0]) / h;
    // Hermite with finite-difference tangents: continuous velocity, no stops at the keys.
    const slope = (j, c) => {
      const p = SHOTS[Math.max(0, j - 1)], n = SHOTS[Math.min(last, j + 1)];
      return (n[c] - p[c]) / (n[0] - p[0]) * (j === 0 || j === last ? 0.6 : 1);
    };
    return [1, 2, 3, 4, 5].map((c) => {
      const s2 = s * s, s3 = s2 * s;
      return (2 * s3 - 3 * s2 + 1) * a[c] + (s3 - 2 * s2 + s) * h * slope(i, c) + (-2 * s3 + 3 * s2) * b[c] + (s3 - s2) * h * slope(i + 1, c);
    });
  }

  // ---------------------------------------------------------------- scene

  EM.scene({
    id: 'gravity',
    title: 'Gravity',
    tagline: 'Two galaxies, a million particles, and gravity.',
    math: '\\ddot{\\mathbf{x}}_i = -\\sum_{k} \\frac{G M_k (\\mathbf{x}_i - \\mathbf{x}_k)}{r_{ik} (r_{ik} + a)^2}',
    facts: [
      '1,048,576 test particles (stars + gas), leapfrog on GPU',
      'Halo centres on the CPU with Chandrasekhar friction',
      'Restricted N-body after Toomre & Toomre (1972)',
      'Pink knots: star formation in arms and squeezed gas',
      'Dust: depth-aware extinction that reddens starlight',
      'Lupton asinh stretch, as used for survey images',
    ],
    controls: 'drag to launch a galaxy · wheel to zoom',
    post: { bloom: 0.55, exposure: 1.0, vignette: 0.28, grain: 0.03, aberration: 0.0005, tonemap: 'none' },
    physics: { PHYS, encounter, stepCores, pairPull, patternSpeed },

    create(G, env) {
      const gl = G.gl;
      const state = G.pingpong(TEXW, TEXH, { format: 'rgba32f', filter: 'nearest', count: 2 });
      const rho0 = G.target(TEXW, TEXH, { format: 'r32f', filter: 'nearest' });
      const grid = G.target(1024, 512, { format: 'rgba16f' });
      // Summed gas velocity and count per cell, for the gas drag (needs float32 blending).
      const flow = G.ext.floatBlend ? G.target(1024, 512, { format: 'rgba32f' }) : null;

      const prog = {
        init: G.program(INIT, { name: 'gravity-init' }),
        update: G.program(UPDATE, { name: 'gravity-leapfrog' }),
        splat: G.program(SPLAT_FS, { name: 'gravity-grid', vertex: SPLAT_VS }),
        rho0: G.program(RHO0, { name: 'gravity-rho0' }),
        map: G.program(MAP, { name: 'gravity-map' }),
        dust: G.program(DUST_FS, { name: 'gravity-dust', vertex: DUST_VS }),
        stars: G.program(STAR_FS, { name: 'gravity-stars', vertex: STAR_VS }),
        nuclei: G.program(NUCLEI, { name: 'gravity-nuclei' }),
        tent: G.program(TENT, { name: 'gravity-tent' }),
        down: G.program(DOWN, { name: 'gravity-down' }),
        composite: G.program(COMPOSITE, { name: 'gravity-composite' }),
        sky: G.program(SKY_FS, { name: 'gravity-sky', vertex: SKY_VS }),
        spikes: G.program(SPIKE_FS, { name: 'gravity-spikes', vertex: SPIKE_VS }),
        aim: G.program(AIM_FS, { name: 'gravity-aim', vertex: AIM_VS }),
      };

      // render targets (size-dependent)
      let buf = null;
      let W = env.width, H = env.height;
      function makeBuffers(w, h) {
        W = w; H = h;
        if (buf) Object.values(buf).forEach((t) => t.dispose());
        const t = (d) => G.target(Math.ceil(w / d), Math.ceil(h / d), { format: 'rgba16f' });
        buf = { light: t(1), sky: t(1), half: t(2), quarter: t(4), mid: t(4), eighth: t(8), sixteenth: t(16), wide: t(16), dustRaw: t(2), dust: t(2), map: t(4) };
      }
      makeBuffers(W, H);

      // --- state ------------------------------------------------------------
      let cores, slots, simT, rng, zoom, zoomTarget, drag, launches, lastLaunch, lastTouch, epoch, view;
      let burst, gaps;       // the current starburst, and each pair of nuclei's last separation
      const gridC = [0, 0, 0], gridH = [5.2, 1.7, 5.2];

      function initSlot(i) {
        const s = slots[i], { row, rows } = SLOTS[i];
        const uniforms = {
          uFirst: row * TEXW, uCount: rows * TEXW, uCorePos: cores[i].x, uCoreVel: cores[i].v,
          uE1: s.basis.e1, uE2: s.basis.e2, uN: s.basis.n,
          uMass: cores[i].m, uScale: s.scale, uPsi: s.psi0, uK: s.k, uSeed: s.seed, uEcc: 0.065,
          uHalo: PHYS.halo, uSoft: PHYS.soft,
        };
        G.quad(prog.init, uniforms, state.read, { viewport: [0, row, TEXW, rows] });
        s.born = simT;
      }

      // The grid follows the galaxies, snapped to whole cells so that it does not shimmer.
      function centreGrid() {
        let m = 0; const c = [0, 0, 0];
        cores.forEach((k) => { if (k.m > 0) { m += k.m; for (let a = 0; a < 3; a++) c[a] += k.m * k.x[a]; } });
        const cell = [gridH[0] / 64, gridH[1] / 16, gridH[2] / 64];
        for (let a = 0; a < 3; a++) gridC[a] = Math.round(c[a] / (m || 1) / cell[a]) * cell[a];
      }
      function gasRange(i) {
        const { row, rows } = SLOTS[i], n = rows * TEXW;
        const first = Math.ceil(POP.young * n), end = Math.floor(POP.gas * n);
        return { first: row * TEXW + first, count: end - first };
      }
      function splatGrid() {
        centreGrid();
        G.clear(grid);
        slots.forEach((s, i) => {
          if (!s.active) return;
          const { first, count } = gasRange(i);
          G.points(prog.splat, count, { uPos: state.read.textures[0], uVel: state.read.textures[1], uMomentum: 0, uGridC: gridC, uGridH: gridH, uChannel: [0, 1, 2, 3].map((k) => (k === i ? 1 : 0)) }, grid, { blend: 'add', first });
        });
      }
      function referenceDensity(i) {
        const { row, rows } = SLOTS[i];
        G.quad(prog.rho0, { uPos: state.read.textures[0], uGrid: grid, uGridC: gridC, uGridH: gridH }, rho0, { viewport: [0, row, TEXW, rows] });
      }

      function reset() {
        simT = 0; zoom = 1; zoomTarget = 1; drag = null; launches = 0; lastLaunch = 0; lastTouch = -100; epoch = 0; view = null;
        burst = null; gaps = [];
        rng = env.rng(1);
        const two = encounter();
        cores = [two[0], two[1], { m: 0, x: [0, 0, 0], v: [0, 0, 0] }, { m: 0, x: [0, 0, 0], v: [0, 0, 0] }];
        slots = [
          { active: true, fade: 1, basis: diskBasis(0.42, 1.95), scale: 1.0, psi0: 2.37, k: -2.5, seed: 11 },
          { active: true, fade: 1, basis: diskBasis(1.08, 2.85), scale: 0.84, psi0: 2.4, k: -1.45, seed: 23 },
          { active: false, fade: 0, basis: diskBasis(0, 0), scale: 0.7, psi0: 0, k: -1.6, seed: 37 },
          { active: false, fade: 0, basis: diskBasis(0, 0), scale: 0.7, psi0: 0, k: -1.6, seed: 41 },
        ];
        slots.forEach((s, i) => { s.speed = patternSpeed(cores[i].m || 0.6, 0.6 * s.scale); });
        initSlot(0);
        initSlot(1);
        splatGrid();
        referenceDensity(0);
        referenceDensity(1);
      }

      // --- camera -----------------------------------------------------------
      // show adds the dive that ends the act; the sandbox never ends.
      function camera(t, aspect, show) {
        let [yaw, pitch, dist, sx, sy] = shotAt(t);
        let target = [0, 0, 0];
        if (t > 16) {
          yaw += 0.038 * (t - 16);
          pitch += 0.14 * Math.sin((t - 16) * 0.09);
        }
        // Sandbox: frame whatever is there, weighted by mass, and pull back if it spreads out.
        if (view) {
          const b = smoothstep(14, 22, t);
          for (let a = 0; a < 3; a++) target[a] = view.centre[a] * b;
          dist = lerp(dist, view.dist, b);
        }
        // Open tight on galaxy A, posed like the disc Act I ends on, then pull back to meet galaxy B.
        const open = 1 - smoothstep(0.3, 3.8, t);
        if (open > 0) {
          const n = slots[0].basis.n;
          yaw = lerp(yaw, Math.atan2(n[0], n[2]), open);
          pitch = lerp(pitch, Math.asin(n[1]) - (Math.PI / 2 - ACT1_TILT), open);
          dist *= Math.pow(OPEN_DIST / dist, open);
          sx *= 1 - open; sy *= 1 - open;
          target = v3.mix(target, cores[0].x, open);
        }
        // Dive at galaxy A's nucleus as it bursts, leaving it where Act III's black hole appears.
        if (show) {
          const dive = smoothstep(13.6, 15.7, t);
          target = v3.mix(target, cores[0].x, dive);
          dist *= 1 - 0.45 * smoothstep(14.4, 16.6, t);
          sx = lerp(sx, HOLE_X, dive); sy = lerp(sy, HOLE_Y, dive);
        }
        const fit = aspect < 1.5 ? Math.pow(1.5 / aspect, 1.15) : 1;     // step back in narrow windows,
        dist *= zoom * lerp(fit, 1, open);                               // but not while matching Act I
        const eye = [target[0] + dist * Math.sin(yaw) * Math.cos(pitch), target[1] + dist * Math.sin(pitch), target[2] + dist * Math.cos(yaw) * Math.cos(pitch)];
        const fov = 0.56;
        const proj = m4.perspective(fov, aspect, 0.1, 200);
        proj[0] = -proj[0];                  // mirrored view: galaxy A then winds the same way as Act I's disc
        proj[8] = -2 * sx; proj[9] = -2 * sy;                    // lens shift keeps the hero clear of the title card
        const viewM = m4.lookAt(eye, target, [0, 1, 0]);
        const rot = viewM.slice(); rot[12] = rot[13] = rot[14] = 0;
        const forward = v3.norm(v3.sub(target, eye));
        const side = v3.norm(v3.cross(forward, [0, 1, 0]));
        const right = v3.scale(side, -1), up = v3.cross(side, forward);      // screen right and up
        return { eye, target, dist, forward, right, up, tan: Math.tan(fov / 2), sx, sy, aspect, proj, vp: m4.mul(proj, viewM), rot: m4.mul(proj, rot) };
      }

      // Screen point (0..1, y up) to the horizontal plane through the centre of mass.
      function onPlane(cam, x, y, height) {
        const nx = (x * 2 - 1 - 2 * cam.sx) * cam.tan * cam.aspect, ny = (y * 2 - 1 - 2 * cam.sy) * cam.tan;
        const dir = v3.norm([0, 1, 2].map((a) => cam.forward[a] + cam.right[a] * nx + cam.up[a] * ny));
        let s = dir[1] < -0.05 ? (height - cam.eye[1]) / dir[1] : cam.dist;
        s = clamp(s, 0.5, cam.dist * 2.2);
        return [cam.eye[0] + dir[0] * s, height, cam.eye[2] + dir[2] * s];
      }

      function dragPoints(cam) {
        const height = centreOfMass().x[1];
        return [onPlane(cam, drag.x0, drag.y0, height), onPlane(cam, drag.x1, drag.y1, height)];
      }

      function centreOfMass() {
        let m = 0; const x = [0, 0, 0], v = [0, 0, 0];
        cores.forEach((c) => {
          if (!(c.m > 0)) return;
          m += c.m;
          for (let a = 0; a < 3; a++) { x[a] += c.m * c.x[a]; v[a] += c.m * c.v[a]; }
        });
        return { m, x: x.map((q) => q / (m || 1)), v: v.map((q) => q / (m || 1)) };
      }

      // --- intruders ----------------------------------------------------------
      function newCore(from, to) {
        const com = centreOfMass();
        let d = v3.sub(to, from);
        if (v3.len(d) < 0.15) d = v3.scale(v3.norm(v3.sub(com.x, from)), 1.1);
        const speed = clamp(v3.len(d) * 0.4, 0.2, 1.7);     // most drags stay gravitationally bound
        const v = v3.norm(d).map((q, a) => q * speed + com.v[a]);
        return { m: 0.62, x: from.slice(), v };
      }
      // Tilt the new disk towards its orbit's angular momentum: prograde passes make long tails.
      function diskFor(core, random = env.rng(1000 + launches)) {
        const com = centreOfMass();
        let L = v3.cross(v3.sub(core.x, com.x), v3.sub(core.v, com.v));
        L = v3.len(L) > 0.05 ? v3.norm(L) : [0, 1, 0];
        const n = v3.norm([L[0] + (random() - 0.5) * 1.3, L[1] + (random() - 0.5) * 1.3, L[2] + (random() - 0.5) * 1.3]);
        const e1 = v3.norm(v3.cross(n, Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 0, 1]));
        return { e1, e2: v3.cross(n, e1), n };
      }
      function launch(from, to) {
        const i = 2 + (launches % 2);
        cores[i] = newCore(from, to);
        const basis = diskFor(cores[i]);        // the same disk the aiming preview showed
        launches++;
        gaps = [];                              // the slot's old separations mean nothing now
        if (burst?.i === i || burst?.j === i) burst = null;
        const s = slots[i];
        Object.assign(s, { active: true, fade: 0, basis, psi0: rng() * 6.28, seed: 100 + launches * 13, host: undefined, quenchAt: undefined });
        s.speed = patternSpeed(cores[i].m, 0.6 * s.scale);
        initSlot(i);
        splatGrid();
        referenceDensity(i);
        lastLaunch = simT;
      }

      // Nuclei that have met coalesce; strays that escape are retired.
      function tidyCores() {
        const com = centreOfMass();
        for (let i = 0; i < 4; i++) {
          const a = cores[i];
          if (!(a.m > 0)) continue;
          if (v3.len(v3.sub(a.x, com.x)) > 16) { a.m = 0; continue; }
          for (let j = i + 1; j < 4; j++) {
            const b = cores[j];
            if (!(b.m > 0) || v3.len(v3.sub(a.x, b.x)) > 0.09 || v3.len(v3.sub(a.v, b.v)) > 0.45) continue;
            const M = a.m + b.m;
            a.x = v3.scale(v3.add(v3.scale(a.x, a.m), v3.scale(b.x, b.m)), 1 / M);
            a.v = v3.scale(v3.add(v3.scale(a.v, a.m), v3.scale(b.v, b.m)), 1 / M);
            a.m = Math.min(M, 2.6);
            b.m = 0;
            slots[j].host = i;
            slots[i].quenchAt ??= simT;
            slots[j].quenchAt ??= simT;
            ignite(i, i);
          }
        }
      }

      // --- starbursts -------------------------------------------------------
      // When two nuclei swing within 0.6 of each other or merge, the gas there lights up. In the show
      // that is the second passage (0.41 at 15.15 s; the first stays 1.08 apart). The orbit pulls the
      // trigger; the extra light is drawn, not simulated.
      const ignite = (i, j) => { if (!burst || simT - burst.t > 4) burst = { t: simT, i, j }; };
      function watchNuclei() {
        for (let i = 0; i < 4; i++) {
          for (let j = i + 1; j < 4; j++) {
            const a = cores[i], b = cores[j], key = i * 4 + j, last = gaps[key];
            if (!(a.m > 0 && b.m > 0)) { gaps[key] = null; continue; }
            const d = v3.len(v3.sub(a.x, b.x));
            if (last?.falling && d > last.d && last.d < 0.6) ignite(i, j);
            gaps[key] = { d, falling: !!last && d < last.d };
          }
        }
      }
      // A flash on ignition, still swelling as the act ends, then a slow fade (seen in the sandbox).
      function burstLevel() {
        if (!burst) return 0;
        const s = simT - burst.t;
        const shape = 0.7 + 0.45 * Math.exp(-s / 0.2) + 0.3 * smoothstep(0.15, 0.85, s);
        return (1 - Math.exp(-s / 0.04)) * shape * Math.exp(-Math.max(0, s - 1.5) / 3);
      }
      // Gas left to burn in a slot's galaxy: all of it until it merges, then less and less.
      const quench = (i) => (slots[i].quenchAt === undefined ? 1 : 0.08 + 0.92 * Math.exp(-(simT - slots[i].quenchAt) / 5));
      function burstUniforms() {
        const level = burstLevel();
        if (!(level > 0)) return new Float32Array(8);
        const { i, j } = burst;
        return new Float32Array([...coreOf(i).x, level * quench(i), ...coreOf(j).x, 0.55 * level * quench(j)]);   // nucleus A leads
      }
      const coreOf = (i) => { let k = i; while (!(cores[k].m > 0) && slots[k].host !== undefined) k = slots[k].host; return cores[k]; };

      // --- step ---------------------------------------------------------------
      function update(ctx) {
        const inp = ctx.input;
        const aspect = W / H;
        const cam = camera(ctx.t, aspect, ctx.mode === 'show');
        if (inp.active && (inp.down || inp.wheel)) lastTouch = simT;
        if (inp.wheel) zoomTarget = clamp(zoomTarget * Math.exp(inp.wheel * 0.09), 0.4, 2.4);
        zoom += (zoomTarget - zoom) * 0.12;

        if (inp.pressed) drag = { x0: inp.x, y0: inp.y, x1: inp.x, y1: inp.y };
        if (drag) {
          drag.x1 = inp.x; drag.y1 = inp.y;
          if (inp.released || !inp.down) { launch(...dragPoints(cam)); drag = null; }
        }
        // Left alone in the sandbox, the universe keeps sending new galaxies (and now and then
        // starts over, so that there are always thin disks to tear apart).
        if (ctx.mode === 'sandbox' && !drag && simT - lastTouch > 14) {
          if (simT - epoch > 95) restart();
          else if (simT > 24 && simT - lastLaunch > 17) {
            const a = rng() * 6.283, c = centreOfMass().x;
            const from = [c[0] + 5.2 * Math.cos(a), c[1] + (rng() - 0.5) * 1.6, c[2] + 5.2 * Math.sin(a)];
            const side = rng() < 0.5 ? -1 : 1;
            launch(from, [from[0] + (c[0] - from[0]) * 0.3 - side * 0.55 * Math.sin(a), c[1], from[2] + (c[2] - from[2]) * 0.3 + side * 0.55 * Math.cos(a)]);
          }
        }

        const gasFirst = [0, 0, 0, 0], gasEnd = [0, 0, 0, 0];
        if (flow) {
          centreGrid();
          G.clear(flow);
          slots.forEach((s, i) => {
            if (!s.active) return;
            const { first, count } = gasRange(i);
            gasFirst[i] = first; gasEnd[i] = first + count;
            G.points(prog.splat, count, { uPos: state.read.textures[0], uVel: state.read.textures[1], uMomentum: 1, uGridC: gridC, uGridH: gridH }, flow, { blend: 'add', first });
          });
        }

        const half = stepCores(cores, PHYS.dt);
        tidyCores();
        watchNuclei();
        const u = new Float32Array(16);
        half.forEach((p, i) => u.set([p[0], p[1], p[2], cores[i].m], i * 4));
        G.quad(prog.update, {
          uPos: state.read.textures[0], uVel: state.read.textures[1], uCore: u, uDt: PHYS.dt, uHalo: PHYS.halo, uSoft: PHYS.soft,
          uGrid: flow || grid, uGridC: gridC, uGridH: gridH, uStick: flow ? PHYS.stick : 0, uGasFirst: gasFirst, uGasEnd: gasEnd,
        }, state.write);
        state.swap();
        simT += PHYS.dt;
        slots.forEach((s) => { if (s.active) s.fade = Math.min(1, s.fade + PHYS.dt / 0.8); });

        // Where the sandbox camera should look (smoothed).
        const now = centreOfMass();
        let spread = 0;
        cores.forEach((c) => { if (c.m > 0) spread = Math.max(spread, Math.min(7, v3.len(v3.sub(c.x, now.x)))); });
        const want = 7.0 + 1.25 * spread;
        if (!view) view = { centre: now.x.slice(), dist: 7.6 };
        for (let a = 0; a < 3; a++) view.centre[a] += (now.x[a] - view.centre[a]) * 0.015;
        view.dist += (want - view.dist) * 0.008;
      }

      function restart() {
        const t = simT;
        const two = encounter({ turn: -1.1 + rng() * 6.28, rp: 0.75 + 0.5 * rng() });
        cores = [two[0], two[1], { m: 0, x: [0, 0, 0], v: [0, 0, 0] }, { m: 0, x: [0, 0, 0], v: [0, 0, 0] }];
        slots.forEach((s, i) => {
          s.host = undefined;
          s.quenchAt = undefined;
          s.active = i < 2;
          s.fade = 0;
          if (i < 2) Object.assign(s, { basis: diskBasis(0.3 + rng() * 0.9, rng() * 6.28), psi0: rng() * 6.28, seed: s.seed + 1000 });
        });
        initSlot(0);
        initSlot(1);
        splatGrid();
        referenceDensity(0);
        referenceDensity(1);
        epoch = t; lastLaunch = t; view = { centre: [0, 0, 0], dist: 9.2 };
        burst = null; gaps = [];
      }

      // --- draw ---------------------------------------------------------------
      // Uniforms shared by the dust and star passes for one slot.
      function slotUniforms(i, cam, bursts) {
        const s = slots[i], { row, rows } = SLOTS[i];
        return {
          uPos: state.read.textures[0], uVel: state.read.textures[1], uRho0: rho0, uGrid: grid, uGridC: gridC, uGridH: gridH,
          uVP: cam.vp, uFirst: row * TEXW, uCount: rows * TEXW, uCorePos: coreOf(i).x,
          uE1: s.basis.e1, uE2: s.basis.e2, uN: s.basis.n,
          uPsi: s.psi0 + s.speed * (simT - s.born), uK: s.k, uScale: s.scale, uRefDepth: cam.dist,
          uBurst: bursts,
          uMask: [0, 1, 2, 3].map((k) => (k === i ? 1 : 0)),
          uQuench: quench(i),
        };
      }

      function downsample(src, dst) { G.quad(prog.down, { uSrc: src, uTexel: [1 / src.w, 1 / src.h] }, dst); }

      function render(dst, ctx) {
        if (dst.w !== W || dst.h !== H) makeBuffers(dst.w, dst.h);
        const cam = camera(ctx.t, dst.w / dst.h, ctx.mode === 'show');
        const audio = ctx.audio;
        const uPx = dst.h / 1080;
        const active = slots.map((s, i) => (s.active ? i : -1)).filter((i) => i >= 0);
        const pxPerUnit = (h) => cam.proj[5] * h * 0.5;
        const bursts = burstUniforms();
        splatGrid();

        // 1. dust column and depth, half resolution
        G.clear(buf.dustRaw);
        for (const i of active) {
          const { first, count } = gasRange(i);
          G.points(prog.dust, count, { ...slotUniforms(i, cam, bursts), uPxPerUnit: pxPerUnit(buf.dustRaw.h), uMassPerStar: 1.7 * slots[i].fade / (SLOTS[0].rows * TEXW * (POP.gas - POP.young)) }, buf.dustRaw, { blend: 'add', first });
        }
        G.quad(prog.tent, { uSrc: buf.dustRaw, uStep: [1 / buf.dustRaw.w, 1 / buf.dustRaw.h] }, buf.dust);

        // 2. starlight, with per-star extinction
        G.clear(buf.light);
        // Brightness that is independent of resolution (flux per pixel) and of distance (1/d^2).
        const gain = 0.97 * uPx * uPx;
        for (const i of active) {
          const { row, rows } = SLOTS[i];
          G.points(prog.stars, rows * TEXW, {
            ...slotUniforms(i, cam, bursts), uDust: buf.dust, uRes: [dst.w, dst.h], uPx, uPxPerUnit: pxPerUnit(dst.h),
            uGain: gain * (1 + 0.05 * audio.energy), uFade: slots[i].fade, uHat: audio.hat,
          }, buf.light, { blend: 'add', first: row * TEXW });
        }

        // 3. nuclei
        cores.forEach((c, i) => {
          if (!(c.m > 0)) return;
          const p = cam.vp;
          const cw = p[3] * c.x[0] + p[7] * c.x[1] + p[11] * c.x[2] + p[15];
          if (cw < 0.2) return;
          const sx = (p[0] * c.x[0] + p[4] * c.x[1] + p[8] * c.x[2] + p[12]) / cw;
          const sy = (p[1] * c.x[0] + p[5] * c.x[1] + p[9] * c.x[2] + p[13]) / cw;
          let near = 0;
          cores.forEach((o, j) => { if (j !== i && o.m > 0) near = Math.max(near, smoothstep(1.4, 0.25, v3.len(v3.sub(o.x, c.x)))); });
          const glow = 0.62 * Math.pow(c.m, 0.6) * slots[i].fade * (1 + 0.45 * near + 0.16 * audio.kick);
          const bursting = !burst ? 0 : coreOf(burst.i) === c ? bursts[3] : coreOf(burst.j) === c ? bursts[7] : 0;
          const px = (sx * 0.5 + 0.5) * dst.w, py = (sy * 0.5 + 0.5) * dst.h, unit = pxPerUnit(dst.h) / cw, reach = 1.2 * unit;
          G.quad(prog.nuclei, { uDust: buf.dust, uNuc: [px, py, unit, glow], uDepth: cw - cam.dist, uRes: [dst.w, dst.h], uFlare: bursting }, buf.light,
            { blend: 'add', viewport: [Math.floor(px - reach), Math.floor(py - reach), Math.ceil(2 * reach), Math.ceil(2 * reach)] });
        });

        // 4. the unresolved glow of many stars
        downsample(buf.light, buf.half);
        downsample(buf.half, buf.quarter);
        G.quad(prog.tent, { uSrc: buf.quarter, uStep: [1 / buf.quarter.w, 1 / buf.quarter.h] }, buf.mid);
        downsample(buf.quarter, buf.eighth);
        downsample(buf.eighth, buf.sixteenth);
        G.quad(prog.tent, { uSrc: buf.sixteenth, uStep: [1.5 / buf.sixteenth.w, 1.5 / buf.sixteenth.h] }, buf.wide);

        // 5. sky, then the galaxies over it
        G.clear(buf.sky);
        G.points(prog.sky, 5200, { uRot: cam.rot, uPx, uGalaxies: 0 }, buf.sky, { blend: 'add' });
        G.points(prog.sky, 900, { uRot: cam.rot, uPx, uGalaxies: 1 }, buf.sky, { blend: 'add' });
        G.quad(prog.composite, { uLight: buf.light, uMid: buf.mid, uWide: buf.wide, uDust: buf.dust, uSky: buf.sky, uStretch: 1.4, uQ: 6.0, uFade: 1 }, dst);
        G.points(prog.spikes, 9, { uRot: cam.rot, uStar: spikeStars, uTint: spikeTints, uPx, uSpike: [0.34, 0.2] }, dst, { blend: 'add' });
        if (bursts[3] > 0.01) drawBurstSpikes(dst, cam, bursts, uPx);

        if (drag) drawAim(dst, cam, uPx);
      }

      // Foreground stars, placed relative to the opening view so the composition is deliberate.
      const spikeStars = new Float32Array(36), spikeTints = new Float32Array(36);
      (() => {
        const at = [[0.80, 0.62, 0.62], [-0.72, 0.70, 0.40], [0.30, -0.66, 0.20], [-0.93, -0.05, 0.16], [1.35, -0.25, 0.42], [1.05, 0.93, 0.12], [-0.22, 0.88, 0.10], [1.7, 0.45, 0.25], [2.1, -0.6, 0.3]];
        const tints = [[1.0, 0.9, 0.78], [0.72, 0.82, 1.0], [1.0, 0.78, 0.55]];
        const [yaw, pitch] = shotAt(3);
        const f = [-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
        const r = v3.norm(v3.cross(f, [0, 1, 0])), u = v3.cross(r, f);
        at.forEach(([x, y, b], i) => {
          const d = v3.norm([0, 1, 2].map((a) => f[a] - r[a] * x * 0.51 + u[a] * y * 0.29));   // -r: mirrored view
          spikeStars.set([...d, b], i * 4);
          spikeTints.set([...tints[i % 3], 1], i * 4);
        });
      })();

      // The starburst is bright enough to show the telescope's diffraction spikes, like the foreground stars.
      function drawBurstSpikes(dst, cam, bursts, uPx) {
        const stars = new Float32Array(36), tints = new Float32Array(36);
        for (let k = 0; k < 2; k++) {
          const p = [0, 1, 2].map((a) => bursts[4 * k + a] - cam.eye[a]);  // uRot * (p - eye) lands on p
          stars.set([...p, bursts[4 * k + 3] * (k ? 1.0 : 2.7)], 4 * k);
          tints.set([0.82, 0.90, 1.0, 1], 4 * k);
        }
        G.points(prog.spikes, 2, { uRot: cam.rot, uStar: stars, uTint: tints, uPx, uSpike: [1.1, 0.42] }, dst, { blend: 'add' });
      }

      function drawAim(dst, cam, uPx) {
        const pts = new Float32Array(640);
        let n = 0;
        const put = (p, a) => { if (n < 160) pts.set([p[0], p[1], p[2], a], 4 * n++); };
        const [from, to] = dragPoints(cam);
        const probe = newCore(from, to);
        // the drag itself
        for (let i = 0; i <= 14; i++) put(v3.mix(from, to, i / 14), 0.25 + 0.5 * (i / 14));
        // the ghost disk
        const basis = diskFor(probe, env.rng(1000 + launches));
        for (let i = 0; i < 40; i++) {
          const a = (i / 40) * 6.2832;
          put([0, 1, 2].map((k) => from[k] + 0.62 * (Math.cos(a) * basis.e1[k] + Math.sin(a) * basis.e2[k])), 0.55);
        }
        // where it will go: integrate the centres forward
        const copy = cores.map((c) => ({ m: c.m, x: c.x.slice(), v: c.v.slice() }));
        const slot = 2 + (launches % 2);
        copy[slot] = probe;
        for (let i = 0; i < 420 && n < 160; i++) {
          stepCores(copy, 1 / 60);
          if (i % 4 === 0) put(copy[slot].x, 0.95 * (1 - i / 440));
        }
        G.points(prog.aim, n, { uVP: cam.vp, uPts: pts, uPx }, dst, { blend: 'add' });
      }

      reset();

      return {
        reset,
        update,
        render,
        resize(w, h) { makeBuffers(w, h); },
        post(ctx) { return { bloom: 0.5 + 0.12 * ctx.audio.energy + 0.1 * burstLevel() }; },
        debug() {
          G.quad(prog.map, { uGrid: grid }, buf.map);
          return [
            { label: 'particle positions: |x y z| (rgba32f, one texel each)', tex: state.read.textures[0], mode: 'abs', scale: 0.4 },
            { label: 'particle velocities (rgba32f)', tex: state.read.textures[1], mode: 'vec', scale: 1 },
            { label: 'gas density map (3D grid summed vertically)', tex: buf.map, mode: 'rgb', scale: 1 },
            { label: 'dust column density (half res)', tex: buf.dust, mode: 'r', scale: 0.12 },
          ];
        },
        stats() {
          const live = cores.filter((c) => c.m > 0);
          let sep = 0, speed = 0;
          if (live.length > 1) { sep = v3.len(v3.sub(live[0].x, live[1].x)); speed = v3.len(v3.sub(live[0].v, live[1].v)); }
          const count = slots.reduce((n, s, i) => n + (s.active ? SLOTS[i].rows * TEXW : 0), 0);
          return [
            `${count.toLocaleString('en-US')} particles · ${live.length > 1 ? `${live.length} nuclei` : 'nuclei merged'}`,
            `t = ${Math.round(simT * 87)} Myr after first frame`,
            live.length > 1 ? `separation ${(sep * 15).toFixed(0)} kpc · ${(speed * 169).toFixed(0)} km/s` : 'remnant settling',
          ];
        },
        dispose() {
          state.dispose(); rho0.dispose(); grid.dispose(); flow?.dispose();
          Object.values(buf).forEach((t) => t.dispose());
          Object.values(prog).forEach((p) => gl.deleteProgram(p.prog));
        },
      };
    },
  });
})();
