/* SIGNALS. A forest of neurons in which every branch is live membrane.
   About a hundred thousand compartments each solve the Hodgkin–Huxley equations (J. Physiol. 117:500, 1952): voltage and the
   three gates m, h and n, coupled along the branches by the cable equation and from cell to cell by chemical synapses.
   The film stimulates one cell. Which cells fire after it, and when, follows from the wiring; so does what opens and lights up at the
   synapse the film visits. Camera, exposure and lamps are directed. */
E.scene('nerve', E => {
  const W = 512;                             // compartments per neuron: one row of every table
  const N = [64, 128, 256, 384][E.q];        // neurons, by quality tier
  const DT = 0.01;                           // ms per pass
  const SYN_EVERY = 4;                       // passes between two updates of the synapses
  const REST = [-64.9964, 0.052955, 0.596, 0.317732];      // V (mV), m, h and n of a membrane left alone
  const FILM = { celsius: 10, na: 120, weight: 250 };      // °C; mS/cm² of all sodium channels, and of an open synapse
  const SHOCK = { current: 1000, passes: 32 };             // µA/cm²: what sets off the first cell
  const VESICLES = { dose: 6, spend: 150, refill: 40 };    // mM from a full terminal; how fast it empties, per ms; ms to refill
  const DOCKED = 24, LOOSE = 170, RECEPTORS = 90;          // at the synapse we visit: vesicles in place, vesicles behind them, receptors

  /* ── growing the forest ───────────────────────────────────────────────────────────────────────────────────
     Runs in a worker, so it sees nothing but its arguments. Lengths are micrometres, times milliseconds. */
  const grow = ({ N, W, seed, dt, every, rest, celsius, na, weight, shock, vesicles, receptors }) => {
    const rng = s => {                       // the page's own generator, needed here too
      let a = (s * 0x9E3779B1) >>> 0 || 1;
      const f = () => {
        a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      f.range = (lo, hi) => lo + (hi - lo) * f();
      f.normal = () => Math.sqrt(-2 * Math.log(1 - f())) * Math.cos(TAU * f());
      f.int = n => Math.floor(f() * n);
      f.vec = () => [f.normal(), f.normal(), f.normal()];
      return f;
    };
    const TAU = 2 * Math.PI, clamp = (x, a, b) => x < a ? a : x > b ? b : x;
    const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k], sub = (a, b) => add(a, b, -1);
    const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const len = a => Math.hypot(a[0], a[1], a[2]), dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
    const norm = a => mul(a, 1 / (len(a) || 1));
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const perp = d => norm(cross(d, Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const spoke = (x, y, a) => add(mul(x, Math.cos(a)), y, Math.sin(a));              // at angle a in the plane of x and y
    const turn = (q, v) => { const t = mul(cross(q, v), 2); return add(add(v, t, q[3]), cross(q, t)); };        // by a quaternion
    const catmull = (a, b, c, d, u) => [0, 1, 2].map(k =>                             // a smooth curve from b to c
      b[k] + 0.5 * u * (c[k] - a[k] + u * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + u * (3 * (b[k] - c[k]) + d[k] - a[k]))));

    const STEP = 2;                          // drawing resolution along a branch
    const CALIBRE = 0.14;                    // electrical radius over drawn radius: the real thing is too thin to see
    const AXON = 0.7;                        // drawn radius of an axon, so 0.1 µm for the solver
    const pitch = a => Math.sqrt(1250 * a);  // length of a compartment of radius a: an eighth of its space constant at 100 Hz

    /* A section is an unbranched run of tube: points P, radii R, arc length S; it leaves section `up` at point `at`.
       Once divided it is n compartments of length dx, from number `first` on. */
    const section = (up, at, P, R, more) => {
      const S = [0]; for (let i = 1; i < P.length; i++) S.push(S[i - 1] + dist(P[i], P[i - 1]));
      return { up, at, P, R, S, skip: 0, ...more };
    };
    const tangent = (s, i) => norm(sub(s.P[Math.min(i + 1, s.P.length - 1)], s.P[Math.max(i - 1, 0)]));
    const compAt = (s, i) => s.first + clamp(Math.floor((s.S[i] - s.skip) / s.dx - 1e-6), 0, s.n - 1);
    const stem = s => s.up ? compAt(s.up, s.at) : s.lobe;                             // the compartment it grows out of
    // The two compartments between which the point at arc length x lies, and how far it is from one to the other.
    const between = (s, x) => {
      const u = (x - s.skip) / s.dx - 0.5, k = Math.floor(u), next = s.first + clamp(k + 1, 0, s.n - 1);
      return k < 0 ? [stem(s), next, clamp(2 * u + 1, 0, 1)] : [s.first + Math.min(k, s.n - 1), next, u - k];
    };

    /* ── dendrites: persistent random walks that fork, thinning by Rall's 3/2 power law ─────────────────────── */
    const dendrites = (seed, star) => {
      const r = rng(seed), secs = [], taken = [], soma = r.range(8.5, 10.5), up = [0, 1, 0];
      // Over a length L, thinning from r0 to r1; pulled towards `aim`, or else away from the soma.
      const walk = (parent, at, dir, [r0, r1], L, { aim, pull, wild = 1 }) => {
        let p = parent ? parent.P[at] : [0, 0, 0], d = norm(dir), slow = [0, 0, 0], fast = [0, 0, 0];
        const P = [p], R = [r0], home = d, n = Math.max(3, Math.round(L / STEP));
        for (let i = 1; i <= n; i++) {
          slow = add(mul(slow, 0.93), r.vec(), 0.0085 * wild); fast = add(mul(fast, 0.5), r.vec(), i > 1 ? 0.05 * wild : 0);
          let away = [0, 0, 0];                                                       // dendrites of one cell avoid each other
          for (const q of taken) {
            const x = sub(p, q), m = dot(x, x);
            if (m < 225 && m > 30 && dot(x, d) < 0) away = add(away, x, 0.035 / m);
          }
          const goal = aim || norm([p[0], p[1] * 0.5, p[2]]);
          d = norm(add(add(add(add(add(d, slow), fast), goal, pull), home, 0.02), away));
          p = add(p, d, STEP); P.push(p); R.push(r0 + (r1 - r0) * i / n);
        }
        const s = section(parent, at, P, R, { dir: d }); secs.push(s); return s;
      };
      const settle = s => { for (let i = 3; i < s.P.length; i += 2) taken.push(s.P[i]); return s; };
      const root = (dir, radii, L, habit) => settle(walk(null, 0, dir, radii, L, habit));
      const fork = (s, L, habit, depth) => {
        const end = s.P.length - 1, last = depth < 2;
        const a = r.range(0.32, 0.68), spread = r.range(0.75, 1.3), axis = norm(cross(s.dir, r.vec()));
        const kids = [[a, a - 1], [1 - a, a]].map(([share, side]) => {
          const r0 = Math.max(0.42, s.R[end] * share ** (2 / 3)), r1 = Math.max(0.36, r0 * (last ? 0.55 : 0.92));
          const dir = spoke(s.dir, cross(axis, s.dir), spread * side);
          return walk(s, end, dir, [r0, r1], L * (last ? r.range(0.7, 1.4) : r.range(0.2, 0.45)), habit);
        });
        for (const k of kids) { settle(k); k.free = last; } if (!last) kids.forEach(k => fork(k, L, habit, depth - 1));
      };
      const straight = { pull: 0.02, wild: 0.8 }, free = { pull: 0.015 };
      if (star) for (let i = 0; i < 7; i++) {                                         // a stellate cell: evenly spread arms
        const y = 1 - 2 * (i + 0.5) / 7, a = i * 2.4 + r(), q = Math.sqrt(1 - y * y), dir = [q * Math.cos(a), y, q * Math.sin(a)];
        fork(root(dir, [r.range(1.4, 1.9), 1.2], soma + r.range(12, 24), straight), r.range(50, 75), free, 2);
      } else {                                                                        // a pyramidal cell: a trunk, a crown, a skirt
        let az = r() * TAU;
        const trunk = root([r.normal() * 0.06, 1, r.normal() * 0.06], [2.8, 1.3], r.range(140, 200), { aim: up, pull: 0.05, wild: 0.6 });
        fork(trunk, r.range(45, 65), { aim: up, pull: 0.02 }, 3);
        for (let i = 0; i < 5; i++) {
          az += TAU / 5 + r.range(-0.3, 0.3);
          const el = r.range(-0.8, -0.1), dir = [Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el)];
          fork(root(dir, [r.range(1.6, 2.0), 1.35], soma + r.range(14, 26), straight), r.range(60, 85), free, r() < 0.6 ? 2 : 1);
        }
        for (let i = 0; i < 5; i++) {                                                 // side branches of the trunk
          const j = Math.round((0.17 + 0.68 * (i + r.range(-0.3, 0.3)) / 5) * (trunk.P.length - 1)), d = tangent(trunk, j), e = perp(d);
          az += 2.4 + r.range(-0.4, 0.4);
          const dir = add(spoke(e, cross(d, e), az), d, r.range(0.3, 0.7));
          fork(settle(walk(trunk, j, dir, [r.range(0.75, 0.95), 0.7], r.range(16, 34), free)), r.range(38, 62), free, 1);
        }
      }
      return { secs, soma };
    };

    /* ── compartments: each the same fraction of its own space constant (NEURON's d_lambda rule) ─────────────── */
    const divide = (c, s) => {
      const L = s.S.at(-1) - s.skip, a = CALIBRE * (s.axon ? AXON : s.R.reduce((x, y) => x + y) / s.R.length);
      const n = Math.max(1, Math.round(L / pitch(a)));
      Object.assign(s, { n, dx: L / n, first: c.L.length });
      for (let i = 0, j = 1; i < n; i++) {
        const x = s.skip + (i + 0.5) * s.dx; while (j < s.S.length - 1 && s.S[j] < x) j++;
        const u = (x - s.S[j - 1]) / (s.S[j] - s.S[j - 1]);
        c.up.push(i ? c.L.length - 1 : stem(s)); c.L.push(s.dx);
        c.r.push(s.axon ? AXON : s.R[j - 1] + (s.R[j] - s.R[j - 1]) * u); c.pos.push(add(s.P[j - 1], sub(s.P[j], s.P[j - 1]), u));
      }
    };
    const morphs = Array.from({ length: 8 }, (_, m) => {
      const { secs, soma: R } = dendrites(21 + m, m > 5), c = { L: [], r: [], up: [], pos: [] };
      // The soma is three compartments, so that none ever has more than four neighbours.
      for (let k = 0; k < 3; k++) { c.L.push(R * 0.6); c.r.push(R); c.up.push(k ? 0 : -1); c.pos.push([0, [0, 0.4, -0.4][k] * R, 0]); }
      secs.filter(s => !s.up).forEach((s, k) => { s.lobe = k === 0 ? 0 : k < 4 ? 1 : 2; s.skip = R * 0.9; });
      secs.forEach(s => divide(c, s));
      const dendritic = c.L.length, d = norm([1, -0.6, 0]), P = Array.from({ length: 15 }, (_, i) => mul(d, i * STEP));
      const stub = section(null, 0, P, Array(15).fill(AXON), { lobe: 0, skip: R * 0.9, axon: true }); divide(c, stub);
      return { soma: R, secs: [...secs, stub], stub, c, dendritic };
    });

    /* ── skin: every branch gets a tube, and every vertex of it slides along its spoke to the surface of the smooth union of
          all branches. Forks and roots flow into one another like tissue instead of poking through each other. ──────── */
    const surface = levels => {              // a mesh in the making, with one list of triangles per level of detail
      const pos = [], nrm = [], dat = [], lod = Array.from({ length: levels }, () => []);
      return {
        size: () => pos.length / 3,
        put(p, n, open, r, [c0, c1, w]) {    // open: how unoccluded, negative on a spine; between which compartments, and how far
          pos.push(p[0], p[1], p[2]); nrm.push(n[0] * 127, n[1] * 127, n[2] * 127, open * 127);
          dat.push(c0, c1, w * 65535, r * 1000);
        },
        quads(level, base, rings, sides, dr, ds) {                                    // skipping rings and sides for less detail
          for (let i = 0; i < rings - 1; i += dr) for (let j = 0; j < sides; j += ds) {
            const k = (j + ds) % sides, a = base + i * sides, b = base + Math.min(i + dr, rings - 1) * sides;
            lod[level].push(a + j, b + j, a + k, a + k, b + j, b + k);
          }
        },
        done: () => ({
          pos: new Float32Array(pos), nrm: new Int8Array(nrm), dat: new Uint16Array(dat), lod: lod.map(l => new Uint32Array(l)),
        }),
      };
    };
    const girth = (m, s, i) => {             // roots flare into the soma
      const flare = s.axon ? [0.42, 0.95] : [0.6, 0.8];
      return s.up ? s.R[i] : s.R[i] + (m.soma * flare[0] - s.R[i]) * Math.exp(-((s.S[i] / (m.soma * flare[1])) ** 2));
    };
    // The flesh of a cell: cones between the points of its branches, filed in cubes of 4 µm, and the signed distance to their union.
    const flesh = m => {
      const cones = new Map(), CUBE = 4, REACH = 3.2, none = []; let thickness = 1;
      const key = (x, y, z) => (x + 512) * 1048576 + (y + 512) * 1024 + z + 512;
      const cone = (a, b, ra, rb, branch) => {
        const d = sub(b, a), pad = Math.max(ra, rb) + REACH, it = [...a, ...d, 1 / dot(d, d), ra, rb - ra, branch];
        const lo = a.map((x, k) => Math.floor((Math.min(x, b[k]) - pad) / CUBE));
        const hi = a.map((x, k) => Math.floor((Math.max(x, b[k]) + pad) / CUBE));
        for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
          const k = key(x, y, z), c = cones.get(k); c ? c.push(it) : cones.set(k, [it]);
        }
      };
      cone([0, -0.12 * m.soma, 0], [0, 0.25 * m.soma, 0], m.soma * 0.92, m.soma * 0.72, 0);
      m.secs.forEach((s, g) => {
        for (let i = 1; i < s.P.length; i++) cone(s.P[i - 1], s.P[i], girth(m, s, i - 1), girth(m, s, i), g + 1);
      });
      const distance = (x, y, z) => {
        const list = cones.get(key(Math.floor(x / CUBE), Math.floor(y / CUBE), Math.floor(z / CUBE))) || none, n = list.length;
        let all = 9, allR = 1, near = 9, nearR = 1, branch = -1, sum = 1e-9, weights = 1e-9;
        for (let i = 0; i <= n; i++) {                                    // the cones of one branch follow each other in every list
          const b = i < n ? list[i] : null;
          if (!b || b[9] !== branch) {                                                // fold the finished branch into the union
            if (branch >= 0) {
              const k = 0.6 * Math.min(allR, nearR) + 0.25, h = Math.max(k - Math.abs(all - near), 0), w = Math.exp(-3 * near);
              if (near < all) { all = near; allR = nearR; }
              all -= h * h / (4 * k); sum += w * nearR; weights += w;
            }
            if (!b) break;
            branch = b[9]; near = 9;
          }
          const px = x - b[0], py = y - b[1], pz = z - b[2], t = clamp((px * b[3] + py * b[4] + pz * b[5]) * b[6], 0, 1);
          const qx = px - b[3] * t, qy = py - b[4] * t, qz = pz - b[5] * t, r = b[7] + b[8] * (branch ? t : t * t * (3 - 2 * t));
          const d = Math.sqrt(qx * qx + qy * qy + qz * qz) - r; if (d < near) { near = d; nearR = r; }
        }
        thickness = sum / weights; return all;
      };
      return { distance, thickness: () => thickness };       // thickness: radius of the branches around the last point asked for
    };
    const skin = m => {
      const { distance, thickness } = flesh(m), mesh = surface(5), q = rng(97);
      const cast = (c, u, r, limit, at, sink = 0) => {                                // from centre c along the unit spoke u to the surface
        let t = r;
        for (let k = 0; k < 6; k++) {
          const f = distance(c[0] + u[0] * t, c[1] + u[1] * t, c[2] + u[2] * t);
          t = clamp(t - f, r * 0.6, limit); if (Math.abs(f) < 0.01) break;
        }
        const p = add(c, u, t), [x, y, z] = p, e = 0.12 + 0.05 * r;
        const a = distance(x + e, y - e, z - e), b = distance(x - e, y - e, z + e);
        const d = distance(x - e, y + e, z - e), g = distance(x + e, y + e, z + e), n = norm([a - b - d + g, d + g - a - b, b + g - a - d]);
        const clear = h => distance(x + n[0] * h, y + n[1] * h, z + n[2] * h) / h, open = clamp(0.5 * clear(1.2) + 0.5 * clear(3), 0, 1);
        distance(...p); mesh.put(add(p, n, -sink), n, open, thickness(), at);
      };
      const U = 96, T = 60;                                                           // the soma, by latitude and longitude
      for (let i = 0; i <= T; i++) for (let j = 0; j < U; j++) {
        const a = Math.PI * i / T, b = TAU * j / U;
        cast([0, 0, 0], [Math.sin(a) * Math.cos(b), Math.cos(a), -Math.sin(a) * Math.sin(b)], m.soma * 0.9, m.soma * 1.15, [0, 0, 0]);
      }
      [1, 2, 3, 3, 6].forEach((d, level) => mesh.quads(level, 0, T + 1, U, d, d));
      for (const s of m.secs) {
        const end = s.P.length - 1, sides = s.up ? (s.R[0] > 0.8 ? 12 : 8) : 16, base = mesh.size(), buds = [];
        const t0 = tangent(s, 0), t1 = tangent(s, end), r0 = girth(m, s, 0), r1 = girth(m, s, end);
        const last = s.first + s.n - 1, tip = [last, last, 0]; let e1 = perp(t0), rings = 0;
        const ring = (p, t, r, at, sink) => {
          e1 = norm(sub(e1, mul(t, dot(e1, t)))); rings++; const e2 = cross(e1, t);
          for (let j = 0; j < sides; j++) cast(p, spoke(e1, e2, TAU * j / sides), r, r + 2.6, at, sink);
          return a => spoke(e1, e2, a);
        };
        if (s.up) ring(add(s.P[0], t0, -r0 * 0.8), t0, r0, [stem(s), stem(s), 0]);    // overlap the parent, so that forks close
        for (let i = 0; i < end; i++) for (let h = 0; h < 2; h++) {
          const u = h / 2, x = s.S[i] + u * STEP, depth = x / m.soma;
          if (!s.up && depth < 0.9) continue;                                         // the soma has a skin of its own
          const p = catmull(s.P[Math.max(i - 1, 0)], s.P[i], s.P[i + 1], s.P[Math.min(i + 2, end)], u), at = between(s, x);
          const t = norm(add(mul(tangent(s, i), 1 - u), tangent(s, i + 1), u));
          const r = girth(m, s, i) + (girth(m, s, i + 1) - girth(m, s, i)) * u;
          const side = ring(p, t, r, at, s.up ? 0 : 0.2 * clamp((1.1 - depth) / 0.2, 0, 1));
          if (!s.axon && r < 1.6 && s.S[i] > m.soma * 1.5 && i < end - 1 && q() < 0.3) {
            buds.push({ p, out: norm(add(side(q() * TAU), t, q.range(-0.7, 0.7))), t, r, at });
          }
        }
        ring(s.P[end], t1, r1, tip); const e2 = cross(e1, t1), long = s.free ? 2.6 : 0.98;
        for (const u of [0.35, 0.65, 0.87, 0.97, 1]) {                                // it ends in half an ellipsoid; between two twigs, half a ball
          const w = Math.sqrt(1 - u * u); rings++;
          for (let j = 0; j < sides; j++) {
            const d = spoke(e1, e2, TAU * j / sides), p = add(add(s.P[end], t1, r1 * long * u), d, r1 * w);
            mesh.put(p, norm(add(mul(d, w * long), t1, u)), 1, r1 * Math.max(w, 0.3), tip);
          }
        }
        [[1, 1], [2, 1], [3, 1], [3, 2]].forEach(([dr, ds], level) => mesh.quads(level, base, rings, sides, dr, ds));
        if (!s.up) mesh.quads(4, base, Math.min(rings, Math.ceil(m.soma * 1.5)), sides, 3, 4);     // from afar, only the roots
        for (const { p, out, t, r, at } of buds) {                                    // dendritic spines: a neck and a head
          const kind = q(), [neck, head, flat, slim] = kind < 0.3 ? [q.range(0.1, 0.3), q.range(0.38, 0.6), 1, 0.3]             // stubby
            : kind < 0.65 ? [q.range(0.4, 0.9), q.range(0.62, 0.95), 0.62, 0.2]       // like a mushroom
              : [q.range(1.1, 2.3), q.range(0.26, 0.42), 1.15, 0.13];                 // thin
          const e1 = norm(cross(out, t)), e2 = cross(e1, out), base = mesh.size(), high = head * flat;
          const lathe = [                                                             // height, width, slope
            [-0.2, 0.45, 0.4], [neck * 0.4, slim * 1.25, 0.4], [neck * 0.75, slim, 0], [neck, head * 0.55, -0.85],
            [neck + high * 0.35, head * 0.92, -0.35], [neck + high * 0.75, head, 0.1], [neck + high * 1.2, head * 0.74, 0.65],
            [neck + high * 1.45, head * 0.36, 0.93], [neck + high * 1.52, 0, 1]];
          for (const [h, w, slope] of lathe) for (let j = 0; j < 16; j++) {
            const d = spoke(e1, e2, TAU * j / 16), n = norm(add(mul(d, 1 - Math.abs(slope) + 0.01), out, slope));
            mesh.put(add(add(p, out, r + h), d, w), n, h < 0.3 ? -0.4 : -0.9, Math.max(w, 0.2), at);
          }
          [1, 1, 2].forEach((d, level) => mesh.quads(level, base, lathe.length, 16, d, d));
        }
      }
      return mesh.done();
    };

    /* ── the forest: an even random scatter, with the two leading cells placed by hand ───────────────────────── */
    const r = rng(seed), box = [620, 150, 620], cells = [];
    const plant = (p, m, yaw) => cells.push({ p, m, q: [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)], soma: morphs[m].soma });
    const A = [-560, 40, 330], B = [20, -10, -20];
    plant(A, 0, Math.atan2(A[2] - B[2], B[0] - A[0]) - 0.25); plant(B, 1, 1.1);
    const apart = (p, q) => Math.hypot(p[0] - q[0], (p[1] - q[1]) * 1.4, p[2] - q[2]);
    const way = [0, 0.2, 0.4, 0.6].map(k => add(A, sub(B, A), k));                    // the film will fly along here
    // Each cell takes the roomiest of a few random places. The later it comes, the further it keeps from that way.
    while (cells.length < N) {
      let best, gap = -1;
      for (let k = 0; k < 14; k++) {
        const p = box.map(b => r.range(-b, b)), d = Math.min(...cells.map(c => apart(p, c.p)));
        if (d > gap && way.every(w => apart(p, w) > 0.45 * cells.length)) { gap = d; best = p; }
      }
      plant(best, r.int(morphs.length), r() * TAU);
    }
    for (const { p } of cells) {             // turn the corners of the square inwards: the sheet is round
      const d = Math.hypot(p[0], p[2]), k = (1015 / d - 0.45) * Math.SQRT1_2;
      if (d > 700) [p[0], p[2]] = [(p[0] - p[2]) * k, (p[0] + p[2]) * k];
    }

    /* ── axons: each reaches for a few neighbours, joining the nearest part of what has already grown
          (greedy minimum wiring with a penalty on path length: Cuntz et al. 2010) ───────────────────────────── */
    // The synapse we visit: radius of the terminal, width of the gap, and how far the spine across it stands off its branch. Terminal and
    // spine are drawn about four times life size. The gap is 20 nm wide in life: here it is 25 times wider, or it could not be seen.
    const BULB = 1.95, CLEFT = 0.5, SPINE = 2.4, BEND = 0.22;
    const total = W * N, from = new Uint32Array(total * 4).fill(0xffffffff), fanIn = new Uint8Array(total);      // up to four synapses each
    let hero;                                // the first axon and the synapse at its end, which the film follows
    // Places to go on the dendrites of up to nine neighbours. The first cell goes only to the second, to a stout branch close to its body,
    // where the camera will be waiting.
    const targets = (i, q) => {
      const home = cells[i].p, lead = i === 0, goals = [];
      const near = cells.map((o, j) => [j, dist(o.p, home)]).filter(([j]) => j !== i).sort((a, b) => a[1] - b[1]).slice(0, 16);
      const pool = lead ? [1] : near.map(([j]) => j);
      for (let k = lead ? 1 : 9; k > 0 && pool.length; k--) {
        const [j] = pool.splice(q.int(pool.length), 1), o = cells[j], { c, dendritic } = morphs[o.m]; let best = null;
        for (let t = 0; t < (lead ? dendritic - 3 : 10); t++) {
          const at = 3 + (lead ? t : q.int(dendritic - 3)), p = add(turn(o.q, c.pos[at]), o.p), d = dist(p, home);
          if (lead && (Math.abs(dist(p, o.p) - 38) > 10 || c.r[at] < 0.9)) continue;
          if (fanIn[j * W + at] < 4 && (!best || d < best.d)) best = { on: j * W + at, p, d, r: c.r[at] };
        }
        if (best) goals.push(best);
      }
      return goals.sort((x, y) => x.d - y.d);
    };
    // The way from point k of section s to a goal: a Hermite curve with a slow wander, which then goes round cell bodies, and leaves room
    // for the synapse we visit.
    const route = (i, s, k, goal, q) => {
      const lead = i === 0, p0 = s.P[k], tip = k === s.P.length - 1, to = sub(goal.p, p0), D = len(to);
      const n = Math.max(3, Math.round(D * 1.08 / (lead ? 3 : 5))), side = norm(add(mul(to, -1 / D), perp(to), q.range(-0.6, 0.6)));
      const end = add(goal.p, side, goal.r + (lead ? SPINE + CLEFT + BULB : 1.5));
      const dir = norm(sub(end, p0)), w1 = q.vec(), w2 = q.vec();
      const m0 = mul(norm(add(tangent(s, k), dir, tip ? 0 : 1.2)), tip ? D * 0.6 : D), m1 = mul(norm(add(dir, side, -0.7)), D * 0.7);
      const P = Array.from({ length: n + 1 }, (_, i) => {
        const x = i / n, x2 = x * x, x3 = x2 * x, bow = Math.sin(Math.PI * x) ** 2 * D * (lead ? 0.02 : 0.05);
        return [0, 1, 2].map(d => (2 * x3 - 3 * x2 + 1) * p0[d] + (x3 - 2 * x2 + x) * m0[d] + (3 * x2 - 2 * x3) * end[d] + (x3 - x2) * m1[d]
          + bow * (w1[d] * Math.sin(8.2 * x + w2[d]) + 0.5 * w2[d] * Math.sin(19.5 * x + w1[d])));
      });
      const bodies = cells.filter((o, j) => j !== i && j !== 1).map(o => [o.p, lead ? 34 : 16]);
      const wary = [...bodies, ...(lead ? [] : hero.path.slice(-30).map(p => [p, 30]))].filter(([m, r]) => dist(m, p0) < D + r);
      for (let pass = 0; pass < (i < 2 ? 160 : 6); pass++) {
        if (pass < 100) for (const [m, r] of wary) for (let i = 1; i < n; i++) {
          const x = sub(P[i], m), d = len(x); if (d < r) P[i] = add(m, x, 1 + 0.7 * (r / d - 1));
        }
        for (let i = 1, last = P[0]; i < n; i++) { const p = P[i]; P[i] = add(mul(p, 0.5), add(last, P[i + 1]), 0.25); last = p; }
      }
      return { P, side, end };
    };
    const wire = (i, c) => {                 // grows the axon of cell i, adds its compartments to c
      const m = morphs[cells[i].m], q = rng(seed + 7 * i + 1), lead = i === 0, degree = new Uint8Array(W);
      c.up.forEach((p, k) => { if (p >= 0) { degree[p]++; degree[k]++; } });
      const axon = [{ ...m.stub, P: m.stub.P.map(v => add(turn(cells[i].q, v), cells[i].p)), path: 0 }];
      for (const goal of targets(i, q)) {
        let best = null;
        for (const s of axon) for (let k = s === axon[0] ? s.P.length - 1 : 2; k < s.P.length; k++) {
          const cost = dist(s.P[k], goal.p) + 0.35 * (s.path + s.S[k]);
          if ((!best || cost < best.cost) && degree[compAt(s, k)] < 4) best = { cost, s, k };
        }
        const { s, k } = best, { P, side, end } = route(i, s, k, goal, q);
        const swell = P.map(() => q() < 0.2 ? q.range(0.5, 1.2) * (lead ? 0.4 : 1) : 0);              // varicosities, smaller on the one we follow
        const R = P.map((_, i) => AXON * (1 + swell[i] + 0.3 * ((swell[i - 1] || 0) + (swell[i + 1] || 0))));
        let bare = 0;        // how many nodes have a skin of their own: the last 5 µm of the axon we visit are made of glass
        if (lead) for (let j = P.length - 1; j > 0 && dist(P[j], end) < 12; j--) { R[j] = AXON; if (dist(P[j], end) < 5) bare++; }
        else {                                                                        // the others swell into a bouton
          const z = P.pop(), y = P.at(-1); R.pop();
          for (const [u, r] of [[0.4, 1.1], [0.64, 1.95], [0.85, 2.1], [0.97, 1.3], [1, 0.05]]) {
            P.push(add(y, sub(z, y), u)); R.push(AXON * r);
          }
        }
        const b = section(s, k, P, R, { axon: true, path: s.path + s.S[k], bare }), before = c.L.length;
        if (before + Math.round(b.S.at(-1) / pitch(CALIBRE * AXON)) > W) continue;
        divide(c, b); axon.push(b); const tip = c.L.length - 1; from[goal.on * 4 + fanIn[goal.on]++] = i * W + tip;
        degree[compAt(s, k)]++; for (let j = before; j <= tip; j++) degree[j] += j < tip ? 2 : 1;
        if (lead) {
          const path = [...axon[0].P, ...P.slice(1)], comps = axon.flatMap((s, j) => s.P.map((_, k) => compAt(s, k)).slice(j ? 1 : 0));
          let k = path.length - 1; for (let back = 0; k > 0 && back < 60; k--) back += dist(path[k], path[k - 1]);
          const drawn = { side, end, bulb: BULB, cleft: CLEFT, bend: BEND, skin: dist(P.at(-1 - bare), end) };
          hero = { path, comps, upstream: comps[k], tip, on: goal.on, spot: goal.p, r: goal.r, ...drawn };
        }
      }
      return axon;
    };

    /* ── the tables the solver reads: neighbours and axial coupling, per millisecond: 1 / (R C) for the cylinder between
          two compartment centres, at 200 Ω·cm and 1 µF/cm² ─────────────────────────────────────────────────────── */
    const link = new Uint32Array(total * 4), rate = new Float32Array(total * 4), spot = new Float32Array(total * 4);
    const couple = (i, c) => {
      const n = c.L.length, base = i * W, colour = new Uint8Array(n), count = new Uint8Array(n), a = c.r.map(x => x * CALIBRE);
      const area = a.map((x, k) => TAU * x * c.L[k] * (k < 3 ? 1.5 : 1));
      for (let k = 0; k < W; k++) link.fill(base + k, (base + k) * 4, (base + k) * 4 + 4);
      for (let k = 1; k < n; k++) {
        const p = c.up[k], R = 200e4 / TAU * (c.L[k] / a[k] ** 2 + c.L[p] / a[p] ** 2);
        const g = Math.min(1e11 / R, 40 * Math.min(area[k], area[p])); colour[k] = 1 - colour[p];     // the soma is one potential anyway
        for (const [x, y] of [[k, p], [p, k]]) {
          const at = (base + x) * 4 + count[x]++; if (count[x] > 4) throw new Error(`cell ${i}: too many neighbours`);
          link[at] = base + y; rate[at] = g / area[x];
        }
      }
      for (let k = 0; k < n; k++) {
        if (colour[k]) link[(base + k) * 4] += 0x80000000;
        spot.set([...c.pos[k], TAU * c.r[k] * c.L[k]], (base + k) * 4);
      }
    };

    /* ── what is drawn as swept tube: runs of nodes, each lying between two compartments, in chunks of up to 16 segments ── */
    const nodes = [], tags = [], chunks = [];
    const draw = (i, s, place) => {
      const end = s.P.length - 1 - (s.bare || 0), first = nodes.length / 4; let count = -1;
      for (let k = 0; ; k = Math.min(k + (s.axon ? 1 : 3), end)) {
        const [c0, c1, w] = between(s, s.S[k]), r = s.free && k === end ? 0.15 : s.R[k];
        nodes.push(...place(s.P[k]), r); tags.push(i * W + c0, i * W + c1, w, 0); count++;
        if (k === end) break;
      }
      for (let k = 0; k < count; k += 16) {
        const n = Math.min(16, count - k), before = k > 0, after = k + n < count;
        chunks.push(first + k, n | before << 8 | after << 9, i, s.axon ? 1 : 0);
      }
    };

    let used = 0;
    for (let i = 0; i < N; i++) {
      const cell = cells[i], m = morphs[cell.m], place = v => add(turn(cell.q, v), cell.p);
      const c = { L: m.c.L.slice(), r: m.c.r.slice(), up: m.c.up.slice(), pos: m.c.pos.map(place) }, axon = wire(i, c);
      couple(i, c); used += c.L.length;
      cell.at = [chunks.length];             // where in the list of chunks its dendrites start, then its axon, and where that ends
      m.secs.forEach(s => { if (!s.axon) draw(i, s, place); }); cell.at.push(chunks.length);
      axon.forEach(s => draw(i, s, v => v)); cell.at.push(chunks.length);
      if (i) continue;
      hero.approach = [];                    // the film comes in along the dendrite that points away from the second cell
      const back = norm(sub(cell.p, cells[1].p));
      const away = s => { const e = turn(cell.q, s.P.at(-1)); return dot(e, back) - 0.5 * Math.abs(e[1]); };
      let s = m.secs.reduce((a, b) => away(b) > away(a) ? b : a);
      for (let k = s.P.length - 1; s; k = s.at - 1, s = s.up) for (; k >= 0; k--) hero.approach.push(place(s.P[k]));
    }

    // From the second cell the film goes on to one of those that hear it: a near one, on the way back to the first.
    const fits = i => { const v = sub(cells[i].p, cells[1].p); return dot(norm(v), norm(sub(cells[0].p, cells[1].p))) - len(v) / 400; };
    const hears = []; from.forEach((c, k) => { if (Math.floor(c / W) === 1) hears.push({ on: k >> 2, cell: Math.floor((k >> 2) / W) }); });
    hero.next = hears.reduce((a, b) => fits(b.cell) > fits(a.cell) ? b : a);

    /* ── the terminal we visit, turned on a lathe: a ball on the end of the axon, which it covers for the last few micrometres ── */
    const terminal = () => {
      const { side, path, end, tip, skin } = hero, half = [side[2], 0, -side[0], 1 + side[1]], size = Math.hypot(...half);
      const q = half.map(x => x / size), C = path.slice(-10).reverse().map(v => turn([-q[0], -q[1], -q[2], q[3]], sub(v, end)));
      const S = [0]; hero.q = q; for (let i = 1; i < C.length; i++) S.push(S[i - 1] + dist(C[i], C[i - 1]));
      const centre = s => {                  // the same curve that the axon is drawn along, and straight on
        if (s < 0) return mul(norm(C[1]), s);
        let i = 0; while (i < S.length - 3 && S[i + 1] < s) i++;
        return catmull(i ? C[i - 1] : mul(C[1], -1), C[i], C[i + 1], C[i + 2], (s - S[i]) / (S[i + 1] - S[i]));
      };
      const width = s => {                   // half a ball in front, narrowing like a pear into the axon behind
        if (s < 0) return Math.sqrt(Math.max(BULB ** 2 - s * s, 0));
        const tube = AXON * (1 + 0.14 * Math.exp(-s / 4)), pear = BULB * (0.5 + 0.5 * Math.cos(Math.PI * Math.min(s / (1.75 * BULB), 1)));
        return Math.max(pear, tube) + Math.max(0.5 - Math.abs(pear - tube), 0) ** 2 / 2;
      };
      const dx = dist(...[tip - 1, tip].map(k => spot.subarray(k * 4, k * 4 + 3)));       // length of the last compartments of the axon
      const mesh = surface(1), SIDES = 72, RINGS = 120; let e1 = perp(sub(centre(1), centre(0)));
      for (let i = 0; i < RINGS; i++) {
        const s = i < 40 ? -BULB * Math.cos(Math.PI * i / 78) : (skin + 2.6) * ((i - 39) / 80) ** 1.4, lump = clamp(s + 1.4, 0, 1);
        const t = norm(sub(centre(s + 0.05), centre(s - 0.05))); e1 = norm(sub(e1, mul(t, dot(e1, t)))); const e2 = cross(e1, t);
        const at = [tip - 1, tip, clamp(1.5 - s / dx, 0, 1)];
        for (let j = 0; j < SIDES; j++) {
          const a = TAU * j / SIDES, d = spoke(e1, e2, a);
          const bumps = s => 1 + lump * clamp(2.4 - s, 0, 1) * (0.025 * Math.sin(2 * a + 1.9 * s) + 0.02 * Math.sin(3 * a - 2.3 * s + 1));
          const r = s => width(s) * bumps(s), slope = clamp((r(s + 0.02) - r(s - 0.02)) / 0.04, -9, 9);
          mesh.put(add(centre(s), d, r(s)), i ? norm(add(d, t, -slope)) : mul(t, -1), 0.95, r(s), at);
        }
      }
      mesh.quads(0, 0, RINGS, SIDES, 1, 1); return mesh.done();
    };
    /* Across the gap: a flare on the branch, a neck, and a head bent like a saddle. Along the branch it cups the terminal, everywhere at the
       same distance; across the branch it falls away. On top lies the dense plate that holds the receptors. Like every spine it belongs to
       its cell, and is measured from there. */
    const spine = () => {
      const { spot: foot, r: R, side, on } = hero, { p: home, q, m } = cells[1], inv = [-q[0], -q[1], -q[2], q[3]], { distance } = flesh(morphs[m]);
      const o = turn(inv, sub(foot, home)), y = turn(inv, side), next = k => spot.subarray((on + k) * 4, (on + k) * 4 + 3);
      const lane = turn(inv, norm(sub(next(1), next(-1)))), x = norm(add(lane, y, -dot(lane, y))), z = cross(x, y);
      const cup = BULB + CLEFT, saddle = (X, Z) => cup - Math.sqrt(cup * cup - X * X) - BEND * Z * Z, SIDES = 72, FINE = 5, mesh = surface(1);
      const shape = [                        // height above the branch, half the width, and how much of the saddle it follows
        [-0.09, 2.15, 0], [0, 1.7, 0], [0.1, 1.25, 0], [0.3, 0.84, 0], [0.62, 0.57, 0], [0.95, 0.52, 0.05], [1.2, 0.76, 0.2],
        [1.46, 1.12, 0.4], [1.8, 1.38, 0.6], [2.1, 1.44, 0.75], [2.3, 1.36, 0.85], [2.35, 1.22, 0.95], [2.31, 1.1, 1], [2.39, 1.04, 1],
        [SPINE, 0.95, 1], [SPINE, 0.65, 1], [SPINE, 0.35, 1], [SPINE, 0, 1]], last = shape.length - 1;
      const rings = Array.from({ length: last * FINE + 1 }, (_, i) => {
        const k = Math.min(Math.floor(i / FINE), last - 1);
        const [h, w, bent] = catmull(shape[Math.max(k - 1, 0)], shape[k], shape[k + 1], shape[Math.min(k + 2, last)], i / FINE - k);
        const wild = clamp(h / 0.6, 0, 1) * clamp((2.3 - h) / 0.6, 0, 1), low = clamp(1 - h / 0.9, 0, 1) ** 2;
        return { h, w, low, at: Array.from({ length: SIDES }, (_, j) => {
          const a = TAU * j / SIDES, v = w * (1 + wild * (0.05 * Math.sin(2 * a + 1.7 * h) + 0.035 * Math.sin(3 * a - 2.6 * h + 1)));
          const X = v * Math.cos(a), Z = v * Math.sin(a); let p = add(add(add(o, x, X), z, Z), y, R + h + bent * saddle(X, Z));
          for (let k = 0; k < 4 && low > 0; k++) p = add(p, y, (h - distance(...p)) * low);           // the foot lies on the skin of the branch
          return p;
        }) };
      });
      rings.forEach(({ h, w, low, at }, i) => at.forEach((p, j) => {
        const up = sub((rings[i + 1] || rings[i]).at[j], (rings[i - 1] || rings[i]).at[j]);
        const n = cross(up, sub(at[(j + 1) % SIDES], at[(j + SIDES - 1) % SIDES])), groove = h > 2.2 && Math.abs(w - 1.12) < 0.07;
        mesh.put(p, len(n) > 1e-9 ? norm(n) : y, groove ? -0.35 : -0.85 - 0.15 * low, 1.4 + (R - 1.4) * low, [on % W, on % W + 1, 0]);
      }));
      mesh.quads(0, 0, rings.length, SIDES, 1, 1);
      const seats = Array.from({ length: receptors }, (_, i) => {                     // a sunflower of places on the plate, and which way is up
        const a = i * 2.39996, d = 0.97 * Math.sqrt((i + 0.5) / receptors), X = d * Math.cos(a), Z = d * Math.sin(a);
        const up = add(add(y, x, -X / Math.sqrt(cup * cup - X * X)), z, 2 * BEND * Z), p = add(add(add(o, x, X), z, Z), y, R + SPINE + saddle(X, Z));
        return [...add(turn(q, p), home), ...turn(q, norm(up))];
      });
      return { ...mesh.done(), seats };
    };

    /* ── rehearsal: the two leading cells, step by step as the GPU will do it, so that the camera knows when the spike will be where ── */
    const rehearse = () => {
      const n = 2 * W, tick = every * dt, step = 2 * dt * 3 ** ((celsius - 6.3) / 10), arrive = new Float64Array(n).fill(-1);
      const state = Array.from({ length: n }, () => rest.slice()), open = new Float64Array(n);
      const calcium = new Float64Array(n), ready = new Float64Array(n).fill(1);
      const ratio = x => Math.abs(x) < 1e-6 ? 1 : x / (1 - Math.exp(-x));
      const relax = (x, a, b, t) => a / (a + b) + (x - a / (a + b)) * Math.exp(-(a + b) * t);      // opens at rate a, closes at rate b
      for (let pass = 0; arrive[W] < 0 && pass < 3000; pass++) {
        if (pass % every === 0) {
          for (let i = 0; i < n; i++) {
            const j = from[i * 4]; if (j < n) open[i] = relax(open[i], 1.1 * vesicles.dose * calcium[j] ** 4 * ready[j], 0.19, tick);
          }
          for (let i = 0; i < n; i++) {
            ready[i] = relax(ready[i], 1 / vesicles.refill, vesicles.spend * calcium[i] ** 4, tick);
            calcium[i] += (1 / (1 + Math.exp(-(state[i][0] - 2) / 5)) - calcium[i]) * (1 - Math.exp(-tick / 0.35));
          }
        }
        for (let i = 0; i < n; i++) if ((link[i * 4] >>> 31) === (pass & 1)) {
          const s = state[i], V = s[0];
          s[1] = relax(s[1], ratio(0.1 * (V + 40)), 4 * Math.exp(-(V + 65) / 18), step);
          s[2] = relax(s[2], 0.07 * Math.exp(-(V + 65) / 20), 1 / (1 + Math.exp(-0.1 * (V + 35))), step);
          s[3] = relax(s[3], 0.1 * ratio(0.1 * (V + 55)), 0.125 * Math.exp(-(V + 65) / 80), step);
          const gNa = na * s[1] ** 3 * s[2], gK = 36 * s[3] ** 4;
          let G = gNa + gK + 0.3 + weight * open[i], I = gNa * 50 - gK * 77 - 0.3 * 54.387;
          if (i === 0 && pass < shock.passes) I += shock.current;
          for (let k = 0; k < 4; k++) { const g = rate[i * 4 + k]; G += g; I += g * state[link[i * 4 + k] & 0x7fffffff][0]; }
          const x = dt * G; s[0] = I / G + (V - I / G) * Math.max((1 - x) / (1 + x), 0);
          if (arrive[i] < 0 && s[0] > -20) arrive[i] = pass * dt;
        }
      }
      return arrive;
    };

    const skins = [...morphs.map(skin), terminal(), spine()], arrive = rehearse();
    return {
      used, cells, skins, link, rate, from, spot, arrive, hero,
      nodes: new Float32Array(nodes), tags: new Float32Array(tags), chunks: new Uint32Array(chunks),
    };
  };
  const growing = E.work(grow, {             // it starts at once, while the shaders compile
    N, W, seed: 5, dt: DT, every: SYN_EVERY, rest: REST, ...FILM, shock: SHOCK, vesicles: VESICLES, receptors: RECEPTORS,
  });

  /* ── the membrane ────────────────────────────────────────────────────────────────────────────────────────────
     One texel per compartment: V (mV), m, h, n. A tree has no loops, so its compartments can be two-coloured like a
     chessboard: each pass moves one colour by two steps, using neighbours that sit exactly half-way in time. That makes
     the scheme second order, and it cannot blow up. */
  E.glsl.membrane = `
    #define ROW ${W}u
    // The top bit of a first neighbour is the colour.
    ivec2 cellAt(uint i){ i &= 0x7fffffffu; return ivec2(i % ROW, i / ROW); }
    float ratio(float x){ return abs(x) < 1e-3 ? 1.0 + 0.5*x : x/(1.0 - exp(-x)); }
    // Opening and closing rates of the m, h and n gates, per ms at 6.3 °C, as Hodgkin and Huxley fitted them.
    vec3 opening(float V){
      return vec3(ratio(0.1*(V + 40.0)), 0.07*exp(-(V + 65.0)/20.0), 0.1*ratio(0.1*(V + 55.0)));
    }
    vec3 closing(float V){
      return vec3(4.0*exp(-(V + 65.0)/18.0), 1.0/(1.0 + exp(-0.1*(V + 35.0))), 0.125*exp(-(V + 65.0)/80.0));
    }`;
  const step = E.shader('nerve.step', `
    #include <common>
    #include <membrane>
    uniform sampler2D uState, uInput, uRate; uniform usampler2D uLink;
    uniform float uDt, uPhi, uNa, uDrive; uniform int uPass;
    uniform vec4 uStim[4];                                       // compartment, µA/cm², first and last pass
    out vec4 o;
    float V(uint i){ return texelFetch(uState, cellAt(i), 0).x; }
    float injected(ivec2 p){
      // Input to a cell body from outside the forest.
      bool volley = p.x < 3 && hash1(uint(p.y)*7919u ^ pcg(uint(uPass)/32u)) < uDrive;
      float I = volley ? 1000.0 : 0.0, now = float(uPass);
      for (int i = 0; i < 4; i++)
        if (int(uStim[i].x) == p.x + p.y*int(ROW) && now >= uStim[i].z && now < uStim[i].w) I += uStim[i].y;
      return I;
    }
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy); o = texelFetch(uState, p, 0); uvec4 link = texelFetch(uLink, p, 0);
      if (int(link.x >> 31) != (uPass & 1)) return;
      vec3 a = opening(o.x), k = a + closing(o.x), rest = a/k;
      o.yzw = rest + (o.yzw - rest)*exp(-2.0*uDt*uPhi*k);        // gates: exact for a fixed V
      vec4 rate = texelFetch(uRate, p, 0);
      float gNa = uNa*o.y*o.y*o.y*o.z, gK = 36.0*o.w*o.w*o.w*o.w;   // mS/cm², on 1 µF/cm²
      float gSyn = texelFetch(uInput, p, 0).x;
      float G = gNa + gK + 0.3 + gSyn + dot(rate, vec4(1));
      float I = gNa*50.0 - gK*77.0 - 0.3*54.387 + injected(p);
      I += dot(rate, vec4(V(link.x), V(link.y), V(link.z), V(link.w)));
      float x = uDt*G, goal = I/G;
      o.x = goal + (o.x - goal)*max((1.0 - x)/(1.0 + x), 0.0);
    }`);
  /* Synapses. Calcium in a terminal follows the spike; transmitter release goes as its fourth power (Dodge & Rahamimoff 1967),
     which is where the synaptic delay comes from; receptors open and close at the AMPA rates of Destexhe et al. 1994.
     A terminal that has just fired has few vesicles left and needs time to refill (Tsodyks & Markram 1997), which is why a wave
     leaves quiet tissue behind it. Unlike the gates of the membrane, none of this gets faster with the temperature.
     Out: x conductance (mS/cm²), y calcium 0..1, z vesicles ready 0..1, w spikes so far (+½ while in one). */
  E.glsl.pool = `
    #include <common>
    uniform float uDt; uniform vec3 uVesicles;             // dose, spend, refill
    float relax(float x, float goal, float rate){ return goal + (x - goal)*exp(-rate*uDt); }
    float drained(float pool, float calcium){              // the vesicles ready after an update with this much calcium
      float refill = 1.0/uVesicles.z, turnover = uVesicles.y*sq(sq(calcium)) + refill; return relax(pool, refill/turnover, turnover);
    }`;
  const synapse = E.shader('nerve.synapse', `
    #include <membrane>
    #include <pool>
    uniform sampler2D uState, uInput; uniform usampler2D uFrom; uniform float uWeight;
    out vec4 o;
    float released(uint i){                                                                 // mM of transmitter
      if (i == 0xffffffffu) return 0.0;
      vec4 t = texelFetch(uInput, cellAt(i), 0); return uVesicles.x*sq(sq(t.y))*t.z;
    }
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy); o = texelFetch(uInput, p, 0); float V = texelFetch(uState, p, 0).x;
      uvec4 s = texelFetch(uFrom, p, 0);
      float binding = 1.1*min(released(s.x) + released(s.y) + released(s.z) + released(s.w), 1.5), both = binding + 0.19;
      o.x = relax(o.x, binding/both*uWeight, both);
      o.z = drained(o.z, o.y); o.y = relax(o.y, 1.0/(1.0 + exp(-(V - 2.0)/5.0)), 1.0/0.35);
      float inside = fract(o.w); o.w += inside < 0.25 ? (V > 0.0 ? 0.5 : 0.0) : (V < -45.0 ? 0.5 : 0.0);
    }`);
  /* The places at the synapse we visit where vesicles dock, one texel each. Together they are the pool z of its terminal: as much of the
     pool as is used up, so many of them stand open. As the pool refills, vesicles dock there again. In the table the pool is one update
     behind the calcium; here it catches up.
     Out: x ms since this place last opened, y ms since a vesicle docked there, z share of the pool used up, w how often it has opened. */
  const dock = E.shader('nerve.dock', `
    #include <membrane>
    #include <pool>
    uniform sampler2D uDocks, uInput; uniform uint uTip;
    out vec4 o;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy); o = texelFetch(uDocks, p, 0); o.xy = min(o.xy + uDt, 1e4); vec4 tip = texelFetch(uInput, cellAt(uTip), 0);
      float used = 1.0 - drained(tip.z, tip.y), share = (float(p.x) + 0.5)/${DOCKED}.0; bool docked = o.y <= o.x;
      if (docked && used > share){ o.x = uDt*(used - share)/max(used - o.z, 1e-6); o.w += 1.0; }
      if (!docked && used < share && o.x > 2.0) o.y = 0.0;                                  // it takes a while to clear the place
      o.z = used;
    }`);
  // A sheet of membrane with its wiring, and the synapse at compartment `tip` if there is one to visit. The film, explore mode and the
  // tests all step it through here.
  const makeSheet = (w, h, tables) => {
    const make = () => E.target({ w, h, fmt: 'rgba32f', filter: 'nearest' });
    const docks = [0, 1].map(() => E.target({ w: DOCKED, h: 1, fmt: 'rgba32f', filter: 'nearest' }));
    const t = { state: [make(), make(), make()], input: [make(), make()], docks, pass: 0, tip: -1, ...tables };       // all newest first
    t.reset = () => {
      t.pass = 0; for (const p of t.state) E.begin(p, { clear: REST }); for (const p of t.input) E.begin(p, { clear: [0, 0, 1, 0] });
      for (const p of docks) E.begin(p, { clear: [1e4, 1e4, 0, 0] });
    };
    // stim: up to four [compartment, µA/cm², first pass, last pass]; drive: the chance that a cell body is stimulated, for every 32 passes
    t.run = (n, opts) => {
      const { celsius, na, weight, drive = 0, stim = [], dt = DT } = { ...FILM, ...opts };
      const uStim = new Float32Array(16).fill(-1); stim.forEach((s, i) => uStim.set(s, i * 4));
      const wires = { uLink: t.link, uRate: t.rate, uFrom: t.from, uVesicles: [VESICLES.dose, VESICLES.spend, VESICLES.refill], uStim };
      const bath = { uPhi: 3 ** ((celsius - 6.3) / 10), uNa: na, uWeight: weight, uDrive: drive };                        // Q10 = 3
      const go = (program, list, uDt) => {   // overwrites the oldest of the list
        const now = { uState: t.state[0], uInput: t.input[0], uDocks: docks[0], uTip: t.tip, uPass: t.pass, uDt };
        E.pass(program, { ...wires, ...bath, ...now }, list.at(-1)); list.unshift(list.pop());
      };
      for (let i = 0; i < n; i++, t.pass++) {
        if (t.pass % SYN_EVERY === 0) { go(synapse, t.input, SYN_EVERY * dt); if (t.tip >= 0) go(dock, docks, SYN_EVERY * dt); }
        go(step, t.state, dt);
      }
    };
    t.free = () => [...t.state, ...t.input, ...docks].forEach(p => p.free());
    return t;
  };

  /* ── light and material ────────────────────────────────────────────────────────────────────────────────────── */
  // Alpha of every picture holds (1 + radius of the blur in pixels)^-3. Averaged over an edge, that gives very nearly the radius of
  // what is sharp.
  E.glsl.focus = `
    float focus(float coc){ float a = 1.0/(1.0 + abs(coc)); return a*a*a; }
    float coc(float a){ return pow(max(a, 1e-6), -1.0/3.0) - 1.0; }`;
  // Light is rolled off before the samples of a pixel are averaged, as it will be on the screen, and unrolled after. Otherwise one bright
  // sample wins the pixel, and every lit edge is a staircase.
  E.glsl.rolled = `
    float peak(vec3 c){ return max(c.r, max(c.g, c.b)); }
    vec3 rolled(vec3 c){ return c/(1.0 + peak(c)); }
    vec3 unrolled(vec3 c){ return c/max(1.0 - peak(c), 1e-3); }`;
  E.glsl.lens = `
    #include <common>
    #include <camera>
    #include <focus>
    uniform sampler3D uField; uniform vec4 uBox;           // the light of the pulses, and the cube it fills: centre and half-size
    uniform float uHaze, uFocus, uLens, uWidest;
    // Radius of the blur in pixels at depth z, negative in front of the focus; and the depth that has a given blur behind it.
    float blur(float z){ return clamp(uLens*(1.0/uFocus - 1.0/max(z, 0.01)), -uWidest, uWidest); }
    float depthOf(float coc){ return 1.0/max(1.0/uFocus - coc/uLens, 1e-5); }
    vec3 pulseLight(vec3 p){
      vec3 q = (p - uBox.xyz)/uBox.w*0.5 + 0.5, e = saturate(min(q, 1.0 - q)*10.0);
      return textureLod(uField, q, 0.0).rgb*e.x*e.y*e.z;
    }
    // Pulse light scattered towards us by the haze between t0 and t1 along a ray, in n steps.
    vec3 scattered(vec3 rd, float t0, float t1, float jitter, int n){
      vec3 s = vec3(0);
      for (int i = 0; i < n; i++){ float t = mix(t0, t1, (float(i) + jitter)/float(n)); s += pulseLight(uEye + rd*t)*exp(-uHaze*t); }
      return s*vec3(0.6, 0.85, 1.15)*max(t1 - t0, 0.0)/float(n)*uHaze;
    }`;
  E.glsl.tissue = `
    #include <lens>
    uniform sampler3D uRelief; uniform sampler2D uBack;
    uniform vec3 uKey, uWarm, uFibre;                      // towards the lamp behind, and a warm counter-light; along the dendrite we visit
    uniform vec2 uInv; uniform float uRim, uPixel, uClose;                    // 1/size of the picture; angle of one pixel; 1 near by, 0 far away
    const vec3 KEY = vec3(0.46, 0.56, 1.0), WARM = vec3(0.92, 0.15, 0.50);
    // One material for everything alive: dark, wet and translucent, lit from behind like frost. P world position, Q where to sample the
    // relief, glow light made inside, r radius, open how unoccluded, body the soma (w its radius, 0 for none), px radius in pixels.
    vec4 tissue(vec3 P, vec3 N, vec3 Q, vec3 glow, float r, float open, vec4 body, float px){
      vec3 V = uEye - P; float d = length(V); V /= d;
      float lod = log2(d*uPixel*64.0);                                                // mip level of the relief at one cycle per µm
      float deep = 0.0, deeper = 0.0, bundles = 1.0, thick = smoothstep(0.8, 3.6, r);
      if (px > 1.5){                                                                  // too thin to show any relief: most of a wide shot
        vec4 a = textureLod(uRelief, Q*0.047, lod - 4.4), b = textureLod(uRelief, Q*0.17, lod - 2.6);
        vec4 c = textureLod(uRelief, Q*0.61, lod - 0.7); vec3 g = a.xyz*0.22 + b.xyz*0.32 + c.xyz*0.24;
        if (uFocus < 24.0){                                                 // so close that a dendrite shows its bundles of microtubules
          vec3 near = P - V*r*0.35, far = P - V*r*0.9; g += textureLod(uRelief, Q*2.3, lod + 1.2).xyz*0.22;
          near -= uFibre*dot(near, uFibre)*0.96; far -= uFibre*dot(far, uFibre)*0.96;
          bundles = 0.07 + 0.95*smoothstep(-0.10, 0.45, textureLod(uRelief, near*0.55, lod - 0.9).w)
            + 0.35*smoothstep(-0.2, 0.4, textureLod(uRelief, far*0.40, lod - 1.3).w);
          bundles = mix(1.0, bundles, thick*(1.0 - smoothstep(12.0, 24.0, uFocus)));
        }
        N = normalize(N - 0.55*(g - N*dot(N, g))); open *= saturate(0.80 + 0.6*b.w + 0.35*c.w);
        float awake = smoothstep(0.007, 0.020, glow.b);                    // at rest there is too little light inside to show anything
        if (awake > 0.0){
          deep = awake*textureLod(uRelief, (Q - V*r*0.7)*0.12, lod - 3.1).w;
          deeper = awake*textureLod(uRelief, (Q - V*r*1.3)*0.21, lod - 2.3).w;
        }
      }
      // Light from outside. A twig a few pixels wide gets the average of its edge.
      float fine = smoothstep(1.2, 8.0, px), nv = saturate(dot(N, V)), edge = mix(0.16, pow(1.0 - nv, 2.4), fine), vox = uBox.w/32.0;
      float key = saturate((dot(N, uKey) + 0.30)/1.30), warm = saturate((dot(N, uWarm) + 0.30)/1.30);
      vec3 L = KEY*(0.40*key*sqrt(key) + uRim*edge*(0.30 + 0.95*key) + 0.022*(0.6 + 0.4*N.y)) + WARM*warm*warm*(0.03 + 0.34*edge);
      L += KEY*(exp(-r*nv*1.6)*saturate(0.45 + 0.55*dot(V, -uKey))*0.42 + pow(saturate(dot(N, normalize(V + uKey))), 40.0)*0.35);
      L += (pulseLight(P + N*vox*1.5)*0.6 + pulseLight(P + N*vox*4.0))*vec3(0.42, 0.46, 0.70)*(0.28 + 1.0*edge);
      // What stands well in front of the subject stays a silhouette, and a cold one: grey would look brown before the blue.
      L *= open*mix(vec3(0.16), vec3(1), smoothstep(vec3(0.12, 0.10, 0.08), vec3(0.60, 0.57, 0.54), vec3(d/uFocus)));
      // Light from inside is brighter the more cytoplasm we look through: across a branch, and from twig to trunk to cell body. A body shows
      // its nucleus as a soft shadow. From close by all of it is held below white, so that the relief survives in the light.
      float path = mix(0.6, nv, fine), grain = 0.9*deep + 0.7*deeper*thick, much = 0.62*(1.0 - exp(-r/1.1));
      if (body.w > 0.0){
        vec3 m = (P - body.xyz)/body.w; float off = dot(m, m) - sq(dot(m, V)) + 0.03*deep, inside = 1.0 - smoothstep(0.9, 1.6, length(m));
        path = mix(path, sqrt(saturate(1.0 - off)) - 1.15*sqrt(saturate(0.19 - off)), inside); grain *= 1.0 - 0.55*inside;
      }
      glow *= mix(0.3, 1.0, smoothstep(0.30, 1.0, d/uFocus))*mix(1.0, much, uClose);
      vec3 inner = glow*path*(0.85 + grain)*bundles;
      L += inner*mix(vec3(0.25, 0.62, 1.25), vec3(1), saturate(path*1.2)) + glow*edge*0.16*open;
      vec3 back = textureLod(uBack, gl_FragCoord.xy*uInv, 0.0).rgb;
      return vec4(mix(back, L, exp(-uHaze*d)), focus(blur(dot(P - uEye, uCamZ))));
    }`;
  // Volumes are drawn eight slices at a time.
  const EIGHT = Array.from({ length: 8 }, (_, i) => `layout(location=${i}) out vec4 o${i};`).join(' ');
  const slices = f => Array.from({ length: 8 }, (_, i) => `o${i} = ${f(i)};`).join(' ');
  // Periodic gradient noise with its derivative: the relief of every surface and the clouds in the haze.
  const reliefBake = E.shader('nerve.relief', `
    #include <common>
    in vec2 uv; uniform float uFirst; ${EIGHT}
    vec3 corner(ivec3 p, int n){ return hash3((p % n + n) % n + ivec3(n*17, n*31, n*7))*2.0 - 1.0; }
    vec4 noise(vec3 x, int n){
      ivec3 i = ivec3(floor(x)); vec3 w = fract(x), u = w*w*w*(w*(w*6.0 - 15.0) + 10.0), du = 30.0*w*w*(w*(w - 2.0) + 1.0);
      vec4 s = vec4(0);
      for (int k = 0; k < 8; k++){
        ivec3 c = ivec3(k & 1, (k >> 1) & 1, k >> 2); vec3 f = vec3(c), g = corner(i + c, n), t = mix(1.0 - u, u, f), dt = mix(-du, du, f);
        float v = dot(g, w - f); s += vec4(g*t.x*t.y*t.z + v*dt*t.yzx*t.zxy, v*t.x*t.y*t.z);
      }
      return s;
    }
    vec4 at(float k){
      vec3 p = vec3(uv, (uFirst + k + 0.5)/64.0);
      return noise(p*6.0, 6) + noise(p*13.0, 13)*vec4(vec3(0.62), 0.55) + noise(p*29.0, 29)*vec4(vec3(0.38), 0.25);
    }
    void main(){ ${slices(i => `at(${i}.0)`)} }`);
  // What a membrane looks like: nearly dark at rest, a blue hum below threshold, white-hot where the sodium channels are open, which is the
  // front of a spike, cyan while the voltage is up, magenta while the potassium gates are still open, a warm spot where transmitter lands.
  // Alpha remembers recent spikes the way calcium indicators do.
  // Each colour of the chessboard is known at every other pass, and synapses less often still. Shown between their last two values, they
  // change smoothly in slow motion, whatever the frame rate.
  const glowPass = E.shader('nerve.glow', `
    #include <common>
    uniform sampler2D uState, uStateBefore, uInput, uInputBefore, uPast; uniform usampler2D uLink;
    uniform int uPass; uniform float uPart, uMs, uTrace; out vec4 o;                        // uPart: how much of the next pass has gone by
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy); int last = uPass - 1; bool moved = int(texelFetch(uLink, p, 0).x >> 31) == (last & 1);
      vec4 s = mix(texelFetch(uStateBefore, p, 0), texelFetch(uState, p, 0), 0.5*uPart + (moved ? 0.0 : 0.5));
      float tick = (float(last % ${SYN_EVERY}) + uPart)/${SYN_EVERY}.0;
      float excited = mix(texelFetch(uInputBefore, p, 0).x, texelFetch(uInput, p, 0).x, tick);
      float up = smoothstep(-58.0, 25.0, s.x), core = sq(sq(up)), hum = saturate((s.x + 64.7)/12.0);
      float rush = smoothstep(0.15, 0.27, s.y*s.y*s.y*s.z);                                // the share of sodium channels that are open
      float spent = saturate((s.w - 0.36)*3.0)*(1.0 - up);
      float past = min(texelFetch(uPast, p, 0).a*exp(-uMs/6.0) + core*uMs*0.55, 1.0);
      vec3 c = vec3(0.0010, 0.0012, 0.006) + vec3(0.6, 2.5, 4.6)*core + vec3(2.1, 3.7, 3.4)*rush;
      c += vec3(0.05, 0.12, 0.5)*up*up + vec3(0.08, 0.15, 0.70)*hum*hum;
      c += mix(vec3(0.10, 0.05, 0.38), vec3(0.62, 0.024, 0.200), smoothstep(0.34, 0.44, s.w))*spent;
      c += vec3(0.030, 0.026, 0.13)*past*uTrace*(1.0 - 0.8*spent) + vec3(1.0, 0.30, 0.055)*sq(min(excited/300.0, 1.0))*(1.0 - 0.8*core);
      o = vec4(c, past);
    }`);
  // The medium: almost black, with one broad glow behind the subject, like a lamp behind frosted glass.
  const backdrop = E.shader('nerve.backdrop', `
    #include <common>
    #include <camera>
    in vec2 uv; out vec4 o; uniform sampler3D uRelief; uniform vec3 uDawn, uWarm; uniform float uSky;
    void main(){
      vec3 rd = cameraRay(uv), q = uEye*2e-4;
      float k = saturate(dot(rd, uDawn)), k4 = sq(sq(k)), k16 = sq(sq(k4)), up = saturate(rd.y*0.5 + 0.5);
      float cloud = 1.0 + 0.55*textureLod(uRelief, rd*0.12 + q, 0.0).w + 0.35*textureLod(uRelief, rd*0.29 - q, 0.0).w;
      vec3 c = vec3(0.0016, 0.0013, 0.0058) + vec3(0.002, 0.002, 0.010)*up*up + vec3(0.020, 0.023, 0.084)*(0.35*k4 + 0.95*k16);
      o = vec4((c*cloud + vec3(0.0035, 0.0006, 0.0014)*sq(saturate(dot(rd, uWarm))))*uSky, 1);
    }`);
  const paint = E.shader('nerve.paint', `
    #include <focus>
    #include <rolled>
    in vec2 uv; out vec4 o; uniform sampler2D uBack; uniform float uFar;
    void main(){ o = vec4(rolled(textureLod(uBack, uv, 0.0).rgb), focus(uFar)); }`);

  /* ── geometry ──────────────────────────────────────────────────────────────────────────────────────────────── */
  // The lens clears its way: what is close to it thins out, and nearer than uClear there is nothing. x: distance over focal distance.
  E.glsl.clearing = `
    uniform float uClear;
    float slim(float x){ return smoothstep(uClear, max(min(uClear*3.0, 0.95), uClear*1.25), x); }
    float present(float x){ return smoothstep(uClear, uClear*1.25, x); }`;
  E.glsl.girth = `
    #include <clearing>
    uniform vec3 uEye; uniform float uPixel, uFocus; out float vFaint;
    // A fibre thinner than about a pixel is drawn wider, and fainter by the same factor. One that is alight gets twice the width of a dark
    // one, which would hide too much behind it.
    float widen(float px, vec3 glow){
      vFaint = min(1.0, px/mix(0.55, 1.1, smoothstep(0.2, 1.0, glow.b))); return 1.0/max(vFaint, 1e-3);
    }`;
  const CELL_VS = `
    #include <membrane>
    #include <girth>
    layout(location=0) in vec3 aPos; layout(location=1) in vec4 aNrm; layout(location=2) in vec4 aDat;
    uniform sampler2D uGlow, uCells, uSpot; uniform mat4 uVP; uniform float uBare;    // uBare: from how far a cell has no spines
    uniform int uList[64];
    out vec3 vP, vN, vQ, vGlow, vR; flat out vec4 vBody;
    vec3 turn(vec4 q, vec3 v){ return v + 2.0*cross(q.xyz, cross(q.xyz, v) + q.w*v); }
    vec3 along(sampler2D t, int id){                       // a value on the branch that this vertex belongs to
      int row = id % ${N};                                 // the glass terminal is listed after the last cell, but belongs to the first
      return mix(texelFetch(t, ivec2(aDat.x, row), 0).xyz, texelFetch(t, ivec2(aDat.y, row), 0).xyz, aDat.z/65535.0);
    }
    void main(){
      int id = uList[gl_InstanceID]; vec4 at = texelFetch(uCells, ivec2(0, id), 0), q = texelFetch(uCells, ivec2(1, id), 0);
      vN = turn(q, aNrm.xyz); vP = turn(q, aPos) + at.xyz; vQ = aPos + float(id)*7.3;
      float r = aDat.w/1000.0, d = distance(vP, uEye), s = slim(d/uFocus), left = s, px = r*s/(d*uPixel);
      if (aNrm.w < 0.0) left *= 1.0 - smoothstep(0.7, 1.0, distance(at.xyz, uEye)/uBare);       // spines also draw back when far away
      if (left < 1.0) vP = mix(along(uSpot, id), vP, left);                                     // all of it shrinks onto its axis
      vGlow = along(uGlow, id); vP += vN*r*s*(widen(px, vGlow) - 1.0); vR = vec3(r, abs(aNrm.w), px); vBody = at; gl_Position = uVP*vec4(vP, 1);
    }`;
  // The forest is drawn in two parts, and between the two depths in uSplit the near one dissolves over the other. It also needs to know how much
  // of a pixel it covers, so its blur radius goes to a second texture, and both are multiplied by the coverage. Multisampling evaluates
  // varyings just outside a sliver of a triangle, where they can be anything, hence the clamps.
  const TISSUE_FS = near => `
    #include <tissue>
    #include <clearing>
    in vec3 vP, vN, vQ, vGlow, vR; in float vFaint; flat in vec4 vBody; layout(location=0) out vec4 o;
    ${near ? 'layout(location=1) out vec4 oBlur; uniform vec2 uSplit;' : '#include <rolled>'}
    void main(){
      o = tissue(vP, normalize(vN + 1e-5), vQ, max(vGlow, 0.0), clamp(vR.x, 0.02, 40.0), saturate(vR.y), vBody, max(vR.z, 0.0));
      if (vFaint < 1.0) o.rgb = mix(textureLod(uBack, gl_FragCoord.xy*uInv, 0.0).rgb, o.rgb, clamp(vFaint, 0.0, 1.0));
      ${near ? `vec3 v = vP - uEye; float d = length(v), cover = 1.0 - smoothstep(uSplit.x, uSplit.y, dot(v, uCamZ));
      if (vBody.w >= 0.0) cover *= present(d/uFocus);
      oBlur = vec4(coc(o.a)*cover); o = vec4(o.rgb + scattered(v/d, 0.0, d, 0.5, 5), 1)*cover;` : 'o.rgb = rolled(o.rgb);'}
    }`;
  const both = (name, vs) => [false, true].map(near => E.program(name + (near ? '.near' : ''), vs, TISSUE_FS(near)));
  const cellProg = both('nerve.cell', CELL_VS);
  // Branches without a skin of their own: axons, and the dendrites of distant cells. A strip of tube swept along a Catmull–Rom curve
  // through up to 17 nodes. The relief is stretched along the fibre.
  const tubeProg = both('nerve.tube', `
    #include <membrane>
    #include <girth>
    layout(location=0) in vec2 aAt; layout(location=1) in uvec4 aChunk;
    uniform sampler2D uGlow, uNode, uTag; uniform mat4 uVP; uniform float uTurn;
    out vec3 vP, vN, vQ, vGlow, vR; flat out vec4 vBody;
    vec4 node(int i){ return texelFetch(uNode, ivec2(i & 1023, i >> 10), 0); }
    vec3 glow(int i){
      vec4 t = texelFetch(uTag, ivec2(i & 1023, i >> 10), 0);
      return mix(texelFetch(uGlow, cellAt(uint(t.x)), 0).rgb, texelFetch(uGlow, cellAt(uint(t.y)), 0).rgb, t.z);
    }
    void main(){
      int first = int(aChunk.x), n = int(aChunk.y & 255u); bvec2 more = bvec2(aChunk.y & 256u, aChunk.y & 512u);      // before, after
      float x = min(aAt.x, float(n)); int k = first + min(int(x), n - 1); float u = x - float(k - first);
      vec4 a = node(max(k - 1, first - int(more.x))), b = node(k), c = node(k + 1), d = node(min(k + 2, first + n + int(more.y)));
      vec4 e = 2.0*a - 5.0*b + 4.0*c - d, f = 3.0*(b - c) + d - a, p = b + 0.5*u*(c - a + u*(e + u*f));
      vec3 t = normalize((c - a + 2.0*u*e + 3.0*u*u*f).xyz + 1e-5);
      vec3 e1 = cross(normalize(uEye - p.xyz), t); e1 = length(e1) < 1e-3 ? normalize(cross(t, vec3(0.3, 0.7, 0.2))) : normalize(e1);
      bool ours = aChunk.z == 0u && aChunk.w > 0u;                   // the axon that the film follows never makes way for the lens
      float ang = aAt.y*uTurn, far = distance(p.xyz, uEye), s = ours ? 1.0 : slim(far/uFocus), r = max(p.w, 0.02)*s + 1e-4, px = r/(far*uPixel);
      vN = e1*cos(ang) + cross(t, e1)*sin(ang); vGlow = mix(glow(k), glow(k + 1), u);
      vP = p.xyz + vN*r*widen(px, vGlow)*sign(s); vQ = vN*r*2.2 + p.xyz*0.14;
      vR = vec3(r, aChunk.w > 0u ? mix(0.3, 0.9, smoothstep(1.5, 6.0, px)) : 0.9, px); vBody = vec4(0, 0, 0, ours ? -1 : 0);
      gl_Position = uVP*vec4(vP, 1);
    }`);

  /* ── the light of the pulses ───────────────────────────────────────────────────────────────────────────────────
     Every compartment is splatted into a grid of voxels, then each voxel sums coarser and coarser copies of the grid around it:
     a 1/r² law for tens of thousands of lamps. */
  const VOX = 64, splat = E.program('nerve.splat', `
    #include <membrane>
    uniform sampler2D uGlow, uSpot; uniform vec4 uBox; uniform float uPower;               // uPower: extra light from the middle of the box
    flat out vec3 vC; flat out vec2 vAt;
    void main(){                                                                      // one point in each of the two nearest slices
      ivec2 p = cellAt(uint(gl_VertexID >> 1)); vec4 s = texelFetch(uSpot, p, 0);
      float vox = uBox.w/32.0; vec3 v = (s.xyz - uBox.xyz)/vox + 32.0; float z = floor(v.z - 0.5) + float(gl_VertexID & 1);
      gl_PointSize = 2.0; gl_Position = vec4(-2, -2, 0, 1); vC = vec3(0); vAt = vec2(0);
      if (s.w <= 0.0 || any(lessThan(v, vec3(1.5))) || any(greaterThan(v, vec3(62.5)))) return;
      vC = texelFetch(uGlow, p, 0).rgb; vC *= smoothstep(0.3, 1.5, max(vC.r, vC.b))*s.w*(1.0 - abs(v.z - 0.5 - z))/(vox*vox*vox);
      vC *= 1.0 + uPower*exp(-dot(v - 32.0, v - 32.0)*0.006);
      vAt = v.xy + vec2(mod(z, 8.0), floor(z/8.0))*64.0; gl_Position = vec4((floor(vAt - 0.5) + 1.0)/256.0 - 1.0, 0, 1);
    }`, `
    flat in vec3 vC; flat in vec2 vAt; out vec4 o;
    void main(){ vec2 w = max(1.0 - abs(gl_FragCoord.xy - vAt), 0.0); o = vec4(vC*w.x*w.y, 1); }`);
  const stack = E.shader('nerve.stack', `
    uniform sampler2D uAtlas; uniform int uFirst; ${EIGHT}
    vec4 at(int k){
      int z = uFirst + k; return vec4(texelFetch(uAtlas, ivec2(gl_FragCoord.xy) + ivec2(z & 7, z >> 3)*64, 0).rgb, 1);
    }
    void main(){ ${slices(i => `at(${i})`)} }`);
  const gather = E.shader('nerve.gather', `
    uniform sampler3D uEmit; uniform float uFirst, uVoxel; in vec2 uv; ${EIGHT}
    vec4 at(float k){
      vec3 p = vec3(uv, (uFirst + k + 0.5)/64.0), s = vec3(0); float h = uVoxel;
      for (int l = 0; l < 6; l++){                                                    // light travels about 110 µm in tissue
        s += textureLod(uEmit, p, float(l)).rgb*h*(l == 0 ? 0.5 : 1.0)*exp(-h/110.0); h *= 2.0;
      }
      s *= 0.16; return vec4(s*s.b/(s.b + 0.06), 1);
    }
    void main(){ ${slices(i => `at(${i}.0)`)} }`);
  // The haze up to the first surface.
  const air = E.shader('nerve.air', `
    #include <lens>
    #include <blue>
    in vec2 uv; out vec4 o; uniform sampler2D uSharp;
    void main(){
      vec3 rd = cameraRay(uv), lo = (uBox.xyz - uBox.w - uEye)/rd, hi = (uBox.xyz + uBox.w - uEye)/rd, a = min(lo, hi), b = max(lo, hi);
      float alpha = textureLod(uSharp, uv, 0.0).a, surface = depthOf(coc(alpha))/dot(rd, uCamZ);
      float t0 = max(max(a.x, max(a.y, a.z)), 0.0), t1 = min(min(b.x, min(b.y, b.z)), surface);
      o = vec4(t1 > t0 ? scattered(rd, t0, t1, blue(gl_FragCoord.xy), 20) : vec3(0), alpha);
    }`);

  /* ── depth of field ───────────────────────────────────────────────────────────────────────────────────────────
     What lies in front of the focus is drawn and blurred apart (the veil) and laid over the rest, so that nothing is missing behind it.
     The rest is halved, keeping the blur radius with it, and every pixel gathers from a disc as wide as its own blur. */
  E.glsl.mist = `
    #include <focus>
    uniform sampler2D uAir;                                // small, so spread it over pixels of similar depth only
    vec3 mist(vec2 uv, float k){
      ivec2 size = textureSize(uAir, 0); vec2 q = uv*vec2(size) - 0.5, f = fract(q); ivec2 p = ivec2(floor(q)); vec4 s = vec4(0);
      for (int i = 0; i < 4; i++){
        ivec2 o = ivec2(i & 1, i >> 1); vec4 c = texelFetch(uAir, clamp(p + o, ivec2(0), size - 1), 0); vec2 w = mix(1.0 - f, f, vec2(o));
        s += vec4(c.rgb, 1)*(w.x*w.y + 0.01)/(0.15 + abs(coc(c.a) - k));
      }
      return s.rgb/s.w;
    }`;
  const halve = E.shader('nerve.halve', `
    #include <mist>
    #include <rolled>
    in vec2 uv; out vec4 o; uniform sampler2D uSrc; uniform float uMist;                    // uMist: 1 for the first halving, 0 for the next
    void main(){                                                                      // the average of four, the sharpest counting most
      ivec2 p = ivec2(gl_FragCoord.xy)*2; vec4 a = texelFetch(uSrc, p, 0), b = texelFetch(uSrc, p + ivec2(1, 0), 0);
      vec4 c = texelFetch(uSrc, p + ivec2(0, 1), 0), d = texelFetch(uSrc, p + 1, 0), k = vec4(coc(a.a), coc(b.a), coc(c.a), coc(d.a));
      float m = min(min(k.x, k.y), min(k.z, k.w)); vec4 w = 1.0/(1.0 + k - m);
      if (uMist > 0.0){ a.rgb = unrolled(a.rgb); b.rgb = unrolled(b.rgb); c.rgb = unrolled(c.rgb); d.rgb = unrolled(d.rgb); }
      o = vec4((a.rgb*w.x + b.rgb*w.y + c.rgb*w.z + d.rgb*w.w)/dot(w, vec4(1)) + mist(uv, m)*uMist, focus(m));
    }`);
  // Taps wind out along a golden-angle spiral, denser towards the middle, and each stands for its share of the disc. The sixteen pixels of
  // a block take turns in radius and angle, so that a mean over the block afterwards is worth sixteen times as many (Keller & Heidrich 2001).
  const TAPS = [12, 18, 24, 36];             // by quality tier
  const bokeh = E.shader('nerve.bokeh', `
    #include <common>
    #include <focus>
    #include <golden>
    in vec2 uv; layout(location=0) out vec4 o; layout(location=1) out vec4 oFront;
    uniform sampler2D uSrc, uCoarse; uniform float uMax, uTaps;
    void main(){
      vec4 c0 = textureLod(uSrc, uv, 0.0), rest = vec4(c0.rgb, 1)*0.3, front = vec4(0); float own = min(coc(c0.a)*0.5, uMax);
      ivec2 g = ivec2(gl_FragCoord.xy) & 3; g.x ^= g.y; float turn = (float((g.x & 1)*8 + (g.y & 1)*4 + (g.x & 2) + (g.y >> 1)) + 0.5)/16.0;
      vec2 d = vec2(cos(turn*TAU), sin(turn*TAU)), px = 1.0/vec2(textureSize(uSrc, 0));
      if (own > 0.4) for (float i = turn; i < uTaps; i++){
        float r = own*i/uTaps, share = 2.0*own*r/uTaps;
        vec2 q = uv + d*r*px; vec4 c = textureLod(uSrc, q, 0.0); float k = coc(c.a)*0.5; d = GOLDEN*d;
        if (k > 2.0){                                                                 // a blurred neighbour does not need its detail
          vec4 e = textureLod(uCoarse, q, 0.0); c.rgb = mix(c.rgb, e.rgb, clamp(2.0 - abs(coc(e.a)*0.5 - k), 0.0, 1.0));
        }
        // What is nearer than this pixel spreads over a smaller disc of its own, and is that much denser there.
        k = min(k, own); vec4 w = vec4(c.rgb, 1)*smoothstep(r - 1.0, r + 1.0, k)*share; float nearer = 1.0 - smoothstep(0.5, 0.8, k/own);
        rest += w*(1.0 - nearer); front += w*nearer*smoothstep(0.7, 2.0, k)*own*own/(k*k + 0.01);
      }
      o = vec4(rest.rgb/rest.a, c0.a); oFront = front/max(front.a, own*own + 0.01);
    }`);
  // The mean over a block, of neighbours about as blurred as this pixel. Nine taps between the pixels count each of the sixteen turns
  // exactly once. Then what is nearer goes on top.
  const calm = E.shader('nerve.calm', `
    #include <focus>
    in vec2 uv; out vec4 o; uniform sampler2D uSrc, uFront;
    void main(){
      vec4 m = textureLod(uSrc, uv, 0.0), rest = vec4(m.rgb, 1), front = textureLod(uFront, uv, 0.0); float own = coc(m.a), n = 1.0;
      if (own > 1.0) for (int i = 0; i < 9; i++) if (i != 4){
        vec2 g = vec2(i % 3, i/3) - 1.0, q = uv + g*4.0/3.0/vec2(textureSize(uSrc, 0)), t = 1.0 + 0.5*abs(g);
        vec4 c = textureLod(uSrc, q, 0.0);
        float w = t.x*t.y*smoothstep(1.0, 6.0, own)*clamp((coc(c.a) + 0.6)/(own + 0.6)*3.0 - 1.0, 0.0, 1.0);
        rest += vec4(c.rgb, 1)*w; front += textureLod(uFront, q, 0.0)*w; n += w;
      }
      front /= n; o = vec4(rest.rgb/rest.a*(1.0 - front.a) + front.rgb, m.a);
    }`);
  // The veil. How far it reaches is found per block of 16 × 16 pixels first; most blocks have nothing in front. The farther out a tap
  // lies, the more of the picture it stands for, and the smaller the copy it is read from.
  const reach = E.shader('nerve.reach', `
    out vec4 o; uniform sampler2D uSrc, uBlur;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy)*2 - 5, top = textureSize(uSrc, 3) - 1; float k = 0.0;
      for (int i = 0; i < 144; i++){
        ivec2 q = clamp(p + ivec2(i % 12, i/12), ivec2(0), top); k = max(k, texelFetch(uBlur, q, 3).r/max(texelFetch(uSrc, q, 3).a, 1e-3));
      }
      o = vec4(k*0.5);
    }`);
  const veil = E.shader('nerve.veil', `
    #include <golden>
    in vec2 uv; out vec4 o; uniform sampler2D uSrc, uBlur, uReach; uniform float uTaps;
    void main(){
      vec2 d = vec2(1, 0), px = 1.0/vec2(textureSize(uSrc, 0)); vec4 s = vec4(0); float R = textureLod(uReach, uv, 0.0).r;
      if (R > 0.1) for (float i = 0.5; i < uTaps; i++){
        float r = R*i/uTaps, share = 2.0*R*r/uTaps, size = max(sqrt(3.14*share), 1.0), lod = log2(size);
        vec2 q = uv + d*r*px; vec4 c = textureLod(uSrc, q, lod); float k = textureLod(uBlur, q, lod).r/max(c.a, 1e-3)*0.5;
        s += c*smoothstep(-0.5, 0.5, (k - r)/size)*share/max(k*k, share); d = GOLDEN*d;
      }
      s *= 1.15; o = s/max(s.a, 1.0);                      // a little too much, so that nothing bright shines through a full cover
    }`);
  // What is near the lens is smeared along the way it moved while the shutter was open. Its depth, and so its way, follows from its blur.
  const smear = E.shader('nerve.smear', `
    #include <lens>
    in vec2 uv; out vec4 o; uniform sampler2D uVeil, uSrc, uBlur; uniform mat4 uBefore;
    uniform float uShutter;                                // how much of the time between two frames it is open
    void main(){
      float a = 0.0, k = 0.0; o = vec4(0);
      for (float lod = 3.0; lod < 7.0 && a < 0.02; lod++){ a = textureLod(uSrc, uv, lod).a; k = textureLod(uBlur, uv, lod).r/max(a, 1e-3); }
      vec3 rd = cameraRay(uv); vec4 was = uBefore*vec4(uEye + rd*depthOf(-k)/dot(rd, uCamZ), 1);
      vec2 way = a < 1e-4 ? vec2(0) : clamp(uShutter*(uv - (was.xy/max(was.w, 1e-3)*0.5 + 0.5)), -0.1, 0.1);
      for (float i = -3.5; i < 4.0; i++) o += textureLod(uVeil, uv + way*i/8.0, 0.0)/8.0;
    }`);
  const develop = E.shader('nerve.develop', `
    #include <mist>
    #include <rolled>
    in vec2 uv; out vec4 o; uniform sampler2D uSharp, uBase, uVeil; uniform float uGain;
    void main(){
      ivec2 p = ivec2(gl_FragCoord.xy), top = textureSize(uSharp, 0) - 1, size = textureSize(uBase, 0);
      vec4 a = texelFetch(uSharp, p, 0), b = vec4(0), v = textureLod(uVeil, uv, 0.0); float k = coc(a.a), own = k;
      for (int i = 0; i < 4; i++){                                                    // the sharpest of this pixel and its four neighbours
        ivec2 g = i < 2 ? ivec2(i*2 - 1, 0) : ivec2(0, i*2 - 5); own = min(own, coc(texelFetch(uSharp, clamp(p + g, ivec2(0), top), 0).a));
      }
      vec2 q = uv*vec2(size) - 0.5, f = fract(q);
      for (int i = 0; i < 4; i++){                         // enlarge the blurred picture without letting anything sharper leak in
        ivec2 g = ivec2(i & 1, i >> 1); vec2 u = mix(1.0 - f, f, vec2(g));
        vec4 c = texelFetch(uBase, clamp(ivec2(floor(q)) + g, ivec2(0), size - 1), 0);
        b += vec4(c.rgb, 1)*(u.x*u.y + 0.02)*max(1.0 - max(k - coc(c.a), 0.0)/(0.25*k + 1.0), 0.01);
      }
      vec3 c = mix(unrolled(a.rgb) + mist(uv, k), b.rgb/b.a, smoothstep(0.7, 2.0, own)); o = vec4((c*(1.0 - v.a) + v.rgb)*uGain, 1);
    }`);

  /* ── a synapse from close by ───────────────────────────────────────────────────────────────────────────────────
     The branch with its spine and receptors belongs to the forest. The terminal is made of glass, so that the vesicles inside can be
     seen, and goes on top of the finished picture: what shows through it is then as blurred as it should be. */
  // What the solver has done here, shown like the membrane between its last two values.
  E.glsl.visited = `
    #include <membrane>
    uniform sampler2D uDocks, uInput, uInputBefore, uPores; uniform uint uOn; uniform float uTick; uniform vec3 uAxis;
    const float SIDEWAYS = 0.35, ACROSS = 2.5;             // diffusion of transmitter, µm²/ms
    // ms since the place opened, and since a vesicle docked there
    vec2 ages(int k){ return texelFetch(uDocks, ivec2(k, 0), 0).xy - ${(SYN_EVERY * DT).toFixed(3)}*(1.0 - uTick); }
    float current(){ ivec2 p = cellAt(uOn); return mix(texelFetch(uInputBefore, p, 0).x, texelFetch(uInput, p, 0).x, uTick); }    // mS/cm²
    float lit(){ return 1.0 - exp(-current()/3.0); }       // receptors shine with the current they let in, up to a point`;
  // A small round body: tint what it reflects, inner what it gives off.
  E.glsl.body = `
    #include <tissue>
    vec3 body(vec3 P, vec3 N, vec3 tint, vec3 inner){
      vec3 V = normalize(uEye - P); float nv = saturate(dot(N, V)), edge = pow(1.0 - nv, 2.0), vox = uBox.w/32.0;
      vec3 L = tint*(0.10 + 0.8*saturate((dot(N, uKey) + 0.4)/1.4) + 1.6*edge) + KEY*0.4*pow(saturate(dot(N, normalize(V + uKey))), 30.0);
      vec3 pulses = pulseLight(P + N*vox)*0.6 + pulseLight(P + N*vox*3.0);                  // blue, but it keeps its own colour in them
      L += (dot(pulses, vec3(0.5, 0.4, 0.25))*2.0*tint + pulses*0.10*(tint + 0.08))*(0.5 + edge); return L + inner*(0.5 + 0.8*nv);
    }`;
  // Receptors, half sunk into the plate, with a pore in the middle. One opens when transmitter has reached it and the current calls for it.
  const receptor = E.program('nerve.receptor', `
    #include <common>
    #include <visited>
    layout(location=0) in vec3 aPos; layout(location=1) in vec4 aSeat; layout(location=2) in vec3 aUp;     // place and radius; which way is up
    uniform mat4 uVP; out vec3 vP, vN; flat out float vOpen; out float vPore;
    void main(){
      float found = 0.0, h = hash1(uint(gl_InstanceID) + 500u)*0.85 + 0.07;
      for (int k = 0; k < ${DOCKED}; k++){
        float t = ages(k).x; vec3 d = aSeat.xyz - texelFetch(uPores, ivec2(k, 0), 0).xyz; d -= uAxis*dot(d, uAxis);
        if (t > 0.0 && t < 5.0) found += exp(-dot(d, d)/(4.0*SIDEWAYS*t + 0.01));
      }
      vOpen = smoothstep(h - 0.07, h + 0.07, lit()*saturate(1.3*found)); vPore = smoothstep(0.80, 0.96, aPos.y);
      vec3 e1 = normalize(cross(aUp, abs(aUp.x) < 0.7 ? vec3(1, 0, 0) : vec3(0, 0, 1))), e2 = cross(e1, aUp);
      vec3 v = aPos*(1.0 - 0.35*vPore); vP = aSeat.xyz + (e1*v.x + aUp*v.y*1.5 + e2*v.z)*aSeat.w;
      vN = e1*aPos.x + aUp*aPos.y*0.7 + e2*aPos.z; gl_Position = uVP*vec4(vP, 1);
    }`, `
    #include <body>
    #include <rolled>
    in vec3 vP, vN; flat in float vOpen; in float vPore; out vec4 o;
    void main(){
      vec3 L = body(vP, normalize(vN), vec3(0.10, 0.20, 0.34)*(1.0 - 0.7*vPore), vec3(0.004, 0.012, 0.03) + vec3(0.5, 1.7, 2.0)*vOpen*(0.7 + vPore));
      o = vec4(rolled(L), focus(blur(dot(vP - uEye, uCamZ))));
    }`);
  // Vesicles and one mitochondrion: ellipsoids traced on a square each, whose edges are as soft as they are out of focus. Farthest first.
  const vesicles = E.program('nerve.vesicles', `
    #include <lens>
    #include <visited>
    uniform sampler2D uBodies, uOrder; uniform mat4 uVP; uniform float uTime, uPixel;
    out vec3 vP; flat out vec4 vBall, vLong; flat out vec3 vTint, vLit; flat out vec2 vEdge;                  // softness in pixels, presence
    void main(){
      int i = int(texelFetch(uOrder, ivec2(gl_VertexID/6, 0), 0).x), corner = int[6](0, 1, 2, 2, 1, 3)[gl_VertexID % 6];
      vBall = texelFetch(uBodies, ivec2(i, 0), 0); vLong = texelFetch(uBodies, ivec2(i, 1), 0);
      vTint = vec3(0.32, 0.105, 0.06); vLit = vec3(0.08, 0.020, 0.006); float there = 1.0;
      if (i < ${DOCKED}){                                                             // touches the membrane, opens, flattens into it
        vec2 since = ages(i); float x = smoothstep(0.0, 0.22, since.x), y = smoothstep(0.0, 1.5, since.y);
        if (since.y > since.x){
          vLong = vec4(uAxis, (1.0 - 0.8*x)/(1.0 + 0.5*x)); vBall.xyz -= uAxis*vBall.w*1.1*x; vBall.w *= (1.0 + 0.5*x)*(1.0 - 0.35*x*x);
          vLit += vec3(2.6, 0.95, 0.30)*x*exp(-max(since.x, 0.0)*5.0); there = 1.0 - smoothstep(0.5, 1.1, since.x);
        } else { vBall.xyz += uAxis*0.4*(1.0 - y); there = y; }                       // until another one takes the place
      } else if (i < ${DOCKED + LOOSE}){ vec3 h = hash3(uint(i)); vBall.xyz += 0.05*sin(uTime*(0.7 + h*1.6) + h.zxy*40.0); }
      else { vTint = vec3(0.30, 0.10, 0.22); vLit = vec3(0.02, 0.004, 0.012); }
      float z = dot(vBall.xyz - uEye, uCamZ); vEdge = vec2(max(abs(blur(z)), 0.75), there);
      vec2 q = (vec2(corner & 1, corner >> 1)*2.0 - 1.0)*(vBall.w*max(vLong.w, 1.0) + (vEdge.x + 1.0)*z*uPixel)*1.3;
      vP = vBall.xyz + normalize(uCamX)*q.x + normalize(uCamY)*q.y; gl_Position = z > 0.1 && there > 0.0 ? uVP*vec4(vP, 1) : vec4(-2, -2, 0, 1);
    }`, `
    #include <body>
    in vec3 vP; flat in vec4 vBall, vLong; flat in vec3 vTint, vLit; flat in vec2 vEdge; out vec4 o;
    vec3 along(vec3 v, float k){ return v + vLong.xyz*dot(v, vLong.xyz)*(k - 1.0); }
    void main(){                                           // squashed along its axis the body is a ball
      vec3 m = along(uEye - vBall.xyz, 1.0/vLong.w), d = normalize(along(vP - uEye, 1.0/vLong.w)), c = m - d*dot(m, d);
      float miss = length(c), r = vBall.w, px = length(vec2(dFdx(miss), dFdy(miss)));
      float seen = smoothstep(-vEdge.x, vEdge.x, (r - miss)/max(px, 1e-6))*vEdge.y; if (seen <= 0.0) discard;
      c *= min(1.0, 0.96*r/max(miss, 1e-6)); vec3 q = c - d*sqrt(r*r - dot(c, c));    // no thinner than that at the rim, which would glitter
      o = vec4(body(vBall.xyz + along(q, vLong.w), normalize(along(q, 1.0/vLong.w)), vTint, vLit), 1)*seen;
    }`);
  // The terminal itself. The light inside lies behind the vesicles, so it is drawn with the far wall. Farther back the terminal turns opaque
  // like the rest of the axon, and gives way to it where the axon has a skin of its own.
  E.glsl.pane = `
    float opacity(float nv){ return 0.12 + 0.8*pow(1.0 - nv, 2.5); }`;
  const glass = E.program('nerve.glass', CELL_VS, `
    #include <tissue>
    #include <pane>
    in vec3 vP, vN, vQ, vGlow, vR; flat in vec4 vBody; out vec4 o;
    uniform vec4 uEnd; uniform float uSkin; uniform bool uBehind;    // centre and radius; how far from there the axon's own skin begins; which wall
    void main(){
      vec3 M = normalize(vN + 1e-5), V = uEye - vP; float d = length(V), away = distance(vP, uEnd.xyz), solid = smoothstep(1.0, 1.8, away/uEnd.w);
      V /= d; if (uBehind){ o = vec4(vGlow*0.05*saturate(-dot(M, V))*(1.0 - solid), 0); return; }
      float lod = log2(d*uPixel*64.0*max(abs(blur(dot(vP - uEye, uCamZ))), 1.0));
      vec3 g = textureLod(uRelief, vQ*0.9, lod - 0.15).xyz*0.30 + textureLod(uRelief, vQ*2.7, lod + 1.4).xyz*0.22;
      vec3 N = normalize(M - 0.5*(g - M*dot(M, g))); float nv = saturate(dot(N, V)), edge = pow(1.0 - nv, 2.6), vox = uBox.w/32.0;
      float key = saturate((dot(N, uKey) + 0.3)/1.3), warm = saturate(dot(N, uWarm));
      vec3 L = KEY*(edge*(0.35 + 1.1*key) + 0.05*key + 0.6*pow(saturate(dot(N, normalize(V + uKey))), 60.0)) + WARM*warm*edge*0.7;
      L += (pulseLight(vP + N*vox)*0.5 + pulseLight(vP + N*vox*3.0)*0.5)*(0.02 + 0.7*edge) + vGlow*(0.004 + 0.40*edge);
      if (solid > 0.0) L = mix(L, tissue(vP, M, vN*1.44 + vP*0.14, max(vGlow, 0.0), 0.7, 0.9, vec4(0), 99.0).rgb, solid);
      o = vec4(L, max(opacity(saturate(dot(M, V))), solid))*(1.0 - smoothstep(uSkin + 0.2, uSkin + 2.4, away));
    }`);
  // Laid over the picture, under the veil of what is in front.
  const lay = E.shader('nerve.lay', `
    in vec2 uv; out vec4 o; uniform sampler2D uSrc, uVeil; uniform float uGain, uNear;
    void main(){
      vec4 a = texelFetch(uSrc, ivec2(gl_FragCoord.xy), 0)*uNear, v = textureLod(uVeil, uv, 0.0);
      o = vec4((a.rgb*(1.0 - v.a) + v.rgb*a.a)*uGain, a.a);
    }`);
  // The light of every opening vesicle, and that of the receptors.
  const sparks = E.shader('nerve.sparks', `
    #include <visited>
    out vec4 o;
    void main(){
      int k = int(gl_FragCoord.x); if (k == ${DOCKED}){ o = vec4(vec3(0.9, 3.0, 3.6)*lit(), 1); return; }
      float t = max(ages(k).x, 0.0); o = vec4(vec3(9.0, 3.06, 0.9)*exp(-t*2.2)*(1.0 - exp(-t*20.0)), 1);
    }`);
  // Transmitter. Each molecule follows its own Brownian path, evaluated in closed form from the Karhunen–Loève series of the Wiener process,
  // and is turned back by the two membranes. The gap is stretched more than the rest, so across it they go faster. All of it is slowed.
  const PER_VESICLE = 130, molecules = E.program('nerve.molecules', `
    #include <lens>
    #include <visited>
    #include <pane>
    uniform mat4 uVP; uniform float uPixel; uniform vec4 uEnd; uniform vec3 uFibre; uniform vec2 uGap;     // its width, the bend of the spine
    out vec3 vLight; flat out vec2 vSize;
    vec3 normal3(uint n){
      vec4 h = hash4(n); vec2 r = sqrt(-2.0*log(1.0 - h.xz*0.9999)); return vec3(r.x*cos(TAU*h.y), r.x*sin(TAU*h.y), r.y*cos(TAU*h.w));
    }
    void main(){
      uint i = uint(gl_VertexID); int k = int(i % ${DOCKED}u); float LIFE = 2.0, age = ages(k).x - 0.05*hash1(i ^ 991u), u = age/LIFE;
      gl_Position = vec4(-2, -2, 0, 1); gl_PointSize = 1.0; vLight = vec3(0); vSize = vec2(1); if (u <= 0.0 || u >= 1.0) return;
      vec3 w = normal3(i*8u)*u;
      for (int n = 1; n < 7; n++) w += normal3(i*8u + uint(n))*sin(PI*float(n)*u)*1.41421/(PI*float(n));
      w *= sqrt(2.0*LIFE); float fall = dot(w, uAxis);
      vec3 q = texelFetch(uPores, ivec2(k, 0), 0).xyz - uEnd.xyz + (w - uAxis*fall)*sqrt(SIDEWAYS); q -= uAxis*dot(q, uAxis);
      float R = uEnd.w, cup = R + uGap.x, x = dot(q, uFibre), xx = min(x*x, 2.0), zz = dot(q, q) - x*x;             // along the branch, across
      float top = -sqrt(max(R*R - dot(q, q), 0.5)), room = top + sqrt(cup*cup - xx) + uGap.y*min(zz, 2.0) + 4.0*smoothstep(1.2, 2.2, length(q));
      vec3 p = uEnd.xyz + q + uAxis*(top - room + abs(mod(abs(fall)*sqrt(ACROSS), 2.0*room) - room));
      float z = dot(p - uEye, uCamZ), r = 0.016/(z*uPixel), wide = clamp(length(vec2(r, 0.7*blur(z))), 0.8, 14.0);
      vec3 d = p - uEye, m = uEye - uEnd.xyz; float far = length(d), b = dot(m, d)/far, h = b*b - dot(m, m) + R*R*0.97;      // through the glass?
      float clear = h > 0.0 && -b - sqrt(h) < far ? 1.0 - opacity(min(sqrt(h)/R, 1.0)) : 1.0;
      vLight = vec3(1.8, 0.63, 0.18)*smoothstep(0.0, 0.04, age)*exp(-0.6*age)*(1.0 - smoothstep(0.7, 1.0, u))*min(r*r/(wide*wide), 1.0)*clear;
      vSize = vec2(3.0*wide + 1.0, wide); gl_PointSize = 2.0*vSize.x; gl_Position = z > 0.1 ? uVP*vec4(p, 1) : vec4(-2, -2, 0, 1);
    }`, `
    in vec3 vLight; flat in vec2 vSize; out vec4 o;
    void main(){ vec2 q = (gl_PointCoord - 0.5)*2.0*vSize.x/vSize.y; o = vec4(vLight*1.6*max(exp(-dot(q, q)*0.7) - 0.002, 0.0), 0); }`);

  /* ── light through tissue, and dust ───────────────────────────────────────────────────────────────────────────
     A twig a micrometre thick hardly stops light, so every firing compartment also shines through the twigs in front of it. The line to
     its parent is drawn as its own blurred image: across it a bell as wide as the blur, along it the same bell summed from end to end,
     so that the lines of a tree add up without seams. Trunks and cell bodies do stop the light. */
  const shine = E.program('nerve.shine', `
    #include <lens>
    #include <clearing>
    #include <membrane>
    uniform sampler2D uGlow, uSpot, uSharp; uniform usampler2D uLink;
    uniform mat4 uVP; uniform vec2 uInv; uniform float uPixel, uGain;
    out vec2 vAt; flat out vec3 vSpan;                     // pixels along and across; length in pixels and the depth of both ends
    flat out vec4 vFrom, vTo;                              // light and spread at both ends
    vec3 glow(uint i){ return texelFetch(uGlow, cellAt(i), 0).rgb; }
    vec4 spot(uint i){ return texelFetch(uSpot, cellAt(i), 0); }
    vec2 seen(vec3 p){ vec4 c = uVP*vec4(p, 1); return (c.xy/c.w*0.5 + 0.5)/uInv; }
    float open(vec2 at, float z){                          // how much of the surroundings is no nearer? Twigs hide little, trunks a lot
      if (uFocus > 250.0) return 1.0;                      // from far away everything is a twig
      float free = 0.0;
      for (float k = 0.0; k < 8.0; k++){
        vec2 uv = (at + (3.0 + 1.3*k)*vec2(cos(2.4*k), sin(2.4*k)))*uInv;
        free += smoothstep(0.85, 0.97, depthOf(coc(textureLod(uSharp, uv, 0.0).a))/z);
      }
      return mix(smoothstep(0.0, 4.0, free), 1.0, smoothstep(60.0, 250.0, uFocus));
    }
    vec4 lamp(uint i, float z){
      vec4 s = spot(i); float len = max(distance(s.xyz, spot(texelFetch(uLink, cellAt(i), 0).x).xyz), 0.1);
      float r = s.w/(TAU*len)/(z*uPixel)*slim(z/uFocus);
      float wide = 2.0*length(vec3(r, blur(z), 1.0)); if (i % ROW < 3u) return vec4(0, 0, 0, wide);
      float clear = (1.0 - smoothstep(2.0, 6.0, r))*open(seen(s.xyz), z)*exp(-uHaze*z);
      return vec4(glow(i)*vec3(0.4, 0.75, 1.2)*r/wide*clear*uGain, wide);
    }
    void main(){
      uint a = uint(gl_VertexID >> 2); uvec4 link = texelFetch(uLink, cellAt(a), 0); int corner = gl_VertexID & 3;
      vec3 A = spot(a).xyz, B = spot(link.x).xyz; vec2 z = vec2(dot(A - uEye, uCamZ), dot(B - uEye, uCamZ));
      vAt = vec2(0); vSpan = vec3(1); vFrom = vTo = vec4(1); gl_Position = vec4(-2, -2, 0, 1);
      if (a % ROW < 3u || max(glow(a).g, glow(link.x).g) < 0.3 || min(z.x, z.y) < uFocus*0.2) return;
      vFrom = lamp(a, z.x); vTo = lamp(link.x, z.y); if (link.y == a) A += 0.5*(A - B);          // the last one of a branch reaches its tip
      vec2 p = seen(A), d = seen(B) - p; float far = max(vFrom.w, vTo.w); vSpan = vec3(max(length(d), 1e-3), z); d /= vSpan.x;
      vAt = vec2((corner & 1) == 0 ? -0.75*far : vSpan.x + 0.75*far, corner < 2 ? -far : far);
      gl_Position = vec4((p + d*vAt.x + vec2(-d.y, d.x)*vAt.y)*uInv*2.0 - 1.0, 0, 1);
    }`, `
    #include <camera>
    in vec2 vAt; flat in vec3 vSpan; flat in vec4 vFrom, vTo; out vec4 o;
    uniform sampler2D uVeil; uniform vec2 uInv; uniform int uTested;
    uniform vec4 uBodies[16];                              // the nearest cell bodies, centre and radius, and how many to test
    void main(){
      float x = clamp(vAt.x/vSpan.x, 0.0, 1.0); vec4 lamp = mix(vFrom, vTo, x); vec2 ends = vec2(vAt.x, vAt.x - vSpan.x)/(0.75*lamp.w);
      float across = max(1.0 - vAt.y*vAt.y/(lamp.w*lamp.w), 0.0), along = smoothstep(-1.0, 1.0, ends.x) - smoothstep(-1.0, 1.0, ends.y);
      vec2 uv = gl_FragCoord.xy*uInv; vec3 rd = cameraRay(uv);
      float a = across*across*across*along*(1.0 - textureLod(uVeil, uv, 0.0).a), far = mix(vSpan.y, vSpan.z, x)/dot(rd, uCamZ);
      for (int k = 0; k < uTested; k++){
        vec3 m = uBodies[k].xyz - uEye; float t = dot(m, rd); if (t < far) a *= smoothstep(0.9, 1.1, length(m - rd*t)/uBodies[k].w);
      }
      o = vec4(lamp.rgb*a, 0);
    }`);
  // A speck of light becomes a disc as wide as its blur, and fainter as it widens. Anything nearer hides it.
  E.glsl.speck = `
    #include <lens>
    uniform sampler2D uSharp, uBack; uniform mat4 uVP; uniform float uPixel; out vec3 vLight; flat out float vWide;
    void speck(vec3 p, float r, vec3 light){
      float z = dot(p - uEye, uCamZ), k = blur(z), size = r/(max(z, 0.01)*uPixel); vWide = clamp(length(vec2(size, k)), 0.9, 30.0);
      vec4 c = uVP*vec4(p, 1); vLight = light*min(size*size/(vWide*vWide), 1.0); gl_PointSize = 2.0*vWide + 2.0;
      gl_Position = z < uFocus*0.04 || coc(textureLod(uSharp, c.xy/c.w*0.5 + 0.5, 0.0).a) < k - 1.5 ? vec4(-2, -2, 0, 1) : c;
    }`;
  const SPECK_FS = `
    in vec3 vLight; flat in float vWide; out vec4 o;
    void main(){
      float d = length(gl_PointCoord - 0.5)*2.0*(vWide + 1.0)/vWide;
      o = vec4(vLight*(1.0 - smoothstep(1.0 - 1.6/(vWide + 0.6), 1.0, d)), 0);
    }`;
  const dust = E.program('nerve.dust', `
    #include <speck>
    uniform float uTime, uSky;
    void main(){                                           // two sets, each filling a cube that doubles with the scale of the shot
      uint i = uint(gl_VertexID); vec3 h = hash3(i), g = hash3(i + 77777u);
      float scale = log2(uFocus) + float(i & 1u), size = exp2(floor(scale))*2.4, f = fract(scale);
      vec3 p = uEye + (fract(h + 0.02*sin(uTime*(0.2 + 0.3*g) + g.yzx*6.3) - uEye/size) - 0.5)*size;
      vec3 light = textureLod(uBack, vec2(0.5, 0.62), 0.0).rgb*uSky + pulseLight(p)*0.9;
      speck(p, uFocus*0.0011*(0.5 + g.x), light*(4.0 + 22.0*g.y*g.y*g.y)*(1.0 - f)*f*4.0);
    }`, SPECK_FS);

  /* ── the film: one clock for the biology, one camera ───────────────────────────────────────────────────────── */
  const START = 9;                           // ms of quiet before the first cell is stimulated
  // When two more cells fire, in ms, by quality tier: the one the film goes to after the second, and the first once more, when the wave has
  // come back to it. Both follow from the wiring, and a check compares them with what the network does.
  const NEXT = [20.3, 20.8, 20.3, 20.7][E.q], HOME = [39, 34.4, 35.3, 40][E.q];
  const soften = (P, n) => {
    for (let k = 0; k < n; k++) P = P.map((p, i) => i && i < P.length - 1 ? V.mad(V.mul(V.add(P[i - 1], P[i + 1]), 0.25), p, 0.5) : p);
    return P;
  };
  const arcs = P => { const S = [0]; for (let i = 1; i < P.length; i++) S.push(S[i - 1] + V.dist(P[i], P[i - 1])); return S; };
  const blend = (a, b, k) => V.add(V.mul(a, 1 - k), V.mul(b, k));
  // A view: what it looks at, from which side, from how far. Going from one to another turns at an even pace and never cuts through
  // the subject.
  const view = (eye, target) => { const d = V.dist(eye, target); return { target, d, side: V.mul(V.sub(eye, target), 1 / d) }; };
  const glideTo = (p, q, k) => {
    const w = Math.max(Math.acos(clamp(V.dot(p.side, q.side), -1, 1)), 1e-4), s = Math.sin(w);
    const side = V.add(V.mul(p.side, Math.sin((1 - k) * w) / s), V.mul(q.side, Math.sin(k * w) / s));
    return { target: blend(p.target, q.target, k), d: p.d ** (1 - k) * q.d ** k, side };
  };
  const direct = f => {
    const { path: P, comps, tip, on, approach, side, end } = f.hero, S = arcs(P), up = [0, 1, 0], [{ p: A }, { p: B }] = f.cells;
    const at = c => START + f.arrive[c];     // when the spike reaches a compartment
    // Seconds of film → milliseconds of biology. A cell body lights up in the 0.25 ms after the spike has reached it: the first on the beat at 4,
    // the second at 11, and at 10 the dendrite across the gap. Then the wave takes twenty milliseconds to cross the forest, and comes home:
    // at HOME the first cell fires once more, and the film leaves along its axon.
    const clock = through([
      [-2, 0], [3.8, START], [4, at(0) + 0.2], [4.5, at(0) + 0.75], [5, at(0) + 1.6], [5.4, at(0) + 2.05], [8.6, at(tip) - 0.32],
      [8.95, at(tip)], [9.85, at(on) - 0.05], [10, at(on) + 0.15], [10.93, at(W) + 0.03], [11.07, at(W) + 0.26], [11.6, at(W) + 0.75],
      [12, at(W) + 1.6], [12.2, at(W) + 2.3], [12.5, NEXT + 0.1], [12.9, NEXT + 0.8], [14, at(W) + 7.6], [16, at(W) + 11.4], [18, at(W) + 14.6],
      [19.5, at(W) + 16.4], [22.2, HOME + 0.1], [22.7, HOME + 0.75], [24, HOME + 2.2], [26, HOME + 4.4]]);
    // Where the front of the spike is along the axon.
    const seen = comps.map((c, i) => [at(c), S[i]]).filter((x, i, a) => !i || x[0] > a[i - 1][0] + 1e-6);
    const front = ms => {
      let i = 1; while (i < seen.length - 1 && seen[i][0] < ms) i++;
      const [a, x] = seen[i - 1], [b, y] = seen[i]; return clamp(lerp(x, y, (ms - a) / Math.max(b - a, 1e-3)), 0, S.at(-1));
    };

    // Along the dendrite to the first cell.
    const fly = soften(approach, 20), FS = arcs(fly), glide = path(fly.map((p, i) => [FS[i], p])), L = FS.at(-1);
    const along = through([[-2, 6], [1, 36], [3.6, L - 50], [4.6, L - 44]]), right = V.norm(V.cross(V.sub(glide(L), glide(0)), up));
    const arrival = t => {
      const x = along(t), eye = V.add(V.mad(glide(x), up, 15), V.mul(right, 8));
      return view(eye, blend(glide(Math.min(x + 45, L)), V.mad(A, up, -3), smooth(-2, 3, t)));
    };
    // From then on: what it looks at, from which side (compass and height, in degrees), and from how far.
    const near = soften(P, 12), track = path(near.filter((_, i) => i % 3 === 0).map((p, i) => [S[i * 3], p])), above = (p, y) => V.mad(p, up, y);
    const gap = V.mad(end, side, -2.2), way = k => blend(B, A, k), turn = 57.29578;
    const h = V.norm(V.cross(side, up)), axis = V.dot(h, V.sub(P.at(-1), P.at(-12))) > 0 ? h : V.mul(h, -1);
    const beside = V.norm(V.add(V.mul(axis, -0.93), [0, 0.37, 0])), [az, el] = [Math.atan2(beside[2], beside[0]) * turn, Math.asin(beside[1]) * turn];
    const { cell, on: heard } = f.hero.next, C = f.cells[cell].p, join = Array.from(f.spot.subarray(heard * 4, heard * 4 + 3));
    const shots = [
      [3.7, above(A, -4), 114, 30, 58], [4.0, above(A, -5), 113.4, 30, 68],                    // close to the first cell, then straight back while it fires
      [4.45, above(A, -8), 112, 29, 112], [4.65, above(A, -8), 111, 29, 100],
      [5.05, blend(A, track(66), 0.3), 107, 26, 74], [5.4, blend(A, track(120), 0.75), 101, 25, 100], [5.8, track(200), 95, 24, 122],      // the spike leaves it
      [6.3, track(312), 89, 20, 106], [7.2, track(435), 82, 17, 96], [8.2, track(562), 73, 19, 76], [8.75, track(654), 67, 21, 30],
      [9.15, gap, az, el, 9.05], [9.7, gap, az, el, 7], [10.25, gap, az, el, 7.1],             // the synapse
      [10.45, gap, az + 1, el, 10.5], [10.66, above(gap, -3), 70, 23, 25],                     // back, until the second cell is in the picture
      [10.86, above(B, 22), 80, 26, 57], [11.08, above(B, 10), 90, 28, 93], [11.6, above(B, 2), 101, 30, 132],
      [12, blend(B, join, 0.75), 109, 30, 128], [12.2, blend(join, C, 0.2), 112, 30, 132],     // where the spike gets into the next cell
      [12.6, C, 117, 31, 160], [13.3, C, 125, 32, 255],
      [14, way(0.02), 132, 34, 380], [16, way(0.06), 145, 38, 680], [18, way(0.12), 149, 38, 900],             // the wave comes towards us
      [19.5, way(0.14), 150, 37, 980], [20.4, way(0.18), 150, 36, 950]];
    const [target, azimuth, height, depth] = [1, 2, 3, 4].map(k => through(shots.map(row => [row[0], k < 4 ? row[k] : Math.log(row[k])])));
    const main = t => {
      const a = azimuth(t) / turn, e = height(t) / turn;
      return { target: target(t), side: [Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)], d: Math.exp(depth(t)) };
    };
    // Home: down through the forest and along the first axon, behind its second spike. How far along it, how far to the right, how high.
    const ahead = V.norm(V.sub(track(260), track(0))), aside = V.norm(V.cross(ahead, up)), marks = Array.from({ length: 80 }, (_, i) => 12 * i - 540);
    const even = soften(marks.map(s => V.mad(track(Math.max(s, 0)), ahead, Math.min(s, 0))), 12), rail = path(even.map((p, i) => [marks[i], p]));
    const ride = through([
      [20.4, [-520, 30, 330]], [21.4, [-310, 27, 170]], [22.2, [-154, 24, 62]], [22.5, [-83, 22, 57]], [22.8, [-30, 19, 54]],
      [23.1, [21, 16, 50]], [23.4, [66, 13, 45]], [24, [154, 10, 37]], [24.4, [213, 10, 34]]]);
    const home = (t, ms) => {
      const [s, r, u] = ride(t), eye = V.add(V.mad(rail(s), aside, r), V.mul(up, u)), to = track(Math.max(front(ms - HOME + at(0)) - 4, 12));
      return view(eye, above(to, 0.0146 * V.dist(to, eye)));         // which puts the front a little below the middle
    };

    // exposure, haze, glow behind the subject, lamps, extra light from the pulses, how far the lens clears its way, bloom,
    // how strongly membrane glows on after a spike, and how wide the lens is open
    const KEYS = ['gain', 'haze', 'sky', 'rim', 'power', 'clear', 'bloom', 'trace', 'stop'], mood = through([
      [-2.0, [0.70, 1.5, 0.6, 1.0,  0, 0.03, 0.08,  1, 1.60]],
      [ 0.0, [1.00, 1.2, 0.8, 1.0,  0, 0.03, 0.08,  1, 1.60]],
      [ 1.6, [1.90, 0.7, 1.0, 1.0,  0, 0.03, 0.05,  1, 1.05]],
      [ 3.0, [2.05, 0.6, 1.0, 1.0,  0, 0.10, 0.04,  1, 1.00]],
      [ 3.6, [1.60, 0.8, 1.0, 1.0,  0, 0.25, 0.06,  1, 0.80]],
      [ 4.0, [0.66, 1.2, 1.0, 1.0,  0, 0.30, 0.12,  1, 0.60]],
      [ 4.6, [0.66, 1.2, 1.0, 1.0,  0, 0.30, 0.12,  1, 0.60]],
      [ 5.0, [1.15, 0.8, 0.9, 1.1,  4, 0.30, 0.12,  1, 0.45]],
      [ 5.5, [1.25, 0.9, 0.9, 1.1,  3, 0.30, 0.12,  1, 0.45]],
      [ 6.0, [1.35, 1.0, 1.0, 1.1,  3, 0.35, 0.12,  1, 0.60]],
      [ 7.4, [1.15, 1.1, 1.0, 1.1,  3, 0.50, 0.12,  1, 0.60]],
      [ 7.9, [1.05, 1.1, 1.0, 1.1,  3, 0.62, 0.12,  1, 0.60]],
      [ 8.4, [0.68, 1.1, 1.1, 1.4,  3, 0.62, 0.12,  1, 0.60]],
      [ 8.7, [0.55, 1.1, 1.2, 1.5,  3, 0.28, 0.12,  1, 0.58]],
      [ 9.0, [0.54, 1.1, 1.2, 1.5,  2, 0.05, 0.12,  1, 0.55]],
      [ 9.3, [0.70, 1.1, 1.0, 1.1,  1, 0.04, 0.12,  1, 0.51]],
      [10.0, [0.70, 1.2, 1.0, 1.0,  0, 0.03, 0.10,  1, 0.45]],
      [10.5, [0.70, 1.2, 1.0, 1.0,  0, 0.20, 0.12,  1, 0.55]],
      [11.0, [0.66, 1.2, 1.0, 1.0,  0, 0.35, 0.12,  1, 0.60]],
      [11.7, [0.85, 1.2, 1.0, 1.1,  1, 0.35, 0.12,  4, 0.60]],
      [12.2, [1.15, 1.3, 1.0, 1.1,  2, 0.40, 0.12,  8, 0.55]],
      [12.6, [1.00, 1.3, 0.9, 1.1,  0, 0.40, 0.12, 10, 0.55]],
      [14.0, [1.15, 1.4, 0.9, 1.2,  0, 0.45, 0.14, 30, 0.45]],
      [16.0, [1.35, 1.4, 0.9, 1.2,  0, 0.40, 0.16, 40, 0.38]],
      [18.0, [1.35, 1.3, 0.8, 1.2,  0, 0.25, 0.16, 40, 0.26]],
      [20.2, [1.30, 1.3, 0.9, 1.2,  0, 0.20, 0.16, 40, 0.21]],
      [21.2, [1.15, 1.3, 1.0, 1.2,  0, 0.50, 0.16, 30, 0.35]],
      [21.8, [1.05, 1.2, 1.0, 1.2,  0, 0.50, 0.15, 16, 0.42]],
      [22.2, [0.80, 1.0, 1.0, 1.2,  0, 0.40, 0.14, 10, 0.45]],
      [22.6, [0.80, 0.9, 0.8, 1.2,  3, 0.35, 0.16,  8, 0.35]],
      [22.9, [0.84, 0.9, 0.7, 1.2,  8, 0.35, 0.19,  8, 0.28]],
      [23.2, [1.00, 0.9, 0.7, 1.2, 15, 0.35, 0.23,  8, 0.28]],
      [23.7, [1.80, 1.2, 1.0, 1.2, 40, 0.35, 0.30,  8, 0.28]]]);

    return t => {
      // the biology runs a little faster on every beat, so that the waves in the wide shots move with the music
      const pace = (clock(t + 0.01) - clock(t - 0.01)) / 0.02, swell = 0.5 * pulse(12, 14, 21, 22.4, t);
      const ms = clock(t) + swell * pace * Math.sin(TAU * t / E.BEAT) * E.BEAT / TAU;
      let now = t < 3.7 ? glideTo(arrival(t), main(3.7), smooth(1.2, 3.7, t)) : main(t);
      if (t > 20.4) now = glideTo(now, home(t, ms), smoother(20.4, 22.3, t));
      const eye = V.mad(now.target, now.side, now.d);
      // The focus: at first on nothing, then it runs along the dendrite to the body of the cell; later just behind the front of the spike, then
      // at the centre.
      const spike = V.dist(eye, track(Math.max(front(ms) - 12, 0))), body = 5 * ((V.dist(eye, A) - 8) / 5) ** smoother(-0.1, 1.7, t);
      const focus = lerp(lerp(body, spike, smooth(5.0, 5.5, t)), now.d, smooth(8.7, 9.2, t)), m = mood(t);
      const look = Object.fromEntries(KEYS.map((k, i) => [k, m[i]]));
      look.clear = Math.max(look.clear, 25 / focus * smooth(2.4, 1.6, t));                     // nothing within 25 µm as we fly in
      return { eye, target: now.target, focus, ms, ...look };
    };
  };

  /* ── checks: the same shaders, on problems with known answers ──────────────────────────────────────────────── */
  const table = (w, h, fmt, data) => E.tex({ w, h, fmt, filter: 'nearest', data });
  // A row of membrane: a cable with this coupling per ms between neighbours, or separate patches if there is none.
  const bench = (coupling, start) => {
    const link = new Uint32Array(W * 4), from = new Uint32Array(W * 4).fill(0xffffffff);
    const rate = new Float32Array(W * 4), first = new Float32Array(W * 4);
    for (let i = 0; i < W; i++) {
      link.fill(i, i * 4, i * 4 + 4); first.set(start(i), i * 4);
      if (coupling) [i - 1, i + 1].forEach((j, k) => { if (j >= 0 && j < W) { link[i * 4 + k] = j; rate[i * 4 + k] = coupling; } });
      if (i & 1) link[i * 4] += 0x80000000;
    }
    const tables = { link: table(W, 1, 'rgba32ui', link), rate: table(W, 1, 'rgba32f', rate), from: table(W, 1, 'rgba32ui', from) };
    const s = makeSheet(W, 1, tables); s.reset(); for (const p of s.state) p.t.upload(first);
    return Object.assign(s, {
      volts: () => E.read(s.state[0]).filter((_, i) => i % 4 === 0), spikes: () => E.read(s.input[0]).filter((_, i) => i % 4 === 3),
      done: x => { s.free(); Object.values(tables).forEach(t => t.free()); return x; },
    });
  };
  const coupling = (radius, rho, dx) => 1e3 * radius / (2 * rho * dx * dx);             // cm, Ω·cm, cm
  const nudged = mv => [REST[0] + mv, ...REST.slice(1)];
  // A squid giant axon at 18.5 °C, shocked at one end: 512 compartments of dx cm, in steps of dt ms.
  const squid = (dx, dt) => {
    const b = bench(coupling(0.0238, 35.4, dx), () => REST), stim = [0, 1, 2, 3].map(i => [i, 2000, 0, 0.2 / dt]);
    const run = ms => { b.run(Math.round(ms / dt), { celsius: 18.5, na: 120, dt, stim }); return b.volts(); };
    const front = v => { let i = W - 2; while (i > 0 && v[i] < -20) i--; return dx * (i + (v[i] + 20) / (v[i] - v[i + 1])); };
    const x0 = front(run(2.5)), v = run(4), x1 = front(v), after = run(2 * dt);
    const rise = Math.max(...v.map((x, i) => (after[i] - x) / (2 * dt)));
    return b.done({ speed: 10 * (x1 - x0) / 4, height: Math.max(...v) - REST[0], rise });
  };
  /* The same equations solved another way, as a reference: all compartments at once, by fourth-order Runge–Kutta in double precision. Seven
     numbers each: V, m, h, n, open receptors, calcium, vesicles. Halving its step moves none of the times below by more than 0.0003 ms. The
     function it returns goes on to a given time and shows every step to `see`. */
  const reference = (n, start, { celsius, weight }, net) => {
    const K = 7, dt = 0.01, phi = 3 ** ((celsius - 6.3) / 10), { dose, spend, refill } = VESICLES; let t = 0;
    const [y, a, b, c, d, u] = Array.from({ length: 6 }, () => new Float64Array(n * K));
    for (let i = 0; i < n; i++) y.set([...start(i), 0, 0, 1], i * K);
    const ratio = x => Math.abs(x) < 1e-6 ? 1 : x / (1 - Math.exp(-x));
    const slope = (y, t, o) => {
      for (let i = 0; i < n; i++) {
        if (net && !net.rate[i * 4]) continue;                                        // an unused row of the table
        const k = i * K, V = y[k], m = y[k + 1], h = y[k + 2], q = y[k + 3], open = y[k + 4], calcium = y[k + 5], left = y[k + 6];
        let I = 120 * m * m * m * h * (50 - V) + 36 * q ** 4 * (-77 - V) + 0.3 * (-54.387 - V) - weight * open * V, transmitter = 0;
        if (net) {
          for (let j = i * 4; j < i * 4 + 4; j++) {
            if (net.rate[j]) I += net.rate[j] * (y[(net.link[j] & 0x7fffffff) * K] - V);
            if (net.from[j] < n) transmitter += dose * y[net.from[j] * K + 5] ** 4 * y[net.from[j] * K + 6];
          }
          if (i === 0 && t < SHOCK.passes * DT) I += SHOCK.current;
        }
        o[k] = I; o[k + 1] = phi * (ratio(0.1 * (V + 40)) * (1 - m) - 4 * Math.exp(-(V + 65) / 18) * m);
        o[k + 2] = phi * (0.07 * Math.exp(-(V + 65) / 20) * (1 - h) - h / (1 + Math.exp(-0.1 * (V + 35))));
        o[k + 3] = phi * (0.1 * ratio(0.1 * (V + 55)) * (1 - q) - 0.125 * Math.exp(-(V + 65) / 80) * q);
        o[k + 4] = 1.1 * Math.min(transmitter, 1.5) * (1 - open) - 0.19 * open; o[k + 5] = (1 / (1 + Math.exp(-(V - 2) / 5)) - calcium) / 0.35;
        o[k + 6] = (1 - left) / refill - spend * calcium ** 4 * left;
      }
    };
    const nudge = (k, h) => { for (let i = 0; i < y.length; i++) u[i] = y[i] + k[i] * h; return u; };
    return (until, see) => {
      for (; t < until - 1e-9; t += dt) {
        slope(y, t, a); slope(nudge(a, dt / 2), t + dt / 2, b); slope(nudge(b, dt / 2), t + dt / 2, c); slope(nudge(c, dt), t + dt, d);
        for (let i = 0; i < y.length; i++) { u[i] = y[i]; y[i] += dt / 6 * (a[i] + 2 * b[i] + 2 * c[i] + d[i]); }
        see?.(t, dt, u, y);
      }
      return y;
    };
  };
  /* The first two cells, always at 18.5 °C, whatever the film does. Times in ms from the start of the shock: when the spike reaches the
     terminal and the second body; how long after its arrival the first vesicle opens, and how many open. */
  const LAB = { celsius: 18.5, na: 120, weight: 250 }; let truth;
  const expected = () => truth ??= (() => {
    const { tip } = forest.hero, r = { most: 0 }, go = reference(2 * W, () => REST, LAB, forest);
    const pass = (key, i, level, sign, t, dt, was, is) => {
      if (!(key in r) && sign * (is[i] - level) > 0) r[key] = t + dt * (level - was[i]) / (is[i] - was[i]);
    };
    for (let ms = 0.5; !('body' in r) && ms < 20; ms += 0.5) go(ms, (...at) => {
      pass('terminal', tip * 7, -20, 1, ...at); pass('body', W * 7, -20, 1, ...at); pass('first', tip * 7 + 6, 1 - 0.5 / DOCKED, -1, ...at);
      r.most = Math.max(r.most, 1 - at[3][tip * 7 + 6]);
    });
    return { ...r, delay: r.first - r.terminal, opened: Math.floor(r.most * DOCKED + 0.5) };
  })();
  const handover = () => {
    const { tip } = forest.hero, about = expected(), s = makeSheet(W, N, T), how = { ...LAB, stim: [[0, SHOCK.current, 0, SHOCK.passes]] };
    const reach = (i, guess) => {            // a compartment moves by two steps at every other pass
      let was, is = REST[0]; s.run(Math.max(Math.floor((guess - 0.2) / DT) - s.pass, 0), how);
      do { was = is; s.run(1, how); is = E.read(s.state[0], { x: i % W, y: Math.floor(i / W), w: 1, h: 1 })[0]; } while (is < -20 && s.pass < 3000);
      return DT * (s.pass - 1 + 2 * (-20 - was) / (is - was));
    };
    s.reset(); const terminal = reach(tip, about.terminal), body = reach(W, about.body), d = E.read(s.docks[0]), ages = [];
    let opened = 0; for (let k = 0; k < DOCKED; k++) { opened += d[k * 4 + 3]; if (d[k * 4 + 3]) ages.push(d[k * 4]); }
    const now = DT * (Math.floor((s.pass - 1) / SYN_EVERY) + 1) * SYN_EVERY;                 // the synapse was last brought up to here
    s.free(); return { terminal, body, opened, delay: now - Math.max(...ages) - terminal };
  };
  const tests = [
    {
      name: 'Resting potential', unit: 'mV', expect: -65, abs: 0.05, source: 'Hodgkin & Huxley 1952, with today’s sign convention',
      run: async () => { const b = bench(0, () => nudged(3)); b.run(3000, { celsius: 6.3, na: 120, dt: 0.02 }); return b.done(b.volts()[0]); },
    }, {
      name: 'Threshold for a brief shock at 6 °C', unit: 'mV', expect: 6.5, abs: 0.5,
      source: 'Hodgkin & Huxley 1952, fig. 12: 6 mV dies away, 7 mV fires',
      run: async () => {
        const b = bench(0, i => nudged(i * 15 / W)); b.run(1500, { celsius: 6, na: 120 });
        return b.done(b.spikes().findIndex(x => x > 0) * 15 / W);
      },
    }, {
      name: '512 shocked patches of membrane, at eight times over 8 ms: rms error', unit: 'mV', expect: 0, abs: 1,
      source: 'Runge–Kutta in double precision; shocks of 10 to 40 mV at 6.3 °C, in the film’s steps of 0.01 ms',
      run: async () => {
        const shock = i => nudged(10 + 30 * i / W), b = bench(0, shock), go = reference(W, shock, { celsius: 6.3, weight: 0 }); let s = 0;
        for (let ms = 1; ms <= 8; ms++) {
          b.run(100, { celsius: 6.3, na: 120 }); const y = go(ms); b.volts().forEach((v, i) => { s += (v - y[i * 7]) ** 2; });
        }
        return b.done(Math.sqrt(s / (8 * W)));
      },
    }, {
      name: 'Space constant of a passive cable', unit: 'cm', expect: Math.sqrt(0.0238 / (2 * 35.4 * 0.3e-3)), tol: 0.005,
      source: 'cable theory: λ = √(a R / 2ρ)',
      run: async () => {                     // so cold that no gate moves
        const b = bench(coupling(0.0238, 35.4, 0.1), () => [-54.387, 0, 0, 0]);
        b.run(3000, { celsius: -Infinity, dt: 0.015, stim: [[0, 1000, 0, 1e9]] });
        const v = b.volts().map(x => x + 54.387); return b.done(4 / Math.log(v[5] / v[45]));
      },
    }, {
      name: 'Speed of a spike in a squid giant axon at 18.5 °C, in steps of 0.002 ms', unit: 'm/s', expect: 18.8, tol: 0.02,
      source: 'computed by hand in Hodgkin & Huxley 1952; they measured 21.2', run: async () => squid(0.05, 0.002).speed,
    }, {
      name: 'Height of that spike', unit: 'mV', expect: 90.5, tol: 0.01, source: 'Hodgkin & Huxley 1952',
      run: async () => squid(0.05, 0.002).height,
    }, {
      name: 'Its steepest rise', unit: 'V/s', expect: 431, tol: 0.02, source: 'Hodgkin & Huxley 1952',
      run: async () => squid(0.05, 0.002).rise,
    }, {
      name: 'Its speed in the film’s own steps of 0.01 ms', unit: 'm/s', expect: 18.8, tol: 0.05,
      source: 'the same; compartments as coarse as the film’s too, an eighth of the space constant at 100 Hz',
      run: async () => squid(0.129, 0.01).speed,
    }, {
      name: 'When the spike of the first neuron reaches the end of its axon', unit: 'ms', get expect() { return expected().terminal; }, tol: 0.02,
      source: 'the same compartments by Runge–Kutta, converged in time; at 18.5 °C', run: async () => handover().terminal,
    }, {
      name: 'How long after that the first vesicle opens', unit: 'ms', get expect() { return expected().delay; }, abs: 0.02,
      source: 'the same; in life the whole delay is 0.15 ms at 38 °C (Sabatini & Regehr 1996) to 0.5 ms at 17 °C (Katz & Miledi 1965)',
      run: async () => handover().delay,
    }, {
      name: `How many of the ${DOCKED} vesicles open`, unit: '', get expect() { return expected().opened; }, abs: 0.5,
      source: 'the same', run: async () => handover().opened,
    }, {
      name: 'How many open in 10 ms when no spike arrives', unit: '', expect: 0, abs: 0.5,
      source: 'nothing else opens them; the first neuron gets 30 % of its push here, too little for a spike',
      run: async () => {
        const s = makeSheet(W, N, T); s.reset(); s.run(1000, { ...LAB, stim: [[0, 0.3 * SHOCK.current, 0, SHOCK.passes]] });
        const d = E.read(s.docks[0]); s.free(); let n = 0; for (let k = 0; k < DOCKED; k++) n += d[k * 4 + 3]; return n;
      },
    }, {
      name: 'When the second neuron fires', unit: 'ms', get expect() { return expected().body; }, tol: 0.015,
      source: 'both trees and the synapse by Runge–Kutta, converged; at 18.5 °C', run: async () => handover().body,
    }, {
      name: 'Later spikes against the film’s clock, largest error', unit: 'ms', expect: 0, abs: 0.25,
      source: 'the network, stimulated as in the film',
      run: async () => {
        const s = makeSheet(W, N, T), once = { stim: [[0, SHOCK.current, START / DT, START / DT + SHOCK.passes]] }; let off = 0; s.reset();
        for (const [cell, due] of [[forest.hero.next.cell, NEXT], [0, HOME]]) {
          s.run(Math.round((due - 1) / DT) - s.pass, once);
          while (E.read(s.state[0], { y: cell, w: 1, h: 1 })[0] < -20 && s.pass * DT < due + 1) s.run(5, once);
          off = Math.max(off, Math.abs(s.pass * DT - due));
        }
        s.free(); return off;
      },
    },
  ];

  /* ── the scene ─────────────────────────────────────────────────────────────────────────────────────────────── */
  const TRACE = 30;                          // how strongly membrane glows on after a spike in explore mode
  let forest, film, T, sheet, glow;          // what grew; its camera; its tables on the GPU; the membrane; what that looks like
  let skins, tubes, ball, lamps, lines, relief, light, visited, S = null;   // meshes; bounding spheres; light; noise; voxels; the synapse; targets
  let free = false, carry = 0, sodium = 1, blocked = false, kicks = [], heard = null, asking = false, watched = 1;
  const visit = { on: false, near: 0, pace: 3 };           // explore mode at the synapse: wanted, how far the camera has come, and the speed before

  // Triangles between the points of a grid, whose rows are closed into rings or left open.
  const weave = (rows, columns, closed = true) => {
    const ix = [];
    for (let i = 0; i < rows - 1; i++) for (let j = 0; j < columns - (closed ? 0 : 1); j++) {
      const k = (j + 1) % columns, a = i * columns, b = a + columns; ix.push(a + j, a + k, b + j, a + k, b + k, b + j);
    }
    return new Uint16Array(ix);
  };
  // A strip of tube: `along` rings per segment over 16 segments, `around` vertices each, once round or only the half that faces us.
  const strip = (along, around, whole, room) => {
    const at = [], sides = whole ? around : around - 1, list = new Uint32Array(room * 4);
    for (let i = 0; i <= 16 * along; i++) for (let j = 0; j < around; j++) at.push(i / along, j / sides);
    const attrs = [{ data: new Float32Array(at), size: 2 }, { data: list, size: 4, int: true, divisor: 1, usage: E.gl.DYNAMIC_DRAW }];
    return { mesh: E.mesh({ attrs, index: weave(16 * along + 1, around, whole) }), list, n: 0, room, turn: whole ? TAU : Math.PI };
  };
  // The synapse we visit: what is inside the terminal, where vesicles open, and the receptors across the gap.
  const furnish = (h, seats) => {
    const turn = v => { const t = V.mul(V.cross(h.q, v), 2); return V.add(V.mad(v, t, h.q[3]), V.cross(h.q, t)); };
    const r = rng(11), place = v => V.add(turn(v), h.end), R = h.bulb, bottom = (x, z) => -Math.sqrt(R * R - x * x - z * z);
    const bodies = [], long = [], pores = [], mito = [0.28 * R, 0.3 * R, -0.15 * R];
    for (let k = 0; k < DOCKED; k++) {       // docked vesicles: a jittered sunflower on the active zone, which opens here and there
      const i = (k * 7 + 3) % DOCKED, a = i * 2.39996 + r.range(-0.2, 0.2), d = 0.85 * Math.sqrt((i + 0.6) / DOCKED);
      const x = d * Math.cos(a), z = d * Math.sin(a), y = bottom(x, z);
      bodies.push(...place([x, y + 0.13, z]), 0.1); pores.push(...place([x, y - 0.02, z]), 1);
    }
    for (const got = []; got.length < LOOSE;) {
      const p = V.mul(r.sphere(), 0.86 * R * Math.cbrt(r())); if (r() < 0.5) p[1] = -Math.abs(p[1]);
      if (V.dist(p, mito) < 0.62 || p[1] < bottom(p[0], p[2]) + 0.32 || got.some(q => V.dist(p, q) < 0.2)) continue;
      got.push(p); bodies.push(...place(p), 0.1 * r.range(0.85, 1.12));
    }
    bodies.push(...place(mito), 0.27); const count = bodies.length / 4;
    for (let i = 1; i < count; i++) long.push(0, 1, 0, 1); long.push(...V.norm(turn([0.7, 0.5, 0.5])), 2.2);         // axis and stretch
    pores.push(...V.mad(h.end, h.side, -R - 0.6 * h.cleft), 1);                                                       // the light of the receptors
    const next = forest.spot.subarray((h.on + 1) * 4), along = V.norm(V.sub(next, h.spot)), sphere = [], m = 10, n = 14;
    for (let i = 0; i <= m; i++) for (let j = 0; j < n; j++) {
      const a = Math.PI * i / m, b = TAU * j / n; sphere.push(Math.sin(a) * Math.cos(b), Math.cos(a), Math.sin(a) * Math.sin(b));
    }
    const seat = seats.flatMap(s => [...s.slice(0, 3), 0.05 * r.range(0.8, 1.2)]), upward = seats.flatMap(s => s.slice(3));
    const attrs = [[sphere, 3], [seat, 4, 1], [upward, 3, 1]].map(([data, size, divisor]) => ({ data: new Float32Array(data), size, divisor }));
    const order = Array.from({ length: count }, (_, i) => i), depth = [], sorted = E.tex({ w: count, h: 1, fmt: 'r32f', filter: 'nearest' });
    return {
      along, count, receptors: E.mesh({ attrs, index: weave(m + 1, n), instances: seats.length }),
      bodies: table(count, 2, 'rgba32f', new Float32Array([...bodies, ...long])),
      pores: table(DOCKED + 1, 1, 'rgba32f', new Float32Array(pores)), sparks: E.target({ w: DOCKED + 1, h: 1, filter: 'nearest' }),
      queue(ahead) {                         // from far to near, along this direction
        order.forEach(i => { depth[i] = bodies[i * 4] * ahead[0] + bodies[i * 4 + 1] * ahead[1] + bodies[i * 4 + 2] * ahead[2]; });
        order.sort((a, b) => depth[b] - depth[a]); return sorted.upload(Float32Array.from(order));
      },
    };
  };

  // Run the membrane for n passes and part of another, and keep the picture of it up to date. The picture is two passes behind.
  const live = (n, part, trace, opts) => {
    do {
      const k = Math.min(n, 20); sheet.run(k, opts); n -= k;
      const [uState, , uStateBefore] = sheet.state, [uInput, uInputBefore] = sheet.input;
      const from = { uState, uStateBefore, uInput, uInputBefore, uLink: T.link, uPast: glow };
      E.pass(glowPass, { ...from, uPass: sheet.pass, uPart: part, uMs: k * DT, uTrace: trace }, glow.w); glow.swap();
    } while (n > 0);
    sheet.tick = ((sheet.pass - 1) % SYN_EVERY + part) / SYN_EVERY;
  };
  const kick = i => { kicks = [...kicks.slice(-3), [i, SHOCK.current, sheet.pass + 1, sheet.pass + 1 + SHOCK.passes]]; };       // compartment i
  const bath = () => {                       // what the viewer has set the forest to
    const { weight, celsius, drive } = scene.c;
    return { stim: kicks, weight, celsius, na: FILM.na * sodium, drive: drive * 1e-3 * 32 * DT };                  // volleys of 32 passes
  };
  // The film is a function of the pass alone, so it does not depend on the frame rate.
  const advance = (F, s) => {
    const first = [0, SHOCK.current, START / DT, START / DT + SHOCK.passes], due = F.ms / DT + 2;
    if (!free) return live(clamp(Math.floor(due) - sheet.pass, 0, 400), due % 1, F.trace, { stim: [first] });
    sodium = clamp(sodium + (blocked ? -1 : 1) * s.dt * 1.5);
    carry += Math.min(s.dt, 0.05) * scene.c.pace / DT; const n = Math.floor(carry); carry -= n; live(n, carry, F.trace, bath());
  };
  // Ask the GPU a few times a second for the voltage of every cell body, how often each has fired, and how many vesicles are in place at the
  // synapse we visit.
  const listen = async () => {
    if (asking) return; asking = true;
    const ms = sheet.pass * DT, ask = [[sheet.state[0], { w: 1 }], [sheet.input[0], { w: 1 }], [sheet.docks[0]]];
    const [v, x, d] = await Promise.all(ask.map(a => E.readAsync(...a))); asking = false;
    let spikes = 0, fired = 0; for (let i = 0; i < N; i++) { const n = Math.ceil(x[i * 4 + 3]); spikes += n; fired += n > 0; }
    if (!heard || ms < heard.ms || spikes < heard.spikes) heard = { ms, spikes, rate: 0 };
    const ready = d.filter((since, i) => i % 4 === 1 && since <= d[i - 1]).length;
    const span = ms - heard.ms, more = spikes - heard.spikes; Object.assign(heard, { fired, ready, volts: [v[0], v[4]] });
    if (span > 1) Object.assign(heard, { rate: lerp(more / span, heard.rate, 0.4), ms, spikes });
  };
  // Slowly round the cell in the middle, or to and fro beside the synapse at the end of the first axon.
  const roam = (t, dt) => {
    visit.near = clamp(visit.near + (visit.on ? dt : -dt) / 3); const { cells, hero } = forest, k = smoother(0, 1, visit.near);
    const a = 1.7 + 0.022 * t, e = 0.45 + 0.05 * Math.sin(t * 0.11), middle = V.add(cells[1].p, [0, 15, 0]);
    const forth = V.norm(V.cross(hero.side, [0, 1, 0])), b = 0.35 * Math.sin(t * 0.13);
    const look = V.add(V.mul(forth, Math.cos(b)), V.mul(hero.side, Math.sin(b)));
    const wide = { target: middle, side: [Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e)], d: 400 };
    const { target, side, d } = glideTo(wide, { target: V.mad(hero.end, hero.side, -2.2), side: V.norm(V.add(look, [0, 0.35, 0])), d: 10 }, k);
    const mix = (x, y) => lerp(x, y, k);
    return {
      target, eye: V.mad(target, side, d), stop: mix(0.6, 0.5), gain: mix(1.25, 1), haze: mix(1, 1.2), sky: 1, rim: mix(1.6, 1.1), power: 0,
      clear: mix(0.5, 0.05), bloom: 0.12, trace: mix(TRACE, 1),
    };
  };

  // Draw the forest between two distances from the lens: nearby cells wear their skin, everything else is swept tube.
  const uList = new Int32Array(64), LEVELS = [0.06, 0.09, 0.2, 0.26];          // µm of detail; spines go at the third, skin at the fourth
  const plant = (cam, look, from, to, target, near) => {
    const C = forest.chunks, ky = Math.tan(cam.fov / 2), kx = ky * cam.aspect, mx = Math.hypot(1, kx), my = Math.hypot(1, ky);
    const [ex, ey, ez, fx, fy, fz, rx, ry, rz, ux, uy, uz] = [...cam.eye, ...cam.fwd, ...cam.right, ...cam.up], pixel = 2 * ky / S.sharp.h;
    const sees = (px, py, pz, r) => {                                                 // is any part of this sphere in the picture?
      const x = px - ex, y = py - ey, z = pz - ez, a = x * fx + y * fy + z * fz, b = x * rx + y * ry + z * rz, c = x * ux + y * uy + z * uz;
      return a > from - r && a < to + r && Math.abs(b) < a * kx + r * mx && Math.abs(c) < a * ky + r * my;
    };
    const visible = k => sees(ball[k], ball[k + 1], ball[k + 2], ball[k + 3]);
    // How much detail shows at this distance, in µm: a pixel, or more where the lens blurs all that is less than r nearer or farther.
    const grain = (z, r) => pixel * z * Math.max(1, 0.4 * look.uLens * Math.abs(1 / look.uFocus - 1 / clamp(look.uFocus, z - r, z + r)));
    const add = k => {                                                                // the finest strip for its size that still has room
      const r = ball[k + 3], z = Math.hypot(ball[k] - ex, ball[k + 1] - ey, ball[k + 2] - ez), d = grain(z, r) * (1 - r / z);
      const [fine, plain, coarse] = tubes;
      const t = d < 0.045 && fine.n < fine.room ? fine : d < 0.13 && plain.n < plain.room ? plain : coarse, at = t.n++ * 4;
      for (let i = 0; i < 4; i++) t.list[at + i] = C[k + i];
    };
    const lists = skins.map(() => [[], [], [], [], []]); tubes.forEach(t => { t.n = 0; });
    forest.cells.forEach(({ p, m, at: [first, axon, end] }, i) => {
      for (let k = axon; k < end; k += 4) if (visible(k)) add(k);
      if (!sees(...p, 285)) return;                                        // no dendrite reaches farther
      const d = grain(V.dist(p, cam.eye), 150) / (i < 2 ? 2 : 1);          // the two leading cells, seen from close by, keep their detail
      const lod = Math.max(LEVELS.filter(x => x < d).length, near * 2); let any = sees(...p, 14);
      for (let k = first; k < axon && (lod === 4 || !any); k += 4) if (visible(k)) { if (lod === 4) add(k); else any = true; }
      if (any) lists[m][lod].push(i);
    });
    lists.forEach((byLod, m) => byLod.forEach((ids, lod) => {
      for (let i = 0; i < ids.length; i += 64) {
        const part = ids.slice(i, i + 64); uList.set(part);
        skins[m][lod].draw(cellProg[near], { ...look, uList }, target, { depth: 'on', cull: 'back', instances: part.length });
      }
    }));
    for (const t of tubes) if (t.n) {
      t.mesh.update(1, t.list.subarray(0, t.n * 4));
      t.mesh.draw(tubeProg[near], { ...look, uTurn: t.turn }, target, { depth: 'on', cull: 'back', instances: t.n });
    }
  };

  const scene = {
    controls: [
      { id: 'weight', label: 'Synapse strength', min: 0, max: 160, step: 2, value: 100, unit: 'mS/cm²' },
      { id: 'drive', label: 'Input from outside', min: 0, max: 100, step: 1, value: 25, unit: 'Hz' },
      { id: 'celsius', label: 'Temperature', min: 4, max: 30, step: 0.5, value: 12, unit: '°C' },
      { id: 'pace', label: 'Speed', min: 0.3, max: 8, step: 0.1, value: 3, unit: 'ms/s' },
    ],
    actions: [
      {
        id: 'fire', get label() { return visit.on ? 'Send a spike down the axon' : 'Fire the centre cell'; },
        run() { kick(visit.on ? forest.hero.upstream : W); },
      }, {
        id: 'visit', get label() { return visit.on ? 'Back to the forest' : 'Go to a synapse'; },
        run() {                              // time runs slower there
          const { c } = scene; visit.on = !visit.on; if (visit.on) visit.pace = c.pace; c.pace = visit.on ? Math.min(c.pace, 0.6) : visit.pace;
        },
      },
      { id: 'ttx', label: 'Tetrodotoxin', run() { blocked = true; } },
      { id: 'wash', label: 'Wash out', run() { blocked = false; } },
    ],
    about: {
      title: 'Signals',
      eq: 'C ∂V/∂t = (a/2ρ) ∂²V/∂x² − g_Na m³h (V − E_Na) − g_K n⁴ (V − E_K) − g_L (V − E_L) − I_syn',
      text: `Every branch you see is cut into short lengths of nerve membrane, and each one solves the equations that Hodgkin and Huxley
        wrote down in 1952 for the squid giant axon. A spike is not an animation: sodium channels open, the voltage jumps by a tenth of a
        volt, potassium channels bring it back, and the disturbance spreads to the next length of cable. At an ending, calcium lets
        transmitter out, and within a millisecond the next cell feels it. An ending that has just fired is short of transmitter for a while,
        so a wave leaves quiet tissue behind it. Random pushes from outside woke this forest. Turn them off, and the waves still keep one
        another going, until tetrodotoxin, the poison of the puffer fish, blocks the sodium channels. Wash it out, and the forest stays
        silent until you fire a cell. Warm it above 22 °C, and it falls quiet too: the nerves work faster then, the synapses do not, and a
        spike is too short to set off the next cell. At the synapse you can visit, 24 vesicles wait at the membrane. Each opens when its
        share of the transmitter is used up: fire twice in a row, and fewer open the second time.`.replace(/\s+/g, ' '),
      refs: [
        'Hodgkin & Huxley 1952, A quantitative description of membrane current and its application to conduction and excitation in nerve',
        'Rall 1959, Branching dendritic trees and motoneuron membrane resistivity',
        'Cuntz et al. 2010, One rule to grow them all: a general theory of neuronal branching',
        'Katz & Miledi 1965, The measurement of synaptic delay, and the time course of acetylcholine release at the neuromuscular junction',
        'Dodge & Rahamimoff 1967, Co-operative action of calcium ions in transmitter release',
        'Sabatini & Regehr 1996, Timing of neurotransmission at fast synapses in the mammalian brain',
        'Destexhe, Mainen & Sejnowski 1994, An efficient method for computing synaptic conductances',
        'Tsodyks & Markram 1997, The neural code between neocortical pyramidal neurons depends on neurotransmitter release probability',
      ],
    },
    post: { bloom: 0.12, ca: 0.0001, contrast: 1.15 },
    tests,
    facts() {
      const { volts, rate, fired, ready } = heard || { volts: [REST[0], REST[0]], rate: 0, fired: 0, ready: DOCKED }, often = rate.toFixed(0);
      const ms = sheet.pass * DT - (free ? 0 : START);
      return [
        `${N} neurons, ${forest.used.toLocaleString('en')} compartments`,
        visit.on ? `${ready} of ${DOCKED} vesicles ready` : `${fired} of ${N} cells ${fired === 1 ? 'has' : 'have'} fired`,
        free ? `${ms.toFixed(1)} ms` : `${Math.abs(ms).toFixed(1)} ms ${ms < 0 ? 'before' : 'after'} the push`,
        `${watched ? 'centre' : 'first'} cell ${volts[watched].toFixed(0).replace('-', '−')} mV`,
        blocked ? 'sodium channels blocked' : `${often} ${often === '1' ? 'spike' : 'spikes'} per ms`,
      ];
    },
    async init() {
      forest = await growing;
      const f = forest, { hero } = f, rows = Math.ceil(f.nodes.length / 4096), chunks = f.chunks.length / 4; film = direct(f);
      const full = a => { const o = new Float32Array(rows * 4096); o.set(a); return o; };            // to the end of the last row
      const home = [...f.cells.flatMap(c => [...c.p, c.soma, ...c.q]), ...hero.end, 0, ...hero.q];   // the glass terminal is one more cell
      T = {
        link: table(W, N, 'rgba32ui', f.link), rate: table(W, N, 'rgba32f', f.rate), from: table(W, N, 'rgba32ui', f.from),
        spot: table(W, N, 'rgba32f', f.spot), cells: table(2, N + 1, 'rgba32f', new Float32Array(home)),
        node: table(1024, rows, 'rgba32f', full(f.nodes)), tag: table(1024, rows, 'rgba32f', full(f.tags)), tip: hero.tip,
      };
      sheet = makeSheet(W, N, T); glow = E.pair({ w: W, h: N, filter: 'nearest' }); visited = furnish(hero, f.skins.at(-1).seats);
      skins = f.skins.map(({ pos, nrm, dat, lod }) => {
        const attrs = [{ data: pos, size: 3 }, { data: nrm, size: 4, type: E.gl.BYTE, normalized: true }, { data: dat, size: 4 }];
        return lod.map(index => E.mesh({ attrs, index }));
      });
      tubes = [strip(6, 24, true, 256), strip(3, 10, true, 2048), strip(1, 3, false, chunks)];
      ball = new Float32Array(chunks * 4);
      for (let i = 0; i < chunks; i++) {
        const a = f.chunks[i * 4], n = f.chunks[i * 4 + 1] & 255, p = k => f.nodes.subarray((a + k) * 4, (a + k) * 4 + 3), m = p(n >> 1);
        let r = 0; for (let k = 0; k <= n; k++) r = Math.max(r, V.dist(p(k), m)); ball.set([...m, r + 1], i * 4);
      }
      const inUse = (mode, room, corners) => {               // a mesh of these vertices of every compartment in use
        const index = new Uint32Array(f.used * corners.length); let n = 0;
        for (let i = 0; i < W * N; i++) if (f.rate[i * 4]) for (const c of corners) index[n++] = i * room + c;
        return E.mesh({ attrs: [], index, mode });
      };
      lamps = inUse('points', 2, [0, 1]); lines = inUse('triangles', 4, [0, 1, 2, 2, 1, 3]);
      const eighths = t => Array.from({ length: t.d / 8 }, (_, i) => E.layerTarget(t, i * 8, 8));
      relief = E.tex({ w: 64, h: 64, d: 64, filter: 'mip', wrap: 'repeat' });
      eighths(relief).forEach((t, i) => E.pass(reliefBake, { uFirst: i * 8 }, t)); relief.mip();
      const [emit, field] = ['mip', 'linear'].map(filter => E.tex({ w: VOX, h: VOX, d: VOX, filter }));
      light = { atlas: E.target({ w: 512, h: 512, filter: 'nearest' }), emit, field, intoEmit: eighths(emit), intoField: eighths(field) };
    },
    resize(w, h) {
      if (S) Object.values(S).forEach(x => x.free());
      const half = { w: w >> 1, h: h >> 1 }, quarter = { w: w >> 2, h: h >> 2 };
      S = {
        ms: E.msaa({ w, h, samples: E.q > 1 ? 4 : 2 }), sharp: E.target({ w, h }), back: E.target(quarter), air: E.target(quarter),
        half: E.target(half), coarse: E.target(quarter), disc: E.target({ ...half, fmt: ['rgba16f', 'rgba16f'] }), soft: E.target(half),
        veil: E.target(half), moved: E.target(half),
        near: E.target({ ...half, fmt: ['rgba16f', 'r16f'], depth: true, filter: 'mip' }),
        reach: E.target({ w: Math.ceil(w / 32), h: Math.ceil(h / 32), fmt: 'r16f' }),
      };
    },
    enter(o) {
      free = !!o.free; carry = 0; sodium = 1; blocked = false; kicks = []; heard = null; visit.near = 0;
      if (visit.on) { visit.on = false; scene.c.pace = visit.pace; }
      sheet.reset(); for (const g of [glow.a, glow.b]) E.begin(g, { clear: true });
      if (free) live(4000, 0, TRACE, bath());               // by then what comes in from outside has woken it
    },
    frame(out, s) {
      const F = free ? roam(s.t, s.dt) : film(s.t), { hero, cells: [first, centre] } = forest; advance(F, s); if (s.frame % 6 === 0) listen();
      watched = free || V.dist(F.target, centre.p) < V.dist(F.target, first.p) ? 1 : 0;

      // Camera and lamps: everything is lit from behind and above, with a faint warm light from the other side. What is closer than `split`
      // is blurred apart: from four pixels of blur, but later at the synapse, which must not be cut in two.
      const eye = E.orbit(F.eye, F.target), focus = F.focus ?? V.dist(eye, F.target), room = V.dist(eye, hero.end);
      const pixel = 2 * Math.tan(Math.PI / 9) / s.H, uLens = 0.025 * F.stop * focus / pixel, uNear = 1 - smooth(0.05, 0.11, room * pixel);
      const before = blur => focus / (1 + blur * focus / uLens), most = lerp(12, 4, smooth(20, 100, room));
      const split = [before(most), before(most * 0.3)];
      const lens = (near, far) => E.camera({ eye, target: F.target, fov: 40, near, far }, s.W, s.H), cam = lens(split[0] * 0.98, 4000);
      const towards = (x, y, z) => V.norm(V.add(V.add(V.mul(cam.right, x), V.mul(cam.up, y)), V.mul(cam.fwd, z)));
      const box = [...V.mad(eye, cam.fwd, focus), V.dist(eye, F.target) * 1.6], gain = F.gain * (1 + 0.05 * s.m.kick);
      const look = {
        ...cam.u, uInv: [1 / s.W, 1 / s.H], uPixel: pixel, uFocus: focus, uLens, uWidest: 0.07 * s.H,
        uSplit: split, uClear: F.clear, uClose: 1 - smooth(120, 450, focus),
        uKey: towards(-0.55, 0.62, 0.56), uWarm: towards(0.66, -0.55, 0.30), uDawn: towards(-0.10, 0.26, 1),
        uHaze: F.haze / (focus + 150), uSky: F.sky, uRim: F.rim, uBare: LEVELS[2] / pixel,
        uRelief: relief, uField: light.field, uBox: box, uBack: S.back, uSharp: S.sharp, uFibre: visited.along, uTime: s.t,
        uGlow: glow, uSpot: T.spot, uLink: T.link, uCells: T.cells, uNode: T.node, uTag: T.tag,
      };
      scene.post.bloom = F.bloom; E.pass(backdrop, look, S.back);

      // the light of the pulses, and of every opening vesicle
      lamps.draw(splat, { ...look, uPower: F.power }, light.atlas, { clear: true, blend: 'add' });
      const [uInput, uInputBefore] = sheet.input, [uDocks] = sheet.docks;
      const solved = { uDocks, uInput, uInputBefore, uOn: hero.on, uTick: sheet.tick, uAxis: hero.side, uPores: visited.pores };
      if (uNear > 0) {
        E.pass(sparks, solved, visited.sparks);
        E.points(splat, { uGlow: visited.sparks, uSpot: visited.pores, uBox: box, uPower: 0 }, DOCKED * 2 + 2, light.atlas, { blend: 'add' });
      }
      light.intoEmit.forEach((t, i) => E.pass(stack, { uAtlas: light.atlas, uFirst: i * 8 }, t)); light.emit.mip();
      light.intoField.forEach((t, i) => E.pass(gather, { uEmit: light.emit, uFirst: i * 8, uVoxel: box[3] / 32 }, t));

      // the forest behind the split, with the synapse we visit, and the forest in front
      E.pass(paint, { uBack: S.back, uFar: uLens / focus }, S.ms, { clear: true }); plant(cam, look, split[0] * 0.98, 1e4, S.ms, 0);
      const inside = { ...look, ...solved, uEnd: [...hero.end, hero.bulb], uGap: [hero.cleft, hero.bend], uSkin: hero.skin };
      const [[terminal], [spine]] = skins.slice(-2);
      const show = (mesh, id, program, how) => {
        uList[0] = id; mesh.draw(program, { ...inside, uList, uBehind: how.cull === 'front' }, S.ms, { cull: 'back', ...how });
      };
      if (uNear < 1) show(terminal, N, cellProg[0], { depth: 'on' });
      if (V.dist(centre.p, eye) * pixel < LEVELS[2]) show(spine, 1, cellProg[0], { depth: 'on' });
      if (uNear > 0) visited.receptors.draw(receptor, inside, S.ms, { depth: 'on', cull: 'back' });
      S.ms.resolve(S.sharp);
      const apart = { ...look, ...lens(Math.min(1, focus * 0.02), split[1]).u, uInv: [1 / S.near.w, 1 / S.near.h], uPixel: pixel * 2 };
      E.begin(S.near, { clear: true, depth: 'on' }); plant(cam, apart, 0, split[1], S.near, 1); S.near.tex.forEach(t => t.mip());

      // the lens
      const uTaps = TAPS[s.q], ahead = { uSrc: S.near, uBlur: S.near.tex[1], uTaps };
      E.pass(air, { ...look, uBlue: E.blueNoise, uFrame: s.frame }, S.air);
      E.pass(halve, { uSrc: S.sharp, uAir: S.air, uMist: 1 }, S.half); E.pass(halve, { uSrc: S.half, uAir: S.air, uMist: 0 }, S.coarse);
      E.pass(bokeh, { uSrc: S.half, uCoarse: S.coarse, uMax: s.H * clamp(0.028 * F.stop, 0.008, 0.021), uTaps }, S.disc);
      E.pass(calm, { uSrc: S.disc, uFront: S.disc.tex[1] }, S.soft);
      E.pass(reach, ahead, S.reach); E.pass(veil, { ...ahead, uReach: S.reach }, S.veil);
      let uVeil = S.veil; const was = free ? F : film(s.t - 1 / 60), uShutter = 0.5 * smooth(0.005, 0.01, V.dist(was.eye, F.eye) / focus);
      if (uShutter > 0) {                                   // a camera that hardly moves smears nothing, and the viewer's own never does
        const uBefore = E.camera({ eye: E.orbit(was.eye, was.target), target: was.target, fov: 40, near: 1, far: 4000 }, s.W, s.H).u.uVP;
        E.pass(smear, { ...look, ...ahead, uVeil, uBefore, uShutter }, S.moved); uVeil = S.moved;
      }
      E.pass(develop, { uSharp: S.sharp, uBase: S.soft, uVeil, uAir: S.air, uGain: gain }, out);

      // what floats in the picture
      const shown = focus > 450 ? [] : forest.cells.filter(c => {                       // in a wide shot, the nearest bodies are all in the veil
        const v = V.sub(c.p, eye), z = V.dot(v, cam.fwd); return z > 0 && z < focus * 1.5 && V.len(V.mad(v, cam.fwd, -z)) < z * 0.9 + c.soma;
      }).sort((a, b) => V.dist(a.p, eye) - V.dist(b.p, eye)).slice(0, 15);
      const uBodies = [...shown.flatMap(c => [...c.p, c.soma]), 0, 0, 0, 1], uTested = shown.length;
      const lit = { ...look, uVeil, uBodies, uTested, uGain: gain * lerp(1, 0.35, look.uClose) };
      lines.draw(shine, lit, out, { blend: 'add' });
      E.points(dust, look, 1200, out, { blend: 'add' });

      // the glass and what moves in and around it, hidden by whatever of the forest is nearer
      if (uNear > 0) {
        const uOrder = visited.queue(cam.fwd), over = { depth: 'read', blend: 'premul' };
        E.begin(S.ms); E.gl.clearBufferfv(E.gl.COLOR, 0, [0, 0, 0, 0]);                 // the depth of the forest stays
        show(terminal, N, glass, { ...over, cull: 'front' });
        E.points(vesicles, { ...inside, uBodies: visited.bodies, uOrder }, visited.count * 6, S.ms, { ...over, mode: 'triangles' });
        show(terminal, N, glass, over); E.points(molecules, inside, DOCKED * PER_VESICLE, S.ms, { ...over, blend: 'add' });
        S.ms.resolve(S.sharp); E.pass(lay, { uSrc: S.sharp, uVeil, uGain: gain, uNear }, out, { blend: 'premul' });
      }
    },
  };
  return scene;
});
