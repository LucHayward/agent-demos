(() => {
  'use strict';
  const EM = (window.EM = window.EM || {});

  // The running order. Engine, music and video export all read this one table.
  EM.SCHEDULE = [
    { id: 'ignition', duration: 16 },
    { id: 'gravity', duration: 16 },
    { id: 'spacetime', duration: 18 },
    { id: 'worlds', duration: 16 },
    { id: 'flow', duration: 16 },
    { id: 'life', duration: 16 },
    { id: 'mind', duration: 20 },
    { id: 'finale', duration: 20 },
  ];
  let start = 0;
  EM.ACTS = EM.SCHEDULE.map((a, index) => {
    const act = { ...a, index, start };
    start += a.duration;
    return act;
  });
  EM.DURATION = start;
  EM.actAt = (T) => EM.ACTS.findLast((a) => T >= a.start) || EM.ACTS[0];

  EM.scenes = new Map();
  EM.scene = (def) => EM.scenes.set(def.id, def);

  const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  };

  const ease = {
    inOut: (t) => { t = clamp(t); return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; },
    out: (t) => 1 - Math.pow(1 - clamp(t), 3),
    in: (t) => Math.pow(clamp(t), 3),
    outExpo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * clamp(t))),
    sine: (t) => 0.5 - 0.5 * Math.cos(Math.PI * clamp(t)),
  };

  // Deterministic PRNG. Scenes must use this instead of Math.random.
  const mulberry32 = (seed) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  const hashString = (s) => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  };

  const v3 = {
    add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
    sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
    scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
    dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
    cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
    len: (a) => Math.hypot(a[0], a[1], a[2]),
    norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
    mix: (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)],
  };

  // Column-major 4x4 matrices, as WebGL expects.
  const m4 = {
    identity: () => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
    perspective(fovy, aspect, near, far) {
      const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
      return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
    },
    lookAt(eye, center, up) {
      const z = v3.norm(v3.sub(eye, center));
      const x = v3.norm(v3.cross(up, z));
      const y = v3.cross(z, x);
      return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0,
        -v3.dot(x, eye), -v3.dot(y, eye), -v3.dot(z, eye), 1]);
    },
    mul(a, b) {
      const out = new Float32Array(16);
      for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 4; r++) {
          out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
        }
      }
      return out;
    },
  };

  EM.util = { clamp, lerp, smoothstep, ease, mulberry32, hashString, v3, m4 };
})();
