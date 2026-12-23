#!/usr/bin/env node
// Headless checks for Act I, reading the particle state back from the GPU:
// bang at exactly t = 2 s, no NaN/Inf, replay after reset is bit-identical, and the disc settles.
//   node tools/test-ignition.mjs
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { launch } from './cdp.mjs';
import { ROOT } from './build.mjs';

const browser = await launch({ width: 640, height: 360 });
const inPage = async () => {
  const G = EM.G, gl = G.gl;
  const inst = EM.scenes.get('ignition').create(G, { width: 640, height: 360, rng: () => () => 0.5 });
  const input = { x: 0.5, y: 0.5, dx: 0, dy: 0, down: false, pressed: false, released: false, wheel: 0, active: false };
  const step = (i) => inst.update({ t: i / 60, T: i / 60, dt: 1 / 60, frame: i, duration: 16, mode: 'show', audio: {}, input });
  const read = () => {
    const tex = inst.debug()[0].tex, out = new Float32Array(tex.w * tex.h * 4), fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.tex, 0);
    gl.readPixels(0, 0, tex.w, tex.h, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    return out;
  };
  const stats = (a) => {
    let bad = 0, max = 0, sum = 0;
    const n = a.length / 4, hist = new Array(14).fill(0);
    for (let i = 0; i < a.length; i += 4) {
      const x = a[i], y = a[i + 1], z = a[i + 2];
      if (!Number.isFinite(x + y + z + a[i + 3])) { bad++; continue; }
      const r = Math.hypot(x, y, z), rc = Math.hypot(x, z);
      max = Math.max(max, r);
      sum += r;
      if (rc < 0.7) hist[Math.floor(rc / 0.05)]++;
    }
    return { particles: n, nonFinite: bad, meanRadius: +(sum / n).toFixed(3), maxRadius: +max.toFixed(2), innerHist: hist };
  };
  const at = (frames) => { inst.reset(); for (let i = 0; i < frames; i++) step(i); return read(); };
  const report = {};
  report['t=2.000 (before)'] = stats(at(119));
  report['t=2.017 (after bang)'] = stats(at(121));
  const first = at(480), again = at(480);
  let diff = 0;
  for (let i = 0; i < first.length; i++) if (first[i] !== again[i]) diff++;
  report['replay differences at t=8'] = diff;
  report['t=8'] = stats(first);
  report['t=16'] = stats(at(960));
  inst.dispose();
  return report;
};
try {
  await browser.goto(`${pathToFileURL(join(ROOT, 'dev.html')).href}?harness=1&only=ignition`);
  await browser.eval('new Promise((r) => { const w = () => (window.EM && EM.harness ? r() : setTimeout(w, 20)); w(); })');
  await browser.eval('EM.harness.ready');
  console.log(JSON.stringify(await browser.eval(`(${inPage.toString()})()`, { timeout: 600000 })));
  const errors = await browser.eval('EM.harness.errors');
  if (errors.length) console.log(errors.filter((e) => !e.includes('music')).join('\n'));
} finally {
  await browser.close();
}
