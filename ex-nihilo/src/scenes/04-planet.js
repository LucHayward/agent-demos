/* ─────────────────────────────────────────────────────────────────────────────
   ACT 4 — A WORLD

   Weather   Two layers of air on a turning sphere, warmed at the equator and cooled at the poles (Phillips 1956): a quasi-geostrophic model in
             spherical harmonics, run on the GPU. It is given a weak jet in each hemisphere, and noise; in ten days, while the film loads, the
             jets double in speed and shed highs, lows and fronts. In the film the clouds then only drift with the last winds, for less than
             four hours; in explore mode the weather goes on.
   Clouds    Every texel of a cube map follows its air back through three days of those winds (Pierrehumbert 1998). Air that has been somewhere
             cold is dry; air that has just cooled is cloud. The storm clouds along the fronts come from that. Low cloud and the storms of the
             tropics are mostly a recipe: noise, set by latitude and carried along by the winds. Hurricanes, too small for the grid, are drawn.
   Picture   Once per frame every column of cloud in view is worked out in a chart that follows the camera; a second pass adds up the cloud
             between each column and the Sun, 400 km of it at dawn; then rays march through the chart. For the landing there is a finer chart,
             fixed to the ground, and round the landing place the clouds are solid heaps of bubbles.
   Air       Gases, haze and ozone, with tables for optical depth, repeated scattering and the sky (Bruneton & Neyret 2008, Hillaire 2020).
   Land      Warped discs of rock, carved by their own rivers (Génevaux et al. 2013): the coast where we land has a map of its own, 1000 km wide;
             everywhere else a square of the same size repeats without a seam, drained into closed basins.

   Units: kilometres, days for the weather. y points north; the planet's centre is the origin.
   ───────────────────────────────────────────────────────────────────────────── */
E.scene('planet', E => {
  const tier = (...values) => values[E.q], DEG = Math.PI / 180;
  const R = 6360, SHELL = 14;                                              // radius of the planet; top of the layer that holds the clouds
  const at = (lat, lon) => { const a = lat * DEG, b = lon * DEG, c = Math.cos(a); return [c * Math.cos(b), Math.sin(a), -c * Math.sin(b)]; };

  // ── the weather model ──────────────────────────────────────────────────────
  const M = tier(63, 85, 85, 85), NX = tier(256, 384, 384, 384), NY = NX / 2;        // highest wavenumber; grid, 104 km at the equator
  const LD2 = (R / 550) ** 2, SPIN = 12.6008;                              // (radius of the planet / radius of deformation)²; 2Ω, per day
  const EXTERNAL = 4.5;                                                    // Cressman's free-surface term, which keeps the longest waves from racing west
  const DT = 1 / 12, HISTORY = 20;                                         // steps of two hours; the winds of every other step are kept, for 76 hours
  const GRID = `
    #include <common>
    const int NX = ${NX}, NY = ${NY}, M = ${M};
    const float SPIN = ${SPIN}, LD2 = ${LD2.toFixed(4)};
    float latitude(int row){ return (float(row) + 0.5)*PI/float(NY) - 0.5*PI; }
    vec3 dirOf(vec2 ll){ float c = cos(ll.y); return vec3(c*cos(ll.x), sin(ll.y), -c*sin(ll.x)); }
    vec3 node(ivec2 c){ return dirOf(vec2(TAU*float(c.x)/float(NX), latitude(c.y))); }
    vec2 llOf(vec3 p){ return vec2(atan(-p.z, p.x), asin(clamp(p.y, -1.0, 1.0))); }
    vec2 gridUV(vec3 p){ vec2 ll = llOf(p); return vec2(ll.x/TAU, ll.y/PI + 0.5) + vec2(0.5/float(NX), 0.0); }
    vec3 toward(vec3 p, vec2 v){ vec3 e = vec3(p.z, 0.0, -p.x)/max(length(p.xz), 1e-5); return v.x*e + v.y*cross(p, e); }   // (east, north) → a vector`;
  // Associated Legendre functions, ∫P² dμ = 1, are stored for one hemisphere only: P(−μ) = (−1)^(l − m) P(μ).
  const LEGENDRE = `
    uniform highp sampler2DArray uLegendre;
    float legendre(int l, int m, int row){
      bool south = 2*row < NY; float P = texelFetch(uLegendre, ivec3(l, south ? row : NY - 1 - row, m), 0).x;
      return south || ((l - m) & 1) == 0 ? P : -P;
    }
    float eps(int l, int m){ return sqrt(float(l*l - m*m)/float(4*l*l - 1)); }`;

  // Potential vorticity q of both layers → Fourier series along each row → harmonics of the streamfunctions ψ₁ + ψ₂ and ψ₁ − ψ₂ → winds on the grid.
  const fourier = E.shader('planet.fourier', `${GRID}
    out vec4 o; uniform sampler2D uQ, uWaves;
    void main(){
      int m = int(gl_FragCoord.x), row = int(gl_FragCoord.y); o = vec4(0);
      for (int i = 0; i < NX; i++){
        vec2 w = texelFetch(uWaves, ivec2((m*i) % NX, 0), 0).xy*vec2(1, -1), q = texelFetch(uQ, ivec2(i, row), 0).xy;
        o += vec4(q.x*w, q.y*w);
      }
      o *= texelFetch(uWaves, ivec2(row, 0), 0).z/float(NX);
    }`);
  const invert = E.shader('planet.invert', `${GRID} ${LEGENDRE}
    out vec4 o; uniform sampler2D uF; uniform float uExternal;
    void main(){
      int m = int(gl_FragCoord.x), l = int(gl_FragCoord.y); o = vec4(0); if (l < max(m, 1)) return;
      vec4 q = vec4(0); for (int row = 0; row < NY; row++) q += texelFetch(uF, ivec2(m, row), 0)*legendre(l, m, row);
      float k2 = float(l*(l + 1));
      o = vec4(-0.5*(q.xy + q.zw)/(k2 + uExternal), -0.5*(q.xy - q.zw)/(k2 + LD2));
    }`);
  const meridional = E.shader('planet.meridional', `${GRID} ${LEGENDRE}
    layout(location=0) out vec4 psi; layout(location=1) out vec4 dpsi; uniform sampler2D uS;
    void main(){
      int m = int(gl_FragCoord.x), row = int(gl_FragCoord.y); psi = dpsi = vec4(0);
      float before = 0.0, here = 0.0, after = legendre(m, m, row);
      for (int l = 0; l <= M; l++){
        if (l < m) continue;
        before = here; here = after; after = legendre(l + 1, m, row);
        vec4 s = texelFetch(uS, ivec2(m, l), 0);
        psi += s*here; dpsi += s*(float(l + 1)*eps(l, m)*before - float(l)*eps(l + 1, m)*after);
      }
      dpsi /= cos(latitude(row));
    }`);
  const zonal = E.shader('planet.zonal', `${GRID}
    layout(location=0) out vec4 wind; layout(location=1) out vec4 field; uniform sampler2D uPsi, uDpsi, uWaves;
    void main(){                                                             // winds (east, north) of the upper and the lower layer; mean and difference of ψ
      ivec2 c = ivec2(gl_FragCoord.xy); vec2 psi = vec2(0), dlon = vec2(0), dlat = vec2(0);
      for (int m = 0; m <= M; m++){
        vec2 w = texelFetch(uWaves, ivec2((m*c.x) % NX, 0), 0).xy*(m == 0 ? 1.0 : 2.0);
        vec4 a = texelFetch(uPsi, ivec2(m, c.y), 0), b = texelFetch(uDpsi, ivec2(m, c.y), 0);
        psi += a.xz*w.x - a.yw*w.y; dlat += b.xz*w.x - b.yw*w.y; dlon -= float(m)*(a.xz*w.y + a.yw*w.x);
      }
      vec2 u = -dlat, v = dlon/cos(latitude(c.y));
      wind = vec4(u.x + u.y, v.x + v.y, u.x - u.y, v.x - v.y); field = vec4(psi, 0, 0);
    }`);
  // Move q + f with the wind: find where the air at each node was a step ago, and take its value from there.
  const advect = E.shader('planet.advect', `${GRID}
    out vec4 o; uniform sampler2D uQ, uWind, uWas, uField; uniform float uDt, uForcing;
    vec2 qAt(ivec2 i){
      if (i.y < 0) i = ivec2(i.x + NX/2, -1 - i.y);                          // over the pole
      if (i.y >= NY) i = ivec2(i.x + NX/2, 2*NY - 1 - i.y);
      return texelFetch(uQ, ivec2((i.x + 2*NX) % NX, i.y), 0).xy;
    }
    vec4 lagrange(float x){ return vec4(-x*(x - 1.0)*(x - 2.0)/6.0, (x*x - 1.0)*(x - 2.0)/2.0, -x*(x + 1.0)*(x - 2.0)/2.0, x*(x*x - 1.0)/6.0); }
    vec2 cubicQ(vec3 p){
      vec2 ll = llOf(p), g = vec2(ll.x/TAU*float(NX), (ll.y/PI + 0.5)*float(NY) - 0.5), b = floor(g), s = vec2(0); vec4 wx = lagrange(g.x - b.x), wy = lagrange(g.y - b.y);
      for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) s += qAt(ivec2(b) + ivec2(x - 1, y - 1))*wx[x]*wy[y];
      return s;
    }
    vec3 departure(vec3 p, bool upper){
      vec3 m = p;                                                            // the midpoint, where the wind is extrapolated to the middle of the step
      for (int i = 0; i < 3; i++){
        vec2 g = gridUV(m); vec4 w = 1.5*textureLod(uWind, g, 0.0) - 0.5*textureLod(uWas, g, 0.0);
        m = normalize(p - 0.5*uDt*toward(m, upper ? w.xy : w.zw));
      }
      return normalize(2.0*dot(p, m)*m - p);
    }
    void main(){
      ivec2 c = ivec2(gl_FragCoord.xy); vec3 p = node(c), up = departure(p, true), low = departure(p, false);
      vec2 q = vec2(cubicQ(up).x + SPIN*(up.y - p.y), cubicQ(low).y + SPIN*(low.y - p.y));
      float s = p.y, psiC = texelFetch(uField, c, 0).y, balance = -1.55*(s*s*s/3.0 - s*s*s*s*s/5.0);
      float heat = LD2*(psiC - balance)/10.0, qC = 0.5*(q.x - q.y), qT = 0.5*(q.x + q.y), zeta2 = qT - qC - LD2*psiC + ${EXTERNAL}*texelFetch(uField, c, 0).x;
      q += uForcing*uDt*vec2(heat, -heat - zeta2/3.0);                       // heating and cooling over ten days, friction with the ground over three
      o = vec4(q, 0, 0);
    }`);
  const initial = E.shader('planet.initial', `${GRID}
    #include <noise>
    out vec4 o; uniform float uSeed; uniform int uWave; uniform vec4 uSheared;
    void main(){
      vec3 p = node(ivec2(gl_FragCoord.xy)); float s = p.y, s2 = s*s, s3 = s2*s, s5 = s3*s2;
      if (uWave > 0){                                                        // for two checks: one wave, …
        float r = float(uWave), lon = r*llOf(p).x, ring = pow(max(1.0 - s2, 0.0), 0.5*r);
        if (uSheared != vec4(0)){                                            // … small, on two layers turning at different speeds,
          o = vec4(uSheared.xy*s + 0.01*ring*vec2(cos(lon), uSheared.z*cos(lon) - uSheared.w*sin(lon)), 0, 0); return;
        }
        float w = 7.848e-6*86400.0, psi1 = -w*s, psi2 = w*ring*s*cos(lon);   // … or large, on both together (Rossby–Haurwitz): ψ = −ω sinφ + K cosᴿφ sinφ cos Rλ
        o = vec4(vec2(-2.0*psi1 - (r + 1.0)*(r + 2.0)*psi2), 0, 0); return;
      }
      float A = 1.55, qC = -A*(2.0*s - 8.0*s3 + 6.0*s5) + LD2*A*(s3/3.0 - s5/5.0), n1 = gfbm(p*4.5 + uSeed, 3), n2 = gfbm(p*4.5 + uSeed + 40.0, 3);
      o = vec4(vec2(qC, -qC) + 12.0*vec2(n1 + 0.5*n2, n1 - 0.5*n2), 0, 0);   // a westerly jet in each hemisphere, and noise
    }`);
  const legendreTable = () => {
    const L = M + 2, H = NY / 2, P = new Float32Array(L * H * (M + 1)), eps = (l, m) => Math.sqrt((l * l - m * m) / (4 * l * l - 1));
    for (let row = 0; row < H; row++) {
      const th = (row + 0.5) * Math.PI / NY, mu = -Math.cos(th);
      for (let m = 0, pmm = Math.SQRT1_2; m <= M; pmm *= Math.sqrt((2 * m + 3) / (2 * m + 2)) * Math.sin(th), m++) {
        for (let l = m, a = 0, b = pmm; l < L; l++) { P[(m * H + row) * L + l] = b; [a, b] = [b, (mu * b - eps(l, m) * a) / eps(l + 1, m)]; }
      }
    }
    return P;
  };
  const waveTable = () => {                                                // cosines and sines; and Fejér's weights, which integrate exactly on evenly spaced latitudes
    const w = new Float32Array(NX * 4);
    for (let i = 0; i < NX; i++) { w[i * 4] = Math.cos(TAU * i / NX); w[i * 4 + 1] = Math.sin(TAU * i / NX); }
    for (let row = 0; row < NY; row++) {
      let sum = 1; for (let k = 1; k < NY / 2; k++) sum -= 2 * Math.cos(k * (2 * row + 1) * Math.PI / NY) / (4 * k * k - 1);
      w[row * 4 + 2] = 2 / NY * sum;
    }
    return w;
  };
  let legendre, waves, Q, F, S, G, W;                                      // tables; q, its Fourier series, harmonics of ψ, ψ row by row, winds
  const step = (dt, forcing = 1, external = EXTERNAL) => {
    E.pass(fourier, { uQ: Q.r, uWaves: waves }, F);
    E.pass(invert, { uF: F, uLegendre: legendre, uExternal: external }, S);
    E.pass(meridional, { uS: S, uLegendre: legendre }, G);
    E.pass(zonal, { uPsi: G.tex[0], uDpsi: G.tex[1], uWaves: waves }, W.w); W.swap();
    E.pass(advect, { uQ: Q.r, uWind: W.r.tex[0], uWas: W.w.tex[0], uField: W.r.tex[1], uDt: dt, uForcing: forcing }, Q.w); Q.swap();
  };
  const begin = (seed, wave = 0, external = EXTERNAL, sheared = [0, 0, 0, 0]) => {
    E.pass(initial, { uSeed: seed, uWave: wave, uSheared: sheared }, Q.w); Q.swap();
    for (let i = 0; i < 2; i++) step(0, 0, external);                      // fills the winds of this step and of the one before
  };

  // ── clouds ─────────────────────────────────────────────────────────────────
  const FACE = tier(384, 512, 768, 1024), TILES = 4;                       // texels along a face of the cloud map; each face is painted in 4 × 4 tiles
  const archive = E.shader('planet.archive', `${GRID}
    out vec4 o; uniform sampler2D uWind, uField;
    void main(){                                                             // wind and temperature half-way up, for the archive
      ivec2 c = ivec2(gl_FragCoord.xy); vec4 w = texelFetch(uWind, c, 0);
      o = vec4(0.5*(w.xy + w.zw), tanh(sin(latitude(c.y))/0.2)*texelFetch(uField, c, 0).y, 0);
    }`);
  const DITHER = '(hash1(ivec2(gl_FragCoord.xy)) - 0.5)/255.0';            // eight bits would show as contour lines
  const TRAJECTORY = `${GRID}
    in vec2 uv; out vec4 o; uniform sampler2DArray uHistory; uniform mat3 uFace; uniform int uNewest;
    vec4 airAt(vec3 p, float hours){
      vec2 g = gridUV(p); float k = hours/4.0, a = floor(k); int i = uNewest + ${HISTORY} - int(a);
      return mix(textureLod(uHistory, vec3(g, i % ${HISTORY}), 0.0), textureLod(uHistory, vec3(g, (i - 1) % ${HISTORY}), 0.0), k - a);
    }
    vec3 before(vec3 p, float hours, vec4 w){                                // where the air that is at p now was an hour ago
      vec3 middle = normalize(p - toward(p, w.xy)/48.0); return normalize(p - toward(middle, airAt(middle, hours + 0.5).xy)/24.0);
    }`;
  const drift = E.shader('planet.drift', `${TRAJECTORY}
    void main(){                                                             // how far the air has moved in four hours
      vec3 here = normalize(uFace*vec3(uv*2.0 - 1.0, 1.0)), p = here; for (int i = 0; i < 4; i++) p = before(p, float(i), airAt(p, float(i)));
      o = vec4(p - here, 1);
    }`);
  // The map holds the log-odds of low cloud, the depth of storm cloud, cirrus, and how cellular the low cloud is.
  const paint = E.shader('planet.paint', `${TRAJECTORY}
    #include <noise>
    uniform vec3 uTile;
    vec4 clouds(vec3 here){
      // The model's winds are smooth below 200 km and real ones are not, so scatter the arrival points the way unresolved eddies would.
      vec3 p = normalize(here + 0.017*vec3(gfbm(here*21.0 + 3.0, 6), gfbm(here*21.0 + 43.0, 6), gfbm(here*21.0 + 83.0, 6))), lately = here, yesterday = here;
      float now = 0.0, recent = 1e9, old = 1e9, temp = 0.0;
      for (int i = 0; i < 72; i++){
        vec4 w = airAt(p, float(i)); float full = exp(16.0*w.z);             // Clausius–Clapeyron: air holds 7% more vapour per kelvin
        if (i == 0){ now = full; temp = w.z; }
        if (i < 26) recent = min(recent, full); else old = min(old, full);
        p = before(p, float(i), w); if (i == 3) lately = p; if (i == 18) yesterday = p;
      }
      float humid = min(recent, old)/now, rain = 1.0 - exp(-1.2*max(old - min(recent, old), 0.0)/now);
      float s = here.y, s3 = s*s*s, lat = asin(clamp(s, -1.0, 1.0)), away = abs(lat);
      float cold = -(temp + tanh(s/0.2)*1.55*(s3/3.0 - s3*s*s/5.0))*16.0;    // colder than is usual here
      float n1 = gfbm(yesterday*5.0, 7), n2 = gfbm(lately*17.0 + 7.0, 6), n3 = gfbm(yesterday*23.0 + 3.0, 6), fibre = ridged(yesterday*13.0 + 11.0, 6);

      // Fronts, from what has happened to the air. Where the trade winds meet, clusters of thunderstorms: a recipe, for the model knows nothing of rising
      // moist air. These live for hours, so the wind has no time to draw them out.
      float front = smoothstep(0.22, 1.05, rain*(0.62 + 0.75*fibre + n2 + 0.8*n3 + 0.4*n1))*smoothstep(0.5, 0.92, humid);
      float meet = 0.10 + 0.05*sin(2.0*llOf(here).x + 1.0) + 0.16*n1, zone = exp(-sq((lat - meet)/0.07)) + 0.6*exp(-sq((lat + 0.08 + 0.14*n1)/0.08));
      zone *= 0.45 + 0.75*smoothstep(-0.2, 0.3, gfbm(here*3.1 + 80.0, 4));
      float n4 = gfbm(here*19.0 + 23.0, 6), cluster = 1.0 - worley(here*15.0 + 0.7*vec3(n4, n1, n4)).x;
      float storms = smoothstep(0.50, 1.25, zone*(0.42 + 0.95*cluster + 0.95*n4) + (1.0 - min(zone, 1.0))*(0.8*n2 + 0.45*n3));

      // Low cloud: decks under the subtropical inversion, broken cumulus in the trades, cells where cold air crosses a warm sea. The model supplies cold,
      // damp and rain; the rest is latitude, and noise that the winds have carried here.
      float decks = smoothstep(0.06, 0.26, gfbm(here*2.3 + 60.0, 4) + 0.3*n1)*exp(-sq((away - 0.42)/0.17)), chill = smoothstep(0.0, 1.0, cold);
      float odds = -2.5 + 2.0*smoothstep(0.55, 0.95, away) + 1.6*chill + 3.6*decks + 5.0*n1 + 3.4*n2 + 2.4*n3 + 1.2*rain;
      odds -= 1.8*(1.0 - smoothstep(0.10, 0.50, humid))*(1.0 - chill)*(1.0 - decks);
      float cirrus = smoothstep(0.35, 0.95, fibre + 0.4*n3 + 0.2*n1)*smoothstep(0.35, 1.0, humid)*(0.30 + 0.70*smoothstep(0.0, 0.4, rain + 0.5*storms));
      return vec4(odds/16.0 + 0.5, max(front, storms)/1.6, cirrus, saturate(decks*1.2 + 0.8*smoothstep(0.3, 0.9, cold)));
    }
    void main(){                                                             // fronts are drawn out finer than a texel: average four places, or they break up into beads
      o = vec4(${DITHER});
      for (int i = 0; i < 4; i++){
        vec2 d = rot(0.5*PI*float(i))*vec2(0.75, 0.25)/${FACE}.0; o += 0.25*clouds(normalize(uFace*vec3((uTile.xy + uv*uTile.z + d)*2.0 - 1.0, 1.0)));
      }
    }`);
  // The same four numbers for a hurricane 1900 km across, drawn in coordinates wound up along a logarithmic spiral. Every hurricane is a turned and scaled copy.
  const STORM = 1900;
  const cyclone = E.shader('planet.cyclone', `
    #include <noise>
    in vec2 uv; out vec4 o;
    void main(){
      vec2 v = (uv - 0.5)*${STORM}.0; float r = length(v), turns = log(max(r, 8.0)/100.0);
      vec2 inflow = rot(2.7*turns)*v, outflow = rot(1.2*turns)*v/max(r, 1.0);
      float m1 = gfbm(vec3(inflow/260.0, 3.0), 6), m2 = gfbm(vec3(inflow/70.0, 9.0), 6), arm = 0.5 + 0.5*cos(2.0*atan(inflow.y, inflow.x) + 4.0*m1 + 0.6);
      float ridge = ridged(vec3(inflow/300.0, 31.0), 6), groove = ridged(vec3(rot(4.2*turns)*v/150.0, 57.0), 5);
      float plume = ridged(vec3(outflow*5.0 + 0.35*vec2(m1, m2), 0.9*turns), 6), burst = smoothstep(0.62, 0.95, 1.0 - worley(vec3(inflow/36.0, 2.0)).x + 0.3*m2);
      float eye = smoothstep(15.0, 42.0, r + 4.0*m2), rim = 190.0 + 90.0*arm + 190.0*(plume - 0.4) + 60.0*m1;
      float shield = 0.62 + 0.36*exp(-sq((r - 58.0)/30.0)) + 0.85*(ridge - 0.42) + 0.55*(groove - 0.40) + 0.25*m2 + 0.35*burst*exp(-r/110.0);
      shield *= 1.0 - smoothstep(rim - 90.0, rim + 90.0, r);
      float band = smoothstep(0.55, 0.95, 0.8*arm + 0.9*m1 + 0.5*m2 + 0.10)*exp(-sq((r - 350.0)/230.0))*(1.0 - smoothstep(420.0, 540.0, r))*(0.5 + m2 + 0.7*(ridge - 0.3));
      float odds = r < 44.0 ? 0.6 + 7.0*m2 : -1.9 + 5.0*m2 + 4.5*m1, cirrus = eye*smoothstep(0.30, 0.85, plume + 0.25*m2)*exp(-sq((r - rim - 40.0)/200.0));
      o = vec4(odds/16.0 + 0.5, eye*max(shield, band)/1.6, cirrus, 0) + ${DITHER};
    }`);

  const FACES = [                                                          // of a cube map, +x to −z: the directions of u, of v, and out through the middle
    [0, 0, -1, 0, -1, 0, 1, 0, 0], [0, 0, 1, 0, -1, 0, -1, 0, 0], [1, 0, 0, 0, 0, 1, 0, 1, 0],
    [1, 0, 0, 0, 0, -1, 0, -1, 0], [1, 0, 0, 0, -1, 0, 0, 0, 1], [-1, 0, 0, 0, -1, 0, 0, 0, -1]];
  const cubeMap = (size, fmt) => {
    const gl = E.gl, id = gl.createTexture(), target = gl.TEXTURE_CUBE_MAP; gl.bindTexture(target, id);
    gl.texStorage2D(target, 1 + Math.floor(Math.log2(size)), E.formats[fmt][0], size, size);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const faces = FACES.map((_, i) => {
      const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, id, 0); return { f, w: size, h: size };
    });
    return {
      id, target, faces, mip() { gl.bindTexture(target, id); gl.generateMipmap(target); },
      free() { gl.deleteTexture(id); for (const { f } of faces) gl.deleteFramebuffer(f); },
    };
  };
  const newSky = () => ({ map: cubeMap(FACE, 'rgba8'), wind: cubeMap(128, 'rgba16f') });
  let start, history, newest = 0;                                          // the weather after ten days, to return to; the archive of winds and its latest layer
  let skies, job, ready;                                                   // the clouds now and, while the weather runs, those of four hours on
  let age = 0, hours = 0;                                                  // how far we are from one to the other; time since the flight's weather
  let movedOn = false;                                                     // is this no longer the weather that the flight was planned for?
  const record = () => {
    newest = (newest + 1) % HISTORY; const t = E.layerTarget(history, newest);
    E.pass(archive, { uWind: W.r.tex[0], uField: W.r.tex[1] }, t); E.gl.deleteFramebuffer(t.f);
  };
  function* overcast(sky) {                                                // map the clouds of this moment, a tile at a time, so that no frame has to wait
    const air = { uHistory: history, uNewest: newest }, n = FACE / TILES;
    FACES.forEach((uFace, i) => E.pass(drift, { ...air, uFace }, sky.wind.faces[i])); yield;
    for (let k = 0; k < 6 * TILES ** 2; k++) {
      const x = k % TILES, y = Math.floor(k / TILES) % TILES, face = Math.floor(k / TILES ** 2);
      E.pass(paint, { ...air, uFace: FACES[face], uTile: [x / TILES, y / TILES, 1 / TILES] }, sky.map.faces[face], { viewport: [x * n, y * n, n, n] }); yield;
    }
    sky.map.mip();
  }
  function* forecast(sky) { step(DT); yield; step(DT); record(); yield* overcast(sky); }     // four hours of weather, and the clouds it makes
  const HOLD = 0.45, CHUNKS = 6 * TILES ** 2 + 3;                          // the next map is due when this much of the interval has passed; then it fades in
  const live = dh => {                                                     // let the weather run for dh hours
    if (!job) { job = forecast(skies[1] ??= newSky()); ready = false; age = Math.max(age, 0); movedOn = true; }
    for (let k = Math.max(1, Math.ceil(dh / 4 / HOLD * CHUNKS)); k > 0 && !ready; k--) ready = job.next().done;
    const next = ready ? age + dh / 4 : Math.min(age + dh / 4, HOLD); hours += (next - age) * 4; age = next;
    if (age >= 1) { skies.reverse(); age -= 1; job = forecast(skies[1]); ready = false; }
  };
  const rewind = () => {                                                   // back to the weather the flight was planned for
    if (skies[1]) { const { map, wind } = skies.pop(); map.free(); wind.free(); }
    E.copy(start.t, Q.w); Q.swap(); step(0); step(0);
    for (let k = 0; k < HISTORY; k++) { step(DT); step(DT); record(); }
    job = overcast(skies[0]); while (!job.next().done); job = null; movedOn = false; hours = age = 0;
    chartClouds('fixed', fixed, weather({ eye: V.mul(LANDING, R + HANDOVER[0]), sun: SUN }));
  };

  // ── the land ───────────────────────────────────────────────────────────────
  const WINDOW = 0.0786, WIDE = tier(1024, 1024, 1408, 1536);              // the coast where we land has a map of its own, 1000 km wide
  const REACHES = 320;                                                     // nodes across its river network
  // The rough line of that coast, positive inland; l is forward, left and up at the landing place.
  const CAPE = 'min(0.42*l.x + 0.90*l.y - 0.0035, 0.9*l.x - 0.2*l.y + 0.040)';
  const LAND = `
    #include <noise>
    uniform vec4 uContinents[9]; uniform mat3 uSite;
    float inland(vec3 p){                                                    // distance from the sea in radians: rough discs, warped, and a cape where we land
      float wild = smoothstep(0.15, 0.6, distance(p, uSite[2]));
      vec3 w = p + mix(0.16, 0.42, wild)*vec3(gfbm(p*2.3 + 3.1, 5), gfbm(p*2.3 + 17.7, 5), gfbm(p*2.3 + 31.3, 5)), l = p*uSite;
      float c = -1.0; for (int i = 0; i < 9; i++) c = max(c, uContinents[i].w - distance(w, uContinents[i].xyz));
      float close = l.z > 0.0 ? 1.0 - smoothstep(0.05, 0.09, length(l.xy)) : 0.0;
      return mix(c + mix(0.16, 0.44, wild)*gfbm(w*4.2 + 9.0, 7), ${CAPE} + 0.040*gfbm(p*26.0 + 5.0, 9), close);
    }
    float range(vec3 p, float c){ return exp(-sq((c - 0.030)/0.011))*smoothstep(-0.25, 0.25, gfbm(p*9.0 + 4.0, 3) + 0.12); }   // mountains behind the coast`;
  // Both maps of the land hold height (km) and moisture; the near one also fresh water, or silt in the sea.
  const land = E.shader('planet.land', `
    ${LAND}
    in vec2 uv; out vec4 o; uniform mat3 uFace;
    void main(){
      vec3 p = normalize(uFace*vec3(uv*2.0 - 1.0, 1.0)), l = p*uSite; float c = inland(p), ridge = ridged(p*21.0 + 1.7, 7);
      float belt = smoothstep(0.02, 0.13, c)*(1.0 - smoothstep(0.16, 0.34, c))*smoothstep(0.42, 0.75, fbm(p*3.1 + 5.0, 3));
      float height = c > 0.0 ? min(c*40.0, 0.25 + 1.1*fbm(p*7.0 + 2.0, 5)*smoothstep(0.0, 0.2, c) + 5.5*belt*ridge*ridge + 3.0*range(p, c)*ridge)
                             : mix(-4.2, -0.12, smoothstep(-0.14, -0.012, c)) + 0.7*gfbm(p*13.0, 5)*(1.0 - smoothstep(-0.12, -0.02, c));
      if (c < 0.0) height = max(height, c*mix(12.0, 0.5, smoothstep(-0.20, 0.20, gfbm(p*5.0 + 70.0, 4))));       // in places the sea stays shallow far out
      float lat = abs(asin(clamp(p.y, -1.0, 1.0))), n = gfbm(p*4.0 + 50.0, 5), near = l.z > 0.0 ? exp(-sq(length(l.xy)/0.13)) : 0.0;
      float desert = 1.1*smoothstep(0.17, 0.33, lat + 0.10*n)*(1.0 - smoothstep(0.50, 0.75, lat + 0.12*n));
      o = vec4(height, saturate(near*(0.45 + n) + 1.0 - desert - 0.5*smoothstep(0.15, 0.40, c) + 0.5*n), 0, 0);
    }`);
  // Rivers. First a survey for the CPU: rough height, steepness and place of the nodes of a jittered grid.
  const PLACE = `(gl_FragCoord.xy + 0.8*(hash2(ivec2(gl_FragCoord.xy)) - 0.5))/${REACHES}.0`;
  const survey = E.shader('planet.survey', `
    ${LAND}
    out vec4 o;
    void main(){
      vec2 at = ${PLACE}, l = (at*2.0 - 1.0)*${WINDOW}; vec3 p = uSite*vec3(l, sqrt(1.0 - dot(l, l)));
      float c = inland(p), r = range(p, c), valley = 1.1*exp(-sq((l.x - 0.0118 - 0.15*(l.y + 0.0013))/0.006))*(1.0 - smoothstep(0.045, 0.065, l.y));
      float height = max(26.0*c + 0.5*r + 0.9*gfbm(p*50.0 + 8.0, 6) + 0.7*gfbm(p*150.0, 5) - valley, 0.0) + 0.4;
      o = vec4(c > 0.0 ? height : -1.0, 0.014 + 0.42*r + 0.05*smoothstep(0.03, 0.06, c), at);
    }`);
  // Everywhere else the land repeats a square of 1000 km. Its rivers never reach the sea: like those of Nevada or Tibet they end in the lowest places inland.
  const surveyBasins = E.shader('planet.surveyBasins', `
    #include <common>
    out vec4 o; uniform highp sampler3D uNoise;
    void main(){
      vec2 at = ${PLACE}; vec4 a = textureLod(uNoise, vec3(at, 0.37), 0.0), b = textureLod(uNoise, vec3(at*2.0, 0.71), 0.0); float high = 0.5*a.x + 0.35*b.x + 0.15*a.w;
      o = vec4(5.0*(high - 0.31), 0.02 + 0.32*smoothstep(0.40, 0.66, 0.6*a.w + 0.4*high), at);
    }`);
  // Flood the land from the sea upwards (Barnes et al. 2014) so that every node knows where its water goes, add up the rain, and let each reach be as
  // steep as its discharge requires (Flint's law, slope ∝ area^−0.45): the relief is the one the river network carves for itself.
  const rivers = function* (nodes, around) {                               // around: the square repeats, so its opposite sides touch
    const n = REACHES, N = n * n, node = E.read(nodes), rough = rng(8), height = i => node[i * 4], place = i => [node[i * 4 + 2], node[i * 4 + 3]];
    const down = new Int32Array(N).fill(-1), area = new Float32Array(N).fill((1000 / n) ** 2), z = new Float32Array(N), order = [], ends = [], reach = [];
    const LEVELS = 2048, queue = Array.from({ length: LEVELS }, () => []), level = i => clamp(Math.floor(height(i) * 340), 0, LEVELS - 1);
    const draw = (a, b, ...r) => { ends.push(...a, ...b); reach.push(...r); }, near = x => around ? x - Math.round(x) : x;
    for (let i = 0; i < N; i++) {
      if (height(i) >= 0 && (around || i >= n && i < N - n && i % n > 0 && i % n < n - 1)) continue;
      down[i] = i; z[i] = Math.max(height(i), 0); queue[level(i)].push(i);
    }
    queue.forEach((list, k) => {
      for (const i of list) {                                                // the list grows as we go through it
        const x = i % n, y = (i - x) / n; order.push(i);
        for (let v = y - 1; v < y + 2; v++) for (let u = x - 1; u < x + 2; u++) {
          const j = (v + n) % n * n + (u + n) % n; if (down[j] >= 0) continue;                    // at the edge of the coast map everything is an outlet already
          down[j] = i; queue[Math.min(Math.max(k, level(j)) + rough.int(5), LEVELS - 1)].push(j);
        }
      }
    });
    for (let k = N - 1; k >= 0; k--) { const i = order[k]; if (down[i] !== i) area[down[i]] += area[i]; } yield;
    // Water does not turn corners. Ease every stream into a curve, then let the large ones meander, in loops eleven times as long as the river is wide
    // (Leopold & Wolman 1960), or 15 km where that is too short for these nodes.
    const X = new Float32Array(N), Y = new Float32Array(N), feeder = new Int32Array(N).fill(-1), turn = new Float32Array(N), away = new Float32Array(N);
    for (const i of order) { [X[i], Y[i]] = place(i); const r = down[i]; if (r !== i && (feeder[r] < 0 || area[i] > area[feeder[r]])) feeder[r] = i; }
    const wide = i => 0.022 * area[i] ** 0.42, dx = (i, j) => near(X[j] - X[i]), dy = (i, j) => near(Y[j] - Y[i]);
    for (let k = 0; k < 5; k++) for (const i of order) {
      const r = down[i], f = feeder[i]; if (r !== i && f >= 0) { X[i] += 0.25 * (dx(i, r) + dx(i, f)); Y[i] += 0.25 * (dy(i, r) + dy(i, f)); }
    }
    for (const i of order) {
      const r = down[i], loop = Math.max(11 * wide(i), 15); if (r === i) continue;
      turn[i] = turn[r] + TAU * Math.hypot(dx(i, r), dy(i, r)) * 1000 / loop;
      away[i] = 2e-4 * loop * smooth(1500, 9000, area[i]) * Math.sin(turn[i] + 0.9 * Math.sin(0.37 * turn[i]));
    }
    for (const i of order) {
      const r = down[i], f = feeder[i]; if (!away[i] || f < 0) continue;
      const x = dx(f, i) + dx(i, r), y = dy(f, i) + dy(i, r), k = away[i] / Math.max(Math.hypot(x, y), 1e-6); X[i] -= y * k; Y[i] += x * k;
    }
    let mouth = -1; yield;
    for (const i of order) {
      const r = down[i], f = feeder[i], steep = node[i * 4 + 1], d = [dx(i, r), dy(i, r)]; if (r === i) continue;
      const last = down[r], from = f < 0 ? [0, 0] : [dx(i, f), dy(i, f)], to = last === r ? d.map(x => 2 * x) : [d[0] + dx(r, last), d[1] + dy(r, last)];
      z[i] = z[r] + steep * area[i] ** -0.45 * Math.hypot(...d) * 1000;
      const curve = t => [X[i], Y[i]].map((x, k) => x + 0.5 * t * (d[k] - from[k] + t * (2 * from[k] + 4 * d[k] - to[k] + t * (to[k] - from[k] - 3 * d[k]))));      // Catmull–Rom
      const copies = [X[i], Y[i]].map(x => around ? x < 0.015 ? [0, 1] : x > 0.985 ? [0, -1] : [0] : [0]), n = area[i] > 1500 ? 4 : 1;
      for (let k = 0, a = curve(0); k < n; k++) {
        const b = curve((k + 1) / n), ends = [k, k + 1].map(k => lerp(z[i], z[r], k / n));
        for (const u of copies[0]) for (const v of copies[1]) draw([a[0] + u, a[1] + v], [b[0] + u, b[1] + v], ...ends, area[i], steep);
        a = b;
      }
      if (height(r) < 0 && (mouth < 0 || area[i] > area[mouth])) mouth = i;
    }
    // The largest river ends in a delta: it splits, and its branches split again.
    const aim = Math.atan2(dy(mouth, down[mouth]), dx(mouth, down[mouth])), r = rng(3);
    const split = (p, dir, bend, length, flow) => {
      for (let k = 0; k < 4; k++) {
        dir += bend / 4; const q = [p[0] + Math.cos(dir) * length / 4, p[1] + Math.sin(dir) * length / 4]; draw(p, q, 0.004, 0.002, flow, 0.001); p = q;
      }
      if (flow > 900) for (const side of [-1, 1]) {
        const veer = side * r.range(0.3, 0.65); split(p, dir + veer, -veer * r.range(0.5, 1), length * r.range(0.75, 0.95), flow * r.range(0.4, 0.6));
      }
    };
    if (!around) split([X[mouth], Y[mouth]], aim, 0, 0.012, area[mouth]);
    return { count: ends.length / 4, ends: new Float32Array(ends), reach: new Float32Array(reach), delta: [X[mouth], Y[mouth], Math.cos(aim), Math.sin(aim)] };
  };
  // Then every reach is drawn as a valley: the ground rises away from the water on both sides, and the lowest valley wins (Génevaux et al. 2013).
  const valley = E.program('planet.valley', `
    layout(location=0) in vec4 aEnds; layout(location=1) in vec4 aReach; out vec2 at; flat out vec4 ends, reach;
    void main(){
      vec2 a = aEnds.xy, d = aEnds.zw - a, u = normalize(d + 1e-6), v = vec2(-u.y, u.x); int c = gl_VertexID; float wide = 7.0/1000.0;
      at = a + (c == 1 || c == 2 || c == 4 ? d + u*wide : -u*wide) + (c == 2 || c == 4 || c == 5 ? v*wide : -v*wide);
      ends = aEnds; reach = aReach; gl_Position = vec4(at*2.0 - 1.0, 0.0, 1.0);
    }`, `
    #include <common>
    in vec2 at; flat in vec4 ends, reach; out vec4 o;                        // reach: height at both ends, area drained (km²), steepness
    void main(){
      vec2 d = ends.zw - ends.xy; float t = saturate(dot(at - ends.xy, d)/max(dot(d, d), 1e-12)), r = distance(at, ends.xy + d*t)*1000.0, bank = 0.011*pow(reach.z, 0.42);
      o = vec4(mix(reach.x, reach.y, t) + 1.5*max(reach.w, 0.03)*pow(r, 0.85), r - bank + 0.55*exp(-reach.z/1500.0), r/pow(reach.z/160.0, 0.5), 0);
    }`);
  const landscape = E.shader('planet.landscape', `
    ${LAND}
    in vec2 uv; out vec4 o; uniform sampler2D uValleys; uniform vec4 uDelta;
    void main(){
      vec2 l = (uv*2.0 - 1.0)*${WINDOW}, q = (uv - uDelta.xy)*1000.0; vec3 p = uSite*vec3(l, sqrt(1.0 - dot(l, l))), v = textureLod(uValleys, uv, 0.0).rgb;
      float n = gfbm(p*300.0, 4), ahead = dot(q, uDelta.zw), aside = q.y*uDelta.z - q.x*uDelta.w;
      float fan = (14.0 + 40.0*exp(-sq(atan(aside, ahead + 12.0)/0.85)) + 12.0*n - length(q))/6360.0, shore = inland(p), c = max(shore, fan);
      if (c < 0.0){
        float far = -c*6360.0*(1.0 + 0.9*gfbm(p*90.0, 5)), silt = exp(-length(q - uDelta.zw*45.0)/(30.0 + 24.0*n))*(0.7 + n);
        o = vec4(-0.004 - 0.0016*far - 4.0*smoothstep(28.0, 120.0, far), 0.0, silt + 0.35*exp(c*900.0), 0.0); return;
      }
      float r = range(p, c), wet = 0.06 + 0.9*exp(-v.z) + 0.22*(1.0 - smoothstep(0.0, 0.010, c)) + 0.45*r + 0.5*gfbm(p*70.0 + 30.0, 5) + 0.6*smoothstep(0.0, 0.002, fan);
      float level = smoothstep(0.0, 0.0005, fan)*(1.0 - smoothstep(0.0, 0.003, shore));                      // new land, hardly above the sea
      o = vec4(min(v.x*(1.0 - 0.95*level), 0.01 + c*6360.0*0.045), saturate(wet), 1.0 - smoothstep(-0.3, 0.42, v.y), 0.0);
    }`);
  const basins = E.shader('planet.basins', `
    in vec2 uv; out vec4 o; uniform sampler2D uValleys;
    void main(){                                                             // slope (from −¼ to ¼), height, and how close to water: more than 0.9 is water
      const float e = 1.0/${WIDE}.0; vec3 v = textureLod(uValleys, uv, 0.0).rgb;
      if (v.x > 8.9){ o = vec4(0.5, 0.5, 0, 0); return; }                    // the floor of a basin, where no river runs
      vec2 rise; rise.x = textureLod(uValleys, uv + vec2(e, 0), 0.0).x - textureLod(uValleys, uv - vec2(e, 0), 0.0).x;
      rise.y = textureLod(uValleys, uv + vec2(0, e), 0.0).x - textureLod(uValleys, uv - vec2(0, e), 0.0).x;
      o = vec4(0.5 + rise/(1000.0*e), 0.02 + v.x/5.0, mix(0.88*exp(-v.z), 1.0, 1.0 - smoothstep(-0.3, 0.42, v.y)));
    }`);

  // ── tileable noise in a 3D texture: every small cloud is cut from it ────────
  const NOISE = 128;
  // A 3D texture is drawn four slices at a time.
  const SLICES = 'layout(location=0) out vec4 o0; layout(location=1) out vec4 o1; layout(location=2) out vec4 o2; layout(location=3) out vec4 o3; uniform float uSlice;';
  const ALL = 'void main(){ o0 = at(0.0); o1 = at(1.0); o2 = at(2.0); o3 = at(3.0); }';
  const fill = (volume, program, uniforms) => {
    for (let k = 0; k < volume.d; k += 4) { const t = E.layerTarget(volume, k, 4); E.pass(program, { ...uniforms, uSlice: k }, t); E.gl.deleteFramebuffer(t.f); }
    return volume;
  };
  const noise3 = E.shader('planet.noise', `
    #include <common>
    in vec2 uv; ${SLICES}
    vec3 cell(ivec3 i, int n){ return hash3((i + 4*n) % n + 97*n); }
    float perlin(vec3 x, int n){
      x *= float(n); ivec3 i = ivec3(floor(x)); vec3 f = fract(x), u = f*f*f*(f*(f*6.0 - 15.0) + 10.0); float s = 0.0;
      for (int k = 0; k < 8; k++){
        ivec3 c = ivec3(k & 1, (k >> 1) & 1, k >> 2); vec3 w = mix(1.0 - u, u, vec3(c));
        s += w.x*w.y*w.z*dot(cell(i + c, n)*2.0 - 1.0, f - vec3(c));
      }
      return s;
    }
    vec2 worley(vec3 x, int n){
      x *= float(n); ivec3 i = ivec3(floor(x)); vec3 f = fract(x); vec2 d = vec2(9.0);
      for (int k = 0; k < 27; k++){
        ivec3 c = ivec3(k % 3, (k/3) % 3, k/9) - 1; vec3 r = vec3(c) + cell(i + c, n) - f; float q = dot(r, r);
        if (q < d.x) d = vec2(q, d.x); else d.y = min(d.y, q);
      }
      return sqrt(d);
    }
    vec4 at(float k){                                                        // billows, small round lumps, walls between cells, ridges
      vec3 p = vec3(uv, (uSlice + k + 0.5)/${NOISE}.0);
      float soft = perlin(p, 4) + 0.5*perlin(p, 8) + 0.25*perlin(p, 16) + 0.12*perlin(p, 32), ridge = 0.0, a = 0.5;
      float w1 = 1.0 - worley(p, 5).x, w2 = 1.0 - worley(p, 11).x, w3 = 1.0 - worley(p, 23).x, w4 = 1.0 - worley(p, 41).x;
      vec2 c = worley(p + 0.03*vec3(perlin(p, 7), perlin(p + 0.31, 7), perlin(p + 0.67, 7)), 6);
      for (int i = 0; i < 4; i++){ ridge += a*(1.0 - abs(perlin(p + 0.17*float(i), 5 << i))*2.2); a *= 0.5; }
      return saturate(vec4(0.5 + 0.55*soft + 0.5*(w1*0.6 + w2*0.4 - 0.52), (w2*0.5 + w3*0.32 + w4*0.18)*1.35 - 0.18, (c.y - c.x)*1.9, ridge*1.35 - 0.35));
    }
    ${ALL}`);

  // ── air ────────────────────────────────────────────────────────────────────
  // Rays are described by where they pass closest to the planet's centre: altitudes measured from there are good to centimetres in 32-bit floats.
  const SKY = [96, 256];
  const AIR = `
    #include <atmosphere>
    const float RG = ATM_RG, TOP = 100.0, SHELL = ${SHELL}.0;
    uniform vec4 uOrbit;                                                     // |eye|, altitude, zenith cosine of the Sun, density of the air relative to Earth's
    #define AIRY uOrbit.w
    uniform sampler2D uDepth, uGlow, uDome;
    vec3 outward(float h, float mu){                                         // what is left of light that crosses the air from altitude h to space
      return exp(-AIRY*textureLod(uDepth, atmUV(RG + max(h, 0.0), mu), 0.0).rgb);
    }
    vec3 sunAt(float h, float mu){                                           // sunlight at altitude h, reddened by the air and cut off by the horizon
      return outward(h, mu)*smoothstep(-0.0046, 0.0046, mu + sqrt(max(h*(2.0*RG + h), 0.0))/(RG + h));
    }
    vec2 glowUV(float h, float mu){ return vec2(0.5 + 0.575*mu/(abs(mu) + 0.15), sqrt(saturate(h/TOP))); }            // finest at twilight
    vec3 glowAt(float h, float mu){ return textureLod(uGlow, glowUV(h, mu), 0.0).rgb; }                              // light scattered more than once
    vec3 domeAt(float h, float mu){ return textureLod(uDome, glowUV(h, mu), 0.0).rgb; }                              // skylight falling on level ground
    vec2 horizon(){ return vec2(RG, -sqrt(uOrbit.y*(2.0*RG + uOrbit.y)))/uOrbit.x; }                                 // direction of the horizon: (level, up)
    vec2 chords(vec2 h){                                                     // how far the sky table reaches above and below the horizon
      vec2 t = uOrbit.y > TOP ? vec2(RG + TOP, -sqrt((uOrbit.y - TOP)*(2.0*RG + TOP + uOrbit.y)))/uOrbit.x : vec2(0, 1);
      return vec2(distance(t, h), distance(vec2(0, -1), h));
    }`;
  const clear = E.shader('planet.clear', `
    #include <atmosphere>
    out vec4 o;                                                              // optical depth out to space from every altitude, in every direction
    void main(){
      vec2 q = (gl_FragCoord.xy - 0.5)/vec2(255, 63); float H = sqrt(ATM_RT*ATM_RT - ATM_RG*ATM_RG), rho = H*q.y, r = sqrt(rho*rho + ATM_RG*ATM_RG);
      float d = mix(ATM_RT - r, rho + H, q.x), mu = d > 0.0 ? clamp((H*H - rho*rho - d*d)/(2.0*r*d), -1.0, 1.0) : 1.0; vec3 depth = vec3(0);
      for (int i = 0; i < 128; i++){ float t = d*(float(i) + 0.5)/128.0; depth += atmExtinction(atmDensity(sqrt(r*r + t*t + 2.0*r*mu*t) - ATM_RG))*d/128.0; }
      o = vec4(depth, 1);
    }`);
  // Two small tables over the Sun's height and altitude: the light scattered twice or more, taken as isotropic (Hillaire 2020), and the light of the
  // whole sky on level ground, which is what fills the shadows of clouds at dawn.
  const glow = E.shader('planet.glow', `
    ${AIR}
    in vec2 uv; out vec4 o; uniform bool uSkylight;
    void main(){
      float x = (uv.x - 0.5)/0.575, mu = 0.15*x/(1.0 - abs(x)), r = RG + max(TOP*uv.y*uv.y, 0.02), level = sqrt(max(1.0 - mu*mu, 0.0)); vec3 L = vec3(0), f = vec3(0);
      for (int k = 0; k < 64; k++){
        vec2 e = vec2((float(k) + 0.5)/64.0, fract(float(k)*0.61803399));
        vec3 d = uSkylight ? vec3(sqrt(e.x)*cos(TAU*e.y), sqrt(1.0 - e.x), sqrt(e.x)*sin(TAU*e.y)) : onSphere(e).xzy;
        float q = r*d.y, hit = q*q - (r - RG)*(r + RG), along = d.x*level + d.y*mu, was = 0.0; bool down = d.y < 0.0 && hit > 0.0; vec3 T = vec3(1);
        float far = down ? -q - sqrt(hit) : sqrt(q*q + (RG + TOP - r)*(RG + TOP + r)) - q;
        for (int i = 0; i < 24; i++){
          float next = far*sq((float(i) + 1.0)/24.0), dt = next - was, t = was + 0.5*dt, ri = sqrt(r*r + t*t + 2.0*q*t), h = ri - RG, m = (r*mu + t*along)/ri; was = next;
          vec3 n = atmDensity(h)*AIRY, ext = atmExtinction(n), gas = ATM_BR*n.x, st = exp(-ext*dt), w = T*(1.0 - st)/max(ext, 1e-7); float haze = ATM_BMS*n.y;
          if (uSkylight) L += w*(sunAt(h, m)*(gas*phaseR(along) + haze*phaseM(along, 0.8)) + glowAt(h, m)*(gas + haze));
          else { L += w*(gas + haze)*sunAt(h, m)/(4.0*PI); f += w*(gas + haze); }
          T *= st;
        }
        if (down && !uSkylight){ float m = (r*mu + far*along)/RG; L += T*sunAt(0.0, m)*max(m, 0.0)*0.25/PI; }       // off the ground and the clouds
      }
      o = vec4(uSkylight ? L*PI/64.0 : (L/64.0)/(1.0 - f/64.0), 1);
    }`);
  // Scattered sunlight in every direction from the eye: u = azimuth from the Sun, v = angle from the horizon, finest where the limb is.
  const sky = E.shader('planet.sky', `
    ${AIR}
    layout(location=0) out vec4 total; layout(location=1) out vec4 above;    // to the end of the ray, and only as far as the top of the clouds
    float b, ht, along, base, rayleigh, mie; vec3 L, T;
    float reach(float h){ return sqrt(max((h - ht)*(2.0*RG + h + ht), 0.0)); }
    void leg(float from, float to, float side){                              // from one altitude to another, before (−1) or after (+1) the closest approach
      float x0 = side*reach(from), lo = min(from, to), span = abs(from - to);
      for (int i = 0; i < 18; i++){
        float f = (float(i) + 1.0)/18.0, x1 = side*reach(lo + span*pow(from > to ? 1.0 - f : f, 2.2)), dt = abs(x1 - x0), x = 0.5*(x0 + x1); x0 = x1;
        float h = max(ht + x*x/(sqrt(b*b + x*x) + b), 0.0), mu = (base + x*along)/(RG + h);
        vec3 d = atmDensity(h)*AIRY, ext = atmExtinction(d), gas = ATM_BR*d.x, st = exp(-ext*dt);
        float haze = ATM_BMS*d.y + 4e-4*AIRY*exp(-sq((h - 19.0)/5.0));       // with the thin veil of sulphate droplets at 19 km that whitens twilight
        vec3 S = sunAt(h, mu)*(gas*rayleigh + haze*mie) + glowAt(h, mu)*(gas + haze);
        L += T*(S - S*st)/max(ext, 1e-7); T *= st;
      }
    }
    void main(){
      ivec2 c = ivec2(gl_FragCoord.xy); const int n = ${SKY[1] / 2}; bool up = c.y >= n;
      float y = float(up ? c.y - n : n - 1 - c.y)/float(n - 1), u = float(c.x)/${SKY[0] - 1}.0;
      vec2 h = horizon(), m = chords(h); float chord = y*y*(up ? m.x : m.y), cd = 1.0 - 0.5*chord*chord, sd = chord*sqrt(1.0 - 0.25*chord*chord)*(up ? 1.0 : -1.0);
      vec2 d = vec2(h.x*cd - h.y*sd, h.y*cd + h.x*sd); d.x = max(d.x, 0.0);
      ht = uOrbit.x*(-0.5*h.x*chord*chord - h.y*sd); b = RG + ht;            // the altitude of the closest approach
      along = d.y*uOrbit.z + d.x*sqrt(max(1.0 - uOrbit.z*uOrbit.z, 0.0))*(1.0 - 2.0*u*u); base = uOrbit.x*(uOrbit.z - d.y*along);
      rayleigh = phaseR(along); mie = phaseM(along, 0.8); L = vec3(0); T = vec3(1); above = vec4(0);
      float from = min(uOrbit.y, TOP), low = up ? max(ht, 0.0) : 0.0;
      if (d.y < 0.0){
        if (from > SHELL) leg(from, max(low, SHELL), -1.0);
        above = vec4(L, 1);
        if (low < SHELL) leg(min(from, SHELL), low, -1.0);
        if (up) leg(low, TOP, 1.0);
      } else leg(from, TOP, 1.0);
      total = vec4(L, 1);
    }`);
  // Optical depth (680, 550, 440 nm) from radius r along zenith cosine mu to space, in double precision: the referee for the shaders' table.
  const opticalDepth = (r, mu, steps = 64) => {
    const RT = 6460, end = -r * mu + Math.sqrt(r * r * (mu * mu - 1) + RT * RT), sum = [0, 0, 0];
    for (let i = 0; i < steps; i++) {
      const t = end * (i + 0.5) / steps, h = Math.sqrt(r * r + t * t + 2 * r * mu * t) - R;
      const gas = Math.exp(-h / 8.43), haze = 4.44e-3 * Math.exp(-h / 1.2), ozone = Math.max(0, 1 - Math.abs(h - 25) / 15);
      [[4.848e-3, 0.65e-3], [11.49e-3, 1.881e-3], [28.75e-3, 0.085e-3]].forEach(([b, o], k) => { sum[k] += (b * gas + haze + o * ozone) * end / steps; });
    }
    return sum;
  };
  let air, skyMap, glowMap, domeMap, density = 1;                          // density: what the tables were last made for
  const tabulateAir = to => {
    density = to; const u = { ...air, uOrbit: [0, 0, 0, density] };
    E.pass(glow, { ...u, uSkylight: 0, uGlow: domeMap }, glowMap); E.pass(glow, { ...u, uSkylight: 1, uGlow: glowMap }, domeMap);
  };

  // ── cloud columns ──────────────────────────────────────────────────────────
  // A chart gives every column of air a place in a map. One follows the camera and is its own picture of the planet, unrolled: each point is lifted by as
  // much as the surface has curved away there, so that nothing hides behind the horizon. It fails once we are among the clouds; so the landing place has
  // one fixed to the ground, whose texels shrink towards the centre from four kilometres to metres.
  const RM = R + 2, REACH = 0.1;                                           // radius the first is drawn for; size of the second, in radians
  const MOVING = name => `
      uniform mat3 uToChart; uniform vec3 uUp; uniform float uDrop; const float RM = ${RM}.0;
      vec2 ${name}(vec3 p){ vec3 n = normalize(p), q = uToChart*(RM*(n - dot(n, uUp)*uUp) - uDrop*uUp); return q.xy/q.z; }`;
  const FIXED = name => `
      vec2 ${name}(vec3 p){ vec2 d = (normalize(p)*uSite).xy; float r = max(length(d), 1e-7); return 0.5 + 0.5*d/r*pow(r/${REACH}, 1.0/3.0); }`;
  const CHART = {                                                          // with the direction of the column at a texel, and the texel's size
    moving: `${MOVING('chart')}
      uniform mat3 uFromChart; uniform float uTexel;
      bool columnOf(vec2 uv, vec3 eye, out vec3 n, out float grain){
        vec3 d = uFromChart*vec3(uv, 1); float down = -dot(d, uUp); vec3 level = (d + down*uUp)*(uDrop/(RM*down)); float s2 = dot(level, level);
        n = level + sqrt(max(1.0 - s2, 0.0))*uUp; grain = distance(n*RM, eye)*uTexel; return down > 0.0 && s2 < 0.9999;
      }`,
    fixed: `${FIXED('chart')}
      uniform float uTexel;
      bool columnOf(vec2 uv, vec3 eye, out vec3 n, out float grain){
        vec2 q = uv*2.0 - 1.0; float k = min(dot(q, q), 1.0), r = ${REACH}*k*sqrt(k); vec2 d = ${REACH}*q*k;
        n = uSite*vec3(d, sqrt(1.0 - r*r)); grain = ${REACH}*6360.0*3.0*k*uTexel; return true;
      }` };
  const WEATHER = `
    uniform mat3 uSite;                                                      // forward, left and up at the landing place
    uniform highp samplerCube uWeather, uWeatherNext, uWind, uWindNext, uDrift; uniform highp sampler3D uNoise; uniform sampler2D uCyclone;
    uniform float uCover; uniform vec4 uStorms[6]; uniform int uStormCount;
    uniform vec3 uWhen;                                                      // progress from this map of the weather to the next, share of the next, turn of the cyclones
    const float TEXEL = ${Math.log2(R * Math.PI / 2 / FACE).toFixed(2)};  // of the weather map: log₂ km
    vec3 drifted(vec3 n, float k){ return normalize(n + k*textureLod(uDrift, n, 0.0).xyz); }
    vec3 cycloneAt(vec3 n, int i){                                           // where this is in the map of cyclone i (km), and how far it rules the weather here
      vec3 c = uStorms[i].xyz, d = (n - c)*${R}.0, e = normalize(vec3(c.z, 0, -c.x));
      vec2 v = rot(uWhen.z)*vec2(dot(d, e), dot(d, cross(c, e))*sign(c.y))/uStorms[i].w;
      return vec3(v, 1.0 - smoothstep(480.0, 950.0, length(v)));
    }
    vec3 frayed(vec4 B){ return (uSite[0]*(B.x - 0.5) + uSite[1]*(B.w - 0.5))*${(36 / R).toFixed(5)}; }     // frays the edges of the weather below the texels of its map
    // The weather we ordered for the landing: tall cumulus, dry air inland, little low cloud over the great river, no high cloud.
    vec4 landing(vec3 n){
      vec3 l = n*uSite; vec2 km = l.xy*${R}.0; if (l.z < 0.0) return vec4(0);
      return vec4(exp(-sq(distance(km, vec2(10, -40))/90.0)), smoothstep(-0.004, 0.014, ${CAPE})*(1.0 - smoothstep(380.0, 760.0, length(km))),
        1.0 - smoothstep(120.0, 250.0, distance(km, vec2(200, 20))), 1.0 - smoothstep(350.0, 800.0, distance(km, vec2(80, -60))));
    }`;
  // A column is: extinction and top of the low cloud, extinction and top of the deep cloud (1/km, km). Extinction is already reduced by (1 − g), the part
  // that forward scattering merely passes on. Clouds too small to resolve become partial cover: the threshold widens as the noise that cuts them is averaged away.
  // Seen from orbit, broken cloud is finer and stands higher, and its slopes count for more: without that it looks like flat white flakes.
  const ALOFT = `float aloft(){ return smoothstep(200.0, 700.0, length(uEye) - ${R}.0); }`;                                       // 1 up there, 0 below
  const columns = kind => E.shader(`planet.columns.${kind}`, `
    #include <common>
    ${WEATHER} ${CHART[kind]}
    in vec2 uv; out vec4 o; uniform highp samplerCube uLand; uniform vec3 uEye; uniform vec2 uJitter;
    ${ALOFT}
    // Noise to cut broken cloud, to cut cells, to roughen fronts and to raise small bumps; and to break up storms. Broken cloud stands in streets along the
    // wind, unless we are too far away to see what they are made of; cells are open where there is little cloud, a net of thin walls, and closed where there is much.
    struct Grains { vec4 g; float storm; };
    const mat3 ASKEW = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6);          // or its lattice shows where the wind runs along it
    vec4 lumps(vec3 q, float lod){ return textureLod(uNoise, q.yzx/63.0, lod + 1.02); }
    Grains grains(vec3 q, vec4 B, vec3 wind, float cellular, float much, float lod){
      vec4 A = textureLod(uNoise, q/410.0, lod - 1.68), C = textureLod(uNoise, q.zxy/14.3, lod + 3.16);
      float lump = textureLod(uNoise, q.zxy/97.0, lod + 0.40).x - 0.478, street = 2.2*lump, cells = 0.0, fine = 0.0;
      if (lod < 0.5) fine = textureLod(uNoise, q.yzx/3.4, lod + 5.23).y - 0.47;
      if (lod < 1.5){
        vec3 along = 15.0*wind/max(length(wind), 1e-5);
        float line = lump + textureLod(uNoise, (q + along).zxy/97.0, lod + 0.40).x + textureLod(uNoise, (q - along).zxy/97.0, lod + 0.40).x - 0.956;
        street = mix(1.4*line, street, smoothstep(0.0, 1.5, lod));
      }
      if (cellular > 0.01){
        float cell = sqrt(textureLod(uNoise, (q + 9.0*(B.xyw - 0.5)).yxz/205.0, lod - 0.68).z);
        cells = 0.18*A.x + mix(0.42 - 0.55*cell, 0.55*cell - 0.22, much) + 0.16*sqrt(C.z) + 0.22*B.y + 0.18*C.x + 0.12*C.y - 0.54;
      }
      float k = aloft(), even = 0.26*A.x + 0.08*A.y + mix(0.20, 0.16, k)*B.y + mix(0.16, 0.28, k)*C.x + mix(0.10, 0.20, k)*C.y - mix(0.378, 0.500, k);
      return Grains(vec4(even + 0.18*street, cells, A.w + 0.5*B.y + 0.9*B.w + 0.4*C.y + 0.7*C.w - 1.69, C.y - 0.47 + 0.5*fine), even + 0.4*lump);
    }
    Grains blend(Grains a, Grains b, float k){                               // a plain cross-fade of two noises would go soft half-way
      float full = inversesqrt(1.0 - 2.0*k*(1.0 - k)); return Grains(mix(a.g, b.g, k)*full, mix(a.storm, b.storm, k)*full);
    }
    void main(){
      vec3 n, q; float grain, calm = 1.0; o = vec4(0); if (!columnOf(uv + uJitter, uEye, n, grain)) return;
      for (int i = 0; i < 6; i++){ if (i >= uStormCount) break; calm *= 1.0 - cycloneAt(n, i).z; }
      float lod = log2(max(grain, 0.012)) - 0.3; vec4 w = vec4(0), B; Grains cut = Grains(vec4(0), 0.0);
      if (calm > 0.0){
        vec3 a = drifted(n, uWhen.x), wind = textureLod(uWind, a, 0.0).xyz; q = (a + wind)*${R}.0; B = lumps(q, lod);          // the cloud here has come from a
        w = textureLod(uWeather, a + frayed(B), lod - TEXEL); float much = smoothstep(-1.5, 1.0, 24.0*textureLod(uWeather, a, 5.0).x - 11.4);
        cut = grains(q, B, wind, w.w, much, lod);
        if (uWhen.y > 0.0){
          vec3 b = drifted(n, uWhen.x - 1.0); wind = textureLod(uWindNext, b, 0.0).xyz; q = (b + wind)*${R}.0; B = lumps(q, lod);      // and is on its way to b
          vec4 next = textureLod(uWeatherNext, b + frayed(B), lod - TEXEL); cut = blend(cut, grains(q, B, wind, next.w, much, lod), uWhen.y); w = mix(w, next, uWhen.y);
        }
      }
      for (int i = 0; i < 6; i++){
        if (i >= uStormCount) break; vec3 v = cycloneAt(n, i); if (v.z <= 0.0) continue;
        w = mix(w, textureLod(uCyclone, v.xy/${STORM}.0 + 0.5, lod - 0.31), v.z); q = ASKEW*vec3(v.xy, 7000.0*uStorms[i].y);
        cut = blend(cut, grains(q, lumps(q, lod), ASKEW*vec3(-v.y, v.x, 0), 0.0, 0.0, lod), v.z);
      }
      float tropics = calm*(1.0 - smoothstep(0.17, 0.30, abs(n.y)));
      vec4 g = cut.g, here = landing(n), L = textureLod(uLand, n, 2.0);
      float vigour = here.x, dry = max(max(here.y, 1.6*here.z), smoothstep(0.0, 0.4, L.x)*(0.95 - 0.75*L.y));

      float odds = clamp(mix(24.0*w.x - 11.4, 0.0, 0.75*vigour) - 4.5*dry*(1.0 - vigour) + 3.0*log2(max(uCover, 0.01)), -5.5, 5.3), blur = smoothstep(-2.5, 4.0, lod);
      float edge = mix(g.x + 0.036*odds, g.y + 0.07*odds, w.w), soft = mix(0.014, 0.10, blur)*(1.0 + 0.5*w.w), cover = smoothstep(-soft, soft, edge);
      float tall = (mix(mix(2.6, 4.4, aloft()), 0.7, w.w) + 4.0*vigour*smoothstep(0.02, 0.16, edge))*sqrt(max(edge, 0.0)), bumps = (0.5 + 0.3*vigour)*g.w*smoothstep(0.0, 0.1, edge);
      o.y = 0.85 + 0.4/(1.0 + exp(-odds)) + tall + bumps;
      o.x = min(-log(1.0 - 0.999*cover), 0.35 + mix(24.0, 9.0, w.w)*max(edge, 0.0))/max(o.y - 0.6, 0.2);              // thin at the edges, thick in the middle

      float depth = 1.6*w.y, whole = 1.0 + (1.0 - 0.72*smoothstep(0.45, 0.85, depth))*g.z, broken = max(0.85 + 3.5*cut.storm, 0.0);
      depth = max(depth*min(uCover, 1.5)*mix(whole, broken, tropics)*(1.0 - here.w) - 0.03, 0.0);                     // fronts are whole, tropical storms stand apart
      o.w = 2.5 + 9.6*sqrt(depth/sqrt(sqrt(1.0 + sq(sq(depth/1.5)))));
      o.z = (9.0*depth*depth/o.w + 1.6*smoothstep(0.45, 0.95, depth))*smoothstep(0.18, 0.34, depth);                  // with a firm edge, or a low sunlit skirt shows round it
      o.xz *= smoothstep(0.0, 0.05, uCover);
      ${kind === 'fixed' ? 'o.xz *= 1.0 - smoothstep(0.85, 0.99, length(uv*2.0 - 1.0));' : ''}
    }`);
  // How much cloud stands between a column and the Sun, beyond the nearest two kilometres: at the ground, at the top of the low cloud, and at 60% and at
  // the top of the deep cloud. At dawn this looks 400 km ahead. From orbit also cirrus: a thin sheet of ice, combed out along the wind.
  const NEAR = 2, BEAM = [tier(10, 13, 26, 36), tier(5, 6, 10, 14)];       // steps along the beam, with the Sun low and high
  const CIRRUS = `
      float lod = log2(max(2.0*grain, 0.012)) - 0.3; vec3 a = drifted(n, uWhen.x), wind = textureLod(uWind, a, 0.0).xyz;
      vec3 fray = frayed(textureLod(uNoise, (a + wind).yzx*${R / 63}, lod + 1.02)); float ice = textureLod(uWeather, a + fray, lod - TEXEL).z;
      if (uWhen.y > 0.0){
        vec3 b = drifted(n, uWhen.x - 1.0);
        ice = mix(ice, textureLod(uWeatherNext, b + fray, lod - TEXEL).z, uWhen.y); wind = mix(wind, textureLod(uWindNext, b, 0.0).xyz, uWhen.y);
      }
      vec4 here = landing(n); float storm = 0.0;
      for (int i = 0; i < 6; i++){
        if (i >= uStormCount) break;
        vec3 v = cycloneAt(n, i); ice = mix(ice, textureLod(uCyclone, v.xy/${STORM}.0 + 0.5, lod - 0.31).z, v.z); storm = max(storm, v.z);
      }
      ice *= uCover*(1.0 - 0.75*here.y)*(1.0 - here.w);
      if (ice > 0.01){
        vec3 p = n*${R + 10.5} + wind*${1.6 * R}.0, along = wind/max(length(wind), 1e-5); float comb = 0.0;
        for (int i = -3; i <= 3; i++) comb += textureLod(uNoise, (p + along*float(i)*8.0)/83.0, lod + 0.63).x/7.0;
        float combed = 0.25 + 3.8*smoothstep(0.34, 0.65, comb)*textureLod(uNoise, p/230.0, lod - 0.85).x;
        veil.x = ice*mix(combed, 1.3, smoothstep(0.0, 0.6, storm));          // hurricanes bring their own fibres
      }`;
  const shade = kind => E.shader(`planet.shade.${kind}`, `
    #include <common>
    #include <blue>
    ${WEATHER} ${CHART[kind]}
    in vec2 uv; layout(location=0) out vec4 o; layout(location=1) out vec4 veil; uniform sampler2D uColumns; uniform vec3 uSun, uEye;
    void main(){
      vec3 n; float grain; o = veil = vec4(0); if (!columnOf(uv, uEye, n, grain)) return;
      float mu = dot(n, uSun); if (mu < -0.12) return;                       // even the highest tops are in the planet's own shadow
      ${kind === 'moving' ? CIRRUS : ''}
      vec4 c = textureLod(uColumns, uv, 0.0), h = vec4(0.0, c.y - 0.12, 0.6*c.w, c.w - 0.2); float bend = (1.0 - mu*mu)/${2 * R}.0;
      float end = 2.0*${SHELL}.0/(mu + sqrt(mu*mu + 4.0*bend*${SHELL}.0)), was = ${NEAR}.0, dither = blue(gl_FragCoord.xy);
      float N = floor(mix(${BEAM[0]}.0, ${BEAM[1]}.0, smoothstep(0.05, 0.45, mu)));
      for (float i = 0.0; i < ${BEAM[0]}.0; i++){
        if (i >= N) break;
        float next = ${NEAR}.0 + (end - ${NEAR}.0)*sq((i + 1.0)/N), ds = next - was, s = was + ds*dither; was = next;
        vec4 hs = h + s*mu + s*s*bend, d = textureLod(uColumns, chart(n*${R}.0 + uSun*s), 0.0);
        o += ds*(d.x*saturate((d.y - hs)/0.3)*saturate((hs - 0.5)/0.3) + d.z*saturate((d.w - hs)/0.6)*saturate((hs - 0.7)/0.3));
      }
      o = min(o, 60.0);
    }`);

  // ── the clouds where we land ───────────────────────────────────────────────
  // A cloud is a rising column of spheres (x, y, height, radius), narrowing and leaning with the wind; smaller ones bud from its sides or lie round its foot.
  const BUBBLES = (() => {
    const r = rng(11), list = [], heap = (x, y, size, top) => {
      for (let z = 0.7 + 0.3 * size, last = false; !last;) {
        const s = size * (1.05 - 0.5 * (z / top) ** 2) * r.range(0.8, 1.1); last = z > top - 1.6 * s;
        const h = last ? Math.max(top - s, 0.7) : z, cx = x + 0.12 * h + size * r.range(-0.3, 0.3), cy = y + size * r.range(-0.3, 0.3); list.push(cx, cy, h, s);
        for (let i = size > 0.9 ? 4 : 1; i > 0; i--) {
          const a = TAU * r(); list.push(cx + 0.85 * s * Math.cos(a), cy + 0.85 * s * Math.sin(a), h + s * r.range(-0.3, 0.55), s * r.range(0.4, 0.65));
        }
        z += 0.85 * s;
      }
      for (let i = size > 0.9 ? 7 : 0; i > 0; i--) {
        const a = TAU * r(), d = size * r.range(0.9, 2.1), k = size * r.range(0.25, 0.5); list.push(x + d * Math.cos(a), y + d * Math.sin(a), 0.9 + 0.7 * k, k);
      }
    };
    heap(0.4, 1.3, 2.6, 9.4);                                              // the one we fly into, from its shaded side
    for (let i = 0; i < 109; i++) {
      const x = r.range(-13, 33), y = r.range(-23, 23), big = i < 26 ? r.range(0.25, 1) : 0;
      const size = 0.3 + 0.45 * r() ** 2 + 1.6 * big, top = 1.3 + 0.9 * r() + 6.2 * big * r.range(0.6, 1.1);
      const inTheWay = Math.abs(y) < size + 2 && x < 3 && top > 2.6 || Math.hypot(x, y) < 3 + size; if (inTheWay || big && r() < 0.35) continue;
      heap(x, y, size, top);
    }
    return new Float32Array(list);
  })();
  // Heaps of bubbles in a block of air 48 km wide, stored as distance to their surface, with the light that reaches every point of the block.
  const HEAP = E.q > 1 ? { w: 192, h: 192, d: 48 } : { w: 128, h: 128, d: 32 };
  const heapShape = E.shader('planet.heapShape', `
    #include <common>
    #include <sdf>
    in vec2 uv; ${SLICES} uniform sampler2D uBubbles; uniform highp sampler3D uNoise;
    vec4 at(float k){
      vec3 p = vec3(uv, (uSlice + k + 0.5)/${HEAP.d}.0)*vec3(48, 48, 12) - vec3(14, 24, 0);
      vec3 q = p + 0.9*(textureLod(uNoise, p/11.0, 2.0).xzy - 0.5); float d = 9.0;                             // warped, but by nothing finer than this map can hold
      for (int i = 0; i < ${BUBBLES.length / 4}; i++){ vec4 b = texelFetch(uBubbles, ivec2(i, 0), 0); d = smin(d, distance(q, b.xyz) - b.w, 0.25); }
      float lump = 0.75*(min(textureLod(uNoise, p/6.1, 0.0).y, 0.72) - 0.47);
      d -= lump*(1.0 - step(0.0, lump)*smoothstep(0.05, 0.25, d));           // a lump may stand out from its bubble, but not float above it
      return vec4(smax(d, 0.95 + 0.25*(textureLod(uNoise, p/7.7, 0.0).x - 0.5) - p.z, 0.2));       // flat underneath, where the vapour starts to condense
    }
    ${ALL}`);
  const heapLight = E.shader('planet.heapLight', `
    #include <common>
    in vec2 uv; ${SLICES} uniform highp sampler3D uHeaps; uniform vec3 uSunward;
    float cloud(vec3 q){ return 22.0*(1.0 - smoothstep(-0.15, 0.05, textureLod(uHeaps, q, 0.0).r)); }
    vec4 at(float k){                                                        // cloud between here and the Sun beyond the nearest 400 m; and how much of the sky is open
      vec3 q = vec3(uv, (uSlice + k + 0.5)/${HEAP.d}.0), km = 1.0/vec3(48, 48, 12); float od = 0.0, open = 0.0, was = 0.4;
      for (int i = 0; i < 24; i++){ float s = 0.4 + 11.0*sq((float(i) + 1.0)/24.0); od += (s - was)*cloud(q + uSunward*km*0.5*(s + was)); was = s; }
      for (int j = 0; j < 7; j++){
        float a = float(j)*TAU/6.0, t = 0.0; vec3 d = j == 6 ? vec3(0, 0, 1) : vec3(0.8*cos(a), 0.8*sin(a), 0.6);
        for (int i = 0; i < 6; i++) t += cloud(q + d*km*(0.25 + 0.55*float(i)))*0.55;
        open += exp(-0.12*t)/7.0;
      }
      return vec4(od, open, 0, 0);
    }
    ${ALL}`);

  // ── the picture ────────────────────────────────────────────────────────────
  const STEPS = tier(12, 14, 22, 32), DIVE = tier(48, 60, 96, 128);        // steps through the clouds, from orbit and in the fall
  const LOOKUP = {
    orbit: `${MOVING('chart')}
    uniform sampler2D uColumns, uShade, uVeil;
    vec4 columnAt(vec3 p){ return textureLod(uColumns, chart(p), 0.0); }
    vec4 shadeAt(vec3 p){ return textureLod(uShade, chart(p), 0.0); }`,
    landing: `${MOVING('chart')} ${FIXED('fixedChart')}
    uniform sampler2D uColumns, uShade, uFixedColumns, uFixedShade; uniform float uLow;           // uLow: how far we have changed over to the chart fixed to the ground
    vec4 columnAt(vec3 p){
      vec4 c = vec4(0); if (uLow < 1.0) c = textureLod(uColumns, chart(p), 0.0)*(1.0 - uLow);
      return uLow > 0.0 ? c + uLow*textureLod(uFixedColumns, fixedChart(p), 0.0) : c;
    }
    vec4 shadeAt(vec3 p){
      vec4 c = vec4(0); if (uLow < 1.0) c = textureLod(uShade, chart(p), 0.0)*(1.0 - uLow);
      return uLow > 0.0 ? c + uLow*textureLod(uFixedShade, fixedChart(p), 0.0) : c;
    }` };
  const LIGHT = `
    ${ALOFT}
    float inside(float h, float base, float top, float soft){ return saturate((top - h)/soft)*saturate((h - base)/0.3); }
    float extinction(vec4 c, float h){ return c.x*inside(h, 0.5, c.y, 0.3) + c.z*inside(h, 0.7, c.w, 0.6); }
    float nearDepth(vec3 p, float h, float mu){                              // cloud between here and the Sun, nearest two kilometres
      float od = 0.0;
      for (int i = 0; i < 3; i++){ float s = vec3(0.12, 0.5, 1.35)[i]; od += vec3(0.25, 0.55, 1.2)[i]*extinction(columnAt(p + uSun*s), h + s*mu); }
      return od;
    }
    float rise(vec3 p, vec4 c, vec3 way, float s, bool low){                 // how steeply the top of the cloud climbs in one direction
      vec4 next = columnAt(p + way*s); return (low ? next.y - c.y : next.w - c.w)/s;
    }
    float facing(vec3 p, vec4 c, vec3 way, float mu, float pixel, bool low){ // how much more light the slopes of its billows catch than a level top would, or less
      float k = aloft(), tilt = 0.5*rise(p, c, way, max(2.5, 2.5*pixel), low) + (low ? mix(0.4, 0.9, k) : 0.9)*rise(p, c, way, max(0.9, 1.1*pixel), low);
      float more = ((mu - tilt*sqrt(1.0 - mu*mu))/sqrt(1.0 + tilt*tilt) - mu)/(max(mu, 0.0) + 0.25)*smoothstep(-0.05, 0.2, mu);
      return clamp(1.0 + (low ? mix(1.0, 1.6, k) : 1.5)*more, 0.22, 1.7);
    }
    // A strike every few seconds in some of the storm cells, seen through the cloud above it: brightest where that is thin.
    vec3 lightning(vec3 p){
      ivec3 c = ivec3(floor(p/230.0)); vec3 h = hash3(c); float period = 2.2 + 4.0*h.x, k = uTime/period + h.y; vec3 r = hash3(c + 131*int(floor(k)));
      float age = fract(k)*period - r.x*(period - 1.0), d = distance(p, normalize((vec3(c) + 0.25 + 0.5*r.yzx)*230.0)*(RG + 5.0));
      if (h.z > 0.4 || age < 0.0 || d > 90.0) return vec3(0);
      float cloud = textureLod(uNoise, p/31.0, 0.0).x + 0.6*textureLod(uNoise, p.zxy/9.7, 0.0).y;
      float flicker = (exp(-age*7.0) + 0.6*exp(-sq((age - 0.4)*7.0)))*(0.4 + r.y);
      return vec3(0.46, 0.60, 1.0)*flicker*(exp(-d/7.0 - 4.0*(cloud - 0.8)) + 0.07*exp(-d/16.0)*(1.0 - smoothstep(60.0, 90.0, d)));
    }
    // Sunlight that has been scattered once, a few times, many times: each order sees thinner cloud (Wrenninge et al. 2013), and needs thick cloud to happen in.
    float orders(float phase, float od, float thick){ return 1.25*(phase*exp(-od) + thick*(0.075*exp(-od*0.3) + 0.055*exp(-od*0.08) + 0.03*exp(-od*0.02))); }
    // The haze taken out of the picture is also taken out of the light on its way down, unless the Sun is low: its colour is the point then.
    vec3 beam(float h, float mu){ return pow(sunAt(h, mu), vec3(1.0 - uClear.y*smoothstep(0.0, 0.25, mu))); }
    vec3 cloudLight(vec3 p, float a, vec4 c, vec3 q, float phase, bool low){ // q: the column it belongs to
      float mu = dot(p, uSun)/length(p); vec4 far = shadeAt(q);
      float od = nearDepth(p, a, mu)*(low ? 3.0 : 1.5) + (low ? far.y : mix(far.z, far.w, saturate((a/max(c.w, 0.1) - 0.6)/0.4)));
      float all = low ? c.x*(c.y - 0.6) : c.z*(c.w - 0.8), pixel = uPixel*distance(p, uEye), much = 1.25*all/(all + 1.2), thick = much*facing(p, c, uSun, mu, pixel, low);
      vec3 l = beam(a, mu)*orders(phase, od, thick) + domeAt(a, mu)*0.22*thick;
      if (uNight > 0.0){                                                     // a half Moon, so that the clouds of the night have a bright side
        vec3 moon = normalize(vec3(-0.6*uSun.x - 0.8*uSun.z, 0.15, 0.8*uSun.x - 0.6*uSun.z)); float high = max(dot(p, moon)/length(p), 0.0);
        l += uNight*vec3(0.44, 0.52, 0.64)*much*(0.4 + 2.6*high*facing(p, c, moon, high, pixel, low));
      }
      if (mu < 0.0 && !low && uNight > 0.0 && uOrbit.y < 9000.0) l += lightning(p)*0.10*(1.0 - smoothstep(-0.1, 0.0, mu));
      return l;
    }`;
  const GROUND = `
    vec3 ground(vec3 p, vec3 rd, float mu, float lod){                       // light leaving the surface towards the eye
      vec3 up = normalize(p), n = up, l = n*uSite; vec4 L = textureLod(uLand, n, lod - ${Math.log2(R * Math.PI / 2 / 512).toFixed(2)});
      vec4 A = textureLod(uNoise, p/310.0, lod - 1.3), B = textureLod(uNoise, p/47.0, lod + 1.4), C = textureLod(uNoise, p/9.0, lod + 3.8);
      vec4 G = textureLod(uNoise, p.zxy/2300.0, lod - 4.2);
      float edge = max(abs(l.x), abs(l.y))/${WINDOW}, near = 0.0, basin = 0.0; vec2 slope = vec2(0); bool mapped = l.z > 0.0 && edge < 1.0;
      if (mapped){                                                           // the coast where we land has a better map, with a ragged edge
        vec2 m = l.xy/${2 * WINDOW} + 0.5; float k = max(lod - ${Math.log2(1000 / WIDE).toFixed(2)}, 0.0), e = 0.7*exp2(k)/${WIDE}.0;
        near = 1.0 - smoothstep(0.66, 0.96, length(l.xy)/${WINDOW} + 0.5*(A.x - 0.5) + 0.2*(B.x - 0.5)); near *= 1.0 - smoothstep(0.9, 1.0, edge);
        L = mix(L, textureLod(uCoast, m, k), near);
        slope.x = textureLod(uCoast, m + vec2(e, 0), k).x - textureLod(uCoast, m - vec2(e, 0), k).x;
        slope.y = textureLod(uCoast, m + vec2(0, e), k).x - textureLod(uCoast, m - vec2(0, e), k).x; slope *= near/(2000.0*e);
      }
      float rugged = mix(0.45, 1.0, smoothstep(-0.12, 0.12, L.x))*(1.0 - smoothstep(0.0, 1.5, abs(L.x)));                        // finer than the map: bays and islands
      L.x += (1.0 - near)*(0.22*(A.x - 0.5) + 0.12*(B.x - 0.5))*rugged;
      // Elsewhere the square of basins, laid over an equal-area map of either half of the planet. Two scales hide that it repeats.
      if (near < 1.0 && L.x > 0.0){
        const mat2 TURN = mat2(0.76, 0.65, -0.65, 0.76); vec2 q = l.xy*sqrt(2.0/(1.0 + abs(l.z)))*6.36;
        vec4 a = textureLod(uBasins, q, lod + ${Math.log2(WIDE / 1000).toFixed(2)});
        vec4 b = textureLod(uBasins, TURN*q*3.1 + 0.4, lod + ${Math.log2(3.1 * WIDE / 1000).toFixed(2)});
        float rough = 0.5 + 0.5*smoothstep(0.4, 2.0, L.x), wet = 0.55*(a.w - 0.35) + 0.25*(b.w - 0.35);
        float bed = (1.0 - smoothstep(0.004, 0.02, a.z))*smoothstep(0.50, 0.60, A.x + 0.35*(B.x - 0.5));
        slope += (1.0 - near)*rough*smoothstep(0.0, 0.12, L.x)*0.5*((a.xy - 0.5) + (b.xy - 0.5)*TURN); basin = (1.0 - near)*bed;
        L += (1.0 - near)*vec4((3.6*a.z + 1.2*b.z - 0.3*bed)*rough*smoothstep(0.0, 0.3, L.x) - 0.6*max(L.x - 1.5, 0.0), wet + 0.9*(G.x - 0.5), 0, 0);
        L.z = max(L.z, (1.0 - near)*max(smoothstep(0.90, 0.97, a.w), bed*smoothstep(0.45, 0.6, L.y)));
      }
      float h = L.x + (1.0 - near)*(2.4*(B.w - 0.5) + 1.6*(C.x - 0.47))*smoothstep(0.8, 2.6, L.x), fine = 1.0 - smoothstep(-1.5, 0.5, lod), mottle = 0.0;
      if (fine > 0.0 && L.x > 0.0){                                          // near the ground: gullies and patches finer than the maps
        vec3 q = p/7.3, e = uSite[0]*0.02, f = uSite[1]*0.02; float k = lod + 4.13, g = textureLod(uNoise, q, k).w;
        mottle = fine*(textureLod(uNoise, p.yzx/2.3, lod + 5.8).x - 0.478);
        slope += fine*(0.35 + 3.0*min(length(slope), 0.3))*vec2(textureLod(uNoise, q + e, k).w - g, textureLod(uNoise, q + f, k).w - g);
      }
      float od = shadeAt(p).x + nearDepth(p, 0.0, mu); vec3 block = heapUV(p, 0.15);
      if (max3(abs(block - 0.5)) < 0.5) od += textureLod(uHeapLight, block, 0.0).r*min(uCover, 1.0);
      vec3 sun = beam(max(h, 0.0), mu)*(0.88*exp(-od) + 0.12*exp(-0.12*od)), sky = domeAt(0.0, mu)*(0.35 + 0.65*exp(-0.3*od)) + uNight*vec3(0.7, 0.84, 1.0), lit = vec3(0);

      float water = h < 0.0 ? 1.0 : L.z;
      if (water > 0.0){
        const vec3 deep = vec3(0.0015, 0.0085, 0.021), shelf = vec3(0.024, 0.140, 0.140), silt = vec3(0.16, 0.125, 0.07);
        vec3 body = mix(mix(deep, shelf, exp(min(h, 0.0)*22.0)), silt, h < 0.0 ? 0.8*saturate(L.z*(0.6 + 0.8*B.x)) : 0.44), v = -rd, m = normalize(v + uSun);
        float wind = 0.62*textureLod(uNoise, p*vec3(1.0, 2.6, 1.0)/640.0, lod - 0.94).w + 0.18*A.w + 0.32*B.w;                     // in streaks along the parallels
        float rough = 0.003 + 0.00512*(2.0 + 11.0*wind*wind)*(h < 0.0 ? 1.0 : 0.5);                            // variance of the slopes (Cox & Munk 1954)
        float nm = dot(n, m), nv = max(dot(n, v), 0.0), facets = exp(-(1.0 - nm*nm)/(nm*nm)/rough)/(PI*rough), shine = 0.02 + 0.98*pow(1.0 - saturate(dot(m, v)), 5.0);
        float glint = shine*facets/(4.0*(nv + 0.28*sqrt(rough))*nm*nm*nm*nm);                                  // towards the horizon waves hide one another (Smith 1967)
        float mirror = 0.02 + 0.6*pow(1.0 - nv, 5.0);
        lit = water*((body*(sun*max(mu, 0.0) + sky) + sky*mirror)/PI + sun*glint);
      }
      if (water < 1.0){
        vec3 tilt = vec3(slope, 0) - dot(slope, l.xy)/(1.0 + abs(l.z))*vec3(l.xy, 1.0 + abs(l.z));             // by the shortest turn from the map to the ground
        if (l.z < 0.0) tilt.z = -tilt.z; n = normalize(n - 1.5*(uSite*tilt));
        float lat = abs(asin(up.y)), cold = lat + 0.10*max(h, 0.0) + 0.05*(A.x - 0.5), dry = 1.0 - L.y, steep = length(slope);
        float pale = saturate(0.55 + 1.5*(G.x - 0.5) + 0.8*(G.y - 0.5) + 0.6*(A.x - 0.5) + 0.4*(B.x - 0.5) + 0.6*(C.x - 0.5) - 0.2*h);
        float iron = 0.9*smoothstep(0.46, 0.66, 0.55*A.x + 0.25*G.y + 0.2*B.x + 0.05*h);                                              // colours here are linear sRGB
        vec3 sand = mix(mix(vec3(0.44, 0.245, 0.105), vec3(0.62, 0.46, 0.27), pale), mix(vec3(0.27, 0.110, 0.050), vec3(0.42, 0.20, 0.095), B.x), iron);
        vec3 rock = mix(vec3(0.105, 0.080, 0.068), vec3(0.30, 0.175, 0.115), B.x), green = mix(vec3(0.022, 0.050, 0.014), vec3(0.075, 0.115, 0.032), 0.5*A.y + 0.5*C.y);
        float lava = smoothstep(0.55, 0.95, G.w + 0.4*(A.w - 0.5) + 0.3*(B.x - 0.5) + 0.12*L.x), snowline = mix(5.6 - 4.4*smoothstep(0.35, 1.1, lat), 2.7, near);
        sand = mix(mix(sand, vec3(0.105, 0.085, 0.072), 0.8*lava), vec3(0.80, 0.75, 0.66), 0.85*basin);        // old lava; salt where the last lakes dried up
        vec3 c = mix(green, sand, smoothstep(0.30, 0.72, dry + 0.5*(B.x - 0.5) + 0.3*(C.y - 0.47) + 1.2*mottle))*(1.0 + 0.8*mottle);
        c = mix(c, vec3(0.13, 0.12, 0.085), smoothstep(0.85, 1.05, cold));   // tundra
        c = mix(c, rock, saturate(smoothstep(mix(1.6, 0.9, near), mix(3.6, 2.4, near), h)*0.7 + smoothstep(0.03, 0.16, steep)*0.6));
        c = mix(c, vec3(0.80, 0.84, 0.90), saturate(smoothstep(1.16, 1.24, cold) + smoothstep(0.0, 0.8, h + 0.7*(B.w - 0.5) - 1.5*steep - snowline)));
        lit += (1.0 - water)*(PIGMENT*c)*(sun*max(dot(n, uSun), 0.0) + sky)/PI;
      }
      return lit;
    }`;
  // The aurora lights the clouds below it, by a map laid flat round the pole.
  const CAP = 'vec3 capX(){ return normalize(cross(vec3(0, 1, 0), uPole)); } vec2 capUV(vec3 n){ return vec2(dot(n, capX()), dot(n, cross(uPole, capX())))/1.1 + 0.5; }';
  const LOW_AIR = 12;                                                      // km: refraction is worked out for this much of the air when it is too thin to see
  const SPACE = `
    vec3 stars(vec3 d){
      vec3 a = abs(d); float m = max3(a); vec3 q = d/m; int face = a.x == m ? 0 : a.y == m ? 1 : 2; vec2 g = (face == 0 ? q.yz : face == 1 ? q.zx : q.xy)*70.0;
      if (d[face] < 0.0) face += 3;
      ivec2 c = ivec2(floor(g)); vec3 h = hash3(ivec3(c, face*977)); if (h.z > 0.22) return vec3(0);
      vec2 s = (vec2(c) + 0.15 + 0.7*h.xy)/70.0; vec3 star = face % 3 == 0 ? vec3(1, s) : face % 3 == 1 ? vec3(s.y, 1, s.x) : vec3(s, 1);
      if (face > 2) star[face - 3] = -1.0;
      float r = length(cross(d, normalize(star)))/uPixel;
      return mix(vec3(1.0, 0.75, 0.55), vec3(0.65, 0.8, 1.0), hash1(ivec3(c, face + 31)))*2.5e-5*pow(max(h.z, 1e-3), -0.8)*exp(-r*r*1.4);
    }
    vec3 disc(vec3 d){                                                       // the Sun: darker and redder towards its edge
      float a = length(cross(d, uSun))/0.00465; return dot(d, uSun) > 0.0 && a < 1.0 ? 14700.0*pow(vec3(1.0 - a*a), vec3(0.20, 0.25, 0.32)) : vec3(0);
    }
    vec3 bent(vec3 d, vec3 up, float h){ return normalize(d - up*0.0204*AIRY*exp(-h/7.5)); }                   // refraction: 1.17° for a ray that grazes the ground
    // Past the limb: the sky, and behind it, bent and reddened by the air, the Sun and the stars. From far away all the air is thinner than a pixel.
    vec3 space(vec3 rd, vec3 total, vec3 eyeOut, float muE, float tc, float cosAz){
      bool grazes = muE < 0.0; vec3 up = normalize(uEye + rd*tc), sum = vec3(0); float wide = grazes ? tc*uPixel : 0.0;
      if (wide > 2.0){
        for (int i = 0; i < 14; i++){
          float h = ht + wide*1.3*((float(i) + 0.5)/14.0 - 0.5), s = (RG + h)/uOrbit.x; vec3 T = vec3(1); if (h < 0.0) continue;
          if (h < TOP){ sum += textureLod(uSkyTotal, skyUV(vec2(s, -sqrt(1.0 - s*s)), horizon(), cosAz, true), 0.0).rgb/14.0; T = outward(h, 0.0); T *= T; }
          if (h > ${LOW_AIR}.0) sum += T*disc(bent(normalize(rd + up*(h - ht)/tc), up, h))/14.0;
        }
        if (ht > TOP) sum += stars(rd);
      } else {
        vec3 T = vec3(1), d = rd; if (grazes && ht < TOP){ T = outward(ht, 0.0); T *= T/eyeOut; d = bent(rd, up, ht); } else if (uOrbit.y < TOP) T = outward(uOrbit.y, muE);
        sum = total + T*(disc(d) + stars(d)*(1.0 + 2000.0*uNight));
      }
      if (grazes && ht < 125.0 && wide < 9.0){                               // airglow: oxygen shining at 95 km, brightest where we look along the layer
        float below = 95.0 - ht, slab = below > 0.0 ? inversesqrt(1.0 + below*0.35) : exp(-below*below/90.0);
        sum += vec3(0.30, 1.0, 0.34)*slab*(7e-4 + 0.4*uNight)*(1.0 - smoothstep(4.0, 9.0, wide))*(1.0 - smoothstep(-0.12, 0.02, dot(up, uSun)));
      }
      return sum;
    }
    // Every sunrise and sunset on the planet at once: the light that the lowest air bends into the shadow. It has lost its blue and green on the way.
    vec3 sunsets(vec3 rd, float tc, float wide){
      vec3 up = normalize(uEye + rd*tc), sum = vec3(0); float height = 0.0;
      for (int i = 0; i < 64; i++){
        float h = (float(i) + 0.5)*${LOW_AIR / 64}; vec3 T = outward(h, 0.0), light = T*T*disc(bent(normalize(rd + up*(h - ht)/tc), up, h))*${LOW_AIR / 64};
        sum += light; height += h*light.r;
      }
      if (sum.r < 1e-6) return vec3(0);
      float off = (ht - height/sum.r)/wide; sum = max(SPECTRAL*sum, 0.0)/wide; float bright = max3(sum);
      return mix(sum/bright, vec3(1.0, 0.52, 0.13), uAmber)*min(bright*uExposure.r, uBrightest*sqrt(saturate(bright/60.0)))*exp(-1.2*off*off);
    }`;
  // The way through the clouds. Each block sets what they add (lit), what they let through (through), and how far away they are (mean/weight).
  const MARCH = {
    orbit: `
      vec3 gate = outward(SHELL, reach(SHELL)/(RG + SHELL))/eyeOut;
      if (muE < 0.0 && ht < 10.5){                                           // cirrus at 10.5 km
        float x = -reach(10.5), slant = min((RG + 10.5)/max(-x, 60.0), 6.0); vec3 p = uEye + rd*(x + tc);
        float ice = textureLod(uVeil, chart(p), 0.0).r*smoothstep(200.0, 330.0, uOrbit.y), mu = dot(p, uSun)/(RG + 10.5); through = exp(-0.42*ice*slant);
        weight = 1.0 - through; mean = weight*x; lit = weight*(beam(10.5, mu)*(0.6*hg(cosSun, 0.6) + 0.14) + domeAt(10.5, mu)*0.2);
      }
      if (muE < 0.0 && ht < SHELL){
        float xa = station(0.0, hit), ha = SHELL, wall = heapAhead(rd, tc) - tc;
        vec2 low = vec2(0), deep = vec2(0), at[2] = vec2[2](low, low);       // (cover, thickest step) of both kinds; and where that step is
        for (int i = 0; i < ${STEPS}; i++){
          float xb = station(float(i + 1)/${STEPS}.0, hit), hb = altitude(xb), lo = min(ha, hb), hi = max(ha, hb), dx = xb - xa, x = xa + dx*dither; xa = xb; ha = hb;
          if (x > wall){
            lit += through*heapLit(uEye + rd*(wall + tc), altitude(wall), phase, log2(max((wall + tc)*uPixel, 0.004))); mean += through*wall; weight += through; through = 0.0; break;
          }
          vec4 c = columnAt(uEye + rd*(x + tc)); if (max(c.y, c.w) < lo) continue;
          float span = max(hi - lo, 0.05), l = c.x*saturate((min(hi, c.y) - max(lo, 0.6))/span), d = c.z*saturate((min(hi, c.w) - max(lo, 0.8))/span), od = (l + d)*dx;
          if (od < 0.004) continue;
          float gone = through*(1.0 - exp(-od)), share = gone*l/(l + d), rest = gone - share;
          through -= gone; mean += gone*x; weight += gone; low.x += share; deep.x += rest;
          if (share > low.y){ low.y = share; at[0] = vec2(x, crest(c.y, lo, hi)); }
          if (rest > deep.y){ deep.y = rest; at[1] = vec2(x, crest(c.w, lo, hi)); }
          if (through < 0.01){ through = 0.0; break; }
        }
        for (int i = 0; i < 2; i++){                                         // each kind of cloud is lit once, at the place that hides most of what is behind
          float share = i == 0 ? low.x : deep.x; if (share < 0.002) continue;
          vec3 p = uEye + rd*(at[i].x + tc); lit += share*cloudLight(p, at[i].y, columnAt(p), p, phase, i == 0);
        }
      }`,
    // Falling through them: near the landing place the solid shapes, by their distance; beyond, the columns say how far down the next cloud top is.
    landing: `
      vec3 gate = uOrbit.y > SHELL ? outward(SHELL, reach(SHELL)/(RG + SHELL))/eyeOut : vec3(1);
      float s = uOrbit.y > 12.0 ? (muE < 0.0 && ht < 12.0 ? tc - reach(12.0) : 1e9) : 0.0, end = min(hit ? tc - reach(0.0) : tc + reach(12.0), s + 420.0);
      s += (0.03 + 0.010*s)*dither;
      for (int i = 0; i < ${DIVE}; i++){
        if (s > end) break;
        float a = altitude(s - tc), ds = min(0.03 + 0.009*s, 0.22*(RG + a)/max(abs(s - tc), 130.0)), lod = log2(max(s*uPixel, 0.004));       // no step falls more than 220 m
        vec3 p = uEye + rd*s, v = heapUV(p, a), beyond = (abs(v - 0.5) - 0.5)*BLOCK;
        float d = max3(beyond) < -0.2 ? heap(v) : length(max(beyond, 0.0)) + 0.6;
        vec4 c = columnAt(p); float gap = a - max(c.y*step(0.01, c.x), c.w*step(0.01, c.z)), solid = 0.0, low = 0.0, deep = 0.0;
        if (d > 0.4 && gap > 0.7){ s += max(ds, min(0.9*(d - 0.2), 0.5*(gap - 0.4))); continue; }
        vec3 big = vec3(0), small = vec3(0), q = p; float skin = 0.0;
        if (d < 0.4){ d = ragged(d, p, lod); solid = 26.0*smoothstep(0.0, 0.07, -d); skin = min(d + 0.05, 0.0); }   // skin: back to the surface, if the step went deep
        if (gap < 0.7){
          big = textureLod(uNoise, p/5.3, lod + 4.6).xyz - 0.47; small = textureLod(uNoise, p/1.3, lod + 6.62).xyz - 0.47; q = p + 1.3*big + 0.25*small;
          c = columnAt(q); float lift = 1.5*big.y + 0.5*small.y;
          low = 5.0*c.x*saturate((c.y + lift - a)/0.12)*saturate((a - 0.6)/0.1); deep = 5.0*c.z*saturate((c.w + lift - a)/0.2)*saturate((a - 0.8)/0.2);
        }
        if (solid + low + deep < 0.05){ s += gap < 0.7 ? ds : max(0.6*ds, 0.7*d); continue; }
        float tr = exp(-(solid + low + deep)*ds), gone = through*(1.0 - tr);
        lit += gone*(solid > low + deep ? heapLit(p + rd*skin, altitude(s + skin - tc), phase, lod)
                                        : cloudLight(p, a, c, q, phase, low > deep)*(1.0 + 1.5*big.y + 0.7*small.y));
        mean += gone*(s - tc); weight += gone; through *= tr; s += ds; if (through < 0.01){ through = 0.0; break; }
      }` };
  // The towers at the landing place are solid in either view.
  const HEAPS = `
    uniform highp sampler3D uHeaps, uHeapLight; const vec3 BLOCK = vec3(48, 48, 12);                                              // km
    vec3 heapUV(vec3 p, float a){ return vec3((normalize(p)*uSite).xy*6360.0 + vec2(14, 24), a)/BLOCK; }
    float heap(vec3 v){ return textureLod(uHeaps, v, 0.0).r + 3.0*max(1.0 - uCover, 0.0); }                                       // they shrink as the weather clears
    float billows(vec3 p, float lod){
      return 0.36*(min(textureLod(uNoise, p/2.9, lod + 5.46).y, 0.75) - 0.47) + 0.12*(min(textureLod(uNoise, p/0.83, lod + 7.27).y, 0.75) - 0.47);
    }
    float ragged(float d, vec3 p, float lod){ return d - billows(p, lod)*(1.0 - smoothstep(0.04, 0.15, d)); }                     // but no crumbs that float free
    vec3 heapLit(vec3 p, float a, float phase, float lod){
      vec3 v = heapUV(p, a); float mu = dot(p, uSun)/length(p); vec2 l = textureLod(uHeapLight, v, 0.0).rg; vec3 sun = (uSun*uSite)/BLOCK; float od = l.x;
      for (int i = 0; i < 3; i++){
        float s = vec3(0.04, 0.13, 0.30)[i]; od += vec3(0.08, 0.12, 0.20)[i]*26.0*smoothstep(0.0, 0.07, -ragged(heap(v + sun*s), p + uSun*s, lod));
      }
      vec3 sky = domeAt(a, mu)*(0.08 + 0.34*l.y); float far = smoothstep(25.0, 110.0, length(p - uEye));             // small and far away, their shade
      sky = mix(sky, vec3(1.0, 1.04, 1.12)*1.6*luma(sky), 0.85*far) + beam(a, mu)*0.05*far*max(mu, 0.0);             // would be specks of cobalt blue
      return beam(a, mu)*orders(phase, od, 1.0) + sky;
    }
    float heapAhead(vec3 rd, float tc){                                      // how far along the ray the first of them stands
      vec2 t = rayBox(uEye*uSite - vec3(0, 0, RG), 1.0/(rd*uSite), vec3(-14, -24, 0), vec3(34, 24, 11.9)); float s = max(t.x, 0.0); if (t.y < s) return 1e9;
      for (int i = 0; i < 48 && s < t.y; i++){
        vec3 p = uEye + rd*s; float d = ragged(heap(heapUV(p, altitude(s - tc))), p, log2(max(s*uPixel, 0.004))); if (d < 0.02) return s;
        s += max(0.85*d, 0.06);
      }
      return 1e9;
    }`;
  const view = kind => E.shader(`planet.view.${kind}`, `
    ${AIR}
    #include <camera>
    #include <blue>
    in vec2 uv; out vec4 o;
    uniform highp samplerCube uLand; uniform highp sampler3D uNoise; uniform sampler2D uSkyTotal, uSkyAbove, uCoast, uBasins; uniform mat3 uSite;
    uniform vec3 uSun, uExposure; uniform float uTime, uCover;
    uniform vec2 uClear;                                                     // how much of the haze is taken out in front of the ground, and out of the light on its way down
    uniform float uPixel, uNight;                                            // the angle a pixel covers; moonlight and dark-adapted stars, for explore mode
    uniform float uBrightest, uAmber;                                        // the most light the film can hold; the ring has the colour of the black hole's at first
    // Light at 680, 550 and 440 nm → linear sRGB with sunlight as white: least-squares fit to the CIE 1931 observer over spectra of sun and sky.
    const mat3 SPECTRAL = mat3(0.263, -0.034, -0.017, 0.963, 1.029, 0.059, -0.226, 0.005, 0.958);
    const mat3 PIGMENT = mat3(3.434, 0.113, 0.054, -3.261, 0.865, -0.111, 0.827, 0.022, 1.057);                                    // and back, for the colours of the land
    float b, ht;                                                             // radius and altitude of the ray's closest approach to the planet's centre; x is measured from there
    float reach(float h){ return sqrt(max((h - ht)*(2.0*RG + h + ht), 0.0)); }
    float altitude(float x){ return ht + x*x/(sqrt(b*b + x*x) + b); }
    vec2 skyUV(vec2 d, vec2 h, float cosAz, bool up){
      const vec2 SIZE = vec2(${SKY}); const float n = ${SKY[1] / 2}.0;
      vec2 m = chords(h); float k = sqrt(saturate(distance(d, h)/(up ? m.x : m.y)))*(n - 1.0), u = sqrt(saturate(0.5 - 0.5*cosAz));
      return (vec2(u*(SIZE.x - 1.0), up ? n + k : n - 1.0 - k) + 0.5)/SIZE;
    }
    float hg(float c, float g){ return (1.0 - g*g)/(4.0*PI*pow(1.0 + g*g - 2.0*g*c, 1.5)); }
    // Steps through the layer are even in altitude, denser near the ground: down to the surface, or in past the closest approach and out again.
    float station(float f, bool hit){ if (hit) return -reach(SHELL*pow(1.0 - f, 1.3)); float g = 2.0*f - 1.0; return sign(g)*reach(ht + (SHELL - ht)*g*g); }
    // Where to light a cloud that the ray meets between two altitudes: at its top if it came in from above, at the side if it ran into a wall.
    float crest(float top, float lo, float hi){ float over = max(top - hi, 0.0); return max(min(top, hi) + over*(1.0 - smoothstep(0.2, 0.8, over)), lo) - 0.1; }
    ${LOOKUP[kind]} ${LIGHT} ${HEAPS} ${GROUND} ${SPACE}
    ${kind === 'orbit' ? `uniform sampler2D uSheen; uniform vec3 uPole; uniform float uAurora; ${CAP}` : ''}

    void main(){
      vec3 rd = cameraRay(uv), up = uEye/uOrbit.x; float muE = dot(rd, up), tc = -uOrbit.x*muE; vec2 d = vec2(length(cross(up, rd)), muE), h = horizon();
      ht = uOrbit.x*(d.x - h.x); b = RG + ht; bool hit = muE < 0.0 && ht < 0.0, inAir = uOrbit.y < TOP;
      vec3 az = rd - muE*up, sz = uSun - uOrbit.z*up; float cosSun = dot(rd, uSun), cosAz = dot(az, sz)/max(length(az)*length(sz), 1e-9);
      vec2 q = skyUV(d, h, cosAz, !hit); vec3 total = textureLod(uSkyTotal, q, 0.0).rgb, above = textureLod(uSkyAbove, q, 0.0).rgb;
      if (!inAir && (muE >= 0.0 || ht > TOP)) total = above = vec3(0);

      vec3 col = vec3(0), lit = vec3(0), eyeOut = inAir && muE < 0.0 ? outward(uOrbit.y, -muE) : vec3(1);
      float through = 1.0, dist = 65000.0, mean = 0.0, weight = 0.0, phase = 0.75*hg(cosSun, 0.72) + 0.25*hg(cosSun, -0.25), dither = blue(gl_FragCoord.xy);
      float air = 1.0 - uClear.x*smoothstep(0.0, 900.0, -ht);                  // some of the air in front of the ground is taken out, but none near the limb
      ${MARCH[kind]}
      if (weight > 0.0){                                                     // put the air back in front of the clouds
        float x = mean/weight, a = altitude(x), mu = x/(RG + a); vec3 limb = outward(max(ht, 0.0), 0.0), T, end;
        if (muE >= 0.0){ end = outward(uOrbit.y, muE); T = end/max(outward(a, mu), 1e-4); }
        else { T = x < 0.0 ? outward(a, -mu)/eyeOut : limb*limb/max(outward(a, mu)*eyeOut, 1e-4); end = hit ? outward(0.0, reach(0.0)/RG)/eyeOut : limb*limb/eyeOut; }
        col = weight*air*mix(above, total, saturate((gate - T)/max(gate - end, 1e-4))) + pow(T, vec3(air))*lit; if (weight > 0.4) dist = x + tc;
      }
      if (through > 0.0 && hit){
        float x = -reach(0.0); vec3 p = uEye + rd*(x + tc); if (dist > 6e4) dist = x + tc;
        col += through*(air*total + pow(outward(0.0, -x/RG)/eyeOut, vec3(air))*ground(p, rd, dot(p, uSun)/RG, log2(max((x + tc)*uPixel, 0.01))));
      } else if (through > 0.0){
        if (muE < 0.0 && ht < TOP && !inAir && dist > 6e4) dist = tc;
        col += through*space(rd, total, eyeOut, muE, tc, cosAz);
      }
      col = max(SPECTRAL*col, 0.0)*uExposure;
      col *= min(1.0, uBrightest/max(max3(col), 1e-6)); float wide = muE < 0.0 ? tc*uPixel : 0.0; if (wide > 2.0 && abs(ht) < 4.0*wide) col += sunsets(rd, tc, wide);
      ${kind === 'orbit' ? `if (uAurora > 0.0 && dist < 6e4)
        col += vec3(0.17, 1.0, 0.36)*uAurora*textureLod(uSheen, capUV(normalize(uEye + rd*dist)), 0.0).r*(0.7*weight + 0.05*through)/(PI + PI*sq(dist/7000.0));` : ''}
      o = vec4(col, min(dist*0.1, 6e4));                                     // distances for the anti-aliasing are in units of 10 km
    }`);
  const charts = { moving: [columns('moving'), shade('moving')], fixed: [columns('fixed'), shade('fixed')] }, views = { orbit: view('orbit'), landing: view('landing') };

  // ── the lens ───────────────────────────────────────────────────────────────
  // In the fall, motion blur for the shutter of a film camera: every pixel is smeared along the way it moved since the shutter opened.
  const lens = E.shader('planet.lens', `
    #include <common>
    #include <camera>
    #include <sampling>
    #include <blue>
    in vec2 uv; out vec4 o; uniform sampler2D uSharp, uLanding; uniform mat4 uOpened; uniform vec2 uSize, uSunUV; uniform float uShare, uShutter; uniform vec4 uGlare;
    vec3 glare(vec2 v){                                                      // light bent round the seven blades of the aperture: two opposite spikes for every edge
      float r = length(v), s = 0.0;
      for (int i = 0; i < 7; i++){
        float a = PI*(float(i) + 0.31)/7.0, along = dot(v, vec2(cos(a), sin(a))), off = abs(v.x*sin(a) - v.y*cos(a));
        s += (0.45 + 0.55*hash1(uint(i*2) + uint(along > 0.0)))*exp(-off/(0.0011 + 0.012*r))/(1.0 + sq(r/0.035));
      }
      return vec3(0.030/(1.0 + sq(r/0.012)) + 0.0045/(1.0 + sq(r/0.09))) + s*vec3(0.075, 0.066, 0.056);
    }
    vec4 seen(vec2 at){                                                      // on the way down, the view from orbit turns into the view of the landing
      vec4 a = textureLod(uSharp, at, 0.0), b; if (uShare <= 0.0) return a;
      b = textureLod(uLanding, at, 0.0); return vec4(mix(a.rgb, b.rgb, uShare), min(a.a, b.a));
    }
    vec2 way(vec2 at, float far){                                            // that something at this distance has come while the shutter was open
      vec3 rd = cameraRay(at); vec4 was = far > 6e4 ? uOpened*vec4(rd, 0) : uOpened*vec4(uEye + rd*far, 1); return clamp(was.xy/was.w*0.5 + 0.5 - at, -0.1, 0.1);
    }
    void main(){
      vec4 c = uShutter > 0.0 ? seen(uv) : texCR(uSharp, uv, uSize);
      if (uShutter > 0.0){                                                   // smear along the way of the nearest thing that may have swept past (McGuire et al. 2012)
        float front = c.a, j = blue(gl_FragCoord.xy); vec2 near = way(uv, 0.2);
        for (int i = 1; i < 5; i++) front = min(front, seen(uv + near*float(i)/4.0).a);
        vec2 v = way(uv, front); float whole = max(length(v), 1e-6), own = length(way(uv, c.a)); vec3 sum = vec3(0);
        for (int i = 0; i < 16; i++){
          float k = (float(i) + j)/16.0; vec2 at = uv + v*k; vec4 s = seen(at);
          sum += k*whole <= 1e-5 + (s.a < 1.05*c.a ? length(way(at, s.a)) : own) ? s.rgb : c.rgb;                        // it came past us, or we moved off it
        }
        c.rgb = sum/16.0;
      }
      if (uGlare.w > 0.0) c.rgb += uGlare.rgb*glare((uv - uSunUV)*vec2(uSize.x/uSize.y, 1.0))*uGlare.w;
      o = vec4(c.rgb, 1);
    }`);
  // Inside the cloud: slices of it hang across our path, come towards us and fly past the lens. What light there is seeps in from above. So every rag is
  // bright on top and dark below, the gaps between them are darkest, and it dims from the crown down to the base, where the next act begins.
  const INSIDE = 22.5;                                                     // the moment we are in it
  const inside = E.shader('planet.inside', `
    #include <common>
    #include <camera>
    #include <lightning>
    in vec2 uv; out vec4 o; uniform highp sampler3D uNoise; uniform sampler2D uSharp; uniform vec3 uUp;
    uniform float uThick, uWay, uDeep;                                       // extinction per 10 km while we go in, metres behind us, how deep we are
    void main(){
      const float SLICES = 14.0, APART = 70.0; vec3 rd = cameraRay(uv), to = cameraRay(vec2(0.353, 0.300)), L = vec3(0); // to: where we fly, as in the next act
      vec3 day = exp(mix(log(vec3(0.28, 0.28, 0.285)), log(vec3(${E.MIST})), uDeep));       // the grey of the wall we hit, darker the deeper we are
      vec3 dim = day*mix(mix(0.75, 0.20, uDeep), 1.20, smoothstep(-0.55, 0.40, dot(rd, uUp)));                           // seen through a gap: brighter upwards
      float z = dot(rd, uCamZ), left = 1.0, drops = 0.0; vec2 bolt = stroke(uv); vec3 glow = vec3(0); bool struck = uBolt.y == 0.0;
      for (float k = 1.0 - fract(uWay*dot(to, uCamZ)/APART); k < SLICES && left > 0.01; k++){
        float s = k*APART/z, behind = k*APART - uBolt.z; vec3 p = rd*s + to*uWay, q = p - 0.6*dot(p, to)*to;          // q: fine wisps, drawn out along our way
        if (behind > 0.0 && !struck){ struck = true; L += left*channel(bolt); }
        if (uBolt.y > 0.0) glow = lightOf(bolt, behind);
        vec2 a = textureLod(uNoise, p/1500.0, 0.0).xy, b = textureLod(uNoise, (p + 55.0*uUp)/1500.0, 0.0).xy;
        float fine = 0.8*textureLod(uNoise, q/420.0, 0.0).y + 0.2*textureLod(uNoise, q/131.0, 0.0).y - 0.467;
        float n = 0.62*a.x + 0.38*a.y, lit = saturate(0.45 + 3.6*(n - 0.62*b.x - 0.38*b.y) + 2.0*fine);
        float c = (1.0 - exp(-2.2*smoothstep(0.48, 0.60, n + 0.4*fine)))*smoothstep(0.0, 1.6, k)*smoothstep(SLICES, 0.6*SLICES, k);
        L += left*c*mix(dim, day*mix(mix(0.62, 0.15, uDeep), mix(1.25, 2.0, uDeep), lit), exp(-s/900.0));
        L += left*c*glow*(0.35 + 1.1*lit)*(behind < 0.0 ? 1.0 - 0.75*c : 1.0); left *= 1.0 - c;                      // thick rags before the lightning stay dark
      }
      L += left*(dim + glow);
      vec3 e = normalize(uCamX - dot(uCamX, to)*to); vec2 v = vec2(dot(rd, e), dot(rd, cross(e, to)))/dot(rd, to); float r = max(length(v), 1e-3); v /= r;
      for (int i = 0; i < 2; i++){                                           // rain that streaks past, more of it the deeper we are
        vec2 g = vec2((atan(v.y, v.x)/TAU + 0.5)*(70.0 + 60.0*float(i)), (1.0/r + 0.015*uWay)*(1.4 + float(i))); vec3 h = hash3(ivec3(ivec2(floor(g)), i));
        g = fract(g) - vec2(0.2 + 0.6*h.x, 0.5); if (h.z < 0.12*uDeep) drops += h.y*exp(-sq(g.x/0.09))*smoothstep(0.25, 0.0, abs(g.y))*smoothstep(0.05, 0.9, r);
      }
      float far = min(textureLod(uSharp, uv, 0.0).a, 3.0);                   // what is far away goes first, the sky together with the farthest clouds
      o = vec4(L + 0.5*day*drops, 1.0 - exp(-uThick*far));
    }`);

  // ── aurora ─────────────────────────────────────────────────────────────────
  // Curtains hang from 95 km along the auroral oval, folded by shear in the electron beam. Each is a bundle of thin sheets, so that folds seen edge-on stay soft.
  const POLE = at(64, -99), CURTAINS = 4, SHEETS = tier(3, 3, 5, 5), FOLDS = tier(1024, 1024, 2048, 4096), THREADS = tier(4096, 4096, 8192, 8192);
  const weave = E.shader('planet.weave', `
    #include <noise>
    in vec2 uv; layout(location=0) out vec4 line; layout(location=1) out vec4 light; uniform vec3 uPole, uSun, uSeam; uniform float uTime, uSpan;
    mat2x3 curtain(float lon, float k){                                      // offsets across and along the oval, height of the lower edge; rays, brightness
      float t = uTime*0.22, a = 0.0, b = 0.0, f = 3.0, g = 0.026, u = lon*745.0 + 1300.0, lobe = k*9.0;
      for (int i = 0; i < 6; i++){
        float p = lon*f + t*(0.6 + 0.35*float(i)) + k*(2.1 + float(i)*1.7), m = 0.55 + 0.45*sin(lon*2.3*float(i + 1) + k*5.0 + t*0.31);
        a += g*m*sin(p); b += g*m*2.6*cos(p*1.03 + 0.7); f *= 2.35; g *= 0.42;
      }
      float v = (lon + 0.9*b)*0.2865 + 0.5;                                  // by longitude, so that folds do not squeeze a fade into an edge
      float rays = vnoise(vec2(u*0.9, uTime*0.7 + lobe))*0.40 + vnoise(vec2(u*2.7 + 5.0, uTime*1.1 + lobe))*0.30 + vnoise(vec2(u*0.17, uTime*0.25 + lobe))*0.8;
      float alive = smoothstep(0.22, 0.85, 0.7*vnoise(vec2(v*17.0 + uTime*0.10, lobe + uTime*0.05)) + 0.45*vnoise(vec2(v*70.0 - uTime*0.2, lobe)));
      return mat2x3(a, b, 98.0 + 9.0*vnoise(vec2(u*0.11, lobe + uTime*0.2)), rays, alive*(k > 2.5 ? 0.4 : 1.0), 0);
    }
    void main(){                                                             // a row for each curtain
      float k = floor(gl_FragCoord.y), end = abs(uv.x - 0.5)*2.0, lon = (uv.x - 0.5)*uSpan; mat2x3 c = curtain(lon, k);
      if (uSpan > TAU){ float w = 0.5*smoothstep(0.9, 1.0, end); c = c*(1.0 - w) + curtain(lon - sign(lon)*TAU, k)*w; }      // a closed ribbon: its ends meet halfway
      else c[1].y *= 1.0 - smoothstep(0.94, 1.0, end);
      float colat = (17.3 + 1.3*k)*PI/180.0 + c[0].x, l = lon + c[0].y*0.9; vec3 e = normalize(cross(uSeam, uPole));
      line = vec4(cos(colat)*uPole + sin(colat)*(sin(l)*e - cos(l)*cross(uPole, e)), c[0].z);
      light = vec4(c[1].x, c[1].y*(1.0 - smoothstep(-0.27, -0.09, dot(line.xyz, uSun))), 0, 0);
    }`);
  const aurora = E.program('planet.aurora', `
    #include <common>
    uniform mat4 uVP; uniform highp sampler2D uLine, uLight; out vec3 at, side, along; flat out vec2 who;
    void main(){
      const int STRIDE = ${THREADS / FOLDS}; int fold = gl_VertexID/6, c = gl_VertexID % 6, sheet = fold/${FOLDS}, k = sheet/${SHEETS}; sheet %= ${SHEETS};
      ivec2 i = ivec2(min((fold % ${FOLDS} + (c == 1 || c == 2 || c == 4 ? 1 : 0))*STRIDE, ${THREADS} - 2), k);
      vec4 p = texelFetch(uLine, i, 0); float h = c == 2 || c == 4 || c == 5 ? 420.0 : 90.0, off = (float(sheet) - ${(SHEETS - 1) / 2}.0)*${(4 / SHEETS).toFixed(2)};
      side = normalize(cross(texelFetch(uLine, i + ivec2(1, 0), 0).xyz - p.xyz, p.xyz));
      along = vec3((float(i.x) + 0.5)/${THREADS}.0, h, p.w); at = p.xyz*(6360.0 + h) + side*0.7*off;
      who = vec2((float(k) + 0.5)/${CURTAINS}.0, exp(-0.5*off*off)*${(1.6 / SHEETS).toFixed(3)}); gl_Position = uVP*vec4(at*0.1, 1.0);
      float light = 0.0; for (int j = -1; j <= 1; j++) light += texelFetch(uLight, ivec2(clamp(i.x + j*STRIDE, 0, ${THREADS} - 1), k), 0).y;
      if (light == 0.0) gl_Position = vec4(2, 2, 2, 1);                      // nothing to see here
    }`, `
    #include <common>
    in vec3 at, side, along; flat in vec2 who; out vec4 o; uniform highp sampler2D uLight; uniform vec3 uEye; uniform float uExposure, uPixel;
    void main(){
      vec3 d = at - uEye; float l = length(d); d /= l; float tc = -dot(uEye, d), over = 1.0/(1.0 + sq(l/7000.0));
      if (tc > 0.0 && tc < l) over *= smoothstep(-1.0, 1.0, (sqrt(dot(uEye, uEye) - tc*tc) - 6366.0)/(tc*uPixel));                      // sinks behind the planet
      vec2 lit = textureLod(uLight, vec2(along.x, who.x), 0.0).xy; float rays = lit.x, h = along.y, foot = along.z;
      float green = smoothstep(foot - 9.0, foot + 7.0, h)*exp(-max(h - foot, 0.0)/(9.0 + 36.0*rays*rays))*(0.18 + rays);            // oxygen at 557.7 nm,
      float red = exp(-sq((h - 240.0)/80.0))*0.055*rays + 0.03*exp(-max(h - 110.0, 0.0)/90.0)*smoothstep(100.0, 130.0, h);          // at 630 nm higher up,
      float hem = exp(-sq((h - foot + 3.0)/3.5))*0.22*rays, edge = 1.0/max(abs(dot(d, side)), 0.14);                                // and nitrogen along the lower edge
      vec3 light = vec3(0.17, 1.0, 0.36)*green + vec3(1.0, 0.16, 0.30)*red + vec3(0.60, 0.22, 0.95)*hem;
      o = vec4(light*lit.y*edge*who.y*over*(1.0 - smoothstep(330.0, 420.0, h))*uExposure*2.1e-2, 0);
    }`);
  // What the curtains cast on the clouds below them, in a map round the pole: light from every fiftieth kilometre of every curtain.
  const sheen = E.shader('planet.sheen', `
    in vec2 uv; out vec4 o; uniform highp sampler2D uLine, uLight; uniform vec3 uPole; ${CAP}
    void main(){
      vec2 q = (uv - 0.5)*1.1; vec3 p = 6370.0*(q.x*capX() + q.y*cross(uPole, capX()) + sqrt(max(1.0 - dot(q, q), 0.0))*uPole); o = vec4(0);
      for (int k = 0; k < ${CURTAINS}; k++) for (int i = 0; i < 128; i++){
        ivec2 c = ivec2(i*${THREADS / 128} + ${THREADS / 256}, k); vec2 lit = texelFetch(uLight, c, 0).xy; if (lit.y <= 0.0) continue;
        vec3 d = 6485.0*texelFetch(uLine, c, 0).xyz - p; o.r += lit.y*(0.18 + lit.x)*max(dot(d, p)/6370.0, 0.0)*pow(dot(d, d), -1.5);
      }
      o.r *= 40.0*54.0;                                                      // km: height of a curtain, length of a step along it
    }`);

  // ── the flight ─────────────────────────────────────────────────────────────
  // The path is measured along the great circle that starts under the point opposite the Sun: on it the Sun always stands straight ahead.
  const SUN = at(-6, 0), OPPOSITE = V.mul(SUN, -1), AXIS = V.norm(V.cross(OPPOSITE, at(41, -100)));
  const TRACK = path([
    //  s    altitude  Sun over limb  across  look over limb  heading  roll   field  exposure
    [0,     59 * R,    -0.955,        0,      -0.955,         0,       -45,   3.183,  10],
    [0.85,  56 * R,    -1.00,         0,      -1.00,          0,       -45,   3.30,   10],       // from beyond 49 radii the bent light is seen all round
    [1.05,  53 * R,    -1.05,         0,      -1.06,          0,       -45,   3.48,   11],
    [1.45,  24 * R,    -0.62,         0,      -2.25,          0,       -45,   7.0,    500],
    [1.8,   10.5 * R,  -0.10,         0,      -4.4,           0,       -44,   13.6,   220],
    [2.2,   6.8 * R,   0.30,          0,      -4.6,           0,       -42,   17.5,   40],
    [3.4,   1.1 * R,   0.62,          0,      -1.4,           -1,      -33,   24,     34],
    [4.8,   620,       1.5,           0,      1.1,            -4,      -22,   24,     44],
    [6.5,   420,       4.4,           0,      -0.4,           -7,      -14,   28,     30],
    [8.5,   395,       9.4,           0.6,    -3.4,           -9,      -8,    36,     15],
    [10.5,  390,       14.6,          2.2,    -9,             -4,      -5,    42,     9.5],
    [12.1,  460,       20.96,         5.0,    -14,            6,       -2,    41,     6.8],
    [13.7,  700,       31.13,         8.0,    -18,            10,      0,     43,     4.6],
    [14.9,  880,       38.44,         9.6,    -23,            9.5,     1,     44.5,   3.95],      // so high because the bright arms of the storm flicker when
    [15.9,  900,       43.03,         10.7,   -28,            7.5,     1,     45,     4.0],      // they pass too fast (no more than three flashes a second)
    [17.3,  720,       46.06,         11.8,   -25,            2.5,     0,     45,     3.85],
    [18.05, 490,       44.4,          12.4,   -22.5,          -4,      0,     45,     4.2],
    [19.05, 190,       39.04,         13.3,   -25,            -22,     0,     48,     4.65],
    [19.95, 62,        34.18,         12.95,  -17,            -36,     0,     52,     4.0],
    [20.8,  20,        31.13,         12.68,  -9.5,           -40,     0,     52,     3.6],
    [21.55, 9.6,       29.95,         12.56,  -8,             -40,     0,     53,     3.5],
    [22.5,  6.4,       29.40,         12.50,  -6.5,           -40,     0,     55,     4.25],
    [24,    5.2,       29.19,         12.47,  -7,             -40,     0,     58,     4.5],
  ].map(([t, altitude, ...k]) => { const [field, exposure] = k.splice(-2); return [t, [altitude, field, exposure].map(Math.log).concat(k)]; }));
  const flight = t => {
    const [la, lf, le, clear, across, look, heading, roll] = TRACK(t), { sin, cos } = Math, alt = Math.exp(la);
    const limb = Math.asin(R / (R + alt)) / DEG;                           // the angle between the limb and straight down
    const c = across * DEG, e = (limb - 90 + look) * DEG, h = heading * DEG, foot = V.rot(OPPOSITE, AXIS, (limb + clear) * DEG);
    const up = V.norm(V.mad(V.mul(foot, cos(c)), AXIS, -sin(c))), right = V.norm(V.cross(V.cross(AXIS, foot), up));
    const ahead = V.mad(V.mul(V.cross(up, right), cos(h)), right, sin(h));
    const eye = V.mul(up, R + alt), fwd = V.mad(V.mul(ahead, cos(e)), up, sin(e));
    return {
      eye, target: V.mad(eye, fwd, 1000), up: V.rot(V.mad(V.mul(up, cos(e)), ahead, -sin(e)), fwd, roll * DEG), fov: Math.exp(lf), sun: SUN, exposure: Math.exp(le),
      white: mix3([1.04, 1, 0.98], [0.94, 1, 1.16], pulse(8, 14, 20, 22.2, t)),
    };
  };
  const LANDING = V.norm(flight(INSIDE).eye), LEFT = V.norm(V.cross(LANDING, V.sub(flight(INSIDE).eye, flight(21.3).eye)));
  const SITE = [...V.cross(LEFT, LANDING), ...LEFT, ...LANDING];
  const clock = t => -0.07 * Math.max(19.5 - t, 0) ** 1.3;                 // hours of weather: a time-lapse that comes to rest as we fall
  const tour = t => {                                                      // with the viewer's hand on the camera: dragging looks around, the wheel changes the lens
    const L = flight(t), { yaw, pitch, zoom } = E.input, fwd = V.norm(V.sub(L.target, L.eye)), side = V.norm(V.cross(fwd, L.up));
    return { ...L, target: V.mad(L.eye, V.rot(V.rot(fwd, L.up, -0.5 * yaw), side, -0.5 * pitch), 1000), fov: L.fov * Math.sqrt(zoom) };
  };

  // Explore: hold the globe and turn it. The wheel runs from 400 to 40,000 km up; near the ground we look towards the horizon, far out straight down.
  const STORMS = [[...at(26.6, -70.8), 1.2], [...at(15, 128), 0.7], [...at(-15, 70), 0.8], [...at(-13, -130), 0.75]];
  const HOME = { lat: 6 * DEG, lon: -54 * DEG, heading: 0, exposure: 0, dawn: Infinity, hit: at(16, -54) };    // hit: the point the viewer looks at
  const DAWN = 18;                                                         // seconds that a sunrise takes
  let globe = { ...HOME }, cyclones = STORMS;                              // a cyclone: direction from the planet's centre, size, and the size it is changing to
  const turn = (from, to, k) => from + (((to - from) % TAU + 3 * Math.PI) % TAU - Math.PI) * k;      // from one bearing to another, the short way round
  const sunrise = dt => {                                                  // on request: face east, come down, and let the Sun slider run from deep night
    const { sin, cos } = Math, { lat } = globe, z = lerp(120, 100, smooth(2, DAWN, globe.dawn)) * DEG, d = -6 * DEG;     // the Sun's angle from the zenith; its declination
    const hour = Math.acos(clamp((cos(z) - sin(lat) * sin(d)) / (cos(lat) * cos(d)), -1, 1)), k = 1 - Math.exp(-dt * 3 - 9 * smooth(1.5, 2.5, globe.dawn));
    const sun = turn(scene.c.sun * DEG, globe.lon + hour, k) / DEG; scene.c.sun = sun - 360 * Math.round(sun / 360);
    globe.heading = turn(globe.heading, Math.atan2(cos(d) * sin(hour), (sin(d) - sin(lat) * cos(z)) / cos(lat)), k); E.input.tzoom = lerp(E.input.tzoom, 0.25, k);
  };
  const explore = dt => {
    const I = E.input, { sin, cos } = Math; globe.dawn += dt; if (globe.dawn < DAWN) sunrise(dt);
    const alt = 400 * 100 ** (Math.log(I.zoom) / Math.log(16) + 0.5), far = smooth(6, 10.2, Math.log(alt)), grip = clamp(alt / 6000, 0.1, 1);
    const tilt = 0.9 * (1 - far) * Math.asin(R / (R + alt)), h = turn(globe.heading, 0, smooth(6.9, 8.6, Math.log(alt)));               // from far out north is up
    globe.lat = clamp(globe.lat + (I.pitch * cos(h) - I.yaw * sin(h)) * grip, -1.4, 1.4);
    globe.lon += (I.yaw * cos(h) + I.pitch * sin(h)) * grip / Math.max(cos(globe.lat), 0.3) + dt * 0.006; I.yaw = I.pitch = 0;
    const up = at(globe.lat / DEG, globe.lon / DEG), north = V.norm(V.mad([0, 1, 0], up, -up[1])), ahead = V.mad(V.mul(north, cos(h)), V.cross(north, up), sin(h));
    const eye = V.mul(up, R + alt), fwd = V.mad(V.mul(ahead, sin(tilt)), up, -cos(tilt)), sun = V.rot(SUN, [0, 1, 0], scene.c.sun * DEG);
    // The eye adapts within a second to the light on the ground it looks at; from far out, to the brightest ground in view.
    const q = V.dot(eye, fwd), hit = V.norm(V.mad(eye, fwd, -q - Math.sqrt(Math.max(q * q - V.dot(eye, eye) + R * R, 0))));
    const highest = cos(Math.max(Math.acos(V.dot(up, sun)) - Math.acos(R / (R + alt)), 0));
    const wanted = Math.log(5) + Math.log(12) * (1 - smooth(-0.2, 0.45, lerp(V.dot(hit, sun), highest, far)));
    globe.exposure = globe.exposure ? lerp(wanted, globe.exposure, Math.exp(-dt * 2)) : wanted; globe.hit = hit;
    cyclones = cyclones.map(([x, y, z, size, full = size]) => [x, y, z, lerp(full, size, Math.exp(-dt)), full]).filter(c => c[3] > 0.015);
    const fov = lerp(42, 24, smooth(9, 10.6, Math.log(alt)));              // a longer lens from far away, so that the whole disc still fills the frame
    return { eye, target: V.mad(eye, fwd, 1000), up: V.mad(V.mul(ahead, cos(tilt)), up, sin(tilt)), fov, sun, exposure: Math.exp(globe.exposure), white: [0.94, 1, 1.14] };
  };
  const hurricane = () => {                                                // where the viewer looks; but within 8° of the equator the planet's rotation cannot wind one up
    const [x, y, z] = globe.hit, lat = clamp(Math.abs(Math.asin(y)) / DEG, 8, 40) * (y < 0 ? -1 : 1), here = at(lat, Math.atan2(-z, x) / DEG);
    cyclones = cyclones.map(([a, b, c, size, full = size]) => [a, b, c, size, V.dist([a, b, c], here) < 0.25 ? 0 : full]);       // its neighbours die away
    cyclones.push([...here, 0.02, 1]);
  };

  // ── a frame ────────────────────────────────────────────────────────────────
  let surface, coast, basinMap, noise, stormMap, heapMap, heapGlow, moving, fixed, auroras, now;                   // now: the view being drawn
  const steady = { orbit: E.taa(), landing: E.taa() }, UNIT = 10;             // temporal anti-aliasing, for either view; it works in units of 10 km
  const HANDOVER = [190, 120];                                             // km: between these the finished view from orbit dissolves into that of the landing
  const GROUNDED = [60, 30];                                               // km: and between these the chart fixed to the ground takes over
  const SCALE = { orbit: tier(0.5, 0.56, 1, 1), landing: tier(0.4, 0.45, 0.7, 0.8) };      // of the resolution; in the fall motion blurs the picture anyway
  const lensOf = L => ({ eye: V.mul(L.eye, 1 / UNIT), target: V.mul(L.target, 1 / UNIT), up: L.up, fov: L.fov, far: 1e4 });
  const cloudMaps = (w, h) => ({ columns: E.target({ w, h, fmt: 'rgba16f' }), shade: E.target({ w: w >> 1, h: h >> 1, fmt: ['rgba16f', 'r16f'] }) });
  const inverse3 = (a, b, c) => {                                          // columns in, column-major out
    const rows = [V.cross(b, c), V.cross(c, a), V.cross(a, b)], d = 1 / V.dot(a, rows[0]); return [0, 1, 2].flatMap(i => rows.map(r => r[i] * d));
  };
  // The moving chart: the smallest rectangle of the camera's image plane that holds everything it can see of the unrolled planet.
  const chartFor = (cam, eye) => {
    const r0 = V.len(eye), up = V.mul(eye, 1 / r0), drop = r0 - RM, top = R + SHELL;
    const { uCamX: KX, uCamY: KY, uCamZ: Z } = cam.u, X = V.mul(KX, 1 / V.dot(KX, KX)), Y = V.mul(KY, 1 / V.dot(KY, KY));
    let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
    const put = p => {
      const n = V.norm(p), f = V.mad(V.mul(V.mad(n, up, -V.dot(n, up)), RM), up, -drop), z = V.dot(f, Z); if (z <= 1e-3) return;
      const x = V.dot(f, X) / z, y = V.dot(f, Y) / z; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    };
    for (let j = 0; j <= 12; j++) for (let i = 0; i <= 24; i++) {          // where rays across the frame enter the cloud layer, and where they reach the ground
      const d = V.norm(V.mad(V.mad(Z, KX, (i / 12 - 1) * 1.03), KY, (j / 6 - 1) * 1.03)), q = V.dot(eye, d), c = r0 * r0 - q * q; if (q >= 0) continue;
      for (const r of [top, R]) if (c < r * r) put(V.mad(eye, d, -q - Math.sqrt(r * r - c)));
    }
    const near = Math.acos(R / r0), far = near + Math.acos(R / top), e = V.norm(V.cross(Math.abs(up[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], up)), n = V.cross(up, e);
    for (let k = 0; k < 240 && far < 1.55; k++) {                          // clouds showing over the horizon
      const a = k / 240 * TAU, h = V.mad(V.mul(e, Math.cos(a)), n, Math.sin(a)), out = l => V.mad(V.mul(up, Math.cos(l)), h, Math.sin(l));
      const d = V.sub(V.mul(out(near), R), eye), z = V.dot(d, Z);
      if (z > 0 && Math.abs(V.dot(d, X) / z) < 1.05 && Math.abs(V.dot(d, Y) / z) < 1.05) put(out(far));
    }
    if (x1 < x0) x0 = y0 = -1, x1 = y1 = 1;
    const mx = (x1 - x0) * 0.02, my = (y1 - y0) * 0.02, a = V.mul(KX, x1 - x0 + 2 * mx), b = V.mul(KY, y1 - y0 + 2 * my), c = V.mad(V.mad(Z, KX, x0 - mx), KY, y0 - my);
    return { uUp: up, uDrop: drop, uFromChart: [...a, ...b, ...c], uToChart: inverse3(a, b, c), scale: V.len(b) };
  };
  // The state of the weather, as the cloud shaders want it.
  const weather = (L, { cover = 1, when = [0, 0, 0], frame = 0 } = {}) => {
    const [here, next = here] = skies, r0 = V.len(L.eye), edge = r0 * Math.cos(Math.acos(R / r0) + 0.2);
    const storms = cyclones.filter(c => V.dot(c, L.eye) > edge).slice(-6);        // only those above the horizon
    return {
      uEye: L.eye, uSun: L.sun, uSite: SITE, uCover: cover, uWhen: when, uFrame: frame,
      uStorms: Array.from({ length: 6 }, (_, i) => (storms[i] || [0, 1, 0, 1]).slice(0, 4)).flat(), uStormCount: storms.length,
      uWeather: here.map, uWeatherNext: next.map, uWind: here.wind, uWindNext: next.wind, uCyclone: stormMap,
      uDrift: (when[0] > 0 ? next : here).wind,                             // the way from one map to the next is kept with the later one
      uNoise: noise, uHeaps: heapMap, uHeapLight: heapGlow, uLand: surface, uCoast: coast, uBasins: basinMap, uBlue: E.blueNoise,
    };
  };
  const chartClouds = (kind, maps, u, { scale = 2, jitter = [0, 0] } = {}) => {              // work out the columns, then their shade
    const { w, h } = maps.columns, [columns, shade] = charts[kind], v = { ...u, uTexel: scale / h, uJitter: [jitter[0] / w, jitter[1] / h], uColumns: maps.columns };
    E.pass(columns, v, maps.columns); E.pass(shade, v, maps.shade);
  };
  // What both views need to know about a moment: the light, the weather, and the clouds in their charts. low: how far we have changed over to the fixed one.
  const prepare = (L, cam, options = {}) => {
    const { low = 0, jitter, night = 0, clear = [0, 0], time = 0, brightest = 3000, amber = 0, aurora = 0, pole = POLE, sheen = auroras[0].sheen, ...state } = options;
    const r0 = V.len(L.eye), chart = low < 1 ? chartFor(cam, L.eye) : {};
    const u = { ...weather(L, state), ...air, ...chart, uGlow: glowMap, uDome: domeMap, uOrbit: [r0, r0 - R, V.dot(L.eye, L.sun) / r0, density] };
    E.pass(sky, u, skyMap); if (low < 1) chartClouds('moving', moving, u, { scale: chart.scale, jitter });
    return {
      ...u, uSkyTotal: skyMap.tex[0], uSkyAbove: skyMap.tex[1], uColumns: moving.columns, uShade: moving.shade.tex[0], uVeil: moving.shade.tex[1],
      uFixedColumns: fixed.columns, uFixedShade: fixed.shade.tex[0], uLow: low, uExposure: V.mul(L.white, L.exposure), uBrightest: brightest, uAmber: amber,
      uTime: time, uNight: night, uClear: clear, uAurora: aurora, uPole: pole, uSheen: sheen,
    };
  };
  const picture = (kind, cam, target, u) => E.pass(views[kind], { ...cam.u, ...u, uPixel: 2 * Math.tan(cam.fov / 2) / target.h }, target);
  // The dark part of the auroral ovals, where they stand in front of us and above the horizon: first how they hang and what they light up, later the curtains.
  const weaveAuroras = (L, cam, time, free) => {
    const r0 = V.len(L.eye), low = r0 * Math.cos(Math.acos(R / r0) + 0.36); if (r0 < R + 300) return [];
    return auroras.filter(({ pole, threads, sheen: map }) => {
      const e = V.norm(V.cross([0, 1, 0], pole)), n = V.cross(pole, e), around = a => V.mad(V.mad(V.mul(pole, 0.947), e, 0.32 * Math.sin(a)), n, 0.32 * Math.cos(a));
      const seen = Array.from({ length: 24 }, (_, i) => around(i / 24 * TAU))
        .some(p => V.dot(p, L.sun) < -0.08 && V.dot(p, L.eye) > low && V.dot(V.sub(V.mul(p, 6600), L.eye), cam.fwd) > 0);
      if (!seen) return false;
      const oval = free ? { uSpan: TAU * THREADS / (THREADS - 2), uSeam: L.sun } : { uSpan: 200 * DEG, uSeam: [0, 1, 0] };
      E.pass(weave, { uPole: pole, uSun: L.sun, uTime: time, ...oval }, threads);
      E.pass(sheen, { uPole: pole, uLine: threads.tex[0], uLight: threads.tex[1] }, map); return true;
    });
  };
  const drawAuroras = (list, L, cam, target, strength) => {
    for (const { threads } of list) {
      const u = { uVP: cam.vp, uEye: L.eye, uPixel: 2 * Math.tan(cam.fov / 2) / target.h, uLine: threads.tex[0], uLight: threads.tex[1], uExposure: strength };
      E.points(aurora, u, CURTAINS * SHEETS * FOLDS * 6, target, { mode: 'triangles', blend: 'add' });
    }
  };
  // How much of the Sun clears the limb, and what colour the air has left it: this is the light that flares in the lens.
  const flare = (L, cam, thick) => {
    const r0 = V.len(L.eye), toSun = V.dot(L.eye, L.sun), graze = Math.sqrt(Math.max(r0 * r0 - toSun * toSun, 0)) - R;
    const ahead = V.dot(L.sun, cam.fwd), half = Math.tan(cam.fov / 2);
    const clear = toSun > 0 ? 1 : smooth(-1, 1, (Math.acos(-toSun / r0) - Math.asin(R / r0)) / 0.00465), dimmed = toSun < 0 && r0 > R + 100 && graze < 100;
    return {
      strength: ahead > 0 && r0 > R + SHELL ? clear * L.exposure * 0.35 : 0,
      tint: dimmed ? opticalDepth(R + Math.max(graze, 0.5), 0).map(x => Math.exp(-2 * x * thick)) : [1, 1, 1],
      uSunUV: [0.5 + 0.5 * V.dot(L.sun, cam.right) / ahead / (half * cam.aspect), 0.5 + 0.5 * V.dot(L.sun, cam.up) / ahead / half],
    };
  };
  const fog = (out, L, { t, W, H }, uSharp) => {                           // over the picture uSharp while we go in; then there is nothing else to see
    const k = t - INSIDE + 0.1, into = 3 * k + 0.9;
    // It closes within 0.2 s: any faster, and the bright edge of the cloud would go out like one more flash.
    const way = { ...E.inCloud(k), uUp: V.norm(L.eye), uThick: t < INSIDE ? 40 * into ** 4 + 1000 * into ** 10 : 1e6, uDeep: smooth(0.15, 1.35, k) };
    E.pass(inside, { ...E.camera(lensOf(L), W, H).u, uNoise: noise, uSharp, ...way }, out, { blend: 'alpha' });
  };
  // The ring of light is handed over under the tone curve of the act before; the switch to our own hides in the flash of the Sun's return.
  const grade = ({ t, free }) => ({
    ...!free && t < 1.96 ? { tone: 0, contrast: 0.95, sat: 1.05, bloom: lerp(0.55, 0.12, smooth(0, 1.9, t)) }
      : { tone: 1, contrast: 1.34, sat: 0.9, bloom: free ? 0.06 : lerp(0.12, 0.06, smooth(2, 4, t)) },
    vignette: free ? 0.28 : 0.28 * (1 - smooth(INSIDE - 0.3, INSIDE, t)),   // the light in a cloud comes from everywhere
  });

  // ── checks ─────────────────────────────────────────────────────────────────
  const probe = E.shader('planet.probe', `${AIR} out vec4 o; uniform vec2 uAt; void main(){ o = vec4(outward(uAt.x, uAt.y), 1); }`);
  const SUNLIGHT = [1.108, 0.977, 0.913];                                  // of a 5778 K star, in linear sRGB: white in our pictures
  const measure = (w, h, draw) => { const t = E.target({ w, h, fmt: 'rgba32f', filter: 'nearest' }); draw(t); const d = E.read(t); t.free(); return d; };
  const letThrough = (h, mu) => measure(1, 1, t => E.pass(probe, { ...air, uOrbit: [0, 0, 0, 1], uAt: [h, mu] }, t));
  const cloudless = (L, w, h, thick = 1, but = {}) => {                    // the picture as the viewer gets it, but for the clouds
    const view = { exposure: 1, white: [1, 1, 1], sun: SUN, ...L }, was = density; tabulateAir(thick);
    const cam = E.camera(lensOf(view), w, h), d = measure(w, h, t => picture('orbit', cam, t, { ...prepare(view, cam, { cover: 0 }), ...but })); tabulateAir(was); return d;
  };
  // The fastest wave on two layers that turn at ±w: for spherical harmonics of l = m the two-layer equations are a 2 × 2 matrix (after Phillips 1954).
  const fastest = w => {
    let best = { growth: 0 };
    for (let m = 1; m <= M; m++) {
      const k2 = m * (m + 1), a = -0.5 / (k2 + EXTERNAL), b = -0.5 / (k2 + LD2), q = (2 + LD2) * w, up = SPIN + q, low = SPIN - q;      // q: potential vorticity of the shear
      const A = w + up * (a + b), B = up * (a - b), C = low * (a - b), D = low * (a + b) - w, d = (A - D) ** 2 / 4 + B * C, growth = d < 0 ? m * Math.sqrt(-d) : 0;
      if (growth > best.growth) best = { m, growth, start: [q, -q, (D - A) / 2 / B, Math.sqrt(-d) / B] };       // and what the lower layer has to be for 1 in the upper one
    }
    return best;
  };
  // Air at rest that is only heated at the equator, cooled at the poles and held back by the ground: the wind aloft after so many days, in m/s. Nothing leaves
  // its latitude, so each of the three harmonics of the heating has two linear equations of its own, for half the difference and half the sum of the layers.
  const JET = { row: Math.round(0.75 * NY - 0.5), days: 10 }, jet = (n = 4000) => {
    const s = Math.sin(((JET.row + 0.5) / NY - 0.5) * Math.PI), dt = JET.days / n; let slope = 0;
    for (const [k2, goal, rise] of [[2, -4 / 35, 1], [12, -2 / 45, 7.5 * s * s - 1.5], [30, 8 / 315, (315 * s ** 4 - 210 * s * s + 15) / 8]]) {
      const rate = (d, m) => [(LD2 * (1.55 * goal - d) / 10 + k2 * (m - d) / 6) / (k2 + LD2), k2 * (d - m) / 6 / (k2 + EXTERNAL)]; let d = 0, m = 0;
      for (let i = 0; i < n; i++) { const [a, b] = rate(d, m), [c, e] = rate(d + a * dt / 2, m + b * dt / 2); d += c * dt; m += e * dt; }
      slope += rise * (d + m);
    }
    return -Math.sqrt(1 - s * s) * slope * R / 86.4;
  };
  const turning = E.shader('planet.turning', `${GRID}
    out vec4 o; uniform vec3 uTurn;
    void main(){ vec3 p = node(ivec2(gl_FragCoord.xy)), v = cross(uTurn, p), e = toward(p, vec2(1, 0)); o = vec4(dot(v, e), dot(v, cross(p, e)), 0, 0); }`);
  const travel = E.shader('planet.travel', `${TRAJECTORY}
    void main(){ vec3 p = dirOf(vec2(TAU*uv.x, 1.3*(uv.y*2.0 - 1.0))); for (int i = 0; i < 72; i++) p = before(p, float(i), airAt(p, float(i))); o = vec4(p, 1); }`);
  // Sunlight bent into the middle of the shadow, d planet radii behind the planet, by direct integration in double precision: linear sRGB.
  const shadowLight = (d, steps = 600) => {
    const sum = [0, 0, 0];
    for (let i = 0; i < steps; i++) {
      const h = LOW_AIR * (i + 0.5) / steps, a = (Math.asin((R + h) / R / d) - 0.0204 * Math.exp(-h / 7.5)) / 0.00465; if (Math.abs(a) >= 1) continue;
      opticalDepth(R + h, 0, 128).forEach((x, k) => { sum[k] += Math.exp(-2 * x) * (1 - a * a) ** [0.2, 0.25, 0.32][k]; });
    }
    return [[0.263, 0.963, -0.226], [-0.034, 1.029, 0.005], [-0.017, 0.059, 0.958]].map(row => Math.max(V.dot(row, sum), 0));
  };
  const tests = [
    { name: 'Optical depth of clear air, straight up, 550 nm', expect: 0.0972, tol: 0.01,
      source: 'Bucholtz 1995: Rayleigh optical depth 0.0972 at sea level. Read from the table the shaders use, less its haze (0.0053) and ozone (0.0282)',
      run: async () => -Math.log(letThrough(0, 1)[1]) - 4.44e-3 * 1.2 - 1.881e-3 * 15 },
    { name: 'Optical depth along the horizon, 550 nm', expect: opticalDepth(R, 0, 1e5)[1], tol: 0.01,
      source: 'Direct integration in double precision, 100,000 steps',
      run: async () => -Math.log(letThrough(0, 0)[1]) },
    { name: 'Dip of the horizon from 400 km', unit: '°', expect: Math.acos(R / (R + 400)) / DEG, abs: 0.05,
      source: 'Geometry: arccos(R/(R + h)). Counted in the picture with the air taken away',
      run: async () => {
        const w = 8, h = 1024, eye = V.mul(SUN, R + 400), d = cloudless({ eye, target: V.mad(eye, V.norm(V.cross(SUN, [0, 1, 0])), 1000), up: SUN, fov: 60 }, w, h, 0);
        let ground = 0; while (d[(ground * w + w / 2) * 4 + 1] > 1e-3) ground++;           // rows of sunlit ground from the bottom of the frame, before the black of space
        return Math.atan((1 - 2 * ground / h) * Math.tan(30 * DEG)) / DEG;
      } },
    { name: 'Colour of the zenith, Sun 60° up', expect: 0, abs: 0.02,
      source: 'Preetham, Shirley & Smits 1999, very clear air (turbidity 2): CIE x = 0.2514, y = 0.2559. Distance from it in the chromaticity diagram',
      run: async () => {
        const up = V.rot(SUN, V.norm(V.cross(SUN, [0, 1, 0])), 30 * DEG), eye = V.mul(up, R + 0.01);
        const d = cloudless({ eye, target: V.mad(eye, up, 1000), up: V.norm(V.cross(up, [0, 1, 0])), fov: 2 }, 2, 2);
        const rgb = SUNLIGHT.map((white, i) => white * d[i]);
        const [X, Y, Z] = [[0.4125, 0.3576, 0.1804], [0.2127, 0.7152, 0.0722], [0.0193, 0.1192, 0.9503]].map(row => V.dot(row, rgb));
        return Math.hypot(X / (X + Y + Z) - 0.2514, Y / (X + Y + Z) - 0.2559);
      } },
    { name: 'Speed of a planetary wave', unit: '°/day', expect: 12.195, tol: 0.02,
      source: 'Haurwitz 1940: a wave of n = 4 crests round the planet moves east at [n(3 + n)ω − 2Ω]/[(1 + n)(2 + n)]. Five days of the weather model, unforced',
      run: async () => {
        const phase = () => { step(0, 0, 0); const [re, im] = E.read(S, { x: 4, y: 5, w: 1, h: 1 }); return Math.atan2(im, re); };
        begin(0, 4, 0); const from = phase(); for (let i = 0; i < 120; i++) step(1 / 24, 0, 0); const by = (from - phase()) / 4 / DEG; rewind();
        return (by + 90 * Math.round((5 * 12.195 - by) / 90)) / 5;           // the pattern repeats every 90°
      } },
    { name: 'Growth of the fastest storm', unit: '/day', expect: fastest(0.27).growth, tol: 0.03,
      source: 'Two-layer theory (Phillips 1954) for layers turning at ±20 m/s, solved exactly on the sphere. Three days of the weather model with the settings of '
        + 'the film, without heating and friction',
      run: async () => {
        const { m, start } = fastest(0.27), size = () => { step(0, 0); const [, , re, im] = E.read(S, { x: m, y: m, w: 1, h: 1 }); return Math.log(Math.hypot(re, im)); };
        const run = days => { for (let i = 0; i < days / DT; i++) step(DT, 0); return size(); };
        begin(0, m, EXTERNAL, start); const from = run(1), by = run(3) - from; rewind(); return by / 3;
      } },
    { name: 'Wind aloft that ten days of heating make', unit: 'm/s', expect: jet(), tol: 0.02,
      source: 'Air at rest, warmed at the equator, cooled at the poles and held back by the ground: two linear equations for each of three harmonics, solved in double '
        + 'precision. The weather model at 45° north',
      run: async () => {
        E.begin(Q.w, { clear: true }); Q.swap(); step(0, 0); step(0, 0); for (let i = 0; i < JET.days / DT; i++) step(DT); step(0, 0);
        const [aloft] = E.read(W.r, { y: JET.row, w: 1, h: 1 }); rewind(); return aloft * R / 86.4;
      } },
    { name: 'Following the air back through three days', unit: 'km', expect: 0, abs: 10,
      source: 'Geometry: in a wind that turns like a solid body, 40 m/s at its equator and 2% more with every four hours further back, the air was 12,000 km away. '
        + 'Largest error of 128 places, with the steps that find the clouds',
      run: async () => {
        const axis = at(40, 20), turn = 0.543, back = p => V.rot(p, axis, -(3 + 0.02 / 4 * 72 ** 2 / 2 / 24) * turn);
        for (let i = 0; i < HISTORY; i++) {
          const t = E.layerTarget(history, i), ago = (newest - i + HISTORY) % HISTORY; E.pass(turning, { uTurn: V.mul(axis, turn * (1 + 0.02 * ago)) }, t); E.gl.deleteFramebuffer(t.f);
        }
        const d = measure(16, 8, t => E.pass(travel, { uHistory: history, uNewest: newest, uFace: FACES[0] }, t)); rewind();
        return Math.max(...Array.from({ length: 128 }, (_, i) => {
          const lon = TAU * ((i % 16) + 0.5) / 16, lat = 1.3 * (2 * ((i >> 4) + 0.5) / 8 - 1); return R * V.dist(back(at(lat / DEG, lon / DEG)), d.slice(i * 4, i * 4 + 3));
        }));
      } },
    { name: 'Colour of the light in the planet’s shadow', unit: 'green/red', expect: shadowLight(60)[1] / shadowLight(60)[0], tol: 0.05,
      source: 'Direct integration in double precision of the sunlight that the air bends to a point 60 planet radii behind the planet, where the film starts and where '
        + 'the Moon would be. Summed over the ring in the picture, less the light that is scattered there',
      run: async () => {
        const dark = E.target({ w: 1, h: 1 }), view = { eye: V.mul(SUN, -60 * R), target: [0, 0, 0], up: [0, 1, 0], fov: 2.4, exposure: 1e-3 };
        const d = cloudless(view, 256, 256, 1, { uSkyTotal: dark }); dark.free();
        let red = 0, green = 0; for (let i = 0; i < d.length; i += 4) { red += d[i]; green += d[i + 1]; } return green / red;
      } },
  ];

  const scene = {
    controls: [
      { id: 'sun', label: 'Sun', min: -180, max: 180, step: 1, value: 0, unit: '°' },
      { id: 'cloud', label: 'Cloud', min: 0, max: 2, step: 0.02, value: 1, unit: '×' },
      { id: 'air', label: 'Air', min: 0, max: 4, step: 0.05, value: 1, unit: '×' },
      { id: 'speed', label: 'Weather', min: 0, max: 60, step: 1, value: 20, unit: ' min/s' },
    ],
    actions: [{ id: 'dawn', label: 'Sunrise', run() { globe.dawn = 0; } }, { id: 'storm', label: 'Hurricane here', run: hurricane }],
    about: {
      title: 'A world', eq: 'Dq/Dt = heating − drag,   q = ∇²ψ + f ∓ (ψ₁ − ψ₂)/2L²',
      text: 'The winds are computed. Two layers of air on a turning sphere are warmed at the equator and cooled at the poles. They start with a weak jet in '
        + 'each hemisphere and some noise; in ten days the jets double in speed and shed highs, lows and fronts. The storm clouds along the fronts follow '
        + 'from those winds: every point of the map traces its air back three days, and air that has just cooled is cloud. Small clouds and tropical storms '
        + 'are mostly a recipe: noise, set by latitude and carried along by the winds. The hurricanes are added. Gases, haze and ozone make the limb blue '
        + 'and the last light red, and bend some of that red light into the planet’s shadow: a ring of sunsets. Rivers carve the land. A film camera would '
        + 'have to cheat twice, and so does this. Part of the blue haze is taken out, in front of the ground and out of the sunlight on its way down. And '
        + 'the aurora is shown thousands of times too bright: beside the Sun it would be lost.',
      refs: [
        'Phillips 1956, The general circulation of the atmosphere: a numerical experiment',
        'Pierrehumbert 1998, Lateral mixing as a source of subtropical water vapor',
        'Hillaire 2020, A scalable and production ready sky and atmosphere rendering technique',
        'Cox & Munk 1954, Measurement of the roughness of the sea surface from photographs of the Sun’s glitter',
        'Génevaux et al. 2013, Terrain generation using procedural models based on hydrology',
        'Barnes, Lehman & Mulla 2014, Priority-flood'],
    },
    post: { tone: 1, ca: 0, contrast: 1.34, sat: 0.9, bloom: 0.06 },
    *init() {
      const exact = { fmt: 'rgba32f', filter: 'nearest' }, disc = (lat, lon, radius) => [...at(lat, lon), radius * DEG];
      const CONTINENTS = [                                                 // before they are warped: latitude, longitude, radius
        disc(1, -30, 20), disc(34, -50, 13.5), disc(60, -62, 15), disc(-28, -78, 19), disc(-8, -92, 12),
        disc(44, 62, 30), disc(12, 104, 16), disc(-84, 0, 17), disc(-24, 132, 17)];
      noise = fill(E.tex({ w: NOISE, h: NOISE, d: NOISE, fmt: 'rgba8', filter: 'mip', wrap: 'repeat' }), noise3).mip();
      const site = { uSite: SITE, uContinents: CONTINENTS.flat() };
      const nodes = E.target({ w: REACHES, h: REACHES, ...exact }), valleys = E.target({ w: WIDE, h: WIDE, wrap: 'repeat' });
      surface = cubeMap(512, 'rg16f'); FACES.forEach((uFace, i) => E.pass(land, { ...site, uFace }, surface.faces[i])); surface.mip(); yield 0.1;
      const carve = function* (program, uniforms, around, last, out) {     // survey, rivers, valleys, and the map they make
        E.pass(program, uniforms, nodes); yield; const net = yield* rivers(nodes, around); yield; const each = data => ({ data, size: 4, divisor: 1 });
        const mesh = E.mesh({ attrs: [each(net.ends), each(net.reach)], count: 6, instances: net.count });
        mesh.draw(valley, {}, valleys, { clear: [9, 99, 99, 0], blend: 'min' }); mesh.free();
        E.pass(last, { ...uniforms, uValleys: valleys, uDelta: net.delta }, out); out.t.mip(); return out;
      };
      coast = yield* carve(survey, site, false, landscape, E.target({ w: WIDE, h: WIDE, filter: 'mip' })); yield 0.2;
      basinMap = yield* carve(surveyBasins, { uNoise: noise }, true, basins, E.target({ w: WIDE, h: WIDE, fmt: 'rgba8', filter: 'mip', wrap: 'repeat' }));
      nodes.free(); valleys.free(); yield 0.3;

      air = { uDepth: E.target({ w: 256, h: 64 }) }; E.pass(clear, {}, air.uDepth);
      skyMap = E.target({ w: SKY[0], h: SKY[1], fmt: ['rgba16f', 'rgba16f'] }); [glowMap, domeMap] = [0, 1].map(() => E.target({ w: 64, h: 32 }));
      tabulateAir(1); yield 0.45;

      const dots = E.tex({ w: BUBBLES.length / 4, h: 1, ...exact, data: BUBBLES }), axes = [0, 3, 6].map(i => V.dot(SITE.slice(i, i + 3), SUN));
      heapMap = fill(E.tex({ ...HEAP, fmt: 'r16f' }), heapShape, { uBubbles: dots, uNoise: noise }); dots.free();
      heapGlow = fill(E.tex({ ...HEAP, fmt: 'rg16f' }), heapLight, { uHeaps: heapMap, uSunward: axes });
      const threads = { w: THREADS, h: CURTAINS, fmt: ['rgba32f', 'rg16f'] };
      auroras = [POLE, V.mul(POLE, -1)].map(pole => ({ pole, threads: E.target(threads), sheen: E.target({ w: 64, h: 64, fmt: 'r16f' }) })); yield 0.6;

      legendre = E.tex({ w: M + 2, h: NY / 2, layers: M + 1, fmt: 'r32f', filter: 'nearest', data: legendreTable() });
      waves = E.tex({ w: NX, h: 1, ...exact, data: waveTable() });
      const grid = { w: NX, h: NY, wrap: 'repeat' }, vorticity = { ...grid, fmt: 'rg32f', filter: 'nearest' }, row = { w: M + 1, h: NY, ...exact };
      Q = E.pair(vorticity); start = E.target(vorticity); F = E.target(row); S = E.target({ ...row, h: M + 1 }); G = E.target({ ...row, fmt: ['rgba32f', 'rgba32f'] });
      W = E.pair({ ...grid, fmt: ['rgba32f', 'rg32f'] }); history = E.tex({ ...grid, layers: HISTORY });
      skies = [newSky()];
      stormMap = E.target({ w: 1536, h: 1536, fmt: 'rgba8', filter: 'mip' }); E.pass(cyclone, {}, stormMap); stormMap.t.mip(); yield 0.7;

      const size = tier(768, 768, 928, 1152); fixed = cloudMaps(size, size);
      begin(19); for (let i = 0; i < 120; i++) step(DT);                   // ten days from noise to weather: short enough that every GPU's rounding leads to the same
      E.copy(Q.r.t, start); rewind(); yield 0.9;
      scene.resize(64, 32); const tiny = E.target({ w: 64, h: 32 });       // a first small frame of each kind, so that the driver finishes its compiling now
      for (const t of [4, 22.5]) scene.frame(tiny, { t, dt: 0, W: 64, H: 32, frame: 0 }); tiny.free();
    },
    resize(w, h) {
      const k = tier(0.5, 0.6, 0.78, 1); moving?.columns.free(); moving?.shade.free(); moving = cloudMaps(Math.round(w * k), Math.round(h * k));
    },
    edited() { E.pass(clear, {}, air.uDepth); tabulateAir(density); },      // a shader was changed in the editor: the tables have to follow
    enter({ free }) { steady.orbit.reset(); steady.landing.reset(); globe = { ...HOME }; cyclones = STORMS; if (!free && movedOn) rewind(); },
    frame(out, s) {
      const { t, free } = s, c = free ? scene.c : { cloud: 1, air: 1 }, { hit = 0, arp = 0 } = s.m || {}, L = now = free ? explore(s.dt) : tour(t), alt = V.len(L.eye) - R;
      Object.assign(scene.post, grade(s));
      if (!free && t > INSIDE) return fog(out, L, s, E.blueNoise);
      if (free) live(s.dt * c.speed / 60); else { hours = clock(t); age = hours / 4; }
      if (density !== c.air) tabulateAir(c.air);

      const time = t + 20, cam = E.camera(lensOf(L), s.W, s.H);
      const glowing = L.exposure * smooth(8, 26, L.exposure) * Math.min(c.air, 1) * (1 + 0.15 * arp)        // no camera set for daylight shows an aurora,
        * (free ? 1 : smooth(2.8, 4.2, t));                                  // and first the returning Sun has the stage to itself
      const curtains = glowing > 0 ? weaveAuroras(L, cam, time, free) : [], over = auroras[V.dot(L.eye, POLE) > 0 ? 0 : 1];
      const near = free ? 0 : 1 - smooth(HANDOVER[1], HANDOVER[0], alt), kinds = ['orbit', 'landing'].filter(kind => (kind === 'orbit' ? 1 - near : near) > 0);
      for (const kind in steady) if (!kinds.includes(kind) && steady[kind].input) steady[kind].free();
      const amber = free ? 0 : 1 - smooth(-1.3, -0.2, t);                    // the ring arrives in the colour of the black hole's, and takes on its own
      const u = prepare(L, cam, {
        cover: c.cloud, when: [age, smooth(HOLD, 1, age), -0.4 * hours], time, frame: s.frame, jitter: steady[kinds[0]].jitter(),
        low: free ? 0 : 1 - smooth(GROUNDED[1], GROUNDED[0], alt), night: free ? 3e-3 : 0,
        clear: free ? Array(2).fill(0.6 / Math.max(c.air, 1)) : [0.55 * smooth(11, 15, t) - 0.1 * smooth(19.5, 21, t), 0.55 * pulse(11, 15, 19.5, 21, t)],
        sheen: over.sheen, pole: over.pole, aurora: curtains.includes(over) ? glowing * 2.1e-2 : 0,
        amber, brightest: free ? 3000 : lerp(2.2, 5, amber) * 1200 ** smooth(1.05, 1.95, t),       // at first no brighter than the tone curve can show as red
      });
      for (const kind of kinds) {
        const still = steady[kind], w = Math.round(s.W * SCALE[kind]), h = Math.round(s.H * SCALE[kind]); still.resize(w, h);
        const shaken = E.camera(lensOf(L), w, h, still.jitter()); picture(kind, shaken, still.input, u);
        if (kind === 'orbit') drawAuroras(curtains, L, shaken, still.input, glowing);
        still.resolve(null, shaken);
      }
      const first = steady[kinds[0]].history, sun = flare(L, cam, c.air), warm = free ? 1 : smooth(1.9, 3.4, t);
      const opened = !free && t > 18 && E.camera(lensOf(tour(t - 1 / 120)), s.W, s.H).vpClean;
      E.pass(lens, {
        ...cam.u, uJit: [0, 0], uSharp: first, uSize: [first.w, first.h], uLanding: steady[kinds.at(-1)].history, uShare: kinds[1] ? near : 0,
        uOpened: opened || cam.vpClean, uShutter: opened ? 1 : 0, uBlue: E.blueNoise, uFrame: s.frame,
        uSunUV: sun.uSunUV, uGlare: [...mix3([1, 0.64, 0.36], [1, 0.93, 0.88], warm).map((x, i) => x * sun.tint[i]), sun.strength * (1 + 0.3 * hit)],
      }, out);
      if (!free && t > INSIDE - 0.4) fog(out, L, s, first);
    },
    facts({ t, free }) {
      const r0 = V.len(now.eye), alt = r0 - R, up = 90 - Math.acos(clamp(V.dot(now.eye, now.sun) / r0, -1, 1)) / DEG;
      return [
        `altitude ${alt < 20 ? alt.toFixed(1) : Math.round(alt).toLocaleString('en-GB')} km`, `ground below: Sun ${Math.abs(up).toFixed(0)}° ${up < 0 ? 'down' : 'up'}`,
        `winds on 2 × ${NX} × ${NY} points, day ${(10 + HISTORY / 6 + hours / 24).toFixed(1)}`,
        (free || t < INSIDE) && `up to ${alt < HANDOVER[0] ? DIVE : STEPS} steps through the clouds per ray`].filter(Boolean);
    },
    tests,
  };
  return scene;
});
