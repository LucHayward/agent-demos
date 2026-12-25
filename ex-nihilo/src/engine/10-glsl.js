/* ─────────────────────────────────────────────────────────────────────────────
   SHADER LIBRARY — pulled in with  #include <name>
   ───────────────────────────────────────────────────────────────────────────── */
E.glsl.common = `
#define PI 3.14159265358979
#define TAU 6.28318530717959
#define saturate(x) clamp(x, 0.0, 1.0)
float sq(float x){ return x*x; }
vec3 sq(vec3 x){ return x*x; }
float max3(vec3 v){ return max(v.x, max(v.y, v.z)); }
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
mat2 rot(float a){ float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
// PCG hashes (O'Neill 2014, in the forms of Jarzynski & Olano 2020): integer in, well-distributed, identical on every GPU (no sin()).
uint pcg(uint v){ uint s = v*747796405u + 2891336453u; uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
uvec2 pcg2(uvec2 v){ v = v*1664525u + 1013904223u; v.x += v.y*1664525u; v.y += v.x*1664525u; v ^= v >> 16u; v.x += v.y*1664525u; v.y += v.x*1664525u; v ^= v >> 16u; return v; }
uvec3 pcg3(uvec3 v){ v = v*1664525u + 1013904223u; v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y; v ^= v >> 16u; v.x += v.y*v.z; v.y += v.z*v.x; v.z += v.x*v.y; return v; }
#define U2F (1.0/4294967296.0)
float hash1(uint n){ return float(pcg(n)) * U2F; }
vec2  hash2(uint n){ return vec2(pcg2(uvec2(n, n ^ 0x5bd1e995u))) * U2F; }
vec3  hash3(uint n){ return vec3(pcg3(uvec3(n, n ^ 0x5bd1e995u, n + 0x9E3779B9u))) * U2F; }
vec4  hash4(uint n){ return vec4(hash3(n), hash1(n ^ 0xA511E9B3u)); }
float hash1(ivec2 p){ return float(pcg2(uvec2(p)).x) * U2F; }
vec2  hash2(ivec2 p){ return vec2(pcg2(uvec2(p))) * U2F; }
float hash1(ivec3 p){ return float(pcg3(uvec3(p)).x) * U2F; }
vec3  hash3(ivec3 p){ return vec3(pcg3(uvec3(p))) * U2F; }
vec3 onSphere(vec2 h){ float z = h.x*2.0 - 1.0, a = h.y*TAU, r = sqrt(max(0.0, 1.0 - z*z)); return vec3(r*cos(a), r*sin(a), z); }
// Interleaved gradient noise (Jimenez 2014): cheap, good for dithering ray-march start offsets.
float ign(vec2 px, float frame){ px += 5.588238 * mod(frame, 64.0); return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715)))); }
`;

// A turn by the golden angle. Points that wind outwards by it spread evenly, as the seeds of a sunflower do.
E.glsl.golden = 'const mat2 GOLDEN = mat2(-0.7373688, 0.6754903, -0.6754903, -0.7373688);';

E.glsl.noise = `
#include <common>
// Value noise, 0..1
float vnoise(vec3 x){
  ivec3 i = ivec3(floor(x)); vec3 f = fract(x); f = f*f*f*(f*(f*6.0 - 15.0) + 10.0);
  return mix(mix(mix(hash1(i), hash1(i+ivec3(1,0,0)), f.x), mix(hash1(i+ivec3(0,1,0)), hash1(i+ivec3(1,1,0)), f.x), f.y),
             mix(mix(hash1(i+ivec3(0,0,1)), hash1(i+ivec3(1,0,1)), f.x), mix(hash1(i+ivec3(0,1,1)), hash1(i+ivec3(1,1,1)), f.x), f.y), f.z);
}
float vnoise(vec2 x){
  ivec2 i = ivec2(floor(x)); vec2 f = fract(x); f = f*f*f*(f*(f*6.0 - 15.0) + 10.0);
  return mix(mix(hash1(i), hash1(i+ivec2(1,0)), f.x), mix(hash1(i+ivec2(0,1)), hash1(i+ivec2(1,1)), f.x), f.y);
}
// Value noise with analytic gradient (Quilez 2008): (value, d/dx, d/dy)
vec3 vnoised(vec2 x){
  ivec2 i = ivec2(floor(x)); vec2 f = fract(x), u = f*f*f*(f*(f*6.0 - 15.0) + 10.0), du = 30.0*f*f*(f*(f - 2.0) + 1.0);
  float a = hash1(i), b = hash1(i+ivec2(1,0)), c = hash1(i+ivec2(0,1)), d = hash1(i+ivec2(1,1));
  return vec3(a + (b-a)*u.x + (c-a)*u.y + (a-b-c+d)*u.x*u.y, du*(vec2(b-a, c-a) + (a-b-c+d)*u.yx));
}
// Gradient noise (Perlin 2002) with analytic gradient (Quilez 2017): (value, d/dxyz), roughly -1..1
vec3 _g3(ivec3 p){ return hash3(p)*2.0 - 1.0; }
vec4 gnoised(vec3 x){
  ivec3 i = ivec3(floor(x)); vec3 w = fract(x), u = w*w*w*(w*(w*6.0 - 15.0) + 10.0), du = 30.0*w*w*(w*(w - 2.0) + 1.0);
  vec3 ga=_g3(i), gb=_g3(i+ivec3(1,0,0)), gc=_g3(i+ivec3(0,1,0)), gd=_g3(i+ivec3(1,1,0)), ge=_g3(i+ivec3(0,0,1)), gf=_g3(i+ivec3(1,0,1)), gg=_g3(i+ivec3(0,1,1)), gh=_g3(i+ivec3(1,1,1));
  float va=dot(ga,w), vb=dot(gb,w-vec3(1,0,0)), vc=dot(gc,w-vec3(0,1,0)), vd=dot(gd,w-vec3(1,1,0)), ve=dot(ge,w-vec3(0,0,1)), vf=dot(gf,w-vec3(1,0,1)), vg=dot(gg,w-vec3(0,1,1)), vh=dot(gh,w-vec3(1));
  float v = va + u.x*(vb-va) + u.y*(vc-va) + u.z*(ve-va) + u.x*u.y*(va-vb-vc+vd) + u.y*u.z*(va-vc-ve+vg) + u.z*u.x*(va-vb-ve+vf) + u.x*u.y*u.z*(-va+vb+vc-vd+ve-vf-vg+vh);
  vec3 d = ga + u.x*(gb-ga) + u.y*(gc-ga) + u.z*(ge-ga) + u.x*u.y*(ga-gb-gc+gd) + u.y*u.z*(ga-gc-ge+gg) + u.z*u.x*(ga-gb-ge+gf) + u.x*u.y*u.z*(-ga+gb+gc-gd+ge-gf-gg+gh)
         + du*(vec3(vb-va, vc-va, ve-va) + u.yzx*vec3(va-vb-vc+vd, va-vc-ve+vg, va-vb-ve+vf) + u.zxy*vec3(va-vb-ve+vf, va-vb-vc+vd, va-vc-ve+vg) + u.yzx*u.zxy*(-va+vb+vc-vd+ve-vf-vg+vh));
  return vec4(v, d);
}
float gnoise(vec3 x){ return gnoised(x).x; }
const mat3 _R3 = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);   // rotate each octave to hide the lattice (Quilez)
float fbm(vec3 p, int oct){ float a = 0.5, s = 0.0, n = 0.0; for (int i = 0; i < oct; i++){ s += a*vnoise(p); n += a; p = _R3*p*2.02 + 7.13; a *= 0.5; } return s/n; }
float gfbm(vec3 p, int oct){ float a = 0.5, s = 0.0; for (int i = 0; i < oct; i++){ s += a*gnoise(p); p = _R3*p*2.02 + 7.13; a *= 0.5; } return s; }
float ridged(vec3 p, int oct){ float a = 0.5, s = 0.0, w = 1.0, n = 0.0; for (int i = 0; i < oct; i++){ float v = 1.0 - abs(gnoise(p))*1.6; v = v*v*w; w = saturate(v*1.6); s += a*v; n += a; p = _R3*p*2.05 + 3.7; a *= 0.5; } return s/n; }
// Cellular (Worley 1996, in Quilez's form): (distance to nearest, distance to second nearest)
vec2 worley(vec3 x){
  ivec3 p = ivec3(floor(x)); vec3 f = fract(x); vec2 d = vec2(8.0);
  for (int k=-1;k<=1;k++) for (int j=-1;j<=1;j++) for (int i=-1;i<=1;i++){
    ivec3 b = ivec3(i,j,k); vec3 r = vec3(b) - f + hash3(p + b); float q = dot(r,r);
    if (q < d.x){ d.y = d.x; d.x = q; } else if (q < d.y) d.y = q; }
  return sqrt(d);
}
`;

E.glsl.color = `
#include <common>
vec3 toLinear(vec3 c){ return mix(c/12.92, pow((c + 0.055)/1.055, vec3(2.4)), step(0.04045, c)); }
vec3 toSRGB(vec3 c){ c = max(c, 0.0); return mix(c*12.92, 1.055*pow(c, vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); }
// Linear-sRGB chromaticity of a black body, normalised so the brightest channel is 1. Fit of the CIE Planckian locus (Kang et al. 2002), 1667–25000 K.
vec3 blackbody(float T){
  T = clamp(T, 1000.0, 40000.0); float t = 1000.0/max(T, 1667.0), x, y;
  if (T < 4000.0) x = ((-0.2661239*t - 0.2343589)*t + 0.8776956)*t + 0.179910; else x = ((-3.0258469*t + 2.1070379)*t + 0.2226347)*t + 0.240390;
  if (T < 2222.0) y = ((-1.1063814*x - 1.34811020)*x + 2.18555832)*x - 0.20219683;
  else if (T < 4000.0) y = ((-0.9549476*x - 1.37418593)*x + 2.09137015)*x - 0.16748867;
  else y = ((3.0817580*x - 5.87338670)*x + 3.75112997)*x - 0.37001483;
  vec3 X = vec3(x/y, 1.0, (1.0 - x - y)/y);
  vec3 c = max(mat3(3.2404542,-0.9692660,0.0556434, -1.5371385,1.8760108,-0.2040259, -0.4985314,0.0415560,1.0572252)*X, 0.0);
  c /= max3(c);
  return c * smoothstep(700.0, 1700.0, T);
}
`;

E.glsl.camera = `
uniform vec3 uEye, uCamX, uCamY, uCamZ; uniform vec2 uJit;
vec3 cameraRay(vec2 uv){ vec2 p = uv*2.0 - 1.0 + uJit; return normalize(uCamZ + p.x*uCamX + p.y*uCamY); }
`;

E.glsl.sdf = `
// Distances to simple shapes, joined softly (Quilez 2008)
float sdCapsule(vec3 p, vec3 a, vec3 b, float r){ vec3 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba)/dot(ba, ba), 0.0, 1.0); return length(pa - ba*h) - r; }
float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.0)/k; return min(a, b) - h*h*h*k*(1.0/6.0); }
float smax(float a, float b, float k){ return -smin(-a, -b, k); }
vec2 raySphere(vec3 ro, vec3 rd, float r){ float b = dot(ro, rd), c = dot(ro, ro) - r*r, h = b*b - c; if (h < 0.0) return vec2(1e9, -1e9); h = sqrt(h); return vec2(-b - h, -b + h); }
vec2 rayBox(vec3 ro, vec3 ird, vec3 lo, vec3 hi){ vec3 a = (lo - ro)*ird, b = (hi - ro)*ird, n = min(a, b), f = max(a, b); return vec2(max(n.x, max(n.y, n.z)), min(f.x, min(f.y, f.z))); }
`;

// Light focused by a wavy surface: a ray through x lands at X = x − d ∇h(x), so its brightness is 1/|∂X/∂x|. It tiles.
E.glsl.ripples = `
#include <common>
float ripples(vec2 uv, float time){
  vec2 X = uv*TAU, x = X; vec3 H = vec3(0);                              // H: the surface's curvature, xx yy xy
  for (int j = 0; j < 4; j++){                                           // solve for the x that lands here
    vec2 slope = vec2(0); H = vec3(0);
    for (int i = 0; i < 11; i++){
      vec2 k = floor((hash2(uint(i) + 5u)*2.0 - 1.0)*6.0 + 0.5); if (dot(k, k) < 0.5) k = vec2(1, 2);
      float m = length(k), a = 0.30/(m*m + 1.5), s = dot(k, x) + sqrt(m)*time*0.8 + float(i)*2.4;
      slope -= a*k*sin(s); H -= a*vec3(k*k, k.x*k.y)*cos(s);
    }
    x = X + 0.6*slope;
  }
  H *= 0.6; return min(1.0/(abs((1.0 - H.x)*(1.0 - H.y) - H.z*H.z) + 0.08), 6.0)*0.62;
}
`;

// One stroke of lightning inside a cloud that is drawn as slices. It is computed in the plane of the picture, in heights of the picture.
E.glsl.lightning = `
#include <common>
#include <camera>
uniform vec3 uBolt;                                                      // how bright the channel is, how bright it makes the cloud, how far ahead it stands, m
float jagged(float y, float n, int seed){ y = (y + 5.0)*n; int i = int(y); return mix(hash1(ivec2(i, seed)), hash1(ivec2(i + 1, seed)), fract(y)) - 0.5; }
float bend(float y){ return 0.42*jagged(y, 1.6, 3) + 0.15*jagged(y, 4.7, 5); }                      // the way it takes, and that with all its corners
float stem(float y){ return bend(y) + 0.05*jagged(y, 13.0, 9) + 0.018*jagged(y, 41.0, 11); }
// How far q is from a branch that leaves the stem at a height, leans to one side, and gets thinner until it ends.
float branch(vec2 q, float height, float lean, float len, int seed){
  float down = height - q.y, k = down/len; if (k < 0.0 || k > 1.0) return 9.0;
  float x = stem(height) + lean*down + min(8.0*down, 1.0)*(0.10*jagged(down, 5.3, seed) + 0.05*jagged(down, 13.0, seed + 1) + 0.016*jagged(down, 41.0, seed + 2));
  return abs(q.x - x) + 0.0022*(1.0 + k) + 0.1*sq(max(k - 0.6, 0.0)/0.4);
}
vec2 stroke(vec2 uv){                                                    // how far away its nearest thread is, and the middle of it all
  if (uBolt.y == 0.0) return vec2(9);
  vec2 q = (uv - vec2(0.64, 0.5))*vec2(2.2, 1.0); float d = min(abs(q.x - stem(q.y)), branch(q, 0.31, 0.9, 0.34, 21));
  d = min(min(d, branch(q, 0.20, -0.8, 0.40, 33)), branch(q, 0.05, 1.1, 0.30, 45));
  return vec2(min(min(d, branch(q, -0.08, -0.7, 0.36, 57)), branch(q, -0.2, 0.8, 0.28, 69)), q.x - bend(q.y));
}
vec3 channel(vec2 far){ return uBolt.x*(vec3(7.0, 7.6, 9.0)*smoothstep(0.0050, 0.0006, far.x) + vec3(0.45, 0.56, 0.90)*exp(-far.x/0.012)); }
vec3 lightOf(vec2 far, float behind){                                    // what reaches the cloud, that many metres behind the channel
  float r = length(vec2(far.y*2.0*uBolt.z*length(uCamY), behind)); return uBolt.y*(2.6/(1.0 + sq(r/38.0)) + 0.1*exp(-r/260.0))*vec3(0.66, 0.78, 1.10);
}
`;

// Earth-like atmosphere: Rayleigh + Mie + ozone, with the numbers of Hillaire 2020 except where another source is named. Units: kilometres. Planet centred on the origin.
// Needs a transmittance table: see E.atmosphere().
E.glsl.atmosphere = `
#include <common>
#include <sdf>
#define ATM_RG 6360.0
#define ATM_RT 6460.0
// Rayleigh scattering, 1/km at 680/550/440 nm, from the refractive index of air (Peck & Reeder 1972).
#define ATM_BR vec3(4.848e-3, 11.49e-3, 28.75e-3)
const float ATM_BMS = 3.996e-3, ATM_BME = 4.440e-3;           // Mie scattering, extinction
const vec3  ATM_BO = vec3(0.650e-3, 1.881e-3, 0.085e-3);      // ozone absorption
uniform sampler2D uTransLUT, uMultiLUT;
// At h km above the ground: Rayleigh, Mie, ozone.
vec3 atmDensity(float h){ return vec3(exp(-h/8.43), exp(-h/1.2), max(0.0, 1.0 - abs(h - 25.0)/15.0)); }
vec3 atmExtinction(vec3 d){ return ATM_BR*d.x + ATM_BME*d.y + ATM_BO*d.z; }
float phaseR(float c){ return 3.0/(16.0*PI)*(1.0 + c*c); }
float phaseM(float c, float g){
  float g2 = g*g; return 3.0/(8.0*PI)*((1.0 - g2)*(1.0 + c*c))/((2.0 + g2)*pow(1.0 + g2 - 2.0*g*c, 1.5));
}
// Table parametrisation (Bruneton & Neyret 2008): u from the horizon distance, v from the altitude. The ends
// of both ranges sit on the centres of the outermost texels.
const vec2 ATM_LUT = vec2(256, 64);
vec2 atmUV(float r, float mu){
  float H = sqrt(ATM_RT*ATM_RT - ATM_RG*ATM_RG), rho = sqrt(max(r*r - ATM_RG*ATM_RG, 0.0));
  float disc = r*r*(mu*mu - 1.0) + ATM_RT*ATM_RT, d = max(0.0, -r*mu + sqrt(max(disc, 0.0)));
  float dmin = ATM_RT - r, dmax = rho + H;
  return (0.5 + vec2((d - dmin)/(dmax - dmin), rho/H)*(ATM_LUT - 1.0))/ATM_LUT;
}
// Sunlight reaching point p, including the planet's own shadow.
vec3 sunTransmittance(vec3 p, vec3 sun){
  float r = clamp(length(p), ATM_RG + 0.001, ATM_RT - 0.001), mu = dot(p, sun)/length(p);
  float muH = -sqrt(max(0.0, 1.0 - sq(ATM_RG/r)));
  // The sun's disc is ±0.0046 rad.
  return textureLod(uTransLUT, atmUV(r, mu), 0.0).rgb * smoothstep(-0.0046, 0.0046, mu - muH);
}
vec3 multiScatter(vec3 p, vec3 sun){
  float r = length(p); vec2 at = vec2(0.5 + 0.5*dot(p, sun)/r, saturate((r - ATM_RG)/(ATM_RT - ATM_RG)));
  return textureLod(uMultiLUT, at, 0.0).rgb;
}
// In-scattered light along a ray (unit solar irradiance) and what is left of the light behind it.
vec3 atmosphere(vec3 ro, vec3 rd, float tmin, float tmax, vec3 sun, int steps, float dither, out vec3 trans){
  trans = vec3(1.0); vec3 L = vec3(0.0);
  vec2 a = raySphere(ro, rd, ATM_RT); tmin = max(tmin, max(a.x, 0.0)); tmax = min(tmax, a.y);
  if (tmax <= tmin) return L;
  float c = dot(rd, sun), pr = phaseR(c), pm = phaseM(c, 0.8), prev = tmin;
  for (int i = 0; i < steps; i++){
    float x = (float(i) + 1.0)/float(steps), t1 = tmin + (tmax - tmin)*x*x;       // denser near the eye
    float dt = t1 - prev, t = prev + dt*mix(0.3, 0.7, dither); prev = t1;
    vec3 p = ro + rd*t, d = atmDensity(max(length(p) - ATM_RG, 0.0));
    vec3 ext = atmExtinction(d), st = exp(-ext*dt);
    vec3 sR = ATM_BR*d.x; float sM = ATM_BMS*d.y;
    vec3 S = sunTransmittance(p, sun)*(sR*pr + sM*pm) + multiScatter(p, sun)*(sR + sM);
    L += trans*(S - S*st)/max(ext, 1e-7); trans *= st;
  }
  return L;
}
vec3 sunDisc(vec3 rd, vec3 sun){                      // darker towards its limb, and of unit irradiance
  float x = acos(clamp(dot(rd, sun), -1.0, 1.0))/0.00465, mu = sqrt(max(0.0, 1.0 - x*x));
  return x < 1.0 ? pow(vec3(mu), vec3(0.40, 0.50, 0.65))*14700.0 : vec3(0);
}
`;

/* ── tables and textures shared by several scenes ─────────────────────────── */
E.initShared = () => {
  // 64×64 blue noise by void-and-cluster (Ulichney 1993): dithering with no visible structure.
  const N = 64, n = N * N, R = 6, sigma = 1.9, en = new Float64Array(n), on = new Uint8Array(n), rank = new Float32Array(n), r = rng(7);
  const ker = []; for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) ker.push([x, y, Math.exp(-(x * x + y * y) / (2 * sigma * sigma))]);
  const put = (i, s) => { on[i] = s > 0 ? 1 : 0; const x = i % N, y = i / N | 0; for (const [dx, dy, w] of ker) en[((y + dy + N) % N) * N + (x + dx + N) % N] += s * w; };
  const best = (want, sign) => { let b = -1, v = Infinity; for (let i = 0; i < n; i++) if (on[i] === want && sign * en[i] < v) { v = sign * en[i]; b = i; } return b; };
  const ones = Math.floor(n * 0.1);
  for (let k = 0; k < ones;) { const i = r.int(n); if (!on[i]) { put(i, 1); k++; } }
  for (let k = 0; k < 4000; k++) { const c = best(1, -1); put(c, -1); const v = best(0, 1); put(v, 1); if (v === c) break; }
  const on0 = on.slice(), en0 = en.slice();
  for (let k = ones - 1; k >= 0; k--) { const c = best(1, -1); put(c, -1); rank[c] = k; }
  on.set(on0); en.set(en0);
  for (let k = ones; k < n; k++) { const v = best(0, 1); put(v, 1); rank[v] = k; }
  E.blueNoise = E.tex({ w: N, h: N, fmt: 'r16f', filter: 'nearest', wrap: 'repeat', data: rank.map(x => (x + 0.5) / n) });
};
E.glsl.blue = `
uniform sampler2D uBlue; uniform float uFrame;
// Blue noise that also changes well over time (golden-ratio offsets).
float blue(vec2 px){ return fract(texelFetch(uBlue, ivec2(px) & 63, 0).r + 0.61803399*mod(uFrame, 64.0)); }
`;

// Builds the atmosphere tables once. Returns uniforms to spread into any pass that includes <atmosphere>.
E.atmosphere = (() => {
  let cached;
  const trans = E.shader('atm.transmittance', `
    #include <atmosphere>
    out vec4 o;
    void main(){
      vec2 x = (gl_FragCoord.xy - 0.5)/(ATM_LUT - 1.0);
      float H = sqrt(ATM_RT*ATM_RT - ATM_RG*ATM_RG), rho = H*x.y, r = sqrt(rho*rho + ATM_RG*ATM_RG), dmin = ATM_RT - r, dmax = rho + H, d = dmin + x.x*(dmax - dmin);
      float mu = d == 0.0 ? 1.0 : clamp((H*H - rho*rho - d*d)/(2.0*r*d), -1.0, 1.0); vec3 od = vec3(0);
      for (int i = 0; i < 64; i++){ float t = d*(float(i) + 0.5)/64.0; od += atmExtinction(atmDensity(sqrt(r*r + t*t + 2.0*r*mu*t) - ATM_RG))*d/64.0; }
      o = vec4(exp(-od), 1);
    }`);
  // Second and higher orders of scattering, treated as isotropic (Hillaire 2020).
  const multi = E.shader('atm.multiscatter', `
    #include <atmosphere>
    in vec2 uv; out vec4 o;
    void main(){
      float mu = uv.x*2.0 - 1.0, r = mix(ATM_RG + 0.01, ATM_RT - 0.01, uv.y); vec3 sun = vec3(sqrt(1.0 - mu*mu), mu, 0), ro = vec3(0, r, 0), L2 = vec3(0), f = vec3(0);
      for (int k = 0; k < 64; k++){
        vec3 rd = onSphere(vec2((float(k) + 0.5)/64.0, fract(float(k)*0.61803399)));
        vec2 g = raySphere(ro, rd, ATM_RG); float tmax = g.x > 0.0 && g.x < 1e8 ? g.x : raySphere(ro, rd, ATM_RT).y; vec3 T = vec3(1);
        for (int i = 0; i < 20; i++){ float dt = tmax/20.0; vec3 p = ro + rd*(float(i) + 0.5)*dt, d = atmDensity(length(p) - ATM_RG), e = atmExtinction(d), s = ATM_BR*d.x + ATM_BMS*d.y, st = exp(-e*dt), w = T*(1.0 - st)/max(e, 1e-7)*s;
          L2 += w*sunTransmittance(p, sun)/(4.0*PI); f += w; T *= st; }
        if (g.x > 0.0 && g.x < 1e8){ vec3 p = ro + rd*tmax; L2 += T*sunTransmittance(p, sun)*saturate(dot(normalize(p), sun))*0.1/PI; }   // light bounced off the ground
      }
      L2 /= 64.0; f /= 64.0; o = vec4(L2/(1.0 - f), 1);
    }`);
  const fill = () => { E.pass(trans, {}, cached.uTransLUT); E.pass(multi, { uTransLUT: cached.uTransLUT }, cached.uMultiLUT); };
  return Object.assign(() => {
    if (!cached) { cached = { uTransLUT: E.target({ w: 256, h: 64, fmt: 'rgba16f' }), uMultiLUT: E.target({ w: 64, h: 32, fmt: 'rgba16f' }) }; fill(); }
    return cached;
  }, { edited() { if (cached) fill(); } });                              // one of the two shaders was changed in the editor
})();
