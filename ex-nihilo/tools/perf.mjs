// GPU cost of a scene, alone on the GPU. 'playback' is frames back to back; 'wall' waits for each one and reads higher.
//   node tools/perf.mjs hole --t=4,14,24 [--q=1,2,3] [--w=1920]
import { open } from './session.mjs';
import { parseArgs } from './build.mjs';
const a = parseArgs(process.argv.slice(2)), ids = a._[0].split(','), w = +(a.w || 1920), h = Math.round(w / 2.2 / 2) * 2;
const rows = []; let bad = false;
for (const q of String(a.q ?? '2').split(',').map(Number)) for (const id of ids) {
  const s = await open({ only: id, w, h, q, exclusive: true });
  try {
    await s.b.eval(`E.devAPI.open('${id}', { w: ${w}, h: ${h}, q: ${q}, part: '${a.part || 'main'}', res: ${+(a.res || 1)} })`);
    for (const t of String(a.t || '4').split(',').map(Number)) {
      await s.b.eval(`E.devAPI.to(${t}, 30)`);
      const r = await s.b.eval(`E.devAPI.perf(${+(a.n || 40)})`);
      rows.push({ scene: id, q, t, size: `${w}x${h}`, 'playback ms': +r.batch.toFixed(2), 'wall ms': +r.wall.toFixed(2), 'wall p95': +r.wall95.toFixed(2), 'cpu ms': +r.cpu.toFixed(2), 'boot ms': s.bootMs });
    }
  } catch (e) { bad = true; console.error(String(e.message || e)); } finally { await s.cleanup(); bad ||= s.bad; }
}
console.table(rows);
process.exit(bad ? 1 : 0);
