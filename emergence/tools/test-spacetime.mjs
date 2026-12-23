#!/usr/bin/env node
// Checks Act III's physics against textbook results, then measures the shadow on a rendered frame.
//   node tools/test-spacetime.mjs [--cpu]     (--cpu skips the headless Chrome part)
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const window = {};
const context = vm.createContext({ window, Float32Array, Math });
for (const file of ['src/core/util.js', 'src/scenes/spacetime.js']) {
  if (file.includes('spacetime')) window.EM.scene = () => {};
  vm.runInContext(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), context, { filename: file });
}
const { sweepAngle, shadowAngle, planckRGB, buildTables, B_CRIT, FWD_N, INV_N } = window.EM.spacetimeLab;
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

// the viewing angle that separates captured from escaping rays, found by bisection
function criticalAngle(R) {
  let lo = 1e-9, hi = Math.PI / 2;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (sweepAngle(mid, R) === Infinity) lo = mid; else hi = mid;
  }
  return hi;
}
const impact = (alpha, R) => (R * Math.sin(alpha)) / Math.sqrt(1 - 1 / R);

for (const R of [5, 10.5, 25, 31]) {
  const b = impact(criticalAngle(R), R);
  const err = Math.abs(b / B_CRIT - 1);
  check(err < 1e-5, `R = ${R}: rays are captured below b = ${b.toFixed(7)} (3√3/2 = ${B_CRIT.toFixed(7)})`);
  check(Math.abs(shadowAngle(R) / criticalAngle(R) - 1) < 1e-5, `R = ${R}: Synge shadow angle matches the integrator`);
}

// weak-field bending, against the series 2/b + 15π/16b² + 16/3b³ (rs = 1)
for (const b of [30, 100]) {
  const R = 1e6, alpha = Math.asin((b * Math.sqrt(1 - 1 / R)) / R);
  const bend = sweepAngle(alpha, R) - (Math.PI - alpha);
  const series = 2 / b + (15 * Math.PI) / (16 * b * b) + 16 / (3 * b ** 3);
  check(Math.abs(bend - series) < 5e-5, `b = ${b}: bending ${bend.toFixed(6)} rad, series ${series.toFixed(6)}`);
}

// the step size the shader uses, against a 30x finer one
let worst = 0;
for (const R of [10.5, 25]) {
  const aC = shadowAngle(R);
  for (let i = 0; i < 400; i++) {
    const alpha = aC + 1e-3 + (Math.PI - aC - 2e-3) * (i / 399) ** 2;
    worst = Math.max(worst, Math.abs(sweepAngle(alpha, R) - sweepAngle(alpha, R, 0.004, 0.02)));
  }
}
check(worst < 1e-4, `adaptive RK4 step: worst deflection error ${worst.toExponential(1)} rad`);

// the inverse table that places the star images: look alpha up, integrate it, compare
{
  const R = 25, fwd = new Float32Array(FWD_N * 4), inv = new Float32Array(INV_N * 4);
  buildTables(R, fwd, inv);
  const pixel = (2 * Math.tan((37 * Math.PI) / 360)) / 1080;      // rad per pixel at 1080p
  let off = 0;
  for (let phi = 0.4; phi < 5.5; phi += 0.05) {
    const x = (phi / (2 * Math.PI)) * (INV_N - 1), j = Math.floor(x);
    const alpha = inv[j * 4] + (inv[j * 4 + 4] - inv[j * 4]) * (x - j);
    let lo = shadowAngle(R), hi = Math.PI;                        // exact answer by bisection
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (sweepAngle(mid, R) > phi) lo = mid; else hi = mid;
    }
    off = Math.max(off, Math.abs(alpha - hi) / pixel);
  }
  check(off < 0.25, `star images: worst position error ${off.toFixed(3)} px at 1080p`);
}

const cool = planckRGB(2000), white = planckRGB(6500), hot = planckRGB(15000);
check(cool[0] > cool[1] && cool[1] > cool[2], `2000 K is orange (${cool.map((c) => c.toFixed(2))})`);
check(white.every((c) => Math.abs(c - 1) < 0.1), `6500 K is near white (${white.map((c) => c.toFixed(2))})`);
check(hot[2] > hot[1] && hot[1] > hot[0], `15000 K is blue (${hot.map((c) => c.toFixed(2))})`);

// end to end: render real frames and find where the black shadow stops
if (!process.argv.includes('--cpu')) {
  const { launch } = await import('./cdp.mjs');
  const url = new URL('../dev.html', import.meta.url).href + '?harness=1&only=spacetime';
  const W = 1280, H = 720;
  const browser = await launch({ width: W, height: H });
  try {
    await browser.goto(url);
    await browser.eval('new Promise((r) => { const w = () => (window.EM && EM.harness ? r() : setTimeout(w, 20)); w(); })');
    await browser.eval('EM.harness.ready');
    await browser.eval(`(() => { const def = EM.scenes.get('spacetime'), create = def.create;
      def.create = function (G, env) { return (window.__inst = create.call(this, G, env)); }; })()`);
    for (const t of [9, 12]) {
      await browser.eval(`EM.harness.goto('spacetime', ${t}, {})`, { timeout: 600000 });
      const m = await browser.eval(`(() => {
        const G = EM.G, gl = G.gl, inst = window.__inst, W = ${W}, H = ${H};
        const dst = G.target(W, H, { format: 'rgba16f' });
        inst.render(dst, { t: ${t}, audio: { kick: 0 }, input: {} });
        const px = new Float32Array(W * H * 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, px);
        dst.dispose();
        const v = inst.view(), R = Math.hypot(...v.pos);
        const aC = Math.asin((1.5 * Math.sqrt(3) * Math.sqrt(1 - 1 / R)) / R);
        const expect = (Math.tan(aC) / v.tan[1]) * (H / 2);           // shadow radius in pixels
        const cx = (0.5 - 0.5 * v.shift[0]) * W, cy = (0.5 - 0.5 * v.shift[1]) * H;
        const ring = [];                                              // the top quarter of the rim
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const dx = x + 0.5 - cx, dy = y + 0.5 - cy, r = Math.hypot(dx, dy);
          if (r < expect - 15 || r > expect + 6 || Math.abs(dx) > dy) continue;
          const i = 4 * (y * W + x);
          ring.push([r, Math.max(px[i], px[i + 1], px[i + 2]) > 1e-6]);
        }
        // the radius that best splits black pixels from lit ones
        ring.sort((a, b) => a[0] - b[0]);
        let wrong = ring.filter((p) => !p[1]).length, best = wrong, edge = ring[0][0];
        for (let i = 0; i < ring.length; i++) {
          wrong += ring[i][1] ? 1 : -1;
          if (wrong < best) { best = wrong; edge = (ring[i][0] + (ring[i + 1] || ring[i])[0]) / 2; }
        }
        return { R, expect, edge: edge + 0.7, pixels: ring.length, wrong: best };   // 0.7: pixel filter radius
      })()`, { timeout: 600000 });
      const err = m.edge - m.expect;
      check(Math.abs(err) < 0.1 && m.wrong < 0.02 * m.pixels,            // the HUD quotes 0.1 px
        `frame t = ${t} (R = ${m.R.toFixed(1)}): shadow radius ${m.edge.toFixed(2)} px, b_c predicts ${m.expect.toFixed(2)} px (${(100 * err / m.expect).toFixed(2)} %, ${m.wrong}/${m.pixels} pixels off)`);
    }
    const errors = await browser.eval('EM.harness.errors');
    check(!errors.length, `no page errors ${errors.join(' | ')}`);
  } finally {
    await browser.close();
  }
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
