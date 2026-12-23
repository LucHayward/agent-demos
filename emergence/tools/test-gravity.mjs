#!/usr/bin/env node
// Physics checks for Act II.  node tools/test-gravity.mjs [--cpu-only]
// CPU: the galaxy-centre integrator (conservation laws, show timing).
// GPU: the star leapfrog in headless Chrome (disks stay in equilibrium, nothing blows up).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { launch } from './cdp.mjs';
import { ROOT } from './build.mjs';

const sandbox = { window: {}, Math, Float32Array };
vm.createContext(sandbox);
for (const file of ['src/core/util.js', 'src/scenes/gravity.js']) {
  vm.runInContext(readFileSync(join(ROOT, file), 'utf8'), sandbox, { filename: file });
}
const { PHYS, encounter, stepCores, pairPull } = sandbox.window.EM.scenes.get('gravity').physics;

let failures = 0;
const check = (ok, name, detail) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}  (${detail})`);
  if (!ok) failures++;
};
const sep = (c) => Math.hypot(...[0, 1, 2].map((k) => c[0].x[k] - c[1].x[k]));
const momentum = (c) => [0, 1, 2].map((k) => c[0].m * c[0].v[k] + c[1].m * c[1].v[k]);

// Pair potential: minus the integral of the pull from d to infinity (Simpson, with the 1/(s+a) tail).
function potential(d) {
  const far = 400, n = 4000, lo = Math.log(d), h = (Math.log(far) - lo) / n;
  let sum = 0;
  for (let i = 0; i <= n; i++) {
    const s = Math.exp(lo + i * h);
    sum += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * pairPull(s) * s;
  }
  return -(sum * h / 3 + 1 / (far + PHYS.halo));
}
const energy = (c) => {
  const kinetic = c.reduce((e, b) => e + 0.5 * b.m * b.v.reduce((s, q) => s + q * q, 0), 0);
  return kinetic + c[0].m * c[1].m * potential(sep(c));
};

// 1. Without friction the leapfrog must conserve energy through two close passages.
{
  const cores = encounter();
  const e0 = energy(cores);
  let worst = 0;
  for (let i = 1; i <= 60 * 30; i++) {
    stepCores(cores, PHYS.dt, false);
    if (i % 30 === 0) worst = Math.max(worst, Math.abs(energy(cores) - e0));
  }
  const scale = Math.abs(cores[0].m * cores[1].m * potential(1));
  check(worst / scale < 0.002, 'energy conserved without friction (30 s)', `drift ${(100 * worst / scale).toFixed(3)} % of binding energy`);
}

// 2. Friction is equal and opposite: total momentum stays put while orbital energy drains away.
{
  const cores = encounter();
  const p0 = momentum(cores), e0 = energy(cores);
  const events = [];
  let previous = sep(cores), falling = true, at16 = 0, merged = null;
  for (let i = 1; i <= 60 * 25; i++) {
    stepCores(cores, PHYS.dt);
    const d = sep(cores), t = i / 60;
    if (falling && d > previous) { events.push([t, previous]); falling = false; }
    else if (!falling && d < previous) falling = true;
    previous = d;
    if (i === 60 * 16) at16 = d;
    if (merged === null && d < 0.09) merged = t;
  }
  const drift = Math.hypot(...momentum(cores).map((q, k) => q - p0[k]));
  check(drift < 1e-9, 'momentum conserved with friction', `|dp| = ${drift.toExponential(1)}`);
  check(energy(cores) < e0, 'friction drains orbital energy', `${e0.toFixed(3)} -> ${energy(cores).toFixed(3)}`);
  const [first, second] = events;
  check(first && first[0] > 4.8 && first[0] < 5.3, 'first close passage near t = 5 s', first ? `t = ${first[0].toFixed(2)} s, d = ${first[1].toFixed(2)}` : 'none');
  check(second && second[0] > 14 && second[0] < 16, 'second passage inside the act', second ? `t = ${second[0].toFixed(2)} s, d = ${second[1].toFixed(2)}` : 'none');
  check(at16 > 0.2 && at16 < 1.0, 'two nuclei, merger under way at t = 16 s', `separation ${at16.toFixed(2)}`);
  check(merged !== null && merged < 22, 'nuclei coalesce soon after', merged === null ? 'never' : `t = ${merged.toFixed(1)} s`);
}

// 3. The GPU star integrator.
if (!process.argv.includes('--cpu-only')) {
  const browser = await launch({ width: 640, height: 360 });
  try {
    await browser.goto(`${pathToFileURL(join(ROOT, 'dev.html')).href}?harness=1&only=gravity`);
    await browser.eval('new Promise((r) => { const w = () => (window.EM && EM.harness ? r() : setTimeout(w, 20)); w(); })');
    await browser.eval('EM.harness.ready');
    const r = await browser.eval(`(async () => {
      const G = EM.G, def = EM.scenes.get('gravity');
      const inst = def.create(G, { width: 640, height: 360, rng: (s = 0) => EM.util.mulberry32(1234 + s) });
      const input = { x: 0.5, y: 0.5, down: false, pressed: false, released: false, wheel: 0, active: false };
      const tex = () => inst.debug()[0].tex;
      // read a whole row block of the position texture through a scratch framebuffer
      const gl = G.gl, fbo = gl.createFramebuffer();
      const read = (row, rows) => {
        const out = new Float32Array(1024 * rows * 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex().tex, 0);
        gl.readPixels(0, row, 1024, rows, gl.RGBA, gl.FLOAT, out);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        return out;
      };
      const before = read(0, 614);
      let step = 0;
      const run = async (seconds) => {
        for (const end = Math.round(seconds * 60); step < end; step++) {
          inst.update({ t: step / 60, T: 0, dt: 1 / 60, frame: step, duration: 16, mode: 'show', input, audio: {} });
          if (step % 30 === 0) { read(0, 1); await new Promise((res) => setTimeout(res)); }
        }
      };
      await run(2);
      const after = read(0, 614);
      // galaxy A's centre at 2 s, from the same integrator
      const cores = def.physics.encounter();
      const all = [cores[0], cores[1]];
      const c0 = cores[0].x.slice();
      for (let i = 0; i < 120; i++) def.physics.stepCores(all, 1 / 60);
      const change = [];
      for (let id = Math.ceil(0.13 * 614 * 1024); id < 0.43 * 614 * 1024; id += 97) {   // old disk stars
        const k = id * 4;
        const r0 = Math.hypot(before[k] - c0[0], before[k + 1] - c0[1], before[k + 2] - c0[2]);
        const r1 = Math.hypot(after[k] - all[0].x[0], after[k + 1] - all[0].x[1], after[k + 2] - all[0].x[2]);
        if (r0 > 0.15 && r0 < 0.8) change.push(Math.abs(r1 - r0) / r0);
      }
      change.sort((a, b) => a - b);
      await run(16);
      const end = read(0, 1024);
      let bad = 0, far = 0, max = 0;
      for (let k = 0; k < end.length; k += 4) {
        if (!Number.isFinite(end[k] + end[k + 1] + end[k + 2])) bad++;
        else {
          const d = Math.hypot(end[k], end[k + 1], end[k + 2]);
          max = Math.max(max, d);
          if (d > 8) far++;
        }
      }
      return { n: change.length, median: change[change.length >> 1], p90: change[Math.floor(change.length * 0.9)], bad, far: far / (end.length / 4), max };
    })()`, { timeout: 600000 });
    check(r.median < 0.08 && r.p90 < 0.2, 'disk stays in equilibrium before the encounter (2 s)', `${r.n} stars: median radius change ${(100 * r.median).toFixed(1)} %, p90 ${(100 * r.p90).toFixed(1)} %`);
    check(r.bad === 0, 'no NaN or infinite stars after 16 s', `${r.bad} of 1,048,576`);
    // Tidal debris travels far, but nothing can outrun about 3 length units per time unit.
    check(r.max < 48, 'no runaway stars', `farthest ${r.max.toFixed(1)} units, ${(100 * r.far).toFixed(1)} % of stars beyond 8 (tidal debris)`);
  } finally {
    await browser.close();
  }
}

console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
