/* ─────────────────────────────────────────────────────────────────────────────
   LOAD — the title first, as soon as its act can draw it. Behind it everything
   else is compiled, computed and rehearsed: a few frames of every act, so that no
   first frame waits for the driver and each act starts at a resolution this GPU
   can keep up with.
   ───────────────────────────────────────────────────────────────────────────── */
// Canvas pixels to a CSS pixel: as many as the screen has, up to a width for each tier. The browser scales up the rest.
E.density = () => Math.min(devicePixelRatio || 1, [1280, 1920, 2880, 3840][E.q] / innerWidth);
E.sleep = ms => new Promise(r => setTimeout(r, ms));

const SOFTWARE = /swiftshader|llvmpipe|software|basic render/i;         // the processor does the work of a graphics card
// The renderer's name settles most cases. A short timed workload settles the rest, and catches a fast GPU that is being held back.
E.chooseTier = async () => {
  const named = [
    [/or similar/i],                              // Firefox does not say which
    [SOFTWARE, 0],
    [/\bu?hd graphics|mali-[gt]\d\d\b|adreno.{0,6} [1-5]\d\d/i, 0],
    [/m\d+ (pro|max|ultra)|\brtx|\brx [6-9]\d{3}|radeon pro|quadro|\barc\b.* [ab]\d{3}/i, 3],
    [/apple m\d|\bgtx|\brx \d/i, 2],
    [/iris|\bxe\b|vega|radeon|adreno|mali|apple a/i, 1],
  ].find(([name]) => name.test(E.gpuName))?.[1];
  const out = E.target({ w: 1024, h: 1024 }), load = E.shader('shell.gauge', `#include <noise>
    in vec2 uv; out vec4 o; uniform float seed;
    void main(){ vec3 p = vec3(uv*9.0, seed); float s = 0.0; for (int i = 0; i < 24; i++){ s += gnoise(p); p = _R3*p*1.03 + 0.3*s; } o = vec4(s); }`);
  E.programs.pop();                               // it is not part of the film
  let seed = 0; const work = () => E.pass(load, { seed: seed++ }, out);
  const speed = 12 / E.whole(E.quickest(work, 6, 250));    // relative to an Apple M1, which takes 12 ms
  const timed = speed > 1.8 ? 3 : speed > 0.6 ? 2 : speed > 0.2 ? 1 : 0;
  out.free(); E.gl.deleteProgram(load.p);
  return named === undefined ? timed : timed <= named - 2 ? named - 1 : named;
};

// Resolves to the ids of the acts that do not work on this machine, since the film goes on without them; to how long the title has been on the
// screen; and to what a frame of it takes.
E.load = async (canvas, report) => {
  E.initGL(canvas); E.open(canvas, QS.has('q') ? clamp(QS.get('q') | 0, 0, 3) : await E.chooseTier());
  if (SOFTWARE.test(E.gpuName)) report(0, 'no graphics card found, so this takes a minute or two');
  const gl = E.gl, lost = [], named = id => E.SCRIPT[id].name.toLowerCase(), [first, ...rest] = E.factories.map(([id]) => id);
  const attempt = async (id, work) => {           // whatever goes wrong in an act, the others are not affected
    if (!lost.includes(id)) try { await work(E.byId[id]); } catch (e) {
      if (gl.isContextLost()) throw e;
      console.warn(e.stack || e); lost.push(id);
      E.programs = E.programs.filter(p => !own.get(id)?.includes(p)); E.scenes = E.scenes.filter(s => s.id !== id); delete E.byId[id];
    }
  };
  const shared = E.programs.slice(), own = new Map();                  // shaders that all acts use, and those of each
  const cast = id => { const n = E.programs.length; try { E.cast(id); } finally { own.set(id, E.programs.slice(n)); } };

  // The title needs act 1 and nothing else.
  await attempt(first, () => cast(first)); E.programs.forEach(p => p.start());
  const { readAsync } = E; E.readAsync = async (...args) => E.read(...args);   // nothing is to go on behind our back when the queue takes over
  await E.compile(shared); await attempt(first, async s => { await E.compile(own.get(first)); await E.prepare(s, E.breath); });
  E.readAsync = readAsync;

  // The title fills the window. The other acts draw at the size of the film, all on one stage, over each other, since nobody sees it. Each has buffers of its own
  // for the glow; the shaders are the same.
  const resize = letterbox => E.setSize(Math.round(innerWidth * E.density()), Math.round(innerHeight * E.density()), letterbox);
  const glow = () => Object.assign(Object.create(E.post), { w: 0, h: 0, levels: [], streaks: [] }), drop = ({ levels, streaks }) => [...levels, ...streaks].flat().forEach(t => t.free());
  const using = ({ view, post }, f) => { const was = { view: E.view, post: E.post }; Object.assign(E, { view, post }); try { return f(); } finally { Object.assign(E, was); } };
  resize(0); const title = { slot: 0, view: E.view, post: E.post, fixed: false, t: 0, at: 0, every: 0, cost: null };
  resize(1); const film = E.view, screen = E.target({ w: film.w, h: film.h, fmt: 'rgba8' });
  E.post = glow(); const queue = E.queue();

  // From here on the title plays, about thirty times a second, or as often as takes a third of the GPU's time. It keeps time when the driver holds up a
  // frame, or its light would come up late. The line under it shows how much has been done, and how many of the shaders have been drawn with.
  const parts = 2 + 2 * rest.length, often = ms => Math.max(1000 / 32, 3 * ms); let done = 0, doing = '', on = true;
  const show = (dt, drifted = dt) => queue.ahead(() => {
    if (!title.fixed) { resize(0); title.view = E.view; E.view = film; }
    title.t += dt;
    using(title, () => E.soloFrame(first, title.t, drifted, { part: 'title', free: false, fade: smooth(0, 1.6, title.t) }));
  });
  const tick = now => {
    if (!on) return;
    requestAnimationFrame(tick); if (now - title.at < title.every) return;
    const dt = clamp((now - title.at) / 1000, 0, 1 / 4); title.at = now; E.updateInput(dt);
    attempt(first, () => show(dt)).catch(() => {});                    // a lost GPU is noticed below
    report(Math.min(1, (done / parts + queue.used / E.programs.length) / 2), doing);
  };
  const open = s => queue.ahead(() => {
    const once = () => E.timed(() => show(0)); s.enter({ part: 'title', free: false }); once();
    // All changes from one act to the next use one shader. This is the first time it is seen.
    using(title, () => {
      const L = E.drawLayer(0, s, 0, 0, { T: 0, dur: 1, part: 'title', free: false }); E.finish([L, L], { kind: 'fade', k: 0.5 }, { out: screen, fade: 1 });
    });
    once(); title.every = often(once() / 2);      // a GPU that has just been woken takes twice as long
  });

  // The driver gets eight programs at a time. If it has all of them, whatever else it is asked for waits behind them.
  const compile = async order => {
    let busy = [];
    for (const p of order.flatMap(id => own.get(id))) {
      while (busy.length >= 8) { await E.moment(); busy = busy.filter(p => !p.done()); }
      p.start(); busy.push(p);
    }
  };
  const prepare = async s => {
    for (const p of own.get(s.id)) { doing = `compiling ${p.name}`; while (!gl.isContextLost() && !(p.started && p.done())) await E.moment(); p.finish(); await E.breath(); }
    doing = `computing ${named(s.id)}`; await E.prepare(s, () => queue.common.drained().then(queue.feed)); done++;
  };
  // An act is rehearsed as it comes in over the one before, and at moments of its own, shares of its length. Between them they show everything it draws
  // with, except what it has drawn once in init(). What the driver has not built by then would make the film stutter. The last moment is also timed, on a bench
  // beside the stage, because the size changes.
  const MOMENTS = { web: [0.1], land: [0.5], nerve: [0.4, 0.5], chip: [0.8], mind: [0.8] };
  const rehearse = async (s, { t0, dur, lead, part = 'main' } = E.TIMELINE.find(g => g.id === s.id), moments = MOMENTS[s.id] ?? [0.2]) => {
    const still = s.id === first, dt = still ? 0 : 1 / 60, lane = queue.add(), post = glow(); let t; if (still) title.fixed = true;         // it is showing act 1: leave that alone
    const stage = still ? title : { slot: 1, view: film, post }, bench = { slot: 'mix', view: film, post };
    const draw = place => using(place, () => { t += dt; E.finish([E.drawLayer(place.slot, s, t, dt, { T: t0 + t, dur, part, free: false })], null, { out: screen, fade: 1 }); return screen; });
    const at = async moment => { t = moment; lane.write(() => draw(stage)); await lane.drained(); };
    doing = `rehearsing ${named(s.id)}`; lane.write(() => s.enter?.({ part, free: false })); for (const x of [-lead / 2, ...moments.map(u => u * dur)]) await at(x);
    const cost = await lane.measure(E.costOf(() => draw(bench)), still); drop(post);
    if (still) { title.fixed = false; show(0); }  // act 1 goes back to the size of the title, before anything else is drawn
    if (!(cost.full < s.cost?.full)) s.cost = cost;
    s.film = E.affordable(s.cost); done++;
  };

  try {
    for (const id of rest) await attempt(id, () => cast(id));
    // One act after the other is compiled and computed: act 5 first, because its landscape then takes a worker several seconds, and act 4 last, because its weather
    // takes the GPU long. Each is rehearsed as soon as there is something to see, so that the driver always has something to build and the GPU something to compute.
    const turns = { land: -1, planet: 1 }, order = [...rest].sort((a, b) => (turns[a] ?? 0) - (turns[b] ?? 0)), compiling = compile(order); let turn = Promise.resolve();
    compiling.catch(() => {}); await attempt(first, open); requestAnimationFrame(tick);
    // The lanes overtake each other, so what all of them draw into has to be there before they start.
    queue.ahead(() => E.drawLayer(1, { frame() {} }, 0, 0, { T: 0, dur: 1 }));
    const opened = attempt(first, async s => {
      await rehearse(s); await rehearse(s, E.TIMELINE.find(g => g.part === 'coda'), [0.25]);
      const frame = () => { using(title, () => E.soloFrame(first, title.t, 0, { part: 'title', free: false, out: screen })); return screen; };
      await E.breath(); title.cost = await queue.common.measure(E.costOf(frame)); title.every = often(title.cost.full); show(0);
    });
    await Promise.all([compiling, opened, ...order.map(async id => {
      await (turn = turn.then(() => attempt(id, prepare))); if (id === 'mind') await opened;           // act 9 shows the universe of act 1
      await attempt(id, async s => { await s.soon; await rehearse(s); });
    })]);
    await attempt(first, s => { s.enter({ part: 'title', free: false }); show(0, title.t); });         // the letters go on drifting from where they are
    if (!E.byId[first]) queue.ahead(() => E.begin(null, { clear: [0, 0, 0, 1] }));
  } finally {
    on = false; queue.close(); drop(E.post); E.post = title.post; screen.free();
  }
  E.segments = E.TIMELINE.filter(g => E.byId[g.id]);
  if (gl.isContextLost()) throw new Error('The GPU was lost while loading');
  report(1, 'ready');
  return { lost, t: E.byId[first] ? title.t : 0, cost: title.cost };
};
