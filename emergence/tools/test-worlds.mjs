#!/usr/bin/env node
// Checks Act IV's choreography without a GPU: the sun clears the limb on cue, the flare peaks at
// t = 8 s, the orbit is smooth into sandbox mode and every sunrise recurs.  node tools/test-worlds.mjs [-v]
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const window = {};
const context = vm.createContext({ window, Float32Array, Math });
for (const file of ['src/core/util.js', 'src/scenes/worlds.js']) {
  vm.runInContext(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), context, { filename: file });
}
const scene = window.EM.scenes.get('worlds');
const { v3, mulberry32 } = window.EM.util;
const verbose = process.argv.includes('-v');
let failures = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures++; };

// flare brightness as the eye sees it: lens strength times the sun colour that reaches the camera
const flare = (t) => { const p = scene.probe(t); return p.look.flare * Math.max(...p.sun.color.map((c) => c ** 0.8)); };
const lit = (t) => Math.max(...scene.probe(t).sun.color);

check([0, 2, 4, 6, 7].every((t) => lit(t) === 0), 'sun fully hidden until t = 7 s');
check(lit(7.6) > 0 && lit(8.2) > 0.3, 'sun clears the limb between 7.6 s and 8.2 s');
let peak = 0;
for (let t = 6; t <= 12; t += 1 / 60) if (flare(t) > flare(peak)) peak = t;
check(Math.abs(peak - 8) <= 0.15, `flare peaks at t = ${peak.toFixed(2)} s (cue: 8.00)`);

let monotone = true, finite = true, worst = 0, previous = scene.probe(0);
for (let i = 1; i <= 600 * 30; i++) {
  const t = i / 30, p = scene.probe(t);
  if (p.angle < previous.angle) monotone = false;
  if (![...p.cam.pos, ...p.cam.right, ...p.cam.up, ...p.cam.shift].every(Number.isFinite)) finite = false;
  worst = Math.max(worst, v3.len(v3.sub(p.cam.pos, previous.cam.pos)) * 30);
  previous = p;
}
check(monotone, 'orbit angle never reverses (10 minutes)');
check(finite, 'camera basis stays finite (10 minutes)');
check(worst < 1.2, `fastest camera speed ${worst.toFixed(2)} radii/s, no jumps`);
const speed = (t) => (scene.probe(t + 1e-3).angle - scene.probe(t - 1e-3).angle) / 2e-3;
check(Math.abs(speed(15.99) - speed(16.01)) < 0.3, `no velocity jump entering sandbox (${speed(15.99).toFixed(1)} -> ${speed(16.01).toFixed(1)} deg/s)`);

const sunrises = [];
for (let t = 0.1, was = lit(0); t < 600; t += 0.1) {
  const now = lit(t);
  if (was === 0 && now > 0) sunrises.push(t);
  was = now;
}
check(sunrises.length >= 4, `sunrise recurs: ${sunrises.length} in 10 minutes`);

const layout = scene.layout(mulberry32(1));
const angle = (a, b) => (Math.acos(Math.max(-1, Math.min(1, v3.dot(a, b)))) * 180) / Math.PI;
const storms = layout.storms;
let closest = 180;
storms.forEach((a, i) => storms.slice(i + 1).forEach((b) => { closest = Math.min(closest, angle(a.at, b.at) - ((a.radius + b.radius) * 180 / Math.PI) * 0.7); }));
check(closest > 0, `storms do not sit on top of each other (margin ${closest.toFixed(0)} deg)`);

if (verbose) {
  const lat = (p) => (Math.asin(v3.dot(p, layout.axis)) * 180) / Math.PI;
  storms.forEach((s, i) => console.log(`storm ${i}: lat ${lat(s.at).toFixed(0)}, kind ${s.kind}`));
  for (let i = 0; i < 6; i++) console.log(`land ${i}: lat ${lat(layout.land.slice(i * 4, i * 4 + 3)).toFixed(0)}`);
  for (const t of [0, 4, 7.2, 7.6, 8, 8.4, 9, 10, 13, 16, 30]) {
    const p = scene.probe(t);
    console.log(`t=${t}: angle ${p.angle.toFixed(1)} elevation ${p.sun.elevation.toFixed(2)} sun [${p.sun.color.map((c) => c.toFixed(2))}] flare ${flare(t).toFixed(2)} exposure ${p.look.exposure.toFixed(2)}`);
  }
}
process.exit(failures ? 1 : 0);
