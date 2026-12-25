// A visit to the finished page, filmed from its window as it happens, with the hand and the keys of whoever is using it. Nothing is sped up; what is
// left out in between is a cut. Needs ffmpeg.
//   node tools/live.mjs --out=hands-on.mp4 [--page=ex-nihilo.html] [--steps=tools/live.json] [--size=1920x1080] [--fps=60] [--q=3]
// The steps are a list of lines: "key Escape", "click #revert", "at .42 .55" (move there, in parts of the window), "press .42 .55", "drag .5 .5 .62 .5 1800",
// "wheel .8 .5 600", "wait 1500", "until <js>", "film" and "cut" (start and stop filming), "say <words>" (a line at the top; without words it goes).
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';
import { acquire } from './session.mjs';
import { parseArgs, ROOT } from './build.mjs';

const a = parseArgs(process.argv.slice(2)), sleep = ms => new Promise(r => setTimeout(r, ms));
const page = resolve(a.page || join(ROOT, 'ex-nihilo.html')), out = resolve(a.out || join(ROOT, 'hands-on.mp4')), fps = +(a.fps || 60);
const [W, H] = String(a.size || '1920x1080').split('x').map(Number), steps = JSON.parse(readFileSync(resolve(a.steps || join(ROOT, 'tools/live.json')), 'utf8'));
const drop = await acquire(!!a.alone), b = await launch({ width: W, height: H }), errors = [];
b.onLog = (level, text) => { if (/error|exception|assert/.test(level)) { errors.push(text); console.log(`[${level}] ${text.slice(0, 600)}`); } };

/* ── the film: the newest picture of the window, once for every tick of the clock ── */
const silent = `${out}.silent.mp4`, ears = `${out}.webm`, ffmpeg = args => spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['pipe', 'inherit', 'inherit'] });
const ended = p => new Promise((yes, no) => p.on('close', code => code ? no(new Error(`ffmpeg ended with ${code}`)) : yes()));
const ff = ffmpeg(['-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', '-',
  '-vf', `scale=${W}:${H}:in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=iec61966-2-1`, '-c:v', 'libx264', '-preset', 'medium', '-crf', String(a.crf || 17),
  '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1', '-color_range', 'tv', silent]), filmed = ended(ff);
let filming = false, seen = null, last = null, clock = 0, written = 0, came = 0; const gaps = [], takes = [];      // takes: when each began, by the clock on the wall, and its length
const put = async data => { written++; if (!ff.stdin.write(data)) await new Promise(r => ff.stdin.once('drain', r)); };
let line = Promise.resolve();
b.listeners.push(m => {
  if (m.method !== 'Page.screencastFrame') return;
  const { data, metadata, sessionId } = m.params; b.S('Page.screencastFrameAck', { sessionId }).catch(() => {});
  const now = metadata.timestamp, picture = Buffer.from(data, 'base64'); seen = picture; if (!filming) return;
  came++;
  gaps.push(now - last.now); const before = last.picture; last = { picture, now };
  line = line.then(async () => { while (clock < now) { await put(before); clock += 1 / fps; } });
});

/* ── the ears: whatever the page sends to the speakers goes into a recorder as well, by way of a clock of our own, because a paused page stops its own ── */
const EARS = `{
  const { connect } = AudioNode.prototype;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to instanceof AudioDestinationNode && !window.heard) {
      const ear = to.context.createMediaStreamDestination(), own = new AudioContext(), all = own.createMediaStreamDestination(), still = own.createConstantSource(), parts = [];
      still.offset.value = 0; connect.call(still, all); still.start(); connect.call(own.createMediaStreamSource(ear.stream), all);
      const r = new MediaRecorder(all.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 320000 }), begin = () => { if (own.state === 'running' && r.state === 'inactive') r.start(1000); };
      window.heard = { ear, r, parts, t0: 0 }; r.onstart = () => { heard.t0 = Date.now() / 1000; }; r.ondataavailable = e => parts.push(e.data); own.onstatechange = begin; begin();
    }
    if (to instanceof AudioDestinationNode) connect.call(this, heard.ear);
    return connect.call(this, to, ...rest);
  };
}`;
const listen = () => b.eval(`(async () => { if (!window.heard) return null;
  await new Promise(r => { heard.r.onstop = r; heard.r.stop(); }); const bytes = new Uint8Array(await new Blob(heard.parts).arrayBuffer()); let s = '';
  for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768)); return { t0: heard.t0, data: btoa(s) }; })()`);

/* ── the hand ────────────────────────────────────────────────────────────────────── */
const HAND = `{
  const box = document.createElement('div'); box.id = 'visitor'; box.innerHTML = '<svg viewBox="0 0 24 24" width="30" height="30"><path d="M5 2.5v16.6l4.4-4 2.7 6.3 2.9-1.2-2.7-6.2h6z" fill="#000" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg><i></i><b></b><p></p>';
  const style = document.createElement('style'); style.textContent = \`
    #visitor { position: fixed; inset: 0; pointer-events: none; z-index: 99999; } #visitor svg { position: absolute; margin: -3px 0 0 -6px; filter: drop-shadow(0 1px 3px #000a); }
    #visitor i { position: absolute; width: 44px; height: 44px; margin: -22px 0 0 -22px; border-radius: 50%; border: 2px solid #fff; opacity: 0; transform: scale(1.5); transition: opacity .35s, transform .35s; }
    #visitor.down i { opacity: .9; transform: scale(1); transition: none; }
    #visitor b { position: absolute; right: 48px; bottom: 120px; font: 500 26px/1 -apple-system, sans-serif; color: #fff; padding: 14px 20px; border: 2px solid #fff; border-radius: 10px; background: #000b; opacity: 0; transition: opacity .4s; }
    #visitor.key b { opacity: 1; transition: none; }
    #visitor p { position: absolute; left: 0; right: 0; top: 34px; margin: 0; text-align: center; font: 300 34px/1.2 -apple-system, 'Helvetica Neue', sans-serif; color: #fff; text-shadow: 0 0 14px #000, 0 0 4px #000; opacity: 0; transition: opacity .5s; }
    #visitor.says p { opacity: 1; }\`;
  document.head.append(style); document.body.append(box); const [arrow, ring, cap, words] = box.children; let timer;
  window.say = text => { if (text) words.textContent = text; box.classList.toggle('says', !!text); };
  const at = e => { for (const x of [arrow, ring]) { x.style.left = e.clientX + 'px'; x.style.top = e.clientY + 'px'; } };
  addEventListener('mousemove', at, true); addEventListener('mousedown', e => { at(e); box.classList.add('down'); }, true); addEventListener('mouseup', () => box.classList.remove('down'), true);
  addEventListener('keydown', e => { cap.textContent = { ' ': 'space', Escape: 'esc', ArrowRight: '→', ArrowLeft: '←' }[e.key] ?? e.key.toUpperCase(); box.classList.add('key'); clearTimeout(timer); timer = setTimeout(() => box.classList.remove('key'), 900); }, true);
}`;
let at = [W * 0.62, H * 0.7];
const mouse = (type, x, y, more = {}) => b.S('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !more.buttons ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...more });
const glide = async (x, y, ms, buttons = 0) => {                          // as a hand does it: quick in the middle, slow at both ends
  const [x0, y0] = at, t0 = performance.now(), length = Math.hypot(x - x0, y - y0); ms ??= 260 + 26 * Math.sqrt(length);
  for (let k = 0; k < 1;) { k = Math.min(1, (performance.now() - t0) / ms); const s = k * k * k * (k * (6 * k - 15) + 10); at = [x0 + (x - x0) * s, y0 + (y - y0) * s]; await mouse('mouseMoved', ...at, { buttons }); await sleep(8); }
};
const CODES = { ' ': ['Space', 32], Escape: ['Escape', 27], Enter: ['Enter', 13], ArrowRight: ['ArrowRight', 39], ArrowLeft: ['ArrowLeft', 37] };
const DO = {
  async key(k) {
    if (k === 'Space') k = ' '; const [code, vk] = CODES[k] || [/\d/.test(k) ? `Digit${k}` : `Key${k.toUpperCase()}`, k.toUpperCase().charCodeAt(0)], text = k.length === 1 ? k : undefined;
    await b.S('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, key: k, code, windowsVirtualKeyCode: vk }); await b.S('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
  },
  async click(...css) {
    const [x, y] = await b.eval(`(r => [r.x + r.width / 2, r.y + r.height / 2])((${css.join(' ').startsWith('(') ? css.join(' ') : `document.querySelector(${JSON.stringify(css.join(' '))})`}).getBoundingClientRect())`);
    await glide(x, y); await sleep(160); await mouse('mousePressed', x, y); await sleep(70); await mouse('mouseReleased', x, y);
  },
  async at(x, y, ms) { await glide(x * W, y * H, ms && +ms); },
  async press(x, y) { await glide(x * W, y * H); await sleep(200); await mouse('mousePressed', ...at); await sleep(70); await mouse('mouseReleased', ...at); },
  async drag(x0, y0, x1, y1, ms = 1500) { await glide(x0 * W, y0 * H); await mouse('mousePressed', ...at); await glide(x1 * W, y1 * H, +ms, 1); await mouse('mouseReleased', ...at); },
  async wheel(x, y, dy) { await glide(x * W, y * H); for (let i = 0, n = Math.ceil(Math.abs(dy) / 12); i < n; i++) { await mouse('mouseWheel', ...at, { deltaX: 0, deltaY: dy / n }); await sleep(16); } },
  async say(...words) { await b.eval(`say(${JSON.stringify(words.join(' '))})`); },
  async wait(ms) { await sleep(+ms); },
  async until(...js) { for (const t0 = Date.now(); !await b.eval(`!!(${js.join(' ')})`); await sleep(40)) if (Date.now() - t0 > 90000) throw new Error(`waited in vain for ${js.join(' ')}`); },
  async eval(...js) { console.log(JSON.stringify(await b.eval(js.join(' ')))); },
  // A window in which nothing moves sends no pictures: begin with the last one that came, and hold the last one to the end.
  async film() { clock = Date.now() / 1000; last = { picture: seen, now: clock }; takes.push({ from: clock, first: written }); filming = true; },
  async cut() { const end = Date.now() / 1000; filming = false; await line; for (; clock < end; clock += 1 / fps) await put(last.picture); takes.at(-1).length = (written - takes.at(-1).first) / fps; },
};

let bad = 0, sound = null;
try {
  await b.S('Page.addScriptToEvaluateOnNewDocument', { source: EARS });
  await b.goto(`${pathToFileURL(page).href}?${a.query ?? `dev=1&q=${a.q ?? 3}`}`); await b.eval(HAND); await mouse('mouseMoved', ...at);
  await b.S('Page.startScreencast', { format: 'jpeg', quality: 93, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  for (const s of steps) {
    const [what, ...rest] = s.split(' ').map(x => x.replace(/^(\d*\.\d+|\d+)$/, n => n)); const t0 = performance.now(), at0 = written / fps;
    await DO[what](...(/^(at|press|drag|wheel|wait)$/.test(what) ? rest.map(Number) : rest)); if (a.log) console.log(`${at0.toFixed(1).padStart(6)} s  ${((performance.now() - t0) / 1000).toFixed(1)} s  ${s}`);
  }
  if (filming) await DO.cut();
  sound = await listen();
} catch (e) { bad = 1; console.error(e.message); }
await b.close(); drop(); ff.stdin.end(); await filmed;
if (sound) writeFileSync(ears, Buffer.from(sound.data, 'base64'));
const pieces = takes.map(({ from, length }, i) => sound && `[1:a]atrim=${Math.max(0, from - sound.t0).toFixed(3)}:${(from - sound.t0 + length).toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:d=0.03,afade=t=out:st=${Math.max(0, length - 0.05).toFixed(3)}:d=0.05,apad=whole_dur=${length.toFixed(3)}[p${i}]`);
await ended(ffmpeg(['-i', silent, ...(sound ? ['-i', ears, '-filter_complex', `${pieces.join(';')};${pieces.map((_, i) => `[p${i}]`).join('')}concat=n=${pieces.length}:v=0:a=1,volume=6dB,alimiter=limit=0.84:level=0[a]`, '-map', '0:v', '-map', '[a]', '-c:a', 'aac', '-b:a', '256k'] : []),
  '-c:v', 'copy', '-t', (written / fps).toFixed(3), '-movflags', '+faststart', out]));
for (const f of [silent, ears]) rmSync(f, { force: true });
gaps.sort((x, y) => x - y); const ms = p => (1000 * gaps[Math.floor(p * (gaps.length - 1))]).toFixed(0);
console.log(`${out}: ${(written / fps).toFixed(1)} s, ${came} pictures of the window for ${written} of the video; between two of them ${ms(.5)} ms, 95 % under ${ms(.95)}, longest ${ms(1)}. ${errors.length} errors`);
process.exit(bad || (errors.length ? 1 : 0));
