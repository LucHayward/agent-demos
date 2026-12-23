#!/usr/bin/env node
// Headless checks for Act VIII, reading the particle state back from the GPU: no NaN/Inf, replay after reset is
// bit-identical, the word is formed by t = 6 s, everything has collapsed by t = 19.5 s, the pointer scatters the
// letters and they come back.
//   node tools/test-finale.mjs
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { launch } from './cdp.mjs';
import { ROOT } from './build.mjs';

const browser = await launch({ width: 640, height: 360 });
const inPage = async () => {
  const G = EM.G, gl = G.gl;
  const inst = EM.scenes.get('finale').create(G, { width: 1280, height: 720, rng: (s = 0) => EM.util.mulberry32(1234 + s) });
  const idle = { x: 0.5, y: 0.5, dx: 0, dy: 0, down: false, pressed: false, released: false, wheel: 0, active: false };
  let frame = 0;
  const step = (input = idle, mode = 'show') => {
    inst.update({ t: frame / 60, T: frame / 60, dt: 1 / 60, frame, duration: 20, mode, audio: {}, input });
    frame++;
  };
  const run = (seconds) => { inst.reset(); frame = 0; while (frame < Math.round(seconds * 60)) step(); };
  const read = (slot) => {
    const tex = inst.debug()[slot].tex, out = new Float32Array(tex.w * tex.h * 4), fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex.tex, 0);
    gl.readPixels(0, 0, tex.w, tex.h, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fbo);
    return out;
  };
  const count = 1048576, wordEnd = Math.round(count * 0.66);
  const summary = () => {
    const p = read(0);
    let bad = 0, far = 0, top = 0, lit = 0, inBox = 0;
    for (let i = 0; i < count; i++) {
      const x = p[i * 4], y = p[i * 4 + 1], z = p[i * 4 + 2], w = p[i * 4 + 3];
      if (!Number.isFinite(x + y + z + w)) { bad++; continue; }
      const r = Math.hypot(x, y);
      far = Math.max(far, r);
      if (w > 0.004) lit++;
      if (i < wordEnd) {
        top = Math.max(top, r);
        if (Math.abs(x) < 1.56 && Math.abs(y - 0.36) < 0.2) inBox++;       // the word's bounding box
      }
    }
    return { nonFinite: bad, lit, maxRadius: +far.toFixed(2), wordMaxRadius: +top.toFixed(3), wordInBox: +(inBox / wordEnd).toFixed(4) };
  };

  const report = {};
  for (const t of [0.2, 3, 6, 8.5, 19.5]) { run(t); report[`t=${t}`] = summary(); }
  run(7);
  const first = read(0);
  run(7);
  const again = read(0);
  let diff = 0;
  for (let i = 0; i < first.length; i++) if (first[i] !== again[i]) diff++;
  report['replay differences at t=7'] = diff;

  // drag the pointer through the word for half a second, then let go
  run(7);
  const pushed = () => {
    const o = read(1);
    let n = 0, max = 0;
    for (let i = 0; i < count; i++) {
      const d = Math.hypot(o[i * 4], o[i * 4 + 1]);
      if (d > 0.03) n++;
      max = Math.max(max, d);
    }
    return { displaced: n, maxDisplacement: +max.toFixed(3) };
  };
  for (let k = 0; k < 30; k++) step({ ...idle, x: 0.3 + 0.4 * (k / 29), y: 0.68, down: true, active: true }, 'sandbox');
  report['after drag'] = pushed();
  for (let k = 0; k < 180; k++) step(idle, 'sandbox');
  report['3 s after release'] = pushed();
  inst.dispose();
  report.glError = gl.getError();
  return report;
};
try {
  await browser.goto(`${pathToFileURL(join(ROOT, 'dev.html')).href}?harness=1&only=finale`);
  await browser.eval('new Promise((r) => { const w = () => (window.EM && EM.harness ? r() : setTimeout(w, 20)); w(); })');
  await browser.eval('EM.harness.ready');
  console.log(JSON.stringify(await browser.eval(`(${inPage.toString()})()`, { timeout: 600000 }), null, 1));
  const errors = await browser.eval('EM.harness.errors');
  if (errors.length) console.log(errors.filter((e) => !e.includes('music')).join('\n'));
} finally {
  await browser.close();
}
