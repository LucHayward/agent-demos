// See the film as a viewer does, letterbox, words and all. Saves a JPEG at each film time, and a contact sheet.
//   node tools/film.mjs --t=30,31,116.5              chosen moments
//   node tools/film.mjs --from=0 --to=256 --every=2 [--jobs=3]     the whole film, in several browsers at once
//   options: --w=1920 --h=1080 --q=2 --out=dir --cols=4 --thumb=480
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { open } from './session.mjs';
import { parseArgs, ROOT } from './build.mjs';

const a = parseArgs(process.argv.slice(2)), w = +(a.w || 1920), h = +(a.h || 1080), q = +(a.q ?? 2), out = resolve(a.out || join(ROOT, '.work/shots/film'));
const from = +(a.from ?? 0), every = +(a.every || 1);
const times = a.t ? String(a.t).split(',').map(Number) : Array.from({ length: Math.floor((+(a.to ?? 256) - from) / every + 1e-6) + (a.to ? 0 : 1) }, (_, i) => +(from + i * every).toFixed(3));
const name = T => join(out, `${T.toFixed(2).padStart(6, '0')}.jpg`), jobs = Math.min(+(a.jobs || 1), times.length); mkdirSync(out, { recursive: true });
let failed = false;
if (jobs > 1) {
  const share = Math.ceil(times.length / jobs);
  await Promise.all(Array.from({ length: jobs }, (_, j) => times.slice(j * share, (j + 1) * share)).filter(t => t.length).map(t => new Promise(done => spawn('node', [new URL(import.meta.url).pathname, `--t=${t}`, `--w=${w}`, `--h=${h}`, `--q=${q}`, `--out=${out}`, '--no-sheet'], { stdio: 'inherit' }).on('exit', code => { failed ||= code !== 0; done(); }))));
} else {
  const s = await open({ w, h, q, extra: ['src/ui/dom.js', 'src/ui/overlay.js'], limit: 1200 });
  try {
    await s.b.eval(`(() => {
      E.fixedRes = 1; E.setSize(${w}, ${h}, 1);
      const hud = new OffscreenCanvas(${w}, ${h}), hx = hud.getContext('2d'), sheet = new OffscreenCanvas(${w}, ${h}), cx = sheet.getContext('2d', { alpha: false });
      window.SEE = async (T, last) => {
        const act = E.TIMELINE.findLast(g => T >= g.t0 - g.lead), jump = last === null || T - last > 12 && T - act.t0 + act.lead < T - last || T < last;
        await E.devAPI.tour(T, jump ? { from: Math.max(0, act.t0 - act.lead - 0.5) } : {});
        cx.drawImage(E.canvas, 0, 0); hx.clearRect(0, 0, ${w}, ${h}); E.overlay(hx, ${w}, ${h}, T, { export: true }); cx.drawImage(hud, 0, 0);
        const u = new Uint8Array(await (await sheet.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer());
        return u.toBase64 ? u.toBase64() : btoa(Array.from(u, x => String.fromCharCode(x)).join(''));
      };
    })()`);
    let last = null;
    for (const T of times) { writeFileSync(name(T), Buffer.from(await s.b.eval(`SEE(${T}, ${last})`), 'base64')); last = T; }
  } catch (e) { failed = true; console.error(String(e.message || e)); } finally { await s.cleanup(); }
  failed ||= s.bad;
}
if (!a['no-sheet'] && times.length > 1) {
  const cols = +(a.cols || 4), thumb = +(a.thumb || 480), sheet = join(out, 'sheet.jpg');
  execFileSync('magick', ['montage', '-font', '/System/Library/Fonts/Menlo.ttc', ...times.flatMap(T => ['-label', `${T}`, name(T)]), '-tile', `${cols}x`, '-geometry', `${thumb}x+3+3`, '-background', '#181818', '-fill', '#ccc', '-quality', '85', sheet]);
  console.log(`sheet: ${sheet}`);
}
process.exit(failed ? 1 : 0);
