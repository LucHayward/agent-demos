// Drive the finished page in headless Chrome with real mouse and keyboard events, and photograph every state.
//   node tools/ui.mjs --page=ex-nihilo.html --out=.work/shots/ui
//        the whole end-to-end test; exit 1 on any failed expectation or console error
//   node tools/ui.mjs --page=ex-nihilo.html --lines
//        in every act the line that is its physics, as a visitor would try it: E, drag, let go, Revert, and once more with its button.
//        With times and pictures
//   node tools/ui.mjs --page=x.html --do="mode:title;shot:a;key:Enter;sleep:3000;shot:b"
//        a scripted visit. Steps: mode:<name>  key:<Key>  type:<text>  click:<css>  move:x,y  drag:x,y,dx,dy  wheel:x,y,dy
//        sleep:<ms>  shot:<name>  eval:<js>
//   options: --size=1440x900  --dpr=1  --touch (a finger instead of a mouse)  --query=q=2&silent
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';
import { parseArgs, ROOT } from './build.mjs';

const a = parseArgs(process.argv.slice(2)), sleep = ms => new Promise(r => setTimeout(r, ms));
const page = resolve(a.page || join(ROOT, 'ex-nihilo.html')), out = resolve(a.out || join(ROOT, '.work/shots/ui'));
const [width, height] = String(a.size || '1440x900').split('x').map(Number), dpr = +(a.dpr || 1);
mkdirSync(out, { recursive: true });

/* ── a GPU slot, by the same rule as session.mjs ──────────────────────────── */
const LOCKS = join(ROOT, '.work/locks'), held = [];
const alive = d => { try { process.kill(+readFileSync(join(d, 'pid'), 'utf8'), 0); return true; } catch { return false; } };
const grab = name => {
  const d = join(LOCKS, name);
  if (existsSync(join(d, 'pid')) && !alive(d)) rmSync(d, { recursive: true, force: true });
  try { mkdirSync(d); } catch { return false; }
  writeFileSync(join(d, 'pid'), String(process.pid)); held.push(d);
  return true;
};
process.on('exit', () => { for (const d of held) rmSync(d, { recursive: true, force: true }); });
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130));
mkdirSync(LOCKS, { recursive: true });
const exclusive = join(LOCKS, 'exclusive');
const mine = [0, 1, 2, 3].some(i => { try { return +readFileSync(join(LOCKS, `gpu-${i}`, 'pid'), 'utf8') === process.ppid; } catch { return false; } });     // whoever started this holds one already
while (!mine && (existsSync(exclusive) && alive(exclusive) || ![0, 1, 2, 3].some(i => grab(`gpu-${i}`)))) await sleep(200);

/* ── a visitor ────────────────────────────────────────────────────────────── */
const b = await launch({ width, height, dpr, args: [`--screen-info={${width}x${height}}`] }), errors = [];
b.onLog = (level, text) => {
  if (/GPU stall due to ReadPixels|GL_CLOSE_PATH_NV/.test(text)) return;
  if (['error', 'exception', 'assert'].includes(level) || /INVALID_|too many errors/.test(text)) errors.push(text);        // WebGL only warns
  console.log(`  [${level}] ${text.slice(0, 1500)}`);
};
const CODES = {
  ' ': ['Space', 32], Enter: ['Enter', 13], Escape: ['Escape', 27], Tab: ['Tab', 9], PageUp: ['PageUp', 33], PageDown: ['PageDown', 34],
  ArrowLeft: ['ArrowLeft', 37], ArrowUp: ['ArrowUp', 38], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40],
};
const CONTROL = 4, META = 2, SHIFT = 8;           // modifiers, as the protocol numbers them
const fingers = on => b.S('Emulation.setTouchEmulationEnabled', { enabled: on, ...(on && { maxTouchPoints: 5 }) });
let native = false;                               // with a native code the browser itself sees a key first, as it does a real one
const key = async (key, modifiers = 0, repeats = 0) => {
  const [code, vk] = CODES[key] || [/\d/.test(key) ? `Digit${key}` : `Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)];
  const chord = modifiers & (CONTROL | META), text = key === 'Enter' ? '\r' : key.length === 1 && !chord ? key : undefined;
  const commands = chord && { z: [modifiers & SHIFT ? 'redo' : 'undo'], a: ['selectAll'] }[key];        // there is no menu bar to turn these into edits
  const event = { key, code, windowsVirtualKeyCode: vk, modifiers, ...(native && { nativeVirtualKeyCode: vk }) };
  for (let i = 0; i <= repeats; i++) {                                   // a key that is held down is sent again and again
    await b.S('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', text, autoRepeat: i > 0, ...event, ...(commands && { commands }) });
    if (repeats) await sleep(30);
  }
  await b.S('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
};
const mouse = (type, x, y, more = {}) => {
  const idle = type === 'mouseWheel' || type === 'mouseMoved' && !more.buttons;
  return b.S('Input.dispatchMouseEvent', { type, x, y, button: idle ? 'none' : 'left', clickCount: type === 'mouseMoved' ? 0 : 1, ...more });
};
const move = (x, y) => mouse('mouseMoved', x, y);
const click = async (css, times = 1) => {
  const [x, y] = await b.eval(`(r => [r.x + r.width / 2, r.y + r.height / 2])(document.querySelector(${JSON.stringify(css)}).getBoundingClientRect())`);
  await move(x, y);
  for (let clickCount = 1; clickCount <= times; clickCount++) {
    await mouse('mousePressed', x, y, { clickCount }); await mouse('mouseReleased', x, y, { clickCount });
  }
};
const drag = async (x, y, dx, dy, steps = 12, pause = 16) => {
  await move(x, y); await mouse('mousePressed', x, y);
  for (let i = 1; i <= steps; i++) { await mouse('mouseMoved', x + dx * i / steps, y + dy * i / steps, { buttons: 1 }); await sleep(pause); }
  await mouse('mouseReleased', x + dx, y + dy);
};
const wheel = (x, y, deltaY) => mouse('mouseWheel', x, y, { deltaX: 0, deltaY });
const touch = (type, ...points) => b.S('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
const type = text => b.S('Input.insertText', { text });
const shot = async name => { const f = join(out, `${name}.png`); writeFileSync(f, await b.png()); console.log(`  → ${f}`); };
const until = async (js, ms = 60000) => {
  for (const t0 = Date.now(); !await b.eval(`!!(${js})`); await sleep(50)) if (Date.now() - t0 > ms) return false;
  return true;
};

/* ── questions to the page, and what is expected of it ────────────────────── */
let failed = 0, standIn = false;                  // whether the page was built with acts that only stand in for the real ones
const expect = (what, ok, got = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok || got === '' ? '' : `  (got ${got})`}`);
};
const near = (what, got, want, tol) => expect(what, Math.abs(got - want) <= tol, `${got}, wanted ${want} ± ${tol}`);
const q = JSON.stringify, ui = js => b.eval(`E.ui.${js}`), mode = name => until(`document.body.dataset.mode === '${name}'`);
const text = css => b.eval(`document.querySelector(${q(css)}).textContent.replaceAll('\\u00a0', ' ')`);
const shown = css => b.eval(`(s => s.visibility === 'visible' && +s.opacity > 0.5)(getComputedStyle(document.querySelector(${q(css)})))`);
const outside = css => b.eval(`[...document.querySelectorAll(${q(css)})].filter(e => {
  const r = e.getBoundingClientRect(); return r.width && (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight);
}).map(e => e.textContent)`);
const settled = () => until('!E.ui.next && !E.ui.busy && E.ui.level === 1');
const segment = () => b.eval('E.segments.findLastIndex(g => E.ui.T >= g.t0)');
const measured = () => until(`!document.querySelector('#tests :is([data-state=waiting], [data-state=running])')`, 240000);
const inked = (top = 0, bottom = 1) => b.eval(`(() => {          // letters and lines on the overlay, between two parts of its height
  const c = document.getElementById('hud'), d = c.getContext('2d').getImageData(0, ${top} * c.height, c.width, ${bottom - top} * c.height).data;
  let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 40 && d[i] > 60) n++; return n;
})()`);
const marked = () => b.eval(`(() => {              // the powers of ten between which the ruler is marked, going by its own numbers
  const middle = r => r.y + r.height / 2, numbers = [...document.querySelectorAll('#ruler text')];
  const at = n => middle(numbers.find(t => t.textContent === '10' + n).getBoundingClientRect()), r = document.querySelector('#ruler .here').getBoundingClientRect();
  return [r.top, r.bottom].map(y => 25 * (at(0) - y) / (at(0) - at(25)));
})()`);
const resize = (width, height, deviceScaleFactor) => b.S('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false });
// Keeps an eye on the page from its first moment: every frame, whether the picture is alight and Begin on offer, and every time it is held up.
const WATCH = `window.watched = { frames: [], held: [], contexts: 0, key: 0 }; {
  const small = new OffscreenCanvas(64, 36).getContext('2d', { willReadFrequently: true });
  const lit = () => { small.drawImage(document.getElementById('gl'), 0, 0, 64, 36); return small.getImageData(0, 0, 64, 36).data.some((v, i) => i % 4 < 3 && v > 90); };
  const look = () => {
    const { mode } = document.body?.dataset ?? {}, title = document.getElementById('title'), { frames } = watched;
    frames.push({ at: performance.now(), mode, lit: mode === 'loading' && (frames.at(-1)?.lit || frames.length % 4 === 0 && lit()), words: title ? +getComputedStyle(title).opacity : 0,
      invite: document.getElementById('invite')?.textContent }); requestAnimationFrame(look);
  };
  requestAnimationFrame(look); addEventListener('keydown', () => { watched.key ||= performance.now(); }, true);
  new PerformanceObserver(l => watched.held.push(...l.getEntries().map(e => ({ at: e.startTime, ms: e.duration })))).observe({ entryTypes: ['longtask'] });
  window.AudioContext = class extends AudioContext { constructor(...a) { super(...a); watched.contexts++; } };
}`;
const open = query => b.goto(`${pathToFileURL(page).href}?dev=1&${a.query || 'q=2'}${query ? `&${query}` : ''}`);

/* ── the visits ───────────────────────────────────────────────────────────── */
async function titleCard() {
  expect('the title appears', await mode('title')); await sleep(3200); await shot('01-title');
  const { frames, contexts } = await b.eval('watched'), light = frames.find(f => f.lit), ready = frames.find(f => f.mode === 'title'), pause = Math.max(...frames.slice(1).map((f, i) => frames[i].lit ? f.at - frames[i].at : 0));
  console.log(`     first light after ${Math.round(light?.at)} ms, everything ready after ${Math.round(ready.at)} ms, longest pause between the two ${Math.round(pause)} ms`);
  expect('its letters are alight long before everything is ready', light?.at < 0.5 * ready.at);
  expect('and move meanwhile', frames.filter(f => f.lit).length > 60 && pause < 700, `${frames.filter(f => f.lit).length} frames`);
  expect('meanwhile the page says how many particles they are, and that they can be touched', frames.some(f => f.lit && /^[\d,]{7,} particles\. Move the mouse\.$/.test(f.invite)), frames.findLast(f => f.mode === 'loading')?.invite);
  expect('Begin is not on offer before that', frames.every(f => f.mode !== 'loading' || f.words === 0));
  expect('every act has been rehearsed', await b.eval('E.scenes.every(s => s.cost.full > 0 && E.RESOLUTIONS.includes(s.film))')); expect('nothing has asked for sound yet', contexts === 0, contexts);
  const [size, ...rest] = (await text('#weight')).split(' · ');
  near('states the size of the file in KB', +size.replace(/[^\d]/g, ''), Math.round(statSync(page).size / 1024), 1);
  expect('0 images, 0 libraries, 0 network requests', rest.join() === '0 images,0 libraries,0 network requests', rest.join());
  expect('Begin and Explore can be seen', await shown('#title .choices'));
  await key('Tab'); expect('Tab reaches Begin', await b.eval('document.activeElement.textContent') === 'Begin');
  await b.eval('document.activeElement.blur()');
}

async function film() {
  await b.eval(`window.views = new Set(); window.leads = []; const size = E.setSize, solo = E.soloFrame;
    E.setSize = (...a) => { size(...a); views.add([E.view.w, E.view.h].join()); };
    E.soloFrame = (id, t, ...a) => { if (t < 0) leads.push(id); return solo(id, t, ...a); }`);
  await key('Enter'); expect('Enter begins', await mode('tour')); await sleep(500);
  const start = await b.eval(`(({ frames, held, key }) => ({ words: frames.filter(f => f.at > key).findIndex(f => f.words < 1), held: held.filter(h => h.at + h.ms > key).map(h => Math.round(h.ms)) }))(watched)`);
  expect('the words begin to leave within three frames', start.words >= 0 && start.words < 3, start.words); expect('and nothing holds the page up', Math.max(0, ...start.held) < 120, `${start.held} ms`);
  expect('the picture fills the window while the letters fall', await b.eval('E.view.h === E.canvas.height'));
  await until('E.ui.T > 0.35'); expect('and nothing lies over it: the line under them falls with them', !await shown('#tools') && await inked() === 0, await inked());
  await until('E.ui.T > 1.2'); await shot('02-falling'); await until('E.ui.T > 2.4');
  near('after the bang the picture is 2.2 : 1', await b.eval('E.view.w / E.view.h'), Math.max(2.2, width / height), 0.01);
  expect('its size changed once', await b.eval('views.size') <= 2, await b.eval('[...views].join(" ")'));
  const T0 = await ui('T'), w0 = Date.now(); await sleep(2000);
  near('film time keeps real time', await ui('T') - T0, (Date.now() - w0) / 1000, 0.1);
  const uneven = await b.eval(`new Promise(done => {
    const at = [], worst = () => Math.max(...at.slice(1).map(([w, T], i) => {
      const dw = w - at[i][0], dT = T - at[i][1]; return dT < 0 ? 9 : Math.abs(dT - dw) / dw;
    }));
    const f = now => { at.push([now / 1000, E.ui.T]); at.length < 90 ? requestAnimationFrame(f) : done(worst()); };
    requestAnimationFrame(f);
  })`);
  expect('and moves evenly, frame by frame', uneven < 0.06, `${(100 * uneven).toFixed(1)}% off`);
  await until('E.ui.T > 9.5'); await shot('03-caption');
  expect('a caption is also announced', await text('#news') === 'In the beginning there was almost nothing.', await text('#news'));
  expect('pointer and controls are gone after 2 s', await b.eval(`document.body.classList.contains('idle')`) && !await shown('#tools'));
  await move(width / 2, height / 2); await sleep(900);
  expect('and back when the mouse moves', await shown('#tools')); await shot('04-controls');
  const hint = async words => await shown('#hint') && await text('#hint') === words, top = css => b.eval(`document.querySelector('${css}').getBoundingClientRect().top`);
  expect('which says once that the picture can be turned', await hint('Drag to look around.'));
  const caption = await b.eval('E.overlay.layout(innerWidth, innerHeight).caption');
  expect('below the caption', await top('#hint') > caption.y + caption.size / 2);

  await key(' '); await sleep(200); const still = await ui('T'); await sleep(600);
  expect('Space pauses', await ui('T') === still && await ui('paused'));
  expect('the button says Play', await text('#pause') === 'Play'); expect('and the picture that it can be turned', await hint('Paused. Drag to look around.'));
  const yaw = await b.eval('E.input.yaw'); await drag(width / 2, height / 2, 160, 20);
  expect('a paused picture can be turned', Math.abs(await b.eval('E.input.yaw') - yaw) > 0.1); await sleep(800); expect('and then the hint is gone', !await shown('#hint'));
  expect('without moving time', await ui('T') === still);
  await click('#pause'); await sleep(400); expect('Play resumes', await ui('T') > still);
  await key(' '); await sleep(100); expect('Space still pauses after the button was clicked', await ui('paused')); await key(' ');

  await b.eval(`(() => { const now = E.score.time; let n = 3; E.score.time = () => n-- > 0 ? 14 : now(); })()`);         // the old music lingers
  await key('ArrowLeft'); await settled(); near('← returns to the start of this act', await ui('T'), 0, 1);
  await key('ArrowRight', 0, 12); await settled(); expect('→ goes to the next act, and only there if it is held down', await segment() === 1, await segment());
  expect('its lead-in was played in the dark', (await b.eval('leads.join()')).includes('galaxy'));
  await sleep(1500); await shot('05-act-2');
  for (let i = 0; i < 3; i++) await key('ArrowRight');
  await settled(); expect('→ → → counts all three', await segment() === 4, await segment());
  await key('ArrowLeft'); await settled(); expect('← within 3 s goes to the act before', await segment() === 3, await segment());
  await key('PageDown'); await settled(); expect("so does a presenter's remote", await segment() === 4, await segment());
  await key('5'); await settled(); expect('5 goes to act 5', await segment() === 4); await until('E.ui.T > 116.5'); await shot('06-act-5');
  const [years, told] = await b.eval('[E.byId.land.years, E.overlay.said(E.ui.T)[0]?.text]');
  expect('one line counts the years of the land on screen', years > 1e4 && years < 995e3 && told === `Rain fell on it for ${(1e4 * Math.round(years / 1e4)).toLocaleString('en')} years.`, `${years}: ${told}`);
  const before = await inked(); await key('h'); await sleep(300); const after = await inked(); await key('h');
  expect('H hides all text', before > 500 && after === 0, `${before} → ${after}`);
  const above = await b.eval('Math.max(0.13, E.overlay.layout(innerWidth, innerHeight).bar / innerHeight)'); await sleep(200);
  const bare = await inked(0, above); await key('n'); await sleep(200); const notes = await inked(0, above); await shot('06-notes'); await key('n');
  let left = notes; for (let i = 0; i < 20 && left >= bare + 100; i++) { await sleep(100); left = await inked(0, above); }        // a busy GPU takes its time
  expect('N shows the notes above the picture, and hides them', notes > bare + 300 && left < bare + 100, `${bare} → ${notes} → ${left}`);
  await key('m'); expect('M mutes', await b.eval('E.score ? E.score.muted : true') && await text('#mute') === 'Unmute'); await key('m');
  await move(300, 200); await sleep(600); await b.eval(`document.getElementById('mute').focus()`); await key('Enter', 0, 11); expect('Enter held down on a button presses it once', await ui('muted')); await b.eval('document.activeElement.blur()'); await key('m');
  await key('?'); await sleep(900); await shot('07-help');
  expect('? shows the keys and holds the film', await shown('#help') && await ui('paused'));
  await key('?'); await sleep(200); expect('? again closes them, and the film goes on', await ui('panel') === '' && !await ui('paused'));
  await key('?'); await key('t'); await sleep(600); await key('s'); await sleep(300); expect('from one panel to the next it takes one key', await ui('panel') === 'reader' && await ui('paused'), await ui('panel'));
  await key('Escape'); await sleep(300); expect('and Esc goes back to the film', await ui('panel') === '' && !await ui('paused') && !await ui('testing') && await ui('mode') === 'tour', await ui('panel'));
  await key('4'); await key('?'); await settled(); await sleep(300); const halt = await ui('T'); await sleep(400);
  expect('a panel opened in the same moment as an act holds that act', await segment() === 3 && await ui('panel') === 'help' && await ui('T') === halt, `${halt} → ${await ui('T')}`);
  await key('?'); await sleep(300); expect('until it closes', await ui('T') > halt);
  await b.eval(`document.querySelector('#acts button:nth-child(7)').click()`); await settled();
  expect('the line can be clicked', await segment() === 6);
  expect('the overlay depends on film time alone', await b.eval(`(() => {
    const x = new OffscreenCanvas(1920, 1080).getContext('2d', { willReadFrequently: true }), T = [7.1, 40.3, 110.9, 216.4, 251];
    const draw = T => { E.overlay(x, 1920, 1080, T, { notes: true }); return x.getImageData(0, 0, 1920, 1080).data.reduce((h, v) => (h * 31 + v) | 0, 7); };
    return T.map(draw).join() === T.slice().reverse().map(draw).reverse().join();
  })()`));
}

async function checks() {
  const at = await ui('T'); await key('t'); expect('T opens the checks', await until(`E.ui.panel === 'checks'`));
  await sleep(1500); await shot('08-checks-running');
  const total = await b.eval('E.segments.filter(g => !g.part).reduce((n, g) => n + (E.byId[g.id].tests || []).length, 0)');
  expect('every test is listed', await b.eval(`document.querySelectorAll('#tests li').length`) === total);
  expect('they all finish', await measured()); await sleep(1500); await shot('09-checks-done');
  const passed = await b.eval(`document.querySelectorAll('#tests [data-state=pass]').length`), told = await text('#count');
  expect('the count is the truth', told === `${passed} of ${total}`, told); console.log(`     ${told}. ${await text('#bench')}`);
  const silent = await b.eval(`[...document.querySelectorAll('#tests [data-state=fail]')]
    .filter(li => li.querySelector('.got').textContent === 'no result' && !li.querySelector('pre').textContent).length`);
  expect('a test that throws says why', silent === 0, silent);
  const unsaid = await b.eval(`[...document.querySelectorAll('#tests li')].filter(li => !/^(JavaScript|the shader you see|the gate you can edit|a test shader( with the same formulas)?)$/.test(li.querySelector('.act small').textContent)).length`);
  expect('what only works out numbers does not count as seen', await b.eval(`['hole.probe', 'chip.gate'].every(n => E.programs.some(p => p.name === n && !E.shaders.drawn(p)))`));
  expect('every row says what it ran, and nothing is said of a change', unsaid === 0 && /^Measured on this machine in [\d.]+ seconds\.$/.test(await text('#bench')), `${unsaid} do not, ${await text('#bench')}`);
  await key('Escape'); await sleep(900); const T = await ui('T');
  expect('Esc returns to the film, which goes on', await ui('mode') === 'tour' && T > at && T < at + 3, T);
  return [passed, total];
}

async function explore() {
  await key('3'); await settled(); await key('Escape'); expect('Esc leaves to explore', await mode('explore')); await settled();
  await key('Escape'); expect('Esc in Explore goes back to the film', await mode('tour')); await settled(); expect('at the same act', await segment() === 2, await segment()); await key('Escape'); await mode('explore');
  await settled(); await sleep(1600); await shot('10-explore');
  expect('at the act that was on screen', await ui('act') === 'hole', await ui('act'));
  expect('its label is shown', await shown('#label') && (await text('#label h2')).length > 1);
  const [, w, h] = /^drawn at (\d+) × (\d+), \d+ frames\/s$/.exec(await text('#facts li')) || [];
  expect('with the size and rate of the picture', await shown('#facts') && !!w, await text('#facts li'));
  near('which has the shape of the room that the label leaves', w / h, await b.eval(`(() => {
    const label = document.getElementById('label'), { left, top } = label.getBoundingClientRect(), narrow = innerWidth <= 820;      // the label is below, or on the right
    return narrow ? innerWidth / top : (left - parseFloat(getComputedStyle(label).right)) / innerHeight;
  })()`), 0.01);
  expect('and its live numbers', await b.eval(`document.querySelectorAll('#facts li').length > 1`), await text('#facts'));
  expect('all words on the picture have a dark edge', await b.eval(`getComputedStyle(document.querySelector('#ruler svg')).filter !== 'none'
    && ['#facts li', '#ruler button', '#tools button', '#acts button'].every(css => getComputedStyle(document.querySelector(css)).textShadow !== 'none')`));

  const x = width * 0.42, y = height / 2, yaw = await b.eval('E.input.yaw'); await drag(x, y, 120, 30); await sleep(300);
  expect('drag orbits', Math.abs(await b.eval('E.input.yaw') - yaw) > 0.1);
  await wheel(x, y, -240); await sleep(900); expect('the wheel moves closer', await b.eval('E.input.zoom') < 0.9, await b.eval('E.input.zoom'));
  await b.eval(`document.querySelector('#gl').dispatchEvent(new MouseEvent('dblclick'))`); await sleep(200);
  expect('double-click puts the view back', await b.eval('Math.abs(E.input.yaw) + Math.abs(E.input.zoom - 1) < 0.01'));

  const first = await b.eval('(c => c && { id: c.id, home: c.value })(E.byId.hole.controls[0])'), value = () => b.eval(`E.byId.hole.c.${first.id}`);
  if (first) {
    await b.eval(`document.querySelector('.slider input').focus()`); await key('ArrowLeft'); await key('ArrowLeft'); await sleep(100);
    expect('arrow keys move a slider, not the act', await value() < first.home && await ui('act') === 'hole');
    await click('.slider input', 2); await sleep(100); expect('double-click resets it', await value() === first.home, await value());
    const blur = () => b.eval('document.activeElement.blur()'), drawn = () => b.eval('E.frame');
    await blur(); await key(' '); await sleep(700); const frames = await drawn(); await sleep(200);
    expect('a paused picture stands still', await drawn() === frames);
    await b.eval(`document.querySelector('.slider input').focus()`); await key('ArrowLeft'); await sleep(200);
    expect('until a slider is moved', await drawn() > frames); await key('ArrowRight'); await blur(); await key(' ');
  }
  for (const [i, id] of ['web', 'galaxy', 'hole', 'planet', 'land', 'life', 'nerve', 'chip', 'mind'].entries()) {
    if (id === 'hole' || !await b.eval(`!!E.byId.${id}`)) continue;
    await key(String(i + 1)); await until(`E.ui.act === '${id}'`); await settled(); await sleep(2200); await shot(`11-${id}`);
    expect(`${i + 1} shows ${id}`, (await text('#ruler [aria-current=true]')).startsWith(i + 1));
    const scale = await b.eval(`E.SCRIPT.${id}.scale`), [top, bottom] = await marked();
    if (scale) expect('and marks its sizes on the ruler', Math.abs(top - Math.max(...scale)) + Math.abs(bottom - Math.min(...scale)) < 0.8, `${top}, ${bottom}`);
    const cut = await outside('#label .hands > *, #tools button, #facts li, #ruler button');
    if (!a.touch) expect('and every control of it is inside the window', !cut.length, cut.join());
    for (const [w, h] of a.touch ? [] : [[1280, 720], [1024, 640]]) {
      await resize(w, h, 1); await sleep(150);
      const { hidden, headings } = await b.eval(`(() => {
        const words = document.querySelector('.words'), hands = document.querySelector('.hands').getBoundingClientRect(), sources = [...document.querySelectorAll('.source')];
        return { hidden: Math.max(words.scrollHeight - words.clientHeight, hands.bottom - innerHeight), headings: sources.map(p => p.querySelector('b').textContent).join() };
      })()`);
      expect(`what is computed, what is drawn and every slider fit into ${w} × ${h} without scrolling`, headings === 'Computed,Drawn' && hidden <= 1, `${headings}, ${hidden} px too long`);
    }
    await resize(width, height, dpr); await sleep(100);
  }
  if (await b.eval('E.scenes.length') === 9 && !standIn) {
    const lines = await b.eval(`E.segments.filter(g => !g.part).map(g => { const [from, to] = E.SCRIPT[g.id].number; return E.overlay.said(g.t0 + (from + to) / 2).map(s => s.text).join(' | '); })`);
    expect('every act tells one number, in one short line of the film', lines.every(line => /\d/.test(line) && !/[#|]/.test(line) && line.length <= 60), lines.join('\n'));
    console.log(lines.map(line => `     ${line}`).join('\n'));
    const weakest = await b.eval(`(() => {              // letters against what is between them, over the worst picture there can be: a white one
      const w = 1440, h = 900, x = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d', { willReadFrequently: true }), { pic } = E.overlay.layout(w, h, 1);
      const light = v => (v / 255 + 0.055) ** 2.4 / 1.055 ** 2.4 + 0.05;
      return Math.min(...E.segments.filter(g => !g.part && E.SCRIPT[g.id].bright).map(g => {
        const [from, to] = E.SCRIPT[g.id].number; E.overlay(x, w, h, g.t0 + (from + to) / 2);
        x.globalCompositeOperation = 'destination-over'; x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.globalCompositeOperation = 'source-over';
        const line = x.getImageData(w / 2 - 100, pic.y + 0.9 * pic.h - 5, 200, 10).data.filter((_, i) => i % 4 === 1).sort(), at = p => light(line[Math.floor(p * line.length)]);
        return at(0.97) / at(0.4);
      }));
    })()`);
    expect('and where the picture is bright behind it, it could be read even over white', weakest > 3, `${weakest.toFixed(1)} to 1`);          // what WCAG asks of large text
  }
  await click('summary'); await sleep(200);
  expect('More opens the long text and the sources', await b.eval(`document.querySelector('details p').getBoundingClientRect().height > 100 && document.querySelectorAll('.refs li').length > 1`));
  if (width > 820) expect('and leaves the sliders in the window', !(await outside('.hands > *')).length);
  await click('#ruler li:nth-child(6) button'); expect('the ruler can be clicked', await until(`E.ui.act === 'life'`)); await settled();
  await key('h'); await sleep(200); await settled(); await sleep(500); await shot('12-hushed');
  expect('H hides ruler, label and numbers', !await shown('#ruler') && !await shown('#label') && !await shown('#facts'));
  expect('and gives the picture the whole window', await b.eval('E.view.x === 0 && E.view.w === E.canvas.width')); await key('h'); await sleep(200); await settled();
}

/* A click on the chip breaks the gate that is there, and a sentence says what that does to its picture. */
const sentence = async () => await shown('#said') ? (await text('#said')).trim() : '';
const spoilt = async () => +(/([\d,]+) of 4,096 cells wrong/.exec(await sentence())?.[1].replaceAll(',', '') ?? NaN);
const chip = async () => { await key('8'); await until(`E.ui.act === 'chip'`); await settled(); await sleep(1500); };
const action = async label => {
  const n = await b.eval(`[...document.querySelectorAll('.actions button')].findIndex(b => b.textContent === ${q(label)})`); await click(`.actions button:nth-child(${n + 1})`);
};
const live = () => b.eval(`E.overlay.ask(E.byId.chip, E.info).join(' | ')`), healthy = facts => /\b0 of [\d,]+ state bits wrong/.test(facts);

async function gates() {
  if (standIn) return;
  await chip(); const at = [width * 0.42, height * 0.55], other = [width * 0.62, height * 0.8], clock = () => b.eval('E.byId.chip.c.clock'), was = await clock();
  const tap = async at => { await move(...at); await sleep(200); await mouse('mousePressed', ...at); await mouse('mouseReleased', ...at); await sleep(600); return sentence(); };
  await move(...at); await sleep(300); expect('over a gate the pointer is a hand', await b.eval(`getComputedStyle(document.getElementById('gl')).cursor`) === 'pointer');
  await drag(...at, 90, 20); await wheel(...at, -200); await sleep(700); await mouse('mousePressed', ...at); await sleep(600); await mouse('mouseReleased', ...at); await sleep(300);
  expect('a drag, the wheel and a long press break nothing', await sentence() === '' && healthy(await live()), `${await sentence()} ${await live()}`);
  const bare = await b.eval('[E.view.w * 0.4, E.view.h * 0.27].map(x => x * innerWidth / E.canvas.width)'); if (await tap(bare)) await action('Repair it');
  else expect('where there is no gate, a click says so', (await text('#hint')).startsWith('No gate there.') && await shown('#hint'), await text('#hint'));
  const first = await tap(at);
  expect('a click breaks the gate that is there, and the picture says which', /^Gate [\d,]+, in the [\w ]+, is broken/.test(first), first);
  await sleep(2500); const second = await tap(other), gate = text => text.split(', in ')[0];
  expect('the next click breaks another one instead', /^Gate /.test(second) && gate(second) !== gate(first), `${first} | ${second}`);
  await action('Break a gate'); const rising = []; for (let i = 0; i < 4; i++) { await sleep(1500); rising.push(await spoilt()); }
  expect('wrong cells are counted while the picture is drawn', rising.every((n, i) => n > (rising[i - 1] ?? 0)), rising.join()); await shot('13-broken');
  await until(`document.getElementById('said').textContent.includes('776 of')`, 30000); await sleep(1500);
  expect('gate 2,472 spoils 776 of them', await sentence() === 'Gate 2,472, in the multiplier, is broken: 776 of 4,096 cells wrong', await sentence()); await shot('13-spoilt');
  await action('Repair it'); await sleep(1500); const whole = await live();
  expect('Repair it makes it whole, and the sentence goes', await sentence() === '' && healthy(whole), whole);
  const third = await tap(other); await click('[data-do=film]'); await mode('tour'); await settled(); await sleep(2500); const facts = await live();
  expect('the film shows it whole, at the clock it had', third && !await sentence() && healthy(facts) && await clock() === was, `${third} | ${facts} | ${await clock()}`);
  await key('Escape'); await mode('explore'); await settled();
  expect('and so does Explore when one comes back', await sentence() === '' && healthy(await live()), `${await sentence()} ${await live()}`);
}

/* The editor. `it` is the number in the line that the editor points at; an answer is what stands beside "Check this act". */
const it = (css = '#ink .it') => b.eval(`(r => r && [r.x + r.width / 2, r.y + r.height / 2])(document.querySelector('${css}')?.getBoundingClientRect())`);
const changed = () => b.eval(`E.programs.filter(E.shaders.changed).map(p => p.name).sort().join(' ')`);
const compiled = () => until(`document.getElementById('verdict').textContent.startsWith('Compiled')`, 10000), refused = () => until(`/^Line /.test(document.getElementById('verdict').textContent)`, 10000);
const answer = async (asked = true) => {           // when the number that is the physics of its act is let go, it comes without being asked for
  if (asked) await click('[data-do=check]'); await until(`/ of \\d+/.test(document.querySelector('#answer > span')?.textContent) && !E.ui.testing`);
  const [count, ...rest] = await b.eval(`[...document.querySelectorAll('#answer > span:first-child, #answer p')].map(e => e.textContent.replaceAll('\\u00a0', ' '))`);
  const [passed, total] = count.split(' of ').map(Number); return { passed, total, lines: rest };
};

// What stands in the picture while such a number is held: [name, what came out, what should have], is it red, and are the first two in one line. Null
// when there is nothing.
const gauge = () => b.eval(`(g => g.matches('.on') ? { says: [...g.children].map(e => e.textContent.replaceAll('\\u00a0', ' ')),
  red: g.matches('.fail'), line: Math.abs(g.children[0].offsetTop - g.children[1].offsetTop) < 9 } : null)(document.getElementById('gauge'))`);
const gauged = (state, ms) => until(`document.getElementById('gauge').matches('.on${{ red: '.fail', white: '.pass' }[state]}')`, ms);
const gone = ms => until(`!document.getElementById('gauge').matches('.on')`, ms);
// Does it say in one line and in red the same as the first line at the foot of the editor?
const same = (g, line) => !!g?.red && g.line && line.startsWith(g.says[0]) && line.includes(`: ${g.says[1].replace('off by ', '')}, ${g.says[2]}`);
const waits = `E.ui.panel === 'editor' && !E.programs.some(p => p.head)`, press = '.actions button';
const reads = label => until(`document.querySelector('${press}').textContent === ${q(label)}`, 2000);
// One press: the number moves to where its line wants it, and all checks are run.
const pressed = async (to, button = press) => {
  await click(button); const there = await until(`${waits} && parseFloat(document.querySelector('#ink .it')?.textContent) === ${to}`, 20000);
  await gauged('red', 5000);
  const a = await answer(false), g = await gauge(); return { ...a, g, right: there && same(g, a.lines[0]), said: `${q(g)}, ${a.lines[0]}` };
};

async function shaders() {
  const source = () => b.eval(`document.getElementById('text').value`), select = (from, to) => b.eval(`(t => { t.focus(); t.setSelectionRange(${from}, ${to}); })(document.getElementById('text'))`);
  const told = () => text('#verdict'), revert = async () => { await click('#revert'); await sleep(400); };
  if (!standIn) {
    const lost = await b.eval(`Object.keys(E.PHYSICS).length === acts.length ? acts.filter(id => {
      const { name, number, check, at } = E.physics(id), p = E.programs.find(p => p.name === name), text = p ? E.shaders.text(p) : E.shaders.common().find(x => x.name === name);
      const rows = text ? E.shaders.open(text).map(r => at(r.text)).filter(Boolean) : []; return rows.length !== 1 || rows[0].was !== number || !E.byId[id].tests.some(t => t.name.startsWith(check));
    }) : ['not nine']`.replaceAll('acts', 'E.segments.filter(g => !g.part).map(g => g.id)'));
    expect('each of the nine acts has one line that is its physics, the number its sentence names, and the check that has to fail', !lost.length, lost.join());
    await key('2'); await until(`E.ui.act === 'galaxy'`); await settled(); await key('e'); await sleep(600); await b.eval('E.ui.begun = E.ui.t - 60');
    await drag(...await it(), -160, 0); const old = await answer(), age = () => b.eval('E.ui.t - E.ui.begun'), clock = () => b.eval(`+/\\d+(?=\\smillion)/.exec(E.overlay.ask(E.byId.galaxy, E.info).join(' '))[0]`);
    expect('an act too old to show its physics begins again before the first change, and is checked after it', await age() < 5 && old.passed < old.total, `${await age()} s, ${old.passed} of ${old.total}`);
    await sleep(1200); const before = await clock(); await answer(); const after = await clock();
    expect('after a check the act goes on from where it was', after >= before && after < before + 50, `${before} → ${after} million years`);
    const [x, y] = await it(); await mouse('mousePressed', x, y); await mouse('mouseMoved', x + 60, y, { buttons: 1 }); await sleep(100); await key('3'); await mouse('mouseMoved', x + 90, y, { buttons: 1 });
    await until(`E.ui.act === 'hole'`); await mouse('mouseReleased', x + 90, y); await settled(); const [other, held] = [await changed(), await b.eval('E.programs.some(p => p.head)')];
    expect('a key lets go of a number: that edit stays, and the next text is not touched', /^(galaxy\.[\w-]+ ?)+$/.test(other) && !held && (await source()).includes('3.0*(K - 2.0*a*lam + a*a)'), `${other}, ${held}`);
    await revert(); await key('Escape'); await sleep(300);
  }
  await key('3'); await until(`E.ui.act === 'hole'`); await settled(); await move(width * 0.3, height / 2);
  await key('e'); await sleep(900); expect('E opens the editor', await shown('#editor')); await shot('13-editor');
  expect('on a shader of this act', (await text('#pick option:checked')).startsWith('hole.'), await text('#pick option:checked'));

  const good = await source(), end = good.lastIndexOf('}'), line = good.slice(0, end).split('\n').length, running = () => b.eval(`window.were ??= E.programs.map(p => p.p), E.programs.every((p, i) => p.p === were[i])`);
  await running(); await select(end, end); await type(' nonsense; '); await refused(); await shot('14-editor-error');
  expect('an error is reported against its own line', (await told()).startsWith(`Line ${line} `), await told());
  expect('and the last good version is still running', await running());
  await revert(); expect('Revert restores the text', await source() === good && await b.eval(`document.getElementById('revert').disabled`));
  const main = /void main\b/.exec(good).index, bad = {
    'an unknown #include': [0, 0, '#include <nothing>\n', /^Line 1 .*<nothing>/], 'no text at all': [0, good.length, ' ', /^Line 1 +\S/], 'a main() by another name': [main + 5, main + 9, 'mine', /^Line \d+ +\S/],
  };
  for (const [what, [from, to, put, wanted]] of Object.entries(bad)) {
    await select(from, to); await type(put); await refused();
    expect(`${what} is refused in words, and nothing changes`, wanted.test(await told()) && await shown('#gutter b') && await running() && !await b.eval(`document.getElementById('revert').disabled`), await told());
    await revert(); expect('and Revert is a way out', await source() === good && await told() === 'Everything is as it came.', await told());
  }
  await select(main, main); await key('Tab'); await compiled(); expect('Tab indents, and it compiles', (await source()).slice(main).startsWith('  void main') && (await told()).startsWith('Compiled'), await told()); await revert();

  // A text that many programs include.
  const shared = name => b.eval(`(s => { s.value = [...s.options].findIndex(o => o.textContent.startsWith('${name}')); return s.onchange(); })(document.getElementById('pick'))`);
  const users = await b.eval(`E.programs.filter(p => [...E.shaders.parts(p)].some(x => x.name === 'atmosphere')).map(p => p.name).sort().join(' ')`);
  await shared('atmosphere'); const air = await source(), place = air.indexOf('ATM_BR vec3('); await select(place + 12, place + 12); await type('0.5*'); await compiled();
  expect('a change of a shared text reaches every shader that uses it', users.split(' ').length > 9 && await changed() === users, `${await changed()}, not ${users}`);
  await select(place, place + 6); await type('ATM_XX'); await refused();
  expect('or none, if one of them refuses it', (await told()).startsWith('Line ') && await b.eval(`E.glsl.atmosphere.includes('ATM_BR vec3(0.5*')`), await told());
  await revert(); expect('Revert puts them all back', await changed() === '' && await source() === air, await changed());
  await shared('post.final'); const last = (await source()).lastIndexOf('void main'); await select(last, last); await type('/* untested */ '); await compiled();
  const clean = await answer(), aside = await text('#answer > :last-child');
  expect('checks that pass do not vouch for a change that none of them ran', clean.passed === clean.total && aside === 'None of these checks runs post.final, which you changed.', `${clean.passed} of ${clean.total}. ${aside}`);
  await revert();
  await shared('hole.image'); await sleep(200);

  if (!standIn) {
    const at = await it(), sentence = await b.eval(`(r => r.top > 0 && r.bottom < innerHeight && document.querySelector('#ink .hint').textContent)(document.querySelector('#ink .hint').getBoundingClientRect())`);
    expect('the editor opens at the physics of the act, with what to do above it', !!at && /Drag this/.test(sentence), sentence);
    const over = async at => { await move(...at); return await b.eval(`getComputedStyle(document.getElementById('text')).cursor`) === 'ew-resize'; };
    expect('its number is under the pointer', await over(at));
    if (width > 820) {                                  // a narrow page would come back scrolled to another place
      await resize(1920, 1000, 1); await sleep(300); const moved = await it(); expect('also in a window of another size', !!moved && await over(moved)); await resize(width, height, dpr); await sleep(300);
    }
    await mouse('mousePressed', ...at); await gauged('white', 3000); const first = await gauge(), said = new Set();
    for (let i = 1; i <= 11; i++) {
      await mouse('mouseMoved', at[0] - 10 * i, at[1], { buttons: 1 }); await sleep(100); const g = await gauge(); if (g?.red) said.add(g.says[1]);
    }
    const whole = 'Diameter of the shadow, no spin,10.39 M,should be 10.39 M';
    expect('the picture says what its check measures, first as it should be', first?.says.join() === whole, q(first));
    expect('and then in red, again and again while the number moves', said.size >= 3, [...said].join()); await sleep(700);
    const held = await b.eval(`[document.querySelector('#ink .it').textContent, ...E.programs.filter(p => p.head?.includes('_held')).map(p => E.gl.getUniform(p.p, E.gl.getUniformLocation(p.p, '_held')))]`);
    expect('while it is dragged, every shader that has it follows', held.length === 4 && held.every(x => Math.abs(x - held[0]) < 1e-6), held.join());
    for (let i = 12; i <= 16; i++) await mouse('mouseMoved', at[0] - 10 * i, at[1], { buttons: 1 }); await mouse('mouseReleased', at[0] - 160, at[1]); await compiled();
    const three = 'hole.image hole.probe hole.ring'; expect('and keeps it when it is let go', await changed() === three, await changed()); await sleep(500); await shot('15-editor-dragged');
    const a = await answer(false), g = await gauge(); await shot('16-answer');
    expect('let go, all checks of the act are run, and the picture says the same as they do', same(g, a.lines[0]), `${q(g)}, ${a.lines[0]}`);
    expect('Check this act tells how many hold, and first what says most', a.passed < a.total / 2 && a.lines.length === 3 && /^Diameter.*should be 10\.39 M\.$/.test(a.lines[0]), `${a.passed} of ${a.total}. ${a.lines.join(' ')}`);
    await b.eval(`for (const s of E.scenes) if (s.id !== 'hole') { s.others = s.tests; s.tests = []; }`);              // the others would take a quarter of a minute
    await key('t'); expect('after a drag the keys are still commands', await until(`E.ui.panel === 'checks'`, 2000)); await measured(); await sleep(300); const bench = await text('#bench'); await shot('17-checks-changed');
    await b.eval(`for (const s of E.scenes) if (s.others) { s.tests = s.others; delete s.others; }`);
    expect('the page of checks fails too, and says how many of them the change concerns', /^\d+ did not pass\..* on this machine .*You changed kerr\. \d+ of these checks use it\.$/.test(bench), bench);
    await key('Escape'); await sleep(500); expect('Esc gives the editor back', await ui('panel') === 'editor');
    await key('z', META); await sleep(900); expect('the drag can be undone', await changed() === '', await changed());
    await key('z', META + SHIFT); await sleep(900); expect('and done again', await changed() === three, await changed());
    await click('#editor [data-do=close]'); await sleep(300); await key('0'); await mode('title'); await sleep(3200); await shot('18-title-changed');
    expect('the title says that shaders were changed', await shown('#title .changed') && await text('#title .changed') === '3 shaders changed. Restore', await text('#title .changed'));
    await click('#title [data-do=restore]'); await sleep(300); expect('one click puts them back', await changed() === '' && await b.eval(`!document.querySelector('#title .changed').getClientRects().length`), await changed());
    await click('#title [data-do=explore]'); await mode('explore'); await key('3'); await until(`E.ui.act === 'hole'`); await settled(); await key('e'); await sleep(600);
    expect('nothing is left in the picture', !await gauge(), q(await gauge()));
    const b2 = await answer(); expect('and every check of the act passes again', b2.passed === b2.total && !b2.lines.length, `${b2.passed} of ${b2.total}. ${b2.lines.join(' ')}`);
    await key('4'); await until(`E.ui.act === 'planet'`); await settled(); expect('its answer leaves with it', await text('#answer') === '' && await text('#pick option:checked') === 'atmosphere', await text('#answer'));
  }
  await click('#editor [data-do=close]'); await sleep(500);
  expect('Close closes the editor', await ui('panel') === '' && await ui('mode') === 'explore');
  if (standIn) return;

  // One press does it: in an act with a quick check, and in one whose check takes longer than the picture can stand still.
  const go = async (n, id) => { await key(String(n)); await until(`E.ui.act === '${id}'`); await settled(); await sleep(600); return text(press); };
  const sky = await go(4, 'planet'), one = await pressed(0), named = await b.eval(`E.physics('planet').press`); await shot('18-pressed-planet');
  expect(`“${sky}” moves the number by itself, and its check fails, in the picture too`, sky === named && one.right, one.said);
  await key('Escape'); await sleep(500); const back = 'Put everything back', left = [await gauge(), await changed()];
  expect('that goes with the editor, but the change stays', !left[0] && left[1] !== '' && await reads(back), q(left));
  await click(press); const well = await gauged('white', 4000);
  expect('pressed again, it puts everything back', well && await changed() === '' && await reads(sky), `${q(await gauge())}, ${await changed()}`);
  const mute = await go(9, 'mind'), two = await pressed(0); await shot('18-pressed-mind'); expect(`“${mute}” does the same`, two.right, two.said);
  await click('#revert'); const healthy = await gauged('white', 6000);
  expect('Revert says that it is right again, and that goes', healthy && await gone(5000), q(await gauge()));
  await key('Escape'); await sleep(500); await click(press); await until('E.programs.some(p => p.head)'); await sleep(2600);
  const beside = [width * 0.2, height / 2]; await move(...beside); await mouse('mousePressed', ...beside); await mouse('mouseReleased', ...beside);
  await until(waits, 5000); const half = await text('#ink .it'); await sleep(700);
  const runs = (await b.eval(`E.programs.find(p => p.name === 'mind.activate').fs`)).includes(`float g = ${half};`);
  expect('a press of the mouse takes over: the number stays where it was, and that is what runs', +half > 0 && +half < 1 && runs, half);
  await click('#revert'); await sleep(300); await key('Escape'); await sleep(300);

  const pull = await go(1, 'web'); await b.eval('E.ui.begun = E.ui.t - 60'); const off = await pressed(0), age = await b.eval('E.ui.t - E.ui.begun'); await sleep(1500); await shot('18-pressed-web');
  expect(`“${pull}” begins the universe again, because what gravity has made does not go away with it`, off.right && age < 12, `${off.said}, ${age} s`);
  await click('#revert'); await sleep(300); await key('Escape'); await sleep(300);

  await go(3, 'hole'); await resize(1024, 640, 1); await sleep(400); await key('e'); await sleep(700);
  const seen = await b.eval(`((rows, sentence, number, view) =>
    [sentence.left > rows.right - 3, number.left > rows.right, number.right < view.right])(
    ...['#gutter', '#ink .hint', '#ink .it', '#editor'].map(css => document.querySelector(css).getBoundingClientRect()))`);
  expect('in a small window the start of the instruction and its number are both in view', seen.every(x => x), seen.join()); await shot('18-small');
  await key('Escape'); await resize(width, height, dpr); await sleep(300);
}

// Every act's own line, with a real mouse. In every second act it takes the number in the sentence, which stands for the one in the line below.
async function lines() {
  await mode('title'); await sleep(3200); await click('#title [data-do=explore]'); expect('Explore opens from the title', await mode('explore'));
  await b.eval(`(() => {                          // a stopwatch: when the picture first took the number, the gaps between its frames meanwhile, and all results
    const { soloFrame, runTest } = E, w = window.watch = {}; let last = 0;
    w.reset = () => Object.assign(w, { down: 0, first: 0, gaps: [], rows: [], said: [] }); w.reset();
    const g = document.getElementById('gauge'), now = () => g.children[1].textContent;
    new MutationObserver(() => { if (g.matches('.on') && w.said.at(-1) !== now()) w.said.push(now()); })
      .observe(g, { attributes: true, childList: true, subtree: true });
    addEventListener('mousedown', () => { w.down ||= performance.now(); }, true);
    E.soloFrame = (...a) => { const now = performance.now(); if (E.programs.some(p => p.head)) { w.first ||= now; w.gaps.push(now - last); } last = now; return soloFrame(...a); };
    E.runTest = async t => { const r = await runTest(t); w.rows.push(r); return r; };
  })()`);
  for (const [i, id] of (await b.eval('E.segments.filter(g => !g.part).map(g => g.id)')).entries()) {
    const n = i + 1, { say, check } = await b.eval(`E.physics('${id}')`), [, from, to] = /this (\S+) to (\S+?)\. /.exec(say), tell = (...rows) => console.log(rows.map(r => `     ${r}`).join('\n'));
    await key(String(n)); await until(`E.ui.act === '${id}'`); await settled(); await sleep(1500); console.log(`\n${id}`);
    let t = Date.now(); const took = () => ((Date.now() - t) / 1000).toFixed(1);
    await key('e'); await until(`E.ui.panel === 'editor' && +getComputedStyle(document.getElementById('editor')).opacity > 0.9`); const opened = took(); await sleep(300);
    tell(`${await text('#pick option:checked')}, open after ${opened} s`, say, await b.eval(`(rows => rows[rows.findIndex(r => r.includes('Drag this')) + 1].trim())(document.getElementById('text').value.split('\\n'))`));
    const at = await it(i % 2 ? '#ink .hint .n' : '#ink .it'); if (!at) { expect('its line can be seen', false); continue; }
    await move(...at); expect('its number is under the pointer', await b.eval(`getComputedStyle(document.getElementById('text')).cursor`) === 'ew-resize'); await shot(`line-${n}-${id}-before`);
    const told = () => b.eval(`({ first: (watch.first - watch.down).toFixed(), gap: Math.max(...watch.gaps).toFixed(),
      said: watch.said.join(' → ') })`);
    await b.eval('watch.reset()'); await drag(...at, to === '0' ? -165 : 30 * (to - from) + 5, 0, 30, 60); await compiled();
    const { first, gap } = await told(); await shot(`line-${n}-${id}-after`);
    tell(`${await text('#verdict')} The picture took the number after ${first} ms; its longest gap was ${gap} ms.`);
    t = Date.now(); const red = await answer(false), s1 = took(), g = await gauge(); await shot(`line-${n}-${id}-checked`);
    const rows = await b.eval(`watch.rows.slice(-${red.total}).filter(r => !r.pass).map(r => [r.name, ': ', E.number(r.got), ' ', r.unit,
      ', known ', E.number(r.expect), ', at most ', +((r.relative ? 100 : 1) * (r.limit ?? 0)).toPrecision(3), r.relative ? ' % off' : ' off']
      .join(''))`);
    tell(`${red.passed} of ${red.total} after ${s1} s. ${red.lines.join(' ')}`, ...rows.map(r => `  ${r}`), `In the picture: ${(await told()).said}`);
    expect('the picture says in red what stands at the foot of the editor', same(g, red.lines[0]), `${q(g)}, ${red.lines[0]}`);
    await click('#revert'); const well = await gauged('white', 8000);
    expect('after Revert it says in white that all is well, and goes', well && await gone(5000), q(await gauge()));
    t = Date.now(); const green = await answer(); tell(`after Revert ${green.passed} of ${green.total} in ${took()} s. ${green.lines.join(' ')}`);
    expect('it turns its check red, and Revert makes everything right again', red.lines[0]?.startsWith(check) && green.passed === green.total);
    await key('Escape'); await sleep(600);

    const label = await text(press); await b.eval('watch.reset()');
    const again = await pressed(+to), its = await told(); await shot(`line-${n}-${id}-pressed`);
    tell(`${label}. In the picture: ${its.said}. Its longest gap was ${its.gap} ms. ${again.passed} of ${again.total}.`);
    expect(`“${label}” does the same by itself`, again.right && again.passed === red.passed && again.lines[0] === red.lines[0], again.said);
    await key('Escape'); await sleep(600); const back = await reads('Put everything back'); await click(press);
    const whole = await gauged('white', 8000) && await changed() === '' && await reads(label);
    expect('pressed again, it puts everything back', back && whole, await changed()); await gone(5000);
  }
  expect('no console errors', !errors.length, errors[0]);
}

async function ending([passed, total]) {
  const act = await ui('act'); await b.eval(`document.querySelector('[data-do=film]').click()`); expect('Watch returns to the film', await mode('tour'));
  await settled(); expect('at this act', await b.eval(`E.segments[${await segment()}].id`) === act, act);
  await key('9'); await settled(); await key('ArrowRight'); await settled();
  expect('→ after the last act is the coda', await segment() === 9, await segment());
  await until('E.ui.T > 243'); const [count, line] = await b.eval('[E.ui.shown, E.overlay.said(E.ui.T)[0]?.text]');
  expect('a line of it counts the pictures that were shown', count > 100 && line === `${count.toLocaleString('en')} pictures, each one computed while you watched.`, line); await until('E.ui.T > 250', 20000); await shot('16-coda');
  expect('the film ends by itself', await until(`E.ui.mode === 'end'`, 20000)); await sleep(3500); await shot('17-end');
  expect('the line is back', await shown('#rule'));
  const credits = await text('#credits'), told = credits.split(' ')[0];
  expect('credits state lines, checks and frames', new RegExp(`lines of source · ${passed} of ${total} checks passed · [\\d,]+ frames drawn`).test(credits), credits);
  expect('the score of the film stands above them', await b.eval(`(c => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.filter((v, i) => i % 4 === 3 && v > 60).length > 5000)(document.querySelector('#score canvas'))`));
  const [notes, instruments] = await b.eval('[E.score.counts.notes.toLocaleString("en"), E.score.counts.instruments]'), caption = await text('#score figcaption');
  expect('with the number of its notes', caption === `${notes} notes · ${instruments} instruments · 0 recordings`, caption);
  expect('and every act can be clicked in it', await b.eval(`[...document.querySelectorAll('#acts button')].every(b => {
    const r = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })`));

  await click('#end [data-do=source]'); await sleep(900); await shot('18-source');
  expect('Read the source opens the reader', await shown('#reader') && (await text('#reader .ink')).includes('CORE'));
  expect('and counts the same lines as the credits', (await text('#extent')).startsWith(`${told} lines in`), `${told}, ${await text('#extent')}`);
  near('which is what the build counted in the files themselves', +told.replaceAll(',', ''), await b.eval('E.build.lines'), 0);
  await b.eval(`[...document.querySelectorAll('#files button')].find(b => b.textContent.startsWith('overlay.js')).click()`); await sleep(200);
  expect('files can be chosen', (await text('#file')).endsWith('src/ui/overlay.js')); await shot('19-source-file');
  await key('s'); await sleep(300); expect('S closes it', await ui('panel') === '');
  const [first, ...others] = await b.eval(`[...document.querySelectorAll('#end .choices button')].map(b => Math.round(b.getBoundingClientRect().y))`);
  expect('what the last page offers stands in one row', others.length === 4 && (width < 1280 || others.every(y => y === first)), others.join());
  if (!standIn) {
    const { right, said } = await pressed(0, '#end [data-do=change]'); await shot('19-changed');
    expect('Change the physics leads to the hole, moves its number, and its check fails', right && await ui('act') === 'hole', said);
    await click('#revert'); await sleep(200); await key('Escape'); await sleep(500);
    await b.eval(`E.ui.mode = document.body.dataset.mode = 'end'`); await sleep(1500);         // once more, without the whole film before it
  }
  await click('#end [data-do=begin]'); expect('Watch again starts over', await mode('tour') && await ui('T') < 2);
  await key('0'); expect('0 goes back to the title', await mode('title')); await settled();
}

async function windows() {
  await resize(1100, 700, 2); await sleep(600);
  expect('a new window size and pixel ratio are followed', await b.eval(`document.getElementById('hud').width === 2200
    && Math.abs(E.canvas.width / E.canvas.height - 1100 / 700) < 0.01`));
  await resize(2200, 900, 1); await sleep(600);
  expect('one too wide to have bars darkens the picture behind its tools', await b.eval(`document.body.classList.contains('wide')`));
  await resize(width, height, dpr);

  await key('Enter'); await mode('tour');
  await resize(390, 844, 1); await key('3'); await settled(); await until('E.ui.T > 60.5'); await move(200, 420); await sleep(500);
  const [top, bottom] = await b.eval(`(r => [r.top / innerHeight, r.bottom / innerHeight])(document.getElementById('tools').getBoundingClientRect())`), above = await inked(top, bottom), below = await inked(bottom, 0.42);
  expect('on a phone the name of the act stands below the buttons', await shown('#tools') && above === 0 && below > 200, `${above} pixels among them, ${below} below`); await shot('19-phone');
  await resize(width, height, dpr);
  // As if the GPU had been busy while the page loaded:
  await b.eval('Object.assign(E.byId.galaxy, { cost: { full: 60, fixed: 0 }, film: 0.5 })');
  await key('2'); await settled(); await until('E.ui.T > 34');
  expect('an act that was slow only while loading grows back', await b.eval('E.byId.galaxy.res') === 1, await b.eval('E.byId.galaxy.res'));
  // As if the browser had begun to save the battery: it draws at every second refresh only.
  await b.eval(`(() => { const every = window.every = requestAnimationFrame.bind(window); window.requestAnimationFrame = f => every(() => every(f)); })()`);
  await sleep(4000);
  expect('a battery saver does not make it smaller', await b.eval('E.byId.galaxy.res') === 1, await b.eval('E.byId.galaxy.res'));
  await b.eval('window.requestAnimationFrame = every');
  if (await b.eval(`(E.byId.hole.controls || []).some(c => c.id === 'load')`)) {      // the stand-in act has a slider that makes it slow
    await key('3'); await until('E.ui.T >= 56'); await settled(); await key('Escape'); await mode('explore'); await settled();
    const res = []; await b.eval('E.byId.hole.c.load = 24000');
    for (let i = 0; i < 14; i++) { await sleep(700); res.push(await b.eval('E.byId.hole.res')); }
    const last = res.at(-1), falling = res.every((r, i) => !i || r <= res[i - 1]);
    expect('a slow act is drawn smaller, step by step', last < 1 && last >= 0.5 && falling, res.join(' '));
    await b.eval('E.byId.hole.c.load = 0');
  }
}

async function fingertips() {
  await b.eval(`location.hash = '#hole'`);
  expect('an address ending in #hole goes there', await mode('explore') && await until(`E.ui.act === 'hole'`)); await settled(); await fingers(true);
  const x = width * 0.42, y = height / 2, input = name => b.eval(`E.input.${name}`), yaw = await input('yaw');
  await touch('touchStart', [x, y]);
  for (let i = 1; i <= 8; i++) { await touch('touchMove', [x + 12 * i, y]); await sleep(16); }
  await touch('touchEnd'); expect('one finger turns the picture', Math.abs(await input('yaw') - yaw) > 0.1);
  await sleep(1200); const turned = await input('yaw');
  await touch('touchStart', [x - 40, y]); await touch('touchStart', [x - 40, y], [x + 40, y]);
  for (let i = 1; i <= 8; i++) { await touch('touchMove', [x - 40 - 8 * i, y], [x + 40 + 8 * i, y]); await sleep(16); }
  near('two fingers zoom', await input('tzoom'), 80 / 208, 0.05);
  await touch('touchEnd', [x - 104, y]); await touch('touchMove', [x + 60, y]); await touch('touchEnd'); await sleep(100);
  near('and do not turn it, even when one is lifted', await input('yaw'), turned, 0.05);
  if (!standIn) {
    await key('e'); await sleep(900); const [u, v] = await it(width > 820 ? '#ink .hint .n' : '#ink .it'), was = await b.eval(`document.getElementById('text').value`), top = () => b.eval(`document.getElementById('page').parentElement.scrollTop`), before = await top();
    await touch('touchStart', [u, v]); for (let i = 1; i <= 8; i++) { await touch('touchMove', [u - 24 * i, v]); await sleep(30); } await touch('touchEnd'); await compiled();
    expect('a finger can drag a number in the editor', await changed() === 'hole.image hole.probe hole.ring' && await text('#ink .it') === '0.0', `${await text('#ink .it')} in ${await changed()}`);
    await touch('touchStart', [u, v]); for (let i = 1; i <= 8; i++) { await touch('touchMove', [u, v - 12 * i]); await sleep(30); } await touch('touchEnd'); await sleep(300);
    expect('and scroll it', await top() > before + 40 && await text('#ink .it') === '0.0', `${before} → ${await top()}`);
    await click('#revert'); await sleep(400); expect('Revert is there for fingers too', await b.eval(`document.getElementById('text').value`) === was); await key('Escape'); await sleep(300);
  }
  if (!standIn) {
    await chip(); await touch('touchStart', [x - 40, y]); await touch('touchStart', [x - 40, y], [x + 40, y]); await sleep(60); await touch('touchEnd'); await sleep(500);
    expect('two fingers on the chip break nothing', await sentence() === '', await sentence());
    await touch('touchStart', [x, y]); await touch('touchEnd'); await sleep(700); expect('one finger breaks a gate', /^Gate /.test(await sentence()), await sentence());
  }
  await fingers(false); await b.eval('E.resetInput()');
}

/* In full screen a browser keeps the first Esc for itself, unless the page asks for it. A window that is made to look like another cannot fill a screen. */
async function wholeScreen() {
  await b.S('Emulation.clearDeviceMetricsOverride'); await b.S('Page.bringToFront'); native = true; const full = '!!document.fullscreenElement';
  await key('0'); await mode('title'); await settled(); await key('f'); expect('F fills the screen', await until(full, 3000)); await key('Enter'); await mode('tour'); await until('E.ui.T > 1');
  await key('Escape'); expect('Esc then belongs to the page', await until(`E.ui.mode === 'explore'`, 3000) && await b.eval(full), await b.eval(full)); await settled();
  await key('?'); await sleep(300); await key('Escape'); await sleep(300); expect('also when it closes a panel', await ui('panel') === '' && await b.eval(full));
  await key('f'); expect('F ends it', await until(`!(${full})`, 3000)); native = false; await resize(width, height, dpr); await sleep(300);
}

// From here on the page is made to fail, so its errors are not counted.
async function trouble() {
  const headline = () => text('#fault h2'), lose = `document.getElementById('gl').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext()`;
  await b.eval(lose); expect('a lost GPU is explained', await mode('fault')); await sleep(900); await shot('20-lost');
  const born = await b.eval('performance.timeOrigin'); await click('#again'); await sleep(1500); expect('with a way back', await b.eval('performance.timeOrigin') !== born);
  await open(); await until(`parseInt(document.getElementById('done').textContent) > 60`); await b.eval(lose); await sleep(3000);
  const said = await headline();
  expect('also when it is lost while the film loads', await b.eval('document.body.dataset.mode') === 'fault' && said.includes('reset'), said);

  if (standIn) {                                                          // stand-in acts can be told to misbehave
    await open('broken=life'); await mode('title');
    expect('an act whose shader is refused is left out', (await text('#lost')).includes('Copies') && !await b.eval('!!E.byId.life'), await text('#lost'));
    await sleep(3000); await shot('21-without');
    await open('throws=chip&early&stuck=planet'); await mode('title');
    expect('so is one that throws while it loads or rehearses', await text('#lost') === 'Not available on this GPU: A world, Sand', await text('#lost'));
    await open('throws=nerve'); await mode('title'); await key('Enter'); await mode('tour'); await key('7');
    expect('an act that throws is named', await mode('fault') && (await headline()).includes('Signals')); await sleep(900); await shot('22-stopped');
    await click('#skip'); expect('and the film can go on without it', await mode('tour')); await settled();
    expect('at the next act', await segment() === 7, await segment());
  }
  await open(); await until(`parseInt(document.getElementById('done').textContent) > 20`); await key('PageDown'); const promise = await text('#invite');
  expect('a presenter who presses the button too early is told that the film will start', promise === 'The film starts as soon as it is ready.', promise);
  expect('and it does, by itself', await mode('tour') && await until('E.ui.T > 0.5')); await key('0'); await mode('title'); await settled();
  await key('ArrowRight'); expect('on the title the same button begins', await mode('tour'));
  await b.S('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }); await open(); await mode('title');
  expect('reduced motion: no flash between acts', await b.eval(`E.segments.every(g => g.kind !== 'flash')`));
  await b.eval(`{ const draw = E.tourFrame; window.dimmest = 1; E.tourFrame = (T, dt, how) => { dimmest = Math.min(dimmest, how.fade); return draw(T, dt, how); }; }`);
  await key('Enter'); await until('E.ui.T > 2.8'); const dimmest = await b.eval('dimmest'); expect('and the bang is a quarter as bright', Math.abs(dimmest - 0.25) < 0.02, dimmest);
  await b.S('Emulation.setEmulatedMedia', { features: [] });
  await b.S('Page.addScriptToEvaluateOnNewDocument', { source: `const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...a) { return kind === 'webgl2' ? null : get.call(this, kind, ...a); }` });
  await open(); const why = await mode('fault') && await text('#fault p');
  expect('a browser without WebGL2 is told so, and what helps if it has only switched it off', /WebGL2.*quit the browser.*Chrome, Edge/.test(why), why);
  const old = await b.eval('performance.timeOrigin'); await click('#again'); await sleep(900); expect('and can try again', await b.eval('performance.timeOrigin') !== old); await mode('fault'); await sleep(900); await shot('23-refused');
}

async function everything() {
  const visit = async (name, run) => { console.log(`\n${name}`); return run(); };
  await visit('title', titleCard); await visit('film', film); const result = await visit('checks', checks);
  await visit('explore', explore); await visit('gates', gates); await visit('shaders', shaders); await visit('end', () => ending(result));
  await visit('window', windows); await visit('touch', fingertips); await visit('full screen', wholeScreen);
  expect('no console errors', !errors.length, errors[0]);
  await visit('trouble', trouble); errors.length = 0;
}

async function scripted(steps) {
  const does = { key: k => key(k === 'Space' ? ' ' : k), type, click, shot, sleep: ms => sleep(+ms) }, moves = { move, drag, wheel };
  for (const step of steps.split(';').filter(Boolean)) {
    const [, verb, rest] = /^(\w+):?([^]*)$/.exec(step.trim());
    if (verb === 'eval') console.log('  ', JSON.stringify(await b.eval(rest)));
    else if (verb === 'mode') expect(`reaches ${rest}`, await mode(rest));
    else if (does[verb]) await does[verb](rest);
    else if (moves[verb]) await moves[verb](...rest.split(',').map(Number));
    else throw new Error(`no such step: ${verb}`);
  }
}

try {
  if (a.touch) await fingers(true);
  await b.S('Page.addScriptToEvaluateOnNewDocument', { source: WATCH }); await open(); standIn = await b.eval(`document.scripts[0].textContent.includes('stand-in failure')`);
  await (a.do ? scripted(a.do) : a.lines ? lines() : everything());
} catch (e) { failed++; console.error(String(e.stack || e)); } finally { await b.close(); }
if (errors.length) console.log(`${errors.length} console error(s)`);
if (!a.do) console.log(failed ? `\n${failed} failed` : '\nall as expected');
process.exit(failed || errors.length ? 1 : 0);
