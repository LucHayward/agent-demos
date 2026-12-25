/* ─────────────────────────────────────────────────────────────────────────────
   GRAVITY — the cosmic web, from the first instant to today, and backwards.
   A particle-mesh N-body code of the kind cosmologists use, running on the GPU: every step drops up to two million
   particles onto a 128³ mesh, solves Poisson's equation with a 3D FFT, and moves them with a leapfrog.
     Hockney & Eastwood 1988, Computer Simulation Using Particles
   Two things are less usual. Positions and momenta are integers, so the leapfrog is reversible to the last bit and
   the universe can be run backwards exactly (Levesque & Verlet 1993). And each particle carries a compass needle that
   the tidal field turns to the axis of its filament; it is drawn as a short thread along that axis, which is what
   makes a million points look like silk.
   It knows gravity and nothing else. Hot gas and galaxies are ways to draw its particles where they lie densest: they
   are where the simulation has put them, but how they look is made up. The fire of the first seconds shows the ripples
   of this same universe with their contrast exaggerated: 25% in temperature for a typical ripple, where the real one
   had about 1 part in 100,000.
   ───────────────────────────────────────────────────────────────────────────── */
E.scene('web', E => {
  const BOX = 100;                                          // side of the periodic box, Mpc/h
  const COSMOS = { m: 0.31, l: 0.69, h: 0.68, b: 0.049, ns: 0.965, s8: 0.811 };
  // Ripples much finer than this many Mpc/h are left out. That is a choice, not physics: with them the filaments break up into beads.
  const SMOOTH = 1.5;
  const TIER = [{ N: 64, sites: 1 }, { N: 128, sites: 2 }, { N: 128, sites: 4 }, { N: 128, sites: 8 }][E.q];
  const LEVELS = 7;                                         // of the image pyramid
  const P_ONE = 2 ** 30;                                    // one unit of momentum in fixed point
  const SEED = 20, A_START = 0.02, RATE = 10;               // which universe; first scale factor; steps per second of film
  const PAGE = { away: 12, cap: 1.42, rise: 0.3 };          // where the letters stand in front of the camera, and how tall
  const range = n => Array.from({ length: n }, (_, i) => i), wrap = x => x - Math.round(x);

  /* ── the expanding background (H₀ = 1) ──────────────────────────────────── */
  const HUBBLE = 977.8 / (100 * COSMOS.h);                  // 1/H₀ in billions of years
  const integrate = (f, a, b, n = 200) => {                 // Simpson's rule
    const h = (b - a) / n; let s = f(a) + f(b);
    for (let i = 1; i < n; i++) s += f(a + i * h) * (i & 1 ? 4 : 2);
    return s * h / 3;
  };
  const background = (m, l) => {
    const k = 1 - m - l, H = a => Math.sqrt(m / a ** 3 + k / a ** 2 + l), I = a => integrate(x => x && (x * H(x)) ** -3, 0, a);
    return {
      m, H,
      D: a => 2.5 * m * H(a) * I(a),                        // linear growth, Heath 1977, and its derivative
      dD: a => 2.5 * m * ((-1.5 * m / a ** 4 - k / a ** 3) / H(a) * I(a) + a ** -3 / H(a) ** 2),
      kick: (a, b) => integrate(x => 1 / (x * x * H(x)), a, b, 8),     // Quinn et al. 1997
      drift: (a, b) => integrate(x => 1 / (x ** 3 * H(x)), a, b, 8),
      age: a => integrate(x => x && 1 / (x * H(x)), 0, a) * HUBBLE,
    };
  };
  const today = background(COSMOS.m, COSMOS.l), D1 = today.D(1);
  // In the first million years radiation still weighed something, which the simulation leaves out. Today it is a glow of 2.7255 K, everywhere (Fixsen 2009).
  const CMB = 2.7255, ageOfGlow = a => integrate(x => x / Math.sqrt(COSMOS.m * x + 9.0e-5), 0, a) * HUBBLE;

  const growing = a => [today.D(a) / D1, a ** 3 * today.H(a) * today.dD(a) / D1];           // height and momentum of a growing ripple that is 1 high today

  const sphere = x => 3 * (Math.sin(x) - x * Math.cos(x)) / x ** 3;                         // a ball of radius 1 in Fourier space
  // Power spectrum of the first ripples: BBKS 1986, shape parameter from Sugiyama 1995, normalised to σ₈ after the smoothing.
  const primordial = (() => {
    const { m, h, b, ns, s8 } = COSMOS, shape = m * h * Math.exp(-b - Math.sqrt(2 * h) * b / m), TWO_PI2 = 2 * Math.PI ** 2;
    const T = q => Math.log(1 + 2.34 * q) / (2.34 * q) * (1 + 3.89 * q + (16.1 * q) ** 2 + (5.46 * q) ** 3 + (6.71 * q) ** 4) ** -0.25;
    const P = k => k ** ns * (T(k / shape) * Math.exp(-0.5 * (k * SMOOTH) ** 2)) ** 2;
    const variance = integrate(u => { const k = Math.exp(u); return k ** 3 * P(k) * sphere(8 * k) ** 2 / TWO_PI2; }, Math.log(1e-4), Math.log(40), 4000);
    return { norm: s8 * s8 / variance / BOX ** 3, kUnit: TAU / BOX, shape, tilt: ns, blur: SMOOTH };
  })();

  /* ── shaders: mesh and particles ────────────────────────────────────────── */
  E.glsl['web-mesh'] = `
    #include <common>
    // N = 1 << bits: cells per side. The N slices tile a 2D atlas, \`tiles\` to a row.
    uniform int N, bits, tiles;
    ivec2 texel(ivec3 c){ return ivec2(c.x + N*(c.z % tiles), c.y + N*(c.z/tiles)); }
    ivec3 cell(ivec2 p){ return ivec3(p % N, p.x/N + tiles*(p.y/N)); }
    // Cloud-in-cell: trilinear, written out because filtering hardware keeps only 8 bits.
    vec4 gather(sampler2D f, uvec3 x){
      ivec3 a = ivec3(x >> (32 - bits)), b = (a + 1) & (N - 1); vec3 t = vec3(x << bits)*U2F;
      #define AT(i, j, k) texelFetch(f, texel(ivec3(i.x, j.y, k.z)), 0)
      return mix(mix(mix(AT(a,a,a), AT(b,a,a), t.x), mix(AT(a,b,a), AT(b,b,a), t.x), t.y),
                 mix(mix(AT(a,a,b), AT(b,a,b), t.x), mix(AT(a,b,b), AT(b,b,b), t.x), t.y), t.z);
    }
  `;
  E.glsl['web-particle'] = `
    #include <common>
    uniform int sites;                                      // particles per lattice cube: 1, 2, 4, 8 = simple cubic, BCC, FCC, simple cubic
    // Particle number → texel. Neighbours in the first instant stay neighbours in draw order, which tile-based GPUs reward four-fold.
    ivec2 home(int i){
      int z = (i >> 12) & 63, s = i >> 18;
      return ivec2((i & 63) + 64*(z & 7) + 512*(s & 1) + 1024*(s >> 2), ((i >> 6) & 63) + 64*(z >> 3) + 512*((s >> 1) & 1));
    }
    ivec3 lattice(ivec2 p){                                 // where that particle starts, in 1/128 of the box
      ivec2 q = p & 511; int s = ((p.x >> 9) & 1) + 2*(p.y >> 9) + 4*(p.x >> 10);
      ivec3 site = sites == 2 ? ivec3(s) : sites == 4 ? ivec3((s ^ (s >> 1)) & 1, s & 1, s >> 1) : ivec3(s & 1, (s >> 1) & 1, s >> 2);
      return 2*ivec3(q & 63, (q.x >> 6) + 8*(q.y >> 6)) + site;
    }
    // A needle in 32 bits: a unit vector (octahedral map) and the pull of the tide along it, in units of what the density there holds together:
    // −1/3 in the middle of a ball, about 0 along a filament, and up to 3.5 in what falls towards a node.
    vec2 _fold(vec2 q){ return (1.0 - abs(q.yx))*vec2(q.x < 0.0 ? -1 : 1, q.y < 0.0 ? -1 : 1); }
    uint packNeedle(vec3 d, float pull){
      d /= abs(d.x) + abs(d.y) + abs(d.z); uvec2 q = uvec2((d.z < 0.0 ? _fold(d.xy) : d.xy)*2047.0 + 2048.5);
      return q.x | q.y << 12 | uint(clamp(pull + 0.5, 0.0, 4.0)*63.75 + 0.5) << 24;
    }
    vec4 unpackNeedle(uint u){
      vec2 q = (vec2(u & 4095u, u >> 12 & 4095u) - 2048.0)/2047.0; float z = 1.0 - abs(q.x) - abs(q.y);
      return vec4(normalize(vec3(z < 0.0 ? _fold(q) : q, z)), float(u >> 24)/63.75 - 0.5);
    }
  `;

  // Cloud-in-cell deposit: one 2×2 point per particle. Red is its share of slice z, green its share of slice z + 1. Every other particle uses blue and
  // alpha instead: a sum in half floats no longer notices one particle more after some 250, and the heart of a cluster holds more than that.
  const deposit = E.program('web.deposit', `
    #include <web-mesh>
    #include <web-particle>
    uniform highp usampler2D posTex; uniform vec2 size; out vec3 w; out vec2 corner; flat out float odd;
    void main(){
      odd = float(gl_VertexID & 1); uvec3 x = texelFetch(posTex, home(gl_VertexID), 0).xyz; ivec3 c = ivec3(x >> (32 - bits));
      w = vec3(x << bits)*U2F; corner = vec2(c.xy + 1 + (N + 1)*ivec2(c.z % tiles, c.z/tiles));      // each slice has a guard row and column
      gl_Position = vec4(2.0*corner/size - 1.0, 0, 1); gl_PointSize = 2.0;
    }`, `
    in vec3 w; in vec2 corner; flat in float odd; out vec4 o;
    void main(){ vec2 q = mix(1.0 - w.xy, w.xy, step(corner, gl_FragCoord.xy)), s = q.x*q.y*vec2(1.0 - w.z, w.z); o = vec4(s*(1.0 - odd), s*odd); }`);
  E.glsl['web-density'] = `
    #include <web-mesh>
    uniform sampler2D mass; uniform float perCell;
    float shares(ivec3 c){
      int below = (c.z + N - 1) & (N - 1); ivec2 here = (N + 1)*ivec2(c.z % tiles, c.z/tiles), there = (N + 1)*ivec2(below % tiles, below/tiles);
      return dot(texelFetch(mass, c.xy + here, 0), vec4(1, 0, 1, 0)) + dot(texelFetch(mass, c.xy + there, 0), vec4(0, 1, 0, 1));
    }
    float density(ivec3 c){                                 // in units of the mean, with the guard cells folded back
      float s = shares(c); bvec2 edge = equal(c.xy, ivec2(0));
      if (edge.x) s += shares(c + ivec3(N, 0, 0)); if (edge.y) s += shares(c + ivec3(0, N, 0)); if (all(edge)) s += shares(c + ivec3(N, N, 0));
      return s/perCell;
    }
  `;
  // Density and starlight (∝ ρ²) as one complex field. The first radix-2 step along z is done here, which lets two numbers share a texel from now on.
  const load = E.shader('web.load', `
    #include <web-density>
    out vec4 o;
    vec2 field(ivec3 c){ float r = density(c); return vec2(r, min(r*r, 4e4)); }
    void main(){
      ivec3 c = cell(ivec2(gl_FragCoord.xy)); vec2 a = field(c), b = field(c + ivec3(0, 0, N/2)), d = a - b; float t = -TAU*float(c.z)/float(N);
      o = vec4(a + b, d.x*cos(t) - d.y*sin(t), d.x*sin(t) + d.y*cos(t));
    }`);
  // One Stockham pass of radix R along one axis, on two complex numbers at once. Each output is a row of a small DFT summed by
  // Horner's rule, so it needs a single twiddle factor.
  const butterfly = Object.fromEntries([4, 8].map(R => [R, E.shader(`web.fft${R}`, `
    #include <web-mesh>
    uniform sampler2D src, twiddle; uniform ivec3 axis; uniform int len, done; uniform float sgn; out vec4 o;
    vec4 turn(vec4 a, vec2 w){ return vec4(a.x*w.x - a.y*w.y, a.x*w.y + a.y*w.x, a.z*w.x - a.w*w.y, a.z*w.y + a.w*w.x); }
    void main(){
      ivec3 c = cell(ivec2(gl_FragCoord.xy)); int k = c.x*axis.x + c.y*axis.y + c.z*axis.z, span = done*${R}, first = (k/span)*done + k % done;
      vec2 w = texelFetch(twiddle, ivec2((k % span)*(N/span), 0), 0).xy; w.y *= sgn; c -= axis*k; vec4 s = vec4(0);
      for (int m = ${R - 1}; m >= 0; m--) s = turn(s, w) + texelFetch(src, texel(c + axis*(first + m*(len/${R}))), 0);
      o = s;
    }`)]));
  E.glsl['web-waves'] = `
    #include <web-mesh>
    // Texel → signed wave number.
    ivec3 waves(ivec3 c){ return c - N*ivec3(greaterThanEqual(c, ivec3(N/2))); }
    vec2 cmul(vec2 a, vec2 b){ return vec2(a.x*b.x - a.y*b.y, a.x*b.y + a.y*b.x); }
  `;
  // Poisson's equation in Fourier space: g = ik·(3/2)Ωₘδ/k², sharpened to undo the cloud-in-cell smoothing twice.
  // The spare fourth field is the light of the nodes, spread through gas with mean free path λ: the kernel e^(−r/λ)/4πr² becomes atan(kλ)/k.
  const poisson = E.shader('web.poisson', `
    #include <web-waves>
    uniform sampler2D src; uniform float strength, reach; out vec4 o;
    vec2 at(ivec3 c){
      vec4 t = texelFetch(src, texel(ivec3(c.xy, c.z >> 1)), 0); return (c.z & 1) == 0 ? t.xy : t.zw;
    }
    void main(){
      ivec3 c = cell(ivec2(gl_FragCoord.xy)), n = waves(c); float n2 = dot(vec3(n), vec3(n)), cells = float(N*N*N);
      vec2 p = at(c), q = at((N - c) & (N - 1))*vec2(1, -1);
      vec2 rho = 0.5*(p + q), light = 0.5*vec2(p.y - q.y, q.x - p.x);             // separate the two real fields
      o = vec4(0);
      if (n2 == 0.0) o.w = light.x/cells;
      else if (n2 < float(N*N/4)){
        vec3 k = TAU*vec3(n), s = PI*vec3(n)/float(N), w = mix(sin(s)/s, vec3(1), equal(n, ivec3(0)));
        float k2 = dot(k, k), W = sq(w.x*w.y*w.z), kr = sqrt(k2)*reach;
        vec3 g = 1.0*k*strength/(k2*W*W*cells);   // gravity of one unit of density
        vec2 J = light*atan(kr)/(kr*cells);
        // (gx + i gy, gz + i J)
        o = vec4(cmul(rho, vec2(-g.y, g.x)), cmul(rho, vec2(0, g.z)) + vec2(-J.y, J.x));
      }
    }`);
  // A Gaussian random universe, straight in Fourier space so that every mesh size gets the same one. Returns Zel'dovich displacements and δ.
  const ripples = E.shader('web.ripples', `
    #include <web-waves>
    uniform float norm, kUnit, shape, tilt, blur; uniform uint seed; out vec4 o;
    void main(){
      ivec3 n = waves(cell(ivec2(gl_FragCoord.xy))); int n2 = n.x*n.x + n.y*n.y + n.z*n.z; o = vec4(0);
      if (n2 == 0 || n2 >= min(N*N/4, 4096)) return;
      bool twin = n.z < 0 || (n.z == 0 && (n.y < 0 || (n.y == 0 && n.x < 0)));                                                // a real field needs δ(−k) = δ*(k)
      vec2 h = vec2(pcg3(uvec3((twin ? -n : n) + 1024) + uvec3(7919, 104729, 1)*seed).xy)*U2F; float k = kUnit*sqrt(float(n2)), q = k/shape;
      float T = log(1.0 + 2.34*q)/(2.34*q)*pow(1.0 + 3.89*q + sq(16.1*q) + pow(5.46*q, 3.0) + pow(6.71*q, 4.0), -0.25)*exp(-0.5*sq(k*blur));
      vec2 d = sqrt(-log(1.0 - 0.9999999*h.x)*norm*pow(k, tilt))*T*vec2(cos(TAU*h.y), twin ? -sin(TAU*h.y) : sin(TAU*h.y)); vec3 u = vec3(n)/(TAU*float(n2));
      o = vec4(cmul(d, vec2(-u.y, u.x)), cmul(d, vec2(0, u.z)) + vec2(-d.y, d.x));                                            // Ψ = ikδ/k²
    }`);
  const place = E.shader('web.place', `
    #include <web-mesh>
    #include <web-particle>
    uniform sampler2D psi; uniform float growth, rate; layout(location=0) out uvec4 X; layout(location=1) out uvec4 P;
    void main(){                                            // start half a cell off the mesh nodes: there the deposit is exactly even, and linear in the displacement
      ivec3 l = lattice(ivec2(gl_FragCoord.xy)); vec3 d = texelFetch(psi, texel(l*N/128), 0).xyz;
      X = uvec4(uvec3(l)*33554432u + (2147483648u >> bits) + uvec3(ivec3(floor(d*growth*4294967296.0 + 0.5))), packNeedle(normalize(d + 1e-9), 0.0));
      P = uvec4(uvec3(ivec3(floor(d*rate*${P_ONE}.0 + 0.5))), X.w);
    }`);
  // Kick, then drift. A position is an unsigned 32-bit fraction of the box, so periodic boundaries are integer overflow, and since each increment
  // depends only on numbers that survive the step, dir = −1 takes it back exactly.
  const leap = E.shader('web.leap', `
    #include <web-mesh>
    #include <web-particle>
    uniform highp usampler2D posTex, momTex; uniform sampler2D force; uniform highp sampler3D gas; uniform float kick, drift; uniform int dir;
    layout(location=0) out uvec4 X; layout(location=1) out uvec4 P;
    void main(){
      ivec2 id = ivec2(gl_FragCoord.xy); X = texelFetch(posTex, id, 0); P = texelFetch(momTex, id, 0); ivec3 p = ivec3(P.xyz);
      if (kick != 0.0){
        p += dir*ivec3(floor(gather(force, X.xyz).xyz*kick*${P_ONE}.0 + 0.5)); P.xyz = uvec3(p);
        // One power iteration on the tidal tensor per step turns the needle towards the direction that is squeezed least: along the filament.
        float rho = textureLod(gas, vec3(X.xyz)*U2F + 0.5/float(N), 0.0).r; vec3 d = unpackNeedle(P.w).xyz; uvec3 e = uvec3(ivec3(d*1.2*4294967296.0/float(N)));
        // in units of what its own density holds together
        vec3 pull = (gather(force, X.xyz + e) - gather(force, X.xyz - e)).xyz*float(N)/(${(2.4 * 1.5 * COSMOS.m).toFixed(3)}*max(rho, 0.3));
        X.w = P.w; P.w = packNeedle(normalize(d + pull), dot(d, pull));             // the needle of the step before is kept, to turn smoothly from it to the new one
      }
      X.xyz += uvec3(dir*ivec3(floor(vec3(p)*drift*${2 ** 32 / P_ONE}.0 + 0.5)));
    }`);
  // Density and light as a volume, eight slices per draw; then a [1 2 1]³ filter, which eight trilinear taps do exactly.
  const eight = f => range(8).map(f).join(' '), outputs = eight(i => `layout(location=${i}) out vec4 o${i};`);
  const slice = E.shader('web.slice', `
    #include <web-density>
    uniform sampler2D force; uniform int first; ${outputs}
    vec4 at(int z){ ivec3 c = ivec3(gl_FragCoord.xy, first + z); return vec4(density(c), max(texelFetch(force, texel(c), 0).w, 0.0), 0, 1); }
    void main(){ ${eight(i => `o${i} = at(${i});`)} }`);
  const soften = E.shader('web.soften', `
    uniform highp sampler3D raw; uniform int first; in vec2 uv; ${outputs}
    vec4 at(int z){
      float h = 0.5/float(textureSize(raw, 0).x); vec3 p = vec3(uv, (2.0*float(first + z) + 1.0)*h); vec4 s = vec4(0);
      for (int i = 0; i < 8; i++) s += textureLod(raw, p + h*vec3((i & 1)*2 - 1, (i & 2) - 1, (i >> 1 & 2) - 1), 0.0);
      return s/8.0;
    }
    void main(){ ${eight(i => `o${i} = at(${i});`)} }`);

  /* ── the simulation ─────────────────────────────────────────────────────── */
  const RADICES = { 32: [4, 8], 64: [8, 8], 128: [4, 4, 8] };
  const makeSim = ({ N, sites }) => {
    const bits = Math.log2(N), tiles = 1 << Math.ceil(bits / 2), W = N * tiles, H = N * N / tiles, count = sites << 18;
    // Per particle: position and the needle of one step ago; momentum and the needle.
    const body = E.pair({ w: 512 * (sites > 4 ? 4 : sites > 1 ? 2 : 1), h: sites > 2 ? 1024 : 512, fmt: ['rgba32ui', 'rgba32ui'] });
    const grid = E.pair({ w: W, h: H, fmt: 'rgba32f', filter: 'nearest' });
    const mass = E.target({ w: (N + 1) * tiles, h: (N + 1) * N / tiles, fmt: 'rgba16f', filter: 'nearest' });
    const volume = () => {
      const tex = E.tex({ w: N, h: N, d: N, fmt: 'rg16f', wrap: 'repeat' });
      return { tex, layers: range(N / 8).map(i => E.layerTarget(tex, i * 8, 8)) };
    };
    const raw = volume(), gas = [volume(), volume()]; let now = 0;                          // density and light: gas[now] is the latest solution, the other the one before
    const roots = range(N).flatMap(i => [Math.cos(TAU * i / N), -Math.sin(TAU * i / N)]);
    const twiddle = E.tex({ w: N, h: 1, fmt: 'rg32f', filter: 'nearest', data: new Float32Array(roots) });
    const mesh = { N, bits, tiles, sites, mass, perCell: count / N ** 3 };
    const pass = (program, uniforms, depth = N) => { E.pass(program, { ...mesh, ...uniforms }, grid.w, { viewport: [0, 0, W, H * depth / N] }); grid.swap(); };
    const fft = (sgn, len, axis, depth = N) => {
      let done = 1;
      for (const R of RADICES[len]) { pass(butterfly[R], { src: grid.r, twiddle, axis, len, done, sgn }, depth); done *= R; }
    };
    const forward = (depth = N) => { fft(1, N, [1, 0, 0], depth); fft(1, N, [0, 1, 0], depth); fft(1, depth, [0, 0, 1], depth); };
    return {
      N, sites, count, mesh, body, grid, forward,
      get gas() { return gas[now].tex; }, get before() { return gas[1 - now].tex; },
      inverse() { fft(-1, N, [1, 0, 0]); fft(-1, N, [0, 1, 0]); fft(-1, N, [0, 0, 1]); },
      // Lay the particles out on their lattice, displaced by the field in grid.r.
      place(growth, rate) { E.pass(place, { ...mesh, psi: grid.r, growth, rate }, body.w); body.swap(); },
      ripples(seed) { pass(ripples, { ...primordial, seed }); },
      universe(seed, a) {
        this.ripples(seed); this.inverse();
        this.place(...growing(a));
      },
      // Everything between two leaps, in portions of similar cost so that it can be spread over several frames.
      *solve() {
        E.points(deposit, { ...mesh, posTex: body.r.tex[0], size: [mass.w, mass.h] }, count, mass, { blend: 'add', clear: true });
        pass(load, {}, N / 2); yield;
        forward(N / 2); yield;
        pass(poisson, { src: grid.r, strength: 1.5 * COSMOS.m, reach: 0.08 }); fft(-1, N, [1, 0, 0]); yield;
        fft(-1, N, [0, 1, 0]); fft(-1, N, [0, 0, 1]); yield;
        for (const l of raw.layers) E.pass(slice, { ...mesh, force: grid.r, first: l.first }, l);
        now = 1 - now; for (const l of gas[now].layers) E.pass(soften, { raw: raw.tex, first: l.first }, l);
      },
      leap(kick, drift, dir) {
        const [posTex, momTex] = body.r.tex;
        E.pass(leap, { ...mesh, posTex, momTex, force: grid.r, gas: gas[now].tex, kick, drift, dir }, body.w); body.swap();
      },
      free() {
        [body, grid, mass, twiddle].forEach(x => x.free());
        for (const { tex, layers } of [raw, ...gas]) { tex.free(); layers.forEach(l => E.gl.deleteFramebuffer(l.f)); }
      },
    };
  };
  const PORTIONS = 5;

  // Plays a simulation against a clock that counts steps and may run either way. The step being shown is always finished; the next one is
  // worked out in portions meanwhile, so the outcome does not depend on the frame rate.
  const makePlayer = sim => {
    let steps, held, atEnd, work, portions, solved, a0, d, p;                              // `held`: the interval whose momenta we hold; X is at its end or, when reversing, its start
    const begin = () => { work = sim.solve(); portions = 0; };
    const proceed = n => { while (portions < n) { portions++; if (work.next().done) solved++; } };
    // Next to the particles, the same leap for a ripple so faint that it grows by linear theory: d is its height, p its momentum.
    const leap = (K, D, dir) => { sim.leap(K, D, dir); p += dir * 1.5 * COSMOS.m * K * d; d += dir * D * p; };
    const player = {
      clock: 0, cosmos: today, gravity: 1, next: a => a * 1.0157,
      reset(a) { steps = []; held = -1; atEnd = true; solved = 0; a0 = a; this.clock = 0; [d, p] = growing(a); begin(); },
      again: begin,                                         // after something else has used the mesh
      prepare(share) { proceed(Math.ceil(share * PORTIONS)); },          // work ahead, so that the next step does not come all at once
      forward() {
        proceed(PORTIONS);
        const from = steps[held], a = from ? from.b : a0, b = this.next(a, held + 1), mid = Math.sqrt(a * b), c = this.cosmos;
        const s = { a, b, mid, K: this.gravity * c.kick(from ? from.mid : a0, mid), D: c.drift(a, b) };
        steps.length = ++held; steps.push(s); leap(s.K, s.D, 1); begin();
      },
      backward() {
        proceed(PORTIONS); const drift = held > 0 ? steps[held - 1].D : 0;
        leap(steps[held].K, drift, -1); held--; begin(); if (held < 0) atEnd = true;
      },
      turn(end) { if (held < 0 || atEnd === end) return; leap(0, steps[held].D, end ? 1 : -1); atEnd = end; begin(); },
      // Move the clock and do whatever simulation that needs.
      seek(clock) {
        const back = clock < this.clock && held >= 0; this.clock = Math.max(0, clock); this.turn(!back);
        if (back) while (held >= 0 && (this.clock < held || !this.clock)) this.backward();
        else while (this.clock > held + 1) this.forward();
        proceed(Math.ceil((back ? held + 1 - this.clock : this.clock - held) * PORTIONS));
      },
      run(b, n) {                                           // to scale factor b in n equal steps, at once
        const next = this.next, r = (b / this.a) ** (1 / n);
        this.next = a => a * r; this.seek(Math.ceil(this.clock) + n); this.next = next; solved = 1;
      },
      get lag() { return held < 0 ? 0 : (this.clock - held - (atEnd ? 1 : 0)) * steps[held].D / P_ONE; },        // how far to slide particles along their drift
      // Ten jumps a second would show, so gas and needles are drawn part of the way from the last solution to this one: `fresh` and `turned`.
      // A solution is ready one portion before its step is over, and is faded in from then on.
      get blend() {
        const turned = held < 0 ? 1 : atEnd ? this.clock - held : held + 1 - this.clock, ready = 1 - 1 / PORTIONS;
        return { turned, fresh: solved < 2 ? 1 : portions < PORTIONS ? Math.min(1, turned + 1 - ready) : turned - ready };
      },
      get a() { const s = steps[held]; return s ? s.a * (s.b / s.a) ** (this.clock - held) : a0; },
      get rms() { return Math.max(0.03, 1.55 * Math.abs(d)); },                            // typical density ripple on the scale of the mesh, by linear theory
    };
    return player;
  };

  /* ── picture: threads in an image pyramid, over ray-marched gas ─────────── */
  E.glsl['web-look'] = `
    #include <color>
    const float BOX = ${BOX}.0;
    uniform vec3 uEye, centre;                              // Mpc/h; the particles fill one period around \`centre\`
    uniform vec2 screen;                                    // size of the picture in pixels
    // Density at which gas becomes visible, and how abruptly; glow of gas far from any node; doublings of its light from indigo to white.
    uniform float onset, sharp, faint, hue;
    uniform vec2 melt;                                      // a node further away than x is a sun; one closer than y is a cluster of galaxies in hot gas
    // Density (mean = 1) and illumination by the nodes, now and one step ago; how far to go from the one to the other.
    uniform highp sampler3D gas, before; uniform float fresh;
    uniform vec3 wall; uniform float ripple;                // plasma: how far away its wall is, how hot in kelvin and how bright; rms of the density ripples in it
    vec2 gasAt(vec3 p){ p += 0.5/float(textureSize(gas, 0).x); return mix(textureLod(before, p, 0.0).rg, textureLod(gas, p, 0.0).rg, fresh); }
    float near(vec3 p){ return smoothstep(1.0, 0.85, max3(abs(p - centre))/(0.5*BOX)); }              // share of the light at p drawn as threads; the rest is ray-marched
    vec2 pyramid(float k){ return k > 1.0 ? vec2(screen.x*(1.0 - 2.0/k), screen.y) : vec2(0); }      // where in the atlas the picture is that is k times smaller
    vec3 ramp(float h){                                     // indigo → violet → rose → amber → warm white
      vec3 c = mix(vec3(0.030, 0.045, 0.34), vec3(0.26, 0.055, 0.72), smoothstep(0.02, 0.30, h));
      c = mix(c, vec3(0.95, 0.12, 0.42), smoothstep(0.25, 0.55, h)); c = mix(c, vec3(1.0, 0.42, 0.09), smoothstep(0.50, 0.78, h));
      return mix(c, vec3(1.0, 0.66, 0.27), smoothstep(0.75, 1.0, h));
    }
    // d: density contrast in units of its rms. Denser is hotter, and what glows red to white shines with about the eleventh power of its temperature (Wien 1896).
    vec3 fire(float d){ float t = 1.0 + 0.25*clamp(d, -3.5, 4.0); return blackbody(wall.y*t)*pow(t, 11.0); }
    float closeness(float away){ return smoothstep(melt.x, melt.y, away); }
    float heat(float J, float close){ return close*smoothstep(40.0, 250.0, J); }                       // how much of the gas is drawn as hot
    // Light per unit mass from gas of density rho under illumination J. From close by, the nearer to a node, the denser it has to be: what is seen there are
    // the filaments, not all that falls in with them.
    vec3 glow(float rho, float J, float close){
      float s = 1.0 + close*pow(J/1200.0, 1.5), w = pow(min(rho/(onset*s), 4.0), min(sharp*s, 12.0));
      return ramp(log2(1.0 + J)/hue)*(w/(1.0 + w))*(faint + pow(J/200.0, 0.45));
    }
  `;

  // One vertex shader draws the letters and the web, because particles fly from the one to the other.
  const strands = E.program('web.strands', `
    #include <web-particle>
    #include <web-look>
    uniform highp usampler2D posTex, momTex; uniform mat4 uVP, uBefore; uniform vec3 uCamZ; uniform float focal, focus, aperture;
    uniform float lag, turned, gain, spacing, silk, hot;         // the web; silk = length of its threads, 0 shows the bare particles
    uniform sampler2D stroke; uniform mat3 page; uniform vec3 pageAt, well; uniform float ink, pen, gleam; uniform vec2 morph, fall;       // the letters
    uniform vec4 rule; uniform vec2 kindled;                // the line under them, from x, y to x, y; the share of the particles that it takes, and how bright they are
    out vec4 tint, frame; out vec3 line; out float along;

    // A line from a − axis to b + axis; a and b are where the particle was and is. It fades out closer to the eye than \`veil\`.
    // Of its length in pixels only about \`most\` are worth drawing: see the end of main().
    struct Thread { vec3 a, b, axis; vec4 light; float width, veil, most, silk; };               // light.a: haze of hot gas

    // A particle of the simulation. Along a filament it is a thread, the finer and shorter the denser matter is there. Squeezed evenly from all sides, in a
    // small clump, it has no direction and is a puff. And in the light of a node it helps to paint a sun or, from close by, hot gas.
    void matter(inout Thread s, int i){
      ivec2 id = home(i); uvec4 X = texelFetch(posTex, id, 0), P = texelFetch(momTex, id, 0); vec4 was = unpackNeedle(X.w), is = unpackNeedle(P.w);
      vec3 x = vec3(X.xyz)*U2F + vec3(ivec3(P.xyz))*lag, r = hash3(uint(i)), axis = normalize(mix(dot(was.xyz, is.xyz) < 0.0 ? -was.xyz : was.xyz, is.xyz, turned));
      vec2 q = gasAt(x); float rho = q.x, J = q.y, pull = mix(was.w, is.w, turned), stiff = min(silk, 1.0), gap = pow(4.0/float(sites)/max(rho, 0.2), 0.34);
      // Scattered a little, to hide the starting lattice where matter has not mixed yet. gap: about how far it is to the next particle, in Mpc/h.
      s.a = centre + (fract(x + ((r - 0.5)*spacing*smoothstep(6.0, 1.0, rho) - centre)/BOX + 0.5) - 0.5)*BOX;
      float away = distance(s.a, uEye), close = closeness(away), haze = heat(J, close)*stiff, sun = smoothstep(60.0, 2000.0, J)*stiff;
      float ball = (1.0 - smoothstep(-0.3, -0.08, pull))*smoothstep(3.0, 9.0, rho)*stiff;
      // Less than half of a sun are rays, long even where it is dense. The rest is mist, the further out the wider, thinner and redder; when the sun
      // opens into hot gas, all of it is.
      float wide = r.z*r.z*mix(1.0, 0.45, close), mist = max(sun*max(smoothstep(0.3, 0.6, r.z), smoothstep(0.0, 0.4, close)), haze);
      s.a += onSphere(r.xy)*1.8*wide*sun; s.b = s.a;
      s.width = max(mix(0.01, min(0.15*gap, 0.004*away), stiff), 0.08*smoothstep(200.0, 1200.0, J)*stiff);
      s.width = max(s.width, max(ball*mix(2.0, 1.2, close)*gap, mist*max(0.15 + 0.9*wide, 1.5*gap*haze)));
      s.axis = axis*(0.5*s.width*max(ball, mist) + silk*(0.15*gap
        + 1.5*(1.0 - ball)*(1.0 - mist)*mix(1.0, mix(0.15, 0.8, sun), smoothstep(8.0, 200.0, rho))*mix(1.0, 0.7, smoothstep(100.0, 1000.0, J))));
      // What falls freely towards a node is pulled out into needles. They are drawn soft, and from close by hardly at all: filaments hold themselves together.
      vec2 zone = mix(vec2(40, 150), vec2(6, 22), close), loose = mix(vec2(0.4, 1.1), vec2(0.1, 0.5), max(close, sun));
      float torn = smoothstep(zone.x, zone.y, J)*smoothstep(loose.x, loose.y, pull)*(1.0 - haze); s.width *= 1.0 + 2.0*torn;
      s.light.rgb = glow(rho, J*(1.0 - 0.97*sun*r.z), close)*(1.0 - haze)*(1.0 - 0.9*close*torn)*(1.0 + 0.03*rho*sun*(1.0 - 0.7*close));
      s.light.a = hot*rho*haze*smoothstep(0.0, 5.0, away); s.light *= gain*near(s.a);                // hot gas shines with the square of its density, and clears as we dive in
      s.veil = mix(12.0, 5.0, smoothstep(2.0, 6.0, rho));   // tenuous matter is too sparsely sampled to be looked at from close by
    }

    // Dust that left the stroke \`age\` ago, in a wind that changes with place and time: smoke from a line of chimneys. At age 0 it is where it started.
    vec3 waft(vec3 p, float age){
      float then = ink - 5.0*age; p += age*vec3(0.30, 0.12, -0.10);
      p += 0.42*(sin(p.yzx*vec3(1.3, 1.7, 1.1) + ink*vec3(0.31, 0.37, 0.23)) - sin(p.yzx*vec3(1.3, 1.7, 1.1) + then*vec3(0.31, 0.37, 0.23)));
      p += 0.17*(sin(p.zxy*vec3(3.1, 2.7, 3.7) - ink*vec3(0.71, 0.83, 0.61)) - sin(p.zxy*vec3(3.1, 2.7, 3.7) - then*vec3(0.71, 0.83, 0.61)));
      return p + 0.06*(sin(p.yzx*vec3(7.9, 7.1, 8.3) + ink*vec3(1.3, 1.1, 1.7)) - sin(p.yzx*vec3(7.9, 7.1, 8.3) + then*vec3(1.3, 1.1, 1.7)));
    }
    // Where a particle sits in the lettering, the direction of its thread, its light, and how long its way down is. \`order\` runs from 0 to 1 along the words.
    vec3 written(int i, float order, out vec3 axis, out vec3 light, out float way){
      // g is shared by the particles of one lattice row: together they are one thread of smoke.
      vec4 h = hash4(uint(i)), g = hash4(uint(order*1048576.0) + 77777777u); float kind = hash1(uint(i) + 5555555u);
      float n = float(textureSize(stroke, 0).x), u = order*n; vec4 s = texelFetch(stroke, ivec2(int(u), 0), 0); bool ruled = g.w < kindled.x;
      if (ruled){ float at = g.w/kindled.x; s = vec4(mix(rule.xy, rule.zw, at + 0.16*(fract(at*97.0) - 0.5)), (rule.zw - rule.xy)*0.001); }    // with frayed ends
      vec3 p = vec3(s.xy + s.zw*(fract(u) - 0.5), 0);
      if (kind < 0.004){                                    // motes adrift in the dark, a few of them close to the lens
        float d = mix(18.0, 3.0, h.z*h.z); axis = vec3(0);
        p = vec3((h.xy*2.0 - 1.0)*vec2(0.64, 0.43)*d, (${PAGE.away}.0 - d)/${PAGE.cap}) + 0.3*sin(ink*0.11*(0.5 + h.yzx) + h.zxy*TAU);
        light = ramp(0.35 + 0.65*h.w)*(0.4 + 14.0*pow(h.w, 14.0))*(0.6 + 0.4*sin(ink*(0.4 + h.x) + h.y*TAU));
      } else if (kind < 0.42){                              // the stroke, and a haze of dust around it
        bool core = kind < 0.34; vec2 dir = normalize(s.zw); axis = vec3(dir*0.012, 0);
        p += vec3(vec2(cos(TAU*h.y), sin(TAU*h.y))*sqrt(-2.0*log(1.0 - 0.999*h.z))*(core ? 0.003 : 0.04), (h.w - 0.5)*0.06);
        light = core ? vec3(1.0, 0.86, 0.66)*(0.3 + 90.0*step(0.9985, h.w)*pow(0.5 + 0.5*sin(ink*(0.6 + h.x) + h.y*311.0), 60.0)) : ramp(0.74)*0.5;
        light *= 0.7 + 1.6*pow(0.5 + 0.5*sin(p.x*0.55 - ink*0.7), 6.0);                                                    // a slow gleam runs along the words
      } else {                                              // smoke
        float age = h.y*mix(0.3, 1.2, g.x*g.x); p.z += (floor(g.y*3.0) - 1.0)*0.075 + (g.z - 0.5)*0.01;
        vec3 q = waft(p, age); axis = waft(p, age + 0.02) - q; p = q; light = ramp(0.72 - 0.55*pow(age, 0.7))*0.65*exp(-1.9*age);
      }
      light *= 1.0 + 4.0*exp(-sq(1.1*(p.x - gleam)));       // and once, when the film is ready, a bright one
      vec2 d = well.xy - p.xy; float pull = well.z/sq(1.0 + dot(d, d)*2.2); p += vec3(d*pull + vec2(-d.y, d.x)*pull*0.7, 0.35*pull*(h.w - 0.5));
      way = length(p); if (ruled){ light *= kindled.y; way = min(way, 2.8); }                                               // in a tall window the line would be late for the bang
      return p;
    }
    // Collapse under its own weight, close to free fall: outer shells arrive last, and what turns slowly far out turns fast near the centre.
    vec3 collapsed(vec3 p, float way, float t, float h){
      float k = pow(max(1.0 - sq(t/(0.64 + 0.072*way - 0.10*h)), 0.0), 0.667); p *= k; p.xy *= rot(1.1*sq(1.0 - k)*(1.0 + 0.6*h)); return p;
    }
    // A particle in the letters, or on its way to them from its place in the web (m = how far it had come and has come). False once the collapse has swallowed it.
    bool letter(inout Thread s, int i, float h, float order, vec2 m){
      float way; vec3 dir, dust, w = written(i, order, dir, dust, way), was = pageAt + page*collapsed(w, way, fall.x, h), is = pageAt + page*collapsed(w, way, fall.y, h);
      if (fall.y > 0.0 && distance(is, pageAt) < 1e-3) return false;
      dust *= mix(vec3(1), ramp(0.3 + 0.7*h)*2.0*h*h, smoothstep(0.1, 0.6, fall.y));                                        // the last to fall glow red
      vec3 side = cross(uCamZ, s.a - was)*0.7, trail = ramp(0.16 + 0.34*m.y)*mix(10.0, 2.5, m.y); float flying = 4.0*m.y*(1.0 - m.y), far = distance(s.a, uEye);
      s.a = mix(s.a, was, m.x) + side*m.x*(1.0 - m.x); s.b = mix(s.b, is, m.y) + side*m.y*(1.0 - m.y);                       // a curved path
      s.axis = mix(s.axis, page*dir, m.y)*(1.0 - 0.9*flying); s.width = mix(s.width, mix(0.004, 0.012, m.y), smoothstep(0.02, 0.2, m.y));
      // From inside the web, what lets go close by would cross the whole picture as hard straight lines: hide it, and draw the others many and faint, like silk.
      float up = 1.0 - smoothstep(0.55, 0.9, m.y);
      s.veil = mix(s.veil, 4.0, smoothstep(0.0, 0.2, m.y)) + 12.0*flying + 16.0*smoothstep(0.0, 0.02, m.y)*up; s.most = mix(60.0, mix(5.0, 20.0, up), smoothstep(0.0, 0.3, m.y));
      s.silk = smoothstep(0.0, 0.03, m.y)*up;
      if (dir == vec3(0)) dust *= smoothstep(0.9995, 1.0, m.y);                                                              // motes light up only once they have arrived
      else dust = min(dust, 1.0 + 1e5*max(m.y - 0.99, 0.0))*pow(m.y, 60.0)*mix(vec3(1.0, 0.42, 0.22), vec3(1), smoothstep(0.97, 1.0, m.y)) + trail*flying;
      // On the way it glows on as it did in the web, no brighter for coming closer, the faint more and the bright less, or nodes would fly past like comets.
      // It goes out before it arrives.
      vec4 kept = s.light*3.0*gain/(gain + 2.6*max3(s.light.rgb) + 1e-9)*sq(distance(s.b, uEye)/far)*smoothstep(0.95, 0.6, m.y);
      s.light = mix(s.light, kept, smoothstep(0.0, 0.1, m.y)) + vec4(dust*pen, 0);
      return true;
    }

    void main(){
      // Four vertices each: two lines side by side, weighted by how much of each pixel the thread covers, show no steps (Wu 1991).
      int i = gl_VertexID >> 2; bool first = (gl_VertexID & 1) == 0; float h = hash1(uint(i)), aside = (gl_VertexID & 2) == 0 ? -0.5 : 0.5;
      // Lattice plane and row pick the place in the words: in the closing shot the web lets go plane by plane, and each plane writes a part of them, in reading order.
      float order = (float((((44 - (i >> 12)) & 63)*64 + ((i >> 6) & 63))*sites + (i >> 18)) + 0.5)/float(4096*sites);
      vec2 m = saturate(morph*2.0 - mix(order, h, 0.15)); m = m*m*m*(m*(m*6.0 - 15.0) + 10.0);
      gl_Position = vec4(3, 3, 3, 1); tint = frame = vec4(0); line = vec3(0); along = 0.0;                                      // out of sight, unless we get to the end
      Thread s = Thread(vec3(0), vec3(0), vec3(0), vec4(0), 0.0, 8.0, 1e9, 0.0);
      if (m.x < 1.0) matter(s, i);
      if (m.y > 0.0 && !letter(s, i, h, order, m)) return;

      float z = dot(0.5*(s.a + s.b) - uEye, uCamZ), px = focal/z; if (z < 0.6) return;
      float coc = aperture*abs(z - focus)/focus*px;
      s.axis += normalize(s.axis + 1e-6)*coc/px;            // out of focus: longer as well as wider
      vec4 A = uVP*vec4(s.a - s.axis, 1), B = uVP*vec4(s.b + s.axis, 1); if (min(A.w, B.w) < 0.3) return;
      vec2 u = A.xy/A.w, v = B.xy/B.w, run = (v - u)*0.5*screen;
      // As wide as it is, as the lens blurs it, and as the camera sweeps it sideways in one and a half frames of film. Without that, near threads flicker.
      float across = 0.0; vec4 C = uVP*vec4(s.b, 1), D = uBefore*vec4(s.b, 1);
      if (m.y == 0.0 && D.w > 0.3){ vec2 swept = 1.25*(C.xy/C.w - D.xy/D.w)*screen; across = (run.x*swept.y - run.y*swept.x)/max(length(run), 1.0); }
      float size = sqrt(sq(s.width*px) + coc*coc + across*across);
      // The pyramid level where this thread is about one pixel wide; a random offset hides the switch.
      float k = exp2(clamp(floor(log2(max(size, 1.0)) + h - 0.8), 0.0, ${LEVELS - 1}.0)); run /= k; float n = max(abs(run.x), abs(run.y));
      if (n < 1.5){ vec2 e = (n < 1e-3 ? vec2(1, 0) : run/n)*(1.5 - n)*k/screen; u -= e; v += e; n = 1.5; }                   // never shorter than the rasteriser can see
      if (any(greaterThan(min(u, v), vec2(1))) || any(lessThan(max(u, v), vec2(-1)))) return;
      // A million streaks on one spot would stall the GPU: draw fewer, brighter.
      float keep = min(1.0, s.most/n); if (fract(h*61.0) > keep) return;
      vec2 area = floor(screen/k), corner = pyramid(k);
      frame = vec4(corner, corner + area); u = corner + (u + 1.0)*0.5*area; v = corner + (v + 1.0)*0.5*area;                 // in pixels of the atlas from here on
      run = v - u; run /= max(abs(run.x), abs(run.y)); vec2 shift = abs(run.x) > abs(run.y) ? vec2(0, aside) : vec2(aside, 0);
      line = vec3(-run.y, run.x, run.y*u.x - run.x*u.y);    // line·(pixel, 1) tells how many rows (or columns) that pixel is away from the thread
      along = first ? -1.0 : 1.0; gl_Position = vec4(((first ? u : v) + shift)/(screen*vec2(1.0, 1.5))*2.0 - 1.0, 0, 1);
      tint = s.light*focal*focal/(z*z)/(n*k*k*keep)*smoothstep(0.6, s.veil, z)*mix(1.0, 2.2/(1.0 + sq(n*k/(0.04*screen.y))), s.silk);
    }`, `
    in vec4 tint, frame; in vec3 line; in float along; out vec4 o;
    void main(){
      if (any(lessThan(gl_FragCoord.xy, frame.xy)) || any(greaterThan(gl_FragCoord.xy, frame.zw))) discard;     // stay in this level's part of the atlas
      float cover = max(1.0 - abs(dot(line, vec3(gl_FragCoord.xy, 1))), 0.0);
      o = tint*cover*1.5*max(1.0 - along*along, 0.0);                                                              // the ends may be extrapolated past ±1
    }`);

  // GALAXIES. They are particles of the simulation. With a million of them in the box each weighs as much as 120 billion suns: a small galaxy with its
  // dark matter. One particle from each cube of the lattice may stand for one, and shines where it has come to lie in dense, hot gas. So where they are
  // and how they move is the simulation's own. Brightness, size, colour and tilt are not: they are drawn by lot, brightness roughly as it is observed,
  // many faint and few bright (Schechter 1976).
  E.glsl['web-galaxy'] = `
    #include <web-particle>
    #include <web-look>
    uniform highp usampler2D posTex;
    const float GALAXY = 0.009;                             // radius around half the light of a galaxy like ours, Mpc/h; twice as large as they are, to be seen
    int candidate(int n){ return n + ((int(pcg(uint(n))) & (sites - 1)) << 18); }
    float shine(int i, vec3 x, float close){ vec2 g = gasAt(x); return smoothstep(0.0, 0.1, 1.5*heat(g.y, close)*smoothstep(20.0, 400.0, g.x) - hash1(uint(i) + 424242u)); }
    float brightness(int i){ return 0.002/(sq(hash1(uint(i) + 1234567u)) + 0.0005); }                   // 1 = a large galaxy like ours
    // Its light at q, in half-light radii as seen face on: old yellow stars in the middle and in a disc, and in some of them arms of young blue ones.
    vec3 galaxy(vec2 q, vec3 old, float young){
      float r = length(q), arms = 0.5 + 0.5*cos(2.0*atan(q.y, q.x) + 5.0*log(r + 0.1));
      return old*(1.6*exp(-4.5*r) + 0.55*exp(-1.5*r)) + young*vec3(0.45, 0.65, 1.0)*exp(-1.3*r)*smoothstep(0.2, 1.2, r)*arms;
    }
  `;
  const galaxies = E.program('web.galaxies', `
    #include <web-galaxy>
    uniform highp usampler2D momTex; uniform mat4 uVP, uBefore; uniform vec3 uCamZ; uniform vec4 pick; uniform float focal, lag, stars, hero;
    out vec3 tint; out vec4 shape, frame; out vec2 streak; out float young, size;
    void main(){
      gl_Position = vec4(3, 3, 3, 1); gl_PointSize = 1.0; tint = vec3(0); shape = frame = vec4(1); streak = vec2(0); young = size = 0.0;
      int i = candidate(gl_VertexID); ivec2 id = home(i); vec3 x = vec3(texelFetch(posTex, id, 0).xyz)*U2F + vec3(ivec3(texelFetch(momTex, id, 0).xyz))*lag;
      vec3 p = centre + (fract(x - centre/BOX + 0.5) - 0.5)*BOX; float z = dot(p - uEye, uCamZ), lit = shine(i, x, closeness(distance(p, uEye)))*stars;
      if (lit <= 0.0 || z < 0.01 || (hero > 0.0 && distance(p, pick.xyz) < 1e-3)) return;
      vec4 A = uVP*vec4(p, 1), B = uBefore*vec4(p, 1), h = hash4(uint(i)); vec2 at = A.xy/A.w, move = B.w > 0.0 ? (at - B.xy/B.w)*0.5*screen : vec2(0);
      vec2 inside = (1.0 - abs(at))*0.5*screen; float edge = min(inside.x, inside.y); if (edge < 0.0) return;            // not drawn from here on, so
      // Radius in pixels, and as blurred by the lens. What is large is drawn small, in a coarser level.
      float R = GALAXY*sqrt(brightness(i))*focal/z, seen = max(R, 0.6), len = min(length(move), 24.0 + 4.0*seen), turn = h.x*TAU;
      float k = exp2(clamp(ceil(log2((8.0*seen + len + 2.0)/64.0)), 0.0, ${LEVELS - 1}.0)); vec2 area = floor(screen/k), corner = pyramid(k);
      size = min((8.0*seen + len)/k + 2.0, 64.0); streak = move/max(length(move), 1e-3)*0.5*len/k; frame = vec4(corner, corner + area);
      shape = vec4(cos(turn), sin(turn), 1.0/mix(0.35, 1.0, h.y), k/seen); young = step(0.86, h.z);
      tint = mix(vec3(1.0, 0.80, 0.56), vec3(1.0, 0.56, 0.26), h.w)*lit*sq(R/seen)*seen/(seen + 0.6*len)*near(p)
        *smoothstep(0.2, 0.06, R/screen.y)*mix(1.0, smoothstep(0.0, 2.0*R, edge), smoothstep(0.01, 0.03, R/screen.y));      // what is large has faded before that
      gl_Position = vec4((corner + (at + 1.0)*0.5*area)/(screen*vec2(1.0, 1.5))*2.0 - 1.0, 0, 1); gl_PointSize = size;
    }`, `
    #include <web-galaxy>
    in vec3 tint; in vec4 shape, frame; in vec2 streak; in float young, size; out vec4 o;
    void main(){
      if (any(lessThan(gl_FragCoord.xy, frame.xy)) || any(greaterThan(gl_FragCoord.xy, frame.zw))) discard;
      vec2 q = (gl_PointCoord - 0.5)*vec2(1, -1)*size; float n = dot(streak, streak), u = clamp(dot(q, streak)/max(n, 1e-6), -1.0, 1.0); q -= streak*u;
      q = vec2(shape.x*q.x + shape.y*q.y, (shape.x*q.y - shape.y*q.x)*shape.z)*shape.w;
      o = vec4(galaxy(q, tint, young*max3(tint))*smoothstep(4.0, 3.0, length(q))*mix(1.0, 1.5 - 1.4*u*u, smoothstep(0.0, 1.5, sqrt(n)*shape.w)), 0);      // streaks taper off
    }`);

  // Each level is blurred by its enlargement, so what is close or out of focus comes out soft without costing a pixel more.
  E.glsl['web-up'] = `
    vec4 spline(sampler2D t, vec2 p){                       // cubic B-spline magnification in four bilinear taps
      vec2 size = vec2(textureSize(t, 0)), c = floor(p - 0.5) + 0.5, f = p - c, f2 = f*f, f3 = f2*f;
      vec2 w0 = (1.0 - 3.0*f + 3.0*f2 - f3)/6.0, w1 = (4.0 - 6.0*f2 + 3.0*f3)/6.0, w3 = f3/6.0, w2 = 1.0 - w0 - w1 - w3;
      vec2 g0 = w0 + w1, g1 = w2 + w3, a = (c - 1.0 + w1/g0)/size, b = (c + 1.0 + w3/g1)/size;
      return (textureLod(t, a, 0.0)*g0.x + textureLod(t, vec2(b.x, a.y), 0.0)*g1.x)*g0.y + (textureLod(t, vec2(a.x, b.y), 0.0)*g0.x + textureLod(t, b, 0.0)*g1.x)*g1.y;
    }
  `;
  const collapse = E.shader('web.collapse', `
    #include <web-up>
    uniform sampler2D atlas, coarse; uniform vec2 corner; uniform bool last; out vec4 o;
    void main(){
      vec2 p = gl_FragCoord.xy; o = min(texelFetch(atlas, ivec2(corner + p), 0), 6e4); if (!last) o += spline(coarse, p*0.5);
    }`);

  const haze = E.shader('web.haze', `
    #include <web-look>
    #include <blue>
    in vec2 uv; out vec4 o; uniform vec3 uCamX, uCamY, uCamZ; uniform float gain; uniform int steps;
    void main(){
      vec2 q = uv*2.0 - 1.0; vec3 ray = uCamZ + q.x*uCamX + q.y*uCamY; vec3 sum = vec3(0); float jitter = blue(gl_FragCoord.xy);
      for (int i = 0; i < steps; i++){
        float u = (float(i) + jitter)/float(steps), z = 1.6*BOX*u*mix(0.35, 1.0, u); vec3 p = uEye + ray*z; vec2 g = gasAt(p/BOX);
        // What is near is drawn by the particles, all of it close to a node and four fifths elsewhere. What is far away is dimmer, and redder.
        float n = near(p), clear = smoothstep(1.6*BOX, 0.6*BOX, z), light = g.x*mix(1.0/(1.0 + 0.02*g.x*g.x), 1.0 + 0.04*g.x, n)*(1.0 - 0.8*n)*(1.0 - n*heat(g.y, 1.0));
        sum += glow(g.x, g.y, closeness(z))*light*smoothstep(2.0, 24.0, z)*clear*mix(vec3(1.0, 0.5, 0.25), vec3(1), clear)*(0.35 + 1.3*u);
      }
      o = vec4(sum*gain*1.6*BOX/float(steps)*length(ray), 0);
    }`);
  // Before there were atoms: glowing plasma, mottled by the density field of this very universe. At about 3000 K it turned transparent. The light of that
  // moment still arrives, from ever further away: a wall of fire that recedes on all sides and, as space stretches its light, cools to the microwave
  // background. We start at half that temperature, for the colour, and pass through two million years in five seconds.
  const plasma = E.shader('web.plasma', `
    #include <web-look>
    #include <blue>
    in vec2 uv; out vec4 o; uniform vec3 uCamX, uCamY, uCamZ, hub; uniform vec2 spread; uniform float front, ember; uniform int steps;
    float swell(vec3 p){ return (gasAt(p).r - 1.0)/ripple; }
    void main(){
      // It bursts out of the hub as a ball of radius \`front\`, and nothing is outside of it yet. All of it starts white-hot: no cell is cooler than \`ember\`, which falls.
      vec2 q = uv*2.0 - 1.0; vec3 ray = normalize(uCamZ + q.x*uCamX + q.y*uCamY), from = uEye - hub, sum = vec3(0);
      float along = -dot(from, ray), miss = dot(from, from) - along*along; o = vec4(0, 0, 0, 1); if (miss > 2.5*front*front) return;
      float start = max(wall.x, along - sqrt(max(front*front - miss, 0.0))), depth = min(1.1 + 0.1*wall.x, 0.4*front), dz = 6.0/float(steps);
      float T = 1.0, last = 0.0, jitter = blue(gl_FragCoord.xy);
      for (int i = 0; i < steps; i++){
        // Everything is on its way out from the hub. Samples are spread over the time the shutter is open, so what passes close to the lens is blurred.
        float x = (float(i) + jitter)*dz - 3.0, size = mix(spread.x, spread.y, fract(jitter + float(i)*0.618));
        vec3 way = from + ray*max(start + x*depth, 0.0), p = (hub + way/size)/BOX;
        // Finer copies of the same field, folded by the coarse one into glowing seams. The mean of two neighbouring samples has less grain than either.
        float d = swell(p), e = swell(p*2.1 + vec3(d, -d, 0.5*d)*0.05), f = swell(p*4.7 + vec3(-e, d, e)*0.07);
        d += 1.3*(0.75 - abs(e)) + 0.9*(0.75 - abs(f)); float mean = i > 0 ? 0.5*(d + last) : d;
        // How far it is behind the front, which is hottest and ragged, because dense fire runs ahead.
        float behind = 1.0 - length(way)/front + 0.12*mean, a = 1.0 - exp(-exp(1.6*x + 0.8*mean)*dz*smoothstep(0.0, 0.3, behind));
        sum += T*a*fire(max(mean, ember) + 1.8*exp(-8.0*max(behind, 0.0))); T *= 1.0 - a; last = d; if (T < 0.01) break;
      }
      o = vec4(sum*wall.z, T);
    }`);
  const compose = E.shader('web.compose', `
    #include <web-galaxy>
    #include <web-up>
    in vec2 uv; out vec4 o; uniform sampler2D atlas, coarse, back; uniform mat4 uVP; uniform vec4 pick; uniform vec2 flash; uniform float focal, squeeze, hero;
    // Nodes outshine filaments ten thousand to one. Compressing mostly by the brightness of what is soft leaves fine threads their contrast, even in front of a node.
    vec3 squeezed(vec3 soft, vec3 fine){ return (soft + fine)*pow(1.0 + squeeze*(max3(soft) + 0.1*max3(fine)), -0.6); }
    vec4 enlarged(sampler2D t){ return spline(t, uv*vec2(textureSize(t, 0))); }
    void main(){
      vec4 far = enlarged(back); vec3 c = far.rgb; vec2 q = (uv - 0.5)*vec2(screen.x/screen.y, 1.0);
      if (wall.z == 0.0){                                   // else it is all plasma
        vec4 soft = enlarged(coarse), fine = min(texelFetch(atlas, ivec2(gl_FragCoord.xy), 0), 6e4); float hot = soft.a + fine.a;
        c = squeezed(soft.rgb + c, fine.rgb) + hot*pow(1.0 + 3.0*hot, -0.4)*vec3(2.2, 0.92, 0.23); far.a = 1.0;
      }
      if (hero > 0.0){                                      // the galaxy we are falling into
        vec4 at = uVP*vec4(pick.xyz, 1); vec2 p = (q - 0.5*at.xy/at.w*vec2(screen.x/screen.y, 1.0))*screen.y*at.w/(GALAXY*sqrt(pick.w)*focal);
        c += hero*galaxy(p*mat2(0.98, 0.2, -0.2, 0.98)*vec2(1.0, 1.5), vec3(1.0, 0.76, 0.46), 0.15)/2.15;
      }
      o = vec4(c + far.a*vec3(1.0, 0.92, 0.82)*flash.x/pow(1.0 + flash.y*dot(q, q)*vec3(1.0, 2.0, 4.5), vec3(1.5)), 1);        // behind the fire, golden at its edge
    }`);

  // Climbers start on a 16³ grid and walk uphill through the density (mean shift). Whoever ends up with most mass around it stands on the heaviest node.
  // Those further from `about` than `within` stay at home.
  const climb = E.shader('web.climb', `
    #include <common>
    uniform highp sampler3D gas; uniform vec3 about; uniform float within; out vec4 o;
    void main(){
      ivec2 id = ivec2(gl_FragCoord.xy); vec3 p = (vec3(id & 15, (id.x >> 4) + 4*(id.y >> 4)) + 0.5)/16.0; float m = 0.0, node = 0.5/float(textureSize(gas, 0).x);
      for (int k = 0; k < 8 && max3(abs(fract(p - about + 0.5) - 0.5)) < within; k++){
        vec3 s = vec3(0); m = 0.0;
        for (int i = 0; i < 125; i++){ vec3 d = vec3(i % 5 - 2, i/5 % 5 - 2, i/25 - 2)*0.0125; float w = sq(textureLod(gas, p + d + node, 0.0).r); s += d*w; m += w; }
        p += s/max(m, 1e-6);
      }
      o = vec4(fract(p), m);
    }`);
  // The best of 64 galaxies each: bright, and close to `about`.
  const choose = E.shader('web.choose', `
    #include <web-galaxy>
    uniform vec3 about; out vec4 o;
    void main(){
      int first = 64*(int(gl_FragCoord.x) + 64*int(gl_FragCoord.y)); o = vec4(0);
      for (int k = 0; k < 64; k++){
        int i = candidate(first + k); vec3 x = vec3(texelFetch(posTex, home(i), 0).xyz)*U2F, d = fract(x - about + 0.5) - 0.5;
        float w = shine(i, x, 1.0)*brightness(i)*exp(-dot(d, d)/sq(0.003)); if (w > o.w) o = vec4(x, w);
      }
    }`);
  // How many particles of two universes differ in a single bit of position or momentum: each texel counts for 1/4096 of them.
  const compare = E.shader('web.compare', `
    uniform highp usampler2D posTex, momTex, posTex2, momTex2; out vec4 o;
    void main(){
      ivec2 block = textureSize(posTex, 0)/64; int differ = 0;
      for (int i = 0; i < 512 && i < block.x*block.y; i++){
        ivec2 p = ivec2(gl_FragCoord.xy)*block + ivec2(i % block.x, i/block.x);
        if (any(notEqual(texelFetch(posTex, p, 0).xyz, texelFetch(posTex2, p, 0).xyz)) || any(notEqual(texelFetch(momTex, p, 0).xyz, texelFetch(momTex2, p, 0).xyz))) differ++;
      }
      o = vec4(differ, 0, 0, 1);
    }`);
  // How uneven matter is: each texel averages ρ² over 64 places in the box.
  const measure = E.shader('web.measure', `
    uniform highp sampler3D gas; out vec4 o;
    void main(){
      int every = textureSize(gas, 0).x/64; float s = 0.0;
      for (int i = 0; i < 64; i++){ float r = texelFetch(gas, ivec3(ivec2(gl_FragCoord.xy), i)*every, 0).r; s += r*r; }
      o = vec4(s/64.0);
    }`);
  const develop = E.shader('web.develop', `                  // finished picture → linear light, averaged down
    #include <color>
    out vec4 o; uniform sampler2D src; uniform int over;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy)*over; vec3 s = vec3(0);
      for (int y = 0; y < over; y++) for (int x = 0; x < over; x++) s += toLinear(texelFetch(src, p + ivec2(x, y), 0).rgb);
      o = vec4(s/float(over*over), 1);
    }`);

  /* ── lettering ──────────────────────────────────────────────────────────── */
  // EX NIHILO: sixteen straight strokes and an ellipse, as one table of position and direction by arc length. Cap height 1, centred on the origin.
  const lettering = n => {
    const bar = [0, 0, 0, 1], glyphs = {                    // width, then strokes from x, y to x, y
      E: [0.5, bar, [0, 1, 0.5, 1], [0, 0.51, 0.43, 0.51], [0, 0, 0.5, 0]], H: [0.7, bar, [0.7, 0, 0.7, 1], [0, 0.51, 0.7, 0.51]],
      N: [0.74, bar, [0, 1, 0.74, 0], [0.74, 0, 0.74, 1]], X: [0.68, [0, 0, 0.68, 1], [0, 1, 0.68, 0]], L: [0.46, bar, [0, 0, 0.46, 0]], I: [0, bar], O: [1.02],
    };
    let x = 0; const pens = [];
    for (const ch of 'EX NIHILO') {
      if (ch === ' ') { x += 0.62; continue; }
      const [w, ...lines] = glyphs[ch], left = x; x += w + 0.54;
      for (const [a, b, c, d] of lines) pens.push([Math.hypot(c - a, d - b), f => [left + lerp(a, c, f), lerp(b, d, f)]]);
      if (ch === 'O') pens.push([TAU * w / 2, f => [left + w / 2 * (1 + Math.cos(TAU * f)), 0.5 + w / 2 * Math.sin(TAU * f)]]);
    }
    const mid = (x - 0.54) / 2, total = pens.reduce((s, p) => s + p[0], 0), table = new Float32Array(n * 4);
    for (let i = 0, k = 0, done = 0; i < n; i++) {
      const s = (i + 0.5) / n * total; while (s > done + pens[k][0]) done += pens[k++][0];
      const [length, at] = pens[k], f = (s - done) / length, step = total / n / length, p = at(f), a = at(f - step / 2), b = at(f + step / 2);
      table.set([p[0] - mid, p[1] - 0.5, b[0] - a[0], b[1] - a[1]], 4 * i);
    }
    return table;
  };

  /* ── staging ────────────────────────────────────────────────────────────── */
  const NODE = [80.1, 96.4, 12.1];                          // the heaviest node of this universe today, Mpc/h
  const WIDE = Math.tan(19 * Math.PI / 180) * 2.2;          // half-width of the view at unit distance: the lens is fixed by width, so film bars crop instead of zooming
  const BANG = 2, SHUTTER = 0.02;
  const kelvin = t => 700 + 820 * Math.exp(-0.4 * (t - BANG));                                // of the sky. Below about 800 K nothing is seen to glow (Draper 1847)
  const lnA = path([[2, A_START], [8, 0.065], [12, 0.33], [16, 0.5], [22, 0.75], [28.2, 1]].map(([t, a]) => [t, Math.log(a)]));
  const TODAY = 28.2;                                       // from here on the universe stands still, for the length of a dive
  // Down a chain of clusters towards the heaviest one: wide at first, then along the filament, over the last knot before it, and in.
  const eyeAt = path([
    [2, [150.5, 111.5, 1.5]], [8, [147.0, 110.6, 3.0]], [12, [140.5, 108.6, 5.0]], [16, [125.0, 105.4, 7.0]],
    [20, [106.0, 102.4, 10.5]], [22, [98.7, 101.2, 13.4]], [24, [93.4, 100.4, 15.1]], [26, [89.9, 99.9, 16.1]], [28, [87.5, 99.4, 16.6]], [30, [86.6, 99.2, 16.7]],
  ]);
  const aimAt = path([[2, [92.3, 98.2, 2.1]], [8, [92.3, 98.2, 2.1]], [14, [88.0, 97.7, 5.6]], [20, [81.5, 96.8, 11.0]], [24, [80.1, 96.4, 12.1]]]);
  // Logarithm of what is left of the distance.
  const plunge = path([
    [23, 0], [25, -0.07], [26, -0.22], [27, -0.46], [28, -0.78], [28.6, -1.08], [29.2, -1.62], [29.6, -2.27], [30, -3.1], [30.5, -3.95], [31, -4.5], [32, -5.3],
  ]);
  const HERO = { eye: [122.9, 109.9, 29.2], target: [80, 97, 12] };  // the view the network of act 9 learns to draw, and the one the coda opens on

  let sim, player, stroke, climbers, sheet = null;           // on the GPU
  let seed = SEED, evolved = false, direction = 1, lastPart = '';                            // evolved: the universe is as old as ours
  let uneven = Infinity, contrast = 1, since = 0;            // rms density contrast as measured; the one the eye has adapted to; seconds since it was measured
  let lost = null, rest = 0;                                 // particles not back at their start after a run backwards, if there was one; seconds until time turns round
  let node = null, pick = null, gaze = NODE, ink = 40, well = [0, 0, 0], rule = null;          // pick: the galaxy we end up in; ink: clock of the letters; rule: the line under them

  const makeSheet = (W, H) => ({
    W, H, atlas: E.target({ w: W, h: H + (H >> 1), fmt: 'rgba16f' }), back: E.target({ w: W >> 2, h: H >> 2, fmt: 'rgba16f' }), fire: E.target({ w: W >> 1, h: H >> 1, fmt: 'rgba16f' }),
    levels: range(LEVELS - 1).map(i => E.target({ w: Math.max(1, W >> i + 1), h: Math.max(1, H >> i + 1), fmt: 'rgba16f' })),
    free() { [this.atlas, this.back, this.fire, ...this.levels].forEach(t => t.free()); },
  });
  const lens = (shot, W, H) => E.camera({ fov: Math.min(100, 2 * Math.atan(WIDE * H / W) * 180 / Math.PI), near: 0.1, far: 400, ...shot }, W, H);
  // The page the letters are written on, square to the camera that will read them.
  const pageFor = ({ eye, target }) => {
    const fwd = V.norm(V.sub(target, eye)), right = V.norm(V.cross(fwd, [0, 1, 0])), up = V.cross(right, fwd), k = PAGE.cap;
    return { fwd, right, up, pageAt: V.mad(eye, fwd, PAGE.away), page: new Float32Array([...V.mul(right, k), ...V.mul(up, k), ...V.mul(fwd, -k)]) };
  };

  // Everything a shot can set, at rest. The names are those of the uniforms above, except web and fog (light of the threads and of the gas) and bloom.
  const STILL = {
    hot: 1.9e-4, melt: [24, 6], web: 1.8, fog: 1.8, silk: 1, onset: 3.75, sharp: 2, faint: 0.3, hue: 13.5, squeeze: 5, focus: 46, aperture: 0.012, bloom: 0.08,
    flash: [0, 1], wall: [0, 0, 0], hub: [0, 0, 0], spread: [1, 1], front: 1, ember: 0, ripple: 1, stars: 30, pick: [0, 0, 0, 0], hero: 0,
    pen: 0, gleam: 99, morph: [0, 0], fall: [0, 0], page: new Float32Array(9), pageAt: [0, 0, 0], rule: [0, 0, 0, 0], kindled: [0, 0],
  };
  const LETTERS = { squeeze: 4, bloom: 0.2 };             // strokes burn white; the web needs a firmer hand
  // The eye adapts. What counts as dense follows the ripples of the day, and while there are no nodes yet to light the gas it is helped to shine. Close to
  // a cluster, the web is dimmer and more violet than its golden haze, and before its galaxies are large enough to stand out in there, they are brighter.
  const adapted = (light, dist, rms = player.rms) => {
    const w = Math.sqrt(Math.log(1 + rms ** 2)), even = 1 - smooth(0.24, 0.77, rms);
    const stars = light / STILL.web * 6 * Math.max(1, dist / 8.5) ** 1.2 * (1 + 6 * smooth(3, 10, dist) * smooth(20, 12, dist));
    light *= (1 + 3 * even) * (1 - 0.2 * smooth(24, 6, dist));
    return { web: light, fog: light, stars, focus: dist, onset: Math.exp(1.2 * w), sharp: 2.2 / w, hue: lerp(STILL.hue + 4.5 * smooth(8, 3, dist), 7, even) };
  };

  const draw = (out, sheet, shot) => {
    const o = { ...STILL, ...shot }, { W, H, atlas, back, fire, levels } = sheet, cam = lens(o, W, H), each = 4 / sim.sites, burning = o.wall[2] > 0;      // each: light per particle
    const [posTex, momTex] = sim.body.r.tex, look = {
      ...cam.u, ...o, ...sim.mesh, posTex, momTex, lag: player.lag, focal: H / 2 / Math.tan(cam.fov / 2),
      centre: V.mad(cam.eye, cam.fwd, 0.45 * BOX), gas: sim.gas, before: sim.before, ...player.blend, screen: [W, H], uBlue: E.blueNoise, uFrame: E.frame % 64,
    };
    if (burning) E.pass(plasma, { ...look, steps: [18, 22, 40, 56][E.q] }, fire);
    else {
      const uBefore = lens(o.was || o, W, H).vp;
      E.points(strands, {
        ...look, uBefore, stroke, well, ink, spacing: Math.min(o.silk, 1) * 1.6 * BOX / 64 / Math.cbrt(sim.sites), gain: 6e-3 * o.web * each, pen: 3e-5 * o.pen * each,
      }, sim.count * 4, atlas, { mode: 'lines', blend: 'add', clear: true });
      if (o.stars > 0) E.points(galaxies, { ...look, uBefore }, 262144, atlas, { blend: 'add' });
      // From the coarsest level down, each one adds the enlarged sum of those above it. The first has none: it is given any texture.
      for (let i = LEVELS - 1; i > 0; i--) {
        const to = levels[i - 1], last = i === LEVELS - 1;
        E.pass(collapse, { atlas, coarse: levels[last ? 0 : i], corner: [W * (1 - 2 / 2 ** i), H], last }, to);
      }
      if (o.fog > 0) E.pass(haze, { ...look, gain: 6e-3 * o.fog, steps: [48, 48, 96, 128][E.q] }, back);
      else E.begin(back, { clear: true });
    }
    E.pass(compose, { ...look, atlas, coarse: levels[0], back: burning ? fire : back }, out);
  };

  // The quick way to a given day: big steps, all at once.
  const evolve = (to, n) => { sim.universe(seed, A_START); player.cosmos = today; player.gravity = 1; player.reset(A_START); player.run(to, n); };
  const ensureEvolved = () => { if (evolved) return; seed = SEED; evolve(1, 70); evolved = true; };
  // The heaviest node of all, or the heaviest one near where we expect it.
  const locate = async expected => {
    E.pass(climb, { gas: sim.gas, about: V.mul(expected || NODE, 1 / BOX), within: expected ? 0.15 : 1 }, climbers);
    const d = await E.readAsync(climbers); let best = 0, at = null;
    for (let i = 0; i < d.length; i += 4) {
      const p = [0, 1, 2].map(j => expected ? expected[j] + BOX * wrap(d[i + j] - expected[j] / BOX) : d[i + j] * BOX);
      if (d[i + 3] > best && (!expected || V.dist(p, expected) < 12)) { best = d[i + 3]; at = p; }
    }
    return at;
  };
  // The galaxy to fall into: a bright one next to the middle of the node. Its place, and its light in units of a galaxy like ours.
  const chooseNear = async at => {
    E.pass(choose, { ...sim.mesh, posTex: sim.body.r.tex[0], gas: sim.gas, before: sim.gas, fresh: 1, about: V.mul(at, 1 / BOX) }, climbers);
    const d = await E.readAsync(climbers); let best = 0;
    for (let i = 4; i < d.length; i += 4) if (d[i + 3] > d[best + 3]) best = i;
    const away = [0, 1, 2].map(j => BOX * wrap(d[best + j] - at[j] / BOX));
    return d[best + 3] > 0 ? [...V.add(at, away), d[best + 3] * Math.exp(V.dot(away, away) / 0.09)] : [...at, 1];
  };
  // Run all the way back, is every particle where it was? Makes the first instant once more from its seed and counts the particles that are not exactly there.
  const prove = async () => {
    sim.universe(seed, A_START); const [posTex, momTex] = sim.body.r.tex, [posTex2, momTex2] = sim.body.w.tex;
    E.pass(compare, { posTex, momTex, posTex2, momTex2 }, climbers); sim.body.swap(); player.again();
    const d = await E.readAsync(climbers); lost = 0; for (let i = 0; i < d.length; i += 4) lost += d[i];
  };
  const face = d => { direction = d; rest = 0; scene.actions[0].label = d > 0 ? 'Run it backwards' : 'Run it forwards'; };

  const OPENING = { eye: eyeAt(0), target: aimAt(0) }, FIRST = pageFor(OPENING);         // the film explodes out of the middle of the first page
  // The last flight begins as the picture the network has learned: towards the heaviest node, past its neighbour, under the threads round it, and up to
  // the widest view of the film. There the page is.
  const roundAt = path([
    [0, HERO.eye], [1, [116.6, 105.4, 16.3]], [2, [109.5, 102.2, 3.4]], [3, [101.9, 95.7, -2.1]], [4, [93.4, 89.7, -7.1]], [5, [85.4, 90.2, -14.1]], [6, [85.9, 98.2, -24.6]],
    [7, [91.9, 108.7, -34.1]], [8, [99.4, 117.7, -43.1]], [9, [106.9, 126.2, -51.6]], [10, [112.1, 131, -56.9]], [11, [112.9, 131.7, -59.8]], [13, [113, 131.8, -60.3]],
  ]);
  const backAt = path([
    [0, HERO.target], [1, [80, 96.2, 11.3]], [2, [79.5, 95.3, 10.6]], [3, [78.4, 94.7, 10.2]], [4, [76.5, 94.2, 10.7]], [5, [75.6, 93.8, 12.3]], [6, [79.7, 93.1, 13.1]],
    [7, [84.7, 92.5, 13.5]], [8, [85.7, 92.1, 13.2]], [9, [83.3, 92.3, 12]], [10, [84.7, 98.1, 2]], [11, [94.5, 110.4, -19.1]], [13, [108.5, 126.9, -50.3]],
  ]);
  // How nodes look on the way, as [melt, melt, stars, hot]. In here they open into swarms of galaxies while still far away: first the neighbour, which flies past
  // the lens at 2.8 s, then the heaviest one.
  const FAR = [...STILL.melt, STILL.stars, STILL.hot], NEAR = [34, 10, 360, STILL.hot], INSIDE = [66, 20, 800, 1.5 * STILL.hot];
  const openAt = path([[0, FAR], [1, NEAR], [2.4, NEAR], [3.3, INSIDE], [6.2, INSIDE], [8.5, FAR]]);
  const END = pageFor({ eye: roundAt(13), target: backAt(13) }); END.pageAt = V.mad(END.pageAt, END.up, PAGE.rise);
  // A reader's eye that never quite holds still, so that the depth of the letters shows.
  const sway = ({ pageAt, fwd, right, up }, k) => {
    const pan = k * 0.13 * Math.sin(ink * 0.13), tilt = k * 0.05 * Math.sin(ink * 0.17 + 1), target = V.mad(pageAt, up, -PAGE.rise);
    return { target, eye: V.add(target, V.rot(V.rot(V.mul(fwd, -PAGE.away), up, pan), right, tilt)) };
  };
  // The cursor is a gentle gravity well in the plane of the letters.
  const attract = (s, strength) => {
    const { x, y, moved } = E.input, reach = PAGE.away * WIDE / PAGE.cap, k = 1 - Math.exp(-3.5 * s.dt);
    const to = [x * reach, y * reach * s.H / s.W - PAGE.rise / PAGE.cap, moved ? strength : 0]; well = well.map((v, i) => lerp(v, to[i], k));
  };
  // Where the line that the page draws under the title lies on the page of the letters: both ends, as this camera sees them.
  const under = ({ half, y }, { eye, fwd, u: { uCamX, uCamY } }) => [-half, half].flatMap(x => {
    const ray = V.mad(V.mad(fwd, uCamX, x), uCamY, y), far = V.dot(V.sub(FIRST.pageAt, eye), FIRST.fwd) / V.dot(ray, FIRST.fwd), at = V.sub(V.mad(eye, ray, far), FIRST.pageAt);
    return [V.dot(at, FIRST.right) / PAGE.cap, V.dot(at, FIRST.up) / PAGE.cap];
  });

  const scene = {
    lit: Infinity,                                          // when the light runs through the letters: as soon as the film can begin
    controls: [
      { id: 'gravity', label: 'Gravity', min: -2, max: 5, step: 0.1, value: 1, unit: 'G' },
      { id: 'lambda', label: 'Dark energy', min: 0, max: 0.95, step: 0.01, value: COSMOS.l, unit: 'ΩΛ' },
      { id: 'speed', label: 'Speed of time', min: 0, max: 4, step: 0.05, value: 1, unit: '×' },
      { id: 'light', label: 'Exposure', min: 0.2, max: 4, step: 0.05, value: 1, unit: '×' },
      { id: 'silk', label: 'Thread length', min: 0, max: 3, step: 0.05, value: 1, unit: '×' },
      { id: 'focus', label: 'Depth of field', min: 0, max: 1, step: 0.01, value: 0.2 },
    ],
    actions: [
      { id: 'reverse', label: 'Run it backwards', run: () => face(-direction) },
      { id: 'seed', label: 'New universe', run() {
        const mine = ++seed; face(1); evolve(0.5, 48); node = null; locate().then(p => { if (seed === mine) node = p; });
      } },
    ],
    about: {
      title: 'Gravity', eq: '∇²φ = 4πG a² ρ̄ δ',
      text: `${['A quarter of a million', 'Half a million', 'A million', 'Two million'][E.q]} particles start almost evenly spread, with ripples as strong as those `
        + 'measured in the young universe, smoothed over seven million light years. Gravity does the rest. Ten times a second the particles are weighed on a '
        + 'mesh, the mesh is solved for its gravity with a 3D Fourier transform, and every particle is moved. How it glows is our choice: threads follow the '
        + 'filaments, golden haze marks hot gas, and some of the particles in it stand for galaxies, whose looks are drawn by lot. The fire at the start has '
        + 'far too much contrast: a typical ripple changes its temperature by 25%, in the young universe it was about one part in 100,000. The arithmetic is exact in '
        + 'both directions. Run it backwards, and at the first instant the particles that are not back in the very place they started from are counted.',
      refs: [
        'Hockney & Eastwood 1988, Computer Simulation Using Particles', 'Quinn et al. 1997, Time stepping N-body simulations',
        'Bardeen, Bond, Kaiser & Szalay 1986, The statistics of peaks of Gaussian random fields',
        'Levesque & Verlet 1993, Molecular dynamics and time reversibility',
      ],
    },
    post: { exposure: 1, bloom: STILL.bloom, bloomSpread: 0.75, grain: 0.012, ca: 0 },

    *init() {
      sim = makeSim(TIER); player = makePlayer(sim); yield 0.4;
      stroke = E.tex({ w: 2048, h: 1, fmt: 'rgba32f', filter: 'nearest', data: lettering(2048) });
      climbers = E.target({ w: 64, h: 64, fmt: 'rgba32f', filter: 'nearest' }); yield 0.8;
      sim.universe(SEED, A_START); player.reset(A_START);
      locate(NODE); chooseNear(NODE);                       // the rehearsal at load stops short of the dive, which would then have to wait for the driver twice
    },
    resize(W, H) { sheet?.free(); sheet = makeSheet(W, H); },
    enter({ part }) {
      if (part === 'title' || part === 'main' && lastPart !== 'title') ink = 40;            // from the title into the film the dust drifts on
      seed = SEED; player.cosmos = today; player.gravity = 1; lost = null; uneven = Infinity;
      if (part === 'main') {
        evolved = false; node = pick = rule = null; sim.universe(SEED, A_START); player.reset(A_START);
        player.next = (a, j) => Math.exp(lnA(BANG + (j + 1) / RATE));
      } else if (part === 'coda') {
        ensureEvolved(); player.next = a => a * 1.004;
      } else if (part === 'free') {
        evolved = false; face(1); evolve(0.5, 48); node = gaze = NODE; contrast = player.rms;
        // Quickly out of the dark, and ever more slowly into the future.
        player.next = a => a * Math.exp(lerp(0.067, 0.01, smooth(0.15, 0.5, a)) / (1 + (a / 1.6) ** 3));
      }
      lastPart = part;
    },
    frame(out, s) {
      ink += s.dt; const shot = scene[s.part](s.t, s); scene.post.bloom = shot.bloom ?? STILL.bloom;
      draw(out, sheet, shot);
    },

    title(t, s) {
      attract(s, 1);
      return { ...FIRST, gleam: 9 * clamp(1.25 * (t - scene.lit) - 1, -1, 1), ...sway(FIRST, 1), ...LETTERS, web: 0, fog: 0, stars: 0, morph: [1, 1], pen: smooth(0, 2.5, t), focus: PAGE.away, aperture: 0.02 };
    },
    main(t, s) { return t < BANG ? scene.collapse(t, s) : scene.expand(t, s); },
    // 0–2 s: the letters fall into a point, while the camera comes to rest in front of it.
    collapse(t, s) {
      const u = t / BANG, settle = smooth(0, 1, u), { eye, target } = sway(FIRST, 1); attract(s, 0); player.prepare(u);
      if (E.overlay && !rule) rule = under(E.overlay.layout(innerWidth, innerHeight).rule, lens({ ...FIRST, eye, target }, s.W, s.H));
      return {
        ...(rule && { rule, kindled: [0.05, 0.02 + 2.4 * smooth(0, 0.35, u)] }),
        ...FIRST, ...LETTERS, eye: mix3(eye, OPENING.eye, settle), target: mix3(target, FIRST.pageAt, settle), focus: PAGE.away, aperture: 0.02,
        web: 0, fog: 0, stars: 0, morph: [1, 1], pen: 1, fall: [u - SHUTTER / BANG, u], flash: [40 * u ** 8, 2e4],
      };
    },
    // 2–32 s: the bang, the plasma, the dark, the web, and into a galaxy in its heaviest node.
    expand(t, s) {
      // A ball of fire bursts out of the point. It slows down as it grows, and passes the camera after 0.28 s. seen: its size in the picture, squared.
      const x = t - BANG, front = PAGE.away * (Math.max(x, 1e-5) / 0.28) ** 0.65, sine = Math.min(0.95, front / PAGE.away);
      const seen = (sine * s.W / s.H / WIDE / 4) ** 2 / (1 - sine ** 2);
      // size: how far the fire inside has come. It grows like the square root of time, as space does while light outweighs matter, but not from nothing: the
      // cells rushing past would flicker more than is safe for photosensitive viewers (tools/flash.mjs counts).
      const size = y => Math.sqrt(1 - Math.exp(-0.9 * (y + 0.3) - 0.35 * (y + 0.3) ** 2));
      // White-hot at first, then fire that dies to embers and to nothing. It is helped a little at 0.36 s, when mostly dark cells fill the view.
      const fire = (0.05 + 0.025 * Math.exp(-(((x - 0.36) / 0.2) ** 2))) * (1 - 0.75 * smooth(1.2, 3, x)) * (1 - smooth(2, 5.2, x));
      player.seek((Math.min(t, TODAY) - BANG) * RATE); evolved = t > TODAY + 1;              // the coda goes on from here
      if (t > 22 && !node) { node = NODE; locate(NODE).then(p => { node = p || NODE; }); }
      if (t > TODAY + 0.1 && !pick) { pick = [...node, 1]; chooseNear(node).then(p => { pick = p; }); }
      const off = V.mul(V.sub(node || NODE, NODE), smooth(23, 27, t)), aim = t => mix3(V.add(aimAt(t), off), pick || NODE, smooth(29, 29.9, t));
      const view = t => { const target = aim(t); return { target, eye: E.orbit(V.mad(target, V.sub(eyeAt(t), aimAt(t)), Math.exp(plunge(t))), target) }; };
      const shot = view(t), look = adapted(STILL.web * smooth(6.7, 11.2, t) ** 1.5 * (1 + 0.06 * s.m.kick), V.dist(shot.eye, shot.target));
      return {
        ...shot, was: view(t - 0.5 * SHUTTER), ...look, focus: lerp(look.focus, 46, smooth(28, 29, t)), stars: look.stars * smooth(14, 18, t),
        flash: [36 * Math.exp(-x / 0.02) + 4 * Math.exp(-((x / 0.15) ** 2)), 1 / (seen + 5e-5)], wall: [5 + 14 * x, kelvin(t), fire],                // a glow runs ahead of it
        hub: FIRST.pageAt, spread: [size(x - SHUTTER), size(x)], front, ember: 2.4 - 16 * x, ripple: player.rms,
        ...(t > 29 && { pick, hero: lerp(10, 3, smooth(29, 30.6, t)) }),
      };
    },
    // The picture the network has learned opens. Round the heaviest node and out, until the web lets go and gathers into the words it came from.
    coda(t, s) {
      if (t > 0 && t < 14) player.seek(player.clock + s.dt * RATE * 0.5);                   // until the last of the web has gone into the words
      attract(s, smooth(13, 15, t));
      const view = t => {
        const { eye, target } = t < 13 ? { eye: roundAt(t), target: backAt(t) } : sway(END, smooth(13, 22, t));
        return { target, eye: E.orbit(eye, target), up: mix3([0, 1, 0], END.up, smooth(10, 13, t)) };
      };
      const shot = view(t), read = smooth(11, 13.2, t), fly = x => clamp((x - 8.5) / 5.4), [far, near, stars, hot] = openAt(t);
      const light = STILL.web * (1 + 0.06 * s.m.kick * smooth(0, 2, t) + 0.25 * smooth(8, 10, t) + 0.5 * s.m.hit);      // swells with the drums, and the last chord lights it up
      return {
        ...END, ...shot, was: view(t - 0.5 * SHUTTER), focus: V.dist(shot.eye, shot.target), aperture: lerp(STILL.aperture, 0.004, smooth(8, 10, t)),
        web: light, fog: light * (1 - smooth(9, 11.5, t)) ** 2, melt: [far, near], hot, stars: stars * (1 - smooth(8, 9.5, t)),
        morph: [fly(t - 4 * SHUTTER), fly(t)], pen: 1.5 + (t < 13.5 ? 0 : 2 * Math.exp(-3 * (t - 13.5))), squeeze: lerp(STILL.squeeze, LETTERS.squeeze, read), bloom: lerp(STILL.bloom, LETTERS.bloom, read),
      };
    },
    free(t, s) {
      const c = scene.c, matter = 1 - c.lambda;             // space stays flat
      player.cosmos = c.lambda === COSMOS.l ? today : background(matter, c.lambda); player.gravity = c.gravity * matter / COSMOS.m;
      if (player.clock > 20) lost = null;
      if (rest <= 0) player.seek(player.clock + direction * c.speed * s.dt * RATE); else if ((rest -= s.dt) <= 0) face(1);
      if (!player.clock && direction < 0 && rest <= 0) { rest = 3; prove(); }                 // back at the beginning: check, wait, turn round
      gaze = mix3(gaze, node || gaze, 1 - Math.exp(-3 * s.dt));
      const eye = E.orbit(V.add(gaze, V.rot([43, 13, 17], [0, 1, 0], 0.03 * t)), gaze);
      // Linear theory does not see the nodes burst when gravity pushes, so here contrast is measured as well, three times a second. Where there are
      // nodes, 0.6 of it is no less than linear theory has, and changes nothing.
      if ((since += s.dt) > 0.3) {
        since = 0; E.pass(measure, { gas: sim.gas }, climbers);
        E.readAsync(climbers).then(d => { let sum = 0; for (let i = 0; i < d.length; i += 4) sum += d[i]; uneven = Math.sqrt(Math.max(0, sum / (d.length / 4) - 1)); });
      }
      contrast = lerp(contrast, Math.min(player.rms, 0.6 * uneven), 1 - Math.exp(-3 * s.dt));
      const silk = c.silk * smooth(0, 10, player.clock);    // at the very start, the bare lattice
      return { eye, target: gaze, ...adapted(STILL.web * c.light, V.dist(eye, gaze), contrast), melt: [28, 13], silk, aperture: 1.5 * c.focus ** 3 };
    },

    ready: () => evolved,
    // The first frame of the coda as a finished picture in linear light: what the network of act 9 is asked to learn. Drawn large, then averaged down.
    snapshot(w, h) {
      ensureEvolved(); const over = Math.max(1, Math.round(1408 / w)), W = w * over, H = h * over;
      const big = makeSheet(W, H), hdr = E.target({ w: W, h: H }), print = E.target({ w: W, h: H, fmt: 'rgba8', filter: 'nearest' }), result = E.target({ w, h });
      draw(hdr, big, HERO); E.post.run(hdr, { ...E.postDefaults, ...scene.post, bloom: STILL.bloom, grain: 0 }, { out: print });
      E.pass(develop, { src: print, over }, result); [big, hdr, print].forEach(x => x.free());
      return result;
    },
    facts({ part, t }) {
      // While the plasma glows the clock shows the time that goes with its temperature. In the dark it runs on to that of the first threads.
      const young = part === 'main' && t < 8, glow = CMB / kelvin(t), a = young ? glow * (player.a / glow) ** smooth(7, 8, t) : player.a;
      const age = young ? ageOfGlow(a) : player.cosmos.age(a), ahead = age - player.cosmos.age(1), count = sim.count.toLocaleString('en-US');
      const span = x => x < 1 ? `${(1e3 * x).toPrecision(3)} million years` : `${x.toFixed(2)} billion years`, facts = [`${count} particles`, `${sim.N}³ FFT gravity`];
      if (part === 'free' && lost !== null) return [...facts, `${lost.toLocaleString('en-US')} of ${count} are out of place`];
      return [...facts, young ? `sky at ${Math.round(CMB / a).toLocaleString('en-US')} K` : a > 1.0005 ? `today + ${span(ahead)}` : `z = ${Math.abs(1 / a - 1).toFixed(2)}`, span(age)];
    },
  };

  /* ── tests ──────────────────────────────────────────────────────────────── */
  const bench = tier => async f => { const sim = makeSim(tier), player = makePlayer(sim); try { return await f(sim, player); } finally { sim.free(); } };
  const small = bench({ N: 64, sites: 1 }), ours = bench(TIER);                             // ours: mesh, particles and lattice of the film
  const coarse = 128 / TIER.N;                              // phones make do with cells twice as large, and that makes the errors of a mesh about twice as large
  const integers = ({ w, h, f }, i) => {                    // a whole integer attachment, unrounded
    const gl = E.gl, out = new Uint32Array(w * h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.readBuffer(gl.COLOR_ATTACHMENT0 + i);
    gl.readPixels(0, 0, w, h, gl.RGBA_INTEGER, gl.UNSIGNED_INT, out); gl.readBuffer(gl.COLOR_ATTACHMENT0);
    return out;
  };
  // f(x, y, z, i) for every cell of the mesh, where i is its place in an array of the mesh texture.
  const cellAt = ({ N, mesh: { tiles } }, x, y, z) => 4 * (x + N * (z % tiles) + N * tiles * (y + N * Math.floor(z / tiles)));
  const everyCell = (sim, f) => { const { N } = sim; for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) f(x, y, z, cellAt(sim, x, y, z)); };
  // Displace the particles by the field that f(x, y, z) gives, positions in units of the box.
  const displace = (sim, f, growth, rate) => {
    const { N } = sim, field = new Float32Array(N ** 3 * 4);
    everyCell(sim, (x, y, z, i) => field.set(f(x / N, y / N, z / N), i));
    sim.grid.r.t.upload(field); sim.place(growth, rate);
  };
  // Where particle i started, as `lattice` above has it, and where it is now, both in units of the box.
  const startOf = ({ sites, body }, i) => {
    const w = body.r.w, x = i % w, y = Math.floor(i / w), u = x & 511, s = (x >> 9 & 1) + 2 * (y >> 9) + 4 * (x >> 10);
    const site = sites === 2 ? [s, s, s] : sites === 4 ? [(s ^ s >> 1) & 1, s & 1, s >> 1] : [s & 1, s >> 1 & 1, s >> 2];
    return [u & 63, y & 63, (u >> 6) + 8 * ((y & 511) >> 6)].map((v, j) => (2 * v + site[j]) / 128);
  };
  const placeOf = ({ N }, X, i) => [0, 1, 2].map(j => X[4 * i + j] / 2 ** 32 - 0.5 / N);
  // One plane wave ψ = A n sin(2πn·q)/n², growing mode only, evolved to `end`. Returns the rms error against D(a)ψ over the rms of D(a)ψ, and the measured growth.
  const wave = async (sim, player, n, A, end, steps) => {
    const psi = q => V.mul(n, A * Math.sin(TAU * V.dot(n, q)) / V.dot(n, n)), a = A_START, growth = today.D(end); let err = 0, tot = 0, dot = 0;
    displace(sim, (...q) => psi(q), today.D(a), a ** 3 * today.H(a) * today.dD(a)); player.reset(a);
    for (let i = 2; i <= steps; i += 2) {                   // two steps at a time: the picture goes on meanwhile
      player.run(a * (end / a) ** (i / steps), 2); await new Promise(requestAnimationFrame);
    }
    const X = integers(sim.body.r, 0);
    for (let i = 0; i < sim.count; i += 7) {                // every seventh particle is plenty
      const q = startOf(sim, i), d = V.sub(placeOf(sim, X, i), q).map(wrap), e = V.mul(psi(q), growth);
      err += V.dist(d, e) ** 2; tot += V.dot(e, e); dot += V.dot(d, e);
    }
    return { error: Math.sqrt(err / tot), growth: dot / tot * growth / today.D(a) };
  };
  // Growth in a flat universe with dark energy, in closed form: a ₂F₁(1/3, 1; 11/6; −a³ΩΛ/Ωₘ), summed after a Pfaff transformation.
  const closedForm = a => {
    const z = -(a ** 3) * COSMOS.l / COSMOS.m, w = z / (z - 1); let term = 1, sum = 1;
    for (let n = 0; n < 200; n++) sum += term *= (1.5 + n) / (11 / 6 + n) * w;
    return a * sum / (1 - z);
  };
  scene.tests = [
    {
      name: '3D FFT against a direct sum', source: 'Definition of the discrete Fourier transform, in double precision', unit: 'relative rms', expect: 0, abs: 2e-6,
      run: () => ours(sim => {
        const { N } = sim, r = rng(3), f = new Float32Array(N ** 3 * 4).map(() => r() - 0.5); let err = 0, tot = 0;
        sim.grid.r.t.upload(f); sim.forward(); const F = E.read(sim.grid.r);
        for (const k of [[1, 0, 0], [0, 3, 0], [31, 2, 17], [N / 2 + 1, N - 1, 9]]) {
          let re = 0, im = 0; const at = cellAt(sim, ...k);
          everyCell(sim, (x, y, z, i) => {
            const t = -TAU * ((k[0] * x + k[1] * y + k[2] * z) % N) / N, c = Math.cos(t), s = Math.sin(t);
            re += f[i + 2] * c - f[i + 3] * s; im += f[i + 2] * s + f[i + 3] * c;
          });
          err += (F[at + 2] - re) ** 2 + (F[at + 3] - im) ** 2; tot += re * re + im * im;
        }
        return Math.sqrt(err / tot);
      }),
    }, {
      name: 'Zel’dovich pancake: error in particle positions', source: 'Zel’dovich 1970: exact until the sheets cross, at a = 0.85 here; compared at a = 0.7',
      unit: 'of the displacement', expect: 0, abs: 0.01 * coarse,
      run: () => ours(async (sim, player) => (await wave(sim, player, [1, 0, 0], -1 / (TAU * today.D(0.85)), 0.7, 30)).error),
    }, {
      name: 'Growth of a ripple since a = 0.02', unit: '×', expect: closedForm(1) / closedForm(A_START), tol: 0.005 * coarse,
      source: 'a ₂F₁(1/3, 1; 11/6; −a³ΩΛ/Ωₘ), exact for a flat universe with dark energy. Half-float mass deposits cost us about 0.2%',
      run: () => ours(async (sim, player) => (await wave(sim, player, [2, 1, 1], -1 / (TAU * today.D(3)), 1, 60)).growth),
    }, {
      name: 'Size of a ball of too much matter at the moment it stops expanding', unit: 'of its comoving size at the start', expect: (9 * Math.PI ** 2 / 16) ** (-1 / 3), tol: 0.03 * coarse,
      source: 'Gunn & Gott 1972: it is then 9π²/16 times as dense as a universe of matter alone. Ours lags 2.5%, on a phone 4.6%: its lattice of particles beats with the mesh',
      run: () => ours((sim, player) => {
        const flat = background(1, 0), a = A_START, peak = 0.15 * (6 * Math.PI) ** (2 / 3); let shrunk = 0, whole = 0;                      // peak: by linear growth, at a = 1
        // Pulled in evenly up to 0.2 of the box from its centre, and less and less further out. A sharper edge would ring: the mesh has a finest wave.
        displace(sim, (...q) => { const d = q.map(x => wrap(x - 0.5)); return V.mul(d, -peak / 3 * smooth(0.5, 0.2, V.len(d))); }, a, a ** 1.5);
        player.reset(a); player.cosmos = flat; player.gravity = 1 / COSMOS.m; player.run(1, 50);
        const X = integers(sim.body.r, 0);
        for (let i = 0; i < sim.count; i += 7) {
          const q = V.sub(startOf(sim, i), [0.5, 0.5, 0.5]); if (V.len(q) > 0.15) continue;
          shrunk += V.dot(V.sub(placeOf(sim, X, i), [0.5, 0.5, 0.5]), q); whole += V.dot(q, q);
        }
        return shrunk / whole;
      }),
    }, {
      name: 'Needles: angle to the axis along which the tide squeezes least', unit: '°', expect: 0, abs: 2,
      source: 'Three crossed waves, whose tidal field is known in closed form; the median particle. What is left is mostly mass summed in half floats',
      run: () => small(sim => {
        const waves = [[1, 2, 2], [2, 1, -2], [2, -2, 1]], size = [0.06, 0.05, 0.04], off = [];
        displace(sim, (...q) => waves.reduce((s, n, k) => V.mad(s, n, -size[k] * Math.sin(TAU * V.dot(n, q)) / (9 * TAU)), [0, 0, 0]), 1, 0);
        for (const _ of sim.solve()); for (let i = 0; i < 400; i++) sim.leap(1e-3, 0, 1);    // the needles turn, the particles stay
        const P = integers(sim.body.r, 1);
        for (let i = 0; i < sim.count; i += 25) {
          const q = startOf(sim, i), squeeze = waves.map((n, k) => size[k] * Math.cos(TAU * V.dot(n, q))), [least, next] = [...squeeze].sort((a, b) => a - b);
          if (next - least < 0.02) continue;
          const u = P[4 * i + 3], x = ((u & 4095) - 2048) / 2047, y = ((u >>> 12 & 4095) - 2048) / 2047, z = 1 - Math.abs(x) - Math.abs(y);
          const fold = (a, b) => z < 0 ? (1 - Math.abs(b)) * (a < 0 ? -1 : 1) : a;                                          // unpackNeedle, as in the shader
          const needle = V.norm([fold(x, y), fold(y, x), z]); off.push(Math.acos(Math.min(1, Math.abs(V.dot(needle, waves[squeeze.indexOf(least)]) / 3))));
        }
        return off.sort((a, b) => a - b)[off.length >> 1] * 180 / Math.PI;
      }),
    }, {
      name: 'Clumpiness σ₈ of twelve random universes, the film’s own among them', expect: 0.811, tol: 0.04,
      source: 'Planck Collaboration 2018 VI: 0.811 ± 0.006. A box this small lacks the longest waves and averages 0.797, one box give or take 5%. The film’s own has 0.785',
      run: () => small(sim => {
        const { N } = sim, signed = v => v < N / 2 ? v : v - N; let sum = 0;
        for (let seed = SEED; seed < SEED + 12; seed++) {
          sim.ripples(seed); const F = E.read(sim.grid.r);
          everyCell(sim, (x, y, z, i) => {
            const c = signed(z), n2 = signed(x) ** 2 + signed(y) ** 2 + c * c, twist = 1 + c / (TAU * n2);                    // the texel holds iδ(1 + k_z/k²)
            if (n2) sum += (F[i + 2] ** 2 + F[i + 3] ** 2) / twist ** 2 * sphere(8 * Math.sqrt(n2) * TAU / BOX) ** 2;
          });
        }
        return Math.sqrt(sum / 12);
      }),
    }, {
      name: 'Net momentum after everything has collapsed', source: 'Newton’s third law', unit: 'of the total', expect: 0, abs: 1e-3,
      run: () => small((sim, player) => {
        sim.universe(1, A_START); player.reset(A_START); player.run(1, 40);
        const P = new Int32Array(integers(sim.body.r, 1).buffer), net = [0, 0, 0]; let total = 0;
        for (let i = 0; i < P.length; i += 4) { total += Math.hypot(P[i], P[i + 1], P[i + 2]); for (let j = 0; j < 3; j++) net[j] += P[i + j]; }
        return V.len(net) / total;
      }),
    }, {
      name: 'Particles not back at their exact start after 13 billion years and back', unit: `of ${(TIER.sites * 2 ** 18).toLocaleString('en-US')}`, expect: 0, abs: 0,
      source: 'Leapfrog in integer arithmetic is reversible to the last bit: Levesque & Verlet 1993',
      run: () => ours((sim, player) => {
        const state = () => [0, 1].map(i => integers(sim.body.r, i)); let lost = 0, still = 0;            // positions and momenta
        const same = (p, q, i) => [0, 1, 2].every(j => p.every((x, k) => x[4 * i + j] === q[k][4 * i + j]));
        sim.universe(1, A_START); player.reset(A_START); const start = state(); player.run(1, 40); const there = state(); player.seek(0); const end = state();
        for (let i = 0; i < sim.count; i++) { if (!same(start, end, i)) lost++; if (same(start, there, i)) still++; }
        return still > sim.count / 100 ? sim.count : lost;             // a universe that stood still would be back too
      }),
    },
  ];
  return scene;
});
