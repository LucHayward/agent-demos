// Act IV: WORLDS. A procedural planet seen from orbit.
// Terrain, city lights and clouds are baked on the GPU into cube maps at load. The atmosphere is
// ray-marched per pixel (Rayleigh + Mie + ozone) against precomputed transmittance, multiple-scattering
// and sky-irradiance tables. The camera orbits out of the night side so the sun clears the limb at t = 8 s.
(() => {
  'use strict';
  const EM = window.EM;
  const { clamp, lerp, smoothstep, v3 } = EM.util;

  const DEG = Math.PI / 180;
  const TAN_FOV = Math.tan(19 * DEG);           // half vertical field of view at 16:9
  const SUN = [1, 0, 0];                        // direction to the sun, world frame
  const SUN_RADIUS = 0.0064;                    // radians (a little larger than the real 0.0047)
  const AXIS = v3.norm([0.3, 1.0, 0.1]);        // spin axis, about 17 degrees of solar declination
  const SPIN = 0.011, CLOUD_SPIN = 0.018;       // rad/s for the ground and the cloud deck
  const FACE = 1536;                            // baked cube map face size
  const CLOUD_R = 1.004;
  const RELIEF = 0.012;                         // planet radii per unit of baked height

  // Atmosphere in planet radii. Heights are exaggerated about 4x so the limb reads on screen, and the
  // coefficients are rescaled so the vertical optical depth stays close to Earth's.
  const ATMO = {
    top: 1.06, hR: 0.0055, hM: 0.0014, g: 0.8,
    betaR: [10.4, 24.4, 59.0],                  // Rayleigh, proportional to wavelength^-4
    betaMs: 16.0, betaMe: 17.7,                 // Mie scattering and extinction
    betaO: [0.94, 2.72, 0.125],                 // ozone absorption (makes twilight blue)
    ozone: [0.0171, 0.0104],                    // tent profile: centre height, half width
    haze: [0.0105, 0.0038, 1.5, 0.76],          // stratospheric aerosol layer: height, width, scattering, g
  };

  // ------------------------------------------------------------------ GLSL shared by several passes
  const f = (x) => (Number.isInteger(x) ? `${x}.0` : String(x));
  const vec = (a) => `vec${a.length}(${a.map(f).join(', ')})`;

  const ATMOSPHERE = `
#define R_TOP ${f(ATMO.top)}
#define CLOUD_R ${f(CLOUD_R)}
const vec3 BETA_R = ${vec(ATMO.betaR)};
const vec3 BETA_O = ${vec(ATMO.betaO)};
const float BETA_MS = ${f(ATMO.betaMs)}, BETA_ME = ${f(ATMO.betaMe)}, MIE_G = ${f(ATMO.g)};
const float H_R = ${f(ATMO.hR)}, H_M = ${f(ATMO.hM)};
const float SUN_R = ${f(SUN_RADIUS)};
const float HAZE_H = ${f(ATMO.haze[0])}, HAZE_W = ${f(ATMO.haze[1])}, HAZE_S = ${f(ATMO.haze[2])}, HAZE_G = ${f(ATMO.haze[3])};

// Relative densities at radius r: x Rayleigh, y Mie, z ozone.
vec3 density(float r) {
  float h = max(r - 1.0, 0.0);
  return vec3(exp(-h / H_R), exp(-h / H_M), max(0.0, 1.0 - abs(h - ${f(ATMO.ozone[0])}) / ${f(ATMO.ozone[1])}));
}
vec3 extinction(vec3 d) { return BETA_R * d.x + vec3(BETA_ME * d.y) + BETA_O * d.z; }

// Bruneton's parameterisation (top-of-atmosphere distance, height). BSD-3, (c) 2017 E. Bruneton, 2008 INRIA; CREDITS.md
vec2 transmittanceUv(float r, float mu) {
  float H = sqrt(R_TOP * R_TOP - 1.0);
  float rho = sqrt(max(r * r - 1.0, 0.0));
  float d = max(-r * mu + sqrt(max(r * r * (mu * mu - 1.0) + R_TOP * R_TOP, 0.0)), 0.0);
  float dMin = R_TOP - r, dMax = rho + H;
  vec2 x = clamp(vec2((d - dMin) / (dMax - dMin), rho / H), 0.0, 1.0);
  return (x * vec2(255.0, 63.0) + 0.5) / vec2(256.0, 64.0);
}
`;

  const SUNLIGHT = `
uniform sampler2D uTransmittance;
// Transmittance toward the sun, including the planet hiding part of the solar disc.
vec3 sunTransmittance(float r, float mu) {
  r = max(r, 1.00002);
  float sinH = 1.0 / r;
  float cosH = -sqrt(1.0 - sinH * sinH);
  float visible = smoothstep(-sinH * SUN_R, sinH * SUN_R, mu - cosH);
  return textureLod(uTransmittance, transmittanceUv(r, max(mu, cosH)), 0.0).rgb * visible;
}
`;

  const MULTI_LOOKUP = `
uniform sampler2D uMulti;
vec3 multiScatter(float r, float mu) {
  vec2 x = clamp(vec2(mu * 0.5 + 0.5, (r - 1.0) / (R_TOP - 1.0)), 0.0, 1.0);
  return textureLod(uMulti, (x * 31.0 + 0.5) / 32.0, 0.0).rgb;
}
`;

  // ------------------------------------------------------------------ atmosphere tables
  const TRANSMITTANCE_FS = `out vec4 o;
${ATMOSPHERE}
void main() {
  vec2 x = (gl_FragCoord.xy - 0.5) / vec2(255.0, 63.0);
  float H = sqrt(R_TOP * R_TOP - 1.0);
  float rho = H * x.y;
  float r = sqrt(rho * rho + 1.0);
  float dMin = R_TOP - r, dMax = rho + H;
  float d = dMin + x.x * (dMax - dMin);
  float mu = d == 0.0 ? 1.0 : clamp((H * H - rho * rho - d * d) / (2.0 * r * d), -1.0, 1.0);
  vec3 depth = vec3(0.0);
  float ds = d / 400.0;
  for (int i = 0; i < 400; i++) {
    float s = (float(i) + 0.5) * ds;
    depth += extinction(density(sqrt(r * r + s * s + 2.0 * r * mu * s))) * ds;
  }
  o = vec4(exp(-depth), 1.0);
}`;

  // Hillaire (2020): isotropic estimate of all higher scattering orders.
  const MULTISCATTER_FS = `out vec4 o;
#include <common>
${ATMOSPHERE}
${SUNLIGHT}
void main() {
  vec2 x = (gl_FragCoord.xy - 0.5) / 31.0;
  float muS = x.x * 2.0 - 1.0;
  float r = 1.0 + clamp(x.y, 0.002, 0.998) * (R_TOP - 1.0);
  vec3 sun = vec3(sqrt(1.0 - muS * muS), muS, 0.0);
  vec3 p0 = vec3(0.0, r, 0.0);
  vec3 second = vec3(0.0), transfer = vec3(0.0);
  for (int i = 0; i < 64; i++) {
    float z = 1.0 - (2.0 * float(i) + 1.0) / 64.0;
    float a = 2.39996323 * float(i);
    vec3 dir = vec3(sqrt(1.0 - z * z) * cos(a), z, sqrt(1.0 - z * z) * sin(a));
    float b = dot(p0, dir);
    float hg = b * b - (r * r - 1.0);
    bool ground = hg > 0.0 && b < 0.0;
    float tMax = ground ? -b - sqrt(hg) : -b + sqrt(max(b * b - (r * r - R_TOP * R_TOP), 0.0));
    vec3 T = vec3(1.0);
    float ds = tMax / 24.0;
    for (int k = 0; k < 24; k++) {
      vec3 p = p0 + dir * (float(k) + 0.5) * ds;
      float rp = length(p);
      vec3 d = density(rp);
      vec3 scatter = BETA_R * d.x + vec3(BETA_MS * d.y);
      vec3 ext = max(extinction(d), vec3(1e-5));
      vec3 att = exp(-ext * ds);
      vec3 integral = T * (1.0 - att) / ext * scatter;
      second += integral * sunTransmittance(rp, dot(p, sun) / rp) / (4.0 * PI);
      transfer += integral;
      T *= att;
    }
    if (ground) {
      float mu = dot(normalize(p0 + dir * tMax), sun);
      second += T * sunTransmittance(1.0, mu) * max(mu, 0.0) * 0.2 / PI;
    }
  }
  o = vec4((second / 64.0) / (1.0 - transfer / 64.0), 1.0);
}`;

  // Sky irradiance on a horizontal surface per unit sun irradiance; row 0 ground, row 1 cloud deck.
  const SKY_FS = `out vec4 o;
#include <common>
${ATMOSPHERE}
${SUNLIGHT}
${MULTI_LOOKUP}
void main() {
  float muS = (gl_FragCoord.x - 0.5) / 63.0 * 2.0 - 1.0;
  float r = gl_FragCoord.y < 1.0 ? 1.0002 : CLOUD_R;
  vec3 sun = vec3(sqrt(max(1.0 - muS * muS, 0.0)), muS, 0.0);
  vec3 p0 = vec3(0.0, r, 0.0);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 64; i++) {
    float u = (float(i) + 0.5) / 64.0;   // cosine-weighted hemisphere
    float a = 2.39996323 * float(i);
    vec3 dir = vec3(sqrt(u) * cos(a), sqrt(1.0 - u), sqrt(u) * sin(a));
    float b = dot(p0, dir);
    float tMax = -b + sqrt(b * b - (r * r - R_TOP * R_TOP));
    float nu = dot(dir, sun), g2 = MIE_G * MIE_G;
    float pr = 3.0 / (16.0 * PI) * (1.0 + nu * nu);
    float pm = 3.0 / (8.0 * PI) * (1.0 - g2) * (1.0 + nu * nu) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * MIE_G * nu, 1.5));
    vec3 T = vec3(1.0), L = vec3(0.0);
    float prev = 0.0;
    for (int k = 1; k <= 24; k++) {
      float next = tMax * float(k * k) / 576.0;
      float ds = next - prev;
      vec3 p = p0 + dir * (prev + 0.5 * ds);
      prev = next;
      float rp = length(p);
      vec3 d = density(rp);
      vec3 ext = max(extinction(d), vec3(1e-5));
      vec3 att = exp(-ext * ds);
      float mu = dot(p, sun) / rp;
      vec3 source = sunTransmittance(rp, mu) * (BETA_R * d.x * pr + vec3(BETA_MS * d.y * pm))
                  + multiScatter(rp, mu) * (BETA_R * d.x + vec3(BETA_MS * d.y));
      L += T * source * (1.0 - att) / ext;
      T *= att;
    }
    sum += L;
  }
  o = vec4(sum / 64.0 * PI, 1.0);
}`;

  // ------------------------------------------------------------------ planet baking
  const CUBE = `
precision highp samplerCube;
uniform int uFace;
uniform float uSize;
vec3 faceDir() {
  vec2 s = gl_FragCoord.xy / uSize * 2.0 - 1.0;
  vec3 d = uFace == 0 ? vec3(1.0, -s.y, -s.x) : uFace == 1 ? vec3(-1.0, -s.y, s.x)
         : uFace == 2 ? vec3(s.x, 1.0, s.y) : uFace == 3 ? vec3(s.x, -1.0, -s.y)
         : uFace == 4 ? vec3(s.x, -s.y, 1.0) : vec3(-s.x, -s.y, -1.0);
  return normalize(d);
}
float sq(float x) { return x * x; }
void tangents(vec3 p, out vec3 t1, out vec3 t2) {
  t1 = normalize(cross(abs(p.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0), p));
  t2 = cross(p, t1);
}
`;

  const HEIGHT_FS = `out vec4 o;
#include <common>
#include <noise>
${CUBE}
uniform vec4 uLand[12];   // continent centre, angular radius
uniform vec4 uSea[4];     // forced ocean basins
float smax(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (a - b) / k, 0.0, 1.0);
  return mix(b, a, h) + k * h * (1.0 - h);
}
// Ridged multifractal (Musgrave): sharp crests, smooth valleys.
float ridged(vec3 p, int octaves) {
  float sum = 0.0, amp = 0.5, w = 1.0;
  for (int i = 0; i < octaves; i++) {
    float n = 1.0 - abs(gnoise(p));
    n *= n;
    sum += n * amp * w;
    w = clamp(n * 1.6, 0.0, 1.0);
    p = p * 2.07 + vec3(11.3, 5.7, 2.9);
    amp *= 0.52;
  }
  return sum;
}
void main() {
  vec3 p = faceDir();
  vec3 warp = vec3(fbm(p * 2.1 + 3.1, 5), fbm(p * 2.1 + 11.4, 5), fbm(p * 2.1 - 7.9, 5));
  vec3 q = normalize(p + warp * 0.55);
  float c = -0.2;
  for (int i = 0; i < 12; i++) {
    float x = acos(clamp(dot(q, uLand[i].xyz), -1.0, 1.0)) / uLand[i].w;
    c = smax(c, 0.2 * (1.0 - x), 0.1);
  }
  c += fbm(q * 3.6 + 5.0, 7) * 0.34 + fbm(p * 17.0, 6) * 0.07;
  for (int i = 0; i < 4; i++) {
    float x = acos(clamp(dot(q, uSea[i].xyz), -1.0, 1.0)) / uSea[i].w;
    c = mix(c, min(c, -0.11 + 0.06 * fbm(p * 9.0, 4)), smoothstep(1.2, 0.7, x));
  }
  // Mountain ranges follow "tectonic seams": the zero set of a low-frequency noise.
  float belt = 1.0 - smoothstep(0.0, 0.14, abs(fbm(q * 2.6 + 19.0, 4)));
  float rid = ridged(q * 11.0 + warp * 1.2, 6);
  float spurs = ridged(q * 42.0 + warp * 4.0, 4);   // dendritic spurs and valleys
  float land = smoothstep(-0.01, 0.05, c);
  float h = c + land * (belt * smoothstep(0.45, 1.2, rid) * (0.3 + 0.8 * spurs) * 0.72 + (rid - 0.62) * 0.06 + (spurs - 0.55) * 0.03);
  h += (1.0 - land) * belt * smoothstep(0.85, 1.15, rid) * 0.15;   // island arcs
  o = vec4(clamp(h, -1.0, 1.0), 0.0, 0.0, 1.0);
}`;

  const SURFACE_FS = `
layout(location = 0) out vec4 oColor;    // rgb: sqrt(albedo), a: city light intensity
layout(location = 1) out vec4 oRelief;   // rgb: normal (planet frame), a: companded height
#include <common>
#include <noise>
${CUBE}
uniform samplerCube uHeight;
uniform vec3 uAxis;
uniform vec4 uMetro[4];
float height(vec3 p) { return textureLod(uHeight, p, 0.0).r; }

// Cellular city field: each cell of a 3D grid may hold one city with a heavy-tailed size.
float cities(vec3 p, float scale, float chance) {
  vec3 x = p * scale, i = floor(x);
  float sum = 0.0;
  for (int k = 0; k < 27; k++) {
    vec3 c = i + vec3(k % 3, (k / 3) % 3, k / 9) - 1.0;
    vec3 h = hash33(c + scale);
    if (h.x > chance) continue;
    vec3 d = x - (c + hash33(c + scale + 17.0));
    float size = h.y * h.y * h.y;
    sum += (0.3 + 1.5 * size) * exp(-dot(d, d) / (0.01 + 0.12 * size));
  }
  return sum;
}
// Voronoi cell borders make a plausible road network between towns.
float roads(vec3 p, float scale) {
  vec3 x = p * scale, i = floor(x);
  float f1 = 9.0, f2 = 9.0;
  for (int k = 0; k < 27; k++) {
    vec3 c = i + vec3(k % 3, (k / 3) % 3, k / 9) - 1.0;
    float d = length(x - (c + hash33(c + 31.0)));
    if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) f2 = d;
  }
  return 1.0 - smoothstep(0.0, 0.05, f2 - f1);
}

void main() {
  vec3 p = faceDir(), t1, t2;
  tangents(p, t1, t2);
  float h = height(p);
  float e = 1.6 / uSize;
  vec2 grad = vec2(max(height(normalize(p + t1 * e)), 0.0) - max(height(normalize(p - t1 * e)), 0.0),
                   max(height(normalize(p + t2 * e)), 0.0) - max(height(normalize(p - t2 * e)), 0.0)) * (${f(RELIEF)} / (2.0 * e));
  vec3 n = normalize(p - t1 * grad.x - t2 * grad.y);
  float slope = length(grad);

  float lat = asin(clamp(dot(p, uAxis), -1.0, 1.0)), alat = abs(lat);
  // Fraction of open water nearby: drives coastal climate and where people live.
  float sea = 0.0;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.39996 + 0.7, r = 0.006 + 0.0035 * float(i);
    sea += step(height(normalize(p + (t1 * cos(a) + t2 * sin(a)) * r)), 0.0);
  }
  sea /= 12.0;

  vec3 warp = vec3(fbm(p * 23.0, 4), fbm(p * 23.0 + 9.0, 4), fbm(p * 23.0 + 4.0, 4));
  float temp = 1.03 - alat / 1.5 - max(h, 0.0) * 0.5 + 0.13 * fbm(p * 5.0 + 2.0, 5);
  float wet = 0.53 + 1.05 * fbm(p * 4.3 + warp * 0.3 + 8.0, 6) + 0.3 * exp(-sq(lat / 0.17))
            - 0.27 * exp(-sq((alat - 0.42) / 0.17)) + 0.14 * exp(-sq((alat - 0.95) / 0.25)) + 0.26 * sea;

  // ---- land colour (linear albedo; real ground is dark) ----
  vec3 sand = mix(vec3(0.43, 0.3, 0.14), vec3(0.3, 0.14, 0.05), smoothstep(0.0, 0.22, fbm(p * 11.0 + warp * 0.8 + 3.0, 5)));
  sand = mix(sand, vec3(0.55, 0.46, 0.28), smoothstep(0.07, 0.27, fbm(p * 19.0 + warp + 9.0, 5)));
  sand = mix(sand, vec3(0.12, 0.08, 0.055), smoothstep(0.08, 0.26, fbm(p * 31.0 + warp * 2.0 + 1.0, 5)) * 0.85);
  sand *= 0.88 + 0.28 * gnoise(vec3(dot(p, t1) * 40.0 + warp.x * 8.0, p.y * 420.0, p.z * 90.0));   // dune streaks
  vec3 steppe = vec3(0.2, 0.158, 0.066), grass = vec3(0.075, 0.11, 0.028), forest = vec3(0.022, 0.057, 0.014);
  vec3 jungle = vec3(0.01, 0.04, 0.008), boreal = vec3(0.018, 0.038, 0.022), tundra = vec3(0.13, 0.115, 0.075);

  vec3 warm = mix(sand, steppe, smoothstep(0.3, 0.46, wet));
  warm = mix(warm, grass, smoothstep(0.46, 0.6, wet));
  warm = mix(warm, jungle, smoothstep(0.58, 0.76, wet));
  vec3 mild = mix(steppe * 0.9, grass, smoothstep(0.3, 0.5, wet));
  mild = mix(mild, forest, smoothstep(0.5, 0.7, wet));
  vec3 cold = mix(tundra, boreal, smoothstep(0.4, 0.62, wet));
  vec3 land = mix(cold, mild, smoothstep(0.3, 0.45, temp));
  land = mix(land, warm, smoothstep(0.56, 0.72, temp));

  float fine = fbm(p * 75.0 + warp * 2.0, 5);
  land *= 1.0 + 0.9 * fine + 0.5 * fbm(p * 28.0 + warp, 4);

  // farmland mosaic in temperate, watered lowlands
  float farm = smoothstep(0.4, 0.52, temp) * smoothstep(0.4, 0.54, wet) * (1.0 - smoothstep(0.07, 0.14, h))
             * smoothstep(-0.02, 0.14, fbm(p * 13.0 + 7.0, 4));
  float plot = hash13(floor((p + warp * 0.006) * 430.0));
  land = mix(land, mix(vec3(0.17, 0.135, 0.055), vec3(0.05, 0.088, 0.022), plot), farm * 0.6);

  // bare rock on high or steep ground, then snow above the snow line
  vec3 rock = mix(vec3(0.13, 0.095, 0.07), vec3(0.2, 0.17, 0.14), smoothstep(-0.15, 0.2, fine));
  land = mix(land, rock, clamp(smoothstep(0.14, 0.4, h) * 0.8 + smoothstep(0.1, 0.45, slope) * 0.4, 0.0, 1.0));
  float snowLine = 0.2 + max(temp - 0.22, 0.0) * 0.72;
  float snow = smoothstep(-0.02, 0.11, h + fine * 0.22 + 0.14 * fbm(p * 150.0, 3) - snowLine);
  land = mix(land, vec3(0.68, 0.72, 0.79), snow * 0.9);

  // rivers: thin meanders through lowlands, green corridors in dry country
  float river = 1.0 - smoothstep(0.006, 0.028, abs(gnoise(p * 17.0 + warp * 2.6)));
  river *= (1.0 - smoothstep(0.05, 0.2, h)) * smoothstep(0.25, 0.45, temp);
  float dry = 1.0 - smoothstep(0.3, 0.5, wet);
  land = mix(land, mix(forest * 0.6, vec3(0.04, 0.085, 0.025), dry), river * (0.45 + 0.5 * dry));

  float ice = smoothstep(1.1, 1.2, alat + 0.18 * fbm(p * 9.0, 6) + max(h, 0.0) * 0.3);
  land = mix(land * 1.18, vec3(0.74, 0.78, 0.84), ice);

  // ---- ocean colour ----
  float depth = max(-h, 0.0);
  vec3 ocean = mix(vec3(0.008, 0.038, 0.075), vec3(0.003, 0.012, 0.038), smoothstep(0.0, 0.07, depth));
  ocean *= 1.0 + 0.35 * fbm(p * 6.0 + warp * 0.7, 5);
  float tropics = smoothstep(0.55, 0.75, temp);
  ocean = mix(ocean, mix(vec3(0.015, 0.075, 0.1), vec3(0.04, 0.2, 0.19), tropics), 1.0 - smoothstep(0.0, 0.022, depth + fbm(p * 60.0, 4) * 0.012));
  float silt = (1.0 - smoothstep(0.0, 0.035, depth)) * smoothstep(0.08, 0.3, fbm(p * 14.0 + warp * 2.0 + 30.0, 5));
  ocean = mix(ocean, vec3(0.07, 0.085, 0.05), silt * 0.7);
  // sea ice broken by dark leads
  float pack = smoothstep(1.15, 1.23, alat + 0.22 * fbm(p * 11.0 + warp, 6));
  float leads = smoothstep(0.0, 0.035, abs(gnoise(p * 55.0 + warp * 3.0)));
  ocean = mix(ocean, vec3(0.55, 0.62, 0.7), pack * (0.45 + 0.55 * leads));

  vec3 albedo = h > 0.0 ? land : ocean;

  // ---- city lights ----
  float lights = 0.0;
  if (h > 0.0) {
    float habitable = smoothstep(0.27, 0.45, temp) * smoothstep(0.2, 0.42, wet + sea * 0.6) * (1.0 - smoothstep(0.1, 0.28, h)) * (1.0 - ice);
    float coast = smoothstep(0.0, 0.3, sea);
    float region = smoothstep(-0.14, 0.2, fbm(p * 6.0 + 40.0, 4));
    float pop = habitable * (0.16 + 0.84 * max(coast, river)) * (0.12 + 0.88 * region);
    for (int i = 0; i < 4; i++) {
      float x = acos(clamp(dot(p, uMetro[i].xyz), -1.0, 1.0)) / uMetro[i].w;
      pop += exp(-x * x * 1.6) * (0.2 + 0.6 * coast + 0.3 * region) * (0.35 + 0.65 * habitable);
    }
    pop = clamp(pop, 0.0, 1.0);
    float grain = 0.55 + 0.9 * max(gnoise(p * 330.0), 0.0) + 0.5 * gnoise(p * 700.0);
    lights = cities(p, 75.0, pop * 0.5) + 0.6 * cities(p, 190.0, pop * 0.55) + 0.35 * cities(p, 460.0, pop * 0.5)
           + roads(p + warp * 0.006, 85.0) * pop * 0.22 + pop * pop * 0.035;
    lights *= grain;
  }

  oColor = vec4(sqrt(clamp(albedo, 0.0, 1.0)), clamp(lights, 0.0, 1.0));
  oRelief = vec4(n * 0.5 + 0.5, 0.5 + 0.5 * sign(h) * sqrt(abs(h)));
}`;

  const CLOUD_FS = `out vec4 o;   // r: deck density, g: cirrus, b: thickness, a: deep convection
#include <common>
#include <noise>
${CUBE}
uniform vec3 uAxis;
uniform vec4 uCyclone[12];   // centre, angular radius
uniform vec4 uClear[3];      // art-directed gaps
vec3 turn(vec3 v, vec3 k, float a) { return v * cos(a) + cross(k, v) * sin(a) + k * dot(k, v) * (1.0 - cos(a)); }
float worley(vec3 x) {
  vec3 i = floor(x);
  float d = 9.0;
  for (int k = 0; k < 27; k++) {
    vec3 c = i + vec3(k % 3, (k / 3) % 3, k / 9) - 1.0;
    vec3 r = x - (c + hash33(c));
    d = min(d, dot(r, r));
  }
  return sqrt(d);
}
void main() {
  vec3 p = faceDir();
  float lat = asin(clamp(dot(p, uAxis), -1.0, 1.0)), alat = abs(lat);
  // Wind the noise domain around each low: anticlockwise in the north, clockwise in the south.
  vec3 q = p;
  float storm = 0.0;
  for (int i = 0; i < 12; i++) {
    vec3 c = uCyclone[i].xyz;
    float x = acos(clamp(dot(q, c), -1.0, 1.0)) / uCyclone[i].w;
    if (x > 2.4) continue;
    float spin = dot(c, uAxis) >= 0.0 ? 1.0 : -1.0;
    q = turn(q, c, -spin * 3.2 * exp(-x * x * 0.8) / (1.0 + 0.8 * x));
    storm += exp(-x * x * 1.1);
  }
  vec3 w = vec3(fbm(q * 2.8 + 1.0, 5), fbm(q * 2.8 + 7.0, 5), fbm(q * 2.8 + 13.0, 5));
  vec3 w2 = vec3(fbm(q * 9.0 + w * 2.0, 4), fbm(q * 9.0 + w * 2.0 + 5.0, 4), fbm(q * 9.0 + w * 2.0 + 9.0, 4));
  // Weather is zonal: stretch the domain along latitude circles.
  vec3 z = q + uAxis * dot(q, uAxis) * 1.2 + w * 0.5;
  float climate = 0.2 * exp(-sq((lat - 0.1) / 0.1)) + 0.22 * exp(-sq((alat - 0.95) / 0.25))
                - 0.16 * exp(-sq((alat - 0.42) / 0.17)) - 0.02;
  float cover = climate + 0.05 + 0.16 * storm + fbm(z * 3.4, 6) * 1.25;
  float detail = fbm(z * 12.0 + w2 * 2.6, 7);
  float deck = smoothstep(-0.1, 0.62, cover + detail * 1.05 - 0.04);
  // puffy cumulus fields where the air is marginally unstable
  float field = smoothstep(-0.25, 0.02, cover + detail * 0.4) * (1.0 - smoothstep(0.1, 0.35, cover));
  float puff = smoothstep(0.55, 0.15, worley(q * 130.0 + w2 * 5.0)) * smoothstep(-0.12, 0.12, fbm(q * 34.0 + w2, 4));
  deck = max(deck, puff * field * 0.8);
  // closed-cell stratocumulus sheets in the subtropics
  float sheet = exp(-sq((alat - 0.45) / 0.2)) * smoothstep(0.06, 0.2, fbm(q * 3.0 + 40.0, 4));
  float cells = 1.0 - smoothstep(0.35, 0.85, worley(q * 75.0 + w2 * 3.0));
  deck = max(deck, sheet * (0.2 + 0.55 * cells) * smoothstep(-0.2, 0.2, detail + 0.1));

  vec3 zc = q + uAxis * dot(q, uAxis) * 3.0 + w * 0.9 + w2 * 0.25;
  float cirrus = smoothstep(0.02, 0.42, fbm(zc * 4.5 + 20.0, 7) + 0.1 * storm + 0.5 * climate) ;
  cirrus *= 0.45 + 0.55 * smoothstep(-0.1, 0.2, fbm(zc * 21.0, 4));

  for (int i = 0; i < 3; i++) {
    float x = acos(clamp(dot(p, uClear[i].xyz), -1.0, 1.0)) / uClear[i].w;
    float keep = 0.12 + 0.88 * smoothstep(0.45, 1.25, x + detail * 0.6);
    deck *= keep;
    cirrus *= keep;
  }
  // lumps and lanes inside the thick decks, so they never read as flat paint
  float grain = fbm(z * 34.0 + w2 * 6.0, 5);
  deck *= clamp(0.86 + 0.85 * grain + 0.5 * detail, 0.45, 1.0);
  float thick = smoothstep(0.0, 0.85, cover * 0.7 + detail * 0.9 + grain * 0.9);
  float convective = smoothstep(0.55, 0.9, deck) * (exp(-sq((lat - 0.1) / 0.2)) + storm);
  o = vec4(deck, cirrus, thick, clamp(convective, 0.0, 1.0));
}`;

  // Hero storms live in their own tiles so they can rotate rigidly without smearing.
  const STORM_FS = `in vec2 vUv;
out vec4 o;   // r: deck density, g: cirrus, b: thickness, a: footprint
#include <common>
#include <noise>
uniform vec4 uSpin;   // +1 anticlockwise (north), -1 clockwise (south)
uniform vec4 uKind;   // 0: hurricane, 0.45: ragged tropical storm, 1: mid-latitude low
float sq(float x) { return x * x; }
void main() {
  vec2 tile = floor(vUv * 2.0);
  int id = int(tile.x) + 2 * int(tile.y);
  vec2 l = fract(vUv * 2.0) * 2.0 - 1.0;
  float seed = float(id) * 7.31;
  vec2 wob = vec2(fbm(vec3(l * 2.6, seed), 6), fbm(vec3(l * 2.6 + 5.0, seed), 6));
  vec2 wob2 = vec2(fbm(vec3(l * 11.0, seed), 5), fbm(vec3(l * 11.0 + 5.0, seed), 5));
  vec2 p = l + wob * 0.16 + wob2 * 0.035;
  float r = length(p);
  float a = atan(p.y, p.x) * uSpin[id];
  float lr = log(max(r, 0.015));
  float s = a + 2.3 * lr;   // constant along a logarithmic spiral
  vec3 sp = vec3(cos(s) * 1.4, sin(s) * 1.4, lr * 2.2 + seed);
  float streak = fbm(sp * 2.0 + vec3(wob * 1.5, 0.0), 6);
  float fine = fbm(sp * 7.0 + vec3(wob2 * 9.0, 0.0), 6);
  float dens, cirrus, thick;
  if (uKind[id] < 0.5) {
    float formed = 1.0 - 2.0 * uKind[id];   // how well defined the eye is
    float eye = 1.0 - formed * (1.0 - smoothstep(0.015, 0.11, length(l + wob2 * 0.2) + fine * 0.05));
    float core = smoothstep(0.5, 0.1, r + streak * 0.3 + fine * 0.2);
    float bands = sin(s * 3.0 + streak * 6.0 + fine * 5.0);
    float arms = smoothstep(-0.25, 0.65, 0.55 * sin(s * 2.0 + streak * 4.0) + streak * 1.6 + fine * 1.2)
               * smoothstep(0.92, 0.3, r + streak * 0.35);
    dens = clamp(core * (0.95 + 0.2 * bands + fine * 0.9) + arms * (0.55 + 0.9 * max(fine, 0.0)), 0.0, 1.0);
    dens = mix(clamp(0.22 + fine * 1.5, 0.0, 1.0), dens, eye);   // thin low cloud inside the eye
    thick = clamp(core * 0.55 + 0.42 * exp(-sq((r - 0.13) / 0.06)) + arms * 0.25 + bands * 0.14 * core + fine * 0.7, 0.0, 1.0) * (0.35 + 0.65 * eye);
    cirrus = eye * smoothstep(0.95, 0.3, r + fine * 0.6) * smoothstep(-0.2, 0.3, fbm(sp * 4.0 + 3.0, 6) + 0.05);
  } else {
    // comma cloud: a wrapped head, one long cold front and a dry slot behind it
    float head = smoothstep(0.58, 0.04, r + streak * 0.6 + fine * 0.3);
    head *= 0.72 + 0.3 * sin(s * 2.0 + streak * 7.0) + fine * 1.1;
    float front = exp(-sq(sin((s - 1.0) * 0.5) / (0.17 + 0.1 * streak))) * smoothstep(1.0, 0.15, r + streak * 0.2);
    float back = exp(-sq(sin((s - 3.6) * 0.5) / 0.3)) * smoothstep(0.75, 0.1, r);
    float slot = exp(-sq(sin((s - 2.2) * 0.5) / 0.16)) * smoothstep(0.08, 0.2, r);
    dens = clamp(head + front * (0.85 + fine * 1.4) + back * (0.45 + fine * 1.6), 0.0, 1.0) * (1.0 - 0.85 * slot);
    dens *= 0.75 + 0.9 * smoothstep(-0.25, 0.25, fine + streak * 0.5);
    thick = clamp(head * 0.7 + front * 0.55 + fine * 0.8, 0.0, 1.0);
    cirrus = smoothstep(0.95, 0.2, r) * front * smoothstep(-0.2, 0.3, streak) * 0.8;
  }
  float mask = smoothstep(1.0, 0.5, length(l));
  o = vec4(clamp(dens, 0.0, 1.0), cirrus, thick, mask);
}`;

  const MOON_FS = `out vec4 o;   // rgb: normal, a: albedo
#include <common>
#include <noise>
${CUBE}
float relief(vec3 p) {
  float h = fbm(p * 22.0, 5) * 0.006;
  float s = 3.2;
  for (int k = 0; k < 4; k++) {
    vec3 x = p * s, i = floor(x);
    for (int j = 0; j < 27; j++) {
      vec3 c = i + vec3(j % 3, (j / 3) % 3, j / 9) - 1.0;
      vec3 r = hash33(c + float(k) * 19.0);
      if (r.x > 0.5) continue;
      float R = 0.2 + 0.45 * r.y * r.y;
      float d = length(x - c - hash33(c + 7.0 + float(k))) / R;
      if (d < 1.8) h += (min(d * d - 1.0, 0.0) * 0.35 + 0.16 * exp(-sq((d - 1.0) / 0.22))) * R / s;
    }
    s *= 2.3;
  }
  return h;
}
void main() {
  vec3 p = faceDir(), t1, t2;
  tangents(p, t1, t2);
  float e = 2.0 / uSize;
  float h0 = relief(p);
  vec2 g = vec2(relief(normalize(p + t1 * e)) - h0, relief(normalize(p + t2 * e)) - h0) / e;
  vec3 n = normalize(p - (t1 * g.x + t2 * g.y) * 0.9);
  float maria = smoothstep(-0.02, 0.14, fbm(p * 1.8 + 3.0, 6));
  float albedo = mix(0.16, 0.065, maria) * (1.0 + 0.9 * fbm(p * 8.0, 5));
  o = vec4(n * 0.5 + 0.5, albedo);
}`;

  const MILKY_FS = `out vec4 o;
#include <common>
#include <noise>
${CUBE}
uniform vec3 uPole, uCore;
void main() {
  vec3 p = faceDir();
  float b = dot(p, uPole) + 0.05 * fbm(p * 3.0, 4);
  float core = exp(-sq(length(p - uCore) / 0.7));
  float band = exp(-sq(b / (0.13 + 0.12 * core)));
  float clouds = sq(max(0.6 + 2.2 * fbm(p * 6.0 + fbm(p * 3.0, 3), 7), 0.0));
  float dust = smoothstep(-0.05, 0.14, fbm(p * 9.0 + fbm(p * 20.0, 4) * 0.8 + 4.0, 7) + 0.06 - abs(b) * 1.3);
  vec3 tint = mix(vec3(0.5, 0.62, 1.0), vec3(1.0, 0.8, 0.58), core);
  vec3 col = tint * band * clouds * (0.3 + 1.2 * core) * (1.0 - 0.93 * dust);
  col += vec3(0.7, 0.32, 0.5) * band * smoothstep(0.16, 0.3, fbm(p * 14.0 + 9.0, 5)) * 1.2 * (1.0 - dust);   // emission nebulae
  col += band * (pow(max(gnoise(p * 250.0), 0.0), 3.0) * 16.0 + pow(max(gnoise(p * 140.0 + 7.0), 0.0), 4.0) * 30.0) * (1.0 - 0.9 * dust);
  o = vec4(col * 0.019, 1.0);
}`;

  // ------------------------------------------------------------------ the planet, every frame
  const PLANET_FS = `
precision highp samplerCube;
precision highp sampler3D;
in vec2 vUv;
out vec4 o;
uniform sampler2D uSky, uStorms;
uniform samplerCube uAlbedo, uRelief, uClouds, uMoonMap, uMilky;
uniform sampler3D uNoise;
uniform vec3 uCam, uRight, uUp, uFwd, uSun, uMoon, uMagnetic, uGalaxy;
uniform vec2 uShift, uRes;
uniform float uTan, uTime, uSunE, uStarGain, uCityGain, uAuroraGain;
uniform float uClose;      // 0 at the show's distances, 1 zoomed well in
uniform mat3 uToSurface, uToCloud;
uniform vec4 uStormC[4];   // centre (cloud frame), angular radius
uniform vec4 uStormE[4];   // local east axis, rotation rate
#include <common>
#include <noise>
${ATMOSPHERE}
${SUNLIGHT}
${MULTI_LOOKUP}
#define MOON_R 0.2

float sq(float x) { return x * x; }
vec4 tnoise(vec3 x) {   // smooth value noise, four channels
  vec3 i = floor(x), t = fract(x);
  t = t * t * (3.0 - 2.0 * t);
  return textureLod(uNoise, (i + t + 0.5) / 64.0, 0.0);
}
float decodeHeight(float a) { float e = a * 2.0 - 1.0; return e * abs(e); }
vec3 skylight(float mu, float row) { return textureLod(uSky, vec2((mu * 0.5 + 0.5) * 63.0 / 64.0 + 0.5 / 64.0, row), 0.0).rgb * uSunE; }
vec3 camRay(vec2 ndc) {
  vec2 s = (ndc - uShift) * vec2(uRes.x / uRes.y, 1.0) * uTan;
  return normalize(uFwd + uRight * s.x + uUp * s.y);
}

// ---- atmosphere: single scattering plus the multiple-scattering table ----
// Samples bunch toward t1 (bias > 0) or toward t0, wherever the air is densest.
void march(vec3 ro, vec3 rd, float t0, float t1, int steps, float bias, inout vec3 L, inout vec3 T) {
  float nu = dot(rd, uSun), g2 = MIE_G * MIE_G;
  float phaseR = 3.0 / (16.0 * PI) * (1.0 + nu * nu);
  float phaseM = 3.0 / (8.0 * PI) * (1.0 - g2) * (1.0 + nu * nu) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * MIE_G * nu, 1.5));
  float phaseH = (1.0 - HAZE_G * HAZE_G) / (4.0 * PI * pow(1.0 + HAZE_G * HAZE_G - 2.0 * HAZE_G * nu, 1.5));
  float prev = t0;
  for (int i = 1; i <= steps; i++) {
    float x = float(i) / float(steps);
    float next = t0 + (t1 - t0) * (bias > 0.0 ? x * (2.0 - x) : x * x);
    float ds = next - prev;
    vec3 p = ro + rd * (prev + 0.5 * ds);
    prev = next;
    float r = max(length(p), 1.00002);
    vec3 d = density(r);
    vec3 sr = BETA_R * d.x;
    float sm = BETA_MS * d.y;
    float haze = HAZE_S * exp(-sq((r - 1.0 - HAZE_H) / HAZE_W));   // the gold band of an orbital sunrise
    vec3 ext = max(extinction(d) + haze, vec3(1e-5));
    float mu = dot(p, uSun) / r;
    vec3 source = sunTransmittance(r, mu) * (sr * phaseR + sm * phaseM + haze * phaseH) + multiScatter(r, mu) * (sr + sm);
    vec3 att = exp(-ext * ds);
    L += uSunE * T * source * (1.0 - att) / ext;
    T *= att;
  }
}

// ---- clouds ----
// Fine domain warp at render time: frays cloud edges far below the baked texel size.
// Zoomed in it is eased off, or it folds small cumulus into hard-edged shards.
vec3 fray(vec3 q, float foot, float close) {
  vec3 w = (tnoise(q * 130.0).rgb - 0.5) * mix(0.008, 0.0045, close) * (1.0 - smoothstep(0.7, 2.4, foot * 130.0))
         + (tnoise(q.yzx * 410.0).rgb - 0.5) * mix(0.003, 0.0012, close) * (1.0 - smoothstep(0.7, 2.4, foot * 410.0));
  return normalize(q + w);
}
// The bake stops at its texels (0.0013 rad), so zoomed in a small cumulus is a featureless dot.
// Rebuild it from the local average plus finer noise: ragged, soft puffs with about the same cover.
float cumulus(vec3 q, float deck, float foot, float close) {
  const mat3 TURN = mat3(0.0, 0.8, 0.6, -0.8, 0.36, -0.48, -0.6, -0.48, 0.64);   // hides the noise lattice
  float mean = textureLod(uClouds, q, 1.5).r;
  float grain = 0.0, freq = 230.0, amp = 0.8;
  for (int i = 0; i < 5 && mean > 0.0 && foot * freq < 0.8; i++) {   // only octaves a pixel resolves
    q = TURN * q + 0.01;
    grain += (tnoise(q * freq).r - 0.5) * amp * (1.0 - smoothstep(0.35, 0.8, foot * freq));
    freq *= 2.0;
    amp *= 0.7;
  }
  float broken = mean + grain * smoothstep(0.0, 0.25, mean);
  return mix(deck, broken, close * (1.0 - smoothstep(0.5, 0.85, mean)));   // thick decks keep the bake
}
// Baked global deck plus the rotating storm tiles. q is a direction in the cloud frame.
vec4 cloudMap(vec3 q, vec3 gx, vec3 gy, float foot) {
  float close = uClose * (1.0 - smoothstep(0.0016, 0.003, foot));   // off where pixels are coarse (limb)
  q = fray(q, foot, close);
  vec4 c = textureGrad(uClouds, q, gx, gy);
  if (close > 0.0) c.r = cumulus(q, c.r, foot, close);
  for (int i = 0; i < 4; i++) {
    vec3 axis = uStormC[i].xyz;
    float R = uStormC[i].w;
    if (dot(q, axis) < cos(R)) continue;
    vec3 east = uStormE[i].xyz, north = cross(axis, east);
    vec2 l = vec2(dot(q, east), dot(q, north)) / sin(R);
    l = rot2(-uStormE[i].w * uTime) * l;
    vec2 uv = (clamp(l, -1.0, 1.0) * 0.5 + 0.5 + vec2(float(i & 1), float(i >> 1))) * 0.5;
    vec4 s = textureLod(uStorms, uv, log2(max(foot * 384.0 / R, 1.0)));
    c = mix(c, vec4(s.rgb, 1.0), s.a);
  }
  return c;
}
// Opacity, with erosion by noise finer than the baked texels.
float cloudAlpha(vec4 c, vec3 q, float foot) {
  float n = tnoise(q * 310.0 + vec3(0.0, uTime * 0.05, 0.0)).r * 0.62 + tnoise(q.zxy * 790.0).g * 0.38;
  float fade = 1.0 - smoothstep(0.5, 1.8, foot * 320.0);
  float d = c.r + (n - 0.5) * 0.9 * fade * smoothstep(0.0, 0.2, c.r) * (1.0 - 0.7 * smoothstep(0.65, 1.0, c.r));
  float deck = smoothstep(0.02, 1.0, d);
  float veil = c.g * 0.42 * (1.0 + (n - 0.5) * fade);
  return 1.0 - (1.0 - 0.96 * deck) * (1.0 - veil);
}
float lightning(vec3 q) {
  vec3 x = q * 30.0, base = floor(x - 0.5);
  float sum = 0.0;
  for (int k = 0; k < 8; k++) {                   // the eight nearest cells, so no flash is cut at a cell wall
    vec3 cell = base + vec3(k & 1, (k >> 1) & 1, k >> 2), h = hash33(cell);
    float T = uTime * 1.6 + h.x * 40.0;
    if (hash13(vec3(floor(T), h.y * 91.0, h.z * 57.0)) > 0.11) continue;
    float age = fract(T);
    vec3 d = x - cell - 0.5 - (h - 0.5) * 0.4;
    d -= q * dot(d, q);                           // distance along the ground
    sum += (exp(-age * 16.0) + 0.6 * exp(-abs(age - 0.24) * 34.0)) * exp(-dot(d, d) * 17.0);
  }
  return sum;
}
vec3 shadeCloud(vec3 Qw, vec3 Qc, vec3 V, vec4 c, vec3 gx, vec3 gy, float foot) {
  float mu = dot(Qw, uSun);
  vec3 sunT = sunTransmittance(CLOUD_R, mu);
  // Thicker cloud on the sunward side shades this point, which gives the deck its relief.
  vec3 toSun = normalize(uSun - Qw * mu + 1e-6);
  float dSun = cloudMap(normalize(Qc + uToCloud * toSun * 0.0035), gx, gy, foot).r;
  float low = 1.0 - clamp(mu, 0.0, 1.0);
  float relief = clamp(1.0 - (dSun - c.r) * (0.7 + 1.3 * low) * (1.0 - 0.5 * uClose), 0.3, 1.3);   // softer up close
  float diffuse = clamp((mu + 0.09) / 1.09, 0.0, 1.0);
  float bumps = 0.82 + 0.26 * tnoise(Qc * 190.0).b + 0.1 * tnoise(Qc.yzx * 610.0).a * (1.0 - smoothstep(0.4, 1.4, foot * 610.0));
  vec3 col = vec3(0.66 + 0.24 * c.b) * bumps / PI * (uSunE * sunT * diffuse * relief + skylight(mu, 0.75));
  float nu = max(dot(-V, uSun), 0.0);
  col += uSunE * sunT * pow(nu, 20.0) * (1.0 - c.r) * 0.05;          // silver lining
  float night = 1.0 - smoothstep(-0.16, 0.03, mu);
  if (night > 0.0) {
    // moonlight, from the moon you see later in the orbit, with the same self-shadowing
    vec3 M = normalize(uMoon);
    float dMoon = cloudMap(normalize(Qc + uToCloud * normalize(M - Qw * dot(Qw, M)) * 0.004), gx, gy, foot).r;
    float shape = clamp(1.0 - (dMoon - c.r) * 1.7, 0.2, 1.5) * (0.55 + 0.45 * max(dot(Qw, M), 0.0));
    float mottle = 0.45 + 1.1 * tnoise(Qc * 57.0).g;
    col += night * vec3(0.036, 0.047, 0.072) * (0.05 + 0.5 * c.r * c.r + 0.75 * c.b * c.b) * shape * mottle;
    if (c.a > 0.05) col += night * c.a * lightning(Qc) * vec3(0.55, 0.65, 1.0) * (0.2 + 1.5 * c.r * c.r) * 1.8 * tnoise(Qc * 260.0).a;
  }
  return col;
}

// ---- the ground ----
// March the height field toward the sun; only matters when the sun is low.
float terrainShadow(vec3 P, vec3 S, float mu, float h0) {
  vec3 along = normalize(S - P * mu);
  float rise = mu / sqrt(max(1.0 - mu * mu, 1e-4));
  float s = 0.0012, lit = 1.0;
  for (int i = 0; i < 10; i++) {
    float hq = max(decodeHeight(textureLod(uRelief, P + along * s, 0.5).a), 0.0);
    float over = (hq - h0) * ${f(RELIEF)} - s * rise - 0.5 * s * s;
    lit = min(lit, 1.0 - clamp(over / (s * 0.05 + 2e-5), 0.0, 1.0));
    s *= 1.42;
  }
  return lit;
}

vec3 shadeGround(vec3 P, vec3 V, vec3 gx, vec3 gy, float foot, float cloudCover) {
  vec3 Ps = uToSurface * P;
  vec3 gxs = uToSurface * gx, gys = uToSurface * gy;
  vec4 A = textureGrad(uAlbedo, Ps, gxs, gys);
  vec4 B = textureGrad(uRelief, Ps, gxs, gys);
  vec3 albedo = A.rgb * A.rgb;
  float h = decodeHeight(B.a);
  float water = 1.0 - smoothstep(-0.0025, 0.0025, h);
  vec3 N = normalize((B.rgb * 2.0 - 1.0) * uToSurface);   // vector * matrix applies the inverse rotation

  // detail finer than the baked texels
  float fade = 1.0 - smoothstep(0.4, 1.6, foot * 450.0);
  if (fade > 0.0) {
    vec3 k = Ps * 520.0;
    vec4 n = tnoise(k);
    albedo *= 1.0 + (n.r - 0.5) * 0.55 * fade * (1.0 - water);
    N = normalize(N + (vec3(n.g, n.b, n.a) - 0.5) * 0.16 * fade * (1.0 - water));
  }

  float mu = dot(P, uSun);
  vec3 sunT = sunTransmittance(1.0003, mu);
  vec3 sky = skylight(mu, 0.25);

  // cloud shadow: where the ray to the sun pierces the deck
  float shade = 1.0;
  if (mu > -0.06) {
    float reach = -mu + sqrt(mu * mu + CLOUD_R * CLOUD_R - 1.0);
    vec3 Qc = uToCloud * normalize(P + uSun * reach);
    vec3 g = uToCloud * gx * 2.0, g2 = uToCloud * gy * 2.0;
    vec4 c = cloudMap(Qc, g, g2, foot * 2.0);
    shade = 1.0 - 0.78 * smoothstep(0.08, 0.85, c.r) - 0.12 * c.g;
  }
  if (water < 0.5 && mu > -0.05 && mu < 0.38) shade *= terrainShadow(Ps, uToSurface * uSun, mu, max(h, 0.0));
  vec3 E = uSunE * sunT * shade;

  vec3 ground = albedo / PI * (E * max(dot(N, uSun), 0.0) + sky);

  // ocean: Lambertian body colour, Cox-Munk glint and a Fresnel sky reflection
  vec3 sea = vec3(0.0);
  if (water > 0.0) {
    // zoomed in, the two finest noises show their lattice in the glint: ease them off
    float wind = tnoise(Ps * 23.0 + tnoise(Ps * 9.0).rgb * 2.0).b * 0.72 + mix(tnoise(Ps * 97.0).a, 0.5, 0.75 * uClose) * 0.28;
    float ripple = fade * (tnoise(Ps * 640.0).r - 0.5) * (1.0 - uClose);
    float slope2 = 0.003 + 0.00512 * (0.6 + 13.0 * sq(smoothstep(0.22, 0.85, wind)));
    vec3 H = normalize(uSun + V);
    float ch = clamp(dot(H, normalize(P + ripple * 0.05)), 0.05, 1.0);
    float D = exp(-(1.0 - ch * ch) / (ch * ch * slope2)) / (PI * slope2 * ch * ch * ch * ch);
    float F = 0.02 + 0.98 * pow(1.0 - max(dot(H, V), 0.0), 5.0);
    float nv = max(dot(P, V), 0.0);
    float Fv = 0.02 + 0.98 * pow(1.0 - nv, 5.0);
    vec3 glint = E * F * D / (4.0 * max(nv, 0.11)) * smoothstep(-0.03, 0.06, mu);
    sea = albedo / PI * (E * max(mu, 0.0) + sky) * (1.0 - Fv) + sky / PI * Fv * 1.3 + glint;
    vec3 M = normalize(uMoon), Hm = normalize(M + V);
    float cm = clamp(dot(Hm, P), 0.05, 1.0), sm = slope2 + 0.008;
    float Dm = exp(-(1.0 - cm * cm) / (cm * cm * sm)) / (PI * sm * cm * cm * cm * cm);
    float Fm = 0.02 + 0.98 * pow(1.0 - max(dot(Hm, V), 0.0), 5.0);
    float moonglade = 0.22 * Fm * Dm / (4.0 * max(nv, 0.11));
    sea += vec3(0.5, 0.64, 0.9) * moonglade / (1.0 + 28.0 * moonglade)     // capped: grazing angles blow up
         * smoothstep(0.0, 0.2, dot(P, M)) * (1.0 - smoothstep(-0.14, 0.02, mu));
  }
  vec3 col = mix(ground, sea, water);

  float night = 1.0 - smoothstep(-0.14, 0.02, mu);
  vec3 moonDir = normalize(uMoon);
  float relief = clamp(1.0 + 1.1 * (dot(N, moonDir) - dot(P, moonDir)), 0.25, 1.9);
  vec3 moonlit = albedo / (1.0 + 4.0 * albedo);   // compressed, or snow and sand read as grey paint
  col += night * (moonlit * mix(relief, 1.0, water) * vec3(0.145, 0.22, 0.43) + vec3(0.0016, 0.003, 0.007));   // moonlight
  if (night > 0.0) {
    float city = A.a;
    float spark = tnoise(Ps * 1250.0).r;
    float sharp = 1.0 - smoothstep(0.3, 1.3, foot * 1100.0);
    city *= mix(1.0, smoothstep(0.3, 0.85, spark) * 2.4, sharp);
    float tone = tnoise(Ps * 240.0).g;
    vec3 lamp = mix(vec3(1.0, 0.5, 0.17), vec3(1.0, 0.8, 0.52), smoothstep(0.4, 0.62, tone));
    lamp = mix(lamp, vec3(0.82, 0.9, 1.0), smoothstep(0.68, 0.8, tone));
    float glow = textureLod(uAlbedo, Ps, 4.5).a;
    float emit = pow(city, 1.5) * (1.0 - 0.93 * cloudCover) + glow * (0.11 + 0.55 * cloudCover);
    col += night * lamp * emit * uCityGain;
  }
  return col;
}

// ---- everything behind the planet ----
vec3 stars(vec3 d, float px) {
  vec3 a = abs(d);
  vec2 uv;
  float face;
  if (a.x > a.y && a.x > a.z) { uv = d.yz / a.x; face = d.x > 0.0 ? 0.0 : 1.0; }
  else if (a.y > a.z) { uv = d.xz / a.y; face = d.y > 0.0 ? 2.0 : 3.0; }
  else { uv = d.xy / a.z; face = d.z > 0.0 ? 4.0 : 5.0; }
  float squash = 1.0 + dot(uv, uv);   // gnomonic stretch toward face corners
  float galactic = exp(-sq(dot(d, uGalaxy) / 0.2));
  vec3 col = vec3(0.0);
  for (int layer = 0; layer < 2; layer++) {
    float n = layer == 0 ? 46.0 : 190.0;
    vec2 g = uv * n, cell = floor(g);
    vec3 h = hash33(vec3(cell, face * 7.0 + float(layer) * 31.0 + 0.5));
    if (h.x > (layer == 0 ? 0.3 : 0.34 + 0.55 * galactic)) continue;
    vec2 pos = cell + 0.15 + 0.7 * hash22(cell + face * 57.0 + float(layer) * 13.0);
    float r = length(g - pos) / n / sqrt(squash) / px;
    float mag = layer == 0 ? 0.05 + 3.2 * pow(h.y, 7.0) : 0.012 + 0.4 * pow(h.y, 5.0);
    vec3 tint = h.z < 0.2 ? vec3(1.0, 0.72, 0.48) : h.z > 0.7 ? vec3(0.64, 0.77, 1.0) : vec3(1.0, 0.97, 0.95);
    col += tint * mag * exp(-r * r * (mag > 1.0 ? 0.7 : 1.5));
  }
  return col;
}
vec3 background(vec3 rd, float px) {
  vec3 col = (stars(rd, px) + texture(uMilky, rd).rgb) * uStarGain;
  // Solar corona and zodiacal light (stretched along the ecliptic): the first hint of sunrise.
  vec3 off = rd - uSun;
  float spread = 0.3 * dot(off, off) + 1.7 * off.y * off.y;
  col += vec3(1.0, 0.72, 0.42) * (0.0004 / (spread + 0.003) + 0.2 * exp(-length(off) * 26.0));
  // the moon, lit by the same sun (Lommel-Seeliger scattering)
  vec3 oc = uCam - uMoon;
  float b = dot(oc, rd);
  if (b < 0.0) {
    vec3 q = oc - rd * b;
    float d = length(q);
    float cover = clamp((MOON_R - d) / (-b * px) + 0.5, 0.0, 1.0);
    if (cover > 0.0) {
      vec3 n = normalize(q - rd * sqrt(max(MOON_R * MOON_R - d * d, 0.0)));
      vec4 m = texture(uMoonMap, n);
      vec3 nm = normalize(m.rgb * 2.0 - 1.0);
      float mu0 = max(dot(nm, uSun), 0.0) * smoothstep(-0.03, 0.12, dot(n, uSun));
      float mu = max(dot(nm, -rd), 0.04);
      vec3 moon = vec3(1.0, 0.96, 0.9) * m.a * uSunE * mu0 / (mu0 + mu) * 0.9 + vec3(0.0006, 0.0008, 0.0014);
      col = mix(col, moon, cover);
    }
  }
  float sa = length(rd - uSun);
  if (sa < SUN_R + px) {
    float disc = clamp((SUN_R - sa) / px + 0.5, 0.0, 1.0);
    col += disc * vec3(1.0, 0.95, 0.88) * 220.0 * (0.45 + 0.55 * sqrt(max(1.0 - sq(sa / SUN_R), 0.0)));
  }
  return col;
}

// ---- emission in the upper atmosphere ----
vec3 aurora(vec3 ro, vec3 rd, float tMax) {
  const float r0 = 1.016, r1 = 1.09;
  float b = dot(ro, rd);
  float q2 = dot(ro, ro) - b * b;
  if (q2 > r1 * r1) return vec3(0.0);
  float h = sqrt(r1 * r1 - q2);
  float t0 = max(-b - h, 0.0), t1 = min(-b + h, tMax);
  vec3 cap = ro - uMagnetic * 0.93;               // bounding sphere of the auroral oval
  float cb = dot(cap, rd), cd = cb * cb - dot(cap, cap) + 0.57 * 0.57;
  if (cd <= 0.0) return vec3(0.0);
  t0 = max(t0, -cb - sqrt(cd));
  t1 = min(t1, -cb + sqrt(cd));
  if (t1 <= t0) return vec3(0.0);
  vec3 e1 = normalize(cross(uMagnetic, vec3(0.0, 0.0, 1.0))), e2 = cross(uMagnetic, e1);
  float ds = (t1 - t0) / 48.0;
  float jitter = hash12(gl_FragCoord.xy);
  vec3 acc = vec3(0.0);
  for (int i = 0; i < 48; i++) {
    vec3 p = ro + rd * (t0 + (float(i) + jitter) * ds);
    float r = length(p);
    if (r < r0 || r > r1) continue;
    vec3 n = p / r;
    float c = dot(n, uMagnetic);
    if (c < 0.86 || c > 0.978) continue;
    float colat = acos(c);
    vec2 lon = normalize(vec2(dot(n, e1), dot(n, e2)));
    float wave = tnoise(vec3(lon * 3.5, uTime * 0.07)).r - 0.5;
    float fold = tnoise(vec3(lon * 11.0, uTime * 0.22 + 9.0)).g - 0.5;
    float curl = tnoise(vec3(lon * 29.0, uTime * 0.45 + 3.0)).r - 0.5;
    float centre = 0.36 + 0.15 * wave + 0.06 * fold + 0.018 * curl;
    float curtain = exp(-sq((colat - centre) / 0.0065)) + 0.6 * exp(-sq((colat - centre - 0.04 - 0.09 * fold) / 0.01))
                  + 0.09 * exp(-sq((colat - centre - 0.02) / 0.05));
    float ray = tnoise(vec3(lon * 62.0, uTime * 0.55)).b;
    float rays = 0.28 + 1.5 * ray * ray * ray + 0.45 * tnoise(vec3(lon * 140.0, uTime * 0.9)).a;
    float alt = (r - r0) / (r1 - r0);
    vec3 emit = vec3(0.1, 1.0, 0.4) * smoothstep(0.0, 0.05, alt) * exp(-alt * (6.5 - 4.5 * ray))   // oxygen, 557.7 nm
              + vec3(0.8, 0.08, 0.42) * smoothstep(0.18, 0.55, alt) * (1.0 - alt) * 0.34 * (0.4 + ray);  // 630 nm
    float surge = 0.08 + 1.8 * smoothstep(0.3, 0.72, tnoise(vec3(lon * 4.0, uTime * 0.11 + 4.0)).a);
    acc += emit * curtain * rays * surge * (1.0 - smoothstep(-0.2, 0.08, dot(n, uSun)));
  }
  return acc * ds * uAuroraGain;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec3 rd = camRay(ndc);
  float px = 2.0 * uTan / uRes.y;
  float tca = -dot(uCam, rd);                 // distance to closest approach
  vec3 qv = uCam + rd * tca;
  float q2 = dot(qv, qv);
  float cover = tca > 0.0 ? clamp((1.0 - sqrt(q2)) / (tca * px) + 0.5, 0.0, 1.0) : 0.0;
  float tHit = tca - sqrt(max(1.0 - q2, 0.0));

  // Atmosphere in two halves about the closest approach, so limb pixels can blend without a third march.
  vec3 L1 = vec3(0.0), T1 = vec3(1.0), L2 = vec3(0.0), T2 = vec3(1.0);
  if (q2 < R_TOP * R_TOP) {
    float half_ = sqrt(R_TOP * R_TOP - q2);
    float a0 = max(tca - half_, 0.0), a1 = tca + half_;
    if (a1 > 0.0) {
      if (cover >= 1.0) march(uCam, rd, a0, max(tHit, a0), 26, 1.0, L1, T1);
      else {
        float mid = clamp(tca, a0, a1);
        march(uCam, rd, a0, mid, 22, 1.0, L1, T1);
        march(uCam, rd, mid, a1, 22, -1.0, L2, T2);
      }
    }
  }

  // cloud deck: a shell just above the ground
  float deckAlpha = 0.0;
  vec3 deck = vec3(0.0);
  if (tca > 0.0 && q2 < CLOUD_R * CLOUD_R) {
    vec3 Qw = normalize(uCam + rd * (tca - sqrt(CLOUD_R * CLOUD_R - q2)));
    float slant = max(dot(Qw, -rd), 0.07);
    float foot = (tca - 0.5) * px / slant;
    vec3 gx = uToCloud * (camRay(ndc + vec2(2.0 / uRes.x, 0.0)) - rd) * tca / sqrt(slant);
    vec3 gy = uToCloud * (camRay(ndc + vec2(0.0, 2.0 / uRes.y)) - rd) * tca / sqrt(slant);
    vec3 Qc = uToCloud * Qw;
    vec4 c = cloudMap(Qc, gx, gy, foot);
    deckAlpha = cloudAlpha(c, Qc, foot);
    if (deckAlpha > 0.003) deck = shadeCloud(Qw, Qc, -rd, c, gx, gy, foot);
    // a shell this thin fades out as the ray only grazes it
    deckAlpha *= smoothstep(0.0, 0.0016, CLOUD_R - sqrt(q2));
  }

  vec3 col = vec3(0.0);
  if (cover > 0.0) {
    vec3 P = normalize(uCam + rd * tHit);
    // ray differentials on the tangent plane, for anisotropic filtering
    vec3 rdx = camRay(ndc + vec2(2.0 / uRes.x, 0.0)), rdy = camRay(ndc + vec2(0.0, 2.0 / uRes.y));
    float tn = dot(P - uCam, P);
    vec3 gx = uCam + rdx * (tn / min(dot(rdx, P), -0.04)) - P;
    vec3 gy = uCam + rdy * (tn / min(dot(rdy, P), -0.04)) - P;
    float foot = tHit * px / max(dot(P, -rd), 0.15);
    vec3 ground = shadeGround(P, -rd, gx, gy, foot, deckAlpha);
    col = mix(ground, deck, deckAlpha) * T1 + L1;
  }
  if (cover < 1.0) {
    vec3 back = background(rd, px);
    float limbAlpha = cover > 0.0 ? 0.0 : deckAlpha;
    back = mix(back * T1 * T2, deck * T1, limbAlpha);
    col = mix(back + L1 + T1 * L2, col, cover);
  }

  // airglow: a thin shell of excited oxygen high up, only visible edge-on, and a moonlit haze below it
  float airglow = 2.0 * (sqrt(max(sq(1.050) - q2, 0.0)) - sqrt(max(sq(1.047) - q2, 0.0)));
  float haze = 2.0 * (sqrt(max(sq(1.016) - q2, 0.0)) - sqrt(max(1.0 - q2, 0.0)));
  if (cover >= 1.0) airglow *= 0.5;
  if (tca > 0.0 && q2 < sq(1.05)) {
    float night = 1.0 - smoothstep(-0.3, 0.12, dot(normalize(qv), uSun));
    col += (vec3(0.2, 1.0, 0.42) * airglow * 0.19 + vec3(0.1, 0.24, 0.6) * haze * 0.05 * (1.0 - cover)) * night;
  }
  col += aurora(uCam, rd, cover > 0.5 ? tHit : 1e9) * (1.0 - 0.3 * deckAlpha);
  o = vec4(col, 1.0);
}`;

  // ------------------------------------------------------------------ lens flare (screen space)
  const FLARE_FS = `in vec2 vUv;
out vec4 o;
uniform vec2 uSunAt;   // sun on screen, in half-heights from the centre
uniform vec2 uRes;
uniform vec3 uTint;    // sun colour as seen through the atmosphere, times intensity
uniform float uBurst;
#include <common>
#include <noise>
// Reach of each of the fourteen diffraction spikes, anticlockwise from just below screen right.
const float SPIKE[14] = float[14](0.3, 1.0, 0.15, 0.25, 0.92, 0.35, 0.12, 0.28, 0.66, 0.8, 0.2, 0.86, 0.32, 0.74);
float sq(float x) { return x * x; }
// A lens ghost: soft disc with a bright rim, slightly different size per colour (chromatic aberration).
vec3 ghost(vec2 p, vec2 c, float r, vec3 tint, float rim) {
  vec2 d = p - c;
  float a = atan(d.y, d.x);
  float hex = cos(PI / 7.0) / cos(mod(a + 0.4, TAU / 7.0) - PI / 7.0);   // seven-blade aperture
  float l = length(d) / mix(1.0, hex, 0.7);
  vec3 radius = r * vec3(1.035, 1.0, 0.962);
  vec3 disc = smoothstep(radius, radius * 0.86, vec3(l));
  return tint * disc * (1.0 - rim + rim * smoothstep(radius * 0.45, radius * 0.95, vec3(l)));
}
void main() {
  float aspect = uRes.x / uRes.y;
  vec2 p = (vUv * 2.0 - 1.0) * vec2(aspect, 1.0);
  vec2 d = p - uSunAt;
  float r = length(d), a = atan(d.y, d.x);
  // glare around the disc
  vec3 col = vec3(1.0, 0.86, 0.72) * (1.6 * exp(-r * 34.0) + 0.16 * exp(-r * 7.0) + 0.0045 / (0.03 + r * r));
  // Diffraction spikes from a seven-blade aperture (fourteen of them), plus fine irregular rays.
  // Real blades are never alike: six spikes are long, each with its own reach, the rest short and soft.
  int k = int(mod(floor((a * 7.0 + 0.55) / PI + 0.5), 14.0));
  float reach = SPIKE[k];
  float phase = a * 7.0 + 0.55 + 0.3 * (hash11(float(k) + 0.5) - 0.5);
  float spike = pow(abs(cos(phase)), mix(70.0, 320.0, reach));
  float inFrame = 1.0 - smoothstep(0.95, 1.25, max(abs(uSunAt.x) / aspect, abs(uSunAt.y)));
  float fall = reach * exp(-r * mix(11.0, 2.4, reach)) + 0.07 * smoothstep(0.6, 1.0, reach) * exp(-r * 0.9) * inFrame;
  col += vec3(1.0, 0.82, 0.6) * spike * fall * smoothstep(0.015, 0.09, r);
  float fur = vnoise(vec2(a * 52.0, 3.0)) * vnoise(vec2(a * 131.0 + 9.0, 7.0));
  col += vec3(1.0, 0.75, 0.5) * fur * fur * exp(-r * 6.5) * 1.3;
  // anamorphic streak
  col += vec3(0.28, 0.5, 1.0) * (exp(-abs(d.y) * 260.0) * 0.7 + exp(-abs(d.y) * 40.0) * 0.06) * exp(-abs(d.x) * 1.25) * uBurst;
  // ghosts along the line through the frame centre
  vec3 g = ghost(p, uSunAt * -0.32, 0.055, vec3(0.20, 0.45, 0.9), 0.7) * 0.085
         + ghost(p, uSunAt * -0.62, 0.135, vec3(0.16, 0.55, 0.45), 0.85) * 0.05
         + ghost(p, uSunAt * -1.1, 0.04, vec3(0.9, 0.6, 0.25), 0.2) * 0.10
         + ghost(p, uSunAt * -1.55, 0.21, vec3(0.45, 0.3, 0.75), 0.9) * 0.035
         + ghost(p, uSunAt * 0.42, 0.028, vec3(0.5, 0.8, 1.0), 0.3) * 0.12
         + ghost(p, uSunAt * 0.2, 0.011, vec3(1.0, 0.75, 0.5), 0.0) * 0.2;
  col += g * uBurst;
  // faint spectral halo
  float ring = length(p - uSunAt * 0.12) - 0.74;
  vec3 spectrum = vec3(exp(-sq((ring - 0.018) / 0.016)), exp(-sq(ring / 0.016)), exp(-sq((ring + 0.018) / 0.016)));
  col += spectrum * 0.035 * smoothstep(1.7, 0.2, r) * uBurst;
  o = vec4(col * uTint, 1.0);
}`;

  const PREVIEW_FS = `precision highp samplerCube;
in vec2 vUv;
out vec4 o;
uniform samplerCube uMap;
uniform int uWhat;
#include <common>
void main() {
  float lon = (vUv.x - 0.5) * TAU, lat = (vUv.y - 0.5) * PI;
  vec4 t = textureLod(uMap, vec3(cos(lat) * sin(lon), sin(lat), cos(lat) * cos(lon)), 1.5);
  vec3 c;
  if (uWhat == 0) {
    float e = t.a * 2.0 - 1.0, h = e * abs(e);
    c = h < 0.0 ? mix(vec3(0.05, 0.25, 0.5), vec3(0.01, 0.03, 0.1), clamp(-h * 6.0, 0.0, 1.0))
                : mix(mix(vec3(0.1, 0.35, 0.12), vec3(0.6, 0.45, 0.25), clamp(h * 4.0, 0.0, 1.0)), vec3(1.0), clamp(h * 2.0 - 0.6, 0.0, 1.0));
  } else if (uWhat == 1) c = vec3(1.0, 0.65, 0.3) * pow(t.a, 0.7) * 2.5 + 0.03;
  else c = vec3(t.r * 0.9 + t.g * 0.3, t.r * 0.9 + t.g * 0.55, t.r * 0.9 + t.g * 0.8);
  o = vec4(c, 1.0);
}`;

  // ------------------------------------------------------------------ camera choreography (pure JS)
  // Monotone cubic Hermite spline through [x, y] keys (Fritsch-Carlson), so nothing overshoots.
  function spline(keys) {
    const n = keys.length;
    const slope = keys.slice(1).map((k, i) => (k[1] - keys[i][1]) / (k[0] - keys[i][0]));
    const m = keys.map((_, i) => {
      if (i === 0) return slope[0];
      if (i === n - 1) return slope[n - 2];
      return slope[i - 1] * slope[i] <= 0 ? 0 : (2 * slope[i - 1] * slope[i]) / (slope[i - 1] + slope[i]);
    });
    const at = (x) => {
      if (x <= keys[0][0]) return keys[0][1] + (x - keys[0][0]) * m[0];
      if (x >= keys[n - 1][0]) return keys[n - 1][1] + (x - keys[n - 1][0]) * m[n - 1];
      let i = 0;
      while (x > keys[i + 1][0]) i++;
      const h = keys[i + 1][0] - keys[i][0], s = (x - keys[i][0]) / h, s2 = s * s, s3 = s2 * s;
      return (2 * s3 - 3 * s2 + 1) * keys[i][1] + (s3 - 2 * s2 + s) * h * m[i]
        + (-2 * s3 + 3 * s2) * keys[i + 1][1] + (s3 - s2) * h * m[i + 1];
    };
    at.endSlope = m[n - 1];
    return at;
  }

  // Orbit angle in degrees against local time: 0 is local midnight, 180 has the sun behind the camera.
  const orbitKeys = spline([[0, 9], [3, 13], [6, 19.4], [7.4, 22.62], [8, 23.45], [9, 30], [10, 49], [11, 71], [12, 93], [13, 113], [14, 129], [16, 144]]);
  function orbitAngle(t) {
    if (t <= 16) return orbitKeys(t);
    // keep circling forever, easing from the reveal's speed to a slow drift
    const d = t - 16, cruise = 4;
    return orbitKeys(16) + cruise * d + (orbitKeys.endSlope - cruise) * 3 * (1 - Math.exp(-d / 3));
  }

  // Distance and on-screen position of the planet, periodic in orbit angle, so every sunrise matches.
  const SHOT = [
    // angle, distance, centre x, centre y (NDC)
    [0, 2.4, -0.3, -0.46], [18, 2.55, -0.27, -0.42], [30, 2.55, -0.23, -0.36], [55, 2.82, -0.08, -0.16],
    [90, 3.02, 0.05, -0.04], [124, 3.15, 0.09, -0.02], [190, 3.4, 0.04, 0.0], [270, 3.2, -0.02, -0.1], [325, 2.6, -0.22, -0.34],
  ];
  const wrapped = [...SHOT.slice(-2).map((k) => [k[0] - 360, ...k.slice(1)]), ...SHOT, ...SHOT.slice(0, 2).map((k) => [k[0] + 360, ...k.slice(1)])];
  const shotTracks = [1, 2, 3].map((i) => spline(wrapped.map((k) => [k[0], k[i]])));
  const shotAt = (angle) => { const a = ((angle % 360) + 360) % 360; return shotTracks.map((s) => s(a)); };

  const rotate = (v, k, a) => {
    const c = Math.cos(a), s = Math.sin(a), d = v3.dot(k, v) * (1 - c), x = v3.cross(k, v);
    return [v[0] * c + x[0] * s + k[0] * d, v[1] * c + x[1] * s + k[1] * d, v[2] * c + x[2] * s + k[2] * d];
  };
  const rotationMatrix = (k, a) => new Float32Array([[1, 0, 0], [0, 1, 0], [0, 0, 1]].flatMap((e) => rotate(e, k, a)));
  const combine = (a, x, b, y, c, z) => [a[0] * x + b[0] * y + c[0] * z, a[1] * x + b[1] * y + c[1] * z, a[2] * x + b[2] * y + c[2] * z];
  const NO_USER = { q: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], zoom: 1 };
  const ROLL = 37 * DEG;   // screen angle at which the sun rises over the limb

  // The show opens in low orbit and rises until just before sunrise: 1 at t = 0, 0 from t = 7.6 s.
  const lowOrbit = (t) => 1 - smoothstep(0, 7.6, t);

  // The camera rig at time t: it orbits in a plane containing the sun. `user` rotates it about the planet.
  // pick() leaves `low` at 0, so the art-directed geography does not depend on the opening move.
  function rig(t, user = NO_USER, low = 0) {
    const angle = orbitAngle(t);
    const [dist, cx, cy] = shotAt(angle);
    const a = angle * DEG;
    let fwd = [Math.cos(a), 0, -Math.sin(a)];
    const toSun = [Math.sin(a), 0, Math.cos(a)], pole = [0, 1, 0];
    let right = combine(toSun, Math.cos(ROLL), pole, -Math.sin(ROLL), toSun, 0);
    let up = combine(toSun, Math.sin(ROLL), pole, Math.cos(ROLL), toSun, 0);
    [right, up, fwd] = user.q.map((c) => combine(right, c[0], up, c[1], fwd, c[2]));
    const zoomed = Math.max(1.13, dist * user.zoom);
    const centred = clamp(zoomed / dist * 2 - 1);        // zooming in re-centres the planet
    const d = Math.max(1.13, zoomed * (1 - 0.36 * low));
    return { pos: v3.scale(fwd, -d), right, up, fwd, dist: d, shift: [cx * centred - 0.05 * low, cy * centred - 1.3 * low] };
  }

  const rayThrough = (c, x, y, aspect, tan) =>
    v3.norm(combine(c.fwd, 1, c.right, (x - c.shift[0]) * aspect * tan, c.up, (y - c.shift[1]) * tan));

  // Surface direction seen at screen point (x, y) at time t, in the rotating frame spinning at `rate`.
  function pick(t, x, y, rate = SPIN) {
    const c = rig(t);
    const rd = rayThrough(c, x, y, 16 / 9, TAN_FOV);
    const b = v3.dot(c.pos, rd), disc = b * b - (v3.dot(c.pos, c.pos) - 1);
    return rotate(v3.norm(v3.add(c.pos, v3.scale(rd, -b - Math.sqrt(Math.max(disc, 0))))), AXIS, -rate * t);
  }

  // Transmittance of a ray from the camera to space: the same optical depth the shaders integrate.
  function rayToSpace(o, d) {
    const b = v3.dot(o, d), q2 = v3.dot(o, o) - b * b;
    if (b < 0 && q2 < 1) return [0, 0, 0];
    if (b >= 0 || q2 >= ATMO.top * ATMO.top) return [1, 1, 1];
    const half = Math.sqrt(ATMO.top * ATMO.top - q2);
    const ds = (2 * half) / 48, depth = [0, 0, 0];
    for (let i = 0; i < 48; i++) {
      const s = -half + (i + 0.5) * ds;
      const h = Math.max(Math.sqrt(q2 + s * s) - 1, 0);
      const r = Math.exp(-h / ATMO.hR), m = Math.exp(-h / ATMO.hM), oz = Math.max(0, 1 - Math.abs(h - ATMO.ozone[0]) / ATMO.ozone[1]);
      for (let k = 0; k < 3; k++) depth[k] += (ATMO.betaR[k] * r + ATMO.betaMe * m + ATMO.betaO[k] * oz) * ds;
    }
    return depth.map((x) => Math.exp(-x));
  }

  // How the sun looks from the camera: colour and visible fraction of the disc, height above the limb.
  function sunSeen(cam) {
    const e1 = [0, 1, 0], e2 = v3.cross(SUN, e1);
    let color = [0, 0, 0];
    for (let i = 0; i < 24; i++) {
      const r = SUN_RADIUS * Math.sqrt((i + 0.5) / 24), a = i * 2.39996;
      color = v3.add(color, rayToSpace(cam.pos, v3.norm(combine(SUN, 1, e1, r * Math.cos(a), e2, r * Math.sin(a)))));
    }
    const d = v3.len(cam.pos);
    const elevation = (Math.acos(clamp(-v3.dot(SUN, cam.pos) / d, -1, 1)) - Math.asin(1 / d)) / DEG;
    return { color: v3.scale(color, 1 / 24), elevation };
  }

  // Exposure, bloom and flare follow the geometry, so dragging the camera behaves like a real lens.
  function look(sun) {
    const e = sun.elevation;
    const night = 1 - smoothstep(-10, -0.6, e), day = smoothstep(1.5, 45, e);
    const burst = Math.exp(-(((e - 0.02) / 1.0) ** 2));       // the diamond-ring moment as the disc clears
    // stop down for the sunrise, open up again as the sun leaves the frame, then settle for full daylight
    const twilight = lerp(lerp(1.02, 2.0, night), 1.45, smoothstep(4, 14, e));
    const full = smoothstep(30, 70, e);
    return {
      exposure: lerp(twilight, 1.25, full),
      // less bloom in full daylight, or the veil off a bright disc flattens the land and clouds
      bloom: lerp(0.62, 0.3, full) + 0.55 * burst,
      flare: 0.34 + 1.15 * burst,
      burst, day,
    };
  }

  // ------------------------------------------------------------------ GPU resources
  function cubeMaps(G, size, formats) {
    const gl = G.gl;
    const aniso = gl.getExtension('EXT_texture_filter_anisotropic');
    const textures = formats.map((format) => {
      const tex = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_CUBE_MAP, tex);
      gl.texStorage2D(gl.TEXTURE_CUBE_MAP, Math.floor(Math.log2(size)) + 1, format, size, size);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (aniso) gl.texParameterf(gl.TEXTURE_CUBE_MAP, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      return { tex };
    });
    const faces = [0, 1, 2, 3, 4, 5].map((face) => {
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      textures.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, t.tex, 0));
      gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
      return { fbo, w: size, h: size };
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return {
      textures,
      bake(prog, uniforms = {}) {
        faces.forEach((dst, face) => G.quad(prog, { ...uniforms, uFace: face, uSize: size }, dst));
        for (const t of textures) {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_CUBE_MAP, t.tex);
          gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
        }
      },
      dispose() {
        faces.forEach((f) => gl.deleteFramebuffer(f.fbo));
        textures.forEach((t) => gl.deleteTexture(t.tex));
      },
    };
  }

  // A mipmapped 2D render target (the engine's targets have a single level).
  function mipTarget(G, size) {
    const gl = G.gl;
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, Math.floor(Math.log2(size)) + 1, gl.RGBA8, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return {
      tex, fbo, w: size, h: size,
      mip() { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex); gl.generateMipmap(gl.TEXTURE_2D); },
      dispose() { gl.deleteFramebuffer(fbo); gl.deleteTexture(tex); },
    };
  }

  function noiseVolume(G, rng) {
    const gl = G.gl, n = 64;
    const data = new Uint8Array(n * n * n * 4);
    for (let i = 0; i < data.length; i++) data[i] = (rng() * 256) | 0;
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, n, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.REPEAT], [gl.TEXTURE_WRAP_T, gl.REPEAT], [gl.TEXTURE_WRAP_R, gl.REPEAT]]) gl.texParameteri(gl.TEXTURE_3D, k, v);
    return { tex, dispose: () => gl.deleteTexture(tex) };
  }

  // ------------------------------------------------------------------ art direction
  // Positions are chosen as "what should be at this screen point at this time" and back-projected.
  function geography(rng) {
    const random = () => {
      const z = rng() * 2 - 1, a = rng() * Math.PI * 2, s = Math.sqrt(1 - z * z);
      return [s * Math.cos(a), z, s * Math.sin(a)];
    };
    const land = [
      [pick(3, 0.02, 0.1), 0.34],      // the night-side continent with the city belt
      [pick(3, 0.42, -0.2), 0.15],
      [pick(4, -0.55, 0.45), 0.24],
      [pick(13.5, -0.12, 0.26), 0.46],  // day-side supercontinent
      [pick(13.5, -0.28, -0.3), 0.24],
      [pick(12, 0.5, 0.35), 0.18],
    ];
    while (land.length < 12) land.push([random(), 0.16 + 0.3 * rng()]);

    // where the sun glint will appear: the mirror direction halfway between camera and sun
    const glintAt = (t) => rotate(v3.norm(v3.add(v3.norm(rig(t).pos), SUN)), AXIS, -SPIN * t);
    const sea = [[glintAt(12.5), 0.3], [pick(13, 0.34, -0.3), 0.22], [glintAt(15), 0.2], [pick(8.6, 0.24, 0.26), 0.14]];

    const metro = [[pick(3, 0.04, 0.06), 0.13], [pick(2.5, 0.2, 0.3), 0.09], [pick(4.5, -0.16, 0.18), 0.1], [pick(12, -0.45, 0.2), 0.12]];

    // hero storms: centre in the cloud frame, angular radius, kind, rotation rate (rad/s)
    const storms = [
      { at: pick(13, 0.3, -0.34, CLOUD_SPIN), radius: 0.17, kind: 0.45, rate: 0.085 },  // southern tropical storm
      { at: pick(13.5, -0.22, 0.6, CLOUD_SPIN), radius: 0.34, kind: 1, rate: 0.022 },
      { at: pick(3.5, -0.3, 0.32, CLOUD_SPIN), radius: 0.23, kind: 0.45, rate: 0.07 },   // night storm (lightning)
      { at: pick(14, 0.16, -0.03, CLOUD_SPIN), radius: 0.22, kind: 0, rate: 0.075 },    // the hurricane, clear of the glint
    ];
    for (const s of storms) {
      s.spin = v3.dot(s.at, AXIS) >= 0 ? 1 : -1;
      s.east = v3.norm(v3.cross(AXIS, s.at));
    }
    const cyclones = storms.map((s) => [s.at, s.radius * 1.15]);
    while (cyclones.length < 12) {
      const p = random();
      const lat = Math.asin(clamp(v3.dot(p, AXIS), -1, 1));
      if (Math.abs(lat) > 0.55 && Math.abs(lat) < 1.3) cyclones.push([p, 0.14 + 0.2 * rng()]);
    }
    const clear = [[glintAt(12), 0.2], [rotate(metro[0][0], AXIS, 0), 0.17], [pick(13.5, -0.1, 0.18, CLOUD_SPIN), 0.2]];
    const flat = (list) => list.flatMap(([p, r]) => [p[0], p[1], p[2], r]);
    return { land: flat(land), sea: flat(sea), metro: flat(metro), storms, cyclones: flat(cyclones), clear: flat(clear) };
  }

  EM.scene({
    id: 'worlds',
    title: 'Worlds',
    tagline: 'A planet grown from noise, lit by real atmospheric optics.',
    math: 'L = \\int T\\,\\sigma_s\\,p(\\theta)\\,E_{\\mathrm{sun}}\\,dx, \\quad \\beta_R \\propto \\lambda^{-4}',
    facts: [
      'Rayleigh (∝ λ^-4), Mie and ozone, ray-marched per pixel',
      'Transmittance, multi-scatter and sky tables built at load',
      'Terrain and clouds baked on the GPU into 1536² cube maps',
      'Ocean glint from Cox–Munk wave-slope statistics',
      'Cyclones turn anticlockwise north, clockwise south',
      'No image files: every texture is computed at load',
    ],
    controls: 'drag to orbit · wheel to zoom',
    post: { bloom: 0.62, exposure: 1.1, vignette: 0.22, grain: 0.022, aberration: 0.0009, tonemap: 'aces' },
    // for tools/test-worlds.mjs: the choreography as pure functions, no GPU needed
    probe(t) {
      const cam = rig(t, NO_USER, lowOrbit(t)), sun = sunSeen(cam);
      return { cam, angle: orbitAngle(t), sun, look: look(sun) };
    },
    layout: (rng) => ({ ...geography(rng), axis: AXIS }),

    create(G, env) {
      const prog = (src, name) => G.program(src, { name: `worlds-${name}` });
      const planet = prog(PLANET_FS, 'planet');
      const flare = prog(FLARE_FS, 'flare');
      const geo = geography(env.rng(7));

      // atmosphere tables
      const transmittance = G.target(256, 64, { format: 'rgba16f' });
      const multi = G.target(32, 32, { format: 'rgba16f' });
      const sky = G.target(64, 2, { format: 'rgba16f' });
      G.quad(prog(TRANSMITTANCE_FS, 'transmittance'), {}, transmittance);
      G.quad(prog(MULTISCATTER_FS, 'multiscatter'), { uTransmittance: transmittance }, multi);
      G.quad(prog(SKY_FS, 'sky'), { uTransmittance: transmittance, uMulti: multi }, sky);

      // the planet
      const gl = G.gl;
      const heightMap = cubeMaps(G, FACE, [gl.R16F]);
      heightMap.bake(prog(HEIGHT_FS, 'height'), { uLand: geo.land, uSea: geo.sea });
      const surface = cubeMaps(G, FACE, [gl.RGBA8, gl.RGBA8]);
      surface.bake(prog(SURFACE_FS, 'surface'), { uHeight: heightMap.textures[0], uAxis: AXIS, uMetro: geo.metro });
      heightMap.dispose();
      const clouds = cubeMaps(G, FACE, [gl.RGBA8]);
      clouds.bake(prog(CLOUD_FS, 'clouds'), { uAxis: AXIS, uCyclone: geo.cyclones, uClear: geo.clear });
      const storms = mipTarget(G, 1536);
      G.quad(prog(STORM_FS, 'storms'), { uSpin: geo.storms.map((s) => s.spin), uKind: geo.storms.map((s) => s.kind) }, storms);
      storms.mip();
      const moonMap = cubeMaps(G, 256, [gl.RGBA8]);
      moonMap.bake(prog(MOON_FS, 'moon'));

      // galaxy: a band crossing the upper right of the opening shot
      const opening = rig(1);
      const g1 = rayThrough(opening, 0.95, 0.1, 16 / 9, TAN_FOV), g2 = rayThrough(opening, 0.0, 1.0, 16 / 9, TAN_FOV);
      const galaxy = v3.norm(v3.cross(g1, g2));
      const milky = cubeMaps(G, 512, [gl.RGBA16F]);
      milky.bake(prog(MILKY_FS, 'milkyway'), { uPole: galaxy, uCore: g1 });

      const noise = noiseVolume(G, env.rng(3));

      // the moon hangs in the upper left of the closing shot; the auroral oval rides the opening limb
      const closing = rig(15);
      const moonPos = v3.add(closing.pos, v3.scale(rayThrough(closing, -0.72, 0.62, 16 / 9, TAN_FOV), 13));
      const early = rig(3);
      const magnetic = v3.norm(combine(early.up, 0.97, early.right, -0.16, early.fwd, -0.25));

      const preview = [0, 1, 2].map((what) => {
        const t = G.target(512, 256, { format: 'rgba8' });
        const src = what === 0 ? surface.textures[1] : what === 1 ? surface.textures[0] : clouds.textures[0];
        G.quad(prog(PREVIEW_FS, 'preview'), { uMap: src, uWhat: what }, t);
        return t;
      });

      const user = { q: NO_USER.q, zoom: 1, target: 1, vx: 0, vy: 0 };
      let view = null;

      // Rotate the rig about its own up and right axes (screen-relative dragging).
      function orbitBy(dx, dy) {
        const mul = (q, m) => m.map((c) => combine(q[0], c[0], q[1], c[1], q[2], c[2]));
        const a = dx * 3.2, b = -dy * 2.4;
        let q = mul(user.q, [[Math.cos(a), 0, -Math.sin(a)], [0, 1, 0], [Math.sin(a), 0, Math.cos(a)]]);
        q = mul(q, [[1, 0, 0], [0, Math.cos(b), Math.sin(b)], [0, -Math.sin(b), Math.cos(b)]]);
        const x = v3.norm(q[0]), y = v3.norm(v3.sub(q[1], v3.scale(x, v3.dot(x, q[1]))));
        user.q = [x, y, v3.cross(x, y)];
      }

      return {
        reset() {
          Object.assign(user, { q: NO_USER.q, zoom: 1, target: 1, vx: 0, vy: 0 });
        },
        update(ctx) {
          const inp = ctx.input;
          if (inp.down) {
            user.vx = user.vx * 0.5 + inp.dx * 0.5;
            user.vy = user.vy * 0.5 + inp.dy * 0.5;
            if (inp.dx || inp.dy) orbitBy(inp.dx, inp.dy);
          } else if (Math.abs(user.vx) + Math.abs(user.vy) > 1e-6) {
            orbitBy(user.vx, user.vy);
            user.vx *= 0.95;
            user.vy *= 0.95;
          }
          // closer than 0.6 the baked ground goes soft
          if (inp.wheel) user.target = clamp(user.target * Math.exp(inp.wheel * 0.09), 0.6, 2.6);
          user.zoom += (user.target - user.zoom) * 0.12;
        },
        render(dst, ctx) {
          const cam = rig(ctx.t, user, lowOrbit(ctx.t));
          const sun = sunSeen(cam);
          const l = look(sun);
          view = { cam, sun, l };
          const aspect = dst.w / dst.h;
          const tan = TAN_FOV * Math.max(1, 1.45 / aspect);   // keep the globe in frame on narrow screens
          const a = ctx.audio;
          G.quad(planet, {
            uTransmittance: transmittance, uMulti: multi, uSky: sky, uStorms: storms,
            uAlbedo: surface.textures[0], uRelief: surface.textures[1], uClouds: clouds.textures[0],
            uMoonMap: moonMap.textures[0], uMilky: milky.textures[0], uNoise: noise,
            uCam: cam.pos, uRight: cam.right, uUp: cam.up, uFwd: cam.fwd, uSun: SUN,
            uMoon: moonPos, uMagnetic: magnetic, uGalaxy: galaxy, uShift: cam.shift, uRes: [dst.w, dst.h], uTan: tan,
            uTime: ctx.t, uSunE: 5.6, uStarGain: lerp(1.0, 0.3, l.day),
            uClose: smoothstep(1.0, 0.7, user.zoom),
            uCityGain: 3.1 * (1 + 0.12 * a.kick), uAuroraGain: 12 * (1 + 0.35 * a.energy) * (1 - 0.93 * l.day),
            uToSurface: rotationMatrix(AXIS, -SPIN * ctx.t), uToCloud: rotationMatrix(AXIS, -CLOUD_SPIN * ctx.t),
            uStormC: geo.storms.flatMap((s) => [...s.at, s.radius]),
            uStormE: geo.storms.flatMap((s) => [...s.east, s.rate * s.spin]),
          }, dst);

          // lens flare, only when the sun is in front of the camera and not hidden by the planet
          const z = v3.dot(SUN, cam.fwd);
          const lum = Math.max(...sun.color);
          if (z > 0.2 && lum > 0.002) {
            const at = [cam.shift[0] * aspect + v3.dot(SUN, cam.right) / z / tan, cam.shift[1] + v3.dot(SUN, cam.up) / z / tan];
            const strength = l.flare * (1 + 0.12 * a.energy) * smoothstep(0.2, 0.6, z);
            G.quad(flare, {
              uSunAt: at, uRes: [dst.w, dst.h], uBurst: 0.35 + 0.65 * l.burst,
              uTint: v3.scale(sun.color.map((c) => Math.pow(c, 0.8)), strength),
            }, dst, { blend: 'add' });
          }
        },
        post() {
          return view ? { exposure: view.l.exposure, bloom: view.l.bloom } : {};
        },
        debug() {
          return [
            { label: 'transmittance table 256×64', tex: transmittance, mode: 'rgb' },
            { label: 'baked height (6 × 1536²)', tex: preview[0], mode: 'rgb' },
            { label: 'baked city lights', tex: preview[1], mode: 'rgb' },
            { label: 'baked clouds: deck + cirrus', tex: preview[2], mode: 'rgb' },
          ];
        },
        stats() {
          if (!view) return [];
          const e = view.sun.elevation;
          return [
            `sun ${Math.abs(e).toFixed(1)}° ${e >= 0 ? 'above' : 'below'} the limb`,
            `altitude ${Math.round((view.cam.dist - 1) * 6371)} km`,
          ];
        },
        dispose() {
          for (const r of [transmittance, multi, sky, surface, clouds, storms, moonMap, milky, noise, ...preview]) r.dispose();
        },
      };
    },
  });
})();
