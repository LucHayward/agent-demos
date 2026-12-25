/* ─────────────────────────────────────────────────────────────────────────────
   QUEUE — keeps the title moving while the other acts are made ready behind it.
   What they ask of the GPU meanwhile is written down, and passed on a little at a
   time between two frames of the title. The acts know nothing of this.
   ───────────────────────────────────────────────────────────────────────────── */
// Lets the page draw a frame or answer a key, if there is one to draw or to answer. A timer would wait for at least 4 ms.
E.breath = (() => {
  const { port1, port2 } = new MessageChannel(), waiting = [];
  port1.onmessage = () => waiting.shift()();
  return () => new Promise(go => { waiting.push(go); port2.postMessage(0); });
})();
// Waits for somebody else to get on. The timers of a hidden page run only once a second, so there it does not use one.
E.moment = () => document.hidden ? E.breath() : E.sleep(1);

E.queue = () => {
  const SLICE = 10, WORK = 4e6;                   // milliseconds of the GPU to pass on at a time, and how much that may be, before anything is known
  const gl = E.gl, { timer } = E.ext, real = Object.create(null), { readAsync } = E, tiny = E.target({ w: 1, h: 1, fmt: 'rgba8' });
  const lanes = [], flying = [];                  // calls that wait, those of one act in order; slices that the GPU has not finished
  let lane, straight = false, open = true;        // where calls are written down now, or whether they go straight to the GPU

  // Runs f, whose calls do not wait: the title does this.
  const ahead = f => { const was = straight; straight = true; try { return f(); } finally { straight = was; } };
  // Waits for the GPU. Reading back a pixel that was drawn last is the one thing no browser answers early.
  const finish = () => ahead(() => { E.begin(tiny, { clear: true }); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); });

  // Every call waits its turn, except those that make an object, compile, or only ask. It gets a copy of its data, as the caller may use that again.
  const atOnce = /^(attach|client|compile|create|deleteShader|deleteSync|fence|get|is|link|shader)/;
  const copy = x => ArrayBuffer.isView(x) || Array.isArray(x) ? x.slice() : x, write = (name, args) => { lane.calls.push([name, args.map(copy)]); };
  for (const name in gl) if (typeof gl[name] === 'function' && !atOnce.test(name)) {
    real[name] = gl[name].bind(gl);
    gl[name] = (...args) => straight ? real[name](...args) : write(name, args);
  }
  // Whoever wants to know what was drawn makes all of it happen first, unless it can wait for the answer. What it does next is still about the same target.
  gl.readPixels = (...args) => {
    if (straight) { real.readPixels(...args); return; }
    ahead(() => { while (lane.calls.length) pass(lane); }); real.readPixels(...args); write('bindFramebuffer', set.target);
  };
  E.readAsync = (...args) => new Promise(ok => { const answer = () => ok(E.read(...args)); if (straight) answer(); else write('answer', [answer]); });
  gl.checkFramebufferStatus = target => { if (straight) return real.checkFramebufferStatus(target); write('check', [target]); return gl.FRAMEBUFFER_COMPLETE; };
  real.answer = f => f();
  real.check = target => { const st = real.checkFramebufferStatus(target); if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`framebuffer incomplete 0x${st.toString(16)}`); };

  // Everything drawn is of some kind: a program, how it blends, and what it makes of the points. When the driver first sees a kind it builds
  // something for it, and that can take a tenth of a second. If it has seen this page before, it has kept what it built.
  const kinds = new Set(), ids = new Map();
  const follow = (set, name, args) => {           // notes what a call sets. If it draws, returns the kind
    if (name === 'bindFramebuffer') set.target = args;
    else if (name === 'useProgram') { set.program = args[0]; if (!ids.has(set.program)) ids.set(set.program, ids.size); }
    else if (name === 'viewport') set.area = args[2] * args[3];
    else if (name.startsWith('blend')) set.blend = args.join();
    else if (name === 'disable' && args[0] === gl.BLEND) set.blend = '';
    else if (/^draw(A|E)/.test(name)) return `${ids.get(set.program)} ${set.blend} ${args[0]}`;
  };
  const mustBuild = l => {                        // is the next thing drawn in this lane the first of its kind?
    const set = {};
    for (let i = l.next; i < l.calls.length; i++) { const kind = follow(set, ...l.calls[i]); if (kind) return !kinds.has(kind); }
    return false;
  };

  // It builds one thing at a time. Meanwhile the GPU goes on with what it has, and the page may compute, but whoever wants more has to wait.
  let building = false, builds = 0, waited = 0;
  const built = () => {
    if (!building) return;
    const t0 = performance.now(); gl.getError(); waited += performance.now() - t0; builds++; building = false;        // the answer comes when it is done
  };

  // Passes on the next call of a lane. Says how much it draws, in points and pixels, and whether it is the first of its kind.
  const set = {};
  const pass = l => {
    const [name, args] = l.calls[l.next]; l.calls[l.next++] = null; if (l.next === l.calls.length) l.calls.length = l.next = 0;
    real[name](...args);
    const kind = follow(set, name, args), before = kinds.size; if (!kind) return { work: 0, fresh: false };
    kinds.add(kind); return { work: 1e5 + set.area + args[name.startsWith('drawE') ? 1 : 2], fresh: kinds.size > before };
  };
  // A slice ends when it is large enough or has met something new, but only where a target is bound: whoever does that sets everything else anew too.
  let busy = 0;                                   // until when the GPU should have something to do
  const slice = l => {
    const s = { l, t0: performance.now(), work: 0, fresh: false, query: timer && gl.createQuery() };
    ahead(() => {
      if (timer) gl.beginQuery(timer.TIME_ELAPSED_EXT, s.query);
      try {
        for (;;) {
          const [name, args] = l.calls[l.next];
          if ((s.fresh || s.work >= l.much) && name === 'bindFramebuffer' && args[0] === gl.FRAMEBUFFER) break;
          const { work, fresh } = pass(l); s.work += work; s.fresh ||= fresh; if (!l.calls.length) break;
        }
      } finally { if (timer) gl.endQuery(timer.TIME_ELAPSED_EXT); }
      s.sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
    });
    s.due = 0.1 + SLICE * s.work / l.much;        // the milliseconds it should take, going by those before it
    busy = Math.max(busy, s.t0) + s.due; building = s.fresh; flying.push(s);
  };
  // Slices that have come back. A GPU with a clock says how long each took. Without one, all that is known is how long they took together, and not even that if the
  // driver was building something for them.
  let landed = 0;                                 // when the last of them came back
  const settle = back => {
    if (!back.length) return;
    const now = performance.now(), ms = now - Math.max(landed, back[0].t0), all = back.reduce((sum, s) => sum + s.due, 0), clear = !back.some(s => s.fresh); landed = now;
    for (const { l, due, sync, query } of back) {
      gl.deleteSync(sync);
      const took = !query ? clear && ms * due / all : gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE) && gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
      if (query) real.deleteQuery(query);
      if (!took) { if (!query) l.much = Math.min(l.much, WORK); }
      else if (took > due || due > 0.3 * SLICE) l.much = clamp(l.much * clamp(due / took, 0.25, 2), 1e5, 1e9);          // a short one tells little
    }
  };

  let frame = performance.now();                  // when the page last drew one
  const beat = () => { frame = performance.now(); if (open) requestAnimationFrame(beat); };
  requestAnimationFrame(beat);
  // Passes on a slice. False: this is not the time.
  const advance = () => {
    if (gl.isContextLost()) throw new Error('The GPU was lost while loading');
    built(); const back = []; while (flying.length && gl.getSyncParameter(flying[0].sync, gl.SYNC_STATUS) === gl.SIGNALED) back.push(flying.shift());
    settle(back);
    const now = performance.now(), late = now - frame; if (late > 34 && late < 84) return false;            // a frame is overdue. But a hidden page draws none, so do not wait for ever
    // While the driver builds, the page learns late what the GPU has finished, and has to go by what it should have. So that this does not get out of hand, there is a limit.
    const slow = waited >= 10 * builds, left = slow ? busy - now : flying.reduce((sum, s) => sum + s.due, 0), room = left < 2 * SLICE && flying.length < 8;
    // Who came first is served first. But while a slow driver builds something, the GPU can go on with what it has: so it gets enough of that to do beforehand.
    const waiting = lanes.filter(l => l.calls.length), known = l => !slow || !mustBuild(l);
    const l = room && waiting.find(known) || waiting.find(l => room || !known(l)); if (!l) return false;
    try { slice(l); } catch (e) { l.calls.length = l.next = 0; l.error = e; }
    return true;
  };

  const add = () => {
    const l = { calls: [], next: 0, much: WORK, error: null }; lanes.push(l);
    return Object.assign(l, {
      write(f) { const was = lane; lane = l; try { return f(); } finally { lane = was; } },
      // Resolves when all its calls have been passed on. Whoever waits does the passing, for everybody.
      async drained() {
        while (l.calls.length) await (advance() ? E.breath() : E.moment());
        const { error } = l; l.error = null; if (error) throw error;
      },
      // Runs a measurement, with the GPU at rest: as much of it at a time as a frame of the title can wait for, or all in one go.
      async measure(steps, inOneGo) {
        for (let r;;) {
          ahead(() => { built(); finish(); settle(flying.splice(0)); const t0 = performance.now(); do r = steps.next(); while (!r.done && (inOneGo || performance.now() - t0 < 40)); });
          landed = performance.now(); if (r.done) return r.value; await E.breath();
        }
      },
    });
  };
  lane = add();                                   // for whoever has none of their own
  return {
    ahead, add, common: lane, get used() { return ids.size; },                          // how many programs have been drawn with
    feed() { built(); while (!building && advance()); },                                // for whoever is about to compute: the driver and the GPU get something to do meanwhile
    close() { open = false; for (const name in real) delete gl[name]; E.readAsync = readAsync; flying.forEach(s => { gl.deleteSync(s.sync); gl.deleteQuery(s.query); }); tiny.free(); },
  };
};
