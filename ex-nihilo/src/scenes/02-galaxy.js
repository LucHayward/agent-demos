/* ─────────────────────────────────────────────────────────────────────────────
   GALAXY — two spirals fall together, pass, throw out tails and merge.

   Restricted three-body dynamics (Toomre & Toomre 1972): each galaxy is a rigid
   bulge + Miyamoto–Nagai disc + Hernquist halo, the two centres follow their
   mutual orbit with Chandrasekhar's dynamical friction, and every particle feels
   both. Most particles are stars. Some are gas clouds, which also collide, collect
   in arms and form stars at the Kennicutt–Schmidt rate (in the tails, at a rate set
   by eye). The rest are the corners of a mesh: a cold disc is a sheet in phase space,
   and drawing the sheet itself (Abel, Hahn & Kaehler 2012) gives tails without
   grain. Where the mesh is torn or folded too finely, the stars carry the light.

   The picture is a light-transport calculation. Dust is summed from the eye in 16
   depth slices, so all starlight knows how much lies in front of it; extinction
   follows the R_V = 3.1 law of Cardelli, Clayton & Mathis (1989).

   Drawn, not simulated: the fine lanes close to a nucleus, the small disc of dust
   in the finished merger, the ripples and the grain of the gas, the patches in the
   blue light of discs and tails, the stars that streak past in the first and the
   last seconds, and the sky behind.
   Units: kpc, Myr, 10¹⁰ solar masses.
   ───────────────────────────────────────────────────────────────────────────── */
E.scene('galaxy', E => {
  const G = 0.044985;                                  // kpc³ Myr⁻² per 10¹⁰ M☉
  const NUC = { M: 0.12, b: 0.12 }, BULGE = { M: 0.85, b: 0.62 }, DISC = { M: 4.4, a: 3.0, b: 0.28 }, HALO = { M: 58, a: 17 };
  const MASS = NUC.M + BULGE.M + DISC.M + HALO.M;
  const GAS_MASS = 9e9;                                // M☉ of cold gas in the larger galaxy
  // Particles live in one texture, WIDTH to a row: rows of stars, then the corners of the mesh, then gas clouds. By quality tier.
  const [WIDTH, STARS, MESH, CLOUDS] = [[512, 256, 64, 128], [1024, 256, 128, 128], [1024, 512, 128, 256], [1024, 1024, 128, 512]][E.q];
  const ROWS = STARS + MESH + CLOUDS, nStar = WIDTH * STARS, nGas = WIDTH * CLOUDS, gasFirst = nStar + WIDTH * MESH;
  // Times in Myr, counted from the first close pass.
  const T0 = -300;                                     // start
  const QUIET = -150;                                  // last moment before the discs feel each other
  const STEP = 1;                                      // of the simulation
  const BIN = 7;                                       // between draws of the star-formation lottery
  const PATTERN = 110;                                 // life of a pattern of dust noise
  // Waves of extra gravity while the galaxies merge: wave vectors in rad/kpc (each pulls along its own), rad/Myr and rad. churn is their strength,
  // kpc/Myr², `since` Myr after the merger.
  const WAVES = { k: [[0.7, 0.1, 0.3], [-0.35, 0.25, 0.75], [0.2, -0.3, -0.95], [-0.6, -0.1, 0.55]], pace: [0.11, 0.13, -0.09, -0.12], phase: [0, 2, 4, 5] };
  const churn = since => 2e-3 * smooth(-60, 0, since) * smooth(150, 50, since);

  // Cardelli, Clayton & Mathis (1989), eqs. 1 and 3: A(λ)/A(V) in the optical for R_V = 3.1. Our R, G, B are the Johnson R, V, B bands.
  const poly = (c, y) => c.reduceRight((s, k) => s * y + k, 0);
  const extinction = microns => {
    const y = 1 / microns - 1.82;
    return poly([1, 0.17699, -0.50447, -0.02427, 0.72085, 0.01979, -0.7753, 0.32999], y) +
      poly([0, 1.41338, 2.28305, 1.07233, -5.38434, -0.62251, 5.3026, -2.09002], y) / 3.1;
  };
  const EXT = [0.70, 0.55, 0.44].map(extinction);

  /* ── shader chunks ──────────────────────────────────────────────────────── */
  const f = x => x.toFixed(8);
  E.glsl['galaxy-model'] = `
#include <common>
const float GN = ${f(G * NUC.M)}, BN = ${f(NUC.b)}, GB = ${f(G * BULGE.M)}, BB = ${f(BULGE.b)};
const float GD = ${f(G * DISC.M)}, DA = ${f(DISC.a)}, DB = ${f(DISC.b)}, HA = ${f(HALO.a)};
#define GH ${+f(G * HALO.M)}   // the dark matter: G times the mass of the halo, in kpc³/Myr²
float inv3(float x){ float s = inversesqrt(x); return s*s*s; }
// Acceleration at p from a galaxy with disc axis n. A galaxy of mass m is the same one scaled by s = √m,
// which keeps its surface density (and this function) unchanged.
vec3 pull(vec3 p, vec3 n, float s){
  p /= s;
  float z = dot(p, n), r2 = dot(p, p), R2 = max(r2 - z*z, 0.0), r = sqrt(r2 + 1e-8), B = sqrt(z*z + DB*DB);
  float S = GN*inv3(r2 + BN*BN) + GB*inv3(r2 + BB*BB) + GH/(r*sq(r + HA)), D = GD*inv3(R2 + sq(DA + B));
  return -p*(S + D) - n*(z*D*DA/B);
}
// In the plane of the disc: circular speed squared, angular speed, epicyclic frequency.
float vc2(float R){
  return R*R*(GN*inv3(R*R + BN*BN) + GB*inv3(R*R + BB*BB) + GD*inv3(R*R + sq(DA + DB))) + GH*R/sq(R + HA);
}
float omega(float R){ return sqrt(vc2(R))/R; }
float kappa(float R){
  float h = 0.02*R, a = vc2(R - h)/sq(R - h), b = vc2(R + h)/sq(R + h);
  return sqrt(max(R*(b - a)/(2.0*h) + 4.0*vc2(R)/(R*R), 1e-8));
}
void frame(vec3 n, out vec3 e1, out vec3 e2){
  e1 = normalize(cross(abs(n.y) < 0.99 ? vec3(0, 1, 0) : vec3(1, 0, 0), n)); e2 = cross(n, e1);
}
`;
  E.glsl['galaxy-id'] = `
#include <galaxy-model>
uniform int uFirst, uStride;
// Rows of stars, rows of mesh, first gas cloud.
const int WIDTH = ${WIDTH}, STARS = ${STARS}, MESH = ${MESH}, GAS_FIRST = ${gasFirst};
bool isGas(int i){ return i >= GAS_FIRST; }
int galaxyOf(int i){ return i % 3 == 2 ? 1 : 0; }
ivec2 texelOf(int i){ return ivec2(i % WIDTH, i / WIDTH); }
// A "quiet start": low-discrepancy positions (Roberts' R2 sequence, jittered) carry far less shot noise
// than random ones, and any prefix is as even as the whole.
vec2 quiet(int i){
  uint k = galaxyOf(i) == 0 ? uint(i/3)*2u + uint(i % 3) : uint(i/3);
  vec2 jitter = (hash2(uint(i) + 555u) - 0.5)*2.0/sqrt(float(WIDTH*STARS)/3.0);
  return fract(vec2(uvec2(k*3242174889u, k*2447445413u))*U2F + jitter);
}
// Radius, in scale lengths, that encloses a fraction u of an exponential disc: the inverse of
// u = 1 − (1 + x)exp(−x), by the series behind Stirling's formula. Good to 0.01 up to u = 0.96.
float enclosing(float u){
  float s = sqrt(-2.0*log(1.0 - u)); return s*(1.0 + s*(1.0/3.0 + s*(1.0/36.0 + s*(s/4320.0 - 1.0/270.0))));
}
const float STAR_H = 4.6, GAS_H = 6.5;                                // scale lengths of the particles
float starRadius(float u){ return enclosing(u*0.94)*STAR_H; }
float gasRadius(int i){ return enclosing(quiet(i).x*0.955)*GAS_H; }
// One star in eight belongs to the round stellar halo, not to the disc.
bool inHalo(int i){ return hash4(uint(i)).x < 0.12; }
// Light per star of the disc, old and young. Weighted by the stars' own profile, exp(−R/STAR_H), it falls
// off with scales of 3.2 and 7.5 kpc: discs grow from the inside out.
float oldLight(float R){ return 1.4*exp(R/STAR_H - R/3.2); }
const float BLUER = 1.5;              // young light of the intruder's disc, relative to the larger galaxy's
float youngLight(float R){ return 0.3*exp(R/STAR_H - R/7.5)*smoothstep(1.0, 5.0, R); }
// The share of the old stars' light that counts as young: they get bluer outwards.
float oldTint(float R){ return 0.5*saturate((R - 1.0)/11.0); }
// Dust per unit of gas falls outwards with the metals; the bulge is swept nearly clean.
float dustiness(float R){ return exp(-R/11.0)*(0.12 + 0.88*smoothstep(0.0, 4.5, R)); }
// Stars of a cold disc fill a two-dimensional sheet in phase space. Its corners, laid out by galaxy and
// angle (columns) and radius (rows), follow the
// same orbits as the stars. The columns start wound backwards by WOUND Myr of rotation, so that they are straight half-way through the encounter.
const float SHEET0 = 2.5, SHEET1 = 26.0, WOUND = 450.0;
const ivec2 SHEET = ivec2(WIDTH/2, MESH);
int sheetIndex(ivec2 t){ return (STARS + t.y)*WIDTH + t.x; }
float sheetRadius(int row){ return mix(SHEET0, SHEET1, (float(row) + 0.5)/float(SHEET.y)); }
// where star i, born at radius R, sits in the sheet
ivec2 sheetCell(int i, float R){
  ivec2 n = SHEET; float turn = fract(quiet(i).y + omega(R)*WOUND/TAU);
  return ivec2(int(turn*float(n.x)) + galaxyOf(i)*n.x, min(int((R - SHEET0)/(SHEET1 - SHEET0)*float(n.y)), n.y - 1));
}
`;
  // The gas also lives on a coarse 3D grid, stored as tiles of one texture: mass and momentum per cell.
  E.glsl['galaxy-grid'] = `
uniform ivec3 uCells; uniform ivec2 uTiles; uniform float uCell, uSigma;       // uSigma: M☉/pc² for one gas particle in a cell
vec3 toCell(vec3 p){ return p/uCell + 0.5*vec3(uCells); }
vec2 tileOf(float layer){ int l = int(layer); return vec2(l % uTiles.x, l / uTiles.x)*vec2(uCells.xz); }
bool offGrid(vec3 c){ return any(lessThan(c, vec3(1.5))) || any(greaterThan(c, vec3(uCells) - 1.5)); }
vec4 gridAt(sampler2D grid, vec3 p){
  vec3 c = toCell(p); if (offGrid(c)) return vec4(0);
  float y = c.y - 0.5, l = floor(y); vec2 size = vec2(uTiles*uCells.xz);
  return mix(textureLod(grid, (tileOf(l) + c.xz)/size, 0.0), textureLod(grid, (tileOf(l + 1.0) + c.xz)/size, 0.0), y - l);
}
float dusty(float sigma){ return smoothstep(0.5, 9.0, sigma); }                // thin gas is ionised and shows no dust lanes
float threshold(float sigma){ return smoothstep(6.0, 14.0, sigma); }           // no stars form in thin gas (Kennicutt 1989)
`;
  E.glsl['galaxy-view'] = `
uniform sampler2D uPos, uVel, uKernel; uniform mat4 uVP; uniform vec3 uEye;
uniform vec2 uPad, uLum, uNear;                                                // uLum: light per particle of either galaxy
uniform float uPix, uAgo, uFar;                                                // kpc per pixel at 1 kpc; Myr since the last step, ≤ 0; distance of the galaxies
const vec4 GONE = vec4(2, 2, 2, 1);
// The simulation takes fixed steps; between them particles coast along their velocity.
void particle(int i, out vec4 P, out vec4 V){
  ivec2 t = texelOf(i); P = texelFetch(uPos, t, 0); V = texelFetch(uVel, t, 0); P.xyz += V.xyz*uAgo; if (isGas(i)) P.w += uAgo;
}
float seen(float d){ return smoothstep(uNear.x, uNear.y, d); }                 // particles fade in front of the lens
// A particle is drawn as a disc that covers the picture together with its neighbours: uKernel holds that radius for stars (r) and gas (g). It is
// never narrower than a few hundredths of a kpc, and where particles crowd only a share is drawn, each brighter. want: radius in pixels; px: kpc per
// pixel. Returns (radius, peak of a unit of light, share).
vec3 splat(float want, float px, float least, float lo, float hi){
  float R = clamp(max(want, least/px), lo, hi), k = max(R*px, least); return vec3(R, 3.0/(PI*k*k), min(sq(want/R), 1.0));
}
vec2 screen(vec4 clip){ return clip.xy/clip.w*0.5 + 0.5; }
vec2 crowding(vec4 clip, float d){ return textureLod(uKernel, screen(clip), 0.0).rg*max(uFar/d, 1.0); }
// Starlight is kept in four bins by the share of the dust that lies in front of it: 0, ⅓, ⅔, 1. The dust itself is applied later, per pixel.
vec4 bins(float share){ return max(1.0 - abs(3.0*share - vec4(0, 1, 2, 3)), 0.0); }
`;
  // Layers of cold gas are rippled: the one around the Sun rides a wave 160 pc high (Alves et al. 2020). Ours start out flat, so their ripples are
  // drawn: noise at the place each cloud had when the pattern was laid down (see galaxy.record), like the texture of the dust. Seen edge-on, they
  // give a dust lane its ragged rim.
  E.glsl['galaxy-ripple'] = `
uniform sampler2D uMat, uNoise; uniform vec2 uMix;
vec4 birthplace(int i){ return texelFetch(uMat, texelOf(i - GAS_FIRST), 0); }
vec3 ripple(int i, vec3 n){
  vec4 m = birthplace(i)/7.0; return n*0.13*(uMix.x*textureLod(uNoise, m.xy, 2.5).r + uMix.y*textureLod(uNoise, m.zw + 0.37, 2.5).r);
}
`;
  // One shutter for everything that shines: what crosses the picture during the exposure is drawn out into an ellipse with the mean square length of
  // its streak, which tapers at both ends.
  E.glsl['galaxy-shutter'] = `
uniform mat4 uBefore; uniform vec2 uRes;                                       // the camera as the shutter opened; size of the picture in pixels
vec3 streak(vec3 p, vec4 clip){                                                // direction and length of the path, in pixels, of a star now at p
  vec4 was = uBefore*vec4(p, 1); vec2 v = (clip.xy/clip.w - was.xy/max(was.w, 1e-3))*0.5*uRes + vec2(1e-4, 0); float l = length(v);
  return vec3(v/l, min(l, 45.0));
}
vec4 centred(vec4 clip, vec3 s){ return vec4(clip.xy - s.xy*s.z/uRes*clip.w, clip.zw); }                          // the middle of the path
float drawnOut(vec3 s, float size2){ return sqrt(1.0 + s.z*s.z/(12.0*size2)); }  // how many times longer that makes an image of mean square width size2
vec2 unstreak(vec2 q, vec3 s, float k){ return vec2(dot(q, vec2(s.x, -s.y))/k, dot(q, s.yx)); }                   // back to where it was in that image
`;
  // Order along a ray, 0..16. It rises with depth, and fastest where the ray crosses the plane of either disc: that is where the dust is, and where
  // near and far stars must be told apart.
  E.glsl['galaxy-order'] = `
uniform vec3 uFwd, uC[2], uN[2]; uniform vec2 uS;                              // centres, axes and scales of the two galaxies
// For both discs at once: height above the plane, the same seen from the eye, depth behind the centre; and depth from the eye.
float order(vec2 height, vec2 side, vec2 beyond, float depth){
  vec2 x = (height*side/(abs(side) + 0.04*depth)/0.4 + beyond/14.0)/uS; x *= 4.0/(1.0 + abs(x)); return 8.0 + x.x + x.y;
}
float sliceOf(vec3 p){
  vec3 v = p - uEye, a = p - uC[0], b = p - uC[1];
  return order(vec2(dot(a, uN[0]), dot(b, uN[1])), vec2(dot(v, uN[0]), dot(v, uN[1])), vec2(dot(a, uFwd), dot(b, uFwd)), dot(v, uFwd));
}
`;
  E.glsl['galaxy-dust'] = `
uniform sampler2D uGrid; uniform float uDust, uSettled;                        // uSettled: 0 … 1 as the disc of galaxy-disc takes shape
// Clouds next to a nucleus show no dust: each would be a brown spot on the brightest part of the picture. A third of the gas sinks to within 300 pc of
// the merged nucleus, which is less than a cell of the grid. There it is part of the disc in closed form.
float unsettled(vec3 p){
  return smoothstep(0.2 + 0.3*uSettled, 0.8 + 0.2*uSettled, min(distance(p, uC[0])/uS.x, distance(p, uC[1])/uS.y));
}
// Dust carried by gas cloud i, as optical depth × kpc², where the gas around it has surface density sigma. The densest gas is clumpier than the grid
// can tell: it hides behind itself, and covers no more sky than THICK M☉/pc² would.
const float THICK = 22.0;
const float FAINT = 2e-4;                                                      // clouds of thin gas, dark and clear, are not worth drawing
float dustOf(int i, float sigma){ return uDust*uLum[galaxyOf(i)]*dustiness(gasRadius(i))*dusty(sigma)*min(THICK/max(sigma, 1.0), 1.0)/(1.0 + sq(sigma/350.0)); }
`;
  // A disc of dust in closed form, for close-ups of a nucleus, where too few particles are in view to paint one.
  E.glsl['galaxy-disc'] = `
uniform vec3 uDiscN[2]; uniform float uDisc, uDiscH;                           // axes; optical depth at the centre, face-on; scale length
float discDust(vec3 rd, out float far){
  float slope = dot(rd, uDiscN[0]) + 1e-6, R; far = dot(uC[0] - uEye, uDiscN[0])/slope; R = length(uEye + rd*far - uC[0]);
  return far > 0.0 ? uDisc*exp(-R/uDiscH)*dustiness(R)/max(abs(slope), 0.15) : 0.0;
}
`;
  E.glsl['galaxy-front'] = `
#include <galaxy-disc>
uniform sampler2D uSlice[4];                                                   // sixteen channels: optical depth from the eye to order 1, 2, … 16
vec4 quarter(int j, vec2 uv){
  if (j < 2) return j == 0 ? textureLod(uSlice[0], uv, 0.0) : textureLod(uSlice[1], uv, 0.0);
  return j == 2 ? textureLod(uSlice[2], uv, 0.0) : textureLod(uSlice[3], uv, 0.0);
}
// Optical depth between the eye and a particle at p, seen at uv; and right through.
vec2 frontDust(vec2 uv, vec3 p){
  float x = clamp(sliceOf(p), 0.0, 15.99); int i = int(x), c = i % 4; vec4 s = quarter(i/4, uv);
  float before = c > 0 ? s[c - 1] : i > 0 ? quarter(i/4 - 1, uv).w : 0.0; vec2 tau = vec2(mix(before, s[c], fract(x)), quarter(3, uv).w);
  if (uDisc > 0.0){ vec3 v = p - uEye; float far, d = discDust(normalize(v), far); tau += vec2(d*smoothstep(-3.0, 3.0, length(v) - far), d); }
  return tau;
}
float frontShare(vec2 uv, vec3 p){ vec2 tau = frontDust(uv, p); return clamp(tau.x/max(tau.y, 1e-4), 0.0, 1.0); }
`;

  /* ── simulation ─────────────────────────────────────────────────────────── */
  // A particle is two texels: position + (star: colour, 0 old … 1 young; gas: Myr since it last formed stars), velocity + (star: its light; gas: the
  // light of that young cluster).
  const init = E.shader('galaxy.init', `
#include <galaxy-id>
layout(location=0) out vec4 P; layout(location=1) out vec4 V;
uniform vec3 uC[2], uW[2], uN[2]; uniform vec2 uS; uniform float uStart;       // centres, their velocities, disc axes, scales; the moment, Myr
const float ARMS = 0.15, PITCH = 0.2967, UNWIND = ${f(-120 - T0)};             // the spiral: amplitude, pitch angle, and Myr until it is wound to that angle
float gauss(vec2 h){ return sqrt(-2.0*log(1.0 - h.x*0.999999))*cos(TAU*h.y); }
void main(){
  ivec2 t = ivec2(gl_FragCoord.xy), corner = t - ivec2(0, STARS); int i = t.y*WIDTH + t.x;
  bool gas = isGas(i), sheet = !gas && corner.y >= 0; int g = sheet ? t.x/SHEET.x : galaxyOf(i);
  vec4 h = hash4(uint(i)), h2 = hash4(uint(i) + 7777777u); vec3 p, v, e1, e2, n = uN[g]; float colour, light, turned = (uStart - ${f(T0)})/sqrt(uS[g]);
  frame(n, e1, e2);
  if (!gas && !sheet && inHalo(i)){
    // The stellar halo: a Plummer sphere of scale b, with the velocity dispersion that the Jeans equation asks for.
    const float b = 3.0; float r = min(b/sqrt(pow(max(h.z, 1e-5), -2.0/3.0) - 1.0 + 1e-4), 26.0), sum = 0.0, x = r;
    for (int j = 0; j < 24; j++){
      float d = 0.12*x + 0.02, y = x + 0.5*d;
      sum += pow(1.0 + sq(y/b), -2.5)*length(pull(vec3(y, 0, 0), vec3(0, 1, 0), 1.0))*d; x += d;
    }
    p = onSphere(h2.xy)*r; v = sqrt(sum/pow(1.0 + sq(r/b), -2.5))*vec3(gauss(h2.zw), gauss(hash2(uint(i) + 99u)), gauss(hash2(uint(i) + 1234567u)));
    colour = 0.0; light = 0.5;
  } else {
    // The disc, on epicycles. Lining up their phases along a logarithmic spiral makes nested, slowly turning ovals that crowd into two arms: a
    // kinematic density wave (Kalnajs 1973).
    // cold: how closely it follows the arms; hot: random motions, on or off; thick: scale height
    bool young = sheet || !gas && h.x > 0.62; vec2 u = quiet(i);
    float cold = gas ? 1.0 : young ? 0.95 : 0.6, hot = sheet ? 0.0 : 1.0, thick = gas ? 0.07 : young ? 0.12 : 0.3;
    float Rg = sheet ? sheetRadius(corner.y) : gas ? gasRadius(i) : starRadius(u.x), O = omega(Rg), K = kappa(Rg),
      phi = (sheet ? float(t.x)/float(SHEET.x)*TAU - O*WOUND : u.y*TAU) + O*turned;
    float arm = -log(max(Rg, 0.6)/5.0)/tan(PITCH) - (O - 0.5*K)*(UNWIND - turned), chi = 2.0*(phi - arm) + (gas ? 0.5 : 0.0),
      wave = cold*ARMS*Rg*smoothstep(1.0, 4.0, Rg);
    float jitter = hot*(gas ? 0.006 : (young ? 0.02 : 0.08)*exp(-Rg/9.0))/K;
    vec2 w = wave*vec2(-cos(chi), sin(chi)) + jitter*vec2(gauss(h2.zw), gauss(h2.xy));   // radial displacement, radial velocity/κ
    float R = max(Rg + w.x, 0.05), z = hot*thick*0.5*log((h.z + 1e-3)/(1.001 - h.z)),
      nu = sqrt(abs(pull(vec3(R, 0.05, 0), vec3(0, 1, 0), 1.0).y)/0.05); phi += 2.0*O/K*w.y/Rg;
    vec3 er = cos(phi)*e1 + sin(phi)*e2, ep = -sin(phi)*e1 + cos(phi)*e2;
    p = R*er + z*n; v = w.y*K*er + Rg*Rg*O/R*ep + n*(hot*nu*thick*0.7*gauss(hash2(uint(i) + 4242u)));
    colour = gas ? 1e4 : young ? 1.0 : oldTint(Rg); light = gas || sheet ? 0.0 : young ? youngLight(Rg)*(g == 1 ? BLUER : 1.0) : oldLight(Rg);
  }
  P = vec4(uC[g] + p*uS[g], colour); V = vec4(uW[g] + v*sqrt(uS[g]), light);
}`);
  const stepSource = `
#include <galaxy-id>
#include <galaxy-grid>
layout(location=0) out vec4 oP; layout(location=1) out vec4 oV;
uniform sampler2D uPos, uVel, uGrid; uniform vec3 uC0[2], uW0[2], uC1[2], uW1[2], uN[2]; uniform vec2 uS, uSlosh; uniform float uDt, uBin; uniform int uMove;
// Real haloes slosh about while they merge, and that is what smooths the remnant ("violent relaxation", Lynden-Bell 1967). Ours are rigid, so a few
// waves of extra gravity around the centre of mass stand in for it. uSlosh: strength, time at the start of the step.
vec3 slosh(vec3 p, float later){
  const mat4x3 K = mat4x3(${WAVES.k.flat().map(f)});
  return uSlosh.x*exp(-dot(p, p)/100.0)*(K*cos(p*K + (uSlosh.y + later)*vec4(${WAVES.pace.map(f)}) + vec4(${WAVES.phase.map(f)})));
}
vec3 field(vec3 p, vec3 c0, vec3 c1, float later){
  vec3 a = pull(p - c0, uN[0], uS.x) + pull(p - c1, uN[1], uS.y); return uSlosh.x > 0.0 ? a + slosh(p, later) : a;
}
#ifdef GAS
// how fast collisions slow a cloud, and how fast it forms stars, per Myr at 1 M☉/pc²; size of a giant molecular cloud, kpc
const float STICK = 1.5e-3, RATE = 2.2e-3, CLOUD = 0.32, BEAD = 0.8, BEADS = 1.2e-2;
const float TURBULENCE = 0.009, SOUND2 = 1.5e-4, SHOCK2 = 9.4e-4;              // 9 km/s in kpc/Myr; (12 km/s)² and (30 km/s)² in kpc²/Myr²
// Giant molecular clouds: jittered cells in the plane of the disc. Returns (random number of the cloud, distance from its centre).
vec2 cloudAt(vec2 q){
  ivec2 c = ivec2(floor(q)); vec2 f = fract(q); float best = 9.0, id = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++){
    ivec2 e = ivec2(i, j); vec2 d = vec2(e) + hash2(c + e) - f; float r = dot(d, d);
    if (r < best){ best = r; id = hash1(c + e + 7919); }
  }
  return vec2(id, sqrt(best));
}
float massAt(vec3 p){                                                          // in the nearest layer
  vec3 c = toCell(p); return offGrid(c) ? 0.0 : textureLod(uGrid, (tileOf(floor(c.y)) + c.xz)/vec2(uTiles*uCells.xz), 0.0).x;
}
#endif
void main(){
  ivec2 t = ivec2(gl_FragCoord.xy); vec4 P = texelFetch(uPos, t, 0), V = texelFetch(uVel, t, 0); vec3 p = P.xyz, v = V.xyz;
#ifdef GAS
  // Collisions relax a cloud towards the local mean flow, down to the random motions that young stars keep up; and gas pressure spreads it.
  vec4 cell = gridAt(uGrid, p); float sigma = cell.x*uSigma; vec3 slip = v - cell.yzw/max(cell.x, 1e-4); const vec2 k = vec2(1, -1);
  v -= slip*max(1.0 - TURBULENCE/length(slip), 0.0)*step(0.5, cell.x)*(1.0 - exp(-uDt*STICK*min(sigma, 60.0)));
  vec3 slope = k.xyy*massAt(p + uCell*k.xyy) + k.yyx*massAt(p + uCell*k.yyx) + k.yxy*massAt(p + uCell*k.yxy) + k.xxx*massAt(p + uCell*k.xxx);
  v -= uDt*SOUND2*slope/(4.0*uCell*max(cell.x, 0.5));                          // four corners of a tetrahedron give the slope
#endif
  if (uMove == 1){
    // Leapfrog, in two sub-steps or more, the more the closer the star comes to a centre. Taking the pull a little way ahead, where it itself points,
    // cancels the leading error of the scheme (Takahashi & Imada 1984). The centres move on a cubic between the two ends of the step.
    vec3 q = p + v*uDt; float near = min(min(distance(p, uC0[0]), distance(p, uC0[1])), min(distance(q, uC1[0]), distance(q, uC1[1])));
    int n = 1 + int(ceil(2.4*uDt/clamp(near, 0.3, 100.0))); float h = uDt/float(n);
    for (int i = 0; i < n; i++){
      float x = (float(i) + 0.5)/float(n), x2 = x*x, x3 = x2*x, a = 2.0*x3 - 3.0*x2 + 1.0, b = (x3 - 2.0*x2 + x)*uDt, c = 1.0 - a, d = (x3 - x2)*uDt;
      vec3 c0 = a*uC0[0] + b*uW0[0] + c*uC1[0] + d*uW1[0], c1 = a*uC0[1] + b*uW0[1] + c*uC1[1] + d*uW1[1];
      p += 0.5*h*v; v += h*field(p + h*h/12.0*field(p, c0, c1, x*uDt), c0, c1, x*uDt); p += 0.5*h*v;
    }
  }
#ifdef GAS
  P.w += uDt;
  if (uBin >= 0.0 && P.w > 30.0){                                              // a draw of the star-formation lottery, one ticket per cloud
    int i = t.y*WIDTH + t.x, g = galaxyOf(i); vec3 e1, e2, q = p - uC1[g]; frame(uN[g], e1, e2);
    // Gas that was flung far out of its disc gathers in larger clouds (Elmegreen, Kaufman & Thomasson 1993) and forms stars from about 3 M☉/pc² on
    // (Maybhate et al. 2007): the beads along real tails. How often it does so here, BEADS, was chosen by eye.
    bool flung = length(q)/uS[g] > max(1.6*gasRadius(i), 9.0); float size = flung ? BEAD : CLOUD;
    vec2 c = cloudAt(vec2(dot(q, e1), dot(q, e2))/size); vec3 dice = hash3(uint(c.x*16777215.0) + uint(uBin)*7919u + uint(g)*104729u);
    // Σ_SFR ∝ Σ^1.4 (Kennicutt 1998) is Σ^0.4 per unit of gas; where streams collide, more (Barnes 2004).
    float rate = max(RATE*pow(sigma, 0.4)*threshold(sigma)*(1.0 + min(dot(slip, slip)/SHOCK2, 12.0)), flung ? BEADS*smoothstep(1.5, 4.0, sigma) : 0.0);
    // all of the cloud's gas is used, but a few of its particles stand for the clusters, and carry the light
    if (dice.x < 1.0 - exp(-rate*${f(BIN)})){
      float members = max(sigma/uSigma*sq(size/uCell)/12.0, 1.0); P.w = -dice.y*${f(BIN)};
      V.w = hash1(uint(i) + uint(uBin)*7919u)*members < 1.0
        ? members*min(1.0/(1.0 - dice.z*0.96), 14.0)*exp(-mix(2.0, 14.0, fract(dice.z*37.0))*c.y*c.y) : 0.0;
    }
  }
#endif
  oP = vec4(p, P.w); oV = vec4(v, V.w);
}`;
  const step = E.shader('galaxy.step', stepSource), stepGas = E.shader('galaxy.step-gas', stepSource, { defines: { GAS: true } });
  const deposit = E.program('galaxy.deposit', `
#include <galaxy-id>
#include <galaxy-grid>
uniform sampler2D uPos, uVel; uniform vec2 uLum; flat out vec4 c;
void main(){                                                                   // cloud-in-cell across a layer, dithered between layers
  int i = uFirst + gl_VertexID*uStride; ivec2 t = texelOf(i); vec3 x = toCell(texelFetch(uPos, t, 0).xyz); float l = floor(x.y - 0.5 + hash1(uint(i)));
  c = float(uStride)*uLum[galaxyOf(i)]*vec4(1, texelFetch(uVel, t, 0).xyz); gl_PointSize = 2.0;
  gl_Position = offGrid(x) ? vec4(2, 2, 2, 1) : vec4((tileOf(l) + x.xz)/vec2(uTiles*uCells.xz)*2.0 - 1.0, 0, 1);
}`, `flat in vec4 c; out vec4 o; void main(){ vec2 w = 1.0 - abs(gl_PointCoord*2.0 - 1.0); o = c*w.x*w.y; }`);
  // The star formation rate: mass of the gas that formed stars since the last draw, summed over blocks of 32×32 clouds.
  const meter = E.shader('galaxy.meter', `
#include <galaxy-id>
out vec4 o; uniform sampler2D uPos; uniform vec2 uLum;
void main(){
  float s = 0.0; ivec2 b = ivec2(gl_FragCoord.xy)*32 + ivec2(0, STARS + MESH);
  for (int j = 0; j < 32; j++) for (int i = 0; i < 32; i++){
    ivec2 t = b + ivec2(i, j); float age = texelFetch(uPos, t, 0).w; s += age >= 0.0 && age < ${f(BIN)} ? uLum[galaxyOf(t.y*WIDTH + t.x)] : 0.0;
  }
  o = vec4(s, 0, 0, 1);
}`);
  // Material coordinates: where each cloud is now in the plane of its own disc. The texture of its dust will be carried along with them. Two patterns
  // are kept, in xy and zw.
  const record = E.shader('galaxy.record', `
#include <galaxy-id>
out vec4 o; uniform sampler2D uPos, uOld; uniform vec3 uC[2], uN[2]; uniform vec2 uS; uniform int uWhich; uniform float uBack;
void main(){
  ivec2 t = ivec2(gl_FragCoord.xy); int i = GAS_FIRST + t.y*WIDTH + t.x, g = galaxyOf(i); vec3 e1, e2, n = uN[g]; frame(n, e1, e2);
  vec3 p = texelFetch(uPos, texelOf(i), 0).xyz - uC[g]; vec2 q = vec2(dot(p, e1), dot(p, e2)); vec4 old = texelFetch(uOld, t, 0);
  // which: 0 the first, 1 the second, 2 start both, the second one uBack Myr ago
  o = uWhich == 0 ? vec4(q, old.zw) : uWhich == 1 ? vec4(old.xy, q) : vec4(q, rot(omega(max(length(q)/uS[g], 0.3))/sqrt(uS[g])*uBack)*q);
}`);

  /* ── picture ────────────────────────────────────────────────────────────── */
  const count = E.program('galaxy.count', `
#include <galaxy-id>
uniform sampler2D uPos; uniform mat4 uVP; uniform int uStars; flat out vec2 c;
void main(){
  int i = gl_VertexID*uStride; if (i >= uStars) i += GAS_FIRST - uStars;
  gl_Position = uVP*vec4(texelFetch(uPos, texelOf(i), 0).xyz, 1); gl_PointSize = 1.0; c = isGas(i) ? vec2(0, 1) : vec2(1, 0);
}`, `flat in vec2 c; out vec4 o; void main(){ o = vec4(c, 0, 1); }`);
  // The splat radius (stars, gas) that covers every pixel OVERLAP times. The density comes from the finest level of the mip chain that still holds
  // enough particles.
  const kernel = E.shader('galaxy.kernel', `
#include <common>
in vec2 uv; out vec4 o; uniform sampler2D uCount;
const vec2 OVERLAP = vec2(14, 18); const float AREA = 64.0/16.0;               // cells of 8×8 pixels, one particle in 16 counted
void main(){
  vec2 n = textureLod(uCount, uv, 7.0).rg;
  for (int l = 6; l >= 0; l--){                                                // a cell with fewer than ten is too empty to count, but sets a limit
    vec2 c = textureLod(uCount, uv, float(l)).rg; float cells = float(1 << (2*l)); n = mix(min(n, 10.0/cells), c, saturate(c*cells/20.0 - 0.5));
  }
  o = vec4(sqrt(OVERLAP*AREA/(PI*max(n, 1e-5))), 0, 1);
}`);
  // Dust from the eye outwards. A cloud adds itself to every slice boundary behind it, so the sixteen channels *are* the running sum.
  const slices = E.program('galaxy.slices', `
#include <galaxy-id>
#include <galaxy-grid>
#include <galaxy-view>
#include <galaxy-order>
#include <galaxy-dust>
#include <galaxy-ripple>
uniform float uDown; uniform int uCount; flat out float tau, at;               // uDown: how much coarser than the picture
void main(){
  int i = uFirst + gl_VertexID*uStride; vec4 P, V; particle(i, P, V); P.xyz += ripple(i, uN[galaxyOf(i)]); vec4 clip = uVP*vec4(P.xyz, 1); float d = clip.w;
  float loose = unsettled(P.xyz); vec3 s = splat(crowding(clip, d).g*1.8/uDown, uPix*uDown*d, mix(0.2, 0.1, loose), 1.5, 30.0);
  gl_Position = d < uNear.x || float(gl_VertexID) >= s.z*float(uCount) ? GONE : clip; gl_PointSize = 2.0*s.x;
  tau = float(uStride)/s.z*loose*dustOf(i, gridAt(uGrid, P.xyz).x*uSigma)*s.y*seen(d); at = sliceOf(P.xyz); if (tau < FAINT) gl_Position = GONE;
}`, `
#include <common>
flat in float tau, at; layout(location=0) out vec4 a; layout(location=1) out vec4 b; layout(location=2) out vec4 c; layout(location=3) out vec4 d;
void main(){
  vec2 q = gl_PointCoord*2.0 - 1.0; float w = 1.0 - dot(q, q); if (w <= 0.0) discard; w *= w*tau; vec4 j = vec4(1.5, 2.5, 3.5, 4.5) - at;
  a = w*saturate(j); b = w*saturate(j + 4.0); c = w*saturate(j + 8.0); d = w*saturate(j + 12.0);
}`);
  const softDisc = `
flat in vec4 a, b; layout(location=0) out vec4 A; layout(location=1) out vec4 B;
void main(){ vec2 q = gl_PointCoord*2.0 - 1.0; float w = 1.0 - dot(q, q); if (w <= 0.0) discard; w *= w; A = a*w; B = b*w; }`;
  // Gas in detail: dust, the two sets of coordinates of its texture (and their squares), and the light of young stars spread through it.
  const gasLight = E.program('galaxy.gas', `
#include <galaxy-id>
#include <galaxy-grid>
#include <galaxy-view>
#include <galaxy-order>
#include <galaxy-dust>
#include <galaxy-ripple>
uniform float uYoung, uDiffuse, uLeastGas, uGrain; uniform vec2 uRes; uniform int uCount; flat out vec4 a, b, grain;
void main(){
  int i = uFirst + gl_VertexID; vec4 P, V, M = birthplace(i); particle(i, P, V); P.xyz += ripple(i, uN[galaxyOf(i)]);
  vec4 clip = uVP*vec4(P.xyz, 1); float d = clip.w, loose = unsettled(P.xyz); vec3 s = splat(crowding(clip, d).g, uPix*d, uLeastGas, 3.2, 60.0);
  a = b = vec4(0); gl_Position = GONE; if (d < uNear.x || float(gl_VertexID) >= s.z*float(uCount)) return;
  float sigma = gridAt(uGrid, P.xyz).x*uSigma, w = s.y/s.z*seen(d), tau = loose*dustOf(i, sigma)*w;
  float glow = uYoung*uDiffuse*uLum[galaxyOf(i)]*w*pow(sigma/10.0, 0.4)*smoothstep(3.0, 16.0, sigma)*smoothstep(0.5, 5.0, gasRadius(i));
  if (max(tau, glow) < FAINT) return;
  a = tau*vec4(1, M.xy, dot(M.xy, M.xy)); b = vec4(tau*M.zw, glow, tau*dot(M.zw, M.zw));
  gl_PointSize = s.x; gl_Position = clip; gl_Position.xy *= uPad;              // half resolution: a size of s.x is a radius of s.x full-size pixels
  // After the merger the texture it carried is worn out, and each cloud gets one of its own, drawn out along its path: grain is (direction ×
  // strength, place in the noise).
  vec4 ahead = uVP*vec4(P.xyz + 4.0*V.xyz, 1); vec2 flow = (ahead.xy/ahead.w - clip.xy/clip.w)*uRes;
  grain = vec4(flow/(length(flow) + 1e-3)*uGrain*smoothstep(6.0, 14.0, s.x)*smoothstep(0.002, 0.01, tau), float(i % 4096)*vec2(0.618034, 0.754878));
}`, `
flat in vec4 a, b, grain; layout(location=0) out vec4 A; layout(location=1) out vec4 B; uniform sampler2D uNoise;
void main(){
  vec2 q = gl_PointCoord*2.0 - 1.0; float w = 1.0 - dot(q, q); if (w <= 0.0) discard; w *= w;
  float rough = length(grain.xy);
  if (rough > 0.01){
    vec2 e = grain.xy/rough; q.y = -q.y; w *= exp(rough*textureLod(uNoise, grain.zw + vec2(0.1*dot(q, e), 0.17*(q.y*e.x - q.x*e.y)), 1.8).r - 0.5*rough*rough);
  }
  A = a*w; B = b*w;
}`);
  // Young clusters (g) and the hydrogen they light up (r), at full resolution. The size of a nebula grows as the cube root of the light behind it
  // (Strömgren 1939).
  const clusters = E.program('galaxy.clusters', `
#include <galaxy-id>
#include <galaxy-view>
#include <galaxy-shutter>
#include <galaxy-ripple>
uniform vec3 uN[2]; uniform float uYoung; flat out vec4 c, shape; flat out vec3 s;
void main(){
  int i = uFirst + gl_VertexID*uStride; vec4 P, V, h = hash4(uint(i) + 991u); particle(i, P, V); gl_Position = GONE;
  if (V.w <= 0.0 || P.w < 0.0 || P.w > 150.0) return;
  P.xyz += ripple(i, uN[galaxyOf(i)]) + 0.15*h.z*onSphere(h.xy); vec4 clip = uVP*vec4(P.xyz, 1); float d = clip.w, px = uPix*d;
  // Hα fades with the most massive stars, blue light with the rest (both slowed about twofold so that the eye can follow).
  float light = V.w*uLum[galaxyOf(i)]*smoothstep(0.0, 4.0, P.w)*min(0.3*pow(h.w + 0.004, -0.7), 9.0), pink = exp(-sq(P.w/14.0)), blue = exp(-P.w/45.0);
  if (d < uNear.x || light*blue < 0.03) return;
  vec2 R = clamp(pow(light, 0.3333)/px*vec2(0.055, 0.022), vec2(2.4, 2.1), vec2(20, 7));                          // of the nebula and of the cluster, in pixels
  float most = pink > 0.02 ? max(R.x, R.y) : R.y;
  s = streak(P.xyz, clip); gl_Position = centred(clip, s); gl_Position.xy *= uPad; gl_PointSize = 2.0*most*drawnOut(s, most*most/8.0);
  c = vec4(uYoung*light*seen(d)/(R*R*px*px)*vec2(pink, blue), R); shape = vec4(h.yz, h.x*TAU, gl_PointSize);
}`, `
#include <common>
#include <galaxy-shutter>
flat in vec4 c, shape; flat in vec3 s; out vec4 o; uniform sampler2D uNoise;
float dot4(vec2 q, float R){ return sq(sq(max(1.0 - dot(q, q)/(R*R), 0.0))); }                                     // near enough a Gaussian, of size R²/8
void main(){
  vec2 q = (gl_PointCoord - 0.5)*shape.w; float R = c.w, r = max(0.45*R, 2.1), stars = 0.0;
  vec2 k = vec2(drawnOut(s, c.z*c.z/8.0), drawnOut(s, r*r/8.0)), cloud = unstreak(q, s, k.x);
  for (int j = 0; j < 4; j++){                                                 // seen from close by, a cluster is a handful
    float a = shape.z + float(j)*2.4; stars += (0.4 - 0.1*float(j))*dot4(unstreak(q - 0.24*float(j)*(R - 2.0)*vec2(cos(a), sin(a)), s, k.y), r);
  }
  o = vec4(c.x/k.x*dot4(cloud, c.z)*exp(1.3*textureLod(uNoise, shape.xy + cloud/c.z*0.06, 1.0).r - 0.8), c.y/k.y*stars*sq(R/r), 0, 0);
}`);
  // The sheet, corner by corner: light per area of old and young stars, share of the dust in front, and how far the mesh can be trusted there.
  const sheet = E.shader('galaxy.sheet', `
#include <galaxy-id>
#include <galaxy-view>
#include <galaxy-order>
#include <galaxy-front>
out vec4 o; uniform float uLight, uNow; uniform vec2 uRes, uMix, uAge; uniform sampler2D uNoise;
// Young stars are born in clumps, which then shear with the disc: noise looked up where this corner was when the pattern was laid down. Two patterns
// take turns, like those of the dust.
float clumps(float turn, float R, float s){
  float v = 0.0;
  for (int k = 0; k < 2; k++){
    float a = TAU*turn + omega(R)*((uNow - uAge[k] - ${f(T0)})/sqrt(s) - WOUND);
    v += uMix[k]*textureLod(uNoise, R*vec2(cos(a), sin(a))/8.0 + 0.37*float(k), 3.5).r;
  }
  return exp(0.85*v - 0.36);
}
vec3 corner(ivec2 t, out vec3 p){ vec4 P, V; particle(sheetIndex(t), P, V); p = P.xyz; vec4 c = uVP*vec4(p, 1); return vec3(c.xy/c.w*0.5*uRes, c.w); }
// how far a chord cuts the corner, in pixels
float bend(vec2 a, vec2 b, vec2 c){ vec2 u = c - a, v = b - a; return abs(v.x*u.y - v.y*u.x)/max(length(u), 1.0); }
void main(){
  ivec2 t = ivec2(gl_FragCoord.xy), n = SHEET; int g = t.x/n.x, a = t.x % n.x; vec3 p, _, c = corner(t, p);
  vec3 l = corner(ivec2(g*n.x + (a + n.x - 1) % n.x, t.y), _), r = corner(ivec2(g*n.x + (a + 1) % n.x, t.y), _);
  vec3 d = corner(ivec2(t.x, max(t.y - 1, 0)), _), u = corner(ivec2(t.x, min(t.y + 1, n.y - 1)), _);
  vec2 e = 0.5*(r.xy - l.xy), f = 0.5*(u.xy - d.xy); float px = uPix*c.z, area = abs(e.x*f.y - e.y*f.x), R = sheetRadius(t.y), k = oldTint(R);
  // Stars per corner over the area it covers. Cells thinner than 30 pc count as 30 pc thick, so that no fold gets infinitely bright. The light this
  // takes from cells that are merely sheared is lost: at the first pass, about half of the young stars' light.
  float stars = uLum[g]*(g == 0 ? 2.0 : 1.0)/3.0*R*exp(-R/STAR_H)/(0.94*STAR_H*STAR_H)*(SHEET1 - SHEET0)/float(n.x*n.y)*smoothstep(25.0, 17.0, R);
  float light = uLight*stars/(length(vec2(area, max(length(e), length(f))*0.03/px))*px*px), old = 0.5*light*oldLight(R),
    young = 0.38*light*youngLight(R)*(g == 1 ? BLUER : 1.0)*clumps((float(a) + 0.5)/float(n.x), R, uS[g]);
  float whole = smoothstep(6.0, 2.5, max(bend(l.xy, c.xy, r.xy), bend(d.xy, c.xy, u.xy)))*smoothstep(1500.0, 600.0, area)*
    step(uNear.x, min(c.z, min(min(l.z, r.z), min(d.z, u.z))));
  o = vec4(old*(1.0 - k), young + old*k, frontShare(c.xy/uRes + 0.5, p), whole*smoothstep(SHEET0, SHEET0 + 1.5, R));
}`);
  const ribbon = E.program('galaxy.ribbon', `
#include <galaxy-id>
#include <galaxy-view>
uniform sampler2D uSheet; out vec4 a, b;
void main(){                                                                   // one strip per row, closed on itself
  ivec2 n = SHEET, t = ivec2(gl_InstanceID/(n.y - 1)*n.x + (gl_VertexID >> 1) % n.x, gl_InstanceID % (n.y - 1) + (gl_VertexID & 1));
  vec4 P, V, m = texelFetch(uSheet, t, 0); particle(sheetIndex(t), P, V); gl_Position = uVP*vec4(P.xyz, 1); gl_Position.xy *= uPad;
  gl_Position.z = m.a > 0.0 ? 0.0 : 2.0*gl_Position.w;                         // triangles with no light at any corner are clipped away
  vec4 bin = bins(m.b)*m.a*seen(gl_Position.w); a = bin*m.r; b = bin*m.g;
}`, `in vec4 a, b; layout(location=0) out vec4 A; layout(location=1) out vec4 B; void main(){ A = a; B = b; }`);
  // Random motions blur the sheet: old stars wander about 0.7 kpc from the mean flow, young ones 0.3.
  const soften = E.shader('galaxy.soften', `
in vec2 uv; layout(location=0) out vec4 A; layout(location=1) out vec4 B; uniform sampler2D uA, uB; uniform vec2 uOldStep, uYoungStep, uLod;
void main(){
  A = B = vec4(0);
  for (int i = -5; i <= 5; i++){
    float x = float(i)*0.5, w = exp(-0.5*x*x)*0.2006; A += w*textureLod(uA, uv + x*uOldStep, uLod.x); B += w*textureLod(uB, uv + x*uYoungStep, uLod.y);
  }
}`);
  // Starlight that the sheet does not carry, old and young.
  const starLight = E.program('galaxy.stars', `
#include <galaxy-id>
#include <galaxy-view>
#include <galaxy-order>
#include <galaxy-front>
uniform sampler2D uSheet; uniform float uLight; uniform int uCount; flat out vec4 a, b;
void main(){
  int i = gl_VertexID; float R = starRadius(quiet(i).x), left = 1.0; if (R > SHEET0 && !inHalo(i)) left -= texelFetch(uSheet, sheetCell(i, R), 0).a;
  a = b = vec4(0); gl_Position = GONE; if (left < 0.01) return;
  vec4 P, V; particle(i, P, V); vec4 clip = uVP*vec4(P.xyz, 1); float d = clip.w; vec3 s = splat(crowding(clip, d).r, uPix*d, 0.1, 3.2, 60.0);
  s.z = min(1.5*s.z, 1.0);
  if (d < uNear.x || float(i) >= s.z*float(uCount)) return;
  vec4 light = bins(frontShare(screen(clip), P.xyz))*uLight*uLum[galaxyOf(i)]*V.w*left*s.y/s.z*seen(d);
  a = light*(1.0 - P.w); b = light*P.w; gl_PointSize = s.x; gl_Position = clip; gl_Position.xy *= uPad;
}`, softDisc);
  // Smooth each pixel by the size of the splats that made it: faint regions end up as free of shot noise as bright ones.
  const smoothStars = E.shader('galaxy.smooth', `
in vec2 uv; layout(location=0) out vec4 A; layout(location=1) out vec4 B; uniform sampler2D uA, uB, uKernel; uniform vec2 uAxis, uPad; uniform float uLeast;
const float WIDEN = ${E.q > 2 ? '1.41' : '1.0'};                               // twice the stars should mean less noise, not finer noise
float radius(vec2 q){
  float r = max(WIDEN*textureLod(uKernel, (q - 0.5)/uPad + 0.5, 0.0).r, uLeast);
  return clamp(r*mix(1.55, 3.35, smoothstep(1.55, 4.65, r)), 3.4, 150.0);
}
void main(){
  float here = radius(uv), n = 0.0; vec4 a = vec4(0), b = vec4(0);
  for (int i = -6; i <= 6; i++){
    float x = float(i)*0.4*here; vec2 q = uv + uAxis*x; float s = radius(q), w = exp(-0.5*x*x/(s*s))/s;
    a += w*textureLod(uA, q, 0.0); b += w*textureLod(uB, q, 0.0); n += w;
  }
  A = a/n; B = b/n;
}`);
  // Display stretch: arcsinh keeps the colour while showing faint tails and bright cores in one picture (Lupton et al. 2004).
  E.glsl['galaxy-stretch'] = `
uniform float uBeta, uGain, uHigh, uContrast;
float stretch(float l){ return pow(asinh(uBeta*l)*uGain, uContrast) + uHigh*l; }
`;
  // Resolved stars. Brightness follows a power-law luminosity function, by rank.
  const points = E.program('galaxy.points', `
#include <color>
#include <galaxy-id>
#include <galaxy-view>
#include <galaxy-order>
#include <galaxy-front>
#include <galaxy-stretch>
#include <galaxy-shutter>
uniform sampler2D uStarA, uStarB; uniform vec3 uExt; uniform float uSpark; flat out vec4 c; flat out vec3 s;
const float FAINTEST = 0.003;                                                  // a sprite is just large enough to hold the star down to this brightness
void main(){
  int i = gl_VertexID; vec4 P, V; particle(i, P, V); vec4 clip = uVP*vec4(P.xyz, 1); vec2 uv = screen(clip), at = (uv - 0.5)*uPad + 0.5;
  float h = hash1(uint(i) + 31337u), px = uPix*clip.w, clear = smoothstep(0.06, 0.12, clip.w/uFar);     // so close to the lens, a star is only a scratch
  s = streak(P.xyz, clip); float k = drawnOut(s, 0.5/FALL), light = uSpark*clear*uLum[galaxyOf(i)]*V.w*pow((float(i) + 8.0)/49152.0, -0.8)/(px*px*k);
  vec3 L = light*blackbody(mix(mix(3600.0, 5200.0, h), mix(4200.0, 15000.0, h*h), P.w))*exp(-frontDust(uv, P.xyz).x*uExt);
  float l = luma(L) + 1e-9, behind = 0.6*dot(textureLod(uStarA, at, 0.0) + textureLod(uStarB, at, 0.0), vec4(1));
  float adds = stretch(behind + l) - stretch(behind);                          // to the light behind it, once stretched
  gl_Position = clip.w < 0.05 || adds < 1.03*FAINTEST ? GONE : centred(clip, s);
  gl_PointSize = 2.0*k*sqrt(log(max(adds/FAINTEST, 1.03))/FALL) + 1.0; c = vec4(L*adds/l, gl_PointSize); s.z = k;    // the fragments need k, not a length
}`, `
#include <galaxy-shutter>
flat in vec4 c; flat in vec3 s; out vec4 o;
void main(){ vec2 q = unstreak((gl_PointCoord - 0.5)*c.w, s, s.z); o = vec4(c.rgb*exp(-FALL*dot(q, q)), 0); }`, { defines: { FALL: '0.95' } });
  // Far behind: small galaxies of every shape, and a few stars of our own.
  const sky = E.program('galaxy.sky', `
#include <color>
uniform mat4 uVP; uniform vec3 uEye, uExt; uniform sampler2D uSlice[4]; uniform float uUnit; uniform int uStars; flat out vec4 c, shape;
void main(){
  int i = gl_VertexID; vec4 h = hash4(uint(i) + 90001u), k = hash4(uint(i)*7u + 1231u); gl_Position = uVP*vec4(uEye + onSphere(h.xy)*500.0, 1); shape = vec4(1);
  if (i < uStars){ c = vec4(blackbody(mix(3300.0, 9500.0, k.x*k.x))*min(0.045*pow(h.z + 0.001, -0.75), 3.0), 0); gl_PointSize = 7.0*uUnit; }
  else {
    float a = k.y*TAU, r = clamp(2.2*pow(h.z + 0.0004, -0.42), 2.2, 24.0)*uUnit; shape = vec4(cos(a), sin(a), mix(0.22, 1.0, k.z), r);
    gl_PointSize = min(2.0*r + 2.0, 60.0);
    vec3 tint = mix(mix(vec3(1.0, 0.55, 0.32), vec3(1.0, 0.82, 0.62), k.x*2.0), vec3(0.62, 0.76, 1.0), max(k.x*2.0 - 1.0, 0.0));
    // the large blue ones have arms
    c = vec4(tint*mix(0.08, 0.6, k.w*k.w), k.x > 0.55 && r > 6.0*uUnit ? 1.0 : 0.5);
  }
  c.rgb *= exp(-textureLod(uSlice[3], gl_Position.xy/gl_Position.w*0.5 + 0.5, 0.0).w*uExt);
}`, `
#include <common>
flat in vec4 c, shape; out vec4 o;
void main(){
  if (c.a == 0.0){ vec2 q = (gl_PointCoord - 0.5)*7.0; o = vec4(c.rgb*exp(-dot(q, q)*1.1), 0); return; }
  vec2 q = (gl_PointCoord - 0.5)*(2.0*shape.w + 2.0)/shape.w; q = mat2(shape.x, -shape.y, shape.y, shape.x)*q; q.y /= shape.z; float r = length(q);
  float arms = c.a == 1.0 ? 1.0 + 0.7*sin(2.0*atan(q.y, q.x) + 5.0*log(r + 0.1)) : 1.0;
  o = vec4(c.rgb*(exp(-4.5*r)*arms + 0.8*exp(-30.0*r*r))*smoothstep(1.0, 0.7, r), 0);
}`);
  // Stars around a nucleus in equal numbers per octave of radius, so that a fall towards it looks the same at every scale. Only the octaves that
  // matter from distance uD are drawn: as we fall, stars leave at the outer end and return, still too faint to see, at the inner one. Each is drawn
  // as the streak it leaves in a short exposure.
  const swarm = E.program('galaxy.swarm', `
#include <color>
uniform mat4 uVP, uBefore; uniform vec3 uCore; uniform vec2 uRes; uniform float uD, uGlow;
flat out vec3 c; flat out float len; out vec2 q;                               // len, q: in units of the width of the streak
const float SPAN = 5.7;                                                        // from 0.02 to 6 times uD
void main(){
  vec4 h = hash4(uint(gl_InstanceID) + 424242u); float x = fract(h.x - log(uD)/SPAN), r = 0.02*uD*exp(SPAN*x), unit = uRes.y/872.0;
  vec3 p = uCore + onSphere(h.yz)*r; vec4 a = uBefore*vec4(p, 1), b = uVP*vec4(p, 1);
  vec2 s1 = b.xy/b.w*0.5*uRes, v = s1 - a.xy/a.w*0.5*uRes, k = vec2(gl_VertexID & 1, gl_VertexID >> 1)*2.0 - 1.0; len = length(v);
  float power = pow(fract(h.w*57.0) + 0.0008, -0.72), near = smoothstep(0.03, 0.3, b.w/r)*smoothstep(1.0, 0.85, x)*smoothstep(8.0, 6.5, r),
    wide = unit*(0.7 + 0.15*min(power, 16.0));
  vec2 u = len > 0.01 ? v/len : vec2(1, 0); len = min(len, 120.0*unit)/wide; q = k*vec2(0.5*len + 2.3, 2.3);
  c = blackbody(mix(2900.0, 5400.0, h.w*h.w) + 7000.0*step(0.985, h.w))*uGlow*near*min(0.04*power*pow(r/b.w, 1.5), 12.0)/(1.0 + 0.2*len);
  bool hidden = a.w < 1e-4 || b.w < 1e-4 || abs(b.x) > 1.25*b.w || abs(b.y) > 1.25*b.w || max3(c) < 0.004;
  gl_Position = hidden ? vec4(2, 2, 2, 1) : vec4((s1 - 0.5*v + mat2(u, -u.y, u.x)*q*wide)/(0.5*uRes), 0, 1);
}`, `
#include <common>
flat in vec3 c; flat in float len; in vec2 q; out vec4 o;
void main(){ vec2 d = vec2(max(abs(q.x) - 0.5*len, 0.0), q.y); o = vec4(c*exp(-1.3*dot(d, d) - 3.0*sq(q.x/(0.5*len + 1.0))), 0); }`);
  // Fractal structure of cold gas: domain-warped ridged noise, tileable, close to zero mean and unit variance.
  const turbulence = E.shader('galaxy.turbulence', `
#include <common>
in vec2 uv; out vec4 o;
float grad(vec2 x, int P, int s){
  ivec2 i = ivec2(floor(x)); vec2 f = fract(x), u = f*f*f*(f*(f*6.0 - 15.0) + 10.0); float r = 0.0;
  for (int c = 0; c < 4; c++){
    ivec2 e = ivec2(c & 1, c >> 1); float a = hash1(ivec3(((i + e) % P + P) % P, s))*TAU; vec2 w = mix(1.0 - u, u, vec2(e));
    r += w.x*w.y*dot(vec2(cos(a), sin(a)), f - vec2(e));
  }
  return r*1.4;
}
float cloud(vec2 p, int P, int s, int oct){
  float a = 0.5, r = 0.0;
  for (int k = 0; k < oct; k++){ r += a*grad(p*float(P), P, s + k); P *= 2; a *= 0.55; }
  return r;
}
float ridge(vec2 p, int P, int s, int oct){
  float a = 0.5, r = 0.0, w = 1.0;
  for (int k = 0; k < oct; k++){
    float g = grad(p*float(P), P, s + k)*2.0, v = 1.1 - sqrt(g*g + 0.02); v = v*v*w; w = saturate(v*1.7); r += a*v; P *= 2; a *= 0.6;
  }
  return r;
}
void main(){
  vec2 w = vec2(cloud(uv, 5, 11, 4), cloud(uv, 5, 31, 4))*0.09, p = uv + w + vec2(cloud(uv + w, 14, 51, 3), cloud(uv + w, 14, 71, 3))*0.025;
  o = vec4((ridge(p, 7, 101, 6) - 0.42)*3.6 + cloud(p, 4, 201, 7)*2.2, 0, 0, 1);
}`);
  // All the light along each ray: starlight, young stars and the bulges, each behind its own share of the dust; then the display stretch.
  const compose = E.shader('galaxy.compose', `
#include <galaxy-id>
#include <color>
#include <camera>
#include <galaxy-order>
#include <galaxy-disc>
#include <galaxy-stretch>
in vec2 uv; out vec4 o;
uniform sampler2D uGasA, uGasB, uStarA, uStarB, uKnots, uNoise, uSlice[4]; uniform vec3 uExt; uniform vec2 uMix, uAge, uPad, uPadKnots, uSpiral;
uniform float uDetail, uBulge, uCusp, uPix, uTurn, uShift, uBroad, uBleach, uVivid, uClumps, uSlide;
// old and young stars, clusters, hydrogen; a bulge at its edge and in its centre
const vec3 OLD = vec3(1.0, 0.72, 0.42), YOUNG = vec3(0.36, 0.58, 1.0), HOT = vec3(0.28, 0.50, 1.0), HALPHA = vec3(1.0, 0.16, 0.30);
const vec3 CORE = vec3(1.0, 0.60, 0.27), PALE = vec3(1.0, 0.74, 0.46);
vec3 through(float tau){ return exp(-tau*uExt); }
// Dust noise at carried coordinates p; p2 is the mean square of the coordinates of the clouds in this pixel.
// The footprint of the look-up is the pixel's own, but in no direction narrower than the clouds disagree (or than half-floats can tell).
float carried(vec2 p, vec4 dp, float p2){
  float spread = 1.4*sqrt(max(p2 - dot(p, p), 1.5e-3*dot(p, p))); vec2 m = dot(dp.xy, dp.xy) > dot(dp.zw, dp.zw) ? dp.xy : dp.zw;
  float l = length(m) + 1e-7, narrow = abs(dp.x*dp.w - dp.y*dp.z)/l; m /= l;
  return textureGrad(uNoise, p, m*max(l, spread), vec2(-m.y, m.x)*max(narrow, spread)).r;
}
// Dust in the central few kpc, where rotation shreds any pattern it carries. This one is drawn: noise in log-polar coordinates, as fine at every
// scale. Long lanes wind in at 21°, two of them broad, and short feathers cross them; the intruder has more and looser lanes, and no broad ones.
// Returns (sum of the octaves, sum of their squared weights).
const float SPIRAL_R = 5.0, FINE = 0.7, FEATHER = 0.5;                         // outer radius, kpc; weight of the second octaves; of the feathers
// The mean of the noise over a spot at p that is dragged out along a path: as we fall towards the nucleus, the pattern slides outwards.
float dragged(vec2 p, vec2 path, float spot){
  float l = length(path) + 1e-7; path = (path + vec2(1e-7, 0))/l; return textureGrad(uNoise, p, path*max(l, spot), vec2(-path.y, path.x)*spot).r;
}
float octaves(vec2 p, vec2 path, vec2 finer, vec2 shift, float spot){
  return dragged(p, path, spot) + FINE*dragged(p*finer + shift, path*finer, 2.6*spot);
}
vec2 nuclearSpiral(vec3 rd, int j){
  vec3 e1, e2, n = uDiscN[j]; float slope = dot(rd, n) + 1e-6, far = dot(uC[j] - uEye, n)/slope; vec3 p = (uEye + rd*far - uC[j])/uS[j];
  float r = length(p) + 1e-4, w = smoothstep(SPIRAL_R, 0.32*SPIRAL_R, r)*smoothstep(1.0, 4.0, r*uS[j]/(uPix*far));
  w *= smoothstep(0.06, 0.3, abs(slope))*step(0.0, far);
  if (w < 1e-3) return vec2(0);
  frame(n, e1, e2); float turn = (atan(dot(p, e2), dot(p, e1)) - uTurn)/TAU, l = log(r), spot = 0.45*uPix*far/(r*uS[j]*abs(slope)) + 1e-6;
  vec2 along = j == 0 ? vec2(0.42, 0.23) : vec2(0.5, 0.4), at = vec2(j == 0 ? turn : 2.0*turn, 0) + along*l + vec2(0, 0.31*float(j) + uShift);
  float lanes = octaves(at, along*uSlide, vec2(3.0, 2.3), vec2(0.37), spot),
    broad = j == 0 ? uBroad*(sq(sq(0.5 + 0.5*cos(TAU*(2.0*at.x + 0.09*lanes)))) - 0.27) : 0.0;
  return w*vec2(lanes + broad + FEATHER*octaves(vec2(3.0*turn, 0.6*l) + 0.19, vec2(0, 0.6*uSlide), vec2(7.0/3.0, 13.0/6.0), vec2(0.0867, 0.1183), 1.23*spot),
    w*(1.0 + FINE*FINE)*(1.0 + FEATHER*FEATHER));
}
// a log-normal factor with a mean of one, from the value and the variance of the noise
float lumps(vec2 s){ return exp(uDetail*s.x - 0.5*uDetail*uDetail*s.y); }
// A bulge is four nested Plummer spheres. Their light along a ray, from far away up to s beyond its closest point, has a closed form.
// c: squared distance of the ray from the centre plus the squared scales; w: weights.
const vec4 SCALE = vec4(0.03, 0.13, 0.55, 1.5), LIGHT = vec4(0.05, 0.2, 1.0, 0.55)*SCALE*SCALE/(4.0*PI);
float bulge(vec4 c, vec4 w, float s){ vec4 h = inversesqrt(s*s + c); return dot(w, 2.0 + s*(2.0*s*s + 3.0*c)*h*h*h); }
// for dustBefore: the dust in each slice of this ray; where the eye is, and how the ray runs, with respect to the discs
vec4 S0, S1, S2, S3; vec2 height, slope, beyond; float forward;
float dustBefore(float t){
  float x = order(height + slope*t, slope*t, beyond + forward*t, forward*t);
  return dot(S0, saturate(x - vec4(0, 1, 2, 3))) + dot(S1, saturate(x - vec4(4, 5, 6, 7))) +
    dot(S2, saturate(x - vec4(8, 9, 10, 11))) + dot(S3, saturate(x - vec4(12, 13, 14, 15)));
}
void main(){
  vec3 rd = cameraRay(uv), L = vec3(0); vec2 at = (uv - 0.5)*uPad + 0.5, knots = textureLod(uKnots, (uv - 0.5)*uPadKnots + 0.5, 0.0).rg;
  vec4 a = textureLod(uGasA, at, 0.0), b = textureLod(uGasB, at, 0.0), old = textureLod(uStarA, at, 0.0), young = textureLod(uStarB, at, 0.0);
  float far, disc = uDisc > 0.0 ? discDust(rd, far) : 0.0, tau = a.x + disc, buried = tau, k = 1.0/max(a.x, 1e-6), n = 0.0;
  vec2 A = a.yz*k/11.0, B = b.xy*k/11.0; vec4 dA = vec4(dFdx(A), dFdy(A)), dB = vec4(dFdx(B), dFdy(B));        // one repeat of the noise is 11 kpc wide
  if (tau > 1e-3){
    // Detail below the size of a cloud: noise looked up where the gas *was*, so that it shears and stretches with the flow. Two patterns take turns;
    // both fade where rotation has wound them up.
    vec2 wound = uAge*0.042/(11.0*vec2(length(A), length(B)) + 0.6), w = uMix*exp(-wound*wound), s0 = nuclearSpiral(rd, 0), s1 = nuclearSpiral(rd, 1);
    if (w.x + w.y > 0.0) n = carried(A, dA, a.w*k/121.0)*w.x + carried(B, dB, b.w*k/121.0)*w.y;
    disc *= lumps(s0); buried = disc + a.x*lumps(vec2(n, dot(w, w)) + s0*vec2(uSpiral.x, uSpiral.x*uSpiral.x) + s1*vec2(uSpiral.y, uSpiral.y*uSpiral.y));
    // dust comes in clumps, and light slips between them (Natta & Panagia 1984): lanes are brown, never black
    tau = uClumps*(1.0 - exp(-buried/uClumps)); disc *= tau/buried;
    vec3 third = through(tau/3.0), dim = vec3(1);
    for (int j = 0; j < 4; j++, dim *= third) L += dim*(old[j]*OLD + young[j]*YOUNG);
  } else L = dot(old, vec4(1))*OLD + dot(young, vec4(1))*YOUNG;
  L += through(0.35*buried)*((b.z*exp(-0.35*n) + knots.y)*HOT + knots.x*HALPHA);    // young stars are half buried in the clumps themselves
  vec3 o0 = uEye - uC[0], o1 = uEye - uC[1]; forward = dot(rd, uFwd);
  height = vec2(dot(o0, uN[0]), dot(o1, uN[1])); slope = vec2(dot(rd, uN[0]), dot(rd, uN[1])); beyond = vec2(dot(o0, uFwd), dot(o1, uFwd));
  for (int j = 0; j < 2; j++){                                                 // the bulges, piece by piece along the ray, with a cut where it crosses the disc
    vec3 q = (uC[j] - uEye)/uS[j]; float m = dot(q, rd), q2 = max(dot(q, q) - m*m, 0.0); if (q2 > 64.0) continue;
    vec4 s0 = textureLod(uSlice[0], uv, 0.0), s1 = textureLod(uSlice[1], uv, 0.0), s2 = textureLod(uSlice[2], uv, 0.0), s3 = textureLod(uSlice[3], uv, 0.0);
    S0 = s0 - vec4(0, s0.xyz); S1 = s1 - vec4(s0.w, s1.xyz); S2 = s2 - vec4(s1.w, s2.xyz); S3 = s3 - vec4(s2.w, s3.xyz);
    vec4 e = vec4(uCusp, 1, 1, 1), c = q2 + SCALE*SCALE*e*e, w = LIGHT*(j == 1 ? vec4(1, 0.8, 0.65, 0.35) : vec4(1))*e*e*e/(c*c); vec3 sum = vec3(0);
    float tilt = dot(rd, uDiscN[j]), plane = dot(q, uDiscN[j])/(abs(tilt) < 1e-3 ? 1e-3 : tilt) - m, from = max(-8.0, -m), last = bulge(c, w, -m);
    float sharpen = clamp((tau - disc)/max(s3.w, 1e-3), 0.0, 6.0);             // the slices are coarse; this gives them the detail of the pixel
    bool behind = false;
    for (int k = 0, i = 0, n = q2 < 9.0 ? PIECES : 3; k < PIECES + 2 && i <= n; k++){
      float x = float(2*i)/float(n) - 1.0, to = max(i == n ? 40.0 : sign(x)*x*x*2.2, -m); bool cut = !behind && plane < to;
      if (cut) to = max(plane, from); else i++;
      float now = bulge(c, w, to); sum += (now - last)*through(dustBefore((m + 0.5*(from + to))*uS[j])*sharpen + (behind ? disc : 0.0)); last = now;
      from = to; behind = behind || cut;
    }
    L += uBulge*sum*smoothstep(64.0, 36.0, q2)*mix(PALE, CORE, smoothstep(0.0, 2.0, sqrt(q2)))*(j == 1 ? vec3(1.0, 0.88, 0.72) : vec3(1));
  }
  float l = max(luma(L), 1e-6), y = stretch(l); L = max(mix(vec3(l), L, uVivid), 0.0);
  // the brightest parts bleach to a warm white
  o = vec4(mix(L/l, vec3(1.12, 0.97, 0.74), uBleach*smoothstep(0.5, 2.2, y))*y, 1);
}`, { defines: { PIECES: E.q > 1 ? 5 : 3 } });
  // The picture of the last encounter, fading over the first moments of the next.
  const keep = E.shader('galaxy.keep', `
uniform sampler2D uFrom; uniform float uShare; out vec4 o; void main(){ o = vec4(texelFetch(uFrom, ivec2(gl_FragCoord.xy), 0).rgb, uShare); }`);

  // Weights of value, slope, next value and next slope on a cubic from one key to the next: u is the way between them, 0..1, and h their distance.
  const hermite = (u, h) => { const w = 1 - u; return [(1 + 2 * u) * w * w, u * w * w * h, u * u * (3 - 2 * u), -u * u * w * h]; };

  /* ── the two centres, in double precision ───────────────────────────────── */
  const enclosed = (r, m) => {                         // mass within r of a galaxy of relative mass m, treated as spherical
    const x = r / Math.sqrt(m), p = (M, b) => M * x ** 3 / (x * x + b * b) ** 1.5;
    return m * (p(NUC.M, NUC.b) + p(BULGE.M, BULGE.b) + p(DISC.M, DISC.a + DISC.b) + HALO.M * x * x / (x + HALO.a) ** 2);
  };
  // The fraction of halo stars that move slower than X (in units of √2 σ): erf(X) − 2X/√π exp(−X²), with Abramowitz & Stegun's fit 7.1.26 for erf.
  const slower = X => {
    if (X < 0.2) return 0.75225 * X ** 3 * (1 - 0.6 * X * X);
    const t = 1 / (1 + 0.3275911 * X), e = Math.exp(-X * X);
    return 1 - poly([0, 0.254829592, -0.284496736, 1.421413741, -1.453152027, 1.061405429], t) * e - 1.128379 * X * e;
  };
  // Friction on a body of mass M moving at speed v through the halo of a galaxy of relative mass m (Chandrasekhar 1943; Binney & Tremaine 2008,
  // §8.1), as a deceleration rate.
  const friction = (M, m, r, v) => {
    const a = HALO.a * Math.sqrt(m), x = Math.max(r, 1), rho = m * HALO.M * a / (2 * Math.PI * x * (r + a) ** 3), lnLambda = 0.8;
    return 4 * Math.PI * G * G * M * rho * lnLambda / v ** 3 * slower(v / Math.sqrt(G * enclosed(x, m) / x));
  };
  // The orbit of the two centres, from their closest approach at t = 0 backwards and forwards.
  const encounter = ({ ratio, closest }) => {
    // Myr: step of the integration; spacing of the stored states; how far they reach back beyond T0
    const M1 = MASS, M2 = MASS * ratio, mu = 1 / M1 + 1 / M2, H = 0.25, KEEP = 2, BEFORE = 20;
    const force = r => 0.5 * G * (M1 * enclosed(r, ratio) + M2 * enclosed(r, 1)) / (r * r + 0.09);
    const pull = (d, v) => {                           // acceleration of the separation d, which changes at v
      const r = V.len(d) || 1e-9, w = V.len(v) || 1e-9, drag = friction(enclosed(r + 2, ratio), 1, r, w) + friction(enclosed(r + 2, 1), ratio, r, w);
      return V.sub(V.mul(d, -force(r) * mu / r), V.mul(v, drag));
    };
    let escape = 0; for (let r = closest; r < 4000; r *= 1.02) escape += force(r * 1.01) * mu * r * 0.02;
    const run = (span, h) => {
      let d = [closest, 0, 0], v = [0, 0, -0.838 * Math.sqrt(2 * escape)];     // 70% of the kinetic energy it takes to escape: they will be back
      const out = [];
      for (let i = 0; i <= span / H; i++) {
        if (i % (KEEP / H) === 0) out.push([d, v]);
        v = V.mad(v, pull(d, v), h / 2); d = V.mad(d, v, h); v = V.mad(v, pull(d, v), h / 2);
      }
      return out;
    };
    const states = [...run(BEFORE - T0, -H).reverse(), ...run(1600, H).slice(1)], start = T0 - BEFORE, k1 = -M2 / (M1 + M2), k2 = M1 / (M1 + M2);
    return {
      together: states.findLastIndex(([d]) => V.len(d) > 1.5) * KEEP + start,                            // when they are one
      at(t) {                                          // cubic Hermite between stored states; both centres move about their common centre of mass
        const x = clamp((t - start) / KEEP, 0, states.length - 1.001), i = Math.floor(x), u = x - i, w = 1 - u;
        const [d0, v0] = states[i], [d1, v1] = states[i + 1], mix = (a, b, c, e) => d0.map((_, k) => a * d0[k] + b * v0[k] + c * d1[k] + e * v1[k]);
        const d = mix(...hermite(u, KEEP)), slope = 6 * u * w / KEEP, v = mix(-slope, w * (1 - 3 * u), slope, u * (3 * u - 2));
        return { c: [V.mul(d, k1), V.mul(d, k2)], w: [V.mul(v, k1), V.mul(v, k2)], separation: V.len(d) };
      },
    };
  };

  /* ── running it ─────────────────────────────────────────────────────────── */
  const DEG = Math.PI / 180, UP = [0, 1, 0];           // the orbit turns about UP
  const axis = (tilt, node) => [Math.sin(tilt * DEG) * Math.cos(node * DEG), Math.cos(tilt * DEG), Math.sin(tilt * DEG) * Math.sin(node * DEG)];
  const axes = tilt => [axis(20, 30), axis(tilt, -40)];
  let state, sheetMap, mat, grid, gridU, gauge, noise, rt, pads;                     // resources
  let orbit, normals, scales, lum, used, share, sim, now;                            // the encounter: sim is the time of the last step, now the moment shown
  let rate = 1, calmRate = 1, draws = 0;                                             // star formation; before the encounter; draws averaged into that
  let job = null, settling = 0;                                                      // the rebuild under way; seconds until all particles follow a moved slider
  let simulated = true;                                                              // whether any of what is on screen is
  let leaving = 0, fade = 1;                                                         // how much of the last picture still shows; seconds it takes to go
  let drawn, reused;                                                                 // the step last painted; whether that used old splat sizes: see paint()
  const phase = (t, k) => (((t / PATTERN + k / 2) % 1) + 1) % 1;                     // of dust pattern k, 0..1
  const recordNow = (which, back = 0) => {
    E.pass(record, { uPos: state.r.tex[0], uOld: mat.r, uC: orbit.at(sim).c.flat(), uN: normals, uS: scales, uWhich: which, uBack: back }, mat.w); mat.swap();
  };
  // Of a step: both centres and their velocities. Of the state: the rows in use, for stars, mesh and gas.
  const ends = (a, b) => ({ uC0: a.c.flat(), uW0: a.w.flat(), uC1: b.c.flat(), uW1: b.w.flat() });
  const rows = () => [[0, STARS * share], [STARS, MESH], [STARS + MESH, CLOUDS * share]].map(([y, h]) => [0, y, WIDTH, h]);
  // One step of dt. bin ≥ 0 also draws the star-formation lottery; move = 0 holds everything still (used to give the discs a past).
  const stepOnce = (dt, bin, move = 1) => {
    const a = orbit.at(sim), b = orbit.at(sim + dt * move), tex = { uPos: state.r.tex[0], uVel: state.r.tex[1], ...gridU };
    E.points(deposit, { ...tex, uFirst: gasFirst, uStride: 4, uLum: lum.map(x => x / share) }, nGas / 4 * share, grid, { blend: 'add', clear: true });
    const U = { ...tex, ...ends(a, b), uN: normals, uS: scales, uDt: dt, uMove: move, uBin: bin, uSlosh: [churn(sim + dt / 2 - orbit.together), sim] };
    for (const viewport of rows().slice(0, 2)) E.pass(step, U, state.w, { viewport });
    E.pass(stepGas, U, state.w, { viewport: rows()[2] });
    state.swap(); sim += dt * move;
  };
  // Run until the last step is at or just past `to`, with long strides while there is far to go. Not in the 45 Myr before QUIET, though: that is
  // where the rate of star formation is measured that all later ones are compared with, and it depends a little on the stride.
  function* advance(to) {
    while (sim < to - 1e-6) {
      const from = sim, reference = share === 1 && sim >= QUIET - 45 && sim < QUIET, dt = to - sim > 8 && !reference ? 6 : STEP;
      const bin = Math.floor((sim + dt) / BIN), draw = bin > Math.floor(sim / BIN);
      stepOnce(dt, draw ? bin + 1000 : -1);
      for (const k of [0, 1]) if (phase(sim, k) < phase(from, k)) recordNow(k);
      if (draw && dt === STEP && share === 1) measure();
      yield;
    }
    now = to;
  }
  // How much gas the last draw has turned into stars. One draw is noisy: before the encounter, take the mean of about six; later, of about four.
  const measure = () => {
    const calm = sim <= QUIET; E.pass(meter, { uPos: state.r.tex[0], uLum: lum }, gauge);
    E.readAsync(gauge).then(px => {
      let sum = 0; for (let i = 0; i < px.length; i += 4) sum += px[i];
      if (calm) rate = calmRate = lerp(calmRate, sum, Math.max(1 / ++draws, 1 / 6)); else rate = lerp(rate, sum, 0.25);
    });
  };
  // Build both galaxies and run them to `to`. That is more work than fits into a frame: these are generators, so that it can be spread over several.
  // A preview (part < 1) has the whole mesh and a prefix of the stars and the gas, and starts at QUIET.
  function* rebuild(to, part = 1) {
    const { ratio, closest, tilt } = scene.c; used = { ratio, closest, tilt }; orbit = encounter(used);
    sim = part < 1 ? QUIET : T0; share = part; reused = true; draws = 0; normals = axes(tilt).flat(); scales = [1, Math.sqrt(ratio)];
    lum = [1, 2 * ratio];                              // the intruder has half as many particles, so each stands for twice as much
    const { c, w } = orbit.at(sim), U = { uC: c.flat(), uW: w.flat(), uN: normals, uS: scales, uStart: sim };
    for (const viewport of rows()) E.pass(init, U, state.w, { viewport });
    state.swap(); recordNow(2, PATTERN / 2);
    for (let b = Math.ceil((100 - (to - sim)) / BIN); b > 0; b--) { stepOnce(BIN, 1000 + Math.floor(sim / BIN) - b, 0); yield; }    // 100 Myr of births
    yield* advance(to);
  }
  const finish = work => { while (!work.next().done); };
  const again = () => { job = rebuild(QUIET); leaving = 1; fade = 1.5; };
  const PREVIEW = 1 / 8;                               // share of the stars and the gas that follow a moving slider
  // Bring the simulation to the moment that this frame shows. False while a rebuild is under way: the last picture stays up.
  const drive = s => {
    if (!s.free) { const to = clock(s.t); finish(to < sim - 2 * STEP ? rebuild(to) : advance(to)); return true; }
    const moved = Object.keys(used).some(k => used[k] !== scene.c[k]);
    if (moved && !(job && share < 1)) { job = rebuild(clamp(now, 90, 260), PREVIEW); settling = 0.3; leaving = 0; }
    else if (!job && settling > 0 && (settling -= s.dt) <= 0) { job = rebuild(now); leaving = 1; fade = 0.5; }
    else if (!job && now > Math.min(orbit.together, 900) + 380) again();
    if (!job) finish(advance(now + 30 * Math.min(s.dt, 0.1)));
    for (let i = share < 1 ? 16 : 12; job && i > 0; i--) if (job.next().done) job = null;              // so many steps a frame
    return !job;
  };

  /* ── the script: where the camera stands and how each moment is developed ── */
  const CLOCK = [[-4, -345], [-2, T0], [0, -250], [8, 0], [17, 250], [21, 366], [24, 430], [28, 480]];
  const clock = path(CLOCK), second = path(CLOCK.map(([t, T]) => [T, t]));             // film second → Myr, and back, near enough
  // The eye looks at a point between the galaxies (0 the larger, 1 the intruder) from a distance, azimuth and elevation. What sweeps past it flashes:
  // tools/flash.mjs limits how fast the last plunge can be, and how dark the dust in it (see `lanes` and `clumps` below).
  const shot = {
    dist: path([
      [-4, 1.1], [-2, 1.2], [-1, 1.55], [0, 2.9], [0.7, 5.8], [1.4, 11.5], [2.2, 18], [3.2, 25], [4.4, 35.5], [5.6, 41], [7, 30], [8, 24], [9, 25],
      [10, 34], [11.4, 54], [12.4, 64.5], [14, 65], [16.2, 27], [17.1, 17.5], [17.7, 20], [18.4, 23.5], [19.3, 26], [20, 25.5], [20.6, 20.5], [21, 14.8],
      [21.4, 9.2], [21.9, 4.3], [22.5, 1.55], [23.2, 0.42], [24, 0.09], [25, 0.013],
    ].map(([t, d]) => [t, Math.log(d)])),
    between: path([[1.5, 0], [5.6, 0.47], [8, 0.36], [9.7, 0.25], [12.2, 0.45], [14, 0.5], [30, 0.5]]),
    azimuth: path([
      [-4, 232], [2, 214], [5, 200], [6.5, 178], [8, 159], [9, 157], [10.2, 166], [12, 180], [14, 180], [16.2, 160], [17.1, 155], [17.9, 143], [18.6, 142],
      [19.6, 155], [21, 158], [26, 140],
    ]),
    elevation: path([
      [-4, 72], [2, 60], [5, 48], [6.5, 36], [8, 28], [9, 28], [10.2, 38], [12, 51], [14, 54], [16.2, 33], [17.1, 27], [17.8, 24], [18.5, 30], [19.6, 44],
      [21, 44], [26, 36],
    ]),
    roll: path([[-2, -0.25], [5, 0], [14, 0], [18, -0.04], [21, -0.4], [25, -1]]),
  };
  // How each moment is developed: by time alone, never by where a visitor has put the eye, so that the mouse wheel cannot change what there is to see.
  // stretch: how far faint light is lifted. dust, young: factors on the dust and on the light of young stars. haze: light of the bulges. share: how
  // much shows of all that is simulated. streaks, lanes: the stars that fly past, and the dust close to a nucleus, both drawn. clumps: of dust along a
  // ray; the fewer they are, the more light slips between them.
  const look = through([
    // second  gain  contrast  colour  bleach  stretch  dust  young  haze   share  streaks  lanes  clumps
    [-2,       0.86, 2.3,      1.3,    0.5,    1.5,     1,    1,     2.2,   0,     0.9,     1,     4],
    [-1,       0.8,  2,        1.35,   0.55,   3,       0.75, 2,     2.1,   0.2,   1,       1,     4],
    [0,        0.76, 1.62,     1.55,   0.6,    4.5,     0.7,  3.2,   2.6,   0.75,  1,       1,     4],
    [0.7,      0.82, 1.6,      1.4,    0.65,   6,       0.95, 3.2,   4.5,   1,     0.7,     1,     4],
    [1.4,      0.95, 1.8,      1.25,   0.72,   7,       1.6,  2.2,   8,     1,     0.4,     1,     4],
    [2.4,      0.99, 1.68,     1.29,   0.73,   8,       1.6,  2.2,   8,     1,     0,       1,     4],
    [5,        1,    1.5,      1.3,    0.7,    13,      1.4,  1.7,   8,     1,     0,       1,     4],
    [7.4,      1,    1.6,      1.3,    0.7,    10,      1.6,  2.2,   8,     1,     0,       1,     4],
    [9,        1,    1.6,      1.3,    0.7,    12,      1.6,  2.2,   8,     1,     0,       1,     4],
    [10.6,     1,    1.42,     1.3,    0.7,    30,      1.2,  1.4,   8,     1,     0,       1,     4],
    [15.5,     1,    1.4,      1.3,    0.7,    34,      1.2,  1.4,   8,     1,     0,       1,     4],
    [16.5,     1,    1.55,     1.3,    0.7,    14,      1.8,  2.5,   8,     1,     0,       1,     4],
    [17.1,     1,    1.85,     1.3,    0.7,    7,       1.8,  2.5,   11,    1,     0,       1,     4],
    [17.8,     1,    1.65,     1.3,    0.7,    10,      1.8,  2.5,   9,     1,     0,       1,     4],
    [18.6,     1,    1.5,      1.3,    0.7,    14,      1.8,  2.5,   8,     1,     0,       1,     4],
    [20.3,     1,    1.5,      1.3,    0.7,    14,      1.8,  2.5,   8,     1,     0,       1,     4],
    [20.8,     1,    1.55,     1.3,    0.7,    12,      1.8,  2.4,   8,     1,     0.1,     0.7,   1.7],
    [21.1,     0.95, 1.7,      1.3,    0.7,    7,       1.7,  1.9,   7.5,   1,     0.45,    0.35,  1],
    [21.5,     0.88, 1.95,     1.3,    0.65,   4,       1.6,  1.5,   5.6,   1,     0.8,     0.25,  1],
    [21.8,     0.85, 2.05,     1.3,    0.6,    2.8,     1.5,  1.2,   4,     0.8,   1.2,     0.25,  1],
    [22.1,     0.85, 2.1,      1.3,    0.6,    2.5,     1.5,  1,     3.4,   0.35,  1.8,     0.25,  1],
    [22.4,     0.86, 2.1,      1.32,   0.6,    2.3,     1.5,  1,     2.1,   0,     3,       0.22,  1.5],
    [22.7,     0.86, 2.15,     1.34,   0.6,    2.1,     1.5,  1,     0.55,  0,     4.2,     0.2,   1.5],
    [23,       0.85, 2.2,      1.36,   0.55,   2,       1.5,  1,     0.135, 0,     5.4,     0.2,   1.5],
    [23.3,     0.85, 2.2,      1.38,   0.55,   2,       1.3,  1,     0.045, 0,     6.7,     0.15,  1.5],
    [23.6,     0.85, 2.2,      1.4,    0.5,    2,       1,    1,     0.04,  0,     8.2,     0.05,  1.5],
    [24,       0.85, 2.2,      1.4,    0.5,    2,       1,    1,     0.04,  0,     10,      0,     1.5],
  ].map(([t, ...x]) => [t, x]));
  const SWARM = 110000;                                // stars that streak past close to a nucleus
  const SHUTTER = 0.014;                               // s: how long each frame is exposed
  // For a visitor: the distance at rest; the part of the script that fits any distance; and contrast and stretch, which must show the tails all the time.
  const EXPLORE = { dist: 62, from: 2.4, to: 20.4, tone: [1.42, 30] };
  // Where the camera is meant to be at time t of the act, before a visitor moves it.
  const place = (t, free) => {
    const { c } = orbit.at(now);
    const az = DEG * (free ? 184 - 34 * Math.sin(t * 0.05) : shot.azimuth(t)), el = DEG * (free ? 50 - 14 * Math.sin(t * 0.031) : shot.elevation(t));
    return {
      dist: free ? EXPLORE.dist : Math.exp(shot.dist(t)), roll: free ? 0 : shot.roll(t),
      from: [Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)],
      target: mix3(c[0], c[1], free ? 0.5 * smooth(0.25, 0.7, E.input.zoom) : shot.between(t)),              // a visitor zooms in on the larger galaxy
    };
  };
  const camera = (t, s) => {
    const { dist, from, roll, target } = place(t, s.free);
    return E.camera({ eye: E.orbit(V.mad(target, from, dist), target), target, fov: 40, near: dist * 0.002, far: 1500, roll }, s.W, s.H);
  };

  const ADD = { blend: 'add', clear: true }, OVER = { blend: 'add' };
  /* ── checks: the shaders above, on private targets, against answers that do not come from them ── */
  const force = (p, n, s) => {                         // pull() again, written independently in double precision, straight from the potentials
    const x = V.mul(p, 1 / s), z = V.dot(x, n), r = V.len(x), w = Math.hypot(z, DISC.b), q = Math.sqrt(r * r - z * z + (DISC.a + w) ** 2);
    const inward = G * (NUC.M / Math.hypot(r, NUC.b) ** 3 + BULGE.M / Math.hypot(r, BULGE.b) ** 3 + HALO.M / (r * (r + HALO.a) ** 2) + DISC.M / q ** 3);
    return V.mad(V.mul(x, -inward), n, -G * DISC.M * z * DISC.a / (w * q ** 3));
  };
  const energy = ([x, v]) => {
    const r = V.len(x), q = Math.hypot(x[0], x[2], DISC.a + Math.hypot(x[1], DISC.b));
    return V.dot(v, v) / 2 - G * (NUC.M / Math.hypot(r, NUC.b) + BULGE.M / Math.hypot(r, BULGE.b) + HALO.M / (r + HALO.a) + DISC.M / q);
  };
  const spin = ([x, v]) => x[2] * v[0] - x[0] * v[2];
  const circular = r => Math.sqrt(-force([r, 0, 0], UP, 1)[0] * r);
  const FAR = [1e7, 0, 0], ALONE = { together: Infinity, at: () => ({ c: [[0, 0, 0], FAR], w: [[0, 0, 0], [0, 0, 0]] }) };
  // Fly stars [[x, v], …] through the real step shader.
  const fly = (stars, { from = 0, span, dt, orbit = ALONE, normals = [UP, UP], scales = [1, 1] }) => {
    const n = stars.length, t = E.pair({ w: n, h: 1, fmt: ['rgba32f', 'rgba32f'], filter: 'nearest' });
    [0, 1].forEach(k => t.r.tex[k].upload(new Float32Array(stars.flatMap(b => [...b[k], 0]))));
    for (let i = 0; i < Math.round(span / dt); i++) {
      const at = from + i * dt, uSlosh = [churn(at + dt / 2 - orbit.together), at], centres = ends(orbit.at(at), orbit.at(at + dt));
      E.pass(step, { ...centres, uN: normals.flat(), uS: scales, uDt: dt, uMove: 1, uSlosh, uPos: t.r.tex[0], uVel: t.r.tex[1] }, t.w); t.swap();
    }
    const [x, v] = [0, 1].map(attachment => E.read(t.r, { attachment })), at = (a, i) => Array.from(a.subarray(4 * i, 4 * i + 3)); t.free();
    return stars.map((_, i) => [at(x, i), at(v, i)]);
  };
  // The same flight by an independent route: fourth-order Runge–Kutta–Nyström in double precision.
  const reference = (stars, { from, span, orbit, normals, scales, h = 0.5 }) => {
    const pull = (x, { c }, t) => {
      const a = V.add(force(V.sub(x, c[0]), normals[0], scales[0]), force(V.sub(x, c[1]), normals[1], scales[1]));
      const strength = churn(t - orbit.together) * Math.exp(-V.dot(x, x) / 100);
      return strength === 0 ? a : WAVES.k.reduce((sum, k, j) => V.mad(sum, k, strength * Math.cos(V.dot(x, k) + WAVES.pace[j] * t + WAVES.phase[j])), a);
    };
    for (let i = 0; i < span / h; i++) {
      const t = from + i * h, [c0, c1, c2] = [0, h / 2, h].map(d => orbit.at(t + d));
      stars = stars.map(([x, v]) => {
        const a0 = pull(x, c0, t), a1 = pull(V.mad(V.mad(x, v, h / 2), a0, h * h / 8), c1, t + h / 2);
        const a2 = pull(V.mad(V.mad(x, v, h), a1, h * h / 2), c2, t + h);
        return [x.map((_, k) => x[k] + h * v[k] + h * h / 6 * (a0[k] + 2 * a1[k])), v.map((_, k) => v[k] + h / 6 * (a0[k] + 4 * a1[k] + a2[k]))];
      });
    }
    return stars;
  };
  const discStars = (n, seed) => {
    const r = rng(seed);
    return Array.from({ length: n }, () => {
      const R = r.range(1.5, 15), a = r() * TAU, v = circular(R), z = r.normal() * 0.2;
      return [[R * Math.cos(a), z, R * Math.sin(a)], [v * (Math.sin(a) + r.normal() * 0.12), r.normal() * 0.02, v * (r.normal() * 0.12 - Math.cos(a))]];
    });
  };
  const worstChange = what => {                        // over a billion years
    const before = discStars(96, 3), after = fly(before, { span: 1000, dt: 1 });
    return Math.max(...before.map((b, i) => Math.abs(what(after[i]) / what(b) - 1)));
  };
  // How many of n stars of the intruder's disc end up more than 25 kpc (times its scale) from its centre, 150 million years after the pass. tilt is
  // the slider "Spin of the intruder". `fly` is the shader above or, to find the answer in double precision, reference().
  const thrown = (fly, tilt, n) => {
    const orbit = encounter({ ratio: 0.6, closest: 7 }), s = Math.sqrt(0.6), normals = axes(tilt), { c, w } = orbit.at(QUIET), end = orbit.at(150).c[1];
    const e1 = V.norm(V.cross(normals[1], [1, 0, 0])), e2 = V.cross(e1, normals[1]), seat = ([x, y, z]) => V.mad(V.mad(V.mul(e1, x), normals[1], y), e2, z);
    const stars = discStars(n, 7).map(([x, v]) => [V.mad(c[1], seat(x), s), V.mad(w[1], seat(v), Math.sqrt(s))]);
    return fly(stars, { from: QUIET, span: 150 - QUIET, dt: STEP, orbit, normals, scales: [1, s] }).filter(([x]) => V.dist(x, end) > 25 * s).length;
  };
  const weigh = E.shader('galaxy.weigh', `
#include <galaxy-id>
#include <galaxy-grid>
#include <galaxy-view>
#include <galaxy-order>
#include <galaxy-dust>
out vec4 o; void main(){ int i = GAS_FIRST + int(gl_FragCoord.x); o = vec4(unsettled(texelFetch(uPos, texelOf(i), 0).xyz)*dustOf(i, 20.0)); }`);
  // A dusty disc, tilted, with stars in it, above it and below: the share of their light that gets through in R, V and B, painted by the shaders of
  // the film and summed star by star. With this much dust, 5% more of it takes 1% of the light, which the test does not let pass.
  const throughDust = async (dust = 3.2) => {
    const W = 512, H = 256, stars = 1024, clouds = 512, GAS = 14, r = rng(3);                        // GAS: radius of a cloud, in pixels
    const n = V.norm([0.3, 0.6, 0.75]), e1 = V.norm(V.cross(n, UP)), e2 = V.cross(n, e1), cam = E.camera({ eye: [0, 0, 60], target: [0, 0, 0], fov: 13 }, W, H);
    const place = high => {
      const R = 6 * Math.sqrt(r()), a = r() * TAU; return V.mad(V.mad(V.mul(e1, R * Math.cos(a)), e2, R * Math.sin(a)), n, high * r.normal());
    };
    const X = Array.from({ length: stars + clouds }, (_, i) => place(i < stars ? 0.6 : 0.1)), data = new Float32Array(WIDTH * (STARS + MESH + 1) * 4);
    X.forEach((x, i) => data.set([...x, 0], 4 * (i < stars ? i : gasFirst + i - stars)));
    const target = (w, h, fmt, o) => E.target({ w, h, fmt, ...o }), two = ['rgba16f', 'rgba16f'];
    const bodies = target(WIDTH, STARS + MESH + 1, ['rgba32f', 'rgba32f'], { filter: 'nearest' }), slab = target(W / 4, H / 4, [...two, ...two]);
    const cloudy = target(W / 2, H / 2, two), starry = target(W / 2, H / 2, two), out = target(W, H, 'rgba32f'), weights = target(clouds, 1, 'rgba32f');
    const none = flat([0, 0, 0, 0]), empty = flat([0, 0, 0, 0], WIDTH, MESH), wide = flat([3.2, GAS, 0, 0]), thick = flat([20 / gridU.uSigma, 0, 0, 0]);
    bodies.tex[0].upload(data); bodies.tex[1].upload(data.map((_, i) => i % 4 === 3 ? 1 : 0));
    const U = {
      ...cam.u, ...gridU, uGrid: thick, uFwd: cam.fwd, uPix: 2 * Math.tan(cam.fov / 2) / H, uFar: 60, uNear: [1, 2], uPad: [1, 1], uRes: [W, H],
      uC: [0, 0, 0, 0, 0, 0], uN: [...n, ...n], uS: [1, 1], uLum: [1, 1], uExt: EXT, uPos: bodies.tex[0], uVel: bodies.tex[1], uAgo: 0, uFirst: gasFirst,
      uMat: mat.r, uNoise: noise, uMix: [0, 0], uAge: [0, 0], uKernel: wide, uSlice: slab.tex, uSettled: 0, uDisc: 0, uDiscH: 1, uDiscN: [...n, ...n],
      uSpiral: [0, 0], uDetail: 0, uBroad: 0, uTurn: 0, uShift: 0, uBulge: 0, uCusp: 1, uClumps: 4, uSlide: 0,
      uBeta: 1, uGain: 0, uContrast: 1, uHigh: 1, uVivid: 1, uBleach: 0,       // no display stretch: light in, light out
    };
    const seen = uDust => {
      E.points(slices, { ...U, uDust, uStride: 1, uDown: 4, uCount: clouds }, clouds, slab, ADD);
      E.points(gasLight, { ...U, uDust, uYoung: 0, uDiffuse: 0, uGrain: 0, uLeastGas: 0.1, uCount: clouds }, clouds, cloudy, ADD);
      E.points(starLight, { ...U, uSheet: empty, uLight: 1, uCount: stars }, stars, starry, ADD);
      E.pass(compose, { ...U, uPadKnots: [1, 1], uGasA: cloudy.tex[0], uGasB: cloudy.tex[1], uStarA: starry.tex[0], uStarB: starry.tex[1], uKnots: none }, out);
      const px = E.read(out), sum = [0, 0, 0]; for (let i = 0; i < px.length; i++) if (i % 4 < 3) sum[i % 4] += px[i]; return sum;
    };
    const clear = seen(0), dusty = seen(dust), through = [0, 0, 0];
    E.pass(weigh, { ...U, uDust: dust }, weights);
    // The same sum, star by star. x and y: place in the picture, in pixels; z: distance; high: height above the disc, on the side we see.
    const weight = E.read(weights), at = X.map(([x, y, z]) => ({ x: x / (60 - z) / U.uPix, y: y / (60 - z) / U.uPix, z: 60 - z, high: V.dot([x, y, z], n) }));
    for (const p of at.slice(0, stars)) {
      let front = 0, all = 0;
      at.slice(stars).forEach((c, i) => {
        const q = ((p.x - c.x) ** 2 + (p.y - c.y) ** 2) / GAS ** 2; if (q >= 1) return;
        const tau = weight[4 * i] * 3 / (Math.PI * (GAS * U.uPix * c.z) ** 2) * (1 - q) ** 2; all += tau;
        if (c.high > p.high) front += tau;             // the clouds are flat, and lie in the plane of the disc
      });
      const clumped = all > 0 ? 4 * (1 - Math.exp(-all / 4)) / all : 1;
      [0.751, 1, 1.337].forEach((A, k) => { through[k] += Math.exp(-A * front * clumped) / stars; });
    }
    [bodies, cloudy, starry, out, slab, weights, none, empty, wide, thick].forEach(t => t.free());
    return [dusty.map((x, k) => x / clear[k]), through];
  };
  const flat = (value, w = 4, h = 4) => { const t = E.target({ w, h }); E.begin(t, { clear: value }); return t; };
  const tests = [
    {
      name: 'Once around, at this pace, for a star 8 kpc out', unit: 'million years', get expect() { return TAU * 8 / circular(8); }, tol: 0.001,
      source: '2πr/v_c from the potentials of Plummer, Miyamoto & Nagai (1975) and Hernquist (1990), in double precision',
      run: async () => {
        const [[x]] = fly([[[8, 0, 0], [0, 0, -circular(8)]]], { span: 180, dt: 0.5 }); return TAU * 180 / ((Math.atan2(-x[2], x[0]) + TAU) % TAU);
      },
    }, {
      name: 'Energy lost or gained by 96 stars in a billion years (worst)', unit: 'of E', expect: 0, abs: 1e-3,
      source: 'Conserved exactly in a static potential; leapfrog in single precision leaves a small error',
      run: async () => worstChange(energy),
    }, {
      name: 'Angular momentum about the disc axis, same stars (worst)', unit: 'of L', expect: 0, abs: 1e-3,
      source: 'Conserved exactly in an axisymmetric potential',
      run: async () => worstChange(spin),
    }, {
      name: '64 stars through the whole act, step by step as in the film, against double precision (median miss)', unit: 'kpc', expect: 0, abs: 0.02,
      source: 'Independent fourth-order Runge–Kutta–Nyström integration, 730 million years, the merger included',
      run: async () => {
        const orbit = encounter({ ratio: 0.6, closest: 7 }), { c, w } = orbit.at(T0);
        const course = { from: T0, span: 730, dt: STEP, orbit, normals: axes(50), scales: [1, Math.sqrt(0.6)] };
        const stars = discStars(64, 5).map(([x, v]) => [V.add(x, c[0]), V.add(v, w[0])]), exact = reference(stars, course);
        return fly(stars, course).map(([x], i) => V.dist(x, exact[i][0])).sort((a, b) => a - b)[32];
      },
    }, {
      name: 'Stars thrown out of a disc that turns with the passing galaxy, for each one if it turns against it', expect: 1763 / 541, tol: 0.01,
      source: 'Toomre & Toomre 1972: it is direct passages that make tails. The number: the same 4,096 stars in double precision, 1,763 against 541',
      run: async () => { const [direct, retrograde] = [0, 180].map(tilt => thrown(fly, tilt, 4096)); return direct / retrograde; },
    }, {
      name: 'Starlight through 512 dust clouds, all stars and clouds mixed: error of the worst colour', unit: 'of the light', expect: 0, abs: 0.006,
      source: 'Sum over every star and every cloud in front of it, in double precision, with A(λ)/A(V) from table 3 of Cardelli, Clayton & Mathis 1989',
      run: async () => { const [seen, exact] = await throughDust(); return Math.max(...seen.map((x, k) => Math.abs(x / exact[k] - 1))); },
    },
  ];

  // Everything that is painted with particles, into textures: the running sum of dust, the gas, the young clusters, and the light of the stars too
  // faint to see one by one.
  const paint = (U, stars, gas, since) => {
    // Splat sizes and the sum of dust are smooth: a frame that also had to step the simulation may use the last ones again, but never twice running.
    reused = sim !== drawn && !reused; drawn = sim;
    if (!reused) {
      E.points(count, { ...U, uStride: 16, uStars: stars }, (stars + gas) / 16, rt.count, ADD); rt.count.t.mip();
      E.pass(kernel, { uCount: rt.count }, rt.kernel);
      E.points(slices, { ...U, uStride: 4, uDown: 4, uCount: gas / 4 }, gas / 4, rt.slices, ADD);
    }
    const ended = smooth(-60, 0, since), diffuse = lerp(0.6, 0.2, smooth(-100, 0, since));
    E.points(gasLight, { ...U, uCount: gas, uDiffuse: diffuse, uGrain: 1.25 * ended, uLeastGas: lerp(0.1, 0.18, ended), uPad: pads.half }, gas, rt.gas, ADD);
    E.points(clusters, { ...U, uStride: share < 1 ? 1 : 2, uYoung: 2.0 * share * U.uYoung, uPad: pads.full }, Math.min(gas, nGas / 2), rt.knots, ADD);
    const { w, h } = rt.stars; E.pass(sheet, { ...U, uLight: U.uLight * stars, uNow: now }, sheetMap);
    E.points(starLight, { ...U, uCount: stars, uSheet: sheetMap, uPad: pads.half }, stars, rt.stars, ADD);
    // Three blurs, 60° apart, make a round one. (Two at right angles would leave square corners where the width changes.) Where stars crowd only a
    // share of them is drawn, so the blur must not be narrower than their splats.
    const uLeast = Math.min(0.08 / (U.uPix * U.uFar), 50);
    [rt.stars, rt.blur, rt.soft, rt.stars].reduce((from, to, i) => {
      const a = i * TAU / 6, uAxis = [Math.cos(a) * 0.41 / w, Math.sin(a) * 0.41 / h];
      E.pass(smoothStars, { uA: from.tex[0], uB: from.tex[1], uKernel: rt.kernel, uPad: pads.half, uLeast, uAxis }, to); return to;
    });
    E.points(ribbon, { ...U, uSheet: sheetMap, uPad: pads.half }, WIDTH + 2, rt.blur, { ...ADD, mode: 'strip', instances: 2 * (MESH - 1) });
    const [a, b] = [0.7, 0.28].map(kpc => clamp(kpc / (U.uPix * U.uFar), 2.5, 40) / 2);
    const uLod = [a, b].map(x => Math.max(Math.log2(x / 2.5), 0));                   // wide steps look at a coarser copy
    const softening = (from, to, x, y, o) => {
      from.tex.forEach(t => t.mip());
      E.pass(soften, { uA: from.tex[0], uB: from.tex[1], uLod, uOldStep: [a * x, a * y], uYoungStep: [b * x, b * y] }, to, o);
    };
    softening(rt.blur, rt.soft, 1 / w, 0); softening(rt.soft, rt.stars, 0, 1 / h, OVER);
  };
  const scene = {
    controls: [
      { id: 'ratio', label: 'Mass of the intruder', min: 0.15, max: 1, step: 0.05, value: 0.6, unit: '×' },
      { id: 'closest', label: 'Closest approach', min: 3, max: 20, step: 0.5, value: 7, unit: 'kpc' },
      { id: 'tilt', label: 'Spin of the intruder', min: 0, max: 180, step: 5, value: 50, unit: '°' },
      { id: 'dust', label: 'Dust', min: 0, max: 3, step: 0.05, value: 1, unit: '×' },
    ],
    actions: [{ id: 'again', label: 'Collide again', run: again }],
    about: {
      title: 'Two galaxies collide', eq: 'd²x/dt² = −∇Φ₁(x − x₁) − ∇Φ₂(x − x₂)',
      text: 'Each galaxy is a bulge, a disc and a halo of dark matter. The two centres fall together, pass, and fall together again, because friction ' +
        'with the dark matter takes their energy. Hundreds of thousands of stars and gas clouds are followed through the pull of both. (The haloes ' +
        'keep their shape, the stars do not pull on one another, and a few waves of extra gravity stand in for the churning of the merger itself.) ' +
        'The side of a disc that faces the intruder is pulled harder than its far side, so the disc is drawn out into a bridge and a long tail. Stars ' +
        'almost never collide, but gas clouds do: the gas piles up, darkens into dust lanes and breaks into new stars, blue clusters and pink ' +
        'hydrogen lit by them. (How fast the gas in the tails does so was set by eye.) The large shapes are all orbits. Close to each nucleus the ' +
        'fine dust lanes are a drawn pattern, and the stars that streak past in the dive are placed at random. Turn the spin of the intruder to ' +
        '100° or more and its long tail breaks up into loops and plumes that hold about half as many stars.',
      refs: [
        'Toomre & Toomre 1972, Galactic bridges and tails', 'Miyamoto & Nagai 1975 and Hernquist 1990, potentials of discs and haloes',
        'Kalnajs 1973, spiral arms as crowded orbits', 'Lynden-Bell 1967, violent relaxation', 'Kennicutt 1998, star formation against gas density',
        'Barnes 2004, star formation where gas streams collide', 'Takahashi & Imada 1984, a leapfrog that looks ahead',
        'Cardelli, Clayton & Mathis 1989, reddening by dust', 'Abel, Hahn & Kaehler 2012, tracing a sheet in phase space',
        'Elmegreen, Kaufman & Thomasson 1993, large clouds in tails', 'Lupton et al. 2004, colour images from asinh stretches',
      ],
    },
    post: { bloom: 0.07, ca: 0 },

    *init() {
      state = E.pair({ w: WIDTH, h: ROWS, fmt: ['rgba32f', 'rgba32f'], filter: 'nearest' });
      mat = E.pair({ w: WIDTH, h: CLOUDS, fmt: 'rgba32f', filter: 'nearest' });
      sheetMap = E.target({ w: WIDTH, h: MESH, filter: 'nearest' });
      yield 0.4;
      const [cells, tiles, cell] = E.q ? [[160, 32, 160], [8, 4], 0.7] : [[112, 24, 112], [6, 4], 1];
      grid = E.target({ w: cells[0] * tiles[0], h: cells[2] * tiles[1] });
      gauge = E.target({ w: WIDTH / 32, h: CLOUDS / 32, fmt: 'rgba32f', filter: 'nearest' });
      gridU = { uGrid: grid, uCells: cells, uTiles: tiles, uCell: cell, uSigma: GAS_MASS / (nGas * 2 / 3) / (cell * cell * 1e6) };
      noise = E.target({ w: 1024, h: 1024, fmt: 'r16f', filter: 'mip', wrap: 'repeat', aniso: E.q > 1 ? 8 : 2 }); E.pass(turbulence, {}, noise); noise.t.mip();
    },
    resize(W, H) {
      if (rt) Object.values(rt).forEach(t => t.free());
      // the margin keeps splats whose centres have left the frame
      const at = (scale, margin, fmt, o) => E.target({ w: Math.ceil(W / scale) + 2 * margin, h: Math.ceil(H / scale) + 2 * margin, fmt, ...o });
      const inside = (t, margin) => [1 - 2 * margin / t.w, 1 - 2 * margin / t.h], two = ['rgba16f', 'rgba16f'], mip = { filter: 'mip' };
      rt = {
        count: at(8, 0, 'rg16f', mip), kernel: at(8, 0, 'rg16f'), slices: at(4, 0, [...two, ...two]), gas: at(2, 24, two), knots: at(1, 16, 'rg16f'),
        stars: at(2, 24, two), blur: at(2, 24, two, mip), soft: at(2, 24, two, mip), last: at(1, 0, 'rgba16f'),
      };
      pads = { half: inside(rt.stars, 24), full: inside(rt.knots, 16) }; leaving = 0; reused = true;
    },
    enter({ free }) { job = null; settling = leaving = 0; finish(rebuild(free ? 120 : T0)); },
    frame(out, s) {
      if (!drive(s)) return;
      if (leaving === 1) E.pass(keep, { uFrom: out, uShare: 1 }, rt.last);                            // `out` still holds the frame before

      const cam = camera(s.t, s), before = camera(s.t - SHUTTER, s);
      const k = orbit.at(now), since = now - orbit.together, merged = k.separation < 1.5, centre = V.mul(V.add(k.c[0], k.c[1]), 0.5);
      // The moment of the script; a visitor gets the one at which the film's own encounter has come as far. reach is the distance the camera is meant to
      // have then, D the one it has.
      const moment = s.free ? clamp(second(now * 346 / orbit.together), EXPLORE.from, EXPLORE.to) : s.t;
      const reach = s.free ? EXPLORE.dist : Math.exp(shot.dist(s.t)), D = Math.min(V.dist(cam.eye, centre), V.dist(cam.eye, k.c[0]));
      const [gain, contrastNow, vivid, bleach, stretchNow, dust, young, haze, part, streaks, lanes, clumps] = look(moment);
      const [contrast, stretch] = s.free ? EXPLORE.tone : [contrastNow, stretchNow];
      // The inner dust is a disc in closed form while the first seconds are too close for particles, and again, 1 kpc wide, where the gas has sunk to
      // the merged nucleus.
      const inner = smooth(-228, -245, now), settled = smooth(0, 60, since), smallAxis = axis(33, -50);
      const age = [phase(now, 0), phase(now, 1)], weight = age.map(x => 1 - Math.abs(2 * x - 1)), norm = Math.hypot(...weight);
      const stars = nStar * share, gas = nGas * share;
      const U = {
        ...cam.u, ...gridU, uFwd: cam.fwd, uPix: 2 * Math.tan(cam.fov / 2) / s.H, uPad: [1, 1], uRes: [s.W, s.H], uBefore: before.vp,
        uFar: D, uNear: [Math.min(0.3 * reach, 1.5), Math.min(0.7 * reach, 5)], uC: k.c.flat(), uN: normals, uS: scales, uLum: lum, uExt: EXT,
        uPos: state.r.tex[0], uVel: state.r.tex[1], uAgo: now - sim, uFirst: gasFirst, uMat: mat.r, uNoise: noise, uKernel: rt.kernel, uSlice: rt.slices.tex,
        uMix: weight.map(x => x / norm), uAge: age.map(x => x * PATTERN),
        uLight: 220 / stars * part, uYoung: 340 / gas * young * part * (1 + 0.05 * s.m.kick), uDust: 6800 / gas * scene.c.dust * dust * part * (1 - inner),
        uSettled: settled, uDisc: scene.c.dust * dust * lanes * (24 * inner + 12 * settled), uDiscH: merged ? 0.5 : 6.5,
        uDiscN: merged ? [...smallAxis, ...smallAxis] : normals,
        uBeta: stretch, uGain: 1.03 / Math.asinh(stretch) * gain, uContrast: contrast, uHigh: 0.02 * gain * clamp(reach / 4, 0.1, 1),
      };
      simulated = part > 0;
      if (simulated) paint(U, stars, gas, since);
      else { reused = true; for (const t of [rt.slices, rt.gas, rt.knots, rt.stars]) E.begin(t, { clear: true }); }

      const light = { uStarA: rt.stars.tex[0], uStarB: rt.stars.tex[1] };
      E.pass(compose, {
        ...U, ...light, uPad: pads.half, uGasA: rt.gas.tex[0], uGasB: rt.gas.tex[1], uKnots: rt.knots, uPadKnots: pads.full,
        uDetail: 1.1, uBroad: 1.1, uSpiral: [smooth(1, 4, k.separation), smooth(1.5, 5, k.separation)], uTurn: now * 0.02, uShift: merged ? 0.57 : 0,
        uBulge: haze, uCusp: clamp(reach, 0.05, 1), uBleach: bleach, uVivid: vivid, uClumps: clumps,
        // The drawn lanes are blurred over their path in four exposures: as sharp as the stars, they would flicker as we fall past them.
        uSlide: merged ? 4 * Math.log(V.dist(before.eye, centre) / V.dist(cam.eye, centre)) : 0,
      }, out);
      if (simulated) {
        E.points(sky, { ...U, uUnit: s.H / 872, uStars: 900 }, 5400, out, OVER);
        E.points(points, { ...U, ...light, uSpark: 10.5 / nStar * part * lerp(1.8, 1, smooth(6, 40, reach)), uPad: pads.half },
          Math.min(stars, nStar * 3 / 8), out, OVER);
      }
      if (streaks > 0) {
        E.points(swarm, { ...U, uCore: merged ? centre : k.c[0], uD: D, uGlow: streaks }, 4, out, { ...OVER, mode: 'strip', instances: SWARM });
      }
      if (leaving > 0) { E.pass(keep, { uFrom: rt.last, uShare: smooth(0, 1, leaving) }, out, { blend: 'alpha' }); leaving -= s.dt / fade; }
    },
    facts() {
      const { separation } = orbit.at(now), n = x => x.toLocaleString('en-US');
      return [
        simulated ? `${n(nStar * share)} stars, ${n(nGas * share)} gas clouds` : `${n(SWARM)} stars, placed at random`,
        `${Math.round(now - T0)} million years`, `${separation.toFixed(separation < 10 ? 1 : 0)} kpc apart`,
        `star formation ×${share < 1 ? '–' : (rate / calmRate).toFixed(1)}`,
      ];
    },
    tests,
  };
  return scene;
});
