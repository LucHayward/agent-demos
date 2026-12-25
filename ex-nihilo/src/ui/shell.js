/* ─────────────────────────────────────────────────────────────────────────────
   SHELL — runs the whole thing: load, title, film, credits, explore.
   The page is a small state machine. `mode` says what is on screen and `panel`
   what is open over it; both are attributes of <body> and the style sheet does
   the rest. Every change of subject goes through black.
   ───────────────────────────────────────────────────────────────────────────── */
E.main = async () => {
  const { $, el } = E, body = document.body, canvas = $('gl'), hud = $('hud'), ink = hud.getContext('2d');
  const calm = matchMedia('(prefers-reduced-motion: reduce)'), count = n => n.toLocaleString('en');
  const sent = `<!doctype html>\n${document.documentElement.outerHTML}`, files = E.files(sent);       // as it came: nothing has been added to it yet
  const ui = E.ui = {
    mode: '', panel: '',
    T: 0, shown: 0,                               // film time, and how many pictures of the film have been shown since it began
    t: 0, begun: 0, act: 'web',                   // time in the act being explored, when on that clock it last began, and its name
    paused: false, hush: false, muted: false, notes: false,
    held: false, under: '',                       // paused by a panel, to go on when it closes; and the panel beneath it
    level: 0,                                     // 0 black … 1 picture
    next: null, busy: false,                      // the change waiting for black, and whether it is under way
    testing: false,                               // the checks of the act on screen are running, and need the GPU and the act for themselves
    stale: true,                                  // something changed that a paused picture must show
    inked: false,                                 // the film has left words on the overlay, to be wiped off elsewhere
    cost: null,                                   // what the view in Explore takes, as `s.cost` is what an act takes in the film
    rate: 60,                                     // frames a second, smoothed
  };
  const set = (key, value) => { ui[key] = value; body.dataset[key] = value; ui.stale = true; };
  const flag = (key, on) => { ui[key] = on; body.classList.toggle(key, on); ui.stale = true; };
  const say = text => { if ($('news').textContent !== text) $('news').textContent = text; };

  /* ── trouble ────────────────────────────────────────────────────────────── */
  const fault = (title, text, detail = '', skip = null) => {
    E.score?.stop?.(0.2); set('mode', 'fault'); set('panel', '');
    const box = $('fault');
    box.querySelector('h2').textContent = title; box.querySelector('p').textContent = text; box.querySelector('pre').textContent = detail;
    $('skip').hidden = !skip; $('skip').onclick = skip; $('again').onclick = () => location.reload();
  };
  const reset = () => {
    fault('The graphics driver was reset', 'The browser has taken the GPU away from this page. '
      + 'It can happen after sleep, or when another program needs it. Reload to start again.');
  };
  canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); reset(); });

  /* ── load ───────────────────────────────────────────────────────────────── */
  for (const k in E.overlay.LINE) body.style.setProperty(`--line-${k}`, E.overlay.LINE[k]);
  set('mode', 'loading'); E.initInput(canvas); E.wakeAudio();
  // In full screen a browser keeps the first Esc for itself. Some leave it to the page if they are asked, and then it has to be held down to leave.
  // But a browser that would first put the question to the viewer is not asked.
  let leaving = false;                                                 // the full screen, and not because the browser has ended it
  const wide = async () => {
    leaving = !!document.fullscreenElement; if (leaving) { document.exitFullscreen(); return; }
    try {
      await document.documentElement.requestFullscreen();
      const allowed = await navigator.permissions.query({ name: 'keyboard-lock' }).then(p => p.state, () => 'granted');
      if (allowed === 'granted') await navigator.keyboard.lock(['Escape']);
    } catch {}
  };
  addEventListener('keydown', e => { if (e.key === 'Escape' && document.fullscreenElement) e.preventDefault(); }, true);
  let lost, begun, eager = false;                                      // eager: a key that starts the film was pressed before there was one
  const early = e => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'f') wide(); if (!/^( |Enter|ArrowRight|PageDown)$/.test(e.key)) return;
    e.preventDefault(); eager = true; $('invite').textContent = 'The film starts as soon as it is ready.';
  };
  addEventListener('keydown', early);
  try {
    ({ lost, ...begun } = await E.load(canvas, (p, what) => {
      $('rule').style.setProperty('--p', p); $('task').textContent = what; $('done').textContent = `${Math.floor(100 * p)} %`;
      if (!$('invite').textContent && E.byId.web) $('invite').textContent = `${E.overlay.ask(E.byId.web, E.info)[0]}. Move the ${matchMedia('(pointer: coarse)').matches ? 'finger' : 'mouse'}.`;
    }));
  } catch (e) {
    if (E.gl?.isContextLost()) reset();
    else if (/^This needs/.test(e.message)) {
      fault('This browser cannot show the film', `${e.message} If the film ran here a moment ago, the graphics driver has been reset too often: quit the browser and `
        + 'open the page again. Otherwise take a recent Chrome, Edge, Firefox or Safari with hardware acceleration switched on.');
    } else fault('The film failed to start', 'Something in it does not work on this GPU. The message below says what.', E.trace(e));
    return;
  } finally { removeEventListener('keydown', early); }
  if (calm.matches) for (const g of E.segments) if (g.kind === 'flash') g.kind = 'fade';
  const acts = E.segments.filter(g => !g.part), sound = E.sound();
  const segmentAt = T => Math.max(0, E.segments.findLastIndex(g => T >= g.t0));

  /* ── what is on the page ────────────────────────────────────────────────── */
  const onChange = () => { ui.stale = true; pace.restart(); };         // a slider was moved
  const rewritten = () => {                                            // a shader was. It stays so in the film, and the title and the credits say it.
    onChange(); credits(); if (ui.testing) checks.stop(); gauge.changed();
    const n = E.programs.filter(E.shaders.changed).length;
    for (const p of document.querySelectorAll('.changed')) { p.hidden = !n; p.firstChild.textContent = `${n} shader${n > 1 ? 's' : ''} changed. `; }
  };
  const pick = id => toAct(acts.findIndex(g => g.id === id)), change = () => commands.change();
  const explorer = E.explorer({ ruler: $('ruler'), label: $('label'), facts: $('facts'), pick, change, onChange, onPress() { pause(false); onChange(); } });
  const editor = E.editor({ onChange: rewritten, beforeFirst: () => afresh(), onHand: what => hand(what) });
  const reader = E.reader({ root: $('reader'), files });
  const checks = E.checks({ root: $('checks'), onDone(r) { say(`${r.passed} of ${r.total} checks passed`); credits(); } });
  const gauge = E.gauge({ root: $('gauge'), measure: checks.one });
  const filming = () => ui.mode === 'tour' || ui.mode === 'end', pace = E.pace((scene, res) => { if (filming()) scene.film = res; });
  const stage = E.stage({ ui, filming, onLayout() { explorer.layout(); pace.restart(); if (ui.mode === 'end') score(); } });
  const credits = () => {
    const r = checks.summary, lines = files.reduce((n, f) => n + f.lines, 0), passed = r && `${r.passed} of ${r.total} checks passed`;
    E.figures($('credits'), E.row(`${count(lines)} lines of source`, passed, `${count(E.frame)} frames drawn`));
  };
  // The number that is the physics of the act was taken in hand, moved, let go as it was, or changed. Its own check follows it. All of them are run
  // when the picture has had time to show what comes of it, unless something else has happened by then.
  let hands = 0;
  const hand = async what => {
    if (what === 'moved') { gauge.moves(); return; }
    const mine = ++hands; if (what === 'taken') gauge.take(ui.act); if (!what) gauge.leave(); if (!what || what === 'taken') return;
    if (!await gauge.letGo() || what === 'left') return;
    const { anew } = E.physics(ui.act); if (anew && mine === hands && ui.mode === 'explore' && !ui.next) through(refresh);
    await E.sleep(anew ? 5000 : 2500);
    while (mine === hands && (E.input.down || performance.now() - E.input.moved < 1500)) await E.sleep(250);       // someone turns the picture
    if (mine === hands && ui.panel === 'editor' && !ui.next) commands.check();
  };
  const score = () => {                                                // the whole of the music, on the last page
    const sheet = $('score').querySelector('canvas'), { width, height } = sheet.getBoundingClientRect(), { dpr } = stage.page, music = E.score?.counts;
    $('score').hidden = !music; if (!music) return;
    Object.assign(sheet, { width: Math.round(width * dpr), height: Math.round(height * dpr) });
    E.notes.whole(sheet, dpr * parseFloat(getComputedStyle(document.documentElement).fontSize));
    const recordings = document.querySelectorAll('audio, video').length;
    E.figures($('score').querySelector('figcaption'), E.row(`${count(music.notes)} notes`, `${music.instruments} instruments`, `${recordings} recordings`));
  };
  $('acts').append(...E.segments.map((g, i) => {                       // the film's line can be clicked, one stretch per act
    const s = E.SCRIPT[g.part || g.id], b = el('button', { onclick: () => toAct(i) }, el('span', {}, s.name));
    Object.assign(b.style, { left: `${100 * g.t0 / E.LENGTH}%`, width: `${100 * g.dur / E.LENGTH}%` });
    b.setAttribute('aria-label', g.part ? s.name : `Act ${s.n}, ${s.name}`); return b;
  }));
  const licences = [...document.childNodes].filter(n => n.nodeType === Node.COMMENT_NODE).map(n => `<!--${n.data}-->`);    // they stand outside <html>
  const kilobytes = Math.round(new Blob([sent, ...licences]).size / 1024), libraries = document.querySelectorAll('script[src]').length;
  const requests = performance.getEntriesByType('resource').filter(r => /^https?:/.test(r.name)).length;
  E.figures($('weight'), E.row(`${count(kilobytes)} KB`, `${document.images.length} images`, `${libraries} libraries`, `${requests} network requests`));
  $('lost').textContent = lost.length ? `Not available on this GPU: ${lost.map(id => E.SCRIPT[id].name).join(', ')}` : '';
  if (!document.fullscreenEnabled) for (const b of document.querySelectorAll('#full, .whole')) b.remove();

  /* ── going places ───────────────────────────────────────────────────────── */
  const through = (change, act) => { ui.next = Object.assign(change, { act }); if (ui.testing) checks.stop(); };      // through black; the latest request wins
  const pause = on => {
    if (ui.paused === on) return;
    flag('paused', on); $('pause').textContent = on ? 'Play' : 'Pause'; say(on ? 'Paused' : 'Playing');
    on ? E.score?.pause?.() : (hint(), E.score?.resume?.());
  };
  // The picture can be turned. That is said on every pause, and once when the pointer first moves in the film. It goes with the first drag, or after 4 s.
  let told = false, fading;
  const hint = (text = '', low = false) => {
    clearTimeout(fading); $('hint').classList.toggle('on', !!text); if (!text) return;
    told = true; fading = setTimeout(hint, 4000); $('hint').textContent = text; $('hint').classList.toggle('low', low);
  };
  const invite = now => {
    if (ui.mode !== 'tour' || ui.paused || ui.hush || ui.T < 4 || visitor.still(now)) return;
    const { number, caption } = E.overlay.taken(ui.T, ui.T + 4); if (!number) hint('Drag to look around.', caption);
  };
  const arrive = mode => {
    pause(false); ui.held = false; if (!/loading|leaving/.test(ui.mode)) E.resetInput(); set('mode', mode);      // the letters are not cut away from
    hand(null); if (mode !== 'explore') { if (ui.panel === 'editor') set('panel', ''); ui.under = ''; }      // it belongs to Explore
    pace.restart(); for (const s of E.scenes) s.res = s.film;
  };
  const titleView = (dt, fade) => E.soloFrame('web', ui.t, dt, { part: 'title', free: false, fade });
  const exploreView = (dt, fade) => {
    const g = acts.find(g => g.id === ui.act);
    E.soloFrame(ui.act, ui.t, dt, { fade, T: g.t0 + ui.t % g.dur });
  };
  // A view begins in the dark, so it can be timed there.
  const fit = (scene, view) => { stage.fit(); scene.res = 1; ui.cost = pace.fit(scene, E.whole(E.costOf(() => { ui.t += 1 / 60; view(1 / 60, ui.level); }))); };
  // An act overlaps the end of the one before. When it is reached by a jump, play that part in the dark, so that it starts
  // where the film would have brought it.
  const leadIn = g => {
    const s = E.byId[g.id], part = g.part || 'main', step = 1 / 20, n = Math.min(Math.round(g.lead / step), Math.floor(900 / s.cost.full));
    const draw = t => E.soloFrame(g.id, t, step, { part, free: false, T: g.t0 + t, dur: g.dur, fade: 0 });
    s.enter?.({ part, free: false }); g.on = true;
    E.timed(() => { for (let i = n; i > 0; i--) draw(-i * step); });
  };
  const play = async g => {
    E.segments.forEach(s => { s.on = false; });                        // makes the director enter each act afresh
    ui.T = g.t0; pause(false); if (!g.t0) ui.shown = 0;
    if (g.t0) { arrive('tour'); stage.fit(); leadIn(g); }              // from the title there is no cut: its letters stay until the music is ready
    await sound.start('tour', g.t0); ui.T = sound.join();
    if (!g.t0) { arrive('tour'); visitor.rest(); }                     // nothing but the letters while they fall
  };
  const explore = (id, move) => {
    arrive('explore'); ui.act = id; ui.t = ui.begun = 0;
    E.byId[id].enter?.({ part: 'free', free: true });
    explorer.show(id); if (ui.panel === 'editor') edit(id, move);
    fit(E.byId[id], exploreView);
    sound.start('free', 0, id); say(`Exploring act ${E.SCRIPT[id].n}, ${E.SCRIPT[id].name}`);
  };
  // It has been on the screen for t seconds already if the film has only just been loaded. Then a light runs through the letters: everything is ready.
  const title = ({ t = 0, cost } = {}) => {
    const { web } = E.byId; arrive('title'); ui.t = t; $('title').style.animation = t > 1.2 ? 'arrive .8s both' : '';
    if (web) web.lit = t || Infinity;
    if (t) { ui.level = 1; ui.cost = pace.fit(web, cost); } else if (web) { web.enter({ part: 'title', free: false }); fit(web, titleView); }
    sound.start('title');
  };
  const linked = () => E.byId[location.hash.slice(1)]?.id;             // ex-nihilo.html#hole opens at an act
  addEventListener('hashchange', () => { const id = linked(); if (id) through(() => explore(id)); });

  // Step by whole acts from wherever we are, or are already going.
  const here = () => ui.next?.act ?? (ui.mode === 'explore' ? acts.findIndex(g => g.id === ui.act) : segmentAt(ui.T));
  const toAct = i => {
    const list = ui.mode === 'explore' ? acts : E.segments, g = list[clamp(i, 0, list.length - 1)];
    through(ui.mode === 'explore' ? () => explore(g.id) : () => play(g), list.indexOf(g));
  };
  const dark = () => !/title|leaving|tour|end|explore/.test(ui.mode) || ui.panel === 'checks' || ui.testing;          // nothing is showing, or the tests have the GPU
  const onScreen = () => ui.mode === 'tour' ? E.segments[segmentAt(ui.T)].id : ui.act;
  // Whatever is open over the picture holds it still, except the editor, which is there to change it. What was open before comes back afterwards.
  const hold = () => { if (!ui.paused) { ui.held = true; pause(true); } };
  const settle = () => { if (ui.panel && ui.panel !== 'editor') { pause(false); hold(); } };                    // it was opened while the subject was changing
  const refresh = () => { ui.begun = ui.t; E.byId[ui.act].enter?.({ part: 'free', free: true }); onChange(); };
  // In an old universe hardly anything moves, whatever gravity does. Before the first change such an act begins again.
  const afresh = async () => {
    if (ui.mode !== 'explore' || ui.next && ui.next !== refresh || !(ui.t - ui.begun > E.physics(ui.act).old)) return;
    through(refresh); while (ui.next === refresh && !dark()) await E.painted();
    if (ui.next === refresh) { ui.next = null; if (ui.mode === 'explore') refresh(); }     // it went dark for the checks, which wait for this change
  };
  const edit = (id, move) => { editor.open(id).then(() => move && ui.panel === 'editor' && ui.act === id && editor.move()).catch(stopped); };
  let opener = null;                                                   // the button that a keyboard opened the panel with. It gets the focus back
  const open = name => {
    if (ui.panel && ui.panel !== 'editor') commands.close();
    if (!ui.panel) opener = document.activeElement?.matches('button:focus-visible') ? document.activeElement : null;
    if (name !== 'editor') hold();
    ui.under = ui.panel === 'editor' && name !== 'editor' ? 'editor' : '';
    set('panel', name); $(name).focus({ preventScroll: true });
  };

  const commands = {
    begin() {
      const first = () => play(E.segments[0]); if (ui.mode !== 'title') { through(first); return; }
      set('mode', 'leaving'); E.painted().then(first).then(settle).catch(stopped);  // the words are on their way before anything can hold up the page
    },
    film() { through(() => play(acts.find(g => g.id === ui.act))); },
    explore() { const id = onScreen(); through(() => explore(id)); },
    title() { through(title); },
    act(n) { const i = acts.findIndex(g => E.SCRIPT[g.id].n === n); if (i >= 0) toAct(i); },
    next() { toAct(here() + 1); },
    previous() {                                                       // as on any player, first back to the start of this one
      const i = here(), late = ui.mode === 'tour' && !ui.next && ui.T - E.segments[i].t0 > 3;
      toAct(late ? i : i - 1);
    },
    tap() {                                                            // a click on the picture. Some acts have a use for it
      const { tap, miss } = E.byId[ui.act] ?? {}; if (ui.mode !== 'explore' || ui.next || dark() || !tap) return;
      if (tap(E.input)) { pause(false); onChange(); } else hint(miss, $('said').classList.contains('on'));
    },
    pause() {
      pause(!ui.paused); if (!ui.paused || ui.mode !== 'tour') return;
      const { number, caption } = E.overlay.taken(ui.T, ui.T); hint('Paused. Drag to look around.', caption || number && body.classList.contains('wide'));
    },
    mute() {
      flag('muted', !ui.muted); if (E.score) E.score.muted = ui.muted;
      $('mute').textContent = ui.muted ? 'Unmute' : 'Mute'; say(ui.muted ? 'Sound off' : 'Sound on');
    },
    fullscreen: wide,
    hush() {
      const turn = () => flag('hush', !ui.hush);                       // in Explore the picture then takes the whole window
      ui.mode === 'explore' ? through(turn) : turn();
    },
    notes() { if (ui.mode === 'tour') { flag('notes', !ui.notes); say(ui.notes ? 'Notes shown' : 'Notes hidden'); } },
    help() { open('help'); },
    checks() { open('checks'); checks.run(editor.ready()); },
    async check() {                                                    // those of the act on screen, beside its picture
      hands++; if (ui.testing) return;
      ui.testing = true; await editor.ready(); if (!ui.next) editor.answer(await checks.act(ui.act, editor.answer));
      await E.painted(); ui.testing = false; onChange();                // the tests leave an act as they find it, whatever has become of it
    },
    // One press does what the line of an act says, and another puts everything back. From anywhere but an act it is that of the hole.
    change() {
      const id = /tour|explore/.test(ui.mode) ? onScreen() : 'hole', { now, there } = E.physics(id), exploring = ui.mode === 'explore';
      if (exploring && there()) { commands.restore(); return; }
      if (there() || now() === undefined) editor.restore();            // the line may have been written over
      if (exploring) { pause(false); edit(id, true); open('editor'); } else through(() => { open('editor'); explore(id, true); });
    },
    restore() {
      const exploring = ui.mode === 'explore'; hands++; if (exploring && E.physics(ui.act).moved()) gauge.take(ui.act);
      editor.restore(); if (exploring) refresh(); gauge.letGo();       // what has flown apart does not come together again by itself
    },
    source() { reader.open(ui.mode === 'end' ? '' : onScreen()); open('reader'); },
    editor() {
      if (ui.mode === 'explore') { edit(ui.act); open('editor'); return; }
      const id = onScreen(); through(() => { open('editor'); explore(id); });
    },
    close() {
      const was = ui.panel; if (was === 'editor') hand(null); set('panel', ui.under); ui.under = ''; document.activeElement?.blur(); if (!ui.panel) opener?.focus();
      if (was === 'checks' || ui.testing) checks.stop();
      if (was === 'checks') onChange();
      if (ui.held) pause(false);
      ui.held = false;
    },
  };
  const visitor = E.controls({ ui, canvas, commands });
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && !leaving && ui.mode === 'tour' && !ui.panel) hint('Esc once more to explore, F for the full screen.', E.overlay.taken(ui.T, ui.T + 4).caption);
  });
  // A canvas alone does not keep a display from going to sleep. It stays on while the film runs, and for half an hour after the last key or touch.
  let lamp = null, touched = 0;
  for (const type of ['keydown', 'pointerdown', 'pointermove', 'wheel']) addEventListener(type, () => { touched = performance.now(); }, { capture: true, passive: true });
  const wake = now => {
    const on = !document.hidden && (ui.mode === 'tour' && !ui.paused || now - touched < 18e5); if (on === !!lamp) return;
    if (!on) { lamp.then(lock => lock?.release()); lamp = null; return; }
    const mine = lamp = Promise.resolve(navigator.wakeLock?.request('screen')).then(lock => {
      lock?.addEventListener('release', () => { if (lamp === mine) lamp = null; }); return lock;           // a browser takes it back when the page is hidden
    }, () => null);
  };

  /* ── every frame ────────────────────────────────────────────────────────── */
  // Whoever has asked for less motion gets the brightest moments darker (tools/flash.mjs finds them): the bang, the white of the clouds, the last storm of
  // spikes. By how much, and when.
  const GLARE = [[0.75, 1.7, 2, 2.6, 4.5], [0.4, 188.8, 189.5, 191.5, 192.5]];
  const soften = T => calm.matches ? 1 - GLARE.reduce((sum, [k, ...when]) => sum + k * pulse(...when, T), 0) : 1;
  let spoken;                                                          // the line that was last read out
  const filmFrame = (dt, elapsed, fade) => {
    const i = segmentAt(ui.T), g = E.segments[i], next = E.segments[i + 1], t = ui.T - g.t0;
    if (next && t > g.dur && !ui.next) toAct(i + 1);                   // an act is missing here: do not wait for it
    if (ui.mode === 'tour' && ui.T >= E.LENGTH) { set('mode', 'end'); credits(); sound.start('end', E.LENGTH); say('The end'); }
    const scene = E.byId[g.id], alone = !next || ui.T < next.t0 - next.lead; ui.shown++;
    pace.draw(scene, scene.cost, elapsed, alone, () => E.tourFrame(ui.T, dt, { fade: fade * soften(ui.T) }));
    E.overlay(ink, hud.width, hud.height, ui.T, { dpr: stage.page.dpr, words: !ui.hush, alpha: fade, notes: ui.notes });
    const [line] = E.overlay.said(ui.T);
    if (line?.line !== spoken) { spoken = line?.line; if (line) say(line.text.replaceAll('\n', ' ')); }      // once, though its number may count on
  };
  const exploreFrame = (dt, elapsed, fade, now) => {
    stage.aim(elapsed); pace.draw(E.byId[ui.act], ui.cost, elapsed, true, () => exploreView(dt, fade)); explorer.update(now, ui.rate);
    canvas.classList.toggle('hand', !!E.byId[ui.act].hand);
  };

  // Moves the picture towards black while a change is waiting, makes the change there, and brings the picture back. False: nothing to draw yet.
  const curtain = dt => {
    if (!ui.next) {
      if (ui.level < 1) { ui.level = Math.min(1, ui.level + dt / (ui.mode === 'title' ? 1.6 : 0.35)); ui.stale = true; }
      return true;
    }
    ui.level = Math.max(0, ui.level - dt / 0.2);
    if (!ui.level && !ui.busy) {
      const change = ui.next; ui.busy = true;
      Promise.resolve().then(change).then(settle).catch(stopped).finally(() => { ui.busy = false; if (ui.next === change) ui.next = null; });
    }
    return !ui.busy;
  };

  let last = performance.now(), owed = 0;                              // frames still to be drawn of a paused picture that has changed
  const tick = now => {
    requestAnimationFrame(tick);
    const elapsed = clamp((now - last) / 1000, 0, 0.1), dt = clamp(elapsed, 1 / 240, 1 / 20);
    if (!dark() && pace.early(elapsed, filming())) return;
    wake(now); last = now; if (dark()) return;
    body.classList.toggle('idle', ui.mode === 'tour' && !ui.panel && !ui.paused && visitor.still(now));
    if (!curtain(dt)) return;
    stage.fit();
    const I = E.input, aiming = ui.mode === 'explore' && E.byId[ui.act].tap && now - I.moved < 500;
    const looking = I.down || Math.abs(I.vyaw) + Math.abs(I.vpitch) > 1e-4 || Math.abs(I.tzoom - I.zoom) > 1e-3 || aiming;
    if (I.down) { told = true; hint(); } else if (!told) invite(now);
    if (ui.stale) { ui.stale = false; owed = 20; }                     // some acts build their picture up over several frames
    if (ui.paused && !looking && !owed && !ui.next && !stage.sliding()) return;                             // a still picture costs nothing
    owed = Math.max(0, owed - 1); ui.rate += (1 / dt - ui.rate) * 0.04;
    const film = filming(), step = ui.paused ? 1e-5 : dt, fade = smooth(0, 1, ui.level);
    E.updateInput(dt, !film || ui.paused);
    if (!ui.paused && !film) ui.t += dt;
    if (!ui.paused && film && !ui.next) ui.T = ui.mode === 'tour' ? sound.follow(ui.T, elapsed) : ui.T + dt;
    try {
      if (film) filmFrame(step, elapsed, fade);
      else {
        if (ui.inked) ink.clearRect(0, 0, hud.width, hud.height);
        if (ui.mode === 'explore') exploreFrame(step, elapsed, fade, now);
        else if (E.byId.web) pace.draw(E.byId.web, ui.cost, elapsed, true, () => titleView(step, fade));
      }
      ui.inked = film;
    } catch (e) { stopped(e); }
  };

  // An act threw. Say so, and offer the rest of the film.
  const stopped = e => {
    if (E.gl.isContextLost()) { reset(); return; }
    console.error(e);
    const mode = ui.mode, exploring = mode === 'explore', list = exploring ? acts : E.segments;
    const i = exploring ? acts.findIndex(g => g.id === ui.act) : segmentAt(ui.T);
    const skip = () => { ui.level = 0; set('mode', mode); toAct(i + 1); };                    // already black: do not draw it again on the way out
    fault(`“${E.SCRIPT[list[i].id].name}” stopped working`, 'The other acts are not affected.', E.trace(e), i + 1 < list.length && skip);
  };

  if (E.dev) window.E = E;                                             // ?dev hands the engine to the console, and to tools/ui.mjs
  try {
    if (!linked()) { title(begun); if (eager) commands.begin(); } else if (!begun.t) explore(linked());
    else { title(begun); set('mode', 'leaving'); through(() => explore(linked())); }
  } catch (e) { stopped(e); }
  requestAnimationFrame(tick);
};
