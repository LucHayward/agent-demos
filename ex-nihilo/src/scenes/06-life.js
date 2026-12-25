/* ─────────────────────────────────────────────────────────────────────────────
   ACT 6 · COPIES — a drop that divides because two equations say so

     ∂u/∂t = Du ∇²u − u v² + F (1 − u)
     ∂v/∂t = Dv ∇²v + u v² − (F + k) v

   The Gray–Scott reaction u + 2v → 3v with diffusion (Pearson 1993, there in two dimensions, here in three). A drop of v lives by eating
   u. It swells, starves in the middle, draws out into a dumb-bell and pinches in two. The chemistry alone decides where
   and how; only the first drop is laid down a little longer than it is wide. A clock decides when: k dips a little once a
   cycle. A real embryo has a clock as well, the cyclin oscillator, and its first divisions keep time.

   The cells are read from that one field. The logarithm of v is a distance, and gives the membranes; the fullest part of
   a drop is its nucleus; sunlight, and the glow it leaves in the tissue, are solved on a grid half as fine; and every
   pixel follows a ray that is bent, reflected and coloured on its way through. The rest is staging: how far out from its
   drop a membrane is drawn, the light of the nuclei and the violet of the end, the grains of yolk, the jelly around the
   embryo and what drifts in the water.

   The chemistry is measured in voxels of a 128³ grid. What is drawn lives in a ball of radius 1 inscribed in that grid.
   ───────────────────────────────────────────────────────────────────────────── */
E.scene('life', E => {
  const TIER = [
    { rays: 0.40, taps: 9, motes: 800 },                                   // rays to a pixel's width; samples in the lens; specks in the water
    { rays: 0.45, taps: 11, motes: 1500 },
    { rays: 0.70, taps: 22, motes: 2500 },
    { rays: 0.76, taps: 28, motes: 4000 },
  ][E.q];

  /* ── volumes ────────────────────────────────────────────────────────────── */
  // A volume lives in a 2D texture as an atlas of its z slices, so that one draw call updates all of it. (Rendering into the
  // layers of a 3D texture takes a render pass per eight slices, which is seven times slower on a tile-based GPU.)
  const volume = (name, n, cols) => ({
    name, n, cols, w: n * cols, h: n * n / cols, glsl: `
    const int ${name}_N = ${n}; const ivec2 ${name}_SIZE = ivec2(${n * cols}, ${n * n / cols});
    ivec2 ${name}_tile(int z){ z = clamp(z, 0, ${name}_N - 1); return ivec2(z % ${cols}, z/${cols})*${name}_N; }`,
  });
  const FINE = volume('FINE', 128, 16), SOFT = volume('SOFT', 64, 8);      // chemistry and membranes; light and nuclei

  // A pass over a volume: one quad per slice, trimmed to the ball in which anything happens.
  const sweep = (name, v, fragment) => E.program(`life.${name}`, `
    ${v.glsl}
    uniform float uReach; flat out ivec2 org, up, up2, dn; flat out int slice;
    void main(){
      int z = gl_InstanceID; slice = z; org = ${v.name}_tile(z);
      up = ${v.name}_tile(z + 1) - org; up2 = ${v.name}_tile(z + 2) - org; dn = ${v.name}_tile(z - 1) - org;
      float n = float(${v.name}_N), h = float(z) + 0.5 - 0.5*n, s = sqrt(max(uReach*uReach - h*h, 0.0));
      vec2 lo = max(floor(vec2(0.5*n - s)), 0.0), hi = s > 0.0 ? min(ceil(vec2(0.5*n + s)), n) : lo;
      vec2 p = vec2(org) + mix(lo, hi, vec2(gl_VertexID & 1, gl_VertexID >> 1));
      gl_Position = vec4(p/vec2(${v.name}_SIZE)*2.0 - 1.0, 0.0, 1.0);
    }`, `
    ${v.glsl}
    // This slice, its corner in the atlas, and the way from there to the slices around it.
    flat in int slice; flat in ivec2 org, up, up2, dn;
    ${fragment}`);
  const draw = (prog, v, target, uniforms, reach = v.n) =>
    E.points(prog, { uReach: reach, ...uniforms }, 4, target, { mode: 'strip', instances: v.n });

  /* ── chemistry ──────────────────────────────────────────────────────────── */
  const chemistry = (v, prefix = '') => ({
    v,
    react: sweep(prefix + 'react', v, `
    #include <common>
    #include <sdf>
    uniform sampler2D uState; uniform float uDt; out vec4 o;
    uniform vec4 uRate;                                                    // F, k, Du, Dv
    uniform float uWall; uniform vec4 uLane; uniform vec3 uLaneEnd;        // room to live: a ball, less a capsule
    vec2 S(ivec2 p){ return texelFetch(uState, p, 0).rg; }
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy), q = p - org;                       // at the edge a voxel meets itself
      ivec2 l = ivec2(q.x > 0 ? -1 : 0, 0), r = ivec2(q.x < FINE_N - 1 ? 1 : 0, 0);
      ivec2 d = ivec2(0, q.y > 0 ? -1 : 0), t = ivec2(0, q.y < FINE_N - 1 ? 1 : 0);
      vec2 c = S(p), faces = S(p + l) + S(p + r) + S(p + d) + S(p + t) + S(p + up) + S(p + dn);
      vec2 edges = S(p + l + d) + S(p + l + t) + S(p + r + d) + S(p + r + t)
                 + S(p + up + l) + S(p + up + r) + S(p + up + d) + S(p + up + t)
                 + S(p + dn + l) + S(p + dn + r) + S(p + dn + d) + S(p + dn + t);
      vec2 lap = faces/3.0 + edges/6.0 - 4.0*c;                            // 19 points, so that cells stay round

      vec3 x = vec3(q, slice) + 0.5 - 0.5*float(FINE_N); float outside = smoothstep(-1.0, 1.0, length(x) - uWall);
      float barred = max(outside, 1.0 - smoothstep(-1.0, 1.0, sdCapsule(x, uLane.xyz, uLaneEnd, uLane.w)));
      // Where life is barred, k is just enough to kill. More would distort the distances read from v nearby.
      float F = uRate.x, k = uRate.y + 0.06*barred, eaten = c.x*c.y*c.y;
      o = vec4(c + uDt*vec2(uRate.z*lap.x - eaten + F*(1.0 - c.x),
                            uRate.w*lap.y + eaten - (F + k)*c.y), 0.0, 1.0);
    }`),
    // Add a drop of v and take away the u it displaces. It is not quite round: something has to choose the first axis of division.
    drop: sweep(prefix + 'drop', v, `
    uniform sampler2D uState; uniform vec4 uDrop; uniform vec3 uAxis; uniform float uSkew; uniform bool uFresh; out vec4 o;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy); vec3 x = vec3(p - org, slice) + 0.5 - 0.5*float(FINE_N) - uDrop.xyz;
      vec3 across = normalize(cross(uAxis, vec3(0.3, 1.0, -0.2))); float a = dot(x, uAxis);
      x += across*dot(x, across)*0.03 - uAxis*a*0.05;                      // longer than it is wide
      x *= 1.0 + uSkew*clamp(a/uDrop.w, -4.0, 4.0);                        // and fuller at one end
      float g = 0.6*exp(-dot(x, x)/(uDrop.w*uDrop.w)); vec2 s = uFresh ? vec2(1, 0) : texelFetch(uState, p, 0).rg;
      o = vec4(s.x*(1.0 - g), max(s.y, g), 0.0, 1.0);
    }`),
  });
  const film = chemistry(FINE);

  /* ── from chemistry to cells ────────────────────────────────────────────── */
  // Outside a drop v obeys Dv ∇²v = (F + k) v, so it falls off as exp(−x/λ), and −λ ln v is the distance to the nearest drop,
  // for free (Varadhan 1967; Crane et al. 2013, "Geodesics in heat"). The membrane is drawn a few voxels out, where neighbours
  // press against each other. On the ridge between two drops the gradient of the distance vanishes: that is the wall between
  // two cells. It is kept as a density, because a film with no water beside it scatters light but does not bend it.
  const measure = sweep('distance', FINE, `
    uniform sampler2D uState; uniform float uDecay, uGirth, uTime;
    float wobble(vec3 x){ return 0.22*(sin(dot(x, vec3(0.31, 0.17, -0.23)) + 2.3*uTime) + sin(dot(x, vec3(-0.19, 0.29, 0.21)) - 3.1*uTime) + sin(dot(x, vec3(0.13, -0.27, 0.33)) + 4.3*uTime)); }
    out vec4 o;                                                            // distance, here and in the next slice; walls
    float D(ivec2 p){ return -uDecay*log(5.0*max(texelFetch(uState, p, 0).g, 1e-11)); }    // 0 where v = 0.2
    vec2 membrane(ivec2 p, ivec2 above, ivec2 below){
      const ivec2 x = ivec2(1, 0), y = ivec2(0, 1);
      float l = D(p - x), r = D(p + x), d = D(p - y), t = D(p + y), b = D(below), a = D(above);
      float c = mix(D(p), (l + r + d + t + a + b)/6.0, 0.6); vec3 g = 0.5*vec3(r - l, t - d, a - b);
      return vec2(c - uGirth, smoothstep(0.0, 1.2, c)*max(1.0 - dot(g, g), 0.0));
    }
    void main(){                                                           // one fetch will do for two slices
      ivec2 p = ivec2(gl_FragCoord.xy); vec2 here = membrane(p, p + up, p + dn), next = membrane(p + up, p + up2, p);
      vec3 x = vec3(p - org, slice); o = vec4(here.x - wobble(x), next.x - wobble(x + vec3(0, 0, 1)), here.y, next.y);
    }`);

  /* ── light in the tissue ────────────────────────────────────────────────── */
  const SOFT_AT = `
    vec4 softAt(sampler2D t, vec3 p){                                      // trilinear, p in −1..1
      vec3 g = clamp((p*0.5 + 0.5)*float(SOFT_N), 0.5, float(SOFT_N) - 0.5); float z = g.z - 0.5; int k = int(z);
      vec2 a = vec2(SOFT_tile(k)) + g.xy, b = vec2(SOFT_tile(k + 1)) + g.xy, s = 1.0/vec2(SOFT_SIZE);
      return mix(textureLod(t, a*s, 0.0), textureLod(t, b*s, 0.0), z - float(k));
    }
    float nucleus(float x){ return smoothstep(0.68, 0.88, x); }`;
  // r: inside a cell. g: how near the middle of its nucleus, 0 to 1. b: inside the drop of v that the cell is drawn around.
  // a: v², which is about 1 in a full drop.
  const survey = sweep('tissue', SOFT, `
    ${FINE.glsl}
    uniform sampler2D uDist, uNuclei, uState; uniform float uWane; out vec4 o;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy), q = 2*(p - org), lower = FINE_tile(2*slice) + q, upper = FINE_tile(2*slice + 1) + q;
      float v = 0.0; for (int i = 0; i < 4; i++){
        ivec2 e = ivec2(i & 1, i >> 1); v += texelFetch(uState, lower + e, 0).g + texelFetch(uState, upper + e, 0).g; }
      vec2 d = textureLod(uDist, (vec2(lower) + 1.0)/vec2(FINE_SIZE), 0.0).rg, n = texelFetch(uNuclei, p, 0).rg;
      float drop = smoothstep(0.2, 0.8, v), core = uWane*n.x/max(n.y, 0.01)*smoothstep(0.3, 0.7, drop);
      o = vec4(1.0 - smoothstep(-0.9, 0.9, 0.5*(d.x + d.y)), core, drop, v*v*0.128);
    }`);
  // Sunlight that gets through to each voxel, coloured by what it passed.
  const shine = sweep('sunlight', SOFT, `
    ${SOFT_AT}
    uniform sampler2D uTissue, uRipples; uniform vec3 uSun; out vec4 o;
    void main(){
      vec3 p = (vec3(ivec2(gl_FragCoord.xy) - org, slice) + 0.5)/float(SOFT_N)*2.0 - 1.0;
      const float STEP = 0.06; vec2 passed = vec2(0);                      // so much tissue, so much nucleus
      for (int i = 0; i < 16; i++){
        vec3 x = p + uSun*STEP*(float(i) + 0.6); if (dot(x, x) > 1.0) break;
        vec4 s = softAt(uTissue, x); passed += STEP*vec2(s.r, nucleus(s.g)); }
      vec3 left = exp(-passed.x*vec3(3.4, 5.6, 6.8) - passed.y*vec3(2.4, 14.4, 21.6));
      float ripple = textureLod(uRipples, (p.xz - uSun.xz/uSun.y*p.y)*0.30, 1.0).r;
      o = vec4(1.35*left*(0.8 + 0.2*ripple), 1.0);
    }`);
  // Light diffusing through the tissue: ∇·D∇φ = σφ − S, one Jacobi sweep a pass, warm-started from the last frame.
  // The second target finds the middle of every drop. r is the drop blurred by the same rule and g the highest r in that drop;
  // their ratio is drawn as the nucleus, so a nucleus draws out and parts before its cell does, as it should.
  const soak = sweep('soak', SOFT, `
    ${SOFT_AT}
    uniform sampler2D uGlow, uNuclei, uSunlit, uTissue; uniform vec3 uAmbient, uSunColor, uEmber;
    layout(location=0) out vec4 o; layout(location=1) out vec4 oNuclei;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy), q = p - org; vec4 tissue = texelFetch(uTissue, p, 0); float core = nucleus(tissue.g);
      ivec2 n[6] = ivec2[6](
        p + ivec2(q.x > 0 ? -1 : 0, 0), p + ivec2(q.x < SOFT_N - 1 ? 1 : 0, 0),
        p + ivec2(0, q.y > 0 ? -1 : 0), p + ivec2(0, q.y < SOFT_N - 1 ? 1 : 0), p + up, p + dn);
      vec3 sum = vec3(0); float blur = 0.0, peak = 0.0;
      for (int i = 0; i < 6; i++){ sum += texelFetch(uGlow, n[i], 0).rgb; blur += texelFetch(uNuclei, n[i], 0).r; }
      // The peak spreads through all 26 neighbours, or nuclei would be square, and fades, or none would ever go.
      for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
        ivec2 e = p + ivec2(x, y) + (z < 0 ? dn : z > 0 ? up : ivec2(0));
        peak = max(peak, texelFetch(uNuclei, e, 0).g*(1.0 - 0.03*max(length(vec3(x, y, z)), 1.0))); }
      float sky = 0.7 + 2.6*(float(q.y) + 0.5)/float(SOFT_N);              // brighter above
      vec3 kept = vec3(0.04, 0.10, 0.15) + core*vec3(0.0, 0.5, 0.9), sunlit = texelFetch(uSunlit, p, 0).rgb;
      vec3 absorbed = mix(vec3(2.5), kept, tissue.r);                      // water loses light, tissue keeps it
      vec3 source = mix(uAmbient*sky, 0.45*uSunColor*sunlit + core*uEmber, tissue.r);
      o = vec4((sum + source)/(6.0 + absorbed), 1.0);
      float x = (blur + 0.10*tissue.a)/(9.10 - 3.0*tissue.b); oNuclei = vec4(x, tissue.b > 0.3 ? max(x, peak) : 0.0, 0.0, 1.0);
    }`);
  // All the light arriving at a point, and the density of nucleus there: what the rays need, in one fetch.
  const bake = sweep('light', SOFT, `
    uniform sampler2D uGlow, uSunlit, uTissue; uniform vec3 uSunColor; out vec4 o;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy); vec3 light = texelFetch(uGlow, p, 0).rgb + 0.35*uSunColor*texelFetch(uSunlit, p, 0).rgb;
      o = vec4(light, texelFetch(uTissue, p, 0).g);
    }`);

  /* ── water ──────────────────────────────────────────────────────────────── */
  const caustic = E.shader('life.caustic', `
    #include <ripples>
    in vec2 uv; out vec4 o; uniform float uTime; void main(){ o = vec4(ripples(uv, uTime), 0, 0, 1); }`);
  const WATER = `
    uniform vec3 uSun, uDeep, uMid, uTop, uHaze;
    vec3 openWater(vec3 d){                                                // light from direction d, far away
      float s = max(dot(d, uSun), 0.0);
      vec3 c = mix(mix(uDeep, uMid, smoothstep(-0.50, 0.14, d.y)), uTop, smoothstep(0.06, 0.62, d.y));
      c += 0.7*uTop*smoothstep(0.55, 0.80, d.y);                           // Snell's window: the sky in a disc
      return c + uHaze*(0.30*s*s*s*s + 1.6*pow(s, 18.0));
    }`;
  const backdrop = E.shader('life.water', `
    #include <common>
    #include <camera>
    ${WATER}
    in vec2 uv; out vec4 o; uniform sampler2D uRipples; uniform float uMargin, uShafts;
    void main(){
      vec3 rd = cameraRay((uv - 0.5)*uMargin + 0.5), c = openWater(rd);
      vec2 away = normalize(uSun.xz), side = vec2(-away.y, away.x); float beam = 0.0;
      // From each point up its sunbeam to the surface, whose pattern is drawn out into curtains.
      for (int i = 0; i < 36; i++){
        float s = 0.8 + 0.3*float(i); vec3 p = uEye + rd*s; vec2 top = p.xz - uSun.xz/uSun.y*p.y;
        vec2 at = vec2(dot(top, side), 0.22*dot(top, away))*uShafts;
        beam += (textureLod(uRipples, at, 2.0).r - 0.62)*exp(-0.15*s); }
      float toward = max(dot(rd, uSun), 0.0); beam *= 1.9;
      o = vec4(c*exp(0.10*beam) + 0.05*uHaze*max(beam, 0.0)*toward*toward*toward, 1.0);
    }`);

  /* ── things adrift ──────────────────────────────────────────────────────── */
  const LENS = `
    uniform float uFocus, uAperture;
    float blurAt(float z){ return uAperture*abs(1.0 - uFocus/z); }         // of a thin lens, in half frame heights`;
  const PROJECT = `
    vec2 project(vec3 p){                                                  // from the eye to the picture, −1..1
      return vec2(dot(p, uCamX)/dot(uCamX, uCamX), dot(p, uCamY)/dot(uCamY, uCamY))/dot(p, uCamZ); }
    float fall(float a, float b, float x){ return 1.0 - smoothstep(a, b, x); }`;
  // Specks in an endless box of water that goes where the camera goes. Out of focus, each becomes a disc, dimmer as it grows.
  const motes = E.program('life.motes', `
    #include <common>
    #include <camera>
    ${LENS} ${PROJECT}
    uniform float uTime, uMargin; uniform bool uNearer; uniform vec2 uDepths; uniform vec3 uSun, uTint;
    out vec2 q; flat out vec4 look;
    void main(){
      uint id = uint(gl_InstanceID)*2u + uint(uNearer); vec4 h = hash4(id + 90u), g = hash4(id + 7000u);
      vec3 box = uNearer ? vec3(2.6, 1.8, 2.6) : vec3(14.0, 8.0, 14.0), current = vec3(0.020, -0.014, 0.006) + 0.03*(g.xyz - 0.5);
      vec3 p = h.xyz*box + uTime*current + 0.04*sin(uTime*(0.3 + g.yzx) + g.w*TAU);
      p = mod(p - uEye, box) - 0.5*box; float z = max(dot(p, uCamZ), 1e-3), size = 0.0018 + (uNearer ? 0.0045 : 0.0110)*sq(sq(g.x));
      float sharp = size/(z*length(uCamY)), r = sqrt(sharp*sharp + sq(blurAt(z))) + 0.0015;
      float lit = 0.25 + 1.6*pow(max(dot(normalize(p), uSun), 0.0), 6.0);
      float seen = fall(0.8, 1.0, max3(abs(p)/(0.5*box)));
      seen *= smoothstep(uDepths.x, uDepths.x*1.15, z)*fall(uDepths.y*0.85, uDepths.y, z);
      vec3 tint = g.y > 0.72 && !uNearer ? vec3(1.0, 0.86, 0.66)*luma(uTint)*1.3 : uTint;
      look = vec4(tint*lit*seen*min(3.2*pow(sharp/r, 1.25), 1.2), clamp(0.02/r, 0.35, 0.95));
      q = vec2(gl_VertexID & 1, gl_VertexID >> 1)*2.0 - 1.0; vec2 round = vec2(length(uCamY)/length(uCamX), 1.0);
      gl_Position = seen > 0.0 ? vec4((project(p) + q*r*round)/uMargin, 0.0, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
    }`, `
    in vec2 q; flat in vec4 look; out vec4 o;
    void main(){ float r = length(q); o = vec4(look.rgb*(1.0 - smoothstep(1.0 - look.a, 1.0, r))*(0.7 + 0.3*r*r), 0.0); }`);

  /* ── the picture ────────────────────────────────────────────────────────── */
  const trace = E.shader('life.cells', `
    #include <common>
    #include <camera>
    #include <sdf>
    #include <blue>
    ${FINE.glsl} ${SOFT.glsl} ${SOFT_AT} ${WATER} ${PROJECT}
    in vec2 uv;
    layout(location=0) out vec4 o;                                         // the nearest membrane, or open water; and distance
    layout(location=1) out vec4 oWithin;                                   // what shows through that membrane
    uniform sampler2D uDist, uLight, uBackdrop; uniform highp sampler3D uGrain;
    uniform vec3 uLampA, uLampB, uLampColor, uRim, uFlow; uniform float uShell, uMargin, uMurk;
    const float VOX = 2.0/float(FINE_N); const int STEPS = 64;

    /* ── the field ── */
    // Distance to the nearest membrane, negative inside a cell; and density of wall.
    vec2 cellAt(vec3 p){
      vec3 g = clamp((p*0.5 + 0.5)*float(FINE_N), 0.5, float(FINE_N) - 0.5); float z = g.z - 0.5; int k = int(z);
      vec4 d = textureLod(uDist, (vec2(FINE_tile(k)) + g.xy)/vec2(FINE_SIZE), 0.0);
      return mix(d.xz, d.yw, z - float(k))*vec2(VOX, 1.0);
    }
    vec3 normalAt(vec3 p){
      const vec2 e = vec2(1, -1)*VOX;
      return normalize(e.xyy*cellAt(p + e.xyy).x + e.yyx*cellAt(p + e.yyx).x
                     + e.yxy*cellAt(p + e.yxy).x + e.xxx*cellAt(p + e.xxx).x + 1e-9);
    }
    // Cubic B-spline through 4×4×4 voxels, gradient and value, so that the nearest membrane has no facets.
    vec4 smoothAt(vec3 p){
      vec3 g = clamp((p*0.5 + 0.5)*float(FINE_N), 2.0, float(FINE_N) - 2.0) - 0.5;
      vec3 i = floor(g), f = g - i, e = 1.0 - f, w[4], d[4];               // weights, and their slopes
      w[0] = e*e*e/6.0; w[1] = (4.0 - 3.0*f*f*(2.0 - f))/6.0; d[0] = -0.5*e*e; d[1] = f*(1.5*f - 2.0);
      w[3] = f*f*f/6.0; w[2] = (4.0 - 3.0*e*e*(2.0 - e))/6.0; d[3] = 0.5*f*f;  d[2] = -e*(1.5*e - 2.0);
      ivec3 b = ivec3(i) - 1; vec4 s = vec4(0);
      for (int k = 0; k < 4; k += 2){                                      // two slices to a texel
        ivec2 t = FINE_tile(b.z + k) + b.xy; for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++){
          vec2 v = texelFetch(uDist, t + ivec2(x, y), 0).rg;
          float a = v.x*w[k].z + v.y*w[k + 1].z, slope = v.x*d[k].z + v.y*d[k + 1].z;
          s += vec4(d[x].x*w[y].y*a, w[x].x*d[y].y*a, w[x].x*w[y].y*slope, w[x].x*w[y].y*a); } }
      return vec4(s.xyz, s.w*VOX);
    }
    // 1 beside open water, 0 where another cell presses against this one: a film too thin for the grid neither
    // bends light nor reflects it.
    float gap(vec3 p, vec3 n){
      return smoothstep(0.0, 0.9, cellAt(p + n*2.6*VOX).x/(2.6*VOX))*fall(0.3, 0.65, cellAt(p + n*VOX).y);
    }

    /* ── what lies around ── */
    vec3 behind(vec3 d){                                                   // the water, seen by a bent ray
      if (dot(d, uCamZ) < 0.2) return openWater(d);
      vec2 q = project(d)/uMargin; float framed = fall(0.85, 1.0, abs(q.x))*fall(0.85, 1.0, abs(q.y));
      return mix(openWater(d), textureLod(uBackdrop, q*0.5 + 0.5, 0.0).rgb, framed);
    }
    float softbox(vec3 r, vec3 l, vec2 size){                              // a rectangular lamp, brightest in the middle
      float z = dot(r, l); if (z < 0.05) return 0.0; vec3 x = normalize(cross(l, vec3(0.1, 1, 0))), y = cross(x, l);
      vec2 q = vec2(dot(r, x), dot(r, y))/z/size; q *= q;
      return 2.4*exp(-1.8*(q.x + q.y))*fall(0.2, 1.3, dot(q, q));
    }
    vec3 lamps(vec3 r){                                                    // a window, and a strip
      return uLampColor*(softbox(r, uLampA, vec2(0.17, 0.26)) + vec3(0.25, 0.32, 0.34)*softbox(r, uLampB, vec2(0.12, 0.55))); }
    vec3 film(float c){                                                    // interference in a thin film
      return 1.0 + 0.45*cos(TAU*(1.7*sqrt(1.0 - (1.0 - c*c)/1.77)*vec3(1.0, 1.22, 1.47) + 0.05)); }
    float fresnel(float c, float f0){ float x = 1.0 - c, y = x*x; return f0 + (1.0 - f0)*y*y*x; }
    float skin(float c){ return 1.0 - exp(-0.028/max(c, 0.06)); }          // how milky a membrane is from here

    /* ── the ray ── */
    vec3 from, rd, L = vec3(0), T = vec3(1);                               // L: light so far. T: still to come
    vec3 near = vec3(0), stray = vec3(0);                                  // near: L at the first membrane
    float t, end, depth = 65000.0, gone = 0.0;                             // t and end start at the last surface
    float was, h;                                                          // to a membrane a step ago; that step
    bool inside = false; int entered = 0, left = 0;
    void setOut(vec3 p, float start){ from = p; t = start; end = raySphere(p, rd, 0.97).y; was = 0.0; h = 1e9; }
    // How much of a surface a membrane is, 0 to 1: it bends light, reflects it and clouds it in proportion. Each cell
    // further in has a weaker one, or nothing behind the first could be recognised.
    float surface(vec3 p, vec3 n){ return gap(p, n)/(1.0 + 1.5*float(max(entered - 1, 0))); }
    float index(float s){ return 1.0 + 0.14*s; }                           // of refraction

    // The envelope is a thick shell of clear jelly around the embryo, too much like water to bend light.
    void jelly(){
      vec2 a = raySphere(from, rd, uShell), b = raySphere(from, rd, 0.95*uShell); if (a.x <= 0.0 || a.x > 1e8) return;
      vec3 p = from + rd*a.x, n = p/uShell; float f = fresnel(clamp(-dot(n, rd), 0.0, 1.0), 0.012);
      float thick = (b.y > b.x ? b.x : a.y) - a.x, veil = (1.0 - exp(-0.6*thick))*smoothstep(0.0, 0.4, a.x);
      L += f*openWater(reflect(rd, n)) + 0.5*veil*openWater(normalize(n + vec3(0, 0.6, 0)));
      T *= (1.0 - f)*(1.0 - 0.6*veil); from = p; gone = depth = a.x;
    }
    // Yolk granules under the nearest membrane, at six fixed depths, because the march would step over them.
    void granules(vec3 p){
      float g = 0.0; for (int i = 0; i < 6; i++)
        g += textureLod(uGrain, (p + rd*(0.008 + 0.012*float(i)))*5.4 + uFlow, 0.0).r*(1.0 - float(i)/7.0);
      L += T*0.22*g*softAt(uLight, p).rgb*vec3(1.0, 0.92, 0.88); T *= 1.0 - 0.13*min(g, 4.0);
    }
    // A normal at least a little turned towards d, or along an outline a membrane would come and go from pixel to pixel.
    vec3 facing(vec3 n, vec3 d){ return normalize(n + d*max(0.03 - dot(n, d), 0.0)); }
    void enter(vec3 p, float d, float noise){
      vec3 n; float s = 1.0;
      if (was > 0.0){ p -= rd*h*d/(d - was); d = 0.0; }                    // back to where it was crossed
      if (entered++ == 0){
        vec4 g = smoothAt(p); n = normalize(g.xyz); depth = gone + t;
        p -= rd*clamp(g.w/min(dot(n, rd), -0.2), -VOX, VOX);
      } else {
        n = facing(normalAt(p), -rd);
        p -= rd*d/min(dot(n, rd), -0.3); s = surface(p, n);
      }
      float c = clamp(-dot(n, rd), 0.0, 1.0), f = fresnel(c, 0.03)*s, k = skin(c)*s, clear = exp(-uMurk*t);
      L += T*(1.0 - clear)*uMid; T *= clear;                               // the water on the way here
      vec3 r = reflect(rd, n), mirrored = openWater(r)*film(c) + lamps(r);
      vec3 milky = softAt(uLight, p + n*VOX).rgb*vec3(1.10, 0.80, 0.86);
      L += T*(f*mirrored + k*milky + uRim*s*pow(1.0 - c, 2.5)); T *= (1.0 - f)*(1.0 - 0.6*k);
      rd = refract(rd, n, 1.0/index(s)); if (entered == 1){ granules(p); near = L; }
      inside = true; setOut(p - n*0.25*VOX, VOX*(0.3 + noise));            // clear of the membrane it has just crossed
    }
    void leave(vec3 p, float d){
      vec3 n = rd; if (was < 0.0) p -= rd*h*d/(d - was);
      if (left++ == 0) for (int i = 0; i < 2; i++){                        // twice: grazing rays are sensitive
        vec4 g = smoothAt(p); n = normalize(g.xyz); p -= rd*clamp(g.w/max(dot(n, rd), 0.3), -VOX, VOX);
      } else { n = normalAt(p); p -= rd*cellAt(p).x/max(dot(n, rd), 0.3); }
      n = facing(n, rd); float s = surface(p, n), c = dot(n, rd), k = skin(c)*s;
      L += T*k*softAt(uLight, p).rgb*vec3(0.84, 0.62, 0.68); T *= 1.0 - 0.6*k;
      // Snell's law. outside: the squared cosine of the angle out there. Where it is negative, glass would keep the ray in,
      // to bounce under the membrane until all it brings home is a pale patch. Here it goes straight on, and rays close to
      // that angle are bent less, or the picture would be torn where one kind meets the other.
      float e = index(s), outside = 1.0 - e*e*(1.0 - c*c);
      if (outside > 0.0) rd = normalize(mix(rd, refract(rd, -n, e), smoothstep(0.0, 0.25, outside)));
      rd = normalize(rd + (left == 1 ? 0.03 : 0.05)*stray);                // cytoplasm is turbid
      inside = false; setOut(p + n*0.25*VOX, 0.5*VOX);
    }
    void through(vec3 p, vec2 cell, vec4 light){                           // a step of length h inside a cell
      if (light.a > 0.61 && entered < 3){                                  // smooth, or nuclei would have facets
        const vec2 e = vec2(1, -1)*0.2887*2.0/float(SOFT_N);
        light = softAt(uLight, p + e.xyy) + softAt(uLight, p + e.yyx) + softAt(uLight, p + e.yxy);
        light = 0.25*(light + softAt(uLight, p + e.xxx)); }
      float core = nucleus(light.a); vec3 pigment = vec3(0);
      if (core > 0.01){                                                    // rose, amber at heart, self-shadowed
        light.rgb *= mix(vec3(1.25), vec3(0.62, 0.42, 0.40), nucleus(softAt(uLight, p + uSun*0.05).a));
        pigment = mix(vec3(17.0, 2.6, 9.0), vec3(22.0, 9.5, 3.2), core*core*core);
        pigment *= 0.35 + 3.0*textureLod(uGrain, p*2.0 - uFlow, 0.0).r; }  // mottled with chromatin
      vec3 scatter = 2.0*cell.y*vec3(1.0, 0.96, 0.92) + mix(vec3(0.10, 0.08, 0.085), pigment, core);
      vec3 extinct = scatter + mix(vec3(0.22, 0.90, 0.66), vec3(0.8, 8.0, 9.0), core), passed = exp(-extinct*h);
      L += T*(1.0 - passed)*scatter/extinct*light.rgb; T *= passed;
    }
    void main(){
      from = uEye; rd = cameraRay(uv); jelly();
      vec2 ball = raySphere(from, rd, 0.97), px = gl_FragCoord.xy; bool ahead = ball.y > 0.0; float noise = blue(px);
      stray = 2.0*vec3(blue(px + vec2(17, 43)), blue(px + vec2(41, 11)), blue(px + vec2(29, 5))) - 1.0;
      inside = ball.x < 0.0 && cellAt(from).x < 0.0; setOut(from, max(ball.x, 0.0));
      if (ahead) for (int i = 0; i < STEPS; i++){
        if (t >= end || max3(T) < 0.045) break;
        vec3 p = from + rd*t; vec2 cell = cellAt(p); float d = cell.x;
        if (inside != (d <= 0.0)){ if (inside) leave(p, d); else enter(p, d, noise); continue; }
        // Membranes are met by prediction: if the last step came so much closer, the next can go all the way. The first step
        // has nothing to go by, and distances read from v can be too long. Between cells the steps are short, or it would
        // depend on the grid whether a ray that only grazes the next one meets it.
        float closing = (abs(was) - abs(d))/h;
        if (inside){
          vec4 light = softAt(uLight, p); h = closing > 0.0 ? min(-d/closing + 0.25*VOX, 1.5*VOX - d) : -1.8*d;
          h = clamp(h, 0.45*VOX, light.a > 0.5 ? 2.0*VOX : 4.0*VOX); through(p, cell, light);
        } else if (was == 0.0) h = max(0.75*d, 0.4*VOX);
        else h = max(min(closing > 0.0 ? d/closing + 0.2*VOX : 1e9, d + (entered > 0 ? 0.5 : 1.5)*VOX), 0.4*VOX);
        was = d; t += h;
      }
      vec3 all = max(L + T*behind(rd), 0.0); bool cell = entered > 0; if (!cell) near = all;
      o = vec4(near, depth); oWithin = vec4(all - near, float(cell));
    }`);
  // A cell of clear cytoplasm is a sharp lens, and what it makes of the cells behind it looks like splinters and eyes. So rays stray in
  // it, and all that shows through the nearest membrane is softened, along x and then along y, as far as the outline of the cell. That
  // takes out the grain of the straying rays too: it is blue noise, which hardly survives a blur.
  const soften = E.shader('life.soften', `
    out vec4 o; uniform sampler2D uNear, uWithin; uniform vec2 uUsed, uAlong; uniform bool uLast;            // uAlong: a step, at distance 1
    void main(){
      ivec2 here = ivec2(gl_FragCoord.xy); vec4 near = texelFetch(uNear, here, 0), s = vec4(0);
      if (texelFetch(uWithin, here, 0).a > 0.0) for (int i = -6; i <= 6; i++){
        vec2 p = clamp(gl_FragCoord.xy + float(i)*min(uAlong/near.a, 4.0), vec2(0.5), uUsed - 0.5);
        float same = 1.0 - smoothstep(0.05, 0.10, abs(texelFetch(uNear, ivec2(p), 0).a - near.a));
        s += same*exp(-0.055*float(i*i))*textureLod(uWithin, p/vec2(textureSize(uWithin, 0)), 0.0); }
      s /= max(s.a, 1e-4); o = uLast ? vec4(near.rgb + s.rgb, near.a) : s;
    }`);

  // Shallow focus. A pixel gathers the neighbours whose own blur reaches it, and what lies behind it only as far as it is itself
  // blurred. Few samples, turned differently in every pixel and frame: the temporal filter that follows averages them.
  const BLUR = `
    ${LENS}
    uniform sampler2D uSharp; uniform vec2 uUsed; uniform float uWide;     // texels of uSharp that are filled
    float blurOf(float z){ return z > 60000.0 ? 0.0 : min(blurAt(z), uWide); } // water is painted blurred`;
  const widest = E.shader('life.widest', `
    ${BLUR}
    in vec2 uv; out vec4 o; uniform vec2 uPatch;
    void main(){                                                           // the largest blur around each pixel
      float m = 0.0; for (int i = 0; i < 64; i++){
        vec2 p = uv + (vec2(i & 7, i >> 3)/3.5 - 1.0)*uPatch;
        m = max(m, blurOf(texelFetch(uSharp, ivec2(clamp(p, 0.0, 0.9999)*uUsed), 0).a)); }
      o = vec4(m, 0.0, 0.0, 1.0);
    }`);
  const lens = E.shader('life.lens', `
    #include <common>
    #include <blue>
    #include <sampling>
    ${BLUR}
    in vec2 uv; out vec4 o; uniform sampler2D uWidest; uniform vec2 uJit; const int TAPS = ${TIER.taps};
    vec3 at(vec2 p){ return textureLod(uSharp, clamp(p, vec2(0.5), uUsed - 0.5)/vec2(textureSize(uSharp, 0)), 0.0).rgb; }
    // What is seen through a cell slides across it faster than the temporal filter can follow. So that its outlines have no
    // stairs, each is smoothed along its own length (Lottes 2011, the short form of "FXAA II").
    vec3 clean(vec2 p){
      vec2 size = vec2(textureSize(uSharp, 0)); vec3 c = texCR(uSharp, p/size, size).rgb;
      vec4 l = vec4(luma(at(p - 1.0)), luma(at(p + vec2(1, -1))), luma(at(p + vec2(-1, 1))), luma(at(p + 1.0)));
      float lo = min(min(l.x, l.y), min(l.z, l.w)), hi = max(max(l.x, l.y), max(l.z, l.w)); if (hi - lo < 0.08*hi) return c;
      vec2 t = vec2(l.x + l.y - l.z - l.w, l.y + l.w - l.x - l.z);         // at right angles to the slope
      t = clamp(t/(min(abs(t.x), abs(t.y)) + 0.12*hi), -8.0, 8.0);
      vec3 inner = 0.5*(at(p - t/6.0) + at(p + t/6.0)), all = 0.5*inner + 0.25*(at(p - 0.5*t) + at(p + 0.5*t)); float a = luma(all);
      return max(c - at(p) + (a < lo || a > hi ? inner : all), 0.0);
    }
    void main(){
      vec2 p = clamp((uv - 0.5*uJit)*uUsed, vec2(1.5), uUsed - 1.5);       // the camera jitters: this is where the ray went
      vec4 c = vec4(clean(p), texelFetch(uSharp, ivec2(p), 0).a); o = c;
      float reach = 0.5*uUsed.y*textureLod(uWidest, uv, 0.0).r; if (reach < 0.7) return;
      float own = blurOf(c.a), turn = blue(gl_FragCoord.xy); vec3 mean = c.rgb;
      for (int i = 0; i < TAPS; i++){
        float r = sqrt((float(i) + fract(turn*7.0 + 0.5))/float(TAPS))*reach, a = float(i)*2.39996323 + turn*TAU;
        ivec2 there = clamp(ivec2(p + r*vec2(cos(a), sin(a))), ivec2(0), ivec2(uUsed) - 1);
        vec4 x = texelFetch(uSharp, there, 0);                             // no filter: half near, half far is neither
        float need = r/(0.5*uUsed.y), has = x.a > c.a ? own : blurOf(x.a);
        mean += (x.rgb - mean)*smoothstep(need*0.85 - 0.001, need*1.15 + 0.001, has)/float(i + 2); }    // one whose blur does not reach here changes nothing
      o = vec4(mean, c.a);
    }`);

  /* ── counting ───────────────────────────────────────────────────────────── */
  // One bit per voxel of a coarser grid, 32 to a texel: is there a cell here? Small enough to read back without a stall.
  const CENSUS = 64;
  const census = E.shader('life.census', `
    ${FINE.glsl}
    uniform sampler2D uState; out vec4 o;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy); vec4 bits = vec4(0); for (int i = 0; i < 32; i++){
        ivec3 x = 2*ivec3((p.x & 1)*32 + i, p.x >> 1, p.y) + 1;
        if (texelFetch(uState, FINE_tile(x.z) + x.xy, 0).g > 0.20) bits[i >> 3] += float(1 << (i & 7)); }
      o = bits;
    }`);
  const ballot = () => E.target({ w: CENSUS * 2, h: CENSUS, fmt: 'rgba16f', filter: 'nearest' });
  // Number the separate pieces by flood fill. Nothing lives near the edge of the grid, so neighbours need no bounds check.
  const label = bytes => {
    const N = CENSUS, UNSEEN = 65535, piece = new Uint16Array(N ** 3), beside = [1, -1, N, -N, N * N, -N * N]; let count = 0;
    bytes.forEach((b, i) => { for (let k = 0; b >> k; k++) if (b >> k & 1) piece[8 * i + k] = UNSEEN; });
    for (let i = 0; i < piece.length; i++) if (piece[i] === UNSEEN) {
      const stack = [i]; piece[i] = ++count;
      while (stack.length) {
        const j = stack.pop(); for (const d of beside) if (piece[j + d] === UNSEEN) { piece[j + d] = count; stack.push(j + d); }
      }
    }
    return { piece, count };
  };

  /* ── choreography ───────────────────────────────────────────────────────── */
  // The clock holds k above `kill`, and lets go once in every CYCLE units of chemical time. All but the ratio come from an evolutionary
  // search through more than a thousand runs, scored on every cell dividing once a cycle and none ever joining a neighbour.
  const CYCLE = 625, DIVIDE = { feed: 0.038, kill: 0.0657, ratio: 2, clock: 1 }, HOLD = { lift: 0.0019, off: 0.28 };
  const BRANCH = { feed: 0.055, kill: 0.066 };                             // where the film ends: cells that grow into tubes
  const SEED = { at: [0, 0, 0], r: 7, axis: V.norm([0.8, 0.5, 0.33]), skew: 0.061 }, DAWN = -300;      // the first drop, and when it falls
  const PACE = CYCLE / 2.8;                                                // chemical time to a second when exploring, as in mid-film
  const outward = (az, el) => [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
  const WAY_IN = { az: 0.3, el: 0.12, open: 9 };                           // the lane by which the camera leaves; its width in voxels

  // The film's chemical time, in cycles. At phase 0.46 the threads between the cells are thinnest, and some of them break. That is put on
  // the six moments when the score divides its voices: 4, 7.25, 10, 12.75, 15.25 and 17.5 s. The first time, in slow motion.
  const chemicalTime = through([
    [-1, -0.12], [0.6, -0.05], [2.2, 0.26], [3.1, 0.36], [3.6, 0.415], [4, 0.46], [4.4, 0.54], [5.2, 0.78],
    [7.25, 1.46], [10, 2.46], [12.75, 3.46], [15.25, 4.46], [17.5, 5.46], [19, 6], [24, 9.5],
  ]);
  // Daylight, in linear RGB: the water below, around and above; the glow about the sun; and the sun. Deep teal grows luminous, and
  // then the light goes out.
  const DAYLIGHT = [
    // s     deep                   mid                    top                    haze                   sun
    [-1,   [0.003, 0.055, 0.085], [0.014, 0.270, 0.340], [0.090, 0.660, 0.760], [0.050, 0.360, 0.400], [0.400, 0.560, 0.480]],
    [3,    [0.003, 0.042, 0.058], [0.036, 0.320, 0.350], [0.280, 0.880, 0.860], [0.360, 0.920, 0.840], [2.080, 1.800, 1.600]],
    [12,   [0.006, 0.085, 0.100], [0.080, 0.600, 0.600], [0.540, 1.420, 1.180], [0.700, 1.560, 1.220], [4.500, 3.600, 2.800]],
    [17,   [0.006, 0.085, 0.105], [0.080, 0.560, 0.570], [0.500, 1.320, 1.120], [0.620, 1.400, 1.100], [3.800, 3.000, 2.300]],
    [19.4, [0.005, 0.060, 0.080], [0.050, 0.350, 0.380], [0.320, 0.840, 0.820], [0.400, 0.860, 0.780], [2.080, 1.680, 1.440]],
    [21.2, [0.003, 0.014, 0.034], [0.015, 0.045, 0.105], [0.100, 0.190, 0.420], [0.130, 0.200, 0.420], [0.360, 0.300, 0.620]],
    [22.4, [0.001, 0.001, 0.004], [0.012, 0.014, 0.034], [0.036, 0.036, 0.150], [0.034, 0.034, 0.130], [0.080, 0.080, 0.320]],
    [24,   [0.001, 0.001, 0.004], [0.032, 0.036, 0.078], [0.036, 0.036, 0.150], [0.034, 0.034, 0.130], [0.048, 0.056, 0.160]],
  ];
  const daylight = column => through(DAYLIGHT.map(row => [row[0], row[column]]));
  // Everything that changes with the time in the act.
  const SCORE = {
    deep: daylight(1), mid: daylight(2), top: daylight(3), haze: daylight(4), sun: daylight(5),
    ember: through([                                                         // light of the nuclei themselves
      [-1, [0.15, 0.05, 0.02]], [3, [0.4, 0.13, 0.05]], [12, [0.58, 0.10, 0.04]], [20.2, [0.45, 0.15, 0.06]],
      [21.4, [0.42, 0.32, 0.07]], [22.7, [0.02, 0.012, 0.004]], [23.6, [0, 0, 0]]]),
    day: through([[1, 0], [6, 1], [19.2, 1], [21.6, 0]]),
    rim: through([[-1, [0, 0, 0]], [19.2, [0, 0, 0]], [22.4, [0.27, 0.27, 0.86]], [24, [0.27, 0.29, 0.75]]]),
    wane: through([[17.8, 1], [20.8, 0.87], [23, 0.80]]),                    // the nuclei shrink to embers
    murk: through([[20, 0.25], [21.4, 1.0], [23.6, 1.6]]),                   // how thick the water is between cells
    azimuth: through([[-1, -1.28], [4, -0.96], [7.5, -0.6], [10, -0.24], [12.5, -0.02], [16.6, 0.16], [20.5, WAY_IN.az]]),
    distance: through([[-1, 6], [0.6, 4.7], [2.6, 2.85], [4, 2.44], [5.8, 2.08], [8.5, 2.52], [11.5, 2.5], [15.5, 3], [17.4, 3.22], [18.9, 3.32], [20.6, 1.98], [24, 0.42]]),
    lift: through([                                                          // room for a caption, at first
      [2, 0], [4, -0.03], [6, -0.06], [8.2, -0.08], [11.5, 0.028], [15.5, 0.018], [19.2, 0], [20.7, -0.035], [22.4, -0.02], [23.6, 0]]),
    sunSide: through([[-1, 0.10], [4, -0.30]]),
    shafts: through([[-1, 0.62], [4, 0.125]]),                               // to a unit of length: fine from afar, broad when we are small ourselves
    shell: through([[-1, 0.50], [3, 0.52], [18, 0.96]]),
    focus: through([                                                         // how far in front of the middle; pulled into the gap as we near it
      [-1, 3.5], [-0.1, 0.6], [0.4, 0], [4, 0.165], [18, 0.4675], [20.4, 0.4675], [21.6, 0.25], [22.1, 0.27], [23.2, 0.4675]]),
    aperture: through([[-1, 0.26], [-0.1, 0.12], [0.5, 0.02], [3.5, 0.06], [8, 0.06], [14, 0.085], [19.8, 0.085], [21.6, 0.13]]),
    rays: through([[19.8, 1], [21.6, 0.7]]),                                 // the wider the lens, the fewer it takes
    clearance: through([[-1, 0.2], [3, 0.9]]),                               // where specks begin, as a share of the way to the middle
  };
  const scoreAt = t => Object.fromEntries(Object.entries(SCORE).map(([name, f]) => [name, f(t)]));

  // What the chemistry is told at chemical time T. Drops get smaller as they multiply, as in an embryo, so 64 fit where a few did.
  const recipe = (T, c, branching) => {
    const b = branching ? smooth(5.9 * CYCLE, 6.2 * CYCLE, T) : 0, scale = c.clock > 0 ? 1.65 - 0.65 * clamp(T / (6 * CYCLE)) : 1;
    const held = HOLD.lift * c.clock * Math.cos(Math.PI * clamp((T / CYCLE) % 1 / HOLD.off)) ** 2, Du = 0.16 * scale ** 2, Dv = Du / c.ratio;
    return { scale, rates: [lerp(c.feed, BRANCH.feed, b), lerp(c.kill + held, BRANCH.kill, b), Du, Dv], dt: Math.min(1, 0.29 / Math.max(Du, Dv)) };
  };

  /* ── running it ─────────────────────────────────────────────────────────── */
  const taa = E.taa();
  let state, dist, tissue, sunlit, glow, light, ripples, grain, tally;     // volumes and textures
  let plate, traced, sharp, reach;                                         // screens: water behind; the rays, in layers; as one; widest blur nearby
  let sim, viewer;

  // Add a drop to what is there, or to fresh water. That goes into both halves of the pair, because the steps below skip the corners.
  const pour = (chem, pair, { at, r, axis = SEED.axis }, fresh) => {
    for (let i = fresh ? 2 : 1; i > 0; i--) {
      draw(chem.drop, chem.v, pair.w, { uState: pair.r, uDrop: [...at, r], uAxis: axis, uSkew: SEED.skew, uFresh: fresh });
      pair.swap();
    }
  };
  // One explicit step of the chemistry in `pair`. Returns its length.
  const step = (chem, pair, { rates, dt }, habitat, reach = 0.477 * chem.v.n) => {
    draw(chem.react, chem.v, pair.w, { uState: pair.r, uRate: rates, uDt: dt, ...habitat }, reach); pair.swap();
    return dt;
  };
  const settings = () => sim.free ? scene.c : DIVIDE, now = () => recipe(sim.T, settings(), !sim.free);
  // Begin again in fresh water with one drop, or without a clock with many, because one would take too long to fill the space.
  const sow = () => {
    Object.assign(sim, { T: DAWN, until: DAWN, asked: -1, empty: 0 }); if (!sim.free || scene.c.clock) return pour(film, state, SEED, true);
    const r = rng(7); for (let i = 0; i < 40; i++) pour(film, state, { at: V.mul(r.sphere(), 46 * Math.cbrt(r())), r: 8, axis: r.sphere() }, !i);
  };
  const start = free => {
    sim = { free, steps: 0, rate: 0, pokes: 0 }; viewer = { focus: 0, press: null, cam: null };
    for (const t of [glow.a, glow.b]) E.begin(t, { clear: [0.1, 0.1, 0.1, 0] }); sow();
  };

  // How far outside its drop a membrane is drawn, in voxels. A cell rounds up to divide, which bares the bridge stretched between
  // its daughters, and swells again afterwards until it presses against its neighbours.
  const girth = T => {
    if (sim.free && !scene.c.clock) return 1.6;
    const n = clamp(Math.floor(T / CYCLE), 0, sim.free ? 6 : 5), swell = n ? [0.44, 0.80] : [0.50, 0.95];      // the first two take their time
    const round = pulse(0.12, 0.30, ...swell, T / CYCLE - n);
    return lerp(T > 0.4 * CYCLE && T < 1.4 * CYCLE ? 2.6 : 4, [0.55, 1.5, 2.2, 2.6, 2.8, 3, 3][n], round) * now().scale - (sim.free ? 0 : 2.4 * smooth(6 * CYCLE, 6.5 * CYCLE, T));
  };
  // Where nothing can live: outside a ball, and inside a capsule. In the film the capsule is the lane by which the camera leaves.
  // When exploring, the ball closes in on its last cell once it is full, and all begins again; or, without a clock, the capsule is a
  // round tide that wanders about, so that there is always somewhere to grow.
  const FULL = 6.9 * CYCLE, AGAIN = 7.45 * CYCLE, OPEN = { uWall: 1e3, uLane: [0, 0, 0, -9], uLaneEnd: [0, 1, 0] };    // OPEN: no limits
  const habitat = T => {
    if (!sim.free) {
      const way = outward(WAY_IN.az, WAY_IN.el), width = lerp(-9, WAY_IN.open, smooth(5.8 * CYCLE, 7.2 * CYCLE, T));
      return { uWall: 54, uLane: [...V.mul(way, 66), width], uLaneEnd: V.mul(way, 6) };
    }
    if (scene.c.clock) return { ...OPEN, uWall: lerp(54, 9, smooth(FULL, AGAIN, T)) };
    const a = T / 1000, tide = V.mul(V.norm([Math.cos(a), 0.7 * Math.sin(1.6 * a), Math.sin(a)]), 38);
    return { uWall: 54, uLane: [...tide, 20], uLaneEnd: V.mul(tide, 1.01) };
  };
  // Run the chemistry up to this frame. After a jump along the timeline all of it is done at once; the answer tells whether it was.
  const advance = s => {
    if (sim.free) {
      const { clock, speed } = scene.c; sim.empty = sim.cells?.count === 0 ? sim.empty + s.dt : 0;
      if ((clock && sim.T > AGAIN) || sim.empty > 3) sow();                // full, or starved for long enough to be noticed
      sim.until += speed * PACE * s.dt;
    } else sim.until = chemicalTime(s.t) * CYCLE;
    const jumped = sim.until - sim.T > CYCLE / 2, before = sim.steps;
    for (let i = jumped ? 8000 : 24; i > 0 && sim.T < sim.until; i--) { sim.T += step(film, state, now(), habitat(sim.T)); sim.steps++; }
    if (sim.free && sim.T < sim.until) sim.until = sim.T;                  // a slow machine falls behind rather than stalls
    sim.rate = lerp(sim.rate, (sim.steps - before) / Math.max(s.dt, 1 / 240), 0.05);      // while paused, dt is next to nothing
    return jumped;
  };
  // Count the cells twice a second, without waiting for the answer.
  const count = async s => {
    if (Math.abs(s.t - sim.asked) < 0.5) return;
    const asker = sim; sim.asked = s.t; E.pass(census, { uState: state.r }, tally);
    asker.cells = label(await E.readAsync(tally));
  };

  /* ── the viewer's eye and hand ──────────────────────────────────────────── */
  // Distance along a ray to the first living voxel, according to the last count; 0 if it meets none.
  const seek = (ro, rd) => {
    const N = CENSUS, piece = sim.cells?.piece, near = Math.max(-V.dot(ro, rd) - 0.95, 0), voxel = x => Math.floor((x + 1) * N / 2);
    if (piece) for (let t = near; t < near + 1.9; t += 0.6 / N) {
      const p = V.mad(ro, rd, t), [x, y, z] = p.map(voxel); if (V.len(p) < 0.95 && piece[(z * N + y) * N + x]) return t;
    }
    return 0;
  };
  const along = (axes, k) => V.norm(axes.reduce((sum, a, i) => V.mad(sum, a, k[i]), [0, 0, 0]));
  const rayAt = (x, y) => { const { u } = viewer.cam; return along([u.uCamZ, u.uCamX, u.uCamY], [1, x, y]); };         // x, y: −1..1 in the picture
  // Add a drop on the near side of whatever lies that way.
  const poke = rd => {
    const { eye } = viewer.cam, at = V.mad(eye, rd, seek(eye, rd) || Math.max(-V.dot(eye, rd), 0)), r = V.len(at);
    if (r < 0.9) pour(film, state, { at: V.mul(at, Math.min(1, 0.68 / r) * FINE.n / 2), r: 6 }, false);          // clear of the wall
  };
  const pokeAround = () => {                                               // in a ring about the middle, each time in another place
    const { eye, fwd, right, up } = viewer.cam, a = 2.4 * sim.pokes++;
    poke(along([fwd, right, up], [V.len(eye), 0.5 * Math.cos(a), 0.5 * Math.sin(a)]));
  };
  // A press that neither moves nor lasts is a poke.
  const touch = s => {
    const { down, x, y } = E.input, p = viewer.press; if (down && !p) viewer.press = { x, y, t: s.t };
    if (down || !p) return;
    viewer.press = null; if (s.t - p.t < 0.35 && Math.hypot(x - p.x, y - p.y) < 0.03) poke(rayAt(p.x, p.y));
  };
  // Autofocus: ease towards the nearest thing around the middle of the picture.
  const focusOn = (eye, dt) => {
    const near = [[0, 0], [0.2, 0], [-0.2, 0], [0, 0.25], [0, -0.25]].map(([x, y]) => seek(eye, rayAt(x, y))).filter(t => t);
    const want = Math.max(near.length ? Math.min(...near) - 0.03 : V.len(eye) - 0.4, 0.1);
    return viewer.focus = viewer.focus ? lerp(want, viewer.focus, Math.exp(-2.5 * dt)) : want;
  };

  /* ── tests ──────────────────────────────────────────────────────────────── */
  // Each runs on a grid of its own, so that the act is left as it was.
  const small = chemistry(volume('FINE', 32, 8), 'small.');
  const lab = (chem, experiment) => async () => {
    const pair = E.pair({ w: chem.v.w, h: chem.v.h, fmt: 'rg32f', filter: 'nearest' });
    try { return await experiment(pair, chem.v); } finally { pair.free(); }
  };
  const texel = ({ n, cols, w }, [x, y, z]) => (z % cols) * n + x + w * (Math.floor(z / cols) * n + y);
  const each = (v, f) => { for (let z = 0; z < v.n; z++) for (let y = 0; y < v.n; y++) for (let x = 0; x < v.n; x++) f([x, y, z]); };
  const fill = (pair, v, f) => {                                           // f: from a voxel to its u and v
    const data = new Float32Array(v.w * v.h * 2); each(v, p => data.set(f(p), 2 * texel(v, p)));
    pair.r.t.upload(data); return data;
  };
  const squared = (a, b) => V.dot(V.sub(a, b), V.sub(a, b)), MIDDLE = [15.5, 15.5, 15.5], SPREAD = { D: 0.08, steps: 40 };
  // Mean square distance of v from the middle, along each axis.
  const variance = (pair, v) => {
    const data = E.read(pair.r), sum = [0, 0, 0]; let all = 0;
    each(v, p => { const c = data[4 * texel(v, p) + 1]; all += c; p.forEach((x, k) => { sum[k] += c * (x - MIDDLE[k]) ** 2; }); });
    return sum.map(s => s / all);
  };
  // The rule once more, written plainly and in double precision.
  const byHand = (v, data, steps, { rates: [F, k, Du, Dv], dt }) => {
    const around = [], order = [], beside = [], inside = x => clamp(x, 0, v.n - 1);
    for (let j = 0; j < 27; j++) around.push([j % 3 - 1, Math.floor(j / 3) % 3 - 1, Math.floor(j / 9) - 1]);
    const near = around.filter(d => [1, 2].includes(V.dot(d, d))), weight = near.map(d => 1 / (3 * V.dot(d, d)));
    each(v, p => { order.push(2 * texel(v, p)); for (const d of near) beside.push(2 * texel(v, V.add(p, d).map(inside))); });
    let c = Float64Array.from(data), next = c.slice();
    for (let s = 0; s < steps; s++) {
      order.forEach((i, m) => {
        const a = c[i], b = c[i + 1], eaten = a * b * b; let la = 0, lb = 0;
        near.forEach((_, j) => { const q = beside[near.length * m + j]; la += weight[j] * (c[q] - a); lb += weight[j] * (c[q + 1] - b); });
        next[i] = a + dt * (Du * la - eaten + F * (1 - a)); next[i + 1] = b + dt * (Dv * lb + eaten - (F + k) * b);
      });
      [c, next] = [next, c];
    }
    return c;
  };
  const tests = [
    {
      name: 'Food left when everything is evenly mixed', expect: 0.5 - 0.5 * Math.sqrt(1 - 4 * 0.11 ** 2 / 0.06), tol: 1e-5,
      source: 'The steady state of the two equations: u = ½ − ½√(1 − 4(F + k)²/F), at F = 0.06, k = 0.05',
      run: lab(small, (pair, v) => {
        fill(pair, v, () => [0.4, 0.6]); for (let i = 0; i < 600; i++) step(small, pair, { rates: [0.06, 0.05, 0.16, 0.08], dt: 1 }, OPEN, v.n);
        return E.read(pair.r)[4 * texel(v, [16, 16, 16])];
      }),
    }, {
      name: 'Growth of the variance of a spreading spot, on the worst of three axes', unit: 'voxels²',
      source: 'Fick’s second law: 2Dt', expect: 2 * SPREAD.D * SPREAD.steps, tol: 1e-4,
      run: lab(small, (pair, v) => {
        fill(pair, v, p => [0, Math.exp(-squared(p, MIDDLE) / 4)]); const before = variance(pair, v), { D, steps } = SPREAD;
        for (let i = 0; i < steps; i++) step(small, pair, { rates: [0, 0, 2 * D, D], dt: 1 }, OPEN, v.n);
        const grown = V.sub(variance(pair, v), before), error = g => Math.abs(g - 2 * D * steps);
        return grown.reduce((worst, g) => error(g) > error(worst) ? g : worst);
      }),
    }, {
      name: 'Three drops after 200 steps, GPU against double precision (worst voxel)', unit: 'of v',
      source: 'An independent solver in JavaScript', expect: 0, abs: 1e-4,
      run: lab(small, (pair, v) => {
        const drops = [[[11, 12, 14], 4.2], [[20, 17, 12], 3.4], [[16, 21, 21], 3.8]], rule = recipe(3 * CYCLE, DIVIDE, false);
        const start = fill(pair, v, p => {
          const g = drops.reduce((sum, [at, r]) => sum + 0.5 * Math.exp(-squared(p, at) / r ** 2), 0);
          return [1 - g, Math.min(g, 0.6)];
        });
        for (let i = 0; i < 200; i++) step(small, pair, rule, OPEN, v.n);
        const gpu = E.read(pair.r), cpu = byHand(v, start, 200, rule); let worst = 0;
        each(v, p => { const i = texel(v, p); worst = Math.max(worst, Math.abs(gpu[4 * i + 1] - cpu[2 * i + 1])); });
        return worst;
      }),
    }, {
      name: 'How fast v fades outside a drop at rest', unit: 'voxels', tol: 0.02,
      source: 'λ = 1/arcosh(1 + (F + k)/2Dᵥ), the decay length on a grid. Every distance in the picture is measured in it',
      expect: 1 / Math.acosh(1 + (0.038 + 0.0685) / (0.16 * 1.65 ** 2)),
      run: lab(film, (pair, v) => {
        const rule = recipe(DAWN, { ...DIVIDE, kill: 0.0685 - HOLD.lift }, false), mid = v.n / 2; pour(film, pair, SEED, true);
        for (let i = 0; i < 900; i++) step(film, pair, rule, OPEN);        // held at this k it hardly grows
        const row = E.read(pair.r, { y: (mid / v.cols) * v.n + mid, w: v.n, h: 1 }), at = r => r * row[4 * (mid + r) + 1];
        let r = 8; while (at(r) > 0.01 * r) r++;                           // far enough out for the drop to be a point
        return 6 / Math.log(at(r) / at(r + 6));
      }),
    }, {
      name: 'Cells after six rounds, if every one divides every time', unit: 'cells',
      source: '2⁶, counted by flood fill after each round', expect: 64, abs: 0,
      run: lab(film, async pair => {
        const box = ballot(); let T = DAWN, cells = 1, n = 0; pour(film, pair, SEED, true);
        for (let round = 1; round <= 6 && cells === 2 ** (round - 1); round++) {
          while (T < (round - 0.05) * CYCLE) {                             // the picture goes on meanwhile
            T += step(film, pair, recipe(T, DIVIDE, false), OPEN); if (++n % 60 === 0) await new Promise(requestAnimationFrame);
          }
          E.pass(census, { uState: pair.r }, box); cells = label(E.read(box)).count;
        }
        box.free(); return cells;
      }),
    },
  ];

  const preset = c => () => Object.assign(scene.c, { ratio: 2, clock: 0 }, c);
  const scene = {
    controls: [                                                            // outside the first three ranges life starves, or fills everything
      { id: 'feed', label: 'Feed', min: 0.036, max: 0.06, step: 0.0001, value: DIVIDE.feed, unit: 'F' },
      { id: 'kill', label: 'Kill', min: 0.0653, max: 0.0665, step: 0.00001, value: DIVIDE.kill, unit: 'k' },
      { id: 'ratio', label: 'Diffusion ratio', min: 1.95, max: 2.1, step: 0.01, value: DIVIDE.ratio, unit: 'Dᵤ/Dᵥ' },
      { id: 'clock', label: 'Cell clock', min: 0, max: 1.5, step: 0.05, value: DIVIDE.clock },
      { id: 'speed', label: 'Speed', min: 0, max: 3, step: 0.05, value: 1, unit: '×' },
    ],
    actions: [
      { id: 'divide', label: 'Divide', run() { preset(DIVIDE)(); start(sim.free); } },
      { id: 'coral', label: 'Coral', run: preset({ feed: 0.055, kill: 0.066 }) },
      { id: 'worms', label: 'Worms', run() { preset({ feed: 0.06, kill: 0.066 })(); sow(); } },
      { id: 'labyrinth', label: 'Labyrinth', run: preset({ feed: 0.045, kill: 0.066 }) },
      { id: 'again', label: 'Start again', run() { start(sim.free); } },
      { id: 'poke', label: 'Poke', run: pokeAround },
    ],
    about: {
      title: 'Copies', eq: '∂u/∂t = Dᵤ∇²u − uv² + F(1 − u),   ∂v/∂t = Dᵥ∇²v + uv² − (F + k)v',
      text: 'Two substances share the water. The first, u, is food and flows in at rate F. The second, v, eats it to make more of itself, and '
        + 'dies at rate k. Evenly mixed, v would starve. Gathered in a drop it lives, grows until its middle runs out of food, draws out and '
        + 'pinches in two. Nothing in the rule says how to divide. A clock only says when, by easing k a little once a cycle; in the film it '
        + 'keeps time with the music. A real embryo has a clock too, made of proteins. Diffusion slows from one generation to the next, so '
        + 'that cells get smaller as they multiply. The first cell is taken to be 0.1 mm across. The membranes, the nuclei and the fading of '
        + 'the sunlight are all read from v. The rest is staging: the glow of the nuclei, the violet light, the yolk, the jelly, the drifting '
        + 'specks, and how far outside its drop each membrane is drawn. That follows the clock too, so that the pinch can be seen. Unlike the '
        + 'cells of a real early embryo, these grow back between divisions. Switch the clock off, and the same rule grows a maze. Change the '
        + 'rates as well, and it grows coral or worms. Click in the water to add a drop.',
      refs: [
        'Pearson 1993, Complex patterns in a simple system',
        'Lee, McCormick, Pearson & Swinney 1994, Experimental observation of self-replicating spots in a reaction–diffusion system',
        'Murray & Kirschner 1989, Cyclin synthesis drives the early embryonic cell cycle',
        'Crane, Weischedel & Wardetzky 2013, Geodesics in heat'],
    },
    post: { tone: 0, bloom: 0.1, vignette: 0.3, ca: 0.0005 },              // exposure and grade are set in every frame
    *init() {
      state = E.pair({ w: FINE.w, h: FINE.h, fmt: 'rg32f', filter: 'nearest' });
      dist = E.target({ w: FINE.w, h: FINE.h, fmt: 'rgba16f' });
      E.begin(dist, { clear: [20, 20, 0, 0] }); yield 0.3;                 // outside the ball: far from everything
      const soft = { w: SOFT.w, h: SOFT.h, fmt: 'rgba16f' };
      tissue = E.target(soft); sunlit = E.target(soft); light = E.target(soft); glow = E.pair({ ...soft, fmt: ['rgba16f', 'rg16f'] });
      ripples = E.target({ w: 256, h: 256, fmt: 'r16f', filter: 'mip', wrap: 'repeat' }); tally = ballot(); yield 0.6;
      // Yolk granules: soft dots scattered through a cube that tiles.
      const N = 32, dots = new Uint8Array(N ** 3), r = rng(61);
      for (let i = 0; i < 260; i++) {
        const c = [r() * N, r() * N, r() * N], size = r.range(0.7, 1.5), peak = r.range(90, 255);
        for (let z = -4; z <= 4; z++) for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
          const p = [x, y, z].map((d, k) => Math.floor(c[k]) + d), d2 = p.reduce((sum, v, k) => sum + (v + 0.5 - c[k]) ** 2, 0);
          const j = p.reduceRight((sum, v) => sum * N + ((v % N) + N) % N, 0);
          dots[j] = Math.min(255, dots[j] + peak * Math.exp(-d2 / size ** 2));
        }
      }
      grain = E.tex({ w: N, h: N, d: N, fmt: 'r8', wrap: 'repeat', data: dots });
    },
    resize(W, H) {
      taa.resize(W, H); for (const t of [plate, traced, sharp, reach]) t?.free();
      const [w, h] = [W, H].map(n => Math.ceil(n * TIER.rays)); plate = E.target({ w: W >> 1, h: H >> 1, fmt: 'rgba16f' });
      traced = E.target({ w, h, fmt: ['rgba16f', 'rgba16f'] }); sharp = E.target({ w, h, fmt: 'rgba16f' });
      reach = E.target({ w: Math.ceil(W / H * 27), h: 27, fmt: 'r16f' });
    },
    enter({ free }) { start(free); taa.reset(); if (free) sim.until = 2.5 * CYCLE; },
    frame(out, s) {
      const c = scoreAt(s.free ? 13 : s.t), first = !sim.steps, settle = advance(s) || first;
      count(s); if (s.free) touch(s);

      /* where we are, and where the light comes from: always from behind the cells */
      const az = s.free ? 0.1 * s.t - 0.6 : c.azimuth, away = s.free ? 4.4 * Math.max(1, 1.5 * s.H / s.W) : c.distance;
      const rays = TIER.rays * c.rays, middle = [0, s.free ? 0 : c.lift, 0];
      const eye = E.orbit(V.add(middle, V.mul(outward(az, WAY_IN.el), away)), middle), range = V.len(eye);
      const cam = viewer.cam = E.camera({ eye, target: middle, fov: 26, near: 0.02, far: 50 }, s.W, s.H, taa.jitter().map(j => j / rays));
      const { fwd, up, right } = cam, view = [fwd, up, right];
      Object.assign(scene.post, {                                          // a firmer print by day; and an iris, for looking up into the light
        exposure: lerp(1.03, 0.88, c.day) / (1 + 2.6 * Math.max(fwd[1], 0)), contrast: lerp(1.1, 1.28, c.day), sat: lerp(1.15, 1.25, c.day),
      });
      const sun = along([V.norm([fwd[0], 0, fwd[2]]), [0, 1, 0], right], [0.75, 0.62, c.sunSide]);
      const water = { uSun: sun, uDeep: c.deep, uMid: c.mid, uTop: c.top, uHaze: c.haze, uMargin: 1.3 };       // wider than the frame, for bent rays
      const glass = { uFocus: s.free ? focusOn(eye, s.dt) : Math.max(range - c.focus, 0.1), uAperture: c.aperture };
      const noise = { uBlue: E.blueNoise, uFrame: s.frame };
      const sunshine = V.mul(c.sun, 1 + 0.5 * s.m.hit);                    // a little more with the drum that marks each division

      /* membranes, nuclei and the light inside */
      const { rates: [feed, kill, , Dv] } = now(), decay = 1 / Math.acosh(1 + (feed + kill) / (2 * Dv));       // λ on a grid
      E.pass(caustic, { uTime: s.t }, ripples); ripples.t.mip();
      draw(measure, FINE, dist, { uState: state.r, uDecay: decay, uGirth: girth(sim.T), uTime: s.t }, 62);
      for (let i = 0; i < (settle ? 48 : 3); i++) {
        const uNuclei = glow.r.tex[1];
        if (i % 12 === 0) draw(survey, SOFT, tissue, { uDist: dist, uNuclei, uState: state.r, uWane: c.wane });
        if (i === 0) draw(shine, SOFT, sunlit, { uTissue: tissue, uRipples: ripples, uSun: sun });
        draw(soak, SOFT, glow.w, { uGlow: glow.r, uNuclei, uSunlit: sunlit, uTissue: tissue, uAmbient: c.mid, uSunColor: sunshine, uEmber: c.ember });
        glow.swap();
      }
      draw(bake, SOFT, light, { uGlow: glow.r, uSunlit: sunlit, uTissue: tissue, uSunColor: sunshine });

      /* water and what drifts in it, then the cells, then the lens, then a few specks in front of it all */
      const drift = (n, target, uniforms) =>
        E.points(motes, { ...cam.u, ...glass, uTime: s.t, uSun: sun, ...uniforms }, 4, target, { mode: 'strip', instances: n, blend: 'add' });
      E.pass(backdrop, { ...cam.u, ...water, uJit: [0, 0], uRipples: ripples, uShafts: c.shafts }, plate);
      drift(TIER.motes, plate, { uTint: c.top, uMargin: 1.3, uNearer: false, uDepths: [range * c.clearance, 7] });
      const used = [s.W, s.H].map(n => Math.round(n * rays)), corner = { viewport: [0, 0, ...used] };
      E.pass(trace, {
        ...cam.u, ...water, ...noise, uDist: dist, uLight: light, uBackdrop: plate, uGrain: grain, uFlow: V.mul([0.011, -0.007, 0.009], s.t),
        uShell: s.free ? 0.96 : c.shell, uMurk: c.murk, uRim: c.rim,       // around all the room there is to live in
        uLampA: along(view, [-0.55, 0.75, -0.55]), uLampB: along(view, [-0.15, 0.1, 0.95]), uLampColor: V.mul(sunshine, 10),
      }, traced, corner);
      const width = 0.001 * used[1] / Math.tan(cam.fov / 2), [near, within] = traced.tex, layers = { uNear: near, uUsed: used };
      E.pass(soften, { ...layers, uWithin: within, uAlong: [width, 0], uLast: false }, taa.input, corner);       // a free page until the lens fills it
      E.pass(soften, { ...layers, uWithin: taa.input, uAlong: [0, width], uLast: true }, sharp, corner);
      const blur = { ...glass, uSharp: sharp, uUsed: used, uWide: c.aperture };
      E.pass(widest, { ...blur, uPatch: [2 / reach.w, 2 / reach.h] }, reach);
      E.pass(lens, { ...blur, ...noise, uWidest: reach, uJit: cam.u.uJit }, taa.input);
      taa.resolve(out, cam);
      drift(26, out, { uTint: V.mul(c.top, 0.5), uMargin: 1, uNearer: true, uDepths: [0.12, range * 0.75] });
    },
    facts() {
      const [F, k] = now().rates, n = sim.cells?.count ?? '…', together = !sim.free && sim.T > 5.9 * CYCLE;           // the film has begun to change the rates
      return [together ? 'cells: running together' : `cells: ${n}, ${n ? 'counted' : 'starved'}`, `${FINE.n}³ grid`, `${Math.round(sim.rate)} steps/s`, `F ${F.toFixed(4)}, k ${k.toFixed(4)}`];
    },
    tests,
  };
  return scene;
});
