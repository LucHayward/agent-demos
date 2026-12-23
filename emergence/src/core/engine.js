// Engine: scene lifecycle, show timeline, sandbox, audio, input, HUD/x-ray, recording and test harness.
(() => {
  'use strict';
  const EM = window.EM;
  const { clamp, smoothstep, mulberry32, hashString } = EM.util;

  const STEP = 1 / 60;
  const BACKLOG = 4;
  const TRANSITION = 1.2;
  const POST = { bloom: 0.6, exposure: 1.0, vignette: 0.3, grain: 0.035, aberration: 0.0015, tonemap: 'aces' };
  const SILENCE = { kick: 0, snare: 0, hat: 0, beat: 0, beatPhase: 0, bar: 0, energy: 0 };
  const HELP = '1–8 acts  ·  ← → previous / next  ·  drag to interact  ·  Space pause  ·  M mute  ·  H under the hood  ·  X x-ray  ·  S replay  ·  F fullscreen  ·  R record';
  const XRAY = `
in vec2 vUv; out vec4 o; uniform sampler2D uTex; uniform int uMode; uniform float uScale;
vec3 hue(float h) { return clamp(abs(fract(h + vec3(0.0, 2.0, 1.0) / 3.0) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }
void main() {
  vec4 t = texture(uTex, vUv) * uScale;
  vec3 c;
  if (uMode == 1) c = t.rrr;
  else if (uMode == 2) c = t.x >= 0.0 ? vec3(t.x, t.x * 0.55, t.x * 0.1) : vec3(-t.x * 0.1, -t.x * 0.55, -t.x);
  else if (uMode == 3) c = hue(atan(t.y, t.x) / 6.2831853) * clamp(length(t.xy), 0.0, 1.0);
  else if (uMode == 4) c = abs(t.rgb);
  else c = t.rgb / (1.0 + max(max(t.r, t.g), max(t.b, 0.0)) * 0.25);
  if (any(isnan(c))) c = vec3(1.0, 0.0, 1.0);
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;
  const XRAY_MODES = { rgb: 0, r: 1, signed: 2, vec: 3, abs: 4 };

  function placeholder(id, why = 'not built yet') {
    return {
      id, title: id, tagline: `scene ${why}`, math: '', facts: [],
      create(G) {
        const p = G.program(`in vec2 vUv; out vec4 o; uniform float uT;
void main() { o = vec4(0.03 + 0.03 * cos(uT * 0.4 + vUv.xyx * 3.0 + vec3(0.0, 2.0, 4.0)), 1.0); }`, { name: 'placeholder' });
        return { render(dst, ctx) { G.quad(p, { uT: ctx.t }, dst); } };
      },
    };
  }

  // The soundtrack is synthesised to PCM once, then played from a buffer. See docs/CONTRACT.md.
  function createAudio() {
    let music = null;
    try {
      music = EM.musicFactory ? EM.musicFactory() : null;
      music?.compose(EM.ACTS);
    } catch (e) {
      console.error(`soundtrack failed to load: ${e.stack || e.message}`);
      music = null;
    }
    const FADE = 0.03;
    let ctx = null, gain = null, source = null, buffer = null, pcm = null, envelope = null;
    let startedAt = 0, offset = 0, muted = false;
    let region = null, segments = [], nextAt = 0, seenTime = -1, seenAt = 0;

    function renderInWorker(onProgress) {
      const code = `const music = (${EM.musicFactory.toString()})();
self.onmessage = (e) => {
  try {
    music.compose(e.data.acts);
    const r = music.render(e.data.sampleRate, (p) => self.postMessage({ progress: p }));
    self.postMessage({ done: r }, [r.left.buffer, r.right.buffer]);
  } catch (err) { self.postMessage({ error: String((err && err.stack) || err) }); }
};`;
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        const worker = new Worker(url);
        const done = () => { worker.terminate(); URL.revokeObjectURL(url); };
        worker.onmessage = (e) => {
          if (e.data.progress !== undefined) onProgress?.(e.data.progress);
          else { done(); e.data.done ? resolve(e.data.done) : reject(new Error(e.data.error)); }
        };
        worker.onerror = (e) => { done(); reject(new Error(e.message || 'audio worker failed')); };
        worker.postMessage({ acts: EM.ACTS, sampleRate: 44100 });
      });
    }

    function measure({ left, right, sampleRate }) {
      const hop = Math.round(sampleRate / 60);
      const env = new Float32Array(Math.ceil(left.length / hop));
      for (let i = 0; i < env.length; i++) {
        let sum = 0;
        const end = Math.min(left.length, (i + 1) * hop);
        for (let j = i * hop; j < end; j++) { const m = 0.5 * (left[j] + right[j]); sum += m * m; }
        env[i] = Math.sqrt(sum / hop);
      }
      const ref = Float32Array.from(env).sort()[Math.floor(env.length * 0.98)] || 1;
      return env.map((v) => Math.min(1, v / ref));
    }

    async function prepare(onProgress) {
      if (!music || pcm) return !!pcm;
      try {
        try { pcm = await renderInWorker(onProgress); } catch (e) {
          console.warn(`audio worker unavailable (${e.message}); rendering on the main thread`);
          pcm = music.render(44100, onProgress);
        }
        envelope = measure(pcm);
      } catch (e) {
        console.error(`soundtrack failed: ${e.stack || e.message}`);
        pcm = null;
      }
      return !!pcm;
    }

    // One pass of a looped region, faded at both ends so the seam neither clicks nor gaps.
    function segment(when, from, length) {
      const node = ctx.createBufferSource();
      const fade = ctx.createGain();
      node.buffer = buffer;
      node.connect(fade);
      fade.connect(gain);
      fade.gain.setValueAtTime(0, when);
      fade.gain.linearRampToValueAtTime(1, when + FADE);
      fade.gain.setValueAtTime(1, when + length - FADE);
      fade.gain.linearRampToValueAtTime(0, when + length);
      node.start(when, from, length);
      segments.push({ node, end: when + length });
      return node;
    }
    function tick() {
      if (!region || !ctx) return;
      while (nextAt < ctx.currentTime + 1) {
        segment(nextAt, region.start, region.duration);
        nextAt += region.duration - FADE;
      }
      segments = segments.filter((s) => s.end > ctx.currentTime);
    }
    function play(T, loop) {
      if (!pcm) return;
      if (!ctx) {
        ctx = new AudioContext({ sampleRate: pcm.sampleRate });
        gain = ctx.createGain();
        gain.gain.value = muted ? 0 : 1;
        gain.connect(ctx.destination);
        buffer = ctx.createBuffer(2, pcm.left.length, pcm.sampleRate);
        buffer.copyToChannel(pcm.left, 0);
        buffer.copyToChannel(pcm.right, 1);
      }
      ctx.resume();
      stop();
      offset = T;
      startedAt = ctx.currentTime;
      if (loop) {
        region = loop;
        source = segment(startedAt, loop.start, loop.duration);
        nextAt = startedAt + loop.duration - FADE;
        return;
      }
      source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(gain);
      source.start(0, clamp(T, 0, buffer.duration - 0.05));
    }
    function stop() {
      if (source && !region) segments.push({ node: source, end: 0 });
      segments.forEach((s) => { s.node.stop(); s.node.disconnect(); });
      segments = [];
      region = null;
      source = null;
    }

    async function wav() {
      if (!(await prepare())) return null;
      const n = pcm.left.length;
      const bytes = new ArrayBuffer(44 + n * 4);
      const v = new DataView(bytes);
      const tag = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
      tag(0, 'RIFF'); v.setUint32(4, 36 + n * 4, true); tag(8, 'WAVE'); tag(12, 'fmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
      v.setUint32(24, pcm.sampleRate, true); v.setUint32(28, pcm.sampleRate * 4, true);
      v.setUint16(32, 4, true); v.setUint16(34, 16, true); tag(36, 'data'); v.setUint32(40, n * 4, true);
      for (let i = 0; i < n; i++) {
        v.setInt16(44 + i * 4, Math.round(clamp(pcm.left[i], -1, 1) * 32767), true);
        v.setInt16(46 + i * 4, Math.round(clamp(pcm.right[i], -1, 1) * 32767), true);
      }
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.readAsDataURL(new Blob([bytes]));
      });
    }

    return {
      prepare, play, stop, wav, tick,
      playing: () => !!source && ctx.state === 'running',
      stalled() {
        const now = performance.now();
        if (ctx.currentTime !== seenTime) { seenTime = ctx.currentTime; seenAt = now; return false; }
        return now - seenAt > 250;
      },
      time: () => offset + (ctx.currentTime - startedAt),
      pause: (yes) => { if (ctx) yes ? ctx.suspend() : ctx.resume(); },
      toggleMute() { muted = !muted; if (gain) gain.gain.value = muted ? 0 : 1; },
      tap() {
        if (!ctx) return null;
        const dest = ctx.createMediaStreamDestination();
        gain.connect(dest);
        return dest.stream;
      },
      state(T) {
        const s = music ? music.state(T) : SILENCE;
        const energy = envelope ? envelope[clamp(Math.floor(T * 60), 0, envelope.length - 1)] : s.energy ?? 0;
        return { ...SILENCE, ...s, energy };
      },
    };
  }

  EM.boot = function boot() {
    const params = new URLSearchParams(location.search);
    const harness = params.has('harness');
    const errors = [];
    const rawError = console.error.bind(console);
    console.error = (...args) => { errors.push(args.map(String).join(' ')); rawError(...args); };
    window.addEventListener('error', (e) => errors.push(`${e.message} @ ${e.filename}:${e.lineno}`));

    const $ = (id) => document.getElementById(id);
    const canvas = $('view');
    const splash = $('splash');
    let resolveReady;
    const ready = new Promise((r) => { resolveReady = r; });
    if (harness) { EM.harness = { ready, errors }; splash.hidden = true; }

    const fatal = (message) => {
      splash.hidden = false;
      $('buttons').hidden = true;
      $('bar').hidden = true;
      $('load').hidden = false;
      $('status').textContent = message;
    };

    run().then(resolveReady).catch((e) => { console.error(e.stack || String(e)); fatal(e.message); resolveReady(); });

    async function run() {
      const G = EM.createGL(canvas);
      EM.G = G;
      const post = EM.createPost(G);
      const ui = EM.createUI(G);
      const audio = createAudio();
      const xray = G.program(XRAY, { name: 'xray' });
      canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); fatal('The GPU context was lost. Reload the page.'); });

      const S = {
        mode: harness ? 'harness' : 'splash', T: 0, sbT: 0, sbAt: 0, current: null, paused: false,
        hud: false, xray: false, scale: 1, fps: 60, gpuMs: 0,
      };
      const recs = new Map();
      const neutral = () => ({ x: 0.5, y: 0.5, dx: 0, dy: 0, down: false, pressed: false, released: false, wheel: 0, active: false });
      const input = neutral();
      const consumeInput = () => { input.pressed = false; input.released = false; input.dx = 0; input.dy = 0; input.wheel = 0; };

      // --- sizes -------------------------------------------------------------
      let W = 2, H = 2, rw = 0, rh = 0, hdr = null, prev = null, hasPrev = false;
      let recorder = null;
      function resizeCanvas() {
        if (recorder) return; // an encoder needs a constant frame size; applied when recording stops
        let w = window.innerWidth, h = window.innerHeight;
        if (!harness) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          w *= dpr; h *= dpr;
          const k = Math.min(1, Math.sqrt((2560 * 1440) / (w * h)));
          w *= k; h *= k;
        }
        W = Math.max(2, Math.round(w));
        H = Math.max(2, Math.round(h));
        if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
      }
      function ensureTargets() {
        const w = Math.max(2, Math.round(W * S.scale)), h = Math.max(2, Math.round(H * S.scale));
        if (w === rw && h === rh) return;
        rw = w; rh = h;
        hdr?.dispose();
        prev?.dispose();
        hdr = G.target(rw, rh, { format: 'rgba16f' });
        prev = G.target(rw, rh, { format: 'rgba16f' });
        hasPrev = false;
      }

      // --- scenes ------------------------------------------------------------
      const report = (id, what, e) => console.error(`[scene ${id}] ${what} failed: ${e.stack || e.message || e}`);
      function call(rec, method, ...args) {
        const fn = rec.inst[method];
        if (!fn) return undefined;
        try { return fn.apply(rec.inst, args); } catch (e) {
          if (!rec.reported.has(method)) { rec.reported.add(method); report(rec.id, method, e); }
          return undefined;
        }
      }
      const actOf = (id) => EM.ACTS.find((a) => a.id === id) || { id, index: 0, start: 0, duration: 16 };
      function makeEnv(id, w, h) {
        const seed = hashString(id);
        return { width: w, height: h, rng: (salt = 0) => mulberry32(seed + salt * 7919), snapshot };
      }
      function createRec(id, w, h) {
        const rec = { id, def: EM.scenes.get(id) || placeholder(id), w, h, aspect: w / h, steps: 0, inst: null, reported: new Set() };
        try { rec.inst = rec.def.create(G, makeEnv(id, w, h)); } catch (e) {
          report(id, 'create', e);
          rec.def = placeholder(id, 'failed to start');
          rec.inst = rec.def.create(G, makeEnv(id, w, h));
        }
        return rec;
      }
      function getRec(id) {
        ensureTargets();
        let rec = recs.get(id);
        if (!rec) recs.set(id, (rec = createRec(id, rw, rh)));
        if (rec.w !== rw || rec.h !== rh) { rec.w = rw; rec.h = rh; call(rec, 'resize', rw, rh); }
        return rec;
      }
      const sceneCtx = (rec, t, T, inp = input) => ({
        t, T, dt: STEP, frame: rec.steps, duration: actOf(rec.id).duration,
        mode: S.mode === 'sandbox' || S.mode === 'splash' ? 'sandbox' : 'show',
        audio: audio.state(T), input: inp,
      });
      // Advance a scene to local time `local` in fixed steps. timeOf maps scene time to show time.
      // Offline (harness, video) every step runs. Live, at most `perFrame` run per frame, so a heavy
      // simulation slows down slightly instead of dragging the frame rate into a spiral.
      function stepRec(rec, local, timeOf, perFrame = Infinity, onStep = null) {
        const goal = Math.floor(local / STEP + 1e-6);
        if (goal < rec.steps) { call(rec, 'reset'); rec.steps = 0; }
        if (perFrame !== Infinity && goal - rec.steps > BACKLOG) rec.steps = goal - BACKLOG;
        const until = Math.min(goal, rec.steps + perFrame);
        while (rec.steps < until) {
          const t = rec.steps * STEP;
          onStep?.(t);
          call(rec, 'update', sceneCtx(rec, t, timeOf(t)));
          rec.steps++;
          consumeInput();
        }
      }
      // A display-referred picture of another scene at time t (RGBA8 target; caller disposes it).
      function snapshot(id, t, w, h) {
        const rec = createRec(id, w, h);
        const act = actOf(id);
        const quiet = neutral();
        const goal = Math.floor(t / STEP + 1e-6);
        while (rec.steps < goal) {
          call(rec, 'update', sceneCtx(rec, rec.steps * STEP, act.start + rec.steps * STEP, quiet));
          rec.steps++;
        }
        const scene = G.target(w, h, { format: 'rgba16f' });
        const out = G.target(w, h, { format: 'rgba8' });
        const ctx = sceneCtx(rec, t, act.start + t, quiet);
        call(rec, 'render', scene, ctx);
        const p = { ...POST, ...rec.def.post, ...(call(rec, 'post', ctx) || {}), grain: 0, aberration: 0, vignette: 0.1 };
        post.run(scene, p, { dst: out });
        call(rec, 'dispose');
        scene.dispose();
        return out;
      }

      // --- drawing -----------------------------------------------------------
      function drawXray(rec) {
        const views = (call(rec, 'debug') || []).slice(0, 4);
        if (!views.length) return [];
        const pad = Math.round(W * 0.012);
        const th = Math.min(Math.round((W * 0.2 * H) / W), Math.floor((H - 11 * pad) / 4));
        const tw = Math.round((th * W) / H);
        const tiles = views.map((v, i) => {
          const tile = { x: W - pad - tw, y: pad * 2.4 + i * (th + pad * 2.2), w: tw, h: th, label: v.label };
          tile.y = Math.round(tile.y);
          G.quad(xray, { uTex: v.tex, uMode: XRAY_MODES[v.mode] ?? 0, uScale: v.scale ?? 1 }, null, { viewport: [tile.x, H - tile.y - th, tw, th] });
          return tile;
        });
        return [EM.cards.labels(tiles)];
      }
      function drawFrame(rec, local, T, { trans = 1, fade = 1, items = [], video = false } = {}) {
        ensureTargets();
        G.clear(hdr);
        const ctx = sceneCtx(rec, local, T);
        call(rec, 'render', hdr, ctx);
        const p = { ...POST, ...rec.def.post, ...(call(rec, 'post', ctx) || {}) };
        if (video) p.grain *= 0.4;
        S.lastPost = p;
        S.lastFade = fade;
        post.run(hdr, p, { prev: hasPrev ? prev : null, trans, time: T, fade });
        if (S.xray) items = items.concat(drawXray(rec));
        ui.render(W, H, items);
      }
      function hudItems(rec) {
        if (!S.hud) return [];
        return [EM.cards.hud([
          'EMERGENCE · under the hood',
          `${harness ? '' : `${Math.round(S.fps)} fps · `}${S.gpuMs ? `GPU ${S.gpuMs.toFixed(1)} ms · ` : ''}render ${rw}×${rh}`,
          `scene: ${rec.def.title || rec.id}`,
          ...(rec.def.facts || []).map((f) => `· ${f}`),
          ...(call(rec, 'stats') || []).map((s) => `> ${s}`),
        ])];
      }
      const cardAlpha = (t, def) => {
        const out = def.cardOut ?? 6.2;
        return def.card === false ? 0 : smoothstep(0.35, 1.2, t) * (1 - smoothstep(out, out + 1, t));
      };
      function showItems(rec, act, local, T) {
        const items = [];
        const a = cardAlpha(local, rec.def);
        if (a > 0.01) items.push(EM.cards.title(rec.def, act.index, Math.round(a * 40) / 40));
        if (rec.def.progress !== false) items.push(EM.cards.progress(T, 0.3 + 0.7 * (Math.round(a * 10) / 10)));
        return items.concat(hudItems(rec));
      }
      const showFade = (T) => smoothstep(0, 0.8, T) * (1 - smoothstep(EM.DURATION - 1.0, EM.DURATION, T));

      function switchTo(id, { freeze = true } = {}) {
        ensureTargets();
        hasPrev = freeze && !!S.current;
        if (hasPrev) post.run(hdr, { ...S.lastPost, grain: 0 }, { dst: prev, fade: S.lastFade });
        S.current = id;
        let rec = getRec(id);
        // Some simulations size their world to the window they were born in; rebuild them if it changed shape.
        if (rec.def.fixedAspect && Math.abs(Math.log(rw / rh / rec.aspect)) > 0.18) {
          call(rec, 'dispose');
          recs.delete(id);
          rec = getRec(id);
        }
        call(rec, 'reset');
        rec.steps = 0;
        return rec;
      }

      resizeCanvas();
      ensureTargets();
      await document.fonts.ready;

      // --- harness (screenshots, perf, video) --------------------------------
      if (harness) {
        const sync = () => {
          G.gl.bindFramebuffer(G.gl.FRAMEBUFFER, null);
          G.gl.readPixels(0, 0, 1, 1, G.gl.RGBA, G.gl.UNSIGNED_BYTE, new Uint8Array(4));
        };
        const yieldTask = () => new Promise((r) => setTimeout(r, 0));
        async function seek(rec, local, act, onStep) {
          const goal = Math.floor(local / STEP + 1e-6);
          let batch = 0;
          while (rec.steps < goal) {
            stepRec(rec, Math.min(goal, rec.steps + 10) * STEP, (t) => act.start + t, Infinity, onStep);
            if (++batch % 2 === 0 || rec.steps >= goal) { sync(); await yieldTask(); }
          }
        }
        function dragHook(drag) {
          if (!drag) return null;
          return (t) => {
            const k = (t - drag.start) / (drag.end - drag.start);
            if (k >= 0 && k <= 1) {
              const x = drag.from[0] + (drag.to[0] - drag.from[0]) * k;
              const y = drag.from[1] + (drag.to[1] - drag.from[1]) * k;
              if (!input.down) { input.pressed = true; input.x = x; input.y = y; }
              Object.assign(input, { dx: x - input.x, dy: y - input.y, x, y, down: true, active: true });
            } else if (input.down) { input.down = false; input.released = true; }
          };
        }
        async function goto(id, t, o = {}) {
          resizeCanvas();
          S.mode = o.mode === 'sandbox' ? 'sandbox' : 'harness';
          S.hud = !!o.hud;
          S.xray = !!o.xray;
          Object.assign(input, neutral(), o.input || {});
          const act = actOf(id);
          const rec = switchTo(id, { freeze: false });
          await seek(rec, t, act, dragHook(o.drag));
          const T = act.start + (o.mode === 'sandbox' ? t % act.duration : t);
          drawFrame(rec, t, T, { items: o.title ? showItems(rec, act, t, T) : hudItems(rec) });
          sync();
          return { steps: rec.steps, errors: errors.slice() };
        }
        async function show(T, o = {}) {
          resizeCanvas();
          S.mode = 'harness';
          S.hud = !!o.hud;
          S.xray = !!o.xray;
          S.current = null;
          const act = EM.actAt(T), local = T - act.start;
          if (act.index > 0 && local < TRANSITION) {
            const before = EM.ACTS[act.index - 1];
            const last = switchTo(before.id, { freeze: false });
            await seek(last, before.duration - STEP, before);
            drawFrame(last, before.duration - STEP, act.start - STEP);
          }
          const rec = switchTo(act.id);
          await seek(rec, local, act);
          drawFrame(rec, local, T, { trans: clamp(local / TRANSITION), items: showItems(rec, act, local, T) });
          sync();
          return { errors: errors.slice() };
        }
        // Sequential, deterministic show frames for video export.
        async function frame(i, fps = 60) {
          S.mode = 'harness';
          const T = i / fps;
          const act = EM.actAt(T), local = T - act.start;
          if (S.current !== act.id) switchTo(act.id);
          const rec = getRec(act.id);
          await seek(rec, local, act);
          drawFrame(rec, local, T, {
            trans: clamp(local / TRANSITION), fade: showFade(T), items: showItems(rec, act, local, T), video: true,
          });
          return canvas.toDataURL('image/jpeg', 0.95);
        }
        async function perf(id, t, frames = 60, o = {}) {
          await goto(id, t, o);
          const act = actOf(id), rec = getRec(id);
          const t0 = performance.now();
          for (let i = 1; i <= frames; i++) {
            const local = t + i * STEP;
            stepRec(rec, local, (x) => act.start + x);
            drawFrame(rec, local, act.start + local);
            sync();
          }
          return (performance.now() - t0) / frames;
        }
        Object.assign(EM.harness, {
          goto, show, frame, perf,
          wav: () => audio.wav(),
          setInput: (v) => Object.assign(input, v),
          music: () => audio,
        });
        return;
      }

      // --- live modes ----------------------------------------------------------
      const perFrame = () => (S.gpuMs > 11 ? 1 : 3);
      function startShow() {
        splash.hidden = true;
        Object.assign(S, { mode: 'show', T: 0, current: null, paused: false });
        hasPrev = false;
        audio.play(0);
      }
      function enterSandbox(id) {
        splash.hidden = true;
        const act = actOf(id);
        Object.assign(S, { mode: 'sandbox', sbT: 0, sbAt: performance.now(), paused: false });
        switchTo(id);
        audio.play(act.start, act);
      }
      function skip(direction) {
        const i = clamp(actOf(S.current).index + direction, 0, EM.ACTS.length - 1);
        const act = EM.ACTS[i];
        if (S.mode === 'sandbox') { enterSandbox(act.id); return; }
        S.T = act.start;
        if (S.paused) {
          // Nothing will advance while paused, so jump past the dissolve and simulate up to there now.
          S.T += 1.5;
          const rec = switchTo(act.id, { freeze: false });
          stepRec(rec, 1.5, (t) => act.start + t);
        } else if (S.current === act.id) S.current = null;
        audio.play(S.T);
        audio.pause(S.paused);
      }

      function tickSplash(dt) {
        S.sbT += dt;
        const id = EM.scenes.has('spacetime') ? 'spacetime' : 'ignition';
        if (S.current !== id) { switchTo(id, { freeze: false }); S.sbT = 0; }
        const rec = getRec(id);
        stepRec(rec, S.sbT, () => 0, perFrame());
        drawFrame(rec, S.sbT, 0, { fade: 0.6 });
      }
      // The audio clock leads. If it stalls, run on frame time and pull the audio back into step after.
      function showClock(dt) {
        const free = S.T + (S.paused ? 0 : dt);
        if (S.paused || !audio.playing() || audio.stalled()) return free;
        const heard = audio.time();
        if (heard < free - 0.25) { audio.play(free); return free; }
        // Never step back (audio trails by a few ms after a resume): a scene restarts if time does.
        return Math.max(heard, S.T);
      }
      function tickShow(dt) {
        const T = showClock(dt);
        if (T >= EM.DURATION) {
          // Stay on the finale, still running, and hand over the controls.
          Object.assign(S, { mode: 'sandbox', sbT: actOf(S.current).duration, sbAt: performance.now() - 1500 });
          return;
        }
        S.T = T;
        const act = EM.actAt(T);
        if (S.current !== act.id) switchTo(act.id);
        const rec = getRec(act.id);
        const local = Math.max(0, T - act.start);
        stepRec(rec, local, (t) => act.start + t, perFrame());
        drawFrame(rec, local, T, { trans: clamp(local / TRANSITION), fade: showFade(T), items: showItems(rec, act, local, T) });
      }
      function tickSandbox(dt) {
        const act = actOf(S.current);
        if (!S.paused) S.sbT += dt;
        audio.tick();
        const rec = getRec(S.current);
        stepRec(rec, S.sbT, (t) => act.start + (t % act.duration), perFrame());
        const age = (performance.now() - S.sbAt) / 1000;
        const items = [];
        const a = rec.def.sandboxCard === false ? 0 : cardAlpha(age, rec.def);
        if (a > 0.01) items.push(EM.cards.title(rec.def, act.index, Math.round(a * 40) / 40));
        const help = 1 - smoothstep(8, 10, age);
        if (help > 0.01) items.push(EM.cards.help(HELP, Math.round(help * 20) / 20));
        drawFrame(rec, S.sbT, act.start + (S.sbT % act.duration), { trans: clamp(age / TRANSITION), items: items.concat(hudItems(rec)) });
      }

      // --- input ---------------------------------------------------------------
      const locate = (e) => {
        const r = canvas.getBoundingClientRect();
        return [(e.clientX - r.left) / r.width, 1 - (e.clientY - r.top) / r.height];
      };
      canvas.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        canvas.setPointerCapture(e.pointerId);
        const [x, y] = locate(e);
        Object.assign(input, { x, y, down: true, pressed: true, active: true });
      });
      canvas.addEventListener('pointermove', (e) => {
        const [x, y] = locate(e);
        input.dx += x - input.x;
        input.dy += y - input.y;
        input.x = x;
        input.y = y;
        if (input.down && !(e.buttons & 1)) release();
      });
      canvas.addEventListener('contextmenu', (e) => e.preventDefault());
      const release = () => { if (input.down) Object.assign(input, { down: false, released: true }); };
      canvas.addEventListener('pointerup', release);
      canvas.addEventListener('pointercancel', release);
      canvas.addEventListener('wheel', (e) => { e.preventDefault(); input.wheel += e.deltaY / 100; input.active = true; }, { passive: false });

      function toggleRecord() {
        if (recorder) { recorder.stop(); recorder = null; $('rec').hidden = true; resizeCanvas(); return; }
        const stream = canvas.captureStream(60);
        audio.tap()?.getAudioTracks().forEach((t) => stream.addTrack(t));
        const type = ['video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm']
          .find((t) => MediaRecorder.isTypeSupported(t));
        const chunks = [];
        recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 20e6 });
        recorder.ondataavailable = (e) => chunks.push(e.data);
        recorder.onstop = () => {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob(chunks, { type }));
          a.download = `emergence-capture.${type.startsWith('video/mp4') ? 'mp4' : 'webm'}`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 30000);
        };
        recorder.onerror = () => { recorder = null; $('rec').hidden = true; resizeCanvas(); };
        recorder.start(1000);
        $('rec').hidden = false;
      }

      window.addEventListener('keydown', (e) => {
        if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
        const k = e.key.toLowerCase();
        if (k === 'f') {
          document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.();   // iPhone has none
          return;
        }
        if ($('buttons').hidden) return;
        if (/^[1-8]$/.test(k)) enterSandbox(EM.ACTS[+k - 1].id);
        else if (k === 's') startShow();
        else if (S.mode === 'splash') { if (k === 'enter') startShow(); }
        else if (k === ' ') { e.preventDefault(); S.paused = !S.paused; audio.pause(S.paused); }
        else if (k === 'h') S.hud = !S.hud;
        else if (k === 'x') S.xray = !S.xray;
        else if (k === 'm') audio.toggleMute();
        else if (k === 'r') toggleRecord();
        else if (k === 'arrowright') skip(1);
        else if (k === 'arrowleft') skip(-1);
      });
      window.addEventListener('resize', resizeCanvas);
      document.addEventListener('visibilitychange', () => audio.pause(document.hidden || S.paused));

      // --- frame loop with GPU timing and dynamic resolution -----------------------
      const timer = G.ext.timer;
      const queries = [];
      let last = performance.now(), due = last, adaptAt = last, smooth = 0, probe = null, simBound = null;
      function adapt() {
        if (simBound !== S.current) simBound = null;
        smooth = S.fps > 57 ? smooth + 1 : 0;
        if (probe) {
          // Did the last reduction pay off? If the cost is simulation, not pixels, give the pixels back.
          if (probe.act === S.current && S.gpuMs > probe.gpuMs * 0.88) { S.scale = probe.scale; simBound = S.current; }
          probe = null;
        } else if (S.fps < 50 && S.scale > 0.5 && simBound === null) {
          probe = { scale: S.scale, gpuMs: S.gpuMs, act: S.current };
          S.scale = Math.max(0.5, S.scale - 0.125);
        } else if (S.scale < 1 && smooth > 0 && ((S.gpuMs && S.gpuMs < 8) || smooth >= 4)) {
          S.scale = Math.min(1, S.scale + 0.125);
          smooth = 0;
        }
      }
      function loop(now) {
        requestAnimationFrame(loop);
        if (now < due - 3) return;
        due = Math.max(due + 1000 / 60, now);
        const dt = clamp((now - last) / 1000, 0, 0.1);
        last = now;
        if (dt > 0) S.fps = S.fps * 0.95 + (1 / dt) * 0.05;
        while (queries.length && G.gl.getQueryParameter(queries[0], G.gl.QUERY_RESULT_AVAILABLE)) {
          const q = queries.shift();
          if (!G.gl.getParameter(timer.GPU_DISJOINT_EXT)) {
            const ms = G.gl.getQueryParameter(q, G.gl.QUERY_RESULT) / 1e6;
            S.gpuMs = S.gpuMs ? S.gpuMs * 0.9 + ms * 0.1 : ms;
          }
          G.gl.deleteQuery(q);
        }
        let query = null;
        if (timer && queries.length < 4) { query = G.gl.createQuery(); G.gl.beginQuery(timer.TIME_ELAPSED_EXT, query); }
        try {
          if (S.mode === 'splash') tickSplash(dt);
          else if (S.mode === 'show') tickShow(dt);
          else tickSandbox(dt);
        } finally {
          if (query) { G.gl.endQuery(timer.TIME_ELAPSED_EXT); queries.push(query); }
        }
        if (now - adaptAt > 2000) { adaptAt = now; adapt(); }
      }

      // --- loading ---------------------------------------------------------------
      const bar = (p, text) => { $('bar').style.width = `${Math.round(p * 100)}%`; if (text) $('status').textContent = text; };
      const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      let compiled = 0, synth = 0;
      const progress = (text) => bar(0.4 * (compiled / EM.ACTS.length) + 0.6 * synth, text);
      const soundtrack = audio.prepare((p) => { synth = p; progress(); });
      for (const act of EM.ACTS) {
        progress(`compiling shaders · ${act.index + 1}/${EM.ACTS.length}`);
        await nextFrame();
        getRec(act.id);
        compiled++;
      }
      requestAnimationFrame(loop);
      progress('synthesising the soundtrack');
      await soundtrack;
      $('load').hidden = true;
      $('buttons').hidden = false;
      $('begin').addEventListener('click', (e) => { e.target.blur(); startShow(); });
      $('explore').addEventListener('click', (e) => { e.target.blur(); enterSandbox('ignition'); });
    }
  };
})();
