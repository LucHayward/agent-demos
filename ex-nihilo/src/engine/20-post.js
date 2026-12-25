/* ─────────────────────────────────────────────────────────────────────────────
   POST — scenes draw linear HDR light; this turns it into a picture.
   bloom → anamorphic streak → exposure → tone map → grain, plus temporal
   anti-aliasing for the ray-marched scenes and the cross-scene transitions.
   ───────────────────────────────────────────────────────────────────────────── */
// Not a number, or infinite. Told from the bits: isnan() and isinf() make the Metal compiler give up fast maths for the whole shader, 0.8 ms a frame.
E.glsl.finite = `
bool broken(vec3 c){ return any(greaterThanEqual(floatBitsToUint(c) & 0x7fffffffu, uvec3(0x7f800000u))); }
`;
E.glsl.sampling = `
// Catmull-Rom in 5 bilinear taps, which is Pettineo's with 9 (2016) without the corners (Jimenez 2016): sharper than bilinear when upscaling or re-projecting.
vec4 texCR(sampler2D t, vec2 uv, vec2 size){
  vec2 p = uv*size, c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = f*(-0.5 + f*(1.0 - 0.5*f)), w1 = 1.0 + f*f*(-2.5 + 1.5*f), w2 = f*(0.5 + f*(2.0 - 1.5*f)), w3 = f*f*(-0.5 + 0.5*f), w12 = w1 + w2;
  vec2 a = (c - 1.0)/size, b = (c + w2/w12)/size, d = (c + 2.0)/size;
  vec4 s = vec4(0); float n = 0.0, w;
  w = w12.x*w0.y;  s += w*textureLod(t, vec2(b.x, a.y), 0.0); n += w;
  w = w0.x*w12.y;  s += w*textureLod(t, vec2(a.x, b.y), 0.0); n += w;
  w = w12.x*w12.y; s += w*textureLod(t, b, 0.0);              n += w;
  w = w3.x*w12.y;  s += w*textureLod(t, vec2(d.x, b.y), 0.0); n += w;
  w = w12.x*w3.y;  s += w*textureLod(t, vec2(b.x, d.y), 0.0); n += w;
  return max(s/n, 0.0);
}
`;

E.postDefaults = {
  exposure: 1,          // linear gain before the tone curve
  bloom: 0.06,          // 0..1 share of light scattered by the lens
  bloomSpread: 0.75,    // 0 tight … 1 wide
  streak: 0,            // horizontal anamorphic flare from very bright points
  streakTint: [0.35, 0.6, 1],
  vignette: 0.28, grain: 0.022, ca: 0.0012,
  sat: 1, contrast: 1, tint: [1, 1, 1], lift: [0, 0, 0],
  tone: 0,              // 0 = ACES (punchy, good for glow), 1 = AgX (photographic, good for daylight), or anything between
};

E.Post = class {
  constructor() {
    const S = E.shader;
    // Down in 13 taps and up in 9, for a glow that does not shimmer (Jimenez 2014), its sparks held down by their own brightness (Karis 2013).
    this.down = S('post.down', `
      #include <finite>
      in vec2 uv; out vec4 o; uniform sampler2D src; uniform vec2 px; uniform float first;
      float w(vec3 c){ return 1.0/(1.0 + max(c.r, max(c.g, c.b))); }
      vec3 T(float x, float y){ return min(textureLod(src, uv + px*vec2(x, y), 0.0).rgb, vec3(2000.0)); }
      void main(){                            // five boxes of four taps: one in the middle, which counts half, and four that overlap it and share the other half
        vec3 grid[9]; for (int i = 0; i < 9; i++) grid[i] = T(float(i % 3)*2.0 - 2.0, float(i/3)*2.0 - 2.0);
        vec3 box = 0.25*(T(-1.0, -1.0) + T(1.0, -1.0) + T(-1.0, 1.0) + T(1.0, 1.0)); float share = first > 0.5 ? 0.5*w(box) : 0.5, total = share; vec3 sum = share*box;
        for (int k = 0; k < 4; k++){
          int i = k + k/2; box = 0.25*(grid[i] + grid[i + 1] + grid[i + 3] + grid[i + 4]);
          share = first > 0.5 ? 0.125*w(box) : 0.125; sum += share*box; total += share; }                     // first: tame single-pixel sparks
        o = vec4(max(sum/total, 0.0), 1); if (broken(o.rgb)) o = vec4(0);
      }`);
    this.up = S('post.up', `
      in vec2 uv; out vec4 o; uniform sampler2D src, base; uniform vec2 px; uniform float k;
      void main(){ vec3 s = vec3(0); for (int y=-1;y<=1;y++) for (int x=-1;x<=1;x++) s += textureLod(src, uv + px*vec2(x,y), 0.0).rgb*float((2-abs(x))*(2-abs(y)));
        o = vec4(mix(textureLod(base, uv, 0.0).rgb, s/16.0, k), 1); }`);
    this.streakDown = S('post.streakDown', `
      in vec2 uv; out vec4 o; uniform sampler2D src; uniform float px, thr;
      void main(){ vec3 s = vec3(0); for (int i=-2;i<=2;i++){ vec3 c = textureLod(src, uv + vec2(float(i)*px, 0), 0.0).rgb; s += (thr > 0.0 ? c*smoothstep(thr, thr*3.0, max(c.r,max(c.g,c.b))) : c)*(i==0?.4:abs(i)==1?.2:.1); } o = vec4(s, 1); }`);
    this.streakUp = S('post.streakUp', `
      in vec2 uv; out vec4 o; uniform sampler2D src, base; uniform float px;
      void main(){ vec3 s = textureLod(src, uv - vec2(px,0), 0.0).rgb*.25 + textureLod(src, uv, 0.0).rgb*.5 + textureLod(src, uv + vec2(px,0), 0.0).rgb*.25; o = vec4(mix(textureLod(base, uv, 0.0).rgb, s, 0.72), 1); }`);
    this.mix = S('post.transition', `
      #include <common>
      in vec2 uv; out vec4 o; uniform sampler2D A, B; uniform float k, aspect, frame; uniform int kind;
      vec3 zoomBlur(sampler2D t, vec2 p, float z, float blur){ vec3 s = vec3(0); float j = ign(gl_FragCoord.xy, frame);
        for (int i = 0; i < 12; i++){ float f = z*(1.0 - blur*(float(i) + j)/12.0); s += textureLod(t, 0.5 + (p - 0.5)*f, 0.0).rgb; } return s/12.0; }
      void main(){
        float e = k*k*(3.0 - 2.0*k); vec3 a, b;
        if (kind == 1){                       // fall into the picture: A rushes past, B opens from the centre
          a = zoomBlur(A, uv, 1.0/(1.0 + e*3.0), 0.35*e); b = zoomBlur(B, uv, 1.0, 0.25*(1.0 - e));     // B streaks outwards too, and is never asked for what lies outside it
          float r = length((uv - 0.5)*vec2(aspect, 1.0)); float m = smoothstep(0.0, 1.0, saturate(e*2.2 - r*0.9)); o = vec4(mix(a, b, m), 1);
        } else if (kind == 2){                // flash
          a = textureLod(A, uv, 0.0).rgb; b = textureLod(B, uv, 0.0).rgb; o = vec4(mix(a, b, step(0.5, k)) + vec3(0.50, 0.86, 1.0)*4.5*pow(1.0 - abs(k*2.0 - 1.0), 3.0), 1);
        } else {                              // plain dissolve in linear light
          a = textureLod(A, uv, 0.0).rgb; b = textureLod(B, uv, 0.0).rgb; o = vec4(mix(a, b, e), 1); }
      }`);
    this.final = S('post.final', `
      #include <color>
      #include <sampling>
      #include <finite>
      in vec2 uv; out vec4 o;
      uniform sampler2D src, bloomTex, streakTex; uniform vec2 srcSize; uniform vec3 tint, streakTint, lift;
      uniform float exposure, bloom, streak, vignette, grain, ca, sat, contrast, aspect, frame, fade, tone;
      // The film curve of ACES as fitted by Stephen Hill, and AgX by Troy Sobotka in the short form of Benjamin Wrensch.
      vec3 aces(vec3 c){
        c = mat3(0.59719,0.07600,0.02840, 0.35458,0.90834,0.13383, 0.04823,0.01566,0.83777)*c;
        c = (c*(c + 0.0245786) - 0.000090537)/(c*(0.983729*c + 0.4329510) + 0.238081);
        return saturate(mat3(1.60475,-0.10208,-0.00327, -0.53108,1.10813,-0.07276, -0.07367,-0.00605,1.07602)*c);
      }
      vec3 agx(vec3 c){
        c = mat3(0.842479062253094,0.0423282422610123,0.0423756549057051, 0.0784335999999992,0.878468636469772,0.0784336, 0.0792237451477643,0.0791661274605434,0.879142973793104)*c;
        c = saturate((log2(max(c, 1e-10)) + 12.47393)/16.5); vec3 x2 = c*c, x4 = x2*x2;
        c = 15.5*x4*x2 - 40.14*x4*c + 31.96*x4 - 6.868*x2*c + 0.4298*x2 + 0.1191*c - 0.00232;
        c = pow(max(c, 0.0), vec3(1.25)); float l = luma(c); c = l + 1.32*(c - l);
        c = mat3(1.19687900512017,-0.0528968517574562,-0.0529716355144438, -0.0980208811401368,1.15190312990417,-0.0980434501171241, -0.0990297440797205,-0.0989611768448433,1.15107367264116)*c;
        return pow(saturate(c), vec3(2.2));
      }
      void main(){
        vec2 q = uv - 0.5; float r2 = dot(q*vec2(aspect, 1.0), q*vec2(aspect, 1.0));
        vec2 off = q*ca*(0.3 + 2.2*r2)*4.0;
        vec3 c = texCR(src, uv, srcSize).rgb;
        if (ca > 0.0){ c.r = textureLod(src, uv + off, 0.0).r*0.7 + c.r*0.3; c.b = textureLod(src, uv - off, 0.0).b*0.7 + c.b*0.3; }
        if (broken(c)) c = vec3(0);
        c = mix(c, textureLod(bloomTex, uv, 0.0).rgb, bloom) + textureLod(streakTex, uv, 0.0).rgb*streakTint*streak;
        c *= exposure*tint*(1.0 - vignette*smoothstep(0.1, 1.35, r2*1.6));
        c = max(c + lift, 0.0);
        float l = luma(c); c = max(l + sat*(c - l), 0.0); c = pow(c/0.18, vec3(contrast))*0.18;
        c = tone <= 0.0 ? aces(c*0.95) : tone >= 1.0 ? agx(c) : mix(aces(c*0.95), agx(c), tone);
        c = toSRGB(c*fade);
        ivec2 p = ivec2(gl_FragCoord.xy); uint f = uint(frame);
        vec2 h = hash2(uint(p.x) + 4096u*uint(p.y) + f*7919u); float g = h.x + h.y - 1.0;                      // triangular: grain and dither in one
        c += g*(grain*(1.0 - 0.6*luma(c)) + 1.0/255.0);
        o = vec4(c, 1);
      }`);
    this.levels = []; this.streaks = [];
  }
  resize(w, h) {
    if (this.w === w && this.h === h) return;
    this.w = w; this.h = h;
    [...this.levels.flat(), ...this.streaks.flat()].forEach(t => t.free());
    this.levels = []; this.streaks = [];
    let x = w, y = h;
    for (let i = 0; i < 7; i++) { x = Math.max(2, x >> 1); y = Math.max(2, y >> 1); this.levels.push([E.target({ w: x, h: y, fmt: 'rgba16f' }), E.target({ w: x, h: y, fmt: 'rgba16f' })]); }
    x = Math.max(4, w >> 2); y = Math.max(2, h >> 2);
    for (let i = 0; i < 6; i++) { x = Math.max(4, x >> 1); this.streaks.push([E.target({ w: x, h: y, fmt: 'rgba16f' }), E.target({ w: x, h: y, fmt: 'rgba16f' })]); }
  }
  // hdr → the canvas (or `out`), into viewport rect
  run(hdr, P, { out = null, rect, fade = 1 } = {}) {
    this.resize(hdr.w, hdr.h);
    const L = this.levels, n = L.length;
    let src = hdr;
    for (let i = 0; i < n; i++) { E.pass(this.down, { src, px: [1 / src.w, 1 / src.h], first: i === 0 ? 1 : 0 }, L[i][0]); src = L[i][0]; }
    let acc = L[n - 1][0];
    const k = 0.45 + 0.42 * P.bloomSpread;
    for (let i = n - 2; i >= 0; i--) { E.pass(this.up, { src: acc, base: L[i][0], px: [1 / acc.w, 1 / acc.h], k }, L[i][1]); acc = L[i][1]; }
    let st = L[n - 1][0];
    if (P.streak > 0) {
      src = L[1][0];
      for (let i = 0; i < this.streaks.length; i++) { E.pass(this.streakDown, { src, px: 1 / src.w, thr: i ? 0 : 2 }, this.streaks[i][0]); src = this.streaks[i][0]; }
      st = src;
      for (let i = this.streaks.length - 2; i >= 0; i--) { E.pass(this.streakUp, { src: st, base: this.streaks[i][0], px: 1 / st.w }, this.streaks[i][1]); st = this.streaks[i][1]; }
    }
    E.pass(this.final, {
      ...P, src: hdr, bloomTex: acc, streakTex: st, srcSize: [hdr.w, hdr.h], aspect: hdr.w / hdr.h, frame: E.frame % 1024, fade,
    }, out, { viewport: rect });
  }
};

/* ── temporal anti-aliasing ───────────────────────────────────────────────────
   For ray-marched scenes. Write colour in rgb and distance along the ray in a
   (65000 for sky), then:
     const T = E.taa();                        // once
     T.resize(W, H)                            // in resize()
     const cam = E.camera({...}, W, H, T.jitter());
     E.pass(prog, { ...cam.u, … }, T.input);
     T.resolve(out, cam);
   Call T.reset() on a cut.                                                     */
E.taa = (() => {
  let prog, copy;
  const make = () => {
    prog = E.shader('taa.resolve', `
      #include <common>
      #include <camera>
      #include <sampling>
      #include <finite>
      in vec2 uv; layout(location=0) out vec4 o;
      uniform sampler2D cur, hist; uniform mat4 uPrev; uniform vec2 size; uniform float alpha, valid, gamma;
      vec3 enc(vec3 c){ c /= 1.0 + max3(c); return vec3(dot(c, vec3(.25,.5,.25)), dot(c, vec3(.5,0,-.5)), dot(c, vec3(-.25,.5,-.25))); }
      vec3 dec(vec3 c){ float t = c.x - c.z; vec3 r = max(vec3(t + c.y, c.x + c.z, t - c.y), 0.0); return r/max(1.0 - max3(r), 1e-3); }
      void main(){
        ivec2 p = ivec2(gl_FragCoord.xy), hi = ivec2(size) - 1; vec4 c0 = texelFetch(cur, p, 0); vec3 m = vec3(0), m2 = vec3(0), c = enc(c0.rgb); float d = c0.a;
        for (int y=-1;y<=1;y++) for (int x=-1;x<=1;x++){ vec4 s = texelFetch(cur, clamp(p + ivec2(x,y), ivec2(0), hi), 0); vec3 e = enc(s.rgb); m += e; m2 += e*e; d = min(d, s.a); }
        m /= 9.0; vec3 sd = sqrt(max(m2/9.0 - m*m, 0.0));
        vec2 q = uv*2.0 - 1.0; vec3 rd = normalize(uCamZ + q.x*uCamX + q.y*uCamY);
        vec4 clip = d > 60000.0 ? uPrev*vec4(rd, 0.0) : uPrev*vec4(uEye + rd*d, 1.0);
        vec2 pu = clip.xy/clip.w*0.5 + 0.5; bool off = clip.w <= 0.0 || any(lessThan(pu, vec2(0))) || any(greaterThan(pu, vec2(1)));
        vec3 h = enc(texCR(hist, pu, size).rgb);
        vec3 lo = m - gamma*sd, bx = gamma*sd + 1e-4, v = h - m, a = abs(v/bx); float k = max3(a); if (k > 1.0) h = m + v/k;           // clip history to what the neighbourhood allows (Pedersen 2016)
        float w = off || valid < 0.5 ? 1.0 : alpha; o = vec4(dec(mix(h, c, w)), c0.a);
        if (broken(o.rgb)) o = vec4(0, 0, 0, 65000.0);
      }`);
    copy = E.shader('taa.copy', `in vec2 uv; out vec4 o; uniform sampler2D src; void main(){ o = vec4(textureLod(src, uv, 0.0).rgb, 1); }`);
  };
  make();
  const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
  return () => {
    let hist, n = 0, prev = null;
    return {
      input: null,
      resize(w, h) {
        if (this.input && this.input.w === w && this.input.h === h) return;
        this.free(); this.input = E.target({ w, h, fmt: 'rgba16f' }); hist = E.pair({ w, h, fmt: 'rgba16f' }); n = 0;
      },
      reset() { n = 0; },
      jitter() { const i = (n % 16) + 1; return [halton(i, 2) - 0.5, halton(i, 3) - 0.5]; },
      get history() { return hist.r; },
      resolve(out, cam, { alpha = 0.1, gamma = 1.1 } = {}) {
        E.pass(prog, { ...cam.u, uJit: [0, 0], cur: this.input, hist: hist.r, uPrev: prev || cam.vpClean, size: [this.input.w, this.input.h], alpha: Math.max(alpha, 1 / (n + 1)), valid: n > 0 ? 1 : 0, gamma }, hist.w);
        hist.swap(); prev = cam.vpClean; n++;
        if (out) E.pass(copy, { src: hist.r }, out);
      },
      free() { this.input?.free(); hist?.free(); this.input = null; },
    };
  };
})();
E.copy = (() => { const p = E.shader('copy', `in vec2 uv; out vec4 o; uniform sampler2D src; uniform float gain; void main(){ o = textureLod(src, uv, 0.0)*gain; }`); return (src, dst, gain = 1, o) => E.pass(p, { src, gain }, dst, o); })();
