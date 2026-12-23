#!/usr/bin/env node
// Headless checks for Act VI: it opens on grown filaments, replays bit for bit, draws the rail map
// on cue, frees every GPU object, and is rebuilt when the window changes shape.
//   node tools/test-life.mjs [-v]
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';
import { ROOT } from './build.mjs';

const verbose = process.argv.includes('-v');
let failures = 0;
const report = (results) => {
  for (const [ok, what] of results) {
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) failures++;
  }
};

// Drives a scene instance directly, reading its trail map back from the GPU.
const inScene = () => {
  const G = EM.G, gl = G.gl, def = EM.scenes.get('life');
  const results = [], check = (ok, what) => results.push([!!ok, what]);

  const live = {};
  for (const kind of ['Texture', 'Framebuffer', 'Program', 'Shader', 'Buffer', 'Renderbuffer', 'VertexArray']) {
    const set = (live[kind] = new Set());
    const make = gl[`create${kind}`].bind(gl), drop = gl[`delete${kind}`].bind(gl);
    gl[`create${kind}`] = (...a) => { const o = make(...a); set.add(o); return o; };
    gl[`delete${kind}`] = (o) => { set.delete(o); drop(o); };
  }
  const count = () => Object.entries(live).filter(([, s]) => s.size).map(([k, s]) => `${s.size} ${k}`).join(', ');

  const seed = EM.util.hashString('life');
  const env = { width: 1920, height: 1080, rng: (salt = 0) => EM.util.mulberry32(seed + salt * 7919) };
  const input = { x: 0.5, y: 0.5, dx: 0, dy: 0, down: false, pressed: false, released: false, wheel: 0, active: false };
  const audio = { kick: 0, snare: 0, hat: 0, beat: 0, beatPhase: 0, bar: 0, energy: 0 };
  const ctx = (t) => ({ t, T: 82 + t, dt: 1 / 60, frame: Math.round(t * 60), duration: 16, mode: 'show', audio, input });

  const t0 = performance.now();
  const inst = def.create(G, env);
  const trail = () => G.read(inst.debug()[0].tex);
  const opening = trail();
  const createMs = performance.now() - t0;
  check(createMs < 1500, `create() with its pre-run takes ${createMs.toFixed(0)} ms (limit 1500)`);
  check(inst.stats().some((s) => s.includes('2,097,152')), '2,097,152 agents');

  // Filaments from frame one: thin structure in every quarter of the picture, not dots or a solid blob.
  const tex = inst.debug()[0].tex;
  const coverage = (data) => {
    let mean = 0, bad = 0;
    for (let i = 0; i < data.length; i += 4) {
      const v = data[i] + data[i + 1] + data[i + 2];
      if (Number.isFinite(v)) mean += v; else bad++;
    }
    mean /= data.length / 4;
    const quarters = [0, 0, 0, 0];
    for (let y = 0; y < tex.h; y++) {
      for (let x = 0; x < tex.w; x++) {
        const i = (y * tex.w + x) * 4;
        if (data[i] + data[i + 1] + data[i + 2] > mean) quarters[(x < tex.w / 2 ? 0 : 1) + (y < tex.h / 2 ? 0 : 2)] += 4 / (tex.w * tex.h);
      }
    }
    return { quarters, bad };
  };
  const at0 = coverage(opening);
  check(at0.quarters.every((q) => q > 0.04 && q < 0.5), `opens on filaments: share of each quarter above mean trail ${at0.quarters.map((q) => q.toFixed(2)).join(' ')}`);

  const same = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const step = (from, to) => { for (let i = from; i < to; i++) inst.update(ctx(i / 60)); };
  inst.reset();
  check(same(opening, trail()), 'reset() returns to the opening exactly');
  step(0, 180);
  const first = trail();
  inst.reset();
  step(0, 180);
  check(same(first, trail()), 'replaying 3 s is bit-identical');

  // The rail map: count near-white pixels before the reveal and after the lines are drawn.
  const dst = G.target(1920, 1080, { format: 'rgba16f' });
  const white = () => {
    G.clear(dst);
    inst.render(dst, ctx(time));
    const data = G.read(dst);
    let n = 0;
    for (let i = 0; i < data.length; i += 4) if (Math.min(data[i], data[i + 1], data[i + 2]) > 0.85) n++;
    return n;
  };
  let time = 12;
  step(180, 720);
  const before = white();
  time = 14.5;
  step(720, 870);
  const after = white();
  check(after - before > 6000, `rail lines and headline appear between 12 s and 14.5 s (white pixels ${before} -> ${after})`);
  check(coverage(trail()).bad === 0, 'trail map stays finite');

  inst.debug();   // the x-ray view allocates on demand; it must be freed too
  inst.dispose();
  dst.dispose();
  check(count() === '', `dispose() frees every GPU object${count() ? ` (left: ${count()})` : ''}`);

  check(def.math.includes('\\alpha_{\\mathrm{turn}}\\,\\mathrm{steer}('), 'title card states the steering rule');
  check(def.fixedAspect === true, 'fixedAspect is set');
  return results;
};

const browser = await launch({ width: 1280, height: 720 });
try {
  await browser.goto(`${pathToFileURL(join(ROOT, 'dev.html')).href}?harness=1&only=life`);
  await browser.eval('new Promise((r) => { const w = () => (window.EM && EM.harness ? r() : setTimeout(w, 20)); w(); })');
  await browser.eval('EM.harness.ready');
  report(await browser.eval(`(${inScene.toString()})()`, { timeout: 600000 }));

  // Through the engine: a window that changes shape gets a new trail map of the same shape.
  await browser.eval(`(() => {
    const def = EM.scenes.get('life'), create = def.create;
    window.made = []; window.freed = 0;
    def.create = (G, env) => {
      made.push(env.width + 'x' + env.height);
      const inst = create(G, env), dispose = inst.dispose;
      inst.dispose = () => { freed++; dispose(); };
      return inst;
    };
  })()`);
  await browser.eval(`EM.harness.goto('life', 0.5).then(() => 0)`, { timeout: 600000 });
  await browser.page('Emulation.setDeviceMetricsOverride', { width: 720, height: 1280, deviceScaleFactor: 1, mobile: false });
  await browser.eval(`EM.harness.goto('life', 0.5).then(() => 0)`, { timeout: 600000 });
  const { made, freed } = await browser.eval('({ made, freed })');
  report([[made.join() === '1280x720,720x1280' && freed === 1, `rebuilt after an aspect change (created ${made.join(', ')}; disposed ${freed})`]]);

  // Sandbox: past the first meal and into the next layout.
  await browser.page('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  const t0 = Date.now();
  await browser.eval(`EM.harness.goto('life', 45, { mode: 'sandbox', hud: true, xray: true }).then(() => 0)`, { timeout: 600000 });
  if (verbose) console.log(`     45 s of sandbox in ${((Date.now() - t0) / 1000).toFixed(1)} s`);

  const errors = await browser.eval('EM.harness.errors');
  const logs = [...new Set([...browser.logs, ...errors])].filter((l) => !/music\.js|ERR_FILE_NOT_FOUND/.test(l));
  report([[logs.length === 0, `no errors or warnings${logs.length ? `: ${logs.slice(0, 5).join(' | ').slice(0, 600)}` : ''}`]]);
} finally {
  await browser.close();
}
process.exit(failures ? 1 : 0);
