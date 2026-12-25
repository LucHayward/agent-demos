/* ─────────────────────────────────────────────────────────────────────────────
   DIRECTOR — what is on screen, when. One clock, one timeline, 128 bars.
   120 bpm in 4/4 makes a bar exactly two seconds, so every cut lands on a beat.
   ───────────────────────────────────────────────────────────────────────────── */
E.BAR = 2; E.BEAT = 0.5;
E.TIMELINE = [
  // scene, start, length (s), seconds of overlap with the scene before, transition
  { id: 'web',    t0: 0,   dur: 32, lead: 0,   kind: 'cut' },
  { id: 'galaxy', t0: 32,  dur: 24, lead: 2,   kind: 'zoom' },
  { id: 'hole',   t0: 56,  dur: 32, lead: 1.5, kind: 'zoom' },
  { id: 'planet', t0: 88,  dur: 24, lead: 2,   kind: 'fade' },
  { id: 'land',   t0: 112, dur: 32, lead: 1.5, kind: 'fade' },
  { id: 'life',   t0: 144, dur: 24, lead: 1,   kind: 'fade' },
  { id: 'nerve',  t0: 168, dur: 24, lead: 2,   kind: 'fade' },
  { id: 'chip',   t0: 192, dur: 24, lead: 0.5, kind: 'flash' },
  { id: 'mind',   t0: 216, dur: 24, lead: 1.5, kind: 'fade' },
  { id: 'web',    t0: 240, dur: 16, lead: 3,   kind: 'fade', part: 'coda' },
];
E.LENGTH = 256;
E.ASPECT = 2.2;                                  // the tour's frame: 70 mm film
const MAX_W = [1152, 1600, 1920, 2560];          // widest internal render per quality tier

/* ── boot ─────────────────────────────────────────────────────────────────── */
E.open = (canvas, q = E.q) => {                  // the engine, and nobody on the stage yet
  E.initGL(canvas);
  E.q = q;
  E.initShared();
  E.post = new E.Post();
};
// An act makes its entrance. It has its shaders and controls, but nothing is compiled or computed.
E.cast = id => {
  const [, make] = E.factories.find(([x]) => x === id), s = make(E);
  s.id = id; s.res = s.res || 1; s.c = {};
  const home = () => { for (const c of s.controls || []) s.c[c.id] = c.value; }, enter = s.enter;
  s.enter = how => { if (!how?.free) home(); enter?.call(s, how); };                          // what was set in explore mode stays out of the film
  home(); E.scenes.push(s); E.byId[id] = s;
  return s;
};
// Start every compile, then let the driver work through them in parallel.
E.compile = async list => {
  for (const p of list) if (!p.started) p.start();
  while (list.filter(p => p.done()).length < list.length) await new Promise(r => setTimeout(r, 16));
  list.forEach(p => p.finish());
};
// init() may be a generator (or async generator) that yields 0..1, or nothing, so the page can breathe: that is when between() is called, and waited for.
E.prepare = async (s, between) => {
  const it = s.init?.(); let k = 0;
  if (it && (it[Symbol.asyncIterator] || it[Symbol.iterator])) { for await (const p of it) await between(k = p ?? k); } else await it;
  await between(1);
};
E.boot = async (canvas, { q, only } = {}) => {
  E.open(canvas, q);
  for (const [id] of E.factories) if (!only || only.includes(id)) E.cast(id);
  E.segments = E.TIMELINE.filter(x => E.byId[x.id]);
  await E.compile(E.programs.slice());
  for (const s of E.scenes) {
    await E.prepare(s, () => new Promise(r => setTimeout(r)));
    await s.later;                               // an act may go on computing after init(). The page does not wait for that, but the tools do: every run shows the same frames
  }
};

/* ── sizing ───────────────────────────────────────────────────────────────── */
E.res = 1;
E.setSize = (cw, ch, letterbox = 1) => {         // canvas pixels; letterbox 1 = film frame, 0 = fill the window
  if (E.canvas.width !== cw || E.canvas.height !== ch) { E.canvas.width = cw; E.canvas.height = ch; }
  const full = cw / ch; let w = cw, h = ch;
  const target = lerp(full, full < E.ASPECT ? E.ASPECT : full, letterbox);
  h = Math.round(cw / target);
  E.view = { x: 0, y: Math.round((ch - h) / 2), w, h };
};
const sceneSize = s => {
  const cap = Math.min(1, MAX_W[E.q] / E.view.w), k = (E.fixedRes || cap * (s.res || 1));
  return [Math.max(64, Math.round(E.view.w * k / 2) * 2), Math.max(32, Math.round(E.view.h * k / 2) * 2)];
};
const hdrPool = {};
const hdrFor = (slot, w, h) => {
  const o = hdrPool[slot];
  if (o && o.w === w && o.h === h) return o;
  o?.free(); return hdrPool[slot] = E.target({ w, h, fmt: 'rgba16f' });
};

/* ── one frame ────────────────────────────────────────────────────────────── */
const music = T => E.score?.env ? E.score.env(T) : (() => {   // stand-in pulse when there is no score loaded
  const b = Math.max(0, T) / E.BEAT, f = b % 1; return { kick: Math.exp(-f * 6), snare: b % 2 > 1 ? Math.exp(-f * 8) : 0, arp: Math.exp(-((b * 4) % 1) * 3), pad: 0.6, bass: 0.6, level: 0.6, hit: 0 };
})();

E.drawLayer = (slot, scene, t, dt, info) => {
  const [W, H] = sceneSize(scene), out = hdrFor(slot, W, H);
  if (scene._w !== W || scene._h !== H) { scene._w = W; scene._h = H; scene.resize?.(W, H); }
  const s = { t, dt, W, H, q: E.q, frame: E.frame, T: info.T, dur: info.dur, u: clamp(t / info.dur), part: info.part || 'main', free: !!info.free, beat: info.T / E.BEAT, bar: info.T / E.BAR, m: music(info.T) };
  E.info = s;
  scene.frame(out, s);
  E.begin(null);                                                       // leave no state behind
  return { out, post: { ...E.postDefaults, ...scene.post } };
};
const mixPost = (a, b, k) => {
  const o = {};
  for (const key in a) o[key] = Array.isArray(a[key]) ? a[key].map((x, i) => lerp(x, b[key][i], k)) : lerp(a[key], b[key], k);
  return o;
};
const KIND = { fade: 0, zoom: 1, flash: 2 };

// Draw the tour at time T. Scenes are entered as the clock reaches them.
E.tourFrame = (T, dt, { out = null, fade = 1 } = {}) => {
  const S = E.segments, live = S.filter((g, i) => T >= g.t0 - g.lead && T < (S[i + 1] ? S[i + 1].t0 : E.LENGTH + 1e9)).slice(-2);
  for (const g of S) if (g.on && !live.includes(g)) g.on = false;
  E.live = live;
  const L = live.map((g, i) => {
    const scene = E.byId[g.id];
    if (!g.on) { g.on = true; scene.enter?.({ part: g.part || 'main', free: false }); }
    return E.drawLayer(i, scene, T - g.t0, dt, { T, dur: g.dur, part: g.part });
  });
  E.finish(L, live[1] ? { kind: live[1].kind, k: clamp((T - live[1].t0 + live[1].lead) / live[1].lead) } : null, { out, fade });
};
// Draw one scene on its own (title card, explore mode, tests).
E.soloFrame = (id, t, dt, { part = 'free', free = true, T = t, dur = 1e9, out = null, fade = 1 } = {}) => {
  E.finish([E.drawLayer(0, E.byId[id], t, dt, { T, dur, part, free })], null, { out, fade });
};
E.finish = (L, tr, { out, fade }) => {
  let hdr = L[0].out, post = L[0].post;
  if (L[1]) {
    const w = Math.max(L[0].out.w, L[1].out.w), h = Math.max(L[0].out.h, L[1].out.h);
    hdr = hdrFor('mix', w, h); post = mixPost(L[0].post, L[1].post, smooth(0, 1, tr.k));
    E.pass(E.post.mix, { A: L[0].out, B: L[1].out, k: tr.k, kind: KIND[tr.kind] ?? 0, aspect: w / h, frame: E.frame % 64 }, hdr);
  }
  const v = E.view;
  if (!out) { E.begin(null, { clear: [0, 0, 0, 1] }); }
  E.post.run(hdr, post, { out, rect: out ? undefined : [v.x, v.y, v.w, v.h], fade });
  E.frame++;
};

/* ── development hooks, driven from tools/*.mjs ───────────────────────────── */
E.devAPI = {
  state: null,
  async open(id, { w = 1280, h = 582, q = 2, part = 'main', res } = {}) {
    E.fixedRes = res || 1; E.setSize(w, h, 0);
    const seg = E.TIMELINE.find(g => g.id === id && (g.part || 'main') === part) || { t0: 0, dur: 1e9, lead: 0 };
    this.state = { id, part, seg, t: -seg.lead, free: part === 'free' };
    E.resetInput(); E.byId[id].enter?.({ part, free: part === 'free' });
  },
  // Step at a fixed rate until local time t, drawing every frame, and leave that frame on the canvas.
  async to(t, fps = 60) {
    const s = this.state, dt = 1 / fps; let n = 0;
    do {
      s.t = Math.min(s.t + (n || s.started ? dt : 0), Math.max(t, s.t)); s.started = true;
      E.soloFrame(s.id, s.t, dt, { part: s.part, free: s.free, T: s.seg.t0 + s.t, dur: s.seg.dur });
      if (++n % 20 === 0) { E.gl.finish(); await new Promise(r => setTimeout(r)); }
    } while (s.t < t - 1e-6);
    E.gl.finish();
    const err = E.gl.getError(); if (err) console.error(`GL error 0x${err.toString(16)} in ${s.id} near t=${s.t.toFixed(2)}`);
    return n;
  },
  async tour(T, { from, fps = 60 } = {}) {        // run the real timeline, transitions included
    if (from !== undefined || this.T === undefined) { this.T = from ?? T; E.segments.forEach(g => { g.on = false; }); }
    const dt = 1 / fps; let n = 0;
    do { E.tourFrame(this.T, dt); this.T += dt; if (++n % 20 === 0) { E.gl.finish(); await new Promise(r => setTimeout(r)); } } while (this.T <= T + 1e-6);
    E.gl.finish(); return n;
  },
  // GPU milliseconds per frame, by timer query where available, else by blocking on a read-back.
  async perf(n = 60) {
    const s = this.state, gl = E.gl, x = E.ext.timer, out = [], px = new Uint8Array(4);
    for (let i = 0; i < n; i++) {
      const q = x && gl.createQuery(); if (q) gl.beginQuery(x.TIME_ELAPSED_EXT, q);
      const c0 = performance.now(); s.t += 1 / 60;
      E.soloFrame(s.id, s.t, 1 / 60, { part: s.part, free: s.free, T: s.seg.t0 + s.t, dur: s.seg.dur });
      const cpu = performance.now() - c0;
      if (q) gl.endQuery(x.TIME_ELAPSED_EXT);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const wall = performance.now() - c0; let ms = wall;
      if (q) { for (let k = 0; k < 400 && !gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE); k++) await new Promise(r => setTimeout(r, 1)); ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6; gl.deleteQuery(q); }
      out.push({ ms, wall, cpu });
    }
    const med = k => out.map(o => o[k]).sort((a, b) => a - b)[out.length >> 1], p95 = k => out.map(o => o[k]).sort((a, b) => a - b)[Math.floor(out.length * 0.95)];
    // Waiting for every single frame lets the GPU clock down and reads high. Frames back to back are what playback costs.
    const runs = [];
    for (let r = 0; r < 3; r++) {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const c0 = performance.now();
      for (let i = 0; i < 20; i++) { s.t += 1 / 60; E.soloFrame(s.id, s.t, 1 / 60, { part: s.part, free: s.free, T: s.seg.t0 + s.t, dur: s.seg.dur }); }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      runs.push((performance.now() - c0) / 20);
    }
    return { batch: runs.sort((a, b) => a - b)[1], gpu: med('ms'), wall: med('wall'), wall95: p95('wall'), cpu: med('cpu'), t: s.t };
  },
  async tests(id) {
    const res = [];
    for (const s of E.scenes) if (!id || s.id === id) for (const t of s.tests || []) res.push({ scene: s.id, ...(await E.runTest(t)) });
    return res.map(r => ({ ...r, ran: r.ran.map(p => p.name) }));
  },
};

// A test measures something and compares it with a known answer.
// { name, source, unit?, expect, tol (relative) | abs, run: async () => measured }. The result also says which programs it really ran.
E.runTest = async t => {
  const t0 = performance.now(), ran = E.tested = new Set(), about = () => ({ name: t.name, source: t.source, unit: t.unit || '', ran: [...ran], ms: performance.now() - t0 });
  try {
    const got = await t.run(), err = t.abs !== undefined ? Math.abs(got - t.expect) : Math.abs(got - t.expect) / Math.abs(t.expect || 1);
    return { ...about(), got, expect: t.expect, err, pass: err <= (t.abs ?? t.tol), limit: t.abs ?? t.tol, relative: t.abs === undefined };
  } catch (e) {
    const at = String(e?.stack || ''), error = at.includes(e?.message) ? at : `${e}\n${at}`;           // only Chrome's stack begins with the message
    return { ...about(), got: NaN, expect: t.expect, err: Infinity, pass: false, error };
  } finally { E.tested = null; }
};
