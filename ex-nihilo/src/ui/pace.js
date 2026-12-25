/* ─────────────────────────────────────────────────────────────────────────────
   PACE — sixty even frames a second. How long does a scene take, and what size
   can it have? One that cannot keep up is drawn smaller, a step at a time, and
   grows again where there is room. The browser scales the picture to the window.
   ───────────────────────────────────────────────────────────────────────────── */
E.RESOLUTIONS = [1, 0.85, 0.72, 0.6, 0.5];        // steps an act's internal resolution can take
E.COMFORT = 12;                                   // milliseconds of drawing that leave room to spare in a frame
// Milliseconds for a frame at resolution r: fewer pixels take less, the simulation takes the same.
E.needs = ({ full, fixed }, r) => fixed + (full - fixed) * r * r;
// The largest resolution that is comfortable. If none is, the largest that is nearly as quick as the smallest.
E.affordable = cost => {
  const limit = Math.max(E.COMFORT, 1.15 * E.needs(cost, E.RESOLUTIONS.at(-1)));
  return E.RESOLUTIONS.find(r => E.needs(cost, r) <= limit);
};

// Milliseconds the GPU needs for some drawing. Reading a pixel back is what makes the browser wait for it.
E.timed = draw => {
  const gl = E.gl, t0 = performance.now(), out = draw();
  gl.bindFramebuffer(gl.FRAMEBUFFER, out?.f ?? null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  return performance.now() - t0;
};
// The best of several goes, because a GPU takes a while to get up to speed and something else may be using it. The first does not
// count: it may have to compile, or to catch up. Stops when one takes no more than `enough`, or after `limit` milliseconds and three goes.
E.whole = g => { let r; while (!(r = g.next()).done); return r.value; };
E.quickest = function* (draw, enough, limit) {
  E.timed(draw); yield;
  let ms = Infinity, n = 0, spent = 0;
  while (ms > enough && (n++ < 3 || spent < limit)) { const now = E.timed(draw); spent += now; ms = Math.min(ms, now); yield; }
  return ms;
};
// What a frame takes: { full, fixed }, as above. A small size tells how much of it is fixed. If the full size took too long it is timed again: an act that has
// just come on, or was moved to another moment, may have been busy computing what the film would have computed by then.
E.costOf = function* (draw) {
  const at = (size, enough, limit) => E.quickest(() => { E.fixedRes = size; try { return draw(); } finally { E.fixedRes = 0; } }, enough, limit);
  let full = yield* at(0, E.COMFORT, 100);
  const slow = full > E.COMFORT, fixed = yield* at(0.25, slow ? E.COMFORT / 2 : 0, slow ? 300 : 0);
  if (slow) full = Math.min(full, yield* at(0, E.COMFORT, 100));
  return { full, fixed: Math.min(full, fixed) };
};

E.pace = keep => {                                // keep(scene, res) is told of every size that a scene has settled on
  let refresh = 0;                                // seconds from one refresh of this display to the next, once known, or what a battery saver allows
  let quick = false;                              // the view on screen, outside the film, can be drawn at every refresh of a fast display
  let on, times, hold;                            // the scene on screen; its latest frame times, and for how many seconds to ignore them
  let next, wait;                                 // seconds until it may try to grow, and how many those are after a step down
  let grown, trial;                               // whether it has grown since the last step down, and the step it is trying now
  let doubt;                                      // half of its frames are late, but is it to blame?

  const begin = scene => {
    if (trial) on.res = trial.from;               // a step that was not tried to the end does not count
    on = scene; times = []; hold = 1; next = 0.6; wait = 10; grown = false; trial = doubt = null;
  };
  const restart = () => begin(null);              // whenever the picture may take more or less time from now on

  // Is it too soon to draw again? On a fast display the film is drawn at every second refresh or so, about 60 times a second, because
  // evenly matters more than often.
  const early = (elapsed, film) => {
    const every = quick && !film ? 1 : Math.max(1, Math.floor(1 / 60 / refresh + 0.2));
    return refresh > 0 && elapsed < (every - 0.5) * refresh;
  };

  // If half of its frames are late, and it is the pixels that take the time, the scene is about to take a step down.
  const keepUp = (scene, cost, elapsed) => {
    if (hold > 0) { hold -= elapsed; return; }
    if (times.push(elapsed) < 45) return;
    times.sort((a, b) => a - b); const best = times[4], median = times[22], lower = E.RESOLUTIONS.find(r => r < scene.res);
    const sooner = best < 0.9 * refresh;          // the display has just sped up: these frames were late for the new rate, not for the old
    times = []; refresh = Math.min(refresh || 1, best);
    if (sooner) return;
    if (median > 1.3 * refresh) quick = false;
    if (!lower || median < 1.3 * Math.max(1 / 60, refresh) || E.needs(cost, lower) > 0.9 * E.needs(cost, scene.res)) return;
    doubt = { lower, n: 0, best: Infinity };
  };
  // Unless it is not to blame. The GPU finishes one frame and gets nothing to do for the next two. If those are late all the same, the browser
  // has begun to draw less often, to save the battery.
  const judge = (scene, elapsed, paint) => {
    if (++doubt.n === 1) E.timed(paint);
    if (doubt.n > 2) doubt.best = Math.min(doubt.best, elapsed);
    if (doubt.n < 4) return;
    if (doubt.best > 1.3 * Math.max(1 / 60, refresh)) refresh = doubt.best;
    else {
      if (grown) wait *= 2;                       // so it cannot go up and down for ever
      scene.res = doubt.lower; keep(scene, doubt.lower); hold = 2; next = wait; grown = false;
    }
    doubt = null; paint();
  };

  // How long a small frame takes does not tell whether a larger one would fit, because a GPU with little to do slows down. So it is tried, for
  // a third of a second at most, and not again until something changes. The first three frames do not count: their textures have to be made.
  // A size that was comfortable before may take a little longer than one that was not.
  const climb = scene => { trial = { from: scene.res, n: 0, best: Infinity }; scene.res = E.RESOLUTIONS.findLast(r => r > scene.res); };
  const attempt = (scene, cost, ms) => {
    if (++trial.n > 3) trial.best = Math.min(trial.best, ms);
    if (trial.best > E.COMFORT && trial.n < 20) return;
    const fits = trial.best <= (scene.res > E.affordable(cost) ? 1 : 1.2) * E.COMFORT;
    if (fits) keep(scene, scene.res); else { scene.res = trial.from; next = Infinity; }
    trial = null; times = []; hold = 1; grown ||= fits;
    if (fits && scene.res < 1) climb(scene);
  };

  // Draws a frame. `cost` is what E.costOf said of the scene. When it is not `alone` in the picture nothing can be learned from it.
  const draw = (scene, cost, elapsed, alone, paint) => {
    if (scene !== on) begin(scene);
    if (trial) { attempt(scene, cost, E.timed(paint)); return; }
    if (doubt && alone) { judge(scene, elapsed, paint); return; }
    paint(); if (!alone) return;
    next -= elapsed;
    if (next < 0 && scene.res < 1) climb(scene); else keepUp(scene, cost, elapsed);
  };

  // Outside the film a scene costs more or less than in it.
  const fit = (scene, cost) => { scene.res = E.affordable(cost); quick = E.needs(cost, scene.res) < 5; return cost; };

  restart();
  return { restart, early, draw, fit };
};
