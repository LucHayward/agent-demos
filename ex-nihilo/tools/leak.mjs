// Does anything a visitor does in explore mode change the film afterwards? For each act: play it to a moment, then explore it with every
// slider at an end and every button pressed, then play it again to the same moment and compare the two pictures.
//   node tools/leak.mjs [scene] [--q=2] [--t=6] [--out=dir]
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { open } from './session.mjs';
import { parseArgs, ROOT } from './build.mjs';

const a = parseArgs(process.argv.slice(2)), all = ['web', 'galaxy', 'hole', 'planet', 'land', 'life', 'nerve', 'chip', 'mind'];
const out = resolve(a.out || join(ROOT, '.work/leak')), ids = a._[0] ? a._[0].split(',') : all; mkdirSync(out, { recursive: true });
let failed = 0;
for (const id of ids) {
  const s = await open({ only: id, w: 640, h: 290, q: +(a.q ?? 2), quiet: true }), t = +(a.t ?? 6);
  const film = async name => {
    await s.b.eval(`(E.frame = 0, E.devAPI.open('${id}', { w: 640, h: 290, q: ${+(a.q ?? 2)} }))`); await s.b.eval(`E.devAPI.to(${t})`);
    const f = join(out, `${id}-${name}.png`); writeFileSync(f, Buffer.from((await s.b.eval(`E.canvas.toDataURL('image/png')`)).split(',')[1], 'base64')); return f;
  };
  const differ = (x, y) => { try { execFileSync('magick', ['compare', '-metric', 'RMSE', x, y, 'null:'], { stdio: 'pipe' }); return 0; } catch (e) { return +(/\(([\d.e-]+)\)/.exec(String(e.stderr)) || [0, NaN])[1]; } };
  try {
    const first = await film('1-first'), again = await film('2-again'), noise = differ(first, again);
    await s.b.eval(`(async () => {
      const x = E.byId['${id}']; await E.devAPI.open('${id}', { w: 640, h: 290, part: 'free' }); await E.devAPI.to(0.5);
      for (const c of x.controls || []) x.c[c.id] = Math.abs(c.max - c.value) > Math.abs(c.min - c.value) ? c.max : c.min;
      await E.devAPI.to(1); for (const b of x.actions || []) { b.run(); await E.devAPI.to(E.devAPI.state.t + 0.2); }
      Object.assign(E.input, { yaw: 1, pitch: 0.4, zoom: 2, tzoom: 2 }); await E.devAPI.to(E.devAPI.state.t + 1);
    })()`);
    const after = await film('3-after'), change = differ(first, after), ok = change <= Math.max(2 * noise, 0.004);
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(7)} film after exploring differs by ${(100 * change).toFixed(3)}% of full scale; two plain runs differ by ${(100 * noise).toFixed(3)}%${s.bad ? '  (errors were logged)' : ''}`);
  } catch (e) { failed++; console.log(`FAIL  ${id}: ${e.message || e}`); } finally { await s.cleanup(); }
}
process.exit(failed ? 1 : 0);
