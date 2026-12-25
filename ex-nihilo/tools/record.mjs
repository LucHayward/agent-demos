// Export the film to video, frame by frame, through the browser's hardware encoder.
//   node tools/record.mjs --out=ex-nihilo.mp4 [--w=2560 --h=1440] [--fps=60] [--q=3] [--from=-4 --to=263] [--ss=1.25] [--mbps=60] [--no-audio] [--notes] [--no-words] [--cut=tools/teaser.json]
// from < 0 holds the title card for that many seconds before the film starts. After 256 the letters stay, with the credits of the page round them. --no-words leaves out captions and facts. --notes shows the score in the upper bar.
// --stills=dir:13,53.4 also keeps the pictures at these film times, whole and without words, as PNG.
// --cut makes a short version instead: shots and sound are pieces of the film, [from which second, for how long]; words are [from, to, text] on its own clock.
// A shot can also be an act by itself, some seconds after one of its buttons was pressed: [{ act, press, times, set, after }, for how long].
import { appendFileSync, writeFileSync, readFileSync, readdirSync, mkdirSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';
import { acquire } from './session.mjs';
import { build, parseArgs, ROOT } from './build.mjs';

const a = parseArgs(process.argv.slice(2)), cut = a.cut && JSON.parse(readFileSync(resolve(a.cut), 'utf8')), sum = shots => shots.reduce((s, [, length]) => s + length, 0);
const w = +(a.w || 2560), h = +(a.h || 1440), fps = +(a.fps || 60), q = +(a.q ?? 3), from = cut ? 0 : +(a.from ?? -4), to = cut ? sum(cut.shots) : +(a.to ?? 263), ss = +(a.ss || 1), mbps = +(a.mbps || 60);
const out = resolve(a.out || join(ROOT, 'ex-nihilo.mp4')), tmp = join(ROOT, '.work/record', String(process.pid)); mkdirSync(tmp, { recursive: true });
const [shelf, moments] = a.stills?.split(':') ?? [], stills = moments?.split(',').map(Number) ?? []; if (shelf) mkdirSync(resolve(shelf), { recursive: true });
const page = join(tmp, 'page.html'), raw = join(tmp, 'video.h264'), wav = join(tmp, 'audio.wav');
build({ dev: true, out: page, audio: true, scenes: a.scenes, extra: ['src/ui/dom.js', 'src/ui/notes.js', 'src/ui/overlay.js'] });
writeFileSync(raw, '');
const source = ['engine', 'audio', 'scenes', 'ui'].flatMap(d => readdirSync(join(ROOT, 'src', d)).filter(f => /\.(js|css|html)$/.test(f)).map(f => join(ROOT, 'src', d, f)));
const lines = source.reduce((n, f) => n + readFileSync(f, 'utf8').trimEnd().split('\n').length, 0);      // as the page counts itself

await acquire();
const b = await launch({ width: w, height: h });
let bad = false;
b.onLog = (level, text) => { if (['error', 'exception'].includes(level)) { bad = true; console.log(`[${level}] ${text.slice(0, 2000)}`); } };
try {
  await b.goto(pathToFileURL(page).href + '?dev=1');
  await b.eval(`E.boot(document.getElementById('gl'), { q: ${q} })`);
  await b.eval(`(() => {
    const W = ${w}, H = ${h}, FPS = ${fps}, FROM = ${from}, LINES = ${lines}, STILLS = ${JSON.stringify(stills)}, CUT = ${JSON.stringify(cut || null)}, TO = ${cut ? cut.shots.at(-1)[0] + cut.shots.at(-1)[1] : to};
    E.fixedRes = ${ss};
    const dpr = H / 1080, { layout } = E.overlay; E.overlay.layout = (w, h) => layout(w, h, dpr);      // small type has the same share of the picture in a video of any size
    const hud = new OffscreenCanvas(W, H), hx = hud.getContext('2d'), comp = new OffscreenCanvas(W, H), cx = comp.getContext('2d', { alpha: false });
    let chunks = [], failed = null;
    const enc = new VideoEncoder({ output: c => { const u = new Uint8Array(c.byteLength); c.copyTo(u); chunks.push(u); }, error: e => { failed = e; } });
    enc.configure({ codec: 'avc1.640034', width: W, height: H, framerate: FPS, bitrate: ${mbps}e6, bitrateMode: 'variable', latencyMode: 'quality', hardwareAcceleration: 'prefer-hardware', avc: { format: 'annexb' } });
    const ease = x => { x = Math.min(1, Math.max(0, x)); return x * x * x * (x * (x * 6 - 15) + 10); };
    let titled = false, sheet;
    const sans = 'px "Helvetica Neue", Arial, sans-serif', mono = 'px ui-monospace, "SF Mono", Menlo, monospace', ink = a => 'rgba(244,239,230,' + a.toFixed(3) + ')';
    const text = (font, s, y, a, x = W / 2, align = 'center') => {
      hx.font = font; hx.textAlign = align; hx.textBaseline = 'middle'; hx.fillStyle = ink(a); hx.fillText(s, x, y);
    };
    // Under the line of the title: what nobody can see in a video.
    const card = T => { const u = E.overlay.layout(W, H).unit; text('300 ' + 1.5 * u + sans, 'Computed by one web page, frame by frame. In a browser it runs live.', Math.round(E.overlay.LINE.at * H) + 2.4 * u, 0.9 * ease(-T / 0.5)); };
    // What the last page of the site shows, for a film that has no page: the whole score, written from left to right, and who wrote it.
    const credits = T => {
      const L = E.overlay.layout(W, H), u = L.unit, w = W - 2 * L.edge, h = Math.round(Math.min(11 * u, 0.19 * H)), y = Math.round(0.05 * H);
      const on = (from, to) => ease((T - from) / (to - from)) * ease((TO - 0.1 - T) / 1.2), count = n => n.toLocaleString('en');
      if (!sheet) { sheet = new OffscreenCanvas(w, h); E.notes.whole(sheet, u); }
      const written = Math.round(w * Math.min(1, Math.max(0, (T - 256.6) / 3))), a = on(256.6, 257.8), b = on(257.2, 258.4), line = Math.round(E.overlay.LINE.at * H);
      hx.globalAlpha = on(256.4, 256.8); if (written) hx.drawImage(sheet, 0, 0, written, h, L.edge, y, written, h);
      hx.globalAlpha = 1; hx.fillStyle = ink(0.26 * a); hx.fillRect(L.edge, y + h, w, L.hair);
      for (const g of E.TIMELINE) {
        const x = Math.round(L.edge + w * g.t0 / E.LENGTH); hx.fillStyle = ink(0.26 * a); hx.fillRect(x, y + h, L.hair, Math.round(0.4 * u));
        text('400 ' + 0.82 * u + sans, E.SCRIPT[g.part || g.id].name, y + h + 1.05 * u, 0.62 * a, x, 'left');
      }
      const { notes, instruments } = E.score.counts;
      text('400 ' + 0.8 * u + mono, count(notes) + ' notes · ' + instruments + ' instruments · 0 recordings', y + h + 2.9 * u, 0.62 * a);
      text('300 ' + 1.75 * u + sans, 'Written by Claude Opus 5.6', line - 2.35 * u, b);
      hx.fillStyle = ink(0.26 * b); hx.fillRect(Math.round(W / 2 - 11 * u), line, Math.round(22 * u), L.hair);
      text('400 ' + 0.8 * u + mono, 'one HTML file · ' + count(LINES) + ' lines of source · 0 images · 0 libraries', line + 1.9 * u, 0.62 * b);
    };
    // Film time of a picture. Most acts are simulations and cannot jump: before a shot its act is played, unseen, from the shot before or from its start.
    let shot = -1, before = -1, alone = null;
    const pressed = async ({ act, press, times = 1, set, after = 0 }) => {
      const s = E.byId[act], draw = t => E.soloFrame(act, t, 1 / FPS); s.enter({ part: 'free', free: true });
      for (let k = 0; k < times; k++) s.actions.find(x => x.id === press).run();
      Object.assign(s.c, set); for (let i = 0; i < after * FPS; i++) { draw(i / FPS); if (i % 20 === 19) await new Promise(r => setTimeout(r)); }
      return t => draw(after + t);
    };
    const timeOf = async i => {                                          // nothing, if the picture is not one of the film
      if (!CUT) return FROM + i / FPS;
      let k = 0, t = i / FPS; while (t > CUT.shots[k][1] - 1e-6) t -= CUT.shots[k++][1];
      const [what] = CUT.shots[k], T = what + t, act = T => E.TIMELINE.findLast(g => T >= g.t0 - g.lead), g = act(T);
      if (what.act) {
        if (k !== shot) { shot = k; before = -1; E.setSize(W, H, 1); alone = await pressed(what); }
        alone(t); return;
      }
      if (k !== shot) {
        shot = k; E.setSize(W, H, 1); E.devAPI.T = before + 1 / FPS;
        await E.devAPI.tour(T - 1 / FPS, act(before) === g && T > before ? {} : { from: Math.max(0, g.t0 - g.lead - 0.5) });
      }
      return before = T;
    };
    window.REC = async (i0, n) => {
      for (let i = i0; i < i0 + n; i++) {
        const T = await timeOf(i), film = T !== undefined;
        if (!film) ; else if (T < 0) {
          const title = t => E.soloFrame('web', 20 + t, 1 / FPS, { part: 'title', free: false, T: 0, fade: 1 });
          if (!titled) { titled = true; E.setSize(W, H, 0); E.byId.web.enter?.({ part: 'title', free: false }); for (let k = -60; k < 0; k++) title(k / FPS); }      // in full light from the first picture on: that is the one a chat shows
          title(T - FROM);
        } else {
          E.setSize(W, H, ease(T / 1.2)); E.fixedRes = ${ss};
          E.tourFrame(T, 1 / FPS, { fade: Math.min(1, Math.max(0, (TO - T) / 1.5 + 0.0001)) });
        }
        hx.clearRect(0, 0, W, H); if (film && ${!a['no-words']}) E.overlay(hx, W, H, T, { dpr, export: true, words: !CUT, notes: ${!!a.notes} });
        for (const [from, to, text] of CUT?.words || []) if (i / FPS > from && i / FPS < to) E.overlay.caption(hx, E.overlay.layout(W, H), { text, t: i / FPS - from, length: to - from, scale: 1 });
        if (T < 0) card(T); if (T > E.LENGTH) credits(T);
        cx.drawImage(E.canvas, 0, 0);
        if (STILLS.some(t => Math.abs(t - T) < 0.5 / FPS)) REC.stills.push([T, new Uint8Array(await (await comp.convertToBlob()).arrayBuffer()).toBase64()]);
        cx.drawImage(hud, 0, 0);
        const f = new VideoFrame(comp, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
        enc.encode(f, { keyFrame: i % (FPS * 2) === 0 }); f.close();
        while (enc.encodeQueueSize > 4) await new Promise(r => setTimeout(r, 1));
        if (failed) throw failed;
      }
      return REC.take();
    };
    REC.stills = [];
    REC.take = () => { let n = 0; for (const c of chunks) n += c.length; const all = new Uint8Array(n); n = 0; for (const c of chunks) { all.set(c, n); n += c.length; } chunks = []; return all.toBase64 ? all.toBase64() : btoa(Array.from(all, x => String.fromCharCode(x)).join('')); };
    REC.flush = async () => { await enc.flush(); return REC.take(); };
  })()`);
  const total = Math.round((to - from) * fps), step = 30, t0 = Date.now();
  for (let i = 0; i < total; i += step) {
    appendFileSync(raw, Buffer.from(await b.eval(`REC(${i}, ${Math.min(step, total - i)})`), 'base64'));
    for (const [t, png] of shelf ? await b.eval('REC.stills.splice(0)') : []) {
      const f = join(resolve(shelf), `${t.toFixed(2).padStart(6, '0')}.png`), tall = Math.round(w / 2.2 / 2) * 2; writeFileSync(f, Buffer.from(png, 'base64'));
      if (tall < h) execFileSync('magick', [f, '-gravity', 'center', '-crop', `${w}x${tall}+0+0`, '+repage', f]);
    }
    if ((i / step) % 20 === 0) console.log(`film time ${(from + i / fps).toFixed(1)} s, ${((i + step) / ((Date.now() - t0) / 1000)).toFixed(1)} frames/s`);
  }
  appendFileSync(raw, Buffer.from(await b.eval('REC.flush()'), 'base64'));
} catch (e) { bad = true; console.error(e.message || e); } finally { await b.close(); }
if (bad) { rmSync(tmp, { recursive: true, force: true }); process.exit(1); }

const ff = args => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' });
if (a['no-audio']) ff(['-r', String(fps), '-i', raw, '-c:v', 'copy', '-movflags', '+faststart', out]);
else {
  execFileSync('node', [join(ROOT, 'tools/audio.mjs'), ...(cut ? [] : [`--from=${Math.max(0, from)}`, `--to=${Math.min(to, 256)}`]), `--out=${wav}`], { stdio: 'inherit' });
  let at = 0;                                                           // the pieces of a cut lie end to end, each with its last echo under the next
  const pieces = cut?.sound.map(([start, length], k) => { const s = `[1:a]atrim=${start}:${start + length + 1},asetpts=PTS-STARTPTS,afade=out:st=${length}:d=0.8,adelay=${at * 1000}:all=1[p${k}]`; at += length; return s; });
  const sound = cut ? `${pieces.join(';')};${pieces.map((_, k) => `[p${k}]`).join('')}amix=${pieces.length}:normalize=0,apad[a]` : `[1:a]adelay=${Math.max(0, -from) * 1000}:all=1,apad[a]`;
  // -t and not -shortest: a raw stream has no timestamps, and ffmpeg 9 would drop the sound.
  ff(['-r', String(fps), '-i', raw, '-i', wav, '-filter_complex', sound, '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-t', String(to - from), '-c:a', 'aac', '-b:a', '320k', '-movflags', '+faststart', out]);
}
rmSync(tmp, { recursive: true, force: true });
const made = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,nb_frames', '-of', 'csv=p=0', out], { encoding: 'utf8' }).trim().split('\n');
console.log(`${out}: ${made.join(', ')}`); if (!a['no-audio'] && !made.some(s => s.startsWith('audio'))) { console.error('the sound is missing'); process.exit(1); }
