// Act VI, LIFE: two million Physarum agents (Jeff Jones, 2010: sense, rotate, move, deposit).
// Agent state lives in an rgba32f texture, the trails in an rgba16f map with one channel per species.
(() => {
  'use strict';
  const { clamp, lerp, smoothstep } = EM.util;

  const AW = 2048, AH = 1024, AGENTS = AW * AH;
  const SIM_PIXELS = 1920 * 1080;
  const VIEW = 0.91;            // fraction of the trail map on screen; the walls stay out of frame
  const MAX_NODES = 64;
  const DEPOSIT = 0.1;

  // Choreography, smoothed between keys. Lengths in trail-map pixels, angles in degrees.
  //   so sensor distance, sa sensor angle, ra turn angle, ss step, rep species repulsion,
  //   decay trail retention, diff diffusion, mod density feedback on the sensor distance,
  //   cap/crowd preferred trail density and aversion above it, food attraction,
  //   resp respawn rate at food, squash display compression of dense tubes,
  //   mix rate at which agents rejoin the species that holds their territory
  const WEB   = { so: 12, sa: 45, ra: 20, ss: 1.3, rep: 0.6, decay: 0.9, diff: 0.7, mod: 0.0, cap: 3.0, crowd: 0.5, food: 0, resp: 0, squash: 0, mix: 0 };
  const CELLS = { so: 9, sa: 23, ra: 45, ss: 1.0, rep: 0.6, decay: 0.9, diff: 0.7, mod: 0.0, cap: 2.0, crowd: 0.5, food: 0, resp: 0, squash: 0, mix: 0 };
  const ROADS = { so: 32, sa: 22, ra: 30, ss: 2.4, rep: 0.8, decay: 0.9, diff: 0.5, mod: 0.2, cap: 10.0, crowd: 0.4, food: 0, resp: 0, squash: 0, mix: 0 };
  const LINK  = { so: 24, sa: 32, ra: 40, ss: 2.6, rep: 0.5, decay: 0.87, diff: 0.6, mod: 0.4, cap: 14.0, crowd: 0.3, food: 1.5, resp: 0.01, squash: 0.1, mix: 0 };
  const HOLD  = { ...LINK, so: 20, ss: 1.6, resp: 0.004 };
  const BURST = { ...WEB, so: 20, sa: 32, ra: 28, ss: 2.6 };
  const SHOW = [
    [0.0, BURST],                                          // the pre-run and the first moments
    [1.1, { ...WEB, so: 18, sa: 35, ra: 25, ss: 2.4 }],
    [2.4, WEB],
    [3.2, WEB],
    [4.3, CELLS],
    [5.4, CELLS],
    [6.2, ROADS],
    [8.3, ROADS],
    // Food arrives: a burst of respawns and faster decay pull the organism into it ...
    [8.75, { ...LINK, so: 18, ss: 2.0, decay: 0.84, food: 2.0, resp: 0.035, squash: 0.05 }],
    // ... and it grows out again, joining source to source.
    [9.5, { ...LINK, so: 30, ss: 2.4, resp: 0.006 }],
    [10.5, LINK],
    [13.0, { ...LINK, so: 22, ss: 1.8, resp: 0.006 }],
    [16.0, HOLD],
  ];

  // Sandbox: from 16 s on, the organism cycles through its morphologies for ever. Food arrives
  // at 24 s into one cycle and is eaten up 6 s into the next; each arrival brings a new layout.
  const CYCLE = 36;
  const free = (p) => ({ ...p, mix: 0.004 });
  const SANDBOX = [
    [0, HOLD], [6, HOLD], [9, free(WEB)], [12.5, free(WEB)], [14.5, free(CELLS)], [17, free(CELLS)],
    [19, free(ROADS)], [23, free(ROADS)], [24.3, { ...LINK, so: 18, decay: 0.84, food: 2.0, resp: 0.03 }], [25.2, { ...LINK, so: 30, ss: 2.4, resp: 0.006 }], [28, LINK], [CYCLE, HOLD],
  ];
  const paramsAt = (t) => (t <= 16 ? interpolate(SHOW, t) : interpolate(SANDBOX, (t - 16) % CYCLE));

  // 36 cities around Tokyo Bay (lat, lon, size, label). Tero et al. 2010 used 36 oat flakes.
  // Label: 1 above right of the city, 2 below right, 3 above left (chosen to stay off the rail lines).
  const TOKYO = [
    ['Tokyo', 35.681, 139.767, 1.0, 2], ['Yokohama', 35.466, 139.622, 0.8, 2], ['Kawasaki', 35.531, 139.697, 0.5],
    ['Chiba', 35.607, 140.106, 0.65, 2], ['Saitama', 35.906, 139.624, 0.65, 1], ['Hachioji', 35.656, 139.339, 0.55, 2],
    ['Tachikawa', 35.698, 139.414, 0.4], ['Machida', 35.542, 139.447, 0.4], ['Atsugi', 35.443, 139.362, 0.4],
    ['Odawara', 35.256, 139.155, 0.5, 2], ['Hiratsuka', 35.335, 139.349, 0.4], ['Fujisawa', 35.339, 139.49, 0.4],
    ['Yokosuka', 35.282, 139.672, 0.5], ['Kawagoe', 35.925, 139.486, 0.45], ['Tokorozawa', 35.799, 139.469, 0.4],
    ['Kumagaya', 36.147, 139.389, 0.45], ['Takasaki', 36.322, 139.013, 0.55], ['Maebashi', 36.39, 139.061, 0.55, 1],
    ['Utsunomiya', 36.559, 139.899, 0.65, 1], ['Oyama', 36.315, 139.801, 0.4], ['Mito', 36.37, 140.477, 0.65, 1],
    ['Tsukuba', 36.083, 140.077, 0.5, 3], ['Tsuchiura', 36.078, 140.205, 0.4], ['Kashiwa', 35.862, 139.971, 0.4],
    ['Funabashi', 35.695, 139.985, 0.45], ['Narita', 35.776, 140.318, 0.5, 1], ['Asahi', 35.72, 140.647, 0.5, 1],
    ['Kisarazu', 35.381, 139.925, 0.4], ['Tateyama', 34.996, 139.87, 0.5, 1], ['Mobara', 35.429, 140.288, 0.4],
    ['Kofu', 35.664, 138.568, 0.6, 1], ['Chichibu', 35.992, 139.085, 0.4], ['Otsuki', 35.611, 138.94, 0.4],
    ['Numazu', 35.096, 138.863, 0.55, 1], ['Atami', 35.096, 139.072, 0.4], ['Hitachi', 36.599, 140.651, 0.5],
  ].map(([name, lat, lon, size, label]) => ({
    name, size, label: label || 0,
    // Kilometres east and north of Tokyo station (local equirectangular projection).
    km: [(lon - 139.767) * 111.32 * Math.cos((35.7 * Math.PI) / 180), (lat - 35.681) * 110.95],
  }));

  // The real railways between those cities, stop by stop. Drawn straight from city to city: schematic.
  const RAILWAYS = [
    'Tokyo Kawasaki Yokohama Fujisawa Hiratsuka Odawara Atami Numazu',   // Tokaido
    'Tokyo Tachikawa Hachioji Otsuki Kofu',                              // Chuo
    'Tokyo Saitama Kumagaya Takasaki Maebashi',                          // Takasaki, Ryomo
    'Saitama Oyama Utsunomiya',                                          // Utsunomiya
    'Tokyo Kashiwa Tsuchiura Mito Hitachi',                              // Joban
    'Tokyo Funabashi Chiba Narita',                                      // Sobu, Narita
    'Chiba Kisarazu Tateyama',                                           // Uchibo
  ].map((line) => line.split(' '));
  const RAILS = RAILWAYS.reduce((n, line) => n + line.length - 1, 0);

  // One segment per hop, with its distance from Tokyo so that the lines can be drawn outwards.
  function railway(cities) {
    const at = new Map(cities.map((c) => [c.name, c.at]));
    const reach = new Map([['Tokyo', 0]]), ends = [], from = [];
    for (const line of RAILWAYS) {
      for (let i = 1; i < line.length; i++) {
        const a = at.get(line[i - 1]), b = at.get(line[i]), start = reach.get(line[i - 1]);
        ends.push(a[0], a[1], b[0], b[1]);
        from.push(start);
        reach.set(line[i], start + Math.hypot(b[0] - a[0], b[1] - a[1]));
      }
    }
    return { uSeg: new Float32Array(ends), uFrom: new Float32Array(from), far: Math.max(...reach.values()) };
  }

  // Food layouts for a trail map of w x h pixels, any aspect. Positions are in pixels, y up.
  function layouts(w, h, random) {
    const centre = [w * 0.52, h * 0.5], size = Math.min(w, h);
    const polar = (angle, r) => [centre[0] + Math.cos(angle) * r * size, centre[1] + Math.sin(angle) * r * size];
    const perKm = Math.min((h * 0.86) / 182, (w * 0.75) / 187);
    const tokyo = TOKYO.map((c) => ({ ...c, at: [w * 0.565 + (c.km[0] - 14) * perKm, h * 0.505 + (c.km[1] - 10) * perKm] }));
    const ring = Array.from({ length: 14 }, (_, i) => ({ size: 0.55, at: polar((i / 14) * 2 * Math.PI, 0.37) }));
    const spiral = Array.from({ length: 24 }, (_, i) => ({ size: 0.5, at: polar(i * 2.39996323, 0.43 * Math.sqrt((i + 0.5) / 24)) }));
    const hex = [];
    for (let q = -2; q <= 2; q++) {
      for (let r = Math.max(-2, -q - 2); r <= Math.min(2, -q + 2); r++) {
        hex.push({ size: 0.55, at: [centre[0] + (q + r / 2) * size * 0.2, centre[1] + r * size * 0.173] });
      }
    }
    const stars = [];
    while (stars.length < 22) {   // best-candidate sampling keeps them apart
      let best = null, gap = -1;
      for (let k = 0; k < 24; k++) {
        const p = [w * (0.14 + 0.74 * random()), h * (0.12 + 0.76 * random())];
        const d = Math.min(...stars.map((s) => Math.hypot(s.at[0] - p[0], s.at[1] - p[1])), Infinity);
        if (d > gap) { gap = d; best = p; }
      }
      stars.push({ size: 0.4 + 0.5 * random(), at: best });
    }
    return [
      { title: '36 CITIES AROUND TOKYO', note: 'food placed at real coordinates, after Tero et al., Science 2010', nodes: tokyo },
      { title: 'RING AND HUB', note: '14 food sources on a circle, one at the centre', nodes: [{ size: 1, at: centre }, ...ring] },
      { title: 'GOLDEN SPIRAL', note: '24 food sources, spaced by the golden angle', nodes: spiral },
      { title: 'HEXAGONAL LATTICE', note: '19 food sources on a triangular grid', nodes: hex },
      { title: 'CONSTELLATION', note: '22 food sources scattered by a seeded generator', nodes: stars },
    ].map((layout) => {
      // Each layout lights up outwards from its first node.
      const [first] = layout.nodes;
      const reach = (n) => Math.hypot(n.at[0] - first.at[0], n.at[1] - first.at[1]);
      const far = Math.max(...layout.nodes.map(reach));
      layout.nodes.forEach((n) => { n.delay = (1.3 * reach(n)) / far; });
      return layout;
    });
  }

  // The layout on the plate at scene time t (null between meals). The show's meal starts at 8.5 s.
  function mealAt(t) {
    const k = Math.floor((t - 4) / CYCLE);
    const born = k === 0 ? 8.5 : 4 + CYCLE * k, dies = k === 0 ? 22 : born + 18;
    return t >= born && t < dies ? { k, born, dies } : null;
  }

  // Length of the Euclidean minimum spanning tree (Prim), a yardstick for the organism's network.
  function mstLength(points) {
    if (points.length < 2) return 0;
    const best = points.map((p) => Math.hypot(p[0] - points[0][0], p[1] - points[0][1]));
    const done = new Set([0]);
    let total = 0;
    while (done.size < points.length) {
      let k = -1;
      for (let i = 0; i < points.length; i++) if (!done.has(i) && (k < 0 || best[i] < best[k])) k = i;
      total += best[k];
      done.add(k);
      for (let i = 0; i < points.length; i++) best[i] = Math.min(best[i], Math.hypot(points[i][0] - points[k][0], points[i][1] - points[k][1]));
    }
    return total;
  }

  function interpolate(keys, t) {
    let i = 0;
    while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
    const [t0, a] = keys[i], [t1, b] = keys[i + 1];
    const k = smoothstep(t0, t1, t);
    const out = {};
    for (const key in a) out[key] = lerp(a[key], b[key], k);
    return out;
  }

  const PALETTE = `
const vec3 SPECIES[3] = vec3[3](vec3(1.00, 0.48, 0.03), vec3(0.03, 0.58, 0.70), vec3(0.78, 0.07, 0.40));
const vec3 DEPTHS[3]  = vec3[3](vec3(0.62, 0.13, 0.00), vec3(0.00, 0.10, 0.52), vec3(0.28, 0.00, 0.42));
`;

  const AGENT_STEP = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uState, uTrail, uField;
uniform vec2 uSim;
uniform vec4 uSense;       // sensor angle, sensor distance, turn angle, step length
uniform vec4 uSocial;      // repulsion, food weight, respawn probability, density feedback
uniform vec2 uCrowd;       // preferred trail density, aversion above it
uniform vec4 uPointer;     // position (px), strength, radius
uniform vec4 uNodes[${MAX_NODES}];  // position (px), weight
uniform int uNodeCount;
uniform float uNorm;       // 1 / mean trail density
uniform uint uStep;
uniform float uMix;        // chance to rejoin the species that holds this territory
uniform float uEra;        // shifts the territory map from cycle to cycle
uniform vec2 uPaint;       // chance to re-emerge at the held pointer, species painted
#include <common>
#include <noise>

// Every step each 2x2 block of agents is re-ordered by position, so that neighbours in the
// texture stay neighbours on screen. The deposit pass then rasterises several times faster.
vec4 sortedAgent(ivec2 tc) {
  ivec2 offset = ivec2(int(uStep) & 1, int(uStep >> 1u) & 1);
  ivec2 base = ((tc + offset) & ~1) - offset;
  if (any(lessThan(base, ivec2(0))) || any(greaterThanEqual(base + 1, ivec2(${AW}, ${AH})))) return texelFetch(uState, tc, 0);
  vec4 q[4], t;
  for (int i = 0; i < 4; i++) q[i] = texelFetch(uState, base + ivec2(i & 1, i >> 1), 0);
#define ORDER(i, j, k) if (q[i].k > q[j].k) { t = q[i]; q[i] = q[j]; q[j] = t; }
  ORDER(0, 1, y) ORDER(2, 3, y) ORDER(0, 2, y) ORDER(1, 3, y) ORDER(1, 2, y)   // rows by y
  ORDER(0, 1, x) ORDER(2, 3, x)                                                 // then by x
  ivec2 local = tc - base;
  return q[local.x + 2 * local.y];
}

// Own trail attracts, the other species' trails repel; food and the pointer add to it.
float sense(vec2 p, int sp, float smell) {
  vec2 uv = p / uSim;
  vec2 edge = min(p, uSim - p);
  float margin = min(edge.x, edge.y);
  if (margin < 0.0) return -1e3;
  vec3 t = texture(uTrail, uv).rgb * uNorm;
  // Jones caps crowding with one agent per cell; here attraction peaks at a preferred density.
  float own = min(t[sp], uCrowd.x) - uCrowd.y * max(t[sp] - uCrowd.x, 0.0);
  // While there is food, the gold species pushes through the others to reach it.
  float repulsion = sp == 0 && uNodeCount > 0 ? uSocial.x / (1.0 + 4.0 * uSocial.y) : uSocial.x;
  float v = own - repulsion * (t.r + t.g + t.b - t[sp]);
  v += uSocial.y * texture(uField, uv).r * smell;
  vec2 d = p - uPointer.xy;
  float near = 1.0 + dot(d, d) / (uPointer.w * uPointer.w);
  v += uPointer.z / (near * near);
  return v - 3.0 * max(1.0 - margin / 20.0, 0.0);   // keep off the walls (inside the cropped border)
}

void main() {
  ivec2 tc = ivec2(gl_FragCoord.xy);
  vec4 a = sortedAgent(tc);
  uint id = uint(tc.x + tc.y * ${AW});
  vec3 rnd = vec3(pcg3d(uvec3(id, uStep, 0x5eedu))) * (1.0 / 4294967295.0);
  vec2 p = a.xy;
  float h = a.z;
  int kind = int(a.w + 0.5);          // species, +4 never recruited by food, +8 exploring
  int sp = kind & 3;
  // Food attracts the gold species and clears the others out of the way. Agents fresh from a
  // source ignore it for a while, so they set out instead of circling their birthplace.
  if ((kind & 8) != 0 && pcg(id ^ pcg(uStep + 7u)) < 0xffffffffu / 60u) kind &= ~8;
  float smell = sp != 0 ? -1.2 : (kind & 8) != 0 ? 0.0 : 1.0;

  float own = texture(uTrail, p / uSim)[sp] * uNorm;
  float so = uSense.y * (1.0 + uSocial.w * own / (1.0 + own));
  vec2 f = vec2(cos(h), sin(h));
  float F = sense(p + f * so, sp, smell);
  float L = sense(p + rot2(uSense.x) * f * so, sp, smell);
  float R = sense(p + rot2(-uSense.x) * f * so, sp, smell);

  // Jones's steering rule.
  if (F > L && F > R) {}
  else if (F < L && F < R) h += rnd.x < 0.5 ? uSense.z : -uSense.z;
  else if (L < R) h -= uSense.z;
  else if (R < L) h += uSense.z;
  h += (rnd.y - 0.5) * 0.08;

  p += vec2(cos(h), sin(h)) * uSense.w;
  if (p.x < 1.0 || p.x > uSim.x - 1.0) h = PI - h;
  if (p.y < 1.0 || p.y > uSim.y - 1.0) h = -h;
  p = clamp(p, vec2(1.0), uSim - 1.0);

  // Between meals the recruits drift back into three territories.
  if (uMix > 0.0 && float(pcg(id ^ pcg(uStep))) < uMix * 4294967295.0) {
    float zone = gnoise(vec3(p / 380.0, uEra));
    sp = zone < -0.1 ? 0 : zone < 0.12 ? 1 : 2;
    kind = (kind & ~3) | sp;
  }

  // A held pointer paints: a trickle of agents re-emerges under it.
  if (uPaint.x > 0.0 && float(pcg(pcg(id) ^ uStep)) < uPaint.x * 4294967295.0) {
    vec3 r3 = vec3(pcg3d(uvec3(id, uStep, 0xbeefu))) * (1.0 / 4294967295.0);
    float ang = r3.x * TAU;
    p = clamp(uPointer.xy + vec2(cos(ang), sin(ang)) * r3.y * 14.0, vec2(1.0), uSim - 1.0);
    h = ang;
    sp = int(uPaint.y);
    kind = (kind & ~3) | sp;
  }

  // Protoplasm flows out of the food: a few agents restart at a node and turn gold.
  if (uNodeCount > 0 && rnd.z < uSocial.z && (kind & 4) == 0) {
    vec3 r2 = vec3(pcg3d(uvec3(id, uStep, 0xf00du))) * (1.0 / 4294967295.0);
    // The node nearest the texel's own patch of screen. Remote sources get a large share of
    // the agents, and jumps stay short, so the sort (and the deposit pass) stays fast.
    vec2 home = (vec2(tc) + 0.5) / vec2(${AW}, ${AH}) * uSim + (vec2(rnd.x, r2.x) - 0.5) * 220.0;
    int k = 0;
    float best = 1e20;
    for (int i = 0; i < uNodeCount; i++) {
      vec2 q = uNodes[i].xy - home;
      float d = dot(q, q) / max(uNodes[i].z, 1e-3);
      if (d < best) { best = d; k = i; }
    }
    float ang = r2.y * TAU;
    p = clamp(uNodes[k].xy + vec2(cos(ang), sin(ang)) * r2.z * 7.0, vec2(1.0), uSim - 1.0);
    h = ang;
    sp = 0;
    kind = 8;
  }
  o = vec4(p, mod(h, TAU), float((kind & ~3) | sp));
}`;

  const DEPOSIT_VS = `
uniform sampler2D uState;
uniform vec2 uSim;
uniform float uAmount;
uniform int uStride, uPhase;
out vec3 vDeposit;
void main() {
  int i = gl_VertexID * uStride + uPhase;
  vec4 a = texelFetch(uState, ivec2(i % ${AW}, i / ${AW}), 0);
  vDeposit = vec3(equal(ivec3(int(a.w + 0.5) & 3), ivec3(0, 1, 2))) * uAmount;
  gl_Position = vec4(a.xy / uSim * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = 1.0;
}`;
  const DEPOSIT_FS = `in vec3 vDeposit; out vec4 o; void main() { o = vec4(vDeposit, 0.0); }`;

  // 3x3 tent blur (four bilinear taps), decay, plus the chemo-attractant the food releases.
  const DIFFUSE = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uTrail, uField;
uniform float uDiffuse, uDecay, uFoodDeposit;
void main() {
  vec2 px = 1.0 / vec2(textureSize(uTrail, 0));
  vec3 c = texture(uTrail, vUv).rgb;
  vec3 blur = 0.25 * (texture(uTrail, vUv + px * vec2(-0.5, -0.5)).rgb + texture(uTrail, vUv + px * vec2(0.5, -0.5)).rgb
                    + texture(uTrail, vUv + px * vec2(-0.5, 0.5)).rgb + texture(uTrail, vUv + px * vec2(0.5, 0.5)).rgb);
  vec3 t = mix(c, blur, uDiffuse) * uDecay;
  t.r += uFoodDeposit * texture(uField, vUv).g;
  o = vec4(min(t, 6e4), 1.0);
}`;

  // Slime memory: a slow average of where the veins have been, drawn faintly beneath them.
  const MEMORY = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uMemory, uSoft;
uniform float uNorm;
void main() {
  vec3 now = 1.0 - exp(-texture(uSoft, vUv).rgb * uNorm * 0.12);
  o = vec4(mix(texture(uMemory, vUv).rgb, now, 0.014), 1.0);
}`;

  // Food field: r = broad attractant, g = tight core that is deposited into the gold trail.
  const FIELD = `
in vec2 vUv;
out vec4 o;
uniform vec2 uSim;
uniform vec4 uNodes[${MAX_NODES}];
uniform int uNodeCount;
void main() {
  vec2 p = vUv * uSim;
  vec2 f = vec2(0.0);
  float far = 0.0;
  for (int i = 0; i < uNodeCount; i++) {
    float weight = uNodes[i].z;
    float d = length(p - uNodes[i].xy);
    f.x += weight * (exp(-d / 38.0) + 0.6 * exp(-d * d / 400.0));
    f.y += weight * exp(-d * d / 40.0);
    far = max(far, weight * exp(-d / 130.0));   // nearest source only, so clusters do not pool
  }
  o = vec4(f.x + 0.3 * far, f.y, 0.0, 1.0);
}`;

  const DOWNSAMPLE = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uSrc;
void main() {
  vec2 px = 1.0 / vec2(textureSize(uSrc, 0));
  o = 0.25 * (texture(uSrc, vUv + px * vec2(-1.0, -1.0)) + texture(uSrc, vUv + px * vec2(1.0, -1.0))
            + texture(uSrc, vUv + px * vec2(-1.0, 1.0)) + texture(uSrc, vUv + px * vec2(1.0, 1.0)));
}`;

  // Separable 9-tap Gaussian using bilinear fetch pairs.
  const BLUR = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uSrc;
uniform vec2 uDir;
void main() {
  vec2 px = uDir / vec2(textureSize(uSrc, 0));
  o = texture(uSrc, vUv) * 0.2270270
    + (texture(uSrc, vUv + px * 1.3846154) + texture(uSrc, vUv - px * 1.3846154)) * 0.3162162
    + (texture(uSrc, vUv + px * 3.2307692) + texture(uSrc, vUv - px * 3.2307692)) * 0.0702703;
}`;

  // The organism: veins lit as a height field, sub-surface glow beneath, shadows on the substrate.
  const SHADE = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uTrail, uSoft, uHalo, uMemory;
uniform vec2 uCover, uSim;
uniform float uNorm, uSquash, uPulse, uQuiet;
#include <common>
#include <noise>
${PALETTE}
// uQuiet fades teal and magenta while the rail map is up, so that it reads against the gold alone.
vec3 gain() { return vec3(1.0, vec2(1.0 - 0.82 * uQuiet)); }
// Trail in mean-density units, with dense hubs compressed so that faint paths still show.
vec3 density(vec3 t) {
  t *= uNorm * gain();
  return t / (1.0 + (t.r + t.g + t.b) * uSquash);
}
// Smoothed density (four bilinear taps, about a 4 px tent) mapped to a soft 0..1 height.
float height(vec2 uv) {
  vec2 px = 1.3 / uSim;
  vec3 t = texture(uTrail, uv + px).rgb + texture(uTrail, uv - px).rgb
         + texture(uTrail, uv + vec2(px.x, -px.y)).rgb + texture(uTrail, uv - vec2(px.x, -px.y)).rgb;
  float x = dot(density(t * 0.25), vec3(1.0));
  return x / (x + 3.5);
}

void main() {
  vec2 uv = (vUv - 0.5) * uCover + 0.5;
  vec2 px = 1.0 / uSim;
  vec3 T = texture(uTrail, uv).rgb;
  vec3 S = texture(uSoft, uv).rgb;

  // Sharpen: full-resolution trail minus part of its blur keeps the capillaries crisp.
  vec3 detail = density(max(T * 1.4 - S * 0.4, 0.0));
  vec3 d = 1.0 - exp(-detail * 0.12);
  vec3 w = d * d * d + 1e-6;
  w /= w.r + w.g + w.b;
  vec3 colour = SPECIES[0] * w.r + SPECIES[1] * w.g + SPECIES[2] * w.b;
  float dense = 1.0 - exp(-(detail.r + detail.g + detail.b) * 0.12);

  // Each vein is a translucent tube (wider than its glowing core), lit as a height field.
  float h = height(uv);
  float tube = smoothstep(0.10, 0.42, h);
  vec2 a = vec2(2.4 * px.x, 0.0), b = vec2(0.0, 2.4 * px.y);
  vec2 slope = vec2(height(uv + a) - height(uv - a), height(uv + b) - height(uv - b));
  vec3 n = normalize(vec3(-slope * 3.2, 0.5));
  vec3 L = normalize(vec3(-0.6, 0.66, 0.46));
  float diffuse = max(dot(n, L), 0.0);
  float spec = pow(max(dot(n, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 36.0);
  float through = max(dot(n.xy, -normalize(L.xy)), 0.0) * (1.0 - n.z);

  // Substrate: deep blue agar, faintly mottled.
  vec2 q = vUv * vec2(uSim.x / uSim.y, 1.0);
  float mottle = gnoise(vec3(q * 2.6, 0.3)) * 0.6 + gnoise(vec3(q * 11.0, 1.7)) * 0.25;
  vec3 bg = vec3(0.0030, 0.0072, 0.0150) * (1.0 + mottle * 0.8);
  bg *= 1.0 - 0.45 * smoothstep(0.1, 0.9, length((vUv - 0.5) * vec2(1.2, 1.0)));

  // Old routes: an embossed, dim residue a little below the surface.
  vec2 below = uv + vec2(5.0, -6.0) * px;
  vec3 m = texture(uMemory, below).rgb * gain();
  float mh = dot(m, vec3(1.0));
  float emboss = dot(texture(uMemory, below - px * vec2(2.0, -2.0)).rgb - texture(uMemory, below + px * vec2(2.0, -2.0)).rgb, gain());
  bg += (DEPTHS[0] * m.r + DEPTHS[1] * m.g + DEPTHS[2] * m.b) * 0.075 + vec3(0.010, 0.016, 0.030) * mh * 0.5;
  bg *= 1.0 + clamp(emboss * 5.0, -0.45, 0.9);

  // Light scattered inside the gel: tight glow from the half-res blur, broad from the 1/8.
  vec3 H = 1.0 - exp(-density(texture(uHalo, uv).rgb) * 0.10);
  vec3 G = 1.0 - exp(-density(S) * 0.10);
  bg += (DEPTHS[0] * H.r + DEPTHS[1] * H.g + DEPTHS[2] * H.b) * 0.18
      + (DEPTHS[0] * G.r + DEPTHS[1] * G.g + DEPTHS[2] * G.b) * 0.09;

  // Soft shadows cast away from the light.
  vec2 toLight = vec2(-0.67, 0.74) * px;
  float shadow = max(height(uv + toLight * 8.0), height(uv + toLight * 16.0) * 0.7);
  bg *= 1.0 - 0.75 * shadow;

  // Tube wall: tinted gel, shaded by the key light, with light bleeding through the far side.
  vec3 wall = colour * (0.015 + 0.30 * diffuse * diffuse) + colour * through * 0.55;
  vec3 core = colour * dense * dense * 1.2 * (1.0 + 0.35 * uPulse)
            + mix(colour, vec3(1.0, 0.92, 0.78), 0.7) * pow(dense, 4.0) * 0.5;
  vec3 gloss = vec3(1.0, 0.97, 0.92) * spec * smoothstep(0.2, 0.7, h) * 0.85;

  vec3 col = mix(bg, wall, tube) + core + gloss;
  o = vec4(col, 1.0);
}`;

  // Food nodes: a glowing pearl in a dark socket, a thin ring and a one-off ripple on arrival.
  const NODE_VS = `
uniform vec4 uNodes[${MAX_NODES}];
uniform vec4 uAge[${MAX_NODES}];   // age (s), size
uniform vec2 uSim, uCover;
uniform float uScale;
out vec3 vInfo;
void main() {
  vec4 n = uNodes[gl_VertexID];
  float size = uAge[gl_VertexID].y;
  gl_Position = vec4((n.xy / uSim - 0.5) / uCover * 2.0, 0.0, 1.0);
  gl_PointSize = min(511.0, 150.0 * uScale);
  vInfo = vec3(uAge[gl_VertexID].x, size, n.z);
}`;
  const NODE_FS = `
in vec3 vInfo;
out vec4 o;
uniform float uPulse;
void main() {
  float r = length(gl_PointCoord - 0.5) * 150.0;   // radius in 1080p pixels
  float age = vInfo.x, size = vInfo.y, weight = vInfo.z;
  float R = 4.0 + 6.0 * size;
  float pop = 1.0 + 1.6 * exp(-age * 5.0);
  float core = exp(-r * r / (R * R * 0.45 * pop));
  float ring = exp(-pow((r - R * 1.7 * pop) / 0.9, 2.0));
  float ripple = exp(-pow((r - (R * 1.8 + age * 70.0)) / 1.4, 2.0)) * exp(-age * 3.6) * step(r, 74.0);
  vec3 gold = vec3(1.0, 0.72, 0.32);
  vec3 c = vec3(1.0, 0.93, 0.8) * core * (2.6 + 0.8 * uPulse) + gold * ring * 0.5 + gold * ripple * 0.55 * size;
  float socket = smoothstep(R * 0.6, R * 1.1, r) * (1.0 - smoothstep(R * 1.6, R * 2.6, r));
  o = vec4(c * weight, 0.6 * socket * weight);
}`;

  // Dashed quads over the real lines: a dark casing first (uPass 0), then the white dashes.
  const RAIL_VS = `
uniform vec4 uSeg[${RAILS}];   // ends, trail-map px
uniform float uFrom[${RAILS}]; // distance from Tokyo at the first end, trail-map px
uniform vec2 uSim, uCover, uRes;
uniform float uScale;          // 1 at 1080p
out vec4 vLine;                // px across, px along the hop, hop length, px from Tokyo at its start
void main() {
  vec4 e = uSeg[gl_InstanceID];
  vec2 perTexel = uRes / (uSim * uCover);
  vec2 a = (e.xy - 0.5 * uSim) * perTexel + 0.5 * uRes, b = (e.zw - 0.5 * uSim) * perTexel + 0.5 * uRes;
  vec2 dir = normalize(b - a);
  float len = length(b - a), pad = 7.0 * uScale;
  float s = (gl_VertexID & 1) == 0 ? -pad : len + pad;
  float across = (gl_VertexID & 2) == 0 ? -pad : pad;
  gl_Position = vec4((a + dir * s + vec2(-dir.y, dir.x) * across) / uRes * 2.0 - 1.0, 0.0, 1.0);
  vLine = vec4(across, s, len, uFrom[gl_InstanceID] * perTexel.x);
}`;
  const RAIL_FS = `
in vec4 vLine;
out vec4 o;
uniform float uScale, uFront, uTime, uAlpha;
uniform int uPass;
void main() {
  float s = clamp(vLine.y, 0.0, vLine.z);
  float d = length(vec2(vLine.x, vLine.y - s)) / uScale;    // 1080p px from the line
  float along = (vLine.w + s) / uScale;
  float behind = uFront / uScale - along;                   // px behind the tip being drawn
  float drawn = smoothstep(0.0, 3.0, behind);
  if (uPass == 0) { o = vec4(0.0, 0.0, 0.0, 0.62 * smoothstep(6.0, 2.0, d) * drawn * uAlpha); return; }
  float x = fract((along - uTime * 16.0) / 17.0) * 17.0;    // dashes march outwards, 10 on 7 off
  float dash = smoothstep(0.0, 1.0, x) * (1.0 - smoothstep(10.0, 11.0, x));
  float core = smoothstep(1.9, 0.9, d) * dash;
  float tip = exp(-(behind * behind + d * d) / 18.0);       // a spark where the line is being drawn
  o = vec4(vec3(1.55, 1.6, 1.7) * core * drawn + vec3(2.5, 2.8, 3.4) * tip, core * drawn) * uAlpha;
}`;

  const OVERLAY = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uTex;
uniform float uAlpha;
void main() { o = texture(uTex, vUv) * uAlpha; }`;

  const STATE_VIEW = `
in vec2 vUv;
out vec4 o;
uniform sampler2D uState;
uniform vec2 uSim;
void main() {
  // Position as colour: the smooth gradient is the GPU sort at work, the speckle is agents on the move.
  vec4 a = texture(uState, vUv);
  o = vec4(a.x / uSim.x, a.y / uSim.y, 0.2, 1.0);
}`;

  // The opening: one ragged burst from the centre among spore colonies of very unequal size, species
  // mixed. It is pre-run for PREROLL steps at create time, so the act opens on a living organism.
  const PREROLL = 90, SPORES = 32;
  const SPORE_ROWS = Math.round(AH * 0.4);   // state texture rows (40% of the agents) given to spores
  const QUIET = { down: false, pressed: false, released: false, active: false };

  // Jittered positions clear of the centre, heavy-tailed sizes: a few large colonies, many tiny ones.
  function spores(random) {
    const taken = [];
    for (let k = 0; k < SPORES; k++) {
      let best = null, gap = -1;
      for (let j = 0; j < 12; j++) {
        const p = [0.07 + 0.86 * random(), 0.09 + 0.82 * random()];
        const d = Math.min(Math.hypot((p[0] - 0.5) * 1.6, p[1] - 0.5) - 0.2, ...taken.map((q) => Math.hypot((p[0] - q[0]) * 1.78, p[1] - q[1])));
        if (d > gap) { gap = d; best = p; }
      }
      taken.push(best);
    }
    // Deal the sizes out around the centre, 13 places of 32 apart (about the golden angle),
    // so that no side gets all the big ones.
    taken.sort((a, b) => Math.atan2(a[1] - 0.5, a[0] - 0.5) - Math.atan2(b[1] - 0.5, b[0] - 0.5));
    const sizes = Array.from({ length: SPORES }, () => 0.15 + 2.4 * random() ** 4).sort((a, b) => b - a);
    const weights = new Array(SPORES);
    sizes.forEach((size, rank) => { weights[(rank * 13) % SPORES] = size; });
    const at = new Float32Array(SPORES * 4), upto = new Float32Array(SPORES);
    let total = 0;
    taken.forEach((p, k) => {
      at.set([p[0], p[1], 6 + 30 * Math.sqrt(weights[k]), Math.floor(random() * 3)], k * 4);
      upto[k] = total += weights[k];
    });
    return { uSpore: at, uUpto: upto.map((v) => v / total) };
  }

  const INIT = `
in vec2 vUv;
out vec4 o;
uniform vec2 uSim;
uniform uint uSeed;
uniform vec4 uSpore[${SPORES}];    // uv position, radius (px), species
uniform float uUpto[${SPORES}];    // cumulative share of the spore agents
#include <common>
#include <noise>
// Square-to-disc map (Shirley), so texture neighbours start as screen neighbours and sort well.
vec2 disc(vec2 s) {
  s = s * 2.0 - 1.0;
  return abs(s.x) > abs(s.y) ? s.x * vec2(cos(0.25 * PI * s.y / s.x), sin(0.25 * PI * s.y / s.x))
                             : s.y * vec2(sin(0.25 * PI * s.x / s.y), cos(0.25 * PI * s.x / s.y));
}
void main() {
  ivec2 tc = ivec2(gl_FragCoord.xy);
  uint id = uint(tc.x + tc.y * ${AW});
  vec3 r = vec3(pcg3d(uvec3(id, uSeed, 1u))) * (1.0 / 4294967295.0);
  vec3 r2 = vec3(pcg3d(uvec3(id, uSeed, 2u))) * (1.0 / 4294967295.0);
  vec2 p;
  float h;
  int sp;
  if (tc.y < ${SPORE_ROWS}) {
    float x = (float(tc.x) + r.x) / float(${AW}), lo = 0.0;
    int k = 0;
    while (k < ${SPORES - 1} && x >= uUpto[k]) lo = uUpto[k++];
    vec2 d = disc(vec2((x - lo) / (uUpto[k] - lo), (float(tc.y) + r.y) / float(${SPORE_ROWS})));
    p = uSpore[k].xy * uSim + d * uSpore[k].z;
    h = r2.x < 0.5 ? atan(d.y, d.x) : r2.y * TAU;
    sp = int(uSpore[k].w);
  } else {
    vec2 d = disc((vec2(tc.x, tc.y - ${SPORE_ROWS}) + r.xy) / vec2(${AW}, ${AH} - ${SPORE_ROWS}));
    float a = atan(d.y, d.x);
    float lobe = 1.0 + 0.9 * gnoise(vec3(cos(a) * 1.8, sin(a) * 1.8, 0.7));   // ragged, not a circle
    p = uSim * 0.5 + d * vec2(1.35, 1.0) * uSim.y * 0.13 * lobe;
    h = r2.x < 0.65 ? a + (r2.y - 0.5) * 0.5 : r2.y * TAU;                    // mostly outwards
    sp = int(mod(floor(a / TAU * 7.0 + 1.6 * gnoise(vec3(d * 2.2, 3.1))), 3.0));
  }
  int kind = sp + (r2.z < 0.2 ? 4 : 0);
  o = vec4(clamp(p, vec2(1.0), uSim - 1.0), h, float(kind));
}`;

  const COPY = `
uniform sampler2D uSrc;
out vec4 o;
void main() { o = texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0); }`;

  EM.scene({
    id: 'life',
    title: 'Life',
    tagline: 'Two million agents, four rules, no plan.',
    math: '\\theta_{t+1} = \\theta_t + \\alpha_{\\mathrm{turn}}\\,\\mathrm{steer}(S_{\\mathrm{left}},\\, S_{\\mathrm{front}},\\, S_{\\mathrm{right}}) + \\xi',   // xi: the jitter
    facts: [
      '2,097,152 agents, state in an rgba32f texture',
      'Jones 2010: sense, rotate, move, deposit',
      'Three species follow their own trail, avoid others',
      'Each step re-orders 2x2 agent blocks by position',
      'Veins: height-field lighting from the trail map',
      'Food at 36 city coordinates, after Tero et al. 2010',
    ],
    controls: 'move to attract, click to drop food',
    fixedAspect: true,   // the trail map takes the window's shape when it is created
    post: { bloom: 0.55, exposure: 1.05, vignette: 0.38, grain: 0.025, aberration: 0.001 },
    create(G, env) {
      const aspect = clamp(env.width / env.height, 0.5, 2.5);
      const simH = Math.round(Math.sqrt(SIM_PIXELS / aspect)), simW = Math.round(simH * aspect);
      const sim = [simW, simH];
      const meanPerTexel = (DEPOSIT * AGENTS) / (simW * simH);

      const programs = {
        init: G.program(INIT, { name: 'life-init' }),
        copy: G.program(COPY, { name: 'life-copy' }),
        agents: G.program(AGENT_STEP, { name: 'life-agents' }),
        deposit: G.program(DEPOSIT_FS, { name: 'life-deposit', vertex: DEPOSIT_VS }),
        diffuse: G.program(DIFFUSE, { name: 'life-diffuse' }),
        field: G.program(FIELD, { name: 'life-field' }),
        memory: G.program(MEMORY, { name: 'life-memory' }),
        down: G.program(DOWNSAMPLE, { name: 'life-down' }),
        blur: G.program(BLUR, { name: 'life-blur' }),
        shade: G.program(SHADE, { name: 'life-shade' }),
        nodes: G.program(NODE_FS, { name: 'life-nodes', vertex: NODE_VS }),
        rails: G.program(RAIL_FS, { name: 'life-rails', vertex: RAIL_VS }),
        overlay: G.program(OVERLAY, { name: 'life-overlay' }),
        stateView: G.program(STATE_VIEW, { name: 'life-state-view' }),
      };

      const state = G.pingpong(AW, AH, { format: 'rgba32f', filter: 'nearest' });
      const trail = G.pingpong(simW, simH, { format: 'rgba16f' });
      const field = G.target(simW >> 1, simH >> 1, { format: 'rgba16f' });
      const soft = [0, 1].map(() => G.target(simW >> 1, simH >> 1, { format: 'rgba16f' }));
      const quarter = G.target(simW >> 2, simH >> 2, { format: 'rgba16f' });
      const halo = [0, 1].map(() => G.target(simW >> 3, simH >> 3, { format: 'rgba16f' }));
      const memory = G.pingpong(simW >> 1, simH >> 1, { format: 'rgba16f' });
      // The organism as the act finds it, so that reset() costs two copies.
      const seeded = { state: G.target(AW, AH, { format: 'rgba32f', filter: 'nearest' }), trail: G.target(simW, simH, { format: 'rgba16f' }) };
      let stateView = null;

      // --- food -------------------------------------------------------------
      const meals = layouts(simW, simH, env.rng(2));
      const treeKm = mstLength(TOKYO.map((c) => c.km));
      const rails = railway(meals[0].nodes);
      const nodeData = new Float32Array(MAX_NODES * 4);   // x, y, weight
      const nodeAge = new Float32Array(MAX_NODES * 4);    // age, size
      let dropped = [];     // food the viewer clicked in
      let nodeCount = 0;
      let fieldDirty = true;
      let steps = 0, time = 0;
      let labels = null, payoff = null;
      let view = [env.width, env.height];
      let pointer = [0, 0, 0];   // x, y, strength
      let press = null;

      // Fill the node uniforms with all the food present at time t.
      function updateNodes(t) {
        let n = 0, changed = false;
        const add = (node, born, dies) => {
          const age = t - born;
          if (age < 0 || n >= MAX_NODES) return;
          const fade = dies === Infinity ? 1 : 1 - smoothstep(dies - 1, dies, t);
          const weight = smoothstep(0, 0.5, age) * fade * (0.55 + 0.45 * node.size);
          changed ||= nodeData[n * 4 + 2] !== Math.fround(weight) || nodeData[n * 4] !== Math.fround(node.at[0]);
          nodeData.set([node.at[0], node.at[1], weight, 0], n * 4);
          nodeAge.set([age, node.size, 0, 0], n * 4);
          n++;
        };
        const meal = mealAt(t);
        if (meal) for (const node of meals[meal.k % meals.length].nodes) add(node, meal.born + node.delay, meal.dies);
        for (const node of dropped) add(node, node.born, Infinity);
        changed ||= n !== nodeCount;
        nodeCount = n;
        fieldDirty ||= changed;
      }

      // Points are the costly pass, so every other agent deposits on alternate steps, twice as much.
      function deposit(amount, stride = 1, phase = 0) {
        G.points(programs.deposit, AGENTS / stride,
          { uState: state.read, uSim: sim, uAmount: amount, uStride: stride, uPhase: phase }, trail.read, { blend: 'add' });
      }

      // Back to the start of the act, apart from the two simulation textures.
      function restart() {
        time = 0;
        dropped = [];
        press = null;
        nodeData.fill(0);
        nodeCount = 0;
        fieldDirty = true;
        pointer = [0, 0, 0];
        G.clear(memory.read);
        G.clear(field);
      }

      function germinate() {
        steps = 0;
        restart();
        G.quad(programs.init, { uSim: sim, uSeed: Math.floor(env.rng(1)() * 1e9), ...spores(env.rng(3)) }, state.read);
        G.clear(trail.read);
        deposit(DEPOSIT * 0.35);
        for (let i = -PREROLL; i < 0; i++) {
          step({ t: i / 60, input: QUIET });
          if (i % 15 === 0) G.gl.flush();   // one huge command buffer can trip the GPU watchdog
        }
        G.quad(programs.copy, { uSrc: state.read }, seeded.state);
        G.quad(programs.copy, { uSrc: trail.read }, seeded.trail);
      }

      function reset() {
        restart();
        steps = PREROLL;
        G.quad(programs.copy, { uSrc: seeded.state }, state.read);
        G.quad(programs.copy, { uSrc: seeded.trail }, trail.read);
      }

      function step(ctx) {
        const P = paramsAt(ctx.t);
        time = ctx.t;
        updateNodes(ctx.t);
        if (fieldDirty) {
          G.quad(programs.field, { uSim: sim, uNodes: nodeData, uNodeCount: nodeCount }, field);
          fieldDirty = false;
        }
        const rad = Math.PI / 180;
        const norm = (1 - P.decay) / meanPerTexel;
        // Food the viewer dropped is eaten in every phase, not only during the choreographed meals.
        const food = dropped.length ? Math.max(P.food, 1.2) : P.food;
        const resp = Math.max(P.resp, Math.min(0.0024, 0.0004 * dropped.length));
        G.quad(programs.agents, {
          uState: state.read, uTrail: trail.read, uField: field, uSim: sim,
          uSense: [P.sa * rad, P.so, P.ra * rad, P.ss],
          uSocial: [P.rep, food, resp, P.mod], uCrowd: [P.cap, P.crowd],
          uPointer: [pointer[0], pointer[1], pointer[2], simH * 0.14],
          uNodes: nodeData, uNodeCount: nodeCount, uNorm: norm, uStep: steps,
          uMix: P.mix, uEra: Math.floor((ctx.t - 16) / CYCLE) * 7.31,
          uPaint: [ctx.input.down ? 0.0016 : 0, Math.floor(ctx.t / 1.5) % 3],
        }, state.write);
        state.swap();
        deposit(DEPOSIT * 2, 2, steps & 1);
        G.quad(programs.diffuse, {
          uTrail: trail.read, uField: field, uDiffuse: P.diff, uDecay: P.decay,
          uFoodDeposit: nodeCount ? meanPerTexel / (1 - P.decay) * 0.1 : 0,
        }, trail.write);
        trail.swap();
        // Residue keeps a slow average; updating every other step is plenty.
        if (steps % 2 === 0) {
          G.quad(programs.down, { uSrc: trail.read }, soft[1]);
          G.quad(programs.memory, { uMemory: memory.read, uSoft: soft[1], uNorm: norm }, memory.write);
          memory.swap();
        }
        steps++;
      }

      germinate();
      reset();

      // A canvas-drawn layer the size of the frame; `paint` gets the context and the 1080p unit.
      function layer(w, h, paint) {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const c = canvas.getContext('2d');
        c.shadowColor = 'rgba(0,0,0,0.9)';
        paint(c, Math.min(w / 1920, h / 1080));
        return G.canvasTexture(canvas);
      }

      // City names (Tokyo only) and a caption, drawn once per layout and render size.
      function drawLabels(w, h, meal) {
        labels?.tex.dispose();
        labels = { w, h, meal, tex: layer(w, h, (c, u) => {
          const cover = coverOf(w, h);
          c.font = `600 ${17 * u}px ${EM.fonts.SANS}`;
          c.letterSpacing = `${2.5 * u}px`;
          c.lineJoin = 'round';
          c.lineWidth = 5 * u;
          c.strokeStyle = 'rgba(4,6,12,0.78)';
          c.shadowBlur = 10 * u;
          c.fillStyle = 'rgba(255,244,222,0.96)';
          for (const node of meals[meal].nodes) {
            if (!node.label) continue;
            c.textAlign = node.label === 3 ? 'right' : 'left';
            const x = ((node.at[0] / simW - 0.5) / cover[0] + 0.5) * w + (node.label === 3 ? -15 : 15) * u;
            const y = (1 - ((node.at[1] / simH - 0.5) / cover[1] + 0.5)) * h + (node.label === 2 ? 23 : -10) * u;
            c.strokeText(node.name.toUpperCase(), x, y);
            c.fillText(node.name.toUpperCase(), x, y);
          }
          c.textAlign = 'right';
          c.font = `600 ${16 * u}px ${EM.fonts.SANS}`;
          c.letterSpacing = `${4 * u}px`;
          c.fillStyle = 'rgba(255,238,205,0.95)';
          c.fillText(meals[meal].title, w - 64 * u, h - 94 * u);
          c.font = `400 ${17 * u}px ${EM.fonts.SANS}`;
          c.letterSpacing = `${1 * u}px`;
          c.fillStyle = 'rgba(226,236,252,0.96)';
          c.fillText(meals[meal].note, w - 64 * u, h - 66 * u);
        }) };
      }

      // The Tokyo payoff: the headline and the key to the white lines, above the caption.
      function drawPayoff(w, h) {
        payoff?.tex.dispose();
        payoff = { w, h, tex: layer(w, h, (c, u) => {
          const x = w - 64 * u;
          const scrim = c.createRadialGradient(w, h, 0, w, h, 760 * u);
          scrim.addColorStop(0, 'rgba(0,0,0,0.82)');
          scrim.addColorStop(0.6, 'rgba(0,0,0,0.5)');
          scrim.addColorStop(1, 'rgba(0,0,0,0)');
          c.fillStyle = scrim;
          c.fillRect(0, 0, w, h);
          c.textAlign = 'right';
          c.shadowBlur = 14 * u;
          c.fillStyle = '#fff';
          c.font = `300 ${40 * u}px ${EM.fonts.SANS}`;
          c.fillText('Two million agents, no plan:', x, h - 184 * u);
          c.fillStyle = '#ffd27a';
          c.font = `600 ${40 * u}px ${EM.fonts.SANS}`;
          c.fillText('a rail map for Tokyo', x, h - 134 * u);
          c.fillStyle = 'rgba(240,245,255,0.95)';
          c.font = `400 ${20 * u}px ${EM.fonts.SANS}`;
          c.fillText('real rail lines, schematic', x, h - 250 * u);
          c.strokeStyle = '#fff';
          c.lineWidth = 2.5 * u;
          c.setLineDash([10 * u, 7 * u]);
          c.beginPath();
          const dashEnd = x - c.measureText('real rail lines, schematic').width - 14 * u;
          c.moveTo(dashEnd - 61 * u, h - 256 * u);
          c.lineTo(dashEnd, h - 256 * u);
          c.stroke();
        }) };
      }

      // Screen uv -> trail uv scale ("cover" fit, cropped to VIEW).
      const coverOf = (w, h) => {
        const sa = simW / simH, da = w / h;
        return da > sa ? [VIEW, (VIEW * sa) / da] : [(VIEW * da) / sa, VIEW];
      };

      // Screen position (0..1, y up) -> trail-map pixels.
      const toSim = (x, y) => {
        const cover = coverOf(view[0], view[1]);
        return [((x - 0.5) * cover[0] + 0.5) * simW, ((y - 0.5) * cover[1] + 0.5) * simH];
      };

      // The pointer attracts while it moves or is held; a click without a drag drops food.
      function interact(ctx) {
        const inp = ctx.input;
        if (!inp.active) return;
        const moving = inp.down || Math.abs(inp.dx) + Math.abs(inp.dy) > 0.0005;
        pointer = [...toSim(inp.x, inp.y), moving ? (inp.down ? 30 : 12) : pointer[2] * 0.97];
        if (inp.pressed) press = { x: inp.x, y: inp.y, step: steps };
        if (inp.released && press) {
          if (Math.hypot(inp.x - press.x, inp.y - press.y) < 0.01 && steps - press.step < 30) {
            dropped.push({ at: toSim(inp.x, inp.y), born: ctx.t, size: 0.8 });
            if (dropped.length > MAX_NODES - 40) dropped.shift();
          }
          press = null;
        }
      }

      return {
        reset,
        resize(w, h) { view = [w, h]; },
        update(ctx) {
          interact(ctx);
          step(ctx);
        },
        render(dst, ctx) {
          const P = paramsAt(ctx.t);
          const norm = (1 - P.decay) / meanPerTexel;
          G.quad(programs.down, { uSrc: trail.read }, soft[0]);
          G.quad(programs.blur, { uSrc: soft[0], uDir: [1, 0] }, soft[1]);
          G.quad(programs.blur, { uSrc: soft[1], uDir: [0, 1] }, soft[0]);
          G.quad(programs.down, { uSrc: soft[0] }, quarter);
          G.quad(programs.down, { uSrc: quarter }, halo[0]);
          G.quad(programs.blur, { uSrc: halo[0], uDir: [1.6, 0] }, halo[1]);
          G.quad(programs.blur, { uSrc: halo[1], uDir: [0, 1.6] }, halo[0]);
          const cover = coverOf(dst.w, dst.h);
          const pulse = ctx.audio.kick;
          const meal = mealAt(ctx.t);
          const which = meal ? meal.k % meals.length : -1;
          const leaving = meal ? 1 - smoothstep(meal.dies - 1, meal.dies, ctx.t) : 0;
          // 3.5 s into the Tokyo meal the headline arrives, then the real lines are drawn out from Tokyo.
          const reveal = which === 0 ? smoothstep(meal.born + 3.5, meal.born + 4.1, ctx.t) * leaving : 0;
          const drawn = which === 0 ? smoothstep(meal.born + 4.0, meal.born + 5.6, ctx.t) : 0;
          G.quad(programs.shade, {
            uTrail: trail.read, uSoft: soft[0], uHalo: halo[0], uMemory: memory.read,
            uCover: cover, uSim: sim, uNorm: norm, uSquash: P.squash, uPulse: pulse, uQuiet: reveal,
          }, dst);
          // In the show, captions clear before the last frame, which lingers (zoomed) under the next title.
          const ink = ctx.mode === 'show' ? 1 - smoothstep(15.4, 15.95, ctx.t) : 1;
          if (drawn > 0 && leaving > 0) {
            const perTexel = dst.w / (simW * cover[0]);
            for (const uPass of [0, 1]) {
              G.draw(programs.rails, {
                uSeg: rails.uSeg, uFrom: rails.uFrom, uSim: sim, uCover: cover, uRes: [dst.w, dst.h], uScale: dst.h / 1080,
                uFront: drawn < 1 ? drawn * (rails.far * perTexel + 40) : 1e6, uTime: ctx.t, uAlpha: leaving * ink, uPass,
              }, dst, { mode: G.gl.TRIANGLE_STRIP, count: 4, instances: RAILS, blend: 'premult' });
            }
          }
          if (nodeCount) {
            G.points(programs.nodes, nodeCount, {
              uNodes: nodeData, uAge: nodeAge, uSim: sim, uCover: cover, uScale: dst.h / 1080, uPulse: pulse,
            }, dst, { blend: 'premult' });
          }
          if (reveal > 0) {
            if (!payoff || payoff.w !== dst.w || payoff.h !== dst.h) drawPayoff(dst.w, dst.h);
            G.quad(programs.overlay, { uTex: payoff.tex, uAlpha: reveal * ink }, dst, { blend: 'premult' });
          }
          const show = meal ? smoothstep(meal.born + 0.6, meal.born + 1.8, ctx.t) * leaving : 0;
          if (show > 0) {
            if (!labels || labels.w !== dst.w || labels.h !== dst.h || labels.meal !== which) drawLabels(dst.w, dst.h, which);
            G.quad(programs.overlay, { uTex: labels.tex, uAlpha: show * ink }, dst, { blend: 'premult' });
          }
        },
        debug() {
          stateView ||= G.target(512, 256, { format: 'rgba8' });
          G.quad(programs.stateView, { uState: state.read, uSim: sim }, stateView);
          return [
            { label: `trail map ${simW}×${simH} (one channel per species)`, tex: trail.read, mode: 'rgb', scale: 0.12 / Math.max(1e-6, meanPerTexel / 0.1) },
            { label: `agent state ${AW}×${AH}: position as colour`, tex: stateView, mode: 'rgb', scale: 1 },
            { label: 'food attractant field', tex: field, mode: 'r', scale: 0.8 },
          ];
        },
        stats() {
          const P = paramsAt(time);
          const meal = mealAt(time);
          return [
            `agents ${AGENTS.toLocaleString('en-US')} · trail ${simW}×${simH}`,
            `sensor ${P.sa.toFixed(0)}° at ${P.so.toFixed(1)} px · turn ${P.ra.toFixed(0)}° · step ${P.ss.toFixed(1)} px`,
            `decay ${P.decay.toFixed(2)} · food sources ${nodeCount}`,
            ...(meal && meal.k % meals.length === 0 ? [`minimum spanning tree of the cities: ${treeKm.toFixed(0)} km`] : []),
          ];
        },
        dispose() {
          [state, trail, memory, field, ...soft, quarter, ...halo, seeded.state, seeded.trail].forEach((t) => t.dispose());
          stateView?.dispose();
          labels?.tex.dispose();
          payoff?.tex.dispose();
          Object.values(programs).forEach((p) => G.gl.deleteProgram(p.prog));
        },
      };
    },
  });
})();
