// Act VII: MIND. A SIREN trained live, on the GPU, to remember Act III's black hole.
// Forward pass, backpropagation and Adam are WebGL2 fragment shaders (checked by tools/test-mind.mjs).
(() => {
  'use strict';
  const EM = window.EM;
  const { clamp, lerp, smoothstep, ease } = EM.util;

  const OMEGA = 30; // SIREN frequency (Sitzmann et al. 2020)

  // ================================================================================================
  // Network, backprop and Adam.
  //
  // SIREN 2 -> width x hidden -> 3. Neurons are grouped in fours (one RGBA texel), and four samples
  // are processed per fragment (one per render target), so a 4x4 weight block is fetched once for
  // four samples. Parameter atlas: texel (x, row) holds the weights from input x to four outputs,
  // column `width` holds the biases. Activation textures store z (before the sine).
  // ================================================================================================
  function createNet(G, { width = 128, hidden = 4, batch = 4096, res = 384, seed = 1, firstScale = 3, betas = [0.9, 0.99], rng }) {
    const g = width / 4; // neuron groups per layer
    const quads = batch / 4;
    const TILES = 8, rows = quads / TILES; // batch layout: TILES quads per texture row
    const KX = 4, KY = 8, perChunk = quads / (KX * KY); // gradient accumulation tiles
    const PW = width + 1, PH = hidden * g + 1;
    const layers = [];
    for (let l = 0; l <= hidden; l++) {
      layers.push({ gOut: l < hidden ? g : 1, gIn: l === 0 ? 1 : g, row: l < hidden ? l * g : hidden * g });
    }

    const defines = `#define OMEGA ${OMEGA.toFixed(1)}
#define WG ${g}
#define BIAS ${width}
#define HIDDEN ${hidden}
#define TILES ${TILES}
#define KX ${KX}
#define KY ${KY}
#define PER_CHUNK ${perChunk}
`;
    const OUT4 = `layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2; layout(location = 3) out vec4 o3;
`;
    // `acts(t)` reads the four samples' layer inputs at texel t as the columns of a matrix.
    const ACTS = `uniform sampler2D uA0, uA1, uA2, uA3;
#ifdef COORDS
vec4 act(vec4 v) { return vec4(v.xy, 0.0, 0.0); }
#else
vec4 act(vec4 v) { return sin(OMEGA * v); }
#endif
mat4 acts(ivec2 t) {
  return mat4(act(texelFetch(uA0, t, 0)), act(texelFetch(uA1, t, 0)), act(texelFetch(uA2, t, 0)), act(texelFetch(uA3, t, 0)));
}
`;
    const WEIGHTS = `uniform sampler2D uP;
// Weights from input group j to the four outputs in parameter row r; columns are inputs.
mat4 weights(int j, int r) {
  return mat4(texelFetch(uP, ivec2(4 * j, r), 0), texelFetch(uP, ivec2(4 * j + 1, r), 0),
              texelFetch(uP, ivec2(4 * j + 2, r), 0), texelFetch(uP, ivec2(4 * j + 3, r), 0));
}
`;
    const program = (name, src, extra = '') => G.program(defines + extra + src, { name: `mind-${name}` });

    const P = {};
    P.batch = program('batch', `
#include <hash>
uniform uint uStep, uSeed;
uniform int uRes;
${OUT4}
// Stratified pixels: sample s is a random pixel inside stratum s of an SX x SY grid.
vec4 pick(int s) {
  const int SX = 64, SY = ${batch / 64};
  uvec3 h = pcg3d(uvec3(uint(s), uStep, uSeed));
  vec2 jitter = vec2(h.xy >> 8u) / 16777216.0;
  ivec2 px = ivec2((vec2(s % SX, s / SX) + jitter) * float(uRes) / vec2(SX, SY));
  return vec4((vec2(px) + 0.5) / float(uRes) * 2.0 - 1.0, vec2(px));
}
void main() {
  int q = int(gl_FragCoord.y) * TILES + int(gl_FragCoord.x);
  o0 = pick(4 * q); o1 = pick(4 * q + 1); o2 = pick(4 * q + 2); o3 = pick(4 * q + 3);
}`);

    // z = W * a(previous layer) + b
    const forwardSrc = `
${WEIGHTS}${ACTS}
uniform int uRow, uGout, uGin;
${OUT4}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int tile = p.x / uGout, r = uRow + p.x % uGout;
  vec4 b = texelFetch(uP, ivec2(BIAS, r), 0);
  mat4 z = mat4(b, b, b, b);
  for (int j = 0; j < uGin; j++) z += weights(j, r) * acts(ivec2(tile * uGin + j, p.y));
  o0 = z[0]; o1 = z[1]; o2 = z[2]; o3 = z[3];
}`;
    P.forwardIn = program('forward-in', forwardSrc, '#define COORDS\n');
    P.forward = program('forward', forwardSrc);

    // dL/dz of the output layer, for L = squared error averaged over batch and channels.
    P.deltaOut = program('delta-out', `
uniform sampler2D uO0, uO1, uO2, uO3, uB0, uB1, uB2, uB3, uTarget;
uniform float uScale;
${OUT4}
vec4 delta(sampler2D o, sampler2D b, ivec2 p) {
  vec3 t = texelFetch(uTarget, ivec2(texelFetch(b, p, 0).zw), 0).rgb;
  return vec4(uScale * (texelFetch(o, p, 0).rgb - t), 0.0);
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  o0 = delta(uO0, uB0, p); o1 = delta(uO1, uB1, p); o2 = delta(uO2, uB2, p); o3 = delta(uO3, uB3, p);
}`);

    // Backpropagation: delta_l = OMEGA cos(OMEGA z_l) * (W_{l+1}^T delta_{l+1})
    P.backward = program('backward', `
${WEIGHTS}
uniform sampler2D uD0, uD1, uD2, uD3, uZ0, uZ1, uZ2, uZ3;
uniform int uRowNext, uGnext;
${OUT4}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int j = p.x % WG, tile = p.x / WG;
  mat4 acc = mat4(0.0);
  for (int k = 0; k < uGnext; k++) {
    ivec2 t = ivec2(tile * uGnext + k, p.y);
    mat4 D = mat4(texelFetch(uD0, t, 0), texelFetch(uD1, t, 0), texelFetch(uD2, t, 0), texelFetch(uD3, t, 0));
    acc += transpose(weights(j, uRowNext + k)) * D;
  }
  ivec2 z = ivec2(tile * WG + j, p.y);
  o0 = acc[0] * (OMEGA * cos(OMEGA * texelFetch(uZ0, z, 0)));
  o1 = acc[1] * (OMEGA * cos(OMEGA * texelFetch(uZ1, z, 0)));
  o2 = acc[2] * (OMEGA * cos(OMEGA * texelFetch(uZ2, z, 0)));
  o3 = acc[3] * (OMEGA * cos(OMEGA * texelFetch(uZ3, z, 0)));
}`);

    // Gradients: outer products delta * a^T summed over a chunk of samples per fragment (tiled, not
    // blended, so chunks run in parallel). Column j == WG collects the bias gradient.
    const accumulateSrc = `
uniform sampler2D uD0, uD1, uD2, uD3;
${ACTS}
uniform ivec2 uOrigin;
uniform int uGout, uGin;
${OUT4}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) - uOrigin;
  int j = p.x % (WG + 1), k = p.y % uGout;
  int chunk = p.x / (WG + 1) + (p.y / uGout) * KX;
  mat4 acc = mat4(0.0);
  if (j == WG || j < uGin) {
    for (int i = 0; i < PER_CHUNK; i++) {
      int q = chunk * PER_CHUNK + i, tile = q % TILES, y = q / TILES;
      ivec2 t = ivec2(tile * uGout + k, y);
      mat4 D = mat4(texelFetch(uD0, t, 0), texelFetch(uD1, t, 0), texelFetch(uD2, t, 0), texelFetch(uD3, t, 0));
      if (j == WG) acc[0] += D[0] + D[1] + D[2] + D[3];
      else acc += D * transpose(acts(ivec2(tile * uGin + j, y)));
    }
  }
  o0 = acc[0]; o1 = acc[1]; o2 = acc[2]; o3 = acc[3];
}`;
    P.accumulateIn = program('accumulate-in', accumulateSrc, '#define COORDS\n');
    P.accumulate = program('accumulate', accumulateSrc);

    // Sum the chunks into the gradient atlas: texel (j, row), attachment = input column.
    P.reduce = program('reduce', `
uniform sampler2D uS0, uS1, uS2, uS3;
${OUT4}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  bool isOut = p.y >= HIDDEN * WG;
  int layer = isOut ? HIDDEN : p.y / WG, k = isOut ? 0 : p.y % WG, gOut = isOut ? 1 : WG;
  ivec2 origin = isOut ? ivec2(0, KY * WG) : ivec2(layer * KX * (WG + 1), 0);
  vec4 a = vec4(0.0), b = vec4(0.0), c = vec4(0.0), d = vec4(0.0);
  for (int n = 0; n < KX * KY; n++) {
    ivec2 t = origin + ivec2((n % KX) * (WG + 1) + p.x, (n / KX) * gOut + k);
    a += texelFetch(uS0, t, 0); b += texelFetch(uS1, t, 0);
    c += texelFetch(uS2, t, 0); d += texelFetch(uS3, t, 0);
  }
  o0 = a; o1 = b; o2 = c; o3 = d;
}`);

    P.adam = program('adam', `
uniform sampler2D uP, uM, uV, uG0, uG1, uG2, uG3;
uniform float uLr, uCm, uCv; // learning rate and Adam bias corrections
uniform vec2 uBeta;
layout(location = 0) out vec4 oP; layout(location = 1) out vec4 oM; layout(location = 2) out vec4 oV;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy), t = ivec2(p.x / 4, p.y);
  int k = p.x % 4;
  vec4 g = k == 0 ? texelFetch(uG0, t, 0) : k == 1 ? texelFetch(uG1, t, 0)
         : k == 2 ? texelFetch(uG2, t, 0) : texelFetch(uG3, t, 0);
  vec4 m = mix(g, texelFetch(uM, p, 0), uBeta.x), v = mix(g * g, texelFetch(uV, p, 0), uBeta.y);
  oP = texelFetch(uP, p, 0) - uLr * (m * uCm) / (sqrt(v * uCv) + 1e-8);
  oM = m;
  oV = v;
}`);

    const PER_LOSS = quads / 32;
    P.lossChunk = program('loss-chunk', `
uniform sampler2D uD0, uD1, uD2, uD3;
out vec4 o;
void main() {
  int c = int(gl_FragCoord.x);
  float s = 0.0;
  for (int i = 0; i < ${PER_LOSS}; i++) {
    int q = c * ${PER_LOSS} + i;
    ivec2 t = ivec2(q % TILES, q / TILES);
    vec4 a = texelFetch(uD0, t, 0), b = texelFetch(uD1, t, 0), cc = texelFetch(uD2, t, 0), d = texelFetch(uD3, t, 0);
    s += dot(a, a) + dot(b, b) + dot(cc, cc) + dot(d, d);
  }
  o = vec4(s);
}`);
    P.lossStore = program('loss-store', `
uniform sampler2D uS; uniform float uScale;
out vec4 o;
void main() {
  float s = 0.0;
  for (int i = 0; i < 32; i++) s += texelFetch(uS, ivec2(i, 0), 0).r;
  o = vec4(s * uScale, 0.0, 0.0, 1.0);
}`);

    P.init = program('init', `
uniform sampler2D uInit;
layout(location = 0) out vec4 oP; layout(location = 1) out vec4 oM; layout(location = 2) out vec4 oV;
void main() { oP = texelFetch(uInit, ivec2(gl_FragCoord.xy), 0); oM = vec4(0.0); oV = vec4(0.0); }`);

    // forget the optimiser's moments, keep the weights
    P.restart = program('restart', `
uniform sampler2D uP;
layout(location = 0) out vec4 oP; layout(location = 1) out vec4 oM; layout(location = 2) out vec4 oV;
void main() { oP = texelFetch(uP, ivec2(gl_FragCoord.xy), 0); oM = vec4(0.0); oV = vec4(0.0); }`);

    // --- storage ------------------------------------------------------------------------------------
    const tex = (w, h, count = 4) => G.target(w, h, { format: 'rgba32f', filter: 'nearest', count });
    const params = G.pingpong(PW, PH, { format: 'rgba32f', filter: 'nearest', count: 3 });
    const batchT = tex(TILES, rows);
    const z = layers.slice(0, hidden).map(() => tex(TILES * g, rows));
    const outT = tex(TILES, rows);
    const delta = [...layers.slice(0, hidden).map(() => tex(TILES * g, rows)), tex(TILES, rows)];
    const accum = tex(hidden * KX * (g + 1), KY * g + KY);
    const grad = tex(g + 1, PH);
    const lossChunks = tex(32, 1, 1);
    const HISTORY = 1024;
    const history = tex(HISTORY, 1, 1);

    const bind = (target, prefix) => Object.fromEntries(target.textures.map((x, i) => [`${prefix}${i}`, x]));

    // --- initial parameters (SIREN init) ---------------------------------------------------------
    const initData = new Float32Array(PW * PH * 4);
    const uniform = (bound) => (rng() * 2 - 1) * bound;
    layers.forEach((layer, l) => {
      const nIn = l === 0 ? 2 : width;
      for (let r = 0; r < layer.gOut; r++) {
        const y = layer.row + r;
        for (let c = 0; c < 4; c++) {
          const dead = l === hidden && c === 3; // the output row has three outputs
          for (let i = 0; i < 4 * layer.gIn; i++) {
            let w = 0;
            if (!dead) {
              if (l === 0) w = i < 2 ? uniform(firstScale / nIn) : 0;
              else w = uniform(Math.sqrt(6 / nIn) / OMEGA) * (l === hidden ? 4 : 1);
            }
            initData[(y * PW + i) * 4 + c] = w;
          }
          const bias = l === hidden ? 0.3 : uniform(1 / Math.sqrt(nIn));
          initData[(y * PW + width) * 4 + c] = dead ? 0 : bias;
        }
      }
    });
    const initTex = G.texture(PW, PH, { format: 'rgba32f', filter: 'nearest', data: initData });

    let iteration = 0, adamSteps = 0; // Adam's bias correction counts from the last restart

    function reset() {
      G.quad(P.init, { uInit: initTex }, params.read);
      G.quad(P.init, { uInit: initTex }, params.write);
      G.clear(history);
      G.clear(grad);
      iteration = adamSteps = 0;
    }

    // A fresh optimiser for a new target: stale moment estimates make SIREN's first steps far too big.
    function restart() {
      G.quad(P.restart, { uP: params.read.textures[0] }, params.write);
      params.swap();
      adamSteps = 0;
    }

    function forward(inputs, zs, out) {
      const p = params.read.textures[0];
      layers.forEach((layer, l) => {
        G.quad(l === 0 ? P.forwardIn : P.forward,
          { uP: p, uRow: layer.row, uGout: layer.gOut, uGin: layer.gIn, ...bind(l === 0 ? inputs : zs[l - 1], 'uA') },
          l === hidden ? out : zs[l]);
      });
    }

    // Forward and backward on a fresh random minibatch: leaves d(loss)/d(theta) in `grad`.
    function backprop(target) {
      const p = params.read.textures[0];
      G.quad(P.batch, { uStep: iteration >>> 0, uSeed: seed >>> 0, uRes: res }, batchT);
      forward(batchT, z, outT);
      G.quad(P.deltaOut, { ...bind(outT, 'uO'), ...bind(batchT, 'uB'), uTarget: target, uScale: 2 / (3 * batch) }, delta[hidden]);
      for (let l = hidden - 1; l >= 0; l--) {
        const next = layers[l + 1];
        G.quad(P.backward, { uP: p, uRowNext: next.row, uGnext: next.gOut, ...bind(delta[l + 1], 'uD'), ...bind(z[l], 'uZ') }, delta[l]);
      }
      // every layer accumulates into one atlas (one render pass), then one reduction
      layers.forEach((layer, l) => {
        const origin = l === hidden ? [0, KY * g] : [l * KX * (g + 1), 0];
        G.quad(l === 0 ? P.accumulateIn : P.accumulate, {
          uOrigin: origin, uGout: layer.gOut, uGin: layer.gIn, ...bind(delta[l], 'uD'), ...bind(l === 0 ? batchT : z[l - 1], 'uA'),
        }, accum, { viewport: [origin[0], origin[1], KX * (g + 1), KY * layer.gOut] });
      });
      G.quad(P.reduce, bind(accum, 'uS'), grad);
    }

    function adam(lr) {
      const n = adamSteps + 1;
      const [p, m, v] = params.read.textures;
      G.quad(P.adam, {
        uP: p, uM: m, uV: v, ...bind(grad, 'uG'), uLr: lr, uBeta: betas,
        uCm: 1 / (1 - betas[0] ** n), uCv: 1 / (1 - betas[1] ** n),
      }, params.write);
      params.swap();
      adamSteps++;
      iteration++;
    }

    function step(target, lr) {
      backprop(target);
      // loss of this minibatch, appended to the history ring
      G.quad(P.lossChunk, bind(delta[hidden], 'uD'), lossChunks);
      G.quad(P.lossStore, { uS: lossChunks, uScale: (3 * batch) / 4 }, history, { viewport: [iteration % HISTORY, 0, 1, 1] });
      adam(lr);
    }

    const paramCount = layers.reduce((n, layer, l) => {
      const nIn = l === 0 ? 2 : width, nOut = l === hidden ? 3 : width;
      return n + nIn * nOut + nOut;
    }, 0);

    reset();
    return {
      width, hidden, batch, res, g, layers, paramCount, PW, PH, HISTORY, betas,
      params, batchT, z, outT, delta, grad, history,
      get iteration() { return iteration; },
      get adamSteps() { return adamSteps; },
      reset, restart, step, backprop, adam,
      dispose() {
        [params, batchT, ...z, outT, ...delta, accum, grad, lossChunks, history].forEach((x) => x.dispose());
        initTex.dispose();
      },
    };
  }

  // ================================================================================================
  // Inference over a grid: the network at w x h points of a window of the plane. Same maths as
  // training, but activations are stored after the sine, in half floats. The points split into four
  // interleaved sets, so a frame can refresh just one of them. keepLayers holds on to every hidden
  // layer's activations (the diagram draws them); otherwise two buffers ping-pong.
  // ================================================================================================
  function createViewer(G, net, maxSize, { keepLayers = false } = {}) {
    const { g, hidden, width, layers } = net;
    const TILES = 16, maxRows = (maxSize / 2) ** 2 / TILES;
    const defines = `#define OMEGA ${OMEGA.toFixed(1)}
#define BIAS ${width}
#define TILES ${TILES}
`;
    // quad q <-> 2x2 point block; quads [n * perSet, (n + 1) * perSet) form interleaved set n
    const BLOCKS = `uniform ivec2 uSize; // points: width (a multiple of 64 or of 4 * TILES), height (of 4)
ivec2 blockOf(int q) {
  int perSet = uSize.x * uSize.y / 16, n = q / perSet, i = q % perSet, w = uSize.x / 4;
  return 2 * ivec2(i % w, i / w) + ivec2(n & 1, n >> 1);
}
`;
    const src = `
uniform sampler2D uP;
uniform int uRow, uGout, uGin;
#ifdef COORDS
uniform vec4 uWindow; // centre xy, half extent zw
${BLOCKS}
#else
uniform sampler2D uA0, uA1, uA2, uA3;
#endif
layout(location = 0) out vec4 o0; layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2; layout(location = 3) out vec4 o3;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int tile = p.x / uGout, r = uRow + p.x % uGout;
  vec4 b = texelFetch(uP, ivec2(BIAS, r), 0);
  mat4 z = mat4(b, b, b, b);
#ifdef COORDS
  ivec2 pixel = 2 * blockOf(p.y * TILES + tile);
  mat4 A;
  for (int k = 0; k < 4; k++) {
    vec2 uv = (vec2(pixel + ivec2(k & 1, k >> 1)) + 0.5) / vec2(uSize);
    A[k] = vec4(uWindow.xy + uWindow.zw * (uv * 2.0 - 1.0), 0.0, 0.0);
  }
  z += mat4(texelFetch(uP, ivec2(0, r), 0), texelFetch(uP, ivec2(1, r), 0), vec4(0.0), vec4(0.0)) * A;
#else
  for (int j = 0; j < uGin; j++) {
    mat4 W = mat4(texelFetch(uP, ivec2(4 * j, r), 0), texelFetch(uP, ivec2(4 * j + 1, r), 0),
                  texelFetch(uP, ivec2(4 * j + 2, r), 0), texelFetch(uP, ivec2(4 * j + 3, r), 0));
    ivec2 t = ivec2(tile * uGin + j, p.y);
    z += W * mat4(texelFetch(uA0, t, 0), texelFetch(uA1, t, 0), texelFetch(uA2, t, 0), texelFetch(uA3, t, 0));
  }
#endif
#ifdef LINEAR_OUT
  o0 = z[0]; o1 = z[1]; o2 = z[2]; o3 = z[3];
#else
  o0 = sin(OMEGA * z[0]); o1 = sin(OMEGA * z[1]); o2 = sin(OMEGA * z[2]); o3 = sin(OMEGA * z[3]);
#endif
}`;
    const first = G.program(defines + '#define COORDS\n' + src, { name: 'mind-view-in' });
    const mid = G.program(defines + src, { name: 'mind-view' });
    const last = G.program(defines + '#define LINEAR_OUT\n' + src, { name: 'mind-view-out' });
    const gather = G.program(defines + `
uniform sampler2D uO0, uO1, uO2, uO3;
uniform ivec2 uSize, uOrigin;
uniform int uSet;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) - uOrigin, block = p / 2;
  int n = (block.y & 1) * 2 + (block.x & 1);
  if (uSet >= 0 && n != uSet) discard; // keep the other sets' points from earlier frames
  int q = n * (uSize.x * uSize.y / 16) + (block.y / 2) * (uSize.x / 4) + block.x / 2, k = (p.y & 1) * 2 + (p.x & 1);
  ivec2 t = ivec2(q % TILES, q / TILES);
  o = k == 0 ? texelFetch(uO0, t, 0) : k == 1 ? texelFetch(uO1, t, 0) : k == 2 ? texelFetch(uO2, t, 0) : texelFetch(uO3, t, 0);
}`, { name: 'mind-view-gather' });

    const half16 = { format: 'rgba16f', filter: 'nearest', count: 4 };
    const buffers = Array.from({ length: keepLayers ? hidden : 2 }, () => G.target(TILES * g, maxRows, half16));
    const outT = G.target(TILES, maxRows, half16);
    const images = new Map();
    const bind = (target, prefix) => Object.fromEntries(target.textures.map((x, i) => [`${prefix}${i}`, x]));
    const image = (size) => {
      if (!images.has(size)) images.set(size, G.target(size, size, { format: 'rgba16f', filter: 'linear' }));
      return images.get(size);
    };

    // window: [cx, cy, half width, half height] ([-1, 1] is the whole picture). set: 0..3 refreshes one
    // interleaved quarter of the points, null evaluates everything. The result lands in `into` at `origin`.
    function evaluate(window, [w, h], set, into, origin = [0, 0]) {
      const p = net.params.read.textures[0], uSize = [w, h];
      const rowsPerSet = (w * h) / 16 / TILES;
      const y = set === null ? 0 : set * rowsPerSet, rows = set === null ? 4 * rowsPerSet : rowsPerSet;
      let prev = null;
      for (let l = 0; l < hidden; l++) {
        const dst = buffers[l % buffers.length], layer = layers[l];
        G.quad(l === 0 ? first : mid, {
          uP: p, uRow: layer.row, uGout: layer.gOut, uGin: layer.gIn, uWindow: window, uSize, ...(prev ? bind(prev, 'uA') : {}),
        }, dst, { viewport: [0, y, TILES * g, rows] });
        prev = dst;
      }
      const out = layers[hidden];
      G.quad(last, { uP: p, uRow: out.row, uGout: 1, uGin: out.gIn, ...bind(prev, 'uA') }, outT, { viewport: [0, y, TILES, rows] });
      G.quad(gather, { ...bind(outT, 'uO'), uSize, uOrigin: origin, uSet: set === null ? -1 : set }, into, { viewport: [...origin, w, h] });
      return into;
    }

    return {
      image,
      evaluate,
      layers: buffers, // with keepLayers: the activations of hidden layer l in layers[l]
      render: (window, size, set = null) => evaluate(window, [size, size], set, image(size)),
      dispose() { [...buffers, outT, ...images.values()].forEach((x) => x.dispose()); },
    };
  }

  // ================================================================================================
  // The memory: Act III, rendered again off screen. A procedural picture stands in if it is missing.
  // ================================================================================================
  const FALLBACK = `
in vec2 vUv; out vec4 o;
#include <common>
#include <noise>
vec3 stars(vec2 p, float cells, float keep) {
  vec2 c = floor(p * cells), f = fract(p * cells) - 0.5;
  vec3 h = hash33(vec3(c, cells));
  if (h.x > keep) return vec3(0.0);
  float d = length(f - (h.yz - 0.5) * 0.7) / cells;
  float m = pow(fract(h.x * 91.7), 3.0);
  return mix(vec3(0.6, 0.75, 1.0), vec3(1.0, 0.85, 0.65), h.y) * (0.25 + 2.4 * m) * exp(-d * d * 3.2e4);
}
vec3 gas(float t, float a) {
  float n = fbm(vec3(t * 9.0, cos(a) * 2.0 + t * 3.0, sin(a) * 2.0), 5) + 0.6 * fbm(vec3(t * 31.0, cos(a) * 5.0, sin(a) * 5.0), 4);
  vec3 c = mix(vec3(1.5, 1.25, 1.0), vec3(1.1, 0.42, 0.08), smoothstep(0.0, 0.45, t));
  c = mix(c, vec3(0.35, 0.05, 0.02), smoothstep(0.45, 1.0, t));
  return c * max(0.0, 0.75 + 1.6 * n) * smoothstep(0.0, 0.05, t) * (1.0 - smoothstep(0.6, 1.0, t));
}
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  const float R = 0.27;
  vec2 q = p * (1.0 - R * R * 1.3 / max(r * r, R * R * 0.6)); // lensed sky
  float neb = fbm(vec3(q * 1.7 + 3.0, 1.0), 5);
  vec3 col = vec3(0.008, 0.012, 0.026) + max(0.0, neb) * vec3(0.05, 0.09, 0.2)
           + max(0.0, fbm(vec3(q * 2.6 - 5.0, 4.0), 5)) * vec3(0.16, 0.03, 0.12);
  col += stars(q, 11.0, 0.35) + stars(q + 7.0, 27.0, 0.16);
  col *= smoothstep(R * 0.99, R * 1.06, r);
  float a = atan(p.y, p.x);
  float doppler = 1.0 + 0.75 * -cos(a);
  float lift = p.y > 0.0 ? 0.3 : 0.12;
  float t = (r - R * 1.08) / (lift * (0.45 + 0.55 * abs(sin(a))));
  if (t > 0.0 && t < 1.0) col += gas(t, a * 1.0 + r * 3.0) * doppler * (p.y > 0.0 ? 0.95 : 0.4);
  col += vec3(1.4, 1.1, 0.75) * exp(-pow((r - R * 1.045) / 0.007, 2.0)) * (0.5 + 0.5 * doppler);
  vec2 d = rot2(-0.07) * p;
  vec2 e = vec2(d.x, (d.y + 0.035 * sin(d.x * 2.0)) / 0.17);
  float er = length(e);
  float td = (er - 0.34) / 0.62;
  if (td > 0.0 && td < 1.0 && (d.y < 0.0 || r > R * 1.1)) {
    vec3 g = gas(td, atan(e.y, e.x) + er * 4.0) * (1.0 + 0.85 * -e.x / max(er, 1e-3));
    col = col * (1.0 - 0.8 * smoothstep(0.0, 0.1, td) * (1.0 - smoothstep(0.55, 0.9, td))) + g * 1.1;
  }
  col = 1.0 - exp(-col * 1.35);
  o = vec4(pow(col, vec3(1.0 / 2.2)), 1.0);
}`;

  // Returns the N x N target picture (display-referred values) and where it came from.
  function createMemory(G, env, N) {
    const target = G.target(N, N, { format: 'rgba32f', filter: 'linear' });
    let source = 'procedural';
    if (EM.scenes.has('spacetime')) {
      const shot = env.snapshot('spacetime', 9, 2 * N, 2 * N); // 2x supersampled
      G.quad(G.program(`
uniform sampler2D uTex; out vec4 o;
void main() {
  ivec2 p = 2 * ivec2(gl_FragCoord.xy);
  o = 0.25 * (texelFetch(uTex, p, 0) + texelFetch(uTex, p + ivec2(1, 0), 0) + texelFetch(uTex, p + ivec2(0, 1), 0) + texelFetch(uTex, p + ivec2(1, 1), 0));
}`, { name: 'mind-downsample' }), { uTex: shot }, target);
      shot.dispose();
      source = 'spacetime';
    }
    let pixels = G.read(target);
    let sum = 0, sum2 = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const l = 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
      sum += l;
      sum2 += l * l;
    }
    const mean = sum / (N * N), std = Math.sqrt(Math.max(0, sum2 / (N * N) - mean * mean));
    if (source === 'procedural' || !(mean > 0.02 && std > 0.04)) {
      G.quad(G.program(FALLBACK, { name: 'mind-fallback' }), {}, target);
      pixels = G.read(target);
      source = 'procedural';
    }
    return { target, pixels, source };
  }

  // The most detailed spots of the picture (network coordinates), spread apart.
  function salientPoints(pixels, N, count) {
    const B = 24, scores = [];
    const lum = (x, y) => { const i = (y * N + x) * 4; return 0.3 * pixels[i] + 0.6 * pixels[i + 1] + 0.1 * pixels[i + 2]; };
    for (let by = 1; by < N / B - 1; by++) {
      for (let bx = 1; bx < N / B - 1; bx++) {
        let s = 0;
        for (let y = by * B; y < (by + 1) * B; y += 2) {
          for (let x = bx * B; x < (bx + 1) * B; x += 2) s += Math.abs(lum(x + 1, y) - lum(x, y)) + Math.abs(lum(x, y + 1) - lum(x, y));
        }
        const cx = ((bx + 0.5) * B) / N * 2 - 1, cy = ((by + 0.5) * B) / N * 2 - 1;
        scores.push({ x: cx, y: cy, s: s * (1.25 - Math.hypot(cx, cy) * 0.6) });
      }
    }
    scores.sort((a, b) => b.s - a.s);
    const chosen = [];
    for (const c of scores) {
      if (chosen.length >= count) break;
      if (chosen.every((p) => Math.hypot(p.x - c.x, p.y - c.y) > 0.22)) chosen.push(c);
    }
    return chosen;
  }

  // ================================================================================================
  // Choreography (pure functions of time)
  // ================================================================================================
  const PEAK = 3; // optimisation steps per update at full speed
  // [from time, steps per update]: the speed-ups land on the music's impacts at 4, 8 and 12 s
  const RATE = [[0, 0], [1, 1 / 8], [4, 1 / 4], [6, 1 / 2], [8, 1], [10, 2], [12, PEAK], [14.4, 1]];
  // The opening picture flies to its slot; the headline; training stops and the recall fills the
  // frame; its caption; it breaks into points that wind into the finale's galaxy.
  const CUE = { fly: 1.7, headline: 8, recall: 15.5, line: 16.4, scatter: 19.35, end: 20 };
  const rateAt = (t) => RATE.reduce((r, [from, v]) => (t >= from ? v : r), 0);
  const TRAIN_STEPS = RATE.reduce((n, [from, v], i) => n + (Math.min(RATE[i + 1]?.[0] ?? CUE.recall, CUE.recall) - from) * 60 * v, 0);
  // warm-up, then exponential decay to 2% over the run: the picture keeps sharpening all the way
  const lrAt = (step) => 2e-3 * Math.min(1, (step + 1) / 20) * Math.pow(0.02, Math.min(1, step / TRAIN_STEPS));

  // ================================================================================================
  // Visuals
  // ================================================================================================
  // The diagram shows 5 of the 128 neurons in each hidden layer, hand-picked to read well as tiles.
  const SHOWN = [[51, 74, 58, 48, 16], [0, 47, 100, 26, 45], [59, 64, 81, 12, 108], [25, 49, 123, 78, 69]];
  const SLOTS = SHOWN[0].length;
  const GRID = 384;  // points per side at which the reconstruction (and every neuron) is evaluated
  const TILE = 96;   // activation tiles, box-filtered 4x4 from that grid
  const HERO = 768;  // the full-frame recall, evaluated in STRIPS strips
  const STRIPS = 6;

  const LINEAR_GLSL = `
vec3 toLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
`;

  // Deep blue-black with a faint lattice, lit by the reconstruction.
  const BACKDROP = `
out vec4 o;
uniform vec2 uRes;
uniform float uU, uTime, uKick, uWake, uDim;
uniform vec4 uRecon;
uniform sampler2D uAmbient;
#include <common>
#include <hash>
${LINEAR_GLSL}
void main() {
  vec2 p = gl_FragCoord.xy;
  vec2 c = (p - 0.5 * uRes) / uRes.y;
  vec3 col = mix(vec3(0.0042, 0.0062, 0.0135), vec3(0.0006, 0.0008, 0.0022), saturate(length(c * vec2(0.8, 1.0)) * 1.25));
  vec2 cell = p / (34.0 * uU);
  vec2 f = abs(fract(cell) - 0.5);
  float tw = hash12(floor(cell));
  col += vec3(0.12, 0.2, 0.36) * exp(-dot(f, f) * 260.0) * (0.03 + 0.05 * pow(0.5 + 0.5 * sin(uTime * 1.3 + tw * 40.0), 8.0) + 0.03 * uKick);
  vec2 ruv = (p - uRecon.xy) / uRecon.zw;
  float rd = length(max(abs(p - uRecon.xy - 0.5 * uRecon.zw) - 0.5 * uRecon.zw, 0.0));
  vec3 amb = toLinear(clamp(texture(uAmbient, clamp(ruv, 0.02, 0.98)).rgb, 0.0, 1.0));
  col += amb * exp(-rd / (110.0 * uU)) * 0.22 * step(0.001, rd) * uWake;
  o = vec4(col * uDim, 1.0);
}`;

  // One picture (display-referred values) in a rounded, glowing frame. Rects are (x, y, w, h) in
  // pixels, origin bottom-left.
  const PICTURE = `
out vec4 o;
uniform vec4 uRect;
uniform vec4 uProbe;       // probe point in picture uv (xy), strength (z)
uniform sampler2D uImage, uSharp;
uniform float uU, uAlpha, uSharpK, uFrame, uGlow;
uniform vec3 uTint;
${LINEAR_GLSL}
vec4 catmull(float f) {
  float f2 = f * f, f3 = f2 * f;
  return vec4(-0.5 * f3 + f2 - 0.5 * f, 1.5 * f3 - 2.5 * f2 + 1.0, -1.5 * f3 + 2.0 * f2 + 0.5 * f, 0.5 * f3 - 0.5 * f2);
}
vec3 bicubic(sampler2D t, vec2 uv) {
  ivec2 size = textureSize(t, 0);
  vec2 x = uv * vec2(size) - 0.5;
  ivec2 i = ivec2(floor(x));
  vec2 f = x - vec2(i);
  vec4 wx = catmull(f.x), wy = catmull(f.y);
  vec3 s = vec3(0.0);
  for (int b = 0; b < 4; b++)
    for (int a = 0; a < 4; a++) s += wx[a] * wy[b] * texelFetch(t, clamp(i + ivec2(a - 1, b - 1), ivec2(0), size - 1), 0).rgb;
  return clamp(s, 0.0, 1.0);
}
void main() {
  vec2 p = gl_FragCoord.xy;
  float rad = 6.0 * uU * uFrame;
  vec2 q = abs(p - uRect.xy - 0.5 * uRect.zw) - 0.5 * uRect.zw + rad;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
  vec3 col = vec3(0.0);
  float a = clamp(0.5 - d, 0.0, 1.0);
  if (a > 0.0) {
    vec2 uv = (p - uRect.xy) / uRect.zw;
    bool large = uRect.z > 1.05 * float(textureSize(uImage, 0).x);
    vec3 img = large ? bicubic(uImage, uv) : texture(uImage, uv).rgb;
    if (uSharpK > 0.0) img = mix(img, bicubic(uSharp, uv), uSharpK);
    col = toLinear(clamp(img, 0.0, 1.0));
    // probe marker: the pixel the network is being asked about
    float pd = length(p - uRect.xy - uRect.zw * uProbe.xy);
    float ring = smoothstep(1.6 * uU, 0.0, abs(pd - 9.0 * uU)) + 0.3 * smoothstep(1.4 * uU, 0.0, abs(pd - 16.0 * uU));
    col = mix(col, vec3(1.0), ring * uProbe.z) * a;
  }
  col += uTint * (exp(-abs(d - 1.0) * 1.3) * 0.55 * uFrame + exp(-max(d, 0.0) / (14.0 * uU)) * uGlow * step(0.0, d));
  o = vec4(col, a) * uAlpha;
}`;

  // Average colour of the reconstruction on a tiny grid, for the ambient light.
  const AMBIENT = `
in vec2 vUv; out vec4 o; uniform sampler2D uImage;
void main() {
  vec3 s = vec3(0.0);
  for (int y = 0; y < 8; y++)
    for (int x = 0; x < 8; x++) s += clamp(texture(uImage, vUv + (vec2(x, y) - 3.5) / 64.0).rgb, 0.0, 1.0);
  o = vec4(s / 64.0, 1.0);
}`;

  // The shown neurons of one layer, box-filtered from the viewer's buffer into a row of the atlas.
  // Point 4q + k of the GRID is lane k (attachment uA<k>) of quad q, laid out as in createViewer.
  const ATLAS = `
uniform sampler2D uA0, uA1, uA2, uA3;
uniform int uPick[SLOTS];
uniform ivec2 uOrigin;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) - uOrigin;
  int n = uPick[p.x / TILE];
  ivec2 corner = 2 * ivec2(p.x % TILE, p.y); // in 2x2 blocks (quads): each texel covers 2x2 of them
  float sum = 0.0;
  for (int b = 0; b < 4; b++) {
    ivec2 block = corner + ivec2(b & 1, b >> 1);
    int q = ((block.y & 1) * 2 + (block.x & 1)) * (GRID * GRID / 16) + (block.y / 2) * (GRID / 4) + block.x / 2;
    ivec2 t = ivec2((q % 16) * WG + n / 4, q / 16);
    int c = n % 4;
    sum += texelFetch(uA0, t, 0)[c] + texelFetch(uA1, t, 0)[c] + texelFetch(uA2, t, 0)[c] + texelFetch(uA3, t, 0)[c];
  }
  o = vec4(sum / 16.0);
}`;

  // The diagram's squares: every shown neuron's activation over (x, y), the two inputs and the three
  // outputs. Forward (orange) and gradient (magenta) waves light them up column by column.
  const SQUARES_VS = `
uniform vec4 uRect[25];    // x, y, w, h in pixels, origin bottom-left
uniform vec4 uInfo[25];    // kind (0 neuron, 1 x, 2 y, 3-5 r g b), slot, layer, opacity
uniform vec2 uRes;
uniform float uU;
out vec2 vLocal; flat out vec4 vRect, vInfo;
void main() {
  vRect = uRect[gl_InstanceID];
  vInfo = uInfo[gl_InstanceID];
  vec2 p = vRect.xy - 24.0 * uU + vec2(gl_VertexID & 1, gl_VertexID >> 1) * (vRect.zw + 48.0 * uU);
  vLocal = p - vRect.xy;
  gl_Position = vec4(p / uRes * 2.0 - 1.0, 0.0, 1.0);
}`;
  const SQUARES_FS = `
in vec2 vLocal; flat in vec4 vRect, vInfo; out vec4 o;
uniform sampler2D uAtlas;
uniform float uU, uAlpha, uFwd, uFwdK, uBwd, uBwdK;
uniform vec3 uProbe;       // probe point in picture uv (xy), strength (z)
${LINEAR_GLSL}
// positive orange, negative blue, zero near black
vec3 signedColor(float v) {
  vec3 tint = v > 0.0 ? vec3(1.0, 0.72, 0.36) : vec3(0.24, 0.57, 1.0);
  return mix(vec3(0.03, 0.045, 0.085), tint, pow(clamp(abs(v), 0.0, 1.0), 1.15));
}
void main() {
  int kind = int(vInfo.x);
  vec2 uv = vLocal / vRect.zw, size = vRect.zw;
  float rad = kind >= 3 ? 0.5 * size.x : 4.0 * uU;
  vec2 q = abs(vLocal - 0.5 * size) - 0.5 * size + rad;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - rad;
  float centre = vRect.x + 0.5 * size.x, reach = 0.5 * size.x + 24.0 * uU;
  float fwd = exp(-pow((centre - uFwd) / reach, 2.0)) * uFwdK, bwd = exp(-pow((centre - uBwd) / reach, 2.0)) * uBwdK;
  vec3 wave = vec3(1.0, 0.55, 0.12) * fwd + vec3(0.7, 0.1, 1.0) * bwd;
  vec3 col;
  if (kind == 0) {
    vec2 a = clamp(uv, 0.5 / float(TILE), 1.0 - 0.5 / float(TILE));
    col = signedColor(texture(uAtlas, (vInfo.yz + a) / vec2(SLOTS, 4)).r);
  } else if (kind <= 2) col = signedColor((kind == 1 ? uv.x : uv.y) * 2.0 - 1.0);
  else col = kind == 3 ? vec3(1.0, 0.3, 0.25) : kind == 4 ? vec3(0.3, 0.95, 0.45) : vec3(0.3, 0.55, 1.0);
  col = toLinear(col);
  // where the probe pixel sits in this neuron's picture
  if (kind <= 2) {
    float pd = length(vLocal - uProbe.xy * size);
    col = mix(col, vec3(1.0), smoothstep(1.5 * uU, 0.0, abs(pd - 5.0 * uU)) * uProbe.z);
  }
  float a = clamp(0.5 - d, 0.0, 1.0);
  col = col * a * (1.0 + 0.35 * fwd) + (vec3(0.12, 0.18, 0.3) + wave) * exp(-abs(d - 0.5) * 1.8 / uU) * 0.7;
  col += wave * exp(-max(d, 0.0) / (8.0 * uU)) * step(0.0, d) * 0.3;
  o = vec4(col, a) * uAlpha * vInfo.w;
}`;

  // The strongest connections between the squares, read from the live weight texture: every input into
  // layer 1, then for each shown neuron the two largest weights from the shown neurons before it.
  const EDGE_VS = `
uniform sampler2D uP;
uniform int uPick[20];
uniform float uLeft[6], uRight[6];   // column edges: inputs, layers 1-4, outputs
uniform float uRowY[5], uInY[2], uOutY[3];
uniform vec2 uRes;
uniform float uU, uAlpha, uInputs, uFwd, uFwdK, uBwd, uBwdK, uKick;
out vec3 vCol; out float vSide;
const int SEG = 32;
void main() {
  int e = gl_InstanceID;
  int gap = e < 40 ? e / 10 : 4, k = e < 40 ? e % 10 : e - 40;
  int dst = k / 2, rank = k % 2;
  int neuron = gap == 4 ? dst : uPick[gap * 5 + dst];
  int row = gap * WG + neuron / 4, comp = neuron % 4; // parameter row and lane of the destination
  int src = rank;
  float w, rel;
  if (gap == 0) {
    w = texelFetch(uP, ivec2(src, row), 0)[comp];
    rel = abs(w) / max(abs(texelFetch(uP, ivec2(0, row), 0)[comp]), abs(texelFetch(uP, ivec2(1, row), 0)[comp]));
  } else {
    int i0 = 0, i1 = 0;
    float m0 = -1.0, m1 = -1.0;
    for (int s = 0; s < 5; s++) {
      float m = abs(texelFetch(uP, ivec2(uPick[(gap - 1) * 5 + s], row), 0)[comp]);
      if (m > m0) { i1 = i0; m1 = m0; i0 = s; m0 = m; }
      else if (m > m1) { i1 = s; m1 = m; }
    }
    src = rank == 0 ? i0 : i1;
    w = texelFetch(uP, ivec2(uPick[(gap - 1) * 5 + src], row), 0)[comp];
    rel = abs(w) / max(m0, 1e-9);
  }
  float t = float(gl_VertexID / 2) / float(SEG), s = 1.0 - t, side = float(gl_VertexID & 1) * 2.0 - 1.0;
  vec2 p0 = vec2(uRight[gap], gap == 0 ? uInY[src] : uRowY[src]);
  vec2 p3 = vec2(uLeft[gap + 1], gap == 4 ? uOutY[dst] : uRowY[dst]);
  vec2 p1 = p0 + vec2(0.55 * (p3.x - p0.x), 0.0), p2 = p3 - vec2(0.55 * (p3.x - p0.x), 0.0);
  vec2 p = s * s * s * p0 + 3.0 * s * s * t * p1 + 3.0 * s * t * t * p2 + t * t * t * p3;
  vec2 dir = s * s * (p1 - p0) + 2.0 * s * t * (p2 - p1) + t * t * (p3 - p2);
  float fwd = exp(-pow((p.x - uFwd) / (26.0 * uU), 2.0)) * uFwdK, bwd = exp(-pow((p.x - uBwd) / (30.0 * uU), 2.0)) * uBwdK;
  vec3 tint = w > 0.0 ? vec3(1.0, 0.42, 0.07) : vec3(0.06, 0.4, 1.0);
  vCol = tint * (0.03 + 0.2 * rel * rel) * (1.0 + 0.5 * uKick) + (vec3(1.0, 0.7, 0.26) * fwd + vec3(0.8, 0.12, 1.0) * bwd) * (0.1 + 0.6 * rel);
  vCol *= uAlpha * (gap == 0 ? uInputs : 1.0);
  vSide = side;
  vec2 xy = p + normalize(vec2(-dir.y, dir.x)) * side * uU * (1.0 + 1.8 * rel) * (1.0 + 0.8 * max(fwd, bwd));
  gl_Position = vec4(xy / uRes * 2.0 - 1.0, 0.0, 1.0);
}`;
  const EDGE_FS = `
in vec3 vCol; in float vSide; out vec4 o;
void main() { o = vec4(vCol * exp(-vSide * vSide * 2.6), 1.0); }`;

  // Signal path from an output to the pixel it colours.
  const BEAM_VS = `
uniform vec2 uA, uB, uC, uD, uRes;
uniform float uWidth;
out vec2 vSS;
const int SEG = 48;
vec2 bez(float t) { float s = 1.0 - t; return uA * s * s * s + 3.0 * uB * s * s * t + 3.0 * uC * s * t * t + uD * t * t * t; }
void main() {
  float t = float(gl_VertexID / 2) / float(SEG), side = float(gl_VertexID & 1) * 2.0 - 1.0;
  vec2 p = bez(t), d = normalize(bez(t + 0.01) - p + 1e-4);
  vec2 xy = p + vec2(-d.y, d.x) * side * uWidth;
  vSS = vec2(t, side);
  gl_Position = vec4(xy / uRes * 2.0 - 1.0, 0.0, 1.0);
}`;
  const BEAM_FS = `
in vec2 vSS; out vec4 o;
uniform vec3 uColor; uniform float uHead, uBase, uAmt;
void main() {
  float head = exp(-pow((vSS.x - uHead) / 0.07, 2.0));
  float tail = vSS.x < uHead ? exp(-(uHead - vSS.x) * 6.0) : 0.0;
  o = vec4(uColor * (uBase + head + 0.45 * tail) * uAmt * exp(-vSS.y * vSS.y * 3.0), 1.0);
}`;

  // The pixels of the latest minibatch, sprinkled over the memory.
  const DOTS_VS = `
uniform sampler2D uB0, uB1, uB2, uB3;
uniform vec4 uRect; uniform vec2 uRes; uniform float uPx;
void main() {
  int s = gl_VertexID, q = s / 4, k = s % 4;
  ivec2 t = ivec2(q % 8, q / 8);
  vec4 b = k == 0 ? texelFetch(uB0, t, 0) : k == 1 ? texelFetch(uB1, t, 0) : k == 2 ? texelFetch(uB2, t, 0) : texelFetch(uB3, t, 0);
  vec2 xy = uRect.xy + uRect.zw * (b.xy * 0.5 + 0.5);
  gl_Position = vec4(xy / uRes * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = uPx;
}`;
  const DOTS_FS = `
out vec4 o; uniform float uAmt;
void main() { o = vec4(vec3(0.6, 0.85, 1.0) * uAmt, 1.0); }`;

  // The full-frame recall as points that fall into the centre, the inner ones turning fastest, so the
  // bright disc winds into spiral arms. At uS = 0 the Gaussian splats add up to the picture itself.
  const SCATTER_VS = `
uniform sampler2D uImage;
uniform vec4 uRect;        // where the picture sits on screen
uniform vec2 uRes;
uniform ivec2 uGrid;
uniform float uS;          // progress, 0..1
out vec3 vCol; flat out float vSigma, vSize;
#include <common>
#include <hash>
${LINEAR_GLSL}
void main() {
  vec3 h = vec3(pcg3d(uvec3(gl_VertexID, 11, 5))) / 4294967295.0;
  vec2 cell = vec2(gl_VertexID % uGrid.x, gl_VertexID / uGrid.x), spacing = uRes / vec2(uGrid);
  vec2 start = (cell + 0.5 + (h.xy - 0.5) * min(1.0, 5.0 * uS)) * spacing;
  vec3 img = clamp(textureLod(uImage, (start - uRect.xy) / uRect.zw, 0.0).rgb, 0.0, 1.0);
  float s = saturate((uS - 0.25 * h.z) / (1.0 - 0.25 * h.z));
  float e = s * s * (3.0 - 2.0 * s);
  vec2 d = (start - 0.5 * uRes) / uRes.y;
  float r = length(d);
  float spread = 1.0 + e * 0.5 * (fract(h.x * 7.3 + h.y * 3.1) - 0.5); // dusty, not a warped sheet
  d = rot2(e * (1.6 + 0.9 / (r + 0.14))) * d * (1.0 - 0.72 * e) * spread;
  d = mix(d, rot2(0.22) * (d * vec2(1.3, 0.62)), e); // tilted like the galaxy that follows
  vSigma = 0.45 * spacing.x * mix(1.0, 0.75, e);
  vSize = ceil(4.5 * vSigma);
  // the light would pile up ~20x as the points crowd together: keep only the bright ones strong
  float lum = dot(img, vec3(0.3, 0.6, 0.1));
  float round_ = 1.0 - smoothstep(0.4, 0.9, r); // the frame's corners go dark: a disc, not a rectangle
  vCol = toLinear(img) * 0.786 * mix(1.0, (0.05 + 0.5 * lum * lum) * round_, e) * smoothstep(0.0, 0.22, uS);
  gl_Position = vec4((0.5 * uRes + d * uRes.y) / uRes * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = vSize;
}`;
  const SCATTER_FS = `
in vec3 vCol; flat in float vSigma, vSize; out vec4 o;
void main() {
  vec2 p = (gl_PointCoord - 0.5) * vSize;
  o = vec4(vCol * exp(-dot(p, p) / (2.0 * vSigma * vSigma)), 1.0);
}`;

  // Canvas text (premultiplied sRGB) into the linear HDR frame.
  const TEXT = `
in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform float uAlpha;
${LINEAR_GLSL}
void main() {
  vec4 t = texture(uTex, vUv);
  vec3 c = t.a > 0.0 ? t.rgb / t.a : vec3(0.0);
  o = vec4(toLinear(c) * t.a, t.a) * uAlpha;
}`;

  // A brush stroke (capsule) painted into the drawing.
  const PAINT = `
in vec2 vUv; out vec4 o;
uniform vec2 uA, uB; uniform float uRadius; uniform vec3 uColor;
void main() {
  vec2 pa = vUv - uA, ba = uB - uA;
  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-8), 0.0, 1.0);
  float d = length(pa - ba * h);
  o = vec4(uColor, smoothstep(uRadius, uRadius * 0.7, d));
}`;

  const XRAY_MAP = `
out vec4 o; uniform sampler2D uT0, uT1, uT2, uT3; uniform int uMode; uniform vec3 uScale;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int layer = p.x / 132, x = p.x % 132, y = 127 - p.y;
  if (x >= 128) { o = vec4(0.0); return; }
  int row = 32 + layer * 32 + y / 4, comp = y % 4;
  float v;
  if (uMode == 0) v = texelFetch(uT0, ivec2(x, row), 0)[comp] * uScale[layer];
  else {
    ivec2 t = ivec2(x / 4, row);
    int k = x % 4;
    v = (k == 0 ? texelFetch(uT0, t, 0) : k == 1 ? texelFetch(uT1, t, 0) : k == 2 ? texelFetch(uT2, t, 0) : texelFetch(uT3, t, 0))[comp] * uScale[layer];
  }
  o = vec4(v, v, v, 1.0);
}`;
  const XRAY_ACT = `
out vec4 o; uniform sampler2D uZ;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  float v = sin(30.0 * texelFetch(uZ, ivec2(p.x / 4, p.y), 0)[p.x % 4]);
  o = vec4(v, v, v, 1.0);
}`;

  // --- text helpers -------------------------------------------------------------------------------
  function textLayer(G) {
    const canvas = document.createElement('canvas');
    const c = canvas.getContext('2d');
    let tex = null, rect = null;
    return {
      draw(r, fn) {
        if (r.w < 1 || r.h < 1) return;
        rect = r;
        if (canvas.width !== r.w || canvas.height !== r.h) { canvas.width = r.w; canvas.height = r.h; }
        c.clearRect(0, 0, r.w, r.h);
        c.save();
        fn(c, r.w, r.h);
        c.restore();
        if (tex) tex.upload(canvas); else tex = G.canvasTexture(canvas);
      },
      blit(prog, dst, alpha = 1, dy = 0) {
        if (tex && alpha > 0.001) G.quad(prog, { uTex: tex, uAlpha: alpha }, dst, { blend: 'premult', viewport: [rect.x, dst.h - rect.y - rect.h - Math.round(dy), rect.w, rect.h] });
      },
      dispose() { tex?.dispose(); },
    };
  }
  const ACCENT = '#8fd0ff', GOLD = '#ffc778', INK = 'rgba(232,240,252,0.95)', DIM = 'rgba(168,188,218,0.9)';
  const label = (c, text, x, y, px, color, { weight = 600, spacing = 0.14, font = EM.fonts.SANS, align = 'left' } = {}) => {
    c.font = `${weight} ${px}px ${font}`;
    c.letterSpacing = `${px * spacing}px`;
    c.fillStyle = color;
    c.textAlign = align;
    c.fillText(text, x, y);
    c.letterSpacing = '0px';
  };
  // One centred line made of differently coloured runs: [[text, colour], ...].
  const centred = (c, runs, x, y, px, weight) => {
    c.font = `${weight} ${px}px ${EM.fonts.SANS}`;
    c.textAlign = 'left';
    let at = x - runs.reduce((n, [s]) => n + c.measureText(s).width, 0) / 2;
    for (const [s, colour] of runs) {
      c.fillStyle = colour;
      c.fillText(s, at, y);
      at += c.measureText(s).width;
    }
  };
  const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
  const sci = (v) => {
    if (!(v > 0)) return '—';
    const [m, e] = v.toExponential(1).split('e');
    return `${m}×10${[...String(+e)].map((ch) => SUP[ch]).join('')}`;
  };
  const comma = (n) => Math.round(n).toLocaleString('en-US');
  const short = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 1 : 2)} M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)} k` : `${Math.round(n)}`);

  // ================================================================================================
  // The scene
  // ================================================================================================
  const SWATCHES = [[1, 1, 1], [1, 0.82, 0.36], [1, 0.45, 0.2], [0.95, 0.25, 0.55], [0.55, 0.4, 1], [0.2, 0.75, 1], [0.3, 0.9, 0.5]];
  const PAPER = [0.035, 0.047, 0.078];
  const WINDOW = [0, 0, 1, 1];
  const lerpRect = (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) });
  const bind = (target, prefix) => Object.fromEntries(target.textures.map((x, i) => [`${prefix}${i}`, x]));

  function createScene(G, env) {
    const N = GRID;
    const memory = createMemory(G, env, N);
    const net = createNet(G, { res: N, rng: env.rng(1) });
    const viewer = createViewer(G, net, N, { keepLayers: true });
    const focus = salientPoints(memory.pixels, N, 24);
    memory.pixels = null;

    const defines = `#define TILE ${TILE}\n#define GRID ${N}\n#define WG ${net.g}\n#define SLOTS ${SLOTS}\n`;
    const program = (name, fs, vs) => G.program(defines + fs, { name: `mind-${name}`, vertex: vs && defines + vs });
    const prog = {
      backdrop: program('backdrop', BACKDROP),
      picture: program('picture', PICTURE),
      ambient: program('ambient', AMBIENT),
      atlas: program('atlas', ATLAS),
      squares: program('squares', SQUARES_FS, SQUARES_VS),
      edges: program('edges', EDGE_FS, EDGE_VS),
      beam: program('beam', BEAM_FS, BEAM_VS),
      dots: program('dots', DOTS_FS, DOTS_VS),
      scatter: program('scatter', SCATTER_FS, SCATTER_VS),
      text: program('text', TEXT),
      paint: program('paint', PAINT),
      xrayMap: program('xray-map', XRAY_MAP),
      xrayAct: program('xray-act', XRAY_ACT),
    };
    // Brush strokes blend into the pad; without EXT_float_blend (older iPhones) a 32-bit target rejects them.
    const pad = G.target(N, N, { format: G.ext.floatBlend ? 'rgba32f' : 'rgba16f', filter: 'linear' });
    const paper = G.program(`out vec4 o; void main() { o = vec4(${PAPER.map((v) => v.toFixed(3)).join(', ')}, 1.0); }`, { name: 'mind-paper' });
    const ambient = G.target(12, 12, { format: 'rgba16f' });
    const atlas = G.target(TILE * SLOTS, TILE * net.hidden, { format: 'rgba16f' });
    const hero = G.target(HERO, HERO, { format: 'rgba16f' });
    const xrayW = G.target(392, 128, { format: 'rgba16f', filter: 'nearest' });
    const xrayG = G.target(392, 128, { format: 'rgba16f', filter: 'nearest' });
    const xrayA = G.target(128, 72, { format: 'rgba16f', filter: 'nearest' });

    const text = Object.fromEntries(['frame', 'caption', 'open', 'headline', 'line', 'stats', 'loss', 'pad'].map((k) => [k, textLayer(G)]));

    // Loss readback through a pixel buffer: issued at step n, read 6 updates later (deterministic).
    const gl = G.gl;
    const pbo = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, net.HISTORY * 16, gl.STREAM_READ);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const ring = new Float32Array(net.HISTORY * 4);

    let S; // all mutable state, rebuilt by reset()
    function reset() {
      net.reset();
      G.quad(paper, {}, pad);
      G.clear(ambient);
      S = {
        updates: 0, acc: 0, rate: 0, lr: 0, samples: 0,
        loss: [], lossIter: [], read: 0, pending: null, ema: 0,
        drawing: false, padMode: false, padK: 0, brush: 0.022, colour: 1, hue: 0, last: null,
        strokeAt: -1e9, recallAt: null, cycle: 0, touched: false,
        layoutSig: '', textEpoch: -1, lastRender: -10, quarter: 0, hero: { iteration: -1, strips: 0 },
      };
    }
    reset();

    // --- layout (design space 1600 x 900, origin top-left) -----------------------------------------
    // k is 0 for the show and 1 with the drawing pad out, which squeezes the diagram to the right.
    let W = env.width, H = env.height;
    function layout(w, h, k) {
      const u = Math.min(w / 1600, h / 900), ox = (w - 1600 * u) / 2, oy = (h - 900 * u) / 2;
      const R = (x, y, rw, rh) => ({ x: Math.round(ox + x * u), y: Math.round(oy + y * u), w: Math.round(rw * u), h: Math.round(rh * u) });
      const mix = (a, b) => lerp(a, b, k);
      const tile = mix(78, 66), gap = 10, top = mix(140, 150);
      const rows = [0, 1, 2, 3, 4].map((i) => top + i * (tile + gap));
      const mid = top + (5 * tile + 4 * gap) / 2;
      return {
        u, k, w, h, ox, oy,
        recon: R(892, 134, 656, 656),
        memory: R(mix(660, 52), mix(650, 134), mix(188, 400), mix(188, 400)),
        tiles: [206, 374, 542, 710].map((x, l) => rows.map((y) => R(mix(x, 490 + 98 * l), y, tile, tile))),
        inputs: [rows[1], rows[3]].map((y) => R(56, y + (tile - 64) / 2, 64, 64)),
        ports: [-46, 0, 46].map((dy) => R(870, mid + dy - 8, 16, 16)),
        loss: R(52, 650, mix(580, 808), 220),
        stats: R(892, 806, 656, 64),
        swatches: SWATCHES.map((_, i) => R(52 + i * 44, 546, 30, 30)),
        rainbow: R(52 + SWATCHES.length * 44, 546, 30, 30),
        clear: R(52, 588, 100, 36),
        recall: R(162, 588, 300, 36),
        forget: R(472, 588, 116, 36),
      };
    }
    // The square picture scaled to cover the whole frame, set a little low so the ring stays in view.
    function cover(L, zoom = 1) {
      const s = Math.max(L.w, L.h) * zoom;
      return { x: (L.w - s) / 2, y: (L.h - s) / 2 + 50 * L.u * zoom, w: s, h: s };
    }
    const gl4 = (r) => [r.x, H - r.y - r.h, r.w, r.h]; // bottom-left origin
    const inside = (r, x, y) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;

    // --- where the show is ---------------------------------------------------------------------------
    const isFree = (ctx) => ctx.mode === 'sandbox' || S.padMode || S.drawing || S.recallAt !== null;
    // 0..1 ramps: the opening picture's flight, the dashboard, the full-frame recall and its break-up.
    const stage = (t, free) => ({
      fly: free ? 1 : ease.inOut(clamp((t - CUE.fly) / 0.9)),
      dash: free ? 1 : 1 - smoothstep(CUE.recall, CUE.recall + 0.45, t),
      grow: free ? 0 : ease.inOut(clamp((t - CUE.recall) / 1.3)),
      line: free ? 0 : smoothstep(CUE.line, CUE.line + 0.6, t) * (1 - smoothstep(CUE.scatter - 0.1, CUE.scatter + 0.15, t)),
      scatter: free ? 0 : clamp((t - CUE.scatter) / (CUE.end - CUE.scatter)),
    });

    // --- interaction ---------------------------------------------------------------------------------
    function paint(a, b, t) {
      const colour = S.colour < SWATCHES.length ? SWATCHES[S.colour] : hsv(S.hue);
      G.quad(prog.paint, { uA: a, uB: b, uRadius: S.brush, uColor: colour }, pad, { blend: 'alpha' });
      S.strokeAt = t;
    }
    const hsv = (h) => [0, 2 / 3, 1 / 3].map((o) => clamp(Math.abs(((h + o) % 1) * 6 - 3) - 1, 0, 1) * 0.92 + 0.08);

    function interact(ctx) {
      const input = ctx.input;
      // nothing to click while the recall fills the frame
      if (ctx.mode !== 'sandbox' && !S.padMode && ctx.t >= CUE.recall) return;
      if (input.down || input.pressed) S.touched = true;
      if (input.wheel) S.brush = clamp(S.brush * Math.pow(1.12, -input.wheel), 0.006, 0.09);
      const L = layout(W, H, S.padK);
      const x = input.x * W, y = (1 - input.y) * H;
      if (input.pressed) {
        if (S.padMode && inside(L.recall, x, y)) { S.drawing = false; S.recallAt = ctx.t; net.restart(); return; }
        if (S.padMode && inside(L.clear, x, y)) { startDrawing(true, ctx.t); return; }
        if (S.padMode && inside(L.forget, x, y)) { net.reset(); S.loss.length = 0; S.lossIter.length = 0; S.read = 0; S.pending = null; S.ema = 0; S.samples = 0; S.recallAt = ctx.t; return; }
        if (S.padMode) {
          const hit = L.swatches.findIndex((r) => inside(r, x, y));
          if (hit >= 0) { S.colour = hit; return; }
          if (inside(L.rainbow, x, y)) { S.colour = SWATCHES.length; return; }
        }
        if (inside(L.memory, x, y)) {
          S.padMode = true;
          if (!S.drawing) startDrawing(true, ctx.t);
          S.last = null;
        } else S.last = undefined;
      }
      if (input.down && S.drawing && S.last !== undefined && inside(L.memory, x, y)) {
        const uv = [(x - L.memory.x) / L.memory.w, 1 - (y - L.memory.y) / L.memory.h];
        const from = S.last || uv;
        S.hue = (S.hue + Math.hypot(uv[0] - from[0], uv[1] - from[1]) * 0.9) % 1;
        paint(from, uv, ctx.t);
        S.last = uv;
      }
      if (input.released) S.last = null;
    }
    function startDrawing(wipe, t) {
      if (wipe) G.quad(paper, {}, pad);
      S.drawing = true;
      S.strokeAt = t;
      net.restart();
    }

    // Time the training schedule is at: show time, or a repeating cycle in the sandbox.
    function schedule(ctx) {
      if (ctx.mode !== 'sandbox' || S.touched || ctx.t < 22) return { t: ctx.t, cycle: 0 };
      return { t: ((ctx.t - 22) % 26), cycle: 1 + Math.floor((ctx.t - 22) / 26) };
    }

    // --- loss readback -------------------------------------------------------------------------------
    function pollLoss() {
      if (S.pending && S.updates >= S.pending.at + 6) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, ring);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        for (let i = Math.max(S.read, S.pending.iteration - net.HISTORY); i < S.pending.iteration; i++) {
          const v = ring[(i % net.HISTORY) * 4];
          S.ema = S.ema ? S.ema * 0.92 + v * 0.08 : v;
          S.loss.push(v);
          S.lossIter.push(i + 1);
        }
        S.read = S.pending.iteration;
        S.pending = null;
      }
      if (!S.pending && net.iteration > S.read) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, net.history.fbo);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
        gl.readPixels(0, 0, net.HISTORY, 1, gl.RGBA, gl.FLOAT, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        S.pending = { at: S.updates, iteration: net.iteration };
      }
    }

    // --- update --------------------------------------------------------------------------------------
    function update(ctx) {
      if (ctx.mode === 'sandbox') S.padMode = true;
      interact(ctx);
      const padTo = S.padMode ? 1 : 0;
      S.padK = Math.abs(padTo - S.padK) < 0.004 ? padTo : lerp(S.padK, padTo, 0.12); // lands, so the labels do too
      const sched = schedule(ctx);
      if (sched.cycle !== S.cycle) {
        S.cycle = sched.cycle; // the sandbox forgets and relearns, forever
        net.reset();
        S.loss.length = 0; S.lossIter.length = 0; S.read = 0; S.pending = null; S.ema = 0; S.samples = 0;
      }
      const target = S.drawing ? pad : memory.target;
      const free = S.drawing || S.recallAt !== null; // the user is in charge
      const recalling = ctx.mode !== 'sandbox' && !free && ctx.t >= CUE.recall; // done learning
      S.rate = free ? PEAK * 0.75 : recalling ? 0 : rateAt(sched.t);
      S.acc += S.rate;
      while (S.acc >= 1) {
        S.acc -= 1;
        const since = ctx.t - (S.drawing ? S.strokeAt : S.recallAt ?? 0);
        S.lr = free ? Math.min(1, (net.adamSteps + 1) / 20) * Math.max(2.5e-4, 8e-4 * Math.exp(-Math.max(0, since - 1) / 4)) : lrAt(net.iteration);
        net.step(target, S.lr);
        S.samples += net.batch;
      }
      S.updates++;
      pollLoss();
    }

    // --- the diagram ---------------------------------------------------------------------------------
    // A "thought": one pixel at a time is sent through the network, forward then backward.
    const THOUGHT = 1.5;
    function thought(t) {
      const k = Math.max(0, Math.floor((t - 0.4) / THOUGHT)), phase = t < 0.4 ? 0 : ((t - 0.4) / THOUGHT) % 1;
      const p = focus[(k * 7) % Math.max(1, focus.length)] || { x: 0, y: 0 };
      // jitter so it visits different pixels of each detailed spot
      const h = (n) => ((Math.sin(n * 127.1) * 43758.5453) % 1);
      const x = clamp(p.x + h(k + 1) * 0.04, -0.98, 0.98), y = clamp(p.y + h(k + 7) * 0.04, -0.98, 0.98);
      return { k, phase, x, y };
    }
    // Forward then backward waves sweeping the columns, in screen x.
    function waves(L, th) {
      const u = L.u, x0 = L.inputs[0].x - 20 * u, x1 = L.ports[0].x + 40 * u;
      return {
        uFwd: lerp(x0, x1, clamp((th.phase - 0.1) / 0.42)),
        uFwdK: smoothstep(0.08, 0.14, th.phase) * (1 - smoothstep(0.5, 0.58, th.phase)),
        uBwd: lerp(x1, x0, clamp((th.phase - 0.6) / 0.36)),
        uBwdK: net.iteration > 0 ? smoothstep(0.58, 0.64, th.phase) * (1 - smoothstep(0.93, 1.0, th.phase)) : 0,
      };
    }

    function drawEdges(L, dst, wave, alpha, kick) {
      const middle = (r) => H - r.y - r.h / 2;
      G.draw(prog.edges, {
        uP: net.params.read.textures[0], uPick: SHOWN.flat(),
        uLeft: [0, ...L.tiles.map((c) => c[0].x), L.ports[0].x],
        uRight: [L.inputs[0].x + L.inputs[0].w, ...L.tiles.map((c) => c[0].x + c[0].w), 0],
        uRowY: L.tiles[0].map(middle), uInY: L.inputs.map(middle), uOutY: L.ports.map(middle),
        uRes: [W, H], uU: L.u, uAlpha: alpha, uInputs: 1 - L.k, uKick: kick, ...wave,
      }, dst, { mode: G.gl.TRIANGLE_STRIP, count: 66, instances: 46, blend: 'add' });
    }

    function drawSquares(L, dst, wave, alpha, probe) {
      const rects = [], info = [];
      const add = (r, kind, slot, layer, opacity = 1) => { rects.push(...gl4(r)); info.push(kind, slot, layer, opacity); };
      L.tiles.forEach((column, l) => column.forEach((r, i) => add(r, 0, i, l)));
      L.inputs.forEach((r, i) => add(r, 1 + i, 0, 0, 1 - L.k));
      L.ports.forEach((r, i) => add(r, 3 + i, 0, 0));
      G.draw(prog.squares, { uRect: rects, uInfo: info, uRes: [W, H], uU: L.u, uAlpha: alpha, uAtlas: atlas, uProbe: probe, ...wave },
        dst, { mode: G.gl.TRIANGLE_STRIP, count: 4, instances: info.length / 4, blend: 'premult' });
    }

    // The shown neurons' pictures, from the layer buffers of the viewer's last evaluation. One layer
    // per frame is enough (the fetches are scattered and cost ~0.6 ms a layer); all after a seek.
    function drawAtlas(only = null) {
      SHOWN.forEach((pick, l) => {
        if (only !== null && l !== only) return;
        G.quad(prog.atlas, { ...bind(viewer.layers[l], 'uA'), uPick: pick, uOrigin: [0, l * TILE] },
          atlas, { viewport: [0, l * TILE, TILE * SLOTS, TILE] });
      });
    }

    // The recall at twice the training resolution (the network is continuous, so it can be asked in
    // between), a strip per frame; all at once after a seek.
    function drawHero(sequential) {
      if (S.hero.iteration !== net.iteration) S.hero = { iteration: net.iteration, strips: 0 };
      const until = sequential ? Math.min(STRIPS, S.hero.strips + 1) : STRIPS;
      for (const rows = HERO / STRIPS; S.hero.strips < until; S.hero.strips++) {
        const k = S.hero.strips;
        viewer.evaluate([0, -1 + (2 * k + 1) / STRIPS, 1, 1 / STRIPS], [HERO, rows], null, hero, [0, k * rows]);
      }
    }

    function drawPicture(dst, r, image, { alpha = 1, sharp = image, sharpK = 0, tint = [0, 0, 0], glow = 0, frame = 0, probe = [0, 0, 0, 0], u }) {
      if (alpha <= 0.001) return;
      G.quad(prog.picture, { uRect: gl4(r), uImage: image, uSharp: sharp, uSharpK: sharpK, uAlpha: alpha, uTint: tint, uGlow: glow, uFrame: frame, uProbe: probe, uU: u },
        dst, { blend: 'premult' });
    }

    // --- text ----------------------------------------------------------------------------------------
    function drawFrameText(L) {
      const u = L.u, sub = { weight: 400, spacing: 0.01 };
      text.frame.draw({ x: 0, y: 0, w: L.w, h: L.h }, (c) => {
        const rec = L.recon, mem = L.memory, top = rec.y - 13 * u;
        const left = lerp(L.inputs[0].x - 4 * u, L.tiles[0][0].x, L.k), right = L.ports[0].x + L.ports[0].w;
        label(c, 'THE MIND', left, top, 20 * u, ACCENT);
        label(c, 'SIREN · 2 → 128 × 4 → 3', right - 6 * u, top, 18 * u, DIM, { ...sub, align: 'right' });
        label(c, 'RECONSTRUCTION', rec.x, top, 20 * u, ACCENT);
        label(c, 'the network, asked pixel by pixel', rec.x + rec.w, top, 18 * u, DIM, { ...sub, align: 'right' });

        const foot = L.tiles[0][4].y + L.tiles[0][4].h + 28 * u;
        L.tiles.forEach((column, l) => label(c, `layer ${l + 1}`, column[0].x + column[0].w / 2, foot, 18 * u, INK, { ...sub, align: 'center' }));
        label(c, S.drawing ? 'YOUR DRAWING' : 'THE MEMORY', mem.x, mem.y - 12 * u, 18 * u, S.drawing ? ACCENT : GOLD);
        if (L.k > 0.5) return; // no room beside the pad
        label(c, 'r, g, b', right, foot, 18 * u, INK, { ...sub, align: 'right' });
        label(c, 'x, y', L.inputs[0].x + L.inputs[0].w / 2, foot, 18 * u, INK, { ...sub, align: 'center' });
        label(c, 'dots: this minibatch', mem.x, mem.y + mem.h + 24 * u, 18 * u, DIM, sub);
        let x = left + 188 * u;
        for (const [colour, name] of [['#ffc978', 'forward pass'], ['#d669ff', 'gradient']]) {
          c.fillStyle = colour;
          c.fillRect(x, top - 7 * u, 20 * u, 3 * u);
          label(c, name, x + 28 * u, top, 18 * u, DIM, sub);
          x += 28 * u + c.measureText(name).width + 28 * u;
        }
      });
      // its own layer: the title card stands here for the first few seconds
      const line = { x: Math.round(L.inputs[0].x - 4 * u), y: Math.round(L.tiles[0][4].y + L.tiles[0][4].h + 38 * u), w: Math.round(660 * u), h: Math.round(30 * u) };
      text.caption.draw(line, (c) => {
        label(c, 'each square: one neuron’s output over every (x, y) · 5 of 128 per layer', 0, 20 * u, 18 * u, DIM, sub);
      });
    }

    // The big lines: over the opening picture, the fact once learning is under way, and the recall.
    function drawTitles(L) {
      const u = L.u;
      const shade = (c, w, h, from, to) => {
        const g = c.createLinearGradient(0, from, 0, to);
        g.addColorStop(0, 'rgba(0,0,0,0.7)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
        c.fillStyle = g;
        c.fillRect(0, 0, w, h);
        c.shadowColor = 'rgba(0,0,0,0.85)';
        c.shadowBlur = 16 * u;
      };
      text.open.draw({ x: 0, y: 0, w: L.w, h: Math.round(L.oy + 250 * u) }, (c, w, h) => {
        shade(c, w, h, 0, h);
        label(c, 'WHAT IT SAW', w / 2, L.oy + 112 * u, 76 * u, '#ffffff', { weight: 200, spacing: 0.16, align: 'center' });
        label(c, memory.source === 'spacetime' ? 'Act III, nine seconds in' : 'a procedural stand-in', w / 2, L.oy + 164 * u, 28 * u, GOLD, { weight: 400, spacing: 0.06, align: 'center' });
      });
      text.headline.draw({ x: 0, y: Math.round(L.oy + 26 * u), w: L.w, h: Math.round(70 * u) }, (c, w) => {
        centred(c, [['442,368 values', GOLD], [' seen. ', '#f4f7ff'], ['50,307 numbers', ACCENT], [' to remember them.', '#f4f7ff']], w / 2, 50 * u, 40 * u, 300);
      });
      text.line.draw({ x: 0, y: L.h - Math.round(260 * u), w: L.w, h: Math.round(260 * u) }, (c, w, h) => {
        shade(c, w, h, h, 0);
        centred(c, [['recalled from ', '#ffffff'], ['50,307 numbers', ACCENT]], w / 2, h - 76 * u, 68 * u, 200);
      });
    }

    function drawStats(L) {
      const u = L.u;
      const mse = S.ema;
      const psnr = mse > 0 ? -10 * Math.log10(mse) : 0;
      const items = [
        ['ITERATION', comma(net.iteration), 0],
        ['PSNR', psnr ? `${psnr.toFixed(1)} dB` : '—', 162],
        ['LOSS (MSE)', sci(mse), 326],
        ['SAMPLES SEEN', short(S.samples), 500],
      ];
      text.stats.draw(L.stats, (c) => {
        for (const [name, value, x] of items) {
          label(c, name, x * u, 18 * u, 18 * u, DIM, { spacing: 0.06 });
          label(c, value, x * u, 57 * u, 33 * u, name === 'PSNR' ? '#ffffff' : INK, { weight: name === 'PSNR' ? 400 : 200, spacing: 0, font: EM.fonts.MONO });
        }
      });
    }

    function drawLoss(L) {
      const u = L.u, plain = { weight: 400, spacing: 0 };
      text.loss.draw(L.loss, (c, w, h) => {
        const x0 = 52 * u, x1 = w - 66 * u, y0 = 38 * u, y1 = h - 30 * u;
        // log10 MSE; a very easy drawing can go below 40 dB, so the axis follows
        const top = 0, bottom = Math.max(-6, Math.min(-4, Math.floor(Math.log10(S.loss.reduce((m, v) => Math.min(m, v || m), 1)))));
        const Y = (v) => y0 + ((top - clamp(Math.log10(v), bottom, top)) / (top - bottom)) * (y1 - y0);
        const last = S.lossIter.length ? S.lossIter[S.lossIter.length - 1] : 0;
        const span = Math.max(100, last * 1.05);
        const X = (it) => x0 + (it / span) * (x1 - x0);
        label(c, 'TRAINING LOSS', 0, 18 * u, 18 * u, ACCENT);
        label(c, 'per minibatch, log scale', 208 * u, 18 * u, 18 * u, DIM, { weight: 400, spacing: 0.01 });
        label(c, 'PSNR', w, 18 * u, 18 * u, DIM, { align: 'right' });
        for (let e = top; e >= bottom; e--) { // gridlines at powers of ten
          const y = Math.round(Y(10 ** e)) + 0.5;
          c.fillStyle = 'rgba(143,208,255,0.13)';
          c.fillRect(x0, y, x1 - x0, 1);
          label(c, e ? `10${SUP['-']}${SUP[-e]}` : '1', x0 - 10 * u, y + 6 * u, 18 * u, DIM, { ...plain, align: 'right' });
          label(c, `${e ? -10 * e : 0} dB`, x1 + 10 * u, y + 6 * u, 18 * u, DIM, plain);
        }
        c.fillStyle = 'rgba(143,208,255,0.3)';
        c.fillRect(x0, y1 + 0.5, x1 - x0, 1);
        const step = [25, 50, 100, 250, 500, 1000, 2500, 5000].find((s) => span / s <= 5) || 10000;
        for (let it = 0; it <= span; it += step) label(c, comma(it), X(it), h - 6 * u, 18 * u, DIM, { ...plain, align: 'center' });
        if (!S.loss.length) return;
        // one point per pixel column: mean of the minibatches that fall into it
        const points = [];
        let bin = -1, sum = 0, n = 0, itSum = 0;
        const flush = () => { if (n) points.push([X(itSum / n), sum / n]); sum = 0; n = 0; itSum = 0; };
        for (let i = 0; i < S.loss.length; i++) {
          const b = Math.floor(X(S.lossIter[i]) / (2 * u));
          if (b !== bin) { flush(); bin = b; }
          sum += S.loss[i]; itSum += S.lossIter[i]; n++;
        }
        flush();
        const path = () => {
          c.beginPath();
          points.forEach(([x, v], i) => (i ? c.lineTo(x, Y(v)) : c.moveTo(x, Y(v))));
        };
        const grad = c.createLinearGradient(0, y0, 0, y1);
        grad.addColorStop(0, 'rgba(70,150,255,0.3)');
        grad.addColorStop(1, 'rgba(70,150,255,0.0)');
        path();
        c.lineTo(points[points.length - 1][0], y1);
        c.lineTo(points[0][0], y1);
        c.fillStyle = grad;
        c.fill();
        path();
        c.lineWidth = 3 * u;
        c.lineJoin = 'round';
        c.strokeStyle = '#a8dcff';
        c.shadowColor = '#3a9bff';
        c.shadowBlur = 12 * u;
        c.stroke();
        const [hx, hv] = points[points.length - 1];
        c.beginPath();
        c.arc(hx, Y(hv), 5 * u, 0, Math.PI * 2);
        c.fillStyle = '#ffffff';
        c.fill();
      });
    }

    function drawPadText(L) {
      const u = L.u;
      const r = { x: L.memory.x, y: L.memory.y, w: Math.max(L.memory.w, Math.round(548 * u)), h: L.forget.y + L.forget.h - L.memory.y + Math.round(8 * u) };
      text.pad.draw(r, (c) => {
        const local = (q) => [q.x - r.x, q.y - r.y, q.w, q.h];
        if (!S.drawing) {
          c.shadowColor = '#000';
          c.shadowBlur = 8 * u;
          label(c, 'draw here to teach it something new', L.memory.w / 2, L.memory.h - 18 * u, 20 * u, '#fff', { weight: 500, spacing: 0.02, align: 'center' });
          c.shadowBlur = 0;
        }
        L.swatches.forEach((q, i) => {
          const [x, y, w] = local(q);
          c.beginPath();
          c.arc(x + w / 2, y + w / 2, w / 2 - 3 * u, 0, Math.PI * 2);
          c.fillStyle = `rgb(${SWATCHES[i].map((v) => Math.round(v * 255)).join(',')})`;
          c.fill();
          if (S.colour === i) { c.lineWidth = 2 * u; c.strokeStyle = '#fff'; c.beginPath(); c.arc(x + w / 2, y + w / 2, w / 2, 0, Math.PI * 2); c.stroke(); }
        });
        {
          const [x, y, w] = local(L.rainbow);
          const g = c.createConicGradient(0, x + w / 2, y + w / 2);
          for (let i = 0; i <= 6; i++) g.addColorStop(i / 6, `hsl(${i * 60},90%,62%)`);
          c.beginPath();
          c.arc(x + w / 2, y + w / 2, w / 2 - 3 * u, 0, Math.PI * 2);
          c.fillStyle = g;
          c.fill();
          if (S.colour === SWATCHES.length) { c.lineWidth = 2 * u; c.strokeStyle = '#fff'; c.beginPath(); c.arc(x + w / 2, y + w / 2, w / 2, 0, Math.PI * 2); c.stroke(); }
        }
        const button = (q, name, strong) => {
          const [x, y, w, h] = local(q);
          c.beginPath();
          c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, h / 2);
          c.fillStyle = strong ? 'rgba(60,130,210,0.35)' : 'rgba(10,16,28,0.7)';
          c.fill();
          c.strokeStyle = 'rgba(160,205,255,0.55)';
          c.lineWidth = 1;
          c.stroke();
          label(c, name, x + w / 2, y + h / 2 + 6.5 * u, 18 * u, INK, { spacing: 0.06, align: 'center' });
        };
        button(L.clear, 'CLEAR');
        button(L.recall, '↺ RELEARN THE MEMORY', S.drawing);
        button(L.forget, 'FORGET');
      });
    }

    // --- render --------------------------------------------------------------------------------------
    function render(dst, ctx) {
      W = dst.w;
      H = dst.h;
      const L = layout(W, H, S.padK);
      const u = L.u;
      const t = ctx.t;
      const free = isFree(ctx);
      const st = stage(t, free);
      const recalling = st.grow > 0;
      const sequential = ctx.frame >= S.lastRender && ctx.frame - S.lastRender <= 6; // tolerates dropped frames
      S.lastRender = ctx.frame;

      // the reconstruction: a quarter of the points per rendered frame, all of them after a seek
      if (!recalling || S.hero.strips < STRIPS || !sequential) {
        S.quarter = (S.quarter + 1) % 4;
        viewer.render(WINDOW, N, sequential ? S.quarter : null);
      }
      const image = viewer.image(N);
      // the neurons' pictures come from the same evaluation (which the recall strips then overwrite)
      if (!recalling || !sequential) drawAtlas(sequential ? S.quarter : null);
      if (recalling) drawHero(sequential);
      G.quad(prog.ambient, { uImage: image }, ambient);

      // the thought currently flowing through the network
      const th = thought(t);
      const wave = waves(L, th);
      const probe = [th.x * 0.5 + 0.5, th.y * 0.5 + 0.5];
      const probeK = smoothstep(0.0, 0.08, th.phase) * (1 - smoothstep(0.85, 1.0, th.phase)) * (st.fly >= 1 ? 1 : 0);

      // the opening picture, flying to its slot; at the end the reconstruction grows over everything
      const reconRect = lerpRect(L.recon, cover(L, 1 + 0.07 * smoothstep(CUE.recall + 0.8, CUE.end, t)), st.grow);
      const memoryRect = lerpRect(cover(L), L.memory, st.fly);
      G.quad(prog.backdrop, {
        uRes: [W, H], uU: u, uTime: t, uKick: ctx.audio.kick, uWake: smoothstep(0.0, 3.0, t) * (1 - st.grow),
        uRecon: gl4(reconRect), uAmbient: ambient, uDim: 1 - st.grow,
      }, dst);
      // the diagram and the reconstruction come up as the picture leaves them room
      const shown = smoothstep(0.1, 0.75, st.fly);
      if (st.dash * shown > 0.001) {
        drawEdges(L, dst, wave, st.dash * shown, ctx.audio.kick);
        drawSquares(L, dst, wave, st.dash * shown, [...probe, probeK]);
      }
      const framed = smoothstep(0.02, 0.4, st.fly); // a card in flight, then a panel
      const memoryPicture = () => drawPicture(dst, memoryRect, S.drawing ? pad : memory.target, {
        alpha: st.dash, tint: [lerp(0.5, 0.2, L.k), lerp(0.36, 0.55, L.k), lerp(0.14, 0.9, L.k)], glow: 0.07 * framed, frame: framed, u,
      });
      const reconPicture = () => drawPicture(dst, reconRect, image, {
        alpha: shown * (1 - smoothstep(0, 0.22, st.scatter)), sharp: hero, sharpK: recalling ? smoothstep(CUE.recall + 0.2, CUE.recall + 0.7, t) : 0,
        tint: [0.16, 0.3, 0.52], glow: 0.12 * (1 - st.grow), frame: 1 - st.grow, probe: [...probe, probeK * (1 - st.grow), 0], u,
      });
      if (recalling) { memoryPicture(); reconPicture(); } else { reconPicture(); memoryPicture(); }

      // the latest minibatch, over the memory
      if (net.iteration > 0 && !S.padMode && st.fly >= 1 && st.dash > 0.001) {
        const b = net.batchT.textures;
        G.points(prog.dots, net.batch, { uB0: b[0], uB1: b[1], uB2: b[2], uB3: b[3], uRect: gl4(L.memory), uRes: [W, H], uPx: Math.max(1, 1.4 * u), uAmt: 0.13 * st.dash }, dst, { blend: 'add' });
      }
      // colour back out: from the outputs to the pixel
      const amt = smoothstep(0.45, 0.5, th.phase) * (1 - smoothstep(0.72, 0.85, th.phase)) * st.dash * (st.fly >= 1 ? 1 : 0);
      if (amt > 0.001 && !S.padMode) {
        const out = L.ports[1], from = [out.x + out.w, H - out.y - out.h / 2];
        const to = [L.recon.x + probe[0] * L.recon.w, H - L.recon.y - L.recon.h + probe[1] * L.recon.h];
        G.draw(prog.beam, {
          uA: from, uB: [from[0] + 100 * u, from[1]], uC: [to[0] - 120 * u, to[1]], uD: to, uRes: [W, H], uWidth: 2.6 * u,
          uColor: [0.9, 0.93, 1.0], uHead: clamp((th.phase - 0.47) / 0.16), uBase: 0.07, uAmt: amt * 0.8,
        }, dst, { mode: G.gl.TRIANGLE_STRIP, count: 98, blend: 'add' });
      }
      if (st.scatter > 0) {
        const spacing = Math.max(3, H / 270), grid = [Math.ceil(W / spacing), Math.ceil(H / spacing)];
        G.points(prog.scatter, grid[0] * grid[1], { uImage: hero, uRect: gl4(reconRect), uRes: [W, H], uGrid: grid, uS: st.scatter }, dst, { blend: 'add' });
      }

      // text, refreshed a few times per second
      const epoch = Math.floor(ctx.frame / 6);
      const sig = `${W}x${H}:${S.padMode}:${S.drawing}:${S.colour}:${S.padK === 1 ? 'in' : Math.round(L.k * 40)}`;
      const relayout = sig !== S.layoutSig || !sequential;
      if (relayout) {
        drawFrameText(L);
        drawTitles(L);
        if (S.padMode) drawPadText(L);
        S.layoutSig = sig;
      }
      if (relayout || epoch !== S.textEpoch) {
        drawStats(L);
        drawLoss(L);
        S.textEpoch = epoch;
      }
      const written = st.dash * smoothstep(0.94, 1.0, st.fly);
      text.frame.blit(prog.text, dst, written);
      text.stats.blit(prog.text, dst, written);
      const late = free ? 1 : smoothstep(4.4, 5.0, t); // after the title card
      if (L.k <= 0.5) text.caption.blit(prog.text, dst, written * late);
      text.loss.blit(prog.text, dst, written * late);
      if (S.padMode) text.pad.blit(prog.text, dst, smoothstep(0.3, 0.9, L.k));
      if (!free) {
        const head = smoothstep(CUE.headline, CUE.headline + 0.45, t) * st.dash;
        text.open.blit(prog.text, dst, 1 - smoothstep(0.0, 0.25, st.fly));
        text.headline.blit(prog.text, dst, head, (1 - head) * 12 * u);
        text.line.blit(prog.text, dst, st.line);
      }
    }

    // --- x-ray and HUD -------------------------------------------------------------------------------
    function debug() {
      const p = net.params.read.textures[0];
      const gr = net.grad.textures;
      G.quad(prog.xrayMap, { uT0: p, uT1: p, uT2: p, uT3: p, uMode: 0, uScale: [30, 30, 30] }, xrayW);
      G.quad(prog.xrayMap, { uT0: gr[0], uT1: gr[1], uT2: gr[2], uT3: gr[3], uMode: 1, uScale: [3e3, 3e3, 3e3] }, xrayG);
      G.quad(prog.xrayAct, { uZ: net.z[2].textures[0] }, xrayA);
      return [
        { label: 'weights of layers 2-4 (+ orange, - blue)', tex: xrayW, mode: 'signed', scale: 1 },
        { label: 'their gradients, last minibatch', tex: xrayG, mode: 'signed', scale: 1 },
        { label: 'layer 3 activations: 128 neurons x 72 samples', tex: xrayA, mode: 'signed', scale: 1 },
        { label: 'the memory (training target)', tex: S.drawing ? pad : memory.target, mode: 'rgb', scale: 1 },
      ];
    }

    return {
      reset,
      update,
      render,
      resize(w, h) { W = w; H = h; if (S) S.layoutSig = ''; },
      debug,
      post(ctx) { return { bloom: 0.22 + 0.4 * stage(ctx.t, isFree(ctx)).scatter }; },
      stats() {
        const psnr = S.ema > 0 ? (-10 * Math.log10(S.ema)).toFixed(1) : '—';
        return [
          `iteration ${comma(net.iteration)} · lr ${S.lr.toExponential(1)} · Adam β ${net.betas.join('/')}`,
          `batch ${comma(net.batch)} · ${S.rate.toFixed(2)} steps/frame · PSNR ${psnr} dB`,
          `target: ${memory.source === 'spacetime' ? 'Act III snapshot' : 'procedural stand-in'} ${N}×${N}`,
        ];
      },
      dispose() {
        net.dispose();
        viewer.dispose();
        [memory.target, pad, ambient, atlas, hero, xrayW, xrayG, xrayA].forEach((x) => x.dispose());
        Object.values(text).forEach((l) => l.dispose());
        gl.deleteBuffer(pbo);
      },
    };
  }

  EM.mindNet = { create: createNet, viewer: createViewer, fallback: FALLBACK, OMEGA };

  EM.scene({
    id: 'mind',
    title: 'Mind',
    tagline: 'It saw a black hole. Now it learns to remember it.',
    math: '\\theta_{t+1} \\leftarrow \\theta_t - \\eta\\,\\frac{\\hat{m}_t}{\\sqrt{\\hat{v}_t} + \\epsilon}',
    facts: [
      'SIREN 2→128×4→3: 50,307 parameters, trained on the GPU',
      'Forward, backprop and Adam: WebGL2 fragment shaders',
      'Gradients checked against a JavaScript reference',
      'Each step: 4,096 random pixels of the memory',
      'Squares: live neuron outputs; lines: live weights',
      '442,368 pixel values, recalled from 50,307 parameters',
    ],
    controls: 'draw on the pad · scroll: brush size',
    cardOut: 3.4,
    sandboxCard: false,
    post: { tonemap: 'none', bloom: 0.22, exposure: 1, vignette: 0.2, grain: 0.015, aberration: 0 },
    create: createScene,
  });
})();
