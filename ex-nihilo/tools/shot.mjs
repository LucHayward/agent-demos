// Look at a scene. Simulates it from its start at 60 steps/s and saves a PNG at each requested time.
//   node tools/shot.mjs hole --t=2,8,14,20 [--q=2] [--w=1280 --h=582] [--part=main|free|coda|title] [--set=spin:0.5]
//                       [--burst=12,6,0.1]  six frames from t=12, 0.1 s apart (to judge motion)
//                       [--drag=0.6,0.2,1]  viewer yaw, pitch, zoom   [--out=dir] [--cols=3] [--crop=x,y,w,h (0..1)]
//   node tools/shot.mjs --tour=30,31,32,33      the real timeline with transitions (all scenes)
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { open } from './session.mjs';
import { parseArgs, ROOT } from './build.mjs';

const a = parseArgs(process.argv.slice(2)), id = a._[0];
if (!id && !a.tour) { console.error('usage: node tools/shot.mjs <scene> --t=0,5,10'); process.exit(2); }
const w = +(a.w || 1280), h = +(a.h || Math.round(w / 2.2 / 2) * 2), q = +(a.q ?? 2);
let times = String(a.tour || a.t || '1').split(',').map(Number);
if (a.burst) { const [t, n, d] = a.burst.split(',').map(Number); times = Array.from({ length: n }, (_, i) => +(t + i * d).toFixed(3)); }
const out = resolve(a.out || join(ROOT, '.work/shots', id || 'tour')); mkdirSync(out, { recursive: true });
const t0 = Date.now(), s = await open({ only: a.tour ? a.only : (a.with ? [id, a.with].join(',') : id), w, h, q });
let failed = false;
try {
  if (a.set) await s.b.eval(`Object.assign(E.byId['${id}'].c, ${JSON.stringify(Object.fromEntries(a.set.split(',').map(p => { const [k, v] = p.split(':'); return [k, +v]; })))})`);
  if (!a.tour) await s.b.eval(`E.devAPI.open('${id}', { w: ${w}, h: ${h}, q: ${q}, part: '${a.part || 'main'}', res: ${+(a.res || 1)} })`);
  else await s.b.eval(`E.fixedRes = 1; E.setSize(${w}, ${h}, 0)`);
  const files = [];
  for (const t of times) {
    if (a.drag) await s.b.eval(`(() => { const [y,p,z] = [${a.drag}]; Object.assign(E.input, { yaw: y, pitch: p, zoom: z ?? 1, tzoom: z ?? 1 }); })()`);
    await s.b.eval(a.tour ? `E.devAPI.tour(${t}, { from: ${files.length ? 'undefined' : Math.max(0, +(a.from ?? t - 4))} })` : `E.devAPI.to(${t})`);
    const png = Buffer.from((await s.b.eval(`E.canvas.toDataURL('image/png')`)).split(',')[1], 'base64');
    const f = join(out, `${id || 'tour'}_${t.toFixed(2).padStart(6, '0')}.png`); writeFileSync(f, png); files.push(f);
  }
  if (a.crop) { const [x, y, cw, ch] = a.crop.split(',').map(Number); for (const f of files) execFileSync('magick', [f, '-crop', `${Math.round(cw * w)}x${Math.round(ch * h)}+${Math.round(x * w)}+${Math.round(y * h)}`, '+repage', f]); }
  console.log(files.join('\n'));
  if (files.length > 1) {
    const cols = +(a.cols || (files.length <= 4 ? 2 : 3)), sheet = join(out, 'sheet.png');
    execFileSync('magick', ['montage', '-font', '/System/Library/Fonts/Menlo.ttc', ...files.flatMap((f, i) => ['-label', `t=${times[i]}`, f]), '-tile', `${cols}x`, '-geometry', `${Math.round(1920 / cols)}x+4+4`, '-background', '#181818', '-fill', '#ddd', '-pointsize', '18', `PNG24:${sheet}`]);
    console.log(`sheet: ${sheet}`);
  }
} catch (e) { failed = true; console.error(String(e.message || e)); }
finally { await s.cleanup(); }
console.log(`boot ${s.bootMs} ms, total ${((Date.now() - t0) / 1000).toFixed(1)} s${s.bad ? '  — there were errors, see above' : ''}`);
process.exit(failed || s.bad ? 1 : 0);
