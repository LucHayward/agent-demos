/* ─────────────────────────────────────────────────────────────────────────────
   LOOKING UP — a neural network that knows nothing is trained while you watch. It
   learns to say hello, and then to draw the universe the film opened with.
   It is a function (x, y) → (r, g, b): three hidden layers of 256 sine neurons,
   133,123 parameters. The forward pass, back-propagation and the optimisers, Adam
   and Muon, are fragment shaders. Every pane of glass is one neuron, and what it
   shows is what that neuron answers at every place in the picture.
     Sitzmann et al. 2020, Implicit neural representations with periodic activation functions
     Rumelhart, Hinton & Williams 1986, Learning representations by back-propagating errors
     Kingma & Ba 2015, Adam: a method for stochastic optimization
     Jordan et al. 2024, Muon: an optimizer for hidden layers in neural networks
     Goto & van de Geijn 2008, Anatomy of high-performance matrix multiplication
   ───────────────────────────────────────────────────────────────────────────── */
E.scene('mind', E => {
  const HIDDEN = 3, WIDTH = 256, N = WIDTH / 4, TILE = E.q < 2 ? [64, 32] : [128, 64];                     // TILE: texels of the picture on one pane

  /* ── matrices as textures ───────────────────────────────────────────────── */
  // A matrix is stored in 4×4 blocks: texel (X, Y) of array layer k is row k of block (X, Y).
  // One fragment computes one block of a product with 64 multiply-adds per 8 fetches.
  E.glsl['mind-matrix'] = `
    // The rows of a block come back as the columns of a mat4: M[k] is row k, and M is the block transposed.
    mat4 block(sampler2DArray t, ivec2 p){
      return mat4(texelFetch(t, ivec3(p, 0), 0), texelFetch(t, ivec3(p, 1), 0),
                  texelFetch(t, ivec3(p, 2), 0), texelFetch(t, ivec3(p, 3), 0));
    }
    // A sum that was split into slices lying side by side.
    mat4 gather(sampler2DArray t, ivec2 p, int stride, int slices){
      mat4 s = mat4(0.0);
      for (int i = 0; i < 16; i++){ if (i >= slices) break; s += block(t, p + ivec2(i*stride, 0)); }
      return s;
    }
    layout(location=0) out vec4 r0; layout(location=1) out vec4 r1;
    layout(location=2) out vec4 r2; layout(location=3) out vec4 r3;
    void store(mat4 m){ r0 = m[0]; r1 = m[1]; r2 = m[2]; r3 = m[3]; }
  `;
  // The batch is a lattice of points over the picture, shifted a little every step.
  E.glsl['mind-batch'] = `
    uniform ivec2 uGrid; uniform vec2 uShift;
    vec2 pointUV(int b){ return (vec2(b % uGrid.x, b/uGrid.x) + uShift)/vec2(uGrid); }
  `;
  // Where to put four bilinear taps, and how to weight them, to get a cubic B-spline (Sigg & Hadwiger 2005).
  E.glsl['mind-spline'] = `
    void spline(vec2 uv, vec2 size, out vec2 p, out vec2 q, out vec2 a){
      vec2 x = uv*size - 0.5, f = fract(x), i = x - f, g = 1.0 - f, w0 = g*g*g/6.0, w1 = (4.0 + 3.0*f*f*f - 6.0*f*f)/6.0;
      a = w0 + w1; p = (i + w1/a - 0.5)/size; q = (i + f*f*f/6.0/(1.0 - a) + 1.5)/size;
    }
  `;
  // The three products that deep learning consists of. The sum runs over uTerms blocks, cut into slices of uRun
  // that lie side by side in the target: more fragments with shorter loops keep every core of the GPU busy.
  const product = (name, term) => E.shader(`mind.${name}`, `
    #include <mind-matrix>
    uniform sampler2DArray uA, uB; uniform ivec2 uAt, uFrom; uniform int uCols, uTerms, uRun;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy) - uAt; int i = p.y, j = p.x % uCols, k0 = p.x/uCols*uRun, k1 = min(k0 + uRun, uTerms);
      mat4 s = mat4(0.0);
      for (int n = 0; n < 1024; n++){ int k = k0 + n; if (k >= k1) break; s += ${term}; }
      store(s);
    }`);
  const P = {
    forward:  product('forward',  'transpose(block(uB, uFrom + ivec2(k, j)))*block(uA, ivec2(k, i))'),   // Z = A Wᵀ
    backward: product('backward', 'block(uB, uFrom + ivec2(j, k))*block(uA, ivec2(k, i))'),              // E = Δ W
    gradient: product('gradient', 'block(uA, ivec2(j, k))*transpose(block(uB, ivec2(i, k)))'),           // G = Δᵀ A
    input: E.shader('mind.input', `
      #include <mind-matrix>
      #include <mind-batch>
      uniform vec2 uHalf;
      vec4 row(int b){ return vec4((pointUV(b)*2.0 - 1.0)*uHalf, 1.0, 0.0); }
      void main(){ int b = int(gl_FragCoord.y)*4; store(mat4(row(b), row(b + 1), row(b + 2), row(b + 3))); }`),
    // [ sin gz | 1 | g cos gz ]: the activation, a neuron that always says one (so biases are ordinary weights), and the derivative for later.
    // Below, g is how strongly a neuron answers what reaches it.
    activate: E.shader('mind.activate', `
      #include <mind-matrix>
      uniform sampler2DArray uZ; uniform int uN, uSlices;
      void main(){
        ivec2 p = ivec2(gl_FragCoord.xy); vec4 one = vec4(1, 0, 0, 0);
        if (p.x == uN){ store(mat4(one, one, one, one)); return; }
        float g = 1.0;   // how strongly a neuron answers
        bool d = p.x > uN; mat4 z = g*gather(uZ, ivec2(d ? p.x - uN - 1 : p.x, p.y), uN, uSlices);
        if (d) store(g*mat4(cos(z[0]), cos(z[1]), cos(z[2]), cos(z[3])));
        else store(mat4(sin(z[0]), sin(z[1]), sin(z[2]), sin(z[3])));
      }`),
    // Gradient of the mean squared error with respect to the network's output.
    error: E.shader('mind.error', `
      #include <mind-matrix>
      #include <mind-batch>
      uniform sampler2DArray uZ; uniform sampler2D uTarget; uniform int uSlices; uniform float uScale;
      vec4 row(int b, vec4 y){ return vec4((y.rgb - textureLod(uTarget, pointUV(b), 0.0).rgb)*uScale, 0.0); }
      void main(){
        int r = int(gl_FragCoord.y), b = r*4; mat4 y = gather(uZ, ivec2(0, r), 1, uSlices);
        store(mat4(row(b, y[0]), row(b + 1, y[1]), row(b + 2, y[2]), row(b + 3, y[3])));
      }`),
    // Back through the sine: Δ = E ⊙ cos z.
    chain: E.shader('mind.chain', `
      #include <mind-matrix>
      uniform sampler2DArray uZ, uA; uniform int uN, uSlices;
      void main(){ ivec2 p = ivec2(gl_FragCoord.xy); store(matrixCompMult(gather(uZ, p, uN, uSlices), block(uA, p + ivec2(uN + 1, 0)))); }`),
    // The optimiser's whole state is one texture: [ weights | mean gradient | mean square | running average of the weights ].
    adam: E.shader('mind.adam', `
      #include <mind-matrix>
      uniform sampler2DArray uState, uGrad, uX; uniform int uN, uSlices; uniform float uT, uAverage, uReach; uniform vec4 uRate, uDecay;
      const float B1 = 0.9, B2 = 0.999, EPS = 1e-8;
      mat4 root(mat4 m){ return mat4(sqrt(m[0]), sqrt(m[1]), sqrt(m[2]), sqrt(m[3])); }
      void main(){
        ivec2 p = ivec2(gl_FragCoord.xy), b = ivec2(p.x % (uN + 1), p.y % uN), q = ivec2(b.x, p.y), next = ivec2(uN + 1, 0);
        int part = p.x/(uN + 1), l = p.y/uN, cols = l == 0 ? 1 : uN + 1, rows = l == ${HIDDEN} ? 1 : uN;
        if (b.x >= cols || b.y >= rows){ store(mat4(0.0)); return; }
        mat4 g = gather(uGrad, q, cols, uSlices);
        mat4 m = B1*block(uState, q + next) + (1.0 - B1)*g, v = B2*block(uState, q + 2*next) + (1.0 - B2)*matrixCompMult(g, g);
        if (part == 1){ store(m); return; }
        if (part == 2){ store(v); return; }
        mat4 w = block(uState, q)*(1.0 - uDecay[l]);
        if (uReach > 0.0 && l == 1 && b.x < uN) w -= uReach*block(uX, b);
        else w -= uRate[l]*(m/(1.0 - pow(B1, uT)))/(root(v/(1.0 - pow(B2, uT))) + EPS);
        if (part == 0){ store(w); return; }
        mat4 a = block(uState, q + 3*next); store(a + (w - a)*uAverage);
      }`),
    // Muon, for the weights between the first two hidden layers, W₂. A gradient points mostly in a few directions, and the fine detail of the picture is
    // not among them. So its momentum X is replaced by an orthogonal matrix that points the same way but goes equally far in all of them:
    // X ← Q X, with Q = 3.4445 − 4.7750 A + 2.0315 A² and A = X Xᵀ, moves every singular value of X towards one. X already looks one step
    // ahead (Nesterov): β(β m + (1 − β) g) + (1 − β) g.
    momentum: E.shader('mind.momentum', `
      #include <mind-matrix>
      uniform sampler2DArray uState, uGrad; uniform int uN, uSlices;
      const float B = 0.9;
      void main(){
        ivec2 p = ivec2(gl_FragCoord.xy) + ivec2(0, uN);
        store(B*B*block(uState, p + ivec2(uN + 1, 0)) + (1.0 - B*B)*gather(uGrad, p, uN + 1, uSlices));
      }`),
    // X starts with whatever length it has. It is brought to length one through Q: its Frobenius norm is the root of the trace of A.
    polish: E.shader('mind.polish', `
      #include <mind-matrix>
      uniform sampler2DArray uA, uZ; uniform int uN, uSlices; uniform bool uFirst;
      void main(){
        ivec2 p = ivec2(gl_FragCoord.xy); float t = 1.0;
        if (uFirst){ t = 1e-15; for (int k = 0; k < ${N}; k++){ mat4 a = block(uA, ivec2(k)); t += a[0][0] + a[1][1] + a[2][2] + a[3][3]; } }
        store((2.0315/(t*t)*gather(uZ, p, uN, uSlices) - 4.7750/t*block(uA, p) + mat4(p.x == p.y ? 3.4445 : 0.0))/sqrt(t));
      }`),
    gather: E.shader('mind.gather', `
      #include <mind-matrix>
      uniform sampler2DArray uZ; uniform int uN, uSlices;
      void main(){ store(gather(uZ, ivec2(gl_FragCoord.xy), uN, uSlices)); }`),
    // Brain damage: every fifth hidden neuron forgets what it listened to, and with it its share of the optimiser's memory.
    // Its outgoing weights stay, so it can be taught again.
    lesion: E.shader('mind.lesion', `
      #include <common>
      #include <mind-matrix>
      uniform sampler2DArray uState; uniform int uN, uSeed;
      void main(){
        ivec2 p = ivec2(gl_FragCoord.xy); mat4 m = block(uState, p);
        for (int k = 0; k < 4; k++) if (p.y < ${HIDDEN}*uN && hash1(uint(p.y*4 + k + uSeed*1024)) < 0.2) m[k] = vec4(0);
        store(m);
      }`),
    // What each neuron said about the last batch, spread over its pane; beside it how strongly it was told to change (|Δ|, about the
    // batch it was last taught), and the square of what it said. The lattice moves every step, so averaging over time also sharpens:
    // texels close to a point trust it more. The large shapes low on the walls of the second bay do not need that, and are smoother without.
    panes: E.shader('mind.panes', `
      #include <finite>
      uniform sampler2DArray uA, uD; uniform ivec2 uGrid; uniform vec2 uShift, uTaught; uniform float uBlend, uScale; uniform int uLayer; out vec4 o;
      const ivec2 TILE = ivec2(${TILE});
      float neuron(sampler2DArray t, vec2 i, int n){
        i = clamp(i, vec2(0), vec2(uGrid - 1)); int b = int(i.y)*uGrid.x + int(i.x);
        return texelFetch(t, ivec3(n >> 2, b >> 2, b & 3), 0)[n & 3];
      }
      void main(){
        ivec2 p = ivec2(gl_FragCoord.xy), t = p/TILE; int n = t.y*16 + t.x;
        vec2 x = (vec2(p % TILE) + 0.5)/vec2(TILE)*vec2(uGrid), y = x - uShift, i = floor(y), f = y - i, d = f - step(0.5, f), e = vec2(1, 0);
        float said = mix(mix(neuron(uA, i, n), neuron(uA, i + e.xy, n), f.x), mix(neuron(uA, i + e.yx, n), neuron(uA, i + e.xx, n), f.x), f.y);
        float told = abs(neuron(uD, floor(x - uTaught + 0.5), n))*uScale;
        float keen = uLayer == 1 ? clamp(float((t.y & 7) - 1)/3.0, 0.0, 1.0) : 1.0;
        o = vec4(said, told, said*said, 1)*(uBlend < 1.0 ? uBlend*mix(1.0, 0.15 + 0.85*exp(-10.0*dot(d, d)), keen) : 1.0);
        if (broken(o.rgb)) o = vec4(0);          // it would stay in the blend for good
      }`),
    // Over every pane: the rms of what it said and of its error signal, then the mean and the mean size of what it said.
    // Each pane is exposed for itself, as a camera would.
    gauge: E.shader('mind.gauge', `
      uniform sampler2D uPane; out vec4 o;
      void main(){
        ivec2 p = ivec2(gl_FragCoord.xy) % 16; vec4 s = vec4(0);
        for (int y = 0; y < 8; y++) for (int x = 0; x < 16; x++){
          vec3 v = texelFetch(uPane, p*ivec2(16, 8) + ivec2(x, y), ${Math.log2(TILE[0] / 16)}).rgb;
          s += vec4(v.z, v.y*v.y, v.x, mix(abs(v.x), sqrt(max(v.z, 0.0)), 0.85));
        }
        o = vec4(sqrt(max(s.xy, 0.0)/128.0), s.zw/128.0);
      }`),
    // The picture on show is corrected, never redrawn: ask the network about a lattice of points and see how far the picture is off
    // there. The smooth part of that error comes off everywhere at once, the rest only near the points. Shapes follow at once, detail fills in.
    residual: E.shader('mind.residual', `
      #include <mind-batch>
      uniform sampler2DArray uZ; uniform sampler2D uOld; uniform int uSlices; out vec4 o;
      void main(){
        ivec2 p = ivec2(gl_FragCoord.xy); int b = p.y*uGrid.x + p.x; vec3 y = vec3(0);
        for (int s = 0; s < 16; s++){ if (s >= uSlices) break; y += texelFetch(uZ, ivec3(s, b >> 2, b & 3), 0).rgb; }
        o = vec4(clamp(y, -0.25, 1.25) - textureLod(uOld, pointUV(b), 0.0).rgb, 1);
      }`),
    correct: E.shader('mind.correct', `
      #include <mind-batch>
      #include <mind-spline>
      uniform sampler2D uOld, uResidual; uniform float uGain; in vec2 uv; out vec4 o;
      vec3 r(float x, float y){ return textureLod(uResidual, vec2(x, y), 0.0).rgb; }
      void main(){
        vec2 x = uv*vec2(uGrid) - uShift + 0.5, d = fract(x) - 0.5, p, q, a; spline(x/vec2(uGrid), vec2(uGrid), p, q, a);
        vec3 broad = mix(mix(r(q.x, q.y), r(p.x, q.y), a.x), mix(r(q.x, p.y), r(p.x, p.y), a.x), a.y);
        vec3 exact = texelFetch(uResidual, clamp(ivec2(floor(x)), ivec2(0), uGrid - 1), 0).rgb;
        o = vec4(textureLod(uOld, uv, 0.0).rgb + uGain*mix(broad, exact, exp(-50.0*dot(d, d))), 1);
      }`),
    // Mean squared error of the picture on screen, one row per fragment.
    loss: E.shader('mind.loss', `
      uniform sampler2D uPicture, uTarget; uniform ivec2 uSize; out vec4 o;
      void main(){
        float s = 0.0;
        for (int x = 0; x < uSize.x; x++){
          vec2 p = (vec2(x, gl_FragCoord.y) + vec2(0.5, 0))/vec2(uSize);
          vec3 d = clamp(textureLod(uPicture, p, 0.0).rgb, 0.0, 1.0) - textureLod(uTarget, p, 0.0).rgb;
          s += dot(d, d);
        }
        o = vec4(s/float(uSize.x*3), 0, 0, 1);
      }`),
    // For every neuron of the next layer, its strongest four inputs: (index, weight) pairs, strongest first.
    strongest: E.shader('mind.strongest', `
      uniform sampler2DArray uState; uniform int uN; layout(location=0) out vec4 oIndex; layout(location=1) out vec4 oWeight;
      void main(){
        int n = int(gl_FragCoord.x), l = int(gl_FragCoord.y) + 1; vec4 index = vec4(0), best = vec4(0);
        for (int x = 0; x < ${N}; x++){
          vec4 w = texelFetch(uState, ivec3(x, l*uN + (n >> 2), n & 3), 0);
          for (int c = 0; c < 4; c++){
            float v = w[c], i = float(x*4 + c);
            for (int k = 0; k < 4; k++) if (abs(v) > abs(best[k])){ float tv = best[k], ti = index[k]; best[k] = v; index[k] = i; v = tv; i = ti; }
          }
        }
        oIndex = index; oWeight = best;
      }`),
  };

  /* ── the network ────────────────────────────────────────────────────────── */
  const PARAMETERS = 3 * WIDTH + (HIDDEN - 1) * (WIDTH + 1) * WIDTH + 3 * (WIDTH + 1);
  const matrix = (w, h) => {
    const m = E.layerTarget(E.tex({ w, h, layers: 4, fmt: 'rgba32f', filter: 'nearest' }), 0, 4);
    m.t = m.tex[0]; return m;
  };
  class Network {
    constructor(largest) {
      Object.assign(this, { batch: largest, half: [Math.sqrt(E.ASPECT), 1 / Math.sqrt(E.ASPECT)], slices: 4, gradSlices: 16, t: 0 });
      this.cols = [1, N + 1, N + 1, N + 1]; this.outs = [N, N, N, 1];                       // blocks per weight matrix, W₁ … W₄
      this.sums = 0;                                                                        // multiply-adds so far, without those that only fill up a block
      const { rows } = this;
      this.A = [matrix(1, rows), ...Array.from({ length: HIDDEN }, () => matrix(2 * N + 1, rows))];
      this.D = [null, ...Array.from({ length: HIDDEN }, () => matrix(N, rows)), matrix(1, rows)];
      this.Z = matrix(N * this.slices, rows);
      this.G = matrix((N + 1) * this.gradSlices, N * (HIDDEN + 1));
      this.S = [0, 1].map(() => matrix((N + 1) * 4, N * (HIDDEN + 1)));
      this.M = [1, 1, 1, this.slices].map(k => matrix(k * N, N));                            // work space for Muon: X, A, Q and a product in slices
    }
    get state() { return this.S[0]; }
    // The lattice of points to work on. A smaller one than the network was built for uses the first rows of its matrices.
    set batch(grid) { this.grid = grid; this.points = grid[0] * grid[1]; this.rows = this.points / 4; }
    // w[l][n][j]: weight from input j to neuron n; the last j is the bias.
    load(w) {
      const W = (N + 1) * 4, H = N * (HIDDEN + 1), d = new Float32Array(W * H * 16);
      w.forEach((m, l) => m.forEach((row, n) => row.forEach((x, j) => {
        for (const part of [0, 3]) d[((n & 3) * H * W + (l * N + (n >> 2)) * W + part * (N + 1) + (j >> 2)) * 4 + (j & 3)] = x;
      })));
      this.state.t.upload(d); this.t = 0;
    }
    // part 0 runs the network with its weights, part 3 with their running average.
    forward(shift, part = 0) {
      const { A, Z, state, grid, rows } = this;
      this.shift = shift; this.sums += this.points * PARAMETERS;
      E.pass(P.input, { uGrid: grid, uShift: shift, uHalf: this.half }, A[0], { viewport: [0, 0, 1, rows] });
      for (let l = 0; l <= HIDDEN; l++) {
        const uTerms = this.cols[l], uCols = this.outs[l], slices = l ? this.slices : 1;
        const size = { uAt: [0, 0], uFrom: [part * (N + 1), l * N], uCols, uTerms, uRun: Math.ceil(uTerms / slices) };
        E.pass(P.forward, { uA: A[l], uB: state, ...size }, Z, { viewport: [0, 0, uCols * slices, rows] });
        if (l < HIDDEN) E.pass(P.activate, { uZ: Z, uN: N, uSlices: slices }, A[l + 1], { viewport: [0, 0, 2 * N + 1, rows] });
      }
    }
    backward(target) {
      const { A, D, G, Z, state, rows, gradSlices } = this, uRun = rows / gradSlices;
      this.taught = this.shift; this.sums += this.points * (PARAMETERS + (HIDDEN - 1) * WIDTH ** 2 + 3 * WIDTH);
      const error = { uZ: Z, uTarget: target, uGrid: this.grid, uShift: this.shift, uSlices: this.slices, uScale: 2 / (3 * this.points) };
      E.pass(P.error, error, D[HIDDEN + 1], { viewport: [0, 0, 1, rows] });
      for (let l = HIDDEN; l > 0; l--) {
        const uTerms = this.outs[l], slices = uTerms > 1 ? this.slices : 1;
        const size = { uAt: [0, 0], uFrom: [0, l * N], uCols: N, uTerms, uRun: Math.ceil(uTerms / slices) };
        E.pass(P.backward, { uA: D[l + 1], uB: state, ...size }, Z, { viewport: [0, 0, N * slices, rows] });
        E.pass(P.chain, { uZ: Z, uA: A[l], uN: N, uSlices: slices }, D[l], { viewport: [0, 0, N, rows] });
      }
      this.cols.forEach((uCols, l) => {
        const viewport = [0, l * N, uCols * gradSlices, this.outs[l]];
        E.pass(P.gradient, { uA: A[l], uB: D[l + 1], uAt: [0, l * N], uCols, uTerms: rows, uRun }, G, { viewport });
      });
    }
    // One step of Adam, with a learning rate and a weight decay for each layer. With a reach, W₂ goes in orthogonal directions instead, that
    // far a step (rms of the change of a weight). W₃ would gain half a decibel from that too, but then its glass turns to speckle.
    update(uRate, uDecay = [0, 0, 0, 0], reach = 0) {
      const u = { uState: this.state, uGrad: this.G, uN: N, uSlices: this.gradSlices };
      if (reach) this.orthogonalise(u);
      E.pass(P.adam, { ...u, uX: this.M[0], uT: ++this.t, uRate, uDecay, uReach: reach * Math.sqrt(WIDTH), uAverage: 0.05 }, this.S[1]);
      this.S.reverse();
    }
    orthogonalise(u) {
      const { M: [X, A, Q, sum], slices } = this, slim = { uZ: sum, uN: N, uSlices: slices };
      const size = { uAt: [0, 0], uFrom: [0, 0], uCols: N, uTerms: N, uRun: N / slices };
      E.pass(P.momentum, u, X); this.sums += 5 * 3 * WIDTH ** 3;
      for (let i = 0; i < 5; i++) {
        E.pass(P.forward, { ...size, uA: X, uB: X }, sum); E.pass(P.gather, slim, A);
        E.pass(P.forward, { ...size, uA: A, uB: A }, sum); E.pass(P.polish, { ...slim, uA: A, uFirst: i ? 0 : 1 }, Q);
        E.pass(P.backward, { ...size, uA: Q, uB: X }, sum); E.pass(P.gather, slim, X);
      }
    }
    lesion(uSeed) { E.pass(P.lesion, { uState: this.state, uN: N, uSeed }, this.S[1]); this.S.reverse(); }
    free() { for (const m of [...this.A, ...this.D, ...this.S, ...this.M, this.Z, this.G]) if (m) { m.free(); m.t.free(); } }
  }

  // The first layer is a Fourier basis in order: eight frequencies up the wall, sixteen directions along it, sines on the left
  // and cosines on the right. A hidden neuron starts out listening to one band of scales and one direction, faintly: with
  // small weights the network has to grow features of its own instead of leaning on random ones (Chizat et al. 2019).
  const START = {
    waves: [2.2, 3.3, 5.7, 10.4, 19.7, 38.5, 77.6, 360],     // the first layer's frequencies from the water up, in radians; the last is as fine as the galaxies
    band: 0.6, turn: 0.8,                                    // how narrow a band a hidden neuron hears, in rows, and how strictly one direction
    gain2: 1.2, gain3: 0.12, out: 0.03, bias: 0.4,           // size of the other weights
  };
  // Or all of it by lot, waves and weights, which costs the picture nothing and the panes their order.
  const start = (seed, lot) => {
    const { waves, gain2, gain3, band, turn, out, bias } = START, r = rng(seed), row = n => (n >> 4) & 7, angle = n => (n & 15) / 16 * Math.PI;
    const first = Array.from({ length: WIDTH }, (_, n) => {
      if (lot) { const f = waves[0] * (waves.at(-1) / waves[0]) ** r(), a = TAU * r(); return [f * Math.cos(a), f * Math.sin(a), TAU * r()]; }
      const f = waves[row(n)], a = angle(n) + 0.1;
      return [f * Math.cos(a), f * Math.sin(a), n < WIDTH / 2 ? 0 : Math.PI / 2];
    });
    const hidden = gain => Array.from({ length: WIDTH }, (_, n) => {
      const pick = r() * 7 * 0.35 + row(n) * 0.65, dir = r() * Math.PI, keen = turn * r() ** 2 * 4;
      const w = Array.from({ length: WIDTH }, (_, j) =>
        r.normal() * (lot ? 1 : Math.exp(-((row(j) - pick) ** 2) / (2 * band * band) + keen * (Math.cos(2 * (angle(j) - dir)) - 1))));
      const k = gain * Math.SQRT2 / Math.hypot(...w);
      return [...w.map(x => x * k), r.range(-bias, bias)];
    });
    const grey = Array.from({ length: WIDTH }, () => r.range(-out, out));
    return [first, hidden(gain2), hidden(gain3), [0.20, 0.14, 0.28].map(bias => [...grey.map(x => x * 0.75 + r.range(-out, out) * 0.4), bias])];
  };

  /* ── what it learns ─────────────────────────────────────────────────────── */
  // Stand-in for the first act's picture when that act is not loaded: walls between cells, an old sketch of the cosmic web (Icke & van de Weygaert 1987).
  const standIn = E.shader('mind.stand-in', `
    #include <noise>
    in vec2 uv; out vec4 o;
    void main(){
      vec3 p = vec3(uv*vec2(8.8, 4.0), 0.5); p.xy += 0.7*vec2(vnoise(p.xy), vnoise(p.xy + 9.0));
      // The corners, where knots form, are farthest from the centres of the cells.
      vec2 d = worley(p); float wall = exp(-9.0*(d.y - d.x)), knot = wall*wall*smoothstep(0.5, 0.95, d.x);
      o = vec4(vec3(0.03, 0.01, 0.05) + wall*vec3(0.50, 0.12, 0.52) + knot*vec3(0.75, 0.60, 0.20), 1);
    }`);
  // The network learns a picture as it is shown, not as light: equal errors in these values look equally bad, and PSNR is defined on them.
  const encode = E.shader('mind.encode', `
    #include <color>
    in vec2 uv; uniform sampler2D uImage; out vec4 o;
    void main(){ o = vec4(toSRGB(saturate(textureLod(uImage, uv, 0.0).rgb)), 1); }`);
  // A Julia set that never keeps still, lit by the distance to it (Douady & Hubbard 1982, Hart et al. 1989).
  const julia = E.shader('mind.julia', `
    in vec2 uv; uniform float uTime; out vec4 o;
    void main(){
      vec2 c = vec2(-0.17 + 0.13*sin(uTime*0.13), 0.91 + 0.045*cos(uTime*0.09)), dz = vec2(1, 0);
      vec2 z = mat2(0.9, -0.436, 0.436, 0.9)*((uv - 0.5)*vec2(3.1, 1.41)); float r = 0.0;
      for (int i = 0; i < 160; i++){
        dz = 2.0*vec2(z.x*dz.x - z.y*dz.y, z.x*dz.y + z.y*dz.x); z = vec2(z.x*z.x - z.y*z.y, 2.0*z.x*z.y) + c;
        r = dot(z, z); if (r > 1e4) break;
      }
      float d = r > 4.0 ? 0.5*sqrt(r)*log(r)/length(dz) : 0.0;
      o = vec4(vec3(0.01, 0.03, 0.08) + vec3(0.0, 0.24, 0.38)*exp(-9.0*d) + vec3(0.08, 0.26, 0.12)*exp(-34.0*d) + vec3(0.90, 0.38, 0.06)*exp(-90.0*d), 1);
    }`);
  // “hello, world” in sticks and bows, the way a child writes. There is no font in it, so the lesson is the same on every machine.
  const lettering = E.shader('mind.lettering', `
    #include <common>
    in vec2 uv; out vec4 o;
    const float R = 0.38, TALL = 1.5;                                                  // radius of a bow and height of an l, where an x is 1 high
    float stick(vec2 p, vec2 a, vec2 b){ vec2 d = b - a; return length(p - a - d*saturate(dot(p - a, d)/dot(d, d))); }
    float stem(vec2 p, float tall){ return length(vec2(p.x, p.y - clamp(p.y, 0.0, tall))); }
    float loop(vec2 p){ return abs(stick(p, vec2(R, R), vec2(R, 1.0 - R)) - R); }
    float arch(vec2 p){ return length(vec2(length(vec2(p.x - R, max(p.y - 1.0 + R, 0.0))) - R, min(p.y, 0.0))); }
    // The part of a circle about c that is within wide of the direction mid, both in right angles.
    float bow(vec2 p, vec2 c, float mid, float wide){
      p = (p - c)*rot(mid*PI*0.5); p.y = abs(p.y); vec2 end = vec2(cos(wide*PI*0.5), sin(wide*PI*0.5));
      return end.y*p.x > end.x*p.y ? abs(length(p) - R) : length(p - end*R);
    }
    float letters(vec2 p){
      #define AT(x) (p - vec2(x, 0))
      float h = min(stem(AT(0), TALL), arch(AT(0)));
      vec2 q = AT(1.12); float bar = min(stick(q, vec2(0, 0.5), vec2(2.0*R, 0.5)), stick(q, vec2(2.0*R, 0.5), vec2(2.0*R, 1.0 - R)));
      float e = min(min(bar, stick(q, vec2(0, R), vec2(0, 1.0 - R))), min(bow(q, vec2(R, 1.0 - R), 1.0, 1.0), bow(q, vec2(R), 2.78, 0.78)));
      float llo = min(min(stem(AT(2.26), TALL), stem(AT(2.70), TALL)), loop(AT(3.06))), comma = stick(AT(4.12), vec2(0.04, 0), vec2(-0.08, -0.32));
      q = AT(4.90); q.x = abs(q.x - 0.58); float w = min(stick(q, vec2(0.58, 1), vec2(0.29, 0)), stick(q, vec2(0.29, 0), vec2(0, 0.9)));
      float wor = min(w, min(loop(AT(6.32)), min(stem(AT(7.46), 1.0), bow(AT(7.46), vec2(R, 1.0 - R), 1.3, 0.7))));
      float ld = min(stem(AT(8.34), TALL), min(loop(AT(8.70)), stem(AT(8.70 + 2.0*R), TALL)));
      return min(min(min(h, e), min(llo, comma)), min(wor, ld));
    }
    void main(){
      float d = letters((uv - 0.5)*vec2(${E.ASPECT}, 1.0)*4.75 + vec2(4.73, 0.62));
      o = vec4(min(vec3(0.03, 0.01, 0.06) + vec3(0.26, 0.05, 0.24)*exp(-2.2*d) + vec3(0.94, 0.88, 0.78)*smoothstep(0.14, 0.10, d), 1.0), 1);
    }`);
  const SIZE = [1408, 640];                                    // texels of the universe it learns; the other pictures have no detail that needs so many
  // What the network can be asked to learn. paint() draws into a target; one that is alive is painted again every frame.
  const PICTURES = [
    { name: 'the web', paint(to) {
      const light = E.byId.web?.snapshot?.(to.w, to.h);
      if (!light) return E.pass(standIn, {}, to);
      E.pass(encode, { uImage: light }, to); light.free();
    } },
    { name: 'a fractal', alive: true, paint(to, uTime) { E.pass(julia, { uTime }, to); } },
    { name: '“hello, world”', paint(to) { E.pass(lettering, {}, to); } },
  ];

  /* ── the installation ───────────────────────────────────────────────────── */
  // 768 panes of glass standing in black water: a nave of three bays, one per hidden layer. Neuron n is on the left wall if n < 128,
  // in row (n >> 4) & 7 counted from the water and column n & 15 counted from the entrance. A column is a rib of eight panes hinged
  // to one another, so the whole building can lie flat. The picture is the great window at the end.
  const WINDOW = { size: [15.4, 7], y: 4 }, FOV = 40, GAP = 6;                                       // metres, degrees; GAP is the darkness between two bays
  const BEND = Array.from({ length: 8 }, (_, i) => 1.6 - 0.03 * Math.max(i - 2, 0) ** 2);      // angle of each pane of a rib: upright, then springing inwards
  const layerZ = (l, gap) => -l * (32 + gap), windowZ = gap => layerZ(HIDDEN - 1, gap) - 32.4;
  E.glsl['mind-nave'] = `
    #include <common>
    #include <camera>
    uniform mat4 uVP; uniform vec2 uRes; uniform vec3 uLens;                           // focus distance, aperture in pixels, focal length in pixels
    uniform float uTime, uGap, uMirror, uLamps; uniform vec2 uFold;                    // uFold: (1 to hold the ribs at a given angle, that angle 0..1)
    uniform vec4 uWave;                                                                // where the forward and backward passes are, and how bright
    uniform vec3 uWinAt; uniform vec2 uWinSize; uniform sampler2D uLight;
    const float HALF = 8.0, BEND[8] = float[8](${BEND.map(x => x.toFixed(4))}); const vec2 PITCH = vec2(2.0, 1.0), PANE = vec2(1.91, 0.945);
    const vec2 QUAD[6] = vec2[6](vec2(-1, -1), vec2(1, -1), vec2(1, 1), vec2(-1, -1), vec2(1, 1), vec2(-1, 1));
    float ease(float x){ x = saturate(x); return x*x*x*(x*(x*6.0 - 15.0) + 10.0); }
    float layerZ(int l){ return -float(l)*(32.0 + uGap); }
    float risen(float z){ return mix((uTime - 1.9 - max(-z - 8.0, 0.0)*0.018)/2.6, uFold.y, uFold.x); }
    // The light that comes through the wall beside p. Between two bays there is darkness.
    vec3 glow(vec3 p){
      float pitch = 32.0 + uGap, x = -p.z/pitch, bay = floor(x), col = (x - bay)*pitch/PITCH.x;
      vec2 q = vec2(clamp(col, 0.25, 15.75)/16.0, (bay*16.0 + (p.x < 0.0 ? 0.0 : 8.0) + clamp(abs(p.y), 0.5, 7.5))/${HIDDEN * 16}.0);
      if (bay < 0.0 || bay > ${HIDDEN - 1}.0) return vec3(0);
      return textureLod(uLight, q, 0.0).rgb*smoothstep(0.0, 1.5, col)*smoothstep(17.0, 15.0, col)*ease(risen(p.z));
    }
    // A point on a rib at height r, counted in panes, and the direction of the rib there. side is −1 or 1.
    void rib(float side, float r, float p, out vec2 at, out vec2 dir){
      vec2 q = vec2(0), d = vec2(1, 0);
      for (int i = 0; i < 8; i++){
        float a = BEND[i]*ease(p*1.35 - 0.35*float(i)/7.0); d = vec2(cos(a), sin(a)); q += d*clamp(r - float(i), 0.0, 1.0);
        if (r <= float(i + 1)) break;
      }
      at = vec2(side*(HALF - q.x), q.y + 0.12); dir = vec2(-side*d.x, d.y);
    }
    float blurPx(float depth){ return min(uLens.y*abs(1.0 - uLens.x/max(depth, 0.1)), 40.0); }
    float fresnel(float c){ return 0.04 + 0.96*pow(1.0 - saturate(c), 5.0); }
    // How far through the network the glass beside z is: 0, 1, 2 are the hidden layers, 3 is the picture. And what arrives there: (forward, backward)
    float stage(float z){ float x = -z/(32.0 + uGap), bay = floor(x); return bay + 0.35*min((x - bay)*(32.0 + uGap)/32.0, 1.0); }
    vec2 arrival(float x){
      float f = uWave.x - x, b = x - uWave.y;
      return vec2(f > 0.0 ? exp(-f*2.2)*saturate(f*9.0) : 0.0, b > 0.0 ? exp(-b*1.7)*saturate(b*9.0) : 0.0)*uWave.zw;
    }
  `;
  E.glsl['mind-ribbon'] = `
    #include <mind-nave>
    out vec3 vTint; out vec2 vAcross;
    // One end of a piece of a line of light, at least a pixel wide and softened by the lens. Returns the brightness left after widening it.
    float ribbon(vec3 a, vec3 b, float radius){
      vec4 c = uVP*vec4(mix(a, b, 0.5), 1), c0 = uVP*vec4(a, 1), c1 = uVP*vec4(b, 1);
      vec2 t = (c1.xy/max(c1.w, 0.1) - c0.xy/max(c0.w, 0.1))*uRes; t = length(t) > 1e-5 ? normalize(t) : vec2(1, 0);
      float width = radius*uLens.z/max(c.w, 0.1), wide = sqrt(width*width + 0.9 + sq(blurPx(c.w))), side = float(gl_VertexID & 1)*2.0 - 1.0;
      vAcross = vec2(side*(wide + 1.0), wide);
      gl_Position = c; gl_Position.xy += vec2(-t.y, t.x)*side*(wide + 1.0)/uRes*2.0*c.w; if (c.w < 0.3) gl_Position = vec4(0, 0, 2, 1);
      return min(width/wide*1.6, 1.0);
    }
  `;
  const RIBBON = 'in vec3 vTint; in vec2 vAcross; out vec4 o; void main(){ float x = vAcross.x/vAcross.y; o = vec4(vTint*exp(-1.6*x*x), 0); }';
  E.glsl['mind-glass'] = `
    #include <common>
    // How bright a pane is, 0..1 with the sign kept, where its neuron said x. gauge: see above. A sine of large argument is shown by its
    // phase, so that a pane goes on brightening to the very middle of a wave; the last layer hardly saturates, so it is exposed for its
    // own contrast and has a shoulder like film.
    float tone(float x, vec4 gauge, int l){
      float rms = max(gauge.x, 0.02), v = abs(x)/rms, m = gauge.w/rms, s = (v - m)/max(sqrt(max(1.0 - m*m, 0.0)), 0.12);
      float a = l < 2 ? asin(min(abs(x)/min(1.9*rms, 1.0), 1.0))*2.0/PI
                      : (s < 1.0 ? max(0.36 + 0.24*s, 0.0) : 1.0 - 0.40*exp(-0.60*(s - 1.0)))*smoothstep(0.0, 0.3, v);
      return x < 0.0 ? -a : a;
    }
    // Coloured glass. Where the neuron is negative it is blue, where it is positive amber, and where it changes sign there is lead.
    // Thin colour darkens through ruby and indigo, as real glass does, rather than through brown. h: no two panes are of the same melt.
    vec3 glass(float v, int l, vec3 h){
      float a = min(abs(v), 1.0); vec3 deep, mid, full;
      if (l < 2 && v > 0.0){
        deep = vec3(0.26, 0.004, 0.016); mid = mix(vec3(0.78, 0.035, 0.012), vec3(0.80, 0.15, 0.012), h.z);
        full = mix(vec3(1.1, 0.20, 0.02), vec3(1.2, 0.58, 0.10), h.y*h.y);
      } else if (l < 2){
        deep = vec3(0.020, 0.012, 0.30); mid = vec3(0.012, 0.050, 0.72);
        full = mix(vec3(0.015, 0.14, 1.1), vec3(0.03, 0.55, 0.85), h.x*h.x*h.x);
      } else if (v > 0.0){
        deep = vec3(0.13, 0.003, 0.030); mid = mix(vec3(0.72, 0.045, 0.06), vec3(0.62, 0.035, 0.30), h.z);
        full = mix(vec3(1.5, 0.72, 0.20), vec3(1.5, 0.55, 0.48), h.z);
      } else {
        deep = vec3(0.030, 0.006, 0.14); mid = vec3(0.085, 0.035, 0.62);
        full = mix(vec3(0.42, 0.30, 1.5), vec3(0.12, 0.55, 1.5), h.x);
      }
      vec3 c = a < 0.3 ? deep*smoothstep(0.02, 0.3, a) : a < 0.6 ? mix(deep, mid, smoothstep(0.3, 0.6, a)) : mix(mid, full, smoothstep(0.6, 0.95, a));
      return c*(0.8 + 1.1*a*a*a*a);
    }
    // Colour is far from linear in the value, so a filtered value has the wrong colour. The filtered square tells how much was lost: take the colour on
    // either side (after LEAN mapping, Olano & Baker 2010). said: (value, error signal, square of the value).
    vec3 stained(vec3 said, vec4 gauge, int l, vec3 h){
      float lost = sqrt(max(said.z - said.x*said.x, 0.0));
      return 0.5*(glass(tone(said.x + lost, gauge, l), l, h) + glass(tone(said.x - lost, gauge, l), l, h));
    }
    // The first layer is clear glass with plain waves in it: a line of light along every crest of sin(phase). foot is the size of a pixel
    // in phase, and split what comes off waves that are too fine to see.
    vec3 wave(float phase, float foot, vec3 split){
      float d = abs(fract(phase/TAU + 0.25) - 0.5)*2.0, w = sqrt(0.0036 + sq(foot*0.35));
      vec3 lines = vec3(0.002, 0.005, 0.018) + vec3(0.010, 0.07, 0.34)*exp(-5.0*d) + vec3(2.6, 3.1, 4.0)*exp(-sq(d/w))*0.06/w;
      return mix(lines, vec3(0.010, 0.030, 0.095) + split, smoothstep(0.25, 0.75, w));
    }
    // Such a pane is a diffraction grating and splits the light of a cold lamp into colours (Stam 1999, Diffraction shaders). k: the waves
    // in radians per metre; turn: direction to the lamp plus direction to the eye. The scale makes the finest waves the grooves of a compact disc.
    vec3 grating(vec3 k, vec3 normal, vec3 turn){
      float path = 144000.0*TAU*abs(dot(k, turn))/dot(k, k), along = dot(normalize(cross(k, normal)), turn);            // path in nanometres
      vec3 c = vec3(0);
      for (int m = 1; m <= 4; m++){ vec3 x = (path/float(m) - vec3(640, 550, 440))/vec3(120, 100, 85); c += exp(-x*x)/float(m*m); }
      return c*exp(-sq(along/0.3))*vec3(0.32, 0.33, 0.66);
    }
  `;
  // Light that has come through the great window and is passing through point p. The lamp stands high behind it, so the picture falls on the water.
  E.glsl['mind-daylight'] = `
    uniform sampler2D uPicture;
    vec3 shine(vec2 q, float lod){ vec3 c = max(textureLod(uPicture, q, lod).rgb, 0.0); return c*c; }   // the picture as light
    vec3 daylight(vec3 p, float lod){
      vec3 lamp = uWinAt + vec3(0, 13, -20), d = p - lamp; float k = (uWinAt.z - lamp.z)/max(d.z, 0.1);
      vec2 q = (lamp.xy + d.xy*k - uWinAt.xy)/uWinSize, e = smoothstep(0.5, 0.42, abs(q));
      return p.z < uWinAt.z ? vec3(0) : shine(q + 0.5, lod)*e.x*e.y*k*k;
    }
  `;
  // The inverse of what post does to a colour, Stephen Hill's film curve solved for the light: what to draw so that the viewer sees these display values.
  E.glsl['mind-untone'] = `
    #include <color>
    vec3 untone(vec3 c){
      vec3 y = max(inverse(mat3(1.60475,-0.10208,-0.00327, -0.53108,1.10813,-0.07276, -0.07367,-0.00605,1.07602))*min(toLinear(max(c, 0.0)), 0.985), 0.0);
      vec3 a = 1.0 - 0.983729*y, b = 0.0245786 - 0.4329510*y, d = -0.000090537 - 0.238081*y;
      vec3 x = (-b + sqrt(max(b*b - 4.0*a*d, 0.0)))/(2.0*a);
      return max(inverse(mat3(0.59719,0.07600,0.02840, 0.35458,0.90834,0.13383, 0.04823,0.01566,0.83777))*x, 0.0)/0.95;
    }
  `;
  const R = {
    // The light that falls through the walls, one texel per square metre. Rows from the water up, first the left wall of a bay and then the right one, whose
    // panes are seen from the other side. The first layer is clear glass, and all alike in this.
    light: E.shader('mind.light', `
      #include <mind-glass>
      uniform sampler2D uPane, uGauge; uniform int uLayer; out vec4 o;
      void main(){
        ivec2 p = ivec2(gl_FragCoord.xy); int row = p.y & 15, col = p.x >> 1, part = row < 8 ? p.x & 1 : 1 - (p.x & 1); vec3 c = vec3(0.025, 0.055, 0.13);
        if (uLayer > 0){
          vec4 gauge = texelFetch(uGauge, ivec2(col, p.y), 0); vec3 h = hash3(uint(uLayer*256 + row*16 + col)); c = vec3(0);
          for (int i = 0; i < 64; i++){
            ivec2 at = ivec2(col*16 + part*8 + (i & 7), row*8 + (i >> 3));
            c += stained(texelFetch(uPane, at, ${Math.log2(TILE[0] / 16)}).rgb, gauge, uLayer, h)/64.0;
          }
        }
        o = vec4(c, 1);
      }`),
    pane: E.program('mind.pane', `
      #include <mind-nave>
      layout(location=0) in float aPane; uniform sampler2D uGauge; uniform sampler2DArray uState; uniform vec2 uHalf;
      out vec2 vUV; out vec3 vPos;
      flat out vec3 vU, vV, vWave; flat out ivec2 vWho; flat out float vBlur, vOpen, vLit; flat out vec2 vGlow; flat out vec4 vGauge;
      void main(){
        int k = int(aPane + 0.5), l = k >> 8, n = k & 255, col = n & 15; vWho = ivec2(l, n);
        float side = n < 128 ? -1.0 : 1.0, z = layerZ(l) - (float(col) + 0.5)*PITCH.x; vec2 at, dir; rib(side, float((n >> 4) & 7) + 0.5, risen(z), at, dir);
        vec3 c = vec3(at, z); vU = vec3(0, 0, side); vV = vec3(dir, 0); if (uMirror > 0.0){ c.y = -c.y; vV.y = -vV.y; }
        // The quad is larger than the pane by as much as the lens blurs it.
        vec4 h = uVP*vec4(c, 1), hu = uVP*vec4(c + vU*PANE.x*0.5, 1), hv = uVP*vec4(c + vV*PANE.y*0.5, 1); vec2 s = h.xy/max(h.w, 0.1);
        vec2 px = vec2(length((hu.xy/max(hu.w, 0.1) - s)*uRes), length((hv.xy/max(hv.w, 0.1) - s)*uRes))*0.5; vBlur = blurPx(h.w);
        vec2 q = QUAD[gl_VertexID]*(1.05 + min(1.4*(vBlur + 1.5)/max(px, 0.5), 4.0));
        vUV = q*0.5 + 0.5; vPos = c + vU*q.x*PANE.x*0.5 + vV*q.y*PANE.y*0.5; gl_Position = uVP*vec4(vPos, 1);
        vGlow = arrival(stage(z)); vOpen = mix(ease((uTime - 0.1 - max(-z - 8.0, 0.0)*0.012)/2.0 + 0.25), 1.0, uFold.x);
        vLit = l == 0 ? 1.0 : mix(0.04 + 0.96*smoothstep(0.0, 0.8, ease(risen(z))), 1.0, uFold.x);        // glass lying on black water has no light behind it
        vGauge = texelFetch(uGauge, ivec2(n & 15, l*16 + (n >> 4)), 0);
        // The weights of a neuron in the first layer, as they apply to uv.
        vWave = texelFetch(uState, ivec3(0, n >> 2, n & 3), 0).xyz; vWave.xy *= 2.0*uHalf; vWave.z -= 0.5*(vWave.x + vWave.y);
      }`, `
      #include <mind-nave>
      #include <mind-glass>
      #include <mind-daylight>
      #include <mind-spline>
      #include <noise>
      in vec2 vUV; in vec3 vPos; out vec4 o;
      flat in vec3 vU, vV, vWave; flat in ivec2 vWho; flat in float vBlur, vOpen, vLit; flat in vec2 vGlow; flat in vec4 vGauge;
      uniform sampler2D uPane0, uPane1, uPane2;
      const vec2 TILE = vec2(${TILE}), ATLAS = TILE*16.0;
      vec3 look(int l, vec2 uv, vec2 dx, vec2 dy){
        return (l == 0 ? textureGrad(uPane0, uv, dx, dy) : l == 1 ? textureGrad(uPane1, uv, dx, dy) : textureGrad(uPane2, uv, dx, dy)).rgb;
      }
      // Where to read pane n, at uv, so that nothing leaks in from the panes next door. wide: texels under one pixel.
      vec2 place(int n, vec2 uv, vec2 wide){ vec2 m = min((wide + 1.5)/TILE, 0.45); return (vec2(n & 15, n >> 4) + clamp(uv, m, 1.0 - m))/16.0; }
      // A neuron is a smooth function and should look like one up close.
      vec3 lookNear(int l, vec2 uv){
        vec2 p, q, a, z = vec2(0); spline(uv, ATLAS, p, q, a);
        return mix(mix(look(l, q, z, z), look(l, vec2(p.x, q.y), z, z), a.x), mix(look(l, vec2(q.x, p.y), z, z), look(l, p, z, z), a.x), a.y);
      }
      // What a reflected ray sees: the window at the end, the threads overhead, or the glow of the opposite wall.
      vec3 surroundings(vec3 p, vec3 r){
        float wall = (7.6 - sign(r.x)*p.x)/max(abs(r.x), 1e-3), end = (uWinAt.z - p.z)/min(r.z, -1e-3); vec3 q = p + r*min(wall, 200.0), c = vec3(0);
        if (r.z < 0.0 && end < wall){
          vec2 w = (p.xy + r.xy*end - uWinAt.xy)/uWinSize, e = smoothstep(0.62, 0.42, abs(w));
          c = shine(saturate(w + 0.5), 5.0)*e.x*e.y*vec3(1.2, 0.6, 1.0);
        }
        vec2 g = arrival(-(p.z + r.z*(9.0 - abs(p.y))/max(abs(r.y), 0.05))/(32.0 + uGap) - 0.4);
        return c + mix(glow(q), vec3(0.02, 0.03, 0.05) + g.x*vec3(0.25, 0.45, 0.7) + g.y*vec3(0.7, 0.25, 0.06), smoothstep(6.5, 11.0, abs(q.y)));
      }
      // The breath that passes over the points, here as in the act before.
      float breath(vec2 p, float t){ return 1.0 + 0.30*sin(0.55*p.x + 0.35*p.y - 2.4*t) + 0.20*sin(0.9*p.y - 0.4*p.x - 1.7*t); }
      float box(vec2 a, vec2 b, vec2 soft){ vec2 e = saturate((vUV - a)/soft + 0.5)*saturate((b - vUV)/soft + 0.5); return e.x*e.y; }
      void main(){
        int l = vWho.x, n = vWho.y; vec3 h = hash3(uint(n + l*256)), ray = vPos - uEye, normal = cross(vU, vV)*(uMirror > 0.0 ? -1.0 : 1.0);
        float dist = length(ray), r = max(vBlur, 0.7); ray /= dist; float face = dot(ray, normal);
        vec2 dx = dFdx(vUV), dy = dFdy(vUV), px = max(vec2(length(vec2(dx.x, dy.x)), length(vec2(dx.y, dy.y))), 1e-5);
        // The pane is a slab: beside its face we see one lit edge, wider the more obliquely we look.
        vec2 lean = 0.05*vec2(dot(ray, vU), dot(ray, vV))/max(abs(face), 0.08)/PANE*(face < 0.0 ? 1.0 : -1.0), soft = px*r*2.0;
        float front = box(vec2(0), vec2(1), soft), slab = box(-max(lean, 0.0), 1.0 - min(lean, 0.0), soft); if (slab <= 0.002) discard;

        // What the neuron says here.
        float k = max(1.0, r*1.3)/16.0, lod = log2(max(length(dx*ATLAS), length(dy*ATLAS))*k), near = smoothstep(0.5, -0.5, lod), v; vec3 c;
        vec2 wide = (abs(dx) + abs(dy))*k*ATLAS, q = place(n, vUV, wide);
        vec3 said = lod < 0.5 ? lookNear(l, q) : look(l, q, dx*k, dy*k);
        if (l == 0){
          float phase = dot(vWave.xy, vUV) + vWave.z; vec2 w = vWave.xy/PANE; v = sin(phase);
          c = wave(phase, length(vec2(dot(vWave.xy, dx), dot(vWave.xy, dy)))*r, grating(w.x*vU + w.y*vV, normal, normalize(vec3(-0.35, 0.75, -0.55)) - ray));
        } else { v = tone(said.x, vGauge, l); c = stained(said, vGauge, l, h); }

        // Blown glass is never even, and neither is the light behind it: clouds pass outside.
        vec2 g = (vUV + h.xy*9.0)*vec2(1.4, 4.0); g += 0.9*vnoise(g*vec2(1.3, 0.5)); float seeds = vnoise(g)*0.7 + vnoise(g*vec2(1.7, 2.3) + 5.0)*0.3;
        float clouds = smoothstep(0.25, 0.75, vnoise(vec3(vPos.z*0.13 + uTime*0.10, abs(vPos.y)*0.22, uTime*0.05 + sign(vPos.x)*9.0)));
        c *= mix(1.0, 0.6 + 0.8*seeds, saturate(1.8 - lod*0.5))*(0.45 + 1.1*clouds)*vLit;

        // Relief: each piece of glass is slightly domed, so reflections break at the lead.
        float a = abs(v), det = dx.x*dy.y - dx.y*dy.x; vec2 da = vec2(dFdx(a), dFdy(a));
        da = near*0.01*clamp(vec2(da.x*dy.y - da.y*dx.y, da.y*dx.x - da.x*dy.x)/(abs(det) < 1e-9 ? 1e-9 : det)/PANE, -20.0, 20.0);
        c += surroundings(vPos, reflect(ray, normalize(normal - da.x*vU - da.y*vV)))*fresnel(abs(face))*1.4;

        // The edge has the colour of the pane as a whole; the lead that holds it lies along the border.
        vec3 edge = l == 0 ? vec3(0.10, 0.14, 0.26) : mix(glass(-0.6, l, h), glass(0.6, l, h), saturate(0.5 + 0.7*vGauge.z/max(vGauge.x, 0.02)))*0.9 + 0.03;
        vec2 d = (0.5 - abs(vUV - 0.5))*PANE; float rim = exp(-max(min(d.x, d.y), 0.0)/0.012)*smoothstep(4.0, 0.8, r); edge *= mix(0.3, 1.0, vLit);
        c = mix(edge*1.3, c*(1.0 - 0.6*rim) + edge*rim*0.8, front);

        // Forward pass: the pane lights up. Backward pass: its own light goes down and its error signal glows in it. That signal is known only
        // at the points of the batch, so its glow is never read finer than they are apart; the sparks are single points.
        vec3 lit = c*(0.8 + 1.5*vGlow.x);
        if (vGlow.y > 0.0){
          vec2 gx = dx*k, gy = dy*k; gx *= max(1.0, 4.0/max(length(gx*ATLAS), 1e-3)); gy *= max(1.0, 4.0/max(length(gy*ATLAS), 1e-3));
          vec2 told = min(0.45*vec2(look(l, place(n, vUV, max(wide, 4.0)), gx, gy).y, said.y)/max(vGauge.y, 1e-6), 2.0); told *= told;
          lit = mix(lit, c*0.30 + told.x*vec3(0.52, 0.039, 0.0066) + told.x*told.y*vec3(0.60, 0.30, 0.08), saturate(vGlow.y*1.3)*front);
        }

        // Before it opens, a pane is a patch of the chip's grid: 8×4 points of light.
        g = (fract(((vUV - 0.5)*PANE/PITCH + 0.5)*vec2(8, 4)) - 0.5)*0.25; float rad = mix(0.032, 0.3, vOpen*vOpen), aa = 0.25*max(px.x*8.0, px.y*4.0)*r;
        lit = mix(vec3(1.30, 1.46, 1.62)*breath(vPos.xz, uTime), lit*uLamps, smoothstep(0.05, 0.6, vOpen));
        lit *= mix(1.0 - smoothstep(rad - aa, rad + aa, length(g)), 1.0, smoothstep(0.6, 1.0, vOpen));
        o = vec4(lit*exp(-dist*0.004), 0.92)*slab;
      }`),
    thread: E.program('mind.thread', `
      #include <mind-ribbon>
      uniform sampler2D uIndex, uWeight; uniform sampler2DArray uState; uniform int uN; uniform float uShow;
      void ends(int l, int n, out float side, out float row, out float z){
        side = n < 128 ? -1.0 : 1.0; row = float((n >> 4) & 7) + 0.5; z = layerZ(l) - float(n & 15)*PITCH.x;
      }
      void main(){
        // The first 2048 are the strongest inputs of every neuron in layers two and three: three of them, measured against the fourth, which
        // is dark itself. The last 256 are what each neuron of layer three adds to the picture.
        int id = gl_InstanceID, l = min(id >> 10, 2), node = gl_VertexID >> 1, n = (id & 1023) >> 2, src = id & 255; bool last = l == 2;
        vec3 h = hash3(uint(id)) - 0.5; float here = 0.0, strength;
        if (last){
          float most = 0.0;
          for (int c = 0; c < 3; c++){ float w = texelFetch(uState, ivec3(src >> 2, ${HIDDEN}*uN, c), 0)[src & 3]; here += w; most = max(most, abs(w)); }
          strength = saturate(most*16.0);
        } else {
          vec4 index = texelFetch(uIndex, ivec2(n, l), 0), w = texelFetch(uWeight, ivec2(n, l), 0);
          here = w[id & 3]; src = int(index[id & 3] + 0.5); strength = saturate(2.2*(abs(here) - abs(w[3]))/(abs(w[0]) + 1e-4));
        }
        // Copper where the answer is added, steel blue where it is taken away.
        vec3 tint = here > 0.0 ? vec3(1.05, 0.56, 0.48) : vec3(0.36, 0.62, 1.05);
        // The line runs up the rib of the neuron that speaks, across in an arc that leaves both ribs in their own direction, and down to the one that listens.
        float s0, s1 = 1.0, r0, r1 = 0.5, z0, z1 = 0.0, up0, up1 = 1.0; vec2 a, ad, b, bd;
        ends(l, src, s0, r0, z0); z0 += h.x*0.05; up0 = risen(z0); rib(s0, 8.0, up0, a, ad); vec3 A = vec3(a, z0), B, A1, B1;
        if (last) B = uWinAt + vec3(s0*uWinSize.x*0.5*(float((src & 15)*8 + ((src >> 4) & 7)) + 0.5)/128.0, uWinSize.y*0.5, 0.02);
        else { ends(l + 1, n, s1, r1, z1); z1 += h.y*0.05; up1 = risen(z1); rib(s1, 8.0, up1, b, bd); B = vec3(b, z1); }
        float reach = 0.42*length(B - A);
        A1 = A + vec3(normalize(mix(vec2(0, 1), ad, ease(up0)))*reach*0.75, (B.z - A.z)*0.12);
        B1 = last ? B + vec3(0, reach*0.16, reach*0.45) : B + vec3(normalize(mix(vec2(0, 1), bd, ease(up1)))*reach*0.75, (A.z - B.z)*0.12);
        vec3 p[2];
        for (int e = 0; e < 2; e++){
          float t = float(node) + float(e)*0.05 - 0.025; vec3 x; vec2 at, d;
          if (t < 8.0){ rib(s0, mix(r0, 8.0, t/8.0), up0, at, d); x = vec3(at, z0); }
          else if (t > 32.0 && !last){ rib(s1, mix(8.0, r1, (t - 32.0)/8.0), up1, at, d); x = vec3(at, z1); }
          else { float s = min((t - 8.0)/24.0, 1.0), m = 1.0 - s; x = m*m*m*A + 3.0*m*m*s*A1 + 3.0*m*s*s*B1 + s*s*s*B; }
          if (uMirror > 0.0) x.y = -x.y;
          p[e] = x;
        }
        // Pulses: cool light forward, warm light back, not all in step.
        float left = ribbon(p[0], p[1], 0.008), along = float(l) + float(node)/40.0; bool onRib = node < 8 || (node > 32 && !last);
        vec2 gone = (uWave.xy - along - h.z*vec2(0.16, -0.16))/0.05, pulse = exp(-gone*gone)*uWave.zw*(onRib ? 1.1 : 2.2);
        vec3 c = tint*(onRib ? 0.06 : last ? 0.08 : 0.30) + pulse.x*vec3(0.45, 0.85, 1.3) + pulse.y*vec3(1.4, 0.5, 0.12);
        float taper = smoothstep(-0.5, 5.0, float(node))*(last ? 1.0 : smoothstep(40.5, 35.0, float(node)));
        vTint = c*strength*uShow*taper*left*exp(-length(p[0] - uEye)*0.004);
      }`, RIBBON),
    // The error of the picture over the last 25 seconds, drawn under it as a line of light: a logarithmic scale that fits itself to what there is to see.
    curve: E.program('mind.curve', `
      #include <mind-ribbon>
      uniform sampler2D uCurve; uniform int uCount;
      vec3 at(int i){
        i = clamp(i, 0, uCount - 1);
        vec3 p = uWinAt + vec3((float(i)/float(uCount - 1) - 0.5)*uWinSize.x, 0.12 + 0.34*texelFetch(uCurve, ivec2(i, 0), 0).r - uWinAt.y, 0.3);
        return uMirror > 0.0 ? vec3(p.x, -p.y, p.z) : p;
      }
      void main(){
        int i = gl_VertexID >> 1; float fresh = exp(-float(uCount - 1 - i)/12.0);
        vTint = vec3(1.0, 0.62, 0.36)*ribbon(at(i - 1), at(i + 1), 0.012)*(0.35 + 2.0*fresh);
      }`, RIBBON),
    picture: E.program('mind.picture', `
      #include <mind-nave>
      out vec2 vUV; flat out float vBlame; uniform sampler2D uScore;
      void main(){
        vec2 q = QUAD[gl_VertexID]*1.03; vUV = q*0.5 + 0.5;
        vec3 p = uWinAt + vec3(q*uWinSize*0.5, 0); if (uMirror > 0.0) p.y = -p.y; gl_Position = uVP*vec4(p, 1);
        float s = 0.0; for (int y = 0; y < ${SIZE[1]}; y++) s += texelFetch(uScore, ivec2(0, y), 0).r; vBlame = 0.30/sqrt(s/${SIZE[1]}.0 + 1e-6);
      }`, `
      #include <mind-nave>
      #include <sampling>
      #include <mind-daylight>
      #include <mind-untone>
      in vec2 vUV; flat in float vBlame; uniform sampler2D uTarget; uniform float uFrame, uStun; out vec4 o;
      void main(){
        vec2 px = max(vec2(length(vec2(dFdx(vUV.x), dFdy(vUV.x))), length(vec2(dFdx(vUV.y), dFdy(vUV.y)))), 1e-6);
        vec2 size = vec2(textureSize(uPicture, 0)), q = clamp(vUV, 0.0, 1.0);
        vec2 e = saturate((0.5 - abs(vUV - 0.5))/(px*1.6) + 0.5); float lod = log2(max(px.x*size.x, px.y*size.y)), within = e.x*e.y;
        vec3 c = untone(lod > 0.0 ? textureLod(uPicture, q, lod).rgb : texCR(uPicture, q, size).rgb);
        // Learning starts from the mistakes. What the picture still gets wrong glows for a moment, exposed for how wrong it is on the
        // whole, before the error runs back through the network.
        float coarse = max(lod, 1.0), same = coarse + log2(float(textureSize(uTarget, 0).x)/size.x);
        float wrong = min(vBlame*length(textureLod(uPicture, q, coarse).rgb - textureLod(uTarget, q, same).rgb), 1.5);
        c = mix(c, c*0.6 + wrong*wrong*(vec3(0.76, 0.08, 0.01) + vec3(1.2, 0.60, 0.16)*wrong), max(saturate(arrival(3.0).y*1.4), uStun));
        // The edge of the pane carries the light of the picture beside it.
        vec2 d = max(abs(vUV - 0.5) - 0.5, 0.0)*uWinSize; float rim = exp(-sq(length(d)/max(0.03, length(px*uWinSize)*0.8)))*(1.0 - within);
        o = vec4(c*within + (shine(mix(vec2(0.5), q, 0.94), 5.0)*2.0 + 0.06)*rim*uFrame, within);
      }`),
    // Black water. The world is drawn upside down first; here every pixel looks into that image through a rippled surface.
    water: E.shader('mind.water', `
      #include <mind-nave>
      #include <noise>
      #include <sdf>
      in vec2 uv; uniform sampler2D uBelow; out vec4 o;
      const int TAPS = ${E.q < 2 ? 2 : 4};
      vec2 slope(vec2 p, float px){
        return 0.018*vnoised(p*0.21 + uTime*vec2(0.04, 0.07)).yz + 0.014*vnoised(p*0.7 + 7.0 + uTime*vec2(-0.11, 0.09)).yz*smoothstep(0.7, 0.1, px)
             + 0.008*vnoised(p*2.3 + 31.0 + uTime*vec2(0.20, -0.16)).yz*smoothstep(0.2, 0.03, px);
      }
      // Where on the screen the upside-down image shows what a ray d sees after bouncing off the water at f with surface slope m.
      vec2 seen(vec3 f, vec3 d, vec2 m){
        vec3 r = reflect(d, normalize(vec3(-m.x, 1.0, -m.y))); r.y = max(r.y, 0.01);
        vec2 box = rayBox(f, 1.0/(r + vec3(1e-5)), vec3(-7.8, -1.0, uWinAt.z), vec3(7.8, 7.6, 0.0));
        float reach = box.x > box.y || box.y < 0.0 ? 40.0 : box.x > 0.0 ? box.x : box.y;
        vec4 q = uVP*vec4(f + vec3(r.x, -r.y, r.z)*reach, 1); return q.xy/max(q.w, 0.01)*0.5 + 0.5;
      }
      void main(){
        vec3 d = cameraRay(uv), c = vec3(0); float t = uEye.y/max(-d.y, 1e-3), px = t*t/(uEye.y*uLens.z); vec3 f = uEye + d*t;
        vec2 s = slope(f.xz, px), along = normalize(d.xz + 1e-5), p = seen(f, d, s), gx = clamp(dFdx(p), -0.05, 0.05), gy = clamp(dFdy(p), -0.05, 0.05);
        if (d.y < 0.0){
          // Rougher along the line of sight, as wet surfaces are at low angles.
          float total = 0.0;
          for (int i = -TAPS; i <= TAPS; i++){
            float x = float(i)/float(TAPS), w = exp(-1.2*x*x); total += w;
            c += w*textureGrad(uBelow, seen(f, d, s + along*x*(0.006 + 0.012*saturate(px))), gx, gy).rgb;
          }
          c *= fresnel(-d.y)*exp(-t*0.004)/total;
        }
        o = vec4(c, 1);
      }`),
    // A thin mist lies on the water. The light of the window falls on it, and so does the light that comes through the walls:
    // single scattering, marched at a quarter of the resolution.
    mist: E.shader('mind.mist', `
      #include <mind-nave>
      #include <mind-daylight>
      in vec2 uv; out vec4 o;
      const int STEPS = ${E.q < 2 ? 16 : 24};
      // The lamps stand high outside the walls, so their light comes down slanting. It is brighter while the forward pass goes through the glass, and golden
      // during the backward pass.
      vec3 spill(vec3 p){
        float away = abs(abs(p.x) - 7.9); vec3 c = glow(p + vec3(0.0, 0.9, -0.5)*away); vec2 a = arrival(stage(p.z));
        return mix(c*(1.0 + a.x), c*0.3 + (c.r + c.g + c.b)*vec3(0.8, 0.24, 0.04), saturate(a.y*1.3))*exp(-0.45*away);
      }
      void main(){
        vec3 d = cameraRay(uv), c = vec3(0); float far = 130.0;
        if (d.z < 0.0) far = min(far, (uWinAt.z - uEye.z)/d.z);
        if (d.y < 0.0) far = min(far, uEye.y/-d.y);
        if (abs(uEye.x) < 7.9) far = min(far, (7.9 - sign(d.x)*uEye.x)/max(abs(d.x), 1e-4));
        far = max(far, 0.0);
        for (int i = 0; i < STEPS; i++){
          float s = 1.0 - (float(i) + 0.5)/float(STEPS); vec3 p = uEye + d*far*(1.0 - s*s);
          c += (daylight(p, 3.0)*vec3(1.6, 0.72, 1.35) + spill(p)*uLamps)*exp(-max(p.y, 0.0)*1.4)*s;
        }
        o = vec4(c*far*2.0/float(STEPS), 1);
      }`),
    add: E.shader('mind.add', `
      in vec2 uv; uniform sampler2D uImage; uniform float uGain; out vec4 o;
      void main(){ o = vec4(textureLod(uImage, uv, 0.0).rgb*uGain, 0); }`),
    // Dust in the air, lit by the window.
    dust: E.program('mind.dust', `
      #include <mind-nave>
      #include <mind-daylight>
      out vec3 vTint; out float vSoft; uniform float uShow;
      void main(){
        vec4 h = hash4(uint(gl_VertexID) + 77u); vec3 p = vec3((h.x - 0.5)*15.0, 0.2 + 7.5*h.y, 0) + 0.35*sin(uTime*(0.1 + 0.2*h.yzx) + TAU*h.zxy);
        p.z = uEye.z - mod(uEye.z - h.z*46.0 - 0.1*uTime, 46.0);
        vec4 c = uVP*vec4(p, 1); float size = 0.012*uLens.z/max(c.w, 0.1), r = sqrt(size*size + 0.6 + sq(blurPx(c.w))*0.6);
        gl_Position = c.w < 0.6 ? vec4(0, 0, 2, 1) : c; gl_PointSize = min(2.0*r + 1.0, 60.0); vSoft = r;
        vTint = (daylight(p, 3.0)*5.0 + vec3(0.05, 0.07, 0.10))*size*size/(r*r)*(0.3 + 1.4*h.w)*uShow*smoothstep(1.5, 8.0, c.w)*smoothstep(46.0, 30.0, c.w);
      }`, `
      in vec3 vTint; in float vSoft; out vec4 o;
      void main(){ float d = length(gl_PointCoord - 0.5)*(2.0*vSoft + 1.0); o = vec4(vTint*smoothstep(vSoft + 0.5, vSoft - 0.8, d), 0); }`),
    // The picture and nothing else, exactly filling the frame.
    whole: E.shader('mind.whole', `
      #include <sampling>
      #include <mind-untone>
      in vec2 uv; uniform sampler2D uPicture; out vec4 o;
      void main(){ o = vec4(untone(texCR(uPicture, uv, vec2(textureSize(uPicture, 0))).rgb), 1); }`),
  };

  /* ── the scene ──────────────────────────────────────────────────────────── */
  // Points in a batch, and in the larger ones at the end; steps per second; texels of the picture on show.
  const [GRID, WIDE] = [[32, 16], [48, 24], [64, 32], [96, 48], [128, 64]].slice(E.q), RATE = E.q < 2 ? 30 : 60;
  const SHOWN = [[512, 256], [768, 384], [1536, 768], [1536, 768]][E.q];
  const LOOKS_UP = 13;                                         // in the film it learns to say hello first, and is shown the universe from here on
  // Bring the panes of a layer up to date with what its neurons have just said.
  const portray = (net, l, uBlend, to) => {
    const u = { uA: net.A[l + 1], uD: net.D[l + 1], uGrid: net.grid, uShift: net.shift, uTaught: net.taught, uBlend, uScale: net.points, uLayer: l };
    E.pass(P.panes, u, to, { blend: 'premul' });
  };
  const golden = i => [(0.5 + i * 0.7548776662466927) % 1, (0.5 + i * 0.5698402909980532) % 1];         // R2 sequence (Roberts 2018)
  // Learning rates and weight decays of the four matrices, and Muon's reach, at time t of the film. While the camera is among the panes everything
  // learns slowly, the second layer most of all as long as its glass is in sight, for haste frays it. The third forgets its random start (decoupled
  // weight decay, Loshchilov & Hutter 2019), so all that is left on its glass is what it has learned. When the picture changes the network holds its
  // breath, and the words stand for a moment before all that is suddenly wrong with them. Then everything trains at full rate, the weights between
  // the first two hidden layers in orthogonal steps, and settles.
  const schedule = (t, pace = 60 / RATE) => {                                                           // pace: fewer steps have to be longer
    const free = smooth(12.8, 16.8, t);
    const calm = (1 - 0.95 * smooth(16.5, 20.5, t)) * (1 - 0.96 * pulse(12.8, LOOKS_UP, 13.75, 14.05, t));
    const r = (pace * (1e-4 + 4e-4 * smooth(2.5, 4.5, t) + 1e-3 * smooth(8, 9.5, t)) + 0.004 * smooth(12.5, 15.8, t)) * calm;
    return [
      [r * (0.1 + 0.9 * free), r * (0.05 + 0.25 * smooth(8.5, 11, t) + 0.7 * free), r, r / 3],
      [0, 0, pace * 0.005 * (1 - smooth(12.5, 14.8, t)), 0],
      t < LOOKS_UP ? 0 : 0.003 * smooth(12, 14, t) * calm,
    ];
  };
  const steady = (log, muon) => { const r = 10 ** log; return [[r * 0.1, r * 0.1, r, r / 3], [0, 0, r, 0], muon ? 2 * r : 0]; };

  // Height is its own path: until t = 0 it follows the descent that ends the act before, seen from straight above.
  const LENS = 1 / Math.tan(FOV * Math.PI / 360), END = windowZ(GAP);
  const height = path([[-1.5, 10.49], [0, 9.79], [1.9, 4.6], [3.9, 3.2], [7, 2.9], [10, 3.0], [12, 2.7], [14, 2.35], [16.5, 2.35], [19, 3.3], [21, WINDOW.y]]);
  const dolly = path([                                                                                  // x, z, pitch
    [0, [0, -7, -Math.PI / 2]], [1.9, [0, -4.5, -0.42]], [3.9, [0.2, -9, -0.03]], [6.6, [-2.8, -38, 0.03]], [9, [-2, -51, 0.03]],
    [10.8, [1.6, -70, 0.02]], [12.4, [0.6, -82.5, 0.01]],
    [14, [0, END + 20, 0]], [16.5, [0, END + 16, 0]], [19, [0, END + 11, 0]], [21, [0, END + WINDOW.size[1] / 2 * LENS, 0]],
  ]);
  // Near glass as it goes past, then the window.
  const focusing = path([[0, 9.7], [1.9, 9], [2.8, 4.5], [3.9, 18], [5, 20], [12, 22], [14, 20], [16.5, 16], [19, 11], [21, 9.6]]);
  // The centre of every pane of a rib that stands, for sorting.
  const CENTRE = [];
  BEND.reduce(([x, y], a) => { CENTRE.push([x + Math.cos(a) / 2, y + Math.sin(a) / 2]); return [x + Math.cos(a), y + Math.sin(a)]; }, [0, 0]);
  const PANES = HIDDEN * WIDTH, SAMPLES = 256;                                                          // SAMPLES: length of the loss curve

  let net, newborn, target, picture, residual, score, panes, gauge, light, links, order, curve, below, mist, run;
  const scene = {
    controls: [
      { id: 'rate', label: 'Learning rate', min: -5, max: -1.5, step: 0.05, value: -3, unit: 'log₁₀' },
      { id: 'gap', label: 'Distance between layers', min: 0, max: 30, step: 0.5, value: GAP, unit: 'm' },
      { id: 'fold', label: 'Fold the walls', min: 0, max: 1, step: 0.01, value: 0 },
    ],
    actions: [
      { id: 'forget', label: 'Forget everything', run() { scene.forget(false); } },
      { id: 'lot', label: 'Start from random numbers', run() { scene.forget(true); } },
      { id: 'lesion', label: 'Lesion', run() { Object.assign(run, { wound: ++run.seed, silent: 75, rest: 0 }); } },
      { id: 'next', label: '', run() { scene.study(run.work + 1); } },
      { id: 'muon', label: '', run() { scene.optimise(!run.muon); } },
    ],
    about: {
      title: 'Looking up', eq: 'zₗ = Wₗ sin zₗ₋₁,   δₗ₋₁ = Wₗᵀδₗ ⊙ cos zₗ₋₁,   ∂L/∂Wₗ = δₗ (sin zₗ₋₁)ᵀ',
      text: `A neural network learns to draw a picture. It is told a place and answers with a colour. At each of ${RATE} steps a second it is asked `
        + `about ${(GRID[0] * GRID[1]).toLocaleString('en-US')} places and told how wrong it was, and every weight is nudged the way that would have helped. `
        + 'Its first layer starts as waves laid out in order, so that the wall can be read. Every pane of glass is one neuron and shows its answer for every place in the picture. The threads are the strongest connections: copper where '
        + 'a neuron adds to the next, blue where it takes away. Once a bar, light shows what every step does: cool on the way forward, for the answer, '
        + 'warm on the way back, for the blame. The gold in the picture is what it still gets wrong. The piano plays as badly as the network draws.',
      refs: [
        'Sitzmann et al. 2020, Implicit neural representations with periodic activation functions',
        'Rumelhart, Hinton & Williams 1986, Learning representations by back-propagating errors',
        'Kingma & Ba 2015, Adam: a method for stochastic optimization',
        'Jordan et al. 2024, Muon: an optimizer for hidden layers in neural networks',
      ],
    },
    post: {},
    *init() {
      net = new Network(WIDE); newborn = start(1); yield 0.5;                               // the weights the film begins with
      picture = E.pair({ w: SHOWN[0], h: SHOWN[1], fmt: 'rgba16f', filter: 'mip' });
      residual = [GRID, WIDE].map(([w, h]) => E.target({ w, h, fmt: 'rgba16f' }));
      score = E.target({ w: 1, h: SIZE[1], fmt: 'rgba32f', filter: 'nearest' });
      panes = Array.from({ length: HIDDEN }, () => E.target({ w: TILE[0] * 16, h: TILE[1] * 16, fmt: 'rgba16f', filter: 'mip', aniso: 8 }));
      gauge = E.target({ w: 16, h: 16 * HIDDEN, fmt: 'rgba16f', filter: 'nearest' }); light = E.target({ w: 32, h: 16 * HIDDEN, fmt: 'rgba16f' });
      links = E.target({ w: WIDTH, h: 2, fmt: ['rgba32f', 'rgba32f'], filter: 'nearest' });
      curve = E.tex({ w: SAMPLES, h: 1, fmt: 'r32f', filter: 'nearest' });
      const data = new Float32Array(PANES), attrs = [{ data, size: 1, divisor: 1, usage: E.gl.DYNAMIC_DRAW }];
      order = { data, far: new Float32Array(PANES), index: Array.from(data, (_, i) => i), mesh: E.mesh({ attrs, count: 6, instances: PANES }) };
      // The rehearsal at load never reaches the last shot, whose first frame would then wait for the driver. So it is drawn once here.
      E.pass(R.whole, { uPicture: picture.r }, picture.w);
    },
    resize(W, H) {
      const k = E.q < 2 ? 3 : 2; below?.free(); mist?.free();
      below = E.target({ w: Math.ceil(W / k), h: Math.ceil(H / k), fmt: 'rgba16f', filter: 'mip', aniso: 8 });
      mist = E.target({ w: W >> 2, h: H >> 2, fmt: 'rgba16f' });
    },
    enter({ free } = {}) {
      run = { seed: 1, clock: 0, shown: 0, way: 0, rest: 0, hands: '', work: 0, wound: 0, silent: 0, history: [], waiting: false };
      Object.assign(run, { sums: net.sums, since: -1e9, pace: 0, seen: free, age: 0 });
      net.batch = GRID; scene.optimise(false); scene.study(free ? 0 : 2); scene.forget();
      if (!free) return;
      while (net.t < 240) scene.train(...steady(-2.7));
      scene.look();
      for (let i = 0; i < 24; i++) { scene.reveal(); for (let l = 0; l < HIDDEN; l++) scene.glaze(l, 0.3); }
    },

    /* ── learning ── */
    paint(k, time = 0) {
      const p = PICTURES[k], [w, h] = SIZE.map(x => k ? x / 2 : x);
      p.paint(p.image ??= E.target({ w, h, fmt: 'rgba16f', filter: 'mip' }), time); p.image.t.mip();
    },
    // In the film it learns the very universe that the last dissolve will show. If act 1 was left early, or explored, that universe has to come of age
    // again, which takes half a second. So it does that little by little while the network learns to say hello, twice as fast as in act 1, whose
    // main() moves it along. Only when the film starts in the middle of this act is there no time for that.
    remember(s) {
      const web = E.byId.web, young = web?.main && !web.ready() && s.t < LOOKS_UP;
      if (young && !run.age && s.t < 0.5) { run.age = 2; web.enter({ part: 'main' }); }
      if (young && run.age) web.main(run.age += 2.2 * s.dt, s); else { scene.paint(0); run.seen = true; }
    },
    study(k) {
      run.work = k % PICTURES.length; run.rest = 0; scene.actions[3].label = `Learn ${PICTURES[(k + 1) % PICTURES.length].name}`;
      if (!PICTURES[run.work].image) scene.paint(run.work);
      target = PICTURES[run.work].image;
    },
    optimise(muon) { run.muon = muon; scene.actions[4].label = `Optimise with ${muon ? 'Adam' : 'Muon'}`; },
    forget(lot = run.lot) { net.load(run.seed === 1 && !lot ? newborn : start(run.seed, lot)); run.lot = lot; run.seed++; run.rest = 0; run.history = []; scene.look(); },
    train(rate, decay, reach) { net.forward(golden(net.t)); net.backward(target); net.update(rate, decay, reach); },
    // Bring the picture on show up to date with the answers the network has just given.
    expose(uGain) {
      const batch = { uGrid: net.grid, uShift: net.shift }, off = residual.find(r => r.w === net.grid[0]);
      E.pass(P.residual, { ...batch, uZ: net.Z, uOld: picture.r, uSlices: net.slices }, off);
      E.pass(P.correct, { ...batch, uOld: picture.r, uResidual: off, uGain }, picture.w); picture.swap(); picture.t.mip();
    },
    reveal() { net.forward(golden(run.shown++), 3); scene.expose(0.7); },                // with the averaged weights: what the network has settled on
    glaze(l, uBlend) {
      const pane = panes[l]; portray(net, l, uBlend, pane); pane.t.mip();
      E.pass(P.gauge, { uPane: pane }, gauge, { viewport: [0, l * 16, 16, 16] });
      E.pass(R.light, { uPane: pane, uGauge: gauge, uLayer: l }, light, { viewport: [0, l * 16, 32, 16] });
    },
    grade() { E.pass(P.loss, { uPicture: picture.r, uTarget: target, uSize: SIZE }, score); },
    // Look at an unknown network from scratch.
    look() {
      E.begin(picture.r, { clear: true }); net.forward(golden(0)); scene.expose(1); scene.grade();
      net.backward(target); for (let l = 0; l < HIDDEN; l++) scene.glaze(l, 1);
    },
    simulate(s) {
      const { t, dt, free } = s;
      if (!run.seen) scene.remember(s);
      if (free) scene.wander(t, dt); else if (run.work && t >= LOOKS_UP) scene.study(0);
      if (!free && t >= 16) net.batch = WIDE;
      run.clock = Math.min(run.clock + (free || t > 2.5 && t < 20.5 ? dt * RATE : 0), 4);
      for (; run.clock >= 1; run.clock--) {
        scene.train(...(free ? steady(scene.c.rate, run.muon) : schedule(t)));
        if (run.silent > 0) { run.silent--; net.lesion(run.wound); }                       // the wounded stay silent for a moment, then they may learn again
        // On the way to the window the training pass itself supplies what the panes show, one layer per step, as long as that layer is ahead of the camera.
        if (free || t >= 12) continue;
        const ahead = [5.5, 9, 12].flatMap((until, l) => t < until ? l : []), turn = ahead[net.t % (ahead.length + 1)];
        if (turn === undefined) scene.reveal(); else scene.glaze(turn, 0.4);
      }
      // In front of the window, or with a viewer who may look anywhere, picture and panes show the averaged weights. Every other frame will do,
      // except while the picture is changing fast.
      if ((free || t >= 12) && (E.q > 1 && (free || t < 15) || E.frame % 2)) {
        scene.reveal();
        if (free || t < 19) scene.glaze(free ? E.frame % HIDDEN : HIDDEN - 1, 0.4);
      }
      if (t - run.since > 0.5) Object.assign(run, { pace: (net.sums - run.sums) / (t - run.since), sums: net.sums, since: t });
      if (E.frame % 6 === 0) { scene.grade(); scene.measure(); }
    },
    // Left alone, it goes on to the next picture and starts again from nothing.
    wander(t, dt) {
      const p = PICTURES[run.work], I = E.input, hands = [...Object.values(scene.c), I.yaw, I.pitch, I.zoom].map(x => x.toFixed(2)).join();
      if (p.alive) scene.paint(run.work, t);
      run.rest = hands === run.hands ? run.rest + dt : 0; run.hands = hands;
      if (run.rest > 60) { scene.study(run.work + 1); scene.forget(); }
    },
    // Error of the picture on show, read back without waiting for the GPU.
    measure() {
      if (run.waiting) return;
      const mine = run, { history } = run; run.waiting = true;
      E.readAsync(score).then(d => {
        let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i];
        history.push(s * 4 / d.length); if (history.length > SAMPLES) history.shift(); mine.waiting = false;
      });
    },

    /* ── drawing ── */
    // Panes are blended, so they are drawn from far to near.
    sort(eye, gap) {
      const { data, far, index, mesh } = order;
      for (let k = 0; k < PANES; k++) {
        const n = k & 255, c = CENTRE[(n >> 4) & 7];
        far[k] = Math.hypot((n < 128 ? -1 : 1) * (8 - c[0]) - eye[0], c[1] - eye[1], layerZ(k >> 8, gap) - ((n & 15) + 0.5) * 2 - eye[2]);
      }
      index.sort((a, b) => far[b] - far[a]); data.set(index); mesh.update(0, data);
    },
    // Where the camera is: along the script, or up and down the nave until the viewer takes over.
    camera({ t, dt, free, W, H }) {
      let y = height(t), focus = focusing(t), [x, z, pitch] = dolly(t);
      if (free) {
        const I = E.input; if (Math.hypot(I.yaw, I.pitch, I.zoom - 1) < 0.02) run.way += dt;
        z = lerp(-6, windowZ(scene.c.gap) + 21, 0.5 - 0.5 * Math.cos(run.way * TAU / 150 + 1.7));
        x = 2 * Math.sin(run.way * 0.11); y = 2.7 + 0.3 * Math.sin(run.way * 0.17); pitch = 0.02; focus = 20 * I.zoom;
      }
      // On the way through the second bay it turns its head and looks a wall in the face.
      const yaw = free ? 0 : 0.5 * pulse(5.6, 7.6, 7.9, 11, t), up = [0, Math.cos(pitch), Math.sin(pitch)];
      const ahead = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
      const at = V.mad([x, y, z], ahead, 14), eye = E.orbit([x, y, z], at, up);
      eye[1] = Math.max(eye[1], 0.3);
      return { ...E.camera({ eye, target: at, up, fov: FOV, near: 0.1, far: 400 }, W, H), eye, focus };
    },
    frame(out, s) {
      const { W, H, t, free } = s, k = free ? 0 : smooth(19, 21, t);                                     // k: how nearly the picture fills the frame
      scene.simulate(s);
      scene.post = { exposure: 1, bloom: lerp(0.10, 0, k), vignette: lerp(0.28, 0, k), ca: 0, grain: 0.012 };
      if (k === 1) { E.pass(R.whole, { uPicture: picture.r }, out); return; }
      E.pass(P.strongest, { uState: net.state, uN: N }, links);
      const cam = scene.camera(s), { eye } = cam, uGap = free ? scene.c.gap : GAP, end = windowZ(uGap), uCount = free ? run.history.length : 0;
      scene.sort(eye, uGap);
      if (uCount > 1) {
        const e = run.history.map(Math.log10), lo = Math.min(...e), hi = Math.max(lo + 0.15, ...e);
        curve.upload(Float32Array.from({ length: SAMPLES }, (_, i) => (e[i] - lo) / (hi - lo) || 0));
      }
      // Once a bar: the answer runs forward for a second, then the blame runs back for a second.
      const ph = s.bar % 1, on = free ? 1 : smooth(3, 5, t) * (1 - smooth(18, 19.5, t));
      const u = {
        ...cam.u, uRes: [W, H], uTime: t, uGap, uFold: [free ? 1 : 0, 1 - scene.c.fold], uLens: [cam.focus, 2.5 * H / 872, H / 2 * LENS],
        uWinAt: [0, WINDOW.y, end], uWinSize: WINDOW.size, uMirror: 0, uLamps: free ? 1 : 1 - 0.65 * smooth(14, 18.5, t),
        uWave: [clamp(ph / 0.5) * 3.7 - 0.3, 3.4 - clamp((ph - 0.5) / 0.5) * 3.7, on * (ph < 0.5 ? 1 : Math.exp(-(ph - 0.5) * 8)), on * (ph > 0.5 ? 1 : 0)],
        uPicture: picture.r, uTarget: target, uScore: score, uPane0: panes[0], uPane1: panes[1], uPane2: panes[2], uGauge: gauge, uLight: light,
        uIndex: links.tex[0], uWeight: links.tex[1], uState: net.state, uN: N, uHalf: net.half, uCurve: curve, uCount,
        uShow: free ? 1 : smooth(4.2, 6.5, t), uFrame: free ? 1 : 1 - smooth(18.5, 20, t),
        uStun: free ? 0 : pulse(LOOKS_UP + 0.1, LOOKS_UP + 0.22, LOOKS_UP + 0.7, LOOKS_UP + 1.4, t),       // with a new picture to learn, everything is wrong, for a moment
      };
      const installation = (u, to) => {
        const glass = () => order.mesh.draw(R.pane, u, to, { blend: 'premul' });
        const window = () => E.points(R.picture, u, 6, to, { mode: 'triangles', blend: 'premul' });
        eye[2] > end ? (window(), glass()) : (glass(), window());
        // The low tiers do without the reflection of the threads.
        if ((free || t > 4) && (E.q > 1 || !u.uMirror)) E.points(R.thread, u, 82, to, { mode: 'strip', blend: 'add', instances: 2304 });
        if (uCount > 1) E.points(R.curve, u, 2 * uCount, to, { mode: 'strip', blend: 'add' });
      };
      E.begin(below, { clear: true });
      installation({ ...u, uMirror: 1, uRes: [below.w, below.h], uLens: u.uLens.map((x, i) => i ? x * below.h / H : x) }, below); below.t.mip();
      E.pass(R.water, { ...u, uBelow: below }, out); installation(u, out);
      E.points(R.dust, { ...u, uShow: free ? 1 : 1 - smooth(14, 18, t) }, 700, out, { blend: 'add' });
      E.pass(R.mist, u, mist); E.pass(R.add, { uImage: mist, uGain: 0.25 * (1 - k) }, out, { blend: 'add' });
    },
    get loss() { return run.history.at(-1); },
    facts() {
      const { loss } = this, measured = loss ? [`loss ${loss.toFixed(5)}`] : [];
      return [`${PANES} neurons, one to a pane`, `${PARAMETERS.toLocaleString('en-US')} parameters`, `step ${net.t.toLocaleString('en-US')}`,
        `${Math.round(run.pace / 1e9)} billion multiply-adds a second`, ...measured];
    },
  };

  /* ── tests ──────────────────────────────────────────────────────────────── */
  // The same network in double precision and plain loops. x[b] is a point, y[b] an answer, w[l][n][j] as in Network.load.
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  const zeros = w => w.map(m => m.map(row => new Float64Array(row.length)));
  const each = (w, f) => w.forEach((m, l) => m.forEach((row, n) => { for (let j = 0; j < row.length; j++) f(l, n, j); }));
  const reference = {
    forward(w, x) {
      const a = [x.map(p => [...p, 1])], z = [];
      w.forEach((m, l) => {
        z[l] = a[l].map(row => Float64Array.from(m, weights => dot(weights, row)));
        a[l + 1] = z[l].map(row => [...row].map(Math.sin).concat(1));
      });
      return { a, z, y: z[HIDDEN] };
    },
    loss(w, x, t) { let s = 0; this.forward(w, x).y.forEach((y, b) => y.forEach((v, c) => { s += (v - t[b][c]) ** 2; })); return s / (3 * x.length); },
    gradients(w, x, t) {
      const { a, z, y } = this.forward(w, x), g = zeros(w); let d = y.map((row, b) => row.map((v, c) => 2 * (v - t[b][c]) / (3 * x.length)));
      for (let l = HIDDEN; l >= 0; l--) {
        d.forEach((e, b) => g[l].forEach((row, n) => { for (let j = 0; j < row.length; j++) row[j] += e[n] * a[l][b][j]; }));
        if (l) d = d.map((e, b) => {
          const o = new Float64Array(WIDTH); w[l].forEach((row, n) => { for (let j = 0; j < WIDTH; j++) o[j] += e[n] * row[j]; });
          return o.map((v, j) => v * Math.cos(z[l - 1][b][j]));
        });
      }
      return g;
    },
    // Kingma & Ba 2015, algorithm 1. s: { w, m, v, t }
    adam(s, g, rate) {
      s.t++;
      each(g, (l, n, j) => {
        const d = g[l][n][j], m = s.m[l][n][j] = 0.9 * s.m[l][n][j] + 0.1 * d, v = s.v[l][n][j] = 0.999 * s.v[l][n][j] + 0.001 * d * d;
        s.w[l][n][j] -= rate * (m / (1 - 0.9 ** s.t)) / (Math.sqrt(v / (1 - 0.999 ** s.t)) + 1e-8);
      });
    },
  };
  const times = (a, b) => a.map(row => {
    const o = new Float64Array(b[0].length);
    for (let k = 0; k < row.length; k++) for (let j = 0; j < o.length; j++) o[j] += row[k] * b[k][j];
    return o;
  });
  // Jordan et al. 2024: five Newton-Schulz steps from x to an orthogonal matrix.
  const orthogonal = x => {
    const size = Math.sqrt(x.reduce((s, row) => s + dot(row, row), 0)); x = x.map(row => row.map(v => v / size));
    for (let i = 0; i < 5; i++) {
      const a = x.map(row => Float64Array.from(x, other => dot(row, other))), square = times(a, a);
      x = times(a.map((row, n) => row.map((v, j) => 2.0315 * square[n][j] - 4.7750 * v + (n === j ? 3.4445 : 0))), x);
    }
    return x;
  };
  // Read something shaped like the weights back from the GPU. from(l): first columns of its slices in the target.
  const unpack = (net, target, from) => {
    const k = [0, 1, 2, 3].map(attachment => E.read(target, { attachment }));
    const at = (l, n, j, x) => k[n & 3][((l * N + (n >> 2)) * target.w + x + (j >> 2)) * 4 + (j & 3)];
    return net.cols.map((_, l) => Array.from({ length: l === HIDDEN ? 3 : WIDTH }, (_, n) =>
      Float64Array.from({ length: l ? WIDTH + 1 : 3 }, (_, j) => from(l).reduce((s, x) => s + at(l, n, j, x), 0))));
  };
  const gradients = net => unpack(net, net.G, l => Array.from({ length: net.gradSlices }, (_, i) => i * net.cols[l]));
  const weights = net => unpack(net, net.state, () => [0]);
  const answers = net => {
    const k = [0, 1, 2, 3].map(attachment => E.read(net.Z, { attachment, w: net.slices, h: net.rows }));
    const slices = Array.from({ length: net.slices }, (_, i) => i);
    return Array.from({ length: net.points }, (_, b) => [0, 1, 2].map(c => slices.reduce((s, i) => s + k[b & 3][((b >> 2) * net.slices + i) * 4 + c], 0)));
  };
  // Distance between two such things, relative to the size of the second.
  const apart = (a, b) => {
    let d = 0, s = 0; each(b, (l, n, j) => { d += (a[l][n][j] - b[l][n][j]) ** 2; s += b[l][n][j] ** 2; });
    return Math.sqrt(d / s);
  };
  const psnr = (y, t) => {
    let s = 0; y.forEach((row, b) => row.forEach((v, c) => { s += (v - t[b][c]) ** 2; }));
    return -10 * Math.log10(s / (3 * y.length));
  };
  // A network of its own on a small batch, learning rings of colour. at(shift) gives the batch to the reference: points, and what is there.
  const bench = (grid, f) => async () => {
    const W = 64, H = 32, ring = i => 0.5 + 0.5 * Math.cos(Math.hypot((i >> 2) % W - 20, (i >> 2) / W - 13) * 0.4 + (i & 3));
    const rings = new Float32Array(W * H * 4).map((_, i) => ring(i)), target = E.tex({ w: W, h: H, fmt: 'rgba32f', filter: 'nearest', data: rings });
    const net = new Network(grid), w = start(5).map(m => m.map(row => Float32Array.from(row)));
    const at = shift => {
      const uv = Array.from({ length: net.points }, (_, b) => [(b % grid[0] + shift[0]) / grid[0], (Math.floor(b / grid[0]) + shift[1]) / grid[1]]);
      const texel = ([u, v]) => (Math.floor(v * H) * W + Math.floor(u * W)) * 4;
      return [uv.map(p => p.map((v, i) => (v * 2 - 1) * net.half[i])), uv.map(p => rings.subarray(texel(p), texel(p) + 3))];
    };
    net.load(w);
    try { return await f({ net, w, target, at }); } finally { net.free(); target.free(); }
  };
  const RATES = [1e-3, 1e-3, 1e-3, 1e-3];
  // Mean squared error of the averaged network, asked at 16 lattices of points.
  const loss = (net, target) => {
    let s = 0;
    for (let i = 0; i < 16; i++) {
      net.forward(golden(i), 3); net.backward(target);         // the error signal of an answer is 2/(3n) times what is wrong with it
      for (const attachment of [0, 1, 2, 3]) for (const x of E.read(net.D[HIDDEN + 1], { attachment, h: net.rows })) s += x * x;
    }
    return s / 16 * 0.75 * net.points;
  };
  // The training run of the film as it is on tier 2, with the stand-in for the universe, which looks the same on every machine. How wrong are the
  // words when the picture changes, and the picture at the end? Two tests ask, one run answers.
  let answer;
  const film = () => answer ??= bench([96, 48], async ({ net }) => {
    const words = E.target({ w: 704, h: 320, fmt: 'rgba16f' }), universe = E.target({ w: 1408, h: 640, fmt: 'rgba16f' }), found = {};
    PICTURES[2].paint(words); E.pass(standIn, {}, universe); net.load(start(1)); net.batch = [64, 32];
    for (let i = 0; i < 1080; i++) {
      const t = 2.5 + i / 60, late = t >= LOOKS_UP;
      if (late) found.words ??= loss(net, words);
      if (t >= 16) net.batch = [96, 48];
      net.forward(golden(i)); net.backward(late ? universe : words); net.update(...schedule(t, 1));
      if (i % 60 === 0) await new Promise(r => setTimeout(r));
    }
    found.end = loss(net, universe); words.free(); universe.free(); found.ran = [...E.tested ?? []]; return found;
  })();
  scene.tests = [
    { name: 'Forward pass of the network', expect: 0, abs: 1e-4,
      source: 'The same weights and points in double precision (relative difference of all the answers)',
      run: bench([16, 8], ({ net, w, at }) => {
        net.forward(golden(3)); return apart([answers(net)], [reference.forward(w, at(golden(3))[0]).y]);
      }) },
    { name: 'Back-propagation: all 133,123 derivatives', expect: 0, abs: 1e-4,
      source: 'Chain rule in double precision (relative difference)',
      run: bench([16, 8], ({ net, w, at, target }) => {
        net.forward(golden(3)); net.backward(target); return apart(gradients(net), reference.gradients(w, ...at(golden(3))));
      }) },
    { name: 'Slope of the loss along a random direction', expect: 1, tol: 1e-3,
      source: 'Central finite difference of the loss in double precision (ratio)',
      run: bench([16, 8], ({ net, w, at, target }) => {
        net.forward(golden(3)); net.backward(target);
        const g = gradients(net), r = rng(9), d = zeros(w), batch = at(golden(3)); let slope = 0;
        each(d, (l, n, j) => { d[l][n][j] = r.normal(); slope += g[l][n][j] * d[l][n][j]; });
        const moved = h => w.map((m, l) => m.map((row, n) => Float64Array.from(row, (v, j) => v + h * d[l][n][j])));
        return slope / ((reference.loss(moved(1e-5), ...batch) - reference.loss(moved(-1e-5), ...batch)) / 2e-5);
      }) },
    { name: 'First step of Adam, in units of the learning rate', expect: 1, tol: 1e-3,
      source: 'Kingma & Ba 2015, §2.1: exactly one, whatever the gradient (median)',
      run: bench([16, 8], ({ net, w, target }) => {
        net.forward(golden(0)); net.backward(target); net.update(RATES);
        const now = weights(net), moves = []; each(w, (l, n, j) => { if (l) moves.push(Math.abs(now[l][n][j] - w[l][n][j]) / RATES[l]); });
        return moves.sort((a, b) => a - b)[moves.length >> 1];
      }) },
    { name: 'Change of the weights after five steps', expect: 0, abs: 1e-3,
      source: 'The same five steps in double precision (relative difference)',
      run: bench([16, 8], ({ net, w, at, target }) => {
        const s = { w: w.map(m => m.map(row => Float64Array.from(row))), m: zeros(w), v: zeros(w), t: 0 };
        const change = now => now.map((m, l) => m.map((row, n) => row.map((v, j) => v - w[l][n][j])));
        for (let i = 0; i < 5; i++) {
          net.forward(golden(i)); net.backward(target); net.update(RATES);
          reference.adam(s, reference.gradients(s.w, ...at(golden(i))), RATES[0]);
        }
        return apart(change(weights(net)), change(s.w));
      }) },
    { name: 'Direction of a step of Muon', expect: 0, abs: 1e-3,
      source: 'Newton-Schulz iteration of Jordan et al. 2024 in double precision (relative difference)',
      run: bench([16, 8], ({ net, w, at, target }) => {
        net.forward(golden(3)); net.backward(target); net.update(RATES, undefined, 1e-3);
        const X = reference.gradients(w, ...at(golden(3)))[1].map(row => row.slice(0, WIDTH));
        const k = [0, 1, 2, 3].map(attachment => E.read(net.M[0], { attachment })), here = (n, j) => k[n & 3][((n >> 2) * N + (j >> 2)) * 4 + (j & 3)];
        return apart([X.map((_, n) => Float64Array.from({ length: WIDTH }, (_, j) => here(n, j)))], [orthogonal(X)]);
      }) },
    { name: 'What it knows after 300 steps', unit: 'dB', expect: 21.2237, abs: 0.1,
      source: 'The same steps in double precision, by a separate program (tools/mind.c): 21.2237 dB',
      run: bench([32, 16], async ({ net, at, target }) => {
        for (let i = 0; i < 300; i++) {
          if (i % 10 === 9) await new Promise(requestAnimationFrame);    // the picture goes on meanwhile
          net.forward(golden(i)); net.backward(target); net.update(RATES);
        }
        net.forward([0.5, 0.5]); return psnr(answers(net), at([0.5, 0.5])[1]);
      }) },
    { name: 'What the panes show', expect: 0, abs: 0.1,
      source: 'What 128 neurons of the second layer answer at 512 places, in double precision (relative difference). '
        + 'The upper panes have finer waves than the points of a batch can carry, and show them softened',
      run: bench([64, 32], ({ net, w, target }) => {
        const [W, H] = TILE, atlas = E.target({ w: W * 16, h: H * 16, fmt: 'rgba16f' });
        const low = Array.from({ length: WIDTH }, (_, n) => n).filter(n => (n >> 4 & 7) < 4);
        for (let i = 0; i < 64; i++) { net.forward(golden(i)); net.backward(target); portray(net, 1, i ? 0.4 : 1, atlas); }
        const seen = E.read(atlas), places = Array.from({ length: 512 }, (_, i) => [i % 32, i >> 5].map(x => (x + 0.5) * W / 32 | 0)); atlas.free();
        const { a } = reference.forward(w, places.map(p => p.map((x, i) => ((x + 0.5) / TILE[i] * 2 - 1) * net.half[i])));
        const shown = places.map(([x, y]) => low.map(n => seen[(((n >> 4) * H + y) * W * 16 + (n & 15) * W + x) * 4]));
        return apart([shown], [a[2].map(row => low.map(n => row[n]))]);
      }) },
    { name: 'What is wrong with the words when they go', expect: 1, tol: 0.1,
      source: 'The last reading of the film before the picture changes, which the piano follows (ratio)',
      run: async () => { answer = undefined; return (await film()).words / E.CUES.loss.findLast(([T]) => T < 216 + LOOKS_UP)[1]; } },
    { name: 'What is wrong with the picture at the end', expect: 8.68e-5, tol: 0.1,
      source: 'The same 1,080 steps in double precision, by a separate program (tools/mind.c), with a stand-in for the universe that is the same on every '
        + 'machine (mean squared error)',
      run: async () => { const { end, ran } = await film(); answer = undefined; ran.forEach(p => E.tested?.add(p)); return end; } },
  ];
  // For tools/mind.mjs, which hands it to a separate program: the weights both of these runs start from, and the two pictures of the film.
  scene.given = () => {
    const words = E.target({ w: 704, h: 320, fmt: 'rgba16f' }), universe = E.target({ w: 1408, h: 640, fmt: 'rgba16f' });
    PICTURES[2].paint(words); E.pass(standIn, {}, universe); const pictures = { words: E.read(words), universe: E.read(universe) };
    words.free(); universe.free(); return { rings: start(5), film: start(1), ...pictures };
  };
  return scene;
});
