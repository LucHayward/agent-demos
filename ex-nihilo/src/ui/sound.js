/* ─────────────────────────────────────────────────────────────────────────────
   SOUND — starts the music for each part of the page, and lets it lead the film.
   ───────────────────────────────────────────────────────────────────────────── */
// Chrome starts its audio service for the first AudioContext, and the page stands still meanwhile, for a fifth of a second. Asking which devices there are
// starts it as well, but nobody has to wait, and it is allowed before the first click.
E.wakeAudio = () => { navigator.mediaDevices?.enumerateDevices?.().catch(() => {}); };

E.sound = () => {
  let cue = 0, leading = false, from = 0, since = 0, slip = 0, waiting = null, last = null, moved = 0;
  // The moment of the film that is leaving the speakers now, or null. For an instant after a jump it can still be a moment of what was playing
  // before. That gives itself away: this performance cannot have got there yet. And a clock that has stood still for a second is not followed.
  const heard = () => {
    const at = leading ? E.score?.time?.() ?? null : null, now = performance.now(), passed = (now - since) / 1000;
    if (at !== last) { last = at; moved = now; }
    return at >= from && at <= from + 1.02 * passed && now - moved < 1000 ? at : null;
  };

  // Resolves when it can be heard, or after 0.7 s: with no sound device the film runs on the clock of the screen.
  const start = (mode, T = 0, scene) => {
    const mine = ++cue; leading = false; slip = 0; from = T; since = performance.now();
    waiting = mode === 'tour' || allowed() ? null : [mode, T, scene];
    const begun = (async () => {
      if (!waiting) await E.score?.start?.({ mode, from: T, scene });
      if (mine === cue) leading = mode === 'tour';
    })().catch(() => {});
    return Promise.race([begun, E.sleep(700)]);
  };
  // Browsers allow no sound before the first click or key. What should have been playing by then starts with it, unless it began something else.
  const allowed = () => navigator.userActivation?.hasBeenActive ?? true;
  for (const type of ['click', 'keydown']) addEventListener(type, () => setTimeout(() => { if (waiting && allowed()) start(...waiting); }));

  return {
    start,
    join: () => heard() ?? from,                  // where to begin: at once, or a little later if the music has already moved on
    // Film time `dt` seconds after T. Frames carry it, nudged by at most 5% towards what is heard. It never runs backwards.
    // It settles one frame ahead of the music, because that is how much later a frame is seen than drawn.
    follow(T, dt) {
      const at = heard(); if (at === null) return T + dt;
      const off = at - T;
      if (off > 0.35) { slip = 0; return at; }                         // the page was stalled: catch up in one step
      slip += (off - slip) * Math.min(1, 4 * dt);
      return T + dt * (off < -0.35 ? 0.5 : 1 + clamp(1.5 * slip, -0.05, 0.05));
    },
  };
};
