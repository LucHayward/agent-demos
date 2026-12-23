#!/usr/bin/env node
// Measures Act V: create() time, residual divergence, per-stage time and frame time.
//   node tools/test-flow.mjs [--t=10] [--w=1920] [--h=1080] [--sweep]
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';
import { ROOT } from './build.mjs';

const flags = Object.fromEntries(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, '').split('=');
  return [k, v ?? true];
}));
const width = +(flags.w || 1920), height = +(flags.h || 1080), t = +(flags.t || 10);

const browser = await launch({ width, height });
try {
  await browser.goto(`${pathToFileURL(join(ROOT, 'dev.html')).href}?harness=1&only=flow`);
  await browser.eval('new Promise((r) => { const w = () => (window.EM && EM.harness ? r() : setTimeout(w, 20)); w(); })');
  await browser.eval('EM.harness.ready');
  // first create in a fresh page: shader compiles, canvas glyphs and the 75-step pre-roll
  const createMs = await browser.eval(`(() => {
    const t0 = performance.now();
    const env = { width: ${width}, height: ${height}, rng: (s = 0) => EM.util.mulberry32(s) };
    const inst = EM.scenes.get('flow').create(EM.G, env);
    EM.flowProbe.bench('dye', 0);    // one-texel readback waits for the pre-roll's GPU work
    const ms = performance.now() - t0;
    inst.dispose();
    return ms;
  })()`);
  console.log(`create() ${createMs.toFixed(0)} ms`);
  const seekStart = Date.now();
  await browser.eval(`EM.harness.goto('flow', ${t}).then(() => 0)`, { timeout: 600000 });
  console.log(`seek 0 → ${t}s (${Math.round(t * 60)} steps, incl. create) ${((Date.now() - seekStart) / 1000).toFixed(1)} s`);
  const created = await browser.eval('EM.flowProbe.measure()');
  const show = (m) => `rms ∇·u ${m.divPre.rms.toExponential(2)} → ${m.divPost.rms.toExponential(2)} /s`
    + ` (max ${m.divPost.max.toExponential(1)}), ${(m.divPre.rms / m.divPost.rms).toFixed(0)}× reduction`;
  console.log(`grid ${created.grid.join('×')}, dye ${created.dye.join('×')}, non-finite velocity texels: ${created.nan}`);
  console.log(`|u| rms ${created.u.rms.toFixed(0)}/${created.v.rms.toFixed(0)} cells/s, max ${created.u.max.toFixed(0)};`
    + ` pressure rms ${created.p.rms.toFixed(0)} max ${created.p.max.toFixed(0)}; curl rms ${created.curl.rms.toFixed(1)} max ${created.curl.max.toFixed(0)}`);
  console.log(`t=${t}s  ${show(created)}`);

  const settings = flags.sweep
    ? [[1, 2, 1, 8], [1, 2, 2, 8], [1, 3, 3, 8], [2, 2, 2, 8], [3, 3, 3, 16]]
    : [null];
  for (const s of settings) {
    if (s) await browser.eval(`Object.assign(EM.flowProbe.cfg, { vcycles: ${s[0]}, pre: ${s[1]}, post: ${s[2]}, coarse: ${s[3]} })`);
    const r = await browser.eval(`(async () => {
      await EM.harness.goto('flow', ${t});
      const G = EM.G, dst = G.target(${width}, ${height}, { format: 'rgba16f' });
      // other programs may be using the GPU, so take the best of five batches
      const time = (stage, n) => {
        EM.flowProbe.bench(stage, 1, dst);
        let best = Infinity;
        for (let i = 0; i < 5; i++) { const t0 = performance.now(); EM.flowProbe.bench(stage, n, dst); best = Math.min(best, (performance.now() - t0) / n); }
        return best;
      };
      const m = EM.flowProbe.measure();
      await EM.harness.goto('flow', ${t});
      const stages = {};
      for (const k of ['velocity', 'pressure', 'dye', 'tracers', 'render']) stages[k] = time(k, 20);
      let frame = Infinity;
      for (let i = 0; i < 4; i++) frame = Math.min(frame, await EM.harness.perf('flow', ${t}, 60));
      dst.dispose();
      return { m, stages, frame };
    })()`, { timeout: 600000 });
    const stages = Object.entries(r.stages).map(([k, v]) => `${k} ${v.toFixed(2)}`).join(', ');
    console.log(`${s ? `V(${s[1]},${s[2]})×${s[0]} coarse ${s[3]}: ${show(r.m)}\n  ` : ''}ms: ${stages} | full frame ${r.frame.toFixed(2)}`);
  }
  const errors = await browser.eval('EM.harness.errors');
  const logs = [...new Set([...browser.logs, ...errors])].filter((l) => !/music\.js|ERR_FILE_NOT_FOUND/.test(l));
  if (logs.length) console.log(logs.slice(0, 10).join('\n'));
} finally {
  await browser.close();
}
