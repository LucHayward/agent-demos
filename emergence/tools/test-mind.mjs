// Checks the shader maths of src/scenes/mind.js (Act VII) against a float64 JavaScript reference.
//
//   node tools/test-mind.mjs
//
// For the network exactly as the scene builds it (2 -> 128x4 -> 3, batch 4096):
//   1. the gradients left in the GPU atlas by forward + backward, at initialisation and after training;
//   2. the reference itself, against central finite differences;
//   3. one Adam step;
//   4. the half-float display path that draws the reconstruction.
// Exits 1 if anything is out of tolerance.
import { launch } from './cdp.mjs';
import { pathToFileURL, fileURLToPath } from 'node:url';

const url = pathToFileURL(fileURLToPath(new URL('../dev.html', import.meta.url))).href + '?harness=1&only=mind';
const OMEGA = 30, W = 128, HIDDEN = 4, G4 = W / 4, B = 4096, RES = 384, PW = W + 1, PH = HIDDEN * G4 + 1;
const TOL = { grad: 1e-3, fd: 1e-5, adam: 1e-3, view: 2e-2 };

// ---- page side: run the shaders, read everything back -----------------------------------------------
const PAGE = `(async () => {
  const G = EM.G, gl = G.gl;
  const b64 = (a) => { const u = new Uint8Array(a.buffer); let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
  const readAll = (t) => t.textures.map((_, i) => {
    const out = new Float32Array(t.w * t.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.readBuffer(gl.COLOR_ATTACHMENT0 + i);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.FLOAT, out);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return b64(out);
  });
  const noise = EM.util.mulberry32(17), N = ${RES};
  const data = new Float32Array(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const i = (y * N + x) * 4;
    data[i] = 0.5 + 0.4 * Math.sin(x / 23 + y / 57);
    data[i + 1] = 0.5 + 0.4 * Math.cos(y / 19 - x / 71);
    data[i + 2] = noise();
    data[i + 3] = 1;
  }
  const target = G.texture(N, N, { format: 'rgba32f', filter: 'nearest', data });
  const net = EM.mindNet.create(G, { rng: EM.util.mulberry32(3) });
  const shape = { width: net.width, hidden: net.hidden, batch: net.batch, res: net.res, params: net.paramCount };

  const snapshot = () => {
    net.backprop(target);
    return { P: readAll(net.params.read)[0], batch: readAll(net.batchT), out: readAll(net.outT), grad: readAll(net.grad) };
  };
  const atInit = snapshot();
  for (let i = 0; i < 300; i++) net.step(target, 1e-3);
  const trained = snapshot();

  const lr = 1e-3, step = net.adamSteps + 1;
  const before = readAll(net.params.read);
  const grad = readAll(net.grad);
  net.adam(lr);
  const adam = { lr, step, betas: net.betas, before, grad, after: readAll(net.params.read) };

  const viewer = EM.mindNet.viewer(G, net, N);
  const image = b64(G.read(viewer.render([0, 0, 1, 1], N)));
  const view = { P: readAll(net.params.read)[0], image };
  viewer.dispose(); net.dispose(); target.dispose();
  return { shape, target: b64(data), atInit, trained, adam, view, error: gl.getError() };
})()`;

// ---- reference --------------------------------------------------------------------------------------
const floats = (s) => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };

// Parameter atlas -> per layer W[out * nIn + in] and b[out].
function unpack(P) {
  return Array.from({ length: HIDDEN + 1 }, (_, l) => {
    const nIn = l === 0 ? 2 : W, nOut = l === HIDDEN ? 3 : W, row0 = l * G4;
    const w = new Float64Array(nIn * nOut), b = new Float64Array(nOut);
    for (let n = 0; n < nOut; n++) {
      const y = row0 + (n >> 2), c = n & 3;
      for (let i = 0; i < nIn; i++) w[n * nIn + i] = P[(y * PW + i) * 4 + c];
      b[n] = P[(y * PW + W) * 4 + c];
    }
    return { nIn, nOut, w, b };
  });
}

// Gradient atlas (attachment = input column within a group) -> the same per-layer shape.
function unpackGrad(atlas) {
  return Array.from({ length: HIDDEN + 1 }, (_, l) => {
    const nIn = l === 0 ? 2 : W, nOut = l === HIDDEN ? 3 : W, row0 = l * G4;
    const w = new Float64Array(nIn * nOut), b = new Float64Array(nOut);
    for (let n = 0; n < nOut; n++) {
      const y = row0 + (n >> 2), c = n & 3;
      for (let i = 0; i < nIn; i++) w[n * nIn + i] = atlas[i & 3][(y * (G4 + 1) + (i >> 2)) * 4 + c];
      b[n] = atlas[0][(y * (G4 + 1) + G4) * 4 + c];
    }
    return { nIn, nOut, w, b };
  });
}

// Sample s of the batch textures: quad s>>2 sits at texel (q % 8, q / 8) of attachment s&3.
const samples = (att) => Array.from({ length: B }, (_, s) => {
  const o = (s >> 2) * 4, a = att[s & 3];
  return [a[o], a[o + 1], a[o + 2], a[o + 3]];
});

function forward(net, x) {
  const zs = [];
  let a = x;
  for (let l = 0; l <= HIDDEN; l++) {
    const { nIn, nOut, w, b } = net[l], z = new Float64Array(nOut);
    for (let n = 0; n < nOut; n++) {
      let s = b[n];
      for (let i = 0; i < nIn; i++) s += w[n * nIn + i] * a[i];
      z[n] = s;
    }
    zs.push(z);
    if (l < HIDDEN) a = z.map((v) => Math.sin(OMEGA * v));
  }
  return zs;
}

// Loss = mean squared error over samples and channels; returns it and (optionally) its gradient.
function backprop(net, batch, targetOf, withGrad = true) {
  const g = withGrad ? net.map(({ nIn, nOut }) => ({ nIn, nOut, w: new Float64Array(nIn * nOut), b: new Float64Array(nOut) })) : null;
  let loss = 0;
  for (const s of batch) {
    const x = [s[0], s[1]], zs = forward(net, x), t = targetOf(s);
    const diff = [0, 1, 2].map((c) => zs[HIDDEN][c] - t[c]);
    for (const d of diff) loss += (d * d) / (3 * batch.length);
    if (!withGrad) continue;
    let delta = Float64Array.from(diff, (d) => (2 * d) / (3 * batch.length));
    for (let l = HIDDEN; l >= 0; l--) {
      const { nIn, nOut, w } = net[l];
      const a = l === 0 ? x : zs[l - 1].map((v) => Math.sin(OMEGA * v));
      for (let n = 0; n < nOut; n++) {
        const d = delta[n];
        g[l].b[n] += d;
        for (let i = 0; i < nIn; i++) g[l].w[n * nIn + i] += d * a[i];
      }
      if (l === 0) break;
      const prev = new Float64Array(nIn);
      for (let n = 0; n < nOut; n++) for (let i = 0; i < nIn; i++) prev[i] += w[n * nIn + i] * delta[n];
      for (let i = 0; i < nIn; i++) prev[i] *= OMEGA * Math.cos(OMEGA * zs[l - 1][i]);
      delta = prev;
    }
  }
  return { loss, g };
}

// Worst tensor-wise error max|a - ref| / max|ref|, and worst element-wise error among non-tiny entries.
function compare(a, ref) {
  let norm = 0, elem = 0, where = '';
  ref.forEach((layer, l) => {
    for (const key of ['w', 'b']) {
      const r = layer[key], x = a[l][key];
      const scale = r.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      let worst = 0;
      r.forEach((v, i) => {
        worst = Math.max(worst, Math.abs(x[i] - v));
        if (Math.abs(v) > 1e-3 * scale) elem = Math.max(elem, Math.abs(x[i] - v) / Math.abs(v));
      });
      if (worst / scale > norm) { norm = worst / scale; where = `${key}${l + 1}`; }
    }
  });
  return { norm, elem, where };
}

// ---- run --------------------------------------------------------------------------------------------
const sci = (v) => v.toExponential(2);
let failed = false;
const check = (ok, text) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${text}`); if (!ok) failed = true; };

const browser = await launch({ width: 640, height: 360 });
try {
  await browser.goto(url);
  await browser.eval('new Promise((r) => { const w = () => (window.EM && EM.harness ? r() : setTimeout(w, 20)); w(); })');
  await browser.eval('EM.harness.ready');
  const res = await browser.eval(PAGE, { timeout: 600000 });
  const errors = await browser.eval('EM.harness.errors');
  check(res.error === 0 && errors.length === 0, `no GL or page errors ${errors.join(' | ')}`);
  check(res.shape.width === W && res.shape.hidden === HIDDEN && res.shape.batch === B && res.shape.res === RES,
    `scene network 2 -> ${W}x${HIDDEN} -> 3, ${res.shape.params} parameters, batch ${B}`);
  check(res.shape.params === 2 * W + W + (HIDDEN - 1) * (W * W + W) + 3 * W + 3, 'parameter count matches the architecture');

  const target = floats(res.target);
  const targetOf = (s) => { const o = (s[3] * RES + s[2]) * 4; return [target[o], target[o + 1], target[o + 2]]; };

  for (const [label, snap] of [['at initialisation', res.atInit], ['after 300 Adam steps', res.trained]]) {
    const net = unpack(floats(snap.P));
    const batch = samples(snap.batch.map(floats));
    const onGrid = batch.every((s) => Number.isInteger(s[2]) && Number.isInteger(s[3]) && s[2] >= 0 && s[2] < RES && s[3] >= 0 && s[3] < RES
      && Math.abs(s[0] - (((s[2] + 0.5) / RES) * 2 - 1)) < 1e-6 && Math.abs(s[1] - (((s[3] + 0.5) / RES) * 2 - 1)) < 1e-6);
    check(onGrid, `${label}: all ${B} samples are pixel centres of the target`);

    const ref = backprop(net, batch, targetOf);
    const out = samples(snap.out.map(floats));
    let dOut = 0;
    batch.forEach((s, k) => { const o = forward(net, [s[0], s[1]])[HIDDEN]; for (let c = 0; c < 3; c++) dOut = Math.max(dOut, Math.abs(out[k][c] - o[c])); });
    check(dOut < 1e-3, `${label}: forward outputs, max |shader - reference| = ${sci(dOut)} (loss ${sci(ref.loss)})`);

    const atlas = snap.grad.map(floats);
    const cmp = compare(unpackGrad(atlas), ref.g);
    check(cmp.norm < TOL.grad, `${label}: gradients, max relative error per tensor = ${sci(cmp.norm)} (${cmp.where}), per element = ${sci(cmp.elem)}`);

    // slots that hold no parameter must receive exactly no gradient
    let stray = 0;
    for (let y = 0; y < PH; y++) {
      for (let x = 0; x < PW; x++) {
        const layer = y === PH - 1 ? HIDDEN : Math.floor(y / G4);
        for (let c = 0; c < 4; c++) {
          const used = (x === W || x < (layer === 0 ? 2 : W)) && !(layer === HIDDEN && c === 3);
          if (!used && atlas[x & 3][(y * (G4 + 1) + (x >> 2)) * 4 + c] !== 0) stray++;
        }
      }
    }
    check(stray === 0, `${label}: unused atlas slots carry no gradient`);
  }

  // The reference against finite differences: the two largest and two random entries of every tensor.
  {
    const net = unpack(floats(res.trained.P));
    const batch = samples(res.trained.batch.map(floats)).filter((_, i) => i % 16 === 0);
    const { g } = backprop(net, batch, targetOf);
    let worst = 0, count = 0, seed = 1;
    const random = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    for (let l = 0; l <= HIDDEN; l++) {
      for (const key of ['w', 'b']) {
        const grad = g[l][key], p = net[l][key];
        const order = [...grad.keys()].sort((i, j) => Math.abs(grad[j]) - Math.abs(grad[i]));
        for (const i of new Set([order[0], order[1], order[random(order.length >> 1)], order[random(order.length >> 1)]])) {
          const keep = p[i], h = 1e-6;
          p[i] = keep + h; const up = backprop(net, batch, targetOf, false).loss;
          p[i] = keep - h; const down = backprop(net, batch, targetOf, false).loss;
          p[i] = keep;
          const numeric = (up - down) / (2 * h);
          worst = Math.max(worst, Math.abs(numeric - grad[i]) / Math.max(Math.abs(grad[i]), Math.abs(numeric), 1e-12));
          count++;
        }
      }
    }
    check(worst < TOL.fd, `reference vs central finite differences (${count} parameters): max relative error = ${sci(worst)}`);
  }

  // Adam: m, v and the parameters after one step from the same state and gradient.
  {
    const { lr, step, betas: [b1, b2] } = res.adam;
    const [P, M, V] = res.adam.before.map(floats), [P1, M1, V1] = res.adam.after.map(floats), atlas = res.adam.grad.map(floats);
    let dP = 0, dM = 0, dV = 0, mMax = 0, vMax = 0;
    for (let y = 0; y < PH; y++) {
      for (let x = 0; x < PW; x++) {
        for (let c = 0; c < 4; c++) {
          const i = (y * PW + x) * 4 + c, g = atlas[x & 3][(y * (G4 + 1) + (x >> 2)) * 4 + c];
          const m = b1 * M[i] + (1 - b1) * g, v = b2 * V[i] + (1 - b2) * g * g;
          const p = P[i] - (lr * (m / (1 - b1 ** step))) / (Math.sqrt(v / (1 - b2 ** step)) + 1e-8);
          dP = Math.max(dP, Math.abs(P1[i] - p));
          dM = Math.max(dM, Math.abs(M1[i] - m)); mMax = Math.max(mMax, Math.abs(m));
          dV = Math.max(dV, Math.abs(V1[i] - v)); vMax = Math.max(vMax, v);
        }
      }
    }
    check(dP / lr < TOL.adam && dM / mMax < TOL.adam && dV / vMax < TOL.adam,
      `Adam step ${step}: parameters within ${sci(dP / lr)} of one learning rate, m within ${sci(dM / mMax)}, v within ${sci(dV / vMax)}`);
  }

  // Display path: half-float inference over the pixel grid.
  {
    const net = unpack(floats(res.view.P)), image = floats(res.view.image);
    let worst = 0;
    for (let k = 0; k < 2000; k++) {
      const x = (k * 193) % RES, y = (k * 71 + Math.floor(k / 7)) % RES;
      const o = forward(net, [((x + 0.5) / RES) * 2 - 1, ((y + 0.5) / RES) * 2 - 1])[HIDDEN];
      for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(image[(y * RES + x) * 4 + c] - o[c]));
    }
    check(worst < TOL.view, `reconstruction shader vs reference at 2000 pixels: max |difference| = ${sci(worst)} (image range 0..1)`);
  }
  if (browser.logs.some((l) => l.startsWith('[exception]'))) check(false, browser.logs.join('\n'));
} finally {
  await browser.close();
}
console.log(failed ? 'test-mind: FAILED' : 'test-mind: all checks passed');
process.exit(failed ? 1 : 0);
