// Act III · SPACETIME: a black hole, drawn by following light backwards through curved space-time.
//
// Units: rs = 2GM/c² = 1 and c = 1. Horizon r = 1, photon sphere r = 1.5, ISCO r = 3.
// A photon's orbit lies in a plane through the hole, so each pixel integrates the exact null
// geodesic in that plane, with u = 1/r:      u'' = -u + 1.5 u²      (' = d/dφ)
// which is x'' = -1.5 h² x / r⁵ written as an orbit equation. It also integrates du/dα, the change
// with viewing angle. That is a ray bundle: it gives each pixel's footprint on the disk and on the
// sky, so both are filtered rather than supersampled. Only the photon ring gets extra rays.
(() => {
  'use strict';
  const EM = window.EM;
  const { clamp, smoothstep, v3 } = EM.util;

  const R_IN = 3, R_OUT = 14;       // disk: from the innermost stable circular orbit outwards
  const B_CRIT = 1.5 * Math.sqrt(3); // impact parameter that orbits the photon sphere forever
  const DISK_RATE = 7;               // disk time, in rs/c, per second of show
  const LAYER_PERIOD = 60;           // rs/c a turbulence layer lives before it is reborn
  const FWD_N = 768, INV_N = 1024, STAR_N = 40000;
  const TAU = 2 * Math.PI, DEG = Math.PI / 180;

  // ------------------------------------------------------------------------------------------ physics

  // Angle φ a ray sweeps before escaping to infinity, for a static observer at radius R looking
  // alpha away from the hole's centre. Infinity = captured. The shader runs the same scheme.
  function sweepAngle(alpha, R, hMax = 0.12, hRel = 0.3) {
    let u = 1 / R, w = (u * Math.sqrt(1 - u)) / Math.tan(alpha), phi = 0;
    const f = (x) => x * (1.5 * x - 1);
    for (let i = 0; i < 4000; i++) {
      const h = Math.min(hMax, (hRel * (u + 0.08)) / (Math.abs(w) + 1e-4));
      const a1 = f(u), wm = w + 0.5 * h * a1, a2 = f(u + 0.5 * h * w);
      const wm2 = w + 0.5 * h * a2, a3 = f(u + 0.5 * h * wm);
      const we = w + h * a3, a4 = f(u + h * wm2);
      const un = u + (h / 6) * (w + 2 * wm + 2 * wm2 + we);
      const wn = w + (h / 6) * (a1 + 2 * a2 + 2 * a3 + a4);
      if (un <= 0) return phi + (h * u) / (u - un);
      u = un; w = wn; phi += h;
      if (u > 0.67 && w > 0) return Infinity; // falling inside the photon sphere: no way back
    }
    return Infinity;
  }

  // Angular radius of the shadow for a static observer (Synge 1966).
  const shadowAngle = (R) => Math.asin((B_CRIT * Math.sqrt(1 - 1 / R)) / R);

  // The deflection curve alpha -> φ∞ and its inverse φ∞ -> alpha. The inverse is what lets every
  // star be drawn where its lensed images really are. Cheap: rebuilt whenever the camera moves.
  function buildTables(R, fwd, inv) {
    const aC = shadowAngle(R);
    for (let i = 0; i < FWD_N; i++) {
      const s = i / (FWD_N - 1);
      const alpha = aC + 1e-6 + (Math.PI - aC - 2e-6) * s * s * s; // dense near the critical ray
      fwd[i * 4] = alpha;
      fwd[i * 4 + 1] = Math.min(4 * Math.PI, sweepAngle(alpha, R));
    }
    fwd[(FWD_N - 1) * 4 + 1] = 0;
    let lo = FWD_N - 2;
    for (let j = 0; j < INV_N; j++) {
      const target = (j / (INV_N - 1)) * TAU;
      while (lo > 0 && fwd[lo * 4 + 1] < target) lo--;
      const a0 = fwd[lo * 4], p0 = fwd[lo * 4 + 1], a1 = fwd[lo * 4 + 4], p1 = fwd[lo * 4 + 5];
      const k = p0 > p1 ? clamp((p0 - target) / (p0 - p1)) : 0;
      inv[j * 4] = a0 + (a1 - a0) * k;
      inv[j * 4 + 1] = Math.abs((a1 - a0) / Math.max(p0 - p1, 1e-9)); // |dα/dφ∞|
    }
  }

  // ------------------------------------------------------------------------------------------- colour

  // Linear sRGB of a blackbody at T kelvin, scaled to unit luminance: Planck's law integrated
  // against the CIE 1931 colour matching functions (Wyman, Sloan & Shirley's Gaussian fit).
  function planckRGB(T) {
    const g = (l, mu, s1, s2) => Math.exp(-0.5 * ((l - mu) / (l < mu ? s1 : s2)) ** 2);
    let X = 0, Y = 0, Z = 0;
    for (let l = 380; l <= 780; l += 5) {
      const B = 1 / ((l * 1e-9) ** 5 * Math.expm1(1.4388e-2 / (l * 1e-9 * T)));
      X += B * (1.056 * g(l, 599.8, 37.9, 31) + 0.362 * g(l, 442, 16, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2));
      Y += B * (0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1));
      Z += B * (1.217 * g(l, 437, 11.8, 36) + 0.681 * g(l, 459, 26, 13.8));
    }
    const rgb = [
      3.2406 * X - 1.5372 * Y - 0.4986 * Z,
      -0.9689 * X + 1.8758 * Y + 0.0415 * Z,
      0.0557 * X - 0.204 * Y + 1.057 * Z,
    ].map((c) => Math.max(c, 0));
    const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    return rgb.map((c) => c / lum);
  }

  // ------------------------------------------------------------------------------------- choreography

  // time, azimuth°, elevation above the disk°, distance, vertical fov°, roll°, hole offset x, y
  const KEYS = [
    [0, 0, 4.2, 31, 34, -8, 0.12, 0.16],
    [4, 13, 6.5, 28, 34, -11, 0.11, 0.15],
    [7, 28, 8.5, 26.5, 36, -9, 0.06, 0.08],
    [9, 38, 9.5, 25, 37, -7, 0, 0],
    [12, 62, 25, 24, 41, 4, 0, 0],
    [15, 90, 15, 16, 52, 10, 0, 0],
    [18, 112, 5.5, 10.5, 63, 13, 0, 0],
    [24, 146, 3.5, 13, 56, 7, 0, 0],
    [32, 188, 36, 22, 45, -5, 0, 0],
    [41, 244, 68, 30, 40, -12, 0, 0],
    [51, 305, 24, 30, 36, -9, 0, 0],
  ];
  const LOOP = 62; // after LOOP seconds the camera is back where it started, one turn later

  function choreography(t) {
    const turns = Math.floor(t / LOOP), tl = t - turns * LOOP, n = KEYS.length;
    const key = (i, c) => {
      const k = Math.floor(i / n), row = KEYS[i - k * n];
      return c === 0 ? row[0] + k * LOOP : c === 1 ? row[1] + k * 360 : c === 3 ? Math.log(row[3]) : row[c];
    };
    let i = n - 1;
    while (i > 0 && KEYS[i][0] > tl) i--;
    const t0 = key(i, 0), t1 = key(i + 1, 0), h = t1 - t0, s = (tl - t0) / h;
    const s2 = s * s, s3 = s2 * s;
    const at = (c) => { // non-uniform Catmull-Rom
      const p0 = key(i, c), p1 = key(i + 1, c);
      const m0 = (p1 - key(i - 1, c)) / (t1 - key(i - 1, 0));
      const m1 = (key(i + 2, c) - p0) / (key(i + 2, 0) - t0);
      return (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * h * m0 + (3 * s2 - 2 * s3) * p1 + (s3 - s2) * h * m1;
    };
    return {
      az: (at(1) + turns * 360) * DEG, el: at(2) * DEG, R: Math.exp(at(3)),
      fov: at(4) * DEG, roll: at(5) * DEG, ox: at(6), oy: at(7),
    };
  }

  // ----------------------------------------------------------------------------------------- shaders

  const TRACE = `
precision highp samplerCube;
layout(location = 0) out vec4 oColor;   // linear HDR; a = how much of the sky still shows through
layout(location = 1) out vec4 oAux;     // x-ray: RK4 steps, disk crossings shaded, g, image order
uniform vec2 uRes, uTan, uShift;
uniform vec3 uCamPos, uRight, uUp, uFwd;
uniform float uAlphaC, uPhase, uDiskGain, uSkyGain;
uniform vec4 uSpot[3];                  // radius, azimuth now, brightness, size
uniform sampler2D uNoise, uPlanck;
uniform samplerCube uSky;
#include <common>

#define R_IN ${R_IN.toFixed(1)}
#define R_OUT ${R_OUT.toFixed(1)}
#define PERIOD ${LAYER_PERIOD.toFixed(1)}
#define T_PEAK 5000.0
#define H_MAX 0.12          // largest RK4 step in φ (radians)
#define H_REL 0.3
#define MAX_STEPS 180       // about three turns round the photon sphere

float camR, kStatic;        // observer radius and sqrt(1 - rs/r) there

vec3 planck(float T) { return texture(uPlanck, vec2(log(max(T, 500.0) / 500.0) / log(100.0), 0.5)).rgb; }
// display grade: extra saturation, so that the Doppler colour shift survives the filmic tonemap
vec3 graded(float T) { vec3 c = planck(T); return max(mix(vec3(luma(c)), c, 1.75 + 1.5 * smoothstep(5800.0, 8200.0, T)), 0.0); }

// Turbulence at (r, theta): two layers, each sheared by Keplerian rotation for one PERIOD and then
// reborn, cross-faded so that the spiral pattern never winds up into noise.
vec4 turbulence(float r, float theta, vec2 dr, vec2 dth, float delay, float salt, vec4 mean) {
  float Om = sqrt(0.5 / (r * r * r));
  float lr = log(R_OUT / R_IN);
  float v = log(r / R_IN) / lr;
  vec2 dv = dr / (r * lr);
  float x = uPhase - delay / PERIOD;
  vec4 acc = vec4(0.0);
  float w2 = 0.0;
  for (int i = 0; i < 2; i++) {
    float y = x + 0.5 * float(i);
    float age = fract(y) * PERIOD;
    float wg = sin(PI * fract(y));
    wg *= wg;
    float n = mod(floor(y), 61.0) * 2.0 + float(i) + 1.0;
    vec2 uv = vec2((theta - Om * age) / TAU, v) + fract(vec2(0.7548777, 0.5698403) * n) + salt * vec2(0.37, 0.11);
    float shear = 1.5 * Om / r * age;
    // the pixel footprint, widened a little: anisotropic filtering undersamples its long axis
    vec2 gx = 1.5 * vec2((dth.x + shear * dr.x) / TAU, dv.x);
    vec2 gy = 1.5 * vec2((dth.y + shear * dr.y) / TAU, dv.y);
    vec4 fine = textureGrad(uNoise, uv * vec2(5.0, 3.0), gx * vec2(5.0, 3.0), gy * vec2(5.0, 3.0));
    acc += wg * (textureGrad(uNoise, uv, gx, gy) - mean + (fine - mean) * 0.38);
    w2 += wg * wg;
  }
  return clamp(mean + acc * inversesqrt(w2), 0.0, 1.0);
}

// Antiderivative of (T/T_PEAK)^4 = 7 (r/4.0833)^-3 (1 - sqrt(3/r))
float fluxIntegral(float r) {
  float q = 1.0 / r;
  return 476.6 * q * q * (0.69282 * sqrt(q) - 0.5);            // 476.6 = 7 * 4.0833^3
}

// The disk where one ray crosses it. p: hit point, tang: ray direction there, dpx/dpy: the pixel's
// footprint on the disk plane, b*ny: the photon's angular momentum about the disk axis.
void disk(vec3 p, float r, vec3 tang, vec3 dpx, vec3 dpy, float bny, float delay, float order,
          inout vec3 col, inout float trans, inout vec4 aux) {
  vec3 rhat = p / r;
  float fr = abs(dot(dpx, rhat)) + abs(dot(dpy, rhat));
  if (r < R_IN - fr - 0.5 || r > R_OUT + fr + 1.0) return;

  // Frequency shift: gravitational redshift and Doppler shift of circular geodesic orbits.
  float Om = sqrt(0.5 / (r * r * r));
  float g = sqrt(max(1.0 - 1.5 / r, 0.01)) / (kStatic * (1.0 + Om * bny));

  vec4 mean = textureLod(uNoise, vec2(0.5), 20.0);
  float H = 0.014 * r + 0.03;                                   // disk half-thickness
  float mu = max(abs(tang.y), 0.06);                            // cos(incidence)
  float side = tang.y < 0.0 ? -1.0 : 1.0;
  bool first = true;
  // three slices through the thickness, front to back: they separate at grazing angles
  for (int k = 0; k < 3; k++) {
    float level = float(k - 1) * side;
    float s = clamp(level * H / (side * mu), -3.0, 3.0);
    vec3 q = p + tang * s;
    float rq = length(q.xz);
    float edge = smoothstep(R_IN - fr, R_IN + 0.45 + fr, rq) * (1.0 - smoothstep(R_OUT - 5.5, R_OUT + fr, rq));
    if (edge <= 0.001) continue;
    vec3 qhat = vec3(q.x, 0.0, q.z) / rq;
    vec3 that = vec3(qhat.z, 0.0, -qhat.x);
    float theta = atan(-q.z, q.x);
    vec2 dr = vec2(dot(dpx, qhat), dot(dpy, qhat));
    vec2 dth = vec2(dot(dpx, that), dot(dpy, that)) / rq;
    vec4 n = turbulence(rq, theta, dr, dth, delay, level, mean);
    float fil = n.r, thread = n.g, cloud = n.b, knot = n.a;

    // Shakura-Sunyaev temperature with zero torque at the ISCO. Lensed images squeeze many radii
    // into one pixel, so average the flux (T^4) over the pixel's radial footprint, analytically.
    float wr = max(fr, 0.05);
    float lo = max(rq - 0.5 * wr, R_IN), hi = max(rq + 0.5 * wr, R_IN);
    if (hi <= lo) continue;
    float flux = max(fluxIntegral(hi) - fluxIntegral(lo), 0.0);
    float cover = (hi - lo) / wr;                              // part of the footprint on the disk
    float T = T_PEAK * pow(flux / (hi - lo), 0.25);
    T *= 0.80 + 0.28 * thread + 0.22 * fil + 0.3 * knot;       // turbulent fluctuations
    float dens = edge * smoothstep(0.10, 0.92, 0.55 * cloud + 0.45 * fil) * (0.25 + 1.5 * thread);
    dens += edge * (0.05 + 0.9 * knot);

    float Tg = g * T;
    vec3 em = graded(Tg) * pow(Tg / T_PEAK, 4.0) * cover * (0.25 + 2.4 * fil * fil + 0.5 * thread);

    if (k == 1) {
      // hot spots: glowing clumps on circular orbits, sheared into short arcs
      for (int j = 0; j < 3; j++) {
        vec4 sp = uSpot[j];
        float Os = sqrt(0.5 / (sp.x * sp.x * sp.x));
        float da = mod(theta - (sp.y - Os * delay) + PI, TAU) - PI;
        float dd = rq - sp.x;
        da += 0.55 * dd;                                        // shear: inner edge leads
        float along = da * sp.x / (sp.w * (da < 0.0 ? 5.0 : 1.6)); // long trailing tail
        float wide = sqrt(sp.w * sp.w + fr * fr / 6.0);        // gaussian filtered by the footprint
        float glow = sp.z * sp.w / wide * exp(-dd * dd / (wide * wide) - along * along);
        float Th = Tg * 1.3;
        em += graded(Th) * pow(Th / T_PEAK, 4.0) * glow * 2.6;
        dens += glow * 0.8;
      }
    }

    float weight = k == 1 ? 0.62 : 0.19;
    float a = (1.0 - exp(-dens * weight * 0.9 / mu));
    col += trans * a * em * uDiskGain;
    trans *= 1.0 - a;
    if (first && a * trans > 0.015) {
      first = false;
      if (aux.y < 0.5) aux.z = g;              // g of the front-most image
      aux.w = order + 1.0;                     // highest image order seen
      aux.y += 1.0;
    }
  }
}

// Follow the light arriving along d back to wherever it came from.
// d: ray direction at the camera. ddx, ddy: how it changes per pixel (the filter footprint).
void trace(vec3 d, vec3 ddx, vec3 ddy, out vec3 col, out float vis, out vec4 aux) {
  ddx -= d * dot(d, ddx);
  ddy -= d * dot(d, ddy);

  // the orbit plane: e1 towards the camera, e2 the sideways part of the ray
  vec3 e1 = uCamPos / camR;
  float ca = -dot(d, e1);
  vec3 perp = d + ca * e1;
  float sa = max(length(perp), 1e-5);
  vec3 e2 = perp / sa, e3 = cross(e1, e2);
  vec3 ahat = sa * e1 + ca * e2;
  vec2 dA = vec2(dot(ddx, ahat), dot(ddy, ahat));      // d(alpha) per pixel
  vec2 dB = vec2(dot(ddx, e3), dot(ddy, e3)) / sa;     // rotation of the plane per pixel

  float u = 1.0 / camR, w = u * kStatic * ca / sa;     // exact for a static observer
  float v = 0.0, z = -u * kStatic / (sa * sa);         // v = du/dalpha, z = dv/dphi
  float b = sa / (u * kStatic);                        // impact parameter
  float phi = 0.0, t = 0.0, order = 0.0, trans = 1.0;
  float next = mod(atan(-e1.y, e2.y), PI);             // where the orbit plane meets the disk
  if (next < 1e-3) next += PI;

  col = vec3(0.0);
  vis = 0.0;
  aux = vec4(0.0);
  int i;
  for (i = 0; i < MAX_STEPS; i++) {
    float h = min(H_MAX, H_REL * (u + 0.08) / (abs(w) + 1e-4));
    bool cross_ = phi + h >= next;
    if (cross_) h = next - phi;                        // land exactly on the disk plane

    // RK4 for u'' = u(1.5u - 1) and its variation v'' = (3u - 1) v
    float a1 = u * (1.5 * u - 1.0), j1 = (3.0 * u - 1.0) * v;
    float u2 = u + 0.5 * h * w, w2 = w + 0.5 * h * a1, v2 = v + 0.5 * h * z, z2 = z + 0.5 * h * j1;
    float a2 = u2 * (1.5 * u2 - 1.0), j2 = (3.0 * u2 - 1.0) * v2;
    float u3 = u + 0.5 * h * w2, w3 = w + 0.5 * h * a2, v3 = v + 0.5 * h * z2, z3 = z + 0.5 * h * j2;
    float a3 = u3 * (1.5 * u3 - 1.0), j3 = (3.0 * u3 - 1.0) * v3;
    float u4 = u + h * w3, w4 = w + h * a3, v4 = v + h * z3, z4 = z + h * j3;
    float a4 = u4 * (1.5 * u4 - 1.0), j4 = (3.0 * u4 - 1.0) * v4;
    float un = u + h / 6.0 * (w + 2.0 * w2 + 2.0 * w3 + w4);
    float wn = w + h / 6.0 * (a1 + 2.0 * a2 + 2.0 * a3 + a4);
    float vn = v + h / 6.0 * (z + 2.0 * z2 + 2.0 * z3 + z4);
    float zn = z + h / 6.0 * (j1 + 2.0 * j2 + 2.0 * j3 + j4);

    if (un <= 0.0) {                                   // escaped: it came from the sky
      float f = u / (u - un);
      float end = phi + f * h;
      float we = mix(w, wn, f), ve = mix(v, vn, f);
      float ce = cos(end), se = sin(end);
      vec3 s = ce * e1 + se * e2;
      vec3 Ja = (ce * e2 - se * e1) * (-ve / we), Jb = se * e3;
      vec3 sky = textureGrad(uSky, s, Ja * dA.x + Jb * dB.x, Ja * dA.y + Jb * dB.y).rgb;
      col += trans * uSkyGain * max(mix(vec3(luma(sky)), sky, 1.25), 0.0);
      vis = trans;
      break;
    }

    // coordinate time along the ray (Simpson), so that each image shows the disk as it was
    float uh = 0.5 * (u + un) + 0.125 * h * (w - wn);
    t += h / (6.0 * b) * (1.0 / (u * u * (1.0 - u)) + 4.0 / (uh * uh * (1.0 - uh)) + 1.0 / (un * un * (1.0 - un)));

    u = un; w = wn; v = vn; z = zn;
    phi += h;
    if (cross_) {
      float r = 1.0 / u;
      if (r > R_IN - 1.5 && r < R_OUT + 3.0) {
        float c = cos(phi), sn = sin(phi);
        vec3 phat = c * e1 + sn * e2, qhat = c * e2 - sn * e1;
        float dphidb = -sn * e3.y / (c * e2.y - sn * e1.y);
        float drdphi = -w * r * r;
        vec3 Ja = (-v * r * r) * phat;                                    // dp/dalpha
        vec3 Jb = dphidb * (drdphi * phat + r * qhat) + r * sn * e3;      // dp/dbeta
        vec3 tang = normalize(drdphi * phat + r * qhat);
        disk(r * phat, r, tang, Ja * dA.x + Jb * dB.x, Ja * dA.y + Jb * dB.y, b * e3.y, t - camR, order,
             col, trans, aux);
      }
      next += PI;
      order += 1.0;
    }
    if ((u > 0.67 && w > 0.0) || trans < 0.004) break;
  }
  aux.x = float(i);
}

// Quadrature segments across the critical curve, in pixels from alpha_c.
const float EDGE[22] = float[22](-1.6, -1.0, -0.6, -0.3, -0.1, 0.0, 0.01, 0.03, 0.06, 0.1, 0.15,
  0.21, 0.29, 0.39, 0.51, 0.66, 0.84, 1.05, 1.3, 1.6, 1.95, 2.4);

void main() {
  camR = length(uCamPos);
  kStatic = sqrt(1.0 - 1.0 / camR);
  vec2 ndc = gl_FragCoord.xy / uRes * 2.0 - 1.0 + uShift;
  vec3 ray = uFwd + ndc.x * uTan.x * uRight + ndc.y * uTan.y * uUp;
  float len = length(ray);
  vec3 d = ray / len;
  vec3 ddx = uRight * (2.0 * uTan.x / uRes.x / len), ddy = uUp * (2.0 * uTan.y / uRes.y / len);

  // alpha: angle from the direction of the hole. side, tang: unit vectors along and around it.
  vec3 e1 = uCamPos / camR;
  float ca = -dot(d, e1);
  vec3 side = d + ca * e1;
  float sa = max(length(side), 1e-5);
  side /= sa;
  vec3 tang = cross(e1, side), ahat = sa * e1 + ca * side;
  float pxA = length(vec2(dot(ddx, ahat), dot(ddy, ahat)));   // alpha per pixel here
  float pxT = length(vec2(dot(ddx, tang), dot(ddy, tang)));

  // Only the photon ring and the rim of the shadow need more than one ray, and we know where they
  // are: at the critical angle. There the pixel integral is a fixed quadrature in (alpha - alpha_c),
  // fine near zero, so every pixel along the ring sees the same radial samples: no stipple.
  float rim = (atan(sa, ca) - uAlphaC) / pxA;
  vec3 sum = vec3(0.0);
  float vis = 0.0;
  if (rim > -0.9 && rim < 1.7) {
    float total = 0.0;
    int k = 0;
    while (EDGE[k + 1] < rim - 0.7) k++;
    for (; k < 21 && EDGE[k] < rim + 0.7; k++) {
      float w = min(EDGE[k + 1], rim + 0.7) - max(EDGE[k], rim - 0.7);
      float ak = uAlphaC + 0.5 * (EDGE[k] + EDGE[k + 1]) * pxA;
      float turn = (fract(float(k) * 0.618034 + 0.5) - 0.5) * pxT / sa;
      vec3 dk = -cos(ak) * e1 + sin(ak) * (cos(turn) * side + sin(turn) * tang);
      vec3 c;
      float a;
      vec4 aux;
      trace(dk, 0.5 * ddx, 0.5 * ddy, c, a, aux);
      sum += w * c;
      vis += w * a;
      total += w;
      if (EDGE[k] <= rim && rim < EDGE[k + 1]) oAux = aux;
    }
    sum /= total;
    vis /= total;
  } else {
    trace(d, ddx, ddy, sum, vis, oAux);
  }
  oColor = vec4(sum, vis);
}`;

  // Turbulence texture: periodic in u (azimuth), v = log radius.
  const NOISE = `
in vec2 vUv; out vec4 o;
#include <common>
#include <noise>
vec3 cyl(vec2 q, float fu, float fv) { return vec3(cos(TAU * q.x) * fu, sin(TAU * q.x) * fu, q.y * fv); }
float ridged(vec2 q, float fu, float fv, int octaves, float seed) {
  float a = 0.55, s = 0.0, norm = 0.0;
  for (int i = 0; i < octaves; i++) {
    float r = 1.0 - min(abs(gnoise(cyl(q, fu, fv) + seed)) * 2.2, 1.0);
    s += a * r * r * r;
    norm += a;
    a *= 0.62; fu *= 2.0; fv *= 2.0; seed += 13.7;
  }
  return s / norm;
}
void main() {
  vec2 warp = vec2(fbm(cyl(vUv, 1.3, 5.0), 4), fbm(cyl(vUv, 1.3, 5.0) + 11.3, 4));
  vec2 q = vUv + warp * vec2(0.10, 0.055);
  float filament = ridged(q, 1.5, 17.0, 4, 3.0);
  float thread = ridged(q + warp.yx * vec2(0.03, 0.012), 2.6, 62.0, 3, 29.0);
  float cloud = fbm(cyl(q, 2.2, 7.0) + 41.0, 5);
  float knot = max(gnoise(cyl(q, 9.0, 34.0) + 5.0), 0.0);
  o = vec4(clamp(filament * 1.55, 0.0, 1.0), clamp(thread * 1.5, 0.0, 1.0),
           clamp(0.5 + cloud * 1.35, 0.0, 1.0), pow(clamp(knot * 2.1, 0.0, 1.0), 4.0));
}`;

  // The distant sky, rendered once into a cube map: galactic band, dust rifts, nebulae, star dust.
  const SKY = `
in vec2 vUv; out vec4 o;
uniform int uFace;
uniform vec3 uGalN, uGalC;
#include <common>
#include <noise>
vec3 faceDir(vec2 p, int f) {
  if (f == 0) return vec3(1.0, -p.y, -p.x);
  if (f == 1) return vec3(-1.0, -p.y, p.x);
  if (f == 2) return vec3(p.x, 1.0, p.y);
  if (f == 3) return vec3(p.x, -1.0, -p.y);
  if (f == 4) return vec3(p.x, -p.y, 1.0);
  return vec3(-p.x, -p.y, -1.0);
}
// unresolved stars: one faint point per random cell
vec3 starDust(vec3 d, float scale, float density, float seed) {
  vec3 p = d * scale;
  vec3 cell = floor(p);
  vec3 h = hash33(cell + seed);
  if (h.x > density) return vec3(0.0);
  vec3 off = hash33(cell + seed + 17.0) * 0.6 + 0.2;
  float glow = exp(-dot(p - cell - off, p - cell - off) * 14.0);
  vec3 tint = mix(vec3(1.0, 0.70, 0.46), vec3(0.62, 0.76, 1.0), h.y);
  return tint * glow * (0.3 + 2.0 * pow(h.z, 4.0));
}
float ridge(vec3 p, int octaves) {
  float a = 0.55, s = 0.0, norm = 0.0;
  for (int i = 0; i < octaves; i++) {
    float r = 1.0 - min(abs(gnoise(p)) * 2.0, 1.0);
    s += a * r * r;
    norm += a;
    a *= 0.55;
    p = p * 2.13 + vec3(5.2, 1.3, 8.4);
  }
  return s / norm;
}
vec3 nebula(vec3 col, vec3 d, vec3 warp, vec3 centre, vec3 hot, vec3 cold, float amount) {
  float nd = acos(clamp(dot(d, normalize(centre)), -1.0, 1.0));
  if (nd > 0.8) return col;
  float body = exp(-nd * nd / 0.04) * amount;
  float gas = smoothstep(-0.12, 0.42, fbm(d * 7.0 + warp * 4.0, 7));
  float lace = ridge(d * 13.0 + warp * 6.0, 5);
  col += mix(hot, cold, smoothstep(-0.16, 0.20, fbm(d * 4.3 + 8.0, 5))) * body * gas * (0.06 + 0.85 * pow(lace, 4.0));
  col *= 1.0 - 0.8 * body * smoothstep(0.55, 0.85, ridge(d * 19.0 - warp * 3.0, 4)) * smoothstep(0.0, 0.3, fbm(d * 6.0, 4));
  return col + starDust(d, 150.0, 0.07 * body, 9.0) * 1.6;
}
void main() {
  vec3 d = normalize(faceDir(vUv * 2.0 - 1.0, uFace));
  float lat = asin(clamp(dot(d, uGalN), -1.0, 1.0));
  float lon = atan(dot(d, cross(uGalN, uGalC)), dot(d, uGalC));
  float ang = acos(clamp(dot(d, uGalC), -1.0, 1.0));

  // deep space: two faint veils of different hue
  vec3 col = vec3(0.0016, 0.0026, 0.0070);
  float veilA = smoothstep(-0.02, 0.55, fbm(d * 1.7 + 3.1, 6)), veilB = smoothstep(0.02, 0.55, fbm(d * 2.4 + 11.0, 6));
  col += vec3(0.060, 0.012, 0.105) * veilA * veilA * (0.4 + 1.2 * clamp(0.5 + 2.0 * fbm(d * 9.0, 4), 0.0, 1.0));
  col += vec3(0.003, 0.055, 0.092) * veilB * veilB * (0.4 + 1.2 * clamp(0.5 + 2.0 * fbm(d * 11.0 + 7.0, 4), 0.0, 1.0));

  // the band: broad glow plus clumpy star clouds
  vec3 warp = vec3(fbm(d * 3.1, 4), fbm(d * 3.1 + 19.0, 4), fbm(d * 3.1 + 37.0, 4));
  float core = exp(-lon * lon * 2.2);
  float width = 0.078 + 0.090 * core;
  float y = lat + 0.09 * warp.x;
  float band = exp(-pow(y / width, 2.0));
  float halo = exp(-pow(y / (2.9 * width), 2.0));
  float clouds = clamp(0.45 + 2.6 * fbm(d * 10.0 + warp * 2.4, 7), 0.0, 1.5);
  float grain = clamp(0.5 + 2.0 * fbm(d * 37.0 + warp * 4.0, 5), 0.0, 1.4);
  float lumps = clouds * clouds * (0.25 + 1.3 * grain);
  vec3 warm = vec3(1.00, 0.80, 0.62), cool = vec3(0.22, 0.46, 1.00);
  float hue = clamp(core * 1.5 - 0.35 + 3.2 * fbm(d * 4.2 + 5.0, 4), 0.0, 1.0);
  vec3 tint = mix(cool, warm, hue);
  col += tint * band * lumps * (0.34 + 0.08 * core);
  col += mix(cool * 0.8, warm, core) * halo * (0.040 + 0.035 * core) * clamp(0.8 + 1.6 * warp.y, 0.1, 1.8);
  col += vec3(1.0, 0.77, 0.55) * exp(-ang * ang / 0.032) * 0.28 * (0.30 + 0.9 * clouds * grain);

  // dust rifts: filamentary absorption that reddens what gets through
  float filament = ridge(d * 11.0 + warp * 3.5, 6);
  float rift = exp(-pow((lat + 0.07 * warp.z + 0.02 * warp.x - 0.008) / (0.034 + 0.028 * core), 2.0));
  float veil = smoothstep(0.58, 0.95, filament) * halo;
  float tau = rift * smoothstep(0.30, 0.82, filament) * 3.6 + veil * 1.1;
  col *= exp(-tau * vec3(0.86, 1.0, 1.18));
  col += vec3(0.09, 0.036, 0.028) * veil * band * 0.30;

  // emission and reflection nebulae
  float hii = smoothstep(0.08, 0.42, fbm(d * 15.0 + 7.7 + warp, 6)) * band;
  col += vec3(1.15, 0.12, 0.50) * hii * (0.55 + 0.6 * core) * grain * grain;
  float oiii = smoothstep(0.20, 0.55, fbm(d * 8.0 + 23.0 - warp * 1.5, 6)) * halo;
  col += vec3(0.015, 0.34, 0.55) * oiii * (0.3 + grain);

  // nebulae where the camera will look: behind the hole late in the act, and beyond both poles
  col = nebula(col, d, warp, vec3(-0.95, 0.10, 0.22), vec3(0.95, 0.09, 0.30), vec3(0.02, 0.45, 0.72), 1.0);
  col = nebula(col, d, warp, vec3(0.05, -0.78, 0.62), vec3(0.40, 0.10, 0.85), vec3(0.02, 0.42, 0.62), 1.1);
  col = nebula(col, d, warp, vec3(-0.30, 0.90, -0.32), vec3(0.75, 0.28, 0.05), vec3(0.10, 0.18, 0.70), 0.45);

  float crowd = band * (0.35 + 0.65 * clouds) * exp(-tau);
  col += starDust(d, 560.0, 0.018 + 0.36 * crowd, 1.0) * 0.45;
  col += starDust(d, 260.0, 0.008 + 0.05 * crowd, 2.0) * 0.90;
  o = vec4(col, 1.0);
}`;

  // Stars as sprites at their true lensed positions. Two images each: one passes each side.
  const STAR_VS = `
uniform sampler2D uStarA, uStarB, uInv, uTrace;
uniform vec3 uCamPos, uRight, uUp, uFwd;
uniform vec2 uTan, uShift, uRes;
uniform float uPx, uGain;
out vec3 vCol;
out vec2 vQ;
#include <common>
vec2 project(vec3 d) { return vec2(dot(d, uRight), dot(d, uUp)) / dot(d, uFwd) / uTan - uShift; }
void main() {
  int star = gl_InstanceID >> 1, image = gl_InstanceID & 1;
  ivec2 at = ivec2(star % 256, star / 256);
  vec4 A = texelFetch(uStarA, at, 0), B = texelFetch(uStarB, at, 0);
  vec3 e1 = normalize(uCamPos);
  float c = clamp(dot(A.xyz, e1), -1.0, 1.0);
  float sweep = acos(c), sinS = sqrt(1.0 - c * c);
  vec3 e2 = (A.xyz - c * e1) / max(sinS, 1e-6);
  if (image == 1) { sweep = TAU - sweep; e2 = -e2; }

  // invert the deflection curve: which viewing angle sweeps exactly this far?
  float x = sweep / TAU * ${(INV_N - 1).toFixed(1)};
  int i = int(x);
  vec2 lut = mix(texelFetch(uInv, ivec2(i, 0), 0).xy, texelFetch(uInv, ivec2(min(i + 1, ${INV_N - 1}), 0), 0).xy, fract(x));
  float alpha = lut.x;
  vec3 d = -cos(alpha) * e1 + sin(alpha) * e2;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vCol = vec3(0.0);
  vQ = vec2(0.0);
  if (dot(d, uFwd) < 0.2) return;
  vec2 ndc = project(d);
  if (any(greaterThan(abs(ndc), vec2(1.06)))) return;

  // magnification: stretch around the hole (tangential) and away from it (radial)
  float mt = sin(alpha) / max(sinS, 2e-3), mr = lut.y;
  float flux = A.w * min(mt * mr, 14.0) * texture(uTrace, ndc * 0.5 + 0.5).a * uGain;
  if (flux < 0.004) return;
  float psf = max(0.72 * uPx, 0.6);
  float size = B.a * uPx;
  float sr = sqrt(psf * psf + pow(size * min(mr, 18.0), 2.0));
  float st = sqrt(psf * psf + pow(size * min(mt, 34.0), 2.0));
  vec2 radial = normalize((project(d + (sin(alpha) * e1 + cos(alpha) * e2) * 1e-3) - ndc) * uRes);
  vec2 tang = vec2(-radial.y, radial.x);
  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0 - 1.0;
  vec2 pos = (ndc * 0.5 + 0.5) * uRes + (tang * corner.x * st + radial * corner.y * sr) * 3.0;
  gl_Position = vec4(pos / uRes * 2.0 - 1.0, 0.0, 1.0);
  vQ = corner * 3.0;
  vCol = B.rgb * flux * uPx * uPx / (TAU * sr * st);
}`;

  const STAR_FS = `
in vec3 vCol; in vec2 vQ; out vec4 o;
void main() { o = vec4(vCol * exp(-0.5 * dot(vQ, vQ)), 0.0); }`;

  const PRESENT = `
in vec2 vUv; out vec4 o; uniform sampler2D uTrace;
void main() { o = vec4(texture(uTrace, vUv).rgb, 1.0); }`;

  // x-ray views of what the tracer did
  const XRAY = `
in vec2 vUv; out vec4 o;
uniform sampler2D uAux, uFwdTab;
uniform int uView;
uniform vec3 uCamPos, uRight, uUp, uFwd, uGalN, uGalC;
uniform vec2 uTan, uShift;
uniform float uAlphaC;
#include <common>
vec3 heat(float x) {
  return clamp(vec3(1.6 * x, 1.6 * x * x - 0.15, 0.55 * sin(PI * clamp(x * 1.6, 0.0, 1.0)) + pow(x, 5.0)), 0.0, 1.0);
}
void main() {
  vec4 a = texture(uAux, vUv);
  vec3 c = vec3(0.02, 0.025, 0.035);
  if (uView == 0) c = heat(clamp((a.x - 4.0) / 56.0, 0.0, 1.0));
  else if (uView == 1) {
    float k = floor(a.w + 0.5);
    if (k > 0.5) c = k < 1.5 ? vec3(0.15, 0.55, 1.0) : k < 2.5 ? vec3(1.0, 0.62, 0.1) : vec3(1.0, 0.15, 0.75);
    if (k > 0.5) c *= 0.55 + 0.25 * a.y;
  } else if (uView == 2) {
    if (a.w > 0.5) c = a.z < 1.0 ? mix(vec3(0.85), vec3(0.9, 0.08, 0.02), clamp((1.0 - a.z) * 1.8, 0.0, 1.0))
                                 : mix(vec3(0.85), vec3(0.05, 0.3, 1.0), clamp((a.z - 1.0) * 2.4, 0.0, 1.0));
  } else {
    // lensing map: a 15 degree grid painted on the distant sky
    vec2 ndc = vUv * 2.0 - 1.0 + uShift;
    vec3 d = normalize(uFwd + ndc.x * uTan.x * uRight + ndc.y * uTan.y * uUp);
    vec3 e1 = normalize(uCamPos);
    float alpha = acos(clamp(-dot(d, e1), -1.0, 1.0));
    if (alpha > uAlphaC) {
      float s = pow((alpha - uAlphaC) / (PI - uAlphaC), 1.0 / 3.0) * ${(FWD_N - 1).toFixed(1)};
      int i = int(s);
      float sweep = mix(texelFetch(uFwdTab, ivec2(i, 0), 0).y, texelFetch(uFwdTab, ivec2(min(i + 1, ${FWD_N - 1}), 0), 0).y, fract(s));
      vec3 e2 = normalize(d - dot(d, e1) * e1);
      vec3 sky = cos(sweep) * e1 + sin(sweep) * e2;
      float lat = asin(clamp(dot(sky, uGalN), -1.0, 1.0)), lon = atan(dot(sky, cross(uGalN, uGalC)), dot(sky, uGalC));
      vec2 grid = abs(fract(vec2(lon, lat) * 12.0 / PI) - 0.5);
      float line = 1.0 - smoothstep(0.0, 0.07, min(0.5 - grid.x, 0.5 - grid.y));
      vec3 base = mix(vec3(0.02, 0.09, 0.16), vec3(0.16, 0.07, 0.02), step(0.0, lat));
      c = base + line * vec3(0.45, 0.8, 1.0);
    } else c = vec3(0.0);
  }
  o = vec4(c, 1.0);
}`;

  // ---------------------------------------------------------------------------------- shared assets

  // Programs, textures and the sky are identical for every instance, so build them once per context.
  // That keeps a snapshot (the Mind act's training picture) almost free.
  const shared = new WeakMap();

  // The galactic plane is tilted 30° and passes close behind the hole for the whole choreography,
  // so there is always a bright band to be bent into arcs.
  function galaxyFrame() {
    const N = v3.norm([-0.48, 0.87, 0.1]);
    const toCore = v3.norm([0.27, -0.1, -0.96]);
    return { N, C: v3.norm(v3.sub(toCore, v3.scale(N, v3.dot(toCore, N)))) };
  }

  function makeStars(G, rng, gal) {
    const rows = Math.ceil(STAR_N / 256);
    const A = new Float32Array(256 * rows * 4), B = new Float32Array(256 * rows * 4);
    const E = v3.cross(gal.N, gal.C);
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(TAU * rng());
    for (let i = 0; i < STAR_N; i++) {
      let dir;
      if (rng() < 0.38) {
        const lat = gauss() * 0.13, lon = rng() < 0.5 ? gauss() * 0.9 : rng() * TAU;
        dir = v3.add(v3.scale(v3.add(v3.scale(gal.C, Math.cos(lon)), v3.scale(E, Math.sin(lon))), Math.cos(lat)),
          v3.scale(gal.N, Math.sin(lat)));
      } else {
        const z = rng() * 2 - 1, a = rng() * TAU, s = Math.sqrt(1 - z * z);
        dir = [s * Math.cos(a), z, s * Math.sin(a)];
      }
      const flux = Math.min(60, 0.045 * Math.pow(1 - rng(), -1 / 1.18));
      const pick = rng();
      const temp = pick < 0.5 ? 3000 + 2400 * rng() : pick < 0.82 ? 5400 + 3000 * rng() : 8400 + 20000 * rng() ** 2;
      const rgb = planckRGB(temp);
      A.set([dir[0], dir[1], dir[2], flux], i * 4);
      B.set([rgb[0], rgb[1], rgb[2], 0.22 + 0.2 * rng()], i * 4);
    }
    const opts = { format: 'rgba32f', filter: 'nearest' };
    return { A: G.texture(256, rows, { ...opts, data: A }), B: G.texture(256, rows, { ...opts, data: B }) };
  }

  // Mipmaps + anisotropic filtering for a texture already bound to `target`.
  function mipmap(gl, target) {
    gl.generateMipmap(target);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    if (aniso) gl.texParameterf(target, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  }

  function assets(G, env) {
    if (shared.has(G)) return shared.get(G);
    const gl = G.gl;
    const gal = galaxyFrame();
    const prog = {
      trace: G.program(TRACE, { name: 'spacetime-trace' }),
      present: G.program(PRESENT, { name: 'spacetime-present' }),
      stars: G.program(STAR_FS, { name: 'spacetime-stars', vertex: STAR_VS }),
      xray: G.program(XRAY, { name: 'spacetime-xray' }),
    };

    const lut = new Float32Array(256 * 4);
    for (let i = 0; i < 256; i++) lut.set([...planckRGB(500 * Math.pow(100, i / 255)), 1], i * 4);
    const planck = G.texture(256, 1, { format: 'rgba16f', data: lut });

    const noise = G.target(2048, 1024, { format: 'rgba8' });
    G.quad(G.program(NOISE, { name: 'spacetime-noise' }), {}, noise);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, noise.tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.MIRRORED_REPEAT);
    mipmap(gl, gl.TEXTURE_2D);

    // sky cube map (smaller when the first user is a small off-screen snapshot)
    const size = env.height < 600 ? 768 : 1536;
    const skyProg = G.program(SKY, { name: 'spacetime-sky' });
    const cube = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube);
    gl.texStorage2D(gl.TEXTURE_CUBE_MAP, Math.floor(Math.log2(size)) + 1, gl.R11F_G11F_B10F, size, size);
    const fbo = gl.createFramebuffer();
    for (let face = 0; face < 6; face++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, cube, 0);
      G.quad(skyProg, { uFace: face, uGalN: gal.N, uGalC: gal.C }, { fbo, w: size, h: size });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_CUBE_MAP, cube);
    mipmap(gl, gl.TEXTURE_CUBE_MAP);

    const out = { prog, gal, planck, noise, sky: { tex: cube }, stars: makeStars(G, env.rng(11), gal) };
    shared.set(G, out);
    return out;
  }

  // -------------------------------------------------------------------------------------------- scene

  EM.scene({
    id: 'spacetime',
    title: 'Spacetime',
    tagline: 'A black hole, drawn by following light back through curved space.',
    math: '\\ddot{\\mathbf{x}} = -\\frac{3}{2}h^2\\frac{\\mathbf{x}}{r^5}',
    facts: [
      'Each pixel solves u″ + u = 3u²/2 (u = rs/r) with RK4',
      'Tested: shadow edge within 0.1 px of b = 3√3/2 rs',
      'Ray bundles give each pixel its own filter footprint',
      'Doppler and gravity shift g applied to Planck colour',
      'Each image shows the disk at its light-travel time',
      'Stars placed by inverting the deflection curve',
    ],
    controls: 'drag to orbit · scroll to zoom',
    post: { bloom: 0.36, exposure: 1.0, vignette: 0.28, grain: 0.022, aberration: 0.0012, tonemap: 'aces' },

    create(G, env) {
      const gl = G.gl;
      const A = assets(G, env);
      let w = env.width, h = env.height;
      let trace = G.target(w, h, { format: 'rgba16f', count: 2 });
      const fwd = new Float32Array(FWD_N * 4), inv = new Float32Array(INV_N * 4);
      const tableOpts = { format: 'rgba32f', filter: 'nearest' };
      const fwdTex = G.texture(FWD_N, 1, tableOpts), invTex = G.texture(INV_N, 1, tableOpts);
      let tableR = 0;
      let views = null;

      // camera: choreography, blended with whatever the viewer drags
      let cam, user, blend, idle, spin, tilt, splash = false, frameInfo = null;
      const reset = () => {
        cam = choreography(0);
        user = { az: cam.az, el: cam.el, R: cam.R };
        blend = 0; idle = 1e9; spin = 0; tilt = 0;
      };
      reset();

      function update(ctx) {
        const auto = choreography(ctx.t + ctx.dt);
        const input = ctx.input, dt = ctx.dt;
        splash = ctx.mode === 'sandbox' && ctx.T < 1;
        const touched = input.down || input.wheel !== 0;
        if (touched) {
          if (blend < 0.02) user = { az: cam.az, el: cam.el, R: cam.R };
          idle = 0;
        } else idle += dt;
        if (input.down) {
          spin = -input.dx * 4.5 / dt;
          tilt = -input.dy * 2.6 / dt;
          spin = clamp(spin, -6, 6);
          tilt = clamp(tilt, -3, 3);
          user.az -= input.dx * 4.5;
          user.el -= input.dy * 2.6;
        } else {
          user.az += spin * dt;
          user.el += tilt * dt;
          spin *= Math.exp(-3.5 * dt);
          tilt *= Math.exp(-3.5 * dt);
          user.az += 0.025 * dt;
        }
        user.el = clamp(user.el, -1.45, 1.45);
        user.R = clamp(user.R * Math.exp(input.wheel * 0.09), 5, 70);
        const hold = ctx.mode === 'sandbox' ? 24 : 2.5;
        blend += ((idle < hold ? 1 : 0) - blend) * (1 - Math.exp(-dt * (idle < hold ? 14 : 1.4)));
        const turn = Math.atan2(Math.sin(user.az - auto.az), Math.cos(user.az - auto.az));
        cam = {
          ...auto,
          az: auto.az + turn * blend,
          el: auto.el + (user.el - auto.el) * blend,
          R: auto.R * Math.pow(user.R / auto.R, blend),
          ox: auto.ox * (1 - blend), oy: auto.oy * (1 - blend),
        };
      }

      // camera basis and lens for the current state at a given aspect
      function view(aspect) {
        let el = cam.el;
        if (Math.abs(el) < 0.006) el = el < 0 ? -0.006 : 0.006; // never exactly in the disk plane
        const pos = [cam.R * Math.cos(el) * Math.sin(cam.az), cam.R * Math.sin(el), cam.R * Math.cos(el) * Math.cos(cam.az)];
        const fwdDir = v3.norm(v3.scale(pos, -1));
        const r0 = v3.norm(v3.cross(fwdDir, [0, 1, 0])), u0 = v3.cross(r0, fwdDir);
        const c = Math.cos(cam.roll), s = Math.sin(cam.roll);
        const right = v3.add(v3.scale(r0, c), v3.scale(u0, s)), up = v3.add(v3.scale(u0, c), v3.scale(r0, -s));
        // zoomed right in, widen the view so the shadow never fills more than 70 % of the height
        const half = Math.max(Math.tan(cam.fov / 2), Math.tan(shadowAngle(cam.R)) / 0.7);
        const ty = half * Math.pow(Math.max(1, 16 / 9 / aspect), 0.75); // keep the disk in frame
        const off = splash || aspect < 1.3 ? [0, 0] : [cam.ox, cam.oy];
        return { pos, fwd: fwdDir, right, up, tan: [ty * aspect, ty], shift: [-off[0], -off[1]] };
      }

      function upload(tex, width, data) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex.tex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, 1, gl.RGBA, gl.FLOAT, data);
      }

      function render(dst, ctx) {
        const R = cam.R;
        if (Math.abs(R - tableR) > 1e-4) {
          buildTables(R, fwd, inv);
          upload(fwdTex, FWD_N, fwd);
          upload(invTex, INV_N, inv);
          tableR = R;
        }
        const V = view(dst.w / dst.h);
        const tau = DISK_RATE * ctx.t + 37;
        const kick = ctx.audio.kick || 0;
        const spot = (r, a0, amp, size) => [r, (a0 + Math.sqrt(0.5 / r ** 3) * tau) % TAU, amp * (1 + 0.5 * kick), size];
        frameInfo = V;
        G.quad(A.prog.trace, {
          uRes: [trace.w, trace.h], uTan: V.tan, uShift: V.shift,
          uCamPos: V.pos, uRight: V.right, uUp: V.up, uFwd: V.fwd,
          uAlphaC: shadowAngle(R), uPhase: (tau / LAYER_PERIOD) % 4096,
          uDiskGain: 0.64 * (0.4 + 0.6 * smoothstep(8, 25, R)) * (1 + 0.05 * kick), uSkyGain: 0.56,
          uSpot: [...spot(4.1, 0.4, 1.7, 0.34), ...spot(6.2, 3.5, 1.3, 0.45), ...spot(8.6, 1.9, 0.9, 0.55)],
          uNoise: A.noise, uPlanck: A.planck, uSky: A.sky,
        }, trace);
        G.quad(A.prog.present, { uTrace: trace }, dst);
        G.draw(A.prog.stars, {
          uStarA: A.stars.A, uStarB: A.stars.B, uInv: invTex, uTrace: trace,
          uCamPos: V.pos, uRight: V.right, uUp: V.up, uFwd: V.fwd, uTan: V.tan, uShift: V.shift,
          uRes: [dst.w, dst.h], uPx: dst.h / 1080, uGain: 2.4,
        }, dst, { mode: gl.TRIANGLE_STRIP, count: 4, instances: STAR_N * 2, blend: 'add' });
      }

      return {
        update,
        render,
        reset,
        view: () => frameInfo,        // camera of the last frame, for tools/test-spacetime.mjs
        resize(nw, nh) {
          w = nw; h = nh;
          trace.dispose();
          trace = G.target(w, h, { format: 'rgba16f', count: 2 });
          views?.forEach((t) => t.dispose());   // their aspect follows the frame
          views = null;
        },
        debug() {
          if (!frameInfo) return [];
          const vh = Math.round((360 * h) / w);
          views ||= [0, 1, 2, 3].map(() => G.target(360 * 2, vh * 2, { format: 'rgba8' }));
          const V = frameInfo;
          views.forEach((target, i) => G.quad(A.prog.xray, {
            uAux: trace.textures[1], uFwdTab: fwdTex, uView: i,
            uCamPos: V.pos, uRight: V.right, uUp: V.up, uFwd: V.fwd, uGalN: A.gal.N, uGalC: A.gal.C,
            uTan: V.tan, uShift: V.shift, uAlphaC: shadowAngle(cam.R),
          }, target));
          return [
            { label: 'RK4 steps per ray (colour: 4 to 60+)', tex: views[0], mode: 'rgb' },
            { label: 'disk image order: 1st 2nd 3rd+', tex: views[1], mode: 'rgb' },
            { label: 'frequency shift g: red < 1 < blue', tex: views[2], mode: 'rgb' },
            { label: 'lensing of a 15° sky grid', tex: views[3], mode: 'rgb' },
          ];
        },
        stats() {
          const incl = 90 - cam.el / DEG;
          return [
            `observer r = ${cam.R.toFixed(1)} rs · inclination ${incl.toFixed(0)}°`,
            `shadow ⌀ ${(2 * shadowAngle(cam.R) / DEG).toFixed(2)}° (Synge) · b_c = 3√3/2 rs`,
            `${(w * h / 1e6).toFixed(1)} M geodesics per frame`,
          ];
        },
        dispose() {
          trace.dispose();
          fwdTex.dispose();
          invTex.dispose();
          views?.forEach((t) => t.dispose());
        },
      };
    },
  });

  // for tools/test-spacetime.mjs
  EM.spacetimeLab = { sweepAngle, shadowAngle, planckRGB, buildTables, B_CRIT, FWD_N, INV_N };
})();
