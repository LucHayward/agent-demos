/* ─────────────────────────────────────────────────────────────────────────────
   ACT 3 — THE HOLE.  A spinning black hole, drawn by following light backwards
   along exact null geodesics of the Kerr metric.

   Light   Carter (1968) separated the equations; in Mino (2003) time they become
           two small oscillators, regular everywhere outside the horizon, with
           u = 1/r = 0 being infinity itself. About 15 fourth-order steps carry a
           ray from the camera to the stars, one ray to a pixel. Its difference
           from its neighbours is the shape of the beam between them, so stars
           stay points and gain exactly the light that the lens gives them.
   Ring    Close to the edge of the shadow the whole view repeats, again and
           again, each time about e^π thinner. A band of pixels along that edge,
           known in closed form (Bardeen 1973), is drawn with more rays.
   Gas     A Novikov & Thorne (1973) disc: circular orbits down to the innermost
           stable one, free fall inside it. Its turbulence is a random field
           sheared by the orbits (after Lee & Gammie 2021), stirred and forgotten
           at the local orbital rate. Beaming, redshift and the time light takes
           all come from the four-velocities, none of them painted on.
   Units   G = c = M = 1. The spin axis is +y; azimuth runs from +z towards +x.
   ───────────────────────────────────────────────────────────────────────────── */
E.scene('hole', E => {

const DEG = Math.PI / 180, glsl = x => x.toFixed(6);
const R_IN = 1.05, R_OUT = 30, SPAN = Math.log(R_OUT / R_IN);      // the gas is kept between these radii
// Four sizes of eddy, largest first: how many tiles of noise fit round the disc and across it, and how long they live, in radians of orbit.
const TILES = [[1, 1.4], [1, 5], [1, 16], [1, 56]], LIFE = [3.5, 7, 22, 40];
const RIM = 17, HEIGHT = 0.08;                                     // where the last wisps of gas end; half the thickness of the disc
const SPIN = 0.5, HEAT = 4400;                                     // the film's hole, slow enough to leave a dark gap between ring and gas; its hottest gas, in K
// What each quality tier spends: the map of the gas, the length of a step of light, samples through the gas, rays across the thin ring (which turns
// patchy with fewer than eight), and textures.
const TIERS = [
  { map: [1024, 768], step: 0.32, samples: 6, rays: 8, stars: 1024, sky: 1024, aniso: 4 },
  { map: [1024, 1024], step: 0.30, samples: 7, rays: 8, stars: 2048, sky: 1024, aniso: 4 },
  { map: [1536, 2048], step: 0.22, samples: 10, rays: 8, stars: 2048, sky: 2048, aniso: 8 },
  { map: [2048, 3072], step: 0.20, samples: 16, rays: 12, stars: 2048, sky: 2048, aniso: 8 },
];

/* ── light ────────────────────────────────────────────────────────────────── */
E.glsl.kerr = `
#include <common>
#include <holeMap>
#define HITS 3
#ifndef ENOUGH
#define ENOUGH HITS                              // a ray that has met this many layers of gas is dropped: nothing behind them can be seen
#endif
uniform float uSpin, uStep, uIsco;               // a/M; integrator step in radians of orbit; innermost stable orbit
uniform vec3 uBoost;                             // velocity of the camera in the local frame of zero angular momentum

// A photon: λ = L/E; K = η + λ², η being Carter's constant; its energy; then u = 1/r, the direction n from the hole, and their rates in Mino time.
struct Ray { float lam, K, E, u, du; vec3 n, dn; };
// A passage through the disc. y = cos θ there, 0 where the ray crosses the plane; delay = the time its light took, less what every ray to this
// camera needs.
struct Hit { float r, phi, du, y, dy, delay; };

float omegaGas(float r){ return 1.0/(pow(max(r, uIsco), 1.5) + uSpin); }
float reachOf(float K){ return 0.35/sqrt(K + 1.0); }              // how far along a ray, in Mino time, the gas is followed from a hit

// From a direction at the camera to the constants of the motion and the starting rates. The camera is at rest in the frame of zero angular
// momentum (Bardeen, Press & Teukolsky 1972), or moves through it at uBoost. S, D and A are the Σ, Δ and A of the metric.
Ray launch(vec3 eye, vec3 d){
  float a = uSpin, a2 = a*a, r = length(eye), r2 = r*r, b2 = dot(uBoost, uBoost), energy = 1.0; vec3 n = eye/r;
  float S = r2 + a2*n.y*n.y, D = r2 - 2.0*r + a2, A = (r2 + a2)*(r2 + a2) - a2*D*(1.0 - n.y*n.y), rS = sqrt(S), rA = sqrt(A/S);
  if (b2 > 0.0){                                 // aberration
    float g = 1.0/sqrt(1.0 - b2), v = dot(d, uBoost);
    energy = g*(1.0 - v); d += ((g - 1.0)*v/b2 - g)*uBoost;
  }
  float dr = dot(d, n), dp = d.x*n.z - d.z*n.x, L = -rA*dp;             // components along r, and (times sin θ) along φ
  float tilt = a2*(r2 + 2.0*r + a2*n.y*n.y)/(S*(rA + rS));              // (√(A/Σ) − √Σ)/sin²θ, written so that nothing cancels
  Ray s; s.E = sqrt(D*S/A)*energy + 2.0*a*r/A*L; s.lam = L/s.E;
  s.n = n; s.dn = (rS*(d - dr*n) + tilt*dp*vec3(n.z, 0, -n.x))/s.E; s.K = dot(s.dn, s.dn) - a2*n.y*n.y;
  s.u = 1.0/r; s.du = -sqrt(S*D)*dr/(s.E*r2);
  return s;
}

// The cubic through two states, steps being taken in units of h; its slope; and where it first crosses zero.
float cubic(float p, float q, float dp, float dq, float s){
  float t = 1.0 - s; return t*t*((1.0 + 2.0*s)*p + s*dp) + s*s*((3.0 - 2.0*s)*q - t*dq);
}
vec3 cubic(vec3 p, vec3 q, vec3 dp, vec3 dq, float s){
  float t = 1.0 - s; return t*t*((1.0 + 2.0*s)*p + s*dp) + s*s*((3.0 - 2.0*s)*q - t*dq);
}
float slope(float p, float q, float dp, float dq, float s){
  return 6.0*s*(1.0 - s)*(q - p) + (1.0 - s)*(1.0 - 3.0*s)*dp + s*(3.0*s - 2.0)*dq;
}
float root(float p, float q, float dp, float dq){
  float s = p/(p - q);
  for (int i = 0; i < 3; i++) s = clamp(s - cubic(p, q, dp, dq, s)/slope(p, q, dp, dq, s), 0.0, 1.0);
  return s;
}

// The equations of motion: u″ = ½ dP/du, and n″ for the other two directions together.
vec3 coefficients(float K, float lam){
  float a = uSpin; return vec3(a*a - K, 3.0*(K - 2.0*a*lam + a*a), -2.0*a*a*(K - lam*lam));
}
float radial(float u, vec3 c){ return u*(c.x + u*(c.y + u*c.z)); }
vec3 polar(vec3 n, float K, float a2){ return vec3(0, a2*n.y, 0) - (K + 2.0*a2*n.y*n.y)*n; }
// How fast the hole's rotation drags the azimuth along; and how fast time passes, less what light falling
// straight in needs, so that it stays finite.
vec2 rates(float u, float du, float y, float lam){
  float a = uSpin, a2u = a*a*u*u, N = 1.0/max(1.0 - 2.0*u + a2u, 1e-3), m = 1.0 + a2u;
  float time = (m*m*N - du*(1.0 + 2.0*u))/max(u*u, 1e-9) - a*a*(1.0 - y*y) - 2.0*a*lam*u*N;
  return vec2(a*u*(2.0 - a*lam*u)*N, time);
}

// Follow a ray until it meets the stars (true) or the horizon (false), noting where it crosses the disc.
bool trace(Ray s, out Hit hit[HITS], out int hits, out vec3 sky, out int steps){
  float a2 = uSpin*uSpin, uEnd = 0.985/(1.0 + sqrt(1.0 - a2)), h = uStep/sqrt(s.K + 10.0), k = h/6.0;
  float u = s.u, du = s.du;
  vec3 n = s.n, dn = s.dn, c = coefficients(s.K, s.lam);
  // Azimuth dragged and time elapsed so far, their rates
  vec2 past = vec2(0), now = rates(u, du, n.y, s.lam);
  int met = 0; hits = 0; steps = 0; sky = vec3(0);
  for (int i = 0; i < HITS; i++) hit[i] = Hit(0.0, 0.0, 0.0, 0.0, 1.0, 0.0);
  for (int i = 0; i < 110; i++){
    steps++;
    // Nyström's fourth-order step for y″ = f(y): three evaluations.
    float f1 = radial(u, c), um = u + h*(0.5*du + 0.125*h*f1);
    float f2 = radial(um, c), f3 = radial(u + h*(du + 0.5*h*f2), c);
    vec3 g1 = polar(n, s.K, a2), nm = n + h*(0.5*dn + 0.125*h*g1);
    vec3 g2 = polar(nm, s.K, a2), g3 = polar(n + h*(dn + 0.5*h*g2), s.K, a2);
    float u1 = u + h*(du + k*(f1 + 2.0*f2)), du1 = du + k*(f1 + 4.0*f2 + f3);
    vec3 n1 = n + h*(dn + k*(g1 + 2.0*g2)), dn1 = dn + k*(g1 + 4.0*g2 + g3);
    // The part of this step after which the ray has reached the stars.
    float leave = u1 < 0.0 ? root(u, u1, h*du, h*du1) : 2.0;
    // The ray meets the disc where it crosses the plane. From near that plane it can also run into the
    // gas edgeways, through the rim, without ever crossing; and a camera inside the gas is there from
    // the start.
    float q = 2.0; bool through = n.y*n1.y < 0.0;
    if (through){ if (++met > ENOUGH) return false; q = root(n.y, n1.y, h*dn.y, h*dn1.y); }
    else if (i == 0 && u > 1.0/RIM && abs(n.y) < HEIGHT*u) q = 0.0;
    else if (u < 1.0/RIM && u1 > 1.0/RIM && max(abs(n1.y), 0.5*reachOf(s.K)*abs(dn1.y)) < HEIGHT*u1) q = root(u - 1.0/RIM, u1 - 1.0/RIM, h*du, h*du1);
    if (q < leave && hits < HITS){
      float uq = cubic(u, u1, h*du, h*du1, q), duq = slope(u, u1, h*du, h*du1, q)/h, r = 1.0/max(uq, 1e-4);
      float uh = cubic(u, u1, h*du, h*du1, 0.5*q), duh = slope(u, u1, h*du, h*du1, 0.5*q)/h;
      vec2 p = past + q*k*(now + 4.0*rates(uh, duh, nm.y, s.lam) + rates(uq, duq, 0.0, s.lam)); p.y -= r + 2.0*log(r);
      vec3 x = cubic(n, n1, h*dn, h*dn1, q);
      float phi = atan(x.x, x.z) - p.x + omegaGas(r)*p.y;        // where this gas was when the light left it
      hit[hits++] = Hit(r, phi, duq, through ? 0.0 : x.y + 1e-7, slope(n.y, n1.y, h*dn.y, h*dn1.y, q)/h, p.y);
    }
    if (u1 < 0.0){
      vec3 x = cubic(n, n1, h*dn, h*dn1, leave);
      float psi = past.x + leave*k*(now.x + 4.0*rates(0.5*u, du, 0.0, s.lam).x), C = cos(psi), S = sin(psi);
      sky = normalize(vec3(x.x*C - x.z*S, x.y, x.z*C + x.x*S));
      return true;
    }
    vec2 next = rates(u1, du1, n1.y, s.lam);
    past += k*(now + 4.0*rates(um, 0.5*(du + du1) + 0.125*h*(f1 - f3), nm.y, s.lam) + next);
    now = next; u = u1; du = du1; n = n1; dn = dn1; if (u > uEnd) return false;
  }
  return false;
}
`;

/* ── gas ──────────────────────────────────────────────────────────────────── */
// The disc is stored as a map: azimuth in turns across, ln r up.
E.glsl.holeMap = `
#define R_IN ${glsl(R_IN)}
#define RIM ${glsl(RIM)}
#define HEIGHT ${glsl(HEIGHT)}
#define R_OUT ${glsl(R_OUT)}
#define SPAN ${glsl(SPAN)}
#define TALL ${glsl(SPAN / TAU)}                          // height of the map on the scale of its width: what is round on the disc is round here
float rowOf(float r){ return log(r/R_IN)/SPAN; }
float radiusOf(float row){ return R_IN*exp(SPAN*row); }
// A thin bright hair wherever a field w crosses zero, 1/(1 + s²w²), averaged exactly over the ±h by which w changes within a pixel.
vec4 hairs(vec4 w, vec4 h){ const float s = 3.5; return (atan(s*(w + h)) - atan(s*(w - h)))/(2.0*s*h); }
`;
E.glsl.holeHeat = `
uniform float uPower;                            // a black body shines as T⁴; the picture keeps less contrast than that, T^2.8, as film would
uniform sampler2D uHeat;                         // hue of a black body, its brightest channel 1, tabulated in ln T from 800 to 40,000 K
vec3 ember(float T){ return textureLod(uHeat, vec2(log(max(T, 800.0)/800.0)/log(50.0), 0.5), 0.0).rgb; }
`;
E.glsl.holeGas = `
#include <kerr>
#include <holeMap>
#include <holeHeat>
uniform sampler2D uGas, uProfile, uGrain;        // the turbulent map; temperature, optical depth and half-thickness against radius; plain noise
uniform vec2 uPlunge;                            // energy and angular momentum of gas leaving the innermost stable orbit
uniform float uHot, uShine, uDisc, uFilm;        // temperature scale; brightness; opacity; 1 = no Doppler shift and no redshift
uniform float uClock, uDrain;                    // the time now, and when feeding stops, in M
uniform int uSamples;                            // through the gas

// Energy of a photon (E = 1) as the gas sees it, −p·u. pr is the photon's radial momentum.
float energyInGas(float r, float lam, float pr){
  float a = uSpin;
  if (r >= uIsco){ float w = pow(r, -1.5); return (1.0 + a*w)/sqrt(1.0 - 3.0/r + 2.0*a*w)*(1.0 - lam/(r*sqrt(r) + a)); }
  // Inside the innermost stable orbit gas falls with the E and L it had there (Mummery & Balbus 2022).
  float D = r*r - 2.0*r + a*a, m = r*r + a*a, E = uPlunge.x, L = uPlunge.y;
  float ut = ((m*m - a*a*D)*E - 2.0*a*r*L)/(r*r*D), up = (2.0*a*E/r + (1.0 - 2.0/r)*L)/D;
  float ur = -sqrt(2.0/(3.0*uIsco))*pow(uIsco/r - 1.0, 1.5);
  return ut - lam*up - pr*ur;
}

// Strands finer than the map can hold, for when the camera is close. Two copies of a sheared noise take turns: each is young while the other is
// old, so neither winds up. Strands are so much longer than wide that filtering across them is enough; wide = how far a pixel reaches, in rows.
float strands(vec2 at, float wide){
  float near = 1.0 - smoothstep(0.0002, 0.0009, wide); if (near <= 0.0) return 0.0;
  const vec2 A = vec2(2, 80), B = vec2(4, 300), C = vec2(9, 1000); const float LIFE = 50.0;    // tiles of noise round the disc and across it; M
  float turns = omegaGas(radiusOf(at.y))/TAU*LIFE, x = at.y*TALL, sum = 0.0;
  vec3 lod = log2(512.0*TALL*wide*vec3(A.y, B.y, C.y)), h = clamp(0.06*exp2(lod), 0.02, 1.0);     // h: the change of the noise within half a pixel
  for (int k = 0; k < 2; k++){
    float age = fract(uClock/LIFE + 0.5*float(k)); vec2 p = vec2(at.x - turns*(age - 0.5) + 2.0*x, x) + 0.37*float(k);
    vec3 n = vec3(textureLod(uGrain, p*A, lod.x).x, textureLod(uGrain, p*B, lod.y).y, textureLod(uGrain, p*C, lod.z).z);
    vec3 hair = hairs(vec4(n, 0), vec4(h, 1)).xyz;
    sum += (0.5 - 0.5*cos(TAU*age))*(dot(n, vec3(0.45, 0.45, 0.4)) + 0.7*(hair.x*(0.3 + hair.y) + hair.y*hair.z - 0.6));
  }
  return sum*near;
}

// Light and opacity of the disc where a beam crosses it: rgb premultiplied, a = opacity. gx, gy: how the crossing moves over the map per pixel.
vec4 disc(Hit h, vec2 gx, vec2 gy, Ray s){
  float a = uSpin, r0 = h.r, u0 = 1.0/r0, tilt = max(abs(h.dy), 1e-5), y0 = h.y*sign(h.dy);
  if (r0 > R_OUT || r0 < 1.02 + sqrt(1.0 - a*a)) return vec4(0);
  // When feeding stops the disc empties from the outside in, as fast as light: that is stagecraft. How late each image shows it is not.
  float left = 1.0 - smoothstep(0.0, 6.0, uClock - h.delay - uDrain - (15.0 - r0)); left *= left*left; if (left <= 0.0) return vec4(0);
  // The energy of the photon in the gas, and its received over its emitted frequency.
  float e = max(energyInGas(r0, s.lam, h.du*r0*r0/(r0*r0 - 2.0*r0 + a*a)), 1e-2), shift = mix(1.0/(s.E*e), 1.0, uFilm);
  // The ray near the hit, in Mino time from it: the stretch inside the gas, the second derivative of u, and how it slides over the map.
  vec4 here = textureLod(uProfile, vec2(rowOf(r0), 0.5), 0.0); float reach = reachOf(s.K), from = 0.0, ddu = radial(u0, coefficients(s.K, s.lam));
  if (h.y == 0.0){ reach = min(here.z/tilt, reach); from = -reach; }
  vec2 slide = vec2(-(s.lam + rates(u0, h.du, 0.0, s.lam).x)/TAU, -h.du*r0/SPAN);
  // Steps are short where the ray enters and lengthen inwards, so that the first is about a quarter of an optical depth: most of the light comes
  // from there. Each stands for a whole stretch of the ray, so its footprint on the map is widened to cover that, and its overlap with the gas is
  // exact. The integral is filtered rather than sampled: nothing to dither.
  float N = float(uSamples), power = clamp(log(max(left*here.y*r0*e/tilt, 1e-3)/0.25)/log(N), 1.0, 3.5), l1 = from;
  bool upright = abs(dot(slide, gy)) > abs(dot(slide, gx));
  vec2 along = slide*sign(upright ? dot(slide, gy) : dot(slide, gx)), wx = upright ? vec2(0) : along, wy = upright ? along : vec2(0);
  float light = 0.0, seen = 0.0; vec2 skin = vec2(0);            // brightness and opacity so far, and where on the map they come from
  for (int i = 0; i < 16; i++){
    if (i >= uSamples || seen > 0.96) break;
    float l0 = l1; l1 = mix(from, reach, pow((float(i) + 1.0)/N, power));
    float dl = l1 - l0, l = 0.5*(l0 + l1), r = 1.0/max(u0 + l*(h.du + 0.5*l*ddu), 0.01), row = rowOf(r); vec2 at = vec2(h.phi/TAU + slide.x*l, row);
    vec4 gas = textureGrad(uGas, at, gx + wx*dl, gy + wy*dl), mean = textureLod(uProfile, vec2(row, 0.5), 0.0);
    float lo = max(l0, (-mean.z - y0)/tilt), hi = min(l1, (mean.z - y0)/tilt); if (hi <= lo) continue;
    float y = (y0 + 0.5*tilt*(lo + hi))/mean.z, depth = left*gas.x*mean.y*r*e*0.5*(hi - lo)/mean.z, w = (1.0 - seen)*(1.0 - exp(-depth));
    light += w*pow(mean.x*sqrt(sqrt(gas.y*(1.0 - 0.5*y*y)))*shift, uPower); seen += w; skin += w*at;
  }
  if (seen < 1e-3) return vec4(0);
  // The visible surface. Slopes facing the bright centre catch its light, strands glow or shade; and what is brighter is hotter, so whiter.
  // How strongly is taste: RELIEF, and GLOW from afar and from close by.
  const float RELIEF = 0.006; const vec2 GLOW = vec2(1.1, 2.0);
  vec2 at = skin/seen; float wide = max(length(vec2(gx.y, gy.y)), h.y == 0.0 ? 1e-5 : 0.01), up = max(1.0/float(textureSize(uGas, 0).y), wide);
  float rise = (textureGrad(uGas, at + vec2(0, up), gx, gy).z - textureGrad(uGas, at - vec2(0, up), gx, gy).z)/(2.0*up);
  light *= clamp(1.0 + RELIEF*rise, 0.4, 2.0)*exp(mix(GLOW.y, GLOW.x, smoothstep(0.0002, 0.0010, wide))*(strands(at, wide) - 0.2) + 0.05)/seen;
  // Gas that hides 95% hides all, or hotter gas would shine through in specks. Thin gas is redder (opacity falls with frequency). Highlights saturate, as on film.
  return min(1.05*seen, 1.0)*uDisc*vec4(ember(uHot*pow(light*seen, 1.0/uPower))*uShine*light/sqrt(1.0 + sq(light/3.0)), 1.0);
}
`;

/* ── stars ────────────────────────────────────────────────────────────────── */
E.glsl.holeSky = `
#include <common>
#include <holeHeat>
uniform sampler2D uSky, uCrowd;                  // the galaxy: rgb light, a = how many stars show through the dust; and a tile of faint stars, mean 1
uniform float uStars, uPixel;                    // brightness; radians per pixel
uniform float uGold, uHaze;                      // how deep inside the golden nuclear cluster we still are; how far its stars still melt into a glow
float melt = 0.0;                                // uHaze or more, at this pixel: 1 = every star lost in the glow
// Axes of the galaxy: towards its centre, along its plane, and its pole; its plane lies behind the disc at 15 s and behind the echoes at 28 s. CORE is where the camera's fall points: the middle of the nuclear cluster.
const mat3 GALAXY = mat3(-0.6351, -0.5592, -0.5329, 0.2416, -0.7991, 0.5506, -0.7337, 0.2209, 0.6426);
const vec3 CORE = vec3(0.0746, -0.0941, -0.9928);

// A beam in the sky: its centre, two tangents, and the change of direction per pixel along them, J. A star of size ρ seen through a lens of
// blur σ fills the ellipse  σ²JJᵀ + ρ²I  there: it keeps the camera's point-spread, gains exactly the flux that lensing gives it, and draws
// out into an arc near the Einstein ring. Determinant and quadratic form are written as sums of squares, so neither can turn negative.
#define BLUR 0.36                                // σ² in pixels²
struct Beam { vec3 d, t1, t2; vec2 jx, jy; float size2, det, peak, wide; };
Beam beam(vec3 d, vec3 Jx, vec3 Jy){
  Beam b; b.d = d; b.t1 = normalize(cross(d, abs(d.y) < 0.9 ? vec3(0,1,0) : vec3(1,0,0))); b.t2 = cross(d, b.t1);
  b.jx = vec2(dot(Jx, b.t1), dot(Jx, b.t2)); b.jy = vec2(dot(Jy, b.t1), dot(Jy, b.t2)); b.size2 = sq(0.30*uPixel);
  float j2 = dot(b.jx, b.jx) + dot(b.jy, b.jy);
  b.det = sq(BLUR*(b.jx.x*b.jy.y - b.jx.y*b.jy.x)) + b.size2*(BLUR*j2 + b.size2);
  b.peak = (BLUR*uPixel*uPixel + b.size2)/sqrt(b.det); b.wide = 3.2*sqrt(BLUR*j2 + b.size2);
  return b;
}

// A cube around the camera: the face a direction falls on, the place on that face, −1 to 1, and the way back.
int faceOf(vec3 d){ vec3 m = abs(d); return m.x > m.y && m.x > m.z ? (d.x > 0.0 ? 0 : 1) : m.y > m.z ? (d.y > 0.0 ? 2 : 3) : (d.z > 0.0 ? 4 : 5); }
vec2 onFace(vec3 d, int face){ return face < 2 ? d.yz/abs(d.x) : face < 4 ? d.xz/abs(d.y) : d.xy/abs(d.z); }
vec3 offFace(vec2 p, int face){ float s = (face & 1) == 0 ? 1.0 : -1.0; return face < 2 ? vec3(s, p) : face < 4 ? vec3(p.x, s, p.y) : vec3(p, s); }
// One star at most in each cell of a grid on the cube, kept clear of the cell's walls so that no other cell need be searched. Their fluxes S are as
// uneven as in the real sky, N(>S) ∝ S^−4/3, and the brightest wear a halo, glow. In the golden cluster one star in six is young and blue, as many
// close to Sgr A* are (Ghez et al. 2003), and the others are orange giants.
vec3 starLayer(Beam b, mat3 turn, float cells, float density, float flux, float glow, uint seed, float shift){
  const float MARGIN = 0.22;
  float seen = 1.0 - smoothstep(0.5*MARGIN, 1.5*MARGIN, b.wide*cells/(0.5*PI));     // a beam wider than that sees only the mean, which is in the map
  vec3 d = b.d*turn; int face = faceOf(d); vec2 cell = floor((atan(onFace(d, face))*(2.0/PI) + 0.5)*cells);
  uint id = uint(cell.x) + 4096u*uint(cell.y) + 16777216u*uint(face); vec4 h = hash4(pcg(id) ^ seed*0x9E3779B1u);
  if (h.x > density || seen <= 0.0) return vec3(0);
  vec2 at = tan(((cell + MARGIN + (1.0 - 2.0*MARGIN)*hash2(id ^ seed*0x2545F491u))/cells - 0.5)*(PI*0.5));
  vec3 s = turn*normalize(offFace(at, face)) - b.d; vec2 v = vec2(dot(s, b.t1), dot(s, b.t2));
  float q = (BLUR*(sq(b.jx.x*v.y - b.jx.y*v.x) + sq(b.jy.x*v.y - b.jy.y*v.x)) + b.size2*dot(v, v))/b.det;
  float T = mix(2900.0 + 10000.0*h.z*h.z*h.z, h.z < 0.16 ? 16000.0 : 2300.0 + 3600.0*h.z, uGold);
  float halo = glow*sq(max(1.0 - dot(v, v)*sq(cells/(MARGIN*0.5*PI)), 0.0))/pow(1.0 + 0.12*q, 1.5);
  return ember(shift*T)*(flux*min(pow(h.y, -0.75), 400.0)*b.peak*(exp(-0.5*q) + halo)*seen);
}
const mat3 T1 = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6), T2 = mat3(0.8, 0.0, 0.6, -0.36, 0.8, 0.48, -0.48, -0.6, 0.64),
           T3 = mat3(0.6, -0.8, 0.0, 0.64, 0.48, -0.6, 0.48, 0.36, 0.8);
// Faint stars beyond counting: the tile, laid on the faces of the cube. Its mip levels melt them into haze where a beam is too wide to part them.
vec3 crowd(vec3 d, vec3 Jx, vec3 Jy){
  vec3 m = abs(d);
  if (m.x > max(m.y, m.z)){ d = d.yzx; Jx = Jx.yzx; Jy = Jy.yzx; } else if (m.y > m.z){ d = d.xzy; Jx = Jx.xzy; Jy = Jy.xzy; }
  vec2 p = d.xy/d.z; return textureGrad(uCrowd, 1.1*p, 1.1*(Jx.xy - p*Jx.z)/d.z, 1.1*(Jy.xy - p*Jy.z)/d.z).rgb;
}

// Everything beyond the gas, in direction d; shift = received over emitted frequency.
vec3 heavens(vec3 d, vec3 Jx, vec3 Jy, float shift){
  // the galaxy, from its map in longitude and latitude
  vec3 s = d*GALAXY, sx = Jx*GALAXY, sy = Jy*GALAXY; float c2 = max(dot(s.xy, s.xy), 1e-3), c = sqrt(c2);
  vec2 at = vec2(atan(s.y, s.x)/TAU, asin(clamp(s.z, -1.0, 1.0))/PI) + 0.5;
  vec4 haze = textureGrad(uSky, at, vec2((s.x*sx.y - s.y*sx.x)/(c2*TAU), sx.z/(c*PI)), vec2((s.x*sy.y - s.y*sy.x)/(c2*TAU), sy.z/(c*PI)));
  // the bright stars, one by one, and the crowd of faint ones, whose colour shifts as that of sunlike stars
  Beam b = beam(d, Jx, Jy); vec3 stars = starLayer(b, T1, 17.0, 0.45, 0.8, 0.012, 1u, shift) + starLayer(b, T2, 45.0, 0.55, 0.16, 0.0, 2u, shift)
                                       + starLayer(b, T3, 97.0, 0.7, 0.045, 0.0, 3u, shift);
  vec3 many = crowd(d, Jx, Jy), tint = ember(6000.0*shift)/ember(6000.0);
  // A star right behind the hole is drawn out into a full circle. Those on the tile are far bigger than real ones, so it would happen all the time:
  // where the lens stretches the sky more than about a hundredfold they stay haze.
  float stretch = uPixel*length(vec4(b.jx, b.jy))/max(abs(b.jx.x*b.jy.y - b.jx.y*b.jy.x), 1e-12), speckle = 0.3*(1.0 - smoothstep(40.0, 150.0, stretch));
  // the nuclear cluster: towards its centre fainter stars join in
  float off = length(d - CORE), deep = exp(-off/0.25), light = 3.0*exp(-sq(off/0.016)) + 0.42*exp(-sq(off/0.17)) + 0.20*exp(-off/0.40) + 0.02;
  vec3 cluster = vec3(1.0, 0.56, 0.20)*light*(1.0 + uHaze)*mix(mix(0.10 + 0.05*many, 0.15 + 0.6*many, exp(-sq(off/0.05))), vec3(0.35 + 0.65*deep), melt);
  stars *= (1.0 - melt)*mix(haze.a, 1.0 + 11.0*exp(-off/0.24), uGold);
  return ((stars + haze.rgb*mix(vec3(1), many, speckle)*tint*(1.0 - uGold))*uStars + cluster*tint*uGold)*pow(shift, uPower);
}
`;
// The galaxy seen from inside, in longitude and latitude: star clouds along a band, a bulge at its centre, and dust in front of both.
const panorama = E.shader('hole.panorama', `
  #include <noise>
  in vec2 uv; out vec4 o;
  void main(){
    float l = (uv.x - 0.5)*TAU, b = (uv.y - 0.5)*PI; vec3 d = vec3(cos(b)*cos(l), cos(b)*sin(l), sin(b));
    vec3 warp = vec3(gfbm(d*2.6 + 3.1, 4), gfbm(d*2.6 + 11.7, 4), gfbm(d*2.6 + 23.9, 4)); float bow = b + 0.05*warp.x;
    float bulge = exp(-sq(l/0.42) - sq(bow/0.17)), band = exp(-abs(bow)/0.12)*(0.30 + 0.45*exp(-sq(l/1.3))), wide = exp(-abs(bow)/0.34);
    float cloud = fbm(d*9.0 + 1.5*warp, 8), knots = fbm(d*38.0 + 4.0*warp, 5);
    float light = (band*(0.35 + 2.2*cloud*cloud) + bulge*(0.65 + 0.7*cloud) + 0.10*wide*(0.3 + cloud))*(0.65 + 0.7*knots);
    float vein = ridged(d*vec3(3.2, 3.2, 5.5) + 1.1*warp, 9), veil = smoothstep(0.42, 0.72, fbm(d*5.0 + 2.2*warp + 5.0, 8));
    float dust = (2.6*smoothstep(0.32, 0.85, vein) + 1.9*veil)*(exp(-abs(bow + 0.02)/0.075) + 0.25*wide)
               + 1.5*exp(-sq(bow/0.028))*smoothstep(0.3, 0.6, cloud);
    vec3 through = exp(-dust*vec3(0.75, 1.05, 1.5));
    vec3 hue = mix(vec3(0.62, 0.74, 1.0), vec3(1.0, 0.76, 0.48), saturate(0.35 + 0.9*bulge + 0.5*exp(-sq(l/1.3))*wide));
    float nurseries = smoothstep(0.74, 0.86, fbm(d*26.0 + 2.0*warp + 40.0, 4))*exp(-abs(bow)/0.05);
    vec3 sum = (light*hue + vec3(0.9, 0.22, 0.26)*0.5*nurseries)*through + vec3(0.010, 0.012, 0.018)*(0.5 + cloud);
    o = vec4(0.16*sum, 0.35 + 2.2*(0.7*band + bulge + 0.2*wide)*(0.4 + 1.2*cloud)*through.g);
  }`);
// The tile of faint stars. In each of four generations stars are four times rarer and 4.4 times brighter, so that all give about the same light.
const crowd = E.shader('hole.crowd', `
  #include <common>
  in vec2 uv; out vec4 o; uniform float uTile;
  void main(){
    o = vec4(0, 0, 0, 1); float cell = uTile/256.0, flux = 0.095*cell*cell;
    for (int k = 0; k < 4; k++){
      ivec2 c = ivec2(floor(gl_FragCoord.xy/cell)); int n = int(uTile/cell);
      for (int j = 0; j < 9; j++){
        ivec2 q = c + ivec2(j%3 - 1, j/3 - 1); vec4 h = hash4(uint((q.x + n)%n) + 1024u*uint((q.y + n)%n) + 1048576u*uint(k));
        vec2 d = (vec2(q) + h.xy)*cell - gl_FragCoord.xy; vec3 hue = mix(vec3(1.25, 0.95, 0.6), vec3(0.75, 1.05, 1.4), h.w*h.w);
        o.rgb += flux*(0.3 + 1.4*h.z)*hue*exp(-dot(d, d)/0.72);
      }
      cell *= 2.0; flux *= 4.4;
    }
  }`);
// Stars that the camera falls past on its way in: as many in every octave of distance, so that the fall looks alike at every scale. (A real cusp
// thins as r^−7/4, Bahcall & Wolf 1976, and has more of them further out.) Each is a streak from where it was a thirtieth of a second ago.
const STREAM = 24000;
const stream = E.program('hole.stream', `
  #include <common>
  uniform vec3 uEye, uCamX, uCamY, uCamZ, uWas; uniform vec2 uSize; out vec2 at; out float len, flux; out vec3 tint;
  vec3 view(vec3 p){ return vec3(dot(p, uCamX)/dot(uCamX, uCamX), dot(p, uCamY)/dot(uCamY, uCamY), dot(p, uCamZ)); }
  void main(){
    gl_Position = vec4(2, 2, 2, 1); at = vec2(0); len = 0.0; flux = 0.0; tint = vec3(0);
    uint id = uint(gl_VertexID/6); vec4 h = hash4(id*2u + 1u), g = hash4(id*2u + 2u);
    vec3 z = normalize(uEye), x = normalize(cross(vec3(0,1,0), z)), y = cross(z, x);
    float lean = 0.85*sqrt(h.x), r = exp(mix(4.8, 9.6, h.y)), clear = smoothstep(50.0, 110.0, r*sin(lean));     // none right in front of the hole
    vec3 p = r*(cos(lean)*z + sin(lean)*(cos(TAU*h.z)*x + sin(TAU*h.z)*y)), now = view(p - uEye), was = view(p - uWas);
    if (now.z < 0.01*r || was.z < 0.01*r || clear <= 0.0) return;
    vec2 a = was.xy/was.z*uSize*0.5, along = now.xy/now.z*uSize*0.5 - a; len = length(along); along = len > 1e-3 ? along/len : vec2(1, 0);
    vec2 corner = vec2[6](vec2(0,-1), vec2(1,-1), vec2(1,1), vec2(0,-1), vec2(1,1), vec2(0,1))[gl_VertexID%6];
    const float R = 3.0; at = vec2(mix(-R, len + R, corner.x), corner.y*R);
    flux = min(sq(r/length(p - uEye)), 30.0)*0.07*clear*min(pow(h.w, -0.8), 300.0)/(1.0 + 0.5*len);
    tint = g.x > 0.88 ? vec3(0.62, 0.75, 1.0) : mix(vec3(1.0, 0.50, 0.18), vec3(1.0, 0.86, 0.62), g.x*g.x);
    gl_Position = vec4((a + along*at.x + vec2(-along.y, along.x)*at.y)/(uSize*0.5), 0, 1);
  }`, `
  #include <common>
  in vec2 at; in float len, flux; in vec3 tint; out vec4 o; uniform float uGlow, uRim; uniform vec2 uSize;
  void main(){
    float x = max(max(-at.x, at.x - len), 0.0), rim = uRim*smoothstep(0.3, 1.0, length(2.0*gl_FragCoord.xy/uSize - 1.0));
    o = vec4(tint*flux*uGlow*exp(-(x*x + at.y*at.y)/0.9)*(1.0 - rim), 1);
  }`);

/* ── the picture ──────────────────────────────────────────────────────────── */
E.glsl.holeView = `
#include <holeGas>
#include <holeSky>
#include <camera>
uniform vec3 uExposure;                          // the camera's exposure and white balance
struct Seen { Ray ray; Hit hit[HITS]; int hits, steps; bool escaped; vec3 sky; vec2 at[HITS]; };     // at: places on the map of the gas
Seen look(vec2 uv){
  Seen v; v.ray = launch(uEye, cameraRay(uv)); v.escaped = trace(v.ray, v.hit, v.hits, v.sky, v.steps);
  for (int i = 0; i < HITS; i++) v.at[i] = vec2(v.hit[i].phi/TAU, rowOf(max(v.hit[i].r, 1.0)));
  return v;
}
// From one ray to the next, on the map. A little more than a pixel: the hairs of gas are finer than that.
vec2 change(vec2 d){ return clamp(1.4*vec2(d.x - round(d.x), d.y), vec2(-0.06, -0.12), vec2(0.06, 0.12)); }
// Everything a ray met, front to back. The changes per pixel, on the map and in the sky, give the beam its width. Where bent light squeezes the
// disc into a few pixels, fine places across each pixel are looked at instead of one: the rims of the gas would break into steps.
vec3 colour(Seen v, vec2 gx[HITS], vec2 gy[HITS], vec3 Jx, vec3 Jy, int fine){
  vec4 sum = vec4(0);
  for (int i = 0; i < HITS; i++) if (i < v.hits && sum.a < 0.995){
    Hit h = v.hit[i]; float r = h.r, wide = length(vec2(gx[i].y, gy[i].y)); int n = wide > 0.012 ? fine : 1; vec2 part = vec2(1, 1.0/float(n)); vec4 gas = vec4(0);
    for (int k = 0; k < 4; k++) if (k < n){ h.r = r*exp(SPAN*wide*((float(k) + 0.5)*part.y - 0.5)); gas += disc(h, gx[i]*part, gy[i]*part, v.ray); }
    sum += (1.0 - sum.a)*gas*part.y;
  }
  if (v.escaped && sum.a < 0.995) sum.rgb += (1.0 - sum.a)*heavens(v.sky, Jx, Jy, mix(1.0/v.ray.E, 1.0, uFilm));
  return sum.rgb*uExposure;
}
`;
const image = E.shader('hole.image', `
  #include <holeView>
  in vec2 uv; out vec4 o; uniform float uRim;
  void main(){
    // The cut into this act looks past the rim of the frame, where only the last row of pixels can be repeated: there the cluster is all glow.
    melt = max(uHaze, uRim*smoothstep(0.3, 1.0, length(2.0*uv - 1.0)));
    Seen v = look(uv); vec2 gx[HITS], gy[HITS];
    for (int i = 0; i < HITS; i++){ gx[i] = change(dFdx(v.at[i])); gy[i] = change(dFdy(v.at[i])); }
    o = vec4(colour(v, gx, gy, dFdx(v.sky), dFdy(v.sky), 4), 1.0);
  }`);

// Near the critical curve every image of the disc and sky repeats, e^π times thinner each time. A narrow band along the curve is drawn again
// with many rays per pixel, spread across it, wherever the disc in front does not hide it.
const BAND = `
  uniform sampler2D uCurve; uniform vec2 uSize; uniform float uHalf; uniform int uCount; out vec2 uv, across; out float side;
  void main(){
    vec4 c = texelFetch(uCurve, ivec2((gl_VertexID/2)%uCount, 0), 0); side = float(gl_VertexID & 1)*2.0 - 1.0;
    across = c.zw; uv = (c.xy + side*uHalf*c.zw)/uSize; gl_Position = vec4(uv*2.0 - 1.0, 0, 1);
  }`;
const ring = E.program('hole.ring', BAND, `
  #include <holeView>
  in vec2 uv, across; in float side; out vec4 o; uniform vec2 uSize; uniform int uRays;
  uniform float uHalf, uRound;                   // half the width of the band in pixels; turns of azimuth per pixel along it
  // The share of the camera's point-spread, the same as for a star, that lies less than x pixels along (a logistic curve, to 1%).
  float share(float x){ return 1.0/(1.0 + exp(-1.7/sqrt(BLUR)*x)); }
  void main(){
    Seen front = look(uv); vec2 gx[HITS], gy[HITS]; gx[0] = change(dFdx(front.at[0])); gy[0] = change(dFdy(front.at[0]));
    float clear = front.hits > 0 ? 1.0 - smoothstep(0.84, 1.0, disc(front.hit[0], gx[0], gy[0], front.ray).a) : 1.0; if (clear <= 0.0) discard;
    for (int i = 1; i < HITS; i++){ gx[i] = vec2(uRound, 0); gy[i] = vec2(0, 0.06); }
    // Inside the curve there is only what stands in front of the hole: one ray will do. Outside, the images crowd towards the curve, and so do the
    // rays. They stand at the same distances from it for every pixel, so that no image, however thin, is caught by one pixel and missed by the next.
    float here = side*uHalf, e0 = -0.6, below = 0.0; vec2 pixel = normalize(across)/uSize, foot = uv - here*pixel; Seen was; vec4 sum = vec4(0);
    for (int k = 0; k < 13; k++){
      if (k > uRays) break;
      float e1 = (uHalf + 1.5)*pow(float(k)/float(uRays), 2.2), upto = share(e1 - here); Seen v = look(foot + 0.5*(e0 + e1)*pixel);
      bool next = k > 0 && was.escaped; if (k > 0) for (int i = 1; i < HITS; i++) gy[i] = i < was.hits ? change(v.at[i] - was.at[i]) : vec2(0, 0.06);
      sum += vec4(colour(v, gx, gy, vec3(k > 0 ? uPixel*2.0 : 1.0), next ? v.sky - was.sky : vec3(1), 1), 1)*(upto - below);
      e0 = e1; below = upto; was = v;
    }
    o = vec4(sum.rgb/sum.a, clear);
  }`);
const outline = E.program('hole.outline', BAND, `
  in vec2 uv, across; in float side; out vec4 o; uniform float uHalf;
  void main(){ o = vec4(vec3(0.25, 0.75, 1.0)*1.6, 1.0 - smoothstep(0.35, 1.0, abs(side))); }`);
const heat = E.shader('hole.heat', `
  #include <color>
  in vec2 uv; out vec4 o; void main(){ vec3 c = blackbody(800.0*pow(50.0, uv.x)); o = vec4(c/max(c.r, max(c.g, c.b)), 1); }`);

// The same rays, read out as numbers instead of light: for the checks and for the facts on screen.
const probe = E.shader('hole.probe', `
  #define ENOUGH 99                              // here every ray is followed to its end
  #include <holeView>
  in vec2 uv; layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; layout(location=2) out vec4 o2; layout(location=3) out vec4 o3;
  void main(){
    Seen v = look(uv); Hit hit[HITS] = v.hit;
    float a = uSpin, r = max(hit[0].r, 1.0), K = v.ray.K, l = v.ray.lam, eta = K - l*l, drift = 0.0;
    for (int i = 0; i < HITS; i++) if (i < v.hits){              // the two constants of the motion, recomputed from the ray's state at the disc
      float u = 1.0/hit[i].r, q = K - 2.0*a*l + a*a, P = 1.0 + u*u*((a*a - K) + u*(2.0*q - a*a*eta*u));
      drift = max(drift, max(abs(hit[i].du*hit[i].du - P)/(1.0 + u*u*(K + 2.0*q*u)), abs(hit[i].dy*hit[i].dy - eta)/K));
    }
    o0 = vec4(v.escaped ? 1.0 : 0.0, float(v.steps), float(v.hits), drift);
    o1 = vec4(hit[0].r, hit[1].r, hit[2].r, v.hits > 0 ? 1.0/(v.ray.E*energyInGas(r, l, hit[0].du*r*r/(r*r - 2.0*r + a*a))) : 0.0);
    o2 = vec4(v.sky, sqrt(K));
    o3 = vec4(hit[0].delay, hit[1].delay, hit[2].delay, hit[1].phi - omegaGas(hit[1].r)*hit[1].delay);
  }`);

/* ── turbulence ───────────────────────────────────────────────────────────── */
// Periodic Gaussian-like noise, four independent channels.
const grain = E.shader('hole.grain', `
  #include <common>
  in vec2 uv; out vec4 o;
  vec4 lattice(ivec2 p, int n, uint seed){ p = (p%n + n)%n; return hash4(uint(p.x) + 1024u*uint(p.y) + seed*0x01000193u)*2.0 - 1.0; }
  void main(){
    o = vec4(0); float n2 = 0.0;
    for (int k = 0; k < 4; k++){
      int n = 5 << k; vec2 x = uv*float(n); ivec2 i = ivec2(floor(x)); vec2 f = fract(x); f = f*f*f*(f*(f*6.0 - 15.0) + 10.0);
      float a = pow(0.8, float(k)); uint s = uint(k + 1); n2 += a*a*0.2;
      vec4 low = mix(lattice(i, n, s), lattice(i + ivec2(1,0), n, s), f.x);
      o += a*mix(low, mix(lattice(i + ivec2(0,1), n, s), lattice(i + ivec2(1,1), n, s), f.x), f.y);
    }
    o /= sqrt(n2);
  }`);
// The field obeys  ∂q/∂t + Ω(r) ∂q/∂φ = −q/τ + ξ : carried round, forgotten after a few radians of orbit, and refreshed by isotropic noise.
// Each row of the map is stored in the frame that co-rotates with it, so the shear is exact and nothing is ever resampled.
E.glsl.holeStir = `
#include <common>
#include <holeMap>
uniform sampler2D uGrain, uRing;                 // noise; per row: azimuth offset (turns), rate (turns per M), place on the noise
uniform vec2 uGrid;                              // columns and rows of the map
const mat4x2 TILES = mat4x2(${TILES.flat().map(glsl)}); const vec4 LIFE = vec4(${LIFE.map(glsl)});
// Random shifts scramble every part of the noise but its mean, which would add up step after step; so that is taken out.
vec4 noise(vec2 p, mat4x2 shift, vec2 gx, vec2 gy){
  vec4 n; for (int i = 0; i < 4; i++) n[i] = textureGrad(uGrain, p*TILES[i] + shift[i], gx*TILES[i], gy*TILES[i])[i];
  return n - textureLod(uGrain, vec2(0), 16.0);
}
`;
const seed = E.shader('hole.seed', `
  #include <holeStir>
  in vec2 uv; out vec4 o;
  // The steady state, summed over the age of the eddies.
  void main(){
    int row = int(gl_FragCoord.y), next = min(row + 1, int(uGrid.y) - 1);
    vec4 ring = texelFetch(uRing, ivec2(row, 0), 0), up = texelFetch(uRing, ivec2(next, 0), 0), rate = 2.0*TAU*ring.y/LIFE;
    o = vec4(0); float a = 0.0;
    for (int k = 0; k < 64; k++){
      float b = 0.3*pow(1.17, float(k)), age = 0.5*(a + b); vec4 h = hash4(uint(k)*2u + 7u), g = hash4(uint(k)*2u + 8u);
      vec2 p = vec2(uv.x - fract(ring.y*age), ring.z), gx = vec2(1.0/uGrid.x, 0), gy = vec2(-(up.y - ring.y)*age, up.z - ring.z);
      o += sqrt(max(exp(-rate*a) - exp(-rate*b), 0.0))*noise(p, mat4x2(h.xy, h.zw, g.xy, g.zw), gx, gy); a = b;
    }
  }`);
const stir = E.shader('hole.stir', `
  #include <holeStir>
  in vec2 uv; out vec4 o; uniform sampler2D uState; uniform float uDt; uniform vec2 uShift[4];
  void main(){
    ivec2 p = ivec2(gl_FragCoord.xy); vec4 ring = texelFetch(uRing, ivec2(p.y, 0), 0), keep = exp(-uDt*TAU*ring.y/LIFE);
    vec2 at = vec2(uv.x + ring.x, ring.z), gx = vec2(1.0/uGrid.x, 0), gy = vec2(0, TALL/uGrid.y);
    o = texelFetch(uState, p, 0)*keep + sqrt(1.0 - keep*keep)*noise(at, mat4x2(uShift[0], uShift[1], uShift[2], uShift[3]), gx, gy);
    // Round to half floats here: some GPUs cut them short when they store them, which would drain the field.
    vec4 grit = exp2(floor(log2(abs(o) + 1e-6)) - 10.0); o = grit*round(o/grit);
  }`);
// Unroll the rows into one picture of the disc and turn the Gaussian field into gas: r density, g brightness (T⁴), b thickness.
const unroll = E.shader('hole.unroll', `
  #include <holeStir>
  in vec2 uv; out vec4 o; uniform sampler2D uState; uniform float uClock;
  vec4 row(float turn, int j){ return textureLod(uState, vec2(turn - texelFetch(uRing, ivec2(j, 0), 0).x, (float(j) + 0.5)/uGrid.y), 0.0); }
  vec4 field(float turn, float y){
    y = clamp(y, 0.5, uGrid.y - 0.5) - 0.5; int j = int(y);
    return mix(row(turn, j), row(turn, min(j + 1, int(uGrid.y) - 1)), y - float(j));
  }
  // How the field moves is physics; how it is made to look like gas, all of what follows, is taste.
  void main(){
    vec4 q = field(uv.x, gl_FragCoord.y), w = field(uv.x + 0.004*q.y, gl_FragCoord.y + 0.0012*uGrid.y*q.x);      // the larger eddies bend the smaller
    vec4 hair = hairs(w, 0.5*fwidth(w) + 1e-3);
    float r = radiusOf(uv.y), bundle = 0.6*w.x + 0.5*w.y, strand = hair.y*(0.45 + 0.55*hair.z) + 0.45*hair.z*(0.5 + hair.w) + 0.4*hair.w;
    // Two trailing arms, imposed; at 7.5 s of the film one of them stands in front of the hole and lights the near edge of the disc.
    float wave = cos(2.0*(TAU*uv.x + 3.3*log(r) + 0.35*q.x - 0.012*uClock) + 2.8), arm = wave*(0.75 + 0.35*abs(wave));
    // Each strand frays at a radius of its own, near 13, and fades from there on.
    float end = 13.0 + 1.8*clamp(bundle + 0.5*wave, -1.5, 1.2) + min(strand, 1.0) - 0.35, torn = exp(-pow(r/end, 9.0));
    float density = torn*exp(0.6*bundle + 0.5*arm + 1.0)*(0.7 + 0.9*strand);
    float light = exp(0.85*bundle + 0.8*arm - 0.45)*(0.55 + 1.05*strand*strand)*mix(1.0, 0.25, smoothstep(12.0, RIM, r));
    o = vec4(density, light, clamp(0.7 + 0.14*bundle + 0.3*strand, 0.35, 1.7), 1.0);
  }`);

/* ── the hole's own numbers ───────────────────────────────────────────────── */
const bisect = (f, lo, hi) => {                                    // f > 0 at lo, f < 0 at hi
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; f(mid) > 0 ? lo = mid : hi = mid; }
  return (lo + hi) / 2;
};
const kerr = {
  // The functions Σ, Δ and A of the metric at radius r and cos θ = c.
  metric(r, c, a) { const S = r * r + a * a * c * c, D = r * r - 2 * r + a * a; return { S, D, A: (r * r + a * a) ** 2 - a * a * D * (1 - c * c) }; },
  // Circular orbits: the innermost stable one, angular velocity, energy and angular momentum (Bardeen, Press & Teukolsky 1972).
  isco(a) {
    const p = 1 + Math.cbrt(1 - a * a) * (Math.cbrt(1 + a) + Math.cbrt(1 - a)), q = Math.sqrt(3 * a * a + p * p);
    return 3 + q - Math.sqrt(Math.max(0, (3 - p) * (3 + p + 2 * q)));
  },
  omega: (r, a) => 1 / (r ** 1.5 + a),
  orbit(r, a) {
    const w = r ** -1.5, N = Math.sqrt(1 - 3 / r + 2 * a * w);
    return { E: (1 - 2 / r + a * w) / N, L: Math.sqrt(r) * (1 - 2 * a * w + a * a / r / r) / N };
  },
  // Flux of a thin disc with no torque at its inner edge (Page & Thorne 1974, eq. 15n), plus the light of a small magnetic torque there
  // (Agol & Krolik 2000).
  flux(r, a, torque = 0.012) {
    a = Math.max(a, 1e-5);
    const x = Math.sqrt(r), rI = kerr.isco(a), x0 = Math.sqrt(rI), t = Math.acos(a) / 3, C = r => 1 - 3 / r + 2 * a * r ** -1.5;
    const X = [2 * Math.cos(t - Math.PI / 3), 2 * Math.cos(t + Math.PI / 3), -2 * Math.cos(t)];
    let sum = x - x0 - 1.5 * a * Math.log(x / x0);
    X.forEach((p, i) => { const q = X[(i + 1) % 3], z = X[(i + 2) % 3]; sum -= 3 * (p - a) ** 2 / (p * (p - q) * (p - z)) * Math.log((x - p) / (x0 - p)); });
    return sum / (r * r * (x ** 3 - 3 * x + 2 * a)) + torque * rI ** 1.5 * Math.sqrt(Math.max(C(rI), 0)) / (C(r) * r ** 3.5);
  },
  // Light can circle the hole at constant radius q, between that of the orbit in the plane with the spin (1) and that against it (−1). Such a
  // photon has these constants of the motion (Bardeen 1973, Teo 2003), and the same constants outline the shadow.
  lightOrbit: (sense, a) => 2 * (1 + Math.cos(2 / 3 * Math.acos(-sense * a))),
  lambda: (q, a) => -(q ** 3 - 3 * q * q + a * a * q + a * a) / (a * (q - 1)),
  eta: (q, a) => q ** 3 * (4 * a * a - q * (q - 3) ** 2) / (a * a * (q - 1) ** 2),
  // The edge of the shadow as n directions in the camera's own frame.
  criticalCurve(a, eye, n) {
    a = Math.max(a, 1e-3);
    const r = V.len(eye), R = V.mul(eye, 1 / r), c = R[1], s = Math.max(Math.sqrt(1 - c * c), 1e-7), { S, D, A } = kerr.metric(r, c, a);
    const P = [R[2] / s, 0, -R[0] / s], T = V.cross(P, R);         // unit vectors along φ and θ
    const lam = q => kerr.lambda(q, a), polar = q => kerr.eta(q, a) + a * a * c * c - (lam(q) * c / s) ** 2;       // polar: θ′², not negative in view
    const pro = kerr.lightOrbit(1, a), retro = kerr.lightOrbit(-1, a), axial = bisect(lam, pro, retro);
    const first = polar(pro) > 0 ? pro : bisect(polar, axial, pro), last = polar(retro) > 0 ? retro : bisect(polar, axial, retro);
    return Array.from({ length: n }, (_, i) => {
      const x = i / n * TAU, q = (first + last) / 2 - (last - first) / 2 * Math.cos(x), l = lam(q), K = kerr.eta(q, a) + (l - a) ** 2;
      const energy = Math.sqrt(D * S / A) / (1 - 2 * a * r / A * l), side = Math.sign(Math.sin(x));                // as the camera measures it
      const along = Math.sqrt(Math.max((r * r + a * a - a * l) ** 2 - D * K, 0)) * energy / Math.sqrt(S * D);
      const down = side * Math.sqrt(Math.max(polar(q), 0)) * energy / Math.sqrt(S), round = l * energy / (Math.sqrt(A / S) * s);
      return V.norm(V.mul(V.add(V.add(V.mul(R, along), V.mul(T, down)), V.mul(P, round)), -1));
    });
  },
  // Its angular radius from a point on the axis, where it is a circle.
  polarRadius(a, r) {
    a = Math.max(a, 1e-3);
    const q = bisect(q => kerr.lambda(q, a), kerr.lightOrbit(1, a), kerr.lightOrbit(-1, a)), { D } = kerr.metric(r, 1, a);
    return Math.asin(Math.sqrt((kerr.eta(q, a) + a * a) * D) / (r * r + a * a));
  },
};

/* ── the disc ─────────────────────────────────────────────────────────────── */
let G, stage;                                                      // what lasts as long as the page; what begins anew whenever the act is entered
const radiusOf = row => R_IN * Math.exp(SPAN * row);
const hottest = a => { let f = 0; for (let r = kerr.isco(a) * 1.001; r < 40; r *= 1.01) f = Math.max(f, kerr.flux(r, a)); return f; };
const FEED = hottest(SPIN);                                        // gas arrives at one rate whatever the spin: a fast hole wrings more light from it
const LIT = r => 5 / (r * r + 60);                                 // heating of the outer disc by light from the inner one (Dubus et al. 1999, C ≈ 0.005)
const HOT = (1 + LIT(kerr.isco(SPIN))) ** 0.25;                     // the hottest gas of the film's disc, as setSpin() reckons it
const DRIFT = 0.003;                                               // how fast gas seeps inwards before it starts to fall

// The disc of a hole of spin a: mean temperature, depth and thickness of the gas in each row of the map, and how the row turns.
const setSpin = a => {
  const n = G.rows, rI = kerr.isco(a), W = kerr.omega(rI, a), { E: e, L: l } = kerr.orbit(rI, a), profile = new Float32Array(n * 4);
  const fall = r => Math.sqrt(2 / (3 * rI)) * (rI / r - 1) ** 1.5, edge = Math.log(rI / R_IN) / SPAN;        // speed inside the ISCO; row of the ISCO
  let twist = 0;
  for (let i = n - 1; i >= 0; i--) {
    const v = (i + 0.5) / n, r = radiusOf(v), inside = r < rI, { D, A } = kerr.metric(r, 0, a);
    // Inside the ISCO the flow is a steady fall: streams keep the pattern they left with, wound into a fixed spiral φ(r) − Ω_isco t(r).
    if (inside && D > 0) {
      const time = (A * e - 2 * a * r * l) / (r * r * D), angle = (2 * a * e / r + (1 - 2 / r) * l) / D;
      twist += (radiusOf(v + 1 / n) - r) / (fall(r) + 0.02) * (angle - W * time);
    }
    G.twist[i] = clamp(twist, 0, 40) / TAU;
    G.rate[i] = G.ring[i * 4 + 1] = (inside ? W : kerr.omega(r, a)) / TAU;
    G.ring[i * 4 + 2] = SPAN / TAU * (inside ? edge + 0.35 * (v - edge) : v);              // on the scale of the azimuth, so that eddies start round
    // Close in, radiation holds the gas up: its depth grows as r^1.5 and its height, HEIGHT, is the same everywhere (Shakura & Sunyaev 1973,
    // zone a). Both taper at the rim. Inside the ISCO the same stream of gas thins as it speeds up.
    const glow = Math.max(kerr.flux(Math.max(r, rI * 1.0001), a), 0) / FEED + LIT(r);
    profile.set([
      glow ** 0.25 * (inside ? Math.sqrt(r / rI) : 1),
      0.082 * r ** 1.5 * (inside ? DRIFT / (fall(r) + DRIFT) : 1) * (1 - smooth(12, RIM, r)),
      HEIGHT / r * lerp(1, 0.2, smooth(8, 19, r)) * lerp(0.6, 1, smooth(1, 2.5, r / rI)),
    ], i * 4);
  }
  G.profile.upload(profile);
  Object.assign(G, { spin: a, isco: rI, plunge: [e, l], hot: (hottest(a) / FEED + LIT(rI)) ** 0.25 });
};
// Turn every row by its own orbit.
const turn = dt => {
  for (let i = 0; i < G.rows; i++) { const p = G.phase[i] + G.rate[i] * dt; G.phase[i] = p - Math.floor(p); G.ring[i * 4] = G.phase[i] + G.twist[i]; }
  G.ringTex.upload(G.ring);
};
const shifts = pick => Float32Array.from({ length: 8 }, pick);
// Let the gas flow for a time dt, and draw the map of it.
const flow = dt => {
  const pick = rng(++stage.frames), rows = { uRing: G.ringTex, uGrid: [G.cols, G.rows] };
  stage.clock += dt; turn(dt);
  E.pass(stir, { ...rows, uState: G.state.r, uGrain: G.noise, uDt: dt, uShift: shifts(pick) }, G.state.w); G.state.swap();
  E.pass(unroll, { ...rows, uState: G.state.r, uClock: stage.clock }, G.map); G.map.t.mip();
};

/* ── camera and exposure ──────────────────────────────────────────────────── */
// The film's clock, in GM/c³ per second, and the moment the hole has nothing left to eat. Seen from the axis, light from gas at 5 GM/c² arrives a
// second time 18.6 GM/c³ late, having gone half a turn further round the hole, and a third time 34.8 late, having gone a whole turn further. So the
// disc goes dark first; for two seconds its first echo hangs there alone, and fades while the clock slows; then only a ring thin as a hair is left.
const FALL = 25.3, rate = t => 6 + 2.6 * smooth(24.4, 25.6, t) - 5.4 * smooth(28.2, 29, t);
const elapsed = (a, b) => { let sum = 0; for (let i = 0; i < 64; i++) sum += rate(lerp(a, b, (i + 0.5) / 64)); return sum * (b - a) / 64; };
const END = 30;                                                    // distance of the last shot, from the axis
// A length for Sgr A*, whose 4.3 million suns (GRAVITY Collaboration 2022) make GM/c² 6.35 million km and GM/c³ 21 seconds.
const kilometres = r => r < 157 ? `${Number((6.35 * r).toPrecision(2))} million km` : `${(6.35e-3 * r).toFixed(1)} billion km`;
// The field of view that puts the last ring, which shines 0.3% outside the critical curve, at 0.30 of the height of the frame.
const endFov = a => 2 * Math.atan(1.003 * Math.tan(kerr.polarRadius(a, END)) / 0.6) / DEG;
// [seconds, [ln distance, degrees from the axis, azimuth in degrees, field of view, the hole's place in the frame x, y]]
const shot = path([
  [-1.5, [8.6, 84.6, -4.3, 38, 0, 0]],
  [0.3, [6.9, 84.7, -4, 38, 0, 0]],
  [2.3, [5.5, 85, -3, 38, 0, 0.02]],
  [4.6, [4.4, 86.4, -1, 37, 0, 0.06]],
  [8.6, [3.55, 86.6, 6, 34, 0, 0.10]],
  [12.6, [3.68, 70, 27, 36, 0, 0.07]],
  [17, [3.85, 50, 62, 36, -0.12, 0.05]],
  [20.6, [2.85, 71, 95, 49, 0.10, 0.09]],
  [23, [2.45, 82, 122, 57, 0.06, 0.12]],
  [25, [2.42, 83, 146, 57, -0.08, 0.10]],
  [26.8, [2.66, 70, 168, 49, -0.05, 0.05]],
  [28.6, [3.12, 28, 196, 38, 0, 0.01]],
  [30, [Math.log(END), 0.02, 212, 30, 0, 0]],
]);
const cruise = t => [3.6, 82 + 2.5 * Math.sin(t * 0.13), t * 1.2, 38, 0, 0.1];             // the same, for exploring
// The camera's settings: [exposure in stops, each of which doubles the light; strength of an amber filter; how much light scatters in the lens].
const film = path([
  [-1.5, [1.1, 0, 0]], [-0.4, [0.4, 0, 0]], [1, [0.1, 0, 0]],                              // among the stars
  [5.5, [3.1, -1.5, 1]], [9, [3, -1.5, 1]], [13, [1.6, -1.2, 1]], [17, [1.6, -1.2, 1]],    // the whole disc, on film balanced for lamps: a blue sky
  [21.5, [0.75, 1.1, 1]], [25, [0.6, 1.1, 1]], [26.3, [0.9, 0.9, 1]],                      // low over the gas
  [27.3, [2.2, 0.2, 1]], [28.6, [2.7, 0, 1]], [29.5, [3, 0, 0.3]], [30, [4.4, 0.3, 0]], [30.5, [5.76, 0.4, 0]],      // echoes
]);
const amber = k => [1, 1 - 0.22 * k, 1 - 0.5 * k];
// Where the camera is, with the viewer's drag. The film ends over the pole, so there the drag turns about the camera's own upright, not the axis.
const stand = (free, t) => {
  const [distance, inclination, azimuth] = (free ? cruise : shot)(t), th = inclination * DEG, ph = azimuth * DEG;
  const n = [Math.sin(th) * Math.sin(ph), Math.cos(th), Math.sin(th) * Math.cos(ph)];
  return E.orbit(V.mul(n, Math.exp(distance)), [0, 0, 0], free ? [0, 1, 0] : V.norm(V.cross(n, V.cross([0, 1, 0], n))));
};
// The camera, turned so that the hole stands at its place in the frame.
const frameHole = (free, t, W, H) => {
  const [, , , lens, x, y] = (free ? cruise : shot)(t), fov = free ? lens : lerp(lens, endFov(G.spin), smoother(28.4, 30, t));
  const eye = stand(free, t), n = V.norm(eye), side = V.norm(V.cross([0, 1, 0], n)), up = V.cross(n, side), k = V.len(eye) * Math.tan(fov * DEG / 2);
  return E.camera({ eye, target: V.add(V.mul(side, -x * k * W / H), V.mul(up, -y * k)), up, fov }, W, H);
};

// The critical curve on the screen: points in pixels, each with the outward normal there. Returns whether it is in view.
const CURVE = 256;
const drawCurve = (cam, fall, W, H) => {
  const n = V.norm(cam.eye), g = 1 / Math.sqrt(1 - fall * fall), { uCamX: X, uCamY: Y } = cam.u;
  const lean = d => { const v = V.dot(d, n); return V.add(d, V.mul(n, (g - 1) * v - g * fall)); };        // aberration
  const directions = kerr.criticalCurve(G.spin, cam.eye, CURVE).map(lean);
  const points = directions.map(d => {
    const z = V.dot(d, cam.fwd); return [(V.dot(d, X) / V.dot(X, X) / z + 1) * W / 2, (V.dot(d, Y) / V.dot(Y, Y) / z + 1) * H / 2];
  });
  const mid = [0, 1].map(k => points.reduce((sum, p) => sum + p[k], 0) / CURVE);
  points.forEach(([x, y], i) => {
    const p = points[(i + CURVE - 1) % CURVE], q = points[(i + 1) % CURVE], u = q[0] - p[0], v = q[1] - p[1];
    const l = Math.hypot(u, v) * (v * (x - mid[0]) < u * (y - mid[1]) ? -1 : 1) || 1;
    G.curve.set([x, y, v / l, -u / l], i * 4);
  });
  G.curveTex.upload(G.curve);
  return V.dot(directions[0], cam.fwd) > 0.2;
};
probe.apart = true;                              // nobody sees it: it works out numbers, for the checks and for the line below the picture
// Now and then, count the steps really taken, on a sparse sample of the same rays.
const countSteps = uniforms => {
  E.pass(probe, uniforms, G.sample);
  E.readAsync(G.sample).then(d => { let sum = 0; for (let i = 1; i < d.length; i += 4) sum += d[i]; stage.steps = sum / (d.length / 4); });
};

/* ── checks ───────────────────────────────────────────────────────────────── */
const FLOATS = Array(4).fill('rgba32f');
// Trace a w × h picture of a hole with the probe, in steps as long as this tier takes, and return its numbers. Per ray: [reached the stars, steps,
// crossings of the disc, drift of the constants], [radii of three crossings, redshift at the first], [direction in the sky, √K], [delay at three
// crossings, azimuth of the second]. half: half the width of the picture, in M.
const measure = ({ spin, distance, inclination, half, w, h, aside = 0 }) => {
  const th = inclination * DEG, eye = [0, distance * Math.cos(th), distance * Math.sin(th)], up = [0, Math.sin(th), -Math.cos(th)];
  const cam = E.camera({ eye, target: [aside, 0, 0], up, fov: 2 * Math.atan(half * h / w / distance) / DEG }, w, h);
  const isco = kerr.isco(spin), { E: e, L: l } = kerr.orbit(isco, spin), T = E.target({ w, h, fmt: FLOATS, filter: 'nearest' });
  E.pass(probe, { ...cam.u, uSpin: spin, uIsco: isco, uPlunge: [e, l], uStep: TIERS[E.q].step, uBoost: [0, 0, 0] }, T);
  const [state, hits, sky, late] = [0, 1, 2, 3].map(attachment => E.read(T, { attachment })); T.free();
  const ray = (x, y) => V.norm(V.add(cam.fwd, V.add(V.mul(cam.u.uCamX, (x + 0.5) / w * 2 - 1), V.mul(cam.u.uCamY, (y + 0.5) / h * 2 - 1))));
  return { state, hits, sky, late, eye, ray };                         // ray: direction of the ray through the middle of a pixel
};
// An independent referee: Hamilton's equations in Cartesian Kerr-Schild coordinates, where nothing separates, in double precision. Returns where
// the light seen from eye in direction d has crossed the plane of the disc: [radius, azimuth, how long before it was seen].
const referee = (a, eye, d, crossings) => {
  const r = V.len(eye), n = V.mul(eye, 1 / r), c = n[1], s = Math.sqrt(1 - c * c), { S, D, A } = kerr.metric(r, c, a);
  const round = [n[2] / s, 0, -n[0] / s], down = V.cross(round, n);                        // unit vectors along φ and θ
  // The photon's energy, and its momentum along r, θ and φ in ingoing Kerr-Schild coordinates …
  const L = -Math.sqrt(A / S) * s * V.dot(d, round), en = Math.sqrt(D * S / A) + 2 * a * r / A * L;
  const p = [-Math.sqrt(S / D) * V.dot(d, n) + (2 * r * en - a * L) / D, -Math.sqrt(S) * V.dot(d, down), L];
  // … and along x, y and z, with z along the spin: the solution of three linear equations.
  const ph = Math.atan2(n[0], n[2]), C = Math.cos(ph), Q = Math.sin(ph), X = r * C - a * Q, Y = r * Q + a * C;
  const J = [[C * s, Q * s, c], [X * c, Y * c, -r * s], [-Y * s, X * s, 0]], det = m => V.dot(m[0], V.cross(m[1], m[2]));
  const P = [0, 1, 2].map(i => det(J.map((row, k) => row.map((x, j) => j === i ? p[k] : x))) / det(J));
  const radius = ([x, y, z]) => { const b = x * x + y * y + z * z - a * a; return Math.sqrt((b + Math.sqrt(b * b + 4 * a * a * z * z)) / 2); };
  // H = (p² − E² − f k²)/2: these are f and k, all that the hole adds.
  const pull = ([x, y, z, px, py, pz]) => {
    const R = radius([x, y, z]), w = R * R + a * a;
    return [2 * R ** 3 / (R ** 4 + a * a * z * z), en + (R * x + a * y) / w * px + (R * y - a * x) / w * py + z / R * pz];
  };
  const H = q => { const [f, k] = pull(q); return (q[3] ** 2 + q[4] ** 2 + q[5] ** 2 - en * en - f * k * k) / 2; };
  const partial = (q, i) => { const e = 1e-5 * (1 + Math.abs(q[i])), at = e => H(q.map((x, j) => j === i ? x + e : x)); return (at(e) - at(-e)) / (2 * e); };
  const rates = q => {                                             // backwards in time: x′ = −∂H/∂p, p′ = ∂H/∂x; and the time that takes
    const [f, k] = pull(q); return [3, 4, 5, 0, 1, 2].map(i => i < 3 ? partial(q, i) : -partial(q, i)).concat(en + f * k);
  };
  // Azimuth and time run ahead of Boyer and Lindquist's by ∫a/Δ dr and ∫2r/Δ dr.
  const hi = 1 + Math.sqrt(1 - a * a), lo = 2 - hi, turn = R => a / (hi - lo) * Math.log((R - hi) / (R - lo));
  const lag = R => 2 / (hi - lo) * (hi * Math.log(R - hi) - lo * Math.log(R - lo));
  const found = []; let q = [X * s, Y * s, r * c, ...P, 0];
  for (let i = 0; i < 40000 && found.length < crossings; i++) {                            // Runge-Kutta, fourth order
    const R = radius(q), h = 0.012 * R / en, go = (k, f) => q.map((x, j) => x + f * k[j]);
    const k1 = rates(q), k2 = rates(go(k1, h / 2)), k3 = rates(go(k2, h / 2)), k4 = rates(go(k3, h));
    const next = q.map((x, j) => x + h / 6 * (k1[j] + 2 * k2[j] + 2 * k3[j] + k4[j]));
    if (q[2] * next[2] < 0) {
      const m = q.map((x, j) => lerp(x, next[j], q[2] / (q[2] - next[2]))), R = radius(m);
      found.push([R, Math.atan2(m[1], m[0]) - Math.atan2(a, R) - turn(R) + turn(r), m[6] + lag(R) - lag(r)]);
    }
    q = next; if (R > 60 && i > 100 || R < hi + 0.01) break;
  }
  return found;
};
// Stir one tile of the field, every row turning as a circular orbit at r = 5 does, and see how much of it is left after 9 radians, sixteen times over.
// Differences between neighbours bring out the finest structure, of which there is most to average.
const eddyLife = () => {
  const w = 256, h = 64, turns = kerr.omega(5, SPIN) / TAU, dt = 0.2, steps = Math.round(9 / (TAU * turns * dt)), pick = rng(5);
  const uRing = E.tex({ w: h + 1, h: 1, fmt: 'rgba32f', filter: 'nearest' }), field = E.pair({ w, h, fmt: 'rgba16f', wrap: 'repeat' });
  uRing.upload(Float32Array.from({ length: (h + 1) * 4 }, (_, i) => [0, turns, (i >> 2) / h / TILES[3][1], 0][i & 3]));
  const rows = { uGrain: G.noise, uRing, uGrid: [w, 2048] };
  E.pass(seed, rows, field.w); field.swap();
  let was = E.read(field.r), ab = 0, aa = 0, bb = 0;
  for (let spell = 0; spell < 16; spell++) {
    for (let i = 0; i < steps; i++) { E.pass(stir, { ...rows, uState: field.r, uDt: dt, uShift: shifts(pick) }, field.w); field.swap(); }
    const now = E.read(field.r);
    for (let i = 7; i < now.length; i += 4) { const a = was[i] - was[i - 4], b = now[i] - now[i - 4]; ab += a * b; aa += a * a; bb += b * b; } was = now;
  }
  field.free(); uRing.free();
  return -steps * dt * TAU * turns / Math.log(ab / Math.sqrt(aa * bb));
};
const FAR = Math.sqrt(1 - 2 / 2000);                               // an observer at 2000 M is not quite at infinity: angles are smaller by this
const dilation = (r, a, W) => (1 - 2 / r + 4 * a / r * W - (r * r + a * a + 2 * a * a / r) * W * W) ** -0.5;
// The error of a fourth-order step grows as its fourth power, and the lower tiers take longer steps: so what is allowed grows with it.
const slack = 1e-3 * (TIERS[E.q].step / 0.2) ** 4;
const tests = [
  { name: 'Diameter of the shadow, no spin', source: 'Exact: 2√27 GM/c² (Hilbert 1917, Synge 1966)', unit: 'M', expect: 2 * Math.sqrt(27), tol: 0.001,
    async run() {
      const { state } = measure({ spin: 0, distance: 2000, inclination: 60, half: 7, w: 512, h: 512 });
      let dark = 0; for (let i = 0; i < state.length; i += 4) dark += 1 - state[i];
      return 2 * Math.sqrt(dark / Math.PI) * 14 / 512 / FAR;
    } },
  ...[[SPIN, 'approaching', 1], [SPIN, 'receding', -1], [0.94, 'approaching', 1], [0.94, 'receding', -1]].map(([spin, side, k]) => ({
    name: `Edge of the shadow, spin ${spin}, ${side} side`, source: 'Bardeen 1973: r = 2M[1 + cos(⅔ arccos ∓a)], b = 3√(Mr) ∓ a', unit: 'M', tol: 0.002,
    expect: 3 * Math.sqrt(kerr.lightOrbit(k, spin)) - k * spin,
    async run() {
      const w = 4096, { state } = measure({ spin, distance: 2000, inclination: 90, half: 8, w, h: 6 }), row = 3 * w;
      let dark = 0; for (let i = 0; i < w / 2; i++) dark += 1 - state[(row + (k > 0 ? i : w - 1 - i)) * 4];
      return dark * 16 / w / FAR;
    } })),
  { name: 'Bending of a ray passing at 100 M', unit: 'rad', expect: 4e-2 + 15 * Math.PI / 4 * 1e-4 + 128 / 3 * 1e-6, tol: 0.002,
    source: '4M/b + (15π/4)(M/b)² (Epstein & Shapiro 1980) + (128/3)(M/b)³ (Keeton & Petters 2005)',
    async run() {
      const { sky, ray } = measure({ spin: 0, distance: 20000, inclination: 90, half: 0.01, w: 4, h: 4, aside: 100.005 }), i = (2 * 4 + 1) * 4;
      return V.len(V.cross(ray(1, 2), [sky[i], sky[i + 1], sky[i + 2]])) * sky[i + 3] / 100;      // the angle, for a ray at exactly 100 M
    } },
  { name: 'Outermost ray that crosses the plane of the disc twice, no spin, face on', source: 'Gralla, Holz & Wald 2019: 6.17 GM/c²', unit: 'M',
    expect: 6.17, abs: 0.01,
    async run() {
      const w = 4096, { state } = measure({ spin: 0, distance: 20000, inclination: 0.001, half: 7, w, h: 2 });
      let last = 0; for (let i = w / 2; i < w; i++) if (state[i * 4 + 2] > 1.5) last = i + 1 - w / 2;
      return last * 14 / w;
    } },
  { name: 'Delay between two images: half a turn of light round a hole without spin', unit: 'GM/c³', expect: 3 * Math.sqrt(3) * Math.PI, tol: 0.002,
    source: 'Exact: light circles at 3 GM/c², once in 6√3π GM/c³ (Synge 1966)',
    async run() {                                                  // from the ray that crosses the disc twice running at one radius
      const { state, hits, late } = measure({ spin: 0, distance: 30, inclination: 0.02, half: 0.02, w: 512, h: 2, aside: 5.0915 });
      let best = [Infinity]; for (let i = 0; i < hits.length; i += 4) if (state[i + 2] > 2.5) {
        const gap = Math.abs(hits[i + 2] - hits[i + 1]); if (gap < best[0]) best = [gap, late[i + 2] - late[i + 1]];
      }
      return best[1];
    } },
  { name: 'Where and when light struck the disc, the worst of sixteen rays', expect: 0, abs: slack,
    source: 'Double-precision Hamiltonian integration in Kerr-Schild coordinates (radius and time relative, azimuth in radians)',
    async run() {
      let worst = 0;
      for (const spin of [SPIN, 0.94]) {
        const { state, hits, late, eye, ray } = measure({ spin, distance: 30, inclination: 80, half: 18, w: 64, h: 32 });
        for (const [x, y] of [[8, 17], [14, 20], [20, 24], [31, 28], [40, 22], [45, 13], [33, 5], [22, 7]]) {
          const i = (y * 64 + x) * 4;
          const known = referee(spin, eye, ray(x, y), 2); if (known.length !== Math.min(state[i + 2], 2)) worst = 1;      // one of them has missed an image
          known.forEach(([r, azimuth, time], k) => {
            if (r > RIM) return;                                   // no gas there, so no image either
            const taken = late[i + k] + 30 + 2 * Math.log(30), round = k * 2 * Math.sin((late[i + 3] - azimuth) / 2);
            worst = Math.max(worst, Math.abs(hits[i + k] / r - 1), Math.abs(taken / time - 1), Math.abs(round));
          });
        }
      }
      return worst;
    } },
  { name: 'Drift of the energy and Carter constants along 65,536 rays', source: 'Conserved exactly by the metric (Carter 1968)', expect: 0, abs: slack,
    async run() {
      return Math.max(...[SPIN, 0.94].map(spin => {
        const { state } = measure({ spin, distance: 30, inclination: 80, half: 18, w: 256, h: 128 }); let worst = 0, met = 0;
        for (let i = 0; i < state.length; i += 4) { met += state[i + 2] > 0; worst = Math.max(worst, state[i + 3]); }
        return met > state.length / 16 ? worst : 1;                // it is measured where a ray meets the disc
      }));
    } },
  { name: 'Time dilation of gas at the ISCO, from its redshift seen face-on', source: 'uᵗ = (−g_tt − 2Ω g_tφ − Ω² g_φφ)^−½ from the Kerr metric', tol: 0.001,
    expect: dilation(kerr.isco(SPIN), SPIN, kerr.omega(kerr.isco(SPIN), SPIN)),
    async run() {                                                  // extrapolated to the ISCO from the two rays that strike the gas nearest to it
      const { hits } = measure({ spin: SPIN, distance: 20000, inclination: 0.001, half: 6, w: 2048, h: 2 }), rI = kerr.isco(SPIN), found = [];
      for (let i = 0; i < hits.length; i += 4) if (hits[i] > rI) found.push([hits[i] - rI, 1 / hits[i + 3]]);
      found.sort((p, q) => p[0] - q[0]);
      const p = found[0], q = found.find(q => q[0] - p[0] > 1e-3);
      return lerp(p[1], q[1], -p[0] / (q[0] - p[0]));
    } },
  { name: 'Light of the disc from the ISCO to 30 M: closed form against integral', expect: 0, abs: 1e-3,
    source: 'Page & Thorne 1974: F ∝ −Ω′ ∫(E − ΩL) L′ dr / r(E − ΩL)² (largest relative difference)',
    async run() {
      const a = SPIN, n = 20000, rI = kerr.isco(a), at = i => rI * (30 / rI) ** (i / n); let sum = 0, worst = 0;
      for (let i = 0; i < n; i++) {
        const p = at(i), q = at(i + 1), r = (p + q) / 2, { E: e, L: l } = kerr.orbit(r, a), left = e - kerr.omega(r, a) * l;
        const part = left * (kerr.orbit(q, a).L - kerr.orbit(p, a).L), slope = (kerr.omega(q, a) - kerr.omega(p, a)) / (q - p);
        const flux = -slope * (sum + part / 2) / (r * left ** 2); sum += part;
        if (i > n / 100) worst = Math.max(worst, Math.abs(1.5 * kerr.flux(r, a, 0) / flux - 1));                // 3/2: the two leave out different constants
      }
      return worst;
    } },
  { name: 'Life of the finest eddies: how soon the turbulence forgets', source: `Uhlenbeck & Ornstein 1930: correlation falls as e^(−t/τ), here τ = ${LIFE[3]}`,
    unit: 'rad of orbit', expect: LIFE[3], tol: 0.05, run: async () => eddyLife() },
];

/* ── the act ──────────────────────────────────────────────────────────────── */
const scene = {
  controls: [
    { id: 'spin', label: 'Spin', min: 0, max: 0.998, step: 0.002, value: SPIN, unit: 'M' },
    { id: 'heat', label: 'Disc temperature', min: 2500, max: 12000, step: 100, value: HEAT, unit: 'K' },
    { id: 'disc', label: 'Disc', min: 0, max: 1, step: 0.01, value: 1 },
    { id: 'fall', label: 'Speed of your fall', min: 0, max: 0.9, step: 0.01, value: 0, unit: 'c' },
  ],
  actions: [
    { id: 'film', get label() { return stage?.film ? 'Back to physics' : 'Hollywood mode'; }, run() { stage.film = !stage.film; } },
    { id: 'contrast', get label() { return stage?.full ? 'Film contrast' : 'True contrast'; }, run() { stage.full = !stage.full; } },
    { id: 'curve', get label() { return stage?.curve ? 'Hide the curve' : 'Critical curve'; }, run() { stage.curve = !stage.curve; } },
  ],
  about: {
    title: 'A spinning black hole',
    eq: 'u″ = ½ dP/du,   P(u) = 1 + (a² − K)u² + 2(K − 2aλ + a²)u³ − a²ηu⁴',
    text: 'Every pixel follows light backwards until it meets gas, a star or the hole. The hole bends light, so the far side of the disc shows above and '
      + 'below it. Gas coming towards you looks brighter and whiter, gas going away dim and red. The thin ring is light that went round the hole first. '
      + 'The spin was set to 0.5: turn it up and the glowing gas covers that ring. The clumps are a random field carried round by the orbits, not a fluid '
      + 'simulation. The temperature was chosen for its colour: real gas this close in is far hotter. As on film, the contrast is lower than the true '
      + 'one. Sizes are for Sgr A*, 4.3 million suns.',
    refs: ['Carter 1968, Global structure of the Kerr family', 'Bardeen 1973, Timelike and null geodesics in the Kerr metric',
      'Page & Thorne 1974, Disk-accretion onto a black hole', 'Lee & Gammie 2021, Disks as inhomogeneous, anisotropic Gaussian random fields',
      'James et al. 2015, Gravitational lensing by spinning black holes in astrophysics, and in the movie Interstellar'],
  },
  post: { streakTint: [1, 0.6, 0.28], vignette: 0.2, ca: 0, contrast: 0.9, sat: 1.22 },
  tests,

  *init() {
    const tier = TIERS[E.q], [w, h] = tier.map, half = { fmt: 'rgba16f', wrap: 'repeat' };
    const bake = (program, o, uniforms = {}) => {                  // a picture that is drawn once and then sampled at every scale
      const T = E.target({ ...half, filter: 'mip', aniso: tier.aniso, ...o }); E.pass(program, uniforms, T); T.t.mip(); return T;
    };
    const glow = E.target({ w: 256, h: 1, fmt: 'rgba16f' }); E.pass(heat, {}, glow);
    G = {
      cols: w, rows: h, glow, noise: bake(grain, { w: 512, h: 512 }), sky: bake(panorama, { w: tier.sky, h: tier.sky / 2 }),
      crowd: bake(crowd, { w: tier.stars, h: tier.stars, fmt: 'r11f' }, { uTile: tier.stars }),
      state: E.pair({ w, h, ...half }), start: E.target({ w, h, ...half }), map: E.target({ w, h, ...half, filter: 'mip', aniso: tier.aniso }),
      phase: new Float64Array(h), rate: new Float64Array(h), twist: new Float64Array(h),
      ring: new Float32Array(h * 4), ringTex: E.tex({ w: h, h: 1, fmt: 'rgba32f', filter: 'nearest' }), profile: E.tex({ w: h, h: 1 }),
      curve: new Float32Array(CURVE * 4), curveTex: E.tex({ w: CURVE, h: 1, fmt: 'rgba32f', filter: 'nearest' }),
      sample: E.target({ w: 96, h: 44, fmt: FLOATS, filter: 'nearest' }),
    };
    yield 0.3;
    setSpin(SPIN);
    const twist = G.twist.slice(); G.twist.fill(0); turn(0); G.twist.set(twist);           // the seed needs the infalling part before it is wound up
    E.pass(seed, { uGrain: G.noise, uRing: G.ringTex, uGrid: tier.map }, G.start);
    yield 1;
  },
  enter() {
    stage = {
      frames: 0, clock: 0, film: false, flat: 0, full: false, power: 2.8, curve: false,
      steps: 15, rays: 0, pace: 1 / 60, eye: [0, END, 0], fall: 0, starved: -1e9,          // for the facts on screen
    };
    G.phase.fill(0); turn(0);
    E.copy(G.start, G.state.w); G.state.swap();
  },
  frame(out, { W, H, t, dt, q, free, m }) {
    const { c } = scene, tier = TIERS[q];
    if (G.spin !== c.spin) setSpin(c.spin);
    flow((free ? 6 : rate(t)) * clamp(dt, 0, 0.05));
    const ease = Math.exp(-6 * dt);
    stage.flat = lerp(stage.film ? 1 : 0, stage.flat, ease); stage.power = lerp(stage.full ? 4 : 2.8, stage.power, ease);
    if (dt > 1e-3) stage.pace = lerp(dt, stage.pace, 0.95);                                   // a paused picture is redrawn with almost no time passed

    const cam = frameHole(free, t, W, H), distance = V.len(cam.eye), fall = free ? c.fall : 0;
    const starved = free ? -1e9 : elapsed(FALL, t);                // how long feeding has stopped
    Object.assign(stage, { eye: cam.eye, fall, starved, rays: W * H });
    // Left to itself the camera stops down for hot gas and near gas, and sees near gas in the same gold as the film does.
    const far = smooth(10, 32, distance), [stops, warm, glare] = free ? [lerp(0.8, 2.6, far) - 0.6 * Math.log2(G.hot), 1 - far, 1] : film(t);
    const exposure = 2 ** (stops + 0.3 * (stage.power - 2.8)) * (free ? (1 + 2 * (1 - c.disc)) * ((1 - fall) / (1 + fall)) ** 1.1 : 2 ** (0.08 * m.bass));
    Object.assign(scene.post, { bloom: lerp(0.11, 0.3, glare), bloomSpread: lerp(0.72, 0.45, glare), streak: 0.05 * glare });
    const rim = free ? 0 : 1 - smooth(-0.35, -0.05, t), lit = {
      ...cam.u, uPixel: 2 * Math.tan(cam.fov / 2) / H, uBoost: V.mul(cam.eye, -fall / distance), uExposure: V.mul(amber(warm), exposure),
      uSpin: c.spin, uIsco: G.isco, uPlunge: G.plunge, uStep: tier.step, uSamples: tier.samples,
      uGas: G.map, uProfile: G.profile, uHeat: G.glow, uGrain: G.noise, uSky: G.sky, uCrowd: G.crowd,
      uClock: stage.clock, uDrain: stage.clock - starved, uHot: c.heat / HOT, uPower: stage.power, uShine: (c.heat / HEAT) ** 0.7, uFilm: stage.flat,
      uDisc: c.disc, uStars: 0.35 * (free ? 1 : 1 - smooth(26.5, 30.2, t)),
      uGold: free ? 0 : 1 - smooth(0.2, 4, t), uHaze: free ? 0 : 0.6 * (1 - smooth(-1.5, 0.8, t)),
    };
    E.pass(image, { ...lit, uRim: rim }, out);

    const band = { uCurve: G.curveTex, uSize: [W, H], uCount: CURVE }, corners = 2 * CURVE + 2, strip = { mode: 'strip', blend: 'alpha' };
    if (drawCurve(cam, fall, W, H)) {
      const round = lit.uPixel * distance / (5.2 * TAU);           // 5.2 M: about the radius of the shadow
      E.points(ring, { ...lit, ...band, uHalf: 2.5, uRound: round, uRays: tier.rays }, corners, out, strip);
    }
    if (!free && t < 2.5) {
      const glow = 2 * exposure * (1 - smooth(-0.5, 2.5, t));
      E.points(stream, { ...cam.u, uWas: stand(free, t - 1 / 30), uSize: [W, H], uGlow: glow, uRim: rim }, STREAM * 6, out, { mode: 'triangles', blend: 'add' });
    }
    if (stage.curve) E.points(outline, { ...band, uHalf: 1.5 }, corners, out, strip);
    if (stage.frames % 30 === 1) countSteps(lit);
  },
  // At most four, the last of which gives way on a narrow screen. Once the disc itself has gone dark, what is left of it is late news.
  facts() {
    const { rays, steps, pace, eye, fall, starved } = stage, r = V.len(eye), { S, D, A } = kerr.metric(r, eye[1] / r, G.spin);
    const slow = 100 * (1 - Math.sqrt(S * D / A * (1 - fall * fall)));                     // the clock of the camera, against one far away
    return [`${(rays * steps / pace / 1e9).toFixed(1)} billion steps of light a second`,
      `Sgr A* ${kilometres(r)} away, your clock ${slow.toFixed(slow < 1 ? 1 : 0)}% slow`,
      starved > 16 ? 'light echoes, 7 and 12 minutes late'
        : scene.c.disc > 0 && `hottest gas shown at ${(100 * Math.round(scene.c.heat * G.hot / HOT / 100)).toLocaleString('en-US')} K`,
      `spin ${scene.c.spin}, innermost orbit ${kilometres(G.isco)}`].filter(Boolean);
  },
};
return scene;
});
