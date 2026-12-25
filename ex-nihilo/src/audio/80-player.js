/* ─────────────────────────────────────────────────────────────────────────────
   THE SCORE, PLAYER — the page's side. A worker plays the band ahead of what is
   being heard; its chunks are laid end to end on the audio clock, each starting
   on the exact sample after the last. Nothing is computed on the audio thread, so
   nothing the pictures do can make the music stumble.
   ───────────────────────────────────────────────────────────────────────────── */
E.score = (() => {
  // Seconds: the chunks from the first on, the music kept in hand, the time it takes to lay a chunk.
  const LENGTH = 256, RATE = 48000, CHUNKS = [.25, .5, 1], AHEAD = 8, SOON = .04;
  const orchestra = rate => E.orchestra.band(rate, E.CUES, E.orchestra), reader = orchestra(RATE);     // this copy never plays: it reads the notes for the page
  const filmCurves = reader.follow(reader.programme('tour'));
  let context, worker, gate, volume, loudness = 1, muted = false, paused = false, run = null, runs = 0, frozen = null, curves = filmCurves;

  // Without a worker or a sound device `context` is null, and the film runs on its own clock.
  const giveUp = () => { context?.close().catch(() => {}); context = null; run = null; };
  const hire = rate => {
    const parts = Object.entries(E.orchestra).map(([name, part]) => `${name}: ${part}`);
    const work = `'use strict';
      const parts = { ${parts.join(',\n')} }, band = parts.band(${rate}, ${JSON.stringify(E.CUES)}, parts), check = band.rehearse();
      (function next() { const until = performance.now() + 20; while (performance.now() < until) if (check.next().done) return; setTimeout(next); })();
      onmessage = ({ data: { id, seek, seconds } }) => {
        check.return(); if (seek) band.seek(seek.from, band.programme(seek.mode, seek.scene, seek.dial));
        const { L, R } = band.block(Math.round(seconds * ${rate})); postMessage({ id, L, R }, [L.buffer, R.buffer]);
      };`;
    try {
      const hired = new Worker(URL.createObjectURL(new Blob([work], { type: 'text/javascript' })));
      hired.onmessage = ({ data }) => lay(data); hired.onerror = giveUp;
      return hired;
    } catch { giveUp(); }
  };
  if (globalThis.document) worker = hire(RATE);       // warms up while the page loads

  const open = () => {
    if (context !== undefined) return context;
    const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    try { context = new Context({ sampleRate: RATE, latencyHint: 'balanced' }); } catch { try { context = new Context(); } catch { return context = null; } }
    gate = context.createGain(); volume = context.createGain(); gate.connect(volume).connect(context.destination); volume.gain.value = muted ? 0 : loudness;
    if (context.sampleRate !== RATE) { worker.terminate(); worker = hire(context.sampleRate); }
    return context;
  };
  // Chrome needs a third of a second to open a sound device. So that begins when the button goes down, not when it comes up again.
  globalThis.addEventListener?.('mousedown', open, { once: true, capture: true });
  const slide = (param, to, seconds) => {             // from wherever it is now
    const now = context.currentTime; param.cancelScheduledValues(now); param.setValueAtTime(param.value, now); param.linearRampToValueAtTime(to, now + seconds);
  };

  /* ── runs ───────────────────────────────────────────────────────────────── */
  // A run is one uninterrupted performance. It asks for its next chunk when the last has arrived, or when one has finished sounding.
  const ask = run => {
    if (run.asked || run.made >= run.length || run.next / context.sampleRate - context.currentTime > AHEAD) return;
    const { id, from, mode, scene, dial, made } = run, seconds = Math.min(CHUNKS[Math.min(run.count++, CHUNKS.length - 1)], run.length - made);
    run.asked = true; worker.postMessage({ id, seek: made ? null : { from, mode, scene, dial }, seconds });
  };
  const lay = ({ id, L, R }) => {
    if (id !== run?.id) return;                       // meant for a performance that has been replaced
    const rate = context.sampleRate, soonest = Math.ceil((context.currentTime + SOON) * rate), first = !run.laid.length, film = run.from + run.made;
    // A first chunk that was promised for a certain moment and comes too late for it is cut, so that a bed played again stays in step with itself.
    // Any other goes down as soon as possible, and the music goes on from there.
    const cut = first && run.next < soonest ? Math.min(soonest - run.next, L.length) : 0, late = !first && run.next < soonest;
    run.next = run.next === undefined || late ? soonest : run.next + cut;
    run.made += L.length / rate; run.asked = false;
    if (cut < L.length) {
      const source = context.createBufferSource(), at = run.next / rate, { gain } = run.enter;
      source.buffer = context.createBuffer(2, L.length, rate); source.buffer.copyToChannel(L, 0); source.buffer.copyToChannel(R, 1); source.connect(run.enter);
      if (first || late) { gain.setValueAtTime(0, at); gain.linearRampToValueAtTime(1, at + (late ? .02 : run.fade)); }
      if (first && run.before) leave(run.before, at, run.fade);
      source.start(at, cut / rate); source.onended = () => { if (run && !paused) ask(run); };
      const recent = run.laid.filter(c => c.at + c.seconds > context.currentTime - 1);
      run.laid = [...recent, { source, at, film: film + cut / rate, seconds: (L.length - cut) / rate }];
      run.next += L.length - cut;
    }
    ask(run);
  };
  // Every run comes in through one gain and goes out through another, so that neither fade can ever cut the other short.
  const leave = (old, at, seconds) => {
    if (old.left) return; old.left = true;
    const from = Math.max(at, context.currentTime); old.exit.gain.setValueAtTime(1, from); old.exit.gain.linearRampToValueAtTime(0, from + seconds);
    for (const c of old.laid) c.source.stop(from + seconds);
  };
  const perform = ({ mode, scene, from, dial, fade, next }) => {
    const enter = context.createGain(), exit = context.createGain(), before = run?.laid.length ? run : run?.before;            // what is sounding now
    enter.connect(exit).connect(gate); enter.gain.value = 0;
    curves = mode === 'tour' ? filmCurves : reader.follow(reader.programme(mode, scene, dial));
    const length = mode === 'tour' ? LENGTH - from : Infinity;
    run = { id: ++runs, mode, scene, dial, from, length, fade, enter, exit, before, next, laid: [], made: 0, count: 0, last: 0 };
    ask(run);
    return run;
  };

  /* ── the slider that turns the music ────────────────────────────────────── */
  const step = (x, size) => Math.round(x / size) * size;
  const DIALS = {
    web: c => step(c.gravity, .25), galaxy: c => step(c.ratio, .05), hole: c => c.spin, planet: c => step(c.speed, 5), land: c => step(c.rain, .1),
    life: c => step(c.clock, .25), nerve: c => step(c.drive, 5),
    chip: (c, scene) => step(c.clock, .05) + 10 * Math.ceil(8 * Math.sqrt(scene.spoilt)),                // and in tens how much of the picture a broken gate has spoilt
    mind: (_, { loss }) => loss ? 2 ** step(Math.log2(loss), .5) : undefined,
  };
  const dialOf = id => { try { return DIALS[id](E.byId[id].c, E.byId[id]); } catch { return undefined; } };
  // Looks at it four times a second. When it has moved, the bed is played again from half a second ahead, in step to the sample, and faded in.
  const watch = mine => {
    if (run !== mine) return;
    const dial = dialOf(mine.scene) ?? mine.dial, [first] = mine.laid, LEAD = .5;
    if (!paused && dial !== mine.dial && mine.made > 2) {
      const at = Math.round((context.currentTime + LEAD) * context.sampleRate), from = first.film + at / context.sampleRate - first.at;
      mine = perform({ mode: 'free', scene: mine.scene, from, dial, fade: .4, next: at });
    }
    setTimeout(() => watch(mine), 250);
  };

  /* ── clocks ─────────────────────────────────────────────────────────────── */
  // The audio clock moves in steps of one hardware buffer. Follow it with the page's clock, which is smooth, and lean gently towards it.
  let smooth = { at: 0, t: 0 };
  const hearing = () => {
    const now = performance.now() / 1000, raw = context.currentTime - (context.outputLatency || context.baseLatency || 0), guess = smooth.t + now - smooth.at;
    return (smooth = { at: now, t: Math.abs(guess - raw) > .06 ? raw : guess + .08 * (raw - guess) }).t;
  };
  // Has the beginning of a run left the speakers? They can be 0.2 s away (Bluetooth), and Chrome says 0 until the device has run for a quarter of a second.
  const audible = run => {
    if (!run.laid.length) return run.made >= run.length;
    return (context.outputLatency !== 0 || context.currentTime > .4) && hearing() >= run.laid[0].at;
  };

  /* ── what the page can read ─────────────────────────────────────────────── */
  const NOISE = /kick|snare|clap|hat|blast|crackle|whoosh|wind|rain$|rumble|splash|cymbal|gong|snap/, thousandths = x => Math.round(x * 1000) / 1000;
  const list = Object.freeze([...reader.notes].sort((a, b) => a.t - b.t).map(({ i, t, d, m, v }) =>
    Object.freeze({ t: thousandths(t), dur: thousandths(d), midi: NOISE.test(i) ? null : thousandths(m), voice: i, vel: thousandths(Math.min(1, v)) })));

  return {
    LENGTH, orchestra,
    // The film's music as it is written: every note that is played, { t, dur in seconds, midi (null for noises), voice, vel 0..1 }, in order of time.
    notes: () => list,
    counts: Object.freeze({ notes: list.length, instruments: new Set(list.map(n => n.voice)).size }),
    // { kick, snare, arp, bass, pad, level, hit } at film time T; while a bed is playing, at the bed's own time.
    env: T => curves(curves === filmCurves ? T : E.score.time() ?? T),
    // Resolves when the music can be heard, so that a film started then is in step with it. Starting while something plays is a cross-fade.
    async start({ mode = 'tour', from = 0, scene } = {}) {
      if (!open()) return;
      if (paused) E.score.resume(); else context.resume().catch(() => {});
      const tour = mode === 'tour', patience = performance.now() + 2000;
      const mine = perform({ mode, scene, from: tour ? from : 0, dial: mode === 'free' ? dialOf(scene) : undefined, fade: tour ? .4 : run ? 1.6 : .8 });
      if (mode === 'free') watch(mine);
      while (run === mine && !audible(run) && performance.now() < patience) await new Promise(resolve => setTimeout(resolve, 5));
    },
    stop(seconds = .4) {
      for (let old = run; old; old = old.before) leave(old, context.currentTime, seconds);
      run = null; frozen = null; curves = filmCurves;
    },
    pause() {
      if (!context || paused) return;
      frozen = E.score.time(); paused = true; slide(gate.gain, 0, .03); setTimeout(() => { if (paused) context?.suspend().catch(() => {}); }, 60);
    },
    resume() {
      if (!context || !paused) return;
      paused = false; frozen = null; context.resume().then(() => { slide(gate.gain, 1, .05); if (run) ask(run); }, () => {});
    },
    setVolume(x) { loudness = Math.min(1, Math.max(0, x)); if (context) slide(volume.gain, muted ? 0 : loudness, .05); },
    get muted() { return muted; },
    set muted(m) { muted = !!m; E.score.setVolume(loudness); },
    // The moment of the film that is leaving the speakers now. null when nothing is playing.
    time() {
      if (paused) return frozen;
      if (!run || context.state !== 'running') return null;
      const now = hearing(); let heard = run; while (heard.before && !(heard.laid[0]?.at <= now)) heard = heard.before;        // the last one that is out
      if (!heard.laid.length) return null;
      const chunk = heard.laid.findLast(c => c.at <= now) ?? heard.laid[0]; heard.before = null;
      return heard.last = Math.max(heard.last, chunk.film + Math.min(chunk.seconds, Math.max(0, now - chunk.at)));
    },
  };
})();
